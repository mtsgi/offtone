import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { trackId, type RootId } from "../lib/catalog";
import type { Track } from "../lib/library";
import {
  addPlaylistEntry,
  createPlaylist,
  deletePlaylist,
  listPlaylistEntries,
  listPlaylists,
  playlistTrackIds,
  restorePlaylistEntry,
  removePlaylistEntry,
  renamePlaylist,
  reorderPlaylistEntries,
  type Playlist,
  type PlaylistEntry,
  type PlaylistEntryId,
  type PlaylistId,
} from "../lib/playlists";
import { useLibraryStore } from "./library";
import { usePlayerStore } from "./player";

interface RootVisit {
  rootId: RootId;
}

export const usePlaylistsStore = defineStore("playlists", () => {
  const library = useLibraryStore();
  const player = usePlayerStore();
  const playlists = shallowRef<Playlist[]>([]);
  const entries = shallowRef<PlaylistEntry[]>([]);
  const selectedId = ref<PlaylistId>();
  const selected = computed(() => playlists.value.find(({ id }) => id === selectedId.value));
  const operation = shallowRef<Promise<void>>();
  const pending = computed(() => !!operation.value);
  const error = ref("");
  const available = computed(() => !!library.rootId && !library.busy && !library.needsPermission);
  const tracksById = computed(() => new Map(player.tracks.map((track) => [track.id, track])));
  const items = computed(() =>
    entries.value.map((entry) => ({ ...entry, track: tracksById.value.get(entry.trackId) })),
  );
  const members = shallowRef(new Map<PlaylistId, string[]>());
  const summaries = computed(
    () =>
      new Map(
        [...members.value].map(([id, ids]) => {
          const first = ids.find((trackId) => tracksById.value.has(trackId));
          return [
            id,
            {
              count: ids.length,
              artwork: first ? tracksById.value.get(first)?.artworkUrl : undefined,
            },
          ];
        }),
      ),
  );
  const pendingWrites = new Map<RootId, Promise<unknown>>();
  let active: RootVisit | undefined;

  async function run<T>(
    message: string,
    request: (rootId: RootId) => Promise<T>,
    apply: (result: NonNullable<T>, visit: RootVisit) => void | Promise<void>,
  ): Promise<T | undefined> {
    const scope = active;
    if (!scope || pending.value) return;
    let finish!: () => void;
    operation.value = new Promise<void>((resolve) => {
      finish = resolve;
    });
    error.value = "";
    try {
      const result = await request(scope.rootId);
      if (scope !== active) return;
      if (result == null || result === false) {
        error.value = message;
        return;
      }
      await apply(result, scope);
      if (scope === active) return result;
    } catch {
      if (scope === active) error.value = message;
    } finally {
      if (scope === active) operation.value = undefined;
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

  let selection = 0;
  function close() {
    selection++;
    selectedId.value = undefined;
    entries.value = [];
    error.value = "";
  }

  async function setPlaylists(saved: Playlist[], scope: RootVisit, edited?: PlaylistId) {
    const previous = new Map(playlists.value.map((item) => [item.id, item.updatedAt]));
    const changed = edited
      ? saved.filter((item) => item.id === edited || previous.get(item.id) !== item.updatedAt)
      : saved;
    const groups = await playlistTrackIds(changed);
    if (scope !== active) return;
    members.value = new Map(
      saved.map(({ id }) => [id, groups.get(id) ?? members.value.get(id) ?? []]),
    );
    if (selectedId.value && !saved.some(({ id }) => id === selectedId.value)) close();
    playlists.value = saved;
  }

  function upsertPlaylist(playlist: Playlist) {
    const remaining = playlists.value.filter(({ id }) => id !== playlist.id);
    // The database cursor reads ties in descending primary-key order.
    playlists.value = [...remaining, playlist].sort((a, b) => {
      const byUpdatedAt = b.updatedAt - a.updatedAt;
      if (byUpdatedAt || a.id === b.id) return byUpdatedAt;
      return a.id < b.id ? 1 : -1;
    });
  }

  function reload() {
    const scope = active;
    return run(
      "プレイリスト一覧を読み込めませんでした。",
      async (rootId) => {
        // A previous visit's write may still commit after this root is selected again.
        const write = pendingWrites.get(rootId);
        if (write) await write.catch(() => {});
        if (scope === active) return listPlaylists(rootId);
      },
      setPlaylists,
    );
  }

  async function refreshListAfterEntryEdit(scope: RootVisit, id: PlaylistId) {
    // Entry mutations also update the parent's timestamp in IndexedDB.
    try {
      const saved = await listPlaylists(scope.rootId);
      if (scope === active) await setPlaylists(saved, scope, id);
    } catch {
      if (scope === active)
        error.value = "変更は保存されましたが、プレイリスト一覧を更新できませんでした。";
    }
  }

  watch(
    () => library.rootId,
    (rootId) => {
      // A return to the same root starts a new visit. Late results from a prior
      // visit must not replace the active list, detail or error.
      active = rootId ? { rootId } : undefined;
      close();
      playlists.value = [];
      members.value = new Map();
      operation.value = undefined;
      if (active) void reload();
    },
    { immediate: true, flush: "sync" },
  );
  onScopeDispose(() => (active = undefined));

  function open(id: PlaylistId) {
    const request = ++selection;
    return run(
      "プレイリストの曲を読み込めませんでした。一覧を更新してもう一度お試しください。",
      (rootId) => listPlaylistEntries(rootId, id),
      (result) => {
        if (request !== selection) return;
        entries.value = result;
        selectedId.value = id;
      },
    );
  }

  function create(name: string) {
    if (!available.value) return;
    return save(
      "プレイリストを作成できませんでした。",
      (rootId) => createPlaylist(rootId, name),
      upsertPlaylist,
    );
  }

  function rename(name: string) {
    const id = selectedId.value;
    if (!available.value || !id) return;
    return save(
      "名前を保存できませんでした。",
      (rootId) => renamePlaylist(rootId, id, name),
      upsertPlaylist,
    );
  }

  function remove() {
    const id = selectedId.value;
    if (!available.value || !id) return;
    return save(
      "プレイリストを削除できませんでした。",
      (rootId) => deletePlaylist(rootId, id),
      () => {
        playlists.value = playlists.value.filter((playlist) => playlist.id !== id);
        const remaining = new Map(members.value);
        remaining.delete(id);
        members.value = remaining;
        close();
      },
    );
  }

  function trackForRoot(track: Track) {
    const rootId = library.rootId;
    const current = player.resolveTrack(track);
    if (rootId && current?.id && current.id === trackId(rootId, current.path)) return current.id;
  }

  function addTrack(id: PlaylistId, track: Track) {
    if (!available.value) return;
    const trackId = trackForRoot(track);
    if (!trackId) return;
    return save(
      "曲を追加できませんでした。",
      (rootId) => addPlaylistEntry(rootId, id, trackId),
      (entry, scope) => {
        if (selectedId.value === id) entries.value = [...entries.value, entry];
        return refreshListAfterEntryEdit(scope, id);
      },
    );
  }

  function removeEntry(entryId: PlaylistEntryId) {
    const id = selectedId.value;
    if (!available.value || !id) return;
    return save(
      "曲をプレイリストから削除できませんでした。",
      (rootId) => removePlaylistEntry(rootId, id, entryId),
      (_, scope) => {
        if (selectedId.value === id)
          entries.value = entries.value.filter((entry) => entry.id !== entryId);
        return refreshListAfterEntryEdit(scope, id);
      },
    );
  }

  function moveEntry(entryId: PlaylistEntryId, offset: number) {
    const id = selectedId.value;
    if (!available.value || !id) return;
    const order = [...entries.value];
    const from = order.findIndex((entry) => entry.id === entryId);
    const to = from + offset;
    if (from < 0 || !Number.isInteger(offset) || !offset || to < 0 || to >= order.length) return;
    order.splice(to, 0, order.splice(from, 1)[0]!);
    return save(
      "曲順を保存できませんでした。プレイリストを開き直してもう一度お試しください。",
      (rootId) =>
        reorderPlaylistEntries(
          rootId,
          id,
          order.map((entry) => entry.id),
        ),
      (_, scope) => {
        if (selectedId.value === id)
          entries.value = order.map((entry, position) => ({ ...entry, position }));
        return refreshListAfterEntryEdit(scope, id);
      },
    );
  }

  function undoRemoval(entry: PlaylistEntry, before?: string, after?: string) {
    const scope = active;
    return async () => {
      // A toast stays actionable while another edit saves and refreshes its summary.
      while (scope === active && operation.value) await operation.value;
      if (!available.value || scope !== active) return;
      return save(
        "曲を元に戻せませんでした。",
        (rootId) => restorePlaylistEntry(rootId, entry, before, after),
        (rows, visit) => {
          if (selectedId.value === entry.playlistId) entries.value = rows;
          return refreshListAfterEntryEdit(visit, entry.playlistId);
        },
      );
    };
  }

  function play(entryId?: PlaylistEntryId) {
    if (!available.value || pending.value || !selected.value) return;
    const playable = items.value.flatMap(({ id, track }) => (track ? [{ id, track }] : []));
    const index = entryId === undefined ? 0 : playable.findIndex((item) => item.id === entryId);
    if (playable[index]) void player.playTrackList(playable, index);
    return { playable: playable.length, missing: items.value.length - playable.length };
  }

  return {
    playlists,
    summaries,
    undoRemoval,
    selected,
    items,
    pending,
    error,
    available,
    reload,
    open,
    close,
    create,
    rename,
    remove,
    canAddTrack: (track: Track) => !!trackForRoot(track),
    addTrack,
    removeEntry,
    moveEntry,
    play,
  };
});
