// Where the person is in the shot, so a clip reframed to another aspect keeps them in it.
//
// Cutting 16:9 to 9:16 throws away two thirds of the width. Centred, that is usually the wall behind the speaker:
// the edit looks finished, the export runs, and the reel is of a curtain. Nothing in the timeline knows where the
// subject is, so nothing could warn about it.
//
// This finds the subject the cheap, honest way, with no model to download and no extra package: a few frames are
// sampled at thumbnail size and each column of the picture is scored on how much of it looks like skin and how
// much of it MOVES between frames. A talking person is both; a curtain, a plant and a wall are neither. The
// window of the picture the crop will keep is then placed where that score is highest.
//
// It is not face detection and does not pretend to be. It reports a confidence and says what it left out, so an
// agent can split a two-person shot and reframe each part rather than trust one number.
//
// Analysis is shared and cached (see `analyzeRange`): the same asset referenced by several segments, or reframed
// again a moment later, is decoded once. The cache is keyed by the file's identity (path, size, modification time)
// and the target frame; changing either starts a fresh analysis. It is bounded (a few million sampled pixels at
// most) and keeps no files on disk, so repeated runs do not grow the process or the temp folder.
import fs from 'node:fs';
import type {Asset, Project, Segment} from '../shared/types';
import {FFMPEG, FFPROBE, run} from './media';

/** Sampled picture size: enough to place a crop to within a few source pixels, small enough to be free. */
const SW = 192;
/** Frames per second of source sampled by the shared analysis. */
const SAMPLE_FPS = 2;
/** A chunk of source analysed in one ffmpeg run; long footage is split so one segment decodes only its own part. */
const CHUNK = 60;
/** Upper bound on what the analysis cache holds, so ten reframes do not cost ten times the memory. */
const MAX_ENTRIES = 8;
const MAX_FRAMES = 6000;

export interface SubjectFocus {
  /** crop anchors, the same 0..1 numbers as Segment.focusX / focusY */
  x: number;
  y: number;
  /** 0..1: how much of the subject score the kept window holds. Low means the shot does not fit one crop. */
  confidence: number;
  /** what was found, in words, for the agent and the activity panel */
  note: string;
}

/** Columns and rows of "this looks like a person", for ONE frame (compared with the frame before it for motion). */
function scoreFrame(cur: Buffer, prev: Buffer | undefined, w: number, h: number): {cols: Float32Array; rows: Float32Array} {
  const cols = new Float32Array(w);
  const rows = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const r = cur[i];
      const g = cur[i + 1];
      const b = cur[i + 2];
      // skin in YCbCr: the classic Cb/Cr box, which holds across skin tones because it is chroma, not brightness
      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      const skin = Y > 60 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 ? 1 : 0;
      let motion = 0;
      if (prev) motion = Math.min(1, (Math.abs(r - prev[i]) + Math.abs(g - prev[i + 1]) + Math.abs(b - prev[i + 2])) / 90);
      // Skin counts most; movement on its own still marks a person against a still background. Skin high in
      // the frame counts for more than skin low in it: that is the difference between a face and a pair of
      // hands, and it is the face a reel has to keep.
      const high = 1.6 - (y / h) * 1.1;
      const s = skin * 2 * high + motion + skin * motion * 3 * high;
      cols[x] += s;
      rows[y] += s;
    }
  }
  return {cols, rows};
}

/** Sum the per-frame column and row scores of frames [from, to). */
function sumScores(frames: AnalysedFrame[], from: number, to: number): {cols: Float64Array; rows: Float64Array} {
  const a = Math.max(0, from);
  const b = Math.min(frames.length, to);
  const w = frames[0]?.cols.length ?? 0;
  const h = frames[0]?.rows.length ?? 0;
  const cols = new Float64Array(w);
  const rows = new Float64Array(h);
  for (let f = a; f < b; f++) {
    const fr = frames[f];
    for (let x = 0; x < w; x++) cols[x] += fr.cols[x];
    for (let y = 0; y < h; y++) rows[y] += fr.rows[y];
  }
  return {cols, rows};
}

/** Smooth a score so one bright pixel cannot decide the framing. */
function smooth(a: Float64Array, radius: number): Float64Array {
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) {
    let s = 0;
    let n = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = i + k;
      if (j >= 0 && j < a.length) {
        s += a[j];
        n++;
      }
    }
    out[i] = s / n;
  }
  return out;
}

/** The window of `width` holding most of the score, and how much of the whole it holds. */
function bestWindow(a: Float64Array, width: number): {start: number; share: number} {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += a[i];
  if (width >= a.length || total <= 0) return {start: 0, share: 1};
  const w = Math.max(1, Math.min(width, a.length));
  let sum = 0;
  for (let i = 0; i < w; i++) sum += a[i];
  let best = sum;
  let at = 0;
  for (let i = w; i < a.length; i++) {
    sum += a[i] - a[i - w];
    if (sum > best) {
      best = sum;
      at = i - w + 1;
    }
  }
  return {start: at, share: best / total};
}

/** Decode the sampled frames of [from, to) as small RGB pictures, honouring a cancellation. */
async function sample(file: string, from: number, to: number, count: number, signal?: AbortSignal): Promise<{frames: Buffer[]; w: number; h: number; aspect: number}> {
  const dur = Math.max(0.1, to - from);
  const fps = Math.min(10, Math.max(0.5, count / dur));
  const args = ['-v', 'error', '-ss', String(from), '-t', String(dur), '-i', file, '-vf', `fps=${fps},scale=${SW}:-2`, '-frames:v', String(count), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'];
  const {stdout} = await run(FFMPEG, args, {signal});
  if (!stdout.length) return {frames: [], w: 0, h: 0, aspect: 1};
  // The height follows the source aspect. Every frame is SW*h*3 bytes, but fewer frames than asked for can come back
  // (a short or sparse clip). Try the heights that would divide the buffer into a whole number of frames and pick
  // the one whose height is closest to a plausible picture, so a truncated last frame cannot split the frames wrong.
  const bytes = stdout.length;
  const n = Math.max(1, count);
  let h = Math.round(bytes / n / SW / 3);
  let frames = Math.floor(bytes / (SW * Math.max(1, h) * 3));
  if (!frames) {
    // fall back: find the largest frame count that divides the buffer with a common 16:9/9:16/4:3 height
    for (let f = Math.min(n, 16); f >= 1; f--) {
      if (bytes % (f * SW * 3) !== 0) continue;
      const hh = bytes / (f * SW * 3);
      if (hh >= 16 && hh <= SW * 2) {
        h = hh;
        frames = f;
        break;
      }
    }
    if (!frames) {
      h = Math.max(1, Math.round(bytes / SW / 3));
      frames = 1;
    }
  }
  const out: Buffer[] = [];
  for (let i = 0; i < frames; i++) out.push(stdout.subarray(i * SW * h * 3, (i + 1) * SW * h * 3));
  return {frames: out, w: SW, h, aspect: SW / h};
}

// ---------------------------------------------------------------- shared, bounded analysis cache
/** One sampled frame: its source time and the subject score of every column and row. */
interface AnalysedFrame {
  t: number;
  cols: Float32Array;
  rows: Float32Array;
}

/** The analysed part of an asset for one target frame shape. */
interface Analysis {
  file: string;
  identity: string;
  target: {width: number; height: number};
  w: number;
  h: number;
  frames: AnalysedFrame[];
}

interface Entry {
  key: string;
  file: string;
  identity: string;
  target: {width: number; height: number};
  chunks: Map<number, Analysis>;
  used: number;
}

const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<Analysis>>();
let clock = 0;
let decodedFrames = 0;
/** Counts ffmpeg decode runs and frames kept, so a test can prove repeated reframes reuse one analysis. */
export const analysisStats = (): {decodes: number; frames: number} => ({decodes: decodeCount, frames: decodedFrames});
let decodeCount = 0;
/** Drop every cached analysis (used by tests; reframes never need to call it). */
export function clearAnalysisCache(): void {
  cache.clear();
  inflight.clear();
  clock = 0;
  decodedFrames = 0;
  decodeCount = 0;
}

/** The identity of the source file: path, size and modification time. Touching or replacing it invalidates analysis. */
function identityOf(file: string): string {
  const st = fs.statSync(file);
  return `${file}|${st.size}|${Math.round(st.mtimeMs)}`;
}

/** The file's duration in seconds, cached by identity; used to fix each chunk's extent so repeated runs sample the same times. */
const durationCache = new Map<string, number>();
async function durationOf(file: string, identity: string, signal?: AbortSignal): Promise<number> {
  const hit = durationCache.get(identity);
  if (hit !== undefined) return hit;
  const {stdout} = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], {signal});
  const d = Number(stdout.toString().trim()) || 0;
  if (durationCache.size > MAX_ENTRIES) durationCache.clear();
  durationCache.set(identity, d);
  return d;
}

function evict() {
  for (const [k, e] of cache) {
    if (cache.size <= MAX_ENTRIES && decodedFrames <= MAX_FRAMES) break;
    for (const a of e.chunks.values()) decodedFrames -= a.frames.length;
    cache.delete(k);
  }
  for (const k of durationCache.keys()) if (![...cache.values()].some((e) => e.identity === k)) durationCache.delete(k);
}

/** A cache entry for one file + target, with any earlier analysis of the same path removed: its content or frame may have changed. */
function entryFor(file: string, identity: string, target: {width: number; height: number}): Entry {
  const key = `${identity}|${target.width}x${target.height}`;
  const hit = cache.get(key);
  if (hit) {
    hit.used = ++clock;
    cache.delete(key);
    cache.set(key, hit); // most recently used last
    return hit;
  }
  // the same file analysed for a different target, or before it was edited, cannot be reused
  for (const [k, e] of cache) if (e.file === file) {
    for (const a of e.chunks.values()) decodedFrames -= a.frames.length;
    cache.delete(k);
  }
  const entry: Entry = {key, file, identity, target: {...target}, chunks: new Map(), used: ++clock};
  cache.set(key, entry);
  evict();
  return entry;
}

/** Reject a shared promise as soon as the caller's signal aborts, without cancelling the shared decode. */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal | undefined, what: string): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new AbortedAnalysis(what));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new AbortedAnalysis(what));
    signal.addEventListener('abort', onAbort, {once: true});
    p.then((v) => (signal.removeEventListener('abort', onAbort), resolve(v)), (e) => (signal.removeEventListener('abort', onAbort), reject(e)));
  });
}

/** Thrown when the caller cancels an analysis (or a newer request supersedes it), so nothing is written back. */
export class AbortedAnalysis extends Error {
  aborted = true;
  constructor(what = 'the analysis') {
    super(`${what} was cancelled`);
  }
}

/** Analyse the source range [from, to) for `target`, at 2 frames a second, in 60-second chunks. Chunks already
 * analysed for this file and frame shape are reused, so several segments of one asset (or repeated reframes)
 * decode it once; a changed file or target shape is analysed afresh. Every chunk is decoded over the same fixed
 * extent, so a chunk analysed for one segment covers the next segment too and the sampled times never shift
 * between runs. Never writes a file.
 */
async function analyzeRange(file: string, from: number, to: number, target: {width: number; height: number}, opts: {duration?: number; signal?: AbortSignal} = {}): Promise<Analysis> {
  const identity = identityOf(file);
  const entry = entryFor(file, identity, target);
  // the file's true duration fixes each chunk's extent, so whether one segment or the whole file is analysed, the
  // sampled frames and their times are identical; the same footage therefore gives the same framing every run
  const duration = opts.duration ?? (await durationOf(file, identity, opts.signal));
  const signal = opts.signal;
  const a = Math.max(0, Math.min(from, to));
  const b = Math.max(a + 1e-3, to);
  const first = Math.floor(a / CHUNK);
  const last = Math.max(first, Math.floor((b - 1e-6) / CHUNK));
  const parts: Analysis[] = [];
  let w = 0;
  let h = 0;
  for (let ci = first; ci <= last; ci++) {
    const key = `${identity}|${target.width}x${target.height}|${ci}`;
    let chunk = entry.chunks.get(ci);
    if (!chunk) {
      let job = inflight.get(key);
      if (!job) {
        job = (async () => {
          decodeCount++;
          const cf = ci * CHUNK;
          // the same extent every time this chunk is analysed: the whole chunk, or to the end of the file
          const ct = Math.min(cf + CHUNK, Math.max(duration, cf + 1e-3));
          const count = Math.max(2, Math.round((ct - cf) * SAMPLE_FPS));
          const s = await sample(file, cf, ct, count);
          const dt = (ct - cf) / Math.max(1, s.frames.length);
          const out: AnalysedFrame[] = s.frames.map((buf, i) => {
            const {cols, rows} = scoreFrame(buf, i > 0 ? s.frames[i - 1] : undefined, s.w, s.h);
            return {t: cf + (i + 0.5) * dt, cols, rows};
          });
          decodedFrames += out.length;
          const an: Analysis = {file, identity, target: {...target}, w: s.w, h: s.h, frames: out};
          // only keep it if this entry is still the live one; a concurrent eviction must not be re-filled
          if (cache.get(entry.key) === entry) {
            entry.chunks.set(ci, an);
            evict();
          }
          return an;
        })();
        job.finally(() => {
          if (inflight.get(key) === job) inflight.delete(key);
        }).catch(() => undefined);
        inflight.set(key, job);
      }
      chunk = await raceAbort(job, signal, `reading ${file}`);
    }
    if (!chunk.frames.length) continue;
    parts.push(chunk);
    w = chunk.w;
    h = chunk.h;
  }
  // combine the chunks that cover the requested range, keeping only frames inside it
  const frames: AnalysedFrame[] = [];
  for (const p of parts) for (const fr of p.frames) if (fr.t >= a - 1e-6 && fr.t <= b + 1e-6) frames.push(fr);
  if (!w || !h) return {file, identity, target, w: 0, h: 0, frames: []};
  return {file, identity, target: {...target}, w, h, frames};
}

/** Crop geometry for a target shape: the window covers the frame, so only the longer source side is cut. */
function cropBox(w: number, h: number, target: {width: number; height: number}) {
  const srcAspect = w / h;
  const dstAspect = target.width / target.height;
  const cropW = dstAspect < srcAspect ? Math.max(1, Math.round(h * dstAspect)) : w;
  const cropH = dstAspect > srcAspect ? Math.max(1, Math.round(w / dstAspect)) : h;
  return {srcAspect, dstAspect, cropW, cropH};
}

/** Where one stretch of frames wants the crop: x 0..1, y 0..1, and how much of the subject it keeps. */
function frameWindow(frames: AnalysedFrame[], w: number, h: number, target: {width: number; height: number}, from: number, to: number): {x: number; y: number; confidence: number} {
  const {cropW, cropH} = cropBox(w, h, target);
  const {cols, rows} = sumScores(frames, from, to);
  const total = cols.reduce((s, v) => s + v, 0);
  let x = 0.5;
  let shareX = 1;
  if (cropW < w && total > 0) {
    const r = bestWindow(smooth(cols, Math.max(2, Math.round(w * 0.04))), cropW);
    x = w - cropW > 0 ? r.start / (w - cropW) : 0.5;
    shareX = r.share;
  }
  let y = 0.5;
  let shareY = 1;
  if (cropH < h) {
    const r = bestWindow(smooth(rows, Math.max(2, Math.round(h * 0.04))), cropH);
    const lift = Math.round(cropH * 0.08);
    y = h - cropH > 0 ? Math.min(1, Math.max(0, (r.start + lift) / (h - cropH))) : 0.5;
    shareY = r.share;
  }
  return {x, y, confidence: Math.min(shareX, shareY)};
}

/** Turn sampled frames of one source range into subject shots (a change of framing makes a new shot). */
function shotsFromFrames(frames: AnalysedFrame[], w: number, h: number, target: {width: number; height: number}, from: number, to: number, minShot: number): SubjectShot[] {
  const {cropW} = cropBox(w, h, target);
  const n = frames.length;
  if (!n || !w || !h) return [];
  const dt = n > 1 ? (frames[n - 1].t - frames[0].t) / (n - 1) : Math.max(0.1, to - from);
  // where each moment wants the frame, from a short window around it so one still frame cannot decide a cut
  const win = Math.max(1, Math.round(1 / Math.max(0.05, dt)));
  const want: number[] = [];
  for (let i = 0; i < n; i++) {
    const {cols} = sumScores(frames, Math.max(0, i - win), Math.min(n, i + win + 1));
    const sx = smooth(cols, Math.max(2, Math.round(w * 0.04)));
    want.push(cropW < w ? bestWindow(sx, cropW).start / Math.max(1, w - cropW) : 0.5);
  }
  // group neighbouring moments that want nearly the same framing; a stretch too short to cut to is merged back
  const groups: {a: number; b: number; xs: number[]}[] = [];
  for (let i = 0; i < want.length; i++) {
    const last = groups[groups.length - 1];
    const mid = last ? last.xs.reduce((s, v) => s + v, 0) / last.xs.length : 0;
    if (last && Math.abs(want[i] - mid) < 0.12) {
      last.b = i;
      last.xs.push(want[i]);
    } else groups.push({a: i, b: i, xs: [want[i]]});
  }
  const span = (g: {a: number; b: number}) => (g.b - g.a + 1) * dt;
  const merged: typeof groups = [];
  for (const g of groups) {
    const prev = merged[merged.length - 1];
    if (span(g) < minShot && prev) {
      prev.b = g.b;
      prev.xs.push(...g.xs);
    } else merged.push(g);
  }
  while (merged.length > 1 && span(merged[merged.length - 1]) < minShot) {
    const g = merged.pop()!;
    merged[merged.length - 1].b = g.b;
    merged[merged.length - 1].xs.push(...g.xs);
  }
  const out: SubjectShot[] = [];
  for (let k = 0; k < merged.length; k++) {
    const g = merged[k];
    // cover the whole requested range: the first shot starts at `from`, the last ends at `to`
    const a = k === 0 ? from : Math.max(from, frames[g.a].t - dt / 2);
    const b = k === merged.length - 1 ? to : Math.min(to, frames[g.b].t + dt / 2);
    if (b <= a) continue;
    const {x, y, confidence} = frameWindow(frames, w, h, target, g.a, g.b + 1);
    out.push({from: +a.toFixed(3), to: +b.toFixed(3), x: +Math.min(1, Math.max(0, x)).toFixed(3), y: +Math.min(1, Math.max(0, y)).toFixed(3), confidence: +confidence.toFixed(2)});
  }
  return out;
}

/**
 * Where to anchor the crop of one clip so the person stays in frame.
 * `from`/`to` are SOURCE seconds; `target` is the project's frame shape.
 */
export async function subjectFocus(file: string, from: number, to: number, target: {width: number; height: number}, opts: {signal?: AbortSignal; duration?: number} = {}): Promise<SubjectFocus | undefined> {
  const an = await analyzeRange(file, from, to, target, opts);
  if (an.frames.length < 2) return undefined;
  return focusFrom(an.frames, an.w, an.h, target, from, to);
}

function focusFrom(frames: AnalysedFrame[], w: number, h: number, target: {width: number; height: number}, _from: number, _to: number): SubjectFocus {
  const {x, y, confidence} = frameWindow(frames, w, h, target, 0, frames.length);
  const {cols} = sumScores(frames, 0, frames.length);
  const total = cols.reduce((s, v) => s + v, 0);
  if (total <= 0) return {x: 0.5, y: 0.5, confidence: 0, note: 'nothing that looks like a person was found; the frame is left centred'};
  const pct = Math.round(confidence * 100);
  const side = x < 0.35 ? 'left' : x > 0.65 ? 'right' : 'middle';
  const note =
    confidence >= 0.8
      ? `the subject is in the ${side} of the shot; the crop keeps ${pct}% of them`
      : `the crop keeps only ${pct}% of what looks like people: there is probably more than one, too far apart for one frame. Split the clip and reframe each part, or cut between them.`;
  return {x, y, confidence, note};
}

/** One stretch of a clip that can be framed on its own: source seconds, and where to anchor the crop. */
export interface SubjectShot {
  /** source seconds */
  from: number;
  to: number;
  x: number;
  y: number;
  confidence: number;
}

/**
 * Follow the subject through a clip instead of answering with one number for all of it.
 *
 * A two-person podcast shot wide is the case that matters: one speaker sits left, the other right, and the single
 * best crop for the whole clip is the gap between them - the plant on the back wall. Scoring each moment on its
 * own and then grouping the moments that want the same framing gives what an editor would do by hand: cut to
 * whoever is talking, and frame each piece on them.
 *
 * Returns the stretches in source seconds, in time order, covering [from, to) exactly. One stretch means the
 * shot never changed. The source is analysed once per file and target shape (see `analyzeRange`) and reused by
 * every segment that references it; `signal` abandons the wait without writing anything anywhere.
 */
export async function subjectShots(file: string, from: number, to: number, target: {width: number; height: number}, minShot = 1.2, opts: {signal?: AbortSignal; duration?: number} = {}): Promise<SubjectShot[]> {
  const an = await analyzeRange(file, from, to, target, opts);
  if (!an.frames.length) {
    const one = await subjectFocus(file, from, to, target, opts);
    return one ? [{from, to, x: one.x, y: one.y, confidence: one.confidence}] : [];
  }
  const shots = shotsFromFrames(an.frames, an.w, an.h, target, from, to, minShot);
  if (!shots.length) {
    const one = await subjectFocus(file, from, to, target, opts);
    return one ? [{from, to, x: one.x, y: one.y, confidence: one.confidence}] : [];
  }
  return shots;
}

/** True when the project's frame is a different shape from the clip's, so a crop really is happening. */
export function reframes(p: Project, a: Asset): boolean {
  if (!a.width || !a.height) return false;
  const src = a.width / a.height;
  const dst = p.width / p.height;
  return Math.abs(src - dst) / Math.max(src, dst) > 0.05;
}

/** A segment nobody has framed: still on the default centre anchor. */
export const unframed = (s: Segment): boolean => Math.abs((s.focusX ?? 0.5) - 0.5) < 1e-6 && Math.abs((s.focusY ?? 0.5) - 0.5) < 1e-6;

/** True when auto_reframe may process this segment: a person has not framed it, and it was either auto-framed before
 * (so a change of target frame can be redone) or is still on the default centre. */
export const reframeable = (s: Segment): boolean => s.framing !== 'manual' && (s.framing === 'auto' || unframed(s));

/** True when this segment still needs framing: never framed at all, and left on the default centre. QA warns about
 * exactly this; an auto-framed or hand-framed clip is a decision already taken and must not be nagged about. */
export const needsFraming = (s: Segment): boolean => !s.framing && unframed(s);
