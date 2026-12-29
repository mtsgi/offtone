import type { TrackId } from "./catalog";
import type { Track } from "./library";
import {
  UNKNOWN_ARTIST,
  buildCatalog,
  trackArtist,
  trackTitle,
  type Album,
  type AlbumGrouping,
  type Artist,
} from "./music-catalog";
import {
  addLocalDays,
  formatLocalDate,
  parseLocalDate,
  type DailyListeningSummary,
  type InsightsMeta,
  type InsightsSnapshot,
} from "./listening-insights";

export type InsightsPeriod = "day" | "week" | "month" | "year" | "all";

export interface PeriodWindow {
  period: InsightsPeriod;
  /** Inclusive start date (YYYY-MM-DD) for bounded periods, undefined for "all". */
  startDate?: string;
  /** Inclusive end date (YYYY-MM-DD) for bounded periods, undefined for "all". */
  endDate?: string;
  /** Dates fetched for charting (e.g. "day" displays a 7-day chart highlighting today). */
  chartStartDate?: string;
  chartEndDate: string;
  label: string;
}

export interface InsightsChartPoint {
  key: string;
  label: string;
  shortLabel: string;
  listenedMs: number;
  playCount: number;
  trackCount: number;
  highlighted?: boolean;
}

export interface InsightsHeatmapCell {
  date: string;
  label: string;
  listenedMs: number;
  playCount: number;
  level: 0 | 1 | 2 | 3 | 4;
  inRange: boolean;
}

export interface RankedTrackItem {
  trackId: TrackId;
  title: string;
  artist: string;
  artworkUrl?: string;
  track?: Track;
  missingPath?: string;
  listenedMs: number;
  playCount: number;
  lastPlayedAt: number;
  share: number;
}

export interface RankedGroupItem {
  key: string;
  name: string;
  subtitle?: string;
  artworkUrl?: string;
  listenedMs: number;
  playCount: number;
  trackCount: number;
  lastPlayedAt: number;
  share: number;
}

export interface InsightsReport {
  period: InsightsPeriod;
  window: PeriodWindow;
  meta: InsightsMeta;
  hasData: boolean;
  totalListenedMs: number;
  totalPlayCount: number;
  uniqueTrackCount: number;
  activeDays: number;
  chartMode: "bars" | "heatmap";
  chartPoints: InsightsChartPoint[];
  heatmapWeeks: InsightsHeatmapCell[][];
  tracks: RankedTrackItem[];
  artists: RankedGroupItem[];
  albums: RankedGroupItem[];
  missingTrackCount: number;
  missingListenedMs: number;
  untaggedAlbumTrackCount: number;
  detailedTruncated: boolean;
}

export const INSIGHTS_PERIODS: ReadonlyArray<{ value: InsightsPeriod; label: string }> = [
  { value: "day", label: "今日" },
  { value: "week", label: "過去7日" },
  { value: "month", label: "過去30日" },
  { value: "year", label: "今年" },
  { value: "all", label: "全期間" },
];

const SHORT_DATE_FORMAT = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric" });
const FULL_DATE_FORMAT = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
});
const MONTH_FORMAT = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "short" });

export function formatShortLocalDate(dateString: string): string {
  const date = parseLocalDate(dateString);
  return date ? SHORT_DATE_FORMAT.format(date) : dateString;
}

export function formatFullLocalDate(dateString: string): string {
  const date = parseLocalDate(dateString);
  return date ? FULL_DATE_FORMAT.format(date) : dateString;
}

/** Format an accumulated listening duration in natural Japanese units. */
export function formatListeningDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0分";
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${Math.max(1, totalSeconds)}秒`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${totalMinutes}分`;
  if (minutes === 0) return `${hours}時間`;
  return `${hours}時間${minutes}分`;
}

/** Resolve the inclusive local date bounds for each Insights period selector. */
export function resolvePeriodWindow(period: InsightsPeriod, nowMs = Date.now()): PeriodWindow {
  const today = formatLocalDate(nowMs);
  if (period === "day") {
    return {
      period,
      startDate: today,
      endDate: today,
      chartStartDate: addLocalDays(today, -6),
      chartEndDate: today,
      label: formatFullLocalDate(today),
    };
  }
  if (period === "week") {
    const startDate = addLocalDays(today, -6);
    return {
      period,
      startDate,
      endDate: today,
      chartStartDate: startDate,
      chartEndDate: today,
      label: `${formatFullLocalDate(startDate)} 〜 ${formatFullLocalDate(today)}`,
    };
  }
  if (period === "month") {
    const startDate = addLocalDays(today, -29);
    return {
      period,
      startDate,
      endDate: today,
      chartStartDate: startDate,
      chartEndDate: today,
      label: `${formatFullLocalDate(startDate)} 〜 ${formatFullLocalDate(today)}`,
    };
  }
  if (period === "year") {
    const year = new Date(nowMs).getFullYear();
    const startDate = `${String(year).padStart(4, "0")}-01-01`;
    return {
      period,
      startDate,
      endDate: today,
      chartStartDate: startDate,
      chartEndDate: today,
      label: `${year}年（${formatShortLocalDate(startDate)} 〜 ${formatShortLocalDate(today)}）`,
    };
  }
  return {
    period: "all",
    chartEndDate: today,
    label: "記録開始以降すべて",
  };
}

function extractPathFromTrackId(id: TrackId): string {
  try {
    const parts: unknown = JSON.parse(id);
    if (Array.isArray(parts) && typeof parts[1] === "string") return parts[1];
  } catch {
    // Fallback to raw ID.
  }
  return id;
}

function basenameWithoutExtension(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.replace(/\.[^.]+$/, "") || path;
}

interface AggregatedTrackRow {
  trackId: TrackId;
  listenedMs: number;
  playCount: number;
  lastPlayedAt: number;
}

function compareRanked<T extends { listenedMs: number; playCount: number; lastPlayedAt: number }>(
  a: T,
  b: T,
  keyA: string,
  keyB: string,
): number {
  if (b.listenedMs !== a.listenedMs) return b.listenedMs - a.listenedMs;
  if (b.playCount !== a.playCount) return b.playCount - a.playCount;
  if (b.lastPlayedAt !== a.lastPlayedAt) return b.lastPlayedAt - a.lastPlayedAt;
  return keyA.localeCompare(keyB);
}

function buildDailyBars(
  startDate: string,
  endDate: string,
  byDate: Map<string, DailyListeningSummary>,
  highlightDate?: string,
): InsightsChartPoint[] {
  const points: InsightsChartPoint[] = [];
  let cursor = startDate;
  for (let guard = 0; guard < 62 && cursor <= endDate; guard++) {
    const row = byDate.get(cursor);
    points.push({
      key: cursor,
      label: formatFullLocalDate(cursor),
      shortLabel: formatShortLocalDate(cursor),
      listenedMs: row?.listenedMs ?? 0,
      playCount: row?.playCount ?? 0,
      trackCount: row?.trackCount ?? 0,
      highlighted: highlightDate === cursor,
    });
    cursor = addLocalDays(cursor, 1);
  }
  return points;
}

function buildMonthlyBars(
  daily: readonly DailyListeningSummary[],
  period: "year" | "all",
  today: string,
): InsightsChartPoint[] {
  const byMonth = new Map<string, { listenedMs: number; playCount: number; trackCount: number }>();
  for (const row of daily) {
    const monthKey = row.date.slice(0, 7);
    const current = byMonth.get(monthKey);
    if (current) {
      current.listenedMs += row.listenedMs;
      current.playCount += row.playCount;
      current.trackCount += row.trackCount;
    } else {
      byMonth.set(monthKey, {
        listenedMs: row.listenedMs,
        playCount: row.playCount,
        trackCount: row.trackCount,
      });
    }
  }

  const keys: string[] = [];
  if (period === "year") {
    const year = today.slice(0, 4);
    const currentMonth = Number(today.slice(5, 7));
    for (let m = 1; m <= currentMonth; m++) {
      keys.push(`${year}-${String(m).padStart(2, "0")}`);
    }
  } else {
    keys.push(...[...byMonth.keys()].sort());
  }

  return keys.map((monthKey) => {
    const stats = byMonth.get(monthKey);
    const parsed = parseLocalDate(`${monthKey}-01`);
    return {
      key: monthKey,
      label: parsed ? MONTH_FORMAT.format(parsed) : monthKey,
      shortLabel: `${Number(monthKey.slice(5, 7))}月`,
      listenedMs: stats?.listenedMs ?? 0,
      playCount: stats?.playCount ?? 0,
      trackCount: stats?.trackCount ?? 0,
    };
  });
}

function buildHeatmapWeeks(
  endDate: string,
  byDate: Map<string, DailyListeningSummary>,
  weeksCount = 16,
  rangeStartDate?: string,
): InsightsHeatmapCell[][] {
  const end = parseLocalDate(endDate);
  if (!end) return [];
  // Align grid to Sunday..Saturday columns ending on the week containing endDate.
  const endDow = end.getDay();
  const gridEnd = addLocalDays(endDate, 6 - endDow);
  const gridStart = addLocalDays(gridEnd, -(weeksCount * 7 - 1));

  let maxMs = 0;
  const rawCells: Array<{
    date: string;
    listenedMs: number;
    playCount: number;
    inRange: boolean;
  }> = [];
  let cursor = gridStart;
  for (let i = 0; i < weeksCount * 7; i++) {
    const inRange = cursor <= endDate && (!rangeStartDate || cursor >= rangeStartDate);
    const row = inRange ? byDate.get(cursor) : undefined;
    const listenedMs = row?.listenedMs ?? 0;
    if (listenedMs > maxMs) maxMs = listenedMs;
    rawCells.push({
      date: cursor,
      listenedMs,
      playCount: row?.playCount ?? 0,
      inRange,
    });
    cursor = addLocalDays(cursor, 1);
  }

  const weeks: InsightsHeatmapCell[][] = [];
  for (let w = 0; w < weeksCount; w++) {
    const column: InsightsHeatmapCell[] = [];
    for (let d = 0; d < 7; d++) {
      const cell = rawCells[w * 7 + d]!;
      let level: 0 | 1 | 2 | 3 | 4 = 0;
      if (cell.inRange && cell.listenedMs > 0 && maxMs > 0) {
        const ratio = cell.listenedMs / maxMs;
        if (ratio >= 0.75) level = 4;
        else if (ratio >= 0.5) level = 3;
        else if (ratio >= 0.25) level = 2;
        else level = 1;
      }
      column.push({
        date: cell.date,
        label: formatFullLocalDate(cell.date),
        listenedMs: cell.listenedMs,
        playCount: cell.playCount,
        level,
        inRange: cell.inRange,
      });
    }
    weeks.push(column);
  }
  return weeks;
}

/** Build a complete view-ready Insights report from persisted data and current library tracks. */
export function buildInsightsReport(
  snapshot: InsightsSnapshot,
  period: InsightsPeriod,
  tracks: readonly Track[],
  options: { albumGrouping?: AlbumGrouping; nowMs?: number } = {},
): InsightsReport {
  const window = resolvePeriodWindow(period, options.nowMs);
  const byDate = new Map(snapshot.daily.map((row) => [row.date, row]));
  const periodDaily = snapshot.daily.filter((row) => {
    if (window.startDate && row.date < window.startDate) return false;
    if (window.endDate && row.date > window.endDate) return false;
    return true;
  });

  // Aggregate track rows for this period (from totals for "all", or dailyTracks for bounded windows).
  const trackMap = new Map<TrackId, AggregatedTrackRow>();
  if (period === "all") {
    for (const row of snapshot.trackTotals) {
      if (row.listenedMs <= 0 && row.playCount <= 0) continue;
      trackMap.set(row.trackId, {
        trackId: row.trackId,
        listenedMs: row.listenedMs,
        playCount: row.playCount,
        lastPlayedAt: row.lastPlayedAt,
      });
    }
  } else {
    for (const row of snapshot.dailyTracks) {
      if (window.startDate && row.date < window.startDate) continue;
      if (window.endDate && row.date > window.endDate) continue;
      if (row.listenedMs <= 0 && row.playCount <= 0) continue;
      const existing = trackMap.get(row.trackId);
      if (existing) {
        existing.listenedMs += row.listenedMs;
        existing.playCount += row.playCount;
        existing.lastPlayedAt = Math.max(existing.lastPlayedAt, row.lastPlayedAt);
      } else {
        trackMap.set(row.trackId, {
          trackId: row.trackId,
          listenedMs: row.listenedMs,
          playCount: row.playCount,
          lastPlayedAt: row.lastPlayedAt,
        });
      }
    }
  }

  let totalListenedMs = 0;
  let totalPlayCount = 0;
  let activeDays = 0;
  for (const day of periodDaily) {
    totalListenedMs += day.listenedMs;
    totalPlayCount += day.playCount;
    if (day.listenedMs > 0 || day.playCount > 0) activeDays++;
  }

  const libraryById = new Map<TrackId, Track>();
  for (const track of tracks) {
    if (track.id) libraryById.set(track.id, track);
  }

  const { albums: catalogAlbums, artists: catalogArtists } = buildCatalog(tracks, {
    albumGrouping: options.albumGrouping,
  });
  const albumByTrack = new Map<TrackId, Album>();
  for (const album of catalogAlbums) {
    const tagged = album.tracks.some((track) => track.id && track.metadata?.album?.trim());
    if (!tagged) continue;
    for (const track of album.tracks) {
      if (track.id) albumByTrack.set(track.id, album);
    }
  }
  const artistsByTrack = new Map<TrackId, Artist[]>();
  for (const artist of catalogArtists) {
    for (const track of artist.tracks) {
      if (!track.id) continue;
      const list = artistsByTrack.get(track.id);
      if (list) list.push(artist);
      else artistsByTrack.set(track.id, [artist]);
    }
  }

  const rankedTracksRaw: Omit<RankedTrackItem, "share">[] = [];
  const artistTotals = new Map<
    string,
    {
      artist: Artist;
      listenedMs: number;
      playCount: number;
      trackIds: Set<TrackId>;
      lastPlayedAt: number;
    }
  >();
  const albumTotals = new Map<
    string,
    {
      album: Album;
      listenedMs: number;
      playCount: number;
      trackIds: Set<TrackId>;
      lastPlayedAt: number;
    }
  >();

  let missingTrackCount = 0;
  let missingListenedMs = 0;
  let untaggedAlbumTrackCount = 0;

  for (const row of trackMap.values()) {
    const track = libraryById.get(row.trackId);
    if (track) {
      rankedTracksRaw.push({
        trackId: row.trackId,
        title: trackTitle(track),
        artist: trackArtist(track),
        artworkUrl: track.artworkUrl,
        track,
        listenedMs: row.listenedMs,
        playCount: row.playCount,
        lastPlayedAt: row.lastPlayedAt,
      });

      const trackArtists = artistsByTrack.get(row.trackId) ?? [];
      for (const artist of trackArtists) {
        const entry = artistTotals.get(artist.key);
        if (entry) {
          entry.listenedMs += row.listenedMs;
          entry.playCount += row.playCount;
          entry.trackIds.add(row.trackId);
          entry.lastPlayedAt = Math.max(entry.lastPlayedAt, row.lastPlayedAt);
        } else {
          artistTotals.set(artist.key, {
            artist,
            listenedMs: row.listenedMs,
            playCount: row.playCount,
            trackIds: new Set([row.trackId]),
            lastPlayedAt: row.lastPlayedAt,
          });
        }
      }

      const album = albumByTrack.get(row.trackId);
      if (album) {
        const entry = albumTotals.get(album.key);
        if (entry) {
          entry.listenedMs += row.listenedMs;
          entry.playCount += row.playCount;
          entry.trackIds.add(row.trackId);
          entry.lastPlayedAt = Math.max(entry.lastPlayedAt, row.lastPlayedAt);
        } else {
          albumTotals.set(album.key, {
            album,
            listenedMs: row.listenedMs,
            playCount: row.playCount,
            trackIds: new Set([row.trackId]),
            lastPlayedAt: row.lastPlayedAt,
          });
        }
      } else {
        untaggedAlbumTrackCount++;
      }
    } else {
      const missingPath = extractPathFromTrackId(row.trackId);
      missingTrackCount++;
      missingListenedMs += row.listenedMs;
      rankedTracksRaw.push({
        trackId: row.trackId,
        title: basenameWithoutExtension(missingPath),
        artist: UNKNOWN_ARTIST,
        missingPath,
        listenedMs: row.listenedMs,
        playCount: row.playCount,
        lastPlayedAt: row.lastPlayedAt,
      });
    }
  }

  rankedTracksRaw.sort((a, b) => compareRanked(a, b, a.trackId, b.trackId));
  const maxTrackValue = Math.max(
    1,
    ...rankedTracksRaw.map((item) => item.listenedMs || item.playCount),
  );
  const rankedTracks: RankedTrackItem[] = rankedTracksRaw.map((item) => ({
    ...item,
    share: (item.listenedMs || item.playCount) / maxTrackValue,
  }));

  const artistSorted = [...artistTotals.values()].sort((a, b) =>
    compareRanked(a, b, a.artist.key, b.artist.key),
  );
  const maxArtistValue = Math.max(
    1,
    ...artistSorted.map((item) => item.listenedMs || item.playCount),
  );
  const rankedArtists: RankedGroupItem[] = artistSorted.map((item) => ({
    key: item.artist.key,
    name: item.artist.name,
    artworkUrl: item.artist.artworkUrl,
    listenedMs: item.listenedMs,
    playCount: item.playCount,
    trackCount: item.trackIds.size,
    lastPlayedAt: item.lastPlayedAt,
    share: (item.listenedMs || item.playCount) / maxArtistValue,
  }));

  const albumSorted = [...albumTotals.values()].sort((a, b) =>
    compareRanked(a, b, a.album.key, b.album.key),
  );
  const maxAlbumValue = Math.max(
    1,
    ...albumSorted.map((item) => item.listenedMs || item.playCount),
  );
  const rankedAlbums: RankedGroupItem[] = albumSorted.map((item) => ({
    key: item.album.key,
    name: item.album.name,
    subtitle: item.album.artist,
    artworkUrl: item.album.artworkUrl,
    listenedMs: item.listenedMs,
    playCount: item.playCount,
    trackCount: item.trackIds.size,
    lastPlayedAt: item.lastPlayedAt,
    share: (item.listenedMs || item.playCount) / maxAlbumValue,
  }));

  const chartMode: "bars" | "heatmap" = period === "year" || period === "all" ? "heatmap" : "bars";
  const chartPoints =
    period === "day" || period === "week" || period === "month"
      ? buildDailyBars(
          window.chartStartDate!,
          window.chartEndDate,
          byDate,
          period === "day" ? window.endDate : undefined,
        )
      : buildMonthlyBars(periodDaily, period, window.chartEndDate);
  const heatmapWeeks =
    chartMode === "heatmap"
      ? buildHeatmapWeeks(window.chartEndDate, byDate, 16, window.startDate)
      : [];

  const detailedTruncated = Boolean(
    period !== "all" &&
    snapshot.meta.detailedSince &&
    window.startDate &&
    window.startDate < snapshot.meta.detailedSince,
  );

  return {
    period,
    window,
    meta: snapshot.meta,
    hasData: totalListenedMs > 0 || totalPlayCount > 0 || trackMap.size > 0,
    totalListenedMs,
    totalPlayCount,
    uniqueTrackCount: trackMap.size,
    activeDays,
    chartMode,
    chartPoints,
    heatmapWeeks,
    tracks: rankedTracks,
    artists: rankedArtists,
    albums: rankedAlbums,
    missingTrackCount,
    missingListenedMs,
    untaggedAlbumTrackCount,
    detailedTruncated,
  };
}
