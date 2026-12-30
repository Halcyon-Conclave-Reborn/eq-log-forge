// The Events tab's end-to-end checks (WebForge/wwwroot/events.js), run by forge.cjs on the merge page and by raidpages.cjs
// on a shared raid's page (from the stored events-N.json):
// - every fight's rows, unfiltered, must be the master log's lines over the fight's time, the same lines in the same order;
// - opening a fight at a moment ('forge:open' { tab: 'events', fight, at }) must show all its rows, few of them drawn (the
//   list is virtual), and mark the first row at or after that moment;
// - an actor and kind filter must show only that kind, and without pets only that actor; a text search must show exactly
//   the fight's lines holding the text; a time range from another view must show exactly the lines in it;
// - clicking a time must pick the 10 seconds either side ('forge:select-range'), and a name must open its breakdown;
// - hovering a spell must show what it does (from spells.js, or a stand-in when the page has none);
// - screenshots events-1280.png and events-1920.png.
//   const { r, problems } = await checkEvents(page, folder, masterLogBuffer)
const path = require('path');
const { showView } = require('./views.cjs');

const MONTHS = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

// The master log's lines as 'yyyy-MM-dd HH:mm:ss text', the way the page's ForgeViews.events.lines writes them.
function masterLines(buffer) {
  const out = [];
  for (const line of buffer.toString('utf8').split(/\r?\n/)) {
    const m = /^\[\w{3} (\w{3}) (\d\d) (\d\d:\d\d:\d\d) (\d{4})\] (.*)$/.exec(line);
    if (m) out.push(`${m[4]}-${MONTHS[m[1]]}-${m[2]} ${m[3]} ${m[5]}`);
  }
  return out;
}

const within = (lines, start, end) => lines.filter((l) => { const t = l.slice(0, 19); return t >= start && t <= end; });
const plus = (stamp, seconds) => new Date(Date.parse(`${stamp.replace(' ', 'T')}Z`) + seconds * 1000).toISOString().slice(0, 19).replace('T', ' ');

async function checkEvents(page, folder, master) {
  const problems = [];
  const r = {};
  const current = () => page.evaluate(() => window.ForgeViews.events.current());
  // Opens the tab with these settings and waits for the list to be filtered again.
  const open = async (params) => {
    const before = (await page.evaluate(() => window.ForgeViews.events?.current?.().drawn)) ?? 0;
    await showView(page, 'events', params);
    await page.waitForFunction((n) => { const c = window.ForgeViews.events.current(); return c.missing || c.drawn > n; }, before, { timeout: 300000 });
    return current();
  };
  const after = async (before, act) => {
    await act();
    await page.waitForFunction((n) => window.ForgeViews.events.current().drawn > n, before, { timeout: 60000 });
    await page.waitForTimeout(100);
    return current();
  };

  await page.locator('#events-view').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => window.ForgeViews.events.fights() || window.ForgeViews.events.current().missing, null, { timeout: 300000 });
  const fights = await page.evaluate(() => window.ForgeViews.events.fights());
  if (!fights?.length) {
    problems.push('the Events tab has no fights');
    return { r, problems };
  }

  // Every fight's rows against the master log's lines over its time.
  const lines = masterLines(master);
  r.masterLines = lines.length;
  r.fights = fights.length;
  r.rows = 0;
  let biggest = null;
  for (const f of fights) {
    const want = within(lines, f.start, f.end);
    const got = await page.evaluate((n) => window.ForgeViews.events.lines(n), f.number);
    if (!got) {
      problems.push(`fight ${f.number} has no events`);
      continue;
    }
    r.rows += got.length;
    if (got.length !== want.length || got.some((l, i) => l !== want[i])) {
      const i = got.findIndex((l, k) => l !== want[k]);
      problems.push(`fight ${f.number} lists ${got.length} lines, the master log has ${want.length} over ${f.start} – ${f.end}; ` +
        `first difference at ${i}: ${JSON.stringify(got[i])} vs ${JSON.stringify(want[i])}`);
    }
    if (!biggest || want.length > biggest.lines.length) biggest = { ...f, lines: want };
  }
  r.biggest = { number: biggest.number, lines: biggest.lines.length };

  // The biggest fight, from the middle: all of its rows, a few drawn, the first row at or after that moment marked.
  const middle = biggest.lines[Math.floor(biggest.lines.length / 2)];
  const at = middle.slice(0, 19);
  let c = await open({ fight: biggest.number, at });
  r.drawnRows = await page.locator('#events-view .ev-rows .ev-row').count();
  if (c.total !== biggest.lines.length) problems.push(`fight ${biggest.number} opened shows ${c.total} lines, not ${biggest.lines.length}`);
  if (biggest.lines.length > 400 && r.drawnRows > 200) problems.push(`${r.drawnRows} rows are drawn for ${c.total}: the list isn't virtual`);
  const first = biggest.lines.find((l) => l.slice(0, 19) >= at);
  const marked = page.locator('#events-view .ev-row.focus');
  if (!await marked.isVisible()) problems.push(`opening fight ${biggest.number} at ${at} marked no row`);
  else {
    const row = { time: await marked.getAttribute('data-time'), text: await marked.locator('.ev-text').innerText() };
    if (`${row.time} ${row.text}` !== first) problems.push(`opening at ${at} marked ${JSON.stringify(row)}, not ${JSON.stringify(first)}`);
  }

  // An actor's damage: only damage; without pets, only theirs.
  const actor = await page.evaluate(() => {
    const names = [...document.querySelectorAll('#events-view .ev-row[data-kind="damage"]')].map((x) => x.querySelectorAll('.ev-who')[0].querySelector('.ev-name'));
    return names.find(Boolean)?.textContent ?? null;
  });
  if (actor) {
    c = await open({ fight: biggest.number, actor, kind: 'damage' });
    r.actor = { total: c.total };
    if (!c.total) problems.push(`${actor}'s damage in fight ${biggest.number} shows no lines`);
    const kinds = await page.locator('#events-view .ev-rows .ev-row').evaluateAll((rows) => [...new Set(rows.map((x) => x.dataset.kind))]);
    if (kinds.some((k) => k !== 'damage')) problems.push(`filtering to damage shows ${kinds.join(', ')}`);
    if (await page.locator('#events-view select.ev-actor').inputValue() !== actor) problems.push(`the actor filter doesn't show ${actor}`);
    c = await after(c.drawn, () => page.locator('#events-view .ev-pets').uncheck());
    r.actor.withoutPets = c.total;
    const actors = await page.locator('#events-view .ev-rows .ev-row').evaluateAll((rows) =>
      [...new Set(rows.map((x) => x.querySelectorAll('.ev-who')[0].textContent.toLowerCase()))]);
    if (actors.some((a) => a !== actor.toLowerCase())) problems.push(`filtering to ${actor} without pets shows ${actors.join(', ')}`);
    if (c.total > r.actor.total) problems.push(`${actor} without pets has more lines (${c.total}) than with them (${r.actor.total})`);
    await page.locator('#events-view .ev-pets').check();
  } else problems.push(`fight ${biggest.number} shows no damage to filter by`);

  // A text search: exactly the fight's lines holding the text.
  c = await open({ fight: biggest.number });
  const word = middle.slice(20).split(/\s+/).filter((w) => /^[A-Za-z]{4,}$/.test(w)).sort((a, b) => b.length - a.length)[0] ?? 'hits';
  c = await after(c.drawn, () => page.locator('#events-view .ev-search').fill(word.toUpperCase()));
  const holding = biggest.lines.filter((l) => l.slice(20).toLowerCase().includes(word.toLowerCase())).length;
  r.search = { word, total: c.total, expected: holding };
  if (c.total !== holding) problems.push(`searching fight ${biggest.number} for "${word}" shows ${c.total} lines, not ${holding}`);

  // A range from another view: exactly the lines in it.
  c = await after(c.drawn, () => page.locator('#events-view .ev-search').fill(''));
  const end = plus(biggest.start, 30);
  c = await after(c.drawn, () => page.evaluate(({ start, end }) => document.dispatchEvent(new CustomEvent('forge:select-range',
    { detail: { start, end, source: 'e2e' } })), { start: biggest.start, end }));
  const inRange = within(lines, biggest.start, end).length;
  r.range = { start: biggest.start, end, total: c.total, expected: inRange };
  if (c.total !== inRange) problems.push(`the range ${biggest.start} – ${end} shows ${c.total} lines, not ${inRange}`);

  // Clicking a time picks 10 seconds either side; clicking a name opens the breakdown.
  c = await open({ fight: biggest.number, at });
  // The marked row, in view (the first rows drawn are above it, and scrolling to them would draw others).
  const row = page.locator('#events-view .ev-rows .ev-row.focus');
  const time = await row.getAttribute('data-time');
  await page.evaluate(() => {
    window.__eventsPick = null;
    document.addEventListener('forge:select-range', (e) => { window.__eventsPick = window.__eventsPick ?? e.detail; }, { once: true });
  });
  await row.locator('.ev-at').click();
  r.timePick = await page.evaluate(() => window.__eventsPick);
  const wantPick = { start: plus(time, -10), end: plus(time, 10), source: 'events' };
  if (JSON.stringify(r.timePick) !== JSON.stringify(wantPick)) problems.push(`clicking ${time} sent ${JSON.stringify(r.timePick)}, not ${JSON.stringify(wantPick)}`);
  const name = page.locator('#events-view .ev-rows .ev-row.focus .ev-name').first();
  if (await name.count()) {
    const who = await name.innerText();
    await name.click();
    const dialog = page.locator('dialog.bd-dialog');
    r.breakdownOpened = await dialog.waitFor({ state: 'visible', timeout: 120000 }).then(() => true, () => false);
    if (!r.breakdownOpened) problems.push(`clicking ${who} opened no breakdown`);
    else {
      const shown = await page.waitForFunction(() => document.querySelector('dialog.bd-dialog .bd[data-actor]')?.dataset.actor, null,
        { timeout: 120000 }).then((h) => h.jsonValue(), () => null);
      r.breakdownOf = shown;
      if (shown?.toLowerCase() !== who.toLowerCase()) problems.push(`clicking ${who} opened ${shown ?? 'no one'}'s breakdown`);
      await page.locator('dialog.bd-dialog .bd-dialog-top .close').click();
      await dialog.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => problems.push('the breakdown didn\'t close'));
    }
  }

  // Screenshots, at two widths.
  const size = page.viewportSize();
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 1080 });
    await open({ fight: biggest.number, at });
    await page.locator('#events-view').scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.locator('#events-view').screenshot({ path: path.join(folder, `events-${width}.png`) });
  }
  if (size) await page.setViewportSize(size);

  // A spell's hover says what it does, from the spell catalog (spells.js; a stand-in here), when it has one.
  const real = await page.evaluate(() => Boolean(window.ForgeSpells));
  if (!real) await page.evaluate(() => { window.ForgeSpells = { describe: async (name) => ({ name, description: 'e2e: what it does' }) }; });
  await open({ fight: biggest.number, kind: 'heal' });
  const spell = page.locator('#events-view .ev-rows .ev-spell:not(:empty)').first();
  if (await spell.count()) {
    const name = await spell.innerText();
    await spell.hover();
    const tip = await page.waitForFunction((n) => {
      const t = document.querySelector('#events-view .ev-rows .ev-spell:not(:empty)')?.title;
      return t && t !== n ? t : null;
    }, name, { timeout: 10000 }).then((h) => h.jsonValue(), () => null);
    r.spellTip = tip;
    if (!real && !tip?.includes('e2e: what it does')) problems.push(`hovering ${name} didn't show what it does`);
  }
  if (!real) await page.evaluate(() => { delete window.ForgeSpells; });
  return { r, problems };
}

module.exports = { checkEvents, masterLines };
