// The built-in overlay renderer (server side): draws the graphics and captions of a timeline window frame by frame
// on a canvas and hands out raw RGBA frames, which the ffmpeg renderer reads from a pipe and lays over the picture.
// No browser, no React, no paid dependency: the canvas is @napi-rs/canvas (MIT; Skia with HarfBuzz text shaping).
// The drawing code itself lives in shared/overlay and is the same code the editor's built-in preview runs.
//
// Zoom, Ken Burns, blur, grain, transitions, speed and colour stay in ffmpeg (server/ffrender.ts). Lottie is not
// drawn here: it needs the optional Remotion renderer.
import {createCanvas, loadImage, Path2D as NapiPath2D, type Image} from '@napi-rs/canvas';
import type {Project} from '../../shared/types';
import {drawLayerFrame, layerItems, underIntervals, underPasses, type LayerItems, type LayerScope} from '../../shared/overlay/frame';
import {platform} from '../../shared/overlay/fontcss';
import type {Ctx} from '../../shared/overlay/text';
import type {Env, Picture, UnderPass} from '../../shared/overlay/graphics';
import {createMuted, type Muted} from '../../shared/overlay/mute';
import {registerFonts} from './fonts';
import {loadLottie, type LottiePlayer} from './lottie';

platform.Path2D = NapiPath2D as unknown as typeof Path2D;

export {BUILTIN_TYPES, REMOTION_ONLY_TYPES, isVideoPip, type LayerScope} from '../../shared/overlay/frame';

export class OverlayLayer {
  readonly W: number;
  readonly H: number;
  readonly fps: number;
  private readonly canvas;
  private readonly env: Env;
  private readonly items: LayerItems;
  private readonly empty: Buffer;
  /** the under-layers this window needs, in the order they are stacked into the piped frame */
  readonly unders: UnderPass[];
  /** mutes the canvas while an under-pass is drawn, so only the shape that belongs on that layer reaches pixels */
  private readonly muted: Muted | undefined;
  /** cached underIntervals(), so frame() does not recompute them 30 times a second */
  private underIv: {a: number; b: number}[][] | undefined;

  private constructor(
    private readonly p: Project,
    readonly A: number,
    readonly B: number,
    scope: LayerScope,
    images: Map<string, Picture>,
    private readonly lotties: Map<string, LottiePlayer> = new Map(),
  ) {
    this.W = p.width;
    this.H = p.height;
    this.fps = p.fps;
    this.canvas = createCanvas(this.W, this.H);
    const ctx = this.canvas.getContext('2d') as unknown as Ctx;
    this.items = layerItems(p, A, B, scope);
    this.unders = scope.under ? underPasses(p, this.items) : [];
    // During an under-pass the canvas is muted: every paint is a no-op until the one shape that belongs on that
    // layer asks for it. That way the whole normal drawing code can run - transforms, layout, fonts and all - and
    // only the glass panel or the marker pen reaches the pixels.
    this.muted = this.unders.length ? createMuted(ctx) : undefined;
    this.env = {ctx: this.muted?.ctx ?? ctx, W: this.W, H: this.H, u: Math.min(this.W, this.H) / 1080, fps: p.fps, brand: p.brand, images, lotties, paint: (f) => (this.muted ? this.muted.paint(f) : f())};
    this.empty = Buffer.alloc(this.W * this.H * 4);
  }

  /** Prepare a layer for the timeline window [A, B): registers the fonts and decodes the pictures it shows. */
  static async create(p: Project, A: number, B: number, scope: LayerScope = {overlays: true, captions: true}): Promise<OverlayLayer> {
    registerFonts();
    const images = new Map<string, Picture>();
    if (scope.overlays) {
      for (const o of p.overlays) {
        if (o.type !== 'image' || !o.assetId || o.end <= A || o.start >= B || images.has(o.assetId)) continue;
        const a = p.assets.find((x) => x.id === o.assetId);
        if (a?.kind !== 'image') continue;
        try {
          images.set(a.id, (await loadImage(a.path)) as Image as unknown as Picture);
        } catch (e) {
          console.warn(`picture ${a.name} could not be decoded: ${(e as Error).message}`);
        }
      }
    }
    // Lottie animations, when the optional engine is installed. A file Skottie will not read is reported here and
    // left out, which is what the export note then says, rather than failing the whole render.
    const lotties = new Map<string, LottiePlayer>();
    if (scope.lottie) {
      for (const o of p.overlays) {
        if (o.type !== 'lottie' || !o.assetId || o.end <= A || o.start >= B || lotties.has(o.assetId)) continue;
        const a = p.assets.find((x) => x.id === o.assetId);
        if (a?.kind !== 'lottie') continue;
        try {
          const pl = await loadLottie(a.path);
          if (pl) lotties.set(a.id, pl);
        } catch (e) {
          console.warn(`Lottie ${a.name} could not be read: ${(e as Error).message}`);
        }
      }
    }
    return new OverlayLayer(p, A, B, scope, images, lotties);
  }

  /** Where each under-layer has something in it, in the same order as `unders`. */
  underIntervals(): {a: number; b: number}[][] {
    return this.unders.map((k) => underIntervals(this.p, this.items, k).map((x) => ({a: Math.max(this.A, x.a), b: Math.min(this.B, x.b)})));
  }

  /** Is there anything to draw at all? */
  get hasContent() {
    return this.items.overlays.length > 0 || this.items.captions.length > 0;
  }

  /** Timeline intervals in which something is drawn (merged). ffmpeg blends the layer only inside them. */
  intervals(): {a: number; b: number}[] {
    const all = [...this.items.overlays.map((o) => ({a: o.start, b: o.end})), ...this.items.captions.map((c) => ({a: c.start, b: c.end}))]
      .map((x) => ({a: Math.max(this.A, x.a), b: Math.min(this.B, x.b)}))
      .sort((x, y) => x.a - y.a);
    const out: {a: number; b: number}[] = [];
    for (const it of all) {
      const last = out[out.length - 1];
      if (last && it.a <= last.b + 1 / this.fps) last.b = Math.max(last.b, it.b);
      else out.push({...it});
    }
    return out;
  }

  /** Draw the frame at timeline time `t`. Returns false when nothing is on screen. */
  draw(t: number, under?: UnderPass): boolean {
    const {ctx} = this.env;
    this.env.under = under;
    this.env.hasUnder = this.unders.length > 0;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // clearRect is itself a muted method, so the canvas must still be painting here: the clear has to come before
    // setPainting(false), or nothing is wiped between passes and each layer keeps the one before it.
    ctx.clearRect(0, 0, this.W, this.H);
    this.muted?.setPainting(!under);
    try {
      return drawLayerFrame(this.env, this.p, this.items, t);
    } finally {
      this.muted?.setPainting(true);
    }
  }

  /**
   * The canvas as raw RGBA (straight alpha). getImageData hands back a fresh array every call, so this is a view
   * over memory nobody else holds: no copy is needed, and the frame is written to ffmpeg's stdin as it is.
   */
  private pixels(): Buffer {
    const d = this.env.ctx.getImageData(0, 0, this.W, this.H).data;
    return Buffer.from(d.buffer, d.byteOffset, d.byteLength);
  }

  /** The canvas as raw RGBA, copied straight into one band of a stacked frame. */
  private pixelsInto(dst: Buffer, at: number): void {
    const d = this.env.ctx.getImageData(0, 0, this.W, this.H).data;
    Buffer.from(d.buffer, d.byteOffset, d.byteLength).copy(dst, at);
  }

  /**
   * Frame `i` of the window (frame 0 is at A), as raw RGBA: the graphics layer, and under it one full frame for
   * each under-layer, stacked top to bottom. One pipe carries them all, so the renderer crops them apart instead
   * of opening a file descriptor for each.
   */
  frame(i: number): Buffer {
    const t = this.A + i / this.fps;
    if (!this.unders.length) return this.draw(t) ? this.pixels() : this.empty;
    // One allocation for the whole stack, each band copied in once. A fresh buffer per frame rather than a reused
    // one on purpose: stdin.write may still hold the previous frame when it returns, so overwriting it would
    // corrupt what ffmpeg has not read yet.
    const band = this.W * this.H * 4;
    const dst = Buffer.alloc(band * (1 + this.unders.length));
    if (this.draw(t)) this.pixelsInto(dst, 0);
    const iv = (this.underIv ??= this.underIntervals());
    this.unders.forEach((k, j) => {
      // Drawing an under-layer costs a whole extra canvas pass, so only the frames its graphic is actually on
      // screen for pay it. Outside that the band stays zeroed, which is what an empty layer looks like.
      const on = iv[j].some((x) => t >= x.a - 0.5 / this.fps && t <= x.b);
      if (on && this.draw(t, k)) this.pixelsInto(dst, band * (j + 1));
    });
    return dst;
  }

  /** Let go of the Lottie engine's surfaces; the layer cannot be drawn after this. */
  close() {
    for (const pl of this.lotties.values()) pl.close();
    this.lotties.clear();
  }

  /** PNG of the frame at timeline time `t` (tests, debugging, the gallery script). */
  png(t: number): Buffer {
    this.draw(t);
    return this.canvas.toBuffer('image/png');
  }
}

/** A rounded-rectangle mask (white inside, black outside) for a video picture-in-picture, as PNG. */
export function pipMaskPng(w: number, h: number, r: number): Buffer {
  const c = createCanvas(Math.max(2, Math.round(w)), Math.max(2, Math.round(h)));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.roundRect(0, 0, c.width, c.height, Math.min(r, c.width / 2, c.height / 2));
  ctx.fill();
  return c.toBuffer('image/png');
}
