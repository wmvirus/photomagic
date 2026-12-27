import { useEffect, useRef } from 'react';
import type { EditRecipe, SourcePhoto } from '../types/photo';
import { renderRecipeToCanvas } from '../core/pipeline';

interface PhotoCanvasProps {
  photo: SourcePhoto;
  recipe: EditRecipe;
  fillBackground?: string;
  showCheckerboard?: boolean;
  flatCorners?: boolean;
  ignoreCrop?: boolean;
  ignoreFrame?: boolean;
  maxLongEdge?: number;
  /** PM-010: true during active slider dragging -> renders fast 720px draft coalesced via rAF, restores 1600px on release. */
  interactiveMode?: boolean;
  ariaLabel?: string;
  testId?: string;
}

const INTERACTIVE_MAX_LONG_EDGE = 720;

export function PhotoCanvas({
  photo,
  recipe,
  fillBackground,
  showCheckerboard = false,
  flatCorners = false,
  ignoreCrop = false,
  ignoreFrame = false,
  maxLongEdge = 1600,
  interactiveMode = false,
  ariaLabel,
  testId = 'photo-canvas',
}: PhotoCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafIdRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const targetEdge = interactiveMode
      ? Math.min(maxLongEdge, INTERACTIVE_MAX_LONG_EDGE)
      : maxLongEdge;

    const drawNow = () => {
      rafIdRef.current = null;
      const el = canvasRef.current;
      if (!el) return;
      renderRecipeToCanvas(el, {
        source: photo.previewBitmap,
        sourceFullWidth: photo.width,
        sourceFullHeight: photo.height,
        recipe,
        maxLongEdge: targetEdge,
        ignoreCrop,
        ignoreFrame,
        fillBackground,
      });
    };

    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

    if (interactiveMode) {
      // Coalesce rapid drag events within the same animation frame
      rafIdRef.current = requestAnimationFrame(drawNow);
    } else {
      drawNow();
    }

    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [
    photo,
    recipe,
    fillBackground,
    ignoreCrop,
    ignoreFrame,
    maxLongEdge,
    interactiveMode,
  ]);

  const hasFrame = !ignoreFrame && recipe.frame.type !== 'none';
  const classNames = [
    'pm-photo-canvas',
    showCheckerboard ? 'pm-photo-canvas--checkerboard' : '',
    flatCorners || hasFrame ? 'pm-photo-canvas--flat' : '',
    hasFrame ? 'pm-photo-canvas--framed' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <canvas
      ref={canvasRef}
      className={classNames}
      role="img"
      aria-label={
        ariaLabel ??
        `当前照片 ${photo.fileName}，尺寸 ${photo.width} 乘 ${photo.height} 像素`
      }
      data-testid={testId}
      data-photo-id={photo.id}
      data-source-width={photo.width}
      data-source-height={photo.height}
    />
  );
}
