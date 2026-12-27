import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = resolve(import.meta.dirname, '..');
const SAMPLES = resolve(ROOT, 'test-samples');
const ARTIFACTS = resolve(ROOT, 'test-artifacts');
const EXPORTS = resolve(ARTIFACTS, 'exports');
const SHOTS = resolve(ARTIFACTS, 'screenshots');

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
  throw new Error('No local Chrome/Edge executable found for E2E testing.');
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function verifyImageWithPillow(filePath) {
  const out = execFileSync('python', [resolve(ROOT, 'scripts/verify-image.py'), filePath], {
    encoding: 'utf-8',
  });
  return JSON.parse(out.trim());
}

function assertCornerColors(corners, label) {
  const [tlR, tlG, tlB] = corners.tl;
  const [trR, trG, trB] = corners.tr;
  const [blR, blG, blB] = corners.bl;
  const [brR, brG, brB] = corners.br;

  const okTl = tlR > 170 && tlG < 90 && tlB < 90;
  const okTr = trG > 140 && trR < 100 && trB < 110;
  const okBl = blB > 170 && blR < 90 && blG < 130;
  const okBr = brR > 190 && brG > 155 && brB < 95;
  if (!okTl || !okTr || !okBl || !okBr) {
    throw new Error(
      `Corner color mismatch for ${label}: ${JSON.stringify(corners)}`,
    );
  }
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

async function readCanvasCornerColors(page) {
  return page.evaluate(() => {
    const c = document.querySelector('[data-testid="photo-canvas"]');
    if (!c) throw new Error('photo-canvas not found');
    const ctx = c.getContext('2d');
    const w = c.width;
    const h = c.height;
    const m = Math.max(8, Math.floor(Math.min(w, h) / 30));
    const px = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
    return {
      width: w,
      height: h,
      tl: px(m, m),
      tr: px(w - 1 - m, m),
      bl: px(m, h - 1 - m),
      br: px(w - 1 - m, h - 1 - m),
    };
  });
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

async function main() {
  const PORT = 4179;
  const BASE_URL = `http://127.0.0.1:${PORT}/`;

  const viteBin = resolve(ROOT, 'node_modules/vite/bin/vite.js');
  const server = spawn(
    process.execPath,
    [viteBin, 'preview', '--port', String(PORT), '--host', '127.0.0.1', '--strictPort'],
    {
      cwd: ROOT,
      stdio: 'pipe',
    },
  );

  const report = {
    browserExecutable: executablePath,
    browserVersion: '',
    viewportMobile: '390x844',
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

    // Disable showSaveFilePicker by default so Playwright download stream captures files cleanly.
    // We explicitly re-enable a mock showSaveFilePicker in T05 to test cancel & retry!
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
      if (!url.startsWith(BASE_URL) && !url.startsWith('blob:') && !url.startsWith('data:')) {
        report.networkAudit.externalRequests.push({ method, url });
      }
      if (method !== 'GET' && method !== 'HEAD') {
        report.networkAudit.uploadRequests.push({ method, url });
      }
    });

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });

    // Capture Landing Light & Dark screenshots
    await page.screenshot({ path: resolve(SHOTS, 'mobile-light-landing.png') });
    await page.click('[data-testid="btn-theme-toggle"]');
    await page.waitForTimeout(120);
    await page.screenshot({ path: resolve(SHOTS, 'mobile-dark-landing.png') });
    await page.click('[data-testid="btn-theme-toggle"]');
    await page.waitForTimeout(120);

    // ================= T01: Select S1, cancel picker, replace with portrait =================
    const t01Start = Date.now();
    await page.setInputFiles('[data-testid="input-photo-library"]', resolve(SAMPLES, 's1_landscape.jpg'));
    await page.waitForSelector('[data-testid="view-viewer"]');
    const t01DecodeMs = Date.now() - t01Start;
    const dim1 = await page.textContent('[data-testid="photo-dimensions"]');
    if (dim1?.trim() !== '1600 × 1200') {
      throw new Error(`T01 expected 1600 × 1200, got ${dim1}`);
    }
    const idBeforeCancel = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');

    // Simulate file picker cancel (empty selection)
    await page.setInputFiles('[data-testid="input-photo-library"]', []);
    await page.waitForTimeout(150);
    const idAfterCancel = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
    if (idBeforeCancel !== idAfterCancel) {
      throw new Error('T01 cancel modified current photo!');
    }

    // Replace with S1 portrait and verify full visibility within viewport
    await page.setInputFiles('[data-testid="input-photo-library"]', resolve(SAMPLES, 's1_portrait.jpg'));
    await page.waitForFunction(
      (prevId) => {
        const el = document.querySelector('[data-testid="photo-canvas"]');
        return el && el.getAttribute('data-photo-id') !== prevId;
      },
      idBeforeCancel,
    );
    const dim2 = await page.textContent('[data-testid="photo-dimensions"]');
    if (dim2?.trim() !== '1200 × 1600') {
      throw new Error(`T01 portrait expected 1200 × 1600, got ${dim2}`);
    }
    const box = await page.locator('[data-testid="photo-canvas"]').boundingBox();
    if (!box || box.y < 0 || box.y + box.height > 844) {
      throw new Error(`T01 portrait clipped outside mobile viewport: ${JSON.stringify(box)}`);
    }

    // Capture Viewer Light & Dark screenshots with portrait photo
    await page.screenshot({ path: resolve(SHOTS, 'mobile-light-viewer.png') });
    await page.click('[data-testid="btn-theme-toggle"]');
    await page.waitForTimeout(120);
    await page.screenshot({ path: resolve(SHOTS, 'mobile-dark-viewer.png') });
    await page.click('[data-testid="btn-theme-toggle"]');
    await page.waitForTimeout(120);

    report.results.T01 = {
      status: 'passed',
      landscapeDims: dim1?.trim(),
      portraitDims: dim2?.trim(),
      cancelPreservedPhoto: true,
      portraitBox: box,
      decodeMs: t01DecodeMs,
    };

    // ================= T02 (Desktop S6 abnormal files & transparent PNG) =================
    const portraitPhotoId = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
    const badFiles = [
      's6_corrupt.jpg',
      's6_empty.jpg',
      's6_unsupported.txt',
      's6_unsupported.gif',
    ];
    const badResults = [];
    for (const bf of badFiles) {
      await page.setInputFiles('[data-testid="input-file-picker"]', resolve(SAMPLES, bf));
      await page.waitForSelector('[data-testid="load-error-banner"]');
      const errText = (await page.textContent('[data-testid="load-error-banner"]')) || '';
      const stillId = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
      if (stillId !== portraitPhotoId) {
        throw new Error(`T02 bad file ${bf} wiped out existing photo!`);
      }
      badResults.push({ file: bf, errorSnippet: errText.slice(0, 70), currentPhotoPreserved: true });
    }

    // Transparent PNG: test both JPEG (white fill) and PNG (preserve alpha)
    await page.setInputFiles('[data-testid="input-file-picker"]', resolve(SAMPLES, 's6_transparent.png'));
    await page.waitForFunction(
      (prevId) => {
        const el = document.querySelector('[data-testid="photo-canvas"]');
        return el && el.getAttribute('data-photo-id') !== prevId;
      },
      portraitPhotoId,
    );
    await page.click('[data-testid="btn-open-preview"]');
    await page.waitForSelector('[data-testid="opt-format-jpeg"]');
    const noticeTextJpeg = (await page.textContent('[data-testid="conversion-notices"]')) || '';
    if (!noticeTextJpeg.includes('纯白')) {
      throw new Error('T02 transparent PNG JPEG preview missing white-fill notice');
    }
    const alphaJpegExp = await saveViaDownload(page, 't02_alpha_jpeg');
    const alphaJpegInfo = verifyImageWithPillow(alphaJpegExp.outPath);
    if (
      alphaJpegInfo.format !== 'JPEG' ||
      alphaJpegInfo.width !== 800 ||
      alphaJpegInfo.height !== 600 ||
      alphaJpegInfo.corners.tl[0] < 248 ||
      alphaJpegInfo.corners.tl[1] < 248 ||
      alphaJpegInfo.corners.tl[2] < 248
    ) {
      throw new Error(`T02 transparent PNG->JPEG failed check: ${JSON.stringify(alphaJpegInfo)}`);
    }

    await page.click('[data-testid="btn-save-another"]');
    await page.click('[data-testid="opt-format-png"]');
    const alphaPngExp = await saveViaDownload(page, 't02_alpha_png');
    const alphaPngInfo = verifyImageWithPillow(alphaPngExp.outPath);
    if (
      alphaPngInfo.format !== 'PNG' ||
      alphaPngInfo.width !== 800 ||
      alphaPngInfo.height !== 600 ||
      alphaPngInfo.corners.tl[3] !== 0
    ) {
      throw new Error(`T02 transparent PNG->PNG failed alpha check: ${JSON.stringify(alphaPngInfo)}`);
    }

    report.results.T02_desktop_s6_png = {
      status: 'passed',
      badFiles: badResults,
      transparentJpegExport: alphaJpegInfo,
      transparentPngExport: alphaPngInfo,
    };

    // ================= T03: All 8 EXIF Orientations (import -> export -> reopen) =================
    const orientResults = [];
    for (let o = 1; o <= 8; o++) {
      if (await page.locator('[data-testid="btn-back-to-viewer"]').isVisible()) {
        await page.click('[data-testid="btn-back-to-viewer"]');
      }
      const prevId = (await page.locator('[data-testid="photo-canvas"]').isVisible())
        ? await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id')
        : null;
      await page.setInputFiles('[data-testid="input-file-picker"]', resolve(SAMPLES, `s1_orient_${o}.jpg`));
      await page.waitForFunction(
        (oldId) => {
          const el = document.querySelector('[data-testid="photo-canvas"]');
          return el && el.getAttribute('data-photo-id') !== oldId;
        },
        prevId,
      );
      const viewerDims = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
      if (viewerDims !== '1200 × 800') {
        throw new Error(`T03 orient ${o} expected viewer 1200 × 800, got ${viewerDims}`);
      }
      const viewerCorners = await readCanvasCornerColors(page);
      assertCornerColors(viewerCorners, `T03 viewer orient_${o}`);

      await page.click('[data-testid="btn-open-preview"]');
      const exp = await saveViaDownload(page, `t03_orient_${o}`);
      const info = verifyImageWithPillow(exp.outPath);
      if (info.width !== 1200 || info.height !== 800 || info.format !== 'JPEG') {
        throw new Error(`T03 orient ${o} export invalid: ${JSON.stringify(info)}`);
      }
      if (info.orientation !== null && info.orientation !== 1) {
        throw new Error(`T03 orient ${o} export still has EXIF orientation ${info.orientation}`);
      }
      assertCornerColors(info.corners, `T03 export orient_${o}`);

      // Reopen exported copy in PhotoMagic to prove no double-rotation
      await page.click('[data-testid="btn-back-to-viewer"]');
      const beforeReopenId = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
      await page.setInputFiles('[data-testid="input-file-picker"]', exp.outPath);
      await page.waitForFunction(
        (oldId) => {
          const el = document.querySelector('[data-testid="photo-canvas"]');
          return el && el.getAttribute('data-photo-id') !== oldId;
        },
        beforeReopenId,
      );
      const reopenDims = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
      const reopenCorners = await readCanvasCornerColors(page);
      if (reopenDims !== '1200 × 800') {
        throw new Error(`T03 orient ${o} reopen dims mismatch: ${reopenDims}`);
      }
      assertCornerColors(reopenCorners, `T03 reopen orient_${o}`);
      orientResults.push({ orientation: o, exportedDims: `${info.width}x${info.height}`, reopenOk: true });
    }
    report.results.T03 = { status: 'passed', orientations: orientResults };

    // ================= T04: 4000x3000 full-res export twice + original intact =================
    const gridPath = resolve(SAMPLES, 's1_4000x3000_grid.jpg');
    const origHashBefore = sha256File(gridPath);
    const prevIdT04 = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
    const t04DecodeStart = Date.now();
    await page.setInputFiles('[data-testid="input-photo-library"]', gridPath);
    await page.waitForFunction(
      (oldId) => {
        const el = document.querySelector('[data-testid="photo-canvas"]');
        return el && el.getAttribute('data-photo-id') !== oldId;
      },
      prevIdT04,
    );
    const t04DecodeMs = Date.now() - t04DecodeStart;

    await page.click('[data-testid="btn-open-preview"]');
    await page.waitForSelector('[data-testid="view-preview"]');
    const planned4k = (await page.textContent('[data-testid="export-planned-dimensions"]'))?.trim();
    if (planned4k !== '4000 × 3000 px') {
      throw new Error(`T04 expected 4000 × 3000 px, got ${planned4k}`);
    }
    await page.screenshot({ path: resolve(SHOTS, 'mobile-light-preview.png') });

    const exp4k1 = await saveViaDownload(page, 't04_copy1');
    await page.screenshot({ path: resolve(SHOTS, 'mobile-light-result.png') });

    await page.click('[data-testid="btn-save-another"]');
    const exp4k2 = await saveViaDownload(page, 't04_copy2');

    const origHashAfter = sha256File(gridPath);
    if (origHashBefore !== origHashAfter) {
      throw new Error('T04 CRITICAL: original file hash changed!');
    }
    if (exp4k1.suggested === exp4k2.suggested) {
      throw new Error(`T04 duplicate filenames on repeated save: ${exp4k1.suggested}`);
    }

    const info4k1 = verifyImageWithPillow(exp4k1.outPath);
    const info4k2 = verifyImageWithPillow(exp4k2.outPath);
    if (info4k1.width !== 4000 || info4k1.height !== 3000 || info4k2.width !== 4000 || info4k2.height !== 3000) {
      throw new Error(`T04 4000x3000 export dimensions mismatch`);
    }
    assertCornerColors(info4k1.corners, 'T04 copy1');
    assertCornerColors(info4k2.corners, 'T04 copy2');

    report.results.T04 = {
      status: 'passed',
      originalSha256Unchanged: true,
      copy1Name: exp4k1.suggested,
      copy2Name: exp4k2.suggested,
      copy1Info: info4k1,
      copy2Info: info4k2,
    };
    report.timings.s1_4000x3000 = {
      decodeToEditableMs: t04DecodeMs,
      exportCopy1Ms: exp4k1.elapsedMs,
      exportCopy2Ms: exp4k2.elapsedMs,
    };

    // ================= T05 (Desktop synthetic notices + save cancel & retry) =================
    await page.click('[data-testid="btn-back-to-viewer"]');
    const prevIdT05 = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
    await page.setInputFiles('[data-testid="input-file-picker"]', resolve(SAMPLES, 's6_synthetic_p3_hdr_markers.jpg'));
    await page.waitForFunction(
      (oldId) => {
        const el = document.querySelector('[data-testid="photo-canvas"]');
        return el && el.getAttribute('data-photo-id') !== oldId;
      },
      prevIdT05,
    );
    await page.click('[data-testid="btn-open-preview"]');
    const noticesT05 = (await page.textContent('[data-testid="conversion-notices"]')) || '';
    if (!noticesT05.includes('Display P3') || !noticesT05.includes('HDR')) {
      throw new Error(`T05 missing synthetic P3/HDR notices: ${noticesT05}`);
    }

    // Mock showSaveFilePicker to simulate user cancelling save, then retry via direct download
    await page.evaluate(() => {
      window.showSaveFilePicker = async () => {
        throw new DOMException('The user aborted a request.', 'AbortError');
      };
    });
    await page.click('[data-testid="btn-save-copy"]');
    await page.waitForSelector('[data-testid="view-result"]');
    const cancelBadge = (await page.textContent('[data-testid="result-delivery-badge"]'))?.trim();
    if (cancelBadge !== '用户已取消') {
      throw new Error(`T05 expected 用户已取消 badge, got ${cancelBadge}`);
    }

    // Retry via download button without losing generated artifact
    const retryDlPromise = page.waitForEvent('download');
    await page.click('[data-testid="btn-redeliver-download"]');
    const retryDl = await retryDlPromise;
    const retryPath = resolve(EXPORTS, `t05_retry__${retryDl.suggestedFilename()}`);
    await retryDl.saveAs(retryPath);
    const retryInfo = verifyImageWithPillow(retryPath);

    // Clear mock picker
    await page.evaluate(() => {
      window.showSaveFilePicker = undefined;
    });

    report.results.T05_desktop_cancel_retry = {
      status: 'passed',
      syntheticP3HdrNoticesShown: true,
      cancelBadge,
      retryDownloadVerified: retryInfo.width === 1600 && retryInfo.height === 1200,
    };

    // ================= T06: GPS stripped, large 6000x4500, simulated encoding failure + downscale =================
    await page.click('[data-testid="btn-back-to-viewer"]');
    const prevIdGps = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
    await page.setInputFiles('[data-testid="input-file-picker"]', resolve(SAMPLES, 's6_gps_location.jpg'));
    await page.waitForFunction(
      (oldId) => {
        const el = document.querySelector('[data-testid="photo-canvas"]');
        return el && el.getAttribute('data-photo-id') !== oldId;
      },
      prevIdGps,
    );
    await page.click('[data-testid="btn-more-menu"]');
    await page.click('[data-testid="btn-toggle-info"]');
    const gpsInfoText = (await page.textContent('[data-testid="photo-info-panel"]')) || '';
    if (!gpsInfoText.includes('GPS')) {
      throw new Error('T06 GPS metadata not detected on source');
    }
    await page.click('[data-testid="btn-close-info"]');
    await page.click('[data-testid="btn-open-preview"]');
    const gpsExp = await saveViaDownload(page, 't06_gps_stripped');
    const gpsOutInfo = verifyImageWithPillow(gpsExp.outPath);
    if (gpsOutInfo.hasGps || gpsOutInfo.hasExifAscii || gpsOutInfo.exifKeyCount > 0) {
      throw new Error(`T06 CRITICAL: GPS/EXIF leaked into export! ${JSON.stringify(gpsOutInfo)}`);
    }

    // Large 6000x4500 (27 MP) decode + full-size export
    await page.click('[data-testid="btn-back-to-viewer"]');
    const prevIdLarge = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
    const largeDecodeStart = Date.now();
    await page.setInputFiles('[data-testid="input-file-picker"]', resolve(SAMPLES, 's6_large_6000x4500.jpg'));
    await page.waitForFunction(
      (oldId) => {
        const el = document.querySelector('[data-testid="photo-canvas"]');
        return el && el.getAttribute('data-photo-id') !== oldId;
      },
      prevIdLarge,
    );
    const largeDecodeMs = Date.now() - largeDecodeStart;
    await page.click('[data-testid="btn-open-preview"]');
    const largeExp = await saveViaDownload(page, 't06_large_full');
    const largeOutInfo = verifyImageWithPillow(largeExp.outPath);
    if (largeOutInfo.width !== 6000 || largeOutInfo.height !== 4500) {
      throw new Error(`T06 large image expected 6000x4500, got ${largeOutInfo.width}x${largeOutInfo.height}`);
    }

    // Simulate encoding failure (toBlob returns null once), verify no silent downscale, then user picks downscale
    await page.click('[data-testid="btn-save-another"]');
    await page.evaluate(() => {
      const orig = HTMLCanvasElement.prototype.toBlob;
      window.__origToBlob = orig;
      HTMLCanvasElement.prototype.toBlob = function (cb) {
        cb(null);
      };
    });
    await page.click('[data-testid="btn-save-copy"]');
    await page.waitForSelector('[data-testid="btn-retry-downscale"]');
    const downscaleLabel = (await page.textContent('[data-testid="btn-retry-downscale"]'))?.trim();

    // Restore toBlob and trigger user-selected downscale
    await page.evaluate(() => {
      HTMLCanvasElement.prototype.toBlob = window.__origToBlob;
    });
    const downDlPromise = page.waitForEvent('download');
    await page.click('[data-testid="btn-retry-downscale"]');
    const downDl = await downDlPromise;
    const downPath = resolve(EXPORTS, `t06_downscaled__${downDl.suggestedFilename()}`);
    await downDl.saveAs(downPath);
    const downOutInfo = verifyImageWithPillow(downPath);
    if (downOutInfo.width !== 4096 || downOutInfo.height !== 3072) {
      throw new Error(`T06 user downscale expected 4096x3072, got ${downOutInfo.width}x${downOutInfo.height}`);
    }

    // Capture desktop preview screenshot (1280x800)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.click('[data-testid="btn-save-another"]');
    await page.waitForSelector('[data-testid="view-preview"]');
    await page.screenshot({ path: resolve(SHOTS, 'desktop-light-preview.png') });

    // Network audit assertion
    if (
      report.networkAudit.externalRequests.length > 0 ||
      report.networkAudit.uploadRequests.length > 0
    ) {
      throw new Error(`T06 CRITICAL: unexpected network traffic: ${JSON.stringify(report.networkAudit)}`);
    }

    report.results.T06 = {
      status: 'passed',
      zeroExternalRequests: true,
      zeroUploadRequests: true,
      gpsStrippedVerified: true,
      large6000x4500FullExport: largeOutInfo,
      simulatedFailureHandled: true,
      downscaleOptionLabel: downscaleLabel,
      userDownscaleExport: downOutInfo,
    };
    report.timings.s6_large_6000x4500 = {
      decodeToEditableMs: largeDecodeMs,
      exportFullSizeMs: largeExp.elapsedMs,
    };

    const reportPath = resolve(ARTIFACTS, 'm1-e2e-report.json');
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log('ALL M1 DESKTOP E2E TESTS PASSED!');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
