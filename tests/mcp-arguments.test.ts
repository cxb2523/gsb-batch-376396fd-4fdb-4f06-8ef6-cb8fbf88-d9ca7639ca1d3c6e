// The MCP tools forgive the arguments an agent naturally guesses, and answer without waste: `projects` with no
// arguments lists the projects, `import_media` takes one path as a string (or as `path`), and nothing in an import
// reply carries the waveform or the thumbnail URLs - they are thousands of tokens an agent cannot use.
// Everything is written to ./.cache.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {config, ROOT} from '../server/config.mjs';
import {freePort, hasFfmpeg, startServer, waitReady} from './lib/server';

type Result = {content: ({type: 'text'; text: string} | {type: 'image'; data: string; mimeType: string})[]; isError?: boolean};

test('MCP tools accept the obvious arguments and answer without the waveform', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 240_000}, async () => {
  const data = path.join(ROOT, '.cache', `test-mcp-args-${process.pid}`);
  fs.rmSync(data, {recursive: true, force: true});
  fs.mkdirSync(data, {recursive: true});
  // 4 s with sound, so the server really makes a waveform (`peaks`) and thumbnails for the asset
  const clip = path.join(data, 'clip.mp4');
  const g = spawnSync(config.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=4', '-f', 'lavfi', '-i', 'sine=f=300:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]);
  assert.equal(g.status, 0, String(g.stderr));
  const second = path.join(data, 'clip2.mp4');
  fs.copyFileSync(clip, second);

  const port = await freePort();
  const s = startServer({STUDIO_DATA: data, PORT: String(port), STUDIO_REMOTION: 'off', CHOREO_MS: '0'});
  const c = new Client({name: 'mcp-args-test', version: '1'});
  const call = async (name: string, args: Record<string, unknown> = {}, expectError = false) => {
    const r = (await c.callTool({name, arguments: args})) as Result;
    const txt = r.content.filter((x) => x.type === 'text').map((x) => (x as {text: string}).text).join('\n');
    assert.equal(!!r.isError, expectError, `${name}(${JSON.stringify(args)}): ${txt}`);
    return {r, txt, json: () => JSON.parse(txt)};
  };
  try {
    await waitReady(s);
    await c.connect(new StdioClientTransport({command: process.execPath, args: [path.join(ROOT, 'mcp', 'server.mjs')], env: {...(process.env as Record<string, string>), STUDIO_URL: `http://127.0.0.1:${port}`}}));

    // 1. `projects` with no arguments lists the projects - action defaults to list
    const schema = (await c.listTools()).tools.find((t) => t.name === 'projects')!.inputSchema as {required?: string[]};
    assert.ok(!(schema.required ?? []).includes('action'), '`action` is not required');
    const bare = (await call('projects')).json();
    assert.ok(Array.isArray(bare.projects) && bare.projects.length >= 1, `projects {} lists projects: ${JSON.stringify(bare)}`);
    assert.deepEqual((await call('projects', {action: 'list'})).json(), bare, 'the old explicit form still works');
    const created = (await call('projects', {action: 'create', name: 'Args'})).json();
    assert.equal((await call('projects', {action: 'open', id: created.id})).json().id, created.id);
    assert.match((await call('projects', {action: 'open'}, true)).txt, /id/, 'open without an id says which argument is missing');

    // 2. import_media takes one path as a string, as `path` or as `paths`
    const single = (await call('import_media', {path: clip})).json();
    assert.equal(single.length, 1, 'one asset back from a single `path`');
    assert.equal(single[0].name, 'clip.mp4');
    const asString = (await call('import_media', {paths: clip})).json();
    assert.equal(asString.length, 1, '`paths` as a plain string imports that one file');
    const asArray = (await call('import_media', {paths: [clip, second], addToTimeline: true, agent: 'cut'})).json();
    assert.equal(asArray.length, 2, 'the existing array form is unchanged');
    assert.match((await call('import_media', {}, true)).txt, /path/, 'no path at all names the argument');

    // 3. the import reply carries no waveform and no thumbnail URLs, and stays small
    for (const [what, reply] of [['path', single], ['paths string', asString], ['paths array', asArray]] as const) {
      const raw = JSON.stringify(reply);
      assert.ok(!/peaks|thumbs|"proxy"/.test(raw), `${what}: no peaks/thumbs/proxy in the reply`);
      for (const a of reply as Record<string, unknown>[]) {
        assert.deepEqual(Object.keys(a).sort(), ['audio', 'duration', 'fps', 'id', 'kind', 'name', 'size', 'voiceEnhanced'], `${what}: the short asset shape`);
        assert.ok(!Array.isArray((a as {peaks?: unknown}).peaks), `${what}: no waveform array`);
      }
      assert.ok(raw.length < 400 * (reply as unknown[]).length, `${what}: ${raw.length} bytes for ${(reply as unknown[]).length} asset(s) is small`);
    }
    // the asset really does have a waveform on the server: the MCP layer is what leaves it out
    const full = (await (await fetch(`http://127.0.0.1:${port}/api/project`)).json()) as {assets: {peaks?: number[]}[]};
    assert.ok((full.assets.find((a) => (a.peaks ?? []).length > 10)?.peaks ?? []).length > 10, 'the HTTP API still answers with peaks for the editor');

    // opening a project does not dump the whole project either
    const opened = (await call('projects', {action: 'open', id: created.id})).json();
    assert.ok(!/peaks|thumbs/.test(JSON.stringify(opened)), 'projects action=open carries no waveform');
    assert.equal(opened.segments, 2, 'it reports the counts instead');

    // `edit` has the same singular/plural trap: one change is the common case, so `op` must work as well as `ops`
    const one = (await call('edit', {op: {type: 'add_marker', time: 1, label: 'from op'}})).json();
    assert.match(JSON.stringify(one), /from op/, 'edit should accept a single `op`');
    const bareOps = (await call('edit', {ops: {type: 'add_marker', time: 2, label: 'from bare ops'}})).json();
    assert.match(JSON.stringify(bareOps), /from bare ops/, 'edit should accept one op passed as `ops`');
    const many = (await call('edit', {ops: [{type: 'add_marker', time: 3, label: 'a'}, {type: 'add_marker', time: 4, label: 'b'}]})).json();
    assert.equal(many.results.length, 2, 'the list form still works');
    await call('edit', {}, true);
  } finally {
    await c.close().catch(() => {});
    s.child.kill('SIGTERM');
    await s.exited;
    fs.rmSync(data, {recursive: true, force: true});
  }
});
