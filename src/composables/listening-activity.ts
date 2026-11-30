import { computed, onScopeDispose, ref, shallowRef, watch, watchEffect } from "vue";
import { buildCatalog, type Album } from "../lib/music-catalog";
import { listPlayStats, type PlayStats, type PlayStatsOrder } from "../lib/play-history";
import type { Page } from "../lib/view-history";
import { useLibraryStore } from "../stores/library";
import { usePlayerStore } from "../stores/player";
import { useSettingsStore } from "../stores/settings";
import { usePlayHistoryStore } from "../stores/play-history";

export const HISTORY_LIST_LIMIT = 100;

export function useListeningActivity(page: () => Page | undefined) {
  const library = useLibraryStore();
  const player = usePlayerStore();
  const history = usePlayHistoryStore();
  const settings = useSettingsStore();
  const tracks = computed(() => new Map(player.tracks.map((track) => [track.id, track])));
  const albumIndex = computed(() => {
    const { albums } = buildCatalog(player.tracks, { albumGrouping: settings.albumGrouping });
    const byTrack = new Map<string, Album>();
    const tagged = albums.filter((album) =>
      album.tracks.some((track) => track.id && track.metadata?.album?.trim()),
    );
    for (const album of tagged) {
      for (const track of album.tracks) if (track.id) byTrack.set(track.id, album);
    }
    return { byTrack, count: tagged.length };
  });
  const root = computed(() => (library.needsPermission ? undefined : library.rootId));
  const revision = computed(() => root.value && history.revisions.get(root.value));
  const cleared = computed(() => root.value && history.clears.get(root.value));
  function collection(order: PlayStatsOrder) {
    const loaded = shallowRef<PlayStats[]>([]);
    const visible = shallowRef(loaded.value);
    const exhausted = ref(false);
    const failed = ref(false);
    const loading = ref(false);
    function albumsFor(rows: PlayStats[]) {
      const found = new Set<Album>();
      for (const row of rows) {
        const album = albumIndex.value.byTrack.get(row.trackId);
        if (album) found.add(album);
      }
      return [...found];
    }
    const loadedAlbums = computed(() => albumsFor(loaded.value));
    const albums = computed(() =>
      visible.value === loaded.value ? loadedAlbums.value : albumsFor(visible.value),
    );
    const listed = computed(() => visible.value.slice(0, HISTORY_LIST_LIMIT));
    const playable = computed(() =>
      listed.value.flatMap((row) => tracks.value.get(row.trackId) ?? []),
    );
    const complete = computed(
      () =>
        visible.value === loaded.value &&
        (exhausted.value || listed.value.length === HISTORY_LIST_LIMIT),
    );

    let generation = 0;
    function invalidate() {
      generation++;
      loaded.value = [];
      exhausted.value = failed.value = loading.value = false;
    }
    watch([revision, () => library.busy], invalidate, { flush: "sync" });
    watch(
      [root, () => library.rootRevision, cleared],
      () => {
        invalidate();
        visible.value = loaded.value;
      },
      { flush: "sync" },
    );
    onScopeDispose(() => generation++);

    // Build the new snapshot separately. Keep the mounted list and its menu
    // until the replacement has enough tracks and albums for this screen.
    watchEffect(() => {
      const active = page();
      const rootId = root.value;
      if (!rootId || library.busy || active?.screen !== "home" || failed.value || loading.value)
        return;
      const detail = active.detail;
      if (detail && detail !== order && !(order === "recent" && detail === "recent-albums")) return;
      const rows = loaded.value;
      const needsTracks =
        rows.length < HISTORY_LIST_LIMIT &&
        (detail === order ||
          (!detail && rows.filter((row) => tracks.value.has(row.trackId)).length < 5));
      const needsAlbums =
        order === "recent" &&
        (!detail || detail === "recent-albums") &&
        loadedAlbums.value.length < Math.min(detail ? Infinity : 6, albumIndex.value.count);
      if (exhausted.value || (!needsTracks && !needsAlbums)) {
        visible.value = rows;
        return;
      }
      const batch = detail === order ? HISTORY_LIST_LIMIT - rows.length : 32;
      const visit = generation;
      loading.value = true;
      void listPlayStats(rootId, order, batch, rows[rows.length - 1])
        .then((result) => {
          if (visit !== generation) return;
          const next = [...rows, ...result];
          // A cold read or a continuation can show each page immediately.
          // A refresh keeps its previous snapshot until the replacement is ready.
          if (!visible.value.length || visible.value === rows) visible.value = next;
          loaded.value = next;
          exhausted.value = result.length < batch;
        })
        .catch(() => {
          if (visit === generation) failed.value = true;
        })
        .finally(() => {
          if (visit === generation) loading.value = false;
        });
    });
    return {
      rows: listed,
      playable,
      albums,
      complete,
      loading,
      failed,
      retry: () => {
        failed.value = false;
      },
    };
  }
  const recent = collection("recent");
  const frequent = collection("most-played");
  return { recent, frequent };
}
export type ListeningList = ReturnType<typeof useListeningActivity>["recent"];
