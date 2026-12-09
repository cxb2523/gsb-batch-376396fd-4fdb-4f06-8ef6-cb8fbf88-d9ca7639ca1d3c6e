// Lottie was the one thing in Studio that needed the optional, non-free Remotion renderer. Skia's Skottie draws it
// instead, from canvaskit-wasm, which is BSD-licensed and free for everyone. These tests run only where that
// engine is installed (npm run lottie:install) and are skipped otherwise, exactly like the Remotion tests.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../server/config.mjs';
import {planFfmpeg} from '../server/ffrender';
import {OverlayLayer} from '../server/overlay';
import {loadLottie, lottieDir} from '../server/overlay/lottie';
import {emptyProject} from '../shared/timeline';
import type {Asset, Project} from '../shared/types';

const dir = path.join(ROOT, '.cache', `test-lottie-${process.pid}`);
const skip = lottieDir() ? false : 'the optional Lottie engine is not installed (npm run lottie:install)';

/**
 * A square that slides from the left edge to the right over two seconds. It moves rather than turns on purpose: a
 * square rotating about its own middle covers the same pixels either way round, so a test on it would pass even if
 * the animation were frozen.
 */
const LOTTIE = {
  v: '5.7.4', fr: 30, ip: 0, op: 60, w: 200, h: 200, nm: 'slide', ddd: 0, assets: [],
  layers: [{
    ddd: 0, ind: 1, ty: 4, nm: 'box', sr: 1,
    ks: {
      o: {a: 0, k: 100},
      r: {a: 0, k: 0},
      p: {a: 1, k: [{t: 0, s: [30, 100, 0], e: [170, 100, 0], i: {x: [0.5], y: [1]}, o: {x: [0.5], y: [0]}}, {t: 60, s: [170, 100, 0]}]},
      a: {a: 0, k: [0, 0, 0]},
      s: {a: 0, k: [100, 100, 100]},
    },
    ao: 0,
    shapes: [{ty: 'gr', it: [
      {ty: 'rc', d: 1, s: {a: 0, k: [50, 50]}, p: {a: 0, k: [0, 0]}, r: {a: 0, k: 0}},
      {ty: 'fl', c: {a: 0, k: [0.4, 0.9, 0.2, 1]}, o: {a: 0, k: 100}},
      {ty: 'tr', p: {a: 0, k: [0, 0]}, a: {a: 0, k: [0, 0]}, s: {a: 0, k: [100, 100]}, r: {a: 0, k: 0}, o: {a: 0, k: 100}},
    ]}],
    ip: 0, op: 60, st: 0, bm: 0,
  }],
};

function file(): string {
  fs.mkdirSync(dir, {recursive: true});
  const f = path.join(dir, 'slide.json');
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(LOTTIE));
  return f;
}

function project(): Project {
  const p = emptyProject('lot', 'lottie test');
  Object.assign(p, {width: 640, height: 360, fps: 30});
  const a: Asset = {id: 'l', name: 'slide.json', path: file(), kind: 'lottie', duration: 2, width: 200, height: 200, fps: 30, hasAudio: false};
  p.assets.push(a);
  p.overlays.push({id: 'o', type: 'lottie', assetId: 'l', start: 0, end: 2, x: 0.5, y: 0.5, w: 0.5, animation: 'none'} as Project['overlays'][number]);
  return p;
}

/** How many pixels are solid, and how many changed between two frames' alpha. */
const solid = (a: Uint8ClampedArray) => [...a].filter((v) => v > 10).length;
const changed = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 20) n++;
  return n;
};
function alphaOfDrawable(drawable: unknown, w: number, h: number): Uint8ClampedArray {
  const c = drawable as {getContext(k: '2d'): {getImageData(x: number, y: number, w: number, h: number): {data: Uint8ClampedArray}}};
  const d = c.getContext('2d').getImageData(0, 0, w, h).data;
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3];
  return out;
}

test('without the engine and without Remotion, a Lottie animation is reported as left out, not drawn wrong', () => {
  const plan = planFfmpeg(project(), {remotion: false, lottie: false});
  assert.equal(plan.omitted.length, 1);
  assert.match(plan.omitted[0], /Lottie/);
  assert.match(plan.omitted[0], /lottie:install/, 'the note should say how to fix it');
});

test('with the engine, nothing is left out of the export', {skip}, () => {
  assert.deepEqual(planFfmpeg(project(), {remotion: false, lottie: true}).omitted, []);
});

test('Skottie reads a Lottie file and animates it', {skip}, async () => {
  const pl = await loadLottie(file());
  assert.ok(pl, 'the engine is installed but would not load the file');
  assert.equal(pl.width, 200);
  assert.equal(pl.height, 200);
  assert.ok(Math.abs(pl.duration - 2) < 0.01, `duration ${pl.duration}`);
  const first = alphaOfDrawable(pl.frame(0, 100, 100), 100, 100);
  const later = alphaOfDrawable(pl.frame(1.0, 100, 100), 100, 100);
  const on = solid(first);
  assert.ok(on > 100, 'nothing was drawn at all');
  // the square has moved most of the way across, so almost none of it is where it started
  assert.ok(changed(first, later) > on, `the animation did not move: ${changed(first, later)} pixels changed out of ${on}`);
  pl.close();
});

test('the overlay layer draws the animation into the frames it sends to ffmpeg', {skip}, async () => {
  const p = project();
  const layer = await OverlayLayer.create(p, 0, 2, {overlays: true, captions: false, lottie: true});
  assert.ok(layer.hasContent, 'the layer says there is nothing to draw');
  const alphaOfFrame = (i: number) => {
    const b = layer.frame(i);
    const out = new Uint8ClampedArray(b.length / 4);
    for (let k = 0; k < out.length; k++) out[k] = b[k * 4 + 3];
    return out;
  };
  const first = alphaOfFrame(0);
  const later = alphaOfFrame(Math.round(1.0 * p.fps));
  const on = solid(first);
  assert.ok(on > 100, 'the Lottie animation is not reaching the layer');
  assert.ok(changed(first, later) > on, 'the layer is not animating it');
  layer.close();
});

test('a Lottie overlay is left out of the layer when the engine is not asked for', {skip}, async () => {
  const layer = await OverlayLayer.create(project(), 0, 2, {overlays: true, captions: false, lottie: false});
  assert.equal(layer.hasContent, false, 'a Lottie overlay was drawn although the engine was not asked for');
  layer.close();
});

test('a Lottie file Skottie cannot read is refused, not drawn as an empty box', {skip}, async () => {
  fs.mkdirSync(dir, {recursive: true});
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, '{"not":"a lottie"}');
  await assert.rejects(() => loadLottie(bad), /Lottie|Skottie/i);
});

test.after(() => fs.rmSync(dir, {recursive: true, force: true}));
