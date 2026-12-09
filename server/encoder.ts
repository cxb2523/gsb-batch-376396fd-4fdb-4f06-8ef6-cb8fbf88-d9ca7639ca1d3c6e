// The H.264 encoder for exports and proxies. FAST_ENCODER (default: h264_videotoolbox on macOS, libx264 elsewhere)
// is tried once with a tiny test encode; if it cannot encode on this machine (a hardware encoder missing in a virtual
// machine or CI runner, or a name this ffmpeg does not have) and libx264 works, libx264 is used instead and one line
// says so. The result is cached for the life of the process.
import {spawnSync} from 'node:child_process';
import {config} from './config.mjs';

let chosen: string | undefined;

/** Can this ffmpeg encode two small frames with `enc`? */
export function canEncode(enc: string, ffmpeg = config.ffmpeg): boolean {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=25:d=0.08', '-c:v', enc, '-pix_fmt', 'yuv420p', '-f', 'null', '-'], {encoding: 'utf8', timeout: 20_000});
  return !r.error && r.status === 0;
}

export function videoEncoder(): string {
  if (chosen) return chosen;
  const want = config.videoEncoder;
  if (want === 'libx264' || canEncode(want)) return (chosen = want);
  if (canEncode('libx264')) {
    console.warn(`video encoder ${want} does not work on this machine; using libx264 instead (set FAST_ENCODER to choose another)`);
    return (chosen = 'libx264');
  }
  return (chosen = want); // neither works: the export fails with ffmpeg's own message; npm run doctor explains
}

/** ffmpeg arguments for the chosen encoder: quality-based for libx264, a bitrate for hardware encoders. */
export function videoCodecArgs(kind: 'export' | 'proxy', width = 1920): string[] {
  const enc = videoEncoder();
  if (enc === 'libx264') return kind === 'export' ? ['-c:v', 'libx264', '-preset', process.env.X264_PRESET ?? 'fast', '-crf', '18'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26'];
  return ['-c:v', enc, '-b:v', kind === 'proxy' ? '4M' : width >= 3000 ? '40M' : '12M'];
}
