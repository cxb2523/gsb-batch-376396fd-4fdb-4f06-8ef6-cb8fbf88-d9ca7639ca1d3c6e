// A video picture-in-picture is two things on screen: a frame the canvas draws and the moving picture ffmpeg
// composites underneath it. They used to disagree - the canvas was told to draw a plain fade and no rotation,
// because ffmpeg could not follow a pop, a slide or a rotation. Both sides animate now, from the same spring.
// What these tests guard is that they move together; a frame sitting still around a sliding picture is worse than
// no animation at all.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config, ROOT} from '../server/config.mjs';
import {buildGraph, ffmpegStill, planFfmpeg} from '../server/ffrender';
import {emptyProject} from '../shared/timeline';
import type {Asset, Overlay, Project} from '../shared/types';
import {hasFfmpeg} from './lib/server';

const dir = path.join(ROOT, '.cache', `test-pip-${process.pid}`);

function project(extra: Partial<Overlay>): Project {
  fs.mkdirSync(dir, {recursive: true});
  const run = (args: string[]) => {
    const r = spawnSync(config.ffmpeg, ['-v', 'error', '-y', ...args], {encoding: 'utf8'});
    if (r.status !== 0) throw new Error(r.stderr);
  };
  const bg = path.join(dir, 'bg.mp4');
  const pip = path.join(dir, 'pip.mp4');
  // both are flat colours that never change, so every difference between two frames is the animation
  if (!fs.existsSync(bg)) run(['-f', 'lavfi', '-i', 'color=c=0x101010:s=640x360:r=25:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', bg]);
  if (!fs.existsSync(pip)) run(['-f', 'lavfi', '-i', 'color=c=0xa3e635:s=320x180:r=25:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', pip]);

  const p = emptyProject('pip', 'pip motion test');
  Object.assign(p, {width: 640, height: 360, fps: 25});
  const asset = (id: string, file: string, w: number, h: number): Asset => ({id, name: path.basename(file), path: file, kind: 'video', duration: 4, width: w, height: h, fps: 25, hasAudio: false});
  p.assets.push(asset('bg', bg, 640, 360), asset('pip', pip, 320, 180));
  p.segments.push({id: 's1', assetId: 'bg', in: 0, out: 3, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: 'none', duration: 0}});
  p.overlays.push({id: 'o', type: 'image', assetId: 'pip', start: 0.5, end: 2.5, x: 0.5, y: 0.5, w: 0.4, ...extra} as Overlay);
  return p;
}

test('a moving picture-in-picture is no longer reported as flattened to a fade', () => {
  for (const extra of [{animation: 'pop' as const}, {animation: 'slide' as const}, {rotation: 12}]) {
    const plan = planFfmpeg(project(extra), {remotion: false});
    assert.ok(!plan.approximated.some((x) => /picture-in-picture/.test(x)), `still approximated: ${plan.approximated.join('; ')}`);
  }
});

test('pop, slide and rotation really reach the exported picture', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 300_000}, async () => {
  const opts = {dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}};
  // 0.56 s is early in the overlay, while the spring is still moving; 2.0 s is long after it has settled.
  for (const extra of [{animation: 'pop' as const}, {animation: 'slide' as const}]) {
    const p = project(extra);
    const [early, settled] = await Promise.all([ffmpegStill(p, 0.56, 1, opts), ffmpegStill(p, 2.0, 1, opts)]);
    assert.ok(!early.equals(settled), `${extra.animation}: the picture is in its final place from the first frame - the animation is not being drawn`);
  }
  // a rotated picture must differ from an unrotated one at the same moment
  const [straight, turned] = await Promise.all([ffmpegStill(project({}), 2.0, 1, opts), ffmpegStill(project({rotation: 12}), 2.0, 1, opts)]);
  assert.ok(!straight.equals(turned), 'rotation is not being applied');
});

/** The bounding box of everything that is not the near-black background, from a rendered JPEG. */
function litBox(jpg: Buffer, W: number, H: number) {
  fs.writeFileSync(path.join(dir, 'probe.jpg'), jpg);
  const r = spawnSync(config.ffmpeg, ['-v', 'error', '-i', path.join(dir, 'probe.jpg'), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {encoding: 'buffer', maxBuffer: 1 << 26});
  assert.equal(r.status, 0, String(r.stderr));
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      if (r.stdout[i] + r.stdout[i + 1] + r.stdout[i + 2] > 150) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return {w: x1 - x0 + 1, h: y1 - y0 + 1, x0, y0};
}

test('the frame and the picture inside it shrink together: ffmpeg really scales the video, not just the canvas', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 300_000}, async () => {
  // A pop starts at 0.6 of the final size. If only the canvas followed the spring, the full-size video would still
  // be there underneath and the lit area would stay the same size. Measuring the lit box catches that; comparing
  // whole pictures would not, because a settled spring is 0.99999, not 1, and every frame differs by a hair.
  const opts = {dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}};
  const p = project({animation: 'pop', border: 6, borderColor: '#ffffff'} as Partial<Overlay>);
  const [early, settled] = await Promise.all([ffmpegStill(p, 0.52, 1, opts), ffmpegStill(p, 2.0, 1, opts)]);
  const a = litBox(early, 640, 360);
  const b = litBox(settled, 640, 360);
  assert.ok(b.w > 40 && b.h > 20, `the settled picture-in-picture is not on screen at all (${b.w}x${b.h})`);
  assert.ok(a.w < b.w * 0.9 && a.h < b.h * 0.9, `early ${a.w}x${a.h} is not clearly smaller than settled ${b.w}x${b.h}: the video is not following the spring`);
  // and it grows from the middle, as the canvas does: the two boxes share a centre
  const ca = a.x0 + a.w / 2;
  const cb = b.x0 + b.w / 2;
  assert.ok(Math.abs(ca - cb) < 6, `the picture grows from ${ca.toFixed(0)} but settles at ${cb.toFixed(0)}: it is not scaling about its centre`);
});

test('the fade is applied before the pop scales the picture, never after it', () => {
  // A popping picture changes size every frame. Since ffmpeg 9.1 the `fade` filter refuses a frame whose size
  // changed under it ("Frame size or format changed without filter graph reinitialization") and the WHOLE export
  // dies, not just the overlay - which is what happened on CI while every older ffmpeg went on working. The order
  // is therefore part of the contract, and this reads it out of the graph rather than waiting for a newer ffmpeg
  // to tell us again.
  const p = project({animation: 'pop'} as Partial<Overlay>);
  const {graph} = buildGraph(p, 0, 3, {gfx: [], lutDir: dir}, {caps: {remotion: false}});
  const line = graph.split(';\n').find((l) => l.includes('eval=frame') && l.includes('fade='));
  assert.ok(line, 'no popping picture-in-picture in the graph at all');
  assert.ok(line.indexOf('fade=') < line.indexOf('eval=frame'), `the fade is after the size-changing scale, which ffmpeg 9.1 refuses:\n${line}`);
});

test.after(() => fs.rmSync(dir, {recursive: true, force: true}));
