<script setup lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import UDropdownMenu from "@nuxt/ui/components/DropdownMenu.vue";
import { useToast } from "@nuxt/ui/composables/useToast";
import { computed, nextTick, ref, watch } from "vue";
import { useViewLayer } from "../composables/view-layer";
import type { Track } from "../lib/library";
import { trackTitle } from "../lib/music-catalog";
import { usePlayerStore } from "../stores/player";
import { usePlaylistsStore } from "../stores/playlists";
import { useFavoritesStore } from "../stores/favorites";
import FavoriteToggle from "./FavoriteToggle.vue";
import PlaylistTrackAction from "./PlaylistTrackAction.vue";
import ActionPanel from "./ActionPanel.vue";

const props = defineProps<{ track: Track; anchor: HTMLElement; desktop: boolean }>();
const emit = defineEmits<{ close: []; play: [] }>();
const player = usePlayerStore();
const playlists = usePlaylistsStore();
const favorites = useFavoritesStore();
const toast = useToast();
const actionButton = (label: string) =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="dialog"][data-state="open"] button,[role^="menuitem"]',
    ),
  ).find((el) => el.textContent?.trim() === label);
const info = useViewLayer("info", () => actionButton("曲情報"));
const add = useViewLayer("destination", () => actionButton("プレイリストに追加"));
const destination = ref<InstanceType<typeof PlaylistTrackAction>>();
const sub = computed(() => info.open.value || add.open.value);
watch(sub, async (opened) => {
  if (!opened) return;
  await nextTick();
  const heading = document.querySelector<HTMLElement>(
    '[role="dialog"][data-state="open"] [data-slot="title"]',
  );
  if (heading) {
    heading.tabIndex = -1;
    heading.focus();
  }
});
function back() {
  if (destination.value?.back()) return;
  if (add.open.value) add.close();
  else if (info.open.value) info.close();
  else emit("close");
}
function enqueue(next: boolean) {
  const track = player.resolveTrack(props.track);
  if (!track) return;
  if (next) player.playNext(track);
  else player.addTrack(track);
  toast.add({
    title: `「${trackTitle(track)}」を${next ? "次に再生する曲" : "キューの最後"}に追加しました。`,
  });
  emit("close");
}
const playback = [
  {
    label: "再生",
    icon: "i-lucide-play",
    run: () => {
      emit("play");
      emit("close");
    },
  },
  { label: "次に再生", icon: "i-lucide-skip-forward", run: () => enqueue(true) },
  { label: "キューの最後に追加", icon: "i-lucide-list-end", run: () => enqueue(false) },
];
const status = computed(() => favorites.statusFor(props.track));
const items = computed(() => [
  playback.map((a) => ({
    ...a,
    onSelect: (e: Event) => {
      e.preventDefault();
      a.run();
    },
  })),
  [
    {
      label: "お気に入り",
      type: "checkbox" as const,
      checked: status.value.saved,
      icon: "i-lucide-heart",
      disabled: !status.value.available || !favorites.loaded || status.value.pending,
      onSelect: (e: Event) => {
        e.preventDefault();
        void favorites.toggle(props.track);
      },
    },
    ...(favorites.loadError || status.value.failed
      ? [
          {
            label: favorites.loadError ? "お気に入りを再読み込み" : "お気に入りの更新を再試行",
            icon: "i-lucide-refresh-cw",
            onSelect: (event: Event) => {
              event.preventDefault();
              if (favorites.loadError) favorites.retryLoad();
              else void favorites.toggle(props.track);
            },
          },
        ]
      : []),
    ...(playlists.canAddTrack(props.track)
      ? [
          {
            label: "プレイリストに追加",
            icon: "i-lucide-list-plus",
            onSelect: (e: Event) => {
              e.preventDefault();
              add.show();
            },
          },
        ]
      : []),
  ],
  [
    {
      label: "曲情報",
      icon: "i-lucide-info",
      onSelect: (e: Event) => {
        e.preventDefault();
        info.show();
      },
    },
  ],
]);
</script>
<template>
  <UDropdownMenu
    v-if="desktop && !sub"
    open
    :items="items"
    :modal="false"
    :content="{
      reference: anchor,
      align: 'end',
      onCloseAutoFocus: (e: Event) => e.preventDefault(),
    }"
    :ui="{ item: 'min-h-11', content: 'min-w-52' }"
    @update:open="!$event && !sub && emit('close')"
  />
  <ActionPanel
    :open="!desktop || sub"
    sheet
    :title="
      info.open.value ? '曲情報' : add.open.value ? '追加先のプレイリスト' : trackTitle(track)
    "
    @close="back"
  >
    <dl v-if="info.open.value" class="space-y-2 text-sm wrap-anywhere whitespace-pre-wrap">
      <div>
        <dt class="text-muted">曲名</dt>
        <dd>{{ trackTitle(track) }}</dd>
      </div>
      <div v-if="track.metadata?.artist">
        <dt class="text-muted">アーティスト</dt>
        <dd>{{ track.metadata.artist }}</dd>
      </div>
      <div v-if="track.metadata?.album">
        <dt class="text-muted">アルバム</dt>
        <dd>{{ track.metadata.album }}</dd>
      </div>
      <div v-if="track.metadata?.albumArtist">
        <dt class="text-muted">アルバムアーティスト</dt>
        <dd>{{ track.metadata.albumArtist }}</dd>
      </div>
      <div>
        <dt class="text-muted">ファイル名</dt>
        <dd>{{ track.name }}</dd>
      </div>
      <div v-if="track.path !== track.name">
        <dt class="text-muted">相対パス</dt>
        <dd>{{ track.path }}</dd>
      </div>
    </dl>
    <PlaylistTrackAction
      v-else-if="add.open.value"
      ref="destination"
      :track="track"
      @added="emit('close')"
    />
    <div v-else class="space-y-1">
      <UButton
        v-for="a in playback"
        :key="a.label"
        block
        color="neutral"
        variant="ghost"
        :icon="a.icon"
        class="min-h-11 justify-start"
        @click="a.run"
        >{{ a.label }}</UButton
      >
      <div class="border-y border-default py-1">
        <FavoriteToggle :track="track" block />
        <UButton
          v-if="playlists.canAddTrack(track)"
          block
          color="neutral"
          variant="ghost"
          icon="i-lucide-list-plus"
          class="min-h-11 justify-start"
          @click="add.show($event.currentTarget as HTMLElement)"
          >プレイリストに追加</UButton
        >
      </div>
      <UButton
        block
        color="neutral"
        variant="ghost"
        icon="i-lucide-info"
        class="min-h-11 justify-start"
        @click="info.show($event.currentTarget as HTMLElement)"
        >曲情報</UButton
      >
    </div>
  </ActionPanel>
  <p v-if="desktop && status.failed" role="alert" class="text-sm text-error">
    お気に入りを保存できませんでした。もう一度お試しください。
  </p>
</template>
