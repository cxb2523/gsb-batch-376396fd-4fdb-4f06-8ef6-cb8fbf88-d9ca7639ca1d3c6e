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
 * Framework-agnostic toolbar button for "export visible table as PNG".
 *
 * The factory returns a native `<button>` (wrapped in a Lumino `Widget` by
 * `index.js` for toolbar insertion) and owns the busy/cancel state machine:
 * while an export is running the same button becomes a cancel control with
 * progress text.  All export logic lives in {@link ImageExportManager}, so
 * the button itself is trivial to unit test in jsdom.
 *
 * @module export_button
 */

import "../style/index.css";
import {ExportCancelledError, ImageExportManager} from "./export_image.js";

const ICON_SVG =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" ' +
  'xmlns="http://www.w3.org/2000/svg">' +
  '<path d="M2.5 11.5V13h11v-1.5" stroke="currentColor" stroke-width="1.3" ' +
  'stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M8 2.5v7.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' +
  '<path d="M5.2 7.2 8 10l2.8-2.8" stroke="currentColor" stroke-width="1.3" ' +
  'stroke-linecap="round" stroke-linejoin="round"/>' +
  '<rect x="2" y="2" width="12" height="12" rx="1.5" stroke="currentColor" ' +
  'stroke-width="1.1" opacity="0.35"/>' +
  "</svg>";

const CANCEL_ICON_SVG =
  '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" ' +
  'xmlns="http://www.w3.org/2000/svg">' +
  '<path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="currentColor" stroke-width="1.5" ' +
  'stroke-linecap="round"/>' +
  "</svg>";

const DEFAULT_LABEL = "Export PNG";
const BUSY_LABEL = "Exporting…";
const CANCEL_LABEL = "Cancel";
const SUCCESS_LABEL = "PNG saved";
const FAILED_LABEL = "Export failed";
const CANCELLED_LABEL = "Cancelled";

/**
 * Create the export button.
 *
 * @param {Object} config
 * @param {ImageExportManager} [config.manager] manager to drive (a new one is
 *   created when omitted; application code passes the widget-owned manager so
 *   disposal is scoped correctly)
 * @param {() => Element} config.getTarget returns the viewer/grid root
 * @param {() => string} [config.getDocumentName] document name for the filename
 * @param {(error: Error) => void} [config.onError] called for non-cancellation failures
 * @param {(state: Object) => void} [config.onStateChange] state observer (tests)
 * @param {Document} [config.documentRef] injectable document (tests)
 * @returns {{button: HTMLButtonElement, destroy: () => void, busy: boolean, cancel: () => void}}
 */
export function createExportImageButton(config = {}) {
  const doc = config.documentRef || (typeof document !== "undefined" ? document : null);
  const manager = config.manager || new ImageExportManager();
  const getTarget = config.getTarget || (() => null);
  const getDocumentName = config.getDocumentName || (() => "perspective-table");
  const onError = config.onError || (() => {});
  const onStateChange = config.onStateChange || (() => {});

  const button = doc.createElement("button");
  button.type = "button";
  button.className = "psp-export-image-button jp-ToolbarButton";
  button.setAttribute("aria-haspopup", "false");
  button.title = "Export the currently visible table region (header, rows, columns, selection and theme) as a PNG";

  const icon = doc.createElement("span");
  icon.className = "psp-export-image-button__icon";
  icon.innerHTML = ICON_SVG;

  const label = doc.createElement("span");
  label.className = "psp-export-image-button__label";
  label.textContent = DEFAULT_LABEL;

  button.appendChild(icon);
  button.appendChild(label);

  let handle = null;
  let busy = false;
  let flashTimer = null;
  let destroyed = false;

  const emit = (state) => onStateChange({busy, label: label.textContent, ...state});

  const setIdle = () => {
    busy = false;
    button.classList.remove("psp-export-image-button--busy", "psp-export-image-button--error");
    button.classList.add("psp-export-image-button--ready");
    icon.innerHTML = ICON_SVG;
    label.textContent = DEFAULT_LABEL;
    button.title = "Export the currently visible table region as a PNG";
    emit({phase: "idle"});
  };

  const flash = (text, modifierClass) => {
    label.textContent = text;
    button.classList.remove("psp-export-image-button--busy");
    if (modifierClass) {
      button.classList.add(modifierClass);
    }
    if (flashTimer) {
      clearTimeout(flashTimer);
    }
    if (typeof setTimeout === "function") {
      flashTimer = setTimeout(() => {
        if (!destroyed && !busy) {
          setIdle();
        }
      }, 2200);
    }
  };

  const setBusy = (ratio) => {
    busy = true;
    button.classList.add("psp-export-image-button--busy");
    button.classList.remove("psp-export-image-button--ready", "psp-export-image-button--error");
    icon.innerHTML = CANCEL_ICON_SVG;
    const percent = Number.isFinite(ratio) ? Math.max(0, Math.min(100, Math.round(ratio * 100))) : null;
    label.textContent = percent == null ? BUSY_LABEL : `${BUSY_LABEL} ${percent}% · ${CANCEL_LABEL}`;
    button.title = "Export in progress — click to cancel";
    emit({phase: "busy", ratio: ratio ?? null});
  };

  const cancel = () => {
    if (handle) {
      handle.cancel();
    }
  };

  const onClick = async () => {
    if (destroyed) {
      return;
    }
    if (busy) {
      cancel();
      return;
    }

    const target = getTarget();
    if (!target) {
      flash(FAILED_LABEL, "psp-export-image-button--error");
      onError(new Error("Table is not available yet"));
      return;
    }

    if (flashTimer) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }

    try {
      handle = manager.start(target, {
        documentName: getDocumentName(),
        onProgress: (progress) => {
          if (busy) {
            setBusy(progress.ratio);
          }
        },
      });
      setBusy(0);
      emit({phase: "started", jobId: handle.id});
      const result = await handle.promise;
      handle = null;
      if (destroyed) {
        return;
      }
      if (result && result.empty) {
        // A filtered-to-zero / empty view still yields the header image; make
        // that explicit instead of pretending rows were exported.
        flash("Header only · no visible rows", "psp-export-image-button--cancelled");
      } else {
        flash(SUCCESS_LABEL, "psp-export-image-button--success");
      }
      emit({phase: "done", result});
    } catch (error) {
      handle = null;
      if (destroyed) {
        return;
      }
      if (error instanceof ExportCancelledError) {
        flash(CANCELLED_LABEL, "psp-export-image-button--cancelled");
        emit({phase: "cancelled", error});
      } else {
        flash(FAILED_LABEL, "psp-export-image-button--error");
        onError(error instanceof Error ? error : new Error(String(error)));
        emit({phase: "error", error});
      }
    } finally {
      busy = false;
      // flash() has already scheduled the label's return to the idle state.
      emit({phase: "settled"});
    }
  };

  button.addEventListener("click", onClick);

  return {
    button,
    get busy() {
      return busy;
    },
    cancel,
    destroy() {
      destroyed = true;
      cancel();
      button.removeEventListener("click", onClick);
      if (flashTimer) {
        clearTimeout(flashTimer);
      }
      if (button.parentElement) {
        button.parentElement.removeChild(button);
      }
    },
  };
}

export {ImageExportManager, ExportCancelledError};
