<script setup lang="ts">
import UModal from "@nuxt/ui/components/Modal.vue";

const closeButton = { "aria-label": "閉じる", class: "size-11 justify-center" };
withDefaults(defineProps<{ open: boolean; title: string; sheet?: boolean; portal?: boolean }>(), {
  portal: true,
});
defineEmits<{ close: [] }>();
</script>

<template>
  <UModal
    :open="open"
    :portal="portal"
    :title="title"
    :close="closeButton"
    :content="{ onCloseAutoFocus: (event: Event) => event.preventDefault() }"
    :ui="{
      content: sheet
        ? 'max-lg:top-auto max-lg:bottom-0 max-lg:left-0 max-lg:w-full max-lg:max-w-none max-lg:translate-x-0 max-lg:translate-y-0 max-lg:rounded-b-none max-lg:pb-[env(safe-area-inset-bottom)]'
        : '',
      title: 'pr-10 wrap-anywhere',
      body: 'min-h-0 overflow-y-auto overscroll-contain',
      header: 'min-h-14',
    }"
    @update:open="!$event && $emit('close')"
  >
    <template #body><slot /></template>
  </UModal>
</template>
