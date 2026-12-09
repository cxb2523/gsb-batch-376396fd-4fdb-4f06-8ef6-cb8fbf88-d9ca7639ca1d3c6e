// The versioned project-file format (shared/project-file.ts, docs/project-format.md).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../server/config.mjs';
import {PROJECT_FORMAT_VERSION, ProjectFormatError, readProject} from '../shared/project-file';
import {emptyProject} from '../shared/timeline';
import {freePort, hasFfmpeg, startServer, waitReady} from './lib/server';

test('new projects carry the current format version', () => {
  assert.equal(PROJECT_FORMAT_VERSION, 1);
  assert.equal(emptyProject('a', 'A').formatVersion, PROJECT_FORMAT_VERSION);
});

test('a current-format project is read unchanged', () => {
  const p = emptyProject('abc', 'Same');
  const r = readProject(JSON.parse(JSON.stringify(p)));
  assert.deepEqual(r, p);
});

test('format 0 (no version) is upgraded: missing fields are filled in, existing ones are kept', () => {
  const old = {id: 'old1', name: 'Old', width: 1080, height: 1920, fps: 30, segments: [{id: 's'}], captionStyle: {preset: 'neon', size: 80}, brand: {primary: '#123456'}, updatedAt: 5};
  const r = readProject(old);
  assert.equal(r.formatVersion, PROJECT_FORMAT_VERSION);
  assert.equal(r.width, 1080);
  assert.equal(r.segments.length, 1);
  assert.deepEqual(r.overlays, []);
  assert.deepEqual(r.markers, []);
  assert.equal(r.captionStyle.preset, 'neon');
  assert.equal(r.captionStyle.size, 80);
  assert.equal(r.captionStyle.font, emptyProject('x', 'x').captionStyle.font, 'default filled in');
  assert.equal(r.brand.primary, '#123456');
  assert.equal(r.color.contrast, 1);
  assert.equal((old as Record<string, unknown>).formatVersion, undefined, 'input not modified');
});

test('a file from a newer Studio, or something that is not a project, gives one readable error', () => {
  assert.throws(() => readProject({id: 'x', formatVersion: PROJECT_FORMAT_VERSION + 1}), (e: Error) => e instanceof ProjectFormatError && /Update Studio/.test(e.message));
  assert.throws(() => readProject([]), ProjectFormatError);
  assert.throws(() => readProject({name: 'no id'}), /no "id"/);
  assert.throws(() => readProject({id: 'x', formatVersion: '1'}), /invalid formatVersion/);
});

test('the server upgrades an old file on start, writes the version on save, and skips a too-new file', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120_000}, async () => {
  const data = path.join(ROOT, '.cache', `test-format-${process.pid}`);
  fs.rmSync(data, {recursive: true, force: true});
  fs.mkdirSync(path.join(data, 'projects'), {recursive: true});
  fs.writeFileSync(path.join(data, 'projects', 'old1.json'), JSON.stringify({id: 'old1', name: 'Old project', updatedAt: 2}));
  fs.writeFileSync(path.join(data, 'projects', 'new1.json'), JSON.stringify({...emptyProject('new1', 'From the future'), formatVersion: 99}));
  const port = await freePort();
  const s = startServer({STUDIO_DATA: data, PORT: String(port)});
  try {
    await waitReady(s);
    const base = `http://127.0.0.1:${port}`;
    const list = await (await fetch(`${base}/api/projects`)).json();
    assert.deepEqual(list.projects.map((p: {id: string}) => p.id), ['old1']);
    assert.match(s.output().err, /new1\.json.*format 99/);
    const r = await fetch(`${base}/api/op`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({project: 'old1', instant: true, ops: [{type: 'set_meta', name: 'Renamed'}]})});
    assert.equal(r.status, 200, await r.text());
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'projects', 'old1.json'), 'utf8'));
    assert.equal(saved.formatVersion, PROJECT_FORMAT_VERSION);
    assert.equal(saved.name, 'Renamed');
    assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'projects', 'new1.json'), 'utf8')).formatVersion, 99, 'too-new file left alone');
  } finally {
    s.child.kill('SIGTERM');
    await s.exited;
    fs.rmSync(data, {recursive: true, force: true});
  }
});
