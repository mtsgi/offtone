import { computed, onScopeDispose, shallowReactive, shallowRef } from "vue";
import { defineStore } from "pinia";
import { createPlayer } from "../lib/player";
import type { Track } from "../lib/library";
import type { RootId, TrackMetadata } from "../lib/catalog";
import { readSavedPlayback, type SavedPlayback } from "../lib/playback-session";
import { loadPlayback, savePlayback } from "../lib/storage";
import { useInsightsStore } from "./insights";
import { usePlayHistoryStore } from "./play-history";
import {
  equalizerBands,
  EQ_FREQUENCIES,
  getPreset,
  loadEqualizer,
  normalizeGain,
  saveEqualizer,
  type EqualizerSettings,
} from "../lib/equalizer";

const POSITION_SAVE_INTERVAL = 5000;

interface PlaybackSession {
  rootId?: RootId;
  restoration?: Promise<void>;
  ready: boolean;
  dirty: boolean;
}

/** 再生サービスの状態と操作を画面へ公開する。 */
export const usePlayerStore = defineStore("player", () => {
  let session: PlaybackSession = { ready: false, dirty: false };
  const history = usePlayHistoryStore();
  const insights = useInsightsStore();
  const equalizerSettings = shallowRef(loadEqualizer());
  const equalizerSaveFailed = shallowRef(false);
  const player = createPlayer(
    undefined,
    (track) => {
      const rootId = session.rootId;
      const qualify = history.beginAttempt(rootId, track);
      const onListening = insights.beginSession(rootId, track);
      if (!qualify && !onListening) return;
      return { qualify, onListening };
    },
    equalizerSettings.value,
  );
  const state = shallowRef(player.getState());
  let updatingLibrary = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pendingSaves = new Map<RootId, SavedPlayback>();
  let writing: Promise<void> | undefined;

  function saveNow(): Promise<void> | undefined {
    clearTimeout(timer);
    timer = undefined;
    const { rootId, ready, dirty } = session;
    if (!rootId || !ready || !dirty) return writing;
    session.dirty = false;
    pendingSaves.set(rootId, player.capturePlayback(rootId));
    // Serialize writes and keep just the latest pending snapshot for each root.
    writing ??= Promise.resolve().then(async () => {
      for (const [id, snapshot] of pendingSaves) {
        pendingSaves.delete(id);
        try {
          await savePlayback(snapshot);
        } catch {
          if (session.rootId === id && session.ready && !pendingSaves.has(id)) session.dirty = true;
        }
      }
      writing = undefined;
    });
    return writing;
  }

  async function flushPlayback(): Promise<void> {
    player.refreshPosition();
    await saveNow();
    await Promise.all([history.flush(), insights.flush()]);
  }
  const onPageHide = () => void flushPlayback();
  window.addEventListener("pagehide", onPageHide);

  const unsubscribe = player.subscribe((next) => {
    const previous = state.value;
    const changed =
      next.queue !== previous.queue ||
      next.order !== previous.order ||
      next.currentId !== previous.currentId ||
      next.shuffle !== previous.shuffle ||
      next.repeat !== previous.repeat ||
      next.volume !== previous.volume ||
      (previous.playing && !next.playing) ||
      (previous.seeking && !next.seeking);
    const moved = next.currentTime !== previous.currentTime;
    if ((changed || moved) && (session.ready || !updatingLibrary)) {
      session.dirty = true;
      // Once the user acts on this queue, a late restore must leave it alone.
      if (session.rootId) session.ready = true;
      if (session.ready) {
        if (changed) void saveNow();
        else timer ??= setTimeout(saveNow, POSITION_SAVE_INTERVAL);
      }
    }
    state.value = next;
  });

  onScopeDispose(() => {
    window.removeEventListener("pagehide", onPageHide);
    void flushPlayback();
    session = { ready: false, dirty: false };
    unsubscribe();
    player.dispose();
  });

  const tracks = computed(() => state.value.tracks);
  const index = computed(() => state.value.index);
  const playing = computed(() => state.value.playing);
  const error = computed(() => state.value.error);
  const queue = computed(() => state.value.queue);
  const order = computed(() => state.value.order);
  const currentId = computed(() => state.value.currentId);
  const currentEntry = computed(() => queue.value.find((entry) => entry.id === currentId.value));
  const current = computed(() => currentEntry.value?.track);
  const shuffle = computed(() => state.value.shuffle);
  const repeat = computed(() => state.value.repeat);
  const currentTime = computed(() => state.value.currentTime);
  const duration = computed(() => state.value.duration);
  const seeking = computed(() => state.value.seeking);
  const volume = computed(() => state.value.volume);
  const sleepTimer = computed(() => state.value.sleepTimer);
  const audioRoute = computed(() => state.value.audioRoute);
  const equalizer = computed(() => equalizerSettings.value);

  function updateEqualizer(next: EqualizerSettings, activate = false): void {
    equalizerSettings.value = next;
    player.setEqualizer(next, activate);
    equalizerSaveFailed.value = !saveEqualizer(next);
  }
  function setEqualizerEnabled(enabled: boolean): void {
    updateEqualizer({ ...equalizerSettings.value, enabled }, enabled);
  }
  function setEqualizerPreset(id: string): void {
    const preset = id === "custom" ? id : getPreset(id)?.id;
    if (preset) updateEqualizer({ ...equalizerSettings.value, preset });
  }
  function setEqualizerBand(index: number, gain: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= EQ_FREQUENCIES.length) return;
    const settings = equalizerSettings.value;
    const customBands = [...equalizerBands(settings)];
    customBands[index] = normalizeGain(gain);
    updateEqualizer({ ...settings, preset: "custom", customBands });
  }
  function setEqualizerPreamp(gain: number): void {
    updateEqualizer({ ...equalizerSettings.value, preamp: normalizeGain(gain) });
  }
  function useNativeAudio(): void {
    setEqualizerEnabled(false);
    player.stopAudioProcessing();
  }

  // Each track is independently reactive; file handles remain unproxied. Queue entries
  // refer to the same objects, so presentation changes do not rebuild the queue.
  function setTracks(tracks: Track[]): void {
    void flushPlayback();
    session = { ready: false, dirty: false };
    updatingLibrary = true;
    try {
      player.setTracks(tracks.map((track) => shallowReactive(track)));
    } finally {
      updatingLibrary = false;
    }
  }
  function updateTracks(tracks: Track[]): void {
    updatingLibrary = true;
    try {
      player.updateTracks(tracks.map((track) => shallowReactive(track)));
    } finally {
      updatingLibrary = false;
    }
  }
  function restorePlayback(rootId: RootId): Promise<void> {
    const active = session;
    active.rootId = rootId;
    if (active.dirty || active.ready) {
      active.ready = true;
      void saveNow();
      return Promise.resolve();
    }
    active.restoration ??= (async () => {
      // A prior visit to this root may still have a write in flight.
      await writing;
      if (session !== active || active.ready) return;
      const raw = await loadPlayback(rootId).catch(() => undefined);
      if (session !== active || active.ready) return;
      const saved = readSavedPlayback(raw, rootId);
      active.ready = true;
      if (saved) player.restorePlayback(saved);
    })();
    return active.restoration;
  }
  function addTrack(track: Track): void {
    const canonical = state.value.tracks.find((item) => item.path === track.path);
    player.addTrack(canonical ?? shallowReactive(track));
  }
  function updateTrackMetadata(track: Track, metadata?: TrackMetadata, artworkUrl?: string): void {
    track.metadata = metadata;
    track.artworkUrl = artworkUrl;
    if (current.value === track) player.refreshMetadata();
  }

  return {
    tracks,
    index,
    playing,
    error,
    current,
    currentEntry,
    queue,
    order,
    currentId,
    shuffle,
    repeat,
    currentTime,
    duration,
    seeking,
    volume,
    sleepTimer,
    audioRoute,
    equalizer,
    equalizerSaveFailed: computed(() => equalizerSaveFailed.value),
    audioProcessingSupported: player.audioProcessingSupported,
    setEqualizerEnabled,
    setEqualizerPreset,
    setEqualizerBand,
    setEqualizerPreamp,
    useNativeAudio,
    activateAudioProcessing: player.activateAudioProcessing,
    createAudioAnalyser: player.createAudioAnalyser,
    setTracks,
    updateTracks,
    resolveTrack: player.resolveTrack,
    restorePlayback,
    flushPlayback,
    updateTrackMetadata,
    playAt: player.playAt,
    playAlbum: player.playAlbum,
    playPlaylist: player.playPlaylist,
    playTrackList: player.playTrackList,
    toggle: player.toggle,
    previous: player.previous,
    next: player.next,
    playId: player.playId,
    setShuffle: player.setShuffle,
    setRepeat: player.setRepeat,
    addTrack,
    playNext: player.playNext,
    removeFromQueue: player.removeFromQueue,
    moveQueue: player.moveQueue,
    seek: player.seek,
    setVolume: player.setVolume,
    setSleepTimer: player.setSleepTimer,
    cancelSleepTimer: player.cancelSleepTimer,
    refreshSleepTimer: player.refreshSleepTimer,
  };
});
