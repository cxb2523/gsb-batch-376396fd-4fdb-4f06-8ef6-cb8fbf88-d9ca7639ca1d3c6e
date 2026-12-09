/******************************************************************************
 *
 * Copyright (c) 2026, the perspective-parquet authors.
 *
 * This file is part of the perspective-parquet project, distributed under
 * the terms of the Apache License 2.0.  The full license can be found in the
 * LICENSE file.
 *
 */

/**
 * Synchronous, immutable snapshot of the *visible* Perspective datagrid.
 *
 * The extractor reads only the DOM that is currently painted by
 * `regular-table` (which virtualizes rows/columns, so only the visible
 * viewport cells exist as nodes) and flattens it into a plain serializable
 * descriptor.  All geometry is captured from `getBoundingClientRect()` so
 * that scroll position, sticky headers, transformed virtual rows and the
 * user's column widths are represented exactly as on screen.  No references
 * to live nodes are retained, which means later edits, filter/sort changes or
 * theme switches can never leak into a snapshot (and therefore into the
 * image rendered from it).
 *
 * @module export_snapshot
 */

export const EXPORT_SNAPSHOT_VERSION = 1;

let _snapshotSequence = 0;

/**
 * Fallback palette used when the live CSS custom properties cannot be read
 * (e.g. jsdom without the Perspective stylesheets loaded).  The values
 * mirror `@finos/perspective-viewer/dist/css/pro.css` and `pro-dark.css`.
 */
export const THEME_FALLBACKS = Object.freeze({
  "Pro Light": Object.freeze({
    name: "Pro Light",
    surface: "#ffffff",
    text: "#161616",
    grid: "#dadada",
    icon: "#161616",
    active: "#2670a9",
    selected: "#ea7319",
    selectedText: "#ffffff",
    subselected: "rgba(234, 115, 25, 0.20)",
    region: "#161616",
    regionText: "#ffffff",
    nullMarker: "-",
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  }),
  "Pro Dark": Object.freeze({
    name: "Pro Dark",
    surface: "#242526",
    text: "#ffffff",
    grid: "#4c505b",
    icon: "#ffffff",
    active: "#2770a9",
    selected: "#ea7319",
    selectedText: "#ffffff",
    subselected: "rgba(234, 115, 25, 0.20)",
    region: "#ffffff",
    regionText: "#242526",
    nullMarker: "-",
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  }),
});

const TRANSPARENT_COLORS = new Set(["", "transparent", "rgba(0, 0, 0, 0)", "rgb(0, 0, 0, 0)"]);

/**
 * CSS system-color keywords that jsdom (and some older engines) may leave
 * unresolved in `getComputedStyle`; a 2D canvas does not reliably parse them
 * as `fillStyle`, so callers fall back to the theme palette instead.  Real
 * browsers resolve `color` to an `rgb(...)` computed value.
 */
const SYSTEM_COLOR_KEYWORDS = new Set([
  "canvas",
  "canvastext",
  "window",
  "windowtext",
  "text",
  "buttonface",
  "buttontext",
  "graytext",
  "highlight",
  "highlighttext",
  "activecaption",
  "inactivecaption",
  "captiontext",
  "infotext",
  "menu",
  "menutext",
  "menubar",
  "scrollbar",
  "field",
  "fieldtext",
  "mark",
  "marktext",
  "link",
  "visited",
  "activeborder",
  "inactiveborder",
  "appworkspace",
  "background",
  "threedface",
  "threedshadow",
  "threedhighlight",
  "threeddarkshadow",
  "threedlightshadow",
]);

export class ExportSnapshotError extends Error {
  constructor(message, code = "SNAPSHOT_ERROR") {
    super(message);
    this.name = "ExportSnapshotError";
    this.code = code;
  }
}

function isTransparentColor(value) {
  return !value || TRANSPARENT_COLORS.has(String(value).trim().toLowerCase());
}

function isUsableCanvasColor(value) {
  if (!value) {
    return false;
  }
  const normalized = String(value).trim().toLowerCase();
  if (isTransparentColor(normalized) || SYSTEM_COLOR_KEYWORDS.has(normalized)) {
    return false;
  }
  return true;
}

function parsePx(value, fallback = 0) {
  if (typeof value !== "string") {
    return fallback;
  }
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Query `selector` across the light DOM and every open (nested) shadow root.
 * Perspective 3.x renders the `<perspective-viewer>` chrome inside a shadow
 * root and the datagrid/regular-table chain can sit behind further shadow
 * boundaries, so a plain `querySelector` is not enough.
 */
function deepQuerySelectorAll(root, selector, out = [], visited = new Set()) {
  if (!root || typeof root.querySelectorAll !== "function" || visited.has(root)) {
    return out;
  }
  visited.add(root);

  let nodes;
  try {
    nodes = root.querySelectorAll(selector);
  } catch {
    nodes = [];
  }
  for (const node of nodes) {
    out.push(node);
  }

  // Descend into shadow roots of every element in this tree (this covers
  // nested custom-element shadow boundaries that querySelectorAll cannot
  // pierce).
  let descendants = [];
  try {
    descendants = root.querySelectorAll("*");
  } catch {
    descendants = [];
  }
  for (const element of descendants) {
    if (element.shadowRoot) {
      deepQuerySelectorAll(element.shadowRoot, selector, out, visited);
    }
  }

  // When `root` is a host element itself, also enter its own shadow root
  // (querySelectorAll("*") only covers light descendants).
  if (root.nodeType === 1 && root.shadowRoot) {
    deepQuerySelectorAll(root.shadowRoot, selector, out, visited);
  }

  return out;
}

function closestElement(el, selector) {
  let node = el;
  while (node && node.nodeType === 1) {
    if (typeof node.matches === "function" && node.matches(selector)) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Resolve the concrete grid element for any supported input root.
 *
 * @param {Element} root a `perspective-viewer`, `perspective-viewer-datagrid`,
 *   `regular-table` or any container holding one.
 * @returns {{table: Element, plugin: Element|null, viewer: Element|null}}
 */
export function resolveGridRoot(root) {
  if (!root || root.nodeType !== 1) {
    throw new ExportSnapshotError("A grid element is required to export an image", "NO_ROOT");
  }

  let table = null;
  if (root.tagName && root.tagName.toLowerCase() === "regular-table") {
    table = root;
  } else {
    const tables = deepQuerySelectorAll(root, "regular-table");
    table = tables[0] || null;
  }

  if (!table) {
    throw new ExportSnapshotError("No rendered Perspective data grid (<regular-table>) was found; " + "wait for the table to finish rendering before exporting.", "NO_GRID");
  }

  const plugin = (typeof root.matches === "function" && root.matches("perspective-viewer-datagrid") && root) || closestElement(table, "perspective-viewer-datagrid") || null;
  const viewer = closestElement(table, "perspective-viewer") || (root.tagName && root.tagName.toLowerCase() === "perspective-viewer" ? root : null);

  return {table, plugin, viewer};
}

/**
 * Determine the active theme name and resolve the palette that the renderer
 * should paint with.  Live CSS custom properties win; the bundled Pro Light /
 * Pro Dark values are used as fallback (important in jsdom and for probes
 * that do not load the stylesheets).
 */
export function resolveTheme(root, options = {}) {
  const {viewer, table} = root;
  const themeHost = (viewer && viewer.getAttribute("theme") && viewer) || closestElement(table, "[theme]") || (typeof document !== "undefined" && document.body) || table;

  let requested = options.theme;
  if (!requested && themeHost && typeof themeHost.getAttribute === "function") {
    requested = themeHost.getAttribute("theme");
  }
  if (!requested && typeof document !== "undefined" && document.body) {
    requested = document.body.getAttribute("data-jp-theme-light") === "false" ? "Pro Dark" : "Pro Light";
  }
  if (!requested) {
    requested = "Pro Light";
  }

  const fallback = THEME_FALLBACKS[requested] || (String(requested).toLowerCase().includes("dark") ? THEME_FALLBACKS["Pro Dark"] : THEME_FALLBACKS["Pro Light"]);

  let computed = null;
  try {
    computed = typeof window !== "undefined" && window.getComputedStyle ? window.getComputedStyle(viewer || table) : null;
  } catch {
    computed = null;
  }

  const varColor = (name) => {
    if (!computed) {
      return null;
    }
    const value = computed.getPropertyValue(name);
    return value && value.trim() ? value.trim() : null;
  };

  const surface = varColor("--plugin--background") || fallback.surface;
  const grid = varColor("--inactive--border-color") || fallback.grid;
  const icon = varColor("--icon--color") || fallback.icon;
  const active = varColor("--active--color") || fallback.active;
  const resolvedText = varColor("--color");
  const text = resolvedText && !isTransparentColor(resolvedText) ? resolvedText : fallback.text;
  const fontFamily = (computed && computed.fontFamily) || fallback.fontFamily;

  return {
    name: requested,
    surface,
    grid,
    text,
    icon: isTransparentColor(icon) ? fallback.icon : icon,
    active,
    selected: fallback.selected,
    selectedText: fallback.selectedText,
    subselected: fallback.subselected,
    region: isTransparentColor(icon) ? fallback.region : icon,
    regionText: isTransparentColor(surface) ? fallback.regionText : surface,
    nullMarker: fallback.nullMarker,
    fontFamily,
  };
}

const SORT_CLASS_RE = /psp-header-sort-(?:abs-)?(?:col-)?(asc|desc)\b/;

function readSortDirection(classList) {
  for (const cls of classList) {
    const match = SORT_CLASS_RE.exec(cls);
    if (match) {
      return match[1];
    }
  }
  return null;
}

function readCellText(cell) {
  const editor = cell.querySelector ? cell.querySelector("input, textarea, [contenteditable='true']") : null;
  let raw;
  if (editor) {
    raw = editor.value !== undefined ? editor.value : editor.textContent;
  } else {
    raw = cell.textContent || "";
  }
  let text = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();

  // Tree row headers expose their expand/collapse affordance through a CSS
  // ::before pseudo-element with a "+" / "-" content; mirror the default.
  const classes = cell.classList;
  if (!text && classes) {
    if (classes.contains("psp-tree-label-expand")) {
      text = "+";
    } else if (classes.contains("psp-tree-label-collapse")) {
      text = "−";
    }
  }
  return text;
}

function collectCell(cell, targetRect, viewWidth, viewHeight, theme) {
  const rect = cell.getBoundingClientRect ? cell.getBoundingClientRect() : {left: 0, top: 0, width: 0, height: 0};
  const x = rect.left - targetRect.left;
  const y = rect.top - targetRect.top;
  const width = rect.width;
  const height = rect.height;

  // Intersect with the visible viewport (the regular-table clip box).
  const clipX = Math.max(0, x);
  const clipY = Math.max(0, y);
  const clipRight = Math.min(viewWidth, x + width);
  const clipBottom = Math.min(viewHeight, y + height);
  const clipWidth = clipRight - clipX;
  const clipHeight = clipBottom - clipY;
  if (width <= 0 || height <= 0 || clipWidth <= 0 || clipHeight <= 0) {
    return null;
  }

  const classList = Array.from(cell.classList || []);
  let style = {};
  try {
    style = window.getComputedStyle ? window.getComputedStyle(cell) : {};
  } catch {
    style = {};
  }

  const rawBg = style.backgroundColor || "";
  const rawColor = style.color || "";
  const selected = classList.includes("psp-row-selected");
  const subselected = classList.includes("psp-row-subselected");
  const region = classList.includes("psp-select-region");
  const isNull = classList.includes("psp-null");
  const sort = readSortDirection(classList);

  let background = isUsableCanvasColor(rawBg) ? rawBg : null;
  if (!background) {
    if (region) {
      background = theme.region;
    } else if (selected) {
      background = theme.selected;
    } else if (subselected) {
      background = theme.subselected;
    }
  }

  let color = isUsableCanvasColor(rawColor) ? rawColor : null;
  if (!color) {
    if (region) {
      color = theme.regionText;
    } else if (selected) {
      color = theme.selectedText;
    } else {
      color = theme.text;
    }
  }

  let align = (style.textAlign || "").trim().toLowerCase();
  if (align === "start") {
    align = "left";
  } else if (align === "end") {
    align = "right";
  }
  if (!["left", "right", "center"].includes(align)) {
    if (classList.some((c) => c === "psp-align-right" || c.endsWith("-integer") || c.endsWith("-float"))) {
      align = "right";
    } else if (cell.tagName === "TH" && cell.parentElement?.closest("thead")) {
      align = "center";
    } else {
      align = "left";
    }
  }

  const cellPaddingX = parsePx(style.paddingLeft, 5);
  const cellPaddingY = parsePx(style.paddingTop, 0);

  // Real CSS borders (Perspective paints some separators via cell borders
  // and the rest via pseudo-elements / box-shadows, which the renderer draws
  // from the band geometry + theme grid color).
  const borderRightWidth = parsePx(style.borderRightWidth, 0);
  const borderBottomWidth = parsePx(style.borderBottomWidth, 0);
  const borderRightColor = isUsableCanvasColor(style.borderRightColor) ? style.borderRightColor : null;
  const borderBottomColor = isUsableCanvasColor(style.borderBottomColor) ? style.borderBottomColor : null;

  let text = readCellText(cell);
  if (isNull && !text) {
    text = theme.nullMarker || "-";
  }

  // The visible label often lives in an inner span (`rt-group-name` /
  // `rt-cell-clip`) with its own box, padding and alignment.  Use that box
  // for text layout when present so labels are not shifted relative to the
  // screen rendering.
  let textBox = null;
  const textEl = cell.querySelector ? cell.querySelector("span.rt-group-name, span.rt-cell-clip, span") : null;
  if (textEl) {
    const textRect = textEl.getBoundingClientRect ? textEl.getBoundingClientRect() : null;
    if (textRect && textRect.width > 0 && textRect.height > 0) {
      let textStyle = {};
      try {
        textStyle = window.getComputedStyle ? window.getComputedStyle(textEl) : {};
      } catch {
        textStyle = {};
      }
      let textAlign = (textStyle.textAlign || "").trim().toLowerCase();
      if (textAlign === "start") {
        textAlign = "left";
      } else if (textAlign === "end") {
        textAlign = "right";
      }
      textBox = {
        x: round2(textRect.left - targetRect.left),
        y: round2(textRect.top - targetRect.top),
        w: round2(textRect.width),
        h: round2(textRect.height),
        align: ["left", "right", "center"].includes(textAlign) ? textAlign : align,
        paddingX: parsePx(textStyle.paddingLeft, cellPaddingX),
      };
    }
  }

  return {
    x: round2(x),
    y: round2(y),
    w: round2(width),
    h: round2(height),
    clip: {x: round2(clipX), y: round2(clipY), w: round2(clipWidth), h: round2(clipHeight)},
    textBox,
    text,
    align,
    color,
    background,
    fontFamily: style.fontFamily || theme.fontFamily,
    fontSize: parsePx(style.fontSize, 12),
    fontWeight: style.fontWeight || "400",
    fontStyle: style.fontStyle || "normal",
    paddingX: cellPaddingX,
    paddingY: cellPaddingY,
    lineHeight: style.lineHeight || "normal",
    borderRight: {width: borderRightWidth, color: borderRightColor},
    borderBottom: {width: borderBottomWidth, color: borderBottomColor},
    classes: classList,
    selected,
    subselected,
    region,
    null: isNull,
    sort,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function collectBand(row, kind, targetRect, viewWidth, viewHeight, theme) {
  const cells = [];
  for (const child of Array.from(row.children || [])) {
    const tag = child.tagName ? child.tagName.toLowerCase() : "";
    if (tag !== "th" && tag !== "td") {
      continue;
    }
    const cell = collectCell(child, targetRect, viewWidth, viewHeight, theme);
    if (cell) {
      cells.push(cell);
    }
  }
  if (cells.length === 0) {
    return null;
  }
  const rect = row.getBoundingClientRect ? row.getBoundingClientRect() : null;
  return {
    kind,
    y: round2(rect ? rect.top - targetRect.top : Math.min(...cells.map((c) => c.y))),
    h: round2(rect ? rect.height : Math.max(...cells.map((c) => c.h))),
    cells,
  };
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

/**
 * Capture an immutable snapshot of the visible grid.
 *
 * This function is synchronous and must be called in the same user-action
 * task as the export trigger so that the descriptor represents exactly the
 * pixels on screen at trigger time.
 *
 * @param {Element} root see {@link resolveGridRoot}
 * @param {Object} [options]
 * @param {string} [options.theme] force a theme name instead of reading the DOM
 * @param {() => number} [options.now] clock injection (tests)
 * @returns {Object} frozen {@link ExportSnapshot}
 */
export function captureGridSnapshot(root, options = {}) {
  const resolved = resolveGridRoot(root);
  const {table} = resolved;
  const theme = resolveTheme(resolved, options);

  const targetRect = table.getBoundingClientRect ? table.getBoundingClientRect() : {left: 0, top: 0, width: 0, height: 0};
  const viewWidth = table.clientWidth > 0 ? table.clientWidth : targetRect.width;
  const viewHeight = table.clientHeight > 0 ? table.clientHeight : targetRect.height;

  if (!(viewWidth > 0) || !(viewHeight > 0)) {
    throw new ExportSnapshotError("The grid has zero visible size; the document widget may be hidden or not laid out yet.", "ZERO_GEOMETRY");
  }

  const bands = [];
  // NOTE: in Perspective's datagrid the visible leaf header row itself carries
  // the `rt-autosize` class (regular-table toggles it on the row used to
  // measure column widths), so it must NOT be filtered out.  Hidden measurement
  // rows are dropped later by the zero-geometry cell filter.
  const headerRows = deepQuerySelectorAll(table, "thead tr");
  for (const row of headerRows) {
    const band = collectBand(row, "header", targetRect, viewWidth, viewHeight, theme);
    if (band) {
      bands.push(band);
    }
  }

  const bodyRows = deepQuerySelectorAll(table, "tbody tr");
  let visibleBodyRows = 0;
  for (const row of bodyRows) {
    const band = collectBand(row, "body", targetRect, viewWidth, viewHeight, theme);
    if (band) {
      bands.push(band);
      visibleBodyRows += 1;
    }
  }

  const headerBands = bands.filter((b) => b.kind === "header");
  const bodyBands = bands.filter((b) => b.kind === "body");
  const headerBottom = headerBands.length ? Math.max(...headerBands.map((b) => b.y + b.h)) : 0;
  const bodyBottom = bodyBands.length ? Math.max(...bodyBands.map((b) => b.y + b.h)) : headerBottom;

  const columnBoundaries = new Set();
  const leafHeader = headerBands[headerBands.length - 1];
  if (leafHeader) {
    for (const cell of leafHeader.cells) {
      columnBoundaries.add(round2(cell.x));
      columnBoundaries.add(round2(cell.x + cell.w));
    }
  }

  _snapshotSequence += 1;
  const snapshot = {
    version: EXPORT_SNAPSHOT_VERSION,
    id: `psp-export-${_snapshotSequence}-${(options.now || Date.now)()}`,
    capturedAt: (options.now || Date.now)(),
    target: {
      x: 0,
      y: 0,
      width: round2(viewWidth),
      height: round2(viewHeight),
      originLeft: round2(targetRect.left),
      originTop: round2(targetRect.top),
    },
    theme,
    bands,
    grid: {
      color: theme.grid,
      headerBottom: round2(headerBottom),
      bodyTop: bodyBands.length ? round2(Math.min(...bodyBands.map((b) => b.y))) : null,
      bodyBottom: round2(bodyBottom),
      headerTop: headerBands.length ? round2(Math.min(...headerBands.map((b) => b.y))) : 0,
      columnBoundaries: Array.from(columnBoundaries).sort((a, b) => a - b),
    },
    stats: {
      headerBands: headerBands.length,
      visibleBodyRows,
      visibleCells: bands.reduce((n, b) => n + b.cells.length, 0),
      hasData: visibleBodyRows > 0,
    },
    scroll: {
      left: typeof table.scrollLeft === "number" ? table.scrollLeft : 0,
      top: typeof table.scrollTop === "number" ? table.scrollTop : 0,
    },
  };

  return deepFreeze(snapshot);
}
