// The HTTP API of the real server: projects, atomic edits, undo/redo, readable errors, the saved project file, and the
// WebSocket that keeps the editor in step with agents. Everything is written to ./.cache.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import WebSocket from 'ws';
import {config, ROOT} from '../server/config.mjs';
import {PROJECT_FORMAT_VERSION, readProject} from '../shared/project-file';
import {freePort, hasFfmpeg, startServer, waitReady} from './lib/server';

test('server API: projects, atomic ops, undo/redo, errors, saved file, live updates, other origins refused', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 180_000}, async () => {
  const data = path.join(ROOT, '.cache', `test-api-${process.pid}`);
  fs.rmSync(data, {recursive: true, force: true});
  fs.mkdirSync(data, {recursive: true});
  const clip = path.join(data, 'clip.mp4');
  const g = spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=4', '-f', 'lavfi', '-i', 'sine=f=300:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]);
  assert.equal(g.status, 0, String(g.stderr));
  const port = await freePort();
  const s = startServer({STUDIO_DATA: data, PORT: String(port), STUDIO_REMOTION: 'off', CHOREO_MS: '0'});
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(base + p, {method, headers: {'content-type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
    return {status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text()};
  };
  const ok = async (method: string, p: string, body?: unknown) => {
    const r = await call(method, p, body);
    assert.equal(r.status, 200, `${method} ${p}: ${JSON.stringify(r.body)}`);
    return r.body;
  };
  let ws: WebSocket | undefined;
  try {
    await waitReady(s);

    // live updates: the editor connects to /ws, gets a hello, then every change
    const messages: {type: string; project?: {id: string; name: string}}[] = [];
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on('message', (m) => messages.push(JSON.parse(String(m))));
    await new Promise((resolve, reject) => (ws!.once('open', resolve), ws!.once('error', reject)));
    const waitFor = async (pred: (m: (typeof messages)[number]) => boolean) => {
      for (let i = 0; i < 100; i++) {
        if (messages.some(pred)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail(`no matching WebSocket message; got ${messages.map((m) => m.type).join(', ')}`);
    };
    await waitFor((m) => m.type === 'hello');

    // projects
    const created = await ok('POST', '/api/projects', {name: 'API test', preset: 'reel'});
    assert.deepEqual([created.width, created.height], [1080, 1920], 'preset applied on create');
    assert.equal(created.formatVersion, PROJECT_FORMAT_VERSION);
    const id: string = created.id;
    const list = await ok('GET', '/api/projects');
    assert.equal(list.currentId, id, 'a new project becomes the open one');
    assert.equal(list.projects.length, 2, 'the first-run project plus this one');
    await waitFor((m) => m.type === 'project' && m.project?.id === id);
    const other = list.projects.find((p: {id: string}) => p.id !== id).id;
    assert.equal((await ok('POST', `/api/projects/${other}/open`)).id, other);
    assert.equal((await ok('GET', '/api/projects')).currentId, other);
    assert.equal((await ok('GET', `/api/project?project=${id}`)).name, 'API test', 'project= selects a project that is not open');

    // import
    const [asset] = await ok('POST', '/api/import', {project: id, paths: [clip], addToTimeline: true});
    assert.equal(asset.kind, 'video');
    assert.ok(Math.abs(asset.duration - 4) < 0.1);
    assert.deepEqual([asset.width, asset.height], [320, 180]);
    const tl = await ok('GET', `/api/timeline?project=${id}`);
    assert.equal(tl.segments.length, 1);
    assert.equal(tl.duration, 4);
    const missing = await call('POST', '/api/import', {project: id, paths: [path.join(data, 'nope.mp4')]});
    assert.equal(missing.status, 400);
    assert.match(missing.body.error, /^file not found: .*nope\.mp4$/);

    // ops: applied, saved to disk in the current format, broadcast
    const r1 = await ok('POST', '/api/op', {project: id, instant: true, agent: 'cut', ops: [{type: 'ripple_delete', start: 1, end: 2}, {type: 'add_overlay', overlay: {type: 'title', start: 0, end: 1, text: 'হ্যালো'}}]});
    assert.equal(r1.results.length, 2);
    assert.ok(r1.results[1].createdId);
    const file = path.join(data, 'projects', `${id}.json`);
    const saved = readProject(JSON.parse(fs.readFileSync(file, 'utf8')));
    assert.equal(saved.formatVersion, PROJECT_FORMAT_VERSION);
    assert.equal(saved.overlays[0].text, 'হ্যালো', 'Bengali text saved as is');
    assert.equal((await ok('GET', `/api/timeline?project=${id}`)).duration, 3);
    await waitFor((m) => m.type === 'project' && m.project?.id === id && (m.project as unknown as {overlays: unknown[]}).overlays?.length === 1);

    // atomic: a batch with one bad op changes nothing and adds no undo step
    const before = fs.readFileSync(file, 'utf8');
    const bad = await call('POST', '/api/op', {project: id, instant: true, ops: [{type: 'set_meta', name: 'should not stick'}, {type: 'add_overlay', overlay: {type: 'sparkles', start: 0, end: 1}}]});
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /^unknown overlay type "sparkles"\. Known: [^\n]+$/);
    const unknown = await call('POST', '/api/op', {project: id, instant: true, ops: [{type: 'make_it_pop'}]});
    assert.equal(unknown.status, 400);
    assert.match(unknown.body.error, /^unknown op type "make_it_pop"/);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'file untouched');
    assert.equal((await ok('GET', `/api/project?project=${id}`)).name, 'API test');

    // undo / redo: one step per batch
    assert.equal((await ok('POST', '/api/undo', {project: id})).ok, true);
    let p = await ok('GET', `/api/project?project=${id}`);
    assert.equal(p.overlays.length, 0);
    assert.equal(p.segments.length, 1, 'the cut and the title were one undo step');
    assert.equal((await ok('POST', '/api/redo', {project: id})).ok, true);
    p = await ok('GET', `/api/project?project=${id}`);
    assert.equal(p.overlays.length, 1);
    assert.equal(p.segments.length, 2);
    assert.equal((await ok('POST', '/api/redo', {project: id})).ok, false, 'nothing more to redo');

    // other web pages: a site the user visits must not read or change anything (CORS and the WebSocket)
    const from = async (origin: string, p: string, method = 'GET') => fetch(base + p, {method, headers: {origin, 'content-type': 'application/json'}, body: method === 'POST' ? JSON.stringify({name: 'x'}) : undefined});
    const evil = await from('https://example.com', '/api/projects');
    assert.equal(evil.status, 403);
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    assert.match((await evil.json()).error, /not allowed/);
    assert.equal((await from('https://example.com', `/media/${asset.id}`)).status, 403, 'media files are not readable cross-origin');
    assert.equal((await from('http://127.0.0.1.example.com:4000', '/api/projects', 'POST')).status, 403, 'a look-alike host is refused');
    for (const ok of ['http://localhost:5173', 'http://127.0.0.1:3000', `http://127.0.0.1:${port}`]) {
      const r = await from(ok, '/api/projects');
      assert.equal(r.status, 200, ok);
      assert.equal(r.headers.get('access-control-allow-origin'), ok);
    }
    // DNS rebinding: a hostile domain resolving to 127.0.0.1 has a matching Host and Origin, but is not an address
    // (fetch cannot set Host, so these use node:http)
    const withHost = (origin: string, host: string) =>
      new Promise<number>((resolve, reject) => {
        const r = http.request({host: '127.0.0.1', port, path: '/api/projects', headers: {origin, host}}, (res) => (res.resume(), resolve(res.statusCode ?? 0)));
        r.on('error', reject);
        r.end();
      });
    assert.equal(await withHost('http://attacker.example:4000', 'attacker.example:4000'), 403, 'DNS rebinding is refused');
    assert.equal(await withHost('http://192.168.1.20:4000', '192.168.1.20:4000'), 200, 'the editor opened by IP address from another machine (STUDIO_HOST=0.0.0.0) works');
    assert.equal(await withHost('http://studio.local:4000', 'studio.local:4000'), 200, 'a .local name works too');
    const wsFrom = (origin: string) =>
      new Promise<string>((resolve) => {
        const w = new WebSocket(`ws://127.0.0.1:${port}/ws`, {origin});
        w.once('open', () => (w.close(), resolve('open')));
        w.once('error', () => resolve('refused'));
      });
    assert.equal(await wsFrom('https://example.com'), 'refused');
    assert.equal(await wsFrom('http://localhost:5173'), 'open');

    // the rest of the API answers
    const nf = await call('GET', '/api/timeline?project=doesnotexist');
    assert.equal(nf.status, 404);
    assert.match(nf.body.error, /project doesnotexist not found/);
    const lib = await ok('GET', '/api/library');
    assert.ok(lib.luts.length >= 9 && lib.sfx.length >= 11, 'generated library: LUTs and sounds');
    assert.ok((await ok('GET', '/api/presets')).length >= 7);
    const caps = await ok('GET', '/api/capabilities');
    assert.equal(caps.remotion.available, false);
    assert.ok(Array.isArray(caps.features) && caps.features.length > 5);
    const plan = await ok('GET', `/api/export/engine?project=${id}`);
    assert.equal(plan.auto, 'ffmpeg');
    assert.deepEqual(plan.ffmpeg.omitted, [], 'nothing in this project needs Remotion');
    const qa = await ok('GET', `/api/qa?project=${id}`);
    assert.ok(Array.isArray(qa.issues) && typeof qa.summary === 'string', 'QA answers with issues and a summary');
    assert.equal((await call('GET', '/api/jobs/nope')).body.error, 'not found');
    assert.equal(fs.readdirSync(path.join(data, 'projects')).filter((f) => f.endsWith('.json')).length, 2);
  } finally {
    ws?.close();
    s.child.kill('SIGTERM');
    await s.exited;
    fs.rmSync(data, {recursive: true, force: true});
  }
});
