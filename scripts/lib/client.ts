// Shared helpers for the developer scripts in scripts/: talk to a running Studio server and make test media.
// Everything they write goes to ./.cache (git-ignored) unless you pass another folder.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config, ROOT} from '../../server/config.mjs';

export const B = config.studioUrl;
export const CACHE = path.join(ROOT, '.cache');

export async function post(urlPath: string, body: unknown) {
  let r: Response;
  try {
    r = await fetch(B + urlPath, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  } catch {
    throw new Error(`Studio server not reachable at ${B} - start it first with: npm start`);
  }
  const j = await r.json();
  if (!r.ok) throw new Error(`${urlPath}: ${j.error}`);
  return j;
}

export async function get(urlPath: string) {
  const r = await fetch(B + urlPath);
  if (!r.ok) throw new Error(`${urlPath}: ${r.status} ${await r.text()}`);
  return r.json();
}

/** Output folder: argv[2] or ./.cache/out, created if needed. */
export function outDir(arg = process.argv[2]) {
  const dir = path.resolve(arg || path.join(CACHE, 'out'));
  fs.mkdirSync(dir, {recursive: true});
  return dir;
}

function ffmpeg(args: string[]) {
  const r = spawnSync(config.ffmpeg, ['-v', 'error', '-y', ...args], {encoding: 'utf8'});
  if (r.error || r.status !== 0) throw new Error(`ffmpeg failed: ${r.error?.message ?? r.stderr}`);
}

/**
 * A 20 s 1920x1080 test clip (ffmpeg testsrc2 pattern with a burnt-in timecode and a 440 Hz tone), generated on
 * first use - no downloaded or third-party footage.
 */
export function sampleVideo() {
  const file = path.join(CACHE, 'samples', 'test.mp4');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=25:duration=20', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=20', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file]);
  }
  return file;
}

/** A 256x256 PNG "logo" (generated colour pattern). */
export function sampleLogo() {
  const file = path.join(CACHE, 'samples', 'logo.png');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=256x256:rate=1', '-frames:v', '1', file]);
  }
  return file;
}
