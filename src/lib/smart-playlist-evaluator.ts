import { trackId, type RootId, type TrackId } from "./catalog";
import { parentFolderPath, type Track } from "./library";
import { trackAlbum, trackArtist, trackTitle } from "./music-catalog";
import type { PlayStats } from "./play-history";
import {
  normalizeFolderRuleValue,
  type FolderOperator,
  type NumberOperator,
  type RelativeDateOperator,
  type SmartPlaylistDraft,
  type SmartPlaylistField,
  type SmartPlaylistRule,
  type SmartPlaylistSort,
  type SmartPlaylistSortKey,
  type TextOperator,
} from "./smart-playlists";

export interface EvaluationTrack {
  readonly track: Track;
  readonly trackId: TrackId;
  readonly libraryIndex: number;
  readonly titleDisplay: string;
  readonly titleDisplayLower: string;
  readonly hasTitleTag: boolean;
  readonly artistValuesLower: readonly string[];
  readonly artistSortLabel: string;
  readonly albumValueLower: string | undefined;
  readonly albumSortLabel: string;
  readonly folder: string;
  readonly folderLower: string;
}

export interface EvaluationContext {
  readonly favoriteIds: ReadonlySet<TrackId>;
  readonly playStats: ReadonlyMap<TrackId, PlayStats>;
  readonly now: number;
}

export interface SmartPlaylistEvaluation {
  readonly tracks: Track[];
  readonly totalMatched: number;
  readonly truncated: boolean;
}

export interface SmartPlaylistDependencies {
  readonly usesFavorites: boolean;
  readonly usesPlayStats: boolean;
  readonly usesRelativeDate: boolean;
}

const collator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });

export const FIELD_LABELS: Record<SmartPlaylistField, string> = {
  title: "曲名",
  artist: "アーティスト",
  album: "アルバム",
  folder: "フォルダー",
  favorite: "お気に入り",
  playCount: "再生回数",
  lastPlayedAt: "最終再生日時",
  unplayed: "未再生",
};

export const TEXT_OPERATOR_LABELS: Record<TextOperator, string> = {
  contains: "次を含む",
  notContains: "次を含まない",
  equals: "次と一致",
  notEquals: "次と一致しない",
  isEmpty: "タグなし",
  isNotEmpty: "タグあり",
};

export const FOLDER_OPERATOR_LABELS: Record<FolderOperator, string> = {
  under: "配下（サブフォルダー含む）",
  equals: "完全一致",
  contains: "パスに含む",
  notContains: "パスに含まない",
};

export const NUMBER_OPERATOR_LABELS: Record<NumberOperator, string> = {
  gte: "以上",
  lte: "以下",
  eq: "等しい",
  gt: "より大きい",
  lt: "未満",
};

export const RELATIVE_DATE_OPERATOR_LABELS: Record<RelativeDateOperator, string> = {
  notPlayedWithinDays: "日以上再生していない（未再生を含む）",
  withinDays: "日以内に再生",
  olderThanDays: "日以上前に再生（再生済みのみ）",
};

export const SORT_KEY_LABELS: Record<SmartPlaylistSortKey, string> = {
  library: "ライブラリ順",
  title: "曲名",
  artist: "アーティスト",
  album: "アルバム",
  playCount: "再生回数",
  lastPlayedAt: "最終再生日時",
};

export function localDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Local calendar midnight N days ago. Uses calendar arithmetic to stay DST-safe. */
export function localDaysAgoStart(now: number, days: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - days).getTime();
}

export function msUntilNextLocalMidnight(now: number): number {
  const date = new Date(now);
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
  return Math.max(50, next - now + 50);
}

export function buildEvaluationIndex(
  rootId: RootId | undefined,
  tracks: readonly Track[],
  inspect: (track: Track) => Track = (track) => track,
): EvaluationTrack[] {
  if (!rootId) return [];
  const indexed: EvaluationTrack[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i]!;
    const raw = inspect(track);
    if (!raw.id) continue;
    let expectedId: TrackId;
    try {
      expectedId = trackId(rootId, raw.path);
    } catch {
      continue;
    }
    if (raw.id !== expectedId) continue;

    const rawTitle = raw.metadata?.title?.trim();
    const titleDisplay = trackTitle(raw);
    const rawArtist = raw.metadata?.artist?.trim();
    const rawAlbumArtist = raw.metadata?.albumArtist?.trim();
    const artistValuesLower: string[] = [];
    if (rawArtist) artistValuesLower.push(rawArtist.toLowerCase());
    if (rawAlbumArtist) {
      const lower = rawAlbumArtist.toLowerCase();
      if (!artistValuesLower.includes(lower)) artistValuesLower.push(lower);
    }
    const rawAlbum = raw.metadata?.album?.trim();
    const folder = parentFolderPath(raw.path);

    indexed.push({
      track,
      trackId: raw.id,
      libraryIndex: i,
      titleDisplay,
      titleDisplayLower: titleDisplay.toLowerCase(),
      hasTitleTag: Boolean(rawTitle),
      artistValuesLower,
      artistSortLabel: trackArtist(raw),
      albumValueLower: rawAlbum ? rawAlbum.toLowerCase() : undefined,
      albumSortLabel: trackAlbum(raw),
      folder,
      folderLower: folder.toLowerCase(),
    });
  }
  return indexed;
}

export function collectLibraryFolders(index: readonly EvaluationTrack[]): string[] {
  const folders = new Set<string>();
  for (const entry of index) {
    let current = entry.folder;
    while (current && !folders.has(current)) {
      folders.add(current);
      current = parentFolderPath(current);
    }
  }
  return [...folders].sort((a, b) => collator.compare(a, b));
}

export function smartPlaylistDependencies(
  definition: Pick<SmartPlaylistDraft, "rules" | "sort">,
): SmartPlaylistDependencies {
  let usesFavorites = false;
  let usesPlayStats = definition.sort.key === "playCount" || definition.sort.key === "lastPlayedAt";
  let usesRelativeDate = false;
  for (const rule of definition.rules) {
    if (rule.field === "favorite") usesFavorites = true;
    else if (rule.field === "playCount" || rule.field === "unplayed") usesPlayStats = true;
    else if (rule.field === "lastPlayedAt") {
      usesPlayStats = true;
      usesRelativeDate = true;
    }
  }
  return { usesFavorites, usesPlayStats, usesRelativeDate };
}

type CompiledPredicate = (entry: EvaluationTrack, ctx: EvaluationContext) => boolean;

function compileRule(rule: SmartPlaylistRule, now: number): CompiledPredicate {
  switch (rule.field) {
    case "title": {
      if (rule.operator === "isEmpty") return (entry) => !entry.hasTitleTag;
      if (rule.operator === "isNotEmpty") return (entry) => entry.hasTitleTag;
      const query = rule.value.trim().toLowerCase();
      if (!query) return () => false;
      if (rule.operator === "contains") return (entry) => entry.titleDisplayLower.includes(query);
      if (rule.operator === "notContains")
        return (entry) => !entry.titleDisplayLower.includes(query);
      if (rule.operator === "equals") return (entry) => entry.titleDisplayLower === query;
      return (entry) => entry.titleDisplayLower !== query;
    }
    case "artist": {
      if (rule.operator === "isEmpty") return (entry) => entry.artistValuesLower.length === 0;
      if (rule.operator === "isNotEmpty") return (entry) => entry.artistValuesLower.length > 0;
      const query = rule.value.trim().toLowerCase();
      if (!query) return () => false;
      if (rule.operator === "contains")
        return (entry) => entry.artistValuesLower.some((value) => value.includes(query));
      if (rule.operator === "notContains")
        return (entry) => !entry.artistValuesLower.some((value) => value.includes(query));
      if (rule.operator === "equals")
        return (entry) => entry.artistValuesLower.some((value) => value === query);
      return (entry) => !entry.artistValuesLower.some((value) => value === query);
    }
    case "album": {
      if (rule.operator === "isEmpty") return (entry) => entry.albumValueLower === undefined;
      if (rule.operator === "isNotEmpty") return (entry) => entry.albumValueLower !== undefined;
      const query = rule.value.trim().toLowerCase();
      if (!query) return () => false;
      if (rule.operator === "contains")
        return (entry) =>
          entry.albumValueLower !== undefined && entry.albumValueLower.includes(query);
      if (rule.operator === "notContains")
        return (entry) =>
          entry.albumValueLower === undefined || !entry.albumValueLower.includes(query);
      if (rule.operator === "equals") return (entry) => entry.albumValueLower === query;
      return (entry) => entry.albumValueLower !== query;
    }
    case "folder": {
      if (rule.operator === "under") {
        const target = normalizeFolderRuleValue(rule.value).toLowerCase();
        if (!target) return () => true;
        const prefix = `${target}/`;
        return (entry) => entry.folderLower === target || entry.folderLower.startsWith(prefix);
      }
      if (rule.operator === "equals") {
        const target = normalizeFolderRuleValue(rule.value).toLowerCase();
        return (entry) => entry.folderLower === target;
      }
      const query = rule.value.trim().toLowerCase();
      if (!query) return () => false;
      if (rule.operator === "contains") return (entry) => entry.folderLower.includes(query);
      return (entry) => !entry.folderLower.includes(query);
    }
    case "favorite": {
      const expected = rule.value;
      return (entry, ctx) => ctx.favoriteIds.has(entry.trackId) === expected;
    }
    case "playCount": {
      const target = rule.value;
      return (entry, ctx) => {
        const count = ctx.playStats.get(entry.trackId)?.playCount ?? 0;
        switch (rule.operator) {
          case "eq":
            return count === target;
          case "gte":
            return count >= target;
          case "lte":
            return count <= target;
          case "gt":
            return count > target;
          case "lt":
            return count < target;
        }
      };
    }
    case "lastPlayedAt": {
      const cutoff = localDaysAgoStart(now, rule.value);
      if (rule.operator === "withinDays") {
        return (entry, ctx) => {
          const ts = ctx.playStats.get(entry.trackId)?.lastPlayedAt;
          return ts !== undefined && ts >= cutoff;
        };
      }
      if (rule.operator === "olderThanDays") {
        return (entry, ctx) => {
          const ts = ctx.playStats.get(entry.trackId)?.lastPlayedAt;
          return ts !== undefined && ts < cutoff;
        };
      }
      return (entry, ctx) => {
        const ts = ctx.playStats.get(entry.trackId)?.lastPlayedAt;
        return ts === undefined || ts < cutoff;
      };
    }
    case "unplayed": {
      const expected = rule.value;
      return (entry, ctx) =>
        ((ctx.playStats.get(entry.trackId)?.playCount ?? 0) === 0) === expected;
    }
  }
}

function sortEntries(
  entries: EvaluationTrack[],
  sort: SmartPlaylistSort,
  playStats: ReadonlyMap<TrackId, PlayStats>,
): void {
  const sign = sort.direction === "asc" ? 1 : -1;
  switch (sort.key) {
    case "library":
      if (sort.direction === "desc") entries.reverse();
      return;
    case "title":
      entries.sort(
        (a, b) =>
          sign * collator.compare(a.titleDisplay, b.titleDisplay) ||
          a.libraryIndex - b.libraryIndex,
      );
      return;
    case "artist":
      entries.sort(
        (a, b) =>
          sign * collator.compare(a.artistSortLabel, b.artistSortLabel) ||
          a.libraryIndex - b.libraryIndex,
      );
      return;
    case "album":
      entries.sort(
        (a, b) =>
          sign * collator.compare(a.albumSortLabel, b.albumSortLabel) ||
          a.libraryIndex - b.libraryIndex,
      );
      return;
    case "playCount":
      entries.sort((a, b) => {
        const aCount = playStats.get(a.trackId)?.playCount ?? 0;
        const bCount = playStats.get(b.trackId)?.playCount ?? 0;
        return sign * (aCount - bCount) || a.libraryIndex - b.libraryIndex;
      });
      return;
    case "lastPlayedAt":
      entries.sort((a, b) => {
        const aTs = playStats.get(a.trackId)?.lastPlayedAt;
        const bTs = playStats.get(b.trackId)?.lastPlayedAt;
        if (aTs === undefined && bTs === undefined) return a.libraryIndex - b.libraryIndex;
        if (aTs === undefined) return 1;
        if (bTs === undefined) return -1;
        return sign * (aTs - bTs) || a.libraryIndex - b.libraryIndex;
      });
      return;
  }
}

export function evaluateSmartPlaylist(
  definition: Pick<SmartPlaylistDraft, "match" | "rules" | "sort" | "limit">,
  index: readonly EvaluationTrack[],
  ctx: EvaluationContext,
): SmartPlaylistEvaluation {
  const predicates = definition.rules.map((rule) => compileRule(rule, ctx.now));
  const matched: EvaluationTrack[] = [];

  if (predicates.length === 0) {
    for (let i = 0; i < index.length; i++) matched.push(index[i]!);
  } else if (definition.match === "all") {
    for (let i = 0; i < index.length; i++) {
      const entry = index[i]!;
      let ok = true;
      for (let j = 0; j < predicates.length; j++) {
        if (!predicates[j]!(entry, ctx)) {
          ok = false;
          break;
        }
      }
      if (ok) matched.push(entry);
    }
  } else {
    for (let i = 0; i < index.length; i++) {
      const entry = index[i]!;
      let ok = false;
      for (let j = 0; j < predicates.length; j++) {
        if (predicates[j]!(entry, ctx)) {
          ok = true;
          break;
        }
      }
      if (ok) matched.push(entry);
    }
  }

  sortEntries(matched, definition.sort, ctx.playStats);

  const totalMatched = matched.length;
  const limit = definition.limit;
  const truncated = limit !== null && totalMatched > limit;
  const sliced = truncated ? matched.slice(0, limit) : matched;
  return {
    tracks: sliced.map((entry) => entry.track),
    totalMatched,
    truncated,
  };
}

export function formatRuleLabel(rule: SmartPlaylistRule): string {
  switch (rule.field) {
    case "title":
    case "artist":
    case "album": {
      const field = FIELD_LABELS[rule.field];
      if (rule.operator === "isEmpty") return `${field}: タグなし`;
      if (rule.operator === "isNotEmpty") return `${field}: タグあり`;
      const op = TEXT_OPERATOR_LABELS[rule.operator];
      return `${field}「${rule.value}」${op === "次を含む" ? "を含む" : op === "次を含まない" ? "を含まない" : op === "次と一致" ? "と一致" : "と不一致"}`;
    }
    case "folder": {
      const target = rule.value || "ルート直下";
      if (rule.operator === "under") {
        return rule.value ? `フォルダー「${rule.value}」配下` : "全フォルダー";
      }
      if (rule.operator === "equals") return `フォルダー「${target}」一致`;
      if (rule.operator === "contains") return `フォルダーに「${rule.value}」を含む`;
      return `フォルダーに「${rule.value}」を含まない`;
    }
    case "favorite":
      return rule.value ? "お気に入り" : "お気に入り以外";
    case "playCount":
      return `再生回数 ${rule.value} 回${NUMBER_OPERATOR_LABELS[rule.operator]}`;
    case "lastPlayedAt":
      return `${rule.value} ${RELATIVE_DATE_OPERATOR_LABELS[rule.operator]}`;
    case "unplayed":
      return rule.value ? "未再生（記録なし）" : "再生済み";
  }
}

export function describeSortOrder(sort: SmartPlaylistSort, count?: number): string {
  const direction = sort.direction === "asc" ? "昇順" : "降順";
  const base = `${SORT_KEY_LABELS[sort.key]}（${direction}）`;
  return count !== undefined ? `${count} 曲を${base}` : base;
}

export function summarizeSmartPlaylist(
  definition: Pick<SmartPlaylistDraft, "match" | "rules" | "sort" | "limit">,
): string {
  const parts: string[] = [];
  if (definition.rules.length === 0) {
    parts.push("すべての曲");
  } else {
    const separator = definition.match === "all" ? " かつ " : " または ";
    const preview = definition.rules.slice(0, 2).map(formatRuleLabel).join(separator);
    parts.push(
      definition.rules.length > 2 ? `${preview} ほか ${definition.rules.length - 2} 件` : preview,
    );
  }
  parts.push(describeSortOrder(definition.sort));
  if (definition.limit !== null) parts.push(`最大 ${definition.limit} 曲`);
  return parts.join(" · ");
}
