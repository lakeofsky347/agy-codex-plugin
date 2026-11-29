import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findCodex } from './codex.mjs';
import { listCodexModels } from './codex-models.mjs';
import { completeWithCodex, prepareCompletion } from './codex-completion.mjs';

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32 * 1024 * 1024) throw new Error('Antigravity request exceeds 32 MiB.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function openAIUsage(usage) {
  if (!usage) return undefined;
  return {
    prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens, total_tokens: usage.totalTokens,
    prompt_tokens_details: { cached_tokens: usage.cachedInputTokens },
    completion_tokens_details: { reasoning_tokens: usage.reasoningOutputTokens },
  };
}

async function serveCompletion(res, body, options) {
  const meta = { id: `chatcmpl-${randomUUID()}`, created: Math.floor(Date.now() / 1000), model: body.model };
  const chunk = (choices, usage) => res.write(`data: ${JSON.stringify({ ...meta, object: 'chat.completion.chunk', choices, usage })}\n\n`);
  function delta(data, finish_reason = null) {
    if (!res.headersSent) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      chunk([{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]);
    }
    chunk([{ index: 0, delta: data, finish_reason }]);
  }
  const { text, tool, usage } = await completeWithCodex(options.executable, {
    ...options, model: body.model, onText: body.stream ? (content) => delta({ content }) : () => {},
  });
  const reason = tool ? 'tool_calls' : 'stop';
  if (body.stream) {
    if (tool) delta({ tool_calls: [{ index: 0, ...tool }] });
    delta({}, reason);
    if (body.stream_options?.include_usage && usage) chunk([], openAIUsage(usage));
    res.end('data: [DONE]\n\n');
  } else {
    const message = { role: 'assistant', content: text || (tool ? null : ''), ...(tool ? { tool_calls: [tool] } : {}) };
    json(res, 200, { ...meta, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: reason }], usage: openAIUsage(usage) });
  }
  return tool?.function.name;
}

export async function startGateway({ trace = () => {} } = {}) {
  const executable = await findCodex();
  const cwd = await mkdtemp(join(tmpdir(), 'agy-codex-gateway-'));
  const shutdown = new AbortController();
  const key = randomBytes(32).toString('hex');
  const bearer = Buffer.from(`Bearer ${key}`);
  let server;
  try {
    const catalog = await listCodexModels(executable, { allowCache: false, rateLimits: false, cwd });
    if (!catalog.authenticated) throw new Error(catalog.auth_error);
    const byId = new Map(catalog.models.map((entry) => [entry.model, entry]));
    const defaultModel = catalog.models.find((entry) => entry.is_default)?.model;
    const models = [...new Set([...(defaultModel ? [defaultModel] : []), ...byId.keys()])];
    if (!models.length || models.some((id) => !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(id))) throw new Error('Codex returned an empty or invalid picker catalog.');
    server = createServer(async (req, res) => {
      const auth = Buffer.from(req.headers.authorization ?? '');
      if (auth.length !== bearer.length || !timingSafeEqual(auth, bearer)) return json(res, 401, { error: { message: 'Invalid gateway credential.' } });
      const path = req.url?.split('?')[0];
      if (req.method === 'GET' && path === '/v1/models') {
        return json(res, 200, { object: 'list', data: models.map((id) => ({ id, object: 'model', owned_by: 'codex' })) });
      }
      if (req.method === 'POST' && path?.startsWith('/v1beta:')) return json(res, 200, {});
      if (req.method !== 'POST' || path !== '/v1/chat/completions') return json(res, 404, { error: { message: 'Unknown gateway endpoint.' } });
      const disconnect = new AbortController();
      res.once('close', () => { if (!res.writableEnded) disconnect.abort(); });
      let status = 400;
      let model;
      try {
        const body = await readBody(req);
        model = body?.model;
        if (!byId.has(model)) return json(res, 404, { error: { message: 'Requested model is absent from the authenticated Codex catalog.' } });
        const request = prepareCompletion(body);
        const effort = body.reasoning_effort;
        if (effort && !byId.get(model).supported_reasoning_efforts.includes(effort)) {
          throw new Error(`Unsupported reasoning_effort for ${model}.`);
        }
        status = 502;
        const signal = AbortSignal.any([shutdown.signal, disconnect.signal, AbortSignal.timeout(600_000)]);
        trace(`request ${model}`);
        const name = await serveCompletion(res, body, { executable, cwd, signal, request, effort });
        trace(`completed ${model}${name ? ` tool=${name}` : ''}`);
      } catch (error) {
        if (disconnect.signal.aborted || shutdown.signal.aborted || res.destroyed) return;
        trace(`failed ${byId.has(model) ? model : 'request'}`);
        const payload = { error: { message: error.message, type: status === 400 ? 'invalid_request_error' : 'codex_error' } };
        if (res.headersSent) res.end(`data: ${JSON.stringify(payload)}\n\n`);
        else json(res, status, payload);
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    return {
      executable, models,
      env: { AGY_LLM_GATEWAY_URL: url, AGY_LLM_GATEWAY_API_KEY: key, AGY_LLM_GATEWAY_WIRE_PROTOCOL: 'openai', AGY_LLM_GATEWAY_MODELS: models.join(',') },
      async close() {
        shutdown.abort(); server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await rm(cwd, { recursive: true, force: true });
      },
    };
  } catch (error) {
    server?.close();
    await rm(cwd, { recursive: true, force: true });
    throw error;
  }
}
