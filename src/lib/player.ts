import type { Track } from "./library";
import { diagnostics } from "./diagnostics";
import { trackId, type RootId } from "./catalog";
import { capturePlayback, type SavedPlayback } from "./playback-session";
import { observePlaybackHistory, type BeginHistoryAttempt } from "./playback-history-observer";
import type { PlaylistEntryId } from "./playlists";

type PlayablePlaylistEntry = { id: PlaylistEntryId; track: Track };

export interface QueueEntry {
  readonly id: number;
  readonly track: Track;
  readonly playlistEntryId?: PlaylistEntryId;
}
export type RepeatMode = "off" | "all" | "one";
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
}
type PlaybackListener = (state: PlaybackState) => void;

const stopped = {
  playing: false,
  currentTime: 0,
  duration: null,
  seeking: false,
} as const;

export function createPlayer(
  audio: HTMLAudioElement = new Audio(),
  beginHistoryAttempt?: BeginHistoryAttempt,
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
    state = { ...state, ...changes };
    syncMedia();
    for (const listener of listeners) listener(state);
  }
  function clearSource(): void {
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
  async function playSelection(id: number, replacement?: QueueEntry[]): Promise<void> {
    if (disposed || !(replacement ?? state.queue).some((entry) => entry.id === id)) return;
    log("play-request");
    const run = ++generation;
    pending = true;
    clearSource();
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
        if (run !== generation) return;
        objectUrl = URL.createObjectURL(file);
        audio.src = objectUrl;
        await audio.play();
        if (run !== generation) return;
        pending = false;
        updatePosition();
        return;
      } catch (cause) {
        if (run !== generation) return;
        log(reading ? "read-failure" : "play-failure", cause);
        if (objectUrl && cause instanceof DOMException && cause.name === "NotAllowedError") {
          pending = false;
          update({
            playing: false,
            error: "再生を開始できませんでした。再生ボタンを押してください。",
          });
          return;
        }
        resumePosition = undefined;
        clearSource();
        update({ ...stopped, error: `「${entry.track.name}」を再生できませんでした。` });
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
  async function toggle(): Promise<void> {
    if (disposed) return;
    if (state.playing || pending) pause();
    else if (state.currentId === null || !objectUrl) {
      const id = state.currentId ?? state.order[0];
      if (id !== undefined && id !== null) await playId(id);
    } else {
      log("play-request");
      const run = ++generation;
      pending = true;
      try {
        await audio.play();
        if (run === generation) {
          pending = false;
          updatePosition();
        }
      } catch (cause) {
        if (run !== generation) return;
        log("play-failure", cause);
        pending = false;
        update({ playing: false, error: "再生を開始できませんでした。もう一度お試しください。" });
      }
    }
  }
  function previous(): void {
    const pos = state.order.indexOf(state.currentId ?? -1);
    if (pos > 0) void playId(state.order[pos - 1]!);
  }
  function advance(automatic = false): void {
    if (state.currentId === null) return;
    if (automatic && state.repeat === "one") {
      void playId(state.currentId);
      return;
    }
    const pos = state.order.indexOf(state.currentId);
    const id = state.order[pos + 1] ?? (state.repeat === "all" ? state.order[0] : undefined);
    if (id !== undefined) void playId(id);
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
      history?.progress();
      audio.currentTime = Math.max(0, Math.min(state.duration, seconds));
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
        history?.progress();
        audio.currentTime = Math.min(duration, resumePosition);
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
    if (objectUrl && !audio.paused) update({ playing: true });
  }
  function onPause(): void {
    if (!objectUrl || !audio.paused) return;
    updatePosition();
    update({ playing: false });
  }
  function onEnded(): void {
    if (objectUrl && !pending && audio.ended) advance(true);
  }
  function onError(): void {
    const track = currentTrack();
    if (!track || !objectUrl || !audio.error) return;
    cancelSelection();
    update({
      ...stopped,
      error: `「${track.name}」を再生できませんでした。`,
    });
    // Error recovery never repeats a broken file.
    const pos = state.order.indexOf(state.currentId ?? -1);
    const id = state.order[pos + 1];
    if (id !== undefined) void playId(id);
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
    history?.progress();
    updatePosition();
  };
  for (const event of diagnosticEvents) audio.addEventListener(event, onDiagnosticEvent);
  document.addEventListener("visibilitychange", onVisibility);
  audio.addEventListener("play", onPlay);
  audio.addEventListener("pause", onPause);
  audio.addEventListener("ended", onEnded);
  audio.addEventListener("error", onError);
  const positionEvents = [
    "timeupdate",
    "durationchange",
    "loadedmetadata",
    "seeking",
    "seeked",
  ] as const;
  for (const event of positionEvents) audio.addEventListener(event, updatePosition);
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
    clearSource();
    history?.dispose();
    for (const event of diagnosticEvents) audio.removeEventListener(event, onDiagnosticEvent);
    for (const event of positionEvents) audio.removeEventListener(event, updatePosition);
    document.removeEventListener("visibilitychange", onVisibility);
    audio.removeEventListener("play", onPlay);
    audio.removeEventListener("pause", onPause);
    audio.removeEventListener("ended", onEnded);
    audio.removeEventListener("error", onError);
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
      history?.progress();
      updatePosition();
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
    dispose,
  };
}
