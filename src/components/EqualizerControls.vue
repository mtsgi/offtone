<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { EQ_FREQUENCIES, EQ_GAIN_LIMIT, EQ_PRESETS, equalizerBands } from "../lib/equalizer";
import { usePlayerStore } from "../stores/player";

const player = usePlayerStore();
const { audioRoute, equalizer, equalizerSaveFailed } = storeToRefs(player);
const bands = computed(() => equalizerBands(equalizer.value));
const routeLabel = computed(() => {
  if (!player.audioProcessingSupported) return "このブラウザーでは通常再生を使用します。";
  switch (audioRoute.value) {
    case "starting":
      return "音声処理を準備中…";
    case "equalizer":
      return "イコライザー適用中";
    case "bypass":
      return "EQ オフ（Web Audio のバイパス）";
    case "interrupted":
      return "音声処理が中断されました。再生すると復帰を試みます。";
    case "fallback":
      return "音声処理を利用できなかったため、通常再生に戻りました。";
    default:
      return equalizer.value.enabled ? "通常再生（次の再生操作でイコライザーを適用）" : "通常再生";
  }
});
const canReturnToNative = computed(() => !["native", "fallback"].includes(audioRoute.value));
const frequencyLabel = (hz: number) => (hz < 1000 ? `${hz}` : `${hz / 1000}k`);
const decibels = (gain: number) => `${gain > 0 ? "+" : ""}${gain} dB`;
const valueFor = (event: Event) => (event.target as HTMLInputElement).valueAsNumber;
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <UButton
        :color="equalizer.enabled ? 'primary' : 'neutral'"
        :variant="equalizer.enabled ? 'soft' : 'outline'"
        class="min-h-11"
        aria-label="イコライザーを有効にする"
        :aria-pressed="equalizer.enabled"
        :disabled="!player.audioProcessingSupported"
        @click="player.setEqualizerEnabled(!equalizer.enabled)"
        >EQ {{ equalizer.enabled ? "オン" : "オフ" }}</UButton
      >
      <UButton
        v-if="canReturnToNative"
        type="button"
        color="neutral"
        variant="ghost"
        class="min-h-11"
        @click="player.useNativeAudio"
        >通常再生に戻す</UButton
      >
      <UButton
        v-else-if="audioRoute === 'fallback' && equalizer.enabled"
        type="button"
        color="neutral"
        variant="ghost"
        class="min-h-11"
        @click="player.setEqualizerEnabled(true)"
        >再試行</UButton
      >
    </div>
    <p class="text-sm text-muted" role="status">{{ routeLabel }}</p>

    <label class="grid gap-1 text-sm font-medium">
      <span>プリセット</span>
      <select
        class="min-h-11 rounded-lg border border-default bg-default px-3 font-normal"
        :value="equalizer.preset"
        @change="player.setEqualizerPreset(($event.target as HTMLSelectElement).value)"
      >
        <option v-for="preset in EQ_PRESETS" :key="preset.id" :value="preset.id">
          {{ preset.label }}
        </option>
        <option value="custom">カスタム</option>
      </select>
    </label>

    <label class="block text-sm">
      <span class="flex justify-between gap-2 font-medium">
        <span>プリアンプ</span>
        <span class="tabular-nums">{{ decibels(equalizer.preamp) }}</span>
      </span>
      <input
        type="range"
        class="h-11 w-full accent-primary"
        aria-label="プリアンプ"
        :aria-valuetext="decibels(equalizer.preamp)"
        :min="-EQ_GAIN_LIMIT"
        :max="EQ_GAIN_LIMIT"
        step="1"
        :value="equalizer.preamp"
        @input="player.setEqualizerPreamp(valueFor($event))"
      />
    </label>

    <fieldset class="space-y-2">
      <legend class="text-sm font-medium">周波数バンド（Hz）</legend>
      <div
        class="grid grid-cols-5 gap-x-1 gap-y-2 rounded-lg border border-default p-2 lg:grid-cols-10"
      >
        <label
          v-for="(hz, index) in EQ_FREQUENCIES"
          :key="hz"
          class="grid min-w-0 justify-items-center gap-1 py-1 text-xs tabular-nums"
        >
          <span class="font-medium">{{ frequencyLabel(hz) }}</span>
          <input
            type="range"
            class="h-24 w-full max-w-11 accent-primary [direction:rtl] [writing-mode:vertical-lr]"
            :aria-label="`${hz} Hz`"
            :aria-valuetext="decibels(bands[index]!)"
            :min="-EQ_GAIN_LIMIT"
            :max="EQ_GAIN_LIMIT"
            step="1"
            :value="bands[index]"
            @input="player.setEqualizerBand(index, valueFor($event))"
          />
          <span class="whitespace-nowrap text-muted">{{ decibels(bands[index]!) }}</span>
        </label>
      </div>
    </fieldset>

    <p class="text-sm text-muted">
      バンドを増幅すると音割れを抑えるために全体のゲインを下げます。プリアンプで全体のゲインを調整できます。
    </p>
    <p v-if="equalizerSaveFailed" class="text-sm text-error" role="alert">
      EQ 設定を保存できませんでした。変更はこのページを開いている間だけ有効です。
    </p>
  </div>
</template>
