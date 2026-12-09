# Studio — an open-source AI video editor you drive by talking to an agent

**Studio is a video editor that an AI agent (Claude, or any client of the Model Context Protocol) edits through 34 MCP
tools while you watch the same timeline in your browser and edit alongside it.**

Say *"cut the pauses, caption it, zoom on the speaker at 0:12, grade it warm and export"* — the agent does it on a
real timeline and you watch every cut appear. Rendering is **ffmpeg**; titles, lower thirds, kinetic text, shapes,
counters and 19 caption styles are drawn by a **built-in graphics renderer** that needs no browser. It runs
**locally**, on your own machine and your own files. Bengali, Arabic and other complex scripts are shaped correctly.

![The video `npm run example` makes: a generated test clip, cut, captioned, graded and with graphics](docs/media/demo.gif)

*Above: what `npm run example` renders end to end. The footage is a test clip ffmpeg generates, so it is not
real footage; the pauses were cut and the captions, grade, graphics, zoom and sounds were added through the tools.*

**MIT, and no paid dependency.** Studio's code is MIT ([LICENSE](LICENSE)), and everything the default install needs
is free for everyone, companies included — every package, font and sound is listed with its licence in
[THIRD-PARTY.md](THIRD-PARTY.md). **Remotion is an optional extra with its own, non-free licence** and is **not** MIT;
it is not installed, and Studio draws every graphic and caption without it. See [Optional components](#optional-components).

## Contents

- [Status](#status) · [Install](#install) · [Your first edit in five minutes](#your-first-edit-in-five-minutes)
- [Connect an AI agent](#connect-an-ai-agent): [Claude Code](#claude-code) · [other MCP clients](#other-mcp-clients)
- [Features](#features) · [Optional components](#optional-components) · [Configuration](#configuration)
- [Documentation](#documentation) · [Licence](#licence) · [Contributing](#contributing)

New here and connecting an agent? [docs/agent-guide.md](docs/agent-guide.md) is the short version of how to drive
Studio well: the working loop, the rules that prevent the usual bad edits, and a recipe per kind of job.

## Status

Version 0.2, an early release. Be aware of what has and has not been run:

- **Platforms.** Setup, the tests, the smoke test and the example have been run on **macOS (Apple Silicon)** only, with
  Node.js 22 and 24. Linux, WSL and native Windows have code paths and instructions but have **not been tested yet**.
  The repository has a CI workflow for Linux and macOS ([.github/workflows/ci.yml](.github/workflows/ci.yml)); it
  will first run when the repository is on GitHub, so no CI result exists yet.
- **Agents.** The MCP server has been tested with the official MCP TypeScript client: every one of its tools is called
  by `npm test`, and `npm run smoke` and `npm run example` edit through it. This repository's `.mcp.json` for Claude
  Code was not exercised in a full Claude Code session for this release. Other MCP clients were not tried.
- **Automatic captions** (Whisper) were not run in this release because no engine was installed on the test machine;
  SRT import was. See [release-checklist.md](release-checklist.md) and [PROGRESS.md](PROGRESS.md) for everything that
  was run and what is still weak.

## Install

You need **Node.js 22.12 or newer** and **ffmpeg** (with ffprobe) on your PATH. Everything else is optional.

| System | Node.js | ffmpeg |
|---|---|---|
| macOS | `brew install node` (or nodejs.org) | `brew install ffmpeg` |
| Debian / Ubuntu / WSL | Node 22+ from nodejs.org or nvm | `sudo apt install ffmpeg` |
| Fedora | Node 22+ from nodejs.org or nvm | `sudo dnf install ffmpeg` |
| Windows | `winget install OpenJS.NodeJS.LTS` | `winget install Gyan.FFmpeg`, then open a new terminal |

```bash
git clone https://github.com/sabbirhasan2304-sys/ai-video-editor.git studio
cd studio
npm start
```

On the first run `npm start` checks the prerequisites, runs `npm install`, builds the editor, creates `./studio-data`
and starts the server. Open **http://127.0.0.1:4000**. (On the test machine, starting from an empty npm
download cache, this took 9 seconds: npm downloaded 233 packages, about 70 MB. A slower connection takes longer.)

- `npm run doctor` only checks the prerequisites and prints how to fix anything missing.
- `npm run setup` (or `./setup.sh`, `setup.cmd` on Windows) installs without starting.
- If something goes wrong, see [docs/troubleshooting.md](docs/troubleshooting.md).

## Your first edit in five minutes

**1. Make the example video (one command; it took 10–25 seconds on the test machine):**

```bash
npm run example
```

This generates a 14-second test clip with ffmpeg, starts a Studio server (or uses the one you already have running),
and replays [examples/first-edit/edit.json](examples/first-edit/edit.json) through the real MCP server: exactly the
tool calls an agent makes. It cuts the two pauses, imports the captions from an SRT file, grades the picture, adds a
title, a self-drawing circle, a counter, kinetic text, a progress bar, a zoom, music and sound effects, runs the
quality check, looks at a rendered frame, exports, and checks the file with ffprobe:

```text
    remove_silences  cut 2 pauses, 2.6 s
    qa_check         QA: PASS – 1 notes
    export_video     done
4/4 checking the result with ffprobe …
    h264 1920x1080, aac audio, 11.4 s (source: 14.0 s)
```

The video is `examples/first-edit/output/first-edit.mp4`. Four of its frames:

![Four frames of the example export: title card, circle and counter, captions, kinetic text](docs/media/example-frames.jpg)

**2. Open it in the editor.** Run `npm start`, open http://127.0.0.1:4000 and pick **Example: first edit** in the
project menu at the top. (If the server was already running, the example appears there live.)

![The editor with the example project open](docs/media/editor.png)

**3. Edit your own video with an agent.** Connect your agent ([below](#connect-an-ai-agent)), keep `npm start` running,
and ask, for example:

> Create a Studio project called "Demo", import /full/path/to/my-video.mp4, cut the silences, import captions from
> /full/path/to/my-video.srt, add a title card for the first three seconds, and export it.

The agent's edits appear in the editor as it makes them; you can undo any of them (Ctrl/Cmd+Z) or keep editing by
hand. Without an installed Whisper engine, bring captions as an SRT file (or ask the agent to write them with
`edit` → `add_caption`).

## Connect an AI agent

The MCP server is `mcp/server.mjs`. It talks to the Studio server over HTTP, so **`npm start` must be running** while
the agent works. It finds the Studio server at `http://127.0.0.1:4000`, or at `STUDIO_URL` (or `PORT`) from the
environment or `.env`.

### Claude Code

This repository contains a project `.mcp.json` that registers the server as `studio`:

```json
{"mcpServers": {"studio": {"command": "node", "args": ["mcp/server.mjs"]}}}
```

1. Start Studio: `npm start`.
2. In another terminal, start `claude` **in this folder**. Claude Code asks once whether to use the project's MCP
   server `studio`; approve it. `/mcp` shows whether it is connected.
3. Ask for an edit, or use the bundled slash commands and sub-agents in [`.claude/`](.claude):
   `/edit-lecture <video>` (clean edit of a talk or lesson), `/make-reels 3`, `/reel-style <reference> <name>`,
   `/thumbnail`, `/batch-lectures <folder>`. The sub-agents (cut, subs, color, zoom, motion, mix, brand, qa) each work
   under their own name, so you see a separate cursor for each in the editor.

To use Studio from Claude Code in **other** folders, register it for your user with an absolute path:

```bash
claude mcp add --scope user studio -- node /absolute/path/to/studio/mcp/server.mjs
```

### Other MCP clients

Any client that can start a **stdio** MCP server can use Studio. The command is `node` and the only argument is the
absolute path of `mcp/server.mjs`; it works from any working directory. Many clients (for example Claude Desktop and
Cursor) take this shape in their MCP configuration file:

```json
{
  "mcpServers": {
    "studio": {
      "command": "node",
      "args": ["/absolute/path/to/studio/mcp/server.mjs"],
      "env": {"STUDIO_URL": "http://127.0.0.1:4000"}
    }
  }
}
```

Where that file lives, and whether the top-level key is `mcpServers` or something else, depends on the client: check its
documentation. These clients were not tested for this release. The tools work the same in every client; the
`.claude/` agents and slash commands are Claude Code features, but they are plain Markdown prompts you can reuse
elsewhere. The full tool list with parameters is in [docs/mcp-tools.md](docs/mcp-tools.md), and
[docs/agent-guide.md](docs/agent-guide.md) is how to use them well.

## Features

"Checked" says how each row was last verified for this release: `tests` = `npm test`, `smoke test` = `npm run smoke`, `example` = `npm run example`,
"check scripts" and "browser check" = the end-to-end scripts in `scripts/` that were run during the open-source work.
The details are in [PROGRESS.md](PROGRESS.md). Parts marked *not re-checked* come from the earlier private version of
Studio and were not run again for this release.

| Area | What you get | Checked |
|---|---|---|
| **Timeline** | Magnetic main track; split (S), trim, ripple-cut an I/O range (X), drag to reorder, snapping, markers and chapters, 200-step undo; lanes for graphics, B-roll, video, zoom, captions, music and sound effects | tests, example, browser check |
| **Agents** | 34 MCP tools: look (rendered frames, contact sheets, scopes, transcript), analyse (silences, scenes, loudness), edit (one `edit` tool with 35 operations), QA, export. Each agent has its own cursor and activity line in the editor. Review notes: pin a note on a frame, send it to the agent, check its fix | tests (every MCP tool, including the review-note tools), example; the review-notes UI in the editor *not re-checked* |
| **Cutting** | Silence removal, transcript editing (select words to cut them), filler-word removal, speed 0.25–4× and eased speed ramps (7 presets) | tests, check scripts, example; transcript editing in the editor *not re-checked* |
| **Reframing** | Turning wide footage into a reel: Studio finds the person in the shot, cuts where the speaker changes and frames each piece on them, instead of cropping the middle and keeping the wall. The quality check says so when a clip is cropped and nobody has framed it | tests (the framed crop is measured against a centred one), checked by hand on real footage |
| **Captions** | SRT import and export; automatic captions with an optional Whisper engine; 19 caption styles; Bengali text shaped correctly (checked against HarfBuzz) | tests, example (SRT); Whisper not run |
| **Graphics** | Drawn by the built-in renderer: title card, lower third, text animations (fade, pop, slide, typewriter, word by word), kinetic typography, self-drawing arrow / circle / underline / box / highlighter / tick / cross, counters (Bengali digits too), progress bar, subscribe button, stat / comment / post cards, icon badges, network and growth scenes, picture-in-picture | tests, example, Remotion comparison |
| **Zoom and effects** | Eased zooms anchored to the footage (they follow cuts), Ken Burns, camera shake, blur, black and white, sepia, grain, glow, RGB split, punch-in, cinema bars, mirror, VHS; transitions fade, dip, flash, slide, wipe, zoom, whip and light leak — all of them drawn by ffmpeg | tests, check scripts |
| **Colour** | Lift / gamma / gain, exposure, contrast, saturation, temperature, tint, vignette, per-clip grades, 9 generated 3D LUTs (including S-Log3 → Rec.709) and your own `.cube` files; waveform, vectorscope, histogram | check scripts, example; `.cube` import *not re-checked* |
| **Audio** | Voice clean-up (denoise, de-ess, compressor, EQ), loudness meters, 11 generated sound effects and 2 music beds, ducking under speech, export at −14 LUFS | check scripts, example (−13.8 LUFS measured) |
| **Formats** | Presets for 16:9, 9:16, 1:1, 4:5 and a cinematic grade; save your own presets; clip a range into a new 9:16 project | tests |
| **Output** | MP4 (H.264 + AAC) with the ffmpeg renderer, SRT, thumbnails, YouTube chapter lists, batch processing; 720p proxies for smooth editing of 4K | tests (export, thumbnails, chapters, batch), smoke test, example |

## Optional components

Studio runs with Node.js and ffmpeg alone (plus the npm packages `npm install` brings, among them the canvas library
the graphics renderer draws with). This table (kept in step with `server/optional.mjs`, which the editor and the MCP
`capabilities` tool also read) says which feature needs which optional component and what happens without it:

| Feature | Needs | Without it |
|---|---|---|
| Import, cut, split, trim, reorder, undo, markers, transcript editing, silence removal, QA | nothing extra (Node.js + ffmpeg) | - |
| MP4 export: several clips, any order, speed and speed ramps, grade, LUTs, zooms, Ken Burns, effects, fades, B-roll, video picture-in-picture, logo, music, ducking, loudness | nothing extra (Node.js + ffmpeg) | - |
| Graphics in exports, drawn by the built-in renderer: title card, lower third, text animations (fade, pop, slide, typewriter, word by word), kinetic typography, shapes (arrow, circle, underline, box, highlighter, tick, cross), counters (with Bengali digits), progress bar, subscribe button, picture-in-picture frames, stat / comment / post cards, icon badges, network, growth chart | nothing extra (Node.js + ffmpeg) | - |
| Captions burned into the picture, in all 19 caption styles (Bengali shaped correctly) | nothing extra (Node.js + ffmpeg) | - |
| Transitions: fade, dip, flash, slide, wipe, zoom, whip and the light leak; camera shake; the VHS look with its scan lines | nothing extra (Node.js + ffmpeg) | - |
| Blur behind glass cards, growth charts and glass captions, and the highlighter multiplied into the picture, from a layer drawn under the graphics | nothing extra (Node.js + ffmpeg) | - |
| Editor preview: cuts, speed, reframe, grade, zooms, transitions, effects, B-roll, and the graphics and captions drawn by the same code as the export (LUTs and the blur behind glass panels are not shown; the export draws both) | nothing extra (Node.js + ffmpeg) | - |
| Agent "eyes": rendered frames, contact sheets (with timestamp labels, drawn by the built-in renderer), scopes, thumbnails | nothing extra (Node.js + ffmpeg) | - |
| Lottie animations (After Effects / Bodymovin, LottieFiles) | the Lottie engine (optional, BSD, free for everyone) | shown as a labelled box in the preview, left out of exports and listed. The optional Remotion renderer draws them too |
| Frame-exact Remotion player in the editor | Remotion (optional, not MIT) | the built-in preview |
| Graphics in ffmpeg exports drawn by Remotion instead of the built-in renderer (for people who already use Remotion) | Remotion (optional, not MIT) + STUDIO_GRAPHICS=remotion | the built-in renderer draws them |
| Storyboard workspace (a separate Remotion project you point STORYBOARD_DIR at) | Remotion (optional, not MIT) | off; the Storyboard tab says how to turn it on |
| Automatic captions (speech to text) | Python + a Whisper engine (optional) | import an SRT file (editor: Import SRT button; agents: the import_srt tool) |

In the editor, a feature whose component is missing is greyed out; clicking it says why and how to enable it. Agents
get the same line from the `capabilities` tool. `npm run doctor` lists what is installed.

**Whisper** (optional): install Python 3 and one engine: `pip install faster-whisper`, or `mlx-whisper` on Apple
Silicon, or whisper.cpp with `WHISPER_CLI` and `WHISPER_CPP_MODEL`. Restart Studio.

**The Lottie engine** (optional, BSD-3-Clause, free for everyone) draws Lottie animations — the ones After Effects
exports through Bodymovin, and the ones on LottieFiles. It is Skia's Skottie, which ships inside `canvaskit-wasm`:

```bash
npm run lottie:install   # about 8 MB of WebAssembly
npm run lottie:status
npm run lottie:remove
```

Without it a Lottie overlay is drawn as a labelled box, and the export says it was left out rather than quietly
shipping an empty space. Skottie plays most of Lottie but not all of it: expressions and a few effects are not
supported, and text layers need the font to be supplied.

**Remotion** (optional, **not MIT**: free for individuals and companies of up to three people; larger companies must
buy a Remotion Company License — on 30 Nov 2026 that was $25 per seat per month, or $0.01 per render with a $100
monthly minimum, but the terms change, so read https://www.remotion.dev/docs/license before you install it for work):

```bash
npm run remotion:install   # installs the pinned versions from remotion/package.json into remotion/node_modules
npm run remotion:status
npm run remotion:remove    # back to the default, Remotion-free setup
```

Nothing in an export needs it. It adds the frame-exact player in the editor, the Storyboard workspace, and
`STUDIO_GRAPHICS=remotion` for people who already use Remotion; it can also draw Lottie animations instead of the
free Lottie engine.

Restart Studio afterwards. Remotion renders in a headless Chrome that it downloads on first use; if that browser hangs,
point `REMOTION_BROWSER` at an installed Chromium-based browser. `STUDIO_REMOTION=off` ignores an installed Remotion.

## Configuration

Every path, port and program comes from environment variables or from a `.env` / `.env.local` file in the repository
folder (copy [.env.example](.env.example), which documents every setting). The ones you are most likely to change:

| Variable | Default | Purpose |
|---|---|---|
| `STUDIO_DATA` | `./studio-data` | projects, proxies, thumbnails, exports and the generated library |
| `PORT` | `4000` | server port |
| `STUDIO_HOST` | `127.0.0.1` | interface to listen on. `0.0.0.0` opens it to your network: **there is no login**, so only do that on a network you trust |
| `STUDIO_URL` | `http://127.0.0.1:$PORT` | where the MCP server finds the Studio server |
| `FFMPEG`, `FFPROBE` | `ffmpeg`, `ffprobe` | programs on your PATH, or full paths |
| `FAST_ENCODER` | `h264_videotoolbox` on macOS, `libx264` elsewhere | H.264 encoder for exports and proxies |
| `PYTHON` | `python3` (`python` on Windows) | Python with a Whisper engine |

## Documentation

| Document | What is in it |
|---|---|
| [docs/agent-guide.md](docs/agent-guide.md) | How to drive Studio well: the loop, the rules, a recipe per job (lecture, reel, captions, graphics, colour, batch), and prompts to copy |
| [docs/architecture.md](docs/architecture.md) | How the server, the MCP server, the editor and the renderers fit together; the life of an edit and of an export |
| [docs/project-format.md](docs/project-format.md) | The project file (format version 1), field by field, and every edit operation |
| [docs/mcp-tools.md](docs/mcp-tools.md) | All 34 MCP tools with their parameters (generated from the code) |
| [docs/rendering.md](docs/rendering.md) | How the ffmpeg renderer and the built-in graphics renderer work, and how to add your own graphic or preset |
| [docs/troubleshooting.md](docs/troubleshooting.md) | Problems people are likely to hit, and fixes |
| [examples/first-edit](examples/first-edit) | The example project |

## Licence

Studio is MIT-licensed ([LICENSE](LICENSE)). [THIRD-PARTY.md](THIRD-PARTY.md) lists every dependency, font and bundled
asset with its licence and why it is needed, and flags anything copyleft or commercial; `npm run licenses` regenerates
its package tables from the lock files, and `npm run build` writes the licence texts of everything bundled into the
editor to `dist/THIRD-PARTY-LICENSES.txt`. The pictures in `docs/media/` were made from the example project only, by
`scripts/demo-media.ts`.

Two things outside Studio's code deserve a note:

- **Remotion** (optional) is not MIT: free for individuals and companies of up to three people, paid for larger
  companies. Studio works without it.
- **ffmpeg** is not bundled; you install it yourself. Its licence (LGPL, or GPL for builds with `--enable-gpl`, which
  includes most builds with libx264) and the patent situation of H.264/AAC in your country apply to your ffmpeg, not to
  Studio's code. See THIRD-PARTY.md.

This is not legal advice.

## Contributing

Bug reports, fixes and new graphics are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) (setup, tests, how to add a
graphic, the privacy and licence rules), follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security problems
privately as described in [SECURITY.md](SECURITY.md).
