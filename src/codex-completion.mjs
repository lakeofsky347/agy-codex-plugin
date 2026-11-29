import { loginMessage, readAccount, withAppServer } from './codex-app-server.mjs';

const namespace = 'antigravity';
const toolNamePattern = /^[A-Za-z0-9_-]{1,64}$/;

function contentParts(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) throw new Error('Expected text or a list of message content parts.');
  return content.map((part) => {
    if (part.type === 'text' && typeof part.text === 'string') return { type: 'text', text: part.text };
    if (part.type === 'image_url' && typeof part.image_url?.url === 'string' && /^(data:image\/|https?:\/\/)/i.test(part.image_url.url)) {
      return { type: 'image', url: part.image_url.url };
    }
    throw new Error(`Unsupported Antigravity message part: ${part.type}`);
  });
}

function textContent(content) {
  return contentParts(content).map((part) => {
    if (part.type !== 'text') throw new Error('Expected text in a system or tool message.');
    return part.text;
  }).join('\n');
}

function historyItems(message) {
  if (message.role === 'tool') {
    return [{ type: 'function_call_output', call_id: message.tool_call_id, output: textContent(message.content) }];
  }
  if (!['user', 'assistant', 'developer', 'system'].includes(message.role)) throw new Error(`Unsupported message role: ${message.role}`);
  const items = [];
  if (message.content != null) {
    const content = contentParts(message.content).map((part) => part.type === 'image'
      ? { type: 'input_image', image_url: part.url }
      : { type: message.role === 'assistant' ? 'output_text' : 'input_text', text: part.text });
    items.push({ type: 'message', role: message.role, content });
  }
  for (const call of message.tool_calls ?? []) {
    items.push({ type: 'function_call', namespace, call_id: call.id, name: call.function.name, arguments: call.function.arguments });
  }
  return items;
}

export function prepareCompletion(body) {
  if (!Array.isArray(body.messages) || !body.messages.length) throw new Error('Expected a non-empty messages array.');
  const messages = [...body.messages];
  const instructions = [];
  while (messages[0]?.role === 'system' || messages[0]?.role === 'developer') instructions.push(textContent(messages.shift().content));
  const last = messages.at(-1);
  const input = last?.role === 'user' ? contentParts(messages.pop().content)
    : [{ type: 'text', text: 'Continue from the conversation and the tool results above.' }];
  const available = new Map();
  for (const { type, function: fn } of body.tools ?? []) {
    if (type !== 'function' || !toolNamePattern.test(fn?.name ?? '') || available.has(fn.name)) throw new Error('Invalid or duplicate Antigravity function name.');
    available.set(fn.name, { type: 'function', name: fn.name, description: fn.description ?? '', inputSchema: fn.parameters ?? { type: 'object', properties: {} } });
  }
  if (body.tool_choice === 'none') available.clear();
  else if (body.tool_choice?.function?.name) {
    const name = body.tool_choice.function.name;
    if (!available.has(name)) throw new Error('The requested tool is unavailable.');
    for (const key of available.keys()) if (key !== name) available.delete(key);
    instructions.push(`Use the ${namespace}.${name} function for this response.`);
  } else if (body.tool_choice === 'required') instructions.push('Use one of the supplied Antigravity functions for this response.');
  instructions.push('You are the model for this Antigravity turn. Use the supplied antigravity functions when a host action is needed. Antigravity executes the call and supplies its result in the next request. Use prior tool results as observations.');
  return {
    instructions: instructions.join('\n\n'), history: messages.flatMap(historyItems), input, available,
    outputSchema: body.response_format?.json_schema?.schema,
  };
}

export async function completeWithCodex(executable, { model, request, effort, cwd, signal, onText }) {
  const finished = Promise.withResolvers();
  let usage;
  let text = '';
  let threadId;
  const phases = new Map();
  const streamed = new Set();
  function receive({ id, method, params }) {
    if (!params || !threadId || params.threadId !== threadId) return;
    switch (method) {
      case 'item/started':
        if (params.item.type === 'agentMessage') phases.set(params.item.id, params.item.phase);
        break;
      case 'item/agentMessage/delta':
        if (phases.get(params.itemId) !== 'commentary') {
          streamed.add(params.itemId);
          text += params.delta;
          onText(params.delta);
        }
        break;
      case 'item/completed':
        if (params.item.type === 'agentMessage' && params.item.phase !== 'commentary' && !streamed.has(params.item.id)) {
          text += params.item.text;
          onText(params.item.text);
        }
        break;
      case 'thread/tokenUsage/updated':
        usage = params.tokenUsage.total;
        break;
      case 'model/rerouted':
        if (params.toModel !== model) throw new Error(`Codex rerouted the requested model ${model} to ${params.toModel}.`);
        break;
      case 'item/tool/call': {
        if (id === undefined || params.namespace !== namespace || !request.available.has(params.tool)) throw new Error('Codex requested an undeclared host tool.');
        finished.resolve({ text, tool: { id: params.callId, type: 'function', function: { name: params.tool, arguments: JSON.stringify(params.arguments) } }, usage });
        // This completion hands control back to Antigravity. Closing the ephemeral
        // process discards its paused turn; the next request carries the tool result.
        return true;
      }
      case 'turn/completed':
        if (params.turn.status !== 'completed') throw new Error(params.turn.error?.message ?? `Codex turn ${params.turn.status}.`);
        finished.resolve({ text, usage });
        break;
    }
  }
  return withAppServer(executable, { cwd, signal, onMessage: receive }, async (rpc) => {
    const account = await readAccount(rpc);
    if (account?.type !== 'chatgpt') throw new Error(loginMessage);
    // Codex merges config tables. An empty mcp_servers table still inherits
    // user servers, so disable each one for this ephemeral thread.
    const { config } = await rpc('config/read', { cwd });
    const disabledServers = Object.fromEntries(Object.keys(config.mcp_servers ?? {}).map((name) => [name, { enabled: false }]));
    const tools = [...request.available.values()];
    const started = await rpc('thread/start', {
      cwd, model, modelProvider: 'openai', allowProviderModelFallback: false, ephemeral: true,
      approvalPolicy: 'never', sandbox: 'read-only', environments: [], selectedCapabilityRoots: [],
      config: { mcp_servers: disabledServers }, baseInstructions: request.instructions,
      dynamicTools: tools.length ? [{ type: 'namespace', name: namespace, description: 'Tools executed by Antigravity.', tools }] : [],
    });
    if (started.model !== model) throw new Error(`Codex selected ${started.model} instead of the requested model ${model}.`);
    threadId = started.thread.id;
    if (request.history.length) await rpc('thread/inject_items', { threadId, items: request.history });
    await rpc('turn/start', { threadId, input: request.input, effort, outputSchema: request.outputSchema });
    return finished.promise;
  });
}
