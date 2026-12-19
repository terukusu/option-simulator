import type { ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { pure } from '../../components/pure';
import type { CompareCtl } from '../../components/useCompareHistory';
import {
  CMP_FOCUS_LABEL,
  CMP_HINT,
  CMP_HV_AXIS_NAME,
  CMP_KINDS,
  CMP_NOTE,
  CMP_PENDING_TITLE,
  CMP_PRESETS,
  type CmpAxis,
  type CmpKind,
  type CmpPick,
  type CmpSourceState,
  cmpAxes,
  cmpDefs,
  cmpHvN,
  cmpLines,
  cmpNeeds,
  cmpReadout,
  cmpSetHvN,
  cmpStatus,
  cmpToggle,
  cmpToggleEnabled,
} from '../../view/compare';
import { HINT_TERMS } from '../../view/glossary';
import { HV_WINDOWS, type HvDay, type HvWindow } from '../../view/hvSeries';
import { IV_TFS, ivCursorShown } from '../../view/ivHistory';
import { ivBarsInProgress, ivLoadView } from '../../view/ivLoad';
import { PanelHead } from '../PanelHead';
import { Chip } from '../parts/Chip';
import { Icon } from '../parts/Icon';
import { ManualLinks } from '../parts/ManualLinks';
import { Popover } from '../parts/Popover';
import { Seg } from '../parts/Seg';
import { TermLinks } from '../parts/TermLinks';
import { CmpPlot } from './CmpPlot';

export interface CmpHistoryProps {
  ctl: CompareCtl;
  /** 選んだ系列（端末の設定の compare。無ければ既定） */
  picks: readonly CmpPick[];
  onPicks: (picks: readonly CmpPick[]) => void;
  /** HV の日次（hvDaily の結果。読めていなければ null）と日次の読み込みの状態 */
  hv: readonly HvDay[] | null;
  hvStatus: 'idle' | 'loading' | 'ok' | 'failed';
  onHvRetry: () => void;
  /** 取引カレンダーの is_trading_day = false の日（欠けの判定・HV の足への写像） */
  nonTradingDays: ReadonlySet<string>;
  /** 見出しの Seg（PC は市場の Seg、スマホ・タブレットは [IV 推移 | スマイル | 先物 | 比較]） */
  seg: ComponentChildren;
}

/** HV の日数の Seg の選択肢 */
const HV_N_OPTIONS = HV_WINDOWS.map((n) => ({
  value: String(n) as `${HvWindow}`,
  text: String(n),
  label: `HV ${n} 日`,
}));

/**
 * 比較（#439。docs/ui-redesign.md §4.9）: 見出し行（タイトル・Seg・ⓘ）→ ツールの行（足・最新化 ⟳）→ 系列の行（ひな形・
 * 種類のトグル・HV の日数）→ 読み取りの 1 行（カーソルの足の時刻と系列ごとの値 = 凡例を兼ねる）→ 描画域（CmpPlot）。
 * 状態は NextApp の useCompareHistory（パネルを閉じても残る）と端末の設定（選んだ系列）。ここは表示モデルを描くだけ
 */
function CmpHistoryView(p: CmpHistoryProps) {
  const { ctl, picks } = p;
  const { tf, axis, viewport } = ctl;
  const defs = useMemo(() => cmpDefs(picks), [picks]);
  const axes = useMemo(() => cmpAxes(defs), [defs]);
  const needs = cmpNeeds(picks);
  const ivV = ivLoadView(ctl.iv.load);
  const futV = ivLoadView(ctl.fut.load);
  const ivProg = needs.iv && ivBarsInProgress(ivV.entry, tf, p.nonTradingDays);
  const futProg = needs.fut && ivBarsInProgress(futV.entry, tf, p.nonTradingDays);
  const ivIn = needs.iv && ctl.iv.load.tf === tf ? ctl.iv.bars : null;
  const futIn = needs.fut && ctl.fut.load.tf === tf ? ctl.fut.bars : null;
  const lines = useMemo(
    () =>
      cmpLines({
        axis,
        tf,
        defs,
        iv: ivIn ? { bars: ivIn, inProgress: ivProg } : null,
        fut: futIn ? { bars: futIn, inProgress: futProg } : null,
        hv: needs.daily ? p.hv : null,
        nonTradingDays: p.nonTradingDays,
      }),
    [axis, tf, defs, ivIn, ivProg, futIn, futProg, needs.daily, p.hv, p.nonTradingDays],
  );
  // カーソルは横軸の index と十字線の横線の高さ（横軸が変わったら外す）
  const [cur, setCur] = useState<{ axis: CmpAxis; i: number; y: number | null } | null>(null);
  const cursor = cur && cur.axis === axis ? cur.i : null;
  const cursorY = cur && cur.axis === axis ? cur.y : null;
  const onCursor = useMemo(
    () => (i: number | null, y?: number | null) =>
      setCur(i === null ? null : { axis, i, y: y ?? null }),
    [axis],
  );
  const shown = ivCursorShown(cursor, axis.bars.length, viewport);
  // まだ何も読めていない口の系列（読み取りの値の所を「読み込み中…」に。レビュー N8）
  const pending = useMemo(() => {
    const out = new Set<CmpKind>();
    if (ivV.loading && ivV.entry === null) out.add('iv');
    if (futV.loading && futV.entry === null) out.add('fut');
    if (p.hv === null && (p.hvStatus === 'loading' || p.hvStatus === 'idle')) out.add('hv');
    return out;
  }, [ivV.loading, ivV.entry, futV.loading, futV.entry, p.hv, p.hvStatus]);
  const ro = cmpReadout(axis, tf, defs, lines, shown, pending);

  // 読み込みの状態（選んだ口ごと。HV だけのときの IV は横軸の口）
  const sources: (CmpSourceState & { retry: () => void })[] = [];
  const barSource = (name: string, v: typeof ivV, retry: () => void) => ({
    name,
    axis: true,
    hasData: v.entry !== null,
    loading: v.loading,
    pendingSide: v.pending,
    failed: v.failed,
    failedSide: v.failedSide,
    retry,
  });
  // HV だけのときの IV の口は横軸の足のためだけ（IV は選んでいない）なので、失敗の札は「HV の横軸の足」と書く（レビュー N3）
  if (needs.iv)
    sources.push(
      barSource(picks.some((x) => x.kind === 'iv') ? 'IV' : CMP_HV_AXIS_NAME, ivV, ctl.iv.retry),
    );
  if (needs.fut) sources.push(barSource('先物', futV, ctl.fut.retry));
  if (needs.daily)
    sources.push({
      name: 'HV',
      axis: false,
      hasData: p.hv !== null,
      loading: p.hvStatus === 'loading' || p.hvStatus === 'idle',
      failed: p.hvStatus === 'failed',
      failedSide: null,
      retry: p.onHvRetry,
    });
  const status = cmpStatus(sources, axis.bars.length);
  const retryWhere = (f: (s: (typeof sources)[number]) => boolean) => () => {
    for (const s of sources) if (s.failed && f(s)) s.retry();
  };
  const opened = (needs.iv && ctl.iv.load.opened) || (needs.fut && ctl.fut.load.opened);
  const loadingAny = (needs.iv && ivV.loading) || (needs.fut && futV.loading);
  const hvN = cmpHvN(picks);
  const imgLabel = `${defs.map((d) => d.name).join('・')} の推移（縦軸 ${axes.right ? `左 ${axes.left} / 右 ${axes.right}` : axes.left}）`;

  return (
    <>
      <PanelHead title="比較">
        {p.seg}
        <Popover label="比較の操作" button={<Icon name="info" />}>
          <p>{CMP_HINT}</p>
          <p>{CMP_NOTE}</p>
          <TermLinks ids={HINT_TERMS.compare} />
          <ManualLinks place="compare" />
        </Popover>
      </PanelHead>
      {/* biome-ignore lint/a11y/useSemanticElements: 1〜5 の行き先のスクロールする枠に名前を付ける（fieldset にしない） */}
      <div class="panel-body market-body" tabIndex={-1} role="group" aria-label={CMP_FOCUS_LABEL}>
        <div class="iv-tools">
          <Seg label="足" value={tf} options={IV_TFS} onChange={ctl.setTf} />
          <span class="spacer" />
          <button
            type="button"
            class="btn ghost icon sm iv-refresh"
            aria-label="最新化"
            title="最新化（右端を読み直す）"
            disabled={loadingAny || !opened}
            onClick={ctl.refresh}
          >
            <Icon name="refresh" />
          </button>
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: fieldset は既定の枠・余白と flex の癖があるので div + role="group" */}
        <div class="cmp-series" role="group" aria-label="重ねる系列">
          {CMP_PRESETS.map((x) => (
            <Chip key={x.id} text={x.text} label={x.label} onClick={() => p.onPicks(x.picks)} />
          ))}
          <span class="sep" aria-hidden="true" />
          {CMP_KINDS.map((k) => {
            const on = picks.some((x) => x.kind === k.kind);
            return (
              <Chip
                key={k.kind}
                text={k.text}
                label={k.label}
                pressed={on}
                ariaDisabled={!cmpToggleEnabled(picks, k.kind)}
                onClick={() => {
                  const next = cmpToggle(picks, k.kind, hvN ?? undefined);
                  if (next !== picks) p.onPicks(next);
                }}
              />
            );
          })}
          {hvN !== null && (
            <Seg
              label="HV の日数"
              value={String(hvN) as `${HvWindow}`}
              options={HV_N_OPTIONS}
              onChange={(v) => p.onPicks(cmpSetHvN(picks, Number(v) as HvWindow))}
            />
          )}
        </div>
        <div
          class={ro.progress ? 'iv-readout cmp-ro progress' : 'iv-readout cmp-ro'}
          aria-live="off"
        >
          <span class="time">{ro.time}</span>
          {ro.items.map((x) => (
            <span
              key={x.key}
              class={x.pending ? 'v pending' : 'v'}
              title={x.pending ? CMP_PENDING_TITLE : undefined}
            >
              <span class={`k ${x.cls}`}>{x.name}</span>
              {x.text}
            </span>
          ))}
          {ro.progress && <span class="tag">確定前</span>}
        </div>
        <CmpPlot
          axis={axis}
          tf={tf}
          lines={lines}
          axes={axes}
          viewport={viewport}
          leftSlack={ctl.leftSlack}
          cursor={cursor}
          cursorY={cursorY}
          status={status}
          imgLabel={imgLabel}
          onViewport={ctl.setViewport}
          onCursor={onCursor}
          onRetryAll={retryWhere(() => true)}
          onRetryLeft={retryWhere((s) => s.hasData && s.failedSide === 'left')}
          onRetryFailed={retryWhere((s) => !s.hasData || s.failedSide !== 'left')}
        />
      </div>
    </>
  );
}

export const CmpHistory = pure(CmpHistoryView);
