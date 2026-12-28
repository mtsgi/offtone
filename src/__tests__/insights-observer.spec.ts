import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { createPinia, disposePinia } from "pinia";
import { trackId } from "../lib/catalog";
import type { Track } from "../lib/library";
import { loadInsightsSnapshot } from "../lib/listening-insights";
import {
  observePlaybackHistory,
  type ListeningFlushSegment,
} from "../lib/playback-history-observer";
import { createPlayer } from "../lib/player";
import { useInsightsStore } from "../stores/insights";

function createFakeAudio(duration = 240) {
  const audio = document.createElement("audio");
  let position = 0;
  let paused = true;
  let seeking = false;
  let ended = false;
  let playbackRate = 1;
  let error: MediaError | null = null;
  const emit = (event: string) => audio.dispatchEvent(new Event(event));

  Object.defineProperties(audio, {
    duration: { get: () => duration, configurable: true },
    readyState: { value: HTMLMediaElement.HAVE_ENOUGH_DATA, configurable: true },
    paused: { get: () => paused, configurable: true },
    seeking: { get: () => seeking, configurable: true },
    ended: { get: () => ended, configurable: true },
    error: { get: () => error, configurable: true },
    playbackRate: {
      get: () => playbackRate,
      set(value: number) {
        playbackRate = value;
        emit("ratechange");
      },
      configurable: true,
    },
    currentTime: {
      get: () => position,
      set(value: number) {
        seeking = true;
        position = value;
        emit("seeking");
        seeking = false;
        emit("seeked");
      },
      configurable: true,
    },
  });

  audio.play = vi.fn(async () => {
    paused = false;
    emit("play");
    emit("playing");
  });
  audio.pause = vi.fn(() => {
    paused = true;
    emit("pause");
  });
  audio.load = vi.fn(() => {
    position = 0;
    ended = false;
    error = null;
  });

  return {
    audio,
    emit,
    setPosition: (to: number, event = "timeupdate") => {
      position = to;
      emit(event);
    },
    end: () => {
      ended = true;
      paused = true;
      emit("ended");
    },
    fail: () => {
      error = { code: 3, message: "Decode failure" } as MediaError;
      emit("error");
    },
  };
}

function makeTrack(path: string, rootId = "root-1"): Track {
  return {
    id: trackId(rootId, path),
    path,
    name: path,
    handle: {
      getFile: vi.fn().mockResolvedValue(new File(["audio"], path)),
    } as unknown as FileSystemFileHandle,
  };
}

const players: ReturnType<typeof createPlayer>[] = [];
let pinia: ReturnType<typeof createPinia>;

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn().mockReturnValue("blob:song"),
      revokeObjectURL: vi.fn(),
    }),
  );
  pinia = createPinia();
});

afterEach(() => {
  for (const player of players.splice(0)) player.dispose();
  disposePinia(pinia);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("observePlaybackHistory listening time tracking", () => {
  it("continues measuring after 30s qualification, excludes pause/seek, and applies playbackRate", async () => {
    const fake = createFakeAudio(240);
    let clock = new Date(2026, 11, 28, 12, 0, 0).getTime();
    const qualified = vi.fn();
    const flushes: ListeningFlushSegment[][] = [];

    const observer = observePlaybackHistory(
      fake.audio,
      () => ({
        qualify: qualified,
        onListening: (segments) => flushes.push(segments),
      }),
      { flushThresholdMs: 30_000, pauseFlushMinMs: 1_000, now: () => clock },
    );

    observer.start(makeTrack("song.mp3"));
    await fake.audio.play();

    // Play 0 -> 20s at 1x (no flush yet: < 30s)
    clock += 20_000;
    fake.setPosition(20);
    expect(qualified).not.toHaveBeenCalled();
    expect(flushes).toHaveLength(0);

    // Seek forward 20 -> 100s (80s skipped must NOT be counted)
    observer.suspendForSeek();
    fake.audio.currentTime = 100;

    // Play 100 -> 120s at 1x -> total 40s >= 30s qualifies & triggers periodic flush
    clock += 20_000;
    fake.setPosition(120);
    expect(qualified).toHaveBeenCalledOnce();
    expect(flushes).toHaveLength(1);
    expect(flushes[0]!.reduce((sum, s) => sum + s.listenedMs, 0)).toBe(40_000);

    // Continue after qualification at 2x speed: media 120 -> 160s = 20s real listening time
    fake.audio.playbackRate = 2;
    clock += 20_000;
    fake.setPosition(160);

    // Pause flushes buffered 20s and paused interval is ignored
    fake.audio.pause();
    expect(flushes).toHaveLength(2);
    expect(flushes[1]!.reduce((sum, s) => sum + s.listenedMs, 0)).toBe(20_000);

    clock += 60_000;
    fake.setPosition(170); // ignored while paused
    expect(flushes).toHaveLength(2);

    // Resume at 2x, play 170 -> 190s (10s real time), then end
    await fake.audio.play();
    clock += 10_000;
    fake.setPosition(190);
    fake.end();
    expect(flushes).toHaveLength(3);
    expect(flushes[2]!.reduce((sum, s) => sum + s.listenedMs, 0)).toBe(10_000);
    expect(qualified).toHaveBeenCalledOnce();

    observer.dispose();
  });

  it("carries listening measurement cleanly across audio element replacement and output suspension", async () => {
    const first = createFakeAudio(200);
    const second = createFakeAudio(200);
    const flushes: ListeningFlushSegment[][] = [];

    const observer = observePlaybackHistory(
      first.audio,
      () => ({
        onListening: (segments) => flushes.push(segments),
      }),
      { flushThresholdMs: 30_000 },
    );

    observer.start(makeTrack("route.mp3"));
    await first.audio.play();
    first.setPosition(12);

    // AudioContext interrupted: time while unavailable must not count
    observer.setOutputAvailable(false);
    first.setPosition(25);
    observer.setOutputAvailable(true);
    first.setPosition(35); // +10s (total 22s)

    // Switch back to native HTMLAudioElement
    observer.replaceAudio(second.audio);
    second.audio.currentTime = 35;
    await second.audio.play();
    second.setPosition(45); // +10s (total 32s >= 30s -> flush)

    expect(flushes).toHaveLength(1);
    expect(flushes[0]!.reduce((sum, s) => sum + s.listenedMs, 0)).toBe(32_000);
    observer.dispose();
  });

  it("flushes listening deltas through createPlayer on repeat-one, background hide, and refreshPosition", async () => {
    const fake = createFakeAudio(100);
    const flushes: Array<{ path: string; ms: number }> = [];
    const qualified = vi.fn();

    const player = createPlayer(fake.audio, (track) => ({
      qualify: () => qualified(track.path),
      onListening: (segments) =>
        flushes.push({
          path: track.path,
          ms: segments.reduce((sum, s) => sum + s.listenedMs, 0),
        }),
    }));
    players.push(player);

    const song = makeTrack("repeat.mp3");
    player.setTracks([song]);
    player.setRepeat("one");
    await player.playAt(0);

    fake.setPosition(15);
    // Simulate moving to background -> triggers flush
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    expect(flushes).toEqual([{ path: "repeat.mp3", ms: 15_000 }]);

    // Finish track and repeat
    fake.setPosition(100, "progress");
    fake.end();
    await vi.waitFor(() => expect(player.getState().playing).toBe(true));
    expect(qualified).toHaveBeenCalledOnce();
    expect(flushes).toEqual([
      { path: "repeat.mp3", ms: 15_000 },
      { path: "repeat.mp3", ms: 85_000 },
    ]);

    // Second loop: refreshPosition flushes before unload/root switch
    fake.setPosition(12);
    player.refreshPosition();
    expect(flushes).toHaveLength(3);
    expect(flushes[2]).toEqual({ path: "repeat.mp3", ms: 12_000 });
  });
});

describe("useInsightsStore queueing, retries, and reset race protection", () => {
  it("retries buffered listening deltas after transient IDB errors and discards pre-reset flushes", async () => {
    const insights = useInsightsStore(pinia);
    const rootId = "root-store";
    const song = makeTrack("track.mp3", rootId);
    const ts = new Date(2026, 11, 28, 14, 0, 0).getTime();

    const onListening = insights.beginSession(rootId, song)!;
    expect(onListening).toBeDefined();
    // Wait for session generation reservation before injecting a write failure.
    await insights.flush();

    // First write fails because IndexedDB open fails once.
    const openSpy = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new DOMException("Temporary error", "UnknownError");
    });
    onListening([{ startMs: ts - 10_000, endMs: ts, listenedMs: 10_000 }]);
    await insights.flush();
    expect(insights.errors.get(rootId)).toMatch("保存できませんでした");
    openSpy.mockRestore();

    // Second flush succeeds and merges the previously failed 10s delta.
    onListening([{ startMs: ts, endMs: ts + 15_000, listenedMs: 15_000 }]);
    await insights.flush();
    expect(insights.errors.get(rootId)).toBeUndefined();

    const afterRetry = await loadInsightsSnapshot(rootId, { includeTotals: true });
    expect(afterRetry.trackTotals[0]?.listenedMs).toBe(25_000);

    // Reset invalidates the earlier session so a late flush from it is dropped.
    await insights.clear(rootId);
    onListening([{ startMs: ts + 15_000, endMs: ts + 30_000, listenedMs: 15_000 }]);
    await insights.flush();

    const afterClear = await loadInsightsSnapshot(rootId, { includeTotals: true });
    expect(afterClear.trackTotals).toEqual([]);
    expect(afterClear.daily).toEqual([]);
  });
});
