import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { effectScope, ref, shallowReactive, type EffectScope } from "vue";
import { useAudioFrames } from "../composables/audio-frames";
import type { AudioRoute } from "../lib/audio-processing";

const node = {} as AnalyserNode;
const release = vi.fn();
const player = shallowReactive({
  audioRoute: "native" as AudioRoute,
  playing: true,
  createAudioAnalyser: vi.fn(() => ({ node, dispose: release })),
});
vi.mock("../stores/player", () => ({ usePlayerStore: () => player }));

const pending = new Map<number, FrameRequestCallback>();
let scope: EffectScope;
let hidden: boolean;
let motion: EventTarget & { matches: boolean };
const draw = vi.fn();
const dispose = vi.fn();
const connect = vi.fn((_node: AnalyserNode) => ({ draw, dispose }));

beforeEach(() => {
  hidden = false;
  motion = Object.assign(new EventTarget(), { matches: false });
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.stubGlobal("matchMedia", () => motion);
  let id = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => {
    pending.set(++id, frame);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => void pending.delete(id));
  player.audioRoute = "native";
  player.playing = true;
  scope = effectScope();
});

afterEach(() => {
  scope.stop();
  pending.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function start(rate = 30) {
  const active = ref(true);
  const fps = ref(rate);
  scope.run(() =>
    useAudioFrames(
      () => active.value,
      () => fps.value,
      connect,
    ),
  );
  return { active, fps };
}

function tick(timestamp: number) {
  const callbacks = Array.from(pending.values());
  pending.clear();
  for (const callback of callbacks) callback(timestamp);
}

describe("audio frames", () => {
  it("does not acquire a tap for native playback, releases it on fallback, and reconnects to a later graph", () => {
    start();
    expect(player.createAudioAnalyser).not.toHaveBeenCalled();
    expect(pending.size).toBe(0);
    player.audioRoute = "bypass";
    expect(connect).toHaveBeenCalledExactlyOnceWith(node);
    expect(pending.size).toBe(1);
    player.audioRoute = "equalizer";
    expect(player.createAudioAnalyser).toHaveBeenCalledOnce();
    expect(pending.size).toBe(1);

    player.audioRoute = "fallback";
    expect(release).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(pending.size).toBe(0);
    player.audioRoute = "starting";
    expect(pending.size).toBe(0);
    player.audioRoute = "bypass";
    expect(player.createAudioAnalyser).toHaveBeenCalledTimes(2);
    expect(pending.size).toBe(1);
    scope.stop();
    expect(pending.size).toBe(0);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("suspends while paused, closed, in the background or reducing motion", () => {
    player.audioRoute = "bypass";
    const { active } = start();
    function checkSuspend(stop: () => void, resume: () => void) {
      const released = release.mock.calls.length;
      stop();
      expect(pending.size).toBe(0);
      expect(release).toHaveBeenCalledTimes(released + 1);
      resume();
      expect(pending.size).toBe(1);
    }
    checkSuspend(
      () => (player.playing = false),
      () => (player.playing = true),
    );
    checkSuspend(
      () => (active.value = false),
      () => (active.value = true),
    );
    function visibility(value: boolean) {
      hidden = value;
      document.dispatchEvent(new Event("visibilitychange"));
    }
    checkSuspend(
      () => visibility(true),
      () => visibility(false),
    );
    checkSuspend(
      () => window.dispatchEvent(new Event("pagehide")),
      () => window.dispatchEvent(new Event("pageshow")),
    );
    checkSuspend(
      () => document.dispatchEvent(new Event("freeze")),
      () => document.dispatchEvent(new Event("resume")),
    );
    function setMotion(matches: boolean) {
      motion.dispatchEvent(Object.assign(new Event("change"), { matches }));
    }
    checkSuspend(
      () => setMotion(true),
      () => setMotion(false),
    );
  });

  it.each([60, 90, 120, 144])("limits rendering to 30 or 60 fps on a %i Hz display", (hz) => {
    player.audioRoute = "equalizer";
    const { fps } = start();
    for (let index = 0; index < hz; index++) tick((index * 1000) / hz);
    expect(draw).toHaveBeenCalledTimes(30);
    draw.mockClear();
    fps.value = 60;
    for (let index = hz; index < hz * 3; index++) tick((index * 1000) / hz);
    expect(draw).toHaveBeenCalledTimes(120);
    expect(connect).toHaveBeenCalledOnce();
    expect(pending.size).toBe(1);
  });

  it("releases the tap and schedules no frames if the renderer fails to attach", () => {
    player.audioRoute = "bypass";
    connect.mockImplementationOnce(() => {
      throw new Error("2D context unavailable");
    });
    start();
    expect(release).toHaveBeenCalledOnce();
    expect(pending.size).toBe(0);
    expect(player.audioRoute).toBe("bypass");
  });
});
