import {PerspectiveWidget} from "../src/psp_widget.js";
import {ExportSnapshotError} from "../src/export_snapshot.js";

describe("PerspectiveWidget export/theme wiring", () => {
  test("forwards theme assignment to the perspective-viewer element attribute", () => {
    const widget = new PerspectiveWidget("Sales");
    expect(widget.viewer.tagName.toLowerCase()).toBe("perspective-viewer");

    widget.theme = "Pro Dark";
    expect(widget.theme).toBe("Pro Dark");
    expect(widget.viewer.getAttribute("theme")).toBe("Pro Dark");

    widget.theme = "Pro Light";
    expect(widget.viewer.getAttribute("theme")).toBe("Pro Light");

    widget.theme = null;
    expect(widget.viewer.hasAttribute("theme")).toBe(false);
    widget.delete();
  });

  test("owns an export manager and delegates export to the viewer root", async () => {
    const widget = new PerspectiveWidget("Sales");
    expect(widget.exportManager).toBeDefined();
    expect(widget.exportManager.activeCount).toBe(0);

    // The bare custom element has no rendered regular-table yet, so the
    // synchronous snapshot capture rejects with a typed NO_GRID error.
    await expect(widget.exportVisibleImage({download: false})).rejects.toBeInstanceOf(ExportSnapshotError);
    await expect(widget.exportVisibleImage({download: false})).rejects.toMatchObject({code: "NO_GRID"});
    expect(widget.exportManager.activeCount).toBe(0);

    widget.cancelVisibleExport();
    widget.delete();
    expect(widget.exportManager.activeCount).toBe(0);
  });

  test("createNode wires the viewer and container classes", () => {
    const host = document.createElement("div");
    const viewer = PerspectiveWidget.createNode(host);
    expect(viewer.tagName.toLowerCase()).toBe("perspective-viewer");
    expect(viewer.classList.contains("PSPViewer")).toBe(true);
    expect(host.classList.contains("PSPContainer")).toBe(true);
    expect(viewer.getAttribute("type")).toBe("application/psp+json");
    expect(host.contains(viewer)).toBe(true);
  });
});
