// The player breakdowns' end-to-end checks (WebForge/wwwroot/breakdown.js), run by segments.cjs and so by forge.cjs (the
// merge page) and raidpages.cjs (a shared raid page):
// - for every pick segments.cjs makes, every actor's damage done, damage taken and healing in the Summary
//   (ForgeViews.segments.current()) must equal, exactly, the sum of their breakdown's ability rows over the same pick, and
//   the deaths must be the same;
// - over each whole fight, the ability rows must add up to every actor's row in the Fights view's detail of that fight;
// - clicking a Summary row must open the breakdown for that actor with the row's amount as its total, clicking a death
//   must open the Deaths tab at it (its recap when it has no timeline), and an owner's breakdown must have their pets'
//   rows in its table, each labelled with the pet (pets.js, pets folded in), or list them apart (shown separately).
// Screenshots: breakdown-dealt.png, breakdown-healing.png, breakdown-taken.png, breakdown-pets.png (folded in),
// breakdown-pets-apart.png, breakdown-death.png and breakdown-mob.png (the second mob picked alone).
const path = require('path');
const { showView } = require('./views.cjs');

const METRICS = ['dealt', 'taken', 'healing'];

// The Summary's sums against the breakdown's, for the current pick (all in the page; only the differences come back).
async function checkPick(page, label) {
  const found = await page.evaluate(async (METRICS) => {
    const out = [];
    const pick = window.ForgeViews.segments.breakdown();
    const summary = window.ForgeViews.segments.current();
    if (!pick || !summary) return ['nothing picked'];
    const mine = await window.ForgeViews.breakdown.sums(pick);
    if (!mine) return ['no breakdowns'];
    for (const metric of METRICS) {
      const rows = new Map(summary[metric].map((r) => [r.actor.toLowerCase(), r.union]));
      for (const [who, union] of rows) {
        const got = mine.actors[who]?.[metric] ?? 0;
        if (got !== union) { out.push(`${metric} of ${who}: the breakdown adds up to ${got}, the Summary ${union}`); break; }
      }
      for (const [who, a] of Object.entries(mine.actors)) {
        if (a[metric] && !rows.has(who)) { out.push(`${metric} of ${who}: ${a[metric]} in the breakdown, none in the Summary`); break; }
      }
    }
    const deaths = (list) => list.map((d) => (d.dead ?? d.who).toLowerCase()).join('|');
    if (deaths(mine.deaths) !== deaths(summary.deaths)) out.push(`deaths ${mine.deaths.length}, the Summary ${summary.deaths.length}`);
    return out;
  }, METRICS);
  return found.map((p) => `${label}: breakdown: ${p}`);
}

// Over each whole fight, the ability rows against the Fights view's detail.
async function checkFights(page) {
  return page.evaluate(async (METRICS) => {
    const out = [];
    const seg = window.ForgeViews.segments.data();
    const { call, key } = window.ForgeViews.segments.breakdown();
    let actors = 0, rows = 0, bytes = 0, largest = 0, recaps = 0, events = 0;
    for (const f of seg.fights) {
      const data = await call('breakdown', { number: f.number });
      const size = JSON.stringify(data).length;
      bytes += size;
      largest = Math.max(largest, size);
      rows += data.damage.length + data.healing.length;
      for (const d of data.deaths) {
        if (d.events.length) recaps++;
        events += d.events.length;
        const before = d.events.map((e) => e[0]);
        if (before.some((s, i) => s < 0 || s > 10 || i && s > before[i - 1])) out.push(`fight ${f.number}: a recap isn't the last 10 seconds, oldest first`);
        if (d.blow && (d.blow[1] !== 0 || d.blow[0] > 10)) out.push(`fight ${f.number}: a killing blow isn't a hit of the last 10 seconds`);
      }
      const mine = await window.ForgeViews.breakdown.sums({ call, key, fights: [f.number] });
      const detail = await call('fight', { start: f.start, end: f.end });
      for (const metric of METRICS) {
        const want = new Map((detail.metrics.find((m) => m.key === metric)?.rows ?? []).map((r) => [r.actor.toLowerCase(), r.union]));
        const got = Object.entries(mine.actors).filter(([, a]) => a[metric]);
        if (got.length !== [...want.values()].filter(Boolean).length) {
          out.push(`fight ${f.number}: ${metric} has ${got.length} actors in the breakdown, ${want.size} in Fights`);
        }
        for (const [who, a] of got) {
          if (want.get(who) !== a[metric]) { out.push(`fight ${f.number}: ${metric} of ${who} adds up to ${a[metric]}, Fights says ${want.get(who)}`); break; }
        }
        actors += got.length;
      }
      if (out.length > 20) break;
    }
    return { problems: out, r: { fights: seg.fights.length, actorRows: actors, abilityRows: rows, bytes, largest, recaps, events } };
  }, METRICS);
}

// Opens the actor's breakdown from a Summary row and checks its total; returns the row's actor or null. A folded pet's
// own rows under its owner's (pets.js) aren't counted.
async function clickRow(page, metric, problems, label, row = 0) {
  await showView(page, 'summary');
  const tr = page.locator(`.seg-panel[data-metric="${metric}"] tbody tr[data-actor]`).nth(row);
  if (!await tr.count()) return null;
  const actor = await tr.getAttribute('data-actor');
  const amount = Number(await tr.getAttribute('data-amount'));
  await tr.locator('button.bd-link').click();
  const tab = page.locator(`dialog.bd-dialog[open] .bd-tab.on[data-tab="${metric}"]`);
  if (!await tab.waitFor({ timeout: 60000 }).then(() => true, () => false)) {
    problems.push(`${label}: clicking ${metric} of ${actor} didn't open its breakdown`);
    return null;
  }
  const total = Number(await tab.getAttribute('data-total'));
  if (total !== amount) problems.push(`${label}: ${metric} of ${actor} is ${amount} in the Summary, ${total} in its breakdown`);
  const shown = await page.locator('dialog.bd-dialog .bd').getAttribute('data-actor');
  if (shown.toLowerCase() !== (actor === '(no name)' ? '' : actor.toLowerCase())) problems.push(`${label}: clicking ${actor} opened ${shown}`);
  // The first table's rows add up to the total when they all fit.
  const table = page.locator('dialog.bd-dialog .bd-table').first();
  const amounts = await table.locator(':scope > tbody > tr:not(.bd-sub)').evaluateAll((rows) => rows.map((r) => Number(r.dataset.amount)));
  if (total && !amounts.length) problems.push(`${label}: ${actor}'s ${metric} breakdown has no rows`);
  if (amounts.length && !await page.locator('dialog.bd-dialog .bd-body > button.more').count()) {
    const sum = amounts.reduce((n, a) => n + a, 0);
    if (sum !== total) problems.push(`${label}: ${actor}'s ${metric} rows add up to ${sum}, not ${total}`);
  }
  return actor;
}

const close = (page) => page.locator('dialog.bd-dialog .bd-dialog-top .close').click();

// The click-throughs on the current pick (everything): a row of each panel, an owner's pets and a death.
async function checkClicks(page, folder) {
  const problems = [];
  const r = { opened: [] };
  for (const metric of METRICS) {
    const actor = await clickRow(page, metric, problems, 'everything');
    if (!actor) continue;
    r.opened.push(metric);
    if (metric === 'taken') {
      // By source, with the top source opened onto its abilities.
      const toggle = page.locator('dialog.bd-dialog .bd-table button.bd-toggle').first();
      if (!await toggle.click({ timeout: 10000 }).then(() => true, () => false)) problems.push('everything: no damage source to open');
      else if (!await page.locator('dialog.bd-dialog tr.bd-sub').count()) problems.push('everything: a damage source didn\'t open onto its abilities');
    }
    await page.locator('dialog.bd-dialog').screenshot({ path: path.join(folder, `breakdown-${metric}.png`) });
    await close(page);
  }
  // An owner whose pet did damage. Its pets folded in (pets.js, the default), the pets' abilities are in the owner's
  // table, each labelled with the pet's name, and the header names them; shown separately (or on a raid page that
  // doesn't name the owners), the pets are listed apart, each labelled with its owner.
  const known = await page.evaluate(() => !!window.ForgeViews.pets?.known());
  const was = known ? await page.evaluate(() => window.ForgeViews.pets.separate()) : null;
  r.pets = {};
  for (const mode of known ? ['folded', 'separate'] : ['apart']) {
    if (known) await page.evaluate((s) => window.ForgeViews.pets.set({ separate: s }), mode === 'separate');
    const owner = await page.evaluate(async () => {
      const P = window.ForgeViews.pets;
      const mine = await window.ForgeViews.breakdown.sums(window.ForgeViews.segments.breakdown());
      const rows = [...document.querySelectorAll('.seg-panel[data-metric="dealt"] tbody tr[data-actor]')].map((tr) => tr.dataset.actor);
      const petsOf = (o) => P?.known() ? P.petsOf(o).map((p) => p.toLowerCase())
        : Object.entries(mine.owners).filter(([, x]) => x.toLowerCase() === o.toLowerCase()).map(([pet]) => pet);
      const row = rows.findIndex((a) => petsOf(a).some((p) => mine.actors[p]?.dealt));
      return row < 0 ? null : { row, pets: petsOf(rows[row]).filter((p) => mine.actors[p]?.dealt).sort() };
    });
    if (!owner) continue;
    const label = `everything (pets ${mode})`;
    const actor = await clickRow(page, 'dealt', problems, label, owner.row);
    if (!actor) continue;
    if (mode === 'folded') {
      const more = page.locator('dialog.bd-dialog .bd-body > button.more').first();
      if (await more.count()) await more.click();
      const got = await page.evaluate(() => {
        const table = document.querySelector('dialog.bd-dialog .bd-table');
        const rows = [...table?.querySelectorAll(':scope > tbody > tr.pet[data-pet]') ?? []];
        return { apart: document.querySelectorAll('dialog.bd-dialog .bd-pet').length,
          labelled: [...new Set(rows.map((tr) => tr.dataset.pet.toLowerCase()))].sort(),
          tagged: rows.filter((tr) => tr.querySelector('.bd-pet-tag')?.textContent === tr.dataset.pet).length, rows: rows.length,
          with: document.querySelector('dialog.bd-dialog .bd-head .bd-with')?.textContent ?? '' };
      });
      r.pets[mode] = { owner: actor, pets: got.labelled, rows: got.rows };
      if (got.apart) problems.push(`${label}: ${actor}'s breakdown lists ${got.apart} pets apart`);
      if (JSON.stringify(got.labelled) !== JSON.stringify(owner.pets)) {
        problems.push(`${label}: ${actor}'s breakdown has rows of ${got.labelled.join(', ') || 'no pet'}, their pets ${owner.pets.join(', ')}`);
      }
      if (got.tagged !== got.rows) problems.push(`${label}: ${got.rows - got.tagged} of ${actor}'s pets' rows aren't labelled with the pet`);
      if (!got.with.startsWith('With ')) problems.push(`${label}: ${actor}'s breakdown header says "${got.with}"`);
      await page.locator('dialog.bd-dialog').screenshot({ path: path.join(folder, 'breakdown-pets.png') });
    } else {
      const pets = await page.locator('dialog.bd-dialog .bd-pet').count();
      r.pets[mode] = { owner: actor, pets };
      if (pets !== owner.pets.length) problems.push(`${label}: ${actor}'s breakdown lists ${pets} pets, not ${owner.pets.length}`);
      const of = await page.locator('dialog.bd-dialog .bd-pet .bd-pet-of').first().textContent().catch(() => '');
      if (of !== `Pet of ${actor}`) problems.push(`${label}: ${actor}'s pet is labelled "${of}"`);
      await page.locator('dialog.bd-dialog').screenshot({ path: path.join(folder, mode === 'apart' ? 'breakdown-pets.png' : 'breakdown-pets-apart.png') });
    }
    await close(page);
  }
  if (known) await page.evaluate((s) => window.ForgeViews.pets.set({ separate: s }), was);
  // A death: the Deaths tab opens at it (deaths.js), or its recap when there's no timeline for it.
  await showView(page, 'summary');
  const death = page.locator('.seg-panel[data-metric="deaths"] tbody tr').first();
  if (await death.count()) {
    const actor = await death.getAttribute('data-actor');
    const timeline = await page.evaluate(async (actor) => {
      const { call } = window.ForgeViews.segments.breakdown();
      for (const p of window.ForgeViews.segments.picks() ?? []) {
        const fight = await call('deaths', { number: p.fight });
        const d = fight?.deaths[p.index];
        if (d && fight.names[d.who].toLowerCase() === actor.toLowerCase()) return { has: d.ours, key: `${p.fight}/${p.index}` };
      }
      return null;
    }, actor);
    await death.locator('button.bd-link').click();
    if (timeline?.has) {
      const open = page.locator(`#deaths-view .dt-detail[data-death="${timeline.key}"]`);
      if (!await open.waitFor({ timeout: 60000 }).then(() => true, () => false)) problems.push(`everything: ${actor}'s death didn't open the Deaths tab at it`);
      else {
        const head = await open.locator('h3').textContent();
        r.death = { opened: 'deaths', head };
        if (!head.toLowerCase().startsWith(`${actor.toLowerCase()} died`)) problems.push(`everything: ${actor}'s death opened "${head}"`);
        if (await page.locator('dialog.bd-dialog[open]').count()) problems.push(`everything: ${actor}'s death left a breakdown open`);
      }
      return { r, problems };
    }
    const open = page.locator('dialog.bd-dialog[open] .bd-death.open');
    if (!await open.waitFor({ timeout: 60000 }).then(() => true, () => false)) problems.push(`everything: ${actor}'s death didn't open its recap`);
    else {
      r.death = { events: await open.locator('.bd-events tbody tr').count(), blow: (await open.locator('.blow').textContent()).startsWith('Killing blow') };
      const tab = await page.locator('dialog.bd-dialog .bd-tab.on').getAttribute('data-tab');
      if (tab !== 'deaths') problems.push(`everything: a death opened the ${tab} tab`);
      await page.locator('dialog.bd-dialog').screenshot({ path: path.join(folder, 'breakdown-death.png') });
    }
    await close(page);
  }
  return { r, problems };
}

// The second mob picked alone: the breakdown covers that mob only and still matches its Summary row.
async function checkMob(page, folder, label) {
  const problems = [];
  const actor = await clickRow(page, 'dealt', problems, label);
  if (actor) {
    const scope = await page.locator('dialog.bd-dialog .bd-scope').textContent();
    if (!scope.includes('only the picked mobs')) problems.push(`${label}: the breakdown says "${scope}"`);
    await page.locator('dialog.bd-dialog').screenshot({ path: path.join(folder, 'breakdown-mob.png') });
    await close(page);
  }
  return problems;
}

module.exports = { checkPick, checkFights, checkClicks, checkMob };
