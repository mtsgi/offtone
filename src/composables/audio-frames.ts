import { computed, onScopeDispose, ref, watch } from "vue";
import type { AudioAnalyser } from "../lib/audio-processing";
import { usePlayerStore } from "../stores/player";

interface AudioFrameConsumer {
  draw(): void;
  dispose(): void;
}

/** Run a visual consumer of the shared audio output only while it can be seen. */
export function useAudioFrames(
  active: () => boolean,
  frameRate: () => number,
  connect: (node: AnalyserNode) => AudioFrameConsumer | undefined,
) {
  const player = usePlayerStore();
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const reducedMotion = ref(motion?.matches ?? false);
  const visible = ref(!document.hidden);
  const failed = ref(false);
  const available = computed(
    () => player.audioRoute === "bypass" || player.audioRoute === "equalizer",
  );
  let pageActive = true;
  function updateVisibility() {
    visible.value = pageActive && !document.hidden;
  }
  function suspend() {
    pageActive = false;
    updateVisibility();
  }
  function resume() {
    pageActive = true;
    updateVisibility();
  }
  function updateMotion(event: MediaQueryListEvent) {
    reducedMotion.value = event.matches;
  }
  document.addEventListener("visibilitychange", updateVisibility);
  document.addEventListener("freeze", suspend);
  document.addEventListener("resume", resume);
  window.addEventListener("pagehide", suspend);
  window.addEventListener("pageshow", resume);
  motion?.addEventListener("change", updateMotion);
  onScopeDispose(() => {
    document.removeEventListener("visibilitychange", updateVisibility);
    document.removeEventListener("freeze", suspend);
    document.removeEventListener("resume", resume);
    window.removeEventListener("pagehide", suspend);
    window.removeEventListener("pageshow", resume);
    motion?.removeEventListener("change", updateMotion);
  });

  watch(
    [active, () => player.playing, available, visible, reducedMotion],
    ([active, playing, available, visible, reducedMotion], _previous, onCleanup) => {
      if (!active || !playing || !available || !visible || reducedMotion) return;
      failed.value = false;
      let tap: AudioAnalyser | undefined;
      let consumer: AudioFrameConsumer | undefined;
      try {
        tap = player.createAudioAnalyser();
        if (tap) consumer = connect(tap.node);
      } catch {
        // The audio route can keep playing if a visual consumer cannot connect.
      }
      if (!consumer) {
        tap?.dispose();
        failed.value = true;
        return;
      }

      let request: number;
      let nextDraw: number | undefined;
      const frame = (timestamp: number) => {
        request = window.requestAnimationFrame(frame);
        // Carry the target forward across refreshes so a 90/120/144 Hz screen
        // can still approach the selected limit. Never draw catch-up frames.
        if (nextDraw !== undefined && timestamp + 0.5 < nextDraw) return;
        const interval = 1000 / frameRate();
        nextDraw =
          (nextDraw === undefined || timestamp - nextDraw >= interval ? timestamp : nextDraw) +
          interval;
        consumer.draw();
      };
      request = window.requestAnimationFrame(frame);
      onCleanup(() => {
        window.cancelAnimationFrame(request);
        tap?.dispose();
        consumer.dispose();
      });
    },
    { immediate: true, flush: "sync" },
  );

  return { available, failed, reducedMotion };
}
