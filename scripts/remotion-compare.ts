// Compares the built-in graphics renderer with the optional Remotion renderer, frame by frame, for every graphic and
// every caption style, over a black clip. Needs Remotion installed and a running Studio server (for media URLs).
// Writes side-by-side pictures (left: Remotion, right: built-in) and a table to ./.cache/remotion-compare.
//   REMOTION_BROWSER=... npx tsx scripts/remotion-compare.ts
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createCanvas, loadImage} from '@napi-rs/canvas';
import {CACHE, get, post, B} from './lib/client';
import {config} from '../server/config.mjs';
import {remotionStill} from '../server/render';
import {ffmpegStill} from '../server/ffrender';
import {CAPTION_PRESETS} from '../shared/overlay/captions';
import type {CaptionPreset, Overlay, Project} from '../shared/types';

const out = path.join(CACHE, 'remotion-compare');
fs.mkdirSync(out, {recursive: true});
const clip = path.join(out, 'black.mp4');
spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=25:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]);
const id = (await post('/api/projects', {name: 'remotion compare'})).id;
await post('/api/import', {project: id, paths: [clip], addToTimeline: true, agent: 'compare'});
const base: Project = await get(`/api/project?project=${id}`);
const assetId = base.segments[0].assetId;

const cases: {name: string; t: number; p: Project}[] = [];
const graphic = (name: string, o: Partial<Overlay>, t = 1.2) => {
  const p: Project = structuredClone(base);
  p.overlays = [{id: 'o', type: 'text', start: 0, end: 4, ...o} as Overlay];
  cases.push({name, t, p});
};
graphic('title', {type: 'title', text: 'বাংলা শিরোনাম', subtitle: 'Subtitle'});
graphic('lowerThird', {type: 'lowerThird', text: 'Alex Example', subtitle: 'Instructor'});
graphic('text-fade', {type: 'text', text: 'Fade text', animation: 'fade'}, 0.2);
graphic('text-pop', {type: 'text', text: 'Pop text', animation: 'pop'}, 0.12);
graphic('text-slide', {type: 'text', text: 'Slide text', animation: 'slide'}, 0.12);
graphic('text-typewriter', {type: 'text', text: 'Typewriter text', animation: 'typewriter'}, 0.4);
graphic('text-words', {type: 'text', text: 'one word at a time', animation: 'words'}, 0.4);
graphic('kinetic', {type: 'kinetic', text: 'BIG *kinetic* text here'});
graphic('kinetic-bn', {type: 'kinetic', text: 'বাংলা *যুক্তাক্ষর* সুন্দর', font: 'Hind Siliguri'});
for (const shape of ['arrow', 'circle', 'underline', 'box', 'highlight', 'check', 'cross'] as const) graphic(`shape-${shape}`, {type: 'shape', shape, w: 0.3, h: 0.25}, 0.3);
graphic('counter', {type: 'counter', from: 0, to: 12500, suffix: '+', text: 'students'}, 0.6);
graphic('counter-bn', {type: 'counter', from: 0, to: 2026, suffix: ' সাল'}, 2);
graphic('progress', {type: 'progress', size: 14}, 2);
graphic('subscribe', {type: 'subscribe', text: 'Subscribe', subtitle: 'Subscribed'}, 0.8);
graphic('stat', {type: 'stat', from: 0, to: 98, suffix: '%', text: 'pass rate', subtitle: 'last year'}, 2);
graphic('comment', {type: 'comment', text: 'এই ভিডিওটা দারুণ!', subtitle: '@viewer'}, 2);
graphic('post', {type: 'post', text: 'YOUR PLATFORM', subtitle: '@yourstory'}, 2);
graphic('icons', {type: 'icons', items: [{label: 'learn', icon: 'book', at: 0}, {label: 'build', icon: 'tools', at: 0.5}, {label: 'grow', icon: 'rocket', at: 1}]}, 2);
graphic('network', {type: 'network', text: 'community', subtitle: 'together'}, 2);
graphic('growth', {type: 'growth', text: 'Opportunities'}, 2);
for (const preset of CAPTION_PRESETS) {
  const p: Project = structuredClone(base);
  p.overlays = [];
  p.captionStyle = {...p.captionStyle, preset: preset as CaptionPreset, background: preset === 'classic' || preset === 'karaoke' ? 'rgba(0,0,0,0.55)' : ''};
  p.captions = [{id: 'c', assetId, srcStart: 0.5, srcEnd: 3.5, text: 'বাংলা ক্যাপশন যুক্তাক্ষর test words', words: [{w: 'বাংলা', t0: 0.5, t1: 1}, {w: 'ক্যাপশন', t0: 1, t1: 1.6}, {w: 'যুক্তাক্ষর', t0: 1.6, t1: 2.2}, {w: 'test', t0: 2.2, t1: 2.8}, {w: 'words', t0: 2.8, t1: 3.5}]}];
  cases.push({name: `caption-${preset}`, t: 1.9, p});
}

const pixels = async (jpg: Buffer) => {
  const img = await loadImage(jpg);
  const c = createCanvas(1280, 720);
  c.getContext('2d').drawImage(img, 0, 0, 1280, 720);
  return {c, d: c.getContext('2d').getImageData(0, 0, 1280, 720).data};
};
const rows: string[] = ['| case | ink, Remotion | ink, built-in | overlap (IoU of ink) | mean abs. difference |', '|---|---|---|---|---|'];
const ffOpts = {dataDir: out, lutDir: out, tmpDir: out, caps: {remotion: false}};
for (const k of cases) {
  const [r, b] = await Promise.all([remotionStill(k.p, `${B}/media`, k.t, 1).then(pixels), ffmpegStill(k.p, k.t, 1, ffOpts).then(pixels)]);
  let inkR = 0;
  let inkB = 0;
  let inter = 0;
  let uni = 0;
  let diff = 0;
  for (let i = 0; i < r.d.length; i += 4) {
    const lr = r.d[i] + r.d[i + 1] + r.d[i + 2] > 120 ? 1 : 0;
    const lb = b.d[i] + b.d[i + 1] + b.d[i + 2] > 120 ? 1 : 0;
    inkR += lr;
    inkB += lb;
    inter += lr & lb;
    uni += lr | lb;
    diff += Math.abs(r.d[i] - b.d[i]) + Math.abs(r.d[i + 1] - b.d[i + 1]) + Math.abs(r.d[i + 2] - b.d[i + 2]);
  }
  const iou = uni ? inter / uni : 1;
  rows.push(`| ${k.name} @ ${k.t}s | ${inkR} | ${inkB} | ${iou.toFixed(2)} | ${(diff / (1280 * 720 * 3)).toFixed(1)} |`);
  console.log(rows[rows.length - 1]);
  const side = createCanvas(1280, 360);
  const s = side.getContext('2d');
  s.drawImage(r.c, 0, 0, 640, 360);
  s.drawImage(b.c, 640, 0, 640, 360);
  s.fillStyle = '#f0f';
  s.font = '18px sans-serif';
  s.fillText(`Remotion · ${k.name}`, 8, 22);
  s.fillText('built-in', 648, 22);
  fs.writeFileSync(path.join(out, `${k.name}.png`), side.toBuffer('image/png'));
}
fs.writeFileSync(path.join(out, 'table.md'), rows.join('\n') + '\n');
console.log(`\nside-by-side pictures and table.md in ${out}`);
process.exit(0);
