import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loginMessage, readAccount, withAppServer } from './codex-app-server.mjs';

class AccountReadError extends Error {}

function normalizeModel(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const model = raw.model ?? raw.slug ?? raw.id;
  if (typeof model !== 'string' || !model) return null;
  const effortsRaw = raw.supportedReasoningEfforts ?? raw.supported_reasoning_levels ?? [];
  const efforts = Array.isArray(effortsRaw)
    ? effortsRaw
        .map((item) => (typeof item === 'string' ? item : (item?.reasoningEffort ?? item?.effort)))
        .filter((val) => typeof val === 'string' && val)
    : [];

  return {
    model,
    display_name: raw.displayName ?? raw.display_name ?? model,
    is_default: Boolean(raw.isDefault),
    default_reasoning_effort: raw.defaultReasoningEffort ?? raw.default_reasoning_level ?? 'medium',
    supported_reasoning_efforts: efforts,
  };
}

async function readPages(rpc, includeHidden) {
  const models = new Map();
  const seen = new Set();
  let cursor;
  do {
    const page = await rpc('model/list', { modelProvider: 'openai', includeHidden, ...(cursor ? { cursor } : {}) });
    const rows = page?.data ?? page?.models;
    if (!Array.isArray(rows)) throw new Error('Codex app-server model/list returned an invalid model response.');
    for (const row of rows) {
      const entry = normalizeModel(row);
      if (entry && (includeHidden || !row.hidden)) models.set(entry.model, entry);
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('Codex app-server model/list repeated a pagination cursor.');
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
    if (account?.type !== 'chatgpt') {
      return { authenticated: false, auth_type: account?.type ?? null, auth_error: loginMessage, models: [] };
    }
    const [models, limits] = await Promise.all([
      readPages(rpc, includeHidden),
      options.rateLimits ? rpc('account/rateLimits/read', {}).then((value) => ({ value }), (error) => ({ error })) : {},
    ]);
    return {
      authenticated: true, auth_type: 'chatgpt', plan_type: account.planType ?? null, source: 'app-server', models,
      rate_limits: limits.value ?? null, ...(limits.error ? { rate_limits_note: limits.error.message } : {}),
    };
  });
}

async function readModelsCacheFallback(includeHidden, appServerError) {
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const cachePath = join(codexHome, 'models_cache.json');
  const raw = JSON.parse(await readFile(cachePath, 'utf8'));
  const rawModels = Array.isArray(raw?.models) ? raw.models : [];
  const filtered = includeHidden
    ? rawModels
    : rawModels.filter((m) => m?.visibility !== 'hide');
  const models = filtered.map(normalizeModel).filter(Boolean);
  return {
    authenticated: null,
    auth_type: 'chatgpt_cache_fallback',
    source: 'cache',
    note: `app-server query failed (${appServerError}); loaded local models_cache.json.`,
    models,
    rate_limits: null,
  };
}

export async function listCodexModels(executable, { includeHidden = false, allowCache = true, rateLimits = true, cwd, signal } = {}) {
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
