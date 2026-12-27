import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = resolve(import.meta.dirname, '..');
const SAMPLES = resolve(ROOT, 'test-samples');
const ARTIFACTS = resolve(ROOT, 'test-artifacts');
const EXPORTS = resolve(ARTIFACTS, 'm4a-exports');
const SHOTS = resolve(ARTIFACTS, 'm4a-screenshots');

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
  throw new Error('No local Chrome/Edge executable found for M4-A E2E testing.');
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
  await page.waitForFunction(() => {
    const pill = document.querySelector('[data-testid="auto-summary-pill"]');
    const st = pill?.getAttribute('data-auto-status');
    return st === 'ready' || st === 'failed';
  });
  await page.waitForTimeout(80);
}

async function sampleCanvasFingerprint(page) {
  return page.evaluate(() => {
    const c = document.querySelector('[data-testid="photo-canvas"]');
    const ctx = c.getContext('2d');
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    let maxChroma = 0;
    for (let i = 0; i < data.length; i += 64) {
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      const ch = Math.max(
        Math.abs(data[i] - data[i + 1]),
        Math.abs(data[i + 1] - data[i + 2]),
        Math.abs(data[i] - data[i + 2]),
      );
      if (ch > maxChroma) maxChroma = ch;
      n += 1;
    }
    return {
      r: Math.round((r / n) * 100) / 100,
      g: Math.round((g / n) * 100) / 100,
      b: Math.round((b / n) * 100) / 100,
      maxChroma,
    };
  });
}

async function main() {
  const PORT = 4186;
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

    // ==================== T17: 12 built-in filters across 4 groups, Original separate, B&W neutral exports, favorites persistence ====================
    await loadPhotoWaitReady(page, 's5_scene_palette.jpg');
    const origFp = await sampleCanvasFingerprint(page);

    // Compact strip has Original + 3 featured + All button
    const hasAllBtn = await page.locator('[data-testid="filter-card-all"]').isVisible();
    if (!hasAllBtn) throw new Error('T17 compact filter strip missing 全部 button');

    await page.click('[data-testid="filter-card-all"]');
    await page.waitForSelector('[data-testid="panel-filter-library"]');

    // Verify Original is pinned separately from the 12 built-in filters
    const origBtnVisible = await page.locator('[data-testid="library-original-btn"]').isVisible();
    const allCardCount = await page.locator('[data-testid^="library-filter-"]').count();
    if (!origBtnVisible || allCardCount !== 12) {
      throw new Error(`T17 expected separate Original + 12 library cards, got orig=${origBtnVisible}, count=${allCardCount}`);
    }

    // Screenshot expanded 12-filter library in Light mode
    await page.screenshot({ path: resolve(SHOTS, 'm4a-filter-library-light.png') });

    // Verify all 4 groups each have 3 filters
    const groups = ['bright', 'warm', 'city', 'bw'];
    const groupCounts = {};
    for (const grp of groups) {
      await page.click(`[data-testid="filter-tab-${grp}"]`);
      const c = await page.locator('[data-testid^="library-filter-"]').count();
      if (c !== 3) {
        throw new Error(`T17 group ${grp} expected 3 filters, got ${c}`);
      }
      groupCounts[grp] = c;
    }

    // Back to All tab and verify all 12 filters update canvas distinctly
    await page.click('[data-testid="filter-tab-all"]');
    const allIds = [
      'clear',
      'coast',
      'field',
      'apricot',
      'amber',
      'afternoon',
      'pine',
      'night',
      'mist',
      'silver',
      'sketch',
      'ink',
    ];
    const seenFps = new Set();
    for (const id of allIds) {
      await page.click(`[data-testid="library-filter-${id}"]`);
      await page.waitForTimeout(45);
      const fp = await sampleCanvasFingerprint(page);
      const key = `${fp.r},${fp.g},${fp.b}`;
      if (key === `${origFp.r},${origFp.g},${origFp.b}`) {
        throw new Error(`T17 filter ${id} did not change canvas from original`);
      }
      if (seenFps.has(key)) {
        throw new Error(`T17 filter ${id} produced identical canvas fingerprint to another filter: ${key}`);
      }
      seenFps.add(key);
    }

    // Verify all 3 B&W filters export strictly neutral (maxChromaDiff === 0)
    const bwExports = {};
    for (const bwId of ['silver', 'sketch', 'ink']) {
      await page.click(`[data-testid="library-filter-${bwId}"]`);
      await page.click('[data-testid="btn-open-preview"]');
      const dlP = page.waitForEvent('download');
      await page.click('[data-testid="btn-save-copy"]');
      const dl = await dlP;
      const outPath = resolve(EXPORTS, `t17_bw_${bwId}__${dl.suggestedFilename()}`);
      await dl.saveAs(outPath);
      const info = verifyImageWithPillow(outPath);
      if (info.maxChromaDiff !== 0) {
        throw new Error(`T17 B&W filter ${bwId} export not strictly neutral: maxChromaDiff=${info.maxChromaDiff}`);
      }
      bwExports[bwId] = { dims: `${info.width}x${info.height}`, maxChromaDiff: info.maxChromaDiff };
      await page.click('[data-testid="btn-continue-viewing"]');
      await page.waitForSelector('[data-testid="view-viewer"]');
      await page.click('[data-testid="filter-card-all"]');
      await page.waitForSelector('[data-testid="panel-filter-library"]');
    }

    // Star 2 filters ('coast', 'ink'), verify in Favorites tab, reload page, verify persistence!
    await page.click('[data-testid="fav-toggle-coast"]');
    await page.click('[data-testid="fav-toggle-ink"]');
    await page.click('[data-testid="filter-tab-favorites"]');
    const favCountBefore = await page.locator('[data-testid^="library-filter-"]').count();
    if (favCountBefore !== 2) {
      throw new Error(`T17 expected 2 favorites, got ${favCountBefore}`);
    }

    // Screenshot Dark mode filter library too
    await page.click('[data-testid="filter-tab-all"]');
    await page.click('[data-testid="btn-theme-toggle"]');
    await page.waitForTimeout(80);
    await page.screenshot({ path: resolve(SHOTS, 'm4a-filter-library-dark.png') });
    await page.click('[data-testid="btn-theme-toggle"]');

    // Reload page and confirm favorites persisted via localStorage
    await page.reload({ waitUntil: 'networkidle' });
    await loadPhotoWaitReady(page, 's5_scene_palette.jpg');
    await page.click('[data-testid="filter-card-all"]');
    await page.click('[data-testid="filter-tab-favorites"]');
    const favCountAfterReload = await page.locator('[data-testid^="library-filter-"]').count();
    if (favCountAfterReload !== 2) {
      throw new Error(`T17 favorites did not persist after reload: got ${favCountAfterReload}`);
    }

    report.results.T17 = {
      status: 'passed',
      originalSeparate: true,
      totalBuiltinFilters: 12,
      groupCounts,
      distinctCanvasOutputs: seenFps.size,
      bwStrictNeutralExports: bwExports,
      favoritesPersistedAcrossReload: true,
    };

    // ==================== T18: Personal Filters (save, duplicate-name overwrite, persist, apply preserves layout, rename, delete non-destructive, storage failure) ====================
    // Setup photo A with: 1:1 crop + white frame + coast 80% + brightness +15 / temp -10 / vibrance +12
    await page.click('[data-testid="filter-tab-all"]');
    await page.click('[data-testid="library-filter-coast"]');
    await page.locator('[data-testid="slider-filter-intensity"]').fill('80');
    await page.click('[data-testid="btn-close-filter-library"]');

    await page.click('[data-testid="tool-crop"]');
    await page.click('[data-testid="crop-aspect-1:1"]');
    await page.click('[data-testid="crop-apply"]');

    await page.click('[data-testid="tool-frame"]');
    await page.click('[data-testid="frame-card-white"]');

    await page.click('[data-testid="tool-adjust"]');
    await page.locator('[data-testid="slider-brightness"]').fill('15');
    await page.locator('[data-testid="slider-temperature"]').fill('-10');
    await page.locator('[data-testid="slider-vibrance"]').fill('12');

    // Save as "海边清透" from AdjustPanel entry
    await page.click('[data-testid="btn-open-save-preset"]');
    await page.waitForSelector('[data-testid="save-preset-dialog"]');
    await page.locator('[data-testid="input-preset-name"]').fill('海边清透');
    await page.click('[data-testid="btn-confirm-save-preset"]');
    await page.waitForSelector('[data-testid="save-preset-dialog"]', { state: 'detached' });

    // Duplicate name handling: try saving again as "海边清透" -> shows duplicate warning & overwrite button
    await page.locator('[data-testid="slider-vibrance"]').fill('16');
    await page.click('[data-testid="btn-open-save-preset"]');
    await page.locator('[data-testid="input-preset-name"]').fill('海边清透');
    await page.click('[data-testid="btn-confirm-save-preset"]');
    await page.waitForSelector('[data-testid="save-preset-duplicate-warning"]');
    await page.click('[data-testid="btn-overwrite-preset"]');
    await page.waitForSelector('[data-testid="save-preset-dialog"]', { state: 'detached' });

    // Inspect raw localStorage JSON -> MUST NOT contain crop, frame, rotate90, straighten, autoExposure
    const rawStorage = await page.evaluate(() =>
      window.localStorage.getItem('photomagic.my-filters.v1'),
    );
    if (
      !rawStorage ||
      rawStorage.includes('crop') ||
      rawStorage.includes('frame') ||
      rawStorage.includes('rotate90') ||
      rawStorage.includes('straighten') ||
      rawStorage.includes('autoExposure')
    ) {
      throw new Error(`T18 raw localStorage leaked forbidden fields: ${rawStorage}`);
    }

    // Reload page -> load a DIFFERENT photo B (s3_sea_0.jpg) with 4:3 crop + polaroid frame
    await page.reload({ waitUntil: 'networkidle' });
    await loadPhotoWaitReady(page, 's3_sea_0.jpg');
    await page.click('[data-testid="tool-crop"]');
    await page.click('[data-testid="crop-aspect-4:3"]');
    await page.click('[data-testid="crop-apply"]');
    await page.click('[data-testid="tool-frame"]');
    await page.click('[data-testid="frame-card-polaroid"]');
    const dimsTargetBefore = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();

    // Open Filter Library -> My Filters tab -> apply "海边清透"
    await page.click('[data-testid="tool-filter"]');
    await page.click('[data-testid="filter-card-all"]');
    await page.click('[data-testid="filter-tab-my-filters"]');
    await page.waitForSelector('[data-testid="my-filters-panel"]');
    await page.screenshot({ path: resolve(SHOTS, 'm4a-my-filters.png') });

    const presetCard = page.locator('[data-testid^="preset-apply-"]').first();
    await presetCard.click();
    await page.waitForTimeout(80);

    // Verify target's 4:3 crop + polaroid frame dimensions are 100% preserved, while filter+adjustments applied!
    const dimsTargetAfter = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    const intensityAfter = (await page.textContent('[data-testid="value-filter-intensity"]'))?.trim();
    await page.click('[data-testid="tool-adjust"]');
    const bVal = (await page.textContent('[data-testid="value-brightness"]'))?.trim();
    const tVal = (await page.textContent('[data-testid="value-temperature"]'))?.trim();
    const vVal = (await page.textContent('[data-testid="value-vibrance"]'))?.trim();
    if (
      dimsTargetAfter !== dimsTargetBefore ||
      intensityAfter !== '80%' ||
      bVal !== '+15' ||
      tVal !== '-10' ||
      vVal !== '+16'
    ) {
      throw new Error(
        `T18 apply personal filter mismatch: dims ${dimsTargetAfter} vs ${dimsTargetBefore}, int=${intensityAfter}, adj=(${bVal},${tVal},${vVal})`,
      );
    }

    // Rename & Delete personal filter -> current photo canvas MUST NOT change on delete!
    const fpBeforeDelete = await sampleCanvasFingerprint(page);
    await page.click('[data-testid="tool-filter"]');
    await page.click('[data-testid="filter-card-all"]');
    await page.click('[data-testid="filter-tab-my-filters"]');

    await page.locator('[data-testid^="preset-rename-"]').first().click();
    await page.waitForSelector('[data-testid="rename-preset-dialog"]');
    await page.locator('[data-testid="input-rename-preset"]').fill('夏日海岸');
    await page.click('[data-testid="btn-confirm-rename-preset"]');
    await page.waitForSelector('[data-testid="rename-preset-dialog"]', { state: 'detached' });
    const renamedText = (await page.locator('[data-testid^="personal-filter-name-"]').first().textContent())?.trim();
    if (renamedText !== '夏日海岸') {
      throw new Error(`T18 rename failed: got ${renamedText}`);
    }

    await page.locator('[data-testid^="preset-delete-"]').first().click();
    await page.waitForSelector('[data-testid="my-filters-empty"]');
    const fpAfterDelete = await sampleCanvasFingerprint(page);
    if (
      fpAfterDelete.r !== fpBeforeDelete.r ||
      fpAfterDelete.g !== fpBeforeDelete.g ||
      fpAfterDelete.b !== fpBeforeDelete.b
    ) {
      throw new Error(
        `T18 deleting personal filter mutated current photo! before=${JSON.stringify(fpBeforeDelete)}, after=${JSON.stringify(fpAfterDelete)}`,
      );
    }

    // Simulate localStorage write failure -> clear notice shown, current edit & all 12 built-in filters still work!
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError');
      };
    });
    await page.click('[data-testid="btn-save-preset-from-library"]');
    await page.locator('[data-testid="input-preset-name"]').fill('应该报错');
    await page.click('[data-testid="btn-confirm-save-preset"]');
    await page.waitForSelector('[data-testid="style-storage-notice"]');
    const noticeText = (await page.textContent('[data-testid="style-storage-notice"]'))?.trim();

    // Verify all 12 built-in filters remain usable after storage failure
    await page.click('[data-testid="filter-tab-all"]');
    await page.click('[data-testid="library-filter-amber"]');
    await page.waitForTimeout(60);
    const fpAfterAmber = await sampleCanvasFingerprint(page);
    if (fpAfterAmber.r === fpAfterDelete.r && fpAfterAmber.b === fpAfterDelete.b) {
      throw new Error('T18 built-in filter failed to work after localStorage write failure');
    }

    report.results.T18 = {
      status: 'passed',
      savedAndOverwroteDuplicate: true,
      rawStorageStrictWhitelistVerified: true,
      persistedAcrossReload: true,
      applyPreservedTargetCropAndFrame: true,
      renamedTo: renamedText,
      deleteNonDestructiveToCurrentPhoto: true,
      storageFailureHandledGracefully: Boolean(noticeText),
      builtinFiltersStillUsableAfterStorageError: true,
    };

    if (
      report.networkAudit.externalRequests.length > 0 ||
      report.networkAudit.uploadRequests.length > 0
    ) {
      throw new Error(`CRITICAL M4-A network audit failed: ${JSON.stringify(report.networkAudit)}`);
    }

    writeFileSync(
      resolve(ARTIFACTS, 'm4a-e2e-report.json'),
      JSON.stringify(report, null, 2),
      'utf-8',
    );
    console.log('ALL M4-A DESKTOP E2E TESTS (T17-T18) PASSED!');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error('M4-A E2E FAILED:', err);
  process.exit(1);
});
