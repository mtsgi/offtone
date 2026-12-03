// Run with Node 24 and a local Playwright installation (see docs/gapless-poc.md).
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:3000/offtone/poc/gapless/index.html" },
    output: { type: "string" },
    case: { type: "string", multiple: true },
    tracks: { type: "string", default: "3" },
    repeat: { type: "string", default: "1" },
    hidden: { type: "boolean", default: false },
    headful: { type: "boolean", default: false },
    source: { type: "string", default: "offtone.monitor" },
    chromium: { type: "string", default: "/usr/bin/chromium" },
    playwright: { type: "string", default: "playwright-core" },
  },
});
if (!options.output || !options.case?.length) {
  throw new Error("Specify --output DIR and one or more --case mode:format:seconds:curve:headroom");
}
if (options.hidden && !options.headful)
  throw new Error("--hidden requires --headful and a display");

const { chromium } = await import(options.playwright);

async function openBrowser() {
  if (!options.headful) {
    const browser = await chromium.launch({
      executablePath: options.chromium,
      ignoreDefaultArgs: [
        "--mute-audio",
        "--disable-background-timer-throttling",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
      ],
    });
    const context = await browser.newContext();
    return { browser, context, page: await context.newPage(), close: () => browser.close() };
  }

  // Playwright's default Chromium overrides kept the test page visible after a tab switch.
  const profile = await mkdtemp(join(tmpdir(), "offtone-chromium-"));
  const child = spawn(
    options.chromium,
    [
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let launchError;
  child.once("error", (error) => {
    launchError = error;
  });
  const exited = new Promise((resolve) => child.once("close", resolve));
  const close = async () => {
    child.kill("SIGTERM");
    await exited;
    await rm(profile, { recursive: true, force: true });
  };
  try {
    let port;
    for (let attempt = 0; attempt < 60 && !port; attempt++) {
      if (launchError) throw launchError;
      if (child.exitCode !== null) throw new Error(`Chromium exited with ${child.exitCode}`);
      try {
        [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        await wait(200);
      }
    }
    if (!port) throw new Error("Chromium did not open a debugging port");
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true });
    const [context] = browser.contexts();
    const [page] = context.pages();
    return { browser, context, page, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function processMetrics(cdp) {
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  const rss = await Promise.all(
    processInfo.map(async ({ id }) => {
      try {
        const status = await readFile(`/proc/${id}/status`, "utf8");
        return Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0);
      } catch (error) {
        if (error.code !== "ENOENT" && error.code !== "EACCES") throw error;
        return 0;
      }
    }),
  );
  return { processInfo, rssKiB: rss.reduce((sum, value) => sum + value, 0) };
}

function openRecording(path) {
  const destination = createWriteStream(path);
  const capture = spawn(
    "parec",
    ["--raw", `--device=${options.source}`, "--format=float32le", "--rate=48000", "--channels=2"],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  capture.stdout.pipe(destination);
  const exited = new Promise((resolve, reject) => {
    capture.on("error", reject);
    capture.on("close", (code, signal) => {
      if (code !== 0 && signal !== "SIGTERM")
        reject(new Error(`parec exited with ${code ?? signal}`));
      else resolve();
    });
  });
  const done = Promise.all([exited, finished(destination)]);
  void done.catch(() => {});
  return async () => {
    capture.kill("SIGTERM");
    await done;
  };
}

async function run(name, round) {
  const [mode, format = "flac", seconds = "0", curve = "linear", headroom = "-4"] = name.split(":");
  const basename = [
    mode,
    format,
    seconds,
    curve,
    headroom,
    options.hidden ? "hidden" : "visible",
    options.tracks,
    round,
  ].join("_");
  const { browser, context, page, close } = await openBrowser();
  try {
    const cdp = await browser.newBrowserCDPSession();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    await page.goto(options.url);
    await page.bringToFront();
    await page.locator("#mode").selectOption(mode);
    await page.locator("#format").selectOption(format);
    if (mode === "fade" || mode === "buffer") {
      await page.locator("#fade").selectOption(seconds);
      if (Number(seconds)) {
        await page.locator("#curve").selectOption(curve);
        await page.locator("#headroom").selectOption(headroom);
      }
    }
    await page.locator("#tracks").fill(options.tracks);
    await page.waitForFunction(() => !document.getElementById("start").disabled);
    const stopRecording = openRecording(join(options.output, basename + ".f32le"));
    try {
      await wait(800);
      const before = await processMetrics(cdp);
      const baseline = new Map(before.processInfo.map(({ id, cpuTime }) => [id, cpuTime]));
      const peaks = new Map();
      let rssPeakKiB = before.rssKiB;
      const started = performance.now();
      await page.locator("#start").press("Enter");
      if (options.hidden) {
        await wait(1000);
        const cover = await context.newPage();
        await cover.bringToFront();
      }
      const limit = Number(options.tracks) * 6000 * 2 + 20_000;
      while (performance.now() - started < limit) {
        const snapshot = await processMetrics(cdp);
        rssPeakKiB = Math.max(rssPeakKiB, snapshot.rssKiB);
        for (const { id, cpuTime } of snapshot.processInfo) {
          peaks.set(id, Math.max(cpuTime, peaks.get(id) ?? 0));
        }
        const state = await page.evaluate(() => window.gaplessReport?.state);
        if (state === "complete" || state === "error") break;
        await wait(400);
      }
      const wallSeconds = (performance.now() - started) / 1000;
      const cpuSeconds = [...peaks].reduce(
        (sum, [id, max]) => sum + Math.max(0, max - (baseline.get(id) ?? 0)),
        0,
      );
      const report = await page.evaluate(() => window.gaplessReport);
      const observedHidden = report.events.some(({ visibility }) => visibility === "hidden");
      await wait(400);
      await writeFile(
        join(options.output, basename + ".json"),
        JSON.stringify(
          {
            ...report,
            browserVersion: browser.version(),
            measurement: {
              requestedVisibility: options.hidden ? "hidden" : "visible",
              observedHidden,
              headless: !options.headful,
              cpuCorePercent: (100 * cpuSeconds) / wallSeconds,
              rssBaselineKiB: before.rssKiB,
              rssPeakKiB,
              pageErrors,
            },
          },
          null,
          2,
        ) + "\n",
      );
      console.log(
        basename,
        report.state,
        options.hidden ? report.events.find(({ event }) => event === "visibility") : "",
      );
      if (report.state !== "complete" || pageErrors.length || (options.hidden && !observedHidden)) {
        process.exitCode = 1;
      }
    } finally {
      await stopRecording();
    }
  } finally {
    await close();
  }
}

await mkdir(options.output, { recursive: true });
for (const entry of options.case) {
  for (let round = 1; round <= Number(options.repeat); round++) await run(entry, round);
}
