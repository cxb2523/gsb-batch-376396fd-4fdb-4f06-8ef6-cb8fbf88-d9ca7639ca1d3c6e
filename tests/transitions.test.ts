// Slide, wipe, zoom and whip used to be exported as a dip from black while the editor showed them moving. They are
// drawn by ffmpeg's own xfade now, from a black source as long as the transition, so the clip keeps its length.
// The length is the part worth guarding: get it wrong and every caption, zoom and graphic after the cut slides out
// of place.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config, ROOT} from '../server/config.mjs';
import {ffmpegRender, ffmpegStill, planFfmpeg} from '../server/ffrender';
import {emptyProject, projectDuration} from '../shared/timeline';
import type {Asset, Project, TransitionType} from '../shared/types';
import {hasFfmpeg} from './lib/server';

const dir = path.join(ROOT, '.cache', `test-transitions-${process.pid}`);
const MOVING: TransitionType[] = ['slide', 'wipe', 'zoom', 'whip'];

function sources() {
  fs.mkdirSync(dir, {recursive: true});
  const run = (args: string[]) => {
    const r = spawnSync(config.ffmpeg, ['-v', 'error', '-y', ...args], {encoding: 'utf8'});
    if (r.status !== 0) throw new Error(r.stderr);
  };
  const a = path.join(dir, 'a.mp4');
  const b = path.join(dir, 'b.mp4');
  // two clips that are each a flat, different colour, so a half-drawn transition is obvious in one pixel
  if (!fs.existsSync(a)) run(['-f', 'lavfi', '-i', 'color=c=white:s=320x180:r=25:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', a]);
  if (!fs.existsSync(b)) run(['-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=25:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', b]);
  return {a, b};
}

/** Two clips, 1.5 s each, the second coming in with `type`. */
function project(type: TransitionType): Project {
  const {a, b} = sources();
  const p = emptyProject('tr', 'transition test');
  Object.assign(p, {width: 320, height: 180, fps: 25});
  const asset = (id: string, file: string): Asset => ({id, name: path.basename(file), path: file, kind: 'video', duration: 3, width: 320, height: 180, fps: 25, hasAudio: false});
  p.assets.push(asset('a', a), asset('b', b));
  const seg = (id: string, assetId: string, tr: TransitionType) =>
    ({id, assetId, in: 0, out: 1.5, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: tr, duration: 0.5}}) as Project['segments'][number];
  p.segments.push(seg('s1', 'a', 'none'), seg('s2', 'b', type));
  return p;
}

test('the moving transitions are no longer reported as a fade from black', () => {
  for (const type of MOVING) {
    const plan = planFfmpeg(project(type), {remotion: false});
    assert.ok(!plan.approximated.some((x) => x.includes(type)), `${type} is still approximated: ${plan.approximated.join('; ')}`);
  }
});

test('a transition does not change the length of the video', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 300_000}, async () => {
  for (const type of [...MOVING, 'none' as const]) {
    const p = project(type);
    const output = path.join(dir, `out-${type}.mp4`);
    await ffmpegRender(p, {output, dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}});
    const probe = JSON.parse(spawnSync(config.ffprobe, ['-v', 'error', '-show_format', '-of', 'json', output], {encoding: 'utf8'}).stdout);
    const got = Number(probe.format.duration);
    const want = projectDuration(p);
    assert.ok(Math.abs(got - want) < 0.1, `${type}: the file is ${got.toFixed(2)}s but the timeline is ${want.toFixed(2)}s`);
  }
});

test('a frame in the middle of the transition really is mid-transition', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 300_000}, async () => {
  const opts = {dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}};
  // The second clip starts at 1.5 s with a 0.5 s transition. At 1.75 s it is half-way: the frame must look like
  // neither the finished second clip (2.4 s) nor plain black.
  for (const type of MOVING) {
    const p = project(type);
    const [mid, done] = await Promise.all([ffmpegStill(p, 1.75, 1, opts), ffmpegStill(p, 2.4, 1, opts)]);
    assert.ok(mid.length > 0 && done.length > 0, `${type}: nothing rendered`);
    assert.ok(!mid.equals(done), `${type}: the middle of the transition looks exactly like the finished clip - the transition is not being drawn`);
  }
});

test.after(() => fs.rmSync(dir, {recursive: true, force: true}));
