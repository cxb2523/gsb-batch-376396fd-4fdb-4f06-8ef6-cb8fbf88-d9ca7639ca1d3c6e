import type {Project} from './types';

export interface Preset {
  label: string;
  description: string;
  apply: (p: Project) => void;
}

/** Style presets: one click sets format, captions, grade and pacing defaults. */
export const PRESETS: Record<string, Preset> = {
  lecture: {
    label: 'Lecture 16:9',
    description: 'Course lecture: 1920×1080, calm captions at the bottom, natural grade.',
    apply(p) {
      p.width = 1920;
      p.height = 1080;
      Object.assign(p.captionStyle, {enabled: true, size: 50, y: 0.88, background: 'rgba(0,0,0,0.55)', highlight: '#ffd400', animation: 'fade', uppercase: false, maxWidth: 0.8, stroke: 0});
      Object.assign(p.color, {contrast: 1.05, saturation: 1.05, vignette: 0.15});
      for (const s of p.segments) {
        s.focusX = 0.5;
        s.focusY = 0.5;
        s.framing = undefined; // back to "never framed", so a later auto_reframe may pick it up
      }
    },
  },
  reel: {
    label: 'Reel 9:16 energetic',
    description: 'Shorts/Reels: 1080×1920, big pop captions in the centre, punchy grade.',
    apply(p) {
      p.width = 1080;
      p.height = 1920;
      Object.assign(p.captionStyle, {enabled: true, size: 78, y: 0.68, background: '', stroke: 6, highlight: '#ffd400', animation: 'pop', maxWidth: 0.86});
      Object.assign(p.color, {contrast: 1.15, saturation: 1.2, vignette: 0.25});
    },
  },
  square: {
    label: 'Feed 1:1',
    description: 'Square feed post 1080×1080 with mid-size captions.',
    apply(p) {
      p.width = 1080;
      p.height = 1080;
      Object.assign(p.captionStyle, {enabled: true, size: 60, y: 0.82, background: 'rgba(0,0,0,0.6)', animation: 'pop'});
    },
  },
  ad: {
    label: 'Ad 4:5 bold',
    description: 'Ads: 1080×1350, bold captions, high contrast, warm grade.',
    apply(p) {
      p.width = 1080;
      p.height = 1350;
      Object.assign(p.captionStyle, {enabled: true, size: 70, y: 0.75, background: '', stroke: 6, highlight: p.brand.secondary, animation: 'pop', uppercase: false});
      Object.assign(p.color, {contrast: 1.2, saturation: 1.15, temperature: 0.15, vignette: 0.3});
    },
  },
  cinematic: {
    label: 'Cinematic look',
    description: 'Teal shadows / warm highlights, softer contrast. Grade only.',
    apply(p) {
      Object.assign(p.color, {contrast: 1.1, saturation: 0.9, temperature: 0.1, lift: {r: -0.02, g: 0.01, b: 0.04}, gain: {r: 1.06, g: 1.0, b: 0.94}, vignette: 0.35});
    },
  },
  // ---- Two example presets that show the format. Copy one, give it a new key, and change what `apply` sets.
  // Users can also save their own presets from the editor (stored as JSON in <STUDIO_DATA>/presets).
  exampleTalkingHead: {
    label: 'Example: talking head 9:16',
    description: 'Example preset. Vertical talking-head clip: 1080×1920, bouncing word captions in the lower third, warm grade.',
    apply(p) {
      p.width = 1080;
      p.height = 1920;
      Object.assign(p.captionStyle, {enabled: true, preset: 'bounce', size: 74, weight: 900, y: 0.7, maxWidth: 0.86, background: '', color: '#ffffff', highlight: '#ffd400', stroke: 5, animation: 'pop'});
      Object.assign(p.color, {contrast: 1.1, saturation: 1.1, temperature: 0.08, vignette: 0.2});
    },
  },
  exampleTutorial: {
    label: 'Example: tutorial 16:9',
    description: 'Example preset. Screen or whiteboard lesson: 1920×1080, calm caption bar at the bottom, neutral bright grade.',
    apply(p) {
      p.width = 1920;
      p.height = 1080;
      Object.assign(p.captionStyle, {enabled: true, preset: 'lectureBar', size: 48, weight: 600, y: 0.92, maxWidth: 0.9, background: 'rgba(8,10,14,0.72)', color: '#ffffff', highlight: '#22d3ee', stroke: 0, uppercase: false, animation: 'fade'});
      Object.assign(p.color, {exposure: 0.05, contrast: 1.04, saturation: 1.0, temperature: 0, vignette: 0});
    },
  },
};
