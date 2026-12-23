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

interface FileSystemFileHandleLike {
  name: string;
  createWritable(): Promise<FileSystemWritable>;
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
      // If Web Share fails for non-abort reason, report cleanly without falsely claiming success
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

  // 3. Desktop File System Access API (confirms actual local disk write)
  const picker = (window as WindowWithFilePicker).showSaveFilePicker;
  if (preferredMethod === 'auto' && !caps.isTouchMobile && typeof picker === 'function') {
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
      const writable = await handle.createWritable();
      await writable.write(artifact.blob);
      await writable.close();
      return {
        status: 'confirmed-saved',
        method: 'file-picker',
        message: '副本已写入所选位置',
        detail: `已将「${handle.name}」保存到你选择的本地目录，原照片未被修改。`,
        artifact: {
          ...artifact,
          filename: handle.name || artifact.filename,
        },
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          status: 'cancelled',
          method: 'file-picker',
          message: '已取消保存',
          detail: '未写入新文件，当前照片与编辑状态已保留。你可以重新点击另存或返回查看。',
          artifact,
        };
      }
      // Fall through to honest failure message with download retry option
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
