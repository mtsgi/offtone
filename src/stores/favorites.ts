import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { trackId, type RootId, type TrackId } from "../lib/catalog";
import { addFavorite, listFavorites, removeFavorite, type Favorite } from "../lib/favorites";
import type { Track } from "../lib/library";
import { useLibraryStore } from "./library";
import { usePlayerStore } from "./player";

export const useFavoritesStore = defineStore("favorites", () => {
  const library = useLibraryStore();
  const player = usePlayerStore();
  const entries = shallowRef<Favorite[]>([]);
  const loading = ref(false);
  const loaded = ref(false);
  const loadError = ref(false);
  const pending = shallowReactive(new Map<TrackId, { rootId: RootId; write: Promise<void> }>());
  const writeErrors = shallowReactive(new Set<TrackId>());
  let generation = 0;

  const ids = computed(() => new Set(entries.value.map((entry) => entry.trackId)));
  const available = computed(() => {
    const byId = new Map<TrackId, Track>();
    const rootId = library.rootId;
    if (rootId && !library.needsPermission) {
      for (const track of player.tracks) {
        if (track.id === trackId(rootId, track.path)) byId.set(track.id, track);
      }
    }
    return byId;
  });
  const tracks = computed(() =>
    entries.value.flatMap((entry) => available.value.get(entry.trackId) ?? []),
  );
  const missingCount = computed(() => entries.value.length - tracks.value.length);

  async function load(): Promise<void> {
    const run = ++generation;
    const rootId = library.rootId;
    entries.value = [];
    writeErrors.clear();
    loaded.value = false;
    loadError.value = false;
    loading.value = !!rootId;
    if (!rootId) return;
    try {
      // A return to this root must see writes started during its previous visit.
      await Promise.all(
        [...pending.values()]
          .filter((entry) => entry.rootId === rootId)
          .map((entry) => entry.write),
      );
      if (run !== generation) return;
      const saved = await listFavorites(rootId);
      if (run !== generation) return;
      entries.value = saved;
      loaded.value = true;
    } catch {
      if (run === generation) loadError.value = true;
    } finally {
      if (run === generation) loading.value = false;
    }
  }

  function retryLoad(): void {
    if (loadError.value) void load();
  }

  function idFor(track: Track): TrackId | undefined {
    const id = track.id;
    if (id && available.value.get(id)?.path === track.path) return id;
  }

  function statusFor(track: Track) {
    const id = idFor(track);
    return {
      available: id !== undefined,
      saved: id !== undefined && ids.value.has(id),
      pending: id !== undefined && pending.has(id),
      failed: id !== undefined && writeErrors.has(id),
    };
  }

  async function toggle(track: Track): Promise<void> {
    const rootId = library.rootId;
    const id = idFor(track);
    if (!rootId || !id || !loaded.value || pending.has(id)) return;
    const run = generation;
    const remove = ids.value.has(id);
    writeErrors.delete(id);
    const write = (async () => {
      try {
        if (remove) {
          await removeFavorite(rootId, id);
          if (run === generation)
            entries.value = entries.value.filter((entry) => entry.trackId !== id);
        } else {
          const saved = await addFavorite(rootId, id);
          if (run === generation) {
            // Match the database's descending key order when timestamps are equal.
            entries.value = [...entries.value, saved].sort(
              (a, b) => b.addedAt - a.addedAt || (a.trackId > b.trackId ? -1 : 1),
            );
          }
        }
      } catch {
        if (run === generation) writeErrors.add(id);
      } finally {
        pending.delete(id);
      }
    })();
    pending.set(id, { rootId, write });
    await write;
  }

  function playAll(): Promise<void> {
    return player.playTrackList(tracks.value);
  }

  watch(() => library.rootId, load, { immediate: true, flush: "sync" });
  onScopeDispose(() => generation++);

  return {
    ids,
    tracks,
    missingCount,
    loading,
    loaded,
    loadError,
    statusFor,
    toggle,
    retryLoad,
    playAll,
  };
});
