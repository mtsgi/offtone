import { shallowReactive } from "vue";
import { defineStore } from "pinia";
import { trackId, type RootId, type TrackId } from "../lib/catalog";
import type { Track } from "../lib/library";
import {
  beginPlayAttempt,
  clearPlayHistory,
  recordPlay,
  type PlayAttempt,
} from "../lib/play-history";
import { useInsightsStore } from "./insights";

export const usePlayHistoryStore = defineStore("play-history", () => {
  const insights = useInsightsStore();
  const revisions = shallowReactive(new Map<RootId, number>());
  const clears = shallowReactive(new Map<RootId, number>());
  const errors = shallowReactive(new Map<RootId, string>());
  const clearErrors = shallowReactive(new Map<RootId, string>());
  const clearing = shallowReactive(new Set<RootId>());
  const pending = new Map<RootId, Promise<void>>();

  // Preserve the order of attempt reservations, qualified writes and clears in this tab.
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

  function changed(rootId: RootId) {
    revisions.set(rootId, (revisions.get(rootId) ?? 0) + 1);
  }

  function beginAttempt(rootId: RootId | undefined, track: Track): (() => void) | undefined {
    if (!rootId || !track.id) return;
    const id = track.id;
    try {
      if (id !== trackId(rootId, track.path)) return;
    } catch {
      return;
    }
    const reservation = enqueue(rootId, () => beginPlayAttempt(rootId));
    return () => {
      const playedAt = Date.now();
      void enqueue(rootId, () => save(rootId, id, playedAt, reservation));
    };
  }

  async function save(
    rootId: RootId,
    id: TrackId,
    playedAt: number,
    reservation: Promise<PlayAttempt>,
  ) {
    try {
      const attempt = await reservation;
      const recorded = await recordPlay(rootId, {
        id: crypto.randomUUID(),
        trackId: id,
        playedAt,
        attempt,
      });
      if (recorded) {
        errors.delete(rootId);
        changed(rootId);
        insights.notifyChanged(rootId);
      }
    } catch {
      errors.set(rootId, "再生履歴を保存できませんでした。");
    }
  }

  async function clear(rootId: RootId) {
    if (clearing.has(rootId)) return;
    clearing.add(rootId);
    await enqueue(rootId, async () => {
      try {
        await clearPlayHistory(rootId);
        errors.delete(rootId);
        clearErrors.delete(rootId);
        clears.set(rootId, (clears.get(rootId) ?? 0) + 1);
        changed(rootId);
      } catch {
        clearErrors.set(rootId, "再生履歴を削除できませんでした。もう一度お試しください。");
      } finally {
        clearing.delete(rootId);
      }
    });
  }

  return { beginAttempt, clear, flush, revisions, clears, errors, clearErrors, clearing };
});
