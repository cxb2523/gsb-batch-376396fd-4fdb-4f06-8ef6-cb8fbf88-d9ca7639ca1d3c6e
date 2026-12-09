// Bengali through the whole export path, not only on a canvas: a Bengali text graphic and a Bengali caption are
// rendered by the ffmpeg renderer (built-in graphics layer piped into ffmpeg, H.264, decoded again), and the ink in the
// decoded frame must match the same word shaped by an independent reference (HarfBuzz, same font file) and clearly
// differ from the unshaped negative control. tests/shaping.test.ts proves the canvas itself for every face; this test
// proves nothing between the canvas and the MP4 breaks it.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {ROOT, config} from '../server/config.mjs';
import {ffmpegRender} from '../server/ffrender';
import {fontFilesByWeight} from '../server/overlay/fonts';
import {emptyProject} from '../shared/timeline';
import type {Project} from '../shared/types';
import {cropMask, harfbuzzWord, maskIou} from './lib/shaping';
import {hasFfmpeg} from './lib/server';

const W = 1920, H = 1080;
const WORDS = ['যুক্তাক্ষর', 'প্রযুক্তি', 'স্ত্রী'];

test('Bengali in an exported MP4 matches HarfBuzz (text graphic and caption)', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120_000}, async () => {
  const dir = path.join(ROOT, '.cache', `test-render-bn-${process.pid}`);
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  try {
    const clip = path.join(dir, 'black.mp4');
    const n = WORDS.length * 2;
    assert.equal(spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=25:d=${n}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]).status, 0);
    const p: Project = emptyProject('bn', 'Bengali render');
    Object.assign(p, {width: W, height: H, fps: 25});
    p.assets.push({id: 'a', name: 'black', path: clip, kind: 'video', duration: n, width: W, height: H, fps: 25, hasAudio: false});
    p.segments.push({id: 's', assetId: 'a', in: 0, out: n, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: 'none', duration: 0}});
    // second 2k: the word as a text graphic (Hind Siliguri, weight 800 → the 700 face); second 2k+1: as a caption
    WORDS.forEach((w, k) => {
      p.overlays.push({id: `t${k}`, type: 'text', start: 2 * k, end: 2 * k + 1, text: w, size: 160, x: 0.5, y: 0.5, color: '#ffffff', font: 'Hind Siliguri', animation: 'none'});
      p.captions.push({id: `c${k}`, assetId: 'a', srcStart: 2 * k + 1, srcEnd: 2 * k + 2, text: w});
    });
    p.captionStyle = {...p.captionStyle, preset: 'classic', font: 'Hind Siliguri', size: 160, weight: 700, color: '#ffffff', highlight: '#ffffff', background: '', stroke: 0, y: 0.5, uppercase: false, animation: 'none'};

    const out = path.join(dir, 'bn.mp4');
    await ffmpegRender(p, {output: out, dataDir: dir, lutDir: dir, tmpDir: dir, caps: {remotion: false}});
    const probe = JSON.parse(spawnSync(config.ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', out], {encoding: 'utf8'}).stdout);
    assert.equal(probe.streams[0].codec_name, 'h264');

    const hind700 = fontFilesByWeight('Hind Siliguri')[700].find((f) => f.includes('-bengali-'))!;
    const frameMask = (t: number) => {
      const r = spawnSync(config.ffmpeg, ['-v', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], {maxBuffer: W * H * 2});
      assert.equal(r.status, 0, String(r.stderr));
      const px = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) px[i] = r.stdout[i] > 128 ? 1 : 0;
      return cropMask(px, W, H);
    };
    const results: string[] = [];
    WORDS.forEach((w, k) => {
      const ref = harfbuzzWord(hind700, w, 160);
      assert.equal(ref.dottedCircle, false, `${w}: HarfBuzz needed a dotted circle`);
      assert.equal(ref.notdef, false, `${w}: missing glyph`);
      for (const [what, t] of [['text graphic', 2 * k + 0.5], ['caption', 2 * k + 1.5]] as const) {
        const m = frameMask(t);
        const iou = maskIou(m, ref.shaped);
        const iouUnshaped = maskIou(m, ref.unshaped);
        results.push(`${w} ${what}: IoU ${iou.toFixed(3)} vs HarfBuzz, ${iouUnshaped.toFixed(3)} vs unshaped`);
        assert.ok(Math.abs(m.w - ref.shaped.w) <= 6 && Math.abs(m.h - ref.shaped.h) <= 6, `${w} ${what}: ink box ${m.w}x${m.h}, HarfBuzz ${ref.shaped.w}x${ref.shaped.h}`);
        assert.ok(iou > 0.85, `${w} ${what}: does not match HarfBuzz (${results.at(-1)})`);
        assert.ok(iouUnshaped < iou - 0.15, `${w} ${what}: too close to the unshaped control (${results.at(-1)})`);
      }
    });
    console.log(results.join('\n'));
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
