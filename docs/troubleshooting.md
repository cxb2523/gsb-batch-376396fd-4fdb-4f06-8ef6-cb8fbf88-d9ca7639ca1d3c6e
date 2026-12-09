# Troubleshooting

Start with **`npm run doctor`**. It checks Node.js, ffmpeg and ffprobe, the video encoder, the optional pieces
(Python, Whisper, Remotion) and prints a fix for each problem it finds. The server prints one clear line
instead of a stack trace for the common start-up problems below.

Only macOS has been tested so far (see the [README](../README.md#status)). Advice below that concerns Linux or Windows
comes from how the code handles those systems, not from runs on them.

## Installing and starting

**`Studio cannot start because a required program is missing`**
Install what the `[FAIL]` line names (the `fix:` line says how for your system), **open a new terminal** so the PATH
is updated, and run `npm start` again. If ffmpeg is installed somewhere unusual, point to it with `FFMPEG=/path/to/ffmpeg`
and `FFPROBE=/path/to/ffprobe` in `.env`.

**Node.js is too old.** Studio needs Node 22.12 or newer (`node --version`). With nvm: `nvm install 22 && nvm use 22`.

**`Port 4000 on 127.0.0.1 is already in use`**
Studio is probably already running in another terminal; open http://127.0.0.1:4000. Otherwise choose another port:
put `PORT=4100` in `.env`. The MCP server reads the same `.env`, so it follows. Avoid ports that browsers and Node's
`fetch` refuse to connect to (for example 4045, 4190, 6000, 6665–6669, 10080): the server would start, but the MCP
server and the scripts could not reach it.

**`npm install` fails while installing `@napi-rs/canvas`.** The graphics renderer uses prebuilt binaries for macOS,
Linux (glibc and musl) and Windows on x64 and arm64. If npm cannot download one (for example behind a proxy, or on an
unusual platform), the install stops. Check your npm proxy settings and run `npm install` again.

**The editor page is blank, or shows old code after `git pull`.** `npm start` rebuilds the editor when the sources are
newer than `dist/`. To force it: `node scripts/start.mjs --build`, or `npm run build`.

**Where is my data? How do I start over?** Everything lives in `./studio-data` (or `STUDIO_DATA`): projects in
`projects/`, exports in `output/`. Deleting the folder removes all projects; it is created again on the next start.

## Connecting an agent

**The agent says `The Studio server is not reachable at http://127.0.0.1:4000`.**
The MCP server only forwards requests: keep `npm start` running. If Studio runs on another port or host, set
`STUDIO_URL` (or `PORT`) in `.env` or in the `env` block of your MCP client's configuration.

**Claude Code does not show the `studio` tools.**
- Start `claude` **in the Studio folder**: the project `.mcp.json` only applies there. Elsewhere, register it once
  for your user: `claude mcp add --scope user studio -- node /absolute/path/to/studio/mcp/server.mjs`.
- Project MCP servers need your approval the first time. Run `/mcp` inside Claude Code to see the server's state.
- If you already have another MCP server called `studio`, Claude Code reports conflicting scopes and uses only one of
  them. Remove the one you do not want (`claude mcp remove studio -s user` or `-s project`), or register this one
  under another name.

**Another MCP client cannot start the server.**
- Use `node` as the command and the **absolute** path of `mcp/server.mjs` as the argument. That launcher loads tsx from
  Studio's own `node_modules`, so it works from any working directory; `npx tsx mcp/index.ts` only works when the
  client starts it inside the Studio folder.
- Run `npm install` (or `npm start` once) first, so that `node_modules` exists.
- Some clients start servers with a minimal PATH. If `node` is not found, give its full path (`which node`, or
  `where node` on Windows).
- On Windows, write the path with forward slashes or doubled backslashes in JSON (`"C:/path/to/studio/mcp/server.mjs"`).
- The MCP server writes nothing to stdout except protocol messages. If a wrapper script of yours prints anything there,
  the client will fail to connect.

**Large 4K files play choppily in the editor.** Studio builds a 720p editing proxy in the background when you import
big footage; the activity panel says when it is ready. Exports and agent frames always read the original.
`STUDIO_NO_PROXIES=1` turns proxies off.

## Editing and exporting

**`transcribe` says automatic captions are unavailable.** No Whisper engine is installed. Install Python 3 and one
engine (`pip install faster-whisper`, or `mlx-whisper` on Apple Silicon), restart Studio, and check with
`npm run doctor`. Or import captions from an SRT file: the editor's **Import SRT** button or the `import_srt` tool.
Real Whisper transcription was not run for this release.

**The export says something was "left out" or "simplified".** The ffmpeg renderer draws every graphic, caption style,
transition, effect and picture-in-picture move itself. Two things remain:

- **left out:** a Lottie animation, when neither the Lottie engine nor Remotion is installed. Install the Lottie engine
  with `npm run lottie:install` (BSD-licensed, free for everyone).
- **simplified:** a fade between two clips is drawn as a dip through black rather than a cross-fade, and a speed ramp
  plays in short constant-speed steps (the sound is muted where the speed is not about 1×).

Nothing else needs an optional component, so there is no look you have to install Remotion for.

**The export fails with an encoder error.** Studio uses `h264_videotoolbox` on macOS and `libx264` elsewhere. Some
ffmpeg builds, for example on some Linux distributions, are built without libx264. Check with
`ffmpeg -hide_banner -encoders | grep 264` and install a build that has `libx264`, or set `FAST_ENCODER` to an H.264
encoder your build has (only `h264_videotoolbox` and `libx264` have been tested). Before the first export Studio tries
the configured encoder on two small frames; if it cannot encode on this machine (for example VideoToolbox inside a
macOS virtual machine) and `libx264` works, it uses `libx264` and prints
`video encoder … does not work on this machine; using libx264 instead`.

**`npm run example` fails while generating the clip.** It uses ffmpeg's `gradients`, `mandelbrot` and `testsrc2`
sources. Very old ffmpeg versions may lack `gradients`; ffmpeg 6 or newer is a safe choice (the example was run with
ffmpeg 9.0 on macOS). If your ffmpeg has no `libx264`, the script falls back to ffmpeg's own MPEG-4 encoder for the
source clip.

**Bengali (or another script) shows boxes.** Use one of the bundled fonts (the list is in `shared/fonts.ts`, also in
the `edit` tool's description). Latin display fonts fall back to Hind Siliguri for Bengali letters. Other scripts
(for example Devanagari or Arabic) have no bundled font yet and depend on the fonts installed on the system.

**Emoji are missing in graphics.** No emoji font is bundled. On the server, an emoji is drawn only if the system has an
emoji font the canvas library finds; on a bare Linux machine it probably does not.

**The preview looks slightly different from the export.** The built-in preview does not show LUTs, does not blur what
is behind a glass panel (a stat card, a growth chart, the "glass" caption style), and simplifies a few caption
animations; the monitor says so. The export and the optional Remotion player do blur the glass panels. The export (and
`view_frame`) is the reference. The preview was checked in a Chromium-based browser; Safari does not support canvas
filters, so the soft blur of the "focus" caption style will be missing there.

**A project from a newer Studio does not appear.** The server log says
`… uses project format 2, but this Studio reads up to format 1`. Update Studio (`git pull`, then `npm start`). The
file is left untouched. See [project-format.md](project-format.md#versioning).

**The optional Remotion renderer hangs while "setting up the headless browser".** On the macOS machine this was tested
on, Remotion's downloaded headless browser hung. Point `REMOTION_BROWSER` at an installed Chromium-based browser
(Chrome, Chromium, Brave, Edge) and restart. Until then, frames fall back to the ffmpeg renderer.

## Network and safety

**Opening the editor from another device.** Set `STUDIO_HOST=0.0.0.0` and open `http://<this computer's address>:4000`.
There is **no login**: anyone on the network can then read your projects and make the server read and write files.
Only do this on a network you trust. See [SECURITY.md](../SECURITY.md).

**`requests from … are not allowed` (403).** The server only answers browser pages served from this computer, or the
editor opened by IP address (`http://192.168.1.20:4000`) or a `.local` name. Opening it under another domain name (for
example through a reverse proxy) is refused, on purpose: it protects you from web pages that try to reach Studio. Open
it by IP address instead. Programs that are not browsers (the MCP server, scripts, `curl`) are not affected.

**Files outside the repository.** Studio writes only to `STUDIO_DATA` (and to output paths you give it). Two tools
keep caches of their own: `tsx` keeps a compile cache in the operating system's temporary folder, and npm its package
cache in your home folder.

## Still stuck?

Open an issue with the output of `npm run doctor`, your operating system, the command you ran and what it printed
(remove any paths or names you do not want to publish).
