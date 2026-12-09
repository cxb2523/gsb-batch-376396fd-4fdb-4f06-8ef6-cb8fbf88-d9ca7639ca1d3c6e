// Checks the optional Remotion renderer behind its switch, against a running Studio server that has Remotion installed:
//   default (STUDIO_GRAPHICS unset): graphics and captions by the built-in renderer, only Lottie by Remotion;
//   STUDIO_GRAPHICS=remotion:         graphics by Remotion, captions by the built-in renderer.
// Both must export without leaving anything out. Frames go to ./.cache/remotion-switch-check/<mode>.
//   npx tsx scripts/remotion-switch-check.ts        (talks to STUDIO_URL / PORT; media is generated here)
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {CACHE, get, post} from './lib/client';
import {config} from '../server/config.mjs';

const caps = await get('/api/capabilities');
const mode: string = caps.graphics.by;
const out = path.join(CACHE, 'remotion-switch-check', mode);
fs.mkdirSync(out, {recursive: true});
let failed = 0;
const ok = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
  if (!cond) failed++;
};
const ff = (args: string[]) => spawnSync(config.ffmpeg, ['-v', 'error', '-y', ...args], {encoding: 'utf8'});
ok('Remotion is installed and on', caps.remotion.available, caps.remotion.reason);
console.log(`graphics drawn by: ${mode}`);

const clip = path.join(out, 'clip.mp4');
ff(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25:d=4', '-f', 'lavfi', '-i', 'sine=f=440:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]);
// a tiny Lottie animation written here: a red square that grows
const lottie = path.join(out, 'square.json');
fs.writeFileSync(lottie, JSON.stringify({v: '5.7.4', fr: 25, ip: 0, op: 50, w: 200, h: 200, nm: 'square', ddd: 0, assets: [], layers: [{ddd: 0, ind: 1, ty: 1, nm: 'red', sr: 1, ks: {o: {a: 0, k: 100}, r: {a: 0, k: 0}, p: {a: 0, k: [100, 100, 0]}, a: {a: 0, k: [50, 50, 0]}, s: {a: 1, k: [{t: 0, s: [50, 50, 100], i: {x: [0.5], y: [1]}, o: {x: [0.5], y: [0]}}, {t: 50, s: [150, 150, 100]}]}}, ao: 0, sw: 100, sh: 100, sc: '#ff0000', ip: 0, op: 50, st: 0, bm: 0}]}));

const project = (await post('/api/projects', {name: `remotion switch ${mode}`})).id;
await post('/api/import', {project, paths: [clip], addToTimeline: true, agent: 'check'});
const [lot] = await post('/api/import', {project, paths: [lottie], agent: 'check'});
ok('Lottie file imported', lot.kind === 'lottie', lot.kind);
await post('/api/op', {project, agent: 'check', instant: true, ops: [
  {type: 'add_overlay', overlay: {type: 'kinetic', start: 0.3, end: 3.5, text: 'KINETIC *text*', x: 0.5, y: 0.3}},
  {type: 'add_overlay', overlay: {type: 'lottie', assetId: lot.id, start: 1, end: 3, x: 0.8, y: 0.7, w: 0.2}},
  {type: 'add_overlay', overlay: {type: 'progress', start: 0, end: 4}},
]});
await post('/api/captions/srt', {project, srt: '1\n00:00:01,000 --> 00:00:03,500\nবাংলা ক্যাপশন\n', agent: 'check'});
const plan = await get(`/api/export/engine?project=${project}`);
ok(`plan: graphics by ${mode}, nothing left out, captions burned in`, plan.ffmpeg.graphics === mode && plan.ffmpeg.omitted.length === 0 && plan.ffmpeg.captions === 'burned in', JSON.stringify(plan.ffmpeg));
const file = path.join(out, 'export.mp4');
const job = await post('/api/export', {project, engine: 'ffmpeg', output: file, agent: 'check'});
let j = job;
for (let i = 0; i < 600 && j.status === 'running'; i++) {
  await new Promise((r) => setTimeout(r, 500));
  j = await get(`/api/jobs/${job.id}`);
}
ok('ffmpeg export with the switch finished', j.status === 'done', j.error ?? j.stage);
if (j.status === 'done') {
  const dur = Number(JSON.parse(spawnSync(config.ffprobe, ['-v', 'error', '-show_format', '-of', 'json', file], {encoding: 'utf8'}).stdout).format.duration);
  ok('export length 4 s', Math.abs(dur - 4) < 0.2, `${dur}s`);
  ok('nothing left out', (j.omitted ?? []).length === 0, (j.omitted ?? []).join('; '));
  ff(['-ss', '2', '-i', file, '-frames:v', '1', '-q:v', '3', path.join(out, 'export-2s.jpg')]);
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
console.log(`outputs in ${out}`);
process.exit(failed ? 1 : 0);
