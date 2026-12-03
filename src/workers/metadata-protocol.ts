import type { Artwork, ArtworkEdge } from "../lib/artwork-size";
import type { TrackMetadata } from "../lib/catalog";
import type { Lyrics } from "../lib/lyrics";

export interface MetadataRequest {
  id: number;
  file: File;
  artworkEdge?: ArtworkEdge;
  lyrics?: true;
}
export type MetadataResponse =
  | { id: number; metadata: TrackMetadata; artwork?: Blob }
  | { id: number; cover: Artwork | undefined }
  | { id: number; lyrics: Lyrics | undefined }
  | { id: number; error: string };
