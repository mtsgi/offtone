<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import { computed, useId } from "vue";
import type { Track } from "../lib/library";
import { useFavoritesStore } from "../stores/favorites";

const props = defineProps<{ track: Track; block?: boolean; iconOnly?: boolean }>();
const favorites = useFavoritesStore();
const status = computed(() => favorites.statusFor(props.track));
const messageId = useId();
</script>

<template>
  <div>
    <UButton
      color="neutral"
      :block="block"
      :variant="status.saved ? 'soft' : 'ghost'"
      class="min-h-11 justify-start aria-disabled:opacity-50"
      :aria-pressed="status.saved"
      :aria-disabled="!status.available || !favorites.loaded || status.pending"
      :aria-busy="status.pending"
      :aria-describedby="messageId"
      @click="favorites.toggle(track)"
    >
      <UIcon
        name="i-lucide-heart"
        mode="svg"
        aria-hidden="true"
        class="size-5 shrink-0 motion-safe:transition-transform"
        :class="{ 'scale-110 text-primary [&>path]:fill-current': status.saved }"
      />
      <span :class="{ 'sr-only': iconOnly }">お気に入り</span>
    </UButton>
    <div :id="messageId" class="text-sm">
      <p v-if="!status.available" class="text-muted">
        お気に入りを使うには、この曲のフォルダーを開いて保存してください。
      </p>
      <p v-else-if="favorites.loading" class="text-muted" role="status">
        お気に入りを読み込んでいます。
      </p>
      <template v-else-if="favorites.loadError">
        <p class="text-error" role="alert">お気に入りを読み込めませんでした。</p>
        <UButton color="neutral" variant="outline" class="min-h-11" @click="favorites.retryLoad"
          >再読み込み</UButton
        >
      </template>
      <p v-else-if="status.failed" class="text-error" role="alert">
        お気に入りを更新できませんでした。もう一度押すと再試行できます。
      </p>
    </div>
  </div>
</template>
