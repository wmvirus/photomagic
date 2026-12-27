import type { EditRecipe } from '../types/photo';
import { getFilterDefinition, hasFilterDefinition } from './filters';

export const FAVORITES_STORAGE_KEY = 'photomagic.favorites.v1';
export const PERSONAL_FILTERS_STORAGE_KEY = 'photomagic.my-filters.v1';

/**
 * Personal Filter Preset (R10 / T18).
 * Strictly saves ONLY built-in filter ID/version, intensity, and 3 manual adjustments.
 * NEVER saves source photo, auto-correction values, crop, rotation, straighten, or frame.
 */
export interface UserFilterPreset {
  id: string;
  name: string;
  version: 1;
  filterId: string;
  filterVersion: number;
  filterIntensity: number;
  adjustments: {
    brightness: number;
    temperature: number;
    vibrance: number;
  };
  createdAt: number;
  updatedAt: number;
}

export interface StorageLoadResult<T> {
  data: T;
  error?: string;
}

export interface StorageSaveResult {
  ok: boolean;
  error?: string;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadFavorites(): StorageLoadResult<string[]> {
  const storage = getSafeStorage();
  if (!storage) return { data: [] };
  try {
    const raw = storage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return { data: [] };
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { data: [], error: '收藏记录格式异常，已忽略损坏数据。' };
    }
    const valid = parsed.filter(
      (id): id is string =>
        typeof id === 'string' && id !== 'original' && hasFilterDefinition(id),
    );
    return { data: Array.from(new Set(valid)) };
  } catch {
    return {
      data: [],
      error: '读取本机收藏失败，内置滤镜仍可正常使用。',
    };
  }
}

export function saveFavorites(ids: readonly string[]): StorageSaveResult {
  const storage = getSafeStorage();
  if (!storage) {
    return { ok: false, error: '当前环境不可写入本地存储，收藏仅在本次会话有效。' };
  }
  try {
    const clean = Array.from(
      new Set(ids.filter((id) => id !== 'original' && hasFilterDefinition(id))),
    );
    storage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(clean));
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: '保存收藏到本机存储失败（可能空间不足或处于无痕模式），内置滤镜不受影响。',
    };
  }
}

function sanitizePreset(raw: unknown): UserFilterPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
  if (typeof obj.name !== 'string' || !obj.name.trim()) return null;
  if (typeof obj.filterId !== 'string' || !obj.filterId.trim()) return null;
  const adj = (obj.adjustments ?? {}) as Record<string, unknown>;
  const clampNum = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.max(min, Math.min(max, Math.round(v)))
      : fallback;

  return {
    id: obj.id,
    name: obj.name.trim(),
    version: 1,
    filterId: obj.filterId,
    filterVersion:
      typeof obj.filterVersion === 'number' && Number.isFinite(obj.filterVersion)
        ? obj.filterVersion
        : 1,
    filterIntensity: clampNum(obj.filterIntensity, 0, 100, 0),
    adjustments: {
      brightness: clampNum(adj.brightness, -50, 50, 0),
      temperature: clampNum(adj.temperature, -50, 50, 0),
      vibrance: clampNum(adj.vibrance, -50, 50, 0),
    },
    createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : Date.now(),
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
  };
}

export function loadPersonalFilters(): StorageLoadResult<UserFilterPreset[]> {
  const storage = getSafeStorage();
  if (!storage) return { data: [] };
  try {
    const raw = storage.getItem(PERSONAL_FILTERS_STORAGE_KEY);
    if (!raw) return { data: [] };
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return {
        data: [],
        error: '本机「我的滤镜」数据格式异常，已保留内置滤镜。',
      };
    }
    const clean: UserFilterPreset[] = [];
    for (const item of parsed) {
      const p = sanitizePreset(item);
      if (p) clean.push(p);
    }
    return { data: clean };
  } catch {
    return {
      data: [],
      error: '读取本机「我的滤镜」失败，已保留全部内置滤镜。',
    };
  }
}

export function savePersonalFilters(
  presets: readonly UserFilterPreset[],
): StorageSaveResult {
  const storage = getSafeStorage();
  if (!storage) {
    return {
      ok: false,
      error: '当前环境不可写入本地存储，无法持久化「我的滤镜」。',
    };
  }
  try {
    // Strip any extraneous fields before serialization so geometry/frame/auto can NEVER leak
    const strictPayload = presets.map((p) => ({
      id: p.id,
      name: p.name.trim(),
      version: 1 as const,
      filterId: p.filterId,
      filterVersion: p.filterVersion,
      filterIntensity: p.filterIntensity,
      adjustments: {
        brightness: p.adjustments.brightness,
        temperature: p.adjustments.temperature,
        vibrance: p.adjustments.vibrance,
      },
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }));
    storage.setItem(PERSONAL_FILTERS_STORAGE_KEY, JSON.stringify(strictPayload));
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: '写入本机「我的滤镜」失败（可能存储空间不足或已禁用），现有编辑与内置滤镜不受影响。',
    };
  }
}

export function createPersonalFilterFromRecipe(
  name: string,
  recipe: EditRecipe,
  existingId?: string,
): UserFilterPreset {
  const now = Date.now();
  const id =
    existingId ??
    `uf_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const def = getFilterDefinition(recipe.filterId);
  return {
    id,
    name: name.trim(),
    version: 1,
    filterId: def.id,
    filterVersion: def.version,
    filterIntensity: def.id === 'original' ? 0 : recipe.filterIntensity,
    adjustments: {
      brightness: recipe.adjustments.brightness,
      temperature: recipe.adjustments.temperature,
      vibrance: recipe.adjustments.vibrance,
    },
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Applies a personal filter preset to an existing EditRecipe.
 * Replaces ONLY filterId, filterVersion, filterIntensity, and the 3 manual adjustments.
 * Preserves target photo's geometry (rotate90, straightenDeg, straightenSource, crop), autoExposureEv, and frame.
 */
export function applyPersonalFilterToRecipe(
  current: EditRecipe,
  preset: UserFilterPreset,
): { recipe: EditRecipe; missingBaseFilter: boolean } {
  const exists = hasFilterDefinition(preset.filterId);
  const resolvedDef = exists ? getFilterDefinition(preset.filterId) : null;
  return {
    recipe: {
      ...current,
      filterId: resolvedDef ? resolvedDef.id : 'original',
      filterVersion: resolvedDef ? resolvedDef.version : 1,
      filterIntensity:
        resolvedDef && resolvedDef.id !== 'original'
          ? preset.filterIntensity
          : 0,
      adjustments: {
        brightness: preset.adjustments.brightness,
        temperature: preset.adjustments.temperature,
        vibrance: preset.adjustments.vibrance,
      },
    },
    missingBaseFilter: !exists,
  };
}

export function findPresetByNormalizedName(
  presets: readonly UserFilterPreset[],
  name: string,
  excludeId?: string,
): UserFilterPreset | undefined {
  const norm = name.trim().toLowerCase();
  if (!norm) return undefined;
  return presets.find(
    (p) => p.id !== excludeId && p.name.trim().toLowerCase() === norm,
  );
}
