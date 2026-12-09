import type {Caption, ColorGrade, Project, Segment, Zoom, CaptionStyle, Brand} from './types';

/** Version of the project-file format this code reads and writes (docs/project-format.md). */
export const PROJECT_FORMAT_VERSION = 1;

export const NEUTRAL_GRADE: ColorGrade = {
  exposure: 0,
  contrast: 1,
  saturation: 1,
  temperature: 0,
  tint: 0,
  lift: {r: 0, g: 0, b: 0},
  gamma: {r: 1, g: 1, b: 1},
  gain: {r: 1, g: 1, b: 1},
  vignette: 0,
};

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  enabled: true,
  font: 'Hind Siliguri',
  size: 54,
  color: '#ffffff',
  highlight: '#ffd400',
  background: 'rgba(0,0,0,0.55)',
  stroke: 0,
  y: 0.86,
  maxWidth: 0.8,
  uppercase: false,
  animation: 'pop',
};

export const DEFAULT_BRAND: Brand = {
  primary: '#1f6feb',
  secondary: '#ffd400',
  text: '#ffffff',
  font: 'Hind Siliguri',
  logoCorner: 'none',
};

export function emptyProject(id: string, name: string): Project {
  return {
    formatVersion: PROJECT_FORMAT_VERSION,
    id,
    name,
    width: 1920,
    height: 1080,
    fps: 25,
    assets: [],
    segments: [],
    zooms: [],
    captions: [],
    captionStyle: {...DEFAULT_CAPTION_STYLE},
    overlays: [],
    audio: [],
    color: structuredClone(NEUTRAL_GRADE),
    brand: {...DEFAULT_BRAND},
    markers: [],
    updatedAt: Date.now(),
  };
}

export interface PlacedSegment extends Segment {
  start: number; // timeline seconds
  end: number;
  index: number;
}

export const speedOf = (s: {speed?: number}) => (s.speed && s.speed > 0 ? s.speed : 1);

/** Speed at a source time (constant speed, or the eased speed-ramp curve). */
export function speedAt(s: Pick<Segment, 'speed' | 'ramp'>, src: number): number {
  const r = s.ramp;
  if (!r || !r.length) return speedOf(s);
  if (src <= r[0].src) return r[0].speed;
  for (let i = 0; i < r.length - 1; i++) {
    const a = r[i];
    const b = r[i + 1];
    if (src <= b.src) {
      const k = (src - a.src) / Math.max(1e-9, b.src - a.src);
      return a.speed + (b.speed - a.speed) * k * k * (3 - 2 * k);
    }
  }
  return r[r.length - 1].speed;
}

/** Cumulative source→timeline table for ramped segments (cached). */
const rampCache = new Map<string, {src: number[]; tl: number[]}>();
function rampTable(s: Pick<Segment, 'in' | 'out' | 'speed' | 'ramp'>) {
  const key = `${s.in}|${s.out}|${JSON.stringify(s.ramp)}`;
  let t = rampCache.get(key);
  if (t) return t;
  const n = Math.min(20000, Math.max(2, Math.ceil((s.out - s.in) * 60)));
  const src = [s.in];
  const tl = [0];
  const ds = (s.out - s.in) / n;
  for (let i = 1; i <= n; i++) {
    const mid = s.in + (i - 0.5) * ds;
    src.push(s.in + i * ds);
    tl.push(tl[i - 1] + ds / Math.max(0.05, speedAt(s, mid)));
  }
  t = {src, tl};
  if (rampCache.size > 500) rampCache.clear();
  rampCache.set(key, t);
  return t;
}
const lerpTable = (xs: number[], ys: number[], x: number) => {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (xs[m] <= x) lo = m;
    else hi = m;
  }
  const k = (x - xs[lo]) / Math.max(1e-12, xs[hi] - xs[lo]);
  return ys[lo] + (ys[hi] - ys[lo]) * k;
};

/** Seconds into the segment (timeline) for a source time inside it. */
export function segSrcToLocal(s: Pick<Segment, 'in' | 'out' | 'speed' | 'ramp'>, src: number): number {
  if (!s.ramp?.length) return (src - s.in) / speedOf(s);
  const t = rampTable(s);
  return lerpTable(t.src, t.tl, src);
}
/** Source time for seconds into the segment (timeline). */
export function segLocalToSrc(s: Pick<Segment, 'in' | 'out' | 'speed' | 'ramp'>, local: number): number {
  if (!s.ramp?.length) return s.in + local * speedOf(s);
  const t = rampTable(s);
  return lerpTable(t.tl, t.src, local);
}
/** Timeline length of a segment. */
export const segLen = (s: Segment) => (s.out <= s.in ? 0 : s.ramp?.length ? segSrcToLocal(s, s.out) : (s.out - s.in) / speedOf(s));

/** Ready-made speed ramps (speeds at fractions of the clip). */
export const RAMP_PRESETS: Record<string, {label: string; points: [number, number][]}> = {
  'speed-up-middle': {label: 'Fast-forward middle (board writing)', points: [[0, 1], [0.12, 4], [0.88, 4], [1, 1]]},
  'slowmo-hit': {label: 'Slow-mo hit', points: [[0, 1], [0.4, 1], [0.5, 0.3], [0.62, 0.3], [0.72, 1], [1, 1]]},
  'ramp-up': {label: 'Ramp up 1→4×', points: [[0, 1], [1, 4]]},
  'ramp-down': {label: 'Ramp down 4→1×', points: [[0, 4], [1, 1]]},
  'whoosh-in': {label: 'Whoosh in (fast start)', points: [[0, 5], [0.25, 1], [1, 1]]},
  'whoosh-out': {label: 'Whoosh out (fast end)', points: [[0, 1], [0.75, 1], [1, 5]]},
  'pulse': {label: 'Fast–slow–fast', points: [[0, 3], [0.45, 0.6], [0.55, 0.6], [1, 3]]},
};
export function rampFromPreset(s: Pick<Segment, 'in' | 'out'>, name: string) {
  const pr = RAMP_PRESETS[name];
  if (!pr) throw new Error(`unknown ramp ${name}. Available: ${Object.keys(RAMP_PRESETS).join(', ')}`);
  return pr.points.map(([f, v]) => ({src: +(s.in + (s.out - s.in) * f).toFixed(3), speed: v}));
}

export function layoutSegments(p: Project): PlacedSegment[] {
  let t = 0;
  return p.segments.map((s, index) => {
    const d = segLen(s);
    const placed = {...s, start: t, end: t + d, index};
    t += d;
    return placed;
  });
}

export function mainDuration(p: Project): number {
  return p.segments.reduce((a, s) => a + segLen(s), 0);
}

export function projectDuration(p: Project): number {
  let d = mainDuration(p);
  for (const o of p.overlays) d = Math.max(d, o.end);
  for (const a of p.audio) d = Math.max(d, a.start + (a.out - a.in));
  return Math.max(d, 1 / p.fps);
}

export function durationInFrames(p: Project): number {
  return Math.max(1, Math.round(projectDuration(p) * p.fps));
}

/** Timeline time -> segment + source time. */
export function timelineToSource(p: Project, time: number) {
  const segs = layoutSegments(p);
  for (const s of segs) {
    if (time >= s.start && time < s.end) return {segment: s, src: segLocalToSrc(s, time - s.start)};
  }
  const last = segs[segs.length - 1];
  if (last && Math.abs(time - last.end) < 1e-6) return {segment: last, src: last.out};
  return null;
}

/** Source range -> all timeline ranges where that footage appears (it may be split by cuts). */
export function sourceToTimeline(p: Project, assetId: string, srcStart: number, srcEnd: number) {
  const out: {start: number; end: number; segment: PlacedSegment}[] = [];
  for (const s of layoutSegments(p)) {
    if (s.assetId !== assetId) continue;
    const a = Math.max(srcStart, s.in);
    const b = Math.min(srcEnd, s.out);
    if (b > a) out.push({start: s.start + segSrcToLocal(s, a), end: s.start + segSrcToLocal(s, b), segment: s});
  }
  return out;
}

export interface PlacedZoom extends Zoom {
  start: number;
  end: number;
}

export function placedZooms(p: Project): PlacedZoom[] {
  const res: PlacedZoom[] = [];
  for (const z of p.zooms) {
    for (const r of sourceToTimeline(p, z.assetId, z.srcStart, z.srcEnd)) {
      const prev = res[res.length - 1];
      // a cut inside a zoom must not make it ease out and back in: merge touching pieces
      if (prev && prev.id === z.id && Math.abs(prev.end - r.start) < 1e-6) prev.end = r.end;
      else res.push({...z, start: r.start, end: r.end});
    }
  }
  return res.sort((a, b) => a.start - b.start);
}

export interface PlacedCaption extends Caption {
  start: number;
  end: number;
  /** the main-track segment this piece plays in – map times with tlToSrc / srcToTl */
  segStart: number;
  segIn: number;
  speed: number;
  seg: PlacedSegment;
}
/** timeline time → source time inside a placed caption's segment (handles speed and ramps) */
export const capTlToSrc = (c: PlacedCaption, t: number) => segLocalToSrc(c.seg, t - c.segStart);
/** source time → timeline time inside a placed caption's segment */
export const capSrcToTl = (c: PlacedCaption, src: number) => c.segStart + segSrcToLocal(c.seg, src);

export function placedCaptions(p: Project): PlacedCaption[] {
  const res: PlacedCaption[] = [];
  for (const c of p.captions) {
    for (const r of sourceToTimeline(p, c.assetId, c.srcStart, c.srcEnd)) {
      res.push({...c, start: r.start, end: r.end, segStart: r.segment.start, segIn: r.segment.in, speed: speedOf(r.segment), seg: r.segment});
    }
  }
  return res.sort((a, b) => a.start - b.start);
}

export function mergeGrade(base: ColorGrade, over?: Partial<ColorGrade>): ColorGrade {
  if (!over) return base;
  return {
    ...base,
    ...over,
    lift: {...base.lift, ...(over.lift ?? {})},
    gamma: {...base.gamma, ...(over.gamma ?? {})},
    gain: {...base.gain, ...(over.gain ?? {})},
  };
}

export const fmt = (t: number) => {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}`;
};

const AGENT_COLORS = ['#ff4d6d', '#22d3ee', '#a3e635', '#fbbf24', '#c084fc', '#fb923c', '#34d399', '#60a5fa', '#f472b6', '#facc15'];
export function agentColor(agent: string): string {
  if (agent === 'you') return '#ffffff';
  let h = 0;
  for (const ch of agent) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AGENT_COLORS[h % AGENT_COLORS.length];
}
