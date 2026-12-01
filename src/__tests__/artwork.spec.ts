import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { highResolutionArtwork, MAX_COVER_INPUT, thumbnail } from "../workers/artwork";

afterEach(() => vi.unstubAllGlobals());
function pngHeader(width: number, height: number) {
  const bytes = new Uint8Array(33);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x89504e47);
  view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(8, 13);
  view.setUint32(12, 0x49484452);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe("artwork limits", () => {
  it("checks encoded dimensions before invoking the high-resolution decoder", async () => {
    const decode = vi.fn().mockRejectedValue(new Error("invalid image body"));
    vi.stubGlobal("createImageBitmap", decode);
    vi.stubGlobal("OffscreenCanvas", class {});
    await expect(
      highResolutionArtwork(pngHeader(3001, 3000), "image/png", 768),
    ).resolves.toBeUndefined();
    await expect(
      highResolutionArtwork(new Uint8Array(16), "image/jpeg", 768),
    ).resolves.toBeUndefined();
    await expect(
      highResolutionArtwork(new Uint8Array(16), "image/webp", 768),
    ).resolves.toBeUndefined();
    expect(decode).not.toHaveBeenCalled();
    await expect(
      highResolutionArtwork(pngHeader(3000, 3000), "image/png", 768),
    ).resolves.toBeUndefined();
    expect(decode).toHaveBeenCalledOnce();
  });

  it("does not decode oversized or unsupported image data", async () => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    expect(await thumbnail(new Uint8Array(MAX_COVER_INPUT + 1), "image/jpeg")).toBeUndefined();
    expect(await thumbnail(new Uint8Array(1), "image/svg+xml")).toBeUndefined();
    expect(decode).not.toHaveBeenCalled();
  });
  it("handles corrupt images and closes the decoded bitmap", async () => {
    const decode = vi.fn().mockRejectedValueOnce(new Error("bad image"));
    vi.stubGlobal("createImageBitmap", decode);
    const close = vi.fn();
    const drawImage = vi.fn();
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return { drawImage };
        }
        convertToBlob() {
          return Promise.resolve(new Blob(["small"], { type: "image/webp" }));
        }
      },
    );
    expect(await thumbnail(new Uint8Array(1), "image/png")).toBeUndefined();
    decode.mockResolvedValueOnce({ width: 1200, height: 600, close });
    const blob = await thumbnail(new Uint8Array(1), "image/jpeg");
    expect(blob?.size).toBe(5);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 256, 128);
    expect(close).toHaveBeenCalledOnce();
  });
});
