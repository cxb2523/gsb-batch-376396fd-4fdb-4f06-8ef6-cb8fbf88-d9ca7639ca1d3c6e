# Export probe (visible-table → PNG)

`export-probe.mjs` is a reproducible, end-to-end verification harness for the
"export the currently visible table as an image" feature added to
`js/src/`.  It does **not** use Jest mocks: it serves this `js/` directory,
launches the installed Google Chrome (or Microsoft Edge) headless, loads
`probe-harness.html` over the Chrome DevTools Protocol, and drives the real
Perspective 3.8 datagrid (WASM server/client + `regular-table`, shadow DOM,
Pro Light/Pro Dark themes, sorting, filtering, scrolling and row selection).

## Run

```bash
cd js
pnpm install          # once
pnpm probe            # = node scripts/export-probe.mjs
```

Options:

```bash
node scripts/export-probe.mjs --rows 100000 --rounds 20 \
  --out ../../temp/probe-final --chrome "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

- `--rows`  rows loaded into the Perspective table for the performance/memory
  scenario (default `100000`).  The grid virtualizes, so only ~30 rows exist
  as DOM nodes regardless of table size.
- `--rounds` consecutive exports for the memory/timing stability scenario
  (default `20`).
- `--out`   directory for `probe-report.json` and the reference/export/diff
  PNG artifacts (default `js/probe-artifacts/`, which is git-ignored).
- `--chrome` explicit browser path; otherwise Chrome then Edge are found at
  their standard install locations (or `$CHROME_PATH`).

Exit code is `0` only when every functional check passes.  Pixel-diff gates
compare the rendered export canvas against a `Page.captureScreenshot` clip of
the live `regular-table` viewport (same 1360×725 CSS box in the default
window): mean absolute channel difference ≤ 14/255 and ≤ 6 % of pixels
differing by more than 24.

## What it verifies (maps to the task acceptance criteria)

| Check | Criterion |
| --- | --- |
| A1 fidelity | Export pixels match the live screen for header, visible rows, column widths, sort glyph, selection and theme colors; export size equals the viewport clip |
| A2 snapshot isolation | A snapshot is captured synchronously at trigger time; mutating the live cell text / switching theme after start cannot enter the frozen render; frozen render still matches the trigger screenshot |
| A2 theme follow | Light export corner is `#ffffff`; dark export corner is `#242526`; dark pixel diff stays low |
| A6 empty view | Filtering to zero rows yields `bodyRowsFiltered=0`, `snapshotEmpty=true`, header still exported; clearing the filter restores exports |
| A3 memory | N consecutive exports leave `ImageExportManager._jobs` empty, release every manager-owned canvas bitmap, and heap growth (with `gc()` between rounds) is bounded |
| A4 performance | 100k-row table: p95/max export time budgets and no frame gap > 400 ms while exporting (UI stays responsive via chunked yielding) |
| A5 cancel | A job suspended at a chunk yield cancels with `ExportCancelledError`, registry cleans up, a later export succeeds |
| A5 failure | A canvas without a 2D context produces a typed `NO_2D_CONTEXT` error, the registry cleans up, and a healthy factory retry succeeds |
| A7 repeatability | A second batch of exports is stable with no retained jobs |

Artifacts written to `--out`:

- `probe-report.json` — full machine-readable results, timings, heap samples,
  DOM/shadow structure diagnostics and per-check pass/fail.
- `*-reference.png` — CDP screenshot of the live grid clip.
- `*-export.png` — PNG produced by `src/export_render.js` from the frozen
  snapshot.
- `*-diff.png` — red overlay of pixels that differ by > 24.

The Jest suite (`pnpm test`) covers the same modules deterministically in
jsdom with a mocked 2D context and is the fast gate; this probe is the
real-browser evidence and the command referenced by the task's terminal
probe contract.
