// Bengali shaping proof for the built-in overlay renderer.
//
// The canvas library (@napi-rs/canvas, Skia) draws a Bengali string with fillText. We draw the same string a
// second time from an independent reference: HarfBuzz (harfbuzzjs, WASM) shapes it with the same font file and we
// fill the glyph outlines it returns. If the canvas shapes Bengali properly (conjuncts, reph, pre-base vowel signs,
// ya-/ra-phala) both pictures cover the same pixels. As a negative control we also draw the string *unshaped*
// (every code point shaped on its own, which is what a library without complex shaping produces: separate
// letters with visible hasant and dotted circles) and check that the metric tells the two apart.
import fs from 'node:fs';
import zlib from 'node:zlib';
import {createCanvas, GlobalFonts, Path2D, type SKRSContext2D} from '@napi-rs/canvas';
import * as hb from 'harfbuzzjs';

/** Conjuncts (ক্ষ জ্ঞ ন্ত্র স্ত্র ক্ত শ্চ), reph (র্ক), ra-phala (ক্র), ya-phala (ক্য), pre-base and split vowels. */
export const BANGLA_SAMPLES = ['ক্ষ জ্ঞ ন্ত্র স্ত্র ক্ত শ্চ', 'র্ক ক্র ক্য দ্ধ ঙ্গ', 'কি কী কে কৈ কো কৌ কৃ', 'বাংলা যুক্তাক্ষর পরীক্ষা', 'বিজ্ঞান ও প্রযুক্তি ২০২৬'];

export interface ShapeReport {
  text: string;
  /** glyph ids HarfBuzz produced */
  glyphs: number;
  /** HarfBuzz inserted a dotted circle (a mark with no base) or a missing glyph (.notdef) */
  dottedCircle: boolean;
  notdef: boolean;
  /** ink overlap (intersection / union) canvas vs HarfBuzz reference, 0..1 */
  iou: number;
  /** ink overlap canvas vs the unshaped negative control */
  iouUnshaped: number;
  /** canvas measureText width vs HarfBuzz advance (ratio) */
  widthRatio: number;
}

const SIZE = 96;

function shape(font: hb.Font, text: string) {
  const buf = new hb.Buffer();
  buf.addText(text);
  buf.guessSegmentProperties();
  hb.shape(font, buf);
  const infos = buf.getGlyphInfos();
  const pos = buf.getGlyphPositions();
  return infos.map((g, i) => ({gid: g.codepoint, ...pos[i]}));
}

function drawGlyphs(ctx: SKRSContext2D, font: hb.Font, upem: number, glyphs: {gid: number; xAdvance: number; xOffset: number; yOffset: number}[], x0: number, base: number) {
  const k = SIZE / upem;
  let x = x0;
  for (const g of glyphs) {
    const d = font.glyphToPath(g.gid);
    if (d) {
      ctx.save();
      ctx.translate(x + g.xOffset * k, base - g.yOffset * k);
      ctx.scale(k, -k);
      ctx.fill(new Path2D(d));
      ctx.restore();
    }
    x += g.xAdvance * k;
  }
  return x - x0;
}

function ink(ctx: SKRSContext2D, w: number, h: number) {
  const d = ctx.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = d[i * 4 + 3] > 96 ? 1 : 0;
  return out;
}
const iouOf = (a: Uint8Array, b: Uint8Array) => {
  let inter = 0;
  let uni = 0;
  for (let i = 0; i < a.length; i++) {
    inter += a[i] & b[i];
    uni += a[i] | b[i];
  }
  return uni ? inter / uni : 1;
};

/** WOFF 1.0 → plain sfnt (TrueType/OpenType) bytes, so HarfBuzz can read the very file the renderer uses. */
export function woffToSfnt(woff: Buffer): Buffer {
  if (woff.toString('latin1', 0, 4) !== 'wOFF') return woff;
  const flavor = woff.readUInt32BE(4);
  const num = woff.readUInt16BE(12);
  const tables: {tag: string; data: Buffer; checksum: number}[] = [];
  for (let i = 0; i < num; i++) {
    const e = 44 + i * 20;
    const off = woff.readUInt32BE(e + 4);
    const comp = woff.readUInt32BE(e + 8);
    const orig = woff.readUInt32BE(e + 12);
    const raw = woff.subarray(off, off + comp);
    tables.push({tag: woff.toString('latin1', e, e + 4), data: comp < orig ? zlib.inflateSync(raw) : Buffer.from(raw), checksum: woff.readUInt32BE(e + 16)});
  }
  const head = 12 + 16 * num;
  const pad = (n: number) => (n + 3) & ~3;
  const out = Buffer.alloc(head + tables.reduce((a, t) => a + pad(t.data.length), 0));
  let es = 0;
  while (1 << (es + 1) <= num) es++;
  out.writeUInt32BE(flavor, 0);
  out.writeUInt16BE(num, 4);
  out.writeUInt16BE((1 << es) * 16, 6);
  out.writeUInt16BE(es, 8);
  out.writeUInt16BE(num * 16 - (1 << es) * 16, 10);
  let off = head;
  tables.forEach((t, i) => {
    const e = 12 + i * 16;
    out.write(t.tag, e, 'latin1');
    out.writeUInt32BE(t.checksum, e + 4);
    out.writeUInt32BE(off, e + 8);
    out.writeUInt32BE(t.data.length, e + 12);
    t.data.copy(out, off);
    off += pad(t.data.length);
  });
  return out;
}

/** A 0/1 ink mask cropped to its bounding box. */
export interface Mask {
  w: number;
  h: number;
  px: Uint8Array;
}

/** Crop a full-size 0/1 mask to the box around its ink. */
export function cropMask(px: Uint8Array, w: number, h: number): Mask {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px[y * w + x]) (x0 = Math.min(x0, x)), (y0 = Math.min(y0, y)), (x1 = Math.max(x1, x)), (y1 = Math.max(y1, y));
  if (x1 < 0) return {w: 0, h: 0, px: new Uint8Array(0)};
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const out = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) out[y * cw + x] = px[(y + y0) * w + x + x0];
  return {w: cw, h: ch, px: out};
}

/** Overlap of two cropped masks laid on top of each other at their top-left corners. */
export function maskIou(a: Mask, b: Mask) {
  const w = Math.max(a.w, b.w), h = Math.max(a.h, b.h);
  let inter = 0, uni = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = x < a.w && y < a.h ? a.px[y * a.w + x] : 0;
      const q = x < b.w && y < b.h ? b.px[y * b.w + x] : 0;
      inter += p & q;
      uni += p | q;
    }
  return uni ? inter / uni : 1;
}

/**
 * One word drawn from HarfBuzz at `size` px: shaped (the reference) and unshaped (every code point on its own, the
 * negative control), as cropped ink masks, plus whether HarfBuzz needed a dotted circle or a missing glyph.
 */
export function harfbuzzWord(fontFile: string, word: string, size: number) {
  const data = woffToSfnt(fs.readFileSync(fontFile));
  const face = new hb.Face(new hb.Blob(new Uint8Array(data)));
  const font = new hb.Font(face);
  const upem = face.upem;
  const glyphs = shape(font, word);
  const k = size / upem;
  const W = Math.ceil(glyphs.reduce((s, g) => s + g.xAdvance, 0) * k * 1.5) + size * 2;
  const H = size * 3;
  const draw = (unshaped: boolean) => {
    const c = createCanvas(W, H);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#000';
    let x = size;
    const one = (gs: ReturnType<typeof shape>) => {
      for (const g of gs) {
        const d = font.glyphToPath(g.gid);
        if (d) {
          ctx.save();
          ctx.translate(x + g.xOffset * k, size * 2 - g.yOffset * k);
          ctx.scale(k, -k);
          ctx.fill(new Path2D(d));
          ctx.restore();
        }
        x += g.xAdvance * k;
      }
    };
    if (unshaped) for (const ch of [...word]) one(shape(font, ch));
    else one(glyphs);
    return cropMask(ink(ctx, W, H), W, H);
  };
  const dotted = font.nominalGlyph(0x25cc);
  return {shaped: draw(false), unshaped: draw(true), dottedCircle: dotted !== undefined && glyphs.some((g) => g.gid === dotted), notdef: glyphs.some((g) => g.gid === 0)};
}

/**
 * Shape and draw each sample three ways; optionally write the pictures (canvas / reference / unshaped) as PNG.
 * `family` is the canvas family to draw with; the font file is registered under it unless that family already exists
 * (the renderer's own fonts are registered by server/overlay/fonts.ts).
 */
export function checkBanglaShaping(fontFile: string, family: string, pngDir?: string): ShapeReport[] {
  if (!GlobalFonts.has(family)) GlobalFonts.registerFromPath(fontFile, family);
  const data = woffToSfnt(fs.readFileSync(fontFile));
  const face = new hb.Face(new hb.Blob(new Uint8Array(data)));
  const font = new hb.Font(face);
  const upem = face.upem;
  const dotted = font.nominalGlyph(0x25cc);
  const reports: ShapeReport[] = [];
  BANGLA_SAMPLES.forEach((text, n) => {
    const glyphs = shape(font, text);
    const W = Math.ceil(glyphs.reduce((s, g) => s + g.xAdvance, 0) * (SIZE / upem)) + 160;
    const H = SIZE * 2;
    const base = Math.round(SIZE * 1.25);
    const mk = () => {
      const c = createCanvas(W, H);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#000';
      return {c, ctx};
    };
    // word by word, every word at the same x in all three pictures: what is compared is the shaping inside words.
    // (Spaces are left out on purpose: with split font files, as browsers do, a space may come from the Latin file.)
    const A = mk();
    A.ctx.font = `${SIZE}px "${family}"`;
    A.ctx.textBaseline = 'alphabetic';
    const R = mk();
    const U = mk();
    const space = shape(font, ' ')[0]?.xAdvance ?? upem / 4;
    let x = 40;
    let measured = 0;
    let refW = 0;
    for (const word of text.split(' ')) {
      A.ctx.fillText(word, x, base);
      measured += A.ctx.measureText(word).width;
      const w = drawGlyphs(R.ctx, font, upem, shape(font, word), x, base);
      refW += w;
      let ux = x;
      for (const ch of [...word]) ux += drawGlyphs(U.ctx, font, upem, shape(font, ch), ux, base);
      x += w + space * (SIZE / upem);
    }
    const a = ink(A.ctx, W, H);
    reports.push({
      text,
      glyphs: glyphs.length,
      dottedCircle: dotted !== undefined && glyphs.some((g) => g.gid === dotted),
      notdef: glyphs.some((g) => g.gid === 0),
      iou: iouOf(a, ink(R.ctx, W, H)),
      iouUnshaped: iouOf(a, ink(U.ctx, W, H)),
      widthRatio: measured / refW,
    });
    if (pngDir) {
      fs.mkdirSync(pngDir, {recursive: true});
      const sheet = createCanvas(W, H * 3);
      const s = sheet.getContext('2d');
      s.fillStyle = '#fff';
      s.fillRect(0, 0, W, H * 3);
      s.drawImage(A.c, 0, 0);
      s.drawImage(R.c, 0, H);
      s.drawImage(U.c, 0, H * 2);
      s.fillStyle = '#c00';
      s.font = '20px sans-serif';
      ['canvas fillText', 'HarfBuzz reference', 'unshaped (negative control)'].forEach((l, i) => s.fillText(l, 6, i * H + 24));
      fs.writeFileSync(`${pngDir}/${family.replace(/\s+/g, '-')}-${n}.png`, sheet.toBuffer('image/png'));
    }
  });
  return reports;
}
