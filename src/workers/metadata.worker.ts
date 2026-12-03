import type { MetadataRequest, MetadataResponse } from "./metadata-protocol";
import { highResolutionArtwork, thumbnail } from "./artwork";
import { parseTrackFile, readTrackCover, readTrackLyrics } from "./metadata-file";

self.onmessage = async (event: MessageEvent<MetadataRequest>) => {
  const { id, file, artworkEdge, lyrics } = event.data;
  let response: MetadataResponse;
  try {
    if (lyrics) {
      response = { id, lyrics: await readTrackLyrics(file) };
    } else if (artworkEdge) {
      const cover = await readTrackCover(file);
      response = {
        id,
        cover: cover
          ? await highResolutionArtwork(cover.data, cover.format, artworkEdge)
          : undefined,
      };
    } else {
      const { metadata, cover } = await parseTrackFile(file);
      const artwork = cover ? await thumbnail(cover.data, cover.format) : undefined;
      response = { id, metadata, artwork };
    }
  } catch (error) {
    response = { id, error: error instanceof Error ? error.message : "Parse failed" };
  }
  self.postMessage(response);
};
