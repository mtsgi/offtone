import { navigate, openPanel, closePanel } from "./navigation";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createApp, nextTick, vaporInteropPlugin } from "vue";
import { createPinia, disposePinia } from "pinia";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { createMemoryHistory, createRouter } from "vue-router";
import ui from "@nuxt/ui/vue-plugin";
import App from "../App.vue";
import { trackId } from "../lib/catalog";
import { addFavorite, listFavorites, removeFavorite } from "../lib/favorites";
import { scanDirectory, type MusicDirectory, type Track } from "../lib/library";
import { loadDirectory, loadPlayback, saveDirectory } from "../lib/storage";
import { useFavoritesStore } from "../stores/favorites";
import { useLibraryStore } from "../stores/library";
import { usePlayerStore } from "../stores/player";

vi.mock("../lib/favorites", { spy: true });
vi.mock("../lib/library", async (original) => ({
  ...(await original<typeof import("../lib/library")>()),
  scanDirectory: vi.fn(),
}));
vi.mock("../lib/storage", async (original) => ({
  ...(await original<typeof import("../lib/storage")>()),
  loadDirectory: vi.fn(),
  saveDirectory: vi.fn(),
}));

function folder(): MusicDirectory {
  const directory = {
    name: "Music",
    isSameEntry: async (other: MusicDirectory) => other === directory,
    queryPermission: vi.fn().mockResolvedValue("granted"),
    requestPermission: vi.fn().mockResolvedValue("granted"),
  } as unknown as MusicDirectory;
  return directory;
}

function track(path: string): Track {
  return {
    name: path,
    path,
    handle: { getFile: async () => new File([], path) } as FileSystemFileHandle,
  };
}

let pinia: ReturnType<typeof createPinia>;
let library: ReturnType<typeof useLibraryStore>;
let player: ReturnType<typeof usePlayerStore>;
let favorites: ReturnType<typeof useFavoritesStore>;
let root: HTMLElement;
let app: ReturnType<typeof createApp> | undefined;
let originalFolder: MusicDirectory;
let otherFolder: MusicDirectory;
const picker = vi.fn<() => Promise<MusicDirectory>>();

function setupStores() {
  pinia = createPinia();
  library = useLibraryStore(pinia);
  player = usePlayerStore(pinia);
  favorites = useFavoritesStore(pinia);
}

function mount() {
  root = document.createElement("div");
  document.body.append(root);
  app = createApp(App)
    .use(vaporInteropPlugin)
    .use(pinia)
    .use(createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: {} }] }))
    .use(ui);
  app.mount(root);
}

async function openFolder(directory = originalFolder, paths = ["one.mp3", "two.mp3", "three.mp3"]) {
  picker.mockResolvedValueOnce(directory);
  vi.mocked(scanDirectory).mockResolvedValueOnce(paths.map(track));
  await library.selectFolder();
}

function button(label: string, within: ParentNode = root): HTMLButtonElement {
  const found = [...within.querySelectorAll("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button ${label}`);
  return found;
}

function tracksInList() {
  return [...root.querySelectorAll('[aria-label="曲一覧"] li .min-w-0 > .font-medium')].map(
    (item) => item.textContent,
  );
}

beforeEach(() => {
  history.replaceState({}, "", "/");
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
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
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, "paused", { configurable: true, value: false });
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn().mockReturnValue("blob:audio"),
      revokeObjectURL: vi.fn(),
    }),
  );
  originalFolder = folder();
  otherFolder = folder();
  vi.mocked(loadDirectory).mockResolvedValue(undefined);
  vi.mocked(saveDirectory).mockImplementation(async (directory) =>
    directory === originalFolder ? "original" : "other",
  );
  setupStores();
});

afterEach(async () => {
  app?.unmount();
  app = undefined;
  root?.remove();
  await player.flushPlayback();
  disposePinia(pinia);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("shares favorite state between the track menu, Now Playing, and the favorites screen", async () => {
  mount();
  await openFolder();
  await vi.waitFor(() => expect(favorites.loaded).toBe(true));
  await player.playAt(0);
  const { queue, order, currentId } = player;
  await navigate(root, "ライブラリ");
  const opener = button("「one」の操作");
  opener.focus();
  opener.click();
  await nextTick();
  const menu = await vi.waitFor(() => openPanel(root));
  const toggle = button("お気に入り", menu);
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  toggle.click();
  await vi.waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
  const menuClosed = new Promise<Event>((resolve) =>
    window.addEventListener("popstate", resolve, { once: true }),
  );
  closePanel(menu);
  await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  await menuClosed;

  root.querySelector<HTMLButtonElement>(".mini-player-track")!.click();
  await nextTick();
  const nowPlaying = root.querySelector<HTMLDialogElement>("dialog.now-playing")!;
  const nowPlayingToggle = button("お気に入り", nowPlaying);
  expect(nowPlayingToggle.getAttribute("aria-pressed")).toBe("true");
  nowPlayingToggle.click();
  await vi.waitFor(() => expect(nowPlayingToggle.getAttribute("aria-pressed")).toBe("false"));
  expect(player).toMatchObject({ queue, order, currentId, playing: true });
  button("再生中の画面を閉じる", nowPlaying).click();
  await vi.waitFor(() => expect(nowPlaying.open).toBe(false));

  await navigate(root, "ホーム");
  button("お気に入り").click();
  await nextTick();
  expect(document.activeElement?.id).toBe("home-title");
  expect(root.textContent).toContain("お気に入りはまだありません。");
});

it("closes the desktop menu when its favorite disappears and restores focus inside the list or to its heading", async () => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query === "(min-width: 1024px)" }),
  );
  mount();
  await openFolder();
  await vi.waitFor(() => expect(favorites.loaded).toBe(true));
  for (const track of player.tracks.slice(0, 2)) await favorites.toggle(track);
  await player.playAt(0);
  const { currentId, queue } = player;
  button("お気に入り").click();
  await nextTick();
  for (const label of ["「one」の操作", "「two」の操作"]) {
    const anchor = button(label);
    anchor.focus();
    anchor.click();
    const checkbox = await vi.waitFor(() => {
      const item = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]');
      expect(item?.getAttribute("aria-checked")).toBe("true");
      return item!;
    });
    const popped = new Promise<void>((resolve) =>
      window.addEventListener("popstate", () => resolve(), { once: true }),
    );
    checkbox.click();
    await vi.waitFor(() => {
      expect(anchor.isConnected).toBe(false);
      expect(document.querySelector('[role="menu"]')).toBeNull();
      const fallback =
        root.querySelector('[aria-label="「two」の操作"]') ?? root.querySelector("#home-title");
      expect(document.activeElement).toBe(fallback);
    });
    await popped;
  }
  expect(player.currentId).toBe(currentId);
  expect(player.queue).toBe(queue);
  history.back();
  await vi.waitFor(() => expect(root.querySelector("#home-title")?.textContent).toBe("ホーム"));
});

it("reports load and save failures and can retry without changing the saved state prematurely", async () => {
  vi.mocked(listFavorites).mockRejectedValueOnce(new Error("read failed"));
  vi.mocked(addFavorite).mockRejectedValueOnce(new Error("write failed"));
  mount();
  await openFolder();
  await vi.waitFor(() => expect(favorites.loadError).toBe(true));
  await navigate(root, "ライブラリ");
  button("「one」の操作").click();
  await nextTick();
  const menu = await vi.waitFor(() => openPanel(root));
  const toggle = button("お気に入り", menu);
  expect(toggle.getAttribute("aria-disabled")).toBe("true");
  expect(menu.querySelector('[role="alert"]')?.textContent).toContain("読み込めませんでした");
  button("再読み込み", menu).click();
  await vi.waitFor(() => expect(toggle.getAttribute("aria-disabled")).toBe("false"));

  toggle.click();
  toggle.click();
  await vi.waitFor(() =>
    expect(menu.querySelector('[role="alert"]')?.textContent).toContain("更新できませんでした"),
  );
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(addFavorite).toHaveBeenCalledTimes(1);
  toggle.click();
  toggle.click();
  await vi.waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
  expect(addFavorite).toHaveBeenCalledTimes(2);
  expect(await listFavorites("original")).toHaveLength(1);

  vi.mocked(removeFavorite).mockRejectedValueOnce(new Error("delete failed"));
  toggle.click();
  await vi.waitFor(() => expect(favorites.statusFor(player.tracks[0]!).failed).toBe(true));
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  toggle.click();
  await vi.waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("false"));
  expect(await listFavorites("original")).toEqual([]);
});

it("retains missing references across rescans and a restart with permission recovery", async () => {
  await openFolder();
  await vi.waitFor(() => expect(favorites.loaded).toBe(true));
  const original = player.tracks[0]!;
  await favorites.toggle(original);
  vi.mocked(scanDirectory).mockResolvedValueOnce([track("two.mp3")]);
  await library.refresh();
  expect(favorites.tracks).toEqual([]);
  expect(favorites.missingCount).toBe(1);
  const queue = player.queue;
  await favorites.playAll();
  expect(player.queue).toBe(queue);
  expect(await listFavorites("original")).toMatchObject([{ trackId: original.id }]);

  await openFolder(otherFolder);
  await vi.waitFor(() => expect(favorites.loaded).toBe(true));
  expect(favorites.statusFor(player.tracks[0]!).saved).toBe(false);
  expect(favorites.statusFor(original).available).toBe(false);
  await favorites.toggle(original);
  expect(await listFavorites("other")).toEqual([]);

  await player.flushPlayback();
  disposePinia(pinia);
  setupStores();
  vi.mocked(loadDirectory).mockResolvedValueOnce(originalFolder);
  vi.spyOn(originalFolder, "queryPermission").mockResolvedValueOnce("prompt");
  await library.restore();
  expect(library.needsPermission).toBe(true);
  expect(favorites.tracks).toEqual([]);
  vi.mocked(scanDirectory).mockResolvedValueOnce([track("one.mp3")]);
  await library.restorePermission();
  await vi.waitFor(() => expect(favorites.tracks).toEqual([player.tracks[0]]));
  expect(favorites.missingCount).toBe(0);
  expect(player.tracks[0]).not.toBe(original);
});

it("waits for a previous visit's write when returning to a root and rejects unregistered tracks", async () => {
  vi.mocked(saveDirectory).mockRejectedValueOnce(new Error("folder not saved"));
  await openFolder();
  await favorites.toggle(player.tracks[0]!);
  expect(library.rootId).toBeUndefined();
  expect(addFavorite).not.toHaveBeenCalled();

  await openFolder();
  await vi.waitFor(() => expect(favorites.loaded).toBe(true));
  let finishWrite!: () => void;
  const pending = new Promise<void>((resolve) => (finishWrite = resolve));
  const persistence = await vi.importActual<typeof import("../lib/favorites")>("../lib/favorites");
  vi.mocked(addFavorite).mockImplementationOnce(async (rootId, id) => {
    await pending;
    return persistence.addFavorite(rootId, id);
  });
  const write = favorites.toggle(player.tracks[0]!);
  await openFolder(otherFolder);
  await vi.waitFor(() => expect(favorites.loaded).toBe(true));
  expect(favorites.tracks).toEqual([]);
  await openFolder();
  expect(favorites.loading).toBe(true);
  finishWrite();
  await write;
  await vi.waitFor(() => expect(favorites.tracks).toEqual([player.tracks[0]]));
});

it("plays only matching favorites, leaves an empty search untouched, and persists the replacement queue", async () => {
  mount();
  await openFolder();
  const firstId = trackId("original", "one.mp3");

  await vi.waitFor(() => expect(favorites.loaded).toBe(true));
  const date = vi.spyOn(Date, "now").mockReturnValue(10);
  await favorites.toggle(player.tracks[0]!);
  date.mockReturnValue(20);
  await favorites.toggle(player.tracks[1]!);
  date.mockRestore();
  await nextTick();
  button("お気に入り").click();
  await nextTick();
  expect(tracksInList()).toEqual(["two", "one"]);

  const queue = player.queue;
  (button("「one」の操作").previousElementSibling as HTMLButtonElement).click();
  await vi.waitFor(() => expect(player.current?.id).toBe(firstId));
  expect(player.queue).toBe(queue);
  player.setShuffle(true);
  player.setRepeat("one");
  const search = root.querySelector<HTMLInputElement>("#favorite-search")!;
  search.value = "one";
  search.dispatchEvent(new Event("input"));
  await nextTick();
  expect(tracksInList()).toEqual(["one"]);
  button("再生方法").click();
  const help = await vi.waitFor(() => openPanel(root));
  expect(help.textContent).toContain("シャッフルを解除します。");
  expect(help.textContent).toContain("1曲リピートを解除します。");
  closePanel(help);
  button("検索結果を再生").click();
  await vi.waitFor(() => expect(player.queue.map((entry) => entry.track.id)).toEqual([firstId]));
  expect(player.shuffle).toBe(false);
  expect(player.repeat).toBe("off");
  search.value = "absent";
  search.dispatchEvent(new Event("input"));
  await nextTick();
  expect(button("検索結果を再生").disabled).toBe(true);
  expect(player.queue.map((entry) => entry.track.id)).toEqual([firstId]);
  await player.flushPlayback();
  expect(await loadPlayback("original")).toMatchObject({
    queue: [firstId],
    shuffle: false,
    repeat: "off",
  });
  player.setRepeat("all");
  await favorites.playAll();
  expect(player.queue.map((entry) => entry.track.id)).toEqual([
    trackId("original", "two.mp3"),
    firstId,
  ]);
  expect(player.repeat).toBe("all");
});
