# Release checklist

What has to be true before a version of Studio is tagged, and what was actually run for the one that is out.
Anything not run is written down as not run. A release never claims more than was proved.

## Before every release

### 1. The code answers for itself

```bash
npm run typecheck     # core, and remotion/ when the optional renderer is installed
npm test              # unit, renderer, docs and the end-to-end example render
npm run smoke         # starts a server, drives every MCP tool against it
npm run example       # the whole pipeline on a clip ffmpeg generates
```

`npm test` must pass with no skipped file. `npm run example` must produce a playable file and the frame checks in
`examples/first-edit/output/` must look right — open them, do not trust the exit code alone.

### 2. The documentation is true

```bash
npx tsx scripts/gen-mcp-docs.ts     # regenerate docs/mcp-tools.md from the live server
npm test -- --test-name-pattern=docs
```

The docs test checks that every relative link and heading anchor resolves, that every `npm run` command named in the
docs exists, that the tool and operation counts in the README match the code, and that no repository URL other than
this project's own appears. Read the Status section of the README again and correct anything that is no longer true.

### 3. Nothing private ships

```bash
node scripts/privacy-scan.mjs       # must print "Nothing found."
node scripts/licenses.mjs --check   # every dependency, font and asset accounted for
git status --porcelain              # no stray local file
```

The scan reads the list of private terms from `.cache/private-terms.txt` (git-ignored) when it exists. Keep that list
up to date; it is the only thing standing between a private name or path and a public repository.

### 4. Licences

- `LICENSE` holds the right year and holder.
- `THIRD-PARTY.md` lists every dependency, font, sound and LUT with its licence, and matches the lock file.
- Any code adapted from another project carries its notice in the file header **and** in `THIRD-PARTY.md`.
- Remotion's terms are quoted with the date they were checked, because they change.

### 5. A clean machine

Copy the publishable files into an empty folder and run `npm start`, `npm run example`, `npm test` there. A release
that only works in the development folder is not a release. Note the Node.js version used.

## What was run for 0.2

| Checked | Result |
|---|---|
| macOS (Apple Silicon), Node.js 22 and 24 | pass |
| `npm test` | pass, including the end-to-end example render |
| `npm run smoke` (every MCP tool) | pass, except `transcribe` (no Whisper engine installed) |
| `npm run example` on a fresh copy | pass, 23 s, export at −13.8 LUFS |
| Built-in graphics renderer, all 19 caption styles | pass, drawn without a browser |
| Bengali shaping (HarfBuzz) | pass, conjuncts correct |
| Review notes: frame, drawing laid over it, close-up, send, resolve | pass |
| Project written by a second process picked up without a restart | pass |
| `node scripts/privacy-scan.mjs` | nothing found |
| `node scripts/licenses.mjs --check` | pass |

### Not run for 0.2 — say so, do not imply otherwise

- **Linux, WSL and native Windows.** Code paths and instructions exist; no machine was available.
- **A full Claude Code session** against this repository's `.mcp.json`. The MCP server itself is exercised by the
  tests, the smoke test and the example through the official MCP client.
- **Other MCP clients** (Claude Desktop, Cursor, VS Code and the rest).
- **Automatic captions** (Whisper). SRT import was run instead.
- **Remotion** rendering, since Remotion is optional and was not installed. Nothing in an export needs it.
- **Lottie animations**, which the optional Lottie engine draws: `tests/lottie.test.ts` skips its drawing tests when
  that engine is not installed, so check `npm run lottie:status` before reading them as a pass.
- The README's "five minutes" was never timed on a machine with an empty npm cache.

## Tagging

1. Bump `version` in `package.json`.
2. Write the release notes from this file: what changed, what was run, what is still not run.
3. Tag `v<version>` and push the tag.
4. Only then update the README's Status section, if the tag changed it.
