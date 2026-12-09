// The built-in overlay renderer: every graphic and every caption style draws, animations move, Bengali digits and
// grapheme-safe typewriter text, and a rendered frame really contains the graphic.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {loadImage, createCanvas} from '@napi-rs/canvas';
import {ROOT, config} from '../server/config.mjs';
import {OverlayLayer, pipMaskPng} from '../server/overlay';
import {ffmpegStill} from '../server/ffrender';
import {emptyProject} from '../shared/timeline';
import type {CaptionPreset, Overlay, Project} from '../shared/types';
import {CAPTION_PRESETS} from '../shared/overlay/captions';
import {counterText} from '../shared/overlay/graphics';
import {revealText, spring} from '../shared/overlay/anim';
import {fontCss, nearestWeight} from '../shared/overlay/fontcss';
import {hasFfmpeg} from './lib/server';

function base(w = 640, h = 360): Project {
  const p = emptyProject('t', 'overlay test');
  Object.assign(p, {width: w, height: h, fps: 25});
  p.assets.push({id: 'a', name: 'a', path: '', kind: 'video', duration: 20, width: w, height: h, fps: 25, hasAudio: false});
  p.segments.push({id: 's', assetId: 'a', in: 0, out: 20, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: 'none', duration: 0}});
  return p;
}

/** Opaque-ish pixels of the layer at t, optionally only inside a box (fractions of the frame). */
async function ink(p: Project, t: number, box?: [number, number, number, number]) {
  const layer = await OverlayLayer.create(p, 0, 20);
  const i = Math.round(t * p.fps);
  const buf = layer.frame(i);
  const [x0, y0, x1, y1] = box ? [box[0] * p.width, box[1] * p.height, box[2] * p.width, box[3] * p.height].map(Math.round) : [0, 0, p.width, p.height];
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (buf[(y * p.width + x) * 4 + 3] > 64) n++;
  return n;
}

const one = (o: Partial<Overlay>) => {
  const p = base();
  p.overlays.push({id: 'o', type: 'text', start: 0, end: 4, ...o} as Overlay);
  return p;
};

const GRAPHICS: Partial<Overlay>[] = [
  {type: 'title', text: 'শিরোনাম', subtitle: 'sub'},
  {type: 'lowerThird', text: 'Name', subtitle: 'Role'},
  {type: 'text', text: 'Text', animation: 'fade'},
  {type: 'text', text: 'Pop', animation: 'pop'},
  {type: 'text', text: 'Slide', animation: 'slide'},
  {type: 'text', text: 'Typewriter', animation: 'typewriter'},
  {type: 'text', text: 'word by word', animation: 'words'},
  {type: 'kinetic', text: 'BIG *kinetic* text'},
  ...(['arrow', 'circle', 'underline', 'box', 'highlight', 'check', 'cross'] as const).map((shape) => ({type: 'shape' as const, shape})),
  {type: 'counter', from: 0, to: 100, text: 'label'},
  {type: 'progress'},
  {type: 'subscribe'},
  {type: 'stat', to: 50, text: 'stat'},
  {type: 'comment', text: 'nice video'},
  {type: 'post'},
  {type: 'icons'},
  {type: 'network'},
  {type: 'growth'},
];

test('every built-in graphic draws something in the middle of its time', async () => {
  for (const g of GRAPHICS) {
    const n = await ink(one(g), 2);
    assert.ok(n > 50, `${g.type}${g.shape ? `/${g.shape}` : ''}${g.animation ? `/${g.animation}` : ''} drew ${n} pixels`);
  }
});

test('nothing is drawn outside an overlay\'s time', async () => {
  const p = one({type: 'kinetic', text: 'gone', start: 1, end: 2});
  assert.equal(await ink(p, 0.5), 0);
  assert.equal(await ink(p, 2.5), 0);
  assert.ok((await ink(p, 1.6)) > 50);
});

test('animations move: shapes draw themselves on, text fades and types in', async () => {
  for (const shape of ['circle', 'arrow', 'underline', 'box', 'check'] as const) {
    const p = one({type: 'shape', shape, w: 0.4, h: 0.3});
    const early = await ink(p, 0.04);
    const late = await ink(p, 1);
    assert.ok(late > early * 1.5, `${shape}: ${early} → ${late} pixels`);
  }
  const fade = one({type: 'text', text: 'Fading', animation: 'fade', size: 120});
  const L = await OverlayLayer.create(fade, 0, 20);
  const alpha = (i: number) => {
    const f = L.frame(i);
    let m = 0;
    for (let k = 3; k < f.length; k += 4) m = Math.max(m, f[k]);
    return m;
  };
  assert.ok(alpha(1) < alpha(10), 'fade in');
  const tw = one({type: 'text', text: 'Typewriter typing in', animation: 'typewriter'});
  assert.ok((await ink(tw, 0.2)) < (await ink(tw, 1.5)));
  const slide = one({type: 'lowerThird', text: 'Slide'});
  assert.ok((await ink(slide, 0.04, [0, 0, 0.12, 1])) < (await ink(slide, 1, [0, 0, 0.12, 1])) + 1, 'lower third slides in from the left');
});

test('typewriter reveals whole Bengali letters (never a dangling hasant); word by word reveals words', () => {
  const text = 'ক্ষমা স্ত্রী';
  for (let t = 0; t < 1; t += 0.045) {
    const s = revealText(text, 'typewriter', t);
    assert.ok(!s.endsWith('\u09CD'), `"${s}" ends with a hasant`);
    assert.ok(text.startsWith(s));
  }
  assert.equal(revealText('one two three', 'words', 0.2), 'one two');
});

test('counters: Bengali digits when the counter text is Bengali', () => {
  assert.equal(counterText({id: 'c', type: 'counter', start: 0, end: 1, to: 2026, suffix: ' সাল'}, 2026), '২,০২৬ সাল');
  assert.equal(counterText({id: 'c', type: 'counter', start: 0, end: 1, to: 2026, text: 'বছর'}, 1234), '১,২৩৪');
  assert.equal(counterText({id: 'c', type: 'counter', start: 0, end: 1, to: 2026, prefix: '$'}, 1234), '$1,234');
  assert.equal(counterText({id: 'c', type: 'counter', start: 0, end: 1, from: 0.5, to: 9.5}, 3.14), '3.1');
});

test('all caption styles draw, and the spoken word changes the picture', async () => {
  assert.equal(CAPTION_PRESETS.length, 19);
  for (const preset of CAPTION_PRESETS) {
    const p = base();
    p.captionStyle = {...p.captionStyle, preset: preset as CaptionPreset};
    p.captions.push({id: 'c', assetId: 'a', srcStart: 0, srcEnd: 2, text: 'বাংলা ক্যাপশন test', words: [{w: 'বাংলা', t0: 0, t1: 0.6}, {w: 'ক্যাপশন', t0: 0.6, t1: 1.2}, {w: 'test', t0: 1.2, t1: 2}]});
    const L = await OverlayLayer.create(p, 0, 20);
    const a = Buffer.from(L.frame(Math.round(0.3 * 25)));
    const b = Buffer.from(L.frame(Math.round(0.9 * 25)));
    let inkA = 0;
    for (let k = 3; k < a.length; k += 4) if (a[k] > 64) inkA++;
    assert.ok(inkA > 100, `${preset}: drew ${inkA} pixels`);
    assert.ok(!a.equals(b), `${preset}: the frame changes when the next word is spoken`);
  }
});

test('captions only (when Remotion draws the graphics) and the merged drawing intervals', async () => {
  const p = one({type: 'kinetic', text: 'graphic', start: 0, end: 1});
  p.captions.push({id: 'c', assetId: 'a', srcStart: 3, srcEnd: 4, text: 'caption'});
  p.overlays.push({id: 'o2', type: 'text', text: 'x', start: 0.5, end: 1.5});
  const all = await OverlayLayer.create(p, 0, 20);
  assert.deepEqual(all.intervals(), [{a: 0, b: 1.5}, {a: 3, b: 4}]);
  const caps = await OverlayLayer.create(p, 0, 20, {overlays: false, captions: true});
  assert.deepEqual(caps.intervals(), [{a: 3, b: 4}]);
  assert.equal(caps.draw(0.5), false);
});

test('fonts: weights resolve like a browser, and each weight is its own registered face', () => {
  assert.equal(nearestWeight([400, 600, 700], 500), 400);
  assert.equal(nearestWeight([400, 600, 700], 800), 700);
  assert.equal(nearestWeight([400], 900), 400);
  assert.equal(nearestWeight([700, 900], 300), 700);
  OverlayLayer.create(base(), 0, 1); // registers the fonts
  assert.match(fontCss('Inter', 40, 900), /^900 40\.00px "Inter 900", "Hind Siliguri 700", "Noto Sans Bengali 700"/);
  assert.match(fontCss('Anton', 40, 800), /^800 40\.00px "Anton 400"/, 'a bold request on a font without bold is emboldened, as browsers do');
  assert.match(fontCss('Unknown', 40, 400), /"Hind Siliguri 400"/);
});

test('picture-in-picture: pictures with a rounded, bordered frame; the video mask is rounded', async () => {
  const dir = path.join(ROOT, '.cache', `test-overlay-${process.pid}`);
  fs.mkdirSync(dir, {recursive: true});
  try {
    const c = createCanvas(200, 100);
    const x = c.getContext('2d');
    x.fillStyle = '#00ff00';
    x.fillRect(0, 0, 200, 100);
    const pic = path.join(dir, 'pic.png');
    fs.writeFileSync(pic, c.toBuffer('image/png'));
    const p = base();
    p.assets.push({id: 'pic', name: 'pic', path: pic, kind: 'image', duration: 0, width: 200, height: 100, fps: 25, hasAudio: false});
    p.overlays.push({id: 'i', type: 'image', assetId: 'pic', start: 0, end: 4, x: 0.5, y: 0.5, w: 0.5, radius: 40, border: 10, borderColor: '#ff0000', animation: 'none', shadow: false});
    const L = await OverlayLayer.create(p, 0, 20);
    const f = L.frame(25);
    const px = (X: number, Y: number) => [...f.subarray((Y * 640 + X) * 4, (Y * 640 + X) * 4 + 4)];
    assert.deepEqual(px(320, 180), [0, 255, 0, 255], 'picture in the middle');
    // the box is 320×160 at (160,100), u = 1/3: the 3.3 px border sits just outside it, corners rounded (13.3 + 3.3 px)
    assert.deepEqual(px(158, 180), [255, 0, 0, 255], 'red border on the left');
    assert.equal(px(158, 98)[3], 0, 'rounded corner is cut away');
    const mask = await loadImage(pipMaskPng(100, 60, 20));
    const mc = createCanvas(100, 60);
    mc.getContext('2d').drawImage(mask, 0, 0);
    const md = mc.getContext('2d').getImageData(0, 0, 100, 60).data;
    assert.equal(md[(30 * 100 + 50) * 4], 255, 'mask white inside');
    assert.equal(md[0], 0, 'mask black in the corner');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('spring settles at 1 and starts at 0', () => {
  assert.equal(spring(0, 25), 0);
  assert.ok(Math.abs(spring(100, 25, {damping: 14, stiffness: 160}) - 1) < 1e-3);
  assert.ok(spring(5, 25, {damping: 10, stiffness: 180}) > 0.5);
});

test('a rendered frame (ffmpeg + built-in layer) shows the title card and the caption', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 60_000}, async () => {
  const dir = path.join(ROOT, '.cache', `test-overlay-frame-${process.pid}`);
  fs.mkdirSync(dir, {recursive: true});
  try {
    const clip = path.join(dir, 'black.mp4');
    spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=25:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]);
    const p = base();
    p.assets[0] = {...p.assets[0], path: clip, duration: 4};
    p.segments[0] = {...p.segments[0], out: 4};
    p.overlays.push({id: 't', type: 'title', start: 0, end: 1.5, text: 'Title', animation: 'none'});
    p.captionStyle = {...p.captionStyle, background: '', color: '#ffffff', y: 0.5};
    p.captions.push({id: 'c', assetId: 'a', srcStart: 2, srcEnd: 4, text: 'ক্যাপশন ক্যাপশন'});
    const opts = {dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}};
    const look = async (t: number) => {
      const img = await loadImage(await ffmpegStill(p, t, 1, opts));
      const c = createCanvas(640, 360);
      c.getContext('2d').drawImage(img, 0, 0);
      return c.getContext('2d').getImageData(0, 0, 640, 360).data;
    };
    const title = await look(0.5);
    const corner = [title[0], title[1], title[2]];
    assert.ok(corner[2] > 150 && corner[0] < 100, `title card background is the brand blue in the corner, got ${corner}`);
    const cap = await look(3);
    let white = 0;
    for (let k = 0; k < cap.length; k += 4) if (cap[k] > 200 && cap[k + 1] > 200 && cap[k + 2] > 200) white++;
    assert.ok(white > 300, `caption text is burned in (${white} white pixels on black)`);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
