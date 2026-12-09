// Verifies speed-ramp maths and rendering against testsrc2's burnt-in timecode.
import {segLocalToSrc, segSrcToLocal, segLen, rampFromPreset} from '../shared/timeline';
import {B, outDir, post, sampleVideo} from './lib/client';
const seg = {in: 2, out: 12, speed: undefined, ramp: rampFromPreset({in: 2, out: 12}, 'speed-up-middle')} as never;
const L = segLen(seg as never);
console.log('ramp clip: 10s of source plays in', L.toFixed(2), 's');
let maxErr = 0;
for (let l = 0; l <= L; l += L / 50) maxErr = Math.max(maxErr, Math.abs(segSrcToLocal(seg, segLocalToSrc(seg, l)) - l));
console.log('round-trip error max', maxErr.toExponential(2));
for (const l of [0, 0.5, 1, 2, L / 2, L - 1, L - 0.25, L]) console.log(`  t=${l.toFixed(2)}s → source ${segLocalToSrc(seg, l).toFixed(2)}s`);
const p = await post('/api/projects', {name: 'Speed ramp test'});
const [a] = await post('/api/import', {project: p.id, paths: [sampleVideo()]});
await post('/api/op', {project: p.id, agent: 'motion', ops: [{type: 'insert_segment', assetId: a.id, in: 2, out: 12}]});
const tl = await (await fetch(`${B}/api/timeline?project=${p.id}`)).json();
const r = await post('/api/op', {project: p.id, agent: 'motion', ops: [{type: 'set_ramp', segmentId: tl.segments[0].id, preset: 'speed-up-middle'}]});
console.log(r.results[0].summary);
const fs = await import('node:fs');
const out = outDir();
for (const l of [0.5, 2, L / 2, L - 0.25]) {
  const res = await fetch(`${B}/api/frame?project=${p.id}&time=${l}&scale=0.25`);
  fs.writeFileSync(`${out}/ramp-${l.toFixed(2)}.jpg`, Buffer.from(await res.arrayBuffer()));
}
console.log('project', p.id);
