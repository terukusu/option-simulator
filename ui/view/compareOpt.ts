/**
 * 比較のパネルの銘柄の系列（#441。docs/ui-redesign.md §4.9）の表示モデル（純関数。Preact・DOM・通信・時刻に依存しない）:
 * 銘柄の足の並び・確定前・板の要約と [銘柄を足す]・銘柄のブロックの操作・読み込みの待ちの判定。
 *
 * - 足の並びは銘柄の推移（ui/view/optHistory.ts）の定義をそのまま使う（週足 = optResampleWeekly、気配 = optQuoted、
 *   IV = optQuoteIv）。比較では気配の無い足を並びから除く（空いた時間は lineSegments が切る）
 * - 系列の規則（本数・単位・同じ種類）と保存の検査は ui/view/compare.ts（ここは compare.ts を使う側。逆の import はしない）
 */

import type { Chain, OptionBarsData } from '../../data';
import type { AtmBasis, OptionType } from '../../model';
import { weekStart } from '../../model/bars';
import { atmStrike } from './board';
import { addIfCan, type CmpPick } from './compare';
import { type IvTf, ivTradingDayStart } from './ivHistory';
import { type OptTf, optQuoted, optResampleWeekly } from './optHistory';

/** 比較の足の並び（週足は日足から束ねる。気配のある足だけ = 線と横軸で同じ配列を使う） */
export function cmpOptBarsOf(data: OptionBarsData, tf: OptTf): OptionBarsData['bars'] {
  const bars = tf === '1w' ? optResampleWeekly(data.bars) : data.bars;
  return bars.filter(optQuoted);
}

const HOUR_S = 3600;
const JST_S = 9 * HOUR_S;
const dateOf = (t: number) => new Date((t + JST_S) * 1000).toISOString().slice(0, 10);

/**
 * 右端の足が確定前か（読み込んだ時刻 loadedAt（UNIX 秒）がその足の期間に入る。1h = 同じ時、1d = 同じ取引日（夜間は翌取引日 =
 * ivTradingDayStart）、1w = 同じ週）。加えて loadedAt の取引日が取引最終日 ltd 以前（過ぎた銘柄の最後の足は確定）。
 * 足が無い（lastT が null）・時刻が有限でなければ false
 */
export function cmpOptInProgress(
  lastT: number | null,
  tf: IvTf,
  loadedAt: number | null,
  ltd: string,
  ntd: ReadonlySet<string>,
): boolean {
  if (lastT === null || loadedAt === null || !Number.isFinite(lastT) || !Number.isFinite(loadedAt))
    return false;
  const day = ivTradingDayStart(loadedAt, ntd);
  if (dateOf(day) > ltd) return false;
  if (tf === '1h') return Math.floor(loadedAt / HOUR_S) * HOUR_S === lastT;
  if (tf === '1d') return day === lastT;
  if (tf === '1w') return weekStart(day) === weekStart(lastT);
  return false;
}

/** 板の要約（[銘柄を足す]・銘柄のブロック。限月ごとの取引最終日・行使価格（昇順・重複なし）・ATM） */
export interface CmpOptBoard {
  /** 選んでいる限月（板の限月の Seg と同じ。無ければ先頭） */
  monthId: string;
  months: readonly { id: string; ltd: string; ks: readonly number[]; atmK: number | null }[];
}

/** 板の要約（板が無い・限月が 0 本なら null。NextApp が板・限月・ATM の基準で memo する = 吹き出しの props を保つ） */
export function cmpOptBoard(
  chain: Chain | null,
  monthId: string,
  basis: AtmBasis,
): CmpOptBoard | null {
  if (!chain || chain.months.length === 0) return null;
  const months = chain.months.map((m) => ({
    id: m.id,
    ltd: m.lastTradingDay,
    ks: [...new Set(m.rows.map((r) => r.k))].sort((a, b) => a - b),
    atmK: atmStrike(m, basis),
  }));
  const id = months.some((m) => m.id === monthId) ? monthId : (months[0]?.id ?? '');
  return { monthId: id, months };
}

/** 銘柄が板のどの限月・行使価格か（板に無い = 限月が無い・行使価格が無い・板が無いなら null） */
export function cmpOptOnBoard(
  board: CmpOptBoard | null,
  pick: { ltd: string; k: number },
): { month: CmpOptBoard['months'][number]; index: number } | null {
  const month = board?.months.find((m) => m.ltd === pick.ltd);
  if (!month) return null;
  const index = month.ks.indexOf(pick.k);
  return index < 0 ? null : { month, index };
}

/** [銘柄を足す] で試す順（選んでいる限月の ATM の call 値段 → put 値段 → call IV → put IV） */
const ADD_ORDER: readonly { type: OptionType; iv: boolean }[] = [
  { type: 'call', iv: false },
  { type: 'put', iv: false },
  { type: 'call', iv: true },
  { type: 'put', iv: true },
];

function addTarget(board: CmpOptBoard | null) {
  if (!board) return null;
  return board.months.find((m) => m.id === board.monthId) ?? board.months[0] ?? null;
}

/**
 * [銘柄を足す]: 選んでいる限月（無ければ先頭）の ATM で、ADD_ORDER のうち足せる（cmpCanAdd を通る）最初の組を末尾に足す。
 * 板が無い・ATM が決まらない・どれも足せないなら同じ参照
 */
export function cmpAddOpt(ps: readonly CmpPick[], board: CmpOptBoard | null): readonly CmpPick[] {
  const m = addTarget(board);
  if (!m || m.atmK === null) return ps;
  for (const o of ADD_ORDER) {
    const pick: CmpPick = o.iv
      ? { kind: 'opt', ltd: m.ltd, k: m.atmK, type: o.type, v: 'iv' }
      : { kind: 'opt', ltd: m.ltd, k: m.atmK, type: o.type };
    const next = addIfCan(ps, pick);
    if (next) return next;
  }
  return ps;
}

/** [銘柄を足す] が押せない理由（title。押せるなら null） */
export function cmpAddOptReason(ps: readonly CmpPick[], board: CmpOptBoard | null): string | null {
  const m = addTarget(board);
  if (!m) return '板がありません';
  if (m.atmK === null) return 'ATM が決まりません';
  return cmpAddOpt(ps, board) === ps
    ? 'これ以上重ねられません（3 本まで・単位は 2 種まで・同じ種類は 2 本まで）'
    : null;
}

/**
 * 銘柄の限月を替える変更（その限月の取引最終日と、同じ行使価格が無ければ最も近い行使価格。同じ距離なら小さい方）。
 * 限月が板に無い・行使価格が 0 本なら null
 */
export function cmpOptMonthPatch(
  board: CmpOptBoard | null,
  pick: { k: number },
  monthId: string,
): { ltd: string; k: number } | null {
  const m = board?.months.find((x) => x.id === monthId);
  if (!m || m.ks.length === 0) return null;
  let best = m.ks[0] as number;
  for (const k of m.ks) {
    const d = Math.abs(k - pick.k);
    const bd = Math.abs(best - pick.k);
    if (d < bd || (d === bd && k < best)) best = k;
  }
  return { ltd: m.ltd, k: best };
}

/** 行使価格を送ってから読むまでの待ち（ms。Stepper の連打で 1 回だけ読む） */
export const CMP_OPT_WAIT_MS = 400;

/**
 * 読むまでの残りの待ち（ms）。口の集合が変わった時刻 changedAt（ms。変わっていなければ null）から CMP_OPT_WAIT_MS 経つまで。
 * 0 ならすぐ読む
 */
export function cmpOptWaitMs(changedAt: number | null, now: number): number {
  if (changedAt === null) return 0;
  return Math.max(0, changedAt + CMP_OPT_WAIT_MS - now);
}

/**
 * メモリの上限を超えたときに追い出すキー（#441 レビュー N1）。古い順（keys の並び = 挿入順）に、今の口のキー（keep）を
 * 飛ばして選ぶ（今の口を追い出すと読み直す契機が無く「…」のまま止まるため）。今の口は最大 2 なので上限 8 は超えない
 */
export function cmpOptEvict(
  keys: readonly string[],
  keep: ReadonlySet<string>,
  max: number,
): string[] {
  const out: string[] = [];
  let over = keys.length - max;
  for (const k of keys) {
    if (over <= 0) break;
    if (keep.has(k)) continue;
    out.push(k);
    over--;
  }
  return out;
}

/** 読むキー（欲しいキーのうち、まだメモリに無く読み中でもないもの。並びは欲しい順） */
export function cmpOptToLoad(wanted: readonly string[], has: (key: string) => boolean): string[] {
  return wanted.filter((k, i) => !has(k) && wanted.indexOf(k) === i);
}
