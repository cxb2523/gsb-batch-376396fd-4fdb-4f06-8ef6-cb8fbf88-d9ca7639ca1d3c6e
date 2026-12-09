/******************************************************************************
 *
 * Copyright (c) 2018, the Perspective Authors.
 *
 * This file is part of the Perspective library, distributed under the terms of
 * the Apache License 2.0.  The full license can be found in the LICENSE file.
 *
 */

import {Widget} from "@lumino/widgets";
import {MIME_TYPE, PSP_CLASS, PSP_CONTAINER_CLASS} from "./utils";
import {ImageExportManager} from "./export_image.js";

let _increment = 0;

/**
 * Class for perspective lumino widget.
 *
 * @class PerspectiveWidget (name) TODO: document
 */
export class PerspectiveWidget extends Widget {
  constructor(name, bindto, server, client) {
    super({
      node: bindto || document.createElement("div"),
    });

    this.server = server;
    this.client = client;
    this._viewer = PerspectiveWidget.createNode(this.node);
    this._exportManager = new ImageExportManager();
    this._theme = null;
    this.title.label = name || "Perspective";
    this.title.caption = `${name || "Perspective"}`;
    this.id = `${name || "Perspective"}-${_increment}`;
    _increment += 1;
  }

  /**********************/
  /* Lumino Overrides */
  /**********************/
  /**
   * Lumino: after visible
   *
   */

  onAfterShow(msg) {
    // this.viewer.notifyResize(true);
    super.onAfterShow(msg);
  }

  onActivateRequest(msg) {
    if (this.isAttached) {
      this.viewer.focus();
    }
    super.onActivateRequest(msg);
  }

  async toggleConfig() {
    await this.viewer.toggleConfig();
  }

  async save() {
    /* eslint-disable-next-line no-return-await */
    return await this.viewer.save();
  }

  async restore(config) {
    /* eslint-disable-next-line no-return-await */
    return await this.viewer.restore(config);
  }

  /**
   * Load a `perspective.table` into the viewer.
   *
   * @param table A `perspective.table` object.
   */

  async load(table) {
    await this.viewer.load(table);
    this._load_complete = true;
  }

  /**
   * Update the viewer with new data.
   *
   * @param data
   */

  async _update(data) {
    const table = await this.viewer.getTable(true);
    await table.update(data);
  }

  /**
   * Removes all rows from the viewer's table. Does not reset viewer state.
   */

  async clear() {
    const table = await this.viewer.getTable(true);
    await table.clear();
  }

  /**
   * Replaces the data of the viewer's table with new data. New data must
   * conform to the schema of the Table.
   *
   * @param data
   */

  async replace(data) {
    const table = await this.viewer.getTable(true);
    await table.replace(data);
  }

  /**
   * Deletes this element's data and clears it's internal state (but not its
   * user state). This (or the underlying `perspective.table`'s equivalent
   * method) must be called in order for its memory to be reclaimed.
   */

  delete() {
    this._exportManager?.dispose();
    this.viewer?.delete?.();
  }

  /**
   * Returns a promise that resolves to the element's edit port ID, used
   * internally when edits are made using datagrid in client/server mode.
   */

  async getEditPort() {
    /* eslint-disable-next-line no-return-await */
    return await this.viewer.getEditPort();
  }

  async getTable() {
    /* eslint-disable-next-line no-return-await */
    return await this.viewer.getTable();
  }

  /***************************************************************************
   *
   * Getters
   *
   */
  /**
   * Returns the underlying `PerspectiveViewer` instance.
   *
   * @returns {PerspectiveViewer} The widget's viewer instance.
   */

  get viewer() {
    return this._viewer;
  }

  /**
   * The active Perspective theme name (e.g. "Pro Light" / "Pro Dark").
   *
   * Assigning a theme forwards it to the `<perspective-viewer>` element via
   * its `theme` attribute, which is the selector the bundled Pro theme
   * stylesheets use to switch the CSS custom properties (surface, grid lines,
   * text, selection colors).  Previously the assignment only set an expando
   * on this Lumino widget and the viewer kept the stale palette.
   */
  get theme() {
    return this._theme != null ? this._theme : this._viewer?.getAttribute?.("theme") || null;
  }

  set theme(value) {
    this._theme = value == null ? null : String(value);
    const viewer = this._viewer;
    if (!viewer) {
      return;
    }
    if (this._theme == null) {
      viewer.removeAttribute?.("theme");
    } else {
      viewer.setAttribute("theme", this._theme);
      // The custom element may also expose a reflected `theme` property.
      try {
        if ("theme" in viewer) {
          viewer.theme = this._theme;
        }
      } catch {
        // attribute is sufficient for the theme stylesheets
      }
    }
  }

  /**
   * Export the currently visible grid region (header, visible rows, column
   * widths, selection and theme colors) as a PNG.  The snapshot is captured
   * synchronously at call time; later edits/theme changes do not affect it.
   *
   * @param {Object} [options] forwarded to `ImageExportManager.export`
   * @returns {Promise<import("./export_image.js").ExportResult>}
   */
  async exportVisibleImage(options = {}) {
    return this._exportManager.export(this._viewer, {
      documentName: this.title.label || "perspective-table",
      ...options,
    });
  }

  /**
   * Cancel any in-flight export for this widget and release its resources.
   */
  cancelVisibleExport() {
    this._exportManager?.cancelFor(this._viewer);
  }

  /**
   * Returns the widget-owned export manager (used by the toolbar button).
   */
  get exportManager() {
    return this._exportManager;
  }

  /**
   * Returns the name of the widget.
   *
   * @returns {string} the widget name - "Perspective" if not set by the user.
   */

  get name() {
    return this.title.label;
  }

  get selectable() {
    return this.viewer.hasAttribute("selectable");
  }

  set selectable(row_selection) {
    if (row_selection) {
      this.viewer.setAttribute("selectable", "");
    } else {
      this.viewer.removeAttribute("selectable");
    }
  }

  static createNode(node) {
    node.classList.add("p-Widget");
    node.classList.add(PSP_CONTAINER_CLASS);
    const viewer = document.createElement("perspective-viewer");
    viewer.classList.add(PSP_CLASS);
    viewer.setAttribute("type", MIME_TYPE);
    while (node.lastChild) {
      node.removeChild(node.lastChild);
    }

    node.appendChild(viewer);

    // allow perspective's event handlers to do their work
    viewer.addEventListener("contextmenu", (event) => event.stopPropagation(), false);

    const div = document.createElement("div");
    div.style.setProperty("display", "flex");
    div.style.setProperty("flex-direction", "row");
    node.appendChild(div);

    return viewer;
  }
}
