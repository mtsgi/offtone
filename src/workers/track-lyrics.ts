import {
  LyricsContentType,
  TimestampFormat,
  type ILyricsTag,
  type IAudioMetadata,
} from "music-metadata";
import {
  MAX_LYRIC_LINES,
  MAX_LYRICS_BYTES,
  MAX_SYNCED_LYRIC_CHARS,
  parseLyricsText,
  syncedLyrics,
  type LyricLine,
  type Lyrics,
} from "../lib/lyrics";

function fromSylt(tag: ILyricsTag): Lyrics | undefined {
  if (
    tag.contentType !== LyricsContentType.lyrics ||
    !Array.isArray(tag.syncText) ||
    tag.syncText.length > MAX_LYRIC_LINES
  )
    return;

  const lines: LyricLine[] = [];
  let pending: LyricLine | undefined;
  let length = 0;
  const hasLineBreaks = tag.syncText.some(
    ({ text }) => typeof text === "string" && /[\r\n]/.test(text),
  );
  for (const { timestamp, text } of tag.syncText) {
    if (
      timestamp === undefined ||
      !Number.isSafeInteger(timestamp) ||
      timestamp < 0 ||
      typeof text !== "string"
    )
      continue;
    length += text.length;
    if (length > MAX_LYRICS_BYTES) return;
    const parts = text.split(/\r\n?|\n/);
    for (const [index, part] of parts.entries()) {
      if (!hasLineBreaks || index > 0) {
        if (pending?.text.trim()) lines.push({ ...pending, text: pending.text.trim() });
        if (lines.length >= MAX_LYRIC_LINES) return;
        pending = undefined;
      }
      if (!part) continue;
      if (pending) pending.text += part;
      else if (part.trim()) pending = { time: timestamp / 1000, text: part };
    }
  }
  if (pending?.text.trim()) lines.push({ ...pending, text: pending.text.trim() });
  if (tag.timeStampFormat === TimestampFormat.milliseconds) return syncedLyrics(lines);
  // MPEG frame indices alone cannot be used as seconds.
  const outputLength = lines.reduce((sum, line) => sum + line.text.length, lines.length - 1);
  if (outputLength > MAX_SYNCED_LYRIC_CHARS) return;
  const text = lines.map((line) => line.text).join("\n");
  if (text) return { kind: "plain", text };
}

export function embeddedLyrics({ native }: IAudioMetadata): Lyrics | undefined {
  let plain: Lyrics | undefined;
  for (const [format, tags] of Object.entries(native)) {
    for (const { id, value } of tags) {
      const key = id.toUpperCase();
      let lyrics: Lyrics | undefined;
      if (/^ID3v2\.[234]$/.test(format)) {
        if (key === "SYLT" && value) {
          lyrics = fromSylt(value as ILyricsTag);
        } else if (
          (key === "USLT" || key === "ULT") &&
          typeof value === "object" &&
          value !== null &&
          "text" in value &&
          typeof value.text === "string"
        ) {
          lyrics = parseLyricsText(value.text);
        } else if (key === "TXXX:LYRICS" && typeof value === "string") {
          lyrics = parseLyricsText(value);
        }
      } else if (
        typeof value === "string" &&
        ((format === "iTunes" &&
          /^(?:©LYR|----:COM\.APPLE\.ITUNES:LYRICS|COM\.APPLE\.QUICKTIME\.LYRICS)$/.test(key)) ||
          (format === "vorbis" && /^(?:UNSYNCED|SYNCED)?LYRICS$/.test(key)))
      )
        lyrics = parseLyricsText(value);
      if (lyrics?.kind === "synced") return lyrics;
      plain ??= lyrics;
    }
  }
  return plain;
}
