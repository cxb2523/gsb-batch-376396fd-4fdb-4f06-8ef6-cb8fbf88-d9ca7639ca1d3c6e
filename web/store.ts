import {useSyncExternalStore} from 'react';
import type {Activity, Locus, Project} from '../shared/types';
import type {Op} from '../shared/ops';

export interface Cursor {
  agent: string;
  at: Locus;
  text?: string;
  ts: number;
}
export interface Job {
  id: string;
  projectId: string;
  status: 'running' | 'done' | 'error';
  progress: number;
  stage: string;
  url?: string;
  output?: string;
  error?: string;
  engine?: 'ffmpeg' | 'remotion';
  /** what the ffmpeg renderer left out / drew in a simpler form */
  omitted?: string[];
  approximated?: string[];
  subtitles?: string;
}
/** GET /api/capabilities: optional components and the feature table (server/capabilities.ts) */
export interface Caps {
  renderer: string;
  remotion: {available: boolean; installed: boolean; version: string; reason: string; enable: string; licence: string};
  whisper: {available: boolean; engines: string[]; reason: string; enable: string; fallback: string};
  graphics: {by: 'builtin' | 'remotion'; requested: string; note: string};
  lottie: {available: boolean; version?: string; reason: string; enable: string; licence: string};
  features: {feature: string; needs: string; needsLabel: string; available: boolean; without: string; enable: string}[];
}
export type Selection = {kind: 'segment' | 'zoom' | 'caption' | 'overlay' | 'audio' | 'asset'; id: string} | null;
export interface LibraryData {
  luts: {id: string; name: string; description: string; builtIn: boolean}[];
  sfx: {id: string; name: string; category: 'sfx' | 'music'}[];
  effects: string[];
  transitions: string[];
  captionPresets: string[];
  shapes: string[];
  presets: {name: string; label: string; description: string; user: boolean}[];
}

interface State {
  connected: boolean;
  project: Project | null;
  projects: {id: string; name: string; updatedAt: number; width: number; height: number}[];
  currentId: string;
  activity: Activity[];
  cursors: Record<string, Cursor>;
  drags: Record<string, {agent: string; kind: string; label: string; to: Locus; ms: number; ts: number}>; // edit choreography
  job: Job | null;
  time: number;
  playing: boolean;
  selection: Selection;
  pps: number; // timeline pixels per second
  inMark: number | null;
  outMark: number | null;
  error: string | null;
  library: LibraryData | null;
  pulses: {id: string; agent: string; at: Locus; ts: number}[];
  snap: boolean;
  follow: boolean;
  followTab: string | null;
  tabNonce?: number;
  view: 'program' | 'source' | 'dual';
  dock: boolean; // scopes + loudness dock beside the monitor
  batch: any;
  workspace: 'editor' | 'storyboard';
  notes: any[];
  commentMode: boolean;
  tour: any;
  caps: Caps | null;
}

let state: State = {
  connected: false,
  project: null,
  projects: [],
  currentId: '',
  activity: [],
  cursors: {},
  drags: {},
  job: null,
  time: 0,
  playing: false,
  selection: null,
  pps: 40,
  inMark: null,
  outMark: null,
  error: null,
  library: null,
  pulses: [],
  snap: true,
  follow: false,
  followTab: null,
  view: 'program',
  dock: (() => {
    try {
      return localStorage.getItem('studio.dock') !== '0';
    } catch {
      return true;
    }
  })(),
  batch: null,
  notes: [],
  commentMode: false,
  tour: null,
  caps: null,
  workspace: (() => {
    try {
      const q = new URLSearchParams(location.search).get('ws');
      if (q === 'storyboard' || q === 'editor') return q;
      return localStorage.getItem('studio.workspace') === 'storyboard' ? 'storyboard' : 'editor';
    } catch {
      return 'editor';
    }
  })(),
};
const listeners = new Set<() => void>();
export function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = {...state, ...(typeof patch === 'function' ? patch(state) : patch)};
  listeners.forEach((l) => l());
}
export const get = () => state;
export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => sel(state),
  );
}

// ------------------------------------------------------------ server I/O
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {method, headers: {'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = (data as any)?.error ?? String(data);
    set({error: msg});
    setTimeout(() => set({error: null}), 5000);
    throw new Error(msg);
  }
  return data as T;
}
export const op = (...ops: Op[]) => api('POST', '/api/op', {ops, agent: 'you', project: state.currentId});
export const undo = () => api('POST', '/api/undo', {agent: 'you', project: state.currentId});
export const redo = () => api('POST', '/api/redo', {agent: 'you', project: state.currentId});

function touchCursor(agent: string, at: Locus | undefined, text?: string, pulse = false) {
  if (!at || agent === 'you') return;
  const now = Date.now();
  set((s) => ({
    cursors: {...s.cursors, [agent]: {agent, at, text, ts: now}},
    pulses: pulse ? [...s.pulses.filter((p) => now - p.ts < 1500), {id: `${agent}-${now}-${Math.random()}`, agent, at, ts: now}] : s.pulses,
  }));
}

export function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => {
    set({connected: true});
    loadLibrary();
    loadCaps();
    // a new editor build was deployed while this page was open (server restart) → reload to get it
    fetch('/', {cache: 'no-store'})
      .then((r) => r.text())
      .then((html) => {
        const latest = /\/assets\/index-[\w-]+\.js/.exec(html)?.[0];
        const mine = [...document.scripts].map((x) => x.src).find((src) => /\/assets\/index-/.test(src));
        if (latest && mine && !mine.endsWith(latest)) location.reload();
      })
      .catch(() => undefined);
  };
  ws.onclose = () => {
    set({connected: false});
    setTimeout(connect, 1500);
  };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    switch (m.type) {
      case 'hello':
        set({project: m.project, projects: m.projects, currentId: m.currentId, activity: m.activity});
        break;
      case 'projects':
        if (m.currentId !== state.currentId) {
          // project switched (from the UI or by an agent): drop state that belonged to the old one
          set({projects: m.projects, currentId: m.currentId, cursors: {}, selection: null, job: null, activity: [], time: 0, inMark: null, outMark: null});
          fetch(`/api/activity?project=${m.currentId}`)
            .then((r) => r.json())
            .then((activity) => state.currentId === m.currentId && set({activity}));
        } else set({projects: m.projects});
        break;
      case 'project':
        if (m.project.id === state.currentId) set({project: m.project});
        break;
      case 'activity':
        if (m.activity.projectId === state.currentId) {
          set((s) => ({activity: [...s.activity.slice(-300), m.activity]}));
          touchCursor(m.activity.agent, m.activity.at, m.activity.text, true);
          followAgent(m.activity.at);
        }
        break;
      case 'notes':
        if (m.projectId === state.currentId) set({notes: m.notes});
        break;
      case 'presence':
        if (m.projectId === state.currentId) touchCursor(m.agent, m.at, m.text);
        break;
      case 'drag':
        if (m.projectId === state.currentId) {
          set({drags: {...state.drags, [m.agent]: {agent: m.agent, kind: m.kind, label: m.label, to: m.to, ms: m.ms, ts: Date.now()}}});
          const verb = m.kind === 'cut' ? 'cutting' : m.kind === 'remove' ? 'removing' : m.kind === 'move' ? 'moving' : m.kind === 'color' || m.kind === 'brand' || m.kind === 'tweak' ? 'adjusting' : 'placing';
          touchCursor(m.agent, m.to, `${verb} ${m.label}`, false);
        }
        break;
      case 'batch':
        set({batch: m.job});
        break;
      case 'job':
        if (m.job.projectId === state.currentId) set({job: m.job});
        break;
    }
  };
}

export async function openProject(id: string) {
  const p = await api<Project>('POST', `/api/projects/${id}/open`);
  const activity = await api<Activity[]>('GET', `/api/activity?project=${id}`);
  set({project: p, currentId: id, activity, selection: null, time: 0, cursors: {}, job: null});
}

export async function loadCaps() {
  try {
    set({caps: await api<Caps>('GET', '/api/capabilities')});
  } catch {
    /* server not ready */
  }
}

/** Show one line in the toast (used for "unavailable: why / how to enable"). */
export function toast(msg: string, ms = 7000) {
  set({error: msg});
  setTimeout(() => get().error === msg && set({error: null}), ms);
}

/** Overlays the built-in renderer cannot draw by itself (same list as shared/overlay/frame.ts): in exports the optional Lottie engine or Remotion draws them. Everything else is built in. */
export const REMOTION_ONLY = ['lottie'];
/** One line: why a Remotion feature is unavailable and how to enable it; null when Remotion is available. */
export function remotionMissing(what = 'This'): string | null {
  const c = get().caps;
  if (!c || c.remotion.available) return null;
  return `${what} needs the optional Remotion renderer. ${c.remotion.reason}. To enable it: ${c.remotion.enable}.`;
}
/**
 * One line: why a Lottie animation cannot be drawn, and how to enable it; null when it can be.
 * Either engine draws it in an export - the free Lottie engine (Skia's Skottie) or Remotion - so this must not
 * ask for Remotion when the Lottie engine is installed.
 */
export function lottieMissing(): string | null {
  const c = get().caps;
  if (!c || c.lottie?.available || c.remotion.available) return null;
  return `Lottie animations need the optional Lottie engine. ${c.lottie?.reason ?? 'it is not installed'}. To enable it: ${c.lottie?.enable ?? 'npm run lottie:install'}.`;
}

export async function loadLibrary() {
  try {
    set({library: await api<LibraryData>('GET', '/api/library')});
  } catch {
    /* server not ready */
  }
}

/** Follow mode: jump the playhead / inspector tab to wherever agents are editing. */
const TAB_FOR: Record<string, string> = {color: 'color', captionStyle: 'captions', caption: 'captions', mix: 'library', sfx: 'library', audio: 'library', brand: 'brand', overlay: 'inspect', main: 'inspect', zoom: 'inspect', library: 'library'};
let lastFollow = 0;
function followAgent(at?: Locus) {
  if (!state.follow || !at) return;
  const now = Date.now();
  if (now - lastFollow < 700) return; // don't flicker on bursts
  lastFollow = now;
  const tab = TAB_FOR[at.lane];
  if (tab) set({followTab: tab});
  if (['main', 'zoom', 'caption', 'overlay', 'audio', 'sfx', 'preview'].includes(at.lane) && state.project) {
    import('./player').then(({seek}) => seek(Math.max(0, at.time + 0.15)));
  }
}

/** Open an inspector tab from anywhere (menu bar, grade track…), even if it is the same tab as last time. */
export function openTab(tab: string) {
  set({followTab: tab, tabNonce: Date.now()});
}

export function setDock(on: boolean) {
  set({dock: on});
  try {
    localStorage.setItem('studio.dock', on ? '1' : '0');
  } catch {
    /* not remembered */
  }
}
