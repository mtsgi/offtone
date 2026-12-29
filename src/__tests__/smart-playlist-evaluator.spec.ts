// @vitest-environment node
import { describe, expect, it } from "vite-plus/test";
import { trackId, type TrackMetadata } from "../lib/catalog";
import type { Track } from "../lib/library";
import { UNKNOWN_ALBUM, UNKNOWN_ARTIST } from "../lib/music-catalog";
import type { PlayStats } from "../lib/play-history";
import {
  buildEvaluationIndex,
  collectLibraryFolders,
  describeSortOrder,
  evaluateSmartPlaylist,
  formatRuleLabel,
  localDayKey,
  localDaysAgoStart,
  msUntilNextLocalMidnight,
  smartPlaylistDependencies,
  summarizeSmartPlaylist,
} from "../lib/smart-playlist-evaluator";
import {
  MAX_SMART_PLAYLIST_LIMIT,
  MAX_SMART_PLAYLIST_RULES,
  SMART_PLAYLIST_PRESETS,
  SMART_PLAYLIST_VERSION,
  defaultRuleForField,
  parseStoredSmartPlaylist,
  validateSmartPlaylistDraft,
  type SmartPlaylistDraft,
  type SmartPlaylistRule,
} from "../lib/smart-playlists";

const ROOT = "root-a";

function makeTrack(path: string, metadata?: TrackMetadata, rootId: string | null = ROOT): Track {
  const name = path.split("/").pop() ?? path;
  return {
    id: rootId ? trackId(rootId, path) : undefined,
    name,
    path,
    metadata,
    handle: {} as FileSystemFileHandle,
  };
}

function makeStats(track: Track, playCount: number, lastPlayedAt: number): PlayStats {
  return {
    trackId: track.id!,
    rootId: ROOT,
    playCount,
    lastPlayedAt,
  };
}

function draft(partial: Partial<SmartPlaylistDraft> = {}): SmartPlaylistDraft {
  return {
    name: "Test",
    match: "all",
    rules: [],
    sort: { key: "library", direction: "asc" },
    limit: null,
    ...partial,
  };
}

describe("smart playlist validation and stored record parsing", () => {
  it("normalizes valid drafts and presets", () => {
    const res = validateSmartPlaylistDraft({
      name: "  Morning Mix  ",
      match: "all",
      rules: [
        { id: "r1", field: "artist", operator: "contains", value: "  Aimer  " },
        { id: "r2", field: "folder", operator: "under", value: " /Pop/2025/ " },
        { id: "r3", field: "title", operator: "isEmpty", value: "ignored" },
      ],
      sort: { key: "playCount", direction: "desc" },
      limit: 25,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.draft.name).toBe("Morning Mix");
    expect(res.draft.rules[0]).toMatchObject({ field: "artist", value: "Aimer" });
    expect(res.draft.rules[1]).toMatchObject({ field: "folder", value: "Pop/2025" });
    expect(res.draft.rules[2]).toMatchObject({ field: "title", operator: "isEmpty", value: "" });
    expect(res.draft.limit).toBe(25);

    for (const preset of SMART_PLAYLIST_PRESETS) {
      expect(validateSmartPlaylistDraft(preset.createDraft()).ok).toBe(true);
    }
  });

  it("allows empty rules list for sort+limit playlists", () => {
    const res = validateSmartPlaylistDraft(draft({ rules: [], limit: 50 }));
    expect(res.ok).toBe(true);
  });

  it("rejects blank names, invalid numbers, invalid limits, invalid text queries and too many rules", () => {
    const invalid = validateSmartPlaylistDraft({
      name: "   ",
      match: "xor",
      rules: [
        { id: "t1", field: "title", operator: "contains", value: "   " },
        { id: "f1", field: "folder", operator: "contains", value: "" },
        { id: "c1", field: "playCount", operator: "gte", value: -1 },
        { id: "c2", field: "playCount", operator: "eq", value: 1.5 },
        { id: "d1", field: "lastPlayedAt", operator: "withinDays", value: 0 },
        { id: "d2", field: "lastPlayedAt", operator: "withinDays", value: Number.NaN },
        { id: "u1", field: "unknown", operator: "is", value: true },
      ],
      sort: { key: "bad", direction: "up" },
      limit: 0,
    });
    expect(invalid.ok).toBe(false);
    if (invalid.ok) return;
    expect(invalid.errors.name).toBeTruthy();
    expect(invalid.errors.match).toBeTruthy();
    expect(invalid.errors.sort).toBeTruthy();
    expect(invalid.errors.limit).toBeTruthy();
    expect(Object.keys(invalid.errors.ruleErrors)).toEqual([
      "t1",
      "f1",
      "c1",
      "c2",
      "d1",
      "d2",
      "u1",
    ]);

    const overLimit = validateSmartPlaylistDraft(draft({ limit: MAX_SMART_PLAYLIST_LIMIT + 1 }));
    expect(overLimit.ok).toBe(false);

    const tooManyRules = validateSmartPlaylistDraft(
      draft({
        rules: Array.from({ length: MAX_SMART_PLAYLIST_RULES + 1 }, () =>
          defaultRuleForField("favorite"),
        ),
      }),
    );
    expect(tooManyRules.ok).toBe(false);
  });

  it("safely rejects corrupted or future-version stored records", () => {
    expect(parseStoredSmartPlaylist(null)).toBeUndefined();
    expect(parseStoredSmartPlaylist({ version: 999, id: "x", rootId: ROOT })).toBeUndefined();
    expect(
      parseStoredSmartPlaylist({
        version: SMART_PLAYLIST_VERSION,
        id: "ok",
        rootId: ROOT,
        name: "Valid",
        match: "all",
        rules: [],
        sort: { key: "library", direction: "asc" },
        limit: null,
        createdAt: 100,
        updatedAt: 200,
      }),
    ).toMatchObject({ id: "ok", name: "Valid" });
    expect(
      parseStoredSmartPlaylist({
        version: SMART_PLAYLIST_VERSION,
        id: "bad-rule",
        rootId: ROOT,
        name: "Corrupt",
        match: "all",
        rules: [{ id: "1", field: "playCount", operator: "gte", value: -5 }],
        sort: { key: "library", direction: "asc" },
        limit: null,
        createdAt: 100,
        updatedAt: 200,
      }),
    ).toBeUndefined();
  });
});

describe("smart playlist pure evaluator", () => {
  it("filters out tracks from other roots or without persistent IDs", () => {
    const a = makeTrack("a.mp3", { title: "A" }, ROOT);
    const foreign = makeTrack("b.mp3", { title: "B" }, "root-other");
    const transient = makeTrack("c.mp3", { title: "C" }, null);
    const index = buildEvaluationIndex(ROOT, [a, foreign, transient]);
    expect(index.map((entry) => entry.track)).toEqual([a]);
  });

  it("distinguishes missing tags from literal unknown labels and handles title/artist/album operators", () => {
    const untagged = makeTrack("plain-song.mp3");
    const literalUnknown = makeTrack("literal.mp3", {
      title: "Literal",
      artist: UNKNOWN_ARTIST,
      album: UNKNOWN_ALBUM,
    });
    const tagged = makeTrack("tagged.mp3", {
      title: "Night Sky",
      artist: "Blue Moon",
      albumArtist: "Star Ensemble",
      album: "Midnight Sessions",
    });

    const index = buildEvaluationIndex(ROOT, [untagged, literalUnknown, tagged]);
    const ctx = { favoriteIds: new Set<string>(), playStats: new Map<string, PlayStats>(), now: 0 };

    // Missing artist/album must NOT match "不明なアーティスト" / "不明なアルバム"
    expect(
      evaluateSmartPlaylist(
        draft({
          rules: [{ id: "1", field: "artist", operator: "equals", value: UNKNOWN_ARTIST }],
        }),
        index,
        ctx,
      ).tracks,
    ).toEqual([literalUnknown]);

    expect(
      evaluateSmartPlaylist(
        draft({
          rules: [{ id: "1", field: "album", operator: "contains", value: UNKNOWN_ALBUM }],
        }),
        index,
        ctx,
      ).tracks,
    ).toEqual([literalUnknown]);

    // isEmpty / isNotEmpty distinguish absent tags
    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "artist", operator: "isEmpty", value: "" }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([untagged]);

    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "title", operator: "isEmpty", value: "" }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([untagged]);

    // Title contains uses display fallback (filename without extension)
    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "title", operator: "contains", value: "PLAIN" }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([untagged]);

    // Artist matches albumArtist as well (case-insensitive)
    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "artist", operator: "contains", value: "ensemble" }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([tagged]);

    // notContains includes missing tags
    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "album", operator: "notContains", value: "midnight" }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([untagged, literalUnknown]);
  });

  it("handles folder hierarchy boundaries accurately without prefix collisions", () => {
    const rootTrack = makeTrack("intro.mp3");
    const popTrack = makeTrack("Pop/hit.mp3");
    const popSubTrack = makeTrack("Pop/2025/single.mp3");
    const pop2Track = makeTrack("Pop2/other.mp3");
    const index = buildEvaluationIndex(ROOT, [rootTrack, popTrack, popSubTrack, pop2Track]);
    const ctx = { favoriteIds: new Set<string>(), playStats: new Map<string, PlayStats>(), now: 0 };

    expect(collectLibraryFolders(index)).toEqual(["Pop", "Pop/2025", "Pop2"]);

    // under "Pop" matches "Pop" and "Pop/2025", NOT "Pop2"
    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "folder", operator: "under", value: "Pop" }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([popTrack, popSubTrack]);

    // equals "" matches root-level tracks only
    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "folder", operator: "equals", value: "" }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([rootTrack]);

    // under "" matches all folders
    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "folder", operator: "under", value: "" }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([rootTrack, popTrack, popSubTrack, pop2Track]);

    // contains / notContains
    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "folder", operator: "contains", value: "2025" }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([popSubTrack]);
  });

  it("evaluates favorites, playCount, unplayed, AND/OR, sorting, and limits", () => {
    const t1 = makeTrack("1.mp3", { title: "Gamma", artist: "B" });
    const t2 = makeTrack("2.mp3", { title: "Alpha", artist: "A" });
    const t3 = makeTrack("3.mp3", { title: "Beta", artist: "A" });
    const t4 = makeTrack("4.mp3", { title: "Delta", artist: "C" });
    const index = buildEvaluationIndex(ROOT, [t1, t2, t3, t4]);
    const favs = new Set([t1.id!, t3.id!]);
    const stats = new Map<string, PlayStats>([
      [t1.id!, makeStats(t1, 10, 5000)],
      [t2.id!, makeStats(t2, 3, 2000)],
      [t3.id!, makeStats(t3, 3, 8000)],
      // t4 has no stats (unplayed)
    ]);
    const ctx = { favoriteIds: favs, playStats: stats, now: 10_000 };

    // AND: favorite AND playCount >= 5
    expect(
      evaluateSmartPlaylist(
        draft({
          match: "all",
          rules: [
            { id: "1", field: "favorite", operator: "is", value: true },
            { id: "2", field: "playCount", operator: "gte", value: 5 },
          ],
        }),
        index,
        ctx,
      ).tracks,
    ).toEqual([t1]);

    // OR: favorite OR unplayed
    expect(
      evaluateSmartPlaylist(
        draft({
          match: "any",
          rules: [
            { id: "1", field: "favorite", operator: "is", value: true },
            { id: "2", field: "unplayed", operator: "is", value: true },
          ],
        }),
        index,
        ctx,
      ).tracks,
    ).toEqual([t1, t3, t4]);

    // playCount operators (<, <=, =, >)
    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "playCount", operator: "eq", value: 0 }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([t4]);

    // Sort by lastPlayedAt asc & desc puts unplayed (missing) last (NULLS LAST)
    expect(
      evaluateSmartPlaylist(draft({ sort: { key: "lastPlayedAt", direction: "desc" } }), index, ctx)
        .tracks,
    ).toEqual([t3, t1, t2, t4]);

    expect(
      evaluateSmartPlaylist(draft({ sort: { key: "lastPlayedAt", direction: "asc" } }), index, ctx)
        .tracks,
    ).toEqual([t2, t1, t3, t4]);

    // Sort by playCount asc + deterministic tie-break (libraryIndex) + limit
    const limited = evaluateSmartPlaylist(
      draft({ sort: { key: "playCount", direction: "asc" }, limit: 2 }),
      index,
      ctx,
    );
    expect(limited).toEqual({
      tracks: [t4, t2],
      totalMatched: 4,
      truncated: true,
    });

    // Sort by title asc
    expect(
      evaluateSmartPlaylist(draft({ sort: { key: "title", direction: "asc" } }), index, ctx).tracks,
    ).toEqual([t2, t3, t4, t1]);
  });

  it("evaluates relative date rules strictly on local calendar day boundaries", () => {
    const now = new Date(2026, 11, 28, 15, 30, 0, 0).getTime(); // 2026-12-28 15:30 local
    const cutoff30 = localDaysAgoStart(now, 30); // 2026-11-28 00:00:00.000 local
    expect(localDayKey(now)).toBe("2026-12-28");
    expect(localDayKey(cutoff30)).toBe("2026-11-28");
    expect(msUntilNextLocalMidnight(now)).toBeGreaterThan(0);

    const exactBoundary = makeTrack("boundary.mp3");
    const oneMsBefore = makeTrack("before.mp3");
    const todayTrack = makeTrack("today.mp3");
    const neverPlayed = makeTrack("never.mp3");

    const index = buildEvaluationIndex(ROOT, [exactBoundary, oneMsBefore, todayTrack, neverPlayed]);
    const stats = new Map<string, PlayStats>([
      [exactBoundary.id!, makeStats(exactBoundary, 1, cutoff30)],
      [oneMsBefore.id!, makeStats(oneMsBefore, 1, cutoff30 - 1)],
      [todayTrack.id!, makeStats(todayTrack, 1, now - 1000)],
    ]);
    const ctx = { favoriteIds: new Set<string>(), playStats: stats, now };

    // withinDays(30): includes exact midnight cutoff and today, excludes cutoff-1 and neverPlayed
    expect(
      evaluateSmartPlaylist(
        draft({ rules: [{ id: "1", field: "lastPlayedAt", operator: "withinDays", value: 30 }] }),
        index,
        ctx,
      ).tracks,
    ).toEqual([exactBoundary, todayTrack]);

    // olderThanDays(30): played tracks strictly before cutoff (excludes neverPlayed)
    expect(
      evaluateSmartPlaylist(
        draft({
          rules: [{ id: "1", field: "lastPlayedAt", operator: "olderThanDays", value: 30 }],
        }),
        index,
        ctx,
      ).tracks,
    ).toEqual([oneMsBefore]);

    // notPlayedWithinDays(30): strictly before cutoff OR neverPlayed
    expect(
      evaluateSmartPlaylist(
        draft({
          rules: [{ id: "1", field: "lastPlayedAt", operator: "notPlayedWithinDays", value: 30 }],
        }),
        index,
        ctx,
      ).tracks,
    ).toEqual([oneMsBefore, neverPlayed]);

    // Advance clock to next day 00:00:00.000 -> exactBoundary flips out of withinDays(30)
    const nextDay = new Date(2026, 11, 29, 0, 0, 0, 0).getTime();
    expect(
      evaluateSmartPlaylist(
        draft({
          rules: [{ id: "1", field: "lastPlayedAt", operator: "olderThanDays", value: 30 }],
        }),
        index,
        { ...ctx, now: nextDay },
      ).tracks,
    ).toEqual([exactBoundary, oneMsBefore]);
  });

  it("tracks dependency flags and produces readable summaries", () => {
    const metaOnly: SmartPlaylistRule[] = [
      { id: "1", field: "artist", operator: "contains", value: "Kenshi" },
    ];
    expect(
      smartPlaylistDependencies(
        draft({ rules: metaOnly, sort: { key: "title", direction: "asc" } }),
      ),
    ).toEqual({
      usesFavorites: false,
      usesPlayStats: false,
      usesRelativeDate: false,
    });

    expect(
      smartPlaylistDependencies(
        draft({
          rules: [
            { id: "1", field: "favorite", operator: "is", value: true },
            { id: "2", field: "lastPlayedAt", operator: "notPlayedWithinDays", value: 30 },
          ],
          sort: { key: "playCount", direction: "desc" },
        }),
      ),
    ).toEqual({
      usesFavorites: true,
      usesPlayStats: true,
      usesRelativeDate: true,
    });

    expect(formatRuleLabel({ id: "1", field: "favorite", operator: "is", value: true })).toBe(
      "お気に入り",
    );
    expect(describeSortOrder({ key: "playCount", direction: "desc" }, 12)).toBe(
      "12 曲を再生回数（降順）",
    );
    expect(
      summarizeSmartPlaylist(
        draft({ rules: [], sort: { key: "playCount", direction: "asc" }, limit: 50 }),
      ),
    ).toContain("すべての曲");
  });

  it("evaluates 5,000 tracks accurately and quickly", () => {
    const count = 5000;
    const now = new Date(2026, 11, 28, 12, 0, 0).getTime();
    const oldTs = localDaysAgoStart(now, 45);
    const recentTs = localDaysAgoStart(now, 5);
    const tracks: Track[] = [];
    const favoriteIds = new Set<string>();
    const playStats = new Map<string, PlayStats>();

    for (let i = 0; i < count; i++) {
      const folder = i % 5 === 0 ? "Favorites/Rock" : "Pop/General";
      const track = makeTrack(`${folder}/track-${String(i).padStart(4, "0")}.mp3`, {
        title: `Track ${i}`,
        artist: i % 10 === 0 ? "Target Artist" : `Artist ${i % 50}`,
        album: `Album ${i % 100}`,
      });
      tracks.push(track);
      if (i % 4 === 0) favoriteIds.add(track.id!);
      if (i % 3 !== 0) {
        playStats.set(track.id!, makeStats(track, (i % 20) + 1, i % 2 === 0 ? oldTs : recentTs));
      }
    }

    const start = performance.now();
    const index = buildEvaluationIndex(ROOT, tracks);
    const result = evaluateSmartPlaylist(
      draft({
        match: "all",
        rules: [
          { id: "1", field: "favorite", operator: "is", value: true },
          { id: "2", field: "lastPlayedAt", operator: "notPlayedWithinDays", value: 30 },
          { id: "3", field: "folder", operator: "under", value: "Favorites" },
        ],
        sort: { key: "playCount", direction: "asc" },
        limit: 100,
      }),
      index,
      { favoriteIds, playStats, now },
    );
    const elapsedMs = performance.now() - start;

    // Matching tracks: i % 4 === 0 && i % 5 === 0 (=> i % 20 === 0, 250 tracks);
    // all i % 20 === 0 are even, so either unplayed (i % 3 === 0) or oldTs (i % 2 === 0) => all 250 match!
    expect(result.totalMatched).toBe(250);
    expect(result.tracks).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(elapsedMs).toBeLessThan(500);
  });
});
