import type { Track } from "./library";

export type BeginHistoryAttempt = (track: Track) => (() => void) | undefined;

export interface ListeningFlushSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly listenedMs: number;
}

export interface ListeningSessionCallbacks {
  qualify?: () => void;
  onListening?: (segments: ListeningFlushSegment[]) => void;
}

export type BeginPlaybackObservation = (
  track: Track,
) => (() => void) | ListeningSessionCallbacks | undefined;

export interface ObservePlaybackOptions {
  /** Minimum buffered listening time (ms) before periodic flushing. Defaults to 30s. */
  flushThresholdMs?: number;
  /** Minimum buffered listening time (ms) to flush on pause. Defaults to 1s. */
  pauseFlushMinMs?: number;
  /** Clock provider for deterministic testing. */
  now?: () => number;
}

const DEFAULT_FLUSH_THRESHOLD_MS = 30_000;
const DEFAULT_PAUSE_FLUSH_MIN_MS = 1_000;

/**
 * Measure forward media progress while the element is actively playing.
 * Tracks both one-shot play count qualification and continuous actual listening duration.
 */
export function observePlaybackHistory(
  audio: HTMLAudioElement,
  begin: BeginPlaybackObservation,
  options: ObservePlaybackOptions = {},
) {
  const flushThresholdMs = options.flushThresholdMs ?? DEFAULT_FLUSH_THRESHOLD_MS;
  const pauseFlushMinMs = options.pauseFlushMinMs ?? DEFAULT_PAUSE_FLUSH_MIN_MS;
  const now = options.now ?? (() => Date.now());

  let active = false;
  let qualify: (() => void) | undefined;
  let onListening: ((segments: ListeningFlushSegment[]) => void) | undefined;
  let listened = 0;
  let position: number | undefined;
  let rate = 1;
  let outputAvailable = true;
  let bufferedSegments: ListeningFlushSegment[] = [];
  let bufferedMs = 0;
  let fractionalMs = 0;

  function flushBuffer(force: boolean) {
    if (!onListening) {
      bufferedSegments = [];
      bufferedMs = 0;
      return;
    }
    const minMs = force ? 1 : pauseFlushMinMs;
    if (bufferedMs < minMs || !bufferedSegments.length) return;
    const segments = bufferedSegments;
    bufferedSegments = [];
    bufferedMs = 0;
    onListening(segments);
  }

  function sample() {
    if (!active || position === undefined || audio.seeking || audio.error) return;
    const next = audio.currentTime;
    if (!Number.isFinite(next)) return;
    const deltaMedia = Math.max(0, next - position);
    position = next;

    const duration = audio.duration;
    // Ignore impossible forward jumps exceeding the track duration in a single sample.
    if (Number.isFinite(duration) && duration > 0 && deltaMedia > duration + 1) return;

    if (rate > 0 && deltaMedia > 0) {
      const deltaSec = deltaMedia / rate;
      listened += deltaSec;

      if (onListening) {
        const exactMs = deltaSec * 1000 + fractionalMs;
        const wholeMs = Math.floor(exactMs);
        fractionalMs = exactMs - wholeMs;
        if (wholeMs > 0) {
          const endMs = now();
          const startMs = endMs - wholeMs;
          bufferedSegments.push({ startMs, endMs, listenedMs: wholeMs });
          bufferedMs += wholeMs;
        }
      }
    }

    if (qualify) {
      const threshold = Number.isFinite(duration) && duration > 0 ? Math.min(30, duration / 2) : 30;
      if (listened >= threshold) {
        const record = qualify;
        qualify = undefined;
        record();
      }
    }

    if (bufferedMs >= flushThresholdMs) {
      flushBuffer(true);
    }
  }

  function resume() {
    if (!outputAvailable || !active || audio.paused || audio.seeking || audio.ended || audio.error)
      return;
    position ??= audio.currentTime;
    rate = audio.playbackRate;
  }

  function suspend(flushMode: "none" | "pause" | "force" = "none") {
    sample();
    position = undefined;
    if (flushMode === "pause") flushBuffer(false);
    else if (flushMode === "force") flushBuffer(true);
  }

  function progress() {
    if (!audio.paused) sample();
  }

  function flush() {
    progress();
    flushBuffer(true);
  }

  function onSeeked() {
    if (audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) resume();
  }

  function onRateChange() {
    progress();
    rate = audio.playbackRate;
  }

  function finish() {
    suspend("force");
    active = false;
    qualify = undefined;
    onListening = undefined;
    bufferedSegments = [];
    bufferedMs = 0;
    fractionalMs = 0;
  }

  const events = {
    playing: resume,
    timeupdate: progress,
    durationchange: progress,
    ratechange: onRateChange,
    waiting: () => suspend("none"),
    pause: () => {
      if (audio.paused) suspend("pause");
    },
    seeking: () => {
      position = undefined;
    },
    seeked: onSeeked,
    ended: () => {
      if (audio.ended) finish();
    },
  };
  function listen(method: "addEventListener" | "removeEventListener") {
    for (const [type, handler] of Object.entries(events)) audio[method](type, handler);
  }
  listen("addEventListener");

  return {
    start(track: Track) {
      if (active) finish();
      const result = begin(track);
      if (typeof result === "function") {
        qualify = result;
        onListening = undefined;
      } else {
        qualify = result?.qualify;
        onListening = result?.onListening;
      }
      active = Boolean(qualify || onListening);
      listened = 0;
      position = undefined;
      bufferedSegments = [];
      bufferedMs = 0;
      fractionalMs = 0;
    },
    progress,
    flush,
    suspendForSeek() {
      suspend("none");
    },
    finish,
    replaceAudio(next: HTMLAudioElement) {
      suspend("none");
      listen("removeEventListener");
      audio = next;
      listen("addEventListener");
    },
    setOutputAvailable(available: boolean) {
      if (outputAvailable === available) return;
      outputAvailable = available;
      if (available) resume();
      else suspend("none");
    },
    dispose() {
      finish();
      listen("removeEventListener");
    },
  };
}
