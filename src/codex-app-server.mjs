import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { codexEnvironment } from './codex.mjs';
import metadata from '../package.json' with { type: 'json' };

// Each client owns its stdio process. Ending a host request also ends pending Codex work.
export async function withAppServer(executable, { cwd, signal, onMessage }, use) {
  signal?.throwIfAborted();
  const args = ['app-server', '--disable', 'apps', '--disable', 'plugins', '--disable', 'hooks',
    '-c', 'mcp_servers={}', '-c', 'model_provider="openai"', '-c', 'forced_login_method="chatgpt"'];
  if (onMessage) args.push('--disable', 'shell_tool', '--disable', 'multi_agent', '--disable', 'multi_agent_v2', '-c', 'web_search="disabled"');
  const child = spawn(executable, args, { cwd, env: codexEnvironment(executable), stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  const stopped = Promise.withResolvers();
  let nextId = 0;
  let stderr = '';
  let closed = false;
  const stop = (error) => stopped.reject(error);
  const onAbort = () => stop(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-1000); });
  child.once('error', (error) => stop(new Error(`Could not start Codex app-server (${error.code ?? error.message}).`)));
  child.once('close', (code) => {
    closed = true;
    stop(new Error(`Codex app-server exited (${code ?? 'signal'}). ${stderr.trim()}`.trim()));
  });
  child.stdin.on('error', stop);
  function send(message) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }
  lines.on('line', (line) => {
    try {
      const message = JSON.parse(line);
      if (message.method) {
        const handled = onMessage?.(message);
        if (message.id !== undefined && !handled) {
          send({ id: message.id, error: { code: -32601, message: 'Unsupported server request' } });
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
    const timer = setTimeout(() => reply.reject(new Error(`Timed out waiting for Codex app-server ${method}.`)), 20_000);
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
    await rpc('initialize', { clientInfo: { name: 'codex-delegate', version: metadata.version }, capabilities: { experimentalApi: Boolean(onMessage) } });
    send({ method: 'initialized' });
    return use(rpc);
  }
  try {
    return await Promise.race([stopped.promise, start()]);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    for (const entry of pending.values()) entry.reject(new Error('Codex app-server closed.'));
    lines.close();
    child.stdin.destroy();
    if (!closed) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 1500);
      timer.unref();
      child.once('close', () => clearTimeout(timer));
    }
  }
}

export async function readAccount(rpc) {
  const { account } = await rpc('account/read', { refreshToken: false });
  if (account !== null && typeof account?.type !== 'string') throw new Error('Codex app-server account/read returned an invalid account.');
  return account;
}

export const loginMessage = 'Local Codex CLI is not logged in with ChatGPT. Run "codex login" first.';
