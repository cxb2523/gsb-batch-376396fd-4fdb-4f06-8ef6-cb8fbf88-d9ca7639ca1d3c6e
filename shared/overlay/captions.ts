// Caption styles for the built-in overlay renderer. All nineteen presets of the editor are drawn here, word by
// word, following the optional Remotion composition (remotion/Composition.tsx, Captions). Effects are per word,
// never per letter, so Bengali conjuncts stay whole.
import type {CaptionStyle, Word} from '../types';
import {capTlToSrc, type PlacedCaption} from '../timeline';
import {spring} from './anim';
import {fontCss} from './fontcss';
import {baselineIn, boxShadow, cssLinearGradient, paintText, rrect, setShadow, type Ctx, type Shadow, type TextPaint} from './text';
import {underFill, type UnderPass} from './graphics';

/** The nine original presets and the ten newer ones. */
export const CAPTION_PRESETS = ['classic', 'karaoke', 'lime', 'stagger', 'kinetic', 'box', 'outline', 'neon', 'minimal', 'lectureBar', 'underline', 'gradient', 'shadow3d', 'reveal', 'bounce', 'duo', 'glass', 'tag', 'focus'] as const;

/** Words with timings; when there are none, the words are spread evenly over the line. */
export function wordsOf(c: PlacedCaption): Word[] {
  if (c.words && c.words.length) return c.words;
  const parts = c.text.split(/\s+/).filter(Boolean);
  const d = (c.srcEnd - c.srcStart) / Math.max(1, parts.length);
  return parts.map((w, i) => ({w, t0: c.srcStart + i * d, t1: c.srcStart + (i + 1) * d}));
}

interface WordBox {
  text: string;
  size: number;
  weight: number;
  /** margins left/right and chip padding, px */
  ml: number;
  mr: number;
  padX: number;
  /** measured text width */
  tw: number;
  /** the gap after the word is a space character: like CSS, it does not count at the end of a line */
  space?: boolean;
  draw: (ctx: Ctx, x: number, top: number, lineH: number, w: WordBox) => void;
}

/** Draw the caption that is on screen at timeline time `t`. */
export function drawCaption(ctx: Ctx, c: PlacedCaption, style: CaptionStyle, t: number, W: number, H: number, fps: number, under?: {under?: UnderPass; paint?: (f: () => void) => void}) {
  const u = Math.min(W, H) / 1080;
  const preset = style.preset ?? 'classic';
  const lt = t - c.start;
  const srcT = capTlToSrc(c, t);
  const up = (s: string) => (style.uppercase || preset === 'outline' ? s.toUpperCase() : s);
  const words = wordsOf(c).map((w) => ({...w, w: up(w.w)}));
  const cur = words.findIndex((w) => srcT >= w.t0 && srcT < w.t1);
  const k = style.animation === 'pop' ? spring(Math.round(lt * fps), fps, {damping: 12, stiffness: 200}) : 1;
  const opacity = style.animation === 'fade' ? Math.min(1, lt / 0.15) : 1;
  const size = style.size * u;
  const family = style.font;
  const weight = style.weight ?? 800;
  const baseStroke = style.stroke ? style.stroke * u : 0;
  const baseShadow: Shadow[] = style.background ? [] : [{y: 3, blur: 12, color: 'rgba(0,0,0,.7)'}];
  const wordPop = (i: number) => spring(Math.max(0, Math.round((srcT - words[i].t0) * fps)), fps, {damping: 11, stiffness: 220});
  const maxW = style.maxWidth * W;

  // a word drawn as text with a paint; transforms are around the word's centre like a CSS inline-block
  const textWord = (text: string, opts: {size?: number; weight?: number; ml?: number; mr?: number; space?: boolean; padX?: number; paint: (ctx: Ctx, cx: number, cy: number, w: number, h: number) => TextPaint | null; tf?: {dx?: number; dy?: number; scale?: number; rot?: number; alpha?: number; blur?: number}; chip?: {fill: string; radius: number; shadow?: Shadow}; under?: (ctx: Ctx, x: number, top: number, lineH: number, w: number) => void}): WordBox => {
    const sz = opts.size ?? size;
    const wt = opts.weight ?? weight;
    ctx.font = fontCss(family, sz, wt);
    const tw = ctx.measureText(text).width;
    return {
      text,
      size: sz,
      weight: wt,
      ml: opts.ml ?? 0,
      mr: opts.mr ?? 0,
      padX: opts.padX ?? 0,
      tw,
      space: opts.space,
      draw: (cx2, x, top, lineH, wb) => {
        const bw = wb.tw + 2 * wb.padX;
        const cx = x + bw / 2;
        const cy = top + lineH / 2;
        const tf = opts.tf ?? {};
        cx2.save();
        if (tf.alpha !== undefined) cx2.globalAlpha *= Math.max(0, Math.min(1, tf.alpha));
        if (cx2.globalAlpha <= 0) return cx2.restore();
        cx2.translate(cx + (tf.dx ?? 0), cy + (tf.dy ?? 0));
        if (tf.rot) cx2.rotate((tf.rot * Math.PI) / 180);
        if (tf.scale !== undefined) cx2.scale(tf.scale, tf.scale);
        if (tf.blur) cx2.filter = `blur(${tf.blur}px)`;
        if (opts.chip) {
          if (opts.chip.shadow) boxShadow(cx2, -bw / 2, -lineH / 2, bw, lineH, opts.chip!.radius, opts.chip.shadow);
          rrect(cx2, -bw / 2, -lineH / 2, bw, lineH, opts.chip.radius);
          cx2.fillStyle = opts.chip.fill;
          cx2.fill();
        }
        if (opts.under) opts.under(cx2, -bw / 2 + wb.padX, -lineH / 2, lineH, wb.tw);
        cx2.font = fontCss(family, wb.size, wb.weight);
        cx2.textAlign = 'center';
        const p = opts.paint(cx2, 0, 0, wb.tw, lineH);
        if (p) paintText(cx2, text, 0, baselineIn(cx2, -lineH / 2, lineH), p);
        cx2.restore();
      },
    };
  };

  let boxes: WordBox[] = [];
  let lineHeight = 1.3;
  let groups: WordBox[][] | null = null; // fixed lines (stagger)
  let container: null | ((x: number, y: number, w: number, h: number) => void) = null;
  let padX = 0;
  let padY = 0;
  let fullBar: {fill: string} | null = null;
  const em = (e: number, sz = size) => e * sz;
  const plain = (fill: string, extra: Partial<TextPaint> = {}): TextPaint => ({fill, stroke: baseStroke, shadows: baseShadow, ...extra});
  const bgBox = () => {
    if (!style.background) return;
    padX = 22 * u;
    padY = 8 * u;
    container = (x, y, w, h) => {
      rrect(ctx, x, y, w, h, 10 * u);
      ctx.fillStyle = style.background;
      ctx.fill();
    };
  };

  switch (preset) {
    case 'karaoke':
      boxes = words.map((w, i) => textWord(w.w, {mr: em(0.25), tf: {scale: i === cur ? 1.08 : 1}, paint: () => plain(srcT >= w.t0 ? style.highlight : style.color)}));
      bgBox();
      break;
    case 'lime':
      boxes = words.map((w, i) =>
        textWord(w.w, {
          weight: 900,
          mr: em(0.25),
          tf: {scale: i === cur ? 1 + 0.1 * wordPop(i) : 1},
          paint: (c, _x, _y, tw, lh) => ({
            fill: cssLinearGradient(c, 180, -tw / 2, -lh / 2, tw, lh, i === cur ? [[0, '#f6ff7a'], [1, style.highlight]] : [[0, '#ffffff'], [1, '#d8ff3a']]),
            shadows: [{y: 4, blur: 10, color: 'rgba(0,0,0,.6)'}],
          }),
        }),
      );
      break;
    case 'stagger': {
      lineHeight = 1.05;
      const shown = words.map((w, i) => ({w, i})).filter(({w}) => srcT >= w.t0);
      groups = [];
      shown.forEach(({w, i}, n) => {
        const li = Math.floor(n / 2);
        const s = wordPop(i);
        const sz = size * (li % 2 === 0 ? 1.15 : 0.9);
        const box = textWord(w.w, {size: sz, weight: 900, mr: em(0.3, sz), tf: {dy: (1 - s) * 30 * u, scale: 0.7 + 0.3 * s, alpha: Math.min(1, s * 2)}, paint: () => plain(li % 2 === 0 ? style.color : style.highlight)});
        if (n % 2 === 0) groups!.push([box]);
        else groups![groups!.length - 1].push(box);
      });
      break;
    }
    case 'kinetic': {
      if (cur < 0) return;
      const s = wordPop(cur);
      boxes = [textWord(words[cur].w, {size: size * 1.8, weight: 900, tf: {scale: 0.5 + 0.5 * s}, paint: () => plain(cur % 3 === 1 ? style.highlight : style.color)})];
      break;
    }
    case 'minimal': {
      // the line as plain text: words separated by spaces
      ctx.font = fontCss(family, size * 0.75, 500);
      const space = ctx.measureText(' ').width;
      boxes = c.text
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => textWord(up(w), {size: size * 0.75, weight: 500, mr: space, space: true, paint: () => ({fill: style.color, shadows: [{y: 2, blur: 8, color: 'rgba(0,0,0,.8)'}]})}));
      break;
    }
    case 'box':
      boxes = words.map((w, i) =>
        textWord(w.w, {ml: 0.08 * size, mr: 0.08 * size, padX: 0.18 * size, chip: i === cur ? {fill: style.highlight, radius: 0.18 * size} : undefined, paint: () => (i === cur ? {fill: '#000', stroke: baseStroke} : plain(style.color))}),
      );
      break;
    case 'outline':
      boxes = words.map((w, i) => textWord(w.w, {weight: 900, mr: em(0.25), paint: () => ({fill: i === cur ? style.highlight : style.color, stroke: Math.max(6, style.stroke) * u, shadows: baseShadow})}));
      break;
    case 'neon':
      boxes = words.map((w, i) =>
        textWord(w.w, {
          mr: em(0.25),
          paint: () => ({fill: i === cur ? '#fff' : style.color, shadows: [8, 22, 44].map((b) => ({blur: b * u, color: style.highlight}))}),
        }),
      );
      break;
    case 'lectureBar': {
      const sz = size * 0.85;
      fullBar = {fill: style.background || 'rgba(8,10,14,0.72)'};
      padY = 10 * u;
      boxes = words.map((w, i) =>
        textWord(w.w, {
          size: sz,
          weight: style.weight ?? 600,
          mr: em(0.25, sz),
          under: (cx, x, top, lh, tw) => {
            if (i !== cur) return;
            cx.fillStyle = style.highlight;
            cx.fillRect(x, top + lh - 4 * u, tw, 4 * u);
          },
          paint: () => ({fill: style.color}),
        }),
      );
      break;
    }
    case 'underline':
      boxes = words.map((w, i) => {
        const p = i < cur ? 1 : i === cur ? Math.min(1, Math.max(0, (srcT - w.t0) / Math.max(0.05, w.t1 - w.t0))) : 0;
        return textWord(w.w, {
          mr: em(0.28),
          under: (cx, x, top, lh, tw) => {
            if (p <= 0) return;
            rrect(cx, x, top + lh + 0.04 * size - 0.12 * size, tw * p, 0.12 * size, 0.06 * size);
            cx.fillStyle = style.highlight;
            cx.fill();
          },
          paint: () => plain(style.color),
        });
      });
      break;
    case 'gradient':
      boxes = words.map((w, i) =>
        textWord(w.w, {
          weight: 900,
          mr: em(0.25),
          tf: {scale: i === cur ? 1 + 0.08 * wordPop(i) : 1},
          paint: (c, _x, _y, tw, lh) => ({
            fill: i === cur ? cssLinearGradient(c, 180, -tw / 2, -lh / 2, tw, lh, [[0, '#ffffff'], [1, '#ffe6fb']]) : cssLinearGradient(c, 135, -tw / 2, -lh / 2, tw, lh, [[0, style.highlight], [1, '#ff4fd8']]),
            shadows: [i === cur ? {blur: 14 * u, color: '#ff4fd8'} : {y: 4, blur: 10, color: 'rgba(0,0,0,.6)'}],
          }),
        }),
      );
      break;
    case 'shadow3d':
      boxes = words.map((w, i) =>
        textWord(w.w, {
          weight: 900,
          mr: em(0.28),
          tf: {dy: i === cur ? -6 * u * wordPop(i) : 0},
          paint: () => ({fill: style.color, shadows: [{y: 14 * u, blur: 20 * u, color: 'rgba(0,0,0,.55)'}, ...Array.from({length: 6}, (_, d) => ({x: (6 - d) * 1.5 * u, y: (6 - d) * 1.5 * u, blur: 0, color: style.highlight}))]}),
        }),
      );
      break;
    case 'reveal':
      boxes = words.map((w, i) => {
        const s = srcT >= w.t0 ? wordPop(i) : 0;
        return textWord(w.w, {mr: em(0.25), tf: {alpha: Math.min(1, s * 1.6), dy: (1 - s) * 18 * u}, paint: () => plain(i === cur ? style.highlight : style.color)});
      });
      break;
    case 'bounce':
      boxes = words.map((w, i) => {
        const s = i === cur ? wordPop(i) : 0;
        return textWord(w.w, {weight: 900, ml: em(0.3 * s), mr: em(0.25 + 0.3 * s), tf: i === cur ? {dy: -14 * u * Math.sin(Math.min(1, s) * Math.PI), scale: 1 + 0.22 * s} : {}, paint: () => plain(i === cur ? style.highlight : style.color)});
      });
      break;
    case 'duo':
      lineHeight = 1.12;
      boxes = words.map((w, i) =>
        textWord(w.w, {
          weight: 900,
          ml: i === cur ? em(0.12) : 0,
          mr: i === cur ? em(0.34) : em(0.22),
          tf: {rot: (((i * 37) % 7) - 3) * 0.8, scale: i === cur ? 1 + 0.15 * wordPop(i) : 1},
          paint: () => ({fill: i % 2 ? style.highlight : style.color, stroke: Math.max(5, style.stroke) * u, shadows: baseShadow}),
        }),
      );
      break;
    case 'glass':
      padX = 28 * u;
      padY = 12 * u;
      container = (x, y, w, h) => {
        // the picture behind the glass is blurred by the renderer; this marks the panel's shape for it, through the
        // same helper the glass cards use, so the mask is drawn the one way everywhere
        if (underFill({ctx, under: under?.under, paint: under?.paint}, 'blur', () => {
          rrect(ctx, x, y, w, h, 22 * u);
          ctx.globalAlpha = 1;
          ctx.fillStyle = '#fff';
          ctx.fill();
        })) return;
        rrect(ctx, x, y, w, h, 22 * u);
        ctx.fillStyle = 'rgba(255,255,255,0.14)';
        ctx.fill();
        ctx.lineWidth = 2 * u;
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        rrect(ctx, x + u, y + u, w - 2 * u, h - 2 * u, 22 * u);
        ctx.stroke();
      };
      boxes = words.map((w, i) => textWord(w.w, {weight: style.weight ?? 700, mr: em(0.25), paint: () => ({fill: i === cur ? style.highlight : style.color, shadows: [{y: 2, blur: 8, color: 'rgba(0,0,0,.35)'}]})}));
      break;
    case 'tag':
      lineHeight = 1.25;
      boxes = words.map((w, i) =>
        textWord(w.w, {
          weight: 900,
          ml: 0.07 * size,
          mr: 0.07 * size,
          padX: 0.22 * size,
          tf: i === cur ? {rot: -3, scale: 1 + 0.12 * wordPop(i)} : {},
          chip: {fill: i === cur ? style.highlight : 'rgba(10,10,14,0.82)', radius: 0.16 * size, shadow: i === cur ? {y: 8 * u, blur: 20 * u, color: 'rgba(0,0,0,.45)'} : undefined},
          paint: () => ({fill: i === cur ? '#0b0b0b' : style.color}),
        }),
      );
      break;
    case 'focus':
      boxes = words.map((w, i) => textWord(w.w, {mr: em(0.25), tf: {alpha: i === cur ? 1 : 0.42, blur: i === cur ? 0 : 1.2 * u, scale: i === cur ? 1 + 0.1 * wordPop(i) : 1}, paint: () => plain(i === cur ? style.highlight : style.color)}));
      break;
    default: {
      // classic: the spoken word in the highlight colour, words separated by spaces
      ctx.font = fontCss(family, size, weight);
      const space = ctx.measureText(' ').width;
      boxes = words.map((w, i) => textWord(w.w, {mr: space, space: true, paint: () => plain(i === cur ? style.highlight : style.color)}));
      bgBox();
    }
  }

  // ---- layout: wrap into lines no wider than maxWidth (or the fixed stagger lines), centre each line
  const widthOf = (b: WordBox) => b.ml + b.tw + 2 * b.padX + b.mr;
  let lines: WordBox[][];
  if (groups) lines = groups;
  else {
    lines = [];
    let cur2: WordBox[] = [];
    let w = 0;
    for (const b of boxes) {
      const bw = widthOf(b);
      if (cur2.length && w + bw - b.mr > maxW) {
        lines.push(cur2);
        cur2 = [];
        w = 0;
      }
      cur2.push(b);
      w += bw;
    }
    if (cur2.length) lines.push(cur2);
  }
  if (!lines.length) return;
  const lineHs = lines.map((l) => Math.max(...l.map((b) => b.size)) * lineHeight);
  // a space after the last word of a line does not count (margins do, as in CSS)
  const lineWs = lines.map((l) => l.reduce((a, b) => a + widthOf(b), 0) - (l[l.length - 1].space ? l[l.length - 1].mr : 0));
  const blockW = Math.min(maxW, Math.max(...lineWs));
  const blockH = lineHs.reduce((a, h) => a + h, 0);
  const cy = style.y * H;
  ctx.save();
  ctx.globalAlpha *= opacity;
  if (fullBar) {
    // lecture bar: a calm full-width band, no pop
    ctx.fillStyle = fullBar.fill;
    ctx.fillRect(0, cy - blockH / 2 - padY, W, blockH + 2 * padY);
  } else {
    ctx.translate(W / 2, cy);
    ctx.scale(0.85 + 0.15 * k, 0.85 + 0.15 * k);
    ctx.translate(-W / 2, -cy);
  }
  if (container) (container as (x: number, y: number, w: number, h: number) => void)(W / 2 - blockW / 2 - padX, cy - blockH / 2 - padY, blockW + 2 * padX, blockH + 2 * padY);
  setShadow(ctx);
  let top = cy - blockH / 2;
  lines.forEach((l, li) => {
    let x = W / 2 - lineWs[li] / 2;
    for (const b of l) {
      b.draw(ctx, x + b.ml, top, lineHs[li], b);
      x += widthOf(b);
    }
    top += lineHs[li];
  });
  ctx.restore();
}
