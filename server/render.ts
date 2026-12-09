// The OPTIONAL Remotion renderer: full exports, exact stills and transparent graphics clips (Lottie, or all graphics
// with STUDIO_GRAPHICS=remotion).
//
// Remotion is not a normal dependency. It lives in remotion/node_modules and is installed only by
// `npm run remotion:install` (Remotion is not MIT-licensed). This file never imports it at the top level, so the
// server starts, edits, previews and exports (with the ffmpeg renderer in ffrender.ts) when it is absent.
import path from 'node:path';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import type {Project} from '../shared/types';
import {run, FFMPEG} from './media';
import {config, ROOT as root} from './config.mjs';
import {remotionStatus} from './optional.mjs';

/** Thrown when a feature needs Remotion and it is not installed / switched off. The message is one plain line. */
export class RemotionUnavailable extends Error {
  status = 409;
}

/** One line: why it does not work, and how to enable it. */
export function needsRemotion(what: string): string {
  const s = remotionStatus(config);
  return `${what} needs the optional Remotion renderer. ${s.reason}. To enable it: ${s.enable}.`;
}

export const remotionAvailable = () => remotionStatus(config).available;

/* eslint-disable @typescript-eslint/no-explicit-any -- the Remotion packages are optional, so their types are too */
interface RemotionModules {
  bundler: any;
  renderer: any;
}
let mods: RemotionModules | null = null;
/** Load @remotion/bundler and @remotion/renderer from remotion/node_modules, or throw RemotionUnavailable. */
export function loadRemotion(what = 'This'): RemotionModules {
  if (!remotionAvailable()) throw new RemotionUnavailable(needsRemotion(what));
  if (!mods) {
    const req = createRequire(path.join(root, 'remotion', 'package.json'));
    mods = {bundler: req('@remotion/bundler'), renderer: req('@remotion/renderer')};
  }
  return mods;
}

let bundlePromise: Promise<string> | null = null;
export function getBundle(): Promise<string> {
  const {bundler} = loadRemotion('Rendering with Remotion');
  if (!bundlePromise) {
    bundlePromise = (bundler.bundle({entryPoint: path.join(root, 'remotion', 'index.ts'), outDir: config.bundleDir, onProgress: () => undefined}) as Promise<string>).catch((e: unknown) => {
      bundlePromise = null;
      throw e;
    });
  }
  return bundlePromise;
}

export const browserExecutable = process.env.REMOTION_BROWSER || null;
const concurrency = process.env.RENDER_CONCURRENCY ? Number(process.env.RENDER_CONCURRENCY) : null;
// WebGL is needed for LUTs. 'angle' works on macOS; headless Linux needs 'swangle'.
export const chromiumOptions = {gl: (process.env.RENDER_GL ?? (process.platform === 'linux' ? 'swangle' : 'angle')) as 'angle' | 'swangle'};

async function comp(project: Project, mediaBase: string) {
  const {renderer} = loadRemotion('Rendering with Remotion');
  const serveUrl = await getBundle();
  const inputProps = {project, mediaBase};
  const composition = await renderer.selectComposition({serveUrl, id: 'Studio', inputProps, browserExecutable, chromiumOptions});
  return {renderer, serveUrl, inputProps, composition};
}

/** Render the frame at `time` exactly as it will look in a Remotion export. */
export async function remotionStill(project: Project, mediaBase: string, time: number, scale = 0.5): Promise<Buffer> {
  const {renderer, serveUrl, inputProps, composition} = await comp(project, mediaBase);
  const frame = Math.min(composition.durationInFrames - 1, Math.max(0, Math.round(time * project.fps)));
  const res = await renderer.renderStill({serveUrl, composition, inputProps, frame, imageFormat: 'jpeg', jpegQuality: 88, scale, output: null, browserExecutable, chromiumOptions});
  return res.buffer as Buffer;
}

export interface ExportOptions {
  output: string;
  start?: number;
  end?: number;
  crf?: number;
  normalizeAudio?: boolean; // EBU R128 loudness normalisation to -14 LUFS (YouTube/Facebook)
  scale?: number;
}

export async function remotionExport(project: Project, mediaBase: string, opts: ExportOptions, onProgress: (p: number, stage: string) => void): Promise<string> {
  const {renderer, serveUrl, inputProps, composition} = await comp(project, mediaBase);
  const fps = project.fps;
  const frameRange: [number, number] | null =
    opts.start !== undefined || opts.end !== undefined
      ? [Math.max(0, Math.round((opts.start ?? 0) * fps)), Math.min(composition.durationInFrames - 1, Math.round((opts.end ?? Infinity) * fps) - 1)]
      : null;
  await fs.mkdir(path.dirname(opts.output), {recursive: true});
  const raw = opts.normalizeAudio ? opts.output.replace(/\.mp4$/, '.raw.mp4') : opts.output;
  await renderer.renderMedia({
    serveUrl,
    composition,
    inputProps,
    codec: 'h264',
    crf: opts.crf ?? 18,
    outputLocation: raw,
    frameRange,
    scale: opts.scale ?? 1,
    browserExecutable,
    chromiumOptions,
    concurrency,
    onProgress: ({progress}: {progress: number}) => onProgress(progress * (opts.normalizeAudio ? 0.9 : 1), 'rendering (Remotion)'),
  });
  if (opts.normalizeAudio) {
    onProgress(0.92, 'normalizing audio');
    // two-pass loudnorm: measure, then apply linearly (single-pass undershoots, e.g. -15.6 instead of -14)
    let af = 'loudnorm=I=-14:TP=-1.5:LRA=11';
    try {
      const {spawnSync} = await import('node:child_process');
      const m = spawnSync(FFMPEG, ['-hide_banner', '-i', raw, '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], {encoding: 'utf8'}).stderr;
      const j = JSON.parse(m.slice(m.lastIndexOf('{'), m.lastIndexOf('}') + 1));
      af += `:measured_I=${j.input_i}:measured_TP=${j.input_tp}:measured_LRA=${j.input_lra}:measured_thresh=${j.input_thresh}:offset=${j.target_offset}:linear=true`;
    } catch {
      /* fall back to single pass */
    }
    await run(FFMPEG, ['-y', '-v', 'error', '-i', raw, '-c:v', 'copy', '-af', af, '-c:a', 'aac', '-b:a', '192k', opts.output]);
    await fs.rm(raw, {force: true});
  }
  onProgress(1, 'done');
  return opts.output;
}

/**
 * Render only the overlays of `p`, on transparent ProRes 4444, for the timeline window [from, to).
 * Returns clips with times relative to `from`. Used by the ffmpeg renderer when Remotion is available.
 */
export async function remotionGraphicsClips(p: Project, mediaBase: string, dir: string, items: {a: number; b: number}[], from: number, to: number, onProgress: (k: number) => void) {
  const groups: {a: number; b: number}[] = [];
  for (const it of [...items].sort((x, y) => x.a - y.a)) {
    const a = Math.max(it.a, from);
    const b = Math.min(it.b, to);
    if (b <= a) continue;
    const last = groups[groups.length - 1];
    if (last && a <= last.b + 0.5) last.b = Math.max(last.b, b);
    else groups.push({a, b});
  }
  if (!groups.length) return [];
  const {renderer} = loadRemotion('Motion graphics');
  const serveUrl = await getBundle();
  const inputProps = {project: p, mediaBase, layer: 'overlays'};
  const browser = await renderer.openBrowser('chrome', {browserExecutable, chromiumOptions});
  const out: {file: string; start: number; end: number}[] = [];
  try {
    const composition = await renderer.selectComposition({serveUrl, id: 'Studio', inputProps, puppeteerInstance: browser});
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const fa = Math.max(0, Math.floor(g.a * p.fps));
      const fb = Math.min(composition.durationInFrames - 1, Math.max(fa, Math.ceil(g.b * p.fps) - 1));
      const file = path.join(dir, `gfx${i}.mov`);
      await renderer.renderMedia({serveUrl, composition, inputProps, codec: 'prores', proResProfile: '4444', imageFormat: 'png', pixelFormat: 'yuva444p10le', muted: true, frameRange: [fa, fb], outputLocation: file, puppeteerInstance: browser, onProgress: ({progress}: {progress: number}) => onProgress((i + progress) / groups.length)});
      out.push({file, start: fa / p.fps - from, end: (fb + 1) / p.fps - from});
    }
  } finally {
    await browser.close({silent: true});
  }
  return out;
}
