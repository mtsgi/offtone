import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createApp, nextTick, vaporInteropPlugin } from "vue";
import { createPinia, disposePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import ui from "@nuxt/ui/vue-plugin";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import App from "../App.vue";
import { navigate, openPanel } from "./navigation";
import { trackId, type TrackMetadata } from "../lib/catalog";
import { addFavorite } from "../lib/favorites";
import { scanDirectory, type MusicDirectory, type Track } from "../lib/library";
import * as historyDatabase from "../lib/play-history";
import { localDaysAgoStart } from "../lib/smart-playlist-evaluator";
import * as smartDatabase from "../lib/smart-playlists";
import { saveDirectory } from "../lib/storage";
import { useFavoritesStore } from "../stores/favorites";
import { useLibraryStore } from "../stores/library";
import { usePlayHistoryStore } from "../stores/play-history";
import { usePlayerStore } from "../stores/player";
import { usePlaylistsStore } from "../stores/playlists";
import { useSmartPlaylistsStore } from "../stores/smart-playlists";

vi.mock("../lib/library", async (original) => ({
  ...(await original<typeof import("../lib/library")>()),
  scanDirectory: vi.fn(),
}));
vi.mock("../lib/storage", async (original) => ({
  ...(await original<typeof import("../lib/storage")>()),
  saveDirectory: vi.fn(),
}));

const firstRoot = "smart-root-1";
const secondRoot = "smart-root-2";
let pinia: ReturnType<typeof createPinia>;
let library: ReturnType<typeof useLibraryStore>;
let player: ReturnType<typeof usePlayerStore>;
let favorites: ReturnType<typeof useFavoritesStore>;
let history: ReturnType<typeof usePlayHistoryStore>;
let playlists: ReturnType<typeof usePlaylistsStore>;
let smartPlaylists: ReturnType<typeof useSmartPlaylistsStore>;
let picker: ReturnType<typeof vi.fn>;
let app: ReturnType<typeof createApp> | undefined;
let root: HTMLElement;

function song(path: string, metadata?: TrackMetadata): Track {
  const name = path.split("/").pop() ?? path;
  return {
    path,
    name,
    metadata,
    handle: {
      getFile: vi.fn().mockResolvedValue(new File(["audio"], name)),
    } as unknown as FileSystemFileHandle,
  };
}

async function selectRoot(id: string, tracks: Track[]) {
  picker.mockResolvedValue({
    name: id,
    isSameEntry: async (other: { name?: string }) => other?.name === id,
  } as unknown as MusicDirectory);
  vi.mocked(scanDirectory).mockResolvedValue(tracks);
  vi.mocked(saveDirectory).mockResolvedValue(id);
  await library.selectFolder();
  expect(library.rootId).toBe(id);
  await vi.waitFor(() => {
    expect(playlists.pending).toBe(false);
    expect(smartPlaylists.pending).toBe(false);
    expect(favorites.loaded).toBe(true);
  });
}

async function recordTrackPlay(rootId: string, path: string, playedAt: number) {
  const attempt = await historyDatabase.beginPlayAttempt(rootId);
  await historyDatabase.recordPlay(rootId, {
    id: crypto.randomUUID(),
    trackId: trackId(rootId, path),
    playedAt,
    attempt,
  });
  history.revisions.set(rootId, (history.revisions.get(rootId) ?? 0) + 1);
}

function mountApp() {
  app = createApp(App)
    .use(vaporInteropPlugin)
    .use(pinia)
    .use(createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: {} }] }))
    .use(ui);
  app.mount(root);
}

function button(text: string, scope: ParentNode = root) {
  const visible =
    scope === root ? (root.querySelector('[role="dialog"][data-state="open"]') ?? root) : scope;
  const target = [...visible.querySelectorAll("button")].find(
    (item) =>
      !item.closest("[hidden]") &&
      (item.textContent?.trim() === text || item.getAttribute("aria-label") === text),
  );
  if (!target) throw new Error(`Missing button: ${text}`);
  return target;
}

async function manageSmart(label: string) {
  button("スマートプレイリストの操作").click();
  const item = await vi.waitFor(() => {
    const found = [...root.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (el) => el.textContent?.trim() === label,
    );
    expect(found).toBeTruthy();
    return found!;
  });
  item.click();
  await nextTick();
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  picker = vi.fn();
  vi.stubGlobal("showDirectoryPicker", picker);
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn().mockReturnValue("blob:track"),
      revokeObjectURL: vi.fn(),
    }),
  );
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, "paused", { configurable: true, value: true });
    this.dispatchEvent(new Event("pause"));
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, "paused", { configurable: true, value: false });
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  root = document.createElement("div");
  document.body.append(root);
  pinia = createPinia();
  library = useLibraryStore(pinia);
  player = usePlayerStore(pinia);
  favorites = useFavoritesStore(pinia);
  history = usePlayHistoryStore(pinia);
  playlists = usePlaylistsStore(pinia);
  smartPlaylists = useSmartPlaylistsStore(pinia);
});

afterEach(async () => {
  app?.unmount();
  app = undefined;
  await player.flushPlayback();
  disposePinia(pinia);
  root.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("smart playlists persistence & root isolation", () => {
  it("supports CRUD, enforces root isolation, and propagates save failures without losing data", async () => {
    const created = await smartDatabase.createSmartPlaylist(firstRoot, {
      name: "  Unplayed Favs  ",
      match: "all",
      rules: [{ id: "r1", field: "favorite", operator: "is", value: true }],
      sort: { key: "title", direction: "asc" },
      limit: 20,
    });
    expect(created.name).toBe("Unplayed Favs");
    expect(await smartDatabase.listSmartPlaylists(firstRoot)).toEqual([created]);
    expect(await smartDatabase.listSmartPlaylists(secondRoot)).toEqual([]);
    expect(await smartDatabase.getSmartPlaylist(secondRoot, created.id)).toBeUndefined();
    expect(await smartDatabase.deleteSmartPlaylist(secondRoot, created.id)).toBe(false);

    const updated = await smartDatabase.updateSmartPlaylist(firstRoot, created.id, {
      name: "Updated Smart",
      match: "any",
      rules: [{ id: "r2", field: "unplayed", operator: "is", value: true }],
      sort: { key: "playCount", direction: "desc" },
      limit: null,
    });
    expect(updated?.name).toBe("Updated Smart");
    expect(updated?.match).toBe("any");

    const renamed = await smartDatabase.renameSmartPlaylist(firstRoot, created.id, "Renamed");
    expect(renamed?.name).toBe("Renamed");

    // Simulate quota error during write
    const addSpy = vi.spyOn(IDBObjectStore.prototype, "add").mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await expect(
      smartDatabase.createSmartPlaylist(firstRoot, {
        name: "Fails",
        match: "all",
        rules: [],
        sort: { key: "library", direction: "asc" },
        limit: null,
      }),
    ).rejects.toMatchObject({ kind: "quota" });
    addSpy.mockRestore();

    // Existing record remains intact
    expect((await smartDatabase.listSmartPlaylists(firstRoot)).map((p) => p.name)).toEqual([
      "Renamed",
    ]);

    expect(await smartDatabase.deleteSmartPlaylist(firstRoot, created.id)).toBe(true);
    expect(await smartDatabase.listSmartPlaylists(firstRoot)).toEqual([]);
  });
});

describe("smart playlists UI, live updates, playback snapshot, and caching", () => {
  it("creates via preset & live preview, edits, renames, restores focus on back, and excludes from TrackMenu add", async () => {
    const a = song("Pop/alpha.mp3", { title: "Alpha", artist: "Singer A" });
    const b = song("Rock/beta.mp3", { title: "Beta", artist: "Singer B" });
    await addFavorite(firstRoot, trackId(firstRoot, a.path));
    await selectRoot(firstRoot, [a, b]);
    mountApp();
    await nextTick();

    await navigate(root, "プレイリスト");
    await nextTick();
    expect(root.textContent).toContain("プレイリストがありません。");

    // Open Smart Create panel
    await vi.waitFor(() => expect(button("スマート作成").disabled).toBe(false));
    button("スマート作成").click();
    await nextTick();
    const dialog = await vi.waitFor(() => openPanel(root));

    // Submitting blank name shows validation error and keeps panel open
    button("作成", dialog).click();
    await nextTick();
    expect(dialog.querySelector('[aria-invalid="true"]')).toBe(document.activeElement);
    expect(smartPlaylists.playlists).toEqual([]);

    // Apply preset "未再生の曲" and verify live preview shows both tracks
    button("未再生の曲", dialog).click();
    await vi.waitFor(() => {
      expect(dialog.textContent).toContain("2 曲");
      expect(dialog.textContent).toContain("Alpha");
      expect(dialog.textContent).toContain("Beta");
    });

    button("作成", dialog).click();
    await vi.waitFor(() => expect(smartPlaylists.playlists).toHaveLength(1));
    await vi.waitFor(() => expect(dialog.isConnected).toBe(false));

    // Visually & structurally separated in list
    const smartItem = root.querySelector<HTMLButtonElement>("[data-smart-playlist]")!;
    expect(smartItem.getAttribute("aria-label")).toBe("未再生の曲");
    expect(root.textContent).toContain("スマートプレイリスト");
    expect(root.textContent).toContain("手動プレイリスト");

    // Open smart playlist detail
    smartItem.click();
    await vi.waitFor(() =>
      expect(root.querySelector("#playlists h2")?.textContent).toBe("未再生の曲"),
    );
    expect(root.textContent).toContain("スマート");
    expect(root.textContent).toContain("履歴記録を開始した以降");

    // Smart playlist menu has edit/rename/delete, NOT manual reorder
    button("スマートプレイリストの操作").click();
    await vi.waitFor(() => {
      const labels = [...root.querySelectorAll('[role="menuitem"]')].map((el) =>
        el.textContent?.trim(),
      );
      expect(labels).toEqual(["条件を編集", "名前を変更", "削除"]);
    });
    // Close menu via Esc or click rename directly
    const renameItem = [...root.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (el) => el.textContent?.trim() === "名前を変更",
    )!;
    renameItem.click();
    await nextTick();
    const renameDialog = await vi.waitFor(() => openPanel(root));
    const nameInput = renameDialog.querySelector<HTMLInputElement>("input")!;
    nameInput.value = "未再生リスト";
    nameInput.dispatchEvent(new Event("input"));
    button("保存", renameDialog).click();
    await vi.waitFor(() =>
      expect(root.querySelector("#playlists h2")?.textContent).toBe("未再生リスト"),
    );

    // Back returns to list and restores focus to the smart playlist button
    await manageSmart("条件を編集");
    const editDialog = await vi.waitFor(() => openPanel(root));
    const limitInput = editDialog.querySelector<HTMLInputElement>('input[placeholder="無制限"]')!;
    limitInput.value = "1";
    limitInput.dispatchEvent(new Event("input"));
    button("保存", editDialog).click();
    await vi.waitFor(() => expect(editDialog.isConnected).toBe(false));
    await vi.waitFor(() => {
      expect(root.textContent).toContain("全 2 曲中 1 曲を表示");
      expect(root.querySelectorAll('[aria-label="スマートプレイリストの曲"] li')).toHaveLength(1);
    });

    button("一覧に戻る").click();
    await vi.waitFor(() => {
      const opener = root.querySelector<HTMLElement>("[data-smart-playlist]");
      expect(opener).toBeTruthy();
      expect(document.activeElement).toBe(opener);
    });

    // TrackMenu -> "プレイリストに追加" must NOT include smart playlists
    await navigate(root, "ライブラリ");
    await nextTick();
    root.querySelector<HTMLButtonElement>('[aria-label="「Alpha」の操作"]')!.click();
    await nextTick();
    const trackDialog = await vi.waitFor(() => openPanel(root));
    button("プレイリストに追加", trackDialog).click();
    await vi.waitFor(() => expect(button("新しいプレイリスト", trackDialog)).toBeTruthy());
    expect(trackDialog.textContent).not.toContain("未再生リスト");
  });

  it("auto-updates on rescan (add/remove/reappear), favorite change, play history change, date rollover, and avoids N+1 stats reads", async () => {
    const a = song("a.mp3", { title: "Alpha", artist: "A" });
    const b = song("b.mp3", { title: "Beta", artist: "B" });
    const c = song("c.mp3", { title: "Gamma", artist: "A" });

    const statsSpy = vi.spyOn(historyDatabase, "listPlayStats");
    await selectRoot(firstRoot, [a, b]);
    smartPlaylists.setActive(true);

    const favOld = (await smartPlaylists.create({
      name: "古いお気に入り",
      match: "all",
      rules: [
        { id: "r1", field: "favorite", operator: "is", value: true },
        { id: "r2", field: "lastPlayedAt", operator: "notPlayedWithinDays", value: 30 },
      ],
      sort: { key: "title", direction: "asc" },
      limit: null,
    }))!;
    expect(smartPlaylists.open(favOld.id)).toBe(true);
    await vi.waitFor(() => expect(smartPlaylists.statsLoaded).toBe(true));

    // Only 1 listPlayStats call for the whole library (zero N+1)
    expect(statsSpy).toHaveBeenCalledTimes(1);
    expect(smartPlaylists.selectedEvaluation.tracks).toEqual([]);

    // 1. Favorite toggle updates results immediately without re-reading playStats
    await favorites.toggle(player.tracks[0]!);
    expect(smartPlaylists.selectedEvaluation.tracks.map((t) => t.path)).toEqual(["a.mp3"]);
    expect(statsSpy).toHaveBeenCalledTimes(1);

    // 2. Playing "a.mp3" today drops it from "notPlayedWithinDays(30)" after single refresh
    const now = Date.now();
    await recordTrackPlay(firstRoot, "a.mp3", now);
    await vi.waitFor(() => {
      expect(smartPlaylists.selectedEvaluation.tracks).toEqual([]);
    });
    expect(statsSpy).toHaveBeenCalledTimes(2);

    // 3. Clearing play history brings "a.mp3" back immediately
    await history.clear(firstRoot);
    await vi.waitFor(() => {
      expect(smartPlaylists.selectedEvaluation.tracks.map((t) => t.path)).toEqual(["a.mp3"]);
    });

    // 4. Relative date boundary rollover: record play 30 days ago at midnight -> excluded today, included tomorrow
    const cutoff30 = localDaysAgoStart(now, 30);
    await recordTrackPlay(firstRoot, "a.mp3", cutoff30);
    await vi.waitFor(() => {
      expect(smartPlaylists.selectedEvaluation.tracks).toEqual([]);
    });
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(tomorrow.getTime());
    smartPlaylists.refreshClock();
    expect(smartPlaylists.selectedEvaluation.tracks.map((t) => t.path)).toEqual(["a.mp3"]);
    dateNowSpy.mockRestore();

    // 5. Rescan: track disappears -> removed; track added & reappears -> updated
    const artistSmart = (await smartPlaylists.create({
      name: "Artist A",
      match: "all",
      rules: [{ id: "r1", field: "artist", operator: "equals", value: "A" }],
      sort: { key: "title", direction: "asc" },
      limit: null,
    }))!;
    smartPlaylists.open(artistSmart.id);
    expect(smartPlaylists.selectedEvaluation.tracks.map((t) => t.path)).toEqual(["a.mp3"]);

    // Disappear a.mp3, add c.mp3
    vi.mocked(scanDirectory).mockResolvedValue([b, c]);
    await library.refresh();
    expect(smartPlaylists.selectedEvaluation.tracks.map((t) => t.path)).toEqual(["c.mp3"]);

    // Reappear a.mp3
    vi.mocked(scanDirectory).mockResolvedValue([a, b, c]);
    await library.refresh();
    expect(smartPlaylists.selectedEvaluation.tracks.map((t) => t.path)).toEqual(["a.mp3", "c.mp3"]);

    // 6. Root switch isolates smart playlists completely
    await selectRoot(secondRoot, [b]);
    expect(smartPlaylists.playlists).toEqual([]);
    expect(smartPlaylists.selected).toBeUndefined();
  });

  it("plays snapshot without interrupting playback when rules/stats change or playlist is deleted, and keeps queue on 0 matches", async () => {
    const a = song("a.mp3", { title: "Alpha", artist: "A" });
    const b = song("b.mp3", { title: "Beta", artist: "B" });
    const c = song("c.mp3", { title: "Gamma", artist: "C" });
    await selectRoot(firstRoot, [a, b, c]);
    mountApp();
    await nextTick();
    await navigate(root, "プレイリスト");
    await nextTick();
    await vi.waitFor(() => expect(smartPlaylists.available).toBe(true));

    const unplayed = (await smartPlaylists.create({
      name: "未再生のみ",
      match: "all",
      rules: [{ id: "r1", field: "unplayed", operator: "is", value: true }],
      sort: { key: "title", direction: "asc" },
      limit: 2,
    }))!;
    await nextTick();

    // Open smart playlist detail
    root.querySelector<HTMLButtonElement>(`[data-smart-playlist="${unplayed.id}"]`)!.click();
    await vi.waitFor(() => expect(smartPlaylists.selected?.id).toBe(unplayed.id));
    await vi.waitFor(() => expect(smartPlaylists.selectedEvaluation.tracks).toHaveLength(2));

    // Click 2nd track row ("Beta") -> replaces queue with snapshot [Alpha, Beta] and starts at Beta
    const trackButtons = root.querySelectorAll<HTMLButtonElement>(
      '[aria-label="スマートプレイリストの曲"] li > button:first-child',
    );
    expect(trackButtons).toHaveLength(2);
    trackButtons[1]!.click();
    await vi.waitFor(() => expect(player.playing).toBe(true));

    const queueSnapshot = player.queue;
    const playingId = player.currentId;
    expect(queueSnapshot.map((entry) => entry.track.path)).toEqual(["a.mp3", "b.mp3"]);
    expect(player.current?.path).toBe("b.mp3");

    // 1. Recording a play removes "b.mp3" from the smart playlist, but queue & playback stay untouched!
    await recordTrackPlay(firstRoot, "b.mp3", Date.now());
    await vi.waitFor(() =>
      expect(smartPlaylists.selectedEvaluation.tracks.map((t) => t.path)).toEqual([
        "a.mp3",
        "c.mp3",
      ]),
    );
    expect(player.queue).toBe(queueSnapshot);
    expect(player.currentId).toBe(playingId);
    expect(player.playing).toBe(true);

    // 2. Editing the smart playlist to match 0 tracks does NOT disturb playback
    await smartPlaylists.update(unplayed.id, {
      name: "一致なし",
      match: "all",
      rules: [{ id: "r1", field: "artist", operator: "equals", value: "Nobody" }],
      sort: { key: "title", direction: "asc" },
      limit: null,
    });
    expect(smartPlaylists.selectedEvaluation.tracks).toEqual([]);
    expect(player.queue).toBe(queueSnapshot);
    expect(player.currentId).toBe(playingId);
    expect(player.playing).toBe(true);

    // Calling play() on 0-match smart playlist preserves existing queue
    expect(smartPlaylists.play()).toEqual({ playable: 0 });
    expect(player.queue).toBe(queueSnapshot);
    expect(player.currentId).toBe(playingId);

    // 3. Deleting the smart playlist does NOT interrupt playback
    await manageSmart("削除");
    const deleteDialog = await vi.waitFor(() => openPanel(root));
    button("削除する", deleteDialog).click();
    await vi.waitFor(() => expect(smartPlaylists.playlists).toEqual([]));
    expect(player.queue).toBe(queueSnapshot);
    expect(player.currentId).toBe(playingId);
    expect(player.playing).toBe(true);
  });

  it("reports save failures in UI without crashing or closing the form", async () => {
    const a = song("a.mp3", { title: "Alpha" });
    await selectRoot(firstRoot, [a]);
    mountApp();
    await nextTick();
    await navigate(root, "プレイリスト");
    await nextTick();
    await vi.waitFor(() => expect(button("スマート作成").disabled).toBe(false));

    const addSpy = vi.spyOn(IDBObjectStore.prototype, "add").mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });

    button("スマート作成").click();
    await nextTick();
    const dialog = await vi.waitFor(() => openPanel(root));
    button("未再生の曲", dialog).click();
    await nextTick();
    button("作成", dialog).click();

    await vi.waitFor(() => {
      expect(dialog.textContent).toContain("スマートプレイリストを作成できませんでした。");
    });
    expect(dialog.isConnected).toBe(true);
    addSpy.mockRestore();
  });
});
