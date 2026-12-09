# perspective-parquet

Parquet file editor in Jupyterlab, built with [Perspective](https://github.com/finos/perspective)

[![Build Status](https://github.com/timkpaine/perspective-parquet/actions/workflows/build.yaml/badge.svg?branch=main&event=push)](https://github.com/timkpaine/perspective-parquet/actions/workflows/build.yaml)
[![codecov](https://codecov.io/gh/timkpaine/perspective-parquet/branch/main/graph/badge.svg)](https://codecov.io/gh/timkpaine/perspective-parquet)
[![License](https://img.shields.io/github/license/timkpaine/perspective-parquet)](https://github.com/timkpaine/perspective-parquet)
[![PyPI](https://img.shields.io/pypi/v/perspective-parquet.svg)](https://pypi.python.org/pypi/perspective-parquet)
[![Binder](https://mybinder.org/badge_logo.svg)](https://mybinder.org/v2/gh/timkpaine/perspective-parquet/main?urlpath=lab)

## Overview

![](https://raw.githubusercontent.com/timkpaine/perspective-parquet/main/docs/img/demo.gif)

> [!NOTE]
> This library was generated using [copier](https://copier.readthedocs.io/en/stable/) from the [Base Python Project Template repository](https://github.com/python-project-templates/base).

## Export the visible table as an image

Each Parquet document widget has an **Export PNG** button in its JupyterLab
toolbar (and a command-palette entry, `Perspective Parquet: Export visible
table as PNG`, id `perspective-parquet:export-visible-image`). The exported
image is the table exactly as painted at the moment the export is triggered:

- the header row (including sort indicators), the virtualized visible rows,
  actual column widths, row/region selection and the light/dark theme colors
  are captured into a frozen plain-data snapshot **synchronously** in the
  trigger task, so edits, filters, sorts or theme switches made while an
  export is running can never mix into the result;
- the snapshot is rasterized onto a canvas with the resolved theme palette,
  crisp 1 px grid rules, aligned text with ellipsis and selection fills, at
  the viewport's CSS size (HiDPI scale capped at 2);
- rendering is chunked and yields to the event loop, so large tables (100k+
  rows are still only ~30 virtualized DOM rows) stay responsive; the button
  becomes a cancel control with progress, and cancellation/failure releases
  the canvas bitmap, blob URLs and job-registry entries before the next
  export;
- a filtered-to-zero view exports the header-only image and reports
  `empty: true` instead of failing.

The implementation lives in `js/src/`:

- `export_snapshot.js` — shadow-DOM-aware extraction of the visible grid into
  an immutable snapshot (geometry from `getBoundingClientRect`, computed
  colors/fonts, selection/sort/null state, Pro Light/Pro Dark fallbacks);
- `export_render.js` — chunked, cancellable canvas renderer and PNG encoding;
- `export_image.js` — `ImageExportManager` job lifecycle, cancellation tokens,
  download helper and filename sanitization;
- `export_button.js` — framework-agnostic toolbar button state machine;
- `psp_widget.js` / `index.js` — per-widget manager ownership, theme
  forwarding to the `<perspective-viewer>` element and JupyterLab wiring.

### Verification

```bash
cd js
pnpm test     # Jest + jsdom: 32 tests covering snapshot, rendering,
              # concurrency isolation, cancellation, failure cleanup,
              # 20-export memory stability, empty view and the button UI
pnpm lint     # oxlint + oxfmt check
pnpm probe    # real Chrome/Edge + CDP end-to-end probe (100k rows, 20 rounds,
              # pixel-diff vs a live screenshot); see js/scripts/README.md
```

The probe writes `probe-report.json` and reference/export/diff PNGs to
`js/probe-artifacts/` (or `--out`). In the reference run all 22 checks pass:
~2.7 % of pixels differ by more than 24 vs the live screenshot (mostly glyph
edge antialiasing), 100k-row exports take single-digit-to-low-tens of
milliseconds (viewport-only rendering), and heap growth across 20 consecutive
exports is under ~1 MB with no retained jobs.
