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
  AutoAnalysisResult,
  DetectedFormat,
  EditRecipe,
  ExportMimeType,
  NormalizedCropRect,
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
import { getFilterDefinition } from './core/filters';
import {
  applyPersonalFilterToRecipe,
  createPersonalFilterFromRecipe,
  findPresetByNormalizedName,
  loadFavorites,
  loadPersonalFilters,
  saveFavorites,
  savePersonalFilters,
  type UserFilterPreset,
} from './core/userStyles';
import type { FrameType } from './core/frames';
import {
  computeSafeFrameMetrics,
  fitMaxCropForAspect,
  getDefaultOrientationForSize,
  getTargetAspectRatio,
  isFullCrop,
  rotateCropRect90,
  type AspectOrientation,
  type CropAspectPreset,
} from './core/geometry';
import {
  cloneRecipe,
  commitRecipeChange,
  commitTransientDrag,
  createRecipeHistory,
  isRecipeModified,
  recipesEqual,
  redoRecipeHistory,
  replaceRecipeTransient,
  resetRecipeInHistory,
  undoRecipeHistory,
  type RecipeHistoryState,
} from './core/history';
import {
  analyzePhotoAutoAdjust,
  createPendingAutoAnalysis,
} from './core/autoAdjust';
import { useTheme } from './hooks/useTheme';
import { PhotoCanvas } from './components/PhotoCanvas';
import { CropWorkspace } from './components/CropWorkspace';
import { AutoAdjustBar } from './components/AutoAdjustBar';
import {
  AdjustPanel,
  CropPanel,
  FilterPanel,
  FramePanel,
} from './components/EditorPanels';
import {
  AdjustToolIcon,
  AlertIcon,
  BackIcon,
  BrandMarkIcon,
  CheckCircleIcon,
  CompareIcon,
  CropToolIcon,
  FilterToolIcon,
  FolderIcon,
  FrameToolIcon,
  InfoIcon,
  MoonIcon,
  MoreIcon,
  PhotoIcon,
  RedoIcon,
  ResetIcon,
  SunIcon,
  UndoIcon,
} from './components/Icons';

type ViewMode = 'landing' | 'viewer' | 'preview' | 'result';
type EditorTool = 'crop' | 'filter' | 'adjust' | 'frame';
type ExportPhase = 'idle' | 'encoding' | 'delivering';

interface CropDraftState {
  rotate90: 0 | 1 | 2 | 3;
  straightenDeg: number;
  crop: NormalizedCropRect;
  aspectPreset: CropAspectPreset;
  aspectOrientation: AspectOrientation;
}

type PendingCropNavigation =
  | { type: 'tool'; tool: EditorTool }
  | { type: 'preview' };

type PendingReplaceAction =
  | { type: 'pick-photo' }
  | { type: 'pick-file' }
  | { type: 'drop'; file: File };

interface PendingAutoCropConfirm {
  nextEnabled: boolean;
  beforeWidth: number;
  beforeHeight: number;
  afterWidth: number;
  afterHeight: number;
  candidateRecipe: EditRecipe;
}

interface SavePresetModalState {
  name: string;
  duplicatePreset: UserFilterPreset | null;
  error: string | null;
}

interface RenamePresetModalState {
  preset: UserFilterPreset;
  name: string;
  error: string | null;
}

interface LoadErrorState {
  title: string;
  message: string;
  suggestion: string;
}

interface ExportFailureState {
  message: string;
  code: string;
  suggestedMaxLongEdge?: number;
  suggestedWidth?: number;
  suggestedHeight?: number;
  actualFormat?: DetectedFormat;
}

const DEFAULT_JPEG_QUALITY = 0.95;
const DEFAULT_JPEG_BACKGROUND = '#FFFFFF';
const ORIGINAL_RECIPE = createDefaultRecipe();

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

function createDraftFromRecipe(
  photo: SourcePhoto,
  recipe: EditRecipe,
): CropDraftState {
  const safe = computeSafeFrameMetrics(
    photo.width,
    photo.height,
    recipe.rotate90,
    recipe.straightenDeg,
  );
  const full = isFullCrop(recipe.crop);
  const cropW = recipe.crop.width * safe.safePxWidth;
  const cropH = recipe.crop.height * safe.safePxHeight;
  const cropAspect = cropW / Math.max(1, cropH);

  let aspectPreset: CropAspectPreset = 'free';
  if (full) {
    aspectPreset = 'original';
  } else if (Math.abs(cropAspect - 1) < 0.015) {
    aspectPreset = '1:1';
  } else if (
    Math.abs(cropAspect - 4 / 3) < 0.015 ||
    Math.abs(cropAspect - 3 / 4) < 0.015
  ) {
    aspectPreset = '4:3';
  } else if (
    Math.abs(cropAspect - 3 / 2) < 0.015 ||
    Math.abs(cropAspect - 2 / 3) < 0.015
  ) {
    aspectPreset = '3:2';
  } else if (
    Math.abs(cropAspect - 16 / 9) < 0.015 ||
    Math.abs(cropAspect - 9 / 16) < 0.015
  ) {
    aspectPreset = '16:9';
  }

  return {
    rotate90: recipe.rotate90,
    straightenDeg: recipe.straightenDeg,
    crop: { ...recipe.crop },
    aspectPreset,
    aspectOrientation: getDefaultOrientationForSize(cropW, cropH),
  };
}

function isCropDraftDifferent(
  draft: CropDraftState | null,
  recipe: EditRecipe,
): boolean {
  if (!draft) return false;
  return (
    draft.rotate90 !== recipe.rotate90 ||
    Math.abs(draft.straightenDeg - recipe.straightenDeg) > 1e-4 ||
    Math.abs(draft.crop.left - recipe.crop.left) > 1e-5 ||
    Math.abs(draft.crop.top - recipe.crop.top) > 1e-5 ||
    Math.abs(draft.crop.width - recipe.crop.width) > 1e-5 ||
    Math.abs(draft.crop.height - recipe.crop.height) > 1e-5
  );
}

function renderReadableFilename(filename: string) {
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx <= 0) return filename;
  return (
    <>
      <span>{filename.slice(0, dotIdx)}</span>
      <span className="pm-filename-ext">{filename.slice(dotIdx)}</span>
    </>
  );
}

export function App() {
  const { theme, toggleTheme } = useTheme();

  const [photo, setPhoto] = useState<SourcePhoto | null>(null);
  const [history, setHistory] = useState<RecipeHistoryState>(() =>
    createRecipeHistory(),
  );
  const recipe = history.present;
  const [recipeRevision, setRecipeRevision] = useState(0);
  const [lastSavedRevision, setLastSavedRevision] = useState<number>(0);

  const [autoAnalysis, setAutoAnalysis] = useState<AutoAnalysisResult | null>(
    null,
  );
  const [pendingStraightenAllowed, setPendingStraightenAllowed] =
    useState(true);
  const [pendingExposureAllowed, setPendingExposureAllowed] = useState(true);
  const [showAutoDrawer, setShowAutoDrawer] = useState(false);
  const [pendingAutoCropConfirm, setPendingAutoCropConfirm] =
    useState<PendingAutoCropConfirm | null>(null);

  // M4-A: Filter library, favorites & personal filters (R10 / T17-T18)
  const [isFilterLibraryOpen, setIsFilterLibraryOpen] = useState(false);
  const [initialStyles] = useState(() => {
    const favRes = loadFavorites();
    const personalRes = loadPersonalFilters();
    const notices = [favRes.error, personalRes.error].filter(
      (x): x is string => Boolean(x),
    );
    return {
      favorites: favRes.data,
      personalFilters: personalRes.data,
      notice: notices.length > 0 ? notices.join(' ') : null,
    };
  });
  const [favorites, setFavorites] = useState<string[]>(initialStyles.favorites);
  const [personalFilters, setPersonalFilters] = useState<UserFilterPreset[]>(
    initialStyles.personalFilters,
  );
  const [styleStorageNotice, setStyleStorageNotice] = useState<string | null>(
    initialStyles.notice,
  );
  const [savePresetModal, setSavePresetModal] =
    useState<SavePresetModalState | null>(null);
  const [renamePresetModal, setRenamePresetModal] =
    useState<RenamePresetModalState | null>(null);

  const [view, setView] = useState<ViewMode>('landing');
  const [activeTool, setActiveTool] = useState<EditorTool>('filter');
  const [lastNonCropTool, setLastNonCropTool] = useState<
    Exclude<EditorTool, 'crop'>
  >('filter');
  const [isComparing, setIsComparing] = useState(false);
  const [isSliderDragging, setIsSliderDragging] = useState(false);

  const [cropDraft, setCropDraft] = useState<CropDraftState | null>(null);
  const [pendingCropNav, setPendingCropNav] =
    useState<PendingCropNavigation | null>(null);
  const [pendingReplaceAction, setPendingReplaceAction] =
    useState<PendingReplaceAction | null>(null);
  const [afterSaveReplace, setAfterSaveReplace] =
    useState<PendingReplaceAction | null>(null);

  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showInfoPanel, setShowInfoPanel] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [loadingFileName, setLoadingFileName] = useState('');
  const [loadError, setLoadError] = useState<LoadErrorState | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [exportFormat, setExportFormat] = useState<ExportMimeType>('image/jpeg');
  const [exportPhase, setExportPhaseState] = useState<ExportPhase>('idle');
  const isExporting = exportPhase !== 'idle';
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
  const exportRunIdRef = useRef(0);
  const exportAbortRef = useRef<AbortController | null>(null);
  const autoRunIdRef = useRef(0);
  const autoAbortRef = useRef<AbortController | null>(null);
  const nameTrackerRef = useRef(new CopyNameTracker());
  const currentPhotoRef = useRef<SourcePhoto | null>(null);
  const dragSnapshotRef = useRef<EditRecipe | null>(null);
  const latestRecipeRef = useRef<EditRecipe>(recipe);
  const recipeRevisionRef = useRef(recipeRevision);
  const lastSavedRevisionRef = useRef(lastSavedRevision);
  const isExportingRef = useRef(isExporting);
  const viewRef = useRef<ViewMode>(view);
  const activeToolRef = useRef<EditorTool>(activeTool);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  // M3 takeover / manual override flags (ref-backed so delayed async callbacks read latest state immediately)
  const userTookOverStraightenRef = useRef(false);
  const userTookOverExposureRef = useRef(false);
  const userDisabledStraightenRef = useRef(false);
  const userDisabledExposureRef = useRef(false);
  // PM-011: Sticky per-photo block — once user edits, previews, or exports this photo,
  // a late-finishing auto-analysis MUST NEVER mutate the photo even after returning to viewer!
  const autoApplyBlockedRef = useRef(false);

  currentPhotoRef.current = photo;
  latestRecipeRef.current = recipe;
  recipeRevisionRef.current = recipeRevision;
  lastSavedRevisionRef.current = lastSavedRevision;
  isExportingRef.current = isExporting;
  viewRef.current = view;
  activeToolRef.current = activeTool;

  const setExportPhase = useCallback((next: ExportPhase) => {
    isExportingRef.current = next !== 'idle';
    setExportPhaseState(next);
  }, []);

  const bumpRevision = useCallback(() => {
    recipeRevisionRef.current += 1;
    setRecipeRevision(recipeRevisionRef.current);
  }, []);

  const saveCaps = useMemo(() => getSaveCapabilities(), []);
  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;
  const hasEdits = useMemo(() => isRecipeModified(recipe), [recipe]);
  const draftHasChanges = useMemo(
    () => activeTool === 'crop' && isCropDraftDifferent(cropDraft, recipe),
    [activeTool, cropDraft, recipe],
  );
  const hasUnsavedChanges = useMemo(
    () =>
      photo !== null &&
      ((hasEdits && lastSavedRevision !== recipeRevision) || draftHasChanges),
    [photo, hasEdits, lastSavedRevision, recipeRevision, draftHasChanges],
  );

  useEffect(() => {
    return () => {
      loadAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      autoAbortRef.current?.abort();
      disposeSourcePhoto(currentPhotoRef.current);
    };
  }, []);

  // Close secondary menu on outside pointerdown or Escape
  useEffect(() => {
    if (!showMoreMenu) return;
    const onPointerDown = (e: globalThis.PointerEvent) => {
      if (
        moreMenuRef.current &&
        !moreMenuRef.current.contains(e.target as Node)
      ) {
        setShowMoreMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowMoreMenu(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showMoreMenu]);

  /* ---------------- History & Slider Drag Helpers (PM-005 #2 fixed) ---------------- */

  const commitChange = useCallback(
    (updater: (prev: EditRecipe) => EditRecipe) => {
      setIsComparing(false);
      autoApplyBlockedRef.current = true;
      setHistory((prev) => {
        const candidate = updater(prev.present);
        if (recipesEqual(prev.present, candidate)) {
          return prev;
        }
        bumpRevision();
        return commitRecipeChange(prev, candidate);
      });
    },
    [bumpRevision],
  );

  const handleSliderDragStart = useCallback(() => {
    setIsComparing(false);
    setIsSliderDragging(true);
    dragSnapshotRef.current = cloneRecipe(latestRecipeRef.current);
  }, []);

  const handleSliderTransientOrCommit = useCallback(
    (updater: (prev: EditRecipe) => EditRecipe) => {
      setIsComparing(false);
      if (dragSnapshotRef.current) {
        setHistory((prev) =>
          replaceRecipeTransient(prev, updater(prev.present)),
        );
      } else {
        setHistory((prev) => {
          const candidate = updater(prev.present);
          if (recipesEqual(prev.present, candidate)) {
            return prev;
          }
          bumpRevision();
          return commitRecipeChange(prev, candidate);
        });
      }
    },
    [bumpRevision],
  );

  const handleSliderDragEnd = useCallback(() => {
    setIsSliderDragging(false);
    const snap = dragSnapshotRef.current;
    if (!snap) return;
    dragSnapshotRef.current = null;
    setHistory((prev) => {
      // PM-005 #2: Determine real recipe change via recipesEqual(snap, prev.present),
      // NEVER via past.length (which stops growing at the 60-entry history cap!).
      const changed = !recipesEqual(snap, prev.present);
      if (changed) {
        autoApplyBlockedRef.current = true;
        bumpRevision();
        if (prev.present.adjustments.brightness !== snap.adjustments.brightness) {
          userTookOverExposureRef.current = true;
          setAutoAnalysis((a) =>
            a ? { ...a, userTookOverExposure: true } : a,
          );
        }
      }
      return commitTransientDrag(prev, snap, prev.present);
    });
  }, [bumpRevision]);

  const handleUndo = useCallback(() => {
    if (activeTool === 'crop' || isExporting) return;
    setIsComparing(false);
    autoApplyBlockedRef.current = true;
    setHistory((prev) => {
      const next = undoRecipeHistory(prev);
      if (next !== prev && !recipesEqual(prev.present, next.present)) {
        bumpRevision();
        // PM-012: keep takeover ref synced with restored recipe.straightenSource
        userTookOverStraightenRef.current =
          next.present.straightenSource === 'manual';
      }
      return next;
    });
  }, [activeTool, isExporting, bumpRevision]);

  const handleRedo = useCallback(() => {
    if (activeTool === 'crop' || isExporting) return;
    setIsComparing(false);
    autoApplyBlockedRef.current = true;
    setHistory((prev) => {
      const next = redoRecipeHistory(prev);
      if (next !== prev && !recipesEqual(prev.present, next.present)) {
        bumpRevision();
        userTookOverStraightenRef.current =
          next.present.straightenSource === 'manual';
      }
      return next;
    });
  }, [activeTool, isExporting, bumpRevision]);

  const handleResetPhoto = useCallback(() => {
    if (isExporting) return;
    setIsComparing(false);
    setShowMoreMenu(false);
    setShowAutoDrawer(false);
    setCropDraft(null);
    if (activeTool === 'crop') {
      setActiveTool(lastNonCropTool);
    }
    autoApplyBlockedRef.current = true;
    userDisabledStraightenRef.current = true;
    userDisabledExposureRef.current = true;
    setPendingStraightenAllowed(false);
    setPendingExposureAllowed(false);
    userTookOverStraightenRef.current = false;
    userTookOverExposureRef.current = false;
    setAutoAnalysis((a) =>
      a
        ? {
            ...a,
            straightenEnabled: false,
            exposureEnabled: false,
            userTookOverStraighten: false,
            userTookOverExposure: false,
          }
        : a,
    );
    setHistory((prev) => {
      const next = resetRecipeInHistory(prev);
      if (next !== prev) {
        bumpRevision();
      }
      return next;
    });
  }, [activeTool, lastNonCropTool, isExporting, bumpRevision]);

  // Desktop keyboard shortcuts (Space compare, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z / Ctrl+Y redo)
  useEffect(() => {
    if (view !== 'viewer' || !photo || isExporting) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase() ?? '';
      const isFormControl =
        tag === 'input' || tag === 'textarea' || tag === 'select';
      const isButton = tag === 'button';

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 'z' && !isFormControl) {
          e.preventDefault();
          if (e.shiftKey) {
            handleRedo();
          } else {
            handleUndo();
          }
          return;
        }
        if (key === 'y' && !isFormControl) {
          e.preventDefault();
          handleRedo();
          return;
        }
      }

      if (
        e.code === 'Space' &&
        !isFormControl &&
        !isButton &&
        activeTool !== 'crop' &&
        !pendingCropNav &&
        !pendingReplaceAction &&
        !pendingAutoCropConfirm &&
        !savePresetModal &&
        !renamePresetModal
      ) {
        e.preventDefault();
        setIsComparing((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    view,
    photo,
    isExporting,
    activeTool,
    pendingCropNav,
    pendingReplaceAction,
    pendingAutoCropConfirm,
    savePresetModal,
    renamePresetModal,
    handleUndo,
    handleRedo,
  ]);

  /* ---------------- M3 Asynchronous Local Auto-Correction ---------------- */

  const startAutoAnalysisForPhoto = useCallback((decoded: SourcePhoto) => {
    autoAbortRef.current?.abort();
    const controller = new AbortController();
    autoAbortRef.current = controller;
    const runId = ++autoRunIdRef.current;

    userTookOverStraightenRef.current = false;
    userTookOverExposureRef.current = false;
    userDisabledStraightenRef.current = false;
    userDisabledExposureRef.current = false;
    autoApplyBlockedRef.current = false;

    setPendingStraightenAllowed(true);
    setPendingExposureAllowed(true);
    setAutoAnalysis(createPendingAutoAnalysis(decoded.id));
    setShowAutoDrawer(false);
    setPendingAutoCropConfirm(null);

    void analyzePhotoAutoAdjust(decoded, controller.signal)
      .then((result) => {
        // Strict T16 isolation: stale photo or cancelled run -> discard completely
        if (
          runId !== autoRunIdRef.current ||
          currentPhotoRef.current?.id !== decoded.id
        ) {
          return;
        }

        // PM-011: Once user has edited this photo, entered preview, exported, or is actively cropping,
        // NEVER silently mutate the recipe even if user has since returned to the viewer!
        const inProtectedMode =
          autoApplyBlockedRef.current ||
          viewRef.current !== 'viewer' ||
          isExportingRef.current ||
          activeToolRef.current === 'crop';

        if (inProtectedMode) {
          setAutoAnalysis({
            ...result,
            straightenEnabled: false,
            exposureEnabled: false,
            userTookOverStraighten: userTookOverStraightenRef.current,
            userTookOverExposure: userTookOverExposureRef.current,
            pendingSuggestionOnly: true,
          });
          return;
        }

        const current = latestRecipeRef.current;
        const canApplyStraighten =
          result.straighten.recommended &&
          !userTookOverStraightenRef.current &&
          !userDisabledStraightenRef.current &&
          Math.abs(current.straightenDeg) < 1e-4 &&
          isFullCrop(current.crop);

        const canApplyExposure =
          result.exposure.recommended &&
          !userTookOverExposureRef.current &&
          !userDisabledExposureRef.current &&
          current.adjustments.brightness === 0;

        setAutoAnalysis({
          ...result,
          straightenEnabled: canApplyStraighten,
          exposureEnabled: canApplyExposure,
          userTookOverStraighten: userTookOverStraightenRef.current,
          userTookOverExposure: userTookOverExposureRef.current,
          pendingSuggestionOnly: false,
        });

        if (canApplyStraighten || canApplyExposure) {
          setHistory((prev) => {
            const nextPresent: EditRecipe = {
              ...prev.present,
              straightenDeg: canApplyStraighten
                ? result.straighten.suggestedDeg
                : prev.present.straightenDeg,
              straightenSource: canApplyStraighten
                ? 'auto'
                : prev.present.straightenSource,
              autoExposureEv: canApplyExposure
                ? result.exposure.suggestedEv
                : prev.present.autoExposureEv,
            };
            // Replace present smoothly without polluting undo history or creating false unsaved prompt on untouched photo
            return replaceRecipeTransient(prev, nextPresent);
          });
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (
          runId !== autoRunIdRef.current ||
          currentPhotoRef.current?.id !== decoded.id
        ) {
          return;
        }
        setAutoAnalysis({
          ...createPendingAutoAnalysis(decoded.id),
          status: 'failed',
          errorMessage:
            err instanceof Error ? err.message : '自动分析过程发生异常。',
        });
      });
  }, []);

  const applyAutoStraightenToggle = useCallback(
    (nextEnabled: boolean) => {
      if (!autoAnalysis || !autoAnalysis.straighten.recommended) return;
      userDisabledStraightenRef.current = !nextEnabled;
      userTookOverStraightenRef.current = false;
      setAutoAnalysis((a) =>
        a
          ? {
              ...a,
              straightenEnabled: nextEnabled,
              userTookOverStraighten: false,
              pendingSuggestionOnly: false,
            }
          : a,
      );
      commitChange((prev) => ({
        ...prev,
        straightenDeg: nextEnabled ? autoAnalysis.straighten.suggestedDeg : 0,
        straightenSource: nextEnabled ? 'auto' : 'none',
      }));
    },
    [autoAnalysis, commitChange],
  );

  const handleToggleAutoStraighten = useCallback(
    (nextEnabled: boolean) => {
      if (!autoAnalysis) return;
      // PM-011: Allow pre-emptively disabling/re-enabling while analysis is still pending
      if (autoAnalysis.status === 'pending') {
        userDisabledStraightenRef.current = !nextEnabled;
        setPendingStraightenAllowed(nextEnabled);
        return;
      }
      if (!photo || !autoAnalysis.straighten.recommended) return;

      // DESIGN.md + PM-016: When user has a custom crop, preview visual framing impact before toggling auto straighten
      if (!isFullCrop(recipe.crop)) {
        const beforePlan = computeOutputDimensions(
          photo.width,
          photo.height,
          recipe,
        );
        const candidateRecipe: EditRecipe = {
          ...recipe,
          straightenDeg: nextEnabled ? autoAnalysis.straighten.suggestedDeg : 0,
          straightenSource: nextEnabled ? 'auto' : 'none',
        };
        const afterPlan = computeOutputDimensions(
          photo.width,
          photo.height,
          candidateRecipe,
        );
        setShowAutoDrawer(false);
        setPendingAutoCropConfirm({
          nextEnabled,
          beforeWidth: beforePlan.photoWidth,
          beforeHeight: beforePlan.photoHeight,
          afterWidth: afterPlan.photoWidth,
          afterHeight: afterPlan.photoHeight,
          candidateRecipe,
        });
        return;
      }

      applyAutoStraightenToggle(nextEnabled);
    },
    [photo, autoAnalysis, recipe, applyAutoStraightenToggle],
  );

  const handleToggleAutoExposure = useCallback(
    (nextEnabled: boolean) => {
      if (!autoAnalysis) return;
      // PM-011: Allow pre-emptively disabling/re-enabling exposure while analysis is still pending
      if (autoAnalysis.status === 'pending') {
        userDisabledExposureRef.current = !nextEnabled;
        setPendingExposureAllowed(nextEnabled);
        return;
      }
      if (!autoAnalysis.exposure.recommended) return;
      userDisabledExposureRef.current = !nextEnabled;
      setAutoAnalysis((a) =>
        a
          ? {
              ...a,
              exposureEnabled: nextEnabled,
              pendingSuggestionOnly: false,
            }
          : a,
      );
      commitChange((prev) => ({
        ...prev,
        autoExposureEv: nextEnabled ? autoAnalysis.exposure.suggestedEv : 0,
      }));
    },
    [autoAnalysis, commitChange],
  );

  /* ---------------- File Picking & Decoding ---------------- */

  const triggerPhotoPickerNow = useCallback(() => {
    photoInputRef.current?.click();
  }, []);

  const triggerFilePickerNow = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileLoad = useCallback(
    async (file: File, entrySource: SourcePhoto['entrySource']) => {
      if (isExportingRef.current) return;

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

        if (runId !== loadRunIdRef.current || isExportingRef.current) {
          disposeSourcePhoto(decoded);
          return;
        }

        // Invalidate any stale export or auto-analysis tasks when switching to a new photo
        exportRunIdRef.current += 1;
        autoAbortRef.current?.abort();
        autoRunIdRef.current += 1;

        const prevPhoto = currentPhotoRef.current;
        const freshRecipe = createDefaultRecipe();
        currentPhotoRef.current = decoded;
        latestRecipeRef.current = freshRecipe;
        recipeRevisionRef.current = 0;
        lastSavedRevisionRef.current = 0;
        viewRef.current = 'viewer';
        activeToolRef.current = 'filter';

        setPhoto(decoded);
        setHistory(createRecipeHistory(freshRecipe));
        setRecipeRevision(0);
        setLastSavedRevision(0);
        setActiveTool('filter');
        setLastNonCropTool('filter');
        setIsFilterLibraryOpen(false);
        setCropDraft(null);
        setPendingCropNav(null);
        setPendingReplaceAction(null);
        setAfterSaveReplace(null);
        setIsComparing(false);
        setIsSliderDragging(false);
        setExportFormat('image/jpeg');
        setExportOutcome(null);
        setExportFailure(null);
        setShowMoreMenu(false);
        setShowInfoPanel(false);
        setView('viewer');
        setNamePreviewTick((t) => t + 1);

        if (prevPhoto && prevPhoto.id !== decoded.id) {
          disposeSourcePhoto(prevPhoto);
        }

        // Launch non-blocking local M3 auto-analysis
        startAutoAnalysisForPhoto(decoded);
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
    [startAutoAnalysisForPhoto],
  );

  // PM-005: Unified guard for ALL photo-replace entry points (menu, result page, drag-drop)
  const requestReplacePhoto = useCallback(
    (action: PendingReplaceAction) => {
      if (isExportingRef.current) return;
      setShowMoreMenu(false);
      setShowAutoDrawer(false);

      if (!hasUnsavedChanges) {
        if (action.type === 'pick-photo') {
          triggerPhotoPickerNow();
        } else if (action.type === 'pick-file') {
          triggerFilePickerNow();
        } else {
          void handleFileLoad(action.file, 'drop');
        }
        return;
      }

      setPendingReplaceAction(action);
    },
    [
      hasUnsavedChanges,
      triggerPhotoPickerNow,
      triggerFilePickerNow,
      handleFileLoad,
    ],
  );

  const openPhotoPicker = useCallback(() => {
    requestReplacePhoto({ type: 'pick-photo' });
  }, [requestReplacePhoto]);

  const openFilePicker = useCallback(() => {
    requestReplacePhoto({ type: 'pick-file' });
  }, [requestReplacePhoto]);

  const handleUnsavedDiscardAndReplace = useCallback(() => {
    const action = pendingReplaceAction;
    setPendingReplaceAction(null);
    if (!action) return;
    if (action.type === 'pick-photo') {
      triggerPhotoPickerNow();
    } else if (action.type === 'pick-file') {
      triggerFilePickerNow();
    } else {
      void handleFileLoad(action.file, 'drop');
    }
  }, [
    pendingReplaceAction,
    triggerPhotoPickerNow,
    triggerFilePickerNow,
    handleFileLoad,
  ]);

  const handleUnsavedSaveThenReplace = useCallback(() => {
    const action = pendingReplaceAction;
    setPendingReplaceAction(null);
    if (!action) return;

    if (draftHasChanges && cropDraft) {
      const straightenChanged =
        Math.abs(cropDraft.straightenDeg - recipe.straightenDeg) > 1e-4;
      if (straightenChanged) {
        userTookOverStraightenRef.current =
          Math.abs(cropDraft.straightenDeg) >= 1e-4;
      }
      commitChange((prev) => ({
        ...prev,
        rotate90: cropDraft.rotate90,
        straightenDeg: cropDraft.straightenDeg,
        straightenSource: straightenChanged
          ? Math.abs(cropDraft.straightenDeg) < 1e-4
            ? 'none'
            : 'manual'
          : prev.straightenSource,
        crop: { ...cropDraft.crop },
      }));
      setCropDraft(null);
      setActiveTool(lastNonCropTool);
    }

    autoApplyBlockedRef.current = true;
    setAfterSaveReplace(action);
    setIsComparing(false);
    setExportOutcome(null);
    setExportFailure(null);
    setView('preview');
  }, [
    pendingReplaceAction,
    draftHasChanges,
    cropDraft,
    recipe.straightenDeg,
    commitChange,
    lastNonCropTool,
  ]);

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
      e.currentTarget.value = '';
      if (!selected) {
        return;
      }
      void handleFileLoad(selected, entrySource);
    },
    [handleFileLoad],
  );

  const handleDragOver = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      if (isExportingRef.current) return;
      if (!isDragging) setIsDragging(true);
    },
    [isDragging],
  );

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      if (isExportingRef.current) return;
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        requestReplacePhoto({ type: 'drop', file });
      }
    },
    [requestReplacePhoto],
  );

  /* ---------------- Tool Switching & Crop Draft Actions ---------------- */

  const executePendingCropNav = useCallback((nav: PendingCropNavigation) => {
    if (nav.type === 'tool') {
      setActiveTool(nav.tool);
      if (nav.tool !== 'crop') {
        setLastNonCropTool(nav.tool);
      }
    } else if (nav.type === 'preview') {
      setExportOutcome(null);
      setExportFailure(null);
      setIsComparing(false);
      setView('preview');
    }
  }, []);

  const handleSelectTool = useCallback(
    (tool: EditorTool) => {
      if (!photo || isExporting) return;
      setShowMoreMenu(false);
      setShowAutoDrawer(false);
      setIsComparing(false);

      if (tool === activeTool) return;

      if (activeTool === 'crop' && draftHasChanges) {
        setPendingCropNav({ type: 'tool', tool });
        return;
      }

      if (tool === 'crop') {
        setIsFilterLibraryOpen(false);
        setCropDraft(createDraftFromRecipe(photo, recipe));
        setActiveTool('crop');
      } else {
        if (tool !== 'filter') {
          setIsFilterLibraryOpen(false);
        }
        setCropDraft(null);
        setActiveTool(tool);
        setLastNonCropTool(tool);
      }
    },
    [photo, isExporting, activeTool, draftHasChanges, recipe],
  );

  const handleOpenPreview = useCallback(() => {
    if (isExporting) return;
    setShowMoreMenu(false);
    setShowAutoDrawer(false);
    if (draftHasChanges) {
      setPendingCropNav({ type: 'preview' });
      return;
    }
    autoApplyBlockedRef.current = true;
    setIsFilterLibraryOpen(false);
    setCropDraft(null);
    if (activeTool === 'crop') {
      setActiveTool(lastNonCropTool);
    }
    setIsComparing(false);
    setExportOutcome(null);
    setExportFailure(null);
    setView('preview');
  }, [isExporting, draftHasChanges, activeTool, lastNonCropTool]);

  const commitCropDraftValues = useCallback(
    (draft: CropDraftState) => {
      const straightenChanged =
        Math.abs(draft.straightenDeg - latestRecipeRef.current.straightenDeg) >
        1e-4;
      if (straightenChanged) {
        const isManual = Math.abs(draft.straightenDeg) >= 1e-4;
        userTookOverStraightenRef.current = isManual;
        setAutoAnalysis((a) =>
          a
            ? {
                ...a,
                userTookOverStraighten: isManual,
                straightenEnabled: false,
              }
            : a,
        );
      }
      commitChange((prev) => ({
        ...prev,
        rotate90: draft.rotate90,
        straightenDeg: draft.straightenDeg,
        straightenSource: straightenChanged
          ? Math.abs(draft.straightenDeg) < 1e-4
            ? 'none'
            : 'manual'
          : prev.straightenSource,
        crop: { ...draft.crop },
      }));
    },
    [commitChange],
  );

  const applyCropDraft = useCallback(() => {
    if (!cropDraft) return;
    commitCropDraftValues(cropDraft);
    setCropDraft(null);
    setActiveTool(lastNonCropTool);
  }, [cropDraft, commitCropDraftValues, lastNonCropTool]);

  const cancelCropDraft = useCallback(() => {
    setCropDraft(null);
    setActiveTool(lastNonCropTool);
  }, [lastNonCropTool]);

  const handleCropGuardApply = useCallback(() => {
    if (cropDraft) {
      commitCropDraftValues(cropDraft);
    }
    const nav = pendingCropNav;
    setCropDraft(null);
    setPendingCropNav(null);
    if (nav) {
      if (nav.type === 'preview') {
        setActiveTool(lastNonCropTool);
      }
      executePendingCropNav(nav);
    }
  }, [
    cropDraft,
    commitCropDraftValues,
    pendingCropNav,
    lastNonCropTool,
    executePendingCropNav,
  ]);

  const handleCropGuardDiscard = useCallback(() => {
    const nav = pendingCropNav;
    setCropDraft(null);
    setPendingCropNav(null);
    if (nav) {
      if (nav.type === 'preview') {
        setActiveTool(lastNonCropTool);
      }
      executePendingCropNav(nav);
    }
  }, [pendingCropNav, lastNonCropTool, executePendingCropNav]);

  const handleCropSelectPreset = useCallback(
    (preset: CropAspectPreset) => {
      if (!photo) return;
      setCropDraft((prev) => {
        if (!prev) return prev;
        const safe = computeSafeFrameMetrics(
          photo.width,
          photo.height,
          prev.rotate90,
          prev.straightenDeg,
        );
        const safeAspect = safe.safePxWidth / safe.safePxHeight;
        let nextOrientation = prev.aspectOrientation;
        if (preset === 'original') {
          nextOrientation = getDefaultOrientationForSize(
            safe.safePxWidth,
            safe.safePxHeight,
          );
        }
        const targetAspect = getTargetAspectRatio(
          preset,
          nextOrientation,
          safeAspect,
        );
        if (targetAspect === null) {
          return {
            ...prev,
            aspectPreset: preset,
            aspectOrientation: nextOrientation,
          };
        }
        const cx = prev.crop.left + prev.crop.width / 2;
        const cy = prev.crop.top + prev.crop.height / 2;
        const nextCrop = fitMaxCropForAspect(
          safe.safePxWidth,
          safe.safePxHeight,
          targetAspect,
          cx,
          cy,
        );
        return {
          ...prev,
          aspectPreset: preset,
          aspectOrientation: nextOrientation,
          crop: nextCrop,
        };
      });
    },
    [photo],
  );

  const handleCropFlipOrientation = useCallback(() => {
    if (!photo) return;
    setCropDraft((prev) => {
      if (!prev || prev.aspectPreset === '1:1' || prev.aspectPreset === 'free') {
        return prev;
      }
      const nextOrientation: AspectOrientation =
        prev.aspectOrientation === 'landscape' ? 'portrait' : 'landscape';
      const safe = computeSafeFrameMetrics(
        photo.width,
        photo.height,
        prev.rotate90,
        prev.straightenDeg,
      );
      const safeAspect = safe.safePxWidth / safe.safePxHeight;
      const targetAspect = getTargetAspectRatio(
        prev.aspectPreset,
        nextOrientation,
        safeAspect,
      );
      if (targetAspect === null) return prev;
      const cx = prev.crop.left + prev.crop.width / 2;
      const cy = prev.crop.top + prev.crop.height / 2;
      const nextCrop = fitMaxCropForAspect(
        safe.safePxWidth,
        safe.safePxHeight,
        targetAspect,
        cx,
        cy,
      );
      return {
        ...prev,
        aspectOrientation: nextOrientation,
        crop: nextCrop,
      };
    });
  }, [photo]);

  const handleCropRotate90 = useCallback(
    (direction: 1 | -1) => {
      if (!photo) return;
      setCropDraft((prev) => {
        if (!prev) return prev;
        const nextRot = (((prev.rotate90 + direction) % 4) + 4) % 4 as
          | 0
          | 1
          | 2
          | 3;
        const mappedCrop = rotateCropRect90(prev.crop, direction);
        const nextOrientation: AspectOrientation =
          prev.aspectOrientation === 'landscape' ? 'portrait' : 'landscape';
        return {
          ...prev,
          rotate90: nextRot,
          crop: mappedCrop,
          aspectOrientation: nextOrientation,
        };
      });
    },
    [photo],
  );

  const handleCropStraightenChange = useCallback((deg: number) => {
    const snapped = Math.abs(deg) < 0.2 ? 0 : Math.round(deg * 2) / 2;
    setCropDraft((prev) => (prev ? { ...prev, straightenDeg: snapped } : prev));
  }, []);

  const handleCropRectChange = useCallback((nextCrop: NormalizedCropRect) => {
    setCropDraft((prev) => (prev ? { ...prev, crop: nextCrop } : prev));
  }, []);

  const cropLockedAspect = useMemo(() => {
    if (!photo || !cropDraft) return null;
    const safe = computeSafeFrameMetrics(
      photo.width,
      photo.height,
      cropDraft.rotate90,
      cropDraft.straightenDeg,
    );
    return getTargetAspectRatio(
      cropDraft.aspectPreset,
      cropDraft.aspectOrientation,
      safe.safePxWidth / safe.safePxHeight,
    );
  }, [photo, cropDraft]);

  const cropDraftRecipe = useMemo<EditRecipe>(() => {
    if (!cropDraft) return recipe;
    return {
      ...recipe,
      rotate90: cropDraft.rotate90,
      straightenDeg: cropDraft.straightenDeg,
      crop: cropDraft.crop,
    };
  }, [cropDraft, recipe]);

  /* ---------------- Filter / Adjust / Frame Handlers ---------------- */

  const handleSelectFilter = useCallback(
    (filterId: string) => {
      const def = getFilterDefinition(filterId);
      commitChange((prev) => {
        if (def.id === 'original') {
          return {
            ...prev,
            filterId: 'original',
            filterVersion: def.version,
            filterIntensity: 0,
          };
        }
        const nextIntensity =
          prev.filterId === def.id ? prev.filterIntensity : def.defaultIntensity;
        return {
          ...prev,
          filterId: def.id,
          filterVersion: def.version,
          filterIntensity: nextIntensity,
        };
      });
    },
    [commitChange],
  );

  const handleFilterIntensityChange = useCallback(
    (intensity: number) => {
      handleSliderTransientOrCommit((prev) => ({
        ...prev,
        filterIntensity: Math.round(intensity),
      }));
    },
    [handleSliderTransientOrCommit],
  );

  const handleAdjustmentChange = useCallback(
    (key: 'brightness' | 'temperature' | 'vibrance', value: number) => {
      if (key === 'brightness') {
        userTookOverExposureRef.current = true;
        setAutoAnalysis((a) =>
          a && !a.userTookOverExposure ? { ...a, userTookOverExposure: true } : a,
        );
      }
      handleSliderTransientOrCommit((prev) => ({
        ...prev,
        adjustments: {
          ...prev.adjustments,
          [key]: Math.round(value),
        },
      }));
    },
    [handleSliderTransientOrCommit],
  );

  const handleResetAdjustment = useCallback(
    (key: 'brightness' | 'temperature' | 'vibrance') => {
      commitChange((prev) => ({
        ...prev,
        adjustments: {
          ...prev.adjustments,
          [key]: 0,
        },
      }));
    },
    [commitChange],
  );

  const handleSelectFrame = useCallback(
    (type: FrameType) => {
      commitChange((prev) => ({
        ...prev,
        frame: {
          ...prev.frame,
          type,
        },
      }));
    },
    [commitChange],
  );

  const handleFrameWidthChange = useCallback(
    (widthPct: number) => {
      handleSliderTransientOrCommit((prev) => ({
        ...prev,
        frame: {
          ...prev.frame,
          widthPct: Math.round(widthPct),
        },
      }));
    },
    [handleSliderTransientOrCommit],
  );

  /* ---------------- M4-A Favorites & Personal Filters (R10 / T17-T18) ---------------- */

  const handleToggleFavorite = useCallback((filterId: string) => {
    if (filterId === 'original') return;
    setFavorites((prev) => {
      const exists = prev.includes(filterId);
      const next = exists
        ? prev.filter((id) => id !== filterId)
        : [...prev, filterId];
      const saveRes = saveFavorites(next);
      if (!saveRes.ok && saveRes.error) {
        setStyleStorageNotice(saveRes.error);
      }
      return next;
    });
  }, []);

  const handleOpenSavePreset = useCallback(() => {
    setShowMoreMenu(false);
    setShowAutoDrawer(false);
    const defaultName =
      recipe.filterId === 'original'
        ? '我的调色'
        : `${getFilterDefinition(recipe.filterId).name}微调`;
    setSavePresetModal({
      name: defaultName,
      duplicatePreset: null,
      error: null,
    });
  }, [recipe.filterId]);

  const handleSubmitSavePreset = useCallback(
    (overwriteExistingId?: string) => {
      if (!savePresetModal) return;
      const trimmed = savePresetModal.name.trim();
      if (!trimmed) {
        setSavePresetModal((m) =>
          m ? { ...m, error: '请输入滤镜名称。', duplicatePreset: null } : m,
        );
        return;
      }
      if (trimmed.length > 24) {
        setSavePresetModal((m) =>
          m
            ? {
                ...m,
                error: '名称请控制在 24 个字以内。',
                duplicatePreset: null,
              }
            : m,
        );
        return;
      }

      const duplicate = findPresetByNormalizedName(personalFilters, trimmed);
      if (duplicate && overwriteExistingId !== duplicate.id) {
        setSavePresetModal((m) =>
          m ? { ...m, duplicatePreset: duplicate, error: null } : m,
        );
        return;
      }

      const nextPreset = createPersonalFilterFromRecipe(
        trimmed,
        recipe,
        overwriteExistingId,
      );
      const nextList = overwriteExistingId
        ? personalFilters.map((p) =>
            p.id === overwriteExistingId
              ? { ...nextPreset, createdAt: p.createdAt }
              : p,
          )
        : [nextPreset, ...personalFilters];

      const saveRes = savePersonalFilters(nextList);
      if (!saveRes.ok) {
        setStyleStorageNotice(
          saveRes.error ??
            '保存「我的滤镜」到本机失败，当前编辑与内置滤镜不受影响。',
        );
        setSavePresetModal(null);
        return;
      }

      setPersonalFilters(nextList);
      setStyleStorageNotice(null);
      setSavePresetModal(null);
    },
    [savePresetModal, personalFilters, recipe],
  );

  const handleApplyPersonalFilter = useCallback(
    (preset: UserFilterPreset) => {
      const { recipe: applied, missingBaseFilter } =
        applyPersonalFilterToRecipe(latestRecipeRef.current, preset);
      if (applied.adjustments.brightness !== 0) {
        userTookOverExposureRef.current = true;
      }
      commitChange(() => applied);
      if (missingBaseFilter) {
        setStyleStorageNotice(
          `「${preset.name}」引用的基础滤镜已缺失，已自动回退为原色并保留亮度/色温/鲜艳微调。`,
        );
      }
    },
    [commitChange],
  );

  const handleOpenRenamePreset = useCallback((preset: UserFilterPreset) => {
    setRenamePresetModal({
      preset,
      name: preset.name,
      error: null,
    });
  }, []);

  const handleConfirmRenamePreset = useCallback(() => {
    if (!renamePresetModal) return;
    const trimmed = renamePresetModal.name.trim();
    if (!trimmed) {
      setRenamePresetModal((m) =>
        m ? { ...m, error: '请输入新的滤镜名称。' } : m,
      );
      return;
    }
    if (trimmed.length > 24) {
      setRenamePresetModal((m) =>
        m ? { ...m, error: '名称请控制在 24 个字以内。' } : m,
      );
      return;
    }
    const duplicate = findPresetByNormalizedName(
      personalFilters,
      trimmed,
      renamePresetModal.preset.id,
    );
    if (duplicate) {
      setRenamePresetModal((m) =>
        m ? { ...m, error: `已存在名为「${duplicate.name}」的个人滤镜。` } : m,
      );
      return;
    }

    const nextList = personalFilters.map((p) =>
      p.id === renamePresetModal.preset.id
        ? { ...p, name: trimmed, updatedAt: Date.now() }
        : p,
    );
    const saveRes = savePersonalFilters(nextList);
    if (!saveRes.ok) {
      setStyleStorageNotice(
        saveRes.error ?? '重命名保存失败，当前编辑与内置滤镜不受影响。',
      );
      setRenamePresetModal(null);
      return;
    }
    setPersonalFilters(nextList);
    setRenamePresetModal(null);
  }, [renamePresetModal, personalFilters]);

  const handleDeletePersonalFilter = useCallback(
    (preset: UserFilterPreset) => {
      // Strictly non-destructive to current photo recipe (T18)
      const nextList = personalFilters.filter((p) => p.id !== preset.id);
      const saveRes = savePersonalFilters(nextList);
      if (!saveRes.ok) {
        setStyleStorageNotice(
          saveRes.error ?? '删除个人滤镜时写入本机存储失败，当前照片效果不受影响。',
        );
        return;
      }
      setPersonalFilters(nextList);
    },
    [personalFilters],
  );

  /* ---------------- Output Dimensions & Export ---------------- */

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

  const warningNotices = useMemo(
    () => conversionNotices.filter((n) => n.level === 'warning'),
    [conversionNotices],
  );
  const infoNotices = useMemo(
    () => conversionNotices.filter((n) => n.level === 'info'),
    [conversionNotices],
  );

  const isExportRunStillValid = useCallback(
    (runId: number, photoId: string, revision: number): boolean => {
      return (
        runId === exportRunIdRef.current &&
        currentPhotoRef.current?.id === photoId &&
        recipeRevisionRef.current === revision
      );
    },
    [],
  );

  const runExport = useCallback(
    async (opts?: {
      maxLongEdge?: number;
      preferredMethod?: 'auto' | 'download' | 'web-share';
      formatOverride?: ExportMimeType;
    }) => {
      if (!photo || isExportingRef.current) return;

      autoApplyBlockedRef.current = true;
      const formatToUse = opts?.formatOverride ?? exportFormat;
      if (opts?.formatOverride && opts.formatOverride !== exportFormat) {
        setExportFormat(opts.formatOverride);
      }

      const runId = ++exportRunIdRef.current;
      const taskPhotoId = photo.id;
      const taskRevision = recipeRevisionRef.current;

      const abortController = new AbortController();
      exportAbortRef.current = abortController;
      setExportPhase('encoding');
      setExportFailure(null);
      setExportStageText('正在按原始像素重新编码副本…');

      const recipeSnapshot = cloneRecipe(recipe);

      const filename = nameTrackerRef.current.allocate(
        photo.fileName,
        formatToUse,
      );
      setNamePreviewTick((t) => t + 1);

      let artifact: RenderedExportArtifact;
      try {
        artifact = await exportPhotoWithRecipe(
          photo,
          recipeSnapshot,
          {
            format: formatToUse,
            quality: DEFAULT_JPEG_QUALITY,
            jpegBackground: DEFAULT_JPEG_BACKGROUND,
            maxLongEdge: opts?.maxLongEdge,
            filename,
          },
          abortController.signal,
        );
      } catch (err) {
        if (!isExportRunStillValid(runId, taskPhotoId, taskRevision)) {
          return;
        }
        setExportPhase('idle');
        setExportStageText('');
        if (err instanceof ExportRenderError && err.code === 'ABORTED') {
          return;
        }

        // PM-008: Calculate fallback based on the ACTUAL ATTEMPTED dimensions (including opts?.maxLongEdge)
        // so consecutive failures strictly decrease and never suggest the same failing size repeatedly!
        const attemptedPlan = computeOutputDimensions(
          photo.width,
          photo.height,
          recipeSnapshot,
          opts?.maxLongEdge,
        );
        const isFormatMismatch =
          err instanceof ExportRenderError && err.code === 'FORMAT_MISMATCH';

        let suggestedMaxLongEdge: number | undefined;
        let suggestedWidth: number | undefined;
        let suggestedHeight: number | undefined;
        if (!isFormatMismatch) {
          const candidateEdge = suggestFallbackLongEdge(
            attemptedPlan.width,
            attemptedPlan.height,
          );
          if (candidateEdge !== undefined) {
            const fallbackPlan = computeOutputDimensions(
              photo.width,
              photo.height,
              recipeSnapshot,
              candidateEdge,
            );
            if (
              fallbackPlan.downscaled &&
              (fallbackPlan.width < attemptedPlan.width ||
                fallbackPlan.height < attemptedPlan.height)
            ) {
              suggestedMaxLongEdge = candidateEdge;
              suggestedWidth = fallbackPlan.width;
              suggestedHeight = fallbackPlan.height;
            }
          }
        }

        setExportOutcome(null);
        setExportFailure({
          message:
            err instanceof Error
              ? err.message
              : '生成副本时发生错误，当前照片与编辑状态未受影响。',
          code: err instanceof ExportRenderError ? err.code : 'ENCODE_FAILED',
          suggestedMaxLongEdge,
          suggestedWidth,
          suggestedHeight,
          actualFormat:
            err instanceof ExportRenderError ? err.actualFormat : undefined,
        });
        setView('result');
        return;
      }

      if (
        abortController.signal.aborted ||
        !isExportRunStillValid(runId, taskPhotoId, taskRevision)
      ) {
        return;
      }

      setExportPhase('delivering');
      setExportStageText('副本已生成，请在系统窗口中完成或取消保存…');
      const outcome = await deliverExportArtifact(
        artifact,
        opts?.preferredMethod ?? 'auto',
        { sourceFileName: photo.fileName },
      );

      if (!isExportRunStillValid(runId, taskPhotoId, taskRevision)) {
        return;
      }

      setExportPhase('idle');
      setExportStageText('');
      setExportOutcome(outcome);

      // PM-005 #1: ONLY confirmed disk write ('confirmed-saved') marks revision saved & auto-replaces!
      // Unconfirmed browser downloads ('handed-to-download') & OS share sheets ('handed-to-system')
      // preserve current photo A, its undo history, and pending B until user explicitly confirms!
      if (outcome.status === 'confirmed-saved') {
        lastSavedRevisionRef.current = taskRevision;
        setLastSavedRevision(taskRevision);
        if (afterSaveReplace?.type === 'drop') {
          const nextFile = afterSaveReplace.file;
          setAfterSaveReplace(null);
          void handleFileLoad(nextFile, 'drop');
          return;
        }
      }

      setView('result');
    },
    [
      photo,
      recipe,
      exportFormat,
      afterSaveReplace,
      isExportRunStillValid,
      handleFileLoad,
      setExportPhase,
    ],
  );

  const handleCancelExport = useCallback(() => {
    if (exportPhase !== 'encoding') return;
    exportRunIdRef.current += 1;
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    setExportPhase('idle');
    setExportStageText('');
  }, [exportPhase, setExportPhase]);

  const handleRedeliverArtifact = useCallback(
    async (preferredMethod: 'auto' | 'download' | 'web-share') => {
      const artifact = exportOutcome?.artifact;
      if (!artifact || !photo || isExportingRef.current) return;

      const runId = ++exportRunIdRef.current;
      const taskPhotoId = photo.id;
      const taskRevision = recipeRevisionRef.current;

      setExportPhase('delivering');
      setExportStageText('正在交给系统保存，请在系统窗口中确认…');
      const outcome = await deliverExportArtifact(artifact, preferredMethod, {
        sourceFileName: photo.fileName,
      });

      if (!isExportRunStillValid(runId, taskPhotoId, taskRevision)) {
        return;
      }

      setExportPhase('idle');
      setExportStageText('');
      setExportOutcome(outcome);

      // PM-005 #1: Same strict rule on retry delivery — only 'confirmed-saved' auto-switches!
      if (outcome.status === 'confirmed-saved') {
        lastSavedRevisionRef.current = taskRevision;
        setLastSavedRevision(taskRevision);
        if (afterSaveReplace?.type === 'drop') {
          const nextFile = afterSaveReplace.file;
          setAfterSaveReplace(null);
          void handleFileLoad(nextFile, 'drop');
        }
      }
    },
    [
      exportOutcome,
      photo,
      afterSaveReplace,
      isExportRunStillValid,
      handleFileLoad,
      setExportPhase,
    ],
  );

  const handleConfirmSavedAndReplace = useCallback(() => {
    const action = afterSaveReplace;
    lastSavedRevisionRef.current = recipeRevisionRef.current;
    setLastSavedRevision(recipeRevisionRef.current);
    setAfterSaveReplace(null);
    if (!action) return;
    if (action.type === 'pick-photo') {
      triggerPhotoPickerNow();
    } else if (action.type === 'pick-file') {
      triggerFilePickerNow();
    } else {
      void handleFileLoad(action.file, 'drop');
    }
  }, [
    afterSaveReplace,
    triggerPhotoPickerNow,
    triggerFilePickerNow,
    handleFileLoad,
  ]);

  const themeToggleLabel =
    theme === 'dark' ? '切换浅色外观' : '切换深色外观';

  const activeStageRecipe = isComparing ? ORIGINAL_RECIPE : recipe;
  const activeFilterName = getFilterDefinition(recipe.filterId).name;

  const isUnconfirmedHandoff =
    exportOutcome?.status === 'handed-to-download' ||
    exportOutcome?.status === 'handed-to-system';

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
                disabled={isExporting}
                onClick={() => {
                  setAfterSaveReplace(null);
                  setView(photo ? 'viewer' : 'landing');
                }}
                data-testid="btn-back-to-viewer"
              >
                <BackIcon />
                <span>{view === 'preview' ? '返回编辑' : '返回照片'}</span>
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
                    disabled={isExporting}
                    onClick={handleOpenPreview}
                    data-testid="btn-open-preview"
                  >
                    预览
                  </button>
                )}
              </div>
            </>
          )}
        </header>

        {/* Non-destructive error banner: keeps current photo & edits intact on bad file input */}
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
                  onClick={triggerPhotoPickerNow}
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

        {/* M4-A non-blocking localStorage / personal-filter notice */}
        {styleStorageNotice && (
          <div
            className="pm-banner pm-banner--warn"
            role="alert"
            data-testid="style-storage-notice"
          >
            <div className="pm-banner-body">
              <span className="pm-banner-title">滤镜存储提示</span>
              <span>{styleStorageNotice}</span>
            </div>
            <button
              type="button"
              className="pm-banner-btn"
              onClick={() => setStyleStorageNotice(null)}
              data-testid="btn-dismiss-storage-notice"
            >
              知道了
            </button>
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
                  onClick={triggerPhotoPickerNow}
                  data-testid="btn-select-photo"
                >
                  选择照片
                </button>
                <button
                  type="button"
                  className="pm-btn-ghost"
                  onClick={triggerFilePickerNow}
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

        {/* 2. M2/M3 Single-Photo Editor */}
        {view === 'viewer' && photo && plannedDimensions && (
          <main className="pm-editor-layout" data-testid="view-viewer">
            {/* Left / Top column: Photo stage + M3 Auto summary + Compare / History bar */}
            <div className="pm-editor-canvas-col">
              <div className="pm-stage">
                {activeTool === 'crop' && cropDraft ? (
                  <CropWorkspace
                    photo={photo}
                    draftRecipe={cropDraftRecipe}
                    crop={cropDraft.crop}
                    lockedAspect={cropLockedAspect}
                    interactiveMode={isSliderDragging}
                    onCropChange={handleCropRectChange}
                  />
                ) : (
                  <div className="pm-canvas-wrap">
                    <PhotoCanvas
                      photo={photo}
                      recipe={activeStageRecipe}
                      interactiveMode={isSliderDragging}
                      showCheckerboard={photo.hasAlpha}
                    />
                    {isComparing && (
                      <span
                        className="pm-compare-pill"
                        data-testid="compare-indicator"
                      >
                        原图
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* M3 Compact Single-Line Auto-Correction Summary & Drawer */}
              {activeTool !== 'crop' && (
                <AutoAdjustBar
                  analysis={autoAnalysis}
                  recipe={recipe}
                  pendingStraightenAllowed={pendingStraightenAllowed}
                  pendingExposureAllowed={pendingExposureAllowed}
                  disabled={isExporting}
                  isOpen={showAutoDrawer}
                  onToggleOpen={() => setShowAutoDrawer((prev) => !prev)}
                  onClose={() => setShowAutoDrawer(false)}
                  onToggleStraighten={handleToggleAutoStraighten}
                  onToggleExposure={handleToggleAutoExposure}
                />
              )}

              {/* Action bar: Compare on left, subtle dimensions center, Undo / Redo / More on right */}
              <div className="pm-action-bar">
                <button
                  type="button"
                  className={`pm-compare-btn${isComparing ? ' pm-compare-btn--active' : ''}`}
                  aria-pressed={isComparing}
                  disabled={activeTool === 'crop'}
                  onClick={() => setIsComparing((prev) => !prev)}
                  data-testid="btn-compare-original"
                >
                  <CompareIcon width={18} height={18} />
                  <span>{isComparing ? '返回' : '原图'}</span>
                </button>

                <span
                  className="pm-dim-caption"
                  data-testid="photo-dimensions"
                >
                  {plannedDimensions.width} × {plannedDimensions.height}
                </span>

                <div className="pm-history-group">
                  <button
                    type="button"
                    className="pm-action-icon-btn"
                    disabled={!canUndo || activeTool === 'crop'}
                    onClick={handleUndo}
                    aria-label="撤销"
                    title="撤销 (Ctrl+Z)"
                    data-testid="btn-undo"
                  >
                    <UndoIcon />
                  </button>
                  <button
                    type="button"
                    className="pm-action-icon-btn"
                    disabled={!canRedo || activeTool === 'crop'}
                    onClick={handleRedo}
                    aria-label="重做"
                    title="重做 (Ctrl+Shift+Z)"
                    data-testid="btn-redo"
                  >
                    <RedoIcon />
                  </button>

                  <div className="pm-more-wrap" ref={moreMenuRef}>
                    <button
                      type="button"
                      className={`pm-action-icon-btn${showMoreMenu ? ' pm-action-icon-btn--active' : ''}`}
                      aria-label="更多操作"
                      aria-expanded={showMoreMenu}
                      aria-haspopup="menu"
                      onClick={() => setShowMoreMenu((prev) => !prev)}
                      data-testid="btn-more-menu"
                    >
                      <MoreIcon />
                    </button>

                    {showMoreMenu && (
                      <div
                        className="pm-more-menu"
                        role="menu"
                        aria-label="照片更多操作"
                        data-testid="more-menu-popover"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          className="pm-more-item"
                          disabled={!hasEdits}
                          onClick={handleResetPhoto}
                          data-testid="btn-reset-photo"
                        >
                          <ResetIcon />
                          <span>重置本张</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="pm-more-item"
                          onClick={() => {
                            setShowMoreMenu(false);
                            setShowInfoPanel((prev) => !prev);
                          }}
                          data-testid="btn-toggle-info"
                        >
                          <InfoIcon width={18} height={18} />
                          <span>
                            {showInfoPanel ? '隐藏照片信息' : '照片信息'}
                          </span>
                        </button>
                        <div className="pm-more-divider" role="separator" />
                        <button
                          type="button"
                          role="menuitem"
                          className="pm-more-item"
                          onClick={openPhotoPicker}
                          data-testid="btn-change-photo"
                        >
                          <PhotoIcon width={18} height={18} />
                          <span>换一张照片</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="pm-more-item"
                          onClick={openFilePicker}
                          data-testid="btn-change-file"
                        >
                          <FolderIcon width={18} height={18} />
                          <span>从文件选取（原始 HEIC）</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Right / Bottom column: Active tool panel + fixed 4-tool pill dock */}
            <div className="pm-editor-controls-col">
              {activeTool === 'filter' && (
                <FilterPanel
                  photo={photo}
                  recipe={recipe}
                  isLibraryOpen={isFilterLibraryOpen}
                  favorites={favorites}
                  personalFilters={personalFilters}
                  onToggleLibrary={setIsFilterLibraryOpen}
                  onSelectFilter={handleSelectFilter}
                  onToggleFavorite={handleToggleFavorite}
                  onApplyPersonalFilter={handleApplyPersonalFilter}
                  onOpenSavePreset={handleOpenSavePreset}
                  onRenamePersonalFilter={handleOpenRenamePreset}
                  onDeletePersonalFilter={handleDeletePersonalFilter}
                  onIntensityDragStart={handleSliderDragStart}
                  onIntensityChange={handleFilterIntensityChange}
                  onIntensityDragEnd={handleSliderDragEnd}
                />
              )}

              {activeTool === 'crop' && cropDraft && (
                <CropPanel
                  aspectPreset={cropDraft.aspectPreset}
                  aspectOrientation={cropDraft.aspectOrientation}
                  straightenDeg={cropDraft.straightenDeg}
                  hasDraftChanges={draftHasChanges}
                  onSelectPreset={handleCropSelectPreset}
                  onFlipOrientation={handleCropFlipOrientation}
                  onRotate90={handleCropRotate90}
                  onStraightenDragStart={() => setIsSliderDragging(true)}
                  onStraightenChange={handleCropStraightenChange}
                  onStraightenDragEnd={() => setIsSliderDragging(false)}
                  onResetStraighten={() => handleCropStraightenChange(0)}
                  onCancel={cancelCropDraft}
                  onApply={applyCropDraft}
                />
              )}

              {activeTool === 'adjust' && (
                <AdjustPanel
                  recipe={recipe}
                  onDragStart={handleSliderDragStart}
                  onChangeAdjustment={handleAdjustmentChange}
                  onDragEnd={handleSliderDragEnd}
                  onResetAdjustment={handleResetAdjustment}
                  onOpenSavePreset={handleOpenSavePreset}
                />
              )}

              {activeTool === 'frame' && (
                <FramePanel
                  photo={photo}
                  recipe={recipe}
                  outputWidth={plannedDimensions.width}
                  outputHeight={plannedDimensions.height}
                  onSelectFrame={handleSelectFrame}
                  onWidthDragStart={handleSliderDragStart}
                  onWidthChange={handleFrameWidthChange}
                  onWidthDragEnd={handleSliderDragEnd}
                />
              )}

              <nav className="pm-bottom-dock" aria-label="编辑工具">
                <div className="pm-dock-pill pm-dock-pill--4">
                  <button
                    type="button"
                    className={`pm-dock-item${activeTool === 'crop' ? ' pm-dock-item--active' : ''}`}
                    aria-pressed={activeTool === 'crop'}
                    onClick={() => handleSelectTool('crop')}
                    data-testid="tool-crop"
                  >
                    <CropToolIcon />
                    <span>构图</span>
                  </button>
                  <button
                    type="button"
                    className={`pm-dock-item${activeTool === 'filter' ? ' pm-dock-item--active' : ''}`}
                    aria-pressed={activeTool === 'filter'}
                    onClick={() => handleSelectTool('filter')}
                    data-testid="tool-filter"
                  >
                    <FilterToolIcon />
                    <span>滤镜</span>
                  </button>
                  <button
                    type="button"
                    className={`pm-dock-item${activeTool === 'adjust' ? ' pm-dock-item--active' : ''}`}
                    aria-pressed={activeTool === 'adjust'}
                    onClick={() => handleSelectTool('adjust')}
                    data-testid="tool-adjust"
                  >
                    <AdjustToolIcon />
                    <span>微调</span>
                  </button>
                  <button
                    type="button"
                    className={`pm-dock-item${activeTool === 'frame' ? ' pm-dock-item--active' : ''}`}
                    aria-pressed={activeTool === 'frame'}
                    onClick={() => handleSelectTool('frame')}
                    data-testid="tool-frame"
                  >
                    <FrameToolIcon />
                    <span>边框</span>
                  </button>
                </div>
              </nav>
            </div>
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
              {afterSaveReplace && (
                <div
                  className="pm-notice pm-notice--accent"
                  data-testid="save-then-replace-banner"
                >
                  {afterSaveReplace.type === 'drop'
                    ? `另存并确认当前副本后，将更换为「${afterSaveReplace.file.name}」。`
                    : '另存并确认当前副本后，可继续选择新照片。'}
                </div>
              )}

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
                <span className="pm-spec-label">效果与格式</span>
                <span className="pm-spec-value" data-testid="export-format-label">
                  {[
                    recipe.filterId === 'original'
                      ? '原色'
                      : `${activeFilterName} ${recipe.filterIntensity}%`,
                    recipe.frame.type === 'none'
                      ? '无框'
                      : recipe.frame.type === 'white'
                        ? `白边 ${recipe.frame.widthPct}%`
                        : recipe.frame.type === 'black'
                          ? `黑边 ${recipe.frame.widthPct}%`
                          : `拍立得 ${recipe.frame.widthPct}%`,
                    exportFormat === 'image/png'
                      ? 'PNG 透明'
                      : `JPEG ${Math.round(DEFAULT_JPEG_QUALITY * 100)}%`,
                  ].join(' · ')}
                </span>
              </div>
              <div className="pm-spec-row">
                <span className="pm-spec-label">副本文件名</span>
                <span
                  className="pm-spec-value pm-spec-filename"
                  data-testid="export-planned-filename"
                >
                  {renderReadableFilename(nextFilename)}
                </span>
              </div>

              {photo.hasAlpha && (
                <div>
                  <div className="pm-alpha-switch-label">
                    检测到透明通道，请选择输出方式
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

              {/* Important conversion risks stay prominently visible */}
              <div className="pm-notices" data-testid="conversion-notices">
                {warningNotices.map((notice) => (
                  <div
                    key={notice.id}
                    className="pm-notice pm-notice--warning"
                  >
                    <div className="pm-notice-title">{notice.title}</div>
                    <div>{notice.detail}</div>
                  </div>
                ))}
              </div>

              {/* Primary Save Action prominently above fold */}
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

              {/* Routine technical & privacy details collapsed by default */}
              {infoNotices.length > 0 && (
                <details
                  className="pm-tech-details"
                  data-testid="export-tech-details"
                >
                  <summary className="pm-tech-summary">
                    格式、色彩与隐私说明（{infoNotices.length} 项）
                  </summary>
                  <div className="pm-notices pm-notices--folded">
                    {infoNotices.map((notice) => (
                      <div key={notice.id} className="pm-notice">
                        <div className="pm-notice-title">{notice.title}</div>
                        <div>{notice.detail}</div>
                      </div>
                    ))}
                  </div>
                </details>
              )}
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
                      <h2
                        className="pm-result-title"
                        data-testid="result-failure-title"
                      >
                        {exportFailure.code === 'FORMAT_MISMATCH'
                          ? '输出格式校验未通过'
                          : '生成副本失败'}
                      </h2>
                      <p
                        className="pm-result-desc"
                        data-testid="result-failure-detail"
                      >
                        {exportFailure.message}
                      </p>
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
                    原照片与当前编辑状态已完整保留，未进行静默缩图或强行改写扩展名。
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
                    {exportFailure.code === 'FORMAT_MISMATCH' &&
                      exportFailure.actualFormat === 'png' && (
                        <button
                          type="button"
                          className="pm-btn-secondary"
                          onClick={() =>
                            void runExport({ formatOverride: 'image/png' })
                          }
                          data-testid="btn-switch-format-png"
                        >
                          改按 PNG 导出
                        </button>
                      )}
                    {exportFailure.suggestedMaxLongEdge !== undefined &&
                      exportFailure.suggestedWidth !== undefined &&
                      exportFailure.suggestedHeight !== undefined && (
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
                      )}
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
                          : exportOutcome.status === 'cancelled' ||
                              exportOutcome.status === 'blocked-same-name'
                            ? 'pm-result-icon--warn'
                            : 'pm-result-icon--error'
                      }`}
                    >
                      {exportOutcome.status === 'failed' ||
                      exportOutcome.status === 'cancelled' ||
                      exportOutcome.status === 'blocked-same-name' ? (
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
                            : exportOutcome.status === 'cancelled' ||
                                exportOutcome.status === 'blocked-same-name'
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
                              : exportOutcome.status === 'blocked-same-name'
                                ? '已阻止同名覆盖'
                                : exportOutcome.status === 'cancelled'
                                  ? '用户已取消'
                                  : '交付失败'}
                      </span>
                    </div>
                  </div>

                  {/* PM-005 #1: Honest unconfirmed-handoff guard when replacing photo after download/share */}
                  {isUnconfirmedHandoff && afterSaveReplace && (
                    <div
                      className="pm-notice pm-notice--warning"
                      data-testid="unconfirmed-replace-notice"
                    >
                      <div className="pm-notice-title">请先核对副本是否已保存</div>
                      <div>
                        网页无法确认系统或浏览器是否已实际写入文件；为避免丢失当前编辑，已暂时保留当前照片与撤销记录。确认副本无误后再点击下方继续换图。
                      </div>
                    </div>
                  )}

                  {exportOutcome.artifact && (
                    <div>
                      <div className="pm-spec-row">
                        <span className="pm-spec-label">副本文件名</span>
                        <span
                          className="pm-spec-value pm-spec-filename"
                          data-testid="result-filename"
                        >
                          {renderReadableFilename(
                            exportOutcome.artifact.filename,
                          )}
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
                      exportOutcome.status === 'failed' ||
                      exportOutcome.status === 'blocked-same-name') &&
                      exportOutcome.artifact && (
                        <>
                          <button
                            type="button"
                            className="pm-cta-pill pm-cta-pill--lg"
                            onClick={() => void handleRedeliverArtifact('auto')}
                            data-testid="btn-retry-deliver"
                          >
                            {exportOutcome.status === 'blocked-same-name'
                              ? '另选副本名称保存'
                              : '重新交给系统保存'}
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

                    {/* PM-005 #1: Explicit user confirmation before replacing photo on unconfirmed download/share */}
                    {isUnconfirmedHandoff && afterSaveReplace && (
                      <>
                        <button
                          type="button"
                          className="pm-cta-pill pm-cta-pill--lg"
                          onClick={handleConfirmSavedAndReplace}
                          data-testid="btn-confirm-saved-replace"
                        >
                          确认已保存，继续换图
                        </button>
                        {exportOutcome.artifact && (
                          <button
                            type="button"
                            className="pm-btn-secondary"
                            onClick={() =>
                              void handleRedeliverArtifact('download')
                            }
                            data-testid="btn-retry-unconfirmed-download"
                          >
                            重试下载
                          </button>
                        )}
                      </>
                    )}

                    {/* Confirmed picker save with pending pick-photo / pick-file */}
                    {exportOutcome.status === 'confirmed-saved' &&
                      afterSaveReplace && (
                        <button
                          type="button"
                          className="pm-cta-pill pm-cta-pill--lg"
                          onClick={handleConfirmSavedAndReplace}
                          data-testid="btn-confirm-saved-replace"
                        >
                          继续选择新照片
                        </button>
                      )}

                    {exportOutcome.status !== 'cancelled' &&
                      exportOutcome.status !== 'failed' &&
                      exportOutcome.status !== 'blocked-same-name' &&
                      !afterSaveReplace && (
                        <button
                          type="button"
                          className="pm-cta-pill pm-cta-pill--lg"
                          onClick={() => setView('viewer')}
                          data-testid="btn-continue-viewing"
                        >
                          继续编辑当前照片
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

      {/* Photo Info Modal */}
      {showInfoPanel && photo && (
        <div
          className="pm-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="照片解码信息"
          onClick={() => setShowInfoPanel(false)}
        >
          <section
            className="pm-info-modal"
            data-testid="photo-info-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pm-modal-header">
              <h2 className="pm-modal-title">照片信息</h2>
              <button
                type="button"
                className="pm-btn-ghost"
                onClick={() => setShowInfoPanel(false)}
                data-testid="btn-close-info"
              >
                关闭
              </button>
            </div>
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
                  EXIF {photo.exifOrientation} · {formatBytes(photo.fileSize)}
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
        </div>
      )}

      {/* M3 Auto-Straighten Crop Framing Impact Confirm Dialog (PM-016 visual before/after preview) */}
      {pendingAutoCropConfirm && photo && (
        <div
          className="pm-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="取景范围变化确认"
          data-testid="auto-straighten-crop-dialog"
        >
          <div className="pm-overlay-card pm-guard-card pm-crop-impact-card">
            <h2 className="pm-overlay-title">
              {pendingAutoCropConfirm.nextEnabled
                ? '开启自动摆正将改变当前取景'
                : '关闭自动摆正将改变当前取景'}
            </h2>
            <div className="pm-crop-impact-previews">
              <div
                className="pm-crop-impact-pane"
                data-testid="auto-crop-preview-before"
              >
                <div className="pm-crop-impact-thumb">
                  <PhotoCanvas
                    photo={photo}
                    recipe={recipe}
                    flatCorners
                    ariaLabel="切换前取景预览"
                  />
                </div>
                <span className="pm-crop-impact-label">
                  当前 · {pendingAutoCropConfirm.beforeWidth}×
                  {pendingAutoCropConfirm.beforeHeight}
                </span>
              </div>
              <div
                className="pm-crop-impact-pane"
                data-testid="auto-crop-preview-after"
              >
                <div className="pm-crop-impact-thumb">
                  <PhotoCanvas
                    photo={photo}
                    recipe={pendingAutoCropConfirm.candidateRecipe}
                    flatCorners
                    ariaLabel="切换后取景预览"
                  />
                </div>
                <span className="pm-crop-impact-label pm-crop-impact-label--after">
                  切换后 · {pendingAutoCropConfirm.afterWidth}×
                  {pendingAutoCropConfirm.afterHeight}
                </span>
              </div>
            </div>
            <p className="pm-overlay-sub">
              当前照片包含自定义裁剪，切换自动摆正会使裁后画面尺寸从{' '}
              {pendingAutoCropConfirm.beforeWidth} ×{' '}
              {pendingAutoCropConfirm.beforeHeight} px 变为{' '}
              {pendingAutoCropConfirm.afterWidth} ×{' '}
              {pendingAutoCropConfirm.afterHeight} px。
            </p>
            <div className="pm-guard-actions">
              <button
                type="button"
                className="pm-cta-pill pm-cta-pill--lg"
                onClick={() => {
                  const next = pendingAutoCropConfirm.nextEnabled;
                  setPendingAutoCropConfirm(null);
                  applyAutoStraightenToggle(next);
                }}
                data-testid="btn-auto-crop-confirm"
              >
                确认切换
              </button>
              <button
                type="button"
                className="pm-btn-ghost"
                onClick={() => setPendingAutoCropConfirm(null)}
                data-testid="btn-auto-crop-cancel"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* M4-A Save Personal Filter Dialog (T18) */}
      {savePresetModal && (
        <div
          className="pm-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="保存为我的滤镜"
          data-testid="save-preset-dialog"
        >
          <div className="pm-overlay-card pm-guard-card">
            <h2 className="pm-overlay-title">保存为我的滤镜</h2>
            <p className="pm-overlay-sub">
              仅保存当前内置滤镜（{activeFilterName}
              {recipe.filterId === 'original'
                ? ''
                : ` ${recipe.filterIntensity}%`}
              ）与亮度/色温/鲜艳微调，不保存裁剪、旋转、自动修正与边框。
            </p>
            <input
              type="text"
              className="pm-text-input"
              maxLength={24}
              placeholder="给这个风格起个名字，如：海边清透"
              value={savePresetModal.name}
              onChange={(e) =>
                setSavePresetModal({
                  name: e.currentTarget.value,
                  duplicatePreset: null,
                  error: null,
                })
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSubmitSavePreset();
                }
              }}
              autoFocus
              data-testid="input-preset-name"
            />
            {savePresetModal.error && (
              <div
                className="pm-modal-error"
                role="alert"
                data-testid="save-preset-error"
              >
                {savePresetModal.error}
              </div>
            )}
            {savePresetModal.duplicatePreset && (
              <div
                className="pm-modal-warn"
                role="alert"
                data-testid="save-preset-duplicate-warning"
              >
                已存在同名滤镜「{savePresetModal.duplicatePreset.name}
                」。你可以修改上方名称，或直接覆盖已有滤镜。
              </div>
            )}
            <div className="pm-guard-actions">
              {savePresetModal.duplicatePreset ? (
                <button
                  type="button"
                  className="pm-cta-pill pm-cta-pill--lg"
                  onClick={() =>
                    handleSubmitSavePreset(savePresetModal.duplicatePreset?.id)
                  }
                  data-testid="btn-overwrite-preset"
                >
                  覆盖同名滤镜
                </button>
              ) : (
                <button
                  type="button"
                  className="pm-cta-pill pm-cta-pill--lg"
                  onClick={() => handleSubmitSavePreset()}
                  data-testid="btn-confirm-save-preset"
                >
                  保存
                </button>
              )}
              <button
                type="button"
                className="pm-btn-ghost"
                onClick={() => setSavePresetModal(null)}
                data-testid="btn-cancel-save-preset"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* M4-A Rename Personal Filter Dialog (T18) */}
      {renamePresetModal && (
        <div
          className="pm-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="重命名我的滤镜"
          data-testid="rename-preset-dialog"
        >
          <div className="pm-overlay-card pm-guard-card">
            <h2 className="pm-overlay-title">重命名我的滤镜</h2>
            <input
              type="text"
              className="pm-text-input"
              maxLength={24}
              value={renamePresetModal.name}
              onChange={(e) => {
                const nextName = e.currentTarget.value;
                setRenamePresetModal((m) =>
                  m ? { ...m, name: nextName, error: null } : m,
                );
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleConfirmRenamePreset();
                }
              }}
              autoFocus
              data-testid="input-rename-preset"
            />
            {renamePresetModal.error && (
              <div
                className="pm-modal-error"
                role="alert"
                data-testid="rename-preset-error"
              >
                {renamePresetModal.error}
              </div>
            )}
            <div className="pm-guard-actions">
              <button
                type="button"
                className="pm-cta-pill pm-cta-pill--lg"
                onClick={handleConfirmRenamePreset}
                data-testid="btn-confirm-rename-preset"
              >
                确认重命名
              </button>
              <button
                type="button"
                className="pm-btn-ghost"
                onClick={() => setRenamePresetModal(null)}
                data-testid="btn-cancel-rename-preset"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Uncommitted Crop Draft Guard Dialog (tool switch / preview) */}
      {pendingCropNav && (
        <div
          className="pm-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="构图尚未应用"
          data-testid="crop-guard-dialog"
        >
          <div className="pm-overlay-card pm-guard-card">
            <h2 className="pm-overlay-title">构图尚未应用</h2>
            <p className="pm-overlay-sub">
              你有未确认的裁剪或角度调整，是否先应用这些修改？
            </p>
            <div className="pm-guard-actions">
              <button
                type="button"
                className="pm-cta-pill pm-cta-pill--lg"
                onClick={handleCropGuardApply}
                data-testid="btn-crop-guard-apply"
              >
                应用构图
              </button>
              <button
                type="button"
                className="pm-btn-secondary"
                onClick={handleCropGuardDiscard}
                data-testid="btn-crop-guard-discard"
              >
                放弃修改
              </button>
              <button
                type="button"
                className="pm-btn-ghost"
                onClick={() => setPendingCropNav(null)}
                data-testid="btn-crop-guard-stay"
              >
                继续构图
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PM-005 Unified Unsaved Edits / Crop Draft Protection Dialog on Photo Replace */}
      {pendingReplaceAction && (
        <div
          className="pm-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="当前照片有未保存的修改"
          data-testid="unsaved-replace-dialog"
        >
          <div className="pm-overlay-card pm-guard-card">
            <h2 className="pm-overlay-title">当前照片有未保存的修改</h2>
            <p className="pm-overlay-sub">
              {draftHasChanges
                ? '包含尚未确认的裁剪或拉直调整，更换照片将清空本次编辑记录（原图文件不受影响）。'
                : '更换照片将清空本次未确认另存的编辑记录（原图文件不受影响）。'}
            </p>
            <div className="pm-guard-actions">
              <button
                type="button"
                className="pm-cta-pill pm-cta-pill--lg"
                onClick={() => setPendingReplaceAction(null)}
                data-testid="btn-unsaved-stay"
              >
                留在当前照片
              </button>
              <button
                type="button"
                className="pm-btn-secondary"
                onClick={handleUnsavedSaveThenReplace}
                data-testid="btn-unsaved-save-then-replace"
              >
                另存后更换
              </button>
              <button
                type="button"
                className="pm-btn-ghost"
                onClick={handleUnsavedDiscardAndReplace}
                data-testid="btn-unsaved-discard"
              >
                放弃并更换
              </button>
            </div>
          </div>
        </div>
      )}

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
            <h2 className="pm-overlay-title">
              {exportPhase === 'delivering' ? '等待系统保存' : '正在另存副本'}
            </h2>
            <p className="pm-overlay-sub">{exportStageText}</p>
            {exportPhase === 'encoding' ? (
              <button
                type="button"
                className="pm-btn-secondary"
                onClick={handleCancelExport}
                data-testid="btn-cancel-export"
              >
                取消编码
              </button>
            ) : (
              <p className="pm-overlay-hint" data-testid="export-os-delivery-hint">
                已交给系统处理，请在系统弹窗中确认或取消；期间请勿切换照片。
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
