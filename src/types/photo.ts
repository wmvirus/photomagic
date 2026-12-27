export type DetectedFormat =
  | 'jpeg'
  | 'png'
  | 'heic'
  | 'webp'
  | 'gif'
  | 'bmp'
  | 'unknown';

export type SupportedFormat = 'jpeg' | 'png' | 'heic';

export type ExifOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export type ColorProfileInfo =
  | 'srgb'
  | 'display-p3'
  | 'adobe-rgb'
  | 'rec2020'
  | 'wide-gamut'
  | 'unknown';

export type DecodeRoute = 'native-bitmap' | 'native-img' | 'libheif-wasm';

export type ExportMimeType = 'image/jpeg' | 'image/png';

export interface ImageMetadataInspection {
  exifOrientation: ExifOrientation;
  rawWidth?: number;
  rawHeight?: number;
  hasExifMetadata: boolean;
  hasGpsMetadata: boolean;
  colorProfile: ColorProfileInfo;
  colorProfileLabel: string;
  isHdrSuspected: boolean;
  isLivePhotoSuspected: boolean;
  pngHasAlphaChannel: boolean;
}

export interface SourcePhoto {
  id: string;
  file: File;
  fileName: string;
  fileSize: number;
  declaredMime: string;
  detectedFormat: DetectedFormat;
  entrySource: 'photo-library' | 'file-picker' | 'drop';
  rawWidth: number;
  rawHeight: number;
  width: number;
  height: number;
  exifOrientation: ExifOrientation;
  orientationNormalized: boolean;
  decodeRoute: DecodeRoute;
  hasAlpha: boolean;
  hasExifMetadata: boolean;
  hasGpsMetadata: boolean;
  colorProfile: ColorProfileInfo;
  colorProfileLabel: string;
  isHdrSuspected: boolean;
  isLivePhotoSuspected: boolean;
  decodeMs: number;
  bitmap: ImageBitmap;
  previewBitmap: ImageBitmap;
  createdAt: number;
}

export interface NormalizedCropRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface EditRecipe {
  version: 1;
  rotate90: 0 | 1 | 2 | 3;
  straightenDeg: number;
  /** PM-012: Stored inside EditRecipe so Undo/Redo/Reset keep auto vs manual source strictly synchronized. */
  straightenSource: 'none' | 'auto' | 'manual';
  autoExposureEv: number;
  crop: NormalizedCropRect;
  filterId: string;
  filterVersion: number;
  filterIntensity: number;
  adjustments: {
    brightness: number;
    temperature: number;
    vibrance: number;
  };
  frame: {
    type: 'none' | 'white' | 'black' | 'polaroid';
    widthPct: number;
  };
}

export function createDefaultRecipe(): EditRecipe {
  return {
    version: 1,
    rotate90: 0,
    straightenDeg: 0,
    straightenSource: 'none',
    autoExposureEv: 0,
    crop: { left: 0, top: 0, width: 1, height: 1 },
    filterId: 'original',
    filterVersion: 1,
    filterIntensity: 0,
    adjustments: {
      brightness: 0,
      temperature: 0,
      vibrance: 0,
    },
    frame: {
      type: 'none',
      widthPct: 6,
    },
  };
}

export type AutoSkipReason =
  | 'within-threshold'
  | 'low-confidence'
  | 'conflicting-lines'
  | 'out-of-range'
  | 'excessive-crop'
  | 'sloped-or-perspective'
  | 'night-scene'
  | 'backlight-or-silhouette'
  | 'highlight-clipping-risk'
  | 'analysis-error';

export interface AutoStraightenSuggestion {
  suggestedDeg: number;
  confidence: number;
  retainedAreaRatio: number;
  recommended: boolean;
  skipReason?: AutoSkipReason;
  detail: string;
}

export interface AutoExposureSuggestion {
  suggestedEv: number;
  confidence: number;
  recommended: boolean;
  skipReason?: AutoSkipReason;
  detail: string;
}

export interface AutoAnalysisResult {
  photoId: string;
  analysisVersion: number;
  status: 'pending' | 'ready' | 'failed';
  straighten: AutoStraightenSuggestion;
  exposure: AutoExposureSuggestion;
  straightenEnabled: boolean;
  exposureEnabled: boolean;
  userTookOverStraighten: boolean;
  userTookOverExposure: boolean;
  pendingSuggestionOnly: boolean;
  errorMessage?: string;
  analysisMs: number;
}

export interface ExportOptions {
  format: ExportMimeType;
  quality: number;
  jpegBackground: string;
  maxLongEdge?: number;
  filename: string;
}

export interface ConversionNotice {
  id: string;
  level: 'info' | 'warning';
  title: string;
  detail: string;
}

export interface RenderedExportArtifact {
  blob: Blob;
  filename: string;
  mimeType: ExportMimeType;
  width: number;
  height: number;
  byteSize: number;
  renderMs: number;
  downscaled: boolean;
}

export type SaveDeliveryStatus =
  | 'confirmed-saved'
  | 'handed-to-system'
  | 'handed-to-download'
  | 'blocked-same-name'
  | 'cancelled'
  | 'failed';

export interface SaveDeliveryOutcome {
  status: SaveDeliveryStatus;
  method: 'file-picker' | 'web-share' | 'download' | 'none';
  message: string;
  detail: string;
  artifact?: RenderedExportArtifact;
  errorCode?: string;
}
