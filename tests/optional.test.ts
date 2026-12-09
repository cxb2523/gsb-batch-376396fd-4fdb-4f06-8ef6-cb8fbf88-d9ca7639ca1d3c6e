// Optional components: detection, the feature table, and what the ffmpeg renderer says it will leave out.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../server/config.mjs';
import {featureTableMarkdown, FEATURES, remotionStatus, REMOTION_PACKAGES} from '../server/optional.mjs';
import {planFfmpeg} from '../server/ffrender';
import {emptyProject} from '../shared/timeline';
import type {Project} from '../shared/types';

test('Remotion detection: absent, installed, switched off', () => {
  const root = path.join(ROOT, '.cache', `test-optional-${process.pid}`);
  fs.rmSync(root, {recursive: true, force: true});
  try {
    const absent = remotionStatus({root});
    assert.equal(absent.installed, false);
    assert.equal(absent.available, false);
    assert.match(absent.reason, /not installed/);
    assert.match(absent.enable, /npm run remotion:install/);
    for (const p of REMOTION_PACKAGES) {
      const dir = path.join(root, 'remotion', 'node_modules', p);
      fs.mkdirSync(dir, {recursive: true});
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({name: p, version: '9.9.9'}));
    }
    const on = remotionStatus({root});
    assert.deepEqual([on.installed, on.available, on.version], [true, true, '9.9.9']);
    const off = remotionStatus({root, remotionDisabled: true});
    assert.deepEqual([off.installed, off.available], [true, false]);
    assert.match(off.reason, /STUDIO_REMOTION=off/);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('Remotion is not a dependency of the main install', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const all = {...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies};
  for (const name of Object.keys(all)) assert.ok(name !== 'remotion' && !name.startsWith('@remotion/'), `${name} must live in remotion/package.json`);
  const rem = JSON.parse(fs.readFileSync(path.join(ROOT, 'remotion', 'package.json'), 'utf8'));
  for (const p of REMOTION_PACKAGES) assert.ok(rem.dependencies[p], `${p} pinned in remotion/package.json`);
  // nothing outside remotion/ may import Remotion at module load
  for (const dir of ['server', 'shared', 'web', 'mcp']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir))) {
      if (!/\.(ts|tsx|mjs)$/.test(f)) continue;
      const src = fs.readFileSync(path.join(ROOT, dir, f), 'utf8');
      assert.doesNotMatch(src, /^import[^;]*from '(remotion|@remotion\/[^']+)'/m, `${dir}/${f} imports Remotion`);
      assert.doesNotMatch(src, /^import[^;]*from '\.\.\/remotion\//m, `${dir}/${f} imports remotion/ code`);
    }
  }
});

test('README has the optional-components table, identical to server/optional.mjs', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes(featureTableMarkdown()), 'run: node -e "import(\'./server/optional.mjs\').then(m=>console.log(m.featureTableMarkdown()))" and paste it into README.md');
  assert.ok(FEATURES.some((f) => f.needs === 'remotion'));
  assert.ok(FEATURES.some((f) => f.needs === 'whisper'));
  assert.match(readme, /remotion\.dev\/docs\/license/);
});

function sample(): Project {
  const p = emptyProject('t', 'test');
  p.assets.push({id: 'a', name: 'a.mp4', path: '/x/a.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, fps: 25, hasAudio: true});
  p.segments.push({id: 's1', assetId: 'a', in: 0, out: 5, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: 'none', duration: 0}});
  p.segments.push({id: 's2', assetId: 'a', in: 6, out: 9, volume: 1, focusX: 0.5, focusY: 0.5, transition: {type: 'leak', duration: 0.5}});
  p.overlays.push({id: 'k', type: 'kinetic', start: 1, end: 2, text: 'hey'});
  p.overlays.push({id: 't', type: 'title', start: 0, end: 1, text: 'Title'});
  p.captions.push({id: 'c', assetId: 'a', srcStart: 0, srcEnd: 2, text: 'hello'});
  return p;
}

test('ffmpeg plan without Remotion: graphics and captions by the built-in renderer, only Lottie left out', () => {
  const p = sample();
  p.overlays.push({id: 'l', type: 'lottie', start: 0, end: 1}, {id: 'h', type: 'shape', shape: 'highlight', start: 0, end: 1});
  const plan = planFfmpeg(p, {remotion: false, lottie: false});
  assert.equal(plan.graphics, 'builtin');
  assert.equal(plan.captions, 'burned in');
  assert.deepEqual(plan.omitted, ['1 Lottie animation: Lottie needs the optional Lottie engine (npm run lottie:install) or Remotion']);
  // every transition is ffmpeg's own now: slide, wipe, zoom and whip through xfade, the light leak as its glow
  assert.ok(!plan.approximated.some((x) => /slide|wipe|zoom|whip|leak/.test(x)), `a transition ffmpeg draws is still reported as approximated: ${plan.approximated.join('; ')}`);
  // the glass panel and the highlighter are drawn into the picture now, from the layer under the graphics
  assert.ok(!plan.approximated.some((x) => /highlighter|glass/.test(x)), `still reported as simplified: ${plan.approximated.join('; ')}`);
});

test('ffmpeg plan with Remotion: Lottie is drawn; STUDIO_GRAPHICS=remotion hands all graphics to Remotion', () => {
  const p = sample();
  p.overlays.push({id: 'l', type: 'lottie', start: 0, end: 1});
  const a = planFfmpeg(p, {remotion: true});
  assert.deepEqual(a.omitted, []);
  assert.equal(a.graphics, 'builtin');
  const b = planFfmpeg(p, {remotion: true, graphics: 'remotion'});
  assert.equal(b.graphics, 'remotion');
  const c = planFfmpeg(p, {remotion: false, graphics: 'remotion'});
  assert.equal(c.graphics, 'builtin', 'asked for Remotion but it is not installed: the built-in renderer draws');
});
