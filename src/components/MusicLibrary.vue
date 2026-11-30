<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import UCard from "@nuxt/ui/components/Card.vue";
import UContainer from "@nuxt/ui/components/Container.vue";
import { storeToRefs } from "pinia";
import { useLibraryStore } from "../stores/library";
import { usePlayerStore } from "../stores/player";
import type { LibraryPage } from "../lib/view-history";
import LibraryBrowser from "./LibraryBrowser.vue";

defineProps<{ page: LibraryPage }>();
const query = defineModel<string>("query", { default: "" });
const emit = defineEmits<{ navigate: [page: LibraryPage] }>();
const library = useLibraryStore();
const player = usePlayerStore();
const {
  directory,
  rootId,
  folderName,
  busy,
  needsPermission,
  analysis,
  analysisStatus,
  analysisCancelled,
} = storeToRefs(library);
const { tracks } = storeToRefs(player);
</script>

<template>
  <UContainer as="main" class="w-full max-w-6xl flex-1 space-y-4 py-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0">
        <h2 id="library-title" tabindex="-1" class="text-2xl font-semibold">ライブラリ</h2>
        <p class="truncate text-sm text-muted">
          {{ folderName || "フォルダーが選択されていません" }}
          <span v-if="folderName && !needsPermission"> · 全 {{ tracks.length }} 曲</span>
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <UButton
          v-if="directory && !needsPermission"
          color="neutral"
          variant="outline"
          icon="i-lucide-refresh-cw"
          class="min-h-11"
          :disabled="busy"
          @click="library.refresh"
        >
          更新
        </UButton>
      </div>
    </div>

    <span role="status" aria-label="タグ解析の状態" class="sr-only">{{
      analysis.active
        ? "タグ解析を開始しました。"
        : analysisCancelled
          ? "タグ解析をキャンセルしました。"
          : analysis.total
            ? "タグ解析が終了しました。"
            : ""
    }}</span>
    <div v-if="analysis.active" class="flex items-center gap-3 text-sm text-muted">
      <span>タグを解析中 {{ analysis.done }} / {{ analysis.total }}</span>
      <UButton size="xs" color="neutral" variant="outline" @click="library.cancelAnalysis"
        >キャンセル</UButton
      >
    </div>
    <UButton
      v-if="analysisCancelled && !analysis.active && !busy"
      size="xs"
      color="neutral"
      variant="outline"
      @click="library.analyze"
      >タグ解析を再開</UButton
    >
    <p v-if="analysisStatus" class="text-sm text-muted" role="status">{{ analysisStatus }}</p>
    <p v-if="busy && tracks.length" class="text-sm text-muted" role="status">
      フォルダーを更新しています。
    </p>
    <UCard v-if="busy && !tracks.length" aria-live="polite"> フォルダーを読み込んでいます。 </UCard>
    <p v-if="!busy && !tracks.length && !needsPermission" class="text-sm text-muted">
      {{
        folderName
          ? "MP3・M4A・FLAC ファイルが見つかりませんでした。"
          : "音楽フォルダーを選択してください。"
      }}
    </p>
    <LibraryBrowser
      v-model:query="query"
      v-if="tracks.length || rootId"
      :tracks="tracks"
      :directory="directory"
      :page="page"
      @navigate="emit('navigate', $event)"
    />
  </UContainer>
</template>
