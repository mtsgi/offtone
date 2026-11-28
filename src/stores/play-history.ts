import { shallowReactive } from "vue";
import { defineStore } from "pinia";
import { trackId, type RootId, type TrackId } from "../lib/catalog";
import type { Track } from "../lib/library";
import { clearPlayHistory, recordPlay } from "../lib/play-history";

export const usePlayHistoryStore = defineStore("play-history", () => {
  const revisions = shallowReactive(new Map<RootId, number>());
  const errors = shallowReactive(new Map<RootId, string>());
  const clearing = shallowReactive(new Set<RootId>());
  const clearAttempts = new Map<RootId, number>();

  function changed(rootId: RootId) {
    revisions.set(rootId, (revisions.get(rootId) ?? 0) + 1);
  }

  function beginAttempt(rootId: RootId | undefined, track: Track): (() => void) | undefined {
    if (!rootId || clearing.has(rootId) || !track.id) return;
    const id = track.id;
    try {
      if (id !== trackId(rootId, track.path)) return;
    } catch {
      return;
    }
    const startedAt = Date.now();
    const beforeClear = clearAttempts.get(rootId);
    return () => {
      if (beforeClear === clearAttempts.get(rootId)) void save(rootId, id, startedAt, beforeClear);
    };
  }

  async function save(
    rootId: RootId,
    id: TrackId,
    startedAt: number,
    beforeClear: number | undefined,
  ) {
    try {
      const recorded = await recordPlay(rootId, {
        id: crypto.randomUUID(),
        trackId: id,
        startedAt,
        playedAt: Math.max(startedAt, Date.now()),
      });
      if (recorded && beforeClear === clearAttempts.get(rootId)) {
        errors.delete(rootId);
        changed(rootId);
      }
    } catch {
      if (beforeClear === clearAttempts.get(rootId))
        errors.set(rootId, "再生履歴を保存できませんでした。");
    }
  }

  async function clear(rootId: RootId) {
    if (clearing.has(rootId)) return;
    clearing.add(rootId);
    clearAttempts.set(rootId, (clearAttempts.get(rootId) ?? 0) + 1);
    try {
      await clearPlayHistory(rootId);
      errors.delete(rootId);
      changed(rootId);
    } catch {
      errors.set(rootId, "再生履歴を削除できませんでした。もう一度お試しください。");
    } finally {
      clearing.delete(rootId);
    }
  }

  return { beginAttempt, clear, revisions, errors, clearing };
});
