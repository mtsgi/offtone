import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { trackId } from "../lib/catalog";
import type { Track } from "../lib/library";
import {
  PLAY_HISTORY_LIMIT,
  beginPlayAttempt,
  clearPlayHistory,
  getPlayStats,
  listPlayHistory,
  recordPlay,
} from "../lib/play-history";
import {
  addLocalDays,
  clearListeningInsights,
  formatLocalDate,
  getInsightsMeta,
  loadInsightsSnapshot,
  recordListeningTime,
  splitListeningByLocalDate,
} from "../lib/listening-insights";
import {
  buildInsightsReport,
  formatListeningDuration,
  resolvePeriodWindow,
} from "../lib/insights-report";

const rootA = "root-a";
const rootB = "root-b";

function makeTrack(
  rootId: string,
  path: string,
  metadata?: Track["metadata"],
  artworkUrl?: string,
): Track {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return {
    id: trackId(rootId, path),
    name,
    path,
    handle: {} as FileSystemFileHandle,
    metadata,
    artworkUrl,
  };
}

async function recordQualifiedPlay(rootId: string, id: string, songId: string, playedAt: number) {
  const attempt = await beginPlayAttempt(rootId);
  expect(await recordPlay(rootId, { id, trackId: songId, playedAt, attempt })).toBe(true);
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("local date splitting and formatting", () => {
  it("splits listening segments across local midnight boundaries without losing milliseconds", () => {
    const start = new Date(2026, 11, 27, 23, 55, 0).getTime();
    const end = new Date(2026, 11, 28, 0, 5, 0).getTime();
    const slices = splitListeningByLocalDate(start, end, 600_000);
    expect(slices).toEqual([
      { date: "2026-12-27", listenedMs: 300_000 },
      { date: "2026-12-28", listenedMs: 300_000 },
    ]);
  });

  it("handles uneven spans and clock rewind safely", () => {
    const start = new Date(2026, 11, 27, 23, 58, 0).getTime();
    const end = new Date(2026, 11, 28, 0, 1, 0).getTime();
    const slices = splitListeningByLocalDate(start, end, 10_001);
    expect(slices.reduce((sum, item) => sum + item.listenedMs, 0)).toBe(10_001);
    expect(slices.map((item) => item.date)).toEqual(["2026-12-27", "2026-12-28"]);

    // Clock moved backwards: attribute entire duration to end date.
    expect(splitListeningByLocalDate(end + 5000, end, 42_000)).toEqual([
      { date: "2026-12-28", listenedMs: 42_000 },
    ]);
    expect(splitListeningByLocalDate(start, end, 0)).toEqual([]);
  });

  it("formats listening durations across seconds, minutes, and hours", () => {
    expect(formatListeningDuration(0)).toBe("0分");
    expect(formatListeningDuration(15_000)).toBe("15秒");
    expect(formatListeningDuration(59_000)).toBe("59秒");
    expect(formatListeningDuration(60_000)).toBe("1分");
    expect(formatListeningDuration(3_600_000)).toBe("1時間");
    expect(formatListeningDuration(5_400_000)).toBe("1時間30分");
  });

  it("resolves local period windows for day, week, month, year, and all", () => {
    const now = new Date(2026, 11, 28, 12, 0, 0).getTime();
    expect(resolvePeriodWindow("day", now)).toMatchObject({
      startDate: "2026-12-28",
      endDate: "2026-12-28",
      chartStartDate: "2026-12-22",
      chartEndDate: "2026-12-28",
    });
    expect(resolvePeriodWindow("week", now)).toMatchObject({
      startDate: "2026-12-22",
      endDate: "2026-12-28",
    });
    expect(resolvePeriodWindow("month", now)).toMatchObject({
      startDate: "2026-11-29",
      endDate: "2026-12-28",
    });
    expect(resolvePeriodWindow("year", now)).toMatchObject({
      startDate: "2026-01-01",
      endDate: "2026-12-28",
    });
    const allWin = resolvePeriodWindow("all", now);
    expect(allWin.startDate).toBeUndefined();
    expect(allWin.endDate).toBeUndefined();
    expect(allWin.chartEndDate).toBe("2026-12-28");
  });
});

describe("IndexedDB persistence, retention, isolation, and reset separation", () => {
  it("retains long-term insights even after playHistory exceeds its 1000-entry limit", async () => {
    const song = trackId(rootA, "song.mp3");
    const base = new Date(2026, 11, 1, 10, 0, 0).getTime();
    const totalPlays = PLAY_HISTORY_LIMIT + 5;
    for (let i = 0; i < totalPlays; i++) {
      await recordQualifiedPlay(rootA, `evt-${i}`, song, base + i * 1000);
    }
    expect(await listPlayHistory(rootA)).toHaveLength(PLAY_HISTORY_LIMIT);
    const snapshot = await loadInsightsSnapshot(rootA, { includeTotals: true });
    expect(snapshot.trackTotals).toEqual([
      expect.objectContaining({ trackId: song, playCount: totalPlays, listenedMs: 0 }),
    ]);
    expect(snapshot.daily[0]?.playCount).toBe(totalPlays);
    expect(snapshot.meta.trackingStartedAt).toBe(base);
  });

  it("keeps play history deletion and insights reset independent and isolated per root", async () => {
    const songA = trackId(rootA, "a.mp3");
    const songB = trackId(rootB, "a.mp3");
    const ts = new Date(2026, 11, 28, 9, 0, 0).getTime();
    const date = formatLocalDate(ts);

    await recordQualifiedPlay(rootA, "p-a", songA, ts);
    await recordQualifiedPlay(rootB, "p-b", songB, ts);
    await recordListeningTime(rootA, [
      { trackId: songA, date, listenedMs: 120_000, recordedAt: ts },
    ]);
    await recordListeningTime(rootB, [
      { trackId: songB, date, listenedMs: 90_000, recordedAt: ts },
    ]);

    // Clearing play history preserves Insights.
    await clearPlayHistory(rootA);
    expect(await getPlayStats(rootA, songA)).toBeUndefined();
    const afterHistoryClear = await loadInsightsSnapshot(rootA, { includeTotals: true });
    expect(afterHistoryClear.trackTotals[0]).toMatchObject({
      listenedMs: 120_000,
      playCount: 1,
    });

    // Clearing Insights for rootA leaves rootB intact and preserves rootB playStats.
    const metaAfterReset = await clearListeningInsights(rootA);
    expect(metaAfterReset).toEqual({ resetGeneration: 1 });
    const clearedA = await loadInsightsSnapshot(rootA, { includeTotals: true });
    expect(clearedA.daily).toEqual([]);
    expect(clearedA.trackTotals).toEqual([]);
    expect(clearedA.meta.trackingStartedAt).toBeUndefined();

    const untouchedB = await loadInsightsSnapshot(rootB, { includeTotals: true });
    expect(untouchedB.trackTotals[0]).toMatchObject({ listenedMs: 90_000, playCount: 1 });
    expect(await getPlayStats(rootB, songB)).toMatchObject({ playCount: 1 });
  });

  it("rejects stale in-flight writes from before a reset and rolls back failed clears", async () => {
    const song = trackId(rootA, "song.mp3");
    const ts = new Date(2026, 11, 28, 10, 0, 0).getTime();
    const date = formatLocalDate(ts);
    const beforeMeta = await getInsightsMeta(rootA);
    expect(beforeMeta.resetGeneration).toBe(0);

    await recordListeningTime(
      rootA,
      [{ trackId: song, date, listenedMs: 60_000, recordedAt: ts }],
      beforeMeta.resetGeneration,
    );

    // Simulate a failing clear: transaction aborts and preserves all existing data.
    const origDelete = Reflect.get(IDBObjectStore.prototype, "delete") as IDBObjectStore["delete"];
    const spy = vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (
      this: IDBObjectStore,
      key,
    ) {
      if (this.name === "listeningTrackTotals") {
        throw new DOMException("Failed", "UnknownError");
      }
      return origDelete.call(this, key);
    });
    await expect(clearListeningInsights(rootA)).rejects.toThrow();
    spy.mockRestore();

    const preserved = await loadInsightsSnapshot(rootA, { includeTotals: true });
    expect(preserved.daily).toHaveLength(1);
    expect(preserved.trackTotals[0]?.listenedMs).toBe(60_000);
    expect(preserved.meta.resetGeneration).toBe(0);

    // Perform real reset, then verify a late write with old generation is rejected.
    await clearListeningInsights(rootA);
    const lateRecorded = await recordListeningTime(
      rootA,
      [{ trackId: song, date, listenedMs: 30_000, recordedAt: ts + 1000 }],
      beforeMeta.resetGeneration,
    );
    expect(lateRecorded).toBe(false);
    const afterLate = await loadInsightsSnapshot(rootA, { includeTotals: true });
    expect(afterLate.daily).toEqual([]);
    expect(afterLate.trackTotals).toEqual([]);
  });

  it("trims oldest daily track rows past retention limits while keeping daily summaries and all-time totals", async () => {
    const t1 = trackId(rootA, "1.mp3");
    const t2 = trackId(rootA, "2.mp3");
    const base = new Date(2026, 11, 20, 12, 0, 0).getTime();
    const d1 = formatLocalDate(base);
    const d2 = addLocalDays(d1, 1);
    const d3 = addLocalDays(d1, 2);

    await recordListeningTime(
      rootA,
      [
        { trackId: t1, date: d1, listenedMs: 10_000, recordedAt: base },
        { trackId: t2, date: d1, listenedMs: 20_000, recordedAt: base },
      ],
      undefined,
      { maxEntries: 3, maxDays: 30 },
    );
    await recordListeningTime(
      rootA,
      [{ trackId: t1, date: d2, listenedMs: 15_000, recordedAt: base + 86_400_000 }],
      undefined,
      { maxEntries: 3, maxDays: 30 },
    );
    await recordListeningTime(
      rootA,
      [{ trackId: t2, date: d3, listenedMs: 25_000, recordedAt: base + 2 * 86_400_000 }],
      undefined,
      { maxEntries: 3, maxDays: 30 },
    );

    const detailed = await loadInsightsSnapshot(rootA, { startDate: d1, endDate: d3 });
    expect(detailed.dailyTracks.map((row) => row.date)).toEqual([d2, d3]);
    expect(detailed.meta.detailedSince).toBe(d2);
    // Daily summaries remain untouched for all 3 days.
    expect(detailed.daily.map((row) => row.date)).toEqual([d1, d2, d3]);

    // All-time totals remain complete across trimmed days.
    const totals = await loadInsightsSnapshot(rootA, { includeTotals: true });
    expect(totals.trackTotals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ trackId: t1, listenedMs: 25_000 }),
        expect.objectContaining({ trackId: t2, listenedMs: 45_000 }),
      ]),
    );
  });
});

describe("buildInsightsReport aggregation", () => {
  it("computes KPIs, rankings, missing/untagged notes, and supports metadata/folder album grouping", async () => {
    const now = new Date(2026, 11, 28, 15, 0, 0).getTime();
    const today = formatLocalDate(now);
    const yesterday = addLocalDays(today, -1);

    const song1 = makeTrack(rootA, "dir1/a.mp3", {
      title: "Alpha",
      artist: "Artist One",
      album: "Shared Album",
    });
    const song2 = makeTrack(rootA, "dir2/b.mp3", {
      title: "Beta",
      artist: "Artist One",
      album: "Shared Album",
    });
    const untagged = makeTrack(rootA, "misc/plain.mp3");
    const missingId = trackId(rootA, "deleted/gone.mp3");

    await recordListeningTime(rootA, [
      { trackId: song1.id!, date: today, listenedMs: 180_000, recordedAt: now },
      { trackId: song2.id!, date: yesterday, listenedMs: 120_000, recordedAt: now - 86_400_000 },
      { trackId: untagged.id!, date: today, listenedMs: 60_000, recordedAt: now },
      { trackId: missingId, date: today, listenedMs: 90_000, recordedAt: now },
    ]);
    await recordQualifiedPlay(rootA, "play-1", song1.id!, now);
    await recordQualifiedPlay(rootA, "play-2", missingId, now);

    const win = resolvePeriodWindow("week", now);
    const snapshot = await loadInsightsSnapshot(rootA, {
      startDate: win.chartStartDate,
      endDate: win.chartEndDate,
    });

    const metadataReport = buildInsightsReport(snapshot, "week", [song1, song2, untagged], {
      albumGrouping: "metadata",
      nowMs: now,
    });
    expect(metadataReport.hasData).toBe(true);
    expect(metadataReport.totalListenedMs).toBe(450_000);
    expect(metadataReport.totalPlayCount).toBe(2);
    expect(metadataReport.uniqueTrackCount).toBe(4);
    expect(metadataReport.activeDays).toBe(2);
    expect(metadataReport.missingTrackCount).toBe(1);
    expect(metadataReport.missingListenedMs).toBe(90_000);
    expect(metadataReport.untaggedAlbumTrackCount).toBe(1);
    expect(metadataReport.tracks.map((item) => item.title)).toEqual([
      "Alpha",
      "Beta",
      "gone",
      "plain",
    ]);
    expect(metadataReport.tracks[2]?.missingPath).toBe("deleted/gone.mp3");
    expect(metadataReport.artists[0]).toMatchObject({
      name: "Artist One",
      listenedMs: 300_000,
      trackCount: 2,
    });
    expect(metadataReport.albums).toHaveLength(1);
    expect(metadataReport.albums[0]).toMatchObject({
      name: "Shared Album",
      listenedMs: 300_000,
    });

    // Under folder grouping, dir1 and dir2 become distinct albums.
    const folderReport = buildInsightsReport(snapshot, "week", [song1, song2, untagged], {
      albumGrouping: "folder",
      nowMs: now,
    });
    expect(folderReport.albums).toHaveLength(2);
    expect(folderReport.albums[0]?.listenedMs).toBe(180_000);
    expect(folderReport.albums[1]?.listenedMs).toBe(120_000);
  });

  it("handles 5,000 tracks and a full year of daily summaries efficiently", () => {
    const now = new Date(2026, 11, 28, 12, 0, 0).getTime();
    const today = formatLocalDate(now);
    const tracks: Track[] = [];
    const trackTotals = [];
    for (let i = 0; i < 5000; i++) {
      const t = makeTrack(rootA, `artist-${i % 100}/album-${i % 250}/track-${i}.mp3`, {
        title: `Track ${i}`,
        artist: `Artist ${i % 100}`,
        album: `Album ${i % 250}`,
      });
      tracks.push(t);
      trackTotals.push({
        trackId: t.id!,
        rootId: rootA,
        listenedMs: ((i % 60) + 1) * 1000,
        playCount: (i % 10) + 1,
        lastPlayedAt: now - i * 1000,
      });
    }
    const daily = [];
    for (let d = 0; d < 365; d++) {
      daily.push({
        rootId: rootA,
        date: addLocalDays(today, -d),
        listenedMs: 1_800_000,
        playCount: 10,
        trackCount: 8,
        updatedAt: now,
      });
    }

    const started = performance.now();
    const report = buildInsightsReport(
      {
        meta: { resetGeneration: 0, trackingStartedAt: now - 365 * 86_400_000 },
        daily,
        dailyTracks: [],
        trackTotals,
      },
      "all",
      tracks,
      { nowMs: now },
    );
    const elapsed = performance.now() - started;
    expect(report.uniqueTrackCount).toBe(5000);
    expect(report.artists).toHaveLength(100);
    expect(report.albums).toHaveLength(500);
    expect(report.heatmapWeeks).toHaveLength(16);
    expect(elapsed).toBeLessThan(2000);
  });
});
