import { useEffect, useRef } from 'react';
import type { EditRecipe, SourcePhoto } from '../types/photo';
import { renderRecipeToCanvas } from '../core/pipeline';

interface PhotoCanvasProps {
  photo: SourcePhoto;
  recipe: EditRecipe;
  fillBackground?: string;
  showCheckerboard?: boolean;
  flatCorners?: boolean;
  ariaLabel?: string;
}

export function PhotoCanvas({
  photo,
  recipe,
  fillBackground,
  showCheckerboard = false,
  flatCorners = false,
  ariaLabel,
}: PhotoCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const preview = photo.previewBitmap;
    renderRecipeToCanvas(canvas, {
      source: preview,
      recipe,
      outputWidth: preview.width,
      outputHeight: preview.height,
      fillBackground,
    });
  }, [photo, recipe, fillBackground]);

  const classNames = [
    'pm-photo-canvas',
    showCheckerboard ? 'pm-photo-canvas--checkerboard' : '',
    flatCorners ? 'pm-photo-canvas--flat' : '',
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
      data-testid="photo-canvas"
      data-photo-id={photo.id}
      data-source-width={photo.width}
      data-source-height={photo.height}
    />
  );
}
