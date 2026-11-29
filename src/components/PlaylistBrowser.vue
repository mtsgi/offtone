<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { computed, nextTick, ref, useId, useTemplateRef, watch } from "vue";
import { trackArtist, trackTitle } from "../lib/music-catalog";
import type { PlaylistEntryId } from "../lib/playlists";
import { usePlaylistsStore } from "../stores/playlists";
import PlaylistNameForm from "./PlaylistNameForm.vue";

const store = usePlaylistsStore();
const editing = ref<"create" | "rename" | "delete">();
const notice = ref("");
const heading = useTemplateRef("heading");
const cancelDelete = useTemplateRef("cancelDelete");
const id = useId();
const disabled = computed(() => !store.available || store.pending);
const rowId = (entry: PlaylistEntryId) => `${id}-${entry}`;

watch(
  () => store.selected?.id,
  () => {
    editing.value = undefined;
    notice.value = "";
    heading.value?.focus();
  },
  { flush: "post" },
);

async function dismissEditor() {
  editing.value = undefined;
  await nextTick();
  heading.value?.focus();
}

async function saveName(name: string) {
  if (await (editing.value === "rename" ? store.rename(name) : store.create(name))) {
    await dismissEditor();
  }
}

async function confirmDelete() {
  editing.value = "delete";
  await nextTick();
  cancelDelete.value?.$el?.focus();
}

async function focusRow(id?: PlaylistEntryId) {
  await nextTick();
  if (!heading.value) return;
  ((id && document.getElementById(rowId(id))) || heading.value).focus();
}

async function move(id: PlaylistEntryId, direction: -1 | 1) {
  await store.moveEntry(id, direction);
  await focusRow(id);
}

async function removeEntry(id: PlaylistEntryId, index: number) {
  const sibling = store.items[index + 1] ?? store.items[index - 1];
  const removed = await store.removeEntry(id);
  await focusRow(removed ? sibling?.id : id);
}

function play() {
  const result = store.play();
  if (!result) return;
  notice.value = !result.playable
    ? "再生できる曲がありません。現在のキューを維持しました。"
    : result.missing
      ? `見つからない ${result.missing} 曲をスキップしました。`
      : "";
}

function missingPath(trackId: string): string {
  // playlists.ts validates the [rootId, relativePath] ID when saving.
  const [, path] = JSON.parse(trackId) as [string, string];
  return path;
}
</script>

<template>
  <section :aria-labelledby="id" class="space-y-4">
    <UButton
      v-if="store.selected"
      color="neutral"
      variant="ghost"
      icon="i-lucide-arrow-left"
      class="min-h-11"
      :disabled="store.pending"
      @click="store.close"
    >
      プレイリスト一覧に戻る
    </UButton>
    <h3 :id="id" ref="heading" tabindex="-1" class="text-lg font-semibold wrap-anywhere">
      {{ store.selected?.name ?? "プレイリスト" }}
    </h3>
    <p v-if="store.error" class="text-sm text-error" role="alert">{{ store.error }}</p>
    <p v-if="store.pending" class="text-sm text-muted" role="status">処理中…</p>

    <template v-if="store.selected">
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          icon="i-lucide-play"
          class="min-h-11"
          :disabled="disabled || !store.items.length"
          :aria-describedby="`${id}-play`"
          @click="play"
        >
          プレイリストを再生
        </UButton>
        <template v-if="!editing">
          <UButton
            color="neutral"
            variant="outline"
            class="min-h-11"
            :disabled="disabled"
            @click="editing = 'rename'"
          >
            名前を変更
          </UButton>
          <UButton
            color="error"
            variant="ghost"
            class="min-h-11"
            :disabled="disabled"
            @click="confirmDelete"
          >
            プレイリストを削除
          </UButton>
        </template>
      </div>
      <p :id="`${id}-play`" class="text-sm text-muted">
        保存順でキューを置き換えます。シャッフルと1曲リピートは解除し、全曲リピートは維持します。
      </p>
      <p role="status" class="text-sm text-muted" :class="{ 'sr-only': !notice }">{{ notice }}</p>

      <PlaylistNameForm
        v-if="editing === 'rename'"
        :initial-name="store.selected.name"
        :disabled="disabled"
        @save="saveName"
        @cancel="dismissEditor"
      />
      <div v-else-if="editing === 'delete'" class="space-y-2 rounded-md border border-default p-3">
        <p class="text-sm wrap-anywhere">
          「{{ store.selected.name }}」を削除しますか？音楽ファイルは残ります。
        </p>
        <div class="flex flex-wrap gap-2">
          <UButton
            ref="cancelDelete"
            color="neutral"
            variant="outline"
            class="min-h-11"
            @click="dismissEditor"
          >
            キャンセル
          </UButton>
          <UButton color="error" class="min-h-11" :disabled="disabled" @click="store.remove">
            削除する
          </UButton>
        </div>
      </div>

      <p v-if="!store.items.length" class="py-2 text-sm text-muted">
        曲が入っていません。曲一覧の操作メニューから追加できます。
      </p>
      <ol v-else class="divide-y divide-default" aria-label="プレイリストの曲">
        <li
          v-for="(item, index) in store.items"
          :id="rowId(item.id)"
          :key="item.id"
          tabindex="-1"
          class="flex min-h-16 flex-wrap items-center justify-between gap-x-3 rounded-sm py-2"
        >
          <div class="min-w-36 flex-1 wrap-anywhere">
            <p class="font-medium">
              {{ item.track ? trackTitle(item.track) : missingPath(item.trackId) }}
            </p>
            <p class="text-sm text-muted">
              {{ item.track ? trackArtist(item.track) : "曲が見つかりません" }}
            </p>
          </div>
          <div class="flex">
            <UButton
              color="neutral"
              variant="ghost"
              icon="i-lucide-arrow-up"
              class="min-h-11 min-w-11 justify-center"
              :aria-label="`${index + 1} 曲目を上へ移動`"
              :disabled="disabled || index === 0"
              @click="move(item.id, -1)"
            />
            <UButton
              color="neutral"
              variant="ghost"
              icon="i-lucide-arrow-down"
              class="min-h-11 min-w-11 justify-center"
              :aria-label="`${index + 1} 曲目を下へ移動`"
              :disabled="disabled || index === store.items.length - 1"
              @click="move(item.id, 1)"
            />
            <UButton
              color="neutral"
              variant="ghost"
              icon="i-lucide-x"
              class="min-h-11 min-w-11 justify-center"
              :aria-label="`${index + 1} 曲目をプレイリストから削除`"
              :disabled="disabled"
              @click="removeEntry(item.id, index)"
            />
          </div>
        </li>
      </ol>
    </template>

    <template v-else>
      <PlaylistNameForm
        v-if="editing === 'create'"
        :disabled="disabled"
        @save="saveName"
        @cancel="dismissEditor"
      />
      <UButton v-else class="min-h-11" :disabled="disabled" @click="editing = 'create'">
        新しいプレイリスト
      </UButton>
      <UButton
        v-if="store.error && !editing"
        color="neutral"
        variant="ghost"
        class="min-h-11"
        :disabled="store.pending"
        @click="store.reload"
      >
        一覧を再読み込み
      </UButton>
      <ul
        v-if="store.playlists.length"
        class="divide-y divide-default"
        aria-label="プレイリスト一覧"
      >
        <li v-for="playlist in store.playlists" :key="playlist.id">
          <UButton
            block
            color="neutral"
            variant="ghost"
            trailing-icon="i-lucide-chevron-right"
            class="min-h-12 justify-between text-left wrap-anywhere"
            :disabled="store.pending"
            @click="store.open(playlist.id)"
          >
            {{ playlist.name }}
          </UButton>
        </li>
      </ul>
      <p v-else-if="!store.pending && !store.error" class="py-2 text-sm text-muted">
        プレイリストがありません。
      </p>
    </template>
  </section>
</template>
