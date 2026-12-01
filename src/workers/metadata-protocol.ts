import type { Artwork, ArtworkEdge } from "../lib/artwork-size";
import type { TrackMetadata } from "../lib/catalog";

export interface MetadataRequest {
  id: number;
  file: File;
  artworkEdge?: ArtworkEdge;
}
export type MetadataResponse =
  | { id: number; metadata: TrackMetadata; artwork?: Blob }
  | { id: number; cover: Artwork | undefined }
  | { id: number; error: string };
