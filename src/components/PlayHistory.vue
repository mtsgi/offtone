<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { computed } from "vue";
import type { PlayStats } from "../lib/play-history";
import { useLibraryStore } from "../stores/library";
import { usePlayHistoryStore } from "../stores/play-history";
import { usePlayerStore } from "../stores/player";
import ListPlayback from "./ListPlayback.vue";
import TrackList from "./TrackList.vue";

const props = defineProps<{
  rows: PlayStats[];
  loading: boolean;
  failed: boolean;
  complete: boolean;
}>();
const emit = defineEmits<{ retry: [] }>();
const library = useLibraryStore();
const history = usePlayHistoryStore();
const player = usePlayerStore();
const dateFormat = new Intl.DateTimeFormat("ja-JP", { dateStyle: "short", timeStyle: "short" });
const byId = computed(() => new Map(player.tracks.map((track) => [track.id, track])));
const statsById = computed(() => new Map(props.rows.map((row) => [row.trackId, row])));
const playable = computed(() => props.rows.flatMap((row) => byId.value.get(row.trackId) ?? []));
const missing = computed(() => props.rows.filter((row) => !byId.value.has(row.trackId)));
function detail(stats?: PlayStats) {
  return stats ? `${stats.playCount} 回 · ${dateFormat.format(stats.lastPlayedAt)}` : "";
}
function clear() {
  if (
    library.rootId &&
    window.confirm(
      `「${library.folderName}」の再生履歴と再生回数をすべて削除しますか？（リスニング統計は保持されます）`,
    )
  )
    void history.clear(library.rootId);
}
</script>

<template>
  <section aria-label="再生履歴" class="space-y-3">
    <template v-if="library.rootId">
      <p
        v-for="message in [
          history.errors.get(library.rootId),
          history.clearErrors.get(library.rootId),
        ].filter(Boolean)"
        :key="message"
        role="alert"
        class="text-sm text-error"
      >
        {{ message }}
      </p>
    </template>
    <div v-if="failed" class="flex flex-wrap items-center gap-2">
      <p role="alert" class="text-sm text-error">再生履歴を読み込めませんでした。</p>
      <UButton color="neutral" variant="outline" @click="emit('retry')">再試行</UButton>
    </div>
    <p
      v-else-if="(loading || library.busy) && !rows.length"
      role="status"
      class="text-sm text-muted"
    >
      読み込み中…
    </p>
    <p v-else-if="!library.rootId && !library.needsPermission" class="text-sm text-muted">
      再生履歴を使うには音楽フォルダーを選択してください。
    </p>
    <p v-else-if="!library.needsPermission && !rows.length" class="text-sm text-muted">
      再生履歴がありません。
    </p>
    <template v-if="playable.length">
      <ListPlayback
        :order="`${playable.length} 曲を一覧順`"
        :disabled="!complete"
        @play="complete && player.playTrackList(playable)"
      />
      <TrackList :tracks="playable"
        ><template #track-detail="{ track }">{{
          detail(statsById.get(track.id ?? ""))
        }}</template></TrackList
      >
    </template>
    <template v-if="missing.length">
      <h3 class="text-sm font-medium">フォルダー内で見つからない曲</h3>
      <ul class="space-y-2 text-sm text-muted">
        <li v-for="stats in missing" :key="stats.trackId" class="wrap-anywhere">
          <span class="block">{{ JSON.parse(stats.trackId)[1] }}</span
          >{{ detail(stats) }}
        </li>
      </ul>
    </template>
    <UButton
      v-if="library.rootId && (rows.length || failed)"
      color="error"
      variant="ghost"
      class="min-h-11"
      :disabled="history.clearing.has(library.rootId)"
      @click="clear"
      >再生履歴と回数を削除</UButton
    >
  </section>
</template>
