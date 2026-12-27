import type {
  RenderedExportArtifact,
  SaveDeliveryOutcome,
} from '../types/photo';
import { getExtensionForMime } from './naming';

interface SaveFilePickerAcceptType {
  description?: string;
  accept: Record<string, string[]>;
}

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: SaveFilePickerAcceptType[];
}

interface FileSystemWritable {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
}

export interface FileSystemFileHandleLike {
  name: string;
  createWritable(): Promise<FileSystemWritable>;
  isSameEntry?: (other: FileSystemFileHandleLike) => Promise<boolean>;
}

type WindowWithFilePicker = Window & {
  showSaveFilePicker?: (
    options?: SaveFilePickerOptions,
  ) => Promise<FileSystemFileHandleLike>;
};

export interface SaveCapabilities {
  canWebShareFiles: boolean;
  canSaveFilePicker: boolean;
  isTouchMobile: boolean;
}

export interface SaveDeliveryContext {
  sourceFileName?: string;
  sourceFileHandle?: FileSystemFileHandleLike | null;
}

export function getSaveCapabilities(): SaveCapabilities {
  const isTouchMobile =
    typeof navigator !== 'undefined' &&
    (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

  let canWebShareFiles = false;
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    typeof File !== 'undefined'
  ) {
    try {
      const probe = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'probe.jpg', {
        type: 'image/jpeg',
      });
      canWebShareFiles = navigator.canShare({ files: [probe] });
    } catch {
      canWebShareFiles = false;
    }
  }

  const canSaveFilePicker =
    typeof window !== 'undefined' &&
    typeof (window as WindowWithFilePicker).showSaveFilePicker === 'function';

  return {
    canWebShareFiles,
    canSaveFilePicker,
    isTouchMobile,
  };
}

export function isSameNormalizedFilename(
  a?: string | null,
  b?: string | null,
): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function triggerAnchorDownload(artifact: RenderedExportArtifact): void {
  const url = URL.createObjectURL(artifact.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = artifact.filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}

export async function deliverExportArtifact(
  artifact: RenderedExportArtifact,
  preferredMethod: 'auto' | 'download' | 'web-share' = 'auto',
  context?: SaveDeliveryContext,
): Promise<SaveDeliveryOutcome> {
  const caps = getSaveCapabilities();

  // 1. Explicit download request
  if (preferredMethod === 'download') {
    triggerAnchorDownload(artifact);
    return {
      status: 'handed-to-download',
      method: 'download',
      message: '已生成副本并交由浏览器下载',
      detail: `文件「${artifact.filename}」已交给浏览器下载，请在系统下载目录或浏览器下载列表中确认保存结果。`,
      artifact,
    };
  }

  // 2. Mobile Web Share API (iOS Safari / mobile browsers: lets user choose "存储图像" / "存储到文件")
  const shouldUseWebShare =
    preferredMethod === 'web-share' ||
    (preferredMethod === 'auto' && caps.isTouchMobile && caps.canWebShareFiles);

  if (shouldUseWebShare && caps.canWebShareFiles) {
    const file = new File([artifact.blob], artifact.filename, {
      type: artifact.mimeType,
    });
    try {
      await navigator.share({
        files: [file],
        title: artifact.filename,
      });
      return {
        status: 'handed-to-system',
        method: 'web-share',
        message: '已生成副本并交给系统处理',
        detail:
          '已调起系统保存/分享面板。由于网页无法获知你在系统面板中的最终选择，请在相册或「文件」中确认副本已保存。',
        artifact,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          status: 'cancelled',
          method: 'web-share',
          message: '已取消系统保存',
          detail:
            '副本已在本地生成，但你在系统面板取消了保存。你可以再次尝试保存、改用直接下载，或返回当前照片。',
          artifact,
        };
      }
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        return {
          status: 'failed',
          method: 'web-share',
          message: '需要再次点击以调起系统保存',
          detail:
            '副本已经生成完毕。由于大尺寸图片编码耗时较长，系统要求重新点击下方按钮以打开保存面板，或直接下载副本。',
          artifact,
          errorCode: 'GESTURE_EXPIRED',
        };
      }
      return {
        status: 'failed',
        method: 'web-share',
        message: '未能调起系统保存面板',
        detail:
          err instanceof Error
            ? `系统分享接口返回错误：${err.message}。你可以尝试改用「直接下载副本」。`
            : '系统分享接口暂时不可用，你可以尝试改用「直接下载副本」。',
        artifact,
        errorCode: 'WEB_SHARE_FAILED',
      };
    }
  }

  // 3. Desktop File System Access API (validates target before writing to protect source file)
  const picker = (window as WindowWithFilePicker).showSaveFilePicker;
  if (
    preferredMethod === 'auto' &&
    !caps.isTouchMobile &&
    typeof picker === 'function'
  ) {
    const ext = `.${getExtensionForMime(artifact.mimeType)}`;
    const desc =
      artifact.mimeType === 'image/png' ? 'PNG 图像副本' : 'JPEG 图像副本';
    try {
      const handle = await picker({
        suggestedName: artifact.filename,
        types: [
          {
            description: desc,
            accept: { [artifact.mimeType]: [ext] },
          },
        ],
      });

      // PM-003 Guard 1: Exact handle identity check when available
      if (
        context?.sourceFileHandle &&
        typeof handle.isSameEntry === 'function'
      ) {
        try {
          if (await handle.isSameEntry(context.sourceFileHandle)) {
            return {
              status: 'blocked-same-name',
              method: 'file-picker',
              message: '已阻止覆盖原照片文件',
              detail: `检测到所选目标与当前源照片「${handle.name}」指向同一文件，未执行写入。请另选副本文件名或改用直接下载。`,
              artifact,
              errorCode: 'SAME_SOURCE_TARGET',
            };
          }
        } catch {
          // Fall through to filename protection check
        }
      }

      // PM-003 Guard 2: When browser cannot inspect full disk path, block same-named target before createWritable()
      if (
        context?.sourceFileName &&
        isSameNormalizedFilename(handle.name, context.sourceFileName)
      ) {
        return {
          status: 'blocked-same-name',
          method: 'file-picker',
          message: `已阻止写入与原图同名的「${handle.name}」`,
          detail:
            '浏览器无法确认同名目标是否指向原照片所在路径，为避免覆盖原件已中止写入。请重新另选其他副本名，或直接下载独立副本。',
          artifact,
          errorCode: 'SAME_NAME_AS_SOURCE',
        };
      }

      const writable = await handle.createWritable();
      await writable.write(artifact.blob);
      await writable.close();
      const targetName = handle.name || artifact.filename;
      return {
        status: 'confirmed-saved',
        method: 'file-picker',
        message: '副本已写入所选位置',
        detail: context?.sourceFileName
          ? `已将副本「${targetName}」写入所选目录（文件名与原图「${context.sourceFileName}」不同）。`
          : `已将副本「${targetName}」写入所选目录。`,
        artifact: {
          ...artifact,
          filename: targetName,
        },
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          status: 'cancelled',
          method: 'file-picker',
          message: '已取消保存',
          detail:
            '未写入新文件，当前照片与编辑状态已保留。你可以重新点击另存或返回查看。',
          artifact,
        };
      }
      return {
        status: 'failed',
        method: 'file-picker',
        message: '写入目标位置失败',
        detail:
          err instanceof Error
            ? `写入文件时发生错误：${err.message}。你可以重试或改用直接下载。`
            : '写入文件时发生错误，你可以重试或改用直接下载。',
        artifact,
        errorCode: 'FILE_PICKER_FAILED',
      };
    }
  }

  // 4. Universal download fallback
  triggerAnchorDownload(artifact);
  return {
    status: 'handed-to-download',
    method: 'download',
    message: '已生成副本并交由浏览器下载',
    detail: `文件「${artifact.filename}」已交由浏览器下载，请在「下载」目录中查看并确认。`,
    artifact,
  };
}
