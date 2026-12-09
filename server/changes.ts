// Real change reports (2026-11-21, user feedback: "agents just wiggle, I can't see what they actually changed").
// After every op the server diffs the project before/after and reports, in plain numbers, what changed:
// which item was added/removed, which property moved from what to what, by how much (%, ×, seconds, EV).
import type {Project} from '../shared/types';
import {fmt, projectDuration} from '../shared/timeline';

export interface Change {
  target: string; // "Stat card “৫০% ছাড়”", "Zoom", "Colour grade"
  kind: 'add' | 'remove' | 'change';
  field?: string; // "saturation", "position X"
  from?: string;
  to?: string;
  delta?: string; // "+15%", "12% right", "+0.40s"
}

const FIELD_NAME: Record<string, string> = {
  x: 'position X', y: 'position Y', w: 'width', h: 'height', scale: 'zoom', start: 'start', end: 'end', srcStart: 'start', srcEnd: 'end',
  in: 'in point', out: 'out point', exposure: 'exposure', contrast: 'contrast', saturation: 'saturation', temperature: 'temperature',
  tint: 'tint', vibrance: 'vibrance', highlights: 'highlights', shadows: 'shadows', intensity: 'intensity', amount: 'amount',
  volume: 'volume', opacity: 'opacity', speed: 'speed', size: 'size', fontSize: 'font size', ease: 'ease', text: 'text',
};
const TIME = new Set(['start', 'end', 'srcStart', 'srcEnd', 'in', 'out', 'time', 'duration', 'fadeIn', 'fadeOut']);
const RATIO = new Set(['contrast', 'saturation', 'vibrance', 'intensity', 'amount', 'opacity', 'volume', 'gain', 'highlights', 'shadows', 'vignette', 'grain', 'sharpen', 'temperature', 'tint', 'gamma', 'lift', 'mix']);
const SKIP = new Set(['id', 'formatVersion', 'words', 'assetId', 'updatedAt', 'keyframes', 'points', 'fractions']);
const MAX = 10;

const short = (v: unknown) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  const t = (s ?? '').replace(/\s+/g, ' ').replace(/\*/g, '');
  return t.length > 34 ? t.slice(0, 33) + '…' : t;
};
const sign = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '±');

function val(k: string, v: unknown): string {
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (typeof v !== 'number') return v === undefined || v === null ? '—' : short(v);
  if (TIME.has(k)) return fmt(v);
  if (k === 'x' || k === 'y') return `${Math.round(v * 100)}%`;
  if (k === 'scale' || k === 'speed') return `${v.toFixed(2)}×`;
  if (k === 'exposure') return `${v >= 0 ? '+' : ''}${v.toFixed(2)} EV`;
  if (RATIO.has(k)) return `${Math.round(v * 100)}%`;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

function delta(k: string, a: unknown, b: unknown): string | undefined {
  if (typeof a !== 'number' || typeof b !== 'number') return undefined;
  const d = b - a;
  if (Math.abs(d) < 1e-9) return undefined;
  if (TIME.has(k)) return `${sign(d)}${Math.abs(d).toFixed(2)}s`;
  if (k === 'x') return `${Math.abs(Math.round(d * 100))}% ${d > 0 ? 'right' : 'left'}`;
  if (k === 'y') return `${Math.abs(Math.round(d * 100))}% ${d > 0 ? 'down' : 'up'}`;
  if (k === 'scale' || k === 'speed' || k === 'size' || k === 'fontSize' || k === 'w' || k === 'h') return a ? `${sign(d)}${Math.abs(Math.round((b / a - 1) * 100))}%` : undefined;
  if (k === 'exposure') return `${sign(d)}${Math.abs(d).toFixed(2)} EV`;
  if (RATIO.has(k)) return `${sign(d)}${Math.abs(Math.round(d * 100))}%`;
  return `${sign(d)}${Math.abs(+d.toFixed(2))}`;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function diffFields(target: string, a: Record<string, any> | undefined, b: Record<string, any> | undefined, out: Change[]) {
  if (!a || !b) return;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (SKIP.has(k) || same(a[k], b[k])) continue;
    if (a[k] && b[k] && typeof a[k] === 'object' && typeof b[k] === 'object' && !Array.isArray(a[k])) {
      diffFields(`${target} · ${FIELD_NAME[k] ?? k}`, a[k], b[k], out);
      continue;
    }
    out.push({target, kind: 'change', field: FIELD_NAME[k] ?? k, from: val(k, a[k]), to: val(k, b[k]), delta: delta(k, a[k], b[k])});
  }
}

type Named = {id: string} & Record<string, any>;
function diffList(list: string, before: Named[], after: Named[], name: (x: Named) => string, describe: (x: Named) => string, out: Change[]) {
  const A = new Map(before.map((x) => [x.id, x]));
  const B = new Map(after.map((x) => [x.id, x]));
  const added = after.filter((x) => !A.has(x.id));
  const removed = before.filter((x) => !B.has(x.id));
  if (added.length + removed.length > 6) {
    if (added.length) out.push({target: list, kind: 'add', to: `${added.length} added`});
    if (removed.length) out.push({target: list, kind: 'remove', from: `${removed.length} removed`});
  } else {
    for (const x of added) out.push({target: name(x), kind: 'add', to: describe(x)});
    for (const x of removed) out.push({target: name(x), kind: 'remove', from: describe(x)});
  }
  let changed = 0;
  for (const b of after) {
    const a = A.get(b.id);
    if (!a || same(a, b)) continue;
    if (++changed > 6) continue;
    diffFields(name(b), a, b, out);
  }
  if (changed > 6) out.push({target: list, kind: 'change', to: `${changed} items changed`});
}

export function describeChange(before: Project, after: Project): Change[] {
  const out: Change[] = [];
  const assetName = (id?: string) => after.assets.find((a) => a.id === id)?.name ?? before.assets.find((a) => a.id === id)?.name ?? 'clip';

  // timeline length (cuts, inserts, speed changes)
  const d0 = projectDuration(before), d1 = projectDuration(after);
  if (Math.abs(d1 - d0) > 0.01) out.push({target: 'Video length', kind: 'change', from: fmt(d0), to: fmt(d1), delta: `${sign(d1 - d0)}${Math.abs(d1 - d0).toFixed(2)}s`});
  if (before.segments.length !== after.segments.length && Math.abs(d1 - d0) <= 0.01)
    out.push({target: 'Clips', kind: 'change', from: String(before.segments.length), to: String(after.segments.length)});
  else if (Math.abs(d1 - d0) <= 0.01) diffList('Clips', before.segments as Named[], after.segments as Named[], (s) => `Clip ${assetName(s.assetId)}`, (s) => `${fmt(s.in)}–${fmt(s.out)}`, out);

  diffList('Zooms', before.zooms as Named[], after.zooms as Named[], () => 'Zoom', (z) => `${val('scale', z.scale)} at ${val('x', z.x)}, ${val('y', z.y)}`, out);
  diffList('Overlays', before.overlays as Named[], after.overlays as Named[], (o) => `${o.type}${o.text ? ` “${short(o.text)}”` : ''}`, (o) => `${fmt(o.start)}–${fmt(o.end)}${o.x !== undefined ? ` at ${val('x', o.x)}, ${val('y', o.y)}` : ''}`, out);
  diffList('Audio', before.audio as Named[], after.audio as Named[], (c) => `Audio ${assetName(c.assetId)}`, (c) => `at ${fmt(c.start)}${c.volume !== undefined ? `, volume ${val('volume', c.volume)}` : ''}`, out);
  diffList('Captions', before.captions as Named[], after.captions as Named[], (c) => `Caption “${short(c.text)}”`, (c) => short(c.text), out);
  diffList('Markers', before.markers as Named[], after.markers as Named[], (m) => `Marker “${short(m.label)}”`, (m) => fmt(m.time), out);

  diffFields('Colour grade', before.color as any, after.color as any, out);
  if (!same(before.lut, after.lut)) out.push({target: 'LUT', kind: 'change', from: before.lut ? `${before.lut.id} ${val('intensity', before.lut.intensity)}` : 'off', to: after.lut ? `${after.lut.id} ${val('intensity', after.lut.intensity)}` : 'off'});
  diffFields('Caption style', before.captionStyle as any, after.captionStyle as any, out);
  diffFields('Brand', before.brand as any, after.brand as any, out);
  if (before.width !== after.width || before.height !== after.height) out.push({target: 'Format', kind: 'change', from: `${before.width}×${before.height}`, to: `${after.width}×${after.height}`});

  return out.length > MAX ? [...out.slice(0, MAX - 1), {target: '…', kind: 'change', to: `${out.length - MAX + 1} more changes`}] : out;
}

export const changeText = (c: Change) =>
  c.kind === 'add' ? `+ ${c.target}${c.to ? `: ${c.to}` : ''}` : c.kind === 'remove' ? `− ${c.target}${c.from ? ` (${c.from})` : ''}` : `${c.target}${c.field ? ` · ${c.field}` : ''}: ${c.from ?? ''} → ${c.to ?? ''}${c.delta ? ` (${c.delta})` : ''}`;
