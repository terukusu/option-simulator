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
  CMP_OPT_TF_NOTE,
  CMP_PENDING_TITLE,
  CMP_PRESETS,
  type CmpAxis,
  type CmpOptIn,
  type CmpPick,
  type CmpSourceState,
  cmpAxes,
  cmpDefs,
  cmpFutName,
  cmpHvN,
  cmpLines,
  cmpOptBaseName,
  cmpReadout,
  cmpReadoutDense,
  cmpReadoutLongName,
  cmpSetHvN,
  cmpStatus,
  cmpToggle,
  cmpToggleEnabled,
  cmpUnitTag,
} from '../../view/compare';
import { type CmpOptBoard, cmpOptInProgress } from '../../view/compareOpt';
import { HINT_TERMS } from '../../view/glossary';
import type { HvDay, HvWindow } from '../../view/hvSeries';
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
import { CmpSettings, HV_N_OPTIONS } from './CmpSettings';

export interface CmpHistoryProps {
  ctl: CompareCtl;
  /** 選んだ系列（端末の設定の compare。無ければ既定） */
  picks: readonly CmpPick[];
  onPicks: (picks: readonly CmpPick[]) => void;
  /** 板の要約（#441 [銘柄を足す]・銘柄のブロック。板が無ければ null。NextApp の memo） */
  board: CmpOptBoard | null;
  /** HV の日次（選んだ N ごとの hvDaily の結果。読めていなければ null）と日次の読み込みの状態 */
  hv: ReadonlyMap<HvWindow, readonly HvDay[]> | null;
  hvStatus: 'idle' | 'loading' | 'ok' | 'failed';
  onHvRetry: () => void;
  /** 取引カレンダーの is_trading_day = false の日（欠けの判定・HV の足への写像） */
  nonTradingDays: ReadonlySet<string>;
  /** 見出しの Seg（PC は市場の Seg、スマホ・タブレットは [IV 推移 | スマイル | 先物 | 比較]） */
  seg: ComponentChildren;
}

/**
 * 比較（#439。docs/ui-redesign.md §4.9）: 見出し行（タイトル・Seg・ⓘ）→ ツールの行（足・最新化 ⟳）→ 系列の行（ひな形・
 * 種類のトグル・HV が 1 本のときの日数・右端に [系列の設定]（#440。CmpSettings））→ 読み取りの 1 行（カーソルの足の時刻と
 * 系列ごとの値 = 凡例を兼ねる）→ 描画域（CmpPlot）。
 * 状態は NextApp の useCompareHistory（パネルを閉じても残る）と端末の設定（選んだ系列）。ここは表示モデルを描くだけ
 */
function CmpHistoryView(p: CmpHistoryProps) {
  const { ctl, picks } = p;
  const { tf, axis, viewport } = ctl;
  // 先物の口が指数の足（#451）なら系列名を「日経225 の値」に（キー・色・単位は同じ）
  const futName = cmpFutName(ctl.fut.load.instrument);
  const defs = useMemo(() => cmpDefs(picks, futName), [picks, futName]);
  const axes = useMemo(() => cmpAxes(defs), [defs]);
  const { needs, opt } = ctl;
  const ivV = ivLoadView(ctl.iv.load);
  const futV = ivLoadView(ctl.fut.load);
  const ivProg = needs.iv && ivBarsInProgress(ivV.entry, tf, p.nonTradingDays);
  const futProg = needs.fut && ivBarsInProgress(futV.entry, tf, p.nonTradingDays);
  const ivIn = needs.iv && ctl.iv.load.tf === tf ? ctl.iv.bars : null;
  const futIn = needs.fut && ctl.fut.load.tf === tf ? ctl.fut.bars : null;
  // 銘柄の口の足と右端の確定前（#441。読み込んだ時刻がその足の期間に入る = cmpOptInProgress）
  const optIn = useMemo(() => {
    const out = new Map<string, CmpOptIn>();
    for (const x of opt.ports) {
      const bars = opt.bars.get(x.port);
      if (!bars) continue;
      const last = bars[bars.length - 1];
      const at = opt.entries.get(x.port)?.loadedAt ?? null;
      out.set(x.port, {
        bars,
        inProgress: cmpOptInProgress(last ? last.t : null, tf, at, x.ltd, p.nonTradingDays),
      });
    }
    return out;
  }, [opt.ports, opt.bars, opt.entries, tf, p.nonTradingDays]);
  const lines = useMemo(
    () =>
      cmpLines({
        axis,
        tf,
        defs,
        iv: ivIn ? { bars: ivIn, inProgress: ivProg } : null,
        fut: futIn ? { bars: futIn, inProgress: futProg } : null,
        hv: needs.daily ? p.hv : null,
        opt: optIn,
        nonTradingDays: p.nonTradingDays,
      }),
    [axis, tf, defs, ivIn, ivProg, futIn, futProg, needs.daily, p.hv, optIn, p.nonTradingDays],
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
  // まだ何も読めていない口の系列（読み取りの値の所を「読み込み中…」に。レビュー N8。銘柄は待っている口を含む系列のキー）
  const pending = useMemo(() => {
    const out = new Set<string>();
    if (ivV.loading && ivV.entry === null) out.add('iv');
    if (futV.loading && futV.entry === null) out.add('fut');
    if (p.hv === null && (p.hvStatus === 'loading' || p.hvStatus === 'idle')) out.add('hv');
    for (const d of defs) {
      const e = d.opt ? opt.entries.get(d.opt.port) : undefined;
      if (e && e.status === 'loading' && e.data === null) out.add(d.key);
    }
    return out;
  }, [ivV.loading, ivV.entry, futV.loading, futV.entry, p.hv, p.hvStatus, defs, opt.entries]);
  const ro = cmpReadout(axis, tf, defs, lines, shown, pending);
  // < 520px で値か MA を持つ系列が 2 本以上 → 読み取りは色の見本と値だけ（名前は読み上げ・ホバーに全文。#440）
  const dense = cmpReadoutDense(defs);
  // 先物の口が指数の足（#451）なら < 350px の段でも色の見本と値だけ（名前が長い）
  const longName = cmpReadoutLongName(defs, ctl.fut.load.instrument);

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
  if (needs.fut) sources.push(barSource(futName, futV, ctl.fut.retry));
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
  // 銘柄の口（#441。横軸の足を作る口。名前は銘柄の基の名前 = 値段と IV で 1 つ）
  for (const x of opt.ports) {
    const e = opt.entries.get(x.port);
    if (!e) continue;
    sources.push({
      name: cmpOptBaseName(x),
      axis: true,
      hasData: e.data !== null,
      loading: e.status === 'loading',
      failed: e.status === 'failed',
      failedSide: null,
      retry: () => opt.retry(x.port),
    });
  }
  const hasOpt = picks.some((x) => x.kind === 'opt');
  const status = cmpStatus(
    sources,
    axis.bars.length,
    hasOpt && opt.tf === null ? CMP_OPT_TF_NOTE : null,
  );
  const retryWhere = (f: (s: (typeof sources)[number]) => boolean) => () => {
    for (const s of sources) if (s.failed && f(s)) s.retry();
  };
  const optEntries = [...opt.entries.values()];
  const opened =
    (needs.iv && ctl.iv.load.opened) ||
    (needs.fut && ctl.fut.load.opened) ||
    optEntries.some((e) => e.data !== null || e.status === 'failed');
  const loadingAny =
    (needs.iv && ivV.loading) ||
    (needs.fut && futV.loading) ||
    optEntries.some((e) => e.status === 'loading');
  const hvN = cmpHvN(picks);
  const tagOf = (u: string | null) => (u === null ? '' : cmpUnitTag(u));
  const imgLabel = `${defs.map((d) => d.name).join('・')} の推移（縦軸 ${axes.right ? `左 ${tagOf(axes.left)} / 右 ${tagOf(axes.right)}` : tagOf(axes.left)}）`;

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
            <span class="cmp-hvn">
              <Seg
                label="HV の日数"
                value={String(hvN) as `${HvWindow}`}
                options={HV_N_OPTIONS}
                onChange={(v) => {
                  const next = cmpSetHvN(picks, Number(v) as HvWindow);
                  if (next !== picks) p.onPicks(next);
                }}
              />
            </span>
          )}
          <span class="spacer" />
          <CmpSettings
            picks={picks}
            defs={defs}
            board={p.board}
            longFut={ctl.fut.load.instrument === 'index'}
            onPicks={p.onPicks}
          />
        </div>
        <div
          class={`iv-readout cmp-ro${ro.progress ? ' progress' : ''}${dense ? ' dense' : ''}${longName ? ' long' : ''}`}
          aria-live="off"
        >
          <span class="time">{ro.time}</span>
          {ro.items.map((x) => (
            <span
              key={x.key}
              class={x.pending ? 'v pending' : 'v'}
              title={x.pending ? `${x.name} ${CMP_PENDING_TITLE}` : x.name}
            >
              {/* 名前: 全文（< 560px は読み上げだけ）と縮めた形（< 560px で見せる。< 520px の dense は見本だけ）。#440 */}
              <span class={`k ${x.cls}${x.thin ? ' thin' : ''}`}>
                <span class="nm-full">{x.name}</span>
                <span class="nm-short" aria-hidden="true">
                  {x.short}
                </span>
              </span>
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
