// Text helpers for the built-in overlay renderer: wrapping, CSS-like text shadows and strokes, rounded boxes.
// Plain canvas 2D code: runs on the server (@napi-rs/canvas) and in the browser preview alike.

/** A 2D canvas context: the browser's, or @napi-rs/canvas's (which implements the same API). */
export type Ctx = CanvasRenderingContext2D;

/** Break text into lines no wider than maxWidth (explicit "\n" always breaks). Words are never split. */
export function wrapText(ctx: Ctx, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) {
      out.push('');
      continue;
    }
    let line = words[0];
    for (const w of words.slice(1)) {
      const next = `${line} ${w}`;
      if (ctx.measureText(next).width <= maxWidth) line = next;
      else {
        out.push(line);
        line = w;
      }
    }
    out.push(line);
  }
  return out;
}

export interface Shadow {
  x?: number;
  y?: number;
  blur: number;
  color: string;
}

/**
 * Set a shadow given in the current (local) coordinates. Canvas shadows ignore the transform, CSS shadows do not:
 * the offset is rotated/scaled and the blur scaled like the element.
 */
export function setShadow(ctx: Ctx, s?: Shadow) {
  if (!s) {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    return;
  }
  const m = ctx.getTransform();
  const x = s.x ?? 0;
  const y = s.y ?? 0;
  ctx.shadowColor = s.color;
  ctx.shadowBlur = s.blur * Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
  ctx.shadowOffsetX = m.a * x + m.c * y;
  ctx.shadowOffsetY = m.b * x + m.d * y;
}

export interface TextPaint {
  fill: string | CanvasGradient | CanvasPattern;
  /** CSS -webkit-text-stroke width with paint-order: stroke fill (the stroke sits under the fill) */
  stroke?: number;
  strokeColor?: string;
  shadows?: Shadow[];
}

/** Draw text like CSS would with text-shadow (each shadow its own pass), stroke under the fill. */
export function paintText(ctx: Ctx, text: string, x: number, y: number, p: TextPaint) {
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  for (const s of p.shadows ?? []) {
    // CSS draws text shadows under the text: draw the glyph shape once with only its shadow visible
    ctx.save();
    setShadow(ctx, s);
    ctx.fillStyle = s.color;
    if (p.stroke) {
      ctx.lineWidth = p.stroke;
      ctx.strokeStyle = s.color;
      ctx.strokeText(text, x, y);
    }
    ctx.fillText(text, x, y);
    ctx.restore();
  }
  setShadow(ctx);
  if (p.stroke) {
    ctx.lineWidth = p.stroke;
    ctx.strokeStyle = p.strokeColor ?? '#000';
    ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = p.fill;
  ctx.fillText(text, x, y);
}

/** Rounded rectangle path. */
export function rrect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, newPath = true) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  if (newPath) ctx.beginPath();
  ctx.roundRect(x, y, w, h, rr);
}

/** Ascent and descent of the current font (CSS `line-height: normal` is their sum). */
export function fontMetrics(ctx: Ctx): {asc: number; desc: number; normal: number} {
  const m = ctx.measureText('Hgবাংলা');
  const asc = m.fontBoundingBoxAscent;
  const desc = m.fontBoundingBoxDescent;
  return {asc, desc, normal: asc + desc};
}

/** Baseline of a line of text whose line box starts at `top` and is `lineH` high (as CSS centres the glyphs). */
export function baselineIn(ctx: Ctx, top: number, lineH: number): number {
  const {asc, desc} = fontMetrics(ctx);
  return top + (lineH - (asc + desc)) / 2 + asc;
}

/** CSS linear-gradient(<angle>deg, ...) over the box (x, y, w, h). */
export function cssLinearGradient(ctx: Ctx, deg: number, x: number, y: number, w: number, h: number, stops: [number, string][]) {
  const a = (deg * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const len = Math.abs(w * dx) + Math.abs(h * dy);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const g = ctx.createLinearGradient(cx - (dx * len) / 2, cy - (dy * len) / 2, cx + (dx * len) / 2, cy + (dy * len) / 2);
  for (const [o, c] of stops) g.addColorStop(o, c);
  return g;
}

/**
 * CSS box-shadow of a rounded box: drawn only outside the box (as CSS does), so a see-through box is not darkened
 * by its own shadow.
 */
export function boxShadow(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, s: Shadow) {
  const big = 2e4;
  ctx.save();
  ctx.beginPath();
  ctx.rect(-big, -big, 2 * big, 2 * big);
  rrect(ctx, x, y, w, h, r, false);
  ctx.clip('evenodd');
  // draw the box far away (in local units) and throw only its shadow back into place (in device units)
  setShadow(ctx, s);
  const m = ctx.getTransform();
  ctx.shadowOffsetX += m.a * big;
  ctx.shadowOffsetY += m.b * big;
  rrect(ctx, x - big, y, w, h, r);
  ctx.fillStyle = '#000';
  ctx.fill();
  ctx.restore();
}

/** CSS box-shadow of a circle (a round element): outside only, or `inset` (an inner glow). */
export function circleShadow(ctx: Ctx, cx: number, cy: number, r: number, s: Shadow, inset = false) {
  const big = 2e4;
  ctx.save();
  ctx.beginPath();
  if (inset) {
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
  } else {
    ctx.rect(-big, -big, 2 * big, 2 * big);
    ctx.moveTo(cx + r, cy);
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip('evenodd');
  }
  setShadow(ctx, s);
  const m = ctx.getTransform();
  ctx.shadowOffsetX += m.a * big;
  ctx.shadowOffsetY += m.b * big;
  ctx.beginPath();
  if (inset) {
    // a ring around the circle, far away: its shadow falls back into the circle from the edge inwards
    ctx.rect(cx - big - r * 3, cy - r * 3, r * 6, r * 6);
    ctx.moveTo(cx - big + r, cy);
    ctx.arc(cx - big, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#000';
    ctx.fill('evenodd');
  } else {
    ctx.arc(cx - big, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#000';
    ctx.fill();
  }
  ctx.restore();
}

/** Parse a CSS colour into [r, g, b, a] for mixing (#rgb, #rrggbb, #rrggbbaa, rgb(), rgba()). */
export function rgba(c: string): [number, number, number, number] {
  const h = c.trim();
  let m = /^#([0-9a-f]{3})$/i.exec(h);
  if (m) return [...m[1]].map((d) => parseInt(d + d, 16)).concat(1) as [number, number, number, number];
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(h);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), m[2] ? parseInt(m[2], 16) / 255 : 1];
  m = /^rgba?\(([^)]+)\)$/i.exec(h);
  if (m) {
    const p = m[1].split(',').map((x) => parseFloat(x));
    return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 1];
  }
  return [255, 255, 255, 1];
}

/** The colour with its alpha multiplied by k (for CSS like `${accent}66`). */
export function withAlpha(c: string, k: number): string {
  const [r, g, b, a] = rgba(c);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a * k))})`;
}
