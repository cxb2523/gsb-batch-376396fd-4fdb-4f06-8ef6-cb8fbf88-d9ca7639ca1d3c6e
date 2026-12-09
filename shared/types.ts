// Core data model. A Project is the single source of truth: the editor UI,
// the Remotion composition, the server and every AI agent read and write it.

export type AssetKind = 'video' | 'audio' | 'image' | 'lottie';

export interface Asset {
  id: string;
  name: string;
  path: string; // absolute path on disk
  kind: AssetKind;
  duration: number; // seconds (0 for images)
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  thumbs?: string[]; // URLs of thumbnails spread over the clip
  peaks?: number[]; // audio waveform peaks 0..1 (~10 per second)
  cleanAudio?: string; // path of the enhanced voice track (denoise, de-ess, EQ, levelled)
  proxy?: string; // small editing copy for smooth preview of 4K files (export always uses the original)
  lufs?: number; // measured integrated loudness
  library?: 'sfx' | 'music' | 'lottie'; // came from the built-in library
}

export type TransitionType = 'none' | 'fade' | 'dip' | 'slide' | 'wipe' | 'zoom' | 'whip' | 'flash' | 'leak';

export type EffectType = 'blur' | 'bw' | 'sepia' | 'grain' | 'glow' | 'chromatic' | 'kenburns' | 'shake' | 'punch' | 'letterbox' | 'mirror' | 'vhs';

export interface Effect {
  id: string;
  type: EffectType;
  amount: number; // 0..1 strength
}

export interface LutRef {
  id: string; // LUT library id
  intensity: number; // 0..1
}

export interface ColorGrade {
  exposure: number; // stops, -2..2
  contrast: number; // 0..2, 1 = neutral
  saturation: number; // 0..2, 1 = neutral
  temperature: number; // -1 (cool) .. 1 (warm)
  tint: number; // -1 (green) .. 1 (magenta)
  lift: RGB; // -0.3..0.3, 0 = neutral (shadows)
  gamma: RGB; // 0.5..2, 1 = neutral (midtones)
  gain: RGB; // 0..2, 1 = neutral (highlights)
  vignette: number; // 0..1
}

export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** A piece of source media on the main (magnetic) track. Segments play back to back. */
export interface Segment {
  id: string;
  assetId: string;
  in: number; // source seconds
  out: number; // source seconds
  volume: number; // 0..2
  focusX: number; // 0..1 framing point used when output aspect differs (reframe)
  focusY: number;
  /** who chose focusX/focusY: absent = never framed (the default centre); 'auto' = auto_reframe; 'manual' = a person */
  framing?: 'auto' | 'manual';
  transition: { type: TransitionType; duration: number }; // applied at the start of the segment
  color?: Partial<ColorGrade>; // per-segment grade on top of the project grade
  speed?: number; // constant playback speed, 1 = normal (0.25..4) – ignored when `ramp` is set
  /** speed ramp: keyframes at SOURCE times, smooth (ease in/out) between them; survives cuts and splits */
  ramp?: {src: number; speed: number}[];
  effects?: Effect[];
  lut?: LutRef; // overrides the project LUT
}

/**
 * Zooms and captions are anchored to SOURCE time, not timeline time,
 * so cutting the main track never breaks them: they follow the footage.
 */
export interface Zoom {
  id: string;
  assetId: string;
  srcStart: number;
  srcEnd: number;
  x: number; // 0..1 point to zoom into
  y: number;
  scale: number; // 1..4
  ease: number; // ramp seconds
}

export interface Word {
  t0: number; // source seconds
  t1: number;
  w: string;
}

export interface Caption {
  id: string;
  assetId: string;
  srcStart: number;
  srcEnd: number;
  text: string;
  words?: Word[];
}

export type CaptionPreset = 'classic' | 'karaoke' | 'lime' | 'stagger' | 'minimal' | 'box' | 'outline' | 'kinetic' | 'neon' | 'lectureBar' | 'underline' | 'gradient' | 'shadow3d' | 'reveal' | 'bounce' | 'duo' | 'glass' | 'tag' | 'focus';

export interface CaptionStyle {
  enabled: boolean;
  preset?: CaptionPreset;
  weight?: number; // 400..900
  font: string;
  size: number; // px at 1080p-height reference
  color: string;
  highlight: string; // colour of the currently spoken word
  background: string; // '' for none
  stroke: number;
  y: number; // 0..1 vertical centre position
  maxWidth: number; // 0..1
  uppercase: boolean;
  animation: 'none' | 'pop' | 'fade';
}

export type OverlayType = 'title' | 'lowerThird' | 'text' | 'image' | 'broll' | 'kinetic' | 'shape' | 'progress' | 'counter' | 'lottie' | 'subscribe' | 'stat' | 'comment' | 'post' | 'icons' | 'network' | 'growth';
export type ShapeKind = 'arrow' | 'circle' | 'underline' | 'box' | 'highlight' | 'check' | 'cross';

/** Overlays live on TIMELINE time (titles, lower thirds, b-roll, stickers). */
export interface Overlay {
  id: string;
  type: OverlayType;
  start: number;
  end: number;
  text?: string;
  subtitle?: string;
  assetId?: string; // image / broll
  in?: number; // broll source start
  x?: number; // 0..1 (text/image centre)
  y?: number;
  w?: number; // 0..1 width (image)
  size?: number;
  color?: string;
  animation?: 'none' | 'fade' | 'pop' | 'slide' | 'typewriter' | 'words' | 'draw';
  muted?: boolean;
  font?: string;
  // shape
  shape?: ShapeKind;
  h?: number; // 0..1 height
  rotation?: number; // degrees
  stroke?: number; // px at 1080p
  // counter
  from?: number;
  to?: number;
  prefix?: string;
  suffix?: string;
  // picture-in-picture frame (image / video overlays)
  radius?: number;
  border?: number;
  borderColor?: string;
  shadow?: boolean;
  // icons: badges that pop one by one (at = seconds after the overlay start)
  items?: {label: string; icon?: string; at?: number}[];
}

export interface AudioClip {
  id: string;
  assetId: string;
  start: number; // timeline seconds
  in: number;
  out: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  duck: boolean; // lower volume while the main track has audio
  lane?: 'music' | 'sfx';
}

export interface Brand {
  primary: string;
  secondary: string;
  text: string;
  font: string;
  logoAssetId?: string;
  logoCorner: 'none' | 'tl' | 'tr' | 'bl' | 'br';
}

export interface Marker {
  id: string;
  time: number;
  label: string;
  color: string;
  kind?: 'note' | 'chapter';
}

export interface Project {
  /**
   * Version of the project-file format (docs/project-format.md). Written on every save; files without it are
   * format 0 (before versioning) and are upgraded when loaded. See shared/project-file.ts.
   */
  formatVersion: number;
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  assets: Asset[];
  segments: Segment[];
  zooms: Zoom[];
  captions: Caption[];
  captionStyle: CaptionStyle;
  overlays: Overlay[];
  audio: AudioClip[];
  color: ColorGrade;
  lut?: LutRef; // project-wide LUT (e.g. S-Log3 → Rec.709 + a look)
  brand: Brand;
  markers: Marker[];
  updatedAt: number;
}

/** Where an edit happened – used to move the agent's cursor in the UI. */
export interface Locus {
  time: number;
  lane: 'main' | 'zoom' | 'caption' | 'overlay' | 'broll' | 'grade' | 'voice' | 'audio' | 'sfx' | 'preview' | 'color' | 'captionStyle' | 'mix' | 'brand' | 'media' | 'library';
}

export interface Activity {
  id: string;
  agent: string;
  text: string;
  at?: Locus;
  ts: number;
  kind?: 'edit' | 'look'; // look = an agent only announced what it is looking at (no edit)
  details?: {target: string; kind: 'add' | 'remove' | 'change'; field?: string; from?: string; to?: string; delta?: string}[];
}
