// Contact-sheet labels: the timestamps are drawn by the built-in canvas renderer, so they appear on every ffmpeg
// build - including this machine's, which has no freetype/drawtext filter. The checks measure pixels: the label
// corner of a flat frame must hold both near-black and near-white marks, and the middle of the picture must stay
// untouched.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createCanvas, loadImage} from '@napi-rs/canvas';
import {config, ROOT} from '../server/config.mjs';
import {contactSheet, labelledTile} from '../server/media';
import {hasFfmpeg} from './lib/server';

const dir = path.join(ROOT, '.cache', `test-sheet-${process.pid}`);

/** A flat-colour cell as a PNG, so a test can measure what the labels add and nothing else. */
async function flat(w: number, h: number, colour: string): Promise<Buffer> {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, w, h);
  return c.encode('png');
}

/** Luma of every pixel of a box of a decoded image. */
async function pixels(jpeg: Buffer, box: {x: number; y: number; w: number; h: number}): Promise<number[]> {
  const img = await loadImage(jpeg);
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(Math.round(box.x), Math.round(box.y), Math.round(box.w), Math.round(box.h)).data;
  const out: number[] = [];
  for (let i = 0; i < d.length; i += 4) out.push(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
  return out;
}

const size = async (jpeg: Buffer) => {
  const img = await loadImage(jpeg);
  return [img.width, img.height] as const;
};

test('labels are drawn on the sheet without any ffmpeg text filter: dark pill, light glyphs, flat middle', async () => {
  const W = 360;
  const H = Math.round((W * 9) / 32) * 2; // the same cell size contactSheet() uses
  // one bright and one black cell: the label must be legible on both
  const cells = [await flat(W, H, '#ffffff'), await flat(W, H, '#000000')];
  const sheet = await labelledTile(cells, ['0:00.0', '12:34.5'], 2, W, H);
  assert.equal(sheet.subarray(0, 3).toString('hex'), 'ffd8ff', 'a JPEG comes back');
  assert.deepEqual(await size(sheet), [W * 2 + 4, H] as unknown as readonly [number, number]);

  for (const [i, what] of [[0, 'white footage'], [1, 'black footage']] as const) {
    const x0 = i * (W + 4);
    const corner = await pixels(sheet, {x: x0, y: 0, w: W * 0.45, h: H * 0.25});
    const dark = corner.filter((v) => v < 90).length;
    const light = corner.filter((v) => v > 190).length;
    assert.ok(dark > 200, `${what}: the dark pill behind the label covers only ${dark} pixels`);
    assert.ok(light > 80, `${what}: only ${light} light pixels, the glyphs are not there`);
    // high contrast inside the pill area is what makes a label readable at a glance
    assert.ok(Math.max(...corner) - Math.min(...corner) > 150, `${what}: the label area has little contrast`);

    // the middle of the picture is untouched: still one flat colour
    const middle = await pixels(sheet, {x: x0 + W * 0.3, y: H * 0.4, w: W * 0.4, h: H * 0.2});
    assert.ok(Math.max(...middle) - Math.min(...middle) < 12, `${what}: the label reaches the middle of the picture`);
  }

  // an unlabelled cell gets no marks at all, so the pixels above really come from the label
  const plain = await labelledTile([await flat(W, H, '#ffffff')], [''], 1, W, H);
  const corner = await pixels(plain, {x: 0, y: 0, w: W * 0.45, h: H * 0.25});
  assert.ok(Math.max(...corner) - Math.min(...corner) < 12, 'a cell with no label was drawn on anyway');
});

test('a real contact sheet of real footage carries its timestamps', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120_000}, async () => {
  fs.mkdirSync(dir, {recursive: true});
  const clip = path.join(dir, 'flat.mp4');
  // deliberately flat white footage: anything that is not white on the sheet was drawn by Studio
  const r = spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=640x360:r=25:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stderr);
  try {
    const W = 360;
    const H = Math.round((W * 9) / 32) * 2;
    const items = [0.5, 1.5, 2.5, 3.5].map((t) => ({file: clip, t, label: `0:0${Math.floor(t)}.${Math.round((t % 1) * 10)}`}));
    const sheet = await contactSheet(items, 2, W);
    assert.deepEqual(await size(sheet), [W * 2 + 4, H * 2 + 4] as unknown as readonly [number, number]);
    for (let i = 0; i < items.length; i++) {
      const x0 = (i % 2) * (W + 4);
      const y0 = Math.floor(i / 2) * (H + 4);
      const corner = await pixels(sheet, {x: x0, y: y0, w: W * 0.45, h: H * 0.25});
      assert.ok(corner.filter((v) => v < 90).length > 200, `frame ${i}: no dark label pill`);
      assert.ok(corner.filter((v) => v > 190).length > 80, `frame ${i}: no light glyphs in the label`);
      const middle = await pixels(sheet, {x: x0 + W * 0.3, y: y0 + H * 0.4, w: W * 0.4, h: H * 0.2});
      assert.ok(Math.max(...middle) - Math.min(...middle) < 20, `frame ${i}: the label covers the picture`);
    }
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('contact sheets ask ffmpeg for no optional text filter', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server', 'media.ts'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  assert.doesNotMatch(code, /drawtext/, 'the sheet labels must not depend on an optional ffmpeg filter again');
});
