// Every MCP tool, called the way an agent calls it: through mcp/server.mjs (the launcher MCP clients start) with the
// official MCP client, against a real Studio server on generated media. The tool list is pinned, so a new tool fails
// this test until it is exercised here. Everything is written to ./.cache.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {config, ROOT} from '../server/config.mjs';
import {freePort, hasFfmpeg, startServer, waitReady} from './lib/server';

const TOOLS = [
  'capabilities', 'studio_overview', 'review_notes', 'resolve_note', 'projects', 'import_media', 'view_frame', 'view_sheet', 'view_scope',
  'get_transcript', 'transcribe', 'import_srt', 'find_silences', 'find_scenes', 'measure_loudness', 'edit', 'remove_silences', 'undo', 'announce',
  'get_words', 'qa_check',
  'auto_reframe', 'library', 'add_sfx', 'enhance_voice', 'loudness', 'presets', 'chapters', 'thumbnail', 'batch', 'batch_status',
  'create_clip', 'export_video', 'export_status',
];

type Result = {content: ({type: 'text'; text: string} | {type: 'image'; data: string; mimeType: string})[]; isError?: boolean};

test('every MCP tool works through the MCP server against a real Studio server', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 420_000}, async () => {
  const data = path.join(ROOT, '.cache', `test-mcp-tools-${process.pid}`);
  fs.rmSync(data, {recursive: true, force: true});
  fs.mkdirSync(data, {recursive: true});
  // 8 s: a test pattern that changes scene at 4 s, a tone with a 1.5 s pause at 2.0-3.5 s
  const clip = path.join(data, 'clip.mp4');
  const g = spawnSync(config.ffmpeg, ['-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=4', '-f', 'lavfi', '-i', 'smptebars=s=640x360:r=25:d=4',
    '-f', 'lavfi', '-i', "aevalsrc='if(between(t,2,3.5),0,0.4*sin(2*PI*220*t))':s=48000:d=8",
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]);
  assert.equal(g.status, 0, String(g.stderr));
  const srtFile = path.join(data, 'captions.srt');
  fs.writeFileSync(srtFile, '1\n00:00:00,200 --> 00:00:01,800\nHello from the test\n\n2\n00:00:04,000 --> 00:00:06,000\nবাংলা যুক্তাক্ষর পরীক্ষা\n');

  const port = await freePort();
  const s = startServer({STUDIO_DATA: data, PORT: String(port), STUDIO_REMOTION: 'off', CHOREO_MS: '0'});
  const c = new Client({name: 'tools-test', version: '1'});
  const called = new Set<string>();
  const call = async (name: string, args: Record<string, unknown> = {}, expectError = false) => {
    called.add(name);
    const r = (await c.callTool({name, arguments: args})) as Result;
    const txt = r.content.filter((x) => x.type === 'text').map((x) => (x as {text: string}).text).join('\n');
    assert.equal(!!r.isError, expectError, `${name}(${JSON.stringify(args)}): ${txt}`);
    return {r, txt, json: () => JSON.parse(txt)};
  };
  const isImage = (r: Result) => {
    const img = r.content.find((x) => x.type === 'image') as {data: string; mimeType: string} | undefined;
    assert.ok(img, 'an image comes back');
    const buf = Buffer.from(img.data, 'base64');
    const magic = img.mimeType === 'image/png' ? buf.subarray(1, 4).toString() === 'PNG' : buf[0] === 0xff && buf[1] === 0xd8;
    assert.ok(buf.length > 2000 && magic, `a real ${img.mimeType} (${buf.length} bytes)`);
  };
  const waitJob = async (tool: string, args: Record<string, unknown>, ms = 180_000) => {
    const t0 = Date.now();
    for (;;) {
      const j = (await call(tool, args)).json();
      if (j.status !== 'running') return j;
      if (Date.now() - t0 > ms) assert.fail(`${tool} still running after ${ms} ms`);
      await new Promise((r) => setTimeout(r, 500));
    }
  };

  try {
    await waitReady(s);
    await c.connect(new StdioClientTransport({command: process.execPath, args: [path.join(ROOT, 'mcp', 'server.mjs')], env: {...(process.env as Record<string, string>), STUDIO_URL: `http://127.0.0.1:${port}`}}));
    assert.deepEqual((await c.listTools()).tools.map((t) => t.name).sort(), [...TOOLS].sort(), 'the tool list (update TOOLS and test the new tool)');

    const caps = (await call('capabilities')).json();
    assert.match(caps.renderer, /ffmpeg/);
    assert.match(caps.remotion, /^unavailable/);
    assert.match(caps.graphics, /built-in renderer/);

    // projects
    assert.equal((await call('projects', {action: 'list'})).json().projects.length, 1);
    const project = (await call('projects', {action: 'create', name: 'MCP tools'})).json().id as string;
    assert.equal((await call('projects', {action: 'open', id: project})).json().id, project);

    // import and look
    const [asset] = (await call('import_media', {paths: [clip], addToTimeline: true, agent: 'cut'})).json();
    const overview = (await call('studio_overview')).json();
    assert.equal(overview.format, '640x360@25');
    assert.equal(overview.duration, 8);
    isImage((await call('view_frame', {time: 1})).r);
    isImage((await call('view_frame', {time: 5, mode: 'source', asset: asset.id})).r);
    isImage((await call('view_sheet', {count: 4})).r);
    isImage((await call('view_scope', {time: 1, kind: 'vectorscope'})).r);

    // captions without Whisper
    const tr = await call('transcribe', {}, !caps.automaticCaptions.startsWith('available'));
    if (tr.r.isError) assert.match(tr.txt, /SRT|import_srt/);
    assert.equal((await call('import_srt', {path: srtFile})).json().captions, 2);
    assert.equal((await call('import_srt', {srt: '1\n00:00:00,200 --> 00:00:01,800\nHello again\n'})).json().captions, 1, 'SRT text replaces the captions of that asset');
    await call('import_srt', {path: srtFile});
    await call('import_srt', {}, true);
    const transcript = await call('get_transcript');
    assert.match(transcript.txt, /বাংলা যুক্তাক্ষর পরীক্ষা/);
    assert.match((await call('get_words', {start: 0, end: 2})).txt, /Hello/);

    // analysis
    const sil = (await call('find_silences', {minDuration: 0.5})).json();
    assert.ok(sil.some((x: {start: number; end: number}) => x.start < 2.3 && x.end > 3.2), `the pause at 2-3.5 s is found: ${JSON.stringify(sil)}`);
    const scenes = (await call('find_scenes', {assetId: asset.id})).json();
    assert.ok(JSON.stringify(scenes).length > 1, 'scene detection answers');
    const lufs = (await call('measure_loudness', {assetId: asset.id})).json();
    assert.ok(Number.isFinite(Number(lufs.lufs ?? lufs)), `loudness: ${JSON.stringify(lufs)}`);

    // hands
    const cut = (await call('remove_silences', {minDuration: 0.5, agent: 'cut'})).json();
    assert.equal(cut.cut, 1);
    const afterCut = (await call('studio_overview')).json().duration;
    assert.ok(afterCut < 7 && afterCut > 6, `duration after the cut: ${afterCut}`);
    await call('undo', {});
    assert.equal((await call('studio_overview')).json().duration, 8);
    await call('undo', {redo: true});
    assert.equal((await call('studio_overview')).json().duration, afterCut);
    const ed = (await call('edit', {agent: 'brand', ops: [
      {type: 'add_overlay', overlay: {type: 'title', start: 0, end: 2, text: 'অধ্যায় ১', subtitle: 'Part 1', animation: 'pop'}},
      {type: 'add_overlay', overlay: {type: 'shape', shape: 'circle', start: 2, end: 4, x: 0.5, y: 0.5, w: 0.3, h: 0.3}},
      {type: 'add_overlay', overlay: {type: 'counter', start: 3, end: 5, from: 0, to: 100, text: 'সংখ্যা'}},
      {type: 'set_caption_style', patch: {preset: 'karaoke'}},
      {type: 'add_marker', time: 0, label: 'Intro', kind: 'chapter'},
      {type: 'add_marker', time: 3, label: 'Part two', kind: 'chapter'},
    ]})).json();
    assert.equal(ed.results.length, 6);
    const bad = await call('edit', {ops: [{type: 'add_overlay', overlay: {type: 'sparkles', start: 0, end: 1}}]}, true);
    assert.match(bad.txt, /unknown overlay type "sparkles"/);
    await call('announce', {text: 'checking the title', time: 1, lane: 'overlay', agent: 'qa'});
    const lib = (await call('library')).json();
    assert.ok(lib.sfx.some((x: {id: string}) => x.id === 'whoosh'));
    await call('add_sfx', {id: 'whoosh', start: 1.8});
    await call('add_sfx', {id: 'soft-pad', start: 0});
    await call('add_sfx', {id: 'no-such-sound'}, true);
    assert.match((await call('enhance_voice', {strength: 0.4})).txt, /enhanced/);
    assert.ok((await call('loudness')).txt.length > 2);
    const qa = (await call('qa_check')).json();
    assert.ok(Array.isArray(qa.issues), 'QA lists issues');
    // the clip is the same shape as the project here, so framing has nothing to do and must say so plainly
    const fr = (await call('auto_reframe')).json();
    assert.equal(fr.framed, 0, 'nothing is cropped away, so nothing should be reframed');
    assert.match(String(fr.skipped?.[0] ?? ''), /shape of the frame/);
    assert.match((await call('chapters')).txt, /00:00 Intro[\s\S]*Part two/);
    await call('presets', {action: 'save', name: 'mcp-test-style', description: 'test style'});
    await call('presets', {action: 'apply', name: 'mcp-test-style'});
    await call('presets', {action: 'apply', name: 'no-such-preset'}, true);
    const thumb = (await call('thumbnail', {time: 1, title: 'Hello *world*'})).json();
    assert.ok(fs.statSync(thumb.file).size > 5000, 'thumbnail written');

    // review notes: the user pins a note in the editor (HTTP, as the editor does) and sends it to the agent
    const base = `http://127.0.0.1:${port}`;
    const post = async (p: string, body: unknown) => (await fetch(base + p, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})).json();
    const note = await post('/api/notes', {project, time: 1, x: 0.5, y: 0.3, text: 'Title is too small'});
    await post('/api/notes/send', {project});
    const sent = (await call('review_notes')).json();
    assert.ok(sent.some((n: {id: string}) => n.id === note.id), 'the sent note reaches the agent');
    await call('resolve_note', {id: note.id, resolution: 'title size 72 -> 96', agent: 'brand'});
    assert.ok((await call('review_notes', {status: 'fixed'})).json().some((n: {id: string; resolution: string}) => n.id === note.id && n.resolution === 'title size 72 -> 96'));
    assert.equal((await call('review_notes')).json().length, 0, 'nothing left waiting');

    // clipper
    const clipped = (await call('create_clip', {start: 0, end: 3, name: 'Short'})).json();
    assert.equal(clipped.duration, 3);
    await call('projects', {action: 'open', id: project});

    // export: a few seconds with graphics, captions, sounds; checked with ffprobe
    const out = path.join(data, 'mcp-export.mp4');
    const job = (await call('export_video', {output: out, start: 0, end: 4, engine: 'ffmpeg'})).json();
    const done = await waitJob('export_status', {jobId: job.id});
    assert.equal(done.status, 'done', done.error);
    assert.deepEqual(done.omitted, []);
    const probe = JSON.parse(spawnSync(config.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', out], {encoding: 'utf8'}).stdout);
    assert.ok(Math.abs(Number(probe.format.duration) - 4) < 0.15, `duration ${probe.format.duration}`);
    assert.deepEqual(probe.streams.map((x: {codec_name: string}) => x.codec_name).sort(), ['aac', 'h264']);

    // batch: the no-AI pipeline on the same clip (Whisper absent: captions are skipped with a note)
    const batch = (await call('batch', {paths: [clip], outputDir: data})).json();
    const b = await waitJob('batch_status', {id: batch.id}, 240_000);
    assert.equal(b.status, 'done', JSON.stringify(b));
    assert.ok(fs.statSync(b.items[0].output).size > 10_000, 'batch export written');
    assert.notEqual(path.resolve(b.items[0].output), path.resolve(clip), 'an output folder that is the source folder does not overwrite the source');

    assert.deepEqual(TOOLS.filter((t) => !called.has(t)), [], 'every tool was called');
  } finally {
    await c.close().catch(() => {});
    s.child.kill('SIGTERM');
    await s.exited;
    fs.rmSync(data, {recursive: true, force: true});
  }
});
