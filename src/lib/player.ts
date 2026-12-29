import type { Track } from "./library";
import { diagnostics } from "./diagnostics";
import { trackId, type RootId } from "./catalog";
import { capturePlayback, type SavedPlayback } from "./playback-session";
import { observePlaybackHistory, type BeginPlaybackObservation } from "./playback-history-observer";
import type { PlaylistEntryId } from "./playlists";
import { DEFAULT_EQUALIZER, type EqualizerSettings } from "./equalizer";
import { createAudioProcessing, type AudioRoute } from "./audio-processing";

type PlayablePlaylistEntry = { id: PlaylistEntryId; track: Track };

export interface QueueEntry {
  readonly id: number;
  readonly track: Track;
  readonly playlistEntryId?: PlaylistEntryId;
}
export type RepeatMode = "off" | "all" | "one";
export type SleepTimer =
  | { readonly mode: "duration"; readonly deadline: number }
  | { readonly mode: "track-end"; readonly entryId: number };
export const MAX_SLEEP_TIMER_MINUTES = 180;

export function isSleepTimerMinutes(minutes: number): boolean {
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_SLEEP_TIMER_MINUTES;
}

export interface PlaybackState {
  readonly tracks: Track[];
  /** Index in the library, retained for existing callers. */
  readonly index: number;
  readonly queue: QueueEntry[];
  readonly order: number[];
  readonly currentId: number | null;
  readonly playing: boolean;
  readonly error: string;
  readonly shuffle: boolean;
  readonly repeat: RepeatMode;
  readonly currentTime: number;
  readonly duration: number | null;
  readonly seeking: boolean;
  readonly volume: number;
  readonly sleepTimer: SleepTimer | null;
  readonly audioRoute: AudioRoute;
}
type PlaybackListener = (state: PlaybackState) => void;

const stopped = {
  playing: false,
  currentTime: 0,
  duration: null,
  seeking: false,
} as const;
const PLAY_RETRY_ERROR = "再生を開始できませんでした。もう一度お試しください。";

export function createPlayer(
  audio: HTMLAudioElement = new Audio(),
  beginHistoryAttempt?: BeginPlaybackObservation,
  initialEqualizer = DEFAULT_EQUALIZER,
) {
  const history = beginHistoryAttempt && observePlaybackHistory(audio, beginHistoryAttempt);
  let state: PlaybackState = {
    tracks: [],
    index: -1,
    queue: [],
    order: [],
    currentId: null,
    playing: false,
    error: "",
    shuffle: false,
    repeat: "off",
    currentTime: 0,
    duration: null,
    seeking: false,
    volume: audio.volume,
    sleepTimer: null,
    audioRoute: "native",
  };
  const listeners = new Set<PlaybackListener>();
  // Keep relative paths scoped to this library, even before it has a persistent root ID.
  let libraryTracks = new WeakSet<Track>();
  let nextId = 0;
  let objectUrl: string | undefined;
  let generation = 0;
  let pending = false;
  let disposed = false;
  let edited = false;
  let resumePosition: number | undefined;
  let metadataKey: string | null | undefined;
  let sleepTimeout: ReturnType<typeof setTimeout> | undefined;
  let sleepStop: SleepTimer["mode"] | undefined;
  let trackEnd: "paused-at-end" | "handled" | undefined;
  let equalizer = initialEqualizer;
  type AudioProcessing = ReturnType<typeof createAudioProcessing>;
  let processing: AudioProcessing | undefined;
  let starting: { graph: AudioProcessing; result: Promise<boolean> } | undefined;
  let recovering: AudioProcessing | undefined;
  const audioProcessingSupported = typeof AudioContext !== "undefined";
  const currentEntry = () => state.queue.find((entry) => entry.id === state.currentId);
  const currentTrack = () => currentEntry()?.track;
  const log = (event: Parameters<typeof diagnostics.record>[0], cause?: unknown) => {
    if (diagnostics.isEnabled()) diagnostics.record(event, audio, currentTrack(), cause);
  };
  function syncMedia(): void {
    if (!("mediaSession" in navigator)) return;
    const media = navigator.mediaSession;
    media.playbackState = state.playing ? "playing" : "paused";
    const track = currentTrack();
    const key = track ? JSON.stringify([track.name, track.metadata, track.artworkUrl]) : null;
    try {
      if (track && key !== metadataKey && typeof MediaMetadata !== "undefined") {
        media.metadata = new MediaMetadata({
          title: track.metadata?.title || track.name.replace(/\.[^.]+$/, ""),
          artist: track.metadata?.artist || "",
          album: track.metadata?.album || "",
          artwork: track.artworkUrl ? [{ src: track.artworkUrl }] : [],
        });
        metadataKey = key;
      } else if (!track && metadataKey !== null) {
        media.metadata = null;
        metadataKey = null;
      }
    } catch {
      // Some platforms reject MediaMetadata or Blob artwork URLs; playback remains independent.
    }
    if (typeof media.setPositionState === "function") {
      try {
        if (state.duration !== null)
          media.setPositionState({
            duration: state.duration,
            position: Math.min(state.duration, state.currentTime),
            playbackRate:
              Number.isFinite(audio.playbackRate) && audio.playbackRate > 0
                ? audio.playbackRate
                : 1,
          });
        else media.setPositionState();
      } catch {
        /* Some browsers do not implement position state fully. */
      }
    }
  }
  function update(changes: Partial<PlaybackState>): void {
    const next = { ...state, ...changes };
    if (next.sleepTimer?.mode === "track-end" && next.sleepTimer.entryId !== next.currentId)
      next.sleepTimer = null;
    state = next;
    syncMedia();
    for (const listener of listeners) listener(state);
  }
  function updateAudioRoute(audioRoute: AudioRoute): void {
    if (state.audioRoute === audioRoute) return;
    log(`audio-route-${audioRoute}`);
    update({ audioRoute });
  }
  function processingRoute(): AudioRoute {
    if (processing?.context.state !== "running") return "interrupted";
    return equalizer.enabled ? "equalizer" : "bypass";
  }
  function activateAudioProcessing(): Promise<boolean> {
    if (disposed || !audioProcessingSupported || document.hidden) return Promise.resolve(false);
    if (processing) return processing.resume();
    if (starting) return starting.result;
    if (navigator.userActivation?.isActive === false) return Promise.resolve(false);

    let graph: AudioProcessing;
    try {
      graph = createAudioProcessing();
    } catch {
      updateAudioRoute("fallback");
      return Promise.resolve(false);
    }
    const result = graph.resume().then((running) => {
      if (starting?.graph !== graph) return false;
      starting = undefined;
      if (!running || graph.context.state !== "running" || document.hidden) {
        const available = running && graph.context.state === "running";
        graph.dispose();
        updateAudioRoute(available ? "native" : "fallback");
        return false;
      }
      try {
        graph.apply(equalizer, true);
        graph.attach(audio);
      } catch {
        if (graph.attached) replaceWithNativeAudio();
        graph.dispose();
        updateAudioRoute("fallback");
        return false;
      }
      processing = graph;
      graph.context.addEventListener("statechange", onAudioContextStateChange);
      updateAudioRoute(processingRoute());
      return true;
    });
    starting = { graph, result };
    updateAudioRoute("starting");
    return result;
  }
  const onAudioContextStateChange = () => recoverAudioProcessing();
  function recoverAudioProcessing(forPlayback = false): void {
    const graph = processing;
    if (!graph) return;
    const context = graph.context;
    if (context.state === "closed") {
      stopAudioProcessing("fallback");
      return;
    }
    const running = context.state === "running";
    history?.setOutputAvailable(running);
    updateAudioRoute(processingRoute());
    if (running || (!forPlayback && audio.paused) || recovering === graph) return;
    recovering = graph;
    void graph.resume().then(() => {
      if (recovering === graph) recovering = undefined;
      if (processing !== graph) return;
      if (context.state === "running") recoverAudioProcessing();
      else if (!audio.paused) stopAudioProcessing("fallback");
    });
  }
  function prepareAudioProcessing(automatic = false): void {
    if (processing) recoverAudioProcessing(true);
    else if (!automatic && equalizer.enabled && state.audioRoute === "native")
      void activateAudioProcessing();
  }
  function setEqualizer(settings: EqualizerSettings, activate = false): void {
    const wasEnabled = equalizer.enabled;
    equalizer = settings;
    if (processing) {
      processing.apply(settings);
      updateAudioRoute(processingRoute());
    } else if (settings.enabled && activate) {
      void activateAudioProcessing();
    } else if (wasEnabled && !settings.enabled && (starting || state.audioRoute === "fallback")) {
      stopAudioProcessing();
    }
  }
  function stopAudioProcessing(route: "native" | "fallback" = "native"): void {
    starting?.graph.dispose();
    starting = undefined;
    if (processing) {
      const graph = processing;
      processing = undefined;
      graph.context.removeEventListener("statechange", onAudioContextStateChange);
      replaceWithNativeAudio();
      graph.dispose();
    }
    updateAudioRoute(route);
  }
  function replaceWithNativeAudio(): void {
    expireSleepTimer();
    // The element may reach the end before its queued ended event is delivered.
    finishTrackIfEnded();
    const url = objectUrl;
    const shouldPlay =
      url !== undefined && !sleepStop && (pending || !audio.paused) && !audio.ended;
    const position = resumePosition ?? audio.currentTime;
    const native = new Audio();
    native.volume = audio.volume;
    native.muted = audio.muted;
    native.defaultPlaybackRate = audio.defaultPlaybackRate;
    native.playbackRate = audio.playbackRate;
    if (url) {
      generation++;
      pending = false;
    }
    listenToAudio("removeEventListener");
    history?.replaceAudio(native);
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    audio = native;
    history?.setOutputAvailable(true);
    listenToAudio("addEventListener");
    if (url) {
      // The queue entry and Blob URL remain owned by the player.
      resumePosition = position > 0 && Number.isFinite(position) ? position : undefined;
      audio.src = url;
      try {
        if (resumePosition !== undefined) audio.currentTime = resumePosition;
      } catch {
        // updatePosition retries once metadata is available.
      }
      if (shouldPlay) void playLoadedSource(true);
      else update({ playing: false });
    }
  }
  function clearSource(): void {
    sleepStop = undefined;
    trackEnd = undefined;
    history?.finish();
    const url = objectUrl;
    objectUrl = undefined;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    if (url) URL.revokeObjectURL(url);
  }
  function cancelSelection(): void {
    generation++;
    pending = false;
    resumePosition = undefined;
    clearSource();
  }
  function libraryIndex(id: number | null, queue = state.queue, tracks = state.tracks): number {
    const entry = queue.find((item) => item.id === id);
    return entry ? tracks.findIndex((track) => track.path === entry.track.path) : -1;
  }
  function shuffled(ids: number[]): number[] {
    const result = [...ids];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j]!, result[i]!];
    }
    return result;
  }
  function makeEntry(item: Track | PlayablePlaylistEntry): QueueEntry {
    const id = ++nextId;
    return "track" in item
      ? { id, track: item.track, playlistEntryId: item.id }
      : { id, track: item };
  }
  function resolveTrack(track: Track): Track | undefined {
    if (libraryTracks.has(track)) return state.tracks.find((item) => item.path === track.path);
    if (track.id !== undefined) return state.tracks.find((item) => item.id === track.id);
  }
  function setTracks(tracks: Track[]): void {
    cancelSelection();
    clearSleepTimeout();
    libraryTracks = new WeakSet(tracks);
    edited = false;
    const queue = tracks.map(makeEntry);
    update({
      tracks,
      queue,
      order: state.shuffle ? shuffled(queue.map((e) => e.id)) : queue.map((e) => e.id),
      currentId: null,
      index: -1,
      error: "",
      sleepTimer: null,
      ...stopped,
    });
  }
  function restorePlayback(saved: SavedPlayback): void {
    const byId = new Map(state.tracks.map((track) => [trackId(saved.rootId, track.path), track]));
    const known = new Set(saved.edited ? [...saved.library, ...saved.queue] : saved.queue);
    const entries = saved.queue.map((id) => {
      const track = byId.get(id);
      return track ? makeEntry(track) : undefined;
    });
    const additions = [...byId].flatMap(([id, track]) => (known.has(id) ? [] : [makeEntry(track)]));
    const queue = [...entries.filter((entry) => entry !== undefined), ...additions];
    if (!saved.edited) {
      const libraryIndexes = new Map(state.tracks.map((track, index) => [track, index]));
      queue.sort((a, b) => libraryIndexes.get(a.track)! - libraryIndexes.get(b.track)!);
    }
    const order = saved.shuffle
      ? [
          ...saved.order.flatMap((index) => {
            const entry = entries[index];
            return entry ? [entry.id] : [];
          }),
          ...shuffled(additions.map((entry) => entry.id)),
        ]
      : queue.map((entry) => entry.id);
    const currentId = saved.current === null ? null : (entries[saved.current]?.id ?? null);
    cancelSelection();
    clearSleepTimeout();
    edited = saved.edited;
    if (currentId !== null && saved.position > 0) resumePosition = saved.position;
    if (saved.volume !== undefined) audio.volume = saved.volume;
    update({
      ...stopped,
      queue,
      order,
      currentId,
      index: libraryIndex(currentId, queue),
      currentTime: resumePosition ?? 0,
      error: "",
      shuffle: saved.shuffle,
      repeat: saved.repeat,
      volume: audio.volume,
      sleepTimer: null,
    });
  }
  function updateTracks(tracks: Track[]): void {
    for (const track of tracks) libraryTracks.add(track);
    const oldPaths = new Set(state.tracks.map((track) => track.path));
    const byPath = new Map(tracks.map((track) => [track.path, track]));
    let queue: QueueEntry[];
    if (edited) {
      queue = state.queue.flatMap((entry) => {
        const track = byPath.get(entry.track.path);
        return track ? [{ ...entry, track }] : [];
      });
      queue.push(...tracks.filter((track) => !oldPaths.has(track.path)).map(makeEntry));
    } else {
      const existingByPath = new Map<string, QueueEntry>();
      for (const entry of state.queue) {
        if (!existingByPath.has(entry.track.path)) existingByPath.set(entry.track.path, entry);
      }
      queue = tracks.map((track) => {
        const existing = existingByPath.get(track.path);
        return existing ? { ...existing, track } : makeEntry(track);
      });
    }
    const ids = new Set(queue.map((entry) => entry.id));
    let order = state.shuffle
      ? state.order.filter((id) => ids.has(id))
      : queue.map((entry) => entry.id);
    if (state.shuffle) {
      const orderedIds = new Set(order);
      order = [
        ...order,
        ...shuffled(queue.map((entry) => entry.id).filter((id) => !orderedIds.has(id))),
      ];
    }
    const removedCurrent = state.currentId !== null && !ids.has(state.currentId);
    if (removedCurrent) cancelSelection();
    const currentId = removedCurrent ? null : state.currentId;
    update({
      tracks,
      queue,
      order,
      currentId,
      index: libraryIndex(currentId, queue, tracks),
      error: removedCurrent || state.playing ? "" : state.error,
      ...(removedCurrent ? stopped : {}),
    });
  }
  function setShuffle(shuffle: boolean): void {
    if (shuffle === state.shuffle) return;
    const ids = state.queue.map((entry) => entry.id);
    const order = shuffle
      ? state.currentId === null
        ? shuffled(ids)
        : [state.currentId, ...shuffled(ids.filter((id) => id !== state.currentId))]
      : ids;
    update({ shuffle, order });
  }
  function setRepeat(repeat: RepeatMode): void {
    update({ repeat });
  }
  function addTrack(track: Track): void {
    edited = true;
    const entry = makeEntry(track);
    update({ queue: [...state.queue, entry], order: [...state.order, entry.id] });
  }
  function playNext(track: Track): boolean {
    const target = resolveTrack(track);
    if (!target || disposed) return false;
    const entry = makeEntry(target);
    const queue = [...state.queue];
    const order = [...state.order];
    // Insert after the current occurrence in both the editable and active playback order.
    queue.splice(queue.findIndex(({ id }) => id === state.currentId) + 1, 0, entry);
    order.splice(order.indexOf(state.currentId ?? -1) + 1, 0, entry.id);
    edited = true;
    update({ queue, order });
    return true;
  }
  function removeFromQueue(id: number): void {
    if (!state.queue.some((entry) => entry.id === id)) return;
    edited = true;
    const queue = state.queue.filter((entry) => entry.id !== id);
    const order = state.order.filter((item) => item !== id);
    if (state.currentId === id) {
      cancelSelection();
      update({
        queue,
        order,
        currentId: null,
        index: -1,
        error: "",
        ...stopped,
      });
    } else update({ queue, order });
  }
  function moveQueue(from: number, to: number): void {
    if (from < 0 || to < 0 || from >= state.queue.length || to >= state.queue.length || from === to)
      return;
    edited = true;
    const queue = [...state.queue];
    const [entry] = queue.splice(from, 1);
    queue.splice(to, 0, entry!);
    update({ queue, order: state.shuffle ? state.order : queue.map((item) => item.id) });
  }
  async function playSelection(
    id: number,
    replacement?: QueueEntry[],
    automatic = false,
  ): Promise<void> {
    if (disposed || !(replacement ?? state.queue).some((entry) => entry.id === id)) return;
    if (expireSleepTimer() && automatic) return;
    log("play-request");
    const run = ++generation;
    pending = true;
    clearSource();
    prepareAudioProcessing(automatic);
    const attempted = new Set<number>();
    let candidate: number | undefined = id;
    while (candidate !== undefined && !attempted.has(candidate)) {
      const queue = replacement ?? state.queue;
      const entry = queue.find((item) => item.id === candidate);
      if (!entry || run !== generation) return;
      attempted.add(candidate);
      if (candidate !== state.currentId) resumePosition = undefined;
      update({
        ...stopped,
        ...(replacement
          ? {
              queue,
              order: queue.map((item) => item.id),
              shuffle: false,
              repeat: state.repeat === "one" ? "off" : state.repeat,
              error: "",
            }
          : {}),
        currentId: candidate,
        index: libraryIndex(candidate, queue),
        currentTime: resumePosition ?? 0,
      });
      replacement = undefined;
      log("track-switch");
      if (run !== generation) return;
      history?.start(entry.track);
      let reading = true;
      try {
        const file = await entry.track.handle.getFile();
        reading = false;
        if (run !== generation || expireSleepTimer()) return;
        objectUrl = URL.createObjectURL(file);
        audio.src = objectUrl;
        await audio.play();
        if (run !== generation || expireSleepTimer()) return;
        pending = false;
        updatePosition();
        return;
      } catch (cause) {
        if (run !== generation || expireSleepTimer()) return;
        log(reading ? "read-failure" : "play-failure", cause);
        const sleepTimer = state.sleepTimer?.mode === "track-end" ? null : state.sleepTimer;
        if (objectUrl && cause instanceof DOMException && cause.name === "NotAllowedError") {
          pending = false;
          update({
            playing: false,
            sleepTimer,
            error: "再生を開始できませんでした。再生ボタンを押してください。",
          });
          return;
        }
        resumePosition = undefined;
        clearSource();
        update({
          ...stopped,
          sleepTimer,
          error: `「${entry.track.name}」を再生できませんでした。`,
        });
        const position = state.order.indexOf(candidate);
        candidate = state.order[position + 1];
      }
    }
    if (run === generation) {
      pending = false;
      update({ playing: false });
    }
  }
  function playId(id: number): Promise<void> {
    return playSelection(id);
  }
  async function playTrackList(
    items: readonly Track[] | readonly PlayablePlaylistEntry[],
    startIndex = 0,
  ): Promise<void> {
    if (disposed || !Number.isInteger(startIndex) || !items[startIndex]) return;
    // Require tracks from the current library. A stale selection may belong to another
    // folder with the same relative paths.
    const library = new Set(state.tracks);
    if (!items.every((item) => library.has("track" in item ? item.track : item))) return;
    const queue = items.map(makeEntry);
    edited = true;
    await playSelection(queue[startIndex]!.id, queue);
  }
  async function playAt(target: number): Promise<void> {
    const track = state.tracks[target];
    if (!track) return;
    let entry = state.queue.find((item) => item.track.path === track.path);
    if (!entry) {
      addTrack(track);
      entry = state.queue[state.queue.length - 1];
    }
    if (entry) await playId(entry.id);
  }
  function pause(): void {
    if (pending) {
      generation++;
      pending = false;
      clearSource();
      if (state.currentTime > 0) resumePosition = state.currentTime;
      update({ ...stopped, currentTime: resumePosition ?? 0 });
    } else audio.pause();
  }
  function clearSleepTimeout(): void {
    clearTimeout(sleepTimeout);
    sleepTimeout = undefined;
  }
  function scheduleSleepTimeout(deadline: number): void {
    // A clock adjustment can move the remaining time beyond the timeout limit.
    const delay = Math.min(2_147_483_647, Math.max(0, deadline - Date.now()));
    sleepTimeout = setTimeout(() => {
      if (state.sleepTimer?.mode !== "duration" || state.sleepTimer.deadline !== deadline) return;
      if (!expireSleepTimer()) scheduleSleepTimeout(deadline);
    }, delay);
  }
  function setSleepTimer(setting: number | "track-end"): boolean {
    if (disposed || state.currentId === null) return false;
    if (setting !== "track-end" && !isSleepTimerMinutes(setting)) return false;
    expireSleepTimer();
    clearSleepTimeout();
    if (setting === "track-end") {
      update({ sleepTimer: { mode: "track-end", entryId: state.currentId } });
    } else {
      const deadline = Date.now() + setting * 60_000;
      scheduleSleepTimeout(deadline);
      update({ sleepTimer: { mode: "duration", deadline } });
    }
    return true;
  }
  function cancelSleepTimer(): void {
    if (!state.sleepTimer) return;
    clearSleepTimeout();
    update({ sleepTimer: null });
  }
  function expireSleepTimer(): boolean {
    const timer = state.sleepTimer;
    if (timer?.mode !== "duration" || Date.now() < timer.deadline) return false;
    clearSleepTimeout();
    // A play promise can still be pending after the loaded source has started.
    // Keep that source and invalidate the promise so we can save its actual position.
    if (pending && objectUrl && !audio.paused) {
      generation++;
      pending = false;
    }
    if (pending || (objectUrl && !audio.paused)) pause();
    // The final timeupdate can arrive before ended. Keep the latter from advancing.
    if (objectUrl && sleepStop !== "track-end") sleepStop = "duration";
    updatePosition();
    update({ playing: false, sleepTimer: null });
    return true;
  }
  async function toggle(): Promise<void> {
    if (disposed) return;
    if (state.playing || pending) {
      if (!expireSleepTimer()) pause();
      return;
    }
    expireSleepTimer();
    if (state.currentId === null || !objectUrl || sleepStop === "track-end") {
      const id = state.currentId ?? state.order[0];
      if (
        sleepStop === "track-end" &&
        state.duration !== null &&
        state.currentTime < state.duration
      )
        resumePosition = state.currentTime;
      if (id !== undefined && id !== null) await playId(id);
    } else {
      sleepStop = undefined;
      log("play-request");
      prepareAudioProcessing();
      await playLoadedSource();
    }
  }
  async function playLoadedSource(preserveTrackEndTimer = false): Promise<void> {
    const run = ++generation;
    pending = true;
    try {
      await audio.play();
      if (run === generation && !expireSleepTimer()) {
        pending = false;
        updatePosition();
        if (state.error === PLAY_RETRY_ERROR) update({ error: "" });
      }
    } catch (cause) {
      if (run !== generation || expireSleepTimer()) return;
      log("play-failure", cause);
      pending = false;
      update({
        playing: false,
        sleepTimer:
          !preserveTrackEndTimer && state.sleepTimer?.mode === "track-end"
            ? null
            : state.sleepTimer,
        error: PLAY_RETRY_ERROR,
      });
    }
  }
  function previous(): void {
    const pos = state.order.indexOf(state.currentId ?? -1);
    if (pos > 0) void playId(state.order[pos - 1]!);
  }
  function advance(automatic = false): void {
    if (state.currentId === null) return;
    if (automatic && state.repeat === "one") {
      void playSelection(state.currentId, undefined, true);
      return;
    }
    const pos = state.order.indexOf(state.currentId);
    const id = state.order[pos + 1] ?? (state.repeat === "all" ? state.order[0] : undefined);
    if (id !== undefined) void playSelection(id, undefined, automatic);
    else if (automatic) update({ playing: false });
  }
  function next(): void {
    advance();
  }
  function seek(seconds: number): void {
    if (
      !objectUrl ||
      pending ||
      audio.error ||
      state.duration === null ||
      !Number.isFinite(seconds)
    )
      return;
    try {
      const target = Math.max(0, Math.min(state.duration, seconds));
      if (audio.currentTime !== target) {
        history?.suspendForSeek();
        audio.currentTime = target;
      } else {
        history?.progress();
      }
      updatePosition();
      log("seek");
    } catch {
      /* The resource may no longer be seekable. */
    }
  }
  function setVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    audio.volume = Math.max(0, Math.min(1, volume));
    update({ volume: audio.volume });
  }
  function updatePosition(): void {
    if (!objectUrl || audio.error) return;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
    if (resumePosition !== undefined) {
      if (duration === null) return;
      try {
        const position = Math.min(duration, resumePosition);
        if (audio.currentTime !== position) {
          history?.suspendForSeek();
          audio.currentTime = position;
        } else {
          history?.progress();
        }
      } catch {
        // The resource may no longer be seekable.
      }
      resumePosition = undefined;
    } else if (pending) return;
    const currentTime = Number.isFinite(audio.currentTime)
      ? Math.max(0, duration === null ? audio.currentTime : Math.min(duration, audio.currentTime))
      : 0;
    if (
      duration !== state.duration ||
      currentTime !== state.currentTime ||
      audio.seeking !== state.seeking
    )
      update({ duration, currentTime, seeking: audio.seeking });
  }
  function onPlay(): void {
    if (objectUrl && !audio.paused && !audio.ended) trackEnd = undefined;
    if (expireSleepTimer()) return;
    recoverAudioProcessing();
    if (objectUrl && !audio.paused) update({ playing: true });
  }
  function onPause(): void {
    if (!objectUrl || !audio.paused) return;
    if (audio.ended && state.playing && trackEnd === undefined) trackEnd = "paused-at-end";
    updatePosition();
    update({ playing: false });
  }
  function finishTrackIfEnded(): void {
    if (
      !objectUrl ||
      pending ||
      !audio.ended ||
      trackEnd === "handled" ||
      sleepStop ||
      expireSleepTimer() ||
      (!state.playing && trackEnd !== "paused-at-end")
    )
      return;
    trackEnd = "handled";
    if (state.sleepTimer?.mode === "track-end") {
      sleepStop = "track-end";
      audio.pause();
      updatePosition();
      update({ playing: false, sleepTimer: null });
      return;
    }
    advance(true);
  }
  function onError(): void {
    const track = currentTrack();
    if (!track || !objectUrl || !audio.error || sleepStop || expireSleepTimer()) return;
    cancelSelection();
    update({
      ...stopped,
      sleepTimer: state.sleepTimer?.mode === "track-end" ? null : state.sleepTimer,
      error: `「${track.name}」を再生できませんでした。`,
    });
    // Error recovery never repeats a broken file.
    const pos = state.order.indexOf(state.currentId ?? -1);
    const id = state.order[pos + 1];
    if (id !== undefined) void playSelection(id, undefined, true);
  }
  const diagnosticEvents = [
    "play",
    "pause",
    "ended",
    "error",
    "waiting",
    "stalled",
    "suspend",
    "canplay",
  ] as const;
  const onDiagnosticEvent = (event: Event) => log(event.type as (typeof diagnosticEvents)[number]);
  const onVisibility = () => {
    log("visibilitychange");
    if (document.hidden) history?.flush();
    else history?.progress();
    onPositionEvent();
    if (!document.hidden) recoverAudioProcessing();
  };
  const onPageResume = () => {
    if (!expireSleepTimer()) recoverAudioProcessing();
  };
  function onPositionEvent(): void {
    if (!expireSleepTimer()) updatePosition();
  }
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("resume", onPageResume);
  window.addEventListener("pageshow", onPageResume);
  const positionEvents = [
    "timeupdate",
    "durationchange",
    "loadedmetadata",
    "seeking",
    "seeked",
  ] as const;
  function listenToAudio(method: "addEventListener" | "removeEventListener"): void {
    for (const event of diagnosticEvents) audio[method](event, onDiagnosticEvent);
    for (const event of positionEvents) audio[method](event, onPositionEvent);
    audio[method]("play", onPlay);
    audio[method]("pause", onPause);
    audio[method]("ended", finishTrackIfEnded);
    audio[method]("error", onError);
  }
  listenToAudio("addEventListener");
  const actions: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
    [
      "play",
      () => {
        log("media-play");
        if (!state.playing && !pending) void toggle();
      },
    ],
    [
      "pause",
      () => {
        log("media-pause");
        pause();
      },
    ],
    [
      "previoustrack",
      () => {
        log("media-previoustrack");
        previous();
      },
    ],
    [
      "nexttrack",
      () => {
        log("media-nexttrack");
        next();
      },
    ],
    [
      "seekto",
      (details) => {
        log("media-seekto");
        if (details.seekTime !== undefined) seek(details.seekTime);
      },
    ],
    [
      "seekbackward",
      (details) => {
        log("media-seekbackward");
        seek(audio.currentTime - (details.seekOffset ?? 10));
      },
    ],
    [
      "seekforward",
      (details) => {
        log("media-seekforward");
        seek(audio.currentTime + (details.seekOffset ?? 10));
      },
    ],
  ];
  if ("mediaSession" in navigator)
    for (const [action, handler] of actions) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        /* unsupported */
      }
    }
  function dispose(): void {
    generation++;
    disposed = true;
    pending = false;
    clearSleepTimeout();
    clearSource();
    history?.dispose();
    starting?.graph.dispose();
    starting = undefined;
    processing?.context.removeEventListener("statechange", onAudioContextStateChange);
    processing?.dispose();
    processing = undefined;
    listenToAudio("removeEventListener");
    document.removeEventListener("visibilitychange", onVisibility);
    document.removeEventListener("resume", onPageResume);
    window.removeEventListener("pageshow", onPageResume);
    listeners.clear();
    if ("mediaSession" in navigator)
      for (const [action] of actions) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {
          /* unsupported */
        }
      }
  }
  return {
    getState: () => state,
    subscribe(listener: PlaybackListener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setTracks,
    updateTracks,
    resolveTrack,
    restorePlayback,
    capturePlayback: (rootId: RootId) => capturePlayback(rootId, state, edited),
    refreshMetadata: syncMedia,
    refreshPosition() {
      history?.flush();
      onPositionEvent();
    },
    playAt,
    playAlbum: playTrackList,
    playPlaylist: playTrackList,
    playTrackList,
    playId,
    toggle,
    previous,
    next,
    setShuffle,
    setRepeat,
    addTrack,
    playNext,
    removeFromQueue,
    moveQueue,
    seek,
    setVolume,
    audioProcessingSupported,
    setEqualizer,
    activateAudioProcessing,
    stopAudioProcessing: () => stopAudioProcessing(),
    createAudioAnalyser: () => processing?.createAnalyser(),
    setSleepTimer,
    cancelSleepTimer,
    refreshSleepTimer: expireSleepTimer,
    dispose,
  };
}
