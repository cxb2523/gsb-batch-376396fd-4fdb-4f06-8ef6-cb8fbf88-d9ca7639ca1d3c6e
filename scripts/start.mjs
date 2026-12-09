#!/usr/bin/env node
// `npm start`: check prerequisites, install packages and build the editor UI when needed, create the data folder,
// then run the Studio server. A fresh clone needs nothing else: `npm start` does the first-run work itself.
// Uses only Node built-ins until the packages are installed.
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {config, ensureDataDirs, ROOT} from '../server/config.mjs';
import {checkPrereqs, report} from '../server/prereqs.mjs';
import {remotionStatus} from '../server/optional.mjs';

const checks = checkPrereqs(config);
if (!checks.every((c) => c.ok || !c.required)) {
  console.error('Studio cannot start because a required program is missing:\n');
  report(checks, console.error);
  console.error('\nInstall it, open a new terminal and run `npm start` again. (`npm run doctor` repeats this check.)');
  process.exit(1);
}
// show optional problems once, briefly
for (const c of checks) if (!c.ok) console.log(`note: ${c.name}: ${c.detail}${c.fix ? `\n      fix: ${c.fix}` : ''}`);

const isWin = process.platform === 'win32';
/** @param {string} label @param {string} cmd @param {string[]} args */
function step(label, cmd, args) {
  console.log(`\n${label}…`);
  const r = spawnSync(cmd, args, {cwd: ROOT, stdio: 'inherit', shell: isWin && cmd.endsWith('.cmd')});
  if (r.status !== 0) {
    console.error(`\n${label} failed (see above).`);
    process.exit(r.status ?? 1);
  }
}

// 1. packages
if (!fs.existsSync(path.join(ROOT, 'node_modules', '.package-lock.json'))) {
  step('First run: installing npm packages (npm install)', isWin ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund']);
}

// 2. data folder
ensureDataDirs(config);

// 3. editor UI: build when dist/ is missing or older than the sources
/** newest modification time below `p` (files only) @param {string} p @returns {number} */
function newest(p) {
  if (!fs.existsSync(p)) return 0;
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.mtimeMs;
  let m = 0;
  for (const e of fs.readdirSync(p)) if (e !== 'node_modules') m = Math.max(m, newest(path.join(p, e)));
  return m;
}
const built = path.join(ROOT, 'dist', 'index.html');
const sources = Math.max(...['web', 'shared', 'remotion', 'vite.config.ts', 'package-lock.json'].map((p) => newest(path.join(ROOT, p))));
// the build includes the Remotion preview only if Remotion was installed at build time: rebuild when that changed
let builtWithRemotion = false;
try {
  builtWithRemotion = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'build-info.json'), 'utf8')).remotionPreview === true;
} catch {
  /* older or missing build */
}
const remotionChanged = builtWithRemotion !== remotionStatus(config).installed;
if (!fs.existsSync(built) || fs.statSync(built).mtimeMs < sources || remotionChanged || process.argv.includes('--build')) {
  step('Building the editor UI (vite build)', process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build']);
}

// 4. server (tsx runs the TypeScript directly)
const server = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'server', 'index.ts')], {cwd: ROOT, stdio: 'inherit', env: {...process.env, STUDIO_CHECKED: '1'}});
for (const sig of /** @type {const} */ (['SIGINT', 'SIGTERM'])) process.on(sig, () => server.kill(sig));
server.on('exit', (code, signal) => process.exit(code ?? (signal ? 0 : 1)));
