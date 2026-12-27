import type {
  AutoAnalysisResult,
  AutoExposureSuggestion,
  AutoStraightenSuggestion,
  SourcePhoto,
} from '../types/photo';
import { clamp, computeSafeInscribedScale } from './geometry';

export const AUTO_ANALYSIS_VERSION = 2;
export const AUTO_STRAIGHTEN_MIN_DEG = 0.4;
export const AUTO_STRAIGHTEN_MAX_DEG = 3.0;
export const AUTO_STRAIGHTEN_MIN_RETAINED_AREA = 0.9;
export const AUTO_EXPOSURE_MIN_EV = 0.1;
export const AUTO_EXPOSURE_MAX_EV = 0.5;

const ANALYSIS_MAX_LONG_EDGE = 280;

interface EdgePixel {
  x: number;
  y: number;
  mag: number;
  lineDeg: number; // [-90, 90)
}

interface LinePeakResult {
  angleDeg: number;
  score: number;
  maxSpan: number;
  lineCount: number;
  sharpness: number;
}

function searchLinePeak(
  pixels: readonly EdgePixel[],
  width: number,
  height: number,
  isVertical: boolean,
  minDeg: number,
  maxDeg: number,
  stepDeg: number,
  angleToleranceDeg: number,
  minSpanRatio: number,
  rhoStep = 1,
): LinePeakResult {
  const dim = isVertical ? height : width;
  const perpDim = isVertical ? width : height;
  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxRho = Math.ceil(Math.hypot(width, height) / rhoStep) + 4;
  const rhoOffset = maxRho;
  const binCount = maxRho * 2 + 2;

  const sumMag = new Float32Array(binCount);
  const minPos = new Int16Array(binCount);
  const maxPos = new Int16Array(binCount);
  const touched = new Int32Array(binCount);

  let bestAngle = 0;
  let bestScore = 0;
  let bestSpan = 0;
  let bestLineCount = 0;
  const angleList: number[] = [];
  const allScores: number[] = [];

  for (let deg = minDeg; deg <= maxDeg + 1e-6; deg += stepDeg) {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    let touchedCount = 0;

    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      let relDeg: number;
      if (isVertical) {
        const vt = p.lineDeg >= 0 ? p.lineDeg - 90 : p.lineDeg + 90;
        relDeg = vt - deg;
      } else {
        relDeg = p.lineDeg - deg;
      }
      if (Math.abs(relDeg) > angleToleranceDeg) continue;

      const rx = p.x - cx;
      const ry = p.y - cy;
      const rhoVal = isVertical
        ? rx * cos + ry * sin
        : ry * cos - rx * sin;
      const bin = Math.round(rhoVal / rhoStep) + rhoOffset;
      if (bin < 0 || bin >= binCount) continue;

      const pos = isVertical ? p.y : p.x;
      if (sumMag[bin] === 0) {
        touched[touchedCount++] = bin;
        minPos[bin] = pos;
        maxPos[bin] = pos;
      } else {
        if (pos < minPos[bin]) minPos[bin] = pos;
        if (pos > maxPos[bin]) maxPos[bin] = pos;
      }
      sumMag[bin] += p.mag;
    }

    let angleScore = 0;
    let angleMaxSpan = 0;
    let qualifiedLines = 0;
    for (let t = 0; t < touchedCount; t++) {
      const bin = touched[t];
      const spanRatio = (maxPos[bin] - minPos[bin]) / Math.max(1, dim);
      if (spanRatio >= minSpanRatio) {
        angleScore += sumMag[bin] * Math.pow(spanRatio, 1.5);
        if (spanRatio > angleMaxSpan) angleMaxSpan = spanRatio;
        qualifiedLines += 1;
      }
      sumMag[bin] = 0;
    }

    angleList.push(deg);
    allScores.push(angleScore);
    if (angleScore > bestScore) {
      bestScore = angleScore;
      bestAngle = deg;
      bestSpan = angleMaxSpan;
      bestLineCount = qualifiedLines;
    }
  }

  // Refine peak angle using centroid of near-peak plateau (>= 98% of bestScore within +-1.2° of peak)
  // Eliminates leftmost-tie bias on short vertical posts and improves fractional-degree accuracy.
  if (bestScore > 0) {
    let wSum = 0;
    let aSum = 0;
    const cutoff = bestScore * 0.98;
    for (let k = 0; k < allScores.length; k++) {
      if (allScores[k] >= cutoff && Math.abs(angleList[k] - bestAngle) <= 1.2) {
        wSum += allScores[k];
        aSum += angleList[k] * allScores[k];
      }
    }
    if (wSum > 0) {
      bestAngle = aSum / wSum;
    }
  }

  let sharpness = 0;
  if (bestScore > 0 && allScores.length > 2) {
    const sorted = [...allScores].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    sharpness = median > 0 ? bestScore / median : bestScore > perpDim * 3 ? 10 : 0;
  }

  return {
    angleDeg: bestAngle,
    score: bestScore,
    maxSpan: bestSpan,
    lineCount: bestLineCount,
    sharpness,
  };
}

/**
 * Conservative automatic straighten analyzer (R09 / T14 / T15 / PM-013).
 * Sign convention (docs/ENGINEERING.md §3): clockwise is positive.
 * If an image is tilted +2° CW, detected edge tilt is +2°, and suggested correction is -2.0° (CCW).
 */
export function analyzeStraightenFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): AutoStraightenSuggestion {
  const skip = (
    skipReason: AutoStraightenSuggestion['skipReason'],
    detail: string,
    confidence = 0,
  ): AutoStraightenSuggestion => ({
    suggestedDeg: 0,
    confidence,
    retainedAreaRatio: 1,
    recommended: false,
    skipReason,
    detail,
  });

  if (width < 48 || height < 48) {
    return skip('low-confidence', '图像分辨率过小，跳过自动摆正');
  }

  // 1. Grayscale conversion + lower-half terrain color inspection (for hillside vs sea horizon)
  const n = width * height;
  const gray = new Float32Array(n);
  const lowerStartRow = Math.floor(height * 0.55);
  let lowerGreenCount = 0;
  let lowerTotal = 0;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const i = rowOffset + x;
      const p = i * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      if (y >= lowerStartRow && data[p + 3] >= 200) {
        lowerTotal += 1;
        if (g > r + 10 && g > b + 10) {
          lowerGreenCount += 1;
        }
      }
    }
  }
  const lowerGreenFrac = lowerTotal > 0 ? lowerGreenCount / lowerTotal : 0;

  // 2. Mild 3x3 Gaussian blur
  const smooth = new Float32Array(n);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      smooth[idx] =
        (gray[idx - width - 1] +
          2 * gray[idx - width] +
          gray[idx - width + 1] +
          2 * gray[idx - 1] +
          4 * gray[idx] +
          2 * gray[idx + 1] +
          gray[idx + width - 1] +
          2 * gray[idx + width] +
          gray[idx + width + 1]) /
        16;
    }
  }

  // 3. Sobel gradient computation
  const gxArr = new Float32Array(n);
  const gyArr = new Float32Array(n);
  const magArr = new Float32Array(n);
  let magSum = 0;
  let magCount = 0;

  for (let y = 2; y < height - 2; y++) {
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      const idx = row + x;
      const gx =
        -smooth[idx - width - 1] +
        smooth[idx - width + 1] -
        2 * smooth[idx - 1] +
        2 * smooth[idx + 1] -
        smooth[idx + width - 1] +
        smooth[idx + width + 1];
      const gy =
        -smooth[idx - width - 1] -
        2 * smooth[idx - width] -
        smooth[idx - width + 1] +
        smooth[idx + width - 1] +
        2 * smooth[idx + width] +
        smooth[idx + width + 1];
      const mag = Math.hypot(gx, gy);
      gxArr[idx] = gx;
      gyArr[idx] = gy;
      magArr[idx] = mag;
      magSum += mag;
      magCount += 1;
    }
  }

  const meanMag = magSum / Math.max(1, magCount);
  const strongThresh = Math.max(26, meanMag * 2.1);

  const horizPixels: EdgePixel[] = [];
  const vertPixels: EdgePixel[] = [];
  const leftVertPixels: EdgePixel[] = [];
  const rightVertPixels: EdgePixel[] = [];
  let totalStrongEnergy = 0;
  let obliqueEnergy = 0;
  const halfW = width * 0.5;

  for (let y = 2; y < height - 2; y++) {
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      const idx = row + x;
      const mag = magArr[idx];
      if (mag < strongThresh) continue;

      const gx = gxArr[idx];
      const gy = gyArr[idx];
      let lineDeg = (Math.atan2(-gx, gy) * 180) / Math.PI;
      if (lineDeg >= 90) lineDeg -= 180;
      if (lineDeg < -90) lineDeg += 180;

      totalStrongEnergy += mag;
      const absDeg = Math.abs(lineDeg);
      if (absDeg <= 24) {
        horizPixels.push({ x, y, mag, lineDeg });
      } else if (absDeg >= 66) {
        const ep: EdgePixel = { x, y, mag, lineDeg };
        vertPixels.push(ep);
        if (x < halfW) {
          leftVertPixels.push(ep);
        } else {
          rightVertPixels.push(ep);
        }
      } else {
        obliqueEnergy += mag;
      }
    }
  }

  if (totalStrongEnergy < strongThresh * 30) {
    return skip('low-confidence', '未检测到足够清晰的水平或垂直结构线');
  }

  const obliqueRatio = obliqueEnergy / totalStrongEnergy;
  if (obliqueRatio > 0.36) {
    return skip(
      'sloped-or-perspective',
      '画面包含较多斜向线条或自然纹理，保留原角度',
    );
  }

  // 4. Coarse wide-range search (2px rho buckets for fast wide scan)
  const wideH =
    horizPixels.length >= 25
      ? searchLinePeak(horizPixels, width, height, false, -20, 20, 0.5, 3.0, 0.32, 2)
      : { angleDeg: 0, score: 0, maxSpan: 0, lineCount: 0, sharpness: 0 };
  const wideV =
    vertPixels.length >= 25
      ? searchLinePeak(vertPixels, width, height, true, -20, 20, 0.5, 3.0, 0.28, 2)
      : { angleDeg: 0, score: 0, maxSpan: 0, lineCount: 0, sharpness: 0 };

  const minQualifyScore = strongThresh * Math.min(width, height) * 0.22;
  const hasStrongH =
    wideH.score > minQualifyScore &&
    wideH.maxSpan >= 0.35 &&
    wideH.sharpness >= 1.8;
  const hasStrongV =
    wideV.score > minQualifyScore &&
    wideV.maxSpan >= 0.28 &&
    wideV.sharpness >= 1.8;

  if (!hasStrongH && !hasStrongV) {
    return skip('low-confidence', '缺少连贯可靠的水平线或垂直建筑结构，保留原角度');
  }

  // Check upward-looking architectural perspective convergence (left vs right vertical tilt mismatch)
  if (leftVertPixels.length >= 16 && rightVertPixels.length >= 16) {
    const leftV = searchLinePeak(leftVertPixels, width, height, true, -18, 18, 0.5, 3.0, 0.24, 2);
    const rightV = searchLinePeak(rightVertPixels, width, height, true, -18, 18, 0.5, 3.0, 0.24, 2);
    const halfMinScore = minQualifyScore * 0.28;
    if (leftV.score > halfMinScore && rightV.score > halfMinScore) {
      const divergence = Math.abs(leftV.angleDeg - rightV.angleDeg);
      if (divergence >= 2.0) {
        return skip(
          'sloped-or-perspective',
          '检测到左右垂直线汇聚透视（如仰拍建筑），保留原透视不强行摆正',
        );
      }
    }
  }

  if (hasStrongH && Math.abs(wideH.angleDeg) > 3.4) {
    return skip(
      'out-of-range',
      `主线条倾角约 ${Math.abs(wideH.angleDeg).toFixed(1)}°（超出 3° 保守自动范围），疑似山坡或刻意构图，保留原角度`,
    );
  }
  if (hasStrongV && Math.abs(wideV.angleDeg) > 3.4) {
    return skip(
      'out-of-range',
      `垂直结构倾角约 ${Math.abs(wideV.angleDeg).toFixed(1)}°（超出 3° 保守自动范围），保留原角度`,
    );
  }

  // 5. Fine-grained 0.1° refinement with 1px rho buckets (cuts angle quantization jitter < 0.2°)
  let fineH: LinePeakResult | null = null;
  let fineV: LinePeakResult | null = null;
  if (hasStrongH) {
    fineH = searchLinePeak(
      horizPixels,
      width,
      height,
      false,
      wideH.angleDeg - 1.2,
      wideH.angleDeg + 1.2,
      0.1,
      2.2,
      0.35,
      1,
    );
  }
  if (hasStrongV) {
    fineV = searchLinePeak(
      vertPixels,
      width,
      height,
      true,
      wideV.angleDeg - 1.2,
      wideV.angleDeg + 1.2,
      0.1,
      2.2,
      0.28,
      1,
    );
  }

  // 6. PM-013 Counter-Evidence Check: Detect repeated short-to-medium upright vertical structures
  // (e.g. street bollards, lamp posts, tree trunks spanning 8%..28% height) that contradict a sloped road!
  if (fineH && !fineV && vertPixels.length >= 20) {
    const shortVert = searchLinePeak(
      vertPixels,
      width,
      height,
      true,
      -8,
      8,
      0.2,
      1.6,
      0.08,
      1,
    );
    const shortVertMinScore = strongThresh * Math.min(width, height) * 0.01;
    if (
      shortVert.lineCount >= 2 &&
      shortVert.score > shortVertMinScore &&
      shortVert.sharpness >= 1.2
    ) {
      // Refine short vertical angle using gradient-weighted local tangent of matching vertical pixels
      let vtWeight = 0;
      let vtSum = 0;
      for (let i = 0; i < vertPixels.length; i++) {
        const p = vertPixels[i];
        const vt = p.lineDeg >= 0 ? p.lineDeg - 90 : p.lineDeg + 90;
        if (Math.abs(vt - shortVert.angleDeg) <= 2.5) {
          vtWeight += p.mag;
          vtSum += vt * p.mag;
        }
      }
      const refinedVertDeg = vtWeight > 0 ? vtSum / vtWeight : shortVert.angleDeg;
      const conflictDeg = Math.abs(fineH.angleDeg - refinedVertDeg);
      if (conflictDeg >= 0.6) {
        return skip(
          'conflicting-lines',
          '检测到多条竖直结构（如路桩或立柱）与斜向道路方向不一致，保留原角度',
        );
      }
    }
  }

  // 7. Cross-check horizontal vs vertical consistency & hillside guard
  let detectedTiltDeg = 0;
  let confidence = 0;

  if (fineH && fineV) {
    const diff = Math.abs(fineH.angleDeg - fineV.angleDeg);
    if (diff >= 0.65) {
      return skip(
        'conflicting-lines',
        '水平与垂直参考线方向存在冲突（疑似斜坡或台阶），保留原角度',
      );
    }
    const totalW = fineH.score + fineV.score;
    detectedTiltDeg =
      (fineH.angleDeg * fineH.score + fineV.angleDeg * fineV.score) / totalW;
    confidence = clamp(
      0.7 + 0.15 * Math.min(1, fineH.maxSpan) + 0.15 * Math.min(1, fineV.maxSpan),
      0,
      0.98,
    );
  } else if (fineH) {
    // PM-013: Single sky-over-green-terrain line without orthogonal building structure is likely a hillside/ridge
    if (lowerGreenFrac > 0.35) {
      return skip(
        'sloped-or-perspective',
        '单条绿地/山脊斜边缺少垂直或水面参照，保留原角度避免拉平山坡',
      );
    }
    if (fineH.maxSpan < 0.48 || obliqueRatio > 0.24) {
      return skip(
        'low-confidence',
        '仅检测到局部水平线索且连贯度不足，保留原角度',
      );
    }
    detectedTiltDeg = fineH.angleDeg;
    confidence = clamp(0.62 + 0.3 * Math.min(1, fineH.maxSpan), 0, 0.94);
  } else if (fineV) {
    if (fineV.lineCount < 2 || fineV.maxSpan < 0.34) {
      return skip('low-confidence', '垂直线索数量不足，保留原角度');
    }
    detectedTiltDeg = fineV.angleDeg;
    confidence = clamp(0.6 + 0.28 * Math.min(1, fineV.maxSpan), 0, 0.92);
  }

  // Correction is opposite of detected tilt (clockwise positive)
  const correctionDeg = Math.round(-detectedTiltDeg * 10) / 10;
  const absCorr = Math.abs(correctionDeg);

  if (absCorr < AUTO_STRAIGHTEN_MIN_DEG) {
    return skip(
      'within-threshold',
      `画面基本水平（残余倾角约 ${absCorr.toFixed(1)}°），无需摆正`,
      confidence,
    );
  }

  if (absCorr > AUTO_STRAIGHTEN_MAX_DEG) {
    return skip(
      'out-of-range',
      `建议角度 ${absCorr.toFixed(1)}° 超出保守范围（≤ 3.0°），保留手动拉直`,
      confidence,
    );
  }

  const safeScale = computeSafeInscribedScale(width, height, correctionDeg);
  const retainedAreaRatio = safeScale * safeScale;
  if (retainedAreaRatio < AUTO_STRAIGHTEN_MIN_RETAINED_AREA) {
    return {
      suggestedDeg: 0,
      confidence,
      retainedAreaRatio,
      recommended: false,
      skipReason: 'excessive-crop',
      detail: `去空角后保留面积约 ${Math.round(retainedAreaRatio * 100)}%（低于 90% 阈值），已跳过`,
    };
  }

  return {
    suggestedDeg: correctionDeg,
    confidence,
    retainedAreaRatio,
    recommended: true,
    detail: `检测到约 ${absCorr.toFixed(1)}° 倾斜，建议摆正 ${correctionDeg > 0 ? '+' : ''}${correctionDeg.toFixed(1)}°（保留面积 ${Math.round(retainedAreaRatio * 100)}%）`,
  };
}

/**
 * Conservative automatic exposure analyzer (R09 / T15 / PM-014).
 * Clamped to [-0.5, +0.5] EV, skips |EV| < 0.1 and conservatively protects:
 * - Night scenes (including brighter dark-backdrop scenes with sparse bright point lights/windows)
 * - Low-information flat/uniform scenes
 * - Silhouettes / strong backlights
 * - Warm dusk / sunset scenes and highlight detail
 */
export function analyzeExposureFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): AutoExposureSuggestion {
  const skip = (
    skipReason: AutoExposureSuggestion['skipReason'],
    detail: string,
    confidence = 0,
  ): AutoExposureSuggestion => ({
    suggestedEv: 0,
    confidence,
    recommended: false,
    skipReason,
    detail,
  });

  const hist = new Uint32Array(256);
  let validPixels = 0;
  let darkCount = 0; // luma < 40
  let veryDarkCount = 0; // luma < 22
  let brightCount = 0; // luma > 228
  let warmAllSum = 0;
  let warmBrightSum = 0;
  let warmBrightCount = 0;

  const total = width * height;
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    if (data[p + 3] < 200) continue;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    hist[luma < 0 ? 0 : luma > 255 ? 255 : luma] += 1;
    validPixels += 1;
    warmAllSum += r - b;

    if (luma < 40) darkCount += 1;
    if (luma < 22) veryDarkCount += 1;
    if (luma > 228) brightCount += 1;
    if (luma > 135) {
      warmBrightSum += r - b;
      warmBrightCount += 1;
    }
  }

  if (validPixels < 100) {
    return skip('low-confidence', '有效不透明像素过少，跳过曝光修正');
  }

  const percentile = (q: number): number => {
    const target = validPixels * q;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };

  const p05 = percentile(0.05);
  const p10 = percentile(0.1);
  const p50 = percentile(0.5);
  const p75 = percentile(0.75);
  const p90 = percentile(0.9);
  const p95 = percentile(0.95);
  const p99 = percentile(0.99);

  const darkFrac = darkCount / validPixels;
  const veryDarkFrac = veryDarkCount / validPixels;
  const brightFrac = brightCount / validPixels;
  const meanWarm = warmAllSum / validPixels;
  const warmBrightBias =
    warmBrightCount > validPixels * 0.08
      ? warmBrightSum / warmBrightCount
      : 0;

  // 0. PM-014 Low-information / flat-tone guard (uniform backdrop with near-zero tonal spread even at p99)
  if (p99 - p05 < 20) {
    return skip(
      'low-confidence',
      '画面明暗层次单一（低动态范围），跳过自动曝光',
    );
  }

  // 1. PM-014 Night scene & sparse point-light guard:
  // Catches both very dark night scenes AND brighter twilight/city night scenes where >=90% of pixels
  // stay low-key (< 95..105) while tiny sparse point lights/windows/moon jump sharply in the top 1%-5%.
  if (
    (darkFrac > 0.5 && p50 < 48) ||
    (veryDarkFrac > 0.35 && p75 < 78) ||
    (darkFrac > 0.42 && p50 < 56 && p95 > 145) ||
    (p95 < 105 && p99 - p95 >= 48) ||
    (p90 < 92 && p99 - p90 >= 62)
  ) {
    return skip('night-scene', '识别为夜景或暗调点光源氛围，跳过自动提亮以保留夜色');
  }

  // 2. Strong backlight / silhouette guard
  if (darkFrac > 0.24 && brightFrac > 0.12 && p95 - p10 > 175) {
    return skip(
      'backlight-or-silhouette',
      '识别为强逆光或剪影画面，跳过自动曝光以防高光过曝或发灰',
    );
  }

  // 3. Warm dusk / sunset glow preservation (PM-014)
  if (
    (meanWarm > 42 && p99 > 165) ||
    (warmBrightBias > 34 && p90 > 180)
  ) {
    return skip(
      'highlight-clipping-risk',
      '识别为日落或黄昏暖光氛围，保留暖调与暗部层次',
    );
  }

  // 4. Mild underexposure lift (daylight scenes with headroom in highlights & not already bright-sky balanced)
  if (p50 >= 48 && p50 <= 104 && p75 <= 165 && p95 <= 212 && brightFrac < 0.06) {
    const targetMedian = 122;
    const rawEv = Math.log2(targetMedian / Math.max(40, p50)) * 0.56;
    const maxSafeEv =
      p95 > 40 ? Math.log2(234 / p95) / 0.78 : AUTO_EXPOSURE_MAX_EV;
    const clampedEv = clamp(
      Math.min(rawEv, maxSafeEv),
      0,
      AUTO_EXPOSURE_MAX_EV,
    );
    const ev = Math.round(clampedEv * 10) / 10;

    if (ev < AUTO_EXPOSURE_MIN_EV) {
      return skip('within-threshold', '当前曝光正常，无需调整', 0.8);
    }

    return {
      suggestedEv: ev,
      confidence: clamp(0.72 + (104 - p50) / 160, 0.72, 0.94),
      recommended: true,
      detail: `画面略偏暗且高光余量充足，建议保守提亮 +${ev.toFixed(1)} EV`,
    };
  }

  // 5. Mild overexposure recovery (exclude high-key / snow / white-backdrop scenes)
  if (
    p50 > 172 &&
    p50 < 208 &&
    p05 > 55 &&
    brightFrac > 0.14 &&
    brightFrac < 0.5
  ) {
    const rawEv = Math.log2(142 / p50) * 0.65;
    const ev = Math.round(clamp(rawEv, -AUTO_EXPOSURE_MAX_EV, 0) * 10) / 10;
    if (Math.abs(ev) < AUTO_EXPOSURE_MIN_EV) {
      return skip('within-threshold', '当前曝光正常，无需调整', 0.8);
    }
    return {
      suggestedEv: ev,
      confidence: 0.78,
      recommended: true,
      detail: `画面偏亮且暗部偏浅，建议保守压暗 ${ev.toFixed(1)} EV`,
    };
  }

  if (p50 < 104 && (p95 > 212 || brightFrac >= 0.06)) {
    return skip(
      'highlight-clipping-risk',
      '高光已接近上限，跳过自动提亮以防细节溢出',
    );
  }

  return skip('within-threshold', '当前曝光均衡，保留原图明暗', 0.85);
}

interface AutoAnalysisTestHook {
  delayMs?: number;
  shouldFail?: boolean;
  waitForRelease?: () => Promise<void>;
}

declare global {
  interface Window {
    __PM_AUTO_ANALYSIS_HOOK__?: AutoAnalysisTestHook;
  }
}

function extractAnalysisImageData(bitmap: ImageBitmap): ImageData {
  const longEdge = Math.max(bitmap.width, bitmap.height);
  const scale = Math.min(1, ANALYSIS_MAX_LONG_EDGE / Math.max(1, longEdge));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('无法创建本地分析画布上下文');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  canvas.width = 0;
  canvas.height = 0;
  return imgData;
}

export function createPendingAutoAnalysis(photoId: string): AutoAnalysisResult {
  return {
    photoId,
    analysisVersion: AUTO_ANALYSIS_VERSION,
    status: 'pending',
    straighten: {
      suggestedDeg: 0,
      confidence: 0,
      retainedAreaRatio: 1,
      recommended: false,
      detail: '正在分析水平与结构线索…',
    },
    exposure: {
      suggestedEv: 0,
      confidence: 0,
      recommended: false,
      detail: '正在分析明暗分布…',
    },
    straightenEnabled: false,
    exposureEnabled: false,
    userTookOverStraighten: false,
    userTookOverExposure: false,
    pendingSuggestionOnly: false,
    analysisMs: 0,
  };
}

export async function analyzePhotoAutoAdjust(
  photo: SourcePhoto,
  signal?: AbortSignal,
): Promise<AutoAnalysisResult> {
  const t0 = performance.now();

  await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  if (signal?.aborted) {
    throw new DOMException('Analysis aborted', 'AbortError');
  }

  const hook =
    typeof window !== 'undefined' ? window.__PM_AUTO_ANALYSIS_HOOK__ : undefined;
  if (hook?.delayMs && hook.delayMs > 0) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, hook.delayMs));
  }
  if (hook?.waitForRelease) {
    await hook.waitForRelease();
  }
  if (signal?.aborted) {
    throw new DOMException('Analysis aborted', 'AbortError');
  }
  if (hook?.shouldFail) {
    throw new Error('模拟自动分析异常');
  }

  const imgData = extractAnalysisImageData(photo.previewBitmap);
  if (signal?.aborted) {
    throw new DOMException('Analysis aborted', 'AbortError');
  }

  const straighten = analyzeStraightenFromRgba(
    imgData.data,
    imgData.width,
    imgData.height,
  );
  const exposure = analyzeExposureFromRgba(
    imgData.data,
    imgData.width,
    imgData.height,
  );

  return {
    photoId: photo.id,
    analysisVersion: AUTO_ANALYSIS_VERSION,
    status: 'ready',
    straighten,
    exposure,
    straightenEnabled: straighten.recommended,
    exposureEnabled: exposure.recommended,
    userTookOverStraighten: false,
    userTookOverExposure: false,
    pendingSuggestionOnly: false,
    analysisMs: Math.round(performance.now() - t0),
  };
}
