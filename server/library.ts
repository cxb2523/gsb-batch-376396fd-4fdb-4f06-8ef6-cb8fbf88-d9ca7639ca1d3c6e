// Built-in library: colour LUTs (generated as .cube files), sound effects and a music bed
// (synthesised with ffmpeg, so they are royalty-free and need no downloads).
import fs from 'node:fs';
import path from 'node:path';
import {run, FFMPEG} from './media';

export interface LutInfo {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
}
export interface SfxInfo {
  id: string;
  name: string;
  category: 'sfx' | 'music';
  file: string;
}

type RGB = [number, number, number];
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const lum = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const smooth = (x: number) => x * x * (3 - 2 * x);
const sCurve = (x: number, k: number) => mix(x, smooth(clamp(x)), k);
const sat = (c: RGB, s: number): RGB => {
  const l = lum(c);
  return [l + (c[0] - l) * s, l + (c[1] - l) * s, l + (c[2] - l) * s];
};
/** split toning: push shadows toward `sh` and highlights toward `hi` */
const split = (c: RGB, sh: RGB, hi: RGB, k: number): RGB => {
  const l = clamp(lum(c));
  const ws = (1 - l) * (1 - l);
  const wh = l * l;
  return [c[0] + (sh[0] * ws + hi[0] * wh) * k, c[1] + (sh[1] * ws + hi[1] * wh) * k, c[2] + (sh[2] * ws + hi[2] * wh) * k];
};

// Sony S-Log3 / S-Gamut3.Cine → Rec.709 (display), with a gentle filmic tone curve
function slog3ToLinear(x: number) {
  return x >= 171.2102946929 / 1023 ? Math.pow(10, (x * 1023 - 420) / 261.5) * (0.18 + 0.01) - 0.01 : ((x * 1023 - 95) * 0.01125) / (171.2102946929 - 95);
}
const SG3C_TO_709 = [
  [1.6269474097, -0.5401385389, -0.0868088708],
  [-0.1785155271, 1.4179409274, -0.2394254004],
  [0.044436115, -0.1959199662, 1.2403560812],
];
const aces = (x: number) => clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
const oetf = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
function slog3(c: RGB): RGB {
  const l = c.map(slog3ToLinear) as RGB;
  const m = SG3C_TO_709.map((row) => row[0] * l[0] + row[1] * l[1] + row[2] * l[2]) as RGB;
  return m.map((v) => clamp(oetf(aces(Math.max(0, v) * 1.6)))) as RGB;
}

const LOOKS: Record<string, {name: string; description: string; fn: (c: RGB) => RGB}> = {
  'slog3-rec709': {name: 'Sony S-Log3 → Rec.709', description: 'Converts Sony S-Log3 / S-Gamut3.Cine footage to normal colours. Apply first, at 100%.', fn: slog3},
  'warm-commercial': {name: 'Warm Commercial', description: 'Clean warm look with soft contrast – ads, talking heads.', fn: (c) => sat(split(c.map((v) => sCurve(v, 0.35)) as RGB, [0.02, 0.0, -0.03], [0.05, 0.02, -0.04], 1), 1.12)},
  'teal-orange': {name: 'Teal & Orange', description: 'Cinematic teal shadows, orange skin/highlights.', fn: (c) => sat(split(c.map((v) => sCurve(v, 0.45)) as RGB, [-0.05, 0.03, 0.07], [0.07, 0.02, -0.06], 1), 1.1)},
  'clean-bright': {name: 'Clean Bright', description: 'Brighter mids, crisp colours – lectures, tutorials.', fn: (c) => sat(c.map((v) => clamp(Math.pow(clamp(v), 0.88))) as RGB, 1.08)},
  'film-fade': {name: 'Film Fade', description: 'Lifted blacks, soft highlights, slightly desaturated.', fn: (c) => sat(c.map((v) => 0.06 + 0.89 * sCurve(v, 0.3)) as RGB, 0.85).map((v, i) => v + [0.015, 0.005, -0.01][i]) as RGB},
  'bw-contrast': {name: 'B&W Contrast', description: 'Punchy black & white.', fn: (c) => {
    const l = sCurve(clamp(lum(c)), 0.7);
    return [l, l, l];
  }},
  'cool-tech': {name: 'Cool Tech', description: 'Blue-tinted, high contrast – tech, product.', fn: (c) => sat(split(c.map((v) => sCurve(v, 0.5)) as RGB, [-0.03, 0.0, 0.06], [-0.02, 0.01, 0.04], 1), 1.0)},
  'golden-hour': {name: 'Golden Hour', description: 'Strong warm sunset glow.', fn: (c) => sat(split(c, [0.04, 0.01, -0.04], [0.1, 0.05, -0.08], 1), 1.15)},
  moody: {name: 'Moody', description: 'Dark, desaturated, green-teal shadows.', fn: (c) => sat(split(c.map((v) => clamp(Math.pow(clamp(v), 1.15))) as RGB, [-0.03, 0.03, 0.02], [0.03, 0.01, -0.02], 1), 0.75)},
};

function writeCube(file: string, title: string, fn: (c: RGB) => RGB, n = 33) {
  const lines = [`TITLE "${title}"`, `LUT_3D_SIZE ${n}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const o = fn([r / (n - 1), g / (n - 1), b / (n - 1)]).map(clamp);
        lines.push(o.map((v) => v.toFixed(5)).join(' '));
      }
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

// ffmpeg recipes for sound effects (48 kHz stereo WAV)
const SFX: Record<string, {name: string; category: 'sfx' | 'music'; args: string[]}> = {
  whoosh: {name: 'Whoosh', category: 'sfx', args: ['-f', 'lavfi', '-i', 'anoisesrc=d=0.9:c=pink:a=0.8', '-af', 'highpass=f=250,lowpass=f=4000,aphaser=type=t:speed=2,afade=t=in:d=0.45:curve=exp,afade=t=out:st=0.45:d=0.45,volume=1.6']},
  swoosh: {name: 'Swoosh', category: 'sfx', args: ['-f', 'lavfi', '-i', 'anoisesrc=d=0.45:c=white:a=0.6', '-af', 'highpass=f=900,lowpass=f=7000,afade=t=in:d=0.15,afade=t=out:st=0.15:d=0.3,volume=1.4']},
  riser: {name: 'Riser', category: 'sfx', args: ['-f', 'lavfi', '-i', "aevalsrc='0.35*sin(2*PI*(180*t+260*t*t))*(t/2)+0.2*(random(0)-0.5)*(t/2)':d=2:s=48000", '-af', 'lowpass=f=6000,afade=t=out:st=1.85:d=0.15']},
  impact: {name: 'Impact Hit', category: 'sfx', args: ['-f', 'lavfi', '-i', "aevalsrc='0.95*sin(2*PI*(52+40*exp(-8*t))*t)*exp(-3.5*t)+0.5*(random(0)-0.5)*exp(-30*t)':d=1.4:s=48000", '-af', 'lowpass=f=5000']},
  pop: {name: 'Pop', category: 'sfx', args: ['-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*(900-2500*t)*t)*exp(-35*t)':d=0.18:s=48000"]},
  click: {name: 'Click', category: 'sfx', args: ['-f', 'lavfi', '-i', "aevalsrc='0.9*(random(0)-0.5)*exp(-300*t)+0.5*sin(2*PI*2200*t)*exp(-120*t)':d=0.06:s=48000"]},
  ding: {name: 'Ding', category: 'sfx', args: ['-f', 'lavfi', '-i', "aevalsrc='0.45*sin(2*PI*1318*t)*exp(-2.5*t)+0.25*sin(2*PI*2636*t)*exp(-4*t)+0.1*sin(2*PI*3954*t)*exp(-6*t)':d=1.6:s=48000"]},
  notify: {name: 'Notification', category: 'sfx', args: ['-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*988*t)*exp(-6*t)*lt(t,0.18)+0.4*sin(2*PI*1319*(t-0.15))*exp(-5*(t-0.15))*gte(t,0.15)':d=0.9:s=48000"]},
  bassdrop: {name: 'Bass Drop', category: 'sfx', args: ['-f', 'lavfi', '-i', "aevalsrc='0.9*sin(2*PI*(110*t-25*t*t))*exp(-1.2*t)':d=1.8:s=48000"]},
  correct: {name: 'Correct ✓', category: 'sfx', args: ['-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*784*t)*lt(t,0.12)+0.4*sin(2*PI*1175*t)*gte(t,0.12)*exp(-4*(t-0.12))':d=0.7:s=48000"]},
  wrong: {name: 'Wrong ✗', category: 'sfx', args: ['-f', 'lavfi', '-i', "aevalsrc='0.35*(sin(2*PI*220*t)+0.5*sin(2*PI*233*t))*exp(-3*t)':d=0.6:s=48000"]},
  'soft-pad': {name: 'Soft pad (lecture bed, 60s)', category: 'music', args: ['-f', 'lavfi', '-i', "aevalsrc='0.07*(sin(2*PI*261.6*t)+sin(2*PI*329.6*t)+sin(2*PI*392*t)+sin(2*PI*493.9*t))*(0.75+0.25*sin(2*PI*0.2*t))':d=60:s=48000", '-af', 'lowpass=f=1800,aecho=0.8:0.7:120:0.4,afade=t=in:d=3,afade=t=out:st=56:d=4']},
  'upbeat-pulse': {name: 'Upbeat pulse (reels, 30s)', category: 'music', args: ['-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*55*t)*exp(-10*mod(t,0.5))+0.12*(random(0)-0.5)*exp(-40*mod(t+0.25,0.5))+0.06*sin(2*PI*440*t)*(0.5+0.5*sin(2*PI*2*t))':d=30:s=48000", '-af', 'afade=t=in:d=0.5,afade=t=out:st=28:d=2']},
};

export class Library {
  lutDir: string;
  sfxDir: string;
  constructor(data: string) {
    this.lutDir = path.join(data, 'library', 'luts');
    this.sfxDir = path.join(data, 'library', 'sfx');
    fs.mkdirSync(this.lutDir, {recursive: true});
    fs.mkdirSync(this.sfxDir, {recursive: true});
  }

  async ensure() {
    for (const [id, l] of Object.entries(LOOKS)) {
      const f = path.join(this.lutDir, `${id}.cube`);
      if (!fs.existsSync(f)) writeCube(f, l.name, l.fn);
    }
    for (const [id, s] of Object.entries(SFX)) {
      const f = path.join(this.sfxDir, `${id}.wav`);
      if (fs.existsSync(f)) continue;
      try {
        await run(FFMPEG, ['-y', '-v', 'error', ...s.args, '-ac', '2', '-ar', '48000', f]);
      } catch (e) {
        console.warn(`sfx ${id} failed`, (e as Error).message.slice(0, 200));
      }
    }
  }

  luts(): LutInfo[] {
    const out: LutInfo[] = Object.entries(LOOKS).map(([id, l]) => ({id, name: l.name, description: l.description, builtIn: true}));
    for (const f of fs.readdirSync(this.lutDir)) {
      const id = f.replace(/\.cube$/i, '');
      if (f.toLowerCase().endsWith('.cube') && !LOOKS[id]) out.push({id, name: id, description: 'Imported LUT', builtIn: false});
    }
    return out;
  }

  importLut(file: string): LutInfo {
    if (!file.toLowerCase().endsWith('.cube')) throw new Error('only .cube LUTs are supported');
    const id = path.basename(file).replace(/\.cube$/i, '').replace(/[^\w\-]+/g, '-').toLowerCase();
    fs.copyFileSync(file, path.join(this.lutDir, `${id}.cube`));
    return {id, name: id, description: 'Imported LUT', builtIn: false};
  }

  sfx(): SfxInfo[] {
    return Object.entries(SFX)
      .filter(([id]) => fs.existsSync(path.join(this.sfxDir, `${id}.wav`)))
      .map(([id, s]) => ({id, name: s.name, category: s.category, file: path.join(this.sfxDir, `${id}.wav`)}));
  }
}
