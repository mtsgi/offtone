<script setup vapor lang="ts">
import UAlert from "@nuxt/ui/components/Alert.vue";
import UBadge from "@nuxt/ui/components/Badge.vue";
import UButton from "@nuxt/ui/components/Button.vue";
import UEmpty from "@nuxt/ui/components/Empty.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import UTabs from "@nuxt/ui/components/Tabs.vue";
import { computed, onScopeDispose, ref, shallowRef, watch, watchEffect } from "vue";
import type { Page } from "../lib/view-history";
import {
  INSIGHTS_PERIODS,
  buildInsightsReport,
  formatFullLocalDate,
  formatListeningDuration,
  resolvePeriodWindow,
  type InsightsPeriod,
  type RankedTrackItem,
} from "../lib/insights-report";
import {
  formatLocalDate,
  loadInsightsSnapshot,
  type InsightsSnapshot,
} from "../lib/listening-insights";
import { useInsightsStore } from "../stores/insights";
import { useLibraryStore } from "../stores/library";
import { usePlayerStore } from "../stores/player";
import { useSettingsStore } from "../stores/settings";
import ArtworkImage from "./ArtworkImage.vue";
import InsightsActivityChart from "./InsightsActivityChart.vue";

const emit = defineEmits<{ navigate: [page: Page] }>();

type RankingTab = "tracks" | "artists" | "albums";
const rankingTabs = [
  { value: "tracks", label: "曲" },
  { value: "artists", label: "アーティスト" },
  { value: "albums", label: "アルバム" },
] as const;

const INITIAL_RANKING_LIMIT = 10;
const EXPANDED_RANKING_LIMIT = 50;

const library = useLibraryStore();
const player = usePlayerStore();
const settings = useSettingsStore();
const insights = useInsightsStore();

const period = ref<InsightsPeriod>("week");
const rankingTab = ref<RankingTab>("tracks");
const expanded = ref(false);
const snapshot = shallowRef<InsightsSnapshot>();
const loading = ref(false);
const failed = ref(false);
const reloadNonce = ref(0);

const rootId = computed(() => (library.needsPermission ? undefined : library.rootId));
const revision = computed(() => (rootId.value ? insights.revisions.get(rootId.value) : undefined));
const cleared = computed(() => (rootId.value ? insights.clears.get(rootId.value) : undefined));

let generation = 0;

watch(
  [rootId, () => library.rootRevision, cleared],
  () => {
    generation++;
    snapshot.value = undefined;
    failed.value = false;
    loading.value = false;
    expanded.value = false;
  },
  { flush: "sync" },
);

watch([period, rankingTab], () => {
  expanded.value = false;
});

onScopeDispose(() => {
  generation++;
});

watchEffect(() => {
  const activeRoot = rootId.value;
  const activePeriod = period.value;
  // Track store revisions and manual retry trigger.
  void revision.value;
  void reloadNonce.value;

  if (!activeRoot || library.busy) return;

  const win = resolvePeriodWindow(activePeriod);
  const visit = ++generation;
  loading.value = true;
  failed.value = false;

  void loadInsightsSnapshot(activeRoot, {
    startDate: activePeriod === "all" ? undefined : win.chartStartDate,
    endDate: activePeriod === "all" ? undefined : win.chartEndDate,
    includeTotals: activePeriod === "all",
  })
    .then((result) => {
      if (visit !== generation) return;
      snapshot.value = result;
    })
    .catch(() => {
      if (visit !== generation) return;
      failed.value = true;
    })
    .finally(() => {
      if (visit === generation) loading.value = false;
    });
});

const report = computed(() => {
  if (!snapshot.value) return undefined;
  return buildInsightsReport(snapshot.value, period.value, player.tracks, {
    albumGrouping: settings.albumGrouping,
  });
});

const trackingStartLabel = computed(() => {
  const started = report.value?.meta.trackingStartedAt;
  return started !== undefined ? formatFullLocalDate(formatLocalDate(started)) : undefined;
});

const visibleLimit = computed(() =>
  expanded.value ? EXPANDED_RANKING_LIMIT : INITIAL_RANKING_LIMIT,
);

const visibleTracks = computed(() => report.value?.tracks.slice(0, visibleLimit.value) ?? []);
const visibleArtists = computed(() => report.value?.artists.slice(0, visibleLimit.value) ?? []);
const visibleAlbums = computed(() => report.value?.albums.slice(0, visibleLimit.value) ?? []);

const activeTotalRankingCount = computed(() => {
  if (!report.value) return 0;
  if (rankingTab.value === "tracks") return report.value.tracks.length;
  if (rankingTab.value === "artists") return report.value.artists.length;
  return report.value.albums.length;
});

function setPeriod(value: string | number) {
  if (INSIGHTS_PERIODS.some((item) => item.value === value)) {
    period.value = value as InsightsPeriod;
  }
}

function setRankingTab(value: string | number) {
  if (rankingTabs.some((item) => item.value === value)) {
    rankingTab.value = value as RankingTab;
  }
}

function retry() {
  reloadNonce.value++;
}

function playRankedTrack(item: RankedTrackItem) {
  if (!item.track) return;
  const target = player.resolveTrack(item.track);
  if (target) void player.playAt(player.tracks.indexOf(target));
}

function openArtist(key: string) {
  emit("navigate", { screen: "library", tab: "artists", group: key });
}

function openAlbum(key: string) {
  emit("navigate", { screen: "library", tab: "albums", group: key });
}

function resetInsights() {
  if (
    library.rootId &&
    window.confirm(
      `「${library.folderName}」のリスニング統計（実聴時間・日別集計）をすべてリセットしますか？\n※ 再生履歴・累積再生回数は保持されます。`,
    )
  ) {
    void insights.clear(library.rootId);
  }
}
</script>

<template>
  <section aria-label="リスニング統計" class="space-y-6">
    <template v-if="library.rootId">
      <p
        v-for="message in [
          insights.errors.get(library.rootId),
          insights.clearErrors.get(library.rootId),
        ].filter(Boolean)"
        :key="message"
        role="alert"
        class="text-sm text-error"
      >
        {{ message }}
      </p>
    </template>

    <p v-if="!library.rootId && !library.needsPermission" class="text-sm text-muted">
      リスニング統計を使うには音楽フォルダーを選択してください。
    </p>

    <template v-else-if="rootId">
      <div class="space-y-2">
        <UTabs
          :items="[...INSIGHTS_PERIODS]"
          :model-value="period"
          :content="false"
          variant="pill"
          size="sm"
          aria-label="集計期間"
          :ui="{ list: 'w-full', trigger: 'min-h-11 flex-1 px-1.5 text-xs sm:text-sm' }"
          @update:model-value="setPeriod"
        />
        <div
          v-if="report"
          class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted"
        >
          <span>対象期間：{{ report.window.label }}</span>
          <span v-if="trackingStartLabel">記録開始：{{ trackingStartLabel }}</span>
        </div>
      </div>

      <UAlert
        v-if="failed"
        color="error"
        title="リスニング統計を読み込めませんでした。"
        role="alert"
      >
        <template #actions>
          <UButton color="neutral" variant="outline" class="min-h-11" @click="retry">
            再試行
          </UButton>
        </template>
      </UAlert>

      <p v-else-if="(loading || library.busy) && !report" role="status" class="text-sm text-muted">
        読み込み中…
      </p>

      <template v-else-if="report">
        <p v-if="library.analysis.active" role="status" class="text-xs text-muted">
          タグ解析中のため、アーティスト・アルバム集計は解析完了後に更新される場合があります。
        </p>

        <p v-if="report.detailedTruncated && report.meta.detailedSince" class="text-xs text-muted">
          曲・アーティスト・アルバムの詳細履歴は
          {{ formatFullLocalDate(report.meta.detailedSince) }}
          以降を保持しています（全期間の累計は保持されます）。
        </p>

        <UEmpty
          v-if="!report.hasData"
          icon="i-lucide-chart-no-axes-column-increasing"
          title="この期間のリスニング統計がありません"
          :description="
            trackingStartLabel
              ? '対象期間に記録された再生データがありません。別の期間に切り替えるか、曲を再生してください。'
              : '曲を再生すると、実聴時間やよく聴くアーティストがローカルに記録されます。記録開始前の再生時間は推測補完されません。'
          "
          variant="subtle"
        />

        <template v-else>
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-4" data-insights-kpis>
            <div class="rounded-xl border border-default bg-default p-4">
              <div class="flex items-center gap-1.5 text-xs text-muted">
                <UIcon name="i-lucide-timer" class="text-primary" aria-hidden="true" />
                <span>再生時間</span>
              </div>
              <p class="mt-1 text-xl font-semibold tabular-nums">
                {{ formatListeningDuration(report.totalListenedMs) }}
              </p>
            </div>
            <div class="rounded-xl border border-default bg-default p-4">
              <div class="flex items-center gap-1.5 text-xs text-muted">
                <UIcon name="i-lucide-play" class="text-primary" aria-hidden="true" />
                <span>再生回数</span>
              </div>
              <p class="mt-1 text-xl font-semibold tabular-nums">{{ report.totalPlayCount }} 回</p>
            </div>
            <div class="rounded-xl border border-default bg-default p-4">
              <div class="flex items-center gap-1.5 text-xs text-muted">
                <UIcon name="i-lucide-music-2" class="text-primary" aria-hidden="true" />
                <span>聴いた曲数</span>
              </div>
              <p class="mt-1 text-xl font-semibold tabular-nums">
                {{ report.uniqueTrackCount }} 曲
              </p>
            </div>
            <div class="rounded-xl border border-default bg-default p-4">
              <div class="flex items-center gap-1.5 text-xs text-muted">
                <UIcon name="i-lucide-history" class="text-primary" aria-hidden="true" />
                <span>聴いた日数</span>
              </div>
              <p class="mt-1 text-xl font-semibold tabular-nums">{{ report.activeDays }} 日</p>
            </div>
          </div>

          <InsightsActivityChart
            :period="period"
            :mode="report.chartMode"
            :points="report.chartPoints"
            :heatmap-weeks="report.heatmapWeeks"
          />

          <section aria-labelledby="insights-ranking-heading" class="space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 id="insights-ranking-heading" class="font-semibold">ランキング</h3>
              <span class="text-xs text-muted">実聴時間順</span>
            </div>

            <UTabs
              :items="[...rankingTabs]"
              :model-value="rankingTab"
              :content="false"
              variant="link"
              size="sm"
              aria-label="ランキング種別"
              :ui="{ list: 'w-full', trigger: 'min-h-11 flex-1 px-2 text-xs sm:text-sm' }"
              @update:model-value="setRankingTab"
            />

            <ol
              v-if="rankingTab === 'tracks'"
              class="divide-y divide-default rounded-xl border border-default bg-default"
              data-insights-ranking="tracks"
            >
              <li
                v-for="(item, index) in visibleTracks"
                :key="item.trackId"
                class="flex items-center gap-3 px-3 py-2.5"
              >
                <span
                  class="w-6 shrink-0 text-center text-sm font-semibold text-muted tabular-nums"
                >
                  {{ index + 1 }}
                </span>
                <span
                  class="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-elevated"
                  aria-hidden="true"
                >
                  <UIcon name="i-lucide-music-2" class="text-muted" />
                  <ArtworkImage :src="item.artworkUrl" />
                </span>
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex items-center gap-2">
                    <span class="truncate font-medium">{{ item.title }}</span>
                    <UBadge v-if="item.missingPath" color="neutral" variant="subtle" size="xs">
                      未検出
                    </UBadge>
                  </div>
                  <p class="truncate text-xs text-muted">
                    {{
                      item.missingPath
                        ? `${item.missingPath} · フォルダー内で見つかりません`
                        : item.artist
                    }}
                  </p>
                  <div class="flex items-center gap-2">
                    <div
                      class="h-1.5 flex-1 overflow-hidden rounded-full bg-elevated"
                      aria-hidden="true"
                    >
                      <div
                        class="h-full rounded-full bg-primary"
                        :style="{ width: `${Math.max(4, Math.round(item.share * 100))}%` }"
                      />
                    </div>
                    <span class="shrink-0 text-xs text-muted tabular-nums">
                      {{ formatListeningDuration(item.listenedMs) }} · {{ item.playCount }} 回
                    </span>
                  </div>
                </div>
                <UButton
                  v-if="item.track"
                  color="neutral"
                  variant="ghost"
                  icon="i-lucide-play"
                  class="min-h-11 min-w-11 shrink-0 justify-center"
                  :aria-label="`${item.title} を再生`"
                  @click="playRankedTrack(item)"
                />
              </li>
            </ol>

            <template v-else-if="rankingTab === 'artists'">
              <ol
                v-if="visibleArtists.length"
                class="divide-y divide-default rounded-xl border border-default bg-default"
                data-insights-ranking="artists"
              >
                <li v-for="(item, index) in visibleArtists" :key="item.key">
                  <button
                    type="button"
                    class="flex min-h-16 w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-elevated/50 focus-visible:outline-2 focus-visible:outline-primary"
                    @click="openArtist(item.key)"
                  >
                    <span
                      class="w-6 shrink-0 text-center text-sm font-semibold text-muted tabular-nums"
                    >
                      {{ index + 1 }}
                    </span>
                    <span
                      class="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-elevated"
                      aria-hidden="true"
                    >
                      <UIcon name="i-lucide-user" class="text-muted" />
                      <ArtworkImage :src="item.artworkUrl" />
                    </span>
                    <div class="min-w-0 flex-1 space-y-1">
                      <span class="block truncate font-medium">{{ item.name }}</span>
                      <div class="flex items-center gap-2">
                        <div
                          class="h-1.5 flex-1 overflow-hidden rounded-full bg-elevated"
                          aria-hidden="true"
                        >
                          <div
                            class="h-full rounded-full bg-primary"
                            :style="{ width: `${Math.max(4, Math.round(item.share * 100))}%` }"
                          />
                        </div>
                        <span class="shrink-0 text-xs text-muted tabular-nums">
                          {{ formatListeningDuration(item.listenedMs) }} · {{ item.playCount }} 回 ·
                          {{ item.trackCount }} 曲
                        </span>
                      </div>
                    </div>
                    <UIcon
                      name="i-lucide-chevron-right"
                      class="shrink-0 text-muted"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              </ol>
              <p v-else class="text-sm text-muted">
                現在フォルダー内の曲から集計できるアーティストがありません。
              </p>
            </template>

            <template v-else>
              <ol
                v-if="visibleAlbums.length"
                class="divide-y divide-default rounded-xl border border-default bg-default"
                data-insights-ranking="albums"
              >
                <li v-for="(item, index) in visibleAlbums" :key="item.key">
                  <button
                    type="button"
                    class="flex min-h-16 w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-elevated/50 focus-visible:outline-2 focus-visible:outline-primary"
                    @click="openAlbum(item.key)"
                  >
                    <span
                      class="w-6 shrink-0 text-center text-sm font-semibold text-muted tabular-nums"
                    >
                      {{ index + 1 }}
                    </span>
                    <span
                      class="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-elevated"
                      aria-hidden="true"
                    >
                      <UIcon name="i-lucide-disc-3" class="text-muted" />
                      <ArtworkImage :src="item.artworkUrl" />
                    </span>
                    <div class="min-w-0 flex-1 space-y-1">
                      <span class="block truncate font-medium">{{ item.name }}</span>
                      <p v-if="item.subtitle" class="truncate text-xs text-muted">
                        {{ item.subtitle }}
                      </p>
                      <div class="flex items-center gap-2">
                        <div
                          class="h-1.5 flex-1 overflow-hidden rounded-full bg-elevated"
                          aria-hidden="true"
                        >
                          <div
                            class="h-full rounded-full bg-primary"
                            :style="{ width: `${Math.max(4, Math.round(item.share * 100))}%` }"
                          />
                        </div>
                        <span class="shrink-0 text-xs text-muted tabular-nums">
                          {{ formatListeningDuration(item.listenedMs) }} · {{ item.playCount }} 回
                        </span>
                      </div>
                    </div>
                    <UIcon
                      name="i-lucide-chevron-right"
                      class="shrink-0 text-muted"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              </ol>
              <p v-else class="text-sm text-muted">アルバムタグ付きの曲がこの期間にありません。</p>
            </template>

            <UButton
              v-if="activeTotalRankingCount > INITIAL_RANKING_LIMIT"
              color="neutral"
              variant="subtle"
              class="min-h-11 w-full justify-center"
              @click="expanded = !expanded"
            >
              {{
                expanded
                  ? "上位10件に戻す"
                  : `さらに表示（全 ${Math.min(activeTotalRankingCount, EXPANDED_RANKING_LIMIT)} 件）`
              }}
            </UButton>

            <div
              v-if="
                (rankingTab !== 'tracks' && report.missingTrackCount > 0) ||
                (rankingTab === 'albums' && report.untaggedAlbumTrackCount > 0)
              "
              class="space-y-1 text-xs text-muted"
            >
              <p v-if="report.missingTrackCount > 0">
                ※ 現在フォルダー内で見つからない
                {{ report.missingTrackCount }} 曲（{{
                  formatListeningDuration(report.missingListenedMs)
                }}）は、アーティスト・アルバム別ランキングには含まれません。
              </p>
              <p v-if="rankingTab === 'albums' && report.untaggedAlbumTrackCount > 0">
                ※ アルバムタグが設定されていない
                {{ report.untaggedAlbumTrackCount }} 曲はアルバム別ランキングから除外しています。
              </p>
            </div>
          </section>
        </template>
      </template>

      <div
        v-if="library.rootId && (report?.hasData || report?.meta.trackingStartedAt || failed)"
        class="border-t border-default pt-4"
      >
        <UButton
          color="error"
          variant="ghost"
          icon="i-lucide-trash-2"
          class="min-h-11"
          :disabled="insights.clearing.has(library.rootId)"
          @click="resetInsights"
        >
          このフォルダーのリスニング統計をリセット
        </UButton>
      </div>
    </template>
  </section>
</template>
