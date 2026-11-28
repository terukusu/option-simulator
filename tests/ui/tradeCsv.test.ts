import { describe, expect, it } from 'vitest';
import {
  autoMap,
  CSV_MAX_ROWS,
  columnName,
  csvReasonText,
  detectHeader,
  emptyMap,
  missingFields,
  parseDateTimeCell,
  parseDelimited,
  parseExpiryCell,
  parseNameCell,
  parseNumCell,
  parseProductText,
  parseSideTrade,
  parseTimeCell,
  parseTypeCell,
  readTradeCsv,
  tradeRows,
  tradeUnread,
} from '../../ui/view/tradeCsv';

/**
 * #403 AC1: 約定明細の CSV / TSV → 確認表の行（ui/view/tradeCsv.ts）。列の見出しは一般的な言葉、値はすべて架空。
 */

const utf8 = (s: string) => new TextEncoder().encode(s);

/** 「約定日,銘柄,区分,数量,単価 / 2026/10/05 10:15,日経225OP 26/12 P 64000,新規売,2,1480」の Shift_JIS（固定の配列） */
const SJIS = new Uint8Array([
  0x96, 0xf1, 0x92, 0xe8, 0x93, 0xfa, 0x2c, 0x96, 0xc1, 0x95, 0xbf, 0x2c, 0x8b, 0xe6, 0x95, 0xaa,
  0x2c, 0x90, 0x94, 0x97, 0xca, 0x2c, 0x92, 0x50, 0x89, 0xbf, 0x0d, 0x0a, 0x32, 0x30, 0x32, 0x36,
  0x2f, 0x31, 0x30, 0x2f, 0x30, 0x35, 0x20, 0x31, 0x30, 0x3a, 0x31, 0x35, 0x2c, 0x93, 0xfa, 0x8c,
  0x6f, 0x32, 0x32, 0x35, 0x4f, 0x50, 0x20, 0x32, 0x36, 0x2f, 0x31, 0x32, 0x20, 0x50, 0x20, 0x36,
  0x34, 0x30, 0x30, 0x30, 0x2c, 0x90, 0x56, 0x8b, 0x4b, 0x94, 0x84, 0x2c, 0x32, 0x2c, 0x31, 0x34,
  0x38, 0x30, 0x0d, 0x0a,
]);

/** 銘柄の 1 列の形（前置きの行・新しい順・合計の行つき） */
const NAME_CSV = [
  '約定履歴（架空）',
  '出力日,2026/10/12',
  '',
  '約定日時,銘柄,取引,売買,約定数量,約定単価,手数料',
  '2026/10/09 21:05:10,日経225OP 2026年12月限 P 64000,返済,買,1,"1,200",0',
  '2026/10/08 10:15:30,日経225OP 2026年12月限 P 64000,新規,売,3,"1,480",0',
  '2026/10/07 09:00:00,日経225mini 2026年12月限,新規,買,1,"66,000",0',
  ',,,,,,',
  '合計,,,,,,0',
].join('\r\n');

/** 商品・限月・C/P・行使価格の別の列の形（TSV・全角の数字） */
const SPLIT_TSV = [
  [
    '約定日',
    '約定時刻',
    '商品',
    '限月',
    '権利行使価格',
    'コール/プット',
    '新規/返済',
    '売買',
    '数量',
    '単価',
  ],
  [
    '2026/10/05',
    '10:15',
    '日経225オプション',
    '2026/12',
    '６４，０００',
    'プット',
    '新規',
    '売',
    '２',
    '１４８０',
  ],
  [
    '2026/10/06',
    '13:30:05',
    '日経225オプション',
    '2026/12',
    '70000',
    'コール',
    '返済',
    '買',
    '1',
    '300',
  ],
]
  .map((r) => r.join('\t'))
  .join('\n');

describe('parseDelimited', () => {
  it('引用符・"" ・囲みの中の改行とカンマ・CRLF', () => {
    expect(parseDelimited('a,"b,c","d""e"\r\n"f\ng",h\r\n')).toEqual([
      ['a', 'b,c', 'd"e'],
      ['f\ng', 'h'],
    ]);
  });
  it('タブが多ければ TSV・BOM と末尾の空行を落とす', () => {
    expect(parseDelimited('﻿a\tb,c\nd\te\n\n\n')).toEqual([
      ['a', 'b,c'],
      ['d', 'e'],
    ]);
  });
  it('CR だけの改行', () => {
    expect(parseDelimited('a,b\rc,d')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });
});

describe('detectHeader・autoMap・missingFields', () => {
  it('前置きの行を飛ばして見出しを見つけ、銘柄の 1 列の形を対応づける', () => {
    const t = parseDelimited(NAME_CSV);
    const h = detectHeader(t);
    expect(h).toBe(3);
    const map = autoMap(t[h as number] as string[]);
    expect(map).toMatchObject({
      datetime: 0,
      name: 1,
      trade: 2,
      side: 3,
      qty: 4,
      price: 5,
      time: null,
      expiry: null,
    });
    expect(missingFields(map)).toEqual([]);
  });
  it('別の列の形（商品・限月・C/P・行使価格・時刻）', () => {
    const t = parseDelimited(SPLIT_TSV);
    expect(detectHeader(t)).toBe(0);
    const map = autoMap(t[0] as string[]);
    expect(map).toMatchObject({
      datetime: 0,
      time: 1,
      product: 2,
      expiry: 3,
      strike: 4,
      type: 5,
      trade: 6,
      side: 7,
      qty: 8,
      price: 9,
      name: null,
    });
    expect(missingFields(map)).toEqual([]);
  });
  it('新規 / 返済の列が無ければ売買の列（「新規売」の 1 列）', () => {
    const map = autoMap(['約定日', '銘柄', '売買', '数量', '単価']);
    expect(map.trade).toBe(2);
    expect(map.side).toBe(2);
  });
  it('売買の列が無ければ新規 / 返済の列（「区分 = 新規売」の 1 列）', () => {
    const map = autoMap(['約定日', '銘柄', '区分', '数量', '単価']);
    expect(map.side).toBe(2);
    expect(map.trade).toBe(2);
    expect(missingFields(map)).toEqual([]);
  });
  it('見出しが無い・必須の欄が欠ける', () => {
    expect(detectHeader([['a', 'b', 'c']])).toBeNull();
    expect(missingFields(emptyMap())).toEqual([
      'datetime',
      'name',
      'trade',
      'side',
      'qty',
      'price',
    ]);
    expect(missingFields({ ...emptyMap(), allOpen: true })).not.toContain('trade');
  });
  it('列の選択肢の名前（40 字で切る・空の見出し）', () => {
    expect(columnName(['約定単価'], 0)).toBe('1 列: 約定単価');
    expect(columnName(['', ''], 1)).toBe('2 列');
    expect(columnName(['あ'.repeat(50)], 0)).toBe(`1 列: ${'あ'.repeat(40)}…`);
  });
});

describe('セルの読み', () => {
  it('数（全角・桁区切り・円・枚）', () => {
    expect(parseNumCell('１，４８０円')).toBe(1480);
    expect(parseNumCell('"66,000"'.replace(/"/g, ''))).toBe(66000);
    expect(parseNumCell('2枚')).toBe(2);
    expect(parseNumCell('12.5')).toBe(12.5);
    expect(parseNumCell('')).toBeNull();
    expect(parseNumCell('abc')).toBeNull();
  });
  it('日時（スラッシュ・ハイフン・T・年月日・8 桁・2 桁の年・曜日・秒の切り捨て）', () => {
    expect(parseDateTimeCell('2026/11/20 10:15:30')).toEqual({ date: '2026-11-20', time: '10:15' });
    expect(parseDateTimeCell('2026-11-20T09:05')).toEqual({ date: '2026-11-20', time: '09:05' });
    expect(parseDateTimeCell('2026年11月20日 21時05分')).toEqual({
      date: '2026-11-20',
      time: '21:05',
    });
    expect(parseDateTimeCell('20261120')).toEqual({ date: '2026-11-20', time: null });
    expect(parseDateTimeCell('26/11/20')).toEqual({ date: '2026-11-20', time: null });
    expect(parseDateTimeCell('2026/11/20(金) 8:45')).toEqual({ date: '2026-11-20', time: '08:45' });
    expect(parseDateTimeCell('2026/02/30')).toEqual({ date: null, time: null });
    expect(parseDateTimeCell('')).toEqual({ date: null, time: null });
  });
  it('時刻の列', () => {
    expect(parseTimeCell('10:15:30')).toBe('10:15');
    expect(parseTimeCell('1015')).toBe('10:15');
    expect(parseTimeCell('101530')).toBe('10:15');
    expect(parseTimeCell('9時5分')).toBeNull();
    expect(parseTimeCell('25:00')).toBeNull();
  });
  it('限月', () => {
    expect(parseExpiryCell('2026年12月限')).toEqual({ year: 2026, month: 12 });
    expect(parseExpiryCell('26年12月')).toEqual({ year: 2026, month: 12 });
    expect(parseExpiryCell('2026/12')).toEqual({ year: 2026, month: 12 });
    expect(parseExpiryCell('26/12')).toEqual({ year: 2026, month: 12 });
    expect(parseExpiryCell('202612')).toEqual({ year: 2026, month: 12 });
    expect(parseExpiryCell('12月限')).toEqual({ year: null, month: 12 });
    expect(parseExpiryCell('2026/13')).toBeNull();
    expect(parseExpiryCell('x')).toBeNull();
  });
  it('売買・新規 / 返済の言葉', () => {
    expect(parseSideTrade('新規売')).toEqual({ side: 'sell', trade: 'open' });
    expect(parseSideTrade('返済買')).toEqual({ side: 'buy', trade: 'close' });
    expect(parseSideTrade('売建')).toEqual({ side: 'sell', trade: 'open' });
    expect(parseSideTrade('買埋')).toEqual({ side: 'buy', trade: 'close' });
    expect(parseSideTrade('転売')).toEqual({ side: 'sell', trade: 'close' });
    expect(parseSideTrade('買戻し')).toEqual({ side: 'buy', trade: 'close' });
    expect(parseSideTrade('決済')).toEqual({ side: null, trade: 'close' });
    expect(parseSideTrade('ＳＥＬＬ')).toEqual({ side: 'sell', trade: null });
    expect(parseSideTrade('')).toEqual({ side: null, trade: null });
  });
  it('C / P・商品', () => {
    expect(parseTypeCell('プット')).toBe('P');
    expect(parseTypeCell('CALL')).toBe('C');
    expect(parseTypeCell('c')).toBe('C');
    expect(parseTypeCell('他')).toBeNull();
    expect(parseProductText('日経225オプション')).toBe('op_large');
    expect(parseProductText('日経225先物')).toBe('fut_large');
    expect(parseProductText('日経225mini')).toBe('fut_mini');
    expect(parseProductText('日経225マイクロ先物')).toBe('fut_micro');
    expect(parseProductText('日経225ミニオプション')).toBe('unknown');
    expect(parseProductText('日経225OP W2')).toBe('unknown');
    expect(parseProductText('週次オプション')).toBe('unknown');
    expect(parseProductText('個別')).toBeNull();
  });
  it('銘柄の名前（限月の数字を行使価格にしない）', () => {
    expect(parseNameCell('日経225OP 26/12 P 64000')).toEqual({
      product: 'op_large',
      expiry: { year: 2026, month: 12 },
      type: 'P',
      strike: 64000,
    });
    expect(parseNameCell('日経225 オプション 2026年12月限 コール 70,000円')).toEqual({
      product: 'op_large',
      expiry: { year: 2026, month: 12 },
      type: 'C',
      strike: 70000,
    });
    expect(parseNameCell('日経225OP 12月限 P64000')).toMatchObject({
      expiry: { year: null, month: 12 },
      type: 'P',
      strike: 64000,
    });
    expect(parseNameCell('日経225mini 2026年12月限')).toEqual({
      product: 'fut_mini',
      expiry: { year: 2026, month: 12 },
      type: null,
      strike: null,
    });
  });
});

describe('tradeRows', () => {
  it('銘柄の 1 列: 新しい順を古い順にし、空行・合計の行を飛ばす（1 行 = 1 約定）', () => {
    const t = parseDelimited(NAME_CSV);
    const { rows, skipped } = tradeRows(t, 3, autoMap(t[3] as string[]));
    expect(skipped).toBe(1);
    expect(rows.map((r) => [r.opened_on, r.opened_time, r.trade, r.side])).toEqual([
      ['2026-10-07', '09:00', 'open', 'buy'],
      ['2026-10-08', '10:15', 'open', 'sell'],
      ['2026-10-09', '21:05', 'close', 'buy'],
      // 合計の行（日付・数量が読めない）は末尾
      [null, null, null, null],
    ]);
    expect(rows[0]).toEqual({
      product: 'fut_mini',
      expiry_year: 2026,
      expiry_month: 12,
      type: null,
      strike: null,
      side: 'buy',
      qty: 1,
      price: 66000,
      opened_on: '2026-10-07',
      trade: 'open',
      opened_time: '09:00',
    });
    expect(rows[1]).toMatchObject({
      product: 'op_large',
      type: 'P',
      strike: 64000,
      qty: 3,
      price: 1480,
    });
  });
  it('別の列の形（全角・時刻の列・秒の切り捨て）', () => {
    const t = parseDelimited(SPLIT_TSV);
    const { rows } = tradeRows(t, 0, autoMap(t[0] as string[]));
    expect(rows).toEqual([
      {
        product: 'op_large',
        expiry_year: 2026,
        expiry_month: 12,
        type: 'P',
        strike: 64000,
        side: 'sell',
        qty: 2,
        price: 1480,
        opened_on: '2026-10-05',
        trade: 'open',
        opened_time: '10:15',
      },
      {
        product: 'op_large',
        expiry_year: 2026,
        expiry_month: 12,
        type: 'C',
        strike: 70000,
        side: 'buy',
        qty: 1,
        price: 300,
        opened_on: '2026-10-06',
        trade: 'close',
        opened_time: '13:30',
      },
    ]);
  });
  it('「新規売」の 1 列・全部 新規として読む・同じ時刻の順は保つ', () => {
    const csv = [
      '約定日,銘柄,売買,数量,単価',
      '2026/10/05,日経225OP 26/12 P 64000,新規売,1,1480',
      '2026/10/05,日経225OP 26/12 P 64000,新規売,1,1490',
      '2026/10/05,日経225OP 26/12 P 64000,返済買,1,1200',
    ].join('\n');
    const t = parseDelimited(csv);
    const map = autoMap(t[0] as string[]);
    const a = tradeRows(t, 0, map).rows;
    expect(a.map((r) => [r.price, r.trade, r.side])).toEqual([
      [1480, 'open', 'sell'],
      [1490, 'open', 'sell'],
      [1200, 'close', 'buy'],
    ]);
    const all = tradeRows(t, 0, { ...map, trade: null, allOpen: true }).rows;
    expect(all.map((r) => r.trade)).toEqual(['open', 'open', 'open']);
  });
  it('セルの文字（口座番号などの列）は行に入らない', () => {
    const csv = [
      '口座番号,約定日,銘柄,売買,数量,単価',
      'ACCT-9z1,2026/10/05,日経225OP 26/12 P 64000,新規売,1,1480',
    ].join('\n');
    const t = parseDelimited(csv);
    const { rows } = tradeRows(t, 0, autoMap(t[0] as string[]));
    expect(JSON.stringify(rows)).not.toContain('ACCT');
  });
});

describe('readTradeCsv', () => {
  it('Shift_JIS の CSV のバイト列から読む', () => {
    const r = readTradeCsv(SJIS);
    if (!r.ok) throw new Error(r.reason);
    const { rows } = tradeRows(r.table, r.header, r.map);
    expect(rows).toEqual([
      {
        product: 'op_large',
        expiry_year: 2026,
        expiry_month: 12,
        type: 'P',
        strike: 64000,
        side: 'sell',
        qty: 2,
        price: 1480,
        opened_on: '2026-10-05',
        trade: 'open',
        opened_time: '10:15',
      },
    ]);
  });
  it('上限と断る理由（空・1 MB 超・文字でない・見出しなし・1,000 行超）', () => {
    expect(readTradeCsv(new Uint8Array())).toEqual({ ok: false, reason: 'empty' });
    expect(readTradeCsv(new Uint8Array(1_000_001).fill(0x41))).toEqual({
      ok: false,
      reason: 'source_size',
    });
    expect(readTradeCsv(new Uint8Array([0xff, 0xfe, 0x00]))).toEqual({
      ok: false,
      reason: 'not_text',
    });
    expect(readTradeCsv(utf8('a,b,c\n1,2,3'))).toEqual({ ok: false, reason: 'no_header' });
    const line = '2026/10/05,日経225OP 26/12 P 64000,新規売,1,1480';
    const head = '約定日,銘柄,売買,数量,単価';
    const at = (n: number) => utf8([head, ...Array(n).fill(line)].join('\n'));
    expect(readTradeCsv(at(CSV_MAX_ROWS)).ok).toBe(true);
    expect(readTradeCsv(at(CSV_MAX_ROWS + 1))).toEqual({ ok: false, reason: 'too_many_rows' });
    expect(csvReasonText('too_many_rows')).toContain('1,000 行');
  });
});

describe('#403 レビュー対応', () => {
  it('B1: 行使価格の中の 225 は消さない（52250・42250・32250・22500）', () => {
    expect(parseNameCell('日経225OP 26/12 C 52250').strike).toBe(52250);
    expect(parseNameCell('日経225 26/12 P 42250').strike).toBe(42250);
    expect(parseNameCell('日経225OP 26/12 P 32250').strike).toBe(32250);
    expect(parseNameCell('NK225 OP 26/12 P 22500').strike).toBe(22500);
    expect(parseNameCell('日経225OP 26/12 P 22500')).toMatchObject({
      product: 'op_large',
      type: 'P',
    });
  });
  it('N7: C/P の直後の数を行使価格に（後ろの限月の 4 桁を取らない）', () => {
    expect(parseNameCell('日経225OP P38000 2612').strike).toBe(38000);
    expect(parseNameCell('日経225OP コール 40,000 2612').strike).toBe(40000);
  });
  it('N4: 区切りの無い日時・3 桁の時刻', () => {
    expect(parseDateTimeCell('20261120 101530')).toEqual({ date: '2026-11-20', time: '10:15' });
    expect(parseDateTimeCell('20261120 0915')).toEqual({ date: '2026-11-20', time: '09:15' });
    expect(parseDateTimeCell('2026/11/20 915')).toEqual({ date: '2026-11-20', time: '09:15' });
    expect(parseTimeCell('915')).toBe('09:15');
    expect(parseTimeCell('91530')).toBe('09:15');
    expect(parseTimeCell('960')).toBeNull();
  });
  it('N3: 売買の列が「売」「買」だけなら新規 / 返済が読めない（（全部 新規）なら読めている）', () => {
    const t = parseDelimited(
      ['約定日,銘柄,売買,数量,単価', '2026/10/05,日経225OP 26/12 P 64000,売,1,1480'].join('\n'),
    );
    const map = autoMap(t[0] as string[]);
    expect(map.trade).toBe(2);
    const rows = tradeRows(t, 0, map).rows;
    expect(rows[0]?.side).toBe('sell');
    expect(tradeUnread(rows, map)).toBe(true);
    const all = { ...map, trade: null, allOpen: true };
    expect(tradeUnread(tradeRows(t, 0, all).rows, all)).toBe(false);
    expect(tradeUnread([], map)).toBe(false);
  });
  it('N5: 値に桁区切りの多い TSV も TSV と読む', () => {
    const tsv = [
      ['約定日', '銘柄', '売買', '数量', '単価'],
      ['2026/10/05', '日経225mini 26/12', '新規買', '1', '38,000'],
      ['2026/10/06', '日経225mini 26/12', '新規買', '1,000', '38,500'],
      ['2026/10/07', '日経225mini 26/12', '新規買', '1', '"1,234,500"'],
    ]
      .map((r) => r.join('\t'))
      .join('\n');
    const t = parseDelimited(tsv);
    expect(t.every((r) => r.length === 5)).toBe(true);
    expect(t[1]?.[4]).toBe('38,000');
    expect(t[3]?.[4]).toBe('1,234,500');
  });
});

describe('#403 再レビュー対応（R1〜R5）', () => {
  it('R1: 「OPプット38000 2612」（プットの前が英字）でもプットの直後の数を行使価格に', () => {
    expect(parseNameCell('日経225OPプット38000 2612')).toMatchObject({ type: 'P', strike: 38000 });
    expect(parseNameCell('日経225OPコール40000 2612')).toMatchObject({ type: 'C', strike: 40000 });
  });
  it('R2: 限月の列の 4 桁の YYMM（2612）を読む・銘柄の名前の中では読まない', () => {
    expect(parseExpiryCell('2612', true)).toEqual({ year: 2026, month: 12 });
    expect(parseExpiryCell(' 2703 ', true)).toEqual({ year: 2027, month: 3 });
    expect(parseExpiryCell('2613', true)).toBeNull();
    expect(parseExpiryCell('2612')).toBeNull();
    const t = parseDelimited(
      [
        '約定日,商品,限月,権利行使価格,C/P,売買,数量,単価',
        '2026/10/05,日経225オプション,2612,64000,P,新規売,1,1480',
      ].join('\n'),
    );
    const { rows } = tradeRows(t, 0, autoMap(t[0] as string[]));
    expect(rows[0]).toMatchObject({ expiry_year: 2026, expiry_month: 12, strike: 64000 });
  });
  it('R3: 曜日の括弧の後ろの区切りの無い時刻（(金) 0915）', () => {
    expect(parseDateTimeCell('2026/11/20 (金) 0915')).toEqual({
      date: '2026-11-20',
      time: '09:15',
    });
    expect(parseDateTimeCell('2026/11/20（金）101530')).toEqual({
      date: '2026-11-20',
      time: '10:15',
    });
    expect(parseDateTimeCell('2026/11/20(金)')).toEqual({ date: '2026-11-20', time: null });
  });
  it('R4: 列の少ない・桁区切りの多い TSV も見出しで TSV と読む', () => {
    const tsv = [
      ['約定日', '銘柄', '数量', '単価'],
      ...Array.from({ length: 5 }, () => [
        '2026/10/05',
        '日経225mini 26/12',
        '1,000,000',
        '"2,000,000,000"',
      ]),
    ]
      .map((r) => r.join('\t'))
      .join('\n');
    const t = parseDelimited(tsv);
    expect(t.every((r) => r.length === 4)).toBe(true);
    expect(detectHeader(t)).toBe(0);
    // 本物の CSV は今までどおり CSV
    expect(parseDelimited('約定日,銘柄,数量,単価\n2026/10/05,x,1,"1,480"')[1]).toEqual([
      '2026/10/05',
      'x',
      '1',
      '1,480',
    ]);
  });
  it('R5: 時刻が一部だけ空なら、同じ日の前の行の時刻を引き継いで元の行の順を保つ', () => {
    const csv = [
      '約定日時,銘柄,売買,数量,単価',
      '2026/10/05 10:00,日経225OP 26/12 P 64000,新規売,1,1480',
      '2026/10/05,日経225OP 26/12 P 64000,返済買,1,1200',
      '2026/10/05 11:00,日経225OP 26/12 P 64000,新規売,1,1500',
    ].join('\n');
    const t = parseDelimited(csv);
    const { rows } = tradeRows(t, 0, autoMap(t[0] as string[]));
    // 10:00 → （時刻なし = 10:00 を引き継ぐ。0:00 で先頭に寄せない）→ 11:00
    expect(rows.map((r) => [r.opened_time, r.trade])).toEqual([
      ['10:00', 'open'],
      [null, 'close'],
      ['11:00', 'open'],
    ]);
  });
});
