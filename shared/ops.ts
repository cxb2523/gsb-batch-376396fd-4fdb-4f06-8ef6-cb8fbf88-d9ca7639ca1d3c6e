// Every edit – from a human in the UI or from an AI agent over MCP – is an Op.
// applyOp is pure (mutates a clone the caller passes in) so it runs the same everywhere.
import type {AudioClip, CaptionStyle, ColorGrade, Locus, Overlay, OverlayType, Project, Segment, Word, Brand, EffectType, LutRef} from './types';
import {layoutSegments, mainDuration, mergeGrade, timelineToSource, fmt, speedOf, segLocalToSrc, segSrcToLocal, rampFromPreset, RAMP_PRESETS} from './timeline';
import {PRESETS} from './presets';

export type Op =
  | {type: 'set_meta'; name?: string; width?: number; height?: number; fps?: number}
  | {type: 'insert_segment'; assetId: string; in: number; out: number; index?: number}
  | {type: 'update_segment'; id: string; patch: Partial<Omit<Segment, 'id'>>}
  | {type: 'delete_segment'; id: string}
  | {type: 'move_segment'; id: string; index: number}
  | {type: 'split_at'; time: number}
  | {type: 'ripple_delete'; start: number; end: number; reason?: string}
  | {type: 'ripple_delete_many'; ranges: {start: number; end: number}[]; reason?: string}
  | {type: 'keep_range'; start: number; end: number}
  | {type: 'add_zoom'; start: number; end: number; x: number; y: number; scale: number; ease?: number}
  | {type: 'update_zoom'; id: string; patch: {x?: number; y?: number; scale?: number; ease?: number; srcStart?: number; srcEnd?: number}}
  | {type: 'delete_zoom'; id: string}
  | {type: 'set_captions'; assetId: string; captions: {srcStart: number; srcEnd: number; text: string; words?: Word[]}[]}
  | {type: 'add_caption'; start: number; end: number; text: string}
  | {type: 'update_caption'; id: string; text?: string; srcStart?: number; srcEnd?: number; words?: {t0: number; t1: number; w: string}[]}
  | {type: 'delete_caption'; id: string}
  | {type: 'set_caption_style'; patch: Partial<CaptionStyle>}
  | {type: 'add_overlay'; overlay: Omit<Overlay, 'id'>}
  | {type: 'update_overlay'; id: string; patch: Partial<Omit<Overlay, 'id'>>}
  | {type: 'delete_overlay'; id: string}
  | {type: 'add_audio'; clip: Omit<AudioClip, 'id'>}
  | {type: 'update_audio'; id: string; patch: Partial<Omit<AudioClip, 'id'>>}
  | {type: 'delete_audio'; id: string}
  | {type: 'set_color'; patch: Partial<ColorGrade>; segmentId?: string}
  | {type: 'reset_color'; segmentId?: string}
  | {type: 'set_brand'; patch: Partial<Brand>}
  | {type: 'add_marker'; time: number; label: string; color?: string; kind?: 'note' | 'chapter'}
  | {type: 'add_effect'; segmentId: string | 'all'; effect: EffectType; amount?: number}
  | {type: 'update_effect'; segmentId: string; id: string; amount: number}
  | {type: 'remove_effect'; segmentId: string; id: string}
  | {type: 'set_lut'; lut: LutRef | null; segmentId?: string}
  | {type: 'set_speed'; segmentId: string; speed: number}
  | {type: 'set_ramp'; segmentId: string; preset?: string; points?: {src: number; speed: number}[]; fractions?: [number, number][]}
  | {type: 'delete_marker'; id: string}
  | {type: 'apply_preset'; name: string};

/** Every op type. A type error on `_allOpsListed` means this list and the Op union above disagree. */
export const OP_TYPES = [
  'set_meta', 'insert_segment', 'update_segment', 'delete_segment', 'move_segment', 'split_at', 'ripple_delete', 'ripple_delete_many', 'keep_range',
  'add_zoom', 'update_zoom', 'delete_zoom', 'set_captions', 'add_caption', 'update_caption', 'delete_caption', 'set_caption_style',
  'add_overlay', 'update_overlay', 'delete_overlay', 'add_audio', 'update_audio', 'delete_audio', 'set_color', 'reset_color', 'set_brand',
  'add_marker', 'add_effect', 'update_effect', 'remove_effect', 'set_lut', 'set_speed', 'set_ramp', 'delete_marker', 'apply_preset',
] as const satisfies readonly Op['type'][];
const _allOpsListed: Exclude<Op['type'], (typeof OP_TYPES)[number]> extends never ? true : never = true;
void _allOpsListed;

/** Every overlay type the renderers know. */
export const OVERLAY_TYPES = ['title', 'lowerThird', 'text', 'image', 'broll', 'kinetic', 'shape', 'progress', 'counter', 'lottie', 'subscribe', 'stat', 'comment', 'post', 'icons', 'network', 'growth'] as const satisfies readonly OverlayType[];
const _allOverlaysListed: Exclude<OverlayType, (typeof OVERLAY_TYPES)[number]> extends never ? true : never = true;
void _allOverlaysListed;

export interface OpResult {
  summary: string;
  at?: Locus;
  createdId?: string;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function applyOp(p: Project, op: Op, newId: () => string): OpResult {
  const segById = (id: string) => {
    const s = p.segments.find((x) => x.id === id);
    if (!s) throw new Error(`segment ${id} not found`);
    return s;
  };
  const asset = (id: string) => {
    const a = p.assets.find((x) => x.id === id);
    if (!a) throw new Error(`asset ${id} not found`);
    return a;
  };
  // ops arrive as JSON from agents: an unknown type must be one readable error, not a silent no-op
  if (!op || !(OP_TYPES as readonly string[]).includes(op.type)) throw new Error(`unknown op type ${JSON.stringify(op?.type)}. Known: ${OP_TYPES.join(', ')}`);

  switch (op.type) {
    case 'set_meta': {
      if (op.name) p.name = op.name;
      if (op.width) p.width = Math.round(op.width / 2) * 2;
      if (op.height) p.height = Math.round(op.height / 2) * 2;
      if (op.fps) p.fps = op.fps;
      return {summary: `format ${p.width}×${p.height} @${p.fps}fps`, at: {time: 0, lane: 'preview'}};
    }
    case 'insert_segment': {
      const a = asset(op.assetId);
      const max = a.kind === 'image' ? Math.max(op.out, 1) : a.duration;
      const seg: Segment = {
        id: newId(),
        assetId: a.id,
        in: clamp(op.in, 0, max),
        out: clamp(op.out, 0, max),
        volume: 1,
        focusX: 0.5,
        focusY: 0.5,
        transition: {type: 'none', duration: 0.4},
      };
      if (seg.out <= seg.in) throw new Error('out must be greater than in');
      const idx = op.index === undefined ? p.segments.length : clamp(op.index, 0, p.segments.length);
      p.segments.splice(idx, 0, seg);
      const placed = layoutSegments(p)[idx];
      return {summary: `added ${a.name} [${fmt(seg.in)}–${fmt(seg.out)}]`, at: {time: placed.start, lane: 'main'}, createdId: seg.id};
    }
    case 'update_segment': {
      const s = segById(op.id);
      Object.assign(s, op.patch);
      // a focus set through the normal edit path is a person's decision (unless auto_reframe marks it 'auto'), so
      // auto_reframe never overwrites it again
      if ((op.patch.focusX !== undefined || op.patch.focusY !== undefined) && op.patch.framing === undefined) s.framing = 'manual';
      if (op.patch.transition) s.transition = {...s.transition, ...op.patch.transition};
      const a = asset(s.assetId);
      if (a.kind !== 'image') {
        s.in = clamp(s.in, 0, a.duration);
        s.out = clamp(s.out, 0, a.duration);
      }
      if (s.out <= s.in) throw new Error('out must be greater than in');
      const placed = layoutSegments(p).find((x) => x.id === s.id)!;
      return {summary: `updated segment ${Object.keys(op.patch).join(', ')}`, at: {time: placed.start, lane: 'main'}};
    }
    case 'delete_segment': {
      const placed = layoutSegments(p).find((x) => x.id === op.id);
      if (!placed) throw new Error(`segment ${op.id} not found`);
      p.segments = p.segments.filter((x) => x.id !== op.id);
      return {summary: `removed segment (${(placed.end - placed.start).toFixed(1)}s)`, at: {time: placed.start, lane: 'main'}};
    }
    case 'move_segment': {
      const i = p.segments.findIndex((x) => x.id === op.id);
      if (i < 0) throw new Error(`segment ${op.id} not found`);
      const [s] = p.segments.splice(i, 1);
      p.segments.splice(clamp(op.index, 0, p.segments.length), 0, s);
      const placed = layoutSegments(p).find((x) => x.id === s.id)!;
      return {summary: `moved segment to position ${op.index}`, at: {time: placed.start, lane: 'main'}};
    }
    case 'split_at': {
      const hit = timelineToSource(p, op.time);
      if (!hit) throw new Error('no segment at that time');
      const s = segById(hit.segment.id);
      if (hit.src - s.in < 1 / p.fps || s.out - hit.src < 1 / p.fps) return {summary: 'split skipped (edge)', at: {time: op.time, lane: 'main'}};
      const right: Segment = {...structuredClone(s), id: newId(), in: hit.src, transition: {type: 'none', duration: s.transition.duration}};
      s.out = hit.src;
      p.segments.splice(p.segments.indexOf(s) + 1, 0, right);
      return {summary: `split at ${fmt(op.time)}`, at: {time: op.time, lane: 'main'}, createdId: right.id};
    }
    case 'ripple_delete': {
      const removed = rippleDelete(p, op.start, op.end, newId);
      return {summary: `cut ${fmt(op.start)}–${fmt(op.end)} (${removed.toFixed(2)}s)${op.reason ? ' · ' + op.reason : ''}`, at: {time: op.start, lane: 'main'}};
    }
    case 'ripple_delete_many': {
      // delete from the end backwards so earlier timeline times stay valid
      const ranges = [...op.ranges].filter((r) => r.end > r.start).sort((a, b) => b.start - a.start);
      let total = 0;
      for (const r of ranges) total += rippleDelete(p, r.start, r.end, newId);
      const first = ranges[ranges.length - 1];
      return {summary: `cut ${ranges.length} ranges, ${total.toFixed(1)}s removed${op.reason ? ' · ' + op.reason : ''}`, at: {time: first?.start ?? 0, lane: 'main'}};
    }
    case 'keep_range': {
      const total = mainDuration(p);
      if (op.end < total) rippleDelete(p, op.end, total, newId);
      // rippleDelete already moves, trims and removes the overlays (shifting them again here moved every overlay of a
      // clip that does not start at 0 too far left)
      if (op.start > 0) rippleDelete(p, 0, op.start, newId);
      return {summary: `kept ${fmt(op.start)}–${fmt(op.end)}`, at: {time: 0, lane: 'main'}};
    }
    case 'add_zoom': {
      const a = timelineToSource(p, op.start);
      if (!a) throw new Error('no footage at zoom start');
      const segEnd = a.segment.out;
      const b = timelineToSource(p, op.end);
      const srcEnd = b && b.segment.assetId === a.segment.assetId && b.src > a.src ? b.src : Math.min(segEnd, a.src + (op.end - op.start));
      const id = newId();
      p.zooms.push({
        id,
        assetId: a.segment.assetId,
        srcStart: a.src,
        srcEnd,
        x: clamp(op.x, 0, 1),
        y: clamp(op.y, 0, 1),
        scale: clamp(op.scale, 1, 4),
        ease: op.ease ?? 0.5,
      });
      return {summary: `zoom ${op.scale.toFixed(2)}× at (${op.x.toFixed(2)}, ${op.y.toFixed(2)}) ${fmt(op.start)}–${fmt(op.end)}`, at: {time: op.start, lane: 'zoom'}, createdId: id};
    }
    case 'update_zoom': {
      const z = p.zooms.find((x) => x.id === op.id);
      if (!z) throw new Error(`zoom ${op.id} not found`);
      Object.assign(z, op.patch);
      return {summary: `adjusted zoom`, at: {time: srcToTl(p, z.assetId, z.srcStart), lane: 'zoom'}};
    }
    case 'delete_zoom': {
      const z = p.zooms.find((x) => x.id === op.id);
      p.zooms = p.zooms.filter((x) => x.id !== op.id);
      return {summary: `removed zoom`, at: z ? {time: srcToTl(p, z.assetId, z.srcStart), lane: 'zoom'} : undefined};
    }
    case 'set_captions': {
      p.captions = p.captions.filter((c) => c.assetId !== op.assetId);
      for (const c of op.captions) p.captions.push({id: newId(), assetId: op.assetId, ...c});
      p.captions.sort((a, b) => a.srcStart - b.srcStart);
      return {summary: `${op.captions.length} captions set`, at: {time: 0, lane: 'caption'}};
    }
    case 'add_caption': {
      const a = timelineToSource(p, op.start);
      if (!a) throw new Error('no footage at caption start');
      const id = newId();
      p.captions.push({id, assetId: a.segment.assetId, srcStart: a.src, srcEnd: a.src + (op.end - op.start), text: op.text});
      p.captions.sort((x, y) => x.srcStart - y.srcStart);
      return {summary: `caption “${op.text.slice(0, 40)}”`, at: {time: op.start, lane: 'caption'}, createdId: id};
    }
    case 'update_caption': {
      const c = p.captions.find((x) => x.id === op.id);
      if (!c) throw new Error(`caption ${op.id} not found`);
      if (op.words !== undefined) {
        // proofread words WITH their timings (keeps word-by-word caption animation intact)
        c.words = op.words;
        c.text = op.text ?? op.words.map((w) => w.w).join(' ');
      } else if (op.text !== undefined && op.text !== c.text) {
        c.text = op.text;
        c.words = undefined; // word timings no longer match
      }
      if (op.srcStart !== undefined) c.srcStart = op.srcStart;
      if (op.srcEnd !== undefined) c.srcEnd = op.srcEnd;
      return {summary: `caption → “${c.text.slice(0, 40)}”`, at: {time: srcToTl(p, c.assetId, c.srcStart), lane: 'caption'}};
    }
    case 'delete_caption': {
      const c = p.captions.find((x) => x.id === op.id);
      p.captions = p.captions.filter((x) => x.id !== op.id);
      return {summary: 'removed caption', at: c ? {time: srcToTl(p, c.assetId, c.srcStart), lane: 'caption'} : undefined};
    }
    case 'set_caption_style': {
      Object.assign(p.captionStyle, op.patch);
      return {summary: `caption style: ${Object.keys(op.patch).join(', ')}`, at: {time: 0, lane: 'captionStyle'}};
    }
    case 'add_overlay': {
      const id = newId();
      if (!op.overlay || !(OVERLAY_TYPES as readonly string[]).includes(op.overlay.type)) throw new Error(`unknown overlay type ${JSON.stringify(op.overlay?.type)}. Known: ${OVERLAY_TYPES.join(', ')}`);
      if (op.overlay.end <= op.overlay.start) throw new Error('end must be after start');
      if (op.overlay.assetId) asset(op.overlay.assetId);
      p.overlays.push({...op.overlay, id});
      return {summary: `${op.overlay.type}${op.overlay.text ? ` “${op.overlay.text.slice(0, 30)}”` : ''} ${fmt(op.overlay.start)}–${fmt(op.overlay.end)}`, at: {time: op.overlay.start, lane: 'overlay'}, createdId: id};
    }
    case 'update_overlay': {
      const o = p.overlays.find((x) => x.id === op.id);
      if (!o) throw new Error(`overlay ${op.id} not found`);
      Object.assign(o, op.patch);
      return {summary: `updated ${o.type}`, at: {time: o.start, lane: 'overlay'}};
    }
    case 'delete_overlay': {
      const o = p.overlays.find((x) => x.id === op.id);
      p.overlays = p.overlays.filter((x) => x.id !== op.id);
      return {summary: `removed ${o?.type ?? 'overlay'}`, at: o ? {time: o.start, lane: 'overlay'} : undefined};
    }
    case 'add_audio': {
      const a = asset(op.clip.assetId);
      const id = newId();
      p.audio.push({...op.clip, out: Math.min(op.clip.out, a.duration), id});
      return {summary: `audio ${a.name} at ${fmt(op.clip.start)}`, at: {time: op.clip.start, lane: op.clip.lane === 'sfx' ? 'sfx' : 'audio'}, createdId: id};
    }
    case 'update_audio': {
      const c = p.audio.find((x) => x.id === op.id);
      if (!c) throw new Error(`audio ${op.id} not found`);
      Object.assign(c, op.patch);
      return {summary: `updated audio`, at: {time: c.start, lane: c.lane === 'sfx' ? 'sfx' : 'audio'}};
    }
    case 'delete_audio': {
      const c = p.audio.find((x) => x.id === op.id);
      p.audio = p.audio.filter((x) => x.id !== op.id);
      return {summary: 'removed audio', at: c ? {time: c.start, lane: 'audio'} : undefined};
    }
    case 'set_color': {
      if (op.segmentId) {
        const s = segById(op.segmentId);
        s.color = mergeGrade(mergeGrade(p.color, s.color), op.patch);
        const placed = layoutSegments(p).find((x) => x.id === s.id)!;
        return {summary: `segment grade: ${Object.keys(op.patch).join(', ')}`, at: {time: placed.start, lane: 'color'}};
      }
      p.color = mergeGrade(p.color, op.patch);
      return {summary: `grade: ${Object.keys(op.patch).join(', ')}`, at: {time: 0, lane: 'color'}};
    }
    case 'reset_color': {
      if (op.segmentId) segById(op.segmentId).color = undefined;
      else p.color = mergeGrade(p.color, {exposure: 0, contrast: 1, saturation: 1, temperature: 0, tint: 0, lift: {r: 0, g: 0, b: 0}, gamma: {r: 1, g: 1, b: 1}, gain: {r: 1, g: 1, b: 1}, vignette: 0});
      return {summary: 'grade reset', at: {time: 0, lane: 'color'}};
    }
    case 'set_brand': {
      Object.assign(p.brand, op.patch);
      return {summary: `brand: ${Object.keys(op.patch).join(', ')}`, at: {time: 0, lane: 'brand'}};
    }
    case 'add_effect': {
      const targets = op.segmentId === 'all' ? p.segments : [segById(op.segmentId)];
      for (const s of targets) (s.effects ??= []).push({id: newId(), type: op.effect, amount: clamp(op.amount ?? 0.5, 0, 1)});
      const first = op.segmentId === 'all' ? undefined : layoutSegments(p).find((x) => x.id === op.segmentId);
      return {summary: `effect ${op.effect} ${Math.round((op.amount ?? 0.5) * 100)}%${op.segmentId === 'all' ? ' on all clips' : ''}`, at: {time: first?.start ?? 0, lane: 'main'}};
    }
    case 'update_effect': {
      const e = segById(op.segmentId).effects?.find((x) => x.id === op.id);
      if (!e) throw new Error(`effect ${op.id} not found`);
      e.amount = clamp(op.amount, 0, 1);
      return {summary: `${e.type} → ${Math.round(e.amount * 100)}%`, at: {time: layoutSegments(p).find((x) => x.id === op.segmentId)!.start, lane: 'main'}};
    }
    case 'remove_effect': {
      const s = segById(op.segmentId);
      s.effects = (s.effects ?? []).filter((x) => x.id !== op.id);
      return {summary: 'effect removed', at: {time: layoutSegments(p).find((x) => x.id === op.segmentId)!.start, lane: 'main'}};
    }
    case 'set_lut': {
      if (op.segmentId) segById(op.segmentId).lut = op.lut ?? undefined;
      else p.lut = op.lut ?? undefined;
      return {summary: op.lut ? `LUT ${op.lut.id} ${Math.round(op.lut.intensity * 100)}%${op.segmentId ? ' (clip)' : ''}` : 'LUT removed', at: {time: 0, lane: 'color'}};
    }
    case 'set_ramp': {
      const s = segById(op.segmentId);
      if (!op.preset && !op.points && !op.fractions) {
        s.ramp = undefined;
        return {summary: 'speed ramp removed', at: {time: layoutSegments(p).find((x) => x.id === s.id)!.start, lane: 'main'}};
      }
      let pts = op.preset ? rampFromPreset(s, op.preset) : op.points ?? op.fractions!.map(([f, v]) => ({src: s.in + (s.out - s.in) * f, speed: v}));
      pts = pts.map((x) => ({src: +clamp(x.src, s.in, s.out).toFixed(3), speed: clamp(x.speed, 0.1, 16)})).sort((a, b) => a.src - b.src);
      if (pts.length < 1) throw new Error('a ramp needs at least one point');
      s.ramp = pts;
      s.speed = undefined;
      const placed = layoutSegments(p).find((x) => x.id === s.id)!;
      return {summary: `speed ramp ${op.preset ? `“${RAMP_PRESETS[op.preset].label}”` : pts.map((x) => `${x.speed}×`).join('→')} (${(placed.end - placed.start).toFixed(1)}s)`, at: {time: placed.start, lane: 'main'}};
    }
    case 'set_speed': {
      const s = segById(op.segmentId);
      s.ramp = undefined;
      s.speed = clamp(op.speed, 0.25, 4);
      return {summary: `speed ${s.speed}×`, at: {time: layoutSegments(p).find((x) => x.id === s.id)!.start, lane: 'main'}};
    }
    case 'add_marker': {
      const id = newId();
      p.markers.push({id, time: op.time, label: op.label, color: op.color ?? (op.kind === 'chapter' ? '#22d3ee' : '#fbbf24'), kind: op.kind ?? 'note'});
      return {summary: `marker “${op.label}”`, at: {time: op.time, lane: 'main'}, createdId: id};
    }
    case 'delete_marker': {
      p.markers = p.markers.filter((m) => m.id !== op.id);
      return {summary: 'removed marker'};
    }
    case 'apply_preset': {
      const preset = PRESETS[op.name];
      if (!preset) throw new Error(`unknown preset ${op.name}. Available: ${Object.keys(PRESETS).join(', ')}`);
      preset.apply(p);
      return {summary: `preset “${preset.label}”`, at: {time: 0, lane: 'preview'}};
    }
  }
}

function srcToTl(p: Project, assetId: string, src: number): number {
  for (const s of layoutSegments(p)) if (s.assetId === assetId && src >= s.in && src <= s.out) return s.start + segSrcToLocal(s, src);
  return 0;
}

/** Remove a timeline range from the main track, closing the gap. Returns seconds removed. */
function rippleDelete(p: Project, start: number, end: number, newId: () => string): number {
  if (end <= start) return 0;
  const out: Segment[] = [];
  let removed = 0;
  for (const s of layoutSegments(p)) {
    const {start: a, end: b, index: _i, ...seg} = s;
    if (b <= start || a >= end) {
      out.push(seg);
      continue;
    }
    const cutA = Math.max(a, start);
    const cutB = Math.min(b, end);
    removed += cutB - cutA;
    if (cutA > a) out.push({...seg, out: segLocalToSrc(seg, cutA - a)});
    if (cutB < b) out.push({...seg, id: cutA > a ? newId() : seg.id, in: segLocalToSrc(seg, cutB - a), transition: cutA > a ? {type: 'none', duration: seg.transition.duration} : seg.transition});
  }
  p.segments = out;
  // timeline-anchored overlays and markers: a time inside the cut lands on the cut point, a time after it moves left.
  // So an overlay before the cut is unchanged, one across it loses the cut part, and one entirely inside it is removed.
  const d = end - start;
  const move = (t: number) => (t <= start ? t : t < end ? start : t - d);
  p.overlays = p.overlays.filter((o) => {
    const a = move(o.start);
    const b = move(o.end);
    if (b - a < 1e-6) return false;
    o.start = a;
    o.end = b;
    return true;
  });
  for (const m of p.markers) m.time = move(m.time);
  return removed;
}
