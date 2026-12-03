<script setup vapor lang="ts">
import { shallowRef } from "vue";
import { useAudioFrames } from "../composables/audio-frames";
import { createVisualizerCanvas } from "../lib/visualizer-canvas";
import { useSettingsStore } from "../stores/settings";

const props = defineProps<{ active: boolean }>();
const settings = useSettingsStore();
const canvas = shallowRef<HTMLCanvasElement>();
const { available, failed, reducedMotion } = useAudioFrames(
  () => props.active && settings.visualizer.enabled && !!canvas.value,
  () => settings.visualizer.frameRate,
  (node) => createVisualizerCanvas(canvas.value!, node, () => settings.visualizer.mode),
);
</script>

<template>
  <p v-if="reducedMotion" class="text-sm text-muted" role="status">
    動きを減らす設定に合わせて描画を停止しています。
  </p>
  <div v-else-if="available" class="rounded-lg border border-default bg-elevated/50 px-3 py-1.5">
    <p v-if="failed" class="text-sm text-muted" role="status">
      ビジュアライザーを描画できませんでした。
    </p>
    <canvas
      v-show="!failed"
      ref="canvas"
      width="0"
      height="0"
      class="block h-12 w-full text-primary sm:h-16"
      aria-hidden="true"
    />
  </div>
</template>
