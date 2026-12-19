import { useId, useMemo } from 'preact/hooks';
import type { Domain } from '../../chart/scale';
import { pure } from '../../components/pure';
import { usePlotCursor } from '../../components/usePlotCursor';
import {
  CMP_PLOT_LABEL,
  type CmpAxis,
  type CmpLine,
  type CmpStatusView,
  cmpChartModel,
  cmpCrosshair,
  cmpFailedText,
} from '../../view/compare';
import { ticksClearX, ticksClearY } from '../../view/crosshair';
import { type IvTag, type IvTf, ivFullDomain } from '../../view/ivHistory';
import { useSize } from '../useSize';

export interface CmpPlotProps {
  axis: CmpAxis;
  tf: IvTf;
  lines: readonly CmpLine[];
  axes: { left: string | null; right: string | null };
  /** cmpViewport の結果（横軸の index） */
  viewport: Domain;
  leftSlack: number;
  cursor: number | null;
  cursorY: number | null;
  status: CmpStatusView;
  /** svg の名前（系列と単位） */
  imgLabel: string;
  onViewport: (v: Domain | null) => void;
  onCursor: (i: number | null, y?: number | null) => void;
  /** 全部失敗（描画域の中央）・左の追加の失敗（左上）の再試行 */
  onRetryAll: () => void;
  onRetryLeft: () => void;
  /** 一部の系列の失敗（右上。名前 = 系列の名前）の再試行 */
  onRetryFailed: () => void;
}

const tickY = (t: { y: number }) => t.y;
const tickX = (t: { x: number }) => t.x;
const tickLabel = (t: { label: string }) => t.label;

function Tag({ cls, t }: { cls: string; t: IvTag }) {
  return (
    <g class={cls}>
      <rect x={t.x} y={t.y} width={t.w} height={t.h} />
      <text x={t.x + t.w / 2} y={t.y + t.h / 2}>
        {t.text}
      </text>
    </g>
  );
}

/**
 * 比較の描画域（#439。docs/ui-redesign.md §4.9）。座標は ui/view/compare.ts の cmpChartModel（左右の 2 軸・線 3 本まで）、
 * 拡大・パン・タップ・つかむ・キー・ホバーの十字線は usePlotCursor（IV 推移の IvPlot と共用 = 同じ規則）。十字線の札は
 * 横軸 1 つと左右の軸に 1 つずつ（cmpCrosshair）。色は CSS のクラスだけ（style 属性なし）
 */
function CmpPlotView(p: CmpPlotProps) {
  const { axis, viewport, cursor, cursorY, onCursor, lines, axes } = p;
  const n = axis.bars.length;
  const { ref, width, height } = useSize(480, 200);
  const model = useMemo(
    () => cmpChartModel({ axis, tf: p.tf, lines, axes, viewport, width, height }),
    [axis, p.tf, lines, axes, viewport, width, height],
  );
  const { range } = model;
  const cross = useMemo(
    () => cmpCrosshair({ axis, tf: p.tf, viewport, cursor, y: cursorY, lines, model }),
    [axis, p.tf, viewport, cursor, cursorY, lines, model],
  );
  const clipId = `cmp-clip-${useId().replace(/[^\w-]/g, '')}`;
  const full = ivFullDomain(n, p.leftSlack);
  const pointer = usePlotCursor(ref, {
    n,
    viewport,
    full,
    range,
    cursor,
    cursorY,
    cross,
    crossH: true,
    onViewport: p.onViewport,
    onCursor,
  });
  const { width: w, height: h, top } = model;
  const yl = model.y.left;
  const yr = model.y.right;
  const st = p.status;
  // 格子の横線は左の軸の目盛りだけ（右の軸の目盛りは文字だけ = 2 組の格子で混まない）
  const grid = yl?.ticks ?? [];

  return (
    <div
      class="iv-wrap cmp-wrap"
      ref={ref}
      tabIndex={n === 0 ? -1 : 0}
      role="application"
      aria-label={CMP_PLOT_LABEL}
      onPointerDown={pointer.onPointerDown}
      onPointerMove={pointer.onPointerMove}
      onPointerLeave={pointer.onPointerLeave}
    >
      {n > 0 && st.kind !== 'loading' && st.kind !== 'failed' && (
        <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={p.imgLabel}>
          <g class="grid">
            {grid.map((t) => (
              <line key={`y${t.label}`} x1={range[0]} x2={range[1]} y1={t.y} y2={t.y} />
            ))}
            {model.xTicks.map((t) => (
              <line key={`x${t.x}`} x1={t.x} x2={t.x} y1={top - 2} y2={h - 22} />
            ))}
          </g>
          <g class="ax">
            {yl &&
              ticksClearY(yl.ticks, cross ? cross.yTags.left : null, tickY).map((t) => (
                <text key={`l${t.label}`} x={range[0] - 5} y={t.y} class="ty cmp-axis left">
                  {t.label}
                </text>
              ))}
            {yr &&
              ticksClearY(yr.ticks, cross ? cross.yTags.right : null, tickY).map((t) => (
                <text key={`r${t.label}`} x={range[1] + 5} y={t.y} class="ty cmp-axis right">
                  {t.label}
                </text>
              ))}
            {ticksClearX(model.xTicks, cross ? cross.xTag : null, tickX, tickLabel).map((t) => (
              <text key={`x${t.x}`} x={t.x} y={h - 7} class="tx">
                {t.label}
              </text>
            ))}
            {model.unitTags.map((u) => (
              <text key={u.side} x={u.x} y={u.y} class={`cmp-unit ${u.side}`}>
                {u.text}
              </text>
            ))}
          </g>
          <clipPath id={clipId}>
            <rect x={range[0]} y={0} width={Math.max(range[1] - range[0], 0)} height={h} />
          </clipPath>
          <g clip-path={`url(#${clipId})`}>
            {model.paths.map((l) => (
              <g key={l.key} class={`cmp-series-g ${l.cls}${l.thin ? ' thin' : ''}`}>
                <path class={`cmp-line ${l.cls}${l.thin ? ' thin' : ''}`} d={l.d || 'M0 0'} />
                {l.dots && <path class={`cmp-dot ${l.cls}`} d={l.dots} />}
                {l.progress && (
                  <path
                    class={`cmp-line ${l.cls}${l.thin ? ' thin' : ''} progress`}
                    d={l.progress}
                  />
                )}
              </g>
            ))}
          </g>
          {cross && (
            <g class="iv-cross">
              <line class="iv-cursor v" x1={cross.x} x2={cross.x} y1={top - 2} y2={h - 22} />
              <line class="iv-cursor h" x1={range[0]} x2={range[1]} y1={cross.y} y2={cross.y} />
              <Tag cls="iv-tag x" t={cross.xTag} />
              {cross.yTags.left && <Tag cls="iv-tag y" t={cross.yTags.left} />}
              {cross.yTags.right && <Tag cls="iv-tag y right" t={cross.yTags.right} />}
            </g>
          )}
        </svg>
      )}
      {st.kind === 'loading' && (
        <p class="iv-state iv-loading" role="status">
          読み込み中…
        </p>
      )}
      {st.kind === 'failed' && (
        <div class="iv-state iv-failed" role="alert">
          <span>読み込めませんでした</span>
          <button type="button" class="btn sm" onClick={p.onRetryAll}>
            再試行
          </button>
        </div>
      )}
      {st.kind === 'empty' && <p class="iv-state iv-empty">{st.note ?? 'データがありません'}</p>}
      {st.kind !== 'failed' && st.failedNames.length > 0 && (
        <div class="iv-badge iv-failed cmp-failed" role="alert">
          <span>{cmpFailedText(st.failedNames)}</span>
          <button type="button" class="btn sm" onClick={p.onRetryFailed}>
            再試行
          </button>
        </div>
      )}
      {st.leftFailed && (
        <div class="iv-badge left iv-failed" role="alert">
          <span>過去を読めません</span>
          <button type="button" class="btn sm" onClick={p.onRetryLeft}>
            再試行
          </button>
        </div>
      )}
      {st.busy && !(st.busy === 'left' ? st.leftFailed : st.failedNames.length > 0) && (
        <span
          class={st.busy === 'left' ? 'iv-badge left iv-loading' : 'iv-badge iv-loading'}
          role="status"
        >
          {st.busy === 'left' ? '過去を読み込み中…' : '更新中…'}
        </span>
      )}
      {/* 足の注記（#441。銘柄の対象外の足。右上は 失敗の札 > 読み中のバッジ > 注記） */}
      {st.note &&
        st.kind !== 'empty' &&
        st.kind !== 'failed' &&
        st.failedNames.length === 0 &&
        st.busy !== 'right' && <span class="iv-badge cmp-note">{st.note}</span>}
    </div>
  );
}

export const CmpPlot = pure(CmpPlotView);
