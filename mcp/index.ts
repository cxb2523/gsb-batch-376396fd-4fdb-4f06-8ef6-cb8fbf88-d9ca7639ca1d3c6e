#!/usr/bin/env node
// MCP server: gives Claude (and its sub-agents) eyes and hands on the Studio editor.
// Every call carries an `agent` name, so the editor shows a coloured cursor per agent.
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import fs from 'node:fs';
import {config} from '../server/config.mjs';

// STUDIO_URL, or built from PORT / STUDIO_HOST (environment or .env in the repo folder)
const BASE = config.studioUrl;
const DEFAULT_AGENT = process.env.STUDIO_AGENT ?? 'claude';

type Content = {type: 'text'; text: string} | {type: 'image'; data: string; mimeType: string};
const text = (v: unknown): {content: Content[]} => ({content: [{type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 1)}]});

async function api(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) {
  let res: Response;
  try {
    res = await fetch(BASE + path, {method, headers: {'content-type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  } catch {
    throw new Error(`The Studio server is not reachable at ${BASE}. Start it with "npm start" in the Studio folder (or set STUDIO_URL).`);
  }
  const ct = res.headers.get('content-type') ?? '';
  if (!res.ok) {
    const err = ct.includes('json') ? (await res.json()).error : await res.text();
    throw new Error(`${res.status}: ${err}`);
  }
  if (ct.startsWith('image/')) return {image: Buffer.from(await res.arrayBuffer()).toString('base64'), mime: ct.split(';')[0]};
  if (ct.includes('json')) return res.json();
  return res.text();
}
const qs = (o: Record<string, unknown>) =>
  '?' +
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');
const image = async (path: string, caption: string) => {
  const r = (await api('GET', path)) as {image: string; mime: string};
  return {content: [{type: 'image', data: r.image, mimeType: r.mime} as Content, {type: 'text', text: caption} as Content]};
};

const agent = z.string().optional().describe('Your agent name, e.g. "cut", "zoom", "subs", "color", "brand", "qa". Shown as your cursor in the editor.');
const project = z.string().optional().describe('Project id (defaults to the project open in the editor)');

// The HTTP API answers with the whole Asset / Project, which carries the waveform (`peaks`: hundreds of numbers) and
// the thumbnail URLs. An agent cannot use either, and they cost thousands of tokens on every import, so the MCP layer
// returns the same short shape `studio_overview` uses. The HTTP API itself is unchanged: the editor needs the rest.
type RawAsset = {id: string; name: string; kind: string; duration: number; width: number; height: number; fps: number; hasAudio: boolean; cleanAudio?: string};
const assetBrief = (a: RawAsset) => ({id: a.id, name: a.name, kind: a.kind, duration: +Number(a.duration ?? 0).toFixed(2), size: `${a.width}x${a.height}`, fps: a.fps, audio: a.hasAudio, voiceEnhanced: !!a.cleanAudio});
type RawProject = {id: string; name: string; width: number; height: number; fps: number; segments?: unknown[]; captions?: unknown[]; overlays?: unknown[]; audio?: unknown[]; assets?: RawAsset[]};
const projectBrief = (p: RawProject) => ({
  id: p.id,
  name: p.name,
  format: `${p.width}x${p.height}@${p.fps}`,
  segments: p.segments?.length ?? 0,
  captions: p.captions?.length ?? 0,
  overlays: p.overlays?.length ?? 0,
  audio: p.audio?.length ?? 0,
  assets: (p.assets ?? []).map(assetBrief),
  note: 'call studio_overview for the full timeline',
});

const server = new McpServer(
  {name: 'studio', version: '0.1.0'},
  {
    instructions: `Studio is a video editor. Timeline model:
- MAIN track = segments of source footage played back-to-back (magnetic). Cutting a range closes the gap.
- Zooms and captions are anchored to the source footage, so they follow it when you cut.
- Overlays (title, lowerThird, text, image, broll) and audio use timeline seconds.
All times in tools are TIMELINE seconds unless a parameter says "source".
Workflow: studio_overview → look (view_sheet / view_frame / get_transcript) → edit → verify with view_frame (mode=render) → export.
For parallel work split by responsibility and give each sub-agent its own agent name (cut, zoom, subs, color, brand, mix, motion, qa).
Do cutting first (it moves timeline times), then zooms/overlays/audio/colour in parallel, then QA.
If the footage is a different shape from the project (16:9 clips in a 9:16 reel, say), run \`auto_reframe\` after cutting: a centred crop of a 16:9 shot keeps about a third of the width, which is usually the wall behind the speaker, and the export will succeed with nobody in it. Then LOOK at a frame (view_frame mode=render) before going on - never ship a reel you have not seen.
Call \`library\` to see LUTs, sounds, effects, transitions, caption presets and saved presets.
Graphics go on the word that earns them, read from the transcript, and never over the face (default y ~0.62 is chest height). Captions are proofread before they go on screen - never put an unchecked automatic transcription in front of a viewer.
Recipes per kind of job (lecture, reel, captions, graphics, colour, batch), with the mistakes each one invites, are in docs/agent-guide.md in the Studio repository.
Optional components: call \`capabilities\` once, and believe it over any assumption. Every graphic, caption style, transition, camera shake and picture-in-picture move is drawn by the built-in renderer: Remotion is NOT needed for them, so never tell the user to install it for those. Lottie animations need the free Lottie engine (\`npm run lottie:install\`). Without a Whisper engine, \`transcribe\` is unavailable - use \`import_srt\`.`
  },
);

server.registerTool('capabilities', {description: 'What this Studio installation can do: renderer (ffmpeg + the built-in graphics renderer, plus the optional Lottie engine and Remotion if installed), automatic captions (Whisper) or SRT import only, and which of the few remaining features needs which optional component. Each unavailable item has one line on why and how to enable it. Call this before telling the user to install anything.'}, async () => {
  const c = (await api('GET', '/api/capabilities')) as {renderer: string; remotion: {available: boolean; reason: string; enable: string}; lottie: {available: boolean; version?: string; reason: string; enable: string}; whisper: {available: boolean; engines: string[]; reason: string; enable: string; fallback: string}; graphics: {by: string; note: string}; features: {feature: string; available: boolean; needsLabel: string; without: string; enable: string}[]};
  return text({
    renderer: c.renderer,
    remotion: c.remotion.available ? 'available' : `unavailable: ${c.remotion.reason}. To enable: ${c.remotion.enable}. Nothing in an export needs it: it adds a frame-exact player in the editor and the storyboard workspace. Never suggest installing it to get a look`,
    lottieAnimations: c.lottie.available ? `available (the free Lottie engine${c.lottie.version ? ` ${c.lottie.version}` : ''})` : `unavailable: ${c.lottie.reason}. To enable: ${c.lottie.enable} (free for everyone)`,
    automaticCaptions: c.whisper.available ? `available (${c.whisper.engines.join(', ')})` : `unavailable: ${c.whisper.reason}. Instead: ${c.whisper.fallback}`,
    graphics: c.graphics.by === 'remotion' ? 'drawn by Remotion (STUDIO_GRAPHICS=remotion)' : `drawn by the built-in renderer: every graphic and caption style, with no optional component${c.graphics.note ? `. ${c.graphics.note}` : ''}`,
    unavailableFeatures: c.features.filter((f) => !f.available).map((f) => `${f.feature} - needs ${f.needsLabel}; without it: ${f.without}`),
  });
});
server.registerTool('studio_overview', {description: 'Full timeline state: format, duration, segments, zooms, overlays, audio, grade, assets (with ids).', inputSchema: {project}}, async ({project}) => text(await api('GET', '/api/timeline' + qs({project}))));
server.registerTool('review_notes', {description: 'Frame review notes the user left in the editor: time or range, x/y point and drawn area on the frame (0..1), what to change, the caption spoken there, and picture paths (crop = close-up of the drawing). Default status=sent = waiting for you; fixed = you replied, waiting for the user; reopened = the user says it is still there (read history for the reply).', inputSchema: {status: z.enum(['open', 'sent', 'fixed', 'approved', 'reopened']).optional()}}, async ({status}) => text(await api('GET', '/api/notes' + qs({status: status ?? 'sent'}))));
server.registerTool('resolve_note', {description: 'After fixing a review note, mark it fixed and say in one short line what you changed, with numbers (the user then approves it or sends it back as still there).', inputSchema: {id: z.string(), resolution: z.string(), agent}}, async ({id, resolution, agent: a}) => text(await api('POST', `/api/notes/${id}/resolve`, {resolution, agent: a ?? DEFAULT_AGENT})));

server.registerTool(
  'projects',
  {description: 'List projects, or open/create one. action=list|open|create; action defaults to list, so `projects` with no arguments lists them. Opening or creating returns a short summary - call studio_overview for the full timeline.', inputSchema: {action: z.enum(['list', 'open', 'create']).default('list'), id: z.string().optional(), name: z.string().optional(), preset: z.string().optional()}},
  async ({action, id, name, preset}) => {
    if (action === 'list') return text(await api('GET', '/api/projects'));
    if (action === 'open') {
      if (!id) throw new Error('projects action=open needs `id` (call projects with no arguments to list the projects and their ids)');
      return text(projectBrief((await api('POST', `/api/projects/${id}/open`)) as RawProject));
    }
    return text(projectBrief((await api('POST', '/api/projects', {name, preset})) as RawProject));
  },
);

server.registerTool(
  'import_media',
  {
    description: 'Import video/audio/image files by absolute path. Takes `paths` (a list, or one path as a plain string) or `path` for a single file. addToTimeline appends videos/images to the main track (first video also sets project size/fps).',
    inputSchema: {
      paths: z.union([z.string(), z.array(z.string())]).optional().describe('absolute paths, or one absolute path as a string'),
      path: z.string().optional().describe('one absolute path (same as paths with a single file)'),
      addToTimeline: z.boolean().default(false),
      project,
      agent,
    },
  },
  async ({paths, path: one, addToTimeline, project, agent: a}) => {
    const list = (Array.isArray(paths) ? paths : paths ? [paths] : []).concat(one ? [one] : []);
    if (!list.length) throw new Error('give `path` (one absolute file path) or `paths` (a list of absolute file paths)');
    const assets = (await api('POST', '/api/import', {paths: list, addToTimeline, project, agent: a ?? DEFAULT_AGENT})) as RawAsset[];
    return text(assets.map(assetBrief));
  },
);

// ------------------------------------------------------------------ eyes
server.registerTool(
  'view_frame',
  {
    description: 'SEE one frame. mode=render shows what the export will look like (grade, zoom, captions, graphics; drawn by the built-in graphics renderer, or by Remotion with STUDIO_GRAPHICS=remotion). mode=source shows the raw footage at that timeline time. Pass asset + time to look at raw source time of an asset.',
    inputSchema: {time: z.number(), mode: z.enum(['render', 'source']).default('render'), asset: z.string().optional().describe('asset id: time becomes SOURCE seconds of that asset'), project, agent},
  },
  async ({time, mode, asset, project, agent: a}) => image('/api/frame' + qs({time, mode, asset, project, agent: a ?? DEFAULT_AGENT, scale: 0.5, width: 960}), `frame @ ${time}s (${asset ? 'source of ' + asset : mode})`),
);
server.registerTool(
  'view_sheet',
  {description: 'SEE a contact sheet: `count` frames evenly spread between start and end, each labelled with its time. Best way to scan long footage quickly (e.g. find when the board changes).', inputSchema: {start: z.number().optional(), end: z.number().optional(), count: z.number().min(2).max(24).default(12), asset: z.string().optional().describe('look at an asset in SOURCE seconds instead of the timeline'), project, agent}},
  async ({start, end, count, asset, project, agent: a}) => image('/api/sheet' + qs({start, end, count, asset, project, agent: a ?? DEFAULT_AGENT}), `contact sheet ${start ?? 0}–${end ?? 'end'}s, ${count} frames`),
);
server.registerTool(
  'view_scope',
  {description: 'Colour scopes of the rendered frame: waveform (exposure / clipping), vectorscope (saturation / skin tone line), histogram.', inputSchema: {time: z.number(), kind: z.enum(['waveform', 'vectorscope', 'histogram']).default('waveform'), project}},
  async ({time, kind, project}) => image('/api/scope' + qs({time, kind, project, agent: 'color'}), `${kind} @ ${time}s`),
);
server.registerTool(
  'get_transcript',
  {description: 'Captions/transcript with TIMELINE times (after cuts). Use to find mistakes, retakes, filler words, key moments, reel-worthy hooks.', inputSchema: {start: z.number().optional(), end: z.number().optional(), project}},
  async ({start, end, project}) => text(await api('GET', '/api/transcript' + qs({start, end, project}))),
);

// ------------------------------------------------------------------ analysis
server.registerTool(
  'transcribe',
  {description: 'Needs the optional Python + Whisper engine (see capabilities); without it this returns a one-line error - use import_srt instead. Run Whisper speech-to-text on an asset (default: first main-track asset) and set word-timed captions. Language: "auto" (default) detects it — English videos get English captions, Bangla videos Bangla captions; force with "bn" or "en".', inputSchema: {assetId: z.string().optional(), language: z.string().default('auto'), model: z.string().optional(), maxWords: z.number().default(6), project, agent}},
  async ({assetId, language, model, maxWords, project, agent: a}) => text(await api('POST', '/api/transcribe', {assetId, language, model, maxWords, project, agent: a ?? 'subs'})),
);
server.registerTool(
  'import_srt',
  {description: 'Load captions from an SRT file (absolute `path`) or SRT text (`srt`). Times are relative to the source asset (default: the first main-track asset). Works without any transcription engine.', inputSchema: {srt: z.string().optional(), path: z.string().optional().describe('absolute path of an .srt file'), assetId: z.string().optional(), project, agent}},
  async ({srt, path: file, assetId, project, agent: a}) => {
    if (!srt && !file) throw new Error('give either srt (the text) or path (an .srt file)');
    const body = srt ?? fs.readFileSync(String(file), 'utf8');
    return text(await api('POST', '/api/captions/srt', {srt: body, assetId, project, agent: a ?? 'subs'}));
  },
);
server.registerTool(
  'find_silences',
  {description: 'Detect silent ranges on the main track (TIMELINE seconds).', inputSchema: {noiseDb: z.number().default(-35), minDuration: z.number().default(0.6), project, agent}},
  async ({noiseDb, minDuration, project, agent: a}) => text(await api('POST', '/api/analyze/silences', {noiseDb, minDuration, project, agent: a ?? 'cut'})),
);
server.registerTool(
  'find_scenes',
  {description: 'Detect visual scene changes in an asset (SOURCE seconds). Useful to find when the board/slide changes.', inputSchema: {assetId: z.string(), threshold: z.number().default(0.3), project}},
  async ({assetId, threshold, project}) => text(await api('POST', '/api/analyze/scenes', {assetId, threshold, project})),
);
server.registerTool(
  'measure_loudness',
  {description: 'Integrated loudness (LUFS) of an asset.', inputSchema: {assetId: z.string(), project}},
  async ({assetId, project}) => text(await api('POST', '/api/analyze/loudness', {assetId, project})),
);

// ------------------------------------------------------------------ hands
const opsDoc = `Ops (all times TIMELINE seconds):
MAIN TRACK: insert_segment{assetId,in,out,index?} (in/out SOURCE s) | update_segment{id,patch:{in?,out?,volume?,focusX?,focusY?,transition?:{type,duration}}} | delete_segment{id} | move_segment{id,index} | split_at{time} | ripple_delete{start,end,reason?} | ripple_delete_many{ranges:[{start,end}],reason?} | keep_range{start,end} | set_speed{segmentId,speed 0.25..4} | set_ramp{segmentId, preset?: speed-up-middle|slowmo-hit|ramp-up|ramp-down|whoosh-in|whoosh-out|pulse, fractions?: [[0..1 of clip, speed],...], points?: [{src,speed}]} (no preset/points = remove; smooth eased speed curve, speeds 0.1–16; split the clip first to ramp only part of it)
  transitions (incoming, on the later clip): none|fade|dip|slide|wipe|zoom|whip|flash|leak - all drawn by ffmpeg, nothing optional needed
EFFECTS: add_effect{segmentId|'all',effect,amount 0..1} effect = blur|bw|sepia|grain|glow|chromatic|kenburns|shake|punch|letterbox|mirror|vhs | update_effect{segmentId,id,amount} | remove_effect{segmentId,id}
COLOUR: set_lut{lut:{id,intensity}|null,segmentId?} (ids from \`library\`; Sony S-Log3 footage → slog3-rec709 at 1.0 first) | set_color{patch:{exposure,contrast,saturation,temperature,tint,lift:{r,g,b},gamma:{r,g,b},gain:{r,g,b},vignette},segmentId?} | reset_color{segmentId?}
ZOOM: add_zoom{start,end,x,y,scale,ease?} (x,y 0..1 point; scale 1..4) | update_zoom{id,patch} | delete_zoom{id}
CAPTIONS: add_caption{start,end,text} | update_caption{id,text?,words?:[{t0,t1,w}] (proofread words and keep their timing)} | delete_caption{id} | set_caption_style{patch:{enabled,preset,font,size,weight,color,highlight,background,stroke,y,maxWidth,uppercase,animation:'none'|'pop'|'fade'}}
  caption presets: classic|karaoke|lime|stagger|minimal|box|outline|kinetic(one word at a time)|neon|lectureBar(board classes)|underline|gradient|shadow3d|reveal|bounce|duo|glass|tag(sticker tags)|focus
OVERLAYS: add_overlay{overlay:{type,start,end,...}} | update_overlay{id,patch} | delete_overlay{id}
  title{text,subtitle} | lowerThird{text,subtitle} | text{text,x,y,size,color,font,animation:none|fade|pop|slide|typewriter|words}
  MOTION GRAPHICS - drawn by the built-in renderer (frames, preview and exports), with no optional component; only lottie needs one (the free Lottie engine):
  kinetic{text ("*word*" = accent colour, "\\n" = line break),x,y,size,rotation,font} – big stacked motion typography for hooks
  shape{shape:arrow|circle|underline|box|highlight|check|cross,x,y,w,h,rotation,color,stroke} – draws itself on; use to point at board text
  counter{from,to,prefix,suffix,text,x,y,size} | progress{size,color} (set start 0, end = duration) | subscribe{text,subtitle,x,y}
  stat{from,to,prefix,suffix,text (label),subtitle,x,y,size (% scale, 100),color} – glass stat card that counts up (default y 0.63 = chest; never over the face) | comment{text (the comment),subtitle (@name),x,y,size,rotation} – social comment bubble typing in + heart (default y 0.62; keep faces clear)
  post{text (big line on the media),subtitle (@handle),from,to (likes count up),x,y,size,rotation} – social post card with climbing likes + heart pops ("social media", "audience", "followers")
  icons{items:[{label,icon:briefcase|user|book|users|heart|star|rocket|mic|camera|globe|trending|sparkles|target|lightbulb|play|home|graduation|building|tools, at (s after start)}],x,y,size,color} – glowing badges popping on each spoken word (lists of 2-4 things)
  network{text,subtitle,color,x,y (ring centre = the speaker's face),size (ring scale %)} – community orbit scene: speaker's face stays visible in a glowing ring, the rest darkens, people nodes orbit; 1.3-2 s; don't overlap a zoom ("community", "people", "network", "connect")
  growth{text,x,y,size,color} – growth line chart that draws upward ("opportunities", "results", "growth")
  lottie{assetId,x,y,w} – a Lottie/Bodymovin JSON animation; needs the free Lottie engine (npm run lottie:install) or Remotion, and is left out of the export with a note if neither is there (see capabilities)
  image{assetId,x,y,w,h,radius,border,borderColor,shadow,rotation,animation: none|fade|pop|slide} (picture-in-picture; a video asset animates and rotates too - frame and picture move together on the same spring) | broll{assetId,in,muted}
AUDIO: add_audio{clip:{assetId,start,in,out,volume,fadeIn,fadeOut,duck,lane:'music'|'sfx'}} | update_audio{id,patch} | delete_audio{id}  (library sounds: use add_sfx tool)
OTHER: set_meta{name?,width?,height?,fps?} | set_brand{patch:{primary,secondary,text,font,logoAssetId,logoCorner}} | add_marker{time,label,kind:'note'|'chapter'} | delete_marker{id} | apply_preset{name: lecture|reel|square|ad|cinematic}
Fonts: Hind Siliguri, Anek Bangla, Baloo Da 2, Noto Sans Bengali, Noto Serif Bengali, Tiro Bangla, Galada, Mina, Atma, Inter, Bebas Neue, Anton, Montserrat, Poppins, Oswald, Fraunces, Permanent Marker (Latin fonts fall back to Hind Siliguri for Bengali).`;

server.registerTool(
  'edit',
  {
    // `op` as well as `ops`, and a bare object for `ops`: one change is the common case and the singular is the
    // natural guess, so guessing it should work rather than fail with a schema error.
    description: `Apply one or more edit ops atomically (one undo step). Pass \`ops\` (a list) or \`op\` (one). ${opsDoc}`,
    inputSchema: {ops: z.union([z.record(z.string(), z.any()), z.array(z.record(z.string(), z.any()))]).optional(), op: z.record(z.string(), z.any()).optional(), project, agent},
  },
  async ({ops, op, project, agent: a}) => {
    const list = [...(op ? [op] : []), ...(Array.isArray(ops) ? ops : ops ? [ops] : [])];
    if (!list.length) throw new Error('give `ops` (a list of edit ops) or `op` (a single one)');
    return text(await api('POST', '/api/op', {ops: list, project, agent: a ?? DEFAULT_AGENT}));
  },
);
server.registerTool(
  'remove_silences',
  {description: 'Detect silences and cut them, leaving `padding` seconds of breathing room on each side. Returns what was cut.', inputSchema: {noiseDb: z.number().default(-35), minDuration: z.number().default(0.7), padding: z.number().default(0.15), project, agent}},
  async ({noiseDb, minDuration, padding, project, agent: a}) => {
    const who = a ?? 'cut';
    const sil = (await api('POST', '/api/analyze/silences', {noiseDb, minDuration, project, agent: who})) as {start: number; end: number}[];
    const ranges = sil.map((r) => ({start: r.start + padding, end: r.end - padding})).filter((r) => r.end - r.start > 0.1);
    if (!ranges.length) return text('no silences to cut');
    const r = await api('POST', '/api/op', {ops: [{type: 'ripple_delete_many', ranges, reason: 'silence'}], project, agent: who});
    return text({cut: ranges.length, seconds: +ranges.reduce((x, y) => x + y.end - y.start, 0).toFixed(2), result: r});
  },
);
server.registerTool(
  'undo',
  {description: 'Undo or redo the last edit.', inputSchema: {redo: z.boolean().default(false), project, agent}},
  async ({redo, project, agent: a}) => text(await api('POST', redo ? '/api/redo' : '/api/undo', {project, agent: a ?? DEFAULT_AGENT})),
);
server.registerTool(
  'announce',
  {description: 'Move your cursor and post a line in the editor activity panel (tell the human what you are doing). lane = timeline lane, or a panel: preview, color, captionStyle, mix, brand, media, library.', inputSchema: {text: z.string(), time: z.number().default(0), lane: z.enum(['main', 'zoom', 'caption', 'overlay', 'audio', 'sfx', 'preview', 'color', 'captionStyle', 'mix', 'brand', 'media', 'library']).default('main'), project, agent}},
  async ({text: t, time, lane, project, agent: a}) => text(await api('POST', '/api/presence', {text: t, at: {time, lane}, project, agent: a ?? DEFAULT_AGENT})),
);

server.registerTool(
  'get_words',
  {description: 'Word-level transcript with TIMELINE times – use for precise cuts (retakes, filler words, mid-word cut checks).', inputSchema: {start: z.number().optional(), end: z.number().optional(), project}},
  async ({start, end, project}) => text(await api('GET', '/api/words' + qs({start, end, project}))),
);
server.registerTool(
  'qa_check',
  {description: 'Automatic quality check of the edit: cuts inside words, flash cuts, captions too fast/long/overlapping, graphics overlapping, soft zooms, leftover long pauses, voice/music levels. Each issue has a time and often a ready `fix` op you can pass to `edit`. Run before every export.', inputSchema: {project, agent}},
  async ({project, agent: a}) => text(await api('GET', '/api/qa' + qs({project, agent: a ?? 'qa'}))),
);
server.registerTool(
  'auto_reframe',
  {
    description:
      'Frame the shot on the person when the clip is a different shape from the project (16:9 footage in a 9:16 reel, and the like). Cropping 16:9 to 9:16 throws away about two thirds of the width, and the default centre is usually the wall behind the speaker - the export succeeds and the reel is of a curtain. This finds the subject in each moment, cuts the clip where the speaker changes (set split=false to keep the cuts as they are) and sets each piece\'s focus. Only clips still on the default centre are touched: a clip framed by hand (focusX/focusY set through edit or the inspector) is left as it is. One source referenced by several clips is analysed once, and a repeat is reproducible. Returns a confidence per clip; look at anything below 0.6 with view_frame mode=render. Run it after cutting and before graphics, and whenever qa_check reports `unframed-crop`.',
    inputSchema: {segmentId: z.string().optional(), split: z.boolean().default(true), project, agent},
  },
  async ({segmentId, split, project, agent: a}) => text(await api('POST', '/api/analyze/reframe', {segmentId, split, project, agent: a ?? 'cut'})),
);
server.registerTool('library', {description: 'List LUTs, sound effects, music beds, effects, transitions, caption presets, shapes and saved presets.'}, async () => text(await api('GET', '/api/library')));
server.registerTool(
  'add_sfx',
  {description: 'Put a library sound on the timeline: sfx (whoosh, swoosh, riser, impact, pop, click, ding, notify, bassdrop, correct, wrong) at `start`, or a music bed (soft-pad, upbeat-pulse) from `start` to the end with ducking.', inputSchema: {id: z.string(), start: z.number().default(0), volume: z.number().optional(), project, agent}},
  async ({id, start, volume, project, agent: a}) => text(await api('POST', '/api/sfx/add', {id, start, volume, project, agent: a ?? 'mix'})),
);
server.registerTool(
  'enhance_voice',
  {description: 'Clean the voice of the main-track footage: denoise, de-ess, compress, presence EQ, level to −16 LUFS. off=true restores the original audio.', inputSchema: {assetId: z.string().optional(), strength: z.number().min(0).max(1).default(0.5), off: z.boolean().optional(), project, agent}},
  async ({assetId, strength, off, project, agent: a}) => text(await api('POST', '/api/audio/enhance', {assetId, strength, off, project, agent: a ?? 'mix'})),
);
server.registerTool('loudness', {description: 'Loudness (LUFS) of voice and music/sfx clips. Voice ≈ −16, music 15–20 dB lower.', inputSchema: {project, agent}}, async ({project, agent: a}) => text(await api('GET', '/api/loudness' + qs({project, agent: a ?? 'mix'}))));
server.registerTool(
  'presets',
  {description: 'Save the current project style (format, captions, grade/LUT, brand, intro/outro graphics) as a reusable preset / series template – with a written style spec in `description` (pacing, transitions, SFX…) – or apply a saved one.', inputSchema: {action: z.enum(['save', 'apply']), name: z.string(), description: z.string().optional(), project, agent}},
  async ({action, name, description, project, agent: a}) => text(await api('POST', action === 'save' ? '/api/user-presets' : '/api/user-presets/apply', {name, description, project, agent: a ?? DEFAULT_AGENT})),
);
server.registerTool('chapters', {description: 'YouTube chapter list from chapter markers (add them with edit → add_marker kind "chapter").', inputSchema: {project}}, async ({project}) => text(await api('GET', '/api/chapters' + qs({project}))));
server.registerTool(
  'thumbnail',
  {description: 'Render a thumbnail JPG from the frame at `time` with a big title (kinetic typography; "*word*" = accent colour). Returns the file path; look at it with view_frame-like judgement before delivering.', inputSchema: {time: z.number(), title: z.string().optional(), x: z.number().optional(), y: z.number().optional(), size: z.number().optional(), font: z.string().optional(), project, agent}},
  async (args) => text(await api('POST', '/api/thumbnail', {...args, agent: args.agent ?? 'brand'})),
);
server.registerTool(
  'batch',
  {description: 'Process many videos without AI decisions: each becomes a project → preset → voice enhance → silence cut → captions → export. Use for bulk first passes; then refine individual projects with agents.', inputSchema: {paths: z.array(z.string()), preset: z.string().optional(), outputDir: z.string().optional(), steps: z.object({silence: z.boolean(), transcribe: z.boolean(), enhance: z.boolean(), export: z.boolean()}).partial().optional()}},
  async (args) => text(await api('POST', '/api/batch', args)),
);
server.registerTool('batch_status', {description: 'Progress of a batch job.', inputSchema: {id: z.string()}}, async ({id}) => text(await api('GET', `/api/batch/${id}`)));

// ------------------------------------------------------------------ clipper & export
server.registerTool(
  'create_clip',
  {description: 'CLIPPER: make a new project (e.g. a 9:16 reel) from a timeline range of the current project. Captions, zooms and overlays come along; preset reformats it.', inputSchema: {start: z.number(), end: z.number(), name: z.string().optional(), preset: z.string().default('reel'), focusX: z.number().optional().describe('0..1 horizontal framing for vertical crop'), project, agent}},
  async (args) => text(await api('POST', '/api/clip', {...args, agent: args.agent ?? 'clipper'})),
);
server.registerTool(
  'export_video',
  {description: 'Render the project to MP4 (H.264, loudness-normalised to -14 LUFS). engine "ffmpeg" (alias "fast") needs only ffmpeg; "remotion" needs the optional Remotion renderer; "auto" uses ffmpeg unless it would leave something out and Remotion is installed. The job lists anything the ffmpeg renderer left out (omitted) or simplified (approximated). Returns a job id; poll with export_status.', inputSchema: {output: z.string().optional().describe('absolute output path'), start: z.number().optional(), end: z.number().optional(), engine: z.enum(['auto', 'ffmpeg', 'fast', 'remotion']).default('auto'), normalizeAudio: z.boolean().default(true), project, agent}},
  async (args) => text(await api('POST', '/api/export', {...args, agent: args.agent ?? DEFAULT_AGENT})),
);
server.registerTool('export_status', {description: 'Progress of an export job.', inputSchema: {jobId: z.string()}}, async ({jobId}) => text(await api('GET', `/api/jobs/${jobId}`)));

await server.connect(new StdioServerTransport());
