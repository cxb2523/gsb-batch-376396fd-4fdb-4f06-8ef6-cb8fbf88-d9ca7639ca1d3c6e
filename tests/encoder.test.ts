// The H.264 encoder choice: a configured encoder that cannot encode on this machine falls back to libx264 with one
// line, instead of every export failing (e.g. VideoToolbox inside a macOS virtual machine or CI runner).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {ROOT} from '../server/config.mjs';
import {canEncode} from '../server/encoder';
import {hasFfmpeg} from './lib/server';

const pick = (env: Record<string, string>) =>
  spawnSync(process.execPath, ['--import', 'tsx', '-e', "import('./server/encoder.ts').then((m) => console.log('chosen=' + m.videoEncoder() + ' ' + m.videoCodecArgs('export').join(' ')))"], {cwd: ROOT, encoding: 'utf8', env: {...process.env, ...env}});

test('encoder probe: libx264 works, a made-up encoder does not', {skip: !hasFfmpeg && 'ffmpeg not installed'}, () => {
  assert.equal(canEncode('libx264'), true);
  assert.equal(canEncode('h264_no_such_encoder'), false);
});

test('an encoder that cannot encode here falls back to libx264 with one line', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 60_000}, () => {
  const r = pick({FAST_ENCODER: 'h264_no_such_encoder'});
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /chosen=libx264 -c:v libx264 -preset \w+ -crf 18/);
  assert.match(r.stderr, /^video encoder h264_no_such_encoder does not work on this machine; using libx264 instead[^\n]*\n$/);
  const ok = pick({FAST_ENCODER: 'libx264'});
  assert.match(ok.stdout, /chosen=libx264/);
  assert.equal(ok.stderr, '', 'no warning when the configured encoder works');
});
