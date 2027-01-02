// End-to-end checks of pets with their owners (pets.js) and of shortened zone names (zones.js), for forge.cjs and
// raidpages.cjs.
// By default each pet is counted in its owner's row, as Warcraft Logs does. The Summary's Damage Done, Healing and
// Damage Taken bars and the tables of those tabs must each hold exactly the segments' rows once each pet's amount is in
// its owner's (the owners the segments name, followed to a raider; pets.js must name the same ones), each owner's row
// opening onto its pets' rows with their own amounts, largest first. The totals must be exactly what they are with the
// pets apart. An owner's breakdown must count their pets' amounts, each pet's rows labelled with its name, and a pet's
// row must open the pet's own breakdown, "Pet of" its owner. "Show pets separately" must give every pet its own row
// again, still naming its owner (data-owner), in every view at once and in the address (pets=separate), through Back and
// Forward.
// Pets' deaths must be left out of the Deaths badge, the Summary's card and panel, the Deaths tab and the graph's marks,
// all alike, until "Show pet deaths" (petDeaths=shown) counts them everywhere. A raid page must open a fresh page with
// both settings from its address, and a raid page built before owners were named (checkOldPets) must show every pet
// apart and every death, with no switches.
// Zone names: a neighborhood's address ("Sunrise Village, 12 Lantern Way, Palatial Guild Hall") shows as its building
// ("Guild Hall" for any guild hall) in the fight list, Encounters and the Logs tab's zone lines, in full on hover.
// A raider's own case (checkPetsPrivate) is Tools/local-data/pets.json beside CONFIG, skipped without it: { name, files,
// reference, start, end, expect: { owners: { <pet>: <owner> }, hits: { <pet>: <a mob it hit> }, zone: <a zone's full
// name> } }, merged on the merge page. Each pet must be its owner's, in the owner's row and breakdown (by target,
// "with <pet>" on the mob), and the zone must show shortened, in full on hover, also on the fight bar with a fight there
// picked; then every check above.
// Screenshots: pets-summary.png, pets-apart.png, pets-meter.png, pets-deaths.png, pets-old.png (a raid page built before
// owners were named), and the private case's pets-1280.png and pets-1920.png.
const fs = require('fs');
const path = require('path');
const { showView, showPicker } = require('./views.cjs');

const METRICS = [
  { key: 'dealt', tab: 'damageDone', name: 'Damage Done' },
  { key: 'healing', tab: 'healing', name: 'Healing' },
  { key: 'taken', tab: 'damageTaken', name: 'Damage Taken' }
];
const DEFAULTS = { separate: false, deaths: false };
const APART = { separate: true, deaths: false };
const SHOWN = { separate: false, deaths: true };
const lower = (name) => (name ?? '').toLowerCase();
const total = (rows) => rows.reduce((n, x) => n + x.amount, 0);
// The first number in a text ("1,234 · 56 DPS" -> 1234).
const first = (text) => {
  const m = /\d[\d,]*/.exec(String(text ?? ''));
  return m ? Number(m[0].replace(/,/g, '')) : null;
};
const few = (list, n = 5) => `${list.slice(0, n).join('; ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;
const ready = (page) => page.waitForFunction(() => window.ForgeViews?.segments?.ready?.() === true, null, { timeout: 120000 })
  .then(() => true, () => false);
// A neighborhood's address, anywhere in a text.
const ADDRESS = /[^,]+, \d+[^,]*, [^,]+/;

// Two lists of rows ({ name, amount }) as the same rows in any order, else what's missing and what isn't expected.
function differ(got, want) {
  const key = (x) => `${x.name} ${x.amount}`;
  const extra = got.map(key);
  const missing = [];
  for (const k of want.map(key)) {
    const i = extra.indexOf(k);
    if (i >= 0) extra.splice(i, 1);
    else missing.push(k);
  }
  if (!missing.length && !extra.length) return null;
  return [missing.length ? `missing ${few(missing)}` : null, extra.length ? `not expected ${few(extra)}` : null].filter(Boolean).join(', ');
}

// What the rows must be, from the segments themselves: every player and pet with some of the metric over the pick (the
// Summary leaves out the picker's mobs, the tables any name fought as a mob), each pet's owner (the segments' pairs
// followed to a raider; a name fought as a mob is no one's pet or owner), the rows with each pet's in its owner's (its
// pets largest first) and the total.
async function expected(page, metric, where) {
  return page.evaluate(([metric, where]) => {
    const S = window.ForgeViews.segments;
    const seg = S.data(), now = S.current();
    const lower = (name) => (name ?? '').toLowerCase();
    const mobs = S.mobs(), mobActors = S.mobActors() ?? new Set();
    const keep = where === 'summary' ? (a) => a.union > 0 && !mobActors.has(a.actor)
      : (a) => a.union > 0 && !!a.actor && !mobs.has(lower(a.actor));
    const direct = new Map();
    for (const [p, o] of Array.isArray(seg.pets) ? seg.pets : []) {
      const pet = seg.actors[p], owner = seg.actors[o];
      if (!pet || !owner || lower(pet) === lower(owner) || mobs.has(lower(pet)) || mobs.has(lower(owner))) continue;
      direct.set(lower(pet), owner);
    }
    const owners = {};
    for (const [pet, owner] of direct) {
      let at = owner;
      for (let hops = 0; direct.has(lower(at)) && hops < 4; hops++) at = direct.get(lower(at));
      if (lower(at) !== pet && !direct.has(lower(at))) owners[pet] = at;
    }
    const raw = now[metric].filter(keep).map((a) => ({ name: a.actor || '(no name)', amount: a.union, owner: owners[lower(a.actor)] ?? null }));
    const folded = [], byName = new Map();
    for (const x of raw.filter((x) => !x.owner)) {
      const row = { name: x.name, amount: x.amount, own: x.amount, pets: [] };
      folded.push(row);
      if (!byName.has(lower(x.name))) byName.set(lower(x.name), row);
    }
    for (const x of raw.filter((x) => x.owner)) {
      let row = byName.get(lower(x.owner));
      if (!row) {
        row = { name: x.owner, amount: 0, own: 0, pets: [] };
        folded.push(row);
        byName.set(lower(x.owner), row);
      }
      row.amount += x.amount;
      row.pets.push({ name: x.name, amount: x.amount });
    }
    for (const row of folded) row.pets.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    return { raw, folded, owners, total: raw.reduce((n, x) => n + x.amount, 0) };
  }, [metric, where]);
}

// The settings (pets.js), every switch on the page, and the address.
async function settings(page) {
  return page.evaluate(() => {
    const P = window.ForgeViews.pets;
    const q = new URLSearchParams(location.search);
    return { separate: P.separate(), deaths: P.deaths(), pets: q.get('pets'), petDeaths: q.get('petDeaths'),
      boxes: [...document.querySelectorAll('input[data-pets]')].map((b) => ({ which: b.dataset.pets, checked: b.checked,
        hidden: !!b.closest('label')?.hidden, view: b.closest('[data-view], [data-views]')?.id ?? 'the page' })) };
  });
}

function settingProblems(s, want, when) {
  const problems = [];
  const say = (x) => `${x.separate ? 'pets apart' : 'pets in their owners\' rows'}, ${x.deaths ? 'their deaths shown' : 'their deaths left out'}`;
  if (s.separate !== want.separate || s.deaths !== want.deaths) problems.push(`${when} the settings are ${say(s)}, not ${say(want)}`);
  for (const b of s.boxes) {
    if (b.checked !== want[b.which]) problems.push(`${when} the ${b.which} switch in ${b.view} is ${b.checked ? 'ticked' : 'unticked'}`);
    if (b.hidden) problems.push(`${when} the ${b.which} switch in ${b.view} is hidden`);
  }
  for (const [key, value] of [['pets', want.separate ? 'separate' : null], ['petDeaths', want.deaths ? 'shown' : null]]) {
    if (s[key] !== value) problems.push(`${when} the address has ${key}=${s[key] ?? '(none)'}, not ${value ?? 'none'}`);
  }
  return problems;
}

// Clicks as a reader does; false when it can't be clicked.
const click = (locator) => locator.click({ timeout: 15000 }).then(() => true, () => false);

// Changes a setting with one of its switches, and waits for it to take.
async function tick(page, selector, which, on) {
  if (!await click(page.locator(selector).first())) return false;
  return page.waitForFunction(([which, on]) => window.ForgeViews.pets[which]() === on, [which, on], { timeout: 10000 })
    .then(() => true, () => false);
}

// The Summary's owners' rows all closed, as a reader finds them.
const closeOwners = (page) => page.evaluate(() => {
  for (let i = 0; i < 1000; i++) {
    const toggle = document.querySelector('#summary-view .seg-pet-toggle[aria-expanded="true"]');
    if (!toggle) break;
    toggle.click();
  }
});

// The Summary's panel for a metric with every row shown and, with open, every owner's row opened onto its pets: its
// rows, the pets' rows (with the row they're under), its total, its card's full figure and the Summary's note.
async function summaryPanel(page, metric, open) {
  await showView(page, 'summary');
  return page.evaluate(([metric, open]) => {
    const panel = () => document.querySelector(`#summary-view .seg-panel[data-metric="${metric}"]`);
    panel()?.querySelector(':scope > button.more')?.click();
    for (let i = 0; open && i < 1000; i++) {
      const toggle = panel()?.querySelector('.seg-pet-toggle[aria-expanded="false"]');
      if (!toggle) break;
      toggle.click();
    }
    const p = panel();
    if (!p) return null;
    const rows = [], subs = [];
    let under = null;
    for (const tr of p.querySelectorAll('tbody tr')) {
      if (tr.classList.contains('seg-pet')) {
        subs.push({ name: tr.dataset.pet, owner: tr.dataset.owner ?? null, amount: Number(tr.dataset.amount), under });
        continue;
      }
      under = tr.dataset.actor;
      rows.push({ name: tr.dataset.actor, amount: Number(tr.dataset.amount), pets: Number(tr.dataset.pets ?? 0),
        owner: tr.dataset.owner ?? null, toggle: tr.querySelector('.seg-pet-toggle')?.getAttribute('aria-expanded') ?? null });
    }
    return { rows, subs, total: p.querySelector('.seg-panel-total')?.textContent ?? '',
      card: document.querySelector(`#summary-view .seg-overview [data-stat="${metric}"]`)?.title ?? null,
      note: document.querySelector('#summary-view .seg-note')?.textContent ?? '' };
  }, [metric, open]);
}

// A table tab (meters.js) as drawn: its rows, the pets' rows under the open one, its total and its switch.
async function readMeter(page, tab) {
  return page.evaluate((tab) => {
    const root = document.getElementById(`${tab}-view`);
    const table = root.querySelector(`table.meter-table[data-meter="${tab}"]`);
    const rows = [], subs = [];
    let under = null;
    for (const tr of table?.tBodies[0]?.rows ?? []) {
      if (tr.classList.contains('meter-row')) {
        under = tr.dataset.name;
        const w = tr.querySelector('.meter-with');
        rows.push({ name: tr.dataset.name, amount: Number(tr.dataset.amount), owner: tr.dataset.owner ?? null,
          pets: Number(tr.dataset.pets ?? 0), open: tr.classList.contains('open'), with: w?.textContent ?? null,
          withTitle: w?.title ?? null, of: tr.querySelector('.meter-pet-of')?.textContent ?? null });
      } else if (tr.classList.contains('meter-pet')) {
        subs.push({ name: tr.dataset.name, amount: Number(tr.dataset.amount), owner: tr.dataset.owner ?? null, under,
          tag: tr.querySelector('.meter-pet-tag')?.textContent ?? null, open: tr.classList.contains('open') });
      }
    }
    const box = root.querySelector('.meter-head input[data-pets="separate"]');
    return { rows, subs, total: root.querySelector('.meter-total')?.textContent ?? '',
      box: box ? { checked: box.checked, hidden: !!box.closest('label')?.hidden } : null };
  }, tab);
}

// The table tab by player with no row open, the mobs left out and every row shown.
async function meterRows(page, tab) {
  await showView(page, tab);
  await page.waitForSelector(`#${tab}-view table.meter-table[data-meter], #${tab}-view .seg-empty`, { timeout: 120000 }).catch(() => {});
  await page.evaluate((tab) => {
    const root = document.getElementById(`${tab}-view`);
    const mobs = root.querySelector('.meter-mobs input');
    if (mobs?.checked) mobs.click();
    root.querySelector('.meter-body > button.more')?.click();
  }, tab);
  return readMeter(page, tab);
}

// Rows with each pet in its owner's: the segments' rows so folded, no pet on its own, each owner's row counting its pets
// (data-pets), the opened owners' pets' rows under them with their own amounts (the largest first), the largest row
// first, and the same total as with the pets apart.
function foldedProblems(want, got, where, opened) {
  if (!got) return [`${where} isn't there`];
  const problems = [];
  const d = differ(got.rows, want.folded);
  if (d) problems.push(`${where}: the rows aren't the segments' with each pet in its owner's: ${d}`);
  const byName = new Map(want.folded.map((x) => [lower(x.name), x]));
  for (const row of got.rows) {
    const owner = want.owners[lower(row.name)];
    if (owner) problems.push(`${where}: ${row.name}, ${owner}'s pet, has a row of its own`);
    if (row.owner) problems.push(`${where}: ${row.name}'s row names an owner, ${row.owner}`);
    const w = byName.get(lower(row.name));
    if (w && row.pets !== w.pets.length) problems.push(`${where}: ${row.name}'s row counts ${row.pets} pets, not ${w.pets.length}`);
  }
  const drop = got.rows.findIndex((row, i) => i > 0 && row.amount > got.rows[i - 1].amount);
  if (drop > 0) problems.push(`${where}: ${got.rows[drop].name} (${got.rows[drop].amount}) is under ${got.rows[drop - 1].name} (${got.rows[drop - 1].amount})`);
  for (const name of opened) {
    const pets = byName.get(lower(name))?.pets ?? [];
    const subs = got.subs.filter((s) => s.under === name);
    const e = differ(subs, pets);
    if (e) problems.push(`${where}: the pets' rows under ${name}'s: ${e}`);
    else if (subs.map((s) => s.name).join('\n') !== pets.map((p) => p.name).join('\n')) {
      problems.push(`${where}: the pets under ${name}'s row are in the order ${subs.map((s) => s.name).join(', ')}`);
    }
    for (const s of subs) if (s.owner !== name) problems.push(`${where}: ${s.name}'s row under ${name}'s names ${s.owner ?? 'no one'} its owner`);
  }
  const strays = got.subs.filter((s) => !opened.includes(s.under));
  if (strays.length) problems.push(`${where}: pets' rows under unopened rows: ${few(strays.map((s) => `${s.name} under ${s.under}`))}`);
  if (total(got.rows) !== want.total) problems.push(`${where}: the rows add up to ${total(got.rows)}, the segments' to ${want.total}`);
  return problems;
}

// Rows with the pets apart: the segments' own rows, each pet's naming its owner (data-owner), no pets folded in.
function apartProblems(want, got, where) {
  if (!got) return [`${where} isn't there`];
  const problems = [];
  const d = differ(got.rows, want.raw);
  if (d) problems.push(`${where}: with the pets apart the rows aren't the segments': ${d}`);
  for (const row of got.rows) {
    const owner = want.owners[lower(row.name)] ?? null;
    if (row.owner !== owner) problems.push(`${where}: ${row.name}'s row names ${row.owner ?? 'no one'} its owner, not ${owner ?? 'no one'}`);
    if (row.pets) problems.push(`${where}: ${row.name}'s row counts ${row.pets} pets with the pets apart`);
  }
  if (got.subs.length) problems.push(`${where}: pets' rows under owners' with the pets apart: ${few(got.subs.map((s) => s.name))}`);
  if (total(got.rows) !== want.total) problems.push(`${where}: the rows add up to ${total(got.rows)}, the segments' to ${want.total}`);
  return problems;
}

// The Summary's panel total and card figure: the segments' total.
function totalProblems(want, got, where) {
  if (!got) return [];
  const problems = [];
  if (first(got.total) !== want.total) problems.push(`${where}'s total says ${got.total}, not ${want.total}`);
  if (first(got.card) !== want.total) problems.push(`${where}'s card says ${got.card}, not ${want.total}`);
  return problems;
}

// Opens a row of a table tab (an owner's, or a pet's under it) and waits for its breakdown.
async function openRow(page, m, name, pet) {
  const row = page.locator(`#${m.tab}-view tr.${pet ? 'meter-pet' : 'meter-row'}[data-name=${JSON.stringify(name)}] button.meter-name`);
  if (!await click(row)) return false;
  return page.waitForFunction(([tab, actor, key]) => {
    const box = document.querySelector(`#${tab}-view tr.meter-detail .meter-breakdown`);
    return box?.dataset.actor === actor && !!box.querySelector(`.bd-tab[data-tab="${key}"]`);
  }, [m.tab, name, m.key], { timeout: 120000 }).then(() => true, () => false);
}

// The open row's breakdown (breakdown.js), every row shown: its figure for the metric, whose pet it is, the pets with
// it, its table's rows (each pet's with the pet's name) and any pets listed apart.
async function readBreakdown(page, m) {
  return page.evaluate(([tab, key]) => {
    const box = document.querySelector(`#${tab}-view tr.meter-detail .meter-breakdown`);
    if (!box) return null;
    for (let i = 0; i < 50; i++) {
      const more = box.querySelector('.bd-body > button.more');
      if (!more) break;
      more.click();
    }
    return { actor: box.dataset.actor, total: Number(box.querySelector(`.bd-tab[data-tab="${key}"]`)?.dataset.total),
      with: box.querySelector('.bd-head .bd-with')?.textContent ?? null,
      of: box.querySelector('.bd-head .bd-pet-of:not(.bd-with)')?.textContent ?? null,
      rows: [...box.querySelectorAll(`.bd-table[data-id="${key}"] tbody tr[data-amount]`)].map((tr) => ({ name: tr.dataset.name,
        amount: Number(tr.dataset.amount), pet: tr.dataset.pet ?? null, tag: tr.querySelector('.bd-pet-tag')?.textContent ?? null,
        marked: tr.classList.contains('pet') })),
      apart: [...box.querySelectorAll('.bd-pet[data-pet]')].map((x) => x.dataset.pet) };
  }, [m.tab, m.key]);
}

// An owner's row opened in a table: their pets' rows under it, and their breakdown counting the pets' amounts, each
// pet's rows labelled with its name; then their first pet's row, opening the pet's own breakdown, "Pet of" its owner.
async function ownerProblems(page, m, owner, shot) {
  const problems = [];
  const where = `${owner.name}'s row in ${m.name}`;
  await showView(page, m.tab);
  if (!await openRow(page, m, owner.name, false)) return [`${where} opened no breakdown`];
  const got = await readMeter(page, m.tab);
  const subs = got.subs.filter((s) => s.under === owner.name);
  const d = differ(subs, owner.pets);
  if (d) problems.push(`${where}, opened: its pets' rows: ${d}`);
  for (const s of subs) {
    if (s.owner !== owner.name) problems.push(`${where}, opened: ${s.name}'s row names ${s.owner ?? 'no one'} its owner`);
    if (s.tag !== 'pet') problems.push(`${where}, opened: ${s.name}'s row isn't tagged a pet`);
  }
  const bd = await readBreakdown(page, m);
  if (bd.total !== owner.amount) problems.push(`${where} says ${owner.amount}, the breakdown under it ${bd.total}`);
  const withs = (bd.with ?? '').replace(/^With /, '').split(', ');
  const missing = owner.pets.filter((p) => !withs.includes(p.name)).map((p) => p.name);
  if (missing.length) problems.push(`${owner.name}'s breakdown says "${bd.with ?? 'nothing'}", without ${missing.join(', ')}`);
  const label = (pet) => m.key === 'taken' ? `on ${pet}` : pet;
  for (const p of owner.pets) {
    const rows = bd.rows.filter((x) => x.pet === p.name);
    if (total(rows) !== p.amount) problems.push(`${owner.name}'s ${m.name} breakdown has ${total(rows)} of ${p.name}'s, not ${p.amount}`);
    const bad = rows.filter((x) => !x.marked || x.tag !== label(p.name));
    if (bad.length) problems.push(`${owner.name}'s breakdown has ${p.name}'s rows not labelled "${label(p.name)}": ${few(bad.map((x) => `${x.name} (${x.tag})`))}`);
  }
  const own = total(bd.rows.filter((x) => !x.pet));
  if (own !== owner.own) problems.push(`${owner.name}'s own rows in their ${m.name} breakdown add up to ${own}, not ${owner.own}`);
  if (bd.apart.length) problems.push(`${owner.name}'s breakdown lists pets apart: ${bd.apart.join(', ')}`);
  if (shot) await page.locator(`#${m.tab}-view`).screenshot({ path: shot });
  const pet = owner.pets[0];
  if (!await openRow(page, m, pet.name, true)) problems.push(`${pet.name}'s row under ${owner.name}'s opened no breakdown`);
  else {
    const mine = await readBreakdown(page, m);
    if (mine.of !== `Pet of ${owner.name}`) problems.push(`${pet.name}'s breakdown says "${mine.of ?? 'nothing'}", not "Pet of ${owner.name}"`);
    if (mine.total !== pet.amount) problems.push(`${pet.name}'s row says ${pet.amount}, its breakdown ${mine.total}`);
    const actor = await page.evaluate(() => new URLSearchParams(location.search).get('actor'));
    if (actor !== pet.name) problems.push(`with ${pet.name}'s breakdown open the address says actor=${actor}`);
    const open = await readMeter(page, m.tab);
    if (!open.subs.some((s) => s.name === pet.name && s.open && s.under === owner.name)) problems.push(`${pet.name}'s row isn't open under ${owner.name}'s`);
  }
  await showView(page, m.tab);
  return problems;
}

// The deaths as counted everywhere, against the segments' own: the raid's (ours), less the pets' unless they're shown.
async function deathProblems(page, shown, when) {
  const problems = [];
  await showView(page, 'summary');
  const s = await page.evaluate(() => {
    const S = window.ForgeViews.segments, P = window.ForgeViews.pets;
    const panel = () => document.querySelector('#summary-view .seg-panel[data-metric="deaths"]');
    panel()?.querySelector(':scope > button.more')?.click();
    const p = panel();
    const card = document.querySelector('#summary-view .seg-overview [data-stat="deaths"]');
    const badge = document.querySelector('#tab-deaths .report-count');
    const ours = S.current().deaths.filter((d) => d.ours);
    return { badge: badge && !badge.hidden ? badge.textContent : null, stats: S.stats().deaths,
      card: card?.querySelector('.v')?.textContent ?? null, sub: card?.querySelector('.s')?.textContent ?? null,
      panel: p?.querySelector('.seg-panel-total')?.textContent ?? null,
      rows: p ? [...p.querySelectorAll('tbody tr[data-actor]')].map((tr) => ({ name: tr.dataset.actor, pet: tr.hasAttribute('data-pet'),
        owner: tr.dataset.owner ?? null })) : [],
      ours: ours.length, pets: ours.filter((d) => d.pet).map((d) => ({ name: d.dead, owner: P.ownerOf(d.dead) })) };
  });
  const want = shown ? s.ours : s.ours - s.pets.length;
  const r = { deaths: want, ours: s.ours, pets: s.pets.length };
  if (first(s.badge) !== want) problems.push(`${when} the Deaths badge says ${s.badge ?? 'nothing'}, not ${want}`);
  if (s.stats !== want) problems.push(`${when} the report counts ${s.stats} deaths, not ${want}`);
  if (first(s.card) !== want) problems.push(`${when} the Summary's Deaths card says ${s.card}, not ${want}`);
  const sub = shown ? 'players and pets' : 'players, no pets';
  if (s.sub !== sub) problems.push(`${when} the Summary's Deaths card says "${s.sub}", not "${sub}"`);
  if (first(s.panel) !== want) problems.push(`${when} the Summary's Deaths panel says ${s.panel}, not ${want}`);
  if (s.rows.length !== want) problems.push(`${when} the Summary's Deaths panel lists ${s.rows.length} deaths, not ${want}`);
  const petRows = s.rows.filter((x) => x.pet);
  if (petRows.length !== (shown ? s.pets.length : 0)) problems.push(`${when} the Summary's Deaths panel lists ${petRows.length} pets' deaths, not ${shown ? s.pets.length : 0}`);
  for (const x of petRows) {
    const owner = s.pets.find((p) => p.name === x.name)?.owner ?? null;
    if (x.owner !== owner) problems.push(`${when} ${x.name}'s death names ${x.owner ?? 'no one'} its owner, not ${owner ?? 'no one'}`);
  }
  // The Deaths tab, every death of the pick listed (no filter), once drawn for the setting.
  await showView(page, 'deaths');
  await page.waitForSelector('#deaths-view .dt-count', { timeout: 120000 }).catch(() => {});
  await page.evaluate(() => {
    for (const [selector, value] of [['#deaths-view select.dt-first', '0'], ['#deaths-view select.dt-player', '']]) {
      const select = document.querySelector(selector);
      if (select && select.value !== value) {
        select.value = value;
        select.dispatchEvent(new Event('change'));
      }
    }
  });
  const listed = await page.waitForFunction((want) => {
    const text = document.querySelector('#deaths-view .dt-count')?.textContent?.trim();
    const m = text && /^([\d,]+) deaths?(?: of ([\d,]+))? in the pick$/.exec(text);
    const n = (x) => Number(x.replace(/,/g, ''));
    return !!m && !m[2] && n(m[1]) === want && (window.ForgeViews.deaths.current()?.listed?.length ?? -1) === want;
  }, want, { timeout: 60000 }).then(() => true, () => false);
  const tab = await page.evaluate(() => ({ text: document.querySelector('#deaths-view .dt-count')?.textContent ?? null,
    who: window.ForgeViews.deaths.current()?.listed?.map((d) => d.who) ?? [] }));
  if (!listed) problems.push(`${when} the Deaths tab says "${tab.text}" (${tab.who.length} listed), not ${want} deaths`);
  const names = new Set(s.pets.map((p) => p.name));
  const theirs = tab.who.filter((who) => names.has(who)).length;
  if (theirs !== (shown ? s.pets.length : 0)) problems.push(`${when} the Deaths tab lists ${theirs} pets' deaths, not ${shown ? s.pets.length : 0}`);
  // Every row shown: each pet's marked a pet's (data-pet), naming its owner (data-owner), as the Summary's rows do.
  await page.evaluate(() => document.querySelector('#deaths-view > button.more')?.click());
  await page.waitForFunction((want) => document.querySelectorAll('#deaths-view tr.dt-row:not(.outside)').length === want, want, { timeout: 60000 }).catch(() => {});
  const tabRows = await page.evaluate(() => [...document.querySelectorAll('#deaths-view tr.dt-row:not(.outside)')].map((tr) => ({
    name: tr.querySelector('td.who')?.textContent ?? '', pet: tr.hasAttribute('data-pet'), owner: tr.dataset.owner ?? null })));
  const tabPets = tabRows.filter((x) => x.pet);
  if (tabRows.length !== want) problems.push(`${when} the Deaths tab shows ${tabRows.length} rows with every row shown, not ${want}`);
  if (tabPets.length !== theirs || tabPets.some((x) => !names.has(x.name))) {
    problems.push(`${when} the Deaths tab marks ${tabPets.length} rows a pet's (${few(tabPets.map((x) => x.name))}), not its ${theirs} pets' deaths`);
  }
  for (const x of tabPets) {
    const owner = s.pets.find((p) => p.name === x.name)?.owner ?? null;
    if (x.owner !== owner) problems.push(`${when} ${x.name}'s row in the Deaths tab names ${x.owner ?? 'no one'} its owner, not ${owner ?? 'no one'}`);
  }
  // Back to the list's first rows (a filter's change), as a reader finds it.
  await page.evaluate(() => document.querySelector('#deaths-view select.dt-first')?.dispatchEvent(new Event('change')));
  // The graph's death marks over the whole pick.
  await showView(page, 'damageDone');
  const drawn = () => page.waitForFunction(() => window.ForgeViews?.graphs?.ready?.(), null, { timeout: 120000 }).catch(() => {});
  await drawn();
  if (await page.evaluate(() => {
    const clear = document.querySelector('#graphs-view .gr-clear:not([hidden])');
    clear?.click();
    return !!clear;
  })) {
    await page.waitForTimeout(500);
    await drawn();
  }
  r.marks = await page.evaluate(() => document.querySelectorAll('#graphs-view .gr-mark[data-kind="death"]').length);
  if (r.marks !== want) problems.push(`${when} the graph marks ${r.marks} deaths, not ${want}`);
  await showView(page, 'summary');
  return { r, problems };
}

// Zone names where the page shows them: shortened by the rule, no neighborhood address left, a shortened name's full
// name on hover. full: a zone's full name the raid must show shortened (a raider's case).
async function zoneProblems(page, full) {
  const problems = [];
  const unit = await page.evaluate(() => {
    const Z = window.ForgeZones;
    const line = 'You have entered Sunrise Village, 12 Lantern Way, Palatial Guild Hall.';
    return [
      ['Sunrise Village, 12 Lantern Way, Palatial Guild Hall', 'Guild Hall'],
      ['Sunrise Village, 12 Lantern Way, Modest Guild Hall', 'Guild Hall'],
      ['Sunrise Village, 7 Lantern Way, Three Room House', 'Three Room House'],
      ['Guild Hall', 'Guild Hall'],
      ['Guild Lobby', 'Guild Lobby'],
      ['Temple of Vorn, Upper Floors', 'Temple of Vorn, Upper Floors']
    ].map(([name, want]) => ({ name, want, got: Z.short(name), title: Z.title(name), hover: want !== name ? name : null }))
      .concat([{ name: line, want: 'You have entered Guild Hall.', got: Z.line(line), title: null, hover: null }]);
  });
  for (const u of unit) {
    if (u.got !== u.want) problems.push(`"${u.name}" shows as "${u.got}", not "${u.want}"`);
    if (u.title !== u.hover) problems.push(`"${u.name}" has the hover title ${JSON.stringify(u.title)}, not ${JSON.stringify(u.hover)}`);
  }
  await showPicker(page);
  const seen = await page.evaluate(() => {
    const Z = window.ForgeZones;
    const text = (node) => node?.textContent?.trim() ?? '';
    // A name with its hover title, and what the title shortens to (a raid's zones are joined with " · ").
    const named = (list) => list.map((n) => ({ text: text(n), title: n.title || null,
      short: n.title ? n.title.split(' · ').map(Z.short).join(' · ') : null }));
    return {
      picker: named([...document.querySelectorAll('.seg-name')]),
      heads: named([...document.querySelectorAll('#encounters .enc-group-head h3, #encounters .enc-group-head .zone')]),
      encounters: [...document.querySelectorAll('#encounters .enc-row')]
        .filter((row) => row.dataset.zone && !(row.dataset.raid && row.dataset.raid === row.dataset.name))
        .map((row) => ({ zone: row.dataset.zone, short: Z.short(row.dataset.zone), hover: Z.title(row.dataset.zone),
          text: text(row.querySelector('.who .sub')), title: row.querySelector('.who .sub')?.title || null })),
      lines: [...document.querySelectorAll('#zones tbody tr')].map((tr) => tr.cells[1]).filter(Boolean)
        .map((td) => ({ text: text(td), title: td.title || null, line: Z.line(td.title || text(td)) }))
    };
  });
  const r = { shortened: { picker: 0, encounters: 0, lines: 0 } };
  for (const [where, list] of [['the fight picker', seen.picker], ['Encounters', seen.heads]]) {
    for (const n of list) {
      if (ADDRESS.test(n.text)) problems.push(`${where} shows the address "${n.text}"`);
      if (!n.title || n.title === n.text) continue;
      if (n.short !== n.text) problems.push(`${where} shows "${n.title}" as "${n.text}", not "${n.short}"`);
      else r.shortened[where === 'Encounters' ? 'encounters' : 'picker']++;
    }
  }
  // A shortened zone in the picker keeps its full name on hover.
  for (const n of seen.picker) if (!n.title && n.text === 'Guild Hall') problems.push('the fight picker shows "Guild Hall" with no full name on hover');
  for (const e of seen.encounters) {
    if (e.text !== e.short) problems.push(`Encounters shows the zone "${e.zone}" as "${e.text}", not "${e.short}"`);
    if (e.title !== e.hover) problems.push(`Encounters' "${e.text}" has the hover title ${JSON.stringify(e.title)}, not ${JSON.stringify(e.hover)}`);
    if (e.hover) r.shortened.encounters++;
  }
  for (const x of seen.lines) {
    if (ADDRESS.test(x.text)) problems.push(`the Logs tab's zones show the address "${x.text}"`);
    if (x.text !== x.line) problems.push(`the Logs tab's zones show "${x.title ?? x.text}" as "${x.text}", not "${x.line}"`);
    if (x.title && x.title === x.text) problems.push(`the Logs tab's zone line "${x.text}" has itself on hover`);
    if (x.title) r.shortened.lines++;
  }
  if (full) {
    const want = await page.evaluate((z) => ({ short: window.ForgeZones.short(z), line: window.ForgeZones.line(`You have entered ${z}.`) }), full);
    r.full = want.short;
    if (want.short === full) problems.push(`"${full}" isn't shortened`);
    const line = seen.lines.find((x) => x.title === `You have entered ${full}.`);
    if (!line) problems.push(`the Logs tab's zones have no "${want.line}" with "${full}" on hover`);
    // The fight bar names a fight there by the short name, in full on hover; then back to the whole raid.
    const number = await page.evaluate((z) => window.ForgeViews.segments.data()?.fights.find((f) => !f.raid && f.zone === z)?.number ?? null, full);
    if (number === null) problems.push(`no fight in "${full}" to pick on the fight bar`);
    else {
      await page.locator(`.seg .nav-strip [data-fight="${number}"]`).first().click();
      r.bar = await page.evaluate(() => {
        const sub = document.querySelector('.seg .nav-sub');
        return { text: sub?.textContent ?? '', title: sub?.title || null };
      });
      if (r.bar.text.includes(full) || !r.bar.text.split(' · ').includes(want.short)) {
        problems.push(`the fight bar shows fight ${number} as "${r.bar.text}", not in "${want.short}"`);
      }
      if (r.bar.title !== full) problems.push(`the fight bar's "${want.short}" has the hover title ${JSON.stringify(r.bar.title)}, not "${full}"`);
      await page.locator('.seg .nav-whole').click();
    }
    // Nowhere on the Summary or the Logs tab in full.
    for (const view of ['summary', 'logs']) {
      await showView(page, view);
      if (await page.evaluate((z) => document.body.innerText.includes(z), full)) problems.push(`the ${view} view shows "${full}" in full`);
    }
    await showView(page, 'summary');
  }
  return { r, problems };
}

// Pets with their owners, their deaths, the settings in the address, and zone names, on a merged raid's report (the
// merge page's, or a raid page's: options { context, base, id } also open the raid page's address in a fresh page).
async function checkPets(page, folder, options = {}) {
  const problems = [];
  const r = {};
  if (!await ready(page)) return { r, problems: ['the fight picker wasn\'t ready'] };
  r.known = await page.evaluate(() => window.ForgeViews.pets?.known() ?? null);
  if (!r.known) return { r, problems: ['the raid doesn\'t name its pets\' owners (no pets in its segments)'] };
  // Everything picked, on the Summary, its mobs left out and its owners' rows closed.
  await page.evaluate(() => window.ForgeViews.segments.set(''));
  await page.waitForFunction(() => window.ForgeViews.segments.current()?.all === true, null, { timeout: 60000 }).catch(() => {});
  await showView(page, 'summary');
  await page.evaluate(() => {
    const box = document.querySelector('#summary-view .seg-mobs');
    if (box?.checked) box.click();
  });
  await closeOwners(page);
  problems.push(...settingProblems(await settings(page), DEFAULTS, 'by default'));

  // pets.js names the owners the segments do.
  const owners = (await expected(page, 'dealt', 'summary')).owners;
  const named = new Map(await page.evaluate(() => {
    const P = window.ForgeViews.pets;
    return window.ForgeViews.segments.data().actors.filter(Boolean).map((name) => [name.toLowerCase(), P.ownerOf(name)]).filter(([, o]) => o);
  }));
  for (const [pet, owner] of Object.entries(owners)) if (named.get(pet) !== owner) problems.push(`the report says ${pet}'s owner is ${named.get(pet) ?? 'nobody'}, the segments ${owner}`);
  for (const [pet, owner] of named) if (owners[pet] !== owner) problems.push(`the report says ${pet} is ${owner}'s pet, the segments don't`);
  r.pets = Object.keys(owners).length;
  r.owners = new Set(Object.values(owners)).size;

  // The Summary's bars, each pet in its owner's row, which opens onto the pet's (the first owner's arrow clicked).
  r.summary = {};
  for (const m of METRICS) {
    const want = await expected(page, m.key, 'summary');
    if (m.key === 'dealt') {
      await page.evaluate(() => document.querySelector('#summary-view .seg-panel[data-metric="dealt"] > button.more')?.click());
      const row = page.locator('#summary-view .seg-panel[data-metric="dealt"] tr[data-pets]').first();
      if (await row.count()) {
        const name = await row.getAttribute('data-actor');
        await click(row.locator('.seg-pet-toggle'));
        const opened = await page.evaluate((name) => {
          const tr = [...document.querySelectorAll('#summary-view .seg-panel[data-metric="dealt"] tbody tr[data-actor]')].find((x) => x.dataset.actor === name);
          return tr?.querySelector('.seg-pet-toggle')?.getAttribute('aria-expanded') === 'true' && !!tr.nextElementSibling?.classList.contains('seg-pet');
        }, name);
        if (!opened) problems.push(`${name}'s arrow in the Summary didn't open onto their pets`);
        r.summary.clicked = name;
      }
    }
    const got = await summaryPanel(page, m.key, true);
    const opened = want.folded.filter((x) => x.pets.length).map((x) => x.name);
    problems.push(...foldedProblems(want, got, `the Summary's ${m.name}`, opened), ...totalProblems(want, got, `the Summary's ${m.name}`));
    const shut = got?.rows.filter((x) => x.pets && x.toggle !== 'true').map((x) => x.name) ?? [];
    if (shut.length) problems.push(`the Summary's ${m.name}: ${few(shut)} didn't open onto their pets`);
    r.summary[m.key] = { rows: got?.rows.length, owners: opened.length, pets: got?.subs.length, total: want.total };
  }
  const note = (await summaryPanel(page, 'dealt', false))?.note ?? '';
  if (!note.includes('each pet is counted in its owner\'s row')) problems.push(`the Summary's note says "${note}"`);
  if (folder) await page.locator('#summary-view').screenshot({ path: path.join(folder, 'pets-summary.png') });

  // "Show pets separately" in the Summary: every pet its own row, naming its owner; then Back and Forward.
  const summarySwitch = (which) => `#summary-view .seg-report-head input[data-pets="${which}"]`;
  if (!await tick(page, summarySwitch('separate'), 'separate', true)) problems.push('"Show pets separately" in the Summary didn\'t take');
  problems.push(...settingProblems(await settings(page), APART, 'with "Show pets separately" ticked in the Summary,'));
  for (const m of METRICS) {
    const want = await expected(page, m.key, 'summary');
    const got = await summaryPanel(page, m.key, false);
    problems.push(...apartProblems(want, got, `the Summary's ${m.name}`), ...totalProblems(want, got, `the Summary's ${m.name} with the pets apart`));
  }
  const apartNote = (await summaryPanel(page, 'dealt', false))?.note ?? '';
  if (!apartNote.includes('pets have their own rows ("Show pets separately")')) problems.push(`with the pets apart the Summary's note says "${apartNote}"`);
  if (folder) await page.locator('#summary-view').screenshot({ path: path.join(folder, 'pets-apart.png') });
  const step = async (how, want) => {
    await page.evaluate((how) => history[how](), how);
    const ok = await page.waitForFunction((on) => window.ForgeViews.pets.separate() === on, want.separate, { timeout: 10000 }).then(() => true, () => false);
    if (!ok) problems.push(`${how} didn't ${want.separate ? 'set the pets apart again' : 'put the pets back in their owners\' rows'}`);
    problems.push(...settingProblems(await settings(page), want, `after ${how},`));
    const rows = await expected(page, 'dealt', 'summary');
    const got = await summaryPanel(page, 'dealt', false);
    if (differ(got?.rows ?? [], want.separate ? rows.raw : rows.folded)) {
      problems.push(`after ${how} the Summary's rows aren't the ones with the pets ${want.separate ? 'apart' : 'in their owners\' rows'}`);
    }
  };
  await step('back', DEFAULTS);
  await step('forward', APART);
  if (!await tick(page, summarySwitch('separate'), 'separate', false)) problems.push('unticking "Show pets separately" in the Summary didn\'t take');
  problems.push(...settingProblems(await settings(page), DEFAULTS, 'with "Show pets separately" unticked again,'));

  // The tables: each pet in its owner's row; the largest owner's row opened; then the table's own switch.
  r.tables = {};
  for (const m of METRICS) {
    const want = await expected(page, m.key, 'meter');
    const got = await meterRows(page, m.tab);
    problems.push(...foldedProblems(want, got, m.name, []));
    if (first(got.total) !== want.total) problems.push(`${m.name}'s total says ${got.total}, not ${want.total}`);
    for (const row of got.rows.filter((x) => x.pets)) {
      const pets = want.folded.find((x) => x.name === row.name)?.pets.map((p) => p.name) ?? [];
      const says = pets.length === 1 ? `+ ${pets[0]}` : `+ ${pets.length} pets`;
      if (row.with !== says || row.withTitle !== `Counting ${pets.join(', ')}`) problems.push(`${m.name}: ${row.name}'s row says "${row.with}" (${row.withTitle}), not "${says}"`);
    }
    if (!got.box || got.box.hidden || got.box.checked) problems.push(`${m.name}'s "Show pets separately" is ${JSON.stringify(got.box)}`);
    const owner = want.folded.filter((x) => x.pets.length).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))[0];
    if (owner) problems.push(...await ownerProblems(page, m, owner, folder && m.key === 'dealt' ? path.join(folder, 'pets-meter.png') : null));
    r.tables[m.key] = { rows: got.rows.length, owner: owner?.name ?? null, pets: owner?.pets.length ?? 0 };
    const mine = `#${m.tab}-view .meter-head input[data-pets="separate"]`;
    if (!await tick(page, mine, 'separate', true)) problems.push(`"Show pets separately" in ${m.name} didn't take`);
    const apart = await meterRows(page, m.tab);
    problems.push(...apartProblems(want, apart, m.name));
    for (const row of apart.rows.filter((x) => x.owner)) {
      const of = lower(row.name).startsWith(lower(row.owner)) ? null : `${row.owner}'s pet`;
      if (row.of !== of) problems.push(`${m.name}: with the pets apart ${row.name}'s row says "${row.of}", not "${of}"`);
    }
    problems.push(...settingProblems(await settings(page), APART, `with "Show pets separately" ticked in ${m.name},`));
    if (!await tick(page, mine, 'separate', false)) problems.push(`unticking "Show pets separately" in ${m.name} didn't take`);
  }

  // Deaths: the pets' left out everywhere; shown from the Summary's switch; left out again from the Deaths tab's.
  const hidden = await deathProblems(page, false, 'by default');
  problems.push(...hidden.problems);
  await showView(page, 'summary');
  if (!await tick(page, summarySwitch('deaths'), 'deaths', true)) problems.push('"Show pet deaths" in the Summary didn\'t take');
  problems.push(...settingProblems(await settings(page), SHOWN, 'with "Show pet deaths" ticked in the Summary,'));
  const shown = await deathProblems(page, true, 'with the pets\' deaths shown');
  problems.push(...shown.problems);
  if (folder) await page.locator('#summary-view .seg-panel[data-metric="deaths"]').screenshot({ path: path.join(folder, 'pets-deaths.png') });
  await showView(page, 'deaths');
  if (!await tick(page, '#deaths-view .dt-filters input[data-pets="deaths"]', 'deaths', false)) problems.push('unticking "Show pet deaths" in the Deaths tab didn\'t take');
  problems.push(...settingProblems(await settings(page), DEFAULTS, 'with "Show pet deaths" unticked in the Deaths tab,'));
  const again = await deathProblems(page, false, 'with the pets\' deaths left out again');
  problems.push(...again.problems);
  r.deaths = { hidden: hidden.r, shown: shown.r };

  // A raid page's address with both settings, in a fresh page.
  if (options.context && options.base && options.id) {
    const fresh = await options.context.newPage();
    fresh.on('pageerror', (e) => problems.push(`fresh page error ${e.message}`));
    const address = `${options.base}raid.html?tab=summary&pets=separate&petDeaths=shown#${options.id}`;
    await fresh.goto(address);
    const opened = await fresh.waitForFunction(() => window.ForgeViews?.segments?.ready?.() === true &&
      !!document.querySelector('#summary-view .seg-panel[data-metric="dealt"]'), null, { timeout: 120000 }).then(() => true, () => false);
    if (!opened) problems.push(`${address} opened no Summary`);
    else {
      problems.push(...settingProblems(await settings(fresh), { separate: true, deaths: true }, 'in a fresh page with pets=separate&petDeaths=shown,'));
      const want = await expected(fresh, 'dealt', 'summary');
      problems.push(...apartProblems(want, await summaryPanel(fresh, 'dealt', false), 'the fresh page\'s Summary'));
      const d = await fresh.evaluate(() => {
        const badge = document.querySelector('#tab-deaths .report-count');
        return { stats: window.ForgeViews.segments.stats().deaths, badge: badge && !badge.hidden ? badge.textContent : null,
          ours: window.ForgeViews.segments.current().deaths.filter((x) => x.ours).length };
      });
      if (d.stats !== d.ours || first(d.badge) !== d.ours) problems.push(`the fresh page counts ${d.stats} deaths (badge ${d.badge}), not all ${d.ours} of the raid's`);
      r.fresh = { rows: want.raw.length, deaths: d.ours };
    }
    await fresh.close();
  }

  const zones = await zoneProblems(page);
  r.zones = zones.r;
  problems.push(...zones.problems);

  // Left as a reader finds it.
  await page.evaluate(() => window.ForgeViews.pets.set({ separate: false, deaths: false }));
  await closeOwners(page);
  await showView(page, 'summary');
  return { r, problems };
}

// A raid page built before pets were matched to their owners (its segments.json without pets, its deaths without the
// pet flag): every pet on its own row with no owner, every one of the raid's deaths counted, no switches.
async function checkOldPets(browser, url, stored, folder) {
  const problems = [];
  const r = {};
  const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
  page.on('pageerror', (e) => problems.push(`page error ${e.message}`));
  await page.route(`${stored}segments.json`, async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    r.pairs = Array.isArray(json.pets) ? json.pets.length : null;
    r.petDeaths = json.fights.reduce((n, f) => n + f.deaths.filter((d) => d[5] === 1).length, 0);
    delete json.pets;
    for (const f of json.fights) f.deaths = f.deaths.map((d) => d.slice(0, 5));
    await route.fulfill({ response, json });
  });
  await page.goto(url);
  const opened = await page.waitForFunction(() => window.ForgeViews?.segments?.ready?.() === true &&
    !!document.querySelector('#summary-view .seg-panel[data-metric="dealt"]'), null, { timeout: 120000 }).then(() => true, () => false);
  if (!opened) {
    await page.close();
    return { r, problems: [...problems, 'the old raid\'s Summary didn\'t show'] };
  }
  r.known = await page.evaluate(() => window.ForgeViews.pets.known());
  if (r.known) problems.push('the old raid says it knows its pets\' owners');
  const shown = (await settings(page)).boxes.filter((b) => !b.hidden);
  if (shown.length) problems.push(`the old raid shows the switches ${shown.map((b) => `${b.which} in ${b.view}`).join(', ')}`);
  for (const m of METRICS) {
    const want = await expected(page, m.key, 'summary');
    const got = await summaryPanel(page, m.key, false);
    problems.push(...apartProblems(want, got, `the old raid's Summary ${m.name}`), ...totalProblems(want, got, `the old raid's Summary ${m.name}`));
    if (m.key === 'dealt' && !got?.note.includes('this raid was built before pets were matched to their owners')) problems.push(`the old raid's Summary note says "${got?.note}"`);
  }
  const d = await page.evaluate(() => {
    const badge = document.querySelector('#tab-deaths .report-count');
    const card = document.querySelector('#summary-view .seg-overview [data-stat="deaths"]');
    return { stats: window.ForgeViews.segments.stats().deaths, badge: badge && !badge.hidden ? badge.textContent : null,
      card: card?.querySelector('.v')?.textContent ?? null, sub: card?.querySelector('.s')?.textContent ?? null,
      ours: window.ForgeViews.segments.current().deaths.filter((x) => x.ours).length };
  });
  r.deaths = d.ours;
  if (d.stats !== d.ours || first(d.badge) !== d.ours || first(d.card) !== d.ours) {
    problems.push(`the old raid counts ${d.stats} deaths (badge ${d.badge}, card ${d.card}), not all ${d.ours} of the raid's`);
  }
  if (d.sub !== 'players and pets') problems.push(`the old raid's Deaths card says "${d.sub}"`);
  const want = await expected(page, 'dealt', 'meter');
  problems.push(...apartProblems(want, await meterRows(page, 'damageDone'), 'the old raid\'s Damage Done'));
  await showView(page, 'summary');
  await page.locator('#summary-view').screenshot({ path: path.join(folder, 'pets-old.png') });
  await page.close();
  return { r, problems };
}

// A raider's own case (see the top of this file); { r: { skipped } } when there's none.
async function checkPetsPrivate(browser, base, configPath, folder) {
  const file = path.join(path.dirname(configPath), 'local-data', 'pets.json');
  if (!fs.existsSync(file)) return { r: { skipped: `no ${file}` }, problems: [] };
  const c = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const e = c.expect ?? {};
  fs.mkdirSync(folder, { recursive: true });
  const problems = [];
  const r = { name: c.name };
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (x) => problems.push(`page error ${x.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) problems.push(m.text()); });
  const idle = () => page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 600000 });
  await page.goto(base);
  await page.waitForSelector('#engine', { state: 'hidden', timeout: 120000 });
  await page.setInputFiles('#pick-files', c.files);
  await idle();
  await page.selectOption('#reference', c.reference);
  await idle();
  // Set directly: the merge page's From field (#start) is hidden by style.css's rule for raids.html's start card (#start).
  const set = (id, value) => page.$eval(id, (x, v) => { x.value = v; }, value);
  if (c.start) await set('#start', c.start);
  if (c.end) await set('#end', c.end);
  await page.click('#build');
  await page.waitForSelector('#report', { state: 'visible', timeout: 600000 });
  await idle();
  if (!await ready(page)) {
    await context.close();
    return { r, problems: [...problems, 'the fight picker wasn\'t ready'] };
  }

  // Each pet the case names: its owner's, in the owner's row in the Summary and Damage Done and in their breakdown.
  const dealt = METRICS[0];
  r.owners = await page.evaluate((names) => Object.fromEntries(names.map((n) => [n, window.ForgeViews.pets.ownerOf(n)])), Object.keys(e.owners ?? {}));
  r.amounts = {};
  for (const [pet, owner] of Object.entries(e.owners ?? {})) {
    if (r.owners[pet] !== owner) problems.push(`${pet}'s owner is ${r.owners[pet] ?? 'nobody'}, the case says ${owner}`);
    const alone = (await expected(page, 'dealt', 'summary')).raw.find((x) => x.name === pet);
    if (!alone) {
      problems.push(`${pet} dealt no damage in the Summary`);
      continue;
    }
    r.amounts[pet] = alone.amount;
    const got = await summaryPanel(page, 'dealt', true);
    const sub = got?.subs.find((x) => x.name === pet);
    if (got?.rows.some((x) => x.name === pet)) problems.push(`${pet} has a row of its own in the Summary`);
    if (!sub || sub.under !== owner || sub.owner !== owner || sub.amount !== alone.amount) {
      problems.push(`the Summary's row for ${pet} is ${JSON.stringify(sub ?? null)}, not ${alone.amount} under ${owner}'s`);
    }
    const row = (await expected(page, 'dealt', 'meter')).folded.find((x) => x.name === owner);
    const meter = (await meterRows(page, dealt.tab)).rows.find((x) => x.name === owner);
    if (!row || !row.pets.some((p) => p.name === pet)) problems.push(`Damage Done doesn't count ${pet} in ${owner}'s row`);
    else if (!meter || !`${meter.with} ${meter.withTitle}`.includes(pet)) problems.push(`${owner}'s Damage Done row says "${meter?.with}", not with ${pet}`);
    else {
      problems.push(...await ownerProblems(page, dealt, { ...row, pets: [...row.pets.filter((p) => p.name === pet), ...row.pets.filter((p) => p.name !== pet)] }, null));
      // By target: the mob it hit, "with" it.
      if (e.hits?.[pet]) {
        if (!await openRow(page, dealt, owner, false) ||
          !await click(page.locator(`#${dealt.tab}-view tr.meter-detail .bd-modes button[data-mode="target"]`))) {
          problems.push(`${owner}'s breakdown didn't open by target`);
        } else {
          r.target = await page.evaluate((mob) => {
            const box = document.querySelector('#damageDone-view tr.meter-detail .meter-breakdown');
            for (let i = 0; i < 50; i++) {
              const more = box.querySelector('.bd-body > button.more');
              if (!more) break;
              more.click();
            }
            const tr = [...box.querySelectorAll('.bd-table[data-id="dealt"] tbody tr[data-amount]')].find((x) => x.dataset.name === mob);
            return tr ? tr.querySelector('.bd-pet-tag')?.textContent ?? '' : null;
          }, e.hits[pet]);
          if (r.target === null) problems.push(`${owner}'s breakdown by target has no ${e.hits[pet]}`);
          else if (!r.target.replace(/^with /, '').split(', ').includes(pet)) problems.push(`${owner}'s breakdown by target says "${r.target}" on ${e.hits[pet]}, not with ${pet}`);
        }
        await showView(page, dealt.tab);
      }
    }
    // Apart, the pet's row names its owner.
    const mine = `#${dealt.tab}-view .meter-head input[data-pets="separate"]`;
    await tick(page, mine, 'separate', true);
    const apart = (await meterRows(page, dealt.tab)).rows.find((x) => x.name === pet);
    if (apart?.owner !== owner) problems.push(`with the pets apart ${pet}'s Damage Done row names ${apart?.owner ?? 'no one'} its owner`);
    await tick(page, mine, 'separate', false);
  }
  if (e.zone) {
    const zones = await zoneProblems(page, e.zone);
    r.zone = zones.r;
    problems.push(...zones.problems);
  }
  // The Summary with the owners' rows opened, at two widths.
  await summaryPanel(page, 'dealt', true);
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await showView(page, 'summary');
    await page.waitForTimeout(300);
    await page.locator('#summary-view').screenshot({ path: path.join(folder, `pets-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
  const all = await checkPets(page, folder);
  r.all = all.r;
  problems.push(...all.problems);
  await context.close();
  return { r, problems };
}

module.exports = { checkPets, checkOldPets, checkPetsPrivate };
