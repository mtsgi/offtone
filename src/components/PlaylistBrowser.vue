<script setup lang="ts">
import UBadge from "@nuxt/ui/components/Badge.vue";
import UButton from "@nuxt/ui/components/Button.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import UDropdownMenu from "@nuxt/ui/components/DropdownMenu.vue";
import { computed, nextTick, ref, useId, watch } from "vue";
import { useViewLayer } from "../composables/view-layer";
import { summarizeSmartPlaylist } from "../lib/smart-playlist-evaluator";
import type { SmartPlaylistDraft } from "../lib/smart-playlists";
import { useLibraryStore } from "../stores/library";
import { usePlaylistsStore } from "../stores/playlists";
import { useSmartPlaylistsStore } from "../stores/smart-playlists";
import ArtworkImage from "./ArtworkImage.vue";
import ActionPanel from "./ActionPanel.vue";
import ListPlayback from "./ListPlayback.vue";
import PlaylistEditor from "./PlaylistEditor.vue";
import TrackList from "./TrackList.vue";
import PlaylistNameForm from "./PlaylistNameForm.vue";
import SmartPlaylistDetail from "./SmartPlaylistDetail.vue";
import SmartPlaylistForm from "./SmartPlaylistForm.vue";

const emit = defineEmits<{ open: [id: string]; openSmart: [id: string]; back: [] }>();
const store = usePlaylistsStore();
const smartStore = useSmartPlaylistsStore();
const library = useLibraryStore();
const heading = ref<HTMLElement>();
const trigger = ref<HTMLElement>();
const doneButton = ref<InstanceType<typeof UButton>>();
const menu = useViewLayer("playlist-menu");
const editing = useViewLayer("edit-playlist", () => trigger.value);
const nameForm = useViewLayer("playlist-name", () => trigger.value);
const smartForm = useViewLayer("smart-playlist-create");
const deletion = useViewLayer("delete-playlist", () => trigger.value);
const notice = ref("");
const id = useId();
const disabled = computed(() => !store.available || store.pending);
const smartDisabled = computed(() => !smartStore.available || smartStore.pending);
const commands = [
  { label: "曲順を編集", icon: "i-lucide-grip-vertical", layer: editing },
  { label: "名前を変更", icon: "i-lucide-pencil", layer: nameForm },
  { label: "削除", icon: "i-lucide-trash-2", layer: deletion },
].map((item) => ({
  label: item.label,
  icon: item.icon,
  onSelect: (event: Event) => {
    event.preventDefault();
    menu.close();
    item.layer.show(trigger.value);
  },
}));
watch(
  () => store.selected?.id,
  () => {
    notice.value = "";
    void nextTick(() => heading.value?.focus());
  },
);
watch(editing.open, async (value) => {
  if (value) {
    await nextTick();
    doneButton.value?.$el.focus();
  }
});
async function save(name: string) {
  if (await (store.selected ? store.rename(name) : store.create(name))) nameForm.close();
}
async function createSmart(draft: SmartPlaylistDraft) {
  if (await smartStore.create(draft)) smartForm.close();
}
function play(entry?: string) {
  const result = store.play(entry);
  if (!result) return;
  notice.value = !result.playable
    ? "再生できる曲がありません。現在のキューを維持しました。"
    : result.missing
      ? `見つからない ${result.missing} 曲をスキップしました。`
      : "";
}
</script>
<template>
  <SmartPlaylistDetail v-if="smartStore.selected" @back="emit('back')" />
  <section
    v-else
    :aria-labelledby="id"
    class="space-y-4"
    @keydown.esc="editing.open.value && editing.close()"
  >
    <UButton
      v-if="store.selected && !editing.open.value"
      color="neutral"
      variant="ghost"
      icon="i-lucide-arrow-left"
      class="min-h-11"
      @click="emit('back')"
      >一覧に戻る</UButton
    >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0">
        <h2 :id="id" ref="heading" tabindex="-1" class="text-2xl font-semibold wrap-anywhere">
          {{ store.selected?.name ?? "プレイリスト" }}
        </h2>
        <p v-if="store.selected" class="text-sm text-muted">{{ store.items.length }} 曲</p>
      </div>
      <UButton v-if="editing.open.value" ref="doneButton" class="min-h-11" @click="editing.close"
        >完了</UButton
      >
      <template v-else-if="store.selected">
        <button
          ref="trigger"
          type="button"
          class="grid size-11 shrink-0 place-items-center rounded-md hover:bg-elevated"
          aria-label="プレイリストの操作"
          aria-haspopup="menu"
          :aria-expanded="menu.open.value"
          :disabled="disabled"
          @click="menu.show(trigger)"
        >
          <UIcon name="i-lucide-ellipsis" />
        </button>
        <UDropdownMenu
          v-if="menu.open.value"
          open
          :items="commands"
          :modal="false"
          :portal="false"
          :content="{ reference: trigger, align: 'end' }"
          :ui="{ item: 'min-h-11' }"
          @update:open="!$event && menu.close()"
        />
      </template>
      <div v-else-if="library.rootId" class="flex flex-wrap items-center gap-2">
        <UButton
          color="neutral"
          variant="soft"
          icon="i-lucide-sparkles"
          class="min-h-11"
          :disabled="smartDisabled"
          @click="smartForm.show($event.currentTarget as HTMLElement)"
          >スマート作成</UButton
        >
        <UButton
          icon="i-lucide-plus"
          class="min-h-11"
          :disabled="disabled"
          @click="nameForm.show($event.currentTarget as HTMLElement)"
          >作成</UButton
        >
      </div>
    </div>
    <p v-if="store.error" class="text-sm text-error" role="alert">{{ store.error }}</p>
    <p v-if="store.pending || smartStore.pending" class="sr-only" role="status">処理中…</p>
    <ActionPanel
      :open="nameForm.open.value"
      :title="store.selected ? '名前を変更' : 'プレイリストを作成'"
      @close="nameForm.close"
    >
      <PlaylistNameForm
        :initial-name="store.selected?.name"
        :disabled="disabled"
        @save="save"
        @cancel="nameForm.close"
      />
      <p v-if="store.error" role="alert" class="text-error">{{ store.error }}</p>
    </ActionPanel>
    <ActionPanel
      :open="smartForm.open.value"
      sheet
      title="スマートプレイリストを作成"
      @close="smartForm.close"
    >
      <SmartPlaylistForm
        :disabled="smartDisabled"
        :error-message="smartStore.error"
        @save="createSmart"
        @cancel="smartForm.close"
      />
    </ActionPanel>
    <ActionPanel :open="deletion.open.value" title="プレイリストを削除" @close="deletion.close">
      <p>「{{ store.selected?.name }}」を削除しますか？音楽ファイルは残ります。</p>
      <div class="mt-4 flex gap-2">
        <UButton color="neutral" variant="outline" class="min-h-11" @click="deletion.close"
          >キャンセル</UButton
        >
        <UButton color="error" class="min-h-11" :disabled="disabled" @click="store.remove"
          >削除する</UButton
        >
      </div>
      <p v-if="store.error" role="alert" class="text-error">{{ store.error }}</p>
    </ActionPanel>
    <template v-if="store.selected">
      <ListPlayback
        v-if="!editing.open.value"
        order="保存順"
        :disabled="disabled || !store.items.length"
        @play="play()"
      />
      <p role="status" :class="notice ? 'text-sm text-muted' : 'sr-only'">{{ notice }}</p>
      <p v-if="!store.items.length" class="py-2 text-sm text-muted">曲が入っていません。</p>
      <PlaylistEditor v-if="editing.open.value" />
      <TrackList v-else-if="store.items.length" :entries="store.items" @play-entry="play" />
    </template>
    <template v-else>
      <section
        v-if="library.rootId && (smartStore.playlists.length || smartStore.error)"
        aria-label="スマートプレイリスト"
        class="space-y-2"
      >
        <h3 class="text-sm font-semibold text-muted">スマートプレイリスト</h3>
        <div v-if="smartStore.error" class="flex flex-wrap items-center gap-2">
          <p class="text-sm text-error" role="alert">{{ smartStore.error }}</p>
          <UButton
            color="neutral"
            variant="ghost"
            class="min-h-11"
            :disabled="smartStore.pending"
            @click="smartStore.reload"
          >
            スマート一覧を再読み込み
          </UButton>
        </div>
        <ul
          v-if="smartStore.playlists.length"
          class="divide-y divide-default"
          aria-label="スマートプレイリスト一覧"
        >
          <li v-for="playlist in smartStore.playlists" :key="playlist.id">
            <UButton
              block
              color="neutral"
              variant="ghost"
              trailing-icon="i-lucide-chevron-right"
              :aria-label="playlist.name"
              class="min-h-14 gap-3 text-left wrap-anywhere"
              :ui="{ trailingIcon: 'ms-auto', leadingIcon: 'text-muted' }"
              :disabled="smartStore.pending"
              :data-smart-playlist="playlist.id"
              @click="emit('openSmart', playlist.id)"
            >
              <span
                class="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded bg-primary/10 text-primary"
                aria-hidden="true"
              >
                <UIcon name="i-lucide-sparkles" /><ArtworkImage
                  :src="smartStore.summaries.get(playlist.id)?.artwork"
                />
              </span>
              <span class="min-w-0 flex-1">
                <span class="flex items-center gap-1.5">
                  <span class="truncate">{{ playlist.name }}</span>
                  <UBadge color="primary" variant="subtle" size="xs" class="shrink-0"
                    >スマート</UBadge
                  >
                </span>
                <span class="block truncate text-xs text-muted">
                  {{
                    smartStore.summaries.get(playlist.id)?.ready
                      ? `${smartStore.summaries.get(playlist.id)?.count ?? 0} 曲`
                      : smartStore.summaries.get(playlist.id)?.error
                        ? "読込失敗"
                        : "読込中…"
                  }}
                  · {{ summarizeSmartPlaylist(playlist) }}
                </span>
              </span>
            </UButton>
          </li>
        </ul>
      </section>

      <section aria-label="手動プレイリスト" class="space-y-2">
        <h3 v-if="smartStore.playlists.length" class="text-sm font-semibold text-muted">
          手動プレイリスト
        </h3>
        <UButton
          v-if="store.error"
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
              :aria-label="playlist.name"
              class="min-h-14 gap-3 text-left wrap-anywhere"
              :ui="{ trailingIcon: 'ms-auto', leadingIcon: 'text-muted' }"
              :disabled="store.pending"
              :data-playlist="playlist.id"
              @click="emit('open', playlist.id)"
            >
              <span
                class="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded bg-elevated"
                aria-hidden="true"
              >
                <UIcon name="i-lucide-list-music" /><ArtworkImage
                  :src="store.summaries.get(playlist.id)?.artwork"
                />
              </span>
              <span class="min-w-0"
                ><span class="block truncate">{{ playlist.name }}</span
                ><span class="block text-xs text-muted"
                  >{{ store.summaries.get(playlist.id)?.count ?? 0 }} 曲</span
                ></span
              >
            </UButton>
          </li>
        </ul>
        <p v-else-if="!store.pending && !store.error" class="py-2 text-sm text-muted">
          {{
            library.rootId
              ? "プレイリストがありません。"
              : "プレイリストを使うには音楽フォルダーを選択してください。"
          }}
        </p>
      </section>
    </template>
  </section>
</template>
