// Glass panels and the highlighter change the picture BENEATH them, which a layer drawn on top cannot do: the glass
// was see-through and the marker pen washed the board out. The canvas now draws two extra layers - the panel's shape
// and the pen's colour - under the graphics in the same piped frame, and ffmpeg blurs and multiplies the picture
// with them. The risky part is the muting: on those passes the whole drawing code still runs, and everything that
// does not belong on the layer must reach no pixels at all. That is what these tests check first.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config, ROOT} from '../server/config.mjs';
import {ffmpegStill, planFfmpeg} from '../server/ffrender';
import {OverlayLayer} from '../server/overlay';
import {emptyProject} from '../shared/timeline';
import type {Asset, Overlay, Project} from '../shared/types';
import {hasFfmpeg} from './lib/server';

const dir = path.join(ROOT, '.cache', `test-under-${process.pid}`);
const W = 640;
const H = 360;

function project(overlay: Partial<Overlay>, source = `color=c=0x101010:s=${W}x${H}:r=25:d=4`): Project {
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, `${source.replace(/[^a-z0-9]/gi, '')}.mp4`);
  if (!fs.existsSync(file)) {
    const r = spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', source, '-c:v', 'libx264', '-pix_fmt', 'yuv444p', '-crf', '12', file], {encoding: 'utf8'});
    assert.equal(r.status, 0, String(r.stderr));
  }
  const p = emptyProject('u', 'under');
  Object.assign(p, {width: W, height: H, fps: 25});
  const a: Asset = {id: 'a', name: path.basename(file), path: file, kind: 'video', duration: 4, width: W, height: H, fps: 25, hasAudio: false};
  p.assets.push(a);
  p.segments.push({id: 's1', assetId: 'a', in: 0, out: 3, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: 'none', duration: 0}});
  if (Object.keys(overlay).length) p.overlays.push({id: 'o', start: 0, end: 3, ...overlay} as Overlay);
  return p;
}

/** One band of the stacked frame the layer pipes, as RGBA. */
const band = (buf: Buffer, k: number) => buf.subarray(k * W * H * 4, (k + 1) * W * H * 4);
/** Bounding box of everything the band paints. */
function box(b: Buffer) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (b[(y * W + x) * 4 + 3] > 2) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return {x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1};
}

test('a project with no glass and no highlighter pipes one plain layer, exactly as before', async () => {
  const p = project({type: 'title', text: 'Hello'});
  const layer = await OverlayLayer.create(p, 0, 1, {overlays: true, captions: true, under: true});
  assert.deepEqual(layer.unders, [], 'nothing should be drawn under an ordinary edit');
  assert.equal(layer.frame(0).length, W * H * 4, 'the piped frame is one layer tall');
  layer.close();
});

test('the glass pass draws the panel and nothing else - no text, no gradient, no shadow', async () => {
  const p = project({type: 'stat', from: 0, to: 90, text: 'students', subtitle: 'this year'});
  const layer = await OverlayLayer.create(p, 0, 1, {overlays: true, captions: true, under: true});
  assert.deepEqual(layer.unders, ['blur']);
  const f = layer.frame(5);
  assert.equal(f.length, W * H * 4 * 2, 'the graphics layer and the glass layer are stacked in one frame');
  const mask = band(f, 1);
  const b = box(mask);
  assert.ok(b.w > 40 && b.h > 20, `the panel's shape is not on the glass layer (${b.w}x${b.h})`);
  assert.ok(b.w < W && b.h < H, 'the glass layer covers the whole frame: something other than the panel is painting');
  // the card's number and labels are drawn in the normal pass; the glass layer is a plain white shape.
  // The threshold is 2, not 8: a leaked shadow shows up as a ring of a few units of alpha, so a higher cut-off
  // would ignore exactly the thing this test is for.
  for (let i = 0; i < W * H; i++) {
    const a = mask[i * 4 + 3];
    if (a > 2) assert.ok(mask[i * 4] > 240 && mask[i * 4 + 1] > 240 && mask[i * 4 + 2] > 240, `the glass layer has colour in it at pixel ${i}: something is painting that should be muted`);
  }
  // and the card itself is still drawn normally on top: muting must not have swallowed it
  const top = box(band(f, 0));
  assert.ok(top.w > b.w && top.h > b.h, `the card is missing from the graphics layer (${top.w}x${top.h})`);
  // the blur has to land where the panel is, or the picture is smeared in the wrong place. Compare middles: the
  // graphics box is bigger (it holds the number and the labels), so it is the centres that must agree.
  assert.ok(Math.abs((b.x0 + b.x1) / 2 - (top.x0 + top.x1) / 2) < 8, `the glass mask is not centred on the card: ${(b.x0 + b.x1) / 2} against ${(top.x0 + top.x1) / 2}`);
  assert.ok(b.x0 >= top.x0 - 2 && b.x1 <= top.x1 + 2 && b.y0 >= top.y0 - 2 && b.y1 <= top.y1 + 2, 'the glass mask sticks out past the card it belongs to');
  layer.close();
});

test('the marker pass draws the pen and nothing else, and the graphics layer leaves it alone', async () => {
  const p = project({type: 'shape', shape: 'highlight', x: 0.5, y: 0.5, w: 0.4, h: 0.12, color: '#ffe94d'});
  const layer = await OverlayLayer.create(p, 0, 1, {overlays: true, captions: true, under: true});
  assert.deepEqual(layer.unders, ['multiply']);
  const f = layer.frame(20);
  const mark = band(f, 1);
  const pen = box(mark);
  assert.ok(pen.w > 40 && pen.h > 10, `the pen is not on the multiply layer (${pen.w}x${pen.h})`);
  // it is drawn where it was asked for: middle of the frame, 40% of the width
  assert.ok(Math.abs((pen.x0 + pen.x1) / 2 - W / 2) < 8 && Math.abs((pen.y0 + pen.y1) / 2 - H / 2) < 8, `the pen is not where the overlay puts it (${pen.x0}-${pen.x1}, ${pen.y0}-${pen.y1})`);
  assert.ok(Math.abs(pen.w - W * 0.4) < 12, `the pen is the wrong width: ${pen.w} against ${Math.round(W * 0.4)}`);
  // THE COLOUR, which the bounding box cannot see. This layer is multiplied into the video, so anything dark on it
  // darkens the picture: a drop shadow left set by the surrounding draw code used to tint the pen (255,233,78 came
  // out as 214,195,65) and ring it with a black halo. Every pixel of this layer must be the pen's own colour.
  const c = ((H / 2) * W + W / 2) * 4;
  assert.ok(mark[c] > 250 && mark[c + 1] > 225 && mark[c + 2] < 110, `the pen's colour is wrong: rgb ${mark[c]},${mark[c + 1]},${mark[c + 2]} - something is being multiplied in with it`);
  for (let i = 0; i < W * H; i++) {
    if (mark[i * 4 + 3] > 2) assert.ok(mark[i * 4] > 240, `the multiply layer has a dark pixel at ${i} (rgb ${mark[i * 4]},${mark[i * 4 + 1]},${mark[i * 4 + 2]}): it would darken the picture around the pen`);
  }
  // the graphics layer must now be empty: drawing the mark twice would double it
  const top = box(band(f, 0));
  assert.ok(top.x1 < 0, 'the highlighter is still drawn on the graphics layer as well as under the picture');
  layer.close();
});

test('the highlighter is multiplied into the picture, so a dark board stays dark under it', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 300_000}, async () => {
  const opts = {dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}};
  const p = project({type: 'shape', shape: 'highlight', x: 0.5, y: 0.5, w: 0.5, h: 0.2, color: '#ffe94d'});
  const i = ((H / 2) * W + W / 2) * 3 | 0;
  const dark = pixels(await ffmpegStill(p, 1.5, 1, opts));
  // laid over the picture at 45% the dark board would come out around 115,105,35; multiplied it stays near black
  assert.ok(dark[i] < 40 && dark[i + 1] < 40 && dark[i + 2] < 40, `the pen is painted over the picture instead of into it: rgb ${dark[i]},${dark[i + 1]},${dark[i + 2]}`);

  // on a light board the pen shows: warm, and never brighter than what it is drawn on - which is what multiplying
  // means and what laying 45% yellow on top could not do (that would lift the grey from 176 to about 211)
  const board = `color=c=0xb0b0b0:s=${W}x${H}:r=25:d=4`;
  const lit = pixels(await ffmpegStill(project({type: 'shape', shape: 'highlight', x: 0.5, y: 0.5, w: 0.5, h: 0.2, color: '#ffe94d'}, board), 1.5, 1, opts));
  const bare = pixels(await ffmpegStill(project({}, board), 1.5, 1, opts));
  assert.ok(lit[i] - lit[i + 2] > 30, `the marker leaves no colour: rgb ${lit[i]},${lit[i + 1]},${lit[i + 2]}`);
  assert.ok(lit[i] <= bare[i] + 3, `the marker brightens the picture (${lit[i]} against ${bare[i]}): it is being laid on top, not multiplied in`);
});

/** The rendered JPEG back as raw RGB. */
function pixels(jpg: Buffer): Buffer {
  const f = path.join(dir, 'probe.jpg');
  fs.writeFileSync(f, jpg);
  const r = spawnSync(config.ffmpeg, ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {encoding: 'buffer', maxBuffer: 1 << 26});
  assert.equal(r.status, 0, String(r.stderr));
  return r.stdout;
}

test('the picture behind a glass panel is really blurred', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 300_000}, async () => {
  const opts = {dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}};
  // fine vertical bars: a translucent panel would keep them, a blur cannot
  const bars = `color=c=black:s=${W}x${H}:r=25:d=4,geq=lum='if(lt(mod(X,6),3),235,16)':cb=128:cr=128`;
  const stat = {type: 'stat', from: 0, to: 90, text: 'students'} as Partial<Overlay>;
  const p = project(stat, bars);
  const layer = await OverlayLayer.create(p, 0, 1, {overlays: true, captions: true, under: true});
  const b = box(band(layer.frame(25), 1));
  layer.close();
  // a line across the panel, a tenth of the way down from its top edge: inside the glass, above the big number
  const y = Math.round(b.y0 + b.h * 0.1);
  const swing = (px: Buffer, from: number, to: number) => {
    let s = 0;
    for (let x = from; x < to; x++) s += Math.abs(px[(y * W + x) * 3] - px[(y * W + x + 1) * 3]);
    return s / (to - from);
  };
  const withCard = pixels(await ffmpegStill(p, 1.0, 1, opts));
  const plain = pixels(await ffmpegStill(project({}, bars), 1.0, 1, opts));
  const inside = swing(withCard, b.x0 + Math.round(b.w * 0.15), b.x1 - Math.round(b.w * 0.15));
  const bare = swing(plain, b.x0 + Math.round(b.w * 0.15), b.x1 - Math.round(b.w * 0.15));
  assert.ok(bare > 40, `the test pattern has no detail to lose (${bare.toFixed(1)})`);
  assert.ok(inside < bare * 0.2, `the bars are still showing through the glass: ${inside.toFixed(1)} against ${bare.toFixed(1)} on the bare picture`);
});

test('the gated under-layers leave the picture alone outside their own seconds', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 300_000}, async () => {
  // The blur and the multiply are switched on only inside their graphic's interval, so for the rest of the export
  // ffmpeg does not run them. That saving is worthless if the gate changes the picture: these two stills check the
  // frame before the marker starts is the bare picture, and the one inside it is still multiplied.
  const opts = {dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}};
  const board = `color=c=0xb0b0b0:s=${W}x${H}:r=25:d=4`;
  const pen = () => {
    const p = project({}, board);
    p.overlays.push({id: 'h', type: 'shape', shape: 'highlight', x: 0.5, y: 0.5, w: 0.5, h: 0.2, color: '#ffe94d', start: 2, end: 3} as Overlay);
    return p;
  };
  const i = ((H / 2) * W + W / 2) * 3 | 0;
  const [before, during, bare] = await Promise.all([ffmpegStill(pen(), 0.5, 1, opts), ffmpegStill(pen(), 2.5, 1, opts), ffmpegStill(project({}, board), 0.5, 1, opts)]);
  const b = pixels(before);
  const n0 = pixels(bare);
  assert.ok(Math.abs(b[i] - n0[i]) <= 2 && Math.abs(b[i + 2] - n0[i + 2]) <= 2, `the gated multiply changes the picture before the marker exists: rgb ${b[i]},${b[i + 1]},${b[i + 2]} against ${n0[i]},${n0[i + 1]},${n0[i + 2]}`);
  const d = pixels(during);
  assert.ok(d[i] - d[i + 2] > 30, `the marker does not show while it is on screen: rgb ${d[i]},${d[i + 1]},${d[i + 2]}`);
  assert.ok(d[i] <= n0[i] + 3, 'the marker brightens the picture: it is not being multiplied in');
});

test('the plan no longer claims the glass and the highlighter are simplified', () => {
  const p = project({type: 'stat', from: 0, to: 9, text: 'x'});
  p.overlays.push({id: 'h', type: 'shape', shape: 'highlight', start: 0, end: 1} as Overlay);
  const plan = planFfmpeg(p, {remotion: false});
  assert.ok(!plan.approximated.some((x) => /highlighter|glass/.test(x)), `still reported as simplified: ${plan.approximated.join('; ')}`);
  // but the one case that IS still simplified has to say so: with Remotion drawing the graphics the under-layers
  // are not sent, so a glass caption loses its blur. Silence there would be a lie, not an improvement.
  const g = project({});
  g.captionStyle = {...g.captionStyle, enabled: true, preset: 'glass'};
  g.captions.push({id: 'c', assetId: 'a', srcStart: 0, srcEnd: 2, text: 'hello there'});
  assert.ok(!planFfmpeg(g, {remotion: false}).approximated.some((x) => /glass/.test(x)), 'the built-in renderer does blur it');
  assert.ok(planFfmpeg(g, {remotion: true, graphics: 'remotion'}).approximated.some((x) => /glass captions/.test(x)), 'a glass caption loses its blur under STUDIO_GRAPHICS=remotion and nothing says so');
});

test('a glass CAPTION marks its own shape on the blur layer, and only its shape', async () => {
  // the captions have their own container code, separate from the cards': it needs its own test or it can regress
  // on its own
  const p = project({});
  p.captionStyle = {...p.captionStyle, enabled: true, preset: 'glass'};
  p.captions.push({id: 'c', assetId: 'a', srcStart: 0, srcEnd: 2, text: 'hello there'});
  const layer = await OverlayLayer.create(p, 0, 1, {overlays: true, captions: true, under: true});
  assert.deepEqual(layer.unders, ['blur'], 'a glass caption needs the blur layer');
  const f = layer.frame(10);
  const mask = band(f, 1);
  const b = box(mask);
  assert.ok(b.w > 40 && b.h > 10, `the caption's panel is not on the blur layer (${b.w}x${b.h})`);
  for (let i = 0; i < W * H; i++) {
    if (mask[i * 4 + 3] > 2) assert.ok(mask[i * 4] > 240 && mask[i * 4 + 1] > 240 && mask[i * 4 + 2] > 240, `the caption's blur layer has colour at pixel ${i}: the words are leaking onto it`);
  }
  const top = box(band(f, 0));
  assert.ok(Math.abs((b.x0 + b.x1) / 2 - (top.x0 + top.x1) / 2) < 10, 'the caption blur is not where the caption is');
  layer.close();
});

test('two under-layers stack in the right order, and each is drawn only while its own graphic is on screen', async () => {
  // a stat card for the whole window and a highlighter only in its last second: the frame carries three bands, and
  // the marker's band must be empty before it starts. Drawing an under-layer costs a full extra canvas pass, so
  // paying it for the whole export because one second of it needs it is the cost this guards.
  const p = project({type: 'stat', from: 0, to: 90, text: 'students'});
  p.overlays.push({id: 'h', type: 'shape', shape: 'highlight', x: 0.5, y: 0.8, w: 0.4, h: 0.1, start: 2, end: 3} as Overlay);
  const layer = await OverlayLayer.create(p, 0, 3, {overlays: true, captions: true, under: true});
  assert.deepEqual(layer.unders, ['blur', 'multiply'], 'both under-layers, blur first');
  assert.deepEqual(layer.underIntervals(), [[{a: 0, b: 3}], [{a: 2, b: 3}]]);
  assert.equal(layer.frame(5).length, W * H * 4 * 3, 'the frame carries the graphics and both under-layers');
  const early = layer.frame(5);
  const late = layer.frame(Math.round(2.5 * p.fps));
  assert.ok(box(band(early, 1)).x1 > 0, 'the glass panel is missing from the blur band');
  assert.ok(box(band(early, 2)).x1 < 0, 'the marker band is drawn a second before the marker exists');
  assert.ok(box(band(late, 2)).x1 > 0, 'the marker is missing from its own band while it is on screen');
  assert.ok(box(band(late, 1)).x1 > 0, 'the glass panel disappeared from the blur band');
  layer.close();
});

test.after(() => fs.rmSync(dir, {recursive: true, force: true}));
