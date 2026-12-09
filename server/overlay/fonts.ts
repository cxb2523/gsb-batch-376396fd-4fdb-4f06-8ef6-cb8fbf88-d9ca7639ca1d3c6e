// Fonts for the built-in overlay renderer: the same @fontsource files (SIL Open Font License) the editor loads,
// registered with the canvas library. Each weight of a family is registered from its Bengali and Latin subsets
// under one name, "<family> <weight>" (e.g. "Hind Siliguri 700"): the canvas library merges the subsets, but it does
// not choose between several weights of one family (it always took the last one), so fontCss() names the face.
// Text is shaped by HarfBuzz inside Skia (see tests/shaping.test.ts for the Bengali proof).
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {GlobalFonts} from '@napi-rs/canvas';
import {FONTS, FONT_WEIGHTS} from '../../shared/fonts';
import {platform} from '../../shared/overlay/fontcss';

const require = createRequire(import.meta.url);
let done = false;
const registered = new Set<string>();

const slug = (family: string) => family.toLowerCase().replace(/\s+/g, '-');

/** Font files of one family (all weights we load, Bengali + Latin subsets). */
export function fontFiles(family: string): string[] {
  return Object.values(fontFilesByWeight(family)).flat();
}

/** Font files of one family by weight. */
export function fontFilesByWeight(family: string): Record<number, string[]> {
  let dir: string;
  try {
    dir = path.join(path.dirname(require.resolve(`@fontsource/${slug(family)}/package.json`)), 'files');
  } catch {
    return {};
  }
  const weights = FONT_WEIGHTS[family as keyof typeof FONT_WEIGHTS] ?? [400, 700];
  const out: Record<number, string[]> = {};
  for (const w of weights) {
    for (const sub of ['bengali', 'latin', 'latin-ext']) {
      const f = path.join(dir, `${slug(family)}-${sub}-${w}-normal.woff`);
      if (fs.existsSync(f)) (out[w] ??= []).push(f);
    }
  }
  return out;
}

/** Register every bundled family once, one alias per weight ("Inter 700"). Returns the aliases registered. */
export function registerFonts(): string[] {
  if (!done) {
    done = true;
    platform.fontAliases = true;
    for (const fam of FONTS) {
      for (const [w, files] of Object.entries(fontFilesByWeight(fam))) {
        for (const f of files) if (GlobalFonts.registerFromPath(f, `${fam} ${w}`)) registered.add(`${fam} ${w}`);
      }
    }
  }
  return [...registered];
}
