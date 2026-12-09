import React, {Suspense, useCallback, useEffect, useRef, useState} from 'react';
import {projectDuration, fmt, agentColor, layoutSegments, timelineToSource, placedCaptions} from '../shared/timeline';
import {PRESETS} from '../shared/presets';
import {api, get, loadLibrary, op, openProject, redo, remotionMissing, set, toast, undo, useStore} from './store';
import {seek, setPlayer, step, togglePlay} from './player';
import {NativePreview} from './NativePreview';
import {Timeline} from './Timeline';
import {Inspector} from './Inspector';
import {MediaPool} from './MediaPool';
import {Activity} from './Activity';
import {AgentLayer} from './AgentLayer';
import {Splitters, useLayout} from './Layout';
import {StatusBar} from './StatusBar';
import {MenuBar} from './MenuBar';
import {ScopesDock} from './ScopesDock';
import {AgentCursors} from './Cursors';
import {StoryboardPane, WorkspaceSwitch} from './StoryboardPane';
import {NotesLayer, NotesButton, ChangeFeed, TourBar, useNotesSync} from './ReviewNotes';
// The frame-exact Remotion player exists only in builds made while the optional Remotion renderer was installed
// (vite.config.ts); otherwise the editor uses its built-in preview.
const RemotionPreview = __REMOTION_PREVIEW__ ? React.lazy(() => import('virtual:remotion-preview')) : null;

import {Diamond, Undo2, Redo2, Scissors, Captions, Clapperboard, Download, Radar, SkipBack, StepBack, StepForward, Play, Pause, Loader2, MoreHorizontal, Image as ImageIcon, ListOrdered, FileText, Star, Layers, ShieldCheck, ShieldAlert, X, Columns2} from 'lucide-react';

export function App() {
  const project = useStore((s) => s.project);
  const connected = useStore((s) => s.connected);
  const error = useStore((s) => s.error);
  useKeyboard();
  useNotesSync();
  const layout = useLayout();
  const dock = useStore((s) => s.dock);
  const workspace = useStore((s) => s.workspace);
  if (!project) return <div className="boot">{connected ? 'Loading…' : 'Connecting to Studio server…'}</div>;
  if (workspace === 'storyboard')
    return (
      <div className="app sb-mode">
        <TopBar />
        <StoryboardPane />
        <StatusBar />
        {error && <div className="toast">{error}</div>}
      </div>
    );
  return (
    <div className="app" style={layout.style}>
      <TopBar />
      <div className={`middle ${dock ? 'with-dock' : ''}`}>
        <div className="left">
          <MediaPool />
          <Activity />
        </div>
        <Preview />
        {dock ? <ScopesDock /> : null}
        <Inspector />
      </div>
      <Timeline />
      <StatusBar />
      <Splitters {...layout} />
      <AgentLayer />
      <AgentCursors />
      {error && <div className="toast">{error}</div>}
    </div>
  );
}

function TopBar() {
  const project = useStore((s) => s.project)!;
  const projects = useStore((s) => s.projects);
  const job = useStore((s) => s.job);
  const cursors = useStore((s) => s.cursors);
  const library = useStore((s) => s.library);
  const [busy, setBusy] = useState('');
  const [engine, setEngine] = useState<'auto' | 'ffmpeg' | 'remotion'>('auto');
  const caps = useStore((s) => s.caps);
  const asr = caps?.whisper;
  const follow = useStore((s) => s.follow);
  const live = Object.values(cursors).filter((c) => Date.now() - c.ts < 60000);
  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn();
    } catch {
      /* toast shown by api() */
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="topbar">
      <div className="brand">
        <span className="logo"><Diamond size={16} fill="currentColor" /></span> studio <small>editor</small>
      </div>
      <MenuBar />
      <WorkspaceSwitch />
      <select value={project.id} onChange={(e) => (e.target.value === '__new' ? run('new', async () => {
        const name = prompt('Project name', 'New project');
        if (name) await api('POST', '/api/projects', {name});
      }) : openProject(e.target.value))}>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} · {p.width}×{p.height}
          </option>
        ))}
        <option value="__new">＋ New project…</option>
      </select>
      <select
        value=""
        onChange={(e) => {
          const v = e.target.value;
          if (!v) return;
          if (v.startsWith('user:')) api('POST', '/api/user-presets/apply', {project: project.id, name: v.slice(5), agent: 'you'});
          else op({type: 'apply_preset', name: v});
        }}
        title="Style preset"
      >
        <option value="">Preset…</option>
        {Object.entries(PRESETS).map(([k, p]) => (
          <option key={k} value={k} title={p.description}>
            {p.label}
          </option>
        ))}
        {library?.presets.filter((p) => p.user).map((p) => (
          <option key={p.name} value={`user:${p.name}`}>
            ★ {p.label}
          </option>
        ))}
      </select>
      <div className="group">
        <button className="icon" onClick={() => undo()} title="Undo (Ctrl/⌘+Z)"><Undo2 size={15} /></button>
        <button className="icon" onClick={() => redo()} title="Redo (Shift+Ctrl/⌘+Z)"><Redo2 size={15} /></button>
      </div>
      <div className="sep" />
      <button disabled={!!busy} onClick={() => run('silence', async () => {
        const sil = await api<{start: number; end: number}[]>('POST', '/api/analyze/silences', {agent: 'you', project: project.id});
        const ranges = sil.map((r) => ({start: r.start + 0.15, end: r.end - 0.15})).filter((r) => r.end - r.start > 0.1);
        if (ranges.length) await op({type: 'ripple_delete_many', ranges, reason: 'silence'});
      })}>
        {busy === 'silence' ? <><Loader2 size={14} className="spin" /> Cutting…</> : <><Scissors size={14} /><span className="lbl">Remove silences</span></>}
      </button>
      {asr && !asr.available ? (
        // no transcription backend: the button explains in one line why and how to enable it, and SRT import is offered
        <button className="unavailable" title={`Automatic captions are unavailable: ${asr.reason}. To enable them: ${asr.enable}.`} onClick={() => toast(`Automatic captions are unavailable: ${asr.reason}. Import an SRT file instead, or to enable them: ${asr.enable}.`)}>
          <Captions size={14} /><span className="lbl">Auto captions</span>
        </button>
      ) : (
        <button disabled={!!busy} onClick={() => run('transcribe', () => api('POST', '/api/transcribe', {agent: 'you', project: project.id, language: 'auto'}))}>
          {busy === 'transcribe' ? <><Loader2 size={14} className="spin" /> Transcribing…</> : <><Captions size={14} /><span className="lbl">Auto captions</span></>}
        </button>
      )}
      <SrtImportButton />
      <ClipButton />
      <div className="grow" />
      <div className="agents" title="Agents active in the last minute">
        {live.map((c) => (
          <span key={c.agent} className={`agent-chip ${live.length > 4 ? 'dot' : ''}`} title={c.agent} style={{borderColor: agentColor(c.agent), color: agentColor(c.agent), background: live.length > 4 ? agentColor(c.agent) : undefined}}>
            {live.length > 4 ? c.agent.slice(0, 1) : `● ${c.agent}`}
          </span>
        ))}
        <span className="muted nowrap">{live.length} live</span>
      </div>
      {job && job.status === 'running' ? (
        <div className="progress" title={job.stage}>
          <div style={{width: `${job.progress * 100}%`}} />
          <span>{job.stage} {Math.round(job.progress * 100)}%</span>
        </div>
      ) : job?.status === 'done' && job.url ? (
        <>
          <a className="btn ok" href={job.url} target="_blank" rel="noreferrer"><Download size={14} /> Download</a>
          {!!job.omitted?.length && <span className="warn-chip" title={`Left out of this export: ${job.omitted.join('; ')}`}>{job.omitted.length} left out</span>}
        </>
      ) : job?.status === 'error' ? (
        <span className="err" title={job.error}>Export failed</span>
      ) : null}
      <label className="check nowrap" title="Follow the agents: jump to the panel and moment they are editing">
        <input type="checkbox" checked={follow} onChange={(e) => set({follow: e.target.checked})} /> <Radar size={13} /> follow
      </label>
      <QaButton />
      <ExportMenu />
      <EngineSelect value={engine} onChange={setEngine} />
      <button data-export className="primary" disabled={job?.status === 'running'} onClick={() => api('POST', '/api/export', {project: project.id, agent: 'you', engine}).then((j) => set({job: j}))}>
        <Download size={14} /> Export
      </button>
    </div>
  );
}

/** Import captions from an .srt file: works without any transcription engine. */
function SrtImportButton() {
  const project = useStore((s) => s.project)!;
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button title="Import captions from an .srt file (no speech-to-text needed)" onClick={() => input.current?.click()}>
        <FileText size={14} /><span className="lbl">Import SRT</span>
      </button>
      <input
        ref={input}
        type="file"
        accept=".srt,text/plain"
        style={{display: 'none'}}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          const r = await api<{captions: number}>('POST', '/api/captions/srt', {srt: await f.text(), project: project.id, agent: 'you'});
          toast(`Imported ${r.captions} captions from ${f.name}`, 4000);
        }}
      />
    </>
  );
}

function ClipButton() {
  const inMark = useStore((s) => s.inMark);
  const outMark = useStore((s) => s.outMark);
  const project = useStore((s) => s.project)!;
  const ok = inMark !== null && outMark !== null && outMark > inMark;
  return (
    <button
      data-reel
      disabled={!ok}
      title="Set In (I) and Out (O) on the timeline, then make a 9:16 reel from that range"
      onClick={async () => {
        const name = prompt('Reel name', `${project.name} – reel`);
        if (!name) return;
        const r = await api('POST', '/api/clip', {project: project.id, start: inMark, end: outMark, name, preset: 'reel', agent: 'you'});
        if (confirm(`Created “${r.name}” (${r.duration}s). Open it now?`)) openProject(r.id);
      }}
    >
      <Clapperboard size={14} /><span className="lbl">Make reel</span> {ok ? `(${(outMark! - inMark!).toFixed(1)}s)` : ''}
    </button>
  );
}

function Preview() {
  const project = useStore((s) => s.project)!;
  const playing = useStore((s) => s.playing);
  const time = useStore((s) => s.time);
  const cursors = useStore((s) => s.cursors);
  const view = useStore((s) => s.view);
  const caps = useStore((s) => s.caps);
  const [mode, setMode] = useState<'remotion' | 'native'>(() => (localStorage.getItem('studio.preview') === 'native' ? 'native' : 'remotion'));
  const canRemotion = !!RemotionPreview && !!caps?.remotion.available;
  const useRemotion = canRemotion && mode === 'remotion';
  const register = useCallback((p: Parameters<typeof setPlayer>[0]) => setPlayer(p), []);
  const onTime = useCallback((t: number) => set({time: t}), []);
  const onPlaying = useCallback((playing: boolean) => set({playing}), []);

  const hit = timelineToSource(project, time);
  const asset = hit ? project.assets.find((a) => a.id === hit.segment.assetId) : undefined;

  return (
    <div className="preview">
      <div className="preview-head">
        <button className={view === 'program' ? 'on' : ''} onClick={() => set({view: 'program'})}>PROGRAM</button>
        <button className={view === 'source' ? 'on' : ''} onClick={() => set({view: 'source'})}>SOURCE</button>
        <button className={view === 'dual' ? 'on' : ''} onClick={() => set({view: 'dual'})} title="Source and program side by side"><Columns2 size={12} /> DUAL</button>
        <NotesButton />
        {canRemotion && (
          <button
            title="Preview engine: built-in (fast; graphics drawn like the export, without the glass blur) or Remotion (frame-exact, also draws Lottie)"
            onClick={() => {
              const m = mode === 'remotion' ? 'native' : 'remotion';
              localStorage.setItem('studio.preview', m);
              setMode(m);
            }}
          >
            {useRemotion ? 'REMOTION' : 'BUILT-IN'}
          </button>
        )}
        <span className="muted">
          {project.width}×{project.height} · {project.fps}fps
        </span>
        <span className="grow" />
        <span className="muted">{asset ? `${asset.name} @ ${fmt(hit!.src)}` : ''}</span>
      </div>
      <div className={`monitors ${view}`}>
      {(view === 'source' || view === 'dual') && <SourceMonitor />}
      <div className="stage" style={{display: view === 'source' ? 'none' : undefined}}>
        {useRemotion && RemotionPreview ? (
          <Suspense fallback={<div className="boot">Loading the Remotion preview…</div>}>
            <RemotionPreview project={project} register={register} onTime={onTime} onPlaying={onPlaying} />
          </Suspense>
        ) : (
          <NativePreview project={project} register={register} />
        )}
        <PreviewHandles />
        <MonitorBadge />
        <NotesLayer />
        <ChangeFeed />
        <TourBar />
      </div>
      </div>
      <div className="transport" style={{display: view === 'source' ? 'none' : undefined}}>
        <button onClick={() => seek(0)} title="Go to start"><SkipBack size={15} /></button>
        <button onClick={() => step(-1)} title="Previous frame (←)"><StepBack size={15} /></button>
        <button className="play" onClick={togglePlay} title="Play / pause (Space)">{playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}</button>
        <button onClick={() => step(1)} title="Next frame (→)"><StepForward size={15} /></button>
        <span className="tc">{fmt(time)}</span>
        <span className="muted">/ {fmt(projectDuration(project))}</span>
        <span className="grow" />
        <span className="muted">{layoutSegments(project).length} segments · {project.zooms.length} zooms · {project.captions.length} captions</span>
      </div>
    </div>
  );
}

/** Live badge on the program monitor: how many agents are working and how many edits so far. */
function MonitorBadge() {
  const cursors = useStore((s) => s.cursors);
  const activity = useStore((s) => s.activity);
  const project = useStore((s) => s.project)!;
  const live = Object.values(cursors).filter((c) => Date.now() - c.ts < 60000).length;
  const layers = project.overlays.length + project.captions.length + project.zooms.length + project.segments.length;
  return (
    <div className="monitor-badge">
      <span className={live ? 'dot on' : 'dot'} /> {live} agents · {activity.length} edits · {layers} layers
    </div>
  );
}

export const CursorIcon = () => (
  <svg width="18" height="20" viewBox="0 0 18 20">
    <path d="M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z" fill="currentColor" stroke="#000" strokeWidth="1.2" />
  </svg>
);

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const s = get();
      const mod = e.metaKey || e.ctrlKey;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (e.key === 's' && !mod) {
        op({type: 'split_at', time: s.time});
      } else if (e.key === 'i') {
        set({inMark: s.time});
      } else if (e.key === 'o') {
        set({outMark: s.time});
      } else if (e.key === 'ArrowLeft') {
        step(e.shiftKey ? -s.project!.fps : -1);
      } else if (e.key === 'ArrowRight') {
        step(e.shiftKey ? s.project!.fps : 1);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selection) {
        const {kind, id} = s.selection;
        const map = {segment: 'delete_segment', zoom: 'delete_zoom', caption: 'delete_caption', overlay: 'delete_overlay', audio: 'delete_audio'} as const;
        if (kind !== 'asset') op({type: map[kind], id} as never);
        set({selection: null});
      } else if (e.key === 'x' && s.inMark !== null && s.outMark !== null && s.outMark > s.inMark) {
        op({type: 'ripple_delete', start: s.inMark, end: s.outMark, reason: 'manual'});
        set({inMark: null, outMark: null});
      } else if (e.key === 'm') {
        const label = prompt('Marker label');
        if (label) op({type: 'add_marker', time: s.time, label});
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/**
 * Drag on the preview itself: move the selected text/image overlay,
 * or drag a selected caption up/down to set the caption position.
 */
function PreviewHandles() {
  const project = useStore((s) => s.project)!;
  const sel = useStore((s) => s.selection);
  const time = useStore((s) => s.time);
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({x: 0, y: 0, w: 0, h: 0});
  const [drag, setDrag] = useState<{x: number; y: number} | null>(null);

  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const measure = () => {
      const W = el.clientWidth;
      const H = el.clientHeight;
      const a = project.width / project.height;
      const w = W / H > a ? H * a : W;
      const h = W / H > a ? H : W / a;
      setBox({x: (W - w) / 2, y: (H - h) / 2, w, h});
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project.width, project.height]);

  let target: {kind: 'overlay' | 'caption'; id: string; x: number; y: number; w: number; h: number; label: string} | null = null;
  if (sel?.kind === 'overlay') {
    const o = project.overlays.find((x) => x.id === sel.id);
    if (o && (o.type === 'text' || o.type === 'image') && time >= o.start && time < o.end) {
      const w = o.type === 'image' ? (o.w ?? 0.3) * box.w : Math.min(box.w * 0.6, ((o.size ?? 72) / 1080) * Math.min(project.width, project.height) * (box.w / project.width) * Math.max(3, (o.text ?? '').length * 0.55));
      const h = o.type === 'image' ? w * 0.6 : ((o.size ?? 72) * 1.5 / 1080) * Math.min(project.width, project.height) * (box.h / project.height);
      target = {kind: 'overlay', id: o.id, x: o.x ?? 0.5, y: o.y ?? (o.type === 'text' ? 0.2 : 0.5), w, h, label: 'drag to move'};
    }
  } else if (sel?.kind === 'caption') {
    const c = placedCaptions(project).find((x) => x.id === sel.id);
    if (c) target = {kind: 'caption', id: c.id, x: 0.5, y: project.captionStyle.y, w: box.w * project.captionStyle.maxWidth, h: 40, label: 'drag up / down'};
  }
  const pos = drag ?? (target ? {x: target.x, y: target.y} : null);
  const at = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return {x: target?.kind === 'caption' ? 0.5 : +clamp((e.clientX - r.left) / r.width).toFixed(3), y: +clamp((e.clientY - r.top) / r.height).toFixed(3)};
  };

  return (
    <div ref={ref} style={{position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h, pointerEvents: 'none'}}>
      {target && pos && (
        <div
          className="overlay-handle"
          style={{left: `${pos.x * 100}%`, top: `${pos.y * 100}%`, width: target.w, height: target.h, pointerEvents: 'auto'}}
          onPointerDown={(e) => {
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            setDrag(at(e));
          }}
          onPointerMove={(e) => drag && setDrag(at(e))}
          onPointerUp={() => {
            if (drag && target) {
              if (target.kind === 'overlay') op({type: 'update_overlay', id: target.id, patch: {x: drag.x, y: drag.y}});
              else op({type: 'set_caption_style', patch: {y: drag.y}});
            }
            setDrag(null);
          }}
        >
          <span>{target.label}</span>
        </div>
      )}
    </div>
  );
}

/** Source monitor: watch a raw clip, mark In/Out, then insert / append / use as B-roll. */
function SourceMonitor() {
  const project = useStore((s) => s.project)!;
  const sel = useStore((s) => s.selection);
  const time = useStore((s) => s.time);
  const vids = project.assets.filter((a) => a.kind === 'video' || a.kind === 'audio');
  const [assetId, setAssetId] = useState<string>(sel?.kind === 'asset' ? sel.id : (vids[0]?.id ?? ''));
  useEffect(() => {
    if (sel?.kind === 'asset') setAssetId(sel.id);
  }, [sel]);
  const a = project.assets.find((x) => x.id === assetId);
  const v = useRef<HTMLVideoElement>(null);
  const [io, setIo] = useState<{i: number | null; o: number | null}>({i: null, o: null});
  useEffect(() => setIo({i: null, o: null}), [assetId]);
  const cur = () => v.current?.currentTime ?? 0;
  const range = () => ({in: io.i ?? 0, out: io.o ?? a?.duration ?? 0});
  if (!a) return <div className="stage muted">Import a clip to use the source monitor.</div>;
  const index = layoutSegments(project).filter((s) => (s.start + s.end) / 2 < time).length;
  return (
    <div className="source">
      <div className="row">
        <select value={assetId} onChange={(e) => setAssetId(e.target.value)}>
          {vids.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <span className="muted">IN {io.i === null ? '—' : fmt(io.i)} · OUT {io.o === null ? '—' : fmt(io.o)}</span>
      </div>
      <video ref={v} src={`/preview/${a.id}`} controls className="source-video" onKeyDown={(e) => {
        if (e.key === 'i') setIo((x) => ({...x, i: cur()}));
        if (e.key === 'o') setIo((x) => ({...x, o: cur()}));
      }} />
      <div className="row">
        <button onClick={() => setIo((x) => ({...x, i: cur()}))}>Mark IN</button>
        <button onClick={() => setIo((x) => ({...x, o: cur()}))}>Mark OUT</button>
        <span className="grow" />
        <button onClick={() => op({type: 'insert_segment', assetId: a.id, ...range(), index})}>⤵ Insert at playhead</button>
        <button onClick={() => op({type: 'insert_segment', assetId: a.id, ...range()})}>＋ Append</button>
        {a.kind === 'video' && (
          <button onClick={() => {
            const r = range();
            op({type: 'add_overlay', overlay: {type: 'broll', assetId: a.id, start: time, end: time + (r.out - r.in), in: r.in, muted: true, animation: 'fade'}});
          }}>
            🎞 B-roll at playhead
          </button>
        )}
      </div>
    </div>
  );
}

/** Thumbnail, chapters, batch and preset tools. */
function ExportMenu() {
  const project = useStore((s) => s.project)!;
  const time = useStore((s) => s.time);
  const batch = useStore((s) => s.batch);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState('');
  const run = async (fn: () => Promise<string>) => {
    try {
      setMsg('working…');
      setMsg(await fn());
    } catch (e) {
      setMsg(String((e as Error).message));
    }
  };
  return (
    <div className="menu-wrap">
      <button data-more onClick={() => setOpen(!open)}><MoreHorizontal size={15} /><span className="lbl">More</span></button>
      {open && (
        <div className="menu">
          <button onClick={() => run(async () => {
            const title = prompt('Thumbnail title (leave empty for none)', project.name) ?? '';
            const r = await api('POST', '/api/thumbnail', {project: project.id, time, title, agent: 'you'});
            window.open(r.url, '_blank');
            return `Thumbnail saved: ${r.file}${r.note ? ` (${r.note})` : ''}`;
          })}><ImageIcon size={14} /> Thumbnail from this frame</button>
          <button onClick={() => run(async () => {
            const t = await (await fetch(`/api/chapters?project=${project.id}`)).text();
            await navigator.clipboard?.writeText(t).catch(() => undefined);
            return t ? `Chapters (copied):\n${t}` : 'No chapter markers yet – add 📑 Chapter markers first.';
          })}><ListOrdered size={14} /> YouTube chapters</button>
          <a className="btn" href={`/api/captions/srt?project=${project.id}`} download={`${project.name}.srt`}><FileText size={14} /> Subtitles (.srt)</a>
          <button onClick={() => run(async () => {
            const name = prompt('Save current style as preset / series template', `${project.name} style`);
            if (!name) return 'cancelled';
            await api('POST', '/api/user-presets', {project: project.id, name, agent: 'you'});
            await loadLibrary();
            return `Saved preset “${name}”`;
          })}><Star size={14} /> Save as preset</button>
          <button onClick={() => run(async () => {
            const paths = prompt('Batch: paste video paths, one per line (each becomes a project; voice enhance, silence cut, captions, export)');
            if (!paths) return 'cancelled';
            const preset = prompt('Preset to apply (lecture, reel, … or your saved preset name)', 'lecture') ?? undefined;
            const job = await api('POST', '/api/batch', {paths: paths.split('\n').map((x) => x.trim()).filter(Boolean), preset});
            set({batch: job});
            return `Batch started: ${job.items.length} videos`;
          })}><Layers size={14} /> Batch process…</button>
          {batch && (
            <div className="batch">
              {batch.items.map((it: any) => (
                <div key={it.file} className="small">
                  <b>{it.file.split('/').pop()}</b> — {it.status}
                  {it.error ? ` (${it.error})` : ''}
                </div>
              ))}
            </div>
          )}
          {msg && <pre className="menu-msg">{msg}</pre>}
        </div>
      )}
    </div>
  );
}

/** Export engine: ffmpeg (needs nothing else) or the optional Remotion renderer. */
function EngineSelect({value, onChange}: {value: 'auto' | 'ffmpeg' | 'remotion'; onChange: (v: 'auto' | 'ffmpeg' | 'remotion') => void}) {
  const project = useStore((s) => s.project)!;
  const [info, setInfo] = useState<{auto: 'ffmpeg' | 'remotion'; ffmpeg: {omitted: string[]; approximated: string[]; captions: string}; remotion: {available: boolean; reason: string; enable: string}} | null>(null);
  useEffect(() => {
    const h = setTimeout(() => api('GET', `/api/export/engine?project=${project.id}`).then(setInfo).catch(() => undefined), 400);
    return () => clearTimeout(h);
  }, [project]);
  const plan = info?.ffmpeg;
  const lines = plan ? [...plan.omitted.map((x) => `left out: ${x}`), ...plan.approximated.map((x) => `simplified: ${x}`)] : [];
  const tip = info ? [`ffmpeg renderer: ${lines.length ? lines.join('\n') : 'renders everything in this edit'}`, info.remotion.available ? 'Remotion renderer: installed' : `Remotion renderer: ${info.remotion.reason}. To enable it: ${info.remotion.enable}.`].join('\n') : '';
  const remotionOff = info ? !info.remotion.available : false;
  return (
    <>
      {value !== 'remotion' && info?.auto === 'ffmpeg' && !!plan?.omitted.length && (
        <span className="warn-chip" title={tip}>{plan.omitted.length} will be left out</span>
      )}
      <select
        value={value}
        onChange={(e) => {
          const v = e.target.value as 'auto' | 'ffmpeg' | 'remotion';
          if (v === 'remotion' && remotionOff) return toast(remotionMissing('The "full (Remotion)" export engine') ?? '');
          onChange(v);
        }}
        title={tip}
        className={lines.length === 0 ? 'fast-ok' : ''}
      >
        <option value="auto">auto ({info?.auto ?? 'ffmpeg'})</option>
        <option value="ffmpeg">ffmpeg</option>
        <option value="remotion">{remotionOff ? 'Remotion (not installed)' : 'full (Remotion)'}</option>
      </select>
    </>
  );
}

/** Automatic quality check: list of issues, click to jump, one-click fixes. */
function QaButton() {
  const project = useStore((s) => s.project)!;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{summary: string; issues: {severity: string; time: number; kind: string; message: string; fix?: unknown}[]} | null>(null);
  const run = async () => {
    setBusy(true);
    setOpen(true);
    try {
      setRes(await api('GET', `/api/qa?project=${project.id}&agent=you`));
    } finally {
      setBusy(false);
    }
  };
  const pass = res && res.summary.startsWith('PASS');
  return (
    <div className="menu-wrap">
      <button data-qa onClick={run} className={res ? (pass ? 'qa-pass' : 'qa-fail') : ''} title="Automatic quality check">
        {busy ? <><Loader2 size={14} className="spin" /> Checking…</> : res ? (pass ? <><ShieldCheck size={14} /> QA</> : <><ShieldAlert size={14} /> QA {res.issues.filter((i) => i.severity !== 'info').length}</>) : <><ShieldCheck size={14} /> QA</>}
      </button>
      {open && res && (
        <div className="menu qa-menu">
          <div className="row">
            <b className="grow">{res.summary}</b>
            <button onClick={run}>↻</button>
            <button className="icon ghost" onClick={() => setOpen(false)}><X size={14} /></button>
          </div>
          {res.issues.some((i) => i.fix) && (
            <button
              onClick={async () => {
                const fixes = res.issues.filter((i) => i.fix && i.severity !== 'info').map((i) => i.fix);
                // ripple cuts must go from the end backwards
                for (const f of fixes.reverse()) await op(f as never).catch(() => undefined);
                run();
              }}
            >
              Fix all errors & warnings
            </button>
          )}
          <div className="qa-list">
            {res.issues.length === 0 && <p className="muted small">No issues found.</p>}
            {res.issues.map((i, k) => (
              <div key={k} className={`qa-item ${i.severity}`}>
                <span className="tc-small" onClick={() => seek(i.time)}>{fmt(i.time).slice(0, 5)}</span>
                <span className="grow" onClick={() => seek(i.time)}>{i.message}</span>
                {!!i.fix && (
                  <button onClick={async () => {
                    await op(i.fix as never);
                    run();
                  }}>Fix</button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
