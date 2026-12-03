export type Lyrics = { kind: "plain"; text: string } | { kind: "synced"; lines: LyricLine[] };

export interface LyricLine {
  time: number; // Seconds, in the same units as the player.
  text: string;
}

export const MAX_LYRICS_BYTES = 256 * 1024;
export const MAX_LYRIC_LINES = 4096;
export const MAX_SYNCED_LYRIC_CHARS = 256 * 1024;
const timestamp = /^\[(\d{1,6}):([0-5]\d)(?:[.:](\d{1,3}))?\]/;
const offsetTag = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
const metadataTag = /^\[(?:al|ar|au|by|id|la|length|offset|re|ti|tool|ve):[^\]]*\]$/i;
const wordTimestamp = /<\d{1,6}:[0-5]\d(?:[.:]\d{1,3})?>/g;
// Reject binary data while keeping tab and line endings.
// eslint-disable-next-line no-control-regex
const binaryControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const halfWidthKana = /[\uff61-\uff9f]/;
const japanese = /[\p{Script=Han}\u3041-\u30ff]/u;

function decode(bytes: Uint8Array, encoding: string): string | undefined {
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (!binaryControls.test(text)) return text;
  } catch {
    // Try the next supported encoding when there is no BOM.
  }
}

export function decodeLrc(bytes: Uint8Array): string | undefined {
  if (bytes.length > MAX_LYRICS_BYTES) return;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return decode(bytes, "utf-8");
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decode(bytes, "utf-16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decode(bytes, "utf-16be");
  const utf8 = decode(bytes, "utf-8");
  if (utf8 !== undefined) return utf8;
  const shiftJis = decode(bytes, "shift_jis");
  const eucJp = decode(bytes, "euc-jp");
  // EUC-JP kana often decodes as half-width kana in Shift_JIS.
  if (shiftJis && eucJp && halfWidthKana.test(shiftJis) && japanese.test(eucJp)) return eucJp;
  return shiftJis ?? eucJp;
}

export function syncedLyrics(lines: LyricLine[]): Lyrics | undefined {
  if (lines.length > MAX_LYRIC_LINES || !lines.some(({ text }) => text.trim())) return;
  const grouped: { time: number; parts: string[] }[] = [];
  let length = 0;
  for (const { time, text } of lines.sort((a, b) => a.time - b.time)) {
    let group = grouped[grouped.length - 1];
    if (group?.time !== time) {
      group = { time, parts: [] };
      grouped.push(group);
    }
    if (!text) continue;
    length += text.length + (group.parts.length ? 1 : 0);
    if (length > MAX_SYNCED_LYRIC_CHARS) return;
    group.parts.push(text);
  }
  return {
    kind: "synced",
    lines: grouped.map(({ time, parts }) => ({ time, text: parts.join("\n") })),
  };
}

export function parseLyricsText(text: string): Lyrics | undefined {
  if (text.length > MAX_LYRICS_BYTES || binaryControls.test(text)) return;
  const lines: LyricLine[] = [];
  const plain: string[] = [];
  let offset = 0;
  let expandedLength = 0;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n?|\n/)) {
    let line = raw.trim();
    const offsetValue = Number(line.match(offsetTag)?.[1]);
    if (Number.isSafeInteger(offsetValue)) offset = offsetValue;
    if (metadataTag.test(line)) continue;

    const times: number[] = [];
    let match: RegExpMatchArray | null;
    while ((match = line.match(timestamp))) {
      if (lines.length + times.length >= MAX_LYRIC_LINES) return;
      const [tag, minutes, seconds, fraction] = match;
      times.push(
        (Number(minutes) * 60 + Number(seconds)) * 1000 + Number((fraction ?? "").padEnd(3, "0")),
      );
      line = line.slice(tag.length).trimStart();
    }
    // A malformed time tag does not become visible lyric text.
    if (/^\[\s*\d+\s*:/.test(line)) continue;
    if (times.length) {
      const lyric = line.replace(wordTimestamp, "").trim();
      expandedLength += lyric.length * times.length;
      if (expandedLength > MAX_SYNCED_LYRIC_CHARS) return;
      for (const time of times) lines.push({ time, text: lyric });
    } else plain.push(raw);
  }
  // Positive LRC offset advances the lyrics. Preserve negative times so that
  // the last line already due at the start wins even when several are shifted.
  const synced = syncedLyrics(
    lines.map(({ time, text }) => ({ time: (time - offset) / 1000, text })),
  );
  if (synced) return synced;
  const lyrics = plain.join("\n").trim();
  if (lyrics) return { kind: "plain", text: lyrics };
}

export function activeLyricIndex(lines: readonly LyricLine[], time: number): number {
  let first = 0;
  let end = lines.length;
  while (first < end) {
    const middle = Math.floor((first + end) / 2);
    if (lines[middle]!.time <= time) first = middle + 1;
    else end = middle;
  }
  return first - 1;
}
