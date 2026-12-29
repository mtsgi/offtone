import { deferred } from "./deferred";
import { navigate, openPanel, tab } from "./navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createApp, nextTick, vaporInteropPlugin } from "vue";
import { IDBFactory } from "fake-indexeddb";
import { useSettingsStore } from "../stores/settings";
import { createPinia } from "pinia";
import ui from "@nuxt/ui/vue-plugin";
import { createRouter, createMemoryHistory } from "vue-router";
import App from "../App.vue";
import { usePlayerStore } from "../stores/player";
import { useLibraryStore } from "../stores/library";
import { createNowPlayingHistory } from "../lib/now-playing-history";
import type { Track } from "../lib/library";
import type { Artwork } from "../lib/artwork-size";
import { MetadataWorker } from "../lib/metadata-worker";
import { loadEqualizer } from "../lib/equalizer";
import * as localLyrics from "../lib/local-lyrics";
import type { Lyrics } from "../lib/lyrics";

function track(name: string): Track {
  return {
    name,
    path: name,
    handle: { getFile: async () => new File(["audio"], name) } as FileSystemFileHandle,
  };
}
let root: HTMLElement;
let app: ReturnType<typeof createApp>;
let mounted: boolean;
let player: ReturnType<typeof usePlayerStore>;
let audio: HTMLAudioElement;
let created: ReturnType<typeof vi.fn>;
let createUrl: ReturnType<typeof vi.fn>;
let revokeUrl: ReturnType<typeof vi.fn>;
let systemScheme: EventTarget;
let systemDark: boolean;
let motionScheme: EventTarget;
let reducedMotion: boolean;
function button(label: string, within: ParentNode = root) {
  const found = within.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}
function miniPlayerButton() {
  return root.querySelector<HTMLButtonElement>(".mini-player-track")!;
}
async function tick() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}
beforeEach(() => {
  history.replaceState({}, "", "/");
  localStorage.clear();
  systemDark = false;
  systemScheme = new EventTarget();
  Object.defineProperty(systemScheme, "matches", { get: () => systemDark });
  reducedMotion = false;
  motionScheme = new EventTarget();
  Object.defineProperty(motionScheme, "matches", { get: () => reducedMotion });
  vi.stubGlobal("matchMedia", (query: string) =>
    query === "(prefers-reduced-motion: reduce)" ? motionScheme : systemScheme,
  );
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, "paused", { configurable: true, value: true });
    this.dispatchEvent(new Event("pause"));
  });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, "paused", { configurable: true, value: false });
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
  created = vi.fn(function () {
    audio = document.createElement("audio");
    return audio;
  });
  vi.stubGlobal("Audio", created);
  createUrl = vi.fn().mockReturnValue("blob:audio");
  URL.createObjectURL = createUrl as typeof URL.createObjectURL;
  revokeUrl = vi.fn();
  URL.revokeObjectURL = revokeUrl as typeof URL.revokeObjectURL;
  root = document.createElement("div");
  document.body.append(root);
  const pinia = createPinia();
  app = createApp(App)
    .use(vaporInteropPlugin)
    .use(pinia)
    .use(createRouter({ history: createMemoryHistory(), routes: [] }))
    .use(ui);
  app.mount(root);
  mounted = true;
  player = usePlayerStore(pinia);
});
afterEach(() => {
  if (mounted) app.unmount();
  player.$dispose();
  root.remove();
  document.documentElement.classList.remove("dark");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function lyricsPane() {
  const section = root.querySelector<HTMLElement>("#now-playing-lyrics");
  if (!section) throw new Error("Missing lyrics mode");
  return section;
}

describe("Now Playing", () => {
  it("loads lyrics on demand, follows playback, seeks while paused and restores focus on Back", async () => {
    const read = vi.spyOn(localLyrics, "readLocalLyrics").mockResolvedValue({
      kind: "synced",
      lines: [
        { time: 1, text: "最初の行" },
        { time: 42, text: "次の行" },
      ],
    });
    player.setTracks([track("first.mp3")]);
    await player.playAt(0);
    miniPlayerButton().click();
    await tick();
    const opener = [...root.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "歌詞",
    )!;
    expect(read).not.toHaveBeenCalled();
    const nowPlayingEntry = history.state;
    const seekBar = root.querySelector('dialog input[aria-label="再生位置"]');
    opener.click();
    await vi.waitFor(() => expect(lyricsPane().textContent).toContain("次の行"));
    const panel = lyricsPane();
    expect(opener.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector('dialog input[aria-label="再生位置"]')).toBe(seekBar);
    expect(root.querySelectorAll('dialog, [role="dialog"]')).toHaveLength(1);
    expect(panel.textContent).not.toMatch(/0:01|0:42/);
    expect(panel.textContent).not.toContain("現在行に戻る");
    Object.defineProperty(audio, "duration", { configurable: true, value: 100 });
    audio.currentTime = 2;
    audio.dispatchEvent(new Event("timeupdate"));
    await tick();
    expect(panel.querySelector('[aria-current="time"]')?.textContent).toContain("最初の行");
    await player.toggle();
    const next = [...panel.querySelectorAll<HTMLButtonElement>("ol button")].find((line) =>
      line.textContent?.includes("次の行"),
    )!;
    next.click();
    await tick();
    expect(player).toMatchObject({ currentTime: 42, playing: false });
    expect(panel.querySelector('[aria-current="time"]')).toBe(next);
    expect(read).toHaveBeenCalledOnce();

    panel.querySelector('[aria-label="歌詞本文"]')!.dispatchEvent(new WheelEvent("wheel"));
    await tick();
    const resume = [...panel.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "現在行に戻る",
    )!;
    resume.click();
    await tick();
    expect(panel.textContent).not.toContain("現在行に戻る");
    expect(document.activeElement).toBe(panel.querySelector('[aria-label="歌詞本文"]'));

    const queue = [...root.querySelectorAll<HTMLButtonElement>("dialog button")].find((item) =>
      item.textContent?.includes("キュー ("),
    )!;
    queue.click();
    const queuePanel = await vi.waitFor(() => openPanel(root));
    expect(queuePanel.textContent).toContain("再生キュー");
    history.back();
    await vi.waitFor(() => expect(queuePanel.isConnected).toBe(false));
    await vi.waitFor(() => expect(document.activeElement).toBe(queue));
    expect(lyricsPane()).toBe(panel);

    history.back();
    await vi.waitFor(() => expect(panel.isConnected).toBe(false));
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
    expect(history.state).toEqual(nowPlayingEntry);
    expect(root.querySelector("dialog")?.open).toBe(true);
    opener.click();
    await vi.waitFor(lyricsPane);
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(history.state).toEqual(nowPlayingEntry));
    expect(root.querySelector("dialog")?.open).toBe(true);
  });

  it("discards in-flight lyrics on track, root and permission changes and when closed", async () => {
    const library = useLibraryStore();
    let permission: PermissionState = "granted";
    const directory = () =>
      ({ queryPermission: vi.fn(async () => permission) }) as unknown as NonNullable<
        typeof library.directory
      >;
    library.directory = directory();
    const songOne = deferred<Lyrics>();
    const oldRoot = deferred<Lyrics>();
    const closing = deferred<Lyrics>();
    const read = vi
      .spyOn(localLyrics, "readLocalLyrics")
      .mockReturnValueOnce(songOne.promise)
      .mockReturnValueOnce(oldRoot.promise)
      .mockResolvedValueOnce({ kind: "plain", text: "新しいフォルダーの歌詞" })
      .mockReturnValueOnce(closing.promise)
      .mockResolvedValue(undefined);
    player.setTracks([track("first.mp3"), track("second.mp3")]);
    await player.playAt(0);
    miniPlayerButton().click();
    await tick();
    const opener = [...root.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "歌詞",
    )!;
    opener.click();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    expect(lyricsPane().textContent).toContain("読み込んでいます");
    const transport = button("一時停止", root.querySelector("dialog")!);
    await player.playAt(1);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    library.directory = directory();
    await vi.waitFor(() => expect(lyricsPane().textContent).toContain("新しいフォルダーの歌詞"));
    oldRoot.resolve({ kind: "plain", text: "古いフォルダーの歌詞" });
    songOne.resolve({ kind: "plain", text: "前の曲の歌詞" });
    await tick();
    expect(lyricsPane().textContent).toContain("新しいフォルダーの歌詞");
    expect(root.textContent).not.toMatch(/古いフォルダーの歌詞|前の曲の歌詞/);
    expect(read.mock.calls.slice(0, 2).every(([, , signal]) => signal.aborted)).toBe(true);

    permission = "denied";
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(lyricsPane().textContent).toContain("読み取り権限"));
    expect(root.textContent).not.toContain("新しいフォルダーの歌詞");
    permission = "granted";
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    opener.click();
    await vi.waitFor(() => expect(read.mock.calls[3]?.[2].aborted).toBe(true));
    closing.resolve({ kind: "plain", text: "閉じた歌詞" });
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
    opener.click();
    await vi.waitFor(() => expect(lyricsPane().textContent).toContain("見つかりませんでした"));
    expect(root.textContent).not.toContain("閉じた歌詞");
    expect(button("一時停止", root.querySelector("dialog")!)).toBe(transport);
    opener.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
    read.mockRejectedValueOnce(new Error("Unreadable lyrics"));
    opener.click();
    await vi.waitFor(() => expect(lyricsPane().textContent).toContain("読み込めませんでした"));
    expect(button("一時停止", root.querySelector("dialog")!)).toBe(transport);
    app.unmount();
    mounted = false;
    expect(document.body.style.overflow).toBe("");
  });

  it("applies system and fixed themes to the open settings and dialog without changing playback or history", async () => {
    const settings = useSettingsStore();
    await settings.restore();
    expect(settings.theme).toBe("system");
    const html = document.documentElement;
    const changeSystem = (dark: boolean) => {
      systemDark = dark;
      systemScheme.dispatchEvent(new Event("change"));
    };
    expect(html.classList.contains("dark")).toBe(false);
    changeSystem(true);
    expect(html.classList.contains("dark")).toBe(true);
    changeSystem(false);
    expect(html.classList.contains("dark")).toBe(false);

    player.setTracks([track("first.mp3")]);
    await player.playAt(0);
    const { current, queue, order } = player;
    const source = audio.src;
    button("設定を開く").click();
    await tick();
    const settingsMain = root.querySelector("main[aria-labelledby='settings-title']")!;
    const option = (theme: string) =>
      settingsMain.querySelector<HTMLInputElement>(`input[name="theme"][value="${theme}"]`)!;
    const settingEntry = history.state;
    expect(option("system").checked).toBe(true);
    option("dark").click();
    await tick();
    expect(html.classList.contains("dark")).toBe(true);
    expect(option("dark").checked).toBe(true);
    expect(history.state).toEqual(settingEntry);
    changeSystem(true);
    changeSystem(false);
    expect(html.classList.contains("dark")).toBe(true);

    option("light").click();
    await tick();
    expect(html.classList.contains("dark")).toBe(false);
    changeSystem(true);
    expect(html.classList.contains("dark")).toBe(false);
    miniPlayerButton().click();
    await tick();
    const dialog = root.querySelector("dialog")!;
    const dialogEntry = history.state;
    const historyLength = history.length;
    expect(dialog.open).toBe(true);
    await settings.setTheme("system");
    await tick();
    expect(html.classList.contains("dark")).toBe(true);
    expect(option("system").checked).toBe(true);
    expect(html.contains(dialog)).toBe(true);
    expect(root.querySelector("dialog")).toBe(dialog);
    expect(dialog.open).toBe(true);
    expect(history.state).toEqual(dialogEntry);
    expect(history.length).toBe(historyLength);
    expect(player.current).toBe(current);
    expect(player.queue).toBe(queue);
    expect(player.order).toBe(order);
    expect(player.playing).toBe(true);
    expect(audio.src).toBe(source);
    expect(created).toHaveBeenCalledTimes(1);
    expect(createUrl).toHaveBeenCalledTimes(1);
  });

  it("keeps the live player and library mounted through settings, mode changes and Android Back", async () => {
    const library = useLibraryStore();
    const settings = useSettingsStore();
    await settings.restore();
    const a = track("mix/a.mp3");
    const b = track("mix/b.mp3");
    a.metadata = { title: "First", album: "Mix", artist: "A" };
    b.metadata = { title: "Second", album: "Mix", artist: "B" };
    player.setTracks([a, b]);
    await player.playAt(0);
    player.setShuffle(true);
    player.setRepeat("all");
    Object.defineProperty(audio, "duration", { configurable: true, value: 100 });
    audio.currentTime = 25;
    audio.dispatchEvent(new Event("timeupdate"));
    await tick();
    const reset = vi.spyOn(player, "setTracks");
    const analyze = vi.spyOn(library, "analyze");
    const scan = vi.spyOn(library, "refresh");
    const file = vi.spyOn(a.handle, "getFile");
    const source = audio.src;
    const queue = player.queue;
    const order = player.order;
    const current = player.current;
    await navigate(root, "ライブラリ");
    const libraryMain = root.querySelector("main")!;
    const miniPlayer = root.querySelector("footer")!;
    const search = root.querySelector<HTMLInputElement>("#library-search")!;
    tab(root, "アルバム").focus();
    await tick();
    root.querySelector<HTMLButtonElement>("[data-library-group]")!.click();
    await tick();
    button("設定を開く").focus();
    button("設定を開く").click();
    await tick();
    expect(root.querySelector("main")).toBe(libraryMain);
    expect(libraryMain.closest("[hidden]")).not.toBeNull();
    expect(root.querySelector("footer")).toBe(miniPlayer);
    expect(document.activeElement?.id).toBe("settings-title");
    expect(root.querySelector<HTMLInputElement>('input[value="metadata"]')!.checked).toBe(true);
    root.querySelector<HTMLInputElement>('input[value="folder"]')!.click();
    await vi.waitFor(() => expect(settings.saving).toBe(false));
    await tick();
    expect(settings.albumGrouping).toBe("folder");
    expect(player.current).toBe(current);
    expect(player.queue).toBe(queue);
    expect(player.order).toBe(order);
    expect(player.playing).toBe(true);
    expect(player.currentTime).toBe(25);
    expect(player.shuffle).toBe(true);
    expect(player.repeat).toBe("all");
    expect(audio.src).toBe(source);
    expect(created).toHaveBeenCalledTimes(1);
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(reset).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    expect(file).not.toHaveBeenCalled();
    miniPlayerButton().focus();
    miniPlayerButton().click();
    await tick();
    expect(root.querySelector("dialog")!.open).toBe(true);
    history.back(); // Android Back dismisses only Now Playing
    await vi.waitFor(() => expect(root.querySelector("dialog")!.open).toBe(false));
    expect(root.querySelector("#settings-title")).not.toBeNull();
    expect(document.activeElement).toBe(miniPlayerButton());
    history.back(); // next Back returns to the existing library
    await vi.waitFor(() => expect(root.querySelector("#settings-title")).toBeNull());
    await tick();
    expect(document.activeElement).toBe(button("設定を開く"));
    expect(libraryMain.closest("[hidden]")).toBeNull();
    expect(root.querySelector("#library-search")).toBe(search);
    expect(root.textContent).not.toContain("一覧に戻る"); // obsolete metadata album key
    expect(root.textContent).toContain("Various Artists");
    expect(player.queue).toBe(queue);
    expect(player.playing).toBe(true);
    expect(createUrl).toHaveBeenCalledTimes(1);
  });
  it("returns with the settings back button and shows a retry after a failed save", async () => {
    const settings = useSettingsStore();
    await settings.restore();
    button("設定を開く").click();
    await tick();
    vi.stubGlobal("indexedDB", undefined);
    root.querySelector<HTMLInputElement>('input[value="folder"]')!.click();
    await vi.waitFor(() => expect(settings.saveFailed).toBe(true));
    await tick();
    expect(root.textContent).toContain("今回のみ有効");
    const retry = [...root.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("保存を再試行"),
    )!;
    vi.stubGlobal("indexedDB", new IDBFactory());
    retry.click();
    await vi.waitFor(() => expect(settings.status).toBe("設定を保存しました。"));
    const back = [...root.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "戻る",
    )!;
    back.click();
    await vi.waitFor(() => expect(history.state.__offtoneView).toBeUndefined());
    await tick();
    expect(root.querySelector("#settings-title")).toBeNull();
    expect(document.activeElement).toBe(button("設定を開く"));
  });
  it("labels the folder count as the total when the track list is filtered", async () => {
    const library = useLibraryStore();
    await navigate(root, "ライブラリ");
    library.folderName = "Music";
    player.setTracks([track("first.mp3"), track("second.mp3")]);
    await tick();
    const search = root.querySelector<HTMLInputElement>("#library-search")!;
    search.value = "second";
    search.dispatchEvent(new Event("input"));
    await tick();
    expect(root.textContent).toMatch(/Music\s+· 全 2 曲/);
    expect(root.querySelectorAll('[aria-label="曲一覧"] li')).toHaveLength(1);
    expect(root.querySelector('[aria-label="曲一覧"]')?.textContent).toContain("second");
  });
  it("announces analysis lifecycle without announcing each progress update", async () => {
    const library = useLibraryStore();
    await navigate(root, "ライブラリ");
    const status = root.querySelector('[role="status"][aria-label="タグ解析の状態"]')!;
    expect(status.textContent?.trim()).toBe("");
    library.analysis = { active: true, done: 0, total: 3 };
    await tick();
    expect(status.textContent).toContain("タグ解析を開始しました");
    const onMutation = vi.fn();
    const observer = new MutationObserver(onMutation);
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    library.analysis = { active: true, done: 1, total: 3 };
    await tick();
    expect(observer.takeRecords()).toHaveLength(0);
    expect(onMutation).not.toHaveBeenCalled();
    expect(root.textContent).toContain("タグを解析中 1 / 3");
    library.analysis = { active: false, done: 3, total: 3 };
    await tick();
    expect(status.textContent).toContain("タグ解析が終了しました");
    library.analysis = { active: true, done: 0, total: 3 };
    library.analysisCancelled = false;
    await tick();
    library.analysis = { active: false, done: 1, total: 3 };
    library.analysisCancelled = true;
    await tick();
    expect(status.textContent).toContain("タグ解析をキャンセルしました");
    observer.disconnect();
  });
  it("restores scrolling when the app is unmounted while the dialog is open", async () => {
    player.setTracks([track("first.mp3")]);
    await player.playAt(0);
    miniPlayerButton().click();
    await tick();
    expect(document.body.style.overflow).toBe("hidden");
    app.unmount();
    mounted = false;
    expect(document.body.style.overflow).toBe("");
  });

  it("exposes the current title and playback position without announcing every time update", async () => {
    expect(root.querySelector("footer")).toBeNull();
    player.setTracks([track("first.mp3"), track("second.mp3")]);
    await player.playAt(0);
    const footer = root.querySelector("footer")!;
    const title = footer.querySelector('[aria-live="polite"]')!;
    const progress = footer.querySelector('[role="progressbar"]')!;
    const opener = miniPlayerButton();
    expect(title.textContent).toContain("first");
    expect(opener.textContent).toContain("再生中の画面を開く");
    expect(progress.getAttribute("aria-valuetext")).toBe("再生時間は不明です");
    expect(progress.hasAttribute("aria-valuenow")).toBe(false);
    expect(progress.closest("[aria-live]")).toBeNull();
    Object.defineProperty(audio!, "duration", { configurable: true, value: 100 });
    audio!.currentTime = 25;
    audio!.dispatchEvent(new Event("timeupdate"));
    await tick();
    expect(title.textContent).toContain("first");
    expect(progress.getAttribute("aria-valuenow")).toBe("25");
    expect(progress.getAttribute("aria-valuemax")).toBe("100");
    expect(progress.getAttribute("aria-valuetext")).toBe("0:25 / 1:40");

    player.updateTrackMetadata(player.current!, { title: "Tagged", artist: "Artist" });
    await tick();
    expect(title.textContent).toContain("Tagged");
    expect(opener.textContent).toContain("Artist");
    await player.playAt(1);
    await tick();
    expect(title.textContent).toContain("second");
  });

  it("hides transport until selection, keeps it paused and hides it after queue removal", async () => {
    player.setTracks([track("first.mp3")]);
    await tick();
    expect(root.querySelector("footer")).toBeNull();
    await player.playAt(0);
    await player.toggle();
    await tick();
    expect(root.querySelector("footer")).not.toBeNull();
    player.removeFromQueue(player.currentId!);
    await vi.waitFor(() => expect(root.querySelector("footer")).toBeNull());
  });

  it("opens and closes with focus restoration without replacing playback or queue", async () => {
    player.setTracks([track("first.mp3"), track("second.mp3")]);
    await player.playAt(0);
    Object.defineProperty(audio!, "duration", { configurable: true, value: 100 });
    audio!.currentTime = 25;
    audio!.dispatchEvent(new Event("timeupdate"));
    const queue = player.queue;
    const id = player.currentId;
    const source = audio!.src;
    const opener = miniPlayerButton();
    opener.focus();
    opener.click();
    await tick();
    const dialog = root.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(button("再生中の画面を閉じる"));
    expect(document.body.style.overflow).toBe("hidden");
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    await tick();
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe("");
    expect(player.playing).toBe(true);
    expect(player.currentTime).toBe(25);
    expect(player.currentId).toBe(id);
    expect(player.queue).toBe(queue);
    expect(audio!.src).toBe(source);
    expect(created).toHaveBeenCalledTimes(1);
  });
  it("returns to an open album detail after the Now Playing dialog closes", async () => {
    const tagged = track("album.mp3");
    tagged.metadata = { title: "Album song", album: "Album name", artist: "Artist" };
    player.setTracks([tagged]);
    await player.playAt(0);
    await tick();
    await navigate(root, "ライブラリ");
    tab(root, "アルバム").focus();
    await tick();
    const albumButton = [...root.querySelectorAll<HTMLButtonElement>("[data-library-group]")][0]!;
    albumButton.click();
    await tick();
    expect(root.textContent).toContain("一覧に戻る");
    const source = audio.src;
    const queue = player.queue;
    miniPlayerButton().click();
    await tick();
    root.querySelector("dialog")!.dispatchEvent(new Event("cancel", { cancelable: true }));
    await tick();
    expect(root.textContent).toContain("一覧に戻る");
    expect(player.queue).toBe(queue);
    expect(audio.src).toBe(source);
    expect(created).toHaveBeenCalledTimes(1);
  });
  it("opens the queue on top of Now Playing and returns to the queue button without changing audio", async () => {
    player.setTracks([track("first.mp3"), track("second.mp3")]);
    await player.playAt(0);
    player.updateTrackMetadata(player.current!, { title: "First song", artist: "Artist" });
    const { queue, currentId } = player;
    const src = audio!.src;
    miniPlayerButton().click();
    await tick();
    const trigger = [...root.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("キュー ("),
    )!;
    trigger.click();
    const panel = await vi.waitFor(() => openPanel(root));
    expect(panel.closest("dialog.now-playing")).toBe(root.querySelector("dialog.now-playing"));
    expect(panel.querySelector('[aria-current="true"]')?.textContent).toContain("First song");
    expect(panel.textContent).toContain("Artist");
    history.back();
    await vi.waitFor(() =>
      expect(root.querySelector('[role="dialog"][data-state="open"]')).toBeNull(),
    );
    expect(root.querySelector("dialog")?.open).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(player.currentId).toBe(currentId);
    expect(player.queue).toBe(queue);
    expect(audio!.src).toBe(src);
  });

  it("edits and saves an EQ curve in its own layer without changing playback or the sleep timer", async () => {
    player.setTracks([track("first.mp3")]);
    await player.playAt(0);
    player.setSleepTimer("track-end");
    const { queue, currentId, sleepTimer } = player;
    miniPlayerButton().click();
    await tick();

    const dialog = root.querySelector<HTMLDialogElement>("dialog.now-playing")!;
    const trigger = [...dialog.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === "イコライザー",
    )!;
    trigger.click();
    const panel = await vi.waitFor(() => openPanel(dialog));
    const select = panel.querySelector<HTMLSelectElement>("select")!;
    const sliders = [...panel.querySelectorAll<HTMLInputElement>('input[type="range"]')];
    expect(sliders).toHaveLength(11);
    expect(button("イコライザーを有効にする", panel).getAttribute("aria-pressed")).toBe("false");
    select.value = "bass";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await tick();
    expect(sliders[1]!.value).toBe("6");
    sliders[1]!.value = "8";
    sliders[1]!.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    expect(select.value).toBe("custom");
    expect(loadEqualizer()).toMatchObject({
      enabled: false,
      preset: "custom",
      customBands: [8, 5, 4, 2, 0, 0, 0, 0, 0, 0],
    });

    history.back();
    await vi.waitFor(() =>
      expect(dialog.querySelector('[role="dialog"][data-state="open"]')).toBeNull(),
    );
    expect(document.activeElement).toBe(trigger);
    expect(dialog.open).toBe(true);
    expect(player.queue).toBe(queue);
    expect(player).toMatchObject({ currentId, sleepTimer, playing: true });
    expect(created).toHaveBeenCalledOnce();
    expect(createUrl).toHaveBeenCalledOnce();
  });

  it("edits the sleep timer in its own layer and preserves it when Back discards a draft", async () => {
    const start = Date.UTC(2026, 0, 1);
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    player.setTracks([track("first.mp3")]);
    await player.playAt(0);
    await player.toggle();
    miniPlayerButton().click();
    await tick();

    const dialog = root.querySelector<HTMLDialogElement>("dialog.now-playing")!;
    const trigger = [...dialog.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("スリープタイマー"),
    )!;
    const panelOpen = () => dialog.querySelector('[role="dialog"][data-state="open"]');
    const closed = () => vi.waitFor(() => expect(panelOpen()).toBeNull());
    const show = async () => {
      trigger.click();
      return vi.waitFor(() => openPanel(dialog));
    };
    const choose = async (panel: HTMLElement, value: string) => {
      panel.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!.click();
      await tick();
    };

    let panel = await show();
    const apply = () => panel.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(apply().disabled).toBe(true);
    await choose(panel, "15");
    expect(player.sleepTimer).toBeNull();
    apply().click();
    await closed();
    expect(trigger.textContent).toContain("残り 15:00");
    expect(player.playing).toBe(false);
    expect(player.sleepTimer).toEqual({ mode: "duration", deadline: start + 900_000 });
    clock.mockReturnValue(start + 1000);
    await vi.waitFor(() => expect(trigger.textContent).toContain("残り 14:59"), { timeout: 1800 });

    panel = await show();
    await choose(panel, "track-end");
    history.back();
    await closed();
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(player.sleepTimer).toEqual({ mode: "duration", deadline: start + 900_000 });

    panel = await show();
    await choose(panel, "custom");
    const custom = panel.querySelector<HTMLInputElement>("#sleep-timer-minutes")!;
    const enter = async (value: string) => {
      custom.value = value;
      custom.dispatchEvent(new Event("input", { bubbles: true }));
      await tick();
    };
    expect(apply().disabled).toBe(true);
    await enter("181");
    expect(apply().disabled).toBe(true);
    await enter("1.5");
    expect(apply().disabled).toBe(true);
    await enter("10");
    expect(apply().disabled).toBe(false);
    apply().click();
    await closed();
    expect(trigger.textContent).toContain("残り 10:00");
    expect(player.sleepTimer).toEqual({ mode: "duration", deadline: start + 601_000 });

    panel = await show();
    await choose(panel, "track-end");
    apply().click();
    await closed();
    expect(trigger.textContent).toContain("曲終了時に停止");
    panel = await show();
    [...panel.querySelectorAll("button")]
      .find((el) => el.textContent?.trim() === "タイマーを解除")!
      .click();
    await closed();
    expect(player.sleepTimer).toBeNull();
    expect(trigger.textContent?.trim()).toBe("スリープタイマー");
    expect(player.playing).toBe(false);
    expect(createUrl).toHaveBeenCalledOnce();
  });

  it("reveals decoded artwork for the current track and releases pending URLs on close", async () => {
    let width = 300;
    vi.stubGlobal("devicePixelRatio", 2);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, width, width),
    );
    const artwork = (width: number) => ({
      blob: new Blob([String(width)], { type: "image/webp" }),
      width,
      height: width,
    });
    const first = deferred<Artwork>();
    const second = deferred<Artwork>();
    const resized = deferred<Artwork>();
    const read = vi
      .spyOn(MetadataWorker.prototype, "readArtwork")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(resized.promise);
    let nextUrl = 0;
    createUrl.mockImplementation((blob: Blob) =>
      blob instanceof File ? "blob:audio" : `blob:detail-${++nextUrl}`,
    );
    const details = () => root.querySelectorAll<HTMLImageElement>(".now-playing-art-detail");

    player.setTracks([track("first.mp3"), track("second.mp3")]);
    await player.playAt(0);
    player.updateTrackMetadata(player.tracks[0]!, {}, "blob:thumbnail-first");
    player.updateTrackMetadata(player.tracks[1]!, {}, "blob:thumbnail-second");
    await tick();
    expect(read).not.toHaveBeenCalled();

    miniPlayerButton().click();
    await vi.waitFor(() => expect(read).toHaveBeenCalledWith(expect.any(File), 768));
    expect(root.querySelector("dialog img")?.getAttribute("src")).toBe("blob:thumbnail-first");
    first.resolve(artwork(768));
    await vi.waitFor(() => expect(details()).toHaveLength(1));
    const firstImage = details()[0]!;
    expect(firstImage.hasAttribute("data-ready")).toBe(false);
    const staleDecode = deferred<void>();
    Object.defineProperty(firstImage, "decode", { value: () => staleDecode.promise });
    firstImage.dispatchEvent(new Event("load"));

    await player.playAt(1);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    staleDecode.resolve();
    await tick();
    expect(details()).toHaveLength(0);
    expect(revokeUrl).toHaveBeenCalledWith("blob:detail-1");
    expect(root.querySelector("dialog img")?.getAttribute("src")).toBe("blob:thumbnail-second");

    second.resolve(artwork(768));
    await vi.waitFor(() => expect(details()).toHaveLength(1));
    const secondImage = details()[0]!;
    const decode = deferred<void>();
    Object.defineProperty(secondImage, "decode", { value: () => decode.promise });
    secondImage.dispatchEvent(new Event("load"));
    await tick();
    expect(secondImage.hasAttribute("data-ready")).toBe(false);
    decode.resolve();
    await vi.waitFor(() => expect(details()[0]?.hasAttribute("data-ready")).toBe(true));
    expect(details()[0]).toBe(secondImage);
    expect(root.querySelector("footer img")?.getAttribute("src")).toBe("blob:thumbnail-second");

    // Both features share Now Playing: setting the timer must not reload the cover or audio.
    const dialog = root.querySelector<HTMLDialogElement>("dialog.now-playing")!;
    const sleepTrigger = [...dialog.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("スリープタイマー"),
    )!;
    const currentQueue = player.queue;
    sleepTrigger.click();
    const sleepPanel = await vi.waitFor(() => openPanel(dialog));
    expect(sleepPanel.closest("dialog.now-playing")).toBe(dialog);
    sleepPanel.querySelector<HTMLInputElement>('input[type="radio"][value="15"]')!.click();
    await tick();
    sleepPanel.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await vi.waitFor(() => expect(player.sleepTimer?.mode).toBe("duration"));
    await vi.waitFor(() =>
      expect(dialog.querySelector('[role="dialog"][data-state="open"]')).toBeNull(),
    );
    expect(details()[0]).toBe(secondImage);
    expect(read).toHaveBeenCalledTimes(2);
    expect(audio.src).toBe("blob:audio");
    expect(player.playing).toBe(true);
    expect(player.queue).toBe(currentQueue);

    width = 450;
    window.dispatchEvent(new Event("resize"));
    await vi.waitFor(() => expect(read).toHaveBeenLastCalledWith(expect.any(File), 1024));
    expect(details()[0]).toBe(secondImage);
    resized.resolve(artwork(1024));
    await vi.waitFor(() => expect(details()).toHaveLength(2));
    const largerImage = details()[1]!;
    const delayedDecode = deferred<void>();
    Object.defineProperty(largerImage, "decode", { value: () => delayedDecode.promise });
    largerImage.dispatchEvent(new Event("load"));
    button("再生中の画面を閉じる").click();
    await vi.waitFor(() => expect(details()).toHaveLength(0));
    delayedDecode.resolve();
    await tick();
    expect(revokeUrl).toHaveBeenCalledWith("blob:detail-2");
    expect(revokeUrl).toHaveBeenCalledWith("blob:detail-3");
    expect(audio.src).toBe("blob:audio");
    expect(player.playing).toBe(true);
    expect(player.sleepTimer?.mode).toBe("duration");
    player.cancelSleepTimer();
  });

  it("keeps play separate and reflects metadata, artwork, tracks and controls", async () => {
    player.setTracks([track("first.mp3"), track("second.mp3")]);
    await tick();
    await player.playAt(0);
    await player.toggle();
    await vi.waitFor(() => expect(button("再生").disabled).toBe(false));
    button("再生").click();
    await vi.waitFor(() => expect(player.playing).toBe(true));
    expect(root.querySelector("dialog")!.open).toBe(false);
    expect(root.textContent).toContain("first");
    miniPlayerButton().click();
    await tick();
    player.updateTrackMetadata(
      player.current!,
      { title: "Tagged", artist: "Artist", album: "Album" },
      "blob:cover",
    );
    await tick();
    expect(root.querySelector("footer")?.textContent).toContain("Tagged");
    expect(root.querySelector("dialog")?.textContent).toContain("Tagged");
    expect(root.querySelector("footer img")?.getAttribute("src")).toBe("blob:cover");
    expect(root.querySelector("dialog img")?.getAttribute("src")).toBe("blob:cover");
    expect(createUrl).toHaveBeenCalledTimes(1);
    button("シャッフル").click();
    button("リピート: オフ").click();
    expect(player.shuffle).toBe(true);
    expect(player.repeat).toBe("all");
    Object.defineProperty(audio!, "duration", { configurable: true, value: 100 });
    audio!.dispatchEvent(new Event("durationchange"));
    await tick();
    const seek = root.querySelector<HTMLInputElement>('input[aria-label="再生位置"]')!;
    seek.value = "42";
    seek.dispatchEvent(new Event("input"));
    expect(player.currentTime).toBe(42);
    await player.playAt(1);
    await tick();
    expect(root.textContent).toContain("second");
    expect(root.querySelector("footer img")).toBeNull();
    expect(root.querySelector("dialog img")).toBeNull();
  });

  it("switches display modes without disturbing playback, persists selection, and lets Settings reset to standard", async () => {
    const settings = useSettingsStore();
    await settings.restore();
    const mediaSession = {
      metadata: null as unknown,
      playbackState: "none",
      setActionHandler: vi.fn(),
      setPositionState: vi.fn(),
    };
    vi.stubGlobal(
      "MediaMetadata",
      function (this: Record<string, unknown>, init: Record<string, unknown>) {
        Object.assign(this, init);
      },
    );
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: mediaSession,
    });

    const first = track("first.mp3");
    first.metadata = { title: "Vinyl Song", artist: "Artist", album: "Album" };
    player.setTracks([first, track("second.mp3")]);
    await player.playAt(0);
    player.setShuffle(true);
    player.setRepeat("all");
    Object.defineProperty(audio!, "duration", { configurable: true, value: 180 });
    audio!.currentTime = 35;
    audio!.dispatchEvent(new Event("timeupdate"));
    await tick();

    const { queue, order, currentId } = player;
    const source = audio!.src;
    const metadataBefore = mediaSession.metadata;
    const activateSpy = vi.spyOn(player, "activateAudioProcessing");
    const analyserSpy = vi.spyOn(player, "createAudioAnalyser");

    miniPlayerButton().click();
    await tick();
    const dialog = root.querySelector<HTMLDialogElement>("dialog.now-playing")!;
    expect(dialog.dataset.displayMode).toBe("standard");

    const modeButton = button("表示モード: 標準", dialog);
    modeButton.click();
    const panel = await vi.waitFor(() => openPanel(dialog));
    expect(panel.textContent).toContain("再生画面の表示");

    panel
      .querySelector<HTMLInputElement>('input[name="now-playing-display-mode"][value="record"]')!
      .click();
    await vi.waitFor(() => expect(settings.saving).toBe(false));
    await tick();
    expect(settings.nowPlayingMode).toBe("record");
    expect(dialog.dataset.displayMode).toBe("record");
    expect(dialog.querySelector(".now-playing-art-wrap")?.hasAttribute("data-record")).toBe(true);

    panel
      .querySelector<HTMLInputElement>('input[name="now-playing-display-mode"][value="ambient"]')!
      .click();
    await vi.waitFor(() => expect(settings.saving).toBe(false));
    await tick();
    expect(settings.nowPlayingMode).toBe("ambient");
    expect(dialog.dataset.displayMode).toBe("ambient");
    expect(dialog.querySelector(".now-playing-ambient")).not.toBeNull();
    expect(dialog.style.getPropertyValue("--ambient-bg")).toMatch(/^#[0-9a-f]{6}$/);
    expect(activateSpy).not.toHaveBeenCalled();
    expect(analyserSpy).not.toHaveBeenCalled();

    history.back();
    await vi.waitFor(() =>
      expect(dialog.querySelector('[role="dialog"][data-state="open"]')).toBeNull(),
    );
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(button("表示モード: アンビエント", dialog));

    // Playback, queue, shuffle, repeat, Audio element, and Media Session remain untouched.
    expect(player.playing).toBe(true);
    expect(player.currentTime).toBe(35);
    expect(player.queue).toBe(queue);
    expect(player.order).toBe(order);
    expect(player.currentId).toBe(currentId);
    expect(player.shuffle).toBe(true);
    expect(player.repeat).toBe("all");
    expect(audio!.src).toBe(source);
    expect(created).toHaveBeenCalledOnce();
    expect(createUrl).toHaveBeenCalledOnce();
    expect(mediaSession.metadata).toBe(metadataBefore);

    // Close Now Playing, open Settings, and reset to standard from Appearance.
    button("再生中の画面を閉じる").click();
    await vi.waitFor(() => expect(dialog.open).toBe(false));
    button("設定を開く").click();
    await tick();
    const settingsRadio = root.querySelector<HTMLInputElement>(
      'input[name="settings-now-playing-mode"][value="standard"]',
    )!;
    expect(
      root.querySelector<HTMLInputElement>(
        'input[name="settings-now-playing-mode"][value="ambient"]',
      )!.checked,
    ).toBe(true);
    settingsRadio.click();
    await vi.waitFor(() => expect(settings.saving).toBe(false));
    expect(settings.nowPlayingMode).toBe("standard");
  });

  it("spins record artwork only while playing, visible, unobstructed, and motion-enabled, and handles missing artwork", async () => {
    const settings = useSettingsStore();
    await settings.restore();
    await settings.setNowPlayingMode("record");

    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);

    player.setTracks([track("no-cover.mp3")]);
    await player.playAt(0);
    miniPlayerButton().click();
    await tick();

    const dialog = root.querySelector<HTMLDialogElement>("dialog.now-playing")!;
    const artWrap = dialog.querySelector<HTMLElement>(".now-playing-art-wrap")!;
    expect(artWrap.hasAttribute("data-record")).toBe(true);
    expect(artWrap.dataset.spinning).toBe("true");
    expect(dialog.querySelector(".art-placeholder")).not.toBeNull();
    expect(dialog.querySelector(".record-spindle")).not.toBeNull();

    // Pausing stops spinning; resuming restarts spinning.
    await player.toggle();
    await tick();
    expect(artWrap.dataset.spinning).toBe("false");
    await player.toggle();
    await tick();
    expect(artWrap.dataset.spinning).toBe("true");

    // Tab hidden / pagehide / freeze stop spinning.
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await tick();
    expect(artWrap.dataset.spinning).toBe("false");
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await tick();
    expect(artWrap.dataset.spinning).toBe("true");

    window.dispatchEvent(new Event("pagehide"));
    await tick();
    expect(artWrap.dataset.spinning).toBe("false");
    window.dispatchEvent(new Event("pageshow"));
    await tick();
    expect(artWrap.dataset.spinning).toBe("true");

    document.dispatchEvent(new Event("freeze"));
    await tick();
    expect(artWrap.dataset.spinning).toBe("false");
    document.dispatchEvent(new Event("resume"));
    await tick();
    expect(artWrap.dataset.spinning).toBe("true");

    // Reduced Motion stops spinning.
    reducedMotion = true;
    motionScheme.dispatchEvent(Object.assign(new Event("change"), { matches: true }));
    await tick();
    expect(artWrap.dataset.spinning).toBe("false");
    reducedMotion = false;
    motionScheme.dispatchEvent(Object.assign(new Event("change"), { matches: false }));
    await tick();
    expect(artWrap.dataset.spinning).toBe("true");

    // Opening a sheet pauses spinning; closing resumes.
    const queueTrigger = [...dialog.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("キュー ("),
    )!;
    queueTrigger.click();
    await vi.waitFor(() => openPanel(dialog));
    expect(artWrap.dataset.spinning).toBe("false");
    history.back();
    await vi.waitFor(() =>
      expect(dialog.querySelector('[role="dialog"][data-state="open"]')).toBeNull(),
    );
    expect(artWrap.dataset.spinning).toBe("true");
  });

  it("preserves lyrics, panels, Back, Esc, and focus restoration in ambient mode", async () => {
    const settings = useSettingsStore();
    await settings.restore();
    await settings.setNowPlayingMode("ambient");
    vi.spyOn(localLyrics, "readLocalLyrics").mockResolvedValue({
      kind: "plain",
      text: "アンビエントと歌詞の共存",
    });

    player.setTracks([track("ambient.mp3")]);
    await player.playAt(0);
    miniPlayerButton().click();
    await tick();

    const dialog = root.querySelector<HTMLDialogElement>("dialog.now-playing")!;
    const backdrop = dialog.querySelector<HTMLElement>(".now-playing-ambient")!;
    expect(backdrop.dataset.animating).toBe("true");

    const lyricsButton = [...dialog.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "歌詞",
    )!;
    lyricsButton.click();
    await vi.waitFor(() => expect(lyricsPane().textContent).toContain("アンビエントと歌詞の共存"));
    expect(dialog.hasAttribute("data-lyrics")).toBe(true);
    expect(backdrop.dataset.animating).toBe("false");

    // Open display mode sheet on top of lyrics, close via Esc, then close lyrics via Back.
    const modeButton = button("表示モード: アンビエント", dialog);
    modeButton.click();
    await vi.waitFor(() => openPanel(dialog));
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() =>
      expect(dialog.querySelector('[role="dialog"][data-state="open"]')).toBeNull(),
    );
    expect(document.activeElement).toBe(modeButton);
    expect(lyricsPane().isConnected).toBe(true);

    history.back();
    await vi.waitFor(() => expect(dialog.querySelector("#now-playing-lyrics")).toBeNull());
    expect(document.activeElement).toBe(lyricsButton);
    expect(dialog.open).toBe(true);
    expect(dialog.dataset.displayMode).toBe("ambient");
    expect(backdrop.dataset.animating).toBe("true");
  });
});

describe("track menu and browser history", () => {
  it("announces a queue edit and closes the menu before backing out of its folder", async () => {
    player.setTracks([track("Disc/first.mp3"), track("second.mp3")]);
    await navigate(root, "ライブラリ");
    tab(root, "フォルダー").focus();
    await tick();
    root.querySelector<HTMLButtonElement>('[data-folder-path="Disc"]')!.click();
    await tick();
    const opener = button("「Disc/first」の操作");
    const folderEntry = history.state;
    const before = player.queue;
    opener.click();
    await tick();
    const menu = await vi.waitFor(() => openPanel(root));
    const overlays = root.querySelector("#app-overlays")!;
    expect(menu.parentElement).toBe(overlays);
    expect(overlays.querySelector('[data-slot="overlay"][data-state="open"]')).not.toBeNull();
    expect(overlays.closest("[data-page-content]")).toBeNull();
    const next = [...menu.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("次に再生"),
    )!;
    next.click();
    await vi.waitFor(() => expect(history.state).toEqual(folderEntry));
    expect(document.activeElement).toBe(opener);
    expect(player.queue.slice(1)).toEqual(before);
    expect(player.queue[0]?.track.path).toBe("Disc/first.mp3");
    expect(player.currentId).toBeNull();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("を次に再生する曲に追加しました。"),
    );

    opener.click();
    await tick();
    expect(root.querySelector('[role="dialog"][data-state="open"]')).not.toBeNull();
    history.back();
    await vi.waitFor(() =>
      expect(root.querySelector('[role="dialog"][data-state="open"]')).toBeNull(),
    );
    expect(history.state).toEqual(folderEntry);
    expect(document.activeElement).toBe(opener);
    expect(root.querySelector('[aria-current="location"]')?.textContent).toBe("Disc");
    history.back();
    await vi.waitFor(() => expect(button("「second」の操作")).toBeDefined());
    expect(root.querySelector('[aria-current="location"]')?.textContent).toBe("ルート");
  });
});

describe("temporary history entry", () => {
  it("does not navigate twice when close and Back race, and ignores stale forward entries", () => {
    const listeners = new Map<string, EventListener>();
    let state: Record<string, unknown> = { existing: 1 };
    const back = vi.fn();
    const browser = {
      history: {
        get state() {
          return state;
        },
        pushState: (next: typeof state) => {
          state = next;
        },
        replaceState: (next: typeof state) => {
          state = next;
        },
        back,
      },
      addEventListener: (name: string, cb: EventListener) => listeners.set(name, cb),
      removeEventListener: vi.fn(),
    } as unknown as Window;
    const setOpen = vi.fn();
    const controller = createNowPlayingHistory(browser, setOpen);
    controller.open();
    const temporary = state;
    controller.close();
    controller.close();
    controller.open();
    expect(back).toHaveBeenCalledTimes(1);
    state = { existing: 1 };
    listeners.get("popstate")!(new Event("popstate"));
    expect(setOpen.mock.calls).toEqual([[true], [false]]);
    state = temporary;
    listeners.get("popstate")!(new Event("popstate"));
    expect(back).toHaveBeenCalledTimes(2);
    state = { existing: 1 };
    listeners.get("popstate")!(new Event("popstate"));
    controller.open();
    state = { existing: 1 };
    listeners.get("popstate")!(new Event("popstate"));
    controller.close();
    expect(back).toHaveBeenCalledTimes(2);
    controller.dispose();
  });
});
