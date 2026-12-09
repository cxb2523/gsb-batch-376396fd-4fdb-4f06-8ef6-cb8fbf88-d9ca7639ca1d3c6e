// Lottie animations (After Effects / Bodymovin, LottieFiles) drawn by Skia's Skottie, which ships inside
// canvaskit-wasm. Lottie was the one thing in Studio that needed the optional, non-free Remotion renderer; Skottie
// is BSD-licensed and free for everyone, so the only cost is a download.
//
//   npm run lottie:install
//
// It is optional because the WebAssembly build is about 8 MB and most edits never use a Lottie file. Without it a
// Lottie overlay is drawn as a labelled box, exactly as before, and the export says it was left out.
//
// Only the "full" CanvasKit build has Skottie in it; the default build parses the same JavaScript but has no
// MakeAnimation, which is why the path below is explicit.
import {createCanvas} from '@napi-rs/canvas';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {ROOT} from '../config.mjs';
import type {Picture} from '../../shared/overlay/graphics';

export interface LottiePlayer {
  readonly width: number;
  readonly height: number;
  /** seconds; a Lottie file states its own length and frame rate */
  readonly duration: number;
  /**
   * The frame at `t` seconds into the animation, `w` x `h`, as something the overlay renderer can draw straight
   * into its canvas. Returning a drawable rather than raw pixels keeps shared/ free of anything Skia.
   */
  frame(t: number, w: number, h: number): Picture;
  close(): void;
}

const require = createRequire(import.meta.url);
const BIN = 'canvaskit-wasm/bin/full';

/** Where canvaskit's full build is, or undefined when it is not installed. */
export function lottieDir(): string | undefined {
  try {
    return path.dirname(require.resolve(`${BIN}/canvaskit.js`));
  } catch {
    // also look where the install script puts it, in case this process cannot resolve from node_modules
    const d = path.join(ROOT, 'node_modules', BIN);
    return fs.existsSync(path.join(d, 'canvaskit.js')) ? d : undefined;
  }
}

export function lottieVersion(): string | undefined {
  const d = lottieDir();
  if (!d) return undefined;
  try {
    return JSON.parse(fs.readFileSync(path.join(d, '..', '..', 'package.json'), 'utf8')).version;
  } catch {
    return undefined;
  }
}

let kit: Promise<unknown> | undefined;

/** Start CanvasKit once per process; it is several megabytes of WebAssembly. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function canvasKit(): Promise<any | undefined> {
  const dir = lottieDir();
  if (!dir) return undefined;
  if (!kit) {
    const init = require(path.join(dir, 'canvaskit.js'));
    kit = init({locateFile: (f: string) => path.join(dir, f)});
  }
  return await kit;
}

/**
 * Load a Lottie JSON file. Returns undefined when CanvasKit is not installed, or when Skottie will not take the
 * file - a Lottie that cannot be played is reported, not drawn wrong.
 */
export async function loadLottie(file: string): Promise<LottiePlayer | undefined> {
  const CK = await canvasKit();
  if (!CK?.MakeAnimation) return undefined;
  const json = fs.readFileSync(file, 'utf8');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anim = CK.MakeAnimation(json) as any;
  if (!anim) throw new Error('Skottie could not read this Lottie file');
  const size = anim.size();
  const width = Math.max(1, Math.round(size[0]));
  const height = Math.max(1, Math.round(size[1]));
  const duration = anim.duration();

  // one surface per player, resized only when a different size is asked for
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let surface: any;
  let sw = 0;
  let sh = 0;
  let out: import('@napi-rs/canvas').Canvas | undefined;
  return {
    width,
    height,
    duration,
    frame(t, w, h) {
      const W = Math.max(1, Math.round(w));
      const H = Math.max(1, Math.round(h));
      if (!surface || sw !== W || sh !== H) {
        surface?.delete();
        surface = CK.MakeSurface(W, H);
        sw = W;
        sh = H;
      }
      const canvas = surface.getCanvas();
      canvas.clear(CK.TRANSPARENT);
      // Skottie seeks in its own seconds and holds the last frame past the end, which is what an overlay that
      // outlasts its animation should show.
      anim.seek(duration > 0 ? Math.min(Math.max(t, 0), duration) / duration : 0);
      anim.render(canvas, CK.LTRBRect(0, 0, W, H));
      const img = surface.makeImageSnapshot();
      // straight (unpremultiplied) RGBA, which is what the canvas layer and ffmpeg both expect
      const px = img.readPixels(0, 0, {width: W, height: H, colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul, colorSpace: CK.ColorSpace.SRGB}) as Uint8Array | null;
      img.delete();
      if (!px) throw new Error('Skottie rendered a frame that could not be read back');
      if (!out || out.width !== W || out.height !== H) out = createCanvas(W, H) as import('@napi-rs/canvas').Canvas;
      const octx = out.getContext('2d');
      const id = octx.createImageData(W, H);
      id.data.set(new Uint8ClampedArray(px.buffer, px.byteOffset, px.byteLength));
      octx.putImageData(id, 0, 0);
      return out as unknown as Picture;
    },
    close() {
      surface?.delete();
      anim.delete();
    },
  };
}
