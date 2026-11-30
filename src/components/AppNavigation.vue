<script setup vapor lang="ts">
import UNavigationMenu from "@nuxt/ui/components/NavigationMenu.vue";
import { computed, onScopeDispose, ref } from "vue";
import type { MainScreen } from "../lib/view-history";

const props = defineProps<{ active?: MainScreen }>();
const emit = defineEmits<{ navigate: [screen: MainScreen] }>();
const wide = window.matchMedia?.("(min-width: 1024px)");
const desktop = ref(wide?.matches ?? false);
const resize = () => {
  desktop.value = wide?.matches ?? false;
};
wide?.addEventListener("change", resize);
onScopeDispose(() => wide?.removeEventListener("change", resize));
const screens = [
  { id: "home", label: "ホーム", icon: "i-lucide-house" },
  { id: "library", label: "ライブラリ", icon: "i-lucide-library" },
  { id: "playlists", label: "プレイリスト", icon: "i-lucide-list-music" },
] as const;
const items = computed(() =>
  screens.map((item) => ({
    ...item,
    active: props.active === item.id,
    onSelect: () => emit("navigate", item.id),
  })),
);
</script>
<template>
  <UNavigationMenu
    :items="items"
    :orientation="desktop ? 'vertical' : 'horizontal'"
    aria-label="メインナビゲーション"
    class="[&>div:first-child]:w-full border-t border-default bg-default px-2 pb-[env(safe-area-inset-bottom)] lg:items-stretch lg:justify-start lg:border-t-0 lg:border-r lg:p-3"
    :ui="{
      list: 'w-full gap-1',
      item: 'flex-1 lg:flex-none',
      link: 'min-h-14 w-full flex-col justify-center gap-1 text-xs lg:min-h-11 lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:text-sm',
    }"
  />
</template>
