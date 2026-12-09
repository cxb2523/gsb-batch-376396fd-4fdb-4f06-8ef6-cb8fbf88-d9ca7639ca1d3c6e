import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolveConfig} from '../server/config.mjs';
import {checkPrereqs, MIN_NODE, report, versionAtLeast} from '../server/prereqs.mjs';

test('versionAtLeast', () => {
  assert.ok(versionAtLeast('22.12.0', '22.12.0'));
  assert.ok(versionAtLeast('v24.1.0', '22.12.0'));
  assert.ok(versionAtLeast('22.13.0', '22.12.5'));
  assert.ok(!versionAtLeast('22.11.9', '22.12.0'));
  assert.ok(!versionAtLeast('20.19.0', MIN_NODE));
});

test('old Node is a required failure with an install hint', () => {
  const c = checkPrereqs(resolveConfig({}, {platform: 'linux'}), {python: false, nodeVersion: '18.0.0'});
  const node = c.find((x) => x.name === 'Node.js')!;
  assert.equal(node.ok, false);
  assert.equal(node.required, true);
  assert.match(node.detail, /need 22\.12\.0 or newer/);
  assert.ok(node.fix);
});

test('missing ffmpeg gives a readable message with a fix, never a throw', () => {
  const cfg = resolveConfig({FFMPEG: 'definitely-not-ffmpeg-xyz', FFPROBE: 'definitely-not-ffprobe-xyz'});
  const checks = checkPrereqs(cfg, {python: false});
  const ff = checks.find((x) => x.name === 'ffmpeg')!;
  assert.equal(ff.ok, false);
  assert.equal(ff.required, true);
  assert.match(ff.detail, /could not be run/);
  assert.match(ff.fix ?? '', /FFMPEG=/);
  const lines: string[] = [];
  assert.equal(report(checks, (l) => lines.push(l)), false);
  assert.ok(lines.some((l) => l.includes('[FAIL] ffmpeg')));
});

test('missing Python is only a warning (captions fall back to SRT import)', () => {
  const checks = checkPrereqs(resolveConfig({PYTHON: 'definitely-not-python-xyz'}), {python: true});
  const py = checks.find((x) => x.name.startsWith('Python'))!;
  assert.equal(py.ok, false);
  assert.equal(py.required, false);
  assert.match(py.detail, /SRT import still works/);
});

const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error;
test('real ffmpeg on this machine is detected', {skip: !hasFfmpeg && 'ffmpeg not installed'}, () => {
  const checks = checkPrereqs(resolveConfig({}), {python: false});
  assert.equal(checks.find((x) => x.name === 'ffmpeg')?.ok, true);
  assert.equal(checks.find((x) => x.name === 'ffprobe')?.ok, true);
});
