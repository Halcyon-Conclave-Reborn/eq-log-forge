// The Abilities and Buffs & Debuffs tabs' end-to-end checks (WebForge/wwwroot/abilities.js, buffs.js and actions.js), run by
// forge.cjs (the merge page) and raidpages.cjs (a shared raid page, from the stored actions-N.json):
// - every fight's actions (Core/RaidActions.cs) must be well formed: names, spells, uses, interrupts, effects, fades and
//   deaths and fighters pointing at real names, times inside the fight (a landing carried in from before it at a negative time);
// - each fight's spells begun must be, exactly, the master log's "begins casting" and "begins singing" lines in it
//   (countLog, given the downloaded or stored master log). Landings and wear-offs only a log's owner saw (Raid.OwnEffects)
//   are in the effects and fades but never in the master log, so only spells begun are compared;
// - with everything picked and mobs included, the Abilities table's uses must add up to every use in the data; clicking
//   a player must list their abilities adding up to their uses; By ability, clicking the top one must list its users
//   adding up to its uses; 'forge:open' must open a named player;
// - the Buffs & Debuffs tab must say uptime is an estimate, and its targets' landings add up to every landing in the data
//   (or, with none, say so); the target with the most gaps must have an up-and-down strip per effect, each drawing the
//   gaps its table counts, all over the same time, and hovering a gap must say when it was down.
// Screenshots: abilities.png, abilities-player.png, abilities-ability.png, buffs.png and buffs-strips.png, at 1280 and
// 1920 wide (abilities-1920.png and so on).
const path = require('path');
const { showView } = require('./views.cjs');

// Every fight's actions, checked for shape; the per-fight counts come back for countLog.
async function checkData(page) {
  return page.evaluate(async () => {
    const out = [];
    const seg = window.ForgeViews.segments.data();
    const { call } = window.ForgeViews.segments.breakdown();
    const fights = [];
    let bytes = 0, largest = 0;
    for (const f of seg.fights) {
      const d = await call('actions', { number: f.number });
      if (!d) { out.push(`fight ${f.number}: no actions`); continue; }
      const size = JSON.stringify(d).length;
      bytes += size;
      largest = Math.max(largest, size);
      const bad = (what) => out.push(`fight ${f.number}: ${what}`);
      if (d.number !== f.number) bad(`numbered ${d.number}`);
      if (d.start !== f.start) bad(`starts ${d.start}, the segments ${f.start}`);
      const name = (i) => Number.isInteger(i) && i >= 0 && i < d.names.length;
      const spell = new Set(d.spells.map((s) => s[0]));
      const known = (s) => s === -1 || spell.has(s);
      const time = (at) => Number.isInteger(at) && at >= 0 && at < d.seconds;
      for (const s of d.spells) {
        if (s.length !== 4 || !name(s[0]) || !name(s[1]) || !spell.has(s[1]) || !Number.isInteger(s[2]) || s[2] < -1 || ![1, 0, -1].includes(s[3])) {
          bad(`spell row ${JSON.stringify(s)}`); break;
        }
      }
      if (d.raid.some((a) => !name(a))) bad('a raider isn\'t a name');
      if (!Array.isArray(d.fought) || d.fought.some((a) => !name(a))) bad('a fighter isn\'t a name');
      if (d.seconds > 60 && !d.fought.length) bad('nobody fought');
      const sorted = (rows) => rows.every((r, i) => !i || rows[i - 1][0] <= r[0]);
      for (const [label, rows, ok] of [
        ['use', d.uses, ([at, a, s, k]) => time(at) && name(a) && known(s) && (k === 0 || k === 1)],
        ['interrupt', d.interrupts, ([at, a, s]) => time(at) && name(a) && known(s)],
        ['effect', d.effects, ([at, t, s, c, until]) => Number.isInteger(at) && at < d.seconds && name(t) && spell.has(s) &&
          (c === -1 || name(c)) && (until === -1 ? at >= 0 : until > Math.max(at, 0) - 1 && until <= d.seconds)],
        ['fade', d.fades, ([at, t, s]) => time(at) && name(t) && spell.has(s)],
        ['death', d.deaths, ([at, t]) => time(at) && name(t)]
      ]) {
        const wrong = rows.find((r) => !ok(r));
        if (wrong) bad(`${label} row ${JSON.stringify(wrong)}`);
        if (!sorted(rows)) bad(`${label} rows aren't in time order`);
      }
      fights.push({ number: f.number, start: d.start, seconds: d.seconds, casts: d.uses.filter((u) => u[3] === 0).length,
        abilities: d.uses.filter((u) => u[3] === 1).length, interrupts: d.interrupts.length,
        landings: d.effects.filter((e) => e[0] >= 0).length, carried: d.effects.filter((e) => e[0] < 0).length,
        timed: d.effects.filter((e) => e[4] >= 0).length, fades: d.fades.length, deaths: d.deaths.length, fought: d.fought.length });
      if (out.length > 20) break;
    }
    return { problems: out, fights, bytes, largest };
  });
}

// The master log's cast lines in each fight against the fights' spells begun.
function countLog(text, fights) {
  const problems = [];
  const MONTHS = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
  const stamps = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\[\w{3} (\w{3}) (\d{2}) (\d{2}:\d{2}:\d{2}) (\d{4})\] \S.* begins (casting|singing) .+\.$/.exec(line);
    if (m) stamps.push(`${m[4]}-${MONTHS[m[1]]}-${m[2]} ${m[3]}`);
  }
  const add = (stamp, seconds) => {
    const t = new Date(stamp.replace(' ', 'T') + 'Z');
    t.setUTCSeconds(t.getUTCSeconds() + seconds);
    return t.toISOString().slice(0, 19).replace('T', ' ');
  };
  let lines = 0, casts = 0;
  for (const f of fights) {
    const end = add(f.start, f.seconds - 1);
    const n = stamps.filter((s) => s >= f.start && s <= end).length;
    lines += n;
    casts += f.casts;
    if (n !== f.casts) problems.push(`fight ${f.number}: ${f.casts} spells begun, the master log has ${n} cast lines in it`);
  }
  return { problems, r: { castLines: stamps.length, inFights: lines, casts } };
}

async function rowSum(page, selector, attribute) {
  return page.locator(selector).evaluateAll((rows, a) => rows.reduce((n, r) => n + Number(r.getAttribute(a)), 0), attribute);
}

// Clicks every "Show all" in the view so the tables are whole.
async function showAll(page, view) {
  for (let i = 0; i < 5; i++) {
    const more = page.locator(`[data-view="${view}"] button.more`);
    if (!await more.count()) return;
    await more.first().click();
  }
}

async function shoot(page, view, name, folder) {
  await page.locator(`[data-view="${view}"]`).screenshot({ path: path.join(folder, `${name}.png`) });
}

// A target's strips, from the legend down through (at most 1500 pixels of) its tables, taken from the top of the page so
// the pinned fight picker doesn't cover them.
async function shootStrips(page, file) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const view = await page.locator('[data-view="buffs"]').boundingBox().catch(() => null);
  const legend = await page.locator('[data-view="buffs"] .bf-legend').boundingBox().catch(() => null);
  const tables = await page.locator('[data-view="buffs"] table:has(.bf-strip)').evaluateAll((t) => t.map((x) => x.getBoundingClientRect().bottom));
  if (!view || !legend || !tables.length) return;
  const top = legend.y - 12;
  const bottom = Math.min(Math.max(...tables) + 12, top + 1500);
  await page.screenshot({ path: file, fullPage: true, clip: { x: view.x, y: top, width: view.width, height: bottom - top } }).catch(() => {});
}

// The tabs on the current pick (everything): sums, click-throughs and screenshots at two widths.
async function checkViews(page, folder) {
  const problems = [];
  const r = {};
  const want = await page.evaluate(async () => {
    const got = await window.ForgeActions.load(window.ForgeViews.segments.breakdown());
    if (!got) return null;
    let uses = 0, landed = 0, interrupts = 0;
    for (const f of got.fights) {
      uses += f.data.uses.filter(([at]) => f.inside(at)).length;
      interrupts += f.data.interrupts.filter(([at]) => f.inside(at)).length;
      landed += f.data.effects.filter(([at]) => f.inside(at)).length;
    }
    return { uses, landed, interrupts, seconds: got.seconds };
  });
  if (!want) return { r, problems: ['the actions of the pick didn\'t load'] };
  r.want = want;
  const size = page.viewportSize();
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    const suffix = width === 1280 ? '' : `-${width}`;
    const label = `${width} wide`;

    // Abilities: everyone, mobs included.
    await showView(page, 'abilities', {});
    const root = page.locator('[data-view="abilities"]');
    if (!await root.locator('.ac-stats, .notice').first().waitFor({ timeout: 120000 }).then(() => true, () => false) ||
      !await root.locator('.ac-stats').count()) {
      problems.push(`${label}: Abilities didn't draw: ${(await root.innerText()).slice(0, 300)}`);
      break;
    }
    for (const error of await root.locator('.notice.error').allInnerTexts()) problems.push(`Abilities says ${error}`);
    if (await root.locator('button.ac-back').count()) await root.locator('button.ac-back').first().click();
    await root.locator('button.ac-mode[data-mode="players"]').click();
    if (!await root.locator('input.ac-mobs').isChecked()) await root.locator('input.ac-mobs').check();
    await showAll(page, 'abilities');
    const players = await root.locator('tr[data-actor]').count();
    const total = await rowSum(page, '[data-view="abilities"] tr[data-actor]', 'data-count');
    if (total !== want.uses) problems.push(`${label}: Abilities' players add up to ${total} uses, the data has ${want.uses}`);
    // The chart draws on the next animation frame after the table.
    if (want.uses) await root.locator('.ac-chart .ac-tick').first().waitFor({ state: 'attached', timeout: 10000 }).catch(() => {});
    const lanes = await root.locator('.ac-lane').count();
    if (want.uses && !lanes) problems.push(`${label}: Abilities draws no lanes`);
    const ticks = await root.locator('.ac-chart').first().locator('.ac-tick').count();
    if (!await root.locator('button.more').count() && ticks !== want.uses + want.interrupts) {
      problems.push(`${label}: the casts timeline has ${ticks} marks, not ${want.uses + want.interrupts}`);
    }
    r[label] = { players, total, lanes, ticks };
    // A name's tooltip says what the spell does (window.ForgeSpells, stubbed when the page has no catalog).
    if (width === 1280 && want.uses) {
      const stubbed = await page.evaluate(() => {
        if (window.ForgeSpells) return false;
        window.ForgeSpells = { describe: async (name) => ({ name, description: `What ${name} does.`, duration: 60, beneficial: true, classes: ['Cleric'] }) };
        return true;
      });
      await root.locator('button.ac-mode[data-mode="abilities"]').click();
      const cell = root.locator('td[data-spell]').first();
      const spell = await cell.getAttribute('data-spell');
      await cell.hover();
      const title = await page.waitForFunction((s) => document.querySelector(`[data-view="abilities"] td[data-spell="${CSS.escape(s)}"]`)?.title,
        spell, { timeout: 10000 }).then((h) => h.jsonValue(), () => '');
      if (stubbed && title !== `${spell}\nWhat ${spell} does.\nLasts 1m 00s · Beneficial · Cleric`) problems.push(`hovering ${spell} shows "${title}"`);
      r.describe = { stubbed, described: !!title };
      if (stubbed) await page.evaluate(() => { delete window.ForgeSpells; });
      await root.locator('button.ac-mode[data-mode="players"]').click();
    }
    await root.locator('input.ac-mobs').uncheck();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shoot(page, 'abilities', `abilities${suffix}`, folder);

    // A player: their abilities add up to their uses.
    const first = root.locator('tr[data-actor]').first();
    if (await first.count()) {
      const actor = await first.getAttribute('data-actor');
      const uses = Number(await first.getAttribute('data-count'));
      await first.locator('button.ac-link').click();
      const title = await root.locator('.ac-who h3').textContent().catch(() => '');
      if (title !== actor) problems.push(`${label}: clicking ${actor} opened ${title}`);
      await showAll(page, 'abilities');
      const sum = await rowSum(page, '[data-view="abilities"] tr[data-ability]', 'data-count');
      if (sum !== uses) problems.push(`${label}: ${actor}'s abilities add up to ${sum}, not ${uses}`);
      r[label].player = { abilities: await root.locator('tr[data-ability]').count(), uses };
      await shoot(page, 'abilities', `abilities-player${suffix}`, folder);
      await root.locator('button.ac-back').click();

      // By ability: the top one, its users add up to its uses.
      await root.locator('button.ac-mode[data-mode="abilities"]').click();
      const top = root.locator('tr[data-ability]').first();
      const name = await top.getAttribute('data-ability');
      const count = Number(await top.getAttribute('data-count'));
      await top.locator('button.ac-link').click();
      await showAll(page, 'abilities');
      const by = await rowSum(page, '[data-view="abilities"] tr[data-actor]', 'data-count');
      const heading = await root.locator('.ac-who h3').textContent().catch(() => '');
      if (heading !== name || by !== count) problems.push(`${label}: ${name} (${count} uses) opened ${heading} with ${by} uses`);
      r[label].ability = { name: name.length, users: await root.locator('tr[data-actor]').count(), count };
      await shoot(page, 'abilities', `abilities-ability${suffix}`, folder);
      await root.locator('button.ac-back').click();

      // 'forge:open' with a player.
      await showView(page, 'abilities', { actor });
      const opened = await root.locator('.ac-who h3').textContent().catch(() => '');
      if (opened !== actor) problems.push(`${label}: forge:open { actor } opened "${opened}"`);
      await root.locator('button.ac-back').click();
    } else if (want.uses) problems.push(`${label}: Abilities lists nobody`);

    // Buffs & Debuffs.
    await showView(page, 'buffs', {});
    const buffs = page.locator('[data-view="buffs"]');
    if (!await buffs.locator('.caveat, .notice').first().waitFor({ timeout: 120000 }).then(() => true, () => false)) {
      problems.push(`${label}: Buffs & Debuffs didn't draw: ${(await buffs.innerText()).slice(0, 300)}`);
      break;
    }
    for (const error of await buffs.locator('.notice.error').allInnerTexts()) problems.push(`Buffs & Debuffs says ${error}`);
    if (await buffs.locator('button.ac-back').count()) await buffs.locator('button.ac-back').click();
    const caveat = await buffs.locator('.caveat').textContent().catch(() => '');
    if (!caveat.includes('Uptime is an estimate') || !caveat.includes('near enough')) problems.push(`${label}: Buffs & Debuffs doesn't say uptime is an estimate`);
    await showAll(page, 'buffs');
    const landed = await rowSum(page, '[data-view="buffs"] tr[data-target]', 'data-landed');
    if (landed !== want.landed) problems.push(`${label}: Buffs & Debuffs' targets add up to ${landed} landings, the data has ${want.landed}`);
    if (!want.landed && !(await buffs.locator('.notice').textContent().catch(() => '')).includes('No buff or debuff landings')) {
      problems.push(`${label}: Buffs & Debuffs doesn't say no landings were seen`);
    }
    r[label].buffs = { targets: await buffs.locator('tr[data-target]').count(), landed };
    await shoot(page, 'buffs', `buffs${suffix}`, folder);

    // The up-and-down strips of the target with the most gaps: one per effect, each with the gaps the table counts, all
    // over the same picked time; hovering a gap says when it was down.
    const most = await buffs.locator('tr[data-target]').evaluateAll((rows) => rows.map((t) => [t.dataset.target, Number(t.dataset.gaps)])
      .sort((a, b) => b[1] - a[1])[0] ?? null);
    if (most) {
      await showView(page, 'buffs', { target: most[0] });
      await buffs.locator('tr[data-effect]').first().waitFor({ timeout: 30000 }).catch(() => {});
      const strips = await buffs.locator('tr[data-effect]').evaluateAll((rows) => rows.map((row) => {
        const s = row.querySelector('.bf-strip');
        const parts = s ? [...s.querySelectorAll('.bf-s')] : [];
        return { effect: row.dataset.effect, strip: !!s, gaps: s?.dataset.gaps === undefined ? null : Number(s.dataset.gaps),
          drawn: parts.filter((p) => p.dataset.kind === 'gap').length, width: parts.reduce((n, p) => n + parseFloat(p.style.width), 0) };
      }));
      const noStrip = strips.filter((s) => !s.strip).map((s) => s.effect);
      if (noStrip.length) problems.push(`${label}: ${most[0]}'s ${noStrip.slice(0, 3).join(', ')} have no strip`);
      const off = strips.filter((s) => s.gaps !== null && s.drawn !== s.gaps);
      if (off.length) problems.push(`${label}: ${most[0]}'s ${off[0].effect} strip draws ${off[0].drawn} gaps, not ${off[0].gaps}`);
      const counted = strips.reduce((n, s) => n + (s.gaps ?? 0), 0);
      if (counted !== most[1]) problems.push(`${label}: ${most[0]}'s strips have ${counted} gaps, the list ${most[1]}`);
      const widths = strips.filter((s) => s.strip).map((s) => s.width);
      if (widths.some((w) => Math.abs(w - widths[0]) > 0.05 || w > 100.01)) problems.push(`${label}: ${most[0]}'s strips span ${[...new Set(widths.map((w) => w.toFixed(2)))].join(', ')}%`);
      r[label].strips = { target: most[0], effects: strips.length, gaps: counted, width: widths[0] && +widths[0].toFixed(2) };
      const gap = buffs.locator('.bf-s.gap').first();
      if (await gap.count()) {
        await gap.scrollIntoViewIfNeeded();
        await gap.hover({ force: true });
        const tip = await page.locator('.ac-tip:not([hidden])').textContent({ timeout: 5000 }).catch(() => '');
        const [from, to] = (await gap.getAttribute('data-span')).split('-');
        if (!tip.includes(' down ') || !tip.includes(`${from} – ${to}`)) problems.push(`${label}: hovering a gap (${from}-${to}) says "${tip}"`);
        r[label].strips.hover = tip.split('\n')[0];
        await page.mouse.move(0, 0);
      }
      await shootStrips(page, path.join(folder, `buffs-strips${suffix}.png`));
      await buffs.locator('button.ac-back').click();
    }
  }
  await page.setViewportSize(size);
  return { r, problems };
}

// A constructed fight (what today's logs don't have yet: abilities, interrupts, landings, wear-offs, a carried-in landing,
// a death) drawn by the tabs on a page of their own: the numbers, and the strips' parts and hovers, must be the ones worked
// out by hand below.
// Screenshots: abilities-sample.png, buffs-sample.png (a raider with gaps), buffs-sample-mob.png (a mob's debuff, dead for
// a while), buffs-sample-list.png.
async function checkSample(context, base, folder) {
  const problems = [];
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(new URL('style.css', base).href);
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${new URL('style.css', base).href}"></head><body><main>
    <section class="card ac-card" data-view="abilities" hidden></section><section class="card ac-card" data-view="buffs" hidden></section></main></body></html>`);
  await page.evaluate(() => {
    const data = {
      number: 1, start: '2025-01-01 20:00:00', seconds: 300,
      names: ['Tankard', 'Clerica', 'a stone golem', 'Shield of Words', 'Shield of Words Rk. II', 'Malosini', 'Complete Heal', 'Taunt'],
      raid: [0, 1],
      spells: [[3, 3, 60, 1], [4, 3, 60, 1], [5, 5, 120, 0], [6, 6, -1, 1], [7, 7, -1, -1]],
      uses: [[0, 1, 4, 0], [10, 0, 7, 1], [30, 2, 5, 0], [50, 0, 7, 1], [100, 1, 4, 0], [200, 1, 4, 0]],
      interrupts: [[150, 1, 6]],
      effects: [[-20, 0, 3, 1, 40], [0, 0, 4, 1, 60], [30, 2, 5, 1, 150], [100, 0, 4, 1, 160], [120, 0, 6, 1, -1], [200, 0, 4, 1, 250]],
      fades: [[150, 2, 5]],
      deaths: [[250, 0]],
      fought: [0, 2]
    };
    // Ten minutes on: Tankard and the stone golem aren't in it (their uptime and gaps stay fight 1's); a mud golem dies at
    // 40 and another lands Malosini at 70 (not there from 40 to 70); Brell's Stone Balm is a spell the catalog doesn't know.
    const second = {
      number: 2, start: '2025-01-01 20:10:00', seconds: 100,
      names: ['Clerica', 'Brell\'s Stone Balm', 'a mud golem', 'Malosini'],
      raid: [0],
      spells: [[1, 1, -1, -1], [3, 3, 120, 0]],
      uses: [], interrupts: [],
      effects: [[10, 0, 1, -1, -1], [10, 2, 3, 0, 30], [70, 2, 3, 0, 100]],
      fades: [],
      deaths: [[40, 2]],
      fought: [0, 2]
    };
    const fights = { 1: data, 2: second };
    const call = async (command, { number }) => command === 'actions' ? fights[number] ?? null : null;
    const key = {};
    window.ForgeViews = { segments: {
      breakdown: () => ({ call, key, seconds: 400, labels: { 1: 'Fight 1', 2: 'Fight 2' }, fights: [{ number: 1, mobs: null }, { number: 2, mobs: null }] }),
      data: () => ({ fights: [{ number: 1, start: data.start, mobs: [] }, { number: 2, start: second.start, mobs: [] }] })
    } };
  });
  // As text: the static server sends no charset, and the scripts' dashes and arrows are UTF-8.
  for (const file of ['actions.js', 'abilities.js', 'buffs.js']) {
    await page.addScriptTag({ content: await (await fetch(new URL(file, base))).text() });
  }
  await page.evaluate(() => {
    window.ForgeViews.abilities.show((...a) => window.ForgeViews.segments.breakdown().call(...a));
    window.ForgeViews.buffs.show((...a) => window.ForgeViews.segments.breakdown().call(...a));
  });

  await showView(page, 'abilities', {});
  const ab = page.locator('[data-view="abilities"]');
  await ab.locator('.ac-stats').waitFor({ timeout: 10000 }).catch(() => problems.push('sample: Abilities didn\'t draw'));
  await ab.locator('input.ac-mobs').check();
  const stats = await ab.locator('.ac-stat .v').allInnerTexts();
  if (stats.join() !== '4,2,1,3') problems.push(`sample: Abilities' stats are ${stats.join()}, not 4,2,1,3`);
  const counts = await ab.locator('tr[data-actor]').evaluateAll((rows) => rows.map((r) => `${r.dataset.actor}:${r.dataset.count}`).join());
  if (counts !== 'Clerica:3,Tankard:2,a stone golem:1') problems.push(`sample: Abilities lists ${counts}`);
  const ticks = await page.waitForFunction(() => document.querySelectorAll('[data-view="abilities"] .ac-tick').length, null, { timeout: 5000 })
    .then((h) => h.jsonValue(), () => 0);
  if (ticks !== 7) problems.push(`sample: the casts timeline has ${ticks} marks, not 7`);
  await showView(page, 'abilities', { actor: 'clerica', ability: 'Shield of Words Rk. II' });
  const on = await ab.locator('.ac-lane.on .ac-label').textContent().catch(() => '');
  if (on !== 'Shield of Words') problems.push(`sample: forge:open { actor, ability } marked "${on}"`);
  const ranked = await ab.locator('tr[data-ability="Shield of Words"]').getAttribute('data-count').catch(() => null);
  if (ranked !== '3') problems.push(`sample: Clerica's Shield of Words has ${ranked} uses, not 3`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shoot(page, 'abilities', 'abilities-sample', folder);

  await showView(page, 'buffs', {});
  const bf = page.locator('[data-view="buffs"]');
  await bf.locator('tr[data-target]').first().waitFor({ timeout: 10000 }).catch(() => problems.push('sample: Buffs & Debuffs didn\'t draw'));
  // Buffs/debuffs/other landed: a spell the catalog doesn't know is neither a buff nor a debuff.
  const targets = await bf.locator('tr[data-target]').evaluateAll((rows) => rows.map((r) => `${r.dataset.target}:${r.dataset.landed}:${r.dataset.kinds}`).join());
  if (targets !== 'Tankard:4:4/0/0,Clerica:1:0/0/1,a mud golem:2:0/2/0,a stone golem:1:0/1/0') problems.push(`sample: Buffs & Debuffs lists ${targets}`);
  await shoot(page, 'buffs', 'buffs-sample-list', folder);
  await bf.locator('tr[data-target="Tankard"] button.ac-link').click();
  const effects = await bf.locator('tr[data-effect]').evaluateAll((rows) => rows.map((r) =>
    `${r.dataset.effect}:${r.dataset.landed}:${r.querySelector('[data-uptime]')?.dataset.uptime ?? '-'}`).join());
  // Over the 250 seconds Tankard was there (fight 1 until he died), not the 400 picked.
  if (effects !== 'Shield of Words:3:0.680,Complete Heal:1:-') problems.push(`sample: Tankard's effects are ${effects}`);
  const gaps = await bf.locator('.ac-gaps li').allInnerTexts();
  if (gaps.length !== 2 || !gaps.every((g) => g.includes('down 40s'))) problems.push(`sample: Tankard's gaps are ${JSON.stringify(gaps)}`);
  // The up-and-down strips: fight 1 (300 s) then fight 2 (100 s), 0.8% apart. Tankard was dead from 250 and not in fight 2;
  // Complete Heal's duration isn't known, so its strip has the time he was there and a mark where it landed.
  const strips = () => bf.locator('tr[data-effect]').evaluateAll((rows) => rows.map((row) => `${row.dataset.effect}: ` +
    [...row.querySelectorAll('.bf-strip > *')].map((p) => p.dataset.kind ? `${p.dataset.kind} ${p.dataset.span}` : `${p.classList[1]}@${p.dataset.at}`).join(', ')));
  const tipOf = async (part) => {
    await part.hover({ force: true });
    const text = await page.locator('.ac-tip:not([hidden])').textContent({ timeout: 5000 }).catch(() => '');
    await page.mouse.move(0, 0);
    return text;
  };
  const same = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`sample: ${what} are ${JSON.stringify(got)}`); };
  same(await strips(), [
    'Shield of Words: up 20:00:00-20:01:00, gap 20:01:00-20:01:40, up 20:01:40-20:02:40, gap 20:02:40-20:03:20, up 20:03:20-20:04:10, ' +
      'dead 20:04:10-20:05:00, away 20:10:00-20:11:40',
    'Complete Heal: there 20:00:00-20:04:10, dead 20:04:10-20:05:00, away 20:10:00-20:11:40, land@20:02:00'], 'Tankard\'s strips');
  const shield = bf.locator('tr[data-effect="Shield of Words"] .bf-strip');
  const placed = await shield.locator('.bf-s').evaluateAll((parts) => parts.map((p) => `${parseFloat(p.style.left).toFixed(2)}+${parseFloat(p.style.width).toFixed(2)}`));
  // 300 of the 400 seconds over 99.2%: 74.4% for fight 1, its first gap from 60 to 100 seconds; fight 2 after the 0.8% apart.
  if (placed[1] !== '14.88+9.92' || placed[6] !== '75.20+24.80') problems.push(`sample: Tankard's Shield of Words strip is placed ${placed.join(' ')}`);
  if (await shield.getAttribute('data-gaps') !== '2') problems.push(`sample: Tankard's Shield of Words strip says ${await shield.getAttribute('data-gaps')} gaps`);
  const shieldTip = await tipOf(shield.locator('.bf-s.gap').nth(1));
  if (shieldTip !== 'Shield of Words down 40s\n20:02:40 – 20:03:20') problems.push(`sample: hovering Tankard's second gap says ${JSON.stringify(shieldTip)}`);
  const deadTip = await tipOf(shield.locator('.bf-s.dead'));
  if (deadTip !== 'Tankard was dead\n20:04:10 – 20:05:00') problems.push(`sample: hovering Tankard's death says ${JSON.stringify(deadTip)}`);
  await bf.locator('.ac-gaps li').first().hover();
  const hot = await bf.locator('.bf-s.gap.hot').evaluateAll((parts) => parts.map((p) => p.dataset.span));
  if (hot.join() !== '20:01:00-20:01:40') problems.push(`sample: hovering the first listed gap lights ${JSON.stringify(hot)}`);
  await page.mouse.move(0, 0);
  await showView(page, 'buffs', { target: 'a stone golem' });
  const mob = await bf.locator('tr[data-effect]').evaluateAll((rows) => rows.map((r) =>
    `${r.dataset.effect}:${r.querySelector('[data-uptime]')?.dataset.uptime ?? '-'}`).join());
  if (mob !== 'Malosini:0.400') problems.push(`sample: the golem's effects are ${mob}`);
  // Down from its wear-off at 150 to fight 1's end, and nothing for fight 2, which it wasn't in.
  const golemGaps = await bf.locator('.ac-gaps li').allInnerTexts();
  if (golemGaps.length !== 1 || !golemGaps[0].includes('down 2m 30s')) problems.push(`sample: the stone golem's gaps are ${JSON.stringify(golemGaps)}`);
  same(await strips(), ['Malosini: before 20:00:00-20:00:30, up 20:00:30-20:02:30, gap 20:02:30-20:05:00, away 20:10:00-20:11:40'], 'the stone golem\'s strips');
  const golemTip = await tipOf(bf.locator('.bf-s.gap'));
  if (golemTip !== 'Malosini down 2m 30s\n20:02:30 – 20:05:00\nIt wore off at 20:02:30.') problems.push(`sample: hovering the stone golem's gap says ${JSON.stringify(golemTip)}`);
  await showView(page, 'buffs', { target: 'a mud golem' });
  const mud = await bf.locator('tr[data-effect]').evaluateAll((rows) => rows.map((r) =>
    `${r.dataset.effect}:${r.querySelector('[data-uptime]')?.dataset.uptime ?? '-'}`).join());
  if (mud !== 'Malosini:0.714') problems.push(`sample: the mud golem's effects are ${mud}`);
  const mudGaps = await bf.locator('.ac-gaps li').allInnerTexts();
  if (mudGaps.length !== 1 || !mudGaps[0].includes('down 10s') || !mudGaps[0].includes('died')) problems.push(`sample: the mud golem's gaps are ${JSON.stringify(mudGaps)}`);
  // Not in fight 1; dead from 40 until Malosini landed again at 70.
  same(await strips(), ['Malosini: away 20:00:00-20:05:00, before 20:10:00-20:10:10, up 20:10:10-20:10:30, gap 20:10:30-20:10:40, ' +
    'dead 20:10:40-20:11:10, up 20:11:10-20:11:40'], 'the mud golem\'s strips');
  const mudTip = await tipOf(bf.locator('.bf-s.gap'));
  if (mudTip !== 'Malosini down 10s\n20:10:30 – 20:10:40\n(until a mud golem died)') problems.push(`sample: hovering the mud golem's gap says ${JSON.stringify(mudTip)}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shoot(page, 'buffs', 'buffs-sample-mob', folder);
  await showView(page, 'buffs', { target: 'Clerica' });
  same(await strips(), ['Brell\'s Stone Balm: there 20:00:00-20:05:00, there 20:10:00-20:11:40, land@20:10:10'], 'Clerica\'s strips');
  const markTip = await tipOf(bf.locator('.bf-m'));
  if (!markTip.startsWith('Brell\'s Stone Balm landed on Clerica')) problems.push(`sample: hovering Clerica's landing mark says ${JSON.stringify(markTip)}`);
  await showView(page, 'buffs', { target: 'Tankard', effect: 'Shield of Words' });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shoot(page, 'buffs', 'buffs-sample', folder);
  await page.close();
  return problems;
}

module.exports = { checkData, countLog, checkViews, checkSample };
