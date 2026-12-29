export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface ArtworkPalette {
  readonly primary: RgbColor;
  readonly secondary: RgbColor;
  readonly accent: RgbColor;
  readonly isNeutral: boolean;
}

export interface AmbientSurfaceTokens {
  readonly background: string;
  readonly orbPrimary: string;
  readonly orbSecondary: string;
  readonly accent: string;
  readonly scrim: string;
  readonly backgroundRgb: RgbColor;
  readonly orbPrimaryRgb: RgbColor;
  readonly orbSecondaryRgb: RgbColor;
}

export type ColorScheme = "light" | "dark";

const SAMPLE_EDGE = 24;
const HUE_BINS = 18;
const MAX_PALETTE_CACHE = 16;

// Representative foreground inks matching Nuxt UI light/dark text tokens.
export const SCHEME_TEXT_COLORS: Record<ColorScheme, { primary: RgbColor; muted: RgbColor }> = {
  dark: {
    primary: { r: 248, g: 250, b: 252 }, // slate-50
    muted: { r: 203, g: 213, b: 225 }, // slate-300
  },
  light: {
    primary: { r: 15, g: 23, b: 42 }, // slate-900
    muted: { r: 51, g: 65, b: 85 }, // slate-700
  },
};

const FALLBACK_PALETTE: ArtworkPalette = {
  primary: { r: 59, g: 130, b: 246 },
  secondary: { r: 99, g: 102, b: 241 },
  accent: { r: 56, g: 189, b: 248 },
  isNeutral: false,
};

const paletteCache = new Map<string, ArtworkPalette | undefined>();

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function channelLuminance(channel: number): number {
  const srgb = clamp(channel, 0, 255) / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.1 relative luminance in [0, 1]. */
export function relativeLuminance(color: RgbColor): number {
  return (
    0.2126 * channelLuminance(color.r) +
    0.7152 * channelLuminance(color.g) +
    0.0722 * channelLuminance(color.b)
  );
}

/** WCAG 2.1 contrast ratio in [1, 21]. */
export function contrastRatio(foreground: RgbColor, background: RgbColor): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function rgbToHex(color: RgbColor): string {
  const hex = (value: number) =>
    Math.round(clamp(value, 0, 255))
      .toString(16)
      .padStart(2, "0");
  return `#${hex(color.r)}${hex(color.g)}${hex(color.b)}`;
}

interface HslColor {
  h: number; // [0, 360)
  s: number; // [0, 1]
  l: number; // [0, 1]
}

function rgbToHsl({ r, g, b }: RgbColor): HslColor {
  const rn = clamp(r, 0, 255) / 255;
  const gn = clamp(g, 0, 255) / 255;
  const bn = clamp(b, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;
  if (delta === 0) return { h: 0, s: 0, l };
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / delta + 2) * 60;
  else h = ((rn - gn) / delta + 4) * 60;
  return { h: (h + 360) % 360, s, l };
}

function hslToRgb({ h, s, l }: HslColor): RgbColor {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const light = clamp(l, 0, 1);
  if (sat === 0) {
    const gray = Math.round(light * 255);
    return { r: gray, g: gray, b: gray };
  }
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hue < 60) [rn, gn, bn] = [c, x, 0];
  else if (hue < 120) [rn, gn, bn] = [x, c, 0];
  else if (hue < 180) [rn, gn, bn] = [0, c, x];
  else if (hue < 240) [rn, gn, bn] = [0, x, c];
  else if (hue < 300) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  return {
    r: Math.round((rn + m) * 255),
    g: Math.round((gn + m) * 255),
    b: Math.round((bn + m) * 255),
  };
}

function hueDistance(a: number, b: number): number {
  const diff = Math.abs((((a % 360) + 360) % 360) - (((b % 360) + 360) % 360));
  return Math.min(diff, 360 - diff);
}

interface HueBin {
  weight: number;
  r: number;
  g: number;
  b: number;
  satWeight: number;
}

/**
 * Pure pixel-based palette extractor suitable for unit tests and reusable
 * across ambient backgrounds (#62), dynamic accents (#14), and share cards (#25).
 */
export function extractPaletteFromPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): ArtworkPalette | undefined {
  if (width <= 0 || height <= 0 || pixels.length < width * height * 4) return;
  const bins: HueBin[] = Array.from({ length: HUE_BINS }, () => ({
    weight: 0,
    r: 0,
    g: 0,
    b: 0,
    satWeight: 0,
  }));
  let opaqueCount = 0;
  let chromaticCount = 0;
  let grayR = 0;
  let grayG = 0;
  let grayB = 0;

  const totalPixels = width * height;
  for (let index = 0; index < totalPixels; index++) {
    const offset = index * 4;
    const a = pixels[offset + 3]!;
    if (a < 128) continue;
    const r = pixels[offset]!;
    const g = pixels[offset + 1]!;
    const b = pixels[offset + 2]!;
    opaqueCount++;
    grayR += r;
    grayG += g;
    grayB += b;

    const hsl = rgbToHsl({ r, g, b });
    if (hsl.s < 0.12 || hsl.l < 0.06 || hsl.l > 0.94) continue;
    chromaticCount++;
    const lightnessWeight = clamp(1 - Math.abs(hsl.l - 0.5) * 1.4, 0.2, 1);
    const weight = lightnessWeight * (0.35 + hsl.s * 0.65);
    const binIndex = Math.floor((hsl.h / 360) * HUE_BINS) % HUE_BINS;
    const bin = bins[binIndex]!;
    bin.weight += weight;
    bin.r += r * weight;
    bin.g += g * weight;
    bin.b += b * weight;
    bin.satWeight += hsl.s * weight;
  }

  if (opaqueCount === 0) return;

  if (chromaticCount / opaqueCount < 0.04) {
    const mean: RgbColor = {
      r: Math.round(grayR / opaqueCount),
      g: Math.round(grayG / opaqueCount),
      b: Math.round(grayB / opaqueCount),
    };
    const meanHsl = rgbToHsl(mean);
    const primary = hslToRgb({ h: 220, s: 0.1, l: clamp(meanHsl.l, 0.25, 0.65) });
    const secondary = hslToRgb({ h: 210, s: 0.08, l: clamp(meanHsl.l * 0.8 + 0.12, 0.2, 0.72) });
    const accent = hslToRgb({ h: 215, s: 0.16, l: 0.52 });
    return { primary, secondary, accent, isNeutral: true };
  }

  const ranked = bins
    .map((bin, index) => ({
      index,
      weight: bin.weight,
      satScore: bin.satWeight,
      color:
        bin.weight > 0
          ? {
              r: Math.round(bin.r / bin.weight),
              g: Math.round(bin.g / bin.weight),
              b: Math.round(bin.b / bin.weight),
            }
          : undefined,
    }))
    .filter(
      (entry): entry is { index: number; weight: number; satScore: number; color: RgbColor } =>
        Boolean(entry.color && entry.weight > 0),
    )
    .sort((a, b) => b.weight - a.weight);

  const primaryEntry = ranked[0];
  if (!primaryEntry) return;
  const primary = primaryEntry.color;
  const primaryHsl = rgbToHsl(primary);

  const distinctSecondary = ranked.find(
    (entry) =>
      entry !== primaryEntry &&
      hueDistance(rgbToHsl(entry.color).h, primaryHsl.h) >= 35 &&
      entry.weight >= primaryEntry.weight * 0.12,
  );
  const secondary =
    distinctSecondary?.color ??
    hslToRgb({
      h: (primaryHsl.h + 28) % 360,
      s: clamp(primaryHsl.s * 0.88, 0.2, 0.75),
      l: clamp(primaryHsl.l, 0.3, 0.65),
    });

  const vibrant = [...ranked].sort((a, b) => b.satScore - a.satScore)[0] ?? primaryEntry;
  const vibrantHsl = rgbToHsl(vibrant.color);
  const accent = hslToRgb({
    h: vibrantHsl.h,
    s: clamp(Math.max(vibrantHsl.s, 0.48), 0.35, 0.85),
    l: clamp(vibrantHsl.l, 0.42, 0.62),
  });

  return { primary, secondary, accent, isNeutral: false };
}

function tuneSurfaceColor(
  hue: number,
  saturation: number,
  initialLightness: number,
  scheme: ColorScheme,
  minPrimaryContrast: number,
  minMutedContrast: number,
): RgbColor {
  const inks = SCHEME_TEXT_COLORS[scheme];
  let lightness = clamp(initialLightness, 0.04, 0.98);
  const step = scheme === "dark" ? -0.015 : 0.015;
  for (let attempt = 0; attempt < 64; attempt++) {
    const candidate = hslToRgb({ h: hue, s: saturation, l: lightness });
    if (
      contrastRatio(inks.primary, candidate) >= minPrimaryContrast &&
      contrastRatio(inks.muted, candidate) >= minMutedContrast
    ) {
      return candidate;
    }
    const next = clamp(lightness + step, 0.04, 0.98);
    if (next === lightness) return candidate;
    lightness = next;
  }
  return hslToRgb({ h: hue, s: saturation, l: lightness });
}

/**
 * Resolve theme-aware ambient tokens from an extracted palette (or fallback
 * when artwork is absent), structurally guaranteeing WCAG AA text contrast.
 */
export function resolveAmbientSurface(
  palette: ArtworkPalette | undefined,
  scheme: ColorScheme,
): AmbientSurfaceTokens {
  const source = palette ?? FALLBACK_PALETTE;
  const primaryHsl = rgbToHsl(source.primary);
  const secondaryHsl = rgbToHsl(source.secondary);
  const accentHsl = rgbToHsl(source.accent);
  const neutral = source.isNeutral;

  const baseSat = neutral
    ? 0.08
    : scheme === "dark"
      ? clamp(primaryHsl.s * 0.55, 0.18, 0.48)
      : clamp(primaryHsl.s * 0.42, 0.14, 0.42);
  const orb1Sat = neutral
    ? 0.1
    : scheme === "dark"
      ? clamp(primaryHsl.s * 0.72, 0.26, 0.68)
      : clamp(primaryHsl.s * 0.52, 0.2, 0.58);
  const orb2Sat = neutral
    ? 0.09
    : scheme === "dark"
      ? clamp(secondaryHsl.s * 0.68, 0.24, 0.64)
      : clamp(secondaryHsl.s * 0.48, 0.18, 0.54);

  // Guarantee >= 7:1 for primary text and >= 4.5:1 for muted text across base and orbs.
  const backgroundRgb = tuneSurfaceColor(
    primaryHsl.h,
    baseSat,
    scheme === "dark" ? 0.11 : 0.94,
    scheme,
    7.0,
    4.5,
  );
  const orbPrimaryRgb = tuneSurfaceColor(
    primaryHsl.h,
    orb1Sat,
    scheme === "dark" ? 0.22 : 0.87,
    scheme,
    7.0,
    4.5,
  );
  const orbSecondaryRgb = tuneSurfaceColor(
    secondaryHsl.h,
    orb2Sat,
    scheme === "dark" ? 0.2 : 0.88,
    scheme,
    7.0,
    4.5,
  );

  // Accent is used for subtle highlights/controls against the background.
  const accentRgb = hslToRgb({
    h: accentHsl.h,
    s: neutral ? 0.16 : clamp(accentHsl.s, 0.42, 0.78),
    l: scheme === "dark" ? 0.66 : 0.4,
  });

  const scrimAlpha = scheme === "dark" ? 0.66 : 0.72;
  const scrim = `rgb(${backgroundRgb.r} ${backgroundRgb.g} ${backgroundRgb.b} / ${scrimAlpha})`;

  return {
    background: rgbToHex(backgroundRgb),
    orbPrimary: rgbToHex(orbPrimaryRgb),
    orbSecondary: rgbToHex(orbSecondaryRgb),
    accent: rgbToHex(accentRgb),
    scrim,
    backgroundRgb,
    orbPrimaryRgb,
    orbSecondaryRgb,
  };
}

function readCanvasPixels(
  image: CanvasImageSource,
): { data: Uint8ClampedArray; width: number; height: number } | undefined {
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(SAMPLE_EDGE, SAMPLE_EDGE);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (context) {
        context.drawImage(image, 0, 0, SAMPLE_EDGE, SAMPLE_EDGE);
        const frame = context.getImageData(0, 0, SAMPLE_EDGE, SAMPLE_EDGE);
        return { data: frame.data, width: frame.width, height: frame.height };
      }
    }
    if (typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = SAMPLE_EDGE;
      canvas.height = SAMPLE_EDGE;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (context) {
        context.drawImage(image, 0, 0, SAMPLE_EDGE, SAMPLE_EDGE);
        const frame = context.getImageData(0, 0, SAMPLE_EDGE, SAMPLE_EDGE);
        canvas.width = 0;
        canvas.height = 0;
        return { data: frame.data, width: frame.width, height: frame.height };
      }
    }
  } catch {
    return;
  }
}

function loadImageElement(
  url: string,
  signal?: AbortSignal,
): Promise<HTMLImageElement | undefined> {
  if (typeof Image === "undefined") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(undefined);
      return;
    }
    const image = new Image();
    let settled = false;
    const finish = (result: HTMLImageElement | undefined) => {
      if (settled) return;
      settled = true;
      image.onload = null;
      image.onerror = null;
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => {
      image.src = "";
      finish(undefined);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    image.decoding = "async";
    image.onload = () => finish(image);
    image.onerror = () => finish(undefined);
    image.src = url;
  });
}

function cachePalette(key: string, value: ArtworkPalette | undefined): void {
  paletteCache.delete(key);
  paletteCache.set(key, value);
  while (paletteCache.size > MAX_PALETTE_CACHE) {
    const oldest = paletteCache.keys().next().value;
    if (oldest === undefined) break;
    paletteCache.delete(oldest);
  }
}

export function clearArtworkPaletteCache(): void {
  paletteCache.clear();
}

/**
 * Extract an ArtworkPalette from a local artwork object URL or Blob without
 * uploading data or retaining image bytes in memory.
 */
export async function extractArtworkPalette(
  source: string | Blob,
  signal?: AbortSignal,
): Promise<ArtworkPalette | undefined> {
  if (signal?.aborted) return;
  if (typeof source === "string") {
    if (paletteCache.has(source)) {
      const cached = paletteCache.get(source);
      cachePalette(source, cached);
      return cached;
    }
  }

  let bitmap: ImageBitmap | undefined;
  let temporaryUrl: string | undefined;
  try {
    let drawable: CanvasImageSource | undefined;
    if (source instanceof Blob) {
      if (typeof createImageBitmap === "function") {
        bitmap = await createImageBitmap(source);
        if (signal?.aborted) return;
        drawable = bitmap;
      } else if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
        temporaryUrl = URL.createObjectURL(source);
        drawable = await loadImageElement(temporaryUrl, signal);
      }
    } else {
      drawable = await loadImageElement(source, signal);
    }
    if (!drawable || signal?.aborted) return;
    const pixels = readCanvasPixels(drawable);
    const palette = pixels
      ? extractPaletteFromPixels(pixels.data, pixels.width, pixels.height)
      : undefined;
    if (typeof source === "string" && !signal?.aborted) cachePalette(source, palette);
    return palette;
  } catch {
    return;
  } finally {
    bitmap?.close();
    if (temporaryUrl) URL.revokeObjectURL(temporaryUrl);
  }
}
