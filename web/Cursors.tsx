// Smooth, always-alive agent cursors (2026-11-14, user feedback: "cursors jump, Higgsfield's glide").
// One requestAnimationFrame loop drives every cursor in screen space:
//  * a new edit → the cursor FLIES there on a curved (quadratic bezier) path with ease-in-out, then "clicks" (ripple)
//  * between edits → it keeps working: scans back and forth along its timeline lane, or roams over its panel
//  * a critically-damped spring smooths everything; the arrow tilts with velocity; a glowing trail follows it
// DOM is written directly from the loop (no React re-render per frame).
import React, {useEffect, useRef} from 'react';
import {agentColor} from '../shared/timeline';
import {get, useStore} from './store';

const PANEL_TARGETS: Record<string, string[]> = {
  preview: ['.stage', '.source'],
  color: ['[data-target="color-panel"]', '[data-tab="color"]'],
  captionStyle: ['[data-target="caption-style"]', '[data-tab="captions"]'],
  mix: ['[data-target="voice"]', '[data-tab="library"]'],
  brand: ['[data-target="brand"]', '[data-tab="brand"]'],
  media: ['.pool .assets', '.pool'],
  library: ['[data-target="library"]', '[data-tab="library"]'],
};
const ACTIVE_MS = 12000; // fully visible this long after the agent's last edit
const FADE_MS = 4000; // then fade out over this long

type Box = {x: number; y: number; w: number; h: number; lane: boolean};
type Flight = {fx: number; fy: number; cx: number; cy: number; tx: number; ty: number; t0: number; dur: number};
type DragRun = {kind: string; label: string; to: {time: number; lane: string}; D: number; t0: number; sx: number; sy: number; src: {x: number; y: number} | null; grabbed: boolean; dropped: boolean};
type St = {x: number; y: number; vx: number; vy: number; seen: number; flight: Flight | null; trail: {x: number; y: number}[]; clickAt: number; seed: number; dragTs: number; drag: DragRun | null};

const KIND_COLOR = (kind: string, lane: string) =>
  kind === 'cut' || kind === 'remove' ? '#ff4d6d' : kind === 'gfx:zoom' ? '#22d3ee' : lane === 'broll' ? '#5eead4' : kind.startsWith('gfx') ? '#b66df7'
  : kind.startsWith('sfx') ? (lane === 'audio' ? '#a78bfa' : '#fb923c') : kind === 'captions' ? '#f2c94c' : kind === 'color' ? '#f97316' : '#c6f432';

const CHIP: Record<string, string> = {title: 'Chapter title', stat: 'Stat card', kinetic: 'Text slam', comment: 'Comment bubble', post: 'Social post', icons: 'Icon badges',
  network: 'Network scene', growth: 'Growth chart', lowerThird: 'Name tag', zoom: 'Punch zoom', text: 'Text', shape: 'Circle', counter: 'Counter', progress: 'Progress bar'};
const byText = (sel: string, text: string) => [...document.querySelectorAll<HTMLElement>(sel)].find((e) => e.offsetParent !== null && (e.textContent ?? '').toLowerCase().includes(text.toLowerCase())) ?? null;
/** Where the thing being placed comes from (a GFX chip, the SFX list, the captions panel…), in screen coords. */
function sourceOf(kind: string): {x: number; y: number} | null {
  const [k, v = ''] = kind.split(':');
  let el: Element | null = null;
  if (k === 'gfx') el = byText('.chips .chip', CHIP[v] ?? v) ?? byText('.grid2 button', CHIP[v] ?? v) ?? document.querySelector('[data-tab="inspect"]');
  else if (k === 'sfx') el = byText('.sfx', v) ?? document.querySelector('[data-tab="library"]');
  else if (k === 'captions') el = document.querySelector('[data-target="caption-style"]') ?? document.querySelector('[data-tab="captions"]');
  else if (k === 'effect' || k === 'transition') el = document.querySelector('[data-target="library"]') ?? document.querySelector('[data-tab="library"]');
  else if (k === 'media') el = document.querySelector('.asset');
  const r = visible(el);
  return r ? {x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2} : null;
}
const bez = (a: number, c: number, b: number, p: number) => (1 - p) * (1 - p) * a + 2 * (1 - p) * p * c + p * p * b;
const curve = (x0: number, y0: number, x1: number, y1: number, p: number, bendSign: number) => {
  const dx = x1 - x0, dy = y1 - y0, dist = Math.hypot(dx, dy) || 1;
  const bend = Math.min(140, dist * 0.3) * bendSign;
  const cx = (x0 + x1) / 2 - (dy / dist) * bend, cy = (y0 + y1) / 2 + (dx / dist) * bend;
  return [bez(x0, cx, x1, p), bez(y0, cy, y1, p)];
};

function visible(el: Element | null): DOMRect | null {
  if (!el || (el as HTMLElement).offsetParent === null) return null;
  const r = el.getBoundingClientRect();
  return r.width > 4 && r.height > 4 ? r : null;
}

/** Where an agent works, in screen coordinates. Timeline lanes → a point on the lane at the edit time. */
function anchorOf(lane: string, time: number): Box | null {
  const laneEl = document.querySelector(`.lane[data-lane="${lane}"]`);
  const canvas = document.querySelector('.tl-canvas');
  const scroller = document.querySelector('.tl-scroll');
  const lr = visible(laneEl);
  const cr = canvas?.getBoundingClientRect();
  const sr = visible(scroller);
  if (lr && cr && sr) {
    const pps = get().pps;
    const x = Math.min(sr.right - 30, Math.max(sr.left + 10, cr.left + time * pps));
    return {x, y: lr.top + lr.height / 2, w: Math.min(260, sr.width / 3), h: Math.max(8, lr.height - 10), lane: true};
  }
  for (const sel of PANEL_TARGETS[lane] ?? []) {
    const r = visible(document.querySelector(sel));
    if (r) return {x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width * 0.7, h: r.height * 0.6, lane: false};
  }
  const st = visible(document.querySelector('.stage'));
  return st ? {x: st.left + st.width / 2, y: st.top + st.height / 2, w: st.width * 0.5, h: st.height * 0.5, lane: false} : null;
}

const seedOf = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 9973, 7);
const ease = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

export function AgentCursors() {
  const cursors = useStore((s) => s.cursors);
  const layer = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const states = useRef(new Map<string, St>());

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = now / 1000;
      const live = Object.values(get().cursors).filter((c) => Date.now() - c.ts < ACTIVE_MS + FADE_MS);
      const drags = get().drags;
      const root = layer.current;
      const trailSvg = svg.current;
      if (root && trailSvg) {
        const keep = new Set(live.map((c) => c.agent));
        for (const k of [...states.current.keys()]) if (!keep.has(k)) states.current.delete(k);
        let paths = '';
        for (const c of live) {
          const a = anchorOf(c.at.lane, c.at.time);
          if (!a) continue;
          let s = states.current.get(c.agent);
          if (!s) {
            s = {x: a.x + 120, y: a.y - 80, vx: 0, vy: 0, seen: 0, flight: null, trail: [], clickAt: 0, seed: seedOf(c.agent), dragTs: 0, drag: null};
            states.current.set(c.agent, s);
          }
          // edit choreography: a drag message → fly to the source, grab, carry a ghost to the slot, drop (the edit lands on the drop)
          const dm = drags[c.agent];
          if (dm && dm.ts !== s.dragTs && Date.now() - dm.ts < dm.ms + 400) {
            s.dragTs = dm.ts;
            s.flight = null;
            s.drag = {kind: dm.kind, label: dm.label, to: dm.to, D: dm.ms / 1000, t0: t - (Date.now() - dm.ts) / 1000, sx: s.x, sy: s.y, src: sourceOf(dm.kind), grabbed: false, dropped: false};
          }
          const dr = s.drag;
          if (dr) s.seen = c.ts; // the drag owns the cursor; don't start a normal flight meanwhile
          // new edit from this agent → fly there on a curve, then click
          if (!dr && c.ts !== s.seen) {
            s.seen = c.ts;
            const dx = a.x - s.x, dy = a.y - s.y;
            const dist = Math.hypot(dx, dy);
            const bend = Math.min(160, dist * 0.35) * (s.seed % 2 ? 1 : -1);
            const mx = (s.x + a.x) / 2 - (dy / (dist || 1)) * bend, my = (s.y + a.y) / 2 + (dx / (dist || 1)) * bend;
            s.flight = {fx: s.x, fy: s.y, cx: mx, cy: my, tx: a.x, ty: a.y, t0: t, dur: Math.min(1.1, 0.45 + dist / 1400)};
          }
          // target: the flight path, otherwise a continuous scan around the work area
          let tx: number, ty: number;
          const f = s.flight;
          let ghost: {label: string; color: string; scale: number} | null = null;
          let slot: {x: number; y: number; w: number; h: number; color: string; flash: boolean} | null = null;
          if (dr) {
            const e = t - dr.t0;
            const dst = anchorOf(dr.to.lane, dr.to.time) ?? a;
            const col = KIND_COLOR(dr.kind, dr.to.lane);
            const pA = dr.D * 0.42, pB = dr.D * 0.94, end = dr.D + 0.45;
            const sign = s.seed % 2 ? 1 : -1;
            let nx = s.x, ny = s.y;
            if (dr.kind === 'cut') {
              // razor: fly above the cut point, then slice down through the lanes
              if (e < pA) [nx, ny] = curve(dr.sx, dr.sy, dst.x, dst.y - 46, ease(e / pA), sign);
              else if (e < pB) { nx = dst.x; ny = dst.y - 46 + 92 * ease((e - pA) / (pB - pA)); }
              else { nx = dst.x; ny = dst.y + 46; }
            } else if (['color', 'brand', 'tweak', 'effect', 'transition', 'move'].includes(dr.kind) || (dr.kind === 'captions' && dr.to.lane === 'captionStyle')) {
              // adjusting: fly to the control, then turn it (small circles)
              if (e < pA) [nx, ny] = curve(dr.sx, dr.sy, dst.x, dst.y, ease(e / pA), sign);
              else { const ang = (e - pA) * 7; nx = dst.x + Math.cos(ang) * 16; ny = dst.y + Math.sin(ang) * 11; }
            } else {
              const src = dr.src ?? {x: dst.x - 160, y: dst.y - 120};
              if (e < pA) [nx, ny] = curve(dr.sx, dr.sy, src.x, src.y, ease(e / pA), sign);
              else if (e < pB) [nx, ny] = curve(src.x, src.y, dst.x, dst.y, ease((e - pA) / (pB - pA)), -sign);
              else { nx = dst.x; ny = dst.y; }
              if (e >= pA) ghost = {label: dr.label, color: col, scale: e < pB ? Math.min(1, (e - pA) / 0.15) : Math.max(0, 1 - (e - pB) / 0.3)};
              if (e >= pA - 0.1 && dst.lane !== false) slot = {x: dst.x, y: dst.y, w: 96, h: Math.max(14, dst.h), color: col, flash: e >= pB};
            }
            if (!dr.grabbed && e >= pA && dr.kind !== 'cut') { dr.grabbed = true; s.clickAt = t; }
            if (!dr.dropped && e >= pB) { dr.dropped = true; s.clickAt = t; }
            if (dt > 0) { s.vx = (nx - s.x) / dt; s.vy = (ny - s.y) / dt; }
            s.x = nx;
            s.y = ny;
            if (e > end) { s.drag = null; s.vx = 0; s.vy = 0; }
          } else if (f && t - f.t0 < f.dur) {
            const p = ease((t - f.t0) / f.dur);
            tx = (1 - p) * (1 - p) * f.fx + 2 * (1 - p) * p * f.cx + p * p * f.tx;
            ty = (1 - p) * (1 - p) * f.fy + 2 * (1 - p) * p * f.cy + p * p * f.ty;
            // keep the real velocity during the flight: the arrow tilts along the path and the spring takes over seamlessly
            if (dt > 0) {
              s.vx = (tx - s.x) / dt;
              s.vy = (ty - s.y) / dt;
            }
            s.x = tx;
            s.y = ty;
          } else {
            if (f) {
              s.flight = null;
              s.clickAt = t;
            }
            const since = t - s.clickAt;
            const settle = 0 * since; // 2026-11-21: no pretend scanning - the cursor stays where its last real edit landed
            const ph = s.seed * 0.37;
            if (a.lane) {
              tx = a.x + settle * (Math.sin(t * 0.55 + ph) * a.w * 0.5 + Math.sin(t * 1.7 + ph * 2) * 18);
              ty = a.y + settle * (Math.sin(t * 1.3 + ph) * a.h * 0.35);
            } else {
              tx = a.x + settle * (Math.sin(t * 0.47 + ph) * a.w * 0.5 + Math.sin(t * 1.9 + ph) * 10);
              ty = a.y + settle * (Math.cos(t * 0.61 + ph * 1.3) * a.h * 0.5);
            }
            // critically-damped spring toward the moving target
            const k = 38, damp = 2 * Math.sqrt(k) * 0.92;
            s.vx += (k * (tx - s.x) - damp * s.vx) * dt;
            s.vy += (k * (ty - s.y) - damp * s.vy) * dt;
            s.x += s.vx * dt;
            s.y += s.vy * dt;
          }
          s.trail.push({x: s.x, y: s.y});
          if (s.trail.length > 22) s.trail.shift();
          const age = Date.now() - c.ts;
          const alpha = age < ACTIVE_MS ? 1 : Math.max(0, 1 - (age - ACTIVE_MS) / FADE_MS);
          const color = agentColor(c.agent);
          // trail: fading glowing polyline
          if (s.trail.length > 2 && alpha > 0) {
            const pts = s.trail.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
            paths += `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity="${(0.55 * alpha).toFixed(2)}" filter="url(#cglow)"/>`;
          }
          // cursor element
          let el = root.querySelector<HTMLDivElement>(`[data-agent="${CSS.escape(c.agent)}"]`);
          if (!el) {
            el = document.createElement('div');
            el.className = 'acur';
            el.dataset.agent = c.agent;
            el.innerHTML = `<svg width="22" height="26" viewBox="0 0 18 20"><path d="M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z" fill="currentColor" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/></svg><span class="acur-label"><b></b><i></i></span><div class="acur-ring"></div>`;
            root.appendChild(el);
          }
          const sinceClick = t - s.clickAt;
          const press = sinceClick < 0.18 ? 0.82 + sinceClick : 1;
          const tilt = Math.max(-16, Math.min(16, s.vx * 0.012));
          el.style.transform = `translate3d(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px, 0) rotate(${tilt.toFixed(2)}deg) scale(${press.toFixed(3)})`;
          el.style.opacity = String(alpha);
          el.style.color = color;
          el.style.setProperty('--ac', color);
          let gh = el.querySelector<HTMLDivElement>('.acur-ghost');
          if (!gh) {
            gh = document.createElement('div');
            gh.className = 'acur-ghost';
            el.appendChild(gh);
          }
          if (ghost && ghost.scale > 0.02) {
            gh.style.display = 'block';
            gh.style.transform = `scale(${ghost.scale.toFixed(3)}) rotate(${(-tilt * 0.6).toFixed(2)}deg)`;
            gh.style.setProperty('--gc', ghost.color);
            if (gh.textContent !== ghost.label) gh.textContent = ghost.label;
          } else gh.style.display = 'none';
          let sl = root.querySelector<HTMLDivElement>(`.acur-slot[data-agent="${CSS.escape(c.agent)}"]`);
          if (!sl) {
            sl = document.createElement('div');
            sl.className = 'acur-slot';
            sl.dataset.agent = c.agent;
            root.appendChild(sl);
          }
          if (slot) {
            sl.style.display = 'block';
            sl.style.left = `${slot.x - 6}px`;
            sl.style.top = `${slot.y - slot.h / 2}px`;
            sl.style.width = `${slot.w}px`;
            sl.style.height = `${slot.h}px`;
            sl.style.setProperty('--gc', slot.color);
            sl.classList.toggle('flash', slot.flash);
          } else sl.style.display = 'none';
          if (s.drag?.kind === 'cut' && t - s.drag.t0 > s.drag.D * 0.42) {
            const tr = s.trail;
            if (tr.length) paths += `<line x1="${s.x.toFixed(1)}" y1="${(s.y - 92).toFixed(1)}" x2="${s.x.toFixed(1)}" y2="${s.y.toFixed(1)}" stroke="#ff4d6d" stroke-width="3" opacity="0.9" filter="url(#cglow)"/>`;
          }
          const label = el.querySelector('b')!;
          if (label.textContent !== c.agent) label.textContent = c.agent;
          const txt = el.querySelector('i')!;
          const shown = c.text ? (age < 9000 ? c.text.slice(0, Math.min(34, Math.floor(age / 22))) : '') : '';
          if (txt.textContent !== shown) txt.textContent = shown ? ` · ${shown}` : '';
          const ring = el.querySelector<HTMLDivElement>('.acur-ring')!;
          if (sinceClick >= 0 && sinceClick < 0.05 && !ring.dataset.on) {
            ring.dataset.on = '1';
            ring.classList.remove('go');
            void ring.offsetWidth;
            ring.classList.add('go');
            setTimeout(() => delete ring.dataset.on, 200);
          }
        }
        for (const el of [...root.querySelectorAll<HTMLDivElement>('.acur, .acur-slot')]) if (!keep.has(el.dataset.agent!)) el.remove();
        trailSvg.innerHTML = `<defs><filter id="cglow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.5"/></filter></defs>${paths}`;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    // test hook: step the engine manually (e.g. in a hidden tab where requestAnimationFrame is paused)
    (window as unknown as {__cursorTick?: (ms: number) => void}).__cursorTick = (ms: number) => {
      cancelAnimationFrame(raf);
      loop(ms);
    };
    return () => cancelAnimationFrame(raf);
  }, []);

  // React only needs to exist; the loop reads the store directly. (cursors subscribed so the component stays mounted/fresh)
  void cursors;
  return (
    <div className="acur-layer" ref={layer}>
      <svg className="acur-trails" ref={svg} />
    </div>
  );
}
