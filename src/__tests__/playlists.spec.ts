import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createApp, h, nextTick, vaporInteropPlugin } from "vue";
import { createPinia, disposePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import ui from "@nuxt/ui/vue-plugin";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import MusicLibrary from "../components/MusicLibrary.vue";
import { trackId } from "../lib/catalog";
import { addFavorite } from "../lib/favorites";
import { scanDirectory, type MusicDirectory, type Track } from "../lib/library";
import * as historyDatabase from "../lib/play-history";
import * as database from "../lib/playlists";
import { saveDirectory } from "../lib/storage";
import { useLibraryStore } from "../stores/library";
import { usePlayerStore } from "../stores/player";
import { usePlaylistsStore } from "../stores/playlists";

vi.mock("../lib/library", async (original) => ({
  ...(await original<typeof import("../lib/library")>()),
  scanDirectory: vi.fn(),
}));
vi.mock("../lib/storage", async (original) => ({
  ...(await original<typeof import("../lib/storage")>()),
  saveDirectory: vi.fn(),
}));

const firstRoot = "first-root";
const secondRoot = "second-root";
let pinia: ReturnType<typeof createPinia>;
let library: ReturnType<typeof useLibraryStore>;
let player: ReturnType<typeof usePlayerStore>;
let playlists: ReturnType<typeof usePlaylistsStore>;
let picker: ReturnType<typeof vi.fn>;
let app: ReturnType<typeof createApp> | undefined;
let root: HTMLElement;

function song(path: string): Track {
  return {
    path,
    name: path,
    handle: {
      getFile: vi.fn().mockResolvedValue(new File(["audio"], path)),
    } as unknown as FileSystemFileHandle,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

async function openRoot(id: string, tracks: Track[]) {
  picker.mockResolvedValue({
    name: id,
    isSameEntry: async () => false,
  } as unknown as MusicDirectory);
  vi.mocked(scanDirectory).mockResolvedValue(tracks);
  vi.mocked(saveDirectory).mockResolvedValue(id);
  await library.selectFolder();
  expect(library.rootId).toBe(id);
}

async function selectRoot(id: string, tracks: Track[]) {
  await openRoot(id, tracks);
  await vi.waitFor(() => expect(playlists.pending).toBe(false));
}

function mountLibrary() {
  app = createApp({ render: () => h(MusicLibrary, { folderPath: "" }) })
    .use(vaporInteropPlugin)
    .use(pinia)
    .use(createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: {} }] }))
    .use(ui);
  app.mount(root);
}

function button(text: string, scope: ParentNode = root) {
  const target = [...scope.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === text,
  );
  if (!target) throw new Error(`Missing button: ${text}`);
  return target;
}

function enterName(name: string, scope: ParentNode = root) {
  const input = scope.querySelector<HTMLInputElement>("input[aria-invalid], label + input")!;
  input.value = name;
  input.dispatchEvent(new Event("input"));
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
  playlists = usePlaylistsStore(pinia);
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

describe("playlists", () => {
  it("supports creation, rename, track-menu additions, individual edits and confirmed deletion", async () => {
    const a = song("a.mp3");
    const b = song("b.mp3");
    await selectRoot(firstRoot, [a, b]);
    mountLibrary();
    await nextTick();

    button("プレイリスト").click();
    await nextTick();
    expect(root.textContent).toContain("プレイリストがありません。");
    button("新しいプレイリスト").click();
    await nextTick();
    enterName(" 　");
    button("作成").click();
    await nextTick();
    expect(root.querySelector('[aria-invalid="true"]')).toBe(document.activeElement);
    expect(playlists.playlists).toEqual([]);
    enterName("  Mix  ");
    button("作成").click();
    await vi.waitFor(() => button("Mix").click());
    await vi.waitFor(() => expect(button("プレイリストを再生").disabled).toBe(true));
    expect(root.textContent).toContain("曲が入っていません。");
    button("名前を変更").click();
    await nextTick();
    enterName("Evening");
    button("保存").click();
    await vi.waitFor(() =>
      expect(root.querySelector("#library-playlists h3")?.textContent).toBe("Evening"),
    );

    await player.playAt(0);
    const { currentId, queue } = player;
    button("プレイリスト").click();
    await nextTick();
    for (const [title, create] of [
      ["a", true],
      ["a", false],
      ["b", false],
    ] as const) {
      const trigger = root.querySelector<HTMLButtonElement>(`[aria-label="「${title}」の操作"]`)!;
      trigger.click();
      await nextTick();
      const dialog = root.querySelector("dialog")!;
      expect(dialog.open).toBe(true);
      if (create) {
        const favorite = button("お気に入り", dialog);
        await vi.waitFor(() => expect(favorite.getAttribute("aria-disabled")).toBe("false"));
        favorite.click();
        await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
        expect(dialog.open).toBe(true);
      }
      button("プレイリストに追加", dialog).click();
      await vi.waitFor(() => expect(button("新しいプレイリスト", dialog).disabled).toBe(false));
      if (create) {
        button("新しいプレイリスト", dialog).click();
        await nextTick();
        enterName("From menu", dialog);
        button("作成", dialog).click();
        await vi.waitFor(() => expect(button("追加", dialog)).toBe(document.activeElement));
        expect(playlists.playlists.some(({ name }) => name === "From menu")).toBe(true);
      }
      const select = dialog.querySelector("select")!;
      select.value = playlists.selected!.id;
      select.dispatchEvent(new Event("change"));
      await nextTick();
      button("追加", dialog).click();
      await vi.waitFor(() => expect(dialog.open).toBe(false));
      expect(document.activeElement).toBe(trigger);
    }
    expect(player.queue).toBe(queue);
    expect(player).toMatchObject({ currentId, playing: true });

    button("プレイリスト").click();
    await nextTick();
    const [first, duplicate, last] = playlists.items.map(({ id }) => id);
    root.querySelector<HTMLButtonElement>('[aria-label="2 曲目を下へ移動"]')!.click();
    await vi.waitFor(() => {
      expect(playlists.pending).toBe(false);
      expect(playlists.items.map(({ id }) => id)).toEqual([first, last, duplicate]);
    });
    root.querySelector<HTMLButtonElement>('[aria-label="1 曲目をプレイリストから削除"]')!.click();
    await vi.waitFor(() => expect(playlists.items.map(({ id }) => id)).toEqual([last, duplicate]));
    expect(
      (await database.listPlaylistEntries(firstRoot, playlists.selected!.id))?.map(({ id }) => id),
    ).toEqual([last, duplicate]);
    expect(player.queue).toBe(queue);

    button("プレイリストを削除").click();
    await nextTick();
    expect(button("キャンセル")).toBe(document.activeElement);
    button("キャンセル").click();
    await nextTick();
    expect(playlists.selected?.name).toBe("Evening");
    button("プレイリストを削除").click();
    await nextTick();
    button("削除する").click();
    await vi.waitFor(() => expect(playlists.selected).toBeUndefined());
    expect(await database.listPlaylists(firstRoot)).toMatchObject([{ name: "From menu" }]);
    expect(player).toMatchObject({ currentId, playing: true });
    expect(player.tracks.map(({ path }) => path)).toEqual(["a.mp3", "b.mp3"]);
  });

  it("keeps favorites and playlists accessible when the registered library has no tracks", async () => {
    mountLibrary();
    await nextTick();
    const browser = root.querySelector<HTMLElement>('section[aria-label="ライブラリの閲覧"]')!;
    expect(browser.style.display).toBe("none");
    await selectRoot(firstRoot, []);
    expect(browser.style.display).not.toBe("none");
    root.querySelector<HTMLButtonElement>("#library-tab-favorites")!.click();
    await vi.waitFor(() => expect(browser.textContent).toContain("お気に入りはまだありません。"));

    button("プレイリスト").click();
    await nextTick();
    expect(browser.style.display).toBe("none");
    expect(root.querySelector("#library-playlists")?.textContent).toContain(
      "プレイリストがありません。",
    );
    button("プレイリスト").click();
    await nextTick();
    expect(browser.style.display).not.toBe("none");
  });

  it("keeps favorites, playlists and history playable through the same library", async () => {
    const a = song("a.mp3");
    const b = song("b.mp3");
    const aId = trackId(firstRoot, a.path);
    const bId = trackId(firstRoot, b.path);
    await addFavorite(firstRoot, bId);
    const playlist = await database.createPlaylist(firstRoot, "Mix");
    for (const id of [bId, aId, bId]) await database.addPlaylistEntry(firstRoot, playlist.id, id);
    for (const [id, playedAt] of [
      [bId, 100],
      [aId, 200],
    ] as const) {
      await historyDatabase.recordPlay(firstRoot, {
        id,
        trackId: id,
        playedAt,
        attempt: await historyDatabase.beginPlayAttempt(firstRoot),
      });
    }
    await selectRoot(firstRoot, [a, b]);
    mountLibrary();

    root.querySelector<HTMLButtonElement>("#library-tab-favorites")!.click();
    await vi.waitFor(() => button("お気に入りをすべて再生").click());
    expect(player.queue.map(({ track }) => track.id)).toEqual([bId]);

    button("プレイリスト").click();
    await vi.waitFor(() => button("Mix").click());
    await vi.waitFor(() => expect(button("プレイリストを再生").disabled).toBe(false));
    button("プレイリストを再生").click();
    expect(player.queue.map(({ track }) => track.id)).toEqual([bId, aId, bId]);
    expect(root.querySelector("summary")).toBeNull();
    button("プレイリスト").click();
    await nextTick();
    expect(root.querySelector("#library-tab-favorites")?.getAttribute("aria-selected")).toBe(
      "true",
    );

    const details = root.querySelector<HTMLDetailsElement>("details")!;
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
    await nextTick();
    const history = details.querySelector("section");
    expect(history?.getAttribute("aria-label")).toBe("再生履歴");
    await vi.waitFor(() => button("この一覧を再生", details));
    player.setShuffle(true);
    player.setRepeat("one");
    await nextTick();
    const playHistory = button("この一覧を再生", details);
    const description = document.getElementById(playHistory.getAttribute("aria-describedby")!);
    expect(description?.textContent).toContain("現在のキューを置き換え");
    expect(description?.textContent).toContain("シャッフルを解除");
    expect(description?.textContent).toContain("1曲リピートを解除");
    const playTrackList = vi.spyOn(player, "playTrackList");
    playHistory.click();
    expect(playTrackList).toHaveBeenCalledExactlyOnceWith(player.tracks);
    expect(player.queue.map(({ track }) => track.id)).toEqual([aId, bId]);
    expect(player).toMatchObject({ shuffle: false, repeat: "off" });
    player.setRepeat("all");
    await nextTick();
    expect(description?.textContent).toContain("全曲リピートを維持");
    playHistory.click();
    expect(player.repeat).toBe("all");
    await vi.waitFor(() => expect(player.playing).toBe(true));

    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(historyDatabase, "clearPlayHistory").mockRejectedValueOnce(new Error("clear failed"));
    const clear = button("再生履歴と回数を削除", details);
    clear.click();
    await vi.waitFor(() => {
      expect(details.textContent).toContain("再生履歴を削除できませんでした");
      expect(clear.disabled).toBe(false);
    });
    expect(button("この一覧を再生", details)).toBe(playHistory);
    expect(player.playing).toBe(true);
    clear.click();
    await vi.waitFor(() => expect(details.textContent).toContain("再生履歴がありません。"));
    expect(details.textContent).not.toContain("再生履歴を削除できませんでした");
    expect(button("お気に入りをすべて再生")).toBeTruthy();
    expect(
      (await database.listPlaylistEntries(firstRoot, playlist.id))?.map(({ trackId }) => trackId),
    ).toEqual([bId, aId, bId]);
  });

  it("skips missing entries, retains duplicates across restart and uses returned tracks on the next play", async () => {
    const a = song("a.mp3");
    const b = song("b.mp3");
    const missing = song("missing.mp3");
    const saved = await database.createPlaylist(firstRoot, "Mix");
    const songIds = [a, missing, a].map(({ path }) => trackId(firstRoot, path));
    for (const id of songIds) await database.addPlaylistEntry(firstRoot, saved.id, id);
    const empty = await database.createPlaylist(firstRoot, "Empty");
    const unavailable = await database.createPlaylist(firstRoot, "Unavailable");
    await database.addPlaylistEntry(firstRoot, unavailable.id, songIds[1]!);
    await selectRoot(firstRoot, [a, b]);
    await player.playAt(1);
    const queue = player.queue;
    await playlists.open(empty.id);
    expect(playlists.play()).toEqual({ playable: 0, missing: 0 });
    await playlists.open(unavailable.id);
    expect(playlists.play()).toEqual({ playable: 0, missing: 1 });
    expect(player.queue).toBe(queue);
    expect(player.current?.path).toBe(b.path);

    await playlists.open(saved.id);
    const entries = playlists.items.map(({ id }) => id);
    player.setShuffle(true);
    player.setRepeat("one");
    expect(playlists.play()).toEqual({ playable: 2, missing: 1 });
    expect(player.queue.map(({ track }) => track.id)).toEqual([songIds[0], songIds[2]]);
    expect(player.order).toEqual(player.queue.map(({ id }) => id));
    expect(new Set(player.order).size).toBe(2);
    expect(player).toMatchObject({ currentId: player.order[0], shuffle: false, repeat: "off" });
    await vi.waitFor(() => expect(player.playing).toBe(true));
    await player.flushPlayback();

    disposePinia(pinia);
    pinia = createPinia();
    library = useLibraryStore(pinia);
    player = usePlayerStore(pinia);
    playlists = usePlaylistsStore(pinia);
    await selectRoot(firstRoot, [a, b]);
    expect(player.queue.map(({ track }) => track.id)).toEqual([songIds[0], songIds[2]]);
    await playlists.open(saved.id);
    expect(playlists.items.map(({ id }) => id)).toEqual(entries);
    expect(playlists.items.map(({ trackId }) => trackId)).toEqual(songIds);
    expect(playlists.items[1]?.track).toBeUndefined();

    vi.mocked(scanDirectory).mockResolvedValue([a, b, missing]);
    await library.refresh();
    player.setRepeat("all");
    expect(playlists.items[1]?.track?.path).toBe(missing.path);
    expect(playlists.play()).toEqual({ playable: 3, missing: 0 });
    expect(player.queue.map(({ track }) => track.id)).toEqual(songIds);
    expect(player.repeat).toBe("all");
  });

  it("keeps the saved order on failure and ignores late writes after switching roots", async () => {
    const a = song("a.mp3");
    const b = song("b.mp3");
    const first = await database.createPlaylist(firstRoot, "First");
    const second = await database.createPlaylist(secondRoot, "Second");
    const [entry] = await Promise.all(
      [a, b].map(({ path }) =>
        database.addPlaylistEntry(firstRoot, first.id, trackId(firstRoot, path)),
      ),
    );
    await selectRoot(firstRoot, [a, b]);
    await playlists.open(first.id);
    const before = playlists.items;
    vi.spyOn(database, "reorderPlaylistEntries").mockRejectedValueOnce(
      new DOMException("Storage full", "QuotaExceededError"),
    );
    expect(await playlists.moveEntry(entry!.id, 1)).toBeUndefined();
    expect(playlists.error).toContain("曲順を保存できませんでした");
    expect(playlists.items).toBe(before);
    expect((await database.listPlaylistEntries(firstRoot, first.id))?.map(({ id }) => id)).toEqual(
      before.map(({ id }) => id),
    );
    expect(await playlists.moveEntry(entry!.id, 1)).toBe(true);

    const gate = deferred<void>();
    const rename = database.renamePlaylist;
    vi.spyOn(database, "renamePlaylist").mockImplementationOnce(async (...args) => {
      await gate.promise;
      return rename(...args);
    });
    const staleTrack = player.tracks[0]!;
    const late = playlists.rename("First renamed");
    await selectRoot(secondRoot, [song(a.path)]);
    await playlists.open(second.id);
    expect(playlists.canAddTrack(staleTrack)).toBe(false);
    expect(await playlists.addTrack(second.id, staleTrack)).toBeUndefined();
    expect(await playlists.rename("Second renamed")).toMatchObject({ rootId: secondRoot });
    gate.resolve();
    expect(await late).toBeUndefined();
    expect(playlists.selected?.name).toBe("Second renamed");
    expect(playlists.playlists).toMatchObject([{ id: second.id, name: "Second renamed" }]);
    expect(await database.listPlaylists(firstRoot)).toMatchObject([
      { id: first.id, name: "First renamed" },
    ]);
    expect(await database.listPlaylistEntries(secondRoot, second.id)).toEqual([]);
  });

  it.each(["commit", "reject"] as const)(
    "waits for a previous visit's entry write to %s before reloading a root",
    async (outcome) => {
      const saved = await database.createPlaylist(firstRoot, "Original");
      await selectRoot(firstRoot, [song("a.mp3")]);
      await playlists.open(saved.id);
      const gate = deferred<void>();
      const addEntry = database.addPlaylistEntry;
      vi.spyOn(database, "addPlaylistEntry").mockImplementationOnce(async (...args) => {
        await gate.promise;
        if (outcome === "reject") throw new Error("Write failed");
        return addEntry(...args);
      });
      const late = playlists.addTrack(saved.id, player.tracks[0]!);
      const readList = vi.spyOn(database, "listPlaylists");

      try {
        await selectRoot(secondRoot, []);
        expect(await playlists.create("Second root")).toMatchObject({ rootId: secondRoot });
        await openRoot(firstRoot, [song("a.mp3")]);
        expect(playlists.pending).toBe(true);
        expect(playlists.selected).toBeUndefined();
        expect(playlists.playlists).toEqual([]);
        expect(readList).not.toHaveBeenCalledWith(firstRoot);
      } finally {
        gate.resolve();
        await late;
      }
      expect(await late).toBeUndefined();
      await vi.waitFor(() => expect(playlists.pending).toBe(false));
      expect(playlists.error).toBe("");
      expect(playlists.playlists.map(({ id }) => id)).toEqual([saved.id]);
      await playlists.open(saved.id);
      expect(playlists.items.map(({ trackId }) => trackId)).toEqual(
        outcome === "commit" ? [trackId(firstRoot, "a.mp3")] : [],
      );
    },
  );

  it("keeps database update order after creating, renaming and editing entries", async () => {
    const a = song("a.mp3");
    const b = song("b.mp3");
    await selectRoot(firstRoot, [a, b]);
    const now = vi.spyOn(Date, "now").mockReturnValue(100);
    vi.spyOn(crypto, "randomUUID")
      .mockReturnValueOnce("f0000000-0000-4000-8000-000000000000")
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000000");
    const first = (await playlists.create("First"))!;
    const second = (await playlists.create("Second"))!;

    expect(playlists.playlists).toEqual([first, second]);
    expect(playlists.playlists).toEqual(await database.listPlaylists(firstRoot));

    now.mockReturnValue(200);
    await playlists.open(second.id);
    await playlists.rename("Second renamed");
    expect(playlists.playlists.map(({ id, updatedAt }) => [id, updatedAt])).toEqual([
      [second.id, 200],
      [first.id, 100],
    ]);
    const toRemove = await playlists.addTrack(second.id, player.tracks[0]!);

    now.mockReturnValue(300);
    const toMove = await playlists.addTrack(first.id, player.tracks[0]!);
    await playlists.addTrack(first.id, player.tracks[1]!);
    expect(playlists.playlists.map(({ id, updatedAt }) => [id, updatedAt])).toEqual([
      [first.id, 300],
      [second.id, 200],
    ]);

    now.mockReturnValue(400);
    await playlists.removeEntry(toRemove!.id);
    expect(playlists.playlists.map(({ id, updatedAt }) => [id, updatedAt])).toEqual([
      [second.id, 400],
      [first.id, 300],
    ]);

    now.mockReturnValue(500);
    await playlists.open(first.id);
    await playlists.moveEntry(toMove!.id, 1);
    expect(playlists.playlists.map(({ id, updatedAt }) => [id, updatedAt])).toEqual([
      [first.id, 500],
      [second.id, 400],
    ]);
    expect(playlists.playlists).toEqual(await database.listPlaylists(firstRoot));
  });

  it("keeps a newer playback selection if a playlist file read finishes late", async () => {
    const a = song("a.mp3");
    const b = song("b.mp3");
    const playlist = await database.createPlaylist(firstRoot, "Slow");
    await database.addPlaylistEntry(firstRoot, playlist.id, trackId(firstRoot, a.path));
    await selectRoot(firstRoot, [a, b]);
    const read = deferred<File>();
    vi.spyOn(a.handle, "getFile").mockReturnValueOnce(read.promise);
    const play = vi.spyOn(HTMLMediaElement.prototype, "play");
    const createURL = vi.spyOn(URL, "createObjectURL");
    await playlists.open(playlist.id);

    expect(playlists.play()).toEqual({ playable: 1, missing: 0 });
    expect(player.current?.path).toBe(a.path);
    await player.playAt(1);
    read.resolve(new File(["audio"], a.name));
    await read.promise;
    expect(player.current?.path).toBe(b.path);
    expect(play).toHaveBeenCalledOnce();
    expect(createURL).toHaveBeenCalledOnce();
  });
});
