<script setup vapor lang="ts">
import UInput from "@nuxt/ui/components/Input.vue";
import UTabs from "@nuxt/ui/components/Tabs.vue";
import UButton from "@nuxt/ui/components/Button.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import { computed, nextTick, watch } from "vue";
import type { MusicDirectory, Track } from "../lib/library";
import { sortAlbums, sortArtists, sortTracks } from "../lib/library-sort";
import {
  albumDiscNumber,
  buildCatalog,
  matchesTrack,
  sortByRecordingOrder,
} from "../lib/music-catalog";
import { SORT_KEYS, SORT_LABELS } from "../lib/settings";
import { usePlayerStore } from "../stores/player";
import { useSettingsStore } from "../stores/settings";
import ArtworkImage from "./ArtworkImage.vue";
import AlbumGrid from "./AlbumGrid.vue";
import ListPlayback from "./ListPlayback.vue";
import type { LibraryPage, LibraryTab } from "../lib/view-history";
import FolderBrowser from "./FolderBrowser.vue";
import TrackList from "./TrackList.vue";

const props = defineProps<{ tracks: Track[]; directory?: MusicDirectory; page: LibraryPage }>();
const emit = defineEmits<{ navigate: [page: LibraryPage] }>();
const tabs = [
  { value: "tracks", label: "曲" },
  { value: "albums", label: "アルバム" },
  { value: "artists", label: "アーティスト" },
  { value: "folders", label: "フォルダー" },
] as const;
const view = computed(() => props.page.tab);
const selected = computed(() => props.page.group);
const query = defineModel<string>("query", { default: "" });
const settings = useSettingsStore();
const player = usePlayerStore();
const catalog = computed(() =>
  buildCatalog(props.tracks, { albumGrouping: settings.albumGrouping }),
);
const filtered = computed(() => props.tracks.filter((track) => matchesTrack(track, query.value)));
const trackResults = computed(() => sortTracks(filtered.value, settings.librarySort.tracks));
const results = computed(() => {
  const matches = new Set(filtered.value);
  // Filter groups from the complete catalog so a search keeps the album's display
  // artist (e.g. Various Artists) even when only one singer matches.
  const albums = catalog.value.albums.flatMap((item) => {
    const tracks = item.tracks.filter((track) => matches.has(track));
    return tracks.length ? [{ ...item, tracks }] : [];
  });
  const artists = catalog.value.artists.flatMap((item) => {
    const tracks = item.tracks.filter((track) => matches.has(track));
    const matchingTracks = new Set(tracks);
    const matchingAlbums = item.albums.filter((album) =>
      album.tracks.some((track) => matchingTracks.has(track)),
    );
    return tracks.length ? [{ ...item, tracks, albums: matchingAlbums }] : [];
  });
  return { albums, artists };
});
const album = computed(() => catalog.value.albums.find((item) => item.key === selected.value));
const artist = computed(() => catalog.value.artists.find((item) => item.key === selected.value));
const artistResult = computed(() =>
  results.value.artists.find((item) => item.key === selected.value),
);
const albumResults = computed(() => sortAlbums(results.value.albums, settings.librarySort.albums));
const artistResults = computed(() =>
  sortArtists(results.value.artists, settings.librarySort.artists),
);
const relatedAlbums = computed(() =>
  sortAlbums(artistResult.value?.albums ?? [], settings.librarySort.albums),
);
const albumSort = computed(() => settings.librarySort.albumTracks);
const albumRecordingTracks = computed(() => sortByRecordingOrder(album.value?.tracks ?? []));
const detailTracks = computed(() => {
  if (view.value !== "albums")
    return sortTracks(artistResult.value?.tracks ?? [], settings.librarySort.tracks);
  const { key, direction } = albumSort.value;
  const tracks =
    key === "recording"
      ? albumRecordingTracks.value
      : sortTracks(album.value?.tracks ?? [], { key, direction });
  // Decide whether to use recording order from the complete album before filtering.
  return tracks.filter((track) => matchesTrack(track, query.value));
});
const detailDiscs = computed(() => {
  if (view.value !== "albums" || albumSort.value.key !== "recording") return [];
  const tracks = albumRecordingTracks.value;
  if (
    !tracks.some((track) => track.metadata?.trackNumber !== undefined) ||
    new Set(tracks.map(albumDiscNumber)).size < 2
  )
    return [];

  const discs = new Map<number, Track[]>();
  for (const track of detailTracks.value) {
    const number = albumDiscNumber(track);
    const disc = discs.get(number);
    if (disc) disc.push(track);
    else discs.set(number, [track]);
  }
  return [...discs];
});

function playAlbum() {
  void player.playTrackList(albumRecordingTracks.value);
}
function setView(value: string | number) {
  const tab = tabs.find((item) => item.value === value);
  if (tab && tab.value !== view.value) navigate(tab.value);
}
function navigate(tab: LibraryTab, group?: string, folder?: string) {
  emit("navigate", { screen: "library", tab, group, folder });
}
function open(key: string) {
  navigate(view.value, key);
}
function back() {
  navigate(view.value);
}
function clearSearch() {
  query.value = "";
  document.getElementById("library-search")?.focus();
}
watch(selected, async (key, previous) => {
  await nextTick();
  const panel = document.getElementById("library-panel");
  if (!panel || panel.closest("[hidden]")) return;
  if (key) panel.querySelector("h2")?.focus();
  else if (previous) {
    const opener = [...panel.querySelectorAll<HTMLButtonElement>("[data-library-group]")].find(
      (button) => button.dataset.libraryGroup === previous,
    );
    (opener ?? document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus();
  }
});
watch([catalog, selected, view], () => {
  if (
    selected.value &&
    ((view.value === "albums" && !album.value) || (view.value === "artists" && !artist.value))
  )
    back();
});
</script>

<template>
  <section aria-label="ライブラリの閲覧" class="space-y-4">
    <div class="flex items-center gap-2">
      <label for="library-search" class="sr-only">曲名・アーティスト・アルバムを検索</label>
      <UInput
        id="library-search"
        v-model="query"
        type="search"
        icon="i-lucide-search"
        placeholder="曲名・アーティスト・アルバムを検索"
        class="min-w-0 flex-1"
        :ui="{ base: 'min-h-11' }"
      />
      <UButton
        v-if="query"
        color="neutral"
        variant="ghost"
        aria-label="検索をクリア"
        icon="i-lucide-x"
        class="min-h-11 min-w-11"
        @click="clearSearch"
      />
    </div>
    <UTabs
      :items="[...tabs]"
      :model-value="view"
      variant="link"
      size="sm"
      aria-label="ライブラリ表示"
      :ui="{ list: 'w-full', trigger: 'min-h-11 flex-1 px-1 text-xs sm:text-sm' }"
      @update:model-value="setView"
    >
      <template #content
        ><div id="library-panel" class="pt-3">
          <template
            v-if="selected && ((view === 'albums' && album) || (view === 'artists' && artist))"
          >
            <UButton
              color="neutral"
              variant="ghost"
              icon="i-lucide-arrow-left"
              class="min-h-11"
              @click="back"
              >一覧に戻る</UButton
            >
            <div class="flex items-center gap-4 py-5">
              <span
                class="relative flex h-28 w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-elevated"
                aria-hidden="true"
                ><UIcon name="i-lucide-music-2" class="text-3xl text-muted" /><ArtworkImage
                  :src="view === 'albums' ? album?.artworkUrl : artist?.artworkUrl"
              /></span>
              <div class="min-w-0">
                <h2 tabindex="-1" class="break-words text-xl font-semibold">
                  {{ view === "albums" ? album?.name : artist?.name }}
                </h2>
                <p v-if="view === 'albums' && album?.sourceFile" class="text-sm">
                  ファイル: {{ album.sourceFile.name }}
                  <span class="block break-all text-xs text-muted">{{
                    album.sourceFile.path
                  }}</span>
                </p>
                <p v-if="view === 'albums'" class="text-sm text-muted">{{ album?.artist }}</p>
                <p class="text-sm text-muted">
                  <span v-if="view === 'artists'"
                    >{{ artistResult?.albums.length ?? 0 }} アルバム ·
                  </span>
                  {{ detailTracks.length }} 曲
                </p>
              </div>
            </div>
            <div v-if="view === 'artists' && artist" class="space-y-2 pb-5">
              <h3 class="font-semibold">アルバム</h3>
              <ul aria-label="関連アルバム" class="flex flex-wrap gap-2">
                <li
                  v-for="item in relatedAlbums"
                  :key="item.key"
                  class="rounded bg-elevated px-3 py-2 text-sm"
                >
                  {{ item.name }} · {{ item.artist }}
                  <span v-if="item.sourceFile" class="block">
                    ファイル: {{ item.sourceFile.name }}
                    <span class="block break-all text-xs text-muted">{{
                      item.sourceFile.path
                    }}</span>
                  </span>
                </li>
              </ul>
            </div>
            <div v-if="view === 'albums' && album" class="space-y-3 pb-5">
              <ListPlayback
                :order="`アルバム全 ${album.tracks.length} 曲を収録順`"
                @play="playAlbum"
              />
              <div class="flex flex-wrap gap-2">
                <label class="text-sm">
                  アルバム内の並び順
                  <select
                    :value="albumSort.key"
                    class="block min-h-11 rounded-md border border-default bg-default px-3 text-base"
                    @change="
                      settings.setSortKey('albumTracks', ($event.target as HTMLSelectElement).value)
                    "
                  >
                    <option v-for="key in SORT_KEYS.albumTracks" :key="key" :value="key">
                      {{ SORT_LABELS[key] }}
                    </option>
                  </select>
                </label>
                <label v-if="albumSort.key !== 'recording'" class="text-sm">
                  昇順・降順
                  <select
                    :value="albumSort.direction"
                    class="block min-h-11 rounded-md border border-default bg-default px-3 text-base"
                    @change="
                      settings.setSortDirection(
                        'albumTracks',
                        ($event.target as HTMLSelectElement).value,
                      )
                    "
                  >
                    <option value="asc">昇順</option>
                    <option value="desc">降順</option>
                  </select>
                </label>
              </div>
            </div>
            <h3 class="mb-2 font-semibold">曲</h3>
            <p v-if="!detailTracks.length" class="py-6 text-sm text-muted">
              検索に一致する曲がありません。
            </p>
            <div v-else-if="detailDiscs.length" class="space-y-4">
              <section
                v-for="[disc, tracks] in detailDiscs"
                :key="disc"
                :aria-labelledby="`album-disc-${disc}`"
              >
                <h4 :id="`album-disc-${disc}`" class="text-sm font-medium text-muted">
                  Disc {{ disc }}
                </h4>
                <TrackList :tracks="tracks" />
              </section>
            </div>
            <TrackList v-else :tracks="detailTracks" />
          </template>
          <template v-else-if="view === 'tracks'"
            ><p v-if="!trackResults.length" class="py-6 text-sm text-muted">
              検索に一致する曲がありません。
            </p>
            <TrackList v-else :tracks="trackResults"
          /></template>
          <template v-else-if="view === 'albums'"
            ><p v-if="!albumResults.length" class="py-6 text-sm text-muted">
              検索に一致するアルバムがありません。
            </p>
            <AlbumGrid v-else :albums="albumResults" @open="open"
          /></template>
          <FolderBrowser
            v-else-if="view === 'folders'"
            :tracks="tracks"
            :matches="query.trim() ? filtered : undefined"
            :path="page.folder ?? ''"
            :root-name="directory?.name"
            @navigate-folder="navigate('folders', undefined, $event)"
          />
          <template v-else
            ><p v-if="!artistResults.length" class="py-6 text-sm text-muted">
              検索に一致するアーティストがありません。
            </p>
            <ul class="divide-y divide-default">
              <li v-for="item in artistResults" :key="item.key">
                <button
                  type="button"
                  class="flex min-h-16 w-full items-center gap-3 rounded px-2 py-2 text-left focus-visible:outline-2"
                  :data-library-group="item.key"
                  @click="open(item.key)"
                >
                  <span
                    class="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded bg-elevated"
                    aria-hidden="true"
                    ><UIcon name="i-lucide-user" class="text-muted" /><ArtworkImage
                      :src="item.artworkUrl" /></span
                  ><span class="min-w-0"
                    ><span class="block truncate font-semibold">{{ item.name }}</span
                    ><span class="block text-sm text-muted"
                      >{{ item.albums.length }} アルバム · {{ item.tracks.length }} 曲</span
                    ></span
                  >
                </button>
              </li>
            </ul></template
          >
        </div></template
      ></UTabs
    >
  </section>
</template>
