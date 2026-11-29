<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { useId } from "vue";
import { usePlayerStore } from "../stores/player";

defineProps<{ order: string; disabled?: boolean }>();
const emit = defineEmits<{ play: [] }>();
const player = usePlayerStore();
const id = useId();
</script>
<template>
  <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
    <UButton
      icon="i-lucide-play"
      class="min-h-11"
      :disabled="disabled"
      :aria-describedby="id"
      @click="emit('play')"
      >すべて再生</UButton
    >
    <details class="text-xs text-muted">
      <summary class="cursor-pointer py-3">再生方法</summary>
      <p :id="id" class="pb-2">
        現在のキューを置き換え、{{ order }}で再生します。
        <span v-if="player.shuffle">シャッフルを解除します。</span>
        <span v-if="player.repeat === 'one'">1曲リピートを解除します。</span>
        <span v-if="player.repeat === 'all'">全曲リピートを維持します。</span>
      </p>
    </details>
  </div>
</template>
