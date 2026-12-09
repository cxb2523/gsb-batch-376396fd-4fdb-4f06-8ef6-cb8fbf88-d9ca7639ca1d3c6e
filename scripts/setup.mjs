#!/usr/bin/env node
// One-command setup for macOS, Linux and Windows:  npm run setup   (or ./setup.sh / setup.cmd)
//   node scripts/setup.mjs           check prerequisites, install npm packages, create the data folder
//   node scripts/setup.mjs --check   only check prerequisites (same as: npm run doctor)
// Uses only Node built-ins, so it works before `npm install`.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {config, ensureDataDirs, ROOT} from '../server/config.mjs';
import {checkPrereqs, report} from '../server/prereqs.mjs';

const checkOnly = process.argv.includes('--check');

console.log(`Studio ${checkOnly ? 'doctor' : 'setup'} (${process.platform}/${process.arch})\n`);
console.log('Prerequisites:');
const ok = report(checkPrereqs(config));
if (!ok) {
  console.log('\nA required program is missing. Install it (see "fix" above), open a new terminal and run this again.');
  process.exit(1);
}

console.log(`\nData folder: ${config.dataDir}`);
console.log(`Server:      ${config.internalUrl}`);

if (checkOnly) {
  console.log(`\nnode_modules: ${fs.existsSync(path.join(ROOT, 'node_modules')) ? 'installed' : 'missing - run: npm install'}`);
  process.exit(0);
}

if (!fs.existsSync(path.join(ROOT, 'node_modules', '.package-lock.json')) || process.argv.includes('--install')) {
  console.log('\nInstalling npm packages (npm install)…');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npm, ['install', '--no-audit', '--no-fund'], {cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32'});
  if (r.status !== 0) {
    console.log('\nnpm install failed - see the messages above.');
    process.exit(r.status ?? 1);
  }
}

ensureDataDirs(config);
console.log(`\nCreated ${config.dataDir}`);

console.log(`
Studio is ready.
  Start the editor:  npm start            then open ${config.internalUrl}
  Development mode:  npm run dev          (hot reload on http://127.0.0.1:${config.webPort})
  Check again:       npm run doctor
  AI agents:         open Claude Code in this folder - .mcp.json registers the "studio" MCP server.
                     Other MCP clients: command "npx", args ["tsx", "${path.join(ROOT, 'mcp', 'index.ts')}"].
Settings (port, data folder, Python, ...) go in a .env file - see .env.example.`);
