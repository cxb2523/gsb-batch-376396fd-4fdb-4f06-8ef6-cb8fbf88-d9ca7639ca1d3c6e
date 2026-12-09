#!/usr/bin/env node
// The OPTIONAL Remotion renderer.
//   npm run remotion:install   install it into remotion/node_modules (versions pinned in remotion/package.json)
//   npm run remotion:remove    delete remotion/node_modules again
//   npm run remotion:status    say whether it is installed
// Studio works without it (ffmpeg renderer, built-in graphics renderer, built-in preview). Remotion adds Lottie
// animations, exact transitions, a frame-exact preview and the "full (Remotion)" export engine. Remotion is NOT MIT-licensed - read the licence before you install it.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {config, ROOT} from '../server/config.mjs';
import {remotionStatus, REMOTION_LICENCE} from '../server/optional.mjs';

const cmd = process.argv[2] ?? 'status';
const dir = path.join(ROOT, 'remotion');
const isWin = process.platform === 'win32';

if (cmd === 'status') {
  const s = remotionStatus(config);
  console.log(s.available ? `Remotion ${s.version} is installed and on.` : `${s.reason}. To enable it: ${s.enable}.`);
  console.log(REMOTION_LICENCE);
  process.exit(0);
}

if (cmd === 'install') {
  console.log(REMOTION_LICENCE);
  console.log('Installing the optional Remotion renderer into remotion/node_modules…\n');
  // --legacy-peer-deps: React comes from the main install (one copy of React for the editor and the renderer)
  const r = spawnSync(isWin ? 'npm.cmd' : 'npm', ['install', '--prefix', dir, '--no-audit', '--no-fund', '--legacy-peer-deps'], {cwd: ROOT, stdio: 'inherit', shell: isWin});
  if (r.status !== 0) {
    console.error('\nInstalling Remotion failed (see above). Studio still works without it.');
    process.exit(r.status ?? 1);
  }
  const s = remotionStatus({...config, remotionDisabled: false});
  if (!s.installed) {
    console.error('\nnpm finished, but the Remotion packages are not in remotion/node_modules. Studio still works without them.');
    process.exit(1);
  }
  // the editor UI must be rebuilt to include the Remotion preview; npm start does that when it sees this change
  console.log(`\nRemotion ${s.version} installed. Restart Studio (npm start rebuilds the editor UI to use it).`);
  process.exit(0);
}

if (cmd === 'remove') {
  fs.rmSync(path.join(dir, 'node_modules'), {recursive: true, force: true});
  // the headless browser Remotion downloads on first render
  fs.rmSync(path.join(ROOT, 'node_modules', '.remotion'), {recursive: true, force: true});
  console.log('Removed remotion/node_modules. Restart Studio: it now uses the ffmpeg renderer, the built-in graphics renderer and the built-in preview only.');
  process.exit(0);
}

console.error(`unknown command "${cmd}" - use install, remove or status`);
process.exit(1);
