// A project with deliberate mistakes, to check that the automatic QA finds them.
import {B, post, sampleVideo} from './lib/client';
const p = await post('/api/projects', {name: 'QA test (deliberate mistakes)', preset: 'lecture'});
const P = p.id;
const ed = (agent: string, ...ops: unknown[]) => post('/api/op', {project: P, agent, ops});
const [a] = await post('/api/import', {project: P, paths: [sampleVideo()], addToTimeline: true});
// word-timed captions (as Whisper would give)
const words = 'আজকে আমরা নতুন একটা বিষয় শিখবো এটা খুব গুরুত্বপূর্ণ মনে রাখবে'.split(' ').map((w, i) => ({w, t0: 0.5 + i * 0.6, t1: 0.5 + i * 0.6 + 0.5}));
await ed('subs', {type: 'set_captions', assetId: a.id, captions: [{srcStart: 0.5, srcEnd: 3.5, text: words.slice(0, 5).map((w) => w.w).join(' '), words: words.slice(0, 5)}, {srcStart: 3.5, srcEnd: 7.1, text: words.slice(5).map((w) => w.w).join(' '), words: words.slice(5)}, {srcStart: 8, srcEnd: 8.4, text: 'এটা অনেক লম্বা একটা লাইন যেটা খুব দ্রুত চলে যায় কেউ পড়তে পারবে না', words: undefined}]});
// mistakes: cut ending in the middle of a word (word 3 spans 2.3–2.8), a flash clip, a 3x zoom on 1080p, loud music
await ed('cut', {type: 'ripple_delete', start: 2.55, end: 3.0}, {type: 'split_at', time: 9}, {type: 'split_at', time: 9.25});
await ed('zoom', {type: 'add_zoom', start: 10, end: 10.8, x: 0.5, y: 0.5, scale: 3});
await post('/api/sfx/add', {project: P, id: 'soft-pad', start: 0, volume: 1.4, agent: 'mix'});
const r = await (await fetch(`${B}/api/qa?project=${P}&agent=qa`)).json();
console.log(r.summary);
for (const i of r.issues) console.log(`${i.severity.padEnd(5)} ${i.time.toFixed(2).padStart(6)} ${i.kind.padEnd(14)} ${i.message}${i.fix ? '  [fix]' : ''}`);
console.log('project', P);
