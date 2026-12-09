// Prints the Bengali shaping proof for the built-in renderer and writes the pictures to ./.cache/shaping
// (canvas fillText / HarfBuzz reference / unshaped negative control, one sheet per sample).
// npx tsx scripts/bangla-shaping-check.ts
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {fontFiles, registerFonts} from '../server/overlay/fonts';
import {checkBanglaShaping} from '../tests/lib/shaping';
import {BENGALI_FONTS} from '../shared/fonts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.cache', 'shaping');
// the renderer's own fonts (@fontsource WOFF, registered per weight) and two independent TrueType files
registerFonts();
const fonts: [string, string][] = [];
for (const fam of BENGALI_FONTS) {
  for (const f of fontFiles(fam)) {
    const m = /-bengali-(\d+)-normal\.woff$/.exec(f);
    if (m) fonts.push([f, `${fam} ${m[1]}`]);
  }
}
fonts.push([path.join(root, 'node_modules/@expo-google-fonts/noto-sans-bengali/400Regular/NotoSansBengali_400Regular.ttf'), 'TTF Noto Sans Bengali']);
fonts.push([path.join(root, 'node_modules/@expo-google-fonts/hind-siliguri/700Bold/HindSiliguri_700Bold.ttf'), 'TTF Hind Siliguri']);
let bad = 0;
for (const [file, family] of fonts) {
  for (const r of checkBanglaShaping(file, family, out)) {
    const ok = !r.dottedCircle && !r.notdef && r.iou > 0.9 && r.iouUnshaped < r.iou - 0.1;
    if (!ok) bad++;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${family.padEnd(22)} ${r.text.padEnd(28)} glyphs=${r.glyphs} dotted=${r.dottedCircle} notdef=${r.notdef} IoU(ref)=${r.iou.toFixed(3)} IoU(unshaped)=${r.iouUnshaped.toFixed(3)} width=${r.widthRatio.toFixed(3)}`);
  }
}
console.log(bad ? `${bad} sample(s) failed` : `Bengali shaping: all ${fonts.length * 5} samples match the HarfBuzz reference`);
process.exit(bad ? 1 : 0);
