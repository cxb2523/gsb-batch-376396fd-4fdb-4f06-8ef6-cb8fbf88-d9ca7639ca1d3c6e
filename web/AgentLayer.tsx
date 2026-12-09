import {useEffect, useRef} from 'react';
import {agentColor} from '../shared/timeline';
import {useStore} from './store';

export const TIMELINE_LANES = new Set(['main', 'zoom', 'caption', 'overlay', 'audio', 'sfx']);

/** Panel targets for non-timeline work; the first visible element wins (open panel, else its tab). */
const TARGETS: Record<string, string[]> = {
  preview: ['.stage', '.source'],
  color: ['[data-target="color-panel"]', '[data-tab="color"]'],
  captionStyle: ['[data-target="caption-style"]', '[data-tab="captions"]'],
  mix: ['[data-target="voice"]', '[data-tab="library"]'],
  brand: ['[data-target="brand"]', '[data-tab="brand"]'],
  media: ['.pool .assets', '.pool'],
  library: ['[data-target="library"]', '[data-tab="library"]'],
};

function findTarget(lane: string): HTMLElement | null {
  for (const sel of TARGETS[lane] ?? []) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && el.offsetParent !== null) {
      const r = el.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) return el;
    }
  }
  return null;
}
const seedOf = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 9973, 7);

/**
 * Agent cursors on every panel (preview, colour wheels, caption styles, voice, brand, media pool)
 * + a ring and a short glow where each edit lands. Timeline cursors are drawn by the timeline.
 */
export function AgentLayer() {
  const pulses = useStore((s) => s.pulses);
  const glowed = useRef(new Set<string>());


  // glow the panel an edit landed on
  useEffect(() => {
    for (const p of pulses) {
      if (glowed.current.has(p.id) || TIMELINE_LANES.has(p.at.lane) || Date.now() - p.ts > 1500) continue;
      glowed.current.add(p.id);
      const el = findTarget(p.at.lane);
      if (!el) continue;
      el.style.setProperty('--glow', agentColor(p.agent));
      el.classList.remove('agent-glow');
      void el.offsetWidth;
      el.classList.add('agent-glow');
      setTimeout(() => el.classList.remove('agent-glow'), 1000);
    }
  }, [pulses]);

  // cursors themselves are drawn by Cursors.tsx; this layer only glows the panel an edit landed on
  return null;
}
