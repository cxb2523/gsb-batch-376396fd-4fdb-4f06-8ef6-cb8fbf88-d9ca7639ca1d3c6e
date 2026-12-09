// The under-layers (the glass panel's shape, the highlighter's colour) are drawn by running the whole normal
// drawing code with the canvas muted: every paint is a no-op until the one shape that belongs on that layer asks
// for it. Doing it this way means transforms, layout, fonts and animation timing are the ones the real frame uses,
// with no second implementation to keep in step. Shared, because the export and the editor's preview both need it.
import type {Ctx} from './text';

/** Methods that put pixels on the canvas. Everything else - transforms, paths, state - runs as usual. */
const PAINTS = new Set(['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'drawImage', 'putImageData', 'clearRect']);

export interface Muted {
  /** the context to draw through */
  ctx: Ctx;
  /** run `f` with painting switched on, whatever the current setting */
  paint(f: () => void): void;
  /** switch painting on (true) or off (false) for what follows */
  setPainting(on: boolean): void;
}

export function createMuted(real: Ctx): Muted {
  let painting = true;
  // One wrapper per method, made once: a caption frame touches the context thousands of times, and a fresh closure
  // per property read would allocate thousands of throwaway functions on the normal pass as well.
  const wrapped = new Map<string | symbol, unknown>();
  const ctx = new Proxy(real as object, {
    // the receiver must be the real context: a canvas implementation that keeps native state on `this` (the
    // server's @napi-rs/canvas does) throws when a proxy is handed to its getters
    get(target, prop) {
      const hit = wrapped.get(prop);
      if (hit) return hit;
      const v = Reflect.get(target, prop, target);
      if (typeof v !== 'function') return v;
      const f = v as (...a: unknown[]) => unknown;
      const w = typeof prop === 'string' && PAINTS.has(prop) ? (...args: unknown[]) => (painting ? f.apply(target, args) : undefined) : f.bind(target);
      wrapped.set(prop, w);
      return w;
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value);
    },
  }) as Ctx;
  return {
    ctx,
    paint(f) {
      const was = painting;
      painting = true;
      try {
        f();
      } finally {
        painting = was;
      }
    },
    setPainting(on) {
      painting = on;
    },
  };
}
