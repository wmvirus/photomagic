import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { EditRecipe, SourcePhoto } from '../types/photo';
import {
  BUILTIN_FILTERS,
  FILTER_GROUPS,
  ORIGINAL_FILTER,
  QUICK_FEATURED_IDS,
  getFilterDefinition,
  hasFilterDefinition,
  type FilterDefinition,
  type FilterGroup,
} from '../core/filters';
import type { UserFilterPreset } from '../core/userStyles';
import {
  FRAME_MAX_PCT,
  FRAME_MIN_PCT,
  FRAME_OPTIONS,
  type FrameType,
} from '../core/frames';
import {
  STRAIGHTEN_MAX_DEG,
  STRAIGHTEN_MIN_DEG,
  type AspectOrientation,
  type CropAspectPreset,
} from '../core/geometry';
import { renderRecipeToCanvas } from '../core/pipeline';
import {
  BookmarkIcon,
  CheckIcon,
  EditIcon,
  FlipOrientationIcon,
  GridAllIcon,
  RotateCcwIcon,
  RotateCwIcon,
  StarIcon,
  TrashIcon,
} from './Icons';

/* ========================= Shared Morandi Slider ========================= */

interface SliderRowProps {
  id: string;
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  valueText: string;
  bipolar?: boolean;
  disabled?: boolean;
  resettable?: boolean;
  resetLabel?: string;
  onReset?: () => void;
  onDragStart?: () => void;
  onChange: (value: number) => void;
  onDragEnd?: () => void;
  testId?: string;
  valueTestId?: string;
}

export function SliderRow({
  id,
  label,
  min,
  max,
  step = 1,
  value,
  valueText,
  bipolar = false,
  disabled = false,
  resettable = false,
  resetLabel,
  onReset,
  onDragStart,
  onChange,
  onDragEnd,
  testId,
  valueTestId,
}: SliderRowProps) {
  const isPointerActiveRef = useRef(false);
  const range = max - min;
  const pct = range > 0 ? ((value - min) / range) * 100 : 0;

  let trackStyle: CSSProperties;
  if (bipolar) {
    const zeroPct = ((0 - min) / range) * 100;
    const fillStart = Math.min(zeroPct, pct);
    const fillEnd = Math.max(zeroPct, pct);
    trackStyle = {
      '--fill-start': `${fillStart}%`,
      '--fill-end': `${fillEnd}%`,
    } as CSSProperties;
  } else {
    trackStyle = {
      '--fill-start': '0%',
      '--fill-end': `${pct}%`,
    } as CSSProperties;
  }

  const handleEnd = () => {
    if (!isPointerActiveRef.current) return;
    isPointerActiveRef.current = false;
    onDragEnd?.();
  };

  return (
    <div className={`pm-slider-row${disabled ? ' pm-slider-row--disabled' : ''}`}>
      <label className="pm-slider-label" htmlFor={id}>
        {label}
      </label>
      <div className="pm-slider-track-wrap" style={trackStyle}>
        <input
          id={id}
          type="range"
          className="pm-slider-input"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-label={label}
          aria-valuetext={valueText}
          data-testid={testId}
          onPointerDown={() => {
            if (disabled) return;
            isPointerActiveRef.current = true;
            onDragStart?.();
          }}
          onPointerUp={handleEnd}
          onPointerCancel={handleEnd}
          onLostPointerCapture={handleEnd}
          onChange={(e) => onChange(Number(e.currentTarget.value))}
        />
      </div>
      {resettable && onReset ? (
        <button
          type="button"
          className={`pm-slider-value-btn${value !== 0 ? ' pm-slider-value-btn--active' : ''}`}
          disabled={disabled}
          onClick={onReset}
          title={resetLabel ?? `复位${label}`}
          aria-label={resetLabel ?? `复位${label}`}
          data-testid={valueTestId}
        >
          {valueText}
        </button>
      ) : (
        <span className="pm-slider-value" data-testid={valueTestId}>
          {valueText}
        </span>
      )}
    </div>
  );
}

/* ========================= Filter Thumbnail (Memoized per card for PM-010) ========================= */

interface LiveThumbCanvasProps {
  photo: SourcePhoto;
  rotate90: 0 | 1 | 2 | 3;
  straightenDeg: number;
  autoExposureEv: number;
  cropLeft: number;
  cropTop: number;
  cropWidth: number;
  cropHeight: number;
  brightness: number;
  temperature: number;
  vibrance: number;
  filterId: string;
  filterVersion: number;
  filterIntensity: number;
  className?: string;
}

const LiveThumbCanvas = memo(function LiveThumbCanvas({
  photo,
  rotate90,
  straightenDeg,
  autoExposureEv,
  cropLeft,
  cropTop,
  cropWidth,
  cropHeight,
  brightness,
  temperature,
  vibrance,
  filterId,
  filterVersion,
  filterIntensity,
  className = 'pm-thumb-canvas',
}: LiveThumbCanvasProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const thumbRecipe: EditRecipe = {
      version: 1,
      rotate90,
      straightenDeg,
      straightenSource: 'none',
      autoExposureEv,
      crop: {
        left: cropLeft,
        top: cropTop,
        width: cropWidth,
        height: cropHeight,
      },
      filterId,
      filterVersion,
      filterIntensity,
      adjustments: { brightness, temperature, vibrance },
      frame: { type: 'none', widthPct: 6 },
    };
    renderRecipeToCanvas(canvas, {
      source: photo.previewBitmap,
      sourceFullWidth: photo.width,
      sourceFullHeight: photo.height,
      recipe: thumbRecipe,
      maxLongEdge: 160,
      ignoreFrame: true,
    });
  }, [
    photo,
    rotate90,
    straightenDeg,
    autoExposureEv,
    cropLeft,
    cropTop,
    cropWidth,
    cropHeight,
    brightness,
    temperature,
    vibrance,
    filterId,
    filterVersion,
    filterIntensity,
  ]);

  return (
    <canvas
      ref={ref}
      className={className}
      aria-hidden="true"
      data-thumb-photo-id={photo.id}
      data-thumb-intensity={filterIntensity}
    />
  );
});

/* ========================= 1. Filter Panel & M4-A Library ========================= */

type FilterLibraryTab =
  | 'all'
  | Exclude<FilterGroup, 'original'>
  | 'favorites'
  | 'my-filters';

interface FilterPanelProps {
  photo: SourcePhoto;
  recipe: EditRecipe;
  isLibraryOpen: boolean;
  favorites: readonly string[];
  personalFilters: readonly UserFilterPreset[];
  onToggleLibrary: (open: boolean) => void;
  onSelectFilter: (filterId: string) => void;
  onToggleFavorite: (filterId: string) => void;
  onApplyPersonalFilter: (preset: UserFilterPreset) => void;
  onOpenSavePreset: () => void;
  onRenamePersonalFilter: (preset: UserFilterPreset) => void;
  onDeletePersonalFilter: (preset: UserFilterPreset) => void;
  onIntensityDragStart: () => void;
  onIntensityChange: (intensity: number) => void;
  onIntensityDragEnd: () => void;
}

function summarizePresetAdjustments(preset: UserFilterPreset): string {
  const baseName = hasFilterDefinition(preset.filterId)
    ? getFilterDefinition(preset.filterId).name
    : `缺失(${preset.filterId})`;
  const parts: string[] = [
    preset.filterId === 'original'
      ? '原色'
      : `${baseName} ${preset.filterIntensity}%`,
  ];
  if (preset.adjustments.brightness !== 0) {
    parts.push(
      `亮度 ${preset.adjustments.brightness > 0 ? '+' : ''}${preset.adjustments.brightness}`,
    );
  }
  if (preset.adjustments.temperature !== 0) {
    parts.push(
      `色温 ${preset.adjustments.temperature > 0 ? '+' : ''}${preset.adjustments.temperature}`,
    );
  }
  if (preset.adjustments.vibrance !== 0) {
    parts.push(
      `鲜艳 ${preset.adjustments.vibrance > 0 ? '+' : ''}${preset.adjustments.vibrance}`,
    );
  }
  return parts.join(' · ');
}

export function FilterPanel({
  photo,
  recipe,
  isLibraryOpen,
  favorites,
  personalFilters,
  onToggleLibrary,
  onSelectFilter,
  onToggleFavorite,
  onApplyPersonalFilter,
  onOpenSavePreset,
  onRenamePersonalFilter,
  onDeletePersonalFilter,
  onIntensityDragStart,
  onIntensityChange,
  onIntensityDragEnd,
}: FilterPanelProps) {
  const [activeTab, setActiveTab] = useState<FilterLibraryTab>('all');
  const isOriginal = recipe.filterId === 'original';

  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);

  // Compact strip shows Original + 3 featured filters (always surfacing active filter if outside default 3)
  const compactFilters = useMemo<FilterDefinition[]>(() => {
    const featured = QUICK_FEATURED_IDS.map((id) => getFilterDefinition(id));
    if (
      recipe.filterId !== 'original' &&
      !featured.some((f) => f.id === recipe.filterId) &&
      hasFilterDefinition(recipe.filterId)
    ) {
      featured[2] = getFilterDefinition(recipe.filterId);
    }
    return [ORIGINAL_FILTER, ...featured];
  }, [recipe.filterId]);

  const visibleLibraryFilters = useMemo<readonly FilterDefinition[]>(() => {
    if (activeTab === 'all') return BUILTIN_FILTERS;
    if (activeTab === 'favorites') {
      return BUILTIN_FILTERS.filter((f) => favoriteSet.has(f.id));
    }
    if (activeTab === 'my-filters') return [];
    return BUILTIN_FILTERS.filter((f) => f.group === activeTab);
  }, [activeTab, favoriteSet]);

  if (isLibraryOpen) {
    return (
      <section
        className="pm-tool-panel pm-filter-library"
        aria-label="全部滤镜库"
        data-testid="panel-filter-library"
      >
        <div className="pm-library-header">
          <div className="pm-library-header-left">
            <button
              type="button"
              role="radio"
              aria-checked={isOriginal}
              className={`pm-library-original-chip${isOriginal ? ' pm-library-original-chip--active' : ''}`}
              onClick={() => onSelectFilter('original')}
              data-testid="library-original-btn"
            >
              <span>{ORIGINAL_FILTER.name}</span>
              {isOriginal && <CheckIcon className="pm-library-chip-check" />}
            </button>
          </div>
          <button
            type="button"
            className="pm-library-close-btn"
            onClick={() => onToggleLibrary(false)}
            data-testid="btn-close-filter-library"
          >
            收起滤镜
          </button>
        </div>

        <div
          className="pm-library-tabs"
          role="tablist"
          aria-label="滤镜分组"
          data-testid="filter-library-tabs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'all'}
            className={`pm-library-tab${activeTab === 'all' ? ' pm-library-tab--active' : ''}`}
            onClick={() => setActiveTab('all')}
            data-testid="filter-tab-all"
          >
            全部 ({BUILTIN_FILTERS.length})
          </button>
          {FILTER_GROUPS.map((grp) => (
            <button
              key={grp.id}
              type="button"
              role="tab"
              aria-selected={activeTab === grp.id}
              className={`pm-library-tab${activeTab === grp.id ? ' pm-library-tab--active' : ''}`}
              onClick={() => setActiveTab(grp.id)}
              data-testid={`filter-tab-${grp.id}`}
            >
              {grp.name}
            </button>
          ))}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'favorites'}
            className={`pm-library-tab${activeTab === 'favorites' ? ' pm-library-tab--active' : ''}`}
            onClick={() => setActiveTab('favorites')}
            data-testid="filter-tab-favorites"
          >
            收藏{favorites.length > 0 ? ` (${favorites.length})` : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'my-filters'}
            className={`pm-library-tab${activeTab === 'my-filters' ? ' pm-library-tab--active' : ''}`}
            onClick={() => setActiveTab('my-filters')}
            data-testid="filter-tab-my-filters"
          >
            我的滤镜
            {personalFilters.length > 0 ? ` (${personalFilters.length})` : ''}
          </button>
        </div>

        {activeTab === 'my-filters' ? (
          <div className="pm-my-filters-body" data-testid="my-filters-panel">
            <div className="pm-my-filters-toolbar">
              <span className="pm-my-filters-hint">
                应用将替换当前滤镜、强度与三项微调，保留构图、自动修正与边框。
              </span>
              <button
                type="button"
                className="pm-mini-tool-btn pm-mini-tool-btn--active"
                onClick={onOpenSavePreset}
                data-testid="btn-save-preset-from-library"
              >
                <BookmarkIcon width={14} height={14} />
                <span>保存当前</span>
              </button>
            </div>

            {personalFilters.length === 0 ? (
              <div
                className="pm-library-empty"
                data-testid="my-filters-empty"
              >
                还没有个人滤镜。调好滤镜与微调后，点击「保存当前」即可存入本机反复使用。
              </div>
            ) : (
              <div className="pm-my-filters-list">
                {personalFilters.map((preset) => {
                  const missingBase = !hasFilterDefinition(preset.filterId);
                  const previewFilterId = missingBase
                    ? 'original'
                    : preset.filterId;
                  const previewIntensity = missingBase
                    ? 0
                    : preset.filterIntensity;
                  const isMatchingCurrent =
                    recipe.filterId === previewFilterId &&
                    (previewFilterId === 'original' ||
                      recipe.filterIntensity === previewIntensity) &&
                    recipe.adjustments.brightness ===
                      preset.adjustments.brightness &&
                    recipe.adjustments.temperature ===
                      preset.adjustments.temperature &&
                    recipe.adjustments.vibrance ===
                      preset.adjustments.vibrance;

                  return (
                    <div
                      key={preset.id}
                      className={`pm-preset-row${isMatchingCurrent ? ' pm-preset-row--active' : ''}`}
                      data-testid={`personal-filter-card-${preset.id}`}
                    >
                      <button
                        type="button"
                        className="pm-preset-apply-btn"
                        onClick={() => onApplyPersonalFilter(preset)}
                        data-testid={`preset-apply-${preset.id}`}
                      >
                        <div className="pm-preset-thumb">
                          <LiveThumbCanvas
                            photo={photo}
                            rotate90={recipe.rotate90}
                            straightenDeg={recipe.straightenDeg}
                            autoExposureEv={recipe.autoExposureEv}
                            cropLeft={recipe.crop.left}
                            cropTop={recipe.crop.top}
                            cropWidth={recipe.crop.width}
                            cropHeight={recipe.crop.height}
                            brightness={preset.adjustments.brightness}
                            temperature={preset.adjustments.temperature}
                            vibrance={preset.adjustments.vibrance}
                            filterId={previewFilterId}
                            filterVersion={preset.filterVersion}
                            filterIntensity={previewIntensity}
                            className="pm-preset-thumb-canvas"
                          />
                        </div>
                        <div className="pm-preset-meta">
                          <div
                            className="pm-preset-name"
                            data-testid={`personal-filter-name-${preset.id}`}
                          >
                            {preset.name}
                          </div>
                          <div className="pm-preset-summary">
                            {summarizePresetAdjustments(preset)}
                          </div>
                          {missingBase && (
                            <div className="pm-preset-warn">
                              基础滤镜已缺失，应用将回退原色并保留三项微调
                            </div>
                          )}
                        </div>
                      </button>

                      <div className="pm-preset-actions">
                        <button
                          type="button"
                          className="pm-preset-icon-btn"
                          aria-label={`重命名 ${preset.name}`}
                          title="重命名"
                          onClick={() => onRenamePersonalFilter(preset)}
                          data-testid={`preset-rename-${preset.id}`}
                        >
                          <EditIcon />
                        </button>
                        <button
                          type="button"
                          className="pm-preset-icon-btn pm-preset-icon-btn--danger"
                          aria-label={`删除 ${preset.name}`}
                          title="删除"
                          onClick={() => onDeletePersonalFilter(preset)}
                          data-testid={`preset-delete-${preset.id}`}
                        >
                          <TrashIcon />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : visibleLibraryFilters.length === 0 ? (
          <div className="pm-library-empty" data-testid="favorites-empty">
            暂无收藏滤镜，点击任一滤镜右上角的星标即可收藏到此处。
          </div>
        ) : (
          <div
            className={`pm-library-grid${activeTab === 'all' ? ' pm-library-grid--4col' : ' pm-library-grid--3col'}`}
            role="radiogroup"
            aria-label="内置滤镜列表"
            data-testid="filter-library-grid"
          >
            {visibleLibraryFilters.map((filter) => {
              const isActive = recipe.filterId === filter.id;
              const isFav = favoriteSet.has(filter.id);
              const previewIntensity = isActive
                ? recipe.filterIntensity
                : filter.defaultIntensity;
              return (
                <div
                  key={filter.id}
                  className={`pm-lib-card-wrap${isActive ? ' pm-lib-card-wrap--active' : ''}`}
                  data-filter-group={filter.group}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={isActive}
                    className="pm-lib-card-btn"
                    onClick={() => onSelectFilter(filter.id)}
                    data-testid={`library-filter-${filter.id}`}
                  >
                    <div className="pm-lib-thumb-box">
                      <LiveThumbCanvas
                        photo={photo}
                        rotate90={recipe.rotate90}
                        straightenDeg={recipe.straightenDeg}
                        autoExposureEv={recipe.autoExposureEv}
                        cropLeft={recipe.crop.left}
                        cropTop={recipe.crop.top}
                        cropWidth={recipe.crop.width}
                        cropHeight={recipe.crop.height}
                        brightness={recipe.adjustments.brightness}
                        temperature={recipe.adjustments.temperature}
                        vibrance={recipe.adjustments.vibrance}
                        filterId={filter.id}
                        filterVersion={filter.version}
                        filterIntensity={previewIntensity}
                        className="pm-lib-thumb-canvas"
                      />
                      {isActive && (
                        <span className="pm-lib-check-badge" aria-hidden="true">
                          <CheckIcon />
                        </span>
                      )}
                    </div>
                    <span className="pm-lib-filter-name">{filter.name}</span>
                  </button>
                  <button
                    type="button"
                    className={`pm-lib-fav-btn${isFav ? ' pm-lib-fav-btn--active' : ''}`}
                    aria-pressed={isFav}
                    aria-label={isFav ? `取消收藏 ${filter.name}` : `收藏 ${filter.name}`}
                    title={isFav ? '取消收藏' : '收藏'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFavorite(filter.id);
                    }}
                    data-testid={`fav-toggle-${filter.id}`}
                  >
                    <StarIcon filled={isFav} width={13} height={13} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <SliderRow
          id="pm-filter-intensity"
          label="强度"
          min={0}
          max={100}
          step={1}
          value={isOriginal ? 0 : recipe.filterIntensity}
          valueText={`${isOriginal ? 0 : recipe.filterIntensity}%`}
          disabled={isOriginal}
          onDragStart={onIntensityDragStart}
          onChange={onIntensityChange}
          onDragEnd={onIntensityDragEnd}
          testId="slider-filter-intensity"
          valueTestId="value-filter-intensity"
        />
      </section>
    );
  }

  return (
    <section
      className="pm-tool-panel"
      aria-label="滤镜选择与强度"
      data-testid="panel-filter"
    >
      <div className="pm-filter-strip pm-filter-strip--5" role="radiogroup" aria-label="滤镜效果">
        {compactFilters.map((filter) => {
          const isActive = recipe.filterId === filter.id;
          // Audit fix: unselected thumbnail intensity ALWAYS equals defaultIntensity applied on click
          const previewIntensity =
            filter.id === 'original'
              ? 0
              : isActive
                ? recipe.filterIntensity
                : filter.defaultIntensity;
          return (
            <button
              key={filter.id}
              type="button"
              role="radio"
              aria-checked={isActive}
              className={`pm-filter-card${isActive ? ' pm-filter-card--active' : ''}`}
              onClick={() => onSelectFilter(filter.id)}
              data-testid={`filter-card-${filter.id}`}
            >
              <div className="pm-filter-thumb-box">
                <LiveThumbCanvas
                  photo={photo}
                  rotate90={recipe.rotate90}
                  straightenDeg={recipe.straightenDeg}
                  autoExposureEv={recipe.autoExposureEv}
                  cropLeft={recipe.crop.left}
                  cropTop={recipe.crop.top}
                  cropWidth={recipe.crop.width}
                  cropHeight={recipe.crop.height}
                  brightness={recipe.adjustments.brightness}
                  temperature={recipe.adjustments.temperature}
                  vibrance={recipe.adjustments.vibrance}
                  filterId={filter.id}
                  filterVersion={filter.version}
                  filterIntensity={previewIntensity}
                />
              </div>
              <span className="pm-filter-name">{filter.name}</span>
            </button>
          );
        })}

        <button
          type="button"
          className="pm-filter-card pm-filter-card--all"
          onClick={() => onToggleLibrary(true)}
          aria-label="展开全部 12 款滤镜与我的滤镜"
          data-testid="filter-card-all"
        >
          <div className="pm-filter-thumb-box pm-filter-thumb-box--all">
            <GridAllIcon />
          </div>
          <span className="pm-filter-name">全部</span>
        </button>
      </div>

      <SliderRow
        id="pm-filter-intensity"
        label="强度"
        min={0}
        max={100}
        step={1}
        value={isOriginal ? 0 : recipe.filterIntensity}
        valueText={`${isOriginal ? 0 : recipe.filterIntensity}%`}
        disabled={isOriginal}
        onDragStart={onIntensityDragStart}
        onChange={onIntensityChange}
        onDragEnd={onIntensityDragEnd}
        testId="slider-filter-intensity"
        valueTestId="value-filter-intensity"
      />
    </section>
  );
}

/* ========================= 2. Adjust Panel ========================= */

interface AdjustPanelProps {
  recipe: EditRecipe;
  onDragStart: () => void;
  onChangeAdjustment: (
    key: 'brightness' | 'temperature' | 'vibrance',
    value: number,
  ) => void;
  onDragEnd: () => void;
  onResetAdjustment: (key: 'brightness' | 'temperature' | 'vibrance') => void;
  onOpenSavePreset?: () => void;
}

function formatSigned(val: number): string {
  if (val > 0) return `+${val}`;
  return String(val);
}

export function AdjustPanel({
  recipe,
  onDragStart,
  onChangeAdjustment,
  onDragEnd,
  onResetAdjustment,
  onOpenSavePreset,
}: AdjustPanelProps) {
  const { brightness, temperature, vibrance } = recipe.adjustments;

  return (
    <section
      className="pm-tool-panel pm-tool-panel--adjust"
      aria-label="光影与色彩微调"
      data-testid="panel-adjust"
    >
      <SliderRow
        id="pm-adj-brightness"
        label="亮度"
        min={-50}
        max={50}
        step={1}
        value={brightness}
        valueText={formatSigned(brightness)}
        bipolar
        resettable
        resetLabel="复位亮度为 0"
        onReset={() => onResetAdjustment('brightness')}
        onDragStart={onDragStart}
        onChange={(v) => onChangeAdjustment('brightness', v)}
        onDragEnd={onDragEnd}
        testId="slider-brightness"
        valueTestId="value-brightness"
      />
      <SliderRow
        id="pm-adj-temperature"
        label="色温"
        min={-50}
        max={50}
        step={1}
        value={temperature}
        valueText={formatSigned(temperature)}
        bipolar
        resettable
        resetLabel="复位色温为 0"
        onReset={() => onResetAdjustment('temperature')}
        onDragStart={onDragStart}
        onChange={(v) => onChangeAdjustment('temperature', v)}
        onDragEnd={onDragEnd}
        testId="slider-temperature"
        valueTestId="value-temperature"
      />
      <SliderRow
        id="pm-adj-vibrance"
        label="鲜艳"
        min={-50}
        max={50}
        step={1}
        value={vibrance}
        valueText={formatSigned(vibrance)}
        bipolar
        resettable
        resetLabel="复位鲜艳度为 0"
        onReset={() => onResetAdjustment('vibrance')}
        onDragStart={onDragStart}
        onChange={(v) => onChangeAdjustment('vibrance', v)}
        onDragEnd={onDragEnd}
        testId="slider-vibrance"
        valueTestId="value-vibrance"
      />

      {onOpenSavePreset && (
        <div className="pm-adjust-footer">
          <button
            type="button"
            className="pm-save-preset-btn"
            onClick={onOpenSavePreset}
            data-testid="btn-open-save-preset"
          >
            <BookmarkIcon width={15} height={15} />
            <span>保存为我的滤镜</span>
          </button>
        </div>
      )}
    </section>
  );
}

/* ========================= 3. Frame Panel ========================= */

interface FramePanelProps {
  photo: SourcePhoto;
  recipe: EditRecipe;
  outputWidth: number;
  outputHeight: number;
  onSelectFrame: (type: FrameType) => void;
  onWidthDragStart: () => void;
  onWidthChange: (widthPct: number) => void;
  onWidthDragEnd: () => void;
}

export function FramePanel({
  photo,
  recipe,
  outputWidth,
  outputHeight,
  onSelectFrame,
  onWidthDragStart,
  onWidthChange,
  onWidthDragEnd,
}: FramePanelProps) {
  const isNone = recipe.frame.type === 'none';

  return (
    <section
      className="pm-tool-panel"
      aria-label="边框选择与宽度"
      data-testid="panel-frame"
    >
      <div className="pm-frame-strip" role="radiogroup" aria-label="边框样式">
        {FRAME_OPTIONS.map((opt) => {
          const isActive = recipe.frame.type === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={isActive}
              className={`pm-frame-card${isActive ? ' pm-frame-card--active' : ''}`}
              onClick={() => onSelectFrame(opt.id)}
              data-testid={`frame-card-${opt.id}`}
            >
              <div
                className={`pm-frame-mini pm-frame-mini--${opt.id}`}
                aria-hidden="true"
              >
                <LiveThumbCanvas
                  photo={photo}
                  rotate90={recipe.rotate90}
                  straightenDeg={recipe.straightenDeg}
                  autoExposureEv={recipe.autoExposureEv}
                  cropLeft={recipe.crop.left}
                  cropTop={recipe.crop.top}
                  cropWidth={recipe.crop.width}
                  cropHeight={recipe.crop.height}
                  brightness={recipe.adjustments.brightness}
                  temperature={recipe.adjustments.temperature}
                  vibrance={recipe.adjustments.vibrance}
                  filterId={recipe.filterId}
                  filterVersion={recipe.filterVersion}
                  filterIntensity={recipe.filterIntensity}
                  className="pm-frame-mini-canvas"
                />
              </div>
              <span className="pm-filter-name">{opt.name}</span>
            </button>
          );
        })}
      </div>

      <SliderRow
        id="pm-frame-width"
        label="宽度"
        min={FRAME_MIN_PCT}
        max={FRAME_MAX_PCT}
        step={1}
        value={recipe.frame.widthPct}
        valueText={`${recipe.frame.widthPct}%`}
        disabled={isNone}
        onDragStart={onWidthDragStart}
        onChange={onWidthChange}
        onDragEnd={onWidthDragEnd}
        testId="slider-frame-width"
        valueTestId="value-frame-width"
      />

      <div className="pm-frame-size-hint" data-testid="frame-output-dims">
        预计成片：{outputWidth} × {outputHeight} px
      </div>
    </section>
  );
}

/* ========================= 4. Crop Panel ========================= */

interface CropPanelProps {
  aspectPreset: CropAspectPreset;
  aspectOrientation: AspectOrientation;
  straightenDeg: number;
  hasDraftChanges: boolean;
  onSelectPreset: (preset: CropAspectPreset) => void;
  onFlipOrientation: () => void;
  onRotate90: (direction: 1 | -1) => void;
  onStraightenDragStart?: () => void;
  onStraightenChange: (deg: number) => void;
  onStraightenDragEnd?: () => void;
  onResetStraighten: () => void;
  onCancel: () => void;
  onApply: () => void;
}

const ASPECT_PRESETS: readonly {
  id: CropAspectPreset;
  label: string;
  boxClass: string;
}[] = [
  { id: 'original', label: '原比例', boxClass: 'pm-ratio-box--orig' },
  { id: 'free', label: '自由', boxClass: 'pm-ratio-box--free' },
  { id: '1:1', label: '1:1', boxClass: 'pm-ratio-box--1-1' },
  { id: '4:3', label: '4:3', boxClass: 'pm-ratio-box--4-3' },
  { id: '3:2', label: '3:2', boxClass: 'pm-ratio-box--3-2' },
  { id: '16:9', label: '16:9', boxClass: 'pm-ratio-box--16-9' },
];

export function CropPanel({
  aspectPreset,
  aspectOrientation,
  straightenDeg,
  hasDraftChanges,
  onSelectPreset,
  onFlipOrientation,
  onRotate90,
  onStraightenDragStart,
  onStraightenChange,
  onStraightenDragEnd,
  onResetStraighten,
  onCancel,
  onApply,
}: CropPanelProps) {
  const ratioStripRef = useRef<HTMLDivElement | null>(null);
  const [scrollCue, setScrollCue] = useState({ left: false, right: false });

  const updateScrollCue = useCallback(() => {
    const el = ratioStripRef.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setScrollCue((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  useEffect(() => {
    updateScrollCue();
    window.addEventListener('resize', updateScrollCue);
    return () => window.removeEventListener('resize', updateScrollCue);
  }, [updateScrollCue]);

  const canFlipOrientation =
    aspectPreset !== '1:1' && aspectPreset !== 'free';

  const degLabel = useMemo(
    () =>
      Math.abs(straightenDeg) < 0.05
        ? '0°'
        : `${straightenDeg > 0 ? '+' : ''}${straightenDeg.toFixed(1)}°`,
    [straightenDeg],
  );

  return (
    <section
      className="pm-tool-panel pm-tool-panel--crop"
      aria-label="构图与拉直"
      data-testid="panel-crop"
    >
      <div
        className={`pm-ratio-strip-wrap${scrollCue.left ? ' pm-ratio-strip-wrap--left' : ''}${scrollCue.right ? ' pm-ratio-strip-wrap--right' : ''}`}
      >
        <div
          ref={ratioStripRef}
          className="pm-ratio-strip"
          role="radiogroup"
          aria-label="裁剪比例"
          onScroll={updateScrollCue}
        >
          {ASPECT_PRESETS.map((item) => {
            const isActive = aspectPreset === item.id;
            const isPortraitBox =
              aspectOrientation === 'portrait' &&
              item.id !== '1:1' &&
              item.id !== 'free';
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={isActive}
                className={`pm-ratio-card${isActive ? ' pm-ratio-card--active' : ''}`}
                onClick={() => onSelectPreset(item.id)}
                data-testid={`crop-aspect-${item.id}`}
              >
                <span
                  className={`pm-ratio-box ${item.boxClass}${isPortraitBox ? ' pm-ratio-box--portrait' : ''}`}
                  aria-hidden="true"
                />
                <span className="pm-ratio-label">{item.label}</span>
              </button>
            );
          })}
        </div>
        {scrollCue.right && (
          <span
            className="pm-ratio-scroll-cue"
            aria-hidden="true"
            data-testid="crop-ratio-scroll-cue"
          >
            ›
          </span>
        )}
      </div>

      <div className="pm-crop-tools-row">
        <div className="pm-crop-transform-btns">
          <button
            type="button"
            className="pm-mini-tool-btn"
            onClick={() => onRotate90(-1)}
            aria-label="逆时针旋转 90 度"
            title="左旋 90°"
            data-testid="crop-rotate-ccw"
          >
            <RotateCcwIcon />
            <span>左旋</span>
          </button>
          <button
            type="button"
            className="pm-mini-tool-btn"
            onClick={() => onRotate90(1)}
            aria-label="顺时针旋转 90 度"
            title="右旋 90°"
            data-testid="crop-rotate-cw"
          >
            <RotateCwIcon />
            <span>右旋</span>
          </button>
          <button
            type="button"
            className={`pm-mini-tool-btn${aspectOrientation === 'portrait' && canFlipOrientation ? ' pm-mini-tool-btn--active' : ''}`}
            disabled={!canFlipOrientation}
            onClick={onFlipOrientation}
            aria-label="切换横竖比例"
            title="切换横竖比例"
            data-testid="crop-flip-orientation"
          >
            <FlipOrientationIcon />
            <span>{aspectOrientation === 'portrait' ? '竖向' : '横向'}</span>
          </button>
        </div>

        <div className="pm-crop-confirm-btns">
          <button
            type="button"
            className="pm-crop-action-btn pm-crop-action-btn--cancel"
            onClick={onCancel}
            data-testid="crop-cancel"
          >
            取消
          </button>
          <button
            type="button"
            className="pm-crop-action-btn pm-crop-action-btn--apply"
            onClick={onApply}
            data-has-changes={hasDraftChanges ? 'true' : 'false'}
            data-testid="crop-apply"
          >
            完成
          </button>
        </div>
      </div>

      <SliderRow
        id="pm-crop-straighten"
        label="摆正"
        min={STRAIGHTEN_MIN_DEG}
        max={STRAIGHTEN_MAX_DEG}
        step={0.5}
        value={straightenDeg}
        valueText={degLabel}
        bipolar
        resettable
        resetLabel="复位摆正角度为 0°"
        onReset={onResetStraighten}
        onDragStart={onStraightenDragStart}
        onChange={onStraightenChange}
        onDragEnd={onStraightenDragEnd}
        testId="crop-straighten-slider"
        valueTestId="crop-straighten-value"
      />
    </section>
  );
}
