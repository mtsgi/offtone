<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { VISUALIZER_MODES } from "../lib/settings";
import { usePlayerStore } from "../stores/player";
import { useSettingsStore } from "../stores/settings";

defineProps<{ compact?: boolean; iconOnly?: boolean }>();
const player = usePlayerStore();
const settings = useSettingsStore();
const { ready, visualizer } = storeToRefs(settings);
const selectClass = "min-h-11 rounded-lg border border-default bg-default px-3 text-sm";
const message = computed(() => {
  if (!visualizer.value.enabled) return "";
  if (!player.audioProcessingSupported)
    return "このブラウザーでは利用できません。通常再生を使用します。";
  switch (player.audioRoute) {
    case "native":
      return "音声解析の開始待ち";
    case "starting":
      return "音声処理を準備中…";
    case "interrupted":
      return "音声処理が中断されました。";
    case "fallback":
      return "音声処理を利用できなかったため、通常再生に戻りました。";
    default:
      return "";
  }
});
const canActivate = computed(
  () =>
    visualizer.value.enabled &&
    player.audioProcessingSupported &&
    (player.audioRoute === "native" ||
      player.audioRoute === "fallback" ||
      player.audioRoute === "interrupted"),
);

function activate() {
  if (visualizer.value.enabled) void player.activateAudioProcessing();
}
function toggle() {
  void settings.setVisualizerEnabled(!visualizer.value.enabled);
  // Keep the call in the gesture handler so AudioContext can resume immediately.
  activate();
}
</script>

<template>
  <fieldset
    :disabled="!ready"
    :class="compact ? 'flex flex-wrap items-center gap-x-2 gap-y-1' : 'grid gap-3 sm:grid-cols-2'"
  >
    <legend class="sr-only">オーディオビジュアライザー</legend>
    <div :class="{ 'sm:col-span-2': !compact }">
      <UButton
        type="button"
        icon="i-lucide-chart-no-axes-column-increasing"
        :color="visualizer.enabled ? 'primary' : 'neutral'"
        :variant="visualizer.enabled ? 'soft' : 'outline'"
        :class="iconOnly ? 'size-11 justify-center' : 'min-h-11'"
        :title="iconOnly ? 'ビジュアライザー' : undefined"
        aria-label="オーディオビジュアライザーの表示"
        :aria-pressed="visualizer.enabled"
        :disabled="!ready"
        @click="toggle"
        ><span v-if="!iconOnly"
          >{{ compact ? "ビジュアライザー" : "表示" }}
          {{ visualizer.enabled ? "オン" : "オフ" }}</span
        ></UButton
      >
    </div>
    <label v-if="!compact || visualizer.enabled" :class="{ 'grid gap-1 text-sm': !compact }">
      <span :class="{ 'sr-only': compact }">表示方式</span>
      <select
        :class="selectClass"
        :value="visualizer.mode"
        @change="settings.setVisualizerMode(($event.target as HTMLSelectElement).value)"
      >
        <option v-for="(label, mode) in VISUALIZER_MODES" :key="mode" :value="mode">
          {{ label }}
        </option>
      </select>
    </label>
    <label v-if="!compact" class="grid gap-1 text-sm">
      描画フレームレート
      <select
        :class="selectClass"
        :value="visualizer.frameRate"
        @change="
          settings.setVisualizerFrameRate(Number(($event.target as HTMLSelectElement).value))
        "
      >
        <option :value="30">30 fps</option>
        <option :value="60">60 fps</option>
      </select>
    </label>
    <div v-if="message" class="flex w-full flex-wrap items-center gap-x-2 sm:col-span-2">
      <p class="text-sm text-muted" role="status">{{ message }}</p>
      <UButton
        v-if="canActivate"
        type="button"
        color="neutral"
        variant="ghost"
        class="min-h-11"
        @click="activate"
        >{{ player.audioRoute === "native" ? "開始" : "再試行" }}</UButton
      >
    </div>
  </fieldset>
</template>
