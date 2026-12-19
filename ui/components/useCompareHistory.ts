/**
 * 比較のパネル（#439。docs/ui-redesign.md §4.9）の読み込みと表示範囲（DOM を持たない常駐のフック。NextApp が持つ = パネルを
 * 閉じても残る・保存しない）。
 *
 * - 読み込みは IV 推移・先物推移と別の状態（useIvHistory・useFutureBars をもう 1 組。足・表示範囲・左右の追加読み込みを
 *   共有しない = 既存のパネルの操作を変えない）。読むのは比較が見えている間に、選んだ系列が要る口だけ（cmpNeeds）。初めて
 *   見えたときに 1 回、⟳ で右端を読み直す。ポーリングしない。日次（HV）は NextApp の useAtmMoves を共有する
 * - 表示範囲は横軸の和集合（cmpAxis）の index でここが持つ。パン・拡大では各口の index に写して（cmpSeriesViewport）口の
 *   setViewport に送る = 口のフックの端の判定（250 ms のデバウンス・nudge）で左右の追加読み込みがそのまま動く。口の
 *   表示範囲は追加読み込みの判定にだけ使い、描画には使わない
 * - 読み込みで和集合が変わったら cmpFollowViewport で見ている時刻を保つ（右端に付いていれば右端に付いていく）
 * - 足の切替は見ていた時間の範囲（ivKeepOf）を控えて、両方の口に adopt で送る（読むのは見えている口だけ）
 * - #441 銘柄: 銘柄の口は useCmpOptBars（銘柄の推移と別の状態・最近 8 キー・口の集合が変わったら 400 ms 待つ・⟳ で読み直す）。
 *   足の並び（cmpOptBarsOf）を横軸に入れる（cmpAxis の第 3 引数）。銘柄は左右の追加読み込みが無いので左の余白の判定と口の
 *   表示範囲には入れない
 */

import { useCallback, useMemo, useRef, useState } from 'preact/hooks';
import type { FutBar, IvBar, OptBar } from '../../data';
import type { Domain } from '../chart/scale';
import {
  CMP_DEFAULT_TF,
  type CmpAxis,
  type CmpAxisOpt,
  type CmpOptPort,
  type CmpPick,
  cmpAxis,
  cmpFollowViewport,
  cmpNeeds,
  cmpOptPorts,
  cmpOptTf,
  cmpSeriesViewport,
  cmpViewport,
} from '../view/compare';
import { cmpOptBarsOf } from '../view/compareOpt';
import { IV_LEFT_SLACK, type IvKeep, type IvTf, ivKeepOf } from '../view/ivHistory';
import { type OptTf, optSource } from '../view/optHistory';
import { type CmpOptEntry, useCmpOptBars } from './useCmpOptBars';
import { type IvHistoryCtl, useFutureBars, useIvHistory } from './useIvHistory';

/** 銘柄の口の状態（#441） */
export interface CompareOptCtl {
  /** 銘柄の足（1h・1d・1w。足が対象外なら null） */
  tf: OptTf | null;
  /** 今の足の口（cmpOptPorts。足が対象外なら空） */
  ports: readonly CmpOptPort[];
  /** 口ごとの読み込み */
  entries: ReadonlyMap<string, CmpOptEntry>;
  /** 口ごとの足の並び（cmpOptBarsOf。横軸と線で同じ配列。読めていない口は無い） */
  bars: ReadonlyMap<string, readonly OptBar[]>;
  retry: (port: string) => void;
}

export interface CompareCtl {
  tf: IvTf;
  axis: CmpAxis;
  /** 表示範囲（横軸の index。cmpViewport の結果） */
  viewport: Domain;
  leftSlack: number;
  iv: IvHistoryCtl<IvBar>;
  fut: IvHistoryCtl<FutBar>;
  /** 選んだ系列が要る口（cmpNeeds） */
  needs: { iv: boolean; fut: boolean; daily: boolean };
  opt: CompareOptCtl;
  setTf: (tf: IvTf) => void;
  setViewport: (v: Domain | null) => void;
  /** ⟳（選んだ足の口の右端と銘柄の口を読み直す） */
  refresh: () => void;
}

interface View {
  axis: CmpAxis | null;
  viewport: Domain | null;
  keep: IvKeep | null;
}

const NO_OPT_BARS: ReadonlyMap<string, readonly OptBar[]> = new Map();

export function useCompareHistory(p: {
  active: boolean;
  /** 選んだ系列（端末の設定の compare） */
  picks: readonly CmpPick[];
  ivEndpoint: string;
  futEndpoint: string;
  /** 銘柄の足の口（本番は /api/option_bars。dev の合成の板は /fixtures/option_bars） */
  optEndpoint: string;
  /** 銘柄の確定前の判定の時刻（UNIX 秒。本番は今の時刻） */
  clock: () => number;
}): CompareCtl {
  const { active, picks } = p;
  const needs = useMemo(() => cmpNeeds(picks), [picks]);
  const iv = useIvHistory(active && needs.iv, p.ivEndpoint, CMP_DEFAULT_TF);
  const fut = useFutureBars(active && needs.fut, p.futEndpoint, CMP_DEFAULT_TF);
  const [tf, setTfState] = useState<IvTf>(CMP_DEFAULT_TF);
  const optTf = cmpOptTf(tf);
  const ports = useMemo(() => cmpOptPorts(picks, tf), [picks, tf]);
  const optLoad = useCmpOptBars({
    active,
    ports,
    src: optTf ? optSource(optTf) : null,
    endpoint: p.optEndpoint,
    clock: p.clock,
  });
  const { entries } = optLoad;
  // 口ごとの足の並び（応答のオブジェクトと足で控える = 読み中に entry が変わっても同じ配列を使う = 横軸を作り直さない）
  const barsCache = useRef(new WeakMap<object, { tf: OptTf; bars: readonly OptBar[] }>());
  const optBars = useMemo(() => {
    if (optTf === null || ports.length === 0) return NO_OPT_BARS;
    const out = new Map<string, readonly OptBar[]>();
    for (const x of ports) {
      const data = entries.get(x.port)?.data;
      if (!data) continue;
      let c = barsCache.current.get(data);
      if (!c || c.tf !== optTf) {
        c = { tf: optTf, bars: cmpOptBarsOf(data, optTf) };
        barsCache.current.set(data, c);
      }
      out.set(x.port, c.bars);
    }
    return out;
  }, [entries, ports, optTf]);
  // 横軸に入れる銘柄の口（並びと足の配列が同じなら前の配列を使う = 横軸の memo を保つ）
  const optAxisRef = useRef<readonly CmpAxisOpt[]>([]);
  const optAxisNext: CmpAxisOpt[] = [];
  for (const [port, bars] of optBars) optAxisNext.push({ port, bars });
  const prevAxisOpt = optAxisRef.current;
  if (
    prevAxisOpt.length !== optAxisNext.length ||
    prevAxisOpt.some((x, i) => x.port !== optAxisNext[i]?.port || x.bars !== optAxisNext[i]?.bars)
  )
    optAxisRef.current = optAxisNext;
  const optAxis = optAxisRef.current;
  const ivBars = needs.iv && iv.load.tf === tf ? iv.bars : null;
  const futBars = needs.fut && fut.load.tf === tf ? fut.bars : null;
  const axis = useMemo(() => cmpAxis(ivBars, futBars, optAxis, tf), [ivBars, futBars, optAxis, tf]);
  // 左の余白（左にまだ読める印）は、選んだ足の口がすべてまだ左を読めるときだけ（IV 推移と同じ意味 = 片方が最初の足に
  // 達していれば余白を出さない。レビュー N2）。余白が無くても、左端までパンすればまだ読める口は端の判定で左を読む
  const leftSlack =
    (!needs.iv || iv.leftSlack > 0) && (!needs.fut || fut.leftSlack > 0) && (needs.iv || needs.fut)
      ? IV_LEFT_SLACK
      : 0;

  // 表示の状態は ref が正（和集合が変わったときの追従を描く途中で行う）。setView は描き直しのため
  const viewRef = useRef<View>({ axis: null, viewport: null, keep: null });
  const [, setView] = useState(0);
  const cur = viewRef.current;
  if (cur.axis !== axis) {
    // 読み込み・系列の出し入れで和集合が変わった: 見ている時刻を保つ（共通の時刻が無ければ控え / 初期表示）
    const viewport =
      cur.axis && cur.viewport
        ? cmpFollowViewport(
            cur.axis,
            axis,
            cmpViewport(cur.axis, tf, cur.viewport, cur.keep, leftSlack),
          )
        : cur.viewport;
    viewRef.current = { axis, viewport, keep: cur.keep };
  }
  const view = viewRef.current;
  const viewport = useMemo(
    () => cmpViewport(axis, tf, view.viewport, view.keep, leftSlack),
    [axis, tf, view.viewport, view.keep, leftSlack],
  );

  const latest = useRef({ axis, viewport, tf, needs, iv, fut, leftSlack, optLoad });
  latest.current = { axis, viewport, tf, needs, iv, fut, leftSlack, optLoad };

  const setViewport = useCallback((v: Domain | null) => {
    const l = latest.current;
    viewRef.current = { ...viewRef.current, viewport: v, keep: v ? viewRef.current.keep : null };
    setView((k) => k + 1);
    const resolved = cmpViewport(l.axis, l.tf, v, viewRef.current.keep, l.leftSlack);
    // 口の表示範囲（追加読み込みの端の判定）。初期表示（null）は口も初期表示
    if (l.needs.iv) l.iv.setViewport(v ? cmpSeriesViewport(l.axis, 'iv', resolved) : null);
    if (l.needs.fut) l.fut.setViewport(v ? cmpSeriesViewport(l.axis, 'fut', resolved) : null);
  }, []);

  const setTf = useCallback((next: IvTf) => {
    const l = latest.current;
    if (next === l.tf) return;
    const keep = ivKeepOf(l.axis.bars, l.viewport, l.tf) ?? viewRef.current.keep;
    viewRef.current = { ...viewRef.current, viewport: null, keep };
    setTfState(next);
    // 両方の口に送る（見えていない・選んでいない口は読まない = reducer が open まで待つ）
    l.iv.adopt(next, keep);
    l.fut.adopt(next, keep);
  }, []);

  const refresh = useCallback(() => {
    const l = latest.current;
    if (l.needs.iv) l.iv.refresh();
    if (l.needs.fut) l.fut.refresh();
    l.optLoad.refresh();
  }, []);

  const opt = useMemo<CompareOptCtl>(
    () => ({ tf: optTf, ports, entries, bars: optBars, retry: optLoad.retry }),
    [optTf, ports, entries, optBars, optLoad.retry],
  );

  return { tf, axis, viewport, leftSlack, iv, fut, needs, opt, setTf, setViewport, refresh };
}
