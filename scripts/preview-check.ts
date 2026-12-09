#!/usr/bin/env node
// Drives the editor UI in a headless Chromium-family browser (Chrome DevTools Protocol, no extra packages) and checks
// the built-in preview: it loads, plays (time advances, the video element plays), pauses, draws graphics and captions
// on its canvas, and the editor shows the optional components as unavailable. Screenshots go to ./.cache/preview-check.
//   CHROME=/path/to/chrome npx tsx scripts/preview-check.ts [studioUrl]
// Needs a running Studio server with a built UI (npm start) and a project with footage open.
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import {config, ROOT} from '../server/config.mjs';

const chrome = process.env.CHROME;
if (!chrome || !fs.existsSync(chrome)) {
  console.error('Set CHROME to a Chrome / Chromium / Brave / Edge executable.');
  process.exit(2);
}
const url = process.argv[2] ?? config.studioUrl;
const out = path.join(ROOT, '.cache', 'preview-check');
fs.mkdirSync(out, {recursive: true});
const port = 9300 + Math.floor(Math.random() * 500);
const browser = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(ROOT, '.cache', 'chrome-profile')}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--window-size=1600,1000', '--no-first-run', 'about:blank'], {stdio: 'ignore'});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
  if (!cond) failed++;
};

try {
  let pages: {type: string; webSocketDebuggerUrl: string}[] = [];
  for (let i = 0; i < 40 && !pages.length; i++) {
    await sleep(250);
    pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
    pages = pages.filter((p) => p.type === 'page');
  }
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl);
  await new Promise((r) => ws.once('open', r));
  let id = 0;
  const waiting = new Map<number, (m: {error?: {message: string}; result?: any}) => void>();
  const errors: string[] = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.id && waiting.has(m.id)) (waiting.get(m.id)!(m), waiting.delete(m.id));
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a: {value?: unknown; description?: string}) => a.value ?? a.description).join(' '));
  });
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<any>((resolve, reject) => {
      const n = ++id;
      waiting.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({id: n, method, params}));
    });
  const js = async (expr: string) => (await send('Runtime.evaluate', {expression: expr, returnByValue: true, awaitPromise: true})).result.value;
  const shot = async (name: string) => fs.writeFileSync(path.join(out, name), Buffer.from((await send('Page.captureScreenshot', {format: 'png'})).data, 'base64'));
  const key = async (code: string, k: string) => {
    await send('Input.dispatchKeyEvent', {type: 'keyDown', code, key: k, windowsVirtualKeyCode: k === ' ' ? 32 : 0});
    await send('Input.dispatchKeyEvent', {type: 'keyUp', code, key: k});
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false});
  await send('Page.navigate', {url});
  await sleep(5000);
  ok('editor loaded', await js(`!!document.querySelector('.topbar') && !!document.querySelector('.timeline, .tl, [class*=timeline]')`));
  const remotion = (await fetch(`${url}/api/capabilities`).then((r) => r.json())).remotion.available as boolean;
  if (remotion) ok('Remotion installed: the Remotion player is used', await js(`!document.querySelector('.native-preview') && !!document.querySelector('.stage video, .stage canvas, .stage img')`));
  else ok('built-in preview is used (no Remotion)', await js(`!!document.querySelector('.native-preview') && !!document.querySelector('.native-badge')`), await js(`document.querySelector('.native-badge')?.textContent`));
  ok('Auto captions shown as unavailable', await js(`[...document.querySelectorAll('button.unavailable')].some(b => b.textContent.includes('Auto captions'))`), await js(`[...document.querySelectorAll('button.unavailable')].find(b => b.textContent.includes('Auto captions'))?.title`));
  ok('Import SRT offered', await js(`[...document.querySelectorAll('button')].some(b => b.textContent.includes('Import SRT'))`));
  if (!remotion) ok('export engine menu says Remotion is not installed', await js(`[...document.querySelectorAll('option')].some(o => o.textContent.includes('Remotion (not installed)'))`));
  await shot('1-loaded.png');
  const t0 = await js(`document.querySelector('.tc')?.textContent`);
  await key('Space', ' ');
  await sleep(2500);
  const playing = await js(`[...document.querySelectorAll('.stage video')].some(v => !v.paused && v.currentTime > 0)`);
  const t1 = await js(`document.querySelector('.tc')?.textContent`);
  await shot('2-playing.png');
  ok('Space plays: the timecode advanced (and, built-in preview, a video element plays)', t1 !== t0 && (remotion || playing), `${t0} -> ${t1}`);
  await key('Space', ' ');
  await sleep(500);
  const t2 = await js(`document.querySelector('.tc')?.textContent`);
  await sleep(800);
  const t3 = await js(`document.querySelector('.tc')?.textContent`);
  ok('Space pauses: the timecode stops', t2 === t3, `${t2} / ${t3}`);
  // jump to a later time through the transport (ArrowRight with shift = 1 s steps)
  for (let i = 0; i < 6; i++) await send('Input.dispatchKeyEvent', {type: 'keyDown', code: 'ArrowRight', key: 'ArrowRight', modifiers: 8});
  await sleep(1500);
  await shot('3-after-seek.png');
  if (!remotion) {
    // graphics and captions are drawn on a canvas by shared/overlay (the same code as the export)
    const inkNow = async () =>
      js(`(() => { const c = document.querySelector('.native-preview canvas.graphics'); if (!c) return -1; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let k = 3; k < d.length; k += 16) if (d[k] > 64) n++; return n; })()`);
    const ink = await inkNow();
    ok('built-in preview: the graphics canvas is there and has drawn graphics or captions', ink > 0, `${ink} sampled pixels`);
  }
  ok('no uncaught errors in the page', errors.length === 0, errors.slice(0, 3).join(' | '));
  ws.close();
} catch (e) {
  ok('browser session', false, String((e as Error)?.message ?? e));
} finally {
  browser.kill();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
console.log(`screenshots in ${out}`);
process.exit(failed ? 1 : 0);
