import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  shallowRef,
  useId,
  watch,
  type InjectionKey,
  type Ref,
} from "vue";

export const layerHistoryKey: InjectionKey<{
  layers: Readonly<Ref<readonly string[]>>;
  push: (id: string) => void;
  dismiss: (id: string) => void;
}> = Symbol("view-layers");

// Components mounted outside the application shell can still open their own dialog.
export function useViewLayer(name: string, fallback?: () => HTMLElement | null | undefined) {
  const id = name + useId();
  const history = inject(layerHistoryKey, undefined);
  const local = shallowRef(false);
  const open = computed(() => (history ? history.layers.value.includes(id) : local.value));
  let opener: HTMLElement | null = null;
  function show(trigger?: HTMLElement) {
    if (open.value) return;
    opener =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (history) history.push(id);
    else local.value = true;
  }
  function close() {
    if (history) history.dismiss(id);
    else local.value = false;
  }
  watch(open, async (value) => {
    if (value) return;
    await nextTick();
    const target =
      opener?.isConnected && !opener.closest("[hidden],[inert]") ? opener : fallback?.();
    target?.focus({ preventScroll: true });
  });
  onBeforeUnmount(close);
  return { open, show, close };
}
