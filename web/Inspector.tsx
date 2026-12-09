import React, {useEffect, useRef, useState} from 'react';
import {Heading, PanelBottom, Type, Zap, Circle, MoveUpRight, Underline, Highlighter, Hash, BellRing, GaugeCircle, ZoomIn, Captions, Bookmark, Scissors, BarChart3, MessageCircle, Crosshair, Heart, Shapes, Users, TrendingUp} from 'lucide-react';
import type {ColorGrade, EffectType, Overlay, Project, RGB, TransitionType} from '../shared/types';
import {fmt, layoutSegments, mergeGrade, placedCaptions, placedZooms, speedOf, speedAt, RAMP_PRESETS, type PlacedSegment} from '../shared/timeline';
import {FONTS} from '../shared/fonts';
import {api, loadLibrary, REMOTION_ONLY, op, lottieMissing, set, toast, useStore} from './store';
import {seek} from './player';
import {LibraryPanel} from './Library';
import {Transcript} from './Transcript';

type Tab = 'inspect' | 'library' | 'color' | 'captions' | 'transcript' | 'brand';
const TABS: [Tab, string][] = [
  ['inspect', 'Inspect'],
  ['library', 'Library'],
  ['color', 'Color'],
  ['captions', 'Captions'],
  ['transcript', 'Transcript'],
  ['brand', 'Brand'],
];

export function Inspector() {
  const [tab, setTab] = useState<Tab>('inspect');
  const followTab = useStore((s) => s.followTab);
  const tabNonce = useStore((s) => s.tabNonce);
  useEffect(() => {
    if (followTab) setTab(followTab as Tab);
  }, [followTab, tabNonce]);
  return (
    <div className="inspector">
      <div className="tabs">
        {TABS.map(([t, label]) => (
          <button key={t} data-tab={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {label}
          </button>
        ))}
      </div>
      <div className="panel">
        {tab === 'inspect' && <Inspect />}
        {tab === 'library' && <LibraryPanel />}
        {tab === 'color' && <ColorPanel />}
        {tab === 'captions' && <CaptionsPanel />}
        {tab === 'transcript' && <Transcript />}
        {tab === 'brand' && <BrandPanel />}
      </div>
    </div>
  );
}

export const EFFECT_LABEL: Record<EffectType, string> = {
  blur: 'Blur',
  bw: 'Black & white',
  sepia: 'Sepia',
  grain: 'Film grain',
  glow: 'Glow / bloom',
  chromatic: 'RGB split',
  kenburns: 'Ken Burns (slow zoom)',
  shake: 'Camera shake',
  punch: 'Punch-in',
  letterbox: 'Cinema bars',
  mirror: 'Mirror',
  vhs: 'VHS / retro',
};
export const TRANSITIONS: TransitionType[] = ['none', 'fade', 'dip', 'slide', 'wipe', 'zoom', 'whip', 'flash', 'leak'];

// ------------------------------------------------------------------ inspect
function Inspect() {
  const project = useStore((s) => s.project)!;
  const sel = useStore((s) => s.selection);
  const time = useStore((s) => s.time);
  if (!sel || sel.kind === 'asset') {
    // every graphic here is drawn by the built-in renderer; only Lottie needs an optional component, and this gate
    // still asks for Remotion, although the free Lottie engine draws it in exports too
    const add = (overlay: Omit<Overlay, 'id'>) => {
      const missing = REMOTION_ONLY.includes(overlay.type) ? lottieMissing() : null;
      if (missing) return toast(missing);
      return op({type: 'add_overlay', overlay});
    };
    return (
      <div className="stack">
        <h4>Quick GFX</h4>
        <div className="chips">
          <button className="chip" style={{'--chip': 'var(--c-gfx)'} as React.CSSProperties} onClick={() => add({type: 'title', start: time, end: time + 3, text: 'Chapter 1', subtitle: 'Title', animation: 'pop'})}><Bookmark size={13} /> Chapter title</button>
          <button className="chip" style={{'--chip': 'var(--c-text)'} as React.CSSProperties} onClick={() => add({type: 'stat', start: time, end: time + 3.5, from: 0, to: 99, suffix: '%', text: 'Success rate', x: 0.5, y: 0.63, size: 85})}><BarChart3 size={13} /> Stat card</button>
          <button className="chip" style={{'--chip': 'var(--danger)'} as React.CSSProperties} onClick={() => add({type: 'kinetic', start: time, end: time + 2.2, text: 'STOP\n*doing this*', x: 0.5, y: 0.64, size: 130, rotation: -4, font: 'Anton'})}><Zap size={13} /> Text slam</button>
          <button className="chip" style={{'--chip': 'var(--c-zoom)'} as React.CSSProperties} onClick={() => add({type: 'comment', start: time, end: time + 4, text: 'This was so useful, thank you!', subtitle: '@student', x: 0.5, y: 0.62, size: 90})}><MessageCircle size={13} /> Comment bubble</button>
          <button className="chip" style={{'--chip': 'var(--accent)'} as React.CSSProperties} onClick={() => op({type: 'add_zoom', start: time, end: time + 0.7, x: 0.5, y: 0.4, scale: 1.3})}><Crosshair size={13} /> Punch zoom</button>
          <button className="chip" style={{'--chip': '#ff2d55'} as React.CSSProperties} onClick={() => add({type: 'post', start: time, end: time + 3, text: 'YOUR PLATFORM', subtitle: '@yourstory', from: 120, to: 12400, x: 0.5, y: 0.58, size: 90})}><Heart size={13} /> Social post</button>
          <button className="chip" style={{'--chip': 'var(--c-broll)'} as React.CSSProperties} onClick={() => add({type: 'icons', start: time, end: time + 3.5, x: 0.5, y: 0.6, size: 90, items: [{label: 'one', icon: 'briefcase', at: 0}, {label: 'two', icon: 'user', at: 1}, {label: 'three', icon: 'book', at: 2}]})}><Shapes size={13} /> Icon badges</button>
          <button className="chip" style={{'--chip': 'var(--c-music)'} as React.CSSProperties} onClick={() => add({type: 'network', start: time, end: time + 1.8, text: 'community', subtitle: 'find your'})}><Users size={13} /> Network scene</button>
          <button className="chip" style={{'--chip': 'var(--c-voice)'} as React.CSSProperties} onClick={() => add({type: 'growth', start: time, end: time + 3, text: 'Growth', x: 0.5, y: 0.6, size: 90})}><TrendingUp size={13} /> Growth chart</button>
          <button className="chip" style={{'--chip': 'var(--c-sfx)'} as React.CSSProperties} onClick={() => add({type: 'lowerThird', start: time, end: time + 5, text: 'Name', subtitle: 'Role', animation: 'slide'})}><PanelBottom size={13} /> Name tag</button>
        </div>
        <h4>Add at playhead ({fmt(time)})</h4>
        <div className="grid2">
          <button onClick={() => add({type: 'title', start: time, end: time + 3, text: 'Title', subtitle: 'Chapter 1', animation: 'pop'})}><Heading size={14} /> Title card</button>
          <button onClick={() => add({type: 'lowerThird', start: time, end: time + 5, text: 'Name', subtitle: 'Role', animation: 'slide'})}><PanelBottom size={14} /> Lower third</button>
          <button onClick={() => add({type: 'text', start: time, end: time + 3, text: 'Text', x: 0.5, y: 0.2, size: 72, animation: 'pop'})}><Type size={14} /> Text</button>
          <button onClick={() => add({type: 'kinetic', start: time, end: time + 3, text: 'big *kinetic* text', x: 0.5, y: 0.42, size: 120})}><Zap size={14} /> Kinetic text</button>
          <button onClick={() => add({type: 'shape', shape: 'circle', start: time, end: time + 4, x: 0.5, y: 0.5, w: 0.25, h: 0.2, color: '#ff3b3b'})}><Circle size={14} /> Circle</button>
          <button onClick={() => add({type: 'shape', shape: 'arrow', start: time, end: time + 4, x: 0.5, y: 0.5, w: 0.18, h: 0.14, color: '#ffd400'})}><MoveUpRight size={14} /> Arrow</button>
          <button onClick={() => add({type: 'shape', shape: 'underline', start: time, end: time + 4, x: 0.5, y: 0.5, w: 0.3, h: 0.06, color: '#ff3b3b'})}><Underline size={14} /> Underline</button>
          <button onClick={() => add({type: 'shape', shape: 'highlight', start: time, end: time + 4, x: 0.5, y: 0.5, w: 0.3, h: 0.07, color: '#ffe94d'})}><Highlighter size={14} /> Highlighter</button>
          <button onClick={() => add({type: 'counter', start: time, end: time + 3, from: 0, to: 100, suffix: '%', x: 0.5, y: 0.4})}><Hash size={14} /> Counter</button>
          <button onClick={() => add({type: 'subscribe', start: time, end: time + 3.5, x: 0.5, y: 0.82})}><BellRing size={14} /> Subscribe</button>
          <button onClick={() => add({type: 'progress', start: 0, end: Math.max(1, layoutSegments(project).at(-1)?.end ?? 10), size: 10})}><GaugeCircle size={14} /> Progress bar</button>
          <button onClick={() => op({type: 'add_zoom', start: time, end: time + 4, x: 0.5, y: 0.4, scale: 1.6})}><ZoomIn size={14} /> Zoom</button>
          <button onClick={() => op({type: 'add_caption', start: time, end: time + 2.5, text: 'Caption'})}><Captions size={14} /> Caption</button>
          <button onClick={() => op({type: 'add_marker', time, label: 'Chapter', kind: 'chapter'})}><Bookmark size={14} /> Chapter</button>
          <button onClick={() => op({type: 'split_at', time})}><Scissors size={14} /> Split (S)</button>
        </div>
        <p className="muted small">Select anything on the timeline to edit it. Drag media from the pool onto the timeline, drag clip edges to trim, drag text on the preview to move it. Claude's agents appear as coloured cursors.</p>
      </div>
    );
  }
  if (sel.kind === 'segment') return <SegmentInspect project={project} id={sel.id} />;
  if (sel.kind === 'zoom') return <ZoomInspect project={project} id={sel.id} />;
  if (sel.kind === 'caption') return <CaptionInspect project={project} id={sel.id} />;
  if (sel.kind === 'overlay') return <OverlayInspect project={project} id={sel.id} />;
  return <AudioInspect project={project} id={sel.id} />;
}

export function Num({label, value, onChange, min, max, step = 0.01}: {label: string; value: number; onChange: (v: number) => void; min: number; max: number; step?: number}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <label className="num">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => setV(Number(e.target.value))} onPointerUp={() => v !== value && onChange(v)} onKeyUp={() => v !== value && onChange(v)} />
      <input type="number" step={step} value={Number(v.toFixed(3))} onChange={(e) => setV(Number(e.target.value))} onBlur={() => v !== value && onChange(v)} />
    </label>
  );
}
export function Txt({label, value, onChange, area}: {label: string; value: string; onChange: (v: string) => void; area?: boolean}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <label className="txt">
      <span>{label}</span>
      {area ? <textarea value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onChange(v)} rows={3} /> : <input value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onChange(v)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />}
    </label>
  );
}
function Pick<T extends string>({value, options, onChange, labels}: {value: T; options: readonly T[]; onChange: (v: T) => void; labels?: Partial<Record<T, string>>}) {
  return (
    <div className="row">
      {options.map((o) => (
        <button key={o} className={value === o ? 'on' : ''} onClick={() => onChange(o)}>
          {labels?.[o] ?? o}
        </button>
      ))}
    </div>
  );
}
function FontSelect({value, onChange}: {value: string; onChange: (v: string) => void}) {
  return (
    <label className="txt">
      <span>Font</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} style={{fontFamily: `'${value}'`}}>
        {FONTS.map((f) => (
          <option key={f} style={{fontFamily: `'${f}'`}}>
            {f}
          </option>
        ))}
      </select>
    </label>
  );
}

function LutPicker({value, onChange}: {value?: {id: string; intensity: number}; onChange: (v: {id: string; intensity: number} | null) => void}) {
  const lib = useStore((s) => s.library);
  return (
    <div className="stack">
      <label className="txt">
        <span>LUT</span>
        <select value={value?.id ?? ''} onChange={(e) => onChange(e.target.value ? {id: e.target.value, intensity: value?.intensity ?? 1} : null)}>
          <option value="">— none —</option>
          {lib?.luts.map((l) => (
            <option key={l.id} value={l.id} title={l.description}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      {value && <Num label="Intensity" value={value.intensity} min={0} max={1} onChange={(v) => onChange({...value, intensity: v})} />}
    </div>
  );
}

function SegmentInspect({project, id}: {project: Project; id: string}) {
  const lib = useStore((s) => s.library);
  const s = layoutSegments(project).find((x) => x.id === id);
  if (!s) return <p className="muted">Segment gone.</p>;
  const a = project.assets.find((x) => x.id === s.assetId);
  const u = (patch: object) => op({type: 'update_segment', id, patch});
  return (
    <div className="stack">
      <h4>Clip · {a?.name}</h4>
      <p className="muted small">
        timeline {fmt(s.start)}–{fmt(s.end)} · source {fmt(s.in)}–{fmt(s.out)}
      </p>
      <Num label="In (src)" value={s.in} min={0} max={a?.duration || s.out} step={0.04} onChange={(v) => u({in: v})} />
      <Num label="Out (src)" value={s.out} min={0} max={a?.duration || s.out + 10} step={0.04} onChange={(v) => u({out: v})} />
      <Num label="Volume" value={s.volume} min={0} max={2} onChange={(v) => u({volume: v})} />
      <Num label="Speed" value={s.ramp?.length ? 1 : speedOf(s)} min={0.25} max={4} step={0.05} onChange={(v) => op({type: 'set_speed', segmentId: id, speed: v})} />
      <h4>Speed ramp</h4>
      <div className="lib-grid">
        {Object.entries(RAMP_PRESETS).map(([k, r]) => (
          <button key={k} title={r.points.map(([, v]) => `${v}×`).join(' → ')} onClick={() => op({type: 'set_ramp', segmentId: id, preset: k})}>
            {r.label}
          </button>
        ))}
      </div>
      {s.ramp?.length ? <RampEditor seg={s} /> : <p className="muted small">Pick a ramp, then drag the points on the curve.</p>}
      <h4>Transition in</h4>
      <Pick value={s.transition.type} options={TRANSITIONS} onChange={(t) => u({transition: {type: t, duration: s.transition.duration}})} />
      <Num label="Duration" value={s.transition.duration} min={0.1} max={2} onChange={(v) => u({transition: {type: s.transition.type, duration: v}})} />
      <h4>Effects</h4>
      {(s.effects ?? []).map((e) => (
        <div key={e.id} className="fx-row">
          <Num label={EFFECT_LABEL[e.type]} value={e.amount} min={0} max={1} onChange={(v) => op({type: 'update_effect', segmentId: id, id: e.id, amount: v})} />
          <button className="danger" title="Remove" onClick={() => op({type: 'remove_effect', segmentId: id, id: e.id})}>
            ✕
          </button>
        </div>
      ))}
      <select value="" onChange={(e) => e.target.value && op({type: 'add_effect', segmentId: id, effect: e.target.value as EffectType, amount: 0.5})}>
        <option value="">＋ Add effect…</option>
        {(lib?.effects ?? Object.keys(EFFECT_LABEL)).map((k) => (
          <option key={k} value={k}>
            {EFFECT_LABEL[k as EffectType]}
          </option>
        ))}
      </select>
      <h4>Clip LUT (overrides project)</h4>
      <LutPicker value={s.lut} onChange={(lut) => op({type: 'set_lut', lut, segmentId: id})} />
      <h4>Reframe focus{s.framing === 'manual' ? ' · set by hand' : s.framing === 'auto' ? ' · auto' : ''}</h4>
      <Num label="Focus X" value={s.focusX} min={0} max={1} onChange={(v) => u({focusX: v})} />
      <Num label="Focus Y" value={s.focusY} min={0} max={1} onChange={(v) => u({focusY: v})} />
      <div className="row">
        <button onClick={() => op({type: 'move_segment', id, index: s.index - 1})} disabled={s.index === 0}>
          ← Move
        </button>
        <button onClick={() => op({type: 'move_segment', id, index: s.index + 1})}>Move →</button>
        <button className="danger" onClick={() => op({type: 'delete_segment', id}).then(() => set({selection: null}))}>
          Delete
        </button>
      </div>
      {s.color && <button onClick={() => op({type: 'reset_color', segmentId: id})}>Remove clip grade</button>}
    </div>
  );
}

function ZoomInspect({project, id}: {project: Project; id: string}) {
  const z = placedZooms(project).find((x) => x.id === id);
  const ref = useRef<HTMLDivElement>(null);
  if (!z) return <p className="muted">Zoom gone.</p>;
  const u = (patch: object) => op({type: 'update_zoom', id, patch});
  return (
    <div className="stack">
      <h4>
        Zoom {fmt(z.start)}–{fmt(z.end)}
      </h4>
      <p className="muted small">Click the picture to set the point to zoom into.</p>
      <div
        ref={ref}
        className="zoom-pick"
        style={{aspectRatio: String(project.width / project.height)}}
        onClick={(e) => {
          const r = ref.current!.getBoundingClientRect();
          u({x: +((e.clientX - r.left) / r.width).toFixed(3), y: +((e.clientY - r.top) / r.height).toFixed(3)});
        }}
      >
        <img src={`/api/frame?time=${z.start + 0.01}&mode=source&width=480&project=${project.id}`} />
        <div className="zoom-box" style={{left: `${z.x * 100}%`, top: `${z.y * 100}%`, width: `${100 / z.scale}%`, height: `${100 / z.scale}%`, transform: `translate(${-z.x * 100}%, ${-z.y * 100}%)`}} />
      </div>
      <Num label="Scale" value={z.scale} min={1} max={4} onChange={(v) => u({scale: v})} />
      <Num label="Ease (s)" value={z.ease} min={0} max={2} onChange={(v) => u({ease: v})} />
      <button className="danger" onClick={() => op({type: 'delete_zoom', id}).then(() => set({selection: null}))}>
        Delete zoom
      </button>
    </div>
  );
}

function CaptionInspect({project, id}: {project: Project; id: string}) {
  const c = project.captions.find((x) => x.id === id);
  if (!c) return <p className="muted">Caption gone.</p>;
  return (
    <div className="stack">
      <h4>Caption</h4>
      <Txt label="Text" area value={c.text} onChange={(text) => op({type: 'update_caption', id, text})} />
      <p className="muted small">
        source {fmt(c.srcStart)}–{fmt(c.srcEnd)} · drag on the preview to move all captions up/down
      </p>
      <Num label="Start (src)" value={c.srcStart} min={Math.max(0, c.srcStart - 5)} max={c.srcEnd} step={0.04} onChange={(v) => op({type: 'update_caption', id, srcStart: v})} />
      <Num label="End (src)" value={c.srcEnd} min={c.srcStart} max={c.srcEnd + 5} step={0.04} onChange={(v) => op({type: 'update_caption', id, srcEnd: v})} />
      <button className="danger" onClick={() => op({type: 'delete_caption', id}).then(() => set({selection: null}))}>
        Delete caption
      </button>
    </div>
  );
}

function OverlayInspect({project, id}: {project: Project; id: string}) {
  const o = project.overlays.find((x) => x.id === id);
  const lib = useStore((s) => s.library);
  if (!o) return <p className="muted">Overlay gone.</p>;
  const u = (patch: Partial<Overlay>) => op({type: 'update_overlay', id, patch});
  const textual = ['title', 'lowerThird', 'text', 'kinetic', 'counter', 'subscribe', 'stat', 'comment', 'post', 'network', 'growth'].includes(o.type);
  const positioned = !['title', 'lowerThird', 'broll', 'progress'].includes(o.type);
  return (
    <div className="stack">
      <h4>{o.type}{o.shape ? ` · ${o.shape}` : ''}</h4>
      <Num label="Start" value={o.start} min={0} max={o.end} step={0.04} onChange={(v) => u({start: v})} />
      <Num label="End" value={o.end} min={o.start} max={o.end + 30} step={0.04} onChange={(v) => u({end: v})} />
      {textual && <Txt label={o.type === 'kinetic' ? 'Text (*word* = accent, new line = break)' : o.type === 'subscribe' ? 'Button text' : o.type === 'counter' || o.type === 'stat' ? 'Label under number' : o.type === 'comment' ? 'Comment' : 'Text'} area value={o.text ?? ''} onChange={(text) => u({text})} />}
      {(o.type === 'title' || o.type === 'lowerThird' || o.type === 'subscribe' || o.type === 'stat' || o.type === 'comment') && <Txt label={o.type === 'subscribe' ? 'After click' : o.type === 'comment' ? 'Name (@user)' : 'Subtitle'} value={o.subtitle ?? ''} onChange={(subtitle) => u({subtitle})} />}
      {(o.type === 'counter' || o.type === 'stat') && (
        <>
          <div className="grid2">
            <Num label="From" value={o.from ?? 0} min={0} max={100000} step={1} onChange={(from) => u({from})} />
            <Num label="To" value={o.to ?? 100} min={0} max={100000} step={1} onChange={(to) => u({to})} />
          </div>
          <div className="grid2">
            <Txt label="Prefix" value={o.prefix ?? ''} onChange={(prefix) => u({prefix})} />
            <Txt label="Suffix" value={o.suffix ?? ''} onChange={(suffix) => u({suffix})} />
          </div>
        </>
      )}
      {o.type === 'shape' && <Pick value={o.shape ?? 'circle'} options={(lib?.shapes ?? ['arrow', 'circle', 'underline', 'box', 'highlight', 'check', 'cross']) as never[]} onChange={(shape) => u({shape})} />}
      {positioned && (
        <>
          <Num label="X" value={o.x ?? 0.5} min={0} max={1} onChange={(x) => u({x})} />
          <Num label="Y" value={o.y ?? 0.5} min={0} max={1} onChange={(y) => u({y})} />
          <Num label="Rotation" value={o.rotation ?? 0} min={-180} max={180} step={1} onChange={(rotation) => u({rotation})} />
        </>
      )}
      {(o.type === 'image' || o.type === 'shape' || o.type === 'lottie') && <Num label="Width" value={o.w ?? 0.3} min={0.02} max={1} onChange={(w) => u({w})} />}
      {o.type === 'shape' && (
        <>
          <Num label="Height" value={o.h ?? 0.12} min={0.02} max={1} onChange={(h) => u({h})} />
          <Num label="Stroke" value={o.stroke ?? 8} min={1} max={30} step={1} onChange={(stroke) => u({stroke})} />
        </>
      )}
      {o.type === 'image' && (
        <>
          <h4>Picture-in-picture frame</h4>
          <Num label="Corner radius" value={o.radius ?? 16} min={0} max={200} step={1} onChange={(radius) => u({radius})} />
          <Num label="Border" value={o.border ?? 0} min={0} max={20} step={1} onChange={(border) => u({border})} />
          <label className="txt">
            <span>Border colour</span>
            <input type="color" value={o.borderColor ?? '#ffffff'} onChange={(e) => u({borderColor: e.target.value})} />
          </label>
          <label className="check">
            <input type="checkbox" checked={o.shadow !== false} onChange={(e) => u({shadow: e.target.checked})} /> Shadow
          </label>
        </>
      )}
      {o.type !== 'broll' && o.type !== 'image' && o.type !== 'lottie' && o.type !== 'shape' && <Num label="Size" value={o.size ?? 72} min={8} max={260} step={1} onChange={(size) => u({size})} />}
      {(textual || o.type === 'shape' || o.type === 'progress') && (
        <label className="txt">
          <span>Colour</span>
          <input type="color" value={o.color ?? '#ffffff'} onChange={(e) => u({color: e.target.value})} />
        </label>
      )}
      {textual && o.type !== 'counter' && <FontSelect value={o.font ?? project.brand.font} onChange={(font) => u({font})} />}
      {o.type === 'broll' && <Num label="Source in" value={o.in ?? 0} min={0} max={project.assets.find((a) => a.id === o.assetId)?.duration ?? 60} step={0.04} onChange={(v) => u({in: v})} />}
      {['title', 'lowerThird', 'text', 'image', 'broll'].includes(o.type) && (
        <Pick value={o.animation ?? 'fade'} options={['none', 'fade', 'pop', 'slide', 'typewriter', 'words'] as const} onChange={(animation) => u({animation})} />
      )}
      <button className="danger" onClick={() => op({type: 'delete_overlay', id}).then(() => set({selection: null}))}>
        Delete
      </button>
    </div>
  );
}

function AudioInspect({project, id}: {project: Project; id: string}) {
  const c = project.audio.find((x) => x.id === id);
  if (!c) return <p className="muted">Audio gone.</p>;
  const u = (patch: object) => op({type: 'update_audio', id, patch});
  return (
    <div className="stack">
      <h4>
        {c.lane === 'sfx' ? 'Sound effect' : 'Music'} · {project.assets.find((a) => a.id === c.assetId)?.name}
      </h4>
      <Num label="Start" value={c.start} min={0} max={c.start + 60} step={0.04} onChange={(v) => u({start: v})} />
      <Num label="Volume" value={c.volume} min={0} max={2} onChange={(v) => u({volume: v})} />
      <Num label="Fade in" value={c.fadeIn} min={0} max={5} onChange={(v) => u({fadeIn: v})} />
      <Num label="Fade out" value={c.fadeOut} min={0} max={5} onChange={(v) => u({fadeOut: v})} />
      <label className="check">
        <input type="checkbox" checked={c.duck} onChange={(e) => u({duck: e.target.checked})} /> Duck under speech
      </label>
      <Pick value={c.lane ?? 'music'} options={['music', 'sfx'] as const} onChange={(lane) => u({lane})} />
      <button className="danger" onClick={() => op({type: 'delete_audio', id}).then(() => set({selection: null}))}>
        Delete
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ colour
function ColorPanel() {
  const project = useStore((s) => s.project)!;
  const sel = useStore((s) => s.selection);
  const time = useStore((s) => s.time);
  const playing = useStore((s) => s.playing);
  const segId = sel?.kind === 'segment' ? sel.id : undefined;
  const seg = segId ? project.segments.find((s) => s.id === segId) : undefined;
  const g: ColorGrade = seg ? mergeGrade(project.color, seg.color) : project.color;
  const u = (patch: Partial<ColorGrade>) => op({type: 'set_color', patch, segmentId: segId});
  const [scope, setScope] = useState<'waveform' | 'vectorscope' | 'histogram'>('waveform');
  const [live, setLive] = useState(true);
  const [scopeUrl, setScopeUrl] = useState('');
  const [lutPath, setLutPath] = useState('');
  // live scopes: refresh whenever the playhead rests or the grade changes
  useEffect(() => {
    if (!live || playing) return;
    const h = setTimeout(() => setScopeUrl(`/api/scope?time=${time.toFixed(2)}&kind=${scope}&project=${project.id}&v=${project.updatedAt}`), 500);
    return () => clearTimeout(h);
  }, [live, playing, time, scope, project.id, project.updatedAt]);
  return (
    <div className="stack">
      <p className="muted small">{seg ? 'Grading the selected clip only.' : 'Grading the whole project. Select a clip to grade it separately.'}</p>
      <h4>LUT</h4>
      <LutPicker value={seg ? (seg.lut ?? project.lut) : project.lut} onChange={(lut) => op({type: 'set_lut', lut, segmentId: segId})} />
      <div className="import">
        <input placeholder="/path/to/look.cube" value={lutPath} onChange={(e) => setLutPath(e.target.value)} />
        <button disabled={!lutPath} onClick={() => api('POST', '/api/luts/import', {path: lutPath}).then(() => (setLutPath(''), loadLibrary()))}>
          Import .cube
        </button>
      </div>
      <h4>Wheels</h4>
      <div className="wheels" data-target="color-panel">
        <Wheel label="Lift" value={g.lift} neutral={0} range={0.15} onChange={(lift) => u({lift})} />
        <Wheel label="Gamma" value={g.gamma} neutral={1} range={0.35} onChange={(gamma) => u({gamma})} />
        <Wheel label="Gain" value={g.gain} neutral={1} range={0.35} onChange={(gain) => u({gain})} />
      </div>
      <Num label="Exposure" value={g.exposure} min={-2} max={2} onChange={(v) => u({exposure: v})} />
      <Num label="Contrast" value={g.contrast} min={0.5} max={1.8} onChange={(v) => u({contrast: v})} />
      <Num label="Saturation" value={g.saturation} min={0} max={2} onChange={(v) => u({saturation: v})} />
      <Num label="Temperature" value={g.temperature} min={-1} max={1} onChange={(v) => u({temperature: v})} />
      <Num label="Tint" value={g.tint} min={-1} max={1} onChange={(v) => u({tint: v})} />
      <Num label="Vignette" value={g.vignette} min={0} max={1} onChange={(v) => u({vignette: v})} />
      <div className="row">
        <button onClick={() => op({type: 'reset_color', segmentId: segId})}>Reset</button>
        <button onClick={() => op({type: 'apply_preset', name: 'cinematic'})}>Cinematic look</button>
      </div>
      <h4>Scopes</h4>
      <div className="row">
        <Pick value={scope} options={['waveform', 'vectorscope', 'histogram'] as const} onChange={setScope} />
        <label className="check">
          <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> live
        </label>
      </div>
      {scopeUrl ? <img className="scope" src={scopeUrl} /> : <p className="muted small">Pause to see scopes.</p>}
    </div>
  );
}

/** Colour wheel: drag the dot to push shadows/mids/highlights toward a hue. Double-click resets. */
function Wheel({label, value, neutral, range, onChange}: {label: string; value: RGB; neutral: number; range: number; onChange: (v: RGB) => void}) {
  const ref = useRef<HTMLDivElement>(null);
  const o = {r: value.r - neutral, g: value.g - neutral, b: value.b - neutral};
  const master = (o.r + o.g + o.b) / 3;
  const x = (o.r - (o.g + o.b) / 2) / 1.5 / range;
  const y = (o.g - o.b) / Math.sqrt(3) / range;
  const [drag, setDrag] = useState<{x: number; y: number} | null>(null);
  const pos = drag ?? {x, y};
  const toRGB = (px: number, py: number): RGB => {
    const m = Math.min(1, Math.hypot(px, py));
    const th = Math.atan2(py, px);
    const k = m * range;
    const f = (v: number) => +(neutral + master + v).toFixed(4);
    return {r: f(k * Math.cos(th)), g: f(k * Math.cos(th - (2 * Math.PI) / 3)), b: f(k * Math.cos(th + (2 * Math.PI) / 3))};
  };
  const at = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    let px = ((e.clientX - r.left) / r.width) * 2 - 1;
    let py = -(((e.clientY - r.top) / r.height) * 2 - 1);
    const m = Math.hypot(px, py);
    if (m > 1) {
      px /= m;
      py /= m;
    }
    return {x: px, y: py};
  };
  return (
    <div className="wheel-wrap">
      <div
        ref={ref}
        className="wheel"
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          setDrag(at(e));
        }}
        onPointerMove={(e) => drag && setDrag(at(e))}
        onPointerUp={() => {
          if (drag) onChange(toRGB(drag.x, drag.y));
          setDrag(null);
        }}
        onDoubleClick={() => onChange({r: neutral + master, g: neutral + master, b: neutral + master})}
      >
        <div className="dot" style={{left: `${50 + pos.x * 50}%`, top: `${50 - pos.y * 50}%`}} />
      </div>
      <div className="wheel-label">{label}</div>
      <input
        type="range"
        min={-range}
        max={range}
        step={0.005}
        value={master}
        title="Master (luminance)"
        onChange={(e) => {
          const d = Number(e.target.value) - master;
          onChange({r: +(value.r + d).toFixed(4), g: +(value.g + d).toFixed(4), b: +(value.b + d).toFixed(4)});
        }}
      />
    </div>
  );
}

// ------------------------------------------------------------------ captions
const CAPTION_PRESETS: {id: string; label: string; demo: React.CSSProperties}[] = [
  {id: 'classic', label: 'Classic', demo: {background: 'rgba(0,0,0,.6)', color: '#fff'}},
  {id: 'karaoke', label: 'Karaoke', demo: {color: '#ffd400'}},
  {id: 'lime', label: 'Lime Gradient', demo: {backgroundImage: 'linear-gradient(#fff,#d8ff3a)', WebkitBackgroundClip: 'text', color: 'transparent', fontWeight: 900}},
  {id: 'stagger', label: 'Stagger Stack', demo: {color: '#fff', fontWeight: 900}},
  {id: 'kinetic', label: 'One word', demo: {color: '#fff', fontWeight: 900, fontSize: 18}},
  {id: 'box', label: 'Word box', demo: {background: '#ffd400', color: '#000', borderRadius: 4}},
  {id: 'outline', label: 'Bold outline', demo: {color: '#fff', WebkitTextStroke: '1px #000', fontWeight: 900}},
  {id: 'neon', label: 'Neon', demo: {color: '#fff', textShadow: '0 0 6px #22d3ee, 0 0 12px #22d3ee'}},
  {id: 'minimal', label: 'Minimal', demo: {color: '#ddd', fontWeight: 400}},
  {id: 'lectureBar', label: 'Lecture bar', demo: {background: 'rgba(8,10,14,.8)', color: '#fff', borderBottom: '2px solid #ffd400', fontWeight: 600}},
  {id: 'underline', label: 'Underline sweep', demo: {color: '#fff', borderBottom: '3px solid #22d3ee', fontWeight: 700}},
  {id: 'gradient', label: 'Pink gradient', demo: {backgroundImage: 'linear-gradient(135deg,#ffd400,#ff4fd8)', WebkitBackgroundClip: 'text', color: 'transparent', fontWeight: 900}},
  {id: 'shadow3d', label: '3D shadow', demo: {color: '#fff', fontWeight: 900, textShadow: '1px 1px 0 #ffd400, 2px 2px 0 #ffd400, 3px 3px 0 #ffd400'}},
  {id: 'reveal', label: 'Word reveal', demo: {color: '#fff', opacity: 0.85, fontWeight: 800}},
  {id: 'bounce', label: 'Bounce', demo: {color: '#ffd400', fontWeight: 900, display: 'inline-block', transform: 'translateY(-2px) scale(1.08)'}},
  {id: 'duo', label: 'Duo colour', demo: {color: '#ff9f43', fontWeight: 900, WebkitTextStroke: '1px #000'}},
  {id: 'glass', label: 'Glass card', demo: {background: 'rgba(255,255,255,.18)', border: '1px solid rgba(255,255,255,.4)', borderRadius: 6, color: '#fff'}},
  {id: 'tag', label: 'Sticker tags', demo: {background: '#c6f432', color: '#000', borderRadius: 5, fontWeight: 900, display: 'inline-block', transform: 'rotate(-3deg)'}},
  {id: 'focus', label: 'Focus word', demo: {color: '#fff', fontWeight: 900, textShadow: '0 0 1px #fff'}},
];

function CaptionsPanel() {
  const project = useStore((s) => s.project)!;
  const time = useStore((s) => s.time);
  const st = project.captionStyle;
  const u = (patch: object) => op({type: 'set_caption_style', patch});
  const caps = placedCaptions(project);
  const [srt, setSrt] = useState('');
  return (
    <div className="stack">
      <label className="check">
        <input type="checkbox" checked={st.enabled} onChange={(e) => u({enabled: e.target.checked})} /> Show captions
      </label>
      <h4>Style</h4>
      <div className="cap-presets" data-target="caption-style">
        {CAPTION_PRESETS.map((p) => (
          <button key={p.id} className={(st.preset ?? 'classic') === p.id ? 'on' : ''} onClick={() => u({preset: p.id})}>
            <span style={{padding: '0 4px', ...p.demo}}>Learn today</span>
            <small>{p.label}</small>
          </button>
        ))}
      </div>
      <FontSelect value={st.font} onChange={(font) => u({font})} />
      <Num label="Size" value={st.size} min={20} max={160} step={1} onChange={(v) => u({size: v})} />
      <Num label="Weight" value={st.weight ?? 800} min={400} max={900} step={100} onChange={(v) => u({weight: v})} />
      <Num label="Position Y" value={st.y} min={0.1} max={0.95} onChange={(v) => u({y: v})} />
      <Num label="Max width" value={st.maxWidth} min={0.3} max={1} onChange={(v) => u({maxWidth: v})} />
      <Num label="Outline" value={st.stroke} min={0} max={14} step={1} onChange={(v) => u({stroke: v})} />
      <div className="row">
        <label className="txt">
          <span>Text</span>
          <input type="color" value={st.color} onChange={(e) => u({color: e.target.value})} />
        </label>
        <label className="txt">
          <span>Active word</span>
          <input type="color" value={st.highlight} onChange={(e) => u({highlight: e.target.value})} />
        </label>
        <label className="check">
          <input type="checkbox" checked={!!st.background} onChange={(e) => u({background: e.target.checked ? 'rgba(0,0,0,0.55)' : ''})} /> Box
        </label>
        <label className="check">
          <input type="checkbox" checked={st.uppercase} onChange={(e) => u({uppercase: e.target.checked})} /> ABC
        </label>
      </div>
      <Pick value={st.animation} options={['none', 'fade', 'pop'] as const} onChange={(animation) => u({animation})} />
      <h4>Lines ({caps.length})</h4>
      <div className="caplist">
        {caps.map((c, i) => (
          <div
            key={c.id + i}
            className={`capline ${time >= c.start && time < c.end ? 'now' : ''}`}
            onClick={() => {
              seek(c.start);
              set({selection: {kind: 'caption', id: c.id}});
            }}
          >
            <span className="muted">{fmt(c.start)}</span> {c.text}
          </div>
        ))}
      </div>
      <h4>Import / export SRT</h4>
      <textarea rows={3} placeholder="Paste SRT here…" value={srt} onChange={(e) => setSrt(e.target.value)} />
      <div className="row">
        <button disabled={!srt} onClick={() => api('POST', '/api/captions/srt', {srt, project: project.id, agent: 'you'}).then(() => setSrt(''))}>
          Import SRT
        </button>
        <a className="btn" href={`/api/captions/srt?project=${project.id}`} download={`${project.name}.srt`}>
          Download SRT
        </a>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ brand / format / presets
function BrandPanel() {
  const project = useStore((s) => s.project)!;
  const lib = useStore((s) => s.library);
  const b = project.brand;
  // (data-target="brand" is on the root below)
  const u = (patch: object) => op({type: 'set_brand', patch});
  const [presetName, setPresetName] = useState('');
  const formats = [
    ['16:9', 1920, 1080],
    ['9:16', 1080, 1920],
    ['1:1', 1080, 1080],
    ['4:5', 1080, 1350],
    ['4K', 3840, 2160],
  ] as const;
  return (
    <div className="stack" data-target="brand">
      <h4>Format</h4>
      <div className="row">
        {formats.map(([l, w, h]) => (
          <button key={l} className={project.width === w && project.height === h ? 'on' : ''} onClick={() => op({type: 'set_meta', width: w, height: h})}>
            {l}
          </button>
        ))}
      </div>
      <Txt label="Project name" value={project.name} onChange={(name) => op({type: 'set_meta', name})} />
      <h4>Brand</h4>
      <div className="row">
        <label className="txt">
          <span>Primary</span>
          <input type="color" value={b.primary} onChange={(e) => u({primary: e.target.value})} />
        </label>
        <label className="txt">
          <span>Accent</span>
          <input type="color" value={b.secondary} onChange={(e) => u({secondary: e.target.value})} />
        </label>
        <label className="txt">
          <span>Text</span>
          <input type="color" value={b.text} onChange={(e) => u({text: e.target.value})} />
        </label>
      </div>
      <FontSelect value={b.font} onChange={(font) => u({font})} />
      <label className="txt">
        <span>Logo</span>
        <select value={b.logoAssetId ?? ''} onChange={(e) => u({logoAssetId: e.target.value || undefined, logoCorner: b.logoCorner === 'none' ? 'tr' : b.logoCorner})}>
          <option value="">— none —</option>
          {project.assets
            .filter((a) => a.kind === 'image')
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
        </select>
      </label>
      <Pick value={b.logoCorner} options={['none', 'tl', 'tr', 'bl', 'br'] as const} onChange={(logoCorner) => u({logoCorner})} />
      <h4>My presets & series templates</h4>
      <p className="muted small">Save this project's format, captions, grade/LUT, brand and intro/outro graphics. Apply it to every lecture of a book so the whole series looks the same.</p>
      <div className="import">
        <input placeholder="e.g. Weekly tutorial series" value={presetName} onChange={(e) => setPresetName(e.target.value)} />
        <button disabled={!presetName} onClick={() => api('POST', '/api/user-presets', {project: project.id, name: presetName, agent: 'you'}).then(() => (setPresetName(''), loadLibrary()))}>
          Save
        </button>
      </div>
      {lib?.presets
        .filter((p) => p.user)
        .map((p) => (
          <div key={p.name} className="row">
            <span className="grow">{p.label}</span>
            <button onClick={() => api('POST', '/api/user-presets/apply', {project: project.id, name: p.name, agent: 'you'})}>Apply</button>
            <button className="danger" onClick={() => api('DELETE', `/api/user-presets/${encodeURIComponent(p.name)}`).then(loadLibrary)}>
              ✕
            </button>
          </div>
        ))}
    </div>
  );
}

/** Speed-ramp curve: drag points up/down (speed) and sideways (time). Double-click adds a point, right-click removes. */
function RampEditor({seg}: {seg: PlacedSegment}) {
  const W = 290;
  const H = 120;
  const MAX = 8;
  const ref = useRef<SVGSVGElement>(null);
  const [pts, setPts] = useState(seg.ramp!);
  const [drag, setDrag] = useState<number | null>(null);
  useEffect(() => setPts(seg.ramp!), [seg.ramp]);
  const span = seg.out - seg.in;
  // log scale for speed: 0.1× … 8×
  const yOf = (v: number) => H - ((Math.log(v) - Math.log(0.1)) / (Math.log(MAX) - Math.log(0.1))) * H;
  const vOf = (y: number) => Math.exp(Math.log(0.1) + ((H - y) / H) * (Math.log(MAX) - Math.log(0.1)));
  const xOf = (src: number) => ((src - seg.in) / span) * W;
  const curve = Array.from({length: 80}, (_, i) => {
    const src = seg.in + (span * i) / 79;
    return `${i ? 'L' : 'M'}${xOf(src).toFixed(1)} ${yOf(speedAt({...seg, ramp: pts}, src)).toFixed(1)}`;
  }).join('');
  const commit = (p: typeof pts) => op({type: 'set_ramp', segmentId: seg.id, points: p});
  const at = (e: React.PointerEvent | React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return {src: seg.in + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * span, speed: +Math.min(MAX, Math.max(0.1, vOf(((e.clientY - r.top) / r.height) * H))).toFixed(2)};
  };
  return (
    <div className="ramp">
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        onPointerMove={(e) => {
          if (drag === null) return;
          const p = at(e);
          setPts(pts.map((x, i) => (i === drag ? p : x)).sort((a, b) => a.src - b.src));
        }}
        onPointerUp={() => {
          if (drag !== null) commit(pts);
          setDrag(null);
        }}
        onDoubleClick={(e) => commit([...pts, at(e)].sort((a, b) => a.src - b.src))}
      >
        {[0.25, 0.5, 1, 2, 4].map((v) => (
          <g key={v}>
            <line x1={0} x2={W} y1={yOf(v)} y2={yOf(v)} stroke={v === 1 ? '#3a4152' : '#20242e'} />
            <text x={2} y={yOf(v) - 2} fontSize="8" fill="#6b7280">{v}×</text>
          </g>
        ))}
        <path d={curve} fill="none" stroke="var(--accent)" strokeWidth="2" />
        {pts.map((p, i) => (
          <circle
            key={i}
            cx={xOf(p.src)}
            cy={yOf(p.speed)}
            r={6}
            fill="#0b0d12"
            stroke="var(--accent)"
            strokeWidth="2"
            style={{cursor: 'grab'}}
            onPointerDown={(e) => {
              (e.target as Element).setPointerCapture(e.pointerId);
              setDrag(i);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (pts.length > 1) commit(pts.filter((_, k) => k !== i));
            }}
          >
            <title>{`${p.speed}× at ${fmt(p.src)}`}</title>
          </circle>
        ))}
      </svg>
      <div className="row">
        <span className="muted small grow">clip length {(seg.end - seg.start).toFixed(1)}s · source {span.toFixed(1)}s</span>
        <button onClick={() => op({type: 'set_ramp', segmentId: seg.id})}>Remove ramp</button>
      </div>
    </div>
  );
}
