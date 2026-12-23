import type {
  EditRecipe,
  ExportMimeType,
  ExportOptions,
  RenderedExportArtifact,
  SourcePhoto,
} from '../types/photo';

export interface OutputDimensionPlan {
  width: number;
  height: number;
  downscaled: boolean;
}

export class ExportRenderError extends Error {
  readonly code: 'ABORTED' | 'CANVAS_ALLOCATION_FAILED' | 'ENCODE_FAILED' | 'EMPTY_OUTPUT';
  readonly suggestedMaxLongEdge?: number;

  constructor(
    code: ExportRenderError['code'],
    message: string,
    suggestedMaxLongEdge?: number,
  ) {
    super(message);
    this.name = 'ExportRenderError';
    this.code = code;
    this.suggestedMaxLongEdge = suggestedMaxLongEdge;
  }
}

export function computeOutputDimensions(
  sourceWidth: number,
  sourceHeight: number,
  recipe: EditRecipe,
  maxLongEdge?: number,
): OutputDimensionPlan {
  const swaps = recipe.rotate90 % 2 === 1;
  const orientedW = swaps ? sourceHeight : sourceWidth;
  const orientedH = swaps ? sourceWidth : sourceHeight;

  const cropW = Math.max(1, Math.round(orientedW * recipe.crop.width));
  const cropH = Math.max(1, Math.round(orientedH * recipe.crop.height));

  let width = Math.min(orientedW, cropW);
  let height = Math.min(orientedH, cropH);
  let downscaled = false;

  if (maxLongEdge && maxLongEdge > 0) {
    const longEdge = Math.max(width, height);
    if (longEdge > maxLongEdge) {
      const scale = maxLongEdge / longEdge;
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
      downscaled = true;
    }
  }

  return { width, height, downscaled };
}

export function suggestFallbackLongEdge(
  currentWidth: number,
  currentHeight: number,
): number {
  const longEdge = Math.max(currentWidth, currentHeight);
  if (longEdge > 4096) return 4096;
  if (longEdge > 3000) return 3000;
  if (longEdge > 2048) return 2048;
  return Math.max(1024, Math.round(longEdge * 0.75));
}

export interface RenderCanvasParams {
  source: ImageBitmap;
  recipe: EditRecipe;
  outputWidth: number;
  outputHeight: number;
  fillBackground?: string;
}

/**
 * Shared pixel pipeline used by both live preview canvas and full-resolution export.
 * Order follows docs/ENGINEERING.md §3:
 * decode (upright) -> geometry -> base tone -> filter -> frame -> output surface.
 */
export function renderRecipeToCanvas(
  canvas: HTMLCanvasElement,
  params: RenderCanvasParams,
): void {
  const { source, recipe, outputWidth, outputHeight, fillBackground } = params;

  if (canvas.width !== outputWidth || canvas.height !== outputHeight) {
    canvas.width = outputWidth;
    canvas.height = outputHeight;
  }

  const ctx = canvas.getContext('2d', { alpha: !fillBackground });
  if (!ctx) {
    throw new ExportRenderError(
      'CANVAS_ALLOCATION_FAILED',
      '无法创建渲染画布上下文，可能是图像分辨率超出了浏览器限制。',
      suggestFallbackLongEdge(outputWidth, outputHeight),
    );
  }

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (fillBackground) {
    ctx.fillStyle = fillBackground;
    ctx.fillRect(0, 0, outputWidth, outputHeight);
  } else {
    ctx.clearRect(0, 0, outputWidth, outputHeight);
  }

  // Geometry stage (M1 uses identity default recipe; M2 expands full rotate/straighten/crop)
  const sx = Math.max(0, Math.round(recipe.crop.left * source.width));
  const sy = Math.max(0, Math.round(recipe.crop.top * source.height));
  const sw = Math.max(
    1,
    Math.min(source.width - sx, Math.round(recipe.crop.width * source.width)),
  );
  const sh = Math.max(
    1,
    Math.min(source.height - sy, Math.round(recipe.crop.height * source.height)),
  );

  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, outputWidth, outputHeight);
  ctx.restore();
}

function encodeCanvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: ExportMimeType,
  quality: number,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(
              new ExportRenderError(
                'ENCODE_FAILED',
                '浏览器未能完成图像编码，可能是分辨率或内存超出当前设备限制。',
                suggestFallbackLongEdge(canvas.width, canvas.height),
              ),
            );
            return;
          }
          if (blob.size === 0) {
            reject(
              new ExportRenderError(
                'EMPTY_OUTPUT',
                '编码产生了空文件（0 字节），已中止导出以避免保存无效副本。',
                suggestFallbackLongEdge(canvas.width, canvas.height),
              ),
            );
            return;
          }
          resolve(blob);
        },
        mimeType,
        mimeType === 'image/jpeg' ? quality : undefined,
      );
    } catch (err) {
      reject(
        new ExportRenderError(
          'ENCODE_FAILED',
          err instanceof Error ? err.message : '图像编码过程出现异常。',
          suggestFallbackLongEdge(canvas.width, canvas.height),
        ),
      );
    }
  });
}

export async function exportPhotoWithRecipe(
  photo: SourcePhoto,
  recipeSnapshot: EditRecipe,
  options: ExportOptions,
  signal?: AbortSignal,
): Promise<RenderedExportArtifact> {
  const t0 = performance.now();

  if (signal?.aborted) {
    throw new ExportRenderError('ABORTED', '已取消导出。');
  }

  // Always render from full-resolution source bitmap (never previewBitmap).
  const plan = computeOutputDimensions(
    photo.width,
    photo.height,
    recipeSnapshot,
    options.maxLongEdge,
  );

  const canvas = document.createElement('canvas');
  try {
    renderRecipeToCanvas(canvas, {
      source: photo.bitmap,
      recipe: recipeSnapshot,
      outputWidth: plan.width,
      outputHeight: plan.height,
      fillBackground:
        options.format === 'image/jpeg' ? options.jpegBackground : undefined,
    });

    if (signal?.aborted) {
      throw new ExportRenderError('ABORTED', '已取消导出。');
    }

    const blob = await encodeCanvasToBlob(
      canvas,
      options.format,
      options.quality,
    );

    if (signal?.aborted) {
      throw new ExportRenderError('ABORTED', '已取消导出。');
    }

    const verifiedBlob =
      blob.type === options.format
        ? blob
        : new Blob([blob], { type: options.format });

    return {
      blob: verifiedBlob,
      filename: options.filename,
      mimeType: options.format,
      width: plan.width,
      height: plan.height,
      byteSize: verifiedBlob.size,
      renderMs: Math.round(performance.now() - t0),
      downscaled: plan.downscaled,
    };
  } finally {
    // Release backing store immediately to keep peak mobile memory bounded.
    canvas.width = 0;
    canvas.height = 0;
  }
}
