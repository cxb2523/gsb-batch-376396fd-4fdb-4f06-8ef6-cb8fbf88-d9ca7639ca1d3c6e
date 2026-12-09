// Canvas font strings for the built-in overlay renderer (server and browser preview).
import {FONTS, FONT_WEIGHTS} from '../fonts';

/**
 * Platform hooks, set by server/overlay on the server.
 * - Path2D: the browser's own, or @napi-rs/canvas's.
 * - fontAliases: on the server every loaded weight is registered as its own family ("Inter 700"), because the
 *   canvas library does not pick the right weight among several faces of one family. fontCss() then names the face.
 */
export const platform: {Path2D: typeof Path2D; fontAliases: boolean} = {Path2D: (globalThis as {Path2D?: typeof Path2D}).Path2D as typeof Path2D, fontAliases: false};

/** The face a browser picks for a weight (CSS Fonts 4 font matching), among the loaded weights. */
export function nearestWeight(available: number[], want: number): number {
  const av = [...available].sort((a, b) => a - b);
  if (!av.length) return want;
  if (av.includes(want)) return want;
  const up = av.filter((w) => w > want);
  const down = av.filter((w) => w < want).reverse();
  if (want >= 400 && want <= 500) {
    const mid = up.filter((w) => w <= 500);
    return mid[0] ?? down[0] ?? up[0];
  }
  return want > 500 ? (up[0] ?? down[0]) : (down[0] ?? up[0]);
}

const known = (f: string | undefined): f is (typeof FONTS)[number] => !!f && (FONTS as readonly string[]).includes(f);

/** A canvas font string with Bengali fallbacks (Latin display fonts have no Bengali glyphs). */
export function fontCss(family: string | undefined, sizePx: number, weight: number | string = 700, italic = false): string {
  const fam = known(family) ? family : 'Hind Siliguri';
  const w = typeof weight === 'number' ? weight : Number.parseInt(weight, 10) || 400;
  const size = `${Math.max(1, sizePx).toFixed(2)}px`;
  const it = italic ? 'italic ' : '';
  if (!platform.fontAliases) return `${it}${w} ${size} "${fam}", "Hind Siliguri", "Noto Sans Bengali", sans-serif`;
  const face = (f: (typeof FONTS)[number]) => nearestWeight(FONT_WEIGHTS[f], w);
  const wf = face(fam);
  // like a browser, embolden synthetically only when a bold weight is asked for and the font has no bold face
  const req = w >= 600 && wf < 600 ? w : wf;
  return `${it}${req} ${size} "${fam} ${wf}", "Hind Siliguri ${face('Hind Siliguri')}", "Noto Sans Bengali ${face('Noto Sans Bengali')}", sans-serif`;
}
