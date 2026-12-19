/**
 * 比較のパネル（#439。docs/ui-redesign.md §4.9）の表示モデル（純関数。Preact に依存しない）: IV（iv30）・先物・HV から
 * 1〜3 本を選んで線で重ねる。
 *
 * - 系列の定義（CmpSeriesDef）は判別共用体 + 単位の文字列。本数の上限（3）と単位の規則（2 種まで）は種類によらない
 *   cmpCanAdd で判定する（#441 の銘柄は定義を足すだけ）。同じ種類は設定違いで 2 本まで（#440。2 本目は細い線）
 * - 系列ごとに足の値（始・高・安・終。HV は持たない）と移動平均（なし / SMA / EMA と期間。model/technicals.ts の sma / ema を
 *   その系列自身の足の並び（HV は値のある日を詰めた日次の並び）に掛ける。#440）。MA を選ぶと元の線の代わりに MA を描く
 * - 横軸は index で、選んだ足の系列（IV・先物）の足の時刻 t の和集合（cmpAxis。同じ足なら t が揃う）。HV だけのときは IV の
 *   足を横軸に使う（IV の線は描かない）。片方にしか無い足では無い系列は値なし（NaN）で、線はその足を飛ばしてつなぐ。線を
 *   切るのは各系列の自分の足での既存の欠けの規則（ui/view/ivHistory.ts の lineSegments）と、HV の値の無い取引日
 * - HV は日次（ui/view/hvSeries.ts の hvForBars。1 分〜日足は足の取引日の値、週足・月足は期間の最後の日の値）
 * - 縦軸は単位ごと（% は左、円は右。単位が 1 種なら左だけ）。範囲はその軸の系列の見えている値（軸ごとに独立）
 * - 色は持たない（CSS のクラス名だけ。トークンは --cmp-iv・--cmp-fut・--cmp-hv）
 */

import { ema, sma } from '../../model/technicals';
import type { Domain } from '../chart/scale';
import { linear, niceTicks, padDomain } from '../chart/scale';
import { DASH, fmtNum } from './format';
import { fmtYen } from './futHistory';
import { HV_DEFAULT_WINDOW, HV_WINDOWS, type HvDay, type HvWindow, hvForBars } from './hvSeries';
import {
  fmtIvPt,
  IV_MARGIN,
  IV_TAG_H,
  IV_TAG_PAD_X,
  IV_TAG_PAD_Y,
  type IvKeep,
  type IvTag,
  type IvTf,
  type IvTick,
  ivCursorBar,
  ivFollowViewport,
  ivTimeText,
  ivXTicks,
  labelPx,
  lineSegments,
  resolveIvViewport,
} from './ivHistory';

export type CmpKind = 'iv' | 'fut' | 'hv';

/** 足の値（始・高・安・終。#440。HV は日次の 1 個の値なので持たない） */
export type CmpField = 'o' | 'h' | 'l' | 'c';
export const CMP_FIELDS: readonly CmpField[] = ['o', 'h', 'l', 'c'];
/** 値の短い名前（名前に付ける字。終は付けない） */
export const CMP_FIELD_TEXT: Readonly<Record<CmpField, string>> = {
  o: '始',
  h: '高',
  l: '安',
  c: '終',
};
/** 移動平均の種類（#440。計算は model/technicals.ts の sma / ema） */
export type CmpMaKind = 'sma' | 'ema';
export const CMP_MA_KINDS: readonly CmpMaKind[] = ['sma', 'ema'];
/** 移動平均の期間の候補（足の本数。HV は日数。自由入力はしない = 保存の検証を候補の集合で閉じる） */
export const CMP_MA_PERIODS = [5, 10, 20, 25, 50, 75, 100, 200] as const;
export type CmpMaPeriod = (typeof CMP_MA_PERIODS)[number];
/** SMA / EMA に切り替えたときの既定の期間 */
export const CMP_MA_DEFAULT_PERIOD: CmpMaPeriod = 20;

/** 足の値の部品（終は持たない = 省く。正規形は f: 'c' を持たない）。#441 の銘柄の系列も同じ部品を付ける */
export interface CmpFieldPart {
  f?: 'o' | 'h' | 'l';
}
/** 移動平均の部品（ma と p は両方あるか両方無いか） */
export interface CmpMaPart {
  ma?: CmpMaKind;
  p?: CmpMaPeriod;
}

/**
 * 保存・選択の単位（端末の設定の compare の要素）。#439 の形（{ kind: 'iv' } など）は既定の設定（終・MA なし）の系列で、
 * #440 で省略可能な f・ma・p を足した（版は 1 のまま）
 */
export type CmpPick =
  | ({ kind: 'iv' } & CmpFieldPart & CmpMaPart)
  | ({ kind: 'fut' } & CmpFieldPart & CmpMaPart)
  | ({ kind: 'hv'; n: HvWindow } & CmpMaPart);

/** 解決した系列の定義（unit は単位の文字列。cls は CSS のクラス = 色のトークン。key は線・読み取りのキー） */
export interface CmpSeriesDef {
  kind: CmpKind;
  /** 設定ごとに一意（例 iv・fut:h:ema20・hv60・hv60:ema5） */
  key: string;
  unit: string;
  /** 読み取りの名前（凡例を兼ねる。例 IV・IV 高・先物 EMA20・HV60 EMA5） */
  name: string;
  /** 狭い枠（< 560px）の名前（MA を S20 / E20 に縮める） */
  short: string;
  cls: string;
  /** HV の本数（HV だけ） */
  n?: HvWindow;
  /** 足の値（HV は 'c' = 日次の値そのまま） */
  f: CmpField;
  /** 移動平均（無ければ null） */
  ma: { kind: CmpMaKind; p: CmpMaPeriod } | null;
  /** defs の順で同じ種類の 2 本目（線を細く = 1px） */
  thin: boolean;
}

/** 重ねる本数の上限 */
export const CMP_MAX_SERIES = 3;
/** 単位の種類の上限（左右の 2 軸） */
export const CMP_MAX_UNITS = 2;
/** 同じ種類の本数の上限（設定違いで 2 本まで。3 本目は同じ色が 3 本になる） */
export const CMP_MAX_SAME_KIND = 2;

/** 単位ごとの目盛りの列の幅（px）と値の書式（% = IV 推移と同じ小数 2 桁、円 = 先物推移と同じ整数・桁区切り） */
export const CMP_UNITS: Readonly<
  Record<string, { col: number; fmt: (v: number | null | undefined) => string }>
> = {
  '%': { col: IV_MARGIN.left, fmt: fmtIvPt },
  円: { col: 48, fmt: fmtYen },
};
/** 単位の左右の優先（1 つ目が左、2 つ目が右。表に無い単位は出た順で後ろ） */
const UNIT_ORDER = ['%', '円'];
/** 表に無い単位の列の幅・書式 */
const UNIT_FALLBACK = { col: IV_MARGIN.left, fmt: (v: number | null | undefined) => fmtNum(v, 2) };
const unitOf = (u: string) => CMP_UNITS[u] ?? UNIT_FALLBACK;

/** 既定の足（HV が日次なので日足） */
export const CMP_DEFAULT_TF: IvTf = '1d';

/** 開いたときの既定（保存が無い・壊れている）= ひな形「IV と HV」 */
export const CMP_DEFAULT_PICKS: readonly CmpPick[] = [
  { kind: 'iv' },
  { kind: 'hv', n: HV_DEFAULT_WINDOW },
];

/** ひな形（1 回押せばその組になる） */
export const CMP_PRESETS: readonly {
  id: 'hv' | 'ivhv';
  text: string;
  label: string;
  picks: readonly CmpPick[];
}[] = [
  {
    id: 'hv',
    text: 'HV だけ',
    label: `HV だけ（HV${HV_DEFAULT_WINDOW}）`,
    picks: [{ kind: 'hv', n: HV_DEFAULT_WINDOW }],
  },
  {
    id: 'ivhv',
    text: 'IV と HV',
    label: `IV と HV（IV + HV${HV_DEFAULT_WINDOW}）`,
    picks: CMP_DEFAULT_PICKS,
  },
];

/** 種類のトグルの並び（文字と読み上げ名） */
export const CMP_KINDS: readonly { kind: CmpKind; text: string; label: string }[] = [
  { kind: 'iv', text: 'IV', label: 'IV（ATM IV 30 日固定）を重ねる' },
  { kind: 'fut', text: '先物', label: '先物を重ねる' },
  { kind: 'hv', text: 'HV', label: 'HV（実現ボラ）を重ねる' },
];

/** 設定をそろえた形（内部用。pick ⇔ spec） */
interface CmpSpec {
  kind: CmpKind;
  n: HvWindow;
  f: CmpField;
  ma: CmpMaKind | null;
  p: CmpMaPeriod;
}

function specOf(p: CmpPick): CmpSpec {
  return {
    kind: p.kind,
    n: p.kind === 'hv' ? p.n : HV_DEFAULT_WINDOW,
    f: p.kind === 'hv' ? 'c' : (p.f ?? 'c'),
    ma: p.ma ?? null,
    p: p.p ?? CMP_MA_DEFAULT_PERIOD,
  };
}

/** 正規形の pick（終・MA なしのキーを作らない = #439 の形のまま書き戻る） */
function pickOf(s: CmpSpec): CmpPick {
  const ma: CmpMaPart = s.ma ? { ma: s.ma, p: s.p } : {};
  if (s.kind === 'hv') return { kind: 'hv', n: s.n, ...ma };
  const f: CmpFieldPart = s.f === 'c' ? {} : { f: s.f };
  return { kind: s.kind, ...f, ...ma };
}

const KIND_NAME = { iv: 'IV', fut: '先物' } as const;

/** 線・読み取りのキー（設定ごとに一意。例 iv・fut:h:ema20・hv60・hv60:ema5） */
export function cmpPickKey(p: CmpPick): string {
  const base = p.kind === 'hv' ? `hv${p.n}` : p.kind;
  const f = p.kind !== 'hv' && p.f ? `:${p.f}` : '';
  return `${base}${f}${p.ma ? `:${p.ma}${p.p}` : ''}`;
}

/** 名前（全文と縮めた形。例 先物 安 SMA200 / 先物 安 S200） */
function namesOf(p: CmpPick): { name: string; short: string } {
  const base = p.kind === 'hv' ? `HV${p.n}` : KIND_NAME[p.kind];
  const f = p.kind !== 'hv' && p.f ? ` ${CMP_FIELD_TEXT[p.f]}` : '';
  const ma = p.ma ? ` ${p.ma === 'sma' ? 'SMA' : 'EMA'}${p.p}` : '';
  const ms = p.ma ? ` ${p.ma === 'sma' ? 'S' : 'E'}${p.p}` : '';
  return { name: `${base}${f}${ma}`, short: `${base}${f}${ms}` };
}

/** 選んだ系列の定義（thin = 同じ種類の 2 本目。cmpDefs が数える） */
export function cmpDef(p: CmpPick, thin = false): CmpSeriesDef {
  const s = specOf(p);
  const { name, short } = namesOf(p);
  const common = {
    key: cmpPickKey(p),
    name,
    short,
    f: s.f,
    ma: s.ma ? { kind: s.ma, p: s.p } : null,
    thin,
  };
  if (p.kind === 'iv') return { kind: 'iv', unit: '%', cls: 'iv', ...common };
  if (p.kind === 'fut') return { kind: 'fut', unit: '円', cls: 'fut', ...common };
  return { kind: 'hv', unit: '%', cls: 'hv', n: p.n, ...common };
}

export function cmpDefs(ps: readonly CmpPick[]): CmpSeriesDef[] {
  const seen = new Set<CmpKind>();
  return ps.map((p) => {
    const thin = seen.has(p.kind);
    seen.add(p.kind);
    return cmpDef(p, thin);
  });
}

/** 単位の種類（出た順） */
function unitsOf(defs: readonly CmpSeriesDef[]): string[] {
  const out: string[] = [];
  for (const d of defs) if (!out.includes(d.unit)) out.push(d.unit);
  return out;
}

/**
 * 系列を足せるか（3 本まで・同じ設定（key）は不可・同じ種類は設定違いで 2 本まで・単位は 2 種まで。種類によらない）
 */
export function cmpCanAdd(defs: readonly CmpSeriesDef[], def: CmpSeriesDef): boolean {
  if (defs.length >= CMP_MAX_SERIES) return false;
  if (defs.some((d) => d.key === def.key)) return false;
  if (defs.filter((d) => d.kind === def.kind).length >= CMP_MAX_SAME_KIND) return false;
  return unitsOf([...defs, def]).length <= CMP_MAX_UNITS;
}

const isHvWindow = (v: unknown): v is HvWindow =>
  typeof v === 'number' && (HV_WINDOWS as readonly number[]).includes(v);
const isField = (v: unknown): v is CmpField =>
  typeof v === 'string' && (CMP_FIELDS as readonly string[]).includes(v);
const isMaKind = (v: unknown): v is CmpMaKind =>
  typeof v === 'string' && (CMP_MA_KINDS as readonly string[]).includes(v);
const isMaPeriod = (v: unknown): v is CmpMaPeriod =>
  typeof v === 'number' && (CMP_MA_PERIODS as readonly number[]).includes(v);

/**
 * 1 つの要素が選べる系列か（余分なキーは無視）。f は IV・先物だけ（o / h / l / c。c は省く）、HV に f があれば不正。
 * ma と p は両方無いか、ma ∈ {sma, ema} かつ p ∈ 候補（片方だけ・null・候補外は不正）。返すのは正規形
 */
function readPick(v: unknown): CmpPick | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  let ma: CmpMaKind | null = null;
  let p: CmpMaPeriod = CMP_MA_DEFAULT_PERIOD;
  if (o.ma !== undefined || o.p !== undefined) {
    if (!isMaKind(o.ma) || !isMaPeriod(o.p)) return null;
    ma = o.ma;
    p = o.p;
  }
  if (o.kind === 'hv') {
    if (!isHvWindow(o.n) || o.f !== undefined) return null;
    return pickOf({ kind: 'hv', n: o.n, f: 'c', ma, p });
  }
  if (o.kind !== 'iv' && o.kind !== 'fut') return null;
  if (o.f !== undefined && !isField(o.f)) return null;
  const f: CmpField = o.f === undefined ? 'c' : o.f;
  return pickOf({ kind: o.kind, n: HV_DEFAULT_WINDOW, f, ma, p });
}

/**
 * 保存した値を読む（配列・1〜3 本・各要素が妥当・同じ設定の重複なし・同じ種類 2 本まで・単位 2 種まで）。1 つでも不正なら
 * 全体を null（部分的に拾わない = 規則に合わない組を作らない）
 */
export function cmpReadPicks(v: unknown): CmpPick[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > CMP_MAX_SERIES) return null;
  const out: CmpPick[] = [];
  const defs: CmpSeriesDef[] = [];
  for (const x of v) {
    const p = readPick(x);
    if (!p) return null;
    const d = cmpDef(p);
    if (!cmpCanAdd(defs, d)) return null;
    out.push(p);
    defs.push(d);
  }
  return out;
}

/** 妥当な組か（cmpReadPicks が読めるか） */
export function cmpValidPicks(v: unknown): v is CmpPick[] {
  return cmpReadPicks(v) !== null;
}

/** 同じ組か（並びも同じ。設定のキーで比べる） */
export function sameCmpPicks(a: readonly CmpPick[], b: readonly CmpPick[]): boolean {
  return a.length === b.length && a.every((p, i) => cmpPickKey(p) === cmpPickKey(b[i] as CmpPick));
}

/** 末尾に足せる組か（足せれば足した組、足せなければ同じ参照） */
function addIfCan(ps: readonly CmpPick[], pick: CmpPick): readonly CmpPick[] | null {
  return cmpCanAdd(cmpDefs(ps), cmpDef(pick)) ? [...ps, pick] : null;
}

/**
 * 種類のトグル: その種類が 1 本以上あれば全部外す（残りが 0 本になるなら同じ参照）、無ければ既定の設定（終・MA なし）で
 * 末尾に 1 本足す（足せない組なら同じ参照）。HV を足すときの n は引数（無ければ既定 20）
 */
export function cmpToggle(
  ps: readonly CmpPick[],
  kind: CmpKind,
  n: HvWindow = HV_DEFAULT_WINDOW,
): readonly CmpPick[] {
  if (ps.some((p) => p.kind === kind)) {
    const rest = ps.filter((p) => p.kind !== kind);
    return rest.length === 0 ? ps : rest;
  }
  const pick: CmpPick = kind === 'hv' ? { kind, n } : { kind };
  return addIfCan(ps, pick) ?? ps;
}

/** トグルが押せるか（外す: ほかの種類が残るとき、足す: cmpCanAdd） */
export function cmpToggleEnabled(ps: readonly CmpPick[], kind: CmpKind): boolean {
  return cmpToggle(ps, kind) !== ps;
}

/** [もう 1 本] で HV の N を試す順（元と違う最初の N） */
const HV_SIBLING_ORDER: readonly HvWindow[] = [60, 20, 10, 5];
/** [もう 1 本] で IV・先物の MA を試す順（同じ値で、なし → EMA20 → SMA20 のうちまだ無い最初の組） */
const MA_SIBLING_ORDER: readonly (CmpMaKind | null)[] = [null, 'ema', 'sma'];

/**
 * [もう 1 本]（i 番目の系列と同じ種類の 2 本目を末尾に足す）。IV・先物は同じ値（f）で MA を なし → EMA20 → SMA20 の順に、
 * HV は N を 60 → 20 → 10 → 5 の順に元と違う最初の N（MA なし）で、cmpCanAdd を通る最初の候補。無ければ同じ参照
 */
export function cmpAddSibling(ps: readonly CmpPick[], i: number): readonly CmpPick[] {
  const cur = ps[i];
  if (!cur) return ps;
  const s = specOf(cur);
  const cands: CmpSpec[] =
    s.kind === 'hv'
      ? HV_SIBLING_ORDER.filter((n) => n !== s.n).map((n) => ({ ...s, n, ma: null }))
      : MA_SIBLING_ORDER.map((ma) => ({ ...s, ma, p: CMP_MA_DEFAULT_PERIOD }));
  for (const c of cands) {
    const next = addIfCan(ps, pickOf(c));
    if (next) return next;
  }
  return ps;
}

/**
 * 設定のブロックの安定した id（#440 レビュー N1。描画のキー）: 前の組 prev と id の並び prevIds から、次の組 next の id を
 * 決める。設定が同じ系列（cmpPickKey が同じ）は前の id を継ぎ、残りは本数が同じ（= cmpUpdateAt で 1 本の設定を変えた）なら
 * 使われなかった前の id を順に継ぐ（ブロックを作り直さない = 押した選択肢のフォーカスを保つ）。本数が変わった（足す・外す）
 * ときの残りは新しい id（fresh() で作る）。外した系列の id は消える = 残った系列が外したブロックの DOM を継がない
 */
export function cmpBlockIds(
  prev: readonly CmpPick[],
  prevIds: readonly number[],
  next: readonly CmpPick[],
  fresh: () => number,
): number[] {
  const free = new Map<string, number>();
  prev.forEach((q, i) => {
    const id = prevIds[i];
    if (id !== undefined) free.set(cmpPickKey(q), id);
  });
  const ids = next.map((q) => {
    const k = cmpPickKey(q);
    const id = free.get(k);
    if (id === undefined) return undefined;
    free.delete(k);
    return id;
  });
  const rest = next.length === prev.length ? [...free.values()] : [];
  return ids.map((id) => id ?? rest.shift() ?? fresh());
}

/** [外す]（i 番目を外す。最後の 1 本・範囲外は同じ参照） */
export function cmpRemoveAt(ps: readonly CmpPick[], i: number): readonly CmpPick[] {
  if (ps.length <= 1 || !ps[i]) return ps;
  return ps.filter((_, k) => k !== i);
}

/** 系列の設定の変更（f = 値、ma = 移動平均（null = なし）、p = 期間、n = HV の日数） */
export interface CmpPatch {
  f?: CmpField;
  ma?: CmpMaKind | null;
  p?: CmpMaPeriod;
  n?: HvWindow;
}

/**
 * i 番目の系列の設定を替える（正規形: 終は省く・MA なしで期間も消す・MA を付けるとき期間が無ければ 20）。HV の f・IV / 先物の
 * n・MA なしの p は効かない。元と同じ・ほかの系列と同じ設定になる・範囲外は同じ参照
 */
export function cmpUpdateAt(
  ps: readonly CmpPick[],
  i: number,
  patch: CmpPatch,
): readonly CmpPick[] {
  const cur = ps[i];
  if (!cur) return ps;
  const s = specOf(cur);
  const next: CmpSpec = { ...s };
  if (patch.f !== undefined && s.kind !== 'hv') next.f = patch.f;
  if (patch.n !== undefined && s.kind === 'hv') next.n = patch.n;
  if (patch.ma !== undefined) next.ma = patch.ma;
  if (patch.p !== undefined && next.ma) next.p = patch.p;
  if (!next.ma) next.p = CMP_MA_DEFAULT_PERIOD;
  const pick = pickOf(next);
  const key = cmpPickKey(pick);
  if (key === cmpPickKey(cur)) return ps;
  if (ps.some((p, k) => k !== i && cmpPickKey(p) === key)) return ps;
  return ps.map((p, k) => (k === i ? pick : p));
}

/** 系列の行の HV の日数: HV がちょうど 1 本のとき、その N だけを替える（MA は保つ）。ほかは同じ参照 */
export function cmpSetHvN(ps: readonly CmpPick[], n: HvWindow): readonly CmpPick[] {
  const idx = ps.flatMap((p, k) => (p.kind === 'hv' ? [k] : []));
  if (idx.length !== 1) return ps;
  return cmpUpdateAt(ps, idx[0] as number, { n });
}

/** 系列の行に出す HV の日数（HV がちょうど 1 本のときその N、ほかは null） */
export function cmpHvN(ps: readonly CmpPick[]): HvWindow | null {
  const hv = ps.filter((p) => p.kind === 'hv');
  return hv.length === 1 && hv[0]?.kind === 'hv' ? hv[0].n : null;
}

/** 選んだ HV の N（重複なし・昇順。日次の HV を N ごとに計算する） */
export function cmpHvWindows(ps: readonly CmpPick[]): HvWindow[] {
  const out = new Set<HvWindow>();
  for (const p of ps) if (p.kind === 'hv') out.add(p.n);
  return [...out].sort((a, b) => a - b);
}

/**
 * 読み取りの行を色の見本と値だけにするか（パネルの幅 < 520px の段。値（終以外）か移動平均を持つ系列が CMP_DENSE_MIN 本以上のとき。
 * 名前は読み上げ・ホバーに全文）
 */
export const CMP_DENSE_MIN = 2;
export function cmpReadoutDense(defs: readonly CmpSeriesDef[]): boolean {
  return defs.filter((d) => d.f !== 'c' || d.ma !== null).length >= CMP_DENSE_MIN;
}

/**
 * 読む口: IV を選んだ、または HV だけ（横軸に IV の足を使う）→ /api/atm_iv。先物を選んだ → /api/future_bars。
 * HV を選んだ → /api/atm_daily
 */
export function cmpNeeds(ps: readonly CmpPick[]): { iv: boolean; fut: boolean; daily: boolean } {
  const has = (k: CmpKind) => ps.some((p) => p.kind === k);
  return { iv: has('iv') || (has('hv') && !has('fut')), fut: has('fut'), daily: has('hv') };
}

/** 左右の軸の単位（1 種なら左だけ） */
export function cmpAxes(defs: readonly CmpSeriesDef[]): {
  left: string | null;
  right: string | null;
} {
  const units = unitsOf(defs).sort((a, b) => {
    const ia = UNIT_ORDER.indexOf(a);
    const ib = UNIT_ORDER.indexOf(b);
    return (ia < 0 ? UNIT_ORDER.length : ia) - (ib < 0 ? UNIT_ORDER.length : ib);
  });
  return { left: units[0] ?? null, right: units[1] ?? null };
}

/** 横軸の足の口 */
export type CmpSrc = 'iv' | 'fut';

/**
 * 横軸（選んだ足の系列の t の和集合）。at.<口>[i] = 横軸の i 番目の足の、その口の足の index（無ければ −1）。
 * idx.<口>[k] = その口の k 番目の足の横軸の index（at の逆）。口を使わなければ null
 */
export interface CmpAxis {
  bars: readonly { t: number }[];
  at: Record<CmpSrc, Int32Array | null>;
  idx: Record<CmpSrc, Int32Array | null>;
}

/** 横軸を作る（どちらも t の昇順・重複なし）。O(|iv| + |fut|) */
export function cmpAxis(
  iv: readonly { t: number }[] | null,
  fut: readonly { t: number }[] | null,
): CmpAxis {
  const a = iv ?? [];
  const b = fut ?? [];
  const bars: { t: number }[] = [];
  const atA: number[] = [];
  const atB: number[] = [];
  const idxA = new Int32Array(a.length);
  const idxB = new Int32Array(b.length);
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const ta = i < a.length ? (a[i] as { t: number }).t : Number.POSITIVE_INFINITY;
    const tb = j < b.length ? (b[j] as { t: number }).t : Number.POSITIVE_INFINITY;
    const t = Math.min(ta, tb);
    const k = bars.length;
    bars.push({ t });
    if (ta === t) {
      atA.push(i);
      idxA[i] = k;
      i++;
    } else atA.push(-1);
    if (tb === t) {
      atB.push(j);
      idxB[j] = k;
      j++;
    } else atB.push(-1);
  }
  return {
    bars,
    at: { iv: iv ? Int32Array.from(atA) : null, fut: fut ? Int32Array.from(atB) : null },
    idx: { iv: iv ? idxA : null, fut: fut ? idxB : null },
  };
}

/**
 * 線（横軸の index ごと）。values = 値（無い足は NaN）、seg = 区間の番号（−1 = 値なし）、prog = 確定前の点、thin = 同じ種類の
 * 2 本目（細い線）
 */
export interface CmpLine {
  key: string;
  cls: string;
  side: 'left' | 'right';
  thin: boolean;
  values: Float64Array;
  seg: Int32Array;
  prog: Uint8Array;
}

/** 足の口の入力（表示する足と、右端の足が確定前か = ivBarsInProgress） */
export interface CmpBarsIn {
  bars: readonly { t: number; o: number; h: number; l: number; c: number }[];
  inProgress: boolean;
}

export interface CmpLinesInput {
  axis: CmpAxis;
  tf: IvTf;
  defs: readonly CmpSeriesDef[];
  iv: CmpBarsIn | null;
  fut: CmpBarsIn | null;
  /** HV の日次（N ごとの hvDaily の結果。読めていなければ null、その N が無ければその線は値なし） */
  hv: ReadonlyMap<HvWindow, readonly HvDay[]> | null;
  nonTradingDays: ReadonlySet<string>;
}

/** 移動平均（model/technicals.ts の sma / ema をそのまま使う。ウォームアップは null） */
function maOf(
  values: readonly number[],
  ma: { kind: CmpMaKind; p: CmpMaPeriod },
): (number | null)[] {
  return ma.kind === 'sma' ? sma(values, ma.p) : ema(values, ma.p);
}

/**
 * 足の口の線（自分の足の欠けの区間を横軸に写す）。値は足の f（始・高・安・終）、MA があればその系列自身の足の並びの f に
 * sma / ema を掛けた値（和集合の横軸ではない。期間は足の本数）。ウォームアップの足は値なし
 */
function barLine(
  def: CmpSeriesDef,
  side: 'left' | 'right',
  axis: CmpAxis,
  src: CmpSrc,
  input: CmpBarsIn | null,
  tf: IvTf,
  ntd: ReadonlySet<string>,
): CmpLine {
  const n = axis.bars.length;
  const values = new Float64Array(n).fill(Number.NaN);
  const seg = new Int32Array(n).fill(-1);
  const prog = new Uint8Array(n);
  const idx = axis.idx[src];
  if (input && idx && idx.length === input.bars.length) {
    const bars = input.bars;
    const last = bars.length - 1;
    const f = def.f;
    const raw = def.ma || f !== 'c' ? bars.map((b) => b[f]) : null;
    const vals: readonly (number | null)[] | null = raw && def.ma ? maOf(raw, def.ma) : raw;
    lineSegments(bars, tf, ntd).forEach(([a, b], s) => {
      for (let k = a; k <= b; k++) {
        const v = vals ? vals[k] : (bars[k] as { c: number }).c;
        if (v === null || v === undefined) continue;
        const i = idx[k] as number;
        values[i] = v;
        seg[i] = s;
      }
    });
    if (input.inProgress && last >= 0) prog[idx[last] as number] = 1;
  }
  return { key: def.key, cls: def.cls, side, thin: def.thin, values, seg, prog };
}

/**
 * HV の日次の並び（値のある日だけを詰めた並び = hvDaily の出力）に MA を掛ける（期間は日数。値の無い取引日で途切れない）。
 * ウォームアップの日は落とす（足に写すと値なし）。確定前（仮の日）の MA の点も確定前
 */
function hvMaSeries(series: readonly HvDay[], ma: CmpSeriesDef['ma']): readonly HvDay[] {
  if (!ma) return series;
  const m = maOf(
    series.map((x) => x.hv),
    ma,
  );
  const out: HvDay[] = [];
  series.forEach((x, i) => {
    const v = m[i];
    if (v !== null && v !== undefined) out.push({ d: x.d, hv: v, provisional: x.provisional });
  });
  return out;
}

/**
 * 系列ごとの線（defs の順。横軸に使うだけの IV = HV だけのときは線を作らない）。O(n × 系列)。MA はここだけで計算する
 * （呼ぶのは足・定義・日次が変わったときだけ = パン・カーソルでは走らない）
 */
export function cmpLines(p: CmpLinesInput): CmpLine[] {
  const axes = cmpAxes(p.defs);
  const n = p.axis.bars.length;
  return p.defs.map((def) => {
    const side = def.unit === axes.right ? 'right' : 'left';
    if (def.kind === 'iv') return barLine(def, side, p.axis, 'iv', p.iv, p.tf, p.nonTradingDays);
    if (def.kind === 'fut') return barLine(def, side, p.axis, 'fut', p.fut, p.tf, p.nonTradingDays);
    const values = new Float64Array(n).fill(Number.NaN);
    const seg = new Int32Array(n).fill(-1);
    const prog = new Uint8Array(n);
    const series = def.n !== undefined ? p.hv?.get(def.n) : undefined;
    if (series) {
      const hv = hvForBars(hvMaSeries(series, def.ma), p.axis.bars, p.tf, p.nonTradingDays);
      let s = 0;
      let open = false;
      hv.forEach((x, i) => {
        if (x.hv === null) {
          if (open) s++;
          open = false;
          return;
        }
        values[i] = x.hv;
        seg[i] = s;
        open = true;
        if (x.provisional) prog[i] = 1;
      });
    }
    return { key: def.key, cls: def.cls, side, thin: def.thin, values, seg, prog };
  });
}

/** 横軸の表示範囲を口の足の index に写す（追加読み込みの端の判定に使う）。口を使わなければ同じ範囲 */
export function cmpSeriesViewport(axis: CmpAxis, src: CmpSrc, viewport: Domain): Domain {
  const idx = axis.idx[src];
  if (!idx || idx.length === 0) return viewport;
  const m = idx.length;
  const lower = (u: number) => {
    let lo = 0;
    let hi = m;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((idx[mid] as number) < u) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const [v0, v1] = viewport;
  const s = lower(v0);
  const s0 = s < m ? s - ((idx[s] as number) - v0) : m - 1 + (v0 - (idx[m - 1] as number));
  const e = lower(Math.floor(v1) + 1) - 1;
  const s1 = e >= 0 ? e + (v1 - (idx[e] as number)) : -((idx[0] as number) - v1);
  return [s0, Math.max(s1, s0)];
}

/** 表示範囲（横軸の index。resolveIvViewport を和集合に = 最小幅 10 本・全域（左の余白を含む）を越えない） */
export function cmpViewport(
  axis: CmpAxis,
  tf: IvTf,
  viewport: Domain | null,
  keep: IvKeep | null,
  leftSlack: number,
): Domain {
  return resolveIvViewport(axis.bars, tf, viewport, keep, leftSlack);
}

/** 読み込みの後の表示範囲（見ている時刻を保つ。右端に付いていれば右端に付いていく = ivFollowViewport） */
export function cmpFollowViewport(
  prev: CmpAxis,
  next: CmpAxis,
  viewport: Domain | null,
): Domain | null {
  return ivFollowViewport(prev.bars, next.bars, viewport);
}

/** 2 軸のときの上の余白（単位の札「%」「円」の行） */
export const CMP_TOP_2AXES = 18;

export interface CmpChartInput {
  axis: CmpAxis;
  tf: IvTf;
  lines: readonly CmpLine[];
  axes: { left: string | null; right: string | null };
  viewport: Domain;
  width: number;
  height: number;
}

export interface CmpYAxis {
  unit: string;
  domain: Domain;
  ticks: { y: number; label: string }[];
}

export interface CmpChartModel {
  empty: boolean;
  width: number;
  height: number;
  /** 描画域の横の画素範囲 */
  range: Domain;
  /** 描画域の上端（px。2 軸のときは単位の札の分だけ下げる） */
  top: number;
  y: { left: CmpYAxis | null; right: CmpYAxis | null };
  /** 線の path（入力の lines の順。d = 確定、progress = 確定前の点へ入る線分、dots = 1 点だけの区間） */
  paths: {
    key: string;
    cls: string;
    thin: boolean;
    d: string;
    progress: string;
    dots: string;
  }[];
  xTicks: IvTick[];
  /** 2 軸のときの単位の札（左の列の右端・右の列の左端。無ければ空） */
  unitTags: { x: number; y: number; text: string; side: 'left' | 'right' }[];
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** 縦軸（その側の線の [i0, i1] の有限の値の最小〜最大。無ければ全体、それも無ければ [0, 1]） */
function yAxisOf(
  lines: readonly CmpLine[],
  side: 'left' | 'right',
  i0: number,
  i1: number,
  n: number,
): Domain | null {
  const scan = (a: number, b: number): Domain | null => {
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const l of lines) {
      if (l.side !== side) continue;
      const v = l.values;
      for (let i = a; i <= b; i++) {
        const x = v[i] as number;
        if (x < lo) lo = x;
        if (x > hi) hi = x;
      }
    }
    return lo <= hi ? [lo, hi] : null;
  };
  const base = scan(i0, i1) ?? scan(0, n - 1);
  return base ? padDomain(base, 0.08, 0.25) : null;
}

/**
 * 縦軸の目盛り（70px に 1 本・3〜8 本を目安）。低い描画域（スマホの覗く）で刻みが粗く範囲の中に 1 本しか入らないときは、
 * 目安を増やして 2 本以上にする（2 軸の片方だけ 1 本になって縮尺が読めない、を避ける）
 */
function ticksOf(domain: Domain, sy: (v: number) => number, h: number) {
  const inside = (c: number) =>
    niceTicks(domain[0], domain[1], c).filter((v) => v >= domain[0] && v <= domain[1]);
  let count = Math.min(Math.max(Math.floor(h / 70), 3), 8);
  let vals = inside(count);
  while (vals.length < 2 && count < 12) vals = inside(++count);
  const step = vals.length > 1 ? (vals[1] as number) - (vals[0] as number) : 1;
  const digits = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
  return vals.map((v) => ({ y: r1(sy(v)), label: fmtNum(v, digits) }));
}

/** 比較の描画の座標（見えている足だけ。線は端の外の最初の値まで描いて描画域の clip で切る） */
export function cmpChartModel(p: CmpChartInput): CmpChartModel {
  const { axis, viewport, lines, axes } = p;
  const n = axis.bars.length;
  const leftCol = axes.left ? unitOf(axes.left).col : IV_MARGIN.left;
  const rightCol = axes.right ? unitOf(axes.right).col : IV_MARGIN.right;
  const top = axes.right ? CMP_TOP_2AXES : IV_MARGIN.top;
  const w = Math.max(p.width, leftCol + rightCol + 10);
  const h = Math.max(p.height, top + IV_MARGIN.bottom + 10);
  const range: Domain = [leftCol, w - rightCol];
  const sx = linear(viewport, range);
  const i0 = Math.max(0, Math.ceil(viewport[0]));
  const i1 = Math.min(n - 1, Math.floor(viewport[1]));
  const yPx: Domain = [h - IV_MARGIN.bottom, top];
  const mk = (side: 'left' | 'right'): CmpYAxis | null => {
    const unit = axes[side];
    if (!unit) return null;
    // その軸の系列に値が 1 つも無い（読み中・失敗）ときは目盛りを出さない（[0, 1] の仮の目盛りで値と読まれないように）
    const found = yAxisOf(lines, side, i0, i1, n);
    const domain: Domain = found ?? [0, 1];
    return { unit, domain, ticks: found ? ticksOf(domain, linear(domain, yPx), h) : [] };
  };
  const yl = mk('left');
  const yr = mk('right');
  const syOf = (side: 'left' | 'right') => {
    const ax = side === 'right' ? (yr ?? yl) : yl;
    return linear(ax ? ax.domain : [0, 1], yPx);
  };
  const thin = (range[1] - range[0]) / Math.max(viewport[1] - viewport[0], 1e-9) < 1;
  const paths = lines.map((l) => {
    const sy = syOf(l.side);
    const v = l.values;
    const seg = l.seg;
    const prog = l.prog;
    const fin = (i: number) => !Number.isNaN(v[i] as number);
    // 見えている足 + 端の外の最初の値（間の値の無い足は飛ばす）
    let from = Math.max(0, i0 - 1);
    while (from > 0 && !fin(from)) from--;
    let to = Math.min(n - 1, i1 + 1);
    while (to < n - 1 && !fin(to)) to++;
    let d = '';
    let progress = '';
    let dots = '';
    let run = '';
    let runN = 0;
    let runDot = '';
    let progOpen = false;
    let prevI = -1;
    let prevPt = '';
    const dot = (x: number, y: number) => `M${r1(x - 2)} ${r1(y)}a2 2 0 1 0 4 0a2 2 0 1 0 -4 0`;
    const flush = () => {
      if (runN === 1) dots += runDot;
      else if (runN > 1) d += run;
      run = '';
      runN = 0;
    };
    for (let i = from; i <= to; i++) {
      if (!fin(i)) continue;
      const x = sx(i);
      // 縮小（1 画素に 2 本以上）は 1 画素の列に 1 点（その列の最後の足。確定前の点は間引かない）
      if (
        thin &&
        i < to &&
        prog[i] === 0 &&
        prog[i + 1] === 0 &&
        fin(i + 1) &&
        seg[i + 1] === seg[i] &&
        Math.floor(sx(i + 1)) === Math.floor(x)
      )
        continue;
      const y = sy(v[i] as number);
      const pt = `${r1(x)} ${r1(y)}`;
      const conn = prevI >= 0 && seg[prevI] === seg[i];
      if (prog[i] === 1) {
        flush();
        if (conn) {
          progress += progOpen ? `L${pt}` : `M${prevPt}L${pt}`;
          progOpen = true;
        } else {
          progress += dot(x, y);
          progOpen = false;
        }
      } else {
        progOpen = false;
        if (conn && runN > 0) {
          run += `L${pt}`;
          runN++;
        } else if (conn) {
          run = `M${prevPt}L${pt}`;
          runN = 2;
        } else {
          flush();
          run = `M${pt}`;
          runN = 1;
          runDot = dot(x, y);
        }
      }
      prevI = i;
      prevPt = pt;
    }
    flush();
    return { key: l.key, cls: l.cls, thin: l.thin, d, progress, dots };
  });
  const xTicks = ivXTicks(axis.bars, p.tf, i0, i1, sx, range[1] - range[0]).map((t) => ({
    ...t,
    x: r1(t.x),
  }));
  const unitTags =
    yl && yr
      ? [
          { x: range[0] - 5, y: 11, text: yl.unit, side: 'left' as const },
          { x: range[1] + 5, y: 11, text: yr.unit, side: 'right' as const },
        ]
      : [];
  return {
    empty: n === 0,
    width: w,
    height: h,
    range,
    top,
    y: { left: yl, right: yr },
    paths,
    xTicks,
    unitTags,
  };
}

/** 十字線（縦線 = カーソルの足の x、横線 = 指 / マウスの高さ）と札（横軸 = 時刻、縦軸 = 左右それぞれの軸の値） */
export interface CmpCrosshair {
  x: number;
  y: number;
  xTag: IvTag;
  yTags: { left: IvTag | null; right: IvTag | null };
}

export interface CmpCrosshairInput {
  axis: CmpAxis;
  tf: IvTf;
  viewport: Domain;
  cursor: number | null;
  /** 横線の高さ（要素の座標の画素。null = キーだけで置いた = 最初の系列の値の高さ、値も無ければ中央） */
  y: number | null;
  lines: readonly CmpLine[];
  model: Pick<CmpChartModel, 'empty' | 'width' | 'height' | 'range' | 'top' | 'y'>;
}

/** 十字線と札（O(1)。cmpChartModel から分ける = カーソルの移動で線を作り直さない）。カーソルが無い・範囲の外なら null */
export function cmpCrosshair(p: CmpCrosshairInput): CmpCrosshair | null {
  const { axis, model } = p;
  const n = axis.bars.length;
  if (model.empty) return null;
  const c = ivCursorBar(p.cursor, n, p.viewport);
  if (c === null) return null;
  const { range, width, height, top } = model;
  const x = r1(linear(p.viewport, range)(c));
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(hi, lo));
  const yPx: Domain = [height - IV_MARGIN.bottom, top];
  let yAt = (top + height - IV_MARGIN.bottom) / 2;
  if (p.y === null) {
    for (const l of p.lines) {
      const v = l.values[c] as number;
      const ax = l.side === 'right' ? model.y.right : model.y.left;
      if (!Number.isNaN(v) && ax) {
        yAt = linear(ax.domain, yPx)(v);
        break;
      }
    }
  }
  const y = r1(clamp(p.y ?? yAt, top, height - IV_MARGIN.bottom));
  const xText = ivTimeText((axis.bars[c] as { t: number }).t, p.tf);
  const xw = r1(Math.min(labelPx(xText) + IV_TAG_PAD_X, width));
  const tagY = r1(clamp(y - IV_TAG_H / 2, 0, height - IV_TAG_H));
  const yTag = (side: 'left' | 'right'): IvTag | null => {
    const ax = model.y[side];
    // 値の無い軸（目盛りなし = 読み中・失敗）は札を出さない
    if (!ax || ax.ticks.length === 0) return null;
    const text = unitOf(ax.unit).fmt(linear(yPx, ax.domain)(y));
    const tw = r1(Math.min(labelPx(text) + IV_TAG_PAD_Y, width));
    const tx =
      side === 'left' ? Math.max(0, range[0] - 1 - tw) : Math.min(range[1] + 1, width - tw);
    return { x: r1(tx), y: tagY, w: tw, h: IV_TAG_H, text };
  };
  return {
    x,
    y,
    xTag: {
      x: r1(clamp(x - xw / 2, 0, width - xw)),
      y: r1(clamp(height - IV_MARGIN.bottom + 3, 0, height - IV_TAG_H)),
      w: xw,
      h: IV_TAG_H,
      text: xText,
    },
    yTags: { left: yTag('left'), right: yTag('right') },
  };
}

export interface CmpReadout {
  time: string;
  /** pending = その系列の口がまだ何も読めずに読み中（値の所に CMP_PENDING_TEXT。#439 レビュー N8） */
  items: {
    key: string;
    name: string;
    /** 狭い枠の名前 */
    short: string;
    cls: string;
    /** 同じ種類の 2 本目（見本を細く） */
    thin: boolean;
    text: string;
    pending: boolean;
  }[];
  /** その足のどれかの線が確定前 */
  progress: boolean;
}

const NO_PENDING: ReadonlySet<CmpKind> = new Set();
/**
 * 読み取りの行で、まだ読めていない系列の値の所に出す字。行は 1 行・高さ固定で 360px に「読み込み中…」が 2 つ入らないので
 * 短い「…」にし、全文はホバー（title = CMP_PENDING_TITLE）。描画域の右上にも「更新中…」が出る（cmpStatus の busy）
 */
export const CMP_PENDING_TEXT = '…';
export const CMP_PENDING_TITLE = '読み込み中';

/**
 * 読み取りの 1 行（カーソルの足、無ければ最新の足。系列ごとの値は defs の順・値なしは —）。pending = 口がまだ何も読めずに
 * 読み中の系列の種類（IV と先物の片方が先に読めたとき・HV の日次が読み中のとき、その系列の値の所を「読み込み中…」に。
 * #439 レビュー N8）
 */
export function cmpReadout(
  axis: CmpAxis,
  tf: IvTf,
  defs: readonly CmpSeriesDef[],
  lines: readonly CmpLine[],
  cursor: number | null,
  pending: ReadonlySet<CmpKind> = NO_PENDING,
): CmpReadout {
  const n = axis.bars.length;
  const i = cursor === null ? n - 1 : Math.min(Math.max(Math.round(cursor), 0), n - 1);
  const b = axis.bars[i];
  const lineOf = (k: string) => lines.find((l) => l.key === k);
  const items = defs.map((d) => {
    const l = lineOf(d.key);
    const v = b && l ? (l.values[i] as number) : Number.NaN;
    const wait = pending.has(d.kind);
    return {
      key: d.key,
      name: d.name,
      short: d.short,
      cls: d.cls,
      thin: d.thin,
      text: wait ? CMP_PENDING_TEXT : Number.isNaN(v) ? DASH : unitOf(d.unit).fmt(v),
      pending: wait,
    };
  });
  return {
    time: b ? ivTimeText(b.t, tf) : DASH,
    items,
    progress: !!b && lines.some((l) => l.prog[i] === 1),
  };
}

/** 口の読み込みの状態（name = 系列の名前。hasData = 読めたものがある） */
export interface CmpSourceState {
  name: string;
  /**
   * 横軸の足を作る口か（IV・先物の足の口 = true。HV の日次 = false）。読み中・失敗・空の判定はこの口で見る（日次だけ
   * 読めていても横軸の足が無いので描けない）
   */
  axis: boolean;
  hasData: boolean;
  loading: boolean;
  /** 読み中の側（left = 左の追加。無ければ null） */
  pendingSide?: string | null;
  failed: boolean;
  failedSide: string | null;
}

export interface CmpStatusView {
  kind: 'loading' | 'failed' | 'empty' | 'ready';
  /** 右上に出す「〈名前〉を読めません」の名前（読めた系列は描く） */
  failedNames: string[];
  /** 左の追加の失敗（左上の「過去を読めません」） */
  leftFailed: boolean;
  /** 読み中のバッジ（足があるとき） */
  busy: 'left' | 'right' | null;
}

/**
 * 読み込みの状態: 横軸の足の口（axis）がどれも読めていなければ、足の口のどれかが読み中（か、どれも失敗していない）→ loading、
 * 足の口が全部失敗 → failed（全部を読み直す）。HV の日次だけ読めていても描けないので同じ（#439 レビュー B1）。足の口が読めて
 * いれば、横軸の足が 0 本 → empty、ほかは ready（読めないまま失敗した口と左以外の失敗の口の名前を failedNames に）
 */
export function cmpStatus(sources: readonly CmpSourceState[], bars: number): CmpStatusView {
  const axisSrc = sources.filter((s) => s.axis);
  const any = axisSrc.some((s) => s.hasData);
  const failedNames = sources
    .filter((s) => s.failed && (!s.hasData || s.failedSide !== 'left'))
    .map((s) => s.name);
  const leftFailed = sources.some((s) => s.failed && s.hasData && s.failedSide === 'left');
  // 読み中のバッジ: 読めた口の追加の読み込みと、まだ何も読めていない口の読み込み（IV と先物の片方が先に読めたとき・
  // HV の日次が読み中のとき。レビュー N8）。後者は右上の「更新中…」
  const loadingWith = sources.filter((s) => s.loading && (s.hasData || any));
  const busy =
    loadingWith.length === 0
      ? null
      : loadingWith.some((s) => s.pendingSide === 'left')
        ? 'left'
        : 'right';
  if (!any) {
    const kind =
      axisSrc.some((s) => s.loading) || !axisSrc.some((s) => s.failed) ? 'loading' : 'failed';
    return {
      kind,
      failedNames: kind === 'failed' ? failedNames : [],
      leftFailed: false,
      busy: null,
    };
  }
  return { kind: bars === 0 ? 'empty' : 'ready', failedNames, leftFailed, busy };
}

/**
 * 一部の系列の失敗の札の文（「先物を読めません」「HV を読めません」「先物・HV を読めません」）。名前が英数字で終われば
 * 「を」の前に半角の空き（文書の書き方と同じ）
 */
export function cmpFailedText(names: readonly string[]): string {
  const s = names.join('・');
  return `${s}${/[A-Za-z0-9]$/.test(s) ? ' ' : ''}を読めません`;
}

/** HV だけのとき、横軸に使う IV の足の口の名前（失敗の札「HV の横軸の足を読めません」。IV は選んでいないので「IV」と書かない） */
export const CMP_HV_AXIS_NAME = 'HV の横軸の足';

/** ⓘ の操作の説明 */
export const CMP_HINT =
  'ひな形か [IV] [先物] [HV] で重ねる系列を選ぶ（3 本まで・単位は % と円の 2 種まで） · ⋯（系列の設定）で系列ごとの値（始・高・安・終）・移動平均（SMA / EMA と期間）・同じ種類の 2 本目（設定違いで 2 本まで・細い線） · ドラッグ / 1 本指でパン · ホイール / ピンチで拡大 · ダブルタップ / R で初期表示 · ホバー / タップの十字線で足を読む（交点をドラッグで動かす・ほかの所のタップで消す） · , . で 1 本ずつ';
/** ⓘ のデータの説明 */
export const CMP_NOTE =
  'IV = ATM IV（30 日固定・%）、先物 = 先物の足の値（既定は終値。円）、HV(N) = 同じ限月のフォワードの 1 営業日の対数変化の直近 N 本から求めた実現ボラ（年 245 取引日・%。AI の IV の統計と同じ計算）。HV は日次の値（1 日 1 個）を、どの足でもその足の取引日の値で並べる（週足・月足は期間の最後の日）。確定前の日は今の板の先物の値を仮の終値にした値で、薄く描く。祝日取引の日は HV が無い。移動平均の期間は IV・先物が足の本数、HV が日数（値のある日を数える。週足・月足は期間の最後の日の値）で、先頭の期間に満たない所は描かない。縦軸は % が左・円が右。読むのは開いたとき・⟳・左右の端へパンしたときだけ（IV 推移・先物推移とは足・表示範囲が別）';
/** 描画域の名前（role="application"） */
export const CMP_PLOT_LABEL = '比較のグラフ（矢印でパン・+ − で拡大・, . で足を読む）';
/** 1〜5 の行き先の枠の名前 */
export const CMP_FOCUS_LABEL = '比較の図';
