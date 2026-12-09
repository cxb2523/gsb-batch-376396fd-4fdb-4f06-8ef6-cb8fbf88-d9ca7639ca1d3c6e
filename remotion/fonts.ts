// Fonts bundled locally (no internet needed at render time).
import '../shared/fontfaces';
import {continueRender, delayRender} from 'remotion';
import {FONTS} from '../shared/fonts';
export {BENGALI_FONTS, LATIN_FONTS, FONTS, fontStack} from '../shared/fonts';

let loaded = false;
/** Make Remotion wait until the fonts are really loaded before capturing frames. */
export function loadFonts() {
  if (loaded || typeof document === 'undefined') return;
  loaded = true;
  const handle = delayRender('Loading fonts');
  const sample = 'বাংলা Abc';
  Promise.all(FONTS.flatMap((f) => ['400', '700', '900'].map((w) => document.fonts.load(`${w} 40px "${f}"`, sample))))
    .catch((e) => console.warn('font load failed', e))
    .finally(() => continueRender(handle));
}
