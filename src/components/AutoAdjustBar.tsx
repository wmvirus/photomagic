import { useEffect, useRef } from 'react';
import type { AutoAnalysisResult, EditRecipe } from '../types/photo';

interface AutoAdjustBarProps {
  analysis: AutoAnalysisResult | null;
  recipe: EditRecipe;
  /** Pre-emptive user toggles while analysis is still pending (PM-011 / T16) */
  pendingStraightenAllowed: boolean;
  pendingExposureAllowed: boolean;
  disabled?: boolean;
  isOpen: boolean;
  onToggleOpen: () => void;
  onClose: () => void;
  onToggleStraighten: (nextEnabled: boolean) => void;
  onToggleExposure: (nextEnabled: boolean) => void;
}

function formatDeg(deg: number): string {
  const abs = Math.abs(deg).toFixed(1);
  return `${deg > 0 ? '+' : deg < 0 ? '-' : ''}${abs}°`;
}

function formatEv(ev: number): string {
  const abs = Math.abs(ev).toFixed(1);
  return `${ev > 0 ? '+' : ev < 0 ? '-' : ''}${abs} EV`;
}

export function AutoAdjustBar({
  analysis,
  recipe,
  pendingStraightenAllowed,
  pendingExposureAllowed,
  disabled = false,
  isOpen,
  onToggleOpen,
  onClose,
  onToggleStraighten,
  onToggleExposure,
}: AutoAdjustBarProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: globalThis.PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onClose]);

  if (!analysis) return null;

  const isPending = analysis.status === 'pending';

  // PM-012: Strictly derive active/manual state from recipe.straightenSource & recipe.autoExposureEv
  // so Undo, Redo, and Reset NEVER desynchronize the summary or toggles from actual pixels/export!
  const isStraightenManual = recipe.straightenSource === 'manual';
  const isStraightenOn = isPending
    ? pendingStraightenAllowed
    : analysis.status === 'ready' &&
      analysis.straighten.recommended &&
      recipe.straightenSource === 'auto' &&
      Math.abs(recipe.straightenDeg - analysis.straighten.suggestedDeg) < 0.05;

  const isExposureOn = isPending
    ? pendingExposureAllowed
    : analysis.status === 'ready' &&
      analysis.exposure.recommended &&
      Math.abs(recipe.autoExposureEv - analysis.exposure.suggestedEv) < 0.02;

  const hasAnyRecommended =
    analysis.status === 'ready' &&
    (analysis.straighten.recommended || analysis.exposure.recommended);

  const appliedParts: string[] = [];
  if (!isPending && isStraightenOn) {
    appliedParts.push(`摆正 ${formatDeg(analysis.straighten.suggestedDeg)}`);
  }
  if (!isPending && isExposureOn) {
    const label = analysis.exposure.suggestedEv > 0 ? '提亮' : '压暗';
    appliedParts.push(`${label} ${formatEv(analysis.exposure.suggestedEv)}`);
  }

  let summaryText: string;
  let statusClass = '';
  if (isPending) {
    summaryText = '正在分析基础修正…';
    statusClass = ' pm-auto-pill--pending';
  } else if (analysis.status === 'failed') {
    summaryText = '自动分析暂不可用，可继续手动修图';
    statusClass = ' pm-auto-pill--warn';
  } else if (appliedParts.length > 0) {
    summaryText = appliedParts.join(' · ');
    statusClass = ' pm-auto-pill--active';
  } else if (analysis.pendingSuggestionOnly && hasAnyRecommended) {
    summaryText = '有待采用的自动建议';
    statusClass = ' pm-auto-pill--pending';
  } else {
    summaryText = '基础修正：保留原图';
  }

  return (
    <div className="pm-auto-bar-wrap" ref={wrapRef}>
      {/* PM-011: Keep summary button clickable even while pending so user can turn off exposure/straighten mid-analysis */}
      <button
        type="button"
        className={`pm-auto-pill${statusClass}`}
        disabled={disabled}
        aria-expanded={isOpen}
        onClick={onToggleOpen}
        data-testid="auto-summary-pill"
        data-auto-status={analysis.status}
      >
        <span className="pm-auto-dot" aria-hidden="true" />
        <span className="pm-auto-pill-text">{summaryText}</span>
        <span className="pm-auto-chevron" aria-hidden="true">
          {isOpen ? '▴' : '▾'}
        </span>
      </button>

      {isOpen && (
        <section
          className="pm-auto-drawer"
          aria-label="基础自动修正选项"
          data-testid="auto-adjust-drawer"
        >
          {analysis.status === 'failed' ? (
            <div className="pm-auto-fail-note" data-testid="auto-failed-detail">
              <div className="pm-auto-item-title">本地自动分析失败</div>
              <div className="pm-auto-item-desc">
                {analysis.errorMessage || '未能完成自动分析。'}
                所有手动构图、滤镜、微调、边框与另存功能均可正常使用。
              </div>
            </div>
          ) : (
            <>
              {isPending && (
                <div className="pm-auto-pending-hint" data-testid="auto-pending-wait-hint">
                  分析进行中，可提前关闭任一项，完成后不会自动启用。
                </div>
              )}

              {!isPending && analysis.pendingSuggestionOnly && hasAnyRecommended && (
                <div
                  className="pm-auto-pending-hint"
                  data-testid="auto-pending-hint"
                >
                  你已操作过本张照片，未自动改图；可按需手动开启。
                </div>
              )}

              {/* Straighten row */}
              <div className="pm-auto-row">
                <div className="pm-auto-row-info">
                  <div className="pm-auto-item-title">
                    <span>轻微摆正</span>
                    {!isPending && analysis.straighten.recommended && (
                      <span
                        className="pm-auto-val-tag"
                        data-testid="auto-straighten-val"
                      >
                        {formatDeg(analysis.straighten.suggestedDeg)}
                      </span>
                    )}
                    {!isPending && isStraightenManual && (
                      <span
                        className="pm-auto-takeover-tag"
                        data-testid="auto-straighten-takeover"
                      >
                        已手动接管
                      </span>
                    )}
                  </div>
                  <div
                    className="pm-auto-item-desc"
                    data-testid="auto-straighten-detail"
                  >
                    {isPending
                      ? pendingStraightenAllowed
                        ? '分析中，完成后按保守阈值应用'
                        : '已关闭，分析完成后将保持原角度'
                      : analysis.straighten.detail}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isStraightenOn}
                  aria-label="开关自动轻微摆正"
                  disabled={!isPending && !analysis.straighten.recommended}
                  className={`pm-switch${isStraightenOn ? ' pm-switch--on' : ''}`}
                  onClick={() => onToggleStraighten(!isStraightenOn)}
                  data-testid="toggle-auto-straighten"
                >
                  <span className="pm-switch-thumb" />
                </button>
              </div>

              {/* Exposure row */}
              <div className="pm-auto-row">
                <div className="pm-auto-row-info">
                  <div className="pm-auto-item-title">
                    <span>曝光优化</span>
                    {!isPending && analysis.exposure.recommended && (
                      <span
                        className="pm-auto-val-tag"
                        data-testid="auto-exposure-val"
                      >
                        {formatEv(analysis.exposure.suggestedEv)}
                      </span>
                    )}
                    {!isPending &&
                      recipe.adjustments.brightness !== 0 &&
                      !isExposureOn && (
                        <span className="pm-auto-takeover-tag">手调优先</span>
                      )}
                  </div>
                  <div
                    className="pm-auto-item-desc"
                    data-testid="auto-exposure-detail"
                  >
                    {isPending
                      ? pendingExposureAllowed
                        ? '分析中，完成后按保守阈值应用'
                        : '已关闭，分析完成后将保留原明暗'
                      : analysis.exposure.detail}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isExposureOn}
                  aria-label="开关自动曝光优化"
                  disabled={!isPending && !analysis.exposure.recommended}
                  className={`pm-switch${isExposureOn ? ' pm-switch--on' : ''}`}
                  onClick={() => onToggleExposure(!isExposureOn)}
                  data-testid="toggle-auto-exposure"
                >
                  <span className="pm-switch-thumb" />
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
