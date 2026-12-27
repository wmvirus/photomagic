import type { EditRecipe } from '../types/photo';
import { clamp } from './geometry';

export type FilterGroup = 'original' | 'bright' | 'warm' | 'city' | 'bw';

export interface FilterDefinition {
  id: string;
  version: number;
  name: string;
  group: FilterGroup;
  defaultIntensity: number;
  isMonochrome?: boolean;
}

export const M2_FILTERS: readonly FilterDefinition[] = [
  {
    id: 'original',
    version: 1,
    name: '原色',
    group: 'original',
    defaultIntensity: 0,
  },
  {
    id: 'clear',
    version: 1,
    name: '晴窗',
    group: 'bright',
    defaultIntensity: 75,
  },
  {
    id: 'apricot',
    version: 1,
    name: '暖杏',
    group: 'warm',
    defaultIntensity: 75,
  },
  {
    id: 'silver',
    version: 1,
    name: '银盐',
    group: 'bw',
    defaultIntensity: 100,
    isMonochrome: true,
  },
] as const;

export function getFilterDefinition(filterId: string): FilterDefinition {
  return M2_FILTERS.find((f) => f.id === filterId) ?? M2_FILTERS[0];
}

export function isColorStageIdentity(recipe: EditRecipe): boolean {
  const { brightness, temperature, vibrance } = recipe.adjustments;
  const hasFilter =
    recipe.filterId !== 'original' && recipe.filterIntensity > 0;
  return (
    Math.abs(recipe.autoExposureEv) < 1e-4 &&
    brightness === 0 &&
    temperature === 0 &&
    vibrance === 0 &&
    !hasFilter
  );
}

// Cache combined Stage ④ (autoExposureEv -> manual brightness) LUTs
const toneLutCache = new Map<string, Float32Array>();

function getToneLut(autoExposureEv: number, brightness: number): Float32Array {
  const evKey = Math.round(clamp(autoExposureEv, -0.5, 0.5) * 100);
  const brightKey = Math.round(clamp(brightness, -50, 50));
  const cacheKey = `${evKey}:${brightKey}`;
  const cached = toneLutCache.get(cacheKey);
  if (cached) return cached;

  const lut = new Float32Array(256);
  const ev = evKey / 100;
  const b = brightKey / 50;

  if (ev === 0 && b === 0) {
    for (let i = 0; i < 256; i++) lut[i] = i / 255;
  } else {
    // Stage ④a: Conservative Auto Exposure EV (applied first, highlight-protected smooth curve)
    const evGamma = ev !== 0 ? Math.pow(2, -ev * 0.78) : 1;
    // Stage ④b: Manual Brightness
    const bGamma = b !== 0 ? Math.pow(2, -b * 0.72) : 1;

    for (let i = 0; i < 256; i++) {
      let v = i / 255;
      if (ev !== 0) {
        v = Math.pow(v, evGamma);
        if (ev > 0) {
          // Highlight roll-off protection so bright skies/clouds never clip
          v = v + ev * 0.04 * (1 - v) * (1 - v);
        }
        v = v < 0 ? 0 : v > 1 ? 1 : v;
      }
      if (b !== 0) {
        const x = v;
        v = Math.pow(v, bGamma);
        if (b > 0) {
          v = v + b * 0.03 * (1 - v) * (1 - v);
        } else {
          v = v * (1 + b * 0.06 * (1 - x * 0.5));
        }
        v = v < 0 ? 0 : v > 1 ? 1 : v;
      }
      lut[i] = v;
    }
  }

  if (toneLutCache.size > 128) {
    toneLutCache.clear();
  }
  toneLutCache.set(cacheKey, lut);
  return lut;
}

const IDENTITY_NORM_LUT = getToneLut(0, 0);

function buildClearCurveLut(): Float32Array {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    const lift = 0.14 * x * (1 - x) * (1.28 - 0.56 * x);
    const sContrast = 0.022 * Math.sin(Math.PI * (2 * x - 1));
    const v = x + lift + sContrast;
    lut[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return lut;
}

function buildApricotToneLut(): Float32Array {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    const soft = 0.022 + 0.953 * x + 0.055 * x * (1 - x) * (1 - x);
    lut[i] = soft < 0 ? 0 : soft > 1 ? 1 : soft;
  }
  return lut;
}

function buildSilverCurveLut(): Float32Array {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    const smooth = x * x * (3 - 2 * x);
    const out = 0.58 * x + 0.42 * smooth;
    lut[i] = out < 0 ? 0 : out > 1 ? 1 : out;
  }
  return lut;
}

const CLEAR_LUT = buildClearCurveLut();
const APRICOT_LUT = buildApricotToneLut();
const SILVER_LUT = buildSilverCurveLut();

/**
 * Shared pixel color grading stage following docs/ENGINEERING.md §3:
 * Stage ④ Base tone (brightness -> temperature)
 * Stage ⑤ Style (filter blended by intensity -> vibrance)
 *
 * Guarantees:
 * - Neutral parameters leave pixels untouched.
 * - Filter intensity 0% equals original; 50% is linear midpoint; 100% is full look.
 * - Silver at 100% is strictly neutral monochrome (R === G === B for every pixel).
 * - Alpha channel (data[i + 3]) is strictly preserved for transparent & semi-transparent pixels.
 */
export function applyColorGradingToBuffer(
  data: Uint8ClampedArray,
  recipe: EditRecipe,
): void {
  if (isColorStageIdentity(recipe)) return;

  const { brightness, temperature, vibrance } = recipe.adjustments;
  const autoEv = recipe.autoExposureEv;
  const brightLut =
    brightness !== 0 || Math.abs(autoEv) >= 1e-4
      ? getToneLut(autoEv, brightness)
      : IDENTITY_NORM_LUT;

  const tempNorm = clamp(temperature, -50, 50) / 50;
  const hasTemp = tempNorm !== 0;

  const filterId = recipe.filterId;
  const filterAlpha =
    filterId !== 'original' ? clamp(recipe.filterIntensity, 0, 100) / 100 : 0;
  const filterCode =
    filterAlpha <= 0
      ? 0
      : filterId === 'clear'
        ? 1
        : filterId === 'apricot'
          ? 2
          : filterId === 'silver'
            ? 3
            : 0;
  const fullAlpha = filterAlpha >= 1;

  const vibNorm = clamp(vibrance, -50, 50) / 50;
  const hasVib = vibNorm !== 0;
  const isPureSilver = filterCode === 3 && fullAlpha;

  const len = data.length;
  for (let i = 0; i < len; i += 4) {
    if (data[i + 3] === 0) continue;

    // 1. Base Tone: Brightness (via cached 256-entry LUT)
    let r = brightLut[data[i]];
    let g = brightLut[data[i + 1]];
    let b = brightLut[data[i + 2]];

    // 2. Base Tone: Temperature
    if (hasTemp) {
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const shift = tempNorm * (1 - 0.32 * luma * luma);
      if (shift > 0) {
        r += shift * (0.14 * (1 - r * 0.35));
        g += shift * (0.025 * (1 - g * 0.4));
        b -= shift * (0.16 * (0.3 + 0.7 * b));
      } else {
        const cool = -shift;
        r -= cool * (0.15 * (0.3 + 0.7 * r));
        g += cool * (0.012 * (1 - g * 0.4));
        b += cool * (0.16 * (1 - b * 0.35));
      }
      r = r < 0 ? 0 : r > 1 ? 1 : r;
      g = g < 0 ? 0 : g > 1 ? 1 : g;
      b = b < 0 ? 0 : b > 1 ? 1 : b;
    }

    // 3. Style: Filter
    if (filterCode !== 0) {
      let fr = r;
      let fg = g;
      let fb = b;

      if (filterCode === 1) {
        // clear (晴窗)
        const ri = r * 255;
        const r0 = ri | 0;
        fr = r0 < 255 ? CLEAR_LUT[r0] + (CLEAR_LUT[r0 + 1] - CLEAR_LUT[r0]) * (ri - r0) : CLEAR_LUT[255];

        const gi = g * 255;
        const g0 = gi | 0;
        fg = g0 < 255 ? CLEAR_LUT[g0] + (CLEAR_LUT[g0 + 1] - CLEAR_LUT[g0]) * (gi - g0) : CLEAR_LUT[255];

        const bi = b * 255;
        const b0 = bi | 0;
        fb = b0 < 255 ? CLEAR_LUT[b0] + (CLEAR_LUT[b0 + 1] - CLEAR_LUT[b0]) * (bi - b0) : CLEAR_LUT[255];

        const maxC = fr > fg ? (fr > fb ? fr : fb) : fg > fb ? fg : fb;
        const minC = fr < fg ? (fr < fb ? fr : fb) : fg < fb ? fg : fb;
        const sat = maxC > 1e-5 ? (maxC - minC) / maxC : 0;
        if (sat > 0.02) {
          const flum = 0.2126 * fr + 0.7152 * fg + 0.0722 * fb;
          const coolOrGreenBias = fb >= fr || fg >= fr ? 1.15 : 0.7;
          const boost = 1 + 0.16 * (1 - sat * 0.75) * coolOrGreenBias;
          fr = flum + (fr - flum) * boost;
          fg = flum + (fg - flum) * boost;
          fb = flum + (fb - flum) * boost;
          fr = fr < 0 ? 0 : fr > 1 ? 1 : fr;
          fg = fg < 0 ? 0 : fg > 1 ? 1 : fg;
          fb = fb < 0 ? 0 : fb > 1 ? 1 : fb;
        }
      } else if (filterCode === 2) {
        // apricot (暖杏)
        const ri = r * 255;
        const r0 = ri | 0;
        const tr = r0 < 255 ? APRICOT_LUT[r0] + (APRICOT_LUT[r0 + 1] - APRICOT_LUT[r0]) * (ri - r0) : APRICOT_LUT[255];

        const gi = g * 255;
        const g0 = gi | 0;
        const tg = g0 < 255 ? APRICOT_LUT[g0] + (APRICOT_LUT[g0 + 1] - APRICOT_LUT[g0]) * (gi - g0) : APRICOT_LUT[255];

        const bi = b * 255;
        const b0 = bi | 0;
        const tb = b0 < 255 ? APRICOT_LUT[b0] + (APRICOT_LUT[b0 + 1] - APRICOT_LUT[b0]) * (bi - b0) : APRICOT_LUT[255];

        const flum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
        const midBell = 4 * flum * (1 - flum);
        const warmRedExcess = tr > tg ? tr - tg : 0;
        const rg = warmRedExcess * 1.1;
        const redGuard = 1 - (rg > 0.55 ? 0.55 : rg);

        fr = tr + 0.075 * midBell * redGuard;
        fg = tg + 0.032 * midBell;
        fb = tb - 0.058 * midBell;
        fr = fr < 0 ? 0 : fr > 1 ? 1 : fr;
        fg = fg < 0 ? 0 : fg > 1 ? 1 : fg;
        fb = fb < 0 ? 0 : fb > 1 ? 1 : fb;

        const maxC = fr > fg ? (fr > fb ? fr : fb) : fg > fb ? fg : fb;
        const minC = fr < fg ? (fr < fb ? fr : fb) : fg < fb ? fg : fb;
        const sat = maxC > 1e-5 ? (maxC - minC) / maxC : 0;
        if (sat > 0.45) {
          const lum2 = 0.2126 * fr + 0.7152 * fg + 0.0722 * fb;
          const soften = 1 - (sat - 0.45) * 0.14;
          fr = lum2 + (fr - lum2) * soften;
          fg = lum2 + (fg - lum2) * soften;
          fb = lum2 + (fb - lum2) * soften;
          fr = fr < 0 ? 0 : fr > 1 ? 1 : fr;
          fg = fg < 0 ? 0 : fg > 1 ? 1 : fg;
          fb = fb < 0 ? 0 : fb > 1 ? 1 : fb;
        }
      } else {
        // silver (银盐)
        let mono = 0.26 * r + 0.62 * g + 0.12 * b;
        mono = mono < 0 ? 0 : mono > 1 ? 1 : mono;
        const mi = mono * 255;
        const m0 = mi | 0;
        const curved =
          m0 < 255
            ? SILVER_LUT[m0] + (SILVER_LUT[m0 + 1] - SILVER_LUT[m0]) * (mi - m0)
            : SILVER_LUT[255];
        fr = curved;
        fg = curved;
        fb = curved;
      }

      if (fullAlpha) {
        r = fr;
        g = fg;
        b = fb;
      } else {
        r += (fr - r) * filterAlpha;
        g += (fg - g) * filterAlpha;
        b += (fb - b) * filterAlpha;
      }
    }

    // 4. Style: Vibrance
    if (hasVib && !isPureSilver) {
      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (maxC - minC > 1e-6) {
        const sat = maxC > 1e-5 ? (maxC - minC) / maxC : 0;
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const satScale =
          vibNorm > 0
            ? 1 + vibNorm * 0.85 * (1 - sat * 0.82)
            : 1 + vibNorm * 0.92;
        r = lum + (r - lum) * satScale;
        g = lum + (g - lum) * satScale;
        b = lum + (b - lum) * satScale;
        r = r < 0 ? 0 : r > 1 ? 1 : r;
        g = g < 0 ? 0 : g > 1 ? 1 : g;
        b = b < 0 ? 0 : b > 1 ? 1 : b;
      }
    }

    if (isPureSilver) {
      const gray = (r * 255 + 0.5) | 0;
      data[i] = gray;
      data[i + 1] = gray;
      data[i + 2] = gray;
    } else {
      data[i] = (r * 255 + 0.5) | 0;
      data[i + 1] = (g * 255 + 0.5) | 0;
      data[i + 2] = (b * 255 + 0.5) | 0;
    }
  }
}
