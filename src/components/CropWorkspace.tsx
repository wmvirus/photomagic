import { useCallback, useMemo, useRef, type PointerEvent } from 'react';
import type { EditRecipe, NormalizedCropRect, SourcePhoto } from '../types/photo';
import {
  computeCropPixelBounds,
  computeSafeFrameMetrics,
  moveCropRect,
  resizeCropFromCorner,
  type CropCorner,
} from '../core/geometry';
import { PhotoCanvas } from './PhotoCanvas';

interface CropWorkspaceProps {
  photo: SourcePhoto;
  /** Base recipe with draft rotate90 & straightenDeg applied (crop is overlaid interactively). */
  draftRecipe: EditRecipe;
  crop: NormalizedCropRect;
  lockedAspect: number | null;
  interactiveMode?: boolean;
  onCropChange: (nextCrop: NormalizedCropRect) => void;
}

interface DragState {
  mode: 'move' | CropCorner;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  boxWidth: number;
  boxHeight: number;
  startCrop: NormalizedCropRect;
}

export function CropWorkspace({
  photo,
  draftRecipe,
  crop,
  lockedAspect,
  interactiveMode = false,
  onCropChange,
}: CropWorkspaceProps) {
  const frameBoxRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const safe = useMemo(
    () =>
      computeSafeFrameMetrics(
        photo.width,
        photo.height,
        draftRecipe.rotate90,
        draftRecipe.straightenDeg,
      ),
    [photo.width, photo.height, draftRecipe.rotate90, draftRecipe.straightenDeg],
  );

  const cropPx = useMemo(
    () => computeCropPixelBounds(safe.safePxWidth, safe.safePxHeight, crop),
    [safe.safePxWidth, safe.safePxHeight, crop],
  );

  const safeAspect = safe.safePxWidth / safe.safePxHeight;

  const beginDrag = useCallback(
    (mode: 'move' | CropCorner, e: PointerEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const box = frameBoxRef.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;

      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        mode,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        boxWidth: rect.width,
        boxHeight: rect.height,
        startCrop: { ...crop },
      };
    },
    [crop],
  );

  const handlePointerMove = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      e.preventDefault();

      const dxNorm = (e.clientX - drag.startClientX) / drag.boxWidth;
      const dyNorm = (e.clientY - drag.startClientY) / drag.boxHeight;

      if (drag.mode === 'move') {
        onCropChange(moveCropRect(drag.startCrop, dxNorm, dyNorm));
      } else {
        onCropChange(
          resizeCropFromCorner(
            drag.startCrop,
            drag.mode,
            dxNorm,
            dyNorm,
            safeAspect,
            lockedAspect,
          ),
        );
      }
    },
    [onCropChange, safeAspect, lockedAspect],
  );

  const handlePointerEnd = useCallback((e: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
  }, []);

  const leftPct = crop.left * 100;
  const topPct = crop.top * 100;
  const widthPct = crop.width * 100;
  const heightPct = crop.height * 100;

  return (
    <div className="pm-crop-stage-wrap" data-testid="crop-workspace">
      <div className="pm-crop-frame-box" ref={frameBoxRef}>
        <PhotoCanvas
          photo={photo}
          recipe={draftRecipe}
          ignoreCrop
          ignoreFrame
          flatCorners
          interactiveMode={interactiveMode}
          showCheckerboard={photo.hasAlpha}
          ariaLabel={`构图裁剪画面，当前选区 ${cropPx.width} 乘 ${cropPx.height} 像素`}
        />

        {/* Darkened scrim outside the crop box */}
        <svg
          className="pm-crop-scrim"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            fillRule="evenodd"
            fill="rgba(16, 18, 22, 0.54)"
            d={`M0 0 H100 V100 H0 Z M${leftPct} ${topPct} H${leftPct + widthPct} V${topPct + heightPct} H${leftPct} Z`}
          />
        </svg>

        {/* Interactive crop selection box: entire interior stays unobstructed for moving even on tiny selections (PM-007) */}
        <div
          className="pm-crop-box"
          style={{
            left: `${leftPct}%`,
            top: `${topPct}%`,
            width: `${widthPct}%`,
            height: `${heightPct}%`,
          }}
          role="region"
          aria-label={`裁剪取景框，${cropPx.width} 乘 ${cropPx.height} 像素`}
          data-testid="crop-box"
          onPointerDown={(e) => beginDrag('move', e)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
        >
          {/* Rule of thirds grid */}
          <div className="pm-crop-grid" aria-hidden="true">
            <span className="pm-crop-grid-v pm-crop-grid-v1" />
            <span className="pm-crop-grid-v pm-crop-grid-v2" />
            <span className="pm-crop-grid-h pm-crop-grid-h1" />
            <span className="pm-crop-grid-h pm-crop-grid-h2" />
          </div>

          {/* Visual corner L-brackets (pointer-events: none so they never block center move) */}
          <span className="pm-crop-corner-vis pm-crop-corner-vis--tl" aria-hidden="true" />
          <span className="pm-crop-corner-vis pm-crop-corner-vis--tr" aria-hidden="true" />
          <span className="pm-crop-corner-vis pm-crop-corner-vis--bl" aria-hidden="true" />
          <span className="pm-crop-corner-vis pm-crop-corner-vis--br" aria-hidden="true" />

          {/* 4 outward-anchored corner resize handles (PM-007: extend outward so micro-crop interior remains movable) */}
          {(['tl', 'tr', 'bl', 'br'] as const).map((corner) => (
            <button
              key={corner}
              type="button"
              className={`pm-crop-handle pm-crop-handle--${corner}`}
              aria-label={
                corner === 'tl'
                  ? '拖动左上角调整裁剪框'
                  : corner === 'tr'
                    ? '拖动右上角调整裁剪框'
                    : corner === 'bl'
                      ? '拖动左下角调整裁剪框'
                      : '拖动右下角调整裁剪框'
              }
              data-testid={`crop-handle-${corner}`}
              onPointerDown={(e) => beginDrag(corner, e)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerEnd}
              onPointerCancel={handlePointerEnd}
            />
          ))}
        </div>
      </div>

      <div className="pm-crop-dim-badge" data-testid="crop-draft-dimensions">
        取景 {cropPx.width} × {cropPx.height} px
        {Math.abs(draftRecipe.straightenDeg) >= 0.05
          ? ` · 摆正 ${draftRecipe.straightenDeg > 0 ? '+' : ''}${draftRecipe.straightenDeg.toFixed(1)}°`
          : ''}
      </div>
    </div>
  );
}
