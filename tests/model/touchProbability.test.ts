import { describe, expect, it } from 'vitest';
import { black76Price } from '../../model/black76';
import { normCdf } from '../../model/normal';
import { PiecewiseLinearSmile } from '../../model/smile';
import { DAY_MS, T_MIN_YEARS } from '../../model/time';
import { type TouchMonth, touchAt, touchProbability } from '../../model/touchProbability';
import { EVAL_TIME, M1, makeMarket, touchMonthsOfMarket } from '../support/market';
import { rng } from '../support/synthChain';

/**
 * #399: 到達確率（設計 docs/design.md 5.16）。値はすべて架空。合成の板は tests/support/market.ts（SVI・ρ −0.7 の負の skew）。
 */

const X0 = 60_000;

const touch = (ratio: number, sigma: number, tau: number) => {
  const p = touchProbability(X0, X0 * ratio, sigma, tau);
  if (p === null) throw new Error('null');
  return p;
};

describe('到達確率の性質', () => {
  it('B = X₀ で触れる 1（外の側は無い = null）', () => {
    for (const sigma of [0.1, 0.25, 0.8]) {
      for (const tau of [1 / 365, 30 / 365, 1]) {
        expect(touchProbability(X0, X0, sigma, tau)).toEqual({ touch: 1, end: null });
      }
    }
  });

  it('下抜けで B/X₀ = 0.01、上抜けで B/X₀ = 100 のとき < 1e−6', () => {
    for (const sigma of [0.1, 0.25, 0.5]) {
      for (const tau of [3 / 365, 30 / 365, 1]) {
        const lo = touch(0.01, sigma, tau);
        const hi = touch(100, sigma, tau);
        expect(lo.touch).toBeLessThan(1e-6);
        expect(hi.touch).toBeLessThan(1e-6);
        expect(lo.end).toBeLessThan(1e-6);
        expect(hi.end).toBeLessThan(1e-6);
      }
    }
  });

  it('下抜けは B・σ・τ について単調増加、上抜けは B について単調減少', () => {
    const lows = [0.6, 0.7, 0.8, 0.85, 0.9, 0.95, 0.98, 0.995];
    const highs = [1.005, 1.02, 1.05, 1.1, 1.2, 1.4, 1.8];
    const sigmas = [0.05, 0.1, 0.2, 0.3, 0.5, 0.8];
    const taus = [1 / 365, 3 / 365, 10 / 365, 30 / 365, 90 / 365, 1];
    for (const sigma of sigmas) {
      for (const tau of taus) {
        const lo = lows.map((r) => touch(r, sigma, tau).touch);
        for (let i = 1; i < lo.length; i++) {
          expect(lo[i] as number).toBeGreaterThanOrEqual(lo[i - 1] as number);
        }
        const hi = highs.map((r) => touch(r, sigma, tau).touch);
        for (let i = 1; i < hi.length; i++) {
          expect(hi[i] as number).toBeLessThanOrEqual(hi[i - 1] as number);
        }
      }
    }
    for (const r of [0.8, 0.9, 0.95]) {
      for (const tau of taus) {
        const s = sigmas.map((sg) => touch(r, sg, tau).touch);
        for (let i = 1; i < s.length; i++) {
          expect(s[i] as number).toBeGreaterThanOrEqual(s[i - 1] as number);
        }
      }
      for (const sigma of sigmas) {
        const t = taus.map((tau) => touch(r, sigma, tau).touch);
        for (let i = 1; i < t.length; i++) {
          expect(t[i] as number).toBeGreaterThanOrEqual(t[i - 1] as number);
        }
      }
    }
  });

  it('期間の終わりの確率 ≤ 到達確率 ≤ 1（種 1 の 200 ケース）', () => {
    const rnd = rng(1);
    for (let n = 0; n < 200; n++) {
      const x0 = 20_000 + rnd() * 60_000;
      const ratio = 0.5 + rnd();
      const sigma = 0.05 + rnd() * 0.95;
      const tau = (1 / 365 / 24) * 10 ** (rnd() * Math.log10(365 * 24));
      const p = touchProbability(x0, x0 * ratio, sigma, tau);
      expect(p).not.toBeNull();
      const { touch: t, end } = p as { touch: number; end: number };
      expect(Number.isFinite(t) && Number.isFinite(end)).toBe(true);
      expect(end).toBeGreaterThanOrEqual(0);
      expect(end).toBeLessThanOrEqual(t);
      expect(t).toBeLessThanOrEqual(1);
    }
  });
});

describe('到達確率の文献値: 初到達時刻の密度（逆ガウス）の積分と一致', () => {
  /**
   * ドリフト μ・拡散 σ のブラウン運動が 0 から出て水準 b（≠ 0）に初めて届く時刻の密度
   * f(t) = |b| / (σ √(2π t³)) · exp(−(b − μt)² / (2σ²t))（Shreve "Stochastic Calculus for Finance II" 3.7 節の
   * 初到達時刻の分布をドリフトつきに直したもの = 7.2 節）。ln F は μ = −σ²/2。∫₀^τ f(t) dt = 閉じた式の到達確率。
   * t = u² と置いて u で複合 Simpson（t → 0 の端で密度は 0 に潰れる）
   */
  const firstPassage = (ratio: number, sigma: number, tau: number) => {
    const b = Math.log(ratio);
    const mu = (-sigma * sigma) / 2;
    const n = 20_000;
    const uMax = Math.sqrt(tau);
    const h = uMax / n;
    const g = (u: number) => {
      if (u === 0) return 0;
      const t = u * u;
      const f =
        (Math.abs(b) / (sigma * Math.sqrt(2 * Math.PI * t * t * t))) *
        Math.exp(-((b - mu * t) ** 2) / (2 * sigma * sigma * t));
      return f * 2 * u;
    };
    let sum = g(0) + g(uMax);
    for (let i = 1; i < n; i++) sum += (i % 2 === 1 ? 4 : 2) * g(i * h);
    return (sum * h) / 3;
  };

  it('σ 0.25・0.4、τ 3〜90 日、B/X₀ 0.85〜1.15 で ±1e−8', () => {
    for (const sigma of [0.25, 0.4]) {
      for (const tau of [3 / 365, 30 / 365, 90 / 365]) {
        for (const ratio of [0.85, 0.9, 0.95, 0.98, 1.02, 1.05, 1.15]) {
          expect(
            Math.abs(touch(ratio, sigma, tau).touch - firstPassage(ratio, sigma, tau)),
          ).toBeLessThan(1e-8);
        }
      }
    }
  });
});

describe('モンテカルロとの照合（AC2）', () => {
  /**
   * 種固定（mulberry32）・正規乱数は Marsaglia の極座標法。ln F の 1 刻みの増分 = −σ²Δt/2 + σ√Δt·Z（F はマルチンゲール）。20,000 本 × 2,000 刻み。
   *
   * 刻みの数の根拠: 格子点だけで触れたかを見ると、刻みの間の触れを取りこぼして連続の監視より小さく出る。その偏りは
   * 障壁を 0.5826·σ√Δt だけ遠ざけたのと同じ（Broadie–Glasserman–Kou, "A continuity correction for discrete barrier
   * options", Math. Finance 7 (1997)）。σ = 0.25・30 日・2,000 刻みで 0.5826·σ√Δt ≈ 0.00093（対数）、B/X₀ = 0.95 の
   * 到達確率の障壁についての傾き ≈ 2φ(0.72)/0.0717 ≈ 8.6 から偏り ≈ −0.008 で、±0.01 の大半を使う。そこで各刻みで
   * 両端の値を条件にしたブラウン橋が刻みの間に障壁を越える確率 exp(−2ac/(σ²Δt))（a・c = 両端から障壁までの対数の距離）
   * で一様乱数を引き、刻みの間の触れも数える（連続の道の触れを偏りなく標本にする。ドリフトは端を条件にすると消える）。
   * 2,000 刻みはブラウン橋の判定の上では過剰だが AC の本数・刻みのまま。統計の誤差の標準偏差は ≤ √(0.25/20,000) ≈ 0.0035。
   * 触れた道はそこで打ち切る。6 ケースで数秒（手元の実測は phase の記録）
   */
  const mcTouch = (ratio: number, sigma: number, tau: number, seed: number) => {
    const rnd = rng(seed);
    const steps = 2_000;
    const paths = 20_000;
    const dt = tau / steps;
    const sd = sigma * Math.sqrt(dt);
    const drift = -0.5 * sigma * sigma * dt;
    const lb = Math.log(ratio);
    const down = ratio < 1;
    const k = 2 / (sd * sd);
    // Marsaglia の極座標法（Box–Muller の三角関数を使わない形。1 回で 2 個）
    let spare = Number.NaN;
    const normal = () => {
      if (!Number.isNaN(spare)) {
        const z = spare;
        spare = Number.NaN;
        return z;
      }
      let u = 0;
      let v = 0;
      let q = 0;
      do {
        u = 2 * rnd() - 1;
        v = 2 * rnd() - 1;
        q = u * u + v * v;
      } while (q >= 1 || q === 0);
      const m = Math.sqrt((-2 * Math.log(q)) / q);
      spare = v * m;
      return u * m;
    };
    let hits = 0;
    for (let p = 0; p < paths; p++) {
      let x = 0;
      for (let i = 0; i < steps; i++) {
        const y = x + drift + sd * normal();
        const a = down ? x - lb : lb - x;
        const c = down ? y - lb : lb - y;
        if (c <= 0) {
          hits++;
          break;
        }
        const e = a * c * k;
        if (e < 40 && rnd() < Math.exp(-e)) {
          hits++;
          break;
        }
        x = y;
      }
    }
    return hits / paths;
  };

  let seed = 399;
  for (const tau of [3 / 365, 30 / 365]) {
    for (const ratio of [0.9, 0.95, 1.05]) {
      const s = seed++;
      it(`σ 0.25・τ ${Math.round(tau * 365)} 日・B/X₀ ${ratio}: 触れた割合と閉じた式の差が ±0.01`, () => {
        const want = touch(ratio, 0.25, tau).touch;
        const got = mcTouch(ratio, 0.25, tau, s);
        expect(Math.abs(got - want)).toBeLessThanOrEqual(0.01);
      });
    }
  }
});

describe('期間の終わりの確率 = Black-76 の put（r = 0）の K についての差分', () => {
  const diff = (sigma: number, tau: number, k: number, hRatio: number) => {
    const h = hRatio * k;
    return (
      (black76Price('put', X0, k + h, tau, sigma, 0) -
        black76Price('put', X0, k - h, tau, sigma, 0)) /
      (2 * h)
    );
  };
  const ratios = [0.8, 0.85, 0.9, 0.95, 0.98, 1.02, 1.05, 1.1, 1.2];

  /** 中心差分の打ち切りの誤差の主項 h²/6·|P'''(K)|、P''' = φ(d₂)/(K²s)·(d₂/s − 1)（s = σ√τ、r = 0） */
  const truncation = (sigma: number, tau: number, k: number, hRatio: number) => {
    const s = sigma * Math.sqrt(tau);
    const d2 = Math.log(X0 / k) / s - s / 2;
    const h = hRatio * k;
    return (
      ((h * h) / 6) *
      Math.abs((Math.exp((-d2 * d2) / 2) / Math.sqrt(2 * Math.PI) / (k * k * s)) * (d2 / s - 1))
    );
  };

  it('h = 1e−3 × K、s = σ√τ ≥ 0.28 の組で ±1e−6（下抜けは ∂P/∂K、上抜けは 1 − ∂P/∂K）', () => {
    // AC2 は h = 1e−3K で ±1e−6。中心差分 (P(K+h) − P(K−h))/2h の打ち切りの誤差の主項は h²/6·|P'''(K)|
    // = 1e−6/6·φ(d₂)/s·|d₂/s − 1|（h = 1e−3K を代入すると K が消える）で、s = σ√τ が小さい（τ が短い）ほど大きい:
    // σ 0.25 で 3 日（s 0.023）・B/X₀ 0.95 は d₂ 2.25・d₂/s 99 → 約 2.3e−4、30 日（s 0.072）・0.95 は d₂ 0.68・d₂/s 9.5 →
    // 約 6.3e−6、0.25 年（s 0.125）・0.80 は 約 1.5e−6（実測の差も −1.5e−6 で、打ち切りの見積もりどおり）。式の誤りではなく
    // 差分の誤差なので、h = 1e−3K の比較は打ち切りの主項が < 7.5e−7 の組（s ≥ 0.28: σ 0.25・τ 2 年、σ 0.4・τ 0.5 / 1 年、
    // σ 0.5・τ 1 年。最大は σ 0.25・τ 2 年・1.2 の 4.4e−7）に絞り、組ごとに主項を expect で固定する。短い τ（3・30 日）は
    // h = 1e−5K（主項が 1e−4 倍 = < 1e−8、桁落ちは P ~ 1e3 円 × ε / 2h ~ 1e−13）で同じ ±1e−6 を確かめる（許容誤差は緩めない）
    for (const [sigma, tau] of [
      [0.25, 2],
      [0.4, 0.5],
      [0.4, 1],
      [0.5, 1],
    ] as const) {
      for (const r of ratios) {
        const k = X0 * r;
        expect(truncation(sigma, tau, k, 1e-3)).toBeLessThan(7.5e-7);
        {
          const p = touch(r, sigma, tau);
          const d = diff(sigma, tau, k, 1e-3);
          const want = r < 1 ? d : 1 - d;
          expect(Math.abs((p.end as number) - want)).toBeLessThan(1e-6);
        }
      }
    }
  });

  it('短い τ（3・30 日、σ 0.25）は h = 1e−5 × K で ±1e−6（打ち切りの誤差 < 1e−8）', () => {
    for (const tau of [3 / 365, 30 / 365]) {
      for (const r of ratios) {
        const k = X0 * r;
        expect(truncation(0.25, tau, k, 1e-5)).toBeLessThan(1e-8);
        const p = touch(r, 0.25, tau);
        const d = diff(0.25, tau, k, 1e-5);
        const want = r < 1 ? d : 1 - d;
        expect(Math.abs((p.end as number) - want)).toBeLessThan(1e-6);
      }
    }
  });

  it('閉じた式どおり: 下抜けの end = Φ((b + s²/2)/s)', () => {
    const s = 0.25 * Math.sqrt(30 / 365);
    const b = Math.log(0.95);
    expect(touch(0.95, 0.25, 30 / 365).end).toBeCloseTo(normCdf((b + (s * s) / 2) / s), 15);
  });
});

describe('端の扱い', () => {
  it('τ ≤ T_min（B ≠ X₀）は触れる 0・外 0、T_min をわずかに超えると正', () => {
    expect(touchProbability(X0, X0 * 0.99, 0.25, T_MIN_YEARS)).toEqual({ touch: 0, end: 0 });
    expect(touchProbability(X0, X0 * 1.01, 0.25, 0)).toEqual({ touch: 0, end: 0 });
    expect(touchProbability(X0, X0 * 1.01, 0.25, -1)).toEqual({ touch: 0, end: 0 });
    expect(touchProbability(X0, X0 * 0.9999, 0.25, T_MIN_YEARS * 2)?.touch).toBeGreaterThan(0);
  });

  it('σ が 0 以下・有限でない、B・X₀ が 0 以下・有限でない、τ が有限でない → null', () => {
    for (const sigma of [0, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(touchProbability(X0, X0 * 0.9, sigma, 0.1)).toBeNull();
    }
    for (const b of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(touchProbability(X0, b, 0.25, 0.1)).toBeNull();
    }
    expect(touchProbability(0, X0, 0.25, 0.1)).toBeNull();
    expect(touchProbability(Number.NaN, X0, 0.25, 0.1)).toBeNull();
    expect(touchProbability(X0, X0 * 0.9, 0.25, Number.NaN)).toBeNull();
    expect(touchProbability(X0, X0 * 0.9, 0.25, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('σ の選び方（touchAt）', () => {
  const flat = (sigma: number, T: number) =>
    new PiecewiseLinearSmile(
      [-0.3, -0.1, 0, 0.1, 0.3].map((x) => ({ x, w: sigma * sigma * T })),
      T,
    );
  const sq1 = EVAL_TIME + 30 * DAY_MS;
  const sq2 = EVAL_TIME + 58 * DAY_MS;
  const flatMonths: TouchMonth[] = [
    { sqTime: sq2, forward: 60_100, smile: flat(0.3, 58 / 365), atmIv: 0.3 },
    { sqTime: sq1, forward: 60_000, smile: flat(0.2, 30 / 365), atmIv: 0.2 },
  ];
  const at = (
    days: number,
    barrier: number,
    months = flatMonths,
    basisMode: 'yen' | 'pct' = 'yen',
  ) => touchAt({ x0: 60_000, barrier, evalTime: EVAL_TIME, days, months, basisMode });

  it('平らなスマイルで ATM の IV と一致（1 限月を SQ 順に選ぶ）', () => {
    const r = at(3, 54_000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.month).toBe(0);
    expect(r.source).toBe('smile');
    expect(r.sigma).toBeCloseTo(0.2, 12);
    const want = touchProbability(60_000, 54_000, 0.2, 3 / 365);
    expect(r.touch).toBeCloseTo(want?.touch as number, 12);
    expect(r.end).toBeCloseTo(want?.end as number, 12);
  });

  it('τ の終わりが 1 限月の SQ を越えると 2 限月のスマイル（円: B + F₂ − X₀ を F₂ から）', () => {
    const r = at(40, 54_000);
    expect(r.ok && r.month).toBe(1);
    if (!r.ok) return;
    expect(r.sigma).toBeCloseTo(0.3, 12);
    const want = touchProbability(60_100, 54_100, 0.3, 40 / 365);
    expect(r.touch).toBeCloseTo(want?.touch as number, 12);
    // %: B · F₂ / X₀
    const p = at(40, 54_000, flatMonths, 'pct');
    const wantPct = touchProbability(60_100, (54_000 * 60_100) / 60_000, 0.3, 40 / 365);
    expect(p.ok && p.touch).toBeCloseTo(wantPct?.touch as number, 12);
  });

  it('終わりがちょうど SQ は その限月、2 限月の SQ を越えると null（beyond_expiry）', () => {
    expect(at(30, 54_000)).toMatchObject({ ok: true, month: 0 });
    expect(at(58, 54_000)).toMatchObject({ ok: true, month: 1 });
    expect(at(58.01, 54_000)).toEqual({ ok: false, reason: 'beyond_expiry' });
    // 3 限月があっても 2 限月まで
    const three = [
      ...flatMonths,
      { sqTime: EVAL_TIME + 90 * DAY_MS, forward: 60_200, smile: flat(0.3, 90 / 365), atmIv: 0.3 },
    ];
    expect(at(60, 54_000, three)).toEqual({ ok: false, reason: 'beyond_expiry' });
    // SQ を過ぎた限月は数えない
    const past = [{ ...(flatMonths[1] as TouchMonth), sqTime: EVAL_TIME - DAY_MS }, ...flatMonths];
    expect(at(3, 54_000, past)).toMatchObject({ ok: true, month: 0, sigma: 0.2 });
  });

  it('スマイルが無ければ ATM の IV、それも無ければ null（no_sigma）。B = X₀ は 1', () => {
    const noSmile = flatMonths.map((m) => ({ ...m, smile: null }));
    expect(at(3, 54_000, noSmile)).toMatchObject({ ok: true, source: 'atm', sigma: 0.2 });
    const none = noSmile.map((m) => ({ ...m, atmIv: null }));
    expect(at(3, 54_000, none)).toEqual({ ok: false, reason: 'no_sigma' });
    expect(at(3, 54_000, [])).toEqual({ ok: false, reason: 'no_sigma' });
    expect(at(3, 60_000)).toMatchObject({ ok: true, touch: 1, end: null });
    // σ が 0 以下に潰れるスマイル（総分散 0）は ATM の IV へ
    const zero = flatMonths.map((m) => ({ ...m, smile: flat(0, 30 / 365) }));
    expect(at(3, 54_000, zero)).toMatchObject({ ok: true, source: 'atm' });
  });

  it('d = 0 は τ = 0 で触れる 0、B ≤ 0・d が負 / 非有限・F ≤ 0 は invalid', () => {
    expect(at(0, 54_000)).toMatchObject({ ok: true, touch: 0, end: 0 });
    expect(at(3, 0)).toEqual({ ok: false, reason: 'invalid' });
    expect(at(-1, 54_000)).toEqual({ ok: false, reason: 'invalid' });
    expect(at(Number.NaN, 54_000)).toEqual({ ok: false, reason: 'invalid' });
    const badF = flatMonths.map((m) => ({ ...m, forward: 0 }));
    expect(at(3, 54_000, badF)).toEqual({ ok: false, reason: 'invalid' });
    // 円モードで B_i = B + F_i − X₀ ≤ 0
    expect(at(3, 50, [{ ...(flatMonths[1] as TouchMonth), forward: 59_000 }])).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('負の skew の合成の板（1 限月 ρ −0.7）で B < F なら ATM の IV での確率より大きい', () => {
    const market = makeMarket();
    const { ctx } = market;
    const months = touchMonthsOfMarket(market);
    const atmIv = months[0]?.atmIv as number;
    for (const ratio of [0.85, 0.9, 0.95, 0.97]) {
      const barrier = M1.F * ratio;
      for (const days of [1, 3, 10, 30]) {
        const r = touchAt({
          x0: ctx.x0,
          barrier,
          evalTime: ctx.evalTime,
          days,
          months,
          basisMode: 'yen',
        });
        expect(r.ok && r.month).toBe(0);
        if (!r.ok) continue;
        expect(r.sigma).toBeGreaterThan(atmIv);
        const flatP = touchProbability(M1.F, barrier, atmIv, days / 365);
        expect(r.touch).toBeGreaterThan(flatP?.touch as number);
      }
    }
  });
});
