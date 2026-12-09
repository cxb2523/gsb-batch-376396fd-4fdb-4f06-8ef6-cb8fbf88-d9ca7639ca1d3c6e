// Prerequisite checks shared by `npm run setup`, `npm run doctor` and the server's start-up.
// Plain JavaScript without dependencies so it runs before `npm install`.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {remotionStatus, REMOTION_ENABLE} from './optional.mjs';

/** Lowest Node.js version every dependency accepts (vite 7, concurrently 10). */
export const MIN_NODE = '22.12.0';

/**
 * @typedef {{name: string, ok: boolean, required: boolean, detail: string, fix?: string}} Check
 */

/** @param {string} v */
const parts = (v) => v.replace(/^v/, '').split('.').map((x) => Number.parseInt(x, 10) || 0);

/**
 * True when version `a` >= version `b` (both like "22.12.0").
 * @param {string} a
 * @param {string} b
 */
export function versionAtLeast(a, b) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return true;
}

/**
 * Run a program and return its output, or null when it cannot be started.
 * @param {string} cmd
 * @param {string[]} args
 */
function tryRun(cmd, args) {
  try {
    const r = spawnSync(cmd, args, {encoding: 'utf8', timeout: 20000, windowsHide: true});
    if (r.error) return null;
    return {code: r.status ?? -1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`};
  } catch {
    return null;
  }
}

/** Short, platform-specific install hint. @param {string} what @param {NodeJS.Platform} platform */
function hint(what, platform) {
  const mac = {node: 'brew install node   (or download from nodejs.org)', ffmpeg: 'brew install ffmpeg', python: 'brew install python'};
  const linux = {node: 'install Node.js 22+ from nodejs.org or your package manager (e.g. via nvm)', ffmpeg: 'sudo apt install ffmpeg   (Debian/Ubuntu)   or   sudo dnf install ffmpeg', python: 'sudo apt install python3 python3-pip'};
  const win = {node: 'winget install OpenJS.NodeJS.LTS', ffmpeg: 'winget install Gyan.FFmpeg   (then open a new terminal)', python: 'winget install Python.Python.3.12'};
  const table = platform === 'darwin' ? mac : platform === 'win32' ? win : linux;
  return /** @type {Record<string,string>} */ (table)[what];
}

/**
 * Check everything Studio needs. Never throws.
 * @param {import('./config.mjs').StudioConfig} cfg
 * @param {{python?: boolean, nodeVersion?: string}} [opts] python=false skips the (slow) optional Python checks
 * @returns {Check[]}
 */
export function checkPrereqs(cfg, opts = {}) {
  /** @type {Check[]} */
  const checks = [];
  const platform = cfg.platform;
  const nodeVersion = opts.nodeVersion ?? process.versions.node;

  const nodeOk = versionAtLeast(nodeVersion, MIN_NODE);
  checks.push({name: 'Node.js', ok: nodeOk, required: true, detail: `v${nodeVersion}${nodeOk ? '' : ` (need ${MIN_NODE} or newer)`}`, fix: nodeOk ? undefined : hint('node', platform)});

  for (const [name, bin] of /** @type {const} */ ([['ffmpeg', cfg.ffmpeg], ['ffprobe', cfg.ffprobe]])) {
    const r = tryRun(bin, ['-version']);
    const ok = !!r && r.code === 0;
    const ver = ok ? (r.out.match(/version\s+(\S+)/)?.[1] ?? 'found') : 'not found';
    checks.push({name, ok, required: true, detail: ok ? `${ver} (${bin})` : `"${bin}" could not be run`, fix: ok ? undefined : `${hint('ffmpeg', platform)}  - or set ${name.toUpperCase()}=/path/to/${name}`});
  }

  // the encoder the exports rely on (only when ffmpeg itself works)
  if (checks.find((c) => c.name === 'ffmpeg')?.ok) {
    const enc = tryRun(cfg.ffmpeg, ['-hide_banner', '-encoders'])?.out ?? '';
    const hasEncoder = new RegExp(`\\s${cfg.videoEncoder}\\s`).test(enc);
    checks.push({
      name: `ffmpeg encoder ${cfg.videoEncoder}`,
      ok: hasEncoder,
      required: false,
      detail: hasEncoder ? 'available' : 'missing in this ffmpeg build - exports and proxies will fail',
      fix: hasEncoder ? undefined : 'install an ffmpeg build with libx264, or set FAST_ENCODER to an encoder listed by "ffmpeg -encoders"',
    });
  }

  const rem = remotionStatus(cfg);
  checks.push({name: 'Remotion renderer (optional)', ok: rem.available, required: false, detail: rem.available ? `installed (${rem.version})` : `${rem.reason} - nothing in an export needs it: graphics, captions, transitions and effects are drawn by the built-in renderer and ffmpeg. It adds a frame-exact player in the editor and the storyboard workspace`, fix: rem.available ? undefined : rem.installed ? undefined : REMOTION_ENABLE});

  if (opts.python !== false) {
    const {python: pyOk, pythonVersion, engines} = detectWhisper(cfg);
    checks.push({name: 'Python (optional, for Whisper captions)', ok: pyOk, required: false, detail: pyOk ? `${pythonVersion} (${cfg.python})` : `"${cfg.python}" not found - automatic captions are off; SRT import still works`, fix: pyOk ? undefined : `${hint('python', platform)}  - or set PYTHON=/path/to/python`});
    checks.push({
      name: 'Whisper engine (optional)',
      ok: engines.length > 0,
      required: false,
      detail: engines.length ? engines.join(', ') : 'none installed - automatic captions are off; SRT import still works',
      fix: engines.length ? undefined : `${cfg.python} -m pip install ${platform === 'darwin' && process.arch === 'arm64' ? 'mlx-whisper' : 'faster-whisper'}`,
    });
  }
  return checks;
}

/**
 * Which transcription backends can run. Every backend is started through server/transcribe.py, so none works without
 * Python. Never throws; takes a few hundred milliseconds (it starts Python once).
 * @param {import('./config.mjs').StudioConfig} cfg
 * @returns {{python: boolean, pythonVersion: string, engines: string[]}}
 */
export function detectWhisper(cfg) {
  const py = tryRun(cfg.python, ['--version']);
  const pyOk = !!py && py.code === 0;
  /** @type {string[]} */
  let engines = [];
  if (pyOk) {
    const probe = tryRun(cfg.python, ['-c', 'import importlib.util as u;print(",".join(m for m in ("mlx_whisper","faster_whisper","whisper") if u.find_spec(m)))']);
    engines = (probe?.out ?? '').trim().split(',').filter((x) => /^[a-z_]+$/.test(x));
    const cli = tryRun(cfg.whisperCli, ['--help']);
    if (cli && fs.existsSync(cfg.whisperCppModel)) engines.push(`whisper.cpp (${path.basename(cfg.whisperCppModel)})`);
    if (cfg.asrScript && fs.existsSync(cfg.asrScript)) engines.push(`custom script (${path.basename(cfg.asrScript)})`);
  }
  return {python: pyOk, pythonVersion: pyOk ? py.out.trim() : '', engines};
}

/**
 * Human-readable report. Returns true when every required check passed.
 * @param {Check[]} checks
 * @param {(line: string) => void} [print]
 */
export function report(checks, print = console.log) {
  for (const c of checks) {
    const mark = c.ok ? 'ok  ' : c.required ? 'FAIL' : 'warn';
    print(`  [${mark}] ${c.name}: ${c.detail}`);
    if (!c.ok && c.fix) print(`         fix: ${c.fix}`);
  }
  return checks.every((c) => c.ok || !c.required);
}
