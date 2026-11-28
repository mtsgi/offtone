<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { useToast } from "@nuxt/ui/composables/useToast";
import { computed, nextTick, ref, useId, useTemplateRef } from "vue";
import type { Track } from "../lib/library";
import { trackTitle } from "../lib/music-catalog";
import { usePlaylistsStore } from "../stores/playlists";
import PlaylistNameForm from "./PlaylistNameForm.vue";

const props = defineProps<{ track: Track }>();
const emit = defineEmits<{ added: [] }>();
const store = usePlaylistsStore();
const toast = useToast();
const expanded = ref(false);
const creating = ref(false);
const destination = ref("");
const trigger = useTemplateRef("trigger");
const heading = useTemplateRef("heading");
const addButton = useTemplateRef("addButton");
const id = useId();
const allowed = computed(() => store.canAddTrack(props.track));
const disabled = computed(() => !store.available || store.pending);
const selected = computed(() =>
  store.playlists.find((playlist) => playlist.id === destination.value),
);

async function toggle() {
  expanded.value = !expanded.value;
  creating.value = false;
  if (expanded.value) void store.reload();
  await nextTick();
  if (expanded.value) heading.value?.focus();
  else trigger.value?.$el?.focus();
}

async function cancelCreate() {
  creating.value = false;
  await nextTick();
  heading.value?.focus();
}

async function create(name: string) {
  const playlist = await store.create(name);
  if (!playlist) return;
  destination.value = playlist.id;
  creating.value = false;
  await nextTick();
  addButton.value?.$el?.focus();
}

async function add() {
  const playlist = selected.value;
  if (!playlist) return;
  const title = trackTitle(props.track);
  if (await store.addTrack(playlist.id, props.track)) {
    toast.add({ title: `「${title}」を「${playlist.name}」に追加しました。` });
    emit("added");
  }
}
</script>

<template>
  <template v-if="allowed">
    <UButton
      ref="trigger"
      block
      color="neutral"
      variant="ghost"
      class="min-h-11 justify-start"
      :disabled="!store.available"
      :aria-expanded="expanded"
      :aria-controls="expanded ? id : undefined"
      @click="toggle"
    >
      プレイリストに追加
    </UButton>
    <section
      v-if="expanded"
      :id="id"
      :aria-labelledby="`${id}-heading`"
      class="space-y-2 rounded-md border border-default p-3"
    >
      <h3 :id="`${id}-heading`" ref="heading" tabindex="-1" class="text-sm font-medium">
        追加先のプレイリスト
      </h3>
      <p v-if="store.error" class="text-sm text-error" role="alert">{{ store.error }}</p>
      <p v-if="store.pending" class="text-sm text-muted" role="status">処理中…</p>
      <PlaylistNameForm
        v-if="creating"
        :disabled="disabled"
        @save="create"
        @cancel="cancelCreate"
      />
      <template v-else>
        <template v-if="store.playlists.length">
          <select
            v-model="destination"
            :aria-labelledby="`${id}-heading`"
            class="min-h-11 w-full rounded-md border border-default bg-default px-2"
          >
            <option disabled value="">プレイリストを選択</option>
            <option v-for="playlist in store.playlists" :key="playlist.id" :value="playlist.id">
              {{ playlist.name }}
            </option>
          </select>
          <UButton ref="addButton" class="min-h-11" :disabled="disabled || !selected" @click="add">
            追加
          </UButton>
        </template>
        <p v-else-if="!store.pending && !store.error" class="text-sm text-muted">
          プレイリストがありません。
        </p>
        <UButton
          color="neutral"
          variant="ghost"
          class="min-h-11"
          :disabled="disabled"
          @click="creating = true"
        >
          新しいプレイリスト
        </UButton>
      </template>
    </section>
  </template>
</template>
