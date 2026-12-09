import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {DATA_SUBDIRS, ensureDataDirs, parseEnv, resolveConfig, ROOT} from '../server/config.mjs';

const root = path.join(ROOT, '.cache', 'test-root');

test('defaults: data beside the repo, port 4000, private host', () => {
  const c = resolveConfig({}, {root, platform: 'linux'});
  assert.equal(c.dataDir, path.join(root, 'studio-data'));
  assert.equal(c.port, 4000);
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.internalUrl, 'http://127.0.0.1:4000');
  assert.equal(c.studioUrl, 'http://127.0.0.1:4000');
  assert.equal(c.mediaBase, 'http://127.0.0.1:4000/media');
  assert.equal(c.tmpDir, path.join(root, 'studio-data', 'tmp'));
  assert.equal(c.python, 'python3');
  assert.equal(c.videoEncoder, 'libx264');
  assert.equal(c.storyboardDir, '');
});

test('graphics switch: built-in renderer by default, Remotion only when asked for', () => {
  assert.equal(resolveConfig({}, {root}).graphics, 'builtin');
  assert.equal(resolveConfig({STUDIO_GRAPHICS: 'remotion'}, {root}).graphics, 'remotion');
  assert.equal(resolveConfig({STUDIO_GRAPHICS: 'REMOTION'}, {root}).graphics, 'remotion');
  assert.equal(resolveConfig({STUDIO_GRAPHICS: 'something'}, {root}).graphics, 'builtin');
});

test('platform-specific defaults', () => {
  assert.equal(resolveConfig({}, {root, platform: 'win32'}).python, 'python');
  assert.equal(resolveConfig({}, {root, platform: 'darwin'}).videoEncoder, 'h264_videotoolbox');
});

test('environment overrides; relative paths resolve against the repo root, not the cwd', () => {
  const c = resolveConfig({STUDIO_DATA: 'my-data', PORT: '4100', STUDIO_HOST: '0.0.0.0', PYTHON: '/opt/py', FAST_ENCODER: 'libx265', STORYBOARD_DIR: 'sb'}, {root, platform: 'linux'});
  assert.equal(c.dataDir, path.join(root, 'my-data'));
  assert.equal(c.port, 4100);
  assert.equal(c.host, '0.0.0.0');
  assert.equal(c.internalUrl, 'http://127.0.0.1:4100', 'binding to all interfaces still talks to itself over loopback');
  assert.equal(c.python, '/opt/py');
  assert.equal(c.videoEncoder, 'libx265');
  assert.equal(c.storyboardDir, path.join(root, 'sb'));
  const abs = path.resolve(root, '..', 'elsewhere');
  assert.equal(resolveConfig({STUDIO_DATA: abs}, {root}).dataDir, abs);
});

test('STUDIO_URL wins for the MCP server and loses its trailing slash', () => {
  assert.equal(resolveConfig({STUDIO_URL: 'http://studio.local:9000/'}, {root}).studioUrl, 'http://studio.local:9000');
});

test('a bad port is a clear error, not NaN', () => {
  assert.throws(() => resolveConfig({PORT: 'abc'}, {root}), /PORT must be a port number between 1 and 65535, got "abc"/);
  assert.throws(() => resolveConfig({PORT: '70000'}, {root}), /PORT must be/);
  assert.throws(() => resolveConfig({WEB_PORT: '-1'}, {root}), /WEB_PORT must be/);
});

test('parseEnv handles quotes, export, comments and CRLF', () => {
  const env = parseEnv('# comment\r\nA=1\r\nexport B="two words"\nC=\'x # not a comment\'\nD=val # trailing comment\nnot a line\n');
  assert.deepEqual(env, {A: '1', B: 'two words', C: 'x # not a comment', D: 'val'});
});

test('ensureDataDirs creates every folder the server needs (first run)', () => {
  const dir = path.join(ROOT, '.cache', `test-data-${process.pid}`);
  fs.rmSync(dir, {recursive: true, force: true});
  const c = resolveConfig({STUDIO_DATA: dir}, {root});
  ensureDataDirs(c);
  for (const d of DATA_SUBDIRS) assert.ok(fs.statSync(path.join(dir, d)).isDirectory(), d);
  ensureDataDirs(c); // idempotent
  fs.rmSync(dir, {recursive: true, force: true});
});
