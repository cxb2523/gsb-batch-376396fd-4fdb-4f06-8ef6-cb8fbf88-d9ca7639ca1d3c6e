// Builds a 9:16 "pro edit" showcase reel the way the agent team would, with agent names.
import {B, post, sampleVideo} from './lib/client';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const p = await post('/api/projects', {name: 'Showcase reel 9:16', preset: 'reel'});
const P = p.id;
const ed = async (agent: string, ...ops: unknown[]) => {
  const r = await post('/api/op', {project: P, agent, ops});
  await sleep(Number(process.env.PACE ?? 0));
  return r;
};
const [a] = await post('/api/import', {project: P, paths: [sampleVideo()], agent: 'cut'});
await ed('cut', {type: 'insert_segment', assetId: a.id, in: 0, out: 5}, {type: 'insert_segment', assetId: a.id, in: 7, out: 12}, {type: 'insert_segment', assetId: a.id, in: 14, out: 20});
const tl = await (await fetch(`${B}/api/timeline?project=${P}`)).json();
const [s1, s2, s3] = tl.segments;
await ed('cut', {type: 'update_segment', id: s1.id, patch: {focusX: 0.3}}, {type: 'update_segment', id: s2.id, patch: {focusX: 0.6, transition: {type: 'whip', duration: 0.35}}}, {type: 'update_segment', id: s3.id, patch: {focusX: 0.45, transition: {type: 'flash', duration: 0.3}}});
await ed('color', {type: 'set_lut', lut: {id: 'teal-orange', intensity: 0.7}}, {type: 'add_effect', segmentId: 'all', effect: 'grain', amount: 0.2});
await ed('motion', {type: 'add_effect', segmentId: s2.id, effect: 'punch', amount: 0.4});
await ed('subs', {type: 'add_caption', start: 3.1, end: 5, text: 'এডিট হবে চোখের পলকে'}, {type: 'add_caption', start: 5.2, end: 8.5, text: 'AI agents edit your video live'}, {type: 'add_caption', start: 10.5, end: 14.5, text: 'বাংলা ক্যাপশন অটোমেটিক'}, {type: 'set_caption_style', patch: {preset: 'stagger', size: 80, y: 0.66}});
await ed('motion', {type: 'add_overlay', overlay: {type: 'kinetic', start: 0, end: 3, text: 'edit videos\n*10x* faster', x: 0.5, y: 0.4, size: 150, font: 'Anton'}});
await ed('motion', {type: 'add_overlay', overlay: {type: 'shape', shape: 'circle', start: 6, end: 9, x: 0.5, y: 0.36, w: 0.5, h: 0.14, color: '#ff3b3b'}}, {type: 'add_overlay', overlay: {type: 'shape', shape: 'arrow', start: 6.3, end: 9, x: 0.72, y: 0.48, w: 0.2, h: 0.08, color: '#ffd400', rotation: 160}});
await ed('motion', {type: 'add_overlay', overlay: {type: 'counter', start: 8.6, end: 10.4, from: 0, to: 500, suffix: '+', text: 'downloads', x: 0.5, y: 0.3, size: 170}});
await ed('brand', {type: 'add_overlay', overlay: {type: 'subscribe', start: 13, end: 16, x: 0.5, y: 0.84}}, {type: 'add_overlay', overlay: {type: 'progress', start: 0, end: 16, size: 12}});
await post('/api/sfx/add', {project: P, id: 'upbeat-pulse', start: 0, volume: 0.25, agent: 'mix'});
for (const [id, t] of [['whoosh', 4.7], ['pop', 6.1], ['impact', 9.75], ['ding', 13.2]] as const) await post('/api/sfx/add', {project: P, id, start: t, agent: 'mix'});
console.log(P);
