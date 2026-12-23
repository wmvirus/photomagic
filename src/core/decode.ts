import type {
  DecodeRoute,
  ExifOrientation,
  SourcePhoto,
} from '../types/photo';
import {
  detectFormatFromBytes,
  formatDisplayName,
  isSupportedM1Format,
} from './formatDetect';
import { inspectImageMetadata } from './metadata';
import {
  normalizeBitmapOrientation,
  orientationSwapsAxes,
} from './orientation';

export type DecodeErrorCode =
  | 'EMPTY_FILE'
  | 'UNSUPPORTED_FORMAT'
  | 'CORRUPT_IMAGE'
  | 'HEIC_DECODE_FAILED'
  | 'ABORTED'
  | 'MEMORY_ERROR';

export class PhotoDecodeError extends Error {
  readonly code: DecodeErrorCode;
  readonly title: string;
  readonly suggestion: string;

  constructor(
    code: DecodeErrorCode,
    title: string,
    message: string,
    suggestion: string,
  ) {
    super(message);
    this.name = 'PhotoDecodeError';
    this.code = code;
    this.title = title;
    this.suggestion = suggestion;
  }
}

let photoSeqCounter = 0;
function createPhotoId(): string {
  photoSeqCounter += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pm_${photoSeqCounter}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `pm_${photoSeqCounter}_${Date.now().toString(36)}`;
}

// Cached probe result: whether createImageBitmap(blob) auto-applies EXIF orientation.
let cachedBrowserAutoOrients: boolean | null = null;

// Minimal valid 2x1 JPEG with EXIF Orientation=6 (90° CW -> should decode as 1x2 when auto-oriented).
const PROBE_ORIENT6_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/' +
  '2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0' +
  'Hyc5PTgyPC4zNDL/wAALCAABAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAA' +
  'AAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

async function detectBrowserAutoExifOrientation(): Promise<boolean> {
  if (cachedBrowserAutoOrients !== null) {
    return cachedBrowserAutoOrients;
  }
  try {
    const binary = atob(PROBE_ORIENT6_JPEG_BASE64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: 'image/jpeg' });
    const bmp = await createImageBitmap(blob);
    const autoOriented = bmp.width === 1 && bmp.height === 2;
    bmp.close();
    cachedBrowserAutoOrients = autoOriented;
    return autoOriented;
  } catch {
    cachedBrowserAutoOrients = true;
    return true;
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new PhotoDecodeError(
      'ABORTED',
      '已取消读取',
      '已取消当前照片的读取。',
      '原有照片（如有）未受影响。',
    );
  }
}

async function decodeViaHtmlImage(file: File): Promise<ImageBitmap> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('HTMLImageElement 解码失败'));
      el.src = url;
    });
    if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      throw new Error('图像尺寸无效');
    }
    return await createImageBitmap(img);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeNative(
  file: File,
): Promise<{ bitmap: ImageBitmap; route: DecodeRoute }> {
  try {
    const bitmap = await createImageBitmap(file, {
      imageOrientation: 'from-image',
    });
    if (bitmap.width > 0 && bitmap.height > 0) {
      return { bitmap, route: 'native-bitmap' };
    }
    bitmap.close();
  } catch {
    // Fall back to default createImageBitmap / HTMLImageElement
  }

  try {
    const bitmap = await createImageBitmap(file);
    if (bitmap.width > 0 && bitmap.height > 0) {
      return { bitmap, route: 'native-bitmap' };
    }
    bitmap.close();
  } catch {
    // Fall back to HTMLImageElement
  }

  const bitmap = await decodeViaHtmlImage(file);
  return { bitmap, route: 'native-img' };
}

interface LibheifImageHandle {
  get_width(): number;
  get_height(): number;
  display(
    imageData: ImageData,
    callback: (displayData: ImageData | null) => void,
  ): void;
  free?(): void;
}

interface LibheifModule {
  HeifDecoder: new () => {
    decode(buffer: Uint8Array): LibheifImageHandle[];
  };
}

let cachedLibheifPromise: Promise<LibheifModule> | null = null;

async function loadLibheif(): Promise<LibheifModule> {
  if (!cachedLibheifPromise) {
    cachedLibheifPromise = import('libheif-js/libheif-wasm/libheif-bundle.mjs')
      .then((mod) => {
        const factory = (mod as unknown as { default: () => LibheifModule }).default;
        return typeof factory === 'function' ? factory() : (factory as LibheifModule);
      })
      .catch((err) => {
        cachedLibheifPromise = null;
        throw err;
      });
  }
  return cachedLibheifPromise;
}

async function decodeHeicWithLibheif(
  buffer: ArrayBuffer,
  signal?: AbortSignal,
): Promise<ImageBitmap> {
  const libheif = await loadLibheif();
  throwIfAborted(signal);

  const decoder = new libheif.HeifDecoder();
  const images = decoder.decode(new Uint8Array(buffer));
  if (!images || images.length === 0) {
    throw new Error('HEIC 文件中未找到可解码的主图像');
  }

  const primary = images[0];
  try {
    const width = primary.get_width();
    const height = primary.get_height();
    if (width <= 0 || height <= 0) {
      throw new Error('HEIC 图像尺寸无效');
    }

    const rgba = new Uint8ClampedArray(width * height * 4);
    const imageData = new ImageData(rgba, width, height);

    await new Promise<void>((resolve, reject) => {
      primary.display(imageData, (displayData) => {
        if (!displayData) {
          reject(new Error('libheif 解码像素失败'));
          return;
        }
        resolve();
      });
    });

    throwIfAborted(signal);
    return await createImageBitmap(imageData);
  } finally {
    try {
      primary.free?.();
    } catch {
      // Ignore cleanup errors
    }
  }
}

function detectActualAlpha(bitmap: ImageBitmap): boolean {
  // Check up to 512px max edge to detect real transparency fast without huge allocations.
  const maxEdge = 512;
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return true;

  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  canvas.width = 0;
  canvas.height = 0;

  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 250) {
      return true;
    }
  }
  return false;
}

const PREVIEW_MAX_LONG_EDGE = 1600;

async function buildPreviewBitmap(source: ImageBitmap): Promise<ImageBitmap> {
  const longEdge = Math.max(source.width, source.height);
  if (longEdge <= PREVIEW_MAX_LONG_EDGE) {
    return createImageBitmap(source);
  }
  const scale = PREVIEW_MAX_LONG_EDGE / longEdge;
  const targetW = Math.max(1, Math.round(source.width * scale));
  const targetH = Math.max(1, Math.round(source.height * scale));
  return createImageBitmap(source, {
    resizeWidth: targetW,
    resizeHeight: targetH,
    resizeQuality: 'high',
  });
}

export async function decodePhotoFile(
  file: File,
  entrySource: SourcePhoto['entrySource'],
  signal?: AbortSignal,
): Promise<SourcePhoto> {
  const t0 = performance.now();
  throwIfAborted(signal);

  if (!file || file.size === 0) {
    throw new PhotoDecodeError(
      'EMPTY_FILE',
      '文件为空',
      `「${file?.name || '未命名文件'}」大小为 0 字节，没有图像数据。`,
      '请换一张有效照片，或重新从相册选取。',
    );
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    throw new PhotoDecodeError(
      'CORRUPT_IMAGE',
      '无法读取文件',
      `无法读取「${file.name}」的文件内容。`,
      '请检查文件是否仍存在于设备中，或换一张照片重试。',
    );
  }

  throwIfAborted(signal);

  const bytes = new Uint8Array(buffer);
  const detectedFormat = detectFormatFromBytes(bytes);

  if (!isSupportedM1Format(detectedFormat)) {
    const label =
      detectedFormat === 'unknown'
        ? '未识别的文件格式'
        : `${formatDisplayName(detectedFormat)} 格式`;
    throw new PhotoDecodeError(
      'UNSUPPORTED_FORMAT',
      '暂不支持此文件格式',
      `「${file.name}」检测为 ${label}，当前版本支持 JPEG、HEIC 与 PNG 照片。`,
      '请换一张照片，或先在相册/文件中选择 JPEG、HEIC 或 PNG 副本。',
    );
  }

  const meta = inspectImageMetadata(buffer, detectedFormat);

  let decodedBitmap: ImageBitmap;
  let decodeRoute: DecodeRoute;

  if (detectedFormat === 'heic') {
    try {
      const native = await decodeNative(file);
      decodedBitmap = native.bitmap;
      decodeRoute = native.route;
    } catch {
      throwIfAborted(signal);
      try {
        decodedBitmap = await decodeHeicWithLibheif(buffer, signal);
        decodeRoute = 'libheif-wasm';
      } catch (heicErr) {
        if (heicErr instanceof PhotoDecodeError) throw heicErr;
        throw new PhotoDecodeError(
          'HEIC_DECODE_FAILED',
          '这张 HEIC 照片暂时无法解码',
          `本地解码「${file.name}」失败（可能包含不受支持的编码变体或文件已损坏）。`,
          '请换一张照片，或在 iPhone 相册中通过「选择照片」以 JPEG 副本导入。',
        );
      }
    }
  } else {
    try {
      const native = await decodeNative(file);
      decodedBitmap = native.bitmap;
      decodeRoute = native.route;
    } catch {
      throw new PhotoDecodeError(
        'CORRUPT_IMAGE',
        '照片文件已损坏或无法解析',
        `「${file.name}」声明为 ${formatDisplayName(detectedFormat)}，但无法完成像素解码。`,
        '请确认原文件完整，或换一张照片重试。',
      );
    }
  }

  throwIfAborted(signal);

  // Determine whether EXIF orientation still needs to be normalized.
  // libheif already applies HEIF container transforms (irot/imir).
  let finalBitmap = decodedBitmap;
  let orientationNormalized = true;
  const exifOrientation: ExifOrientation = meta.exifOrientation;

  if (decodeRoute !== 'libheif-wasm' && exifOrientation !== 1) {
    const browserAutoOrients = await detectBrowserAutoExifOrientation();
    throwIfAborted(signal);

    // Double-check against coded JPEG SOF dimensions when axes swap and image is non-square.
    let needsManualNormalize = !browserAutoOrients;
    if (
      orientationSwapsAxes(exifOrientation) &&
      meta.rawWidth &&
      meta.rawHeight &&
      meta.rawWidth !== meta.rawHeight
    ) {
      const alreadySwapped =
        decodedBitmap.width === meta.rawHeight &&
        decodedBitmap.height === meta.rawWidth;
      const stillRaw =
        decodedBitmap.width === meta.rawWidth &&
        decodedBitmap.height === meta.rawHeight;
      if (alreadySwapped) {
        needsManualNormalize = false;
      } else if (stillRaw) {
        needsManualNormalize = true;
      }
    }

    if (needsManualNormalize) {
      try {
        finalBitmap = await normalizeBitmapOrientation(
          decodedBitmap,
          exifOrientation,
        );
      } finally {
        if (finalBitmap !== decodedBitmap) {
          decodedBitmap.close();
        }
      }
    }
    orientationNormalized = true;
  }

  throwIfAborted(signal);

  let hasAlpha = false;
  if (detectedFormat === 'png' && meta.pngHasAlphaChannel) {
    hasAlpha = detectActualAlpha(finalBitmap);
  }

  let previewBitmap: ImageBitmap;
  try {
    previewBitmap = await buildPreviewBitmap(finalBitmap);
  } catch {
    finalBitmap.close();
    throw new PhotoDecodeError(
      'MEMORY_ERROR',
      '照片尺寸过大，预览生成失败',
      `「${file.name}」（${finalBitmap.width} × ${finalBitmap.height}）超出当前设备可用内存。`,
      '请关闭其他标签页后重试，或选择较小尺寸的副本。',
    );
  }

  if (signal?.aborted) {
    finalBitmap.close();
    previewBitmap.close();
    throwIfAborted(signal);
  }

  const decodeMs = Math.round(performance.now() - t0);

  return {
    id: createPhotoId(),
    file,
    fileName: file.name || '未命名照片',
    fileSize: file.size,
    declaredMime: file.type || '(未提供)',
    detectedFormat,
    entrySource,
    rawWidth: meta.rawWidth ?? finalBitmap.width,
    rawHeight: meta.rawHeight ?? finalBitmap.height,
    width: finalBitmap.width,
    height: finalBitmap.height,
    exifOrientation,
    orientationNormalized,
    decodeRoute,
    hasAlpha,
    hasExifMetadata: meta.hasExifMetadata,
    hasGpsMetadata: meta.hasGpsMetadata,
    colorProfile: meta.colorProfile,
    colorProfileLabel: meta.colorProfileLabel,
    isHdrSuspected: meta.isHdrSuspected,
    isLivePhotoSuspected: meta.isLivePhotoSuspected,
    decodeMs,
    bitmap: finalBitmap,
    previewBitmap,
    createdAt: Date.now(),
  };
}

export function disposeSourcePhoto(photo: SourcePhoto | null): void {
  if (!photo) return;
  try {
    photo.bitmap.close();
  } catch {
    // Ignore already closed
  }
  try {
    photo.previewBitmap.close();
  } catch {
    // Ignore already closed
  }
}
