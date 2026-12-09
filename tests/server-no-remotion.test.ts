// The real server with Remotion switched off (STUDIO_REMOTION=off behaves exactly like "not installed"):
// it starts, edits, renders frames and exports with ffmpeg, and answers Remotion / Whisper requests with one plain line.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config, ROOT} from '../server/config.mjs';
import {freePort, hasFfmpeg, startServer, waitReady} from './lib/server';

test('server without Remotion: start, edit, frame, export, clear "unavailable" answers', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 240_000}, async () => {
  const data = path.join(ROOT, '.cache', `test-norem-${process.pid}`);
  fs.rmSync(data, {recursive: true, force: true});
  fs.mkdirSync(data, {recursive: true});
  const clip = path.join(data, 'clip.mp4');
  spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=5', '-f', 'lavfi', '-i', 'sine=f=440:d=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]);
  const port = await freePort();
  const s = startServer({STUDIO_DATA: data, PORT: String(port), STUDIO_REMOTION: 'off', CHOREO_MS: '0'});
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(base + p, {method, headers: {'content-type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
    return {status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer())};
  };
  try {
    await waitReady(s);
    for (let i = 0; i < 100 && !s.output().out.includes('renderer:'); i++) await new Promise((r) => setTimeout(r, 100));
    // the built-in renderer draws the graphics, and the banner says plainly that Remotion is absent. It may also
    // name the optional Lottie engine, so the line is not pinned past that point.
    assert.match(s.output().out, /renderer: ffmpeg \+ built-in graphics/);
    assert.match(s.output().out, /Remotion is not installed|switched off with STUDIO_REMOTION=off/);
    const caps = (await call('GET', '/api/capabilities')).body;
    assert.equal(caps.remotion.available, false);
    assert.match(caps.remotion.reason, /not installed|STUDIO_REMOTION=off/);

    const project = (await call('POST', '/api/projects', {name: 'norem'})).body.id;
    assert.equal((await call('POST', '/api/import', {project, paths: [clip], addToTimeline: true})).status, 200);
    assert.equal((await call('POST', '/api/op', {project, instant: true, ops: [{type: 'ripple_delete', start: 1, end: 2}, {type: 'add_zoom', start: 0.2, end: 1.5, x: 0.5, y: 0.5, scale: 1.4}, {type: 'add_overlay', overlay: {type: 'shape', shape: 'circle', start: 0, end: 2}}]})).status, 200);
    assert.equal((await call('POST', '/api/captions/srt', {project, srt: '1\n00:00:00,500 --> 00:00:01,000\nhi\n'})).body.captions, 1);

    const frame = await call('GET', `/api/frame?project=${project}&time=1&scale=0.5`);
    assert.equal(frame.status, 200);
    assert.ok(Buffer.isBuffer(frame.body) && frame.body[0] === 0xff && frame.body[1] === 0xd8, 'rendered frame is a JPEG');

    const rem = await call('POST', '/api/export', {project, engine: 'remotion'});
    assert.equal(rem.status, 409);
    assert.match(rem.body.error, /^[^\n]+$/);
    assert.match(rem.body.error, /Remotion/);

    if (!caps.whisper.available) {
      const tr = await call('POST', '/api/transcribe', {project});
      assert.equal(tr.status, 409);
      assert.match(tr.body.error, /^[^\n]*SRT[^\n]*$/);
    }

    const out = path.join(data, 'out.mp4');
    const job = (await call('POST', '/api/export', {project, engine: 'auto', output: out})).body;
    assert.equal(job.engine, 'ffmpeg');
    let j = job;
    for (let i = 0; i < 240 && j.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 500));
      j = (await call('GET', `/api/jobs/${job.id}`)).body;
    }
    assert.equal(j.status, 'done', j.error);
    assert.deepEqual(j.omitted, [], 'nothing is left out: the shape and the captions are drawn by the built-in renderer');
    const dur = Number(JSON.parse(spawnSync(config.ffprobe, ['-v', 'error', '-show_format', '-of', 'json', out], {encoding: 'utf8'}).stdout).format.duration);
    assert.ok(Math.abs(dur - 4) < 0.2, `exported ${dur}s, expected 4s`);
  } finally {
    s.child.kill('SIGTERM');
    await s.exited;
    fs.rmSync(data, {recursive: true, force: true});
  }
});
