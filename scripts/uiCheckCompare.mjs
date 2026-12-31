// 画面の検査の比較のパネル（#439 AC5・AC6。scripts/uiCheck.mjs から呼ぶ。単体では動かない）。
// uiCheck.mjs が Biome の 1 MiB の上限に近いので分けた。共通の手続き（コンテキスト・待ち・測り・判定）は引数で受け取る。
//   npm run ui:check -- --compare            7 幅 × ダーク / ライト（スマホは peek / full）で、IV・HV(20)・先物の 3 本の比較の
//                                            縦・横・折り返し、各行（見出し・足・系列・読み取り）が 1 行で切れない、描画域 ≥ 80px、
//                                            左右の目盛りが svg の内側・右は円の整数、単位の札 % と 円。スマイル・IV 推移・
//                                            先物推移の見出しも切れない（Seg に「比較」が増えた分）。既定の実行にも入る
//   npm run ui:check -- --compare --flows    360×780（タッチ）・1440×900（マウス）で、既定の 2 本・ひな形・トグル・再読み込みで
//                                            戻る・カーソルの読み取りと左右の札・比較の足を変えても IV 推移の足は同じ・
//                                            先物 / 日次の 503 で残りを描いたまま「〈名前〉を読めません」+ [再試行]・板なし・
//                                            要求の回数（起動で 0・開いて各 1 回以内・10 秒で増えない）・仮の HV。--flows にも入る
// #440（系列の設定）: --compare に最も混む組（IV 高 SMA200・HV60 EMA200・先物 安 EMA200）と HV が 1 本の組（HV の日数の Seg）の
//   各行と、設定の吹き出しを開いた状態（360×780 peek / full・390×844・768×1024・1440×900。箱が窓の中・中の Seg / ボタンが切れない・
//   当たり 24px 以上・Esc で閉じる）。--compare --flows に [系列の設定] の手順（MA・[もう 1 本]・aria-disabled・Esc / 戻る・
//   再読み込み・IV 推移 / 先物推移の線が変わらない）
// #441（銘柄）: --compare に銘柄の最も混む組（〈限月〉 〈ATM〉P 安 SMA200・同じ IV EMA200・HV60 EMA200。1 時間足）と銘柄 1 本 + IV の
//   組（日足）の各行、設定を開いた状態に銘柄のブロック（限月の Seg・行使価格の Stepper）。銘柄の限月・行使価格は合成の板
//   （fixtures/synthetic/latest.json）の 1 限月目の ATM の行から実行時に取る。--compare --flows に [銘柄を足す]・[IV]・
//   行使価格の 5 回の送りで要求 1 回・足の対象外の注記・503 と [再試行]・再読み込み・板に無い銘柄・銘柄の推移の足が変わらない・
//   板なしで [銘柄を足す] が押せない

import { readFileSync } from 'node:fs';

/** @param {Record<string, any>} h uiCheck.mjs の共通の手続きと定数 */
export function compareChecks(h) {
  const {
    newContext,
    pageUrl,
    waitReady,
    setShell,
    closeAiPc,
    report,
    check,
    routeNoBoard,
    prefsText,
    twoLegs,
    openOptFromBoard,
    PHONE_MAX,
    WORKSPACE_KEY,
    PREFS_KEY,
    fail,
  } = h;
  /** 比較の検査の幅（タブレット 768・PC の狭い列 1200 / 1280 を足す。SIZES は変えない） */
  const CMP_SIZES = [
    [360, 780],
    [390, 844],
    [768, 1024],
    [900, 1100],
    [1200, 800],
    [1280, 800],
    [1440, 900],
  ];
  /** IV・HV(20)・先物の 3 本（端末の設定の compare） */
  const CMP_ALL3 = [{ kind: 'iv' }, { kind: 'hv', n: 20 }, { kind: 'fut' }];
  /** #440 最も混む組（名前が最も長い 3 本） */
  const CMP_DENSE = [
    { kind: 'iv', f: 'h', ma: 'sma', p: 200 },
    { kind: 'hv', n: 60, ma: 'ema', p: 200 },
    { kind: 'fut', f: 'l', ma: 'ema', p: 200 },
  ];
  /** #440 HV が 1 本の組（系列の行に HV の日数の Seg が出る） */
  const CMP_HV1 = [{ kind: 'hv', n: 20 }, { kind: 'fut' }];
  /** #440 同じ種類 2 本の組（2 本目は細い線） */
  const CMP_PAIR = [{ kind: 'fut' }, { kind: 'fut', ma: 'ema', p: 20 }, { kind: 'iv' }];
  /** #441 合成の板の 1 限月目の取引最終日と ATM の行使価格（is_atm の行、無ければ先物に最も近い行） */
  const SYN = JSON.parse(
    readFileSync(new URL('../fixtures/synthetic/latest.json', import.meta.url), 'utf8'),
  );
  const SYN_M = SYN.months[0];
  const OPT_LTD = SYN_M.last_trading_day;
  const OPT_K = (
    SYN_M.rows.find((r) => r.call?.is_atm || r.put?.is_atm) ??
    [...SYN_M.rows].sort(
      (a, b) => Math.abs(a.k - SYN.future.price) - Math.abs(b.k - SYN.future.price),
    )[0]
  ).k;
  const OPT_PUT = { kind: 'opt', ltd: OPT_LTD, k: OPT_K, type: 'put' };
  /** #441 銘柄の最も混む組（名前が最も長い 3 本。MA の 200 本は 1 時間足で描ける） */
  const CMP_OPT_DENSE = [
    { ...OPT_PUT, f: 'l', ma: 'sma', p: 200 },
    { ...OPT_PUT, v: 'iv', ma: 'ema', p: 200 },
    { kind: 'hv', n: 60, ma: 'ema', p: 200 },
  ];
  /** #441 銘柄 1 本 + IV */
  const CMP_OPT_IV = [{ kind: 'iv' }, { ...OPT_PUT, type: 'call' }];
  /** 銘柄の値段の目盛り（OP 円 = 整数か小数 1 桁・桁区切り） */
  const OP_TICK = /^\d{1,3}(,\d{3})*(\.\d)?$/;
  const cmpStats = { pass: 0, total: 0 };

  /** 市場の見え方を開く（PC は市場の Seg、それ以外は IV のパネルの見出しの Seg。スマホはシートも作る） */
  async function openMarketView(page, w, text, sheet = 'peek') {
    const phone = w <= PHONE_MAX;
    if (w >= 1200) {
      await closeAiPc(page);
      await page.click(`section.market:visible .panel-head .seg button:text-is("${text}")`);
    } else {
      if (phone) await setShell(page, 'smile', sheet === 'hidden' ? 'peek' : sheet);
      else {
        const open = await page.evaluate(
          () => document.querySelector('.layout')?.getAttribute('data-panel') === 'smile',
        );
        if (!open) await page.click('.dock button[data-panel="smile"]');
      }
      await page.waitForTimeout(120);
      const seg = page.locator(`section.smile .panel-head .seg button:text-is("${text}")`);
      if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
      if (phone && sheet === 'hidden') await setShell(page, 'smile', 'hidden');
    }
    await page.waitForTimeout(150);
  }

  /** 比較を開いて線が描けるまで待つ */
  async function openCmp(page, w, sheet = 'peek') {
    await openMarketView(page, w, '比較', sheet);
    await page
      .waitForFunction(
        () =>
          [...document.querySelectorAll('section.smile .cmp-wrap path.cmp-line')].some(
            (p) => (p.getAttribute('d') ?? 'M0 0').length > 8,
          ),
        undefined,
        { timeout: 10000 },
      )
      .catch(() => null);
    await page.waitForTimeout(150);
  }

  /** 比較の状態（線の数・軸・札・読み取り・行の切れ） */
  function cmpState(page) {
    return page.evaluate(() => {
      const sec = document.querySelector('section.smile');
      if (sec?.getAttribute('aria-label') !== '比較') return null;
      const vis = (el) => !!el && el.getClientRects().length > 0;
      const sb = sec.getBoundingClientRect();
      const cut = [];
      for (const sel of ['.panel-head', '.iv-tools', '.cmp-series', '.cmp-ro']) {
        const el = sec.querySelector(sel);
        if (!vis(el)) {
          cut.push(`${sel} が見えない`);
          continue;
        }
        const tops = new Set();
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) {
          if ((n.textContent ?? '').trim() === '') continue;
          const p = n.parentElement;
          if (!p || p.getClientRects().length === 0) continue;
          // 読み上げだけの名前（< 400px の .nm-full。1px に切った絶対配置）は見た目の行に数えない（#440）
          if (getComputedStyle(p).position === 'absolute') continue;
          const r = document.createRange();
          r.selectNodeContents(n);
          for (const q of r.getClientRects())
            if (q.width > 0) tops.add(Math.round(q.top + q.height / 2));
        }
        // 行の中心のずれ（字の大きさの違い）は 4px まで同じ行
        const ts = [...tops].sort((a, b) => a - b);
        const lines =
          ts.length === 0 ? 0 : ts.filter((t, i) => i === 0 || t - ts[i - 1] > 4).length;
        const b = el.getBoundingClientRect();
        const kids = [...el.querySelectorAll('button, .seg, .chip, h2, .v, .time')].filter(vis);
        const out = kids.filter((k) => {
          const q = k.getBoundingClientRect();
          return (
            q.right > b.right + 0.5 || q.left < b.left - 0.5 || k.scrollWidth > k.clientWidth + 0.5
          );
        });
        if (el.scrollWidth > el.clientWidth || lines > 1 || out.length || b.right > sb.right + 0.5)
          cut.push(
            `${sel}（${el.scrollWidth}/${el.clientWidth}・${lines} 行${out.length ? `・はみ出し ${out.map((k) => (k.textContent ?? '').trim().slice(0, 8)).join(',')}` : ''}）`,
          );
      }
      const wrap = sec.querySelector('.cmp-wrap');
      const svg = wrap?.querySelector('svg');
      const s = svg?.getBoundingClientRect();
      const inside = (el) => {
        const q = el.getBoundingClientRect();
        return (
          !!s &&
          q.left >= s.left - 0.5 &&
          q.right <= s.right + 0.5 &&
          q.top >= s.top - 0.5 &&
          q.bottom <= s.bottom + 0.5
        );
      };
      const ticksL = [...(svg?.querySelectorAll('text.cmp-axis.left') ?? [])];
      const ticksR = [...(svg?.querySelectorAll('text.cmp-axis.right') ?? [])];
      const lines = [...(svg?.querySelectorAll('path.cmp-line:not(.progress)') ?? [])].filter(
        (p) => (p.getAttribute('d') ?? 'M0 0').length > 8,
      );
      const tags = [...(svg?.querySelectorAll('.iv-tag.y') ?? [])];
      return {
        cut,
        height: wrap ? Math.round(wrap.getBoundingClientRect().height) : 0,
        lines: lines.length,
        lineCls: lines.map((p) => p.getAttribute('class')),
        progress: svg?.querySelectorAll('path.cmp-line.progress').length ?? 0,
        left: ticksL.map((t) => t.textContent ?? ''),
        right: ticksR.map((t) => t.textContent ?? ''),
        ticksInside: [...ticksL, ...ticksR].every(inside),
        units: [...(svg?.querySelectorAll('text.cmp-unit') ?? [])].map((t) => t.textContent ?? ''),
        yTags: tags.map((t) => ({ text: t.textContent ?? '', inside: inside(t) })),
        readout: [...sec.querySelectorAll('.cmp-ro > .v')].map((v) => (v.textContent ?? '').trim()),
        // 読み取りの名前（全文 = 読み上げの名前）と title（#440）
        names: [...sec.querySelectorAll('.cmp-ro > .v .nm-full')].map((v) => v.textContent ?? ''),
        titles: [...sec.querySelectorAll('.cmp-ro > .v')].map((v) => v.getAttribute('title') ?? ''),
        hvn: vis(sec.querySelector('.cmp-series .cmp-hvn')),
        // HV の日数の Seg を行に出す枠の幅（.panel-body ≥ 350px。css/compare.css）
        hvnRoom: (sec.querySelector('.panel-body')?.clientWidth ?? 0) >= 350,
        thin: lines.map((p) => getComputedStyle(p).strokeWidth),
        badge: (sec.querySelector('.cmp-failed')?.textContent ?? '').trim(),
        pressed: [...sec.querySelectorAll('.cmp-series .chip[aria-pressed="true"]')].map((b) =>
          (b.textContent ?? '').trim(),
        ),
        tf:
          sec
            .querySelector('.iv-tools .seg button[aria-pressed="true"]')
            ?.getAttribute('aria-label') ?? '',
      };
    });
  }

  /** AC5: 比較（3 本）の各行が 1 行で切れない・描画域 ≥ 80px・左右の目盛りが svg の内側・円の整数 */
  async function cmpLayoutCheck(page, label, want = { lines: 3, units: '%,円', hvn: null }) {
    const r = await cmpState(page);
    cmpStats.total++;
    const bad = [];
    if (!r) bad.push('比較が見えない');
    else {
      bad.push(...r.cut);
      if (r.height < 80) bad.push(`描画域の高さ ${r.height}px`);
      if (r.lines !== want.lines) bad.push(`線 ${r.lines} 本`);
      // HV が 1 本の組は枠が 350px 以上なら行に HV の日数の Seg（狭い枠は設定の中だけ）
      const hvnWant = want.hvn === true ? r.hvnRoom : want.hvn;
      if (hvnWant !== null && r.hvn !== hvnWant)
        bad.push(`HV の日数の Seg ${r.hvn ? 'あり' : 'なし'}`);
      if (!r.ticksInside) bad.push('目盛りの文字が svg の外');
      if (r.left.length < 2 || r.right.length < 2)
        bad.push(`目盛り 左 ${r.left.length}・右 ${r.right.length}`);
      if (!r.right.every((t) => (want.rightRe ?? /^\d{1,3}(,\d{3})*$/).test(t)))
        bad.push(`右の目盛り ${r.right.join(' ')}`);
      if (r.units.join(',') !== want.units) bad.push(`単位の札 ${r.units.join(',')}`);
    }
    const ok = bad.length === 0;
    if (ok) cmpStats.pass++;
    else fail();
    console.log(
      `${label}: 比較 高さ ${r?.height ?? 0}px・線 ${r?.lines ?? 0}・右の目盛り ${r?.right.slice(0, 2).join(' ') ?? '-'} ${ok ? 'pass' : `${bad.join('・')}  ← NG`}`,
    );
  }

  /** AC5: 見出しが 1 行で切れない（スマイル（拡大の Seg あり）・IV 推移・先物推移・比較） */
  async function cmpHeadCheck(page, label) {
    const r = await page.evaluate(() => {
      const sec = document.querySelector('section.smile');
      const head = sec?.querySelector('.panel-head');
      if (!head || head.getClientRects().length === 0) return null;
      const hb = head.getBoundingClientRect();
      const items = [...head.querySelectorAll('h2:not(.sr), .seg > button, .icon, button')].filter(
        (e) => e.getClientRects().length > 0,
      );
      const bad = items.filter((e) => {
        const q = e.getBoundingClientRect();
        return (
          q.right > hb.right + 0.5 ||
          q.left < hb.left - 0.5 ||
          e.scrollWidth > e.clientWidth + 0.5 ||
          q.height > 40
        );
      });
      const spacer = head.querySelector('.spacer');
      return {
        name: sec.getAttribute('aria-label'),
        fit: head.scrollWidth <= head.clientWidth,
        bad: bad.map(
          (e) => (e.textContent ?? '').trim().slice(0, 8) || e.getAttribute('aria-label'),
        ),
        spare: spacer ? Math.round(spacer.getBoundingClientRect().width) : null,
      };
    });
    cmpStats.total++;
    const ok = !!r && r.fit && r.bad.length === 0;
    if (ok) cmpStats.pass++;
    else fail();
    console.log(
      `${label}: 見出し（${r?.name ?? '-'}）空き ${r?.spare ?? '-'}px ${ok ? 'pass' : `${r ? `はみ出し ${r.bad.join(',')}${r.fit ? '' : '・scrollWidth'}` : '見えない'}  ← NG`}`,
    );
  }

  /** AC5: 7 幅 × ダーク / ライト（スマホは peek / full）で比較（3 本）と、スマイル・IV 推移・先物推移の見出し */
  async function cmpSweep() {
    for (const [w, h] of CMP_SIZES) {
      for (const theme of ['dark', 'light']) {
        const ctx = await newContext(
          { width: w, height: h },
          { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText(theme, { compare: CMP_ALL3 }) },
        );
        const page = await ctx.newPage();
        await page.goto(pageUrl('next'));
        await waitReady(page, 'next');
        const tag = `#439 ${theme} 比較`;
        for (const sheet of w <= PHONE_MAX ? ['peek', 'full'] : [null]) {
          await openCmp(page, w, sheet ?? 'peek');
          const lbl = `${tag}${sheet ? ` ${sheet}` : ''}`;
          await report(page, lbl, w, h, `cmp-${w}x${h}-${theme}${sheet ? `-${sheet}` : ''}`);
          await cmpLayoutCheck(page, `${lbl} ${w}x${h}`);
          await cmpHeadCheck(page, `${lbl} ${w}x${h}`);
        }
        // #440: 最も混む組・HV が 1 本の組（端末の設定を書き換えて読み直す）
        for (const [name, picks, want, tf] of [
          ['最も混む組', CMP_DENSE, { lines: 3, units: '%,円', hvn: true }],
          ['HV 1 本', CMP_HV1, { lines: 2, units: '%,円', hvn: true }],
          [
            '銘柄 最も混む組',
            CMP_OPT_DENSE,
            { lines: 3, units: '%,OP 円', hvn: true, rightRe: OP_TICK },
            '1 時間足',
          ],
          [
            '銘柄 1 本 + IV',
            CMP_OPT_IV,
            { lines: 2, units: '%,OP 円', hvn: null, rightRe: OP_TICK },
          ],
        ]) {
          await page.evaluate(
            ([k, v]) => localStorage.setItem(k, v),
            [PREFS_KEY, prefsText(theme, { compare: picks })],
          );
          await page.reload();
          await waitReady(page, 'next');
          for (const sheet of w <= PHONE_MAX ? ['peek', 'full'] : [null]) {
            await openCmp(page, w, sheet ?? 'peek');
            if (tf) await setCmpTf(page, tf, want.lines);
            const opt = name.startsWith('銘柄');
            const lbl = `#${opt ? 441 : 440} ${theme} 比較 ${name}${sheet ? ` ${sheet}` : ''}`;
            const shot = { 'HV 1 本': 'hv1', 最も混む組: 'dense', '銘柄 最も混む組': 'opt-dense' };
            await report(
              page,
              lbl,
              w,
              h,
              `cmp440-${shot[name] ?? 'opt-iv'}-${w}x${h}-${theme}${sheet ? `-${sheet}` : ''}`,
            );
            await cmpLayoutCheck(page, `${lbl} ${w}x${h}`, want);
          }
        }
        await page.evaluate(
          ([k, v]) => localStorage.setItem(k, v),
          [PREFS_KEY, prefsText(theme, { compare: CMP_ALL3 })],
        );
        await page.reload();
        await waitReady(page, 'next');
        // 見出し: スマイル（拡大の Seg あり = 最も混む）・IV 推移・先物推移
        for (const text of ['スマイル', 'IV 推移', '先物']) {
          await openMarketView(page, w, text);
          await page.waitForTimeout(150);
          await cmpHeadCheck(page, `#439 ${theme} ${text}の見出し ${w}x${h}`);
        }
        await ctx.close();
      }
    }
    await cmpSetSweep();
    console.log(`比較の検査（#439・#440・#441）: ${cmpStats.pass} / ${cmpStats.total} 状態で pass`);
  }

  /** 比較の足を替えて、線が want 本になるまで待つ */
  async function setCmpTf(page, label, want = 1) {
    const b = page.locator(`section.smile .iv-tools .seg button[aria-label="${label}"]`);
    if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
    await page
      .waitForFunction(
        (n) =>
          [
            ...document.querySelectorAll('section.smile .cmp-wrap path.cmp-line:not(.progress)'),
          ].filter((p) => (p.getAttribute('d') ?? 'M0 0').length > 8).length >= n,
        want,
        { timeout: 10000 },
      )
      .catch(() => null);
    await page.waitForTimeout(200);
  }

  /** 系列の設定の吹き出しを開く（開いていなければ） */
  async function openCmpSet(page) {
    const btn = page.locator('section.smile .cmp-set-btn');
    if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
    await page.waitForTimeout(200);
  }

  /** #440 AC8: 設定を開いた状態の吹き出し（窓の中・横スクロール 0・中の部品が切れない・当たり 24px 以上） */
  async function cmpSetLayout(page, label) {
    const r = await page.evaluate(() => {
      const pop = document.querySelector('section.smile .popover.cmp-set');
      if (!pop || pop.hidden || pop.getClientRects().length === 0) return null;
      const b = pop.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const items = [
        ...pop.querySelectorAll('.seg > button, .chip, .k, .stepper > button, .stepper .val, .tag'),
      ].filter((e) => e.getClientRects().length > 0);
      const cut = items.filter((e) => {
        const q = e.getBoundingClientRect();
        return (
          e.scrollWidth > e.clientWidth + 0.5 || q.left < b.left - 0.5 || q.right > b.right + 0.5
        );
      });
      const small = items
        .filter((e) => e.matches('button'))
        .filter((e) => {
          const q = e.getBoundingClientRect();
          return q.width < 24 || q.height < 24;
        });
      // 中心が押せる（ほかの要素に覆われない）か
      const covered = items
        .filter((e) => e.matches('button'))
        .filter((e) => {
          const q = e.getBoundingClientRect();
          const cy = q.top + q.height / 2;
          if (cy < 0 || cy > vh) return false;
          const hit = document.elementFromPoint(q.left + q.width / 2, cy);
          return !(hit && (hit === e || e.contains(hit)));
        });
      const name = (e) => (e.textContent ?? '').trim().slice(0, 8) || e.getAttribute('aria-label');
      return {
        box: [b.left, b.top, b.right, b.bottom].map((v) => Math.round(v)),
        inWindow: b.left >= -0.5 && b.top >= -0.5 && b.right <= vw + 0.5 && b.bottom <= vh + 0.5,
        hScroll: pop.scrollWidth > pop.clientWidth + 0.5,
        cut: cut.map(name),
        small: small.map(name),
        covered: covered.map(name),
        blocks: pop.querySelectorAll('.cmp-set-blk').length,
      };
    });
    cmpStats.total++;
    const bad = [];
    if (!r) bad.push('吹き出しが見えない');
    else {
      if (!r.inWindow) bad.push(`箱 ${r.box.join(',')} が窓の外`);
      if (r.hScroll) bad.push('吹き出しの横スクロール');
      if (r.cut.length) bad.push(`切れ ${r.cut.join(',')}`);
      if (r.small.length) bad.push(`24px 未満 ${r.small.join(',')}`);
      if (r.covered.length) bad.push(`覆われる ${r.covered.join(',')}`);
    }
    const ok = bad.length === 0;
    if (ok) cmpStats.pass++;
    else fail();
    console.log(
      `${label}: 系列の設定 ${r ? `箱 ${r.box.join(',')}・ブロック ${r.blocks}` : '-'} ${ok ? 'pass' : `${bad.join('・')}  ← NG`}`,
    );
    return ok;
  }

  /** #440 AC8: 設定を開いた状態（360×780 peek / full・390×844・768×1024・1440×900 × ダーク / ライト × 最も混む組・同じ種類 2 本） */
  async function cmpSetSweep() {
    const sizes = [
      [360, 780],
      [390, 844],
      [768, 1024],
      [1440, 900],
    ];
    for (const [w, h] of sizes) {
      for (const theme of ['dark', 'light']) {
        for (const [name, picks] of [
          ['最も混む組', CMP_DENSE],
          ['同じ種類 2 本', CMP_PAIR],
          ['銘柄', CMP_OPT_DENSE],
        ]) {
          const ctx = await newContext(
            { width: w, height: h },
            { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText(theme, { compare: picks }) },
          );
          const page = await ctx.newPage();
          await page.goto(pageUrl('next'));
          await waitReady(page, 'next');
          for (const sheet of w <= PHONE_MAX && w === 360 ? ['peek', 'full'] : [null]) {
            await openCmp(page, w, sheet ?? 'peek');
            await openCmpSet(page);
            const lbl = `#${name === '銘柄' ? 441 : 440} ${theme} 系列の設定 ${name}${sheet ? ` ${sheet}` : ''}`;
            await report(
              page,
              lbl,
              w,
              h,
              `cmpset-${{ '同じ種類 2 本': 'pair', 銘柄: 'opt' }[name] ?? 'dense'}-${w}x${h}-${theme}${sheet ? `-${sheet}` : ''}`,
            );
            await cmpSetLayout(page, `${lbl} ${w}x${h}`);
            // Esc で閉じる
            await page.keyboard.press('Escape');
            await page.waitForTimeout(150);
            const closed = await page
              .locator('section.smile .cmp-set-btn')
              .getAttribute('aria-expanded');
            cmpStats.total++;
            if (closed === 'false') cmpStats.pass++;
            else fail();
            console.log(`${lbl} ${w}x${h}: Esc で閉じる ${closed === 'false' ? 'pass' : '← NG'}`);
          }
          await ctx.close();
        }
      }
    }
  }

  /** 描画域の中ほどにカーソルを置く（マウスはホバー、タッチはタップ） */
  async function cmpPlaceCursor(page, touch) {
    const box = await page.locator('section.smile .cmp-wrap').boundingBox();
    if (!box) return;
    const x = box.x + box.width * 0.6;
    const y = box.y + box.height * 0.45;
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.move(x, y);
    await page.waitForTimeout(150);
  }

  /** AC6: 比較の手順（360×780 はタッチ、1440×900 はマウス） */
  async function cmpFlows(vp) {
    const w = vp.width;
    const touch = w <= PHONE_MAX;
    const tag = `#439 比較 ${w}x${vp.height}`;
    const ctx = await newContext(
      vp,
      { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText('dark') },
      'dark',
      touch ? { hasTouch: true, isMobile: true } : {},
    );
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(pageUrl('next'));
    await waitReady(page, 'next');
    // (0) IV 推移で足を控える（比較で足を変えても変わらないこと）
    await openMarketView(page, w, 'IV 推移');
    await page.waitForSelector('section.smile .iv-wrap svg', { timeout: 10000 }).catch(() => null);
    const ivTf0 = await page
      .getAttribute('section.smile .iv-tools .seg button[aria-pressed="true"]', 'aria-label')
      .catch(() => null);
    const ivVp0 = await page.evaluate(() =>
      [...document.querySelectorAll('section.smile .iv-wrap .ax .tx')]
        .map((t) => t.textContent)
        .join(' '),
    );
    await openCmp(page, w);
    let st = await cmpState(page);
    check(
      `${tag} 既定は IV と HV（線 2 本・軸 1 本 %）・足は日足`,
      st?.lines === 2 && st.right.length === 0 && st.tf === '日足',
      `${st?.lines}・${st?.tf}`,
    );
    // (1) ひな形とトグル
    await page.click('section.smile .cmp-series .chip:text-is("HV だけ")');
    await page.waitForTimeout(250);
    st = await cmpState(page);
    check(
      `${tag} [HV だけ] で線 1 本・右の軸なし`,
      st?.lines === 1 && st.right.length === 0 && st.lineCls[0]?.includes('hv'),
      `${st?.lineCls}`,
    );
    await page.click('section.smile .cmp-series .chip:text-is("IV と HV")');
    await page.waitForTimeout(250);
    st = await cmpState(page);
    check(
      `${tag} [IV と HV] で線 2 本・軸 1 本（%）`,
      st?.lines === 2 && st.right.length === 0 && st.units.length === 0,
    );
    await page.click('section.smile .cmp-series .chip:text-is("先物")');
    await openCmp(page, w);
    await page
      .waitForFunction(
        () =>
          [
            ...document.querySelectorAll(
              'section.smile .cmp-wrap path.cmp-line.fut:not(.progress)',
            ),
          ].some((q) => (q.getAttribute('d') ?? 'M0 0').length > 8),
        undefined,
        { timeout: 8000 },
      )
      .catch(() => null);
    await page.waitForTimeout(300);
    st = await cmpState(page);
    check(
      `${tag} [先物] で線 3 本・右の軸の目盛りが円の整数`,
      st?.lines === 3 &&
        st.right.length >= 2 &&
        st.right.every((t) => /^\d{1,3}(,\d{3})*$/.test(t)),
      st?.right.join(' '),
    );
    // 最後の 1 本は外せない（aria-disabled）
    // (3) カーソル: 読み取りに 3 系列の値・左右の札
    await cmpPlaceCursor(page, touch);
    st = await cmpState(page);
    check(
      `${tag} カーソルで読み取りに 3 系列の値（${st?.readout.join(' / ')}）と左右の札 ${st?.yTags.length} 個`,
      st?.readout.length === 3 &&
        st.readout.every((t) => !t.endsWith('—')) &&
        st.yTags.length === 2 &&
        st.yTags.every((t) => t.inside),
      st?.yTags.map((t) => t.text).join(' '),
    );
    // (2) 再読み込みで選んだ系列が戻る
    await page.reload();
    await waitReady(page, 'next');
    await openCmp(page, w);
    st = await cmpState(page);
    check(
      `${tag} 再読み込みで選んだ系列が戻る（${st?.pressed.join(',')}）`,
      st?.pressed.join(',') === 'IV,先物,HV' && st.lines === 3,
    );
    // (5) 比較で週足にしてから IV 推移に戻ると IV 推移は前の足のまま
    await page.click('section.smile .iv-tools .seg button[aria-label="週足"]');
    await page.waitForTimeout(600);
    await openMarketView(page, w, 'IV 推移');
    await page.waitForSelector('section.smile .iv-wrap svg', { timeout: 10000 }).catch(() => null);
    await page.waitForTimeout(300);
    const ivTf1 = await page
      .getAttribute('section.smile .iv-tools .seg button[aria-pressed="true"]', 'aria-label')
      .catch(() => null);
    const ivVp1 = await page.evaluate(() =>
      [...document.querySelectorAll('section.smile .iv-wrap .ax .tx')]
        .map((t) => t.textContent)
        .join(' '),
    );
    check(
      `${tag} 比較で週足にしても IV 推移は ${ivTf0} のまま（${ivTf1}）・横軸の目盛りも同じ`,
      ivTf0 !== null && ivTf1 === ivTf0 && ivVp1 === ivVp0,
    );
    // (4) 先物を 503 にすると IV と HV を描いたまま「先物を読めません」+ [再試行]
    await ctx.close();
    {
      const c2 = await newContext(
        vp,
        { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText('dark', { compare: CMP_ALL3 }) },
        'dark',
        touch ? { hasTouch: true, isMobile: true } : {},
      );
      let block = true;
      await c2.route('**/fixtures/future_bars**', (route) =>
        block ? route.fulfill({ status: 503, body: '' }) : route.continue(),
      );
      const p2 = await c2.newPage();
      await p2.goto(pageUrl('next'));
      await waitReady(p2, 'next');
      await openCmp(p2, w);
      await p2.waitForSelector('section.smile .cmp-failed', { timeout: 8000 }).catch(() => null);
      let s2 = await cmpState(p2);
      check(
        `${tag} 先物 503: IV と HV を描いたまま「${s2?.badge}」`,
        s2?.lines === 2 && s2.badge.startsWith('先物を読めません') && s2.badge.includes('再試行'),
      );
      block = false;
      await p2.click('section.smile .cmp-failed button:text-is("再試行")');
      await p2
        .waitForFunction(
          () =>
            [
              ...document.querySelectorAll(
                'section.smile .cmp-wrap path.cmp-line.fut:not(.progress)',
              ),
            ].some((q) => (q.getAttribute('d') ?? 'M0 0').length > 8) &&
            !document.querySelector('section.smile .cmp-failed'),
          undefined,
          { timeout: 8000 },
        )
        .catch(() => null);
      s2 = await cmpState(p2);
      check(
        `${tag} 先物の [再試行] で先物を描く`,
        s2?.lines === 3 && s2.badge === '',
        `線 ${s2?.lines}・${s2?.lineCls}・札「${s2?.badge}」`,
      );
      await c2.close();
    }
    // (6) 日次を 503 にすると IV と先物を描いたまま「HV を読めません」+ [再試行]
    {
      const c3 = await newContext(
        vp,
        { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText('dark', { compare: CMP_ALL3 }) },
        'dark',
        touch ? { hasTouch: true, isMobile: true } : {},
      );
      let block = true;
      await c3.route('**/fixtures/atm_daily**', (route) =>
        block ? route.fulfill({ status: 503, body: '' }) : route.continue(),
      );
      const p3 = await c3.newPage();
      await p3.goto(pageUrl('next'));
      await waitReady(p3, 'next');
      await openCmp(p3, w);
      await p3.waitForSelector('section.smile .cmp-failed', { timeout: 8000 }).catch(() => null);
      let s3 = await cmpState(p3);
      check(
        `${tag} 日次 503: IV と先物を描いたまま「${s3?.badge}」`,
        s3?.lines === 2 && s3.badge.startsWith('HV を読めません') && s3.badge.includes('再試行'),
        `線 ${s3?.lines}・${s3?.lineCls}`,
      );
      block = false;
      await p3.click('section.smile .cmp-failed button:text-is("再試行")');
      await p3
        .waitForFunction(
          () =>
            [
              ...document.querySelectorAll(
                'section.smile .cmp-wrap path.cmp-line.hv:not(.progress)',
              ),
            ].some((q) => (q.getAttribute('d') ?? 'M0 0').length > 8) &&
            !document.querySelector('section.smile .cmp-failed'),
          undefined,
          { timeout: 8000 },
        )
        .catch(() => null);
      s3 = await cmpState(p3);
      check(
        `${tag} 日次の [再試行] で HV を描く`,
        s3?.lines === 3 && s3.badge === '',
        `線 ${s3?.lines}・${s3?.lineCls}・札「${s3?.badge}」`,
      );
      await c3.close();
    }
    // (8) レビュー B1: 日次（HV）が読めていて足の口が読み中（足の切替。IV の 1 時間足を 2.5 秒遅らせる）→「読み込み中…」
    {
      const c6 = await newContext(
        vp,
        { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText('dark') },
        'dark',
        touch ? { hasTouch: true, isMobile: true } : {},
      );
      await c6.route('**/fixtures/atm_iv**', async (route) => {
        if (new URL(route.request().url()).searchParams.get('tf') === '1h')
          await new Promise((r) => setTimeout(r, 2500));
        await route.continue();
      });
      const p6 = await c6.newPage();
      await p6.goto(pageUrl('next'));
      await waitReady(p6, 'next');
      await openCmp(p6, w);
      await p6.click('section.smile .iv-tools .seg button[aria-label="1 時間足"]');
      await p6.waitForTimeout(600);
      const st6 = await p6.evaluate(() => ({
        loading: !!document.querySelector('section.smile .iv-state.iv-loading'),
        empty: !!document.querySelector('section.smile .iv-state.iv-empty'),
      }));
      check(
        `${tag} 日次が読めていて足の切替の読み込み中は「読み込み中…」（「データがありません」でない）`,
        st6.loading && !st6.empty,
        JSON.stringify(st6),
      );
      await c6.close();
    }
    // (7) 板なしで比較が開けて 3 本（HV は仮の値なし）
    {
      const c4 = await newContext(
        vp,
        { [PREFS_KEY]: prefsText('dark', { compare: CMP_ALL3 }) },
        'dark',
        touch ? { hasTouch: true, isMobile: true } : {},
      );
      await routeNoBoard(c4);
      const p4 = await c4.newPage();
      const err4 = [];
      p4.on('pageerror', (e) => err4.push(e.message));
      await p4.goto(pageUrl('next'));
      await waitReady(p4, 'next');
      await openCmp(p4, w);
      await p4.waitForTimeout(500);
      const s4 = await cmpState(p4);
      const hvProg = await p4.locator('section.smile path.cmp-line.hv.progress').count();
      check(
        `${tag} 板なしで比較が開けて線 3 本・HV の仮の値なし（${hvProg}）`,
        s4?.lines === 3 && hvProg === 0 && err4.length === 0,
        err4.join(' / '),
      );
      await c4.close();
    }
    // 要求の回数（新しいコンテキストの最初の画面）: 比較を開いて各口 1 回以内・10 秒待って増えない（ポーリングなし）は c5 で
    {
      const c5 = await newContext(
        vp,
        { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText('dark', { compare: CMP_ALL3 }) },
        'dark',
        touch ? { hasTouch: true, isMobile: true } : {},
      );
      const n = { atm_iv: 0, future_bars: 0, atm_daily: 0 };
      // 比較の足（日足 tf=1d）の要求と日次だけを数える（スマホでパネルを開いた直後の IV 推移（1 時間足）の要求は除く）
      c5.on('request', (r) => {
        const u = new URL(r.url());
        for (const k of Object.keys(n)) {
          if (!u.pathname.startsWith(`/fixtures/${k}`)) continue;
          if (k === 'atm_daily' || u.searchParams.get('tf') === '1d') n[k]++;
        }
      });
      const p5 = await c5.newPage();
      await p5.goto(pageUrl('next'));
      await waitReady(p5, 'next');
      const n0 = { ...n };
      await openCmp(p5, w);
      await p5.waitForTimeout(800);
      const n1 = { ...n };
      await p5.waitForTimeout(10000);
      const n2 = { ...n };
      const st5 = await cmpState(p5);
      const prog = await p5.locator('section.smile path.cmp-line.hv.progress').count();
      check(
        `${tag} 起動で 0 回・開いて atm_iv ${n1.atm_iv - n0.atm_iv}・future_bars ${n1.future_bars - n0.future_bars}・atm_daily ${n1.atm_daily - n0.atm_daily} 回（各 1 回以内）・10 秒で増えない`,
        n0.atm_iv + n0.future_bars === 0 &&
          n1.atm_iv - n0.atm_iv <= 1 &&
          n1.future_bars - n0.future_bars <= 1 &&
          n1.atm_daily - n0.atm_daily <= 1 &&
          JSON.stringify(n2) === JSON.stringify(n1),
        JSON.stringify(n2),
      );
      check(
        `${tag} 合成の板で日足の右端の HV が確定前（薄い線 ${prog}）`,
        prog >= 1 && st5?.lines === 3,
      );
      await c5.close();
    }
    await cmpSetFlows(vp);
    await cmpOptFlows(vp);
    check(`${tag} ページのエラーなし`, errors.length === 0, errors.join(' / '));
  }

  /** 銘柄の推移のパネルのツールの行の選択（足・表示の形） */
  const optTools = (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll('section.smile .iv-tools .seg button[aria-pressed="true"]')]
        .map((b) => b.getAttribute('aria-label'))
        .join(','),
    );
  /** 比較の銘柄の線の数 */
  const optLines = (page) =>
    page.evaluate(
      () =>
        [
          ...document.querySelectorAll('section.smile .cmp-wrap path.cmp-line.opt:not(.progress)'),
        ].filter((q) => (q.getAttribute('d') ?? 'M0 0').length > 8).length,
    );
  const waitOptLines = (page, n) =>
    page
      .waitForFunction(
        (k) =>
          [
            ...document.querySelectorAll(
              'section.smile .cmp-wrap path.cmp-line.opt:not(.progress)',
            ),
          ].filter((q) => (q.getAttribute('d') ?? 'M0 0').length > 8).length === k,
        n,
        { timeout: 8000 },
      )
      .catch(() => null);

  /** #441 AC10: 銘柄の手順（360×780 タッチ・1440×900 マウス） */
  async function cmpOptFlows(vp) {
    const w = vp.width;
    const touch = w <= PHONE_MAX;
    const tag = `#441 銘柄 ${w}x${vp.height}`;
    const opts = touch ? { hasTouch: true, isMobile: true } : {};
    const ctx = await newContext(
      vp,
      { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText('dark') },
      'dark',
      opts,
    );
    let optReq = 0;
    ctx.on('request', (r) => {
      if (new URL(r.url()).pathname.startsWith('/fixtures/option_bars')) optReq++;
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(pageUrl('next'));
    await waitReady(page, 'next');
    // (7) 銘柄の推移のパネル（板の K から）の足・表示の形を控える
    await openOptFromBoard(page, w, 'put');
    const tools0 = await optTools(page);
    // (1) [銘柄を足す] で線が 1 本増え、読み取りに銘柄の名前と値、右の軸の札が OP 円
    await openCmp(page, w);
    await openCmpSet(page);
    await page.locator('section.smile .popover.cmp-set .chip:text-is("銘柄を足す")').click();
    await waitOptLines(page, 1);
    await page.waitForTimeout(300);
    let st = await cmpState(page);
    const optName = st?.names[2] ?? '';
    check(
      `${tag} [銘柄を足す] で線 3 本・読み取りに「${optName}」と値「${st?.readout[2]}」・単位の札 ${st?.units.join(',')}`,
      st?.lines === 3 &&
        /^\d+月限 [\d,]+C$/.test(optName) &&
        !(st.readout[2] ?? '').endsWith('—') &&
        st.units.join(',') === '%,OP 円',
    );
    // (2) [IV] で左の 1 軸・名前の末尾が IV
    await page
      .locator('section.smile .popover.cmp-set button[aria-label="IV（気配の IV）"]')
      .click();
    await page.waitForTimeout(300);
    st = await cmpState(page);
    check(
      `${tag} 銘柄の [IV] で左の 1 軸・名前「${st?.names[2]}」`,
      st?.units.length === 0 && st.right.length === 0 && (st.names[2] ?? '').endsWith(' IV'),
    );
    // (3) 行使価格を続けて 5 回送る → 送り終えてから要求 1 回
    const plus = page.locator(
      'section.smile .popover.cmp-set .stepper button[aria-label$="の行使価格を増やす"]',
    );
    const r0 = optReq;
    for (let i = 0; i < 5; i++) await plus.click();
    const r1 = optReq;
    await page.waitForTimeout(1200);
    const r2 = optReq;
    check(
      `${tag} 行使価格の 5 回の送りの間は 0 回（${r1 - r0}）・送り終えて 1 回（${r2 - r0}）`,
      r1 === r0 && r2 - r0 === 1,
    );
    // (4) 1 分足で銘柄の線が消えて注記、日足に戻すと線が戻る（要求は増えない）
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await waitOptLines(page, 1);
    await page.click('section.smile .iv-tools .seg button[aria-label="1 分足"]');
    await page.waitForTimeout(800);
    const note = (
      await page.locator('section.smile .cmp-note, section.smile .iv-empty').allTextContents()
    ).join('');
    const n1m = await optLines(page);
    const r3 = optReq;
    await page.click('section.smile .iv-tools .seg button[aria-label="日足"]');
    await waitOptLines(page, 1);
    const n1d = await optLines(page);
    check(
      `${tag} 1 分足で銘柄の線 ${n1m} 本・「${note}」、日足で ${n1d} 本・要求 +${optReq - r3}`,
      n1m === 0 && note.includes('銘柄は 1 時間・日・週足だけ') && n1d === 1 && optReq === r3,
    );
    // (6) 再読み込みで銘柄の系列が戻る
    const saved = await page.evaluate((k) => localStorage.getItem(k), PREFS_KEY);
    const names0 = (await cmpState(page))?.names.join(',');
    await page.reload();
    await waitReady(page, 'next');
    await openCmp(page, w);
    await waitOptLines(page, 1);
    st = await cmpState(page);
    check(
      `${tag} 再読み込みで銘柄の系列が戻る（${st?.names.join(' / ')}）`,
      st?.names.join(',') === names0 && (st?.names[2] ?? '').endsWith(' IV'),
    );
    // 板に無い過去の銘柄（合成の板の限月より前の取引最終日。dev の合成の応答は足を返す）
    const past = JSON.parse(saved ?? '{}');
    past.compare = (past.compare ?? []).map((x) =>
      x.kind === 'opt' ? { ...x, ltd: '2026-10-08' } : x,
    );
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [PREFS_KEY, JSON.stringify(past)]);
    await page.reload();
    await waitReady(page, 'next');
    await openCmp(page, w);
    await waitOptLines(page, 1);
    const pastLines = await optLines(page);
    await openCmpSet(page);
    const offTag = await page
      .locator('section.smile .popover.cmp-set .cmp-set-row.strike .tag')
      .allTextContents();
    check(
      `${tag} 板に無い銘柄を線 ${pastLines} 本で描き、設定に「${offTag.join('')}」`,
      pastLines === 1 && offTag.join('') === '板に無い銘柄',
    );
    await page.keyboard.press('Escape');
    // (7) 銘柄の推移のパネルの足・表示の形は同じ
    await openOptFromBoard(page, w, 'put');
    const tools1 = await optTools(page);
    check(`${tag} 銘柄の推移の足・表示の形が同じ（${tools1}）`, tools1 === tools0 && tools0 !== '');
    check(`${tag} ページのエラーなし`, errors.length === 0, errors.join(' / '));
    await ctx.close();
    // (5) 503: ほかの系列を描いたまま「〈名前〉を読めません」+ [再試行]
    {
      const c2 = await newContext(
        vp,
        { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText('dark', { compare: CMP_OPT_IV }) },
        'dark',
        opts,
      );
      let block = true;
      await c2.route('**/fixtures/option_bars**', (route) =>
        block ? route.fulfill({ status: 503, body: '' }) : route.continue(),
      );
      const p2 = await c2.newPage();
      await p2.goto(pageUrl('next'));
      await waitReady(p2, 'next');
      await openCmp(p2, w);
      await p2.waitForSelector('section.smile .cmp-failed', { timeout: 8000 }).catch(() => null);
      let s2 = await cmpState(p2);
      check(
        `${tag} 銘柄 503: IV を描いたまま「${s2?.badge}」`,
        s2?.lines === 1 &&
          /^\d+月限 [\d,]+C を読めません/.test(s2.badge) &&
          s2.badge.includes('再試行'),
      );
      block = false;
      await p2.click('section.smile .cmp-failed button:text-is("再試行")');
      await waitOptLines(p2, 1);
      s2 = await cmpState(p2);
      check(
        `${tag} 銘柄の [再試行] で描く`,
        s2?.lines === 2 && s2.badge === '',
        `札「${s2?.badge}」`,
      );
      await c2.close();
    }
    // (8) 板なしで [銘柄を足す] が押せない（理由は title）
    {
      const c4 = await newContext(vp, { [PREFS_KEY]: prefsText('dark') }, 'dark', opts);
      await routeNoBoard(c4);
      const p4 = await c4.newPage();
      await p4.goto(pageUrl('next'));
      await waitReady(p4, 'next');
      await openCmp(p4, w);
      await openCmpSet(p4);
      const add = p4.locator('section.smile .popover.cmp-set .chip:text-is("銘柄を足す")');
      const dis = await add.getAttribute('aria-disabled');
      const title = await add.getAttribute('title');
      check(
        `${tag} 板なしで [銘柄を足す] が aria-disabled（${title}）`,
        dis === 'true' && title === '板がありません',
      );
      await c4.close();
    }
  }

  /** 市場のパネルの線の path の d（IV 推移・先物推移の線と EMA。比較の設定で変わらないこと） */
  const marketPaths = (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll('section.smile svg path')]
        .map((q) => `${q.getAttribute('class')}:${q.getAttribute('d')}`)
        .join('|'),
    );

  /** 設定の吹き出しのブロック（名前の前方一致）の中のボタン */
  const setBtn = (page, block, sel) =>
    page.locator(`section.smile .popover.cmp-set .cmp-set-blk[aria-label="${block}"] ${sel}`);

  /** #440 AC9: [系列の設定] の手順（360×780 タッチ・1440×900 マウス） */
  async function cmpSetFlows(vp) {
    const w = vp.width;
    const touch = w <= PHONE_MAX;
    const tag = `#440 系列の設定 ${w}x${vp.height}`;
    const ctx = await newContext(
      vp,
      {
        [WORKSPACE_KEY]: twoLegs,
        [PREFS_KEY]: prefsText('dark', { compare: [{ kind: 'iv' }, { kind: 'fut' }] }),
      },
      'dark',
      touch ? { hasTouch: true, isMobile: true } : {},
    );
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(pageUrl('next'));
    await waitReady(page, 'next');
    // IV 推移・先物推移の線を控える
    await openMarketView(page, w, 'IV 推移');
    await page.waitForSelector('section.smile .iv-wrap svg', { timeout: 10000 }).catch(() => null);
    await page.waitForTimeout(400);
    const ivPaths0 = await marketPaths(page);
    await openMarketView(page, w, '先物');
    await page.waitForTimeout(800);
    const futPaths0 = await marketPaths(page);
    await openCmp(page, w);
    await page.waitForTimeout(300);
    let st = await cmpState(page);
    const futV0 = st?.readout[1] ?? '';
    // (1) [系列の設定] → 先物の MA を EMA（期間は既定 20）
    await openCmpSet(page);
    const btn = page.locator('section.smile .cmp-set-btn');
    check(
      `${tag} [系列の設定] で吹き出しが開く（aria-expanded・ブロック 2）`,
      (await btn.getAttribute('aria-expanded')) === 'true' &&
        (await page.locator('section.smile .popover.cmp-set .cmp-set-blk').count()) === 2,
    );
    await setBtn(page, '先物', 'button[aria-label="指数移動平均（EMA）"]').click();
    await page.waitForTimeout(300);
    const p20 = await setBtn(page, '先物 EMA20', 'button[aria-label="20 本"]').getAttribute(
      'aria-pressed',
    );
    st = await cmpState(page);
    check(
      `${tag} 先物の MA を EMA → 読み取りの名前「${st?.names[1]}」・期間 20・値が変わる（${futV0} → ${st?.readout[1]}）`,
      st?.names[1] === '先物 EMA20' &&
        st.titles[1] === '先物 EMA20' &&
        p20 === 'true' &&
        st.readout[1] !== futV0,
    );
    // (2) [もう 1 本] で先物の線が 2 本（2 本目は 1px）
    await setBtn(page, '先物 EMA20', '.chip:text-is("もう 1 本")').click();
    await page.waitForTimeout(400);
    await page
      .waitForFunction(
        () =>
          document.querySelectorAll('section.smile .cmp-wrap path.cmp-line.fut:not(.progress)')
            .length === 2,
        undefined,
        { timeout: 5000 },
      )
      .catch(() => null);
    const futW = await page.evaluate(() =>
      [
        ...document.querySelectorAll('section.smile .cmp-wrap path.cmp-line.fut:not(.progress)'),
      ].map((q) => getComputedStyle(q).strokeWidth),
    );
    st = await cmpState(page);
    check(
      `${tag} [もう 1 本] で先物の線が 2 本（太さ ${futW.join(' / ')}）・名前 ${st?.names.join(' / ')}`,
      futW.length === 2 &&
        futW[0] === '1.75px' &&
        futW[1] === '1px' &&
        st?.names.join(',') === 'IV,先物 EMA20,先物',
    );
    // (3) 3 本の状態: [もう 1 本] がどれも aria-disabled・[HV] のトグルも aria-disabled・重複になる MA の選択肢も
    const more = await page
      .locator('section.smile .popover.cmp-set .chip:text-is("もう 1 本")')
      .evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-disabled')));
    const hvToggle = await page
      .locator('section.smile .cmp-series > .chip:text-is("HV")')
      .getAttribute('aria-disabled');
    const dupEma = await setBtn(
      page,
      '先物',
      'button[aria-label="指数移動平均（EMA）"]',
    ).getAttribute('aria-disabled');
    check(
      `${tag} 3 本で [もう 1 本] ${more.join(',')}・[HV]（単位・本数）${hvToggle}・重複になる EMA ${dupEma} が aria-disabled`,
      more.length === 3 &&
        more.every((v) => v === 'true') &&
        hvToggle === 'true' &&
        dupEma === 'true',
    );
    // 押しても変わらない
    const box3 = await page.evaluate(() => {
      const r = document.querySelector('section.smile .popover.cmp-set')?.getBoundingClientRect();
      return r
        ? {
            box: [r.left, r.top, r.right, r.bottom].map(Math.round).join(','),
            inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          }
        : null;
    });
    check(`${tag} 3 本の吹き出しが窓の中（${box3?.box}）`, box3?.inside === true);
    // aria-disabled の要素は Playwright の click が押せない扱いにするので、click の event を直接送る
    await setBtn(page, '先物', 'button[aria-label="指数移動平均（EMA）"]').dispatchEvent('click');
    await page.waitForTimeout(200);
    st = await cmpState(page);
    check(
      `${tag} aria-disabled の EMA を押しても変わらない`,
      st?.names.join(',') === 'IV,先物 EMA20,先物',
    );
    // (4) Esc で閉じてボタンへ戻る
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    const esc = await page.evaluate(() => ({
      open: document.querySelector('section.smile .cmp-set-btn')?.getAttribute('aria-expanded'),
      focus: document.activeElement?.classList.contains('cmp-set-btn') ?? false,
    }));
    check(
      `${tag} Esc で閉じてボタンへ戻る`,
      esc.open === 'false' && esc.focus,
      JSON.stringify(esc),
    );
    // 戻る 1 回で閉じる
    await openCmpSet(page);
    await page.goBack({ timeout: 5000 }).catch(() => null);
    await page.waitForTimeout(250);
    const back = await page.evaluate(() => ({
      open: document.querySelector('section.smile .cmp-set-btn')?.getAttribute('aria-expanded'),
      cmp: document.querySelector('section.smile')?.getAttribute('aria-label'),
    }));
    check(
      `${tag} 戻る 1 回で閉じる（比較は開いたまま）`,
      back.open === 'false' && back.cmp === '比較',
      JSON.stringify(back),
    );
    // (5) 再読み込みで設定が残る
    const saved = await page.evaluate((k) => localStorage.getItem(k), PREFS_KEY);
    await page.reload();
    await waitReady(page, 'next');
    await openCmp(page, w);
    st = await cmpState(page);
    let cmpSaved = null;
    try {
      cmpSaved = JSON.parse(saved ?? '{}').compare ?? null;
    } catch {
      cmpSaved = null;
    }
    check(
      `${tag} 再読み込みで設定が残る（${JSON.stringify(cmpSaved)}・名前 ${st?.names.join(' / ')}）`,
      JSON.stringify(cmpSaved) ===
        JSON.stringify([{ kind: 'iv' }, { kind: 'fut', ma: 'ema', p: 20 }, { kind: 'fut' }]) &&
        st?.names.join(',') === 'IV,先物 EMA20,先物',
    );
    // (6) 比較で設定を変えても IV 推移・先物推移の線と EMA は変わらない
    await openMarketView(page, w, 'IV 推移');
    await page.waitForSelector('section.smile .iv-wrap svg', { timeout: 10000 }).catch(() => null);
    await page.waitForTimeout(400);
    const ivPaths1 = await marketPaths(page);
    await openMarketView(page, w, '先物');
    await page.waitForTimeout(800);
    const futPaths1 = await marketPaths(page);
    check(
      `${tag} 比較の設定を変えても IV 推移・先物推移の線と EMA は同じ`,
      ivPaths0.length > 0 &&
        ivPaths1 === ivPaths0 &&
        futPaths0.length > 0 &&
        futPaths1 === futPaths0,
      `IV ${ivPaths0.length}/${ivPaths1.length}・先物 ${futPaths0.length}/${futPaths1.length}`,
    );
    // (7) [外す]（レビュー N1）: 同じ種類の 1 本目（先物 EMA20）を外すと、吹き出しは開いたままフォーカスは中の最初のボタン
    // （外したボタンの DOM を残った系列が継がない = フォーカスが残った系列の [外す] に乗らない）。Esc でボタンへ戻る
    await openCmp(page, w);
    await page.waitForTimeout(300);
    await openCmpSet(page);
    await setBtn(page, '先物 EMA20', '.chip:text-is("外す")').focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    st = await cmpState(page);
    const rm = await page.evaluate(() => {
      const a = document.activeElement;
      const pop = document.querySelector('section.smile .popover.cmp-set');
      return {
        open: document.querySelector('section.smile .cmp-set-btn')?.getAttribute('aria-expanded'),
        first: a !== null && a === pop?.querySelector('.cmp-set-list button'),
        text: a?.textContent ?? '',
        block: a?.closest('.cmp-set-blk')?.getAttribute('aria-label') ?? '',
      };
    });
    check(
      `${tag} [外す] の後も吹き出しは開いたまま・フォーカスは中の最初のボタン（${rm.block} の ${rm.text}）・名前 ${st?.names.join(' / ')}`,
      rm.open === 'true' && rm.first && rm.text !== '外す' && st?.names.join(',') === 'IV,先物',
      JSON.stringify(rm),
    );
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    const esc2 = await page.evaluate(() => ({
      open: document.querySelector('section.smile .cmp-set-btn')?.getAttribute('aria-expanded'),
      focus: document.activeElement?.classList.contains('cmp-set-btn') ?? false,
    }));
    check(
      `${tag} [外す] の後の Esc で閉じてボタンへ戻る`,
      esc2.open === 'false' && esc2.focus,
      JSON.stringify(esc2),
    );
    check(`${tag} ページのエラーなし`, errors.length === 0, errors.join(' / '));
    await ctx.close();
  }

  return { cmpSweep, cmpFlows, openCmp, openCmpSet, cmpSetLayout };
}
