# Progress of the open-source release

Each phase adds a section saying what was done, how it was checked, and what is still open.

## Phase O1: make it anyone's project, not one machine's

Status: **done**, with the open items listed at the end of this section.

### What changed

**One configuration module.** `server/config.mjs` is plain JavaScript with no dependencies, so the setup script can use it before `npm install`.
- Every path, port and program comes from it. The order of precedence is: environment variables, then `.env.local`, then `.env`, then the built-in defaults.
- `STUDIO_DATA` defaults to `./studio-data` beside the repository. Relative paths are resolved against the repository folder, not the current directory.
- It is used by the server, the MCP server, the Vite config, the setup and start scripts, and the developer scripts.
- `.env.example` documents every variable. The README has the same list as a table.

**Settings:**

| Variable | Default | Notes |
|---|---|---|
| `STUDIO_DATA` | `./studio-data` | |
| `PORT` | 4000 | Validated: a bad value gives a clear message instead of `NaN`. |
| `STUDIO_HOST` | `127.0.0.1` | **Behaviour change.** The server used to listen on all interfaces, and it has no login. |
| `STUDIO_URL` | `http://127.0.0.1:$PORT` | Address the MCP server uses. |
| `WEB_PORT` | 5173 | |
| `STUDIO_TMP` | `$STUDIO_DATA/tmp` | Rendering scratch files, which used to go to the OS temp folder. |
| `STUDIO_BUNDLE_DIR` | `./.cache/remotion-bundle` | |
| `FFMPEG`, `FFPROBE` | `ffmpeg`, `ffprobe` | |
| `PYTHON` | `python3` (`python` on Windows) | |
| `WHISPER_MODEL` | `large-v3` | |
| `WHISPER_CLI`, `WHISPER_CPP_MODEL` | `whisper-cli`, `$STUDIO_DATA/models/ggml-large-v3-turbo.bin` | |
| `STUDIO_ASR_SCRIPT` | none | Optional custom transcription hook. |
| `FAST_ENCODER` | `h264_videotoolbox` on macOS, `libx264` elsewhere | Now also used for the editing proxies. |
| `STUDIO_NO_PROXIES` | off | **Renamed** from `NO_PROXY`, which clashes with the standard HTTP-proxy variable. |
| `STORYBOARD_DIR`, `STORYBOARD_PORT` | off, 3123 | |

**Hard-coded values removed:**
- `localhost:4000` in the server, MCP server, Vite config, `.mcp.json`, the Remotion entry and 6 dev scripts.
- `/tmp` in the `package.json` scripts and the dev scripts. Their output now goes to `./.cache/out`.
- The OS temp folder in `media.ts`, `fastrender.ts` and the Remotion bundle.
- `/usr/bin/nice` and the macOS-only `open` in `storyboard.ts`. These now use `nice` from the PATH (skipped on Windows), and `open` / `explorer` / `xdg-open` depending on the platform.
- `/opt/homebrew/bin/whisper-cli` in `transcribe.py`.

**Presets.** The owner's ten brand-specific presets in `shared/presets.ts` were replaced with two neutral examples, `exampleTalkingHead` (9:16) and `exampleTutorial` (16:9). Each is labelled "Example: …" and has a comment explaining how to copy it. The five generic format presets (lecture, reel, square, ad, cinematic) are kept.

**Cross-platform setup and prerequisite checks:**
- `scripts/setup.mjs` uses only Node built-ins. It is reached through `npm run setup`, `./setup.sh` (macOS, Linux, WSL) or `setup.cmd` (native Windows). `npm run doctor` runs only the checks.
- `setup.sh` and `setup.cmd` check that `node` exists and print an install hint if it does not. `scripts/setup-mac.sh` was deleted.
- `server/prereqs.mjs` checks:
  - Node ≥ 22.12. This is the lowest version every dependency accepts: vite 7 needs 20.19+ and concurrently 10 needs 22+. `engines` is set in `package.json`.
  - `ffmpeg` and `ffprobe` (required).
  - The video encoder, and the libass and drawtext filters (warnings only).
  - Python and any installed Whisper engine (optional). If none is found, the message says SRT import still works.
- Every failure prints one line with a platform-specific fix (brew / apt / winget), never a stack trace.
- The server runs the required checks itself when started with `npm run server` or `npm run dev`.
- The server now prints a one-line message instead of crashing when the port is busy, the port is not allowed, or a project file is unreadable.
- A missing Python during transcription now gives a readable error that suggests SRT import.
- In the MCP server, an unreachable Studio server gives a readable error that says to start it with `npm start`.

**First run needs no manual steps.** On a fresh clone, `npm start` (`scripts/start.mjs`) does all of the following:
1. Checks prerequisites.
2. Runs `npm install` if there is no `node_modules`.
3. Creates the data folder and all its sub-folders.
4. Builds the UI when `dist/` is missing or older than the sources.
5. Starts the server.

**Optional storyboard workspace.** This used to point at a private folder on the owner's drive. It is now off unless `STORYBOARD_DIR` is set, and the UI explains how to turn it on.

**Transcription (`server/transcribe.py`).**
- Removed: the owner's pipeline folder and a private language-specific script outside the repo.
- Added: an optional, documented `STUDIO_ASR_SCRIPT` hook.
- Language detection no longer defaults to one language when unsure; it lets the engine decide.

**Contact sheets.** These no longer fail on ffmpeg builds without drawtext; the labels are simply left out. This machine's ffmpeg has no drawtext, so this was a real bug here.

**Tests (`npm test`, which runs `node --test` through tsx):** 20 tests in `tests/`:
- config defaults, overrides, path resolution and port validation
- the `.env` parser
- `ensureDataDirs`
- the prerequisite checks, including a missing ffmpeg, a missing Python and an old Node
- the presets
- the privacy scan
- 3 tests that start the real server:
  - a first run with an empty data folder creates everything and serves the API
  - a missing ffmpeg gives exit code 1 with a message and no stack trace
  - a busy port gives one clear line and exit code 1

**Privacy scan (`scripts/privacy-scan.mjs`).** It scans every file git would publish (tracked files plus untracked files that are not ignored) for:
- absolute macOS, Linux and Windows user or volume paths
- e-mail addresses
- API-key and token shapes
- private-key blocks
- every term in a local, git-ignored list, `.cache/private-terms.txt`

The list holds the owner's name in Latin and Bengali script, the username, the brand names, the drive name, the private folder names and the machine name. It is deliberately not committed, because committing it would publish the names. To use the scan elsewhere, set `PRIVATE_TERMS_FILE`.

### Private things found and removed

None of them are spelled out here, so this file does not leak them again.

| File | What was there | Fix |
|---|---|---|
| `README.md` (quick start) | Path on the owner's external drive | Rewritten with no path |
| `scripts/setup-mac.sh` | Same drive path | File deleted |
| `server/storyboard.ts` | Default path to the owner's private production folder and pipeline sub-folders | Now `STORYBOARD_DIR`, off by default |
| `server/transcribe.py` | Default to the owner's pipeline folder, a private ASR script, a Homebrew path, and a comment naming the drive | Removed |
| `web/MediaPool.tsx` | Placeholder with the drive path | Now `/path/to/video.mp4` |
| `web/StoryboardPane.tsx` | Error text naming the drive and private folders | Generic English message |
| `shared/presets.ts` | Comment naming the owner's two brands; ten presets made for that work, one named after the owner's private style label | Replaced by two neutral examples |
| `mcp/index.ts`, `remotion/Composition.tsx` | The same style label in the description of the "tag" caption preset | Now "sticker tags" |
| `scripts/fast-test.ts` | The owner's full name (Bengali script) as lower-third text | "Alex Example / Instructor" |
| `opencode.json`, `run-oss.sh`, `OSS_BRIEF.md` | The drive path (tooling files for this release work) | Removed from git and git-ignored; see open items |

No keys, tokens or e-mail addresses were found.

### How it was verified (all on this machine: macOS 27, Apple Silicon, Node 24.13, Homebrew ffmpeg 9.0.2, Python 3.9 without Whisper)

**Checks:**
- `npx tsc --noEmit` exits 0. `tsconfig.json` now also checks `scripts/`, `tests/`, `vite.config.ts` and the `.mjs` files.
- `npm test`: 20 of 20 pass.

**Fresh-clone simulation.** I copied exactly the publishable files (`git ls-files --cached --others --exclude-standard`) into `./.cache/fresh` and ran `PORT=4123 npm start` there:
- The run installed packages, built the UI, created `studio-data/` with all its sub-folders, created "My first project" and started the server.
- `GET /api/projects` returned the project and `GET /` returned 200.

**Real edit on that fresh copy.** Through the HTTP API:
- I imported a 20 s clip generated by ffmpeg (`testsrc2` with a sine tone).
- I cut out 4 s, changed the grade and added a zoom.
- I exported with the fast ffmpeg engine. `ffprobe` confirmed h264 1920×1080 with aac audio, 16.0 s long.

**MCP smoke (`scripts/mcp-smoke.ts`) against that server.** `studio_overview`, `view_sheet`, the edits, `announce` and `create_clip` worked. `view_frame` failed; see open items.

**Other runs:**
- `npm run dev` with `PORT=4125` and `WEB_PORT=5199`: Vite answered 200, and `/api/projects` worked through its proxy.
- `./setup.sh`: completed. `./setup.sh` with no `node` on the PATH printed the install hint and exited 1. `FFMPEG=nope node scripts/setup.mjs --check` printed `[FAIL]` lines with fixes and exited 1.

**Grep of the whole folder** (excluding only `node_modules/`, `.git/` and `.cache/`) for every private term (case-insensitive, whole word), plus `/Volumes/`, `/Users/` and e-mail patterns:
- The only matches are in `run-oss.sh`, `OSS_BRIEF.md`, `opencode.json` and `logs/oss-O1.log`. All four are git-ignored local files used to run this release work.
- `node scripts/privacy-scan.mjs` over all 82 publishable files reports "Nothing found".

### Not tested / could not run
- **Linux, WSL and native Windows were not run.** This machine has no Docker, VM or Windows. The scripts are written for them (`setup.sh` is POSIX `sh`, `setup.cmd` is for cmd, and there are win32 branches for `npm.cmd`, `python`, `explorer` and the `remotion.cmd` shell). The README says only macOS has been tested. O5's CI is the first real test on Linux.
- **Remotion rendering does not work on this machine.** `view_frame` and the Remotion export engine time out with "Timed out after 30000ms while setting up the headless browser".
  - I reproduced the **same failure on the untouched original code** (`git archive HEAD`, same `node_modules`), so this phase did not cause it.
  - The headless shell was downloaded (`node_modules/.remotion/chrome-headless-shell`).
  - This is left for O2, which makes Remotion optional anyway.
- Whisper transcription was not exercised, because no engine is installed here. Only the "no engine" and "no Python" paths are tested.
- Old Node versions were only tested by passing a fake version to the check (unit test). Only Node 24 is installed.

### Open items for later phases and for the owner
1. **The git history must not be published.** The first commit ("clean copy of the private project") and the brief commit still contain the drive paths, the brand names and the owner's name. The brief says the public history starts fresh. Publish from a new orphan branch or repository with one squashed commit. I did not rewrite history here, because each phase is meant to add a commit.
2. **Delete the local tooling files before publishing**, after O5: `OSS_BRIEF.md`, `run-oss.sh`, `opencode.json` and `logs/`. They are no longer tracked and are in `.gitignore`. I could not delete them yet, because the running release pipeline reads them.
3. `.cache/private-terms.txt` is local and ignored. Keep it while the phases run so the privacy test checks the names; delete it with `.cache/` at the end.
4. ~~O2: make Remotion optional and investigate the headless-browser timeout above.~~ Done in O2, see below.
5. ~~O3: notes, the review UI and the storyboard code credit ideas from "VideoHub (MIT)". O3 should record this in `THIRD-PARTY.md`, including whether any code was copied.~~ Done in O3, see below.
6. O4: these still need an English rewrite and a check of their claims:
   - The README intro and feature table. They are still the old text, partly Bengali, and claims such as "29 tools" have not been checked.
   - The Storyboard pane UI text.
   - The agent and command prompts in `.claude/`, which assume Bengali lectures (for example, the subs agent defaults to `bn`).
7. This Homebrew ffmpeg has no libass or drawtext. `npm run doctor` reports this, but O4's troubleshooting docs should mention it. (Since O2 part 2, libass is no longer used at all; only the contact-sheet timestamps need drawtext.)

## Phase O2, part 1: free for everyone - Remotion becomes optional

Status: **done**, and partly superseded by part 2 below. Part 1 made Remotion optional but left the motion graphics
out of exports without it, and burned captions and text titles in with libass. Part 2 replaces both with the built-in
graphics renderer: read part 2 for the current state of graphics, captions, libass and the feature table.

### What changed

**Remotion is no longer installed by default.**
- The six Remotion packages were removed from the root `package.json`, and `package-lock.json` was regenerated. `npm install` installed 124 fewer packages, and a fresh install now has no `remotion` or `@remotion/*` anywhere in `node_modules`.
- `@remotion/media-utils` was not used, so it was dropped.
- The packages now live in `remotion/package.json`, pinned to exact versions (4.0.543, `lottie-web` 5.13.0). `remotion/package-lock.json` is committed.
- `npm run remotion:install` installs them into `remotion/node_modules`. It uses `--legacy-peer-deps` so that React still comes from the main install and there is only one copy of React.
- `npm run remotion:status` reports whether Remotion is installed.
- `npm run remotion:remove` deletes `remotion/node_modules` and the headless browser that Remotion downloads into `node_modules/.remotion`.
- Each of these commands prints the licence line: Remotion is not MIT; it is free for individuals and companies of up to three people, and paid above that.
- `STUDIO_REMOTION=off` makes an installed Remotion behave as if it were absent.

**Nothing outside `remotion/` imports Remotion at load time.** A test enforces this.
- `server/render.ts` loads `@remotion/bundler` and `@remotion/renderer` only when a feature asks for them, using `createRequire` anchored at `remotion/package.json`. When Remotion is absent it throws `RemotionUnavailable`, which the API returns as HTTP 409 with one line that says why and how to enable it.
- The editor gets the Remotion player through a Vite virtual module (`virtual:remotion-preview`). It resolves to `remotion/Preview.tsx` only when Remotion was installed at build time; otherwise it is a stub.
- The build writes `dist/build-info.json`. `npm start` rebuilds the editor UI when Remotion has been installed or removed since the last build.
- Font data moved to `shared/fonts.ts` and the `@font-face` imports to `shared/fontfaces.ts`, because the editor used to import them from `remotion/`.
- `npm run typecheck` (`scripts/typecheck.mjs`) checks the core with `tsconfig.json`, which excludes `remotion/`. It checks `remotion/` with `tsconfig.remotion.json` only when Remotion is installed.

**New default renderer: `server/ffrender.ts`.** It replaces `fastrender.ts` and needs only ffmpeg. One ffmpeg run renders any timeline window.

The old fast path refused much of this. The new renderer handles:
- any number of clips, in any order;
- constant speed changes, using `setpts` and chained `atempo`;
- speed ramps, cut into up to 40 short constant-speed steps (sound is muted where the speed is not about 1×, as in the Remotion composition);
- a grade and LUT per clip;
- images on the main track;
- ranged exports and output scaling;
- picture and video picture-in-picture, B-roll, and title-card backgrounds.

Other details:
- Neighbouring pieces of the same clip are still read with one `select`, so a long lecture with hundreds of silence cuts stays a single decode, as before.
- Zooms, punch-in and Ken Burns use `zoompan` on a frame supersampled up to 2×.
- Effects:
  - drawn natively: bw, sepia, blur, grain, RGB split, glow, mirror, letterbox;
  - approximated: VHS (grain plus RGB split);
  - left out: shake.
- Transitions:
  - dip, and fade on the first clip, are drawn as fades from black; flash is a fade from white;
  - slide, wipe, zoom, whip, leak, and fade between clips are approximated as a fade from black, and the plan lists them.
- Captions and text titles (title, lower third, text) are drawn by libass when ffmpeg has it.
  - Without libass, captions go into the MP4 as a `mov_text` subtitle track plus an `.srt` file beside the export.
  - The ASS script uses timeline times. The window is shifted with `setpts` around the `ass` filter, so a fade that started before the window is drawn at the right point.
- Motion graphics (kinetic, shape, counter, lottie, subscribe, stat, comment, post, icons, network, growth):
  - when Remotion is installed, Remotion renders them for the seconds they are on screen, and they are laid over the picture (as before);
  - when it is not, they are left out.
- `planFfmpeg()` lists in advance what will be **left out** and what will be **simplified**:
  - The editor shows this next to Export (for example "2 will be left out").
  - The export job returns the same lists (`omitted`, `approximated`), and the activity log repeats them.
  - `GET /api/export/engine` returns the plan.
- Engines:
  - `ffmpeg` (alias `fast`);
  - `remotion`, which returns a one-line 409 when Remotion is not installed;
  - `auto`, which uses ffmpeg unless Remotion is installed and ffmpeg would leave something out or simplify it.

**The agents' "eyes" work without Remotion.** Rendered frames (`/api/frame` and the MCP `view_frame`), scopes, thumbnails and review-note grabs now use `ffmpegStill` (a one-frame ffmpeg render).
- When Remotion is installed, Studio tries it first. If Remotion fails, Studio logs one line and uses ffmpeg from then on.
- Thumbnail titles are kinetic text with Remotion, and plain libass text without it. With neither, the title is left out and the response says so in `note`.

**Built-in preview: `web/NativePreview.tsx`.** It uses no Remotion. The browser's own video and audio elements are kept in sync with a clock, so it handles:
- cuts and clips in any order;
- speed and speed ramps (through `playbackRate`);
- the enhanced voice track;
- music and sound effects, with fades and ducking;
- B-roll and picture-in-picture video.

It draws with CSS and SVG:
- the grade (the same SVG filter maths as the composition), zooms, every transition and effect;
- captions in simplified styles;
- title, lower third and text overlays;
- pictures, progress bars, vignette and logo.

Known limits, shown in a badge on the monitor:
- LUTs are not shown.
- Motion graphics appear as dashed boxes labelled "needs Remotion".

When Remotion is installed, the frame-exact Remotion player is used instead, and a toggle switches between the two.

**Whisper is optional in the same way.**
- `detectWhisper()` in `prereqs.mjs` finds Python plus mlx-whisper, faster-whisper, openai-whisper, whisper.cpp, or a custom `STUDIO_ASR_SCRIPT`. It is cached for a minute and re-checked before each transcription.
- With no transcription backend:
  - `POST /api/transcribe` returns a one-line 409 that points to SRT import.
  - The "Auto captions" button is greyed out; clicking it shows that line.
  - A new **Import SRT** file button sits next to it.
  - The MCP `import_srt` tool now also accepts a file path.
- The batch pipeline already skipped captions with a message.

**One feature table.** `FEATURES` in `server/optional.mjs` says which feature needs which optional component and what happens without it:
- `README.md` contains the identical table under "Optional components", and a test keeps the two in step.
- `GET /api/capabilities` serves the table with what is available on this machine.
- The new MCP tool `capabilities` returns it in short form.
- `npm run doctor` also lists Remotion.
- The README's top section now says plainly that Studio needs only Node.js and ffmpeg, and what Remotion costs larger companies.

**How unavailable features are shown.**
- In the editor, motion-graphic buttons (Quick GFX, Add at playhead, and Lottie from the media pool or the timeline) are greyed out when Remotion is absent. Clicking one shows one line: why, and `npm run remotion:install`. A note above the list says the same.
- The engine menu shows "Remotion (not installed)".
- The MCP instructions and the `motion` agent prompt tell agents to call `capabilities` and to use title, lower third, text, image and B-roll when Remotion is absent.

**Bug fixed on the way.** Media, previews, clean audio, LUTs and note pictures returned 404 when their path contained a folder starting with a dot, such as `.cache` or a clone inside `~/.something`. Express `sendFile` ignores dot-folders by default; these calls now pass `dotfiles: 'allow'`. This affected the Remotion preview before O2 too.

### How it was verified (same machine as O1: macOS, Apple Silicon, Node 24.13, Homebrew ffmpeg 9.0.2 without libass or drawtext, Python 3.9 without Whisper)

**Basic checks.**
- `npm run typecheck` exits 0 with Remotion absent (core only) and with Remotion installed (core plus `remotion/`).
- `npm test`: 30 of 30 pass, with Remotion absent and with it installed. There are 10 new tests:
  - `tests/optional.test.ts`:
    - Remotion detection: absent, installed, switched off;
    - no Remotion in the root `package.json`, and no Remotion imports outside `remotion/`;
    - the README table matches `FEATURES`;
    - the ffmpeg plan with and without Remotion and libass.
  - `tests/ffrender.test.ts`, on generated media:
    - pieces cover the main track exactly with a reorder, a speed change and a ramp;
    - the filter graph;
    - the ASS output;
    - a full render with ffprobe checks of duration, codec and size;
    - a ranged render;
    - three single frames.
  - `tests/server-no-remotion.test.ts` starts the real server with Remotion off:
    - capabilities;
    - import and edit, including a shape;
    - SRT import;
    - a rendered JPEG frame;
    - the one-line 409 for `engine: remotion` and for `transcribe`;
    - an ffmpeg export of the right length, whose job lists the shape as left out.

**Proof with Remotion absent, on a fresh copy.** I copied exactly the publishable files to `./.cache/fresh-o2`.
- `PORT=4140 npm start` ran `npm install`. 234 packages were installed, none of them Remotion.
- It built the UI (`build-info.json`: `remotionPreview: false`) and started.
- The server printed `renderer: ffmpeg. Remotion is not installed (it is optional); to enable it: npm run remotion:install, then restart Studio`.
- `npm run typecheck` and `npm test` (30 of 30) also pass inside that copy.

Against that server:
- **`scripts/no-remotion-check.ts`: 22 of 22 checks pass.** The edit:
  - imports two generated clips of different sizes and frame rates, a picture and music;
  - cuts, splits and reorders;
  - sets 2× speed on one clip and a speed ramp on another;
  - adds a zoom, a project grade, a per-clip grade and a LUT;
  - adds bw, mirror and glow effects, and dip and slide transitions;
  - adds title, lower-third, text and kinetic overlays;
  - adds a picture, B-roll, a progress bar, ducked music, a logo and SRT captions.

  The checks:
  - Four rendered frames, a contact sheet, a scope and a thumbnail come back.
  - The plan lists the kinetic graphic as left out.
  - The `remotion` engine and `transcribe` are refused with one line each.
  - The full export is h264 1280×720 with aac and a `mov_text` subtitle track plus an `.srt`. It is 15.49 s long, matching the timeline exactly.
  - A ranged export of 2–5 s is 3.00 s.
- I looked at frames from the export. The zoom, picture, logo, progress bar and vignette are right. The mirror, the dip and the glow fall only on their own clips. The 2× and ramped clips show the expected source timecodes.
- **`scripts/preview-check.ts` drove the real editor in headless Brave through the DevTools protocol, without extra packages: all checks pass.**
  - The editor loads and uses the built-in preview.
  - "Auto captions" is shown as unavailable, with its line.
  - Import SRT is offered.
  - The engine menu says "Remotion (not installed)".
  - Space plays: a video element plays and the timecode moves from 00:00.00 to 00:02.50.
  - Space pauses: the timecode stops.
  - There are no page errors.
  - The same checks pass against `npm run dev` (Vite on port 5199, proxying to the server).
  - In the screenshots the video, mirror, zoom, captions, lower third, picture, logo, progress bar and the "needs Remotion" placeholder are all visible.
- **`scripts/mcp-smoke.ts`** (now also calling `capabilities`, `import_srt` and `transcribe`) works through the real MCP server.
  - `view_frame` now returns an image. It failed in O1 because it needed Remotion.
  - `transcribe` returns the one-line error.

**The libass path.** I downloaded an ffmpeg 7.1 build that has libass, from the `imageio-ffmpeg` wheel, into `./.cache`, and pointed `FFMPEG` at it.
- The same 22 checks pass, now with "captions burned in, no subtitle track".
- The title card, lower third, text and captions are visible in the export frames.
- A bug was found and fixed on this path: titles and lower thirds were invisible in single frames and windows that start after the overlay. The ASS script now keeps timeline times and the window is shifted with `setpts`.

**The Remotion path, with `npm run remotion:install`.**
- Install took 37 s and added 168 packages to `remotion/node_modules`.
- The Remotion typecheck passes.
- The editor build includes a separate 797 kB Remotion preview chunk, and the browser check confirms the Remotion player is used.
- Remotion's own downloaded headless shell (Chromium 158) hangs on this machine, even for `--dump-dom about:blank`. With `REMOTION_BROWSER` pointing at the installed Brave browser:
  - a Remotion still rendered;
  - a full `remotion` engine export finished (15.49 s);
  - an ffmpeg export with Remotion-rendered graphics finished, with the kinetic text visible.
- With the shell hanging, frames fell back to ffmpeg after one logged line, as designed.
- Afterwards I ran `npm run remotion:remove`, so this working copy is back to the default (no Remotion). Typecheck and tests pass again in that state.

**Privacy.** `node scripts/privacy-scan.mjs` scanned 102 publishable files and reported "Nothing found". No private term, path, key or e-mail was added in this phase.

### Not verified / could not run
- **Linux, WSL and Windows were not run.** As in O1, `ffrender.ts` escapes Windows paths for filter options, but this has not been run on Windows.
- **The headless shell hang was diagnosed, not fixed.** On this machine Remotion's own headless shell hangs. This looks like a problem with this OS and that browser build, and is outside our code. The README now explains `REMOTION_BROWSER`. Remotion rendering with its default browser was therefore not verified here.
- **Audio playback in the built-in preview** was checked only through the media elements' state (they play and seek). The audio was not listened to, because the headless browser was muted.
- **Real Whisper transcription** was not run, because no engine is installed. Only the "unavailable" paths were tested.
- **Long footage** (an hour-long lecture with hundreds of cuts) was not rendered in this phase. Only clips of up to 20 s were. The single-`select` design is the same as the old fast path, but its speed on long files was not measured.

### Open items
1. **Colour differs between the renderers.** In a side-by-side frame from the same project (teal-orange LUT at 60% plus a grade), the Remotion export looks lighter and more saturated than the ffmpeg export. The ffmpeg maths is the same as the old fast path. Which one matches the intended look was not investigated (the WebGL LUT versus `lut3d`, or the order of grade and LUT).
2. **The built-in preview does not show LUTs** and simplifies caption animations. The monitor badge and the feature table both say so. `remotion/lut.tsx` has a WebGL LUT shader that could be ported to the built-in preview later.
3. **Some UI text is still in Bengali** (for example the comment and note buttons on the monitor, the Storyboard pane, and the default overlay texts). This is left for O4's English pass.
4. **`dist/` built while Remotion was installed contains the Remotion preview chunk.** `npm start` rebuilds automatically when Remotion is installed or removed, but a plain `npm run build` follows whatever is installed at that moment. This is documented in `vite.config.ts`.
5. **Cleanup.** The test media, renders, browser profile, libass ffmpeg and fresh copy made for this phase were deleted from `./.cache` afterwards. `.cache/private-terms.txt` was kept, as O1 requires.

## Phase O2, part 2: our own graphics renderer replaces Remotion as the default

Status: **done**, and partly superseded by later work. Open items are at the end of this section.

Studio now draws every graphic and every caption style itself, in Node, on a canvas, and pipes the frames straight into
ffmpeg. There is no browser, no React and no paid dependency in this path. The editor's built-in preview runs the same
drawing code on a browser canvas, so the preview and the export show the same graphics. At the end of this phase
Remotion was still needed for Lottie animations and a few exact looks. It sits behind a switch for people who already
use it.

**Superseded since this phase was written.** The ffmpeg renderer was extended to draw the slide, wipe, zoom, whip and
light-leak transitions, camera shake, the VHS scan lines, the pop / slide / rotation of a video picture-in-picture, the
blur behind glass panels and the highlighter multiplied into the picture; Lottie animations are drawn by the optional,
BSD-licensed Lottie engine (Skia's Skottie inside `canvaskit-wasm`). **Nothing in an export needs Remotion any more.**
Where this section says otherwise, it records the state at the end of the phase. The current table is in README.md and
`server/optional.mjs`.

### 1. Choosing the canvas library: the licence check

I checked the licence of every candidate before installing it:

| Candidate | Licence (npm metadata) | Notes |
|---|---|---|
| `@napi-rs/canvas` 1.2.1 | MIT. The platform packages (darwin-arm64, linux-x64-gnu, win32-x64-msvc) are also MIT. | Skia, with HarfBuzz text shaping. Prebuilt binaries for macOS, Linux (glibc and musl, x64 and arm64) and Windows (x64 and arm64). No system libraries needed. |
| `skia-canvas` 4.0.1 | MIT | Also Skia. Not tried, because the first choice passed the Bengali test. |
| `canvas` (node-canvas) 3.2.3 | MIT | Cairo + Pango. These often need system libraries (Pango and Cairo are LGPL), so it was not used. |

**Chosen: `@napi-rs/canvas` 1.2.1**, pinned exactly in `dependencies`.

I read the SBOM shipped in the binary package (`sbom.cdx.json`, 144 components) for what the `.node` binary bundles:

- **Permissive (MIT / Apache-2.0 / BSD / ISC / Zlib / Unlicense):** HarfBuzz (MIT), expat (MIT), zlib, libwebp (BSD-3), libavif and libaom (BSD-2), and the Rust crates.
- **Other permissive notices:**
  - FreeType: FTL (BSD-style, asks for credit);
  - ICU: ICU licence;
  - libpng: libpng-2.0;
  - libjpeg-turbo: BSD-3, IJG and Zlib.
- **Weak copyleft: MPL-2.0.** Four Rust crates from the Servo project: `cssparser`, `cssparser-macros`, `selectors` and `dtoa-short`. MPL-2.0 is file-level copyleft. Redistributing the unmodified binary is allowed; the obligation is that the MPL source stays available, and it is on crates.io. **O3 must list this in THIRD-PARTY.md.**
- **No licence listed in the SBOM:** `clap`, `clap_builder`, `clap_lex`, `anstyle`, `strsim`, `cxxbridge-cmd`, `skia-fontations`, and Skia itself. These are build tools and Skia, which is BSD-3. I did not check them further here; **O3 should.**
- Nothing GPL or commercial is listed.

**Other new pieces:**

| Piece | Licence | Use |
|---|---|---|
| `harfbuzzjs` 1.6.4 | MIT | devDependency, used only by the shaping tests as the independent reference |
| 21 icon outlines from Lucide | ISC | `lucide-react` was already a dependency. The outlines are copied into `shared/overlay/icons.ts` by `scripts/gen-icons.mjs`, with the ISC licence text included in the file. |

**Fonts.** No new font files were added. The renderer uses the `@fontsource` WOFF files that were already a runtime dependency (SIL OFL).
- Four `@expo-google-fonts` TTF packages were only there for libass and are no longer used, so they were removed: `anek-bangla`, `anton`, `baloo-da-2` and `bebas-neue`.
- Two TTF packages stay as devDependencies, only for the independent shaping test: `hind-siliguri` and `noto-sans-bengali`.

### 2. Bengali shaping, proved first

Before I built anything else, I checked that the canvas library shapes Bengali correctly (`tests/lib/shaping.ts`, `tests/shaping.test.ts`, `scripts/bangla-shaping-check.ts`). The method:

- **Five test strings:**
  - conjuncts: ক্ষ জ্ঞ ন্ত্র স্ত্র ক্ত শ্চ
  - reph, ra-phala and ya-phala: র্ক ক্র ক্য দ্ধ ঙ্গ
  - vowel signs written before or around the letter: কি কী কে কৈ কো কৌ কৃ
  - real words: বাংলা যুক্তাক্ষর পরীক্ষা
  - Bengali digits: বিজ্ঞান ও প্রযুক্তি ২০২৬
- **Three drawings of each string:**
  1. the canvas draws it with `fillText`;
  2. an independent reference, HarfBuzz (harfbuzzjs, WASM), shapes the same font file, and its glyph outlines are filled;
  3. a negative control: every code point shaped on its own, which is what a library without shaping produces (visible hasant and dotted circles).
- **The pass criteria:**
  - HarfBuzz output has no dotted-circle glyph and no missing glyph;
  - the ink overlap (IoU) between the canvas drawing and the reference is above 0.9;
  - the canvas drawing is clearly further from the negative control;
  - the canvas width is within 2 % of HarfBuzz.
- Words are compared one at a time. With split font files, a space can come from the Latin file, as it does in browsers.

**Result on the first run: it passed.** `@napi-rs/canvas` shapes Bengali correctly, so no other library was needed.
- Final run: all **80 samples** pass. That is 16 faces × 5 strings: every Bengali face the renderer registers (all 9 Bengali families, 14 faces), plus the two independent TTF files.
- The lowest IoU against HarfBuzz is 0.92. The negative control is at 0.18–0.46.
- I also looked at the comparison sheets: the conjuncts, reph and vowel signs are drawn correctly, with no dotted circles.

**A real bug found on the way: font weights.** `@napi-rs/canvas` does not choose between several weights registered under one family name: it always used the last one, so "400" text came out bold.
- The fix: each weight is registered as its own family, for example `"Hind Siliguri 700"`, with its Bengali and Latin subsets merged.
- `fontCss()` picks the face the way a browser does (CSS font matching), and emboldens synthetically only when the font has no bold face, as browsers do.
- A test covers this.

### 3. What was built

**Shared drawing code: `shared/overlay/`.** This is plain canvas 2D code, used by the export and by the browser preview.
- `graphics.ts`:
  - title card, lower third, and text with fade / pop / slide / typewriter / word by word;
  - kinetic typography;
  - the seven self-drawing shapes: arrow, circle, underline, box, highlighter, tick, cross;
  - counter (Bengali digits when the counter's text is Bengali), progress bar;
  - subscribe button with a cursor click;
  - picture-in-picture frame: rounded corners, border, shadow, rotation, pop or slide;
  - the stat, comment and post cards, icon badges, network scene and growth chart (these use the Lucide outlines).
- `captions.ts`: **all 19 caption styles.** The nine original ones are classic, karaoke, lime, stagger, kinetic, box, outline, neon and minimal. The ten newer ones are lectureBar, underline, gradient, shadow3d, reveal, bounce, duo, glass, tag and focus. Effects are applied per word, never per letter, so conjuncts stay whole.
- `anim.ts`:
  - the damped spring, written out analytically at frame / fps, plus the easings;
  - enter/exit;
  - typewriter by grapheme cluster: a Bengali letter never appears half-built (tested: it never ends on a hasant).
- `text.ts`: wrapping, plus CSS-like text shadows, strokes and box shadows. Shadows follow the canvas transform, as CSS shadows do.
- `fontcss.ts`: font matching, as described in section 2.
- `frame.ts`: which overlays and captions are drawn, in what order, at a given time.

**Server side: `server/overlay/`.**
- `fonts.ts` registers the `@fontsource` files.
- `OverlayLayer` draws the frames of a timeline window and returns them as raw RGBA.

**`server/ffrender.ts`, the default export engine:**
- It adds the layer as `-f rawvideo -pix_fmt rgba -i pipe:0`, and feeds it frame by frame with back-pressure.
- It blends the layer only inside the intervals where something is drawn.
- Video picture-in-picture: ffmpeg composites the moving picture (cover-scaled, with a rounded mask generated on the canvas, fading in and out), and the canvas draws its shadow and border.
- B-roll is composited before video pictures, so a picture-in-picture stays above B-roll and below its own frame.

**Left in ffmpeg, not reimplemented:** zoom, punch-in, Ken Burns, blur, grain, glow, RGB split, mirror, letterbox, transitions, speed and speed ramps, grade, LUTs, vignette, logo and the audio mix.

**libass is no longer used.**
- Captions and titles are burned in by the built-in renderer on every ffmpeg build.
- An `.srt` file is still written beside each export that has captions.
- The libass check was removed from `npm run doctor`. The `ass` / ASS-script code and the TTF font copying were removed.

**Remotion behind a switch.**
- Default (`STUDIO_GRAPHICS` unset, or `builtin`):
  - the built-in renderer draws everything;
  - if Remotion is installed and on, it is asked only for Lottie overlays, which it renders as transparent clips laid over the picture.
- `STUDIO_GRAPHICS=remotion` with Remotion installed:
  - Remotion draws the graphics, as before part 2;
  - the built-in renderer draws only the captions.
- `STUDIO_GRAPHICS=remotion` without Remotion: the built-in renderer is used, and the server says why at start-up.
- `STUDIO_REMOTION=off`, the "full (Remotion)" engine and the Remotion preview player are unchanged.
- **Lottie is Remotion-only**, and this is marked:
  - in the feature table, the plan and the MCP instructions;
  - in the preview, as a labelled box;
  - in the editor's add button, which shows one line on why and how to enable it;
  - in the export, which lists it as left out.

**Whisper still falls back to SRT import** (from part 1). The server, the editor and the MCP tool behave as before, and this was verified again: see section 4.

**Editor (`web/NativePreview.tsx`).**
- The DOM text overlays, caption approximations and "needs Remotion" boxes were replaced by one `<canvas>`, drawn by `shared/overlay/frame.ts`.
- The fonts are loaded with `document.fonts.load` first.
- Only Lottie still shows a placeholder.
- In the inspector, the graphic buttons are no longer greyed out.

**Other text kept consistent with the new behaviour:**
- the MCP tool descriptions and the `capabilities` tool, which now reports who draws graphics instead of reporting libass;
- `.claude/agents/motion.md`;
- the server start-up line;
- `npm run doctor`;
- the Remotion scripts' messages;
- `.env.example` and the README (the intro, the features, the export engines, the configuration table with `STUDIO_GRAPHICS`, and the layout).

**Bugs found and fixed on the way:**
- **In the optional Remotion composition (our MIT code in `remotion/`):** text overlays with fade / typewriter / word-by-word, and pictures with a fade, lost their centring. `translate(-50%,-50%) … none` is an invalid CSS transform, so browsers dropped it. This showed up in the comparison below; after the fix, those cases match.
- **In the ffmpeg graph:** a video picture-in-picture or B-roll that starts between source frames showed nothing in single-frame renders. Fixed with `fps=…:start_time=0`.
- **Video B-roll fades** restarted at the start of a ranged window. They now use the overlay's own time.
- **The default "Subscribed ✓" label:** no bundled font has ✓, so the tick is drawn as a path.

### 4. How it was verified

All of this ran on the same machine as before: macOS on Apple Silicon, Node 24.13, Homebrew ffmpeg 9.0.2 **without libass or drawtext**, and Python 3.9 without Whisper.

**Basic checks:**
- `npm run typecheck` exits 0, both with Remotion absent and with it installed (core plus `remotion/`).
- `npm test`: **43 of 43 pass** with Remotion absent (final run). With Remotion installed, 42 of 42 passed; the `STUDIO_GRAPHICS` config test was added after that run. New or changed tests:
  - `tests/shaping.test.ts`: the Bengali proof from section 2, for every renderer face and both TTF files.
  - `tests/overlay.test.ts` (11 tests):
    - every graphic draws, and nothing is drawn outside its time;
    - shapes draw themselves on, and fade, typewriter and slide move;
    - typewriter is grapheme-safe;
    - Bengali digits in counters;
    - all 19 caption styles draw, and each one changes when the next word is spoken;
    - captions-only mode and the merged intervals;
    - font weights;
    - the picture-in-picture frame and its rounded mask, checked pixel by pixel;
    - a real ffmpeg frame that shows the title card's colour and a burned-in caption.
  - `tests/ffrender.test.ts`: the canvas input in the graph, and an export where only the Lottie animation is listed as left out.
  - `tests/optional.test.ts`: the plans with and without Remotion and with the switch; the README table matches `FEATURES`.
  - `tests/config.test.ts`: `STUDIO_GRAPHICS`.
  - `tests/server-no-remotion.test.ts`: an export with a shape and captions leaves nothing out.

**Proof with Remotion absent, on a fresh copy of the final code.** I copied exactly the publishable files into `./.cache/fresh-o2` and ran `PORT=4185 npm start` there.
- npm installed 233 packages, none of them Remotion. It built the UI and started.
- The server printed: `renderer: ffmpeg + built-in graphics. Remotion is not installed (it is optional); only Lottie needs it`.
- **`scripts/no-remotion-check.ts`: 22 of 22 checks pass.** The project uses:
  - two clips, reordered, with 2× speed, a speed ramp, a zoom, a grade, a LUT, effects and transitions;
  - title, lower third, text and kinetic text;
  - a picture-in-picture image with a border, rotation and pop;
  - a video picture-in-picture;
  - circle and arrow shapes;
  - a counter with Bengali digits, the subscribe button, a stat card, a comment bubble and icon badges;
  - B-roll, a progress bar, ducked music and a logo;
  - SRT captions in karaoke style with a Bengali line.

  The results:
  - the plan leaves **nothing out**;
  - the full export is h264 + aac, 15.49 s, matching the timeline;
  - the captions are burned in, with no subtitle track, and there is an `.srt` beside the file;
  - a ranged 2–5 s export is 3.00 s long;
  - the `remotion` engine and `transcribe` are each refused with one plain line.

  I looked at eight export frames: every graphic is where it should be, and the Bengali is shaped.
- `npm run typecheck` and `npm test` (43 of 43) also pass inside that copy.
- **`scripts/preview-check.ts`**, in headless Brave against the fresh server: all checks pass.
  - The built-in preview plays and pauses.
  - Auto captions is shown as unavailable, and Import SRT is offered.
  - The graphics canvas has drawn pixels, and there are no page errors.
  - In the screenshots, the preview shows the kinetic text, shapes, picture frame, lower third, karaoke caption, progress bar and comment bubble, as in the export.
- **`scripts/mcp-smoke.ts`** works through the real MCP server: `capabilities` reports `ffmpeg + built-in graphics`, and `view_frame` returns an image.

**The Remotion switch, with `npm run remotion:install`** (and `REMOTION_BROWSER` set to Brave, as in part 1). I ran `scripts/remotion-switch-check.ts`:
- Default mode: graphics are drawn by the built-in renderer. A Lottie file I wrote (a red square that grows) is rendered by Remotion, and the plan leaves nothing out. The 4.00 s export shows the kinetic text, the Lottie square and the Bengali caption.
- `STUDIO_GRAPHICS=remotion`: graphics are drawn by Remotion, captions by the built-in renderer. The plan leaves nothing out, and the 4.00 s export is correct.
- Afterwards I ran `npm run remotion:remove`, and typecheck and tests passed again (42 of 42 at that point; 43 of 43 in the final run).

**A reference comparison against Remotion** (`scripts/remotion-compare.ts`).
- The setup: the same project frame over a black clip, drawn once by Remotion (`renderStill`) and once by the built-in renderer through ffmpeg, at 1280×720.
- The cases: 26 graphic cases and all 19 caption styles. Each case writes a side-by-side picture.
- The metric is the overlap of bright pixels (IoU) plus the mean absolute difference (0–255).

| Result | Cases |
|---|---|
| IoU 0.94–1.00 | title, lower third, all five text animations, kinetic (Latin), all seven shapes, counter, progress, subscribe, comment, post |
| IoU 0.85–0.93 | Bengali kinetic text, Bengali counter, network; captions box, outline, neon, underline, gradient, shadow3d, reveal, duo, tag, focus, lime |
| IoU 0.61–0.77 | stat, icons, growth (0.43); captions classic, karaoke, stagger, kinetic, bounce, glass, lectureBar, minimal |

- The mean difference is ≤ 2.5 in every case.
- I looked at every low case side by side. They show the same design, colours and positions. What differs:
  - shifts of 1–4 px in thin caption text;
  - glows: the stat number's glow is weaker than Chrome's, and the icon glow spreads slightly differently;
  - the growth chart is 1–2 px off;
  - lectureBar's underline sits about 2 px higher.
- I found no missing element or wrong layout in the final run. Two real differences were fixed after the first run:
  - the icon badge glow had filled the badge;
  - the classic and minimal captions had counted a trailing space.

**Speed, measured once on this machine** (60 s of 1080p25 test footage, `h264_videotoolbox`):
- 6.8 s without graphics;
- 7.9 s with karaoke captions for the whole length plus a progress bar;
- drawing alone is about 1.2 ms per frame.

No other benchmark was run.

**Privacy.**
- `node scripts/privacy-scan.mjs` scanned 119 publishable files and reported "Nothing found".
- **Found and fixed:** the new local runner file `run-oss2.sh` (untracked) contains the drive path and was not git-ignored. The privacy test caught it, and it is now in `.gitignore`. It is a local tooling file like `run-oss.sh` and must be deleted before publishing (see O1, open item 2).

### 5. The feature table as it was at the end of this phase

(The current one is in README.md, `server/optional.mjs` and `GET /api/capabilities`: the rows below about transitions,
shake, VHS, glass blur, the highlighter, video picture-in-picture and Lottie no longer need Remotion. See the note at
the top of this section.)

| Feature | Needs | Without it |
|---|---|---|
| Import, cut, split, trim, reorder, undo, markers, transcript editing, silence removal, QA | nothing extra (Node.js + ffmpeg) | - |
| MP4 export: several clips, any order, speed and speed ramps, grade, LUTs, zooms, Ken Burns, effects, fades, B-roll, video picture-in-picture, logo, music, ducking, loudness | nothing extra (Node.js + ffmpeg) | - |
| Graphics in exports, drawn by the built-in renderer: title card, lower third, text animations (fade, pop, slide, typewriter, word by word), kinetic typography, shapes (arrow, circle, underline, box, highlighter, tick, cross), counters (with Bengali digits), progress bar, subscribe button, picture-in-picture frames, stat / comment / post cards, icon badges, network, growth chart | nothing extra (Node.js + ffmpeg) | - |
| Captions burned into the picture, in all 19 caption styles (Bengali shaped correctly) | nothing extra (Node.js + ffmpeg) | - |
| Editor preview: cuts, speed, reframe, grade, zooms, transitions, effects, B-roll, and the graphics and captions drawn by the same code as the export (LUTs are not shown) | nothing extra (Node.js + ffmpeg) | - |
| Agent "eyes": rendered frames, contact sheets, scopes, thumbnails | nothing extra (Node.js + ffmpeg) | - |
| Timestamps printed on contact sheets | ffmpeg built with freetype/drawtext (optional) | contact sheets have no labels |
| Lottie animations (After Effects / Bodymovin, LottieFiles) | Remotion (optional, not MIT) | shown as a labelled box in the preview, left out of exports and listed |
| Slide, wipe, zoom, whip and light-leak transitions; camera shake; the exact VHS look | Remotion (optional, not MIT) | the ffmpeg renderer uses a fade from black, grain + RGB split for VHS, and leaves out shake; the export says so |
| The "full (Remotion)" export engine, with the exact looks the ffmpeg renderer simplifies: background blur behind glass cards and glass captions, the highlighter multiplied into the picture, pop / slide / rotation of video picture-in-picture | Remotion (optional, not MIT) | the ffmpeg renderer draws glass panels without blur, the highlighter see-through, and video pictures with a fade; the export lists these |
| Frame-exact Remotion player in the editor | Remotion (optional, not MIT) | the built-in preview |
| Graphics in ffmpeg exports drawn by Remotion instead of the built-in renderer (for people who already use Remotion) | Remotion (optional, not MIT) + STUDIO_GRAPHICS=remotion | the built-in renderer draws them |
| Storyboard workspace (a separate Remotion project you point STORYBOARD_DIR at) | Remotion (optional, not MIT) | off; the Storyboard tab says how to turn it on |
| Automatic captions (speech to text) | Python + a Whisper engine (optional) | import an SRT file (editor: Import SRT button; agents: the import_srt tool) |

### Not verified / could not run

- **Linux, WSL and Windows were not run.** npm lists prebuilt `@napi-rs/canvas` binaries for them, but none was loaded here. The `pipe:0` input was chosen because it is the most portable choice, but it was run only on macOS. O5's CI is the first real test.
- **The preview was tested only in a Chromium-based browser (Brave).** Safari and Firefox were not tried. Safari does not support `ctx.filter`, so the soft blur of the "focus" caption style is likely to be missing there.
- **Long footage:** the longest render was 60 s. An hour-long export was not tried.
- **Emoji are not covered.** No emoji font is bundled. An emoji in a text or comment (for example the 🔥 in the editor's sample comment text) is drawn only if the system has an emoji font that Skia finds. On a bare Linux machine it will probably be missing.
- **Remotion with its own downloaded headless shell** still hangs on this machine (as in part 1), so the Remotion runs above used Brave.

### Open items

1. ~~**Differences from Remotion that remain**~~ Done after this phase, except the last item:
   - ~~the glass panels do not blur what is behind them;~~ the ffmpeg renderer blurs them (the editor's quick preview
     still does not);
   - ~~the highlighter is see-through instead of multiplied;~~ it is multiplied into the picture;
   - ~~video picture-in-picture only fades: no pop, slide or rotation;~~ it pops, slides and rotates;
   - small 1–4 px text offsets and slightly different glow strengths (still true).
2. ~~**O3 needs to record in THIRD-PARTY.md:**~~ Done in O3, see below.
   - `@napi-rs/canvas` and everything bundled in its binary, including the MPL-2.0 crates and the components the SBOM leaves without a licence;
   - the Lucide icon outlines (ISC);
   - the `@fontsource` fonts the renderer now draws with;
   - `harfbuzzjs` (a devDependency).
3. **Overlay frames are drawn on the server's main thread** while ffmpeg encodes. The server can answer other requests whenever the pipe to ffmpeg is full, but how responsive it stays during a long export was not measured. A worker thread would be cleaner.
4. `DATA_SUBDIRS` still creates an unused `fonts/` folder, which libass used before. It is harmless, but it can be removed later.
5. **Note for O4's troubleshooting page.** Do not suggest `PORT=4190` in the docs. Node's `fetch` refuses some ports (4190 is one of them), so the MCP server and the scripts cannot reach a server on that port. I hit this during the fresh-copy run and moved to port 4185.
6. **Cleanup.** Everything made for this phase in `./.cache` was deleted: the fresh copies, test media, renders, galleries, shaping sheets, the comparison pictures, the Remotion bundle and the data folders. About 720 MB was freed. Remotion was removed again with `npm run remotion:remove`. `.cache/private-terms.txt` was kept, as O1 requires.
   - **Outside this folder, against the rule.** Two third-party tools wrote to the OS temp folder: they do this by themselves, and our code does not ask them to.
     - Headless Brave, used by the Remotion runs and the preview check, made four small profile folders (20 kB). I deleted them.
     - `tsx`, which runs every `npm` script since O1, keeps its compile cache there (`tsx-501`, 3.7 MB). I left it, because it is shared and was there before this phase.
     - O5 could point both at `./.cache` (`TMPDIR` for the scripts).

   The developer scripts written for this phase stay in `scripts/`:
   - `bangla-shaping-check.ts`
   - `overlay-gallery.ts`
   - `remotion-compare.ts`
   - `remotion-switch-check.ts`
   - `gen-icons.mjs`

## Phase O3: licence audit

Status: **done**. Open items, including one decision only the owner can make, are at the end of this section.

### What was done

**`LICENSE`.** The MIT licence. The copyright line reads `Copyright (c) 2026 [COPYRIGHT HOLDER - TO BE FILLED IN BY THE OWNER BEFORE PUBLISHING]`. I did not guess a name. `package.json` now says `"license": "MIT"`, and `package-lock.json` has the same field.

**`remotion/package.json`.** It used to give Remotion's licence as the licence of our own folder. It now says `MIT`, because the compositions in `remotion/` are our code. The description still says plainly that the Remotion packages it installs are not MIT.

**`THIRD-PARTY.md`.** It contains:
- A flags table covering everything copyleft, commercial or unusual: Remotion, `@remotion/effects` (`UNLICENSED`), the Remotion packages with no licence declared, `mediabunny` (MPL-2.0, Remotion only), the four MPL-2.0 Rust crates inside the canvas binary, `caniuse-lite` (CC-BY-4.0, build only), ffmpeg (LGPL, or GPL with `--enable-gpl`; not bundled), and H.264/AAC patents.
- Every direct runtime dependency and dev tool, with its version, licence and why it is needed. `tsx` and `vite` are marked as needed to *run* Studio from source, not only to develop it.
- All 17 font families: package, licence, the copyright line from the package's `LICENSE` file (with e-mail addresses left out), and what each font is used for. There are 9 Bengali families. 16 are OFL-1.1 and Permanent Marker is Apache-2.0. The file also explains the OFL conditions and notes that no emoji font is bundled.
- **The `@napi-rs/canvas` binary**, grouped by licence from its SBOM. The 9 entries the SBOM leaves without a licence were looked up:
  - `clap`, `clap_builder`, `clap_lex`, `anstyle` and `cxxbridge-cmd` are MIT OR Apache-2.0, and `strsim` is MIT. I checked these through the crates.io API.
  - Skia is BSD-3-Clause. I read its `LICENSE` on skia.googlesource.com.
  - `skia-fontations` lives in Skia's own tree (`src/ports/fontations`), so Skia's licence applies.
  - `canvas` is the napi-rs crate itself, which is MIT.
  - I also confirmed the MPL-2.0 licence of the four crates on crates.io.
- **The Lucide icon outlines** (ISC). The notice is already in `shared/overlay/icons.ts`.
- **VideoHub.** The question from O1 was whether any code was copied. I confirmed through the GitHub API that the repository is MIT. I then fetched six of its files and compared them with ours, line by line and in 12-token runs.
  - **Result: `server/notes.ts` contains short adapted passages.** They are the two ffmpeg commands that lay the drawing over the frame and crop the close-up, including the crop-margin maths, and the parsing of the PNG data URL.
  - The other files share only common idioms.
  - VideoHub's MIT notice is now reproduced in `THIRD-PARTY.md`, and the header of `server/notes.ts` says which part is adapted.
- **Credits for published formulas** used by the LUT generator: the S-Log3 curve, the gamut matrix and the Narkowicz ACES fit. I could not trace where the exact matrix values come from, and the file says so.
- **The asset audit table** (see below).
- **The optional components:**
  - **Remotion.** I read the licence on remotion.dev on 30 Nov 2026: free for individuals and companies of up to 3 people; the Company License is $25 per seat per month or $0.01 per render with a $100 monthly minimum; Enterprise starts at $500 per month. Remotion's docs also describe telemetry, which I did not examine.
  - **Chrome Headless Shell** and **lottie-web** (MIT).
  - **The four Whisper engines** and the models they download. All are MIT. I checked them through the GitHub API, PyPI and the Hugging Face model tags (large-v3 checked for each family), plus the openai/whisper README statement about the weights.
- **Two generated tables:** all 299 entries in `package-lock.json`, and all 216 entries in `remotion/package-lock.json`. Non-permissive licences are marked **FLAG**.

**`scripts/licenses.mjs` (`npm run licenses`)** regenerates those tables from the lock files without using the network. `--check` exits 1 in two cases: when the tables are out of date, or when the default install gains a package whose licence is not in the reviewed list.

**`dist/THIRD-PARTY-LICENSES.txt`.** A new Vite plugin in `vite.config.ts` writes the full licence text of every npm package bundled into the built editor. That is 21 packages: the 17 font packages, `lucide-react`, `react`, `react-dom` and `scheduler`. A copy of `dist/` therefore carries the notices that the OFL, ISC and MIT ask for.

**README.** It now says near the top that the project is MIT with **no paid dependency**, links `LICENSE` and `THIRD-PARTY.md`, and says that Remotion is an optional extra with its own non-free licence, including what it costs larger companies. A new "Licence" section replaces the old closing note.

### The asset audit

- **Git history.** I listed every file in every commit, starting with the clean copy. The repository has **never contained a binary asset**: there are no sound, video, image, font, LUT or Lottie files.
- **Sound effects, music beds and LUTs.** The 11 sound effects, 2 music beds and 9 LUTs are generated on first run by our own code in `server/library.ts`, using ffmpeg expressions and colour maths. They are kept, and recorded as our MIT code.
- **Fonts** come from npm and are all OFL or Apache-2.0, including the 9 Bengali families. They are kept, and recorded with their copyright lines.
- **Icons** are Lucide (ISC). They are kept, and recorded.
- **Test and sample media** are generated with ffmpeg. The only Lottie file is a red square that a check script writes at run time.
- **Deleted: nothing.** No asset without a provable licence was found, so there was nothing to delete or replace.
- **Other change:** the S-Log3 LUT description named a specific camera model. It now just says "Sony S-Log3". This is not one of the private items listed in O1, but it was a detail about one person's equipment.

### Private things found and removed in this phase

None. No owner name, path, e-mail, key or token was found. The only e-mail addresses I came across are in third-party licence files inside `node_modules` (the canvas package and Hind Siliguri). I left them out of `THIRD-PARTY.md`.

### How it was verified (same machine as before: macOS on Apple Silicon, Node 24.13, Homebrew ffmpeg 9.0.2)

- `npm run typecheck` exits 0.
- `npm test`: **50 of 50 pass**. 7 of these are new, in `tests/licenses.test.ts`:
  - `LICENSE` is MIT and has the placeholder, and `package.json` says MIT;
  - `THIRD-PARTY.md` matches the lock file;
  - every direct dependency is explained;
  - the default install has nothing copyleft, commercial or undeclared;
  - every font family the renderer uses is an OFL or Apache `@fontsource` package with that licence text, and appears in the font table;
  - no media, font, LUT or Lottie file can be published without an entry in the asset table;
  - the built-in library contains no URL;
  - the README's top 25 lines contain the licence statements.
- **Negative checks.** Both checks below failed as they should, and passed again once I reverted the change:
  - I added an untracked `.wav` and edited one licence in the generated table. Both tests failed with a clear message.
  - The `.wav` was then deleted and the file restored.
- `node scripts/licenses.mjs --check` passes.
- `node scripts/privacy-scan.mjs` scanned 123 publishable files and found nothing.
- **Fresh copy.** I copied exactly the publishable files into `./.cache/fresh-o3`. There:
  - `npm install` added 233 packages, none of them Remotion;
  - typecheck passed and 50 of 50 tests passed;
  - `npm run build` passed and wrote `THIRD-PARTY-LICENSES.txt` with 21 packages;
  - `licenses --check` passed.

### Not verified / could not do

- **No lawyer has reviewed this.** These are licence facts from package metadata, `LICENSE` files, the canvas SBOM and the upstream registries, not legal advice.
- **The canvas SBOM was read only for darwin-arm64.** The Linux and Windows binaries were not downloaded. They are built from the same source, but their SBOMs were not checked.
- **Remotion's licence text** (`LICENSE.md` inside the packages) was not read, because Remotion is not installed in this phase. The README and `THIRD-PARTY.md` rely on the pricing page I fetched.
- **The origin of the S-Gamut3.Cine matrix values was not traced.**
- **The VideoHub comparison covered six of its files.** These are the ones related to notes, review and jobs. I did not compare the whole of its 200+ files with ours.

### Open items

1. **The owner must fill in the copyright holder in `LICENSE`** before publishing. This is a name or "Studio contributors"; I was told to ask, not guess.
2. **Decide whether to keep `server/notes.ts`'s adapted passages.** Keeping them with the notice, as now, is what MIT allows. Rewriting them is not necessary.
3. The O1 items about publishing from a fresh history and deleting the local tooling files still stand.
4. **Cleanup.** I deleted `./.cache/fresh-o3` (248 MB) and `./.cache/o3` (the VideoHub files fetched for the comparison and the licence scratch files, 264 kB). `.cache/private-terms.txt` was kept. My own files all went into `./.cache`. Outside this folder, as in O2, the tools wrote their own caches: `tsx` keeps its compile cache in the OS temp folder, and `npm install` in the fresh copy used npm's package cache in the home folder. I did not point either of them elsewhere.

## Phase O4: documentation a stranger can follow

Status: **done**, with the open items at the end of this section (three need the owner).

### What was done

**README.md, rewritten in English.** In order: one sentence on what Studio is; the licence block (MIT, no paid
dependency, Remotion optional and not MIT, with its price for larger companies); the animated demo; a contents line; a
**Status** section that says plainly what was and was not run (macOS only; MCP tested with the official MCP client;
Claude Code's `.mcp.json` not exercised in a full session; Whisper not run); install per system; **"Your first edit in
five minutes"** (`npm run example`, open it in the editor, then a prompt to give your own agent); **connecting Claude
Code** (project `.mcp.json`, approval, `/mcp`, the bundled slash commands and sub-agents, `claude mcp add --scope user`
for other folders) and **other MCP clients** (the generic stdio configuration, marked as not tested); a feature table
with a "Checked" column saying how each row was verified and which parts were *not re-checked*; the optional-components
table (identical to `server/optional.mjs`, as the existing test requires); configuration; a documentation index;
licence notes (Remotion, ffmpeg's own licence and H.264/AAC patents); contributing. The old README claimed "29 tools";
the server has 33, and a test now checks the number. The README links the repository only as `OWNER/REPO`, in one
place (the clone command), and CONTRIBUTING.md repeats it once.

**docs/**
- `architecture.md`: the four programs and how they talk (MCP stdio → HTTP → server → WebSocket → editor), every
  folder, the life of an edit (choreography, undo, atomic ops, save, broadcast), timeline vs source seconds, the
  agent's "eyes", the life of an export (engine choice, the plan of what is left out, jobs), the WebSocket messages,
  the security model, optional components.
- `project-format.md`: the project file, **format version 1** (new, see below), a real example (the project
  `npm run example` builds, shortened), every field, all 35 edit operations, saved presets, the versioning rules and a
  changelog.
- `mcp-tools.md`: **generated from the running MCP server** by `scripts/gen-mcp-docs.ts` (all 33 tools with their
  parameters, types, defaults and the instructions the server gives the model). A test fails when it is out of date.
- `rendering.md`: how the ffmpeg renderer builds its graph, how the built-in graphics renderer draws on a canvas and
  pipes RGBA frames into ffmpeg, the `Env` a draw function gets, and step-by-step recipes to **add your own graphic**,
  **effect** and **preset**, plus the optional Remotion renderer.
- `troubleshooting.md`: start-up failures, ports (including the ports Node's `fetch` refuses, the O2 open item),
  connecting agents (including the "conflicting scopes" case found during this phase), encoders, drawtext, captions
  without Whisper, Bengali and emoji, preview differences, newer project files, the Remotion browser hang, network use.

**CONTRIBUTING.md, CODE_OF_CONDUCT.md (Contributor Covenant 2.1), SECURITY.md, `.github/` issue forms (bug report,
feature request) and a pull-request template.** CONTRIBUTING lists the checks to run for each kind of change and the
rules that keep the project free and publishable (licences, assets, nothing private, truthful docs, temp files in
`./.cache`). SECURITY.md states the real security model: no login, `127.0.0.1` by default, the API answers any origin,
and reports go through GitHub's private vulnerability reporting.

**The example project (`examples/first-edit`, `npm run example`).**
- `scripts/example.ts` generates a 14 s 1920×1080 clip with ffmpeg's own generators (`gradients`, `mandelbrot`,
  `testsrc2` with its source timecode, and an `aevalsrc` two-tone "voice" with two 1.6 s pauses). Nothing is
  downloaded, so the clip has no third-party rights. It falls back to ffmpeg's MPEG-4 encoder if libx264 is missing.
- It uses the running Studio server, or starts one on a free port, and **replays `edit.json` (17 MCP tool calls)
  through the real MCP server** with the official MCP client: create the project, import, `remove_silences`,
  `import_srt` (`captions.srt`, with one Bengali line), caption style, LUT and grade, title, progress bar, circle,
  counter, kinetic text, zoom, music, two sound effects, `qa_check`, `view_frame`, `view_sheet`, `export_video`.
- It checks the MP4 with ffprobe and prints where it is. Options: `--new-server`, `--name`, `--out`.

**README pictures from the example only.** `scripts/demo-media.ts` makes `docs/media/demo.gif` (2.1 MB, the whole
11.4 s export), `docs/media/example-frames.jpg` (four frames of it) and, with `CHROME` set, `docs/media/editor.png`
(the editor with the example project open, at 4.6 s). For the screenshot it runs its own server with a scratch data
folder in `./.cache`, refuses to save if the page text contains an absolute path, and hides the status bar's CPU load
and memory size, which describe this computer. All three are recorded in THIRD-PARTY.md's asset table.

**Project-file format version (new code).** The format had no version. Now:
- `Project.formatVersion` (`PROJECT_FORMAT_VERSION = 1` in `shared/timeline.ts`), written on every save;
- `shared/project-file.ts` `readProject()`: files without a version (format 0) are upgraded by filling missing fields
  with defaults; files from a newer Studio are skipped with one readable line and left untouched; non-projects are
  skipped with one line. The server loads every project file through it.

**`mcp/server.mjs` (new).** A launcher that registers tsx from Studio's own `node_modules` and starts `mcp/index.ts`,
so any MCP client can use `node /absolute/path/mcp/server.mjs` from any working directory. (`npx tsx mcp/index.ts`
only works when started inside the repository.) `.mcp.json` now uses `node mcp/server.mjs`.

**English UI and prompts (the O1 open item).**
- The Storyboard pane and the review-notes UI were entirely in Bengali; both are now English, as is the message the
  notes feature asks you to paste to the agent, and the automatic first chapter label (was Bengali, now "Intro").
- The default texts of new graphics and captions in the inspector and menu (Bengali sample words) are now English.
  Bengali still works everywhere; it is simply not the default text any more.
- `.claude/` agents and commands: transcription now uses language `auto` (it was forced to Bengali) and falls back to
  `import_srt` when `capabilities` says Whisper is missing; the Bengali trigger phrases are kept as examples next to
  English ones.

### Private things found and removed in this phase

None of them are spelled out here, so this file does not leak them again.

| Where | What | Fix |
|---|---|---|
| `web/StoryboardPane.tsx` | An empty-state text naming a numbered output folder of the owner's private production pipeline | Replaced by the real output location (`STORYBOARD_DIR/out/<date>/`) |
| `web/Inspector.tsx` | A preset-name placeholder naming a numbered book series from the owner's own work | "e.g. Weekly tutorial series" |
| `docs/media/editor.png` | The editor's status bar shows this computer's CPU load and memory size | Hidden in the screenshot by `scripts/demo-media.ts` |

No name, e-mail address, key or token was found. The privacy scan found two placeholder paths I had written into the
new docs (a made-up Linux home folder and a made-up Windows user folder); they are now `/path/to/studio/...`. The three pictures were checked with
`strings` for paths and names (none), and viewed.

### How it was verified (same machine as before: macOS on Apple Silicon, Node 24.13, Homebrew ffmpeg 9.0.2 without drawtext, no Whisper)

- `npm run typecheck` exits 0. `npm test`: **63 of 63 pass** (50 before this phase). New tests:
  - `tests/project-format.test.ts` (5): new projects carry the version; current files read unchanged; format-0 files
    upgraded without touching the input; newer or invalid files give one readable error; and against the real server,
    an old file is upgraded and saved with the version while a format-99 file is skipped and left untouched.
  - `tests/example.test.ts`: `npm run example` end to end into `./.cache` (2 pauses cut, QA PASS, h264 1920×1080 + aac,
    11.4 s by ffprobe, 5 captions, 3 segments, `formatVersion` 1).
  - `tests/mcp-launcher.test.ts`: `node mcp/server.mjs` started **from the filesystem root** (outside the repository;
    nothing is written there) lists the tools and answers `studio_overview` against a real server.
  - `tests/docs.test.ts` (6): `docs/mcp-tools.md` matches the live server; every relative link and heading anchor in
    the docs resolves; every `npm run` command mentioned exists; no repository URL other than `OWNER/REPO` (and two
    third-party ones); the "33 tools" and "35 operations" in the README match the code; the README pictures exist.
    Negative check: a scratch doc with a broken link, a missing heading, a missing npm script and an invented GitHub
    URL made three of these tests fail; the file was then deleted.
- **The example**: run several times on this machine (with its own server and against a running one); the output was viewed frame by
  frame: title, circle around the disc, counter, karaoke captions including the Bengali line (shaped correctly),
  kinetic text, zoom and progress bar are where they should be. Loudness of the export: −13.8 LUFS integrated.
  The MPEG-4 fallback of the clip generator was forced once (with a non-existent encoder name in a scratch copy)
  and produced a valid 14 s clip.
- **The "add your own graphic" recipe** in `docs/rendering.md` was applied step by step to a scratch copy of the
  repository: typecheck passed, the overlay tests (with the new `badge` added) passed, a PNG from `OverlayLayer` and a
  frame from `ffmpegStill` over the example clip both showed the badge, with a Bengali word shaped correctly, and the
  ffmpeg plan left nothing out. The preset recipe was applied too: it works, and `tests/presets.test.ts` then fails
  until the new key is added to its list, which the doc now says.
- **Fresh copy**: exactly the publishable files copied into `./.cache/o4/fresh`. `PORT=4187 npm start` installed 233
  packages, built the editor and started in **5 s** (npm's download cache on this machine was already filled, so a new
  machine will take longer). There: `PORT=4187 npm run example` finished in 23 s with the same result, `npm run
  typecheck` passed, `npm test` passed 63 of 63, `npm run smoke` worked (with the expected one-line `transcribe`
  error), and the editor answered 200.
- **Claude Code**: `claude mcp list` run in a scratch folder with a `.mcp.json` pointing at `node .../mcp/server.mjs`
  reported the server as "pending approval", so Claude Code reads the file and the command. I could not approve it
  non-interactively without writing to the user's Claude Code settings outside this folder, so a full Claude Code
  session with this repository's server was **not** run. In this repository's own folder, Claude Code also reported
  "conflicting scopes", because this machine has another MCP server called `studio` registered for the user; the
  troubleshooting page now covers that case.
- `node scripts/privacy-scan.mjs`: 150 publishable files, **nothing found** (after the fix above). `node
  scripts/licenses.mjs --check` passes.
- `.claude` prompts and docs: every claim about a command, file, tool, option, default or number was checked against the
  code; where I had guessed wrong, the docs were corrected (for example, the ffmpeg renderer normalises loudness in one
  pass, not two; importing the first video overrides a preset's frame size).

### Not verified / could not run

- **Linux, WSL and Windows** were not run (no VM here). The README, troubleshooting page and install table say so. The
  example's clip generator needs ffmpeg's `gradients` source; old ffmpeg versions were not tried.
- **Other MCP clients** (Claude Desktop, Cursor, VS Code, …) were not tried. The README gives the generic stdio
  configuration and says to check each client's documentation for where it goes.
- **A full Claude Code session** with this repository's `.mcp.json` (see above). The bundled slash commands and agents
  were edited but not run.
- **The editor screenshot** was made in headless Brave only.
- **Whisper**, the batch tool and review notes were not exercised in this phase (the feature table says so).
- The README's "five minutes" was not timed on a new machine with an empty npm cache.

### Open items

1. **For the owner, before publishing:**
   - fill in the copyright holder in `LICENSE` (from O3, still open);
   - replace `[INSERT CONTACT METHOD]` in `CODE_OF_CONDUCT.md` with a real contact (I must not invent one);
   - switch on GitHub's **private vulnerability reporting** in the repository settings, which `SECURITY.md` relies on,
     or put another private contact there;
   - replace `OWNER/REPO` (README clone command and CONTRIBUTING) once the repository exists.
2. **Importing the first video overrides a preset's frame size.** `import_media` with `addToTimeline` sets the project
   to the first video's size, even when the project was created with, say, the 9:16 `reel` preset. The docs describe
   this and tell you to apply the preset after importing; changing the behaviour is a decision for later.
3. **Saved user presets have no version number** (project files do now). Documented in `project-format.md`.
4. **Unknown overlay types are stored silently** by `add_overlay` and not drawn. A validation step would help agents.
5. The O1 items about publishing from a fresh git history and deleting the local tooling files (`OSS_BRIEF.md`,
   `run-oss*.sh`, `opencode.json`, `logs/`) still stand. O5 still has to add CI (GitHub Actions) and
   `release-checklist.md`; `npm test` already contains an end-to-end render (the example test).
6. **Cleanup.** Deleted: `./.cache/o4` (fresh copy, scratch copy for the recipe, test renders and frames),
   `./.cache/chrome-profile` and `./.cache/tmp` (headless browser), and the example's generated clip and output in
   `examples/first-edit/` (git-ignored, made again by `npm run example`): about 500 MB in total. `.cache/private-terms.txt`
   was kept. Outside this folder, as in earlier phases: `tsx` keeps its compile cache in the OS temp folder and npm its
   download cache in the home folder; the headless browser was started with `TMPDIR` pointing into `./.cache`.
