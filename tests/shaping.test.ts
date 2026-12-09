// Bengali text shaping in the built-in overlay renderer (@napi-rs/canvas). For each sample (conjuncts, reph,
// ra-/ya-phala, pre-base vowel signs, Bengali digits) the canvas drawing must cover the same pixels as an independent
// HarfBuzz reference (harfbuzzjs) with the same font file, HarfBuzz must produce no dotted circle and no missing
// glyph, and the drawing must clearly differ from the unshaped negative control. (Words are compared one by one.)
import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {ROOT} from '../server/config.mjs';
import {fontFiles, registerFonts} from '../server/overlay/fonts';
import {checkBanglaShaping, type ShapeReport} from './lib/shaping';
import {BENGALI_FONTS} from '../shared/fonts';

function assertShaped(reports: ShapeReport[], label: string) {
  assert.ok(reports.length >= 5);
  for (const r of reports) {
    assert.equal(r.dottedCircle, false, `${label}: dotted circle in "${r.text}"`);
    assert.equal(r.notdef, false, `${label}: missing glyph in "${r.text}"`);
    assert.ok(r.iou > 0.9, `${label}: "${r.text}" does not match the HarfBuzz reference (IoU ${r.iou.toFixed(3)})`);
    assert.ok(r.iouUnshaped < r.iou - 0.1, `${label}: "${r.text}" looks like the unshaped control (IoU ${r.iouUnshaped.toFixed(3)} vs ${r.iou.toFixed(3)})`);
    assert.ok(Math.abs(r.widthRatio - 1) < 0.02, `${label}: "${r.text}" width differs from HarfBuzz (${r.widthRatio.toFixed(3)})`);
  }
}

test('Bengali shaping: every Bengali font face the renderer registers (@fontsource WOFF) matches HarfBuzz', () => {
  const faces = registerFonts();
  let n = 0;
  for (const family of BENGALI_FONTS) {
    for (const file of fontFiles(family)) {
      const m = /-bengali-(\d+)-normal\.woff$/.exec(file);
      if (!m) continue;
      const face = `${family} ${m[1]}`;
      assert.ok(faces.includes(face), `${face} registered`);
      assertShaped(checkBanglaShaping(file, face), face);
      n++;
    }
  }
  assert.ok(n >= 14, `${n} faces checked`);
});

test('Bengali shaping: full TrueType fonts too (independent files, registered under test names)', () => {
  const ttf = (p: string) => path.join(ROOT, 'node_modules', '@expo-google-fonts', p);
  assertShaped(checkBanglaShaping(ttf('noto-sans-bengali/400Regular/NotoSansBengali_400Regular.ttf'), 'Shaping Test Noto'), 'Noto Sans Bengali TTF');
  assertShaped(checkBanglaShaping(ttf('hind-siliguri/700Bold/HindSiliguri_700Bold.ttf'), 'Shaping Test Hind'), 'Hind Siliguri TTF');
});
