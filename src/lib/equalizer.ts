export const EQ_FREQUENCIES = [31.25, 62.5, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_GAIN_LIMIT = 12;

export const EQ_PRESETS = [
  { id: "flat", label: "フラット", bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: "bass", label: "低音強調", bands: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  { id: "vocal", label: "ボーカル", bands: [-4, -3, -2, 0, 2, 4, 4, 2, 0, -1] },
  { id: "treble", label: "高音強調", bands: [0, 0, 0, 0, 0, 0, 1, 3, 5, 6] },
] as const;

export type EqualizerPreset = (typeof EQ_PRESETS)[number]["id"];

export interface EqualizerSettings {
  readonly enabled: boolean;
  readonly preset: EqualizerPreset | "custom";
  readonly customBands: readonly number[];
  readonly preamp: number;
}

export const DEFAULT_EQUALIZER: EqualizerSettings = {
  enabled: false,
  preset: "flat",
  customBands: EQ_PRESETS[0].bands,
  preamp: 0,
};
const STORAGE_KEY = "offtone-equalizer";

export function getPreset(id: unknown) {
  return EQ_PRESETS.find((preset) => preset.id === id);
}

export function equalizerBands(settings: EqualizerSettings): readonly number[] {
  return getPreset(settings.preset)?.bands ?? settings.customBands;
}

export function normalizeGain(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(EQ_GAIN_LIMIT, Math.max(-EQ_GAIN_LIMIT, Math.round(value)))
    : 0;
}

export function parseEqualizer(value: unknown): EqualizerSettings {
  if (!value || typeof value !== "object") return DEFAULT_EQUALIZER;
  const { enabled, preset, customBands, preamp } = value as Record<string, unknown>;
  const bands: unknown[] = Array.isArray(customBands) ? customBands : [];
  return {
    enabled: enabled === true,
    preset: preset === "custom" ? preset : (getPreset(preset)?.id ?? "flat"),
    customBands: EQ_FREQUENCIES.map((_, index) => normalizeGain(bands[index])),
    preamp: normalizeGain(preamp),
  };
}

export function loadEqualizer(): EqualizerSettings {
  try {
    return parseEqualizer(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"));
  } catch {
    return DEFAULT_EQUALIZER;
  }
}

export function saveEqualizer(settings: EqualizerSettings): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
