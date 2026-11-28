/**
 * 約定明細の CSV / TSV → 確認表の行（#403。docs/design.md 14 章「約定明細から建玉を作る」）。純関数（DOM・通信・時計に
 * 依存しない。文字の読み分けは ui/view/aiAttach.ts の decodeText = TextDecoder だけ）。
 *
 * - ファイルはブラウザの中で読むだけ（AI にもサーバーにも送らない・保存しない）。証券会社ごとの列の違いは、見出しの
 *   言葉で列を自動で対応づけ（autoMap）、足りなければ利用者が列を選ぶ（ColumnMap）
 * - セルの文字は返す値に入れない（数・列挙・日付の形だけを ReadRow にする）。見出しの名前だけ列の選択肢に出す
 * - 上限: 読む前の大きさ TEXT_SOURCE_MAX_BYTES（1 MB）・データの行 CSV_MAX_ROWS（1,000）
 */

import type { ReadProduct, ReadRow } from '../../data';
import { decodeText, TEXT_SOURCE_MAX_BYTES } from './aiAttach';

/** データの行の上限（見出しより下・空行と合計の行を除く） */
export const CSV_MAX_ROWS = 1_000;
/** 見出しを探す行の数（前置きの行 = 口座・期間などを飛ばす） */
const HEADER_SCAN = 30;
/** 列の選択肢に出す見出しの字数 */
export const HEADER_NAME_MAX = 40;

/** 列を対応づける欄 */
export type TradeField =
  | 'datetime'
  | 'time'
  | 'name'
  | 'product'
  | 'expiry'
  | 'type'
  | 'strike'
  | 'trade'
  | 'side'
  | 'qty'
  | 'price';

export const TRADE_FIELDS: readonly TradeField[] = [
  'datetime',
  'time',
  'name',
  'product',
  'expiry',
  'type',
  'strike',
  'trade',
  'side',
  'qty',
  'price',
];

export const TRADE_FIELD_LABELS: Readonly<Record<TradeField, string>> = {
  datetime: '約定日（日時）',
  time: '約定の時刻',
  name: '銘柄（名前）',
  product: '商品',
  expiry: '限月',
  type: 'C / P',
  strike: '行使価格',
  trade: '新規 / 返済',
  side: '売買',
  qty: '数量',
  price: '単価',
};

/** 列の番号（0 から）・null = 対応なし。trade だけ 'all_open'（全部 新規として読む）も選べる */
export type ColumnMap = Record<TradeField, number | null> & { allOpen: boolean };

/** 見出しの言葉（NFKC・空白を除いた後）。先に完全一致、無ければ含む。前の欄から順に列を取る */
const HEADER_WORDS: ReadonlyArray<[TradeField, readonly string[], readonly string[]]> = [
  [
    'datetime',
    ['約定日時', '約定日', '約定日付', '取引日時', '取引日', '日時', '日付', '約定年月日'],
    ['約定日', '日時', '日付'],
  ],
  ['time', ['約定時刻', '約定時間', '時刻', '時間'], ['時刻']],
  ['strike', ['権利行使価格', '行使価格'], ['行使価格']],
  ['name', ['銘柄', '銘柄名', '銘柄名称', '商品名', '名称'], ['銘柄']],
  ['product', ['商品', '商品区分', '商品種別', '市場商品'], []],
  ['expiry', ['限月', '限月年月'], ['限月']],
  [
    'type',
    [
      'コール/プット',
      'プット/コール',
      'C/P',
      'P/C',
      'オプション種別',
      '種別',
      'プットコール',
      'コールプット',
    ],
    ['コール', 'プット'],
  ],
  [
    'trade',
    ['新規/返済', '新規返済', '新規/決済', '取引', '取引区分', '建区分', '新規/返済区分', '区分'],
    ['新規', '返済', '決済'],
  ],
  ['side', ['売買', '売買区分', '売/買', '売買種別'], ['売買']],
  ['qty', ['約定数量', '数量', '約定枚数', '枚数', '約定数'], ['数量', '枚数']],
  [
    'price',
    ['約定単価', '約定価格', '約定値段', '単価', '価格', '値段'],
    ['単価', '約定価格', '約定値段'],
  ],
];

const norm = (s: string): string => s.normalize('NFKC').replace(/\s+/g, '').toUpperCase();

// ---------------------------------------------------------------- 区切りの解析

/**
 * CSV / TSV（RFC 4180: `"` で囲む・`""` は `"`・囲みの中の改行・CRLF / LF / CR）→ 行の配列。区切りは、タブとカンマの
 * 両方で分けてみて、見出しの行（detectHeader）の見出しの言葉に多く当たる方。同じなら先頭 30 行の行ごとの多数決（タブが
 * カンマより多い行が、カンマがタブより多い行以上なら TSV）= 値の桁区切りのカンマに引きずられない。末尾の空行は落とす
 */
export function parseDelimited(text: string): string[][] {
  const t = text.startsWith('﻿') ? text.slice(1) : text;
  const tsv = splitWith(t, '\t');
  const csv = splitWith(t, ',');
  const ht = headerHits(tsv);
  const hc = headerHits(csv);
  if (ht !== hc) return ht > hc ? tsv : csv;
  let tabLines = 0;
  let commaLines = 0;
  for (const line of t.split(/\r\n|\n|\r/, HEADER_SCAN)) {
    const tabs = (line.match(/\t/g) ?? []).length;
    const commas = (line.match(/,/g) ?? []).length;
    if (tabs > commas) tabLines++;
    else if (commas > tabs) commaLines++;
  }
  return tabLines > 0 && tabLines >= commaLines ? tsv : csv;
}

/** 見出しの行の見出しの言葉に当たるセルの数（見出しが無ければ 0） */
function headerHits(table: readonly (readonly string[])[]): number {
  const h = detectHeader(table);
  return h === null ? 0 : (table[h] as readonly string[]).filter(fieldOfHeader).length;
}

function splitWith(t: string, sep: '\t' | ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  while (i < t.length) {
    const ch = t[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
      i++;
    } else if (ch === sep) {
      row.push(cell);
      cell = '';
      i++;
    } else if (ch === '\r' || ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += ch === '\r' && t[i + 1] === '\n' ? 2 : 1;
    } else {
      cell += ch;
      i++;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  while (rows.length > 0 && (rows[rows.length - 1] as string[]).every((c) => c.trim() === ''))
    rows.pop();
  return rows;
}

// ---------------------------------------------------------------- 見出し・列の対応

const fieldOfHeader = (cell: string): boolean => {
  const c = norm(cell);
  if (c === '') return false;
  return HEADER_WORDS.some(
    ([, exact, part]) => exact.includes(c) || part.some((p) => c.includes(p)),
  );
};

/** 見出しの行（0 から）: 先頭 30 行で、見出しの言葉に当たるセルが 3 つ以上の最初の行。無ければ null */
export function detectHeader(table: readonly (readonly string[])[]): number | null {
  const n = Math.min(table.length, HEADER_SCAN);
  for (let i = 0; i < n; i++) {
    const hits = (table[i] as readonly string[]).filter(fieldOfHeader).length;
    if (hits >= 3) return i;
  }
  return null;
}

export const emptyMap = (): ColumnMap => ({
  datetime: null,
  time: null,
  name: null,
  product: null,
  expiry: null,
  type: null,
  strike: null,
  trade: null,
  side: null,
  qty: null,
  price: null,
  allOpen: false,
});

/**
 * 見出し → 列の対応（自動）。欄ごとに完全一致の列 → 含む列の順で、まだ使っていない列を取る。新規 / 返済の列が無ければ
 * 売買の列、売買の列が無ければ新規 / 返済の列（「新規売」「返済買」のように 1 列で書く証券会社がある）
 */
export function autoMap(header: readonly string[]): ColumnMap {
  const map = emptyMap();
  const cells = header.map(norm);
  const used = new Set<number>();
  for (const [field, exact] of HEADER_WORDS) {
    const i = cells.findIndex((c, j) => !used.has(j) && exact.includes(c));
    if (i >= 0) {
      map[field] = i;
      used.add(i);
    }
  }
  for (const [field, , part] of HEADER_WORDS) {
    if (map[field] !== null || part.length === 0) continue;
    const i = cells.findIndex((c, j) => !used.has(j) && part.some((p) => c.includes(p)));
    if (i >= 0) {
      map[field] = i;
      used.add(i);
    }
  }
  if (map.trade === null && map.side !== null) map.trade = map.side;
  else if (map.side === null && map.trade !== null) map.side = map.trade;
  return map;
}

/** 対応の欠けた必須の欄（空なら確認表へ進める）。必須 = 日付・新規 / 返済（か全部 新規）・売買・数量・単価・銘柄か限月 */
export function missingFields(map: ColumnMap): TradeField[] {
  const out: TradeField[] = [];
  if (map.datetime === null) out.push('datetime');
  if (map.name === null && map.expiry === null) out.push('name');
  if (map.trade === null && !map.allOpen) out.push('trade');
  for (const f of ['side', 'qty', 'price'] as const) if (map[f] === null) out.push(f);
  return out;
}

/** 列の選択肢の名前（「3 列: 約定単価」。見出しは 40 字で切る。空の見出しは列の番号だけ） */
export function columnName(header: readonly string[], i: number): string {
  const h = (header[i] ?? '').trim();
  const cut = h.length > HEADER_NAME_MAX ? `${h.slice(0, HEADER_NAME_MAX)}…` : h;
  return cut === '' ? `${i + 1} 列` : `${i + 1} 列: ${cut}`;
}

// ---------------------------------------------------------------- セルの読み

/** 数（全角・桁区切り・円・¥・枚・空白を除く）。読めなければ null */
export function parseNumCell(s: string): number | null {
  const t = s
    .normalize('NFKC')
    .replace(/[,\s円¥￥枚]/g, '')
    .replace(/^\+/, '');
  if (t === '' || !/^-?\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const year4 = (y: number) => (y < 100 ? 2000 + y : y);

function validDate(y: number, m: number, d: number): string | null {
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/**
 * 時刻（`10:15`・`10:15:30`・`10時15分`・`915`・`1015`・`101530`）→ HH:MM（秒は切り捨て）。読めなければ null
 * （区切りの無い 5 桁 `91530` は 9:15:30 と読む）
 */
export function parseTimeCell(s: string): string | null {
  const t = s.normalize('NFKC').trim();
  const m =
    /(?:^|[^\d])(\d{1,2})[:時](\d{2})/.exec(` ${t}`) ??
    /^(\d{1,2})(\d{2})$/.exec(t) ??
    /^(\d{1,2})(\d{2})(\d{2})$/.exec(t);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h <= 23 && mi <= 59 ? `${pad2(h)}:${pad2(mi)}` : null;
}

/**
 * 日付・日時（`2026/11/20 10:15:30`・`2026-11-20T10:15`・`2026年11月20日 10時15分`・`20261120`・`26/11/20`・曜日の
 * 括弧つき）→ { date: YYYY-MM-DD | null, time: HH:MM | null }（暦に無い日は null）
 */
export function parseDateTimeCell(s: string): { date: string | null; time: string | null } {
  const t = s.normalize('NFKC').trim();
  let date: string | null = null;
  let rest = t;
  const m = /(\d{4}|\d{2})\s*[/.\-年]\s*(\d{1,2})\s*[/.\-月]\s*(\d{1,2})\s*日?/.exec(t);
  if (m) {
    date = validDate(year4(Number(m[1])), Number(m[2]), Number(m[3]));
    rest = t.slice((m.index ?? 0) + m[0].length);
  } else {
    const c = /(?:^|[^\d])(\d{4})(\d{2})(\d{2})(?!\d)/.exec(` ${t}`);
    if (c) {
      date = validDate(Number(c[1]), Number(c[2]), Number(c[3]));
      rest = t.slice((c.index ?? 0) + c[0].length - 1);
    }
  }
  // 区切りのある時刻か、日付の後ろの区切りの無い 3〜6 桁（`20261120 101530`・`2026/11/20 (金) 0915`。曜日の括弧は除く）
  rest = rest.replace(/^\s*[(（][^)）]*[)）]/, '');
  const time =
    /\d{1,2}[:時]\d{2}/.test(rest) || /^\s*\d{3,6}\s*$/.test(rest) ? parseTimeCell(rest) : null;
  return { date, time };
}

/**
 * 限月（`2026年12月`・`26年12月`・`2026/12`・`26/12`・`2026-12`・`202612`・`12月限`）→ { year | null, month }。読めなければ
 * null。年が無ければ year = null（確認表が板の日付から補う = 印「年を補った」）
 */
export function parseExpiryCell(
  s: string,
  whole = false,
): { year: number | null; month: number } | null {
  const t = s.normalize('NFKC');
  const ok = (y: number | null, mo: number) =>
    mo >= 1 && mo <= 12 && (y === null || (y >= 2000 && y <= 2100)) ? { year: y, month: mo } : null;
  // 限月の列（セル全体が限月）だけ 4 桁の YYMM（`2612` = 2026 年 12 月）を読む。銘柄の名前の中では行使価格と紛らわしい
  if (whole) {
    const w = /^\s*(\d{2})(0[1-9]|1[0-2])\s*$/.exec(t);
    if (w) return ok(2000 + Number(w[1]), Number(w[2]));
  }
  let m = /(\d{4}|\d{2})\s*年\s*(\d{1,2})\s*月/.exec(t);
  if (m) return ok(year4(Number(m[1])), Number(m[2]));
  m = /(?:^|[^\d/.-])(\d{4}|\d{2})\s*[/.-]\s*(\d{1,2})(?![\d/.-])/.exec(` ${t}`);
  if (m) return ok(year4(Number(m[1])), Number(m[2]));
  m = /(?:^|[^\d])(20\d{2})(0[1-9]|1[0-2])(?!\d)/.exec(` ${t}`);
  if (m) return ok(Number(m[1]), Number(m[2]));
  m = /(?:^|[^\d])(\d{1,2})\s*月/.exec(` ${t}`);
  if (m) return ok(null, Number(m[1]));
  return null;
}

/** C / P（コール・CALL・C / プット・PUT・P）。読めなければ null */
export function parseTypeCell(s: string): 'C' | 'P' | null {
  const t = norm(s);
  if (t.includes('コール') || t.includes('CALL') || t === 'C') return 'C';
  if (t.includes('プット') || t.includes('PUT') || t === 'P') return 'P';
  return null;
}

/**
 * 売買・新規 / 返済の言葉（「新規売」「返済買」「売建」「買埋」「転売」「買戻」「SELL」など。1 つのセルにどちらか・両方）
 */
export function parseSideTrade(s: string): {
  side: 'buy' | 'sell' | null;
  trade: 'open' | 'close' | null;
} {
  const t = norm(s);
  let trade: 'open' | 'close' | null = null;
  if (/返済|決済|埋|転売|買戻|手仕舞|CLOSE/.test(t)) trade = 'close';
  else if (/新規|建|OPEN/.test(t)) trade = 'open';
  let side: 'buy' | 'sell' | null = null;
  if (t.includes('買戻')) side = 'buy';
  else if (t.includes('転売')) side = 'sell';
  else if (t.includes('売') && !t.includes('買')) side = 'sell';
  else if (t.includes('買') && !t.includes('売')) side = 'buy';
  else if (/SELL/.test(t)) side = 'sell';
  else if (/BUY/.test(t)) side = 'buy';
  return { side, trade };
}

/**
 * 商品の言葉 → 商品。ミニ / 週次（Weekly）のオプション・個別株などは unknown、分からなければ null（呼ぶ側が決める）
 */
export function parseProductText(s: string): ReadProduct | null {
  const t = norm(s);
  if (t === '') return null;
  const option = /OP|オプション|コール|プット|CALL|PUT/.test(t);
  const mini = /MINI|ミニ/.test(t);
  const weekly = /週|WEEKLY/.test(t) || /(^|[^A-Z])W\d/.test(s.normalize('NFKC').toUpperCase());
  if (option && (mini || weekly)) return 'unknown';
  if (/マイクロ|MICRO/.test(t)) return option ? 'unknown' : 'fut_micro';
  if (mini) return 'fut_mini';
  if (option) return 'op_large';
  if (/先物|FUT/.test(t)) return 'fut_large';
  return null;
}

/** 銘柄の名前（「日経225OP 26/12 P 38000」など）→ 商品・限月・C/P・行使価格（読めない欄は null） */
export function parseNameCell(s: string): {
  product: ReadProduct | null;
  expiry: { year: number | null; month: number } | null;
  type: 'C' | 'P' | null;
  strike: number | null;
} {
  const t = s.normalize('NFKC');
  const product = parseProductText(t);
  const expiry = parseExpiryCell(t);
  // 限月の書き方を除いてから C/P・行使価格を探す（「26/12」の 12 を行使価格にしない）
  const rest = t
    .replace(/(\d{4}|\d{2})\s*年\s*(\d{1,2})\s*月限?/g, ' ')
    .replace(/(?:^|[^\d/.-])(\d{4}|\d{2})\s*[/.-]\s*(\d{1,2})(?![\d/.-])/g, ' ')
    .replace(/(\d{1,2})\s*月限?/g, ' ')
    // 「日経225」の 225（数字に挟まれていないものだけ。行使価格 52250・22500 の中の 225 は消さない）
    .replace(/(?<!\d)225(?!\d)/g, ' ');
  const up = rest.toUpperCase();
  let type: 'C' | 'P' | null = null;
  if (/コール|CALL/.test(up) || /(^|[^A-Z])C(?=\s*\d|\s|$)/.test(up)) type = 'C';
  else if (/プット|PUT/.test(up) || /(^|[^A-Z])P(?=\s*\d|\s|$)/.test(up)) type = 'P';
  // 行使価格: C/P（コール・プット）の直後の数を先に、無ければ 1,000 以上の最後の数（「P38000 2612」の 2612 を取らない）
  const inRange = (x: string): number | null => {
    const v = Number(x.replace(/,/g, ''));
    return v >= 1000 && v <= 999_999 ? v : null;
  };
  // 前の文字の条件（英字でない）は 1 文字の C / P だけ（「OPプット38000」のプットは前が英字でも当てる）
  const after =
    /(?:(?:^|[^A-Z])[CP]|コール|プット|CALL|PUT)\s*(\d{1,3}(?:,\d{3})+|\d{4,6})(?!\d)/.exec(up);
  let strike: number | null = after ? inRange(after[1] as string) : null;
  if (strike === null) {
    for (const m of rest.matchAll(/\d{1,3}(?:,\d{3})+|\d+/g)) {
      const v = inRange(m[0]);
      if (v !== null) strike = v;
    }
  }
  return { product, expiry, type, strike };
}

// ---------------------------------------------------------------- 行

const cellAt = (row: readonly string[], i: number | null): string =>
  i === null ? '' : (row[i] ?? '').trim();

/**
 * 見出しより下の行 → 読み取りの行（ReadRow。1 行 = 1 約定）。数量・単価・日付が全部空の行（空行・合計の行）は飛ばす
 * （skipped）。全体が新しい順（先頭の約定日時 > 末尾）なら逆にしてから、約定日時の古い順に安定に並べる（読めない日時は
 * 末尾）。商品は 商品の列 → 銘柄の名前 →（C/P と行使価格があればラージ OP）→ unknown
 */
export function tradeRows(
  table: readonly (readonly string[])[],
  header: number,
  map: ColumnMap,
): { rows: ReadRow[]; skipped: number } {
  const out: { row: ReadRow; at: number | null; timed: boolean }[] = [];
  let skipped = 0;
  for (const cells of table.slice(header + 1)) {
    const qtyS = cellAt(cells, map.qty);
    const priceS = cellAt(cells, map.price);
    const dateS = cellAt(cells, map.datetime);
    if (qtyS === '' && priceS === '' && dateS === '') {
      skipped++;
      continue;
    }
    const name = map.name === null ? null : parseNameCell(cellAt(cells, map.name));
    const prodS = cellAt(cells, map.product);
    const expS = cellAt(cells, map.expiry);
    const typeS = cellAt(cells, map.type);
    const strikeS = cellAt(cells, map.strike);
    const expiry = expS !== '' ? parseExpiryCell(expS, true) : (name?.expiry ?? null);
    const type = typeS !== '' ? parseTypeCell(typeS) : (name?.type ?? null);
    const strike = strikeS !== '' ? parseNumCell(strikeS) : (name?.strike ?? null);
    const product: ReadProduct =
      (prodS !== '' ? parseProductText(prodS) : null) ??
      name?.product ??
      (type !== null && strike !== null ? 'op_large' : 'unknown');
    const opt = product === 'op_large';
    const sideS = parseSideTrade(cellAt(cells, map.side));
    const tradeS = map.allOpen
      ? { side: null, trade: 'open' as const }
      : parseSideTrade(cellAt(cells, map.trade));
    const dt = parseDateTimeCell(dateS);
    const time = map.time !== null ? parseTimeCell(cellAt(cells, map.time)) : dt.time;
    const qty = parseNumCell(qtyS);
    const row: ReadRow = {
      product,
      expiry_year: expiry?.year ?? null,
      expiry_month: expiry?.month ?? null,
      type: opt ? type : null,
      strike: opt ? strike : null,
      side: sideS.side ?? tradeS.side,
      qty: qty === null ? null : Math.abs(qty),
      price: parseNumCell(priceS),
      opened_on: dt.date,
      trade: tradeS.trade,
      opened_time: dt.date === null ? null : time,
    };
    const at = dt.date === null ? null : Date.parse(`${dt.date}T${time ?? '00:00'}:00Z`);
    out.push({ row, at, timed: time !== null });
  }
  const dated = out.filter((r) => r.at !== null);
  const first = dated[0]?.at ?? null;
  const last = dated[dated.length - 1]?.at ?? null;
  if (first !== null && last !== null && first > last) out.reverse();
  // 時刻の無い行は、同じ日の前の行（時刻あり）の時刻を引き継ぐ = 同じ日の中で元の行の順を保つ（0:00 で先頭に寄せない）
  const lastAt = new Map<string, number>();
  for (const r of out) {
    const d = r.row.opened_on;
    if (d === null || r.at === null) continue;
    if (r.timed) lastAt.set(d, r.at);
    else r.at = lastAt.get(d) ?? r.at;
  }
  const order = out.map((r, i) => ({ ...r, i }));
  order.sort((a, b) => {
    if (a.at === null || b.at === null) return a.at === null ? (b.at === null ? a.i - b.i : 1) : -1;
    return a.at - b.at || a.i - b.i;
  });
  return { rows: order.map((r) => r.row), skipped };
}

/**
 * 全部の行で新規 / 返済が読めない（売買の列が「売」「買」だけの明細など）。確認表へ進まず列の対応の段で選んでもらう
 * （「（全部 新規）」を選んだときは読めている扱い）
 */
export function tradeUnread(rows: readonly ReadRow[], map: ColumnMap): boolean {
  return !map.allOpen && rows.length > 0 && rows.every((r) => r.trade === null);
}

// ---------------------------------------------------------------- ファイル

export type CsvReason = 'empty' | 'source_size' | 'not_text' | 'no_header' | 'too_many_rows';

const REASON_TEXT: Record<CsvReason, string> = {
  empty: '空のファイルです',
  source_size: 'CSV は 1 MB までです（期間を分けて書き出してください）',
  not_text:
    'CSV として読めませんでした（UTF-8 か Shift_JIS のテキストのファイル。Excel の .xlsx は CSV で保存し直してください）',
  no_header:
    '見出しの行が見つかりませんでした（約定日・銘柄・売買・数量・単価などの見出しのある CSV を選んでください）',
  too_many_rows: `約定が ${CSV_MAX_ROWS.toLocaleString('en-US')} 行を超えています（期間を分けて書き出してください）`,
};

export const csvReasonText = (r: CsvReason): string => REASON_TEXT[r];

export interface CsvTable {
  table: string[][];
  /** 見出しの行（0 から） */
  header: number;
  /** 自動の列の対応 */
  map: ColumnMap;
}

/** ファイルのバイト列 → 表・見出し・自動の列の対応（断るなら理由）。1 MB・UTF-8 / Shift_JIS・見出し・1,000 行 */
export function readTradeCsv(
  bytes: Uint8Array,
): ({ ok: true } & CsvTable) | { ok: false; reason: CsvReason } {
  if (bytes.length === 0) return { ok: false, reason: 'empty' };
  if (bytes.length > TEXT_SOURCE_MAX_BYTES) return { ok: false, reason: 'source_size' };
  const d = decodeText(bytes);
  if (!d.ok) return { ok: false, reason: d.reason === 'empty' ? 'empty' : 'not_text' };
  const table = parseDelimited(d.text);
  const header = detectHeader(table);
  if (header === null) return { ok: false, reason: 'no_header' };
  const data = table.slice(header + 1).filter((r) => r.some((c) => c.trim() !== '')).length;
  if (data > CSV_MAX_ROWS) return { ok: false, reason: 'too_many_rows' };
  return { ok: true, table, header, map: autoMap(table[header] as string[]) };
}
