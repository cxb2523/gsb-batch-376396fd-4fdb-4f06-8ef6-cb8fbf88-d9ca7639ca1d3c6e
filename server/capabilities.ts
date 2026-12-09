// What this installation can do right now: the optional components (the Lottie engine, Whisper, Remotion)
// and the feature table that says which feature needs which of them. Served at GET /api/capabilities for the editor
// UI and the MCP tools, so both can show unavailable features with one plain line on why and how to enable them.
import {config} from './config.mjs';
import {remotionStatus, FEATURES, COMPONENTS, WHISPER_ENABLE, REMOTION_LICENCE, LOTTIE_ENABLE, LOTTIE_LICENCE} from './optional.mjs';
import {detectWhisper} from './prereqs.mjs';
import {lottieDir, lottieVersion} from './overlay/lottie';

let whisperCache: {at: number; v: ReturnType<typeof detectWhisper>} | null = null;

/** Transcription backends (cached for a minute; `fresh` re-checks, e.g. right before transcribing). */
export function whisperStatus(fresh = false) {
  if (fresh || !whisperCache || Date.now() - whisperCache.at > 60_000) whisperCache = {at: Date.now(), v: detectWhisper(config)};
  const w = whisperCache.v;
  const available = w.engines.length > 0;
  const reason = available ? '' : !w.python ? `Python ("${config.python}") was not found` : 'no Whisper engine is installed for Python';
  return {available, engines: w.engines, python: w.python, reason, enable: WHISPER_ENABLE, fallback: 'import an SRT file (editor: Import SRT next to Auto captions; agents: the import_srt tool)'};
}

/** One plain line for when automatic captions cannot run. */
export function whisperMissing(): string {
  const w = whisperStatus();
  return `Automatic captions are unavailable: ${w.reason}. Import an SRT file instead, or to enable them: ${w.enable}.`;
}

export function capabilities() {
  const r = remotionStatus(config);
  const w = whisperStatus();
  const lottie = !!lottieDir();
  const have = {ffmpeg: true, remotion: r.available, remotionGraphics: r.available && config.graphics === 'remotion', whisper: w.available, lottie};
  // who draws graphics and captions in exports: the built-in canvas renderer, or Remotion when asked for and present
  const graphics = config.graphics === 'remotion' && r.available ? 'remotion' : 'builtin';
  const graphicsNote = config.graphics === 'remotion' && !r.available ? `STUDIO_GRAPHICS=remotion is set, but ${r.reason.charAt(0).toLowerCase()}${r.reason.slice(1)}: using the built-in renderer` : '';
  return {
    renderer: graphics === 'remotion' ? 'ffmpeg + Remotion graphics' : `ffmpeg + built-in graphics${lottie ? ' + the Lottie engine' : r.available ? ' (+ Remotion for Lottie)' : ''}`,
    graphics: {by: graphics, requested: config.graphics, note: graphicsNote},
    remotion: {available: r.available, installed: r.installed, version: r.version, reason: r.reason, enable: r.enable, licence: REMOTION_LICENCE},
    whisper: w,
    lottie: {available: lottie, version: lottieVersion(), reason: lottie ? '' : 'the Lottie engine is not installed (it is optional)', enable: LOTTIE_ENABLE, licence: LOTTIE_LICENCE},
    features: FEATURES.map((f) => ({...f, needsLabel: COMPONENTS[f.needs].label, available: have[f.needs], enable: COMPONENTS[f.needs].enable})),
  };
}
export type Capabilities = ReturnType<typeof capabilities>;
