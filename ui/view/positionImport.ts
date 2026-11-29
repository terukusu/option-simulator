/**
 * 建玉の一覧の画像から読み取った結果 → 確認表 → 新しい保有のタブ（#318・docs/design.md 14 章「画像から建玉を読み取る」。
 * 純関数。DOM・時計を読まない。時刻は板の evalTime / snapshotAt だけ）。
 *
 * - 確認表の 1 行 = 1 足の編集できる値（商品・限月・C/P・行使価格・売買・枚数・建値・建てた日）と、読み取りの時の印
 *   （読めない欄・年を補った）。行の判定（対象外・SQ 済み・IV 仮・欄のエラー）は今の値から rowView で毎回出す
 * - 入れる: 板の限月・板の行使価格の OP → 板の足（建値 = 読んだ値）／板の限月・板に無い行使価格 → 手入力の足（板の
 *   市場・その行使価格のスマイルの IV）／板に無い限月の OP → 手入力の足（SQ が最も近い板の限月の ATM IV。印「IV 仮」）／
 *   先物 → 先物の足（板に無い限月は 5.7 の扱い）。建てた日時 = 建てた日の 0:00 JST（#299 の openedAtOf の例外。
 *   取り込みだけ）。入れ先は必ず新しいタブ（openPositionInNewTab）。保有の印はチェックで（既定オン）
 * - 「IV 仮」「年を補った」「対象外」「SQ 済み」「読めない」は確認表だけの印（足の marks = 保存の形には足さない）
 * - 分割の約定（同じ銘柄の行が複数）はまとめない
 * - 約定明細（#403。画像の kind executions と CSV = ui/view/tradeCsv.ts）: 1 行 = 1 約定。同じ銘柄の新規と返済を先入れ
 *   先出しで突き合わせ（netRows）、残りのある新規の約定だけを 1 件 = 1 本の足にする（枚数 = 残り・建値と約定日時は
 *   その約定のまま）。建てた日時 = 約定日の 0:00 JST + 約定の時刻（分。無ければ 0:00）
 */

import {
  type AiStatus,
  boardOptionLeg,
  type Chain,
  type ChainMonth,
  futureLeg,
  manualOptionLeg,
  monthOf,
  type ReadKind,
  type ReadProduct,
  type ReadRow,
} from '../../data';
import { type AtmBasis, type Holidays, monthlyExpiry, type Side } from '../../model';
import { MAX_SAVED_LEGS } from '../persist';
import { type Action, activeHeld, QTY_MAX, type State, sameUiLeg, type UiLeg } from '../state';
import { aiErrorText, aiNeedsReload, statusErrorText } from './aiChat';
import { type NewTabUndo, newTabPlan } from './newTab';
import { TABS_FULL_TEXT } from './tabs';
import { NO_CHAIN_TEXT } from './topMenu';

// ---------------------------------------------------------------- 文

/**
 * 入口の名前（コマンドパレット・保有ポジションの一覧（⋯ の保有ポジション…）のボタン）。トップバーの ⋯ には足さない
 * （⋯ の行は 6 以下 = EPIC #281 終了条件 4。tests/ui/topMenu.test.ts）
 */
export const IMPORT_LABEL = '画像から建玉を読み取る…';
/** ダイアログの見出し */
export const IMPORT_TITLE = '画像から建玉を読み取る';
/** 約定明細の CSV の入口の名前（#403。コマンドパレット・保有ポジションの一覧のボタン。⋯ には足さない） */
export const CSV_IMPORT_LABEL = '約定明細の CSV から建玉を作る…';
/** 約定明細の CSV のダイアログの見出し */
export const CSV_IMPORT_TITLE = '約定明細の CSV から建玉を作る';
/** CSV を選ぶ段の注意（常に見える文。送らないこと・保存しないこと・決済の突き合わせ） */
export const CSV_NOTICE: readonly string[] = [
  'CSV はこの端末の中で読みます（AI にもサーバーにも送りません）。保存もしません（閉じたら捨てます）。',
  '返済の約定は、同じ銘柄の古い新規の約定から順に減らします（先入れ先出し）。残りのある新規の約定が 1 件ずつ足になります。',
];

/**
 * 送る前の注意（[画像を選ぶ] / [画像を足す] の横の 1 行。選ぶとすぐ送る = #406。確認の段・ダイアログにはしない =
 * docs/ui-guidelines.md P3。コストの注意は出さない = オーナー 2026-11-29。#406）
 */
export const IMPORT_NOTICE =
  '選んだ画像はすぐ Anthropic（Claude）に送って読み取ります。口座番号・氏名などは切り取ってから選んでください。simulator は保存しません。';

/** 建玉の一覧・約定明細でない画像（not_positions）の知らせ */
export const NOT_POSITIONS_TEXT =
  '建玉の一覧・約定明細として読めませんでした。証券会社の建玉の一覧（建玉照会）か約定明細の画面を選んでください';
/** 読み取りの途中の [中止] の後の文 */
export const ABORTED_TEXT = '中止しました';
/** 画像が大きすぎて作り直しても上限に収まらない */
export const TOO_LARGE_TEXT =
  '画像が大きすぎて送れません（品質を下げても 500 KB を超える）。端末で切り取ってから選んでください';
/** 復号する前に断った巨大な画像 */
export const HUGE_TEXT =
  '画像が大きすぎて開けません（30 MB・4,000 万画素まで）。端末で切り取るか縮めてから選んでください';
/** 画像として読めない */
export const NOT_IMAGE_TEXT =
  '画像として読めませんでした（PNG・JPEG・WebP の画像を選んでください）';
/** 読み取り中の文 */
export const READING_TEXT = '読み取り中…（10〜30 秒ほど）';

export const PRODUCT_LABELS: Readonly<Record<ReadProduct, string>> = {
  op_large: 'ラージ OP',
  fut_large: 'ラージ先物',
  fut_mini: 'ミニ先物',
  fut_micro: 'マイクロ先物',
  unknown: '対象外',
};
export const PRODUCT_ORDER: readonly ReadProduct[] = [
  'op_large',
  'fut_large',
  'fut_mini',
  'fut_micro',
  'unknown',
];

/** [新しいタブに入れる] の [元に戻す] ができないときの文 */
export const IMPORT_NEW_TAB_UNDO_TEXT = {
  edited:
    '取り込んだタブを編集した（または保有の印を外した）ので戻しません（タブは × で閉じられます）',
  gone: '取り込んだタブはもう閉じています',
} as const;

/** 確認表だけの印 */
export const MARK_TEXT = {
  unreadable: '読めない',
  yearFilled: '年を補った',
  ivProvisional: 'IV 仮',
  unknown: '対象外',
  sqDone: 'SQ 済み',
  close: '返済',
  closed: '決済済み',
  /** 前の画像の入れる行と全部の欄が同じ（スクロールして撮った重なりの目印。#406） */
  dup: '前の画像と同じ',
  /** 足し先の作業中のタブの足と同じ（建玉の一覧。#406） */
  inTab: 'このタブにある',
} as const;

/** 行の出どころの画像の印「画像 2」（画像が 2 枚以上のとき。#406） */
export const imageTagText = (n: number): string => `画像 ${n}`;
/** 返済で足し先のタブの足を減らした枚数の印（#406） */
export const fromTabText = (n: number): string => `タブの足から ${n} 枚`;

/** 入れ先（#406）: 新しいタブ（既定）/ 作業中のタブに足す */
export type ImportTarget = 'new_tab' | 'current';

/** 足の本数が保存の上限（MAX_SAVED_LEGS）を超えるときの理由 */
export const legsOverText = (n: number): string =>
  `足にする約定が ${n} 件で、1 つのタブの上限 ${MAX_SAVED_LEGS} 本を超えています（期間を分けるか、行を外してください）`;

/** 一部を決済した新規の約定の印「残り 1 / 3 枚」 */
export const remainingText = (remaining: number, qty: number): string =>
  `残り ${remaining} / ${qty} 枚`;
/** 相手の新規が明細に無い返済の印「相手なし 2 枚」 */
export const unmatchedText = (n: number): string => `相手なし ${n} 枚`;

/** 読み取りの失敗の文（中継の code・画面の code） */
export function readErrorText(code: string, remainingUsd: number | null = null): string {
  switch (code) {
    case 'too_large':
    case 'bad_request':
      return '画像を受け付けられませんでした（大きさ・形式）。端末で切り取ってから選び直してください';
    case 'bad_result':
    case 'no_result':
    case 'upstream_bad_request':
    case 'upstream_incomplete':
      return '読み取れませんでした。建玉の一覧の画像か確かめて、[読み直す] を押してください';
    case 'timeout':
      return '時間内（50 秒）に読み取れませんでした。[読み直す] を押してください';
    case 'aborted':
      return ABORTED_TEXT;
    default:
      return aiErrorText(code, remainingUsd);
  }
}

/** 約定明細の CSV の入口が押せない理由（押せるなら null。AI の状態に依らない = 送らないので） */
export function csvEntryBlocked(hasChain: boolean): string | null {
  return hasChain ? null : NO_CHAIN_TEXT;
}

/** 読み取りの失敗の知らせに [ページを読み直す] を出すか（#341: session_expired だけ。文が readErrorText で指す） */
export function readReload(code: string): boolean {
  return aiNeedsReload(code);
}

// ---------------------------------------------------------------- 押せる / 押せない

/**
 * 入口（⋯・パレット・保有ポジションの一覧）が押せない理由（押せるなら null）。AI の状態をまだ読んでいなければ
 * 押せる扱い（ダイアログが読んで判定する）
 */
export function importEntryBlocked(hasChain: boolean, status: AiStatusLike): string | null {
  if (!hasChain) return NO_CHAIN_TEXT;
  if (status === null || 'error' in status) return null;
  return statusBlocked(status);
}

type AiStatusLike = AiStatus | null | { error: string };

function statusBlocked(st: AiStatus): string | null {
  if (!st.enabled) return 'AI は無効です（管理者の設定）';
  if (st.counted && st.remaining_usd !== null && st.remaining_usd <= 0) {
    return '今日の上限に達しました（日付が変わると戻ります）';
  }
  return null;
}

/** 画像を選べない（送れない）理由（押せるなら null。#406 で [読み取る] は無くなり、hasImage: true・reading: false で [画像を選ぶ] の判定に使う） */
export function readBlocked(o: {
  hasChain: boolean;
  status: AiStatusLike;
  hasImage: boolean;
  reading: boolean;
}): string | null {
  if (!o.hasChain) return '板がありません（板を読んでから）';
  const st = o.status;
  if (st === null) return 'AI の状態を読んでいます…';
  if ('error' in st) return statusErrorText(st.error);
  const blocked = statusBlocked(st);
  if (blocked) return blocked;
  if (o.reading) return '読み取り中です';
  if (!o.hasImage) return '画像を選んでください';
  return null;
}

/**
 * 画像を選べない理由（readBlocked）に [ページを読み直す] を出すか（#341）: 理由が AI の状態の失敗で、
 * その code が session_expired のときだけ（板が無いときは板の理由が先）
 */
export function readBlockedReload(o: { hasChain: boolean; status: AiStatusLike }): boolean {
  const st = o.status;
  return o.hasChain && st !== null && 'error' in st && readReload(st.error);
}

// ---------------------------------------------------------------- 行

export type ImportField =
  | 'trade'
  | 'product'
  | 'expiry'
  | 'type'
  | 'k'
  | 'side'
  | 'qty'
  | 'entry'
  | 'openedOn'
  | 'openedTime';

/** 確認表の行の出どころ: 建玉の一覧（1 行 = 1 建玉）・約定明細（1 行 = 1 約定。#403） */
export type ImportSource = 'positions' | 'executions';

export interface ImportRow {
  /** 行の番号（1 から。確認表のキーと理由の文。画像を足しても通し・外しても振り直さない） */
  key: number;
  source: ImportSource;
  /** 出どころの画像の番号（1 から。#406。CSV は null） */
  image: number | null;
  /** 約定明細の新規 / 返済（建玉の一覧は null） */
  trade: 'open' | 'close' | null;
  product: ReadProduct;
  /** YYYY-MM */
  expiry: string | null;
  type: 'C' | 'P' | null;
  k: number | null;
  side: Side | null;
  qty: number | null;
  entry: number | null;
  /** YYYY-MM-DD */
  openedOn: string | null;
  /** HH:MM（建てた時刻・約定の時刻。無ければ建てた日の 0:00） */
  openedTime: string | null;
  /** [外す] で false（対象外・SQ 済みの行は true でも入れない） */
  include: boolean;
  /** 読み取りで null だった欄（印「読めない」。利用者が埋めても残す = どこを直したか分かる） */
  unreadable: readonly ImportField[];
  /** 限月の年を板の日付から補った（印「年を補った」） */
  yearFilled: boolean;
}

const JST_MS = 9 * 3_600_000;
const YM = /^(\d{4})-(\d{2})$/;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const HM = /^(\d{2}):(\d{2})$/;

const pad2 = (n: number) => String(n).padStart(2, '0');
const isOption = (p: ReadProduct) => p === 'op_large';
const isFuture = (p: ReadProduct): p is 'fut_large' | 'fut_mini' | 'fut_micro' =>
  p === 'fut_large' || p === 'fut_mini' || p === 'fut_micro';

/** 建てた日（YYYY-MM-DD）の 0:00 JST（epoch ミリ秒）。暦に無い日・形の違いは null */
export function openedAtOfDay(day: string): number | null {
  const m = YMD.exec(day);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const utc = Date.UTC(y, mo - 1, d);
  const back = new Date(utc);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d)
    return null;
  return utc - JST_MS;
}

/**
 * 建てた日（YYYY-MM-DD）+ 時刻（HH:MM。null なら 0:00）の JST（epoch ミリ秒。秒は持たない）。日・時刻の形の違いは null
 */
export function openedAtOf(day: string, time: string | null): number | null {
  const d0 = openedAtOfDay(day);
  if (d0 === null) return null;
  if (time === null) return d0;
  const m = HM.exec(time);
  const h = m ? Number(m[1]) : Number.NaN;
  const mi = m ? Number(m[2]) : Number.NaN;
  if (!(h >= 0 && h <= 23 && mi >= 0 && mi <= 59)) return null;
  return d0 + (h * 60 + mi) * 60_000;
}

/** 限月の SQ 時刻（板の限月なら板の SQ、無ければ暦から）。形の違いは null */
function sqTimeOf(chain: Chain, expiry: string, holidays: Holidays): number | null {
  const m = monthOf(chain, expiry);
  if (m) return m.sqTime;
  if (expiry === chain.future.id) return chain.future.sqTime;
  const ym = YM.exec(expiry);
  const month = ym ? Number(ym[2]) : Number.NaN;
  if (!ym || !(month >= 1 && month <= 12)) return null;
  return monthlyExpiry(Number(ym[1]), month, holidays).sqTime;
}

/** 年の無い限月: 板の評価時刻より後に SQ が来る最も近い同じ月（板の日付の年か翌年） */
export function fillYear(month: number, chain: Chain, holidays: Holidays): string {
  const y0 = new Date(chain.evalTime + JST_MS).getUTCFullYear();
  for (const y of [y0 - 1, y0, y0 + 1]) {
    const id = `${y}-${pad2(month)}`;
    const sq = sqTimeOf(chain, id, holidays);
    if (sq !== null && sq > chain.evalTime) return id;
  }
  return `${y0 + 1}-${pad2(month)}`;
}

/**
 * 読み取りの結果（画像の kind・CSV の行）→ 確認表の行（年なしは補う。対象外・SQ 済みは include を外す）。
 * executions は 1 行 = 1 約定（新規 / 返済が読めなければ印「読めない」）、positions は新規 / 返済を持たない
 */
export function initialRows(
  result: { kind: ReadKind; rows: readonly ReadRow[] },
  chain: Chain,
  holidays: Holidays,
  /** keyFrom = 最初の行の番号（画像を足すとき前の続き。#406）、image = 出どころの画像の番号 */
  opts: { keyFrom?: number; image?: number | null } = {},
): ImportRow[] {
  const keyFrom = opts.keyFrom ?? 1;
  const image = opts.image ?? null;
  const source: ImportSource = result.kind === 'executions' ? 'executions' : 'positions';
  return result.rows.map((r, i) => {
    const unreadable: ImportField[] = [];
    const trade = source === 'executions' ? r.trade : null;
    if (source === 'executions' && trade === null) unreadable.push('trade');
    let expiry: string | null = null;
    let yearFilled = false;
    if (r.expiry_month === null) unreadable.push('expiry');
    else if (r.expiry_year === null) {
      expiry = fillYear(r.expiry_month, chain, holidays);
      yearFilled = true;
    } else expiry = `${r.expiry_year}-${pad2(r.expiry_month)}`;
    const opt = isOption(r.product);
    if (opt && r.type === null) unreadable.push('type');
    if (opt && r.strike === null) unreadable.push('k');
    if (r.side === null) unreadable.push('side');
    if (r.qty === null) unreadable.push('qty');
    if (r.price === null) unreadable.push('entry');
    if (r.opened_on === null) unreadable.push('openedOn');
    const row: ImportRow = {
      key: keyFrom + i,
      source,
      image,
      trade,
      product: r.product,
      expiry,
      type: opt ? r.type : null,
      k: opt ? r.strike : null,
      side: r.side,
      qty: r.qty,
      entry: r.price,
      openedOn: r.opened_on,
      openedTime: r.opened_time,
      include: true,
      unreadable,
      yearFilled,
    };
    row.include = rowView(row, chain, holidays).excluded === null;
    return row;
  });
}

export interface RowError {
  field: ImportField;
  reason: string;
}

export interface RowView {
  excluded: 'unknown' | 'sq_done' | null;
  /** 板に無い限月の OP（IV の初期値が最も近い限月の ATM IV） */
  ivProvisional: boolean;
  errors: RowError[];
}

/** 今の値から行の判定（対象外・SQ 済み・IV 仮・欄のエラー）。入れない行（外した・対象外・SQ 済み）はエラーを出さない */
export function rowView(row: ImportRow, chain: Chain, holidays: Holidays): RowView {
  if (row.product === 'unknown') return { excluded: 'unknown', ivProvisional: false, errors: [] };
  const sq = row.expiry !== null ? sqTimeOf(chain, row.expiry, holidays) : null;
  if (sq !== null && sq <= chain.evalTime) {
    return { excluded: 'sq_done', ivProvisional: false, errors: [] };
  }
  const opt = isOption(row.product);
  const ivProvisional = opt && row.expiry !== null && sq !== null && !monthOf(chain, row.expiry);
  if (!row.include) return { excluded: null, ivProvisional, errors: [] };
  const errors: RowError[] = [];
  const exec = row.source === 'executions';
  if (exec && row.trade === null)
    errors.push({ field: 'trade', reason: '区分（新規 / 返済）が空' });
  if (row.expiry === null) errors.push({ field: 'expiry', reason: '限月が空' });
  else if (sq === null) errors.push({ field: 'expiry', reason: '限月の形（YYYY-MM）' });
  if (opt) {
    if (row.type === null) errors.push({ field: 'type', reason: 'C / P が空' });
    if (row.k === null) errors.push({ field: 'k', reason: '行使価格が空' });
    else if (!(Number.isFinite(row.k) && row.k > 0)) {
      errors.push({ field: 'k', reason: '行使価格は正の数' });
    }
  }
  if (row.side === null) errors.push({ field: 'side', reason: '売買が空' });
  if (row.qty === null) errors.push({ field: 'qty', reason: '枚数が空' });
  else if (!(Number.isInteger(row.qty) && row.qty >= 1 && row.qty <= QTY_MAX)) {
    errors.push({ field: 'qty', reason: `枚数は 1〜${QTY_MAX.toLocaleString('en-US')} の整数` });
  }
  // 返済の約定は足にならないので単価を見ない
  if (exec && row.trade === 'close') {
    // 何もしない
  } else if (row.entry === null)
    errors.push({ field: 'entry', reason: exec ? '単価が空' : '建値が空' });
  else if (!(Number.isFinite(row.entry) && row.entry >= 0)) {
    errors.push({ field: 'entry', reason: exec ? '単価は 0 以上' : '建値は 0 以上' });
  }
  const dayName = exec ? '約定日' : '建てた日';
  if (row.openedOn === null) errors.push({ field: 'openedOn', reason: `${dayName}が空` });
  else {
    // 日の 0:00 で比べる（同じ日の板より後の時刻は入れられる = 今の板で入れた足と同じ扱い。#299）
    const at = openedAtOfDay(row.openedOn);
    if (at === null) errors.push({ field: 'openedOn', reason: `${dayName}の形（YYYY-MM-DD）` });
    else if (at > chain.snapshotAt) {
      errors.push({ field: 'openedOn', reason: `${dayName}が今の板より後` });
    }
  }
  if (row.openedTime !== null && openedAtOf('2000-01-01', row.openedTime) === null) {
    errors.push({ field: 'openedTime', reason: '時刻の形（HH:MM）' });
  }
  if (ivProvisional && row.expiry !== null && nearestAtmIv(chain, sq as number) === null) {
    errors.push({ field: 'expiry', reason: 'IV の初期値を決められない（板にスマイルが無い）' });
  }
  return { excluded: null, ivProvisional, errors };
}

/** その限月の ATM の IV（小数。スマイルと ATM が無ければ null） */
function atmIv(m: ChainMonth, basis: AtmBasis): number | null {
  const smile = m.smile?.smile;
  if (!smile || !(Number.isFinite(m.F) && m.F > 0)) return null;
  const k = m.atm[basis].pick?.k ?? m.F;
  const v = smile.sigma(Math.log(k / m.F));
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** SQ が最も近い板の限月の ATM IV（板に無い限月の手入力の IV の初期値） */
function nearestAtmIv(chain: Chain, sq: number, basis: AtmBasis = 'B'): number | null {
  let best: { d: number; iv: number } | null = null;
  for (const m of chain.months) {
    const iv = atmIv(m, basis);
    if (iv === null) continue;
    const d = Math.abs(m.sqTime - sq);
    if (!best || d < best.d) best = { d, iv };
  }
  return best?.iv ?? null;
}

/** 板の限月で板に無い行使価格の IV（その行使価格のスマイル。無ければ ATM IV） */
function strikeIv(m: ChainMonth, k: number, basis: AtmBasis): number | null {
  const smile = m.smile?.smile;
  if (smile && Number.isFinite(m.F) && m.F > 0) {
    const v = smile.sigma(Math.log(k / m.F));
    if (Number.isFinite(v) && v > 0) return v;
  }
  return atmIv(m, basis);
}

/** 行を直す（利用者の入力。印「読めない」「年を補った」は残す。限月を直したら年の補いは消す） */
export function editRow(
  row: ImportRow,
  patch: Partial<Omit<ImportRow, 'key' | 'unreadable' | 'source' | 'image'>>,
): ImportRow {
  const next = { ...row, ...patch };
  if (patch.expiry !== undefined && patch.expiry !== row.expiry) next.yearFilled = false;
  if (patch.product !== undefined && !isOption(patch.product)) {
    next.type = null;
    next.k = null;
  }
  return next;
}

// ---------------------------------------------------------------- 約定の突き合わせ（#403）

/** 約定明細の行の突き合わせの結果 */
export interface NetInfo {
  /** 返済で減った枚数（新規の約定） */
  closed: number;
  /** 足にする残りの枚数（新規 = 約定の枚数 − closed、返済 = 0） */
  remaining: number;
  /** 相手の新規が明細にも足し先のタブにも無かった枚数（返済の約定） */
  unmatched: number;
  /** 返済で足し先のタブの足を減らした枚数（返済の約定。入れ先が作業中のタブのときだけ・1 枚以上のときだけ持つ。#406） */
  fromTab?: number;
}

/** 突き合わせの結果（rows = 行の番号ごと、tab = 足し先のタブの足の index ごとに返済で減る枚数。#406） */
export interface NetResult {
  rows: Map<number, NetInfo>;
  tab: number[];
}

const contractKey = (r: ImportRow): string =>
  isFuture(r.product) ? `${r.product}|${r.expiry}` : `${r.product}|${r.expiry}|${r.type}|${r.k}`;

/** タブの足の銘柄のキー（contractKey と同じ形） */
const legKey = (l: UiLeg['leg']): string =>
  l.kind === 'future'
    ? `${l.product}|${l.contract}`
    : `${l.product}|${l.expiry}|${l.type === 'call' ? 'C' : 'P'}|${l.strike}`;

/**
 * 約定明細の新規と返済の突き合わせ（先入れ先出し）。入れる・対象外でない・エラーの無い約定明細の行だけが入る
 * （外した行・エラーの行は Map に無い）。(約定日時, 新規が先, 行の番号) の順に見て（時刻の無い行は同じ日の前の行の時刻を
 * 引き継ぐ = 同じ日の中で行の順）、返済は反対の売買・同じ銘柄
 * （商品・限月・C/P・行使価格）の、それまでの新規を古い順に減らす。減らしきれない分は unmatched
 */
export function netRows(
  rows: readonly ImportRow[],
  chain: Chain,
  holidays: Holidays,
): Map<number, NetInfo> {
  return netWithTab(rows, chain, holidays, []).rows;
}

/**
 * netRows に足し先のタブの足を新規として入れる（#406。入れ先が作業中のタブのとき）。タブの足の建てた日時は openedAt
 * （無い足は最も古い扱い）。同じ日時なら新規が先・タブの足が先・行の番号の順。返済は明細の新規とタブの足を合わせて古い順に減らす
 */
export function netWithTab(
  rows: readonly ImportRow[],
  chain: Chain,
  holidays: Holidays,
  tabLegs: readonly UiLeg[],
): NetResult {
  const out = new Map<number, NetInfo>();
  const live: { row: ImportRow; at: number }[] = [];
  for (const row of rows) {
    if (row.source !== 'executions' || !row.include) continue;
    const v = rowView(row, chain, holidays);
    if (v.excluded !== null || v.errors.length > 0) continue;
    const at = openedAtOf(row.openedOn as string, row.openedTime) as number;
    live.push({ row, at });
    out.set(row.key, {
      closed: 0,
      remaining: row.trade === 'open' ? (row.qty as number) : 0,
      unmatched: 0,
    });
  }
  // 時刻の無い行は、同じ日の前の行（行の番号の順・時刻あり）の時刻を引き継ぐ = 同じ日の中で行の順を保つ
  const lastAt = new Map<string, number>();
  for (const l of [...live].sort((a, b) => a.row.key - b.row.key)) {
    const d = l.row.openedOn as string;
    if (l.row.openedTime !== null) lastAt.set(d, l.at);
    else l.at = lastAt.get(d) ?? l.at;
  }
  const tab = tabLegs.map(() => 0);
  if (live.length === 0) return { rows: out, tab };
  type Slot = { left: number; take: (n: number) => void; tab: boolean };
  type Ev =
    | { at: number; rank: 0 | 1; src: 0 | 1; ord: number; open: Slot; id: string }
    | { at: number; rank: 1; src: 1; ord: number; close: ImportRow };
  const evs: Ev[] = [];
  tabLegs.forEach((l, i) => {
    const slot: Slot = {
      left: l.leg.qty,
      take: (n) => {
        tab[i] = (tab[i] ?? 0) + n;
      },
      tab: true,
    };
    const at = l.leg.openedAt ?? Number.NEGATIVE_INFINITY;
    evs.push({ at, rank: 0, src: 0, ord: i, open: slot, id: `${legKey(l.leg)}|${l.leg.side}` });
  });
  for (const { row, at } of live) {
    if (row.trade === 'open') {
      const n = out.get(row.key) as NetInfo;
      const slot: Slot = {
        left: row.qty as number,
        take: (k) => {
          n.remaining -= k;
          n.closed += k;
        },
        tab: false,
      };
      evs.push({
        at,
        rank: 0,
        src: 1,
        ord: row.key,
        open: slot,
        id: `${contractKey(row)}|${row.side}`,
      });
    } else evs.push({ at, rank: 1, src: 1, ord: row.key, close: row });
  }
  const cmp = (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0);
  evs.sort((a, b) => cmp(a.at, b.at) || a.rank - b.rank || a.src - b.src || a.ord - b.ord);
  const opens = new Map<string, Slot[]>();
  for (const e of evs) {
    if ('open' in e) {
      const q = opens.get(e.id);
      if (q) q.push(e.open);
      else opens.set(e.id, [e.open]);
      continue;
    }
    const row = e.close;
    let left = row.qty as number;
    let fromTab = 0;
    for (const s of opens.get(`${contractKey(row)}|${row.side === 'buy' ? 'sell' : 'buy'}`) ?? []) {
      if (left === 0) break;
      const take = Math.min(s.left, left);
      if (take === 0) continue;
      s.left -= take;
      s.take(take);
      if (s.tab) fromTab += take;
      left -= take;
    }
    const n = out.get(row.key) as NetInfo;
    n.unmatched = left;
    if (fromTab > 0) n.fromTab = fromTab;
  }
  return { rows: out, tab };
}

/**
 * 約定明細の確認表で既定で隠す行（「決済済み・返済の行も出す」がオフのとき）: 欄のエラーが無く、対象外・SQ 済み・
 * 返済・決済済み（残り 0）の行。エラーの行・利用者が外した行・相手なしの返済は隠さない
 */
export function hiddenRow(row: ImportRow, view: RowView, net: NetInfo | undefined): boolean {
  if (row.source !== 'executions' || view.errors.length > 0) return false;
  if (view.excluded !== null) return true;
  if (!row.include) return false;
  // 相手なしの返済は隠さない（明細の期間外の玉のほか、売買・銘柄の読み違いでも起きる = 確かめる行）
  if (net !== undefined && net.unmatched > 0) return false;
  return row.trade === 'close' || (net !== undefined && net.remaining === 0);
}

// ---------------------------------------------------------------- 複数枚の画像・足し先のタブ（#406）

const rowSig = (r: ImportRow): string =>
  [
    r.source,
    r.trade,
    r.product,
    r.expiry,
    r.type,
    r.k,
    r.side,
    r.qty,
    r.entry,
    r.openedOn,
    r.openedTime,
  ].join('|');

/**
 * 印「前の画像と同じ」の行の番号: 番号の小さい画像の **入れる** 行と全部の欄が同じ行（同じ画像の中の同じ行には付けない
 * = 分割の約定・同じ建玉を壊さない。勝手には外さない）。画像の無い行（CSV）は見ない
 */
export function dupKeys(rows: readonly ImportRow[]): Set<number> {
  const firstImage = new Map<string, number>();
  for (const r of rows) {
    if (r.image === null || !r.include) continue;
    const s = rowSig(r);
    const cur = firstImage.get(s);
    if (cur === undefined || r.image < cur) firstImage.set(s, r.image);
  }
  const out = new Set<number>();
  for (const r of rows) {
    if (r.image === null) continue;
    const f = firstImage.get(rowSig(r));
    if (f !== undefined && f < r.image) out.add(r.key);
  }
  return out;
}

/**
 * 印「このタブにある」の行の番号（建玉の一覧の行で、足し先のタブの足と商品・限月・C/P・行使価格・売買・枚数・建値・
 * 建てた日時が同じ。勝手には外さない）
 */
export function tabSameKeys(rows: readonly ImportRow[], tabLegs: readonly UiLeg[]): Set<number> {
  const sigs = new Set(
    tabLegs.map(({ leg: l }) => [legKey(l), l.side, l.qty, l.entry, l.openedAt ?? null].join('|')),
  );
  const out = new Set<number>();
  for (const r of rows) {
    if (r.source !== 'positions' || r.openedOn === null) continue;
    const at = openedAtOf(r.openedOn, r.openedTime);
    const key = isFuture(r.product)
      ? `${r.product}|${r.expiry}`
      : `${r.product}|${r.expiry}|${r.type}|${r.k}`;
    if (sigs.has([key, r.side, r.qty, r.entry, at].join('|'))) out.add(r.key);
  }
  return out;
}

/** 建玉の一覧と約定明細が混ざったときの理由（先頭の行の種類と違う行の画像の番号を出す。混ざっていなければ null） */
export function mixedReason(rows: readonly ImportRow[]): string | null {
  const first = rows[0]?.source;
  const other = [...new Set(rows.filter((r) => r.source !== first).map((r) => r.image ?? 0))].sort(
    (a, b) => a - b,
  );
  if (other.length === 0) return null;
  return `建玉の一覧と約定明細が混ざっています（${other.map((n) => `画像 ${n}`).join('・')} を外してください）`;
}

/** 足した後のタブの足が保存の上限を超えるときの理由 */
export const tabLegsOverText = (n: number): string =>
  `足した後のタブの足が ${n} 本で、1 つのタブの上限 ${MAX_SAVED_LEGS} 本を超えています（行を外すか、新しいタブに入れてください）`;

// ---------------------------------------------------------------- 入れる

/** 作業中のタブに足したときの [元に戻す] の控え（#406） */
export interface AppendUndo {
  tab: number;
  /** 足す前の足（返済で減らす前） */
  before: UiLeg[];
  /** 足した後の足 */
  after: UiLeg[];
  /** 足したときに保有の印を付けた（[元に戻す] で外す） */
  heldSet: boolean;
}

export type ImportUndo =
  | { target: 'new_tab'; newTab: NewTabUndo }
  | { target: 'current'; append: AppendUndo };

export interface ImportPlanOk {
  ok: true;
  target: ImportTarget;
  /** 主の action（新しいタブ = openPositionInNewTab、作業中のタブ = replaceLegs） */
  action: Action;
  /** 順に dispatch する action（作業中のタブで印を付けるなら replaceLegs + setTabHeld） */
  actions: Action[];
  undo: ImportUndo;
  legs: UiLeg[];
  /** 確認表の行の番号ごとの印「IV 仮」（入れた行だけ） */
  ivProvisional: number[];
  text: string;
  /** IV 仮の行があったときの知らせ（足の詳細で IV を確かめる。無ければ null） */
  ivNote: string | null;
}

export type ImportPlan = ImportPlanOk | { ok: false; reasons: string[] };

/** [元に戻す] ができないときの文（作業中のタブに足した。#406） */
export const IMPORT_APPEND_UNDO_TEXT = {
  edited: '足したタブを編集した（または切り替えた）ので戻しません',
  gone: '足したタブはもう閉じています',
} as const;

function buildLeg(
  row: ImportRow,
  chain: Chain,
  holidays: Holidays,
  basis: AtmBasis,
): Omit<UiLeg, 'id'> {
  const expiry = row.expiry as string;
  const side = row.side as Side;
  const qty = row.qty as number;
  const entry = row.entry as number;
  const openedAt = openedAtOf(row.openedOn as string, row.openedTime) as number;
  if (isFuture(row.product)) {
    const built = futureLeg(
      chain,
      { product: row.product, contract: expiry, side, qty, entry },
      holidays,
    );
    return {
      leg: { ...built.leg, openedAt },
      marks: built.marks,
      futureMarket: { contract: built.leg.contract, market: built.market },
    };
  }
  const type = row.type === 'C' ? 'call' : 'put';
  const k = row.k as number;
  const m = monthOf(chain, expiry);
  if (m?.rows.some((r) => r.k === k)) {
    const built = boardOptionLeg(chain, { expiry, k, type, side, qty, entry });
    return { leg: { ...built.leg, openedAt }, marks: built.marks };
  }
  const sq = sqTimeOf(chain, expiry, holidays) as number;
  const iv = m ? strikeIv(m, k, basis) : nearestAtmIv(chain, sq, basis);
  const built = manualOptionLeg(
    chain,
    { product: 'op_large', expiry, type, k, side, qty, entry, iv: iv as number },
    holidays,
  );
  const leg: Omit<UiLeg, 'id'> = { leg: { ...built.leg, openedAt }, marks: built.marks };
  if (built.marks.includes('no_board')) leg.optionMarket = { expiry, market: built.market };
  return leg;
}

/**
 * 入れる action と [元に戻す] の控え（押せないなら理由）。入れる行が 0・エラーの行あり・種類が混ざった・タブが上限・
 * 足した後が 200 本超 → ok: false。held = 「保有の印を付ける」。target（#406）= 新しいタブ（既定）/ 作業中のタブに足す
 * （replaceLegs。約定明細の返済は作業中のタブの足も先入れ先出しで減らし、0 枚の足は外す）
 */
export function importPlan(
  rows: readonly ImportRow[],
  chain: Chain,
  holidays: Holidays,
  state: State,
  held: boolean,
  basis: AtmBasis = 'B',
  target: ImportTarget = 'new_tab',
): ImportPlan {
  const mixed = mixedReason(rows);
  if (mixed) return { ok: false, reasons: [mixed] };
  const reasons: string[] = [];
  const take: ImportRow[] = [];
  const iv: number[] = [];
  const exec = rows.some((r) => r.source === 'executions');
  const tabLegs = target === 'current' ? state.legs : [];
  const net = exec ? netWithTab(rows, chain, holidays, tabLegs) : null;
  for (const row of rows) {
    const v = rowView(row, chain, holidays);
    if (v.excluded !== null || !row.include) continue;
    if (v.errors.length) {
      reasons.push(`${row.key} 行目: ${v.errors.map((e) => e.reason).join('・')}`);
      continue;
    }
    if (row.source === 'executions') {
      // 残りのある新規の約定だけ（枚数 = 残り）。返済・決済済みは足にしない
      const n = net?.rows.get(row.key);
      if (row.trade !== 'open' || !n || n.remaining === 0) continue;
      take.push({ ...row, qty: n.remaining });
    } else take.push(row);
    if (v.ivProvisional) iv.push(row.key);
  }
  const reduced = net ? net.tab.filter((n) => n > 0).length : 0;
  if (take.length === 0 && reasons.length === 0 && reduced === 0)
    reasons.push(exec ? '残りのある新規の約定がありません' : '入れる行がありません');
  if (reasons.length) return { ok: false, reasons };
  // 保存の読み取りの上限（ui/persist.ts の MAX_SAVED_LEGS）を超えるタブは再読み込みで捨てられるので入れない
  if (target === 'new_tab' && take.length > MAX_SAVED_LEGS)
    return { ok: false, reasons: [legsOverText(take.length)] };
  let built: Omit<UiLeg, 'id'>[];
  try {
    built = take.map((r) => buildLeg(r, chain, holidays, basis));
  } catch (e) {
    return { ok: false, reasons: [e instanceof Error ? e.message : String(e)] };
  }
  const ivNote = ivProvisionalNote(iv);
  if (target === 'current') {
    const before = state.legs.slice();
    const kept = before.flatMap((l, i) => {
      const c = net?.tab[i] ?? 0;
      if (c === 0) return [l];
      const q = l.leg.qty - c;
      return q > 0 ? [{ ...l, leg: { ...l.leg, qty: q } }] : [];
    });
    const legs = built.map((l, i) => ({ ...l, id: state.nextId + i }));
    const after = [...kept, ...legs];
    if (after.length > MAX_SAVED_LEGS)
      return { ok: false, reasons: [tabLegsOverText(after.length)] };
    const tab = state.activeTab;
    const heldSet = held && !activeHeld(state) && after.length > 0;
    const action: Action = { type: 'replaceLegs', legs: after, expect: before, tab };
    const name = state.tabs.find((t) => t.id === tab)?.name ?? '';
    const parts: string[] = [];
    if (legs.length > 0) parts.push(`建玉 ${legs.length} 本をタブ ${name} に足した`);
    if (reduced > 0)
      parts.push(`${legs.length > 0 ? '' : `タブ ${name} の`}返済で足 ${reduced} 本を減らした`);
    return {
      ok: true,
      target,
      action,
      actions: heldSet ? [action, { type: 'setTabHeld', held: true }] : [action],
      undo: { target, append: { tab, before, after, heldSet } },
      legs,
      ivProvisional: iv,
      text: parts.join('・'),
      ivNote,
    };
  }
  const legs = built.map((l, i) => ({ ...l, id: i + 1 }));
  const plan = newTabPlan(state, legs, held);
  if (!plan) return { ok: false, reasons: [TABS_FULL_TEXT] };
  return {
    ok: true,
    target,
    action: plan.action,
    actions: [plan.action],
    undo: { target, newTab: plan.undo },
    legs,
    ivProvisional: iv,
    text: `建玉 ${legs.length} 本を新しいタブに入れた`,
    ivNote,
  };
}

/**
 * 作業中のタブに足した [元に戻す]（#406）: 作業中のタブが同じで、足が足したときのまま（sameUiLeg・同じ並び）なら逆向きの
 * replaceLegs（印を付けたなら外す）。違えば edited（利用者の操作を黙って捨てない）、タブが無ければ gone
 */
export function appendUndoActions(s: State, u: AppendUndo): Action[] | 'edited' | 'gone' {
  if (!s.tabs.some((t) => t.id === u.tab)) return 'gone';
  if (s.activeTab !== u.tab) return 'edited';
  if (s.legs.length !== u.after.length || s.legs.some((l, i) => !sameUiLeg(l, u.after[i] as UiLeg)))
    return 'edited';
  const out: Action[] = [{ type: 'replaceLegs', legs: u.before, expect: u.after, tab: u.tab }];
  if (u.heldSet && activeHeld(s)) out.push({ type: 'setTabHeld', held: false });
  return out;
}

/**
 * IV 仮の行の知らせ（入れた後。足の印には残らないので、どの行の IV を確かめるかをここで示す）。無ければ null
 */
export function ivProvisionalNote(keys: readonly number[]): string | null {
  if (keys.length === 0) return null;
  return `IV 仮の行があります（${keys.map((k) => `${k} 行目`).join('・')}。板に無い限月で、最も近い限月の ATM IV を仮に入れた）。足の詳細で IV を確かめてください`;
}
