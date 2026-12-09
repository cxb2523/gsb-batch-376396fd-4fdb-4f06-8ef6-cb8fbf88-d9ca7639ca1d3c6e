// Camera shake used to be left out of exports: the editor showed it and the file did not have it, and the export
// note said so. These tests hold the two halves together — the ffmpeg renderer must really move the picture, and it
// must move it by the same amounts the preview does (shared/shake.ts).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config, ROOT} from '../server/config.mjs';
import {ffmpegStill, planFfmpeg} from '../server/ffrender';
import {emptyProject} from '../shared/timeline';
import {SHAKE_FREQ, SHAKE_MAX, SHAKE_MIX, shakeExpr, shakeOffset} from '../shared/shake';
import type {Asset, Project} from '../shared/types';
import {hasFfmpeg} from './lib/server';

const dir = path.join(ROOT, '.cache', `test-shake-${process.pid}`);

/** A still, generated clip with one segment, shaken or not. */
function project(shake: boolean): Project {
  fs.mkdirSync(dir, {recursive: true});
  const src = path.join(dir, 'still.mp4');
  if (!fs.existsSync(src)) {
    // One frame, looped: a video that never changes, so any difference between two frames of the export can only
    // come from the shake.
    const frame = path.join(dir, 'frame.png');
    const run = (args: string[]) => {
      const r = spawnSync(config.ffmpeg, ['-v', 'error', '-y', ...args], {encoding: 'utf8'});
      if (r.status !== 0) throw new Error(r.stderr);
    };
    run(['-f', 'lavfi', '-i', 'testsrc2=s=640x360', '-frames:v', '1', frame]);
    run(['-loop', '1', '-framerate', '25', '-t', '4', '-i', frame, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
  }
  const p = emptyProject('shake', 'shake test');
  Object.assign(p, {width: 640, height: 360, fps: 25});
  const asset: Asset = {id: 'a', name: 'still.mp4', path: src, kind: 'video', duration: 4, width: 640, height: 360, fps: 25, hasAudio: false};
  p.assets.push(asset);
  p.segments.push({
    id: 's1',
    assetId: 'a',
    in: 0,
    out: 3,
    volume: 1,
    focusX: 0.5,
    focusY: 0.5,
    transition: {type: 'none', duration: 0},
    ...(shake ? {effects: [{id: 'e', type: 'shake' as const, amount: 1}]} : {}),
  } as Project['segments'][number]);
  return p;
}

test('the two shake renderers cannot drift apart: the expression and the numbers are built from the same constants', () => {
  for (const axis of ['x', 'y'] as const) {
    const e = shakeExpr('it', 1, axis);
    assert.ok(e.includes(String(SHAKE_FREQ[axis][0])) && e.includes(String(SHAKE_FREQ[axis][1])), `${axis}: the expression does not use the shared frequencies`);
    assert.ok(e.includes(String(SHAKE_MIX[axis][0])), `${axis}: the expression does not use the shared mix`);
  }
  // the preview's numbers must match what the expression says, to the pixel at 1920
  for (const t of [0, 0.37, 1.4, 2.9]) {
    const o = shakeOffset(t, 1);
    const byHand = {
      x: SHAKE_MAX * (SHAKE_MIX.x[0] * Math.sin(t * SHAKE_FREQ.x[0]) + SHAKE_MIX.x[1] * Math.sin(t * SHAKE_FREQ.x[1])),
      y: SHAKE_MAX * (SHAKE_MIX.y[0] * Math.sin(t * SHAKE_FREQ.y[0]) + SHAKE_MIX.y[1] * Math.sin(t * SHAKE_FREQ.y[1])),
    };
    assert.ok(Math.abs(o.x - byHand.x) < 1e-12 && Math.abs(o.y - byHand.y) < 1e-12);
  }
  // and it stays inside the headroom, so the moved frame never shows an edge
  for (let t = 0; t < 10; t += 0.01) {
    const o = shakeOffset(t, 1);
    assert.ok(Math.abs(o.x) <= SHAKE_MAX + 1e-9 && Math.abs(o.y) <= SHAKE_MAX + 1e-9, `shake leaves the frame at ${t}s`);
  }
});

test('the export plan no longer says camera shake was left out', () => {
  const plan = planFfmpeg(project(true), {remotion: false});
  assert.ok(!plan.omitted.some((x) => /shake/i.test(x)), `still omitted: ${plan.omitted.join('; ')}`);
  assert.ok(!plan.approximated.some((x) => /shake/i.test(x)), `still approximated: ${plan.approximated.join('; ')}`);
});

test('a shaken clip really moves in the exported picture, and an unshaken one does not', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120_000}, async () => {
  const opts = {dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}};
  // Two moments far enough apart that the waves are nowhere near the same place.
  const shaken = await Promise.all([0.2, 1.1].map((t) => ffmpegStill(project(true), t, 1, opts)));
  const still = await Promise.all([0.2, 1.1].map((t) => ffmpegStill(project(false), t, 1, opts)));
  assert.ok(shaken[0].length > 0 && still[0].length > 0, 'nothing rendered');
  assert.ok(!shaken[0].equals(shaken[1]), 'the two shaken frames are identical: the shake did not reach the export');
  assert.ok(still[0].equals(still[1]), 'the unshaken frames differ: the source is not a still picture, so this test proves nothing');
});

test.after(() => fs.rmSync(dir, {recursive: true, force: true}));
