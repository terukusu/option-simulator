/**
 * 板が無いときの市場（F・評価時刻。#411。設計 docs/design.md 5.7「板が無いとき」）の画面側の表示モデル（純関数。DOM・時計を
 * 読まない。今の時刻は部品が渡す）。
 *
 * - 手入力のダイアログの [F] [評価時刻] の欄の解析（parseManualMarket）と初期値の文（defaultEvalTimeText）
 * - 手入力の OP の確認の 1 行（SQ 日・残存日数・逆算した / 入れた IV。optionPreview）
 * - 市場ピル・設定の前提に出す文（manualPillValues・manualAssumptions）
 * - 板が無いときの JSCC の入力（evalJscc。JSCC を読まず格子の概算 + 理由「板が無い」）
 */

import {
  type Calendar,
  type Chain,
  DEFAULT_RATE,
  type JsccInput,
  type ManualMarket,
  manualIvCheck,
  manualOptionLeg,
} from '../../data';
import { type Holidays, jstInstant } from '../../model';
import { type Parsed, parseContract, parseEntry, parseIvPct, parseStrike } from '../state';
import { DASH, fmtDate, fmtDateTime, fmtIv, fmtNum, parseNum } from './format';
import { calendarAssumption } from './header';
import type { OptionFormValues } from './positionsRegion';

/** ダイアログの市場の欄の注記（板が無いときだけ） */
export const MANUAL_MARKET_NOTE =
  '板が無いときの市場（全部の足で共通。変えると全部の足を作り直す）';
/** 市場の欄だけを反映するボタン（板が無いときだけ） */
export const MANUAL_MARKET_APPLY = 'F・時刻だけ反映';
/** 評価時刻の欄の placeholder */
export const EVAL_TIME_PLACEHOLDER = 'YYYY-MM-DD HH:mm';

export const MANUAL_F_EMPTY_TEXT = 'F（円）を入れる';
export const MANUAL_F_INVALID_TEXT = 'F は正の数（円）';
export const MANUAL_TIME_INVALID_TEXT = '評価時刻は YYYY-MM-DD HH:mm（JST）';

const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;

/** 評価時刻の欄だけを読む（読めなければ null。parseManualMarket と同じ規則） */
export function parseEvalTimeText(tText: string): number | null {
  const m = TIME_RE.exec(tText.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  const date = `${y}-${mo}-${d}`;
  const t = jstInstant(date, Number(h), Number(mi));
  return Number.isFinite(t) && fmtDateTime(t) === `${date} ${h}:${mi}` ? t : null;
}

/**
 * [F] [評価時刻] の欄の解析。F = 正の有限の数（円。桁区切り可）、評価時刻 = JST の `YYYY-MM-DD HH:mm`（`T` 区切りも可。
 * 秒は 0）。暦に無い日時（2026-02-30・24:00 など）は組み立てて戻した文が一致しないので弾く。
 */
export function parseManualMarket(fText: string, tText: string): Parsed<ManualMarket> {
  if (fText.trim() === '') return { ok: false, message: MANUAL_F_EMPTY_TEXT };
  const forward = parseNum(fText);
  if (!(Number.isFinite(forward) && forward > 0)) {
    return { ok: false, message: MANUAL_F_INVALID_TEXT };
  }
  const evalTime = parseEvalTimeText(tText);
  if (evalTime === null) return { ok: false, message: MANUAL_TIME_INVALID_TEXT };
  return { ok: true, value: { forward, evalTime } };
}

/** 評価時刻の欄の文（JST の `YYYY-MM-DD HH:mm`。分に切り捨て）。 */
export function evalTimeText(t: number): string {
  return fmtDateTime(t);
}

/** 評価時刻の欄の初期値: 入れた市場があればその時刻、無ければ now（端末の今。分に切り捨て）。 */
export function defaultEvalTimeText(manual: ManualMarket | null, now: number): string {
  return evalTimeText(manual ? manual.evalTime : now);
}

/** F の欄の初期値（入れた市場があればその値。桁区切りなし） */
export function defaultForwardText(manual: ManualMarket | null): string {
  return manual ? String(manual.forward) : '';
}

/**
 * [F・時刻だけ反映] のトースト。値が変わり足が 1 本以上あるときだけ「足 N 本を作り直した」と書く（reducer は値が同じなら
 * state をそのまま返し、足が 0 本なら作り直す足が無い）
 */
export function manualAppliedToast(
  legCount: number,
  changed: boolean,
): { kind: string; text: string } {
  const text = !changed
    ? 'F・評価時刻は変わっていない'
    : legCount > 0
      ? `F・評価時刻を反映（足 ${legCount} 本を作り直した）`
      : 'F・評価時刻を反映';
  return { kind: 'manual-market', text };
}

/** 2 つの市場が同じか（反映が要るか） */
export function sameManualMarket(a: ManualMarket | null, b: ManualMarket): boolean {
  return a !== null && a.forward === b.forward && a.evalTime === b.evalTime;
}

/** 確認の 1 行（warn = 検証の失敗の文） */
export interface OptionPreview {
  text: string;
  warn: boolean;
}

/**
 * 手入力の OP の確認の 1 行: `SQ 2027-03-12 · 残存 90.0 日 · IV 18.3%（建値から）`（IV を入れたら `（入力）`）。
 * 逆算できない・建値が範囲の外なら警告の文（data/manualMarket.ts の manualIvCheck の文言）。chain は評価に使う Chain
 * （板か板なしの市場）。必要な欄（限月・K・建値・IV の形）が揃わない・足を作れないときは null（[追加] で文言を出す）。
 * noBoard = 板が無い（IV を入れた足の建値の範囲も確かめる。positionsRegion の optionForm と同じ）
 */
export function optionPreview(
  chain: Chain | null,
  holidays: Holidays,
  f: OptionFormValues,
  noBoard = false,
): OptionPreview | null {
  if (!chain) return null;
  const expiry = parseContract(f.expiry);
  const k = parseStrike(f.k);
  const entry = parseEntry(f.entry);
  const iv = parseIvPct(f.iv, true);
  if (!expiry.ok || !k.ok || !entry.ok || !iv.ok) return null;
  let built: ReturnType<typeof manualOptionLeg>;
  try {
    built = manualOptionLeg(
      chain,
      {
        product: 'op_large',
        expiry: expiry.value,
        type: f.type,
        k: k.value,
        side: f.side,
        entry: entry.value,
        ...(iv.value === null ? {} : { iv: iv.value }),
      },
      holidays,
    );
  } catch {
    return null;
  }
  const res = manualIvCheck(built, chain.evalTime, chain.r, undefined, noBoard);
  if (!res.ok) return { text: res.message, warn: true };
  const days = res.days > 0 ? fmtNum(res.days, 1) : '0';
  const src = res.source === 'entry' ? '建値から' : '入力';
  return {
    text: `SQ ${fmtDate(res.sqTime)} · 残存 ${days} 日 · IV ${fmtIv(res.iv)}%（${src}）`,
    warn: false,
  };
}

/** 市場ピルの値（板が無く市場があるとき）。`F 38,000`・`評価 12/12 10:30` */
export function manualPillValues(m: ManualMarket): {
  f: string;
  atm: null;
  future: string;
} {
  const t = fmtDateTime(m.evalTime);
  const when = t === DASH ? t : `${t.slice(5, 7)}/${t.slice(8, 10)} ${t.slice(11)}`;
  return { f: `F ${fmtNum(m.forward, 0)}`, atm: null, future: `評価 ${when}` };
}

/** 市場ピルの時刻の場所の文（板が無く市場があるとき）。スマホは短い形 */
export const MANUAL_PILL_TIME = '板なし・F 手入力';
export const MANUAL_PILL_CLOCK = 'F 手入力';

/** 設定の前提の行の見出しの文（板が無く市場があるとき） */
export const SETTINGS_MANUAL_TEXT = '板なし・F 手入力（板を読むと板の値に切り替わる）';

/**
 * 設定の前提の行（板が無く市場があるとき）。headerModel.assumptions と同じ並び（F・金利・評価時刻・カレンダー・期限切れの警告）
 */
export function manualAssumptions(
  m: ManualMarket,
  calendar: Calendar,
): { assumptions: string[]; calendarWarning: string | null } {
  const cal = calendarAssumption(calendar, m.evalTime);
  return {
    assumptions: [
      `F ${fmtNum(m.forward, 0)}（手入力）`,
      `金利 ${fmtNum(DEFAULT_RATE * 100, 1)}%`,
      `評価時刻 = 入れた時刻（${fmtDateTime(m.evalTime)}）`,
      cal.text,
      ...(cal.warning ? [cal.warning] : []),
    ],
    calendarWarning: cal.warning,
  };
}

/** 板が無いときの JSCC の入力（基準日が板の時刻から決まるので読まない = 格子の概算 + 理由「板が無い」） */
export const JSCC_NO_BOARD: JsccInput = { status: 'unavailable', reason: 'no_board' };

/**
 * 今の必要証拠金に渡す JSCC の入力: 板が無く板なしの市場で評価しているときは JSCC_NO_BOARD、それ以外は読んだ値のまま
 * （板があれば同じ参照）
 */
export function evalJscc(
  chain: Chain | null,
  evalChain: Chain | null,
  fetched: JsccInput | null,
): JsccInput | null {
  return chain === null && evalChain !== null ? JSCC_NO_BOARD : fetched;
}
