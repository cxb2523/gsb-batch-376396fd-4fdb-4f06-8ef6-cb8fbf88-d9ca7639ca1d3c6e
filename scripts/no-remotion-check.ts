// End-to-end check of a Studio server that runs WITHOUT the optional Remotion renderer (and without Whisper):
// import, a multi-clip edit that uses most features and every kind of built-in graphic, rendered frames, contact
// sheet, scope, thumbnail, a full and a ranged ffmpeg export (checked with ffprobe), and the one-line "unavailable"
// answers for Remotion and Whisper.
//   npx tsx scripts/no-remotion-check.ts [outputDir]      (talks to STUDIO_URL / PORT; media is generated with ffmpeg)
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {B, CACHE, get, outDir, post} from './lib/client';
import {config} from '../server/config.mjs';

const out = outDir(process.argv[2] ?? path.join(CACHE, 'no-remotion-check'));
const media = path.join(CACHE, 'samples');
fs.mkdirSync(media, {recursive: true});
const ff = (args: string[]) => {
  const r = spawnSync(config.ffmpeg, ['-v', 'error', '-y', ...args], {encoding: 'utf8'});
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
};
const make = (name: string, args: string[]) => {
  const f = path.join(media, name);
  if (!fs.existsSync(f)) ff([...args, f]);
  return f;
};
// all generated here - no third-party footage
const clipA = make('check-a.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25:d=12', '-f', 'lavfi', '-i', 'sine=f=440:d=12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']);
const clipB = make('check-b.mp4', ['-f', 'lavfi', '-i', 'smptebars=s=1920x1080:r=30:d=8', '-f', 'lavfi', '-i', 'sine=f=660:d=8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']);
const still = make('check-pic.png', ['-f', 'lavfi', '-i', 'testsrc=s=640x480:r=1', '-frames:v', '1']);
const music = make('check-music.mp3', ['-f', 'lavfi', '-i', 'sine=f=220:d=30', '-c:a', 'libmp3lame']);
const srt = '1\n00:00:01,000 --> 00:00:03,000\nHello from an SRT file\n\n2\n00:00:04,000 --> 00:00:06,500\nবাংলা যুক্তাক্ষর ক্যাপশন\n';
const pipVideo = make('check-pip.mp4', ['-f', 'lavfi', '-i', 'mandelbrot=s=640x360:r=25', '-t', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']);

let failed = 0;
const ok = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
  if (!cond) failed++;
};
const probe = (file: string) => JSON.parse(spawnSync(config.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], {encoding: 'utf8'}).stdout || '{}');
const isJpeg = (b: Buffer) => b.length > 1000 && b[0] === 0xff && b[1] === 0xd8;
async function getBin(p: string) {
  const r = await fetch(B + p);
  return {status: r.status, type: r.headers.get('content-type') ?? '', buf: Buffer.from(await r.arrayBuffer())};
}
async function waitJob(id: string) {
  for (let i = 0; i < 600; i++) {
    const j = await get(`/api/jobs/${id}`);
    if (j.status !== 'running') return j;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('export timed out');
}

const caps = await get('/api/capabilities');
ok('server reports Remotion as unavailable, with a reason and how to enable it', caps.remotion.available === false && !!caps.remotion.reason && /remotion:install/.test(caps.remotion.enable), caps.remotion.reason);
ok('feature table served', Array.isArray(caps.features) && caps.features.length >= 8);

const p = await post('/api/projects', {name: 'no-remotion check'});
const project = p.id;
const [a] = await post('/api/import', {project, paths: [clipA], addToTimeline: true, agent: 'check'});
const [b] = await post('/api/import', {project, paths: [clipB], addToTimeline: true, agent: 'check'});
const [pic] = await post('/api/import', {project, paths: [still], agent: 'check'});
const [mus] = await post('/api/import', {project, paths: [music], agent: 'check'});
const [pv] = await post('/api/import', {project, paths: [pipVideo], agent: 'check'});
let tl = await get(`/api/timeline?project=${project}`);
ok('two clips on the main track', tl.segments.length === 2, `${tl.format}, ${tl.duration}s`);

const op = (ops: unknown[]) => post('/api/op', {project, ops, agent: 'check', instant: true});
await op([{type: 'ripple_delete', start: 2, end: 4, reason: 'test cut'}]); // A: 0-2 + 4-12
await op([{type: 'split_at', time: 5}]);
tl = await get(`/api/timeline?project=${project}`);
await op([{type: 'move_segment', id: tl.segments[tl.segments.length - 1].id, index: 0}]); // B first: reordered
tl = await get(`/api/timeline?project=${project}`);
const segA = tl.segments.find((s: {assetId: string}) => s.assetId === a.id);
await op([
  {type: 'set_speed', segmentId: tl.segments[1].id, speed: 2},
  {type: 'set_ramp', segmentId: tl.segments[2].id, preset: 'ramp-up'},
  {type: 'add_zoom', start: 0.5, end: 3, x: 0.3, y: 0.4, scale: 1.5},
  {type: 'set_color', patch: {exposure: 0.2, saturation: 1.2, temperature: 0.2, vignette: 0.3}},
  {type: 'set_color', segmentId: segA.id, patch: {contrast: 1.2}},
  {type: 'add_effect', segmentId: tl.segments[0].id, effect: 'bw', amount: 0.6},
  {type: 'add_effect', segmentId: tl.segments[1].id, effect: 'mirror', amount: 1},
  {type: 'add_effect', segmentId: tl.segments[2].id, effect: 'glow', amount: 0.5},
  {type: 'update_segment', id: tl.segments[1].id, patch: {transition: {type: 'dip', duration: 0.5}}},
  {type: 'update_segment', id: tl.segments[2].id, patch: {transition: {type: 'slide', duration: 0.5}}},
  {type: 'add_overlay', overlay: {type: 'title', start: 0, end: 1.5, text: 'Title card', subtitle: 'subtitle'}},
  {type: 'add_overlay', overlay: {type: 'lowerThird', start: 2, end: 5, text: 'Name', subtitle: 'Role'}},
  {type: 'add_overlay', overlay: {type: 'text', start: 3, end: 6, text: 'Plain text', x: 0.5, y: 0.2}},
  {type: 'add_overlay', overlay: {type: 'kinetic', start: 1, end: 3, text: 'built-in *kinetic* text'}},
  {type: 'add_overlay', overlay: {type: 'image', assetId: pic.id, start: 1, end: 4, x: 0.75, y: 0.3, w: 0.25, radius: 24, border: 6, borderColor: '#ffd400', rotation: 3, animation: 'pop'}},
  {type: 'add_overlay', overlay: {type: 'image', assetId: pv.id, start: 4, end: 8, x: 0.78, y: 0.7, w: 0.3, radius: 30, border: 4}},
  {type: 'add_overlay', overlay: {type: 'shape', shape: 'circle', start: 2, end: 4, x: 0.3, y: 0.5, w: 0.2, h: 0.2}},
  {type: 'add_overlay', overlay: {type: 'shape', shape: 'arrow', start: 2, end: 4, x: 0.45, y: 0.6, w: 0.15, h: 0.15}},
  {type: 'add_overlay', overlay: {type: 'counter', start: 4, end: 6.5, from: 0, to: 2026, suffix: ' সাল', x: 0.3, y: 0.45}},
  {type: 'add_overlay', overlay: {type: 'subscribe', start: 5, end: 7.5, text: 'Subscribe', subtitle: 'Subscribed'}},
  {type: 'add_overlay', overlay: {type: 'stat', start: 6.5, end: 8.5, from: 0, to: 98, suffix: '%', text: 'pass rate', x: 0.3, y: 0.4, size: 70}},
  {type: 'add_overlay', overlay: {type: 'comment', start: 7.5, end: 10, text: 'এই ভিডিওটা দারুণ!', subtitle: '@viewer', x: 0.65, y: 0.35, size: 70}},
  {type: 'add_overlay', overlay: {type: 'icons', start: 8.5, end: 11, x: 0.35, y: 0.6, size: 60, items: [{label: 'learn', icon: 'book', at: 0}, {label: 'build', icon: 'tools', at: 0.5}]}},
  {type: 'add_overlay', overlay: {type: 'broll', assetId: a.id, start: 6, end: 7.5, in: 1, muted: true}},
  {type: 'add_overlay', overlay: {type: 'progress', start: 0, end: 8, size: 10}},
  {type: 'add_audio', clip: {assetId: mus.id, start: 0, in: 0, out: 9, volume: 0.3, fadeIn: 1, fadeOut: 2, duck: true, lane: 'music'}},
  {type: 'set_lut', lut: {id: 'teal-orange', intensity: 0.6}},
  {type: 'set_brand', patch: {logoAssetId: pic.id, logoCorner: 'tr'}},
]);
const srtRes = await post('/api/captions/srt', {project, srt, assetId: b.id, agent: 'check'});
ok('SRT import works without a transcription engine', srtRes.captions === 2);
await op([{type: 'set_caption_style', patch: {preset: 'karaoke', enabled: true}}]);
tl = await get(`/api/timeline?project=${project}`);
ok('edit applied (4 segments, reordered, speed, ramp)', tl.segments.length === 4 && tl.segments[0].assetId === b.id && tl.segments[1].speed === 2, `${tl.duration}s`);

for (const t of [0.7, 2.5, 5, tl.duration - 0.2]) {
  const r = await getBin(`/api/frame?project=${project}&time=${t}&scale=0.5`);
  ok(`rendered frame @ ${t.toFixed(2)}s (ffmpeg)`, r.status === 200 && isJpeg(r.buf), `${r.status} ${r.buf.length} bytes`);
  if (r.status === 200) fs.writeFileSync(path.join(out, `frame-${t.toFixed(2)}.jpg`), r.buf);
}
const sheet = await getBin(`/api/sheet?project=${project}&count=6`);
ok('contact sheet', sheet.status === 200 && isJpeg(sheet.buf));
const scope = await getBin(`/api/scope?project=${project}&time=2&kind=waveform`);
ok('scope of the rendered frame', scope.status === 200 && scope.buf.length > 500, scope.type);
const thumb = await post('/api/thumbnail', {project, time: 2, title: 'Thumb', agent: 'check'});
ok('thumbnail', fs.existsSync(thumb.file), thumb.note ?? 'title drawn');

const plan = await get(`/api/export/engine?project=${project}`);
ok('export plan: nothing is left out, graphics by the built-in renderer, captions burned in', plan.auto === 'ffmpeg' && plan.ffmpeg.omitted.length === 0 && plan.ffmpeg.graphics === 'builtin' && plan.ffmpeg.captions === 'burned in', JSON.stringify(plan.ffmpeg));

const rem = await fetch(`${B}/api/export`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({project, engine: 'remotion'})});
const remBody = await rem.json();
ok('engine "remotion" refused with one plain line', rem.status === 409 && !remBody.error.includes('\n') && /remotion:install/.test(remBody.error), remBody.error);
const tr = await fetch(`${B}/api/transcribe`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({project})});
const trBody = await tr.json();
ok('transcribe without Whisper refused with one plain line pointing at SRT import', tr.status === 409 && /SRT/.test(trBody.error) && !trBody.error.includes('\n'), trBody.error);

const full = path.join(out, 'full.mp4');
const job = await post('/api/export', {project, engine: 'auto', output: full, agent: 'check'});
const done = await waitJob(job.id);
ok('full export finished', done.status === 'done', done.error ?? done.stage);
if (done.status === 'done') {
  const pr = probe(full);
  const v = pr.streams?.find((s: {codec_type: string}) => s.codec_type === 'video');
  const au = pr.streams?.find((s: {codec_type: string}) => s.codec_type === 'audio');
  const sub = pr.streams?.find((s: {codec_type: string}) => s.codec_type === 'subtitle');
  const dur = Number(pr.format?.duration);
  ok('export: h264 video at project size', v?.codec_name === 'h264' && v.width === tl.format.split('x')[0] * 1, `${v?.codec_name} ${v?.width}x${v?.height}`);
  ok('export: aac audio', au?.codec_name === 'aac');
  ok('export: duration matches the timeline', Math.abs(dur - tl.duration) < 0.25, `${dur.toFixed(2)}s vs ${tl.duration}s`);
  ok('export: captions burned in (no subtitle track), an .srt beside the file', !sub && !!done.subtitles && fs.existsSync(done.subtitles));
  ok('export: the job left nothing out', (done.omitted ?? []).length === 0, (done.approximated ?? []).join('; '));
  for (const t of [0.7, 2.5, 3.5, 5, 5.8, 7, 8, 9.5]) ff(['-ss', String(t), '-i', full, '-frames:v', '1', '-q:v', '3', path.join(out, `export-${t}.jpg`)]);
}
const part = path.join(out, 'range.mp4');
const job2 = await post('/api/export', {project, engine: 'ffmpeg', output: part, start: 2, end: 5, agent: 'check'});
const done2 = await waitJob(job2.id);
const dur2 = done2.status === 'done' ? Number(probe(part).format?.duration) : NaN;
ok('ranged export 2-5 s', done2.status === 'done' && Math.abs(dur2 - 3) < 0.2, done2.error ?? `${dur2.toFixed(2)}s`);

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
console.log(`outputs in ${out}`);
process.exit(failed ? 1 : 0);
