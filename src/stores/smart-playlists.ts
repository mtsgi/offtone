import { computed, onScopeDispose, ref, shallowRef, toRaw, watch, watchEffect } from "vue";
import { defineStore } from "pinia";
import type { RootId, TrackId } from "../lib/catalog";
import { listPlayStats, type PlayStats } from "../lib/play-history";
import {
  buildEvaluationIndex,
  collectLibraryFolders,
  evaluateSmartPlaylist,
  localDayKey,
  msUntilNextLocalMidnight,
  smartPlaylistDependencies,
  type SmartPlaylistEvaluation,
} from "../lib/smart-playlist-evaluator";
import {
  createSmartPlaylist,
  deleteSmartPlaylist,
  listSmartPlaylists,
  renameSmartPlaylist,
  updateSmartPlaylist,
  type SmartPlaylist,
  type SmartPlaylistDraft,
  type SmartPlaylistId,
} from "../lib/smart-playlists";
import { useFavoritesStore } from "./favorites";
import { useLibraryStore } from "./library";
import { usePlayHistoryStore } from "./play-history";
import { usePlayerStore } from "./player";

interface RootVisit {
  rootId: RootId;
}

export interface SmartPlaylistSummary {
  count: number;
  totalMatched: number;
  truncated: boolean;
  artwork?: string;
  ready: boolean;
  error: boolean;
}

const METADATA_THROTTLE_MS = 250;
const EMPTY_EVALUATION: SmartPlaylistEvaluation = { tracks: [], totalMatched: 0, truncated: false };

export const useSmartPlaylistsStore = defineStore("smart-playlists", () => {
  const library = useLibraryStore();
  const player = usePlayerStore();
  const favorites = useFavoritesStore();
  const history = usePlayHistoryStore();

  const playlists = shallowRef<SmartPlaylist[]>([]);
  const selectedId = ref<SmartPlaylistId>();
  const selected = computed(() => playlists.value.find(({ id }) => id === selectedId.value));
  const operation = shallowRef<Promise<void>>();
  const pending = computed(() => !!operation.value);
  const error = ref("");
  const available = computed(() => !!library.rootId && !library.busy && !library.needsPermission);

  const activeScreen = ref(false);
  const statsRequested = ref(false);
  const playStats = shallowRef<Map<TrackId, PlayStats>>(new Map());
  const statsLoaded = ref(false);
  const statsLoading = ref(false);
  const statsError = ref(false);
  const statsDirty = ref(true);
  const statsVersion = ref(0);
  const favoritesVersion = ref(0);
  const metadataEpoch = ref(0);

  const nowTimestamp = ref(Date.now());
  const dayKey = computed(() => localDayKey(nowTimestamp.value));

  const pendingWrites = new Map<RootId, Promise<unknown>>();
  const resultCache = new Map<SmartPlaylistId, { key: string; result: SmartPlaylistEvaluation }>();
  const activeVisit = shallowRef<RootVisit>();
  let statsRun = 0;
  let nextIndexVersion = 0;
  let metadataTimer: ReturnType<typeof setTimeout> | undefined;
  let midnightTimer: ReturnType<typeof setTimeout> | undefined;

  function bumpMetadata() {
    clearTimeout(metadataTimer);
    metadataTimer = undefined;
    metadataEpoch.value++;
  }

  function scheduleMetadataBump() {
    if (metadataTimer !== undefined) return;
    metadataTimer = setTimeout(() => {
      metadataTimer = undefined;
      metadataEpoch.value++;
    }, METADATA_THROTTLE_MS);
  }

  function refreshClock() {
    const now = Date.now();
    if (localDayKey(now) !== dayKey.value) {
      nowTimestamp.value = now;
    }
  }

  function scheduleMidnight() {
    clearTimeout(midnightTimer);
    midnightTimer = setTimeout(() => {
      nowTimestamp.value = Date.now();
      scheduleMidnight();
    }, msUntilNextLocalMidnight(Date.now()));
  }

  const onVisibilityChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      refreshClock();
      scheduleMidnight();
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  scheduleMidnight();

  watch(
    () => favorites.ids,
    () => {
      favoritesVersion.value++;
    },
    { flush: "sync" },
  );

  watch(
    () => [player.tracks, library.rootId, library.needsPermission] as const,
    () => {
      bumpMetadata();
    },
    { flush: "sync" },
  );

  watch(
    () => [library.analysis.active, library.analysis.done] as const,
    ([isActive], [wasActive]) => {
      if (isActive) {
        scheduleMetadataBump();
      } else if (wasActive) {
        bumpMetadata();
      }
    },
  );

  const evaluationIndex = computed(() => {
    void metadataEpoch.value;
    const rootId = library.needsPermission ? undefined : library.rootId;
    const entries = buildEvaluationIndex(rootId, player.tracks, (track) => toRaw(track));
    return { version: ++nextIndexVersion, entries };
  });

  const folders = computed(() => collectLibraryFolders(evaluationIndex.value.entries));

  const anyPlaylistUsesPlayStats = computed(() =>
    playlists.value.some((playlist) => smartPlaylistDependencies(playlist).usesPlayStats),
  );

  const historyRevision = computed(() =>
    library.rootId ? history.revisions.get(library.rootId) : undefined,
  );
  const historyCleared = computed(() =>
    library.rootId ? history.clears.get(library.rootId) : undefined,
  );

  watch(
    historyCleared,
    () => {
      if (!activeVisit.value) return;
      statsRun++;
      playStats.value = new Map();
      statsVersion.value++;
      statsLoaded.value = true;
      statsLoading.value = false;
      statsError.value = false;
      statsDirty.value = false;
    },
    { flush: "sync" },
  );

  watch(
    historyRevision,
    (rev, prev) => {
      if (!activeVisit.value || rev === prev) return;
      statsDirty.value = true;
      statsError.value = false;
    },
    { flush: "sync" },
  );

  async function fetchPlayStats(scope: RootVisit) {
    const run = ++statsRun;
    statsLoading.value = true;
    statsError.value = false;
    try {
      const rows = await listPlayStats(scope.rootId);
      if (scope !== activeVisit.value || run !== statsRun) return;
      const next = new Map<TrackId, PlayStats>();
      for (const row of rows) next.set(row.trackId, row);
      playStats.value = next;
      statsVersion.value++;
      statsLoaded.value = true;
      statsDirty.value = false;
    } catch {
      if (scope === activeVisit.value && run === statsRun) {
        statsError.value = true;
      }
    } finally {
      if (scope === activeVisit.value && run === statsRun) {
        statsLoading.value = false;
      }
    }
  }

  watchEffect(() => {
    const scope = activeVisit.value;
    if (!scope || library.busy || library.needsPermission) return;
    if (!statsDirty.value || statsLoading.value || statsError.value) return;
    const needed =
      (activeScreen.value && anyPlaylistUsesPlayStats.value) ||
      (selected.value !== undefined && smartPlaylistDependencies(selected.value).usesPlayStats) ||
      statsRequested.value;
    if (!needed) return;
    void fetchPlayStats(scope);
  });

  function setActive(value: boolean) {
    activeScreen.value = value;
    if (value) refreshClock();
  }

  function ensurePlayStats() {
    statsRequested.value = true;
    refreshClock();
  }

  function retryStats() {
    if (!activeVisit.value || !statsError.value) return;
    statsDirty.value = true;
    statsError.value = false;
  }

  function evaluateCached(playlist: SmartPlaylist): SmartPlaylistEvaluation {
    const { version, entries } = evaluationIndex.value;
    const deps = smartPlaylistDependencies(playlist);
    const key = [
      playlist.updatedAt,
      version,
      deps.usesFavorites ? favoritesVersion.value : 0,
      deps.usesPlayStats ? statsVersion.value : 0,
      deps.usesRelativeDate ? dayKey.value : "",
    ].join("|");
    const cached = resultCache.get(playlist.id);
    if (cached && cached.key === key) return cached.result;
    const result = evaluateSmartPlaylist(playlist, entries, {
      favoriteIds: favorites.ids,
      playStats: playStats.value,
      now: nowTimestamp.value,
    });
    resultCache.set(playlist.id, { key, result });
    return result;
  }

  function dependencyState(definition: Pick<SmartPlaylistDraft, "rules" | "sort">) {
    const deps = smartPlaylistDependencies(definition);
    const favError = deps.usesFavorites && favorites.loadError;
    const playError = deps.usesPlayStats && statsError.value;
    const favReady = !deps.usesFavorites || favorites.loaded;
    const playReady = !deps.usesPlayStats || statsLoaded.value;
    return {
      deps,
      ready: favReady && playReady && !favError && !playError,
      error: favError || playError,
      favoritesError: favError,
      statsError: playError,
    };
  }

  const summaries = computed(() => {
    const map = new Map<SmartPlaylistId, SmartPlaylistSummary>();
    for (const playlist of playlists.value) {
      const state = dependencyState(playlist);
      if (!state.ready) {
        map.set(playlist.id, {
          count: 0,
          totalMatched: 0,
          truncated: false,
          artwork: undefined,
          ready: false,
          error: state.error,
        });
        continue;
      }
      const evaluation = evaluateCached(playlist);
      const firstArtwork = evaluation.tracks.find((track) => track.artworkUrl)?.artworkUrl;
      map.set(playlist.id, {
        count: evaluation.tracks.length,
        totalMatched: evaluation.totalMatched,
        truncated: evaluation.truncated,
        artwork: firstArtwork,
        ready: true,
        error: false,
      });
    }
    return map;
  });

  const selectedState = computed(() =>
    selected.value ? dependencyState(selected.value) : undefined,
  );

  const selectedEvaluation = computed<SmartPlaylistEvaluation>(() => {
    const current = selected.value;
    if (!current || !selectedState.value?.ready) return EMPTY_EVALUATION;
    return evaluateCached(current);
  });

  function preview(draft: SmartPlaylistDraft): {
    evaluation: SmartPlaylistEvaluation;
    ready: boolean;
    error: boolean;
  } {
    const state = dependencyState(draft);
    if (state.deps.usesPlayStats) statsRequested.value = true;
    if (!state.ready) {
      return { evaluation: EMPTY_EVALUATION, ready: false, error: state.error };
    }
    return {
      evaluation: evaluateSmartPlaylist(draft, evaluationIndex.value.entries, {
        favoriteIds: favorites.ids,
        playStats: playStats.value,
        now: nowTimestamp.value,
      }),
      ready: true,
      error: false,
    };
  }

  async function run<T>(
    message: string,
    request: (rootId: RootId) => Promise<T>,
    apply: (result: NonNullable<T>, visit: RootVisit) => void | Promise<void>,
  ): Promise<T | undefined> {
    const scope = activeVisit.value;
    if (!scope || pending.value) return;
    let finish!: () => void;
    operation.value = new Promise<void>((resolve) => {
      finish = resolve;
    });
    error.value = "";
    try {
      const result = await request(scope.rootId);
      if (scope !== activeVisit.value) return;
      if (result == null || result === false) {
        error.value = message;
        return;
      }
      await apply(result, scope);
      if (scope === activeVisit.value) return result;
    } catch {
      if (scope === activeVisit.value) error.value = message;
    } finally {
      if (scope === activeVisit.value) operation.value = undefined;
      finish();
    }
  }

  function save<T>(
    message: string,
    request: (rootId: RootId) => Promise<T>,
    apply: (result: NonNullable<T>, visit: RootVisit) => void | Promise<void>,
  ) {
    return run(
      message,
      async (rootId) => {
        const write = request(rootId);
        pendingWrites.set(rootId, write);
        try {
          return await write;
        } finally {
          pendingWrites.delete(rootId);
        }
      },
      apply,
    );
  }

  function close() {
    selectedId.value = undefined;
    error.value = "";
  }

  function sortSmartPlaylists(list: SmartPlaylist[]): SmartPlaylist[] {
    return [...list].sort((a, b) => {
      const byUpdatedAt = b.updatedAt - a.updatedAt;
      if (byUpdatedAt || a.id === b.id) return byUpdatedAt;
      return a.id < b.id ? 1 : -1;
    });
  }

  function upsert(playlist: SmartPlaylist) {
    resultCache.delete(playlist.id);
    const remaining = playlists.value.filter(({ id }) => id !== playlist.id);
    playlists.value = sortSmartPlaylists([...remaining, playlist]);
  }

  function reload() {
    const scope = activeVisit.value;
    return run(
      "スマートプレイリスト一覧を読み込めませんでした。",
      async (rootId) => {
        const write = pendingWrites.get(rootId);
        if (write) await write.catch(() => {});
        if (scope === activeVisit.value) return listSmartPlaylists(rootId);
      },
      (saved) => {
        const validIds = new Set(saved.map((item) => item.id));
        for (const cachedId of resultCache.keys()) {
          if (!validIds.has(cachedId)) resultCache.delete(cachedId);
        }
        if (selectedId.value && !validIds.has(selectedId.value)) close();
        playlists.value = saved;
      },
    );
  }

  watch(
    () => library.rootId,
    (rootId) => {
      activeVisit.value = rootId ? { rootId } : undefined;
      statsRun++;
      close();
      playlists.value = [];
      resultCache.clear();
      playStats.value = new Map();
      statsVersion.value++;
      statsLoaded.value = false;
      statsLoading.value = false;
      statsError.value = false;
      statsDirty.value = true;
      statsRequested.value = false;
      operation.value = undefined;
      if (activeVisit.value) void reload();
    },
    { immediate: true, flush: "sync" },
  );

  onScopeDispose(() => {
    activeVisit.value = undefined;
    statsRun++;
    clearTimeout(metadataTimer);
    clearTimeout(midnightTimer);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  });

  function open(id: SmartPlaylistId): boolean {
    if (!playlists.value.some((item) => item.id === id)) return false;
    error.value = "";
    selectedId.value = id;
    refreshClock();
    return true;
  }

  function create(draft: SmartPlaylistDraft) {
    if (!available.value) return;
    return save(
      "スマートプレイリストを作成できませんでした。",
      (rootId) => createSmartPlaylist(rootId, draft),
      upsert,
    );
  }

  function update(id: SmartPlaylistId, draft: SmartPlaylistDraft) {
    if (!available.value) return;
    return save(
      "スマートプレイリストを保存できませんでした。",
      (rootId) => updateSmartPlaylist(rootId, id, draft),
      upsert,
    );
  }

  function rename(name: string) {
    const id = selectedId.value;
    if (!available.value || !id) return;
    return save(
      "名前を保存できませんでした。",
      (rootId) => renameSmartPlaylist(rootId, id, name),
      upsert,
    );
  }

  function remove() {
    const id = selectedId.value;
    if (!available.value || !id) return;
    return save(
      "スマートプレイリストを削除できませんでした。",
      (rootId) => deleteSmartPlaylist(rootId, id),
      () => {
        resultCache.delete(id);
        playlists.value = playlists.value.filter((item) => item.id !== id);
        close();
      },
    );
  }

  function retryData() {
    if (favorites.loadError) favorites.retryLoad();
    if (statsError.value) retryStats();
  }

  function play(startIndex = 0) {
    if (!available.value || pending.value || !selected.value) return;
    if (!selectedState.value?.ready) return;
    const snapshot = [...selectedEvaluation.value.tracks];
    if (!snapshot.length || !snapshot[startIndex]) return { playable: 0 };
    void player.playTrackList(snapshot, startIndex);
    return { playable: snapshot.length };
  }

  return {
    playlists,
    summaries,
    selected,
    selectedState,
    selectedEvaluation,
    playStats,
    statsLoaded,
    statsLoading,
    statsError,
    folders,
    dayKey,
    pending,
    error,
    available,
    setActive,
    ensurePlayStats,
    refreshClock,
    refreshEvaluation: bumpMetadata,
    preview,
    reload,
    open,
    close,
    create,
    update,
    rename,
    remove,
    retryStats,
    retryData,
    play,
  };
});
