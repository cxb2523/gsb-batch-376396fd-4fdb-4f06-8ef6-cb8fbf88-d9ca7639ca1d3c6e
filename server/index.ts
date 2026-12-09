// Studio server: owns the projects, applies ops, keeps undo history,
// broadcasts every change + agent activity to the editor over WebSocket,
// and exposes the "eyes" (frames, sheets, scopes, transcripts) agents use.
import {config, ensureDataDirs, ROOT} from './config.mjs';
import {checkPrereqs, report} from './prereqs.mjs';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {WebSocketServer, WebSocket} from 'ws';
import {customAlphabet} from 'nanoid';
import type {Activity, Asset, Locus, Project} from '../shared/types';
import {applyOp, type Op} from '../shared/ops';
import {AbortedAnalysis, reframeable, reframes, subjectShots, type SubjectShot} from './reframe';
import {capSrcToTl, emptyProject, layoutSegments, placedCaptions, placedZooms, projectDuration, segSrcToLocal, sourceToTimeline, speedOf, timelineToSource, fmt} from '../shared/timeline';
import {PRESETS} from '../shared/presets';
import {PROJECT_FORMAT_VERSION, readProject} from '../shared/project-file';
import * as media from './media';
import {remotionExport, remotionStill, remotionGraphicsClips, remotionAvailable, needsRemotion, RemotionUnavailable} from './render';
import {Library} from './library';
import {ffmpegRender, ffmpegStill, ffCaps, planFfmpeg, type FfPlan} from './ffrender';
import {capabilities, whisperMissing, whisperStatus} from './capabilities';
import {runQa} from './qa';
import {mountStoryboard, startStoryboard} from './storyboard';
import {describeChange} from './changes';
import {mountNotes} from './notes';

// all paths, ports and programs come from server/config.mjs (environment, .env / .env.local, defaults)
const root = ROOT;
const DATA = config.dataDir;
const PORT = config.port;
const MEDIA_BASE = config.mediaBase;
const PYTHON = config.python;
// scripts/start.mjs already checked; `npm run server` / `npm run dev` check here (required tools only, fast)
if (process.env.STUDIO_CHECKED !== '1') {
  const checks = checkPrereqs(config, {python: false});
  if (!checks.every((c) => c.ok || !c.required)) {
    console.error('Studio cannot start:');
    report(checks, console.error);
    process.exit(1);
  }
}
ensureDataDirs(config); // first run: create the data folder and everything inside it
const library = new Library(DATA);
void library.ensure().then(() => console.log('library ready'));

const newId = customAlphabet('abcdefghijkmnpqrstuvwxyz23456789', 8);

// ---------------------------------------------------------------- state
const projects = new Map<string, Project>();
const history = new Map<string, {past: string[]; future: string[]}>();
const activity: (Activity & {projectId: string})[] = [];
let currentId = '';

for (const f of fs.readdirSync(path.join(DATA, 'projects'))) {
  if (!f.endsWith('.json')) continue;
  try {
    // checks the format version and upgrades files written by older versions (shared/project-file.ts)
    const p = readProject(JSON.parse(fs.readFileSync(path.join(DATA, 'projects', f), 'utf8')), `project file ${f}`);
    projects.set(p.id, p);
  } catch (e) {
    console.warn(`skipping unreadable project file ${f}: ${(e as Error).message}`);
  }
}
if (projects.size === 0) {
  const p = emptyProject(newId(), 'My first project');
  projects.set(p.id, p);
  save(p);
}
currentId = [...projects.values()].sort((a, b) => b.updatedAt - a.updatedAt)[0].id;

function save(p: Project) {
  p.formatVersion = PROJECT_FORMAT_VERSION;
  p.updatedAt = Date.now();
  fs.writeFileSync(path.join(DATA, 'projects', `${p.id}.json`), JSON.stringify(p, null, 1));
}
/**
 * Read a project file this server has not seen yet. Another process (`npm run example`, a script, a
 * second Studio) can write a project while this one is running; without this the editor answers 404
 * for a project that is plainly there on disk, until it is restarted.
 */
function loadProjectFromDisk(id: string): Project | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return undefined;
  const f = path.join(DATA, 'projects', `${id}.json`);
  if (!fs.existsSync(f)) return undefined;
  try {
    const p = readProject(JSON.parse(fs.readFileSync(f, 'utf8')), `project file ${id}.json`);
    projects.set(p.id, p);
    console.log(`picked up project ${p.id} (${p.name}) written by another process`);
    return p;
  } catch (e) {
    console.warn(`cannot read project file ${id}.json: ${(e as Error).message}`);
    return undefined;
  }
}
function getProject(id?: string): Project {
  const p = projects.get(id || currentId) ?? (id ? loadProjectFromDisk(id) : undefined);
  if (!p) throw new HttpError(404, `project ${id} not found`);
  return p;
}
function hist(id: string) {
  if (!history.has(id)) history.set(id, {past: [], future: []});
  return history.get(id)!;
}
function snapshot(p: Project) {
  const h = hist(p.id);
  h.past.push(JSON.stringify(p));
  if (h.past.length > 200) h.past.shift();
  h.future = [];
}
function findAsset(id: string): Asset | undefined {
  for (const p of projects.values()) {
    const a = p.assets.find((x) => x.id === id);
    if (a) return a;
  }
}

class HttpError extends Error {
  constructor(
    public status: number,
    msg: string,
  ) {
    super(msg);
  }
}

// ---------------------------------------------------------------- rendering: ffmpeg always, Remotion when installed
const ffOpts = () => ({dataDir: DATA, lutDir: library.lutDir, caps: ffCaps(remotionAvailable()), gfx: gfxClips});
function gfxClips(p: Project, dir: string, items: {a: number; b: number}[], from: number, to: number, onProgress: (k: number) => void) {
  return remotionGraphicsClips(p, MEDIA_BASE, dir, items, from, to, onProgress);
}
let remotionStillBroken = false;
/** The frame at `time` as the viewer will see it. Remotion when installed (falls back to ffmpeg if it fails), else ffmpeg. */
async function still(p: Project, time: number, scale = 0.5): Promise<Buffer> {
  if (remotionAvailable() && !remotionStillBroken) {
    try {
      return await remotionStill(p, MEDIA_BASE, time, scale);
    } catch (e) {
      // e.g. the headless browser cannot start: keep the agents' eyes working with the ffmpeg renderer
      console.warn(`Remotion still failed, using the ffmpeg renderer for frames from now on: ${String((e as Error).message).split('\n')[0]}`);
      remotionStillBroken = true;
    }
  }
  const o = ffOpts();
  // stills must be quick: no Remotion graphics pass inside the ffmpeg still
  return ffmpegStill(p, time, scale, {...o, caps: {...o.caps, remotion: false}, gfx: undefined});
}

// ---------------------------------------------------------------- realtime
const sockets = new Set<WebSocket>();
// ---- edit choreography (2026-11-14): before an AGENT's edit lands, every editor is told what is being dragged
// where; the cursor flies to the source (GFX chip, SFX list, captions panel…), grabs it, carries a ghost to the
// exact timeline slot and drops it — and only then the server applies the edit, so the item appears on the drop.
const CHOREO_MS = Number(process.env.CHOREO_MS ?? 1150);
type Choreo = {kind: string; label: string; to: {time: number; lane: string}};
function choreoOf(p: Project, op: Op): Choreo | null {
  const o = op as Record<string, any>;
  const ovLane = (t?: string) => (t === 'broll' || t === 'image' ? 'broll' : 'overlay');
  switch (o.type) {
    case 'add_overlay':
      return {kind: `gfx:${o.overlay.type}`, label: String(o.overlay.text ?? o.overlay.shape ?? o.overlay.type).split('\n')[0].replace(/\*/g, '').slice(0, 28), to: {time: o.overlay.start ?? 0, lane: ovLane(o.overlay.type)}};
    case 'update_overlay': {
      const ov = p.overlays.find((x) => x.id === o.id);
      if (!ov) return null;
      const moved = o.patch && ('x' in o.patch || 'y' in o.patch);
      return {kind: moved ? 'move' : 'tweak', label: String(ov.text ?? ov.type).split('\n')[0].replace(/\*/g, '').slice(0, 28), to: {time: ov.start, lane: moved ? 'preview' : ovLane(ov.type)}};
    }
    case 'delete_overlay': {
      const ov = p.overlays.find((x) => x.id === o.id);
      return ov ? {kind: 'remove', label: String(ov.text ?? ov.type).split('\n')[0].slice(0, 28), to: {time: ov.start, lane: ovLane(ov.type)}} : null;
    }
    case 'add_zoom':
      return {kind: 'gfx:zoom', label: `zoom ${Number(o.scale ?? 1.3).toFixed(2)}×`, to: {time: o.start ?? 0, lane: 'zoom'}};
    case 'add_audio':
      return {kind: `sfx:${p.assets.find((a) => a.id === o.clip?.assetId)?.name ?? 'audio'}`, label: p.assets.find((a) => a.id === o.clip?.assetId)?.name ?? 'audio', to: {time: o.clip?.start ?? 0, lane: o.clip?.lane === 'sfx' ? 'sfx' : 'audio'}};
    case 'set_captions':
    case 'add_caption':
      return {kind: 'captions', label: o.type === 'set_captions' ? `${o.captions?.length ?? ''} captions` : String(o.text ?? '').slice(0, 24), to: {time: o.start ?? 0, lane: 'caption'}};
    case 'set_caption_style':
      return {kind: 'captions', label: 'caption style', to: {time: 0, lane: 'captionStyle'}};
    case 'ripple_delete':
    case 'keep_range':
      return {kind: 'cut', label: o.reason ?? 'cut', to: {time: o.start ?? 0, lane: 'main'}};
    case 'ripple_delete_many':
      return {kind: 'cut', label: `${o.ranges?.length ?? ''} cuts`, to: {time: o.ranges?.[0]?.start ?? 0, lane: 'main'}};
    case 'split_at':
      return {kind: 'cut', label: 'split', to: {time: o.time ?? 0, lane: 'main'}};
    case 'set_color':
    case 'set_lut':
    case 'reset_color':
      return {kind: 'color', label: o.type === 'set_lut' ? `LUT ${o.lut?.id ?? 'off'}` : 'grade', to: {time: 0, lane: 'color'}};
    case 'set_brand':
      return {kind: 'brand', label: 'brand', to: {time: 0, lane: 'brand'}};
    case 'update_segment':
    case 'add_effect':
      return {kind: o.patch?.transition ? 'transition' : 'effect', label: o.patch?.transition?.type ?? o.effect ?? 'effect', to: {time: 0, lane: 'main'}};
    default:
      return null;
  }
}
async function choreograph(p: Project, ops: Op[], agent: string) {
  if (agent === 'you' || CHOREO_MS <= 0) return;
  const c = ops.map((o) => choreoOf(p, o)).find(Boolean);
  if (!c) return;
  broadcast({type: 'drag', projectId: p.id, agent, ...c, ms: CHOREO_MS});
  await new Promise((r) => setTimeout(r, CHOREO_MS));
}

function broadcast(msg: unknown) {
  const s = JSON.stringify(msg);
  for (const ws of sockets) if (ws.readyState === WebSocket.OPEN) ws.send(s);
}
function log(projectId: string, agent: string, text: string, at?: Locus, details?: Activity['details'], kind: 'edit' | 'look' = 'edit') {
  const a = {id: newId(), agent, text, at, ts: Date.now(), projectId, kind, ...(details?.length ? {details} : {})};
  activity.push(a);
  if (activity.length > 1000) activity.shift();
  broadcast({type: 'activity', activity: a});
  return a;
}
function pushProject(p: Project) {
  broadcast({type: 'project', project: p});
}
function projectList() {
  // Pick up project files another process wrote while this server was running, so the editor's project
  // menu shows them without a restart (see loadProjectFromDisk).
  try {
    for (const f of fs.readdirSync(path.join(DATA, 'projects'))) {
      if (f.endsWith('.json') && !projects.has(f.slice(0, -5))) loadProjectFromDisk(f.slice(0, -5));
    }
  } catch {
    /* the folder is made at boot; if it is unreadable the list below is still correct */
  }
  return [...projects.values()].map((p) => ({id: p.id, name: p.name, updatedAt: p.updatedAt, width: p.width, height: p.height})).sort((a, b) => b.updatedAt - a.updatedAt);
}

// ---------------------------------------------------------------- app
const app = express();
app.use(express.json({limit: '50mb'}));
// Cross-origin requests: only pages served from this machine (the editor itself, the Vite dev server, Remotion's
// bundle server on localhost) may call the API or read media. A web page from anywhere else gets 403, so a site you
// visit while Studio runs cannot read your projects and files or change them. Requests without an Origin header
// (MCP server, scripts, curl) are not affected.
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i;
// The editor opened from another machine (STUDIO_HOST=0.0.0.0) is the same host; that host must be an IP address or a
// .local name, so a hostile domain that resolves to this computer (DNS rebinding) is still refused.
const DIRECT_HOST = /^(\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\]|localhost|[a-z0-9-]+\.local)(?::\d+)?$/i;
const originAllowed = (origin: string | undefined, host: string | undefined) => {
  if (!origin || LOCAL_ORIGIN.test(origin)) return true;
  const h = String(host ?? '').toLowerCase();
  return origin.replace(/^https?:\/\//i, '').toLowerCase() === h && DIRECT_HOST.test(h);
};
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!origin) return next();
  if (!originAllowed(origin, req.headers.host)) {
    res.status(403).json({error: `requests from ${origin} are not allowed: Studio only answers pages served from this computer`});
    return;
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  next();
});

const h =
  (fn: (req: express.Request, res: express.Response) => Promise<unknown> | unknown) =>
  async (req: express.Request, res: express.Response) => {
    try {
      const out = await fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (e: any) {
      const status = e instanceof HttpError || e instanceof RemotionUnavailable ? e.status : 400;
      if (!res.headersSent) res.status(status).json({error: e.message ?? String(e)});
    }
  };
const num = (v: unknown, d?: number) => (v === undefined || v === '' ? d : Number(v));
const pid = (req: express.Request) => (req.query.project as string) || (req.body?.project as string) || undefined;
const agentOf = (req: express.Request) => String(req.body?.agent ?? req.query.agent ?? 'you');

// projects
app.get('/api/projects', h(() => ({projects: projectList(), currentId})));
app.post(
  '/api/projects',
  h((req) => {
    const p = emptyProject(newId(), req.body.name ?? 'Untitled');
    if (req.body.preset) PRESETS[req.body.preset]?.apply(p);
    projects.set(p.id, p);
    save(p);
    currentId = p.id;
    broadcast({type: 'projects', projects: projectList(), currentId});
    pushProject(p);
    return p;
  }),
);
app.post(
  '/api/projects/:id/open',
  h((req) => {
    const p = getProject(String(req.params.id));
    currentId = p.id;
    broadcast({type: 'projects', projects: projectList(), currentId});
    pushProject(p);
    return p;
  }),
);
app.get('/api/project', h((req) => getProject(pid(req))));
// machine load for the editor's status bar (pro UI, 2026-11-14)
app.get('/api/sys', h(async () => {
  const os = await import('node:os');
  const cpus = os.cpus().length || 1;
  return {cpu: Math.min(100, Math.round((os.loadavg()[0] / cpus) * 100)), ramUsedGB: +((os.totalmem() - os.freemem()) / 1e9).toFixed(1), ramTotalGB: +(os.totalmem() / 1e9).toFixed(0)};
}));
app.get('/api/presets', h(() => Object.entries(PRESETS).map(([name, p]) => ({name, label: p.label, description: p.description}))));

// ops
function runOps(p: Project, ops: Op[], agent: string) {
  snapshot(p);
  const results = [];
  const work = structuredClone(p);
  try {
    for (const op of ops) {
      // real change report: diff before/after so the editor shows exactly what moved and by how much
      const before = structuredClone(work);
      const r = applyOp(work, op, newId) as ReturnType<typeof applyOp> & {details?: Activity['details']};
      try {
        r.details = describeChange(before, work);
      } catch {
        r.details = [];
      }
      results.push(r);
    }
  } catch (e) {
    hist(p.id).past.pop();
    throw e;
  }
  Object.assign(p, work);
  save(p);
  pushProject(p);
  for (const r of results) log(p.id, agent, r.summary, r.at, (r as {details?: Activity['details']}).details);
  return results;
}
app.post(
  '/api/op',
  h(async (req) => {
    const p = getProject(pid(req));
    const ops: Op[] = req.body.ops ?? [req.body.op];
    if (!req.body.instant) await choreograph(p, ops, agentOf(req));
    return {results: runOps(p, ops, agentOf(req))};
  }),
);
app.post(
  '/api/undo',
  h((req) => {
    const p = getProject(pid(req));
    const hh = hist(p.id);
    const prev = hh.past.pop();
    if (!prev) return {ok: false, message: 'nothing to undo'};
    hh.future.push(JSON.stringify(p));
    Object.assign(p, JSON.parse(prev));
    save(p);
    pushProject(p);
    log(p.id, agentOf(req), 'undo');
    return {ok: true};
  }),
);
app.post(
  '/api/redo',
  h((req) => {
    const p = getProject(pid(req));
    const hh = hist(p.id);
    const next = hh.future.pop();
    if (!next) return {ok: false, message: 'nothing to redo'};
    hh.past.push(JSON.stringify(p));
    Object.assign(p, JSON.parse(next));
    save(p);
    pushProject(p);
    log(p.id, agentOf(req), 'redo');
    return {ok: true};
  }),
);

// presence & activity (agents announce what they're looking at)
app.post(
  '/api/presence',
  h((req) => {
    const p = getProject(pid(req));
    broadcast({type: 'presence', projectId: p.id, agent: agentOf(req), at: req.body.at as Locus, text: req.body.text});
    if (req.body.text) log(p.id, agentOf(req), req.body.text, req.body.at, undefined, 'look');
    return {ok: true};
  }),
);
app.get('/api/activity', h((req) => activity.filter((a) => a.projectId === getProject(pid(req)).id).slice(-Number(req.query.limit ?? 100))));

// media import
async function importFile(p: Project, file: string, agent: string): Promise<Asset> {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`file not found: ${abs}`);
  const existing = p.assets.find((a) => a.path === abs);
  if (existing) return existing;
  const info = await media.probe(abs);
  const id = newId();
  const asset: Asset = {...info, id};
  if (asset.kind !== 'audio' && asset.kind !== 'lottie') {
    const names = await media.makeThumbs(abs, asset.duration, path.join(DATA, 'thumbs', id), asset.kind === 'image' ? 1 : 8);
    asset.thumbs = names.map((n) => `/thumbs/${id}/${n}`);
  }
  if (asset.hasAudio || asset.kind === 'audio') asset.peaks = await media.makePeaks(abs);
  snapshot(p);
  p.assets.push(asset);
  save(p);
  pushProject(p);
  log(p.id, agent, `imported ${asset.name} (${asset.kind}, ${fmt(asset.duration)})`, {time: 0, lane: 'media'});
  // big footage (4K / high bitrate): build a 720p proxy in the background for smooth editing
  if (asset.kind === 'video' && (asset.height > 1100 || asset.width > 2000) && !config.noProxies) {
    const out = path.join(DATA, 'proxies', `${id}.mp4`);
    log(p.id, 'proxy', `building 720p editing proxy for ${asset.name}…`);
    media
      .makeProxy(abs, out)
      .then(() => {
        for (const pr of projects.values()) for (const a of pr.assets) if (a.path === abs) (a.proxy = out), save(pr), pushProject(pr);
        log(p.id, 'proxy', `proxy ready: ${asset.name} (preview is now smooth; export still uses the original)`);
      })
      .catch((e) => log(p.id, 'proxy', `proxy failed: ${String(e.message).slice(0, 120)}`));
  }
  return asset;
}
app.post(
  '/api/import',
  h(async (req) => {
    const p = getProject(pid(req));
    const paths: string[] = req.body.paths ?? [req.body.path];
    const out: Asset[] = [];
    for (const f of paths) {
      const a = await importFile(p, f, agentOf(req));
      out.push(a);
      if (req.body.addToTimeline && a.kind !== 'audio') {
        runOps(p, [{type: 'insert_segment', assetId: a.id, in: 0, out: a.kind === 'image' ? 5 : a.duration}], agentOf(req));
        if (p.segments.length === 1 && a.kind === 'video' && a.width && a.height) {
          runOps(p, [{type: 'set_meta', width: a.width, height: a.height, fps: Math.round(a.fps) || 25}], agentOf(req));
        }
      }
    }
    return out;
  }),
);
app.post(
  '/api/upload',
  h(async (req) => {
    const p = getProject(pid(req));
    const name = path.basename(String(req.query.name ?? 'upload.bin')).replace(/[^\w.\-ঀ-৿ ]/g, '_');
    const dest = path.join(DATA, 'uploads', `${Date.now()}-${name}`);
    await new Promise<void>((resolve, reject) => {
      const w = fs.createWriteStream(dest);
      req.pipe(w);
      w.on('finish', () => resolve());
      w.on('error', reject);
      req.on('error', reject);
    });
    return importFile(p, dest, agentOf(req));
  }),
);
app.get('/media/:id/clean', (req, res) => {
  const a = findAsset(req.params.id);
  if (!a?.cleanAudio) return res.status(404).end();
  res.sendFile(a.cleanAudio, {acceptRanges: true, dotfiles: 'allow'});
});
// editor preview: serve the proxy when there is one
app.get('/preview/:id/clean', (req, res) => {
  const a = findAsset(req.params.id);
  if (!a?.cleanAudio) return res.status(404).end();
  res.sendFile(a.cleanAudio, {acceptRanges: true, dotfiles: 'allow'});
});
app.get('/preview/:id', (req, res) => {
  const a = findAsset(req.params.id);
  if (!a) return res.status(404).end();
  res.sendFile(a.proxy && fs.existsSync(a.proxy) ? a.proxy : a.path, {acceptRanges: true, dotfiles: 'allow'});
});
app.get('/media/:id', (req, res) => {
  const a = findAsset(req.params.id);
  if (!a) return res.status(404).end();
  res.sendFile(a.path, {acceptRanges: true, dotfiles: 'allow'});
});
app.use('/thumbs', express.static(path.join(DATA, 'thumbs'), {maxAge: '1d'}));
app.use('/output', express.static(path.join(DATA, 'output')));

// ---------------------------------------------------------------- eyes
app.get(
  '/api/frame',
  h(async (req, res) => {
    const p = getProject(pid(req));
    const time = num(req.query.time, 0)!;
    const mode = String(req.query.mode ?? 'render');
    let img: Buffer;
    if (req.query.asset) {
      const a = p.assets.find((x) => x.id === req.query.asset);
      if (!a) throw new Error('asset not found');
      img = await media.grabFrame(a.path, time, num(req.query.width, 960));
    } else if (mode === 'source') {
      const hit = timelineToSource(p, time);
      if (!hit) throw new Error('no footage at that time');
      img = await media.grabFrame(p.assets.find((x) => x.id === hit.segment.assetId)!.path, hit.src, num(req.query.width, 960));
    } else {
      img = await still(p, time, num(req.query.scale, 0.5));
    }
    if (req.query.agent) broadcast({type: 'presence', projectId: p.id, agent: agentOf(req), at: {time, lane: 'preview'}});
    res.type('jpeg').send(img);
  }),
);
app.get(
  '/api/sheet',
  h(async (req, res) => {
    const p = getProject(pid(req));
    const count = Math.min(24, num(req.query.count, 12)!);
    let items: {file: string; t: number; label: string}[] = [];
    if (req.query.asset) {
      const a = p.assets.find((x) => x.id === req.query.asset);
      if (!a) throw new Error('asset not found');
      const s = num(req.query.start, 0)!;
      const e = num(req.query.end, a.duration)!;
      for (let i = 0; i < count; i++) {
        const t = s + ((e - s) * (i + 0.5)) / count;
        items.push({file: a.path, t, label: `src ${fmt(t)}`});
      }
    } else {
      const s = num(req.query.start, 0)!;
      const e = num(req.query.end, projectDuration(p))!;
      for (let i = 0; i < count; i++) {
        const t = s + ((e - s) * (i + 0.5)) / count;
        const hit = timelineToSource(p, t);
        if (!hit) continue;
        items.push({file: p.assets.find((x) => x.id === hit.segment.assetId)!.path, t: hit.src, label: fmt(t)});
      }
    }
    if (!items.length) throw new Error('nothing to show in that range');
    if (req.query.agent) broadcast({type: 'presence', projectId: p.id, agent: agentOf(req), at: {time: num(req.query.start, 0)!, lane: 'preview'}});
    res.type('jpeg').send(await media.contactSheet(items, num(req.query.cols, 4)!));
  }),
);
app.get(
  '/api/scope',
  h(async (req, res) => {
    const p = getProject(pid(req));
    if (req.query.agent) broadcast({type: 'presence', projectId: p.id, agent: agentOf(req), at: {time: num(req.query.time, 0)!, lane: 'color'}});
    const time = num(req.query.time, 0)!;
    const frame = await still(p, time, 0.5);
    res.type('png').send(await media.scope(frame, (req.query.kind as any) ?? 'waveform'));
  }),
);
app.get(
  '/api/transcript',
  h((req) => {
    const p = getProject(pid(req));
    const s = num(req.query.start, 0)!;
    const e = num(req.query.end, Infinity)!;
    return placedCaptions(p)
      .filter((c) => c.end > s && c.start < e)
      .map((c) => ({id: c.id, start: +c.start.toFixed(2), end: +c.end.toFixed(2), text: c.text}));
  }),
);
app.get(
  '/api/words',
  h((req) => {
    const p = getProject(pid(req));
    const s = num(req.query.start, 0)!;
    const e = num(req.query.end, Infinity)!;
    const out: {w: string; start: number; end: number}[] = [];
    for (const c of placedCaptions(p)) {
      if (c.end <= s || c.start >= e) continue;
      const parts = c.words?.length ? c.words : c.text.split(/\s+/).filter(Boolean).map((w, i, arr) => ({w, t0: c.srcStart + ((c.srcEnd - c.srcStart) * i) / arr.length, t1: c.srcStart + ((c.srcEnd - c.srcStart) * (i + 1)) / arr.length}));
      for (const w of parts) {
        const a = Math.max(c.start, capSrcToTl(c, w.t0));
        const b = Math.min(c.end, capSrcToTl(c, w.t1));
        if (b > a && b > s && a < e) out.push({w: w.w, start: +a.toFixed(3), end: +b.toFixed(3)});
      }
    }
    return out;
  }),
);
app.get(
  '/api/timeline',
  h((req) => {
    const p = getProject(pid(req));
    return {
      name: p.name,
      format: `${p.width}x${p.height}@${p.fps}`,
      duration: +projectDuration(p).toFixed(2),
      segments: layoutSegments(p).map((s) => ({id: s.id, asset: p.assets.find((a) => a.id === s.assetId)?.name, assetId: s.assetId, start: +s.start.toFixed(2), end: +s.end.toFixed(2), in: +s.in.toFixed(2), out: +s.out.toFixed(2), volume: s.volume, focus: [s.focusX, s.focusY], transition: s.transition.type, graded: !!s.color, speed: s.speed ?? 1, effects: (s.effects ?? []).map((e) => `${e.type}:${e.amount}#${e.id}`), lut: s.lut})),
      zooms: placedZooms(p).map((z) => ({id: z.id, start: +z.start.toFixed(2), end: +z.end.toFixed(2), x: z.x, y: z.y, scale: z.scale})),
      captions: {count: p.captions.length, style: p.captionStyle},
      overlays: p.overlays.map((o) => ({id: o.id, type: o.type, start: o.start, end: o.end, text: o.text, shape: o.shape, x: o.x, y: o.y, assetId: o.assetId})),
      audio: p.audio.map((a) => ({id: a.id, asset: p.assets.find((x) => x.id === a.assetId)?.name, lane: a.lane ?? 'music', start: a.start, dur: +(a.out - a.in).toFixed(2), volume: a.volume, duck: a.duck})),
      color: p.color,
      lut: p.lut,
      brand: p.brand,
      markers: p.markers,
      assets: p.assets.map((a) => ({id: a.id, name: a.name, kind: a.kind, duration: +a.duration.toFixed(2), size: `${a.width}x${a.height}`, fps: a.fps, audio: a.hasAudio, voiceEnhanced: !!a.cleanAudio})),
    };
  }),
);

// ---------------------------------------------------------------- analysis
app.post(
  '/api/analyze/silences',
  h(async (req) => {
    const p = getProject(pid(req));
    const noise = num(req.body.noiseDb, -35)!;
    const minDur = num(req.body.minDuration, 0.6)!;
    const out: {start: number; end: number}[] = [];
    const done = new Map<string, {start: number; end: number}[]>();
    for (const s of p.segments) {
      const a = p.assets.find((x) => x.id === s.assetId)!;
      if (!a.hasAudio) continue;
      if (!done.has(a.id)) done.set(a.id, await media.detectSilences(a.path, noise, minDur));
    }
    for (const [assetId, sil] of done) for (const r of sil) for (const t of sourceToTimeline(p, assetId, r.start, r.end)) if (t.end - t.start >= minDur * 0.5) out.push({start: +t.start.toFixed(3), end: +t.end.toFixed(3)});
    out.sort((a, b) => a.start - b.start);
    log(p.id, agentOf(req), `found ${out.length} silences (${out.reduce((x, r) => x + r.end - r.start, 0).toFixed(1)}s)`, {time: out[0]?.start ?? 0, lane: 'main'});
    return out;
  }),
);
app.post(
  '/api/analyze/reframe',
  h(async (req, res) => {
    const p = getProject(pid(req));
    const agent = agentOf(req);
    const only = req.body.segmentId as string | undefined;
    // `split` (default true) lets a wide two-person shot become one cut per speaker, which is the only way a 9:16
    // crop can hold both. Turn it off to keep the cuts and only move the frame.
    const split = req.body.split !== false;
    const target = {width: p.width, height: p.height};
    const out: {from: number; to: number; focusX: number; focusY: number; confidence: number; id: string}[] = [];
    const skipped: string[] = [];
    let cuts = 0;

    // Cancelling: the editor closes the request (or a newer run supersedes it) and the signal aborts the decode and
    // the write-back below. The project is only changed at the very end, so a cancelled run leaves it untouched.
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    const stale = () => {
      const a = agentRuns.get(`${p.id}|${agent}`);
      return !!a && a !== ac;
    };
    // a run started now supersedes the previous one for this project: stop its wait promptly (its shared decode is
    // not tied to any caller's signal, so the analysis it already started is still reusable if it finishes)
    agentRuns.get(`${p.id}|${agent}`)?.abort();
    agentRuns.set(`${p.id}|${agent}`, ac);
    const cancelled = () => ac.signal.aborted || stale();
    // a completed or failed run is no longer the "current" one
    const release = () => {
      if (agentRuns.get(`${p.id}|${agent}`) === ac) agentRuns.delete(`${p.id}|${agent}`);
    };
    res.on('finish', release);
    res.on('close', release);

    // Splitting changes the ids, so each clip is handled in two passes: analyse where the subject is, cut where the
    // speaker changes, then look the pieces up again by the source range they ended up with and frame each one.
    // Every asset is analysed once for the whole stretch it covers on the timeline (file + target shape, see
    // server/reframe.ts), so a source referenced by several segments is decoded once, not once per segment.
    const groups = new Map<string, {assetId: string; assetPath: string; duration: number; lo: number; hi: number; segs: {id: string; start: number; end: number; inAt: number; out: number; speed: number; ramp?: {src: number; speed: number}[]}[]}>();
    for (const s of layoutSegments(p).filter((x) => !only || x.id === only)) {
      const a = p.assets.find((x) => x.id === s.assetId);
      if (!a || a.kind !== 'video') continue;
      if (!reframes(p, a)) {
        skipped.push(`${a.name}: already the shape of the frame, nothing is cropped away`);
        continue;
      }
      if (!reframeable(s)) {
        skipped.push(`${a.name} [${fmt(s.in)}–${fmt(s.out)}]: framed by hand, left as it is`);
        continue;
      }
      const g = groups.get(a.id);
      const seg = {id: s.id, start: s.start, end: s.end, inAt: s.in, out: s.out, speed: speedOf(s), ramp: s.ramp};
      if (g) {
        g.lo = Math.min(g.lo, s.in);
        g.hi = Math.max(g.hi, s.out);
        g.segs.push(seg);
      } else groups.set(a.id, {assetId: a.id, assetPath: a.path, duration: a.duration, lo: s.in, hi: s.out, segs: [seg]});
    }
    // a stop during analysis leaves the project untouched, whether asked for by the user or by a newer run
    const guard = () => {
      if (cancelled()) throw new AbortedAnalysis();
    };
    const plan: {assetId: string; shots: SubjectShot[]}[] = [];
    for (const g of groups.values()) {
      const shots = await subjectShots(g.assetPath, g.lo, g.hi, target, undefined, {signal: ac.signal, duration: g.duration});
      guard();
      if (!shots.length) {
        skipped.push(`${p.assets.find((x) => x.id === g.assetId)?.name ?? g.assetId}: could not be read for framing`);
        continue;
      }
      plan.push({assetId: g.assetId, shots});
    }
    // split where the speaker changes: on every segment that covers the change, so each piece belongs to the
    // speaker it shows. Only once the whole plan is known, so a stop leaves the project exactly as it was.
    if (split) {
      const cutOps: Op[] = [];
      for (const g of groups.values()) {
        const pl = plan.find((x) => x.assetId === g.assetId);
        if (pl) for (const seg of g.segs) for (const sh of pl.shots.slice(1)) {
          if (sh.from <= seg.inAt || sh.from >= seg.out) continue;
          const t = seg.start + segSrcToLocal({in: seg.inAt, out: seg.out, speed: seg.speed, ramp: seg.ramp}, sh.from);
          if (t > seg.start + 0.05 && t < seg.end - 0.05) cutOps.push({type: 'split_at', time: +t.toFixed(3)});
        }
      }
      if (cutOps.length) {
        // split from the end backwards, so earlier cut times stay valid
        cutOps.sort((a, b) => (b as {time: number}).time - (a as {time: number}).time);
        runOps(p, cutOps, agent);
        cuts = cutOps.length;
      }
    }
    guard();

    const ops: Op[] = [];
    // with `segmentId`, only that segment's clips are framed (the pieces a split just made of it); otherwise every
    // reframeable clip of the project whose source was analysed
    const onlyAssetId = only ? layoutSegments(p).find((x) => x.id === only)?.assetId : undefined;
    for (const s of layoutSegments(p)) {
      if (only && s.assetId !== onlyAssetId) continue;
      if (!reframeable(s)) continue;
      const shots = plan.find((x) => x.assetId === s.assetId)?.shots;
      if (!shots) continue;
      const mid = (s.in + s.out) / 2;
      const sh = shots.find((x) => mid >= x.from && mid < x.to) ?? shots[0];
      ops.push({type: 'update_segment', id: s.id, patch: {focusX: sh.x, focusY: sh.y, framing: 'auto'}});
      out.push({from: +s.start.toFixed(2), to: +s.end.toFixed(2), focusX: sh.x, focusY: sh.y, confidence: sh.confidence, id: s.id});
    }
    if (ops.length) runOps(p, ops, agent);
    const weak = out.filter((x) => x.confidence < 0.6);
    const note = !out.length
      ? 'nothing needed reframing'
      : weak.length
        ? `${weak.length} of ${out.length} clips are framed with low confidence: look at those frames (view_frame mode=render) before trusting them.`
        : 'every clip is framed on its subject';
    log(p.id, agent, `framed ${out.length} clip${out.length === 1 ? '' : 's'} on the subject${cuts ? `, cutting ${cuts} time${cuts === 1 ? '' : 's'} where the speaker changes` : ''}`, {time: out[0]?.from ?? 0, lane: 'main'});
    return {framed: out.length, cuts, clips: out, skipped, note};
  }),
);
app.post(
  '/api/analyze/scenes',
  h(async (req) => {
    const p = getProject(pid(req));
    const a = p.assets.find((x) => x.id === req.body.assetId);
    if (!a) throw new Error('asset not found');
    return media.detectScenes(a.path, num(req.body.threshold, 0.3));
  }),
);
app.post(
  '/api/analyze/loudness',
  h(async (req) => {
    const p = getProject(pid(req));
    const a = p.assets.find((x) => x.id === req.body.assetId);
    if (!a) throw new Error('asset not found');
    return {lufs: await media.loudness(a.path)};
  }),
);

/** Split whisper segments into short caption lines with word timings. */
function chunkCaptions(segs: {start: number; end: number; text: string; words?: {start: number; end: number; word: string}[]}[], maxWords: number, maxDur: number) {
  const out: {srcStart: number; srcEnd: number; text: string; words?: {t0: number; t1: number; w: string}[]}[] = [];
  for (const s of segs) {
    const words = (s.words ?? []).filter((w) => w.word);
    if (!words.length) {
      out.push({srcStart: s.start, srcEnd: s.end, text: s.text});
      continue;
    }
    let cur: typeof words = [];
    const flush = () => {
      if (!cur.length) return;
      out.push({srcStart: cur[0].start, srcEnd: cur[cur.length - 1].end, text: cur.map((w) => w.word).join(' '), words: cur.map((w) => ({t0: w.start, t1: w.end, w: w.word}))});
      cur = [];
    };
    for (const w of words) {
      if (cur.length && (cur.length >= maxWords || w.end - cur[0].start > maxDur || /[।.!?]$/.test(cur[cur.length - 1].word))) flush();
      cur.push(w);
    }
    flush();
  }
  // close tiny gaps so captions don't flicker
  for (let i = 0; i < out.length - 1; i++) if (out[i + 1].srcStart - out[i].srcEnd < 0.3) out[i].srcEnd = out[i + 1].srcStart;
  return out;
}

app.post(
  '/api/transcribe',
  h(async (req) => {
    const p = getProject(pid(req));
    const a = p.assets.find((x) => x.id === req.body.assetId) ?? p.assets.find((x) => x.id === p.segments[0]?.assetId);
    if (!a) throw new Error('asset not found');
    // no transcription backend: say so in one line and point at SRT import instead of failing deep inside Python
    if (!whisperStatus(true).available) throw new HttpError(409, whisperMissing());
    const agent = agentOf(req);
    log(p.id, agent, `transcribing ${a.name}…`, {time: 0, lane: 'caption'});
    const json = await new Promise<string>((resolve, reject) => {
      const pr = spawn(PYTHON, [path.join(root, 'server', 'transcribe.py'), a.path, req.body.language ?? 'auto', req.body.model ?? config.whisperModel], {
        env: {...process.env, STUDIO_ASR_SCRIPT: config.asrScript, TMPDIR: config.tmpDir, TEMP: config.tmpDir, TMP: config.tmpDir, WHISPER_CLI: config.whisperCli, WHISPER_CPP_MODEL: config.whisperCppModel, FFMPEG: config.ffmpeg, PYTHONIOENCODING: 'utf-8'},
      });
      let out = '';
      let err = '';
      pr.stdout.on('data', (d) => (out += d));
      pr.stderr.on('data', (d) => (err += d));
      pr.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'ENOENT' ? new Error(`Automatic captions need Python with Whisper, but "${PYTHON}" was not found. Install Python and Whisper (see npm run doctor), set PYTHON, or import an SRT file instead.`) : e));
      pr.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error((out || err).slice(-1500)))));
    });
    const result = JSON.parse(json);
    if (result.error) throw new Error(result.error);
    const caps = chunkCaptions(result.segments, num(req.body.maxWords, 6)!, num(req.body.maxDuration, 3)!);
    runOps(p, [{type: 'set_captions', assetId: a.id, captions: caps}], agent);
    return {engine: result.engine, captions: caps.length};
  }),
);
app.post(
  '/api/captions/srt',
  h((req) => {
    const p = getProject(pid(req));
    const assetId = req.body.assetId ?? p.segments[0]?.assetId;
    const toSec = (s: string) => {
      const [hh, mm, rest] = s.trim().replace(',', '.').split(':');
      return Number(hh) * 3600 + Number(mm) * 60 + Number(rest);
    };
    const caps = String(req.body.srt)
      .replace(/\r/g, '')
      .split(/\n\n+/)
      .map((block) => {
        const lines = block.trim().split('\n');
        const i = lines.findIndex((l) => l.includes('-->'));
        if (i < 0) return null;
        const [a, b] = lines[i].split('-->');
        return {srcStart: toSec(a), srcEnd: toSec(b), text: lines.slice(i + 1).join(' ').trim()};
      })
      .filter((x): x is {srcStart: number; srcEnd: number; text: string} => !!x && !!x.text);
    runOps(p, [{type: 'set_captions', assetId, captions: caps}], agentOf(req));
    return {captions: caps.length};
  }),
);
app.get(
  '/api/captions/srt',
  h((req, res) => {
    const p = getProject(pid(req));
    const ts = (t: number) => new Date(t * 1000).toISOString().slice(11, 23).replace('.', ',');
    const srt = placedCaptions(p)
      .map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.text}\n`)
      .join('\n');
    res.type('text/plain; charset=utf-8').send(srt);
  }),
);

// ---------------------------------------------------------------- clipper
app.post(
  '/api/clip',
  h((req) => {
    const src = getProject(pid(req));
    const start = num(req.body.start)!;
    const end = num(req.body.end)!;
    if (!(end > start)) throw new Error('end must be after start');
    const p: Project = structuredClone(src);
    p.id = newId();
    p.name = req.body.name ?? `${src.name} – clip ${fmt(start)}`;
    applyOp(p, {type: 'keep_range', start, end}, newId);
    p.audio = [];
    p.markers = [];
    PRESETS[req.body.preset ?? 'reel']?.apply(p);
    if (req.body.focusX !== undefined) for (const s of p.segments) s.focusX = Number(req.body.focusX);
    projects.set(p.id, p);
    save(p);
    broadcast({type: 'projects', projects: projectList(), currentId});
    log(src.id, agentOf(req), `clipped ${fmt(start)}–${fmt(end)} → “${p.name}”`, {time: start, lane: 'main'});
    return {id: p.id, name: p.name, duration: +projectDuration(p).toFixed(2)};
  }),
);

// ---------------------------------------------------------------- export jobs
interface Job {
  id: string;
  projectId: string;
  status: 'running' | 'done' | 'error';
  progress: number;
  stage: string;
  output?: string;
  url?: string;
  error?: string;
  engine?: Engine;
  /** what the ffmpeg renderer left out / drew in a simpler form */
  omitted?: string[];
  approximated?: string[];
  subtitles?: string;
}
const jobs = new Map<string, Job>();

/**
 * The reframe run in progress for each agent name. Starting a new run aborts the previous one, so a second
 * auto_reframe supersedes the first: the old run's result is never written back to the timeline.
 */
const agentRuns = new Map<string, AbortController>();

type Engine = 'ffmpeg' | 'remotion';
/**
 * Pick the renderer. 'ffmpeg' (alias 'fast') needs only ffmpeg. 'remotion' needs the optional Remotion renderer.
 * 'auto' uses ffmpeg unless it would leave something out or approximate it AND Remotion is installed.
 */
function chooseEngine(p: Project, engine: string): {engine: Engine; plan: FfPlan} {
  const plan = planFfmpeg(p, ffCaps(remotionAvailable()));
  if (engine === 'remotion') {
    if (!remotionAvailable()) throw new RemotionUnavailable(needsRemotion('The "full (Remotion)" export engine'));
    return {engine: 'remotion', plan};
  }
  if (engine === 'ffmpeg' || engine === 'fast') return {engine: 'ffmpeg', plan};
  if (engine !== 'auto') throw new HttpError(400, `unknown engine "${engine}" - use auto, ffmpeg or remotion`);
  return {engine: remotionAvailable() && (plan.omitted.length || plan.approximated.length) ? 'remotion' : 'ffmpeg', plan};
}
async function exportAny(p: Project, opts: {output: string; start?: number; end?: number; normalizeAudio?: boolean; crf?: number; scale?: number}, engine: string, onProgress: (k: number, stage: string) => void): Promise<{engine: Engine; omitted: string[]; approximated: string[]; subtitles?: string}> {
  const c = chooseEngine(p, engine);
  if (c.engine === 'remotion') {
    await remotionExport(p, MEDIA_BASE, {...opts, normalizeAudio: opts.normalizeAudio ?? true}, onProgress);
    return {engine: 'remotion', omitted: [], approximated: []};
  }
  const r = await ffmpegRender(p, {...ffOpts(), output: opts.output, start: opts.start, end: opts.end, scale: opts.scale, normalizeAudio: opts.normalizeAudio ?? true}, onProgress);
  return {engine: 'ffmpeg', omitted: r.omitted, approximated: r.approximated, subtitles: r.subtitles};
}
app.post(
  '/api/export',
  h((req) => {
    const p = getProject(pid(req));
    const snapshotProject = structuredClone(p);
    const safe = p.name.replace(/[^\wঀ-৿\- ]/g, '_').trim() || 'export';
    const output = path.resolve(req.body.output ?? path.join(DATA, 'output', `${safe}-${Date.now()}.mp4`));
    const engineReq = String(req.body.engine ?? 'auto');
    const chosen = chooseEngine(p, engineReq); // throws a one-line 409 when "remotion" is asked for but not installed
    const job: Job = {id: newId(), projectId: p.id, status: 'running', progress: 0, stage: 'starting', output, engine: chosen.engine, ...(chosen.engine === 'ffmpeg' ? {omitted: chosen.plan.omitted, approximated: chosen.plan.approximated} : {})};
    jobs.set(job.id, job);
    const agent = agentOf(req);
    log(p.id, agent, `export started → ${path.basename(output)}`, {time: 0, lane: 'preview'});
    let last = 0;
    exportAny(snapshotProject, {output, start: num(req.body.start), end: num(req.body.end), normalizeAudio: req.body.normalizeAudio ?? true, crf: num(req.body.crf), scale: num(req.body.scale)}, chosen.engine, (progress, stage) => {
      job.progress = progress;
      job.stage = stage;
      if (Date.now() - last > 400 || progress === 1) {
        last = Date.now();
        broadcast({type: 'job', job});
      }
    })
      .then((r) => {
        job.status = 'done';
        job.stage = `done (${r.engine === 'ffmpeg' ? 'ffmpeg' : 'Remotion'} render)`;
        Object.assign(job, {engine: r.engine, omitted: r.omitted, approximated: r.approximated, subtitles: r.subtitles});
        if (output.startsWith(path.join(DATA, 'output'))) job.url = `/output/${encodeURIComponent(path.basename(output))}`;
        broadcast({type: 'job', job});
        const left = r.omitted.length ? ` · left out: ${r.omitted.join('; ')}` : '';
        log(p.id, agent, `export finished: ${path.basename(output)} · ${r.engine === 'ffmpeg' ? 'ffmpeg renderer' : 'Remotion renderer'}${left}`);
      })
      .catch((e) => {
        job.status = 'error';
        job.error = String(e.message ?? e);
        broadcast({type: 'job', job});
        log(p.id, agent, `export failed: ${job.error.slice(0, 200)}`);
      });
    return job;
  }),
);
app.get(
  '/api/qa',
  h(async (req) => {
    const p = getProject(pid(req));
    const agent = agentOf(req);
    if (agent !== 'you') broadcast({type: 'presence', projectId: p.id, agent, at: {time: 0, lane: 'preview'}, text: 'quality check'});
    const r = await runQa(p, {audio: req.query.audio !== '0'});
    save(p);
    log(p.id, agent, `QA: ${r.summary}`, {time: r.issues[0]?.time ?? 0, lane: (r.issues[0]?.lane as never) ?? 'main'});
    return r;
  }),
);
app.get('/api/export/engine', h((req) => {
  const p = getProject(pid(req));
  const plan = planFfmpeg(p, ffCaps(remotionAvailable()));
  const r = capabilities().remotion;
  const auto = chooseEngine(p, 'auto').engine;
  // fast/blockers kept for older clients
  return {auto, ffmpeg: plan, remotion: {available: r.available, reason: r.reason, enable: r.enable}, fast: plan.omitted.length + plan.approximated.length === 0, blockers: [...plan.omitted, ...plan.approximated]};
}));
app.get('/api/capabilities', h(() => capabilities()));
app.get('/api/jobs/:id', h((req) => jobs.get(String(req.params.id)) ?? {error: 'not found'}));

// ---------------------------------------------------------------- library: LUTs, SFX, music
app.use('/library/sfx', express.static(path.join(DATA, 'library', 'sfx')));
app.get('/luts/:file', (req, res) => {
  const f = path.join(library.lutDir, path.basename(String(req.params.file)));
  if (!fs.existsSync(f)) return res.status(404).end();
  res.type('text/plain').sendFile(f, {dotfiles: 'allow'});
});
app.get(
  '/api/library',
  h(() => ({
    luts: library.luts(),
    sfx: library.sfx().map(({file: _f, ...x}) => x),
    effects: ['blur', 'bw', 'sepia', 'grain', 'glow', 'chromatic', 'kenburns', 'shake', 'punch', 'letterbox', 'mirror', 'vhs'],
    transitions: ['none', 'fade', 'dip', 'slide', 'wipe', 'zoom', 'whip', 'flash', 'leak'],
    captionPresets: ['classic', 'karaoke', 'lime', 'stagger', 'minimal', 'box', 'outline', 'kinetic', 'neon', 'lectureBar', 'underline', 'gradient', 'shadow3d', 'reveal', 'bounce', 'duo', 'glass', 'tag', 'focus'],
    shapes: ['arrow', 'circle', 'underline', 'box', 'highlight', 'check', 'cross'],
    overlays: ['title', 'lowerThird', 'text', 'kinetic', 'image', 'broll', 'shape', 'progress', 'counter', 'subscribe', 'lottie', 'stat', 'comment', 'post', 'icons', 'network', 'growth'],
    textAnimations: ['none', 'fade', 'pop', 'slide', 'typewriter', 'words'],
    presets: [...Object.entries(PRESETS).map(([name, p]) => ({name, label: p.label, description: p.description, user: false})), ...userPresets().map((u) => ({name: u.name, label: u.name, description: u.description ?? 'Saved preset', user: true}))],
  })),
);
app.post(
  '/api/luts/import',
  h((req) => library.importLut(path.resolve(String(req.body.path)))),
);
/** Put a library sound (sfx or music bed) on the timeline. */
app.post(
  '/api/sfx/add',
  h(async (req) => {
    const p = getProject(pid(req));
    const item = library.sfx().find((x) => x.id === req.body.id);
    if (!item) throw new Error(`unknown sound ${req.body.id}. Available: ${library.sfx().map((x) => x.id).join(', ')}`);
    const a = await importFile(p, item.file, agentOf(req));
    if (!a.library) {
      a.library = item.category;
      a.name = item.name;
      save(p);
    }
    const start = num(req.body.start, 0)!;
    if (agentOf(req) !== 'you' && CHOREO_MS > 0) {
      broadcast({type: 'drag', projectId: p.id, agent: agentOf(req), kind: `sfx:${item.name}`, label: item.name, to: {time: start, lane: item.category === 'music' ? 'audio' : 'sfx'}, ms: CHOREO_MS});
      await new Promise((r) => setTimeout(r, CHOREO_MS));
    }
    const len = item.category === 'music' ? Math.min(a.duration, Math.max(1, projectDuration(p) - start)) : a.duration;
    return {results: runOps(p, [{type: 'add_audio', clip: {assetId: a.id, start, in: 0, out: len, volume: num(req.body.volume, item.category === 'music' ? 0.25 : 0.8)!, fadeIn: item.category === 'music' ? 1.5 : 0, fadeOut: item.category === 'music' ? 3 : 0, duck: item.category === 'music', lane: item.category === 'music' ? 'music' : 'sfx'}}], agentOf(req))};
  }),
);

// ---------------------------------------------------------------- audio tools
app.post(
  '/api/audio/enhance',
  h(async (req) => {
    const p = getProject(pid(req));
    const ids: string[] = req.body.assetId ? [req.body.assetId] : [...new Set(p.segments.map((s) => s.assetId))];
    const agent = agentOf(req);
    const done: string[] = [];
    for (const id of ids) {
      const a = p.assets.find((x) => x.id === id);
      if (!a || !a.hasAudio) continue;
      log(p.id, agent, `enhancing voice: ${a.name}…`, {time: 0, lane: 'mix'});
      const out = path.join(DATA, 'clean', `${a.id}.wav`);
      if (req.body.off) {
        a.cleanAudio = undefined;
      } else {
        await media.enhanceVoice(a.path, out, num(req.body.strength, 0.5)!);
        a.cleanAudio = out;
        a.lufs = (await media.loudness(out)) ?? undefined;
      }
      done.push(a.name);
    }
    snapshot(p);
    save(p);
    pushProject(p);
    log(p.id, agent, req.body.off ? 'voice enhance off' : `voice enhanced (denoise · de-ess · compress · EQ · −16 LUFS): ${done.join(', ')}`, {time: 0, lane: 'mix'});
    return {enhanced: done};
  }),
);
app.get(
  '/api/loudness',
  h(async (req) => {
    const p = getProject(pid(req));
    if (req.query.agent) broadcast({type: 'presence', projectId: p.id, agent: agentOf(req), at: {time: 0, lane: 'mix'}, text: 'checking loudness'});
    const voice: {asset: string; lufs: number | null; enhanced: boolean}[] = [];
    for (const id of new Set(p.segments.map((s) => s.assetId))) {
      const a = p.assets.find((x) => x.id === id)!;
      if (!a.hasAudio) continue;
      if (a.lufs === undefined || req.query.refresh) a.lufs = (await media.loudness(a.cleanAudio ?? a.path)) ?? undefined;
      voice.push({asset: a.name, lufs: a.lufs ?? null, enhanced: !!a.cleanAudio});
    }
    const music: {asset: string; lufs: number | null; volume: number; lane: string}[] = [];
    for (const c of p.audio) {
      const a = p.assets.find((x) => x.id === c.assetId)!;
      if (a.lufs === undefined) a.lufs = (await media.loudness(a.path)) ?? undefined;
      music.push({asset: a.name, lufs: a.lufs ?? null, volume: c.volume, lane: c.lane ?? 'music'});
    }
    save(p);
    return {voice, music, target: -14, note: 'Export is normalised to −14 LUFS (YouTube / Facebook). Voice should sit ~15–20 LU above music.'};
  }),
);

// ---------------------------------------------------------------- user presets & series templates
interface UserPreset {
  name: string;
  description?: string;
  width?: number;
  height?: number;
  captionStyle?: Project['captionStyle'];
  color?: Project['color'];
  lut?: Project['lut'];
  brand?: Project['brand'];
  overlays?: (Omit<Project['overlays'][number], 'id'> & {anchor?: 'start' | 'end'})[];
  music?: {sfx: string; volume: number};
}
const presetFile = (name: string) => path.join(DATA, 'presets', `${name.replace(/[^\wঀ-৿\- ]/g, '_')}.json`);
function userPresets(): UserPreset[] {
  return fs
    .readdirSync(path.join(DATA, 'presets'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(DATA, 'presets', f), 'utf8')));
}
app.post(
  '/api/user-presets',
  h((req) => {
    const p = getProject(pid(req));
    const inc = req.body.include ?? {format: true, captions: true, color: true, brand: true, graphics: true};
    const dur = projectDuration(p);
    const preset: UserPreset = {name: String(req.body.name), description: req.body.description};
    if (inc.format) Object.assign(preset, {width: p.width, height: p.height});
    if (inc.captions) preset.captionStyle = p.captionStyle;
    if (inc.color) Object.assign(preset, {color: p.color, lut: p.lut});
    if (inc.brand) preset.brand = p.brand;
    if (inc.graphics) {
      // intro graphics keep their time from the start, outro graphics from the end
      preset.overlays = p.overlays
        .filter((o) => ['title', 'lowerThird', 'subscribe', 'progress', 'kinetic', 'text'].includes(o.type) && (o.start < 15 || o.end > dur - 15))
        .map(({id: _id, ...o}) => (o.start < 15 ? {...o, anchor: 'start'} : {...o, start: o.start - dur, end: o.end - dur, anchor: 'end'}));
    }
    fs.writeFileSync(presetFile(preset.name), JSON.stringify(preset, null, 1));
    log(p.id, agentOf(req), `saved preset “${preset.name}”`, {time: 0, lane: 'brand'});
    return preset;
  }),
);
function applyUserPreset(p: Project, name: string) {
  const f = presetFile(name);
  if (!fs.existsSync(f)) throw new Error(`preset ${name} not found`);
  const u = JSON.parse(fs.readFileSync(f, 'utf8')) as UserPreset;
  if (u.width && u.height) Object.assign(p, {width: u.width, height: u.height});
  if (u.captionStyle) p.captionStyle = structuredClone(u.captionStyle);
  if (u.color) p.color = structuredClone(u.color);
  if (u.lut !== undefined) p.lut = u.lut;
  if (u.brand) p.brand = {...u.brand, logoAssetId: p.brand.logoAssetId ?? u.brand.logoAssetId};
  if (u.overlays?.length) {
    const dur = projectDuration(p);
    for (const o of u.overlays) {
      const {anchor, ...rest} = o;
      const shift = anchor === 'end' ? dur : 0;
      p.overlays.push({...rest, id: newId(), start: Math.max(0, rest.start + shift), end: Math.max(0.1, rest.end + shift)});
    }
  }
}
app.post(
  '/api/user-presets/apply',
  h((req) => {
    const p = getProject(pid(req));
    snapshot(p);
    applyUserPreset(p, String(req.body.name));
    save(p);
    pushProject(p);
    log(p.id, agentOf(req), `applied preset “${req.body.name}”`, {time: 0, lane: 'preview'});
    return {ok: true};
  }),
);
app.delete('/api/user-presets/:name', h((req) => (fs.rmSync(presetFile(String(req.params.name)), {force: true}), {ok: true})));

// ---------------------------------------------------------------- chapters & thumbnail
app.get(
  '/api/chapters',
  h((req, res) => {
    const p = getProject(pid(req));
    const ch = p.markers.filter((m) => m.kind === 'chapter').sort((a, b) => a.time - b.time);
    const stamp = (t: number) => {
      const s = Math.floor(t);
      const hh = Math.floor(s / 3600);
      const mm = Math.floor((s % 3600) / 60);
      const ss = s % 60;
      return (hh ? `${hh}:${String(mm).padStart(2, '0')}` : String(mm).padStart(2, '0')) + `:${String(ss).padStart(2, '0')}`;
    };
    if (ch.length && ch[0].time > 0.5) ch.unshift({id: 'intro', time: 0, label: 'Intro', color: '', kind: 'chapter'});
    res.type('text/plain; charset=utf-8').send(ch.map((m) => `${stamp(m.time)} ${m.label}`).join('\n'));
  }),
);
app.post(
  '/api/thumbnail',
  h(async (req) => {
    const src = getProject(pid(req));
    const p: Project = structuredClone(src);
    const time = num(req.body.time, 1)!;
    // thumbnail = the frame + big bold title, no captions/other graphics
    p.captionStyle.enabled = false;
    p.overlays = p.overlays.filter((o) => o.type === 'image');
    const portrait = p.height > p.width;
    const note: string | undefined = undefined;
    if (req.body.title) {
      // kinetic title: drawn by the built-in overlay renderer (or Remotion when it is installed)
      p.overlays.push({id: 'thumb-title', type: 'kinetic', start: Math.max(0, time - 3), end: time + 1, text: String(req.body.title), x: req.body.x ?? (portrait ? 0.5 : 0.3), y: req.body.y ?? (portrait ? 0.25 : 0.45), size: req.body.size ?? (portrait ? 120 : 130), rotation: -3, font: req.body.font ?? 'Anton', color: req.body.color});
    }
    if (req.body.zoom) p.color = {...p.color, contrast: p.color.contrast * 1.08, saturation: p.color.saturation * 1.15};
    const img = await still(p, time, 1);
    const safe = src.name.replace(/[^\wঀ-৿\- ]/g, '_').trim() || 'thumb';
    const file = path.join(DATA, 'output', `${safe}-thumb-${Date.now()}.jpg`);
    fs.writeFileSync(file, img);
    log(src.id, agentOf(req), `thumbnail rendered @ ${fmt(time)}`, {time, lane: 'preview'});
    return {file, url: `/output/${encodeURIComponent(path.basename(file))}`, ...(note ? {note} : {})};
  }),
);

// ---------------------------------------------------------------- batch pipeline (no AI needed)
interface BatchJob {
  id: string;
  status: 'running' | 'done' | 'error';
  items: {file: string; project?: string; status: string; output?: string; error?: string}[];
}
const batches = new Map<string, BatchJob>();
app.post(
  '/api/batch',
  h((req) => {
    const files: string[] = req.body.paths ?? [];
    if (!files.length) throw new Error('paths[] required');
    const steps = {silence: true, transcribe: true, enhance: true, export: true, ...(req.body.steps ?? {})};
    const job: BatchJob = {id: newId(), status: 'running', items: files.map((file) => ({file, status: 'queued'}))};
    batches.set(job.id, job);
    const push = () => broadcast({type: 'batch', job});
    (async () => {
      for (const it of job.items) {
        try {
          it.status = 'importing';
          push();
          const p = emptyProject(newId(), path.basename(it.file).replace(/\.[^.]+$/, ''));
          projects.set(p.id, p);
          save(p);
          it.project = p.id;
          const a = await importFile(p, it.file, 'batch');
          runOps(p, [{type: 'insert_segment', assetId: a.id, in: 0, out: a.duration}, {type: 'set_meta', width: a.width || 1920, height: a.height || 1080, fps: Math.round(a.fps) || 25}], 'batch');
          if (req.body.preset) {
            if (PRESETS[req.body.preset]) runOps(p, [{type: 'apply_preset', name: req.body.preset}], 'batch');
            else applyUserPreset(p, req.body.preset);
          }
          if (steps.enhance && a.hasAudio) {
            it.status = 'enhancing voice';
            push();
            const out = path.join(DATA, 'clean', `${a.id}.wav`);
            await media.enhanceVoice(a.path, out);
            a.cleanAudio = out;
          }
          if (steps.silence && a.hasAudio) {
            it.status = 'cutting silences';
            push();
            const sil = await media.detectSilences(a.path, -35, 0.7);
            const ranges = sil.flatMap((r) => sourceToTimeline(p, a.id, r.start + 0.15, r.end - 0.15)).filter((r) => r.end - r.start > 0.1);
            if (ranges.length) runOps(p, [{type: 'ripple_delete_many', ranges, reason: 'silence'}], 'batch');
          }
          if (steps.transcribe && a.hasAudio) {
            it.status = 'transcribing';
            push();
            try {
              const r = await fetch(`${config.internalUrl}/api/transcribe`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({project: p.id, assetId: a.id, agent: 'batch', language: req.body.language ?? 'auto'})});
              if (!r.ok) it.error = `captions skipped: ${(await r.json()).error}`;
            } catch (e) {
              it.error = `captions skipped: ${(e as Error).message}`;
            }
          }
          save(p);
          if (steps.export) {
            it.status = 'rendering';
            push();
            let out = path.join(req.body.outputDir ?? path.join(DATA, 'output'), `${p.name}.mp4`);
            // an output folder that is the source folder must not overwrite the source (an .mp4 of the same name)
            if (path.resolve(out) === path.resolve(it.file)) out = path.join(path.dirname(out), `${p.name}-edited.mp4`);
            await exportAny(structuredClone(p), {output: out, normalizeAudio: true}, 'auto', (pr, stage) => {
              it.status = `${stage} ${Math.round(pr * 100)}%`;
            });
            it.output = out;
          }
          it.status = 'done';
        } catch (e) {
          it.status = 'error';
          it.error = (e as Error).message;
        }
        push();
      }
      job.status = job.items.every((i) => i.status === 'done') ? 'done' : 'error';
      push();
    })();
    return job;
  }),
);
app.get('/api/batch/:id', h((req) => batches.get(String(req.params.id)) ?? {error: 'not found'}));

// frame review notes (click a frame, write what to change, send to Claude)
mountNotes(app, {
  DATA,
  broadcast,
  grab: (id, t) => still(getProject(id), t, 0.5),
  projectName: (id) => projects.get(id)?.name ?? id,
  ffmpeg: media.FFMPEG,
  spokenAt: (id, t, t2) => {
    const p = projects.get(id);
    if (!p) return null;
    const a = t - 0.3, b = (t2 ?? t) + 0.3;
    const said = placedCaptions(p).filter((c: any) => c.end > a && c.start < b).map((c: any) => String(c.text ?? '').trim()).filter(Boolean);
    return said.length ? said.join(' ').slice(0, 300) : null;
  },
});

// storyboard workspace (the merged Remotion 'Video Studio')
mountStoryboard(app);

// production build of the editor UI
const dist = path.join(root, 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api|media|preview|thumbs|output|luts|library).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html'), {dotfiles: 'allow'}));
}

const server = http.createServer(app);
// the same rule for the editor's live connection (browsers do not apply CORS to WebSockets)
const wss = new WebSocketServer({server, path: '/ws', verifyClient: ({origin, req}: {origin?: string; req: http.IncomingMessage}) => originAllowed(origin, req.headers.host)});
wss.on('connection', (ws) => {
  sockets.add(ws);
  const p = getProject();
  ws.send(JSON.stringify({type: 'hello', projects: projectList(), currentId, project: p, activity: activity.filter((a) => a.projectId === p.id).slice(-200)}));
  ws.on('close', () => sockets.delete(ws));
});
wss.on('error', () => undefined); // the same error reaches the http server handler below
server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} on ${config.host} is already in use (is Studio already running?). Stop the other program or choose another port: put PORT=4100 in a .env file (see .env.example).`);
  else if (e.code === 'EACCES') console.error(`Not allowed to listen on ${config.host}:${PORT}. Choose a port above 1024 with PORT=... in .env.`);
  else console.error(`Studio server could not start: ${e.message}`);
  process.exit(1);
});
server.listen(PORT, config.host, () => {
  console.log(`Studio server on ${config.internalUrl}  (data: ${DATA})`);
  const c = capabilities();
  console.log(`renderer: ${c.renderer}.${c.remotion.available ? '' : ` ${c.remotion.reason}; nothing in an export needs it (to enable it: ${c.remotion.enable})`}${c.graphics.note ? ` ${c.graphics.note}.` : ''}`);
  console.log(`captions: ${c.whisper.available ? `automatic (${c.whisper.engines.join(', ')})` : `SRT import only (${c.whisper.reason})`}; burned in by the built-in renderer`);
  void fsp.mkdir(path.join(DATA, 'output'), {recursive: true});
  void startStoryboard();
});
