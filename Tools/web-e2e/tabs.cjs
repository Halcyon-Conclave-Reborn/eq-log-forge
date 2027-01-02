// The raid report's tabs (WebForge/wwwroot/tabs.js) and its Damage Done, Healing and Damage Taken tables (meters.js),
// shared by forge.cjs (the merge page) and raidpages.cjs (a shared raid page):
// - every tab opens on a click: it's the selected tab (role=tab), its panel alone is shown and the address says ?tab=;
//   Home, the arrow keys and Enter move between the tabs; a tab no script fills yet says "coming soon", any other shows
//   a view; the Deaths tab counts the pick's deaths (ForgeViews.segments.stats());
// - checkDeathBadge: right after a fresh load, the Deaths tab's badge already counts what its list shows;
// - each table lists the players and pets with the Summary's amounts (ForgeViews.segments.current()), each pet's in its
//   owner's row unless pets are shown separately (ForgeViews.pets.fold(), checked in full by pets.cjs); clicking the top
//   row opens that actor's breakdown under it, with the row's amount as its total and ?actor= in the address; Damage
//   Taken by source lists rows that open onto who they hit, and by ability adds up to the same total as by player;
// - Back and Forward step through the tabs and the open row.
// checkAddress (raid pages only: a merge page's results aren't in its address) opens a copied address in a fresh page,
// which must show the same tab, open row and pick, and checks that the old raid.html#<id> address still opens the
// report and that only a change of raid reloads the page.
// Screenshots: tab-<tab>.png for each tab, meter-open.png, meter-source.png and meter-ability.png.
const path = require('path');
const { showView } = require('./views.cjs');

const METERS = { damageDone: 'dealt', healing: 'healing', damageTaken: 'taken' };

const query = (page) => page.evaluate(() => Object.fromEntries(new URLSearchParams(location.search)));

async function shot(page, file) {
  await page.evaluate(() => {
    const report = document.getElementById('report');
    window.scrollTo(0, Math.max(0, report.getBoundingClientRect().top + window.scrollY - 8));
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: file });
}

// A meter's rows ([name, amount]) after "Show all", and the ones the Summary's sums give, each pet's in its owner's
// unless pets are shown separately (pets.js).
function rows(page, key) {
  return page.evaluate(({ key, metric }) => {
    const root = document.getElementById(`${key}-view`);
    root.querySelector('.meter-body > button.more')?.click();
    const got = [...root.querySelectorAll('table.meter-table[data-meter] > tbody > tr.meter-row')]
      .map((tr) => [tr.dataset.name, Number(tr.dataset.amount)]);
    const segments = window.ForgeViews.segments;
    const mobs = segments.mobs();
    const raw = segments.current()[metric].filter((a) => a.union > 0 && a.actor && !mobs.has(a.actor.toLowerCase()))
      .map((a) => ({ name: a.actor, amount: a.union }));
    const want = (window.ForgeViews.pets?.fold(raw) ?? raw).map((r) => [r.name, r.amount]);
    return { got, want };
  }, { key, metric: METERS[key] });
}

const sorted = (list) => JSON.stringify([...list].sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]));
const sum = (list) => list.reduce((n, [, amount]) => n + amount, 0);

async function waitMeter(page, key) {
  await page.waitForSelector(`#${key}-view table.meter-table[data-meter], #${key}-view .seg-empty, #${key}-view .notice`,
    { timeout: 120000 }).catch(() => {});
}

async function checkTabs(page, folder) {
  const problems = [];
  const r = { tabs: {}, meters: {} };
  const names = await page.evaluate(() => window.ForgeViews?.tabs?.names() ?? []);
  if (!names.length) return { r, problems: ['no tabs'] };
  const roles = await page.evaluate(() => ({ tabs: document.querySelectorAll('#report .report-tabs[role=tablist] > [role=tab]').length,
    panels: document.querySelectorAll('#report .report-panel[role=tabpanel]').length }));
  if (roles.tabs !== names.length || roles.panels !== names.length) problems.push(`${names.length} tabs, but ${JSON.stringify(roles)}`);

  for (const tab of names) {
    await page.click(`#report .report-tab[data-tab="${tab}"]`);
    await page.waitForTimeout(200);
    const state = await page.evaluate((tab) => {
      const button = document.getElementById(`tab-${tab}`);
      const panel = document.getElementById(`panel-${tab}`);
      return {
        selected: button.getAttribute('aria-selected'),
        shown: panel.classList.contains('on') && getComputedStyle(panel).visibility === 'visible' && panel.getBoundingClientRect().height > 0,
        open: document.querySelectorAll('#report .report-panel[role=tabpanel].on').length,
        address: new URLSearchParams(location.search).get('tab'),
        soon: !!panel.querySelector('.report-soon:not([hidden])'),
        filled: !!window.ForgeViews?.[tab],
        views: [...panel.querySelectorAll(':scope > [data-view]')].filter((v) => !v.hidden).length,
        count: button.querySelector('.report-count:not([hidden])')?.textContent ?? null
      };
    }, tab);
    r.tabs[tab] = { views: state.views, soon: state.soon, count: state.count };
    if (state.selected !== 'true' || !state.shown || state.open !== 1 || state.address !== tab) {
      problems.push(`the ${tab} tab didn't open: ${JSON.stringify(state)}`);
    }
    if (!state.soon && state.views === 0) problems.push(`the ${tab} tab shows nothing`);
    if (state.soon && state.views > 0 && state.filled) problems.push(`the ${tab} tab says "coming soon" over its view`);
    await shot(page, path.join(folder, `tab-${tab}.png`));
  }
  const deaths = await page.evaluate(() => window.ForgeViews.segments.stats()?.deaths ?? null);
  if (deaths !== null && r.tabs.deaths?.count !== deaths.toLocaleString('en-US')) {
    problems.push(`the Deaths tab counts ${r.tabs.deaths?.count}, the pick has ${deaths} deaths`);
  }

  // The keyboard: Home to the first tab, the right arrow to the next, Enter opens it.
  await page.focus(`#tab-${names.at(-1)}`);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  const keyed = await page.evaluate(() => ({ focus: document.activeElement?.id, on: window.ForgeViews.tabs.current() }));
  if (keyed.focus !== `tab-${names[1]}` || keyed.on !== names[1]) problems.push(`Home, → and Enter gave ${JSON.stringify(keyed)}`);

  // The tables: the Summary's players and pets, each with their amount.
  for (const key of Object.keys(METERS)) {
    await showView(page, key);
    await waitMeter(page, key);
    const { got, want } = await rows(page, key);
    r.meters[key] = { rows: got.length, total: sum(got) };
    if (sorted(got) !== sorted(want)) problems.push(`${key} lists ${got.length} rows (${sum(got)}), the Summary ${want.length} (${sum(want)})`);
  }

  // The top Damage Done row opens its breakdown under it, and the address says whose.
  const top = page.locator('#damageDone-view tr.meter-row').first();
  if (await top.count()) {
    await showView(page, 'damageDone');
    const name = await top.getAttribute('data-name');
    const amount = Number(await top.getAttribute('data-amount'));
    await top.locator('button.meter-name').click();
    const tab = page.locator('#damageDone-view tr.meter-detail .bd-tab.on[data-tab="dealt"]');
    if (!await tab.waitFor({ timeout: 60000 }).then(() => true, () => false)) problems.push(`clicking ${name} in Damage Done opened no breakdown`);
    else {
      const total = Number(await tab.getAttribute('data-total'));
      if (total !== amount) problems.push(`${name} dealt ${amount} in Damage Done, ${total} in the breakdown under it`);
    }
    const address = await query(page);
    if (address.tab !== 'damageDone' || address.actor !== name) problems.push(`with ${name} open the address says ${JSON.stringify(address)}`);
    r.opened = name;
    await page.locator('#damageDone-view').screenshot({ path: path.join(folder, 'meter-open.png') });

    // Back and Forward: Healing, back to the open row, back to the table, forward to the open row again.
    await showView(page, 'healing');
    const step = async (how, want) => {
      await page.evaluate((how) => history[how](), how);
      const ok = await page.waitForFunction(({ tab, actor }) => {
        const q = new URLSearchParams(location.search);
        const open = document.querySelector(`#${tab}-view tr.meter-row.open`)?.dataset.name ?? null;
        return window.ForgeViews.tabs.current() === tab && q.get('tab') === tab && q.get('actor') === actor && open === actor;
      }, want, { timeout: 10000 }).then(() => true, () => false);
      if (!ok) problems.push(`${how} didn't give ${JSON.stringify(want)}: ${JSON.stringify(await query(page))}`);
    };
    await step('back', { tab: 'damageDone', actor: name });
    await step('back', { tab: 'damageDone', actor: null });
    await step('forward', { tab: 'damageDone', actor: name });
  }

  // Damage Taken by source (opening onto who it hit) and by ability (adding up to the players' damage taken).
  await showView(page, 'damageTaken');
  await page.click('#damageTaken-view .meter-modes [data-mode="source"]');
  await waitMeter(page, 'damageTaken');
  const sources = await page.locator('#damageTaken-view tr.meter-row').count();
  r.meters.bySource = sources;
  if (r.meters.damageTaken.rows && !sources) problems.push('Damage Taken by source lists nothing');
  if ((await query(page)).by !== 'source') problems.push(`by source, the address says ${JSON.stringify(await query(page))}`);
  if (sources) {
    await page.locator('#damageTaken-view tr.meter-row button.meter-name').first().click();
    if (!await page.locator('#damageTaken-view tr.meter-detail .meter-split tbody tr').first().waitFor({ timeout: 10000 })
      .then(() => true, () => false)) problems.push('a source in Damage Taken didn\'t open onto who it hit');
    await page.locator('#damageTaken-view').screenshot({ path: path.join(folder, 'meter-source.png') });
  }
  await page.click('#damageTaken-view .meter-modes [data-mode="ability"]');
  await page.waitForSelector('#damageTaken-view .meter-body:not(:has(.bd-loading))', { timeout: 120000 }).catch(() => {});
  await waitMeter(page, 'damageTaken');
  const abilities = await page.evaluate(() => [...document.querySelectorAll('#damageTaken-view tr.meter-row')]
    .map((tr) => ['', Number(tr.dataset.amount)]));
  r.meters.byAbility = abilities.length;
  if (r.meters.damageTaken.rows && sum(abilities) !== r.meters.damageTaken.total) {
    problems.push(`Damage Taken by ability adds up to ${sum(abilities)}, by player ${r.meters.damageTaken.total}`);
  }
  await page.locator('#damageTaken-view').screenshot({ path: path.join(folder, 'meter-ability.png') });
  await showView(page, 'summary');
  return { r, problems };
}

// A copied raid page address opens the same view in a fresh page; the old address still opens the report; only another
// raid reloads the page.
async function checkAddress(page, context, base, id, folder) {
  const problems = [];
  const r = {};
  // A pick of the first fights (or the first, when there are only two), then the top Damage Done row.
  const pick = await page.evaluate(() => {
    const segments = window.ForgeViews.segments;
    const n = segments.data()?.fights.length ?? 0;
    if (n < 2) return null;
    segments.set(n > 2 ? `1-${n - 1}` : '1');
    return segments.get();
  });
  await showView(page, 'damageDone');
  await waitMeter(page, 'damageDone');
  const top = page.locator('#damageDone-view tr.meter-row').first();
  const name = await top.count() ? await top.getAttribute('data-name') : null;
  if (name) await top.locator('button.meter-name').click();
  r.address = page.url();
  const want = await query(page);
  if (pick && want.pick !== pick) problems.push(`the address has pick=${want.pick}, the picker ${pick}`);

  const fresh = await context.newPage();
  fresh.on('pageerror', (e) => problems.push(`fresh page error ${e.message}`));
  await fresh.goto(r.address);
  const same = await fresh.waitForFunction(({ pick, name }) => {
    const v = window.ForgeViews;
    if (document.getElementById('report')?.hidden !== false || v?.tabs?.current() !== 'damageDone') return false;
    if ((v.segments.get() || '') !== (pick || '')) return false;
    return !name || document.querySelector('#damageDone-view tr.meter-row.open')?.dataset.name === name;
  }, { pick, name }, { timeout: 120000 }).then(() => true, () => false);
  r.fresh = await fresh.evaluate(() => ({ tab: window.ForgeViews?.tabs?.current(), pick: window.ForgeViews?.segments?.get(),
    open: document.querySelector('#damageDone-view tr.meter-row.open')?.dataset.name ?? null }));
  if (!same) problems.push(`the copied address ${r.address} opened ${JSON.stringify(r.fresh)}`);
  await fresh.screenshot({ path: path.join(folder, 'address-fresh.png') });

  // The old address: raid.html#<id> opens the report on its Summary; the same raid's hash again doesn't reload, another
  // raid's does.
  await fresh.goto(`${base}raid.html#${id}`);
  const old = await fresh.waitForFunction(() => document.getElementById('report')?.hidden === false &&
    window.ForgeViews?.tabs?.current() === 'summary', null, { timeout: 120000 }).then(() => true, () => false);
  if (!old) problems.push(`raid.html#${id} didn't open the report on its Summary`);
  // The old Timeline tab's address opens the tab its graph now tops, with the graph there.
  await fresh.goto(`${base}raid.html?tab=graphs&metric=healing#${id}`);
  const timeline = await fresh.waitForFunction(() => window.ForgeViews?.tabs?.current() === 'healing' &&
    document.getElementById('graphs-view')?.parentNode?.id === 'panel-healing', null, { timeout: 120000 }).then(() => true, () => false);
  r.oldTimeline = await fresh.evaluate(() => ({ tab: window.ForgeViews?.tabs?.current(), address: location.search }));
  if (!timeline) problems.push(`the old Timeline address opened ${JSON.stringify(r.oldTimeline)}`);
  await fresh.evaluate(() => { window.forgeMark = 1; });
  await showView(fresh, 'loot');
  await showView(fresh, 'logs');
  await fresh.evaluate(() => history.back());
  await fresh.waitForFunction(() => window.ForgeViews?.tabs?.current() === 'loot', null, { timeout: 10000 }).catch(() => {});
  await fresh.waitForTimeout(1000);
  if (await fresh.evaluate(() => window.forgeMark) !== 1) problems.push('Back between tabs reloaded the raid page');
  await fresh.evaluate(() => { location.hash = '#no-such-raid'; });
  const reloaded = await fresh.waitForFunction(() => window.forgeMark === undefined, null, { timeout: 30000 }).then(() => true, () => false);
  if (!reloaded) problems.push('the page didn\'t load another raid\'s address');
  await fresh.close();
  // The original page back to everything picked, on its Summary.
  await page.evaluate(() => window.ForgeViews.segments.set(''));
  await showView(page, 'summary');
  return { r, problems };
}

// Right after a fresh load, before anything is picked or the Deaths tab opened: the Deaths tab's badge must already count
// the deaths its list shows (the whole raid's).
async function checkDeathBadge(page) {
  const problems = [];
  await page.waitForFunction(() => window.ForgeViews?.segments?.ready?.() === true, null, { timeout: 120000 }).catch(() => {});
  const badge = await page.evaluate(() => {
    const node = document.querySelector('#tab-deaths .report-count');
    return node && !node.hidden ? node.textContent : null;
  });
  await showView(page, 'deaths');
  const listed = await page.waitForFunction(() => {
    const text = document.querySelector('#deaths-view .dt-count')?.textContent;
    if (text) return text.match(/([\d,]+)(?: deaths?)? in the pick/)?.[1] ?? null;
    return document.querySelector('#deaths-view .dt-empty') ? '0' : false;
  }, null, { timeout: 120000 }).then((h) => h.jsonValue(), () => null);
  const r = { badge, listed };
  if (listed === null) problems.push('the Deaths tab listed nothing after a fresh load');
  else if (badge !== listed) problems.push(`after a fresh load the Deaths tab's badge says ${badge}, its list ${listed} deaths`);
  await showView(page, 'summary');
  return { r, problems };
}

module.exports = { checkTabs, checkAddress, checkDeathBadge };
