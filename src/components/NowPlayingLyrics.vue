<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { storeToRefs } from "pinia";
import { computed, shallowRef, watch } from "vue";
import { readLocalLyrics } from "../lib/local-lyrics";
import { activeLyricIndex, type Lyrics } from "../lib/lyrics";
import { queryDirectoryPermission } from "../lib/storage";
import { useLibraryStore } from "../stores/library";
import { usePlayerStore } from "../stores/player";

const player = usePlayerStore();
const { current, currentId, currentTime, duration } = storeToRefs(player);
const { directory, needsPermission, rootRevision } = storeToRefs(useLibraryStore());
type LyricsState =
  | { status: "idle" | "loading" | "missing" | "error" | "permission" }
  | { status: "ready"; lyrics: Lyrics };
const state = shallowRef<LyricsState>({ status: "idle" });
const lyrics = computed(() => (state.value.status === "ready" ? state.value.lyrics : undefined));
const scroller = shallowRef<HTMLElement>();
const following = shallowRef(true);
// A short offset above center leaves room for the upcoming lines.
const readingAnchor = 0.44;
let automaticTop = 0;
let smoothTarget: number | undefined;

watch(
  [current, currentId, directory, rootRevision, needsPermission],
  ([track, entry, root, revision, blocked], _previous, onCleanup) => {
    following.value = true;
    if (scroller.value) scroller.value.scrollTop = 0;
    automaticTop = 0;
    smoothTarget = undefined;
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

function finishScroll(element: HTMLElement) {
  automaticTop = element.scrollTop;
  smoothTarget = undefined;
}

function centerCurrent(animate = false) {
  const element = scroller.value;
  if (!element || !following.value || lyrics.value?.kind !== "synced") return;
  const line = element.querySelector("[data-active]");
  let top = 0;
  if (line) {
    const row = line.getBoundingClientRect();
    const area = element.getBoundingClientRect();
    top =
      element.scrollTop +
      row.top -
      area.top +
      row.height / 2 -
      element.clientHeight * readingAnchor;
  }
  top = Math.max(0, Math.min(element.scrollHeight - element.clientHeight, top));
  const motion = animate && window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches;
  if (motion && Math.abs(top - element.scrollTop) > 1) {
    smoothTarget = top;
    element.scrollTo({ top, behavior: "smooth" });
  } else {
    element.scrollTop = top;
    finishScroll(element);
  }
}
watch([lyrics, active, scroller], ([value], [oldValue]) => centerCurrent(value === oldValue), {
  flush: "post",
});
watch(scroller, (element, _old, onCleanup) => {
  if (!element || typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(() => centerCurrent());
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});

function suspendFollow() {
  if (!following.value || lyrics.value?.kind !== "synced") return;
  following.value = false;
  const element = scroller.value;
  if (element && smoothTarget !== undefined) {
    element.scrollTo({ top: element.scrollTop, behavior: "instant" });
    finishScroll(element);
  }
}
function onScroll() {
  const element = scroller.value;
  if (!element) return;
  if (smoothTarget !== undefined) {
    if (Math.abs(element.scrollTop - smoothTarget) <= 1) finishScroll(element);
  } else if (element.scrollTop !== automaticTop) suspendFollow();
}
function onScrollEnd() {
  const element = scroller.value;
  if (element && smoothTarget !== undefined) finishScroll(element);
}
function onScrollKey(event: KeyboardEvent) {
  if (
    ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "Tab"].includes(event.key) ||
    (event.key === " " && event.target === scroller.value)
  )
    suspendFollow();
}
function onScrollPointer(event: PointerEvent) {
  if (event.pointerType === "mouse" && event.target === scroller.value) suspendFollow();
}
function resumeFollow() {
  scroller.value?.focus({ preventScroll: true });
  following.value = true;
  centerCurrent(true);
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
  <section id="now-playing-lyrics" class="now-playing-lyrics" aria-label="歌詞">
    <div
      v-if="lyrics"
      ref="scroller"
      class="lyrics-scroller"
      :class="{ 'lyrics-scroller-timed': lyrics.kind === 'synced' }"
      tabindex="0"
      role="region"
      aria-label="歌詞本文"
      @scroll.passive="onScroll"
      @scrollend="onScrollEnd"
      @wheel.passive="suspendFollow"
      @pointerdown.passive="onScrollPointer"
      @touchmove.passive="suspendFollow"
      @keydown="onScrollKey"
    >
      <p v-if="lyrics.kind === 'plain'" class="lyrics-plain wrap-anywhere whitespace-pre-wrap">
        {{ lyrics.text }}
      </p>
      <ol v-else class="lyrics-lines" aria-label="同期歌詞">
        <li
          v-for="(line, index) in lyrics.lines"
          :key="line.time"
          :data-active="index === active ? '' : undefined"
        >
          <button
            v-if="line.text"
            type="button"
            class="lyrics-line wrap-anywhere whitespace-pre-line"
            :data-near="Math.abs(index - active) <= 2 ? '' : undefined"
            :aria-current="index === active ? 'time' : undefined"
            :disabled="duration === null || line.time > duration"
            @click="player.seek(line.time)"
          >
            {{ line.text }}
          </button>
          <div v-else class="h-5" aria-hidden="true" />
        </li>
      </ol>
    </div>
    <p v-else class="lyrics-status text-sm text-muted" role="status">{{ statusMessage }}</p>
    <UButton
      v-if="lyrics?.kind === 'synced' && !following"
      color="primary"
      variant="solid"
      icon="i-lucide-locate-fixed"
      class="lyrics-follow min-h-11 shadow-lg"
      @click="resumeFollow"
      >現在行に戻る</UButton
    >
  </section>
</template>
