import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createApp,
  defineComponent,
  h,
  nextTick,
  ref,
  shallowReactive,
  vaporInteropPlugin,
} from "vue";
import NowPlayingAmbient from "../components/NowPlayingAmbient.vue";
import type { AmbientSurfaceTokens } from "../lib/artwork-colors";
import type { AudioRoute } from "../lib/audio-processing";

const bins = new Uint8Array(128).fill(128);
const node = {
  fftSize: 2048,
  frequencyBinCount: 128,
  getByteFrequencyData: vi.fn((target: Uint8Array) => target.set(bins.subarray(0, target.length))),
} as unknown as AnalyserNode;
const release = vi.fn();
const player = shallowReactive({
  audioRoute: "native" as AudioRoute,
  playing: true,
  createAudioAnalyser: vi.fn(() => ({ node, dispose: release })),
});
vi.mock("../stores/player", () => ({ usePlayerStore: () => player }));

const pending = new Map<number, FrameRequestCallback>();
let root: HTMLElement;
let hidden: boolean;
let motion: EventTarget & { matches: boolean };

beforeEach(() => {
  hidden = false;
  motion = Object.assign(new EventTarget(), { matches: false });
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.stubGlobal("matchMedia", () => motion);
  let id = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    pending.set(++id, cb);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => void pending.delete(id));
  player.audioRoute = "native";
  player.playing = true;
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  root.remove();
  pending.clear();
  document.documentElement.classList.remove("dark");
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function tickFrame(timestamp: number) {
  const callbacks = Array.from(pending.values());
  pending.clear();
  for (const callback of callbacks) callback(timestamp);
}

describe("NowPlayingAmbient", () => {
  it("stays free of Web Audio on native playback, connects only when Web Audio is active, and releases cleanly", async () => {
    const motionActive = ref(true);
    const audioReactive = ref(true);
    const surfaces: AmbientSurfaceTokens[] = [];

    const Host = defineComponent({
      setup() {
        return () =>
          h(NowPlayingAmbient, {
            motionActive: motionActive.value,
            audioReactive: audioReactive.value,
            onSurface: (tokens: AmbientSurfaceTokens) => surfaces.push(tokens),
          });
      },
    });
    const hostApp = createApp(Host).use(vaporInteropPlugin);
    hostApp.mount(root);
    await nextTick();

    const backdrop = root.querySelector<HTMLElement>(".now-playing-ambient")!;
    const latestSurface = () => surfaces[surfaces.length - 1]!;
    expect(backdrop.dataset.animating).toBe("true");
    expect(surfaces.length).toBeGreaterThanOrEqual(1);
    expect(latestSurface().background).toMatch(/^#[0-9a-f]{6}$/);
    expect(player.createAudioAnalyser).not.toHaveBeenCalled();
    expect(pending.size).toBe(0);

    // Activating Web Audio starts subtle low-rate energy sampling.
    player.audioRoute = "bypass";
    await nextTick();
    expect(player.createAudioAnalyser).toHaveBeenCalledTimes(1);
    expect(pending.size).toBe(1);
    tickFrame(0);
    await nextTick();
    expect(Number(backdrop.style.getPropertyValue("--ambient-energy"))).toBeGreaterThan(0);

    // Turning off audio reactivity disposes the analyser and resets energy.
    audioReactive.value = false;
    await nextTick();
    expect(release).toHaveBeenCalledTimes(1);
    expect(pending.size).toBe(0);
    expect(backdrop.style.getPropertyValue("--ambient-energy")).toBe("0");

    // Re-enabling reconnects; hiding tab or suspending motionActive releases immediately.
    audioReactive.value = true;
    await nextTick();
    expect(player.createAudioAnalyser).toHaveBeenCalledTimes(2);
    expect(pending.size).toBe(1);

    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await nextTick();
    expect(release).toHaveBeenCalledTimes(2);
    expect(pending.size).toBe(0);

    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await nextTick();
    expect(player.createAudioAnalyser).toHaveBeenCalledTimes(3);

    motionActive.value = false;
    await nextTick();
    expect(backdrop.dataset.animating).toBe("false");
    expect(release).toHaveBeenCalledTimes(3);
    expect(pending.size).toBe(0);

    // Theme class mutation recalculates ambient tokens for dark mode.
    const lightBg = latestSurface().background;
    document.documentElement.classList.add("dark");
    await vi.waitFor(() => expect(latestSurface().background).not.toBe(lightBg));

    hostApp.unmount();
  });
});
