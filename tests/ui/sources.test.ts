import { describe, expect, it } from 'vitest';
import {
  DOMAIN_IDS,
  type JsccFactorsInput,
  type JsccInput,
  type SourcesView,
  UNKNOWN_SOURCES,
  validateSourcesJson,
} from '../../data';
import {
  browserSources,
  jsccAsOf,
  NO_AS_OF,
  type SourceAsOf,
  sourceNameText,
  sourceRows,
} from '../../ui/view/sources';

/** #412 段階 B（画面側）: 画面での名乗りと供給元の 6 行。値は架空 */
const domains = (kind: string, since: Record<string, string> = {}) =>
  Object.fromEntries(DOMAIN_IDS.map((d) => [d, { kind, since: since[d] ?? null }]));

const ALL_BQ: SourcesView = validateSourcesJson({
  schema_version: 1,
  domains: domains('bigquery', {
    iv: '2010-01-01',
    daily: '2010-01-01',
    bars: '2010-01-01',
    jscc: '2026-11-16',
  }),
});

const AS_OF: SourceAsOf = {
  chain: Date.parse('2026-12-11T14:05:00+09:00'),
  calendar: '2026-12-01',
  iv: Date.parse('2026-12-11T14:00:00+09:00') / 1000,
  daily: '2026-12-10',
  bars: Date.parse('2026-12-11T13:59:00+09:00') / 1000,
  jscc: '2026-12-10',
};

const rowsOf = (
  names: ReturnType<typeof browserSources>,
  api: SourcesView = ALL_BQ,
  asOf: SourceAsOf = AS_OF,
  boardSource: string | null = null,
) => sourceRows({ names, api, asOf, boardSource, mismatches: [] });

describe('browserSources', () => {
  it('本番（API の板・API のカレンダー）は /api/sources の kind', () => {
    const n = browserSources({
      api: ALL_BQ,
      chainOrigin: 'api',
      calendarOrigin: 'api',
      devFixtures: false,
    });
    expect(Object.values(n)).toEqual(DOMAIN_IDS.map(() => 'bigquery'));
  });

  it('dev の合成の板 → 板・過去データ・JSCC は synthetic、カレンダーは同梱の版', () => {
    const n = browserSources({
      api: UNKNOWN_SOURCES,
      chainOrigin: 'fixture',
      calendarOrigin: 'bundled',
      devFixtures: true,
    });
    expect(n).toEqual({
      chain: 'synthetic',
      calendar: 'bundled',
      iv: 'synthetic',
      daily: 'synthetic',
      bars: 'synthetic',
      jscc: 'synthetic',
    });
  });

  it('ファイル選択 → local_file、板なし → none、出どころ不明 → unknown', () => {
    const base = { api: ALL_BQ, calendarOrigin: 'api' as const, devFixtures: false };
    expect(browserSources({ ...base, chainOrigin: 'file' }).chain).toBe('local_file');
    expect(browserSources({ ...base, chainOrigin: null }).chain).toBe('none');
    expect(browserSources({ ...base, chainOrigin: 'unknown' }).chain).toBe('unknown');
    // 板以外は API のまま
    expect(browserSources({ ...base, chainOrigin: 'file' }).jscc).toBe('bigquery');
  });
});

describe('sourceRows（ポップオーバーの「供給元」6 行）', () => {
  it('全領域 bigquery → 6 行とも optionchan・いつの値か・取れる期間の始まり', () => {
    const r = rowsOf(
      browserSources({
        api: ALL_BQ,
        chainOrigin: 'api',
        calendarOrigin: 'api',
        devFixtures: false,
      }),
    );
    expect(r.map((x) => x.k)).toEqual([
      '板',
      '取引カレンダー',
      'IV 推移',
      '日次の値',
      '足',
      'JSCC',
    ]);
    expect(r.map((x) => x.v)).toEqual(DOMAIN_IDS.map(() => 'optionchan'));
    expect(r.map((x) => x.note)).toEqual([
      '（12/11 14:05）',
      '（版 2026-12-01）',
      '（12/11 14:00・2010-01-01〜）',
      '（12/10・2010-01-01〜）',
      '（12/11 13:59・2010-01-01〜）',
      '（12/10・2026-11-16〜）',
    ]);
    expect(r.every((x) => x.marks.length === 0)).toBe(true);
  });

  it('未読の領域の いつの値か は —', () => {
    const r = rowsOf(
      browserSources({
        api: ALL_BQ,
        chainOrigin: 'api',
        calendarOrigin: 'api',
        devFixtures: false,
      }),
      ALL_BQ,
      { ...NO_AS_OF, chain: AS_OF.chain },
    );
    expect(r[2]?.note).toBe('（—・2010-01-01〜）');
    expect(r[5]?.note).toBe('（—・2026-11-16〜）');
    expect(r[1]?.note).toBe('（—）');
  });

  it('quotes の板 → 気配の一覧（<source>）、none → 無し（注記なし）', () => {
    const api = validateSourcesJson({
      schema_version: 1,
      domains: {
        ...domains('none'),
        chain: { kind: 'quotes', since: null },
        calendar: { kind: 'file', since: null },
      },
    });
    const names = browserSources({
      api,
      chainOrigin: 'api',
      calendarOrigin: 'api',
      devFixtures: false,
    });
    const r = rowsOf(names, api, AS_OF, 'my-feed');
    expect(r.map((x) => x.v)).toEqual([
      '気配の一覧（my-feed）',
      'ファイル',
      '無し',
      '無し',
      '無し',
      '無し',
    ]);
    expect(r[2]?.note).toBeNull();
    expect(rowsOf(names, api, AS_OF, null)[0]?.v).toBe('気配の一覧');
  });

  it('dev の合成 → 合成（開発用）・同梱の版。ファイル選択 → 読み込んだファイル。読めない → 不明', () => {
    const dev = rowsOf(
      browserSources({
        api: UNKNOWN_SOURCES,
        chainOrigin: 'fixture',
        calendarOrigin: 'bundled',
        devFixtures: true,
      }),
      UNKNOWN_SOURCES,
    );
    expect(dev.map((x) => x.v)).toEqual([
      '合成（開発用）',
      '同梱の版',
      '合成（開発用）',
      '合成（開発用）',
      '合成（開発用）',
      '合成（開発用）',
    ]);
    // API から読んでいない領域には取れる期間の始まりを付けない
    expect(dev[2]?.note).toBe('（12/11 14:00）');
    const file = rowsOf(
      browserSources({
        api: UNKNOWN_SOURCES,
        chainOrigin: 'file',
        calendarOrigin: 'api',
        devFixtures: false,
      }),
      UNKNOWN_SOURCES,
    );
    expect(file.map((x) => x.v)).toEqual([
      '読み込んだファイル',
      '不明',
      '不明',
      '不明',
      '不明',
      '不明',
    ]);
  });

  it('食い違いの印は該当の行に', () => {
    const names = browserSources({
      api: ALL_BQ,
      chainOrigin: 'file',
      calendarOrigin: 'api',
      devFixtures: false,
    });
    const r = sourceRows({
      names,
      api: ALL_BQ,
      asOf: AS_OF,
      boardSource: null,
      mismatches: [
        { kind: 'jscc_date', domain: 'jscc', text: 'a' },
        { kind: 'jscc_keys', domain: 'jscc', text: 'b' },
        { kind: 'iv_definition', domain: 'iv', text: 'c' },
      ],
    });
    expect(r.map((x) => x.marks)).toEqual([[], [], ['c'], [], [], ['a', 'b']]);
  });

  it('sourceNameText は内部の識別子を出さない', () => {
    expect(sourceNameText('bigquery', null)).toBe('optionchan');
    expect(sourceNameText('unknown', null)).toBe('不明');
    expect(sourceNameText('hyperliquid', null)).toBe('Hyperliquid（日経225 の値）');
    expect(sourceNameText('dukascopy', null)).toBe('Dukascopy（日経225 の値）');
  });
});

describe('jsccAsOf', () => {
  const ok = (d: string): JsccInput =>
    ({ status: 'ok', data: { businessDate: d } }) as unknown as JsccInput;
  const fok = (d: string): JsccFactorsInput =>
    ({ status: 'ok', data: { businessDate: d } }) as unknown as JsccFactorsInput;
  it('今の JSCC の基準日、当て直しが遡ったらその日、どちらも無ければ null', () => {
    expect(jsccAsOf(ok('2026-12-10'), fok('2026-12-10'))).toBe('2026-12-10');
    expect(jsccAsOf(ok('2026-12-10'), fok('2026-12-08'))).toBe('2026-12-08');
    expect(jsccAsOf(ok('2026-12-10'), null)).toBe('2026-12-10');
    expect(jsccAsOf(null, fok('2026-12-08'))).toBe('2026-12-08');
    expect(jsccAsOf({ status: 'unavailable', reason: 'loading' }, null)).toBeNull();
  });
});
