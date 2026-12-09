// Makes the pictures in README.md and docs/ from the example project only (examples/first-edit), never from other
// footage:
//   docs/media/demo.gif            the exported example video (examples/first-edit/output/first-edit.mp4) as a GIF
//   docs/media/example-frames.jpg  four frames of that export
//   docs/media/editor.png          the editor with the example project open (only when CHROME is set)
//
//   npm run example                       # first, makes the export
//   CHROME=/path/to/chrome npx tsx scripts/demo-media.ts
//
// For the editor screenshot it starts its own Studio server with a scratch data folder in ./.cache/demo-data, runs
// the example into it, opens the editor in a headless Chromium-family browser and refuses to save the picture if the
// page shows an absolute path.
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import WebSocket from 'ws';
import {config, ROOT} from '../server/config.mjs';

const OUT = path.join(ROOT, 'docs', 'media');
const VIDEO = path.join(ROOT, 'examples', 'first-edit', 'output', 'first-edit.mp4');
const CACHE = path.join(ROOT, '.cache');
fs.mkdirSync(OUT, {recursive: true});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function ff(args: string[]) {
  const r = spawnSync(config.ffmpeg, ['-v', 'error', '-y', ...args], {encoding: 'utf8'});
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
}
function npmRunExample(env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', path.join(ROOT, 'scripts', 'example.ts'), ...(env.STUDIO_URL ? ['--server-only-if-running'] : [])], {cwd: ROOT, stdio: 'inherit', env: {...process.env, ...env}});
  if (r.status !== 0) throw new Error('npm run example failed');
}

if (!fs.existsSync(VIDEO)) npmRunExample();

// ------------------------------------------------------------------ GIF + frames from the exported example
const gif = path.join(OUT, 'demo.gif');
ff(['-i', VIDEO, '-filter_complex', 'fps=8,scale=600:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle', '-loop', '0', gif]);
console.log(`${path.relative(ROOT, gif)}  ${(fs.statSync(gif).size / 1e6).toFixed(2)} MB`);
const frames = path.join(OUT, 'example-frames.jpg');
const times = [1.2, 4.6, 8.9, 10.5];
ff([...times.flatMap((t) => ['-ss', String(t), '-i', VIDEO]), '-filter_complex', `${times.map((_, i) => `[${i}:v]trim=end_frame=1,scale=640:-2[f${i}]`).join(';')};[f0][f1]hstack[a];[f2][f3]hstack[b];[a][b]vstack`, '-frames:v', '1', '-q:v', '3', frames]);
console.log(`${path.relative(ROOT, frames)}`);

// ------------------------------------------------------------------ editor screenshot (optional)
const chrome = process.env.CHROME;
if (!chrome || !fs.existsSync(chrome)) {
  console.log('editor.png skipped: set CHROME to a Chrome / Chromium / Brave / Edge executable to make it.');
  process.exit(0);
}
if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {cwd: ROOT, stdio: 'inherit'});

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
const data = path.join(CACHE, 'demo-data');
fs.rmSync(data, {recursive: true, force: true});
const port = await freePort();
const url = `http://127.0.0.1:${port}`;
const server: ChildProcess = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'server', 'index.ts')], {cwd: ROOT, env: {...process.env, PORT: String(port), STUDIO_DATA: data, STUDIO_URL: '', CHOREO_MS: '0'}, stdio: 'ignore'});
const tmp = path.join(CACHE, 'tmp');
fs.mkdirSync(tmp, {recursive: true});
let browser: ChildProcess | undefined;
try {
  for (let i = 0; i < 300; i++) {
    if (await fetch(`${url}/api/projects`).then((r) => r.ok).catch(() => false)) break;
    await sleep(200);
  }
  npmRunExample({STUDIO_URL: url});
  const dbg = 9300 + Math.floor(Math.random() * 500);
  browser = spawn(chrome, ['--headless=new', `--remote-debugging-port=${dbg}`, `--user-data-dir=${path.join(CACHE, 'chrome-profile')}`, '--mute-audio', '--hide-scrollbars', '--window-size=1600,1000', '--no-first-run', 'about:blank'], {stdio: 'ignore', env: {...process.env, TMPDIR: tmp}});
  let pages: {type: string; webSocketDebuggerUrl: string}[] = [];
  for (let i = 0; i < 40 && !pages.length; i++) {
    await sleep(250);
    pages = ((await fetch(`http://127.0.0.1:${dbg}/json/list`).then((r) => r.json()).catch(() => [])) as typeof pages).filter((p) => p.type === 'page');
  }
  if (!pages.length) throw new Error('the browser did not start');
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl);
  await new Promise((r) => ws.once('open', r));
  let id = 0;
  const waiting = new Map<number, (m: {error?: {message: string}; result?: any}) => void>();
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.id && waiting.has(m.id)) (waiting.get(m.id)!(m), waiting.delete(m.id));
  });
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<any>((resolve, reject) => {
      const n = ++id;
      waiting.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({id: n, method, params}));
    });
  const js = async (expr: string) => (await send('Runtime.evaluate', {expression: expr, returnByValue: true, awaitPromise: true})).result.value;
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false});
  await send('Page.navigate', {url});
  await sleep(6000);
  // move the playhead to 4.6 s (Shift+ArrowRight = 1 s, ArrowRight = 1 frame)
  for (let i = 0; i < 4; i++) await send('Input.dispatchKeyEvent', {type: 'keyDown', code: 'ArrowRight', key: 'ArrowRight', modifiers: 8});
  for (let i = 0; i < 15; i++) await send('Input.dispatchKeyEvent', {type: 'keyDown', code: 'ArrowRight', key: 'ArrowRight'});
  await sleep(3000);
  const text = String(await js('document.body.innerText'));
  const leak = text.match(/(\/Users\/|\/home\/|\/Volumes\/|[A-Z]:\\)[^\s]*/);
  if (leak) throw new Error(`the editor shows an absolute path (${leak[0].slice(0, 12)}…); screenshot not saved`);
  // the status bar shows this computer's CPU load and memory size: not something to publish, so hide those two
  await js(`[...document.querySelectorAll('span')].filter(s => /^\\s*(CPU|RAM) /.test(s.textContent)).forEach(s => s.style.visibility = 'hidden')`);
  await sleep(200);
  const png = path.join(OUT, 'editor.png');
  fs.writeFileSync(png, Buffer.from((await send('Page.captureScreenshot', {format: 'png'})).data, 'base64'));
  console.log(`${path.relative(ROOT, png)}  (timecode ${await js(`document.querySelector('.tc')?.textContent`)})`);
  ws.close();
} finally {
  browser?.kill();
  server.kill('SIGTERM');
  await sleep(500);
  fs.rmSync(data, {recursive: true, force: true});
}
