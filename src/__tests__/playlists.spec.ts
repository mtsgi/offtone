import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createApp, nextTick, vaporInteropPlugin } from "vue";
import { createPinia, disposePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import ui from "@nuxt/ui/vue-plugin";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import App from "../App.vue";
import { closePanel, navigate, openPanel } from "./navigation";
import { trackId } from "../lib/catalog";
import { addFavorite } from "../lib/favorites";
import { scanDirectory, type MusicDirectory, type Track } from "../lib/library";
import * as historyDatabase from "../lib/play-history";
import * as database from "../lib/playlists";
import { saveDirectory } from "../lib/storage";
import { useLibraryStore } from "../stores/library";
import { usePlayHistoryStore } from "../stores/play-history";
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

async function manage(label: string) {
  button("プレイリストの操作").click();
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

    await navigate(root, "プレイリスト");
    await nextTick();
    expect(root.textContent).toContain("プレイリストがありません。");
    await vi.waitFor(() => expect(button("作成").disabled).toBe(false));
    button("作成").click();
    await nextTick();
    await vi.waitFor(() => openPanel(root));
    enterName(" 　");
    button("作成").click();
    await nextTick();
    expect(root.querySelector('[aria-invalid="true"]')).toBe(document.activeElement);
    expect(playlists.playlists).toEqual([]);
    enterName("  Mix  ");
    button("作成").click();
    await vi.waitFor(() => button("Mix").click());
    await vi.waitFor(() => expect(button("すべて再生").disabled).toBe(true));
    expect(root.textContent).toContain("曲が入っていません。");
    await manage("名前を変更");
    await nextTick();
    enterName("Evening");
    button("保存").click();
    await vi.waitFor(() =>
      expect(root.querySelector("#playlists h2")?.textContent).toBe("Evening"),
    );

    await player.playAt(0);
    const { currentId, queue } = player;
    const destination = playlists.selected!.id;
    await navigate(root, "ライブラリ");
    await nextTick();
    for (const [title, create] of [
      ["a", true],
      ["a", false],
      ["a", false],
      ["b", false],
    ] as const) {
      const trigger = root.querySelector<HTMLButtonElement>(`[aria-label="「${title}」の操作"]`)!;
      trigger.click();
      await nextTick();
      const dialog = await vi.waitFor(() => openPanel(root));
      expect(dialog.isConnected).toBe(true);
      if (create) {
        const favorite = button("お気に入り", dialog);
        await vi.waitFor(() => expect(favorite.getAttribute("aria-disabled")).toBe("false"));
        favorite.click();
        await vi.waitFor(() => expect(favorite.getAttribute("aria-pressed")).toBe("true"));
        expect(dialog.isConnected).toBe(true);
      }
      button("プレイリストに追加", dialog).click();
      await vi.waitFor(() => expect(button("新しいプレイリスト", dialog).disabled).toBe(false));
      if (create) {
        button("新しいプレイリスト", dialog).click();
        await nextTick();
        enterName("From menu", dialog);
        button("作成", dialog).click();
        await vi.waitFor(() =>
          expect(playlists.playlists.some(({ name }) => name === "From menu")).toBe(true),
        );
      } else button("Evening", dialog).click();
      await vi.waitFor(() => expect(dialog.isConnected).toBe(false));
      expect(document.activeElement).toBe(trigger);
    }
    expect(player.queue).toBe(queue);
    expect(player).toMatchObject({ currentId, playing: true });

    await navigate(root, "プレイリスト");
    await nextTick();
    button("Evening").click();
    await vi.waitFor(() => expect(playlists.selected?.name).toBe("Evening"));
    expect(playlists.summaries.get(destination)?.count).toBe(3);
    await manage("曲順を編集");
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

    button("完了").click();
    await nextTick();
    await manage("削除");
    await nextTick();
    await vi.waitFor(() => expect(openPanel(root).contains(document.activeElement)).toBe(true));
    button("キャンセル").click();
    await nextTick();
    expect(playlists.selected?.name).toBe("Evening");
    await manage("削除");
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
    await selectRoot(firstRoot, []);
    button("お気に入り").click();
    await vi.waitFor(() => expect(root.textContent).toContain("お気に入りはまだありません。"));
    await navigate(root, "プレイリスト");
    expect(root.querySelector("#playlists")?.textContent).toContain("プレイリストがありません。");
    expect(button("作成").disabled).toBe(false);
    await navigate(root, "ライブラリ");
    expect(root.querySelectorAll('[role="tab"]')).toHaveLength(4);
  });

  it("shows bounded home previews and finds older albums beyond the first 100 songs", async () => {
    const tracks = Array.from({ length: 108 }, (_, i) => ({
      ...song(`song-${i}.mp3`),
      metadata: { album: i < 101 ? "First" : `Album ${i}` },
    }));
    for (const [i, track] of tracks.entries()) {
      await historyDatabase.recordPlay(firstRoot, {
        id: track.path,
        trackId: trackId(firstRoot, track.path),
        playedAt: 200 - i,
        attempt: await historyDatabase.beginPlayAttempt(firstRoot),
      });
    }
    for (let i = 0; i < 5; i++) await database.createPlaylist(firstRoot, `Mix ${i}`);
    await selectRoot(firstRoot, tracks);
    mountLibrary();
    const covers = () =>
      [...root.querySelectorAll("[data-library-group]")].map(
        (el) => JSON.parse(el.getAttribute("data-library-group")!)[0],
      );
    await vi.waitFor(() =>
      expect(covers()).toEqual([
        "First",
        "Album 101",
        "Album 102",
        "Album 103",
        "Album 104",
        "Album 105",
      ]),
    );
    const lists = root.querySelectorAll('[aria-label="曲一覧"]');
    expect([...lists].map((list) => list.children.length)).toEqual([5, 5]);
    expect(root.querySelectorAll('[data-home-link^="playlist-"]')).toHaveLength(4);
    const load = vi.spyOn(historyDatabase, "listPlayStats");
    button("最近聴いた曲").click();
    await vi.waitFor(() =>
      expect(root.querySelector('[aria-label="曲一覧"]')?.children).toHaveLength(100),
    );
    expect(load).not.toHaveBeenCalled();
    button("ホームに戻る").click();
    await nextTick();
    root.querySelector<HTMLButtonElement>('[data-home-link="all-albums"]')!.click();
    await vi.waitFor(() => expect(covers()).toHaveLength(8));
  });

  it("restores focus to the home album card after Back through the library album list", async () => {
    const path = "album.mp3";
    await historyDatabase.recordPlay(firstRoot, {
      id: path,
      trackId: trackId(firstRoot, path),
      playedAt: 1,
      attempt: await historyDatabase.beginPlayAttempt(firstRoot),
    });
    await selectRoot(firstRoot, [{ ...song(path), metadata: { album: "Record" } }]);
    mountLibrary();
    const card = () => root.querySelector<HTMLButtonElement>("[data-home-link^='album-']")!;
    await vi.waitFor(() => expect(card()).toBeTruthy());
    card().focus();
    card().click();
    await vi.waitFor(() => expect(button("一覧に戻る")).toBeTruthy());
    window.history.back();
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("data-library-group")).toBe(
        JSON.stringify(["Record", null]),
      ),
    );
    window.history.back();
    await vi.waitFor(() => expect(document.activeElement).toBe(card()));
  });

  it("keeps the history menu, draft and focus through a same-root refresh", async () => {
    const history = usePlayHistoryStore(pinia);
    await selectRoot(firstRoot, [song("a.mp3"), song("b.mp3")]);
    history.beginAttempt(firstRoot, player.tracks[0]!)!();
    await history.flush();
    mountLibrary();
    button("最近聴いた曲").click();
    const trigger = await vi.waitFor(() => {
      const item = root.querySelector<HTMLButtonElement>('[aria-label="「a」の操作"]');
      expect(item).toBeTruthy();
      return item!;
    });
    trigger.click();
    await nextTick();
    const dialog = await vi.waitFor(() => openPanel(root));
    button("プレイリストに追加", dialog).click();
    await vi.waitFor(() => expect(button("新しいプレイリスト", dialog).disabled).toBe(false));
    button("新しいプレイリスト", dialog).click();
    await nextTick();
    enterName("Draft", dialog);
    const input = dialog.querySelector("input")!;
    input.focus();

    const read = historyDatabase.listPlayStats;
    const gate = deferred<historyDatabase.PlayStats[]>();
    const load = vi.spyOn(historyDatabase, "listPlayStats").mockReturnValueOnce(gate.promise);
    history.beginAttempt(firstRoot, player.tracks[1]!)!();
    await history.flush();
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    expect(openPanel(root)).toBe(dialog);
    expect(document.activeElement).toBe(input);
    gate.resolve(await read(firstRoot, "recent"));
    await vi.waitFor(() => expect(root.querySelector('[aria-label="「b」の操作"]')).toBeTruthy());
    expect(openPanel(root)).toBe(dialog);
    expect(input.value).toBe("Draft");
    expect(document.activeElement).toBe(input);
    window.history.back();
    await vi.waitFor(() =>
      expect(button("新しいプレイリスト", dialog)).toBe(document.activeElement),
    );
    window.history.back();
    await vi.waitFor(() => expect(button("プレイリストに追加", dialog)).toBeTruthy());
    window.history.back();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it.each(["root", "permission", "clear"] as const)(
    "discards visible and in-flight history on %s",
    async (reason) => {
      const history = usePlayHistoryStore(pinia);
      await selectRoot(firstRoot, [song("old.mp3")]);
      const track = player.tracks[0]!;
      history.beginAttempt(firstRoot, track)!();
      await history.flush();
      mountLibrary();
      button("最近聴いた曲").click();
      const rows = () => root.querySelector('[aria-label="曲一覧"]');
      await vi.waitFor(() => expect(rows()).toBeTruthy());
      const old = await historyDatabase.listPlayStats(firstRoot);
      const gate = deferred<historyDatabase.PlayStats[]>();
      const load = vi.spyOn(historyDatabase, "listPlayStats").mockReturnValueOnce(gate.promise);
      history.beginAttempt(firstRoot, track)!();
      await history.flush();
      await vi.waitFor(() => expect(load).toHaveBeenCalled());
      expect(rows()).toBeTruthy();
      if (reason === "root") {
        await selectRoot(secondRoot, [song("new.mp3")]);
        button("最近聴いた曲").click();
      } else if (reason === "clear") await history.clear(firstRoot);
      else library.needsPermission = true;
      await nextTick();
      expect(rows()).toBeNull();
      gate.resolve(old);
      await gate.promise;
      await nextTick();
      expect(rows()).toBeNull();
    },
  );

  it.each([
    ["最近聴いた曲", "recent"],
    ["よく聴く曲", "most-played"],
  ] as const)(
    "prevents partial bulk playback of %s while paging and after a failed read",
    async (label, order) => {
      const tracks = Array.from({ length: 103 }, (_, i) => song(`song-${i}.mp3`));
      const stats = tracks.map((track, i) => ({
        rootId: firstRoot,
        trackId: trackId(firstRoot, track.path),
        playCount: 1,
        lastPlayedAt: 200 - i,
      }));
      const load = vi.spyOn(historyDatabase, "listPlayStats").mockResolvedValue(stats.slice(0, 32));
      const present = [0, 1, 2, 3, 4, 32, 99, 100];
      await selectRoot(
        firstRoot,
        present.map((i) => tracks[i]!),
      );
      mountLibrary();
      await vi.waitFor(() =>
        expect(root.querySelectorAll('[aria-label="曲一覧"]')).toHaveLength(2),
      );
      load.mockRejectedValueOnce(new Error("storage"));
      button(label).click();
      await vi.waitFor(() => expect(button("再試行")).toBeTruthy());
      const play = button("すべて再生");
      const playList = vi.spyOn(player, "playTrackList");
      expect(play.disabled).toBe(true);
      play.click();
      const gate = deferred<historyDatabase.PlayStats[]>();
      load.mockReturnValueOnce(gate.promise);
      button("再試行").click();
      await vi.waitFor(() =>
        expect(load).toHaveBeenLastCalledWith(firstRoot, order, 68, stats[31]),
      );
      expect(play.disabled).toBe(true);
      play.click();
      expect(playList).not.toHaveBeenCalled();
      gate.resolve(stats.slice(32, 100));
      await vi.waitFor(() => expect(play.disabled).toBe(false));
      play.click();
      expect(player.queue.map(({ track }) => track.id)).toEqual(
        present.filter((i) => i < 100).map((i) => stats[i]!.trackId),
      );
    },
  );

  it("ignores a former root's late history query and retries a failed read on the current root", async () => {
    const gate = deferred<historyDatabase.PlayStats[]>();
    const original = historyDatabase.listPlayStats;
    const load = vi.spyOn(historyDatabase, "listPlayStats");
    load.mockImplementation((id, order, limit, after) =>
      id === firstRoot && order === "recent" ? gate.promise : original(id, order, limit, after),
    );
    await selectRoot(firstRoot, [song("old.mp3")]);
    mountLibrary();
    await vi.waitFor(() =>
      expect(load.mock.calls.some(([id, order]) => id === firstRoot && order === "recent")).toBe(
        true,
      ),
    );
    await selectRoot(secondRoot, [song("new.mp3")]);
    gate.resolve([
      { rootId: firstRoot, trackId: trackId(firstRoot, "old.mp3"), playCount: 1, lastPlayedAt: 1 },
    ]);
    await navigate(root, "ホーム");
    button("最近聴いた曲").click();
    await vi.waitFor(() => expect(root.textContent).toContain("再生履歴がありません。"));
    expect(root.textContent).not.toContain("old.mp3");
    await navigate(root, "ホーム");
    load.mockRejectedValueOnce(new Error("storage"));
    await library.refresh();
    await vi.waitFor(() => expect(root.textContent).toContain("再生履歴を読み込めませんでした。"));
    button("再試行").click();
    await vi.waitFor(() =>
      expect(root.textContent).not.toContain("再生履歴を読み込めませんでした。"),
    );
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

    button("お気に入り").click();
    await vi.waitFor(() => button("すべて再生").click());
    expect(player.queue.map(({ track }) => track.id)).toEqual([bId]);

    await navigate(root, "プレイリスト");
    await vi.waitFor(() => button("Mix").click());
    await vi.waitFor(() => expect(button("すべて再生").disabled).toBe(false));
    button("すべて再生").click();
    expect(player.queue.map(({ track }) => track.id)).toEqual([bId, aId, bId]);
    await navigate(root, "ホーム");
    button("最近聴いた曲").click();
    await nextTick();
    const details = root.querySelector<HTMLElement>('section[aria-label="再生履歴"]')!;
    await vi.waitFor(() => button("すべて再生", details));
    player.setShuffle(true);
    player.setRepeat("one");
    await nextTick();
    const playHistory = button("すべて再生", details);
    button("再生方法", details).click();
    const description = await vi.waitFor(() => openPanel(root));
    expect(description?.textContent).toContain("現在のキューを置き換え");
    expect(description?.textContent).toContain("シャッフルを解除");
    expect(description?.textContent).toContain("1曲リピートを解除");
    closePanel(description);
    const playTrackList = vi.spyOn(player, "playTrackList");
    playHistory.click();
    expect(playTrackList).toHaveBeenCalledExactlyOnceWith(player.tracks);
    expect(player.queue.map(({ track }) => track.id)).toEqual([aId, bId]);
    expect(player).toMatchObject({ shuffle: false, repeat: "off" });
    player.setRepeat("all");
    await nextTick();
    button("再生方法", details).click();
    const reopened = await vi.waitFor(() => openPanel(root));
    expect(reopened.textContent).toContain("全曲リピートを維持");
    closePanel(reopened);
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
    expect(button("すべて再生", details)).toBe(playHistory);
    expect(player.playing).toBe(true);
    clear.click();
    await vi.waitFor(() => expect(details.textContent).toContain("再生履歴がありません。"));
    expect(details.textContent).not.toContain("再生履歴を削除できませんでした");
    await navigate(root, "ホーム");
    button("お気に入り").click();
    await vi.waitFor(() => expect(button("すべて再生")).toBeTruthy());
    expect(
      (await database.listPlaylistEntries(firstRoot, playlist.id))?.map(({ trackId }) => trackId),
    ).toEqual([bId, aId, bId]);
  });

  it("retries a failed add to a newly created destination without creating a second playlist", async () => {
    await selectRoot(firstRoot, [song("a.mp3")]);
    mountLibrary();
    await navigate(root, "ライブラリ");
    button("「a」の操作").click();
    const panel = await vi.waitFor(() => openPanel(root));
    button("プレイリストに追加", panel).click();
    await vi.waitFor(() => expect(button("新しいプレイリスト", panel).disabled).toBe(false));
    button("新しいプレイリスト", panel).click();
    await nextTick();
    enterName("New", panel);
    const add = vi.spyOn(database, "addPlaylistEntry").mockRejectedValueOnce(new Error("storage"));
    const create = vi.spyOn(database, "createPlaylist");
    button("作成", panel).click();
    await vi.waitFor(() => expect(panel.textContent).toContain("曲を追加できませんでした"));
    const retry = [...panel.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("New"),
    )!;
    retry.click();
    retry.click();
    await vi.waitFor(() => expect(panel.isConnected).toBe(false));
    expect(create).toHaveBeenCalledOnce();
    expect(add).toHaveBeenCalledTimes(2);
    expect(playlists.playlists).toHaveLength(1);
    expect(playlists.summaries.get(playlists.playlists[0]!.id)?.count).toBe(1);
  });

  it("writes a drag once on drop and discards a cancelled or failed move", async () => {
    const a = await database.createPlaylist(firstRoot, "Drag");
    for (const name of ["a.mp3", "b.mp3", "c.mp3"])
      await database.addPlaylistEntry(firstRoot, a.id, trackId(firstRoot, name));
    await selectRoot(firstRoot, [song("a.mp3"), song("b.mp3"), song("c.mp3")]);
    mountLibrary();
    await navigate(root, "プレイリスト");
    await vi.waitFor(() => button("Drag").click());
    await vi.waitFor(() => button("プレイリストの操作"));
    await manage("曲順を編集");
    const rows = [...root.querySelectorAll<HTMLElement>("[data-entry]")];
    const ids = rows.map((row) => row.dataset.entry);
    rows.forEach((row, index) =>
      vi
        .spyOn(row, "getBoundingClientRect")
        .mockReturnValue({ top: index * 50, bottom: (index + 1) * 50 } as DOMRect),
    );
    const handle = rows[0]!.querySelector<HTMLElement>('[aria-hidden="true"]')!;
    handle.setPointerCapture = vi.fn();
    handle.hasPointerCapture = () => false;
    const pointer = (type: string, y: number) =>
      handle.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          isPrimary: true,
          pointerId: 1,
          button: 0,
          clientY: y,
        }),
      );
    const write = vi.spyOn(database, "reorderPlaylistEntries");
    const remove = vi.spyOn(database, "removePlaylistEntry");
    const down = button("2 曲目を下へ移動");
    const removeSecond = button("2 曲目をプレイリストから削除");
    pointer("pointerdown", 5);
    pointer("pointermove", 125);
    await nextTick();
    expect(down.disabled).toBe(true);
    expect(removeSecond.disabled).toBe(true);
    down.click();
    removeSecond.click();
    pointer("pointercancel", 125);
    await nextTick();
    expect(down.disabled).toBe(false);
    expect(removeSecond.disabled).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    pointer("pointerdown", 5);
    pointer("pointermove", 125);
    expect(write).not.toHaveBeenCalled();
    pointer("pointerup", 125);
    await vi.waitFor(() => {
      expect(playlists.items.map((row) => row.id)).toEqual([ids[1], ids[2], ids[0]]);
      expect(playlists.pending).toBe(false);
    });
    expect(write).toHaveBeenCalledOnce();
    write.mockRejectedValueOnce(new Error("storage"));
    await playlists.moveEntry(ids[0]!, -2);
    expect(write).toHaveBeenCalledTimes(2);
    expect(playlists.items.map((row) => row.id)).toEqual([ids[1], ids[2], ids[0]]);
    expect(playlists.error).toContain("曲順を保存できませんでした");
  });

  it("starts at the selected duplicate after missing entries and restores only the removed occurrence", async () => {
    const saved = await database.createPlaylist(firstRoot, "Mix");
    for (const path of ["a.mp3", "absent.mp3", "b.mp3", "a.mp3"])
      await database.addPlaylistEntry(firstRoot, saved.id, trackId(firstRoot, path));
    await selectRoot(firstRoot, [song("a.mp3"), song("b.mp3")]);
    await playlists.open(saved.id);
    const [first, missing, previous, last] = playlists.items;
    playlists.play(last!.id);
    expect(player.currentId).toBe(player.queue[2]?.id);
    expect(player.queue.map((e) => e.track.path)).toEqual(["a.mp3", "b.mp3", "a.mp3"]);
    const queue = player.queue;
    playlists.play(missing!.id);
    expect(player.queue).toBe(queue);
    const original = {
      id: last!.id,
      trackId: last!.trackId,
      playlistId: saved.id,
      position: last!.position,
    };
    const restore = playlists.undoRemoval(original, previous!.id);
    await playlists.removeEntry(last!.id);
    expect(playlists.summaries.get(saved.id)?.count).toBe(3);
    await restore();
    await restore();
    expect(playlists.items.map((e) => e.id)).toEqual([
      first!.id,
      missing!.id,
      previous!.id,
      last!.id,
    ]);
    expect(playlists.summaries.get(saved.id)?.count).toBe(4);
    expect(player.queue).toBe(queue);
  });

  it("highlights the playlist occurrence that created the current queue entry across independent edits", async () => {
    const mix = await database.createPlaylist(firstRoot, "Mix");
    for (const path of ["a.mp3", "a.mp3", "b.mp3"])
      await database.addPlaylistEntry(firstRoot, mix.id, trackId(firstRoot, path));
    await selectRoot(firstRoot, [song("a.mp3"), song("b.mp3")]);
    mountLibrary();
    await navigate(root, "プレイリスト");
    button("Mix").click();
    const buttons = () => [
      ...root.querySelectorAll<HTMLButtonElement>(
        '[aria-label="プレイリストの曲"] li > button:first-child',
      ),
    ];
    const highlighted = () =>
      buttons().flatMap((row, index) =>
        row.getAttribute("aria-current") === "true" ? [index] : [],
      );
    await vi.waitFor(() => expect(buttons()).toHaveLength(3));
    const duplicate = playlists.items[1]!;
    buttons()[1]!.click();
    await vi.waitFor(() => expect(highlighted()).toEqual([1]));
    const current = player.currentId!;

    await playlists.moveEntry(duplicate.id, -1);
    expect(highlighted()).toEqual([0]);
    player.moveQueue(1, 2);
    player.removeFromQueue(player.queue[0]!.id);
    player.playNext(player.tracks[0]!);
    await nextTick();
    expect(player.currentId).toBe(current);
    expect(highlighted()).toEqual([0]);

    await player.playId(player.order[player.order.indexOf(current) + 1]!);
    expect(highlighted()).toEqual([]);
    await player.playId(current);
    await playlists.removeEntry(duplicate.id);
    expect(highlighted()).toEqual([]);

    // A queue from another list can have the exact same track sequence.
    await player.playTrackList(player.tracks);
    expect(highlighted()).toEqual([]);
  });

  it("waits for a concurrent edit and its summary refresh before restoring the removed row", async () => {
    const mix = await database.createPlaylist(firstRoot, "Mix");
    await selectRoot(firstRoot, [song("a.mp3")]);
    await playlists.open(mix.id);
    const track = player.tracks[0]!;
    const removed = (await playlists.addTrack(mix.id, track))!;
    const neighbor = (await playlists.addTrack(mix.id, track))!;
    const undo = playlists.undoRemoval(removed, undefined, neighbor.id);
    await playlists.removeEntry(removed.id);

    const writing = deferred<void>();
    const refreshing = deferred<void>();
    const add = database.addPlaylistEntry;
    vi.spyOn(database, "addPlaylistEntry").mockImplementationOnce(async (...args) => {
      await writing.promise;
      return add(...args);
    });
    const read = database.playlistTrackIds;
    const summary = vi
      .spyOn(database, "playlistTrackIds")
      .mockImplementationOnce(async (...args) => {
        await refreshing.promise;
        return read(...args);
      });
    const restore = vi.spyOn(database, "restorePlaylistEntry");
    const edit = playlists.addTrack(mix.id, track);
    const first = undo();
    const second = undo();
    expect(restore).not.toHaveBeenCalled();
    writing.resolve();
    try {
      await vi.waitFor(() => expect(summary).toHaveBeenCalledOnce());
      expect(restore).not.toHaveBeenCalled();
    } finally {
      refreshing.resolve();
    }
    const appended = await edit;
    await Promise.all([first, second]);
    const expected = [removed.id, neighbor.id, appended!.id];
    expect(playlists.items.map(({ id }) => id)).toEqual(expected);
    expect((await database.listPlaylistEntries(firstRoot, mix.id))?.map(({ id }) => id)).toEqual(
      expected,
    );
    expect(playlists.summaries.get(mix.id)?.count).toBe(3);
  });

  it("discards a waiting undo when leaving and revisiting the original root", async () => {
    const mix = await database.createPlaylist(firstRoot, "Mix");
    await selectRoot(firstRoot, [song("a.mp3")]);
    await playlists.open(mix.id);
    const removed = (await playlists.addTrack(mix.id, player.tracks[0]!))!;
    const undo = playlists.undoRemoval(removed);
    await playlists.removeEntry(removed.id);
    const gate = deferred<void>();
    const rename = database.renamePlaylist;
    vi.spyOn(database, "renamePlaylist").mockImplementationOnce(async (...args) => {
      await gate.promise;
      return rename(...args);
    });
    const restore = vi.spyOn(database, "restorePlaylistEntry");
    const edit = playlists.rename("Renamed");
    const waiting = undo();
    try {
      await selectRoot(secondRoot, []);
      await openRoot(firstRoot, [song("a.mp3")]);
    } finally {
      gate.resolve();
    }
    await Promise.all([edit, waiting]);
    await vi.waitFor(() => expect(playlists.pending).toBe(false));
    expect(restore).not.toHaveBeenCalled();
    expect(await database.listPlaylistEntries(firstRoot, mix.id)).toEqual([]);
    expect(playlists.summaries.get(mix.id)?.count).toBe(0);
  });

  it("reads playlist counts and covers in bulk and resolves the first available track", async () => {
    const a = await database.createPlaylist(firstRoot, "A");
    const b = await database.createPlaylist(firstRoot, "B");
    const other = await database.createPlaylist(secondRoot, "C");
    for (const path of ["missing.mp3", "art.mp3", "art.mp3"])
      await database.addPlaylistEntry(firstRoot, a.id, trackId(firstRoot, path));
    await database.addPlaylistEntry(secondRoot, other.id, trackId(secondRoot, "other.mp3"));
    const detail = vi.spyOn(database, "listPlaylistEntries");
    const bulk = vi.spyOn(database, "playlistTrackIds");
    await selectRoot(firstRoot, [{ ...song("art.mp3"), artworkUrl: "blob:album" }]);
    expect(detail).not.toHaveBeenCalled();
    expect(bulk).toHaveBeenCalledTimes(1);
    expect(playlists.summaries.get(a.id)).toEqual({ count: 3, artwork: "blob:album" });
    expect(playlists.summaries.get(b.id)?.count).toBe(0);
    expect(playlists.summaries.has(other.id)).toBe(false);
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
