import type {
  DetectedFormat,
  EditRecipe,
  ExportMimeType,
  ExportOptions,
  RenderedExportArtifact,
  SourcePhoto,
} from '../types/photo';
import {
  computeCropPixelBounds,
  computeSafeFrameMetrics,
  type CropPixelBounds,
  type SafeFrameMetrics,
} from './geometry';
import { computeFrameInsets, type FrameInsets } from './frames';
import { applyColorGradingToBuffer, isColorStageIdentity } from './filters';
import { detectFormatFromBytes, formatDisplayName } from './formatDetect';

export interface OutputDimensionPlan {
  width: number;
  height: number;
  photoWidth: number;
  photoHeight: number;
  frameInsets: FrameInsets;
  safe: SafeFrameMetrics;
  cropPx: CropPixelBounds;
  downscaled: boolean;
}

export class ExportRenderError extends Error {
  readonly code:
    | 'ABORTED'
    | 'CANVAS_ALLOCATION_FAILED'
    | 'ENCODE_FAILED'
    | 'EMPTY_OUTPUT'
    | 'FORMAT_MISMATCH';
  readonly suggestedMaxLongEdge?: number;
  readonly actualFormat?: DetectedFormat;

  constructor(
    code: ExportRenderError['code'],
    message: string,
    suggestedMaxLongEdge?: number,
    actualFormat?: DetectedFormat,
  ) {
    super(message);
    this.name = 'ExportRenderError';
    this.code = code;
    this.suggestedMaxLongEdge = suggestedMaxLongEdge;
    this.actualFormat = actualFormat;
  }
}

export function computeOutputDimensions(
  sourceWidth: number,
  sourceHeight: number,
  recipe: EditRecipe,
  maxLongEdge?: number,
): OutputDimensionPlan {
  const safe = computeSafeFrameMetrics(
    sourceWidth,
    sourceHeight,
    recipe.rotate90,
    recipe.straightenDeg,
  );
  const cropPx = computeCropPixelBounds(
    safe.safePxWidth,
    safe.safePxHeight,
    recipe.crop,
  );
  const fullInsets = computeFrameInsets(
    cropPx.width,
    cropPx.height,
    recipe.frame.type,
    recipe.frame.widthPct,
  );

  let width = fullInsets.totalWidth;
  let height = fullInsets.totalHeight;
  let photoWidth = cropPx.width;
  let photoHeight = cropPx.height;
  let frameInsets: FrameInsets = fullInsets;
  let downscaled = false;

  if (maxLongEdge && maxLongEdge > 0) {
    const longEdge = Math.max(width, height);
    if (longEdge > maxLongEdge) {
      const scale = maxLongEdge / longEdge;
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
      downscaled = true;

      if (recipe.frame.type === 'none') {
        photoWidth = width;
        photoHeight = height;
        frameInsets = {
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          totalWidth: width,
          totalHeight: height,
          fillColor: null,
        };
      } else {
        const left = Math.round(fullInsets.left * scale);
        const right = Math.round(fullInsets.right * scale);
        const top = Math.round(fullInsets.top * scale);
        const bottom = Math.round(fullInsets.bottom * scale);
        photoWidth = Math.max(1, width - left - right);
        photoHeight = Math.max(1, height - top - bottom);
        frameInsets = {
          top,
          right,
          bottom,
          left,
          totalWidth: width,
          totalHeight: height,
          fillColor: fullInsets.fillColor,
        };
      }
    }
  }

  return {
    width,
    height,
    photoWidth,
    photoHeight,
    frameInsets,
    safe,
    cropPx,
    downscaled,
  };
}

/**
 * PM-008: Only return a fallback long edge that is strictly smaller than the current long edge.
 * Returns undefined when the image is already small (<= 640px) so the UI never offers a bogus same-size downscale.
 */
export function suggestFallbackLongEdge(
  currentWidth: number,
  currentHeight: number,
): number | undefined {
  const longEdge = Math.max(currentWidth, currentHeight);
  if (longEdge <= 640) return undefined;
  if (longEdge > 4096) return 4096;
  if (longEdge > 3000) return 3000;
  if (longEdge > 2048) return 2048;
  if (longEdge > 1280) return Math.min(1280, Math.round(longEdge * 0.75));
  const candidate = Math.max(480, Math.round(longEdge * 0.75));
  return candidate < longEdge ? candidate : undefined;
}

export interface RenderCanvasParams {
  source: ImageBitmap;
  /** Full upright source dimensions (used to keep preview and export geometry 100% aligned). */
  sourceFullWidth?: number;
  sourceFullHeight?: number;
  recipe: EditRecipe;
  /** Optional explicit max long edge for preview/thumbnails/downscaled export. */
  maxLongEdge?: number;
  /** Legacy explicit dimensions override (if provided without maxLongEdge). */
  outputWidth?: number;
  outputHeight?: number;
  /** Ignore user crop (renders entire safe rotated frame, used in Crop workspace). */
  ignoreCrop?: boolean;
  /** Ignore outer frame (used in Crop workspace & filter thumbnails). */
  ignoreFrame?: boolean;
  /** Solid fill behind transparent areas (e.g. '#FFFFFF' for JPEG export). */
  fillBackground?: string;
}

/**
 * Shared pixel pipeline used by live preview, thumbnails, and full-resolution export.
 * Order follows docs/ENGINEERING.md §3:
 * ① upright decoded bitmap -> ③ geometry (90° rotate + straighten + safe frame + crop in 1 pass)
 * -> ④ base tone (brightness, temperature) -> ⑤ style (filter blend, vibrance) -> ⑥ outward frame.
 *
 * PM-006 guarantee:
 * - Always creates an alpha-capable 2D context so toggling JPEG <-> PNG on a reused canvas never turns transparent pixels black.
 * - Outer frame only paints the 4 exterior strips, leaving the photo interior alpha untouched for PNG output.
 */
export function renderRecipeToCanvas(
  canvas: HTMLCanvasElement,
  params: RenderCanvasParams,
): OutputDimensionPlan {
  const {
    source,
    recipe,
    maxLongEdge,
    ignoreCrop = false,
    ignoreFrame = false,
    fillBackground,
  } = params;

  const fullW = params.sourceFullWidth ?? source.width;
  const fullH = params.sourceFullHeight ?? source.height;

  const effectiveRecipe: EditRecipe =
    ignoreCrop || ignoreFrame
      ? {
          ...recipe,
          crop: ignoreCrop
            ? { left: 0, top: 0, width: 1, height: 1 }
            : recipe.crop,
          frame: ignoreFrame
            ? { ...recipe.frame, type: 'none' }
            : recipe.frame,
        }
      : recipe;

  const plan = computeOutputDimensions(
    fullW,
    fullH,
    effectiveRecipe,
    maxLongEdge,
  );

  const outW = plan.width;
  const outH = plan.height;
  const {
    left: padL,
    top: padT,
    right: padR,
    bottom: padB,
    fillColor: frameColor,
  } = plan.frameInsets;
  const photoW = plan.photoWidth;
  const photoH = plan.photoHeight;

  if (canvas.width !== outW || canvas.height !== outH) {
    canvas.width = outW;
    canvas.height = outH;
  }

  const needsColorPass = !isColorStageIdentity(effectiveRecipe);
  // PM-006: ALWAYS use alpha: true so preview canvases and framed PNGs never lock to opaque black.
  const ctx = canvas.getContext('2d', {
    alpha: true,
    willReadFrequently: needsColorPass,
  });
  if (!ctx) {
    throw new ExportRenderError(
      'CANVAS_ALLOCATION_FAILED',
      '无法创建渲染画布上下文，可能是图像分辨率超出了浏览器限制。',
      suggestFallbackLongEdge(outW, outH),
    );
  }

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // Always start with clean transparent canvas
  ctx.clearRect(0, 0, outW, outH);

  // Stage ⑥: Paint ONLY the 4 exterior frame strips so photo interior transparency stays intact
  if (frameColor) {
    ctx.fillStyle = frameColor;
    if (padT > 0) ctx.fillRect(0, 0, outW, padT);
    if (padB > 0) ctx.fillRect(0, padT + photoH, outW, padB);
    if (padL > 0) ctx.fillRect(0, padT, padL, photoH);
    if (padR > 0) ctx.fillRect(padL + photoW, padT, padR, photoH);
  }

  // Stage ③ Geometry: clip strictly to photo region and sample source in a single pass
  ctx.save();
  ctx.beginPath();
  ctx.rect(padL, padT, photoW, photoH);
  ctx.clip();

  if (fillBackground) {
    ctx.fillStyle = fillBackground;
    ctx.fillRect(padL, padT, photoW, photoH);
  }

  const scaleX = photoW / plan.cropPx.width;
  const scaleY = photoH / plan.cropPx.height;

  ctx.translate(
    padL + (plan.safe.safePxWidth / 2 - plan.cropPx.x0) * scaleX,
    padT + (plan.safe.safePxHeight / 2 - plan.cropPx.y0) * scaleY,
  );
  ctx.scale(scaleX, scaleY);

  const totalAngleDeg =
    effectiveRecipe.rotate90 * 90 + effectiveRecipe.straightenDeg;
  if (Math.abs(totalAngleDeg) > 1e-6) {
    ctx.rotate((totalAngleDeg * Math.PI) / 180);
  }

  // Draw bitmap mapped onto full source coordinate box so previewBitmap and full bitmap align identically
  ctx.drawImage(source, -fullW / 2, -fullH / 2, fullW, fullH);
  ctx.restore();

  // Stage ④ & ⑤ Color Grading (strictly confined to photoW x photoH, never tinting the frame)
  if (needsColorPass && photoW > 0 && photoH > 0) {
    const imgData = ctx.getImageData(padL, padT, photoW, photoH);
    applyColorGradingToBuffer(imgData.data, effectiveRecipe);
    ctx.putImageData(imgData, padL, padT);
  }

  ctx.restore();
  return plan;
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
  const canvas = document.createElement('canvas');
  try {
    const plan = renderRecipeToCanvas(canvas, {
      source: photo.bitmap,
      sourceFullWidth: photo.width,
      sourceFullHeight: photo.height,
      recipe: recipeSnapshot,
      maxLongEdge: options.maxLongEdge,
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

    // PM-008: Verify real encoded magic bytes match requested format instead of blindly relabeling MIME!
    const headBytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const actualFormat = detectFormatFromBytes(headBytes);
    const expectedFormat: DetectedFormat =
      options.format === 'image/png' ? 'png' : 'jpeg';

    if (actualFormat !== expectedFormat) {
      const actualLabel =
        actualFormat === 'unknown'
          ? '未知格式'
          : formatDisplayName(actualFormat);
      const expectedLabel = formatDisplayName(expectedFormat);
      throw new ExportRenderError(
        'FORMAT_MISMATCH',
        `浏览器编码器实际输出了 ${actualLabel} 数据，与请求的 ${expectedLabel} 格式不一致，已中止导出以避免扩展名与内容不符。`,
        undefined,
        actualFormat,
      );
    }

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
