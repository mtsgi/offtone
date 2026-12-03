<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import UModal from "@nuxt/ui/components/Modal.vue";
import { storeToRefs } from "pinia";
import { computed, shallowRef, watch } from "vue";
import { formatTime } from "../lib/format-time";
import { readLocalLyrics } from "../lib/local-lyrics";
import { activeLyricIndex, type Lyrics } from "../lib/lyrics";
import { trackTitle } from "../lib/music-catalog";
import { queryDirectoryPermission } from "../lib/storage";
import { useLibraryStore } from "../stores/library";
import { usePlayerStore } from "../stores/player";

defineEmits<{ close: [] }>();
const closeButton = { "aria-label": "歌詞を閉じる", class: "size-11 justify-center" };
const player = usePlayerStore();
const { current, currentId, currentTime, duration, order, playing, repeat } = storeToRefs(player);
const { directory, needsPermission, rootRevision } = storeToRefs(useLibraryStore());
type LyricsState =
  | { status: "idle" | "loading" | "missing" | "error" | "permission" }
  | { status: "ready"; lyrics: Lyrics };
const state = shallowRef<LyricsState>({ status: "idle" });
const lyrics = computed(() => (state.value.status === "ready" ? state.value.lyrics : undefined));
const scroller = shallowRef<HTMLElement>();
const following = shallowRef(true);
let automaticTop = 0;

watch(
  [current, currentId, directory, rootRevision, needsPermission],
  ([track, entry, root, revision, blocked], _previous, onCleanup) => {
    following.value = true;
    if (scroller.value) scroller.value.scrollTop = 0;
    automaticTop = 0;
    state.value = { status: "idle" };
    if (!track) return;
    if (blocked) {
      state.value = { status: "permission" };
      return;
    }

    let request: AbortController | undefined;
    let permissionCheck = 0;
    let granted: boolean | undefined;
    let disposed = false;
    const isCurrent = () =>
      !disposed &&
      current.value === track &&
      currentId.value === entry &&
      directory.value === root &&
      rootRevision.value === revision &&
      !needsPermission.value;
    async function canRead() {
      if (!root) return true;
      try {
        return (await queryDirectoryPermission(root)) === "granted";
      } catch {
        return false;
      }
    }
    async function checkPermission() {
      const check = ++permissionCheck;
      const allowed = await canRead();
      if (check !== permissionCheck || !isCurrent() || allowed === granted) return;
      granted = allowed;
      request?.abort();
      if (!allowed) {
        state.value = { status: "permission" };
        return;
      }
      state.value = { status: "loading" };
      const { signal } = (request = new AbortController());
      try {
        const result = await readLocalLyrics(track!, root, signal);
        if (signal.aborted || !isCurrent()) return;
        const stillAllowed = await canRead();
        if (signal.aborted || !isCurrent()) return;
        granted = stillAllowed;
        state.value = !stillAllowed
          ? { status: "permission" }
          : result
            ? { status: "ready", lyrics: result }
            : { status: "missing" };
      } catch (cause) {
        if (signal.aborted || !isCurrent()) return;
        const denied =
          cause instanceof DOMException &&
          (cause.name === "NotAllowedError" || cause.name === "SecurityError");
        if (denied) granted = false;
        state.value = { status: denied ? "permission" : "error" };
      }
    }
    function checkWhenVisible() {
      if (!document.hidden) void checkPermission();
    }

    state.value = { status: "loading" };
    void checkPermission();
    window.addEventListener("focus", checkWhenVisible);
    document.addEventListener("visibilitychange", checkWhenVisible);
    onCleanup(() => {
      disposed = true;
      request?.abort();
      window.removeEventListener("focus", checkWhenVisible);
      document.removeEventListener("visibilitychange", checkWhenVisible);
    });
  },
  { immediate: true },
);

const active = computed(() =>
  lyrics.value?.kind === "synced" ? activeLyricIndex(lyrics.value.lines, currentTime.value) : -1,
);

function centerCurrent() {
  const element = scroller.value;
  if (!element || !following.value || lyrics.value?.kind !== "synced") return;
  const line = element.querySelector("[data-active]");
  if (line) {
    const row = line.getBoundingClientRect();
    const area = element.getBoundingClientRect();
    element.scrollTop += row.top - area.top + (row.height - element.clientHeight) / 2;
  } else element.scrollTop = 0;
  automaticTop = element.scrollTop;
}
watch([lyrics, active, scroller], centerCurrent, { flush: "post" });
watch(scroller, (element, _old, onCleanup) => {
  if (!element || typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(centerCurrent);
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});
function suspendFollow() {
  if (lyrics.value?.kind === "synced") following.value = false;
}
function onScroll() {
  if (scroller.value?.scrollTop !== automaticTop) suspendFollow();
}
function onScrollKey(event: KeyboardEvent) {
  if (
    ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "Tab"].includes(event.key) ||
    (event.key === " " && event.target === scroller.value)
  )
    suspendFollow();
}
function resumeFollow() {
  following.value = true;
  centerCurrent();
}

const statusMessage = computed(() => {
  switch (state.value.status) {
    case "loading":
      return "歌詞を読み込んでいます…";
    case "permission":
      return "フォルダーへの読み取り権限を確認してください。";
    case "error":
      return "歌詞を読み込めませんでした。";
    case "missing":
      return "この曲の歌詞が見つかりませんでした。";
    default:
      return "";
  }
});
</script>

<template>
  <!-- Now Playing already locks page scrolling. Keep the backdrop in its top layer. -->
  <div aria-hidden="true" class="pointer-events-auto fixed inset-0 z-40 bg-black/45" />
  <UModal
    open
    :overlay="false"
    :portal="false"
    title="歌詞"
    :description="current ? trackTitle(current) : undefined"
    :close="closeButton"
    :content="{ onCloseAutoFocus: (event: Event) => event.preventDefault() }"
    :ui="{
      content: 'lyrics-dialog z-50 sm:max-w-2xl',
      header: 'min-h-14 shrink-0 px-4 py-2 sm:px-6',
      close: 'top-1.5 end-3',
      description: 'mt-0 truncate pr-10',
      wrapper: 'min-w-0',
      body: 'flex min-h-0 flex-1 flex-col overflow-hidden p-0 sm:p-0',
      footer: 'min-h-14 shrink-0 flex-wrap justify-between gap-x-2 gap-y-0 px-3 py-1 sm:px-5',
    }"
    @update:open="!$event && $emit('close')"
  >
    <template #body>
      <div
        v-if="lyrics"
        ref="scroller"
        class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-6"
        tabindex="0"
        role="region"
        aria-label="歌詞本文"
        @scroll.passive="onScroll"
        @wheel.passive="suspendFollow"
        @touchmove.passive="suspendFollow"
        @keydown="onScrollKey"
      >
        <p
          v-if="lyrics.kind === 'plain'"
          class="px-3 text-lg leading-relaxed wrap-anywhere whitespace-pre-wrap"
        >
          {{ lyrics.text }}
        </p>
        <ol v-else class="space-y-1" aria-label="同期歌詞">
          <li
            v-for="(line, index) in lyrics.lines"
            :key="line.time"
            :data-active="index === active ? '' : undefined"
          >
            <button
              v-if="line.text"
              type="button"
              class="flex min-h-11 w-full items-baseline gap-3 rounded-lg border-s-2 px-3 py-2.5 text-start leading-relaxed enabled:cursor-pointer enabled:hover:bg-elevated focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary motion-safe:transition-colors"
              :class="
                index === active
                  ? 'border-primary bg-primary/10 text-highlighted'
                  : 'border-transparent text-toned'
              "
              :aria-current="index === active ? 'time' : undefined"
              :disabled="duration === null || line.time > duration"
              @click="player.seek(line.time)"
            >
              <span class="shrink-0 text-xs tabular-nums text-muted">{{
                formatTime(Math.max(0, line.time))
              }}</span>
              <span
                class="text-lg wrap-anywhere whitespace-pre-line"
                :class="{ 'font-semibold': index === active }"
                >{{ line.text }}</span
              >
            </button>
            <div v-else class="h-5" aria-hidden="true" />
          </li>
        </ol>
      </div>
      <div
        v-else
        class="grid flex-1 place-items-center px-4 py-3 text-center text-sm text-muted"
        role="status"
      >
        {{ statusMessage }}
      </div>
    </template>
    <template #footer>
      <div class="flex items-center gap-0.5">
        <UButton
          color="neutral"
          variant="ghost"
          class="size-11 justify-center"
          icon="i-lucide-skip-back"
          aria-label="前の曲"
          :disabled="currentId === null || order.indexOf(currentId) <= 0"
          @click="player.previous"
        />
        <UButton
          color="neutral"
          variant="soft"
          class="size-11 justify-center"
          :icon="playing ? 'i-lucide-pause' : 'i-lucide-play'"
          :aria-label="playing ? '一時停止' : '再生'"
          :disabled="currentId === null"
          @click="player.toggle"
        />
        <UButton
          color="neutral"
          variant="ghost"
          class="size-11 justify-center"
          icon="i-lucide-skip-forward"
          aria-label="次の曲"
          :disabled="
            currentId === null || (repeat !== 'all' && order.indexOf(currentId) >= order.length - 1)
          "
          @click="player.next"
        />
        <span class="px-1 text-xs tabular-nums text-muted">{{ formatTime(currentTime) }}</span>
      </div>
      <UButton
        v-if="lyrics?.kind === 'synced'"
        :color="following ? 'neutral' : 'primary'"
        :variant="following ? 'ghost' : 'soft'"
        class="min-h-11"
        @click="resumeFollow"
        >現在行に戻る</UButton
      >
    </template>
  </UModal>
</template>
