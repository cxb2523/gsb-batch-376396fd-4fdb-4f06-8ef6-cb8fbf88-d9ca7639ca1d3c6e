// The ffmpeg renderer on real (generated) media: a multi-clip edit with a reorder, a speed change, a speed ramp,
// a zoom, effects, a picture and music must render to a file of the right length, and single frames must render.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config, ROOT} from '../server/config.mjs';
import {buildGraph, ffmpegRender, ffmpegStill, mainPieces} from '../server/ffrender';
import {emptyProject, mainDuration, projectDuration} from '../shared/timeline';
import type {Asset, Project} from '../shared/types';
import {hasFfmpeg} from './lib/server';

const dir = path.join(ROOT, '.cache', `test-ffrender-${process.pid}`);
const ff = (args: string[]) => {
  const r = spawnSync(config.ffmpeg, ['-v', 'error', '-y', ...args], {encoding: 'utf8'});
  if (r.status !== 0) throw new Error(r.stderr);
};
const probe = (f: string) => JSON.parse(spawnSync(config.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f], {encoding: 'utf8'}).stdout);

function project(): Project {
  fs.mkdirSync(dir, {recursive: true});
  const a = path.join(dir, 'a.mp4');
  const b = path.join(dir, 'b.mp4');
  const pic = path.join(dir, 'pic.png');
  const mus = path.join(dir, 'm.wav');
  if (!fs.existsSync(a)) ff(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=6', '-f', 'lavfi', '-i', 'sine=f=440:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', a]);
  if (!fs.existsSync(b)) ff(['-f', 'lavfi', '-i', 'smptebars=s=800x600:r=30:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', b]); // no audio track
  if (!fs.existsSync(pic)) ff(['-f', 'lavfi', '-i', 'testsrc=s=200x150:r=1', '-frames:v', '1', pic]);
  if (!fs.existsSync(mus)) ff(['-f', 'lavfi', '-i', 'sine=f=220:d=10', mus]);
  const p = emptyProject('t', 'render test');
  Object.assign(p, {width: 640, height: 360, fps: 25});
  const asset = (id: string, file: string, kind: Asset['kind'], duration: number, w: number, h: number, hasAudio: boolean): Asset => ({id, name: path.basename(file), path: file, kind, duration, width: w, height: h, fps: 25, hasAudio});
  p.assets.push(asset('a', a, 'video', 6, 640, 360, true), asset('b', b, 'video', 4, 800, 600, false), asset('p', pic, 'image', 0, 200, 150, false), asset('m', mus, 'audio', 10, 0, 0, true));
  const seg = (id: string, assetId: string, i: number, o: number, extra = {}) => ({id, assetId, in: i, out: o, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: 'none' as const, duration: 0}, ...extra});
  p.segments.push(
    seg('s1', 'b', 0, 2, {effects: [{id: 'e1', type: 'bw', amount: 1}]}), // B first, then A out of order
    seg('s2', 'a', 3, 5, {speed: 2, transition: {type: 'dip', duration: 0.3}}),
    seg('s3', 'a', 0, 2, {ramp: [{src: 0, speed: 1}, {src: 2, speed: 3}], effects: [{id: 'e2', type: 'mirror', amount: 1}]}),
    seg('s4', 'p', 0, 1),
  );
  p.zooms.push({id: 'z', assetId: 'a', srcStart: 3, srcEnd: 5, x: 0.3, y: 0.3, scale: 1.5, ease: 0.2});
  p.overlays.push({id: 'o', type: 'image', assetId: 'p', start: 0.5, end: 2, x: 0.8, y: 0.2, w: 0.2});
  p.overlays.push({id: 'k', type: 'kinetic', start: 0, end: 1, text: 'drawn by the built-in renderer'});
  p.overlays.push({id: 'l', type: 'lottie', start: 0, end: 1});
  p.audio.push({id: 'm1', assetId: 'm', start: 0, in: 0, out: 6, volume: 0.3, fadeIn: 0.5, fadeOut: 0.5, duck: true, lane: 'music'});
  return p;
}

test('main track pieces: reorder, speed and ramp steps cover the timeline exactly', () => {
  const p = project();
  const pcs = mainPieces(p, 0, projectDuration(p));
  const len = pcs.reduce((x, pc) => x + (pc.b - pc.a), 0);
  assert.ok(Math.abs(len - mainDuration(p)) < 1e-6, `${len} vs ${mainDuration(p)}`);
  assert.ok(projectDuration(p) > mainDuration(p), 'music runs past the picture: the render pads with black');
  assert.ok(pcs.some((pc) => pc.speed === 2));
  assert.ok(pcs.filter((pc) => pc.ramp).length > 3, 'ramp split into steps');
  const g = buildGraph(p, 0, projectDuration(p), {lutDir: dir, gfx: [], canvas: {intervals: [{a: 0, b: 1}]}}, {caps: {remotion: false}});
  assert.match(g.graph, /concat=n=\d+:v=1:a=1/);
  assert.match(g.graph, /zoompan=/);
  assert.match(g.graph, /hflip=enable=/);
  assert.match(g.graph, /sidechaincompress/);
  assert.match(g.graph, /\[\d+:v\]overlay=x=0:y=0:eof_action=pass:format=auto:enable=/, 'the canvas layer is blended');
  assert.ok(g.inputs.includes('pipe:0') && g.inputs.includes('rawvideo'), 'the canvas layer comes in on stdin');
});

test('ffmpeg render: full export has the right length and streams; only the Lottie animation is reported as left out', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 180_000}, async () => {
  const p = project();
  const out = path.join(dir, 'out.mp4');
  const r = await ffmpegRender(p, {output: out, dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}});
  const pr = probe(out);
  assert.ok(Math.abs(Number(pr.format.duration) - projectDuration(p)) < 0.2, `${pr.format.duration} vs ${projectDuration(p)}`);
  const v = pr.streams.find((s: {codec_type: string}) => s.codec_type === 'video');
  assert.deepEqual([v.codec_name, v.width, v.height], ['h264', 640, 360]);
  assert.ok(pr.streams.some((s: {codec_type: string}) => s.codec_type === 'audio'));
  assert.ok(r.omitted.some((x) => x.includes('Lottie')));
  assert.ok(!r.omitted.some((x) => x.includes('kinetic')));
});

test('ffmpeg render: a window and a single frame', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120_000}, async () => {
  const p = project();
  const out = path.join(dir, 'part.mp4');
  await ffmpegRender(p, {output: out, start: 1.5, end: 3.5, dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}});
  assert.ok(Math.abs(Number(probe(out).format.duration) - 2) < 0.15);
  for (const t of [0, 2.2, projectDuration(p) - 0.05]) {
    const jpg = await ffmpegStill(p, t, 0.5, {dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}});
    assert.ok(jpg.length > 500 && jpg[0] === 0xff && jpg[1] === 0xd8, `JPEG at ${t}`);
  }
});

test.after(() => fs.rmSync(dir, {recursive: true, force: true}));
