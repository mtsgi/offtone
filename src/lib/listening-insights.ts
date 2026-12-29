import { assertTrackInRoot, type RootId, type TrackId } from "./catalog";
import {
  LISTENING_DAILY,
  LISTENING_DAILY_TRACKS,
  LISTENING_TRACK_TOTALS,
  SETTINGS,
  deleteByPrefix,
  indexPrefix,
  insightsMetaKey,
  readRequest,
  runTransaction,
} from "./indexed-db";

export const LISTENING_DAILY_TRACKS_LIMIT = 50_000;
export const LISTENING_DAILY_TRACKS_MAX_DAYS = 1_095;

export interface DailyListeningSummary {
  rootId: RootId;
  /** Local calendar date in YYYY-MM-DD. */
  date: string;
  listenedMs: number;
  playCount: number;
  trackCount: number;
  updatedAt: number;
}

export interface DailyTrackListening {
  rootId: RootId;
  /** Local calendar date in YYYY-MM-DD. */
  date: string;
  trackId: TrackId;
  listenedMs: number;
  playCount: number;
  lastPlayedAt: number;
}

export interface TrackListeningTotal {
  trackId: TrackId;
  rootId: RootId;
  listenedMs: number;
  playCount: number;
  lastPlayedAt: number;
}

export interface InsightsMeta {
  /** First recorded timestamp (epoch ms) for this root after init or last reset. */
  trackingStartedAt?: number;
  /** Oldest retained local date (YYYY-MM-DD) in listeningDailyTracks when trimmed. */
  detailedSince?: string;
  /** Monotonic counter incremented on every reset to reject stale in-flight writes. */
  resetGeneration: number;
}

export interface ListeningDateSlice {
  date: string;
  listenedMs: number;
}

export interface ListeningDeltaInput {
  trackId: TrackId;
  date: string;
  listenedMs: number;
  recordedAt: number;
}

export interface ListeningRetentionOptions {
  maxEntries?: number;
  maxDays?: number;
}

export interface InsightsSnapshot {
  meta: InsightsMeta;
  daily: DailyListeningSummary[];
  dailyTracks: DailyTrackListening[];
  trackTotals: TrackListeningTotal[];
}

export const INSIGHTS_STORES = [
  SETTINGS,
  LISTENING_DAILY,
  LISTENING_DAILY_TRACKS,
  LISTENING_TRACK_TOTALS,
];

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SPLIT_DAYS = 31;

/** Format an epoch timestamp as YYYY-MM-DD in the user's local timezone. */
export function formatLocalDate(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Parse a local YYYY-MM-DD string to a Date at local midnight, or undefined if invalid. */
export function parseLocalDate(dateString: string): Date | undefined {
  if (!LOCAL_DATE_PATTERN.test(dateString)) return undefined;
  const [year, month, day] = dateString.split("-").map(Number);
  const parsed = new Date(year!, month! - 1, day!);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month! - 1 ||
    parsed.getDate() !== day
  ) {
    return undefined;
  }
  return parsed;
}

/** Shift a local YYYY-MM-DD date string by a signed integer number of calendar days. */
export function addLocalDays(dateString: string, deltaDays: number): string {
  const base = parseLocalDate(dateString);
  if (!base) throw new TypeError(`Invalid local date: ${dateString}`);
  base.setDate(base.getDate() + deltaDays);
  return formatLocalDate(base.getTime());
}

/** Split an active listening segment across local midnight boundaries proportionally. */
export function splitListeningByLocalDate(
  startMs: number,
  endMs: number,
  durationMs: number,
): ListeningDateSlice[] {
  const totalMs = Math.round(durationMs);
  if (!Number.isFinite(totalMs) || totalMs <= 0 || !Number.isFinite(endMs)) return [];
  const endDate = formatLocalDate(endMs);
  if (!Number.isFinite(startMs) || startMs >= endMs) {
    return [{ date: endDate, listenedMs: totalMs }];
  }
  const startDate = formatLocalDate(startMs);
  if (startDate === endDate) {
    return [{ date: endDate, listenedMs: totalMs }];
  }

  const wallSpan = endMs - startMs;
  const slices: Array<{ date: string; overlapMs: number }> = [];
  let cursor = startMs;
  let guard = 0;

  while (cursor < endMs && guard < MAX_SPLIT_DAYS) {
    guard++;
    const current = new Date(cursor);
    const nextMidnight = new Date(
      current.getFullYear(),
      current.getMonth(),
      current.getDate() + 1,
    ).getTime();
    if (!Number.isFinite(nextMidnight) || nextMidnight <= cursor) {
      return [{ date: endDate, listenedMs: totalMs }];
    }
    const segmentEnd = Math.min(endMs, nextMidnight);
    const overlapMs = segmentEnd - cursor;
    if (overlapMs > 0) {
      slices.push({ date: formatLocalDate(cursor), overlapMs });
    }
    cursor = segmentEnd;
  }

  if (cursor < endMs || !slices.length) {
    return [{ date: endDate, listenedMs: totalMs }];
  }

  const result: ListeningDateSlice[] = [];
  let assigned = 0;
  for (let i = 0; i < slices.length; i++) {
    const slice = slices[i]!;
    const share =
      i === slices.length - 1
        ? totalMs - assigned
        : Math.max(0, Math.round((totalMs * slice.overlapMs) / wallSpan));
    const bounded = Math.min(totalMs - assigned, share);
    assigned += bounded;
    if (bounded > 0) {
      result.push({ date: slice.date, listenedMs: bounded });
    }
  }
  return result.length ? result : [{ date: endDate, listenedMs: totalMs }];
}

function assertLocalDate(date: string): void {
  if (!parseLocalDate(date)) throw new TypeError("Expected a local YYYY-MM-DD date");
}

function readMetaFromStore(settings: IDBObjectStore, rootId: RootId): Promise<InsightsMeta> {
  return readRequest<InsightsMeta | undefined>(settings.get(insightsMetaKey(rootId))).then(
    (stored) =>
      stored && typeof stored.resetGeneration === "number" ? stored : { resetGeneration: 0 },
  );
}

function updateTrackingStarted(meta: InsightsMeta, timestamp: number): InsightsMeta {
  const started =
    meta.trackingStartedAt === undefined ? timestamp : Math.min(meta.trackingStartedAt, timestamp);
  return started === meta.trackingStartedAt ? meta : { ...meta, trackingStartedAt: started };
}

function rootPrefixRange(rootId: RootId): IDBKeyRange {
  return indexPrefix(rootId);
}

function dailyDateRange(rootId: RootId, startDate?: string, endDate?: string): IDBKeyRange {
  if (!startDate && !endDate) return rootPrefixRange(rootId);
  const lower = startDate ? [rootId, startDate] : [rootId];
  const upper = endDate ? [rootId, endDate] : [rootId, []];
  return IDBKeyRange.bound(lower, upper, false, !endDate);
}

function dailyTrackDateRange(rootId: RootId, startDate?: string, endDate?: string): IDBKeyRange {
  if (!startDate && !endDate) return rootPrefixRange(rootId);
  const lower = startDate ? [rootId, startDate] : [rootId];
  const upper = endDate ? [rootId, endDate, []] : [rootId, []];
  return IDBKeyRange.bound(lower, upper, false, true);
}

async function deleteStoreRange(store: IDBObjectStore, range: IDBKeyRange): Promise<void> {
  const keys = await readRequest(store.getAllKeys(range));
  for (const key of keys) await readRequest(store.delete(key));
}

async function applyTrackActivityInTransaction(
  tx: IDBTransaction,
  rootId: RootId,
  trackId: TrackId,
  date: string,
  listenedDeltaMs: number,
  playCountDelta: number,
  timestamp: number,
): Promise<boolean> {
  const dailyStore = tx.objectStore(LISTENING_DAILY);
  const dailyTrackStore = tx.objectStore(LISTENING_DAILY_TRACKS);
  const totalsStore = tx.objectStore(LISTENING_TRACK_TOTALS);

  const dailyGet = dailyStore.get([rootId, date]);
  const dailyTrackGet = dailyTrackStore.get([rootId, date, trackId]);
  const totalGet = totalsStore.get(trackId);
  const [existingDaily, existingDailyTrack, existingTotal] = await Promise.all([
    readRequest<DailyListeningSummary | undefined>(dailyGet),
    readRequest<DailyTrackListening | undefined>(dailyTrackGet),
    readRequest<TrackListeningTotal | undefined>(totalGet),
  ]);

  const isNewDailyTrack = existingDailyTrack === undefined;

  const dailyTrackPut = dailyTrackStore.put({
    rootId,
    date,
    trackId,
    listenedMs: (existingDailyTrack?.listenedMs ?? 0) + listenedDeltaMs,
    playCount: (existingDailyTrack?.playCount ?? 0) + playCountDelta,
    lastPlayedAt: Math.max(existingDailyTrack?.lastPlayedAt ?? timestamp, timestamp),
  } satisfies DailyTrackListening);
  const dailyPut = dailyStore.put({
    rootId,
    date,
    listenedMs: (existingDaily?.listenedMs ?? 0) + listenedDeltaMs,
    playCount: (existingDaily?.playCount ?? 0) + playCountDelta,
    trackCount: (existingDaily?.trackCount ?? 0) + (isNewDailyTrack ? 1 : 0),
    updatedAt: Math.max(existingDaily?.updatedAt ?? timestamp, timestamp),
  } satisfies DailyListeningSummary);
  const totalPut = totalsStore.put({
    trackId,
    rootId,
    listenedMs: (existingTotal?.listenedMs ?? 0) + listenedDeltaMs,
    playCount: (existingTotal?.playCount ?? 0) + playCountDelta,
    lastPlayedAt: Math.max(existingTotal?.lastPlayedAt ?? timestamp, timestamp),
  } satisfies TrackListeningTotal);

  await Promise.all([readRequest(dailyTrackPut), readRequest(dailyPut), readRequest(totalPut)]);

  return isNewDailyTrack;
}

async function trimDailyTracksInTransaction(
  tx: IDBTransaction,
  rootId: RootId,
  latestDate: string,
  meta: InsightsMeta,
  options: ListeningRetentionOptions = {},
): Promise<InsightsMeta> {
  const maxEntries = options.maxEntries ?? LISTENING_DAILY_TRACKS_LIMIT;
  const maxDays = options.maxDays ?? LISTENING_DAILY_TRACKS_MAX_DAYS;
  const store = tx.objectStore(LISTENING_DAILY_TRACKS);
  const rootRange = rootPrefixRange(rootId);
  let totalCount = await readRequest(store.count(rootRange));
  const cutoffDate = addLocalDays(latestDate, -(Math.max(1, maxDays) - 1));
  let trimmed = false;

  // Delete entire days strictly older than the retention window only if older data may exist.
  const earliestPossible =
    meta.detailedSince ??
    (meta.trackingStartedAt !== undefined ? formatLocalDate(meta.trackingStartedAt) : undefined);
  if (!earliestPossible || earliestPossible < cutoffDate) {
    const expiredRange = IDBKeyRange.bound([rootId], [rootId, cutoffDate], false, true);
    const expiredKeys = await readRequest(store.getAllKeys(expiredRange));
    if (expiredKeys.length > 0) {
      for (const key of expiredKeys) await readRequest(store.delete(key));
      totalCount -= expiredKeys.length;
      trimmed = true;
    }
  }

  // If still above the entry limit, drop whole oldest days until within budget.
  while (totalCount > maxEntries) {
    const oldestKey = await new Promise<IDBValidKey | undefined>((resolve, reject) => {
      const request = store.openKeyCursor(rootRange, "next");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result?.key);
    });
    if (!Array.isArray(oldestKey) || typeof oldestKey[1] !== "string") break;
    const oldestDate = oldestKey[1];
    const dayKeys = await readRequest(
      store.getAllKeys(dailyTrackDateRange(rootId, oldestDate, oldestDate)),
    );
    if (!dayKeys.length) break;
    for (const key of dayKeys) await readRequest(store.delete(key));
    totalCount -= dayKeys.length;
    trimmed = true;
  }

  if (!trimmed) return meta;

  const remainingOldest = await new Promise<IDBValidKey | undefined>((resolve, reject) => {
    const request = store.openKeyCursor(rootRange, "next");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result?.key);
  });
  const detailedSince =
    Array.isArray(remainingOldest) && typeof remainingOldest[1] === "string"
      ? remainingOldest[1]
      : latestDate;

  return { ...meta, detailedSince };
}

/**
 * Update Insights play counts inside an active play-history transaction so playStats
 * and Insights stay atomic and free of double counting.
 */
export async function applyPlayCountInTransaction(
  tx: IDBTransaction,
  rootId: RootId,
  trackId: TrackId,
  playedAt: number,
  retention?: ListeningRetentionOptions,
): Promise<void> {
  const date = formatLocalDate(playedAt);
  const settings = tx.objectStore(SETTINGS);
  const [storedMeta, inserted] = await Promise.all([
    readMetaFromStore(settings, rootId),
    applyTrackActivityInTransaction(tx, rootId, trackId, date, 0, 1, playedAt),
  ]);
  let meta = updateTrackingStarted(storedMeta, playedAt);
  if (inserted) {
    meta = await trimDailyTracksInTransaction(tx, rootId, date, meta, retention);
  }
  if (meta !== storedMeta) {
    await readRequest(settings.put(meta, insightsMetaKey(rootId)));
  }
}

/** Persist accumulated active listening time slices atomically for a root. */
export async function recordListeningTime(
  rootId: RootId,
  inputs: readonly ListeningDeltaInput[],
  expectedResetGeneration?: number,
  retention?: ListeningRetentionOptions,
): Promise<boolean> {
  if (!rootId) throw new TypeError("Expected a root ID");
  const normalized = new Map<string, ListeningDeltaInput>();
  let latestDate = "";

  for (const input of inputs) {
    assertTrackInRoot(rootId, input.trackId);
    assertLocalDate(input.date);
    const listenedMs = Math.round(input.listenedMs);
    if (!Number.isSafeInteger(listenedMs) || listenedMs < 0) {
      throw new RangeError("Expected a non-negative integer duration in milliseconds");
    }
    if (!Number.isSafeInteger(input.recordedAt) || input.recordedAt < 0) {
      throw new RangeError("Expected an epoch timestamp in milliseconds");
    }
    if (listenedMs === 0) continue;
    if (!latestDate || input.date > latestDate) latestDate = input.date;
    const key = `${input.date}\0${input.trackId}`;
    const existing = normalized.get(key);
    if (existing) {
      existing.listenedMs += listenedMs;
      existing.recordedAt = Math.max(existing.recordedAt, input.recordedAt);
    } else {
      normalized.set(key, {
        trackId: input.trackId,
        date: input.date,
        listenedMs,
        recordedAt: input.recordedAt,
      });
    }
  }

  if (!normalized.size) return false;

  return runTransaction(INSIGHTS_STORES, "readwrite", async (tx) => {
    const settings = tx.objectStore(SETTINGS);
    let meta = await readMetaFromStore(settings, rootId);
    if (expectedResetGeneration !== undefined && meta.resetGeneration !== expectedResetGeneration) {
      return false;
    }

    for (const entry of normalized.values()) {
      await applyTrackActivityInTransaction(
        tx,
        rootId,
        entry.trackId,
        entry.date,
        entry.listenedMs,
        0,
        entry.recordedAt,
      );
      meta = updateTrackingStarted(meta, entry.recordedAt);
    }

    meta = await trimDailyTracksInTransaction(tx, rootId, latestDate, meta, retention);
    await readRequest(settings.put(meta, insightsMetaKey(rootId)));
    return true;
  });
}

export async function getInsightsMeta(rootId: RootId): Promise<InsightsMeta> {
  if (!rootId) throw new TypeError("Expected a root ID");
  return runTransaction([SETTINGS], "readonly", (tx) =>
    readMetaFromStore(tx.objectStore(SETTINGS), rootId),
  );
}

/** Lightweight read of daily summaries only (used for Home weekly preview). */
export async function loadDailyListeningSummary(
  rootId: RootId,
  startDate?: string,
  endDate?: string,
): Promise<DailyListeningSummary[]> {
  if (!rootId) throw new TypeError("Expected a root ID");
  if (startDate) assertLocalDate(startDate);
  if (endDate) assertLocalDate(endDate);
  return runTransaction([LISTENING_DAILY], "readonly", (tx) =>
    readRequest<DailyListeningSummary[]>(
      tx.objectStore(LISTENING_DAILY).getAll(dailyDateRange(rootId, startDate, endDate)),
    ),
  );
}

/** Read daily summaries and track breakdown for a requested date range (or all-time totals). */
export async function loadInsightsSnapshot(
  rootId: RootId,
  options: { startDate?: string; endDate?: string; includeTotals?: boolean } = {},
): Promise<InsightsSnapshot> {
  if (!rootId) throw new TypeError("Expected a root ID");
  if (options.startDate) assertLocalDate(options.startDate);
  if (options.endDate) assertLocalDate(options.endDate);
  const stores = options.includeTotals
    ? [SETTINGS, LISTENING_DAILY, LISTENING_TRACK_TOTALS]
    : [SETTINGS, LISTENING_DAILY, LISTENING_DAILY_TRACKS];

  return runTransaction(stores, "readonly", async (tx) => {
    const meta = await readMetaFromStore(tx.objectStore(SETTINGS), rootId);
    const daily = await readRequest<DailyListeningSummary[]>(
      tx
        .objectStore(LISTENING_DAILY)
        .getAll(dailyDateRange(rootId, options.startDate, options.endDate)),
    );
    if (options.includeTotals) {
      const trackTotals = await readRequest<TrackListeningTotal[]>(
        tx
          .objectStore(LISTENING_TRACK_TOTALS)
          .index("byRootListenedMs")
          .getAll(indexPrefix(rootId)),
      );
      return { meta, daily, dailyTracks: [], trackTotals };
    }
    const dailyTracks = await readRequest<DailyTrackListening[]>(
      tx
        .objectStore(LISTENING_DAILY_TRACKS)
        .getAll(dailyTrackDateRange(rootId, options.startDate, options.endDate)),
    );
    return { meta, daily, dailyTracks, trackTotals: [] };
  });
}

/** Delete all Insights listening statistics for a root and bump resetGeneration atomically. */
export async function clearListeningInsights(rootId: RootId): Promise<InsightsMeta> {
  if (!rootId) throw new TypeError("Expected a root ID");
  return runTransaction(INSIGHTS_STORES, "readwrite", async (tx) => {
    const settings = tx.objectStore(SETTINGS);
    const current = await readMetaFromStore(settings, rootId);
    await deleteStoreRange(tx.objectStore(LISTENING_DAILY), rootPrefixRange(rootId));
    await deleteStoreRange(tx.objectStore(LISTENING_DAILY_TRACKS), rootPrefixRange(rootId));
    await deleteByPrefix(tx.objectStore(LISTENING_TRACK_TOTALS), "byRootListenedMs", rootId);
    const next: InsightsMeta = { resetGeneration: current.resetGeneration + 1 };
    await readRequest(settings.put(next, insightsMetaKey(rootId)));
    return next;
  });
}
