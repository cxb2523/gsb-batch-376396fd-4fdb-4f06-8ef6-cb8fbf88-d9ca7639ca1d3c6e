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
 * Export orchestration: snapshot capture -> chunked canvas render -> PNG
 * encode -> optional download, with a registry of active jobs and deterministic
 * resource cleanup.
 *
 * Every export is represented by a {@link ExportJobHandle}; the snapshot is
 * captured synchronously inside {@link ImageExportManager.start} (before the
 * first await), so the descriptor is bound to the trigger moment.  Jobs are
 * removed from the active registry and their canvases / object URLs are
 * released when the promise settles (success, failure or cancellation).
 *
 * @module export_image
 */

import {captureGridSnapshot, ExportSnapshotError} from "./export_snapshot.js";
import {CancellationToken, ExportCancelledError, ExportRenderError, canvasToPngBlob, releaseCanvas, renderSnapshotToCanvas} from "./export_render.js";

export {CancellationToken, ExportCancelledError, ExportRenderError, ExportSnapshotError, canvasToPngBlob, renderSnapshotToCanvas, captureGridSnapshot};

export class ExportError extends Error {
  constructor(message, code = "EXPORT_FAILED", cause) {
    super(message);
    this.name = "ExportError";
    this.code = code;
    if (cause) {
      this.cause = cause;
    }
  }
}

let _jobSequence = 0;

function defaultCanvasFactory() {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    throw new ExportError("A DOM document is required to create an export canvas", "NO_DOCUMENT");
  }
  return document.createElement("canvas");
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

/**
 * Build a safe PNG file name for a document path/title and timestamp.
 */
export function buildExportFilename(baseName, now = new Date()) {
  let base = String(baseName || "perspective-table");
  // Strip directory and extension.
  base = base.split(/[\\/]/).pop() || base;
  base = base.replace(/\.(parquet|csv|arrow|ipc|json)$/i, "");
  base =
    base
      .replace(/[^\w.\-一-鿿]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "perspective-table";
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}` + `-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `${base}-view-${stamp}.png`;
}

/**
 * Trigger a browser download for a PNG Blob.  The object URL is revoked after
 * the click has been dispatched.
 *
 * @returns {string|null} the created object URL (for tests / diagnostics)
 */
export function downloadBlob(blob, filename, doc) {
  const documentRef = doc || (typeof document !== "undefined" ? document : null);
  if (!documentRef || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return null;
  }
  const url = URL.createObjectURL(blob);
  const anchor = documentRef.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  documentRef.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
  if (typeof setTimeout === "function") {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // already revoked
      }
    }, 4000);
  }
  return url;
}

function linkSignal(token, signal) {
  if (!signal) {
    return;
  }
  if (signal.aborted) {
    token.abort(signal.reason || new ExportCancelledError());
    return;
  }
  if (typeof signal.addEventListener === "function") {
    signal.addEventListener("abort", () => token.abort(signal.reason || new ExportCancelledError()), {once: true});
  }
}

/**
 * Owns the lifecycle of image export jobs for one table/widget.
 *
 * A single manager should be created per `PerspectiveWidget` and disposed when
 * the widget is disposed; cancelling all jobs on dispose ensures no export
 * outlives its document.
 */
export class ImageExportManager {
  constructor(options = {}) {
    this._jobs = new Set();
    this._canvasFactory = options.canvasFactory || defaultCanvasFactory;
    this._downloader = options.downloader || downloadBlob;
    this._now = options.now || (() => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()));
  }

  /** Number of jobs that have not settled yet (tests / probes). */
  get activeCount() {
    return this._jobs.size;
  }

  /** Plain list of active job ids (diagnostics). */
  get activeJobIds() {
    return Array.from(this._jobs, (job) => job.id);
  }

  /**
   * Start an export.  Capture happens synchronously here, in the trigger task.
   *
   * @param {Element} target viewer / grid root (see captureGridSnapshot)
   * @param {Object} [options]
   * @param {string} [options.filename]
   * @param {boolean} [options.download=true] trigger a browser download
   * @param {HTMLCanvasElement} [options.canvas] caller-owned canvas (not released)
   * @param {number} [options.pixelRatio]
   * @param {boolean} [options.transparent]
   * @param {AbortSignal} [options.signal]
   * @param {CancellationToken} [options.token]
   * @param {() => Promise<void>} [options.schedule]
   * @param {number} [options.chunkBands]
   * @param {(p: Object) => void} [options.onProgress]
   * @param {string} [options.documentName] name used for the default filename
   * @returns {{id: number, promise: Promise<Object>, cancel: (reason?: Error) => void}}
   */
  start(target, options = {}) {
    // Synchronous snapshot: any mutation performed after this line belongs to
    // a later moment and cannot enter this export.
    const snapshot = captureGridSnapshot(target, options);

    const token = options.token instanceof CancellationToken ? options.token : new CancellationToken();
    linkSignal(token, options.signal);

    _jobSequence += 1;
    const job = {
      id: _jobSequence,
      target,
      snapshot,
      token,
      options,
      startedAt: this._now(),
      settled: false,
      canvas: null,
      ownsCanvas: false,
    };
    this._jobs.add(job);

    const promise = this._runJob(job);
    // Always remove the registry entry exactly once.
    promise.then(
      () => {
        job.settled = true;
        this._jobs.delete(job);
      },
      () => {
        job.settled = true;
        this._jobs.delete(job);
      },
    );

    return {
      id: job.id,
      promise,
      cancel: (reason) => token.abort(reason || new ExportCancelledError()),
    };
  }

  /** Convenience promise-returning wrapper. */
  async export(target, options = {}) {
    return this.start(target, options).promise;
  }

  /** Cancel every active job whose target matches (or all if omitted). */
  cancelFor(target) {
    for (const job of Array.from(this._jobs)) {
      if (!target || job.target === target) {
        job.token.abort(new ExportCancelledError());
      }
    }
  }

  /** Cancel all active jobs. */
  cancelAll() {
    this.cancelFor(null);
  }

  /** Dispose the manager: cancel work and drop all registry references. */
  dispose() {
    this.cancelAll();
    this._jobs.clear();
  }

  async _runJob(job) {
    const {snapshot, token, options} = job;
    let canvas = options.canvas || null;
    job.ownsCanvas = !canvas;
    if (!canvas) {
      canvas = this._canvasFactory();
      job.canvas = canvas;
    }

    try {
      const renderInfo = await renderSnapshotToCanvas(snapshot, canvas, {
        pixelRatio: options.pixelRatio,
        transparent: options.transparent,
        token,
        schedule: options.schedule,
        chunkBands: options.chunkBands,
        onProgress: options.onProgress,
      });

      token.throwIfAborted();

      let blob = null;
      if (options.encode !== false) {
        blob = await canvasToPngBlob(canvas);
        token.throwIfAborted();
      }

      let downloadUrl = null;
      const filename = options.filename || buildExportFilename(options.documentName || "perspective-table");
      if (blob && options.download !== false) {
        downloadUrl = this._downloader(blob, filename);
      }

      return {
        id: job.id,
        blob,
        canvas: options.canvas ? canvas : null,
        snapshot,
        filename,
        downloadUrl,
        empty: snapshot.stats.visibleBodyRows === 0,
        stats: snapshot.stats,
        durationMs: Math.max(0, Math.round(this._now() - job.startedAt)),
        ...renderInfo,
      };
    } catch (error) {
      if (token.aborted || error instanceof ExportCancelledError) {
        throw new ExportCancelledError(error instanceof Error ? error.message : "Image export was cancelled");
      }
      if (error instanceof ExportSnapshotError || error instanceof ExportRenderError) {
        throw new ExportError(error.message, error.code, error);
      }
      throw new ExportError(error?.message || "Image export failed", "EXPORT_FAILED", error);
    } finally {
      // Release the backing store of canvases we created ourselves after the
      // PNG has been encoded.  Caller-owned canvases are left untouched.
      if (job.ownsCanvas && canvas) {
        releaseCanvas(canvas);
        job.canvas = null;
      }
    }
  }
}

let _defaultManager = null;

/**
 * Export the visible grid of `target` with a process-wide shared manager.
 * Prefer a per-widget {@link ImageExportManager} in application code so that
 * disposal is scoped to the document.
 */
export function exportVisibleImage(target, options = {}) {
  if (!_defaultManager) {
    _defaultManager = new ImageExportManager();
  }
  return _defaultManager.export(target, options);
}

/** Test/diagnostic helper: reset the shared manager (used by tests). */
export function _resetDefaultExportManager() {
  if (_defaultManager) {
    _defaultManager.dispose();
  }
  _defaultManager = null;
}
