import { createRenderer, FRAME_BGRA, FRAME_RGBA } from "./renderer";
import { makeFakeDesktop } from "./fakeDesktop";

// Intensity envelope: brief unwarped beat (sells the frozen-screen illusion),
// then the hole grows in, menaces, and collapses as the break runs out.
const APPEAR_DELAY = 0.8;
const GROW_SEC = 9;
const COLLAPSE_SEC = 4;
const HOLE_RADIUS = 0.12; // shadow radius at full size, fraction of screen height
const ESC_HOLD_SEC = 2.5;

// Live polling: ~15 fps frames, polled a little faster so a frame is picked up
// promptly. The loop stops when the break ends, instead of retrying forever
// against a torn-down backend (which would otherwise hold closures/heap).
const FRAME_POLL_MS = 66;
const MAX_CONSECUTIVE_FAILURES = 10;

const canvas = document.getElementById("glcanvas") as HTMLCanvasElement;
const countdownEl = document.getElementById("countdown")!;
const hintEl = document.getElementById("hint")!;
const skipFillEl = document.getElementById("skipfill") as HTMLElement;

const renderer = createRenderer(canvas);
const isTauri = "__TAURI_INTERNALS__" in window;

// break clock, updated from timer-state events (or faked in demo mode)
let total = 300;
let remaining = 300;
let lastEventAt = performance.now();
let skipBreak: () => void = () => {};
// Tauri only: flips false when the break ends so the render loop and frame
// poll stop before the window is destroyed. Demo mode leaves it true forever.
let breakActive = true;

function fmt(s: number): string {
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(Math.round(s) % 60).padStart(2, "0")}`;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function intensityNow(): number {
  const sinceEvent = (performance.now() - lastEventAt) / 1000;
  const elapsed = total - remaining + sinceEvent;
  const remF = Math.max(0, remaining - sinceEvent);
  return smoothstep(APPEAR_DELAY, APPEAR_DELAY + GROW_SEC, elapsed) * smoothstep(0, COLLAPSE_SEC, remF);
}

// ---- Esc-hold escape hatch: never truly lock someone out of their machine
let escDownAt: number | null = null;
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !e.repeat) escDownAt = performance.now();
});
window.addEventListener("keyup", (e) => {
  if (e.key === "Escape") escDownAt = null;
});
window.addEventListener("blur", () => (escDownAt = null));

const start = performance.now();
function frame() {
  // In Tauri the Rust side closes this window when the break ends. Stop
  // scheduling frames as soon as that happens so render() never touches the
  // GL objects after dispose() below has deleted them. The demo loop never
  // stops, so this guard is Tauri-only.
  if (isTauri && !breakActive) return;

  const now = performance.now();

  const held = escDownAt ? (now - escDownAt) / 1000 : 0;
  skipFillEl.style.width = `${Math.min(100, (held / ESC_HOLD_SEC) * 100)}%`;
  if (held >= ESC_HOLD_SEC) {
    escDownAt = null;
    skipBreak();
  }

  countdownEl.textContent = fmt(Math.max(0, remaining - (now - lastEventAt) / 1000));
  renderer.render((now - start) / 1000, intensityNow(), HOLE_RADIUS);
  requestAnimationFrame(frame);
}

async function initTauri() {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");

  const monitor = Number(new URLSearchParams(location.search).get("monitor") ?? "0");
  skipBreak = () => void invoke("skip_break");

  interface Snap {
    phase: "idle" | "work" | "break";
    remaining: number;
    total: number;
  }

  // The backend closes this window when the break is over; when that happens
  // stop polling so no async work outlives the window.
  const apply = (s: Snap) => {
    if (s.phase !== "break") {
      // Break ended (naturally, skipped, or reset): the Rust side is closing
      // the overlay. Halt both loops and release GPU state. Doing the release
      // here (not at the end of the poll loop) guarantees it runs even if live
      // capture gave up earlier after repeated failures.
      if (breakActive) {
        breakActive = false;
        renderer.dispose();
      }
      return;
    }
    total = s.total;
    remaining = s.remaining;
    lastEventAt = performance.now();
  };
  await listen<Snap>("timer-state", (e) => apply(e.payload));
  apply(await invoke<Snap>("get_state"));

  try {
    // Frozen shot header: monitor id, width, height (u32 LE) then RGBA pixels.
    const buf = await invoke<ArrayBuffer>("get_screenshot", { index: monitor });
    const dv = new DataView(buf);
    const shotMonitorId = dv.getUint32(0, true);
    const width = dv.getUint32(4, true);
    const height = dv.getUint32(8, true);

    // Cross-check that this overlay received its OWN monitor's frozen pixels.
    // The live session reports the same canonical id list; a mismatch means the
    // index spaces drifted and we must not show another screen's desktop.
    const liveIds = await invoke<number[]>("live_monitor_ids");
    const expectedId = liveIds[monitor];
    if (expectedId !== undefined && expectedId !== shotMonitorId) {
      console.warn(
        `monitor pairing mismatch at index ${monitor}: screenshot id ${shotMonitorId}, live id ${expectedId}`,
      );
      renderer.setScreen(0, 0, null);
    } else {
      renderer.setScreen(width, height, new Uint8Array(buf, 12), FRAME_RGBA);
    }
  } catch (err) {
    // no Screen Recording permission (or capture failed): deep-space fallback
    console.warn("screenshot unavailable, falling back to starfield:", err);
    renderer.setScreen(0, 0, null);
  }

  // Live frames replace the frozen shot as they arrive (~15 fps). Header:
  // width, height, seq, format (u32 LE); empty body = nothing newer / no
  // session. Every frame goes through the same setScreen path as the frozen
  // shot with an explicit format flag, so resolution and channel conventions
  // stay consistent across the handoff.
  let seq = 0;
  let failures = 0;
  const pollFrames = async () => {
    while (breakActive) {
      try {
        const buf = await invoke<ArrayBuffer>("get_frame", { index: monitor, since: seq });
        if (buf.byteLength >= 16) {
          const dv = new DataView(buf);
          const frameWidth = dv.getUint32(0, true);
          const frameHeight = dv.getUint32(4, true);
          seq = dv.getUint32(8, true);
          const format = dv.getUint32(12, true);
          renderer.setScreen(
            frameWidth,
            frameHeight,
            new Uint8Array(buf, 16),
            format === 1 ? FRAME_BGRA : FRAME_RGBA,
          );
        }
        failures = 0;
      } catch {
        // Transient IPC hiccup: keep the current image. A sustained run of
        // failures means capture is genuinely unavailable — stop hammering the
        // backend and keep whatever frame (or frozen shot) is on screen.
        failures += 1;
        if (failures >= MAX_CONSECUTIVE_FAILURES) {
          console.warn("live capture unavailable; keeping last frame");
          return;
        }
      }
      // Throttle to roughly the capture rate. When the break ends the while
      // condition is already false, so at most one extra poll interval elapses
      // before the loop exits and the GPU resources are released.
      await new Promise((r) => setTimeout(r, FRAME_POLL_MS));
    }
    // Break over: the window is being destroyed; release GPU resources now.
    renderer.dispose();
  };
  void pollFrames();
}

function initDemo() {
  // Browser demo: fake desktop, looping 30 s break
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(window.innerWidth * dpr);
  const h = Math.round(window.innerHeight * dpr);
  renderer.setScreen(w, h, makeFakeDesktop(w, h));

  total = 30;
  remaining = 30;
  lastEventAt = performance.now();
  hintEl.textContent = "demo mode — hold esc to restart the loop";
  const reset = () => {
    remaining = total;
    lastEventAt = performance.now();
  };
  skipBreak = reset;
  setInterval(() => {
    remaining = Math.max(0, remaining - 1);
    lastEventAt = performance.now();
    if (remaining === 0) setTimeout(reset, 1500);
  }, 1000);
}

if (isTauri) {
  void initTauri();
} else {
  initDemo();
}
requestAnimationFrame(frame);
