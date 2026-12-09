// MCP clients start Studio's MCP server as `node /absolute/path/mcp/server.mjs` from a working directory of their own.
// This starts it from the filesystem root (outside the repository; nothing is written there), lists the tools and
// calls one against a real Studio server.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ROOT} from '../server/config.mjs';
import {freePort, hasFfmpeg, startServer, waitReady} from './lib/server';

test('mcp/server.mjs works from any working directory', {skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120_000}, async () => {
  const data = path.join(ROOT, '.cache', `test-mcp-${process.pid}`);
  fs.rmSync(data, {recursive: true, force: true});
  const port = await freePort();
  const s = startServer({STUDIO_DATA: data, PORT: String(port)});
  const c = new Client({name: 'launcher-test', version: '1'});
  try {
    await waitReady(s);
    await c.connect(new StdioClientTransport({command: process.execPath, args: [path.join(ROOT, 'mcp', 'server.mjs')], cwd: path.parse(ROOT).root, env: {...(process.env as Record<string, string>), STUDIO_URL: `http://127.0.0.1:${port}`}}));
    const tools = (await c.listTools()).tools.map((t) => t.name);
    for (const t of ['capabilities', 'studio_overview', 'edit', 'view_frame', 'export_video', 'import_srt']) assert.ok(tools.includes(t), t);
    const r = (await c.callTool({name: 'studio_overview', arguments: {}})) as {content: {type: string; text: string}[]; isError?: boolean};
    assert.ok(!r.isError, r.content[0]?.text);
    assert.match(r.content[0].text, /My first project/);
  } finally {
    await c.close().catch(() => {});
    s.child.kill('SIGTERM');
    await s.exited;
    fs.rmSync(data, {recursive: true, force: true});
  }
});
