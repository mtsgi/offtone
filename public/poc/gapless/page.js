import { Playback } from "./playback.js";

const field = (id) => document.getElementById(id);
const form = field("configuration");
const status = field("status");
const formats = ["flac", "mp3", "m4a"];
const settings = ["mode", "format", "fade", "curve", "headroom", "tracks"];
const contextModes = ["decode", "fade", "buffer"];
const media = navigator.mediaSession;
const fixtureUrl = (name) => new URL(`./fixtures/${name}`, import.meta.url);

let workerScope = null;
navigator.serviceWorker
  ?.register(new URL("./poc-worker.js", import.meta.url))
  .then((registration) => {
    workerScope = new URL(registration.scope).pathname;
  })
  .catch(() => {
    // Playback in a regular tab does not require the install worker.
  });

let fixtures;
let loading;
let directory;
let playback;
let running;
let report;
let reportStart;
let position;
let paused = false;
let action = 0;
let mediaTrack = null;

function record(event, details = {}) {
  report?.events.push({
    event,
    elapsedMs: performance.now() - reportStart,
    visibility: document.visibilityState,
    ...details,
  });
}

function renderLog() {
  if (!report || document.hidden) return;
  field("summary").textContent = report.events
    .slice(-10)
    .map(
      ({ event, elapsedMs, ...details }) =>
        `${(elapsedMs / 1000).toFixed(3)} s  ${event} ${JSON.stringify(details)}`,
    )
    .join("\n");
}

function updateControls() {
  const active = Boolean(playback || paused);
  for (const id of ["previous", "pause", "next", "stop", "seek"]) field(id).disabled = !active;
  for (const id of settings) field(id).disabled = active;
  field("mark").disabled = !active;
  field("save").disabled = !report;
  field("start").disabled = active || !fixtures;
  field("directory").disabled = active;
  field("bundled").disabled = active || !directory;
  field("pause").textContent = paused ? "再開" : "一時停止";
  if (!active) {
    const fadeMode = ["fade", "buffer"].includes(field("mode").value);
    field("fade").disabled = !fadeMode;
    field("curve").disabled = !fadeMode || Number(field("fade").value) === 0;
    field("headroom").disabled = field("curve").disabled;
  }
}

function syncPosition() {
  position = playback?.position() ?? position;
  if (!position || !report) return;
  const { track, seconds } = position;
  if (!document.hidden) {
    field("position").textContent =
      `曲 ${track + 1} / ${report.config.tracks} · ${seconds.toFixed(1)} 秒`;
    if (document.activeElement !== field("seek")) field("seek").value = seconds;
  }
  if (!media || (!playback && !paused)) return;
  if (mediaTrack !== track && typeof MediaMetadata !== "undefined") {
    mediaTrack = track;
    const slot = (track % fixtures.pilots.length) + 1;
    media.metadata = new MediaMetadata({
      title: `合成音源 ${slot}（曲 ${track + 1}）`,
      artist: "offtone PoC",
      artwork: [{ src: fixtureUrl(`track-${slot}.png`).href, sizes: "192x192", type: "image/png" }],
    });
  }
  media.setPositionState?.({ duration: fixtures.seconds, position: seconds, playbackRate: 1 });
}

function clearMedia() {
  mediaTrack = null;
  if (!media) return;
  media.metadata = null;
  media.playbackState = "none";
  media.setPositionState?.();
}

async function get(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`音源の取得に失敗しました (HTTP ${response.status})`);
  return response;
}

async function loadFixtures() {
  if (playback || paused) return;
  fixtures = null;
  updateControls();
  const format = field("format").value;
  if (!formats.includes(format)) return;
  const selected = directory;
  const request = (async () => {
    const ref = await (await get(fixtureUrl("reference.json"))).json();
    const names = ref.pilots.map((_, index) => `track-${index + 1}.${format}`);
    if (selected) {
      const handles = await Promise.all(names.map((name) => selected.getFileHandle(name)));
      return {
        ...ref,
        source: "directory",
        bytes: null,
        getFile: (slot) => handles[slot].getFile(),
      };
    }
    const files = await Promise.all(
      names.map(async (name) => {
        const blob = await (await get(fixtureUrl(name))).blob();
        return new File([blob], name, { type: blob.type });
      }),
    );
    return {
      ...ref,
      source: "bundle",
      bytes: files.reduce((sum, file) => sum + file.size, 0),
      getFile: (slot) => files[slot],
    };
  })();
  loading = request;
  status.textContent = "音源を準備しています。";
  try {
    const result = await request;
    if (loading !== request) return;
    fixtures = result;
    status.textContent = selected ? "フォルダー音源を再生できます。" : "同梱音源を再生できます。";
  } catch (error) {
    if (loading === request) status.textContent = String(error);
  } finally {
    updateControls();
  }
}

function startPlayback(track, offset, command) {
  paused = false;
  position = { track, seconds: offset };
  const next = (playback = new Playback(report.config, fixtures, record));
  if (media) media.playbackState = "playing";
  status.textContent = "再生中";
  report.state = "running";
  updateControls();
  const done = next
    .run(track, offset)
    .then(() => {
      if (command !== action) return;
      report.state = "complete";
      record("complete");
      status.textContent = "計測が完了しました。";
    })
    .catch((error) => {
      if (command !== action) return;
      report.state = "error";
      record("error", { message: String(error) });
      status.textContent = String(error);
    })
    .finally(() => {
      if (command !== action) return;
      playback = null;
      running = null;
      clearMedia();
      renderLog();
      updateControls();
    });
  running = done;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!fixtures || playback || paused) return;
  const mode = field("mode").value;
  const fade = ["fade", "buffer"].includes(mode) ? Number(field("fade").value) : 0;
  const config = {
    mode,
    fade,
    format: field("format").value,
    curve: field("curve").value,
    headroom: Number(field("headroom").value),
    tracks: Number(field("tracks").value),
  };
  reportStart = performance.now();
  report = {
    version: 1,
    config,
    startedAt: new Date().toISOString(),
    browser: navigator.userAgent,
    standalone: matchMedia("(display-mode: standalone)").matches,
    workerScope,
    fixtureSource: fixtures.source,
    fixtureBytes: fixtures.bytes,
    events: [],
  };
  window.gaplessReport = report;
  record("begin", {
    context: contextModes.includes(mode),
    mediaSession: Boolean(media),
    fullscreen: document.fullscreenElement !== null,
  });
  startPlayback(0, 0, ++action);
});

async function move(type, amount = 0) {
  if (!playback && !paused) return;
  syncPosition();
  const command = ++action;
  const from = position;
  const target = {
    track: Math.max(
      0,
      Math.min(report.config.tracks - 1, from.track + (type === "skip" ? amount : 0)),
    ),
    seconds: type === "skip" ? 0 : type === "seek" ? amount : from.seconds,
  };
  record(type, target);
  playback?.stop();
  await running;
  if (command !== action) return;
  playback = null;
  running = null;
  position = target;
  if (type === "stop") {
    paused = false;
    report.state = "stopped";
    clearMedia();
    status.textContent = "終了しました。";
  } else if (type === "pause" || (paused && type !== "play")) {
    paused = true;
    report.state = "paused";
    if (media) media.playbackState = "paused";
    status.textContent = "一時停止中";
  } else {
    startPlayback(target.track, target.seconds, command);
  }
  syncPosition();
  renderLog();
  updateControls();
}

field("pause").addEventListener("click", () => void move(paused ? "play" : "pause"));
field("next").addEventListener("click", () => void move("skip", 1));
field("previous").addEventListener("click", () => void move("skip", -1));
field("seek").addEventListener("change", ({ target }) => void move("seek", Number(target.value)));
field("stop").addEventListener("click", () => void move("stop"));
field("mark").addEventListener("click", () => {
  record("mark", position ?? {});
  renderLog();
});
field("save").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "offtone-gapless.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
field("mode").addEventListener("change", () => {
  field("fade").value = field("mode").value === "fade" ? "1" : "0";
  updateControls();
});
field("fade").addEventListener("change", updateControls);
field("format").addEventListener("change", loadFixtures);
if (typeof window.showDirectoryPicker === "function") {
  field("local-source").hidden = false;
  field("directory").addEventListener("click", async () => {
    try {
      directory = await window.showDirectoryPicker({ mode: "read" });
      await loadFixtures();
    } catch (error) {
      if (error.name !== "AbortError") status.textContent = String(error);
    }
  });
  field("bundled").addEventListener("click", () => {
    directory = null;
    void loadFixtures();
  });
}

const handlers = {
  play: () => paused && void move("play"),
  pause: () => !paused && void move("pause"),
  stop: () => void move("stop"),
  nexttrack: () => void move("skip", 1),
  previoustrack: () => void move("skip", -1),
  seekto: ({ seekTime }) => {
    if (Number.isFinite(seekTime)) void move("seek", Math.max(0, Math.min(5.9, seekTime)));
  },
};
for (const [name, handler] of Object.entries(handlers)) {
  try {
    media?.setActionHandler(name, handler);
  } catch {
    // The OS and browser decide which actions they expose.
  }
}
document.addEventListener("visibilitychange", () => {
  record("visibility");
  syncPosition();
});
for (const event of ["freeze", "resume"]) document.addEventListener(event, () => record(event));
window.addEventListener("pagehide", () => {
  playback?.stop();
  clearMedia();
});
setInterval(() => {
  if (playback) syncPosition();
  if (playback || paused) renderLog();
}, 100);
void loadFixtures();
