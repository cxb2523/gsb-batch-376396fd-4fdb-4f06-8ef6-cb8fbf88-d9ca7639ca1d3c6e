// Font families available to captions and graphics (bundled through @fontsource, so no internet is needed).
// Plain data: used by the editor UI, the built-in preview and the optional Remotion renderer.
export const BENGALI_FONTS = ['Hind Siliguri', 'Anek Bangla', 'Baloo Da 2', 'Noto Sans Bengali', 'Noto Serif Bengali', 'Tiro Bangla', 'Galada', 'Mina', 'Atma'] as const;
export const LATIN_FONTS = ['Inter', 'Bebas Neue', 'Anton', 'Montserrat', 'Poppins', 'Oswald', 'Fraunces', 'Permanent Marker'] as const;
export const FONTS = [...BENGALI_FONTS, ...LATIN_FONTS] as const;

/**
 * The weights loaded for each family (the browser loads the same ones through shared/fontfaces.ts, and the built-in
 * overlay renderer registers the same files from @fontsource), so the preview and the export pick the same faces.
 */
export const FONT_WEIGHTS: Record<(typeof FONTS)[number], number[]> = {
  'Hind Siliguri': [400, 600, 700],
  'Anek Bangla': [400, 700],
  'Baloo Da 2': [400, 700],
  'Noto Sans Bengali': [400, 700],
  'Noto Serif Bengali': [700],
  'Tiro Bangla': [400],
  Galada: [400],
  Mina: [700],
  Atma: [700],
  Inter: [400, 700, 900],
  'Bebas Neue': [400],
  Anton: [400],
  Montserrat: [700, 900],
  Poppins: [700, 900],
  Oswald: [700],
  Fraunces: [900],
  'Permanent Marker': [400],
};

/** Latin display fonts have no Bengali glyphs: fall back to a Bengali font for mixed text. */
export const fontStack = (name: string) => `'${name}', 'Hind Siliguri', 'Noto Sans Bengali', sans-serif`;
