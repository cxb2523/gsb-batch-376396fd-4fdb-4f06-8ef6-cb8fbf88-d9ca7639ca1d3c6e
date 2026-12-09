# Rendering, and how to add your own graphic, effect or preset

Studio renders with **ffmpeg** plus its own **built-in graphics renderer**. Neither needs a browser or a paid library,
and nothing in an export needs Remotion. Lottie animations are drawn by the optional, BSD-licensed Lottie engine
(Skia's Skottie inside `canvaskit-wasm`, `npm run lottie:install`; `server/overlay/lottie.ts`). The optional Remotion
renderer is described at the end.

## The ffmpeg renderer (`server/ffrender.ts`)

One ffmpeg process renders any window `[A, B)` of the timeline: a whole export, a range, or the single frame an agent
asks for with `view_frame`. The graph is built in `buildGraph()`:

1. **Main track.** `mainPieces()` splits the timeline into pieces of constant speed. A speed ramp becomes many short
   steps. Neighbouring pieces read from the same file at normal speed are joined and read with one `select`, so a long
   edit with many cuts stays fast. Each run gets its own grade and LUT (`colorFilters()`: `lutrgb` and
   `colorchannelmixer` for the grade, `lut3d` with the generated `.cube` files), and the runs are joined. Speed uses
   `setpts` for the picture and `atempo` for the sound.
2. **Reframe and zoom.** When the output shape differs from the footage, `focusX` / `focusY` choose the crop: the
   picture is scaled so the frame fits inside it and the leftover width is divided by `focusX` — the exact
   `object-fit: cover; object-position` maths the previews use, so a framed clip comes out where the editor showed it.
   A run holds pieces of the same look, so a reorder or a cut cannot borrow another clip's framing: each clip's focus
   is its own. Zooms, punch-in and Ken Burns use `zoompan` on a supersampled frame, so 4K footage stays sharp up to
   about 2×. Speed, speed ramps and transitions change the timeline time of a clip; the focus is tied to its source
   moment, so the framing under them is the framing of that source moment.
3. **Effects and transitions** on the timeline span of their clip: `hue` (black and white), `colorchannelmixer`
   (sepia), `gblur`, `noise` (grain), `rgbashift` (RGB split), `hflip` (mirror), a screen-blended blur (glow),
   `drawbox` (cinema bars), dips to black (fade, dip) or white (flash), and the vignette.
4. **Pictures.** B-roll, video picture-in-picture (with a rounded mask drawn by the canvas) and the logo are overlaid.
5. **Graphics and captions** come from the built-in renderer as raw frames on ffmpeg's **stdin** (next section), and
   are blended only inside the time spans where something is drawn.
6. **Audio.** The main track's sound (or its cleaned-up version), music and sound effects with fades, ducking
   (`sidechaincompress` under speech) and, for exports, loudness normalisation to −14 LUFS (`loudnorm`, one pass;
   the example measured −13.8 LUFS).
7. **Encode.** H.264 with `FAST_ENCODER` (`h264_videotoolbox` on macOS, `libx264` elsewhere) and AAC.

`planFfmpeg()` runs before every export and lists what will be left out or simplified: a Lottie animation when
neither the Lottie engine nor Remotion is installed, a fade between clips drawn as a dip through black, and speed
ramps playing in short constant-speed steps. Nothing else is left out, and nothing needs Remotion. The export job and
the editor show that list.

## The built-in graphics renderer (`shared/overlay/`, `server/overlay/`)

Titles, lower thirds, text animations, kinetic typography, shapes, counters, the progress bar, the subscribe button,
cards, picture frames and all 19 caption styles are drawn with the **2D canvas API**:

- **`shared/overlay/`** holds all the drawing code. It runs unchanged in two places:
  - on the server, on a canvas from [`@napi-rs/canvas`](https://github.com/Brooooooklyn/canvas) (MIT; Skia, with
    HarfBuzz shaping Bengali and other complex scripts), for exports and agent frames;
  - in the editor's built-in preview (`web/NativePreview.tsx`), on a browser canvas, so the preview shows the same
    graphics as the export.
- **`frame.ts`** decides what is on screen at a time `t` (`layerItems()`, `drawLayerFrame()`) and in what order
  (pictures, then shapes and counters, then text and cards, then the caption).
- **`graphics.ts`** has one function per overlay type: `drawX(env, overlay, t)`, where `t` is seconds since the
  overlay started. **`captions.ts`** draws the caption styles. **`text.ts`** has text helpers (CSS-like text shadows,
  strokes, wrapping, rounded rectangles, gradients); **`anim.ts`** the animation maths (`spring`, easing,
  enter/exit, typewriter reveal that never splits a Bengali letter, Bengali digits).
- **`server/overlay/index.ts`** (`OverlayLayer`) registers the fonts (every weight of the 17 bundled families from
  `@fontsource`), decodes pictures, and hands out frame `i` of a window as a raw RGBA buffer.
- **`server/ffrender.ts`** starts ffmpeg with an extra `-f rawvideo -pix_fmt rgba` input on `pipe:0` and writes the
  frames into it (`feedFrames()`), waiting whenever the pipe is full. Drawing a 1080p frame took about 1.2 ms on the
  machine this was measured on (one measurement, see PROGRESS.md).

### Sizes, positions and time inside a draw function

The `env` argument (`Env` in `graphics.ts`) gives you:

| Field | Meaning |
|---|---|
| `ctx` | the canvas 2D context, already cleared; call `save()` / `restore()` around your changes (the caller does too) |
| `W`, `H` | the output size in pixels |
| `u` | a scale unit: 1 at a 1080-pixel short side. Multiply every pixel size by `u` so the graphic looks the same in 720p, 1080p and 4K, and in 16:9 and 9:16 |
| `fps` | frames per second; use `Math.round(t * fps)` for frame-exact springs |
| `brand` | the project's brand colours and font |
| `images` | decoded pictures by asset id |

Positions in the project file are fractions of the frame (`x * W`, `y * H`). Use `fontCss(family, sizePx, weight)`
for fonts: it adds the Bengali fallbacks and picks the right registered face.

## Add your own graphic

This walk-through adds a `badge` overlay: a pill with one line of text that pops in and fades out. These exact steps
were tried on a copy of the repository during the documentation work: the typecheck and the overlay tests passed,
and a frame rendered through ffmpeg showed the badge, with a Bengali word shaped correctly.

**1. Add the type** in `shared/types.ts`:

```ts
export type OverlayType = 'title' | /* … */ | 'growth' | 'badge';
```

If your graphic needs a field that `Overlay` does not have yet, add it there as an optional field.

**2. Write the draw function** at the end of `shared/overlay/graphics.ts` (`spring`, `fadeOut`, `fontCss`, `rrect`,
`paintText` and `baselineIn` are already imported there):

```ts
/** Badge: a pill with one line of text that pops in and fades out. */
export function drawBadge(env: Env, o: Overlay, t: number) {
  const {ctx, W, H, u, fps, brand} = env;
  const dur = o.end - o.start;
  const pop = spring(Math.round(t * fps), fps, {damping: 12});
  const size = (o.size ?? 56) * u;
  ctx.save();
  ctx.globalAlpha = fadeOut(t, dur);
  ctx.translate((o.x ?? 0.5) * W, (o.y ?? 0.15) * H);
  ctx.scale(pop, pop);
  ctx.font = fontCss(o.font ?? brand.font, size, 800);
  const w = ctx.measureText(o.text ?? '').width + size * 1.2;
  const h = size * 1.6;
  ctx.fillStyle = o.color ?? brand.primary;
  rrect(ctx, -w / 2, -h / 2, w, h, h / 2);
  ctx.fill();
  ctx.textAlign = 'center';
  paintText(ctx, o.text ?? '', 0, baselineIn(ctx, -h / 2, h), {fill: brand.text});
  ctx.restore();
}
```

**3. Register it** in `shared/overlay/frame.ts`: add `'badge'` to `BUILTIN_TYPES`, import `drawBadge`, and add a case to
`drawOverlay()`:

```ts
    case 'badge':
      return drawBadge(env, o, t);
```

That is all the export, the agent's `view_frame` and the editor preview need.

**4. Tell the agents.** Add `'badge'` to the `overlays` list of `GET /api/library` in `server/index.ts`, and describe
its fields in the `OVERLAYS` part of `opsDoc` in `mcp/index.ts`, for example
`badge{text,x,y,size,color,font} – pill-shaped label that pops in`. Then regenerate the tool reference:
`npx tsx scripts/gen-mcp-docs.ts`.

**5. The editor** (optional): give it a timeline icon in `OV_ICON` in `web/Timeline.tsx` (any
[Lucide](https://lucide.dev) icon), and, if you like, a quick-add button in `web/Inspector.tsx`. Add it to the
`textual` list in `server/qa.ts` if the quality check should warn when it overlaps other graphics.

**6. Test it.** Add an entry such as `{type: 'badge', text: 'NEW'}` to `GRAPHICS` in `tests/overlay.test.ts` (it checks
that every graphic draws inside its time and nothing outside it), add it to `scripts/overlay-gallery.ts` to look at it,
and run `npm run typecheck && npm test`. Try a Bengali or other non-Latin text too.

**Remotion.** The optional Remotion engine draws graphics from its own React components in `remotion/`. Without a
component there, an export with `engine: "remotion"` (or `STUDIO_GRAPHICS=remotion`) will not show your graphic. The
default ffmpeg engine is unaffected.

## Add your own effect

Effects are per-clip ffmpeg filters:

1. Add the name to `EffectType` in `shared/types.ts`.
2. Add its filter in the effects loop of `buildGraph()` in `server/ffrender.ts`. Limit it to the clip with the
   prepared `enable='between(t,…)'` expression (`en`), and scale pixel sizes by `W / 1920`.
3. Add a preview approximation in `web/NativePreview.tsx` (CSS filters or SVG filters), a label in `EFFECT_LABEL` in
   `web/Inspector.tsx` (TypeScript will remind you), and the name to the `effects` list of `GET /api/library` and to
   the `EFFECTS` line of `opsDoc` in `mcp/index.ts`.
4. Test with an export (`tests/ffrender.test.ts` shows how to render generated media and check the result).

Things ffmpeg already does well (blur, grain, colour, zoom, speed, transitions) belong in this graph, not on the
canvas.

## Add your own preset

**Without code.** Set up a project the way you like it (format, caption style, grade, LUT, brand, intro and outro
graphics) and save it: in the editor, or by asking the agent to call `presets` with `action: "save"`. Give it a
`description` that says how to edit in that style (pacing, transitions, sound): agents read it. It is stored as
`studio-data/presets/<name>.json` ([format](project-format.md#saved-presets)) and applied with
`presets` `action: "apply"`. The `/reel-style` command in `.claude/commands/` builds one from a reference video.

**As code** (shipped with Studio). Add an entry to `PRESETS` in [`shared/presets.ts`](../shared/presets.ts); the two
`example…` presets there show the format:

```ts
  myChannel: {
    label: 'My channel 9:16',
    description: 'Vertical clips with neon captions and a cool grade.',
    apply(p) {
      p.width = 1080;
      p.height = 1920;
      Object.assign(p.captionStyle, {enabled: true, preset: 'neon', size: 72, y: 0.72});
      Object.assign(p.color, {contrast: 1.1, temperature: -0.1});
      Object.assign(p.brand, {primary: '#7c3aed', secondary: '#22d3ee'});
    },
  },
```

It can then be used as `projects` `preset: "myChannel"` and with the `apply_preset` op. `tests/presets.test.ts` lists
the built-in presets exactly, so add the new key there as well.

## The optional Remotion renderer

With `npm run remotion:install` (Remotion is **not** MIT; see the [README](../README.md#optional-components)),
`server/render.ts` bundles `remotion/index.ts` and renders in a headless Chromium:

- `engine: "remotion"` renders the whole video in the browser, frame-exact, including Lottie;
- with the default ffmpeg engine, Remotion renders only the Lottie animations as transparent clips that ffmpeg
  overlays; with `STUDIO_GRAPHICS=remotion` it renders all graphics this way (captions stay with the built-in
  renderer);
- the editor uses Remotion's player instead of the built-in preview.

Nothing in an export needs Remotion: the ffmpeg renderer draws every graphic, caption style, transition (the light
leak included), camera shake, the VHS scan lines, the blur behind glass panels, the multiplied highlighter and the
moves of a video picture-in-picture. The differences between the two renderers that were measured are in PROGRESS.md
(phase O2); the [optional-components table](../README.md#optional-components) says what each optional component is
for.
