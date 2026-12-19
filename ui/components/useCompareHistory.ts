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
 */

import { useCallback, useMemo, useRef, useState } from 'preact/hooks';
import type { FutBar, IvBar } from '../../data';
import type { Domain } from '../chart/scale';
import {
  CMP_DEFAULT_TF,
  type CmpAxis,
  cmpAxis,
  cmpFollowViewport,
  cmpSeriesViewport,
  cmpViewport,
} from '../view/compare';
import { IV_LEFT_SLACK, type IvKeep, type IvTf, ivKeepOf } from '../view/ivHistory';
import { type IvHistoryCtl, useFutureBars, useIvHistory } from './useIvHistory';

export interface CompareCtl {
  tf: IvTf;
  axis: CmpAxis;
  /** 表示範囲（横軸の index。cmpViewport の結果） */
  viewport: Domain;
  leftSlack: number;
  iv: IvHistoryCtl<IvBar>;
  fut: IvHistoryCtl<FutBar>;
  setTf: (tf: IvTf) => void;
  setViewport: (v: Domain | null) => void;
  /** ⟳（選んだ足の口の右端を読み直す） */
  refresh: () => void;
}

interface View {
  axis: CmpAxis | null;
  viewport: Domain | null;
  keep: IvKeep | null;
}

export function useCompareHistory(p: {
  active: boolean;
  needs: { iv: boolean; fut: boolean };
  ivEndpoint: string;
  futEndpoint: string;
}): CompareCtl {
  const { active, needs } = p;
  const iv = useIvHistory(active && needs.iv, p.ivEndpoint, CMP_DEFAULT_TF);
  const fut = useFutureBars(active && needs.fut, p.futEndpoint, CMP_DEFAULT_TF);
  const [tf, setTfState] = useState<IvTf>(CMP_DEFAULT_TF);
  const ivBars = needs.iv && iv.load.tf === tf ? iv.bars : null;
  const futBars = needs.fut && fut.load.tf === tf ? fut.bars : null;
  const axis = useMemo(() => cmpAxis(ivBars, futBars), [ivBars, futBars]);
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

  const latest = useRef({ axis, viewport, tf, needs, iv, fut, leftSlack });
  latest.current = { axis, viewport, tf, needs, iv, fut, leftSlack };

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
  }, []);

  return { tf, axis, viewport, leftSlack, iv, fut, setTf, setViewport, refresh };
}
