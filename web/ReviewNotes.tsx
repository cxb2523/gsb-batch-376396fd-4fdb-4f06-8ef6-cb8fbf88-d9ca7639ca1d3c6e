// Frame review notes + fix checking + live change feed (2026-11-21).
// Review flow learned from VideoHub (MIT, github.com/TensaikunYT/Videohub), rebuilt for this editor:
//  • Comment mode: click = pin, drag = draw on the frame (several strokes are fine). With In/Out marks set, the note
//    covers that range. The server lays the drawing over the real frame and crops a close-up for Claude.
//  • "Send to Claude" → REVIEW-INBOX.md + a message copied to paste in the chat.
//  • Claude marks notes fixed with a one-line reply → "Check fixes" tour: before ⇄ after, ✓ approve or "still there".
//  • ChangeFeed: every real edit by an agent pops up over the monitor with the exact numbers (from → to, %).
import React, {useEffect, useRef, useState} from 'react';
import {agentColor, fmt} from '../shared/timeline';
import {api, get, set, useStore} from './store';
import {seek, togglePlay} from './player';
import {MessageSquarePlus, MessageSquare, Send, Check, Trash2, X, Copy, ChevronLeft, ChevronRight, RotateCcw, ListChecks} from 'lucide-react';

type Status = 'open' | 'sent' | 'fixed' | 'approved' | 'reopened';
export interface Note {id: string; projectId: string; time: number; t2?: number | null; x: number; y: number; region?: number[] | null; text: string; say?: string | null; status: Status; images: {frame?: string; annotated?: string; crop?: string; end?: string}; resolvedBy?: string; resolution?: string}
type Tour = {ids: string[]; i: number; before: boolean; ok: number; again: number};

const STATUS_TEXT: Record<Status, string> = {open: 'open', sent: 'with the agent', fixed: 'fixed, needs your check', approved: 'approved ✓', reopened: 'send again'};
const imgUrl = (f?: string) => (f ? `/notes-img/${f}` : '');

export function useNotesSync() {
  const pid = useStore((s) => s.project?.id);
  useEffect(() => {
    if (!pid) return;
    api<Note[]>('GET', `/api/notes?project=${pid}`).then((notes) => set({notes})).catch(() => undefined);
  }, [pid]);
}

/** The video's rectangle inside the stage (the player letterboxes it). */
function useVideoRect(ref: React.RefObject<HTMLDivElement | null>) {
  const project = useStore((s) => s.project)!;
  const [r, setR] = useState({left: 0, top: 0, width: 0, height: 0});
  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const calc = () => {
      const W = el.clientWidth, H = el.clientHeight, a = project.width / project.height;
      const w = Math.min(W, H * a), h = w / a;
      setR({left: (W - w) / 2, top: (H - h) / 2, width: w, height: h});
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project.width, project.height]);
  return r;
}

type Pt = [number, number];
type Draft = {x: number; y: number; time: number; t2: number | null; strokes: Pt[][]; editing: boolean};

/** Pins, drawing and the "before" frame of the fix tour, over the program monitor. */
export function NotesLayer() {
  const ref = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const rect = useVideoRect(ref);
  const mode = useStore((s) => s.commentMode);
  const notes = useStore((s) => s.notes) as Note[];
  const time = useStore((s) => s.time);
  const tour = useStore((s) => s.tour) as Tour | null;
  const project = useStore((s) => s.project)!;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState('');
  const drawing = useRef<{pts: Pt[]; moved: boolean} | null>(null);
  const tourNote = tour ? notes.find((n) => n.id === tour.ids[tour.i]) : undefined;
  const visible = notes.filter((n) => (n.t2 != null ? time >= n.time - 0.2 && time <= n.t2 + 0.2 : Math.abs(n.time - time) < 0.75));

  // repaint the draft drawing
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    c.width = rect.width;
    c.height = rect.height;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    const strokes = [...(draft?.strokes ?? []), ...(drawing.current ? [drawing.current.pts] : [])];
    g.strokeStyle = '#ff3b3b';
    g.lineWidth = 4;
    g.lineCap = g.lineJoin = 'round';
    for (const s of strokes) {
      g.beginPath();
      s.forEach(([x, y], i) => (i ? g.lineTo(x * c.width, y * c.height) : g.moveTo(x * c.width, y * c.height)));
      g.stroke();
    }
  });
  const [, redraw] = useState(0);

  const at = (e: React.PointerEvent): Pt => {
    const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), Math.min(1, Math.max(0, (e.clientY - b.top) / b.height))];
  };
  const down = (e: React.PointerEvent) => {
    if (!mode || (draft && !draft.editing)) return;
    if ((e.target as HTMLElement).closest('.pin-form, .pin')) return;
    if (get().playing) togglePlay();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drawing.current = {pts: [at(e)], moved: false};
  };
  const move = (e: React.PointerEvent) => {
    const d = drawing.current;
    if (!d) return;
    const p = at(e), [x0, y0] = d.pts[0];
    if (Math.hypot((p[0] - x0) * rect.width, (p[1] - y0) * rect.height) > 6) d.moved = true;
    d.pts.push(p);
    redraw((n) => n + 1);
  };
  const up = () => {
    const d = drawing.current;
    drawing.current = null;
    if (!d) return;
    const s = get();
    const range = s.inMark != null && s.outMark != null && s.outMark > s.inMark && s.time >= s.inMark - 0.05 && s.time <= s.outMark + 0.05;
    const base = draft ?? {x: d.pts[0][0], y: d.pts[0][1], time: range ? s.inMark! : s.time, t2: range ? s.outMark! : null, strokes: [], editing: true};
    const strokes = d.moved ? [...base.strokes, d.pts] : base.strokes;
    const last = d.pts[d.pts.length - 1];
    setDraft({...base, x: d.moved ? last[0] : d.pts[0][0], y: d.moved ? last[1] : d.pts[0][1], strokes, editing: true});
  };

  const save = async () => {
    if (!draft || !text.trim()) return;
    let strokes: string | undefined, region: number[] | undefined;
    if (draft.strokes.length) {
      // the drawing as a transparent PNG, 1280 px wide; the server lays it over the real frame
      const W = 1280, H = Math.round((W * project.height) / project.width);
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d')!;
      g.strokeStyle = '#ff2d2d';
      g.lineWidth = Math.max(5, W / 200);
      g.lineCap = g.lineJoin = 'round';
      const xs: number[] = [], ys: number[] = [];
      for (const s of draft.strokes) {
        g.beginPath();
        s.forEach(([x, y], i) => (xs.push(x), ys.push(y), i ? g.lineTo(x * W, y * H) : g.moveTo(x * W, y * H)));
        g.stroke();
      }
      strokes = c.toDataURL('image/png');
      region = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }
    await api('POST', '/api/notes', {project: project.id, time: draft.time, t2: draft.t2, x: draft.x, y: draft.y, text, strokes, region});
    setDraft(null);
    setText('');
  };
  const cancel = () => (setDraft(null), setText(''));

  return (
    <div
      ref={ref}
      className={`notes-layer ${mode ? 'on' : ''}`}
      style={{left: rect.left, top: rect.top, width: rect.width, height: rect.height}}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
    >
      {tour?.before && tourNote?.images.frame && <img className="before-img" src={imgUrl(tourNote.images.frame)} alt="" />}
      {tour?.before && <div className="before-tag">Before</div>}
      <canvas ref={canvas} className="draw-canvas" />
      {visible.map((n) => (
        <div key={n.id} className={`pin ${n.status}`} style={{left: `${n.x * 100}%`, top: `${n.y * 100}%`}} onPointerDown={(e) => e.stopPropagation()}>
          <span>{n.status === 'approved' ? <Check size={11} /> : notes.indexOf(n) + 1}</span>
          <div className="pin-tip">
            <b>{n.t2 != null ? `${fmt(n.time)}–${fmt(n.t2)}` : fmt(n.time)}</b> · {STATUS_TEXT[n.status]}
            <div>{n.text}</div>
            {n.resolution && <div className="pin-res">↳ {n.resolvedBy}: {n.resolution}</div>}
          </div>
        </div>
      ))}
      {draft && (
        <div className="pin draft" style={{left: `${draft.x * 100}%`, top: `${draft.y * 100}%`}} onPointerDown={(e) => e.stopPropagation()}>
          <span>+</span>
          <form className={`pin-form ${draft.x > 0.55 ? 'left' : ''}`} onSubmit={(e) => (e.preventDefault(), save())}>
            <div className="muted small">
              {draft.t2 != null ? `range ${fmt(draft.time)}–${fmt(draft.t2)}` : fmt(draft.time)} · {draft.strokes.length ? `${draft.strokes.length} stroke(s) (you can draw more)` : 'you can also drag to draw on the frame'}
            </div>
            <textarea
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="What should change here? e.g. make this text a bit bigger and move it up"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), save());
                if (e.key === 'Escape') cancel();
                e.stopPropagation();
              }}
            />
            <div className="row">
              {draft.strokes.length > 0 && <button type="button" className="ghost" onClick={() => setDraft({...draft, strokes: draft.strokes.slice(0, -1)})}>Undo last stroke</button>}
              <span style={{flex: 1}} />
              <button type="button" className="ghost" onClick={cancel}>Cancel</button>
              <button type="submit" className="primary" disabled={!text.trim()}>Add note</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

/** Buttons in the monitor header + the notes list. */
export function NotesButton() {
  const mode = useStore((s) => s.commentMode);
  const notes = useStore((s) => s.notes) as Note[];
  const project = useStore((s) => s.project)!;
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState('');
  const toSend = notes.filter((n) => n.status === 'open' || n.status === 'reopened').length;
  const waiting = notes.filter((n) => n.status === 'sent').length;
  const fixed = notes.filter((n) => n.status === 'fixed');
  const send = async () => {
    const r = await api<{sent: number; message: string}>('POST', '/api/notes/send', {project: project.id});
    let copied = true;
    try {
      await navigator.clipboard.writeText(r.message);
    } catch {
      copied = false;
    }
    setSent(copied ? `${r.sent} note(s) sent. Paste into your agent's chat (the message is on the clipboard).` : `${r.sent} note(s) sent. Tell your agent: ${r.message}`);
  };
  const startTour = () => {
    const ids = [...fixed].sort((a, b) => a.time - b.time).map((n) => n.id);
    if (!ids.length) return;
    set({tour: {ids, i: 0, before: false, ok: 0, again: 0}, commentMode: false});
    seek(fixed.find((n) => n.id === ids[0])!.time);
    setOpen(false);
  };
  return (
    <>
      <button className={mode ? 'on' : ''} onClick={() => set({commentMode: !mode})} title="Click the frame to pin a note, drag to draw. With In/Out marks set, the note covers the whole range.">
        <MessageSquarePlus size={12} /> Comment
      </button>
      <button className={open ? 'on' : ''} onClick={() => setOpen((v) => !v)} title="All notes">
        <MessageSquare size={12} /> {notes.length ? `${toSend} new${waiting ? ` · ${waiting} with the agent` : ''}${fixed.length ? ` · ${fixed.length} to check` : ''}` : 'Notes'}
      </button>
      {fixed.length > 0 && (
        <button className="primary" onClick={startTour} title="Check the notes the agent fixed, one by one">
          <ListChecks size={12} /> Check fixes ({fixed.length})
        </button>
      )}
      {open && (
        <div className="notes-panel" onClick={(e) => e.stopPropagation()}>
          <div className="np-head">
            Review notes
            <button className="ghost icon" onClick={() => setOpen(false)}><X size={13} /></button>
          </div>
          <div className="np-list">
            {notes.length === 0 && <p className="muted small">Turn on "Comment", then click the frame where something is wrong, or drag to draw on it.</p>}
            {[...notes].sort((a, b) => a.time - b.time).map((n) => (
              <div key={n.id} className={`np-item ${n.status}`} onClick={() => seek(n.time)}>
                {(n.images.crop || n.images.annotated || n.images.frame) && <img src={imgUrl(n.images.crop || n.images.annotated || n.images.frame)} alt="" />}
                <div className="np-body">
                  <div><b>{n.t2 != null ? `${fmt(n.time)}–${fmt(n.t2)}` : fmt(n.time)}</b> <span className={`np-st ${n.status}`}>{STATUS_TEXT[n.status]}</span></div>
                  <div>{n.text}</div>
                  {n.say && <div className="muted small">🗣 “{n.say}”</div>}
                  {n.resolution && <div className="pin-res">↳ {n.resolvedBy}: {n.resolution}</div>}
                </div>
                <div className="np-act" onClick={(e) => e.stopPropagation()}>
                  {n.status !== 'approved' && <button className="ghost icon" title="Approve" onClick={() => api('POST', `/api/notes/${n.id}/update`, {status: 'approved'})}><Check size={12} /></button>}
                  <button className="ghost icon" title="Delete" onClick={() => api('POST', `/api/notes/${n.id}/delete`, {})}><Trash2 size={12} /></button>
                </div>
              </div>
            ))}
          </div>
          {sent && <div className="np-sent"><Copy size={12} /> {sent}</div>}
          <button className="primary np-send" disabled={!toSend} onClick={send}><Send size={13} /> {toSend ? `Send ${toSend} note(s) to the agent` : 'No notes to send'}</button>
        </div>
      )}
    </>
  );
}

/** Fix check tour: one fixed note at a time, before ⇄ after, approve or "still there". */
export function TourBar() {
  const tour = useStore((s) => s.tour) as Tour | null;
  const notes = useStore((s) => s.notes) as Note[];
  const [why, setWhy] = useState<string | null>(null);
  if (!tour) return null;
  const n = notes.find((x) => x.id === tour.ids[tour.i]);
  const go = (i: number) => {
    if (i < 0) return;
    if (i >= tour.ids.length) return finish(tour);
    const next = notes.find((x) => x.id === tour.ids[i]);
    set({tour: {...tour, i, before: false}});
    if (next) seek(next.time);
    setWhy(null);
  };
  const finish = (t: Tour) => {
    set({tour: null, error: `Check finished: ${t.ok} approved${t.again ? `, ${t.again} to send again ("Send … to the agent")` : ''}`});
    setTimeout(() => set({error: null}), 6000);
  };
  const verdict = async (status: 'approved' | 'reopened', reason?: string) => {
    if (!n) return go(tour.i + 1);
    await api('POST', `/api/notes/${n.id}/update`, {status, ...(reason ? {why: reason, text: `${n.text}\n— still there: ${reason}`} : {})});
    const t = {...tour, ok: tour.ok + (status === 'approved' ? 1 : 0), again: tour.again + (status === 'reopened' ? 1 : 0)};
    set({tour: t});
    if (t.i + 1 >= t.ids.length) finish(t);
    else go(t.i + 1);
  };
  return (
    <div className="tour-bar">
      <b>Check {tour.i + 1}/{tour.ids.length}</b>
      <span className="tnote">
        {n ? n.text : '(note missing)'}
        {n?.resolution && <span className="treply"> · {n.resolvedBy}: {n.resolution}</span>}
      </span>
      <span style={{flex: 1}} />
      {why === null ? (
        <>
          <button className={tour.before ? 'on' : ''} disabled={!n?.images.frame} onClick={() => set({tour: {...tour, before: !tour.before}})} title="The frame when the note was written ⇄ the frame now">
            <RotateCcw size={12} /> Before ⇄ now
          </button>
          <button className="primary" onClick={() => verdict('approved')}><Check size={12} /> Approve</button>
          <button className="danger" onClick={() => setWhy('')}>Still there…</button>
        </>
      ) : (
        <form onSubmit={(e) => (e.preventDefault(), why.trim() && verdict('reopened', why.trim()))} style={{display: 'flex', gap: 6}}>
          <input autoFocus value={why} onChange={(e) => setWhy(e.target.value)} placeholder="What is still wrong? Enter" onKeyDown={(e) => e.stopPropagation()} />
          <button type="button" className="ghost" onClick={() => setWhy(null)}>Cancel</button>
        </form>
      )}
      <button className="ghost icon" onClick={() => go(tour.i - 1)}><ChevronLeft size={13} /></button>
      <button className="ghost icon" onClick={() => go(tour.i + 1)}><ChevronRight size={13} /></button>
      <button className="ghost" onClick={() => finish(tour)}>Done</button>
    </div>
  );
}

/** Real edits by agents, with the numbers, popping up over the monitor for a few seconds. */
export function ChangeFeed() {
  const activity = useStore((s) => s.activity);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const now = Date.now();
  const live = activity.filter((a: any) => a.agent !== 'you' && a.details?.length && now - a.ts < 7000).slice(-3);
  if (!live.length) return null;
  return (
    <div className="change-feed">
      {live.map((a: any) => (
        <div key={a.id} className="cf-card" style={{borderColor: agentColor(a.agent)}} onClick={() => a.at && seek(a.at.time)}>
          <div className="cf-who" style={{color: agentColor(a.agent)}}>{a.agent} <span className="muted">{a.at ? fmt(a.at.time) : ''}</span></div>
          {a.details.slice(0, 4).map((c: any, i: number) => <ChangeRow key={i} c={c} />)}
        </div>
      ))}
    </div>
  );
}

export function ChangeRow({c}: {c: {target: string; kind: string; field?: string; from?: string; to?: string; delta?: string}}) {
  return (
    <div className={`cf-row ${c.kind}`}>
      <span className="cf-target">{c.kind === 'add' ? '+ ' : c.kind === 'remove' ? '− ' : ''}{c.target}{c.field ? ` · ${c.field}` : ''}</span>
      {c.kind === 'change' && c.from !== undefined && (
        <span className="cf-val">
          {c.from} → <b>{c.to}</b>
        </span>
      )}
      {c.kind !== 'change' && <span className="cf-val">{c.to ?? c.from}</span>}
      {c.kind === 'change' && c.from === undefined && <span className="cf-val">{c.to}</span>}
      {c.delta && <span className="cf-delta">{c.delta}</span>}
    </div>
  );
}
