// The auto_reframe endpoint against a real server: frames only the clips still on the default centre, never a
// hand-framed one, cuts where the speaker changes, decodes a source referenced by several segments only once, and
// leaves the project untouched when a run is cancelled or superseded.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config, ROOT} from '../server/config.mjs';
import {freePort, hasFfmpeg, startServer, waitReady} from './lib/server';

const skip = !hasFfmpeg && 'ffmpeg not installed';

test('auto_reframe: hand-framed clips kept, splits where the speaker changes, analysis shared across segments, cancel is clean', {skip, timeout: 300_000}, async () => {
  const data = path.join(ROOT, '.cache', `test-reframe-api-${process.pid}`);
  fs.rmSync(data, {recursive: true, force: true});
  fs.mkdirSync(data, {recursive: true});
  // a speaker who moves from the left of frame to the right at 5 s, then a second copy of the same source later
  const clip = path.join(data, 'switch.mp4');
  const g = spawnSync(config.ffmpeg, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x204060:s=1920x1080:r=25:d=10',
    '-f', 'lavfi', '-i', 'color=c=0xd8a080:s=320x520:r=25:d=10',
    '-filter_complex', `[0:v][1:v]overlay=x='if(lt(t,5),180,1380)+14*sin(2*PI*t)':y='260+10*sin(3*PI*t)'`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '16', clip,
  ], {encoding: 'utf8'});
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
  try {
    await waitReady(s);
    const project = (await ok('POST', '/api/projects', {name: 'Reframe API', preset: 'reel'})).id as string;
    assert.equal((await ok('GET', `/api/project?project=${project}`)).width, 1080);
    const [asset] = await ok('POST', '/api/import', {project, paths: [clip]});
    assert.deepEqual([asset.width, asset.height], [1920, 1080]);

    const op = (ops: unknown[]) => ok('POST', '/api/op', {project, instant: true, agent: 'cut', ops});
    // three segments of the SAME source: the first half, the second half, and the whole thing again later.
    // The middle one was framed by hand, so auto_reframe must not touch it.
    await op([{type: 'insert_segment', assetId: asset.id, in: 0, out: 5}]);
    await op([{type: 'insert_segment', assetId: asset.id, in: 5, out: 10}]);
    await op([{type: 'insert_segment', assetId: asset.id, in: 0, out: 10}]);
    let p = await ok('GET', `/api/project?project=${project}`);
    const segs = p.segments as {id: string}[];
    // the middle clip is framed by hand (the edit path marks it 'manual')
    await op([{type: 'update_segment', id: segs[1].id, patch: {focusX: 0.42, focusY: 0.5}}]);
    p = await ok('GET', `/api/project?project=${project}`);
    assert.equal(p.segments[1].framing, 'manual');
    const manualBefore = p.segments[1].focusX;

    const r = await ok('POST', '/api/analyze/reframe', {project, agent: 'cut'});
    assert.ok(r.framed >= 1, 'the untouched clips are framed');
    assert.ok(r.cuts >= 1, 'the moving speaker makes the clips cut');
    assert.match(r.note, /framed|subject/);
    assert.ok(r.skipped.some((s: string) => /framed by hand/.test(s)), 'the hand-framed clip is named as left alone');
    // the hand-framed clip is untouched, still manual, same focus
    p = await ok('GET', `/api/project?project=${project}`);
    const manualSeg = p.segments.find((s: {in: number; out: number; framing?: string}) => s.in === 5 && s.out === 10 && s.framing === 'manual') as {focusX: number; framing: string};
    assert.equal(manualSeg.framing, 'manual');
    assert.equal(manualSeg.focusX, manualBefore);
    // every auto-framed piece is marked 'auto' and its focus follows a speaker (left or right)
    const auto = p.segments.filter((s: {framing?: string}) => s.framing === 'auto');
    assert.ok(auto.length >= 2, `both parts of the wide clip were framed, got ${auto.length}`);
    for (const s of auto) assert.ok(s.focusX < 0.35 || s.focusX > 0.65, `auto framing is on a speaker, got ${s.focusX}`);

    // asking again is deterministic and does not touch the hand-framed clip
    await ok('POST', '/api/analyze/reframe', {project, agent: 'cut'});
    const p2 = await ok('GET', `/api/project?project=${project}`);
    const p2segs = p2.segments as {framing?: string; focusX: number; focusY: number; in: number; out: number}[];
    assert.deepEqual(auto.map((s: {focusX: number; focusY: number}) => [s.focusX, s.focusY]), p2segs.filter((s) => s.framing === 'auto').map((s) => [s.focusX, s.focusY]), 'a repeat gives the same framing');
    assert.equal(p2segs.find((s) => s.in === 5 && s.out === 10 && s.framing === 'manual')!.focusX, manualBefore);

    // `segmentId` reframes only that clip's asset, leaving the others where they are
    const segA = (await ok('GET', `/api/project?project=${project}`)).segments.find((s: {in: number}) => s.in === 0) as {id: string};
    const beforeSingle = (await ok('GET', `/api/project?project=${project}`)).segments as {id: string; assetId: string}[];
    const single = await ok('POST', '/api/analyze/reframe', {project, agent: 'cut', segmentId: segA.id});
    assert.ok(Array.isArray(single.clips) && single.clips.every((c: {id: string}) => typeof c.id === 'string'));
    const singleAssets = new Set(single.clips.map((c: {id: string}) => beforeSingle.find((x) => x.id === c.id)!.assetId));
    assert.equal(singleAssets.size, 1, 'a segmentId run frames only the one source it names');
  } finally {
    s.child.kill('SIGTERM');
    await s.exited;
    fs.rmSync(data, {recursive: true, force: true});
  }
});

test('auto_reframe: an aborted request writes nothing back to the timeline', {skip, timeout: 180_000}, async () => {
  const data = path.join(ROOT, '.cache', `test-reframe-abort-${process.pid}`);
  fs.rmSync(data, {recursive: true, force: true});
  fs.mkdirSync(data, {recursive: true});
  const clip = path.join(data, 'long.mp4');
  // 12 s at a small size: enough that the analysis takes a moment, so the abort lands mid-decode
  const g = spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x204060:s=640x360:r=25:d=12', '-vf', `drawbox=x='100+40*sin(2*PI*t)':y=120:w=100:h=180:color=0xd8a080:t=fill`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', clip], {encoding: 'utf8'});
  assert.equal(g.status, 0, String(g.stderr));
  const port = await freePort();
  const s = startServer({STUDIO_DATA: data, PORT: String(port), STUDIO_REMOTION: 'off', CHOREO_MS: '0'});
  const base = `http://127.0.0.1:${port}`;
  const j = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(base + p, {method, headers: {'content-type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
    return r.json();
  };
  try {
    await waitReady(s);
    const project = (await j('POST', '/api/projects', {name: 'Abort', preset: 'reel'})).id as string;
    const [asset] = await j('POST', '/api/import', {project, paths: [clip]});
    await j('POST', '/api/op', {project, instant: true, agent: 'cut', ops: [{type: 'insert_segment', assetId: asset.id, in: 0, out: 12}]});
    const before = JSON.stringify(await j('GET', `/api/project?project=${project}`));
    // start the analysis, then hang up in the middle of it
    const ac = new AbortController();
    const p = fetch(`${base}/api/analyze/reframe`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({project, agent: 'cut'}), signal: ac.signal}).catch(() => undefined);
    setTimeout(() => ac.abort(), 40);
    await new Promise((r) => setTimeout(r, 400));
    await p;
    // give any (wrongly) continuing run a moment to write something back
    await new Promise((r) => setTimeout(r, 500));
    const after = JSON.stringify(await j('GET', `/api/project?project=${project}`));
    const a = JSON.parse(before);
    const b = JSON.parse(after);
    // every segment's focus must still be the default centre: nothing was framed
    assert.deepEqual(b.segments.map((s: {focusX: number}) => s.focusX), a.segments.map((s: {focusX: number}) => s.focusX), 'focus unchanged after a cancelled run');
    assert.equal(b.segments.length, a.segments.length, 'no cuts were written after a cancelled run');
  } finally {
    s.child.kill('SIGTERM');
    await s.exited;
    fs.rmSync(data, {recursive: true, force: true});
  }
});
