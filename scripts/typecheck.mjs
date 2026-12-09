#!/usr/bin/env node
// npm run typecheck: the core (everything that runs without Remotion), then - only when the optional Remotion
// renderer is installed - the Remotion composition in remotion/ against its own packages.
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {ROOT} from '../server/config.mjs';
import {remotionStatus} from '../server/optional.mjs';

const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const runTsc = (/** @type {string} */ project) => spawnSync(process.execPath, [tsc, '--noEmit', '-p', project], {cwd: ROOT, stdio: 'inherit'}).status ?? 1;

console.log('typecheck: core (no Remotion)');
let status = runTsc('tsconfig.json');
if (remotionStatus({root: ROOT}).installed) {
  console.log('typecheck: optional Remotion renderer (remotion/)');
  status ||= runTsc('tsconfig.remotion.json');
} else {
  console.log('typecheck: remotion/ skipped - the optional Remotion renderer is not installed (npm run remotion:install)');
}
process.exit(status);
