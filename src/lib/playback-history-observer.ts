import type { Track } from "./library";

export type BeginHistoryAttempt = (track: Track) => (() => void) | undefined;

/** Measure forward media progress while the element is actively playing. */
export function observePlaybackHistory(audio: HTMLAudioElement, begin: BeginHistoryAttempt) {
  let qualify: (() => void) | undefined;
  let listened = 0;
  let position: number | undefined;
  let rate = 1;
  let outputAvailable = true;

  function sample() {
    if (!qualify || position === undefined || audio.seeking || audio.error) return;
    const next = audio.currentTime;
    if (!Number.isFinite(next)) return;
    if (rate > 0) listened += Math.max(0, next - position) / rate;
    position = next;

    const duration = audio.duration;
    const threshold = Number.isFinite(duration) && duration > 0 ? Math.min(30, duration / 2) : 30;
    if (listened >= threshold) {
      const record = qualify;
      qualify = undefined;
      record();
    }
  }

  function resume() {
    if (!outputAvailable || !qualify || audio.paused || audio.seeking || audio.ended || audio.error)
      return;
    position ??= audio.currentTime;
    rate = audio.playbackRate;
  }

  function suspend() {
    sample();
    position = undefined;
  }

  function progress() {
    if (!audio.paused) sample();
  }

  function onSeeked() {
    if (audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) resume();
  }

  function onRateChange() {
    progress();
    rate = audio.playbackRate;
  }

  function finish() {
    suspend();
    qualify = undefined;
  }

  const events = {
    playing: resume,
    timeupdate: progress,
    durationchange: progress,
    ratechange: onRateChange,
    waiting: suspend,
    pause: () => {
      if (audio.paused) suspend();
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
      qualify = begin(track);
      listened = 0;
      position = undefined;
    },
    progress,
    finish,
    replaceAudio(next: HTMLAudioElement) {
      suspend();
      listen("removeEventListener");
      audio = next;
      listen("addEventListener");
    },
    setOutputAvailable(available: boolean) {
      if (outputAvailable === available) return;
      outputAvailable = available;
      if (available) resume();
      else suspend();
    },
    dispose() {
      listen("removeEventListener");
    },
  };
}
