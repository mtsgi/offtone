import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { createPinia, disposePinia } from "pinia";
import { trackId } from "../lib/catalog";
import type { Track } from "../lib/library";
import {
  PLAY_HISTORY_LIMIT,
  clearPlayHistory,
  getPlayStats,
  listPlayHistory,
  listPlayStats,
  recordPlay,
} from "../lib/play-history";
import { usePlayHistoryStore } from "../stores/play-history";

const root = "music";
const otherRoot = "other";
const song = trackId(root, "song.mp3");
const otherSong = trackId(otherRoot, "song.mp3");

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("bounds history per root and keeps cumulative statistics and idempotency after eviction", async () => {
  const oldest = { id: "oldest-a", trackId: song, playedAt: 10 };
  await recordPlay(root, oldest);
  await recordPlay(root, { ...oldest, id: "oldest-b" });
  await recordPlay(otherRoot, { id: "other", trackId: otherSong, playedAt: 10 });
  for (let i = 1; i < PLAY_HISTORY_LIMIT; i++) {
    await recordPlay(root, { id: `play-${i}`, trackId: song, playedAt: 10 + i });
  }

  const events = await listPlayHistory(root);
  expect(events).toHaveLength(PLAY_HISTORY_LIMIT);
  expect(events[PLAY_HISTORY_LIMIT - 1]?.id).toBe("oldest-b");
  expect(await recordPlay(root, oldest)).toBe(false);
  expect(await recordPlay(root, { ...oldest, id: "late", playedAt: 9 })).toBe(false);
  expect(await getPlayStats(root, song)).toMatchObject({ playCount: PLAY_HISTORY_LIMIT + 1 });
  expect(await listPlayHistory(otherRoot)).toHaveLength(1);
});

it("rejects late records for cleared attempts across independent writers", async () => {
  const before = { id: "before", trackId: song, startedAt: 100, playedAt: 120 };
  const delayed = { ...before, id: "delayed", playedAt: 160 };
  await recordPlay(otherRoot, { ...before, id: "other", trackId: otherSong });
  vi.spyOn(Date, "now").mockReturnValue(130);
  await Promise.all([recordPlay(root, before), clearPlayHistory(root), recordPlay(root, delayed)]);

  expect(await listPlayStats(root)).toEqual([]);
  expect(await listPlayHistory(root)).toEqual([]);
  expect(await recordPlay(root, before)).toBe(false);
  expect(await recordPlay(root, delayed)).toBe(false);
  expect(await recordPlay(root, { ...delayed, id: "new", startedAt: 131 })).toBe(true);
  expect(await getPlayStats(root, song)).toMatchObject({ playCount: 1, lastPlayedAt: 160 });
  expect(await getPlayStats(otherRoot, otherSong)).toMatchObject({ playCount: 1 });
});

it("keeps sorting stable when play count and last played time match", async () => {
  for (const path of ["a.mp3", "c.mp3", "b.mp3"]) {
    await recordPlay(root, { id: path, trackId: trackId(root, path), playedAt: 100 });
  }
  const expected = ["c.mp3", "b.mp3", "a.mp3"].map((path) => trackId(root, path));
  for (const order of ["recent", "most-played"] as const) {
    expect((await listPlayStats(root, order)).map((stats) => stats.trackId)).toEqual(expected);
  }
});

it("invalidates active attempts on clear and exposes write failures separately", async () => {
  const pinia = createPinia();
  const history = usePlayHistoryStore(pinia);
  const path = "song.mp3";
  const track = { id: song, path, name: path } as Track;
  const now = vi.spyOn(Date, "now").mockReturnValue(100);
  expect(history.beginAttempt(otherRoot, track)).toBeUndefined();
  expect(history.beginAttempt(root, { ...track, id: undefined })).toBeUndefined();
  const oldAttempt = history.beginAttempt(root, track)!;
  now.mockReturnValue(200);
  const clearing = history.clear(root);
  expect(history.beginAttempt(root, track)).toBeUndefined();
  await clearing;
  oldAttempt();
  expect(await listPlayHistory(root)).toEqual([]);

  now.mockReturnValue(300);
  const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
    throw new DOMException("Failed", "UnknownError");
  });
  history.beginAttempt(root, track)!();
  await vi.waitFor(() => expect(history.errors.get(root)).toMatch("保存できませんでした"));
  open.mockRestore();
  history.beginAttempt(root, track)!();
  await vi.waitFor(() => expect(history.revisions.get(root)).toBe(2));
  expect(history.errors.get(root)).toBeUndefined();
  expect(await getPlayStats(root, song)).toMatchObject({ playCount: 1 });
  disposePinia(pinia);
});
