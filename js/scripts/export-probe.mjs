#!/usr/bin/env node
/******************************************************************************
 *
 * Reproducible end-to-end probe for the perspective-parquet visible-table
 * image export feature.
 *
 * It serves `js/` (so the real Perspective bundles, styles and the src
 * modules are used), launches the installed Chrome/Edge headless, drives
 * `scripts/probe-harness.html` over the DevTools Protocol, and checks:
 *
 *   A1  exported pixels vs a CDP screenshot of the live grid (fidelity)
 *   A2  snapshot isolation under post-trigger mutation / theme switch
 *   A3  20 consecutive exports: timing + heap + job-registry stability
 *   A4  100k-row table export time and main-thread responsiveness
 *   A5  cancel / failure cleanup and recovery
 *   A6  zero-visible-row view
 *   A7  repeated multi-round stability (report JSON + artifacts)
 *
 * Usage:
 *   node scripts/export-probe.mjs [--out <dir>] [--rows 100000] [--rounds 20]
 *
 * Exit code is 0 when all functional gates pass (pixel-diff thresholds are
 * calibrated for the bundled rendering; failures are reported explicitly).
 *
 *****************************************************************************/

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {fileURLToPath} from "node:url";
import {spawn, execSync} from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const args = {out: path.join(JS_ROOT, "probe-artifacts"), rows: 100000, rounds: 20};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--out") args.out = argv[++i];
    else if (key === "--rows") args.rows = Number(argv[++i]);
    else if (key === "--rounds") args.rounds = Number(argv[++i]);
    else if (key === "--chrome") args.chrome = argv[++i];
  }
  return args;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".map": "application/json; charset=utf-8",
};

function startStaticServer(root, artifactsDir) {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      let filePath;
      if (url.pathname.startsWith("/__artifacts/")) {
        const name = path.basename(url.pathname.slice("/__artifacts/".length));
        filePath = path.join(artifactsDir, name);
      } else {
        const rel = decodeURIComponent(url.pathname.replace(/^\/+/, "")) || "index.html";
        filePath = path.join(root, rel);
        if (!filePath.startsWith(root)) {
          res.writeHead(403);
          res.end("forbidden");
          return;
        }
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404, {"content-type": "text/plain"});
          res.end(`not found: ${url.pathname}`);
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {"content-type": MIME[ext] || "application/octet-stream", "cache-control": "no-store"});
        res.end(data);
      });
    } catch (error) {
      res.writeHead(500);
      res.end(String(error));
    }
  });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
    server.on("error", reject);
  });
}

function findBrowser(explicit) {
  const candidates = [
    explicit,
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }
  throw new Error("No Chrome/Edge browser found; pass --chrome <path>");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForFile(file, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (fs.existsSync(file)) return fs.readFileSync(file, "utf8");
    } catch {
      // keep waiting
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${file}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 0;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (e) => reject(new Error(`CDP websocket error: ${e.message || e.type}`)));
    });
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const {resolve, reject} = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.method || ""} error: ${JSON.stringify(msg.error)}`));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = (this.nextId += 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
      this.ws.send(JSON.stringify({id, method, params}));
    });
  }

  async eval(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails;
      const err = new Error(`page exception: ${detail.exception?.description || detail.text || JSON.stringify(detail)}`);
      err.exceptionDetails = detail;
      throw err;
    }
    return result.result.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function getPageTarget(port) {
  const started = Date.now();
  while (Date.now() - started < 30000) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      // devtools endpoint not ready
    }
    await sleep(200);
  }
  throw new Error("no CDP page target found");
}

function saveDataUrl(file, dataUrl) {
  const base64 = dataUrl.split(",")[1];
  fs.writeFileSync(file, Buffer.from(base64, "base64"));
}

function summarizeMetrics(m) {
  return {
    meanAbsDiff: m.meanAbsDiff,
    pctDiff24: m.pctDiff24,
    pctDiff60: m.pctDiff60,
    maxDiff: m.maxDiff,
    transparentMismatchPct: m.transparentMismatchPct,
    refCorner: m.refCorner,
    expCorner: m.expCorner,
  };
}

async function main() {
  const args = parseArgs(process.argv);
  fs.mkdirSync(args.out, {recursive: true});
  const report = {startedAt: new Date().toISOString(), args, checks: [], scenarios: {}};
  const check = (name, pass, detail) => {
    report.checks.push({name, pass: Boolean(pass), detail});
    console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  };

  const server = await startStaticServer(JS_ROOT, args.out);
  const serverPort = server.address().port;
  const serverUrl = `http://127.0.0.1:${serverPort}`;
  console.log(`static server: ${serverUrl} (root ${JS_ROOT})`);

  const browserPath = findBrowser(args.chrome);
  const userDataDir = path.join(os.tmpdir(), `psp-export-probe-${process.pid}`);
  fs.rmSync(userDataDir, {recursive: true, force: true});
  fs.mkdirSync(userDataDir, {recursive: true});
  console.log(`browser: ${browserPath}`);

  const chrome = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--window-size=1400,900",
      "--force-device-scale-factor=1",
      "--enable-precise-memory-info",
      "--js-flags=--expose-gc",
      "about:blank",
    ],
    {stdio: "ignore"},
  );
  let cdp = null;
  let exitCode = 0;

  try {
    const portFile = path.join(userDataDir, "DevToolsActivePort");
    const portText = await waitForFile(portFile);
    const devtoolsPort = Number(portText.split(/\r?\n/)[0]);
    console.log(`devtools port: ${devtoolsPort}`);

    const target = await getPageTarget(devtoolsPort);
    cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    const harnessUrl = `${serverUrl}/scripts/probe-harness.html`;
    console.log(`navigate: ${harnessUrl}`);
    await cdp.send("Page.navigate", {url: harnessUrl});

    const readyStarted = Date.now();
    let ready = false;
    while (Date.now() - readyStarted < 120000) {
      ready = await cdp.eval("!!(window.__probe && window.__probe.ready)").catch(() => false);
      if (ready) break;
      await sleep(500);
    }
    if (!ready) {
      const pageError = await cdp.eval("document.getElementById('probe-error')?.textContent || ''").catch(() => "");
      throw new Error(`probe harness did not become ready. page errors:\n${pageError}`);
    }
    const pageErrors = await cdp.eval("document.getElementById('probe-error')?.textContent || ''");
    if (pageErrors) console.log(`page error box:\n${pageErrors.slice(0, 2000)}`);
    console.log("probe harness ready");

    const probe = (expr) => cdp.eval(`window.__probe.${expr}`);

    /* ---------- A1: fidelity on a filtered/sorted/scrolled/selected grid ---------- */
    try {
      const setup = await probe(
        `setup(${JSON.stringify({rows: 240, theme: "Pro Light", selectable: true, sort: [["value", "desc"]], filters: [["category", "==", "Beta"]], scrollTop: 24, selectRow: true})})`,
      );
      report.scenarios.fidelitySetup = setup;
      console.log("fidelity setup:", JSON.stringify(setup));
      try {
        report.scenarios.domStructure = await probe("domStructure()");
        console.log("dom structure:", JSON.stringify(report.scenarios.domStructure).slice(0, 2500));
      } catch (domError) {
        console.log("domStructure failed:", domError.message);
      }
      try {
        report.scenarios.debugHeader = await probe("debugHeader()");
        console.log("debug header:", JSON.stringify(report.scenarios.debugHeader, null, 1).slice(0, 4000));
      } catch (debugError) {
        console.log("debugHeader failed:", debugError.message);
      }
      check("fidelity: real Perspective grid rendered", setup.bodyRows > 0, setup);

      const cap = await probe("captureVisible({theme:'Pro Light'})");
      report.scenarios.fidelityCapture = cap.summary;
      saveDataUrl(path.join(args.out, "fidelity-export.png"), cap.dataUrl);

      const clip = cap.clip;
      const shot = await cdp.send("Page.captureScreenshot", {
        format: "png",
        clip: {x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1},
      });
      fs.writeFileSync(path.join(args.out, "fidelity-reference.png"), Buffer.from(shot.data, "base64"));

      const metrics = await probe(`compareUrls('/__artifacts/fidelity-reference.png', ${JSON.stringify(cap.dataUrl)}, ${clip.width}, ${clip.height})`);
      saveDataUrl(path.join(args.out, "fidelity-diff.png"), metrics.diffDataUrl);
      report.scenarios.fidelityMetrics = summarizeMetrics(metrics);
      console.log("fidelity metrics:", JSON.stringify(report.scenarios.fidelityMetrics));
      check("A1 fidelity: mean pixel diff low", metrics.meanAbsDiff <= 14, `meanAbsDiff=${metrics.meanAbsDiff}`);
      check("A1 fidelity: <6% pixels strongly differ", metrics.pctDiff24 <= 6, `pctDiff24=${metrics.pctDiff24}%`);
      check("A1 fidelity: export size matches viewport clip", cap.exportWidth === clip.width && cap.exportHeight === clip.height, {export: [cap.exportWidth, cap.exportHeight], clip});
    } catch (error) {
      report.scenarios.fidelityError = String(error.stack || error);
      check("A1 fidelity scenario", false, String(error.message || error));
      exitCode = 1;
    }

    /* ---------- A2: theme follow + snapshot isolation under mutation ---------- */
    try {
      const dark = await probe("switchTheme('Pro Dark')");
      saveDataUrl(path.join(args.out, "theme-dark-export.png"), dark.dataUrl);
      const darkClip = dark.clip;
      const darkShot = await cdp.send("Page.captureScreenshot", {
        format: "png",
        clip: {x: darkClip.x, y: darkClip.y, width: darkClip.width, height: darkClip.height, scale: 1},
      });
      fs.writeFileSync(path.join(args.out, "theme-dark-reference.png"), Buffer.from(darkShot.data, "base64"));
      const darkMetrics = await probe(`compareUrls('/__artifacts/theme-dark-reference.png', ${JSON.stringify(dark.dataUrl)}, ${darkClip.width}, ${darkClip.height})`);
      saveDataUrl(path.join(args.out, "theme-dark-diff.png"), darkMetrics.diffDataUrl);
      report.scenarios.themeDarkMetrics = summarizeMetrics(darkMetrics);
      console.log("dark metrics:", JSON.stringify(report.scenarios.themeDarkMetrics));
      const darkCorner = dark.summary.cornerLight; // corner sampled from export canvas
      check(
        "A2 theme: dark export surface is #242526",
        darkCorner[0] >= 30 && darkCorner[0] <= 46 && darkCorner[1] >= 30 && darkCorner[1] <= 46 && darkCorner[2] >= 32 && darkCorner[2] <= 50,
        `corner=${JSON.stringify(darkCorner)}`,
      );
      check("A2 theme: dark pixel fidelity", darkMetrics.pctDiff24 <= 8, `pctDiff24=${darkMetrics.pctDiff24}% mean=${darkMetrics.meanAbsDiff}`);

      const lightBack = await probe("switchTheme('Pro Light')");
      check(
        "A2 theme: light export surface is #ffffff",
        lightBack.summary.cornerLight[0] >= 250 && lightBack.summary.cornerLight[1] >= 250 && lightBack.summary.cornerLight[2] >= 250,
        `corner=${JSON.stringify(lightBack.summary.cornerLight)}`,
      );

      // Trigger-time snapshot + reference screenshot, then mutate live state.
      const before = await probe("captureVisible({theme:'Pro Light'})");
      saveDataUrl(path.join(args.out, "concurrency-before-export.png"), before.dataUrl);
      const beforeShot = await cdp.send("Page.captureScreenshot", {
        format: "png",
        clip: {x: before.clip.x, y: before.clip.y, width: before.clip.width, height: before.clip.height, scale: 1},
      });
      fs.writeFileSync(path.join(args.out, "concurrency-trigger-reference.png"), Buffer.from(beforeShot.data, "base64"));

      const mutation = await probe("mutateAfterTrigger()");
      report.scenarios.mutation = mutation;
      const frozen = await probe("renderLastSnapshot()");
      saveDataUrl(path.join(args.out, "concurrency-frozen-export.png"), frozen.dataUrl);
      const isoMetrics = await probe(`compareUrls('/__artifacts/concurrency-trigger-reference.png', ${JSON.stringify(frozen.dataUrl)}, ${before.clip.width}, ${before.clip.height})`);
      saveDataUrl(path.join(args.out, "concurrency-diff.png"), isoMetrics.diffDataUrl);
      report.scenarios.concurrencyIsolation = {mutation, frozenSummary: frozen.summary, metrics: summarizeMetrics(isoMetrics)};
      console.log("concurrency isolation:", JSON.stringify(report.scenarios.concurrencyIsolation).slice(0, 800));
      const frozenText = JSON.stringify(frozen.summary.firstBody || []);
      check("A2 concurrency: frozen snapshot excludes post-trigger mutation", !frozenText.includes("MUTATED-AFTER-EXPORT"), frozenText);
      check("A2 concurrency: frozen render still matches trigger screenshot", isoMetrics.pctDiff24 <= 6, `pctDiff24=${isoMetrics.pctDiff24}%`);
    } catch (error) {
      report.scenarios.themeConcurrencyError = String(error.stack || error);
      check("A2 theme/concurrency scenario", false, String(error.message || error));
      exitCode = 1;
    }

    /* ---------- A6: zero visible rows ---------- */
    try {
      const empty = await probe("emptyScenario()");
      report.scenarios.empty = {bodyRowsFiltered: empty.bodyRowsFiltered, snapshotEmpty: empty.snapshotEmpty, headerBands: empty.headerBands};
      saveDataUrl(path.join(args.out, "empty-export.png"), empty.dataUrl);
      const emptyShot = await cdp.send("Page.captureScreenshot", {
        format: "png",
        clip: {x: empty.clip.x, y: empty.clip.y, width: empty.clip.width, height: empty.clip.height, scale: 1},
      });
      fs.writeFileSync(path.join(args.out, "empty-reference.png"), Buffer.from(emptyShot.data, "base64"));
      check("A6 empty: filter yields zero body rows", empty.bodyRowsFiltered === 0 && empty.snapshotEmpty === true, report.scenarios.empty);
      const recovered = await probe("recoverEmpty()");
      report.scenarios.emptyRecovered = recovered;
      check("A6 empty: export works again after clearing filter", recovered.recoveredBodyRows > 0, recovered);
    } catch (error) {
      report.scenarios.emptyError = String(error.stack || error);
      check("A6 empty scenario", false, String(error.message || error));
      exitCode = 1;
    }

    /* ---------- A4 + A3: 100k rows, rounds, responsiveness ---------- */
    try {
      const bigSetup = await probe(`setup(${JSON.stringify({rows: args.rows, theme: "Pro Light"})})`);
      report.scenarios.bigSetup = bigSetup;
      console.log("big setup:", JSON.stringify(bigSetup));
      check(`A4 setup: ${args.rows} rows rendered virtually`, bigSetup.bodyRows > 0 && bigSetup.rows === args.rows, bigSetup);

      const rounds = await probe(`rounds(${JSON.stringify({count: args.rounds})})`);
      report.scenarios.rounds = rounds;
      console.log(
        "rounds:",
        JSON.stringify({
          count: rounds.count,
          p50Ms: rounds.p50Ms,
          p95Ms: rounds.p95Ms,
          maxMs: rounds.maxMs,
          heapBefore: rounds.heapBefore,
          heapAfter: rounds.heapAfter,
          heapGrowthBytes: rounds.heapGrowthBytes,
          activeAfterAll: rounds.activeAfterAll,
          jobsSize: rounds.jobsSize,
        }),
      );
      check("A3 rounds: no active jobs retained", rounds.activeAfterAll === 0 && rounds.jobsSize === 0, {
        active: rounds.activeAfterAll,
        jobs: rounds.jobsSize,
      });
      check("A3 rounds: p95 export under 2000ms", rounds.p95Ms <= 2000, `p95=${rounds.p95Ms}ms max=${rounds.maxMs}ms`);
      check("A4 rounds: max export under 5000ms", rounds.maxMs <= 5000, `max=${rounds.maxMs}ms`);
      // Heap stability: after GC between rounds, ending heap should not be
      // more than ~60MB above the starting sample (viewport-only exports are
      // tiny; this catches unbounded retention).
      const growth = rounds.heapGrowthBytes ?? 0;
      check("A3 memory: heap growth across rounds bounded (<80MB)", growth < 80 * 1024 * 1024, `growth=${(growth / 1048576).toFixed(1)}MB`);

      const resp = await probe("responsiveness({chunkBands:1})");
      report.scenarios.responsiveness = resp;
      console.log("responsiveness:", JSON.stringify(resp));
      check("A4 responsiveness: export completes", resp.exportMs <= 5000, `${resp.exportMs}ms`);
      check("A4 responsiveness: no frame gap over 400ms", resp.maxFrameGapMs <= 400, `maxFrameGap=${resp.maxFrameGapMs}ms p95=${resp.p95FrameGapMs}ms`);
    } catch (error) {
      report.scenarios.perfError = String(error.stack || error);
      check("A3/A4 performance scenario", false, String(error.message || error));
      exitCode = 1;
    }

    /* ---------- A5: cancel / failure cleanup + recovery ---------- */
    try {
      const cancel = await probe("cancelScenario()");
      report.scenarios.cancel = cancel;
      console.log("cancel:", JSON.stringify(cancel));
      check("A5 cancel: job was active then cancelled", cancel.activeWhileRunning === 1 && cancel.cancelled === true, cancel);
      check("A5 cancel: registry cleaned and retry succeeds", cancel.activeAfterCancel === 0 && cancel.retryOk && cancel.activeAfterRetry === 0, cancel);

      const failure = await probe("failureScenario()");
      report.scenarios.failure = failure;
      console.log("failure:", JSON.stringify(failure));
      check("A5 failure: typed error, cleanup and recovery", Boolean(failure.errorCode) && failure.activeAfterFailure === 0 && failure.retryOk && failure.activeAfterRetry === 0, failure);
    } catch (error) {
      report.scenarios.lifecycleError = String(error.stack || error);
      check("A5 lifecycle scenario", false, String(error.message || error));
      exitCode = 1;
    }

    /* ---------- A7: second short round batch for repeatability ---------- */
    try {
      const second = await probe("rounds({count:5})");
      report.scenarios.roundsSecond = {p50Ms: second.p50Ms, p95Ms: second.p95Ms, maxMs: second.maxMs, activeAfterAll: second.activeAfterAll, jobsSize: second.jobsSize};
      check("A7 repeatability: second batch stable", second.activeAfterAll === 0 && second.jobsSize === 0 && second.p95Ms <= 2000, report.scenarios.roundsSecond);
    } catch (error) {
      report.scenarios.repeatError = String(error.stack || error);
      check("A7 repeatability scenario", false, String(error.message || error));
      exitCode = 1;
    }

    const failedChecks = report.checks.filter((c) => !c.pass);
    report.finishedAt = new Date().toISOString();
    report.summary = {total: report.checks.length, passed: report.checks.length - failedChecks.length, failed: failedChecks.length};
    fs.writeFileSync(path.join(args.out, "probe-report.json"), JSON.stringify(report, null, 2));
    console.log(`\nreport: ${path.join(args.out, "probe-report.json")}`);
    console.log(`artifacts: ${args.out}`);
    console.log(`checks: ${report.summary.passed}/${report.summary.total} passed`);
    if (failedChecks.length > 0) {
      console.log("failed checks:", failedChecks.map((c) => c.name).join("; "));
      exitCode = 1;
    }
  } finally {
    if (cdp) {
      cdp.close();
    }
    // Only terminate the browser process tree we spawned ourselves.
    try {
      execSync(`taskkill /PID ${chrome.pid} /T /F`, {stdio: "ignore"});
    } catch {
      try {
        chrome.kill();
      } catch {
        // already gone
      }
    }
    await sleep(500);
    // Chrome may briefly hold files in its profile after exit; retry removal.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.rmSync(userDataDir, {recursive: true, force: true});
        break;
      } catch {
        await sleep(500);
      }
    }
    try {
      await new Promise((resolve) => server.close(resolve));
    } catch {
      // server already closing
    }
    process.exit(exitCode);
  }
}

main().catch((error) => {
  console.error("probe runner fatal:", error);
  process.exit(2);
});
