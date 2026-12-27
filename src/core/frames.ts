import type { EditRecipe } from '../types/photo';
import { clamp } from './geometry';

export type FrameType = EditRecipe['frame']['type'];

export interface FrameOption {
  id: FrameType;
  name: string;
  color: string | null;
}

export interface FrameInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
  totalWidth: number;
  totalHeight: number;
  fillColor: string | null;
}

export const FRAME_MIN_PCT = 2;
export const FRAME_MAX_PCT = 12;
export const FRAME_DEFAULT_PCT = 6;
export const POLAROID_BOTTOM_MULTIPLIER = 2.8;

export const FRAME_OPTIONS: readonly FrameOption[] = [
  { id: 'none', name: '无边框', color: null },
  { id: 'white', name: '白边', color: '#FFFFFF' },
  { id: 'black', name: '黑边', color: '#000000' },
  { id: 'polaroid', name: '拍立得', color: '#FFFFFF' },
] as const;

/**
 * Compute outward frame insets in pixels based on cropped photo dimensions.
 * Per docs/ENGINEERING.md §3:
 * - widthPct is 2%..12% of the cropped photo's short edge, rounded to integer pixels.
 * - White / Black are uniform on all 4 sides.
 * - Polaroid bottom edge is 2.8x the base edge width.
 * Example: 3000x3000 with 6% -> pad=180 -> white/black 3360x3360, polaroid 3360x3684.
 */
export function computeFrameInsets(
  photoWidth: number,
  photoHeight: number,
  frameType: FrameType,
  widthPct: number,
): FrameInsets {
  if (frameType === 'none') {
    return {
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      totalWidth: photoWidth,
      totalHeight: photoHeight,
      fillColor: null,
    };
  }

  const pct = clamp(widthPct, FRAME_MIN_PCT, FRAME_MAX_PCT);
  const shortEdge = Math.min(photoWidth, photoHeight);
  const pad = Math.round(shortEdge * (pct / 100));
  const bottom =
    frameType === 'polaroid'
      ? Math.round(pad * POLAROID_BOTTOM_MULTIPLIER)
      : pad;

  return {
    top: pad,
    right: pad,
    bottom,
    left: pad,
    totalWidth: photoWidth + pad * 2,
    totalHeight: photoHeight + pad + bottom,
    fillColor: frameType === 'black' ? '#000000' : '#FFFFFF',
  };
}
