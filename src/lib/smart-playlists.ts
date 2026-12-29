import type { RootId } from "./catalog";
import { SMART_PLAYLISTS, readIndex, readRequest, runTransaction } from "./indexed-db";

export type SmartPlaylistId = string;
export type SmartPlaylistCombinator = "all" | "any";

export const SMART_PLAYLIST_VERSION = 1 as const;
export const MAX_SMART_PLAYLIST_RULES = 20;
export const MAX_SMART_PLAYLIST_LIMIT = 5000;
export const MAX_PLAY_COUNT_VALUE = 1_000_000;
export const MAX_RELATIVE_DAYS = 36_500;

export const TEXT_FIELDS = ["title", "artist", "album"] as const;
export type TextField = (typeof TEXT_FIELDS)[number];

export const TEXT_OPERATORS = [
  "contains",
  "notContains",
  "equals",
  "notEquals",
  "isEmpty",
  "isNotEmpty",
] as const;
export type TextOperator = (typeof TEXT_OPERATORS)[number];

export const FOLDER_OPERATORS = ["under", "equals", "contains", "notContains"] as const;
export type FolderOperator = (typeof FOLDER_OPERATORS)[number];

export const NUMBER_OPERATORS = ["eq", "gte", "lte", "gt", "lt"] as const;
export type NumberOperator = (typeof NUMBER_OPERATORS)[number];

export const RELATIVE_DATE_OPERATORS = [
  "withinDays",
  "notPlayedWithinDays",
  "olderThanDays",
] as const;
export type RelativeDateOperator = (typeof RELATIVE_DATE_OPERATORS)[number];

export const SMART_PLAYLIST_FIELDS = [
  "title",
  "artist",
  "album",
  "folder",
  "favorite",
  "playCount",
  "lastPlayedAt",
  "unplayed",
] as const;
export type SmartPlaylistField = (typeof SMART_PLAYLIST_FIELDS)[number];

export const SMART_PLAYLIST_SORT_KEYS = [
  "library",
  "title",
  "artist",
  "album",
  "playCount",
  "lastPlayedAt",
] as const;
export type SmartPlaylistSortKey = (typeof SMART_PLAYLIST_SORT_KEYS)[number];
export type SmartPlaylistSortDirection = "asc" | "desc";

export type SmartPlaylistRule =
  | { id: string; field: TextField; operator: TextOperator; value: string }
  | { id: string; field: "folder"; operator: FolderOperator; value: string }
  | { id: string; field: "favorite"; operator: "is"; value: boolean }
  | { id: string; field: "playCount"; operator: NumberOperator; value: number }
  | { id: string; field: "lastPlayedAt"; operator: RelativeDateOperator; value: number }
  | { id: string; field: "unplayed"; operator: "is"; value: boolean };

export interface SmartPlaylistSort {
  key: SmartPlaylistSortKey;
  direction: SmartPlaylistSortDirection;
}

export interface SmartPlaylistDraft {
  name: string;
  match: SmartPlaylistCombinator;
  rules: SmartPlaylistRule[];
  sort: SmartPlaylistSort;
  limit: number | null;
}

export interface SmartPlaylist extends SmartPlaylistDraft {
  version: typeof SMART_PLAYLIST_VERSION;
  id: SmartPlaylistId;
  rootId: RootId;
  createdAt: number;
  updatedAt: number;
}

export interface SmartPlaylistValidationErrors {
  name?: string;
  match?: string;
  rules?: string;
  ruleErrors: Record<string, string>;
  sort?: string;
  limit?: string;
}

export type SmartPlaylistValidationResult =
  | { ok: true; draft: SmartPlaylistDraft }
  | { ok: false; errors: SmartPlaylistValidationErrors };

export interface SmartPlaylistPreset {
  id: string;
  label: string;
  createDraft: () => SmartPlaylistDraft;
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

export function normalizeFolderRuleValue(raw: string): string {
  return raw.trim().replace(/^\/+|\/+$/g, "");
}

export function createRuleId(): string {
  return crypto.randomUUID();
}

export function defaultRuleForField(
  field: SmartPlaylistField,
  id: string = createRuleId(),
): SmartPlaylistRule {
  switch (field) {
    case "title":
    case "artist":
    case "album":
      return { id, field, operator: "contains", value: "" };
    case "folder":
      return { id, field: "folder", operator: "under", value: "" };
    case "favorite":
      return { id, field: "favorite", operator: "is", value: true };
    case "playCount":
      return { id, field: "playCount", operator: "gte", value: 1 };
    case "lastPlayedAt":
      return { id, field: "lastPlayedAt", operator: "notPlayedWithinDays", value: 30 };
    case "unplayed":
      return { id, field: "unplayed", operator: "is", value: true };
  }
}

export function createEmptySmartPlaylistDraft(): SmartPlaylistDraft {
  return {
    name: "",
    match: "all",
    rules: [defaultRuleForField("favorite")],
    sort: { key: "library", direction: "asc" },
    limit: null,
  };
}

export const SMART_PLAYLIST_PRESETS: readonly SmartPlaylistPreset[] = [
  {
    id: "neglected-favorites",
    label: "30日以上聴いていないお気に入り",
    createDraft: () => ({
      name: "30日以上聴いていないお気に入り",
      match: "all",
      rules: [
        { id: createRuleId(), field: "favorite", operator: "is", value: true },
        { id: createRuleId(), field: "lastPlayedAt", operator: "notPlayedWithinDays", value: 30 },
      ],
      sort: { key: "lastPlayedAt", direction: "asc" },
      limit: null,
    }),
  },
  {
    id: "unplayed",
    label: "未再生の曲",
    createDraft: () => ({
      name: "未再生の曲",
      match: "all",
      rules: [{ id: createRuleId(), field: "unplayed", operator: "is", value: true }],
      sort: { key: "library", direction: "asc" },
      limit: null,
    }),
  },
  {
    id: "least-played-50",
    label: "再生回数が少ない 50 曲",
    createDraft: () => ({
      name: "再生回数が少ない 50 曲",
      match: "all",
      rules: [],
      sort: { key: "playCount", direction: "asc" },
      limit: 50,
    }),
  },
  {
    id: "top-favorites",
    label: "よく聴くお気に入り",
    createDraft: () => ({
      name: "よく聴くお気に入り",
      match: "all",
      rules: [
        { id: createRuleId(), field: "favorite", operator: "is", value: true },
        { id: createRuleId(), field: "playCount", operator: "gte", value: 1 },
      ],
      sort: { key: "playCount", direction: "desc" },
      limit: 50,
    }),
  },
];

function validateRule(raw: unknown): { rule?: SmartPlaylistRule; error?: string; id: string } {
  if (!raw || typeof raw !== "object") return { id: "", error: "条件の形式が不正です。" };
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" && record.id.trim() ? record.id.trim() : createRuleId();
  const field = record.field;
  const operator = record.operator;
  const value = record.value;

  if (isOneOf(TEXT_FIELDS, field)) {
    if (!isOneOf(TEXT_OPERATORS, operator)) {
      return { id, error: "不正な比較方法です。" };
    }
    if (operator === "isEmpty" || operator === "isNotEmpty") {
      return { id, rule: { id, field, operator, value: "" } };
    }
    if (typeof value !== "string" || !value.trim()) {
      return { id, error: "検索語を入力してください。" };
    }
    return { id, rule: { id, field, operator, value: value.trim() } };
  }

  if (field === "folder") {
    if (!isOneOf(FOLDER_OPERATORS, operator)) {
      return { id, error: "不正な比較方法です。" };
    }
    if (typeof value !== "string") {
      return { id, error: "フォルダー名を入力してください。" };
    }
    if (operator === "contains" || operator === "notContains") {
      const trimmed = value.trim();
      if (!trimmed) return { id, error: "フォルダー名の一部を入力してください。" };
      return { id, rule: { id, field: "folder", operator, value: trimmed } };
    }
    return { id, rule: { id, field: "folder", operator, value: normalizeFolderRuleValue(value) } };
  }

  if (field === "favorite" || field === "unplayed") {
    if (operator !== "is" || typeof value !== "boolean") {
      return { id, error: "条件の値が不正です。" };
    }
    return { id, rule: { id, field, operator: "is", value } };
  }

  if (field === "playCount") {
    if (!isOneOf(NUMBER_OPERATORS, operator)) {
      return { id, error: "不正な比較方法です。" };
    }
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > MAX_PLAY_COUNT_VALUE
    ) {
      return { id, error: `0〜${MAX_PLAY_COUNT_VALUE} の整数を入力してください。` };
    }
    return { id, rule: { id, field: "playCount", operator, value } };
  }

  if (field === "lastPlayedAt") {
    if (!isOneOf(RELATIVE_DATE_OPERATORS, operator)) {
      return { id, error: "不正な比較方法です。" };
    }
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > MAX_RELATIVE_DAYS
    ) {
      return { id, error: `1〜${MAX_RELATIVE_DAYS} の整数（日数）を入力してください。` };
    }
    return { id, rule: { id, field: "lastPlayedAt", operator, value } };
  }

  return { id, error: "未対応の条件項目です。" };
}

export function validateSmartPlaylistDraft(raw: unknown): SmartPlaylistValidationResult {
  const errors: SmartPlaylistValidationErrors = { ruleErrors: {} };
  if (!raw || typeof raw !== "object") {
    errors.name = "プレイリスト名を入力してください。";
    return { ok: false, errors };
  }
  const input = raw as Record<string, unknown>;

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) errors.name = "プレイリスト名を入力してください。";

  const match = input.match;
  if (match !== "all" && match !== "any") {
    errors.match = "条件の組み合わせ方法が不正です。";
  }

  const normalizedRules: SmartPlaylistRule[] = [];
  if (!Array.isArray(input.rules)) {
    errors.rules = "条件一覧の形式が不正です。";
  } else if (input.rules.length > MAX_SMART_PLAYLIST_RULES) {
    errors.rules = `条件は最大 ${MAX_SMART_PLAYLIST_RULES} 件まで設定できます。`;
  } else {
    const seenIds = new Set<string>();
    for (const [index, entry] of input.rules.entries()) {
      const checked = validateRule(entry);
      const key = checked.id || `rule-${index}`;
      if (checked.error || !checked.rule) {
        errors.ruleErrors[key] = checked.error ?? "条件が不正です。";
      } else {
        const uniqueId = seenIds.has(checked.rule.id) ? createRuleId() : checked.rule.id;
        seenIds.add(uniqueId);
        normalizedRules.push(
          uniqueId === checked.rule.id ? checked.rule : { ...checked.rule, id: uniqueId },
        );
      }
    }
  }

  const sortInput = input.sort as Record<string, unknown> | undefined;
  let sort: SmartPlaylistSort | undefined;
  if (
    sortInput &&
    typeof sortInput === "object" &&
    isOneOf(SMART_PLAYLIST_SORT_KEYS, sortInput.key) &&
    (sortInput.direction === "asc" || sortInput.direction === "desc")
  ) {
    sort = { key: sortInput.key, direction: sortInput.direction };
  } else {
    errors.sort = "並び順の設定が不正です。";
  }

  let limit: number | null = null;
  if (input.limit === null || input.limit === undefined) {
    limit = null;
  } else if (
    typeof input.limit === "number" &&
    Number.isSafeInteger(input.limit) &&
    input.limit >= 1 &&
    input.limit <= MAX_SMART_PLAYLIST_LIMIT
  ) {
    limit = input.limit;
  } else {
    errors.limit = `最大件数は 1〜${MAX_SMART_PLAYLIST_LIMIT} の整数で指定してください。`;
  }

  const hasError =
    !!errors.name ||
    !!errors.match ||
    !!errors.rules ||
    !!errors.sort ||
    !!errors.limit ||
    Object.keys(errors.ruleErrors).length > 0;
  if (hasError || !sort || (match !== "all" && match !== "any")) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    draft: { name, match, rules: normalizedRules, sort, limit },
  };
}

export function parseStoredSmartPlaylist(raw: unknown): SmartPlaylist | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  if (record.version !== SMART_PLAYLIST_VERSION) return undefined;
  if (typeof record.id !== "string" || !record.id.trim()) return undefined;
  if (typeof record.rootId !== "string" || !record.rootId) return undefined;
  if (
    typeof record.createdAt !== "number" ||
    !Number.isFinite(record.createdAt) ||
    typeof record.updatedAt !== "number" ||
    !Number.isFinite(record.updatedAt)
  ) {
    return undefined;
  }
  const validated = validateSmartPlaylistDraft(record);
  if (!validated.ok) return undefined;
  return {
    version: SMART_PLAYLIST_VERSION,
    id: record.id,
    rootId: record.rootId,
    ...validated.draft,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function assertValidDraft(draft: SmartPlaylistDraft): SmartPlaylistDraft {
  const result = validateSmartPlaylistDraft(draft);
  if (!result.ok) throw new TypeError("Invalid smart playlist definition");
  return result.draft;
}

async function readSmartPlaylist(
  store: IDBObjectStore,
  rootId: RootId,
  id: SmartPlaylistId,
): Promise<SmartPlaylist | undefined> {
  const raw: unknown = await readRequest(store.get(id));
  const parsed = parseStoredSmartPlaylist(raw);
  return parsed?.rootId === rootId ? parsed : undefined;
}

async function putUpdatedSmartPlaylist(
  store: IDBObjectStore,
  playlist: SmartPlaylist,
): Promise<SmartPlaylist> {
  const updated: SmartPlaylist = {
    ...playlist,
    updatedAt: Math.max(playlist.updatedAt, Date.now()),
  };
  await readRequest(store.put(updated));
  return updated;
}

export async function listSmartPlaylists(rootId: RootId): Promise<SmartPlaylist[]> {
  if (!rootId) return [];
  const raw = await runTransaction([SMART_PLAYLISTS], "readonly", (tx) =>
    readIndex<unknown>(tx.objectStore(SMART_PLAYLISTS).index("byRootUpdatedAt"), rootId, "prev"),
  );
  const valid: SmartPlaylist[] = [];
  for (const item of raw) {
    const parsed = parseStoredSmartPlaylist(item);
    if (parsed && parsed.rootId === rootId) valid.push(parsed);
  }
  return valid;
}

export function getSmartPlaylist(
  rootId: RootId,
  id: SmartPlaylistId,
): Promise<SmartPlaylist | undefined> {
  if (!rootId) return Promise.resolve(undefined);
  return runTransaction([SMART_PLAYLISTS], "readonly", (tx) =>
    readSmartPlaylist(tx.objectStore(SMART_PLAYLISTS), rootId, id),
  );
}

export async function createSmartPlaylist(
  rootId: RootId,
  draft: SmartPlaylistDraft,
): Promise<SmartPlaylist> {
  if (!rootId) throw new TypeError("Expected a registered root ID");
  const normalized = assertValidDraft(draft);
  const now = Date.now();
  const playlist: SmartPlaylist = {
    version: SMART_PLAYLIST_VERSION,
    id: crypto.randomUUID(),
    rootId,
    ...normalized,
    createdAt: now,
    updatedAt: now,
  };
  await runTransaction([SMART_PLAYLISTS], "readwrite", (tx) =>
    readRequest(tx.objectStore(SMART_PLAYLISTS).add(playlist)),
  );
  return playlist;
}

export async function updateSmartPlaylist(
  rootId: RootId,
  id: SmartPlaylistId,
  draft: SmartPlaylistDraft,
): Promise<SmartPlaylist | undefined> {
  const normalized = assertValidDraft(draft);
  return runTransaction([SMART_PLAYLISTS], "readwrite", async (tx) => {
    const store = tx.objectStore(SMART_PLAYLISTS);
    const existing = await readSmartPlaylist(store, rootId, id);
    if (!existing) return undefined;
    return putUpdatedSmartPlaylist(store, {
      ...existing,
      ...normalized,
    });
  });
}

export async function renameSmartPlaylist(
  rootId: RootId,
  id: SmartPlaylistId,
  name: string,
): Promise<SmartPlaylist | undefined> {
  const trimmed = name.trim();
  if (!trimmed) throw new TypeError("Smart playlist name must not be blank");
  return runTransaction([SMART_PLAYLISTS], "readwrite", async (tx) => {
    const store = tx.objectStore(SMART_PLAYLISTS);
    const existing = await readSmartPlaylist(store, rootId, id);
    if (!existing) return undefined;
    return putUpdatedSmartPlaylist(store, { ...existing, name: trimmed });
  });
}

export function deleteSmartPlaylist(rootId: RootId, id: SmartPlaylistId): Promise<boolean> {
  return runTransaction([SMART_PLAYLISTS], "readwrite", async (tx) => {
    const store = tx.objectStore(SMART_PLAYLISTS);
    if (!(await readSmartPlaylist(store, rootId, id))) return false;
    await readRequest(store.delete(id));
    return true;
  });
}
