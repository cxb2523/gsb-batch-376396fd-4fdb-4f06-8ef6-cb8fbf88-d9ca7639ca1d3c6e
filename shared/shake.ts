// Camera shake, in one place because two renderers have to agree about it: the export builds an ffmpeg expression
// from these numbers and the editor's preview computes them directly. If they drift apart, what you watch stops
// matching what you get.
//
// The shake is a sum of two sine waves per axis, at frequencies that do not divide into each other, so the movement
// never repeats in a way the eye can follow. It is smooth on purpose: a per-frame random offset reads as noise or a
// broken file, while a real hand-held camera drifts.

/** Extra zoom while shaking, so the moved frame never shows an edge. A fraction of the picture. */
export const SHAKE_HEADROOM = 0.09;

/** The largest offset at full strength, as a fraction of the frame width. ~14 px at 1920. */
export const SHAKE_MAX = 0.0075;

/** Hz. Two per axis, deliberately not multiples of each other, and different between the axes. */
export const SHAKE_FREQ = {x: [11.0, 19.3], y: [13.7, 23.1]} as const;

/** Weights of the two waves on each axis; they add up to 1, so `amount` stays the real ceiling. */
export const SHAKE_MIX = {x: [0.6, 0.4], y: [0.5, 0.5]} as const;

/** The offset at timeline second `t`, as a fraction of the frame width (so it scales with the picture). */
export function shakeOffset(t: number, amount: number): {x: number; y: number} {
  const wave = (axis: 'x' | 'y') =>
    SHAKE_MAX * amount * (SHAKE_MIX[axis][0] * Math.sin(t * SHAKE_FREQ[axis][0]) + SHAKE_MIX[axis][1] * Math.sin(t * SHAKE_FREQ[axis][1]));
  return {x: wave('x'), y: wave('y')};
}

/**
 * The same wave as an ffmpeg expression, in the same units, where `tv` is the expression for the current second
 * (`it` inside zoompan). Kept beside `shakeOffset` so the two cannot be changed apart.
 */
export function shakeExpr(tv: string, amount: number, axis: 'x' | 'y'): string {
  const [f1, f2] = SHAKE_FREQ[axis];
  const [m1, m2] = SHAKE_MIX[axis];
  return `${SHAKE_MAX * amount}*(${m1}*sin(${tv}*${f1})+${m2}*sin(${tv}*${f2}))`;
}
