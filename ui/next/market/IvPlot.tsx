import { useId, useMemo } from 'preact/hooks';
import type { IvBar } from '../../../data';
import type { Domain } from '../../chart/scale';
import { pure } from '../../components/pure';
import { usePlotCursor } from '../../components/usePlotCursor';
import { ticksClearX, ticksClearY } from '../../view/crosshair';
import {
  IV_MODES,
  IV_PLOT_LABEL,
  type IvBand,
  type IvMarks,
  type IvMode,
  type IvOverlay,
  type IvSeries,
  type IvTf,
  ivChartModel,
  ivCrosshair,
  ivFullDomain,
} from '../../view/ivHistory';
import type { IconName } from '../parts/Icon';
import { useSize } from '../useSize';

/**
 * 表示の形の Seg の選択肢（#436。IV 推移・先物推移・銘柄の推移で共用）: 狭い枠（パネル < 520px）では記号（ローソク足・
 * 折れ線）だけにする（CSS の .iv-tools .seg-short。読み上げ名は label の全文）
 */
const MODE_ICON: Record<IvMode, IconName> = { candle: 'candle', line: 'line' };
export const IV_MODE_OPTIONS = IV_MODES.map((m) => ({ ...m, icon: MODE_ICON[m.value] }));

export interface IvPlotProps {
  bars: readonly IvBar[];
  tf: IvTf;
  mode: IvMode;
  /** resolveIvViewport の結果 */
  viewport: Domain;
  segments: readonly (readonly [number, number])[];
  rightLoaded: boolean;
  cursor: number | null;
  /** 十字線の横線の高さ（要素の座標の画素。指 / マウスの縦の位置。無ければ null = 足の終値の高さ） */
  cursorY: number | null;
  /** 左の余白（本。左に読む余地があれば IV_LEFT_SLACK） */
  leftSlack: number;
  /** 「今」の印（ivNowPoint。無ければ null） */
  now: { index: number; iv: number } | null;
  /** シナリオの水準（pt。無ければ null） */
  scenario: number | null;
  /** 描画域の上に重ねる状態（読み中・失敗・0 本） */
  status: 'ready' | 'loading' | 'failed' | 'empty';
  /** 失敗した要求の側（左の追加は左上のバッジ） */
  failedSide: string | null;
  /** 読み中のバッジ（足があるとき。left = 左の追加は左上、right = 最新化・右の追加は右上） */
  busy: 'left' | 'right' | null;
  onViewport: (v: Domain | null) => void;
  onCursor: (i: number | null, y?: number | null) => void;
  onRetry: () => void;
  /** 系列の書式（無ければ IV。先物推移は FUT_SERIES。#190） */
  series?: IvSeries;
  /** 描画域・svg の名前（無ければ IV 推移の名前） */
  plotLabel?: string;
  imgLabel?: string;
  /**
   * 限月交代の印（#190。描画域の横の画素範囲 range から x と札を作る。無ければ描かない）。縦の点線 .fut-roll（薄く）と
   * 札 .fut-roll-tag（label が null なら線だけ）
   */
  rolls?: (range: Domain) => readonly { x: number; label: string | null }[];
  /** 価格に重ねる線（#206 先物推移の EMA。無ければ描かない。同じ配列なら座標を作り直さない） */
  overlays?: readonly IvOverlay[];
  /**
   * 描画域の高さ（#207。先物推移の段があるとき = 配置の futPaneLayout の価格の高さ。境目のドラッグで ResizeObserver の
   * 1 フレームの遅れを出さない）。無ければ測った高さ
   */
  height?: number;
  /** 十字線の横線と縦軸の札を描くか（#207。段の上の十字線のときは false = 縦線と横軸の札だけ。無ければ描く） */
  crossH?: boolean;
  /** 描かない足（#319 銘柄の推移の気配の無い足。ivChartModel の skip） */
  skip?: readonly boolean[];
  /** 帯（#319 bid / ask。ローソク・線の下に塗る） */
  bands?: readonly IvBand[];
  /** 点（#319 約定。ローソク・線の上に描く） */
  marks?: readonly IvMarks[];
  /** 横線（#319 建値。無ければ描かない） */
  level?: { cls: string; value: number } | null;
  /** 足 0 本のときの文言（無ければ「データがありません」） */
  emptyText?: string;
}

/** 目盛りの位置と文字（#349 の札との重なりの判定に渡す） */
const tickY = (t: { y: number }) => t.y;
const tickX = (t: { x: number }) => t.x;
const tickLabel = (t: { label: string }) => t.label;

/**
 * IV 推移の描画域（#79。自前の SVG。docs/ui-redesign.md §4.7）。座標は ui/view/ivHistory.ts の ivChartModel、
 * 拡大・パン・ピンチ・ホイール・キーは useChartGestures（スマイル・損益グラフと共用。配線は usePlotCursor = 比較と共用）。PC のホバー・タッチのタップ（#217。交点をつかんで動かす）で
 * カーソルの足を選ぶ（読み取りの 1 行と十字線・軸の札 = ivCrosshair。#130）。高さは残りの高さ（useSize）。色は CSS のクラスだけ（style 属性なし）。
 */
function IvPlotView(p: IvPlotProps) {
  const { bars, viewport, cursor, cursorY, onCursor } = p;
  const n = bars.length;
  const { ref, width, height: measured } = useSize(480, 200);
  const height = p.height ?? measured;
  const model = useMemo(
    () =>
      ivChartModel({
        bars,
        tf: p.tf,
        mode: p.mode,
        viewport,
        segments: p.segments,
        width,
        height,
        rightLoaded: p.rightLoaded,
        now: p.now,
        scenario: p.scenario,
        ...(p.series ? { series: p.series } : {}),
        ...(p.overlays ? { overlays: p.overlays } : {}),
        ...(p.skip ? { skip: p.skip } : {}),
        ...(p.bands ? { bands: p.bands } : {}),
        ...(p.marks ? { marks: p.marks } : {}),
        ...(p.level ? { level: p.level } : {}),
      }),
    [
      bars,
      p.tf,
      p.mode,
      viewport,
      p.segments,
      width,
      height,
      p.rightLoaded,
      p.now,
      p.scenario,
      p.series,
      p.overlays,
      p.skip,
      p.bands,
      p.marks,
      p.level,
    ],
  );
  const { range } = model;
  const { rolls } = p;
  const rollMarks = useMemo(() => (rolls ? rolls(range) : []), [rolls, range]);
  // 十字線と軸の札はカーソルだけで作り直す（O(1)。上のモデルはカーソルに依存しない）
  const cross = useMemo(
    () =>
      ivCrosshair({
        bars,
        tf: p.tf,
        viewport,
        cursor,
        y: cursorY,
        model,
        ...(p.series ? { fmt: p.series.fmt } : {}),
      }),
    [bars, p.tf, viewport, cursor, cursorY, model, p.series],
  );
  // 描画域の外（目盛りの余白）に線・足をはみ出させない
  const clipId = `iv-clip-${useId().replace(/[^\w-]/g, '')}`;
  const full = ivFullDomain(n, p.leftSlack);
  // 拡大・パン・タップ・つかむ・キー（, .）とホバーの十字線（#217・#227。比較の CmpPlot と共用）
  const pointer = usePlotCursor(ref, {
    n,
    viewport,
    full,
    range,
    cursor,
    cursorY,
    cross,
    crossH: p.crossH !== false,
    onViewport: p.onViewport,
    onCursor,
  });

  // ローソクは up / down の実体・ひげをそれぞれ 1 本の path にまとめる（見えている足の数だけ要素を作らない）。
  // 進行中の足は別の要素（.iv-bar.progress）
  const paths = useMemo(() => {
    const d = { upBody: '', downBody: '', upWick: '', downWick: '' };
    let progress: (typeof model.candles)[number] | null = null;
    for (const c of model.candles) {
      if (c.cls.endsWith('progress')) {
        progress = c;
        continue;
      }
      const up = c.cls.includes(' up');
      const body = `M${c.bodyX} ${c.bodyY}h${c.bodyW}v${c.bodyH}h${-c.bodyW}Z`;
      const wick = `M${c.x} ${c.yHigh}V${c.yLow}`;
      if (up) {
        d.upBody += body;
        d.upWick += wick;
      } else {
        d.downBody += body;
        d.downWick += wick;
      }
    }
    return { ...d, progress };
  }, [model]);
  const { width: w, height: h } = model;
  const pc = paths.progress;

  return (
    <div
      class="iv-wrap"
      ref={ref}
      tabIndex={n === 0 ? -1 : 0}
      role="application"
      aria-label={p.plotLabel ?? IV_PLOT_LABEL}
      onPointerDown={pointer.onPointerDown}
      onPointerMove={pointer.onPointerMove}
      onPointerLeave={pointer.onPointerLeave}
    >
      {n > 0 && (
        <svg
          width={w}
          height={h}
          viewBox={`0 0 ${w} ${h}`}
          role="img"
          aria-label={p.imgLabel ?? 'ATM IV（30 日固定）の推移（縦軸 IV %）'}
        >
          <g class="grid">
            {model.yTicks.map((t) => (
              <line key={`y${t.label}`} x1={range[0]} x2={range[1]} y1={t.y} y2={t.y} />
            ))}
            {model.xTicks.map((t) => (
              <line key={`x${t.x}`} x1={t.x} x2={t.x} y1={8} y2={h - 22} />
            ))}
          </g>
          <g class="ax">
            {/* 十字線の札と重なる目盛りの文字は描かない（#349。格子の線は残す。横線なしの使い方では縦の札が無い） */}
            {ticksClearY(model.yTicks, cross && p.crossH !== false ? cross.yTag : null, tickY).map(
              (t) => (
                <text key={`y${t.label}`} x={range[0] - 5} y={t.y} class="ty">
                  {t.label}
                </text>
              ),
            )}
            {ticksClearX(model.xTicks, cross ? cross.xTag : null, tickX, tickLabel).map((t) => (
              <text key={`x${t.x}`} x={t.x} y={h - 7} class="tx">
                {t.label}
              </text>
            ))}
          </g>
          <clipPath id={clipId}>
            <rect x={range[0]} y={0} width={Math.max(range[1] - range[0], 0)} height={h} />
          </clipPath>
          <g clip-path={`url(#${clipId})`}>
            {model.bands.map((b) => b.d && <path key={b.cls} class={b.cls} d={b.d} />)}
            {p.mode === 'candle' ? (
              <>
                <path class="iv-bar up wick" d={paths.upWick || 'M0 0'} />
                <path class="iv-bar down wick" d={paths.downWick || 'M0 0'} />
                <path class="iv-bar up body" d={paths.upBody || 'M0 0'} />
                <path class="iv-bar down body" d={paths.downBody || 'M0 0'} />
                {pc && (
                  <g class={pc.cls}>
                    <line class="wick" x1={pc.x} x2={pc.x} y1={pc.yHigh} y2={pc.yLow} />
                    <rect
                      class="body"
                      x={pc.bodyX}
                      y={pc.bodyY}
                      width={pc.bodyW}
                      height={pc.bodyH}
                    />
                  </g>
                )}
              </>
            ) : (
              <>
                <path class="iv-line" d={model.line || 'M0 0'} />
                <path class="iv-dot" d={model.dots || 'M0 0'} />
                {model.progress && <path class="iv-line progress" d={model.progress} />}
              </>
            )}
            {model.overlays.map(
              (o) => o.d && <path key={o.cls} class={o.cls} d={o.d} stroke-width={o.width} />,
            )}
            {model.marks.map((m) => m.d && <path key={m.cls} class={m.cls} d={m.d} />)}
          </g>
          {rollMarks.map((r) => (
            <g key={`roll${r.x}`} class="fut-roll-mark">
              <line class="fut-roll" x1={r.x} x2={r.x} y1={8} y2={h - 22} />
              {r.label && (
                <text class="fut-roll-tag" x={r.x + 3} y={12}>
                  {r.label}
                </text>
              )}
            </g>
          ))}
          {model.scenarioY !== null && (
            <line
              class="iv-scenario"
              x1={range[0]}
              x2={range[1]}
              y1={model.scenarioY}
              y2={model.scenarioY}
            />
          )}
          {model.level && (
            <line
              class={model.level.cls}
              x1={range[0]}
              x2={range[1]}
              y1={model.level.y}
              y2={model.level.y}
            />
          )}
          {model.nowPt && (
            <circle class="iv-now" cx={model.nowPt.x} cy={model.nowPt.y} r={3.5}>
              <title>今</title>
            </circle>
          )}
          {cross && (
            <g class="iv-cross">
              <line class="iv-cursor v" x1={cross.x} x2={cross.x} y1={8} y2={h - 22} />
              {p.crossH !== false && (
                <line class="iv-cursor h" x1={range[0]} x2={range[1]} y1={cross.y} y2={cross.y} />
              )}
              <g class="iv-tag x">
                <rect
                  x={cross.xTag.x}
                  y={cross.xTag.y}
                  width={cross.xTag.w}
                  height={cross.xTag.h}
                />
                <text x={cross.xTag.x + cross.xTag.w / 2} y={cross.xTag.y + cross.xTag.h / 2}>
                  {cross.xTag.text}
                </text>
              </g>
              {p.crossH !== false && (
                <g class="iv-tag y">
                  <rect
                    x={cross.yTag.x}
                    y={cross.yTag.y}
                    width={cross.yTag.w}
                    height={cross.yTag.h}
                  />
                  <text x={cross.yTag.x + cross.yTag.w / 2} y={cross.yTag.y + cross.yTag.h / 2}>
                    {cross.yTag.text}
                  </text>
                </g>
              )}
            </g>
          )}
        </svg>
      )}
      {p.status === 'loading' && (
        <p class="iv-state iv-loading" role="status">
          読み込み中…
        </p>
      )}
      {p.status === 'failed' && (
        <div
          class={
            n === 0
              ? 'iv-state iv-failed'
              : p.failedSide === 'left'
                ? 'iv-badge left iv-failed'
                : 'iv-badge iv-failed'
          }
          role="alert"
        >
          <span>
            {n === 0
              ? '読み込めませんでした'
              : p.failedSide === 'left'
                ? '過去を読めません'
                : '更新できません'}
          </span>
          <button type="button" class="btn sm" onClick={p.onRetry}>
            再試行
          </button>
        </div>
      )}
      {p.status === 'empty' && (
        <p class="iv-state iv-empty">{p.emptyText ?? 'データがありません'}</p>
      )}
      {p.busy && (
        <span
          class={p.busy === 'left' ? 'iv-badge left iv-loading' : 'iv-badge iv-loading'}
          role="status"
        >
          {p.busy === 'left' ? '過去を読み込み中…' : '更新中…'}
        </span>
      )}
    </div>
  );
}

export const IvPlot = pure(IvPlotView);
