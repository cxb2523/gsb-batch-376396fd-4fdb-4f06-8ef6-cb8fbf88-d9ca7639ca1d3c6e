// Builds a project that exercises every feature, then renders stills for visual QA.
import fs from 'node:fs';
import {B, outDir, post, sampleVideo} from './lib/client';
const out = outDir();
const p = await post('/api/projects', {name: 'Feature test'});
const P = p.id;
const ed = (agent: string, ...ops: unknown[]) => post('/api/op', {project: P, agent, ops});
const [a] = await post('/api/import', {project: P, paths: [sampleVideo()], addToTimeline: true, agent: 'test'});
await ed('cut', {type: 'split_at', time: 6}, {type: 'split_at', time: 12});
const tl = await (await fetch(`${B}/api/timeline?project=${P}`)).json();
const [s1, s2, s3] = tl.segments;
await ed('color', {type: 'set_lut', lut: {id: 'teal-orange', intensity: 1}, segmentId: s1.id});
await ed('fx', {type: 'add_effect', segmentId: s2.id, effect: 'vhs', amount: 0.7}, {type: 'update_segment', id: s2.id, patch: {transition: {type: 'wipe', duration: 0.6}}});
await ed('fx', {type: 'add_effect', segmentId: s3.id, effect: 'bw', amount: 1}, {type: 'add_effect', segmentId: s3.id, effect: 'grain', amount: 0.8}, {type: 'add_effect', segmentId: s3.id, effect: 'letterbox', amount: 1}, {type: 'set_speed', segmentId: s3.id, speed: 2});
await ed('subs', {type: 'add_caption', start: 0.2, end: 2.8, text: 'এই ট্রিকটা সবাই জানে না'}, {type: 'add_caption', start: 6.2, end: 9, text: 'screen recordings appear instantly'}, {type: 'set_caption_style', patch: {preset: 'lime', size: 70}});
await ed('gfx',
  {type: 'add_overlay', overlay: {type: 'kinetic', start: 0, end: 3, text: 'screen recordings *appear*', x: 0.5, y: 0.35, size: 120}},
  {type: 'add_overlay', overlay: {type: 'shape', shape: 'circle', start: 1, end: 5, x: 0.3, y: 0.6, w: 0.22, h: 0.22, color: '#ff3b3b'}},
  {type: 'add_overlay', overlay: {type: 'shape', shape: 'arrow', start: 1, end: 5, x: 0.55, y: 0.7, w: 0.15, h: 0.12, color: '#ffd400', rotation: 180}},
  {type: 'add_overlay', overlay: {type: 'counter', start: 6.2, end: 9, from: 0, to: 500, suffix: '+', text: 'downloads', x: 0.5, y: 0.35}},
  {type: 'add_overlay', overlay: {type: 'subscribe', start: 10, end: 14, x: 0.5, y: 0.5}},
  {type: 'add_overlay', overlay: {type: 'progress', start: 0, end: 20, size: 12}},
  {type: 'add_overlay', overlay: {type: 'text', start: 6.2, end: 9, text: 'টাইপরাইটার টেক্সট', animation: 'typewriter', x: 0.5, y: 0.12, size: 60}},
);
await post('/api/sfx/add', {project: P, id: 'whoosh', start: 5.8, agent: 'mix'});
await post('/api/sfx/add', {project: P, id: 'soft-pad', start: 0, agent: 'mix'});
const times = [1.4, 2.7, 5.9, 7.6, 11.5, 12.0];
for (const t of times) {
  const r = await fetch(`${B}/api/frame?project=${P}&time=${t}&scale=0.5`);
  if (!r.ok) throw new Error(`frame ${t}: ${await r.text()}`);
  fs.writeFileSync(`${out}/t${t}.jpg`, Buffer.from(await r.arrayBuffer()));
  console.log('frame', t, 'ok');
}
console.log('project', P);
