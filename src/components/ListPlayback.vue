<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { usePlayerStore } from "../stores/player";
import { useViewLayer } from "../composables/view-layer";
import ActionPanel from "./ActionPanel.vue";

defineProps<{ order: string; disabled?: boolean; label?: string }>();
const emit = defineEmits<{ play: [] }>();
const player = usePlayerStore();
const help = useViewLayer("play-help");
</script>
<template>
  <div class="flex items-center gap-1">
    <UButton icon="i-lucide-play" class="min-h-11" :disabled="disabled" @click="emit('play')">{{
      label ?? "すべて再生"
    }}</UButton>
    <UButton
      icon="i-lucide-circle-help"
      color="neutral"
      variant="ghost"
      class="size-11 justify-center"
      aria-label="再生方法"
      aria-haspopup="dialog"
      @click="help.show($event.currentTarget as HTMLElement)"
    />
    <ActionPanel :open="help.open.value" title="再生方法" @close="help.close">
      <p>現在のキューを置き換え、{{ order }}で再生します。</p>
      <p v-if="player.shuffle" class="mt-2">シャッフルを解除します。</p>
      <p v-if="player.repeat === 'one'">1曲リピートを解除します。</p>
      <p v-if="player.repeat === 'all'">全曲リピートを維持します。</p>
    </ActionPanel>
  </div>
</template>
