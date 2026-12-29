<script setup vapor lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useAudioFrames } from "../composables/audio-frames";
import {
  extractArtworkPalette,
  resolveAmbientSurface,
  type AmbientSurfaceTokens,
  type ArtworkPalette,
  type ColorScheme,
} from "../lib/artwork-colors";
import type { Track } from "../lib/library";

const props = defineProps<{
  track?: Track;
  motionActive: boolean;
  audioReactive: boolean;
}>();
const emit = defineEmits<{ surface: [tokens: AmbientSurfaceTokens] }>();

const palette = shallowRef<ArtworkPalette>();
const scheme = ref<ColorScheme>(
  typeof document !== "undefined" && document.documentElement.classList.contains("dark")
    ? "dark"
    : "light",
);
const energy = ref(0);

let themeObserver: MutationObserver | undefined;
function syncScheme() {
  scheme.value = document.documentElement.classList.contains("dark") ? "dark" : "light";
}
onMounted(() => {
  syncScheme();
  themeObserver = new MutationObserver(syncScheme);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
});
onBeforeUnmount(() => {
  themeObserver?.disconnect();
});

watch(
  () => props.track?.artworkUrl,
  (url, _previous, onCleanup) => {
    palette.value = undefined;
    if (!url) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    void extractArtworkPalette(url, controller.signal).then((result) => {
      if (!controller.signal.aborted) palette.value = result;
    });
  },
  { immediate: true },
);

const surface = computed(() => resolveAmbientSurface(palette.value, scheme.value));
watch(
  surface,
  (tokens) => {
    emit("surface", tokens);
  },
  { immediate: true },
);

// Optionally modulate ambient aura subtly only when Web Audio is already active.
useAudioFrames(
  () => props.motionActive && props.audioReactive,
  () => 24,
  (node) => {
    node.fftSize = 256;
    const bins = new Uint8Array(node.frequencyBinCount);
    let smoothed = 0;
    return {
      draw() {
        node.getByteFrequencyData(bins);
        const upper = Math.min(bins.length, 16);
        let sum = 0;
        for (let index = 1; index < upper; index++) sum += bins[index]!;
        const level = upper > 1 ? sum / ((upper - 1) * 255) : 0;
        smoothed = smoothed * 0.78 + level * 0.22;
        energy.value = Math.round(smoothed * 1000) / 1000;
      },
      dispose() {
        energy.value = 0;
      },
    };
  },
);

const backdropStyle = computed(() => ({
  "--ambient-bg": surface.value.background,
  "--ambient-orb-1": surface.value.orbPrimary,
  "--ambient-orb-2": surface.value.orbSecondary,
  "--ambient-accent": surface.value.accent,
  "--ambient-energy": String(energy.value),
}));
</script>

<template>
  <div
    class="now-playing-ambient"
    aria-hidden="true"
    :data-animating="motionActive ? 'true' : 'false'"
    :style="backdropStyle"
  >
    <div class="ambient-orb ambient-orb-primary" />
    <div class="ambient-orb ambient-orb-secondary" />
    <div class="ambient-vignette" />
  </div>
</template>
