import { computed, ref, shallowRef, watch, watchEffect } from "vue";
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
  const root = computed(() =>
    !library.needsPermission && !library.busy ? library.rootId : undefined,
  );
  const revision = computed(() => root.value && history.revisions.get(root.value));
  function collection(order: PlayStatsOrder) {
    const rows = shallowRef<PlayStats[]>([]);
    const exhausted = ref(false);
    const failed = ref(false);
    const loading = ref(false);
    const albums = computed(() => {
      const found = new Set<Album>();
      for (const row of rows.value) {
        const album = albumIndex.value.byTrack.get(row.trackId);
        if (album) found.add(album);
      }
      return [...found];
    });
    const listed = computed(() => rows.value.slice(0, HISTORY_LIST_LIMIT));
    const playable = computed(() =>
      listed.value.flatMap((row) => tracks.value.get(row.trackId) ?? []),
    );
    let generation = 0;
    watch(
      [root, () => library.rootRevision, revision],
      () => {
        generation++;
        rows.value = [];
        exhausted.value = failed.value = loading.value = false;
      },
      { flush: "sync" },
    );

    // Page through the existing index only until this screen has enough rows
    // and distinct albums. The detail screen continues from the same cursor.
    watchEffect(() => {
      const active = page();
      const rootId = root.value;
      if (!rootId || active?.screen !== "home" || exhausted.value || failed.value || loading.value)
        return;
      const detail = active.detail;
      const preview = !detail;
      const needsTracks =
        detail === order
          ? rows.value.length < HISTORY_LIST_LIMIT
          : preview && playable.value.length < 5 && rows.value.length < HISTORY_LIST_LIMIT;
      const albumLimit = detail === "recent-albums" ? Infinity : preview ? 6 : 0;
      const needsAlbums =
        order === "recent" &&
        albumLimit > 0 &&
        albums.value.length < Math.min(albumLimit, albumIndex.value.count);
      if (!needsTracks && !needsAlbums) return;
      const batch = detail === order ? HISTORY_LIST_LIMIT - rows.value.length : 32;
      const visit = generation;
      loading.value = true;
      void listPlayStats(rootId, order, batch, rows.value[rows.value.length - 1])
        .then((result) => {
          if (visit !== generation) return;
          rows.value = [...rows.value, ...result];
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
