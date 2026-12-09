// Frame review notes (2026-11-21). Ideas and flow learned from VideoHub (MIT, github.com/TensaikunYT/Videohub).
// The ffmpeg commands that lay the drawing over the frame and crop the close-up (pictures() below) are adapted from
// VideoHub server/notes.js: Copyright (c) 2026 VideoHub contributors, MIT licence - full notice in THIRD-PARTY.md.
//  • a note is a moment or an In→Out range, a pin and/or a freehand drawing on the frame, and a text
//  • pictures: the rendered frame, the frame with the drawing laid over it, and a close-up of the drawn area
//    (the browser only sends the drawing as a transparent PNG; ffmpeg lays it over the real frame and crops)
//  • the caption being spoken at that moment is stored with the note, so Claude knows the context
//  • status: open → sent (to Claude) → fixed (by Claude, with a reply) → approved | reopened ("still there")
//  • "Send to Claude" writes REVIEW-INBOX.md + a short message to paste; MCP review_notes / resolve_note
import path from 'node:path';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import type {Express} from 'express';
import {customAlphabet} from 'nanoid';
import {fmt} from '../shared/timeline';

export type NoteStatus = 'open' | 'sent' | 'fixed' | 'approved' | 'reopened';
export interface Note {
  id: string;
  projectId: string;
  time: number; // timeline seconds
  t2?: number | null; // end of a range note
  x: number; // pin, 0..1 across the frame
  y: number;
  region?: [number, number, number, number] | null; // drawn area x0,y0,x1,y1 (0..1)
  text: string;
  say?: string | null; // caption spoken at that moment
  status: NoteStatus;
  created: number;
  images: {frame?: string; annotated?: string; crop?: string; end?: string; error?: string};
  resolvedBy?: string;
  resolution?: string;
  resolvedAt?: number;
  history: {at: number; status: NoteStatus; by: string; text?: string}[];
}

const newId = customAlphabet('abcdefghijkmnpqrstuvwxyz23456789', 8);
/** Runs ffmpeg and says whether it worked, keeping the last lines of its complaint for the log. */
const run = (bin: string, args: string[]) =>
  new Promise<{ok: boolean; err: string}>((resolve) => {
    let err = '';
    const p = spawn(bin, args, {stdio: ['ignore', 'ignore', 'pipe']});
    p.stderr?.on('data', (c: Buffer) => {
      err = (err + c.toString()).slice(-2000);
    });
    p.on('close', (code) => resolve({ok: code === 0, err: err.trim()}));
    p.on('error', (e) => resolve({ok: false, err: String((e as Error).message)}));
  });
const lastLine = (s: string) => s.split('\n').filter(Boolean).pop() ?? '';

export function mountNotes(
  app: Express,
  opts: {
    DATA: string;
    broadcast: (m: unknown) => void;
    grab: (projectId: string, time: number) => Promise<Buffer>;
    projectName: (id: string) => string;
    ffmpeg?: string;
    spokenAt?: (projectId: string, t: number, t2?: number | null) => string | null;
  },
) {
  const FF = opts.ffmpeg ?? 'ffmpeg';
  const dir = path.join(opts.DATA, 'notes');
  const imgDir = path.join(dir, 'img');
  fs.mkdirSync(imgDir, {recursive: true});
  const file = (pid: string) => path.join(dir, `${pid}.json`);
  const load = (pid: string): Note[] => {
    try {
      return (JSON.parse(fs.readFileSync(file(pid), 'utf8')) as any[]).map((n) => ({
        ...n,
        status: n.status === 'done' ? 'approved' : n.status, // v1 notes
        images: n.images && typeof n.images === 'object' ? n.images : n.image ? {frame: n.image} : {},
        history: n.history ?? [],
      }));
    } catch {
      return [];
    }
  };
  const projectIds = () => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  const all = () => projectIds().flatMap(load);
  const save = (pid: string, notes: Note[]) => {
    fs.writeFileSync(file(pid), JSON.stringify(notes, null, 1));
    opts.broadcast({type: 'notes', projectId: pid, notes});
    writeInbox();
  };
  const find = (id: string) => {
    for (const pid of projectIds()) {
      const notes = load(pid);
      const n = notes.find((x) => x.id === id);
      if (n) return {pid, notes, n};
    }
    throw new Error('note not found');
  };
  const img = (f?: string) => (f ? path.join(imgDir, f) : undefined);

  // a plain-text inbox Claude can read without any tools
  function writeInbox() {
    const pending = all().filter((n) => n.status === 'sent').sort((a, b) => a.projectId.localeCompare(b.projectId) || a.time - b.time);
    const lines = ['# Review inbox (Studio editor)', '', pending.length ? `${pending.length} note(s) waiting for Claude.` : 'No notes waiting.', ''];
    let last = '';
    for (const n of pending) {
      if (n.projectId !== last) lines.push(`## ${opts.projectName(n.projectId)} (project ${n.projectId})`, ''), (last = n.projectId);
      const when = n.t2 != null ? `${fmt(n.time)}–${fmt(n.t2)}` : fmt(n.time);
      lines.push(`- [${n.id}] at ${when}, point x=${Math.round(n.x * 100)}% y=${Math.round(n.y * 100)}%${n.region ? `, drawn area ${n.region.map((v) => Math.round(v * 100) + '%').join(',')}` : ''}: ${n.text}`);
      if (n.say) lines.push(`  spoken here: “${n.say}”`);
      const lastFix = [...n.history].reverse().findIndex((h) => h.status === 'fixed');
      const reopened = lastFix >= 0 ? [...n.history].reverse().slice(0, lastFix).find((h) => h.status === 'reopened') : undefined;
      if (reopened?.text) lines.push(`  STILL THERE after your last fix: ${reopened.text}`);
      for (const k of ['crop', 'annotated', 'frame', 'end'] as const) if (n.images[k]) lines.push(`  ${k}: ${img(n.images[k])}`);
    }
    lines.push('', 'Fix each note, then POST /api/notes/<id>/resolve {"agent":"<name>","resolution":"what you changed, with numbers"} (MCP: resolve_note).', 'Do not export/render unless the user asks.');
    fs.writeFileSync(path.join(dir, 'REVIEW-INBOX.md'), lines.join('\n'));
  }

  const saveDataUrl = (dataUrl: unknown, f: string) => {
    const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(typeof dataUrl === 'string' ? dataUrl : '');
    if (!m) return false;
    fs.writeFileSync(f, Buffer.from(m[2], 'base64'));
    return true;
  };

  // frame (+ drawing laid over it + close-up of the drawn area), cut after the answer so saving a note stays instant
  async function pictures(pid: string, id: string, t: number, t2: number | null, strokes: unknown, region: Note['region']) {
    const images: Note['images'] = {};
    try {
      fs.writeFileSync(path.join(imgDir, `${id}_frame.jpg`), await opts.grab(pid, t));
      images.frame = `${id}_frame.jpg`;
    } catch (e) {
      // Without this the note is saved with no picture and nothing says why, which looks like a broken feature.
      const why = String((e as Error).message ?? e).split('\n')[0];
      console.warn(`note ${id}: could not render the frame at ${fmt(t)} - the note is saved without a picture (${why})`);
      images.error = why;
      return images;
    }
    if (t2 != null) {
      try {
        fs.writeFileSync(path.join(imgDir, `${id}_end.jpg`), await opts.grab(pid, t2));
        images.end = `${id}_end.jpg`;
      } catch {
        /* optional */
      }
    }
    const st = path.join(imgDir, `${id}_strokes.png`);
    if (saveDataUrl(strokes, st)) {
      const ann = path.join(imgDir, `${id}_ann.jpg`);
      // The drawing comes from the browser at the size of the canvas it was drawn on, so it is scaled to the
      // frame before it is laid over it. `scale=rw:rh` with a reference input is the current way; ffmpeg before
      // 7.1 only has `scale2ref`, which newer ffmpeg still accepts but reports as deprecated. Try the current
      // one, fall back to the old one, and say so in the log if both fail - a silent failure here used to look
      // like the whole review feature was broken.
      const lay = async (filter: string) =>
        run(FF, ['-v', 'error', '-y', '-i', img(images.frame)!, '-i', st, '-filter_complex', filter, '-frames:v', '1', '-q:v', '3', ann]);
      let r = await lay('[0:v]split[base][ref];[1:v][ref]scale=rw:rh[s];[base][s]overlay=format=auto');
      if (!r.ok || !fs.existsSync(ann)) r = await lay('[1:v][0:v]scale2ref[s][f];[f][s]overlay=format=auto');
      if (!r.ok || !fs.existsSync(ann)) {
        console.warn(`note ${id}: could not lay the drawing over the frame (${lastLine(r.err) || 'ffmpeg failed'}); keeping the plain frame`);
        images.error = 'the drawing could not be laid over the frame';
      }
      try {
        fs.unlinkSync(st);
      } catch {
        /* ignore */
      }
      if (fs.existsSync(ann)) {
        images.annotated = `${id}_ann.jpg`;
        if (region) {
          const pad = 0.08, [x0, y0, x1, y1] = region;
          const cx = Math.max(0, x0 - pad), cy = Math.max(0, y0 - pad), cw = Math.min(1, x1 + pad) - cx, ch = Math.min(1, y1 + pad) - cy;
          const crop = path.join(imgDir, `${id}_crop.jpg`);
          const c = await run(FF, ['-v', 'error', '-y', '-i', ann, '-vf', `crop=max(64\\,iw*${cw.toFixed(4)}):max(64\\,ih*${ch.toFixed(4)}):iw*${cx.toFixed(4)}:ih*${cy.toFixed(4)},scale='min(640,iw)':-2`, '-frames:v', '1', '-q:v', '3', crop]);
          if (fs.existsSync(crop)) images.crop = `${id}_crop.jpg`;
          else console.warn(`note ${id}: could not cut the close-up of the drawn area (${lastLine(c.err) || 'ffmpeg failed'})`);
        }
      }
    }
    return images;
  }

  const h = (fn: (req: any) => unknown) => async (req: any, res: any) => {
    try {
      res.json(await fn(req));
    } catch (e: any) {
      res.status(400).json({error: e?.message ?? String(e)});
    }
  };
  const pidOf = (req: any) => String(req.query.project ?? req.body?.project ?? '');

  app.get('/api/notes', h((req) => (req.query.status ? all().filter((n) => n.status === req.query.status) : load(pidOf(req)))));
  app.post('/api/notes', h(async (req) => {
    const pid = pidOf(req);
    if (!pid) throw new Error('project required');
    const time = Number(req.body.time ?? 0);
    const t2 = req.body.t2 != null && Number(req.body.t2) > time ? Number(req.body.t2) : null;
    const region = Array.isArray(req.body.region) && req.body.region.length === 4 ? (req.body.region.map(Number) as Note['region']) : null;
    const n: Note = {
      id: newId(), projectId: pid, time, t2, x: Number(req.body.x ?? 0.5), y: Number(req.body.y ?? 0.5), region,
      text: String(req.body.text ?? '').trim(), say: opts.spokenAt?.(pid, time, t2) ?? null,
      status: 'open', created: Date.now(), images: {}, history: [{at: Date.now(), status: 'open', by: 'you'}],
    };
    if (!n.text) throw new Error('note text is empty');
    const notes = load(pid);
    notes.push(n);
    save(pid, notes);
    // pictures arrive a moment later over the websocket
    void pictures(pid, n.id, time, t2, req.body.strokes, region).then((images) => {
      const cur = load(pid);
      const x = cur.find((y) => y.id === n.id);
      if (x) (x.images = images), save(pid, cur);
    });
    return n;
  }));
  app.post('/api/notes/:id/update', h((req) => {
    const {pid, notes, n} = find(String(req.params.id));
    if (typeof req.body.text === 'string') n.text = req.body.text;
    const st = req.body.status as NoteStatus | undefined;
    if (st && ['open', 'sent', 'fixed', 'approved', 'reopened'].includes(st) && st !== n.status) {
      n.status = st;
      n.history.push({at: Date.now(), status: st, by: String(req.body.by ?? 'you'), ...(req.body.why ? {text: String(req.body.why)} : {})});
    }
    save(pid, notes);
    return n;
  }));
  app.post('/api/notes/:id/delete', h((req) => {
    const {pid, notes, n} = find(String(req.params.id));
    for (const f of Object.values(n.images)) if (f) fs.rmSync(path.join(imgDir, path.basename(f)), {force: true});
    save(pid, notes.filter((x) => x.id !== n.id));
    return {ok: true};
  }));
  // open + "still there" notes go to Claude; returns the short message to paste in the chat
  app.post('/api/notes/send', h((req) => {
    const pid = pidOf(req);
    const notes = load(pid);
    const ids: string[] = [];
    for (const x of notes)
      if (x.status === 'open' || x.status === 'reopened') {
        x.status = 'sent';
        x.history.push({at: Date.now(), status: 'sent', by: 'you'});
        ids.push(x.id);
      }
    save(pid, notes);
    const message = `Fix the Studio review notes: ${ids.length} note(s) in "${opts.projectName(pid)}" (${ids.join(', ')}). Inbox: ${path.join(dir, 'REVIEW-INBOX.md')}`;
    return {sent: ids.length, message, inbox: path.join(dir, 'REVIEW-INBOX.md')};
  }));
  // Claude (any agent) marks a note fixed and says what it changed; the user then approves or sends it back
  app.post('/api/notes/:id/resolve', h((req) => {
    const {pid, notes, n} = find(String(req.params.id));
    n.status = 'fixed';
    n.resolvedBy = String(req.body.agent ?? 'claude');
    n.resolution = String(req.body.resolution ?? '');
    n.resolvedAt = Date.now();
    n.history.push({at: Date.now(), status: 'fixed', by: n.resolvedBy, text: n.resolution});
    save(pid, notes);
    return n;
  }));
  app.use('/notes-img', (req, res, next) => {
    const f = path.join(imgDir, path.basename(req.path));
    if (fs.existsSync(f)) res.sendFile(f, {dotfiles: 'allow'});
    else next();
  });
  writeInbox();
}
