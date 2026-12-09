# Architecture

Studio is four programs that share one data model:

```
 ┌──────────────┐  stdio (MCP)  ┌──────────────┐   HTTP    ┌──────────────────────────────┐  WebSocket  ┌──────────────┐
 │ AI agent     │ ────────────► │ MCP server   │ ────────► │ Studio server                │ ◄─────────► │ Editor (web) │
 │ Claude Code, │               │ mcp/index.ts │           │ server/index.ts              │   + HTTP    │ web/*.tsx    │
 │ other client │ ◄──────────── │ 34 tools     │ ◄──────── │ projects, undo, ops, media,  │             │ React        │
 └──────────────┘  text, images └──────────────┘   JSON,   │ analysis, rendering          │             └──────────────┘
                                                   images  └──────────────┬───────────────┘
                                                                          │ spawns
                                                    ┌─────────────────────┼─────────────────────────┐
                                                    ▼                     ▼                         ▼
                                              ffmpeg / ffprobe   built-in graphics renderer   optional: Remotion,
                                              (cut, grade, zoom, (server/overlay, canvas in   Whisper (Python)
                                              audio, encode)     Node, frames piped to ffmpeg)
```

- **The Studio server owns everything.** It holds every project in memory, applies every edit, keeps the undo history,
  saves the project files, and runs ffmpeg. The editor and the agents never write a project file themselves.
- **The MCP server is a thin translator.** Each MCP tool is one or a few HTTP calls to the Studio server. It keeps no
  state, so you can restart it (or run several, one per agent client) at any time.
- **The editor is a live view.** It receives the whole project over a WebSocket after every change, and sends the
  user's edits as the same operations the agents use.
- **There is one data model**, `Project` in [`shared/types.ts`](../shared/types.ts), and one way to change it: an
  operation (`Op`) applied by [`shared/ops.ts`](../shared/ops.ts). The file format is described in
  [project-format.md](project-format.md).

## Folders

| Folder | What is in it |
|---|---|
| `shared/` | Code used by the server **and** the browser: the data model (`types.ts`), timeline maths (`timeline.ts`: where each segment sits on the timeline, speed, mapping between timeline and source time), every edit (`ops.ts`), presets (`presets.ts`), fonts, the project-file reader (`project-file.ts`), and `overlay/`, the drawing code of the built-in graphics renderer |
| `server/` | The Studio server: `index.ts` (HTTP API, WebSocket, projects, jobs), `config.mjs` (every setting), `prereqs.mjs` (the checks behind `npm run doctor`), `optional.mjs` (optional components and the feature table), `media.ts` (ffprobe, thumbnails, waveforms, proxies, silence and scene detection, scopes, loudness, voice clean-up), `ffrender.ts` (the ffmpeg renderer), `encoder.ts` (picks the H.264 encoder, with a libx264 fallback), `overlay/` (the server side of the graphics renderer), `render.ts` (the optional Remotion renderer), `library.ts` (generated LUTs, sound effects and music), `qa.ts` (quality check), `notes.ts` (review notes), `changes.ts` (the "what changed" lines in the activity panel), `capabilities.ts`, `storyboard.ts` (optional), `transcribe.py` (optional Whisper bridge) |
| `mcp/` | `index.ts`: the MCP server and its 34 tools. `server.mjs`: a launcher that works from any working directory |
| `web/` | The editor: React, built by Vite into `dist/`. `store.ts` holds the state and the WebSocket; `NativePreview.tsx` is the built-in preview (it draws graphics with `shared/overlay`, the same code as the export) |
| `remotion/` | **Optional.** Remotion compositions with their own `package.json`; installed only by `npm run remotion:install` |
| `scripts/` | `start.mjs` (`npm start`), `setup.mjs` (`npm run setup` / `doctor`), `example.ts` (`npm run example`), `smoke.ts` (`npm run smoke`), `demo-media.ts`, `gen-mcp-docs.ts`, `licenses.mjs`, `privacy-scan.mjs`, `typecheck.mjs`, and end-to-end check scripts |
| `tests/` | `npm test` (Node's test runner through tsx) |
| `.claude/` | Claude Code sub-agents (`agents/`) and slash commands (`commands/`): plain Markdown prompts |
| `examples/` | The example project `npm run example` renders |
| `studio-data/` | Created on first run (git-ignored; `STUDIO_DATA` moves it): `projects/` (one JSON file per project), `output/` (exports), `proxies/`, `thumbs/`, `clean/` (cleaned-up voice tracks), `presets/` (saved presets), `library/` (generated LUTs and sounds), `uploads/`, `tmp/` |

## The life of an edit

Say an agent calls the MCP tool `edit` with `{"agent": "zoom", "ops": [{"type": "add_zoom", "start": 7.4, ...}]}`.

1. `mcp/index.ts` sends `POST /api/op` with the ops and the agent name to the Studio server.
2. If the edit comes from an agent (not from the editor), the server first broadcasts a `drag` message: every open
   editor animates that agent's cursor carrying the new item to its place on the timeline. The server waits
   `CHOREO_MS` (1150 ms by default; `0` turns the animation off) so the item lands when the cursor drops it.
3. The server pushes the current project onto the undo stack (200 steps), applies every op in order to a copy with
   `applyOp` (`shared/ops.ts`), and only if **all** of them succeed replaces the project. One `edit` call is therefore
   one undo step, and a failing op changes nothing.
4. It saves `studio-data/projects/<id>.json`, broadcasts the new project to every editor, and logs one activity line
   per op (with a before/after description from `server/changes.ts`), which the editor shows under the agent's name.
5. The tool returns each op's summary (and the id of anything it created) to the agent.

The editor does exactly the same through `POST /api/op` with the agent name `you`.

### Time: timeline seconds and source seconds

The main track is a list of **segments** (pieces of source files) played back to back. Cutting a range removes it and
closes the gap, so every later moment moves earlier. To survive that:

- **Zooms and captions are anchored to the source footage** (`assetId` + source seconds). They move with the footage.
- **Overlays (graphics, B-roll) and audio clips use timeline seconds.** They stay where they are.
- **Every tool takes timeline seconds** unless a parameter says "source", and returns timeline seconds. The server
  converts with `timelineToSource` / `sourceToTimeline` in `shared/timeline.ts`, which know about speed changes and
  ramps.

That is why the bundled agents cut first, then add zooms, graphics and audio.

## The agent's eyes

Agents cannot watch video, so the server makes pictures and numbers for them:

| Tool | HTTP | How |
|---|---|---|
| `view_frame` | `GET /api/frame` | The ffmpeg renderer renders that single frame exactly as the export would (or the optional Remotion renderer, when installed), returned as a JPEG |
| `view_sheet` | `GET /api/sheet` | Several frames tiled into one contact sheet |
| `view_scope` | `GET /api/scope` | ffmpeg's waveform / vectorscope / histogram of a rendered frame |
| `get_transcript`, `get_words` | `GET /api/transcript`, `/api/words` | Captions and word timings in timeline seconds |
| `find_silences`, `find_scenes`, `measure_loudness`, `loudness` | `/api/analyze/*`, `/api/loudness` | ffmpeg `silencedetect`, scene scores, `ebur128` |
| `qa_check` | `GET /api/qa` | `server/qa.ts`: cuts inside words, flash cuts, pauses left over, captions too fast or overlapping, graphics overlapping, zooms that will look soft, levels. Many issues carry a ready-made `fix` op |

## The life of an export

1. `export_video` (or the editor's Export button) calls `POST /api/export`. The server picks the engine:
   - `ffmpeg` (alias `fast`): the default, needs nothing else.
   - `remotion`: only when the optional Remotion renderer is installed; otherwise a one-line 409 error.
   - `auto`: ffmpeg, unless Remotion is installed **and** the ffmpeg plan would leave something out or simplify it.
2. Before rendering, `planFfmpeg()` (`server/ffrender.ts`) lists what the ffmpeg renderer will leave out (`omitted`:
   only a Lottie animation, when neither the Lottie engine nor Remotion is installed) or draw more simply
   (`approximated`: a fade between clips becomes a dip through black, and a speed ramp plays in short
   constant-speed steps). The job carries both lists, and the agent and the editor show them.
3. The render runs as a background job on a snapshot of the project; `export_status` / `GET /api/jobs/:id` report
   progress. Exports go to `studio-data/output/` unless an `output` path is given.
4. The result is H.264 + AAC MP4, loudness-normalised to −14 LUFS (unless `normalizeAudio` is false), and, when the
   project has captions, an `.srt` beside it.

How the ffmpeg renderer and the graphics renderer work inside is in [rendering.md](rendering.md).

## Realtime messages (WebSocket `/ws`)

The server sends JSON messages; the editor (`web/store.ts`) applies them.

| `type` | When | Content |
|---|---|---|
| `project` | after every change | the whole project |
| `projects` | a project was created or opened | the project list and the current id |
| `activity` | after every op or agent action | agent, text, where on the timeline, before/after details |
| `presence` | an agent looks at something (`view_frame`, `announce`, …) | agent, timeline position or panel, text |
| `drag` | just before an agent's edit lands | what is carried where, and for how long |
| `job` | export progress | the job |

## Security model

There is **no login**. The server listens on `127.0.0.1` by default, so only programs on your computer can reach it.
Anyone who can reach it can read and write projects, read any file the server process can read (imports take paths),
and write exports wherever they ask. Do not set `STUDIO_HOST=0.0.0.0` on a network you do not trust. Browser requests
and WebSocket connections are accepted only from pages served by this computer (`localhost`, `127.x.x.x`, `[::1]`) or
by the Studio server itself opened by IP address or a `.local` name; a page from any other site, or a hostile domain
that resolves to this computer, gets 403. See [SECURITY.md](../SECURITY.md).

## Optional components

`server/optional.mjs` decides, at start-up, whether Remotion is installed (in `remotion/node_modules`) and switched
on, and `server/capabilities.ts` whether the Lottie engine and a Whisper engine are available. The same information
drives the editor (features greyed out with a one-line reason), the `capabilities` tool, `npm run doctor` and the
[optional-components table](../README.md#optional-components).
