// The overlay renderer animates with a damped spring in JavaScript; ffmpeg has to animate the video
// picture-in-picture underneath with the same curve, or the frame the canvas draws and the moving picture inside it
// drift apart on screen. springExpr writes the same closed form as an ffmpeg expression. These tests check the two
// against each other, the second one by actually asking ffmpeg.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {config} from '../server/config.mjs';
import {spring, springExpr} from '../shared/overlay/anim';
import {hasFfmpeg} from './lib/server';

const CFG = {damping: 14, stiffness: 160};
const FPS = 30;

test('springExpr refuses a spring it cannot write out, instead of rendering a different curve', () => {
  // critically damped and overdamped springs have other closed forms; silently using the underdamped one would
  // animate the export differently from the preview
  assert.throws(() => springExpr('t', FPS, {damping: 40, stiffness: 100}), /underdamped/);
});

test('ffmpeg computes the same spring as the overlay renderer', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120_000}, () => {
  // Evaluated as an audio source, one sample per frame: audio samples are plain floats, so nothing rescales them on
  // the way out. (Reading it back as a grey picture does not work - ffmpeg treats that as limited-range video and
  // stretches 16..235 to 0..255, which looks exactly like a wrong curve.)
  const frames = 30;
  const expr = springExpr('t', FPS, CFG);
  const r = spawnSync(
    config.ffmpeg,
    ['-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=${FPS}:d=${frames / FPS}`, '-f', 'f32le', '-ac', '1', '-'],
    {encoding: 'buffer', maxBuffer: 1 << 20},
  );
  assert.equal(r.status, 0, String(r.stderr));
  const got: number[] = [];
  for (let i = 0; i + 4 <= r.stdout.length; i += 4) got.push(r.stdout.readFloatLE(i));
  assert.ok(got.length >= frames - 1, `ffmpeg returned ${got.length} samples`);
  for (let f = 0; f < got.length; f++) {
    const want = spring(f, FPS, CFG);
    assert.ok(Math.abs(got[f] - want) < 1e-5, `frame ${f}: ffmpeg says ${got[f].toFixed(6)}, the renderer says ${want.toFixed(6)}`);
  }
  // and it really is a spring, not an easing: it overshoots past 1 and settles back
  assert.ok(Math.max(...got) > 1.02, 'the curve never overshoots - that is not a spring');
  assert.ok(Math.abs(got[got.length - 1] - 1) < 0.1, 'the curve has not settled');
});
