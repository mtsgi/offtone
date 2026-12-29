<script setup vapor lang="ts">
import DiagnosticsPanel from "./DiagnosticsPanel.vue";
import AudioVisualizerControls from "./AudioVisualizerControls.vue";
import UContainer from "@nuxt/ui/components/Container.vue";
import UButton from "@nuxt/ui/components/Button.vue";
import { computed, onMounted, onScopeDispose, ref, watchEffect } from "vue";
import { storeToRefs } from "pinia";
import { formatFullLocalDate } from "../lib/insights-report";
import { formatLocalDate, getInsightsMeta } from "../lib/listening-insights";
import { useInsightsStore } from "../stores/insights";
import { useLibraryStore } from "../stores/library";
import { useSettingsStore } from "../stores/settings";
import type { AlbumGrouping } from "../lib/music-catalog";
import { SORT_KEYS, SORT_LABELS, type SortView, type Theme } from "../lib/settings";

const emit = defineEmits<{ back: [] }>();
const settings = useSettingsStore();
const library = useLibraryStore();
const insights = useInsightsStore();
const { albumGrouping, librarySort, theme, ready, saving, saveFailed, status } =
  storeToRefs(settings);
const heading = ref<HTMLHeadingElement>();
const trackingStartedAt = ref<number>();
const resetNotice = ref("");
let metaGeneration = 0;

onScopeDispose(() => {
  metaGeneration++;
});

watchEffect(() => {
  const rootId = library.needsPermission ? undefined : library.rootId;
  const revision = rootId ? insights.revisions.get(rootId) : undefined;
  void revision;
  trackingStartedAt.value = undefined;
  if (!rootId) return;
  const visit = ++metaGeneration;
  void getInsightsMeta(rootId)
    .then((meta) => {
      if (visit === metaGeneration) trackingStartedAt.value = meta.trackingStartedAt;
    })
    .catch(() => {
      if (visit === metaGeneration) trackingStartedAt.value = undefined;
    });
});

const trackingStartLabel = computed(() =>
  trackingStartedAt.value !== undefined
    ? formatFullLocalDate(formatLocalDate(trackingStartedAt.value))
    : undefined,
);

async function resetInsights() {
  const rootId = library.rootId;
  if (
    !rootId ||
    !window.confirm(
      `「${library.folderName}」のリスニング統計（実聴時間・日別集計）をすべてリセットしますか？\n※ 再生履歴・累積再生回数は保持されます。`,
    )
  ) {
    return;
  }
  resetNotice.value = "";
  await insights.clear(rootId);
  if (!insights.clearErrors.get(rootId)) {
    resetNotice.value = "リスニング統計をリセットしました。";
  }
}

const choices: { value: AlbumGrouping; label: string; description: string }[] = [
  {
    value: "metadata",
    label: "タグ優先（初期設定）",
    description: "アルバム名とアーティストで分類",
  },
  {
    value: "folder",
    label: "フォルダー優先",
    description: "フォルダーとアルバム名で分類",
  },
];
const sortViews: { id: SortView; label: string }[] = [
  { id: "tracks", label: "曲" },
  { id: "albums", label: "アルバム" },
  { id: "artists", label: "アーティスト" },
];
const themeChoices: { value: Theme; label: string }[] = [
  { value: "system", label: "システム設定に合わせる（初期設定）" },
  { value: "light", label: "ライト" },
  { value: "dark", label: "ダーク" },
];
const selectClass =
  "mt-1 block min-h-11 w-full rounded-md border border-(--ui-text-muted) bg-default px-3 text-base text-default focus-visible:outline-2 focus-visible:outline-primary";
onMounted(() => heading.value?.focus());
</script>

<template>
  <UContainer
    as="main"
    class="w-full max-w-3xl flex-1 space-y-6 py-6"
    aria-labelledby="settings-title"
  >
    <div class="space-y-3">
      <UButton
        color="neutral"
        variant="ghost"
        icon="i-lucide-arrow-left"
        class="min-h-11"
        @click="emit('back')"
      >
        戻る
      </UButton>
      <h2
        id="settings-title"
        ref="heading"
        tabindex="-1"
        class="text-xl font-semibold focus-visible:outline-2"
      >
        設定
      </h2>
    </div>
    <div
      class="flex flex-wrap items-center gap-2 bg-default py-2"
      :class="{ 'sr-only': ready && !saving && !status, 'sticky top-0 z-20': saving || saveFailed }"
    >
      <p
        role="status"
        class="text-sm"
        :class="saveFailed ? 'font-medium text-default' : 'text-muted'"
      >
        {{ !ready ? "設定を読み込んでいます。" : saving ? "設定を保存しています。" : status }}
      </p>
      <UButton
        v-if="saveFailed"
        color="neutral"
        variant="outline"
        class="min-h-11"
        @click="settings.retrySave()"
        >保存を再試行</UButton
      >
    </div>
    <section aria-labelledby="settings-library" class="space-y-4">
      <h3 id="settings-library" class="font-semibold">ライブラリ</h3>
      <fieldset class="space-y-3" :disabled="!ready" aria-describedby="grouping-note">
        <legend class="mb-3 font-medium">アルバムの分類方式</legend>
        <label
          v-for="choice in choices"
          :key="choice.value"
          class="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-default p-4 has-checked:border-primary has-focus-visible:outline-2"
        >
          <input
            type="radio"
            name="album-grouping"
            :value="choice.value"
            :checked="albumGrouping === choice.value"
            class="mt-1 shrink-0 accent-primary"
            @change="settings.setAlbumGrouping(choice.value)"
          />
          <span class="min-w-0 space-y-1">
            <span class="block font-medium">{{ choice.label }}</span>
            <span class="block text-sm text-muted">{{ choice.description }}</span>
          </span>
        </label>
      </fieldset>
      <details id="grouping-note" class="text-sm text-muted">
        <summary class="cursor-pointer py-3">分類の詳細</summary>
        <p>
          フォルダー優先でアルバム名がない曲は、誤ってまとめないよう1曲ずつ表示します。分類を変えても、音楽タグやファイル、再生キューは変更しません。
        </p>
      </details>
      <fieldset
        v-for="view in sortViews"
        :key="view.id"
        :disabled="!ready"
        class="grid gap-3 min-[320px]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] sm:grid-cols-2"
      >
        <legend class="mb-2 font-medium">{{ view.label }}の並び順</legend>
        <label class="min-w-0 text-sm">
          並び替えの基準
          <select
            :class="selectClass"
            :value="librarySort[view.id].key"
            @change="settings.setSortKey(view.id, ($event.target as HTMLSelectElement).value)"
          >
            <option v-for="key in SORT_KEYS[view.id]" :key="key" :value="key">
              {{ SORT_LABELS[key] }}
            </option>
          </select>
        </label>
        <label class="min-w-0 text-sm">
          昇順・降順
          <select
            :class="selectClass"
            :value="librarySort[view.id].direction"
            @change="settings.setSortDirection(view.id, ($event.target as HTMLSelectElement).value)"
          >
            <option value="asc">昇順</option>
            <option value="desc">降順</option>
          </select>
        </label>
      </fieldset>
    </section>
    <section aria-labelledby="settings-appearance" class="space-y-4">
      <h3 id="settings-appearance" class="font-semibold">外観</h3>
      <fieldset class="space-y-3" :disabled="!ready">
        <legend class="mb-3 font-medium">テーマ</legend>
        <label
          v-for="choice in themeChoices"
          :key="choice.value"
          class="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-default p-4 has-checked:border-primary has-focus-visible:outline-2"
        >
          <input
            type="radio"
            name="theme"
            :value="choice.value"
            :checked="theme === choice.value"
            class="shrink-0 accent-primary"
            @change="settings.setTheme(choice.value)"
          />
          <span class="font-medium">{{ choice.label }}</span>
        </label>
      </fieldset>
    </section>
    <section aria-labelledby="settings-visualizer" class="space-y-4">
      <h3 id="settings-visualizer" class="font-semibold">オーディオビジュアライザー</h3>
      <AudioVisualizerControls />
    </section>
    <section aria-labelledby="settings-insights" class="space-y-3">
      <h3 id="settings-insights" class="font-semibold">リスニング統計（Insights）</h3>
      <p v-if="!library.rootId" class="text-sm text-muted">
        音楽フォルダーを選択すると、フォルダーごとのリスニング統計を管理できます。
      </p>
      <template v-else>
        <p class="text-sm text-muted">
          対象フォルダー：「{{ library.folderName }}」
          <template v-if="trackingStartLabel">（記録開始：{{ trackingStartLabel }}）</template>
          <template v-else>（まだ統計が記録されていません）</template>
        </p>
        <p v-if="insights.clearErrors.get(library.rootId)" role="alert" class="text-sm text-error">
          {{ insights.clearErrors.get(library.rootId) }}
        </p>
        <p v-else-if="resetNotice" role="status" class="text-sm text-muted">
          {{ resetNotice }}
        </p>
        <UButton
          color="error"
          variant="outline"
          icon="i-lucide-trash-2"
          class="min-h-11"
          :disabled="insights.clearing.has(library.rootId)"
          @click="resetInsights"
        >
          リスニング統計をリセット
        </UButton>
      </template>
    </section>
    <DiagnosticsPanel />
  </UContainer>
</template>
