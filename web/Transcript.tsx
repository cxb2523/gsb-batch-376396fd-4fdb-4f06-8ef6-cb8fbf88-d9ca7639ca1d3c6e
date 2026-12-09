import React, {useMemo, useState} from 'react';
import {capSrcToTl, fmt, placedCaptions} from '../shared/timeline';
import {op, useStore} from './store';
import {seek} from './player';

const FILLERS = new Set(['আ', 'আআ', 'উম', 'উমম', 'এ', 'এহ', 'হুম', 'মানে', 'um', 'uh', 'umm', 'uhh', 'erm', 'hmm']);

interface TWord {
  key: string;
  w: string;
  start: number; // timeline
  end: number;
  filler: boolean;
}

/** Edit video by editing text: select words, press Cut – the matching video is removed. */
export function Transcript() {
  const project = useStore((s) => s.project)!;
  const time = useStore((s) => s.time);
  const [a, setA] = useState<number | null>(null);
  const [b, setB] = useState<number | null>(null);
  const [q, setQ] = useState('');

  const words = useMemo(() => {
    const out: TWord[] = [];
    for (const c of placedCaptions(project)) {
      const ws = c.words && c.words.length ? c.words : spread(c.text, c.srcStart, c.srcEnd);
      ws.forEach((w, i) => {
        const start = Math.max(c.start, capSrcToTl(c, w.t0));
        const end = Math.min(c.end, capSrcToTl(c, w.t1));
        if (end > start) out.push({key: `${c.id}-${i}-${start}`, w: w.w, start, end, filler: FILLERS.has(w.w.toLowerCase().replace(/[.,!?।]/g, ''))});
      });
    }
    return out;
  }, [project]);

  const lo = a !== null && b !== null ? Math.min(a, b) : a;
  const hi = a !== null && b !== null ? Math.max(a, b) : a;
  const selected = lo !== null && hi !== null ? words.slice(lo, hi + 1) : [];
  const fillers = words.filter((w) => w.filler);

  if (!words.length) return <p className="muted">No transcript yet. Use 🗣 Auto captions (Whisper) or import an SRT in the Captions tab.</p>;

  return (
    <div className="stack">
      <p className="muted small">Click a word to jump there. Shift-click to select a range, then cut it — the video is cut with it.</p>
      <div className="row">
        <button className="danger" disabled={!selected.length} onClick={() => {
          op({type: 'ripple_delete', start: selected[0].start, end: selected[selected.length - 1].end, reason: `text: “${selected.map((w) => w.w).join(' ').slice(0, 40)}”`});
          setA(null);
          setB(null);
        }}>
          ✂ Cut {selected.length ? `${selected.length} words (${(selected[selected.length - 1].end - selected[0].start).toFixed(1)}s)` : 'selection'}
        </button>
        <button disabled={!fillers.length} onClick={() => op({type: 'ripple_delete_many', ranges: fillers.map((w) => ({start: w.start, end: w.end})), reason: 'filler words'})}>
          Remove {fillers.length} fillers
        </button>
      </div>
      <input placeholder="Find word…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="transcript">
        {words.map((w, i) => {
          const sel = lo !== null && hi !== null && i >= lo && i <= hi;
          const now = time >= w.start && time < w.end;
          const hit = q && w.w.includes(q);
          return (
            <span
              key={w.key}
              className={`tw ${sel ? 'sel' : ''} ${now ? 'now' : ''} ${w.filler ? 'filler' : ''} ${hit ? 'hit' : ''}`}
              title={fmt(w.start)}
              onClick={(e) => {
                if (e.shiftKey && a !== null) setB(i);
                else {
                  setA(i);
                  setB(null);
                  seek(w.start);
                }
              }}
            >
              {w.w}{' '}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function spread(text: string, s: number, e: number) {
  const parts = text.split(/\s+/).filter(Boolean);
  const d = (e - s) / Math.max(1, parts.length);
  return parts.map((w, i) => ({w, t0: s + i * d, t1: s + (i + 1) * d}));
}
