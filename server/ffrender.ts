// The ffmpeg renderer: the default export engine and the source of rendered frames for agents.
// It needs nothing but ffmpeg (and the npm packages that `npm install` brings).
//
// One ffmpeg run renders any timeline window:
//   main track   - pieces of footage (any number of clips, any order, constant speed, speed ramps in short steps,
//                  per-clip grade and LUT) are cut from their sources and joined with the concat filter;
//   timeline     - zooms / punch-in / Ken Burns (zoompan from a supersampled frame), dips and flashes, effects,
//                  vignette, video picture-in-picture, B-roll, logo;
//   graphics     - titles, lower thirds, text, kinetic type, shapes, counters, progress bar, subscribe button, cards,
//                  picture-in-picture frames and every caption style are drawn by the built-in overlay renderer
//                  (server/overlay: a canvas, no browser) and piped into ffmpeg as raw RGBA frames on stdin;
//                  with STUDIO_GRAPHICS=remotion and the optional Remotion renderer installed, Remotion draws the
//                  graphics instead (the canvas then draws only the captions). Lottie needs either the optional
//                  Lottie engine (free, BSD) or Remotion.
//   audio        - voice (or the enhanced voice), music and sound effects with fades, ducking and loudness.
//
// planFfmpeg() says in advance exactly what the result will leave out or approximate, so the UI, the MCP tools and
// the export job can tell the user.
import fs from 'node:fs';
import {springExpr} from '../shared/overlay/anim';
import {SHAKE_HEADROOM, shakeExpr} from '../shared/shake';
import {leakExpr, SCANLINES, scanlineKeep} from '../shared/looks';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import type {Writable} from 'node:stream';
import type {Asset, Overlay, Project, TransitionType} from '../shared/types';
import {layoutSegments, mergeGrade, placedCaptions, placedZooms, projectDuration, segLocalToSrc, speedOf, type PlacedSegment} from '../shared/timeline';
import {FFMPEG} from './media';
import {config} from './config.mjs';
import {videoCodecArgs} from './encoder';
import {OverlayLayer, REMOTION_ONLY_TYPES, isVideoPip, pipMaskPng} from './overlay';
import type {UnderPass} from '../shared/overlay/graphics';
import {GLASS_BLUR} from '../shared/looks';
import {lottieDir} from './overlay/lottie';
import {pipBox} from '../shared/overlay/graphics';

// ---------------------------------------------------------------- what the renderer can do
const EXACT_TRANSITIONS = new Set(['none', 'dip', 'flash', 'slide', 'wipe', 'zoom', 'whip', 'leak']);
/**
 * Transitions drawn by ffmpeg's own xfade, from a black source into the clip. The preview shows the same thing -
 * the incoming clip moving in over black - so the export is no longer a dip from black where the editor showed
 * movement. xfade is given a black input exactly as long as the transition, so the clip keeps its length and no
 * timeline position moves.
 */
/** enterExit's spring, which the canvas uses for a picture-in-picture's frame and ffmpeg for the picture inside. */
const PIP_SPRING = {damping: 14, stiffness: 160};
const XFADE: Partial<Record<TransitionType, string>> = {
  slide: 'slideleft', // the clip comes in from the right, as translateX(100% -> 0) does in the preview
  wipe: 'wipeleft',
  zoom: 'zoomin',
  whip: 'hblur', // a whip pan reads as motion blur; CSS blurs while it slides, xfade blurs horizontally
};

export interface FfCaps {
  /** the optional Remotion renderer is installed and switched on (it renders Lottie; with graphics='remotion' all graphics) */
  remotion: boolean;
  /** who draws graphics: the built-in canvas renderer (default) or Remotion (STUDIO_GRAPHICS=remotion, needs Remotion) */
  graphics?: 'builtin' | 'remotion';
  /** the optional Lottie engine (Skottie, inside canvaskit-wasm) is installed, so the built-in renderer draws Lottie */
  lottie?: boolean;
}

export interface FfPlan {
  /** things the result will not contain */
  omitted: string[];
  /** things the result will contain in a simpler form */
  approximated: string[];
  /** how captions come out */
  captions: 'burned in' | 'none';
  /** who draws the graphics */
  graphics: 'builtin' | 'remotion';
}

const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** Who really draws the graphics: Remotion only when it was asked for and is available. */
export const graphicsBy = (caps: FfCaps): 'builtin' | 'remotion' => (caps.graphics === 'remotion' && caps.remotion ? 'remotion' : 'builtin');

/** What the ffmpeg renderer will leave out or approximate for this project. Pure, fast. */
export function planFfmpeg(p: Project, caps: FfCaps): FfPlan {
  const omitted: string[] = [];
  const approximated: string[] = [];
  const segs = layoutSegments(p);
  const graphics = graphicsBy(caps);
  if (graphics === 'builtin') {
    const lottie = p.overlays.filter((o) => REMOTION_ONLY_TYPES.has(o.type));
    if (lottie.length && !caps.remotion && !caps.lottie) omitted.push(`${plural(lottie.length, 'Lottie animation')}: Lottie needs the optional Lottie engine (npm run lottie:install) or Remotion`);
  } else if (p.captionStyle.enabled && p.captionStyle.preset === 'glass' && p.captions.length) {
    // With STUDIO_GRAPHICS=remotion the cards are drawn by Remotion, which blurs its own backdrop, but the
    // captions are still drawn by the built-in layer - and the under-layers that carry the blur are not sent in
    // that mode. So this one look really is simplified, and saying so is the honest answer.
    approximated.push('glass captions are not blurred behind when Remotion draws the graphics (STUDIO_GRAPHICS=remotion)');
  }
  const captions: FfPlan['captions'] = p.captionStyle.enabled && p.captions.length ? 'burned in' : 'none';
  const tr = [...new Set(segs.filter((s, i) => s.transition.duration > 0 && !EXACT_TRANSITIONS.has(s.transition.type) && !(i === 0 && s.transition.type === 'fade')).map((s) => s.transition.type))];
  if (tr.length) approximated.push(`${tr.join(', ')} transition${tr.length > 1 ? 's' : ''} → fade from black`);
  const fx = new Set(segs.flatMap((s) => (s.effects ?? []).map((e) => e.type)));
  if (segs.some((s) => s.ramp?.length)) approximated.push('speed ramps play in short constant-speed steps; sound is muted where the speed is not ~1×');
  return {omitted, approximated, captions, graphics};
}

// ---------------------------------------------------------------- small helpers
const n = (v: number) => (Math.round(v * 10000) / 10000).toString();
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
/** path inside a filter-graph option value */
const fpath = (f: string) => f.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
const hex = (c: string | undefined, fallback: string) => (/^#[0-9a-f]{6}$/i.test(c ?? '') ? c! : fallback).replace('#', '0x');

/** Captions of the window as SRT. */
export function buildSrt(p: Project, from = 0, to = Infinity): string {
  const ts = (t: number) => new Date(Math.max(0, t) * 1000).toISOString().slice(11, 23).replace('.', ',');
  return placedCaptions(p)
    .filter((c) => c.end > from && c.start < to)
    .map((c, i) => `${i + 1}\n${ts(c.start - from)} --> ${ts(Math.min(c.end, to) - from)}\n${c.text}\n`)
    .join('\n');
}

/** Piecewise value by timeline intervals as an ffmpeg expression. */
function piecewise(items: {a: number; b: number; v: string}[], otherwise: string, tv = 't'): string {
  let e = otherwise;
  for (const it of [...items].reverse()) e = `if(between(${tv},${n(it.a)},${n(it.b)}),${it.v},${e})`;
  return e;
}
const easeInOut = (x: string) => `if(lt(${x},0.5),4*pow(${x},3),1-pow(-2*${x}+2,3)/2)`;
function atempo(speed: number): string[] {
  const out: string[] = [];
  let s = speed;
  while (s > 2) (out.push('atempo=2'), (s /= 2));
  while (s < 0.5) (out.push('atempo=0.5'), (s /= 0.5));
  if (Math.abs(s - 1) > 1e-4) out.push(`atempo=${n(s)}`);
  return out;
}

// ---------------------------------------------------------------- main track pieces
interface Piece {
  seg: PlacedSegment;
  asset: Asset;
  a: number; // timeline window-clipped
  b: number;
  s0: number; // source
  s1: number;
  speed: number;
  ramp: boolean;
}

/** Cut the main track inside [A, B) into pieces of constant speed. Speed ramps become short steps. */
export function mainPieces(p: Project, A: number, B: number): Piece[] {
  const out: Piece[] = [];
  const minLen = 0.5 / p.fps;
  for (const s of layoutSegments(p)) {
    const a = Math.max(s.start, A);
    const b = Math.min(s.end, B);
    if (b - a < minLen) continue;
    const asset = p.assets.find((x) => x.id === s.assetId);
    if (!asset) continue;
    const src = (t: number) => segLocalToSrc(s, t - s.start);
    if (s.ramp?.length) {
      const steps = Math.max(1, Math.min(40, Math.floor((b - a) / (3 / p.fps))));
      for (let k = 0; k < steps; k++) {
        const t = a + ((b - a) * k) / steps;
        const e = k === steps - 1 ? b : a + ((b - a) * (k + 1)) / steps;
        const s0 = src(t);
        const s1 = src(e);
        out.push({seg: s, asset, a: t, b: e, s0, s1, speed: Math.max(0.05, (s1 - s0) / (e - t)), ramp: true});
      }
    } else {
      out.push({seg: s, asset, a, b, s0: src(a), s1: src(b), speed: speedOf(s), ramp: false});
    }
  }
  return out;
}

interface Run {
  asset: Asset;
  pieces: Piece[];
}
/** Join neighbouring pieces that can be read from one input with select (same clip, forward, normal speed, same look). */
function runsOf(p: Project, pieces: Piece[]): Run[] {
  const key = (x: Piece) => JSON.stringify([x.asset.id, x.seg.color ?? null, x.seg.lut ?? p.lut ?? null, x.seg.focusX, x.seg.focusY, x.seg.volume]);
  const runs: Run[] = [];
  for (const pc of pieces) {
    const last = runs[runs.length - 1];
    const prev = last?.pieces[last.pieces.length - 1];
    // a clip that opens with a transition starts a new run: the transition is drawn onto the run's own stream
    const opensTransition = XFADE[pc.seg.transition.type] && pc.seg.transition.duration > 0 && Math.abs(pc.a - pc.seg.start) < 1e-3;
    const joinable = pc.asset.kind === 'video' && !pc.ramp && pc.speed === 1 && !opensTransition;
    if (last && prev && joinable && !prev.ramp && prev.speed === 1 && key(prev) === key(pc) && pc.s0 >= prev.s1 - 1e-3) last.pieces.push(pc);
    else runs.push({asset: pc.asset, pieces: [pc]});
  }
  return runs;
}

// ---------------------------------------------------------------- graph
export interface GraphFiles {
  lutDir: string;
  logo?: string;
  /** transparent graphics clips from the optional Remotion renderer (Lottie, or all graphics with STUDIO_GRAPHICS=remotion), times relative to the window start */
  gfx: {file: string; start: number; end: number}[];
  /** the built-in overlay layer arrives as raw RGBA frames on stdin; ffmpeg blends it inside these timeline intervals */
  canvas?: {
    intervals: {a: number; b: number}[];
    /**
     * Layers that go UNDER the picture, stacked below the graphics in the same piped frame: 'blur' marks where a
     * glass panel sits, 'multiply' carries the highlighter. Empty for an ordinary edit, which then pays nothing.
     */
    unders?: {kind: UnderPass; intervals: {a: number; b: number}[]}[];
  };
  /** rounded-corner masks (PNG) of video picture-in-picture overlays, by overlay id */
  pipMasks?: Map<string, string>;
}

/** Build the ffmpeg inputs and filter graph for the timeline window [A, B). */
export function buildGraph(p: Project, A: number, B: number, files: GraphFiles, opts: {still?: boolean; scale?: number; normalizeAudio?: boolean; caps: FfCaps}) {
  const W = p.width;
  const H = p.height;
  const FPS = p.fps;
  const D = Math.max(1 / FPS, B - A);
  const u = Math.min(W, H) / 1080;
  const inputs: string[][] = [];
  const add = (...args: string[]) => (inputs.push(args), inputs.length - 1);
  const graph: string[] = [];
  const withAudio = !opts.still;
  const T = (x: number) => x - A; // timeline → window time

  // zooms need a bigger frame to stay sharp (zoompan crops it and scales down to W×H)
  const segs = layoutSegments(p);
  const zooms = placedZooms(p).filter((z) => z.end > A && z.start < B);
  const zoomFx = segs.filter((s) => s.end > A && s.start < B).flatMap((s) => (s.effects ?? []).filter((e) => e.type === 'punch' || e.type === 'kenburns').map((e) => ({s, e})));
  // shake moves the picture inside a slightly larger frame, so it needs the same bigger render frame as a zoom
  const shakeFx = segs.filter((s) => s.end > A && s.start < B).flatMap((s) => (s.effects ?? []).filter((e) => e.type === 'shake').map((e) => ({s, e})));
  const zooming = zooms.length > 0 || zoomFx.length > 0 || shakeFx.length > 0;
  const pieces = mainPieces(p, A, B);
  const srcShort = Math.max(0, ...pieces.map((x) => Math.min(x.asset.width || 0, x.asset.height || 0)));
  const ss = zooming ? Math.min(2, Math.max(1, srcShort / Math.min(W, H))) : 1;
  const RW = even(W * ss);
  const RH = even(H * ss);

  // ---- main track
  const runs = runsOf(p, pieces);
  const parts: string[] = [];
  runs.forEach((r, ri) => {
    const seg0 = r.pieces[0].seg;
    const xf = XFADE[seg0.transition.type];
    // When the render window opens in the middle of a transition - a single frame, or a partial export - the frames
    // the transition starts from are before the window. Reach back for them and cut the extra off after the xfade,
    // or a frame rendered on its own would show the finished clip while the export shows it still moving in.
    const lead = xf && seg0.transition.duration > 0 && r.pieces[0].a > seg0.start + 1e-3 && r.pieces[0].a < seg0.start + seg0.transition.duration ? Math.min(r.pieces[0].a - seg0.start, r.pieces[0].s0 / Math.max(0.01, r.pieces[0].speed)) : 0;
    const pcs: Piece[] = lead > 0 ? [{...r.pieces[0], a: r.pieces[0].a - lead, s0: r.pieces[0].s0 - lead * r.pieces[0].speed}, ...r.pieces.slice(1)] : r.pieces;
    const first = pcs[0];
    const seg = first.seg;
    const dur = pcs.reduce((x, pc) => x + (pc.b - pc.a), 0);
    const v: string[] = [];
    let vin: number;
    let S = 0;
    if (r.asset.kind === 'image') {
      vin = add('-loop', '1', '-framerate', String(FPS), '-t', n(dur + 0.5), '-i', r.asset.path);
      v.push(`[${vin}:v]fps=${FPS}`);
    } else {
      S = Math.max(0, Math.min(...pcs.map((pc) => pc.s0)));
      const len = Math.max(...pcs.map((pc) => pc.s1)) - S + 0.2;
      vin = add('-ss', n(S), '-t', n(len), '-i', r.asset.path);
      if (pcs.length > 1) {
        const keep = pcs.map((pc) => `between(t,${n(pc.s0 - S)},${n(pc.s1 - S - 1e-4)})`).join('+');
        v.push(`[${vin}:v]select='${keep}',setpts=N/FRAME_RATE/TB,fps=${FPS}`);
      } else {
        v.push(`[${vin}:v]trim=start=${n(first.s0 - S)}:end=${n(first.s1 - S)},setpts=(PTS-STARTPTS)/${n(first.speed)},fps=${FPS}`);
      }
    }
    // Cover the frame around the focus point (reframe). This is CSS `object-fit: cover; object-position`, the same
    // maths the previews use: scale so the frame fits inside the picture, then divide the leftover width by focusX.
    v.push(`scale=${RW}:${RH}:force_original_aspect_ratio=increase,crop=${RW}:${RH}:x='(iw-ow)*${n(seg.focusX)}':y='(ih-oh)*${n(seg.focusY)}',setsar=1,format=gbrp`);
    v.push(...colorFilters(p, seg, files.lutDir, `r${ri}`));
    // a transition that opens this run: xfade it in from a black source exactly as long as the transition, so the
    // run keeps its length and nothing further down the timeline moves
    const td = xf && Math.abs(first.a - seg.start) < 1e-3 ? Math.min(seg.transition.duration, dur - 1 / FPS) : 0;
    const out = td > 0 ? `x${ri}` : `v${ri}`;
    v.push(`format=yuv444p,tpad=stop_mode=clone:stop_duration=1,trim=duration=${n(dur)},setpts=PTS-STARTPTS,setsar=1[${out}]`);
    graph.push(v.join(','));
    if (td > 0) {
      graph.push(`color=c=black:s=${RW}x${RH}:r=${FPS}:d=${n(td)},format=yuv444p,setsar=1[b${ri}]`);
      const cut = lead > 0 ? `,trim=start=${n(lead)},setpts=PTS-STARTPTS` : '';
      graph.push(`[b${ri}][${out}]xfade=transition=${xf}:duration=${n(td)}:offset=0,format=yuv444p${cut}[v${ri}]`);
    }
    parts.push(`[v${ri}]`);
    if (!withAudio) return;
    const a: string[] = [];
    const hasAudio = r.asset.kind === 'video' && r.asset.hasAudio && seg.volume > 0 && !(first.ramp && Math.abs(first.speed - 1) > 0.12);
    if (hasAudio) {
      const ain = r.asset.cleanAudio ? add('-ss', n(S), '-t', n(Math.max(...pcs.map((pc) => pc.s1)) - S + 0.2), '-i', r.asset.cleanAudio) : vin;
      if (pcs.length > 1) a.push(`[${ain}:a]aselect='${pcs.map((pc) => `between(t,${n(pc.s0 - S)},${n(pc.s1 - S - 1e-4)})`).join('+')}',asetpts=N/SR/TB`);
      else a.push(`[${ain}:a]atrim=start=${n(first.s0 - S)}:end=${n(first.s1 - S)},asetpts=PTS-STARTPTS`, ...atempo(first.speed));
      a.push(`aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${n(seg.volume)}`);
    } else {
      a.push('anullsrc=r=48000:cl=stereo');
    }
    a.push(`apad,atrim=0:${n(dur)},asetpts=PTS-STARTPTS[a${ri}]`);
    graph.push(a.join(','));
    parts.push(`[a${ri}]`);
  });
  const mainLen = pieces.reduce((x, pc) => x + (pc.b - pc.a), 0);
  let vl = 'vmain';
  if (runs.length === 0) {
    graph.push(`color=c=black:s=${RW}x${RH}:r=${FPS}:d=${n(D)},format=yuv444p[vmain]`);
    if (withAudio) graph.push(`anullsrc=r=48000:cl=stereo,atrim=0:${n(D)}[amain]`);
  } else {
    const pad = Math.max(0, D - mainLen);
    if (runs.length === 1) {
      graph.push(`[v0]${pad > 1e-3 ? `tpad=stop_mode=add:stop_duration=${n(pad)}:color=black` : 'null'}[vmain]`);
      if (withAudio) graph.push(`[a0]apad,atrim=0:${n(D)}[amain]`);
    } else {
      graph.push(`${parts.join('')}concat=n=${runs.length}:v=1:a=${withAudio ? 1 : 0}[vcat]${withAudio ? '[acat]' : ''}`);
      graph.push(`[vcat]${pad > 1e-3 ? `tpad=stop_mode=add:stop_duration=${n(pad)}:color=black` : 'null'}[vmain]`);
      if (withAudio) graph.push(`[acat]apad,atrim=0:${n(D)}[amain]`);
    }
  }

  // ---- timeline filters
  const v: string[] = [];
  if (zooming) {
    const zs: string[] = [];
    const zx: {a: number; b: number; v: string}[] = [];
    const zy: {a: number; b: number; v: string}[] = [];
    for (const z of zooms) {
      const r = Math.max(0.001, Math.min(z.ease, (z.end - z.start) / 2));
      const kin = easeInOut(`clip((it-${n(T(z.start))})/${n(r)},0,1)`);
      const kout = easeInOut(`clip((${n(T(z.end))}-it)/${n(r)},0,1)`);
      zs.push(`between(it,${n(T(z.start))},${n(T(z.end))})*${n(z.scale - 1)}*min(${kin},${kout})`);
      zx.push({a: T(z.start), b: T(z.end), v: n(z.x)});
      zy.push({a: T(z.start), b: T(z.end), v: n(z.y)});
    }
    for (const {s, e} of zoomFx) {
      if (e.type === 'punch') zs.push(`between(it,${n(T(s.start))},${n(T(s.end))})*${n(0.25 * e.amount)}`);
      else zs.push(`between(it,${n(T(s.start))},${n(T(s.end))})*${n(0.18 * e.amount)}*(it-${n(T(s.start))})/${n(Math.max(0.1, s.end - s.start))}`);
    }
    // Shake adds to the zoom and to the offsets instead of taking a slot in the piecewise list, so a clip can be
    // shaken and zoomed at once; outside its own clip every term below is multiplied by zero.
    const sx: string[] = [];
    const sy: string[] = [];
    for (const {s, e} of shakeFx) {
      const win = `between(it,${n(T(s.start))},${n(T(s.end))})`;
      zs.push(`${win}*${n(SHAKE_HEADROOM * e.amount)}`);
      // the wave follows the TIMELINE second, not the second inside this render window: a single frame or a
      // windowed re-render must land on the same offset as the full export
      const tt = `(it+${n(A)})`;
      sx.push(`${win}*${shakeExpr(tt, e.amount, 'x')}`);
      sy.push(`${win}*${shakeExpr(tt, e.amount, 'y')}`);
    }
    // the offset is a fraction of the width; divide by the travel the zoom leaves us so it lands in real pixels
    const off = (terms: string[]) => (terms.length ? `+(${terms.join('+')})*iw/(iw-iw/zoom)` : '');
    const zexpr = zs.length ? `1+${zs.join('+')}` : '1';
    // zoompan: a region iw/zoom × ih/zoom anchored so the zoom point stays put, scaled to W×H
    v.push(`zoompan=z='${zexpr}':x='(${piecewise(zx, '0.5', 'it')}${off(sx)})*(iw-iw/zoom)':y='(${piecewise(zy, '0.5', 'it')}${off(sy)})*(ih-ih/zoom)':d=1:s=${W}x${H}:fps=${FPS}`);
  } else if (RW !== W || RH !== H) v.push(`scale=${W}:${H}`);

  // effects, on the timeline span of their clip
  for (const s of segs) {
    if (s.end <= A || s.start >= B) continue;
    const en = `enable='between(t,${n(T(s.start))},${n(T(s.end))})'`;
    for (const e of s.effects ?? []) {
      const k = e.amount;
      if (e.type === 'bw') v.push(`hue=s=${n(1 - k)}:${en}`);
      if (e.type === 'sepia') v.push(`colorchannelmixer=rr=${n(1 - 0.607 * k)}:rg=${n(0.769 * k)}:rb=${n(0.189 * k)}:gr=${n(0.349 * k)}:gg=${n(1 - 0.314 * k)}:gb=${n(0.168 * k)}:br=${n(0.272 * k)}:bg=${n(0.534 * k)}:bb=${n(1 - 0.869 * k)}:${en}`);
      if (e.type === 'blur') v.push(`gblur=sigma=${n(Math.max(0.1, k * 30 * (W / 1920)))}:${en}`);
      if (e.type === 'grain' || e.type === 'vhs') v.push(`noise=alls=${Math.round(8 + (e.type === 'vhs' ? 18 : 30) * k)}:allf=t:${en}`);
      if (e.type === 'chromatic' || e.type === 'vhs') {
        const d = Math.round(((e.type === 'vhs' ? 4 : 2) + 10 * k) * (W / 1920));
        v.push(`rgbashift=rh=${d}:bh=${-d}:${en}`);
      }
      if (e.type === 'vhs') {
        // The dark scan lines the preview draws in CSS: SCANLINES.on rows out of every SCANLINES.period carry black
        // at SCANLINES.darkest of the amount. Drawn as a one-frame transparent pattern that is looped and laid over
        // the picture - the same arithmetic as darkening each row, but geq runs once instead of on every frame
        // (about four times faster at 1080p). The rows are counted in the output grid, which is the project's own
        // resolution, so they come out the thickness the editor shows.
        const sl = `sl${graph.length}`;
        graph.push(
          `color=c=black@0:s=${W}x${H}:r=${FPS}:d=${n(1 / FPS)},format=yuva420p,` +
            `geq=lum=0:cb=128:cr=128:a='if(lt(mod(Y,${SCANLINES.period}),${SCANLINES.on}),${Math.round(255 * (1 - scanlineKeep(k)))},0)',` +
            `loop=loop=-1:size=1:start=0,setpts=N/${FPS}/TB,setsar=1[${sl}]`,
        );
        v.push(`null[${sl}in];[${sl}in][${sl}]overlay=eof_action=pass:shortest=1:${en}`);
      }
      if (e.type === 'mirror') v.push(`hflip=${en}`);
      if (e.type === 'glow') {
        const g = `gl${v.length}`;
        v.push(`format=gbrp,split[${g}a][${g}b];[${g}b]gblur=sigma=${n((6 + 18 * k) * (W / 1920))}[${g}c];[${g}a][${g}c]blend=all_mode=screen:all_opacity=${n(Math.min(1, 0.4 + 0.5 * k))}:${en}`);
      }
      if (e.type === 'letterbox') {
        const bh = Math.round(H * 0.12 * k);
        v.push(`drawbox=x=0:y=0:w=iw:h=${bh}:color=black:t=fill:${en},drawbox=x=0:y=ih-${bh}:w=iw:h=${bh}:color=black:t=fill:${en}`);
      }
    }
  }
  // transitions in: dip from black (fade, dip and the approximated ones) or from white (flash)
  const dark: string[] = [];
  const light: string[] = [];
  /** the leak transitions in this window: the glow is a sine over each one and nothing in between */
  const leak: {st: number; d: number}[] = [];
  for (const s of segs) {
    const d = s.transition.duration;
    if (s.transition.type === 'none' || XFADE[s.transition.type] || d <= 0 || s.start + d <= A || s.start >= B) continue;
    const k = `between(t,${n(T(s.start))},${n(T(s.start + d))})*(1-(t-${n(T(s.start))})/${n(d)})`;
    (s.transition.type === 'flash' ? light : dark).push(k);
    // a leak dips from black like a fade AND carries its glow on top, brightest halfway through
    if (s.transition.type === 'leak') leak.push({st: T(s.start), d});
  }
  if (dark.length || light.length) v.push(`eq=brightness='${light.length ? light.join('+') : '0'}-(${dark.length ? dark.join('+') : '0'})':eval=frame`);
  if (leak.length) {
    // The glow is generated small and scaled up: it is a smooth gradient, so nothing of it is lost and geq does a
    // sixty-fourth of the work. Premultiplied and screen-blended, so outside the glow it is black and changes no pixel.
    // geq's clock is T, not t; a window can start before 0 when the render window opens mid-transition, so every
    // number is parenthesised (an unbracketed "t--0.5" is not an expression ffmpeg will take).
    const intensity = leak.map((l) => `between(T,(${n(l.st)}),(${n(l.st + l.d)}))*sin(PI*(T-(${n(l.st)}))/(${n(l.d)}))`).join('+');
    const lw = Math.max(16, Math.round(W / 8));
    const lh = Math.max(16, Math.round(H / 8));
    const chans = (['r', 'g', 'b'] as const).map((c) => `${c}='${leakExpr(c, lw, lh, intensity)}'`).join(':');
    graph.push(`color=c=black:s=${lw}x${lh}:r=${FPS}:d=${n(Math.max(0.1, B - A))},format=gbrp,geq=${chans},scale=${W}:${H}:flags=bilinear,setsar=1[leak]`);
    v.push(`format=gbrp[leakin];[leakin][leak]blend=all_mode=screen:shortest=1`);
  }
  if (p.color.vignette > 0) v.push(`vignette=angle=${n(0.25 + p.color.vignette * 0.55)}`);
  graph.push(`[${vl}]${v.length ? v.join(',') : 'null'}[base]`);
  vl = 'base';
  const over = (src: string, x: string, y: string, a: number, b: number) => {
    const next = `o${graph.length}`;
    // the positions can be expressions with commas in them (an animated picture-in-picture), so they are quoted
    graph.push(`[${vl}][${src}]overlay=x='${x}':y='${y}':eof_action=pass:enable='between(t,${n(T(a))},${n(T(b))})'[${next}]`);
    vl = next;
  };
  const fadeAlpha = (d: number, anim?: string) => (anim === 'none' ? '' : `,fade=t=in:st=0:d=${n(Math.min(0.3, d / 3))}:alpha=1,fade=t=out:st=${n(Math.max(0, d - 0.3))}:d=${n(Math.min(0.3, d / 3))}:alpha=1`);
  /** fade in/out of a `full`-second overlay, for a stream that starts `cut` seconds into it and lasts `d` */
  const fadeAlphaWindow = (full: number, cut: number, d: number, anim?: string) => {
    if (anim === 'none') return '';
    const k = Math.min(0.3, full / 3);
    const parts: string[] = [];
    if (cut < k) parts.push(`fade=t=in:st=${n(-cut)}:d=${n(k)}:alpha=1`);
    const outAt = full - 0.3 - cut;
    if (outAt < d) parts.push(`fade=t=out:st=${n(Math.max(0, outAt))}:d=${n(k)}:alpha=1`);
    return parts.length ? `,${parts.join(',')}` : '';
  };
  const inWindow = (o: Overlay) => o.end > A && o.start < B;
  const extraAudio: string[] = [];

  const byRemotion = graphicsBy(opts.caps) === 'remotion';
  // ---- B-roll and video picture-in-picture (pictures, and the frames of video pictures, are on the canvas layer)
  if (!byRemotion) {
    // B-roll first, then video pictures: a picture-in-picture stays on top of B-roll, under its canvas frame
    const media = p.overlays.filter((x) => (x.type === 'broll' || isVideoPip(p, x)) && inWindow(x)).sort((x, y) => (x.type === 'broll' ? 0 : 1) - (y.type === 'broll' ? 0 : 1));
    for (const o of media) {
      const asset = p.assets.find((x) => x.id === o.assetId);
      if (!asset || asset.kind === 'audio' || asset.kind === 'lottie') continue;
      const cut = Math.max(0, A - o.start); // seconds of the overlay before the window
      const d = Math.min(o.end, B) - Math.max(o.start, A);
      const full = o.end - o.start;
      // A window that opens inside the overlay's fade-in - a single frame for an agent, a partial export - used to
      // ask ffmpeg to start a fade at a negative second, which ffmpeg refuses outright. Decode from where the fade
      // begins instead and drop the extra afterwards, so the frame is the one the full export would have drawn.
      const anim0 = o.animation ?? 'fade';
      const back = anim0 === 'none' ? 0 : Math.min(cut, Math.min(0.3, full / 3));
      const cut2 = cut - back;
      const i = asset.kind === 'image' ? add('-loop', '1', '-framerate', String(FPS), '-t', n(full), '-i', asset.path) : add('-ss', n((o.in ?? 0) + cut2), '-t', n(d + back + 0.2), '-i', asset.path);
      const trimImg = asset.kind === 'image' ? `,trim=start=${n(cut)},setpts=PTS-STARTPTS` : '';
      const dropBack = back > 0 ? `,trim=start=${n(back)},setpts=PTS-STARTPTS` : '';
      const label = `pic${i}`;
      if (o.type === 'broll') {
        const size = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
        // fades are computed on the full overlay, then the part before the window is dropped
        graph.push(`[${i}:v]fps=${FPS}:start_time=0,${size},setsar=1,format=rgba${asset.kind === 'image' ? fadeAlpha(full, anim0) + trimImg : fadeAlphaWindow(full, cut2, d + back, anim0) + dropBack},setpts=PTS+${n(Math.max(0, T(o.start)))}/TB[${label}]`);
        over(label, '0', '0', o.start, o.end);
      } else {
        const b = pipBox(o, W, H, u, {width: asset.width, height: asset.height});
        const pw = even(b.w);
        const ph = even(b.h);
        const mask = files.pipMasks?.get(o.id);
        let v = `[${i}:v]fps=${FPS}:start_time=0,scale=${pw}:${ph}:force_original_aspect_ratio=increase,crop=${pw}:${ph},setsar=1,format=rgba`;
        if (mask) {
          const mi = add('-loop', '1', '-framerate', String(FPS), '-t', n(d + 0.2), '-i', mask);
          graph.push(`[${mi}:v]format=gray,scale=${pw}:${ph}[pm${i}]`);
          v = `${v}[pv${i}];[pv${i}][pm${i}]alphamerge`;
        }
        // The same movement the canvas gives this picture's frame (drawPip): rotate about the middle, slide across
        // its own width, then scale - all about the box's centre, which is why the overlay below positions by the
        // current size `w`/`h` rather than by a fixed corner.
        const anim = o.animation ?? 'fade';
        const rot = ((o.rotation ?? 0) * Math.PI) / 180;
        // inside this stream the clock starts where ffmpeg was told to seek, so the overlay's own time is t + cut
        const sIn = springExpr(`(t+${n(cut2)})`, FPS, PIP_SPRING);
        if (rot) v = `${v},rotate=${n(rot)}:ow='rotw(${n(rot)})':oh='roth(${n(rot)})':c=none`;
        // The fade goes BEFORE the pop, never after it. A popping picture changes size every frame, and since
        // ffmpeg 9.1 `fade` refuses a frame whose size changed under it ("Frame size or format changed without
        // filter graph reinitialization"), which killed the whole export rather than one overlay. Fading first is
        // the same picture: alpha is per-pixel, so it scales with the frame.
        v = `${v}${fadeAlphaWindow(full, cut2, d + back, anim === 'none' ? 'none' : 'fade')}`;
        if (anim === 'pop') v = `${v},scale=w='max(2,iw*(0.6+0.4*${sIn}))':h='max(2,ih*(0.6+0.4*${sIn}))':eval=frame`;
        graph.push(`${v}${dropBack},setpts=PTS+${n(Math.max(0, T(o.start)))}/TB[${label}]`);
        // in the overlay the clock is the window's, so the overlay's own time is t - its start
        const sOut = springExpr(`(t-${n(Math.max(0, T(o.start)))})`, FPS, PIP_SPRING);
        const slide = anim === 'slide' ? `(1-${sOut})*-1.2*${n(b.w)}` : '0';
        const cx = `${n(b.x + b.w / 2)}+(${slide})*${n(Math.cos(rot))}`;
        const cy = `${n(b.y + b.h / 2)}+(${slide})*${n(Math.sin(rot))}`;
        over(label, `(${cx})-w/2`, `(${cy})-h/2`, o.start, o.end);
      }
      if (withAudio && asset.kind === 'video' && asset.hasAudio && o.muted === false) {
        graph.push(`[${i}:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${n(d)},adelay=${Math.round(Math.max(0, T(o.start)) * 1000)}:all=1[bra${i}]`);
        extraAudio.push(`[bra${i}]`);
      }
    }
  }
  // ---- graphics from the optional Remotion renderer (all graphics with STUDIO_GRAPHICS=remotion, else only Lottie)
  for (const g of files.gfx) {
    const i = add('-itsoffset', n(g.start), '-i', g.file);
    over(`${i}:v`, '0', '0', g.start + A, g.end + A);
  }
  // ---- progress bars (when Remotion draws the graphics: its overlay layer leaves them to ffmpeg)
  if (byRemotion) {
    for (const o of p.overlays.filter((x) => x.type === 'progress' && inWindow(x))) {
      const bh = Math.max(2, Math.round((o.size ?? 10) * u));
      const top = (o.y ?? 1) < 0.5;
      const i = add('-f', 'lavfi', '-i', `color=c=${hex(o.color ?? p.brand.secondary, '#ffd400')}:s=${W}x${bh}:r=${FPS}:d=${n(D)}`);
      const yb = top ? 0 : H - bh;
      const nl = `pb${i}`;
      graph.push(`[${vl}]drawbox=x=0:y=${yb}:w=iw:h=${bh}:color=white@0.18:t=fill:enable='between(t,${n(T(o.start))},${n(T(o.end))})'[pbg${i}];[pbg${i}][${i}:v]overlay=x='-w+w*clip((t-${n(T(o.start))})/${n(o.end - o.start)},0,1)':y=${yb}:enable='between(t,${n(T(o.start))},${n(T(o.end))})':shortest=1[${nl}]`);
      vl = nl;
    }
  }
  // ---- the built-in overlay layer: raw RGBA frames on stdin, one per output frame from the window start.
  // The under-layers (glass blur, highlighter) ride in the same frame, stacked below the graphics, so one pipe
  // carries everything and ffmpeg crops them apart.
  if (files.canvas && files.canvas.intervals.length) {
    const unders = files.canvas.unders ?? [];
    const i = add('-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H * (1 + unders.length)}`, '-framerate', String(FPS), '-i', 'pipe:0');
    const when = (iv: {a: number; b: number}[]) => (iv.length && iv.length <= 200 ? `enable='${iv.map((x) => `between(t,${n(T(x.a) - 0.5 / FPS)},${n(T(x.b))})`).join('+')}'` : '');
    let top = `${i}:v`;
    if (unders.length) {
      const parts = [`top${i}`, ...unders.map((_, k) => `un${i}_${k}`)];
      graph.push(`[${i}:v]split=${parts.length}${parts.map((x) => `[sp${x}]`).join('')}`);
      parts.forEach((lab, k) => graph.push(`[sp${lab}]crop=${W}:${H}:0:${H * k},setsar=1[${lab}]`));
      top = parts[0];
      unders.forEach((un, k) => {
        const lab = parts[k + 1];
        const next = `ub${i}_${k}`;
        // Every under-layer is gated to the seconds its graphic is actually on screen. Without that the pen's
        // multiply and the panel's blur would run on every frame of the export to produce the picture unchanged.
        const w = when(un.intervals);
        const g = w ? `:${w}` : '';
        if (un.kind === 'blur') {
          // blur a copy of the picture and let the panel's own shape decide where it shows through
          const sigma = n(Math.max(0.5, GLASS_BLUR * u));
          graph.push(`[${vl}]split=2[gb${i}_${k}a][gb${i}_${k}b]`);
          graph.push(`[gb${i}_${k}b]gblur=sigma=${sigma}${g}[gb${i}_${k}c]`);
          graph.push(`[${lab}]alphaextract[gb${i}_${k}m]`);
          graph.push(`[gb${i}_${k}c][gb${i}_${k}m]alphamerge[gb${i}_${k}d]`);
          graph.push(`[gb${i}_${k}a][gb${i}_${k}d]overlay=x=0:y=0:eof_action=pass:format=auto${g}[${next}]`);
        } else {
          // the marker pen: its colour over white, multiplied into the picture. White changes nothing, so the
          // layer is a no-op wherever the pen is not.
          // both sides must be RGB: blend multiplies plane by plane, and on YUV that multiplies the colour
          // difference channels, which is not a colour operation at all
          const wi = add('-f', 'lavfi', '-i', `color=c=white:s=${W}x${H}:r=${FPS}:d=${n(D)}`);
          graph.push(`[${wi}:v]format=gbrp[mw${i}_${k}]`);
          graph.push(`[mw${i}_${k}][${lab}]overlay=x=0:y=0:eof_action=pass:format=gbrp${g}[ml${i}_${k}]`);
          graph.push(`[${vl}]format=gbrp[mb${i}_${k}]`);
          graph.push(`[mb${i}_${k}][ml${i}_${k}]blend=all_mode=multiply:shortest=1${g}[${next}]`);
        }
        vl = next;
      });
    }
    const en = when(files.canvas.intervals);
    const next = `cv${i}`;
    graph.push(`[${vl}][${top}]overlay=x=0:y=0:eof_action=pass:format=auto${en ? `:${en}` : ''}[${next}]`);
    vl = next;
  }
  // ---- logo
  if (files.logo && p.brand.logoCorner !== 'none') {
    const m = Math.round(40 * u);
    const lh = Math.round(90 * u);
    const i = add('-loop', '1', '-framerate', String(FPS), '-t', n(D), '-i', files.logo);
    const c = p.brand.logoCorner;
    graph.push(`[${i}:v]scale=-2:${lh},format=rgba,colorchannelmixer=aa=0.9[logo]`);
    const next = 'lg';
    graph.push(`[${vl}][logo]overlay=x=${c.includes('l') ? m : `W-w-${m}`}:y=${c.includes('t') ? m : `H-h-${m}`}:eof_action=pass[${next}]`);
    vl = next;
  }
  const sc = opts.scale && opts.scale !== 1 ? `scale=${even(W * opts.scale)}:${even(H * opts.scale)},` : '';
  graph.push(`[${vl}]${sc}format=yuv420p[vout]`);

  // ---- audio: voice + music + sound effects
  let hasAudio = false;
  if (withAudio) {
    const ducked: string[] = [];
    const plain: string[] = [...extraAudio];
    for (const cl of p.audio) {
      const a = p.assets.find((x) => x.id === cl.assetId);
      const L = cl.out - cl.in;
      if (!a || cl.start + L <= A || cl.start >= B) continue;
      const off = Math.max(0, A - cl.start);
      const len = Math.min(L - off, B - Math.max(A, cl.start));
      const i = add('-ss', n(cl.in + off), '-t', n(len + 0.1), '-i', a.path);
      const fi = cl.fadeIn > 0 ? `*min(1,(t+${n(off)})/${n(cl.fadeIn)})` : '';
      const fo = cl.fadeOut > 0 ? `*min(1,max(0,${n(L)}-(t+${n(off)}))/${n(cl.fadeOut)})` : '';
      const ms = Math.round(Math.max(0, T(cl.start)) * 1000);
      graph.push(`[${i}:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${n(len)},volume='${n(cl.volume)}${fi}${fo}':eval=frame,adelay=${ms}:all=1[m${i}]`);
      (cl.duck ? ducked : plain).push(`[m${i}]`);
    }
    let voice = '[amain]';
    if (ducked.length) {
      graph.push(`[amain]asplit=2[vmainA][vsc]`);
      graph.push(`${ducked.join('')}amix=inputs=${ducked.length}:normalize=0[mus]`);
      graph.push(`[mus][vsc]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400:makeup=1[musd]`);
      voice = '[vmainA]';
      plain.push('[musd]');
    }
    const all = [voice, ...plain];
    const norm = opts.normalizeAudio === false ? '' : ',loudnorm=I=-14:TP=-1.5:LRA=11';
    graph.push(`${all.join('')}amix=inputs=${all.length}:normalize=0:duration=first,atrim=0:${n(D)}${norm},aresample=48000[aout]`);
    hasAudio = true;
  }
  return {inputs: inputs.flat(), graph: graph.join(';\n'), hasAudio, duration: D, inputCount: inputs.length};
}

/** LUT + grade for one clip (project grade merged with the clip's own), same maths as the preview. */
function colorFilters(p: Project, seg: PlacedSegment, lutDir: string, tag: string): string[] {
  const v: string[] = [];
  const lut = seg.lut ?? p.lut;
  if (lut && lut.intensity > 0) {
    const f = path.join(lutDir, `${lut.id}.cube`);
    if (fs.existsSync(f)) {
      const lp = fpath(f);
      if (lut.intensity >= 0.999) v.push(`lut3d=file='${lp}':interp=tetrahedral`);
      else v.push(`split[lo${tag}][li${tag}];[li${tag}]lut3d=file='${lp}':interp=tetrahedral[lt${tag}];[lo${tag}][lt${tag}]blend=all_mode=normal:all_opacity=${n(lut.intensity)}`);
    }
  }
  const g = mergeGrade(p.color, seg.color);
  const ex = Math.pow(2, g.exposure);
  const c = g.contrast;
  if (Math.abs(ex * c - 1) > 1e-3 || Math.abs(c - 1) > 1e-3) {
    const f = `clip((val/255*${n(ex * c)}+${n(0.5 - 0.5 * c)})*255,0,255)`;
    v.push(`lutrgb=r='${f}':g='${f}':b='${f}'`);
  }
  const s = g.saturation;
  const t = g.temperature * 0.12;
  const ti = g.tint * 0.08;
  if (Math.abs(s - 1) > 1e-3 || Math.abs(t) > 1e-4 || Math.abs(ti) > 1e-4) {
    const m = [
      [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
      [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
      [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
    ];
    const k = [1 + t + ti / 2, 1 - ti, 1 - t + ti / 2];
    const ch = ['r', 'g', 'b'];
    v.push('colorchannelmixer=' + ch.flatMap((o, i) => ch.map((src, j) => `${o}${src}=${n(m[i][j] * k[i])}`)).join(':'));
  }
  const lgg = (['r', 'g', 'b'] as const).map((k) => `clip(255*(${n(g.gain[k])}*pow(val/255,${n(1 / Math.max(0.1, g.gamma[k]))})+${n(g.lift[k])}),0,255)`);
  if ((['r', 'g', 'b'] as const).some((k) => g.gain[k] !== 1 || g.gamma[k] !== 1 || g.lift[k] !== 0)) v.push(`lutrgb=r='${lgg[0]}':g='${lgg[1]}':b='${lgg[2]}'`);
  return v;
}

// ---------------------------------------------------------------- running ffmpeg
let ffMajor: number | null = null;
/** ffmpeg >= 7 reads an option value from a file with "-/option file"; -filter_complex_script was removed in 7.x/8. */
function filterScriptArgs(file: string): string[] {
  if (ffMajor === null) {
    const m = /ffmpeg version n?(\d+)/.exec(spawnSync(FFMPEG, ['-version'], {encoding: 'utf8'}).stdout ?? '');
    ffMajor = m ? Number(m[1]) : 7;
  }
  return ffMajor >= 7 ? ['-/filter_complex', file] : ['-filter_complex_script', file];
}

/** The capabilities of this installation: is Remotion available, and who should draw the graphics. */
export function ffCaps(remotion: boolean, graphics: 'builtin' | 'remotion' = config.graphics): FfCaps {
  // the Lottie engine is a folder on disk, so this is a cheap check and always current
  return {remotion, graphics, lottie: !!lottieDir()};
}

export interface FfRenderOptions {
  output: string;
  start?: number;
  end?: number;
  scale?: number;
  normalizeAudio?: boolean;
  /** write one JPEG frame (at `start`) instead of a video */
  still?: boolean;
  dataDir: string;
  lutDir: string;
  /** scratch folder (default: STUDIO_TMP) */
  tmpDir?: string;
  caps: FfCaps;
  /** renders overlays of a window with Remotion (only called when caps.remotion; gets a project holding only the overlays it should draw) */
  gfx?: (p: Project, dir: string, items: {a: number; b: number}[], from: number, to: number, onProgress: (k: number) => void) => Promise<{file: string; start: number; end: number}[]>;
}

/** Write the overlay layer's frames to ffmpeg's stdin, waiting when the pipe is full. Stops quietly if ffmpeg closes it. */
async function feedFrames(layer: OverlayLayer, count: number, stdin: Writable, onFrame: (i: number) => void): Promise<void> {
  let closed = false;
  stdin.on('error', () => (closed = true));
  stdin.on('close', () => (closed = true));
  for (let i = 0; i < count && !closed; i++) {
    const ok = stdin.write(layer.frame(i));
    onFrame(i);
    if (!ok && !closed) {
      await new Promise<void>((resolve) => {
        const done = () => {
          stdin.off('drain', done);
          stdin.off('close', done);
          resolve();
        };
        stdin.once('drain', done);
        stdin.once('close', done);
      });
    }
  }
  if (!closed) stdin.end();
}

/** Render a window of the project with ffmpeg. Returns the plan (what was left out / approximated). */
export async function ffmpegRender(p: Project, opts: FfRenderOptions, onProgress: (k: number, stage: string) => void = () => undefined): Promise<FfPlan & {output: string; subtitles?: string}> {
  const plan = planFfmpeg(p, opts.caps);
  const byRemotion = plan.graphics === 'remotion';
  const D = projectDuration(p);
  const A = Math.max(0, Math.min(opts.start ?? 0, D));
  const B = opts.still ? A + 2 / p.fps : Math.min(D, Math.max(A + 1 / p.fps, opts.end ?? D));
  const tmpRoot = opts.tmpDir ?? config.tmpDir;
  fs.mkdirSync(tmpRoot, {recursive: true});
  const tmp = fs.mkdtempSync(path.join(tmpRoot, opts.still ? 'still-' : 'render-'));
  try {
    // ---- optional Remotion: all graphics (STUDIO_GRAPHICS=remotion), or just the Lottie animations
    let gfx: GraphFiles['gfx'] = [];
    if (opts.caps.remotion && opts.gfx) {
      // Remotion's 'overlays' layer draws the overlays of the project it gets, except progress bars (ffmpeg draws those)
      const sub: Project = byRemotion ? p : {...p, overlays: p.overlays.filter((o) => REMOTION_ONLY_TYPES.has(o.type) && !opts.caps.lottie)};
      const items = sub.overlays.filter((o) => o.type !== 'progress').map((o) => ({a: o.start, b: o.end}));
      if (items.some((it) => it.b > A && it.a < B)) {
        onProgress(0.01, 'graphics (Remotion)');
        gfx = await opts.gfx(sub, tmp, items, A, B, (k) => onProgress(0.01 + 0.19 * k, 'graphics (Remotion)'));
      }
    }
    // ---- the built-in overlay layer (all graphics and captions; only captions when Remotion draws the graphics)
    const layer = await OverlayLayer.create(p, A, B, {overlays: !byRemotion, captions: true, lottie: !byRemotion && !!opts.caps.lottie, under: !byRemotion});
    const intervals = layer.hasContent ? layer.intervals() : [];
    const underIv = layer.underIntervals();
    const unders = layer.unders.map((kind, k) => ({kind, intervals: underIv[k]}));
    const pipMasks = new Map<string, string>();
    if (!byRemotion) {
      const u = Math.min(p.width, p.height) / 1080;
      for (const o of p.overlays.filter((x) => isVideoPip(p, x) && x.end > A && x.start < B)) {
        const a = p.assets.find((x) => x.id === o.assetId)!;
        const b = pipBox(o, p.width, p.height, u, {width: a.width, height: a.height});
        if (b.r <= 0) continue;
        const f = path.join(tmp, `mask-${o.id}.png`);
        fs.writeFileSync(f, pipMaskPng(even(b.w), even(b.h), b.r));
        pipMasks.set(o.id, f);
      }
    }
    const logo = p.brand.logoAssetId ? p.assets.find((a) => a.id === p.brand.logoAssetId)?.path : undefined;
    const g = buildGraph(p, A, B, {lutDir: opts.lutDir, logo, gfx, canvas: intervals.length ? {intervals, unders} : undefined, pipMasks}, {still: opts.still, scale: opts.scale, normalizeAudio: opts.normalizeAudio, caps: opts.caps});
    const scriptFile = path.join(tmp, 'graph.txt');
    fs.writeFileSync(scriptFile, g.graph);
    fs.mkdirSync(path.dirname(opts.output), {recursive: true});
    let args: string[];
    if (opts.still) {
      args = ['-y', '-v', 'error', ...g.inputs, ...filterScriptArgs(scriptFile), '-map', '[vout]', '-frames:v', '1', '-q:v', '3', '-update', '1', opts.output];
    } else {
      const vcodec = videoCodecArgs('export', p.width);
      args = ['-y', '-v', 'error', '-nostdin', '-progress', 'pipe:1', ...g.inputs, ...filterScriptArgs(scriptFile), '-map', '[vout]', ...(g.hasAudio ? ['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k'] : []), ...vcodec, '-pix_fmt', 'yuv420p', '-r', String(p.fps), '-movflags', '+faststart', '-t', n(g.duration), opts.output];
    }
    if (intervals.length) args = args.filter((x) => x !== '-nostdin'); // stdin carries the overlay frames
    fs.writeFileSync(path.join(tmp, 'args.json'), JSON.stringify(args)); // for debugging with KEEP_RENDER_TMP=1
    const t0 = Date.now();
    const base = gfx.length ? 0.2 : 0;
    await new Promise<void>((resolve, reject) => {
      const pr = spawn(FFMPEG, args, {stdio: ['pipe', 'pipe', 'pipe']});
      let err = '';
      pr.stdout.on('data', (d: Buffer) => {
        const m = d.toString().match(/out_time_us=(\d+)/g);
        if (m) onProgress(base + (1 - base) * Math.min(1, Number(m[m.length - 1].split('=')[1]) / 1e6 / g.duration), intervals.length ? 'graphics (built-in) + encoding (ffmpeg)' : 'encoding (ffmpeg)');
      });
      pr.stderr.on('data', (d) => (err += d));
      pr.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'ENOENT' ? new Error(`"${FFMPEG}" was not found. Install ffmpeg (npm run doctor) or set FFMPEG in .env.`) : e));
      pr.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err.split('\n').filter((l) => l.trim() && l.length < 400).slice(-8).join(' | ') || err.slice(-1500)}`))));
      if (intervals.length) {
        const frames = Math.ceil(g.duration * p.fps) + 1;
        feedFrames(layer, frames, pr.stdin, () => undefined).catch((e) => {
          err += `\noverlay renderer: ${(e as Error).message}`;
          pr.kill('SIGKILL');
        });
      } else pr.stdin.end();
    });
    if (!opts.still) console.log(`ffmpeg render ${path.basename(opts.output)}: ${((Date.now() - t0) / 1000).toFixed(1)}s for ${g.duration.toFixed(1)}s of video`);
    // captions are burned into the picture; an .srt beside the export is handy for uploading as well
    let subtitles: string | undefined;
    if (!opts.still && plan.captions === 'burned in') {
      const srt = buildSrt(p, A, B);
      if (srt.trim()) {
        subtitles = opts.output.replace(/\.[^./\\]+$/, '') + '.srt';
        fs.writeFileSync(subtitles, srt);
      }
    }
    onProgress(1, 'done');
    return {...plan, output: opts.output, subtitles};
  } finally {
    if (!process.env.KEEP_RENDER_TMP) fs.rmSync(tmp, {recursive: true, force: true});
  }
}

/** Render one frame (JPEG) of the edit with ffmpeg and the built-in overlay renderer: the agents' "eyes". */
export async function ffmpegStill(p: Project, time: number, scale: number, opts: Omit<FfRenderOptions, 'output' | 'still' | 'start' | 'scale' | 'gfx'> & {gfx?: FfRenderOptions['gfx']}): Promise<Buffer> {
  const tmpRoot = opts.tmpDir ?? config.tmpDir;
  fs.mkdirSync(tmpRoot, {recursive: true});
  const file = path.join(tmpRoot, `frame-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`);
  const D = projectDuration(p);
  try {
    await ffmpegRender(p, {...opts, output: file, still: true, start: Math.max(0, Math.min(time, D - 1 / p.fps)), scale});
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(file, {force: true});
  }
}
