import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createApp, h, nextTick, ref, vaporInteropPlugin, type Component } from "vue";
import { createPinia } from "pinia";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { createMemoryHistory, createRouter } from "vue-router";
import ui from "@nuxt/ui/vue-plugin";
import { trackId } from "../lib/catalog";
import { scanDirectory, type MusicDirectory, type Track } from "../lib/library";
import { saveDirectory } from "../lib/storage";
import { beginPlayAttempt, recordPlay } from "../lib/play-history";
import { formatLocalDate, recordListeningTime } from "../lib/listening-insights";
import type { Page } from "../lib/view-history";
import type { ListeningList } from "../composables/listening-activity";
import HomeView from "../components/HomeView.vue";
import InsightsView from "../components/InsightsView.vue";
import SettingsView from "../components/SettingsView.vue";
import { useLibraryStore } from "../stores/library";
import { usePlayerStore } from "../stores/player";

vi.mock("../lib/library", async (original) => ({
  ...(await original<typeof import("../lib/library")>()),
  scanDirectory: vi.fn(),
}));
vi.mock("../lib/storage", async (original) => ({
  ...(await original<typeof import("../lib/storage")>()),
  saveDirectory: vi.fn(),
}));

let container: HTMLElement;
let app: ReturnType<typeof createApp> | undefined;

function song(path: string, metadata?: Track["metadata"]): Track {
  return {
    path,
    name: path.split("/").pop()!,
    metadata,
    handle: {
      getFile: vi.fn().mockResolvedValue(new File(["audio"], path)),
    } as unknown as FileSystemFileHandle,
  };
}

function emptyListeningList(): ListeningList {
  return {
    rows: ref([]),
    playable: ref([]),
    albums: ref([]),
    complete: ref(true),
    loading: ref(false),
    failed: ref(false),
    retry: vi.fn(),
  } as unknown as ListeningList;
}

async function mountComponent(component: Component, props: Record<string, unknown> = {}) {
  const pinia = createPinia();
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/", component: { template: "<div />" } }],
  });
  await router.push("/");
  await router.isReady();

  container = document.createElement("div");
  document.body.appendChild(container);
  app = createApp({ render: () => h(component, props) });
  app.use(vaporInteropPlugin);
  app.use(pinia);
  app.use(router);
  app.use(ui);
  app.mount(container);

  const library = useLibraryStore(pinia);
  const player = usePlayerStore(pinia);
  return { pinia, library, player };
}

let picker: ReturnType<typeof vi.fn>;

async function selectRoot(
  library: ReturnType<typeof useLibraryStore>,
  rootId: string,
  folderName: string,
  tracks: Track[],
) {
  const dir = {
    name: folderName,
    isSameEntry: async () => false,
  } as unknown as MusicDirectory;
  picker.mockResolvedValueOnce(dir);
  vi.mocked(scanDirectory).mockResolvedValueOnce(tracks);
  vi.mocked(saveDirectory).mockResolvedValueOnce(rootId);
  await library.selectFolder();
  await vi.waitFor(() => expect(library.rootId).toBe(rootId));
  library.cancelAnalysis();
  return rootId;
}

async function flushUi() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

beforeEach(() => {
  picker = vi.fn();
  vi.stubGlobal("showDirectoryPicker", picker);
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn().mockReturnValue("blob:audio"),
      revokeObjectURL: vi.fn(),
    }),
  );
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  container?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("InsightsView, HomeView entry, and SettingsView reset flow", () => {
  it("renders empty state when no listening stats exist and shows folder prompt when unselected", async () => {
    const { library } = await mountComponent(InsightsView);
    await flushUi();
    expect(container.textContent).toContain("音楽フォルダーを選択してください");

    await selectRoot(library, "root-empty", "EmptyMusic", [song("song.mp3")]);
    await vi.waitFor(() =>
      expect(container.textContent).toContain("この期間のリスニング統計がありません"),
    );
  });

  it("displays KPIs, rankings, missing/untagged notes, switches roots cleanly, and supports confirmed reset", async () => {
    const navigated: Page[] = [];
    const { library, player } = await mountComponent(InsightsView, {
      onNavigate: (page: Page) => navigated.push(page),
    });

    const rootId = await selectRoot(library, "root-main", "MyMusic", [
      song("alpha.mp3"),
      song("plain.mp3"),
    ]);
    const alpha = player.tracks.find((track) => track.path === "alpha.mp3")!;
    player.updateTrackMetadata(alpha, {
      title: "Alpha Song",
      artist: "Band A",
      album: "Album A",
    });

    const now = Date.now();
    const today = formatLocalDate(now);
    const missingId = trackId(rootId, "removed.mp3");
    await recordListeningTime(rootId, [
      { trackId: alpha.id!, date: today, listenedMs: 180_000, recordedAt: now },
      { trackId: missingId, date: today, listenedMs: 60_000, recordedAt: now },
    ]);
    const attempt = await beginPlayAttempt(rootId);
    await recordPlay(rootId, { id: "evt-1", trackId: alpha.id!, playedAt: now, attempt });

    const allTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes("全期間"),
    )!;
    allTab.focus();

    await vi.waitFor(() => {
      expect(container.querySelector("[data-insights-kpis]")?.textContent).toContain("4分");
      expect(container.querySelector("[data-insights-kpis]")?.textContent).toContain("1 回");
      expect(container.querySelector("[data-insights-kpis]")?.textContent).toContain("2 曲");
    });

    const trackRanking = container.querySelector('[data-insights-ranking="tracks"]')!;
    expect(trackRanking.textContent).toContain("Alpha Song");
    expect(trackRanking.textContent).toContain("removed");
    expect(trackRanking.textContent).toContain("未検出");

    const artistTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (el) => el.textContent?.includes("アーティスト"),
    )!;
    artistTab.focus();
    await vi.waitFor(() =>
      expect(container.querySelector('[data-insights-ranking="artists"]')?.textContent).toContain(
        "Band A",
      ),
    );
    expect(container.textContent).toContain("現在フォルダー内で見つからない 1 曲");
    const artistButton = container.querySelector<HTMLButtonElement>(
      '[data-insights-ranking="artists"] button',
    )!;
    artistButton.click();
    expect(navigated[0]).toMatchObject({ screen: "library", tab: "artists" });

    // Cancel reset keeps data; confirm reset clears stats.
    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const resetBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("リスニング統計をリセット"),
    )!;
    resetBtn.click();
    await flushUi();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-insights-kpis]")).toBeTruthy();

    resetBtn.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("この期間のリスニング統計がありません"),
    );

    // Switching to another root with its own data displays only the new root's stats.
    const otherRoot = "root-second";
    const otherSongId = trackId(otherRoot, "beta.mp3");
    await recordListeningTime(otherRoot, [
      { trackId: otherSongId, date: today, listenedMs: 300_000, recordedAt: now },
    ]);
    await selectRoot(library, otherRoot, "OtherMusic", [song("beta.mp3")]);
    await vi.waitFor(() =>
      expect(container.querySelector("[data-insights-kpis]")?.textContent).toContain("5分"),
    );
  });

  it("recovers from IndexedDB read failure via retry button", async () => {
    const { library } = await mountComponent(InsightsView);
    const rootId = await selectRoot(library, "root-retry", "RetryMusic", [song("song.mp3")]);
    await vi.waitFor(() =>
      expect(container.textContent).toContain("この期間のリスニング統計がありません"),
    );

    const openSpy = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new DOMException("Unavailable", "UnknownError");
    });
    const dayTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes("今日"),
    )!;
    dayTab.focus();

    await vi.waitFor(() =>
      expect(container.textContent).toContain("リスニング統計を読み込めませんでした"),
    );
    openSpy.mockRestore();

    const now = Date.now();
    await recordListeningTime(rootId, [
      {
        trackId: trackId(rootId, "song.mp3"),
        date: formatLocalDate(now),
        listenedMs: 45_000,
        recordedAt: now,
      },
    ]);

    const retryBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("再試行"),
    )!;
    retryBtn.click();

    await vi.waitFor(() =>
      expect(container.querySelector("[data-insights-kpis]")?.textContent).toContain("45秒"),
    );
  });

  it("shows weekly Insights summary on HomeView and navigates to insights detail", async () => {
    const navigated: Page[] = [];
    const rootId = "root-home";
    const now = Date.now();
    await recordListeningTime(rootId, [
      {
        trackId: trackId(rootId, "track.mp3"),
        date: formatLocalDate(now),
        listenedMs: 120_000,
        recordedAt: now,
      },
    ]);
    const attempt = await beginPlayAttempt(rootId);
    await recordPlay(rootId, {
      id: "home-evt",
      trackId: trackId(rootId, "track.mp3"),
      playedAt: now,
      attempt,
    });

    const { library } = await mountComponent(HomeView, {
      recent: emptyListeningList(),
      frequent: emptyListeningList(),
      onNavigate: (page: Page) => navigated.push(page),
    });
    await selectRoot(library, rootId, "HomeMusic", [song("track.mp3")]);

    await vi.waitFor(() => {
      const card = container.querySelector<HTMLButtonElement>('[data-home-link="insights"]');
      expect(card?.textContent).toContain("過去7日：2分 · 1 回再生");
    });
    container.querySelector<HTMLButtonElement>('[data-home-link="insights"]')!.click();
    expect(navigated[0]).toEqual({ screen: "home", detail: "insights" });
  });

  it("allows resetting Insights stats from SettingsView with confirmation", async () => {
    const rootId = "root-settings";
    const now = Date.now();
    await recordListeningTime(rootId, [
      {
        trackId: trackId(rootId, "song.mp3"),
        date: formatLocalDate(now),
        listenedMs: 60_000,
        recordedAt: now,
      },
    ]);

    const { library } = await mountComponent(SettingsView);
    await selectRoot(library, rootId, "SettingsMusic", [song("song.mp3")]);

    await vi.waitFor(() => expect(container.textContent).toContain("SettingsMusic"));
    vi.spyOn(window, "confirm").mockReturnValueOnce(true);

    const resetBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("リスニング統計をリセット"),
    )!;
    resetBtn.click();

    await vi.waitFor(() =>
      expect(container.textContent).toContain("リスニング統計をリセットしました"),
    );
  });
});
