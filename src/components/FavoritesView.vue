<script setup vapor lang="ts">
import UInput from "@nuxt/ui/components/Input.vue";
import UButton from "@nuxt/ui/components/Button.vue";
import { computed, ref } from "vue";
import { matchesTrack } from "../lib/music-catalog";
import { useFavoritesStore } from "../stores/favorites";
import { usePlayerStore } from "../stores/player";
import { useLibraryStore } from "../stores/library";
import ListPlayback from "./ListPlayback.vue";
import TrackList from "./TrackList.vue";

const player = usePlayerStore();
const query = ref("");
const favorites = useFavoritesStore();
const library = useLibraryStore();

const results = computed(() =>
  favorites.tracks.filter((track) => matchesTrack(track, query.value)),
);
</script>

<template>
  <div class="space-y-3">
    <p v-if="library.needsPermission" class="text-sm text-muted">
      お気に入りを表示するには、フォルダーへのアクセスを許可してください。
    </p>
    <p v-else-if="!library.rootId" class="text-sm text-muted">
      お気に入りを使うには、音楽フォルダーを開いて保存してください。
    </p>
    <p v-else-if="favorites.loading" class="text-sm text-muted" role="status">
      お気に入りを読み込んでいます。
    </p>
    <template v-else-if="favorites.loadError">
      <p class="text-sm text-error" role="alert">お気に入りを読み込めませんでした。</p>
      <UButton color="neutral" variant="outline" class="min-h-11" @click="favorites.retryLoad"
        >再読み込み</UButton
      >
    </template>
    <template v-else-if="favorites.loaded">
      <template v-if="favorites.tracks.length">
        <UInput
          id="favorite-search"
          v-model="query"
          type="search"
          icon="i-lucide-search"
          aria-label="お気に入りを検索"
          placeholder="お気に入りを検索"
          class="w-full"
          :ui="{ base: 'min-h-11' }"
        />
        <ListPlayback
          :label="query.trim() ? '検索結果を再生' : 'すべて再生'"
          :disabled="!results.length"
          :order="`${results.length} 曲を登録の新しい順`"
          @play="player.playTrackList(results)"
        />
      </template>
      <p v-if="favorites.missingCount" class="text-sm text-muted" role="status">
        見つからないお気に入りが
        {{ favorites.missingCount }} 曲あります。フォルダーを更新して曲が見つかると再表示されます。
      </p>
      <p v-else-if="!favorites.tracks.length" class="py-6 text-sm text-muted">
        お気に入りはまだありません。
      </p>
      <p v-if="favorites.tracks.length && !results.length" class="py-6 text-sm text-muted">
        検索に一致するお気に入りがありません。
      </p>
      <TrackList :tracks="results" />
    </template>
  </div>
</template>
