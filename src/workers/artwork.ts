import {
  MAX_ARTWORK_BYTES,
  THUMBNAIL_EDGE,
  type Artwork,
  type ArtworkEdge,
} from "../lib/artwork-size";
import { artworkDimensions } from "./artwork-dimensions";

// Bound compressed input and output. Original cover bytes stay in the worker.
export const MAX_COVER_INPUT = 4 * 1024 * 1024;
const MAX_THUMBNAIL_OUTPUT = 128 * 1024;
const MAX_ARTWORK_PIXELS = 9_000_000;

export async function thumbnail(data: Uint8Array, format: string): Promise<Blob | undefined> {
  const result = await resize(data, format, THUMBNAIL_EDGE, 16_000_000, MAX_THUMBNAIL_OUTPUT);
  return result?.blob;
}

export async function highResolutionArtwork(
  data: Uint8Array,
  format: string,
  edge: ArtworkEdge,
): Promise<Artwork | undefined> {
  if (data.byteLength > MAX_COVER_INPUT) return;
  const size = artworkDimensions(data, format.toLowerCase());
  if (!size?.width || !size.height || size.width * size.height > MAX_ARTWORK_PIXELS) return;

  return resize(data, format, edge, MAX_ARTWORK_PIXELS, MAX_ARTWORK_BYTES);
}

async function resize(
  data: Uint8Array,
  format: string,
  edge: number,
  maxPixels: number,
  maxBytes: number,
): Promise<Artwork | undefined> {
  if (data.byteLength > MAX_COVER_INPUT || !/^image\/(jpeg|png|webp)$/i.test(format)) return;
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") return;
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(new Blob([new Uint8Array(data)], { type: format }));
    if (bitmap.width * bitmap.height > maxPixels) return;
    const scale = Math.min(1, edge / bitmap.width, edge / bitmap.height);
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)),
    );
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    bitmap = undefined;
    const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.75 });
    if (blob.size <= maxBytes) return { blob, width: canvas.width, height: canvas.height };
  } catch {
    return;
  } finally {
    bitmap?.close();
  }
}
