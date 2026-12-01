import { MAX_ARTWORK_BYTES, type Artwork, type ArtworkEdge } from "./artwork-size";
import type { Track } from "./library";
import { MetadataWorker } from "./metadata-worker";

const MAX_CACHED_IMAGES = 4;
const MAX_CACHED_BYTES = 2 * 1024 * 1024;

/** A latest-request loader for local artwork. Its cache stores encoded Blobs. */
export class LocalArtwork {
  private readonly worker = new MetadataWorker();
  private readonly cache = new Map<string, Artwork>();
  private generation = 0;
  private folderRevision?: number;
  private fileRead?: Promise<void>;
  private cachedBytes = 0;

  cancel(): void {
    this.generation++;
    this.worker.stop();
  }

  clear(): void {
    this.cancel();
    this.cache.clear();
    this.cachedBytes = 0;
  }

  async load(
    source: Pick<Track, "path" | "handle">,
    folderRevision: number,
    edge: ArtworkEdge,
  ): Promise<Artwork | undefined> {
    if (folderRevision !== this.folderRevision) {
      this.clear();
      this.folderRevision = folderRevision;
    } else this.cancel();
    const generation = this.generation;
    try {
      // getFile() cannot be aborted. Allow at most one pending file read, and
      // let only the newest waiting request submit another.
      while (this.fileRead) {
        await this.fileRead;
        if (generation !== this.generation) return;
      }
      const reading = source.handle.getFile();
      this.fileRead = reading.then(
        () => {},
        () => {},
      );
      let file: File;
      try {
        file = await reading;
      } finally {
        this.fileRead = undefined;
      }
      if (generation !== this.generation) return;

      const key = JSON.stringify([folderRevision, source.path, file.size, file.lastModified, edge]);
      const cached = this.cache.get(key);
      if (cached) {
        this.cache.delete(key);
        this.cache.set(key, cached);
        return cached;
      }

      const artwork = await this.worker.readArtwork(file, edge);
      if (generation !== this.generation || !artwork || artwork.blob.size > MAX_ARTWORK_BYTES)
        return;
      this.cache.set(key, artwork);
      this.cachedBytes += artwork.blob.size;
      for (const [oldKey, oldArtwork] of this.cache) {
        if (this.cache.size <= MAX_CACHED_IMAGES && this.cachedBytes <= MAX_CACHED_BYTES) break;
        this.cache.delete(oldKey);
        this.cachedBytes -= oldArtwork.blob.size;
      }
      return artwork;
    } catch {
      // Artwork is optional when the file, worker or image cannot be read.
      return;
    } finally {
      if (generation === this.generation) this.worker.stop();
    }
  }
}
