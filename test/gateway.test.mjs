import assert from 'node:assert/strict';
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startGateway } from '../src/gateway.mjs';

function environment(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'agy-gateway-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'codex.mjs');
  await copyFile(new URL('./fake-codex.fixture', import.meta.url), bin);
  await chmod(bin, 0o755);
  environment(t, { CODEX_DELEGATE_BIN: bin, CODEX_HOME: root, OPENAI_API_KEY: 'fixture' });
  return root;
}

async function launch(t) {
  const gw = await startGateway();
  t.after(() => gw.close());
  const url = gw.env.AGY_LLM_GATEWAY_URL;
  const headers = { authorization: `Bearer ${gw.env.AGY_LLM_GATEWAY_API_KEY}`, 'content-type': 'application/json' };
  const post = (body, signal) => fetch(url + '/v1/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal });
  return { gw, url, headers, post };
}

const model = 'gpt-6.2-astra';
const messages = [{ role: 'user', content: 'test model' }];

test('gateway publishes every live picker page, requires the per-launch key and uses the selected model', async (t) => {
  await fixture(t);
  environment(t, { FAKE_CODEX_PAGINATE: 'yes' });
  const { gw, url, headers, post } = await launch(t);
  assert.equal(new URL(url).hostname, '127.0.0.1');
  assert.equal((await fetch(url + '/v1/models')).status, 401);
  const list = await (await fetch(url + '/v1/models', { headers })).json();
  assert.deepEqual(list.data.map((x) => x.id), ['gpt-6.2-sol', model]);
  assert.equal(gw.env.AGY_LLM_GATEWAY_MODELS, 'gpt-6.2-sol,' + model);
  const reply = await (await post({ model, messages })).json();
  assert.deepEqual(JSON.parse(reply.choices[0].message.content), { model, ephemeral: true, environments: [], disabled: true, hasKey: false });
  assert.equal(reply.usage.total_tokens, 9);
  assert.equal((await post({ model: 'missing', messages })).status, 404);
  environment(t, { FAKE_CODEX_WRONG_MODEL: 'unexpected-model' });
  assert.match((await (await post({ model, messages })).json()).error.message, /instead of the requested model/);
});

test('one host tool handoff and its matching output survive streaming and a new Codex process', async (t) => {
  await fixture(t);
  const { post } = await launch(t);
  const prompt = [{ role: 'user', content: 'call host' }];
  const tools = [{ type: 'function', function: { name: 'read_file', description: 'Read a file', parameters: { type: 'object' } } }];
  const response = await post({ model, messages: prompt, tools, stream: true });
  const wire = await response.text();
  assert.match(response.headers.get('content-type'), /event-stream/);
  assert.ok(wire.endsWith('data: [DONE]\n\n'));
  const events = wire.split('\n\n').filter((s) => s && !s.includes('[DONE]')).map((s) => JSON.parse(s.slice(6)));
  assert.equal(events.at(-1).choices[0].finish_reason, 'tool_calls');
  const { index, ...call } = events[1].choices[0].delta.tool_calls[0];
  assert.equal(index, 0);
  assert.deepEqual(call, { id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{"path":"sample"}' } });
  const followup = [...prompt, { role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: call.id, content: 'proof-from-host' }];
  const final = await (await post({ model, messages: followup, tools, stream: true, stream_options: { include_usage: true } })).text();
  assert.equal(final.match(/proof-from-host/g)?.length, 1);
  assert.match(final, /"total_tokens":9/);
});

test('gateway refuses a cached catalog, a signed-out account, and a login lost after launch', async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'cached' }] }));
  const { post } = await launch(t);
  environment(t, { FAKE_CODEX_AUTH_MODE: 'none' });
  assert.match((await (await post({ model, messages })).json()).error.message, /not logged in with ChatGPT/);
  await assert.rejects(startGateway(), /not logged in with ChatGPT/);
  process.env.FAKE_CODEX_AUTH_MODE = 'chatgpt';
  environment(t, { FAKE_CODEX_RPC_ERROR: 'model/list' });
  await assert.rejects(startGateway(), /model\/list failed/);
});

test('disconnecting from a running completion terminates the Codex process', async (t) => {
  const root = await fixture(t);
  const { post } = await launch(t);
  const ctrl = new AbortController();
  const response = post({ model, messages: [{ role: 'user', content: 'hold open' }] }, ctrl.signal);
  let pid;
  for (let n = 0; n < 150 && !pid; n++) {
    pid = Number(await readFile(join(root, 'waiting.pid'), 'utf8').catch(() => ''));
    if (!pid) await delay(20);
  }
  assert.ok(pid);
  ctrl.abort();
  await assert.rejects(response, { name: 'AbortError' });
  for (let n = 0; n < 100; n++) {
    try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') return; throw error; }
    await delay(20);
  }
  assert.fail('Codex process survived disconnection.');
});
