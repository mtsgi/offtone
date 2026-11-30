<script setup lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { onMounted, ref } from "vue";
import { useToast } from "@nuxt/ui/composables/useToast";
import type { Track } from "../lib/library";
import { trackTitle } from "../lib/music-catalog";
import { usePlaylistsStore } from "../stores/playlists";
import { useViewLayer } from "../composables/view-layer";
import PlaylistNameForm from "./PlaylistNameForm.vue";

const props = defineProps<{ track: Track }>();
const emit = defineEmits<{ added: [] }>();
const store = usePlaylistsStore();
const toast = useToast();
const creating = useViewLayer("create-destination", () => createButton.value?.$el);
const createButton = ref<InstanceType<typeof UButton>>();
const retryId = ref("");
const working = ref(false);
onMounted(() => void store.reload());
async function add(id: string, name: string) {
  retryId.value = id;
  if (await store.addTrack(id, props.track)) {
    toast.add({ title: `「${trackTitle(props.track)}」を「${name}」に追加しました。` });
    emit("added");
  }
}
async function choose(id: string, name: string) {
  if (working.value || store.pending) return;
  working.value = true;
  try {
    await add(id, name);
  } finally {
    working.value = false;
  }
}
async function create(name: string) {
  if (working.value || store.pending) return;
  working.value = true;
  try {
    const playlist = await store.create(name);
    if (playlist) {
      creating.close();
      await add(playlist.id, playlist.name);
    }
  } finally {
    working.value = false;
  }
}
function back() {
  if (!creating.open.value) return false;
  creating.close();
  return true;
}
defineExpose({ back });
</script>
<template>
  <p v-if="store.error" class="mb-2 text-sm text-error" role="alert">{{ store.error }}</p>
  <PlaylistNameForm
    v-if="creating.open.value"
    :disabled="store.pending || working"
    @save="create"
    @cancel="creating.close"
  />
  <template v-else>
    <UButton
      v-for="item in store.playlists"
      :key="item.id"
      block
      color="neutral"
      variant="ghost"
      icon="i-lucide-list-music"
      class="min-h-11 justify-start"
      :disabled="store.pending || working"
      @click="choose(item.id, item.name)"
    >
      {{ item.name
      }}<span v-if="store.error && retryId === item.id" class="text-muted">再試行</span>
    </UButton>
    <UButton v-if="store.error && !retryId" variant="ghost" @click="store.reload"
      >再読み込み</UButton
    >
    <UButton
      ref="createButton"
      block
      color="neutral"
      variant="soft"
      icon="i-lucide-plus"
      class="mt-2 min-h-11 justify-start"
      :disabled="store.pending || working"
      @click="creating.show($event.currentTarget as HTMLElement)"
      >新しいプレイリスト</UButton
    >
  </template>
</template>
