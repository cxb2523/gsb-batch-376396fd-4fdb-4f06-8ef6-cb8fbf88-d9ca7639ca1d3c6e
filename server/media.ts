// ffmpeg / ffprobe helpers: probing, thumbnails, waveform peaks, frame grabs,
// silence + scene detection, scopes. Everything an agent needs to "see" footage.
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createCanvas, loadImage} from '@napi-rs/canvas';
import type {Asset, AssetKind} from '../shared/types';
import {fontCss} from '../shared/overlay/fontcss';
import {fontMetrics, rrect, type Ctx} from '../shared/overlay/text';
import {config} from './config.mjs';
import {videoCodecArgs} from './encoder';
import {registerFonts} from './overlay/fonts';

export const FFMPEG = config.ffmpeg;
export const FFPROBE = config.ffprobe;

/** Rejection thrown when a `signal` passed to run() is aborted mid-command. */
export class AbortedError extends Error {
  aborted = true;
  constructor(what = 'the command') {
    super(`${what} was cancelled`);
  }
}

/**
 * Run a program and collect its output. `opts.signal` stops it: the child is killed and the promise rejects with an
 * AbortedError, so a cancelled analysis does not leave a decoder or encoder running in the background.
 */
export function run(cmd: string, args: string[], opts: {input?: Buffer; signal?: AbortSignal} = {}): Promise<{stdout: Buffer; stderr: string}> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new AbortedError());
    const p = spawn(cmd, args);
    const out: Buffer[] = [];
    let err = '';
    let killed = false;
    const onAbort = () => {
      killed = true;
      p.kill('SIGKILL');
    };
    opts.signal?.addEventListener('abort', onAbort, {once: true});
    const clean = () => opts.signal?.removeEventListener('abort', onAbort);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => (err += d.toString()));
    p.on('error', (e: NodeJS.ErrnoException) => (clean(), reject(e.code === 'ENOENT' ? new Error(`"${cmd}" was not found. Install it (run: npm run doctor) or set its path in .env.`) : e)));
    p.on('close', (code) => {
      clean();
      if (killed) return reject(new AbortedError());
      if (code === 0) resolve({stdout: Buffer.concat(out), stderr: err});
      else reject(new Error(`${cmd} exited ${code}: ${err.slice(-800)}`));
    });
    if (opts.input) p.stdin.end(opts.input);
  });
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus']);

export async function probe(file: string): Promise<Omit<Asset, 'id' | 'thumbs' | 'peaks'>> {
  const ext = path.extname(file).toLowerCase();
  const name = path.basename(file);
  if (ext === '.svg') return {name, path: file, kind: 'image', duration: 0, width: 512, height: 512, fps: 0, hasAudio: false};
  if (ext === '.json') {
    // Lottie (Bodymovin) animation
    const j = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!j.layers || !j.fr) throw new Error('JSON file is not a Lottie animation');
    return {name, path: file, kind: 'lottie', duration: (j.op - (j.ip ?? 0)) / j.fr, width: j.w, height: j.h, fps: j.fr, hasAudio: false};
  }
  const {stdout} = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const info = JSON.parse(stdout.toString());
  const v = info.streams.find((s: any) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = info.streams.find((s: any) => s.codec_type === 'audio');
  let kind: AssetKind = v ? 'video' : 'audio';
  if (IMAGE_EXT.has(ext)) kind = 'image';
  if (AUDIO_EXT.has(ext)) kind = 'audio';
  const [n, d] = String(v?.avg_frame_rate ?? '0/1').split('/').map(Number);
  let width = Number(v?.width ?? 0);
  let height = Number(v?.height ?? 0);
  const rot = Math.abs(Number(v?.side_data_list?.find((s: any) => s.rotation !== undefined)?.rotation ?? v?.tags?.rotate ?? 0));
  if (rot === 90 || rot === 270) [width, height] = [height, width];
  return {
    name,
    path: file,
    kind,
    duration: kind === 'image' ? 0 : Number(info.format.duration ?? 0),
    width,
    height,
    fps: d ? Math.round((n / d) * 100) / 100 : 0,
    hasAudio: !!a,
  };
}

/** N thumbnails spread over the clip, 160px wide. */
export async function makeThumbs(file: string, duration: number, outDir: string, count = 8): Promise<string[]> {
  await fs.mkdir(outDir, {recursive: true});
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    const t = duration > 0 ? (duration * (i + 0.5)) / count : 0;
    const out = path.join(outDir, `t${i}.jpg`);
    await run(FFMPEG, ['-y', '-v', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=160:-2', '-q:v', '5', out]);
    names.push(`t${i}.jpg`);
    if (duration === 0) break;
  }
  return names;
}

/** Audio peaks, `perSec` values per second, normalised 0..1. */
export async function makePeaks(file: string, perSec = 10): Promise<number[]> {
  const rate = 8000;
  const {stdout} = await run(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-']);
  const samples = new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 2));
  const win = Math.floor(rate / perSec);
  const peaks: number[] = [];
  let max = 1;
  for (let i = 0; i < samples.length; i += win) {
    let m = 0;
    for (let j = i; j < Math.min(i + win, samples.length); j++) m = Math.max(m, Math.abs(samples[j]));
    peaks.push(m);
    max = Math.max(max, m);
  }
  return peaks.map((v) => Math.round((v / max) * 100) / 100);
}

/** Grab one source frame as JPEG. */
export async function grabFrame(file: string, t: number, width = 960): Promise<Buffer> {
  const {stdout} = await run(FFMPEG, ['-v', 'error', '-ss', Math.max(0, t).toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-f', 'image2', '-c:v', 'mjpeg', '-q:v', '4', '-']);
  return stdout;
}

/** Gap between the frames of a contact sheet, in pixels. */
const SHEET_PAD = 4;

/**
 * Print one timestamp label in the top-left corner of a cell: light text in a dark rounded pill, so it stays
 * readable over bright and dark footage alike, small, and clear of the middle of the picture.
 */
function sheetLabel(ctx: Ctx, text: string, x: number, y: number, size: number) {
  if (!text) return;
  ctx.font = fontCss('Inter', size, 700);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const {asc, desc} = fontMetrics(ctx);
  const padX = Math.max(3, Math.round(size * 0.45));
  const padY = Math.max(2, Math.round(size * 0.22));
  const inset = Math.max(3, Math.round(size * 0.35));
  const w = Math.ceil(ctx.measureText(text).width) + padX * 2;
  const h = Math.ceil(asc + desc) + padY * 2;
  ctx.fillStyle = 'rgba(0,0,0,0.82)';
  rrect(ctx, x + inset, y + inset, w, h, Math.round(size * 0.3));
  ctx.fill();
  // a faint light edge, so the pill is still visible on a black frame
  ctx.strokeStyle = 'rgba(255,255,255,0.3)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, x + inset + padX, y + inset + padY + asc);
}

/**
 * Lay already-prepared frames (all `cellW` x `cellH`) out in a grid and print each label on it, as one JPEG.
 * The labels are drawn by the same canvas renderer as the graphics (@napi-rs/canvas), so they need nothing
 * optional from ffmpeg - builds without the freetype/drawtext filter label contact sheets just as well.
 */
export async function labelledTile(frames: (string | Buffer)[], labels: string[], cols: number, cellW: number, cellH: number): Promise<Buffer> {
  registerFonts();
  const rows = Math.max(1, Math.ceil(frames.length / cols));
  const n = Math.min(cols, frames.length);
  const canvas = createCanvas(n * cellW + (n - 1) * SHEET_PAD, rows * cellH + (rows - 1) * SHEET_PAD);
  const ctx = canvas.getContext('2d') as unknown as Ctx;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const size = Math.max(11, Math.round(cellW / 18));
  for (let i = 0; i < frames.length; i++) {
    const x = (i % cols) * (cellW + SHEET_PAD);
    const y = Math.floor(i / cols) * (cellH + SHEET_PAD);
    const img = await loadImage(frames[i]);
    ctx.drawImage(img as unknown as CanvasImageSource, x, y, cellW, cellH);
    sheetLabel(ctx, labels[i] ?? '', x, y, size);
  }
  return canvas.encode('jpeg', 85);
}

/** A grid of frames between two source times, labelled with timestamps – one image an agent can read at a glance. */
export async function contactSheet(items: {file: string; t: number; label: string}[], cols = 4, width = 360): Promise<Buffer> {
  await fs.mkdir(config.tmpDir, {recursive: true});
  const tmp = await fs.mkdtemp(path.join(config.tmpDir, 'sheet-'));
  const H = Math.round((width * 9) / 32) * 2;
  try {
    const files = items.map((_, i) => path.join(tmp, `f${String(i).padStart(3, '0')}.jpg`));
    await Promise.all(
      items.map((it, i) =>
        run(FFMPEG, ['-y', '-v', 'error', '-ss', Math.max(0, it.t).toFixed(3), '-i', it.file, '-frames:v', '1', '-vf', `scale=w='trunc(min(${width}\\,iw*${H}/ih)/2)*2':h='trunc(min(${H}\\,ih*${width}/iw)/2)*2',pad=${width}:${H}:(ow-iw)/2:(oh-ih)/2`, '-q:v', '4', files[i]]),
      ),
    );
    return await labelledTile(files, items.map((it) => it.label), cols, width, H);
  } finally {
    await fs.rm(tmp, {recursive: true, force: true});
  }
}

export async function detectSilences(file: string, noiseDb = -35, minDur = 0.6): Promise<{start: number; end: number}[]> {
  const {stderr} = await run(FFMPEG, ['-v', 'info', '-i', file, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minDur}`, '-f', 'null', '-']);
  const res: {start: number; end: number}[] = [];
  let cur: number | null = null;
  for (const line of stderr.split('\n')) {
    const s = line.match(/silence_start: (-?[\d.]+)/);
    const e = line.match(/silence_end: ([\d.]+)/);
    if (s) cur = Math.max(0, Number(s[1]));
    if (e && cur !== null) {
      res.push({start: cur, end: Number(e[1])});
      cur = null;
    }
  }
  return res;
}

export async function detectScenes(file: string, threshold = 0.3): Promise<{time: number; score: number}[]> {
  const {stderr} = await run(FFMPEG, ['-v', 'info', '-i', file, '-an', '-vf', `scale=320:-2,select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-']);
  const res: {time: number; score: number}[] = [];
  for (const line of stderr.split('\n')) {
    const m = line.match(/pts_time:([\d.]+)/);
    if (m && line.includes('Parsed_showinfo')) res.push({time: Number(m[1]), score: threshold});
  }
  return res;
}

/** Waveform or vectorscope image of a frame, like a grading suite's scopes. */
export async function scope(image: Buffer, kind: 'waveform' | 'vectorscope' | 'histogram'): Promise<Buffer> {
  const vf =
    kind === 'waveform'
      ? 'scale=640:-2,waveform=mode=column:intensity=0.08:display=overlay:graticule=green:flags=numbers,scale=640:256'
      : kind === 'vectorscope'
        ? 'scale=640:-2,format=yuv444p,vectorscope=mode=color3:graticule=color:intensity=0.1'
        : 'scale=640:-2,histogram=display_mode=overlay,scale=640:256';
  const {stdout} = await run(FFMPEG, ['-v', 'error', '-f', 'image2pipe', '-i', '-', '-vf', vf, '-frames:v', '1', '-f', 'image2', '-c:v', 'png', '-'], {input: image});
  return stdout;
}

/** Mean loudness (LUFS) for reporting audio levels. */
export async function loudness(file: string): Promise<number | null> {
  const {stderr} = await run(FFMPEG, ['-v', 'info', '-i', file, '-vn', '-af', 'ebur128', '-f', 'null', '-']);
  const m = stderr.match(/I:\s+(-?[\d.]+) LUFS/g);
  return m ? Number(m[m.length - 1].match(/(-?[\d.]+)/)![1]) : null;
}

/** Voice clean-up chain: rumble cut, denoise, de-ess, compression, presence EQ, loudness to -16 LUFS. */
export async function enhanceVoice(file: string, out: string, strength = 0.5): Promise<void> {
  const nr = Math.round(12 + strength * 20);
  const af = [
    'highpass=f=80',
    `afftdn=nr=${nr}:nf=-30:tn=1`,
    `deesser=i=${(0.2 + strength * 0.5).toFixed(2)}:m=0.5:f=0.5`,
    'acompressor=threshold=-20dB:ratio=3:attack=5:release=120:makeup=2',
    'equalizer=f=200:t=q:w=1:g=-1.5',
    'equalizer=f=3500:t=q:w=1.2:g=2.5',
    'loudnorm=I=-16:TP=-1.5:LRA=9',
  ].join(',');
  await run(FFMPEG, ['-y', '-v', 'error', '-i', file, '-vn', '-af', af, '-ar', '48000', '-ac', '2', out]);
}

/** 720p editing proxy with frequent keyframes so scrubbing in the browser is smooth. */
export async function makeProxy(file: string, out: string, height = 720): Promise<void> {
  const enc = videoCodecArgs('proxy');
  await run(FFMPEG, ['-y', '-v', 'error', '-i', file, '-vf', `scale=-2:${height}`, ...enc, '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]);
}
