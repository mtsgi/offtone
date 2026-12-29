import { describe, expect, it, vi } from "vite-plus/test";
import { createViewHistory, homeView } from "../lib/view-history";

function setup(initial: Record<string, unknown> = { existing: 1 }) {
  const entries = [{ outside: true }, initial];
  const listeners = new Set<EventListener>();
  let index = 1;
  let pending = false;
  const back = vi.fn(() => {
    pending = true;
  });
  const go = vi.fn((_delta: number) => {
    pending = true;
  });
  const browser = {
    history: {
      get length() {
        return entries.length;
      },
      get state() {
        return entries[index];
      },
      pushState(next: typeof initial) {
        entries.splice(++index, entries.length, next);
      },
      replaceState(next: typeof initial) {
        entries[index] = next;
      },
      back,
      go,
    },
    addEventListener: (_: string, cb: EventListener) => listeners.add(cb),
    removeEventListener: (_: string, cb: EventListener) => listeners.delete(cb),
  } as unknown as Window;
  function pop(delta = -1) {
    index += delta;
    pending = false;
    for (const cb of listeners) cb(new Event("popstate"));
  }
  const changed = vi.fn();
  const controller = createViewHistory(browser, changed);
  return {
    controller,
    changed,
    browser,
    back,
    go,
    pop,
    entries,
    listeners,
    isPending: () => pending,
  };
}

describe("view history", () => {
  it("reuses the main entry and backs through overlays, folders and home", () => {
    const h = setup();
    for (let i = 0; i < 10; i++) {
      h.controller.showPage({ screen: "playlists" });
      h.controller.showPage({ screen: "library", tab: "folders" });
    }
    expect(h.entries).toHaveLength(3);
    h.controller.showPage({ screen: "library", tab: "folders", folder: "A/B" });
    h.controller.openSettings();
    h.controller.openNowPlaying();
    h.pop();
    expect(h.changed.mock.lastCall?.[0]).toMatchObject({ settings: true, nowPlaying: false });
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page.folder).toBe("A/B");
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page.folder).toBe("A");
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page).toEqual({ screen: "library", tab: "folders" });
    h.pop();
    expect(h.changed.mock.lastCall?.[0]).toEqual(homeView);
    expect(h.browser.history.state).toEqual({ existing: 1 });
    expect(h.back).not.toHaveBeenCalled();
  });
  it("constructs the correct parent for direct links and track menus", () => {
    const h = setup();
    h.controller.showPage({ screen: "home", detail: "recent" });
    h.controller.showPage({ screen: "playlists", id: "mix" });
    h.controller.pushLayer("actions");
    h.controller.pushLayer("actions");
    expect(h.browser.history.state.__offtoneView).toMatchObject({ depth: 3 });
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page).toEqual({ screen: "playlists", id: "mix" });
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page).toEqual({ screen: "playlists" });
    h.pop();
    expect(h.changed.mock.lastCall?.[0]).toEqual(homeView);
  });
  it("supports smart playlist detail pages and backs through overlays to playlists and home", () => {
    const h = setup();
    h.controller.showPage({ screen: "playlists", id: "smart-1", kind: "smart" });
    h.controller.pushLayer("edit-smart-playlist");
    expect(h.browser.history.state.__offtoneView).toMatchObject({ depth: 3 });
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page).toEqual({
      screen: "playlists",
      id: "smart-1",
      kind: "smart",
    });
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page).toEqual({ screen: "playlists" });
    h.pop();
    expect(h.changed.mock.lastCall?.[0]).toEqual(homeView);
  });
  it("discards obsolete ancestors under settings and ignores abandoned forward entries", () => {
    const h = setup();
    h.controller.showPage({ screen: "library", tab: "folders", folder: "A/B" });
    h.controller.openSettings();
    h.controller.replacePage({ screen: "library", tab: "tracks" });
    expect(h.go).toHaveBeenCalledWith(-2);
    h.pop(-2);
    expect(h.changed.mock.lastCall?.[0]).toMatchObject({ settings: true, page: { tab: "tracks" } });
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page).toEqual({ screen: "library", tab: "tracks" });
    h.pop();
    h.pop(1);
    expect(h.changed.mock.lastCall?.[0]).toEqual(homeView);
    expect(h.back).toHaveBeenCalledOnce();
  });
  it("returns to the original Home entry on reload, so one Android Back leaves the app", () => {
    const h = setup();
    h.controller.showPage({ screen: "library", tab: "folders", folder: "A/B" });
    h.controller.openSettings();
    h.controller.openNowPlaying();
    // A real document reload drops event listeners without unmounting the Vue app.
    h.listeners.clear();

    const changed = vi.fn();
    createViewHistory(h.browser, changed);
    expect(h.go).toHaveBeenCalledExactlyOnceWith(-5);
    h.pop(-5);
    expect(h.browser.history.state).toEqual({ existing: 1 });

    // Forward into the old document's stack must not resurrect its screens.
    h.pop(1);
    expect(h.go).toHaveBeenLastCalledWith(-1);
    h.pop(-1);
    h.pop();
    expect(h.browser.history.state).toEqual({ outside: true });
    expect(changed.mock.calls.flat()).not.toContainEqual(
      expect.objectContaining({ settings: true }),
    );
  });

  it("queues navigation during reload recovery on top of the original Home entry", () => {
    const h = setup();
    h.controller.showPage({ screen: "playlists", id: "mix" });
    h.controller.dispose();
    const changed = vi.fn();
    const current = createViewHistory(h.browser, changed);
    current.showPage({ screen: "home", detail: "favorites" });
    expect(h.go).toHaveBeenCalledExactlyOnceWith(-2);
    h.pop(-2);
    expect(h.browser.history.state.__offtoneView).toMatchObject({ depth: 1 });
    h.pop();
    expect(changed.mock.lastCall?.[0]).toEqual(homeView);
    h.pop();
    expect(h.browser.history.state).toEqual({ outside: true });
  });

  it("backs out of the queue to Now Playing, then to the editor and the original playlist", () => {
    const h = setup();
    h.controller.showPage({ screen: "playlists", id: "mix" });
    h.controller.pushLayer("editor");
    h.controller.openNowPlaying();
    h.controller.pushLayer("queue");
    h.pop();
    expect(h.changed.mock.lastCall?.[0]).toMatchObject({ nowPlaying: true, layers: ["editor"] });
    h.controller.closeNowPlaying();
    h.pop();
    expect(h.changed.mock.lastCall?.[0]).toMatchObject({ nowPlaying: false, layers: ["editor"] });
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page).toEqual({ screen: "playlists", id: "mix" });
    expect(h.changed.mock.lastCall?.[0].layers).toBeUndefined();
  });

  it("keeps the original page on dialog Back and leaves browser history alone during teardown", () => {
    const h = setup();
    const page = { screen: "home" } as const;
    h.controller.showPage(page);
    h.controller.pushLayer("help");
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page).toBe(page);
    h.controller.pushLayer("help");
    h.controller.dispose();
    h.controller.dismissLayer("help");
    expect(h.back).not.toHaveBeenCalled();
  });

  it("recovers a restored tab whose oldest app ancestors have been pruned", () => {
    const h = setup();
    h.controller.showPage({ screen: "library", tab: "folders", folder: "A/B" });
    h.controller.openSettings();
    h.listeners.clear();
    // Only the current entry and its parent were restored for this origin.
    let index = 1;
    Object.defineProperty(h.browser, "navigation", {
      value: {
        get currentEntry() {
          return { index };
        },
      },
    });
    createViewHistory(h.browser, vi.fn());
    expect(h.go).toHaveBeenCalledExactlyOnceWith(-1);
    index = 0;
    h.pop(-1);
    expect(h.browser.history.state).toEqual({ existing: 1 });
    expect(h.go).toHaveBeenCalledOnce();
  });

  it("cleans up unrecognized and unreachable markers without altering unrelated state", () => {
    const h = setup({
      existing: 2,
      __offtoneView: { token: "old", depth: 3 },
      __offtoneNowPlaying: "old",
    });
    expect(h.go).not.toHaveBeenCalled();
    expect(h.browser.history.state).toEqual({ existing: 2 });
    h.controller.dispose();
    expect(h.listeners.size).toBe(0);
  });
});
