// `npm run example` end to end: generate the clip, start a server, replay examples/first-edit/edit.json through the
// real MCP server, export with the ffmpeg renderer, and check the MP4. Everything goes to ./.cache.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../server/config.mjs';
import {hasFfmpeg} from './lib/server';

test('npm run example produces a real edited video', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 300_000}, () => {
  const out = path.join(ROOT, '.cache', `test-example-${process.pid}`);
  const data = path.join(out, 'data');
  fs.rmSync(out, {recursive: true, force: true});
  try {
    const r = spawnSync(process.execPath, ['--import', 'tsx', path.join(ROOT, 'scripts', 'example.ts'), '--new-server', '--out', out], {cwd: ROOT, encoding: 'utf8', env: {...process.env, STUDIO_DATA: data}});
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /cut 2 pauses/);
    assert.match(r.stdout, /QA: PASS/);
    assert.match(r.stdout, /h264 1920x1080, aac audio, 11\.\d s/);
    for (const f of ['first-edit.mp4', 'frame-4.6s.jpg', 'contact-sheet.jpg']) assert.ok(fs.statSync(path.join(out, f)).size > 10_000, f);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(out, 'first-edit.mp4')], {encoding: 'utf8'});
    assert.ok(Math.abs(Number(probe.stdout) - 11.4) < 0.2, `duration ${probe.stdout}`);
    const project = JSON.parse(fs.readFileSync(path.join(data, 'projects', fs.readdirSync(path.join(data, 'projects')).find((f) => f.endsWith('.json') && fs.readFileSync(path.join(data, 'projects', f), 'utf8').includes('Example: first edit'))!), 'utf8'));
    assert.equal(project.formatVersion, 1);
    assert.equal(project.captions.length, 5);
    assert.equal(project.segments.length, 3);
  } finally {
    fs.rmSync(out, {recursive: true, force: true});
  }
});
