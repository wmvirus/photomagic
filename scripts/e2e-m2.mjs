import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = resolve(import.meta.dirname, '..');
const SAMPLES = resolve(ROOT, 'test-samples');
const ARTIFACTS = resolve(ROOT, 'test-artifacts');
const EXPORTS = resolve(ARTIFACTS, 'm2-exports');
const SHOTS = resolve(ARTIFACTS, 'm2-screenshots');

mkdirSync(EXPORTS, { recursive: true });
mkdirSync(SHOTS, { recursive: true });

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];
const executablePath = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!executablePath) {
  throw new Error('No local Chrome/Edge executable found for M2 E2E testing.');
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function verifyImageWithPillow(filePath) {
  const out = execFileSync(
    'python',
    [resolve(ROOT, 'scripts/verify-image.py'), filePath],
    { encoding: 'utf-8' },
  );
  return JSON.parse(out.trim());
}

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Preview server at ${url} did not start in time`);
}

async function loadPhoto(page, sampleName) {
  const prevId = (await page.locator('[data-testid="photo-canvas"]').isVisible())
    ? await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id')
    : null;
  await page.setInputFiles(
    '[data-testid="input-file-picker"]',
    resolve(SAMPLES, sampleName),
  );
  await page.waitForFunction(
    (oldId) => {
      const el = document.querySelector('[data-testid="photo-canvas"]');
      return el && el.getAttribute('data-photo-id') !== oldId;
    },
    prevId,
  );
  await page.waitForTimeout(80);
}

async function saveViaDownload(page, targetPrefix) {
  const downloadPromise = page.waitForEvent('download');
  const t0 = Date.now();
  await page.click('[data-testid="btn-save-copy"]');
  const download = await downloadPromise;
  const elapsedMs = Date.now() - t0;
  const suggested = download.suggestedFilename();
  const outPath = resolve(EXPORTS, `${targetPrefix}__${suggested}`);
  await download.saveAs(outPath);
  await page.waitForSelector('[data-testid="view-result"]');
  return { outPath, suggested, elapsedMs };
}

async function sampleCanvasStats(page) {
  return page.evaluate(() => {
    const c = document.querySelector('[data-testid="photo-canvas"]');
    if (!c) throw new Error('photo-canvas not found');
    const ctx = c.getContext('2d');
    const w = c.width;
    const h = c.height;
    const { data } = ctx.getImageData(0, 0, w, h);
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let maxChromaDiff = 0;
    let count = 0;
    let transparentCount = 0;
    const stepX = Math.max(1, Math.floor(w / 40));
    const stepY = Math.max(1, Math.floor(h / 40));
    let hash = 2166136261;
    for (let y = 0; y < h; y += stepY) {
      for (let x = 0; x < w; x += stepX) {
        const idx = (y * w + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const a = data[idx + 3];
        if (a < 250) transparentCount += 1;
        sr += r;
        sg += g;
        sb += b;
        const diff = Math.max(
          Math.abs(r - g),
          Math.abs(g - b),
          Math.abs(r - b),
        );
        if (diff > maxChromaDiff) maxChromaDiff = diff;
        hash = Math.imul(hash ^ r, 16777619);
        hash = Math.imul(hash ^ g, 16777619);
        hash = Math.imul(hash ^ b, 16777619);
        count += 1;
      }
    }
    const px = (x, y) => {
      const idx = (y * w + x) * 4;
      return [data[idx], data[idx + 1], data[idx + 2], data[idx + 3]];
    };
    const m = Math.max(12, Math.floor(Math.min(w, h) / 30));
    return {
      width: w,
      height: h,
      meanRgb: [
        Math.round((sr / count) * 100) / 100,
        Math.round((sg / count) * 100) / 100,
        Math.round((sb / count) * 100) / 100,
      ],
      maxChromaDiff,
      transparentCount,
      hash: hash >>> 0,
      corners: {
        tl: px(m, m),
        tr: px(w - 1 - m, m),
        bl: px(m, h - 1 - m),
        br: px(w - 1 - m, h - 1 - m),
      },
    };
  });
}

async function setRangeValue(page, selector, val) {
  await page.locator(selector).fill(String(val));
  await page.waitForTimeout(40);
}

async function main() {
  const PORT = 4181;
  const BASE_URL = `http://127.0.0.1:${PORT}/`;

  const viteBin = resolve(ROOT, 'node_modules/vite/bin/vite.js');
  const server = spawn(
    process.execPath,
    [
      viteBin,
      'preview',
      '--port',
      String(PORT),
      '--host',
      '127.0.0.1',
      '--strictPort',
    ],
    { cwd: ROOT, stdio: 'pipe' },
  );

  const report = {
    browserExecutable: executablePath,
    browserVersion: '',
    networkAudit: { totalRequests: 0, externalRequests: [], uploadRequests: [] },
    results: {},
    timings: {},
  };

  let browser;
  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ executablePath, headless: true });
    report.browserVersion = browser.version();

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      acceptDownloads: true,
      colorScheme: 'light',
    });
    const page = await context.newPage();

    await page.addInitScript(() => {
      try {
        delete window.showSaveFilePicker;
      } catch {
        Object.defineProperty(window, 'showSaveFilePicker', {
          value: undefined,
          configurable: true,
          writable: true,
        });
      }
    });

    page.on('request', (req) => {
      report.networkAudit.totalRequests += 1;
      const url = req.url();
      const method = req.method();
      if (
        !url.startsWith(BASE_URL) &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        report.networkAudit.externalRequests.push({ method, url });
      }
      if (method !== 'GET' && method !== 'HEAD') {
        report.networkAudit.uploadRequests.push({ method, url });
      }
    });

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });

    // ================= T07: Theme consistency, responsive layouts & pixel-identical export =================
    await loadPhoto(page, 's5_scene_palette.jpg');

    // Verify default enters Filter tool with Original selected & intensity disabled
    const filterActive = await page.getAttribute('[data-testid="tool-filter"]', 'aria-pressed');
    const origChecked = await page.getAttribute('[data-testid="filter-card-original"]', 'aria-checked');
    const intensityDisabled = await page.isDisabled('[data-testid="slider-filter-intensity"]');
    if (filterActive !== 'true' || origChecked !== 'true' || !intensityDisabled) {
      throw new Error('T07 default editor state mismatch');
    }

    // Apply clear 75% + brightness +10 + white frame 6%
    await page.click('[data-testid="filter-card-clear"]');
    await page.click('[data-testid="tool-adjust"]');
    await setRangeValue(page, '[data-testid="slider-brightness"]', 10);
    await page.click('[data-testid="tool-frame"]');
    await page.click('[data-testid="frame-card-white"]');
    await page.click('[data-testid="tool-filter"]');

    // Check CSS tokens in light & dark modes
    const lightTokens = await page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      return {
        bg: s.getPropertyValue('--bg-canvas').trim().toLowerCase(),
        accent: s.getPropertyValue('--accent').trim().toLowerCase(),
      };
    });
    if (lightTokens.bg !== '#ededef' || lightTokens.accent !== '#628574') {
      throw new Error(`T07 light theme tokens mismatch: ${JSON.stringify(lightTokens)}`);
    }

    // Export in Light theme
    await page.click('[data-testid="btn-open-preview"]');
    const lightExp = await saveViaDownload(page, 't07_light');
    const lightHash = sha256File(lightExp.outPath);

    // Return, switch to Dark theme, verify tokens, export again -> must be byte-identical
    await page.click('[data-testid="btn-back-to-viewer"]');
    await page.click('[data-testid="btn-theme-toggle"]');
    await page.waitForTimeout(100);
    const darkTokens = await page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      return {
        bg: s.getPropertyValue('--bg-canvas').trim().toLowerCase(),
        accent: s.getPropertyValue('--accent').trim().toLowerCase(),
      };
    });
    if (darkTokens.bg !== '#292b2f' || darkTokens.accent !== '#a1c4b1') {
      throw new Error(`T07 dark theme tokens mismatch: ${JSON.stringify(darkTokens)}`);
    }
    await page.screenshot({ path: resolve(SHOTS, 'm2-editor-dark.png') });

    await page.click('[data-testid="btn-open-preview"]');
    const darkExp = await saveViaDownload(page, 't07_dark');
    const darkHash = sha256File(darkExp.outPath);
    if (lightHash !== darkHash) {
      throw new Error('T07 CRITICAL: Light vs Dark theme export bytes differ!');
    }

    // Return to light theme and verify 4 responsive viewports
    await page.click('[data-testid="btn-back-to-viewer"]');
    await page.click('[data-testid="btn-theme-toggle"]');
    await page.waitForTimeout(100);
    await page.screenshot({ path: resolve(SHOTS, 'm2-editor-light.png') });

    const viewports = [
      { name: 'narrow-320x568', width: 320, height: 568 },
      { name: 'iphone-390x844', width: 390, height: 844 },
      { name: 'landscape-844x390', width: 844, height: 390 },
      { name: 'desktop-1280x800', width: 1280, height: 800 },
    ];
    const layoutChecks = [];
    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(80);
      const canvasBox = await page.locator('[data-testid="photo-canvas"]').boundingBox();
      const dockBox = await page.locator('.pm-dock-pill').boundingBox();
      if (!canvasBox || !dockBox || canvasBox.width < 60 || canvasBox.height < 60) {
        throw new Error(`T07 viewport ${vp.name} invalid layout: ${JSON.stringify({ canvasBox, dockBox })}`);
      }
      if (dockBox.y + dockBox.height > vp.height + 2) {
        throw new Error(`T07 viewport ${vp.name} dock overflows bottom: ${JSON.stringify(dockBox)}`);
      }
      // Verify dock does not overlap photo canvas
      const overlaps =
        canvasBox.x < dockBox.x + dockBox.width &&
        canvasBox.x + canvasBox.width > dockBox.x &&
        canvasBox.y < dockBox.y + dockBox.height &&
        canvasBox.y + canvasBox.height > dockBox.y;
      if (overlaps) {
        throw new Error(`T07 viewport ${vp.name} dock overlaps canvas!`);
      }
      if (vp.name === 'desktop-1280x800') {
        await page.screenshot({ path: resolve(SHOTS, 'm2-editor-desktop.png') });
      }
      layoutChecks.push({ viewport: vp.name, canvasBox, dockBox, overlap: false });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(80);

    report.results.T07 = {
      status: 'passed',
      lightTokens,
      darkTokens,
      themeExportByteIdentical: true,
      responsiveViewports: layoutChecks.map((l) => l.viewport),
    };

    // ================= T08: Compare, Original filter, Undo, Redo, Reset, Continuous drag = 1 undo =================
    await loadPhoto(page, 's1_4000x3000_grid.jpg');
    const origStatsT08 = await sampleCanvasStats(page);

    // 1. Crop to 1:1 and apply
    await page.click('[data-testid="tool-crop"]');
    await page.click('[data-testid="crop-aspect-1:1"]');
    await page.click('[data-testid="crop-apply"]');
    const dimsAfterCrop = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (dimsAfterCrop !== '3000 × 3000') {
      throw new Error(`T08 expected 3000 × 3000 after 1:1 crop, got ${dimsAfterCrop}`);
    }

    // 2. Filter apricot
    await page.click('[data-testid="filter-card-apricot"]');

    // 3. Adjust brightness via real continuous pointer drag across 8 steps -> must count as ONE undo step
    await page.click('[data-testid="tool-adjust"]');
    const sliderBox = await page.locator('[data-testid="slider-brightness"]').boundingBox();
    if (!sliderBox) throw new Error('T08 brightness slider not found');
    const cy = sliderBox.y + sliderBox.height / 2;
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.5, cy);
    await page.mouse.down();
    const dragStartT = performance.now();
    for (let s = 1; s <= 8; s++) {
      await page.mouse.move(
        sliderBox.x + sliderBox.width * (0.5 + 0.04 * s),
        cy,
      );
      await page.waitForTimeout(16);
    }
    const dragStepAvgMs = Math.round(((performance.now() - dragStartT) / 8) * 10) / 10;
    await page.mouse.up();
    await page.waitForTimeout(50);
    const brightAfterDrag = (await page.textContent('[data-testid="value-brightness"]'))?.trim();
    if (!brightAfterDrag || brightAfterDrag === '0') {
      throw new Error(`T08 continuous drag did not move brightness: ${brightAfterDrag}`);
    }

    // 4. Add white frame -> dims become 3360 × 3360
    await page.click('[data-testid="tool-frame"]');
    await page.click('[data-testid="frame-card-white"]');
    const dimsFramed = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (dimsFramed !== '3360 × 3360') {
      throw new Error(`T08 expected 3360 × 3360 with white frame, got ${dimsFramed}`);
    }
    const editedStatsT08 = await sampleCanvasStats(page);

    // 5. Toggle Compare -> shows original uncropped unframed pixels; toggle back -> restores
    await page.click('[data-testid="btn-compare-original"]');
    await page.waitForSelector('[data-testid="compare-indicator"]');
    const compareStatsT08 = await sampleCanvasStats(page);
    if (compareStatsT08.hash !== origStatsT08.hash) {
      throw new Error('T08 Compare did not display exact original photo!');
    }
    await page.click('[data-testid="btn-compare-original"]');
    await page.waitForTimeout(50);
    const restoredStatsT08 = await sampleCanvasStats(page);
    if (restoredStatsT08.hash !== editedStatsT08.hash) {
      throw new Error('T08 Exiting compare did not restore edited state!');
    }

    // 6. Select Original filter -> keeps crop, brightness & frame (dims still 3360 × 3360)
    await page.click('[data-testid="tool-filter"]');
    await page.click('[data-testid="filter-card-original"]');
    const dimsAfterOrigFilter = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    await page.click('[data-testid="tool-adjust"]');
    const brightAfterOrigFilter = (await page.textContent('[data-testid="value-brightness"]'))?.trim();
    if (dimsAfterOrigFilter !== '3360 × 3360' || brightAfterOrigFilter !== brightAfterDrag) {
      throw new Error('T08 Original filter erroneously wiped crop, frame, or adjustments!');
    }

    // 7. Reset photo via secondary menu -> restores 4000 × 3000 -> Undo restores 3360 × 3360!
    await page.click('[data-testid="btn-more-menu"]');
    await page.click('[data-testid="btn-reset-photo"]');
    const dimsAfterReset = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (dimsAfterReset !== '4000 × 3000') {
      throw new Error(`T08 Reset expected 4000 × 3000, got ${dimsAfterReset}`);
    }
    await page.click('[data-testid="btn-undo"]');
    const dimsAfterUndoReset = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (dimsAfterUndoReset !== '3360 × 3360') {
      throw new Error(`T08 Undo reset failed, got ${dimsAfterUndoReset}`);
    }

    // 8. Undo Original filter -> Undo Frame -> Undo continuous brightness drag in ONE step!
    await page.click('[data-testid="btn-undo"]'); // undo original filter
    await page.click('[data-testid="btn-undo"]'); // undo white frame
    const dimsBeforeUndoDrag = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (dimsBeforeUndoDrag !== '3000 × 3000') {
      throw new Error(`T08 Expected 3000 × 3000 before undoing drag, got ${dimsBeforeUndoDrag}`);
    }
    await page.click('[data-testid="btn-undo"]'); // undo ENTIRE continuous drag in ONE click!
    const brightAfterOneUndo = (await page.textContent('[data-testid="value-brightness"]'))?.trim();
    if (brightAfterOneUndo !== '0') {
      throw new Error(`T08 Continuous drag was NOT undone in 1 step! Still: ${brightAfterOneUndo}`);
    }

    // 9. Redo restores brightness; then new edit clears redo stack!
    await page.click('[data-testid="btn-redo"]');
    const brightAfterRedo = (await page.textContent('[data-testid="value-brightness"]'))?.trim();
    if (brightAfterRedo !== brightAfterDrag) {
      throw new Error(`T08 Redo did not restore ${brightAfterDrag}, got ${brightAfterRedo}`);
    }
    await page.click('[data-testid="btn-undo"]');
    await setRangeValue(page, '[data-testid="slider-temperature"]', 15);
    const redoDisabledAfterNewEdit = await page.isDisabled('[data-testid="btn-redo"]');
    if (!redoDisabledAfterNewEdit) {
      throw new Error('T08 New edit did not clear redo stack!');
    }

    report.results.T08 = {
      status: 'passed',
      compareMatchesOriginal: true,
      originalFilterPreservesCropAdjustFrame: true,
      resetUndoable: true,
      continuousDragCollapsedToSingleUndo: true,
      newEditClearedRedo: true,
    };
    report.timings.dragInteractionAvgMs = dragStepAvgMs;

    // ================= T09: Crop 1:1 (3000x3000), edge move, free, flip, 90° rot, straighten, cancel, guard, undo =================
    await loadPhoto(page, 's1_4000x3000_grid.jpg');
    await page.click('[data-testid="tool-crop"]');
    await page.click('[data-testid="crop-aspect-1:1"]');
    await page.screenshot({ path: resolve(SHOTS, 'm2-crop.png') });
    await page.click('[data-testid="crop-apply"]');

    // Export 1:1 centered crop and verify exact 3000x3000 with Pillow
    await page.click('[data-testid="btn-open-preview"]');
    const exp1to1 = await saveViaDownload(page, 't09_1to1_center');
    const info1to1 = verifyImageWithPillow(exp1to1.outPath);
    if (info1to1.width !== 3000 || info1to1.height !== 3000) {
      throw new Error(`T09 centered 1:1 expected 3000x3000, got ${info1to1.width}x${info1to1.height}`);
    }

    // Return to editor and test edge move, free resize, orientation flip, 90° rotate, straighten, cancel
    await page.click('[data-testid="btn-back-to-viewer"]');
    await page.click('[data-testid="tool-crop"]');

    // Drag crop box to left edge -> top-left corner should now contain the red block!
    const cropBoxLoc = await page.locator('[data-testid="crop-box"]').boundingBox();
    if (!cropBoxLoc) throw new Error('T09 crop-box missing');
    await page.mouse.move(
      cropBoxLoc.x + cropBoxLoc.width / 2,
      cropBoxLoc.y + cropBoxLoc.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(cropBoxLoc.x + cropBoxLoc.width / 2 - 120, cropBoxLoc.y + cropBoxLoc.height / 2, { steps: 5 });
    await page.mouse.up();
    await page.click('[data-testid="crop-apply"]');
    const leftEdgeStats = await sampleCanvasStats(page);
    // TL corner of s1_4000x3000_grid is red (225, 45, 45); after moving crop to left edge, TL must be red!
    if (!(leftEdgeStats.corners.tl[0] > 170 && leftEdgeStats.corners.tl[1] < 90)) {
      throw new Error(`T09 edge framing failed, TL pixel=${JSON.stringify(leftEdgeStats.corners.tl)}`);
    }

    // Test free ratio, 4:3 flip portrait, 90° CW rotate, straighten +8°, then CANCEL -> must restore 3000x3000!
    await page.click('[data-testid="tool-crop"]');
    await page.click('[data-testid="crop-aspect-free"]');
    await page.click('[data-testid="crop-aspect-4:3"]');
    await page.click('[data-testid="crop-flip-orientation"]');
    const draftPortraitText = (await page.textContent('[data-testid="crop-draft-dimensions"]')) || '';
    const matchP = draftPortraitText.match(/(\d+)\s*×\s*(\d+)/);
    if (!matchP || Number(matchP[1]) >= Number(matchP[2])) {
      throw new Error(`T09 flip orientation did not make portrait crop: ${draftPortraitText}`);
    }

    // Straighten +10° and rotate 90° CW -> verify zero transparent/black corner leakage
    await page.click('[data-testid="crop-rotate-cw"]');
    await setRangeValue(page, '[data-testid="crop-straighten-slider"]', 10);
    const draftRotatedStats = await sampleCanvasStats(page);
    if (draftRotatedStats.transparentCount > 0) {
      throw new Error('T09 straighten produced transparent empty corners!');
    }

    // Test uncommitted crop guard when switching tool
    await page.click('[data-testid="tool-filter"]');
    await page.waitForSelector('[data-testid="crop-guard-dialog"]');
    await page.click('[data-testid="btn-crop-guard-stay"]');
    await page.click('[data-testid="crop-cancel"]');
    const dimsAfterCancel = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (dimsAfterCancel !== '3000 × 3000') {
      throw new Error(`T09 Cancel did not restore 3000 × 3000, got ${dimsAfterCancel}`);
    }

    // Apply a straightened crop and verify undo reverts it
    await page.click('[data-testid="tool-crop"]');
    await setRangeValue(page, '[data-testid="crop-straighten-slider"]', 6);
    await page.click('[data-testid="crop-apply"]');
    const dimsStraightened = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (dimsStraightened === '3000 × 3000') {
      throw new Error('T09 Straighten apply did not update safe dimensions');
    }
    await page.click('[data-testid="btn-undo"]');
    const dimsUndoCrop = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (dimsUndoCrop !== '3000 × 3000') {
      throw new Error(`T09 Undo crop failed, got ${dimsUndoCrop}`);
    }

    report.results.T09 = {
      status: 'passed',
      centered1to1Export: `${info1to1.width}x${info1to1.height}`,
      edgeMoveVerified: true,
      flipOrientationPortrait: `${matchP[1]}x${matchP[2]}`,
      straightenZeroEmptyCorners: true,
      uncommittedGuardVerified: true,
      cancelAndUndoVerified: true,
    };

    // ================= T10: Launch 3 filters (clear, apricot, silver) @ 0/50/75/100% =================
    await loadPhoto(page, 's5_scene_palette.jpg');
    const s5PhotoId = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
    const thumbIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.pm-thumb-canvas')).map((el) =>
        el.getAttribute('data-thumb-photo-id'),
      ),
    );
    if (thumbIds.length !== 4 || thumbIds.some((id) => id !== s5PhotoId)) {
      throw new Error(`T10 thumbnails do not match current photo: ${JSON.stringify(thumbIds)}`);
    }

    const s5OrigStats = await sampleCanvasStats(page);

    // Switch back and forth across all 3 filters & verify 0% === original (no stacking pollution)
    const filterSamples = {};
    for (const fid of ['clear', 'apricot', 'silver']) {
      await page.click(`[data-testid="filter-card-${fid}"]`);
      await setRangeValue(page, '[data-testid="slider-filter-intensity"]', 0);
      const s0 = await sampleCanvasStats(page);
      if (s0.hash !== s5OrigStats.hash) {
        throw new Error(`T10 ${fid} at 0% did not match original! Stacking pollution detected.`);
      }
      await setRangeValue(page, '[data-testid="slider-filter-intensity"]', 50);
      const s50 = await sampleCanvasStats(page);
      await setRangeValue(page, '[data-testid="slider-filter-intensity"]', 75);
      const s75 = await sampleCanvasStats(page);
      await setRangeValue(page, '[data-testid="slider-filter-intensity"]', 100);
      const s100 = await sampleCanvasStats(page);

      if (fid === 'silver' && s100.maxChromaDiff !== 0) {
        throw new Error(`T10 silver 100% live canvas not strictly neutral gray: maxChromaDiff=${s100.maxChromaDiff}`);
      }
      filterSamples[fid] = { s0: s0.meanRgb, s50: s50.meanRgb, s75: s75.meanRgb, s100: s100.meanRgb, hash75: s75.hash };
    }

    if (
      filterSamples.clear.hash75 === filterSamples.apricot.hash75 ||
      filterSamples.clear.hash75 === filterSamples.silver.hash75 ||
      filterSamples.apricot.hash75 === filterSamples.silver.hash75
    ) {
      throw new Error('T10 Three filters are not distinct at 75%!');
    }

    // Export silver 100% and verify neutral monochrome with Pillow
    await page.click('[data-testid="btn-open-preview"]');
    const silverExp = await saveViaDownload(page, 't10_silver_100');
    const silverInfo = verifyImageWithPillow(silverExp.outPath);
    if (silverInfo.maxChromaDiff > 2) {
      throw new Error(`T10 silver 100% exported JPEG has color cast: maxChromaDiff=${silverInfo.maxChromaDiff}`);
    }
    await page.click('[data-testid="btn-back-to-viewer"]');

    report.results.T10 = {
      status: 'passed',
      thumbnailsMatchCurrentPhoto: true,
      zeroPercentExactOriginal: true,
      silver100LiveMaxChromaDiff: 0,
      silver100JpegMaxChromaDiff: silverInfo.maxChromaDiff,
      filterSamples,
    };

    // ================= T11: Adjustments (brightness, temperature, vibrance) + per-item reset =================
    await loadPhoto(page, 's5_scene_palette.jpg');
    await page.click('[data-testid="tool-adjust"]');
    const baseAdjStats = await sampleCanvasStats(page);

    await setRangeValue(page, '[data-testid="slider-brightness"]', 50);
    const brightHi = await sampleCanvasStats(page);
    await setRangeValue(page, '[data-testid="slider-brightness"]', -50);
    const brightLo = await sampleCanvasStats(page);
    if (!(brightHi.meanRgb[1] > baseAdjStats.meanRgb[1] + 15 && brightLo.meanRgb[1] < baseAdjStats.meanRgb[1] - 15)) {
      throw new Error('T11 brightness extremes did not change luminance as expected');
    }

    await setRangeValue(page, '[data-testid="slider-brightness"]', 25);
    await setRangeValue(page, '[data-testid="slider-temperature"]', 35);
    await setRangeValue(page, '[data-testid="slider-vibrance"]', 30);
    await page.screenshot({ path: resolve(SHOTS, 'm2-adjust.png') });

    // Reset ONLY temperature -> brightness (+25) and vibrance (+30) must remain!
    await page.click('[data-testid="value-temperature"]');
    const bVal = (await page.textContent('[data-testid="value-brightness"]'))?.trim();
    const tVal = (await page.textContent('[data-testid="value-temperature"]'))?.trim();
    const vVal = (await page.textContent('[data-testid="value-vibrance"]'))?.trim();
    if (bVal !== '+25' || tVal !== '0' || vVal !== '+30') {
      throw new Error(`T11 single-item reset failed: b=${bVal}, t=${tVal}, v=${vVal}`);
    }

    // Switch tools & toggle compare -> values persist
    await page.click('[data-testid="tool-filter"]');
    await page.click('[data-testid="btn-compare-original"]');
    await page.click('[data-testid="btn-compare-original"]');
    await page.click('[data-testid="tool-adjust"]');
    const bValAfter = (await page.textContent('[data-testid="value-brightness"]'))?.trim();
    const vValAfter = (await page.textContent('[data-testid="value-vibrance"]'))?.trim();
    if (bValAfter !== '+25' || vValAfter !== '+30') {
      throw new Error('T11 adjustments lost after tool switch / compare');
    }

    report.results.T11 = {
      status: 'passed',
      brightnessRangeVerified: true,
      singleItemResetIsolated: true,
      preservedAcrossToolsAndCompare: true,
    };

    // ================= T12: Frames on 3000x3000 square (white/black 3360x3360, polaroid 3360x3684, none 3000x3000) =================
    await loadPhoto(page, 's1_4000x3000_grid.jpg');
    await page.click('[data-testid="tool-crop"]');
    await page.click('[data-testid="crop-aspect-1:1"]');
    await page.click('[data-testid="crop-apply"]');
    await page.click('[data-testid="tool-frame"]');

    const frameResults = {};
    for (const ftype of ['white', 'black', 'polaroid', 'none']) {
      await page.click(`[data-testid="frame-card-${ftype}"]`);
      await page.waitForTimeout(60);
      if (ftype === 'polaroid') {
        await page.screenshot({ path: resolve(SHOTS, 'm2-frames.png') });
      }
      await page.click('[data-testid="btn-open-preview"]');
      const exp = await saveViaDownload(page, `t12_frame_${ftype}`);
      const info = verifyImageWithPillow(exp.outPath);
      frameResults[ftype] = {
        dims: `${info.width}x${info.height}`,
        topEdge: info.edges.top,
        bottomEdge: info.edges.bottom,
      };
      await page.click('[data-testid="btn-back-to-viewer"]');
    }

    if (
      frameResults.white.dims !== '3360x3360' ||
      frameResults.black.dims !== '3360x3360' ||
      frameResults.polaroid.dims !== '3360x3684' ||
      frameResults.none.dims !== '3000x3000'
    ) {
      throw new Error(`T12 frame dimensions mismatch: ${JSON.stringify(frameResults)}`);
    }
    if (frameResults.white.topEdge[0] < 248 || frameResults.black.topEdge[0] > 8) {
      throw new Error(`T12 frame border color mismatch: ${JSON.stringify(frameResults)}`);
    }

    report.results.T12 = {
      status: 'passed',
      frameResults,
    };

    // ================= T13: Full pipeline export (crop + straighten + apricot + adjust + polaroid) & reopen =================
    await loadPhoto(page, 's5_scene_palette.jpg');
    await page.click('[data-testid="tool-crop"]');
    await page.click('[data-testid="crop-aspect-4:3"]');
    await setRangeValue(page, '[data-testid="crop-straighten-slider"]', 2.5);
    await page.click('[data-testid="crop-apply"]');

    await page.click('[data-testid="tool-filter"]');
    await page.click('[data-testid="filter-card-apricot"]');

    await page.click('[data-testid="tool-adjust"]');
    await setRangeValue(page, '[data-testid="slider-brightness"]', 12);
    await setRangeValue(page, '[data-testid="slider-temperature"]', 8);

    await page.click('[data-testid="tool-frame"]');
    await page.click('[data-testid="frame-card-polaroid"]');

    const editorPlanned = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();

    // Open preview -> verify back preserves params -> re-open -> export
    await page.click('[data-testid="btn-open-preview"]');
    await page.waitForSelector('[data-testid="view-preview"]');
    await page.screenshot({ path: resolve(SHOTS, 'm2-export-preview.png') });
    const previewPlanned = (await page.textContent('[data-testid="export-planned-dimensions"]'))?.trim();
    if (!previewPlanned?.startsWith(editorPlanned || '')) {
      throw new Error(`T13 preview dims ${previewPlanned} != editor dims ${editorPlanned}`);
    }

    await page.click('[data-testid="btn-back-to-viewer"]');
    const editorAfterBack = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (editorAfterBack !== editorPlanned) {
      throw new Error('T13 returning from preview lost edit parameters!');
    }

    await page.click('[data-testid="btn-open-preview"]');
    const fullExp = await saveViaDownload(page, 't13_full_pipeline');
    const fullInfo = verifyImageWithPillow(fullExp.outPath);
    if (`${fullInfo.width} × ${fullInfo.height}` !== editorPlanned) {
      throw new Error(`T13 exported dims ${fullInfo.width}×${fullInfo.height} != planned ${editorPlanned}`);
    }
    // Polaroid border must remain pure white (not tinted by warm apricot filter or +temperature!)
    if (
      fullInfo.edges.bottom[0] < 248 ||
      fullInfo.edges.bottom[1] < 248 ||
      fullInfo.edges.bottom[2] < 248
    ) {
      throw new Error(`T13 polaroid frame tinted by filter/temp: ${JSON.stringify(fullInfo.edges.bottom)}`);
    }
    if (fullInfo.hasGps || fullInfo.exifKeyCount > 0) {
      throw new Error('T13 exported file leaked EXIF/GPS!');
    }

    // Reopen exported copy inside PhotoMagic and verify displayed dimensions match
    await page.click('[data-testid="btn-back-to-viewer"]');
    const beforeReopenId = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
    await page.setInputFiles('[data-testid="input-file-picker"]', fullExp.outPath);
    await page.waitForFunction(
      (oldId) => {
        const el = document.querySelector('[data-testid="photo-canvas"]');
        return el && el.getAttribute('data-photo-id') !== oldId;
      },
      beforeReopenId,
    );
    const reopenDims = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (reopenDims !== editorPlanned) {
      throw new Error(`T13 reopened dims ${reopenDims} != exported ${editorPlanned}`);
    }

    report.results.T13 = {
      status: 'passed',
      plannedDims: editorPlanned,
      exportedDims: `${fullInfo.width}x${fullInfo.height}`,
      polaroidBorderPureWhite: fullInfo.edges.bottom,
      reopenDimsMatched: true,
      exportMs: fullExp.elapsedMs,
    };

    if (
      report.networkAudit.externalRequests.length > 0 ||
      report.networkAudit.uploadRequests.length > 0
    ) {
      throw new Error(`CRITICAL: unexpected network traffic: ${JSON.stringify(report.networkAudit)}`);
    }

    const reportPath = resolve(ARTIFACTS, 'm2-e2e-report.json');
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log('ALL M2 DESKTOP E2E TESTS (T07-T13) PASSED!');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error('M2 E2E FAILED:', err);
  process.exit(1);
});
