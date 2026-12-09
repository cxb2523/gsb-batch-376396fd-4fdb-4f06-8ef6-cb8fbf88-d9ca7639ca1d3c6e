import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PRESETS} from '../shared/presets';
import {emptyProject} from '../shared/timeline';

test('built-in presets: the generic formats plus exactly two example presets', () => {
  assert.deepEqual(Object.keys(PRESETS).sort(), ['ad', 'cinematic', 'exampleTalkingHead', 'exampleTutorial', 'lecture', 'reel', 'square'].sort());
  const examples = Object.entries(PRESETS).filter(([k]) => k.startsWith('example'));
  assert.equal(examples.length, 2);
  for (const [, p] of examples) {
    assert.match(p.label, /^Example: /);
    assert.match(p.description, /^Example preset\./);
  }
});

test('every preset applies cleanly to a new project', () => {
  for (const [name, preset] of Object.entries(PRESETS)) {
    const p = emptyProject('t', 'Test');
    preset.apply(p);
    assert.ok(p.width > 0 && p.height > 0, name);
    assert.ok(Number.isFinite(p.color.contrast), name);
  }
});

test('example presets set the format they describe', () => {
  const a = emptyProject('a', 'A');
  PRESETS.exampleTalkingHead.apply(a);
  assert.deepEqual([a.width, a.height], [1080, 1920]);
  const b = emptyProject('b', 'B');
  PRESETS.exampleTutorial.apply(b);
  assert.deepEqual([b.width, b.height], [1920, 1080]);
});
