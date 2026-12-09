// One frame of the built-in overlay layer: which overlays and captions are drawn, in which order, at time t.
// Shared by the export (server/overlay, @napi-rs/canvas) and the editor's built-in preview (a browser canvas), so
// both show the same graphics.
import type {Overlay, Project} from '../types';
import {placedCaptions, type PlacedCaption} from '../timeline';
import {drawCaption} from './captions';
import {drawComment, drawCounter, drawCover, drawGrowth, drawIcons, drawKinetic, drawLottie, drawNetwork, drawPip, drawPost, drawProgress, drawShape, drawStat, drawSubscribe, drawTextGraphic, type Env, type UnderPass} from './graphics';

/** Overlay types the built-in renderer draws (everything except B-roll, which ffmpeg composites, and Lottie). */
export const BUILTIN_TYPES = new Set<Overlay['type']>(['title', 'lowerThird', 'text', 'kinetic', 'shape', 'progress', 'counter', 'subscribe', 'stat', 'comment', 'post', 'icons', 'network', 'growth', 'image']);

/**
 * Overlay types the built-in renderer draws only when the optional Lottie engine is installed (Skottie, inside
 * canvaskit-wasm), and which the optional Remotion renderer can draw instead. With neither, they are reported as
 * left out rather than drawn wrong.
 */
export const REMOTION_ONLY_TYPES = new Set<Overlay['type']>(['lottie']);

/** What the layer should draw. */
export interface LayerScope {
  /** draw the overlays (else only captions: used when the optional Remotion renderer draws the graphics) */
  overlays: boolean;
  /** draw the captions */
  captions: boolean;
  /** also draw Lottie overlays (only when the optional Lottie engine is there to draw them) */
  lottie?: boolean;
  /**
   * Draw the under-layers (glass blur, highlighter multiply) as well. Off for a preview or a PNG, where there is
   * no picture underneath for them to change.
   */
  under?: boolean;
}

export interface LayerItems {
  overlays: Overlay[];
  captions: PlacedCaption[];
}

/** Is this picture-in-picture overlay a video? (the video itself is composited by ffmpeg / a <video>; the canvas draws its frame) */
export const isVideoPip = (p: Project, o: Overlay) => o.type === 'image' && p.assets.find((a) => a.id === o.assetId)?.kind === 'video';

/** Draw order as in the editor: pictures, then shapes / progress / counters / buttons, then text and cards. */
const LEVEL: Partial<Record<Overlay['type'], number>> = {image: 0, shape: 1, progress: 1, counter: 1, subscribe: 1};

/** The overlays and captions of the timeline window [A, B), in drawing order. */
export function layerItems(p: Project, A: number, B: number, scope: LayerScope = {overlays: true, captions: true}): LayerItems {
  const overlays = scope.overlays
    ? p.overlays
        .map((o, i) => ({o, i}))
        .filter(({o}) => (BUILTIN_TYPES.has(o.type) || (scope.lottie && REMOTION_ONLY_TYPES.has(o.type))) && o.end > A && o.start < B)
        .sort((x, y) => (LEVEL[x.o.type] ?? 2) - (LEVEL[y.o.type] ?? 2) || x.i - y.i)
        .map((x) => x.o)
    : [];
  const captions = scope.captions && p.captionStyle.enabled ? placedCaptions(p).filter((c) => c.end > A && c.start < B) : [];
  return {overlays, captions};
}

/**
 * Draw everything that is on screen at timeline time `t` (the canvas must already be cleared).
 * Overlays use frame-exact local time like the Remotion compositions. Returns false when nothing was drawn.
 */
export function drawLayerFrame(env: Env, p: Project, items: LayerItems, t: number): boolean {
  const {ctx, fps} = env;
  const frame = Math.round(t * fps);
  let any = false;
  for (const o of items.overlays) {
    const f0 = Math.round(o.start * fps);
    const f1 = Math.round(o.end * fps);
    if (frame < f0 || frame >= f1) continue;
    any = true;
    ctx.save();
    drawOverlay(env, p, o, (frame - f0) / fps);
    ctx.restore();
  }
  const c = items.captions.find((x) => t >= x.start && t < x.end);
  if (c) {
    any = true;
    ctx.save();
    drawCaption(ctx, c, p.captionStyle, t, env.W, env.H, fps, env);
    ctx.restore();
  }
  return any;
}

function drawOverlay(env: Env, p: Project, o: Overlay, t: number) {
  switch (o.type) {
    case 'title':
    case 'lowerThird':
    case 'text':
      return drawTextGraphic(env, o, t);
    case 'kinetic':
      return drawKinetic(env, o, t);
    case 'shape':
      return drawShape(env, o, t);
    case 'progress':
      return drawProgress(env, o, t);
    case 'counter':
      return drawCounter(env, o, t);
    case 'subscribe':
      return drawSubscribe(env, o, t);
    case 'stat':
      return drawStat(env, o, t);
    case 'comment':
      return drawComment(env, o, t);
    case 'post':
      return drawPost(env, o, t);
    case 'icons':
      return drawIcons(env, o, t);
    case 'network':
      return drawNetwork(env, o, t);
    case 'lottie': {
      const pl = o.assetId ? env.lotties?.get(o.assetId) : undefined;
      // nothing is drawn when the engine is not installed; the export reports it as left out rather than silently
      // showing an empty box in the finished file
      return pl ? drawLottie(env, o, t, pl) : undefined;
    }
    case 'growth':
      return drawGrowth(env, o, t);
    case 'image': {
      const a = p.assets.find((x) => x.id === o.assetId);
      if (!a) return;
      if (a.kind === 'video') {
        // The moving picture is composited underneath by ffmpeg, which matches this frame's movement and rotation
        // exactly; only the fade is linear on both sides (see drawPip's opacityAs).
        return drawPip(env, o, t, {width: a.width, height: a.height}, null, o.animation === 'none' ? 'none' : 'fade');
      }
      const img = env.images.get(a.id);
      if (!img) return;
      return drawPip(env, o, t, {width: img.width, height: img.height}, (b) => drawCover(env.ctx, img, b));
    }
  }
}

/**
 * Which under-layers this window needs: 'blur' where a glass panel sits (stat cards, growth charts, glass
 * captions) and 'multiply' for the highlighter. Nothing is drawn under the picture when neither is on screen, so
 * an ordinary edit pays nothing for them.
 */
export function underPasses(p: Project, items: LayerItems): UnderPass[] {
  const out: UnderPass[] = [];
  const glassCaption = p.captionStyle.enabled && p.captionStyle.preset === 'glass' && items.captions.length > 0;
  if (glassCaption || items.overlays.some((o) => o.type === 'stat' || o.type === 'growth')) out.push('blur');
  if (items.overlays.some((o) => o.type === 'shape' && o.shape === 'highlight')) out.push('multiply');
  return out;
}

/** Where on the timeline an under-layer has anything in it, so the renderer can skip the rest. */
export function underIntervals(p: Project, items: LayerItems, kind: UnderPass): {a: number; b: number}[] {
  const parts =
    kind === 'multiply'
      ? items.overlays.filter((o) => o.type === 'shape' && o.shape === 'highlight')
      : [
          ...items.overlays.filter((o) => o.type === 'stat' || o.type === 'growth'),
          ...(p.captionStyle.enabled && p.captionStyle.preset === 'glass' ? items.captions : []),
        ];
  return parts.map((x) => ({a: x.start, b: x.end})).sort((x, y) => x.a - y.a);
}
