// Menu bar: File · Edit · Clip · Color · Captions · Audio · Agents · View (pro UI phase 2, 2026-11-14).
// Every item calls an existing Studio action, so the menus are a second, discoverable way to reach features.
import React, {useEffect, useRef, useState} from 'react';
import {setWorkspace} from './StoryboardPane';
import {Check} from 'lucide-react';
import {api, get, op, openTab, redo, set, setDock, undo, useStore} from './store';

type Item = {label: string; keys?: string; run?: () => unknown; on?: boolean; disabled?: boolean} | '-';

const click = (sel: string) => (document.querySelector(sel) as HTMLElement | null)?.click();

async function removeSilences() {
  const p = get().project!;
  const sil = await api<{start: number; end: number}[]>('POST', '/api/analyze/silences', {agent: 'you', project: p.id});
  const ranges = sil.map((r) => ({start: r.start + 0.15, end: r.end - 0.15})).filter((r) => r.end - r.start > 0.1);
  if (ranges.length) await op({type: 'ripple_delete_many', ranges, reason: 'silence'});
}
const captions = (language: string) => {
  const p = get().project!;
  return api('POST', '/api/transcribe', {agent: 'you', project: p.id, language});
};

/** Cursor-only demo: six agents "look at" lanes and panels for ~40 s (presence only, nothing is edited). */
function agentsDemo(project: string) {
  const plan: [string, string, number, string][][] = [
    [['caps-01', 'caption', 2, 'checking caption timing'], ['caps-01', 'caption', 9, 'proofreading words'], ['caps-01', 'captionStyle', 0, 'highlight colour'], ['caps-01', 'caption', 18, 'line breaks']],
    [['zoom-01', 'zoom', 1, 'hook punch-in'], ['zoom-01', 'main', 12, 'looking for emphasis'], ['zoom-01', 'zoom', 22, 'final punch']],
    [['gfx-01', 'overlay', 4, 'post card timing'], ['gfx-01', 'overlay', 8, 'icon badges sync'], ['gfx-01', 'preview', 0, 'safe-zone check'], ['gfx-01', 'overlay', 17, 'growth chart']],
    [['grade-01', 'color', 0, 'skin tones'], ['grade-01', 'grade', 6, 'warm LUT 35%'], ['grade-01', 'color', 0, 'contrast']],
    [['mix-01', 'voice', 3, 'voice level −16'], ['mix-01', 'audio', 10, 'ducking music'], ['mix-01', 'sfx', 15, 'whoosh timing'], ['mix-01', 'mix', 0, 'loudness −14']],
    [['qa-01', 'preview', 0, 'face never covered'], ['qa-01', 'main', 20, 'cuts inside words?'], ['qa-01', 'caption', 25, 'last caption']],
  ];
  plan.forEach((steps, a) => {
    let at = a * 700;
    for (let round = 0; round < 3; round++)
      for (const [agent, lane, time, text] of steps) {
        setTimeout(() => api('POST', '/api/presence', {project, agent, text, at: {time, lane}}).catch(() => undefined), at);
        at += 2600 + ((a * 977 + at) % 1500);
      }
  });
}

export function MenuBar() {
  const [open, setOpen] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const follow = useStore((s) => s.follow);
  const snap = useStore((s) => s.snap);
  const dock = useStore((s) => s.dock);
  const view = useStore((s) => s.view);
  const inMark = useStore((s) => s.inMark);
  const outMark = useStore((s) => s.outMark);
  const hasRange = inMark !== null && outMark !== null && outMark > inMark;
  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(null);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, []);
  const t = () => get().time;
  const MENUS: Record<string, Item[]> = {
    File: [
      {label: 'New project…', run: async () => {
        const name = prompt('Project name', 'New project');
        if (name) await api('POST', '/api/projects', {name});
      }},
      {label: 'Import media…', run: () => (document.querySelector('.import input') as HTMLInputElement | null)?.focus()},
      '-',
      {label: 'Export video', keys: '⌘E', run: () => click('[data-export]')},
      {label: 'Thumbnail, chapters, SRT, batch…', run: () => click('[data-more]')},
      {label: 'Download subtitles (.srt)', run: () => window.open(`/api/captions/srt?project=${get().project!.id}`)},
    ],
    Edit: [
      {label: 'Undo', keys: '⌘Z', run: () => undo()},
      {label: 'Redo', keys: '⇧⌘Z', run: () => redo()},
      '-',
      {label: 'Split at playhead', keys: 'S', run: () => op({type: 'split_at', time: t()})},
      {label: 'Mark In', keys: 'I', run: () => set({inMark: t()})},
      {label: 'Mark Out', keys: 'O', run: () => set({outMark: t()})},
      {label: 'Ripple delete In → Out', keys: 'X', disabled: !hasRange, run: () => (op({type: 'ripple_delete', start: inMark!, end: outMark!, reason: 'manual'}), set({inMark: null, outMark: null}))},
      {label: 'Add marker', keys: 'M', run: () => {
        const label = prompt('Marker label');
        if (label) op({type: 'add_marker', time: t(), label});
      }},
      {label: 'Add chapter', run: () => op({type: 'add_marker', time: t(), label: 'Chapter', kind: 'chapter'})},
      '-',
      {label: 'Snap', on: snap, run: () => set({snap: !snap})},
    ],
    Clip: [
      {label: 'Remove silences', run: removeSilences},
      {label: 'Make reel from In → Out', disabled: !hasRange, run: () => click('[data-reel]')},
      '-',
      {label: 'Zoom at playhead', run: () => op({type: 'add_zoom', start: t(), end: t() + 4, x: 0.5, y: 0.4, scale: 1.6})},
      {label: 'Punch zoom', run: () => op({type: 'add_zoom', start: t(), end: t() + 0.7, x: 0.5, y: 0.4, scale: 1.3})},
      '-',
      {label: 'Effects & transitions', run: () => openTab('library')},
      {label: 'Graphics (titles, stat card, comment…)', run: () => openTab('inspect')},
    ],
    Color: [
      {label: 'Colour panel', run: () => openTab('color')},
      {label: 'Sony S-Log3 → Rec.709', run: () => op({type: 'set_lut', lut: {id: 'slog3-rec709', intensity: 1}})},
      {label: 'Cinematic look', run: () => op({type: 'apply_preset', name: 'cinematic'})},
      {label: 'Reset grade', run: () => op({type: 'reset_color'})},
    ],
    Captions: [
      {label: 'Auto captions (detect language)', run: () => captions('auto')},
      {label: 'Bangla captions', run: () => captions('bn')},
      {label: 'English captions', run: () => captions('en')},
      '-',
      {label: 'Caption styles', run: () => openTab('captions')},
      {label: 'Transcript editing', run: () => openTab('transcript')},
    ],
    Audio: [
      {label: 'Enhance voice · music · SFX', run: () => openTab('library')},
      {label: 'Loudness meters', run: () => setDock(true)},
    ],
    Agents: [
      {label: 'Follow agents', on: follow, run: () => set({follow: !follow})},
      {label: 'Run QA check', run: () => click('[data-qa]')},
      {label: 'Brand kit', run: () => openTab('brand')},
      '-',
      {label: 'Watch agents demo (40 s, no edits)', run: () => agentsDemo(get().project!.id)},
    ],
    View: [
      {label: 'Editor workspace', on: get().workspace !== 'storyboard', run: () => setWorkspace('editor')},
      {label: 'Storyboard workspace (motion graphics)', on: get().workspace === 'storyboard', run: () => setWorkspace('storyboard')},
      '-',
      {label: 'Scopes & loudness dock', on: dock, run: () => setDock(!dock)},
      {label: 'Program monitor', on: view === 'program', run: () => set({view: 'program'})},
      {label: 'Source monitor', on: view === 'source', run: () => set({view: 'source'})},
      {label: 'Source + program side by side', on: view === 'dual', run: () => set({view: 'dual'})},
      '-',
      {label: 'Maximise preview', keys: '`', run: () => window.dispatchEvent(new KeyboardEvent('keydown', {key: '`'}))},
      {label: 'Reset panel sizes', run: () => {
        try {
          localStorage.removeItem('studio.layout.v1');
        } catch {
          /* ignore */
        }
        location.reload();
      }},
    ],
  };
  return (
    <div className="menubar" ref={ref}>
      {Object.entries(MENUS).map(([name, items]) => (
        <div key={name} className="menubar-item">
          <button className={`menubar-btn ${open === name ? 'open' : ''}`} onMouseDown={() => setOpen(open === name ? null : name)} onMouseEnter={() => open && open !== name && setOpen(name)}>
            {name}
          </button>
          {open === name ? (
            <div className="menubar-drop">
              {items.map((it, i) =>
                it === '-' ? (
                  <div key={i} className="menubar-sep" />
                ) : (
                  <button
                    key={i}
                    disabled={it.disabled}
                    onClick={() => {
                      setOpen(null);
                      Promise.resolve(it.run?.()).catch(() => undefined);
                    }}
                  >
                    <span className="mb-check">{it.on ? <Check size={12} /> : null}</span>
                    <span className="grow">{it.label}</span>
                    {it.keys ? <kbd>{it.keys}</kbd> : null}
                  </button>
                ),
              )}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

// kept for reference only; removed from the menu on 2026-11-21 (it moved cursors without editing anything)
void agentsDemo;
