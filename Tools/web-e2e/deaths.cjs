// The Deaths tab's end-to-end checks (WebForge/wwwroot/deaths.js), run by forge.cjs (the merge page) and raidpages.cjs (a
// shared raid page, from the stored deaths-N.json, which raidpages.cjs compares with the engine's answers):
// - every death the tab lists is one of the pick's, and every raider's death in the pick is listed (a pet's only with
//   "Show pet deaths", pets.js; every one is checked against the log all the same);
// - every death's timeline against the master log, read here with its own patterns: the death's line is there; for each
//   second before it, the damage taken and healing received add up to the timeline's totals exactly, and the hits, heals
//   and avoided attacks are the same, one for one, as are the victim's own casts (the lines the cap left out excepted);
//   in the death's own second every row is a line of the log; the killing blow is a hit of the last 10 seconds by the
//   killer; other raiders' deaths are lines of the log (rows marked own log, DeathTimelines.Own, come from the victim's own
//   log alone and are never in the master log, so they aren't checked against it);
// - the list's Last hits (the last three hits, newest first, grouped "A, B ×2"), Damage taken and Healing received are
//   the data's over 20 seconds and, picked in "Totals over", over 60, in the list and in the cells drawn;
// - opening a death ('forge:open' at it) shows its timeline, the window buttons show that many seconds, and the filters
//   (first N of each fight, one player) narrow the list, and a spell name says what it does on hover (window.ForgeSpells).
// Screenshots: deaths.png (the list and a death), deaths-list.png (the list) and deaths-detail.png (the busiest death
// over 60 seconds).
const path = require('path');
const { showView } = require('./views.cjs');

const HIT = 0, HEAL = 1, AVOIDED = 2, CAST = 3, DIED = 10;
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The master log's lines by second (ms on the reference clock, as UTC).
function bySecond(text) {
  const bySecond = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\[\w{3} (\w{3}) (\d\d) (\d\d):(\d\d):(\d\d) (\d{4})\] (.*)$/.exec(line);
    if (!m) continue;
    const at = Date.UTC(+m[6], MONTHS[m[1]], +m[2], +m[3], +m[4], +m[5]);
    if (!bySecond.has(at)) bySecond.set(at, []);
    bySecond.get(at).push(m[7]);
  }
  return bySecond;
}

const parse = (stamp) => {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(stamp);
  return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
};

// What one second of the log did to the victim, read with this file's own patterns.
function read(lines, victim) {
  const v = escape(victim);
  const hit = [
    new RegExp(`^(.+?) (?:\\S+ )+?${v} for (\\d+) points? of (?:[\\w-]+ )?damage`),
    new RegExp(`^${v} has taken (\\d+) damage (?:from|by) `),
    new RegExp(`^${v} (?:is|was) [\\w ]+? (?:by|from) .+? for (\\d+) points? of non-melee damage`),
    new RegExp(`^${v} was hit by non-melee for (\\d+) points? of damage`)
  ];
  const heal = [
    new RegExp(`^(.+?) healed ${v} (?:over time )?for (\\d+)(?: \\(\\d+\\))? hit points?`),
    new RegExp(`^(The gods) have healed ${v} for (\\d+) points of damage`)
  ];
  const avoided = [new RegExp(`^(.+?) tries to \\S+(?: \\S+)? ${v}, but `), new RegExp(`^${v}'s .+ absorbs the `)];
  const cast = new RegExp(`^${v} begins (?:casting|singing) `);
  const out = { hits: [], heals: [], avoided: 0, casts: 0 };
  for (const line of lines) {
    const he = heal.map((p) => p.exec(line)).find(Boolean);
    if (he) { if (Number(he[2])) out.heals.push(Number(he[2])); continue; }
    const h = hit.map((p) => p.exec(line)).find(Boolean);
    if (h) { out.hits.push(Number(h[h.length - 1])); continue; }
    if (avoided.some((p) => p.test(line))) { out.avoided++; continue; }
    if (cast.test(line)) out.casts++;
  }
  return out;
}

const sorted = (list) => [...list].sort((a, b) => a - b).join(',');

// One death against the log; returns its problems.
function checkOne(fight, d, log, label) {
  const out = [];
  const who = fight.names[d.who];
  const at = parse(fight.start) + d.at * 1000;
  const name = `${label}fight ${fight.number}: ${who}'s death at ${fight.start.slice(0, 11)}${new Date(at).toISOString().slice(11, 19)}`;
  const dying = new RegExp(`^${escape(who)} (?:was slain by (.+?)!|died\\.|has been slain by (.+?)!)`);
  const deathLine = (log.get(at) ?? []).map((l) => dying.exec(l)).find(Boolean);
  if (!deathLine) out.push(`${name}: no death line in the log at that second`);
  const slayer = deathLine && (deathLine[1] ?? deathLine[2]);
  if (slayer && fight.names[d.killer] !== slayer) out.push(`${name}: killed by ${fight.names[d.killer]}, the log says ${slayer}`);
  // The oldest second whose rows are all there (the cap drops the oldest rows).
  const whole = d.dropped ? d.rows[0][0] - 1 : 60;
  for (let b = 1; b <= 60; b++) {
    const log1 = read(log.get(at - b * 1000) ?? [], who);
    const taken = log1.hits.reduce((n, a) => n + a, 0);
    const healed = log1.heals.reduce((n, a) => n + a, 0);
    if (d.taken[b] !== taken) out.push(`${name}: ${b}s before, ${d.taken[b]} taken, the log ${taken}`);
    if (d.healed[b] !== healed) out.push(`${name}: ${b}s before, ${d.healed[b]} healed, the log ${healed}`);
    if (b > whole) continue;
    const rows = d.rows.filter((r) => r[0] === b);
    const of = (type) => rows.filter((r) => r[1] === type);
    if (sorted(of(HIT).map((r) => r[5])) !== sorted(log1.hits)) out.push(`${name}: ${b}s before, hits ${sorted(of(HIT).map((r) => r[5]))}, the log ${sorted(log1.hits)}`);
    if (sorted(of(HEAL).map((r) => r[5])) !== sorted(log1.heals)) out.push(`${name}: ${b}s before, heals ${sorted(of(HEAL).map((r) => r[5]))}, the log ${sorted(log1.heals)}`);
    if (of(AVOIDED).length !== log1.avoided) out.push(`${name}: ${b}s before, ${of(AVOIDED).length} avoided, the log ${log1.avoided}`);
    const casts = of(CAST).filter((r) => r[2] === d.who).length;
    if (casts !== log1.casts) out.push(`${name}: ${b}s before, ${casts} casts, the log ${log1.casts}`);
    if (out.length > 6) break;
  }
  // The death's own second: each hit or heal is a line of it or of the next second (a log can stamp what it saw before
  // the death a second after the log that saw the death; the lines after the death aren't counted).
  const now = read([...log.get(at) ?? [], ...log.get(at + 1000) ?? []], who);
  for (const r of d.rows.filter((x) => x[0] === 0)) {
    const pool = r[1] === HIT ? now.hits : r[1] === HEAL ? now.heals : null;
    if (!pool) continue;
    const i = pool.indexOf(r[5]);
    if (i < 0) out.push(`${name}: a ${r[1] === HIT ? 'hit' : 'heal'} of ${r[5]} in its last second isn't in the log`);
    else pool.splice(i, 1);
  }
  if (d.taken[0] > now.hits.reduce((n, a) => n + a, 0) + d.rows.filter((r) => r[0] === 0 && r[1] === HIT).reduce((n, r) => n + r[5], 0)) {
    out.push(`${name}: more taken in its last second than the log has`);
  }
  // The killing blow, and the other deaths it lists.
  if (d.blow >= 0) {
    const blow = d.rows[d.blow];
    if (!blow || blow[1] !== HIT || blow[0] > 10) out.push(`${name}: the killing blow isn't a hit of its last 10 seconds`);
    else if (d.killer >= 0 && blow[2] !== d.killer && d.rows.some((r) => r[1] === HIT && r[2] === d.killer && r[0] <= 10)) {
      out.push(`${name}: the killing blow isn't the killer's last hit`);
    }
  }
  for (const r of d.rows.filter((x) => x[1] === DIED)) {
    const other = new RegExp(`^${escape(fight.names[r[3]])} (?:was slain by|died\\.|has been slain by)`);
    if (!(log.get(at - r[0] * 1000) ?? []).some((l) => other.test(l))) out.push(`${name}: ${fight.names[r[3]]}'s death ${r[0]}s before isn't in the log`);
  }
  const rows = d.rows.map((r) => r[0]);
  if (rows.some((s, i) => s < 0 || s > 60 || i && s > rows[i - 1])) out.push(`${name}: the rows aren't the last 60 seconds, oldest first`);
  return out;
}

// Waits until the list is drawn with these filters.
const settled = (page, first, player) => page.waitForFunction(([f, p]) => {
  const c = window.ForgeViews.deaths.current();
  return c && c.first === f && c.player === p;
}, [first, player], { timeout: 30000 }).catch(() => {});

// What the list should say of a death over w seconds: its last three hits (newest first, an ability hitting more than
// once counted once: "Flame Nova, Crushing Waters ×2"), and the damage taken and healing received in those seconds.
function expected(fight, d, w) {
  const groups = [];
  for (const row of d.rows.filter((x) => x[1] === HIT).slice(-3).reverse()) {
    const name = row[4] >= 0 ? fight.names[row[4]] : 'A hit';
    const g = groups.find((x) => x.name === name);
    if (g) g.n++;
    else groups.push({ name, n: 1 });
  }
  const total = (values) => values.slice(0, w + 1).reduce((n, a) => n + a, 0);
  return { hits: groups.map((g) => g.n > 1 ? `${g.name} ×${g.n}` : g.name).join(', '), taken: total(d.taken), healed: total(d.healed) };
}

// The list's Last hits, Damage taken and Healing received against the data, over the first 20 seconds and then, picked in
// "Totals over", 60; the first rows' cells as drawn. Screenshot: deaths-list.png (over 20 seconds).
async function checkColumns(page, fights, shown, label, r, folder) {
  const problems = [];
  const number = (n) => n ? n.toLocaleString('en-US') : 'None';
  const windowed = (w) => page.waitForFunction((x) => window.ForgeViews.deaths.current()?.window === x, w, { timeout: 30000 }).catch(() => {});
  r.columns = {};
  for (const w of [20, 60]) {
    if (shown.window !== w) {
      await page.locator('#deaths-view select.dt-totals').selectOption(String(w));
      await windowed(w);
    }
    const now = await page.evaluate(() => window.ForgeViews.deaths.current());
    if (now.window !== w) {
      problems.push(`${label}"Totals over" didn't change the list to ${w} s`);
      continue;
    }
    let wrong = 0, hits = 0, taken = 0, healed = 0;
    for (const x of now.listed) {
      const fight = fights[x.fight - 1];
      const want = expected(fight, fight.deaths[x.index], w);
      if (x.hits !== want.hits || x.taken !== want.taken || x.healed !== want.healed) {
        if (++wrong <= 3) problems.push(`${label}fight ${x.fight}'s death ${x.index} (${x.who}) lists "${x.hits}", ${x.taken} taken, ` +
          `${x.healed} healed over ${w} s; the data has "${want.hits}", ${want.taken}, ${want.healed}`);
      }
      if (want.hits) hits++;
      taken += want.taken;
      healed += want.healed;
    }
    const cells = await page.locator('#deaths-view tr.dt-row').evaluateAll((rows) => rows.slice(0, 12).map((row) => ({
      death: row.dataset.death, hits: row.querySelector('td.hits')?.textContent, taken: row.querySelector('td.taken')?.textContent,
      healed: row.querySelector('td.healed')?.textContent })));
    for (const c of cells) {
      const [n, i] = c.death.split('/').map(Number);
      const want = expected(fights[n - 1], fights[n - 1].deaths[i], w);
      const text = [want.hits || 'None seen', number(want.taken), number(want.healed)].join(' | ');
      if ([c.hits, c.taken, c.healed].join(' | ') !== text) {
        problems.push(`${label}death ${c.death}'s cells over ${w} s read "${[c.hits, c.taken, c.healed].join(' | ')}", not "${text}"`);
        break;
      }
    }
    const head = await page.locator('#deaths-view table.dt-list thead').textContent().catch(() => '');
    if (now.listed.length && (!head.includes('Last hits') || !head.includes(`last ${w} s`))) problems.push(`${label}the list's header over ${w} s reads "${head}"`);
    const first = now.listed[0];
    r.columns[w] = { withHits: hits, taken, healed, cells: cells.length, first: first && `${first.who}: ${first.hits} | ${first.taken} | ${first.healed}` };
  }
  if (r.columns[60] && r.columns[20] && (r.columns[60].taken < r.columns[20].taken || r.columns[60].healed < r.columns[20].healed)) {
    problems.push(`${label}the totals over 60 s are less than over 20 s`);
  }
  await page.locator('#deaths-view select.dt-totals').selectOption('20').catch(() => {});
  await windowed(20);
  // From the top of the page, so the pinned fight picker doesn't cover the list.
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = await page.locator('#deaths-view').boundingBox().catch(() => null);
  const list = await page.locator('#deaths-view .dt-scroll').first().boundingBox().catch(() => null);
  if (box && list) {
    await page.screenshot({ path: path.join(folder, 'deaths-list.png'), fullPage: true,
      clip: { x: box.x, y: box.y, width: box.width, height: list.y + list.height + 16 - box.y } }).catch(() => {});
  }
  return problems;
}

// The tab on the current pick (everything), and every listed death against the master log.
async function checkDeaths(page, folder, master, label = '') {
  const problems = [];
  const r = {};
  const data = await page.evaluate(async () => {
    const seg = window.ForgeViews.segments.data();
    const { call } = window.ForgeViews.segments.breakdown();
    const fights = [];
    for (const f of seg.fights) fights.push(await call('deaths', { number: f.number }));
    return { fights, picks: window.ForgeViews.segments.picks(), petDeaths: window.ForgeViews.pets?.deaths() !== false };
  });
  if (data.fights.some((f) => !f)) return { r, problems: [`${label}no deaths data for some fights`] };
  const log = bySecond(master.toString('utf8'));
  r.deaths = 0; r.mobs = 0; r.rows = 0; r.capped = 0; r.bytes = JSON.stringify(data.fights).length;
  // Pets' deaths are left out of the list unless "Show pet deaths" is ticked (pets.js); each is still checked here.
  const hidden = new Set(data.petDeaths ? [] : data.picks.filter((p) => p.pet).map((p) => `${p.fight}/${p.index}`));
  r.petDeathsLeftOut = hidden.size;
  let busiest = null;
  data.fights.forEach((f, i) => {
    if (problems.length > 30) return;
    f.deaths.forEach((d, index) => {
      if (!d.ours) { r.mobs++; return; }
      r.deaths++;
      r.rows += d.rows.length;
      if (d.dropped) r.capped++;
      problems.push(...checkOne(f, d, log, label));
      if (!hidden.has(`${i + 1}/${index}`) && (!busiest || d.rows.length > busiest.d.rows.length)) busiest = { f, d };
    });
  });

  // The list: the pick's deaths that are raiders' (pets' only when shown).
  await showView(page, 'deaths');
  await page.waitForFunction(() => window.ForgeViews.deaths.current()?.listed, null, { timeout: 60000 }).catch(() => {});
  const shown = await page.evaluate(() => window.ForgeViews.deaths.current());
  if (!shown || shown.old) return { r, problems: [...problems, `${label}the Deaths tab didn't list the deaths`] };
  const want = data.picks.filter((p) => data.fights[p.fight - 1].deaths[p.index]?.ours && !hidden.has(`${p.fight}/${p.index}`))
    .map((p) => `${p.fight}/${p.index}`).sort();
  const got = shown.listed.map((d) => `${d.fight}/${d.index}`).sort();
  r.listed = got.length;
  if (want.join() !== got.join()) problems.push(`${label}the Deaths tab lists ${got.length} deaths, the pick has ${want.length}`);
  problems.push(...await checkColumns(page, data.fights, shown, label, r, folder));
  if (!busiest) return { r, problems };

  // A death opened with forge:open, then the window buttons.
  const { f, d } = busiest;
  const at = f.deaths.indexOf(d);
  await showView(page, 'deaths', { fight: f.number, death: at });
  const detail = page.locator(`#deaths-view .dt-detail[data-death="${f.number}/${at}"]`);
  if (!await detail.waitFor({ timeout: 30000 }).then(() => true, () => false)) {
    return { r, problems: [...problems, `${label}opening fight ${f.number}'s death ${at} didn't show it`] };
  }
  r.opened = { fight: f.number, who: f.names[d.who], rows: d.rows.length, dropped: d.dropped, windows: {} };
  for (const w of [10, 20, 30, 60]) {
    await page.locator(`#deaths-view .dt-window button[data-window="${w}"]`).click();
    await page.locator(`#deaths-view .dt-window button[data-window="${w}"].on`).waitFor({ timeout: 10000 }).catch(() => {});
    const rows = await page.locator('#deaths-view .dt-timeline tbody tr').count();
    const want = d.rows.filter((x) => x[0] <= w).length;
    r.opened.windows[w] = rows;
    if (rows !== want) problems.push(`${label}the ${w} s window shows ${rows} rows, not ${want}`);
    const sel = await page.evaluate(() => window.ForgeViews.deaths.current().selected);
    if (sel?.window !== w || sel.rows.length !== want) problems.push(`${label}the ${w} s window holds ${sel?.rows.length} rows`);
    const foot = await page.locator('#deaths-view .dt-timeline tfoot td.taken').textContent().catch(() => null);
    const total = d.taken.slice(0, w + 1).reduce((n, a) => n + a, 0);
    if (rows && Number(String(foot).replace(/,/g, '')) !== total) problems.push(`${label}the ${w} s window's total taken is ${foot}, not ${total}`);
    if (!await page.locator('#deaths-view dl.dt-summary .dt-fact').first().count()) problems.push(`${label}no summary over the timeline`);
  }
  if (d.dropped && !await page.locator('#deaths-view .dt-capped').count()) problems.push(`${label}a capped death doesn't say so`);
  // A spell name says what it does on hover, from the spell catalog's hook (stubbed here when spells.js isn't there).
  const name = page.locator('#deaths-view .dt-timeline .dt-spell').first();
  if (await name.count()) {
    const real = await page.evaluate(() => {
      if (window.ForgeSpells?.describe) return true;
      window.ForgeSpells = { describe: (n) => Promise.resolve({ name: n, description: 'Test description.', duration: 0, beneficial: true, classes: [] }) };
      return false;
    });
    await name.hover();
    const title = await page.waitForFunction((n) => n.title, await name.elementHandle(), { timeout: 10000 }).then((h) => h.jsonValue(), () => '');
    r.opened.hover = { catalog: real, title: title.slice(0, 80) };
    if (!real && !title.endsWith('Test description.')) problems.push(`${label}a spell name doesn't say what it does on hover ("${title}")`);
    if (!real) await page.evaluate(() => { delete window.ForgeSpells; });
  }
  await detail.screenshot({ path: path.join(folder, 'deaths-detail.png') });
  await page.locator('#deaths-view .dt-window button[data-window="20"]').click();

  // The filters: the first death of each fight, then one player's.
  await page.locator('#deaths-view select.dt-first').selectOption('1');
  await settled(page, 1, '');
  const first = await page.evaluate(() => window.ForgeViews.deaths.current().listed);
  const fights = new Set(shown.listed.map((x) => x.fight));
  if (first.length !== fights.size) problems.push(`${label}"First 1" lists ${first.length} deaths over ${fights.size} fights`);
  await page.locator('#deaths-view select.dt-first').selectOption('0');
  await settled(page, 0, '');
  const player = shown.listed[0].who;
  await page.locator('#deaths-view select.dt-player').selectOption(player);
  await settled(page, 0, player);
  const mine = await page.evaluate(() => window.ForgeViews.deaths.current().listed);
  const theirs = shown.listed.filter((x) => x.who === player).length;
  if (mine.length !== theirs || mine.some((x) => x.who !== player)) problems.push(`${label}${player}'s filter lists ${mine.length}, not ${theirs}`);
  await page.locator('#deaths-view select.dt-player').selectOption('');
  await settled(page, 0, '');
  r.filters = { first: first.length, player, theirs };
  await page.locator('#deaths-view').screenshot({ path: path.join(folder, 'deaths.png') });
  return { r, problems };
}

module.exports = { checkDeaths };
