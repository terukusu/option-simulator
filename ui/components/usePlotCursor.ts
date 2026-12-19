/**
 * 推移のグラフ（IV 推移・先物推移・銘柄の推移の IvPlot と、#439 比較の CmpPlot）の拡大・パン・十字線の配線（DOM の薄いフック。
 * 描画・CSS を持たない）。IvPlot にあった配線を #439 で切り出した（規則・挙動は同じ）:
 *
 * - 拡大・パン・ピンチ・ホイール・キー（+ − ← → R）は useChartGestures。ダブルタップ・R の初期表示では十字線も消す（#217）
 * - タッチのタップ（#217 の共通の規則）: 出ていなければ置く、出ていれば消す。マウスのクリックは外す（動かせばまた出る）。
 *   「出ている」は描いている十字線（足が表示範囲の外 = 描いていないなら置く。#227）
 * - タップで置いた十字線は交点の ±14px をつかんで動かす。カーソルが外れたら終わる
 * - , . で 1 本ずつ（始点は表示範囲の中の足 = ivKeyStep。#227）。横線の高さは保つ
 * - マウスのホバーで十字線（つかまない）。離れたら消す
 */

import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Domain } from '../chart/scale';
import { CROSS_TOUCH_GRAB_PX, crossTapAction } from '../view/crosshair';
import { IV_MIN_BARS, ivIndexAt, ivKeyStep } from '../view/ivHistory';
import { useChartGestures } from './useChartGestures';

export interface PlotCursorOptions {
  /** 足の本数 */
  n: number;
  viewport: Domain;
  /** 全域（ivFullDomain） */
  full: Domain;
  /** 描画域の横の画素範囲 */
  range: Domain;
  cursor: number | null;
  cursorY: number | null;
  /** 描いている十字線の交点（無ければ null） */
  cross: { x: number; y: number } | null;
  /** 十字線の横線を描くか（false = 縦線だけ。つかまない） */
  crossH: boolean;
  onViewport: (v: Domain | null) => void;
  onCursor: (i: number | null, y?: number | null) => void;
}

/** 要素のポインタのハンドラ（ホバーの十字線と、縦の位置・種類の記録） */
export interface PlotPointerHandlers {
  onPointerDown: (e: PointerEvent) => void;
  onPointerMove: (e: PointerEvent) => void;
  onPointerLeave: (e: PointerEvent) => void;
}

export function usePlotCursor(
  ref: RefObject<HTMLElement>,
  p: PlotCursorOptions,
): PlotPointerHandlers {
  const { n, viewport, full, range, cursor, cursorY, cross, onCursor } = p;
  const indexAt = (x: number) => ivIndexAt(x, viewport, range, n);
  // 指 / マウスの縦の位置（要素の座標）と種類（タップは位置を返すが、マウスのクリックは十字線を置かない）
  const pointerY = useRef<number | null>(null);
  const touch = useRef(false);
  const trackY = (e: PointerEvent) => {
    pointerY.current = e.clientY - (e.currentTarget as HTMLElement).getBoundingClientRect().top;
    touch.current = e.pointerType !== 'mouse';
  };
  // タッチのタップで置いた十字線（#217 の共通の規則）: 交点の ±14px をつかんで動かす。カーソルが外れたら終わる
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    if (cursor === null) setPinned(false);
  }, [cursor]);
  const grab = pinned && cross && p.crossH;

  useChartGestures(ref, {
    viewport,
    full,
    minWidth: Math.min(IV_MIN_BARS, full[1] - full[0]),
    range,
    disabled: n === 0,
    onViewport: (v) => {
      // ダブルタップ・R の初期表示では十字線も消す（ダブルタップの 1 回目で置いた十字線を残さない。#217）
      if (v === null && pinned) onCursor(null);
      p.onViewport(v);
    },
    onTap: (x, y) => {
      if (!touch.current || crossTapAction(cross !== null) === 'hide') {
        onCursor(null);
        return;
      }
      if (x < range[0] || x > range[1]) return;
      setPinned(true);
      onCursor(indexAt(x), y);
    },
    ...(grab
      ? {
          cross: { pointPx: { x: cross.x, y: cross.y }, grabPx: CROSS_TOUCH_GRAB_PX },
          onCross: (x: number, y: number) =>
            onCursor(indexAt(Math.min(Math.max(x, range[0]), range[1])), y),
        }
      : {}),
    onScrubKey: (key) => {
      if (key !== ',' && key !== '.') return false;
      // 始点は表示範囲の中の足（段と同じ = ivKeyStep。#227）。横線の高さは保つ（キーだけで置いたときは最初の足の終値の高さから）
      onCursor(ivKeyStep(cursor, n, viewport, key === ',' ? -1 : 1), cursorY ?? cross?.y);
      return true;
    },
  });

  return {
    onPointerDown: trackY,
    onPointerMove: (e) => {
      trackY(e);
      if (e.pointerType !== 'mouse' || e.buttons !== 0 || n === 0) return;
      setPinned(false); // タッチで置いたあとマウスに持ち替えたら、ホバーの十字線（つかまない）に戻す
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const x = e.clientX - r.left;
      onCursor(x >= range[0] && x <= range[1] ? indexAt(x) : null, pointerY.current);
    },
    onPointerLeave: (e) => {
      if (e.pointerType === 'mouse') onCursor(null);
    },
  };
}
