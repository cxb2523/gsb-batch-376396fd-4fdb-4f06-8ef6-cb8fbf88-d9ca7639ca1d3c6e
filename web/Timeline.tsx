import React, {useEffect, useMemo, useRef, useState} from 'react';
import type {Locus, Project} from '../shared/types';
import {agentColor, fmt, layoutSegments, placedCaptions, placedZooms, projectDuration} from '../shared/timeline';
import {get, op, openTab, lottieMissing, set, toast, useStore, type Selection} from './store';
import {seek} from './player';
import {CursorIcon} from './App';
import {TIMELINE_LANES} from './AgentLayer';
import {Film, Image as ImageIcon, Heading, PanelBottom, Type, Zap, Shapes, GaugeCircle, Hash, BellRing, Sparkles, BarChart3, MessageCircle, ZoomIn, Music, AudioLines, SlidersHorizontal, Clapperboard, Heart, Users, TrendingUp} from 'lucide-react';

// track layout (pro UI phase 2, 2026-11-14): text on top, graphics, b-roll, a-roll, zoom, grade, voice, music, sfx
const BASE_LANES: {key: Locus['lane']; label: string; h: number}[] = [
  {key: 'caption', label: 'CAPTIONS', h: 30},
  {key: 'overlay', label: 'GFX', h: 30},
  {key: 'broll', label: 'B-ROLL', h: 30},
  {key: 'main', label: 'VIDEO', h: 50},
  {key: 'zoom', label: 'ZOOM', h: 24},
  {key: 'grade', label: 'GRADE', h: 24},
  {key: 'voice', label: 'VOICE', h: 34},
  {key: 'audio', label: 'MUSIC', h: 34},
  {key: 'sfx', label: 'SFX', h: 28},
];
const RULER = 24;
const OV_ROW = 24;
// colour-coded track headers
const TRACK: Record<string, {code: string; name: string; sub: string; color: string}> = {
  caption: {code: 'T1', name: 'TEXT', sub: 'captions', color: 'var(--c-text)'},
  overlay: {code: 'G1', name: 'GFX', sub: 'graphics · stickers', color: 'var(--c-gfx)'},
  broll: {code: 'V2', name: 'B-ROLL', sub: 'inserts', color: 'var(--c-broll)'},
  main: {code: 'V1', name: 'A-ROLL', sub: 'main video', color: 'var(--c-video)'},
  zoom: {code: 'Z1', name: 'ZOOM', sub: 'camera', color: 'var(--c-zoom)'},
  grade: {code: 'FX', name: 'GRADE', sub: 'adjustment', color: 'var(--c-grade)'},
  voice: {code: 'A1', name: 'VOICE', sub: 'dialog', color: 'var(--c-voice)'},
  audio: {code: 'A2', name: 'MUSIC', sub: 'bed', color: 'var(--c-music)'},
  sfx: {code: 'A3', name: 'SFX', sub: 'effects', color: 'var(--c-sfx)'},
};
const isBroll = (o: {type: string}) => o.type === 'broll' || o.type === 'image';
const OV_ICON: Record<string, React.ReactNode> = {
  broll: <Film size={11} />, image: <ImageIcon size={11} />, title: <Heading size={11} />, lowerThird: <PanelBottom size={11} />, text: <Type size={11} />,
  kinetic: <Zap size={11} />, shape: <Shapes size={11} />, progress: <GaugeCircle size={11} />, counter: <Hash size={11} />, subscribe: <BellRing size={11} />,
  lottie: <Sparkles size={11} />, stat: <BarChart3 size={11} />, comment: <MessageCircle size={11} />,
  post: <Heart size={11} />, icons: <Shapes size={11} />, network: <Users size={11} />, growth: <TrendingUp size={11} />,
};
let LANES = BASE_LANES;
// graphics and b-roll lanes grow with the number of stacked (overlapping) items
const setOverlayRows = (rows: number, brows: number) => {
  LANES = BASE_LANES.map((l) => (l.key === 'overlay' ? {...l, h: Math.max(30, rows * OV_ROW + 8)} : l.key === 'broll' ? {...l, h: Math.max(30, brows * OV_ROW + 8)} : l));
};
const laneTop = (k: Locus['lane']) => {
  let y = RULER;
  for (const l of LANES) {
    if (l.key === k) return y;
    y += l.h;
  }
  return RULER; // preview / color cursors sit on the ruler
};
const totalH = () => RULER + LANES.reduce((a, l) => a + l.h, 0);

/** Greedy row packing so overlapping graphics don't hide each other. */
function overlayRows(overlays: {id: string; start: number; end: number}[]) {
  const rowEnd: number[] = [];
  const row = new Map<string, number>();
  for (const o of [...overlays].sort((a, b) => a.start - b.start)) {
    let r = rowEnd.findIndex((e) => e <= o.start + 1e-6);
    if (r < 0) {
      r = rowEnd.length;
      rowEnd.push(0);
    }
    rowEnd[r] = o.end;
    row.set(o.id, r);
  }
  return {row, count: Math.max(1, rowEnd.length)};
}

type Drag = {kind: 'segment' | 'overlay' | 'audio' | 'zoom' | 'caption'; id: string; edge: 'l' | 'r' | 'move'; x0: number; dt: number};

const laneAt = (y: number): Locus['lane'] | null => {
  for (const l of LANES) if (y >= laneTop(l.key) && y < laneTop(l.key) + l.h) return l.key;
  return null;
};

export function Timeline() {
  const project = useStore((s) => s.project)!;
  const time = useStore((s) => s.time);
  const pps = useStore((s) => s.pps);
  const selection = useStore((s) => s.selection);
  const cursors = useStore((s) => s.cursors);
  const inMark = useStore((s) => s.inMark);
  const outMark = useStore((s) => s.outMark);
  const snap = useStore((s) => s.snap);
  const scroller = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [dropAt, setDropAt] = useState<{time: number; lane: Locus['lane'] | null} | null>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000); // fade idle cursors
    return () => clearInterval(t);
  }, []);

  const segs = useMemo(() => layoutSegments(project), [project]);
  const ovRows = useMemo(() => overlayRows(project.overlays.filter((o) => !isBroll(o))), [project.overlays]);
  const brRows = useMemo(() => overlayRows(project.overlays.filter(isBroll)), [project.overlays]);
  setOverlayRows(ovRows.count, brRows.count);
  const library = useStore((s) => s.library);
  const TOTAL_H = totalH();
  const zooms = useMemo(() => placedZooms(project), [project]);
  const caps = useMemo(() => placedCaptions(project), [project]);
  const dur = projectDuration(project);
  const width = Math.max(dur * pps + 400, 1200);
  const assets = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project.assets]);

  // keep playhead visible while playing
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const x = time * pps;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = Math.max(0, x - 100);
  }, [time, pps]);

  const toTime = (clientX: number) => {
    const el = scroller.current!;
    const r = el.getBoundingClientRect();
    return Math.max(0, (clientX - r.left + el.scrollLeft) / pps);
  };

  const startDrag = (e: React.PointerEvent, d: Omit<Drag, 'x0' | 'dt'>) => {
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    set({selection: {kind: d.kind, id: d.id}});
    setDrag({...d, x0: e.clientX, dt: 0});
  };
  // snap points: playhead, clip boundaries, overlay/audio edges, markers, in/out
  const snapPoints = useMemo(() => {
    const pts = [time, 0];
    for (const s of segs) pts.push(s.start, s.end);
    for (const o of project.overlays) pts.push(o.start, o.end);
    for (const a of project.audio) pts.push(a.start, a.start + (a.out - a.in) / 1);
    for (const m of project.markers) pts.push(m.time);
    if (inMark !== null) pts.push(inMark);
    if (outMark !== null) pts.push(outMark);
    return pts;
  }, [segs, project.overlays, project.audio, project.markers, time, inMark, outMark]);
  const edgeTime = (d: Drag): number | null => {
    const p = get().project!;
    const find = () => {
      if (d.kind === 'overlay') {
        const o = p.overlays.find((x) => x.id === d.id);
        return o ? (d.edge === 'r' ? o.end : o.start) : null;
      }
      if (d.kind === 'audio') {
        const a = p.audio.find((x) => x.id === d.id);
        return a ? (d.edge === 'r' ? a.start + (a.out - a.in) : a.start) : null;
      }
      if (d.kind === 'segment' && d.edge === 'r') return segs.find((x) => x.id === d.id)?.end ?? null;
      return null;
    };
    return find();
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag) return;
    let dt = (e.clientX - drag.x0) / pps;
    const base = edgeTime(drag);
    if (get().snap && base !== null && !e.altKey) {
      const target = base + dt;
      let best: number | null = null;
      for (const pt of snapPoints) if (Math.abs(pt - target) * pps < 8 && (best === null || Math.abs(pt - target) < Math.abs(best - target))) best = pt;
      if (best !== null) dt = best - base;
    }
    setDrag({...drag, dt});
  };
  const onUp = () => {
    if (!drag) return;
    const {kind, id, edge, dt} = drag;
    setDrag(null);
    if (Math.abs(dt) < 1 / project.fps) return;
    const p = get().project!;
    if (kind === 'segment' && edge === 'move') {
      // reorder: drop position decides the new index
      const placed = layoutSegments(p);
      const me = placed.find((x) => x.id === id)!;
      const centre = (me.start + me.end) / 2 + dt;
      const index = placed.filter((x) => x.id !== id && (x.start + x.end) / 2 < centre).length;
      if (index !== me.index) op({type: 'move_segment', id, index});
    } else if (kind === 'segment') {
      const s = p.segments.find((x) => x.id === id)!;
      op({type: 'update_segment', id, patch: edge === 'l' ? {in: Math.max(0, s.in + dt)} : {out: s.out + dt}});
    } else if (kind === 'zoom') {
      const z = p.zooms.find((x) => x.id === id)!;
      const patch = edge === 'move' ? {srcStart: Math.max(0, z.srcStart + dt), srcEnd: z.srcEnd + dt} : edge === 'l' ? {srcStart: Math.min(z.srcEnd - 0.5, z.srcStart + dt)} : {srcEnd: Math.max(z.srcStart + 0.5, z.srcEnd + dt)};
      op({type: 'update_zoom', id, patch});
    } else if (kind === 'caption') {
      const c = p.captions.find((x) => x.id === id)!;
      const patch = edge === 'move' ? {srcStart: Math.max(0, c.srcStart + dt), srcEnd: c.srcEnd + dt} : edge === 'l' ? {srcStart: Math.min(c.srcEnd - 0.2, c.srcStart + dt)} : {srcEnd: Math.max(c.srcStart + 0.2, c.srcEnd + dt)};
      op({type: 'update_caption', id, ...patch});
    } else if (kind === 'overlay') {
      const o = p.overlays.find((x) => x.id === id)!;
      const patch = edge === 'move' ? {start: Math.max(0, o.start + dt), end: Math.max(0.1, o.end + dt)} : edge === 'l' ? {start: Math.min(o.end - 0.1, Math.max(0, o.start + dt))} : {end: Math.max(o.start + 0.1, o.end + dt)};
      op({type: 'update_overlay', id, patch});
    } else {
      const a = p.audio.find((x) => x.id === id)!;
      const patch = edge === 'move' ? {start: Math.max(0, a.start + dt)} : edge === 'l' ? {in: Math.max(0, a.in + dt), start: Math.max(0, a.start + dt)} : {out: a.out + dt};
      op({type: 'update_audio', id, patch});
    }
  };
  const dragged = (kind: Drag['kind'], id: string, start: number, end: number) => {
    if (!drag || drag.kind !== kind || drag.id !== id) return {start, end};
    if (drag.edge === 'move') return {start: start + drag.dt, end: end + drag.dt};
    if (drag.edge === 'l') return {start: start + drag.dt, end};
    return {start, end: end + drag.dt};
  };
  const isSel = (kind: NonNullable<Selection>['kind'], id: string) => selection?.kind === kind && selection.id === id;
  const select = (kind: NonNullable<Selection>['kind'], id: string, t: number) => (e: React.MouseEvent) => {
    e.stopPropagation();
    set({selection: {kind, id}});
    seek(t);
  };

  const live = Object.values(cursors).filter((c) => TIMELINE_LANES.has(c.at.lane) && Date.now() - c.ts < 12000);
  const pulses = useStore((s) => s.pulses).filter((p) => TIMELINE_LANES.has(p.at.lane) && Date.now() - p.ts < 1200);
  const step = pps >= 80 ? 1 : pps >= 30 ? 2 : pps >= 12 ? 5 : pps >= 5 ? 15 : 60;

  return (
    <div className="timeline">
      <div className="tl-tools">
        <span className="muted">Timeline</span>
        <span className="muted">S split · I/O mark · X cut range · M marker · Del delete · Space play</span>
        <span className="grow" />
        <label className="muted check" title="Snap edges to playhead, clips and markers (hold Alt to disable while dragging)">
          <input type="checkbox" checked={snap} onChange={(e) => set({snap: e.target.checked})} /> snap
        </label>
        <label className="muted">
          zoom <input type="range" min={2} max={200} value={pps} onChange={(e) => set({pps: Number(e.target.value)})} />
        </label>
      </div>
      <div className="tl-body">
        <div className="tl-labels">
          <div style={{height: RULER}} />
          {LANES.map((l) => (
            <div key={l.key} className="tl-label" style={{height: l.h}} title={l.label}>
              <span className="strip" style={{background: TRACK[l.key].color}} />
              <span className="code" style={{color: TRACK[l.key].color}}>{TRACK[l.key].code}</span>
              <span className="nm">
                <b>{TRACK[l.key].name}</b>
                {l.h >= 28 ? <i>{TRACK[l.key].sub}</i> : null}
              </span>
            </div>
          ))}
        </div>
        <div className="tl-scroll" ref={scroller} onPointerMove={onMove} onPointerUp={onUp}>
          <div className="tl-canvas" style={{width, height: TOTAL_H}}
            onDragOver={(e) => {
              if (['application/x-studio-asset', 'application/x-studio-effect', 'application/x-studio-transition'].some((t) => e.dataTransfer.types.includes(t))) {
                e.preventDefault();
                setDropAt({time: toTime(e.clientX), lane: laneAt(e.clientY - e.currentTarget.getBoundingClientRect().top)});
              }
            }}
            onDragLeave={() => setDropAt(null)}
            onDrop={(e) => {
              const assetId = e.dataTransfer.getData('application/x-studio-asset');
              const effect = e.dataTransfer.getData('application/x-studio-effect');
              const transition = e.dataTransfer.getData('application/x-studio-transition');
              setDropAt(null);
              if (effect || transition) {
                e.preventDefault();
                const seg = segs.find((x) => toTime(e.clientX) >= x.start && toTime(e.clientX) < x.end);
                if (!seg) return;
                if (effect) op({type: 'add_effect', segmentId: seg.id, effect: effect as never, amount: 0.5});
                else op({type: 'update_segment', id: seg.id, patch: {transition: {type: transition as never, duration: 0.5}}});
                return;
              }
              if (!assetId) return;
              e.preventDefault();
              const t = toTime(e.clientX);
              const lane = laneAt(e.clientY - e.currentTarget.getBoundingClientRect().top);
              dropAsset(assetId, t, lane);
            }}
            onPointerDown={(e) => {
            if (e.button !== 0) return;
            set({selection: null});
            seek(toTime(e.clientX));
          }}>
            {/* ruler */}
            <div className="ruler" style={{height: RULER}}>
              {Array.from({length: Math.ceil(width / pps / step)}, (_, i) => (
                <div key={i} className="tick" style={{left: i * step * pps}}>
                  {fmt(i * step).replace(/\.00$/, '')}
                </div>
              ))}
            </div>
            {/* lane backgrounds */}
            {LANES.map((l) => (
              <div key={l.key} className="lane" data-lane={l.key} style={{top: laneTop(l.key), height: l.h}} />
            ))}
            {inMark !== null && outMark !== null && outMark > inMark && <div className="range" style={{left: inMark * pps, width: (outMark - inMark) * pps, height: TOTAL_H}} />}
            {inMark !== null && <div className="mark" style={{left: inMark * pps}}>I</div>}
            {outMark !== null && <div className="mark" style={{left: outMark * pps}}>O</div>}
            {project.markers.map((m) => (
              <div key={m.id} className={`marker ${m.kind === 'chapter' ? 'chapter' : ''}`} style={{left: m.time * pps, borderColor: m.color}} title={m.label}>
                <span style={{background: m.color}}>{m.label}</span>
              </div>
            ))}

            {/* main track */}
            {segs.map((s) => {
              const a = assets.get(s.assetId);
              const d = dragged('segment', s.id, s.start, s.end);
              const left = s.start * pps + (drag?.id === s.id && drag.edge === 'l' ? 0 : 0);
              const w = Math.max(4, (d.end - d.start) * pps);
              return (
                <div
                  key={s.id}
                  className={`clip seg ${isSel('segment', s.id) ? 'sel' : ''}`}
                  style={{left: left + (drag?.id === s.id && drag.edge === 'move' ? drag.dt * pps : 0), width: w, top: laneTop('main') + 3, height: 44, zIndex: drag?.id === s.id ? 4 : undefined, opacity: drag?.id === s.id && drag.edge === 'move' ? 0.8 : 1}}
                  onPointerDown={(e) => startDrag(e, {kind: 'segment', id: s.id, edge: 'move'})}
                  onClick={select('segment', s.id, s.start)}
                  title={`${a?.name} [${fmt(s.in)}–${fmt(s.out)}]`}
                >
                  <Thumbs project={project} assetId={s.assetId} srcIn={s.in} srcOut={s.out} w={w} />
                  <div className="clip-name">
                    {s.transition.type !== 'none' ? '◢ ' : ''}
                    {a?.name}
                    {s.color ? ' · graded' : ''}
                    {s.ramp?.length ? ' · ramp' : s.speed && s.speed !== 1 ? ` · ${s.speed}×` : ''}
                  </div>
                  <div className="handle l" onPointerDown={(e) => startDrag(e, {kind: 'segment', id: s.id, edge: 'l'})} />
                  <div className="handle r" onPointerDown={(e) => startDrag(e, {kind: 'segment', id: s.id, edge: 'r'})} />
                </div>
              );
            })}

            {/* VOICE: the main track's dialog waveform, aligned with the A-roll clips */}
            {segs.map((s) => {
              const a = assets.get(s.assetId);
              const w = Math.max(4, (s.end - s.start) * pps);
              return (
                <div key={'v' + s.id} className={`clip vo ${isSel('segment', s.id) ? 'sel' : ''}`} style={{left: s.start * pps + (drag?.id === s.id && drag.edge === 'move' ? drag.dt * pps : 0), width: w, top: laneTop('voice') + 3, height: 28}} onClick={select('segment', s.id, s.start)} title="Voice (from the A-roll clip): select it to enhance or change volume">
                  {a?.peaks ? <Wave peaks={a.peaks} from={s.in} to={s.out} w={w} h={26} /> : null}
                  <div className="clip-name"><AudioLines size={11} /> {a?.name}</div>
                </div>
              );
            })}

            {/* GRADE: the project look as an adjustment layer + per-clip grades */}
            {(() => {
              const lutId = (project as unknown as {lut?: {id: string; intensity?: number} | null}).lut?.id;
              const lut = lutId ? library?.luts?.find((l: {id: string; name?: string}) => l.id === lutId) : undefined;
              const lutName = lut ? ((lut as {name?: string}).name ?? lutId) : lutId;
              const pct = (project as unknown as {lut?: {intensity?: number}}).lut?.intensity;
              return (
                <div className="clip gr" style={{left: 0, width: Math.max(4, dur * pps), top: laneTop('grade') + 3, height: 18}} onClick={(e) => (e.stopPropagation(), openTab('color'))} title="Project grade: click to open Colour">
                  <div className="clip-name"><SlidersHorizontal size={11} /> {lutName ? `${lutName}${pct !== undefined ? ` · ${Math.round(pct * 100)}%` : ''}` : 'base grade'} · LUT + wheels</div>
                </div>
              );
            })()}
            {segs.filter((s) => (s as unknown as {color?: unknown; lut?: unknown}).color || (s as unknown as {lut?: unknown}).lut).map((s) => (
              <div key={'g' + s.id} className="clip gr seg-grade" style={{left: s.start * pps, width: Math.max(4, (s.end - s.start) * pps), top: laneTop('grade') + 3, height: 18}} onClick={(e) => (select('segment', s.id, s.start)(e), openTab('color'))} title="Clip grade">
                <div className="clip-name"><SlidersHorizontal size={11} /> clip grade</div>
              </div>
            ))}

            {/* overlays */}
            {project.overlays.map((o) => {
              const d = dragged('overlay', o.id, o.start, o.end);
              return (
                <div
                  key={o.id}
                  className={`clip ov ov-${o.type} ${isSel('overlay', o.id) ? 'sel' : ''}`}
                  style={{left: d.start * pps, width: Math.max(4, (d.end - d.start) * pps), top: laneTop(isBroll(o) ? 'broll' : 'overlay') + 4 + ((isBroll(o) ? brRows : ovRows).row.get(o.id) ?? 0) * OV_ROW, height: OV_ROW - 3}}
                  onPointerDown={(e) => startDrag(e, {kind: 'overlay', id: o.id, edge: 'move'})}
                  onClick={select('overlay', o.id, o.start)}
                >
                  <div className="clip-name">
                    {OV_ICON[o.type]} {o.text ?? o.shape ?? project.assets.find((a) => a.id === o.assetId)?.name ?? o.type}
                  </div>
                  <div className="handle l" onPointerDown={(e) => startDrag(e, {kind: 'overlay', id: o.id, edge: 'l'})} />
                  <div className="handle r" onPointerDown={(e) => startDrag(e, {kind: 'overlay', id: o.id, edge: 'r'})} />
                </div>
              );
            })}

            {zooms.map((z, i) => {
              const d = dragged('zoom', z.id, z.start, z.end);
              return (
                <div key={z.id + i} className={`clip zm ${isSel('zoom', z.id) ? 'sel' : ''}`} style={{left: d.start * pps, width: Math.max(4, (d.end - d.start) * pps), top: laneTop('zoom') + 2, height: 20}} onPointerDown={(e) => startDrag(e, {kind: 'zoom', id: z.id, edge: 'move'})} onClick={select('zoom', z.id, z.start)}>
                  <div className="clip-name"><ZoomIn size={11} /> {z.scale.toFixed(1)}×</div>
                  <div className="handle l" onPointerDown={(e) => startDrag(e, {kind: 'zoom', id: z.id, edge: 'l'})} />
                  <div className="handle r" onPointerDown={(e) => startDrag(e, {kind: 'zoom', id: z.id, edge: 'r'})} />
                </div>
              );
            })}

            {caps.map((c, i) => {
              const d = dragged('caption', c.id, c.start, c.end);
              return (
                <div key={c.id + i} className={`clip cap ${isSel('caption', c.id) ? 'sel' : ''}`} style={{left: d.start * pps, width: Math.max(3, (d.end - d.start) * pps), top: laneTop('caption') + 3, height: 26}} onPointerDown={(e) => startDrag(e, {kind: 'caption', id: c.id, edge: 'move'})} onClick={select('caption', c.id, c.start)} title={c.text}>
                  <div className="clip-name">{c.text}</div>
                  <div className="handle l" onPointerDown={(e) => startDrag(e, {kind: 'caption', id: c.id, edge: 'l'})} />
                  <div className="handle r" onPointerDown={(e) => startDrag(e, {kind: 'caption', id: c.id, edge: 'r'})} />
                </div>
              );
            })}

            {dropAt && dropAt.lane && (
              <div className="drop-hint" style={{left: dropAt.time * pps, top: laneTop(dropAt.lane), height: LANES.find((l) => l.key === dropAt.lane)!.h}}>
                <span>{dropAt.lane === 'main' ? 'insert clip' : dropAt.lane === 'overlay' || dropAt.lane === 'broll' ? 'B-roll / image' : dropAt.lane === 'audio' ? 'music' : dropAt.lane === 'sfx' ? 'sound effect' : 'drop on A-ROLL, B-ROLL, MUSIC or SFX'}</span>
              </div>
            )}

            {project.audio.map((c) => {
              const a = assets.get(c.assetId);
              const d = dragged('audio', c.id, c.start, c.start + (c.out - c.in));
              const w = Math.max(4, (d.end - d.start) * pps);
              return (
                <div key={c.id} className={`clip au ${isSel('audio', c.id) ? 'sel' : ''}`} style={{left: d.start * pps, width: w, top: laneTop(c.lane === 'sfx' ? 'sfx' : 'audio') + 3, height: c.lane === 'sfx' ? 22 : 30}} onPointerDown={(e) => startDrag(e, {kind: 'audio', id: c.id, edge: 'move'})} onClick={select('audio', c.id, c.start)}>
                  {a?.peaks && <Wave peaks={a.peaks} from={c.in} to={c.out} w={w} h={c.lane === 'sfx' ? 20 : 26} />}
                  <div className="clip-name">{c.lane === 'sfx' ? <Clapperboard size={11} /> : <Music size={11} />} {a?.name}{c.duck ? ' · duck' : ''}</div>
                  <div className="handle l" onPointerDown={(e) => startDrag(e, {kind: 'audio', id: c.id, edge: 'l'})} />
                  <div className="handle r" onPointerDown={(e) => startDrag(e, {kind: 'audio', id: c.id, edge: 'r'})} />
                </div>
              );
            })}

            <div className="playhead" style={{left: time * pps, height: TOTAL_H}} />

            {pulses.map((p) => (
              <div key={p.id} className="pulse-ring tl" style={{left: p.at.time * pps, top: laneTop(p.at.lane) + (LANES.find((l) => l.key === p.at.lane)?.h ?? 30) / 2, borderColor: agentColor(p.agent)}} />
            ))}
            {/* agent cursors are drawn by Cursors.tsx (smooth, screen-space) */}
          </div>
        </div>
      </div>
    </div>
  );
}

function Thumbs({project, assetId, srcIn, srcOut, w}: {project: Project; assetId: string; srcIn: number; srcOut: number; w: number}) {
  const a = project.assets.find((x) => x.id === assetId);
  if (!a?.thumbs?.length) return null;
  const n = Math.max(1, Math.min(30, Math.floor(w / 64)));
  return (
    <div className="thumbs">
      {Array.from({length: n}, (_, i) => {
        const t = srcIn + ((srcOut - srcIn) * (i + 0.5)) / n;
        const idx = a.duration ? Math.min(a.thumbs!.length - 1, Math.floor((t / a.duration) * a.thumbs!.length)) : 0;
        return <img key={i} src={a.thumbs![idx]} draggable={false} />;
      })}
    </div>
  );
}

function Wave({peaks, from, to, w, h}: {peaks: number[]; from: number; to: number; w: number; h: number}) {
  const per = 10;
  const a = Math.floor(from * per);
  const b = Math.min(peaks.length, Math.ceil(to * per));
  const slice = peaks.slice(a, b);
  if (!slice.length) return null;
  const cols = Math.max(1, Math.min(slice.length, Math.floor(w / 2)));
  const pts: string[] = [];
  for (let i = 0; i < cols; i++) {
    const v = slice[Math.floor((i / cols) * slice.length)];
    const x = (i / cols) * w;
    pts.push(`M${x.toFixed(1)} ${(h / 2 - (v * h) / 2).toFixed(1)}V${(h / 2 + (v * h) / 2).toFixed(1)}`);
  }
  return (
    <svg className="wave" width={w} height={h}>
      <path d={pts.join('')} stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}

/** Media pool → timeline: lane decides what the asset becomes. */
function dropAsset(assetId: string, t: number, lane: Locus['lane'] | null) {
  const p = get().project!;
  const a = p.assets.find((x) => x.id === assetId);
  if (!a) return;
  const len = a.kind === 'image' ? 5 : a.duration;
  if (lane === 'main' && (a.kind === 'video' || a.kind === 'image')) {
    const index = layoutSegments(p).filter((s) => (s.start + s.end) / 2 < t).length;
    op({type: 'insert_segment', assetId, in: 0, out: len, index});
  } else if ((lane === 'overlay' || lane === 'broll') && (a.kind === 'video' || a.kind === 'image')) {
    op({type: 'add_overlay', overlay: {type: a.kind === 'image' ? 'image' : 'broll', assetId, start: t, end: t + Math.min(5, len), in: 0, x: 0.5, y: 0.5, w: 0.4, animation: 'fade', muted: true}});
  } else if ((lane === 'audio' || lane === 'sfx') && (a.kind === 'audio' || a.hasAudio)) {
    const sfx = lane === 'sfx';
    op({type: 'add_audio', clip: {assetId, start: t, in: 0, out: a.duration, volume: sfx ? 0.8 : 0.5, fadeIn: sfx ? 0 : 1, fadeOut: sfx ? 0 : 2, duck: !sfx, lane: sfx ? 'sfx' : 'music'}});
  } else if (a.kind === 'lottie') {
    const missing = lottieMissing();
    if (missing) return toast(missing);
    op({type: 'add_overlay', overlay: {type: 'lottie', assetId, start: t, end: t + Math.max(1, a.duration), x: 0.5, y: 0.5, w: 0.35}});
  }
}
