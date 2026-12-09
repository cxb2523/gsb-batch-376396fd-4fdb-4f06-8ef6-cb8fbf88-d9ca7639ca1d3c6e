// Cropping 16:9 to 9:16 keeps about a third of the width. Centred, that third is usually the wall behind the
// speaker: the export succeeds and the reel is of a curtain, with nothing in the timeline able to say so. These
// tests use footage where the "person" is deliberately on one side, and check that the framing follows them and
// that the quality check speaks up when nobody has framed the shot at all.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config, ROOT} from '../server/config.mjs';
import {reframes, subjectFocus, unframed} from '../server/reframe';
import {runQa} from '../server/qa';
import {emptyProject} from '../shared/timeline';
import type {Asset, Project} from '../shared/types';
import {hasFfmpeg} from './lib/server';

const dir = path.join(ROOT, '.cache', `test-reframe-${process.pid}`);
const skip = !hasFfmpeg && 'ffmpeg not installed';

/**
 * A 16:9 clip with one moving, skin-coloured figure at `at` (0..1 across the width) and a still, detailed
 * background everywhere else - which is the shape of every talking-head shot: the person moves, the room does not.
 */
function clip(name: string, at: number): string {
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, `${name}.mp4`);
  if (fs.existsSync(file)) return file;
  const x = Math.round(at * 1920 - 150);
  const r = spawnSync(
    config.ffmpeg,
    [
      '-v', 'error', '-y',
      // a busy background, so the test cannot pass by simply finding "detail"
      '-f', 'lavfi', '-i', 'color=c=0x204060:s=1920x1080:r=25:d=3',
      '-vf',
      `drawbox=x=0:y=0:w=1920:h=1080:color=0x204060:t=fill,` +
        `drawbox=x=120:y=200:w=300:h=600:color=0x3b7a3b:t=fill,` + // a plant: detailed, still, not skin
        `drawbox=x='${x}+18*sin(2*PI*t)':y='260+10*sin(3*PI*t)':w=300:h=520:color=0xd8a080:t=fill`, // the person
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '14', file,
    ],
    {encoding: 'utf8'},
  );
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}

test('the framing follows the person, wherever they are in the shot', {skip, timeout: 300_000}, async () => {
  const right = await subjectFocus(clip('right', 0.8), 0, 3, {width: 1080, height: 1920});
  const left = await subjectFocus(clip('left', 0.2), 0, 3, {width: 1080, height: 1920});
  assert.ok(right && left, 'the clips could not be read');
  assert.ok(right.x > 0.65, `a person on the right should pull the frame right, got focusX ${right.x.toFixed(2)}`);
  assert.ok(left.x < 0.35, `a person on the left should pull the frame left, got focusX ${left.x.toFixed(2)}`);
  // and it says so in words the agent can act on
  assert.match(right.note, /right/);
  assert.match(left.note, /left/);
  assert.ok(right.confidence > 0.7, `one person in one place should be framed confidently, got ${right.confidence.toFixed(2)}`);
});

test('the kept crop really contains the person: the picture is checked, not just the number', {skip, timeout: 300_000}, async () => {
  // Centring would keep x 640..1440 of 1920 and miss a figure at 0.8 entirely. This measures the crop the focus
  // asks for and counts skin-coloured pixels in it.
  const file = clip('right', 0.8);
  const f = await subjectFocus(file, 0, 3, {width: 1080, height: 1920});
  assert.ok(f);
  const cropW = Math.round(1080 * (1080 / 1920));
  const skinIn = (focusX: number) => {
    const x = Math.round((1920 - cropW) * focusX);
    const r = spawnSync(config.ffmpeg, ['-v', 'error', '-ss', '1', '-i', file, '-vf', `crop=${cropW}:1080:${x}:0,scale=120:-2`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {encoding: 'buffer', maxBuffer: 1 << 24});
    assert.equal(r.status, 0, String(r.stderr));
    let n = 0;
    for (let i = 0; i + 3 <= r.stdout.length; i += 3) {
      const [R, G, B] = [r.stdout[i], r.stdout[i + 1], r.stdout[i + 2]];
      const cb = 128 - 0.168736 * R - 0.331264 * G + 0.5 * B;
      const cr = 128 + 0.5 * R - 0.418688 * G - 0.081312 * B;
      if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173) n++;
    }
    return n;
  };
  const framed = skinIn(f.x);
  const centred = skinIn(0.5);
  assert.ok(framed > 200, `the person is not in the framed crop (${framed} skin pixels)`);
  assert.ok(framed > centred * 3, `framing gained nothing over leaving it centred (${framed} against ${centred})`);
});

function project(w: number, h: number, srcW = 1920, srcH = 1080): Project {
  const p = emptyProject('r', 'reframe');
  Object.assign(p, {width: w, height: h, fps: 25});
  const a: Asset = {id: 'a', name: 'talk.mp4', path: path.join(dir, 'talk.mp4'), kind: 'video', duration: 3, width: srcW, height: srcH, fps: 25, hasAudio: false};
  p.assets.push(a);
  p.segments.push({id: 's1', assetId: 'a', in: 0, out: 3, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: 'none', duration: 0}});
  return p;
}

test('the quality check speaks up when a clip is cropped to a new shape and nobody has framed it', async () => {
  const reel = project(1080, 1920);
  const issues = (await runQa(reel, {audio: false})).issues.filter((i) => i.kind === 'unframed-crop');
  assert.equal(issues.length, 1, 'a 16:9 clip in a 9:16 frame on the default centre is the mistake that empties a reel');
  assert.match(issues[0].message, /cropped away/);
  assert.deepEqual(issues[0].fix, {type: 'auto_reframe', segmentId: 's1'}, 'the agent should be told exactly how to fix it');

  // once it is framed, the check goes quiet: it must not nag about a decision already taken
  const framed = project(1080, 1920);
  framed.segments[0].focusX = 0.8;
  assert.equal((await runQa(framed, {audio: false})).issues.filter((i) => i.kind === 'unframed-crop').length, 0);

  // and a clip that is already the shape of the frame is never cropped, so there is nothing to warn about
  const same = project(1920, 1080);
  assert.equal((await runQa(same, {audio: false})).issues.filter((i) => i.kind === 'unframed-crop').length, 0);
});

test('reframes() and unframed() answer the two questions the check is built on', () => {
  const reel = project(1080, 1920);
  assert.equal(reframes(reel, reel.assets[0]), true);
  assert.equal(unframed(reel.segments[0]), true);
  reel.segments[0].focusX = 0.62;
  assert.equal(unframed(reel.segments[0]), false);
  // 1920x1080 in a 1280x720 frame is the same shape: scaled, never cropped
  const same = project(1280, 720);
  assert.equal(reframes(same, same.assets[0]), false);
});

test.after(() => fs.rmSync(dir, {recursive: true, force: true}));
