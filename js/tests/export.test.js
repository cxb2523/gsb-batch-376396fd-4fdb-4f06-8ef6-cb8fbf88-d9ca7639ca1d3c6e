import {captureGridSnapshot, resolveGridRoot, ExportSnapshotError} from "../src/export_snapshot.js";
import {renderSnapshotToCanvas, canvasToPngBlob, CancellationToken, ExportCancelledError} from "../src/export_render.js";
import {ImageExportManager, buildExportFilename, downloadBlob, ExportError, _resetDefaultExportManager} from "../src/export_image.js";
import {createExportImageButton} from "../src/export_button.js";

/* ------------------------------------------------------------------ */
/* Test doubles                                                        */
/* ------------------------------------------------------------------ */

function createMockContext() {
  return {
    setTransform: jest.fn(),
    save: jest.fn(),
    restore: jest.fn(),
    clearRect: jest.fn(),
    beginPath: jest.fn(),
    closePath: jest.fn(),
    rect: jest.fn(),
    clip: jest.fn(),
    moveTo: jest.fn(),
    lineTo: jest.fn(),
    stroke: jest.fn(),
    fill: jest.fn(),
    fillRect: jest.fn(),
    fillText: jest.fn(),
    measureText: jest.fn((text) => ({width: String(text == null ? "" : text).length * 8})),
    imageSmoothingEnabled: true,
    fillStyle: "",
    strokeStyle: "",
    textAlign: "",
    textBaseline: "",
    font: "",
    textLineJoin: "",
  };
}

function createFakeCanvas(ctx, options = {}) {
  const canvas = {
    width: 300,
    height: 150,
    getContext: jest.fn(() => (options.nullContext ? null : ctx)),
    toBlob: jest.fn((callback) => {
      if (options.blobNull) {
        callback(null);
        return;
      }
      callback(new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], {type: "image/png"}));
    }),
  };
  return canvas;
}

/**
 * Build a DOM tree that mirrors the Perspective datagrid structure:
 *   perspective-viewer[theme] > perspective-viewer-datagrid > regular-table
 *     > table > thead > tr > th.psp-header-leaf (with span.rt-group-name)
 *             > tbody > tr > td ...
 * Rects are stubbed because jsdom does not perform layout.
 */
function buildGridDom(options = {}) {
  const theme = options.theme || "Pro Light";
  const viewer = document.createElement("perspective-viewer");
  viewer.setAttribute("theme", theme);
  viewer.style.setProperty("--plugin--background", theme === "Pro Dark" ? "#242526" : "#ffffff");
  viewer.style.setProperty("--inactive--border-color", theme === "Pro Dark" ? "#4c505b" : "#dadada");
  viewer.style.setProperty("--icon--color", theme === "Pro Dark" ? "#ffffff" : "#161616");

  const plugin = document.createElement("perspective-viewer-datagrid");
  const table = document.createElement("regular-table");
  const tableEl = document.createElement("table");
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  table.appendChild(tableEl);
  tableEl.appendChild(thead);
  tableEl.appendChild(tbody);
  plugin.appendChild(table);
  viewer.appendChild(plugin);

  // Table viewport box at (100, 50) in page coordinates, 600x200 CSS px.
  const tableRect = {left: 100, top: 50, width: 600, height: 200};
  stubRect(table, tableRect);
  Object.defineProperty(table, "clientWidth", {configurable: true, value: 600});
  Object.defineProperty(table, "clientHeight", {configurable: true, value: 200});
  Object.defineProperty(table, "scrollLeft", {configurable: true, value: 0});
  Object.defineProperty(table, "scrollTop", {configurable: true, value: 0});

  const addHeader = (label, x, width, sort, align = "left") => {
    const row = thead.querySelector("tr") || document.createElement("tr");
    if (!row.isConnected) {
      thead.appendChild(row);
    }
    row.className = "rt-autosize rt-header-row";
    stubRect(row, {left: 100, top: 50, width: 600, height: 23});
    const th = document.createElement("th");
    th.className = `psp-header-leaf psp-header-border${sort ? ` psp-header-sort-${sort}` : ""}`;
    if (align === "right") {
      th.classList.add("psp-align-right", "psp-integer");
    }
    stubRect(th, {left: 100 + x, top: 50, width, height: 23});
    const span = document.createElement("span");
    span.className = "rt-group-name";
    span.textContent = label;
    span.style.textAlign = align;
    stubRect(span, {left: 100 + x + 8, top: 51, width: width - 13, height: 21});
    th.appendChild(span);
    row.appendChild(th);
    return th;
  };

  const addBodyRow = (cells, rowIndex, rowClasses = []) => {
    const tr = document.createElement("tr");
    tr.className = rowClasses.join(" ");
    const rowY = 73 + rowIndex * 23;
    stubRect(tr, {left: 100, top: rowY, width: 600, height: 23});
    let x = 0;
    for (const spec of cells) {
      const width = spec.width || 200;
      const td = document.createElement(spec.tag || "td");
      td.className = spec.classes || "";
      if (spec.color) {
        td.style.color = spec.color;
      }
      stubRect(td, {left: 100 + x, top: rowY, width, height: 23});
      if (spec.text != null) {
        const span = document.createElement("span");
        span.className = "rt-cell-clip";
        span.textContent = spec.text;
        stubRect(span, {left: 100 + x + 5, top: rowY + 1, width: width - 10, height: 21});
        td.appendChild(span);
      }
      tr.appendChild(td);
      x += width;
    }
    tbody.appendChild(tr);
    return tr;
  };

  addHeader("Name", 0, 200, "asc");
  addHeader("Value", 200, 150, null, "right");

  addBodyRow(
    [
      {text: "Alice", width: 200, classes: "psp-align-left"},
      {text: "100", width: 150, classes: "psp-align-right psp-integer psp-positive", color: "#0a7d2c"},
    ],
    0,
  );
  addBodyRow(
    [
      {text: "Bob", width: 200, classes: "psp-row-selected psp-align-left"},
      {text: "250", width: 150, classes: "psp-align-right psp-integer"},
    ],
    1,
    ["psp-row-selected"],
  );
  addBodyRow(
    [
      {text: null, width: 200, classes: "psp-null"},
      {text: "0", width: 150, classes: "psp-align-right psp-integer"},
    ],
    2,
  );

  return {viewer, plugin, table, thead, tbody, addBodyRow};
}

function stubRect(element, rect) {
  element.getBoundingClientRect = () => ({
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => rect,
  });
}

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));
const waitFor = async (predicate, {timeout = 2000, interval = 10} = {}) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error("waitFor timed out");
};

/* ------------------------------------------------------------------ */
/* Snapshot extraction                                                */
/* ------------------------------------------------------------------ */

describe("export snapshot capture", () => {
  test("extracts header, visible rows, geometry, widths, sort and selection", () => {
    const dom = buildGridDom();
    const snapshot = captureGridSnapshot(dom.viewer, {now: () => 1234});

    expect(snapshot.version).toBe(1);
    expect(snapshot.id).toContain("psp-export-");
    expect(snapshot.target.width).toBe(600);
    expect(snapshot.target.height).toBe(200);
    expect(snapshot.theme.name).toBe("Pro Light");
    expect(snapshot.stats.headerBands).toBe(1);
    expect(snapshot.stats.visibleBodyRows).toBe(3);
    expect(snapshot.stats.hasData).toBe(true);

    const [header, row1, row2, row3] = snapshot.bands;
    expect(header.kind).toBe("header");
    expect(header.cells).toHaveLength(2);

    const [nameHeader, valueHeader] = header.cells;
    expect(nameHeader.text).toBe("Name");
    expect(nameHeader.sort).toBe("asc");
    expect(nameHeader.x).toBe(0);
    expect(nameHeader.w).toBe(200);
    expect(nameHeader.textBox).toBeTruthy();
    expect(nameHeader.textBox.text ?? nameHeader.text).toBe("Name");

    expect(valueHeader.text).toBe("Value");
    expect(valueHeader.align).toBe("right");
    expect(valueHeader.sort).toBeNull();
    expect(valueHeader.x).toBe(200);

    const [alice, hundred] = row1.cells;
    expect(alice.text).toBe("Alice");
    expect(alice.align).toBe("left");
    expect(hundred.text).toBe("100");
    expect(hundred.align).toBe("right");
    expect(hundred.color).toBe("rgb(10, 125, 44)"); // jsdom normalizes hex to rgb

    const [bob] = row2.cells;
    expect(bob.text).toBe("Bob");
    expect(bob.selected).toBe(true);
    // jsdom does not load the Perspective stylesheet, so the class-based
    // palette fallback supplies the selection colors.
    expect(bob.background).toBe("#ea7319");
    expect(bob.color).toBe("#ffffff");

    const [nullCell] = row3.cells;
    expect(nullCell.null).toBe(true);
    expect(nullCell.text).toBe("-"); // null marker

    // Geometry is expressed relative to the table viewport origin.
    expect(row1.y).toBe(23);
    expect(row2.y).toBe(46);
    expect(row3.y).toBe(69);
    expect(snapshot.grid.headerBottom).toBe(23);
    expect(snapshot.grid.columnBoundaries).toEqual(expect.arrayContaining([0, 200, 350]));

    // The snapshot is a frozen plain descriptor with no DOM references.
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.bands[0].cells[0])).toBe(true);
  });

  test("reads the dark theme palette from the theme attribute / variables", () => {
    const dom = buildGridDom({theme: "Pro Dark"});
    const snapshot = captureGridSnapshot(dom.viewer);
    expect(snapshot.theme.name).toBe("Pro Dark");
    expect(snapshot.theme.surface).toBe("#242526");
    expect(snapshot.theme.grid).toBe("#4c505b");
  });

  test("resolves the grid root from plugin or table elements", () => {
    const dom = buildGridDom();
    expect(resolveGridRoot(dom.viewer).table).toBe(dom.table);
    expect(resolveGridRoot(dom.plugin).table).toBe(dom.table);
    expect(resolveGridRoot(dom.table).table).toBe(dom.table);
  });

  test("throws a typed error when no grid exists", () => {
    const empty = document.createElement("perspective-viewer");
    expect(() => captureGridSnapshot(empty)).toThrow(ExportSnapshotError);
    expect(() => captureGridSnapshot(empty)).toThrow(expect.objectContaining({code: "NO_GRID"}));
    expect(() => captureGridSnapshot(null)).toThrow(expect.objectContaining({code: "NO_ROOT"}));
  });

  test("zero-geometry grid throws ZERO_GEOMETRY", () => {
    const dom = buildGridDom();
    Object.defineProperty(dom.table, "clientWidth", {configurable: true, value: 0});
    Object.defineProperty(dom.table, "clientHeight", {configurable: true, value: 0});
    dom.table.getBoundingClientRect = () => ({left: 0, top: 0, width: 0, height: 0});
    expect(() => captureGridSnapshot(dom.viewer)).toThrow(expect.objectContaining({code: "ZERO_GEOMETRY"}));
  });
});

/* ------------------------------------------------------------------ */
/* Canvas rendering                                                    */
/* ------------------------------------------------------------------ */

describe("renderSnapshotToCanvas", () => {
  test("paints surface, grid lines, all visible text and selection colors", async () => {
    const dom = buildGridDom();
    const snapshot = captureGridSnapshot(dom.viewer);
    const ctx = createMockContext();
    const canvas = createFakeCanvas(ctx);
    const fillStylesAtFillRect = [];
    ctx.fillRect.mockImplementation(() => fillStylesAtFillRect.push(ctx.fillStyle));

    const info = await renderSnapshotToCanvas(snapshot, canvas, {
      pixelRatio: 1,
      schedule: () => Promise.resolve(),
      chunkBands: 1,
    });

    expect(info.width).toBe(600);
    expect(info.height).toBe(200);
    expect(canvas.width).toBe(600);
    expect(canvas.height).toBe(200);

    // Opaque surface background first.
    expect(fillStylesAtFillRect[0]).toBe(snapshot.theme.surface);
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 600, 200);

    const drawnText = ctx.fillText.mock.calls.map((call) => call[0]);
    expect(drawnText).toEqual(expect.arrayContaining(["Name", "Value", "Alice", "100", "Bob", "250", "-", "0"]));

    // Selection background uses the orange selection palette.
    expect(fillStylesAtFillRect).toContain("#ea7319");

    // Grid lines are stroked (horizontal row separators + header rules).
    expect(ctx.stroke).toHaveBeenCalled();
    expect(ctx.moveTo).toHaveBeenCalled();
    expect(ctx.lineTo).toHaveBeenCalled();

    // Sort glyph drawn for the ascending header.
    expect(ctx.fill).toHaveBeenCalled();
  });

  test("scales bitmap by pixel ratio and applies the transform", async () => {
    const snapshot = captureGridSnapshot(buildGridDom().viewer);
    const ctx = createMockContext();
    const canvas = createFakeCanvas(ctx);
    await renderSnapshotToCanvas(snapshot, canvas, {pixelRatio: 2, schedule: () => Promise.resolve()});
    expect(canvas.width).toBe(1200);
    expect(canvas.height).toBe(400);
    expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
  });

  test("supports transparent background", async () => {
    const snapshot = captureGridSnapshot(buildGridDom().viewer);
    const ctx = createMockContext();
    await renderSnapshotToCanvas(snapshot, createFakeCanvas(ctx), {
      transparent: true,
      schedule: () => Promise.resolve(),
    });
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 600, 200);
    expect(ctx.fillRect).not.toHaveBeenCalledWith(0, 0, 600, 200);
  });

  test("is cancellable between chunks and throws ExportCancelledError", async () => {
    const snapshot = captureGridSnapshot(buildGridDom().viewer);
    const token = new CancellationToken();
    const schedule = jest.fn(() => {
      token.abort();
      return Promise.resolve();
    });
    const ctx = createMockContext();
    await expect(renderSnapshotToCanvas(snapshot, createFakeCanvas(ctx), {token, schedule, chunkBands: 1})).rejects.toBeInstanceOf(ExportCancelledError);
  });

  test("rejects a canvas without 2d context", async () => {
    const snapshot = captureGridSnapshot(buildGridDom().viewer);
    const canvas = createFakeCanvas(createMockContext(), {nullContext: true});
    await expect(renderSnapshotToCanvas(snapshot, canvas)).rejects.toMatchObject({code: "NO_2D_CONTEXT"});
  });

  test("encodes via toBlob and falls back / reports empty blob", async () => {
    const canvas = createFakeCanvas(createMockContext());
    const blob = await canvasToPngBlob(canvas);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("image/png");

    const bad = createFakeCanvas(createMockContext(), {blobNull: true});
    await expect(canvasToPngBlob(bad)).rejects.toMatchObject({code: "ENCODE_FAILED"});
  });

  test("large visible band sets render in bounded chunks with yields", async () => {
    // Synthetic snapshot with many bands: the renderer must chunk and yield
    // rather than synchronously block; this mirrors a long visible list
    // (the real grid only keeps viewport rows in the DOM regardless of total
    // table size, but the renderer is O(bands) and must stay responsive).
    const bands = [];
    for (let r = 0; r < 3000; r += 1) {
      bands.push({
        kind: r === 0 ? "header" : "body",
        y: r * 23,
        h: 23,
        cells: [
          {
            x: 0,
            y: r * 23,
            w: 200,
            h: 23,
            text: `row-${r}`,
            align: "left",
            color: "#000",
            background: null,
            fontFamily: "sans-serif",
            fontSize: 12,
            fontWeight: "400",
            fontStyle: "normal",
            paddingX: 5,
            sort: null,
          },
          {
            x: 200,
            y: r * 23,
            w: 150,
            h: 23,
            text: String(r),
            align: "right",
            color: "#000",
            background: null,
            fontFamily: "sans-serif",
            fontSize: 12,
            fontWeight: "400",
            fontStyle: "normal",
            paddingX: 5,
            sort: null,
          },
        ],
      });
    }
    const snapshot = {
      version: 1,
      id: "synthetic",
      target: {width: 350, height: 3000 * 23},
      theme: {surface: "#ffffff", grid: "#dadada", text: "#161616"},
      bands,
      grid: {color: "#dadada", headerBottom: 23, columnBoundaries: [0, 200, 350], headerTop: 0},
      stats: {},
    };
    const ctx = createMockContext();
    const schedules = [];
    const start = Date.now();
    await renderSnapshotToCanvas(snapshot, createFakeCanvas(ctx), {
      pixelRatio: 1,
      chunkBands: 250,
      schedule: () => {
        schedules.push(Date.now());
        return Promise.resolve();
      },
    });
    const elapsed = Date.now() - start;
    expect(schedules.length).toBeGreaterThan(0);
    expect(ctx.fillText).toHaveBeenCalledTimes(6000);
    // Mock canvas rendering of 6000 cells should be well under a few seconds.
    expect(elapsed).toBeLessThan(5000);
  });
});

/* ------------------------------------------------------------------ */
/* Snapshot consistency under later mutation                           */
/* ------------------------------------------------------------------ */

describe("snapshot immutability against later DOM/theme changes", () => {
  test("rendering a frozen snapshot ignores subsequent edits and theme switches", async () => {
    const dom = buildGridDom({theme: "Pro Light"});
    const snapshot = captureGridSnapshot(dom.viewer);
    const originalAlice = snapshot.bands[1].cells[0].text;
    expect(originalAlice).toBe("Alice");

    // Simulate post-trigger activity: edit a cell, switch theme, add a row.
    const aliceSpan = dom.tbody.querySelector("tr:nth-child(1) span.rt-cell-clip");
    aliceSpan.textContent = "HACKED-AFTER-EXPORT";
    dom.viewer.setAttribute("theme", "Pro Dark");
    dom.viewer.style.setProperty("--plugin--background", "#242526");
    dom.addBodyRow([{text: "LATE-ROW", width: 350}], 99);

    const ctx = createMockContext();
    await renderSnapshotToCanvas(snapshot, createFakeCanvas(ctx), {
      pixelRatio: 1,
      schedule: () => Promise.resolve(),
    });

    const drawn = ctx.fillText.mock.calls.map((call) => call[0]);
    expect(drawn).toContain("Alice");
    expect(drawn).not.toContain("HACKED-AFTER-EXPORT");
    expect(drawn).not.toContain("LATE-ROW");

    // The frozen palette stays light even though the live viewer is now dark.
    const ctx2 = createMockContext();
    const styles = [];
    ctx2.fillRect.mockImplementation(() => styles.push(ctx2.fillStyle));
    await renderSnapshotToCanvas(snapshot, createFakeCanvas(ctx2), {schedule: () => Promise.resolve()});
    expect(styles[0]).toBe("#ffffff"); // base surface fill
    expect(styles).not.toContain("#242526");
    expect(snapshot.theme.name).toBe("Pro Light");
  });
});

/* ------------------------------------------------------------------ */
/* Manager lifecycle, cancellation, failure, repeated exports          */
/* ------------------------------------------------------------------ */

describe("ImageExportManager", () => {
  afterEach(() => {
    _resetDefaultExportManager();
  });

  function managerWithFakeCanvas(overrides = {}) {
    const ctx = createMockContext();
    const canvas = createFakeCanvas(ctx, overrides.canvasOptions);
    const manager = new ImageExportManager({
      canvasFactory: () => canvas,
      downloader: jest.fn(() => "blob:mock-url"),
      ...overrides.managerOptions,
    });
    return {manager, canvas, ctx};
  }

  test("successful export returns blob/metadata and removes the active job", async () => {
    const dom = buildGridDom();
    const {manager, canvas} = managerWithFakeCanvas();

    const result = await manager.export(dom.viewer, {download: true, filename: "test.png"});
    expect(result.blob).toBeInstanceOf(Blob);
    expect(result.filename).toBe("test.png");
    expect(result.width).toBe(600);
    expect(result.height).toBe(200);
    expect(result.empty).toBe(false);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(manager.activeCount).toBe(0);
    expect(manager.activeJobIds).toEqual([]);
    // Manager-created canvas backing store is released after encoding.
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
  });

  test("download is invoked with blob and filename", async () => {
    const dom = buildGridDom();
    const downloader = jest.fn(() => "blob:x");
    const manager = new ImageExportManager({
      canvasFactory: () => createFakeCanvas(createMockContext()),
      downloader,
    });
    const result = await manager.export(dom.viewer, {filename: "out.png"});
    expect(downloader).toHaveBeenCalledTimes(1);
    expect(downloader.mock.calls[0][0]).toBe(result.blob);
    expect(downloader.mock.calls[0][1]).toBe("out.png");
  });

  test("cancellation mid-render rejects, cleans up, and a later export succeeds", async () => {
    const dom = buildGridDom();
    const {manager} = managerWithFakeCanvas();
    let releaseSchedule;
    const schedule = () =>
      new Promise((resolve) => {
        releaseSchedule = resolve;
      });
    const handle = manager.start(dom.viewer, {download: false, chunkBands: 1, schedule});
    // The renderer is suspended at the first chunk yield; cancel the job.
    handle.cancel();
    releaseSchedule();
    await expect(handle.promise).rejects.toBeInstanceOf(ExportCancelledError);
    expect(manager.activeCount).toBe(0);

    // A subsequent export on the same manager works normally.
    const retry = await manager.export(dom.viewer, {download: false});
    expect(retry.blob).toBeInstanceOf(Blob);
    expect(manager.activeCount).toBe(0);
  });

  test("AbortSignal cancellation is honored", async () => {
    const dom = buildGridDom();
    const {manager} = managerWithFakeCanvas();
    const controller = new AbortController();
    const schedule = jest.fn(() => {
      controller.abort();
      return Promise.resolve();
    });
    await expect(manager.export(dom.viewer, {download: false, chunkBands: 1, schedule, signal: controller.signal})).rejects.toBeInstanceOf(ExportCancelledError);
    expect(manager.activeCount).toBe(0);
  });

  test("render failure cleans the registry and a retry with a healthy factory succeeds", async () => {
    const dom = buildGridDom();
    let failNext = true;
    const badCanvas = createFakeCanvas(createMockContext(), {nullContext: true});
    const goodCanvas = createFakeCanvas(createMockContext());
    const manager = new ImageExportManager({
      canvasFactory: () => (failNext ? badCanvas : goodCanvas),
      downloader: jest.fn(),
    });

    await expect(manager.export(dom.viewer, {download: false})).rejects.toBeInstanceOf(ExportError);
    expect(manager.activeCount).toBe(0);
    expect(badCanvas.getContext).toHaveBeenCalled();

    failNext = false;
    const result = await manager.export(dom.viewer, {download: false});
    expect(result.blob).toBeInstanceOf(Blob);
    expect(manager.activeCount).toBe(0);
  });

  test("encode failure releases resources and allows retry", async () => {
    const dom = buildGridDom();
    let failEncode = true;
    const manager = new ImageExportManager({
      canvasFactory: () => createFakeCanvas(createMockContext(), {blobNull: failEncode}),
      downloader: jest.fn(),
    });
    await expect(manager.export(dom.viewer, {download: false})).rejects.toMatchObject({code: "ENCODE_FAILED"});
    expect(manager.activeCount).toBe(0);

    failEncode = false;
    const result = await manager.export(dom.viewer, {download: false});
    expect(result.blob).toBeInstanceOf(Blob);
  });

  test("20 consecutive exports leave no retained jobs or canvas backing stores", async () => {
    const dom = buildGridDom();
    const canvases = [];
    const manager = new ImageExportManager({
      canvasFactory: () => {
        const canvas = createFakeCanvas(createMockContext());
        canvases.push(canvas);
        return canvas;
      },
      downloader: jest.fn(),
    });

    for (let i = 0; i < 20; i += 1) {
      const result = await manager.export(dom.viewer, {download: false});
      expect(result.blob).toBeInstanceOf(Blob);
      expect(manager.activeCount).toBe(0);
      expect(manager.activeJobIds).toEqual([]);
    }
    expect(manager._jobs.size).toBe(0);
    expect(canvases).toHaveLength(20);
    // Every manager-owned canvas had its bitmap released after encoding.
    for (const canvas of canvases) {
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);
    }
  });

  test("empty/zero-row view exports header-only and reports empty without crashing", async () => {
    const dom = buildGridDom();
    // Remove all body rows: the filtered-to-zero state still has the header.
    while (dom.tbody.firstChild) {
      dom.tbody.removeChild(dom.tbody.firstChild);
    }
    const {manager} = managerWithFakeCanvas();
    const result = await manager.export(dom.viewer, {download: false});
    expect(result.empty).toBe(true);
    expect(result.stats.visibleBodyRows).toBe(0);
    expect(result.blob).toBeInstanceOf(Blob);
    expect(manager.activeCount).toBe(0);
  });

  test("dispose cancels active jobs and clears the registry", async () => {
    const dom = buildGridDom();
    const manager = new ImageExportManager({
      canvasFactory: () => createFakeCanvas(createMockContext()),
    });
    let release;
    const handle = manager.start(dom.viewer, {
      download: false,
      chunkBands: 1,
      schedule: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    expect(manager.activeCount).toBe(1);
    manager.dispose();
    expect(manager.activeCount).toBe(0);
    release();
    await expect(handle.promise).rejects.toBeInstanceOf(ExportCancelledError);
  });
});

/* ------------------------------------------------------------------ */
/* Button state machine                                                */
/* ------------------------------------------------------------------ */

describe("createExportImageButton", () => {
  test("click runs an export and reflects success", async () => {
    const dom = buildGridDom();
    const manager = new ImageExportManager({
      canvasFactory: () => createFakeCanvas(createMockContext()),
      downloader: jest.fn(),
    });
    const states = [];
    const api = createExportImageButton({
      manager,
      getTarget: () => dom.viewer,
      getDocumentName: () => "sales.parquet",
      onStateChange: (state) => states.push(state),
    });

    expect(api.button.tagName).toBe("BUTTON");
    expect(api.button.className).toContain("psp-export-image-button");
    api.button.click();

    await waitFor(() => api.busy === false);
    await flushMicrotasks();
    expect(api.button.textContent).toContain("PNG saved");
    expect(states.some((s) => s.phase === "done")).toBe(true);
    expect(manager.activeCount).toBe(0);
    api.destroy();
  });

  test("second click while busy cancels the export and shows Cancelled", async () => {
    const dom = buildGridDom();
    let releaseYield;
    const manager = new ImageExportManager({
      canvasFactory: () => createFakeCanvas(createMockContext()),
    });
    // Inject a hanging schedule by wrapping start.
    const originalStart = manager.start.bind(manager);
    manager.start = (target, options = {}) =>
      originalStart(target, {
        ...options,
        chunkBands: 1,
        schedule: () =>
          new Promise((resolve) => {
            releaseYield = resolve;
          }),
      });

    const api = createExportImageButton({manager, getTarget: () => dom.viewer});
    api.button.click();
    await waitFor(() => api.busy === true);
    expect(api.button.textContent).toContain("Cancel");

    api.button.click(); // cancel
    await flushMicrotasks();
    releaseYield();
    await waitFor(() => api.busy === false);
    expect(api.button.textContent).toContain("Cancelled");
    expect(manager.activeCount).toBe(0);
    api.destroy();
  });

  test("export failure invokes onError and restores an actionable label", async () => {
    const dom = buildGridDom();
    const errors = [];
    const manager = new ImageExportManager({
      canvasFactory: () => createFakeCanvas(createMockContext(), {nullContext: true}),
    });
    const api = createExportImageButton({
      manager,
      getTarget: () => dom.viewer,
      onError: (error) => errors.push(error),
    });
    api.button.click();
    await waitFor(() => api.busy === false);
    expect(errors).toHaveLength(1);
    expect(api.button.textContent).toContain("Export failed");
    api.destroy();
  });

  test("missing target reports an error without throwing", async () => {
    const onError = jest.fn();
    const api = createExportImageButton({
      getTarget: () => null,
      onError,
    });
    api.button.click();
    await waitFor(() => api.button.textContent.includes("Export failed"));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0].message).toContain("not available");
    expect(api.button.textContent).toContain("Export failed");
    api.destroy();
  });
});

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

describe("export helpers", () => {
  test("buildExportFilename sanitizes document names and stamps time", () => {
    const name = buildExportFilename("/data/Sales Report.parquet", new Date(2026, 0, 2, 3, 4, 5));
    expect(name).toBe("Sales-Report-view-20260102-030405.png");
  });

  test("downloadBlob clicks an anchor and revokes the object URL", () => {
    const createObjectURL = jest.fn(() => "blob:test-url");
    const revokeObjectURL = jest.fn();
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    const click = jest.fn();
    const remove = jest.fn();
    const fakeAnchor = {href: "", download: "", rel: "", style: {}, click, remove};
    const fakeDoc = {
      createElement: jest.fn(() => fakeAnchor),
      body: {appendChild: jest.fn()},
    };
    const blob = new Blob(["x"], {type: "image/png"});
    const url = downloadBlob(blob, "a.png", fakeDoc);
    expect(url).toBe("blob:test-url");
    expect(fakeDoc.createElement).toHaveBeenCalledWith("a");
    expect(fakeAnchor.download).toBe("a.png");
    expect(fakeDoc.body.appendChild).toHaveBeenCalledWith(fakeAnchor);
    expect(click).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });
});
