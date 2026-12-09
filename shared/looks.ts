// Two looks that used to need the optional Remotion renderer: the light-leak transition and the scan lines of the
// VHS effect. The numbers live here so the preview (CSS) and the export (ffmpeg) draw the same thing - the same
// reason shared/shake.ts exists. Change a number here and both follow.

/**
 * The light leak: a warm circular glow in the top right, screen-blended over the picture, brightest in the middle of
 * the transition and gone at both ends. The stops are the ones the preview's CSS radial-gradient uses.
 */
export const LEAK = {
  /** centre of the glow, as a fraction of the frame */
  at: {x: 0.8, y: 0.2},
  /** colour and opacity at 0, at `mid` and at `edge` of the gradient's radius */
  inner: {r: 255, g: 170, b: 60, a: 0.95},
  middle: {r: 255, g: 60, b: 90, a: 0.5},
  mid: 0.4,
  edge: 0.75,
} as const;

/** How bright the leak is, 0..1, `k` through the transition: nothing at the ends, full in the middle. */
export const leakIntensity = (k: number) => (k <= 0 || k >= 1 ? 0 : Math.sin(Math.PI * k));

/**
 * The radius CSS gives `radial-gradient(circle at 80% 20%, ...)`: the distance to the farthest corner, which for a
 * centre in the top right is the bottom left one.
 */
export function leakRadius(w: number, h: number): number {
  const {x, y} = LEAK.at;
  return Math.hypot(Math.max(x, 1 - x) * w, Math.max(y, 1 - y) * h);
}

/**
 * The leak as an ffmpeg `geq` expression for one channel, in premultiplied colour (the layer is screen-blended over
 * the picture, and screen with black changes nothing, so premultiplying is what makes the outside of the glow a
 * no-op). `intensity` is an expression in ffmpeg's own variables - usually a sum of transition windows.
 */
export function leakExpr(channel: 'r' | 'g' | 'b', w: number, h: number, intensity: string): string {
  const R = leakRadius(w, h);
  const d = `(hypot(X-${(LEAK.at.x * w).toFixed(2)},Y-${(LEAK.at.y * h).toFixed(2)})/${R.toFixed(2)})`;
  const t = `clip(${d}/${LEAK.mid},0,1)`;
  const c0 = LEAK.inner[channel];
  const c1 = LEAK.middle[channel];
  // inside `mid`: colour and alpha run from inner to middle; from `mid` to `edge`: the middle colour fading out
  const inside = `(${c0}+${c1 - c0}*${t})*(${LEAK.inner.a}+${(LEAK.middle.a - LEAK.inner.a).toFixed(4)}*${t})`;
  const outer = `${c1}*${LEAK.middle.a}*(1-(${d}-${LEAK.mid})/${(LEAK.edge - LEAK.mid).toFixed(4)})`;
  return `clip((${intensity})*if(lte(${d},${LEAK.mid}),${inside},if(lte(${d},${LEAK.edge}),${outer},0)),0,255)`;
}

/** The VHS scan lines: `on` dark rows every `period` rows, at this fraction of black. Matches the preview's CSS. */
export const SCANLINES = {period: 4, on: 2, darkest: 0.25} as const;

/** How much of the picture a scan-line row keeps, 0..1, for an effect of `amount`. */
export const scanlineKeep = (amount: number) => 1 - SCANLINES.darkest * amount;

const rgba = (c: {r: number; g: number; b: number}, a: number) => `rgba(${c.r},${c.g},${c.b},${a})`;

/** The leak as the CSS the preview and Remotion paint, so neither can drift from what ffmpeg draws. */
export const leakGradientCss = () =>
  `radial-gradient(circle at ${LEAK.at.x * 100}% ${LEAK.at.y * 100}%, ${rgba(LEAK.inner, LEAK.inner.a)}, ${rgba(LEAK.middle, LEAK.middle.a)} ${LEAK.mid * 100}%, rgba(0,0,0,0) ${LEAK.edge * 100}%)`;

/** The scan lines as CSS, from the same numbers the export's geq uses. */
export function scanlinesCss(amount: number): string {
  const dark = `rgba(0,0,0,${SCANLINES.darkest * amount})`;
  return `repeating-linear-gradient(0deg, ${dark} 0px, ${dark} ${SCANLINES.on}px, transparent ${SCANLINES.on}px, transparent ${SCANLINES.period}px)`;
}

/**
 * Glass panels (stat cards, growth charts, glass captions) blur the picture behind them. The canvas cannot blur
 * what it is not drawing, so it marks the panel's shape on an under-layer and ffmpeg blurs the picture there.
 * In pixels at 1080p; scale by `u` for other sizes.
 */
export const GLASS_BLUR = 18;

/** The highlighter is multiplied into the picture at this strength, like a real marker pen. */
export const HIGHLIGHT_ALPHA = 0.45;
