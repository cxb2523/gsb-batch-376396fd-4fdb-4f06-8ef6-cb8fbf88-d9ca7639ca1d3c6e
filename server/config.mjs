// Studio configuration: every path, port and folder comes from here.
//
// Precedence (highest first): real environment variables, `.env.local`, `.env`, the defaults below.
// Plain JavaScript (no dependencies) so `scripts/setup.mjs` can use it before `npm install` has run.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

/** Repository root (the folder that holds package.json). */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Sub-folders of the data folder that the server needs; created on first run. */
export const DATA_SUBDIRS = ['projects', 'thumbs', 'uploads', 'output', 'clean', 'presets', 'proxies', 'library', 'fonts', 'models', 'tmp'];

/**
 * Parse a dotenv-style file. Supports `KEY=value`, `KEY="value"`, `KEY='value'`, `export KEY=value` and # comments.
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseEnv(text) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

/**
 * Load `.env.local` then `.env` from the repo root into `env`, never overriding a variable that is already set.
 * @param {string} [root]
 * @param {NodeJS.ProcessEnv} [env]
 */
export function loadEnvFiles(root = ROOT, env = process.env) {
  for (const name of ['.env.local', '.env']) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    for (const [k, v] of Object.entries(parseEnv(fs.readFileSync(file, 'utf8')))) if (env[k] === undefined) env[k] = v;
  }
}

/**
 * @param {string | undefined} raw
 * @param {number} fallback
 * @param {string} name
 */
function port(raw, fallback, name) {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${name} must be a port number between 1 and 65535, got "${raw}"`);
  return n;
}

/**
 * Resolve the whole configuration from an environment. Pure: does not touch the disk.
 * Relative paths are resolved against the repository root, not the current directory.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{root?: string, platform?: NodeJS.Platform}} [opts]
 */
export function resolveConfig(env = process.env, opts = {}) {
  const root = opts.root ?? ROOT;
  const platform = opts.platform ?? process.platform;
  const abs = (/** @type {string} */ p) => path.resolve(root, p);
  const dataDir = abs(env.STUDIO_DATA || 'studio-data');
  const port_ = port(env.PORT, 4000, 'PORT');
  const host = env.STUDIO_HOST || '127.0.0.1';
  // the address the server itself, Remotion's headless browser and the MCP server use to reach the server
  const localHost = host === '0.0.0.0' || host === '::' || host === '' ? '127.0.0.1' : host;
  const internalUrl = `http://${localHost.includes(':') ? `[${localHost}]` : localHost}:${port_}`;
  return {
    root,
    platform,
    /** projects, proxies, thumbnails, exports, library */
    dataDir,
    port: port_,
    /** interface the HTTP server binds to; 127.0.0.1 keeps it private to this computer */
    host,
    internalUrl,
    /** base URL the MCP server and test scripts talk to */
    studioUrl: (env.STUDIO_URL || internalUrl).replace(/\/+$/, ''),
    mediaBase: `${internalUrl}/media`,
    /** Vite dev server port (npm run dev) */
    webPort: port(env.WEB_PORT, 5173, 'WEB_PORT'),
    /** scratch files made while rendering; inside the data folder so big files stay with the data */
    tmpDir: abs(env.STUDIO_TMP || path.join(dataDir, 'tmp')),
    /** Remotion webpack bundle cache */
    bundleDir: abs(env.STUDIO_BUNDLE_DIR || path.join(root, '.cache', 'remotion-bundle')),
    ffmpeg: env.FFMPEG || 'ffmpeg',
    ffprobe: env.FFPROBE || 'ffprobe',
    python: env.PYTHON || (platform === 'win32' ? 'python' : 'python3'),
    whisperModel: env.WHISPER_MODEL || 'large-v3',
    whisperCli: env.WHISPER_CLI || 'whisper-cli',
    whisperCppModel: abs(env.WHISPER_CPP_MODEL || path.join(dataDir, 'models', 'ggml-large-v3-turbo.bin')),
    /** optional custom transcription script (see server/transcribe.py); empty = none */
    asrScript: env.STUDIO_ASR_SCRIPT ? abs(env.STUDIO_ASR_SCRIPT) : '',
    /** STUDIO_REMOTION=off: behave as if the optional Remotion renderer were not installed */
    remotionDisabled: ['0', 'off', 'false', 'no'].includes(String(env.STUDIO_REMOTION ?? '').toLowerCase()),
    /**
     * Who draws the graphics and captions of the ffmpeg export: 'builtin' (default, the canvas renderer in
     * server/overlay, free for everyone) or 'remotion' (the optional Remotion renderer, when it is installed).
     */
    graphics: /** @type {'builtin' | 'remotion'} */ (String(env.STUDIO_GRAPHICS ?? '').toLowerCase() === 'remotion' ? 'remotion' : 'builtin'),
    /** video encoder for the ffmpeg renderer and for editing proxies */
    videoEncoder: env.FAST_ENCODER || (platform === 'darwin' ? 'h264_videotoolbox' : 'libx264'),
    /** optional external Remotion storyboard project (folder with src/index.ts); empty = feature off */
    storyboardDir: env.STORYBOARD_DIR ? abs(env.STORYBOARD_DIR) : '',
    storyboardPort: port(env.STORYBOARD_PORT, 3123, 'STORYBOARD_PORT'),
    /** STUDIO_NO_PROXIES=1: never build 720p editing proxies for big footage */
    noProxies: env.STUDIO_NO_PROXIES === '1',
  };
}

/** @typedef {ReturnType<typeof resolveConfig>} StudioConfig */

/**
 * Create the data folder and its sub-folders. Safe to call on every start.
 * @param {StudioConfig} cfg
 */
export function ensureDataDirs(cfg) {
  for (const d of DATA_SUBDIRS) fs.mkdirSync(path.join(cfg.dataDir, d), {recursive: true});
  fs.mkdirSync(cfg.tmpDir, {recursive: true});
}

loadEnvFiles();
/** The configuration of this process (env files already loaded). */
export const config = resolveConfig();
