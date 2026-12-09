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
import type {Asset, Project, Segment} from '../shared/types';
import {FFMPEG, run} from './media';

/** Sampled picture size: enough to place a crop to within a few source pixels, small enough to be free. */
const SW = 192;
/** How many frames to look at across the clip. */
const FRAMES = 12;

export interface SubjectFocus {
  /** crop anchors, the same 0..1 numbers as Segment.focusX / focusY */
  x: number;
  y: number;
  /** 0..1: how much of the subject score the kept window holds. Low means the shot does not fit one crop. */
  confidence: number;
  /** what was found, in words, for the agent and the activity panel */
  note: string;
}

/** Columns and rows of "this looks like a person": skin-coloured pixels, and pixels that move between frames. */
function score(frames: Buffer[], w: number, h: number, from = 0, to = frames.length): {cols: Float64Array; rows: Float64Array} {
  const cols = new Float64Array(w);
  const rows = new Float64Array(h);
  for (let f = Math.max(0, from); f < Math.min(frames.length, to); f++) {
    const cur = frames[f];
    const prev = f > 0 ? frames[f - 1] : undefined;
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
  const total = a.reduce((s, v) => s + v, 0);
  if (width >= a.length || total <= 0) return {start: 0, share: 1};
  let sum = 0;
  for (let i = 0; i < width; i++) sum += a[i];
  let best = sum;
  let at = 0;
  for (let i = width; i < a.length; i++) {
    sum += a[i] - a[i - width];
    if (sum > best) {
      best = sum;
      at = i - width + 1;
    }
  }
  return {start: at, share: best / total};
}

/** Decode `count` evenly spaced frames of [from, to) as small RGB pictures. */
async function sample(file: string, from: number, to: number, count: number): Promise<{frames: Buffer[]; w: number; h: number; aspect: number}> {
  const dur = Math.max(0.1, to - from);
  const fps = Math.min(10, Math.max(0.5, count / dur));
  const args = ['-v', 'error', '-ss', String(from), '-t', String(dur), '-i', file, '-vf', `fps=${fps},scale=${SW}:-2`, '-frames:v', String(count), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'];
  const {stdout} = await run(FFMPEG, args);
  if (!stdout.length) return {frames: [], w: 0, h: 0, aspect: 1};
  // the height follows the source aspect, so it is read back from how much came out
  const n = Math.max(1, count);
  let h = Math.round(stdout.length / n / SW / 3);
  let frames = Math.floor(stdout.length / (SW * h * 3));
  if (!frames) {
    h = Math.round(stdout.length / SW / 3);
    frames = 1;
  }
  const out: Buffer[] = [];
  for (let i = 0; i < frames; i++) out.push(stdout.subarray(i * SW * h * 3, (i + 1) * SW * h * 3));
  return {frames: out, w: SW, h, aspect: SW / h};
}

/**
 * Where to anchor the crop of one clip so the person stays in frame.
 * `from`/`to` are SOURCE seconds; `target` is the project's frame shape.
 */
export async function subjectFocus(file: string, from: number, to: number, target: {width: number; height: number}): Promise<SubjectFocus | undefined> {
  const {frames, w, h} = await sample(file, from, to, FRAMES);
  if (frames.length < 2) return undefined;
  const {cols, rows} = score(frames, w, h);
  const srcAspect = w / h;
  const dstAspect = target.width / target.height;
  // the crop covers the frame, so only the longer side is cut
  const cropW = dstAspect < srcAspect ? Math.max(1, Math.round(h * dstAspect)) : w;
  const cropH = dstAspect > srcAspect ? Math.max(1, Math.round(w / dstAspect)) : h;
  const total = cols.reduce((s, v) => s + v, 0);
  if (total <= 0) return {x: 0.5, y: 0.5, confidence: 0, note: 'nothing that looks like a person was found; the frame is left centred'};

  let x = 0.5;
  let shareX = 1;
  if (cropW < w) {
    const sx = smooth(cols, Math.max(2, Math.round(w * 0.04)));
    const win = bestWindow(sx, cropW);
    shareX = win.share;
    x = w - cropW > 0 ? win.start / (w - cropW) : 0.5;
  }
  let y = 0.5;
  let shareY = 1;
  if (cropH < h) {
    const sy = smooth(rows, Math.max(2, Math.round(h * 0.04)));
    const win = bestWindow(sy, cropH);
    shareY = win.share;
    // head room: put the subject a little above the middle of the kept strip, as a camera operator would
    const lift = Math.round(cropH * 0.08);
    y = h - cropH > 0 ? Math.min(1, Math.max(0, (win.start + lift) / (h - cropH))) : 0.5;
  }
  const confidence = Math.min(shareX, shareY);
  const pct = Math.round(confidence * 100);
  const side = x < 0.35 ? 'left' : x > 0.65 ? 'right' : 'middle';
  const note =
    confidence >= 0.8
      ? `the subject is in the ${side} of the shot; the crop keeps ${pct}% of them`
      : `the crop keeps only ${pct}% of what looks like people: there is probably more than one, too far apart for one frame. Split the clip and reframe each part, or cut between them.`;
  return {x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), confidence, note};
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
 * Returns the stretches in source seconds, longest first in time order. One stretch means the shot never changed.
 */
export async function subjectShots(file: string, from: number, to: number, target: {width: number; height: number}, minShot = 1.2): Promise<SubjectShot[]> {
  const dur = Math.max(0.1, to - from);
  const fps = 2;
  const count = Math.min(240, Math.max(4, Math.round(dur * fps)));
  const {frames, w, h} = await sample(file, from, to, count);
  if (frames.length < 3) {
    const one = await subjectFocus(file, from, to, target);
    return one ? [{from, to, x: one.x, y: one.y, confidence: one.confidence}] : [];
  }
  const srcAspect = w / h;
  const dstAspect = target.width / target.height;
  const cropW = dstAspect < srcAspect ? Math.max(1, Math.round(h * dstAspect)) : w;
  const cropH = dstAspect > srcAspect ? Math.max(1, Math.round(w / dstAspect)) : h;
  const step = dur / frames.length;

  // where each moment wants the frame, from a short window around it so one still frame cannot decide a cut
  const want: number[] = [];
  const win = Math.max(2, Math.round(1 / step));
  for (let i = 0; i < frames.length; i++) {
    const {cols} = score(frames, w, h, Math.max(0, i - win), Math.min(frames.length, i + win + 1));
    const sx = smooth(cols, Math.max(2, Math.round(w * 0.04)));
    want.push(cropW < w ? bestWindow(sx, cropW).start / Math.max(1, w - cropW) : 0.5);
  }

  // group neighbouring moments that want nearly the same framing; a stretch too short to cut to is merged back
  const shots: {a: number; b: number; xs: number[]}[] = [];
  for (let i = 0; i < want.length; i++) {
    const last = shots[shots.length - 1];
    const mid = last ? last.xs.reduce((s, v) => s + v, 0) / last.xs.length : 0;
    if (last && Math.abs(want[i] - mid) < 0.12) {
      last.b = i;
      last.xs.push(want[i]);
    } else shots.push({a: i, b: i, xs: [want[i]]});
  }
  const merged: typeof shots = [];
  for (const sh of shots) {
    const len = (sh.b - sh.a + 1) * step;
    const prev = merged[merged.length - 1];
    if (len < minShot && prev) {
      prev.b = sh.b;
      prev.xs.push(...sh.xs);
    } else merged.push(sh);
  }
  // a last stretch that is still too short belongs to the one before it
  while (merged.length > 1 && (merged[merged.length - 1].b - merged[merged.length - 1].a + 1) * step < minShot) {
    const sh = merged.pop()!;
    merged[merged.length - 1].b = sh.b;
    merged[merged.length - 1].xs.push(...sh.xs);
  }

  const out: SubjectShot[] = [];
  for (const sh of merged) {
    const a = from + sh.a * step;
    const b = Math.min(to, from + (sh.b + 1) * step);
    const {cols, rows} = score(frames, w, h, sh.a, sh.b + 1);
    const total = cols.reduce((s, v) => s + v, 0);
    let x = 0.5;
    let conf = 1;
    if (cropW < w && total > 0) {
      const r = bestWindow(smooth(cols, Math.max(2, Math.round(w * 0.04))), cropW);
      x = (w - cropW) > 0 ? r.start / (w - cropW) : 0.5;
      conf = r.share;
    }
    let y = 0.5;
    if (cropH < h) {
      const r = bestWindow(smooth(rows, Math.max(2, Math.round(h * 0.04))), cropH);
      const lift = Math.round(cropH * 0.08);
      y = h - cropH > 0 ? Math.min(1, Math.max(0, (r.start + lift) / (h - cropH))) : 0.5;
      conf = Math.min(conf, r.share);
    }
    out.push({from: +a.toFixed(3), to: +b.toFixed(3), x: +Math.min(1, Math.max(0, x)).toFixed(3), y: +Math.min(1, Math.max(0, y)).toFixed(3), confidence: +conf.toFixed(2)});
  }
  return out;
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
