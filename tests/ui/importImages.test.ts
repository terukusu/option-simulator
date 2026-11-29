import { describe, expect, it } from 'vitest';
import {
  autoRetryBusy,
  canStop,
  encoded,
  IMPORT_MAX_IMAGES,
  type ImageItem,
  imageStateText,
  imagesBlocked,
  imagesSummary,
  nextToRead,
  retryImage,
  room,
  STOPPED_TEXT,
  settle,
  stoppedText,
  stopsQueue,
  stopWaiting,
  takeFiles,
  tooManyText,
} from '../../ui/view/importImages';
import { ABORTED_TEXT, IMPORT_NOTICE } from '../../ui/view/positionImport';

/** #406: 複数枚の画像の待ち行列（ui/view/importImages.ts。純関数。画像は偽の値） */

const item = (no: number, state: ImageItem['state'], p: Partial<ImageItem> = {}): ImageItem => ({
  no,
  state,
  image: state === 'encoding' ? null : { fake: no },
  rows: 0,
  msg: null,
  retry: false,
  ...p,
});

describe('#406 AC1: 枚数の上限', () => {
  it(`1 つのダイアログで ${IMPORT_MAX_IMAGES} 枚まで（7 枚選ぶと 6 枚・1 枚は選ばない）`, () => {
    expect(IMPORT_MAX_IMAGES).toBe(6);
    const files = Array.from({ length: 7 }, (_, i) => `f${i}`);
    expect(takeFiles([], files)).toEqual({ take: files.slice(0, 6), dropped: 1 });
    const four = [1, 2, 3, 4].map((n) => item(n, 'done'));
    expect(room(four)).toBe(2);
    expect(takeFiles(four, ['a', 'b', 'c'])).toEqual({ take: ['a', 'b'], dropped: 1 });
    expect(tooManyText(1)).toContain('6 枚まで');
  });
});

describe('#406 AC3: 1 枚ずつ順に送る', () => {
  it('読み取り中があれば次を送らない・待ちの先頭（選んだ順）を送る', () => {
    expect(nextToRead([item(1, 'reading'), item(2, 'waiting')])).toBeNull();
    expect(nextToRead([item(1, 'done'), item(2, 'encoding'), item(3, 'waiting')])).toBe(3);
    expect(nextToRead([item(1, 'done'), item(2, 'failed')])).toBeNull();
  });

  it('画像ごとの失敗は次へ進む・上限やセッション切れなどは待ちの画像も止める', () => {
    for (const c of ['bad_result', 'no_result', 'timeout', 'too_large', 'not_positions', 'aborted'])
      expect(stopsQueue(c)).toBe(false);
    for (const c of ['limit', 'session_expired', 'disabled', 'rate_limited', 'busy', 'network'])
      expect(stopsQueue(c)).toBe(true);
    const xs = [item(1, 'reading'), item(2, 'waiting'), item(3, 'done', { rows: 2 })];
    const go = settle(xs, 1, { ok: false, text: '読めない', reload: false, stop: false });
    expect(go.map((i) => i.state)).toEqual(['failed', 'waiting', 'done']);
    expect(nextToRead(go)).toBe(2);
    const halt = settle(xs, 1, { ok: false, text: '上限', reload: false, stop: true });
    expect(halt.map((i) => i.state)).toEqual(['failed', 'failed', 'done']);
    expect(halt[1]?.msg?.text).toBe(STOPPED_TEXT);
    expect(nextToRead(halt)).toBeNull();
  });
});

describe('#406 AC4: 失敗・中止・読み直す', () => {
  it('読めたら done と行の数、失敗は理由と [読み直す]（作り直しの失敗は戻さない）', () => {
    const ok = settle([item(1, 'reading')], 1, { ok: true, rows: 5 });
    expect(ok[0]).toMatchObject({ state: 'done', rows: 5 });
    expect(imageStateText(ok[0] as ImageItem)).toBe('5 行');
    const bad = settle([item(1, 'reading')], 1, {
      ok: false,
      text: 'x',
      reload: false,
      stop: false,
    });
    expect(retryImage(bad, 1)[0]?.state).toBe('waiting');
    const enc = [
      item(1, 'failed', { image: null, retry: false, msg: { text: 'x', reload: false } }),
    ];
    expect(retryImage(enc, 1)[0]?.state).toBe('failed');
  });

  it('[中止] は待ちの画像を止める（読めた画像はそのまま）', () => {
    const xs = stopWaiting([item(1, 'done', { rows: 1 }), item(2, 'waiting'), item(3, 'reading')]);
    expect(xs.map((i) => i.state)).toEqual(['done', 'failed', 'reading']);
    expect(ABORTED_TEXT).toBe('中止しました');
  });

  it('読み取り中・待ち・作り直し中があれば入れられない（理由）・要約の文', () => {
    expect(imagesBlocked([item(1, 'done'), item(2, 'failed')])).toBeNull();
    expect(imagesBlocked([item(1, 'done'), item(2, 'encoding')])).toMatch(/読み取り中/);
    expect(imagesSummary([item(1, 'done'), item(2, 'reading'), item(3, 'waiting')])).toBe(
      '画像 3 枚: 読めた 1・読み取り中 1・待ち 1',
    );
  });
});

describe('#406 AC2: 注意は 1 行・費用の文言なし', () => {
  it('注意に Anthropic・切り取って・保存しません、費用の文言は無い', () => {
    for (const w of ['Anthropic', '切り取って', '保存しません']) expect(IMPORT_NOTICE).toContain(w);
    expect(IMPORT_NOTICE).not.toMatch(/費用|\$/);
    expect(ABORTED_TEXT).not.toMatch(/費用/);
  });
});

describe('#406 レビュー B1: 作り直し中の画像も止まる', () => {
  it('[中止] で作り直し中の画像に止めた印 → 作り直しが終わっても送らない（failed・[読み直す] できる）', () => {
    const xs = stopWaiting([item(1, 'reading'), item(2, 'encoding'), item(3, 'waiting')]);
    expect(xs.map((i) => i.state)).toEqual(['reading', 'encoding', 'failed']);
    expect(xs[1]?.halt).toBe(STOPPED_TEXT);
    expect(imageStateText(xs[1] as ImageItem)).toBe(STOPPED_TEXT);
    const done = encoded(xs, 2, { ok: true, image: { fake: 2 } });
    expect(done[1]).toMatchObject({ state: 'failed', retry: true, msg: { text: STOPPED_TEXT } });
    expect(nextToRead(settle(done, 1, { ok: true, rows: 1 }))).toBeNull();
    expect(retryImage(done, 2)[1]?.state).toBe('waiting');
  });

  it('止める種類の失敗でも作り直し中の画像は送らない（理由つきの文）', () => {
    const xs = settle([item(1, 'reading'), item(2, 'encoding')], 1, {
      ok: false,
      text: '上限',
      reload: false,
      stop: true,
      code: 'budget_exceeded',
    });
    expect(xs[1]?.halt).toBe(stoppedText('budget_exceeded'));
    expect(encoded(xs, 2, { ok: true, image: { fake: 2 } })[1]?.state).toBe('failed');
    expect(stoppedText('budget_exceeded')).toBe('送る前に止めました（今日の上限のため）');
    expect(stoppedText('session_expired')).toContain('ログインの期限切れ');
    expect(stoppedText(null)).toBe(STOPPED_TEXT);
  });

  it('止めていない作り直し中は待ちへ。[中止] は作り直し中だけのときも出る（止めた後は出ない）', () => {
    expect(encoded([item(1, 'encoding')], 1, { ok: true, image: { fake: 1 } })[0]?.state).toBe(
      'waiting',
    );
    expect(encoded([item(1, 'encoding')], 1, { ok: false, text: '大きすぎ' })[0]).toMatchObject({
      state: 'failed',
      retry: false,
    });
    expect(canStop([item(1, 'encoding')])).toBe(true);
    expect(canStop(stopWaiting([item(1, 'encoding')]))).toBe(false);
    expect(canStop([item(1, 'done'), item(2, 'failed')])).toBe(false);
  });
});

describe('#406 レビュー N1: 混み合いは 1 回だけ少し待って送り直す', () => {
  it('busy・rate_limited は 1 回だけ。notBefore の前は送らない（順を守る）', () => {
    expect(autoRetryBusy(item(1, 'reading'), 'busy')).toBe(true);
    expect(autoRetryBusy(item(1, 'reading', { autoRetried: true }), 'busy')).toBe(false);
    expect(autoRetryBusy(item(1, 'reading'), 'budget_exceeded')).toBe(false);
    const xs = [item(1, 'waiting', { notBefore: 1_000, autoRetried: true }), item(2, 'waiting')];
    expect(nextToRead(xs, 500)).toBeNull();
    expect(nextToRead(xs, 1_000)).toBe(1);
    expect(imageStateText(xs[0] as ImageItem)).toMatch(/送り直します/);
  });
});
