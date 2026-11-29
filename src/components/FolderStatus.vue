<script setup vapor lang="ts">
import UAlert from "@nuxt/ui/components/Alert.vue";
import UButton from "@nuxt/ui/components/Button.vue";
import { storeToRefs } from "pinia";
import { useLibraryStore } from "../stores/library";
import { usePlayerStore } from "../stores/player";
const library = useLibraryStore();
const { permissionFolderName, status, busy, needsPermission, permissionState } =
  storeToRefs(library);
const { error: playerError } = storeToRefs(usePlayerStore());
</script>
<template>
  <UAlert
    v-if="!library.supported"
    color="warning"
    variant="soft"
    icon="i-lucide-triangle-alert"
    title="フォルダーを選択できません"
    description="HTTPS で開き、Chrome や Edge などの対応ブラウザーをご利用ください。"
    role="alert"
  />
  <UAlert
    v-else-if="needsPermission"
    color="warning"
    variant="soft"
    icon="i-lucide-shield-check"
    title="フォルダーへのアクセスを再許可してください"
    :description="`${permissionFolderName}：${permissionState === 'denied' ? 'アクセスが拒否されています。ブラウザーの設定を確認するか、フォルダーを選び直してください。' : permissionState === 'unavailable' ? '再許可できない場合はフォルダーを選び直してください。' : 'アクセスを許可するか、フォルダーを選び直してください。'}`"
  >
    <template #actions>
      <UButton size="sm" :disabled="busy" @click="library.restorePermission">再許可を試す</UButton>
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        :disabled="busy"
        @click="library.selectFolder"
        >フォルダーを選び直す</UButton
      >
    </template>
  </UAlert>
  <UAlert
    v-if="status"
    color="error"
    variant="soft"
    icon="i-lucide-triangle-alert"
    :title="status"
    role="alert"
  />
  <UAlert
    v-if="playerError"
    color="error"
    variant="soft"
    icon="i-lucide-triangle-alert"
    :title="playerError"
    role="alert"
  />
</template>
