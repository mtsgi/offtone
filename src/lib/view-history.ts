export type HomeDetail = "favorites" | "recent" | "most-played" | "recent-albums";
export type MainScreen = "home" | "library" | "playlists";
export type LibraryTab = "tracks" | "albums" | "artists" | "folders";
export type LibraryPage = { screen: "library"; tab: LibraryTab; group?: string; folder?: string };
export type PlaylistKind = "manual" | "smart";
export type Page =
  | { screen: "home"; detail?: HomeDetail }
  | LibraryPage
  | { screen: "playlists"; id?: string; kind?: PlaylistKind };
export interface AppView {
  page: Page;
  settings: boolean;
  nowPlaying: boolean;
  layers?: readonly string[];
}
const marker = "__offtoneView";
const legacyMarker = "__offtoneNowPlaying";
const base = (page: Page): AppView => ({
  page,
  settings: false,
  nowPlaying: false,
});
export const homeView = base({ screen: "home" });

// Browser entries represent ancestors, never the sequence of main tabs visited.
function ancestors(view: AppView): AppView[] {
  const { page } = view;
  const path = [homeView];
  if (page.screen === "library") {
    path.push(base({ screen: "library", tab: page.tab }));
    if (page.group) path.push(base(page));
    if (page.folder) {
      let folder = "";
      for (const name of page.folder.split("/")) {
        folder = folder ? `${folder}/${name}` : name;
        path.push(base({ ...page, folder }));
      }
    }
  } else if (page.screen === "playlists") {
    path.push(base({ screen: "playlists" }));
    if (page.id) path.push(base(page));
  } else if (page.detail) path.push(base(page));
  if (view.settings) path.push({ ...base(page), settings: true });
  if (view.nowPlaying) path.push(view);
  return path;
}

export function createViewHistory(browser: Window, setView: (view: AppView) => void) {
  const token = `${Date.now()}-${Math.random()}`;
  let path = [homeView];
  let depth = 0;
  let pending = false;
  let disposed = false;
  let view = homeView;
  const state = (): Record<string, unknown> => browser.history.state ?? {};
  function clearMarker() {
    const { [marker]: _marker, [legacyMarker]: _legacy, ...rest } = state();
    browser.history.replaceState(rest, "");
  }
  function update(next: AppView) {
    view = next;
    setView(next);
  }
  // The URL stays at the PWA entry point. Only the depth is stored in the
  // browser, so replacing a tab (or invalidating a root) also changes its parents.
  function reconcile() {
    if (pending) return;
    const target = path.length - 1;
    if (target < depth) {
      pending = true;
      if (depth - target === 1) browser.history.back();
      else browser.history.go(target - depth);
    }
    while (depth < target) {
      browser.history.pushState({ ...state(), [marker]: { token, depth: ++depth } }, "");
    }
  }
  function navigate(next: AppView) {
    path = ancestors(next);
    path[path.length - 1] = next;
    update(next);
    reconcile();
  }
  // Overlays may be opened on another overlay or an inline playlist editor.
  // Remember their actual parent; reconstruct only main-page ancestry.
  function push(next: AppView) {
    path = [...path, next];
    update(next);
    reconcile();
  }
  function dismiss(matches: (entry: AppView) => boolean) {
    const index = path.findIndex(matches);
    if (index < 1) return;
    path = path.slice(0, index);
    update(path[index - 1]!);
    reconcile();
  }
  function recoverPreviousSession() {
    const entry = state()[marker] as { token?: string; depth?: number } | undefined;
    if (!entry || entry.token === token) return false;
    // A reload (including a service worker update) starts at Home, but keeps
    // all the browser entries. Return to the original Home entry before
    // accepting new pushes, so the next native Back can leave the app.
    if (
      typeof entry.token !== "string" ||
      typeof entry.depth !== "number" ||
      !Number.isSafeInteger(entry.depth) ||
      entry.depth <= 0
    )
      return false;
    // Restored tabs can keep only part of the stack. Stay within the
    // same-origin entries still reachable from this document.
    const steps = Math.min(entry.depth, browser.navigation?.currentEntry?.index ?? entry.depth);
    if (steps <= 0 || steps >= browser.history.length) return false;
    pending = true;
    browser.history.go(-steps);
    return true;
  }
  function onPop() {
    if (recoverPreviousSession()) return;
    const entry = state()[marker] as { token?: string; depth?: number } | undefined;
    depth = entry?.token === token && typeof entry.depth === "number" ? entry.depth : 0;
    if (!depth && (entry || state()[legacyMarker])) clearMarker();
    if (pending || depth >= path.length) {
      // Finish an explicit Back, or skip a discarded forward entry.
      pending = false;
      reconcile();
    } else {
      path = path.slice(0, depth + 1);
      update(path[depth]!);
    }
  }
  browser.addEventListener("popstate", onPop);
  if (!recoverPreviousSession() && (state()[marker] || state()[legacyMarker])) clearMarker();
  return {
    showPage(page: Page) {
      navigate(base(page));
    },
    replacePage(page: Page) {
      navigate({ ...view, layers: undefined, page });
    },
    openSettings() {
      if (!view.settings && !view.nowPlaying)
        navigate({ ...view, layers: undefined, settings: true });
    },
    closeSettings() {
      if (view.settings && !view.nowPlaying) navigate({ ...view, settings: false });
    },
    openNowPlaying() {
      if (!pending && !view.nowPlaying) push({ ...view, nowPlaying: true });
    },
    closeNowPlaying() {
      if (view.nowPlaying) dismiss((entry) => entry.nowPlaying);
    },
    pushLayer(id: string) {
      if (!view.layers?.includes(id)) push({ ...view, layers: [...(view.layers ?? []), id] });
    },
    dismissLayer(id: string) {
      if (!disposed) dismiss((entry) => !!entry.layers?.includes(id));
    },
    dispose() {
      disposed = true;
      browser.removeEventListener("popstate", onPop);
    },
  };
}
