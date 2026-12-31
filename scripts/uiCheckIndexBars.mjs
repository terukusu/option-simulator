// 画面の検査の指数の足（#451。ADR-0016 決定 3・8。scripts/uiCheck.mjs から呼ぶ。単体では動かない）。
// uiCheck.mjs が Biome の 1 MiB の上限に近いので分けた。共通の手続き（コンテキスト・待ち・測り・判定）は引数で受け取る。
//   npm run ui:check -- --index-bars   先物推移の足の応答（/fixtures/future_bars）に instrument: "index" を足して（route の差し替え。
//                                      足は同じ合成）、360 / 390 / 900 / 1440 × ダーク / ライト（スマホは peek / full / hidden）で
//                                      先物推移の縦・横 0px・折り返し、凡例が「日経225 の値」、限月の縦の点線・札・読み取りの
//                                      限月・「● 今」（凡例と描画域の点）が 0 件、凡例・読み取りが切れない（日足 + R で交代の日を
//                                      入れても 0 件）。対照（360・1440 のダーク）: 差し替えなしの同じ手順で 0 件の検査のセレクタ
//                                      それぞれ（点線・札・読み取りの限月・「● 今」の凡例と点）が 1 件以上 = 空振りしない。
//                                      ⓘ（360・1440）に「先物そのものの値ではなく」。比較（IV・HV(20)・先物。768 も足す）の縦・横
//                                      0px・読み取りの名前が「日経225 の値」で「先物」が無い・読み取りが切れない。系列の設定の
//                                      最も混む組（IV 高 SMA200・HV60 EMA200・先物 安 EMA200）を開いた吹き出し（360 peek / full・
//                                      390・768・1440 × ダーク / ライト）の中の部品が切れない（#440 AC8 と同じ判定）・先物の見出しが
//                                      縮めた形で title に全文。--flows にも入る

/** @param {Record<string, any>} h uiCheck.mjs の共通の手続きと定数 */
export function indexBarsChecks(h) {
  const {
    newContext,
    pageUrl,
    waitReady,
    report,
    check,
    prefsText,
    twoLegs,
    openFut,
    openCmp,
    openCmpSet,
    cmpSetLayout,
    SIZES,
    PHONE_MAX,
    WORKSPACE_KEY,
    PREFS_KEY,
  } = h;
  const NAME = '日経225 の値';
  const stats = { pass: 0, total: 0 };
  const ok = (name, good, detail = '') => {
    stats.total++;
    if (good) stats.pass++;
    check(name, good, detail);
  };

  /** 先物推移の足の応答に instrument: "index" を足す（足は同じ合成） */
  async function routeIndex(ctx) {
    await ctx.route('**/future_bars**', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({ response, json: { ...json, instrument: 'index' } });
    });
  }

  /** 先物推移の凡例・印・読み取りの状態 */
  function futState(page) {
    return page.evaluate(() => {
      const sec = document.querySelector('section.smile');
      const cut = (el) => (el ? el.scrollWidth > el.clientWidth + 1 : true);
      return {
        legend: (sec?.querySelector('.iv-legend .line')?.textContent ?? '').trim(),
        rolls: sec?.querySelectorAll('.fut-roll').length ?? 0,
        tags: sec?.querySelectorAll('.fut-roll-tag').length ?? 0,
        contract: sec?.querySelectorAll('.iv-readout .contract').length ?? 0,
        nowLegend: sec?.querySelectorAll('.iv-legend .now').length ?? 0,
        nowDot: sec?.querySelectorAll('.iv-now').length ?? 0,
        legendCut: cut(sec?.querySelector('.iv-legend')),
        readoutCut: cut(sec?.querySelector('.iv-readout')),
      };
    });
  }

  /** 日足にして R で初期表示（日足 100 本 = 合成の応答の限月交代の日を含む）に戻す */
  async function dailyReset(page) {
    await page.click('section.smile .iv-tools button[aria-label="日足"]');
    await page
      .waitForFunction(
        () =>
          !!document.querySelector('section.smile .iv-wrap svg') &&
          !document.querySelector('section.smile .iv-loading'),
        undefined,
        { timeout: 10000 },
      )
      .catch(() => null);
    await page.focus('section.smile .iv-wrap');
    await page.keyboard.press('r');
    await page.waitForTimeout(300);
  }

  /** ⓘ（先物推移の操作）の文 */
  async function noteText(page) {
    const btn = page.locator('section.smile button[aria-label="先物推移の操作"]');
    await btn.click();
    await page.waitForTimeout(150);
    const text = await btn.evaluate(
      (b) => document.getElementById(b.getAttribute('aria-controls') ?? '')?.textContent ?? '',
    );
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    return text;
  }

  async function futIndex(w, hgt, theme) {
    const ctx = await newContext(
      { width: w, height: hgt },
      { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText(theme) },
    );
    await routeIndex(ctx);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(pageUrl('next'));
    await waitReady(page, 'next');
    const tag = `#451 指数の足 ${theme} 先物推移`;
    const sheets = w <= PHONE_MAX ? ['peek', 'full', 'hidden'] : [null];
    for (const sheet of sheets) {
      await openFut(page, w, sheet ?? 'peek');
      const lbl = `${tag}${sheet ? ` ${sheet}` : ''}`;
      const shown = await report(
        page,
        lbl,
        w,
        hgt,
        `idx-${w}x${hgt}-${theme}-fut${sheet ? `-${sheet}` : ''}`,
      );
      ok(`${lbl} ${w}x${hgt} 縦・横 0px`, shown);
      if (sheet === 'hidden') continue;
      const st = await futState(page);
      ok(
        `${lbl} ${w}x${hgt} 凡例「${NAME}」・限月の点線 / 札・読み取りの限月・「● 今」0 件・凡例と読み取りが切れない`,
        st.legend.startsWith(NAME) &&
          st.rolls + st.tags + st.contract + st.nowLegend + st.nowDot === 0 &&
          !st.legendCut &&
          !st.readoutCut,
        JSON.stringify(st),
      );
    }
    if (w <= PHONE_MAX) await openFut(page, w, 'peek');
    await dailyReset(page);
    const day = await futState(page);
    ok(
      `${tag} 日足 + R ${w}x${hgt}: 限月の点線 / 札・読み取りの限月・「● 今」0 件`,
      day.rolls + day.tags + day.contract + day.nowLegend + day.nowDot === 0 &&
        day.legend.startsWith(NAME),
      JSON.stringify(day),
    );
    if (theme === 'dark' && (w === 360 || w === 1440)) {
      const note = await noteText(page);
      ok(
        `${tag} ⓘ ${w}x${hgt}: 「先物そのものの値ではなく」があり「限月交代」が無い`,
        note.includes('先物そのものの値ではなく') && !note.includes('限月交代'),
        note.slice(0, 40),
      );
    }
    ok(`${tag} ${w}x${hgt} ページのエラーなし`, errors.length === 0, errors.join(' / '));
    await ctx.close();
  }

  /** 対照: 差し替えなし（先物の足）の同じ手順で点線 ≥ 1・凡例が「日経225 先物」 */
  async function futControl(w, hgt) {
    const ctx = await newContext(
      { width: w, height: hgt },
      { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText('dark') },
    );
    const page = await ctx.newPage();
    await page.goto(pageUrl('next'));
    await waitReady(page, 'next');
    await openFut(page, w, 'peek');
    // 「● 今」は右端の 1 時間足（開いた直後）で見る（新しい板・同じ限月）
    const right = await futState(page);
    await dailyReset(page);
    const st = await futState(page);
    const note = await noteText(page);
    ok(
      `#451 対照（先物の足） ${w}x${hgt}: 0 件の検査のセレクタがどれも 1 件以上（日足 + R で点線・札・読み取りの限月、開いた直後に「● 今」の凡例と点）・凡例「日経225 先物」・ⓘ に限月交代`,
      st.rolls >= 1 &&
        st.tags >= 1 &&
        st.contract >= 1 &&
        right.nowLegend >= 1 &&
        right.nowDot >= 1 &&
        st.legend.startsWith('日経225 先物') &&
        note.includes('限月交代'),
      JSON.stringify({ right, st }),
    );
    await ctx.close();
  }

  async function cmpIndex(w, hgt, theme) {
    const picks = [{ kind: 'iv' }, { kind: 'hv', n: 20 }, { kind: 'fut' }];
    const ctx = await newContext(
      { width: w, height: hgt },
      { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText(theme, { compare: picks }) },
    );
    await routeIndex(ctx);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(pageUrl('next'));
    await waitReady(page, 'next');
    const tag = `#451 指数の足 ${theme} 比較`;
    for (const sheet of w <= PHONE_MAX ? ['peek', 'full'] : [null]) {
      await openCmp(page, w, sheet ?? 'peek');
      const lbl = `${tag}${sheet ? ` ${sheet}` : ''}`;
      const shown = await report(
        page,
        lbl,
        w,
        hgt,
        `idx-${w}x${hgt}-${theme}-cmp${sheet ? `-${sheet}` : ''}`,
      );
      ok(`${lbl} ${w}x${hgt} 縦・横 0px`, shown);
      const st = await page.evaluate(() => {
        const sec = document.querySelector('section.smile');
        const ro = sec?.querySelector('.cmp-ro');
        return {
          titles: [...(sec?.querySelectorAll('.cmp-ro > .v') ?? [])].map(
            (v) => v.getAttribute('title') ?? '',
          ),
          cut: ro ? ro.scrollWidth > ro.clientWidth + 1 : true,
        };
      });
      ok(
        `${lbl} ${w}x${hgt} 読み取りの名前に「日経225 の値」・「先物」の名前が無い・読み取りが切れない`,
        st.titles.some((t) => t.startsWith(NAME)) &&
          !st.titles.some((t) => t.startsWith('先物')) &&
          !st.cut,
        JSON.stringify(st),
      );
    }
    ok(`${tag} ${w}x${hgt} ページのエラーなし`, errors.length === 0, errors.join(' / '));
    await ctx.close();
  }

  /** 系列の設定の最も混む組を開いた吹き出し（B1: 指数の足の名前で見出しが切れない） */
  async function cmpSetIndex(w, hgt, theme) {
    const picks = [
      { kind: 'iv', f: 'h', ma: 'sma', p: 200 },
      { kind: 'hv', n: 60, ma: 'ema', p: 200 },
      { kind: 'fut', f: 'l', ma: 'ema', p: 200 },
    ];
    const ctx = await newContext(
      { width: w, height: hgt },
      { [WORKSPACE_KEY]: twoLegs, [PREFS_KEY]: prefsText(theme, { compare: picks }) },
    );
    await routeIndex(ctx);
    const page = await ctx.newPage();
    await page.goto(pageUrl('next'));
    await waitReady(page, 'next');
    for (const sheet of w === 360 ? ['peek', 'full'] : [null]) {
      await openCmp(page, w, sheet ?? 'peek');
      await openCmpSet(page);
      const lbl = `#451 指数の足 ${theme} 系列の設定 最も混む組${sheet ? ` ${sheet}` : ''} ${w}x${hgt}`;
      const shown = await report(
        page,
        lbl,
        w,
        hgt,
        `idx-cmpset-${w}x${hgt}-${theme}${sheet ? `-${sheet}` : ''}`,
      );
      const laid = await cmpSetLayout(page, lbl);
      const head = await page.evaluate(() => {
        const k = document.querySelector(
          'section.smile .popover.cmp-set .cmp-set-row.head > .k.fut',
        );
        return { text: (k?.textContent ?? '').trim(), title: k?.getAttribute('title') ?? '' };
      });
      ok(
        `${lbl}: 縦・横 0px・吹き出しの部品が切れない・先物の見出しが「${NAME}」の縮めた形で title に全文`,
        shown && laid && head.text.startsWith(NAME) && head.title === `${NAME} 安 EMA200`,
        JSON.stringify(head),
      );
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    }
    await ctx.close();
  }

  async function indexBarsAll() {
    for (const [w, hgt] of SIZES) {
      for (const theme of ['dark', 'light']) await futIndex(w, hgt, theme);
    }
    await futControl(360, 780);
    await futControl(1440, 900);
    for (const [w, hgt] of [...SIZES, [768, 1024]]) {
      for (const theme of ['dark', 'light']) await cmpIndex(w, hgt, theme);
    }
    for (const [w, hgt] of [
      [360, 780],
      [390, 844],
      [768, 1024],
      [1440, 900],
    ]) {
      for (const theme of ['dark', 'light']) await cmpSetIndex(w, hgt, theme);
    }
    console.log(`指数の足の検査（#451）: ${stats.pass} / ${stats.total} で pass`);
  }

  return { indexBarsAll };
}
