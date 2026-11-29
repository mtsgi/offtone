<script setup vapor lang="ts">
import { computed, ref, shallowRef, useId, watch } from "vue";
import {
  PLAY_HISTORY_LIMIT,
  listPlayStats,
  type PlayStats,
  type PlayStatsOrder,
} from "../lib/play-history";
import { useLibraryStore } from "../stores/library";
import { usePlayHistoryStore } from "../stores/play-history";
import { usePlayerStore } from "../stores/player";
import TrackList from "./TrackList.vue";

const LIST_LIMIT = 100;
const dateFormat = new Intl.DateTimeFormat("ja-JP", { dateStyle: "short", timeStyle: "short" });
const orders = [
  { id: "recent", label: "最近聴いた曲" },
  { id: "most-played", label: "よく聴く曲" },
] as const;

const library = useLibraryStore();
const history = usePlayHistoryStore();
const player = usePlayerStore();
const playDescription = useId();
const open = ref(false);
const order = ref<PlayStatsOrder>("recent");
const rows = shallowRef<PlayStats[]>([]);
const loading = ref(false);
const loadFailed = ref(false);
const retry = ref(0);
const root = computed(() =>
  open.value && !library.busy && !library.needsPermission ? library.rootId : undefined,
);
const revision = computed(() => root.value && history.revisions.get(root.value));
const clearing = computed(() => !!root.value && history.clearing.has(root.value));
const writeError = computed(() => library.rootId && history.errors.get(library.rootId));
const clearError = computed(() => library.rootId && history.clearErrors.get(library.rootId));
const tracksById = computed(() => new Map(player.tracks.map((track) => [track.id, track])));
const statsById = computed(() => new Map(rows.value.map((stats) => [stats.trackId, stats])));
const playable = computed(() =>
  rows.value.flatMap(({ trackId }) => {
    const track = tracksById.value.get(trackId);
    return track ? [track] : [];
  }),
);
const missing = computed(() => rows.value.filter(({ trackId }) => !tracksById.value.has(trackId)));

watch(
  [root, () => library.rootRevision, order, revision, retry],
  async ([rootId, rootRevision, sort], previous, onCleanup) => {
    if (rootId !== previous[0] || rootRevision !== previous[1] || sort !== previous[2])
      rows.value = [];
    loadFailed.value = false;
    loading.value = !!rootId;
    if (!rootId) return;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    try {
      const result = await listPlayStats(rootId, sort, LIST_LIMIT);
      if (!stale) rows.value = result;
    } catch {
      if (!stale) loadFailed.value = true;
    } finally {
      if (!stale) loading.value = false;
    }
  },
);

function onToggle(event: ToggleEvent) {
  open.value = (event.currentTarget as HTMLDetailsElement).open;
}

function detail(stats: PlayStats | undefined): string {
  return stats ? `${stats.playCount} 回 · 最終再生 ${dateFormat.format(stats.lastPlayedAt)}` : "";
}

function clear() {
  const rootId = root.value;
  if (
    rootId &&
    window.confirm(`「${library.folderName}」の再生履歴と再生回数をすべて削除しますか？`)
  )
    void history.clear(rootId);
}
</script>

<template>
  <details class="rounded-lg border border-default" @toggle="onToggle">
    <summary class="min-h-11 cursor-pointer px-3 py-3 text-sm font-semibold">再生履歴</summary>
    <section v-if="open" aria-label="再生履歴" class="space-y-3 border-t border-default p-3">
      <p class="text-sm text-muted">
        フォルダーごとに最新
        {{ PLAY_HISTORY_LIMIT.toLocaleString("ja-JP") }} 件の再生履歴を保存します。
        再生回数は履歴の削除までの累計です。各一覧には上位 {{ LIST_LIMIT }} 曲を表示します。
      </p>
      <p v-if="writeError" role="alert" class="text-sm text-error">{{ writeError }}</p>
      <p v-if="clearError" role="alert" class="text-sm text-error">{{ clearError }}</p>
      <p v-if="library.needsPermission" class="text-sm text-muted">
        再生履歴を表示するには、フォルダーへのアクセスを許可してください。
      </p>
      <p v-else-if="library.busy" role="status" class="text-sm text-muted">
        フォルダーを読み込んでいます。
      </p>
      <p v-else-if="!root" class="text-sm text-muted">
        再生履歴を利用するには、音楽フォルダーを選択して保存してください。
      </p>
      <template v-else>
        <div class="flex flex-wrap gap-2" role="group" aria-label="再生履歴の並び順">
          <UButton
            v-for="option in orders"
            :key="option.id"
            color="neutral"
            :variant="order === option.id ? 'soft' : 'ghost'"
            :aria-pressed="order === option.id"
            class="min-h-11"
            @click="order = option.id"
          >
            {{ option.label }}
          </UButton>
        </div>
        <div v-if="loadFailed" class="flex flex-wrap items-center gap-2">
          <p role="alert" class="text-sm text-error">再生履歴を読み込めませんでした。</p>
          <UButton color="neutral" variant="outline" @click="retry++">再試行</UButton>
        </div>
        <p v-else-if="loading && !rows.length" role="status" class="text-sm text-muted">
          再生履歴を読み込んでいます。
        </p>
        <p v-else-if="!rows.length" class="text-sm text-muted">再生履歴がありません。</p>
        <template v-if="playable.length">
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-play"
            class="min-h-11"
            :aria-describedby="playDescription"
            @click="player.playTrackList(playable)"
          >
            この一覧を再生
          </UButton>
          <p :id="playDescription" class="text-sm text-muted">
            現在のキューを置き換え、見つかった {{ playable.length }} 曲を一覧順で再生します。
            <span v-if="player.shuffle">シャッフルを解除します。</span>
            <span v-if="player.repeat === 'one'">1曲リピートを解除します。</span>
            <span v-if="player.repeat === 'all'">全曲リピートを維持します。</span>
          </p>
          <TrackList :tracks="playable">
            <template #track-detail="{ track }">
              {{ detail(statsById.get(track.id ?? "")) }}
            </template>
          </TrackList>
        </template>
        <template v-if="missing.length">
          <h3 class="text-sm font-medium">フォルダー内で見つからない曲</h3>
          <ul class="space-y-2 text-sm text-muted">
            <li v-for="stats in missing" :key="stats.trackId" class="wrap-anywhere">
              <span class="block">{{ JSON.parse(stats.trackId)[1] }}</span>
              <span class="text-xs">{{ detail(stats) }}</span>
            </li>
          </ul>
        </template>
        <UButton
          color="error"
          variant="outline"
          class="min-h-11"
          :loading="clearing"
          :disabled="clearing"
          @click="clear"
        >
          再生履歴と回数を削除
        </UButton>
      </template>
    </section>
  </details>
</template>
