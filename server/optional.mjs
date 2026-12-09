// Optional components: what is installed, and which feature needs which component.
//
// Studio needs only Node.js and ffmpeg. Graphics and captions are drawn by the built-in overlay renderer
// (server/overlay, a canvas from the npm package @napi-rs/canvas, MIT). Everything below is optional:
//   - The Lottie engine (canvaskit-wasm, BSD-3-Clause, free for everyone) plays Lottie animations. `npm run
//     lottie:install`; it is out of the default install only because the WebAssembly build is about 8 MB.
//   - Remotion (NOT MIT: free for individuals and companies of up to three people, paid above that) adds its
//     frame-exact player in the editor and the storyboard workspace, draws Lottie as well, and (with
//     STUDIO_GRAPHICS=remotion) all graphics, for people who already use it. Nothing in an export needs it any more.
//     It lives in remotion/node_modules and is installed only by `npm run remotion:install`.
//   - Python with a Whisper engine makes automatic captions. Without it, captions come from an imported SRT file.
//
// Plain JavaScript without dependencies so setup, doctor and the server can all use it.
import fs from 'node:fs';
import path from 'node:path';

export const REMOTION_ENABLE = 'npm run remotion:install, then restart Studio';
export const REMOTION_LICENCE = 'Remotion is not MIT-licensed: it is free for individuals and companies of up to three people; larger companies need a paid licence (https://www.remotion.dev/docs/license).';
export const WHISPER_ENABLE = 'install Python 3 and a Whisper engine (pip install faster-whisper, or mlx-whisper on Apple Silicon), then restart Studio';

/** Packages the optional renderer needs, relative to remotion/node_modules. */
export const REMOTION_PACKAGES = ['remotion', '@remotion/renderer', '@remotion/bundler', '@remotion/player', '@remotion/lottie'];

/**
 * Is the optional Remotion renderer installed (in remotion/node_modules) and switched on?
 * @param {{root: string, remotionDisabled?: boolean}} cfg
 */
export function remotionStatus(cfg) {
  const dir = path.join(cfg.root, 'remotion', 'node_modules');
  const missing = REMOTION_PACKAGES.filter((p) => !fs.existsSync(path.join(dir, p, 'package.json')));
  const installed = missing.length === 0;
  let version = '';
  if (installed) {
    try {
      version = JSON.parse(fs.readFileSync(path.join(dir, 'remotion', 'package.json'), 'utf8')).version ?? '';
    } catch {
      /* unreadable package.json: treat as installed without a version */
    }
  }
  const disabled = installed && !!cfg.remotionDisabled;
  const available = installed && !disabled;
  const reason = available ? '' : disabled ? 'Remotion is installed but switched off with STUDIO_REMOTION=off' : 'Remotion is not installed (it is optional)';
  return {installed, available, disabled, version, reason, enable: disabled ? 'remove STUDIO_REMOTION=off and restart Studio' : REMOTION_ENABLE};
}

/**
 * The feature table: which feature needs which optional component, and what happens without it.
 * README.md shows the same table (tests/optional.test.ts keeps them in step).
 * needs: 'ffmpeg' = only the required programs and `npm install`; otherwise the optional component.
 * @type {{feature: string, needs: 'ffmpeg' | 'remotion' | 'remotionGraphics' | 'lottie' | 'whisper', without: string}[]}
 */
export const FEATURES = [
  {feature: 'Import, cut, split, trim, reorder, undo, markers, transcript editing, silence removal, QA', needs: 'ffmpeg', without: '-'},
  {feature: 'MP4 export: several clips, any order, speed and speed ramps, grade, LUTs, zooms, Ken Burns, effects, fades, B-roll, video picture-in-picture, logo, music, ducking, loudness', needs: 'ffmpeg', without: '-'},
  {feature: 'Graphics in exports, drawn by the built-in renderer: title card, lower third, text animations (fade, pop, slide, typewriter, word by word), kinetic typography, shapes (arrow, circle, underline, box, highlighter, tick, cross), counters (with Bengali digits), progress bar, subscribe button, picture-in-picture frames, stat / comment / post cards, icon badges, network, growth chart', needs: 'ffmpeg', without: '-'},
  {feature: 'Captions burned into the picture, in all 19 caption styles (Bengali shaped correctly)', needs: 'ffmpeg', without: '-'},
  {feature: 'Transitions: fade, dip, flash, slide, wipe, zoom, whip and the light leak; camera shake; the VHS look with its scan lines', needs: 'ffmpeg', without: '-'},
  {feature: 'Blur behind glass cards, growth charts and glass captions, and the highlighter multiplied into the picture, from a layer drawn under the graphics', needs: 'ffmpeg', without: '-'},
  {feature: 'Editor preview: cuts, speed, reframe, grade, zooms, transitions, effects, B-roll, and the graphics and captions drawn by the same code as the export (LUTs and the blur behind glass panels are not shown; the export draws both)', needs: 'ffmpeg', without: '-'},
  {feature: 'Agent "eyes": rendered frames, contact sheets (with timestamp labels, drawn by the built-in renderer), scopes, thumbnails', needs: 'ffmpeg', without: '-'},
  {feature: 'Lottie animations (After Effects / Bodymovin, LottieFiles)', needs: 'lottie', without: 'shown as a labelled box in the preview, left out of exports and listed. The optional Remotion renderer draws them too'},
  {feature: 'Frame-exact Remotion player in the editor', needs: 'remotion', without: 'the built-in preview'},
  {feature: 'Graphics in ffmpeg exports drawn by Remotion instead of the built-in renderer (for people who already use Remotion)', needs: 'remotionGraphics', without: 'the built-in renderer draws them'},
  {feature: 'Storyboard workspace (a separate Remotion project you point STORYBOARD_DIR at)', needs: 'remotion', without: 'off; the Storyboard tab says how to turn it on'},
  {feature: 'Automatic captions (speech to text)', needs: 'whisper', without: 'import an SRT file (editor: Import SRT button; agents: the import_srt tool)'},
];

/** How to install the optional Lottie engine: Skia's Skottie, which ships inside canvaskit-wasm. */
export const LOTTIE_ENABLE = 'npm run lottie:install';
export const LOTTIE_LICENCE = 'canvaskit-wasm is BSD-3-Clause: free for everyone, companies included (https://www.npmjs.com/package/canvaskit-wasm).';

export const COMPONENTS = {
  ffmpeg: {label: 'nothing extra (Node.js + ffmpeg)', enable: ''},
  remotion: {label: 'Remotion (optional, not MIT)', enable: REMOTION_ENABLE},
  remotionGraphics: {label: 'Remotion (optional, not MIT) + STUDIO_GRAPHICS=remotion', enable: `${REMOTION_ENABLE}; set STUDIO_GRAPHICS=remotion`},
  lottie: {label: 'the Lottie engine (optional, BSD, free for everyone)', enable: LOTTIE_ENABLE},
  whisper: {label: 'Python + a Whisper engine (optional)', enable: WHISPER_ENABLE},
};

/** The feature table as Markdown (README.md contains exactly this). */
export function featureTableMarkdown() {
  const rows = FEATURES.map((f) => `| ${f.feature} | ${COMPONENTS[f.needs].label} | ${f.without} |`);
  return ['| Feature | Needs | Without it |', '|---|---|---|', ...rows].join('\n');
}
