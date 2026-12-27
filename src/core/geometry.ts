import type { NormalizedCropRect } from '../types/photo';

export type CropAspectPreset = 'original' | 'free' | '1:1' | '4:3' | '3:2' | '16:9';
export type AspectOrientation = 'landscape' | 'portrait';
export type CropCorner = 'tl' | 'tr' | 'bl' | 'br';

export interface Dimensions {
  width: number;
  height: number;
}

export interface SafeFrameMetrics {
  orientedWidth: number;
  orientedHeight: number;
  inscribedScale: number;
  safeWidth: number;
  safeHeight: number;
  safePxWidth: number;
  safePxHeight: number;
}

export interface CropPixelBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  height: number;
}

export const MIN_CROP_NORM = 0.08;
export const STRAIGHTEN_MIN_DEG = -45;
export const STRAIGHTEN_MAX_DEG = 45;

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function getOrientedDimensionsAfter90(
  sourceWidth: number,
  sourceHeight: number,
  rotate90: 0 | 1 | 2 | 3,
): Dimensions {
  const swaps = rotate90 % 2 === 1;
  return {
    width: swaps ? sourceHeight : sourceWidth,
    height: swaps ? sourceWidth : sourceHeight,
  };
}

/**
 * Largest axis-aligned rectangle of the same aspect ratio as (orientedW x orientedH)
 * strictly inscribed inside the image rotated by `straightenDeg`.
 * Guarantees zero empty/transparent/black corners.
 */
export function computeSafeInscribedScale(
  orientedWidth: number,
  orientedHeight: number,
  straightenDeg: number,
): number {
  const rad = (Math.abs(straightenDeg) * Math.PI) / 180;
  if (rad < 1e-7) return 1;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const denomW = orientedWidth * cos + orientedHeight * sin;
  const denomH = orientedWidth * sin + orientedHeight * cos;
  if (denomW <= 0 || denomH <= 0) return 1;
  const scaleW = orientedWidth / denomW;
  const scaleH = orientedHeight / denomH;
  return clamp(Math.min(scaleW, scaleH), 0.05, 1);
}

export function computeSafeFrameMetrics(
  sourceWidth: number,
  sourceHeight: number,
  rotate90: 0 | 1 | 2 | 3,
  straightenDeg: number,
): SafeFrameMetrics {
  const { width: orientedWidth, height: orientedHeight } =
    getOrientedDimensionsAfter90(sourceWidth, sourceHeight, rotate90);
  const inscribedScale = computeSafeInscribedScale(
    orientedWidth,
    orientedHeight,
    straightenDeg,
  );
  const safeWidth = orientedWidth * inscribedScale;
  const safeHeight = orientedHeight * inscribedScale;

  // Floor (with tiny epsilon for exact integers at 0 deg) so safe pixels never extend outside source.
  const safePxWidth = Math.max(1, Math.floor(safeWidth + 1e-6));
  const safePxHeight = Math.max(1, Math.floor(safeHeight + 1e-6));

  return {
    orientedWidth,
    orientedHeight,
    inscribedScale,
    safeWidth,
    safeHeight,
    safePxWidth,
    safePxHeight,
  };
}

export function clampCropRect(
  crop: NormalizedCropRect,
  minSize: number = MIN_CROP_NORM,
): NormalizedCropRect {
  const minW = Math.min(1, Math.max(0.01, minSize));
  const minH = Math.min(1, Math.max(0.01, minSize));
  const width = clamp(crop.width, minW, 1);
  const height = clamp(crop.height, minH, 1);
  const left = clamp(crop.left, 0, 1 - width);
  const top = clamp(crop.top, 0, 1 - height);
  return { left, top, width, height };
}

/**
 * Exact integer crop pixel bounds in the safe usable frame.
 * Right (x1) and bottom (y1) are exclusive, matching docs/ENGINEERING.md §3.
 * PM-015: Determine exact integer (width, height) first, then clamp origin (x0, y0),
 * so 1:1 square crops always produce exact equal width === height (never off by 1px on odd safe widths).
 */
export function computeCropPixelBounds(
  safePxWidth: number,
  safePxHeight: number,
  crop: NormalizedCropRect,
): CropPixelBounds {
  const c = clampCropRect(crop, 0.01);
  const width = clamp(Math.round(c.width * safePxWidth), 1, safePxWidth);
  const height = clamp(Math.round(c.height * safePxHeight), 1, safePxHeight);
  const x0 = clamp(Math.round(c.left * safePxWidth), 0, safePxWidth - width);
  const y0 = clamp(Math.round(c.top * safePxHeight), 0, safePxHeight - height);
  return {
    x0,
    y0,
    x1: x0 + width,
    y1: y0 + height,
    width,
    height,
  };
}

export function getDefaultOrientationForSize(
  width: number,
  height: number,
): AspectOrientation {
  return width >= height ? 'landscape' : 'portrait';
}

export function getTargetAspectRatio(
  preset: CropAspectPreset,
  orientation: AspectOrientation,
  safeAspect: number,
): number | null {
  if (preset === 'free') return null;
  if (preset === '1:1') return 1;

  let landscapeRatio: number;
  switch (preset) {
    case 'original':
      landscapeRatio = safeAspect >= 1 ? safeAspect : 1 / safeAspect;
      break;
    case '4:3':
      landscapeRatio = 4 / 3;
      break;
    case '3:2':
      landscapeRatio = 3 / 2;
      break;
    case '16:9':
      landscapeRatio = 16 / 9;
      break;
  }
  return orientation === 'landscape' ? landscapeRatio : 1 / landscapeRatio;
}

/**
 * Compute maximum normalized crop rectangle matching `targetAspect` inside (safeW x safeH),
 * centered on (centerX, centerY) (defaulting to exact image center 0.5, 0.5) and clamped in bounds.
 */
export function fitMaxCropForAspect(
  safeWidth: number,
  safeHeight: number,
  targetAspect: number,
  centerX = 0.5,
  centerY = 0.5,
): NormalizedCropRect {
  const safeAspect = safeWidth / safeHeight;
  let width: number;
  let height: number;

  if (Math.abs(targetAspect - safeAspect) < 1e-6) {
    width = 1;
    height = 1;
  } else if (targetAspect < safeAspect) {
    width = targetAspect / safeAspect;
    height = 1;
  } else {
    width = 1;
    height = safeAspect / targetAspect;
  }

  const left = clamp(centerX - width / 2, 0, 1 - width);
  const top = clamp(centerY - height / 2, 0, 1 - height);
  return { left, top, width, height };
}

/**
 * Remap an existing normalized crop rect when rotating the image by +/-90 deg.
 * direction = 1 -> 90 deg CW; direction = -1 -> 90 deg CCW.
 */
export function rotateCropRect90(
  crop: NormalizedCropRect,
  direction: 1 | -1,
): NormalizedCropRect {
  if (direction === 1) {
    return clampCropRect(
      {
        left: 1 - (crop.top + crop.height),
        top: crop.left,
        width: crop.height,
        height: crop.width,
      },
      0.01,
    );
  }
  return clampCropRect(
    {
      left: crop.top,
      top: 1 - (crop.left + crop.width),
      width: crop.height,
      height: crop.width,
    },
    0.01,
  );
}

export function moveCropRect(
  startCrop: NormalizedCropRect,
  dxNorm: number,
  dyNorm: number,
): NormalizedCropRect {
  return {
    left: clamp(startCrop.left + dxNorm, 0, 1 - startCrop.width),
    top: clamp(startCrop.top + dyNorm, 0, 1 - startCrop.height),
    width: startCrop.width,
    height: startCrop.height,
  };
}

/**
 * Resize a crop rect by dragging one of its 4 corners while keeping the opposite corner fixed.
 * Respects locked pixel aspect ratio (`lockedAspect = pixelW / pixelH`) when non-null.
 */
export function resizeCropFromCorner(
  startCrop: NormalizedCropRect,
  corner: CropCorner,
  dxNorm: number,
  dyNorm: number,
  safeAspect: number,
  lockedAspect: number | null,
  minNorm: number = MIN_CROP_NORM,
): NormalizedCropRect {
  const startLeft = startCrop.left;
  const startTop = startCrop.top;
  const startRight = startCrop.left + startCrop.width;
  const startBottom = startCrop.top + startCrop.height;

  // Opposite fixed anchor corner
  const anchorX = corner === 'tl' || corner === 'bl' ? startRight : startLeft;
  const anchorY = corner === 'tl' || corner === 'tr' ? startBottom : startTop;

  // Desired moving corner before clamping
  const rawX = (corner === 'tl' || corner === 'bl' ? startLeft : startRight) + dxNorm;
  const rawY = (corner === 'tl' || corner === 'tr' ? startTop : startBottom) + dyNorm;

  const dirX = corner === 'tl' || corner === 'bl' ? -1 : 1;
  const dirY = corner === 'tl' || corner === 'tr' ? -1 : 1;

  const maxW = dirX < 0 ? anchorX : 1 - anchorX;
  const maxH = dirY < 0 ? anchorY : 1 - anchorY;

  if (lockedAspect === null) {
    const desiredW = clamp((rawX - anchorX) * dirX, Math.min(minNorm, maxW), maxW);
    const desiredH = clamp((rawY - anchorY) * dirY, Math.min(minNorm, maxH), maxH);
    const left = dirX < 0 ? anchorX - desiredW : anchorX;
    const top = dirY < 0 ? anchorY - desiredH : anchorY;
    return clampCropRect({ left, top, width: desiredW, height: desiredH }, 0.01);
  }

  // Normalized ratio: widthNorm / heightNorm = lockedAspect / safeAspect
  const normRatio = lockedAspect / safeAspect;

  // Maximum width that fits both horizontal and vertical bounds at this ratio
  const maxAllowedW = Math.min(maxW, maxH * normRatio);
  const minAllowedW = Math.min(
    maxAllowedW,
    Math.max(minNorm, minNorm * normRatio),
  );

  // Project pointer onto desired box size (choose dominant axis or geometric fit)
  const candWFromX = (rawX - anchorX) * dirX;
  const candWFromY = (rawY - anchorY) * dirY * normRatio;
  const desiredW =
    Math.abs(dxNorm) >= Math.abs(dyNorm) ? candWFromX : candWFromY;

  const finalW = clamp(desiredW, minAllowedW, maxAllowedW);
  const finalH = finalW / normRatio;

  const left = dirX < 0 ? anchorX - finalW : anchorX;
  const top = dirY < 0 ? anchorY - finalH : anchorY;
  return clampCropRect({ left, top, width: finalW, height: finalH }, 0.01);
}

export function isFullCrop(crop: NormalizedCropRect): boolean {
  return (
    Math.abs(crop.left) < 1e-4 &&
    Math.abs(crop.top) < 1e-4 &&
    Math.abs(crop.width - 1) < 1e-4 &&
    Math.abs(crop.height - 1) < 1e-4
  );
}
