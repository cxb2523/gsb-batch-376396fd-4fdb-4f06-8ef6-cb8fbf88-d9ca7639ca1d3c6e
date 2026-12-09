// Draws every graphic and every caption style of the built-in overlay renderer over a test background and writes
// contact sheets to ./.cache/gallery (for looking at them; the tests check the same drawings numerically).
// npx tsx scripts/overlay-gallery.ts
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCanvas, loadImage} from '@napi-rs/canvas';
import {emptyProject} from '../shared/timeline';
import type {CaptionPreset, Overlay, Project} from '../shared/types';
import {OverlayLayer} from '../server/overlay';
import {CAPTION_PRESETS} from '../shared/overlay/captions';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.cache', 'gallery');
fs.mkdirSync(out, {recursive: true});

function base(w = 1280, h = 720): Project {
  const p = emptyProject('g', 'gallery');
  Object.assign(p, {width: w, height: h, fps: 25});
  p.segments.push({id: 's', assetId: 'a', in: 0, out: 30, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: 'none', duration: 0}});
  p.assets.push({id: 'a', name: 'a', path: '', kind: 'video', duration: 30, width: w, height: h, fps: 25, hasAudio: false});
  return p;
}

async function sheet(name: string, cells: {label: string; p: Project; t: number}[], cols = 3) {
  const cw = 640;
  const ch = Math.round((cw * cells[0].p.height) / cells[0].p.width);
  const rows = Math.ceil(cells.length / cols);
  const c = createCanvas(cw * cols, (ch + 24) * rows);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < cells.length; i++) {
    const {label, p, t} = cells[i];
    const x = (i % cols) * cw;
    const y = Math.floor(i / cols) * (ch + 24);
    const g = ctx.createLinearGradient(x, y, x + cw, y + ch);
    g.addColorStop(0, '#5b6b7a');
    g.addColorStop(1, '#2c3440');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, cw, ch);
    const layer = await OverlayLayer.create(p, 0, 30);
    const img = await loadImage(layer.png(t));
    ctx.drawImage(img, x, y, cw, ch);
    ctx.fillStyle = '#fff';
    ctx.font = '16px sans-serif';
    ctx.fillText(label, x + 6, y + ch + 18);
  }
  const f = path.join(out, `${name}.png`);
  fs.writeFileSync(f, c.toBuffer('image/png'));
  console.log(f);
}

const ov = (o: Partial<Overlay>, p = base()): Project => {
  p.overlays.push({id: 'o', type: 'text', start: 0, end: 4, ...o} as Overlay);
  return p;
};

const graphics: {label: string; p: Project; t: number}[] = [
  {label: 'title (pop) t=1', p: ov({type: 'title', text: 'বাংলা শিরোনাম: যুক্তাক্ষর', subtitle: 'Subtitle line'}), t: 1},
  {label: 'lower third (slide) t=1', p: ov({type: 'lowerThird', text: 'Alex Example', subtitle: 'Instructor · ক্লাস ৫'}), t: 1},
  {label: 'lower third t=0.1 (sliding in)', p: ov({type: 'lowerThird', text: 'Alex Example', subtitle: 'Instructor'}), t: 0.1},
  {label: 'text fade t=0.15', p: ov({type: 'text', text: 'Fade in', animation: 'fade'}), t: 0.15},
  {label: 'text pop t=0.1', p: ov({type: 'text', text: 'Pop!', animation: 'pop', y: 0.4}), t: 0.1},
  {label: 'text slide t=0.12', p: ov({type: 'text', text: 'Slide in', animation: 'slide', y: 0.4}), t: 0.12},
  {label: 'typewriter t=0.4', p: ov({type: 'text', text: 'টাইপরাইটার স্ত্রী ক্ষমা', animation: 'typewriter', y: 0.4}), t: 0.4},
  {label: 'word by word t=0.4', p: ov({type: 'text', text: 'one word at a time', animation: 'words', y: 0.4}), t: 0.4},
  {label: 'kinetic t=1.2', p: ov({type: 'kinetic', text: 'SCREEN recordings *appear* here'}), t: 1.2},
  {label: 'kinetic Bangla t=1.2', p: ov({type: 'kinetic', text: 'বাংলা ভাষা *যুক্তাক্ষর* সুন্দর', font: 'Hind Siliguri'}), t: 1.2},
  {label: 'arrow t=0.7', p: ov({type: 'shape', shape: 'arrow', w: 0.3, h: 0.25}), t: 0.7},
  {label: 'circle t=0.3 (drawing)', p: ov({type: 'shape', shape: 'circle', w: 0.35, h: 0.3}), t: 0.3},
  {label: 'underline t=0.7', p: ov({type: 'shape', shape: 'underline', w: 0.4, h: 0.1}), t: 0.7},
  {label: 'box t=0.7', p: ov({type: 'shape', shape: 'box', w: 0.35, h: 0.25}), t: 0.7},
  {label: 'highlighter t=0.7', p: ov({type: 'shape', shape: 'highlight', w: 0.4, h: 0.1}), t: 0.7},
  {label: 'tick + cross t=0.7', p: (() => {
    const p = ov({type: 'shape', shape: 'check', w: 0.15, h: 0.2, x: 0.35});
    p.overlays.push({id: 'x', type: 'shape', shape: 'cross', w: 0.15, h: 0.2, x: 0.65, start: 0, end: 4});
    return p;
  })(), t: 0.7},
  {label: 'counter t=2', p: ov({type: 'counter', from: 0, to: 12500, suffix: '+', text: 'students'}), t: 2},
  {label: 'counter Bengali digits t=2', p: ov({type: 'counter', from: 0, to: 2026, prefix: '৳', text: 'বছর'}), t: 2},
  {label: 'progress t=2', p: ov({type: 'progress', size: 14}), t: 2},
  {label: 'subscribe t=0.8 (cursor)', p: ov({type: 'subscribe', text: 'Subscribe'}), t: 0.8},
  {label: 'subscribe t=1.6 (clicked, default ✓ label)', p: ov({type: 'subscribe'}), t: 1.6},
  {label: 'stat t=2', p: ov({type: 'stat', from: 0, to: 98, suffix: '%', text: 'pass rate', subtitle: 'last year'}), t: 2},
  {label: 'comment t=2', p: ov({type: 'comment', text: 'এই ভিডিওটা দারুণ হয়েছে!', subtitle: '@viewer'}), t: 2},
  {label: 'post t=2', p: ov({type: 'post', text: 'YOUR PLATFORM', subtitle: '@yourstory'}), t: 2},
  {label: 'icons t=2', p: ov({type: 'icons', items: [{label: 'learn', icon: 'book'}, {label: 'build', icon: 'tools'}, {label: 'grow', icon: 'rocket'}]}), t: 2},
  {label: 'network t=2', p: ov({type: 'network', text: 'community', subtitle: 'together'}), t: 2},
  {label: 'growth t=2', p: ov({type: 'growth', text: 'Opportunities'}), t: 2},
];

async function main() {
  // a picture-in-picture with frame: make a test picture
  const pic = path.join(out, 'pip.png');
  const pc = createCanvas(400, 300);
  const px = pc.getContext('2d');
  const g = px.createLinearGradient(0, 0, 400, 300);
  g.addColorStop(0, '#f39');
  g.addColorStop(1, '#3cf');
  px.fillStyle = g;
  px.fillRect(0, 0, 400, 300);
  fs.writeFileSync(pic, pc.toBuffer('image/png'));
  const pp = base();
  pp.assets.push({id: 'pic', name: 'pic', path: pic, kind: 'image', duration: 0, width: 400, height: 300, fps: 25, hasAudio: false});
  pp.overlays.push({id: 'i', type: 'image', assetId: 'pic', start: 0, end: 4, x: 0.7, y: 0.4, w: 0.35, radius: 30, border: 8, borderColor: '#ffd400', rotation: 4, animation: 'pop'});
  graphics.push({label: 'picture-in-picture frame t=1', p: pp, t: 1});
  await sheet('graphics', graphics);

  const caps: {label: string; p: Project; t: number}[] = [];
  for (const preset of CAPTION_PRESETS) {
    const p = base();
    p.captionStyle = {...p.captionStyle, preset: preset as CaptionPreset, background: preset === 'classic' || preset === 'karaoke' ? 'rgba(0,0,0,0.55)' : ''};
    p.captions.push({id: 'c', assetId: 'a', srcStart: 0, srcEnd: 3, text: 'বাংলা ক্যাপশন যুক্তাক্ষর test words here', words: [
      {w: 'বাংলা', t0: 0, t1: 0.4},
      {w: 'ক্যাপশন', t0: 0.4, t1: 0.8},
      {w: 'যুক্তাক্ষর', t0: 0.8, t1: 1.3},
      {w: 'test', t0: 1.3, t1: 1.7},
      {w: 'words', t0: 1.7, t1: 2.2},
      {w: 'here', t0: 2.2, t1: 3},
    ]});
    caps.push({label: `caption ${preset} t=1.0`, p, t: 1.0});
  }
  await sheet('captions', caps);
}
main();
