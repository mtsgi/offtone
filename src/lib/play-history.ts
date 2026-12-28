import { assertTrackInRoot, type RootId, type TrackId } from "./catalog";
import {
  LISTENING_DAILY,
  LISTENING_DAILY_TRACKS,
  LISTENING_TRACK_TOTALS,
  PLAY_HISTORY,
  PLAY_HISTORY_ATTEMPT_INDEX,
  PLAY_HISTORY_LIMIT,
  PLAY_STATS,
  SETTINGS,
  deleteByPrefix,
  indexPrefix,
  playHistoryOrderKey,
  readIndex,
  readRequest,
  runTransaction,
} from "./indexed-db";
import { applyPlayCountInTransaction } from "./listening-insights";

export type PlayEventId = string;

export interface PlayAttempt {
  readonly rootId: RootId;
  readonly sequence: number;
}

export interface PlayEventInput {
  id: PlayEventId;
  trackId: TrackId;
  playedAt: number;
  attempt: PlayAttempt;
}

export interface PlayHistoryEntry extends Omit<PlayEventInput, "attempt"> {
  rootId: RootId;
}

export interface PlayStats {
  trackId: TrackId;
  rootId: RootId;
  playCount: number;
  lastPlayedAt: number;
}

export type PlayStatsOrder = "recent" | "most-played";

export { PLAY_HISTORY_LIMIT };

interface StoredPlayHistoryEntry extends PlayHistoryEntry {
  attemptSequence: number;
}

interface HistoryOrder {
  lastAttempt: number;
  discardedThrough?: number;
}

const HISTORY_MUTATION_STORES = [PLAY_HISTORY, PLAY_STATS, SETTINGS];
const PLAY_RECORD_STORES = [
  PLAY_HISTORY,
  PLAY_STATS,
  SETTINGS,
  LISTENING_DAILY,
  LISTENING_DAILY_TRACKS,
  LISTENING_TRACK_TOTALS,
];
const HISTORY_ORDER = "byRootPlayedAt";
const STATS_RECENT_ORDER = "byRootLastPlayedAt";

async function readHistoryOrder(settings: IDBObjectStore, rootId: RootId): Promise<HistoryOrder> {
  return (await readRequest(settings.get(playHistoryOrderKey(rootId)))) ?? { lastAttempt: 0 };
}

/** Reserve a root-scoped attempt before playback, independently of the wall clock. */
export async function beginPlayAttempt(rootId: RootId): Promise<PlayAttempt> {
  return runTransaction([SETTINGS], "readwrite", async (tx) => {
    const settings = tx.objectStore(SETTINGS);
    const order = await readHistoryOrder(settings, rootId);
    const sequence = order.lastAttempt + 1;
    await readRequest(
      settings.put({ ...order, lastAttempt: sequence }, playHistoryOrderKey(rootId)),
    );
    return { rootId, sequence };
  });
}

function validateLimit(limit?: number): void {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
    throw new RangeError("Expected a non-negative integer limit");
  }
}

export async function listPlayHistory(rootId: RootId, limit?: number): Promise<PlayHistoryEntry[]> {
  validateLimit(limit);
  return runTransaction([PLAY_HISTORY], "readonly", async (tx) => {
    const entries = await readIndex<StoredPlayHistoryEntry>(
      tx.objectStore(PLAY_HISTORY).index(HISTORY_ORDER),
      rootId,
      "prev",
      Math.min(limit ?? PLAY_HISTORY_LIMIT, PLAY_HISTORY_LIMIT),
    );
    return entries.map(({ attemptSequence: _sequence, ...entry }) => entry);
  });
}

export async function listPlayStats(
  rootId: RootId,
  order: PlayStatsOrder = "recent",
  limit?: number,
  after?: PlayStats,
): Promise<PlayStats[]> {
  validateLimit(limit);
  const index = order === "recent" ? STATS_RECENT_ORDER : "byRootPlayCount";
  return runTransaction([PLAY_STATS], "readonly", (tx) => {
    const sorted = tx.objectStore(PLAY_STATS).index(index);
    if (!after || limit === 0) return readIndex<PlayStats>(sorted, rootId, "prev", limit);
    assertTrackInRoot(rootId, after.trackId);
    const key =
      order === "recent"
        ? [rootId, after.lastPlayedAt]
        : [rootId, after.playCount, after.lastPlayedAt];
    const range = IDBKeyRange.bound([rootId], key);
    return new Promise<PlayStats[]>((resolve, reject) => {
      const rows: PlayStats[] = [];
      const request = sorted.openCursor(range, "prev");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return resolve(rows);
        if (indexedDB.cmp(cursor.key, key) === 0) {
          const tie = indexedDB.cmp(cursor.primaryKey, after.trackId);
          if (tie > 0) return cursor.continuePrimaryKey(key, after.trackId);
          if (tie === 0) return cursor.continue();
        }
        rows.push(cursor.value);
        if (rows.length === limit) resolve(rows);
        else cursor.continue();
      };
    });
  });
}

export async function getPlayStats(
  rootId: RootId,
  trackId: TrackId,
): Promise<PlayStats | undefined> {
  assertTrackInRoot(rootId, trackId);
  return runTransaction([PLAY_STATS], "readonly", (tx) =>
    readRequest(tx.objectStore(PLAY_STATS).get(trackId)),
  );
}

/** Reuse the attempt, event ID and timestamp for retries. Return false for stale or duplicate events. */
export async function recordPlay(rootId: RootId, input: PlayEventInput): Promise<boolean> {
  const { id, trackId, playedAt, attempt } = input;
  assertTrackInRoot(rootId, trackId);
  if (!id.trim()) throw new TypeError("Expected a playback event ID");
  if (!Number.isSafeInteger(playedAt) || playedAt < 0) {
    throw new RangeError("Expected an epoch timestamp in milliseconds");
  }
  const { sequence } = attempt;
  if (attempt.rootId !== rootId || !Number.isSafeInteger(sequence) || sequence < 1)
    throw new TypeError("Expected a playback attempt for the specified root");

  return runTransaction(PLAY_RECORD_STORES, "readwrite", async (tx) => {
    const settings = tx.objectStore(SETTINGS);
    const order = await readHistoryOrder(settings, rootId);
    if (sequence <= (order.discardedThrough ?? 0)) return false;
    if (sequence > order.lastAttempt) throw new TypeError("Expected a reserved playback attempt");

    const history = tx.objectStore(PLAY_HISTORY);
    const index = history.index(PLAY_HISTORY_ATTEMPT_INDEX);
    if ((await readRequest(history.getKey(id))) !== undefined) return false;
    if ((await readRequest(index.getKey([rootId, sequence]))) !== undefined) return false;

    const stats = tx.objectStore(PLAY_STATS);
    const previous: PlayStats | undefined = await readRequest(stats.get(trackId));
    const historyRequest = history.add({
      id,
      trackId,
      playedAt,
      rootId,
      attemptSequence: sequence,
    } satisfies StoredPlayHistoryEntry);
    const statsRequest = stats.put({
      trackId,
      rootId,
      playCount: (previous?.playCount ?? 0) + 1,
      lastPlayedAt: Math.max(previous?.lastPlayedAt ?? playedAt, playedAt),
    } satisfies PlayStats);
    await Promise.all([
      readRequest(historyRequest),
      readRequest(statsRequest),
      applyPlayCountInTransaction(tx, rootId, trackId, playedAt),
    ]);

    const overflow = (await readRequest(index.count(indexPrefix(rootId)))) - PLAY_HISTORY_LIMIT;
    if (overflow > 0) {
      const oldest = await readIndex<StoredPlayHistoryEntry>(index, rootId, "next", overflow);
      for (const entry of oldest) await readRequest(history.delete(entry.id));
      const last = oldest[oldest.length - 1]!;
      await readRequest(
        settings.put(
          { ...order, discardedThrough: last.attemptSequence },
          playHistoryOrderKey(rootId),
        ),
      );
    }
    return true;
  });
}

export async function clearPlayHistory(rootId: RootId): Promise<void> {
  await runTransaction(HISTORY_MUTATION_STORES, "readwrite", async (tx) => {
    const settings = tx.objectStore(SETTINGS);
    const order = await readHistoryOrder(settings, rootId);
    await deleteByPrefix(tx.objectStore(PLAY_HISTORY), HISTORY_ORDER, rootId);
    await deleteByPrefix(tx.objectStore(PLAY_STATS), STATS_RECENT_ORDER, rootId);
    await readRequest(
      settings.put({ ...order, discardedThrough: order.lastAttempt }, playHistoryOrderKey(rootId)),
    );
  });
}
