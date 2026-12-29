import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  clearArtworkPaletteCache,
  contrastRatio,
  extractArtworkPalette,
  extractPaletteFromPixels,
  relativeLuminance,
  resolveAmbientSurface,
  SCHEME_TEXT_COLORS,
  type ArtworkPalette,
  type ColorScheme,
  type RgbColor,
} from "../lib/artwork-colors";

function solidPixels(width: number, height: number, color: RgbColor, alpha = 255) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) {
    const offset = index * 4;
    data[offset] = color.r;
    data[offset + 1] = color.g;
    data[offset + 2] = color.b;
    data[offset + 3] = alpha;
  }
  return data;
}

function splitPixels(
  width: number,
  height: number,
  first: RgbColor,
  second: RgbColor,
  ratio = 0.7,
) {
  const total = width * height;
  const split = Math.floor(total * ratio);
  const data = new Uint8ClampedArray(total * 4);
  for (let index = 0; index < total; index++) {
    const color = index < split ? first : second;
    const offset = index * 4;
    data[offset] = color.r;
    data[offset + 1] = color.g;
    data[offset + 2] = color.b;
    data[offset + 3] = 255;
  }
  return data;
}

afterEach(() => {
  clearArtworkPaletteCache();
  vi.restoreAllMocks();
});

describe("artwork color extraction and ambient surfaces", () => {
  it("computes WCAG relative luminance and contrast ratios accurately", () => {
    const black: RgbColor = { r: 0, g: 0, b: 0 };
    const white: RgbColor = { r: 255, g: 255, b: 255 };
    expect(relativeLuminance(black)).toBeCloseTo(0, 5);
    expect(relativeLuminance(white)).toBeCloseTo(1, 5);
    expect(contrastRatio(white, black)).toBeCloseTo(21, 3);
    expect(contrastRatio(white, white)).toBeCloseTo(1, 5);
  });

  it("returns undefined for empty, invalid, or fully transparent pixel buffers", () => {
    expect(extractPaletteFromPixels(new Uint8ClampedArray(), 0, 0)).toBeUndefined();
    expect(extractPaletteFromPixels(new Uint8ClampedArray(8), 4, 4)).toBeUndefined();
    expect(
      extractPaletteFromPixels(solidPixels(8, 8, { r: 220, g: 40, b: 60 }, 0), 8, 8),
    ).toBeUndefined();
  });

  it("extracts dominant and distinct secondary colors from multicolored artwork", () => {
    const pixels = splitPixels(16, 16, { r: 215, g: 45, b: 65 }, { r: 30, g: 130, b: 230 }, 0.7);
    const palette = extractPaletteFromPixels(pixels, 16, 16);
    expect(palette).toBeDefined();
    expect(palette!.isNeutral).toBe(false);
    expect(palette!.primary.r).toBeGreaterThan(palette!.primary.b);
    expect(palette!.secondary.b).toBeGreaterThan(palette!.secondary.r);
  });

  it("classifies monochrome artwork as neutral", () => {
    const palette = extractPaletteFromPixels(
      solidPixels(12, 12, { r: 128, g: 128, b: 128 }),
      12,
      12,
    );
    expect(palette).toBeDefined();
    expect(palette!.isNeutral).toBe(true);
  });

  it.each<[string, ArtworkPalette | undefined]>([
    ["missing artwork fallback", undefined],
    ["bright yellow", extractPaletteFromPixels(solidPixels(8, 8, { r: 255, g: 245, b: 20 }), 8, 8)],
    ["bright cyan", extractPaletteFromPixels(solidPixels(8, 8, { r: 20, g: 250, b: 250 }), 8, 8)],
    ["deep crimson", extractPaletteFromPixels(solidPixels(8, 8, { r: 160, g: 15, b: 30 }), 8, 8)],
    ["near white", extractPaletteFromPixels(solidPixels(8, 8, { r: 250, g: 250, b: 250 }), 8, 8)],
    ["near black", extractPaletteFromPixels(solidPixels(8, 8, { r: 10, g: 10, b: 10 }), 8, 8)],
  ])("guarantees WCAG contrast in light and dark schemes for %s", (_label, palette) => {
    for (const scheme of ["light", "dark"] as ColorScheme[]) {
      const surface = resolveAmbientSurface(palette, scheme);
      const inks = SCHEME_TEXT_COLORS[scheme];
      for (const bg of [surface.backgroundRgb, surface.orbPrimaryRgb, surface.orbSecondaryRgb]) {
        expect(contrastRatio(inks.primary, bg)).toBeGreaterThanOrEqual(7.0);
        expect(contrastRatio(inks.muted, bg)).toBeGreaterThanOrEqual(4.5);
      }
      expect(surface.background).toMatch(/^#[0-9a-f]{6}$/);
      expect(surface.orbPrimary).toMatch(/^#[0-9a-f]{6}$/);
      expect(surface.orbSecondary).toMatch(/^#[0-9a-f]{6}$/);
      expect(surface.accent).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("returns undefined cleanly when aborted or when image loading fails", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await extractArtworkPalette("blob:aborted", controller.signal)).toBeUndefined();

    const originalImage = globalThis.Image;
    class FailingImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decoding = "async";
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal("Image", FailingImage);
    expect(await extractArtworkPalette("blob:broken")).toBeUndefined();
    vi.stubGlobal("Image", originalImage);
  });
});
