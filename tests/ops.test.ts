// The edit operations (shared/ops.ts) and the project file they produce (docs/project-format.md): every op type is
// applied at least once, the timeline stays consistent, and every intermediate project survives a JSON round trip
// through readProject unchanged - i.e. whatever an agent can do is saved in a file Studio can read back.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../server/config.mjs';
import {applyOp, OP_TYPES, OVERLAY_TYPES, type Op} from '../shared/ops';
import {readProject} from '../shared/project-file';
import {emptyProject, mainDuration, placedCaptions, placedZooms} from '../shared/timeline';
import type {Asset, Project} from '../shared/types';

const asset = (id: string, kind: Asset['kind'], duration: number): Asset => ({id, name: `${id}.${kind === 'audio' ? 'wav' : 'mp4'}`, path: `/path/to/${id}`, kind, duration, width: 1920, height: 1080, fps: 25, hasAudio: kind !== 'image'});

function fixture() {
  const p = emptyProject('p1', 'Ops');
  p.assets.push(asset('a', 'video', 10), asset('b', 'video', 6), asset('m', 'audio', 30));
  let n = 0;
  const newId = () => `id${++n}`;
  const used = new Set<string>();
  const run = (op: Op) => {
    used.add(op.type);
    const r = applyOp(p, op, newId);
    assert.ok(r && typeof r.summary === 'string' && r.summary.length > 0, `${op.type} returns a summary`);
    const back = readProject(JSON.parse(JSON.stringify(p)), 'round trip');
    assert.deepEqual(back, JSON.parse(JSON.stringify(p)), `${op.type}: the saved project reads back unchanged`);
    return r;
  };
  return {p, run, used};
}

test('every op type applies, and every resulting project file reads back unchanged', () => {
  const {p, run, used} = fixture();
  const s1 = run({type: 'insert_segment', assetId: 'a', in: 0, out: 10}).createdId!;
  const s2 = run({type: 'insert_segment', assetId: 'b', in: 0, out: 6}).createdId!;
  assert.equal(mainDuration(p), 16);
  run({type: 'move_segment', id: s2, index: 0});
  assert.deepEqual(p.segments.map((s) => s.id), [s2, s1]);
  run({type: 'move_segment', id: s2, index: 1});
  run({type: 'update_segment', id: s1, patch: {volume: 0.8, transition: {type: 'fade', duration: 0.5}}});
  run({type: 'set_meta', name: 'Renamed', width: 1281, height: 721, fps: 30});
  assert.deepEqual([p.name, p.width, p.height, p.fps], ['Renamed', 1282, 722, 30], 'sizes are rounded to even numbers');

  run({type: 'set_captions', assetId: 'a', captions: [{srcStart: 1, srcEnd: 2, text: 'one'}, {srcStart: 5, srcEnd: 6, text: 'বাংলা', words: [{t0: 5, t1: 5.5, w: 'বাংলা'}]}]});
  const cap = run({type: 'add_caption', start: 8, end: 9, text: 'three'});
  assert.equal(p.captions.length, 3);
  const capId = p.captions.find((c) => c.text === 'three')!.id;
  run({type: 'update_caption', id: capId, text: 'THREE'});
  run({type: 'set_caption_style', patch: {preset: 'karaoke', size: 70}});
  const zoom = run({type: 'add_zoom', start: 6, end: 7, x: 0.5, y: 0.4, scale: 1.5}).createdId!;
  run({type: 'update_zoom', id: zoom, patch: {scale: 2}});

  const overlayIds = OVERLAY_TYPES.filter((t) => t !== 'image' && t !== 'broll' && t !== 'lottie').map((type) => run({type: 'add_overlay', overlay: {type, start: 9, end: 11, text: type}}).createdId!);
  run({type: 'add_overlay', overlay: {type: 'broll', start: 1, end: 2, assetId: 'b'}});
  run({type: 'update_overlay', id: overlayIds[0], patch: {text: 'Updated title'}});

  const music = run({type: 'add_audio', clip: {assetId: 'm', start: 0, in: 0, out: 99, volume: 0.3, fadeIn: 1, fadeOut: 1, duck: true, lane: 'music'}}).createdId!;
  assert.equal(p.audio[0].out, 30, 'audio out is clamped to the file');
  run({type: 'update_audio', id: music, patch: {volume: 0.2}});
  run({type: 'set_color', patch: {contrast: 1.2}});
  run({type: 'set_color', segmentId: s1, patch: {saturation: 1.3}});
  run({type: 'set_lut', lut: {id: 'teal-orange', intensity: 0.5}});
  run({type: 'set_lut', lut: null, segmentId: s1});
  run({type: 'set_brand', patch: {primary: '#ff0000'}});
  run({type: 'add_effect', segmentId: s1, effect: 'grain', amount: 0.4});
  const effectId = p.segments.find((s) => s.id === s1)!.effects![0].id;
  run({type: 'update_effect', segmentId: s1, id: effectId, amount: 0.9});
  run({type: 'remove_effect', segmentId: s1, id: effectId});
  const marker = run({type: 'add_marker', time: 3, label: 'Intro', kind: 'chapter'}).createdId!;

  // cutting: overlays after the cut move with it, captions and zooms stay on their footage
  const before = placedCaptions(p).find((c) => c.text === 'বাংলা')!.start;
  run({type: 'ripple_delete', start: 2, end: 3, reason: 'test'});
  assert.equal(mainDuration(p), 15);
  assert.ok(Math.abs(placedCaptions(p).find((c) => c.text === 'বাংলা')!.start - (before - 1)) < 1e-6, 'caption follows its footage');
  assert.equal(p.overlays.find((o) => o.id === overlayIds[0])!.start, 8, 'overlay after the cut moves left');
  run({type: 'ripple_delete_many', ranges: [{start: 0.2, end: 0.4}, {start: 12, end: 12.5}]});
  assert.ok(Math.abs(mainDuration(p) - 14.3) < 1e-6);
  const pieces = p.segments.length;
  const right = run({type: 'split_at', time: 4}).createdId!;
  assert.equal(p.segments.length, pieces + 1);
  assert.ok(Math.abs(mainDuration(p) - 14.3) < 1e-6, 'a split does not change the length');
  run({type: 'set_speed', segmentId: right, speed: 2});
  run({type: 'set_ramp', segmentId: s2, preset: 'slowmo-hit'});
  assert.ok(p.segments.find((s) => s.id === s2)!.ramp!.length > 1);
  run({type: 'set_ramp', segmentId: s2});
  assert.equal(p.segments.find((s) => s.id === s2)!.ramp, undefined, 'no preset/points removes the ramp');
  run({type: 'reset_color', segmentId: s1});
  run({type: 'reset_color'});
  assert.equal(p.color.contrast, 1);

  run({type: 'delete_caption', id: cap.createdId ?? capId});
  run({type: 'delete_zoom', id: zoom});
  assert.equal(placedZooms(p).length, 0);
  run({type: 'delete_overlay', id: overlayIds[1]});
  run({type: 'delete_audio', id: music});
  run({type: 'delete_marker', id: marker});
  run({type: 'delete_segment', id: right});
  run({type: 'keep_range', start: 1, end: 3});
  assert.ok(Math.abs(mainDuration(p) - 2) < 1e-6);
  run({type: 'apply_preset', name: 'reel'});
  assert.deepEqual([p.width, p.height], [1080, 1920]);

  assert.deepEqual(OP_TYPES.filter((t) => !used.has(t)), [], 'every op type was exercised');
});

test('cuts move timeline overlays like an editor: shift, trim, or remove when fully cut', () => {
  const {p, run} = fixture();
  run({type: 'insert_segment', assetId: 'a', in: 0, out: 10});
  const add = (start: number, end: number) => run({type: 'add_overlay', overlay: {type: 'text', start, end, text: `${start}-${end}`}}).createdId!;
  const before = add(0.5, 1.5), across = add(1.5, 4.5), inside = add(2.5, 3.5), after = add(6, 7), marker = run({type: 'add_marker', time: 6.5, label: 'm'}).createdId!;
  run({type: 'ripple_delete', start: 2, end: 4});
  const at = (id: string) => {
    const o = p.overlays.find((x) => x.id === id);
    return o && [+o.start.toFixed(6), +o.end.toFixed(6)];
  };
  assert.deepEqual(at(before), [0.5, 1.5], 'before the cut: unchanged');
  assert.deepEqual(at(across), [1.5, 2.5], 'across the cut: loses the cut part');
  assert.equal(at(inside), undefined, 'entirely inside the cut: removed (it used to stay as a 0.1 s flash)');
  assert.deepEqual(at(after), [4, 5], 'after the cut: moves left');
  assert.equal(p.markers.find((m) => m.id === marker)!.time, 4.5);
});

test('keep_range (the clipper) keeps overlays at their place in the kept range', () => {
  const {p, run} = fixture();
  run({type: 'insert_segment', assetId: 'a', in: 0, out: 10});
  const inRange = run({type: 'add_overlay', overlay: {type: 'title', start: 3.5, end: 4.5, text: 'in range'}}).createdId!;
  const straddle = run({type: 'add_overlay', overlay: {type: 'title', start: 2, end: 4, text: 'starts before'}}).createdId!;
  run({type: 'add_overlay', overlay: {type: 'title', start: 7, end: 9, text: 'after the range'}});
  run({type: 'add_overlay', overlay: {type: 'title', start: 0, end: 1, text: 'before the range'}});
  run({type: 'keep_range', start: 3, end: 6});
  assert.ok(Math.abs(mainDuration(p) - 3) < 1e-6);
  const o = (id: string) => p.overlays.find((x) => x.id === id)!;
  assert.deepEqual([o(inRange).start, o(inRange).end].map((x) => +x.toFixed(6)), [0.5, 1.5], 'was 3.5-4.5, so 0.5-1.5 in a clip from 3 s');
  assert.deepEqual([o(straddle).start, o(straddle).end].map((x) => +x.toFixed(6)), [0, 1]);
  assert.equal(p.overlays.length, 2, 'overlays outside the range are gone');
});

test('bad ops are refused with one readable line', () => {
  const {p} = fixture();
  const id = () => 'x';
  const err = (op: unknown) => {
    try {
      applyOp(p, op as Op, id);
    } catch (e) {
      assert.match((e as Error).message, /^[^\n]+$/);
      return (e as Error).message;
    }
    assert.fail(`${JSON.stringify(op)} was accepted`);
  };
  assert.match(err({type: 'make_it_pop'}), /unknown op type "make_it_pop"\. Known: set_meta/);
  assert.match(err({}), /unknown op type/);
  assert.match(err({type: 'add_overlay', overlay: {type: 'sparkles', start: 0, end: 1}}), /unknown overlay type "sparkles"\. Known: title/);
  assert.equal(p.overlays.length, 0, 'the unknown overlay was not stored');
  assert.match(err({type: 'add_overlay', overlay: {type: 'title', start: 2, end: 1}}), /end must be after start/);
  assert.match(err({type: 'insert_segment', assetId: 'nope', in: 0, out: 1}), /asset nope not found/);
  assert.match(err({type: 'apply_preset', name: 'nope'}), /unknown preset nope/);
  assert.match(err({type: 'add_zoom', start: 0, end: 1, x: 0.5, y: 0.5, scale: 2}), /no footage/);
});

test('docs/project-format.md documents every op type', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'project-format.md'), 'utf8');
  assert.deepEqual(OP_TYPES.filter((t) => !doc.includes(`\`${t}`)), []);
  assert.deepEqual(OVERLAY_TYPES.filter((t) => !doc.includes(t)), []);
});

test("the example's edit script uses only known op and overlay types", () => {
  // the example is replayed through the MCP server (tests/example.test.ts); here its edit script is checked offline
  const edit = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', 'first-edit', 'edit.json'), 'utf8'));
  const calls: {tool: string; args: Record<string, unknown>}[] = edit.steps;
  const ops = calls.filter((c) => c.tool === 'edit').flatMap((c) => c.args.ops as Op[]);
  assert.ok(ops.length > 0);
  for (const op of ops) assert.ok((OP_TYPES as readonly string[]).includes(op.type), op.type);
  for (const op of ops) if (op.type === 'add_overlay') assert.ok((OVERLAY_TYPES as readonly string[]).includes(op.overlay.type), op.overlay.type);
});

test('a project exactly as the server writes it is also what it reads (Project → JSON → readProject)', () => {
  const p: Project = emptyProject('rt', 'Round trip');
  assert.deepEqual(readProject(JSON.parse(JSON.stringify(p))), p);
});
