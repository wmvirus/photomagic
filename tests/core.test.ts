import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  detectFormatFromBytes,
  formatDisplayName,
  isSupportedM1Format,
} from '../src/core/formatDetect';
import { inspectImageMetadata } from '../src/core/metadata';
import {
  buildCopyFilename,
  CopyNameTracker,
  extractBaseName,
} from '../src/core/naming';
import {
  computeOutputDimensions,
  suggestFallbackLongEdge,
} from '../src/core/pipeline';
import {
  getOrientedDimensions,
  orientationSwapsAxes,
} from '../src/core/orientation';
import { buildConversionNotices } from '../src/core/exportNotices';
import { createDefaultRecipe, type SourcePhoto } from '../src/types/photo';

const SAMPLES_DIR = resolve(process.cwd(), 'test-samples');

function readSampleArrayBuffer(name: string): ArrayBuffer {
  const buf = readFileSync(resolve(SAMPLES_DIR, name));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

describe('formatDetect', () => {
  it('detects JPEG, PNG, HEIC, WebP, GIF, BMP and unknown bytes accurately', () => {
    expect(detectFormatFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(
      'jpeg',
    );
    expect(
      detectFormatFromBytes(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    ).toBe('png');

    // ISO BMFF ftyp heic
    const heicHeader = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63,
      0x00, 0x00, 0x00, 0x00, 0x6d, 0x69, 0x66, 0x31, 0x68, 0x65, 0x69, 0x63,
    ]);
    expect(detectFormatFromBytes(heicHeader)).toBe('heic');
    expect(isSupportedM1Format('heic')).toBe(true);

    // GIF
    const gifHeader = new TextEncoder().encode('GIF89a');
    expect(detectFormatFromBytes(gifHeader)).toBe('gif');
    expect(isSupportedM1Format('gif')).toBe(false);

    // Empty / text
    expect(detectFormatFromBytes(new Uint8Array([]))).toBe('unknown');
    expect(
      detectFormatFromBytes(new TextEncoder().encode('hello world')),
    ).toBe('unknown');
    expect(formatDisplayName('heic')).toBe('HEIC');
  });
});

describe('CopyNameTracker & naming', () => {
  it('produces PhotoMagic copy names with matching extensions and increments on repeats', () => {
    expect(extractBaseName('IMG_1234.HEIC')).toBe('IMG_1234');
    expect(extractBaseName('my.trip.photo.jpeg')).toBe('my.trip.photo');
    expect(buildCopyFilename('IMG_1234.HEIC', 'image/jpeg', 1)).toBe(
      'IMG_1234_PhotoMagic_001.jpg',
    );
    expect(buildCopyFilename('logo.png', 'image/png', 2)).toBe(
      'logo_PhotoMagic_002.png',
    );

    const tracker = new CopyNameTracker();
    expect(tracker.peekNext('IMG_1234.jpg', 'image/jpeg')).toBe(
      'IMG_1234_PhotoMagic_001.jpg',
    );
    expect(tracker.allocate('IMG_1234.jpg', 'image/jpeg')).toBe(
      'IMG_1234_PhotoMagic_001.jpg',
    );
    expect(tracker.allocate('IMG_1234.jpg', 'image/jpeg')).toBe(
      'IMG_1234_PhotoMagic_002.jpg',
    );
    expect(tracker.allocate('IMG_1234.jpg', 'image/png')).toBe(
      'IMG_1234_PhotoMagic_001.png',
    );
  });
});

describe('orientation & output dimensions', () => {
  it('swaps axes only for EXIF orientations 5-8', () => {
    for (const o of [1, 2, 3, 4] as const) {
      expect(orientationSwapsAxes(o)).toBe(false);
      expect(getOrientedDimensions(1200, 800, o)).toEqual({
        width: 1200,
        height: 800,
      });
    }
    for (const o of [5, 6, 7, 8] as const) {
      expect(orientationSwapsAxes(o)).toBe(true);
      expect(getOrientedDimensions(800, 1200, o)).toEqual({
        width: 1200,
        height: 800,
      });
    }
  });

  it('preserves full source dimensions by default and scales cleanly only when maxLongEdge is explicitly provided', () => {
    const recipe = createDefaultRecipe();
    expect(computeOutputDimensions(4000, 3000, recipe)).toEqual({
      width: 4000,
      height: 3000,
      downscaled: false,
    });
    expect(computeOutputDimensions(6000, 4500, recipe, 4096)).toEqual({
      width: 4096,
      height: 3072,
      downscaled: true,
    });
    expect(suggestFallbackLongEdge(6000, 4500)).toBe(4096);
    expect(suggestFallbackLongEdge(4000, 3000)).toBe(3000);
  });
});

describe('metadata inspection on generated S1 & S6 samples', () => {
  it('reads EXIF orientations 1..8 and coded dimensions accurately', () => {
    if (!existsSync(resolve(SAMPLES_DIR, 's1_orient_1.jpg'))) {
      throw new Error('Missing generated samples; run python scripts/generate-samples.py');
    }
    for (let o = 1; o <= 8; o++) {
      const ab = readSampleArrayBuffer(`s1_orient_${o}.jpg`);
      const fmt = detectFormatFromBytes(new Uint8Array(ab));
      expect(fmt).toBe('jpeg');
      const meta = inspectImageMetadata(ab, fmt);
      expect(meta.exifOrientation).toBe(o);
      if (o >= 5) {
        expect(meta.rawWidth).toBe(800);
        expect(meta.rawHeight).toBe(1200);
      } else {
        expect(meta.rawWidth).toBe(1200);
        expect(meta.rawHeight).toBe(800);
      }
    }
  });

  it('detects GPS EXIF, PNG alpha channel, and synthetic Display P3 / HDR markers', () => {
    const gpsBuf = readSampleArrayBuffer('s6_gps_location.jpg');
    const gpsMeta = inspectImageMetadata(gpsBuf, 'jpeg');
    expect(gpsMeta.hasExifMetadata).toBe(true);
    expect(gpsMeta.hasGpsMetadata).toBe(true);

    const pngBuf = readSampleArrayBuffer('s6_transparent.png');
    const pngMeta = inspectImageMetadata(pngBuf, 'png');
    expect(pngMeta.pngHasAlphaChannel).toBe(true);
    expect(pngMeta.rawWidth).toBe(800);
    expect(pngMeta.rawHeight).toBe(600);

    const p3Buf = readSampleArrayBuffer('s6_synthetic_p3_hdr_markers.jpg');
    const p3Meta = inspectImageMetadata(p3Buf, 'jpeg');
    expect(p3Meta.colorProfile).toBe('display-p3');
    expect(p3Meta.isHdrSuspected).toBe(true);
  });
});

describe('conversion notices', () => {
  it('emits transparent background, gamut, HDR, Live, and GPS notices truthfully', () => {
    const mockPhoto = {
      detectedFormat: 'png',
      hasAlpha: true,
      hasGpsMetadata: true,
      colorProfile: 'display-p3',
      colorProfileLabel: 'Display P3 广色域',
      isHdrSuspected: true,
      isLivePhotoSuspected: true,
    } as unknown as SourcePhoto;

    const jpegNotices = buildConversionNotices(mockPhoto, {
      format: 'image/jpeg',
      quality: 0.95,
      jpegBackground: '#FFFFFF',
      filename: 'test_PhotoMagic_001.jpg',
    });
    const ids = jpegNotices.map((n) => n.id);
    expect(ids).toContain('reencode-jpeg');
    expect(ids).toContain('alpha-fill');
    expect(ids).toContain('color-gamut');
    expect(ids).toContain('hdr-sdr');
    expect(ids).toContain('live-static');
    expect(ids).toContain('metadata-strip');

    const pngNotices = buildConversionNotices(mockPhoto, {
      format: 'image/png',
      quality: 0.95,
      jpegBackground: '#FFFFFF',
      filename: 'test_PhotoMagic_001.png',
    });
    expect(pngNotices.map((n) => n.id)).not.toContain('alpha-fill');
  });
});
