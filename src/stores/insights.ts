import { shallowReactive } from "vue";
import { defineStore } from "pinia";
import { trackId, type RootId, type TrackId } from "../lib/catalog";
import type { Track } from "../lib/library";
import type { ListeningFlushSegment } from "../lib/playback-history-observer";
import {
  clearListeningInsights,
  getInsightsMeta,
  recordListeningTime,
  splitListeningByLocalDate,
  type ListeningDeltaInput,
} from "../lib/listening-insights";

const MAX_RETRY_ENTRIES_PER_ROOT = 200;

export const useInsightsStore = defineStore("insights", () => {
  const revisions = shallowReactive(new Map<RootId, number>());
  const clears = shallowReactive(new Map<RootId, number>());
  const errors = shallowReactive(new Map<RootId, string>());
  const clearErrors = shallowReactive(new Map<RootId, string>());
  const clearing = shallowReactive(new Set<RootId>());
  const pending = new Map<RootId, Promise<void>>();
  const retryBuffers = new Map<RootId, ListeningDeltaInput[]>();
  const knownGenerations = new Map<RootId, number>();

  function enqueue<T>(rootId: RootId, task: () => Promise<T>): Promise<T> {
    const result = (pending.get(rootId) ?? Promise.resolve()).then(task);
    const settled = result
      .catch(() => {})
      .then(() => {
        if (pending.get(rootId) === settled) pending.delete(rootId);
      });
    pending.set(rootId, settled);
    return result;
  }

  async function flush(): Promise<void> {
    while (pending.size) await Promise.all(pending.values());
  }

  function notifyChanged(rootId: RootId): void {
    revisions.set(rootId, (revisions.get(rootId) ?? 0) + 1);
  }

  function bufferForRetry(rootId: RootId, batch: ListeningDeltaInput[]): void {
    const merged = new Map<string, ListeningDeltaInput>();
    for (const item of [...(retryBuffers.get(rootId) ?? []), ...batch]) {
      const key = `${item.date}\0${item.trackId}`;
      const existing = merged.get(key);
      if (existing) {
        existing.listenedMs += item.listenedMs;
        existing.recordedAt = Math.max(existing.recordedAt, item.recordedAt);
      } else {
        merged.set(key, { ...item });
      }
    }
    const bounded = [...merged.values()].slice(-MAX_RETRY_ENTRIES_PER_ROOT);
    if (bounded.length) retryBuffers.set(rootId, bounded);
  }

  /**
   * Reserve a root-scoped listening session tied to the current resetGeneration,
   * so late flushes from before a reset are safely discarded.
   */
  function beginSession(
    rootId: RootId | undefined,
    track: Track,
  ): ((segments: ListeningFlushSegment[]) => void) | undefined {
    if (!rootId || !track.id) return;
    const id = track.id;
    try {
      if (id !== trackId(rootId, track.path)) return;
    } catch {
      return;
    }
    const cached = knownGenerations.get(rootId);
    const generation =
      cached !== undefined
        ? Promise.resolve(cached)
        : enqueue(rootId, async () => {
            const gen = (await getInsightsMeta(rootId)).resetGeneration;
            knownGenerations.set(rootId, gen);
            return gen;
          });
    // Avoid unhandled rejection if the session ends without flushing after an IDB failure.
    generation.catch(() => {});

    return (segments: ListeningFlushSegment[]) => {
      const deltas = toDeltas(id, segments);
      if (!deltas.length) return;
      void enqueue(rootId, () => saveDeltas(rootId, deltas, generation));
    };
  }

  function toDeltas(id: TrackId, segments: ListeningFlushSegment[]): ListeningDeltaInput[] {
    const deltas: ListeningDeltaInput[] = [];
    for (const segment of segments) {
      for (const slice of splitListeningByLocalDate(
        segment.startMs,
        segment.endMs,
        segment.listenedMs,
      )) {
        deltas.push({
          trackId: id,
          date: slice.date,
          listenedMs: slice.listenedMs,
          recordedAt: segment.endMs,
        });
      }
    }
    return deltas;
  }

  async function saveDeltas(
    rootId: RootId,
    deltas: ListeningDeltaInput[],
    generationPromise: Promise<number>,
  ): Promise<void> {
    let expectedGeneration: number;
    try {
      expectedGeneration = await generationPromise;
    } catch {
      bufferForRetry(rootId, deltas);
      errors.set(rootId, "リスニング統計を保存できませんでした。");
      return;
    }

    const queued = retryBuffers.get(rootId) ?? [];
    const batch = queued.length ? [...queued, ...deltas] : deltas;
    try {
      const recorded = await recordListeningTime(rootId, batch, expectedGeneration);
      if (recorded) {
        retryBuffers.delete(rootId);
        errors.delete(rootId);
        notifyChanged(rootId);
      }
    } catch {
      bufferForRetry(rootId, deltas);
      errors.set(rootId, "リスニング統計を保存できませんでした。");
    }
  }

  async function clear(rootId: RootId): Promise<void> {
    if (clearing.has(rootId)) return;
    clearing.add(rootId);
    await enqueue(rootId, async () => {
      try {
        const nextMeta = await clearListeningInsights(rootId);
        knownGenerations.set(rootId, nextMeta.resetGeneration);
        retryBuffers.delete(rootId);
        errors.delete(rootId);
        clearErrors.delete(rootId);
        clears.set(rootId, (clears.get(rootId) ?? 0) + 1);
        notifyChanged(rootId);
      } catch {
        clearErrors.set(
          rootId,
          "リスニング統計をリセットできませんでした。もう一度お試しください。",
        );
      } finally {
        clearing.delete(rootId);
      }
    });
  }

  return {
    beginSession,
    clear,
    flush,
    notifyChanged,
    revisions,
    clears,
    errors,
    clearErrors,
    clearing,
  };
});
