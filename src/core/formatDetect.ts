import type { DetectedFormat } from '../types/photo';

const HEIC_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
]);

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  const end = Math.min(bytes.length, start + length);
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  if (offset + 4 > bytes.length) return 0;
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

export function detectFormatFromBytes(bytes: Uint8Array): DetectedFormat {
  if (bytes.length < 4) {
    return 'unknown';
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }

  // ISO BMFF / HEIC / HEIF: ....ftyp<brand>
  if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp') {
    const boxSize = Math.min(readUint32BE(bytes, 0) || bytes.length, bytes.length);
    const majorBrand = readAscii(bytes, 8, 4).toLowerCase();
    if (HEIC_BRANDS.has(majorBrand)) {
      return 'heic';
    }
    for (let pos = 16; pos + 4 <= boxSize; pos += 4) {
      const brand = readAscii(bytes, pos, 4).toLowerCase();
      if (HEIC_BRANDS.has(brand)) {
        return 'heic';
      }
    }
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    readAscii(bytes, 0, 4) === 'RIFF' &&
    readAscii(bytes, 8, 4) === 'WEBP'
  ) {
    return 'webp';
  }

  // GIF: GIF87a or GIF89a
  if (bytes.length >= 6) {
    const sig = readAscii(bytes, 0, 6);
    if (sig === 'GIF87a' || sig === 'GIF89a') {
      return 'gif';
    }
  }

  // BMP: BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'bmp';
  }

  return 'unknown';
}

export function formatDisplayName(format: DetectedFormat): string {
  switch (format) {
    case 'jpeg':
      return 'JPEG';
    case 'png':
      return 'PNG';
    case 'heic':
      return 'HEIC';
    case 'webp':
      return 'WebP';
    case 'gif':
      return 'GIF';
    case 'bmp':
      return 'BMP';
    default:
      return '未知格式';
  }
}

export function isSupportedM1Format(format: DetectedFormat): boolean {
  return format === 'jpeg' || format === 'png' || format === 'heic';
}
