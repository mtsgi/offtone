import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { createPinia, disposePinia } from "pinia";
import { trackId } from "../lib/catalog";
import type { Track } from "../lib/library";
import {
  PLAY_HISTORY_LIMIT,
  beginPlayAttempt,
  clearPlayHistory,
  getPlayStats,
  listPlayHistory,
  listPlayStats,
  recordPlay,
} from "../lib/play-history";
import { usePlayHistoryStore } from "../stores/play-history";

const root = "music";
const otherRoot = "other";
const path = "song.mp3";
const song = trackId(root, path);
const otherSong = trackId(otherRoot, path);
const track = { id: song, path, name: path } as Track;
let pinia: ReturnType<typeof createPinia>;

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  pinia = createPinia();
});
afterEach(() => {
  disposePinia(pinia);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function record(rootId: string, id: string, trackId: string, playedAt: number) {
  const event = { id, trackId, playedAt, attempt: await beginPlayAttempt(rootId) };
  expect(await recordPlay(rootId, event)).toBe(true);
  return event;
}

it("bounds history per root and deduplicates evicted attempts even when the clock moves back", async () => {
  const pending = await beginPlayAttempt(root);
  const oldest = await record(root, "oldest-a", song, 10);
  const retained = await record(root, "oldest-b", song, 10);
  await record(otherRoot, "other", otherSong, 10);
  for (let i = 1; i < PLAY_HISTORY_LIMIT; i++) {
    await record(root, `play-${i}`, song, 10 + i);
  }

  const events = await listPlayHistory(root);
  expect(events).toHaveLength(PLAY_HISTORY_LIMIT);
  expect(events[PLAY_HISTORY_LIMIT - 1]?.id).toBe(retained.id);
  expect(await recordPlay(root, oldest)).toBe(false);
  expect(await recordPlay(root, { ...oldest, id: "late", playedAt: 2000, attempt: pending })).toBe(
    false,
  );

  const afterClockChange = await record(root, "after-clock-change", song, 1);
  expect(await recordPlay(root, afterClockChange)).toBe(false);
  expect(await recordPlay(root, { ...afterClockChange, id: "another-id" })).toBe(false);
  expect(await getPlayStats(root, song)).toMatchObject({ playCount: PLAY_HISTORY_LIMIT + 2 });
  const ids = (await listPlayHistory(root)).map(({ id }) => id);
  expect(ids).toHaveLength(PLAY_HISTORY_LIMIT);
  expect(ids).toContain(afterClockChange.id);
  expect(ids).not.toContain(retained.id);
  expect(await listPlayHistory(otherRoot)).toHaveLength(1);
});

it("rejects late records for cleared attempts across independent writers and accepts a rewound clock", async () => {
  const before = {
    id: "before",
    trackId: song,
    playedAt: 120,
    attempt: await beginPlayAttempt(root),
  };
  const delayed = {
    ...before,
    id: "delayed",
    playedAt: 160,
    attempt: await beginPlayAttempt(root),
  };
  await record(otherRoot, "other", otherSong, 120);
  await Promise.all([recordPlay(root, before), clearPlayHistory(root), recordPlay(root, delayed)]);

  expect(await listPlayStats(root)).toEqual([]);
  expect(await listPlayHistory(root)).toEqual([]);
  expect(await recordPlay(root, before)).toBe(false);
  expect(await recordPlay(root, delayed)).toBe(false);
  const fresh = await record(root, "new", song, 10);
  expect(await recordPlay(root, fresh)).toBe(false);
  expect(await getPlayStats(root, song)).toMatchObject({ playCount: 1, lastPlayedAt: 10 });
  expect(await getPlayStats(otherRoot, otherSong)).toMatchObject({ playCount: 1 });
});

it("keeps sorting stable when play count and last played time match", async () => {
  for (const path of ["a.mp3", "c.mp3", "b.mp3"]) {
    await record(root, path, trackId(root, path), 100);
  }
  const expected = ["c.mp3", "b.mp3", "a.mp3"].map((path) => trackId(root, path));
  for (const order of ["recent", "most-played"] as const) {
    expect((await listPlayStats(root, order)).map((stats) => stats.trackId)).toEqual(expected);
  }
});

it("discards only pre-clear attempts on success and reports reservation failures separately", async () => {
  const history = usePlayHistoryStore(pinia);
  const now = vi.spyOn(Date, "now").mockReturnValue(100);
  expect(history.beginAttempt(otherRoot, track)).toBeUndefined();
  expect(history.beginAttempt(root, { ...track, id: undefined })).toBeUndefined();
  const oldAttempt = history.beginAttempt(root, track)!;
  const clearing = history.clear(root);
  const freshAttempt = history.beginAttempt(root, track)!;
  now.mockReturnValue(10);
  oldAttempt();
  freshAttempt();
  await clearing;
  await history.flush();
  expect(await getPlayStats(root, song)).toMatchObject({ playCount: 1, lastPlayedAt: 10 });

  const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
    throw new DOMException("Failed", "UnknownError");
  });
  history.beginAttempt(root, track)!();
  await history.flush();
  expect(history.errors.get(root)).toMatch("保存できませんでした");
  open.mockRestore();
  history.beginAttempt(root, track)!();
  await history.flush();
  expect(history.errors.get(root)).toBeUndefined();
  expect(await getPlayStats(root, song)).toMatchObject({ playCount: 2 });
});

it("preserves history and attempts before and during a failed clear", async () => {
  const history = usePlayHistoryStore(pinia);
  await record(root, "existing", song, 100);
  const before = history.beginAttempt(root, track)!;
  const remove = Reflect.get(IDBObjectStore.prototype, "delete") as IDBObjectStore["delete"];
  const failure = vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (
    this: IDBObjectStore,
    key,
  ) {
    if (this.name === "playStats") throw new DOMException("Failed", "UnknownError");
    return remove.call(this, key);
  });
  const clearing = history.clear(root);
  expect(history.clearing.has(root)).toBe(true);
  const during = history.beginAttempt(root, track)!;
  before();
  during();
  await clearing;
  failure.mockRestore();
  await history.flush();

  expect(history.clearing.has(root)).toBe(false);
  expect(history.clearErrors.get(root)).toMatch("削除できませんでした");
  expect(history.errors.get(root)).toBeUndefined();
  expect(history.revisions.get(root)).toBe(2);
  expect(await getPlayStats(root, song)).toMatchObject({ playCount: 3 });
  expect((await listPlayHistory(root)).map(({ id }) => id)).toContain("existing");

  await history.clear(root);
  expect(history.clearErrors.get(root)).toBeUndefined();
  expect(await listPlayHistory(root)).toEqual([]);
});

it.each(["recent", "most-played"] as const)(
  "continues the %s index across equal keys without losing rows",
  async (order) => {
    for (const name of ["a", "b", "c", "d"]) await record(root, name, trackId(root, name), 10);
    await record(root, "later", trackId(root, "a"), 12);
    const first = await listPlayStats(root, order, 2);
    const next = await listPlayStats(root, order, 2, first[1]);
    expect([...first, ...next]).toEqual(await listPlayStats(root, order));
    expect(await listPlayStats(root, order, 2, next[1])).toEqual([]);
  },
);
