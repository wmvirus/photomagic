import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = resolve(import.meta.dirname, '..');
const SAMPLES = resolve(ROOT, 'test-samples');
const ARTIFACTS = resolve(ROOT, 'test-artifacts');
const EXPORTS = resolve(ARTIFACTS, 'm3-exports');
const SHOTS = resolve(ARTIFACTS, 'm3-screenshots');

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
  throw new Error('No local Chrome/Edge executable found for M3 E2E testing.');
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

async function loadPhotoWaitReady(page, sampleName) {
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
  await page.waitForFunction(
    () => {
      const pill = document.querySelector('[data-testid="auto-summary-pill"]');
      const st = pill?.getAttribute('data-auto-status');
      return st === 'ready' || st === 'failed';
    },
  );
  await page.waitForTimeout(80);
}

async function sampleCanvasMean(page) {
  return page.evaluate(() => {
    const c = document.querySelector('[data-testid="photo-canvas"]');
    const ctx = c.getContext('2d');
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let sum = 0;
    let cnt = 0;
    for (let i = 0; i < data.length; i += 64) {
      sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      cnt += 1;
    }
    return Math.round((sum / Math.max(1, cnt)) * 100) / 100;
  });
}

async function main() {
  const PORT = 4185;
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
    browserVersion: '',
    networkAudit: { totalRequests: 0, externalRequests: [], uploadRequests: [] },
    results: {},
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

    // ==================== T14: S3 upright vs +/-2° sea horizon & front building + independent toggle ====================
    const t14Cases = [
      { file: 's3_sea_0.jpg', expectRecommended: false },
      { file: 's3_sea_cw2.jpg', expectRecommended: true, expectedDeg: -2.0 },
      { file: 's3_sea_ccw2.jpg', expectRecommended: true, expectedDeg: 2.0 },
      { file: 's3_building_0.jpg', expectRecommended: false },
      { file: 's3_building_cw2.jpg', expectRecommended: true, expectedDeg: -2.0 },
      { file: 's3_building_ccw2.jpg', expectRecommended: true, expectedDeg: 2.0 },
    ];
    const t14Summary = [];
    for (const c of t14Cases) {
      await loadPhotoWaitReady(page, c.file);
      const pillText = (await page.textContent('[data-testid="auto-summary-pill"]'))?.trim() || '';
      const dimsAuto = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim() || '';
      await page.click('[data-testid="auto-summary-pill"]');
      await page.waitForSelector('[data-testid="auto-adjust-drawer"]');
      const checked = await page.getAttribute('[data-testid="toggle-auto-straighten"]', 'aria-checked');
      const valText = (await page.locator('[data-testid="auto-straighten-val"]').isVisible())
        ? (await page.textContent('[data-testid="auto-straighten-val"]'))?.trim()
        : null;

      if (c.file === 's3_sea_cw2.jpg') {
        await page.screenshot({ path: resolve(SHOTS, 'm3-auto-drawer-sea.png') });
      }

      if (c.expectRecommended) {
        if (checked !== 'true' || !valText) {
          throw new Error(`T14 ${c.file} expected auto straighten ON, got checked=${checked}, val=${valText}`);
        }
        const parsedDeg = Number(valText.replace('°', ''));
        if (Math.abs(parsedDeg - c.expectedDeg) > 0.5) {
          throw new Error(`T14 ${c.file} angle ${parsedDeg} exceeded 0.5° residual vs ${c.expectedDeg}`);
        }
        // Toggle OFF -> must return to exact full 1200 × 900 framing!
        await page.click('[data-testid="toggle-auto-straighten"]');
        await page.waitForTimeout(60);
        const dimsOff = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
        if (dimsOff !== '1200 × 900') {
          throw new Error(`T14 ${c.file} turning auto straighten OFF did not restore 1200 × 900, got ${dimsOff}`);
        }
        // Toggle ON again -> restores straightened dimensions
        await page.click('[data-testid="toggle-auto-straighten"]');
        await page.waitForTimeout(60);
        const dimsOnAgain = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
        if (dimsOnAgain !== dimsAuto) {
          throw new Error(`T14 ${c.file} re-enabling straighten mismatched dims: ${dimsOnAgain} vs ${dimsAuto}`);
        }
        t14Summary.push({ file: c.file, pillText, suggestedDeg: parsedDeg, dimsAuto, restoredFullOff: true });
      } else {
        if (checked !== 'false' || dimsAuto !== '1200 × 900') {
          throw new Error(`T14 upright ${c.file} falsely auto-straightened! checked=${checked}, dims=${dimsAuto}`);
        }
        t14Summary.push({ file: c.file, pillText, skippedAsExpected: true });
      }
      await page.click('[data-testid="auto-summary-pill"]');
    }
    report.results.T14 = { status: 'passed', cases: t14Summary };

    // ==================== T15: S4 skip traps & S5 exposure control (normal, underexposed, night, backlight) ====================
    const t15S4 = [];
    for (const f of [
      's4_hillside.jpg',
      's4_stairs.jpg',
      's4_upward_building.jpg',
      's4_intentional_tilt.jpg',
      's4_pet_closeup.jpg',
    ]) {
      await loadPhotoWaitReady(page, f);
      const dims = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
      await page.click('[data-testid="auto-summary-pill"]');
      const checked = await page.getAttribute('[data-testid="toggle-auto-straighten"]', 'aria-checked');
      const detail = (await page.textContent('[data-testid="auto-straighten-detail"]'))?.trim();
      if (checked !== 'false' || dims !== '1200 × 900') {
        throw new Error(`T15 S4 trap ${f} falsely straightened! checked=${checked}, dims=${dims}`);
      }
      t15S4.push({ file: f, skipped: true, detail });
      await page.click('[data-testid="auto-summary-pill"]');
    }

    // S5 Exposure checks
    await loadPhotoWaitReady(page, 's5_daylight_normal.jpg');
    await page.click('[data-testid="auto-summary-pill"]');
    const normExpChecked = await page.getAttribute('[data-testid="toggle-auto-exposure"]', 'aria-checked');
    if (normExpChecked !== 'false') {
      throw new Error('T15 normal daylight falsely auto-adjusted exposure');
    }
    await page.click('[data-testid="auto-summary-pill"]');

    await loadPhotoWaitReady(page, 's5_daylight_underexposed.jpg');
    const underMeanAuto = await sampleCanvasMean(page);
    await page.click('[data-testid="auto-summary-pill"]');
    const underExpChecked = await page.getAttribute('[data-testid="toggle-auto-exposure"]', 'aria-checked');
    const underExpVal = (await page.textContent('[data-testid="auto-exposure-val"]'))?.trim();
    if (underExpChecked !== 'true' || !underExpVal?.startsWith('+')) {
      throw new Error(`T15 underexposed daylight did not auto-lift! checked=${underExpChecked}, val=${underExpVal}`);
    }
    await page.screenshot({ path: resolve(SHOTS, 'm3-auto-underexposed.png') });
    // Turn exposure OFF -> mean luminance drops back cleanly
    await page.click('[data-testid="toggle-auto-exposure"]');
    await page.waitForTimeout(80);
    const underMeanOff = await sampleCanvasMean(page);
    if (!(underMeanAuto > underMeanOff + 8)) {
      throw new Error(`T15 underexposed lift too weak or broken: auto=${underMeanAuto}, off=${underMeanOff}`);
    }
    await page.click('[data-testid="auto-summary-pill"]');

    // Night city & Backlight silhouette MUST skip exposure lift
    for (const f of ['s5_night_city.jpg', 's5_backlight_silhouette.jpg']) {
      await loadPhotoWaitReady(page, f);
      await page.click('[data-testid="auto-summary-pill"]');
      const expChecked = await page.getAttribute('[data-testid="toggle-auto-exposure"]', 'aria-checked');
      if (expChecked !== 'false') {
        throw new Error(`T15 ${f} falsely lifted exposure!`);
      }
      await page.click('[data-testid="auto-summary-pill"]');
    }

    report.results.T15 = {
      status: 'passed',
      s4TrapsSkipped: t15S4.length,
      underexposedLift: { val: underExpVal, meanOn: underMeanAuto, meanOff: underMeanOff },
      normalNightBacklightSkipped: true,
    };

    // ==================== T16: Delayed analysis — manual takeover, photo switch, preview/export isolation, analysis failure ====================
    // 16A: Delay analysis -> user manually sets brightness +20 & straighten +5° -> release analysis -> MUST NOT overwrite user values!
    await page.evaluate(() => {
      window.__PM_AUTO_ANALYSIS_HOOK__ = {
        waitForRelease: () =>
          new Promise((resolve) => {
            window.__releaseM3 = resolve;
          }),
      };
    });

    await page.setInputFiles(
      '[data-testid="input-file-picker"]',
      resolve(SAMPLES, 's3_sea_cw2.jpg'),
    );
    await page.waitForSelector('[data-testid="auto-summary-pill"][data-auto-status="pending"]');

    // While pending: user manually sets brightness +20 and applies manual straighten +5°
    await page.click('[data-testid="tool-adjust"]');
    await page.locator('[data-testid="slider-brightness"]').fill('20');
    await page.click('[data-testid="tool-crop"]');
    await page.locator('[data-testid="crop-straighten-slider"]').fill('5');
    await page.click('[data-testid="crop-apply"]');
    const dimsManual = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();

    // Release delayed analysis -> must NOT overwrite manual +5° or brightness +20!
    await page.evaluate(() => {
      window.__releaseM3?.();
      window.__PM_AUTO_ANALYSIS_HOOK__ = undefined;
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="auto-summary-pill"]')
          ?.getAttribute('data-auto-status') === 'ready',
    );
    await page.waitForTimeout(80);
    const dimsAfterLate = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    const brightAfterLate = (await page.textContent('[data-testid="value-brightness"]'))?.trim();
    if (dimsAfterLate !== dimsManual || brightAfterLate !== '+20') {
      throw new Error(`T16A late analysis overwrote user manual edits! dims=${dimsAfterLate} vs ${dimsManual}, bright=${brightAfterLate}`);
    }

    // 16B: Delay analysis on tilted sea -> immediately switch to upright building -> release old analysis -> must NOT contaminate new photo!
    await page.evaluate(() => {
      window.__resolvers = [];
      window.__PM_AUTO_ANALYSIS_HOOK__ = {
        waitForRelease: () =>
          new Promise((resolve) => {
            window.__resolvers.push(resolve);
          }),
      };
    });
    await page.setInputFiles(
      '[data-testid="input-file-picker"]',
      resolve(SAMPLES, 's3_sea_cw2.jpg'),
    );
    await page.waitForSelector('[data-testid="auto-summary-pill"][data-auto-status="pending"]');

    // Switch immediately to upright s3_building_0.jpg
    await page.setInputFiles(
      '[data-testid="input-file-picker"]',
      resolve(SAMPLES, 's3_building_0.jpg'),
    );
    await page.waitForTimeout(100);
    // Release both resolvers -> building_0 must remain 1200 x 900 unstraightened!
    await page.evaluate(() => {
      (window.__resolvers || []).forEach((r) => r());
      window.__PM_AUTO_ANALYSIS_HOOK__ = undefined;
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="auto-summary-pill"]')
          ?.getAttribute('data-auto-status') === 'ready',
    );
    const dimsSwitched = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    if (dimsSwitched !== '1200 × 900') {
      throw new Error(`T16B stale analysis from previous photo contaminated new photo! dims=${dimsSwitched}`);
    }

    // 16C: Delay analysis -> user enters Preview immediately -> release analysis while in Preview -> export MUST remain untouched 1200x900!
    await page.evaluate(() => {
      window.__PM_AUTO_ANALYSIS_HOOK__ = {
        waitForRelease: () =>
          new Promise((resolve) => {
            window.__releasePreviewM3 = resolve;
          }),
      };
    });
    await page.setInputFiles(
      '[data-testid="input-file-picker"]',
      resolve(SAMPLES, 's3_sea_cw2.jpg'),
    );
    await page.waitForSelector('[data-testid="auto-summary-pill"][data-auto-status="pending"]');
    await page.click('[data-testid="btn-open-preview"]');
    await page.waitForSelector('[data-testid="view-preview"]');
    // Release delayed analysis while user is on Preview!
    await page.evaluate(() => {
      window.__releasePreviewM3?.();
      window.__PM_AUTO_ANALYSIS_HOOK__ = undefined;
    });
    await page.waitForTimeout(180);
    const previewDimsUnchanged = (await page.textContent('[data-testid="export-planned-dimensions"]'))?.trim();
    if (previewDimsUnchanged !== '1200 × 900 px') {
      throw new Error(`T16C late analysis mutated confirmed preview! got ${previewDimsUnchanged}`);
    }
    const dl16Promise = page.waitForEvent('download');
    await page.click('[data-testid="btn-save-copy"]');
    const dl16 = await dl16Promise;
    const p16 = resolve(EXPORTS, `t16c_preview_protected__${dl16.suggestedFilename()}`);
    await dl16.saveAs(p16);
    const info16 = verifyImageWithPillow(p16);
    if (info16.width !== 1200 || info16.height !== 900) {
      throw new Error(`T16C exported file was mutated by late analysis: ${JSON.stringify(info16)}`);
    }
    // Returning to viewer shows pending suggestion pill (user can still opt in manually!)
    await page.click('[data-testid="btn-back-to-viewer"]');
    const pendingText = (await page.textContent('[data-testid="auto-summary-pill"]'))?.trim();
    if (!pendingText?.includes('待采用')) {
      throw new Error(`T16C expected pending suggestion badge, got ${pendingText}`);
    }

    // 16D: Simulated analysis failure -> manual editing & export still work cleanly!
    await page.evaluate(() => {
      window.__PM_AUTO_ANALYSIS_HOOK__ = { shouldFail: true };
    });
    await loadPhotoWaitReady(page, 's5_scene_palette.jpg');
    const failStatus = await page.getAttribute('[data-testid="auto-summary-pill"]', 'data-auto-status');
    if (failStatus !== 'failed') {
      throw new Error(`T16D expected failed status, got ${failStatus}`);
    }
    await page.evaluate(() => {
      window.__PM_AUTO_ANALYSIS_HOOK__ = undefined;
    });
    // Manual filter + export works seamlessly despite analysis failure
    await page.click('[data-testid="filter-card-clear"]');
    await page.click('[data-testid="btn-open-preview"]');
    const dlFailPromise = page.waitForEvent('download');
    await page.click('[data-testid="btn-save-copy"]');
    const dlFail = await dlFailPromise;
    const pFail = resolve(EXPORTS, `t16d_after_fail__${dlFail.suggestedFilename()}`);
    await dlFail.saveAs(pFail);
    const infoFail = verifyImageWithPillow(pFail);
    if (infoFail.width !== 1600 || infoFail.height !== 1200) {
      throw new Error(`T16D manual export after analysis failure invalid: ${JSON.stringify(infoFail)}`);
    }

    report.results.T16 = {
      status: 'passed',
      manualTakeoverProtected: true,
      stalePhotoAnalysisDiscarded: true,
      lateAnalysisDidNotMutatePreviewOrExport: true,
      pendingSuggestionShownOnReturn: true,
      manualEditAndExportAfterFailurePassed: true,
    };

    if (
      report.networkAudit.externalRequests.length > 0 ||
      report.networkAudit.uploadRequests.length > 0
    ) {
      throw new Error(`CRITICAL M3 network audit failed: ${JSON.stringify(report.networkAudit)}`);
    }

    writeFileSync(
      resolve(ARTIFACTS, 'm3-e2e-report.json'),
      JSON.stringify(report, null, 2),
      'utf-8',
    );
    console.log('ALL M3 DESKTOP E2E TESTS (T14-T16) PASSED!');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error('M3 E2E FAILED:', err);
  process.exit(1);
});
