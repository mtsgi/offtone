import { onScopeDispose, ref } from "vue";

export function useWideLayout() {
  const media = window.matchMedia?.("(min-width: 1024px)");
  const wide = ref(media?.matches ?? false);
  const resize = () => {
    wide.value = !!media?.matches;
  };
  media?.addEventListener("change", resize);
  onScopeDispose(() => media?.removeEventListener("change", resize));
  return wide;
}
