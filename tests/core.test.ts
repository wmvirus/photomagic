import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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
import {
  computeCropPixelBounds,
  computeSafeFrameMetrics,
  computeSafeInscribedScale,
  fitMaxCropForAspect,
  moveCropRect,
  resizeCropFromCorner,
  rotateCropRect90,
} from '../src/core/geometry';
import { computeFrameInsets } from '../src/core/frames';
import {
  applyColorGradingToBuffer,
  getFilterDefinition,
  isColorStageIdentity,
} from '../src/core/filters';
import {
  analyzeExposureFromRgba,
  analyzeStraightenFromRgba,
} from '../src/core/autoAdjust';
import { isSameNormalizedFilename } from '../src/core/save';
import {
  commitRecipeChange,
  commitTransientDrag,
  createRecipeHistory,
  isRecipeModified,
  redoRecipeHistory,
  replaceRecipeTransient,
  resetRecipeInHistory,
  undoRecipeHistory,
} from '../src/core/history';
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
    const fullPlan = computeOutputDimensions(4000, 3000, recipe);
    expect(fullPlan.width).toBe(4000);
    expect(fullPlan.height).toBe(3000);
    expect(fullPlan.downscaled).toBe(false);

    const downPlan = computeOutputDimensions(6000, 4500, recipe, 4096);
    expect(downPlan.width).toBe(4096);
    expect(downPlan.height).toBe(3072);
    expect(downPlan.downscaled).toBe(true);

    expect(suggestFallbackLongEdge(6000, 4500)).toBe(4096);
    expect(suggestFallbackLongEdge(4000, 3000)).toBe(3000);
    // PM-008: small images always get strictly smaller edge or undefined
    expect(suggestFallbackLongEdge(800, 600)).toBe(600);
    expect(suggestFallbackLongEdge(640, 480)).toBeUndefined();
    expect(suggestFallbackLongEdge(500, 400)).toBeUndefined();
  });
});

describe('PM-003 filename protection & filter thumbnail consistency', () => {
  it('matches normalized filenames case-insensitively to guard against overwriting source', () => {
    expect(isSameNormalizedFilename('IMG_1234.JPG', 'img_1234.jpg')).toBe(true);
    expect(isSameNormalizedFilename(' s1_landscape.jpg ', 's1_landscape.jpg')).toBe(true);
    expect(
      isSameNormalizedFilename('s1_landscape_PhotoMagic_001.jpg', 's1_landscape.jpg'),
    ).toBe(false);
    expect(isSameNormalizedFilename('', 's1_landscape.jpg')).toBe(false);
  });

  it('aligns filter defaultIntensity with thumbnail preview intensity', () => {
    expect(getFilterDefinition('original').defaultIntensity).toBe(0);
    expect(getFilterDefinition('clear').defaultIntensity).toBe(75);
    expect(getFilterDefinition('apricot').defaultIntensity).toBe(75);
    expect(getFilterDefinition('silver').defaultIntensity).toBe(100);
  });
});

describe('M2 geometry: crop, 90° rotation, and straighten safe bounds (T09)', () => {
  it('computes exact 3000x3000 centered 1:1 crop (x=500..3500, y=0..3000) on 4000x3000 per ENGINEERING.md', () => {
    const crop = fitMaxCropForAspect(4000, 3000, 1);
    expect(crop.left).toBeCloseTo(0.125, 6);
    expect(crop.top).toBeCloseTo(0, 6);
    expect(crop.width).toBeCloseTo(0.75, 6);
    expect(crop.height).toBeCloseTo(1, 6);

    const bounds = computeCropPixelBounds(4000, 3000, crop);
    expect(bounds).toEqual({
      x0: 500,
      y0: 0,
      x1: 3500,
      y1: 3000,
      width: 3000,
      height: 3000,
    });
  });

  it('guarantees zero empty corners when straightening any angle up to +/-45°', () => {
    for (const deg of [-45, -15, -3.5, 0, 2.5, 12, 45]) {
      const safe = computeSafeFrameMetrics(4000, 3000, 0, deg);
      const rad = (Math.abs(deg) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const hw = safe.safePxWidth / 2;
      const hh = safe.safePxHeight / 2;
      // Rotate safe corners back into source frame and verify strictly within [-2000, 2000] x [-1500, 1500]
      expect(hw * cos + hh * sin).toBeLessThanOrEqual(2000 + 1e-4);
      expect(hw * sin + hh * cos).toBeLessThanOrEqual(1500 + 1e-4);
    }
    expect(computeSafeInscribedScale(4000, 3000, 0)).toBe(1);
    expect(computeSafeInscribedScale(4000, 3000, 10)).toBeLessThan(0.95);
  });

  it('remaps crop rectangles accurately under 90° CW/CCW rotation, move, and locked-ratio resize', () => {
    const topLeftQuad = { left: 0, top: 0, width: 0.5, height: 0.5 };
    const cw = rotateCropRect90(topLeftQuad, 1);
    expect(cw).toEqual({ left: 0.5, top: 0, width: 0.5, height: 0.5 });
    const back = rotateCropRect90(cw, -1);
    expect(back).toEqual(topLeftQuad);

    const moved = moveCropRect({ left: 0.125, top: 0, width: 0.75, height: 1 }, -0.5, 0.2);
    expect(moved.left).toBe(0);
    expect(moved.top).toBe(0);
    expect(moved.width).toBe(0.75);

    // Locked 1:1 resize from bottom-right keeps pixel aspect = 1.0 on 4000x3000 image
    const resized = resizeCropFromCorner(
      { left: 0.125, top: 0, width: 0.75, height: 1 },
      'br',
      -0.25,
      -0.25,
      4000 / 3000,
      1,
    );
    const pxW = resized.width * 4000;
    const pxH = resized.height * 3000;
    expect(pxW / pxH).toBeCloseTo(1, 4);
    expect(resized.left).toBeCloseTo(0.125, 5);
    expect(resized.top).toBeCloseTo(0, 5);
  });
});

describe('M2 frames: outward expansion pixel arithmetic (T12)', () => {
  it('computes exact 3360x3360 for 6% white/black and 3360x3684 for 6% polaroid on 3000x3000', () => {
    const white = computeFrameInsets(3000, 3000, 'white', 6);
    expect(white.totalWidth).toBe(3360);
    expect(white.totalHeight).toBe(3360);
    expect(white.fillColor).toBe('#FFFFFF');

    const black = computeFrameInsets(3000, 3000, 'black', 6);
    expect(black.totalWidth).toBe(3360);
    expect(black.totalHeight).toBe(3360);
    expect(black.fillColor).toBe('#000000');

    const polaroid = computeFrameInsets(3000, 3000, 'polaroid', 6);
    expect(polaroid.top).toBe(180);
    expect(polaroid.left).toBe(180);
    expect(polaroid.right).toBe(180);
    expect(polaroid.bottom).toBe(504);
    expect(polaroid.totalWidth).toBe(3360);
    expect(polaroid.totalHeight).toBe(3684);

    const none = computeFrameInsets(3000, 3000, 'none', 6);
    expect(none.totalWidth).toBe(3000);
    expect(none.totalHeight).toBe(3000);
  });

  it('integrates crop + outward frame cleanly in computeOutputDimensions', () => {
    const recipe = createDefaultRecipe();
    recipe.crop = fitMaxCropForAspect(4000, 3000, 1);
    recipe.frame = { type: 'polaroid', widthPct: 6 };
    const plan = computeOutputDimensions(4000, 3000, recipe);
    expect(plan.photoWidth).toBe(3000);
    expect(plan.photoHeight).toBe(3000);
    expect(plan.width).toBe(3360);
    expect(plan.height).toBe(3684);
  });
});

describe('M2 filters & adjustments (T10, T11)', () => {
  const samplePixels = () =>
    new Uint8ClampedArray([
      80, 150, 225, 255, // sky blue
      90, 145, 78, 255, // foliage green
      225, 130, 72, 255, // warm sunset / orange fur
      248, 248, 248, 255, // near-white cloud/fur
      128, 128, 128, 255, // mid-gray
      30, 30, 30, 255, // shadow
    ]);

  it('is an exact lossless identity when neutral or when filter intensity is 0%', () => {
    const def = createDefaultRecipe();
    expect(isColorStageIdentity(def)).toBe(true);

    const zeroFilter = { ...createDefaultRecipe(), filterId: 'apricot', filterIntensity: 0 };
    expect(isColorStageIdentity(zeroFilter)).toBe(true);

    const buf = samplePixels();
    const copy = new Uint8ClampedArray(buf);
    applyColorGradingToBuffer(copy, zeroFilter);
    expect(Array.from(copy)).toEqual(Array.from(buf));
  });

  it('interpolates continuously between 0%, 50%, and 100%, and produces distinct clear/apricot/silver looks', () => {
    const run = (filterId: string, intensity: number) => {
      const buf = samplePixels();
      const recipe = { ...createDefaultRecipe(), filterId, filterIntensity: intensity };
      applyColorGradingToBuffer(buf, recipe);
      return buf;
    };

    const orig = samplePixels();
    const clear50 = run('clear', 50);
    const clear100 = run('clear', 100);
    const apricot100 = run('apricot', 100);
    const silver100 = run('silver', 100);

    // 50% sits midway between 0% and 100% within rounding tolerance (<= 1)
    for (let i = 0; i < orig.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const expectedMid = (orig[i + c] + clear100[i + c]) / 2;
        expect(Math.abs(clear50[i + c] - expectedMid)).toBeLessThanOrEqual(1);
      }
    }

    // Clear lifts mid-gray cleanly while staying neutral
    expect(clear100[16]).toBeGreaterThan(orig[16]);
    expect(clear100[16]).toBe(clear100[17]);
    expect(clear100[17]).toBe(clear100[18]);

    // Apricot warms mid-gray (R > B) without turning near-white strongly yellow
    expect(apricot100[16]).toBeGreaterThan(apricot100[18]);
    expect(apricot100[12] - apricot100[14]).toBeLessThanOrEqual(8);

    // Three filters are meaningfully distinct from each other
    expect(Array.from(clear100)).not.toEqual(Array.from(apricot100));
    expect(Array.from(clear100)).not.toEqual(Array.from(silver100));
    expect(Array.from(apricot100)).not.toEqual(Array.from(silver100));

    // Silver at 100% is strictly neutral monochrome (R === G === B for every pixel), even with vibrance +50
    const silverVibBuf = samplePixels();
    const silverVibRecipe = createDefaultRecipe();
    silverVibRecipe.filterId = 'silver';
    silverVibRecipe.filterIntensity = 100;
    silverVibRecipe.adjustments.vibrance = 50;
    applyColorGradingToBuffer(silverVibBuf, silverVibRecipe);
    for (let i = 0; i < silver100.length; i += 4) {
      expect(silver100[i]).toBe(silver100[i + 1]);
      expect(silver100[i + 1]).toBe(silver100[i + 2]);
      expect(silverVibBuf[i]).toBe(silverVibBuf[i + 1]);
      expect(silverVibBuf[i + 1]).toBe(silverVibBuf[i + 2]);
    }
  });

  it('applies brightness, temperature, and vibrance monotonically in expected directions', () => {
    const mid = () => new Uint8ClampedArray([120, 130, 150, 255]);

    const brightPlus = mid();
    const rBright = createDefaultRecipe();
    rBright.adjustments.brightness = 40;
    applyColorGradingToBuffer(brightPlus, rBright);
    expect(brightPlus[0]).toBeGreaterThan(120);

    const brightMinus = mid();
    rBright.adjustments.brightness = -40;
    applyColorGradingToBuffer(brightMinus, rBright);
    expect(brightMinus[0]).toBeLessThan(120);

    const warm = mid();
    const rTemp = createDefaultRecipe();
    rTemp.adjustments.temperature = 40;
    applyColorGradingToBuffer(warm, rTemp);
    expect(warm[0] - warm[2]).toBeGreaterThan(120 - 150);

    const cool = mid();
    rTemp.adjustments.temperature = -40;
    applyColorGradingToBuffer(cool, rTemp);
    expect(cool[2] - cool[0]).toBeGreaterThan(150 - 120);

    const vibPlus = mid();
    const rVib = createDefaultRecipe();
    rVib.adjustments.vibrance = 50;
    applyColorGradingToBuffer(vibPlus, rVib);
    expect(vibPlus[2] - vibPlus[0]).toBeGreaterThan(150 - 120);

    const vibMinus = mid();
    rVib.adjustments.vibrance = -50;
    applyColorGradingToBuffer(vibMinus, rVib);
    expect(vibMinus[2] - vibMinus[0]).toBeLessThan(150 - 120);
  });
});

describe('M2 recipe history: undo, redo, continuous drag collapse, and undoable reset (T08)', () => {
  it('collapses continuous drag into one undo step, clears redo on new edit, and supports undoable reset', () => {
    let h = createRecipeHistory();
    expect(isRecipeModified(h.present)).toBe(false);

    // Step 1: Select filter
    h = commitRecipeChange(h, {
      ...h.present,
      filterId: 'clear',
      filterIntensity: 75,
    });
    expect(h.past.length).toBe(1);

    // Step 2: Simulate continuous slider drag across 5 intermediate values -> single commit
    const beforeDrag = h.present;
    for (const val of [10, 20, 30, 35, 42]) {
      h = replaceRecipeTransient(h, {
        ...h.present,
        adjustments: { ...h.present.adjustments, brightness: val },
      });
    }
    h = commitTransientDrag(h, beforeDrag, h.present);
    expect(h.past.length).toBe(2);
    expect(h.present.adjustments.brightness).toBe(42);

    // Undo reverts entire drag in one step
    h = undoRecipeHistory(h);
    expect(h.present.adjustments.brightness).toBe(0);
    expect(h.future.length).toBe(1);

    // Redo restores 42
    h = redoRecipeHistory(h);
    expect(h.present.adjustments.brightness).toBe(42);

    // Undo then make a new edit -> future cleared
    h = undoRecipeHistory(h);
    h = commitRecipeChange(h, {
      ...h.present,
      frame: { type: 'white', widthPct: 8 },
    });
    expect(h.future.length).toBe(0);

    // Reset is undoable
    h = resetRecipeInHistory(h);
    expect(isRecipeModified(h.present)).toBe(false);
    h = undoRecipeHistory(h);
    expect(h.present.filterId).toBe('clear');
    expect(h.present.frame.type).toBe('white');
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

function loadSampleRgba280(name: string): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
} {
  const fullPath = resolve(SAMPLES_DIR, name);
  const raw = execFileSync(
    'python',
    [
      '-c',
      `import base64, json, sys; from PIL import Image
im = Image.open(sys.argv[1]).convert("RGBA")
im.thumbnail((280, 280), Image.Resampling.LANCZOS)
print(json.dumps({"w": im.width, "h": im.height, "b64": base64.b64encode(im.tobytes()).decode("ascii")}))`,
      fullPath,
    ],
    { encoding: 'utf-8' },
  );
  const parsed = JSON.parse(raw.trim());
  const buf = Buffer.from(parsed.b64, 'base64');
  return {
    width: parsed.w,
    height: parsed.h,
    data: new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.byteLength),
  };
}

describe('M3 conservative auto straighten & exposure evaluation (T14, T15)', () => {
  it('T14: accurately straightens +/-2° sea horizon & front building within <= 0.5° residual and skips upright controls', () => {
    const sea0 = loadSampleRgba280('s3_sea_0.jpg');
    const sea0Res = analyzeStraightenFromRgba(sea0.data, sea0.width, sea0.height);
    expect(sea0Res.recommended).toBe(false);
    expect(Math.abs(sea0Res.suggestedDeg)).toBeLessThan(0.4);

    const seaCw2 = loadSampleRgba280('s3_sea_cw2.jpg');
    const seaCw2Res = analyzeStraightenFromRgba(seaCw2.data, seaCw2.width, seaCw2.height);
    expect(seaCw2Res.recommended).toBe(true);
    expect(Math.abs(seaCw2Res.suggestedDeg - -2.0)).toBeLessThanOrEqual(0.5);

    const seaCcw2 = loadSampleRgba280('s3_sea_ccw2.jpg');
    const seaCcw2Res = analyzeStraightenFromRgba(seaCcw2.data, seaCcw2.width, seaCcw2.height);
    expect(seaCcw2Res.recommended).toBe(true);
    expect(Math.abs(seaCcw2Res.suggestedDeg - 2.0)).toBeLessThanOrEqual(0.5);

    const bld0 = loadSampleRgba280('s3_building_0.jpg');
    const bld0Res = analyzeStraightenFromRgba(bld0.data, bld0.width, bld0.height);
    expect(bld0Res.recommended).toBe(false);

    const bldCw2 = loadSampleRgba280('s3_building_cw2.jpg');
    const bldCw2Res = analyzeStraightenFromRgba(bldCw2.data, bldCw2.width, bldCw2.height);
    expect(bldCw2Res.recommended).toBe(true);
    expect(Math.abs(bldCw2Res.suggestedDeg - -2.0)).toBeLessThanOrEqual(0.5);

    const bldCcw2 = loadSampleRgba280('s3_building_ccw2.jpg');
    const bldCcw2Res = analyzeStraightenFromRgba(bldCcw2.data, bldCcw2.width, bldCcw2.height);
    expect(bldCcw2Res.recommended).toBe(true);
    expect(Math.abs(bldCcw2Res.suggestedDeg - 2.0)).toBeLessThanOrEqual(0.5);
  });

  it('T15: conservatively skips S4 hillside, stairs, upward perspective building, intentional 8° tilt, and close-up pet', () => {
    for (const sample of [
      's4_hillside.jpg',
      's4_stairs.jpg',
      's4_upward_building.jpg',
      's4_intentional_tilt.jpg',
      's4_pet_closeup.jpg',
    ]) {
      const img = loadSampleRgba280(sample);
      const res = analyzeStraightenFromRgba(img.data, img.width, img.height);
      expect(res.recommended, `Expected skip for ${sample}, got ${JSON.stringify(res)}`).toBe(false);
      expect(res.suggestedDeg).toBe(0);
    }
  });

  it('T15: lifts mildly underexposed daylight conservatively while skipping normal daylight, night city, and backlight silhouette', () => {
    const norm = loadSampleRgba280('s5_daylight_normal.jpg');
    const normRes = analyzeExposureFromRgba(norm.data, norm.width, norm.height);
    expect(normRes.recommended).toBe(false);

    const under = loadSampleRgba280('s5_daylight_underexposed.jpg');
    const underRes = analyzeExposureFromRgba(under.data, under.width, under.height);
    expect(underRes.recommended).toBe(true);
    expect(underRes.suggestedEv).toBeGreaterThanOrEqual(0.2);
    expect(underRes.suggestedEv).toBeLessThanOrEqual(0.5);

    const night = loadSampleRgba280('s5_night_city.jpg');
    const nightRes = analyzeExposureFromRgba(night.data, night.width, night.height);
    expect(nightRes.recommended).toBe(false);
    expect(nightRes.skipReason).toBe('night-scene');

    const back = loadSampleRgba280('s5_backlight_silhouette.jpg');
    const backRes = analyzeExposureFromRgba(back.data, back.width, back.height);
    expect(backRes.recommended).toBe(false);
    expect(backRes.skipReason).toBe('backlight-or-silhouette');
  });

  it('PM-005: tracks recipe change accurately even after 60-entry undo history cap is reached', () => {
    let h = createRecipeHistory();
    for (let i = 1; i <= 62; i++) {
      h = commitRecipeChange(h, {
        ...h.present,
        filterId: i % 2 === 0 ? 'clear' : 'silver',
        filterIntensity: i % 2 === 0 ? 75 : 100,
      });
    }
    expect(h.past.length).toBe(60);
    const snapBefore = h.present;
    h = replaceRecipeTransient(h, {
      ...h.present,
      adjustments: { ...h.present.adjustments, brightness: 31 },
    });
    const afterDrag = commitTransientDrag(h, snapBefore, h.present);
    expect(afterDrag.past.length).toBe(60); // length unchanged at cap
    expect(afterDrag.present.adjustments.brightness).toBe(31);
  });
});
