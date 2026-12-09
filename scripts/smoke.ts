// `npm run smoke`: renders a few seconds of video end to end and checks the file. Self-contained: it needs Node.js and
// ffmpeg only, starts its own Studio server on a free port with Remotion switched off, and drives it through the MCP
// server (mcp/server.mjs) the way an agent does. Everything goes to ./.cache/smoke-<pid> and is deleted afterwards
// (--keep keeps it). Exit code 0 = every check passed. CI runs this on Linux and macOS.
//
//   1. generate a 6 s 1280x720 clip with ffmpeg (test pattern + a tone; nothing downloaded)
//   2. edit through MCP: SRT captions (English + Bengali) in the karaoke style, title card, self-drawing circle,
//      a counter with Bengali digits, kinetic text, progress bar, zoom, a grade, a sound effect
//   3. export seconds 0-4 with the ffmpeg renderer (built-in graphics, no Remotion)
//   4. check the MP4: H.264 + AAC, 1280x720, 4.0 s, 100 frames, audible sound, and the graphics and captions really
//      burned into the picture (export compared with the source at the same moment)
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {config, ROOT} from '../server/config.mjs';

const keep = process.argv.includes('--keep');
const W = 1280, H = 720, FPS = 25;
const DIR = path.join(ROOT, '.cache', `smoke-${process.pid}`);
const t0 = Date.now();
const checks: string[] = [];
let failed = 0;

function check(ok: boolean, what: string) {
  checks.push(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
}
function die(msg: string): never {
  console.error(`\nsmoke test failed: ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
}
function ff(bin: string, args: string[], binary = false) {
  const r = spawnSync(bin, args, {encoding: binary ? 'buffer' : 'utf8', maxBuffer: 64 * 1024 * 1024});
  if (r.error) die(`could not run ${bin}: ${r.error.message}. Is ffmpeg installed? (npm run doctor)`);
  if (r.status !== 0) die(`${bin} ${args.join(' ')}\n${r.stderr}`);
  return r;
}
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });

/** One frame as 8-bit grey pixels, scaled to W x H. */
function grey(file: string, t: number) {
  const buf = ff(config.ffmpeg, ['-v', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], true).stdout as Buffer;
  if (buf.length < W * H) die(`no frame at ${t}s in ${file}`);
  return buf;
}
/** Mean absolute difference (0-255) of two grey frames inside a box given in fractions of the frame. */
function diff(a: Buffer, b: Buffer, [x0, y0, x1, y1]: [number, number, number, number]) {
  let s = 0, n = 0;
  for (let y = Math.round(y0 * H); y < Math.round(y1 * H); y++)
    for (let x = Math.round(x0 * W); x < Math.round(x1 * W); x++) {
      s += Math.abs(a[y * W + x] - b[y * W + x]);
      n++;
    }
  return s / n;
}

async function main() {
  fs.rmSync(DIR, {recursive: true, force: true});
  fs.mkdirSync(DIR, {recursive: true});

  console.log('1/4 generating a 6 s test clip with ffmpeg …');
  const clip = path.join(DIR, 'source.mp4');
  const gen = (codec: string[]) => spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${W}x${H}:r=${FPS}:d=6`, '-f', 'lavfi', '-i', 'sine=f=330:sample_rate=48000:d=6', ...codec, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip], {encoding: 'utf8'});
  let g = gen(['-c:v', 'libx264', '-preset', 'veryfast']);
  if (g.error) die(`could not run ${config.ffmpeg}: ${g.error.message}. Is ffmpeg installed? (npm run doctor)`);
  if (g.status !== 0) g = gen(['-c:v', 'mpeg4', '-q:v', '3']);
  if (g.status !== 0) die(`ffmpeg could not make the test clip:\n${g.stderr}`);
  const srt = path.join(DIR, 'captions.srt');
  fs.writeFileSync(srt, '1\n00:00:01,600 --> 00:00:02,800\nHello from Studio\n\n2\n00:00:02,800 --> 00:00:04,000\nবাংলা ক্যাপশন পরীক্ষা\n');

  console.log('2/4 starting a Studio server and editing through MCP …');
  const port = await freePort();
  const server = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'server', 'index.ts')], {
    cwd: ROOT,
    env: {...process.env, STUDIO_DATA: path.join(DIR, 'data'), PORT: String(port), STUDIO_HOST: '127.0.0.1', STUDIO_URL: '', STUDIO_REMOTION: 'off', STUDIO_CHECKED: '', STORYBOARD_DIR: '', CHOREO_MS: '0'},
  });
  let log = '';
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  const client = new Client({name: 'smoke', version: '1'});
  try {
    for (let i = 0; !log.includes('Studio server on'); i++) {
      if (server.exitCode !== null || i > 600) die(`the server did not start:\n${log}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    await client.connect(new StdioClientTransport({command: process.execPath, args: [path.join(ROOT, 'mcp', 'server.mjs')], env: {...(process.env as Record<string, string>), STUDIO_URL: `http://127.0.0.1:${port}`}}));
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({name, arguments: args})) as {content: {type: string; text?: string}[]; isError?: boolean};
      const text = r.content.map((c) => c.text ?? `[${c.type}]`).join(' ');
      if (r.isError) die(`MCP ${name}: ${text}`);
      return text;
    };
    const json = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await call(name, args));

    const caps = await json('capabilities');
    check(/built-in renderer/.test(caps.graphics) && /^unavailable/.test(caps.remotion), `graphics drawn by the built-in renderer, Remotion off (${caps.renderer})`);
    await json('projects', {action: 'create', name: 'Smoke test'});
    await call('import_media', {paths: [clip], addToTimeline: true, agent: 'cut'});
    check((await json('import_srt', {path: srt})).captions === 2, 'SRT captions imported (no Whisper needed)');
    await call('edit', {agent: 'motion', ops: [
      {type: 'set_caption_style', patch: {preset: 'karaoke'}},
      {type: 'add_overlay', overlay: {type: 'title', start: 0, end: 1.5, text: 'Smoke test', subtitle: 'স্মোক টেস্ট', animation: 'none'}},
      {type: 'add_overlay', overlay: {type: 'shape', shape: 'circle', start: 1.5, end: 3, x: 0.5, y: 0.4, w: 0.25, h: 0.3}},
      {type: 'add_overlay', overlay: {type: 'counter', start: 2.5, end: 4, from: 0, to: 2026, text: 'সাল', x: 0.8, y: 0.2}},
      {type: 'add_overlay', overlay: {type: 'kinetic', start: 3, end: 4, text: 'MADE *WITH* STUDIO', x: 0.3, y: 0.35}},
      {type: 'add_overlay', overlay: {type: 'progress', start: 0, end: 6}},
      {type: 'add_zoom', start: 2, end: 3.5, x: 0.5, y: 0.5, scale: 1.3},
      {type: 'set_color', patch: {contrast: 1.1, saturation: 1.1, vignette: 0.2}},
    ]});
    await call('add_sfx', {id: 'whoosh', start: 1.4});

    console.log('3/4 exporting seconds 0-4 with the ffmpeg renderer …');
    const out = path.join(DIR, 'smoke.mp4');
    const job = await json('export_video', {output: out, start: 0, end: 4, engine: 'ffmpeg'});
    let st = job;
    for (let i = 0; st.status === 'running'; i++) {
      if (i > 600) die('export did not finish in 5 minutes');
      await new Promise((r) => setTimeout(r, 500));
      st = await json('export_status', {jobId: job.id});
    }
    if (st.status !== 'done') die(`export: ${st.error ?? JSON.stringify(st)}`);
    check(Array.isArray(st.omitted) && st.omitted.length === 0, 'the renderer left nothing out');

    console.log('4/4 checking the file …');
    check(fs.existsSync(out) && fs.statSync(out).size > 50_000, `output file written (${fs.existsSync(out) ? Math.round(fs.statSync(out).size / 1024) : 0} kB)`);
    const probe = JSON.parse(ff(config.ffprobe, ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', out]).stdout as string);
    const v = probe.streams.find((s: {codec_type: string}) => s.codec_type === 'video');
    const a = probe.streams.find((s: {codec_type: string}) => s.codec_type === 'audio');
    check(v?.codec_name === 'h264' && v.width === W && v.height === H && v.pix_fmt === 'yuv420p', `video: ${v?.codec_name} ${v?.width}x${v?.height} ${v?.pix_fmt}`);
    check(a?.codec_name === 'aac', `audio: ${a?.codec_name}`);
    const dur = Number(probe.format.duration);
    check(Math.abs(dur - 4) < 0.1, `duration ${dur.toFixed(2)} s (expected 4.00)`);
    const frames = Number(v?.nb_read_frames);
    check(Math.abs(frames - 4 * FPS) <= 1, `${frames} frames decoded (expected ${4 * FPS})`);
    const vol = /mean_volume: (-?[\d.]+) dB/.exec(ff(config.ffmpeg, ['-v', 'info', '-i', out, '-af', 'volumedetect', '-f', 'null', '-']).stderr as string);
    check(!!vol && Number(vol[1]) > -40, `sound is audible (mean ${vol?.[1]} dB)`);

    // graphics and captions burned in: compare the export with the untouched source at the same moment
    const at = (t: number, box: [number, number, number, number]) => diff(grey(out, t), grey(clip, t), box);
    const title = at(0.75, [0.1, 0.1, 0.9, 0.9]);
    check(title > 40, `title card covers the picture at 0.75 s (difference ${title.toFixed(1)} of 255)`);
    const caption = at(2.2, [0.1, 0.78, 0.9, 0.95]);
    check(caption > 8, `caption burned in at 2.2 s (difference in the caption band ${caption.toFixed(1)})`);
    const bn = at(3.4, [0.1, 0.78, 0.9, 0.95]);
    check(bn > 8, `Bengali caption burned in at 3.4 s (difference ${bn.toFixed(1)})`);
    const circle = at(2.6, [0.3, 0.15, 0.7, 0.65]);
    check(circle > 4, `circle and zoom change the picture at 2.6 s (difference ${circle.toFixed(1)})`);
    const counter = at(3.5, [0.68, 0.08, 0.92, 0.32]);
    check(counter > 8, `counter drawn at 3.5 s (difference ${counter.toFixed(1)})`);
    if (keep) {
      fs.writeFileSync(path.join(DIR, 'frame-2.2s.jpg'), ff(config.ffmpeg, ['-v', 'error', '-ss', '2.2', '-i', out, '-frames:v', '1', '-f', 'mjpeg', '-'], true).stdout as Buffer);
      fs.writeFileSync(path.join(DIR, 'frame-3.4s.jpg'), ff(config.ffmpeg, ['-v', 'error', '-ss', '3.4', '-i', out, '-frames:v', '1', '-f', 'mjpeg', '-'], true).stdout as Buffer);
    }
  } finally {
    await client.close().catch(() => {});
    server.kill('SIGTERM');
    await new Promise((r) => (server.exitCode !== null ? r(null) : server.once('exit', r)));
  }
}

try {
  await main();
} catch (e) {
  if (!process.exitCode) console.error(`\nsmoke test failed: ${(e as Error).stack ?? e}`);
  failed++;
} finally {
  if (keep) console.log(`\nkept: ${DIR}`);
  else fs.rmSync(DIR, {recursive: true, force: true});
}
console.log(`\nsmoke test ${failed ? `FAILED (${failed} problem${failed > 1 ? 's' : ''})` : 'passed'}: ${checks.filter((c) => c.startsWith('ok')).length}/${checks.length} checks, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(failed ? 1 : 0);
