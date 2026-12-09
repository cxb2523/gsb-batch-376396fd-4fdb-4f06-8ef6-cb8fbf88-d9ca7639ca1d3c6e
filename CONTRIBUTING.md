# Contributing to Studio

Thank you for helping. Bug reports, fixes, documentation, new graphics, caption styles and effects, and reports of
how Studio behaves on systems we have not tested (Linux, WSL, Windows, other MCP clients) are all welcome.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems go through
[SECURITY.md](SECURITY.md), not public issues.

## Set up

```bash
git clone https://github.com/sabbirhasan2304-sys/ai-video-editor.git studio   # or your fork
cd studio
npm start            # installs, builds and starts once; stop it with Ctrl+C
npm run dev          # while working: server with reload (tsx watch) + Vite dev server for the editor
```

`npm run dev` serves the editor at http://127.0.0.1:5173 (`WEB_PORT`) and proxies the API to the server on `PORT`.
Read [docs/architecture.md](docs/architecture.md) first; it explains where things live.

## Before you open a pull request

```bash
npm run typecheck    # TypeScript, also the scripts, tests and .mjs files
npm test             # unit tests and end-to-end tests (they need ffmpeg; about a minute)
npm run smoke        # renders 4 s with graphics and captions end to end and checks the file (what CI runs)
npm run example      # one real edit through the MCP server, exported and checked
```

All four must pass. CI (`.github/workflows/ci.yml`) runs the first three on Linux and macOS. Depending on what you changed, also run:

| You changed | Also run |
|---|---|
| an MCP tool (`mcp/index.ts`) | `npx tsx scripts/gen-mcp-docs.ts` (regenerates `docs/mcp-tools.md`; a test fails if you forget) |
| the editor (`web/`) | `npm run build`, then look at it in a browser. `CHROME=/path/to/chrome npx tsx scripts/preview-check.ts` drives the editor headlessly against a running server with a project open |
| graphics or captions (`shared/overlay/`) | `npx tsx scripts/overlay-gallery.ts` and look at the pictures it writes to `./.cache`; try Bengali text |
| the project format (`shared/types.ts`) | read [docs/project-format.md](docs/project-format.md#versioning): an incompatible change needs a new format version, an upgrade step and a test |
| dependencies | `npm run licenses` (updates the tables in THIRD-PARTY.md) and explain the new package's licence in the PR |
| anything about optional components | `node -e "import('./server/optional.mjs').then(m => console.log(m.featureTableMarkdown()))"` and keep the README table identical (a test compares them) |
| the example or the README pictures | `npm run example`, then `CHROME=/path/to/chrome npx tsx scripts/demo-media.ts` |

Recipes for adding a graphic, an effect or a preset are in [docs/rendering.md](docs/rendering.md).

## Rules that keep Studio free and safe to publish

- **Licences.** Studio is MIT. A new runtime dependency must be MIT, ISC, BSD, Apache-2.0, or (for fonts) OFL. Nothing
  copyleft or commercial may become required: such a component can only be optional, like Remotion, and must be
  labelled clearly. `tests/licenses.test.ts` checks the lock file.
- **Assets.** Do not add sounds, videos, images, fonts, LUTs or Lottie files unless you made them yourself or they are
  provably CC0 / public domain / permissively licensed, and record each one with its source and licence in the asset
  table of THIRD-PARTY.md (a test fails otherwise). Prefer generating media with ffmpeg in code.
- **Nothing private.** No personal names, e-mail addresses, absolute paths from your machine, keys or tokens in code,
  tests, docs or screenshots. `node scripts/privacy-scan.mjs` checks the files git would publish for paths, e-mail
  addresses and key shapes; you can give it your own list of words to look for with `PRIVATE_TERMS_FILE`.
- **Tell the truth in docs.** Do not describe a feature, platform or benchmark as working unless you ran it, and say
  what you ran in the PR.
- **Temporary files** go to `./.cache` (git-ignored), never to the repository or the system's temp folder.

## Style

- TypeScript and ES modules, 2-space indentation, single quotes and semicolons, as in the existing files. Match the
  file you are editing; do not reformat code you did not change.
- Keep comments in English, short, and about *why*.
- Small, focused pull requests are easier to review. Describe what you changed, why, and how you checked it.

## Reporting bugs

Use the bug report form. Include `npm run doctor` output, your operating system, the exact steps, and what happened
compared with what you expected. If a video is involved, try to reproduce it with the example project
(`npm run example`) or footage generated with ffmpeg, so nobody has to share private media.
