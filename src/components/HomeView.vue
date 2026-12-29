<script setup vapor lang="ts">
import UAlert from "@nuxt/ui/components/Alert.vue";
import UButton from "@nuxt/ui/components/Button.vue";
import UContainer from "@nuxt/ui/components/Container.vue";
import UEmpty from "@nuxt/ui/components/Empty.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import { computed, onScopeDispose, shallowRef, watch, watchEffect } from "vue";
import type { Page, HomeDetail } from "../lib/view-history";
import type { ListeningList } from "../composables/listening-activity";
import { formatListeningDuration, resolvePeriodWindow } from "../lib/insights-report";
import { loadDailyListeningSummary } from "../lib/listening-insights";
import { useInsightsStore } from "../stores/insights";
import { useLibraryStore } from "../stores/library";
import { usePlaylistsStore } from "../stores/playlists";
import AlbumGrid from "./AlbumGrid.vue";
import FavoritesView from "./FavoritesView.vue";
import InsightsView from "./InsightsView.vue";
import PlayHistory from "./PlayHistory.vue";
import TrackList from "./TrackList.vue";

const props = defineProps<{
  detail?: HomeDetail;
  recent: ListeningList;
  frequent: ListeningList;
}>();
const emit = defineEmits<{ navigate: [page: Page]; playlist: [id: string] }>();
const library = useLibraryStore();
const playlists = usePlaylistsStore();
const insights = useInsightsStore();
const shortcuts = [
  { key: "favorites", label: "お気に入り", icon: "i-lucide-heart" },
  { key: "playlists", label: "プレイリスト", icon: "i-lucide-list-music" },
  { key: "recent", label: "最近聴いた曲", icon: "i-lucide-history" },
  { key: "most-played", label: "よく聴く曲", icon: "i-lucide-chart-no-axes-column-increasing" },
] as const;
const labels: Record<HomeDetail, string> = {
  favorites: "お気に入り",
  recent: "最近聴いた曲",
  "most-played": "よく聴く曲",
  "recent-albums": "最近聴いたアルバム",
  insights: "リスニング統計",
};
const historyList = computed(() =>
  props.detail === "most-played" ? props.frequent : props.recent,
);
const sections = computed(
  () =>
    [
      { key: "recent", rows: props.recent.playable.value.slice(0, 5) },
      { key: "most-played", rows: props.frequent.playable.value.slice(0, 5) },
    ] as const,
);

const weekPreview = shallowRef<{ listenedMs: number; playCount: number }>();
let previewGeneration = 0;

watch(
  () => [library.rootId, library.rootRevision, library.needsPermission] as const,
  () => {
    previewGeneration++;
    weekPreview.value = undefined;
  },
  { flush: "sync" },
);

onScopeDispose(() => {
  previewGeneration++;
});

watchEffect(() => {
  const rootId = library.needsPermission ? undefined : library.rootId;
  const revision = rootId ? insights.revisions.get(rootId) : undefined;
  void revision;
  if (!rootId || library.busy || props.detail) return;
  const win = resolvePeriodWindow("week");
  const visit = ++previewGeneration;
  void loadDailyListeningSummary(rootId, win.startDate, win.endDate)
    .then((daily) => {
      if (visit !== previewGeneration) return;
      let listenedMs = 0;
      let playCount = 0;
      for (const day of daily) {
        listenedMs += day.listenedMs;
        playCount += day.playCount;
      }
      weekPreview.value = { listenedMs, playCount };
    })
    .catch(() => {
      if (visit === previewGeneration) weekPreview.value = undefined;
    });
});

const insightsSubtitle = computed(() => {
  const summary = weekPreview.value;
  if (!summary || (summary.listenedMs <= 0 && summary.playCount <= 0)) {
    return "実聴時間・ランキング・日別グラフを振り返る";
  }
  return `過去7日：${formatListeningDuration(summary.listenedMs)} · ${summary.playCount} 回再生`;
});

function open(detail: HomeDetail | "playlists") {
  emit("navigate", detail === "playlists" ? { screen: "playlists" } : { screen: "home", detail });
}
function openAlbum(group: string) {
  emit("navigate", { screen: "library", tab: "albums", group });
}
</script>

<template>
  <UContainer as="main" class="w-full max-w-6xl space-y-6 py-6">
    <div>
      <UButton
        v-if="detail"
        color="neutral"
        variant="ghost"
        icon="i-lucide-arrow-left"
        class="mb-2 min-h-11"
        @click="emit('navigate', { screen: 'home' })"
        >ホームに戻る</UButton
      >
      <h2 id="home-title" tabindex="-1" class="text-2xl font-semibold">
        {{ detail ? labels[detail] : "ホーム" }}
      </h2>
    </div>
    <template v-if="detail === 'favorites'"><FavoritesView /></template>
    <InsightsView v-else-if="detail === 'insights'" @navigate="emit('navigate', $event)" />
    <PlayHistory
      v-else-if="detail === 'recent' || detail === 'most-played'"
      :rows="historyList.rows.value"
      :loading="historyList.loading.value"
      :complete="historyList.complete.value"
      :failed="historyList.failed.value"
      @retry="historyList.retry"
    />
    <template v-else-if="detail === 'recent-albums'">
      <AlbumGrid :albums="recent.albums.value" @open="openAlbum" />
      <p
        v-if="!recent.albums.value.length && !recent.failed.value"
        role="status"
        class="text-sm text-muted"
      >
        {{ recent.loading.value ? "読み込み中…" : "最近聴いたアルバムはありません。" }}
      </p>
    </template>
    <template v-else>
      <UEmpty
        v-if="!library.directory && !library.needsPermission && !library.busy && library.supported"
        icon="i-lucide-folder-open"
        title="音楽フォルダーを選択"
        description="端末の MP3・M4A・FLAC を再生できます。"
        variant="subtle"
      >
        <template #actions
          ><UButton icon="i-lucide-folder-open" class="min-h-11" @click="library.selectFolder"
            >フォルダーを選択</UButton
          ></template
        >
      </UEmpty>
      <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <UButton
          v-for="item in shortcuts"
          :key="item.key"
          :data-home-link="item.key"
          color="neutral"
          variant="subtle"
          :icon="item.icon"
          class="min-h-16 justify-start gap-2 px-3 sm:px-4"
          :ui="{ leadingIcon: 'text-primary' }"
          @click="open(item.key)"
          >{{ item.label }}</UButton
        >
      </div>
      <button
        type="button"
        data-home-link="insights"
        class="flex min-h-16 w-full items-center gap-3 rounded-xl border border-default bg-default px-4 py-3 text-left transition-colors hover:bg-elevated/60 focus-visible:outline-2 focus-visible:outline-primary"
        @click="open('insights')"
      >
        <span
          class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <UIcon name="i-lucide-chart-no-axes-column-increasing" class="size-5" />
        </span>
        <span class="min-w-0 flex-1">
          <span class="block font-medium">offtone Insights（リスニング統計）</span>
          <span class="block truncate text-xs text-muted">{{ insightsSubtitle }}</span>
        </span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-5 shrink-0 text-muted"
          aria-hidden="true"
        />
      </button>
      <section v-if="recent.albums.value.length" class="space-y-2">
        <div class="flex items-center justify-between">
          <h3 class="font-semibold">{{ labels["recent-albums"] }}</h3>
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-chevron-right"
            data-home-link="all-albums"
            aria-label="最近聴いたアルバムをすべて表示"
            class="size-11 justify-center"
            @click="open('recent-albums')"
          />
        </div>
        <AlbumGrid home-preview :albums="recent.albums.value.slice(0, 6)" @open="openAlbum" />
      </section>
      <div v-if="sections.some((section) => section.rows.length)" class="grid gap-6 lg:grid-cols-2">
        <template v-for="section in sections" :key="section.key">
          <section v-if="section.rows.length" class="min-w-0">
            <div class="flex items-center justify-between">
              <h3 class="font-semibold">{{ labels[section.key] }}</h3>
              <UButton
                color="neutral"
                variant="ghost"
                icon="i-lucide-chevron-right"
                :data-home-link="`all-${section.key}`"
                :aria-label="`${labels[section.key]}をすべて表示`"
                class="size-11 justify-center"
                @click="open(section.key)"
              />
            </div>
            <TrackList :tracks="section.rows" />
          </section>
        </template>
      </div>
      <section v-if="playlists.playlists.length" class="space-y-2">
        <div class="flex items-center justify-between">
          <h3 class="font-semibold">マイプレイリスト</h3>
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-chevron-right"
            data-home-link="all-playlists"
            aria-label="プレイリストをすべて表示"
            class="size-11 justify-center"
            @click="open('playlists')"
          />
        </div>
        <ul class="grid gap-2 sm:grid-cols-2">
          <li v-for="item in playlists.playlists.slice(0, 4)" :key="item.id" class="min-w-0">
            <UButton
              block
              color="neutral"
              variant="subtle"
              icon="i-lucide-list-music"
              class="min-h-12 justify-start"
              :disabled="playlists.pending"
              :data-home-link="`playlist-${item.id}`"
              @click="emit('playlist', item.id)"
              ><span class="truncate">{{ item.name }}</span></UButton
            >
          </li>
        </ul>
      </section>
      <p
        v-if="
          library.rootId &&
          !recent.loading.value &&
          !recent.rows.value.length &&
          !recent.failed.value
        "
        class="text-sm text-muted"
      >
        再生履歴がありません。
      </p>
      <p v-if="playlists.error" role="alert" class="text-sm text-error">{{ playlists.error }}</p>
    </template>
    <UAlert
      v-if="
        (!detail || detail === 'recent-albums') &&
        (recent.failed.value || (!detail && frequent.failed.value))
      "
      color="error"
      title="再生履歴を読み込めませんでした。"
      role="alert"
    >
      <template #actions
        ><UButton
          color="neutral"
          variant="outline"
          @click="
            recent.retry();
            frequent.retry();
          "
          >再試行</UButton
        ></template
      >
    </UAlert>
  </UContainer>
</template>
