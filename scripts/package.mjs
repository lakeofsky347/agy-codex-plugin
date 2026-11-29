import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

const commit = git('rev-parse', '--verify', 'HEAD').trim();
const { name, version } = JSON.parse(git('show', `${commit}:plugin.json`));
const directory = join(root, 'release');
const archive = join(directory, `${name}-${version}.zip`);
const temporary = `${archive}.${process.pid}.tmp`;
mkdirSync(directory, { recursive: true });
try {
  git('archive', '--format=zip', `--output=${temporary}`, commit, '--',
    'plugin.json', 'mcp_config.json', 'README.md', 'THIRD_PARTY_NOTICES.txt',
    'Antigravity-Codex.command', 'dist', 'agents', 'assets', 'rules', 'skills');
  renameSync(temporary, archive);
} finally {
  rmSync(temporary, { force: true });
}
console.log(`${archive} (${commit.slice(0, 12)})`);
