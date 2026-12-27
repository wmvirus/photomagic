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
import { M2_FILTERS } from '../core/filters';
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
  FlipOrientationIcon,
  RotateCcwIcon,
  RotateCwIcon,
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

/* ========================= 1. Filter Panel ========================= */

interface FilterPanelProps {
  photo: SourcePhoto;
  recipe: EditRecipe;
  onSelectFilter: (filterId: string) => void;
  onIntensityDragStart: () => void;
  onIntensityChange: (intensity: number) => void;
  onIntensityDragEnd: () => void;
}

export function FilterPanel({
  photo,
  recipe,
  onSelectFilter,
  onIntensityDragStart,
  onIntensityChange,
  onIntensityDragEnd,
}: FilterPanelProps) {
  const isOriginal = recipe.filterId === 'original';

  return (
    <section
      className="pm-tool-panel"
      aria-label="滤镜选择与强度"
      data-testid="panel-filter"
    >
      <div className="pm-filter-strip" role="radiogroup" aria-label="滤镜效果">
        {M2_FILTERS.map((filter) => {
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
