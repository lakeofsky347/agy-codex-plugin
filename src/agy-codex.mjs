#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { startGateway } from './gateway.mjs';

async function cliBinary() {
  const name = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const dirs = [...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute), join(homedir(), '.local', 'bin')];
  for (const dir of dirs) {
    const file = join(dir, name);
    try { await access(file, constants.X_OK); return file; } catch { /* Continue searching. */ }
  }
  throw new Error('Antigravity CLI (agy) was not found.');
}

async function main() {
  const args = process.argv.slice(2);
  const desktop = args[0] === '--desktop';
  if (desktop) args.shift();
  if (args[0] === '--help-launcher') {
    console.log('Usage: node dist/agy-codex.mjs [agy arguments...]\n       node dist/agy-codex.mjs --desktop   (macOS)\nSet CODEX_DELEGATE_TRACE=1 to print only model IDs, tool names and outcomes.');
    return;
  }
  let executable;
  if (desktop) {
    if (process.platform !== 'darwin') throw new Error('The desktop launcher currently supports macOS.');
    executable = '/Applications/Antigravity.app/Contents/MacOS/Antigravity';
    await access(executable, constants.X_OK);
    // An already-running Electron instance keeps its original gateway settings.
    // Reuse the user's usual profile on the next launch; a new Electron profile
    // can trigger Antigravity's first-run IDE migration on the existing data.
    const { stdout } = await promisify(execFile)('/bin/ps', ['-U', String(process.getuid()), '-o', 'comm=']);
    if (stdout.split('\n').some((line) => line.trim() === executable)) {
      throw new Error('Antigravity 正在运行。等现有任务结束后，用 ⌘Q 完全退出，再打开此启动器以载入 Codex 模型。');
    }
  } else {
    executable = await cliBinary();
  }
  const trace = process.env.CODEX_DELEGATE_TRACE === '1' ? (line) => console.error(`[codex-delegate] ${line}`) : undefined;
  const gateway = await startGateway({ trace });
  let child;
  const interrupt = () => child?.kill('SIGINT');
  const stop = () => child?.kill('SIGTERM');
  try {
    console.error(`[codex-delegate] ${gateway.models.length} models from ${gateway.executable}`);
    child = spawn(executable, args, { env: { ...process.env, ...gateway.env }, stdio: desktop ? 'ignore' : 'inherit' });
    process.on('SIGINT', interrupt);
    process.once('SIGTERM', stop);
    process.once('SIGHUP', stop);
    const [code, signal] = await once(child, 'exit');
    process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
  } finally {
    process.removeListener('SIGINT', interrupt);
    for (const signal of ['SIGTERM', 'SIGHUP']) process.removeListener(signal, stop);
    await gateway.close();
  }
}

main().catch((error) => { console.error(`[codex-delegate] ${error.message}`); process.exitCode = 1; });
