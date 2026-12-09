// Resizable panel layout (After Effects / Premiere style), added 2026-11-14.
//  * drag the dividers between panels to resize them (left pool/activity, right inspector, timeline height,
//    and the split between Media pool and Swarm activity)
//  * double-click a divider to reset that panel; drag a panel past half its minimum to hide it
//    (the divider stays on the edge, drag it back out to show the panel again)
//  * press ` (backtick) to maximise the preview, press again to restore
//  * sizes are remembered in this browser (localStorage)
import React, {useEffect, useRef, useState} from 'react';

export type Sizes = {left: number; right: number; tl: number; pool: number};
const DEFAULT: Sizes = {left: 280, right: 330, tl: 330, pool: 0.5};
const MIN = {left: 180, right: 260, tl: 150};
const TOP = 46; // top bar height
const GAP = 6; // gap between floating panels (pro.css)
const PAD = 6; // side padding of the panel area
const STATUS = 26; // status bar height
const KEY = 'studio.layout.v1';

function load(): Sizes {
  try {
    return {...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) || '{}')};
  } catch {
    return DEFAULT;
  }
}

export function useLayout() {
  const [s, setS] = useState<Sizes>(load);
  const [max, setMax] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      /* private mode: sizes just aren't remembered */
    }
  }, [s]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === '`') {
        e.preventDefault();
        setMax((m) => !m);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const eff: Sizes = max ? {...s, left: 0, right: 0, tl: 0} : s;
  const style = {
    '--left-w': `${eff.left}px`,
    '--right-w': `${eff.right}px`,
    '--tl-h': `${eff.tl}px`,
    '--pool-pct': `${s.pool * 100}%`,
  } as React.CSSProperties;
  return {s, setS, max, setMax, eff, style};
}

type Kind = 'left' | 'right' | 'tl' | 'pool';

export function Splitters({s, setS, eff, max, setMax}: ReturnType<typeof useLayout>) {
  const drag = useRef<{kind: Kind; x: number; y: number; start: Sizes; colH: number} | null>(null);
  const [active, setActive] = useState<Kind | null>(null);

  const down = (kind: Kind) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (max) setMax(false);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const col = document.querySelector('.left') as HTMLElement | null;
    drag.current = {kind, x: e.clientX, y: e.clientY, start: max ? s : eff, colH: col?.clientHeight || 400};
    setActive(kind);
    document.body.classList.add(kind === 'tl' || kind === 'pool' ? 'resizing-row' : 'resizing-col');
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    // below half the minimum the panel snaps closed (0); otherwise clamp so the preview keeps >= 320 px
    const snap = (v: number, min: number, hi: number) => (v < min * 0.5 ? 0 : Math.max(min, Math.min(hi, v)));
    setS((cur) => {
      if (d.kind === 'left') return {...cur, left: snap(d.start.left + dx, MIN.left, W - cur.right - 320)};
      if (d.kind === 'right') return {...cur, right: snap(d.start.right - dx, MIN.right, W - cur.left - 320)};
      if (d.kind === 'tl') return {...cur, tl: snap(d.start.tl - dy, MIN.tl, H - TOP - STATUS - 200)};
      return {...cur, pool: Math.min(0.88, Math.max(0.12, d.start.pool + dy / d.colH))};
    });
  };
  const up = () => {
    drag.current = null;
    setActive(null);
    document.body.classList.remove('resizing-row', 'resizing-col');
  };
  const reset = (kind: Kind) => () => setS((cur) => ({...cur, [kind]: DEFAULT[kind]}));

  const handle = (kind: Kind, style: React.CSSProperties) => (
    <div
      key={kind}
      className={`splitter ${kind === 'tl' || kind === 'pool' ? 'row' : 'col'}${active === kind ? ' active' : ''}`}
      style={style}
      title="Drag to resize · double-click to reset · drag to the edge to hide · ` maximises the preview"
      onPointerDown={down(kind)}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={reset(kind)}
    />
  );

  return (
    <>
      {/* handles sit in the middle of the gaps between the floating panels */}
      {handle('left', {left: PAD + eff.left + GAP / 2 - 4, top: TOP + GAP, bottom: STATUS + GAP + eff.tl + GAP})}
      {handle('right', {right: PAD + eff.right + GAP / 2 - 4, top: TOP + GAP, bottom: STATUS + GAP + eff.tl + GAP})}
      {handle('tl', {bottom: STATUS + GAP + eff.tl + GAP / 2 - 4, left: PAD, right: PAD})}
      {eff.left > 0
        ? handle('pool', {left: PAD, width: eff.left, top: `calc(${TOP + GAP}px + (100% - ${TOP + STATUS + 3 * GAP + eff.tl}px - ${GAP}px) * ${s.pool} + ${GAP / 2 - 4}px)`})
        : null}
      {max ? <div className="max-hint">Preview maximised · press ` to restore</div> : null}
    </>
  );
}
