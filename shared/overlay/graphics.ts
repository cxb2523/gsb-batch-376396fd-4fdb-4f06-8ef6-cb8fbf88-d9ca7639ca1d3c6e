// The overlays the built-in renderer draws on a canvas: title card, lower third, text (fade / pop / slide /
// typewriter / word by word), kinetic typography, the self-drawing shapes, counters (Bengali digits too), progress
// bar, subscribe button, picture-in-picture frames, and the stat / comment / post / icon / network / growth cards.
// Each function draws one overlay at `t` seconds after its start. The look follows the optional Remotion
// compositions (remotion/graphics.tsx, remotion/Composition.tsx); differences are listed in planOverlays().
import type {Brand, Overlay} from '../types';
import {HIGHLIGHT_ALPHA} from '../looks';
import {easeInOutCubic, easeOutCubic, enterExit, fadeOut, hasBengali, lerp, revealText, spring, toBengaliDigits, type Anim} from './anim';
import {fontCss, platform} from './fontcss';
import {ICONS} from './icons';
import {baselineIn, boxShadow, circleShadow, cssLinearGradient, fontMetrics, paintText, rrect, setShadow, withAlpha, wrapText, type Ctx} from './text';

/** A decoded picture: an HTMLImageElement in the browser, an @napi-rs/canvas Image on the server. */
export type Picture = CanvasImageSource & {width: number; height: number};

/**
 * The layer drawn UNDER the graphics, so the picture itself can be changed where a graphic sits: 'blur' marks where
 * a glass panel is, 'multiply' carries the highlighter's colour. The canvas draws these on their own passes and the
 * renderer puts them under the picture; nothing else is painted on them.
 */
export type UnderPass = 'blur' | 'multiply';

export interface Env {
  ctx: Ctx;
  W: number;
  H: number;
  /** scale unit: 1 at 1080 px on the short side */
  u: number;
  fps: number;
  brand: Brand;
  /** decoded pictures by asset id (picture-in-picture images) */
  images: Map<string, Picture>;
  /**
   * Lottie animations by asset id, when the optional Lottie engine is installed. Structural on purpose: the server
   * fills this with Skottie, the browser preview leaves it out, and neither needs the other's code.
   */
  lotties?: Map<string, {width: number; height: number; duration: number; frame(t: number, w: number, h: number): Picture}>;
  /** set while this pass is drawing one of the under-layers; everything that is not part of it draws nothing */
  under?: UnderPass;
  /** true in the normal pass when under-layers are being drawn too, so what belongs to them is left to them */
  hasUnder?: boolean;
  /** runs its argument with painting switched on; the renderer mutes the canvas during an under-pass */
  paint?: (f: () => void) => void;
}

const D2R = Math.PI / 180;
const fpsFrame = (t: number, fps: number) => Math.round(t * fps);

// ---------------------------------------------------------------- icons (Lucide outlines, 24×24 grid)
export function drawIcon(ctx: Ctx, name: string, cx: number, cy: number, size: number, color: string, opts: {strokeWidth?: number; fill?: string} = {}) {
  const nodes = ICONS[name] ?? ICONS.sparkles;
  const k = size / 24;
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(k, k);
  ctx.lineWidth = opts.strokeWidth ?? 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  for (const [tag, a] of nodes) {
    const num = (key: string) => Number(a[key] ?? 0);
    let p: Path2D;
    if (tag === 'path') p = new platform.Path2D(String(a.d));
    else {
      p = new platform.Path2D();
      if (tag === 'circle') p.arc(num('cx'), num('cy'), num('r'), 0, Math.PI * 2);
      else if (tag === 'rect') p.roundRect(num('x'), num('y'), num('width'), num('height'), num('rx'));
      else if (tag === 'line') (p.moveTo(num('x1'), num('y1')), p.lineTo(num('x2'), num('y2')));
      else if (tag === 'polyline' || tag === 'polygon') {
        const pts = String(a.points).trim().split(/[\s,]+/).map(Number);
        p.moveTo(pts[0], pts[1]);
        for (let i = 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
        if (tag === 'polygon') p.closePath();
      }
    }
    if (opts.fill) {
      ctx.fillStyle = opts.fill;
      ctx.fill(p);
    }
    ctx.stroke(p);
  }
  ctx.restore();
}

// ---------------------------------------------------------------- title, lower third, text
/** Title card, lower third and free text, with their enter/exit and reveal animations. */
export function drawTextGraphic(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, fps, brand: b} = env;
  const dur = o.end - o.start;
  const fx = enterExit(o.animation ?? (o.type === 'lowerThird' ? 'slide' : 'pop'), t, dur, fps);
  const text = revealText(o.text ?? '', o.animation, t);
  ctx.save();
  if (o.type === 'title') {
    ctx.globalAlpha = fx.opacity;
    ctx.fillStyle = cssLinearGradient(ctx, 135, 0, 0, W, H, [
      [0, b.primary],
      [1, '#0b1020'],
    ]);
    ctx.fillRect(0, 0, W, H);
    const size = (o.size ?? 96) * u;
    ctx.font = fontCss(o.font ?? b.font, size, 700);
    const lines = wrapText(ctx, text, W - 120 * u);
    const lh = size * 1.2;
    const tw = Math.max(1, ...lines.map((l) => ctx.measureText(l).width));
    let subH = 0;
    const subSize = 44 * u;
    if (o.subtitle) {
      ctx.font = fontCss(o.font ?? b.font, subSize, 600);
      subH = 24 * u + fontMetrics(ctx).normal;
    }
    const blockH = lines.length * lh + subH;
    ctx.translate(W / 2 + fx.slide * (tw + 120 * u), H / 2);
    ctx.scale(fx.scale, fx.scale);
    ctx.textAlign = 'center';
    ctx.font = fontCss(o.font ?? b.font, size, 700);
    let y = -blockH / 2;
    for (const l of lines) {
      paintText(ctx, l, 0, baselineIn(ctx, y, lh), {fill: b.text});
      y += lh;
    }
    if (o.subtitle) {
      ctx.font = fontCss(o.font ?? b.font, subSize, 600);
      paintText(ctx, o.subtitle, 0, baselineIn(ctx, y + 24 * u, subH - 24 * u), {fill: b.secondary});
    }
  } else if (o.type === 'lowerThird') {
    const size = (o.size ?? 46) * u;
    ctx.font = fontCss(o.font ?? b.font, size, 700);
    const m1 = fontMetrics(ctx);
    const w1 = ctx.measureText(text).width + 56 * u + 10 * u;
    const h1 = m1.normal + 24 * u;
    let w2 = 0;
    let h2 = 0;
    if (o.subtitle) {
      ctx.font = fontCss(o.font ?? b.font, 30 * u, 400);
      w2 = ctx.measureText(o.subtitle).width + 56 * u;
      h2 = fontMetrics(ctx).normal + 16 * u;
    }
    const bw = Math.max(w1, w2);
    const portrait = H > W;
    const top = portrait ? H * 0.1 : H - 150 * u - h1 - h2;
    ctx.globalAlpha = fx.opacity;
    ctx.translate(70 * u + fx.slide * bw, top);
    ctx.fillStyle = b.primary;
    ctx.fillRect(0, 0, bw, h1);
    ctx.fillStyle = b.secondary;
    ctx.fillRect(0, 0, 10 * u, h1);
    ctx.font = fontCss(o.font ?? b.font, size, 700);
    paintText(ctx, text, 10 * u + 28 * u, baselineIn(ctx, 12 * u, m1.normal), {fill: b.text});
    if (o.subtitle) {
      ctx.fillStyle = 'rgba(0,0,0,.75)';
      ctx.fillRect(0, h1, w2, h2);
      ctx.font = fontCss(o.font ?? b.font, 30 * u, 400);
      paintText(ctx, o.subtitle, 28 * u, baselineIn(ctx, h1 + 8 * u, h2 - 16 * u), {fill: '#fff'});
    }
  } else {
    const size = (o.size ?? 72) * u;
    ctx.font = fontCss(o.font ?? b.font, size, 800);
    const full = wrapText(ctx, o.text ?? '', W * 0.9);
    const lines = wrapText(ctx, text, W * 0.9);
    const lh = fontMetrics(ctx).normal;
    const tw = Math.max(1, ...full.map((l) => ctx.measureText(l).width));
    const bh = lines.length * lh;
    ctx.globalAlpha = fx.opacity;
    ctx.translate((o.x ?? 0.5) * W, (o.y ?? 0.2) * H);
    ctx.rotate((o.rotation ?? 0) * D2R);
    ctx.translate(fx.slide * tw, 0);
    ctx.scale(fx.scale, fx.scale);
    ctx.textAlign = 'center';
    let y = -bh / 2;
    for (const l of lines) {
      paintText(ctx, l, 0, baselineIn(ctx, y, lh), {fill: o.color ?? b.text, shadows: [{y: 4, blur: 18, color: 'rgba(0,0,0,.6)'}]});
      y += lh;
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------- kinetic typography
/** Lines stack up word by word with springy pops; *stars* mark an accent word; "\n" forces a line break. */
export function drawKinetic(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, fps, brand} = env;
  const dur = o.end - o.start;
  const raw = o.text ?? '';
  const lines = raw.includes('\n')
    ? raw.split('\n').map((l) => l.split(/\s+/).filter(Boolean))
    : raw
        .split(/\s+/)
        .filter(Boolean)
        .reduce<string[][]>((acc, w, i) => (i % 2 === 0 ? [...acc, [w]] : (acc[acc.length - 1].push(w), acc)), []);
  const size = (o.size ?? 110) * u;
  const bn = hasBengali(raw);
  const frame = fpsFrame(t, fps);
  const family = o.font ?? 'Anton';
  // measure
  const rows = lines.map((ln, li) => {
    const fs = size * (li % 2 === 0 ? 1 : bn ? 0.74 : 0.62);
    ctx.font = fontCss(family, fs, 800);
    const words = ln.map((w) => {
      const accent = /^\*.*\*$/.test(w);
      let s = accent ? w.slice(1, -1) : w;
      if (li % 2 === 0) s = s.toUpperCase();
      return {s, accent, w: ctx.measureText(s).width};
    });
    const margin = 0.12 * size;
    return {fs, words, width: words.reduce((a, w) => a + w.w + 2 * margin, 0), lh: fs * (bn ? 1.32 : 0.95), margin};
  });
  const totalH = rows.reduce((a, r) => a + r.lh, 0);
  ctx.save();
  ctx.globalAlpha = fadeOut(t, dur);
  ctx.translate((o.x ?? 0.5) * W, (o.y ?? 0.45) * H);
  ctx.rotate((o.rotation ?? -3) * D2R);
  let y = -totalH / 2;
  let idx = 0;
  rows.forEach((r, li) => {
    ctx.font = fontCss(family, r.fs, 800);
    const base = baselineIn(ctx, y, r.lh);
    let x = -r.width / 2;
    for (const w of r.words) {
      const i = idx++;
      const s = spring(frame - Math.round(i * 0.16 * fps), fps, {damping: 10, stiffness: 180});
      const cx = x + r.margin + w.w / 2;
      x += w.w + 2 * r.margin;
      if (s <= 0) continue;
      ctx.save();
      ctx.globalAlpha *= Math.min(1, s * 1.5);
      // CSS transform of an inline-block: around its centre
      const cy = y + r.lh / 2;
      ctx.translate(cx, cy + (1 - s) * 60 * u);
      ctx.scale(0.4 + 0.6 * s, 0.4 + 0.6 * s);
      ctx.textAlign = 'center';
      const color = w.accent ? brand.secondary : li % 2 === 1 ? (o.color ?? '#d8ff3a') : brand.text;
      paintText(ctx, w.s, 0, base - cy, {fill: color, stroke: 5 * u, strokeColor: '#000', shadows: [{y: 8, blur: 30, color: 'rgba(0,0,0,.55)'}]});
      ctx.restore();
    }
    y += r.lh;
  });
  ctx.restore();
}

// ---------------------------------------------------------------- shapes
/** Hand-drawn annotations that draw themselves on: arrow, circle, underline, box, highlighter, tick, cross. */
export function drawShape(env: Env, o: Overlay, t: number) {
  const {ctx, W: FW, H: FH, u} = env;
  const dur = o.end - o.start;
  const draw = lerp(t, 0, 0.6, 0, 1, easeOutCubic);
  const W = (o.w ?? 0.25) * FW;
  const H = (o.h ?? 0.12) * FH;
  const sw = (o.stroke ?? 8) * u;
  const kind = o.shape ?? 'circle';
  const color = o.color ?? (kind === 'highlight' ? '#ffe94d' : kind === 'check' ? '#22c55e' : kind === 'cross' ? '#ef4444' : '#ff3b3b');
  ctx.save();
  ctx.globalAlpha = fadeOut(t, dur);
  ctx.translate((o.x ?? 0.5) * FW, (o.y ?? 0.5) * FH);
  ctx.rotate((o.rotation ?? 0) * D2R);
  ctx.translate(-W / 2, -H / 2);
  setShadow(ctx, {y: 2, blur: 6, color: 'rgba(0,0,0,.35)'});
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = sw;
  const dash = (len: number) => {
    ctx.setLineDash([len, len]);
    ctx.lineDashOffset = len * (1 - draw);
  };
  if (kind === 'circle') {
    dash(Math.PI * (W + H));
    ctx.beginPath();
    ctx.ellipse(W / 2, H / 2, Math.max(0, W / 2 - sw), Math.max(0, H / 2 - sw), -8 * D2R, 0, Math.PI * 2);
    ctx.stroke();
  } else if (kind === 'box') {
    dash(2 * (W + H));
    rrect(ctx, sw, sw, W - 2 * sw, H - 2 * sw, sw * 2);
    ctx.lineCap = 'butt';
    ctx.stroke();
  } else if (kind === 'underline') {
    dash(W * 1.1);
    ctx.beginPath();
    ctx.moveTo(sw, H * 0.6);
    ctx.quadraticCurveTo(W * 0.5, H * 0.2, W - sw, H * 0.55);
    ctx.stroke();
  } else if (kind === 'highlight') {
    // a real marker pen multiplies into the picture, which a layer drawn on top cannot do: the colour goes on the
    // multiply under-layer and the renderer multiplies it in, so the board stays readable through it
    const mark = () => {
      ctx.globalAlpha *= HIGHLIGHT_ALPHA;
      ctx.fillStyle = color;
      rrect(ctx, 0, H * 0.15, W * draw, H * 0.7, H * 0.1);
      ctx.fill();
    };
    if (!underFill(env, 'multiply', mark) && !env.hasUnder) {
      setShadow(ctx);
      mark();
    }
  } else if (kind === 'arrow') {
    dash(W + H);
    ctx.beginPath();
    ctx.moveTo(sw, H - sw);
    ctx.quadraticCurveTo(W * 0.2, H * 0.2, W - sw, sw);
    ctx.stroke();
    if (draw > 0.85) {
      const head = Math.min(W, H) * 0.35 + sw * 2;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(W - sw - head, sw + head * 0.15);
      ctx.lineTo(W - sw, sw);
      ctx.lineTo(W - sw - head * 0.3, sw + head);
      ctx.stroke();
    }
  } else if (kind === 'check') {
    ctx.lineWidth = sw * 1.4;
    dash(W + H);
    ctx.beginPath();
    ctx.moveTo(W * 0.1, H * 0.55);
    ctx.lineTo(W * 0.4, H * 0.85);
    ctx.lineTo(W * 0.9, H * 0.15);
    ctx.stroke();
  } else if (kind === 'cross') {
    ctx.lineWidth = sw * 1.4;
    dash(W + H);
    ctx.beginPath();
    ctx.moveTo(W * 0.15, H * 0.15);
    ctx.lineTo(W * 0.85, H * 0.85);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(W * 0.85, H * 0.15);
    ctx.lineTo(W * 0.15, H * 0.85);
    ctx.stroke();
  }
  ctx.restore();
}

// ---------------------------------------------------------------- progress bar, counter, subscribe
export function drawProgress(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, brand} = env;
  const dur = o.end - o.start;
  const bh = (o.size ?? 10) * u;
  const y = (o.y ?? 1) < 0.5 ? 0 : H - bh;
  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,.18)';
  ctx.fillRect(0, y, W, bh);
  ctx.fillStyle = o.color ?? brand.secondary;
  ctx.fillRect(0, y, W * Math.min(1, Math.max(0, t / dur)), bh);
  ctx.restore();
}

/** The number a counter shows at `t` (Bengali digits when its text is Bengali). */
export function counterText(o: Overlay, v: number): string {
  const isInt = Number.isInteger(o.to ?? 100) && Number.isInteger(o.from ?? 0);
  let num = isInt ? Math.round(v).toLocaleString('en-US') : v.toFixed(1);
  if (hasBengali((o.prefix ?? '') + (o.suffix ?? '') + (o.text ?? ''))) num = toBengaliDigits(num);
  return `${o.prefix ?? ''}${num}${o.suffix ?? ''}`;
}

export function drawCounter(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, brand} = env;
  const dur = o.end - o.start;
  const v = lerp(t, 0, Math.min(1.6, dur * 0.7), o.from ?? 0, o.to ?? 100, easeOutCubic);
  const size = (o.size ?? 140) * u;
  const family = o.font ?? brand.font;
  const shadow = [{y: 6, blur: 24, color: 'rgba(0,0,0,.6)'}];
  ctx.save();
  ctx.globalAlpha = fadeOut(t, dur);
  ctx.textAlign = 'center';
  ctx.font = fontCss(family, size * 0.32, 700);
  const labelH = o.text ? 10 * u + fontMetrics(ctx).normal : 0;
  const blockH = size + labelH;
  ctx.translate((o.x ?? 0.5) * W, (o.y ?? 0.4) * H - blockH / 2);
  ctx.font = fontCss(family, size, 900);
  paintText(ctx, counterText(o, v), 0, baselineIn(ctx, 0, size), {fill: o.color ?? brand.text, shadows: shadow});
  if (o.text) {
    ctx.font = fontCss(family, size * 0.32, 700);
    paintText(ctx, o.text, 0, baselineIn(ctx, size + 10 * u, labelH - 10 * u), {fill: brand.secondary, shadows: shadow});
  }
  ctx.restore();
}

/** Subscribe button: pops in, a cursor moves in and clicks it, it turns grey. */
export function drawSubscribe(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, fps, brand} = env;
  const dur = o.end - o.start;
  const pop = spring(fpsFrame(t, fps), fps, {damping: 12});
  const clickAt = Math.min(1.2, dur * 0.5);
  const clicked = t > clickAt;
  const press = clicked && t < clickAt + 0.15 ? 0.92 : 1;
  const cursorK = lerp(t, 0.4, clickAt, 0, 1, easeInOutCubic);
  const raw = clicked ? (o.subtitle ?? 'সাবস্ক্রাইবড ✓') : (o.text ?? 'সাবস্ক্রাইব করুন');
  // the bundled fonts have no ✓: it is drawn as a tick after the label
  const tick = raw.includes('✓');
  const label = raw.replace(/\s*✓\s*/g, ' ').trim();
  const size = (o.size ?? 44) * u;
  ctx.save();
  ctx.globalAlpha = fadeOut(t, dur);
  ctx.font = fontCss(brand.font, size, 800);
  const m = fontMetrics(ctx);
  const tri = clicked ? 0 : size * 0.62; // the ▶ in front of the label, drawn as a triangle
  const triGap = clicked ? 0 : size * 0.28;
  const tickW = tick ? size * 0.85 : 0;
  const lw = ctx.measureText(label).width;
  const bw = tri + triGap + lw + tickW + 80 * u;
  const bh = m.normal + 32 * u;
  ctx.translate((o.x ?? 0.5) * W, (o.y ?? 0.82) * H);
  ctx.scale(pop * press, pop * press);
  ctx.translate(-bw / 2, -bh / 2);
  boxShadow(ctx, 0, 0, bw, bh, bh / 2, {y: 10, blur: 30, color: 'rgba(0,0,0,.45)'});
  rrect(ctx, 0, 0, bw, bh, bh / 2);
  ctx.fillStyle = clicked ? '#3a3a3a' : (o.color ?? '#e62117');
  ctx.fill();
  const base = baselineIn(ctx, 16 * u, m.normal);
  if (tri) {
    const th = size * 0.62;
    const cy = base - size * 0.36;
    ctx.beginPath();
    ctx.moveTo(40 * u, cy - th / 2);
    ctx.lineTo(40 * u + tri, cy);
    ctx.lineTo(40 * u, cy + th / 2);
    ctx.closePath();
    ctx.fillStyle = '#fff';
    ctx.fill();
  }
  paintText(ctx, label, 40 * u + tri + triGap, base, {fill: '#fff'});
  if (tick) {
    const x0 = 40 * u + tri + triGap + lw + size * 0.25;
    const cy = base - size * 0.36;
    const k = size * 0.5;
    ctx.beginPath();
    ctx.moveTo(x0, cy);
    ctx.lineTo(x0 + k * 0.38, cy + k * 0.4);
    ctx.lineTo(x0 + k, cy - k * 0.45);
    ctx.lineWidth = size * 0.12;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  }
  if (t > 0.3 && t < clickAt + 0.8) {
    const cx = bw * (0.4 + (1 - cursorK) * 0.6);
    const cy = bh * (0.55 + (1 - cursorK) * 1.2);
    ctx.translate(cx, cy);
    ctx.scale((44 * u) / 18, (50 * u) / 20);
    const p = new platform.Path2D('M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z');
    ctx.fillStyle = '#fff';
    ctx.fill(p);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = '#000';
    ctx.stroke(p);
  }
  ctx.restore();
}

// ---------------------------------------------------------------- picture-in-picture
export interface PipBox {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

/** Size and place of a picture-in-picture overlay (before animation), in pixels. */
export function pipBox(o: Overlay, W: number, H: number, u: number, natural: {width: number; height: number}): PipBox {
  const w = (o.w ?? 0.3) * W;
  const h = o.h ? o.h * H : w * (natural.height / Math.max(1, natural.width));
  return {x: (o.x ?? 0.5) * W - w / 2, y: (o.y ?? 0.5) * H - h / 2, w, h, r: (o.radius ?? 16) * u};
}

/** Draw `inner` (a picture) cover-fitted into a rounded box with shadow and border, rotated and animated like the preview. */
/**
 * A Lottie animation, fitted inside the same box a picture-in-picture would use and drawn with the same enter/exit
 * as every other overlay, so it behaves like the rest of the library rather than like a foreign object.
 */
export function drawLottie(env: Env, o: Overlay, t: number, player: NonNullable<Env['lotties']>extends Map<string, infer V> ? V : never) {
  const {ctx, W, H, u, fps} = env;
  const fx = enterExit(o.animation ?? 'fade', t, o.end - o.start, fps);
  const b = pipBox(o, W, H, u, {width: player.width, height: player.height});
  const img = player.frame(t, b.w, b.h);
  ctx.save();
  ctx.globalAlpha = fx.opacity;
  ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
  ctx.rotate((o.rotation ?? 0) * D2R);
  ctx.translate(fx.slide * b.w, 0);
  ctx.scale(fx.scale, fx.scale);
  ctx.drawImage(img, -b.w / 2, -b.h / 2, b.w, b.h);
  ctx.restore();
}

export function drawPip(env: Env, o: Overlay, t: number, natural: {width: number; height: number}, inner: ((b: PipBox) => void) | null, opacityAs?: Anim) {
  const {ctx, W, H, u, fps} = env;
  const fx = enterExit(o.animation ?? 'fade', t, o.end - o.start, fps);
  // A video picture-in-picture is composited by ffmpeg under this frame. ffmpeg can match the movement exactly, but
  // it can only fade linearly, so for those the frame fades the same linear way and only the movement is the
  // animation's own. Otherwise the border would appear before the picture inside it.
  if (opacityAs) fx.opacity = enterExit(opacityAs, t, o.end - o.start, fps).opacity;
  const b = pipBox(o, W, H, u, natural);
  ctx.save();
  ctx.globalAlpha = fx.opacity;
  ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
  ctx.rotate((o.rotation ?? 0) * D2R);
  ctx.translate(fx.slide * b.w, 0);
  ctx.scale(fx.scale, fx.scale);
  ctx.translate(-b.w / 2, -b.h / 2);
  const box: PipBox = {x: 0, y: 0, w: b.w, h: b.h, r: b.r};
  const bd = o.border ? o.border * u : 0;
  const shape = () => rrect(ctx, -bd, -bd, b.w + 2 * bd, b.h + 2 * bd, b.r + bd);
  if (o.shadow !== false) boxShadow(ctx, -bd, -bd, b.w + 2 * bd, b.h + 2 * bd, b.r + bd, {y: 18, blur: 50, color: 'rgba(0,0,0,.55)'});
  if (bd) {
    shape();
    rrect(ctx, 0, 0, b.w, b.h, b.r, false);
    ctx.fillStyle = o.borderColor ?? '#fff';
    ctx.fill('evenodd');
  }
  if (inner) {
    ctx.save();
    rrect(ctx, 0, 0, b.w, b.h, b.r);
    ctx.clip();
    inner(box);
    ctx.restore();
  }
  ctx.restore();
}

/** object-fit: cover of an image into a box. */
export function drawCover(ctx: Ctx, img: Picture, b: PipBox) {
  const k = Math.max(b.w / img.width, b.h / img.height);
  const w = img.width * k;
  const h = img.height * k;
  ctx.drawImage(img, b.x + (b.w - w) / 2, b.y + (b.h - h) / 2, w, h);
}

// ---------------------------------------------------------------- cards
/**
 * Paint something on the under-layer this pass is drawing. Returns true when the caller has nothing more to do:
 * either it has just drawn its part of an under-layer, or this is another under-layer's pass and it draws nothing.
 */
export interface UnderEnv {
  ctx: Ctx;
  under?: UnderPass;
  paint?: (f: () => void) => void;
}
export function underFill(env: UnderEnv, kind: UnderPass, f: () => void): boolean {
  if (!env.under) return false;
  if (env.under === kind) {
    const {ctx} = env;
    ctx.save();
    // An under-layer is a mask, not a picture: a shadow, a composite mode or a filter the surrounding draw code
    // happened to leave set would be multiplied into the video or ringed around the blur. Only the inherited alpha
    // is kept, because a mark fades with the graphic it belongs to.
    setShadow(ctx);
    ctx.globalCompositeOperation = 'source-over';
    ctx.setLineDash([]);
    if ('filter' in ctx) (ctx as {filter: string}).filter = 'none';
    try {
      (env.paint ?? ((g: () => void) => g()))(f);
    } finally {
      ctx.restore();
    }
  }
  return true;
}

/** A glass-looking card. The picture behind it is blurred by the renderer, which this marks on the under-layer. */
function glass(env: Env, x: number, y: number, w: number, h: number, r: number, border: number, stops: [number, string][], deg = 160) {
  const {ctx} = env;
  if (underFill(env, 'blur', () => {
    rrect(ctx, x, y, w, h, r);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    ctx.fill();
  })) return;
  boxShadow(ctx, x, y, w, h, r, {y: 30, blur: 80, color: 'rgba(0,0,0,.45)'});
  rrect(ctx, x, y, w, h, r);
  ctx.fillStyle = cssLinearGradient(ctx, deg, x, y, w, h, stops);
  ctx.fill();
  ctx.lineWidth = border;
  ctx.strokeStyle = 'rgba(255,255,255,.2)';
  rrect(ctx, x + border / 2, y + border / 2, w - border, h - border, r);
  ctx.stroke();
}

export function drawStat(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, fps, brand} = env;
  const dur = o.end - o.start;
  const pop = spring(fpsFrame(t, fps), fps, {damping: 14, stiffness: 160});
  const v = lerp(t, 0.15, Math.min(1.4, dur * 0.6), o.from ?? 0, o.to ?? 100, easeOutCubic);
  const accent = o.color ?? brand.secondary;
  const s = ((o.size ?? 100) / 100) * u;
  const fam = o.font ?? brand.font;
  const num = counterText(o, v);
  ctx.save();
  ctx.font = fontCss(fam, 156 * s, 900);
  // width from the final number so the card does not resize while it counts
  let cw = ctx.measureText(counterText(o, o.to ?? 100)).width;
  ctx.font = fontCss(fam, 46 * s, 800);
  const tH = o.text ? 14 * s + fontMetrics(ctx).normal : 0;
  if (o.text) cw = Math.max(cw, ctx.measureText(o.text).width);
  ctx.font = fontCss(fam, 30 * s, 400);
  const sH = o.subtitle ? 6 * s + fontMetrics(ctx).normal : 0;
  if (o.subtitle) cw = Math.max(cw, ctx.measureText(o.subtitle).width);
  const w = Math.max(440 * s, cw + 120 * s);
  const h = 156 * s * 1.1 + tH + sH + 68 * s;
  ctx.globalAlpha = fadeOut(t, dur) * Math.min(1, pop * 1.4);
  ctx.translate((o.x ?? 0.5) * W, (o.y ?? 0.63) * H);
  ctx.rotate((o.rotation ?? 0) * D2R);
  ctx.translate(0, (1 - pop) * 50 * u);
  ctx.scale(0.85 + 0.15 * pop, 0.85 + 0.15 * pop);
  glass(env, -w / 2, -h / 2, w, h, 40 * s, 2 * u, [
    [0, 'rgba(255,255,255,.18)'],
    [1, 'rgba(255,255,255,.05)'],
  ]);
  ctx.textAlign = 'center';
  let y = -h / 2 + 34 * s;
  ctx.font = fontCss(fam, 156 * s, 900);
  paintText(ctx, num, 0, baselineIn(ctx, y, 156 * s * 1.1), {fill: accent, shadows: [{blur: 44, color: withAlpha(accent, 0.4)}]});
  y += 156 * s * 1.1;
  if (o.text) {
    ctx.font = fontCss(fam, 46 * s, 800);
    paintText(ctx, o.text, 0, baselineIn(ctx, y + 14 * s, tH - 14 * s), {fill: brand.text});
    y += tH;
  }
  if (o.subtitle) {
    ctx.font = fontCss(fam, 30 * s, 400);
    paintText(ctx, o.subtitle, 0, baselineIn(ctx, y + 6 * s, sH - 6 * s), {fill: 'rgba(255,255,255,.72)'});
  }
  ctx.restore();
}

/** Social comment bubble: avatar, @name, the comment typing in word by word, then a heart pops. */
export function drawComment(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, fps, brand} = env;
  const dur = o.end - o.start;
  const frame = fpsFrame(t, fps);
  const pop = spring(frame, fps, {damping: 12, stiffness: 170});
  const s = ((o.size ?? 100) / 100) * u;
  const words = (o.text ?? 'এই ভিডিওটা দারুণ!').split(/\s+/).filter(Boolean);
  const shown = Math.floor(lerp(t, 0.3, 0.3 + words.length * 0.12, 0, words.length));
  const doneAt = 0.3 + words.length * 0.12 + 0.15;
  const heart = spring(frame - Math.round(doneAt * fps), fps, {damping: 8, stiffness: 220});
  const name = o.subtitle ?? '@viewer';
  const fam = o.font ?? brand.font;
  const av = 78 * s;
  const gap = 22 * s;
  const heartW = 44 * s;
  const maxText = 820 * s - 68 * s - av - heartW - 2 * gap;
  ctx.save();
  ctx.font = fontCss(fam, 44 * s, 700);
  const lines = wrapText(ctx, words.slice(0, Math.max(1, shown)).join(' '), maxText);
  const lh = 44 * s * 1.25;
  const textW = Math.max(...lines.map((l) => ctx.measureText(l).width));
  ctx.font = fontCss(fam, 30 * s, 800);
  const nameH = fontMetrics(ctx).normal;
  const nameW = ctx.measureText(name).width;
  const colW = Math.min(maxText, Math.max(textW, nameW));
  const w = 68 * s + av + gap + colW + gap + heartW;
  const h = 52 * s + Math.max(av, nameH + 4 * s + lines.length * lh);
  ctx.globalAlpha = fadeOut(t, dur) * Math.min(1, pop * 1.5);
  ctx.translate((o.x ?? 0.5) * W, (o.y ?? 0.62) * H);
  ctx.rotate((o.rotation ?? -2) * D2R);
  ctx.scale(0.6 + 0.4 * pop, 0.6 + 0.4 * pop);
  ctx.translate(-w / 2, -h / 2);
  boxShadow(ctx, 0, 0, w, h, 34 * s, {y: 24, blur: 70, color: 'rgba(0,0,0,.45)'});
  rrect(ctx, 0, 0, w, h, 34 * s);
  ctx.fillStyle = '#fff';
  ctx.fill();
  // avatar
  const ax = 34 * s;
  const ay = 26 * s;
  ctx.beginPath();
  ctx.arc(ax + av / 2, ay + av / 2, av / 2, 0, Math.PI * 2);
  ctx.fillStyle = cssLinearGradient(ctx, 135, ax, ay, av, av, [
    [0, brand.primary],
    [1, brand.secondary],
  ]);
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.font = fontCss(fam, 38 * s, 900);
  paintText(ctx, name.replace('@', '').slice(0, 1).toUpperCase(), ax + av / 2, baselineIn(ctx, ay, av), {fill: '#fff'});
  ctx.textAlign = 'left';
  const tx = ax + av + gap;
  ctx.font = fontCss(fam, 30 * s, 800);
  paintText(ctx, name, tx, baselineIn(ctx, ay, nameH), {fill: '#555'});
  ctx.font = fontCss(fam, 44 * s, 700);
  lines.forEach((l, i) => paintText(ctx, l, tx, baselineIn(ctx, ay + nameH + 4 * s + i * lh, lh), {fill: '#111'}));
  if (heart > 0) drawIcon(ctx, 'heart', w - 34 * s - heartW / 2, h - 26 * s - heartW / 2, heartW * 0.8 * heart, '#ff2d55', {fill: '#ff2d55'});
  ctx.restore();
}

/** Social post mock-up: avatar and handle, a media panel, a like counter that climbs, a beating heart. */
export function drawPost(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, fps, brand} = env;
  const dur = o.end - o.start;
  const s = ((o.size ?? 100) / 100) * u;
  const pop = spring(fpsFrame(t, fps), fps, {damping: 13, stiffness: 150});
  const likes = Math.round(lerp(t, 0.3, Math.min(dur - 0.3, 2.2), o.from ?? 120, o.to ?? 12400, easeOutCubic));
  const fmtK = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 1 : 2).replace(/\.0+$/, '')}K` : String(v));
  const beat = 1 + 0.18 * Math.max(0, Math.sin(t * 9)) * lerp(t, 0.3, 2.2, 1, 0);
  const acc = o.color ?? brand.secondary;
  const fam = o.font ?? 'Inter';
  const w = 600 * s;
  const head = 102 * s;
  const media = 330 * s;
  const foot = 72 * s;
  const h = head + media + foot;
  ctx.save();
  ctx.globalAlpha = fadeOut(t, dur) * Math.min(1, pop * 1.5);
  ctx.translate((o.x ?? 0.5) * W, (o.y ?? 0.58) * H);
  ctx.rotate((o.rotation ?? -3) * pop * D2R);
  ctx.translate(0, (1 - pop) * 90 * u);
  ctx.scale(0.8 + 0.2 * pop, 0.8 + 0.2 * pop);
  ctx.translate(-w / 2, -h / 2);
  boxShadow(ctx, 0, 0, w, h, 34 * s, {y: 40, blur: 90, color: 'rgba(0,0,0,.45)'});
  ctx.save();
  rrect(ctx, 0, 0, w, h, 34 * s);
  ctx.clip();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  // header
  const av = 62 * s;
  const acx = 24 * s + av / 2;
  const acy = head / 2;
  const cg = ctx.createConicGradient(-Math.PI / 2, acx, acy);
  cg.addColorStop(0, acc);
  cg.addColorStop(0.5, brand.primary);
  cg.addColorStop(1, acc);
  ctx.beginPath();
  ctx.arc(acx, acy, av / 2, 0, Math.PI * 2);
  ctx.fillStyle = cg;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(acx, acy, av / 2 - 4 * s, 0, Math.PI * 2);
  ctx.fillStyle = '#f1f1f1';
  ctx.fill();
  drawIcon(ctx, 'user', acx, acy, 30 * s, '#555');
  ctx.font = fontCss(fam, 28 * s, 800);
  paintText(ctx, o.subtitle ?? '@yourstory', 24 * s + av + 16 * s, baselineIn(ctx, 0, head), {fill: '#111'});
  // media panel
  ctx.fillStyle = cssLinearGradient(ctx, 135, 0, head, w, media, [
    [0, acc],
    [1, brand.primary],
  ]);
  ctx.fillRect(0, head, w, media);
  ctx.font = fontCss(fam, 64 * s, 900);
  ctx.textAlign = 'center';
  const lines = wrapText(ctx, o.text ?? 'YOUR PLATFORM', w - 60 * s);
  const lh = 64 * s * 1.05;
  lines.forEach((l, i) => paintText(ctx, l, w / 2, baselineIn(ctx, head + media / 2 - (lines.length * lh) / 2 + i * lh, lh), {fill: '#fff', shadows: [{y: 6, blur: 24, color: 'rgba(0,0,0,.25)'}]}));
  drawIcon(ctx, 'heart', w - 24 * s - 35 * s, head + media - 20 * s - 35 * s, 70 * s * beat, '#fff', {fill: '#ff2d55'});
  // footer
  const fy = head + media + foot / 2;
  drawIcon(ctx, 'heart', 24 * s + 18 * s, fy, 36 * s * beat, '#ff2d55', {fill: '#ff2d55'});
  drawIcon(ctx, 'message', 24 * s + 36 * s + 22 * s + 18 * s, fy, 36 * s, '#111');
  drawIcon(ctx, 'send', 24 * s + 2 * (36 * s + 22 * s) + 17 * s, fy, 34 * s, '#111');
  ctx.textAlign = 'right';
  ctx.font = fontCss(fam, 32 * s, 900);
  paintText(ctx, `${fmtK(likes)} likes`, w - 24 * s, baselineIn(ctx, head + media, foot), {fill: '#111'});
  ctx.restore();
  ctx.restore();
}

/** Glowing icon badges that pop in one by one (items[].at seconds after the start). */
export function drawIcons(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, fps, brand} = env;
  const dur = o.end - o.start;
  const s = ((o.size ?? 100) / 100) * u;
  const items = o.items?.length ? o.items : [{label: 'one'}, {label: 'two'}, {label: 'three'}];
  const acc = o.color ?? brand.secondary;
  const active = items.reduce((a, it, i) => (t >= (it.at ?? i * 0.8) ? i : a), -1);
  const fam = o.font ?? 'Anton';
  const frame = fpsFrame(t, fps);
  const d = 150 * s;
  ctx.save();
  ctx.font = fontCss(fam, 46 * s, 400);
  ctx.letterSpacing = '1px';
  const labelH = fontMetrics(ctx).normal;
  const cols = items.map((it) => Math.max(d, ctx.measureText(it.label.toUpperCase()).width));
  const total = cols.reduce((a, c) => a + c, 0) + 34 * s * (items.length - 1);
  const h = d + 14 * s + labelH;
  ctx.globalAlpha = fadeOut(t, dur);
  ctx.translate((o.x ?? 0.5) * W - total / 2, (o.y ?? 0.6) * H - h / 2);
  let x = 0;
  items.forEach((it, i) => {
    const p = spring(frame - Math.round((it.at ?? i * 0.8) * fps), fps, {damping: 11, stiffness: 190});
    const cx = x + cols[i] / 2;
    x += cols[i] + 34 * s;
    if (p <= 0) return;
    const on = i === active;
    ctx.save();
    ctx.globalAlpha *= Math.min(1, p * 1.6);
    ctx.translate(cx, h / 2 + (1 - p) * 60 * u);
    const k = (0.5 + 0.5 * p) * (on ? 1.08 : 0.94);
    ctx.scale(k, k);
    ctx.translate(0, -h / 2);
    const cy = d / 2;
    circleShadow(ctx, 0, cy, d / 2, on ? {blur: 40 * s, color: acc} : {y: 12, blur: 30, color: 'rgba(0,0,0,.4)'});
    // CSS radial-gradient(circle at 35% 30%, …) reaches the farthest corner of the box
    const gx = -d / 2 + d * 0.35;
    const gy = cy - d / 2 + d * 0.3;
    const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, Math.hypot(d * 0.65, d * 0.7));
    g.addColorStop(0, 'rgba(255,255,255,.22)');
    g.addColorStop(0.7, 'rgba(20,20,24,.78)');
    g.addColorStop(1, 'rgba(20,20,24,.78)');
    ctx.beginPath();
    ctx.arc(0, cy, d / 2, 0, Math.PI * 2);
    ctx.fillStyle = g;
    ctx.fill();
    if (on) circleShadow(ctx, 0, cy, d / 2, {blur: 24 * s, color: withAlpha(acc, 0.33)}, true);
    ctx.lineWidth = 3 * s;
    ctx.strokeStyle = on ? acc : 'rgba(255,255,255,.35)';
    ctx.beginPath();
    ctx.arc(0, cy, d / 2 - 1.5 * s, 0, Math.PI * 2);
    ctx.stroke();
    drawIcon(ctx, it.icon ?? 'sparkles', 0, cy, 70 * s, on ? acc : '#fff', {strokeWidth: 1.8});
    ctx.textAlign = 'center';
    ctx.font = fontCss(fam, 46 * s, 400);
    paintText(ctx, it.label.toUpperCase(), 0, baselineIn(ctx, d + 14 * s, labelH), {fill: on ? acc : '#fff', shadows: [{y: 6, blur: 20, color: 'rgba(0,0,0,.6)'}]});
    ctx.restore();
  });
  ctx.restore();
}

/** Community "orbit": the frame darkens except a glowing ring (on the speaker's face), people fly out on orbits. */
export function drawNetwork(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, fps, brand} = env;
  const dur = o.end - o.start;
  const frame = fpsFrame(t, fps);
  const acc = o.color ?? brand.secondary;
  const cx = W * (o.x ?? 0.5);
  const cy = H * (o.y ?? 0.32);
  const ring = Math.min(W, H) * 0.2 * ((o.size ?? 100) / 100) * spring(frame, fps, {damping: 15, stiffness: 120});
  const R = Math.min(W, H) * 0.4;
  const rot = t * 0.35;
  const n = 7;
  const nodes = Array.from({length: n}, (_, i) => {
    const p = spring(frame - 5 - i * 3, fps, {damping: 14, stiffness: 120});
    const a = (i / n) * Math.PI * 2 + rot;
    const rr = (ring + (R - ring) * (i % 2 ? 0.7 : 1)) * p;
    return {x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr, p};
  });
  const title = spring(frame - 10, fps, {damping: 12});
  ctx.save();
  ctx.globalAlpha = lerp(t, 0, 0.3, 0, 1) * fadeOut(t, dur);
  // darken everything but the ring
  const far = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy));
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(far, ring + R));
  const k = (r: number) => Math.min(1, r / Math.max(far, ring + R));
  g.addColorStop(k(ring), 'rgba(0,0,0,0)');
  g.addColorStop(k(ring + 2), 'rgba(10,7,4,.78)');
  g.addColorStop(k(ring + R), 'rgba(6,4,2,.94)');
  g.addColorStop(1, 'rgba(6,4,2,.94)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.lineWidth = 2 * u;
  ctx.setLineDash([6 * u, 10 * u]);
  [1.35, 1.75, 2.1].forEach((m, i) => {
    ctx.strokeStyle = withAlpha(acc, 0.3 - i * 0.07);
    ctx.beginPath();
    ctx.arc(cx, cy, ring * m, 0, Math.PI * 2);
    ctx.stroke();
  });
  ctx.setLineDash([]);
  ctx.lineWidth = 3 * u;
  for (const nd of nodes) {
    const a = Math.atan2(nd.y - cy, nd.x - cx);
    ctx.strokeStyle = withAlpha(acc, 0.75 * Math.max(0, nd.p));
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * ring, cy + Math.sin(a) * ring);
    ctx.lineTo(nd.x, nd.y);
    ctx.stroke();
  }
  setShadow(ctx, {blur: 28 * u, color: acc});
  ctx.lineWidth = 6 * u;
  ctx.strokeStyle = acc;
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(0, ring), 0, Math.PI * 2);
  ctx.stroke();
  for (const nd of nodes) {
    if (nd.p <= 0) continue;
    const r = 42 * u * nd.p;
    setShadow(ctx, {blur: 24 * u, color: acc});
    const ng = ctx.createRadialGradient(nd.x - r * 0.3, nd.y - r * 0.4, 0, nd.x - r * 0.3, nd.y - r * 0.4, r * 1.6);
    ng.addColorStop(0, '#fff');
    ng.addColorStop(1, '#e9e1d8');
    ctx.beginPath();
    ctx.arc(nd.x, nd.y, r, 0, Math.PI * 2);
    ctx.fillStyle = ng;
    ctx.fill();
    setShadow(ctx);
    ctx.lineWidth = 4 * u * nd.p;
    ctx.strokeStyle = acc;
    ctx.stroke();
    drawIcon(ctx, 'user', nd.x, nd.y, 42 * u * nd.p, '#3a2a1a');
  }
  setShadow(ctx);
  // title
  ctx.globalAlpha *= Math.max(0, Math.min(1, title));
  let ty = H * (o.y !== undefined ? Math.min(0.66, o.y + 0.36) : 0.66) + (1 - title) * 40 * u;
  ctx.textAlign = 'center';
  if (o.subtitle) {
    ctx.font = fontCss('Inter', 44 * u, 600, true);
    const lh = fontMetrics(ctx).normal;
    paintText(ctx, o.subtitle, W / 2, baselineIn(ctx, ty, lh), {fill: '#fff'});
    ty += lh;
  }
  ctx.font = fontCss(o.font ?? 'Anton', 112 * u, 400);
  ctx.letterSpacing = '2px';
  const label = (o.text ?? 'COMMUNITY').toUpperCase();
  const lw = ctx.measureText(label).width;
  const iw = 92 * u;
  const total = iw + 18 * u + lw;
  const lh = fontMetrics(ctx).normal;
  drawIcon(ctx, 'users', W / 2 - total / 2 + iw / 2, ty + lh / 2, iw, acc, {strokeWidth: 2.2});
  ctx.textAlign = 'left';
  paintText(ctx, label, W / 2 - total / 2 + iw + 18 * u, baselineIn(ctx, ty, lh), {fill: acc, shadows: [{blur: 30 * u, color: withAlpha(acc, 0.53)}]});
  ctx.restore();
}

/** Growth chart on a glass panel: area and line draw upwards, a dot at the tip, a label. */
export function drawGrowth(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, fps, brand} = env;
  const dur = o.end - o.start;
  const s = ((o.size ?? 100) / 100) * u;
  const acc = o.color ?? brand.secondary;
  const pop = spring(fpsFrame(t, fps), fps, {damping: 14});
  const k = lerp(t, 0.2, Math.min(1.6, dur * 0.7), 0, 1, easeInOutCubic);
  const CW = 560;
  const CH = 300;
  const pts: [number, number][] = [
    [0, 270],
    [80, 240],
    [150, 255],
    [230, 190],
    [300, 205],
    [380, 130],
    [450, 140],
    [540, 40],
  ];
  const fam = o.font ?? 'Anton';
  ctx.save();
  ctx.font = fontCss(fam, 50 * s, 400);
  const headH = fontMetrics(ctx).normal;
  const w = (CW + 60) * s + 60 * s;
  const h = 60 * s + headH + 12 * s + CH * s;
  ctx.globalAlpha = fadeOut(t, dur) * Math.min(1, pop * 1.5);
  ctx.translate((o.x ?? 0.5) * W, (o.y ?? 0.6) * H);
  ctx.scale(0.85 + 0.15 * pop, 0.85 + 0.15 * pop);
  ctx.translate(-w / 2, -h / 2);
  glass(env, 0, 0, w, h, 34 * s, 2 * u, [
    [0, 'rgba(20,16,12,.72)'],
    [1, 'rgba(20,16,12,.5)'],
  ]);
  drawIcon(ctx, 'trending', 30 * s + 26 * s, 30 * s + headH / 2, 52 * s, acc);
  ctx.letterSpacing = '1px';
  paintText(ctx, (o.text ?? 'Opportunities').toUpperCase(), 30 * s + 52 * s + 12 * s, baselineIn(ctx, 30 * s, headH), {fill: '#fff'});
  ctx.letterSpacing = '0px';
  ctx.translate(30 * s, 30 * s + headH + 12 * s);
  ctx.scale(s, s);
  ctx.strokeStyle = 'rgba(255,255,255,.08)';
  ctx.lineWidth = 1;
  for (const y of [60, 140, 220]) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(CW, y);
    ctx.stroke();
  }
  const line = () => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  };
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, CW * k, CH);
  ctx.clip();
  line();
  ctx.lineTo(CW, CH);
  ctx.lineTo(0, CH);
  ctx.closePath();
  const ag = ctx.createLinearGradient(0, 0, 0, CH);
  ag.addColorStop(0, withAlpha(acc, 0.55));
  ag.addColorStop(1, withAlpha(acc, 0));
  ctx.fillStyle = ag;
  ctx.fill();
  ctx.restore();
  setShadow(ctx, {blur: 20, color: acc});
  ctx.strokeStyle = acc;
  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash([900, 900]);
  ctx.lineDashOffset = 900 * (1 - k);
  line();
  ctx.stroke();
  ctx.setLineDash([]);
  setShadow(ctx);
  const tip = pts[pts.length - 1];
  if (k > 0) {
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], 16 * k, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = acc;
    ctx.stroke();
  }
  ctx.restore();
}
