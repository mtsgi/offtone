<script setup vapor lang="ts">
import UIcon from "@nuxt/ui/components/Icon.vue";
import { computed, nextTick, onBeforeUnmount, shallowRef, watch } from "vue";
import { artworkEdge, type ArtworkEdge } from "../lib/artwork-size";
import type { Track } from "../lib/library";
import { LocalArtwork } from "../lib/local-artwork";
import type { NowPlayingDisplayMode } from "../lib/settings";
import ArtworkImage from "./ArtworkImage.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    track?: Track;
    rootRevision: number;
    displayMode?: NowPlayingDisplayMode;
    spinning?: boolean;
    compact?: boolean;
  }>(),
  {
    displayMode: "standard",
    spinning: false,
    compact: false,
  },
);
const recordView = computed(() => props.displayMode === "record" && !props.compact);
const frame = shallowRef<HTMLDivElement>();
const layers = shallowRef<{ url: string; ready: boolean }[]>([]);
const artwork = new LocalArtwork();
let request: { track: Track; revision: number; edge: ArtworkEdge } | undefined;
let retireTimer: ReturnType<typeof setTimeout> | undefined;

function showLayers(next: typeof layers.value): void {
  clearTimeout(retireTimer);
  const removed = layers.value.filter((old) => !next.some((layer) => layer.url === old.url));
  layers.value = next;
  if (removed.length) {
    void nextTick(() => {
      for (const { url } of removed) URL.revokeObjectURL(url);
    });
  }
}

function reset(): void {
  request = undefined;
  artwork.cancel();
  showLayers([]);
}

function isVisible(): boolean {
  return props.open && !document.hidden;
}

function measure(): void {
  const track = props.track;
  if (!isVisible() || !track || !frame.value) return;
  const edge = artworkEdge(
    frame.value.getBoundingClientRect().width,
    window.devicePixelRatio,
    !!track.artworkUrl,
  );
  if (!edge || (request && edge <= request.edge)) return;

  const current = { track, revision: props.rootRevision, edge };
  request = current;
  // Keep the most recent decoded layer while a larger image is being loaded.
  showLayers(layers.value.filter((layer) => layer.ready).slice(-1));
  void artwork
    .load(track, current.revision, edge)
    .then((result) => {
      if (
        !result ||
        request !== current ||
        !isVisible() ||
        props.track !== track ||
        props.rootRevision !== current.revision
      )
        return;
      const url = URL.createObjectURL(result.blob);
      showLayers([...layers.value, { url, ready: false }]);
    })
    .catch(() => {
      // Keep the current image if the browser cannot allocate a Blob URL.
    });
}

function discard(url: string): void {
  if (layers.value.some((layer) => layer.url === url)) {
    showLayers(layers.value.filter((layer) => layer.url !== url));
  }
}

async function reveal(event: Event, url: string): Promise<void> {
  const image = event.currentTarget as HTMLImageElement;
  const pending = layers.value[layers.value.length - 1];
  const current = request;
  if (!pending || !current || pending.url !== url || pending.ready) return;
  try {
    await image.decode();
  } catch {
    discard(url);
    return;
  }
  if (
    layers.value[layers.value.length - 1] !== pending ||
    request !== current ||
    !isVisible() ||
    props.track !== current.track ||
    props.rootRevision !== current.revision
  )
    return;

  const ready = { url, ready: true };
  const previous = layers.value.find((layer) => layer.ready);
  if (previous && window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches) {
    showLayers([previous, ready]);
    retireTimer = setTimeout(() => showLayers([ready]), 180);
  } else showLayers([ready]);
}

watch(
  [() => props.open, () => props.track, () => props.rootRevision, frame],
  ([open, track, revision, element], previous, onCleanup) => {
    reset();
    if (revision !== previous?.[2]) artwork.clear();
    if (!open || !track || !element) return;

    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    function visibilityChanged() {
      if (document.hidden) reset();
      else measure();
    }
    window.addEventListener("resize", measure);
    document.addEventListener("visibilitychange", visibilityChanged);
    onCleanup(() => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      document.removeEventListener("visibilitychange", visibilityChanged);
    });
    // The parent opens the native dialog in its post-render watcher.
    void nextTick(measure);
  },
  { flush: "sync", immediate: true },
);
onBeforeUnmount(() => {
  reset();
  artwork.clear();
});
</script>

<template>
  <div
    class="now-playing-art-wrap"
    :data-record="recordView ? '' : undefined"
    :data-spinning="recordView && spinning ? 'true' : 'false'"
  >
    <div class="now-playing-art-stage" aria-hidden="true">
      <div class="now-playing-art-rotor">
        <div v-if="recordView" class="record-grooves" />
        <div ref="frame" class="artwork now-playing-art">
          <UIcon name="i-lucide-music-2" class="art-placeholder text-muted" />
          <ArtworkImage :src="track?.artworkUrl" />
          <img
            v-for="layer in layers"
            :key="layer.url"
            :src="layer.url"
            :data-ready="layer.ready ? '' : undefined"
            class="now-playing-art-detail absolute inset-0 h-full w-full object-cover"
            alt=""
            @load="(event) => reveal(event, layer.url)"
            @error="discard(layer.url)"
          />
        </div>
        <div v-if="recordView" class="record-spindle" />
      </div>
      <div v-if="recordView" class="record-sheen" />
    </div>
  </div>
</template>
