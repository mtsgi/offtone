<script setup vapor lang="ts">
import UIcon from "@nuxt/ui/components/Icon.vue";
import type { Album } from "../lib/music-catalog";
import ArtworkImage from "./ArtworkImage.vue";

defineProps<{ albums: Album[]; homePreview?: boolean }>();
const emit = defineEmits<{ open: [key: string] }>();
</script>

<template>
  <ul
    class="grid gap-x-4 gap-y-5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6"
    :class="
      homePreview
        ? 'max-sm:auto-cols-[42%] max-sm:grid-flow-col max-sm:snap-x max-sm:overflow-x-auto max-sm:p-1'
        : 'grid-cols-2'
    "
  >
    <li
      v-for="item in albums"
      :key="item.key"
      class="min-w-0"
      :class="{ 'max-sm:snap-start': homePreview }"
    >
      <button
        type="button"
        class="w-full rounded text-left focus-visible:outline-2"
        :data-library-group="item.key"
        :data-home-link="homePreview ? `album-${item.key}` : undefined"
        @click="emit('open', item.key)"
      >
        <span
          class="relative flex aspect-square items-center justify-center overflow-hidden rounded-lg bg-elevated"
          aria-hidden="true"
        >
          <UIcon name="i-lucide-disc-3" class="size-1/3 text-dimmed" /><ArtworkImage
            :src="item.artworkUrl"
          />
        </span>
        <span class="mt-2 block truncate font-semibold">{{ item.name }}</span>
        <span v-if="item.sourceFile" class="block break-all text-sm"
          >ファイル: {{ item.sourceFile.name
          }}<span class="block text-xs text-muted">{{ item.sourceFile.path }}</span></span
        >
        <span class="block truncate text-sm text-muted"
          >{{ item.artist }} · {{ item.tracks.length }} 曲</span
        >
      </button>
    </li>
  </ul>
</template>
