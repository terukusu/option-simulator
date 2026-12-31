// dev サーバーで合成の板（fixtures/synthetic/）を `/fixtures/<name>.json` で配る Vite プラグイン。
// apply: 'serve' なのでビルド（dist/）には入らない。許可リストの名前だけを配り、
// fixtures/local/（実データの dump・--wide の出力）は配らない（手元の JSON は画面のファイル選択で読む）。
// Node の型（@types/node）を入れていないので、型検査の対象外の .mjs に置く（型は devFixtures.d.mts）。
// IV 推移（#79）の合成の応答も `/fixtures/atm_iv?tf=&start=&end=` で配る（`/api/atm_iv` と同じ形。架空の値。種つきの
// 決まった関数なので、同じ要求には同じ応答）。Docker の context の許可リストの 1 本なので別ファイルにしない。
// 先物推移（#190）の合成の応答も `/fixtures/future_bars?tf=&start=&end=` で配る（`/api/future_bars` と同じ形。架空の値。
// 合成の板 latest の先物の値で終わる決まった関数。既定の 1 時間足の範囲に限月交代（取引最終日の 17:00）を 1 回含む）。
// 銘柄の推移（#319）の合成の応答も `/fixtures/option_bars?ltd=&k=&type=&tf=` で配る（`/api/option_bars` と同じ形・同じ
// 検査。架空の値 = 合成の先物と IV から Black-76 で作る。気配の無い約定だけの足の塊・まばらな約定・bid_iv だけ欠けた足を含む）。
// 当て直しの r・g（#387）も `/fixtures/jscc_factors?date=&p=` で同じ合成のシナリオから配る。
// JSCC の VaR パラメータ（#382）の合成の応答も `/fixtures/jscc_scenarios?date=&i=` で配る（`/api/jscc_scenarios` と同じ形・
// 同じ検査。架空の値 = 合成の先物と Black-76 と種つき乱数のシナリオ）。合成の板 latest の基準日（SYNTH_JSCC_DATE）だけ
// ok、ほかの日は not_ready（両方の表示を dev で見る）。生成はこのファイルの中に閉じる（tests/ を import しない）。
// 日次の値（#152）の合成の応答も `/fixtures/atm_daily` で配る（`/api/atm_daily` と同じ形。架空の値。種つき。#439 で先物の水準を
// 合成の板の先物にそろえた = 比較の確定前の HV が跳ばない）。
// AI の中継（#135）の偽の応答も `/fixtures/ai/status`・`/fixtures/ai/messages`（偽の SSE。Anthropic を呼ばない）で配る。
// 環境変数 DEV_NO_BOARD=1 のときは板（`/fixtures/<name>.json`）を 404 にする（#411。板が無いときに手入力で始める画面を
// dev で見る。最後に取れた板のフォールバックを使わないよう、プライベートウインドウか保存を消して開く）。
// 環境変数 DEV_SETTLEMENT=1 のときは板を 404 にし、合成の清算値の板（`/fixtures/settlement_chain.json`。
// scripts/synthBoard.ts の buildSettlementChainJson が `npm run fixtures` で作るファイル）を配る（#415。今の板が取れないときの
// 清算値の板のフォールバックを dev で見る。保存した最後の板が新しければそちらが出るので、プライベートウインドウか保存を消して開く）。
// それ以外のときは清算値の板も 404（板が取れないときは保存した板・板なしの今の画面）。
// 環境変数 DEV_INDEX_BARS=1 のときは先物推移の足（`/fixtures/future_bars`）に `instrument: "index"` を付ける（#451。足は同じ
// 合成。公開の取得元の指数の足 = 日経225 の値の表示を dev で見る）。
// 画像の読み取り（#318）は `/fixtures/ai/read_positions`（合成の結果 SYNTH_READ_RESULT を返す。画像は読まずに捨てる）。
// 診断 = 考え中 → 文（事前計算の値を書き写す）、追加の質問 = tool_use（evaluate_scenario）→ ツールの結果を受けて文。
// 「ヘッジ」を含む質問はツール propose_position（#139）→ 提案のカード。
// 質問に「切断」を含むと done の無いまま終える（画面の incomplete の確認用）。遅れつき（進み具合の表示の確認用）。

import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const syntheticDir = join(
  resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  'fixtures',
  'synthetic',
);

/** 配る板の名前（scripts/synthBoard.ts の SPECS と同じ） */
export const SERVED_FIXTURES = ['latest', 'night_early', 'pre_open'];
/** 合成の清算値の板の名前（#415。DEV_SETTLEMENT=1 のときだけ配る） */
export const SETTLEMENT_FIXTURE = 'settlement_chain';

const FIXTURE_PATH = /^\/fixtures\/([a-z_]+)\.json$/;
const ATM_IV_PATH = '/fixtures/atm_iv';

// ---- IV 推移の合成の応答（#79。架空の値）
/** 合成の板（latest）の snapshot_at を「今」とする（UNIX 秒） */
export const SYNTH_IV_NOW = Date.parse('2026-10-13T21:31:00+09:00') / 1000;
/** 表の最後の行 = 今の 50 分前（表は毎時 45 分に作られる想定） */
export const SYNTH_IV_LAST_AT = SYNTH_IV_NOW - 50 * 60;
/** 合成のデータの始まり（これより前は行が無い） */
export const SYNTH_IV_FIRST = Date.parse('2025-04-01T00:00:00+09:00') / 1000;
const DAY = 86400;
const JST = 9 * 3600;
/** start の下限（サーバーの ATM_IV_EPOCH_ISO） */
const IV_EPOCH = Date.parse('2010-01-01T00:00:00Z') / 1000;
/** 1 回の最大の日数（サーバーの ATM_IV_TIMEFRAMES） */
const IV_MAX_DAYS = { '1m': 3, '1h': 100, '1d': 400 };
/** 取引の無い平日（同梱の取引カレンダーの is_trading_day = false。合成の行もこの日は作らない） */
const NON_TRADING = new Set(
  JSON.parse(
    readFileSync(
      join(
        resolve(dirname(fileURLToPath(import.meta.url)), '..'),
        'data',
        'calendar',
        'calendar.json',
      ),
      'utf8',
    ),
  )
    .days.filter((d) => !d.is_trading_day)
    .map((d) => d.date),
);
const tradingDay = (day) => {
  const wd = (((day + 4) % 7) + 7) % 7;
  return (
    wd !== 0 && wd !== 6 && !NON_TRADING.has(new Date(day * DAY * 1000).toISOString().slice(0, 10))
  );
};
/** 足ごとの (読む足の秒, 右端の 1 回分の日数)（api/src/simulator_api/settings.py と画面の 1 回分） */
const IV_TF = { '1m': [60, 3], '1h': [3600, 60], '1d': [3600, 365] };

/** 0〜1 の決まった値（分の通し番号から） */
function hash01(n) {
  let a = (n * 2654435761) >>> 0;
  a = Math.imul(a ^ (a >>> 15), a | 1);
  a ^= a + Math.imul(a ^ (a >>> 7), a | 61);
  return ((a ^ (a >>> 14)) >>> 0) / 4294967296;
}

/** その分に行があるか（取引日の日中 08:45〜15:45・夜間 17:00〜翌 06:00） */
function inSession(t) {
  const j = t + JST;
  const day = Math.floor(j / DAY);
  const min = Math.floor((j - day * DAY) / 60);
  if (min >= 525 && min < 945) return tradingDay(day);
  if (min >= 1020) return tradingDay(day);
  // 夜間の後半（0:00〜6:00）は前の日が取引日のとき
  if (min < 360) return tradingDay(day - 1);
  return false;
}

/** その分の iv30（%。深夜 02:00〜02:59 は NULL = 欠け） */
function ivAt(t) {
  const m = Math.floor(t / 60);
  const min = Math.floor(((t + JST) % DAY) / 60);
  if (min >= 120 && min < 180) return null;
  const tau = 2 * Math.PI;
  const spike = (at, width, height) => height * Math.exp(-(((t - at) / width) ** 2));
  const v =
    19 +
    3.5 * Math.sin((tau * t) / (DAY * 37)) +
    1.4 * Math.sin((tau * t) / (DAY * 4.3)) +
    0.35 * Math.sin((tau * t) / 1800) +
    0.5 * (hash01(m) - 0.5) +
    spike(Date.parse('2026-08-05T10:00:00+09:00') / 1000, DAY * 2, 11) +
    spike(Date.parse('2026-10-09T09:00:00+09:00') / 1000, DAY * 0.6, 6);
  return Math.round(v * 1e4) / 1e4;
}

/** 取引日（JST + 7 時間の日付から土日・取引の無い平日を飛ばした最初の日）の 00:00 JST（UNIX 秒） */
function tradingDayStart(t) {
  let day = Math.floor((t + JST + 7 * 3600) / DAY);
  while (!tradingDay(day)) day++;
  return day * DAY - JST;
}

const jstIso = (t) => `${new Date((t + JST) * 1000).toISOString().slice(0, 19)}+09:00`;

/**
 * `/api/atm_iv` と同じ形の合成の応答。range が無ければ右端（end = 今の UTC の日の翌 0 時、start = end − 1 回分）。
 * 束ね方はサーバーと同じ（open / close = 最初 / 最後の NULL でない値、high / low = 最大 / 最小、全部 NULL の足は返さない、
 * 日足は取引日に束ねて読んだ先頭の取引日を出さない）。
 */
const synthCache = new Map();
export function synthAtmIv(tf, range = null, now = SYNTH_IV_NOW) {
  const key = `${tf} ${range?.start} ${range?.end} ${now}`;
  if (!synthCache.has(key)) {
    if (synthCache.size > 32) synthCache.clear();
    synthCache.set(key, buildSynthAtmIv(tf, range, now));
  }
  return synthCache.get(key);
}

function buildSynthAtmIv(tf, range, now) {
  const spec = IV_TF[tf];
  if (!spec) return null;
  const [step, chunk] = spec;
  const end = range ? range.end : (Math.floor(now / DAY) + 1) * DAY;
  const start = range ? range.start : end - chunk * DAY;
  const readStart = tf === '1d' ? start - 10 * DAY : start;
  const readEnd = Math.min(tf === '1d' ? end + DAY : end, SYNTH_IV_LAST_AT + 1);
  const bars = [];
  let lastAt = null;
  let cur = null;
  for (let t = Math.max(readStart, SYNTH_IV_FIRST); t < readEnd; t += 60) {
    if (!inSession(t)) continue;
    if (t >= start && t < end) lastAt = t;
    const v = ivAt(t);
    const key = tf === '1d' ? tradingDayStart(t) : Math.floor(t / step) * step;
    if (!cur || cur.key !== key) {
      cur = { key, o: null, h: null, l: null, c: null };
      bars.push(cur);
    }
    if (v === null) continue;
    if (cur.o === null) cur.o = v;
    cur.h = cur.h === null ? v : Math.max(cur.h, v);
    cur.l = cur.l === null ? v : Math.min(cur.l, v);
    cur.c = v;
  }
  let out = bars.filter((b) => b.h !== null);
  if (tf === '1d') {
    const first = tradingDayStart(readStart - 1);
    out = out.filter((b) => b.key > first && b.key >= start && (end >= now || b.key < end));
  }
  return {
    schema_version: 1,
    tf,
    start: jstIso(start),
    end: jstIso(Math.min(end, Math.floor(now))),
    last_at: lastAt === null ? null : jstIso(lastAt),
    bars: out.map((b) => ({ t: jstIso(b.key), o: b.o, h: b.h, l: b.l, c: b.c })),
  };
}

/** `?tf=&start=&end=` を読む（形が違えば null = 400） */
export function atmIvQuery(url) {
  const q = new URLSearchParams(url.split('?')[1] ?? '');
  const tf = q.get('tf') ?? '';
  if (!(tf in IV_TF)) return null;
  const s = q.get('start');
  const e = q.get('end');
  if ((s === null) !== (e === null)) return null;
  if (s === null || e === null) return { tf, range: null };
  // サーバー（api/src/simulator_api/atm_iv.py の parse_request）と同じ検査: オフセット付き・UTC の 0 時ちょうど・
  // 2010-01-01 ≤ start < end・end は今の UTC の日の翌 0 時に縮め、縮めた後の end − start が 1 回の最大以下（#79 段 C。
  // 画面の追加読み込みの範囲の誤りを dev で 400 にする）
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/;
  if (!iso.test(s) || !iso.test(e)) return null;
  const start = Date.parse(s) / 1000;
  const end0 = Date.parse(e) / 1000;
  if (!Number.isFinite(start) || !Number.isFinite(end0)) return null;
  if (start % DAY !== 0 || end0 % DAY !== 0) return null;
  const end = Math.min(end0, (Math.floor(SYNTH_IV_NOW / DAY) + 1) * DAY);
  if (start < IV_EPOCH || !(start < end) || end - start > IV_MAX_DAYS[tf] * DAY) return null;
  return { tf, range: { start, end } };
}

// ---- 先物推移の合成の応答（#190。架空の値）
const FUTURE_BARS_PATH = '/fixtures/future_bars';
/**
 * 合成の板 latest の先物の値（「今」の値。架空）。初めて使うときに読む（import では読まない = イメージのビルドには
 * fixtures/ が入らない。.dockerignore）
 */
let synthFutPrice = null;
function futNowPrice() {
  synthFutPrice ??= JSON.parse(readFileSync(join(syntheticDir, 'latest.json'), 'utf8')).future
    .price;
  return synthFutPrice;
}
/** 表の最後の行 = 今の 2 分前（先物は毎分取り込む想定） */
export const SYNTH_FUT_LAST_AT = SYNTH_IV_NOW - 2 * 60;
/** 限月交代の跳び（新しい限月 / 古い限月 − 1。架空） */
export const SYNTH_FUT_ROLL_JUMP = 0.003;

/** t（UNIX 秒）の限月（取引日以後に取引最終日がある最初の四半期限月。YYYY-MM） */
const futContractMemo = new Map();
function futContractOf(t) {
  // 取引日の候補（JST + 7 時間の日付）ごとに 1 回だけ求める
  const memoKey = Math.floor((t + JST + 7 * 3600) / DAY);
  const hit = futContractMemo.get(memoKey);
  if (hit) return hit;
  const m = contractOfDay((tradingDayStart(t) + JST) / DAY);
  futContractMemo.set(memoKey, m);
  return m;
}

function contractOfDay(day) {
  const y0 = new Date(day * DAY * 1000).getUTCFullYear();
  for (let y = y0; y <= y0 + 1; y++) {
    for (const m of [3, 6, 9, 12]) {
      if (lastTradingDayOf(y, m) >= day) return `${y}-${String(m).padStart(2, '0')}`;
    }
  }
  return `${y0 + 1}-03`;
}

/** その分の先物の値（円。今の限月の値で今の値に終わる。古い限月は SYNTH_FUT_ROLL_JUMP だけ低い） */
function futAt(t, m, nowM) {
  const tau = 2 * Math.PI;
  const f = (x) =>
    0.045 * Math.sin((tau * x) / (DAY * 41)) +
    0.012 * Math.sin((tau * x) / (DAY * 3.7)) +
    0.0012 * Math.sin((tau * x) / 2400);
  const noise = 0.0006 * (hash01(Math.floor(t / 60) + 7) - 0.5);
  const level = futNowPrice() * Math.exp(f(t) - f(SYNTH_IV_NOW) + noise);
  const v = m === nowM ? level : level / (1 + SYNTH_FUT_ROLL_JUMP);
  return Math.round(v / 5) * 5;
}

/**
 * `/api/future_bars` と同じ形の合成の応答（架空の値）。足の作り・範囲・日足の規則は synthAtmIv と同じ（欠けは無い）。
 * 各足に限月 m（日足はその取引日の限月）
 */
const futCache = new Map();
export function synthFutureBars(tf, range = null, now = SYNTH_IV_NOW) {
  const key = `${tf} ${range?.start} ${range?.end} ${now}`;
  if (!futCache.has(key)) {
    if (futCache.size > 32) futCache.clear();
    futCache.set(key, buildSynthFutureBars(tf, range, now));
  }
  return futCache.get(key);
}

function buildSynthFutureBars(tf, range, now) {
  const spec = IV_TF[tf];
  if (!spec) return null;
  const [step, chunk] = spec;
  const end = range ? range.end : (Math.floor(now / DAY) + 1) * DAY;
  const start = range ? range.start : end - chunk * DAY;
  const readStart = tf === '1d' ? start - 10 * DAY : start;
  const readEnd = Math.min(tf === '1d' ? end + DAY : end, SYNTH_FUT_LAST_AT + 1);
  const nowM = futContractOf(SYNTH_IV_NOW);
  const bars = [];
  let lastAt = null;
  let cur = null;
  for (let t = Math.max(readStart, SYNTH_IV_FIRST); t < readEnd; t += 60) {
    if (!inSession(t)) continue;
    if (t >= start && t < end) lastAt = t;
    const m = futContractOf(t);
    const v = futAt(t, m, nowM);
    const k = tf === '1d' ? tradingDayStart(t) : Math.floor(t / step) * step;
    if (!cur || cur.key !== k) {
      cur = { key: k, o: v, h: v, l: v, c: v, m };
      bars.push(cur);
      continue;
    }
    cur.h = Math.max(cur.h, v);
    cur.l = Math.min(cur.l, v);
    cur.c = v;
  }
  let out = bars;
  if (tf === '1d') {
    const first = tradingDayStart(readStart - 1);
    out = out.filter((b) => b.key > first && b.key >= start && (end >= now || b.key < end));
  } else {
    out = out.filter((b) => b.key >= start && b.key < end);
  }
  return {
    schema_version: 1,
    tf,
    start: jstIso(start),
    end: jstIso(Math.min(end, Math.floor(now))),
    last_at: lastAt === null ? null : jstIso(lastAt),
    bars: out.map((b) => ({ t: jstIso(b.key), o: b.o, h: b.h, l: b.l, c: b.c, m: b.m })),
  };
}

// ---- 銘柄の推移の合成の応答（#319。架空の値）
const OPTION_BARS_PATH = '/fixtures/option_bars';
/** 1 銘柄が載る期間（取引最終日の何日前から。サーバーは 100 日前から読む） */
const OPT_LIFE_DAYS = 60;
/** 気配の無い約定だけの足の塊（急落の日の欠けの見本。この日の日中） */
export const SYNTH_OPT_NOQUOTE_DAY = '2026-10-09';

/** 標準正規の分布関数（Abramowitz–Stegun 7.1.26。表示用の合成の値なので精度は足りる） */
function normCdf(x) {
  const t = 1 / (1 + (0.3275911 * Math.abs(x)) / Math.SQRT2);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** Black-76（金利 0）の値段 */
function black76(f, k, years, sigma, call) {
  const sd = sigma * Math.sqrt(Math.max(years, 1e-6));
  const d1 = Math.log(f / k) / sd + sd / 2;
  const d2 = d1 - sd;
  return call ? f * normCdf(d1) - k * normCdf(d2) : k * normCdf(-d2) - f * normCdf(-d1);
}

/** 呼値（100 円以下 1 円、それより上 5 円。表示用の近似） */
const tick = (v) => (v <= 100 ? 1 : 5);

/**
 * その分の気配（mid・bid・ask・bid_iv・ask_iv）と約定の候補。値段は合成の先物（futAt）と iv30 にスキューを足した IV から
 * Black-76。0.5 円未満は気配なし
 */
function optQuoteAt(t, ltdClose, k, call, nowM) {
  const f = futAt(t, nowM, nowM);
  const years = (ltdClose - t) / (365 * DAY);
  const atm = (ivAt(t) ?? 19) / 100;
  const sigma = Math.max(0.05, atm * (1 - 0.9 * Math.log(k / f)));
  const mid = black76(f, k, years, sigma, call);
  if (!(mid >= 0.5)) return null;
  const tk = tick(mid);
  const half = Math.max(tk, mid * 0.03);
  const bid = Math.max(tk, Math.floor((mid - half) / tk) * tk);
  const ask = Math.ceil((mid + half) / tk) * tk;
  const ivPt = sigma * 100;
  return { mid: (bid + ask) / 2, bid, ask, bidIv: ivPt - 0.4, askIv: ivPt + 0.4, ivPt };
}

/** `?ltd=&k=&type=&tf=` を読む（サーバーの option_bars.parse_request と同じ検査。形が違えば null = 400） */
export function optionBarsQuery(url) {
  const q = new URLSearchParams(url.split('?')[1] ?? '');
  const one = (name) => {
    const v = q.getAll(name);
    return v.length === 1 ? v[0] : null;
  };
  const ltd = one('ltd');
  const k = one('k');
  const type = one('type');
  const tf = one('tf');
  if (ltd === null || !/^\d{4}-\d{2}-\d{2}$/.test(ltd)) return null;
  if (new Date(`${ltd}T00:00:00Z`).toISOString().slice(0, 10) !== ltd) return null;
  if (k === null || !/^[1-9]\d{0,6}$/.test(k)) return null;
  if (type !== 'call' && type !== 'put') return null;
  if (tf !== '1h' && tf !== '1d') return null;
  return { ltd, k: Number(k), type, tf };
}

/**
 * `/api/option_bars` と同じ形の合成の応答（架空の値）。1 時間足は表の行と同じ作り（気配のある分の mid の始高安終、
 * 足の終わりの bid / ask / IV、足の中の最後の約定）、日足は取引日に束ねる（サーバーの daily_bars と同じ規則）。
 * 今（SYNTH_IV_LAST_AT）より後の足は無い
 */
const optCache = new Map();
export function synthOptionBars(ltd, k, type, tf, now = SYNTH_IV_NOW) {
  const key = `${ltd} ${k} ${type} ${tf} ${now}`;
  if (!optCache.has(key)) {
    if (optCache.size > 32) optCache.clear();
    optCache.set(key, buildSynthOptionBars(ltd, k, type, tf, now));
  }
  return optCache.get(key);
}

function buildSynthOptionBars(ltd, k, type, tf, now) {
  const ltdDay = Date.parse(`${ltd}T00:00:00Z`) / 1000 / DAY;
  const ltdClose = ltdDay * DAY - JST + (15 * 60 + 45) * 60;
  const start = Math.max((ltdDay - OPT_LIFE_DAYS) * DAY - JST, SYNTH_IV_FIRST);
  const end = Math.min((ltdDay + 1) * DAY - JST, Math.floor(now / 60) * 60 - 50 * 60);
  const call = type === 'call';
  const nowM = futContractOf(SYNTH_IV_NOW);
  const noQuoteFrom = Date.parse(`${SYNTH_OPT_NOQUOTE_DAY}T08:45:00+09:00`) / 1000;
  const noQuoteTo = Date.parse(`${SYNTH_OPT_NOQUOTE_DAY}T15:45:00+09:00`) / 1000;
  const hours = [];
  let cur = null;
  // 5 分ごとに見る（表示用。表は毎分の行から作る）
  for (let t = start; t < end; t += 300) {
    if (!inSession(t)) continue;
    const h = Math.floor(t / 3600) * 3600;
    if (!cur || cur.t !== h) {
      cur = {
        t: h,
        o: null,
        h: null,
        l: null,
        c: null,
        q: null,
        trade: null,
        tradeIv: null,
        last: t,
      };
      hours.push(cur);
    }
    cur.last = t;
    const q = optQuoteAt(t, ltdClose, k, call, nowM);
    if (!q) continue;
    const noQuote = t >= noQuoteFrom && t < noQuoteTo;
    // 約定はまばら（足の 3 割ほど。気配の無い塊の中は毎足）
    const hn = Math.floor(t / 3600);
    const traded = noQuote
      ? Math.floor(t / 300) % 12 === 6
      : Math.floor(t / 300) % 12 === 9 && hash01(hn + 11) < 0.3;
    if (traded) {
      const px = Math.max(1, Math.round(q.mid / tick(q.mid)) * tick(q.mid));
      cur.trade = px;
      cur.tradeIv = Math.round((q.ivPt + 0.6 * (hash01(hn + 29) - 0.5)) * 100) / 100;
    }
    if (noQuote) continue;
    cur.o ??= q.mid;
    cur.h = Math.max(cur.h ?? q.mid, q.mid);
    cur.l = Math.min(cur.l ?? q.mid, q.mid);
    cur.c = q.mid;
    cur.q = q;
  }
  let lastAt = null;
  const hourly = [];
  for (const b of hours) {
    const quoted = b.q !== null;
    if (!quoted && b.trade === null) continue;
    lastAt = b.last;
    const hn = Math.floor(b.t / 3600);
    // bid_iv だけ欠けた足（足の 5% ほど）
    const bidIvGone = hash01(hn + 47) < 0.05;
    hourly.push({
      t: b.t,
      o: quoted ? b.o : null,
      h: quoted ? b.h : null,
      l: quoted ? b.l : null,
      c: quoted ? b.c : null,
      bid: quoted ? b.q.bid : null,
      ask: quoted ? b.q.ask : null,
      bid_iv: quoted && !bidIvGone ? Math.round(b.q.bidIv * 100) / 100 : null,
      ask_iv: quoted ? Math.round(b.q.askIv * 100) / 100 : null,
      trade: b.trade,
      trade_iv: b.trade === null ? null : b.tradeIv,
    });
  }
  let bars = hourly;
  if (tf === '1d') {
    const days = new Map();
    for (const b of hourly) {
      const d = tradingDayStart(b.t);
      if (!days.has(d)) days.set(d, []);
      days.get(d).push(b);
    }
    bars = [...days.entries()].map(([d, bs]) => {
      const q = bs.filter((b) => b.o !== null);
      const tr = bs.filter((b) => b.trade !== null);
      const last = q.at(-1);
      return {
        t: d,
        o: q.length ? q[0].o : null,
        h: q.length ? Math.max(...q.map((b) => b.h)) : null,
        l: q.length ? Math.min(...q.map((b) => b.l)) : null,
        c: last ? last.c : null,
        bid: last ? last.bid : null,
        ask: last ? last.ask : null,
        bid_iv: last ? last.bid_iv : null,
        ask_iv: last ? last.ask_iv : null,
        trade: tr.length ? tr.at(-1).trade : null,
        trade_iv: tr.length ? tr.at(-1).trade_iv : null,
      };
    });
  }
  return {
    schema_version: 1,
    tf,
    ltd,
    k,
    type,
    last_at: lastAt === null ? null : jstIso(lastAt),
    bars: bars.map((b) => ({ ...b, t: jstIso(b.t) })),
  };
}

// ---- 日次の値の合成の応答（#152。架空の値）
const ATM_DAILY_PATH = '/fixtures/atm_daily';
/** 合成の日次の値の始まり（JST の日付の通し番号 = UTC の 1970-01-01 からの日数） */
const DAILY_FIRST_DAY = Date.parse('2024-04-01T00:00:00Z') / 1000 / DAY;
const dayIso = (day) => new Date(day * DAY * 1000).toISOString().slice(0, 10);

/** その月の取引最終日（第 2 金曜 = SQ 日を取引日へ繰り上げた日の前の取引日。日の通し番号） */
function lastTradingDayOf(year, month) {
  const first = Date.UTC(year, month - 1, 1) / 1000 / DAY;
  const wd = (((first + 4) % 7) + 7) % 7;
  let sq = first + ((5 - wd + 7) % 7) + 7;
  while (!tradingDay(sq)) sq--;
  let ltd = sq - 1;
  while (!tradingDay(ltd)) ltd--;
  return ltd;
}

/** day 以後で最初の取引最終日と、その次の月の取引最終日（日の通し番号） */
function contractMonths(day) {
  const d = new Date(day * DAY * 1000);
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth() + 1;
  let l1 = lastTradingDayOf(y, m);
  if (l1 < day) {
    m = m === 12 ? 1 : m + 1;
    if (m === 1) y++;
    l1 = lastTradingDayOf(y, m);
  }
  const [y2, m2] = m === 12 ? [y + 1, 1] : [y, m + 1];
  return [l1, lastTradingDayOf(y2, m2)];
}

/** 標準正規の決まった値（Box–Muller。2 つの hash01 から） */
function gauss(n) {
  const u = Math.max(hash01(n * 2 + 1), 1e-12);
  const v = hash01(n * 2 + 2);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * `/api/atm_daily` と同じ形の合成の応答（架空の値）。取引日だけ（土日・同梱のカレンダーの取引の無い日は行なし）、
 * 範囲の終わり = now の JST の日付（8:00 前は前日。含まない）。原資産は 1 日 1.1% 前後の種つきの酔歩、IV は下げで
 * 上がる架空の反応（1% の下げで約 1 pt）と平均への回帰。1 / 2 限月は毎月の取引最終日で切り替わる（2 限月 = 1 限月の
 * F の 0.02% 上の架空の値）。v1 / v2（1・2 限月の ATM IV。#307）は iv30 から近い限月ほど大きく離れる架空の値。
 */
let dailyCache = null;
export function synthAtmDaily(now = SYNTH_IV_NOW) {
  if (dailyCache && dailyCache.now === now) return dailyCache.body;
  const local = now + JST;
  let endDay = Math.floor(local / DAY);
  if (local - endDay * DAY < 8 * 3600) endDay--;
  const days = [];
  let s = 30000;
  let iv = 19;
  for (let day = DAILY_FIRST_DAY; day < endDay; day++) {
    if (!tradingDay(day)) continue;
    const r = 0.011 * gauss(day);
    s *= Math.exp(r);
    iv = Math.min(
      60,
      Math.max(
        10,
        iv + 0.12 * (19 - iv) - 100 * r * (r < 0 ? 1.2 : 0.6) + 0.4 * gauss(day + 100000),
      ),
    );
    const [l1, l2] = contractMonths(day);
    const f1 = Math.round(s * 100) / 100;
    days.push({
      d: dayIso(day),
      t: `${dayIso(day)}T15:00:00+09:00`,
      iv: Math.round(iv * 1e4) / 1e4,
      f1,
      l1: dayIso(l1),
      f2: Math.round(s * 1.0002 * 100) / 100,
      l2: dayIso(l2),
      // 1・2 限月の ATM IV（#307。架空: 近い限月ほど iv30 から大きく離れる）
      v1: Math.round((iv + 0.3 * (iv - 19)) * 1e4) / 1e4,
      v2: Math.round((iv - 0.1 * (iv - 19) - 0.3) * 1e4) / 1e4,
    });
  }
  // 水準を今の板の先物にそろえる（#439: 比較の確定前の HV = 今の板の F ÷ 最後の日の f1 が跳ばないように。定数倍なので
  // 対数変化・HV・β・分位は変わらない）
  const k = futNowPrice() / s;
  for (const r of days) {
    r.f1 = Math.round(r.f1 * k * 100) / 100;
    r.f2 = Math.round(r.f2 * k * 100) / 100;
  }
  const body = { schema_version: 1, start: '2010-01-01', end: dayIso(endDay), days };
  dailyCache = { now, body };
  return body;
}

// ---- AI の中継の偽の応答（#135。架空の文。dev サーバーだけ）
const AI_STATUS_PATH = '/fixtures/ai/status';
const AI_MESSAGES_PATH = '/fixtures/ai/messages';
export const SYNTH_AI_STATUS = {
  schema_version: 1,
  enabled: true,
  model: 'claude-opus-5-5',
  credential: 'fake',
  counted: true,
  limit_usd: 3,
  remaining_usd: 2.4,
  resets_at: '2026-10-14T00:00:00+09:00',
};
const AI_READ_PATH = '/fixtures/ai/read_positions';
/**
 * 画像の読み取りの合成の結果（#318。値は架空。合成の板 latest の限月 2026-11 / 2026-12・先物 2026-12 に合わせる）: 5 行・
 * 読めない欄 1 つ（3 行目の建てた日）・年の無い限月 1 つ（5 行目 = 年を補う・板に無い限月で IV 仮）
 */
export const SYNTH_READ_RESULT = {
  schema_version: 1,
  kind: 'positions',
  rows: [
    {
      product: 'op_large',
      expiry_year: 2026,
      expiry_month: 12,
      type: 'P',
      strike: 64000,
      side: 'sell',
      qty: 2,
      price: 1480,
      opened_on: '2026-10-01',
      trade: null,
      opened_time: null,
    },
    {
      product: 'op_large',
      expiry_year: 2026,
      expiry_month: 12,
      type: 'C',
      strike: 70000,
      side: 'sell',
      qty: 2,
      price: 610,
      opened_on: '2026-10-01',
      trade: null,
      opened_time: null,
    },
    {
      product: 'op_large',
      expiry_year: 2026,
      expiry_month: 11,
      type: 'P',
      strike: 62000,
      side: 'buy',
      qty: 1,
      price: 310,
      opened_on: null,
      trade: null,
      opened_time: null,
    },
    {
      product: 'fut_mini',
      expiry_year: 2026,
      expiry_month: 12,
      type: null,
      strike: null,
      side: 'buy',
      qty: 1,
      price: 66500,
      opened_on: '2026-10-02',
      trade: null,
      opened_time: null,
    },
    {
      product: 'op_large',
      expiry_year: null,
      expiry_month: 3,
      type: 'P',
      strike: 60000,
      side: 'sell',
      qty: 1,
      price: 900,
      opened_on: '2026-09-15',
      trade: null,
      opened_time: null,
    },
  ],
  remaining_usd: 2.3,
};
/** 読み取りの合成の応答の待ち（ms。読み取り中の表示を見せる） */
export const SYNTH_READ_DELAY_MS = 600;

/** 偽の SSE の事象の間隔（ms） */
export const SYNTH_AI_STEP_MS = { thinking: 150, writing: 900, chunk: 120 };

const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const thousand = (v) =>
  typeof v === 'number'
    ? `${v < 0 ? '−' : ''}${Math.round(Math.abs(v) / 1000).toLocaleString('en-US')} 千円`
    : '—';

const yenX = (v) =>
  typeof v === 'number'
    ? `${v < 0 ? '−' : ''}${Math.abs(Math.round(v)).toLocaleString('en-US')} 円`
    : '—';
const pct = (v) =>
  typeof v === 'number' ? `${v < 0 ? '−' : v > 0 ? '+' : ''}${Math.abs(v)}%` : '—';

/** 偽の返答の組み立て（要求の本文 → 事象の列。純関数） */
export function synthAiReply(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  const last = msgs.at(-1);
  const blocks = Array.isArray(last?.content) ? last.content : [];
  const result = blocks.find((b) => b?.type === 'tool_result');
  const userText = blocks
    .filter((b) => b?.type === 'text')
    .map((b) => b.text)
    .join('');
  const pre = body?.context?.precomputed ?? {};
  // 添付（#369）: 最後の発言に添付があれば数だけ返す（中身は読まない。架空の文）
  const nImg = blocks.filter((b) => b?.type === 'image').length;
  const nTxt = blocks.filter((b) => b?.type === 'attachment_text').length;
  if (!result && nImg + nTxt > 0) {
    return {
      thinking: '添付を見る',
      text: `画像 ${nImg} 枚・テキストのファイル ${nTxt} 個を受け取りました（合成の応答。中身は読んでいません）。`,
      stop: 'end_turn',
    };
  }
  if (result) {
    let r = {};
    try {
      r = JSON.parse(result.content?.[0]?.text ?? '{}');
    } catch {}
    if (Array.isArray(r?.frames)) {
      // technicals（#200）の結果: 日足の RSI と基準率の件数だけを引く（架空の値）
      const f = r.frames[0] ?? {};
      const br = f.base_rates?.rsi ?? f.base_rates?.all ?? {};
      const tf = { weekly: '週足', daily: '日足', '4h': '4 時間足' }[f.tf] ?? f.tf ?? '—';
      const text = `${tf}の RSI は ${f.rsi?.rsi ?? '—'} です。過去に同じ状態だった後の ${f.horizon_bars ?? '—'} 本先は、中央値 ${pct(br.median_pct)}・下位 10% ${pct(br.p10_pct)}・上位 10% ${pct(br.p90_pct)}（件数 ${br.n ?? '—'}${br.insufficient ? '・サンプル不足' : ''}）で、予想ではなく材料です。`;
      return { thinking: 'ツールの結果を読む', text, stop: 'end_turn' };
    }
    if (r?.data?.iv_now_pct !== undefined) {
      // iv_stats（#138・#158）の結果: 今の IV と 1 年の分位、半分戻しの日数の中央値だけを引く（架空の値）
      const y1 = (r.level?.windows ?? []).find((w) => w?.window === '1y') ?? {};
      const half = r.spikes?.summary?.days_to_half ?? {};
      const text = `今の IV は ${r.data.iv_now_pct}% で、過去 1 年の日次の終値の中で今以下の日は ${y1.percentile_pct ?? '—'}% です。過去のスパイクは山から半分戻すまで中央値 ${half.median_days ?? '—'} 日（${half.n ?? '—'} 回${half.insufficient ? '・サンプル不足' : ''}）で、予想ではなく材料です。`;
      return { thinking: 'ツールの結果を読む', text, stop: 'end_turn' };
    }
    if (Array.isArray(r?.rows) && r?.base) {
      // tail_table の結果（「表で」の見本。#234・#232）: 1 列目の長い 3 列の表（文脈の足の 2 本）と、列の多い表
      // （テール表の行）。数字はどれも文脈・ツールの結果の値なので照合で一致する（点線が付かない）
      const legs = (body?.context?.position?.legs ?? [])
        .filter((l) => l?.product === 'op')
        .slice(0, 2);
      const legRow = (l) => {
        const what = l.side === 'sell' ? 'IV が上がると損が膨らむ足' : '急落のときの損を抑える足';
        return `| ${l.type} ${l.k.toLocaleString('en-US')} の${l.side === 'sell' ? '売り' : '買い'}（期近。${what}） | ${l.price.toLocaleString('en-US')} 円 | ${l.qty} 枚 |`;
      };
      const rows = r.rows;
      const days = typeof r.days === 'number' ? Math.round(r.days * 10) / 10 : null;
      const text = [
        '足ごとに比べると次のとおりです。',
        '| 足 | 建値 | 枚数 |',
        '|---|---:|---:|',
        ...legs.map(legRow),
        '',
        '下げの幅ごとの損益です（Δσ と β は今のシナリオのまま）。',
        `| 条件 | ${rows.map((x) => pct(x.shock_pct)).join(' | ')} |`,
        `|---|${rows.map(() => '---').join('|')}|`,
        `| SQ の損益 | ${rows.map((x) => thousand(x.sq_pnl_yen)).join(' | ')} |`,
        `| ${days ?? '—'} 日後の損益 | ${rows.map((x) => thousand(x.scenario_pnl_yen)).join(' | ')} |`,
        '',
        '下げが深いほど必要証拠金も増え、追証の線に近づきます。',
      ].join('\n');
      return { thinking: 'テール表を表にまとめる', text, stop: 'end_turn' };
    }
    if (Array.isArray(r?.candidates) && typeof r?.structure === 'string') {
      // structure_candidates（形の相談。#20 第 2 弾）の結果: 最初の候補を新しいタブの提案にする（行使価格は simulator が選ぶ）
      const d = r.candidates[0]?.target_abs_delta;
      return {
        thinking: '候補を比べる',
        text: '',
        stop: 'tool_use',
        tool: {
          id: `toolu_dev_${msgs.length}`,
          name: 'propose_position',
          input: {
            target: 'new_tab',
            candidate: {
              structure: r.structure,
              expiry: r.expiry,
              ...(typeof d === 'number' && { abs_delta: d }),
            },
          },
        },
      };
    }
    if (r?.after && Array.isArray(r?.diff)) {
      // propose_position（#139）の結果: 後の満期の最大損失と必要証拠金だけを引く（架空の値）
      const text = `カードの案を入れると、満期の最大損失は ${thousand(r.after.max_loss_yen)}、必要証拠金は ${thousand(r.after.margin_yen)} です。検討の材料にしてください。`;
      return { thinking: 'ツールの結果を読む', text, stop: 'end_turn' };
    }
    const text = `その条件（${pct(r?.scenario?.dx_pct)}・${r?.scenario?.days ?? '—'} 日・IV +${r?.scenario?.iv_shift_pt ?? '—'}pt）の損益は ${thousand(r?.pnl_yen)} です。満期なら ${thousand(r?.expiry_pnl_yen)} です。`;
    return { thinking: 'ツールの結果を読む', text, stop: 'end_turn' };
  }
  if (body?.kind === 'diagnose') {
    // 架空の文（合成の板からの事前計算の値だけを引く。README の画像にも使う）
    const s = pre.position_summary ?? {};
    const rows = pre.tail_table?.rows ?? [];
    const r10 = rows.find((x) => x?.shock_pct === -10) ?? rows[0] ?? {};
    const r20 = rows.find((x) => x?.shock_pct === -20) ?? rows[1] ?? {};
    const bes = Array.isArray(s?.expiry?.breakevens_x) ? s.expiry.breakevens_x : [];
    const sp = s?.scenario_point ?? {};
    const vega = s?.greeks_now?.vega_yen_per_pt;
    const theta = s?.greeks_now?.theta_yen_per_day;
    const calls = pre.margin_summary?.call_levels_x ?? [];
    const text = [
      '## 弱点 1: 急落で損が膨らむ',
      `下の BEP は ${yenX(bes[0])} です。SQ で −10% なら ${thousand(r10.sq_pnl_yen)}、−20% なら ${thousand(r20.sq_pnl_yen)} と、下げるほど損が加速します。`,
      '## 弱点 2: IV の上昇に弱い',
      `V は ${thousand(vega)} / pt で、IV が上がるほど損が出ます。今のシナリオの点（${sp.days ?? '—'} 日後・ΔF ${pct(sp.dx_pct)}）では ${thousand(sp.pnl_yen)} で、下げと IV の上昇が重なると時間の利益を打ち消します。`,
      calls.length > 0 ? '## 弱点 3: 追証の線までの距離' : '## 弱点 3: 時間の経過に頼る',
      calls.length > 0
        ? `余力（概算）が 0 になる原資産は ${calls.map(yenX).join('、')} です。下側の線を越えると、資金を足すか建玉を減らす必要があります。`
        : `Θ は ${thousand(theta)} / 日の受け取りで、利益は時間の経過に頼っています。`,
      '## 確かめるとよいこと',
      '- 急落のプリセットで、追証の線との距離を見る',
      '- 下側にプットの買いを足したヘッジ案をピンで重ねる',
    ].join('\n');
    return { thinking: '事前計算のテール表と格子を見る', text, stop: 'end_turn' };
  }
  if (body?.kind === 'ask') {
    // [AI に聞く]（#136）: 質問の文の見出しと説明の節を引くだけの架空の文（ツールを呼ばない）
    const title = /›「(.+?)」\n/.exec(userText)?.[1] ?? '—';
    const doc = /説明の節: ([^・\n]+)/.exec(userText)?.[1] ?? 'マニュアル';
    const text = [
      `「${title}」は、今のポジションとシナリオから simulator が計算した値です（${doc}）。`,
      'どの足・どの条件から来ているかは、指標 · テールの内訳とテール表で確かめられます。',
    ].join('\n');
    return { thinking: '説明の節を読む', text, stop: 'end_turn' };
  }
  if (body?.kind === 'preset' && body?.topic === 'shape') {
    // 形の相談（#20 第 2 弾）: 2 行目の型の ID と限月で structure_candidates を呼ぶ（距離は simulator が作る）
    const m = /（([a-z_]+)）・限月 (\d{4}-\d{2})/.exec(userText);
    return {
      thinking: 'この形の候補を作る',
      text: '',
      stop: 'tool_use',
      tool: {
        id: `toolu_dev_${msgs.length}`,
        name: 'structure_candidates',
        input: { structure: m?.[1] ?? 'short_strangle', ...(m && { expiry: m[2] }) },
      },
    };
  }
  if (userText.includes('根拠')) {
    // 根拠の節（#322）の見本: 番号と見出しが合う / 番号違い（見出しで引く）/ 無い節 / 章 / 設計書（文字のまま）
    const text = [
      '必要証拠金は概算です。追証までの距離は、追証マップで原資産と IV を同時に動かして見ます（マニュアル 8.5「追証マップ」・8.9「テール表」）。',
      'IV の推移はマニュアルの 10 章、計算の前提は設計書 5.4「スキュー」にあります。',
      '古い節の例: マニュアル 99.1「架空の節」。',
    ].join('\n');
    return { thinking: '根拠の節を示す', text, stop: 'end_turn' };
  }
  if (userText.includes('表で')) {
    // 返答の表（#234）と用語のリンク（#232）の見本: tail_table を呼び、その結果と文脈の足の値で表を書く（下）
    return {
      thinking: '表にまとめる',
      text: '',
      stop: 'tool_use',
      tool: { id: `toolu_dev_${msgs.length}`, name: 'tail_table', input: {} },
    };
  }
  if (userText.includes('ヘッジ')) {
    // ポジションの提案（#139）: 行使価格は simulator に選ばせる（|Δ| 0.05 の put の買いを今のタブに足す）
    return {
      thinking: 'ヘッジの足を探す',
      text: '',
      stop: 'tool_use',
      tool: {
        id: `toolu_dev_${msgs.length}`,
        name: 'propose_position',
        input: {
          target: 'current',
          changes: [{ action: 'add', type: 'P', side: 'buy', abs_delta: 0.05 }],
        },
      },
    };
  }
  if (userText.includes('分位')) {
    // iv_stats（#138・#158）: 今の IV の分位とスパイクの萎み方
    return {
      thinking: 'IV の統計を読む',
      text: '',
      stop: 'tool_use',
      tool: {
        id: `toolu_dev_${msgs.length}`,
        name: 'iv_stats',
        input: { sections: ['level', 'spikes'] },
      },
    };
  }
  if (userText.includes('RSI')) {
    return {
      thinking: 'テクニカルを読む',
      text: '',
      stop: 'tool_use',
      tool: {
        id: `toolu_dev_${msgs.length}`,
        name: 'technicals',
        input: { timeframes: ['daily'] },
      },
    };
  }
  if (userText.includes('切断')) {
    return { thinking: '考える', text: '途中まで書いて', stop: null, cut: true };
  }
  return {
    thinking: '条件を決めてツールを呼ぶ',
    text: '',
    stop: 'tool_use',
    tool: {
      id: `toolu_dev_${msgs.length}`,
      name: 'evaluate_scenario',
      input: { dx_pct: -6, days: 3, iv_shift_pt: 5 },
    },
  };
}

function serveAiMessages(req, res) {
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', (c) => {
    raw += c;
  });
  req.on('end', () => {
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end('{"error":"bad_request"}');
      return;
    }
    const reply = synthAiReply(body);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    const timers = [];
    let closed = false;
    res.on('close', () => {
      closed = true;
      for (const t of timers) clearTimeout(t);
    });
    const at = (ms, fn) =>
      timers.push(
        setTimeout(() => {
          if (!closed) fn();
        }, ms),
      );
    res.write(
      sse('accepted', {
        remaining_usd: SYNTH_AI_STATUS.remaining_usd,
        limit_usd: 3,
        counted: true,
      }),
    );
    const { thinking, writing, chunk } = SYNTH_AI_STEP_MS;
    at(thinking, () => res.write(sse('progress', { phase: 'thinking' })));
    at(thinking * 2, () => res.write(sse('thinking', { text: reply.thinking })));
    let t = writing;
    const content = [{ type: 'thinking', thinking: reply.thinking, signature: 'ZGV2LWZha2U=' }];
    if (reply.text) {
      at(t, () => res.write(sse('progress', { phase: 'writing' })));
      const parts = reply.text.match(/[\s\S]{1,24}/g) ?? [];
      for (const p of parts) {
        t += chunk;
        at(t, () => res.write(sse('text', { text: p })));
      }
      content.push({ type: 'text', text: reply.text });
    }
    if (reply.tool) {
      t += chunk;
      at(t, () => {
        res.write(sse('progress', { phase: 'tool' }));
        res.write(sse('tool_use', reply.tool));
      });
      content.push({ type: 'tool_use', ...reply.tool });
    }
    t += chunk;
    at(t, () => {
      if (!reply.cut) {
        res.write(
          sse('done', {
            stop_reason: reply.stop,
            content,
            remaining_usd: SYNTH_AI_STATUS.remaining_usd - 0.1,
          }),
        );
      }
      res.end();
    });
  });
}

/** 画像の読み取りの合成の応答（形だけ見て画像は読まずに捨てる。中継と同じく JSON の 1 往復） */
function serveReadPositions(req, res) {
  let size = 0;
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', (c) => {
    size += c.length;
    if (size <= 1024 * 1024) raw += c;
  });
  req.on('end', () => {
    let ok = false;
    try {
      const body = JSON.parse(raw);
      const img = body?.image;
      ok =
        body?.schema_version === 1 &&
        (img?.media_type === 'image/png' || img?.media_type === 'image/jpeg') &&
        typeof img?.data === 'string' &&
        img.data.length > 0;
    } catch {
      ok = false;
    }
    raw = '';
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (!ok) {
      res.statusCode = 400;
      res.end('{"error":"bad_request"}');
      return;
    }
    const t = setTimeout(() => res.end(JSON.stringify(SYNTH_READ_RESULT)), SYNTH_READ_DELAY_MS);
    res.on('close', () => clearTimeout(t));
  });
}

// ---- JSCC の VaR パラメータの合成の応答（#382。架空の値）
const JSCC_PATH = '/fixtures/jscc_scenarios';
/** 合成の板 latest（2026-10-13 火曜の夜間）の基準日 = 取引日（10-14）の前営業日 */
export const SYNTH_JSCC_DATE = '2026-10-13';
/** 合成のシナリオの本数（本物と同じ H 1,250・S 172）・信頼水準・ストレスの本数 */
const JSCC_NH = 1250;
const JSCC_NS = 172;
const JSCC_KEY =
  /^(NK225E)-(\d{4})(\d{2})-([CP])-([1-9]\d{0,6})$|^(NK225F|NK225MF|NK225MCF)-(\d{4})(\d{2})$/;
const JSCC_SIZE = { NK225E: 1000, NK225F: 1000, NK225MF: 100, NK225MCF: 10 };

/** `?date=&i=…` を読む（サーバーの jscc.parse_request と同じ形の検査。日付の範囲は見ない）。形が違えば null = 400 */
export function jsccQuery(url) {
  const q = new URLSearchParams(url.split('?')[1] ?? '');
  const dates = q.getAll('date');
  const keys = q.getAll('i');
  if (dates.length !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(dates[0])) return null;
  const date = dates[0];
  if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return null;
  if (keys.length < 1 || keys.length > 64 || new Set(keys).size !== keys.length) return null;
  for (const k of keys) {
    const m = JSCC_KEY.exec(k);
    const month = m ? Number(m[3] ?? m[8]) : 0;
    if (!(month >= 1 && month <= 12)) return null;
  }
  if (new Set(keys.map((k) => k.split('-')[1])).size > 4) return null;
  return { date, keys: [...keys].sort() };
}

/** シナリオ（決まった値）: 原資産の変化率と IV の倍率。H は 2 日の値動き（裾の厚い分布）、S は大きな下げ・上げ */
let jsccScen = null;
function jsccScenarios() {
  if (jsccScen) return jsccScen;
  const ret = [];
  const vol = [];
  for (let j = 0; j < JSCC_NH; j++) {
    const z = gauss(900_000 + j);
    const fat = hash01(910_000 + j) < 0.04 ? 2.5 : 1; // 4% の日は 2.5 倍に動く
    const r = 0.016 * z * fat;
    ret.push(r);
    vol.push(Math.max(0.6, 1 - 4 * r + 0.05 * gauss(920_000 + j)));
  }
  for (let j = 0; j < JSCC_NS; j++) {
    const down = hash01(930_000 + j) < 0.75;
    const r = (down ? -1 : 1) * (0.06 + 0.14 * hash01(940_000 + j));
    ret.push(r);
    vol.push(Math.max(0.6, 1 - 3 * r));
  }
  jsccScen = { ret, vol, types: 'H'.repeat(JSCC_NH) + 'S'.repeat(JSCC_NS) };
  return jsccScen;
}

/** 限月（YYYYMM）の SQ までの年（合成の今から。取引最終日の 15:45 で近似） */
function jsccYears(period) {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(4, 6));
  const ltd = lastTradingDayOf(y, m);
  return Math.max((ltd * DAY - JST + (15 * 60 + 45) * 60 - SYNTH_IV_NOW) / (365 * DAY), 1 / 365);
}

/** 1 銘柄の行（OP = シナリオ後の評価額、先物 = シナリオの損益。1 枚あたりの円の整数）。年が過ぎた限月は null */
function jsccInstrument(key) {
  const m = JSCC_KEY.exec(key);
  if (!m) return null;
  const { ret, vol } = jsccScenarios();
  const f = futNowPrice();
  if (m[1]) {
    const period = `${m[2]}${m[3]}`;
    const years = jsccYears(period);
    if (!(years > 1 / 365)) return null;
    const k = Number(m[5]);
    const call = m[4] === 'C';
    const sigma = (k) => Math.max(0.08, 0.19 * (1 - 0.9 * Math.log(k / f)));
    const after = Math.max(years - 2 / 365, 1 / 365);
    const price = Math.max(1, Math.round(black76(f, k, years, sigma(k), call)));
    const pnl = ret.map((r, j) =>
      Math.max(0, Math.round(black76(f * (1 + r), k, after, sigma(k) * vol[j], call) * 1000)),
    );
    return { aggregation_group: 'IDX_IDX', contract_size: 1000, price, pnl };
  }
  const size = JSCC_SIZE[m[6]];
  return {
    aggregation_group: 'IDX_IDX',
    contract_size: size,
    price: Math.round(f),
    pnl: ret.map((r) => Math.round(f * r * size)),
  };
}

/** `/api/jscc_scenarios` と同じ形の合成の応答（架空の値） */
export function synthJscc(date, keys) {
  if (date !== SYNTH_JSCC_DATE) {
    return { schema_version: 1, status: 'unavailable', reason: 'not_ready', business_date: date };
  }
  const instruments = [];
  const missing = [];
  for (const key of keys) {
    const inst = jsccInstrument(key);
    if (inst) instruments.push({ key, ...inst });
    else missing.push(key);
  }
  return {
    schema_version: 1,
    status: 'ok',
    business_date: date,
    confidence_level: 97.5,
    stress_scenario_number: 2,
    scenario_types: jsccScenarios().types,
    instruments,
    missing,
  };
}

// ---- 当て直しの r・g の合成の応答（#387。架空の値。上の合成のシナリオから作る = F′ = F(1 + ret)、σ′ = σ·vol で、
// r = ln(1 + ret)、g = ln(vol) を 13 節点で同じ値（平行）。合成の板 latest の基準日だけ ok）
const JSCC_FACTOR_PATH = '/fixtures/jscc_factors';
const JSCC_FACTOR_NODES = [-5, -4, -3, -2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2, 3];

/** `?date=&p=…` を読む（サーバーの jscc.parse_factor_request と同じ形の検査。日付の範囲は見ない）。違えば null = 400 */
export function jsccFactorQuery(url) {
  const q = new URLSearchParams(url.split('?')[1] ?? '');
  const dates = q.getAll('date');
  const periods = q.getAll('p');
  if (dates.length !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(dates[0])) return null;
  const date = dates[0];
  if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return null;
  if (periods.length < 1 || periods.length > 8 || new Set(periods).size !== periods.length)
    return null;
  for (const p of periods) {
    const m = /^(\d{4})(\d{2})$/.exec(p);
    if (!m || !(Number(m[2]) >= 1 && Number(m[2]) <= 12)) return null;
  }
  return { date, periods: [...periods].sort() };
}

/**
 * `/api/jscc_factors` と同じ形の合成の応答（架空の値）。四半期の限月は先物だけの行（NK225F。g なし）も足す。
 * 合成の板 latest の基準日より後（21 暦日まで）の要求は、その日に遡った応答（#387。ほかの合成の板・ファイルで
 * 「JSCC 推定 10/13」を見られる）、より前・遠い日は no_recent
 */
export function synthJsccFactors(date, periods) {
  const back =
    (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${SYNTH_JSCC_DATE}T00:00:00Z`)) / 86_400_000;
  if (!(back >= 0 && back <= 21)) {
    return { schema_version: 1, status: 'unavailable', reason: 'no_recent', business_date: date };
  }
  const { ret, vol, types } = jsccScenarios();
  const r = ret.map((x) => Math.round(Math.log(1 + x) * 1e6));
  const g = vol.flatMap((v) => JSCC_FACTOR_NODES.map(() => Math.round(Math.log(v) * 1e4)));
  // 基準日の F（#395。急変の係数の x）: 合成の板の今の先物と同じ（ΔX を動かすと係数が効く）
  const forward = Math.round(futNowPrice() * 10) / 10;
  const rows = [];
  const missing = [];
  for (const p of periods) {
    if (!(jsccYears(p) > 1 / 365)) {
      missing.push(p);
      continue;
    }
    // 推定の質（架空）: 最も近い限月は翼の誤差が大きい（p90 12%）、ほかは小さい
    const near = rows.length === 0;
    rows.push({
      key: `NK225E-${p}`,
      r,
      g,
      check_median_rel: near ? 0.004 : 0.001,
      check_p90_rel: near ? 0.12 : 0.006,
      forward,
    });
    if (Number(p.slice(4)) % 3 === 0) {
      rows.push({
        key: `NK225F-${p}`,
        r,
        g: null,
        check_median_rel: null,
        check_p90_rel: null,
        forward,
      });
    }
  }
  return {
    schema_version: 1,
    status: 'ok',
    business_date: SYNTH_JSCC_DATE,
    requested_date: date,
    confidence_level: 97.5,
    stress_scenario_number: 2,
    scenario_types: types,
    nodes: JSCC_FACTOR_NODES,
    scale: { r: 1_000_000, g: 10_000 },
    rows,
    missing,
  };
}

/** @returns {import('vite').Plugin} */
export function serveSyntheticFixtures() {
  return {
    name: 'serve-synthetic-fixtures',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0] ?? '';
        if (path === AI_STATUS_PATH) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(SYNTH_AI_STATUS));
          return;
        }
        if (path === AI_MESSAGES_PATH && req.method === 'POST') {
          serveAiMessages(req, res);
          return;
        }
        if (path === AI_READ_PATH && req.method === 'POST') {
          serveReadPositions(req, res);
          return;
        }
        if (path === ATM_DAILY_PATH) {
          // パラメータは読まない（サーバーと同じ）
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(synthAtmDaily()));
          return;
        }
        if (path === JSCC_FACTOR_PATH) {
          const q = jsccFactorQuery(req.url ?? '');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          if (!q) {
            res.statusCode = 400;
            res.end('{"error":"bad_request"}');
            return;
          }
          res.end(JSON.stringify(synthJsccFactors(q.date, q.periods)));
          return;
        }
        if (path === JSCC_PATH) {
          const q = jsccQuery(req.url ?? '');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          if (!q) {
            res.statusCode = 400;
            res.end('{"error":"bad_request"}');
            return;
          }
          res.end(JSON.stringify(synthJscc(q.date, q.keys)));
          return;
        }
        if (path === OPTION_BARS_PATH) {
          const q = optionBarsQuery(req.url ?? '');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          if (!q) {
            res.statusCode = 400;
            res.end('{"error":"bad_request"}');
            return;
          }
          res.end(JSON.stringify(synthOptionBars(q.ltd, q.k, q.type, q.tf)));
          return;
        }
        if (path === ATM_IV_PATH || path === FUTURE_BARS_PATH) {
          // 検査はサーバーと同じ（/api/future_bars は /api/atm_iv と同じ parse_request）
          const q = atmIvQuery(req.url ?? '');
          const body =
            q &&
            (path === ATM_IV_PATH ? synthAtmIv(q.tf, q.range) : synthFutureBars(q.tf, q.range));
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          if (!body) {
            res.statusCode = 400;
            res.end('{"error":"bad_request"}');
            return;
          }
          const out =
            path === FUTURE_BARS_PATH && process.env.DEV_INDEX_BARS === '1'
              ? { ...body, instrument: 'index' }
              : body;
          res.end(JSON.stringify(out));
          return;
        }
        const name = FIXTURE_PATH.exec(path)?.[1];
        if (!name) return next();
        const settlement = process.env.DEV_SETTLEMENT === '1';
        const served =
          name === SETTLEMENT_FIXTURE
            ? settlement
            : SERVED_FIXTURES.includes(name) && process.env.DEV_NO_BOARD !== '1' && !settlement;
        if (!served) {
          res.statusCode = 404;
          res.end();
          return;
        }
        readFile(join(syntheticDir, `${name}.json`))
          .then((body) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(body);
          })
          .catch(() => {
            res.statusCode = 404;
            res.end();
          });
      });
    },
  };
}
