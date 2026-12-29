<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import UBadge from "@nuxt/ui/components/Badge.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import { computed, shallowRef, useTemplateRef, watch } from "vue";
import type { Track } from "../lib/library";
import { trackArtist, trackTitle } from "../lib/music-catalog";
import { useWideLayout } from "../composables/wide-layout";
import { useViewLayer } from "../composables/view-layer";
import { usePlayerStore } from "../stores/player";
import ArtworkImage from "./ArtworkImage.vue";
import TrackMenu from "./TrackMenu.vue";

const props = defineProps<{
  tracks?: Track[];
  entries?: { id: string; trackId: string; track?: Track }[];
  customPlay?: boolean;
  ariaLabel?: string;
}>();
const emit = defineEmits<{ playEntry: [id: string]; playTrack: [track: Track, index: number] }>();
const slots = defineSlots<{ "track-detail"?(props: { track: Track }): unknown }>();
const player = usePlayerStore();
const playing = computed(() => player.playing);
const rows = computed(
  () =>
    props.entries?.map((entry, index) => ({
      key: entry.id,
      index,
      track: entry.track,
      missing: entry.track ? undefined : (JSON.parse(entry.trackId)[1] as string),
    })) ??
    (props.tracks ?? []).map((track, index) => ({
      key: track.path,
      index,
      track,
      missing: undefined,
    })),
);
const currentRow = computed(() =>
  props.entries ? player.currentEntry?.playlistEntryId : player.current?.path,
);
const desktop = useWideLayout();
const list = useTemplateRef("list");
const menu = useViewLayer(
  "track-menu",
  () =>
    list.value?.querySelector<HTMLElement>("[aria-haspopup]") ??
    list.value?.closest("main")?.querySelector<HTMLElement>("h2"),
);
const selected = shallowRef<{ key: string; index: number; track: Track; anchor: HTMLElement }>();
function play(track: Track, key: string, index: number) {
  if (props.entries) return emit("playEntry", key);
  if (props.customPlay) return emit("playTrack", track, index);
  const target = player.resolveTrack(track);
  if (target) void player.playAt(player.tracks.indexOf(target));
}
function openMenu(track: Track, key: string, index: number, event: MouseEvent) {
  const anchor = event.currentTarget as HTMLElement;
  selected.value = { key, index, track, anchor };
  menu.show(anchor);
}
watch(menu.open, (open) => {
  if (!open) selected.value = undefined;
});
watch(
  [rows, desktop],
  () => {
    if (desktop.value && selected.value && !selected.value.anchor.isConnected) menu.close();
  },
  { flush: "post" },
);
watch(
  () => player.tracks,
  () => {
    if (!selected.value) return;
    const track = player.resolveTrack(selected.value.track);
    if (track) selected.value = { ...selected.value, track };
    else menu.close();
  },
);
</script>

<template>
  <ul
    ref="list"
    :aria-label="ariaLabel ?? (entries ? 'プレイリストの曲' : '曲一覧')"
    class="divide-y divide-default"
  >
    <li
      v-for="{ key, index, track, missing } in rows"
      :key="key"
      class="grid grid-cols-[minmax(0,1fr)_auto] items-center"
    >
      <template v-if="track"
        ><UButton
          color="neutral"
          :variant="currentRow === key ? 'soft' : 'ghost'"
          class="min-h-16 justify-start rounded-none text-left"
          :aria-current="currentRow === key ? 'true' : undefined"
          @click="play(track, key, index)"
        >
          <span
            class="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-elevated"
            aria-hidden="true"
          >
            <UIcon name="i-lucide-music-2" class="text-muted" /><ArtworkImage
              :src="track.artworkUrl"
            />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block truncate font-medium">{{ trackTitle(track) }}</span>
            <span class="block truncate text-xs text-toned">{{
              [
                trackArtist(track),
                track.metadata?.album,
                !track.metadata?.artist && !track.metadata?.album ? track.path : undefined,
              ]
                .filter(Boolean)
                .join(" · ")
            }}</span>
            <span v-if="slots['track-detail']" class="block text-xs text-toned">
              <slot name="track-detail" :track="track" />
            </span>
          </span>
          <UBadge v-if="currentRow === key" color="neutral" variant="subtle">{{
            playing ? "再生中" : "選択中"
          }}</UBadge>
        </UButton>
        <UButton
          color="neutral"
          variant="ghost"
          icon="i-lucide-ellipsis"
          class="min-h-11 min-w-11 justify-center"
          :aria-label="`「${trackTitle(track)}」の操作`"
          :aria-haspopup="desktop ? 'menu' : 'dialog'"
          :aria-expanded="menu.open.value && selected?.key === key"
          @click="openMenu(track, key, index, $event)"
        />
      </template>
      <div v-else class="min-h-16 px-3 py-2 text-muted">
        <span class="block wrap-anywhere">{{ missing }}</span
        ><span class="text-xs">見つからない曲</span>
      </div>
    </li>
  </ul>
  <TrackMenu
    v-if="menu.open.value && selected"
    :track="selected.track"
    :anchor="selected.anchor"
    :desktop="desktop"
    @play="play(selected.track, selected.key, selected.index)"
    @close="menu.close"
  />
</template>
