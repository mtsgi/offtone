// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { deferred } from "./deferred";
import {
  activeLyricIndex,
  decodeLrc,
  MAX_LYRICS_BYTES,
  MAX_SYNCED_LYRIC_CHARS,
  parseLyricsText,
} from "../lib/lyrics";
import { readLocalLyrics } from "../lib/local-lyrics";
import { MetadataWorker } from "../lib/metadata-worker";
import type { Track } from "../lib/library";

afterEach(() => vi.restoreAllMocks());

describe("LRC and plain lyrics", () => {
  it("sorts multiple timestamps, applies the last offset, groups translations and marks gaps", () => {
    const result = parseLyricsText(
      "\uFEFF[ar:歌手]\r\n[offset:-100]\r[0:07][01:00.110] <00:07.00>夜の歌\n" +
        "[00:03.2]春の歌\n[00:07.00]翻訳\n[00:08]\n[00:99]壊れた行\n[offset:+200]",
    );
    expect(result).toEqual({
      kind: "synced",
      lines: [
        { time: 3, text: "春の歌" },
        { time: 6.8, text: "夜の歌\n翻訳" },
        { time: 7.8, text: "" },
        { time: 59.91, text: "夜の歌" },
      ],
    });
    if (result?.kind !== "synced") throw new Error("Expected synchronized lyrics");
    expect([0, 3, 7, 7.8, 99, 3].map((time) => activeLyricIndex(result.lines, time))).toEqual([
      -1, 0, 1, 2, 3, 0,
    ]);
  });

  it("handles lead-in timestamps, negative offsets and unclocked verse breaks", () => {
    const ahead = parseLyricsText("[offset:2000]\n[00:00]first\n[00:01]second");
    expect(ahead?.kind === "synced" && activeLyricIndex(ahead.lines, 0)).toBe(1);
    expect(parseLyricsText("[offset:-250]\n[00:00]歌")).toEqual({
      kind: "synced",
      lines: [{ time: 0.25, text: "歌" }],
    });
    expect(parseLyricsText("\uFEFF[ti:Song]\r\n[Verse 1]\r\n  春の歌\r\n\r秋の歌")).toEqual({
      kind: "plain",
      text: "[Verse 1]\n  春の歌\n\n秋の歌",
    });
  });

  it.each([
    "",
    "[ti:Only metadata]",
    "[00:01]\n[00:02]",
    "[00:80]Broken\n[01:00.1234]Broken",
    "[20:03.1",
  ])("ignores unusable text %j", (value) => {
    expect(parseLyricsText(value)).toBeUndefined();
  });

  it("decodes UTF-8 and UTF-16 BOMs and Japanese legacy encodings", () => {
    for (const [bytes, text] of [
      [Buffer.from("\uFEFF夜の音楽"), "夜の音楽"],
      [Buffer.from("\uFEFF夜の音楽", "utf16le"), "夜の音楽"],
      [Buffer.from("\uFEFF夜の音楽", "utf16le").swap16(), "夜の音楽"],
      [Buffer.from("96e982cc89b98a79", "hex"), "夜の音楽"],
      [Buffer.from("a4e8a4eb", "hex"), "よる"],
    ] as const)
      expect(decodeLrc(bytes)).toBe(text);
    expect(decodeLrc(Uint8Array.of(0xef, 0xbb, 0xbf, 0xff))).toBeUndefined();
    expect(decodeLrc(Uint8Array.of(0, 0xff))).toBeUndefined();
    expect(decodeLrc(new Uint8Array(MAX_LYRICS_BYTES + 1))).toBeUndefined();
  });

  it("caps the accumulated text from distinct and repeated timestamps", () => {
    const text = "a".repeat(MAX_SYNCED_LYRIC_CHARS / 2);
    const distinct = parseLyricsText("[00:01][00:02]" + text);
    expect(distinct?.kind === "synced" && distinct.lines.map((line) => line.text.length)).toEqual([
      text.length,
      text.length,
    ]);
    expect(parseLyricsText("[00:01][00:02][00:03]" + text)).toBeUndefined();
    expect(parseLyricsText("[00:01][00:01]" + text)).toBeUndefined();
    const grouped = parseLyricsText("[00:01][00:01]" + text.slice(1));
    expect(grouped?.kind === "synced" && grouped.lines[0]?.text.length).toBe(
      MAX_SYNCED_LYRIC_CHARS - 1,
    );
  });
});

function directory(sidecar?: File, filename = "song.lrc") {
  const handle = sidecar && {
    kind: "file",
    name: filename,
    getFile: vi.fn().mockResolvedValue(sidecar),
  };
  const folder = {
    getFileHandle: vi.fn(async (name: string) => {
      if (handle?.name === name) return handle;
      throw new DOMException("Missing", "NotFoundError");
    }),
    async *values() {
      if (handle) yield handle;
    },
  };
  const getDirectoryHandle = vi.fn().mockResolvedValue(folder);
  return {
    root: { getDirectoryHandle } as unknown as FileSystemDirectoryHandle,
    getDirectoryHandle,
    folder,
  };
}

function audioTrack() {
  const file = new File(["audio"], "song.mp3");
  const getFile = vi.fn().mockResolvedValue(file);
  const track: Track = {
    path: "Album/song.mp3",
    name: "song.mp3",
    handle: { getFile } as unknown as FileSystemFileHandle,
  };
  return { track, file, getFile };
}

describe("local lyrics lookup", () => {
  it("opens a mixed-case companion in the track's parent and skips the embedded read", async () => {
    const { root, getDirectoryHandle, folder } = directory(
      new File(["[00:01.5]Sidecar"], "song.LrC"),
      "song.LrC",
    );
    const { track, getFile } = audioTrack();
    const signal = new AbortController().signal;
    expect(await readLocalLyrics(track, root, signal)).toEqual({
      kind: "synced",
      lines: [{ time: 1.5, text: "Sidecar" }],
    });
    expect(getDirectoryHandle).toHaveBeenCalledExactlyOnceWith("Album");
    expect(folder.getFileHandle).toHaveBeenCalledExactlyOnceWith("song.lrc");
    expect(getFile).not.toHaveBeenCalled();
  });

  it("prefers embedded timing over plain LRC, and falls back through missing and malformed companions", async () => {
    const { track, file } = audioTrack();
    const signal = new AbortController().signal;
    const synced = { kind: "synced", lines: [{ time: 1, text: "Embedded" }] } as const;
    const read = vi.spyOn(MetadataWorker.prototype, "readLyrics").mockResolvedValue({
      kind: synced.kind,
      lines: [...synced.lines],
    });
    const plain = directory(new File(["Plain sidecar"], "song.lrc"));
    expect(await readLocalLyrics(track, plain.root, signal)).toEqual(synced);
    expect(read).toHaveBeenCalledExactlyOnceWith(file);

    read.mockResolvedValue({ kind: "plain", text: "Embedded" });
    expect(await readLocalLyrics(track, plain.root, signal)).toEqual({
      kind: "plain",
      text: "Plain sidecar",
    });
    const malformed = directory(new File(["[00:99.0]ignored"], "song.lrc"));
    expect(await readLocalLyrics(track, malformed.root, signal)).toEqual({
      kind: "plain",
      text: "Embedded",
    });
    read.mockResolvedValue(undefined);
    expect(await readLocalLyrics(track, directory().root, signal)).toBeUndefined();
    read.mockRejectedValue(new Error("Malformed MP3"));
    expect(await readLocalLyrics(track, plain.root, signal)).toEqual({
      kind: "plain",
      text: "Plain sidecar",
    });
    await expect(readLocalLyrics(track, malformed.root, signal)).rejects.toThrow("Malformed MP3");
  });

  it("does not start a worker after a cancelled file read", async () => {
    const { track, file, getFile } = audioTrack();
    const delayed = deferred<File>();
    getFile.mockReturnValue(delayed.promise);
    const read = vi.spyOn(MetadataWorker.prototype, "readLyrics");
    const controller = new AbortController();
    const pending = readLocalLyrics(track, undefined, controller.signal);
    controller.abort();
    delayed.resolve(file);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(read).not.toHaveBeenCalled();
  });
});
