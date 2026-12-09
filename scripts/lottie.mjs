#!/usr/bin/env node
// The OPTIONAL Lottie engine: Skia's Skottie, which ships inside canvaskit-wasm (BSD-3-Clause, free for everyone).
//   npm run lottie:install   install it
//   npm run lottie:remove    remove it again
//   npm run lottie:status    say whether it is installed
// Studio works without it; a Lottie overlay is then drawn as a labelled box and the export says it was left out.
// It is not in the default install because the WebAssembly build is about 8 MB and most edits never use a Lottie
// file. Only canvaskit's "full" build contains Skottie - the default build has no MakeAnimation at all.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {ROOT} from '../server/config.mjs';


const require = createRequire(import.meta.url);
const PKG = 'canvaskit-wasm@0.42.0';
const cmd = process.argv[2] ?? 'status';

/** Resolved here rather than imported, so this script stays plain JavaScript with no build step. */
function installed() {
  try {
    const pkg = require(path.join(ROOT, 'node_modules', 'canvaskit-wasm', 'package.json'));
    return fs.existsSync(path.join(ROOT, 'node_modules', 'canvaskit-wasm', 'bin', 'full', 'canvaskit.js')) ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

const say = () => {
  const v = installed();
  console.log(v ? `The Lottie engine is installed (canvaskit-wasm ${v}).` : 'The Lottie engine is not installed. To add it: npm run lottie:install');
  console.log('canvaskit-wasm is BSD-3-Clause: free for everyone, companies included. https://www.npmjs.com/package/canvaskit-wasm');
};

if (cmd === 'status') {
  say();
  process.exit(0);
}

if (cmd !== 'install' && cmd !== 'remove') {
  console.error(`unknown command "${cmd}" - use install, remove or status`);
  process.exit(2);
}

const args = cmd === 'install' ? ['install', '--no-save', PKG] : ['uninstall', '--no-save', 'canvaskit-wasm'];
const r = spawnSync('npm', args, {cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32'});
if (r.status !== 0) {
  console.error(`npm ${args[0]} failed`);
  process.exit(r.status ?? 1);
}
say();
