import type { ConversionNotice, ExportOptions, SourcePhoto } from '../types/photo';
import { formatDisplayName } from './formatDetect';

export function buildConversionNotices(
  photo: SourcePhoto,
  options: ExportOptions,
): ConversionNotice[] {
  const notices: ConversionNotice[] = [];

  // 1. Re-encoding & original preservation
  if (options.format === 'image/jpeg') {
    const sourceLabel = formatDisplayName(photo.detectedFormat);
    const formatNote =
      photo.detectedFormat === 'jpeg'
        ? `将按质量 ${Math.round(options.quality * 100)}% 重新编码为独立 JPEG 副本（有损压缩），原文件不会被修改或覆盖。`
        : `原文件为 ${sourceLabel}，将转换并重新编码为独立静态 JPEG 副本（质量 ${Math.round(options.quality * 100)}%），原文件保持不变。`;
    notices.push({
      id: 'reencode-jpeg',
      level: 'info',
      title: '另存为独立静态 JPEG 副本',
      detail: formatNote,
    });
  } else {
    notices.push({
      id: 'reencode-png',
      level: 'info',
      title: '另存为独立 PNG 副本',
      detail: '将重新编码为无损 PNG 副本，保留透明通道，原文件不会被修改或覆盖。',
    });
  }

  // 2. Transparent PNG -> JPEG background fill warning
  if (photo.hasAlpha && options.format === 'image/jpeg') {
    notices.push({
      id: 'alpha-fill',
      level: 'warning',
      title: '透明区域将以纯白铺底',
      detail:
        'JPEG 格式不支持透明背景，透明区域将使用纯白（#FFFFFF）填充。如需保留透明背景，可切换到 PNG 输出。',
    });
  }

  // 3. Color gamut / HDR / Live Photo notices
  if (photo.colorProfile === 'display-p3' || photo.colorProfile === 'rec2020' || photo.colorProfile === 'adobe-rgb') {
    notices.push({
      id: 'color-gamut',
      level: 'warning',
      title: `检测到 ${photo.colorProfileLabel}`,
      detail: '当前版本按静态 sRGB 副本导出，广色域高饱和区域可能出现轻微色域映射变化，建议保存后对比查看。',
    });
  } else if (photo.colorProfile === 'unknown') {
    notices.push({
      id: 'color-unknown',
      level: 'info',
      title: '色彩与动态范围说明',
      detail: '无法从文件头确认原图色彩配置，本次仅保证按当前浏览器解码得到的静态 sRGB 画面输出。',
    });
  }

  if (photo.isHdrSuspected) {
    notices.push({
      id: 'hdr-sdr',
      level: 'warning',
      title: '检测到疑似 HDR 信息',
      detail: '当前版本仅导出静态 SDR 副本，不保留 HDR 增益图或高亮动态范围。',
    });
  }

  if (photo.isLivePhotoSuspected) {
    notices.push({
      id: 'live-static',
      level: 'warning',
      title: '检测到疑似实况照片标记',
      detail: '仅导出当前读取的静态画面，不保留实况视频与声音。',
    });
  }

  // 4. Privacy & metadata stripping
  notices.push({
    id: 'metadata-strip',
    level: 'info',
    title: photo.hasGpsMetadata ? '将移除 GPS 位置与源 EXIF' : '不复制隐私元数据',
    detail: photo.hasGpsMetadata
      ? '检测到原图包含 GPS 位置信息；导出副本默认清除 GPS、设备标识与旧缩略图，仅输出正向像素。'
      : '导出副本默认不复制 GPS、设备序列号及旧 EXIF 信息，画面方向已写入正向像素。',
  });

  return notices;
}
