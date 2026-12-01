export const THUMBNAIL_EDGE = 256;
export const MAX_ARTWORK_BYTES = 512 * 1024;

const artworkEdges = [512, 768, 1024] as const;
export type ArtworkEdge = (typeof artworkEdges)[number];

export interface Artwork {
  blob: Blob;
  width: number;
  height: number;
}

export function artworkEdge(
  cssWidth: number,
  density: number,
  hasThumbnail: boolean,
): ArtworkEdge | undefined {
  if (cssWidth <= 0) return;
  const pixels = Math.ceil(cssWidth * density);
  if (pixels <= THUMBNAIL_EDGE && hasThumbnail) return;
  return artworkEdges.find((edge) => edge >= pixels) ?? 1024;
}
