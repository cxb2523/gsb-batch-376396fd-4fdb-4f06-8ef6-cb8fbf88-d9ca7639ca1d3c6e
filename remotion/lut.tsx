// 3D LUT (.cube) colour transform, applied per video frame on the GPU (WebGL2),
// with an intensity mix – like "HF Warm Commercial 85%".
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {OffthreadVideo, continueRender, delayRender, useVideoConfig} from 'remotion';

export interface Lut {
  size: number;
  data: Float32Array; // size^3 * 3, red fastest
}

export function parseCube(text: string): Lut {
  let size = 0;
  const vals: number[] = [];
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('LUT_3D_SIZE')) size = Number(line.split(/\s+/)[1]);
    else if (line.startsWith('DOMAIN_MIN')) min = line.split(/\s+/).slice(1).map(Number);
    else if (line.startsWith('DOMAIN_MAX')) max = line.split(/\s+/).slice(1).map(Number);
    else if (/^[-\d.]/.test(line)) {
      const p = line.split(/\s+/).map(Number);
      if (p.length >= 3) vals.push((p[0] - min[0]) / (max[0] - min[0]), (p[1] - min[1]) / (max[1] - min[1]), (p[2] - min[2]) / (max[2] - min[2]));
    }
  }
  if (!size || vals.length !== size * size * size * 3) throw new Error(`invalid .cube (size ${size}, ${vals.length / 3} entries)`);
  return {size, data: new Float32Array(vals)};
}

const cache = new Map<string, Promise<Lut>>();
export function loadLut(url: string): Promise<Lut> {
  if (!cache.has(url))
    cache.set(
      url,
      fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error(`LUT ${url}: ${r.status}`);
          return r.text();
        })
        .then(parseCube),
    );
  return cache.get(url)!;
}

const VS = `#version 300 es
in vec2 p; out vec2 uv;
uniform vec4 crop; // x, y, w, h in source uv
void main(){ vec2 q = p * 0.5 + 0.5; uv = crop.xy + vec2(q.x, 1.0 - q.y) * crop.zw; gl_Position = vec4(p, 0.0, 1.0); }`;
const FS = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 uv; out vec4 o;
uniform sampler2D img; uniform sampler3D lut; uniform float size; uniform float amt;
void main(){
  vec4 c = texture(img, uv);
  vec3 l = texture(lut, clamp(c.rgb, 0.0, 1.0) * ((size - 1.0) / size) + 0.5 / size).rgb;
  o = vec4(mix(c.rgb, l, amt), 1.0);
}`;

interface GLState {
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  img: WebGLTexture;
  lutTex: WebGLTexture;
  lutKey: Lut | null;
}

function setup(canvas: HTMLCanvasElement): GLState | null {
  const gl = canvas.getContext('webgl2', {preserveDrawingBuffer: true, premultipliedAlpha: false});
  if (!gl) return null;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = (target: number) => {
    const t = gl.createTexture()!;
    gl.bindTexture(target, t);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    return t;
  };
  gl.activeTexture(gl.TEXTURE0);
  const img = tex(gl.TEXTURE_2D);
  gl.activeTexture(gl.TEXTURE1);
  const lutTex = tex(gl.TEXTURE_3D);
  gl.uniform1i(gl.getUniformLocation(prog, 'img'), 0);
  gl.uniform1i(gl.getUniformLocation(prog, 'lut'), 1);
  return {gl, prog, img, lutTex, lutKey: null};
}

export const LutVideo: React.FC<{
  src: string;
  lutUrl: string;
  intensity: number;
  trimBefore: number;
  playbackRate: number;
  volume: number;
  muted: boolean;
  fit: React.CSSProperties; // objectPosition is read for cover framing
}> = ({src, lutUrl, intensity, trimBefore, playbackRate, volume, muted, fit}) => {
  const {width, height} = useVideoConfig();
  const canvas = useRef<HTMLCanvasElement>(null);
  const st = useRef<GLState | null | undefined>(undefined);
  const [lut, setLut] = useState<Lut | null>(null);
  const [failed, setFailed] = useState(false);
  const [handle] = useState(() => delayRender(`LUT ${lutUrl}`));

  useEffect(() => {
    let alive = true;
    loadLut(lutUrl)
      .then((l) => alive && setLut(l))
      .catch((e) => {
        console.warn(e);
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [lutUrl]);
  // Release the render only AFTER the video element is mounted (it then holds its own delayRender until the
  // frame is drawn). Releasing in loadLut().finally left a gap in which the first frame of every new clip
  // was captured as an empty (black) canvas — the "black flash" at cuts (fixed 2026-11-14).
  useEffect(() => {
    if (lut || failed) continueRender(handle);
  }, [lut, failed, handle]);

  const [fx, fy] = String(fit.objectPosition ?? '50% 50%')
    .split(' ')
    .map((v) => parseFloat(v) / 100);

  const last = useRef<CanvasImageSource | null>(null);
  const draw = useCallback(
    (frame: CanvasImageSource) => {
      last.current = frame;
      const c = canvas.current;
      if (!c) return;
      const vw = (frame as HTMLVideoElement).videoWidth || (frame as HTMLImageElement).naturalWidth || (frame as ImageBitmap).width || width;
      const vh = (frame as HTMLVideoElement).videoHeight || (frame as HTMLImageElement).naturalHeight || (frame as ImageBitmap).height || height;
      // object-fit: cover with focus point
      const s = Math.max(width / vw, height / vh);
      const sw = width / s / vw;
      const shh = height / s / vh;
      const crop = [(1 - sw) * fx, (1 - shh) * fy, sw, shh];
      if (st.current === undefined) {
        try {
          st.current = setup(c);
        } catch (e) {
          console.warn('LUT WebGL setup failed', e);
          st.current = null;
        }
      }
      const g = st.current;
      if (!g || !lut) {
        const ctx = c.getContext('2d');
        ctx?.drawImage(frame, crop[0] * vw, crop[1] * vh, crop[2] * vw, crop[3] * vh, 0, 0, width, height);
        return;
      }
      const {gl, prog} = g;
      gl.viewport(0, 0, width, height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, g.img);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame as TexImageSource);
      if (g.lutKey !== lut) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_3D, g.lutTex);
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, lut.size, lut.size, lut.size, 0, gl.RGB, gl.FLOAT, lut.data);
        g.lutKey = lut;
      }
      gl.uniform4fv(gl.getUniformLocation(prog, 'crop'), crop);
      gl.uniform1f(gl.getUniformLocation(prog, 'size'), lut.size);
      gl.uniform1f(gl.getUniformLocation(prog, 'amt'), intensity);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    [lut, intensity, width, height, fx, fy],
  );
  // re-draw the last frame when the LUT or intensity changes while paused
  useEffect(() => {
    if (last.current) draw(last.current);
  }, [draw]);

  if (failed) return <OffthreadVideo src={src} trimBefore={trimBefore} playbackRate={playbackRate} volume={volume} muted={muted} style={fit} />;
  return (
    <>
      {lut && <OffthreadVideo src={src} trimBefore={trimBefore} playbackRate={playbackRate} volume={volume} muted={muted} onVideoFrame={draw} style={{position: 'absolute', width: '100%', height: '100%', opacity: 0}} />}
      <canvas ref={canvas} width={width} height={height} style={{position: 'absolute', inset: 0, width: '100%', height: '100%'}} />
    </>
  );
};
