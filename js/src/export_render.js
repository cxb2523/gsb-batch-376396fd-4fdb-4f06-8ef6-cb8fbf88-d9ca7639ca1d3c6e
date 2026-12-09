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
 * Rasterizes a frozen {@link ExportSnapshot} onto a 2D canvas.
 *
 * The renderer is deliberately data-only: it never touches the live DOM, so
 * the pixels it produces can never be influenced by edits or theme switches
 * that happen after the snapshot was captured.  Drawing is split into small
 * chunks and yields to the event loop between chunks, which keeps the UI
 * responsive even when the visible band count is large (the snapshot only
 * contains virtualized visible rows in practice).  Every chunk boundary
 * checks the cancellation token, so an export that is cancelled (or whose
 * widget is disposed) stops promptly and leaves no background work.
 *
 * @module export_render
 */

import {EXPORT_SNAPSHOT_VERSION} from "./export_snapshot.js";

export class ExportRenderError extends Error {
  constructor(message, code = "RENDER_ERROR") {
    super(message);
    this.name = "ExportRenderError";
    this.code = code;
  }
}

export class ExportCancelledError extends Error {
  constructor(message = "Image export was cancelled") {
    super(message);
    this.name = "ExportCancelledError";
    this.code = "EXPORT_CANCELLED";
  }
}

/**
 * Minimal cancellation token.  Also accepts an `AbortSignal`-like object via
 * the `signal` option of {@link renderSnapshotToCanvas}.
 */
export class CancellationToken {
  constructor() {
    this.aborted = false;
    this.reason = null;
    this._listeners = new Set();
  }

  abort(reason) {
    if (this.aborted) {
      return;
    }
    this.aborted = true;
    this.reason = reason || new ExportCancelledError();
    for (const listener of Array.from(this._listeners)) {
      try {
        listener(this.reason);
      } catch {
        // listener errors must not break cancellation
      }
    }
    this._listeners.clear();
  }

  onAbort(listener) {
    if (this.aborted) {
      listener(this.reason);
      return () => {};
    }
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  throwIfAborted() {
    if (this.aborted) {
      throw this.reason instanceof Error ? this.reason : new ExportCancelledError();
    }
  }
}

export function defaultPixelRatio() {
  if (typeof window !== "undefined" && window.devicePixelRatio > 1) {
    // Cap at 2: beyond that the PNG size and encode cost grow without much
    // visible benefit on most displays.
    return Math.min(window.devicePixelRatio || 1, 2);
  }
  return 1;
}

/**
 * Yield to the event loop so the page (and its input handling) stays
 * responsive during chunked rendering.  `MessageChannel` gives a macrotask
 * with less jitter than setTimeout; environments without it fall back.
 */
export function defaultSchedule() {
  return new Promise((resolve) => {
    if (typeof MessageChannel !== "undefined") {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(undefined);
    } else if (typeof setTimeout === "function") {
      setTimeout(resolve, 0);
    } else {
      Promise.resolve().then(resolve);
    }
  });
}

function normalizeToken(tokenOrSignal) {
  if (!tokenOrSignal) {
    return null;
  }
  if (tokenOrSignal instanceof CancellationToken) {
    return tokenOrSignal;
  }
  // AbortSignal-like (real AbortSignal in browsers / jsdom).
  const token = new CancellationToken();
  if (tokenOrSignal.aborted) {
    token.abort(tokenOrSignal.reason);
  } else if (typeof tokenOrSignal.addEventListener === "function") {
    tokenOrSignal.addEventListener("abort", () => token.abort(tokenOrSignal.reason || new ExportCancelledError()), {once: true});
  }
  return token;
}

function hexToRgba(color, alpha) {
  if (typeof color !== "string") {
    return color;
  }
  const trimmed = color.trim();
  if (trimmed[0] === "#") {
    let hex = trimmed.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      hex = hex
        .split("")
        .map((c) => c + c)
        .join("");
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      let a = alpha;
      if (hex.length === 8 && alpha === undefined) {
        a = Number.parseInt(hex.slice(6, 8), 16) / 255;
      }
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${a === undefined ? 1 : a})`;
      }
    }
  }
  return color;
}

function ellipsizeText(ctx, text, maxWidth, tolerance = 0) {
  if (!text) {
    return "";
  }
  if (ctx.measureText(text).width <= maxWidth + tolerance) {
    return text;
  }
  const ellipsis = "…";
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const candidate = text.slice(0, mid) + ellipsis;
    if (ctx.measureText(candidate).width <= maxWidth) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return `${text.slice(0, low)}${ellipsis}`;
}

function fontString(cell) {
  const style = cell.fontStyle || "normal";
  const weight = cell.fontWeight || "400";
  const size = cell.fontSize || 12;
  return `${style} ${weight} ${size}px ${cell.fontFamily || "sans-serif"}`;
}

function drawCellBackground(ctx, cell) {
  if (!cell.background) {
    return;
  }
  ctx.fillStyle = cell.background;
  ctx.fillRect(cell.x, cell.y, cell.w, cell.h);
}

function drawSortGlyph(ctx, cell, color) {
  if (!cell.sort) {
    return;
  }
  const size = 5;
  const cx = cell.x + cell.w - 11;
  const cy = cell.y + cell.h / 2;
  ctx.fillStyle = color;
  ctx.beginPath();
  if (cell.sort === "asc") {
    // Upward triangle (ascending order).
    ctx.moveTo(cx, cy - size / 2);
    ctx.lineTo(cx - size / 2, cy + size / 2);
    ctx.lineTo(cx + size / 2, cy + size / 2);
  } else {
    // Downward triangle (descending order).
    ctx.moveTo(cx, cy + size / 2);
    ctx.lineTo(cx - size / 2, cy - size / 2);
    ctx.lineTo(cx + size / 2, cy - size / 2);
  }
  ctx.closePath();
  ctx.fill();
}

function drawCellText(ctx, cell) {
  if (!cell.text && !cell.sort) {
    return;
  }

  ctx.font = fontString(cell);
  ctx.fillStyle = cell.color;
  ctx.textBaseline = "middle";
  ctx.textLineJoin = "round";

  // Layout from the cell's own content box (the captured computed padding is
  // included).  The inner label span may tightly wrap short header text; using
  // its box as the width constraint would over-ellipsize labels, so the cell
  // box is authoritative for text placement.
  const paddingX = cell.paddingX || 5;
  const reserveSort = cell.sort ? 16 : 0;
  const textLeft = cell.x + paddingX;
  const textRight = cell.x + cell.w - paddingX - reserveSort;
  const maxWidth = Math.max(1, textRight - textLeft);
  // A few pixels of tolerance absorbs canvas-vs-DOM font metric differences
  // for auto-sized header labels (the real header row is not clipped).
  const text = ellipsizeText(ctx, cell.text || "", maxWidth, 6);
  const centerY = cell.y + cell.h / 2 + 0.5;

  // The render pass is already clipped to the target viewport; ellipsization
  // handles overflow between cells, so no per-cell clip is applied (clipping
  // would cut near-fit header glyphs that the live grid lets overflow into
  // cell padding).

  if (cell.align === "right") {
    ctx.textAlign = "right";
    ctx.fillText(text, textRight, centerY);
  } else if (cell.align === "center") {
    ctx.textAlign = "center";
    const centerX = (textLeft + textRight) / 2;
    ctx.fillText(text, centerX, centerY);
  } else {
    ctx.textAlign = "left";
    ctx.fillText(text, textLeft, centerY);
  }

  drawSortGlyph(ctx, cell, cell.color);
}

function drawGridLines(ctx, snapshot) {
  const grid = snapshot.grid || {};
  const color = grid.color || snapshot.theme.grid;
  const width = snapshot.target.width;
  const bands = Array.isArray(snapshot.bands) ? snapshot.bands : [];

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;

  const hairline = (x1, y1, x2, y2, lineColor, lineWidth = 1) => {
    ctx.beginPath();
    if (lineColor) {
      ctx.strokeStyle = lineColor;
    }
    ctx.lineWidth = lineWidth;
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
  };

  // Offset by 0.5 for crisp 1px hairlines at scale 1; the transform scales
  // them for HiDPI output.
  const ySharp = (y) => Math.round(y) + 0.5;
  const xSharp = (x) => Math.round(x) + 0.5;

  // Header bottom rule (the datagrid gives the last header row a 1px bottom
  // border in --inactive--border-color).
  if (Number.isFinite(grid.headerBottom) && grid.headerBottom > 0) {
    hairline(0, ySharp(grid.headerBottom), width, ySharp(grid.headerBottom));
  }

  // Horizontal separators BETWEEN body rows.  The topmost rendered body row
  // has a transparent top border (the header bottom rule already marks that
  // boundary), matching `tbody tr:first-child` in the datagrid stylesheet.
  const bodyBands = bands.filter((band) => band.kind === "body").sort((a, b) => a.y - b.y);
  for (let i = 1; i < bodyBands.length; i += 1) {
    hairline(0, ySharp(bodyBands[i].y), width, ySharp(bodyBands[i].y));
  }

  // Vertical rules only where the captured DOM actually has a CSS right
  // border on a header cell (other Perspective separators are box-shadows /
  // pseudo-elements and are represented by the horizontal rules above).
  const headerBands = bands.filter((band) => band.kind === "header");
  for (const band of headerBands) {
    for (const cell of band.cells) {
      const border = cell.borderRight;
      if (border && border.width > 0 && border.color) {
        const x = xSharp(cell.x + cell.w);
        hairline(x, ySharp(band.y), x, ySharp(band.y + band.h), border.color, Math.max(1, border.width));
      }
    }
  }

  ctx.restore();
}

/**
 * Render a snapshot to a canvas.
 *
 * @param {Object} snapshot frozen snapshot from {@link captureGridSnapshot}
 * @param {HTMLCanvasElement} canvas target canvas (its width/height are set)
 * @param {Object} [options]
 * @param {number} [options.pixelRatio=1] output scale (defaults to device DPR, capped at 2)
 * @param {boolean} [options.transparent=false] keep alpha instead of painting the surface
 * @param {CancellationToken|AbortSignal} [options.token] cancellation
 * @param {() => Promise<void>} [options.schedule] yield scheduler (tests inject)
 * @param {number} [options.chunkBands=12] bands painted per chunk
 * @param {(progress: Object) => void} [options.onProgress]
 * @returns {Promise<{width:number, height:number, cssWidth:number, cssHeight:number, pixelRatio:number}>}
 */
export async function renderSnapshotToCanvas(snapshot, canvas, options = {}) {
  if (!snapshot || snapshot.version !== EXPORT_SNAPSHOT_VERSION) {
    throw new ExportRenderError("Unsupported or missing export snapshot", "BAD_SNAPSHOT");
  }
  if (!canvas || typeof canvas.getContext !== "function") {
    throw new ExportRenderError("A canvas element is required for rendering", "NO_CANVAS");
  }

  const token = normalizeToken(options.token);
  token?.throwIfAborted();

  const pixelRatio = options.pixelRatio ?? defaultPixelRatio();
  const cssWidth = snapshot.target.width;
  const cssHeight = snapshot.target.height;
  if (!(cssWidth > 0) || !(cssHeight > 0)) {
    throw new ExportRenderError("Snapshot has empty target geometry", "BAD_GEOMETRY");
  }

  // Size the bitmap first: setting canvas.width resets the 2D state.
  canvas.width = Math.max(1, Math.round(cssWidth * pixelRatio));
  canvas.height = Math.max(1, Math.round(cssHeight * pixelRatio));

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new ExportRenderError("Canvas 2D context is not available", "NO_2D_CONTEXT");
  }

  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  ctx.imageSmoothingEnabled = true;

  const schedule = options.schedule || defaultSchedule;
  const chunkBands = Math.max(1, options.chunkBands || 12);
  const bands = snapshot.bands || [];
  const totalBands = bands.length || 1;
  const report = (phase, extra = {}) => {
    if (typeof options.onProgress === "function") {
      options.onProgress({
        phase,
        bandsDone: 0,
        bandsTotal: bands.length,
        ratio: 0,
        ...extra,
      });
    }
  };
  const bandRatio = (done, weight, offset) => offset + (done / totalBands) * weight;

  // Base surface: opaque by default so transparent regions never composite to
  // black in the PNG.  `transparent: true` opts into an alpha background.
  if (options.transparent) {
    ctx.clearRect(0, 0, cssWidth, cssHeight);
  } else {
    ctx.fillStyle = snapshot.theme.surface;
    ctx.fillRect(0, 0, cssWidth, cssHeight);
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, cssWidth, cssHeight);
  ctx.clip();

  // Pass 1: cell backgrounds (selection / region / zebra-like fills).
  for (let i = 0; i < bands.length; i += 1) {
    token?.throwIfAborted();
    for (const cell of bands[i].cells) {
      drawCellBackground(ctx, cell);
    }
    if (i % chunkBands === chunkBands - 1) {
      await schedule();
      token?.throwIfAborted();
      report("paint-background", {bandsDone: i + 1, ratio: bandRatio(i + 1, 0.45, 0)});
    }
  }

  // Pass 2: grid lines.
  token?.throwIfAborted();
  drawGridLines(ctx, snapshot);
  report("paint-grid", {ratio: 0.5});

  // Pass 3: text and sort glyphs.
  for (let i = 0; i < bands.length; i += 1) {
    token?.throwIfAborted();
    for (const cell of bands[i].cells) {
      drawCellText(ctx, cell);
    }
    if (i % chunkBands === chunkBands - 1) {
      await schedule();
      token?.throwIfAborted();
      report("paint-text", {bandsDone: i + 1, ratio: bandRatio(i + 1, 0.5, 0.5)});
    }
  }

  ctx.restore();
  token?.throwIfAborted();
  report("done", {bandsDone: bands.length, ratio: 1});

  return {
    width: canvas.width,
    height: canvas.height,
    cssWidth,
    cssHeight,
    pixelRatio,
  };
}

/**
 * Encode a canvas to a PNG Blob.  Uses `canvas.toBlob` when available and
 * falls back to a data-URL round trip (older environments / test doubles).
 */
export function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    try {
      if (typeof canvas.toBlob === "function") {
        canvas.toBlob((blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new ExportRenderError("Canvas encoding returned an empty blob", "ENCODE_FAILED"));
          }
        }, "image/png");
        return;
      }
      if (typeof canvas.toDataURL === "function") {
        const dataUrl = canvas.toDataURL("image/png");
        const comma = dataUrl.indexOf(",");
        const mimeMatch = /^data:([^;]+);base64,/.exec(dataUrl.slice(0, comma + 1));
        const mime = mimeMatch ? mimeMatch[1] : "image/png";
        const base64 = dataUrl.slice(comma + 1);
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        resolve(new Blob([bytes], {type: mime}));
        return;
      }
      reject(new ExportRenderError("Canvas PNG encoding is not supported in this environment", "NO_ENCODER"));
    } catch (error) {
      reject(error instanceof Error ? error : new ExportRenderError(String(error), "ENCODE_FAILED"));
    }
  });
}

/**
 * Release the backing store of a canvas after its pixels have been encoded.
 * The PNG Blob is independent of the canvas, so zeroing the bitmap is safe
 * and helps repeated exports return memory to the allocator.
 */
export function releaseCanvas(canvas) {
  if (!canvas) {
    return;
  }
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Some test doubles refuse resizing; nothing else to release.
  }
}

export {hexToRgba};
