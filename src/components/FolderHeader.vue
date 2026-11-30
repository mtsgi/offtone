<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import UContainer from "@nuxt/ui/components/Container.vue";
import { storeToRefs } from "pinia";
import { useLibraryStore } from "../stores/library";

defineProps<{ settingsOpen?: boolean; showPicker: boolean }>();
const emit = defineEmits<{ settings: [] }>();
const library = useLibraryStore();
const { folderName, busy } = storeToRefs(library);
</script>

<template>
  <header class="border-b border-default">
    <UContainer class="flex max-w-none items-center justify-between gap-2 py-2">
      <h1 class="flex items-center gap-2 text-xl font-semibold tracking-tight">
        <UIcon name="i-lucide-music-2" class="text-primary" aria-hidden="true" />
        offtone
      </h1>
      <div class="flex min-w-0 items-center gap-2">
        <UButton
          v-if="showPicker"
          color="neutral"
          variant="ghost"
          icon="i-lucide-folder-open"
          class="min-h-11"
          :aria-label="folderName ? 'フォルダーを変更' : 'フォルダーを選択'"
          :title="folderName ? 'フォルダーを変更' : undefined"
          :class="{ 'size-11 justify-center': folderName }"
          :disabled="!library.supported || busy"
          @click="library.selectFolder"
        >
          <span v-if="!folderName">フォルダーを選択</span>
        </UButton>
        <UButton
          id="settings-button"
          color="neutral"
          variant="ghost"
          icon="i-lucide-settings"
          aria-label="設定を開く"
          :aria-pressed="!!settingsOpen"
          :disabled="settingsOpen"
          class="min-h-11 min-w-11 shrink-0"
          @click="emit('settings')"
        />
      </div>
    </UContainer>
  </header>
</template>
