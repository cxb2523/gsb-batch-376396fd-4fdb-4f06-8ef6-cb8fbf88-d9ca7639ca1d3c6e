// Adds brand, grade, zoom, captions, graphics and sounds to an existing project and asks which export engine applies.
import {B, post, sampleLogo} from './lib/client';
const P = process.argv[2];
if (!P) throw new Error('usage: tsx scripts/fast-test.ts <project id>  (e.g. the id printed by scripts/feature-test.ts)');
const ed = (agent: string, ...ops: unknown[]) => post('/api/op', {project: P, agent, ops});
const [logo] = await post('/api/import', {project: P, paths: [sampleLogo()]});
await ed('brand', {type: 'set_brand', patch: {logoAssetId: logo.id, logoCorner: 'tr'}});
await ed('color', {type: 'set_lut', lut: {id: 'warm-commercial', intensity: 0.8}}, {type: 'set_color', patch: {contrast: 1.1, saturation: 1.1, vignette: 0.3}});
await ed('zoom', {type: 'add_zoom', start: 3, end: 8, x: 0.25, y: 0.7, scale: 1.8});
await ed('subs', {type: 'add_caption', start: 0.3, end: 3, text: 'আজকের ক্লাসে আমরা শিখবো'}, {type: 'add_caption', start: 3.2, end: 6, text: 'বোর্ডে এই সূত্রটা দেখো'}, {type: 'add_caption', start: 9, end: 12, text: 'এটাই মূল ধারণা'}, {type: 'set_caption_style', patch: {preset: 'karaoke', size: 54}});
await ed('brand', {type: 'add_overlay', overlay: {type: 'title', start: 0, end: 2, text: 'অধ্যায় ১', subtitle: 'Part 1', animation: 'pop'}}, {type: 'add_overlay', overlay: {type: 'lowerThird', start: 9, end: 13, text: 'Alex Example', subtitle: 'Instructor'}}, {type: 'add_overlay', overlay: {type: 'progress', start: 0, end: 17.1, size: 10}});
await ed('motion', {type: 'add_overlay', overlay: {type: 'shape', shape: 'circle', start: 4, end: 7, x: 0.3, y: 0.6, w: 0.2, h: 0.2}});
await post('/api/sfx/add', {project: P, id: 'soft-pad', start: 0, agent: 'mix'});
await post('/api/sfx/add', {project: P, id: 'pop', start: 4, agent: 'mix'});
console.log(await (await fetch(`${B}/api/export/engine?project=${P}`)).json());
