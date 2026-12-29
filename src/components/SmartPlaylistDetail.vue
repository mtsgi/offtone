<script setup lang="ts">
import UBadge from "@nuxt/ui/components/Badge.vue";
import UButton from "@nuxt/ui/components/Button.vue";
import UDropdownMenu from "@nuxt/ui/components/DropdownMenu.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import { computed, nextTick, ref, useId, watch } from "vue";
import { useViewLayer } from "../composables/view-layer";
import { describeSortOrder, formatRuleLabel } from "../lib/smart-playlist-evaluator";
import type { SmartPlaylistDraft } from "../lib/smart-playlists";
import { useLibraryStore } from "../stores/library";
import { useSmartPlaylistsStore } from "../stores/smart-playlists";
import ActionPanel from "./ActionPanel.vue";
import ListPlayback from "./ListPlayback.vue";
import PlaylistNameForm from "./PlaylistNameForm.vue";
import SmartPlaylistForm from "./SmartPlaylistForm.vue";
import TrackList from "./TrackList.vue";

const emit = defineEmits<{ back: [] }>();
const store = useSmartPlaylistsStore();
const library = useLibraryStore();

const heading = ref<HTMLElement>();
const trigger = ref<HTMLElement>();
const notice = ref("");
const id = useId();
const dateFormat = new Intl.DateTimeFormat("ja-JP", { dateStyle: "short", timeStyle: "short" });

const menu = useViewLayer("smart-playlist-menu");
const editor = useViewLayer("edit-smart-playlist", () => trigger.value);
const nameForm = useViewLayer("smart-playlist-name", () => trigger.value);
const deletion = useViewLayer("delete-smart-playlist", () => trigger.value);

const disabled = computed(() => !store.available || store.pending);
const selected = computed(() => store.selected);
const state = computed(() => store.selectedState);
const evaluation = computed(() => store.selectedEvaluation);

const commands = [
  { label: "条件を編集", icon: "i-lucide-sliders-horizontal", layer: editor },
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
  () => selected.value?.id,
  () => {
    notice.value = "";
    void nextTick(() => heading.value?.focus());
  },
  { immediate: true },
);

async function saveEdit(draft: SmartPlaylistDraft) {
  const current = selected.value;
  if (!current) return;
  if (await store.update(current.id, draft)) editor.close();
}

async function saveRename(name: string) {
  if (await store.rename(name)) nameForm.close();
}

function play(startIndex = 0) {
  const result = store.play(startIndex);
  if (!result) return;
  notice.value = !result.playable ? "再生できる曲がありません。現在のキューを維持しました。" : "";
}

function trackStatDetail(trackId?: string): string {
  if (!trackId) return "";
  const stats = store.playStats.get(trackId);
  if (!stats || stats.playCount === 0) return "未再生（記録なし）";
  return `${stats.playCount} 回 · ${dateFormat.format(stats.lastPlayedAt)}`;
}
</script>

<template>
  <section v-if="selected" :aria-labelledby="id" class="space-y-4">
    <UButton
      color="neutral"
      variant="ghost"
      icon="i-lucide-arrow-left"
      class="min-h-11"
      @click="emit('back')"
    >
      一覧に戻る
    </UButton>

    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0 space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <h2 :id="id" ref="heading" tabindex="-1" class="text-2xl font-semibold wrap-anywhere">
            {{ selected.name }}
          </h2>
          <UBadge color="primary" variant="subtle" icon="i-lucide-sparkles">スマート</UBadge>
        </div>
        <p class="text-sm text-muted">
          <template v-if="state?.ready">
            {{
              evaluation.truncated
                ? `全 ${evaluation.totalMatched} 曲中 ${evaluation.tracks.length} 曲を表示`
                : `${evaluation.tracks.length} 曲`
            }}
            · {{ describeSortOrder(selected.sort) }}
          </template>
          <template v-else-if="state?.error">データを読み込めませんでした</template>
          <template v-else>読み込み中…</template>
        </p>
      </div>

      <div class="flex shrink-0 items-center gap-1">
        <button
          ref="trigger"
          type="button"
          class="grid size-11 shrink-0 place-items-center rounded-md hover:bg-elevated"
          aria-label="スマートプレイリストの操作"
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
      </div>
    </div>

    <div class="space-y-2 rounded-lg bg-elevated/60 p-3 text-xs">
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="font-medium text-muted">
          {{
            selected.rules.length === 0
              ? "すべての曲を対象"
              : selected.match === "all"
                ? "すべて一致 (AND)"
                : "いずれかに一致 (OR)"
          }}
        </span>
        <UBadge
          v-for="rule in selected.rules"
          :key="rule.id"
          color="neutral"
          variant="outline"
          size="sm"
        >
          {{ formatRuleLabel(rule) }}
        </UBadge>
        <UBadge v-if="selected.limit !== null" color="neutral" variant="subtle" size="sm">
          最大 {{ selected.limit }} 曲
        </UBadge>
      </div>
      <p v-if="state?.deps.usesPlayStats" class="text-muted">
        再生回数・最終再生日時は、このフォルダーで履歴記録を開始した以降の再生が対象です（導入前・履歴削除前は未計測）。
      </p>
      <p v-if="library.analysis.active" role="status" class="text-muted">
        タグ解析中（{{ library.analysis.done }} /
        {{ library.analysis.total }}）のため結果が更新される場合があります。
      </p>
    </div>

    <p v-if="store.error" class="text-sm text-error" role="alert">{{ store.error }}</p>
    <p v-if="store.pending" class="sr-only" role="status">処理中…</p>

    <ActionPanel
      :open="editor.open.value"
      sheet
      title="スマートプレイリストを編集"
      @close="editor.close"
    >
      <SmartPlaylistForm
        :initial="selected"
        :disabled="disabled"
        :error-message="store.error"
        @save="saveEdit"
        @cancel="editor.close"
      />
    </ActionPanel>

    <ActionPanel :open="nameForm.open.value" title="名前を変更" @close="nameForm.close">
      <PlaylistNameForm
        :initial-name="selected.name"
        :disabled="disabled"
        @save="saveRename"
        @cancel="nameForm.close"
      />
      <p v-if="store.error" role="alert" class="text-error">{{ store.error }}</p>
    </ActionPanel>

    <ActionPanel
      :open="deletion.open.value"
      title="スマートプレイリストを削除"
      @close="deletion.close"
    >
      <p>「{{ selected.name }}」を削除しますか？音楽ファイルや再生中のキューは残ります。</p>
      <div class="mt-4 flex gap-2">
        <UButton color="neutral" variant="outline" class="min-h-11" @click="deletion.close">
          キャンセル
        </UButton>
        <UButton color="error" class="min-h-11" :disabled="disabled" @click="store.remove">
          削除する
        </UButton>
      </div>
      <p v-if="store.error" role="alert" class="text-error">{{ store.error }}</p>
    </ActionPanel>

    <div v-if="state?.error" class="flex flex-wrap items-center gap-2">
      <p role="alert" class="text-sm text-error">
        お気に入りまたは再生履歴を読み込めませんでした。
      </p>
      <UButton color="neutral" variant="outline" class="min-h-11" @click="store.retryData">
        再試行
      </UButton>
    </div>
    <p v-else-if="!state?.ready" role="status" class="text-sm text-muted">読み込み中…</p>
    <template v-else>
      <ListPlayback
        :order="describeSortOrder(selected.sort, evaluation.tracks.length)"
        :disabled="disabled || !evaluation.tracks.length"
        @play="play()"
      />
      <p role="status" :class="notice ? 'text-sm text-muted' : 'sr-only'">{{ notice }}</p>
      <div v-if="!evaluation.tracks.length" class="space-y-3 py-2">
        <p class="text-sm text-muted">条件に一致する曲がありません。</p>
        <UButton
          color="neutral"
          variant="outline"
          icon="i-lucide-sliders-horizontal"
          class="min-h-11"
          :disabled="disabled"
          @click="editor.show($event.currentTarget as HTMLElement)"
        >
          条件を編集
        </UButton>
      </div>
      <TrackList
        v-else-if="state.deps.usesPlayStats"
        :tracks="evaluation.tracks"
        custom-play
        aria-label="スマートプレイリストの曲"
        @play-track="(_, index) => play(index)"
      >
        <template #track-detail="{ track }">{{ trackStatDetail(track.id) }}</template>
      </TrackList>
      <TrackList
        v-else
        :tracks="evaluation.tracks"
        custom-play
        aria-label="スマートプレイリストの曲"
        @play-track="(_, index) => play(index)"
      />
    </template>
  </section>
</template>
