import { VERT, FRAG } from "./shader";

// Geodesic integration at full 5K Retina resolution is wasteful for a
// distortion effect — render the backing store at half density and let the
// browser upscale. Visually free, roughly 4x cheaper.
const RESOLUTION_SCALE = 0.5;

// Texture pixel formats the backend sends. Both are top-down, tightly packed
// RGBA-quad buffers; only the byte order of the first three channels differs.
export const FRAME_RGBA = 0;
export const FRAME_BGRA = 1;

export interface Renderer {
  /**
   * Upload a desktop frame. Frozen screenshots and live frames go through the
   * *same* path: top-down rows (no UNPACK_FLIP_Y), a reallocated texture when
   * the dimensions change and an in-place upload otherwise. Pass null data
   * when capture failed — the overlay then renders over deep space instead of
   * keeping a stale/half-uploaded image.
   */
  setScreen(width: number, height: number, data: Uint8Array | null, format?: number): void;
  render(timeSec: number, intensity: number, holeRadius: number): void;
  resize(): void;
  /** Release GL objects; after this the renderer must not be used. */
  dispose(): void;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(`shader compile failed: ${gl.getShaderInfoLog(sh)}`);
  }
  return sh;
}

export function createRenderer(canvas: HTMLCanvasElement): Renderer {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    depth: false,
    stencil: false,
    alpha: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) throw new Error("WebGL2 not available");

  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`program link failed: ${gl.getProgramInfoLog(prog)}`);
  }
  gl.useProgram(prog);

  const uni = {
    screen: gl.getUniformLocation(prog, "uScreen"),
    resolution: gl.getUniformLocation(prog, "uResolution"),
    time: gl.getUniformLocation(prog, "uTime"),
    intensity: gl.getUniformLocation(prog, "uIntensity"),
    holeRadius: gl.getUniformLocation(prog, "uHoleRadius"),
    hasScreen: gl.getUniformLocation(prog, "uHasScreen"),
    swapBGR: gl.getUniformLocation(prog, "uSwapBGR"),
  };

  const tex = gl.createTexture()!;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(uni.screen, 0);
  gl.uniform1f(uni.hasScreen, 0);

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(window.innerWidth * dpr * RESOLUTION_SCALE));
    const h = Math.max(1, Math.round(window.innerHeight * dpr * RESOLUTION_SCALE));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }
  resize();
  window.addEventListener("resize", resize);

  // Track the allocated texture dimensions separately from the frame size:
  // texW/texH only change on a real texImage2D reallocation, so a live frame at
  // 1080p replacing a 5K frozen shot (or vice versa) can never be uploaded into
  // a mismatched storage and come out stretched.
  let texW = 0;
  let texH = 0;

  const showFallback = () => {
    gl.uniform1f(uni.hasScreen, 0);
  };

  // Track disposal so the end-of-poll cleanup and the break-ended event can't
  // delete the same GL objects twice.
  let disposed = false;

  return {
    setScreen(width, height, data, format = FRAME_RGBA) {
      if (!data || width === 0 || height === 0) {
        showFallback();
        return;
      }
      const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      if (width > max || height > max) {
        console.warn(`screenshot ${width}x${height} exceeds MAX_TEXTURE_SIZE ${max}`);
        showFallback();
        return;
      }
      // Reject buffers that don't match the declared frame dimensions. Uploading
      // a short buffer would either throw or leave rows of uninitialized texels,
      // which renders as a torn/stretched desktop. The backend already checks
      // this too; this is the last line of defense at the GL boundary.
      const expected = width * height * 4;
      if (data.byteLength < expected) {
        console.warn(
          `dropping frame ${width}x${height}: got ${data.byteLength} bytes, need ${expected}`,
        );
        showFallback();
        return;
      }

      gl.bindTexture(gl.TEXTURE_2D, tex);
      // No UNPACK_FLIP_Y_WEBGL: row 0 (top of the screen) lands at v = 0,
      // matching the shader's y-down uv convention. This holds for BOTH the
      // frozen screenshot and the live frames, so their orientation can never
      // disagree. Tightly packed rows (stride == width * 4) on both sides.
      if (width === texW && height === texH) {
        // Same dimensions: reuse the existing allocation. Steady-state live
        // streaming at ~15 fps therefore allocates no new GPU memory per frame.
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          width,
          height,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          data,
        );
      } else {
        // Resolution changed (frozen 5K shot -> 1080p live stream, DPI change,
        // monitor reconfigure): define fresh storage at the new size. The old
        // texture storage is fully replaced, so no stale pixels or stretch.
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA8,
          width,
          height,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          data,
        );
        texW = width;
        texH = height;
      }
      gl.uniform1f(uni.hasScreen, 1);
      // Channel order is the only convention that differs between the two
      // sources and it is handled explicitly per frame, never by reinterpreting
      // the buffer: RGBA frozen shots sample straight through, BGRA live frames
      // swap B and R in the shader.
      gl.uniform1f(uni.swapBGR, format === FRAME_BGRA ? 1 : 0);
    },
    render(timeSec, intensity, holeRadius) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uni.resolution, canvas.width, canvas.height);
      gl.uniform1f(uni.time, timeSec);
      gl.uniform1f(uni.intensity, intensity);
      gl.uniform1f(uni.holeRadius, holeRadius);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    resize,
    dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("resize", resize);
      gl.deleteTexture(tex);
      gl.deleteProgram(prog);
    },
  };
}
