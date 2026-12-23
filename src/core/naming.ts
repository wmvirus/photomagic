import type { ExportMimeType } from '../types/photo';

const UNSAFE_FILENAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;

export function getExtensionForMime(mimeType: ExportMimeType): string {
  return mimeType === 'image/png' ? 'png' : 'jpg';
}

export function extractBaseName(originalName: string): string {
  const trimmed = originalName.trim();
  if (!trimmed) return 'photo';
  const lastDot = trimmed.lastIndexOf('.');
  const stem = lastDot > 0 ? trimmed.slice(0, lastDot) : trimmed;
  const cleaned = stem.replace(UNSAFE_FILENAME_CHARS, '_').trim();
  return cleaned || 'photo';
}

export function buildCopyFilename(
  originalName: string,
  mimeType: ExportMimeType,
  sequenceIndex: number,
): string {
  const base = extractBaseName(originalName);
  const seq = String(Math.max(1, Math.floor(sequenceIndex))).padStart(3, '0');
  const ext = getExtensionForMime(mimeType);
  return `${base}_PhotoMagic_${seq}.${ext}`;
}

export class CopyNameTracker {
  private readonly usedNames = new Set<string>();
  private readonly baseCounters = new Map<string, number>();

  peekNext(originalName: string, mimeType: ExportMimeType): string {
    const base = extractBaseName(originalName);
    const key = `${base.toLowerCase()}::${mimeType}`;
    let seq = (this.baseCounters.get(key) ?? 0) + 1;
    let candidate = buildCopyFilename(originalName, mimeType, seq);
    while (this.usedNames.has(candidate.toLowerCase())) {
      seq += 1;
      candidate = buildCopyFilename(originalName, mimeType, seq);
    }
    return candidate;
  }

  allocate(originalName: string, mimeType: ExportMimeType): string {
    const base = extractBaseName(originalName);
    const key = `${base.toLowerCase()}::${mimeType}`;
    let seq = (this.baseCounters.get(key) ?? 0) + 1;
    let candidate = buildCopyFilename(originalName, mimeType, seq);
    while (this.usedNames.has(candidate.toLowerCase())) {
      seq += 1;
      candidate = buildCopyFilename(originalName, mimeType, seq);
    }
    this.baseCounters.set(key, seq);
    this.usedNames.add(candidate.toLowerCase());
    return candidate;
  }
}
