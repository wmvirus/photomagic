import type { ExifOrientation } from '../types/photo';

export function orientationSwapsAxes(orientation: ExifOrientation): boolean {
  return orientation >= 5 && orientation <= 8;
}

export function getOrientedDimensions(
  rawWidth: number,
  rawHeight: number,
  orientation: ExifOrientation,
): { width: number; height: number } {
  if (orientationSwapsAxes(orientation)) {
    return { width: rawHeight, height: rawWidth };
  }
  return { width: rawWidth, height: rawHeight };
}

/**
 * Applies EXIF orientation transform to a 2D canvas context whose canvas
 * is already sized to getOrientedDimensions(srcWidth, srcHeight, orientation).
 */
export function applyExifOrientationTransform(
  ctx: CanvasRenderingContext2D,
  srcWidth: number,
  srcHeight: number,
  orientation: ExifOrientation,
): void {
  switch (orientation) {
    case 1:
      break;
    case 2:
      ctx.transform(-1, 0, 0, 1, srcWidth, 0);
      break;
    case 3:
      ctx.transform(-1, 0, 0, -1, srcWidth, srcHeight);
      break;
    case 4:
      ctx.transform(1, 0, 0, -1, 0, srcHeight);
      break;
    case 5:
      ctx.transform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      ctx.transform(0, 1, -1, 0, srcHeight, 0);
      break;
    case 7:
      ctx.transform(0, -1, -1, 0, srcHeight, srcWidth);
      break;
    case 8:
      ctx.transform(0, -1, 1, 0, 0, srcWidth);
      break;
  }
}

export async function normalizeBitmapOrientation(
  bitmap: ImageBitmap,
  orientation: ExifOrientation,
): Promise<ImageBitmap> {
  if (orientation === 1) {
    return bitmap;
  }
  const { width, height } = getOrientedDimensions(
    bitmap.width,
    bitmap.height,
    orientation,
  );
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法创建 2D 绘图上下文进行方向归一');
  }
  applyExifOrientationTransform(ctx, bitmap.width, bitmap.height, orientation);
  ctx.drawImage(bitmap, 0, 0);
  const normalized = await createImageBitmap(canvas);
  canvas.width = 0;
  canvas.height = 0;
  return normalized;
}
