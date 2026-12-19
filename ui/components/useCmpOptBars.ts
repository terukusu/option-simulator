/**
 * 比較のパネルの銘柄の系列（#441）の読み込み（DOM を持たない常駐のフック。useCompareHistory の中で呼ぶ = NextApp が持つ）。
 * 銘柄の推移（useOptionBars）とは別の状態で、規則は同じ: 見えている（active）間に、まだ読んでいないキー（銘柄 × 読む足）だけを
 * 1 回読む。自動では読み直さない（ポーリングしない）。⟳（refresh）で今の口を全部、[再試行]（retry）でその口だけを読み直す。
 * 最近の OPT_MEMO_SIZE キーをメモリに持つ（保存しない。追い出したキーの読み込みは止める）。
 *
 * - 口（port = ltd|k|type）は値段と IV で共有（同じ銘柄は 1 回の読み込み）。週足は日足のキーを読む（optSource）
 * - 口の集合が変わった（行使価格の送り・限月の替え・銘柄を足す）ときは CMP_OPT_WAIT_MS 待ってから読む（変わるたびに待ち直す =
 *   Stepper の連打で 1 回）。集合が同じ（初めて見えた・足の切替・⟳・[再試行]）ならすぐ読む。待っている口は「読み中」
 * - loadedAt = 応答を受けた時刻（clock()。UNIX 秒。右端の足の確定前の判定 = cmpOptInProgress）
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { loadOptionBars, type OptionBarsData, type OptionBarsTf } from '../../data';
import type { CmpOptPort } from '../view/compare';
import { cmpOptEvict, cmpOptToLoad, cmpOptWaitMs } from '../view/compareOpt';
import { optKey } from '../view/optHistory';
import { OPT_MEMO_SIZE } from './useOptionBars';

/** 1 口の読み込み（loading の間も前の data を持つ = ⟳ の間は前の足を描く） */
export interface CmpOptEntry {
  status: 'loading' | 'ready' | 'failed';
  data: OptionBarsData | null;
  /** 応答を受けた時刻（UNIX 秒。まだ無ければ null） */
  loadedAt: number | null;
}

export interface CmpOptBarsCtl {
  /** 今の口ごとの読み込み（口のキー → entry。待っている・まだ読んでいない口は loading・data null） */
  entries: ReadonlyMap<string, CmpOptEntry>;
  refresh: () => void;
  retry: (port: string) => void;
}

const WAITING: CmpOptEntry = { status: 'loading', data: null, loadedAt: null };

export function useCmpOptBars(p: {
  active: boolean;
  ports: readonly CmpOptPort[];
  /** 読む足（null = 足が銘柄の対象外 = 読まない） */
  src: OptionBarsTf | null;
  endpoint: string;
  /** 今の時刻（UNIX 秒） */
  clock: () => number;
}): CmpOptBarsCtl {
  const { active, ports, src } = p;
  const [memo, setMemo] = useState<ReadonlyMap<string, CmpOptEntry>>(() => new Map());
  const memoRef = useRef(memo);
  const inflight = useRef(new Map<string, AbortController>());
  const cfg = useRef({ endpoint: p.endpoint, clock: p.clock, ports, src, active });
  cfg.current = { endpoint: p.endpoint, clock: p.clock, ports, src, active };

  // 口の集合が変わった時刻（初めての集合は待たない）
  const setKey = ports.map((x) => x.port).join(',');
  const lastSet = useRef<string | null>(null);
  const changedAt = useRef<number | null>(null);
  if (lastSet.current !== setKey) {
    if (lastSet.current !== null) changedAt.current = Date.now();
    lastSet.current = setKey;
  }

  const put = useCallback((key: string, e: CmpOptEntry) => {
    const next = new Map(memoRef.current);
    next.delete(key);
    next.set(key, e);
    // 今の口のキーは追い出さない（cmpOptEvict。#441 レビュー N1）
    const c = cfg.current;
    const f = c.src;
    const keep = new Set(f === null ? [] : c.ports.map((x) => optKey(x, f)));
    for (const old of cmpOptEvict([...next.keys()], keep, OPT_MEMO_SIZE)) {
      next.delete(old);
      inflight.current.get(old)?.abort();
      inflight.current.delete(old);
    }
    memoRef.current = next;
    setMemo(next);
  }, []);

  const start = useCallback(
    (t: CmpOptPort, f: OptionBarsTf) => {
      const key = optKey(t, f);
      if (inflight.current.has(key)) return;
      const prev = memoRef.current.get(key);
      put(key, { status: 'loading', data: prev?.data ?? null, loadedAt: prev?.loadedAt ?? null });
      const ac = new AbortController();
      inflight.current.set(key, ac);
      loadOptionBars(
        f,
        { ltd: t.ltd, k: t.k, type: t.type },
        { endpoint: cfg.current.endpoint, signal: ac.signal },
      ).then(
        (data) => {
          if (inflight.current.get(key) !== ac) return;
          inflight.current.delete(key);
          put(key, { status: 'ready', data, loadedAt: cfg.current.clock() });
        },
        (e: unknown) => {
          if (inflight.current.get(key) !== ac) return;
          inflight.current.delete(key);
          if (e instanceof Error && e.name === 'AbortError') return;
          const old = memoRef.current.get(key);
          put(key, { status: 'failed', data: old?.data ?? null, loadedAt: old?.loadedAt ?? null });
        },
      );
    },
    [put],
  );

  // 見えている間に、まだ読んでいないキーだけを読む（失敗したキーは [再試行] まで読まない）。口の集合が変わってから
  // CMP_OPT_WAIT_MS 経っていなければ残りの時間を待つ（変わるたびにこの effect が走り直して待ち直す）
  useEffect(() => {
    if (!active || src === null) return;
    const run = () => {
      const c = cfg.current;
      if (!c.active || c.src === null) return;
      const f = c.src;
      const want = c.ports.map((x) => optKey(x, f));
      const load = new Set(
        cmpOptToLoad(want, (k) => memoRef.current.has(k) || inflight.current.has(k)),
      );
      for (const x of c.ports) if (load.has(optKey(x, f))) start(x, f);
    };
    const wait = cmpOptWaitMs(changedAt.current, Date.now());
    if (wait === 0) {
      run();
      return;
    }
    const timer = setTimeout(run, wait);
    return () => clearTimeout(timer);
  }, [active, src, setKey, start]);
  useEffect(
    () => () => {
      for (const ac of inflight.current.values()) ac.abort();
      inflight.current.clear();
    },
    [],
  );

  const refresh = useCallback(() => {
    const c = cfg.current;
    const f = c.src;
    if (f === null) return;
    for (const x of c.ports) start(x, f);
  }, [start]);
  const retry = useCallback(
    (port: string) => {
      const c = cfg.current;
      const f = c.src;
      const x = c.ports.find((q) => q.port === port);
      if (f !== null && x) start(x, f);
    },
    [start],
  );

  const entries = useMemo(() => {
    const out = new Map<string, CmpOptEntry>();
    if (src === null) return out;
    for (const x of ports) out.set(x.port, memo.get(optKey(x, src)) ?? WAITING);
    return out;
  }, [memo, ports, src]);

  return { entries, refresh, retry };
}
