import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import type {
  EditRecipe,
  ExportMimeType,
  RenderedExportArtifact,
  SaveDeliveryOutcome,
  SourcePhoto,
} from './types/photo';
import { createDefaultRecipe } from './types/photo';
import {
  decodePhotoFile,
  disposeSourcePhoto,
  PhotoDecodeError,
} from './core/decode';
import { formatDisplayName } from './core/formatDetect';
import { CopyNameTracker } from './core/naming';
import { buildConversionNotices } from './core/exportNotices';
import {
  computeOutputDimensions,
  exportPhotoWithRecipe,
  ExportRenderError,
  suggestFallbackLongEdge,
} from './core/pipeline';
import { deliverExportArtifact, getSaveCapabilities } from './core/save';
import { useTheme } from './hooks/useTheme';
import { PhotoCanvas } from './components/PhotoCanvas';
import {
  AlertIcon,
  BackIcon,
  BrandMarkIcon,
  CheckCircleIcon,
  FolderIcon,
  InfoIcon,
  MoonIcon,
  PhotoIcon,
  SunIcon,
} from './components/Icons';

type ViewMode = 'landing' | 'viewer' | 'preview' | 'result';

interface LoadErrorState {
  title: string;
  message: string;
  suggestion: string;
}

interface ExportFailureState {
  message: string;
  code: string;
  suggestedMaxLongEdge: number;
  suggestedWidth: number;
  suggestedHeight: number;
}

const DEFAULT_JPEG_QUALITY = 0.95;
const DEFAULT_JPEG_BACKGROUND = '#FFFFFF';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function decodeRouteLabel(route: SourcePhoto['decodeRoute']): string {
  switch (route) {
    case 'native-bitmap':
      return '浏览器原生解码 (ImageBitmap)';
    case 'native-img':
      return '浏览器原生解码 (Image)';
    case 'libheif-wasm':
      return '本地 libheif WASM 解码';
  }
}

function entrySourceLabel(source: SourcePhoto['entrySource']): string {
  switch (source) {
    case 'photo-library':
      return '选择照片入口';
    case 'file-picker':
      return '从文件选取入口';
    case 'drop':
      return '拖拽导入';
  }
}

export function App() {
  const { theme, toggleTheme } = useTheme();

  const [photo, setPhoto] = useState<SourcePhoto | null>(null);
  const [recipe, setRecipe] = useState<EditRecipe>(() => createDefaultRecipe());
  const [view, setView] = useState<ViewMode>('landing');
  const [showInfoPanel, setShowInfoPanel] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [loadingFileName, setLoadingFileName] = useState('');
  const [loadError, setLoadError] = useState<LoadErrorState | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [exportFormat, setExportFormat] = useState<ExportMimeType>('image/jpeg');
  const [isExporting, setIsExporting] = useState(false);
  const [exportStageText, setExportStageText] = useState('');
  const [exportOutcome, setExportOutcome] = useState<SaveDeliveryOutcome | null>(
    null,
  );
  const [exportFailure, setExportFailure] = useState<ExportFailureState | null>(
    null,
  );
  const [namePreviewTick, setNamePreviewTick] = useState(0);

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const loadRunIdRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const nameTrackerRef = useRef(new CopyNameTracker());
  const currentPhotoRef = useRef<SourcePhoto | null>(null);

  currentPhotoRef.current = photo;

  const saveCaps = useMemo(() => getSaveCapabilities(), []);

  useEffect(() => {
    return () => {
      loadAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      disposeSourcePhoto(currentPhotoRef.current);
    };
  }, []);

  const openPhotoPicker = useCallback(() => {
    photoInputRef.current?.click();
  }, []);

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileLoad = useCallback(
    async (file: File, entrySource: SourcePhoto['entrySource']) => {
      loadAbortRef.current?.abort();
      const abortController = new AbortController();
      loadAbortRef.current = abortController;
      const runId = ++loadRunIdRef.current;

      setLoadError(null);
      setIsLoading(true);
      setLoadingFileName(file.name || '未命名文件');

      try {
        const decoded = await decodePhotoFile(
          file,
          entrySource,
          abortController.signal,
        );

        if (runId !== loadRunIdRef.current) {
          disposeSourcePhoto(decoded);
          return;
        }

        const prevPhoto = currentPhotoRef.current;
        setPhoto(decoded);
        setRecipe(createDefaultRecipe());
        setExportFormat('image/jpeg');
        setExportOutcome(null);
        setExportFailure(null);
        setShowInfoPanel(false);
        setView('viewer');
        setNamePreviewTick((t) => t + 1);

        if (prevPhoto && prevPhoto.id !== decoded.id) {
          disposeSourcePhoto(prevPhoto);
        }
      } catch (err) {
        if (runId !== loadRunIdRef.current) {
          return;
        }
        if (err instanceof PhotoDecodeError) {
          if (err.code === 'ABORTED') {
            return;
          }
          setLoadError({
            title: err.title,
            message: err.message,
            suggestion: err.suggestion,
          });
        } else {
          setLoadError({
            title: '无法读取这张照片',
            message:
              err instanceof Error
                ? err.message
                : '解析所选文件时发生未知错误。',
            suggestion: '请换一张照片，或尝试选择 JPEG / PNG 副本。',
          });
        }
      } finally {
        if (runId === loadRunIdRef.current) {
          setIsLoading(false);
          setLoadingFileName('');
        }
      }
    },
    [],
  );

  const handleCancelLoad = useCallback(() => {
    loadRunIdRef.current += 1;
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    setIsLoading(false);
    setLoadingFileName('');
  }, []);

  const handleInputChange = useCallback(
    (
      e: ChangeEvent<HTMLInputElement>,
      entrySource: SourcePhoto['entrySource'],
    ) => {
      const files = e.currentTarget.files;
      const selected = files && files.length > 0 ? files[0] : null;
      // Always reset input so re-selecting the same file still fires onChange.
      e.currentTarget.value = '';
      if (!selected) {
        return;
      }
      void handleFileLoad(selected, entrySource);
    },
    [handleFileLoad],
  );

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    if (!isDragging) setIsDragging(true);
  }, [isDragging]);

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void handleFileLoad(file, 'drop');
      }
    },
    [handleFileLoad],
  );

  const plannedDimensions = useMemo(() => {
    if (!photo) return null;
    return computeOutputDimensions(photo.width, photo.height, recipe);
  }, [photo, recipe]);

  const nextFilename = useMemo(() => {
    if (!photo) return '';
    void namePreviewTick;
    return nameTrackerRef.current.peekNext(photo.fileName, exportFormat);
  }, [photo, exportFormat, namePreviewTick]);

  const conversionNotices = useMemo(() => {
    if (!photo) return [];
    return buildConversionNotices(photo, {
      format: exportFormat,
      quality: DEFAULT_JPEG_QUALITY,
      jpegBackground: DEFAULT_JPEG_BACKGROUND,
      filename: nextFilename,
    });
  }, [photo, exportFormat, nextFilename]);

  const runExport = useCallback(
    async (opts?: {
      maxLongEdge?: number;
      preferredMethod?: 'auto' | 'download' | 'web-share';
    }) => {
      if (!photo || isExporting) return;

      const abortController = new AbortController();
      exportAbortRef.current = abortController;
      setIsExporting(true);
      setExportFailure(null);
      setExportStageText('正在按原始像素重新编码副本…');

      const recipeSnapshot: EditRecipe = {
        ...recipe,
        crop: { ...recipe.crop },
        adjustments: { ...recipe.adjustments },
        frame: { ...recipe.frame },
      };

      const filename = nameTrackerRef.current.allocate(
        photo.fileName,
        exportFormat,
      );
      setNamePreviewTick((t) => t + 1);

      let artifact: RenderedExportArtifact;
      try {
        artifact = await exportPhotoWithRecipe(
          photo,
          recipeSnapshot,
          {
            format: exportFormat,
            quality: DEFAULT_JPEG_QUALITY,
            jpegBackground: DEFAULT_JPEG_BACKGROUND,
            maxLongEdge: opts?.maxLongEdge,
            filename,
          },
          abortController.signal,
        );
      } catch (err) {
        setIsExporting(false);
        setExportStageText('');
        if (err instanceof ExportRenderError && err.code === 'ABORTED') {
          return;
        }
        const suggestedEdge =
          (err instanceof ExportRenderError && err.suggestedMaxLongEdge) ||
          suggestFallbackLongEdge(photo.width, photo.height);
        const fallbackPlan = computeOutputDimensions(
          photo.width,
          photo.height,
          recipeSnapshot,
          suggestedEdge,
        );
        setExportOutcome(null);
        setExportFailure({
          message:
            err instanceof Error
              ? err.message
              : '生成副本时发生错误，当前照片未受影响。',
          code: err instanceof ExportRenderError ? err.code : 'ENCODE_FAILED',
          suggestedMaxLongEdge: suggestedEdge,
          suggestedWidth: fallbackPlan.width,
          suggestedHeight: fallbackPlan.height,
        });
        setView('result');
        return;
      }

      if (abortController.signal.aborted) {
        setIsExporting(false);
        setExportStageText('');
        return;
      }

      setExportStageText('副本已生成，正在交给系统保存…');
      const outcome = await deliverExportArtifact(
        artifact,
        opts?.preferredMethod ?? 'auto',
      );
      setIsExporting(false);
      setExportStageText('');
      setExportOutcome(outcome);
      setView('result');
    },
    [photo, recipe, exportFormat, isExporting],
  );

  const handleCancelExport = useCallback(() => {
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    setIsExporting(false);
    setExportStageText('');
  }, []);

  const handleRedeliverArtifact = useCallback(
    async (preferredMethod: 'auto' | 'download' | 'web-share') => {
      const artifact = exportOutcome?.artifact;
      if (!artifact || isExporting) return;
      setIsExporting(true);
      setExportStageText('正在交给系统保存…');
      const outcome = await deliverExportArtifact(artifact, preferredMethod);
      setIsExporting(false);
      setExportStageText('');
      setExportOutcome(outcome);
    },
    [exportOutcome, isExporting],
  );

  const themeToggleLabel =
    theme === 'dark' ? '切换浅色外观' : '切换深色外观';

  return (
    <div
      className="pm-app"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Hidden native inputs: primary photo entry & raw file entry (for HEIC originals on iOS) */}
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*,.heic,.heif"
        className="pm-sr-only"
        aria-hidden="true"
        tabIndex={-1}
        data-testid="input-photo-library"
        onChange={(e) => handleInputChange(e, 'photo-library')}
      />
      <input
        ref={fileInputRef}
        type="file"
        className="pm-sr-only"
        aria-hidden="true"
        tabIndex={-1}
        data-testid="input-file-picker"
        onChange={(e) => handleInputChange(e, 'file-picker')}
      />

      <div className="pm-shell">
        {/* Header */}
        <header className="pm-header">
          {view === 'preview' || view === 'result' ? (
            <>
              <button
                type="button"
                className="pm-back-btn"
                onClick={() => setView(photo ? 'viewer' : 'landing')}
                data-testid="btn-back-to-viewer"
              >
                <BackIcon />
                <span>{view === 'preview' ? '返回' : '返回照片'}</span>
              </button>
              <h1 className="pm-header-title">
                {view === 'preview' ? '成片预览' : '保存结果'}
              </h1>
              <div className="pm-header-actions">
                <button
                  type="button"
                  className="pm-icon-btn"
                  onClick={toggleTheme}
                  aria-label={themeToggleLabel}
                  title={themeToggleLabel}
                  data-testid="btn-theme-toggle"
                >
                  {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="pm-brand">
                <BrandMarkIcon className="pm-brand-icon" />
                <h1 className="pm-brand-title">PhotoMagic</h1>
              </div>
              <div className="pm-header-actions">
                <button
                  type="button"
                  className="pm-icon-btn"
                  onClick={toggleTheme}
                  aria-label={themeToggleLabel}
                  title={themeToggleLabel}
                  data-testid="btn-theme-toggle"
                >
                  {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
                </button>
                {photo && view === 'viewer' && (
                  <button
                    type="button"
                    className="pm-cta-pill"
                    onClick={() => {
                      setExportOutcome(null);
                      setExportFailure(null);
                      setView('preview');
                    }}
                    data-testid="btn-open-preview"
                  >
                    预览
                  </button>
                )}
              </div>
            </>
          )}
        </header>

        {/* Non-destructive error banner: keeps current photo intact on bad file input */}
        {loadError && (
          <div
            className="pm-banner pm-banner--error"
            role="alert"
            data-testid="load-error-banner"
          >
            <div className="pm-banner-body">
              <span className="pm-banner-title">{loadError.title}</span>
              <span>{loadError.message}</span>
              <span>{loadError.suggestion}</span>
              <div className="pm-banner-actions">
                <button
                  type="button"
                  className="pm-banner-btn"
                  onClick={openPhotoPicker}
                >
                  换一张照片
                </button>
                <button
                  type="button"
                  className="pm-banner-btn"
                  onClick={() => setLoadError(null)}
                >
                  {photo ? '返回当前照片' : '知道了'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 1. Landing View */}
        {view === 'landing' && (
          <main className="pm-landing" data-testid="view-landing">
            <section
              className={`pm-landing-card${isDragging ? ' pm-landing-card--drag' : ''}`}
            >
              <div className="pm-landing-emblem">
                <BrandMarkIcon />
              </div>
              <h2 className="pm-landing-heading">选择一张照片开始</h2>
              <p className="pm-landing-desc">
                照片仅在本机处理，不上传服务器，另存为独立副本，不覆盖原件。
              </p>
              <div className="pm-landing-actions">
                <button
                  type="button"
                  className="pm-cta-pill pm-cta-pill--lg"
                  onClick={openPhotoPicker}
                  data-testid="btn-select-photo"
                >
                  选择照片
                </button>
                <button
                  type="button"
                  className="pm-btn-ghost"
                  onClick={openFilePicker}
                  data-testid="btn-select-file"
                >
                  <FolderIcon width={17} height={17} />
                  <span>从文件选取（支持原始 HEIC）</span>
                </button>
              </div>
              <p className="pm-landing-footnote">
                支持 JPEG · HEIC · PNG，也可直接拖入照片
              </p>
            </section>
          </main>
        )}

        {/* 2. M1 Photo Viewer */}
        {view === 'viewer' && photo && (
          <main className="pm-editor-main" data-testid="view-viewer">
            <div className="pm-stage">
              <PhotoCanvas
                photo={photo}
                recipe={recipe}
                showCheckerboard={photo.hasAlpha}
              />
            </div>

            <div className="pm-meta-strip" data-testid="photo-meta-strip">
              <span className="pm-meta-pill">
                {formatDisplayName(photo.detectedFormat)}
              </span>
              <span className="pm-meta-pill" data-testid="photo-dimensions">
                {photo.width} × {photo.height}
              </span>
              {photo.exifOrientation !== 1 && (
                <span className="pm-meta-pill pm-meta-pill--accent">
                  方向已归一 (EXIF {photo.exifOrientation})
                </span>
              )}
              {photo.decodeRoute === 'libheif-wasm' && (
                <span className="pm-meta-pill pm-meta-pill--accent">
                  HEIC 本地解码
                </span>
              )}
              {photo.hasAlpha && (
                <span className="pm-meta-pill">含透明背景</span>
              )}
              {(photo.colorProfile === 'display-p3' ||
                photo.colorProfile === 'rec2020' ||
                photo.colorProfile === 'adobe-rgb') && (
                <span className="pm-meta-pill">{photo.colorProfileLabel}</span>
              )}
            </div>

            {showInfoPanel && (
              <section
                className="pm-info-panel"
                aria-label="照片解码信息"
                data-testid="photo-info-panel"
              >
                <dl className="pm-info-grid">
                  <div className="pm-info-item">
                    <dt>文件名</dt>
                    <dd>{photo.fileName}</dd>
                  </div>
                  <div className="pm-info-item">
                    <dt>导入入口</dt>
                    <dd>{entrySourceLabel(photo.entrySource)}</dd>
                  </div>
                  <div className="pm-info-item">
                    <dt>实测格式 / 声明 MIME</dt>
                    <dd>
                      {formatDisplayName(photo.detectedFormat)} /{' '}
                      {photo.declaredMime}
                    </dd>
                  </div>
                  <div className="pm-info-item">
                    <dt>解码路径与耗时</dt>
                    <dd>
                      {decodeRouteLabel(photo.decodeRoute)} · {photo.decodeMs} ms
                    </dd>
                  </div>
                  <div className="pm-info-item">
                    <dt>正向像素尺寸</dt>
                    <dd>
                      {photo.width} × {photo.height} px
                      {photo.rawWidth !== photo.width ||
                      photo.rawHeight !== photo.height
                        ? `（编码 ${photo.rawWidth} × ${photo.rawHeight}）`
                        : ''}
                    </dd>
                  </div>
                  <div className="pm-info-item">
                    <dt>方向与文件大小</dt>
                    <dd>
                      EXIF {photo.exifOrientation} ·{' '}
                      {formatBytes(photo.fileSize)}
                    </dd>
                  </div>
                  <div className="pm-info-item">
                    <dt>色彩配置</dt>
                    <dd>{photo.colorProfileLabel}</dd>
                  </div>
                  <div className="pm-info-item">
                    <dt>附加标记检测</dt>
                    <dd>
                      {[
                        photo.hasGpsMetadata ? '含 GPS（导出时移除）' : null,
                        photo.isHdrSuspected ? '疑似 HDR' : null,
                        photo.isLivePhotoSuspected ? '疑似实况照片' : null,
                        photo.hasAlpha ? '含透明通道' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || '普通静态图像'}
                    </dd>
                  </div>
                </dl>
              </section>
            )}

            <nav className="pm-bottom-dock" aria-label="照片操作">
              <div className="pm-dock-pill">
                <button
                  type="button"
                  className="pm-dock-item"
                  onClick={openPhotoPicker}
                  data-testid="btn-change-photo"
                >
                  <PhotoIcon />
                  <span>换一张</span>
                </button>
                <button
                  type="button"
                  className="pm-dock-item"
                  onClick={openFilePicker}
                  data-testid="btn-change-file"
                >
                  <FolderIcon />
                  <span>选文件</span>
                </button>
                <button
                  type="button"
                  className={`pm-dock-item${showInfoPanel ? ' pm-dock-item--active' : ''}`}
                  aria-pressed={showInfoPanel}
                  onClick={() => setShowInfoPanel((prev) => !prev)}
                  data-testid="btn-toggle-info"
                >
                  <InfoIcon />
                  <span>照片信息</span>
                </button>
              </div>
            </nav>
          </main>
        )}

        {/* 3. Export Preview Screen */}
        {view === 'preview' && photo && plannedDimensions && (
          <main className="pm-export-layout" data-testid="view-preview">
            <div className="pm-export-preview-stage">
              <PhotoCanvas
                photo={photo}
                recipe={recipe}
                flatCorners
                fillBackground={
                  exportFormat === 'image/jpeg'
                    ? DEFAULT_JPEG_BACKGROUND
                    : undefined
                }
                showCheckerboard={
                  photo.hasAlpha && exportFormat === 'image/png'
                }
                ariaLabel={`成片预览：${photo.fileName}，预计输出 ${plannedDimensions.width} 乘 ${plannedDimensions.height} 像素`}
              />
            </div>

            <section className="pm-export-card" aria-label="导出规格与转换说明">
              <div className="pm-spec-row">
                <span className="pm-spec-label">成片尺寸</span>
                <span
                  className="pm-spec-value"
                  data-testid="export-planned-dimensions"
                >
                  {plannedDimensions.width} × {plannedDimensions.height} px
                </span>
              </div>
              <div className="pm-spec-row">
                <span className="pm-spec-label">输出格式</span>
                <span className="pm-spec-value" data-testid="export-format-label">
                  {exportFormat === 'image/png'
                    ? 'PNG（无损保留透明）'
                    : `JPEG（质量 ${Math.round(DEFAULT_JPEG_QUALITY * 100)}%）`}
                </span>
              </div>
              <div className="pm-spec-row">
                <span className="pm-spec-label">副本文件名</span>
                <span
                  className="pm-spec-value"
                  data-testid="export-planned-filename"
                >
                  {nextFilename}
                </span>
              </div>

              {photo.hasAlpha && (
                <div>
                  <div
                    className="pm-spec-label"
                    style={{ fontSize: 12, marginBottom: 8 }}
                  >
                    检测到透明背景，请选择输出方式
                  </div>
                  <div
                    className="pm-format-switch"
                    role="radiogroup"
                    aria-label="透明图片输出格式"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={exportFormat === 'image/jpeg'}
                      className={`pm-format-option${exportFormat === 'image/jpeg' ? ' pm-format-option--selected' : ''}`}
                      onClick={() => setExportFormat('image/jpeg')}
                      data-testid="opt-format-jpeg"
                    >
                      JPEG（纯白铺底）
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={exportFormat === 'image/png'}
                      className={`pm-format-option${exportFormat === 'image/png' ? ' pm-format-option--selected' : ''}`}
                      onClick={() => setExportFormat('image/png')}
                      data-testid="opt-format-png"
                    >
                      PNG（保留透明）
                    </button>
                  </div>
                </div>
              )}

              <div className="pm-notices" data-testid="conversion-notices">
                {conversionNotices.map((notice) => (
                  <div
                    key={notice.id}
                    className={`pm-notice${notice.level === 'warning' ? ' pm-notice--warning' : ''}`}
                  >
                    <div className="pm-notice-title">{notice.title}</div>
                    <div>{notice.detail}</div>
                  </div>
                ))}
              </div>

              <div className="pm-export-actions">
                <button
                  type="button"
                  className="pm-cta-pill pm-cta-pill--lg"
                  disabled={isExporting}
                  onClick={() => void runExport()}
                  data-testid="btn-save-copy"
                >
                  另存副本
                </button>
                {saveCaps.isTouchMobile && saveCaps.canWebShareFiles && (
                  <button
                    type="button"
                    className="pm-btn-secondary"
                    disabled={isExporting}
                    onClick={() =>
                      void runExport({ preferredMethod: 'download' })
                    }
                    data-testid="btn-save-download"
                  >
                    直接下载
                  </button>
                )}
              </div>
            </section>
          </main>
        )}

        {/* 4. Result Screen */}
        {view === 'result' && (
          <main data-testid="view-result">
            <section className="pm-result-card">
              {exportFailure ? (
                <>
                  <div className="pm-result-header">
                    <div className="pm-result-icon pm-result-icon--error">
                      <AlertIcon />
                    </div>
                    <div>
                      <h2 className="pm-result-title">生成副本失败</h2>
                      <p className="pm-result-desc">{exportFailure.message}</p>
                    </div>
                  </div>

                  <div className="pm-stage-list">
                    <div className="pm-stage-row">
                      <span>1. 生成本地副本</span>
                      <span className="pm-stage-badge pm-stage-badge--error">
                        失败
                      </span>
                    </div>
                    <div className="pm-stage-row">
                      <span>2. 交给系统保存</span>
                      <span className="pm-stage-badge pm-stage-badge--warn">
                        未执行
                      </span>
                    </div>
                  </div>

                  <p className="pm-result-desc">
                    原照片与当前编辑状态已完整保留，未进行静默缩图。你可以尝试原尺寸重试，或主动选择降低尺寸后再导出：
                  </p>

                  <div className="pm-export-actions">
                    <button
                      type="button"
                      className="pm-cta-pill pm-cta-pill--lg"
                      onClick={() => void runExport()}
                      data-testid="btn-retry-fullsize"
                    >
                      原尺寸重试
                    </button>
                    <button
                      type="button"
                      className="pm-btn-secondary"
                      onClick={() =>
                        void runExport({
                          maxLongEdge: exportFailure.suggestedMaxLongEdge,
                        })
                      }
                      data-testid="btn-retry-downscale"
                    >
                      降尺寸导出（{exportFailure.suggestedWidth} ×{' '}
                      {exportFailure.suggestedHeight}）
                    </button>
                    <button
                      type="button"
                      className="pm-btn-ghost"
                      onClick={() => setView('preview')}
                      data-testid="btn-return-preview"
                    >
                      返回成片预览
                    </button>
                  </div>
                </>
              ) : exportOutcome ? (
                <>
                  <div className="pm-result-header">
                    <div
                      className={`pm-result-icon ${
                        exportOutcome.status === 'confirmed-saved' ||
                        exportOutcome.status === 'handed-to-system' ||
                        exportOutcome.status === 'handed-to-download'
                          ? 'pm-result-icon--ok'
                          : exportOutcome.status === 'cancelled'
                            ? 'pm-result-icon--warn'
                            : 'pm-result-icon--error'
                      }`}
                    >
                      {exportOutcome.status === 'failed' ||
                      exportOutcome.status === 'cancelled' ? (
                        <AlertIcon />
                      ) : (
                        <CheckCircleIcon />
                      )}
                    </div>
                    <div>
                      <h2
                        className="pm-result-title"
                        data-testid="result-headline"
                      >
                        {exportOutcome.message}
                      </h2>
                      <p
                        className="pm-result-desc"
                        data-testid="result-detail"
                      >
                        {exportOutcome.detail}
                      </p>
                    </div>
                  </div>

                  <div className="pm-stage-list" data-testid="result-stages">
                    <div className="pm-stage-row">
                      <span>1. 本地生成独立副本</span>
                      <span className="pm-stage-badge pm-stage-badge--ok">
                        已完成
                      </span>
                    </div>
                    <div className="pm-stage-row">
                      <span>2. 交给系统保存</span>
                      <span
                        className={`pm-stage-badge ${
                          exportOutcome.status === 'confirmed-saved' ||
                          exportOutcome.status === 'handed-to-system' ||
                          exportOutcome.status === 'handed-to-download'
                            ? 'pm-stage-badge--ok'
                            : exportOutcome.status === 'cancelled'
                              ? 'pm-stage-badge--warn'
                              : 'pm-stage-badge--error'
                        }`}
                        data-testid="result-delivery-badge"
                      >
                        {exportOutcome.status === 'confirmed-saved'
                          ? '已确认写入'
                          : exportOutcome.status === 'handed-to-system'
                            ? '已交由系统（请确认）'
                            : exportOutcome.status === 'handed-to-download'
                              ? '已交由下载（请确认）'
                              : exportOutcome.status === 'cancelled'
                                ? '用户已取消'
                                : '交付失败'}
                      </span>
                    </div>
                  </div>

                  {exportOutcome.artifact && (
                    <div>
                      <div className="pm-spec-row">
                        <span className="pm-spec-label">副本文件名</span>
                        <span
                          className="pm-spec-value"
                          data-testid="result-filename"
                        >
                          {exportOutcome.artifact.filename}
                        </span>
                      </div>
                      <div className="pm-spec-row">
                        <span className="pm-spec-label">输出像素</span>
                        <span
                          className="pm-spec-value"
                          data-testid="result-dimensions"
                        >
                          {exportOutcome.artifact.width} ×{' '}
                          {exportOutcome.artifact.height} px
                          {exportOutcome.artifact.downscaled
                            ? '（已按确认降尺寸）'
                            : ''}
                        </span>
                      </div>
                      <div className="pm-spec-row">
                        <span className="pm-spec-label">格式与大小</span>
                        <span className="pm-spec-value">
                          {exportOutcome.artifact.mimeType === 'image/png'
                            ? 'PNG'
                            : 'JPEG'}{' '}
                          · {formatBytes(exportOutcome.artifact.byteSize)} · 耗时{' '}
                          {exportOutcome.artifact.renderMs} ms
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="pm-export-actions">
                    {(exportOutcome.status === 'cancelled' ||
                      exportOutcome.status === 'failed') &&
                      exportOutcome.artifact && (
                        <>
                          <button
                            type="button"
                            className="pm-cta-pill pm-cta-pill--lg"
                            onClick={() => void handleRedeliverArtifact('auto')}
                            data-testid="btn-retry-deliver"
                          >
                            重新交给系统保存
                          </button>
                          <button
                            type="button"
                            className="pm-btn-secondary"
                            onClick={() =>
                              void handleRedeliverArtifact('download')
                            }
                            data-testid="btn-redeliver-download"
                          >
                            直接下载副本
                          </button>
                        </>
                      )}

                    {exportOutcome.status !== 'cancelled' &&
                      exportOutcome.status !== 'failed' && (
                        <button
                          type="button"
                          className="pm-cta-pill pm-cta-pill--lg"
                          onClick={() => setView('viewer')}
                          data-testid="btn-continue-viewing"
                        >
                          继续查看当前照片
                        </button>
                      )}

                    <button
                      type="button"
                      className="pm-btn-secondary"
                      onClick={() => setView('preview')}
                      data-testid="btn-save-another"
                    >
                      再存一份
                    </button>
                    <button
                      type="button"
                      className="pm-btn-ghost"
                      onClick={openPhotoPicker}
                    >
                      换一张照片
                    </button>
                  </div>
                </>
              ) : null}
            </section>
          </main>
        )}
      </div>

      {/* Loading overlay */}
      {isLoading && (
        <div
          className="pm-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="正在读取照片"
          data-testid="loading-overlay"
        >
          <div className="pm-overlay-card">
            <div className="pm-spinner" />
            <h2 className="pm-overlay-title">正在读取照片</h2>
            <p className="pm-overlay-sub">{loadingFileName}</p>
            <button
              type="button"
              className="pm-btn-secondary"
              onClick={handleCancelLoad}
              data-testid="btn-cancel-load"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Exporting overlay */}
      {isExporting && (
        <div
          className="pm-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="正在导出副本"
          data-testid="exporting-overlay"
        >
          <div className="pm-overlay-card">
            <div className="pm-spinner" />
            <h2 className="pm-overlay-title">正在另存副本</h2>
            <p className="pm-overlay-sub">{exportStageText}</p>
            <button
              type="button"
              className="pm-btn-secondary"
              onClick={handleCancelExport}
              data-testid="btn-cancel-export"
            >
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
export default App;
