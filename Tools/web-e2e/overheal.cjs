// Overheal (WebForge/wwwroot/meters.js and breakdown.js), run by forge.cjs on the merge page and by raidpages.cjs on a
// shared raid's page:
// - Healing has Overheal and Overheal % columns (and Damage Done none of its own); every row's figures must be what the
//   breakdowns add up to (ForgeViews.breakdown.sums), an owner's with all their pets' (pets.js, pets folded in);
// - with everything picked and with the busiest fight alone, every healer's overheal and heals with a bracketed number
//   must be what the master log gives: "for A (B) hit points" is B - A overhealed;
// - the top healer's breakdown has Overheal and Overheal % columns, its spells adding up to the meter's overheal.
// checkOldOverheal (raid pages): a raid page whose breakdown-N.json healing rows lack overheal (built before it was kept)
// shows "—" in those columns with a note saying why, and its breakdowns say there's no overheal; one built before
// breakdowns shows "—" too.
// Screenshots: overheal-healing.png, overheal-breakdown.png, overheal-old.png.
//   const { r, problems } = await checkOverheal(page, folder, masterLogBuffer)
//   const { r, problems } = await checkOldOverheal(browser, `${base}raid.html#${id}`, storedBase, folder)
const path = require('path');
const { showView } = require('./views.cjs');
const { masterLines } = require('./events.cjs');

const epoch = (stamp) => Date.parse(`${stamp.replace(' ', 'T')}Z`) / 1000;
const count = (n) => Math.round(n).toLocaleString('en-US');
const percent = (part, whole) => whole > 0 ? `${(part / whole * 100).toFixed(1)}%` : '—';

// A meter's rows once its late columns are filled in: name, amount and each late cell's text, title and data.
async function meter(page, key) {
  await showView(page, key);
  await page.evaluate((key) => document.querySelector(`#${key}-view .meter-body > button.more`)?.click(), key);
  await page.waitForFunction((key) => document.querySelector(`#${key}-view table.meter-table[data-meter], #${key}-view .seg-empty`) &&
    !document.querySelector(`#${key}-view .meter-late`), key, { timeout: 120000 }).catch(() => {});
  return page.evaluate((key) => ({
    empty: !!document.querySelector(`#${key}-view .seg-empty`),
    columns: [...document.querySelectorAll(`#${key}-view table.meter-table[data-meter] > thead th[data-column]`)].map((th) => th.dataset.column),
    late: document.querySelectorAll(`#${key}-view .meter-late`).length,
    old: document.querySelector(`#${key}-view .meter-old`)?.textContent ?? null,
    rows: [...document.querySelectorAll(`#${key}-view table.meter-table[data-meter] > tbody > tr.meter-row`)].map((tr) => ({
      name: tr.dataset.name, amount: Number(tr.dataset.amount),
      cells: Object.fromEntries([...tr.querySelectorAll('span[data-late]')].map((s) => [s.dataset.late,
        { text: s.textContent, title: s.title, partial: s.classList.contains('partial'), ...s.dataset }]))
    }))
  }), key);
}

// Every healer's overheal and heals with a bracketed number in the ranges, from the master log's lines.
// The master log writes a tick over time logged with a negative amount ("for -32503 (5328)", whose overheal is unknown)
// without its minus; in the game's logs every other bracketed number is more than the amount, so one that isn't is such
// a tick. "The gods have healed Ann for 500 points of damage." is the gods' heal, with no bracketed number.
function fromLog(lines, ranges) {
  const spans = ranges.map((r) => [epoch(r.start), epoch(r.end)]);
  const healers = new Map();
  for (const line of lines) {
    const m = /^(\S+ \S+) (.+?) healed .+? for -?(\d+)(?: \((\d+)\))? hit points/.exec(line) ??
      /^(\S+ \S+) (The gods) have healed .+? for (\d+)()? points of damage/.exec(line);
    if (!m) continue;
    const t = epoch(m[1]);
    if (!spans.some(([a, b]) => t >= a && t <= b)) continue;
    let h = healers.get(m[2].toLowerCase());
    if (!h) healers.set(m[2].toLowerCase(), h = { overheal: 0, known: 0, heals: 0 });
    h.heals++;
    if (m[4] && Number(m[4]) > Number(m[3])) {
      h.known++;
      h.overheal += Math.max(0, Number(m[4]) - Number(m[3]));
    }
  }
  return healers;
}

// The pick's figures from the breakdowns, as the meters add them up.
const sums = (page) => page.evaluate(async () => {
  const segments = window.ForgeViews.segments;
  const now = segments.current();
  const got = await window.ForgeViews.breakdown.sums(segments.breakdown());
  return { ...got, ranges: now.ranges, seconds: now.seconds, pick: segments.get() };
});

// One pick's Healing rows against the breakdowns' sums and the master log; Damage Done has no columns of its own.
async function checkPick(page, lines, problems, label) {
  const want = await sums(page);
  const out = { pick: want.pick, seconds: want.seconds, healers: 0, overheal: 0, known: 0 };
  if (!want.kept) problems.push(`${label}: the breakdowns say overheal wasn't kept`);
  const log = lines ? fromLog(lines, want.ranges) : null;
  const healing = await meter(page, 'healing');
  const damage = await meter(page, 'damageDone');
  for (const [key, m, cols] of [['healing', healing, ['overheal', 'overhealShare']], ['damageDone', damage, []]]) {
    if (m.empty ? m.rows.length : JSON.stringify(m.columns) !== JSON.stringify(cols)) {
      problems.push(`${label}: ${key} has the columns ${JSON.stringify(m.columns)}${m.empty ? ' and says none in the pick' : ''}`);
    }
    if (m.late) problems.push(`${label}: ${key} still has ${m.late} cells to fill in`);
    if (m.old) problems.push(`${label}: ${key} says ${m.old}`);
  }
  // An owner's row counts all their pets' heals too (pets.js, pets folded in).
  const theirs = await page.evaluate((names) => {
    const P = window.ForgeViews.pets;
    const folded = !!P?.known() && !P.separate();
    return Object.fromEntries(names.map((n) => [n, folded ? P.petsOf(n) : []]));
  }, healing.rows.map((row) => row.name));
  const add = (list) => list.length ? list.reduce((n, x) => ({ overheal: n.overheal + x.overheal, known: n.known + x.known, heals: n.heals + x.heals }),
    { overheal: 0, known: 0, heals: 0 }) : null;
  for (const row of healing.rows) {
    const names = [row.name, ...theirs[row.name] ?? []].map((n) => n.toLowerCase());
    const a = add(names.map((n) => want.actors[n]).filter(Boolean));
    const { overheal, overhealShare } = row.cells;
    if (!a || !overheal || !overhealShare) {
      problems.push(`${label}: Healing's ${row.name} has ${JSON.stringify(row.cells)}, the breakdowns ${JSON.stringify(a ?? null)}`);
      continue;
    }
    out.healers++;
    out.overheal += a.overheal;
    out.known += a.known;
    if (Number(overheal.overheal) !== a.overheal || Number(overheal.known) !== a.known) {
      problems.push(`${label}: Healing's ${row.name} overhealed ${overheal.overheal} in ${overheal.known} heals, the breakdowns ${a.overheal} in ${a.known}`);
    }
    const text = a.known ? [count(a.overheal), percent(a.overheal, row.amount + a.overheal)] : ['—', '—'];
    if (overheal.text !== text[0] || overhealShare.text !== text[1]) {
      problems.push(`${label}: Healing's ${row.name} shows ${overheal.text} / ${overhealShare.text}, not ${text.join(' / ')}`);
    }
    if (overheal.partial !== (a.known > 0 && a.known < a.heals)) problems.push(`${label}: ${row.name}'s overheal is marked partial: ${overheal.partial}`);
    if (log) {
      const h = add(names.map((n) => log.get(n)).filter(Boolean)) ?? { overheal: 0, known: 0, heals: 0 };
      if (h.overheal !== a.overheal || h.known !== a.known || h.heals !== a.heals) {
        problems.push(`${label}: Healing's ${row.name}: ${a.overheal} overheal in ${a.known} of ${a.heals} heals; ` +
          `the master log ${h.overheal} in ${h.known} of ${h.heals}`);
      }
    }
  }
  if (damage.rows.some((row) => Object.keys(row.cells).length)) problems.push(`${label}: Damage Done has late cells`);
  return out;
}

async function checkOverheal(page, folder, master) {
  const problems = [];
  const r = {};
  const lines = master ? masterLines(master) : null;
  // The fight with the most events, alone.
  const busiest = await page.evaluate(() => {
    const fights = window.ForgeViews.segments.data()?.fights ?? [];
    return fights.length > 1 ? fights.reduce((a, b) => b.events > a.events ? b : a).number : null;
  });
  await page.evaluate(() => window.ForgeViews.segments.set(''));
  r.all = await checkPick(page, lines, problems, 'everything picked');
  if (busiest) {
    await page.evaluate((n) => window.ForgeViews.segments.set(String(n)), busiest);
    r.fight = await checkPick(page, lines, problems, `fight ${busiest}`);
    await page.evaluate(() => window.ForgeViews.segments.set(''));
  }
  if (lines && !r.all.known && lines.some((l) => / healed .+? for \d+ \(\d+\) hit points/.test(l))) {
    problems.push('the master log has heals with a bracketed number, but no healer\'s overheal is known');
  }

  // The top healer's breakdown: its spells' overheal adds up to the meter's.
  await meter(page, 'healing');
  await page.locator('#healing-view').screenshot({ path: path.join(folder, 'overheal-healing.png') });
  const top = page.locator('#healing-view tr.meter-row').first();
  if (await top.count()) {
    const name = await top.getAttribute('data-name');
    const want = Number(await top.locator('span[data-late="overheal"]').getAttribute('data-overheal'));
    await top.locator('button.meter-name').click();
    const table = page.locator('#healing-view tr.meter-detail .bd-table[data-id="healing"]');
    if (!await table.waitFor({ timeout: 60000 }).then(() => true, () => false)) problems.push(`${name}'s healing breakdown didn't open`);
    else {
      await page.evaluate(() => {
        const more = document.querySelector('#healing-view tr.meter-detail .bd-table[data-id="healing"]')?.closest('.scroll')?.nextElementSibling;
        if (more?.matches('button.more')) more.click();
      });
      const got = await page.evaluate(() => {
        const t = document.querySelector('#healing-view tr.meter-detail .bd-table[data-id="healing"]');
        return {
          keys: [...t.querySelectorAll('thead th button[data-key]')].map((b) => b.dataset.key),
          overheal: [...t.querySelectorAll('tbody td.overheal')].reduce((n, td) => n + (Number(td.textContent.replace(/,/g, '')) || 0), 0),
          shares: [...t.querySelectorAll('tbody td.overheal-share')].map((td) => td.textContent),
          old: !!document.querySelector('#healing-view tr.meter-detail .bd-overheal-old')
        };
      });
      r.breakdown = { name, overheal: got.overheal, spells: got.shares.length };
      if (!got.keys.includes('overheal') || !got.keys.includes('overhealShare')) problems.push(`${name}'s breakdown has the columns ${got.keys.join(', ')}`);
      if (got.overheal !== want) problems.push(`${name}'s breakdown adds up to ${got.overheal} overheal, the meter ${want}`);
      if (got.shares.some((s) => s !== '—' && !(parseFloat(s) >= 0 && parseFloat(s) <= 100))) problems.push(`${name}'s Overheal % include ${got.shares.join(', ')}`);
      if (got.old) problems.push(`${name}'s breakdown says overheal wasn't kept`);
      await page.waitForTimeout(300);
      await page.locator('#healing-view').screenshot({ path: path.join(folder, 'overheal-breakdown.png') });
    }
    await page.locator('#healing-view tr.meter-row.open button.meter-name').click().catch(() => {});
  }
  await showView(page, 'summary');
  return { r, problems };
}

// A raid page built before overheal was kept (its breakdown-N.json healing rows without it), and one built before
// breakdowns (its manifest without "breakdown").
async function checkOldOverheal(browser, url, stored, folder) {
  const problems = [];
  const r = {};
  const page = await browser.newPage();
  page.on('pageerror', (e) => problems.push(`page error ${e.message}`));
  await page.route((u) => u.href.startsWith(`${stored}breakdown-`), async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.healing = json.healing.map((row) => row.slice(0, 7));
    await route.fulfill({ response, json });
  });
  await page.goto(url);
  await page.waitForFunction(() => window.ForgeViews?.segments?.ready?.() === true, null, { timeout: 120000 }).catch(() => {});
  const healing = await meter(page, 'healing');
  const old = healing.rows.flatMap((row) => Object.values(row.cells));
  r.healing = { rows: healing.rows.length, cells: old.length, old: healing.old };
  if (!healing.rows.length) problems.push('the old raid\'s healing lists nobody');
  if (!old.length || old.some((c) => c.text !== '—' || !/built before overhealing was kept/.test(c.title))) {
    problems.push(`the old raid's healing shows ${JSON.stringify(old.find((c) => c.text !== '—' || !/built before/.test(c.title)) ?? null)}`);
  }
  if (!/^This raid page was built before overhealing was kept\. Overheal appears once the raid is merged again/.test(healing.old ?? '')) {
    problems.push(`the old raid's healing says ${healing.old}`);
  }
  const damage = await meter(page, 'damageDone');
  r.damageDone = { rows: damage.rows.length, old: damage.old };
  if (damage.old) problems.push(`the old raid's damageDone says ${damage.old}`);
  await showView(page, 'healing');
  await page.locator('#healing-view').screenshot({ path: path.join(folder, 'overheal-old.png') });
  const top = page.locator('#healing-view tr.meter-row').first();
  if (await top.count()) {
    await top.locator('button.meter-name').click();
    const notice = page.locator('#healing-view tr.meter-detail .bd-overheal-old');
    r.breakdownNotice = await notice.waitFor({ timeout: 60000 }).then(() => true, () => false);
    if (!r.breakdownNotice) problems.push('the old raid\'s healing breakdown doesn\'t say overheal wasn\'t kept');
    if (await page.locator('#healing-view tr.meter-detail .bd-table th button[data-key="overheal"]').count()) {
      problems.push('the old raid\'s healing breakdown has an Overheal column');
    }
  }
  await page.close();

  const older = await browser.newPage();
  older.on('pageerror', (e) => problems.push(`page error ${e.message}`));
  await older.route(`${stored}manifest.json`, async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    delete json.breakdown;
    await route.fulfill({ response, json });
  });
  await older.goto(url);
  await older.waitForFunction(() => window.ForgeViews?.segments?.ready?.() === true, null, { timeout: 120000 }).catch(() => {});
  const m = await meter(older, 'healing');
  const cells = m.rows.flatMap((row) => Object.values(row.cells));
  r.beforeBreakdowns = { rows: m.rows.length, old: m.old };
  if (!m.rows.length || cells.some((c) => c.text !== '—' || !/before player breakdowns/.test(c.title))) {
    problems.push(`a raid built before breakdowns shows ${JSON.stringify(cells[0] ?? null)} in Healing`);
  }
  if (!/before player breakdowns/.test(m.old ?? '')) problems.push(`a raid built before breakdowns says ${m.old} in Healing`);
  await older.close();
  return { r, problems };
}

module.exports = { checkOverheal, checkOldOverheal };
