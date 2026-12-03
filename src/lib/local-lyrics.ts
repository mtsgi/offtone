import { parentFolderPath, type Track } from "./library";
import { decodeLrc, MAX_LYRICS_BYTES, parseLyricsText, type Lyrics } from "./lyrics";
import { MetadataWorker } from "./metadata-worker";

function isMissing(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "NotFoundError" || error.name === "TypeMismatchError")
  );
}

async function companionFile(
  root: FileSystemDirectoryHandle,
  track: Track,
  signal: AbortSignal,
): Promise<FileSystemFileHandle | undefined> {
  let directory = root;
  const parent = parentFolderPath(track.path);
  if (parent) {
    for (const name of parent.split("/")) {
      directory = await directory.getDirectoryHandle(name);
      signal.throwIfAborted();
    }
  }
  const stem = track.name.replace(/\.[^.]+$/, "");
  try {
    return await directory.getFileHandle(stem + ".lrc");
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  signal.throwIfAborted();
  // Case-sensitive file systems may have an upper- or mixed-case extension.
  for await (const entry of directory.values()) {
    signal.throwIfAborted();
    if (
      entry.kind === "file" &&
      entry.name.slice(0, -4) === stem &&
      entry.name.slice(-4).toLowerCase() === ".lrc"
    )
      return entry as FileSystemFileHandle;
  }
}

export async function readLocalLyrics(
  track: Track,
  root: FileSystemDirectoryHandle | undefined,
  signal: AbortSignal,
): Promise<Lyrics | undefined> {
  signal.throwIfAborted();
  let companion: Lyrics | undefined;
  let companionError: unknown;
  if (root) {
    try {
      const handle = await companionFile(root, track, signal);
      signal.throwIfAborted();
      if (handle) {
        const file = await handle.getFile();
        signal.throwIfAborted();
        if (file.size <= MAX_LYRICS_BYTES) {
          const text = decodeLrc(new Uint8Array(await file.arrayBuffer()));
          signal.throwIfAborted();
          if (text !== undefined) companion = parseLyricsText(text);
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      if (!isMissing(error)) companionError = error;
    }
  }
  if (companion?.kind === "synced") return companion;

  const worker = new MetadataWorker();
  const stop = () => worker.stop();
  signal.addEventListener("abort", stop, { once: true });
  let embedded: Lyrics | undefined;
  try {
    const file = await track.handle.getFile();
    signal.throwIfAborted();
    embedded = await worker.readLyrics(file);
    signal.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    if (!companion) throw error;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
  if (embedded?.kind === "synced") return embedded;
  if (companion || embedded) return companion ?? embedded;
  if (companionError) throw companionError;
}
