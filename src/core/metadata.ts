import type {
  ColorProfileInfo,
  DetectedFormat,
  ExifOrientation,
  ImageMetadataInspection,
} from '../types/photo';

function readAscii(view: DataView, offset: number, length: number): string {
  const max = Math.min(view.byteLength, offset + length);
  let out = '';
  for (let i = offset; i < max; i++) {
    out += String.fromCharCode(view.getUint8(i));
  }
  return out;
}

function classifyColorProfileString(text: string): {
  profile: ColorProfileInfo;
  label: string;
} | null {
  const lower = text.toLowerCase();
  if (lower.includes('display p3') || lower.includes('apple p3') || lower.includes('dci-p3')) {
    return { profile: 'display-p3', label: 'Display P3 广色域' };
  }
  if (lower.includes('rec. 2020') || lower.includes('bt.2020') || lower.includes('2020')) {
    return { profile: 'rec2020', label: 'BT.2020 广色域' };
  }
  if (lower.includes('adobe rgb')) {
    return { profile: 'adobe-rgb', label: 'Adobe RGB 广色域' };
  }
  if (lower.includes('srgb')) {
    return { profile: 'srgb', label: 'sRGB' };
  }
  return null;
}

interface TiffParseResult {
  orientation?: ExifOrientation;
  hasGps: boolean;
  exifColorSpace?: number;
}

export function parseTiffExif(view: DataView, tiffStart: number): TiffParseResult {
  const result: TiffParseResult = { hasGps: false };
  if (tiffStart + 8 > view.byteLength) {
    return result;
  }

  const byteOrder = readAscii(view, tiffStart, 2);
  let littleEndian: boolean;
  if (byteOrder === 'II') {
    littleEndian = true;
  } else if (byteOrder === 'MM') {
    littleEndian = false;
  } else {
    return result;
  }

  if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) {
    return result;
  }

  const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
  const ifd0Pos = tiffStart + firstIfdOffset;
  if (ifd0Pos + 2 > view.byteLength) {
    return result;
  }

  const entryCount = view.getUint16(ifd0Pos, littleEndian);
  let exifSubIfdOffset = 0;

  for (let i = 0; i < entryCount; i++) {
    const entryPos = ifd0Pos + 2 + i * 12;
    if (entryPos + 12 > view.byteLength) break;

    const tag = view.getUint16(entryPos, littleEndian);
    const type = view.getUint16(entryPos + 2, littleEndian);
    const count = view.getUint32(entryPos + 4, littleEndian);

    if (tag === 0x0112 && type === 3 && count >= 1) {
      const value = view.getUint16(entryPos + 8, littleEndian);
      if (value >= 1 && value <= 8) {
        result.orientation = value as ExifOrientation;
      }
    } else if (tag === 0x8825) {
      result.hasGps = true;
    } else if (tag === 0x8769 && (type === 4 || type === 3)) {
      exifSubIfdOffset = view.getUint32(entryPos + 8, littleEndian);
    }
  }

  if (exifSubIfdOffset > 0) {
    const subPos = tiffStart + exifSubIfdOffset;
    if (subPos + 2 <= view.byteLength) {
      const subCount = view.getUint16(subPos, littleEndian);
      for (let i = 0; i < subCount; i++) {
        const entryPos = subPos + 2 + i * 12;
        if (entryPos + 12 > view.byteLength) break;
        const tag = view.getUint16(entryPos, littleEndian);
        const type = view.getUint16(entryPos + 2, littleEndian);
        if (tag === 0xa001 && type === 3) {
          result.exifColorSpace = view.getUint16(entryPos + 8, littleEndian);
        }
      }
    }
  }

  return result;
}

function inspectJpeg(view: DataView, result: ImageMetadataInspection): void {
  let offset = 2;
  const len = view.byteLength;

  while (offset + 4 <= len) {
    if (view.getUint8(offset) !== 0xff) {
      offset += 1;
      continue;
    }

    // Skip fill 0xFF bytes
    while (offset < len && view.getUint8(offset) === 0xff) {
      offset += 1;
    }
    if (offset >= len) break;

    const marker = view.getUint8(offset);
    offset += 1;

    // Standalone markers
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    // End of image or Start of scan
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }

    if (offset + 2 > len) break;
    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || offset + segmentLength > len) {
      break;
    }

    const dataStart = offset + 2;
    const dataLen = segmentLength - 2;

    // SOF0 / SOF1 / SOF2: coded dimensions
    if (
      (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) &&
      dataLen >= 5 &&
      result.rawWidth === undefined
    ) {
      result.rawHeight = view.getUint16(dataStart + 1, false);
      result.rawWidth = view.getUint16(dataStart + 3, false);
    } else if (marker === 0xe1) {
      // APP1: EXIF or XMP
      if (dataLen >= 6 && readAscii(view, dataStart, 6) === 'Exif\0\0') {
        result.hasExifMetadata = true;
        const tiff = parseTiffExif(view, dataStart + 6);
        if (tiff.orientation) {
          result.exifOrientation = tiff.orientation;
        }
        if (tiff.hasGps) {
          result.hasGpsMetadata = true;
        }
        if (result.colorProfile === 'unknown' && tiff.exifColorSpace === 1) {
          result.colorProfile = 'srgb';
          result.colorProfileLabel = 'sRGB';
        }
      } else if (
        dataLen >= 29 &&
        readAscii(view, dataStart, 29) === 'http://ns.adobe.com/xap/1.0/\0'
      ) {
        const xmpText = readAscii(view, dataStart + 29, Math.min(dataLen - 29, 8192));
        const lower = xmpText.toLowerCase();
        if (
          lower.includes('hdrgm:') ||
          lower.includes('hdrgainmap') ||
          lower.includes('gainmap')
        ) {
          result.isHdrSuspected = true;
        }
        if (
          lower.includes('contentidentifier') ||
          lower.includes('microvideo') ||
          lower.includes('motionphoto')
        ) {
          result.isLivePhotoSuspected = true;
        }
      }
    } else if (marker === 0xe2) {
      // APP2: ICC_PROFILE or MPF
      if (dataLen > 14 && readAscii(view, dataStart, 12) === 'ICC_PROFILE\0') {
        const iccSample = readAscii(view, dataStart + 14, Math.min(dataLen - 14, 4096));
        const classified = classifyColorProfileString(iccSample);
        if (classified) {
          result.colorProfile = classified.profile;
          result.colorProfileLabel = classified.label;
        }
      }
    }

    offset += segmentLength;
  }
}

function inspectPng(view: DataView, result: ImageMetadataInspection): void {
  let offset = 8;
  const len = view.byteLength;

  while (offset + 12 <= len) {
    const chunkLen = view.getUint32(offset, false);
    const chunkType = readAscii(view, offset + 4, 4);
    const dataStart = offset + 8;

    if (dataStart + chunkLen + 4 > len) break;

    if (chunkType === 'IHDR' && chunkLen >= 13) {
      result.rawWidth = view.getUint32(dataStart, false);
      result.rawHeight = view.getUint32(dataStart + 4, false);
      const colorType = view.getUint8(dataStart + 9);
      if (colorType === 4 || colorType === 6) {
        result.pngHasAlphaChannel = true;
      }
    } else if (chunkType === 'tRNS') {
      result.pngHasAlphaChannel = true;
    } else if (chunkType === 'sRGB') {
      result.colorProfile = 'srgb';
      result.colorProfileLabel = 'sRGB';
    } else if (chunkType === 'iCCP' && chunkLen > 2) {
      const nameRaw = readAscii(view, dataStart, Math.min(chunkLen, 80));
      const nullIdx = nameRaw.indexOf('\0');
      const name = nullIdx >= 0 ? nameRaw.slice(0, nullIdx) : nameRaw;
      const classified = classifyColorProfileString(name);
      if (classified) {
        result.colorProfile = classified.profile;
        result.colorProfileLabel = classified.label;
      }
    } else if (chunkType === 'cICP' && chunkLen >= 4) {
      const primaries = view.getUint8(dataStart);
      const transfer = view.getUint8(dataStart + 1);
      if (primaries === 12) {
        result.colorProfile = 'display-p3';
        result.colorProfileLabel = 'Display P3 广色域';
      } else if (primaries === 9) {
        result.colorProfile = 'rec2020';
        result.colorProfileLabel = 'BT.2020 广色域';
      } else if (primaries === 1) {
        result.colorProfile = 'srgb';
        result.colorProfileLabel = 'sRGB';
      }
      if (transfer === 16 || transfer === 18) {
        result.isHdrSuspected = true;
      }
    } else if (chunkType === 'eXIf' && chunkLen >= 8) {
      result.hasExifMetadata = true;
      const tiff = parseTiffExif(view, dataStart);
      if (tiff.orientation) {
        result.exifOrientation = tiff.orientation;
      }
      if (tiff.hasGps) {
        result.hasGpsMetadata = true;
      }
    } else if (chunkType === 'IEND') {
      break;
    }

    offset = dataStart + chunkLen + 4;
  }
}

function inspectHeic(view: DataView, result: ImageMetadataInspection): void {
  // Scan ISO BMFF metadata area (head up to 256KB) for colr, auxC, and Apple Live Photo / HDR markers.
  const scanLimit = Math.min(view.byteLength, 262144);
  const bytes = new Uint8Array(view.buffer, view.byteOffset, scanLimit);
  let ascii = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : ' ';
  }

  const lower = ascii.toLowerCase();
  if (lower.includes('hdrgainmap') || lower.includes('aux:hdrgainmap')) {
    result.isHdrSuspected = true;
  }
  if (
    lower.includes('content.identifier') ||
    lower.includes('live-photo') ||
    lower.includes('still-image-time')
  ) {
    result.isLivePhotoSuspected = true;
  }

  const classified = classifyColorProfileString(ascii);
  if (classified) {
    result.colorProfile = classified.profile;
    result.colorProfileLabel = classified.label;
  }

  // Also check binary 'colr' + 'nclx' boxes for primaries & transfer characteristics
  for (let i = 0; i + 16 < scanLimit; i++) {
    if (
      bytes[i] === 0x63 && // c
      bytes[i + 1] === 0x6f && // o
      bytes[i + 2] === 0x6c && // l
      bytes[i + 3] === 0x72 && // r
      bytes[i + 4] === 0x6e && // n
      bytes[i + 5] === 0x63 && // c
      bytes[i + 6] === 0x6c && // l
      bytes[i + 7] === 0x78 // x
    ) {
      const primaries = view.getUint16(i + 8, false);
      const transfer = view.getUint16(i + 10, false);
      if (primaries === 12) {
        result.colorProfile = 'display-p3';
        result.colorProfileLabel = 'Display P3 广色域';
      } else if (primaries === 9) {
        result.colorProfile = 'rec2020';
        result.colorProfileLabel = 'BT.2020 广色域';
      } else if (primaries === 1 && result.colorProfile === 'unknown') {
        result.colorProfile = 'srgb';
        result.colorProfileLabel = 'sRGB';
      }
      if (transfer === 16 || transfer === 18) {
        result.isHdrSuspected = true;
      }
      break;
    }
  }

  // Check for embedded EXIF header inside HEIC metadata
  for (let i = 0; i + 16 < scanLimit; i++) {
    if (
      bytes[i] === 0x45 && // E
      bytes[i + 1] === 0x78 && // x
      bytes[i + 2] === 0x69 && // i
      bytes[i + 3] === 0x66 && // f
      bytes[i + 4] === 0x00 &&
      bytes[i + 5] === 0x00
    ) {
      result.hasExifMetadata = true;
      const tiff = parseTiffExif(view, i + 6);
      if (tiff.orientation) {
        result.exifOrientation = tiff.orientation;
      }
      if (tiff.hasGps) {
        result.hasGpsMetadata = true;
      }
      break;
    }
  }
}

export function inspectImageMetadata(
  buffer: ArrayBuffer,
  format: DetectedFormat,
): ImageMetadataInspection {
  const result: ImageMetadataInspection = {
    exifOrientation: 1,
    hasExifMetadata: false,
    hasGpsMetadata: false,
    colorProfile: 'unknown',
    colorProfileLabel: '未标明（按浏览器解码结果处理）',
    isHdrSuspected: false,
    isLivePhotoSuspected: false,
    pngHasAlphaChannel: false,
  };

  if (buffer.byteLength < 8) {
    return result;
  }

  const view = new DataView(buffer);
  if (format === 'jpeg') {
    inspectJpeg(view, result);
  } else if (format === 'png') {
    inspectPng(view, result);
  } else if (format === 'heic') {
    inspectHeic(view, result);
  }

  return result;
}
