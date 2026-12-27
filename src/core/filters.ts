import type { EditRecipe } from '../types/photo';
import { clamp } from './geometry';

export type FilterGroup = 'original' | 'bright' | 'warm' | 'city' | 'bw';

export interface FilterGroupMeta {
  id: Exclude<FilterGroup, 'original'>;
  name: string;
}

export interface FilterDefinition {
  id: string;
  version: number;
  name: string;
  group: FilterGroup;
  defaultIntensity: number;
  isMonochrome?: boolean;
  description: string;
}

export const FILTER_GROUPS: readonly FilterGroupMeta[] = [
  { id: 'bright', name: '明亮自然' },
  { id: 'warm', name: '温暖日常' },
  { id: 'city', name: '城市光影' },
  { id: 'bw', name: '黑白质感' },
] as const;

export const ORIGINAL_FILTER: FilterDefinition = {
  id: 'original',
  version: 1,
  name: '原色',
  group: 'original',
  defaultIntensity: 0,
  description: '关闭滤镜，保留构图、自动修正、微调与边框',
};

/**
 * All 12 original built-in filters per docs/FILTERS.md.
 * Original ('original') is kept separate from the 12 stylized looks.
 */
export const BUILTIN_FILTERS: readonly FilterDefinition[] = [
  // 明亮自然 (bright)
  {
    id: 'clear',
    version: 1,
    name: '晴窗',
    group: 'bright',
    defaultIntensity: 75,
    description: '略提中间调与层次，保持中性白',
  },
  {
    id: 'coast',
    version: 1,
    name: '海风',
    group: 'bright',
    defaultIntensity: 75,
    description: '蓝青通透分层，白墙保持中性',
  },
  {
    id: 'field',
    version: 1,
    name: '原野',
    group: 'bright',
    defaultIntensity: 75,
    description: '绿与黄绿分层，压住荧光绿饱和度',
  },
  // 温暖日常 (warm)
  {
    id: 'apricot',
    version: 1,
    name: '暖杏',
    group: 'warm',
    defaultIntensity: 75,
    description: '中间调微暖柔亮，保护白毛不发黄',
  },
  {
    id: 'amber',
    version: 1,
    name: '琥珀',
    group: 'warm',
    defaultIntensity: 75,
    description: '金色暖光与较深阴影，防夕阳红溢出',
  },
  {
    id: 'afternoon',
    version: 1,
    name: '午后',
    group: 'warm',
    defaultIntensity: 75,
    description: '低对比淡暖胶片感，轻抬暗部层次',
  },
  // 城市光影 (city)
  {
    id: 'pine',
    version: 1,
    name: '松影',
    group: 'city',
    defaultIntensity: 75,
    description: '暗部微冷松绿，中间调保持中性',
  },
  {
    id: 'night',
    version: 1,
    name: '夜航',
    group: 'city',
    defaultIntensity: 75,
    description: '加深夜景层次，克制高光与霓虹溢出',
  },
  {
    id: 'mist',
    version: 1,
    name: '薄雾',
    group: 'city',
    defaultIntensity: 75,
    description: '柔和反差与克制饱和，保留建筑轮廓',
  },
  // 黑白质感 (bw) - default 100% matches pure B&W thumbnail & strictly neutral R===G===B
  {
    id: 'silver',
    version: 1,
    name: '银盐',
    group: 'bw',
    defaultIntensity: 100,
    isMonochrome: true,
    description: '中等反差黑白，突出毛发与石材层次',
  },
  {
    id: 'sketch',
    version: 1,
    name: '素描',
    group: 'bw',
    defaultIntensity: 100,
    isMonochrome: true,
    description: '明亮柔和黑白，暗部细节丰富',
  },
  {
    id: 'ink',
    version: 1,
    name: '深墨',
    group: 'bw',
    defaultIntensity: 100,
    isMonochrome: true,
    description: '高反差硬朗黑白，突出剪影与几何线条',
  },
] as const;

/** Default quick-strip filters (original + 3 featured looks) */
export const QUICK_FEATURED_IDS = ['clear', 'apricot', 'silver'] as const;

/** Legacy alias preserved for backward compatibility */
export const M2_FILTERS: readonly FilterDefinition[] = [
  ORIGINAL_FILTER,
  ...BUILTIN_FILTERS.filter((f) =>
    (QUICK_FEATURED_IDS as readonly string[]).includes(f.id),
  ),
];

const FILTER_MAP = new Map<string, FilterDefinition>([
  [ORIGINAL_FILTER.id, ORIGINAL_FILTER],
  ...BUILTIN_FILTERS.map((f) => [f.id, f] as const),
]);

const FILTER_CODE_MAP: Record<string, number> = {
  original: 0,
  clear: 1,
  coast: 2,
  field: 3,
  apricot: 4,
  amber: 5,
  afternoon: 6,
  pine: 7,
  night: 8,
  mist: 9,
  silver: 10,
  sketch: 11,
  ink: 12,
};

export function hasFilterDefinition(filterId: string): boolean {
  return FILTER_MAP.has(filterId);
}

export function getFilterDefinition(filterId: string): FilterDefinition {
  return FILTER_MAP.get(filterId) ?? ORIGINAL_FILTER;
}

export function isColorStageIdentity(recipe: EditRecipe): boolean {
  const { brightness, temperature, vibrance } = recipe.adjustments;
  const hasFilter =
    recipe.filterId !== 'original' &&
    recipe.filterIntensity > 0 &&
    (FILTER_CODE_MAP[recipe.filterId] ?? 0) > 0;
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
    const evGamma = ev !== 0 ? Math.pow(2, -ev * 0.78) : 1;
    const bGamma = b !== 0 ? Math.pow(2, -b * 0.72) : 1;

    for (let i = 0; i < 256; i++) {
      let v = i / 255;
      if (ev !== 0) {
        v = Math.pow(v, evGamma);
        if (ev > 0) {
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

function buildLut(fn: (x: number) => number): Float32Array {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = fn(i / 255);
    lut[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return lut;
}

// Precomputed 256-entry tonal curve LUTs for each filter look
const CLEAR_LUT = buildLut(
  (x) =>
    x +
    0.14 * x * (1 - x) * (1.28 - 0.56 * x) +
    0.022 * Math.sin(Math.PI * (2 * x - 1)),
);
const COAST_LUT = buildLut(
  (x) => x + 0.1 * x * (1 - x) * (1.1 - 0.3 * x) + 0.026 * Math.sin(Math.PI * (2 * x - 1)),
);
const FIELD_LUT = buildLut(
  (x) => 0.01 + 0.98 * x + 0.07 * x * (1 - x) * (1.15 - 0.5 * x),
);
const APRICOT_LUT = buildLut(
  (x) => 0.022 + 0.953 * x + 0.055 * x * (1 - x) * (1 - x),
);
const AMBER_LUT = buildLut((x) => {
  const s = x * x * (3 - 2 * x);
  return 0.68 * x + 0.32 * s - 0.02 * (1 - x) * (1 - x);
});
const AFTERNOON_LUT = buildLut((x) => {
  // Lifted shadows + soft low-contrast creamy highlights
  return 0.068 + 0.855 * x + 0.04 * x * (1 - x);
});
const PINE_LUT = buildLut((x) => {
  const s = x * x * (3 - 2 * x);
  return 0.015 + 0.96 * (0.76 * x + 0.24 * s);
});
const NIGHT_LUT = buildLut((x) => {
  // Deeper shadow contrast + gentle highlight roll-off to keep neon detail
  const s = x * x * (3 - 2 * x);
  const deep = 0.56 * x + 0.44 * s;
  return x > 0.78 ? deep - (x - 0.78) * 0.16 : deep;
});
const MIST_LUT = buildLut((x) => 0.075 + 0.84 * x + 0.03 * Math.sin(Math.PI * x));
const SILVER_LUT = buildLut((x) => {
  const s = x * x * (3 - 2 * x);
  return 0.58 * x + 0.42 * s;
});
const SKETCH_LUT = buildLut((x) => {
  // Bright, airy soft-contrast B&W with rich shadow detail
  const lifted = Math.pow(x, 0.82);
  return 0.045 + 0.92 * lifted;
});
const INK_LUT = buildLut((x) => {
  // High-contrast street silhouette & geometric B&W
  const s = x * x * (3 - 2 * x);
  const s2 = s * s * (3 - 2 * s);
  return 0.22 * x + 0.46 * s + 0.32 * s2;
});

function sampleLutFast(lut: Float32Array, v: number): number {
  const idx = v * 255;
  const i0 = idx | 0;
  return i0 < 255 ? lut[i0] + (lut[i0 + 1] - lut[i0]) * (idx - i0) : lut[255];
}

/**
 * Shared pixel color grading stage following docs/ENGINEERING.md §3:
 * Stage ④ Base tone (autoExposureEv -> brightness -> temperature)
 * Stage ⑤ Style (built-in filter blended by intensity -> vibrance)
 *
 * Guarantees:
 * - Neutral parameters leave pixels untouched.
 * - Filter intensity 0% equals original; 50% is linear midpoint; 100% is full look.
 * - All 3 monochrome filters (silver, sketch, ink) at 100% are strictly neutral (R === G === B).
 * - Alpha channel (data[i + 3]) is strictly preserved.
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
  const filterCode = filterAlpha > 0 ? (FILTER_CODE_MAP[filterId] ?? 0) : 0;
  const fullAlpha = filterAlpha >= 1;
  const isPureMono = filterCode >= 10 && fullAlpha;

  const vibNorm = clamp(vibrance, -50, 50) / 50;
  const hasVib = vibNorm !== 0;

  const len = data.length;
  for (let i = 0; i < len; i += 4) {
    if (data[i + 3] === 0) continue;

    // 1. Base Tone: Auto Exposure EV + Manual Brightness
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

    // 3. Style: 12 Built-In Original Filters
    if (filterCode !== 0) {
      let fr = r;
      let fg = g;
      let fb = b;

      if (filterCode === 1) {
        // 晴窗 clear
        fr = sampleLutFast(CLEAR_LUT, r);
        fg = sampleLutFast(CLEAR_LUT, g);
        fb = sampleLutFast(CLEAR_LUT, b);
        const maxC = fr > fg ? (fr > fb ? fr : fb) : fg > fb ? fg : fb;
        const minC = fr < fg ? (fr < fb ? fr : fb) : fg < fb ? fg : fb;
        const sat = maxC > 1e-5 ? (maxC - minC) / maxC : 0;
        if (sat > 0.02) {
          const flum = 0.2126 * fr + 0.7152 * fg + 0.0722 * fb;
          const bias = fb >= fr || fg >= fr ? 1.15 : 0.7;
          const boost = 1 + 0.16 * (1 - sat * 0.75) * bias;
          fr = flum + (fr - flum) * boost;
          fg = flum + (fg - flum) * boost;
          fb = flum + (fb - flum) * boost;
        }
      } else if (filterCode === 2) {
        // 海风 coast: translucent blue/cyan sky & sea, white walls stay neutral
        fr = sampleLutFast(COAST_LUT, r);
        fg = sampleLutFast(COAST_LUT, g);
        fb = sampleLutFast(COAST_LUT, b);
        const maxC = fr > fg ? (fr > fb ? fr : fb) : fg > fb ? fg : fb;
        const minC = fr < fg ? (fr < fb ? fr : fb) : fg < fb ? fg : fb;
        const chroma = maxC - minC;
        if (chroma > 0.04) {
          const flum = 0.2126 * fr + 0.7152 * fg + 0.0722 * fb;
          const blueCyan = Math.max(0, Math.min(1, (fb - fr) * 2.2));
          const midW = 4 * flum * (1 - flum);
          fr -= 0.024 * midW * (0.35 + 0.65 * blueCyan);
          fg += 0.018 * midW * blueCyan;
          fb += 0.055 * midW * (0.25 + 0.75 * blueCyan);
        }
      } else if (filterCode === 3) {
        // 原野 field: separate natural greens & yellow-greens, tame neon grass
        fr = sampleLutFast(FIELD_LUT, r);
        fg = sampleLutFast(FIELD_LUT, g);
        fb = sampleLutFast(FIELD_LUT, b);
        const greenDom = fg - Math.max(fr, fb);
        if (greenDom > 0.02) {
          // Shift vivid green slightly deeper/olivier and calm fluorescent saturation
          const gW = Math.min(1, greenDom * 3.0);
          const lum = 0.2126 * fr + 0.7152 * fg + 0.0722 * fb;
          fr += 0.028 * gW * (1 - fr);
          fg -= 0.016 * gW;
          fb -= 0.022 * gW * fb;
          const tame = 1 - 0.16 * gW;
          fr = lum + (fr - lum) * tame;
          fg = lum + (fg - lum) * tame;
          fb = lum + (fb - lum) * tame;
        }
      } else if (filterCode === 4) {
        // 暖杏 apricot
        const tr = sampleLutFast(APRICOT_LUT, r);
        const tg = sampleLutFast(APRICOT_LUT, g);
        const tb = sampleLutFast(APRICOT_LUT, b);
        const flum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
        const midBell = 4 * flum * (1 - flum);
        const warmRedExcess = tr > tg ? tr - tg : 0;
        const rg = warmRedExcess * 1.1;
        const redGuard = 1 - (rg > 0.55 ? 0.55 : rg);
        fr = tr + 0.075 * midBell * redGuard;
        fg = tg + 0.032 * midBell;
        fb = tb - 0.058 * midBell;
        const maxC = fr > fg ? (fr > fb ? fr : fb) : fg > fb ? fg : fb;
        const minC = fr < fg ? (fr < fb ? fr : fb) : fg < fb ? fg : fb;
        const sat = maxC > 1e-5 ? (maxC - minC) / maxC : 0;
        if (sat > 0.45) {
          const lum2 = 0.2126 * fr + 0.7152 * fg + 0.0722 * fb;
          const soften = 1 - (sat - 0.45) * 0.14;
          fr = lum2 + (fr - lum2) * soften;
          fg = lum2 + (fg - lum2) * soften;
          fb = lum2 + (fb - lum2) * soften;
        }
      } else if (filterCode === 5) {
        // 琥珀 amber: golden warm light + deeper shadows, red-channel ceiling guard
        const tr = sampleLutFast(AMBER_LUT, r);
        const tg = sampleLutFast(AMBER_LUT, g);
        const tb = sampleLutFast(AMBER_LUT, b);
        const flum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
        const midHi = Math.pow(flum, 0.75) * (1 - flum * 0.65);
        const redCeiling = 1 - Math.max(0, tr - 0.72) * 1.8;
        fr = tr + 0.105 * midHi * Math.max(0.25, redCeiling);
        fg = tg + 0.048 * midHi;
        fb = tb - 0.095 * midHi;
      } else if (filterCode === 6) {
        // 午后 afternoon: low-contrast creamy light-warm, lifted shadows (distinct from apricot)
        const tr = sampleLutFast(AFTERNOON_LUT, r);
        const tg = sampleLutFast(AFTERNOON_LUT, g);
        const tb = sampleLutFast(AFTERNOON_LUT, b);
        const lum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
        // Soft desaturation + delicate cream warmth in shadows/midtones
        const desat = 0.84;
        fr = lum + (tr - lum) * desat + 0.032 * (1 - lum * 0.5);
        fg = lum + (tg - lum) * desat + 0.018 * (1 - lum * 0.5);
        fb = lum + (tb - lum) * desat - 0.018 * (1 - lum * 0.4);
      } else if (filterCode === 7) {
        // 松影 pine: subtle cool pine-green shadows, neutral midtones/walls
        const tr = sampleLutFast(PINE_LUT, r);
        const tg = sampleLutFast(PINE_LUT, g);
        const tb = sampleLutFast(PINE_LUT, b);
        const lum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
        // Shadow weight drops rapidly above lum=0.45 so midtone walls stay neutral
        const shadowW = lum < 0.5 ? Math.pow(1 - lum * 2, 1.5) : 0;
        fr = tr - 0.042 * shadowW;
        fg = tg + 0.028 * shadowW;
        fb = tb + 0.018 * shadowW;
      } else if (filterCode === 8) {
        // 夜航 night: deeper night contrast, cool steel shadows, restrained neon highlights
        const tr = sampleLutFast(NIGHT_LUT, r);
        const tg = sampleLutFast(NIGHT_LUT, g);
        const tb = sampleLutFast(NIGHT_LUT, b);
        const lum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
        const darkW = (1 - lum) * (1 - lum);
        fr = tr - 0.035 * darkW;
        fg = tg + 0.008 * darkW;
        fb = tb + 0.052 * darkW * (1 - Math.max(0, tb - 0.72) * 2);
        // Restrain overly electric blue/cyan highlights
        if (lum > 0.72 && fb > fr + 0.15) {
          fb -= (fb - fr - 0.15) * 0.25;
        }
      } else if (filterCode === 9) {
        // 薄雾 mist: soft atmospheric contrast, reduced saturation, clean edge retention
        const tr = sampleLutFast(MIST_LUT, r);
        const tg = sampleLutFast(MIST_LUT, g);
        const tb = sampleLutFast(MIST_LUT, b);
        const lum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
        const softSat = 0.72;
        fr = lum + (tr - lum) * softSat - 0.008 * (1 - lum);
        fg = lum + (tg - lum) * softSat + 0.004 * (1 - lum);
        fb = lum + (tb - lum) * softSat + 0.018 * (1 - lum);
      } else if (filterCode === 10) {
        // 银盐 silver: medium-contrast panchromatic B&W
        let mono = 0.26 * r + 0.62 * g + 0.12 * b;
        mono = mono < 0 ? 0 : mono > 1 ? 1 : mono;
        const curved = sampleLutFast(SILVER_LUT, mono);
        fr = fg = fb = curved;
      } else if (filterCode === 11) {
        // 素描 sketch: bright airy soft-contrast B&W with rich shadow detail
        let mono = 0.3 * r + 0.59 * g + 0.11 * b;
        mono = mono < 0 ? 0 : mono > 1 ? 1 : mono;
        const curved = sampleLutFast(SKETCH_LUT, mono);
        fr = fg = fb = curved;
      } else if (filterCode === 12) {
        // 深墨 ink: high-contrast graphic B&W for silhouettes & geometry
        let mono = 0.22 * r + 0.68 * g + 0.1 * b;
        mono = mono < 0 ? 0 : mono > 1 ? 1 : mono;
        const curved = sampleLutFast(INK_LUT, mono);
        fr = fg = fb = curved;
      }

      fr = fr < 0 ? 0 : fr > 1 ? 1 : fr;
      fg = fg < 0 ? 0 : fg > 1 ? 1 : fg;
      fb = fb < 0 ? 0 : fb > 1 ? 1 : fb;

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
    if (hasVib && !isPureMono) {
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

    if (isPureMono) {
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
