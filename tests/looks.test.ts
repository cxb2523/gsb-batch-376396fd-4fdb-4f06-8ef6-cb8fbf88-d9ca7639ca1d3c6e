// The light-leak transition and the VHS look were the last two things the ffmpeg renderer could not draw: it faded
// from black for the leak and left the scan lines off the VHS. Both are drawn now, from the numbers in
// shared/looks.ts, which the preview and Remotion read too. These tests measure the exported picture, because a
// gradient and a row pattern are exactly the kind of thing that can be "in the filter graph" and invisible.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config, ROOT} from '../server/config.mjs';
import {ffmpegStill} from '../server/ffrender';
import {emptyProject} from '../shared/timeline';
import {leakGradientCss, leakIntensity, scanlinesCss, LEAK, SCANLINES} from '../shared/looks';
import type {Asset, Project} from '../shared/types';
import {hasFfmpeg} from './lib/server';

const dir = path.join(ROOT, '.cache', `test-looks-${process.pid}`);
const W = 480;
const H = 270;

function project(colour: string): Project {
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, `${colour.replace(/[^a-z0-9]/gi, '')}.mp4`);
  if (!fs.existsSync(file)) {
    const r = spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${colour}:s=${W}x${H}:r=25:d=4`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], {encoding: 'utf8'});
    assert.equal(r.status, 0, String(r.stderr));
  }
  const p = emptyProject('looks', 'looks');
  Object.assign(p, {width: W, height: H, fps: 25});
  const a: Asset = {id: 'a', name: path.basename(file), path: file, kind: 'video', duration: 4, width: W, height: H, fps: 25, hasAudio: false};
  p.assets.push(a);
  p.segments.push({id: 's1', assetId: 'a', in: 0, out: 3, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: 'none', duration: 0}});
  return p;
}

/** The rendered JPEG back as raw RGB. */
function pixels(jpg: Buffer): Buffer {
  const f = path.join(dir, 'probe.jpg');
  fs.writeFileSync(f, jpg);
  const r = spawnSync(config.ffmpeg, ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {encoding: 'buffer', maxBuffer: 1 << 26});
  assert.equal(r.status, 0, String(r.stderr));
  return r.stdout;
}
const at = (px: Buffer, x: number, y: number) => {
  const i = (Math.round(y) * W + Math.round(x)) * 3;
  return {r: px[i], g: px[i + 1], b: px[i + 2]};
};
/** Mean brightness of one row. */
const rowMean = (px: Buffer, y: number) => {
  let s = 0;
  for (let x = 0; x < W; x++) s += px[(y * W + x) * 3] + px[(y * W + x) * 3 + 1] + px[(y * W + x) * 3 + 2];
  return s / (W * 3);
};

const opts = () => ({dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}});

test('leakIntensity is nothing at both ends of the transition and strongest in the middle', () => {
  assert.equal(leakIntensity(0), 0);
  assert.equal(leakIntensity(1), 0);
  assert.ok(leakIntensity(0.5) > 0.99, 'the middle of the transition is the brightest point');
  assert.ok(leakIntensity(0.25) < leakIntensity(0.5) && leakIntensity(0.75) < leakIntensity(0.5));
});

test('the preview and Remotion build the leak and the scan lines from the shared numbers, not their own copies', () => {
  // if either file spells the colours out again, the export and the editor can drift apart without a test noticing
  for (const f of ['web/NativePreview.tsx', 'remotion/Composition.tsx']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/rgba\(255\s*,\s*170\s*,\s*60/.test(src), `${f} spells the leak colour out instead of using leakGradientCss()`);
    assert.ok(src.includes('leakGradientCss()') && src.includes('scanlinesCss('), `${f} should draw both looks from shared/looks.ts`);
  }
  assert.ok(leakGradientCss().includes(`${LEAK.at.x * 100}% ${LEAK.at.y * 100}%`));
  assert.ok(scanlinesCss(1).includes(`${SCANLINES.period}px`));
});

test('the light leak really puts a warm glow in the picture, and only during the transition', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 300_000}, async () => {
  const p = project('0x303030');
  p.segments[0].transition = {type: 'leak', duration: 1};
  // halfway through the leak, and a second after it has finished
  const [mid, after] = await Promise.all([ffmpegStill(p, 0.5, 1, opts()), ffmpegStill(p, 2.0, 1, opts())]);
  const m = pixels(mid);
  const a = pixels(after);
  // the glow sits at 80% / 20% of the frame: warm there, and the far corner is the darkest part of it
  const hot = at(m, LEAK.at.x * W, LEAK.at.y * H);
  const cold = at(m, 0.05 * W, 0.95 * H);
  assert.ok(hot.r > hot.b + 40, `the glow is not warm: rgb ${hot.r},${hot.g},${hot.b}`);
  assert.ok(hot.r > cold.r + 60, `the glow is not brightest at its centre (${hot.r} vs ${cold.r} in the far corner)`);
  // once the transition is over the picture is the flat grey again, with no warm cast left
  const plain = at(a, LEAK.at.x * W, LEAK.at.y * H);
  assert.ok(Math.abs(plain.r - plain.b) < 12, `the leak is still showing after the transition: rgb ${plain.r},${plain.g},${plain.b}`);
});

test('the VHS effect draws its scan lines, not only grain and an RGB split', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 300_000}, async () => {
  const p = project('0x808080');
  p.segments[0].effects = [{id: 'e', type: 'vhs', amount: 1}];
  const px = pixels(await ffmpegStill(p, 1.5, 1, opts()));
  // rows 0,1 of every 4 are darkened and rows 2,3 are not; grain is random, so compare the averages of many rows
  let dark = 0;
  let light = 0;
  let n = 0;
  for (let y = 40; y < H - 40; y += SCANLINES.period) {
    dark += rowMean(px, y);
    light += rowMean(px, y + SCANLINES.on);
    n++;
  }
  dark /= n;
  light /= n;
  assert.ok(light - dark > 8, `the scan lines are not in the picture: darkened rows average ${dark.toFixed(1)}, the others ${light.toFixed(1)}`);
});

test.after(() => fs.rmSync(dir, {recursive: true, force: true}));
