<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import UInput from "@nuxt/ui/components/Input.vue";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { storeToRefs } from "pinia";
import { usePlayerStore } from "../stores/player";
import { isSleepTimerMinutes, MAX_SLEEP_TIMER_MINUTES, type RepeatMode } from "../lib/player";
import { formatTime } from "../lib/format-time";
import NowPlayingArtwork from "./NowPlayingArtwork.vue";
import NowPlayingAmbient from "./NowPlayingAmbient.vue";
import NowPlayingLyrics from "./NowPlayingLyrics.vue";
import ActionPanel from "./ActionPanel.vue";
import { useViewLayer } from "../composables/view-layer";
import { usePageActivity } from "../composables/page-activity";
import { trackArtist, trackTitle } from "../lib/music-catalog";
import type { AmbientSurfaceTokens } from "../lib/artwork-colors";
import { NOW_PLAYING_MODES, type NowPlayingDisplayMode } from "../lib/settings";
import FavoriteToggle from "./FavoriteToggle.vue";
import EqualizerControls from "./EqualizerControls.vue";
import AudioVisualizer from "./AudioVisualizer.vue";
import AudioVisualizerControls from "./AudioVisualizerControls.vue";
import { useSettingsStore } from "../stores/settings";

const props = defineProps<{ open: boolean; rootRevision: number }>();
const emit = defineEmits<{ close: [] }>();
const player = usePlayerStore();
const settings = useSettingsStore();
const {
  visualizer,
  nowPlayingMode,
  ambientAudioReactive,
  ready: settingsReady,
} = storeToRefs(settings);
const {
  queue,
  order,
  currentId,
  playing,
  current,
  shuffle,
  repeat,
  currentTime,
  duration,
  volume,
  sleepTimer,
  audioRoute,
  error,
} = storeToRefs(player);
const { visible: pageVisible, reducedMotion } = usePageActivity();
const queuePanel = useViewLayer("queue");
const sleepPanel = useViewLayer("sleep-timer");
const equalizerPanel = useViewLayer("equalizer");
const displayModePanel = useViewLayer("display-mode");
type NowPlayingMode = "artwork" | "lyrics";
// A mode occupies a history entry, so Back returns to artwork before leaving the player.
const lyricsView = useViewLayer("lyrics", () => closeButton.value);
const mode = computed<NowPlayingMode>(() => (lyricsView.open.value ? "lyrics" : "artwork"));

const displayModeChoices: {
  value: NowPlayingDisplayMode;
  label: string;
  description: string;
}[] = [
  { value: "standard", label: "標準（初期設定）", description: "ジャケットと操作を見やすく表示" },
  { value: "record", label: "レコード", description: "再生中にジャケットをレコード盤のように回転" },
  { value: "ambient", label: "アンビエント", description: "ジャケットの色から穏やかな背景を生成" },
];
const displayModeIcons: Record<NowPlayingDisplayMode, string> = {
  standard: "i-lucide-image",
  record: "i-lucide-disc-3",
  ambient: "i-lucide-sparkles",
};
const displayModeIcon = computed(() => displayModeIcons[nowPlayingMode.value]);
const anySheetOpen = computed(
  () =>
    queuePanel.open.value ||
    sleepPanel.open.value ||
    equalizerPanel.open.value ||
    displayModePanel.open.value,
);
const motionActive = computed(
  () =>
    props.open &&
    playing.value &&
    pageVisible.value &&
    !reducedMotion.value &&
    !anySheetOpen.value &&
    !lyricsView.open.value,
);
const ambientAudioNote = computed(() =>
  audioRoute.value === "bypass" || audioRoute.value === "equalizer"
    ? "現在の音声出力に合わせて背景が緩やかに動きます。"
    : "イコライザーやビジュアライザーで Web Audio を有効にしている間のみ連動します。通常再生のままでも背景表示は利用できます。",
);
const ambientSurface = shallowRef<AmbientSurfaceTokens>();
const dialogStyle = computed(() => {
  if (nowPlayingMode.value !== "ambient" || !ambientSurface.value) return undefined;
  return {
    "--ambient-bg": ambientSurface.value.background,
    "--ambient-accent": ambientSurface.value.accent,
    "--ambient-scrim": ambientSurface.value.scrim,
  };
});

function toggleLyrics(event: MouseEvent) {
  if (lyricsView.open.value) lyricsView.close();
  else lyricsView.show(event.currentTarget as HTMLElement);
}
const sleepChoices = [
  ...[15, 30, 45, 60].map((minutes) => ({ value: String(minutes), label: `${minutes}分` })),
  { value: "custom", label: "カスタム" },
  { value: "track-end", label: "曲終了時に停止" },
];
const sleepChoice = ref("");
const customMinutes = ref("");
const now = ref(Date.now());
const sleepSetting = computed(() => {
  if (sleepChoice.value === "track-end") return "track-end";
  const minutes = Number(sleepChoice.value === "custom" ? customMinutes.value : sleepChoice.value);
  return isSleepTimerMinutes(minutes) ? minutes : undefined;
});
const sleepStatus = computed(() => {
  const timer = sleepTimer.value;
  if (!timer) return "";
  if (timer.mode === "track-end") return "曲終了時に停止";
  return `残り ${formatTime(Math.max(0, Math.ceil((timer.deadline - now.value) / 1000)))}`;
});
watch(
  [() => props.open, sleepTimer],
  ([open, timer], _previous, onCleanup) => {
    if (!open || timer?.mode !== "duration") return;
    function refreshCountdown() {
      now.value = Date.now();
      player.refreshSleepTimer();
    }
    refreshCountdown();
    const interval = window.setInterval(refreshCountdown, 1000);
    onCleanup(() => window.clearInterval(interval));
  },
  { immediate: true },
);
function showSleepPanel(event: MouseEvent) {
  sleepChoice.value = "";
  customMinutes.value = "";
  sleepPanel.show(event.currentTarget as HTMLElement);
}
function applySleepTimer() {
  const setting = sleepSetting.value;
  if (setting !== undefined && player.setSleepTimer(setting)) sleepPanel.close();
}
function cancelSleepTimer() {
  player.cancelSleepTimer();
  sleepPanel.close();
}
function closeTopPanel() {
  if (displayModePanel.open.value) displayModePanel.close();
  else if (equalizerPanel.open.value) equalizerPanel.close();
  else if (sleepPanel.open.value) sleepPanel.close();
  else if (queuePanel.open.value) queuePanel.close();
  else if (lyricsView.open.value) lyricsView.close();
  else emit("close");
}
const dialog = ref<HTMLDialogElement>();
const closeButton = ref<HTMLButtonElement>();
const modes: RepeatMode[] = ["off", "all", "one"];
const repeatLabels: Record<RepeatMode, string> = { off: "オフ", all: "全曲", one: "1曲" };
function cycleRepeat() {
  player.setRepeat(modes[(modes.indexOf(repeat.value) + 1) % modes.length]!);
}
function inputValue(event: Event) {
  return Number((event.target as HTMLInputElement).value);
}
let previousFocus: HTMLElement | null = null;
let previousOverflow = "";
function show() {
  if (!dialog.value || dialog.value.open) return;
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  previousOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";
  dialog.value.showModal();
  closeButton.value?.focus();
}
function hide() {
  if (!dialog.value?.open) return;
  dialog.value.close();
  document.body.style.overflow = previousOverflow;
  if (previousFocus?.isConnected) previousFocus.focus();
  else document.querySelector<HTMLElement>("main:not([hidden] main) h2[tabindex]")?.focus();
}
function onEscape(event: KeyboardEvent) {
  if (event.key !== "Escape" || !props.open || !dialog.value?.open) return;
  // The focused control can become disabled during a track change. Handle
  // Escape even if focus fell back to the body, before Reka and the native dialog.
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) closeTopPanel();
}
onMounted(() => {
  window.addEventListener("keydown", onEscape, true);
  if (props.open) show();
});
// Use a watcher rather than remounting the application or the playback store.
watch(
  () => props.open,
  (open) => {
    if (open) show();
    else hide();
  },
  { flush: "post" },
);
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onEscape, true);
  hide();
});
</script>

<template>
  <dialog
    ref="dialog"
    class="now-playing"
    :data-display-mode="nowPlayingMode"
    :data-lyrics="mode === 'lyrics' ? '' : undefined"
    :style="dialogStyle"
    aria-labelledby="now-playing-label"
    aria-modal="true"
    @cancel.prevent="closeTopPanel"
  >
    <NowPlayingAmbient
      v-if="open && nowPlayingMode === 'ambient'"
      :track="current"
      :motion-active="motionActive"
      :audio-reactive="ambientAudioReactive"
      @surface="ambientSurface = $event"
    />
    <div class="now-playing-content" :data-mode="mode" :data-display-mode="nowPlayingMode">
      <header class="now-playing-header">
        <button
          ref="closeButton"
          type="button"
          class="icon-button"
          aria-label="再生中の画面を閉じる"
          @click="emit('close')"
        >
          <UIcon name="i-lucide-chevron-down" />
        </button>
        <h2 id="now-playing-label" class="text-sm font-semibold">再生中</h2>
        <div v-if="open && current" class="now-playing-header-actions">
          <UButton
            :color="nowPlayingMode !== 'standard' ? 'primary' : 'neutral'"
            :variant="nowPlayingMode !== 'standard' ? 'soft' : 'ghost'"
            :icon="displayModeIcon"
            class="min-h-11 min-w-11 justify-center"
            aria-haspopup="dialog"
            :aria-label="`表示モード: ${NOW_PLAYING_MODES[nowPlayingMode]}`"
            :title="`表示モード: ${NOW_PLAYING_MODES[nowPlayingMode]}`"
            @click="displayModePanel.show($event.currentTarget as HTMLElement)"
          >
            <span class="hidden sm:inline">表示</span>
          </UButton>
          <UButton
            :color="mode === 'lyrics' ? 'primary' : 'neutral'"
            :variant="mode === 'lyrics' ? 'soft' : 'ghost'"
            icon="i-lucide-text-quote"
            class="min-h-11"
            :aria-pressed="mode === 'lyrics'"
            :aria-controls="mode === 'lyrics' ? 'now-playing-lyrics' : undefined"
            @click="toggleLyrics"
            >歌詞</UButton
          >
        </div>
      </header>
      <NowPlayingArtwork
        :open="open"
        :track="current"
        :root-revision="rootRevision"
        :display-mode="nowPlayingMode"
        :spinning="motionActive && nowPlayingMode === 'record'"
        :compact="mode === 'lyrics'"
      />
      <NowPlayingLyrics v-if="open && mode === 'lyrics'" />
      <div class="now-playing-info">
        <div class="now-playing-track">
          <p class="now-playing-title truncate font-semibold" aria-live="polite">
            {{ current ? trackTitle(current) : "曲が選択されていません" }}
          </p>
          <p v-if="current?.metadata?.artist" class="truncate text-sm text-muted">
            {{ current.metadata.artist }}
          </p>
          <p v-if="current?.metadata?.album" class="now-playing-album truncate text-sm text-muted">
            {{ current.metadata.album }}
          </p>
        </div>
        <FavoriteToggle v-if="open && current" :track="current" :icon-only="mode === 'lyrics'" />
        <p v-if="error" class="text-sm text-error" role="alert">{{ error }}</p>
      </div>
      <div class="now-playing-controls">
        <AudioVisualizer v-if="open && visualizer.enabled" :active="!anySheetOpen" />
        <div class="now-playing-timeline">
          <input
            type="range"
            class="now-playing-position w-full"
            aria-label="再生位置"
            :aria-valuetext="`${formatTime(currentTime)} / ${formatTime(duration)}`"
            min="0"
            :max="duration ?? 0"
            step="0.1"
            :value="currentTime"
            :disabled="duration === null"
            @input="player.seek(inputValue($event))"
          />
          <div class="flex justify-between text-xs tabular-nums text-muted" aria-hidden="true">
            <span>{{ formatTime(currentTime) }}</span
            ><span>{{ formatTime(duration) }}</span>
          </div>
        </div>
        <div class="transport-controls">
          <UButton
            color="neutral"
            :variant="shuffle ? 'soft' : 'ghost'"
            size="lg"
            icon="i-lucide-shuffle"
            aria-label="シャッフル"
            :aria-pressed="shuffle"
            @click="player.setShuffle(!shuffle)"
          />
          <UButton
            color="neutral"
            variant="ghost"
            size="lg"
            icon="i-lucide-skip-back"
            aria-label="前の曲"
            :disabled="currentId === null || order.indexOf(currentId) <= 0"
            @click="player.previous"
          />
          <UButton
            class="play-primary"
            size="xl"
            :icon="playing ? 'i-lucide-pause' : 'i-lucide-play'"
            :aria-label="playing ? '一時停止' : '再生'"
            :disabled="!queue.length"
            @click="player.toggle"
          />
          <UButton
            color="neutral"
            variant="ghost"
            size="lg"
            icon="i-lucide-skip-forward"
            aria-label="次の曲"
            :disabled="
              currentId === null ||
              (repeat !== 'all' && order.indexOf(currentId) >= order.length - 1)
            "
            @click="player.next"
          />
          <UButton
            color="neutral"
            :variant="repeat === 'off' ? 'ghost' : 'soft'"
            size="lg"
            :icon="repeat === 'one' ? 'i-lucide-repeat-1' : 'i-lucide-repeat'"
            :aria-label="`リピート: ${repeatLabels[repeat]}`"
            @click="cycleRepeat"
          />
        </div>
        <div class="now-playing-tools">
          <label class="now-playing-volume flex min-w-0 items-center gap-2">
            <UIcon name="i-lucide-volume-2" class="size-4 shrink-0 text-muted" />
            <input
              type="range"
              class="h-11 min-w-0 flex-1"
              aria-label="音量"
              min="0"
              max="1"
              step="0.01"
              :value="volume"
              @input="player.setVolume(inputValue($event))"
            />
          </label>
          <UButton
            icon="i-lucide-list-music"
            color="neutral"
            :variant="mode === 'lyrics' ? 'ghost' : 'soft'"
            class="now-playing-tool min-h-11"
            aria-haspopup="dialog"
            :title="mode === 'lyrics' ? '再生キュー' : undefined"
            @click="queuePanel.show($event.currentTarget as HTMLElement)"
            ><span :class="{ 'sr-only': mode === 'lyrics' }"
              >キュー ({{ queue.length }})</span
            ></UButton
          >
          <UButton
            color="neutral"
            :variant="sleepTimer ? 'soft' : 'ghost'"
            icon="i-lucide-timer"
            class="now-playing-tool min-h-11"
            aria-haspopup="dialog"
            :title="mode === 'lyrics' ? sleepStatus || 'スリープタイマー' : undefined"
            :disabled="currentId === null"
            @click="showSleepPanel"
          >
            <span :class="{ 'sr-only': mode === 'lyrics' }">スリープタイマー</span>
            <span
              v-if="sleepStatus"
              :class="mode === 'lyrics' ? 'sr-only' : 'ml-auto tabular-nums'"
              >{{ sleepStatus }}</span
            >
          </UButton>
          <UButton
            color="neutral"
            :variant="audioRoute === 'equalizer' ? 'soft' : 'ghost'"
            icon="i-lucide-sliders-horizontal"
            class="now-playing-tool min-h-11"
            aria-haspopup="dialog"
            :title="mode === 'lyrics' ? 'イコライザー' : undefined"
            @click="equalizerPanel.show($event.currentTarget as HTMLElement)"
            ><span :class="{ 'sr-only': mode === 'lyrics' }">イコライザー</span></UButton
          >
          <AudioVisualizerControls v-if="open" compact :icon-only="mode === 'lyrics'" />
        </div>
      </div>
    </div>
    <!-- Action panels stay inside the native dialog's top layer. -->
    <ActionPanel
      v-if="open"
      sheet
      :portal="false"
      :open="displayModePanel.open.value"
      title="再生画面の表示"
      @close="displayModePanel.close"
    >
      <div v-if="displayModePanel.open.value" class="space-y-4">
        <fieldset class="space-y-2" :disabled="!settingsReady">
          <legend class="mb-2 text-sm font-medium">表示モード</legend>
          <label
            v-for="choice in displayModeChoices"
            :key="choice.value"
            class="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-default p-3 has-checked:border-primary has-focus-visible:outline-2"
          >
            <input
              type="radio"
              name="now-playing-display-mode"
              :value="choice.value"
              :checked="nowPlayingMode === choice.value"
              class="mt-1 shrink-0 accent-primary"
              @change="settings.setNowPlayingMode(choice.value)"
            />
            <span class="min-w-0 space-y-0.5">
              <span class="block text-sm font-medium">{{ choice.label }}</span>
              <span class="block text-xs text-muted">{{ choice.description }}</span>
            </span>
          </label>
        </fieldset>
        <div v-if="nowPlayingMode === 'ambient'" class="space-y-2 border-t border-default pt-3">
          <label class="flex min-h-11 cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              class="mt-1 shrink-0 accent-primary"
              :checked="ambientAudioReactive"
              :disabled="!settingsReady"
              @change="
                settings.setAmbientAudioReactive(($event.target as HTMLInputElement).checked)
              "
            />
            <span class="min-w-0 space-y-0.5">
              <span class="block text-sm font-medium">音に合わせて背景を揺らす</span>
              <span class="block text-xs text-muted">{{ ambientAudioNote }}</span>
            </span>
          </label>
        </div>
        <p v-if="reducedMotion" class="text-xs text-muted" role="status">
          動きを減らす設定に合わせて回転や背景のアニメーションを停止しています。
        </p>
      </div>
    </ActionPanel>
    <ActionPanel
      sheet
      :portal="false"
      :open="equalizerPanel.open.value"
      title="イコライザー"
      @close="equalizerPanel.close"
    >
      <EqualizerControls v-if="equalizerPanel.open.value" />
    </ActionPanel>
    <ActionPanel
      sheet
      :portal="false"
      :open="sleepPanel.open.value"
      title="スリープタイマー"
      @close="sleepPanel.close"
    >
      <form class="space-y-4" @submit.prevent="applySleepTimer">
        <p v-if="sleepStatus" class="text-sm font-medium tabular-nums">{{ sleepStatus }}</p>
        <fieldset>
          <legend class="mb-2 text-sm font-medium">停止するタイミング</legend>
          <div class="grid grid-cols-2 gap-2">
            <label
              v-for="choice in sleepChoices"
              :key="choice.value"
              class="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-default px-3 py-2 text-sm has-checked:border-primary has-focus-visible:outline-2"
            >
              <input
                v-model="sleepChoice"
                type="radio"
                name="sleep-timer-choice"
                :value="choice.value"
                class="shrink-0 accent-primary"
              />
              {{ choice.label }}
            </label>
          </div>
        </fieldset>
        <div v-if="sleepChoice === 'custom'" class="space-y-1">
          <label for="sleep-timer-minutes" class="block text-sm font-medium">分数</label>
          <UInput
            id="sleep-timer-minutes"
            :model-value="customMinutes"
            type="number"
            inputmode="numeric"
            min="1"
            :max="MAX_SLEEP_TIMER_MINUTES"
            step="1"
            required
            aria-describedby="sleep-timer-minutes-note"
            :aria-invalid="customMinutes !== '' && sleepSetting === undefined"
            :ui="{ base: 'min-h-11' }"
            @update:model-value="customMinutes = String($event ?? '')"
          />
          <p id="sleep-timer-minutes-note" class="text-sm text-muted">
            1〜{{ MAX_SLEEP_TIMER_MINUTES }}分の整数を入力してください。
          </p>
        </div>
        <p class="text-sm text-muted">
          画面ロック中や別のアプリを使っている間は、停止が遅れることがあります。再起動や更新でページが再読み込みされると、タイマーは解除されます。
        </p>
        <div class="flex flex-wrap justify-end gap-2">
          <UButton
            v-if="sleepTimer"
            type="button"
            color="neutral"
            variant="outline"
            class="min-h-11"
            @click="cancelSleepTimer"
            >タイマーを解除</UButton
          >
          <UButton type="submit" class="min-h-11" :disabled="sleepSetting === undefined"
            >設定</UButton
          >
        </div>
      </form>
    </ActionPanel>
    <ActionPanel
      sheet
      :portal="false"
      :open="queuePanel.open.value"
      title="再生キュー"
      @close="queuePanel.close"
    >
      <ol class="queue-list divide-y divide-default">
        <li v-for="(entry, queueIndex) in queue" :key="entry.id" class="flex items-center gap-1">
          <UButton
            class="min-w-0 flex-1 justify-start"
            color="neutral"
            :aria-current="entry.id === currentId ? 'true' : undefined"
            :variant="entry.id === currentId ? 'soft' : 'ghost'"
            @click="player.playId(entry.id)"
            ><span class="min-w-0 text-left"
              ><span class="block truncate">{{ trackTitle(entry.track) }}</span
              ><span class="block truncate text-xs text-toned">{{
                trackArtist(entry.track)
              }}</span></span
            ></UButton
          >
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-arrow-up"
            :aria-label="`${queueIndex + 1} 曲目 ${trackTitle(entry.track)} を上へ`"
            :disabled="queueIndex === 0"
            @click="player.moveQueue(queueIndex, queueIndex - 1)"
          />
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-arrow-down"
            :aria-label="`${queueIndex + 1} 曲目 ${trackTitle(entry.track)} を下へ`"
            :disabled="queueIndex === queue.length - 1"
            @click="player.moveQueue(queueIndex, queueIndex + 1)"
          />
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            :aria-label="`${queueIndex + 1} 曲目 ${trackTitle(entry.track)} を削除`"
            @click="player.removeFromQueue(entry.id)"
          />
        </li>
      </ol>
    </ActionPanel>
  </dialog>
</template>
