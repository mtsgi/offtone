import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Track } from "../lib/library";
import { createPlayer } from "../lib/player";

function track(path: string): Track {
  return {
    path,
    name: path,
    handle: {
      getFile: vi.fn().mockResolvedValue(new File(["audio"], path)),
    } as unknown as FileSystemFileHandle,
  };
}

function setup(duration = 120) {
  const audio = document.createElement("audio");
  let position = 0;
  let paused = true;
  let seeking = false;
  let ended = false;
  let error: MediaError | null = null;
  const emit = (event: string) => audio.dispatchEvent(new Event(event));
  Object.defineProperties(audio, {
    duration: { value: duration },
    readyState: { value: HTMLMediaElement.HAVE_ENOUGH_DATA },
    paused: { get: () => paused },
    seeking: { get: () => seeking },
    ended: { get: () => ended },
    error: { get: () => error },
    currentTime: {
      get: () => position,
      set(value: number) {
        seeking = true;
        position = value;
        emit("seeking");
        seeking = false;
        emit("seeked");
      },
    },
  });
  audio.play = vi.fn(async () => {
    paused = false;
    emit("play");
    emit("playing");
  });
  audio.pause = vi.fn(() => {
    paused = true;
    emit("pause");
  });
  audio.load = vi.fn(() => {
    position = 0;
    ended = false;
    error = null;
  });
  const recorded = vi.fn();
  const begin = vi.fn((track: Track) => () => recorded(track.path));
  const player = createPlayer(audio, begin);
  players.push(player);
  return {
    player,
    begin,
    recorded,
    emit,
    move: (to: number, event = "timeupdate") => {
      position = to;
      emit(event);
    },
    end: () => {
      ended = true;
      paused = true;
      emit("ended");
    },
    fail: () => {
      error = { code: 3, message: "Decode failure" } as MediaError;
      emit("error");
    },
  };
}

const players: ReturnType<typeof createPlayer>[] = [];
beforeEach(() => {
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn().mockReturnValue("blob:song"),
      revokeObjectURL: vi.fn(),
    }),
  );
});
afterEach(() => {
  for (const player of players.splice(0)) player.dispose();
  vi.unstubAllGlobals();
});

it("counts only played time across seeks, pauses and background interruptions", async () => {
  const { player, recorded, move, emit } = setup();
  player.setTracks([track("song.mp3")]);
  await player.playAt(0);
  move(8);
  player.seek(93);
  move(100);
  await player.toggle();
  move(101);
  await player.toggle();
  move(110, "waiting");
  move(111);
  emit("playing");
  move(116, "progress");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(recorded).not.toHaveBeenCalled();
  move(117);
  expect(recorded).toHaveBeenCalledExactlyOnceWith("song.mp3");
  emit("timeupdate");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(recorded).toHaveBeenCalledOnce();
});

it("counts a short track by half its duration and treats repeat and auto-advance as new attempts", async () => {
  const { player, recorded, move, end, begin } = setup(2);
  const first = track("first.mp3");
  const second = track("second.mp3");
  player.setTracks([first, second]);
  await player.playAt(0);
  player.setRepeat("one");
  move(0.8);
  expect(recorded).not.toHaveBeenCalled();
  move(2, "progress");
  end();
  await vi.waitFor(() => expect(player.getState().playing).toBe(true));
  expect(recorded).toHaveBeenCalledExactlyOnceWith(first.path);
  expect(begin).toHaveBeenCalledTimes(2);

  move(1);
  player.setRepeat("off");
  end();
  await vi.waitFor(() => expect(player.getState()).toMatchObject({ index: 1, playing: true }));
  move(1);
  expect(recorded.mock.calls).toEqual([[first.path], [first.path], [second.path]]);
});

it("uses 30 seconds for unknown durations and ignores superseded reads and errored attempts", async () => {
  const { player, recorded, move, fail } = setup(NaN);
  const delayed = track("delayed.mp3");
  let finishRead!: (file: File) => void;
  vi.spyOn(delayed.handle, "getFile").mockReturnValueOnce(
    new Promise((resolve) => (finishRead = resolve)),
  );
  const broken = track("broken.mp3");
  const last = track("last.mp3");
  player.setTracks([delayed, broken, last]);
  const old = player.playAt(0);
  await player.playAt(1);
  finishRead(new File(["audio"], delayed.name));
  await old;
  move(29);
  fail();
  await vi.waitFor(() => expect(player.getState()).toMatchObject({ index: 2, playing: true }));
  move(29);
  expect(recorded).not.toHaveBeenCalled();
  move(30);
  expect(recorded).toHaveBeenCalledExactlyOnceWith(last.path);
});

it("discards partial attempts on root switch and on restoring a reloaded player", async () => {
  const before = setup();
  before.player.setTracks([track("same.mp3")]);
  await before.player.playAt(0);
  before.player.seek(70);
  const saved = before.player.capturePlayback("root");
  before.player.setTracks([track("same.mp3")]);
  before.move(100);
  expect(before.recorded).not.toHaveBeenCalled();

  const after = setup();
  after.player.setTracks([track("same.mp3")]);
  after.player.restorePlayback(saved);
  expect(after.begin).not.toHaveBeenCalled();
  await after.player.toggle();
  expect(after.player.getState().currentTime).toBe(70);
  after.move(99);
  expect(after.recorded).not.toHaveBeenCalled();
  after.move(100);
  expect(after.recorded).toHaveBeenCalledExactlyOnceWith("same.mp3");
});
