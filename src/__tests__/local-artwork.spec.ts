import { deferred } from "./deferred";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { artworkEdge, type Artwork } from "../lib/artwork-size";
import { LocalArtwork } from "../lib/local-artwork";
import { MetadataWorker } from "../lib/metadata-worker";

function source(path: string, lastModified = 1) {
  const file = new File(["audio"], path, { lastModified });
  const getFile = vi.fn().mockResolvedValue(file);
  return { path, handle: { getFile } as unknown as FileSystemFileHandle, getFile, file };
}

const cover: Artwork = {
  blob: new Blob(["cover"], { type: "image/webp" }),
  width: 512,
  height: 512,
};

afterEach(() => vi.restoreAllMocks());

describe("local artwork", () => {
  it("sizes artwork for the rendered frame and device density", () => {
    expect(artworkEdge(0, 3, false)).toBeUndefined();
    expect(artworkEdge(128, 2, true)).toBeUndefined();
    expect(artworkEdge(128, 2, false)).toBe(512);
    expect(artworkEdge(200, 2, true)).toBe(512);
    expect(artworkEdge(300, 2, true)).toBe(768);
    expect(artworkEdge(400, 3, true)).toBe(1024);
  });

  it("reuses recent encodes, evicts at four entries, and checks file and folder changes", async () => {
    const read = vi.spyOn(MetadataWorker.prototype, "readArtwork").mockResolvedValue(cover);
    const artwork = new LocalArtwork();
    const first = source("first.mp3");
    await artwork.load(first, 1, 512);
    for (const path of ["second.mp3", "third.mp3", "fourth.mp3"]) {
      await artwork.load(source(path), 1, 512);
    }
    await artwork.load(first, 1, 512);
    expect(first.getFile).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(4);

    await artwork.load(source("fifth.mp3"), 1, 512);
    await artwork.load(source("second.mp3"), 1, 512);
    expect(read).toHaveBeenCalledTimes(6);
    const changed = source(first.path, 2);
    await artwork.load(changed, 1, 512);
    expect(read).toHaveBeenLastCalledWith(changed.file, 512);
    await artwork.load(changed, 1, 768);
    expect(read).toHaveBeenLastCalledWith(changed.file, 768);
    await artwork.load(changed, 2, 768);
    expect(read).toHaveBeenCalledTimes(9);

    changed.getFile.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
    await expect(artwork.load(changed, 2, 768)).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledTimes(9);
  });

  it("skips obsolete file reads and discards obsolete worker results", async () => {
    const pendingFile = deferred<File>();
    const obsoleteCover = deferred<Artwork>();
    const first = source("first.mp3");
    const skipped = source("skipped.mp3");
    const latest = source("latest.mp3");
    first.getFile.mockReturnValueOnce(pendingFile.promise);
    const read = vi
      .spyOn(MetadataWorker.prototype, "readArtwork")
      .mockReturnValueOnce(obsoleteCover.promise)
      .mockResolvedValue(cover);
    const stop = vi.spyOn(MetadataWorker.prototype, "stop");
    const artwork = new LocalArtwork();

    const oldRead = artwork.load(first, 1, 512);
    const skippedRead = artwork.load(skipped, 1, 512);
    const oldResult = artwork.load(latest, 1, 512);
    pendingFile.resolve(first.file);
    await expect(oldRead).resolves.toBeUndefined();
    await expect(skippedRead).resolves.toBeUndefined();
    expect(skipped.getFile).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());

    stop.mockClear();
    artwork.cancel();
    expect(stop).toHaveBeenCalledOnce();
    obsoleteCover.resolve(cover);
    await expect(oldResult).resolves.toBeUndefined();
    await expect(artwork.load(latest, 1, 512)).resolves.toBe(cover);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
