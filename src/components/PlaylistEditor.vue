<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef } from "vue";
import UButton from "@nuxt/ui/components/Button.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import { useToast } from "@nuxt/ui/composables/useToast";
import { usePlaylistsStore } from "../stores/playlists";
import { trackTitle } from "../lib/music-catalog";

const store = usePlaylistsStore();
const toast = useToast();
const list = ref<HTMLOListElement>();
const dragged = shallowRef<{
  id: string;
  pointer: number;
  handle: HTMLElement;
  scroller?: HTMLElement;
}>();
const busy = computed(() => !store.available || store.pending || !!dragged.value);
const target = ref("");
const moved = ref("");
let y = 0;
let frame = 0;
const rows = () => Array.from(list.value?.querySelectorAll<HTMLElement>("[data-entry]") ?? []);
function focusRow(id?: string) {
  void nextTick(() => (rows().find((row) => row.dataset.entry === id) ?? list.value)?.focus());
}
async function move(id: string, offset: number) {
  if (busy.value) return;
  if (await store.moveEntry(id, offset)) {
    const index = store.items.findIndex((item) => item.id === id);
    moved.value = `${index + 1} 曲目に移動しました。`;
  }
  focusRow(id);
}
async function remove(index: number) {
  if (busy.value) return;
  const item = store.items[index];
  if (!item) return;
  const before = store.items[index - 1]?.id;
  const after = store.items[index + 1]?.id;
  const undo = store.undoRemoval(
    { id: item.id, position: item.position, playlistId: item.playlistId, trackId: item.trackId },
    before,
    after,
  );
  if (!(await store.removeEntry(item.id))) return focusRow(item.id);
  toast.add({
    title: "プレイリストから曲を外しました",
    actions: [
      {
        label: "元に戻す",
        onClick: async () => {
          if (await undo()) focusRow(item.id);
        },
      },
    ],
  });
  focusRow(after ?? before);
}
function project() {
  const drag = dragged.value;
  if (!drag) return;
  const elements = rows();
  const near =
    elements.find((row) => y < row.getBoundingClientRect().bottom) ?? elements[elements.length - 1];
  target.value = near?.dataset.entry ?? drag.id;
  if (drag.scroller) {
    const bounds = drag.scroller.getBoundingClientRect();
    const speed = y < bounds.top + 42 ? -10 : y > bounds.bottom - 42 ? 10 : 0;
    if (speed) drag.scroller.scrollTop += speed;
  }
}
function tick() {
  project();
  frame = requestAnimationFrame(tick);
}
function start(event: PointerEvent, id: string) {
  if (busy.value || event.button !== 0 || !event.isPrimary) return;
  const handle = event.currentTarget as HTMLElement;
  handle.setPointerCapture(event.pointerId);
  dragged.value = {
    id,
    pointer: event.pointerId,
    handle,
    scroller: handle.closest<HTMLElement>("[data-view-scroll]") ?? undefined,
  };
  y = event.clientY;
  target.value = id;
  frame = requestAnimationFrame(tick);
}
function cancel() {
  const drag = dragged.value;
  dragged.value = undefined;
  if (drag?.handle.hasPointerCapture(drag.pointer)) drag.handle.releasePointerCapture(drag.pointer);
  cancelAnimationFrame(frame);
  target.value = "";
}
function drop(event: PointerEvent) {
  const drag = dragged.value;
  if (!drag || event.pointerId !== drag.pointer) return;
  y = event.clientY;
  project();
  const from = store.items.findIndex((item) => item.id === drag.id);
  const to = store.items.findIndex((item) => item.id === target.value);
  cancel();
  if (from >= 0 && to >= 0 && from !== to) void move(drag.id, to - from);
}
onBeforeUnmount(cancel);
</script>
<template>
  <p class="sr-only" role="status">{{ moved }}</p>
  <ol ref="list" tabindex="-1" aria-label="プレイリストの曲" class="divide-y divide-default">
    <li
      v-for="(item, index) in store.items"
      :key="item.id"
      :data-entry="item.id"
      tabindex="-1"
      class="flex flex-wrap items-center gap-1 py-2"
      :class="{ 'ring-2 ring-inset ring-primary': target === item.id }"
    >
      <span
        class="flex size-11 shrink-0 touch-none cursor-grab items-center justify-center text-muted"
        aria-hidden="true"
        @pointerdown="start($event, item.id)"
        @pointermove="dragged?.pointer === $event.pointerId && (y = $event.clientY)"
        @pointerup="drop"
        @pointercancel="dragged?.pointer === $event.pointerId && cancel()"
        @lostpointercapture="dragged?.pointer === $event.pointerId && cancel()"
        ><UIcon name="i-lucide-grip-vertical"
      /></span>
      <span class="min-w-16 flex-1 text-sm wrap-anywhere"
        >{{ item.track ? trackTitle(item.track) : JSON.parse(item.trackId)[1]
        }}<small v-if="!item.track" class="block text-muted">見つからない曲</small></span
      >
      <div class="flex">
        <UButton
          v-for="direction in [-1, 1] as const"
          :key="direction"
          color="neutral"
          variant="ghost"
          :icon="direction < 0 ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'"
          class="size-11 justify-center"
          :aria-label="`${index + 1} 曲目を${direction < 0 ? '上' : '下'}へ移動`"
          :disabled="busy || !store.items[index + direction]"
          @click="move(item.id, direction)"
        />
        <UButton
          color="error"
          variant="ghost"
          icon="i-lucide-x"
          class="size-11 justify-center"
          :disabled="busy"
          :aria-label="`${index + 1} 曲目をプレイリストから削除`"
          @click="remove(index)"
        />
      </div>
    </li>
  </ol>
</template>
