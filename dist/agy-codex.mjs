#!/usr/bin/env node

// src/agy-codex.mjs
import { execFile, spawn as spawn2 } from "node:child_process";
import { once as once2 } from "node:events";
import { access as access2 } from "node:fs/promises";
import { constants as constants2 } from "node:fs";
import { homedir as homedir3 } from "node:os";
import { delimiter as delimiter2, isAbsolute as isAbsolute2, join as join4 } from "node:path";
import { promisify } from "node:util";

// src/gateway.mjs
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp as mkdtemp2, rm as rm2 } from "node:fs/promises";
import { tmpdir as tmpdir2 } from "node:os";
import { join as join3 } from "node:path";

// src/codex.mjs
import { constants } from "node:fs";
import { access, chmod, lstat, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
var posix = process.platform !== "win32";
var timeoutMs = 10 * 60 * 1e3;
function codexEnvironment(executable) {
  const env = { ...process.env };
  for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "AGY_LLM_GATEWAY_API_KEY", "AGY_LLM_GATEWAY_HEADERS"]) delete env[key];
  env.PATH = [.../* @__PURE__ */ new Set([dirname(process.execPath), dirname(executable), ...(env.PATH ?? "").split(delimiter).filter(isAbsolute)])].join(delimiter);
  return env;
}
async function findCodex() {
  const override = process.env.CODEX_DELEGATE_BIN;
  if (override) {
    if (!isAbsolute(override)) throw new Error("CODEX_DELEGATE_BIN must be an absolute executable path.");
    try {
      await access(override, constants.X_OK);
      if (!(await stat(override)).isFile()) throw new Error();
      return override;
    } catch {
      throw new Error("The Codex executable specified by CODEX_DELEGATE_BIN is unavailable.");
    }
  }
  const home = homedir();
  const directories = [
    ...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute),
    dirname(process.execPath),
    join(home, ".local", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".asdf", "shims"),
    join(home, ".local", "share", "mise", "shims"),
    join(home, ".npm-global", "bin"),
    "/opt/homebrew/bin",
    "/opt/local/bin",
    "/usr/local/bin",
    "/usr/bin"
  ];
  const filename = posix ? "codex" : "codex.exe";
  const candidates = directories.map((directory) => join(directory, filename));
  if (posix) {
    const nvmVersions = join(process.env.NVM_DIR || join(home, ".nvm"), "versions", "node");
    const installed = await readdir(nvmVersions).catch(() => []);
    for (const version of installed.filter((name) => /^v\d+\.\d+\.\d+$/.test(name)).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))) {
      candidates.push(join(nvmVersions, version, "bin", filename));
    }
  }
  if (process.platform === "darwin") {
    for (const apps of ["/Applications", join(home, "Applications")]) {
      candidates.push(
        join(apps, "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
        join(apps, "Codex.app/Contents/Resources/codex")
      );
    }
  }
  for (const executable of new Set(candidates)) {
    try {
      await access(executable, constants.X_OK);
      if ((await stat(executable)).isFile()) return executable;
    } catch {
    }
  }
  throw new Error("Codex CLI was not found. Install it or set CODEX_DELEGATE_BIN to its absolute path.");
}

// src/codex-models.mjs
import { readFile as readFile2 } from "node:fs/promises";
import { homedir as homedir2 } from "node:os";
import { join as join2 } from "node:path";

// src/codex-app-server.mjs
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// package.json
var package_default = {
  name: "codex-delegate",
  version: "0.4.0",
  private: true,
  type: "module",
  engines: {
    node: ">=22"
  },
  scripts: {
    build: "esbuild src/mcp-server.mjs src/agy-codex.mjs --bundle --platform=node --target=node22 --format=esm --outdir=dist --out-extension:.js=.mjs",
    package: "node scripts/package.mjs",
    test: "npm run build && node --test"
  },
  dependencies: {
    "@modelcontextprotocol/server": "2.4.0",
    zod: "4.6.7"
  },
  devDependencies: {
    esbuild: "0.28.2"
  }
};

// src/codex-app-server.mjs
async function withAppServer(executable, { cwd, signal, onMessage }, use) {
  signal?.throwIfAborted();
  const args = [
    "app-server",
    "--disable",
    "apps",
    "--disable",
    "plugins",
    "--disable",
    "hooks",
    "-c",
    "mcp_servers={}",
    "-c",
    'model_provider="openai"',
    "-c",
    'forced_login_method="chatgpt"'
  ];
  if (onMessage) args.push("--disable", "shell_tool", "--disable", "multi_agent", "--disable", "multi_agent_v2", "-c", 'web_search="disabled"');
  const child = spawn(executable, args, { cwd, env: codexEnvironment(executable), stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = /* @__PURE__ */ new Map();
  const stopped = Promise.withResolvers();
  let nextId = 0;
  let stderr = "";
  let closed = false;
  const stop = (error) => stopped.reject(error);
  const onAbort = () => stop(signal.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-1e3);
  });
  child.once("error", (error) => stop(new Error(`Could not start Codex app-server (${error.code ?? error.message}).`)));
  child.once("close", (code) => {
    closed = true;
    stop(new Error(`Codex app-server exited (${code ?? "signal"}). ${stderr.trim()}`.trim()));
  });
  child.stdin.on("error", stop);
  function send(message) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}
`);
  }
  lines.on("line", (line) => {
    try {
      const message = JSON.parse(line);
      if (message.method) {
        const handled = onMessage?.(message);
        if (message.id !== void 0 && !handled) {
          send({ id: message.id, error: { code: -32601, message: "Unsupported server request" } });
        }
        return;
      }
      const entry = pending.get(message.id);
      if (!entry) return;
      if (message.error) entry.reject(new Error(`Codex app-server ${entry.method} failed: ${message.error.message}`));
      else entry.resolve(message.result);
    } catch (error) {
      stop(error);
    }
  });
  async function rpc(method, params) {
    const id = ++nextId;
    const reply = Promise.withResolvers();
    const timer = setTimeout(() => reply.reject(new Error(`Timed out waiting for Codex app-server ${method}.`)), 2e4);
    pending.set(id, { ...reply, method });
    try {
      send({ id, method, params });
      return await reply.promise;
    } finally {
      pending.delete(id);
      clearTimeout(timer);
    }
  }
  async function start() {
    await rpc("initialize", { clientInfo: { name: "codex-delegate", version: package_default.version }, capabilities: { experimentalApi: Boolean(onMessage) } });
    send({ method: "initialized" });
    return use(rpc);
  }
  try {
    return await Promise.race([stopped.promise, start()]);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    for (const entry of pending.values()) entry.reject(new Error("Codex app-server closed."));
    lines.close();
    child.stdin.destroy();
    if (!closed) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 1500);
      timer.unref();
      child.once("close", () => clearTimeout(timer));
    }
  }
}
async function readAccount(rpc) {
  const { account } = await rpc("account/read", { refreshToken: false });
  if (account !== null && typeof account?.type !== "string") throw new Error("Codex app-server account/read returned an invalid account.");
  return account;
}
var loginMessage = 'Local Codex CLI is not logged in with ChatGPT. Run "codex login" first.';

// src/codex-models.mjs
var AccountReadError = class extends Error {
};
function normalizeModel(raw) {
  if (!raw || typeof raw !== "object") return null;
  const model = raw.model ?? raw.slug ?? raw.id;
  if (typeof model !== "string" || !model) return null;
  const effortsRaw = raw.supportedReasoningEfforts ?? raw.supported_reasoning_levels ?? [];
  const efforts = Array.isArray(effortsRaw) ? effortsRaw.map((item) => typeof item === "string" ? item : item?.reasoningEffort ?? item?.effort).filter((val) => typeof val === "string" && val) : [];
  return {
    model,
    display_name: raw.displayName ?? raw.display_name ?? model,
    is_default: Boolean(raw.isDefault),
    default_reasoning_effort: raw.defaultReasoningEffort ?? raw.default_reasoning_level ?? "medium",
    supported_reasoning_efforts: efforts
  };
}
async function readPages(rpc, includeHidden) {
  const models = /* @__PURE__ */ new Map();
  const seen = /* @__PURE__ */ new Set();
  let cursor;
  do {
    const page = await rpc("model/list", { modelProvider: "openai", includeHidden, ...cursor ? { cursor } : {} });
    const rows = page?.data ?? page?.models;
    if (!Array.isArray(rows)) throw new Error("Codex app-server model/list returned an invalid model response.");
    for (const row of rows) {
      const entry = normalizeModel(row);
      if (entry && (includeHidden || !row.hidden)) models.set(entry.model, entry);
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error("Codex app-server model/list repeated a pagination cursor.");
    seen.add(cursor);
  } while (cursor);
  return [...models.values()];
}
async function queryViaAppServer(executable, includeHidden, options) {
  return withAppServer(executable, options, async (rpc) => {
    let account;
    try {
      account = await readAccount(rpc);
    } catch (error) {
      throw new AccountReadError(error.message);
    }
    if (account?.type !== "chatgpt") {
      return { authenticated: false, auth_type: account?.type ?? null, auth_error: loginMessage, models: [] };
    }
    const [models, limits] = await Promise.all([
      readPages(rpc, includeHidden),
      options.rateLimits ? rpc("account/rateLimits/read", {}).then((value) => ({ value }), (error) => ({ error })) : {}
    ]);
    return {
      authenticated: true,
      auth_type: "chatgpt",
      plan_type: account.planType ?? null,
      source: "app-server",
      models,
      rate_limits: limits.value ?? null,
      ...limits.error ? { rate_limits_note: limits.error.message } : {}
    };
  });
}
async function readModelsCacheFallback(includeHidden, appServerError) {
  const codexHome = process.env.CODEX_HOME || join2(homedir2(), ".codex");
  const cachePath = join2(codexHome, "models_cache.json");
  const raw = JSON.parse(await readFile2(cachePath, "utf8"));
  const rawModels = Array.isArray(raw?.models) ? raw.models : [];
  const filtered = includeHidden ? rawModels : rawModels.filter((m) => m?.visibility !== "hide");
  const models = filtered.map(normalizeModel).filter(Boolean);
  return {
    authenticated: null,
    auth_type: "chatgpt_cache_fallback",
    source: "cache",
    note: `app-server query failed (${appServerError}); loaded local models_cache.json.`,
    models,
    rate_limits: null
  };
}
async function listCodexModels(executable, { includeHidden = false, allowCache = true, rateLimits = true, cwd, signal } = {}) {
  try {
    return await queryViaAppServer(executable, includeHidden, { rateLimits, cwd, signal });
  } catch (error) {
    if (!allowCache || signal?.aborted || error instanceof AccountReadError) throw error;
    try {
      return await readModelsCacheFallback(includeHidden, error.message);
    } catch {
      throw error;
    }
  }
}

// src/codex-completion.mjs
var namespace = "antigravity";
var toolNamePattern = /^[A-Za-z0-9_-]{1,64}$/;
function contentParts(content) {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) throw new Error("Expected text or a list of message content parts.");
  return content.map((part) => {
    if (part.type === "text" && typeof part.text === "string") return { type: "text", text: part.text };
    if (part.type === "image_url" && typeof part.image_url?.url === "string" && /^(data:image\/|https?:\/\/)/i.test(part.image_url.url)) {
      return { type: "image", url: part.image_url.url };
    }
    throw new Error(`Unsupported Antigravity message part: ${part.type}`);
  });
}
function textContent(content) {
  return contentParts(content).map((part) => {
    if (part.type !== "text") throw new Error("Expected text in a system or tool message.");
    return part.text;
  }).join("\n");
}
function historyItems(message) {
  if (message.role === "tool") {
    return [{ type: "function_call_output", call_id: message.tool_call_id, output: textContent(message.content) }];
  }
  if (!["user", "assistant", "developer", "system"].includes(message.role)) throw new Error(`Unsupported message role: ${message.role}`);
  const items = [];
  if (message.content != null) {
    const content = contentParts(message.content).map((part) => part.type === "image" ? { type: "input_image", image_url: part.url } : { type: message.role === "assistant" ? "output_text" : "input_text", text: part.text });
    items.push({ type: "message", role: message.role, content });
  }
  for (const call of message.tool_calls ?? []) {
    items.push({ type: "function_call", namespace, call_id: call.id, name: call.function.name, arguments: call.function.arguments });
  }
  return items;
}
function prepareCompletion(body) {
  if (!Array.isArray(body.messages) || !body.messages.length) throw new Error("Expected a non-empty messages array.");
  const messages = [...body.messages];
  const instructions = [];
  while (messages[0]?.role === "system" || messages[0]?.role === "developer") instructions.push(textContent(messages.shift().content));
  const last = messages.at(-1);
  const input = last?.role === "user" ? contentParts(messages.pop().content) : [{ type: "text", text: "Continue from the conversation and the tool results above." }];
  const available = /* @__PURE__ */ new Map();
  for (const { type, function: fn } of body.tools ?? []) {
    if (type !== "function" || !toolNamePattern.test(fn?.name ?? "") || available.has(fn.name)) throw new Error("Invalid or duplicate Antigravity function name.");
    available.set(fn.name, { type: "function", name: fn.name, description: fn.description ?? "", inputSchema: fn.parameters ?? { type: "object", properties: {} } });
  }
  if (body.tool_choice === "none") available.clear();
  else if (body.tool_choice?.function?.name) {
    const name = body.tool_choice.function.name;
    if (!available.has(name)) throw new Error("The requested tool is unavailable.");
    for (const key of available.keys()) if (key !== name) available.delete(key);
    instructions.push(`Use the ${namespace}.${name} function for this response.`);
  } else if (body.tool_choice === "required") instructions.push("Use one of the supplied Antigravity functions for this response.");
  instructions.push("You are the model for this Antigravity turn. Use the supplied antigravity functions when a host action is needed. Antigravity executes the call and supplies its result in the next request. Use prior tool results as observations.");
  return {
    instructions: instructions.join("\n\n"),
    history: messages.flatMap(historyItems),
    input,
    available,
    outputSchema: body.response_format?.json_schema?.schema
  };
}
async function completeWithCodex(executable, { model, request, effort, cwd, signal, onText }) {
  const finished = Promise.withResolvers();
  let usage;
  let text = "";
  let threadId;
  const phases = /* @__PURE__ */ new Map();
  const streamed = /* @__PURE__ */ new Set();
  function receive({ id, method, params }) {
    if (!params || !threadId || params.threadId !== threadId) return;
    switch (method) {
      case "item/started":
        if (params.item.type === "agentMessage") phases.set(params.item.id, params.item.phase);
        break;
      case "item/agentMessage/delta":
        if (phases.get(params.itemId) !== "commentary") {
          streamed.add(params.itemId);
          text += params.delta;
          onText(params.delta);
        }
        break;
      case "item/completed":
        if (params.item.type === "agentMessage" && params.item.phase !== "commentary" && !streamed.has(params.item.id)) {
          text += params.item.text;
          onText(params.item.text);
        }
        break;
      case "thread/tokenUsage/updated":
        usage = params.tokenUsage.total;
        break;
      case "model/rerouted":
        if (params.toModel !== model) throw new Error(`Codex rerouted the requested model ${model} to ${params.toModel}.`);
        break;
      case "item/tool/call": {
        if (id === void 0 || params.namespace !== namespace || !request.available.has(params.tool)) throw new Error("Codex requested an undeclared host tool.");
        finished.resolve({ text, tool: { id: params.callId, type: "function", function: { name: params.tool, arguments: JSON.stringify(params.arguments) } }, usage });
        return true;
      }
      case "turn/completed":
        if (params.turn.status !== "completed") throw new Error(params.turn.error?.message ?? `Codex turn ${params.turn.status}.`);
        finished.resolve({ text, usage });
        break;
    }
  }
  return withAppServer(executable, { cwd, signal, onMessage: receive }, async (rpc) => {
    const account = await readAccount(rpc);
    if (account?.type !== "chatgpt") throw new Error(loginMessage);
    const { config } = await rpc("config/read", { cwd });
    const disabledServers = Object.fromEntries(Object.keys(config.mcp_servers ?? {}).map((name) => [name, { enabled: false }]));
    const tools = [...request.available.values()];
    const started = await rpc("thread/start", {
      cwd,
      model,
      modelProvider: "openai",
      allowProviderModelFallback: false,
      ephemeral: true,
      approvalPolicy: "never",
      sandbox: "read-only",
      environments: [],
      selectedCapabilityRoots: [],
      config: { mcp_servers: disabledServers },
      baseInstructions: request.instructions,
      dynamicTools: tools.length ? [{ type: "namespace", name: namespace, description: "Tools executed by Antigravity.", tools }] : []
    });
    if (started.model !== model) throw new Error(`Codex selected ${started.model} instead of the requested model ${model}.`);
    threadId = started.thread.id;
    if (request.history.length) await rpc("thread/inject_items", { threadId, items: request.history });
    await rpc("turn/start", { threadId, input: request.input, effort, outputSchema: request.outputSchema });
    return finished.promise;
  });
}

// src/gateway.mjs
function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32 * 1024 * 1024) throw new Error("Antigravity request exceeds 32 MiB.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function openAIUsage(usage) {
  if (!usage) return void 0;
  return {
    prompt_tokens: usage.inputTokens,
    completion_tokens: usage.outputTokens,
    total_tokens: usage.totalTokens,
    prompt_tokens_details: { cached_tokens: usage.cachedInputTokens },
    completion_tokens_details: { reasoning_tokens: usage.reasoningOutputTokens }
  };
}
async function serveCompletion(res, body, options) {
  const meta = { id: `chatcmpl-${randomUUID()}`, created: Math.floor(Date.now() / 1e3), model: body.model };
  const chunk = (choices, usage2) => res.write(`data: ${JSON.stringify({ ...meta, object: "chat.completion.chunk", choices, usage: usage2 })}

`);
  function delta(data, finish_reason = null) {
    if (!res.headersSent) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      chunk([{ index: 0, delta: { role: "assistant" }, finish_reason: null }]);
    }
    chunk([{ index: 0, delta: data, finish_reason }]);
  }
  const { text, tool, usage } = await completeWithCodex(options.executable, {
    ...options,
    model: body.model,
    onText: body.stream ? (content) => delta({ content }) : () => {
    }
  });
  const reason = tool ? "tool_calls" : "stop";
  if (body.stream) {
    if (tool) delta({ tool_calls: [{ index: 0, ...tool }] });
    delta({}, reason);
    if (body.stream_options?.include_usage && usage) chunk([], openAIUsage(usage));
    res.end("data: [DONE]\n\n");
  } else {
    const message = { role: "assistant", content: text || (tool ? null : ""), ...tool ? { tool_calls: [tool] } : {} };
    json(res, 200, { ...meta, object: "chat.completion", choices: [{ index: 0, message, finish_reason: reason }], usage: openAIUsage(usage) });
  }
  return tool?.function.name;
}
async function startGateway({ trace = () => {
} } = {}) {
  const executable = await findCodex();
  const cwd = await mkdtemp2(join3(tmpdir2(), "agy-codex-gateway-"));
  const shutdown = new AbortController();
  const key = randomBytes(32).toString("hex");
  const bearer = Buffer.from(`Bearer ${key}`);
  let server;
  try {
    const catalog = await listCodexModels(executable, { allowCache: false, rateLimits: false, cwd });
    if (!catalog.authenticated) throw new Error(catalog.auth_error);
    const byId = new Map(catalog.models.map((entry) => [entry.model, entry]));
    const defaultModel = catalog.models.find((entry) => entry.is_default)?.model;
    const models = [.../* @__PURE__ */ new Set([...defaultModel ? [defaultModel] : [], ...byId.keys()])];
    if (!models.length || models.some((id) => !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(id))) throw new Error("Codex returned an empty or invalid picker catalog.");
    server = createServer(async (req, res) => {
      const auth = Buffer.from(req.headers.authorization ?? "");
      if (auth.length !== bearer.length || !timingSafeEqual(auth, bearer)) return json(res, 401, { error: { message: "Invalid gateway credential." } });
      const path = req.url?.split("?")[0];
      if (req.method === "GET" && path === "/v1/models") {
        return json(res, 200, { object: "list", data: models.map((id) => ({ id, object: "model", owned_by: "codex" })) });
      }
      if (req.method === "POST" && path?.startsWith("/v1beta:")) return json(res, 200, {});
      if (req.method !== "POST" || path !== "/v1/chat/completions") return json(res, 404, { error: { message: "Unknown gateway endpoint." } });
      const disconnect = new AbortController();
      res.once("close", () => {
        if (!res.writableEnded) disconnect.abort();
      });
      let status = 400;
      let model;
      try {
        const body = await readBody(req);
        model = body?.model;
        if (!byId.has(model)) return json(res, 404, { error: { message: "Requested model is absent from the authenticated Codex catalog." } });
        const request = prepareCompletion(body);
        const effort = body.reasoning_effort;
        if (effort && !byId.get(model).supported_reasoning_efforts.includes(effort)) {
          throw new Error(`Unsupported reasoning_effort for ${model}.`);
        }
        status = 502;
        const signal = AbortSignal.any([shutdown.signal, disconnect.signal, AbortSignal.timeout(6e5)]);
        trace(`request ${model}`);
        const name = await serveCompletion(res, body, { executable, cwd, signal, request, effort });
        trace(`completed ${model}${name ? ` tool=${name}` : ""}`);
      } catch (error) {
        if (disconnect.signal.aborted || shutdown.signal.aborted || res.destroyed) return;
        trace(`failed ${byId.has(model) ? model : "request"}`);
        const payload = { error: { message: error.message, type: status === 400 ? "invalid_request_error" : "codex_error" } };
        if (res.headersSent) res.end(`data: ${JSON.stringify(payload)}

`);
        else json(res, status, payload);
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${server.address().port}`;
    return {
      executable,
      models,
      env: { AGY_LLM_GATEWAY_URL: url, AGY_LLM_GATEWAY_API_KEY: key, AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai", AGY_LLM_GATEWAY_MODELS: models.join(",") },
      async close() {
        shutdown.abort();
        server.closeAllConnections();
        await new Promise((resolve2) => server.close(resolve2));
        await rm2(cwd, { recursive: true, force: true });
      }
    };
  } catch (error) {
    server?.close();
    await rm2(cwd, { recursive: true, force: true });
    throw error;
  }
}

// src/agy-codex.mjs
async function cliBinary() {
  const name = process.platform === "win32" ? "agy.exe" : "agy";
  const dirs = [...(process.env.PATH ?? "").split(delimiter2).filter(isAbsolute2), join4(homedir3(), ".local", "bin")];
  for (const dir of dirs) {
    const file = join4(dir, name);
    try {
      await access2(file, constants2.X_OK);
      return file;
    } catch {
    }
  }
  throw new Error("Antigravity CLI (agy) was not found.");
}
async function main() {
  const args = process.argv.slice(2);
  const desktop = args[0] === "--desktop";
  if (desktop) args.shift();
  if (args[0] === "--help-launcher") {
    console.log("Usage: node dist/agy-codex.mjs [agy arguments...]\n       node dist/agy-codex.mjs --desktop   (macOS)\nSet CODEX_DELEGATE_TRACE=1 to print only model IDs, tool names and outcomes.");
    return;
  }
  let executable;
  if (desktop) {
    if (process.platform !== "darwin") throw new Error("The desktop launcher currently supports macOS.");
    executable = "/Applications/Antigravity.app/Contents/MacOS/Antigravity";
    await access2(executable, constants2.X_OK);
    const { stdout } = await promisify(execFile)("/bin/ps", ["-U", String(process.getuid()), "-o", "comm="]);
    if (stdout.split("\n").some((line) => line.trim() === executable)) {
      throw new Error("Antigravity \u6B63\u5728\u8FD0\u884C\u3002\u7B49\u73B0\u6709\u4EFB\u52A1\u7ED3\u675F\u540E\uFF0C\u7528 \u2318Q \u5B8C\u5168\u9000\u51FA\uFF0C\u518D\u6253\u5F00\u6B64\u542F\u52A8\u5668\u4EE5\u8F7D\u5165 Codex \u6A21\u578B\u3002");
    }
  } else {
    executable = await cliBinary();
  }
  const trace = process.env.CODEX_DELEGATE_TRACE === "1" ? (line) => console.error(`[codex-delegate] ${line}`) : void 0;
  const gateway = await startGateway({ trace });
  let child;
  const interrupt = () => child?.kill("SIGINT");
  const stop = () => child?.kill("SIGTERM");
  try {
    console.error(`[codex-delegate] ${gateway.models.length} models from ${gateway.executable}`);
    child = spawn2(executable, args, { env: { ...process.env, ...gateway.env }, stdio: desktop ? "ignore" : "inherit" });
    process.on("SIGINT", interrupt);
    process.once("SIGTERM", stop);
    process.once("SIGHUP", stop);
    const [code, signal] = await once2(child, "exit");
    process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1);
  } finally {
    process.removeListener("SIGINT", interrupt);
    for (const signal of ["SIGTERM", "SIGHUP"]) process.removeListener(signal, stop);
    await gateway.close();
  }
}
main().catch((error) => {
  console.error(`[codex-delegate] ${error.message}`);
  process.exitCode = 1;
});
