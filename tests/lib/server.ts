// Helpers for tests that start the real server.
import {spawn, spawnSync} from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import {ROOT} from '../../server/config.mjs';

export const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error && !spawnSync('ffprobe', ['-version']).error;

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

export function startServer(env: Record<string, string>) {
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'server', 'index.ts')], {
    cwd: ROOT,
    env: {...process.env, STUDIO_CHECKED: '', STORYBOARD_DIR: '', ...env},
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  return {child, exited, output: () => ({out, err})};
}

/** Wait for the "Studio server on" line; throws with the server output when it exits or takes too long. */
export async function waitReady(s: ReturnType<typeof startServer>, ms = 90_000) {
  const t0 = Date.now();
  while (!s.output().out.includes('Studio server on')) {
    if (Date.now() - t0 > ms) throw new Error(`server did not start:\n${s.output().out}\n${s.output().err}`);
    if (s.child.exitCode !== null) throw new Error(`server exited ${s.child.exitCode}:\n${s.output().err}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
