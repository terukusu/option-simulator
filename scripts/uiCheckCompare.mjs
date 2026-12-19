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
  async function cmpLayoutCheck(page, label) {
    const r = await cmpState(page);
    cmpStats.total++;
    const bad = [];
    if (!r) bad.push('比較が見えない');
    else {
      bad.push(...r.cut);
      if (r.height < 80) bad.push(`描画域の高さ ${r.height}px`);
      if (r.lines !== 3) bad.push(`線 ${r.lines} 本`);
      if (!r.ticksInside) bad.push('目盛りの文字が svg の外');
      if (r.left.length < 2 || r.right.length < 2)
        bad.push(`目盛り 左 ${r.left.length}・右 ${r.right.length}`);
      if (!r.right.every((t) => /^\d{1,3}(,\d{3})*$/.test(t)))
        bad.push(`右の目盛り ${r.right.join(' ')}`);
      if (r.units.join(',') !== '%,円') bad.push(`単位の札 ${r.units.join(',')}`);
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
        // 見出し: スマイル（拡大の Seg あり = 最も混む）・IV 推移・先物推移
        for (const text of ['スマイル', 'IV 推移', '先物']) {
          await openMarketView(page, w, text);
          await page.waitForTimeout(150);
          await cmpHeadCheck(page, `#439 ${theme} ${text}の見出し ${w}x${h}`);
        }
        await ctx.close();
      }
    }
    console.log(`比較の検査（#439）: ${cmpStats.pass} / ${cmpStats.total} 状態で pass`);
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
    check(`${tag} ページのエラーなし`, errors.length === 0, errors.join(' / '));
  }

  return { cmpSweep, cmpFlows };
}
