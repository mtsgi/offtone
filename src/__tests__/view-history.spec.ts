import { describe, expect, it, vi } from "vite-plus/test";
import { createViewHistory, homeView } from "../lib/view-history";

function setup(initial: Record<string, unknown> = { existing: 1 }) {
  const entries = [initial];
  const listeners = new Set<EventListener>();
  let index = 0;
  let pending = false;
  const back = vi.fn(() => {
    pending = true;
  });
  const go = vi.fn((_delta: number) => {
    pending = true;
  });
  const browser = {
    history: {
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
    expect(h.entries).toHaveLength(2);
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
    h.controller.openTrackActions();
    expect(h.controller.openTrackActions()).toBe(false);
    h.pop();
    expect(h.changed.mock.lastCall?.[0].page).toEqual({ screen: "playlists", id: "mix" });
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
  it("removes markers from a previous session without changing other browser state", () => {
    const h = setup({
      existing: 2,
      __offtoneView: { token: "old", depth: 3 },
      __offtoneNowPlaying: "old",
    });
    expect(h.browser.history.state).toEqual({ existing: 2 });
    h.controller.openSettings();
    h.controller.dispose();
    expect(h.browser.history.state).toEqual({ existing: 2 });
    expect(h.listeners.size).toBe(0);
  });
});
