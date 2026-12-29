<script setup vapor lang="ts">
import UContainer from "@nuxt/ui/components/Container.vue";
import UApp from "@nuxt/ui/components/App.vue";
import {
  computed,
  nextTick,
  onMounted,
  onScopeDispose,
  provide,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
  watchEffect,
} from "vue";
import FolderHeader from "./components/FolderHeader.vue";
import MusicLibrary from "./components/MusicLibrary.vue";
import PlaybackBar from "./components/PlaybackBar.vue";
import NowPlaying from "./components/NowPlaying.vue";
import SettingsView from "./components/SettingsView.vue";
import { applyTheme } from "./lib/theme";
import {
  createViewHistory,
  homeView,
  type LibraryPage,
  type MainScreen,
  type Page,
} from "./lib/view-history";
import { layerHistoryKey } from "./composables/view-layer";
import { useSettingsStore } from "./stores/settings";
import AppNavigation from "./components/AppNavigation.vue";
import HomeView from "./components/HomeView.vue";
import FolderStatus from "./components/FolderStatus.vue";
import PlaylistBrowser from "./components/PlaylistBrowser.vue";
import { usePlayerStore } from "./stores/player";
import { usePlaylistsStore } from "./stores/playlists";
import { useSmartPlaylistsStore } from "./stores/smart-playlists";
import { useListeningActivity } from "./composables/listening-activity";
import UpdateNotice from "./components/UpdateNotice.vue";
import { useLibraryStore } from "./stores/library";

const library = useLibraryStore();
const settings = useSettingsStore();
const player = usePlayerStore();
const playlists = usePlaylistsStore();
const smartPlaylists = useSmartPlaylistsStore();
const view = shallowRef(homeView);
const defaultLibrary = (): LibraryPage => ({ screen: "library", tab: "tracks" });
const libraryPage = shallowRef<LibraryPage>(defaultLibrary());
const libraryVisited = ref(false);
const scroller = useTemplateRef("scroller");
const libraryQuery = ref("");
let libraryScroll = 0;
let homeScroll = 0;
let homeTrigger: string | undefined;
const activity = useListeningActivity(() => (view.value.settings ? undefined : view.value.page));
let transition: Animation | undefined;
function pageDepth(page: Page) {
  if (page.screen === "home") return page.detail ? 1 : 0;
  if (page.screen === "playlists") return page.id ? 1 : 0;
  return page.folder?.split("/").length ?? (page.group ? 1 : 0);
}
const viewHistory = createViewHistory(window, (next) => {
  const previous = view.value;
  const page = next.page;
  const leavingLibrary =
    previous.page.screen === "library" &&
    !previous.settings &&
    (page.screen !== "library" || next.settings);
  if (leavingLibrary) libraryScroll = scroller.value?.scrollTop ?? 0;
  if (
    previous.page.screen === "home" &&
    !previous.page.detail &&
    !previous.settings &&
    (page.screen !== "home" || page.detail || next.settings)
  ) {
    homeScroll = scroller.value?.scrollTop ?? 0;
    homeTrigger =
      document.activeElement?.closest<HTMLElement>("[data-home-link]")?.dataset.homeLink;
  }
  if (page.screen === "library") {
    libraryVisited.value = true;
    libraryPage.value = page;
  }
  const openingManual = page.screen === "playlists" && !!page.id && page.kind !== "smart";
  const openingSmart = page.screen === "playlists" && !!page.id && page.kind === "smart";
  if (
    previous.page.screen === "playlists" &&
    !openingManual &&
    (playlists.selected || (previous.page.id && previous.page.kind !== "smart"))
  )
    playlists.close();
  if (
    previous.page.screen === "playlists" &&
    !openingSmart &&
    (smartPlaylists.selected || (previous.page.id && previous.page.kind === "smart"))
  )
    smartPlaylists.close();
  view.value = next;
  if (previous.settings === next.settings && (previous.page === page || previous.nowPlaying))
    return;
  void nextTick(() => {
    if (view.value !== next) return;
    if (
      scroller.value &&
      (previous.page.screen !== page.screen ||
        previous.settings !== next.settings ||
        page.screen === "home")
    )
      scroller.value.scrollTop =
        page.screen === "library" && !next.settings
          ? libraryScroll
          : page.screen === "home" && !page.detail && !next.settings
            ? homeScroll
            : 0;
    if (next.nowPlaying || next.layers?.length) return;
    const content = scroller.value?.querySelector<HTMLElement>("[data-page-content]");
    transition?.cancel();
    if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches && content?.animate) {
      const direction =
        previous.page.screen === page.screen
          ? Math.sign(pageDepth(page) - pageDepth(previous.page))
          : 0;
      transition = content.animate(
        [
          { opacity: 0, translate: `${direction * 10}px 0` },
          { opacity: 1, translate: "0 0" },
        ],
        { duration: 120, easing: "ease-out" },
      );
    }
    if (next.settings) return;
    if (previous.settings && previous.page.screen === page.screen)
      document.getElementById("settings-button")?.focus();
    else if (page.screen === "home") {
      const opener =
        !page.detail && homeTrigger
          ? [...document.querySelectorAll<HTMLElement>("[data-home-link]")].find(
              (el) => el.dataset.homeLink === homeTrigger,
            )
          : null;
      (opener ?? document.getElementById("home-title"))?.focus({ preventScroll: true });
      if (opener?.hasAttribute("data-library-group"))
        opener.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      if (!page.detail) homeTrigger = undefined;
    } else if (page.screen === "library" && previous.page.screen !== "library") {
      (
        document.querySelector<HTMLElement>("#library-panel h2") ??
        document.getElementById("library-title")
      )?.focus({ preventScroll: true });
    } else if (page.screen === "playlists") {
      const previousId = previous.page.screen === "playlists" ? previous.page.id : undefined;
      const previousSmart = previous.page.screen === "playlists" && previous.page.kind === "smart";
      const opener =
        previousId &&
        [
          ...document.querySelectorAll<HTMLElement>(
            previousSmart ? "[data-smart-playlist]" : "[data-playlist]",
          ),
        ].find(
          (el) => (previousSmart ? el.dataset.smartPlaylist : el.dataset.playlist) === previousId,
        );
      (opener || document.querySelector<HTMLElement>("#playlists h2"))?.focus();
    }
  });
});
provide(layerHistoryKey, {
  layers: computed(() => view.value.layers ?? []),
  push: viewHistory.pushLayer,
  dismiss: viewHistory.dismissLayer,
});
function showMain(screen: MainScreen) {
  viewHistory.showPage(screen === "library" ? libraryPage.value : { screen });
}
function fromHome(page: Page) {
  if (page.screen === "library") {
    libraryScroll = 0;
    libraryQuery.value = "";
  }
  viewHistory.showPage(page);
}
function updateLibrary(page: LibraryPage) {
  libraryPage.value = page;
  if (view.value.page.screen === "library") viewHistory.replacePage(page);
}
async function openPlaylist(id: string) {
  smartPlaylists.close();
  viewHistory.showPage({ screen: "playlists" });
  const source = view.value.page;
  await playlists.open(id);
  if (view.value.page === source && playlists.selected?.id === id)
    viewHistory.replacePage({ screen: "playlists", id, kind: "manual" });
  else if (
    playlists.selected?.id === id &&
    (view.value.page.screen !== "playlists" ||
      view.value.page.id !== id ||
      view.value.page.kind === "smart")
  )
    playlists.close();
}
function openSmartPlaylist(id: string) {
  playlists.close();
  if (smartPlaylists.open(id)) viewHistory.showPage({ screen: "playlists", id, kind: "smart" });
}
watchEffect(() => {
  smartPlaylists.setActive(view.value.page.screen === "playlists" && !view.value.settings);
});
watch(
  () => playlists.selected?.id,
  (id, previous) => {
    const page = view.value.page;
    if (!id && previous && page.screen === "playlists" && page.id && page.kind !== "smart")
      viewHistory.replacePage({ screen: "playlists" });
  },
);
watch(
  () => smartPlaylists.selected?.id,
  (id, previous) => {
    const page = view.value.page;
    if (!id && previous && page.screen === "playlists" && page.id && page.kind === "smart")
      viewHistory.replacePage({ screen: "playlists" });
  },
);
watch(
  () => library.rootRevision,
  () => {
    libraryPage.value = defaultLibrary();
    libraryScroll = 0;
    libraryQuery.value = "";
    homeScroll = 0;
    homeTrigger = undefined;
    const { page } = view.value;
    if (page.screen === "library") viewHistory.replacePage(libraryPage.value);
    else if (page.screen === "playlists" || page.detail)
      viewHistory.replacePage({ screen: page.screen });
  },
  { flush: "sync" },
);
watch(
  () => player.current,
  (current) => {
    if (!current && view.value.nowPlaying) viewHistory.closeNowPlaying();
  },
);
onScopeDispose(() => viewHistory.dispose());

const systemTheme = window.matchMedia?.("(prefers-color-scheme: dark)");
watchEffect((onCleanup) => {
  const theme = settings.theme;
  const update = () => applyTheme(theme, systemTheme?.matches ?? false);
  update();
  if (theme === "system" && systemTheme) {
    systemTheme.addEventListener("change", update);
    onCleanup(() => systemTheme.removeEventListener("change", update));
  }
});

onMounted(() => {
  void settings.restore();
  void library.restore();
});
</script>

<template>
  <UApp portal="#app-overlays">
    <div
      class="isolate grid h-dvh grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto_auto] pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] lg:grid-cols-[13rem_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)_auto] lg:pb-[env(safe-area-inset-bottom)]"
    >
      <FolderHeader
        class="row-start-1 lg:col-span-2"
        :settings-open="view.settings"
        :show-picker="
          !!library.directory || view.settings || view.page.screen !== 'home' || !!view.page.detail
        "
        @settings="viewHistory.openSettings"
      />
      <AppNavigation
        class="row-start-4 lg:col-start-1 lg:row-start-2"
        :active="view.settings ? undefined : view.page.screen"
        @navigate="showMain"
      />
      <div
        data-view-scroll
        ref="scroller"
        class="row-start-2 min-w-0 overflow-y-auto lg:col-start-2"
      >
        <UpdateNotice />
        <div v-if="!view.settings" class="mx-auto max-w-6xl space-y-2 px-4 sm:px-6 lg:px-8">
          <FolderStatus />
        </div>
        <div data-page-content>
          <HomeView
            v-if="view.page.screen === 'home' && !view.settings"
            :key="library.rootRevision"
            :detail="view.page.detail"
            :recent="activity.recent"
            :frequent="activity.frequent"
            @navigate="fromHome"
            @playlist="openPlaylist"
          />
          <div v-if="libraryVisited" :hidden="view.page.screen !== 'library' || view.settings">
            <MusicLibrary
              v-model:query="libraryQuery"
              :key="library.rootRevision"
              :page="libraryPage"
              @navigate="updateLibrary"
            />
          </div>
          <UContainer
            as="main"
            v-if="view.page.screen === 'playlists' && !view.settings"
            id="playlists"
            class="w-full max-w-6xl py-6"
          >
            <PlaylistBrowser
              :key="library.rootRevision"
              @open="openPlaylist"
              @open-smart="openSmartPlaylist"
              @back="showMain('playlists')"
            />
          </UContainer>
          <SettingsView v-if="view.settings" @back="viewHistory.closeSettings" />
        </div>
      </div>
      <Transition name="mini"
        ><PlaybackBar
          v-if="player.current"
          class="row-start-3 lg:col-span-2"
          @open="viewHistory.openNowPlaying"
        />
      </Transition>
      <NowPlaying
        :open="view.nowPlaying"
        :root-revision="library.rootRevision"
        @close="viewHistory.closeNowPlaying"
      />
    </div>
    <!-- Keep viewport overlays outside the animated page and playback bar. -->
    <div id="app-overlays" />
  </UApp>
</template>
