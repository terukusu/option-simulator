import { describe, expect, it } from 'vitest';
import {
  DOMAIN_IDS,
  type FetchLike,
  loadSourcesJson,
  SOURCES_ENDPOINT,
  UNKNOWN_SOURCES,
  validateSourcesJson,
} from '../../data';

/** #412 段階 B: `/api/sources` の検証と読み込み（API の sources_json と同じ形） */
const ALL_BIGQUERY = {
  schema_version: 1,
  domains: {
    chain: { kind: 'bigquery', since: null },
    calendar: { kind: 'bigquery', since: null },
    iv: { kind: 'bigquery', since: '2010-01-01' },
    daily: { kind: 'bigquery', since: '2010-01-01' },
    bars: { kind: 'bigquery', since: '2010-01-01' },
    jscc: { kind: 'bigquery', since: '2026-11-16' },
  },
};

const allUnknown = (v: ReturnType<typeof validateSourcesJson>) =>
  DOMAIN_IDS.every((d) => v[d].kind === 'unknown' && v[d].since === null);

describe('validateSourcesJson', () => {
  it('正しい応答を読む（6 領域・since）', () => {
    const v = validateSourcesJson(ALL_BIGQUERY);
    expect(Object.keys(v)).toEqual([...DOMAIN_IDS]);
    expect(v.chain).toEqual({ kind: 'bigquery', since: null });
    expect(v.iv).toEqual({ kind: 'bigquery', since: '2010-01-01' });
    expect(v.jscc).toEqual({ kind: 'bigquery', since: '2026-11-16' });
  });

  it('混ぜた設定（chain quotes・calendar file・iv none）', () => {
    const v = validateSourcesJson({
      schema_version: 1,
      domains: {
        ...ALL_BIGQUERY.domains,
        chain: { kind: 'quotes', since: null },
        calendar: { kind: 'file', since: null },
        iv: { kind: 'none', since: null },
      },
    });
    expect(v.chain.kind).toBe('quotes');
    expect(v.calendar.kind).toBe('file');
    expect(v.iv.kind).toBe('none');
    expect(v.jscc.kind).toBe('bigquery');
  });

  it('足の供給元 hyperliquid（#449）を読む（足の領域だけ。ほかの領域では unknown）', () => {
    const v = validateSourcesJson({
      schema_version: 1,
      domains: {
        ...ALL_BIGQUERY.domains,
        bars: { kind: 'hyperliquid', since: null },
        iv: { kind: 'hyperliquid', since: null },
      },
    });
    expect(v.bars).toEqual({ kind: 'hyperliquid', since: null });
    expect(v.iv).toEqual({ kind: 'unknown', since: null });
  });

  it('足の供給元 dukascopy（#450）を読む（足の領域だけ。ほかの領域では unknown）', () => {
    const v = validateSourcesJson({
      schema_version: 1,
      domains: {
        ...ALL_BIGQUERY.domains,
        bars: { kind: 'dukascopy', since: null },
        chain: { kind: 'dukascopy', since: null },
      },
    });
    expect(v.bars).toEqual({ kind: 'dukascopy', since: null });
    expect(v.chain).toEqual({ kind: 'unknown', since: null });
  });

  it('知らない kind・領域に許されない kind・欠け → その領域だけ unknown', () => {
    const { iv: _iv, ...rest } = ALL_BIGQUERY.domains;
    const v = validateSourcesJson({
      schema_version: 1,
      domains: {
        ...rest,
        chain: { kind: 'ftp', since: null },
        // jscc に quotes は無い
        jscc: { kind: 'quotes', since: null },
        daily: 'bigquery',
      },
    });
    expect(v.chain).toEqual({ kind: 'unknown', since: null });
    expect(v.jscc).toEqual({ kind: 'unknown', since: null });
    expect(v.iv).toEqual({ kind: 'unknown', since: null });
    expect(v.daily).toEqual({ kind: 'unknown', since: null });
    expect(v.calendar.kind).toBe('bigquery');
    expect(v.bars).toEqual({ kind: 'bigquery', since: '2010-01-01' });
  });

  it('since は実在する YYYY-MM-DD だけ（他は null）', () => {
    const v = validateSourcesJson({
      schema_version: 1,
      domains: {
        ...ALL_BIGQUERY.domains,
        iv: { kind: 'bigquery', since: '2010-13-01' },
        daily: { kind: 'bigquery', since: 20100101 },
        bars: { kind: 'bigquery', since: '<b>x</b>' },
      },
    });
    expect(v.iv.since).toBeNull();
    expect(v.daily.since).toBeNull();
    expect(v.bars.since).toBeNull();
    expect(v.jscc.since).toBe('2026-11-16');
  });

  it.each([
    ['schema_version 2', { ...ALL_BIGQUERY, schema_version: 2 }],
    ['ルートが配列', [ALL_BIGQUERY]],
    ['domains 欠け', { schema_version: 1 }],
    ['domains が配列', { schema_version: 1, domains: [] }],
    ['null', null],
    ['文字列', 'bigquery'],
  ])('%s → 全領域 unknown', (_name, v) => {
    expect(allUnknown(validateSourcesJson(v))).toBe(true);
  });

  it('UNKNOWN_SOURCES は全領域 unknown', () => {
    expect(allUnknown(UNKNOWN_SOURCES)).toBe(true);
  });
});

type Init = Parameters<FetchLike>[1];

function fakeFetch(res: { ok: boolean; status: number; type?: string; body?: string }) {
  const calls: { url: string; init: Init }[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: res.ok,
      status: res.status,
      ...(res.type !== undefined && { type: res.type }),
      text: async () => res.body ?? '',
    };
  };
  return { fetch, calls };
}

describe('loadSourcesJson', () => {
  it('既定の URL を no-cache・redirect manual で読む', async () => {
    const f = fakeFetch({ ok: true, status: 200, body: JSON.stringify(ALL_BIGQUERY) });
    const v = await loadSourcesJson({ fetch: f.fetch });
    expect(v.jscc).toEqual({ kind: 'bigquery', since: '2026-11-16' });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.url).toBe(SOURCES_ENDPOINT);
    expect(SOURCES_ENDPOINT).toBe('/api/sources');
    expect(f.calls[0]?.init).toMatchObject({ cache: 'no-cache', redirect: 'manual' });
  });

  it.each([
    ['404', { ok: false, status: 404 }],
    ['503', { ok: false, status: 503 }],
    ['401', { ok: false, status: 401 }],
    ['302（opaqueredirect）', { ok: false, status: 0, type: 'opaqueredirect' }],
    ['JSON でない', { ok: true, status: 200, body: '<html>' }],
    ['形が違う', { ok: true, status: 200, body: '{"schema_version":2}' }],
  ])('%s → 全領域 unknown（投げない）', async (_name, res) => {
    const v = await loadSourcesJson({ fetch: fakeFetch(res).fetch });
    expect(allUnknown(v)).toBe(true);
  });

  it('通信の失敗 → 全領域 unknown（投げない）', async () => {
    const fetch: FetchLike = async () => {
      throw new TypeError('Failed to fetch');
    };
    expect(allUnknown(await loadSourcesJson({ fetch }))).toBe(true);
  });

  it('AbortError は投げ直す', async () => {
    const fetch: FetchLike = async () => {
      throw new DOMException('aborted', 'AbortError');
    };
    await expect(loadSourcesJson({ fetch })).rejects.toMatchObject({ name: 'AbortError' });
  });
});
