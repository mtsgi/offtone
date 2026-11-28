import { assertTrackInRoot, type RootId, type TrackId } from "./catalog";
import {
  PLAY_HISTORY,
  PLAY_STATS,
  SETTINGS,
  deleteByPrefix,
  indexPrefix,
  readIndex,
  readRequest,
  runTransaction,
} from "./indexed-db";

export type PlayEventId = string;

export interface PlayEventInput {
  id: PlayEventId;
  trackId: TrackId;
  playedAt: number;
  /** The start of the attempt, for rejecting writes delayed past a clear. */
  startedAt?: number;
}

export interface PlayHistoryEntry extends PlayEventInput {
  rootId: RootId;
}

export interface PlayStats {
  trackId: TrackId;
  rootId: RootId;
  playCount: number;
  lastPlayedAt: number;
}

export type PlayStatsOrder = "recent" | "most-played";

export const PLAY_HISTORY_LIMIT = 1000;

interface HistoryRetention {
  clearedAt?: number;
  evictedThrough?: [playedAt: number, id: PlayEventId];
}

const HISTORY_MUTATION_STORES = [PLAY_HISTORY, PLAY_STATS, SETTINGS];
const HISTORY_ORDER = "byRootPlayedAt";
const STATS_RECENT_ORDER = "byRootLastPlayedAt";
const retentionKey = (rootId: RootId) => ["play-history-retention", rootId];

function validateLimit(limit?: number): void {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
    throw new RangeError("Expected a non-negative integer limit");
  }
}

export async function listPlayHistory(rootId: RootId, limit?: number): Promise<PlayHistoryEntry[]> {
  validateLimit(limit);
  return runTransaction([PLAY_HISTORY], "readonly", (tx) =>
    readIndex(
      tx.objectStore(PLAY_HISTORY).index(HISTORY_ORDER),
      rootId,
      "prev",
      Math.min(limit ?? PLAY_HISTORY_LIMIT, PLAY_HISTORY_LIMIT),
    ),
  );
}

export async function listPlayStats(
  rootId: RootId,
  order: PlayStatsOrder = "recent",
  limit?: number,
): Promise<PlayStats[]> {
  validateLimit(limit);
  const index = order === "recent" ? STATS_RECENT_ORDER : "byRootPlayCount";
  return runTransaction([PLAY_STATS], "readonly", (tx) =>
    readIndex(tx.objectStore(PLAY_STATS).index(index), rootId, "prev", limit),
  );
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

/** Reuse the event ID and timestamps for retries. Return false for duplicates and stale events. */
export async function recordPlay(rootId: RootId, input: PlayEventInput): Promise<boolean> {
  const { id, trackId, playedAt, startedAt = playedAt } = input;
  assertTrackInRoot(rootId, trackId);
  if (!id.trim()) throw new TypeError("Expected a playback event ID");
  if (
    !Number.isSafeInteger(playedAt) ||
    !Number.isSafeInteger(startedAt) ||
    startedAt < 0 ||
    startedAt > playedAt
  ) {
    throw new RangeError("Expected ordered epoch timestamps in milliseconds");
  }
  return runTransaction(HISTORY_MUTATION_STORES, "readwrite", async (tx) => {
    const settings = tx.objectStore(SETTINGS);
    const key = retentionKey(rootId);
    const retention: HistoryRetention = (await readRequest(settings.get(key))) ?? {};
    if (retention.clearedAt !== undefined && startedAt <= retention.clearedAt) return false;
    if (retention.evictedThrough && indexedDB.cmp([playedAt, id], retention.evictedThrough) <= 0)
      return false;

    const history = tx.objectStore(PLAY_HISTORY);
    if ((await readRequest(history.getKey(id))) !== undefined) return false;

    const stats = tx.objectStore(PLAY_STATS);
    const previous: PlayStats | undefined = await readRequest(stats.get(trackId));
    await readRequest(history.add({ id, trackId, playedAt, rootId } satisfies PlayHistoryEntry));
    await readRequest(
      stats.put({
        trackId,
        rootId,
        playCount: (previous?.playCount ?? 0) + 1,
        lastPlayedAt: Math.max(previous?.lastPlayedAt ?? playedAt, playedAt),
      } satisfies PlayStats),
    );

    const index = history.index(HISTORY_ORDER);
    const overflow = (await readRequest(index.count(indexPrefix(rootId)))) - PLAY_HISTORY_LIMIT;
    if (overflow > 0) {
      const oldest: PlayHistoryEntry[] = await readIndex(index, rootId, "next", overflow);
      for (const entry of oldest) await readRequest(history.delete(entry.id));
      const last = oldest[oldest.length - 1]!;
      await readRequest(
        settings.put({ ...retention, evictedThrough: [last.playedAt, last.id] }, key),
      );
    }
    return true;
  });
}

export async function clearPlayHistory(rootId: RootId): Promise<void> {
  const requestedAt = Date.now();
  await runTransaction(HISTORY_MUTATION_STORES, "readwrite", async (tx) => {
    const settings = tx.objectStore(SETTINGS);
    const key = retentionKey(rootId);
    const previous: HistoryRetention | undefined = await readRequest(settings.get(key));
    await deleteByPrefix(tx.objectStore(PLAY_HISTORY), HISTORY_ORDER, rootId);
    await deleteByPrefix(tx.objectStore(PLAY_STATS), STATS_RECENT_ORDER, rootId);
    const clearedAt = Math.max(requestedAt, previous?.clearedAt ?? 0);
    await readRequest(settings.put({ clearedAt }, key));
  });
}
