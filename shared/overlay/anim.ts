// Animation maths for the built-in overlay renderer. The curves are the same as the ones the optional Remotion
// compositions use (a damped spring evaluated at frame / fps, cubic easings, clamped interpolation), written out
// here so the renderer needs no Remotion.

export interface SpringConfig {
  damping?: number;
  stiffness?: number;
  mass?: number;
}

/** Damped spring from 0 to 1, evaluated analytically at `frame` (0 before frame 0). */
export function spring(frame: number, fps: number, cfg: SpringConfig = {}): number {
  if (frame <= 0) return 0;
  const c = cfg.damping ?? 10;
  const k = cfg.stiffness ?? 100;
  const m = cfg.mass ?? 1;
  const t = frame / fps;
  const zeta = c / (2 * Math.sqrt(k * m));
  const w0 = Math.sqrt(k / m);
  const x0 = 1; // distance to the target at t = 0
  if (zeta < 1) {
    const w1 = w0 * Math.sqrt(1 - zeta * zeta);
    const env = Math.exp(-zeta * w0 * t);
    return 1 - env * (((zeta * w0 * x0) / w1) * Math.sin(w1 * t) + x0 * Math.cos(w1 * t));
  }
  if (zeta === 1) return 1 - Math.exp(-w0 * t) * (x0 + w0 * x0 * t);
  const wd = w0 * Math.sqrt(zeta * zeta - 1);
  const env = Math.exp(-zeta * w0 * t);
  return 1 - (env * (x0 * (zeta * w0 + wd) * Math.exp(wd * t) + x0 * (wd - zeta * w0) * Math.exp(-wd * t))) / (2 * wd);
}

/**
 * The same spring as an ffmpeg expression, where `tv` is the expression for the current second. ffmpeg has exp, sin
 * and cos, and the spring above is closed-form, so the two agree exactly rather than one of them approximating the
 * other. `tv` is quantised to the frame first, because `spring` is evaluated at a frame number.
 *
 * Only the underdamped case (zeta < 1) is written out: every animation in Studio uses one, and anything else throws
 * instead of quietly rendering a different curve than the preview.
 */
export function springExpr(tv: string, fps: number, cfg: SpringConfig = {}): string {
  const c = cfg.damping ?? 10;
  const k = cfg.stiffness ?? 100;
  const m = cfg.mass ?? 1;
  const zeta = c / (2 * Math.sqrt(k * m));
  const w0 = Math.sqrt(k / m);
  if (zeta >= 1) throw new Error(`springExpr: only the underdamped spring is written out as an expression (zeta ${zeta.toFixed(3)})`);
  const w1 = w0 * Math.sqrt(1 - zeta * zeta);
  const zw = zeta * w0;
  const t = `(floor((${tv})*${fps}+0.5)/${fps})`;
  return `(if(lte(${t},0),0,1-exp(-${zw}*${t})*(${zw / w1}*sin(${w1}*${t})+cos(${w1}*${t}))))`;
}

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const easeOutCubic = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
export const easeInOutCubic = (x: number) => {
  const v = clamp01(x);
  return v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2;
};

/** Linear map of t from [a, b] to [from, to], clamped, with an optional easing on the 0..1 progress. */
export function lerp(t: number, a: number, b: number, from: number, to: number, ease: (x: number) => number = (x) => x): number {
  const k = b === a ? (t >= b ? 1 : 0) : clamp01((t - a) / (b - a));
  return from + (to - from) * ease(k);
}

/** 1 → 0 over the last 0.25 s of an overlay (the motion graphics' exit). */
export const fadeOut = (t: number, dur: number) => lerp(t, dur - 0.25, dur, 1, 0);

export type Anim = 'none' | 'fade' | 'pop' | 'slide' | 'typewriter' | 'words' | 'draw' | undefined;

/** Enter/exit of titles, lower thirds, text and pictures: opacity plus a scale or an x shift (in widths of the box). */
export function enterExit(anim: Anim, t: number, dur: number, fps: number): {opacity: number; scale: number; slide: number} {
  const outK = lerp(t, dur - 0.3, dur, 1, 0);
  const s = spring(Math.round(t * fps), fps, {damping: 14, stiffness: 160});
  if (anim === 'none') return {opacity: 1, scale: 1, slide: 0};
  if (anim === 'typewriter' || anim === 'words' || anim === 'draw') return {opacity: outK, scale: 1, slide: 0};
  if (anim === 'pop') return {opacity: Math.min(1, s * 2) * outK, scale: 0.6 + 0.4 * s, slide: 0};
  if (anim === 'slide') return {opacity: outK, scale: 1, slide: (1 - s) * -1.2};
  return {opacity: lerp(t, 0, 0.3, 0, 1) * outK, scale: 1, slide: 0};
}

const graphemes = new Intl.Segmenter('bn', {granularity: 'grapheme'});
/**
 * Text that types itself in (typewriter, by grapheme cluster so a Bengali letter never shows half-built) or appears
 * word by word.
 */
export function revealText(text: string, anim: Anim, t: number): string {
  if (anim === 'typewriter') {
    const g = [...graphemes.segment(text)].map((s) => s.segment);
    return g.slice(0, Math.floor(t / 0.045)).join('');
  }
  if (anim === 'words') return text.split(/(\s+)/).slice(0, Math.floor(t / 0.18) * 2 + 1).join('');
  return text;
}

/** Western digits → Bengali digits. */
export const toBengaliDigits = (s: string) => s.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]);
export const hasBengali = (s: string) => /[\u0980-\u09FF]/.test(s);
