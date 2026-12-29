<script setup vapor lang="ts">
import { computed, ref, watch } from "vue";
import {
  formatListeningDuration,
  type InsightsChartPoint,
  type InsightsHeatmapCell,
  type InsightsPeriod,
} from "../lib/insights-report";

const props = defineProps<{
  period: InsightsPeriod;
  mode: "bars" | "heatmap";
  points: InsightsChartPoint[];
  heatmapWeeks: InsightsHeatmapCell[][];
}>();

const selectedKey = ref<string>();

watch(
  () => [props.period, props.mode, props.points, props.heatmapWeeks] as const,
  () => {
    selectedKey.value = undefined;
  },
);

const maxBarMs = computed(() => Math.max(1, ...props.points.map((point) => point.listenedMs)));

const selectedPoint = computed(() => {
  if (!props.points.length) return undefined;
  if (selectedKey.value) {
    const found = props.points.find((point) => point.key === selectedKey.value);
    if (found) return found;
  }
  const highlighted = props.points.find((point) => point.highlighted);
  if (highlighted) return highlighted;
  for (let i = props.points.length - 1; i >= 0; i--) {
    if (props.points[i]!.listenedMs > 0 || props.points[i]!.playCount > 0) return props.points[i];
  }
  return props.points[props.points.length - 1];
});

const selectedCell = computed(() => {
  const flat = props.heatmapWeeks.flat();
  if (!flat.length) return undefined;
  if (selectedKey.value) {
    const found = flat.find((cell) => cell.date === selectedKey.value);
    if (found) return found;
  }
  for (let i = flat.length - 1; i >= 0; i--) {
    if (flat[i]!.inRange && (flat[i]!.listenedMs > 0 || flat[i]!.playCount > 0)) return flat[i];
  }
  for (let i = flat.length - 1; i >= 0; i--) {
    if (flat[i]!.inRange) return flat[i];
  }
  return flat[flat.length - 1];
});

const chartHeading = computed(() => {
  if (props.period === "day") return "直近7日間の推移（今日を強調）";
  if (props.period === "week") return "日別リスニング時間（過去7日）";
  if (props.period === "month") return "日別リスニング時間（過去30日）";
  if (props.period === "year") return "直近16週間のカレンダー＆月別推移";
  return "直近16週間のカレンダー＆月別推移";
});

const weekdayLabels = ["日", "月", "火", "水", "木", "金", "土"] as const;

function barHeight(point: InsightsChartPoint): string {
  if (point.listenedMs <= 0) return "4%";
  const ratio = Math.max(0.08, point.listenedMs / maxBarMs.value);
  return `${Math.round(ratio * 100)}%`;
}

function showTick(index: number): boolean {
  const total = props.points.length;
  if (total <= 12) return true;
  if (index === 0 || index === total - 1) return true;
  return index % 5 === 0;
}

function heatmapClass(cell: InsightsHeatmapCell): string {
  if (!cell.inRange) return "bg-transparent border border-dashed border-default/40 opacity-35";
  if (cell.level === 4) return "bg-primary";
  if (cell.level === 3) return "bg-primary/75";
  if (cell.level === 2) return "bg-primary/45";
  if (cell.level === 1) return "bg-primary/20";
  return "bg-elevated";
}
</script>

<template>
  <section aria-labelledby="insights-activity-heading" class="space-y-4">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h3 id="insights-activity-heading" class="font-semibold">{{ chartHeading }}</h3>
      <p v-if="mode === 'bars' && selectedPoint" class="text-sm text-muted" role="status">
        {{ selectedPoint.label }}：{{ formatListeningDuration(selectedPoint.listenedMs) }}（{{
          selectedPoint.playCount
        }}
        回）
      </p>
      <p v-else-if="mode === 'heatmap' && selectedCell" class="text-sm text-muted" role="status">
        {{ selectedCell.label }}：{{ formatListeningDuration(selectedCell.listenedMs) }}（{{
          selectedCell.playCount
        }}
        回）
      </p>
    </div>

    <div
      v-if="mode === 'bars'"
      class="rounded-xl border border-default bg-default p-4"
      data-insights-chart="bars"
    >
      <div
        class="grid h-40 items-end gap-1 sm:gap-1.5"
        :style="{ gridTemplateColumns: `repeat(${Math.max(1, points.length)}, minmax(0, 1fr))` }"
      >
        <button
          v-for="point in points"
          :key="point.key"
          type="button"
          class="group flex h-full min-w-0 flex-col items-center justify-end gap-1 rounded focus-visible:outline-2 focus-visible:outline-primary"
          :aria-label="`${point.label} ${formatListeningDuration(point.listenedMs)} ${point.playCount}回`"
          :aria-pressed="selectedPoint?.key === point.key"
          @click="selectedKey = point.key"
          @focus="selectedKey = point.key"
        >
          <span class="flex h-32 w-full items-end justify-center">
            <span
              class="block w-full max-w-8 rounded-t transition-opacity"
              :class="
                point.highlighted || selectedPoint?.key === point.key
                  ? 'bg-primary'
                  : point.listenedMs > 0
                    ? 'bg-primary/55 group-hover:bg-primary/80'
                    : 'bg-elevated'
              "
              :style="{ height: barHeight(point) }"
            />
          </span>
        </button>
      </div>
      <div
        class="mt-2 grid gap-1 text-center text-[11px] text-muted"
        :style="{ gridTemplateColumns: `repeat(${Math.max(1, points.length)}, minmax(0, 1fr))` }"
        aria-hidden="true"
      >
        <span v-for="(point, index) in points" :key="point.key" class="truncate">
          {{ showTick(index) ? point.shortLabel : "" }}
        </span>
      </div>
    </div>

    <div v-else class="space-y-4">
      <div
        class="overflow-x-auto rounded-xl border border-default bg-default p-4"
        data-insights-chart="heatmap"
      >
        <div class="inline-flex items-start gap-2">
          <div class="grid grid-rows-7 gap-1 pt-0.5 text-[11px] text-muted" aria-hidden="true">
            <span v-for="day in weekdayLabels" :key="day" class="flex h-4 items-center">
              {{ day }}
            </span>
          </div>
          <div class="flex gap-1">
            <div
              v-for="(week, weekIndex) in heatmapWeeks"
              :key="weekIndex"
              class="grid grid-rows-7 gap-1"
            >
              <button
                v-for="cell in week"
                :key="cell.date"
                type="button"
                class="h-4 w-4 rounded-xs focus-visible:outline-2 focus-visible:outline-primary"
                :class="[
                  heatmapClass(cell),
                  selectedCell?.date === cell.date ? 'ring-2 ring-primary ring-offset-1' : '',
                ]"
                :disabled="!cell.inRange"
                :aria-label="
                  cell.inRange
                    ? `${cell.label} ${formatListeningDuration(cell.listenedMs)} ${cell.playCount}回`
                    : `${cell.label} 期間外`
                "
                @click="cell.inRange && (selectedKey = cell.date)"
                @focus="cell.inRange && (selectedKey = cell.date)"
              />
            </div>
          </div>
        </div>
        <div
          class="mt-3 flex items-center justify-end gap-1.5 text-xs text-muted"
          aria-hidden="true"
        >
          <span>少</span>
          <span class="h-3 w-3 rounded-xs bg-elevated" />
          <span class="h-3 w-3 rounded-xs bg-primary/20" />
          <span class="h-3 w-3 rounded-xs bg-primary/45" />
          <span class="h-3 w-3 rounded-xs bg-primary/75" />
          <span class="h-3 w-3 rounded-xs bg-primary" />
          <span>多</span>
        </div>
      </div>

      <div
        v-if="points.length"
        class="rounded-xl border border-default bg-default p-4"
        data-insights-chart="monthly"
      >
        <p class="mb-2 text-xs font-medium text-muted">月別リスニング時間</p>
        <div
          class="grid h-28 items-end gap-1.5"
          :style="{ gridTemplateColumns: `repeat(${Math.max(1, points.length)}, minmax(0, 1fr))` }"
        >
          <div
            v-for="point in points"
            :key="point.key"
            class="flex h-full min-w-0 flex-col items-center justify-end gap-1"
            :title="`${point.label}: ${formatListeningDuration(point.listenedMs)}（${point.playCount}回）`"
          >
            <span class="flex h-20 w-full items-end justify-center">
              <span
                class="block w-full max-w-10 rounded-t"
                :class="point.listenedMs > 0 ? 'bg-primary/70' : 'bg-elevated'"
                :style="{ height: barHeight(point) }"
              />
            </span>
            <span class="w-full truncate text-center text-[11px] text-muted">
              {{ point.shortLabel }}
            </span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
