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
import {analysisStats, clearAnalysisCache, reframes, reframeable, subjectFocus, subjectShots, unframed} from '../server/reframe';
import {ffmpegStill} from '../server/ffrender';
import {applyOp} from '../shared/ops';
import {runQa} from '../server/qa';
import {emptyProject, layoutSegments} from '../shared/timeline';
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

/**
 * A 16:9 clip where the person genuinely moves: left of frame for the first 5 s, right after. drawbox re-evaluates
 * its expression only once per frame at best, so the figure is composited with `overlay`, whose x is evaluated every
 * frame - which is what a moving speaker actually is.
 */
function movingClip(name = 'switch'): string {
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, `${name}.mp4`);
  if (fs.existsSync(file)) return file;
  const r = spawnSync(
    config.ffmpeg,
    [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0x204060:s=1920x1080:r=25:d=10',
      '-f', 'lavfi', '-i', 'color=c=0xd8a080:s=320x520:r=25:d=10',
      '-filter_complex', `[0:v][1:v]overlay=x='if(lt(t,5),180,1380)+14*sin(2*PI*t)':y='260+10*sin(3*PI*t)'`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '14', file,
    ],
    {encoding: 'utf8'},
  );
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}

/** [from, to) must be covered exactly, in order. */
function assertCovers(shots: {from: number; to: number}[], from: number, to: number) {
  assert.ok(shots.length > 0, 'at least one shot');
  assert.ok(Math.abs(shots[0].from - from) < 0.05, `first shot starts at ${from}, got ${shots[0].from}`);
  assert.ok(Math.abs(shots[shots.length - 1].to - to) < 0.05, `last shot ends at ${to}, got ${shots[shots.length - 1].to}`);
  for (let i = 1; i < shots.length; i++) assert.ok(Math.abs(shots[i].from - shots[i - 1].to) < 0.05, `shots ${i - 1}/${i} touch`);
}

test('one source referenced by several segments is decoded once, and repeated runs reuse the analysis', {skip, timeout: 300_000}, async () => {
  clearAnalysisCache();
  const file = movingClip();
  const a = await subjectShots(file, 0, 10, {width: 1080, height: 1920}, 0.6);
  const first = analysisStats();
  // a second segment of the same source, and a repeated reframe, must not decode again
  const b = await subjectShots(file, 0, 5, {width: 1080, height: 1920}, 0.6);
  const c = await subjectShots(file, 5, 10, {width: 1080, height: 1920}, 0.6);
  const d = await subjectShots(file, 0, 10, {width: 1080, height: 1920}, 0.6);
  assert.deepEqual(analysisStats(), first, 'no extra decode for other ranges of the same file, or for a repeat');
  assert.deepEqual(a, d, 'the repeated run gives the same answer');
  // the same frames are reused across ranges too
  assert.ok(b.length && c.length);
});

test('a changed source or a changed target frame invalidates the analysis', {skip, timeout: 300_000}, async () => {
  clearAnalysisCache();
  const file = movingClip('invalidate');
  await subjectShots(file, 0, 10, {width: 1080, height: 1920}, 0.6);
  const afterFirst = analysisStats();
  // a different target shape is a different crop, so it must be analysed again
  await subjectShots(file, 0, 10, {width: 1080, height: 1080}, 0.6);
  assert.ok(analysisStats().decodes > afterFirst.decodes, 'changing the target frame shape re-analyses');
  // touching the file (its size or mtime changes) invalidates it too
  const before = analysisStats().decodes;
  const now = new Date(Date.now() + 1000);
  fs.utimesSync(file, now, now);
  clearAnalysisCache(); // start from a known cache so the assertion is about invalidation, not the bounded store
  await subjectShots(file, 0, 10, {width: 1080, height: 1920}, 0.6);
  const warmed = analysisStats().decodes;
  fs.utimesSync(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  await subjectShots(file, 0, 10, {width: 1080, height: 1920}, 0.6);
  assert.ok(analysisStats().decodes > warmed, 'a touched file is analysed again (the old entry is gone)');
  void before;
});

test('analysis is deterministic: the same footage and target give the same framing', {skip, timeout: 300_000}, async () => {
  clearAnalysisCache();
  const file = movingClip();
  const one = await subjectShots(file, 0, 10, {width: 1080, height: 1920}, 0.6);
  clearAnalysisCache();
  const two = await subjectShots(file, 0, 10, {width: 1080, height: 1920}, 0.6);
  assert.deepEqual(one, two);
});

test('where the speaker changes, the clip is cut into one shot per speaker, in order', {skip, timeout: 300_000}, async () => {
  clearAnalysisCache();
  const shots = await subjectShots(movingClip(), 0, 10, {width: 1080, height: 1920}, 0.6);
  assert.ok(shots.length >= 2, `a speaker who moves should make at least two shots, got ${shots.length}`);
  assertCovers(shots, 0, 10);
  // the first shot follows the left speaker, the last the right one
  const first = shots[0];
  const last = shots[shots.length - 1];
  assert.ok(first.x < 0.3, `left speaker held by a left crop, got ${first.x}`);
  assert.ok(last.x > 0.7, `right speaker held by a right crop, got ${last.x}`);
});

test('a person who stays put is one shot, not many', {skip, timeout: 300_000}, async () => {
  clearAnalysisCache();
  const shots = await subjectShots(clip('still', 0.5), 0, 3, {width: 1080, height: 1920});
  assert.equal(shots.length, 1);
  assertCovers(shots, 0, 3);
});

test('a hand-framed clip is never overwritten; an auto-framed or untouched one may be', () => {
  const p = project(1080, 1920);
  const s = p.segments[0];
  assert.equal(reframeable(s), true, 'fresh clip: centre, no owner');
  // an agent setting focus through the edit path claims it for a person
  applyOp(p, {type: 'update_segment', id: s.id, patch: {focusX: 0.8, focusY: 0.5}}, () => 'x');
  assert.equal(s.framing, 'manual');
  assert.equal(reframeable(s), false, 'a hand-framed clip is left alone, even if it moves back to the centre');
  s.focusX = 0.5;
  assert.equal(reframeable(s), false, 'a hand-framed clip stays hand-framed even when its focus happens to be the centre');
  // auto_reframe marks its own work 'auto', so a later auto_reframe may redo it (for example after a frame change)
  applyOp(p, {type: 'update_segment', id: s.id, patch: {focusX: 0.3, focusY: 0.5, framing: 'auto'}}, () => 'x');
  assert.equal(s.framing, 'auto');
  assert.equal(reframeable(s), true);
});

test('a clip split at a cut keeps each piece framed on its own moment', () => {
  const p = project(1080, 1920);
  const s = p.segments[0];
  // two halves of the same source, each framed on a different speaker
  p.segments.push({...s, id: 's2', in: 5, out: 10, focusX: 0.9, focusY: 0.5, framing: 'auto'});
  p.segments[0] = {...s, in: 0, out: 5, focusX: 0.1, focusY: 0.5, framing: 'auto'};
  applyOp(p, {type: 'split_at', time: 2.5}, () => 'new');
  const pieces = layoutSegments(p);
  // the left piece keeps its left framing, the new right piece keeps it too (it is the same shot)
  assert.ok(pieces[0].focusX < 0.3);
  assert.ok(pieces[1].focusX < 0.3);
  assert.ok(pieces[pieces.length - 1].focusX > 0.7, 'the second clip still points at the right speaker after the cut');
  // reordering the pieces does not change their framing: focus lives on the segment, not on the position
  applyOp(p, {type: 'move_segment', id: pieces[pieces.length - 1].id, index: 0}, () => 'new');
  assert.ok(p.segments[0].focusX > 0.7, 'the moved clip arrived with its own framing');
});

/**
 * The x of the skin-coloured figure in a rendered frame, as a fraction of the frame width (0 left .. 1 right).
 * The export and the previews both keep what `focusX` says; here the picture itself is measured, so a crop that
 * drifts shows up even when the number in the timeline is right.
 */
async function skinCentroid(jpg: Buffer): Promise<{x: number; n: number}> {
  const raw = spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'image2pipe', '-i', 'pipe:0', '-vf', 'scale=200:-2,format=rgb24', '-f', 'rawvideo', '-'], {input: jpg, encoding: 'buffer', maxBuffer: 1 << 24});
  assert.equal(raw.status, 0, String(raw.stderr));
  const w = 200;
  const h = raw.stdout.length / w / 3;
  let xs = 0;
  let n = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const R = raw.stdout[i];
      const G = raw.stdout[i + 1];
      const B = raw.stdout[i + 2];
      const Y = 0.299 * R + 0.587 * G + 0.114 * B;
      const cb = 128 - 0.168736 * R - 0.331264 * G + 0.5 * B;
      const cr = 128 + 0.5 * R - 0.418688 * G - 0.081312 * B;
      if (Y > 60 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173) {
        xs += x / w;
        n++;
      }
    }
  return {x: n ? xs / n : 0.5, n};
}

test('export and preview agree: a framed clip renders the figure where focusX says, under speed and a transition', {skip, timeout: 300_000}, async () => {
  const file = movingClip();
  const p = emptyProject('t', 'parity');
  Object.assign(p, {width: 1080, height: 1920, fps: 25});
  const asset: Asset = {id: 'a', name: 'switch', path: file, kind: 'video', duration: 10, width: 1920, height: 1080, fps: 25, hasAudio: false};
  p.assets.push(asset);
  // the left speaker, slowed down; then the right speaker after the cut, with a dip into it
  p.segments.push({id: 's1', assetId: 'a', in: 0, out: 5, volume: 1, focusX: 0.1, focusY: 0.5, transition: {type: 'none', duration: 0}, speed: 2, framing: 'auto'});
  p.segments.push({id: 's2', assetId: 'a', in: 5, out: 10, volume: 1, focusX: 0.9, focusY: 0.5, transition: {type: 'dip', duration: 0.4}, framing: 'auto'});
  const lay = layoutSegments(p);
  // segment 1 (2× speed) covers timeline 0..2.5 s; segment 2 covers 2.5..5 s
  const still = (t: number) => ffmpegStill(p, t, 1, {dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}});
  const at3 = await skinCentroid(await still(1.0));
  assert.ok(at3.n > 500, 'the left figure is visible at timeline 1 s');
  assert.ok(at3.x < 0.45, `left framing must keep the figure to the left, got ${at3.x.toFixed(2)}`);
  const at4 = await skinCentroid(await still(3.5));
  assert.ok(at4.n > 500, 'the right figure is visible at timeline 3.5 s');
  assert.ok(at4.x > 0.55, `right framing must keep the figure to the right, got ${at4.x.toFixed(2)}`);
  // a clip cropped in stills but not in the number: the same segment keeps its focus across the speed change
  const early = await skinCentroid(await still(0.4));
  const late = await skinCentroid(await still(2.2));
  assert.ok(early.x < 0.45 && late.x < 0.45, `the first segment's framing holds across its span (${early.x.toFixed(2)}, ${late.x.toFixed(2)})`);
  assert.ok(Math.abs(early.x - at3.x) < 0.2, 'the same segment frames the same whether slowed or not');
});

test.after(() => fs.rmSync(dir, {recursive: true, force: true}));
