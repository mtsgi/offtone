import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AUDIO_RESUME_TIMEOUT } from "../lib/audio-processing";
import {
  DEFAULT_EQUALIZER,
  equalizerBands,
  EQ_FREQUENCIES,
  loadEqualizer,
  saveEqualizer,
} from "../lib/equalizer";
import type { Track } from "../lib/library";
import { createPlayer } from "../lib/player";
import { deferred } from "./deferred";

function param() {
  return {
    value: 1,
    cancelScheduledValues: vi.fn(),
    setValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
  };
}

function node() {
  return { connect: vi.fn(<T>(target: T) => target), disconnect: vi.fn() };
}
type TestGain = ReturnType<typeof node> & { gain: ReturnType<typeof param> };
type TestFilter = TestGain & {
  type: string;
  frequency: ReturnType<typeof param>;
  Q: ReturnType<typeof param>;
};

class TestContext extends EventTarget {
  static instances: TestContext[] = [];
  state = "running";
  sampleRate = 48_000;
  currentTime = 0;
  destination = node();
  source = node();
  gains: TestGain[] = [];
  filters: TestFilter[] = [];
  peak = { ...node(), curve: null as Float32Array | null };
  createWaveShaper = () => this.peak;
  createMediaElementSource = vi.fn((_audio: HTMLAudioElement) => this.source);
  createAnalyser = () => node();
  close = vi.fn(async () => this.changeState("closed"));
  resume = vi.fn(async () => this.changeState("running"));

  constructor() {
    super();
    TestContext.instances.push(this);
  }
  changeState(value: string) {
    this.state = value;
    this.dispatchEvent(new Event("statechange"));
  }
  createGain() {
    const gain = { ...node(), gain: param() };
    this.gains.push(gain);
    return gain;
  }
  createBiquadFilter() {
    const filter = { ...node(), type: "", gain: param(), frequency: param(), Q: param() };
    this.filters.push(filter);
    return filter;
  }
}

function audioElement() {
  const element = document.createElement("audio");
  let paused = true;
  Object.defineProperties(element, {
    paused: { get: () => paused },
    duration: { value: 120 },
  });
  const play = vi.fn(async () => {
    paused = false;
    element.dispatchEvent(new Event("play"));
    element.dispatchEvent(new Event("playing"));
  });
  element.pause = vi.fn(() => {
    paused = true;
    element.dispatchEvent(new Event("pause"));
  });
  element.load = vi.fn();
  return Object.assign(element, { play });
}

function reachTrackEnd(audio: HTMLAudioElement) {
  audio.currentTime = audio.duration;
  Object.defineProperty(audio, "ended", { configurable: true, value: true });
  audio.pause(); // The browser may deliver pause before the queued ended event.
}

function track(name: string): Track {
  return {
    name,
    path: name,
    handle: {
      getFile: vi.fn(async () => new File(["audio"], name)),
    } as unknown as FileSystemFileHandle,
  };
}

const enabled = { ...DEFAULT_EQUALIZER, enabled: true };
const createUrl = vi.fn(() => "blob:audio");
const revokeUrl = vi.fn();
let player: ReturnType<typeof createPlayer> | undefined;

beforeEach(() => {
  TestContext.instances = [];
  vi.stubGlobal("AudioContext", TestContext);
  vi.stubGlobal("Audio", function () {
    return audioElement();
  });
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: createUrl,
      revokeObjectURL: revokeUrl,
    }),
  );
  localStorage.clear();
});

afterEach(() => {
  player?.dispose();
  player = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("equalizer settings", () => {
  it("defaults to off, restores the selected preset and custom curve, and normalizes stored values", () => {
    expect(loadEqualizer()).toEqual(DEFAULT_EQUALIZER);
    const settings = {
      ...enabled,
      preset: "bass",
      customBands: [4, 1, -2, 0, 0, 0, 0, 0, 5, 7],
      preamp: -3,
    } as const;
    expect(saveEqualizer(settings)).toBe(true);
    expect(loadEqualizer()).toEqual(settings);
    expect(equalizerBands(loadEqualizer()).slice(0, 2)).toEqual([6, 5]);
    localStorage.setItem(
      "offtone-equalizer",
      JSON.stringify({
        enabled: 1,
        preset: "custom",
        customBands: [20, -24, null, "1"],
        preamp: 14,
      }),
    );
    expect(loadEqualizer()).toEqual({
      enabled: false,
      preset: "custom",
      customBands: [12, -12, 0, 0, 0, 0, 0, 0, 0, 0],
      preamp: 12,
    });
    localStorage.setItem("offtone-equalizer", "{");
    expect(loadEqualizer()).toEqual(DEFAULT_EQUALIZER);
  });
});

describe("player audio routing", () => {
  it("stays native by default and reuses one context and source across EQ changes and tracks", async () => {
    const audio = audioElement();
    player = createPlayer(audio);
    player.setTracks([track("first.mp3"), track("second.mp3")]);
    await player.playAt(0);
    expect(TestContext.instances).toHaveLength(0);
    expect(player.getState().audioRoute).toBe("native");

    player.setEqualizer(enabled, true);
    expect(await player.activateAudioProcessing()).toBe(true);
    const graph = TestContext.instances[0]!;
    expect(graph.createMediaElementSource).toHaveBeenCalledExactlyOnceWith(audio);
    expect(graph.filters.map((filter) => filter.frequency.value)).toEqual(EQ_FREQUENCIES);
    expect(graph.peak.curve?.[2048]).toBeCloseTo(0.95);
    const tap = player.createAudioAnalyser()!;
    const output = graph.gains[4]!;
    expect(output.connect).toHaveBeenCalledWith(tap.node);
    tap.dispose();
    expect(output.disconnect).toHaveBeenCalledWith(tap.node);

    const { queue, currentId } = player.getState();
    const bass = { ...enabled, preset: "bass", preamp: -2 } as const;
    player.setEqualizer(bass);
    expect(graph.filters[0]!.gain.setTargetAtTime).toHaveBeenLastCalledWith(6, 0, 0.005);
    expect(graph.gains[3]!.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      10 ** (-8 / 20),
      0,
      0.005,
    );
    player.setEqualizer({ ...bass, enabled: false });
    expect(player.getState()).toMatchObject({ audioRoute: "bypass", currentId, playing: true });
    expect(graph.gains[1]!.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 0, 0.005);
    expect(graph.gains[2]!.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, 0.005);
    expect(audio.play).toHaveBeenCalledOnce();
    expect(player.getState().queue).toBe(queue);

    await player.playAt(1);
    expect(TestContext.instances).toHaveLength(1);
    expect(graph.createMediaElementSource).toHaveBeenCalledOnce();
    expect(player.getState()).toMatchObject({ index: 1, playing: true, audioRoute: "bypass" });
    const activeTap = player.createAudioAnalyser()!;
    player.dispose();
    player = undefined;
    expect(output.disconnect).toHaveBeenCalledWith(activeTap.node);
    expect(graph.close).toHaveBeenCalledOnce();
  });

  it("does not attach while autoplay is blocked or while a context is still starting", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "AudioContext",
      class extends TestContext {
        override state = "suspended";
        override resume = vi.fn(() => new Promise<void>(() => {}));
      },
    );
    const audio = audioElement();
    player = createPlayer(audio, undefined, enabled);
    player.setTracks([track("first.mp3")]);

    const activation = { isActive: false };
    Object.defineProperty(navigator, "userActivation", { configurable: true, value: activation });
    try {
      await player.playAt(0);
      expect(TestContext.instances).toHaveLength(0);
      activation.isActive = true;
      const ready = player.activateAudioProcessing();
      const graph = TestContext.instances[0]!;
      expect(player.getState()).toMatchObject({ audioRoute: "starting", playing: true });
      expect(graph.createMediaElementSource).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(AUDIO_RESUME_TIMEOUT);
      expect(await ready).toBe(false);
      expect(graph.createMediaElementSource).not.toHaveBeenCalled();
      expect(graph.close).toHaveBeenCalledOnce();
      expect(player.getState()).toMatchObject({ audioRoute: "fallback", playing: true });
      expect(audio.play).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(navigator, "userActivation");
    }
  });

  it("cancels an in-flight graph when EQ is turned off", async () => {
    vi.stubGlobal(
      "AudioContext",
      class extends TestContext {
        override state = "suspended";
        override resume = vi.fn(() => new Promise<void>(() => {}));
      },
    );
    player = createPlayer(audioElement(), undefined, enabled);
    const ready = player.activateAudioProcessing();
    const graph = TestContext.instances[0]!;
    player.setEqualizer(DEFAULT_EQUALIZER);
    expect(await ready).toBe(false);
    expect(graph.createMediaElementSource).not.toHaveBeenCalled();
    expect(graph.close).toHaveBeenCalledOnce();
    expect(player.getState().audioRoute).toBe("native");
  });

  it("resumes an interrupted graph or restores native output with the same queue, position, history and sleep timer", async () => {
    vi.useFakeTimers();
    const audio = audioElement();
    const native = audioElement();
    const makeNative = vi.fn(function () {
      return native;
    });
    vi.stubGlobal("Audio", makeNative);
    const qualify = vi.fn();
    const begin = vi.fn(() => qualify);
    const media = { playbackState: "none", metadata: null, setActionHandler: vi.fn() };
    Object.defineProperty(navigator, "mediaSession", { configurable: true, value: media });
    try {
      player = createPlayer(audio, begin, enabled);
      const first = track("first.mp3");
      const getFile = vi.spyOn(first.handle, "getFile");
      player.setTracks([first, track("second.mp3")]);
      await player.playAt(0);
      const graph = TestContext.instances[0]!;
      audio.currentTime = 18;
      audio.dispatchEvent(new Event("timeupdate"));
      player.setVolume(0.6);

      graph.changeState("interrupted");
      expect(graph.resume).toHaveBeenCalledOnce();
      expect(player.getState().audioRoute).toBe("equalizer");
      expect(makeNative).not.toHaveBeenCalled();
      await Promise.resolve();

      player.setSleepTimer("track-end");
      const { currentId, queue, order, sleepTimer } = player.getState();
      graph.resume.mockImplementation(() => new Promise<void>(() => {}));
      graph.changeState("suspended");
      expect(player.getState().audioRoute).toBe("interrupted");
      await vi.advanceTimersByTimeAsync(AUDIO_RESUME_TIMEOUT);
      expect(player.getState()).toMatchObject({
        currentId,
        sleepTimer,
        currentTime: 18,
        playing: true,
        audioRoute: "fallback",
      });
      expect(player.getState().queue).toBe(queue);
      expect(player.getState().order).toBe(order);
      expect(native.volume).toBe(0.6);
      expect(native.currentTime).toBe(18);
      expect(native.src).toBe("blob:audio");
      expect(audio.paused).toBe(true);
      expect(audio.hasAttribute("src")).toBe(false);
      expect(graph.close).toHaveBeenCalledOnce();
      expect(revokeUrl).not.toHaveBeenCalled();
      expect(getFile).toHaveBeenCalledOnce();
      expect(media.playbackState).toBe("playing");
      expect(begin).toHaveBeenCalledOnce();
      native.currentTime = 31;
      native.dispatchEvent(new Event("timeupdate"));
      expect(qualify).toHaveBeenCalledOnce();
      expect(player.capturePlayback("root").position).toBe(31);

      Object.defineProperty(native, "ended", { value: true });
      native.dispatchEvent(new Event("ended"));
      expect(player.getState()).toMatchObject({ currentId, sleepTimer: null, playing: false });
      expect(media.playbackState).toBe("paused");
    } finally {
      Reflect.deleteProperty(navigator, "mediaSession");
    }
  });

  it("retries from the same position if native playback is blocked during fallback", async () => {
    const audio = audioElement();
    const native = audioElement();
    vi.mocked(native.play).mockRejectedValueOnce(
      new DOMException("gesture required", "NotAllowedError"),
    );
    vi.stubGlobal("Audio", function () {
      return native;
    });
    player = createPlayer(audio, undefined, enabled);
    player.setTracks([track("first.mp3")]);
    await player.playAt(0);
    audio.currentTime = 25;
    TestContext.instances[0]!.changeState("closed");
    await Promise.resolve();

    expect(player.getState()).toMatchObject({ playing: false, audioRoute: "fallback" });
    expect(player.getState().error).toContain("もう一度");
    await player.toggle();
    expect(player.getState()).toMatchObject({ playing: true, currentTime: 25, error: "" });
    expect(createUrl).toHaveBeenCalledOnce();
    expect(TestContext.instances).toHaveLength(1);
  });

  it("lets a pending file read complete on the replacement element after the context closes", async () => {
    const audio = audioElement();
    const native = audioElement();
    vi.stubGlobal("Audio", function () {
      return native;
    });
    player = createPlayer(audio, undefined, enabled);
    const file = deferred<File>();
    const second = track("second.mp3");
    vi.spyOn(second.handle, "getFile").mockReturnValue(file.promise);
    player.setTracks([track("first.mp3"), second]);
    await player.playAt(0);

    const pending = player.playAt(1);
    TestContext.instances[0]!.changeState("closed");
    expect(native.play).not.toHaveBeenCalled();
    file.resolve(new File(["audio"], second.name));
    await pending;

    expect(native.play).toHaveBeenCalledOnce();
    expect(audio.play).toHaveBeenCalledOnce();
    expect(revokeUrl).toHaveBeenCalledOnce();
    expect(player.getState()).toMatchObject({ index: 1, playing: true, audioRoute: "fallback" });
  });

  it.each(["native", "fallback"] as const)(
    "keeps the finished track stopped when switching to %s until playback restarts",
    async (route) => {
      const audio = audioElement();
      const native = audioElement();
      vi.stubGlobal("Audio", function () {
        return native;
      });
      player = createPlayer(audio, undefined, enabled);
      player.setTracks([track("first.mp3"), track("last.mp3")]);
      await player.playAt(1);
      const { currentId, queue, order } = player.getState();
      reachTrackEnd(audio);
      audio.dispatchEvent(new Event("ended"));
      expect(player.getState()).toMatchObject({ currentId, playing: false, currentTime: 120 });

      player.setRepeat("all");
      if (route === "native") player.stopAudioProcessing();
      else TestContext.instances[0]!.changeState("closed");

      expect(player.getState()).toMatchObject({
        audioRoute: route,
        currentId,
        playing: false,
        currentTime: 120,
        repeat: "all",
      });
      expect(player.getState().queue).toBe(queue);
      expect(player.getState().order).toBe(order);
      expect(native.currentTime).toBe(120);
      expect(native.play).not.toHaveBeenCalled();
      expect(createUrl).toHaveBeenCalledOnce();
      expect(revokeUrl).not.toHaveBeenCalled();

      await player.toggle();
      expect(player.getState()).toMatchObject({ currentId, playing: true });
      reachTrackEnd(native);
      native.dispatchEvent(new Event("ended"));
      await vi.waitFor(() => expect(player?.getState()).toMatchObject({ index: 0, playing: true }));
    },
  );

  it("advances only once if the element is replaced before the queued ended event", async () => {
    const audio = audioElement();
    const native = audioElement();
    vi.stubGlobal("Audio", function () {
      return native;
    });
    player = createPlayer(audio, undefined, enabled);
    player.setTracks([track("first.mp3"), track("second.mp3"), track("third.mp3")]);
    await player.playAt(0);
    reachTrackEnd(audio);
    expect(player.getState()).toMatchObject({ index: 0, playing: false, currentTime: 120 });

    TestContext.instances[0]!.changeState("closed");
    audio.dispatchEvent(new Event("ended"));

    await vi.waitFor(() =>
      expect(player?.getState()).toMatchObject({ index: 1, playing: true, audioRoute: "fallback" }),
    );
    expect(native.play).toHaveBeenCalledOnce();
    expect(createUrl).toHaveBeenCalledTimes(2);
    expect(revokeUrl).toHaveBeenCalledOnce();
  });

  it("honors a track-end sleep timer if the element is replaced before the ended event", async () => {
    const audio = audioElement();
    const native = audioElement();
    vi.stubGlobal("Audio", function () {
      return native;
    });
    player = createPlayer(audio, undefined, enabled);
    player.setTracks([track("first.mp3"), track("second.mp3")]);
    await player.playAt(0);
    player.setRepeat("one");
    player.setSleepTimer("track-end");
    reachTrackEnd(audio);

    player.stopAudioProcessing();
    audio.dispatchEvent(new Event("ended"));

    expect(player.getState()).toMatchObject({
      audioRoute: "native",
      index: 0,
      playing: false,
      sleepTimer: null,
      currentTime: 120,
    });
    expect(native.play).not.toHaveBeenCalled();
    expect(createUrl).toHaveBeenCalledOnce();
  });

  it("keeps a track paused when switching output after seeking to the end while paused", async () => {
    const audio = audioElement();
    const native = audioElement();
    vi.stubGlobal("Audio", function () {
      return native;
    });
    player = createPlayer(audio, undefined, enabled);
    player.setTracks([track("first.mp3"), track("second.mp3")]);
    await player.playAt(0);
    await player.toggle();
    player.seek(120);
    Object.defineProperty(audio, "ended", { configurable: true, value: true });

    player.stopAudioProcessing();
    Object.defineProperty(native, "ended", { configurable: true, value: true });
    native.dispatchEvent(new Event("ended"));

    expect(player.getState()).toMatchObject({
      audioRoute: "native",
      index: 0,
      playing: false,
      currentTime: 120,
    });
    expect(native.play).not.toHaveBeenCalled();
    expect(createUrl).toHaveBeenCalledOnce();
  });
});
