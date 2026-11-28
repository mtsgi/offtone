<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { computed } from "vue";
import { matchesTrack } from "../lib/music-catalog";
import { useFavoritesStore } from "../stores/favorites";
import { useLibraryStore } from "../stores/library";
import { usePlayerStore } from "../stores/player";
import TrackList from "./TrackList.vue";

const props = defineProps<{ query: string }>();
const favorites = useFavoritesStore();
const library = useLibraryStore();
const player = usePlayerStore();
const results = computed(() =>
  favorites.tracks.filter((track) => matchesTrack(track, props.query)),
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
      <div v-if="favorites.tracks.length" class="space-y-1">
        <UButton
          icon="i-lucide-play"
          class="min-h-11"
          aria-describedby="play-favorites-description"
          @click="favorites.playAll"
          >お気に入りをすべて再生</UButton
        >
        <p id="play-favorites-description" class="text-sm text-muted">
          現在のキューを置き換え、見つかったお気に入り全
          {{ favorites.tracks.length }} 曲を登録の新しい順に再生します。
          <span v-if="player.shuffle">シャッフルを解除します。</span>
          <span v-if="player.repeat === 'one'">1曲リピートを解除します。</span>
          <span v-if="player.repeat === 'all'">全曲リピートを維持します。</span>
        </p>
      </div>
      <p v-if="favorites.missingCount" class="text-sm text-muted" role="status">
        見つからないお気に入りが
        {{ favorites.missingCount }} 曲あります。フォルダーを更新して曲が見つかると再表示されます。
      </p>
      <p v-else-if="!favorites.tracks.length" class="py-6 text-sm text-muted">
        お気に入りはまだありません。曲の操作メニューや再生中の画面から登録できます。
      </p>
      <p v-if="favorites.tracks.length && !results.length" class="py-6 text-sm text-muted">
        検索に一致するお気に入りがありません。
      </p>
      <TrackList :tracks="results" />
    </template>
  </div>
</template>
