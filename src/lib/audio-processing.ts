import { EQ_FREQUENCIES, equalizerBands, type EqualizerSettings } from "./equalizer";

const RAMP_SECONDS = 0.025;
export const AUDIO_RESUME_TIMEOUT = 1000;

export type AudioRoute =
  | "native"
  | "starting"
  | "equalizer"
  | "bypass"
  | "interrupted"
  | "fallback";

export interface AudioAnalyser {
  readonly node: AnalyserNode;
  dispose(): void;
}

const toAmplitude = (decibels: number) => 10 ** (decibels / 20);

function smooth(param: AudioParam, value: number, now: number, immediate: boolean): void {
  param.cancelScheduledValues(now);
  if (immediate) param.setValueAtTime(value, now);
  else param.setTargetAtTime(value, now, RAMP_SECONDS / 5);
}

function peakCurve(): Float32Array<ArrayBuffer> {
  // A WaveShaper clamps its input to [-1, 1]. Join a smooth knee to the identity
  // curve at 0.9 and limit the output to 0.95, including samples above full scale.
  const curve = new Float32Array(2049);
  for (let index = 0; index < curve.length; index++) {
    const input = (2 * index) / (curve.length - 1) - 1;
    const magnitude = Math.abs(input);
    const excess = Math.max(0, magnitude - 0.9);
    curve[index] = Math.sign(input) * (magnitude - 5 * excess ** 2);
  }
  return curve;
}

export function createAudioProcessing() {
  const context = new AudioContext({ latencyHint: "playback" });
  try {
    const input = context.createGain();
    const dry = context.createGain();
    const wet = context.createGain();
    const preamp = context.createGain();
    const output = context.createGain();
    const peak = context.createWaveShaper();
    peak.curve = peakCurve();
    const filters = EQ_FREQUENCIES.map((hz) => {
      const filter = context.createBiquadFilter();
      filter.type = "peaking";
      filter.frequency.value = Math.min(hz, context.sampleRate * 0.49);
      filter.Q.value = Math.SQRT2;
      return filter;
    });
    input.connect(dry).connect(output);
    let last: AudioNode = input.connect(preamp);
    for (const filter of filters) last = last.connect(filter);
    last.connect(peak).connect(wet).connect(output);
    output.connect(context.destination);
    let source: MediaElementAudioSourceNode | undefined;
    let resumeRequest: Promise<boolean> | undefined;
    let cancelResume: (() => void) | undefined;
    let disposed = false;
    const taps = new Set<AudioAnalyser>();

    function resume(): Promise<boolean> {
      if (context.state === "running") return Promise.resolve(true);
      if (disposed || context.state === "closed") return Promise.resolve(false);
      // Autoplay restrictions may leave resume() pending indefinitely.
      resumeRequest ??= new Promise<boolean>((resolve) => {
        const finish = (running: boolean) => {
          clearTimeout(timeout);
          resolve(running);
        };
        const timeout = setTimeout(() => finish(false), AUDIO_RESUME_TIMEOUT);
        cancelResume = () => finish(false);
        try {
          void context.resume().then(
            () => finish(context.state === "running"),
            () => finish(false),
          );
        } catch {
          finish(false);
        }
      }).finally(() => {
        resumeRequest = undefined;
        cancelResume = undefined;
      });
      return resumeRequest;
    }

    return {
      context,
      resume,
      get attached() {
        return source !== undefined;
      },
      attach(audio: HTMLAudioElement) {
        source = context.createMediaElementSource(audio);
        source.connect(input);
      },
      apply(settings: EqualizerSettings, immediate = false) {
        const now = context.currentTime;
        const bands = equalizerBands(settings);
        // Give the largest boost headroom. The peak stage catches overlapping
        // bands and transients, as well as positive user preamp gain.
        smooth(preamp.gain, toAmplitude(settings.preamp - Math.max(0, ...bands)), now, immediate);
        filters.forEach((filter, index) => smooth(filter.gain, bands[index]!, now, immediate));
        smooth(dry.gain, settings.enabled ? 0 : 1, now, immediate);
        smooth(wet.gain, settings.enabled ? 1 : 0, now, immediate);
      },
      createAnalyser(): AudioAnalyser {
        const node = context.createAnalyser();
        output.connect(node);
        const tap = {
          node,
          dispose() {
            if (taps.delete(tap)) output.disconnect(node);
          },
        };
        taps.add(tap);
        return tap;
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        cancelResume?.();
        for (const tap of taps) tap.dispose();
        source?.disconnect();
        output.disconnect();
        if (context.state !== "closed") void context.close().catch(() => {});
      },
    };
  } catch (error) {
    void context.close().catch(() => {});
    throw error;
  }
}
