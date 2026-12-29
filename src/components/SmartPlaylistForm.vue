<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  useId,
  useTemplateRef,
  watch,
} from "vue";
import { trackArtist, trackTitle } from "../lib/music-catalog";
import {
  FIELD_LABELS,
  FOLDER_OPERATOR_LABELS,
  NUMBER_OPERATOR_LABELS,
  RELATIVE_DATE_OPERATOR_LABELS,
  SORT_KEY_LABELS,
  TEXT_OPERATOR_LABELS,
  smartPlaylistDependencies,
} from "../lib/smart-playlist-evaluator";
import {
  FOLDER_OPERATORS,
  MAX_PLAY_COUNT_VALUE,
  MAX_RELATIVE_DAYS,
  MAX_SMART_PLAYLIST_LIMIT,
  MAX_SMART_PLAYLIST_RULES,
  NUMBER_OPERATORS,
  RELATIVE_DATE_OPERATORS,
  SMART_PLAYLIST_FIELDS,
  SMART_PLAYLIST_PRESETS,
  SMART_PLAYLIST_SORT_KEYS,
  TEXT_OPERATORS,
  createEmptySmartPlaylistDraft,
  defaultRuleForField,
  validateSmartPlaylistDraft,
  type FolderOperator,
  type NumberOperator,
  type RelativeDateOperator,
  type SmartPlaylistCombinator,
  type SmartPlaylistDraft,
  type SmartPlaylistField,
  type SmartPlaylistPreset,
  type SmartPlaylistRule,
  type SmartPlaylistSortDirection,
  type SmartPlaylistSortKey,
  type SmartPlaylistValidationErrors,
  type TextOperator,
} from "../lib/smart-playlists";
import { useSmartPlaylistsStore } from "../stores/smart-playlists";

const props = defineProps<{
  initial?: SmartPlaylistDraft;
  disabled?: boolean;
  errorMessage?: string;
}>();
const emit = defineEmits<{ save: [draft: SmartPlaylistDraft]; cancel: [] }>();

const store = useSmartPlaylistsStore();
const baseId = useId();
const nameId = `${baseId}-name`;
const nameErrorId = `${baseId}-name-error`;
const matchId = `${baseId}-match`;
const sortKeyId = `${baseId}-sort-key`;
const sortDirId = `${baseId}-sort-dir`;
const limitId = `${baseId}-limit`;
const limitErrorId = `${baseId}-limit-error`;
const folderListId = `${baseId}-folders`;

const nameInput = useTemplateRef("nameInput");

function cloneRules(rules: readonly SmartPlaylistRule[]): SmartPlaylistRule[] {
  return rules.map((rule) => ({ ...rule }));
}

const seed = props.initial ?? createEmptySmartPlaylistDraft();
const name = ref(seed.name);
const match = ref<SmartPlaylistCombinator>(seed.match);
const rules = ref<SmartPlaylistRule[]>(cloneRules(seed.rules));
const sortKey = ref<SmartPlaylistSortKey>(seed.sort.key);
const sortDirection = ref<SmartPlaylistSortDirection>(seed.sort.direction);
const limitText = ref(seed.limit === null ? "" : String(seed.limit));
const showErrors = ref(false);

const selectClass =
  "min-h-11 w-full rounded-md border border-default bg-default px-3 text-sm text-default focus-visible:outline-2 focus-visible:outline-primary";
const inputClass =
  "min-h-11 w-full rounded-md border border-default bg-default px-3 text-sm text-default focus-visible:outline-2 focus-visible:outline-primary";

function parseLimit(): number | null {
  const trimmed = String(limitText.value ?? "").trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return Number.NaN;
  return Number(trimmed);
}

function buildRawDraft(): SmartPlaylistDraft {
  return {
    name: name.value,
    match: match.value,
    rules: rules.value.map((rule) => ({ ...rule })),
    sort: { key: sortKey.value, direction: sortDirection.value },
    limit: parseLimit(),
  };
}

const validation = computed(() => validateSmartPlaylistDraft(buildRawDraft()));
const errors = computed<SmartPlaylistValidationErrors>(() =>
  validation.value.ok ? { ruleErrors: {} } : validation.value.errors,
);

const previewValidation = computed(() =>
  validateSmartPlaylistDraft({
    ...buildRawDraft(),
    name: name.value.trim() || "__preview__",
  }),
);

const previewDraft = shallowRef<SmartPlaylistDraft | undefined>(
  previewValidation.value.ok ? previewValidation.value.draft : undefined,
);
let previewTimer: ReturnType<typeof setTimeout> | undefined;

watch(
  previewValidation,
  (result) => {
    clearTimeout(previewTimer);
    if (!result.ok) {
      previewDraft.value = undefined;
      return;
    }
    const next = result.draft;
    if (smartPlaylistDependencies(next).usesPlayStats) store.ensurePlayStats();
    previewTimer = setTimeout(() => {
      previewDraft.value = next;
    }, 150);
  },
  { immediate: true },
);

const previewResult = computed(() =>
  previewDraft.value ? store.preview(previewDraft.value) : undefined,
);

onMounted(() => {
  nameInput.value?.focus();
  if (smartPlaylistDependencies(buildRawDraft()).usesPlayStats) store.ensurePlayStats();
});

onBeforeUnmount(() => {
  clearTimeout(previewTimer);
});

function applyPreset(preset: SmartPlaylistPreset) {
  const next = preset.createDraft();
  name.value = next.name;
  match.value = next.match;
  rules.value = cloneRules(next.rules);
  sortKey.value = next.sort.key;
  sortDirection.value = next.sort.direction;
  limitText.value = next.limit === null ? "" : String(next.limit);
  showErrors.value = false;
  clearTimeout(previewTimer);
  const checked = validateSmartPlaylistDraft(next);
  if (checked.ok) {
    if (smartPlaylistDependencies(checked.draft).usesPlayStats) store.ensurePlayStats();
    previewDraft.value = checked.draft;
  }
}

function addRule() {
  if (rules.value.length >= MAX_SMART_PLAYLIST_RULES) return;
  rules.value = [...rules.value, defaultRuleForField("artist")];
}

function removeRule(index: number) {
  rules.value = rules.value.filter((_, i) => i !== index);
}

function changeRuleField(index: number, field: SmartPlaylistField) {
  const current = rules.value[index];
  if (!current || current.field === field) return;
  const next = [...rules.value];
  next[index] = defaultRuleForField(field, current.id);
  rules.value = next;
}

function changeTextOperator(index: number, operator: TextOperator) {
  const current = rules.value[index];
  if (
    !current ||
    (current.field !== "title" && current.field !== "artist" && current.field !== "album")
  )
    return;
  const next = [...rules.value];
  next[index] = {
    ...current,
    operator,
    value: operator === "isEmpty" || operator === "isNotEmpty" ? "" : current.value,
  };
  rules.value = next;
}

function changeFolderOperator(index: number, operator: FolderOperator) {
  const current = rules.value[index];
  if (!current || current.field !== "folder") return;
  const next = [...rules.value];
  next[index] = { ...current, operator };
  rules.value = next;
}

function changeNumberOperator(index: number, operator: NumberOperator) {
  const current = rules.value[index];
  if (!current || current.field !== "playCount") return;
  const next = [...rules.value];
  next[index] = { ...current, operator };
  rules.value = next;
}

function changeDateOperator(index: number, operator: RelativeDateOperator) {
  const current = rules.value[index];
  if (!current || current.field !== "lastPlayedAt") return;
  const next = [...rules.value];
  next[index] = { ...current, operator };
  rules.value = next;
}

function changeStringValue(index: number, value: string) {
  const current = rules.value[index];
  if (
    !current ||
    (current.field !== "title" &&
      current.field !== "artist" &&
      current.field !== "album" &&
      current.field !== "folder")
  )
    return;
  const next = [...rules.value];
  next[index] = { ...current, value };
  rules.value = next;
}

function changeBooleanValue(index: number, raw: string) {
  const current = rules.value[index];
  if (!current || (current.field !== "favorite" && current.field !== "unplayed")) return;
  const next = [...rules.value];
  next[index] = { ...current, value: raw === "true" };
  rules.value = next;
}

function changeNumericValue(index: number, raw: string) {
  const current = rules.value[index];
  if (!current || (current.field !== "playCount" && current.field !== "lastPlayedAt")) return;
  const trimmed = raw.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  const next = [...rules.value];
  next[index] = { ...current, value: parsed };
  rules.value = next;
}

function submit() {
  if (props.disabled) return;
  showErrors.value = true;
  if (!validation.value.ok) {
    if (errors.value.name) nameInput.value?.focus();
    return;
  }
  emit("save", validation.value.draft);
}
</script>

<template>
  <form class="space-y-4" @submit.prevent="submit">
    <div v-if="!initial" class="space-y-1.5">
      <p class="text-xs font-medium text-muted">テンプレートから入力</p>
      <div class="flex flex-wrap gap-1.5">
        <UButton
          v-for="preset in SMART_PLAYLIST_PRESETS"
          :key="preset.id"
          type="button"
          color="neutral"
          variant="soft"
          size="sm"
          class="min-h-11"
          :disabled="disabled"
          @click="applyPreset(preset)"
        >
          {{ preset.label }}
        </UButton>
      </div>
    </div>

    <div class="space-y-1">
      <label :for="nameId" class="block text-sm font-medium">プレイリスト名</label>
      <input
        :id="nameId"
        ref="nameInput"
        v-model="name"
        :readonly="disabled"
        :aria-invalid="(showErrors && !!errors.name) || undefined"
        :aria-describedby="showErrors && errors.name ? nameErrorId : undefined"
        :class="inputClass"
      />
      <p v-if="showErrors && errors.name" :id="nameErrorId" class="text-sm text-error" role="alert">
        {{ errors.name }}
      </p>
    </div>

    <div class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <label :for="matchId" class="text-sm font-medium">条件</label>
        <select
          :id="matchId"
          :value="match"
          :disabled="disabled"
          class="min-h-11 rounded-md border border-default bg-default px-3 text-sm text-default focus-visible:outline-2 focus-visible:outline-primary"
          aria-label="条件の組み合わせ"
          @change="match = ($event.target as HTMLSelectElement).value as SmartPlaylistCombinator"
        >
          <option value="all">すべて一致 (AND)</option>
          <option value="any">いずれかに一致 (OR)</option>
        </select>
      </div>

      <p v-if="showErrors && errors.rules" class="text-sm text-error" role="alert">
        {{ errors.rules }}
      </p>

      <p v-if="!rules.length" class="rounded-md bg-elevated px-3 py-2 text-xs text-muted">
        条件なし：現在のフォルダーのすべての曲を対象に並び順・最大件数を適用します。
      </p>

      <div
        v-for="(rule, index) in rules"
        :key="rule.id"
        class="space-y-2 rounded-lg border border-default p-3"
      >
        <div class="flex items-center gap-2">
          <select
            :value="rule.field"
            :disabled="disabled"
            :aria-label="`条件 ${index + 1} の項目`"
            :class="selectClass"
            @change="
              changeRuleField(
                index,
                ($event.target as HTMLSelectElement).value as SmartPlaylistField,
              )
            "
          >
            <option v-for="field in SMART_PLAYLIST_FIELDS" :key="field" :value="field">
              {{ FIELD_LABELS[field] }}
            </option>
          </select>
          <UButton
            type="button"
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            class="size-11 shrink-0 justify-center"
            :aria-label="`条件 ${index + 1} を削除`"
            :disabled="disabled"
            @click="removeRule(index)"
          />
        </div>

        <template
          v-if="rule.field === 'title' || rule.field === 'artist' || rule.field === 'album'"
        >
          <div class="grid gap-2 sm:grid-cols-2">
            <select
              :value="rule.operator"
              :disabled="disabled"
              :aria-label="`条件 ${index + 1} の比較方法`"
              :class="selectClass"
              @change="
                changeTextOperator(
                  index,
                  ($event.target as HTMLSelectElement).value as TextOperator,
                )
              "
            >
              <option v-for="op in TEXT_OPERATORS" :key="op" :value="op">
                {{ TEXT_OPERATOR_LABELS[op] }}
              </option>
            </select>
            <input
              v-if="rule.operator !== 'isEmpty' && rule.operator !== 'isNotEmpty'"
              type="text"
              :value="rule.value"
              :readonly="disabled"
              :aria-label="`条件 ${index + 1} の値`"
              :aria-invalid="(showErrors && !!errors.ruleErrors[rule.id]) || undefined"
              placeholder="キーワード"
              :class="inputClass"
              @input="changeStringValue(index, ($event.target as HTMLInputElement).value)"
            />
          </div>
        </template>

        <template v-else-if="rule.field === 'folder'">
          <div class="grid gap-2 sm:grid-cols-2">
            <select
              :value="rule.operator"
              :disabled="disabled"
              :aria-label="`条件 ${index + 1} の比較方法`"
              :class="selectClass"
              @change="
                changeFolderOperator(
                  index,
                  ($event.target as HTMLSelectElement).value as FolderOperator,
                )
              "
            >
              <option v-for="op in FOLDER_OPERATORS" :key="op" :value="op">
                {{ FOLDER_OPERATOR_LABELS[op] }}
              </option>
            </select>
            <input
              type="text"
              :value="rule.value"
              :list="folderListId"
              :readonly="disabled"
              :aria-label="`条件 ${index + 1} のフォルダー`"
              :aria-invalid="(showErrors && !!errors.ruleErrors[rule.id]) || undefined"
              :placeholder="
                rule.operator === 'under' || rule.operator === 'equals'
                  ? '空欄でルート / 例: Pop'
                  : '例: 2025'
              "
              :class="inputClass"
              @input="changeStringValue(index, ($event.target as HTMLInputElement).value)"
            />
          </div>
        </template>

        <template v-else-if="rule.field === 'favorite'">
          <select
            :value="String(rule.value)"
            :disabled="disabled"
            :aria-label="`条件 ${index + 1} の値`"
            :class="selectClass"
            @change="changeBooleanValue(index, ($event.target as HTMLSelectElement).value)"
          >
            <option value="true">お気に入りである</option>
            <option value="false">お気に入りではない</option>
          </select>
        </template>

        <template v-else-if="rule.field === 'unplayed'">
          <select
            :value="String(rule.value)"
            :disabled="disabled"
            :aria-label="`条件 ${index + 1} の値`"
            :class="selectClass"
            @change="changeBooleanValue(index, ($event.target as HTMLSelectElement).value)"
          >
            <option value="true">未再生（記録なし）</option>
            <option value="false">再生済み</option>
          </select>
        </template>

        <template v-else-if="rule.field === 'playCount'">
          <div class="grid gap-2 sm:grid-cols-2">
            <div class="flex items-center gap-2">
              <input
                type="number"
                min="0"
                :max="MAX_PLAY_COUNT_VALUE"
                step="1"
                :value="Number.isFinite(rule.value) ? rule.value : ''"
                :readonly="disabled"
                :aria-label="`条件 ${index + 1} の再生回数`"
                :aria-invalid="(showErrors && !!errors.ruleErrors[rule.id]) || undefined"
                :class="inputClass"
                @input="changeNumericValue(index, ($event.target as HTMLInputElement).value)"
              />
              <span class="shrink-0 text-sm text-muted">回</span>
            </div>
            <select
              :value="rule.operator"
              :disabled="disabled"
              :aria-label="`条件 ${index + 1} の比較方法`"
              :class="selectClass"
              @change="
                changeNumberOperator(
                  index,
                  ($event.target as HTMLSelectElement).value as NumberOperator,
                )
              "
            >
              <option v-for="op in NUMBER_OPERATORS" :key="op" :value="op">
                {{ NUMBER_OPERATOR_LABELS[op] }}
              </option>
            </select>
          </div>
        </template>

        <template v-else-if="rule.field === 'lastPlayedAt'">
          <div class="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <div class="flex items-center gap-2">
              <input
                type="number"
                min="1"
                :max="MAX_RELATIVE_DAYS"
                step="1"
                :value="Number.isFinite(rule.value) ? rule.value : ''"
                :readonly="disabled"
                :aria-label="`条件 ${index + 1} の日数`"
                :aria-invalid="(showErrors && !!errors.ruleErrors[rule.id]) || undefined"
                :class="inputClass"
                @input="changeNumericValue(index, ($event.target as HTMLInputElement).value)"
              />
              <span class="shrink-0 text-sm text-muted">日</span>
            </div>
            <select
              :value="rule.operator"
              :disabled="disabled"
              :aria-label="`条件 ${index + 1} の期間条件`"
              :class="selectClass"
              @change="
                changeDateOperator(
                  index,
                  ($event.target as HTMLSelectElement).value as RelativeDateOperator,
                )
              "
            >
              <option v-for="op in RELATIVE_DATE_OPERATORS" :key="op" :value="op">
                {{ RELATIVE_DATE_OPERATOR_LABELS[op] }}
              </option>
            </select>
          </div>
        </template>

        <p v-if="showErrors && errors.ruleErrors[rule.id]" class="text-xs text-error" role="alert">
          {{ errors.ruleErrors[rule.id] }}
        </p>
      </div>

      <datalist :id="folderListId">
        <option v-for="folder in store.folders" :key="folder" :value="folder" />
      </datalist>

      <UButton
        type="button"
        color="neutral"
        variant="outline"
        icon="i-lucide-plus"
        class="min-h-11"
        :disabled="disabled || rules.length >= MAX_SMART_PLAYLIST_RULES"
        @click="addRule"
      >
        条件を追加
      </UButton>
    </div>

    <div class="grid gap-3 sm:grid-cols-3">
      <div class="space-y-1">
        <label :for="sortKeyId" class="block text-sm font-medium">並び順</label>
        <select
          :id="sortKeyId"
          :value="sortKey"
          :disabled="disabled"
          :class="selectClass"
          @change="sortKey = ($event.target as HTMLSelectElement).value as SmartPlaylistSortKey"
        >
          <option v-for="key in SMART_PLAYLIST_SORT_KEYS" :key="key" :value="key">
            {{ SORT_KEY_LABELS[key] }}
          </option>
        </select>
      </div>
      <div class="space-y-1">
        <label :for="sortDirId" class="block text-sm font-medium">順序</label>
        <select
          :id="sortDirId"
          :value="sortDirection"
          :disabled="disabled"
          :class="selectClass"
          @change="
            sortDirection = ($event.target as HTMLSelectElement).value as SmartPlaylistSortDirection
          "
        >
          <option value="asc">昇順</option>
          <option value="desc">降順</option>
        </select>
      </div>
      <div class="space-y-1">
        <label :for="limitId" class="block text-sm font-medium">最大件数</label>
        <input
          :id="limitId"
          :value="limitText"
          type="number"
          min="1"
          :max="MAX_SMART_PLAYLIST_LIMIT"
          step="1"
          placeholder="無制限"
          :readonly="disabled"
          :aria-invalid="(showErrors && !!errors.limit) || undefined"
          :aria-describedby="showErrors && errors.limit ? limitErrorId : undefined"
          :class="inputClass"
          @input="limitText = ($event.target as HTMLInputElement).value"
        />
      </div>
    </div>
    <p v-if="showErrors && errors.limit" :id="limitErrorId" class="text-sm text-error" role="alert">
      {{ errors.limit }}
    </p>

    <section aria-label="条件のプレビュー" class="space-y-2 rounded-lg bg-elevated p-3 text-sm">
      <div class="flex items-center justify-between gap-2">
        <span class="font-medium">結果プレビュー</span>
        <span v-if="previewResult?.ready" class="text-xs text-muted">
          {{
            previewResult.evaluation.truncated
              ? `${previewResult.evaluation.tracks.length} 曲を表示（全 ${previewResult.evaluation.totalMatched} 曲）`
              : `${previewResult.evaluation.tracks.length} 曲`
          }}
        </span>
      </div>
      <p v-if="!previewValidation.ok" class="text-xs text-muted">
        条件や最大件数の入力内容を確認してください。
      </p>
      <div v-else-if="previewResult?.error" class="flex flex-wrap items-center gap-2 text-xs">
        <span class="text-error">お気に入りまたは再生履歴を読み込めませんでした。</span>
        <UButton type="button" color="neutral" variant="outline" size="xs" @click="store.retryData">
          再試行
        </UButton>
      </div>
      <p v-else-if="!previewResult || !previewResult.ready" class="text-xs text-muted">
        プレビューを計算しています…
      </p>
      <p v-else-if="!previewResult.evaluation.tracks.length" class="text-xs text-muted">
        条件に一致する曲がありません。
      </p>
      <ul v-else class="space-y-1 text-xs text-toned">
        <li
          v-for="track in previewResult.evaluation.tracks.slice(0, 5)"
          :key="track.path"
          class="truncate"
        >
          {{ trackTitle(track) }} · {{ trackArtist(track) }}
        </li>
        <li v-if="previewResult.evaluation.tracks.length > 5" class="text-muted">
          ほか {{ previewResult.evaluation.tracks.length - 5 }} 曲
        </li>
      </ul>
    </section>

    <p v-if="errorMessage" role="alert" class="text-sm text-error">{{ errorMessage }}</p>

    <div class="flex flex-wrap gap-2">
      <UButton type="submit" class="min-h-11" :disabled="disabled">
        {{ initial ? "保存" : "作成" }}
      </UButton>
      <UButton
        type="button"
        color="neutral"
        variant="ghost"
        class="min-h-11"
        @click="emit('cancel')"
      >
        キャンセル
      </UButton>
    </div>
  </form>
</template>
