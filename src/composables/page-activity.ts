import { onScopeDispose, readonly, ref } from "vue";

/**
 * Observe page visibility, lifecycle freeze/pagehide events, and reduced
 * motion preference so animations and audio taps suspend reliably.
 */
export function usePageActivity() {
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const reducedMotion = ref(motion?.matches ?? false);
  const visible = ref(!document.hidden);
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

  return {
    visible: readonly(visible),
    reducedMotion: readonly(reducedMotion),
  };
}
