// `npm run example`: one command that produces a real edited video.
//
// 1. Generates a 14 s source clip with ffmpeg (examples/first-edit/media/source.mp4). Nothing is downloaded: the
//    picture and the sound come from ffmpeg's built-in generators, so there is no third-party footage to license.
// 2. Uses the Studio server that is already running (then the project appears in your open editor), or starts one
//    for the duration of the run.
// 3. Replays examples/first-edit/edit.json through the real MCP server (mcp/index.ts) - the same tool calls an AI
//    agent makes: cut the pauses, import captions, grade, graphics, zoom, sounds, QA, look at a frame, export.
// 4. Checks the exported MP4 with ffprobe and prints where it is.
//
// Options: --server-only-if-running  fail instead of starting a server
//          --new-server               always start a server of its own (on a free port), even if one is running
//          --name <project name>      name of the project to create
//          --out <folder>             write the source clip and the results there instead of examples/first-edit
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {config, ROOT} from '../server/config.mjs';

const argv = process.argv.slice(2);
const opt = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const nameArg = opt('--name');
const outArg = opt('--out');
const DIR = path.join(ROOT, 'examples', 'first-edit');
const OUTPUT = outArg ? path.resolve(outArg) : path.join(DIR, 'output');
const SOURCE = outArg ? path.join(OUTPUT, 'source.mp4') : path.join(DIR, 'media', 'source.mp4');

function die(msg: string): never {
  console.error(`\nexample failed: ${msg}`);
  process.exit(1);
}

function run(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, {encoding: 'utf8'});
  if (r.error) die(`could not run ${cmd}: ${r.error.message}. Is it installed? (npm run doctor)`);
  if (r.status !== 0) die(`${cmd} failed:\n${r.stderr}`);
  return r.stdout;
}

// ------------------------------------------------------------------ 1. the source clip
/**
 * 14 s, 1920x1080, 25 fps. Picture: a slowly turning colour gradient, a Mandelbrot zoom in a disc on the right
 * (something to circle and zoom into) and ffmpeg's test pattern with its running source timecode at the bottom left
 * (so you can see where the cuts are). Sound: a hummed two-tone "voice" with two 1.6 s pauses that
 * `remove_silences` will cut. Deterministic: same input every time.
 */
export function makeSourceClip(file = SOURCE) {
  if (fs.existsSync(file)) return file;
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const voiced = 'between(t,0.2,3.2)+between(t,4.8,8.4)+between(t,10,13.8)';
  const voice = `0.22*(sin(2*PI*196*t)+0.6*sin(2*PI*294*t))*(0.55+0.45*sin(2*PI*4.5*t))*(${voiced})`;
  const tmp = `${file}.part.mp4`;
  const args = (codec: string[]) => [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'gradients=s=1920x1080:r=25:d=14:n=3:c0=0x101a3a:c1=0x3b1f6e:c2=0x0e5e63:speed=0.015:seed=7',
    '-f', 'lavfi', '-i', 'mandelbrot=s=720x720:r=25:start_scale=3:end_scale=0.02:maxiter=256',
    '-f', 'lavfi', '-i', 'testsrc2=s=480x270:r=25',
    '-f', 'lavfi', '-i', `aevalsrc='${voice}':s=48000:d=14`,
    '-filter_complex',
    "[1:v]trim=duration=14,format=yuva420p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='if(lte(hypot(X-360,Y-360),350),255,0)'[disc];" +
      '[0:v][disc]overlay=x=1100:y=180[bg];[2:v]trim=duration=14[ts];[bg][ts]overlay=x=140:y=560,format=yuv420p[v]',
    '-map', '[v]', '-map', '3:a',
    ...codec, '-c:a', 'aac', '-b:a', '160k', '-t', '14', '-movflags', '+faststart',
    tmp,
  ];
  // libx264 when this ffmpeg has it, otherwise ffmpeg's own MPEG-4 encoder (some Linux builds leave x264 out)
  const x264 = spawnSync(config.ffmpeg, args(['-c:v', 'libx264', '-preset', 'fast', '-crf', '20']), {encoding: 'utf8'});
  if (x264.error) die(`could not run ${config.ffmpeg}: ${x264.error.message}. Is it installed? (npm run doctor)`);
  if (x264.status !== 0) run(config.ffmpeg, args(['-c:v', 'mpeg4', '-q:v', '3']));
  fs.renameSync(tmp, file);
  return file;
}

// ------------------------------------------------------------------ 2. the Studio server
async function reachable(url: string) {
  try {
    const r = await fetch(`${url}/api/projects`, {signal: AbortSignal.timeout(2000)});
    return r.ok;
  } catch {
    return false;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

async function startServer(): Promise<{url: string; child: ChildProcess}> {
  const port = await freePort();
  // CHOREO_MS=0: nobody is watching this server's editor, so agent edits need not wait for the drag animation
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'server', 'index.ts')], {cwd: ROOT, env: {...process.env, PORT: String(port), STUDIO_HOST: '127.0.0.1', STUDIO_URL: '', CHOREO_MS: '0'}, stdio: ['ignore', 'pipe', 'pipe']});
  let out = '';
  child.stdout!.on('data', (d) => (out += d));
  child.stderr!.on('data', (d) => (out += d));
  const t0 = Date.now();
  while (!out.includes('Studio server on')) {
    if (child.exitCode !== null) die(`the Studio server exited:\n${out}`);
    if (Date.now() - t0 > 90_000) die(`the Studio server did not start within 90 s:\n${out}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  return {url: `http://127.0.0.1:${port}`, child};
}

// ------------------------------------------------------------------ 3. replay the agent's tool calls
type Step = {tool: string; args: Record<string, unknown>; saveImage?: string; waitForExport?: boolean};
type ToolResult = {content: ({type: 'text'; text: string} | {type: 'image'; data: string; mimeType: string})[]; isError?: boolean};

function fill(v: unknown): unknown {
  if (typeof v === 'string') return v.replaceAll('{{dir}}', DIR).replaceAll('{{source}}', SOURCE).replaceAll('{{output}}', OUTPUT);
  if (Array.isArray(v)) return v.map(fill);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
  return v;
}

const textOf = (r: ToolResult) => r.content.filter((c) => c.type === 'text').map((c) => (c as {text: string}).text).join('\n');

async function main() {
  const t0 = Date.now();
  console.log('1/4 generating the source clip with ffmpeg …');
  makeSourceClip();
  console.log(`    ${path.relative(ROOT, SOURCE)}`);

  let url = config.studioUrl;
  let child: ChildProcess | undefined;
  if (!argv.includes('--new-server') && (await reachable(url))) {
    console.log(`2/4 using the Studio server that is already running at ${url}`);
  } else if (argv.includes('--server-only-if-running')) {
    die(`no Studio server at ${url}. Start it with npm start.`);
  } else {
    console.log('2/4 starting a Studio server for this run …');
    ({url, child} = await startServer());
    console.log(`    ${url}`);
  }
  const stop = () => child?.kill('SIGTERM');
  process.on('exit', stop);

  fs.mkdirSync(OUTPUT, {recursive: true});
  const plan = JSON.parse(fs.readFileSync(path.join(DIR, 'edit.json'), 'utf8')) as {steps: Step[]};
  console.log(`3/4 replaying ${plan.steps.length} MCP tool calls through mcp/index.ts …`);
  const client = new Client({name: 'studio-example', version: '1'});
  await client.connect(new StdioClientTransport({command: process.execPath, args: ['--import', 'tsx', path.join(ROOT, 'mcp', 'index.ts')], cwd: ROOT, env: {...(process.env as Record<string, string>), STUDIO_URL: url}, stderr: 'inherit'}));
  let output = '';
  for (const step of plan.steps) {
    const args = fill(step.args) as Record<string, unknown>;
    if (step.tool === 'projects' && nameArg) args.name = nameArg;
    const r = (await client.callTool({name: step.tool, arguments: args})) as ToolResult;
    if (r.isError) die(`${step.tool}: ${textOf(r)}`);
    const t = textOf(r);
    let line = t.replace(/\s+/g, ' ').slice(0, 110);
    if (step.tool === 'remove_silences') {
      const j = JSON.parse(t);
      line = `cut ${j.cut} pauses, ${j.seconds} s`;
    }
    if (step.tool === 'qa_check') {
      const q = JSON.parse(t) as {summary: string; issues: {severity: string; time: number; message: string}[]};
      line = [`QA: ${q.summary}`, ...q.issues.map((i) => `                     ${i.severity} at ${i.time.toFixed(1)} s: ${i.message}`)].join('\n');
    }
    if (step.saveImage) {
      const img = r.content.find((c) => c.type === 'image') as {data: string} | undefined;
      if (!img) die(`${step.tool} returned no image`);
      fs.writeFileSync(path.join(OUTPUT, step.saveImage), Buffer.from(img.data, 'base64'));
      line = `saved ${path.relative(ROOT, path.join(OUTPUT, step.saveImage))}`;
    }
    if (step.waitForExport) {
      const job = JSON.parse(t) as {id: string; output: string};
      output = job.output;
      process.stdout.write(`    ${step.tool.padEnd(16)} rendering `);
      for (;;) {
        await new Promise((res) => setTimeout(res, 1000));
        const s = JSON.parse(textOf((await client.callTool({name: 'export_status', arguments: {jobId: job.id}})) as ToolResult)) as {status: string; progress: number; error?: string; omitted?: string[]; approximated?: string[]};
        process.stdout.write('.');
        if (s.status === 'error') die(`export failed: ${s.error}`);
        if (s.status === 'done') {
          line = `done${s.omitted?.length ? `; left out: ${s.omitted.join('; ')}` : ''}${s.approximated?.length ? `; simplified: ${s.approximated.join('; ')}` : ''}`;
          process.stdout.write('\n');
          break;
        }
      }
    }
    console.log(`    ${step.tool.padEnd(16)} ${line}`);
  }
  await client.close();

  console.log('4/4 checking the result with ffprobe …');
  const probe = JSON.parse(run(config.ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', output])) as {format: {duration: string}; streams: {codec_type: string; codec_name: string; width?: number; height?: number}[]};
  const v = probe.streams.find((s) => s.codec_type === 'video');
  const a = probe.streams.find((s) => s.codec_type === 'audio');
  const dur = Number(probe.format.duration);
  if (!v || !a || !(dur > 5)) die(`the output does not look right: ${JSON.stringify(probe)}`);
  console.log(`    ${v.codec_name} ${v.width}x${v.height}, ${a.codec_name} audio, ${dur.toFixed(1)} s (source: 14.0 s)`);
  console.log(`\nDone in ${Math.round((Date.now() - t0) / 1000)} s. Your edited video:\n  ${output}`);
  if (child) console.log('\nTo look at the project in the editor: npm start, open the address it prints, and pick "Example: first edit".');
  else console.log(`\nThe project "Example: first edit" is open in the editor at ${url}.`);
  stop();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((e) => die(String(e?.message ?? e)));
}
