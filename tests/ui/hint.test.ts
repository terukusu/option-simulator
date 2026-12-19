import { describe, expect, it } from 'vitest';
import {
  hintAbove,
  hintAlign,
  hintNext,
  hintTall,
  popAlign,
  revealDelta,
} from '../../ui/view/hint';

/** #63: 説明の吹き出し（ⓘ）の開閉と寄せ。 */
describe('hintNext（開閉）', () => {
  it('toggle で開く・もう一度で閉じる', () => {
    expect(hintNext(false, 'toggle')).toBe(true);
    expect(hintNext(true, 'toggle')).toBe(false);
  });

  it('外側のタップ・Esc で閉じる（閉じているときは閉じたまま）', () => {
    expect(hintNext(true, 'outside')).toBe(false);
    expect(hintNext(true, 'escape')).toBe(false);
    expect(hintNext(false, 'outside')).toBe(false);
    expect(hintNext(false, 'escape')).toBe(false);
  });

  it('ほかの出来事（他の ⓘ が開いた）で閉じる', () => {
    expect(hintNext(true, 'other')).toBe(false);
    expect(hintNext(false, 'other')).toBe(false);
  });
});

describe('hintAlign（左右の寄せ）', () => {
  it('ボタンの中心が行の左半分なら start、右半分なら end', () => {
    expect(hintAlign(20, 0, 360)).toBe('start');
    expect(hintAlign(179, 0, 360)).toBe('start');
    expect(hintAlign(181, 0, 360)).toBe('end');
    expect(hintAlign(350, 0, 360)).toBe('end');
  });

  it('行が画面の途中から始まっても行の中で判定する', () => {
    expect(hintAlign(900, 800, 1200)).toBe('start');
    expect(hintAlign(1100, 800, 1200)).toBe('end');
  });

  it('幅 0 の行（測れない）は start', () => {
    expect(hintAlign(10, 0, 0)).toBe('start');
  });
});

/** #344: ポップオーバーの左右の揃え（start / end / どちらも入らなければ fit = 窓の左右 8px の内側で中央）。 */
describe('popAlign（吹き出しの幅を見た揃え）', () => {
  it('好みの側が入れば hintAlign と同じ答え（既存の例・幅は小さい値）', () => {
    const w = 10;
    for (const [c, l, r] of [
      [20, 0, 360],
      [179, 0, 360],
      [181, 0, 360],
      [350, 0, 360],
      [900, 800, 1200],
      [1100, 800, 1200],
    ] as const) {
      expect(popAlign(c - 9, c + 9, w, l, r)).toBe(hintAlign(c, l, r));
    }
  });

  it('好みの側が入らなければ反対側を見て、入る側を返す（返した側は必ず基準の中に入る）', () => {
    // 好み（中心が基準の中央より右なら end）は、ボタンの外側の余白が広い側なので、好みが入らずに反対側だけが入ることは
    // 幾何的に起きない（反対側の余白は好みの側以下）。性質として「返した start / end は入る」「好みが入れば好み」を格子で確かめる
    const L = 0;
    const R = 360;
    for (let left = 0; left <= 342; left += 3) {
      const right = left + 18;
      for (let w = 10; w <= 400; w += 7) {
        const a = popAlign(left, right, w, L, R);
        const startFits = left + w <= R + 0.5;
        const endFits = right - w >= L - 0.5;
        const pref = hintAlign((left + right) / 2, L, R);
        if (a === 'start') expect(startFits).toBe(true);
        if (a === 'end') expect(endFits).toBe(true);
        if (a === 'fit') expect(startFits || endFits).toBe(false);
        if (pref === 'start' && startFits) expect(a).toBe('start');
        if (pref === 'end' && endFits) expect(a).toBe('end');
      }
    }
    // 中ほどのボタン: 小さい幅は好み（start / end）、どちらにも入らない幅で fit
    expect(popAlign(190, 208, 170, 0, 360)).toBe('end');
    expect(popAlign(190, 208, 209, 0, 360)).toBe('fit');
    expect(popAlign(140, 158, 220, 0, 360)).toBe('start');
    expect(popAlign(140, 158, 221, 0, 360)).toBe('fit');
  });

  it('どちらにも入らなければ fit（#344 のポジションの ⓘ: 360・390 の窓・幅 320）', () => {
    expect(popAlign(185, 203, 320, 0, 360)).toBe('fit');
    expect(popAlign(215, 233, 320, 0, 390)).toBe('fit');
  });

  it('測れない値（NaN・幅 0・基準の幅 0）は start', () => {
    expect(popAlign(Number.NaN, 203, 320, 0, 360)).toBe('start');
    expect(popAlign(185, 203, Number.NaN, 0, 360)).toBe('start');
    expect(popAlign(185, 203, 0, 0, 360)).toBe('start');
    expect(popAlign(185, 203, -5, 0, 360)).toBe('start');
    expect(popAlign(185, 203, 320, 0, 0)).toBe('start');
    expect(popAlign(185, 203, 320, 0, Number.POSITIVE_INFINITY)).toBe('start');
  });

  it('ちょうど入る（境界・0.5px の許し）は入る扱い', () => {
    // start: 40 + 320 = 360 ちょうど、好み start（中心 49 < 180）
    expect(popAlign(40, 58, 320, 0, 360)).toBe('start');
    expect(popAlign(40.5, 58, 320, 0, 360)).toBe('start');
    expect(popAlign(41, 58, 320, 0, 360)).toBe('fit');
    // end: 320 − 320 = 0 ちょうど、好み end（中心 311 > 180）
    expect(popAlign(302, 320, 320, 0, 360)).toBe('end');
    expect(popAlign(302, 319.5, 320, 0, 360)).toBe('end');
    expect(popAlign(302, 319, 320, 0, 360)).toBe('fit');
  });
});

/** #107: 開いた全文のポップオーバーをスクロールする祖先（.panel-body）の中で見せる量。 */
describe('revealDelta（祖先の scrollTop の増分）', () => {
  it('入っていれば 0', () => {
    expect(revealDelta(120, 300, 100, 500)).toBe(0);
    expect(revealDelta(120, 500, 100, 500)).toBe(0);
  });

  it('下にはみ出す量だけ正', () => {
    expect(revealDelta(300, 560, 100, 500)).toBe(60);
  });

  it('上端を越えて動かさない（host の高さが足りないときは上端を揃える）', () => {
    expect(revealDelta(150, 700, 100, 400)).toBe(50);
    expect(revealDelta(100, 700, 100, 400)).toBe(0);
  });

  it('負にならない・NaN は 0', () => {
    expect(revealDelta(50, 700, 100, 400)).toBe(0);
    expect(revealDelta(Number.NaN, 700, 100, 400)).toBe(0);
    expect(revealDelta(150, Number.NaN, 100, 400)).toBe(0);
    expect(revealDelta(150, 700, 100, Number.NaN)).toBe(0);
  });
});

/** #320 第 2 弾: 窓の下端で切れる吹き出しはボタンの上に開く */
describe('hintAbove（上に開くか）', () => {
  it('下に入れば下のまま', () => {
    // ボタン 700〜718・すき間 4・高さ 150 → 下は 722〜872
    expect(hintAbove(700, 718, 4, 150, 0, 900)).toBe(false);
    expect(hintAbove(700, 718, 4, 178, 0, 900)).toBe(false);
  });

  it('下で切れ、上に入れば上', () => {
    // ボタン 705〜723・すき間 4・高さ 413 → 下は 727〜1140（切れる）、上は 288〜701
    expect(hintAbove(705, 723, 4, 413, 0, 900)).toBe(true);
  });

  it('境目: 上の余地がちょうど高さ + すき間なら上（ボタンの高さを余地から引かない）', () => {
    // 窓 800・ボタン 417〜435・すき間 4・高さ 413 → 下は 852 まで（切れる）、上は 0〜413 でちょうど入る
    // （ボタンの高さ 18 を余地から引くと 18px 足りないと見誤る）
    expect(hintAbove(417, 435, 4, 413, 0, 800)).toBe(true);
    // 1px 足りなければ下のまま
    expect(hintAbove(416, 434, 4, 413, 0, 800)).toBe(false);
  });

  it('上にも入らなければ下のまま（今までどおり）', () => {
    expect(hintAbove(200, 218, 4, 913, 0, 900)).toBe(false);
  });

  it('不正な値は下のまま', () => {
    expect(hintAbove(Number.NaN, 718, 4, 413, 0, 900)).toBe(false);
    expect(hintAbove(705, 723, 4, 0, 0, 900)).toBe(false);
  });
});

describe('hintTall（#441 上下どちらにも入らないか）', () => {
  it('下にも上にも入らないときだけ true', () => {
    // 窓 780px・ボタン 540〜566・高さ 629px: 下 566 + 4 + 629 > 780、上 540 − 4 − 629 < 0
    expect(hintTall(540, 566, 4, 629, 0, 780)).toBe(true);
    // 上に入る / 下に入る
    expect(hintTall(540, 566, 4, 500, 0, 780)).toBe(false);
    expect(hintTall(100, 126, 4, 600, 0, 780)).toBe(false);
    // 測れない値・高さ 0 は false
    expect(hintTall(Number.NaN, 566, 4, 629, 0, 780)).toBe(false);
    expect(hintTall(540, 566, 4, 0, 0, 780)).toBe(false);
  });
});
