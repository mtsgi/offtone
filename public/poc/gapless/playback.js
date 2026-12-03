const START_LEAD = 0.06;
const FADE_POLL_MS = 20;
const CONTEXT_TIMEOUT_MS = 3000;

export function usesFade({ mode, fade }) {
  return (mode === "fade" || mode === "buffer") && fade > 0;
}

function observe(signal, subscribe) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let cleanup = () => {};
    function finish(error) {
      signal.removeEventListener("abort", abort);
      cleanup();
      if (error) reject(error);
      else resolve();
    }
    const abort = () => finish(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    cleanup = subscribe(finish);
  });
}

function waitForMedia(audio, target, signal) {
  if (audio.ended || audio.currentTime >= target) return Promise.resolve();
  const events = ["ended", "timeupdate"];
  return observe(signal, (finish) => {
    const check = () => {
      if (audio.ended || audio.currentTime >= target) finish();
    };
    for (const event of events) audio.addEventListener(event, check);
    const poll = Number.isFinite(target) ? setInterval(check, FADE_POLL_MS) : undefined;
    return () => {
      clearInterval(poll);
      for (const event of events) audio.removeEventListener(event, check);
    };
  });
}

function resumeContext(context, signal) {
  const request = context.resume();
  return observe(signal, (finish) => {
    const timer = setTimeout(
      () => finish(new Error("AudioContext の再開がタイムアウトしました。")),
      CONTEXT_TIMEOUT_MS,
    );
    void request.then(() => finish(), finish);
    return () => clearTimeout(timer);
  });
}

function automate(gain, from, to, start, duration, curve) {
  gain.cancelScheduledValues(start);
  if (duration === 0) {
    gain.setValueAtTime(to, start);
  } else if (curve === "linear") {
    gain.setValueAtTime(from, start);
    gain.linearRampToValueAtTime(to, start + duration);
  } else {
    const values = Float32Array.from({ length: 129 }, (_, index) =>
      Math.sin((Math.PI / 2) * (from + ((to - from) * index) / 128)),
    );
    gain.setValueCurveAtTime(values, start, duration);
  }
}

export class Playback {
  #cancel = new AbortController();
  #urls = new Set();
  #decks = [];
  #sources = new Set();
  #commits = [];
  #committed = null;
  #context = null;
  #output = null;
  #decodingBytes = 0;

  constructor(config, fixtures, log) {
    this.config = config;
    this.fixtures = fixtures;
    this.log = log;
  }

  get signal() {
    return this.#cancel.signal;
  }

  stop() {
    this.#cancel.abort();
  }

  position() {
    const context = this.#context;
    while (this.#commits[0]?.commit()) {
      const entry = this.#commits.shift();
      this.#committed = entry;
      this.log("commit", { track: entry.track });
    }
    if (!this.#committed) return null;
    const { track, audio, start, offset, heldSeconds } = this.#committed;
    const seconds = heldSeconds ?? audio?.currentTime ?? context.currentTime - start + offset;
    return { track, seconds: Math.min(this.fixtures.seconds, Math.max(0, seconds)) };
  }

  async run(first, offset) {
    try {
      const { mode } = this.config;
      if (mode === "decode" || mode === "fade" || mode === "buffer") {
        const context = (this.#context = new AudioContext({ latencyHint: "playback" }));
        context.addEventListener("statechange", () =>
          this.log("context", { state: context.state, audioSeconds: context.currentTime }),
        );
        if (mode !== "decode") {
          this.#output = context.createGain();
          this.#output.gain.value = usesFade(this.config) ? 10 ** (this.config.headroom / 20) : 1;
          this.#output.connect(context.destination);
        }
        await resumeContext(context, this.signal);
        this.log("context-ready", {
          sampleRate: context.sampleRate,
          baseLatency: context.baseLatency,
        });
      }
      if (mode === "buffer") await this.#buffers(first, offset);
      else await this.#elements(first, offset);
      this.position();
    } finally {
      this.stop();
      for (const deck of this.#decks) this.#clear(deck);
      for (const source of this.#sources) this.#releaseSource(source);
      for (const url of this.#urls) this.#revoke(url);
      if (this.#context && this.#context.state !== "closed") await this.#context.close();
      this.#committed = null;
      this.#commits.length = 0;
      this.log("released", { urls: this.#urls.size, sources: this.#sources.size });
    }
  }

  #makeDeck() {
    const audio = new Audio();
    audio.preload = "auto";
    const deck = { audio };
    this.#decks.push(deck);
    audio.addEventListener("error", () => {
      if (!deck.clip || !audio.error) return;
      const error = new Error(`曲 ${deck.clip.track + 1} の MediaError ${audio.error.code}`);
      this.#cancel.abort(error);
    });
    audio.addEventListener("canplay", () => {
      if (deck.clip) this.log("canplay", { track: deck.clip.track });
    });
    audio.addEventListener("waiting", () => {
      if (deck.clip) this.log("waiting", { track: deck.clip.track, position: audio.currentTime });
    });
    if (this.config.mode === "fade") {
      const source = this.#context.createMediaElementSource(audio);
      deck.gain = this.#context.createGain();
      source.connect(deck.gain).connect(this.#output);
    }
    return deck;
  }

  #revoke(url) {
    URL.revokeObjectURL(url);
    this.#urls.delete(url);
  }

  #clear(deck) {
    const { audio, clip } = deck;
    if (!clip) return;
    deck.clip = null;
    if (this.#committed?.audio === audio) {
      this.#committed.heldSeconds = audio.currentTime;
      this.#committed.audio = null;
    }
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    this.#revoke(clip.url);
  }

  async #prepare(track, { url = false, decode = false } = {}) {
    const started = performance.now();
    const slot = track % this.fixtures.pilots.length;
    const file = await this.fixtures.getFile(slot);
    const clip = { track };
    this.signal.throwIfAborted();
    if (url) {
      clip.url = URL.createObjectURL(file);
      this.#urls.add(clip.url);
    }
    this.log("prepared", { track, bytes: file.size, ms: performance.now() - started });
    if (decode) {
      const data = await file.arrayBuffer();
      this.signal.throwIfAborted();
      const decoding = performance.now();
      const buffer = await this.#context.decodeAudioData(data);
      this.signal.throwIfAborted();
      const pcmBytes = buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
      this.log("decoded", {
        track,
        ms: performance.now() - decoding,
        ioMs: decoding - started,
        frames: buffer.length,
        sampleRate: buffer.sampleRate,
        channels: buffer.numberOfChannels,
        pcmBytes,
        livePcmBytes: this.#decodingBytes + pcmBytes,
      });
      // The warm decode experiment deliberately discards PCM. The element decodes its own stream.
      if (this.config.mode === "buffer") clip.buffer = buffer;
    }
    return clip;
  }

  #load(deck, clip, offset = 0) {
    this.signal.throwIfAborted();
    this.#clear(deck);
    deck.clip = clip;
    deck.audio.src = clip.url;
    deck.audio.load();
    if (offset) deck.audio.currentTime = offset;
    this.log("source", { track: clip.track, offset });
  }

  async #play(deck, gain = 1) {
    this.signal.throwIfAborted();
    if (deck.gain) automate(deck.gain.gain, gain, gain, this.#context.currentTime, 0, "linear");
    const play = deck.audio.play();
    await observe(this.signal, (finish) => {
      void play.then(
        () => finish(),
        (error) => finish(error),
      );
      return () => {};
    });
    this.log("playing", { track: deck.clip.track, duration: deck.audio.duration });
  }

  #elementCommit(deck, halfway = 0, audioTime = 0) {
    const { audio, clip } = deck;
    this.#commits.push({
      track: clip.track,
      audio,
      commit: () => !halfway || this.#context.currentTime >= audioTime + halfway,
    });
    this.position();
  }

  async #elements(first, offset) {
    const { mode, tracks, fade, curve } = this.config;
    const alternating = mode === "dual" || mode === "fade";
    let current = this.#makeDeck();
    let standby = alternating ? this.#makeDeck() : current;
    this.#load(current, await this.#prepare(first, { url: true }), offset);
    await this.#play(current);
    this.#elementCommit(current);

    for (let track = first; track < tracks; track++) {
      const pending =
        track + 1 < tracks && mode !== "native"
          ? this.#prepare(track + 1, {
              url: true,
              decode: mode === "decode",
            })
              .then((clip) => {
                if (alternating) this.#load(standby, clip);
                return clip;
              })
              .catch((error) => {
                this.#cancel.abort(error);
              })
          : null;
      const duration = current.audio.duration;
      const crossfade = usesFade(this.config) && track + 1 < tracks;
      const target = crossfade && Number.isFinite(duration) ? duration - fade : Infinity;
      await waitForMedia(current.audio, target, this.signal);
      this.log("boundary", { track, at: current.audio.currentTime, target });
      if (track + 1 === tracks) break;

      const clip = pending ? await pending : await this.#prepare(track + 1, { url: true });
      this.signal.throwIfAborted();
      if (!alternating) this.#load(standby, clip);
      const before = performance.now();
      await this.#play(standby, crossfade ? 0 : 1);
      if (crossfade) {
        const start = this.#context.currentTime;
        const remaining = Math.max(0, current.audio.duration - current.audio.currentTime);
        const seconds = Math.min(fade, remaining);
        automate(current.gain.gain, 1, 0, start, seconds, curve);
        automate(standby.gain.gain, 0, 1, start, seconds, curve);
        this.log("fade", { track, requested: fade, seconds, playMs: performance.now() - before });
        this.#elementCommit(standby, seconds / 2, start);
        await waitForMedia(current.audio, Infinity, this.signal);
      } else {
        this.#elementCommit(standby);
      }
      if (alternating) {
        this.position();
        this.#clear(current);
        [current, standby] = [standby, current];
      }
    }
  }

  #schedule(clip, start, offset, gain) {
    const context = this.#context;
    const source = context.createBufferSource();
    const volume = context.createGain();
    source.buffer = clip.buffer;
    volume.gain.value = gain;
    source.connect(volume).connect(this.#output);
    const node = {
      source,
      volume,
      track: clip.track,
      end: start + clip.buffer.duration - offset,
      pcmBytes: clip.buffer.length * clip.buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT,
    };
    node.ended = observe(this.signal, (finish) => {
      const listener = () => finish();
      source.addEventListener("ended", listener, { once: true });
      return () => source.removeEventListener("ended", listener);
    });
    // A second source can end or be canceled while the loop is awaiting the first.
    void node.ended.catch(() => {});
    this.#sources.add(node);
    this.#decodingBytes += node.pcmBytes;
    source.start(start, offset);
    this.log("scheduled", { track: clip.track, start, end: node.end, offset });
    return node;
  }

  #releaseSource(node) {
    const { source, volume, pcmBytes } = node;
    source.stop();
    source.disconnect();
    volume.disconnect();
    this.#sources.delete(node);
    this.#decodingBytes -= pcmBytes;
  }

  #bufferCommit(track, start, offset = 0, delay = 0) {
    this.#commits.push({
      track,
      start,
      offset,
      commit: () => this.#context.currentTime >= start + delay,
    });
  }

  async #buffers(first, offset) {
    const { tracks, fade, curve } = this.config;
    const context = this.#context;
    const clip = await this.#prepare(first, { decode: true });
    const start = context.currentTime + START_LEAD;
    let current = this.#schedule(clip, start, offset, 1);
    clip.buffer = null;
    this.#bufferCommit(first, start, offset);
    for (let track = first + 1; track < tracks; track++) {
      const next = await this.#prepare(track, { decode: true });
      const planned = current.end - fade;
      const when = Math.max(planned, context.currentTime + START_LEAD);
      const seconds = Math.min(fade, Math.max(0, current.end - when));
      if (planned < when) this.log("deadline-miss", { track, ms: (when - planned) * 1000 });
      const upcoming = this.#schedule(next, when, 0, seconds > 0 ? 0 : 1);
      if (seconds > 0) {
        automate(current.volume.gain, 1, 0, when, seconds, curve);
        automate(upcoming.volume.gain, 0, 1, when, seconds, curve);
      }
      if (fade > 0) this.log("fade", { track: track - 1, requested: fade, seconds });
      this.#bufferCommit(track, when, 0, seconds / 2);
      await current.ended;
      this.position();
      this.#releaseSource(current);
      current = upcoming;
    }
    await current.ended;
  }
}
