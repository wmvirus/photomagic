import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = resolve(import.meta.dirname, '..');
const SAMPLES = resolve(ROOT, 'test-samples');
const ARTIFACTS = resolve(ROOT, 'test-artifacts');
const EXPORTS = resolve(ARTIFACTS, 'audit-exports');
const SHOTS = resolve(ARTIFACTS, 'audit-screenshots');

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
  throw new Error('No local Chrome/Edge executable found for audit E2E.');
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

async function loadPhotoClean(page, sampleName) {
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

async function dispatchDropFile(page, sampleName, mimeType = 'image/jpeg') {
  const bytes = Array.from(readFileSync(resolve(SAMPLES, sampleName)));
  await page.evaluate(
    ({ fileBytes, name, type }) => {
      const file = new File([new Uint8Array(fileBytes)], name, { type });
      const dt = new DataTransfer();
      dt.items.add(file);
      const app = document.querySelector('.pm-app');
      if (!app) throw new Error('.pm-app not found');
      const evt = new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      });
      app.dispatchEvent(evt);
    },
    { fileBytes: bytes, name: sampleName, type: mimeType },
  );
}

async function main() {
  const PORT = 4183;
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
    fixes: {},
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

    // ==================== PM-003: Same-name overwrite protection (3 paths) ====================
    await loadPhotoClean(page, 's1_landscape.jpg');
    await page.click('[data-testid="btn-open-preview"]');

    // Path 1: Picker returns source filename -> must block BEFORE createWritable()
    await page.evaluate(() => {
      window.__pm003Writes = 0;
      window.showSaveFilePicker = async () => ({
        name: 's1_landscape.jpg',
        async createWritable() {
          window.__pm003Writes += 1;
          return { async write() {}, async close() {} };
        },
      });
    });
    await page.click('[data-testid="btn-save-copy"]');
    await page.waitForSelector('[data-testid="view-result"]');
    const badgeSame = (await page.textContent('[data-testid="result-delivery-badge"]'))?.trim();
    const writesAfterSame = await page.evaluate(() => window.__pm003Writes);
    if (badgeSame !== '已阻止同名覆盖' || writesAfterSame !== 0) {
      throw new Error(`PM-003 same-name guard failed: badge=${badgeSame}, writes=${writesAfterSame}`);
    }

    // Path 2: User picks a distinct copy name -> writes cleanly
    await page.evaluate(() => {
      window.showSaveFilePicker = async () => ({
        name: 's1_landscape_copy_safe.jpg',
        async createWritable() {
          window.__pm003Writes += 1;
          return {
            async write(blob) {
              window.__pm003Bytes = blob.size;
            },
            async close() {},
          };
        },
      });
    });
    await page.click('[data-testid="btn-retry-deliver"]');
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="result-delivery-badge"]')
          ?.textContent?.trim() === '已确认写入',
    );
    const writesAfterRename = await page.evaluate(() => window.__pm003Writes);
    const detailAfterRename = (await page.textContent('[data-testid="result-detail"]')) || '';
    if (writesAfterRename !== 1 || !detailAfterRename.includes('与原图')) {
      throw new Error(`PM-003 renamed save check failed: writes=${writesAfterRename}, detail=${detailAfterRename}`);
    }

    // Path 3: User cancels picker -> zero writes
    await page.click('[data-testid="btn-save-another"]');
    await page.evaluate(() => {
      window.showSaveFilePicker = async () => {
        throw new DOMException('User cancelled', 'AbortError');
      };
    });
    await page.click('[data-testid="btn-save-copy"]');
    await page.waitForSelector('[data-testid="view-result"]');
    const badgeCancel = (await page.textContent('[data-testid="result-delivery-badge"]'))?.trim();
    const writesAfterCancel = await page.evaluate(() => window.__pm003Writes);
    if (badgeCancel !== '用户已取消' || writesAfterCancel !== 1) {
      throw new Error(`PM-003 cancel path failed: badge=${badgeCancel}, writes=${writesAfterCancel}`);
    }
    await page.evaluate(() => {
      window.showSaveFilePicker = undefined;
    });

    report.fixes['PM-003'] = {
      status: 'passed',
      sameNameBlockedBeforeWritable: true,
      renamedTargetConfirmed: true,
      cancelledZeroWrites: true,
    };

    // ==================== PM-004: Export isolation, block drop during export, stale task discard ====================
    await page.click('[data-testid="btn-back-to-viewer"]');
    await loadPhotoClean(page, 's1_landscape.jpg');
    const landscapeId = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
    await page.click('[data-testid="btn-open-preview"]');

    // Hold toBlob callback to simulate slow encoding
    await page.evaluate(() => {
      window.__origToBlob = HTMLCanvasElement.prototype.toBlob;
      window.__pendingBlobCbs = [];
      HTMLCanvasElement.prototype.toBlob = function (cb, type, quality) {
        const self = this;
        window.__pendingBlobCbs.push(() => {
          window.__origToBlob.call(self, cb, type, quality);
        });
      };
    });

    let unexpectedDownload = false;
    const dlListener = () => {
      unexpectedDownload = true;
    };
    page.on('download', dlListener);

    await page.click('[data-testid="btn-save-copy"]');
    await page.waitForSelector('[data-testid="btn-cancel-export"]');

    // Try dropping portrait photo WHILE exporting -> must be ignored!
    await dispatchDropFile(page, 's1_portrait.jpg');
    await page.waitForTimeout(120);
    const idDuringExport = await page.getAttribute('[data-testid="photo-canvas"]', 'data-photo-id');
    if (idDuringExport !== landscapeId) {
      throw new Error('PM-004 CRITICAL: drag-drop replaced photo while export was in progress!');
    }

    // Cancel during encoding, then release delayed toBlob -> must NOT download or switch to result
    await page.click('[data-testid="btn-cancel-export"]');
    await page.evaluate(() => {
      const cbs = window.__pendingBlobCbs || [];
      window.__pendingBlobCbs = [];
      cbs.forEach((fn) => fn());
      HTMLCanvasElement.prototype.toBlob = window.__origToBlob;
    });
    await page.waitForTimeout(200);
    page.off('download', dlListener);
    const stillOnPreview = await page.locator('[data-testid="view-preview"]').isVisible();
    if (unexpectedDownload || !stillOnPreview) {
      throw new Error(`PM-004 late toBlob hijacked session! download=${unexpectedDownload}, preview=${stillOnPreview}`);
    }

    // Phase 2 (delivering): verify OS delivery phase shows honest hint and NO false in-app cancel button
    await page.evaluate(() => {
      window.showSaveFilePicker = () =>
        new Promise((resolve) => {
          window.__resolvePicker = () =>
            resolve({
              name: 's1_landscape_PhotoMagic_ok.jpg',
              async createWritable() {
                return { async write() {}, async close() {} };
              },
            });
        });
    });
    await page.click('[data-testid="btn-save-copy"]');
    await page.waitForSelector('[data-testid="export-os-delivery-hint"]');
    const hasFalseCancel = await page.locator('[data-testid="btn-cancel-export"]').isVisible();
    if (hasFalseCancel) {
      throw new Error('PM-004 false cancel button shown during OS delivery phase!');
    }
    await page.evaluate(() => window.__resolvePicker());
    await page.waitForSelector('[data-testid="view-result"]');
    await page.evaluate(() => {
      window.showSaveFilePicker = undefined;
    });

    report.fixes['PM-004'] = {
      status: 'passed',
      dropBlockedDuringExport: true,
      lateEncodedBlobDiscardedAfterCancel: true,
      osDeliveryNoFalseCancel: true,
    };

    // ==================== PM-005: Unified unsaved edits + crop draft guard on ALL replace paths ====================
    await page.click('[data-testid="btn-back-to-viewer"]');
    await loadPhotoClean(page, 's1_landscape.jpg');

    // Unmodified photo switches cleanly with NO dialog
    await dispatchDropFile(page, 's1_portrait.jpg');
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="photo-dimensions"]')
          ?.textContent?.trim() === '1200 × 1600',
    );
    const dialogOnClean = await page.locator('[data-testid="unsaved-replace-dialog"]').isVisible();
    if (dialogOnClean) {
      throw new Error('PM-005 showed unsaved dialog on unmodified photo!');
    }

    // Edit photo (select silver) -> menu replace triggers guard
    await page.click('[data-testid="filter-card-silver"]');
    await page.click('[data-testid="btn-more-menu"]');
    await page.click('[data-testid="btn-change-photo"]');
    await page.waitForSelector('[data-testid="unsaved-replace-dialog"]');
    await page.click('[data-testid="btn-unsaved-stay"]');
    const stillSilver = await page.getAttribute('[data-testid="filter-card-silver"]', 'aria-checked');
    if (stillSilver !== 'true') {
      throw new Error('PM-005 Stay lost silver filter!');
    }

    // Enter crop with uncommitted 1:1 draft -> drag-drop triggers same guard!
    await page.click('[data-testid="tool-crop"]');
    await page.click('[data-testid="crop-aspect-1:1"]');
    await dispatchDropFile(page, 's1_landscape.jpg');
    await page.waitForSelector('[data-testid="unsaved-replace-dialog"]');
    await page.click('[data-testid="btn-unsaved-stay"]');
    const cropStillOpen = await page.locator('[data-testid="crop-workspace"]').isVisible();
    if (!cropStillOpen) {
      throw new Error('PM-005 drag-drop bypassed or closed crop draft!');
    }

    // Discard & replace with CORRUPT file -> error shown, old photo & crop draft remain intact!
    await dispatchDropFile(page, 's6_corrupt.jpg');
    await page.waitForSelector('[data-testid="unsaved-replace-dialog"]');
    await page.click('[data-testid="btn-unsaved-discard"]');
    await page.waitForSelector('[data-testid="load-error-banner"]');
    const cropStillAfterCorrupt = await page.locator('[data-testid="crop-workspace"]').isVisible();
    if (!cropStillAfterCorrupt) {
      throw new Error('PM-005 corrupt replace wiped old crop draft!');
    }

    // Save-then-replace with dropped landscape photo via UNCONFIRMED browser download:
    // PM-005 #1: MUST NOT auto-replace! Must stay on Result page keeping portrait A + history until explicit confirmation!
    await dispatchDropFile(page, 's1_landscape.jpg');
    await page.waitForSelector('[data-testid="unsaved-replace-dialog"]');
    await page.click('[data-testid="btn-unsaved-save-then-replace"]');
    await page.waitForSelector('[data-testid="save-then-replace-banner"]');
    const dlPromise5 = page.waitForEvent('download');
    await page.click('[data-testid="btn-save-copy"]');
    const dl5 = await dlPromise5;
    await dl5.saveAs(resolve(EXPORTS, `pm005_saved_before_replace__${dl5.suggestedFilename()}`));
    await page.waitForSelector('[data-testid="unconfirmed-replace-notice"]');
    const confirmReplaceBtnVisible = await page.locator('[data-testid="btn-confirm-saved-replace"]').isVisible();
    if (!confirmReplaceBtnVisible) {
      throw new Error('PM-005 #1 unconfirmed download did not require explicit user confirmation!');
    }
    // Returning to editor from unconfirmed download STILL preserves portrait A & its edits/undo!
    await page.click('[data-testid="btn-back-to-viewer"]');
    const stillPortraitDims = (await page.textContent('[data-testid="photo-dimensions"]'))?.trim();
    const undoStillEnabled = !(await page.isDisabled('[data-testid="btn-undo"]'));
    if (stillPortraitDims !== '1200 × 1200' || !undoStillEnabled) {
      throw new Error(`PM-005 #1 unconfirmed download lost photo A or undo! dims=${stillPortraitDims}, undo=${undoStillEnabled}`);
    }
    // Returning to editor and dropping B STILL shows unsaved guard because download was unconfirmed!
    await dispatchDropFile(page, 's1_landscape.jpg');
    await page.waitForSelector('[data-testid="unsaved-replace-dialog"]');
    await page.click('[data-testid="btn-unsaved-save-then-replace"]');
    // Now test CONFIRMED save via showSaveFilePicker -> DOES auto-switch cleanly to landscape!
    await page.evaluate(() => {
      window.showSaveFilePicker = async () => ({
        name: 's1_portrait_confirmed_copy.jpg',
        async createWritable() {
          return { async write() {}, async close() {} };
        },
      });
    });
    await page.click('[data-testid="btn-save-copy"]');
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="photo-dimensions"]')
          ?.textContent?.trim() === '1600 × 1200',
    );
    await page.evaluate(() => {
      window.showSaveFilePicker = undefined;
    });

    // PM-005 #2: History cap (60 entries) -> save confirmed -> drag brightness -> MUST still trigger unsaved guard!
    await loadPhotoClean(page, 's6_transparent.png');
    for (let step = 0; step < 61; step++) {
      await page.click(
        step % 2 === 0
          ? '[data-testid="filter-card-clear"]'
          : '[data-testid="filter-card-silver"]',
      );
    }
    // Confirm save at cap=60
    await page.click('[data-testid="btn-open-preview"]');
    await page.evaluate(() => {
      window.showSaveFilePicker = async () => ({
        name: 's6_cap60_confirmed.jpg',
        async createWritable() {
          return { async write() {}, async close() {} };
        },
      });
    });
    await page.click('[data-testid="btn-save-copy"]');
    await page.waitForSelector('[data-testid="view-result"]');
    await page.evaluate(() => {
      window.showSaveFilePicker = undefined;
    });
    await page.click('[data-testid="btn-continue-viewing"]');

    // Now drag brightness with mouse at history cap=60 -> must mark new unsaved edit!
    await page.click('[data-testid="tool-adjust"]');
    const capSliderBox = await page.locator('[data-testid="slider-brightness"]').boundingBox();
    if (!capSliderBox) throw new Error('PM-005 #2 brightness slider missing');
    const capCy = capSliderBox.y + capSliderBox.height / 2;
    await page.mouse.move(capSliderBox.x + capSliderBox.width * 0.5, capCy);
    await page.mouse.down();
    await page.mouse.move(capSliderBox.x + capSliderBox.width * 0.8, capCy, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(60);

    // Dropping portrait photo MUST trigger unsaved-replace-dialog (NOT silently wipe +31 edit!)
    await dispatchDropFile(page, 's1_portrait.jpg');
    await page.waitForSelector('[data-testid="unsaved-replace-dialog"]');
    await page.click('[data-testid="btn-unsaved-stay"]');

    // Dragging brightness back to exact same value without change should NOT lose guard state; test discard clean
    await dispatchDropFile(page, 's1_portrait.jpg');
    await page.waitForSelector('[data-testid="unsaved-replace-dialog"]');
    await page.click('[data-testid="btn-unsaved-discard"]');
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="photo-dimensions"]')
          ?.textContent?.trim() === '1200 × 1600',
    );

    report.fixes['PM-005'] = {
      status: 'passed',
      cleanPhotoSwitchesDirectly: true,
      menuReplaceGuarded: true,
      dropBlockedCropBypass: true,
      corruptFilePreservedOldCropDraft: true,
      unconfirmedDownloadPreservedOldPhotoAndUndo: true,
      confirmedPickerAutoReplaced: true,
      historyCap61DragStillGuarded: true,
    };

    // ==================== PM-006: Transparent PNG preview toggle & framed alpha preservation ====================
    await loadPhotoClean(page, 's6_transparent.png');
    const pm006Frames = {};
    for (const ftype of ['none', 'white', 'black', 'polaroid']) {
      await page.click('[data-testid="tool-frame"]');
      await page.click(`[data-testid="frame-card-${ftype}"]`);
      await page.click('[data-testid="btn-open-preview"]');

      // Toggle JPEG -> PNG -> JPEG -> PNG to prove reused canvas never locks to opaque black
      await page.click('[data-testid="opt-format-jpeg"]');
      await page.click('[data-testid="opt-format-png"]');
      await page.click('[data-testid="opt-format-jpeg"]');
      await page.click('[data-testid="opt-format-png"]');
      await page.waitForTimeout(80);

      // Inspect live preview canvas pixel inside photo interior corner (must be transparent alpha=0, NOT black!)
      const previewAlpha = await page.evaluate((frameType) => {
        const c = document.querySelector('[data-testid="photo-canvas"]');
        const ctx = c.getContext('2d');
        const pad = frameType === 'none' ? 0 : Math.round(600 * 0.06);
        const px = ctx.getImageData(pad + 12, pad + 12, 1, 1).data;
        const borderPx =
          frameType === 'none'
            ? null
            : Array.from(ctx.getImageData(4, 4, 1, 1).data);
        return { interiorCorner: Array.from(px), borderPx };
      }, ftype);

      if (previewAlpha.interiorCorner[3] !== 0) {
        throw new Error(`PM-006 preview lost alpha for ${ftype}: ${JSON.stringify(previewAlpha)}`);
      }

      if (ftype === 'white') {
        await page.screenshot({ path: resolve(SHOTS, 'm2-02-alpha-white-preview.png') });
      }

      const dlPromise = page.waitForEvent('download');
      await page.click('[data-testid="btn-save-copy"]');
      const dl = await dlPromise;
      const outPath = resolve(EXPORTS, `pm006_${ftype}__${dl.suggestedFilename()}`);
      await dl.saveAs(outPath);
      await page.waitForSelector('[data-testid="view-result"]');

      // Verify exported PNG file with Python Pillow (including interior alpha=0, semi-alpha center, solid frame border)
      const pyVerify = execFileSync(
        'python',
        [
          '-c',
          `import json, sys; from PIL import Image
im = Image.open(sys.argv[1])
pad = 0 if sys.argv[2] == 'none' else round(600 * 0.06)
rgba = im.convert('RGBA')
interior_tl = list(rgba.getpixel((pad + 12, pad + 12)))
center = list(rgba.getpixel((pad + 400, pad + 300)))
border = list(rgba.getpixel((4, 4))) if pad > 0 else None
print(json.dumps({"format": im.format, "mode": im.mode, "size": list(im.size), "interiorTl": interior_tl, "center": center, "border": border}))`,
          outPath,
          ftype,
        ],
        { encoding: 'utf-8' },
      );
      const parsed = JSON.parse(pyVerify.trim());
      if (parsed.format !== 'PNG' || parsed.mode !== 'RGBA' || parsed.interiorTl[3] !== 0) {
        throw new Error(`PM-006 exported PNG failed alpha check for ${ftype}: ${JSON.stringify(parsed)}`);
      }
      if (parsed.center[3] >= 250 || parsed.center[3] <= 180) {
        throw new Error(`PM-006 semi-transparent center alpha corrupted for ${ftype}: ${JSON.stringify(parsed)}`);
      }
      if (ftype === 'white' || ftype === 'polaroid') {
        if (parsed.border[0] !== 255 || parsed.border[1] !== 255 || parsed.border[2] !== 255 || parsed.border[3] !== 255) {
          throw new Error(`PM-006 white/polaroid border not solid white: ${JSON.stringify(parsed)}`);
        }
      }
      if (ftype === 'black') {
        if (parsed.border[0] !== 0 || parsed.border[1] !== 0 || parsed.border[2] !== 0 || parsed.border[3] !== 255) {
          throw new Error(`PM-006 black border not solid black: ${JSON.stringify(parsed)}`);
        }
      }
      pm006Frames[ftype] = parsed;
      await page.click('[data-testid="btn-back-to-viewer"]');
    }

    // PM-006 edge cases: alpha=252 subtle transparency & 4000x3000 1px transparent left column MUST show PNG option & preserve exact pixels!
    await loadPhotoClean(page, 's6_alpha_252.png');
    await page.click('[data-testid="btn-open-preview"]');
    await page.waitForSelector('[data-testid="opt-format-png"]');
    await page.click('[data-testid="opt-format-png"]');
    const dl252Promise = page.waitForEvent('download');
    await page.click('[data-testid="btn-save-copy"]');
    const dl252 = await dl252Promise;
    const p252 = resolve(EXPORTS, `pm006_alpha252__${dl252.suggestedFilename()}`);
    await dl252.saveAs(p252);
    const py252 = JSON.parse(
      execFileSync(
        'python',
        ['-c', 'import json,sys; from PIL import Image; im=Image.open(sys.argv[1]).convert("RGBA"); print(json.dumps({"px": list(im.getpixel((10,10)))}))', p252],
        { encoding: 'utf-8' },
      ).trim(),
    );
    if (py252.px[3] !== 252) {
      throw new Error(`PM-006 alpha=252 lost: ${JSON.stringify(py252)}`);
    }
    await page.click('[data-testid="btn-back-to-viewer"]');

    await loadPhotoClean(page, 's6_alpha_edge_col_4k.png');
    await page.click('[data-testid="btn-open-preview"]');
    await page.waitForSelector('[data-testid="opt-format-png"]');
    await page.click('[data-testid="opt-format-png"]');
    const dlColPromise = page.waitForEvent('download');
    await page.click('[data-testid="btn-save-copy"]');
    const dlCol = await dlColPromise;
    const pCol = resolve(EXPORTS, `pm006_col4k__${dlCol.suggestedFilename()}`);
    await dlCol.saveAs(pCol);
    const pyCol = JSON.parse(
      execFileSync(
        'python',
        ['-c', 'import json,sys; from PIL import Image; im=Image.open(sys.argv[1]).convert("RGBA"); print(json.dumps({"col0": list(im.getpixel((0,1500))), "col5": list(im.getpixel((5,1500)))}))', pCol],
        { encoding: 'utf-8' },
      ).trim(),
    );
    if (pyCol.col0[3] !== 0 || pyCol.col5[3] !== 255) {
      throw new Error(`PM-006 4K 1px transparent column lost: ${JSON.stringify(pyCol)}`);
    }
    await page.click('[data-testid="btn-back-to-viewer"]');

    report.fixes['PM-006'] = {
      status: 'passed',
      framesVerified: pm006Frames,
      alpha252Preserved: py252.px[3] === 252,
      edgeColumn4kPreserved: pyCol.col0[3] === 0,
    };

    // ==================== PM-007: Both large-box visible L-bracket resize AND micro-crop center move ====================
    await loadPhotoClean(page, 's1_4000x3000_grid.jpg');
    await page.click('[data-testid="tool-crop"]');
    await page.click('[data-testid="crop-aspect-free"]');

    // Part A: Full-frame box -> click 9px inward along the visible bottom-right white horizontal arm and drag (-55, -55)
    const fullCropBox = await page.locator('[data-testid="crop-box"]').boundingBox();
    if (!fullCropBox) throw new Error('PM-007 full crop-box missing');
    await page.mouse.move(fullCropBox.x + fullCropBox.width - 9, fullCropBox.y + fullCropBox.height - 2);
    await page.mouse.down();
    await page.mouse.move(fullCropBox.x + fullCropBox.width - 64, fullCropBox.y + fullCropBox.height - 57, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(80);
    const dimsAfterBracketDrag = (await page.textContent('[data-testid="crop-draft-dimensions"]'))?.trim();
    if (!dimsAfterBracketDrag || dimsAfterBracketDrag.includes('4000 × 3000')) {
      throw new Error(`PM-007 visible white L-bracket (9px inward) failed to resize: ${dimsAfterBracketDrag}`);
    }

    // Reset to full frame then test Part B: micro-crop center move
    await page.click('[data-testid="crop-aspect-original"]');
    await page.click('[data-testid="crop-aspect-free"]');

    // Shrink box down to minimum (~320x240, ~28x21 px on 390x844 viewport) via BR handle
    const brBox = await page.locator('[data-testid="crop-handle-br"]').boundingBox();
    const frameBox = await page.locator('.pm-crop-frame-box').boundingBox();
    if (!brBox || !frameBox) throw new Error('PM-007 crop boxes not found');
    await page.mouse.move(brBox.x + brBox.width / 2, brBox.y + brBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(frameBox.x + 2, frameBox.y + 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(80);

    const microDimsBefore = (await page.textContent('[data-testid="crop-draft-dimensions"]'))?.trim();
    const microBoxBefore = await page.locator('[data-testid="crop-box"]').boundingBox();
    if (!microBoxBefore || microBoxBefore.width > 45) {
      throw new Error(`PM-007 failed to shrink micro-crop: ${JSON.stringify(microBoxBefore)}`);
    }

    // Drag from the EXACT CENTER of the micro-crop box by (+90px, +70px)
    const startCx = microBoxBefore.x + microBoxBefore.width / 2;
    const startCy = microBoxBefore.y + microBoxBefore.height / 2;
    await page.mouse.move(startCx, startCy);
    await page.mouse.down();
    await page.mouse.move(startCx + 90, startCy + 70, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(80);

    const microDimsAfter = (await page.textContent('[data-testid="crop-draft-dimensions"]'))?.trim();
    const microBoxAfter = await page.locator('[data-testid="crop-box"]').boundingBox();
    if (
      !microBoxAfter ||
      microDimsAfter !== microDimsBefore ||
      microBoxAfter.x < microBoxBefore.x + 60 ||
      microBoxAfter.y < microBoxBefore.y + 40
    ) {
      throw new Error(
        `PM-007 micro-crop drag failed! before=${microDimsBefore} (${JSON.stringify(microBoxBefore)}), after=${microDimsAfter} (${JSON.stringify(microBoxAfter)})`,
      );
    }
    await page.click('[data-testid="crop-cancel"]');

    report.fixes['PM-007'] = {
      status: 'passed',
      largeBoxVisibleBracketResize: dimsAfterBracketDrag,
      microCropScreenSize: `${Math.round(microBoxBefore.width)}x${Math.round(microBoxBefore.height)}`,
      dimsPreserved: microDimsBefore,
      movedDeltaPx: {
        dx: Math.round(microBoxAfter.x - microBoxBefore.x),
        dy: Math.round(microBoxAfter.y - microBoxBefore.y),
      },
    };

    // ==================== PM-008: Consecutive downscale failures & encoder format mismatch ====================
    await loadPhotoClean(page, 's6_transparent.png'); // 800x600
    await page.click('[data-testid="btn-open-preview"]');

    // 1. 800x600 failure -> offers strictly smaller 600x450; clicking 600x450 and failing AGAIN must REMOVE downscale button!
    await page.evaluate(() => {
      window.__origToBlob8 = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (cb) {
        cb(null);
      };
    });
    await page.click('[data-testid="btn-save-copy"]');
    await page.waitForSelector('[data-testid="btn-retry-downscale"]');
    const down800Label = (await page.textContent('[data-testid="btn-retry-downscale"]'))?.trim();
    if (!down800Label?.includes('600 × 450')) {
      throw new Error(`PM-008 expected 600 × 450 downscale option for 800x600, got ${down800Label}`);
    }
    // Consecutive failure at 600x450 -> cannot downscale further (<=640), so downscale button MUST disappear!
    await page.click('[data-testid="btn-retry-downscale"]');
    await page.waitForTimeout(100);
    const hasRepeatedDownscale = await page.locator('[data-testid="btn-retry-downscale"]').isVisible();
    if (hasRepeatedDownscale) {
      throw new Error('PM-008 consecutive failure still offered repeated downscale button!');
    }

    // 2. Encoder returns PNG bytes when JPEG requested -> MUST error honestly, NOT save .jpg with PNG header!
    await page.click('[data-testid="btn-return-preview"]');
    await page.evaluate(() => {
      HTMLCanvasElement.prototype.toBlob = function (cb) {
        // Always encode PNG regardless of requested mimeType!
        window.__origToBlob8.call(this, cb, 'image/png');
      };
    });
    let mismatchDownloaded = false;
    const mismatchDl = () => {
      mismatchDownloaded = true;
    };
    page.on('download', mismatchDl);
    await page.click('[data-testid="btn-save-copy"]');
    await page.waitForSelector('[data-testid="result-failure-title"]');
    page.off('download', mismatchDl);
    const mismatchTitle = (await page.textContent('[data-testid="result-failure-title"]'))?.trim();
    const hasSwitchPng = await page.locator('[data-testid="btn-switch-format-png"]').isVisible();
    if (mismatchDownloaded || mismatchTitle !== '输出格式校验未通过' || !hasSwitchPng) {
      throw new Error(`PM-008 format mismatch failed: downloaded=${mismatchDownloaded}, title=${mismatchTitle}, hasSwitchPng=${hasSwitchPng}`);
    }

    // Clicking "改按 PNG 导出" succeeds cleanly as a real PNG file
    const pngFallbackPromise = page.waitForEvent('download');
    await page.click('[data-testid="btn-switch-format-png"]');
    const pngFallbackDl = await pngFallbackPromise;
    const pngFallbackPath = resolve(EXPORTS, `pm008_fallback__${pngFallbackDl.suggestedFilename()}`);
    await pngFallbackDl.saveAs(pngFallbackPath);
    const pngFallbackInfo = verifyImageWithPillow(pngFallbackPath);
    if (!pngFallbackDl.suggestedFilename().endsWith('.png') || pngFallbackInfo.format !== 'PNG') {
      throw new Error(`PM-008 PNG fallback invalid: ${JSON.stringify(pngFallbackInfo)}`);
    }

    await page.evaluate(() => {
      HTMLCanvasElement.prototype.toBlob = window.__origToBlob8;
    });

    report.fixes['PM-008'] = {
      status: 'passed',
      downscale800Option: down800Label,
      consecutive600RemovedDownscaleBtn: true,
      formatMismatchBlockedFakeJpg: true,
      pngFallbackVerified: true,
    };

    // ==================== PM-009: 320x568 Crop fit, 375x667 Export CTA above fold, 390 Scroll Cue ====================
    await page.click('[data-testid="btn-back-to-viewer"]');
    await loadPhotoClean(page, 's1_4000x3000_grid.jpg');

    // 1. 390x844 Crop horizontal ratio scroll cue visible
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('[data-testid="tool-crop"]');
    await page.waitForTimeout(100);
    const scrollCueVisible = await page.locator('[data-testid="crop-ratio-scroll-cue"]').isVisible();
    if (!scrollCueVisible) {
      throw new Error('PM-009 ratio scroll cue not visible at 390px width!');
    }

    // 2. 320x568 Narrow Crop: dock bottom & crop controls all fit within 568px viewport!
    await page.setViewportSize({ width: 320, height: 568 });
    await page.waitForTimeout(120);
    await page.screenshot({ path: resolve(SHOTS, 'm2-02-crop-320.png') });
    const dockBox320 = await page.locator('.pm-dock-pill').boundingBox();
    const applyBox320 = await page.locator('[data-testid="crop-apply"]').boundingBox();
    if (!dockBox320 || !applyBox320 || dockBox320.y + dockBox320.height > 568) {
      throw new Error(`PM-009 320x568 crop dock overflows! dock=${JSON.stringify(dockBox320)}`);
    }
    await page.click('[data-testid="crop-cancel"]');

    // 3. 375x667 Export Preview: simplified card puts "另存副本" completely above y=667 & folds routine info!
    await page.setViewportSize({ width: 375, height: 667 });
    await page.click('[data-testid="btn-open-preview"]');
    await page.waitForTimeout(120);
    await page.screenshot({ path: resolve(SHOTS, 'm2-02-export-375.png') });
    const saveBtnBox375 = await page.locator('[data-testid="btn-save-copy"]').boundingBox();
    const detailsOpen = await page.evaluate(
      () => document.querySelector('[data-testid="export-tech-details"]')?.hasAttribute('open') ?? false,
    );
    if (!saveBtnBox375 || saveBtnBox375.y + saveBtnBox375.height > 667) {
      throw new Error(`PM-009 375x667 save button below fold! box=${JSON.stringify(saveBtnBox375)}`);
    }
    if (detailsOpen) {
      throw new Error('PM-009 routine tech details should be collapsed by default!');
    }

    // Also verify P3/HDR warning notices stay immediately visible even when tech details are folded!
    await page.click('[data-testid="btn-back-to-viewer"]');
    await loadPhotoClean(page, 's6_synthetic_p3_hdr_markers.jpg');
    await page.click('[data-testid="btn-open-preview"]');
    const visibleWarnings = (await page.textContent('[data-testid="conversion-notices"]')) || '';
    if (!visibleWarnings.includes('Display P3') || !visibleWarnings.includes('HDR')) {
      throw new Error(`PM-009 important warnings hidden! text=${visibleWarnings}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });

    report.fixes['PM-009'] = {
      status: 'passed',
      crop320DockBottomY: Math.round(dockBox320.y + dockBox320.height),
      export375SaveButtonBottomY: Math.round(saveBtnBox375.y + saveBtnBox375.height),
      routineDetailsCollapsed: true,
      importantWarningsVisible: true,
      ratioScrollCueVisible: true,
    };

    // ==================== Filter Thumbnail & Click Intensity Consistency ====================
    await page.click('[data-testid="btn-back-to-viewer"]');
    await loadPhotoClean(page, 's5_scene_palette.jpg');
    const thumbIntensities = await page.evaluate(() => ({
      clear: document.querySelector('[data-testid="filter-card-clear"] canvas')?.getAttribute('data-thumb-intensity'),
      apricot: document.querySelector('[data-testid="filter-card-apricot"] canvas')?.getAttribute('data-thumb-intensity'),
      silver: document.querySelector('[data-testid="filter-card-silver"] canvas')?.getAttribute('data-thumb-intensity'),
    }));
    await page.click('[data-testid="filter-card-silver"]');
    const silverAppliedVal = (await page.textContent('[data-testid="value-filter-intensity"]'))?.trim();
    await page.click('[data-testid="filter-card-clear"]');
    const clearAppliedVal = (await page.textContent('[data-testid="value-filter-intensity"]'))?.trim();
    await page.click('[data-testid="filter-card-apricot"]');
    const apricotAppliedVal = (await page.textContent('[data-testid="value-filter-intensity"]'))?.trim();

    if (
      thumbIntensities.silver !== '100' ||
      silverAppliedVal !== '100%' ||
      thumbIntensities.clear !== '75' ||
      clearAppliedVal !== '75%' ||
      thumbIntensities.apricot !== '75' ||
      apricotAppliedVal !== '75%'
    ) {
      throw new Error(`Filter thumbnail/apply mismatch: thumbs=${JSON.stringify(thumbIntensities)}, applied=${silverAppliedVal}/${clearAppliedVal}/${apricotAppliedVal}`);
    }

    report.fixes['FILTER_THUMBNAIL_SYNC'] = {
      status: 'passed',
      thumbIntensities,
      appliedIntensities: {
        silver: silverAppliedVal,
        clear: clearAppliedVal,
        apricot: apricotAppliedVal,
      },
    };

    // ==================== PM-010: Real measured drag latency (12MP + apricot 75% + 30 brightness updates) ====================
    await loadPhotoClean(page, 's1_4000x3000_grid.jpg');
    await page.click('[data-testid="filter-card-apricot"]');
    await page.click('[data-testid="tool-adjust"]');
    await page.waitForTimeout(80);

    // Measure actual in-page input-to-putImageData latency over 31 continuous brightness updates during drag
    const perfStats = await page.evaluate(async () => {
      const slider = document.querySelector('[data-testid="slider-brightness"]');
      const canvas = document.querySelector('[data-testid="photo-canvas"]');
      const origPut = CanvasRenderingContext2D.prototype.putImageData;
      const samples = [];
      let pendingStart = null;
      let resolveDraw = null;

      CanvasRenderingContext2D.prototype.putImageData = function (...args) {
        const res = origPut.apply(this, args);
        if (pendingStart !== null && this.canvas === canvas) {
          samples.push(performance.now() - pendingStart);
          pendingStart = null;
          if (resolveDraw) {
            const r = resolveDraw;
            resolveDraw = null;
            r();
          }
        }
        return res;
      };

      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      ).set;

      // Start pointer drag
      slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
      let dragCanvasWidth = 0;

      for (let i = 0; i < 31; i++) {
        const val = -30 + i * 2;
        await new Promise((res) => {
          resolveDraw = res;
          pendingStart = performance.now();
          setter.call(slider, String(val));
          slider.dispatchEvent(new Event('input', { bubbles: true }));
          slider.dispatchEvent(new Event('change', { bubbles: true }));
        });
        if (i === 15) dragCanvasWidth = canvas.width;
      }

      // Release drag -> must restore full 1600px preview resolution
      slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
      await new Promise((r) => setTimeout(r, 60));
      const idleCanvasWidth = canvas.width;

      CanvasRenderingContext2D.prototype.putImageData = origPut;

      // Drop first warm-up sample (matching audit methodology: 30 samples)
      const measured = samples.slice(1).sort((a, b) => a - b);
      const median = measured[Math.floor(measured.length / 2)];
      const p95 = measured[Math.min(measured.length - 1, Math.floor(measured.length * 0.95))];
      return {
        sampleCount: measured.length,
        dragCanvasWidth,
        idleCanvasWidth,
        medianMs: Math.round(median * 10) / 10,
        p95Ms: Math.round(p95 * 10) / 10,
      };
    });

    if (perfStats.dragCanvasWidth > 720 || perfStats.idleCanvasWidth !== 1600) {
      throw new Error(`PM-010 dynamic preview resolution failed: ${JSON.stringify(perfStats)}`);
    }

    report.fixes['PM-010'] = {
      status: 'passed',
      ...perfStats,
    };

    if (
      report.networkAudit.externalRequests.length > 0 ||
      report.networkAudit.uploadRequests.length > 0
    ) {
      throw new Error(`Unexpected network requests: ${JSON.stringify(report.networkAudit)}`);
    }

    writeFileSync(
      resolve(ARTIFACTS, 'audit-e2e-report.json'),
      JSON.stringify(report, null, 2),
      'utf-8',
    );
    console.log('ALL AUDIT REMEDIATION E2E TESTS (PM-003 TO PM-010) PASSED!');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error('AUDIT E2E FAILED:', err);
  process.exit(1);
});
