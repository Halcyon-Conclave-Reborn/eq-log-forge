// The timeline graph's end-to-end checks (WebForge/wwwroot/graphs.js), run by forge.cjs (the merge page) and raidpages.cjs
// (a shared raid page), after segments.cjs has picked everything again:
// - the graph sits at the top of the Damage Done, Healing and Damage Taken tabs, above the tab's table, drawing that tab's
//   measure; opening the old Timeline tab ('graphs', with a metric) opens the matching one;
// - each fight's graphs (graphs-N.json) add up, over the whole fight, exactly to every actor's row in the Fights view's
//   detail of that fight, and mob by mob to the segment picker's rows;
// - the table under the graph, unzoomed, equals the Summary (ForgeViews.segments.current()) for every metric, also for
//   the Kills pick, and its rates use the Summary's seconds; with pets in their owners (pets.js) it still adds up to the
//   same, each owner's row holding its own pets (the raw checks run with the pets apart and their deaths shown);
// - dragging over the graph announces a 'forge:select-range' from 'graphs', and the table then equals the buckets inside
//   that range added up here from the raw files;
// - a range another view announces (one fight) is followed: the table equals that fight's Fights detail; Clear zoom
//   goes back to everything;
// - one death or kill mark per Summary death, one fold between each two fights, and a tooltip on hover;
// - with players' lines drawn, the raid total has its own right-hand scale and the players' lines fill the left one.
// Screenshots: graphs-1280.png, graphs-1920.png (everything), graphs-hover.png (a tooltip), graphs-zoom.png (after the drag),
// graphs-healing.png (one fight followed).
const path = require('path');
const { showView, showPicker } = require('./views.cjs');

const METRICS = ['dealt', 'taken', 'healing'];
const TABS = { dealt: 'damageDone', healing: 'healing', taken: 'damageTaken' };

const ready = (page) => page.waitForFunction(() => window.ForgeViews?.graphs?.ready?.(), null, { timeout: 120000 });

// The tab of a measure opened; the graph then draws it.
async function metricTab(page, metric) {
  await showView(page, TABS[metric]);
  await page.waitForFunction((m) => window.ForgeViews.graphs.table()?.metric === m, metric, { timeout: 60000 }).catch(() => {});
}

// Where the graph is with the tab open: at the top of its panel, right above the tab's table, drawing its measure.
async function docking(page, metric) {
  await metricTab(page, metric);
  await ready(page);
  return page.evaluate(({ metric, tab }) => {
    const graph = document.getElementById('graphs-view');
    const panel = document.getElementById(`panel-${tab}`);
    const views = [...panel.querySelectorAll(':scope > [data-view], :scope > [data-views]')];
    const out = { inPanel: graph.parentNode === panel, first: views[0] === graph, above: graph.nextElementSibling?.id ?? null,
      metric: window.ForgeViews.graphs.table()?.metric ?? null, title: graph.querySelector('.gr-head h2')?.textContent ?? '',
      shown: !graph.hidden && graph.getBoundingClientRect().height > 0 };
    out.ok = out.inPanel && out.first && out.above === `${tab}-view` && out.metric === metric && out.shown;
    return out;
  }, { metric, tab: TABS[metric] });
}

// The table against the Summary, for each metric (all in the page; only the differences come back).
async function againstSummary(page, label) {
  const out = [];
  for (const metric of METRICS) {
    await metricTab(page, metric);
    await ready(page);
    const found = await page.evaluate((metric) => {
      const t = window.ForgeViews.graphs.table();
      const s = window.ForgeViews.segments.current();
      const problems = [];
      if (t.range) problems.push(`zoomed to ${JSON.stringify(t.range)}`);
      if (t.seconds !== s.seconds) problems.push(`${t.seconds} seconds, the Summary ${s.seconds}`);
      const want = new Map(s[metric].filter((r) => r.union).map((r) => [r.actor, r.union]));
      const got = new Map(t.rows.map((r) => [r.actor, r.amount]));
      if (got.size !== want.size) problems.push(`${got.size} rows, the Summary ${want.size}`);
      for (const [who, amount] of want) {
        if (got.get(who) !== amount) { problems.push(`${who}: ${got.get(who)}, the Summary ${amount}`); break; }
      }
      return problems;
    }, metric);
    out.push(...found.map((p) => `${label}: ${metric}: ${p}`));
  }
  return out;
}

// Every actor's amounts inside [start, end] (reference clock, both ends in), added up from the raw files here.
async function rangeSums(page, metric, start, end) {
  return page.evaluate(async ({ metric, start, end }) => {
    const parse = (s) => { const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(s); return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]); };
    const pick = window.ForgeViews.segments.breakdown();
    const a = parse(start), b = parse(end);
    const sums = {};
    let seconds = 0;
    for (const f of pick.fights) {
      const g = await pick.call('graphs', { number: f.number });
      const from = parse(g.start), last = from + (g.seconds - 1) * 1000;
      seconds += Math.max(0, (Math.min(b, last) - Math.max(a, from)) / 1000 + 1);
      const mob = metric !== 'healing';
      for (const row of g[metric]) {
        if (mob && f.mobs && !f.mobs.includes(row[1])) continue;
        let at = 0;
        for (let i = mob ? 2 : 1; i < row.length; i++) {
          if (row[i] < 0) { at -= row[i]; continue; }
          const t = from + at * g.step * 1000;
          if (t >= a && t <= b) sums[g.names[row[0]]] = (sums[g.names[row[0]]] ?? 0) + row[i];
          at++;
        }
      }
    }
    return { sums, seconds };
  }, { metric, start, end });
}

function compareSums(label, table, want) {
  const problems = [];
  const got = new Map(table.rows.map((r) => [r.actor, r.amount]));
  const wanted = Object.entries(want).filter(([, v]) => v);
  if (got.size !== wanted.length) problems.push(`${label}: ${got.size} rows, ${wanted.length} expected`);
  for (const [who, amount] of wanted) {
    if (got.get(who) !== amount) { problems.push(`${label}: ${who} ${got.get(who)}, expected ${amount}`); break; }
  }
  return problems;
}

async function checkGraphs(page, folder) {
  const problems = [];
  const r = {};
  if (!await page.evaluate(() => !!window.ForgeViews?.segments?.breakdown?.())) return { r, problems: ['nothing picked'] };
  await showView(page, 'damageDone');
  await page.locator('#graphs-view').scrollIntoViewIfNeeded();
  await ready(page);
  if (await page.evaluate(() => window.ForgeViews.graphs.isOld())) return { r, problems: ['the graphs say the raid was merged before them'] };
  // Start from everything, whatever another view picked before.
  if (await page.locator('#graphs-view .gr-clear').isVisible()) await page.locator('#graphs-view .gr-clear').click();
  // The raw figures: every pet on its own line and every pet's death marked (pets.js), as the files have them; the
  // reader's settings again at the end.
  const petsWere = await page.evaluate(() => {
    const p = window.ForgeViews.pets;
    if (!p?.known()) return null;
    const was = { separate: p.separate(), deaths: p.deaths() };
    p.set({ separate: true, deaths: true });
    return was;
  });
  if (petsWere) await ready(page);

  // At the top of each of its tabs, and the old Timeline tab opening the one its metric names.
  r.docking = {};
  for (const metric of METRICS) {
    const d = await docking(page, metric);
    r.docking[metric] = d.title;
    if (!d.ok) problems.push(`on the ${TABS[metric]} tab the graph is ${JSON.stringify(d)}`);
  }
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: 'graphs', metric: 'taken' } })));
  const alias = await page.evaluate(() => ({ tab: window.ForgeViews.tabs.current(), address: new URLSearchParams(location.search).get('tab') }));
  if (alias.tab !== 'damageTaken' || alias.address !== 'damageTaken') problems.push(`opening the old Timeline tab gave ${JSON.stringify(alias)}`);
  await metricTab(page, 'dealt');

  // Each fight's files against the Fights detail and the picker's mob rows.
  const files = await page.evaluate(async () => {
    const out = [];
    const seg = window.ForgeViews.segments.data();
    const { call } = window.ForgeViews.segments.breakdown();
    let bytes = 0, largest = 0, marks = 0, step = 1;
    const decode = (row, from) => { let n = 0; for (let i = from; i < row.length; i++) if (row[i] > 0) n += row[i]; return n; };
    for (const f of seg.fights) {
      const g = await call('graphs', { number: f.number });
      const size = JSON.stringify(g).length;
      bytes += size;
      largest = Math.max(largest, size);
      marks += g.marks.length;
      step = Math.max(step, g.step);
      if (g.start !== f.start) out.push(`fight ${f.number}: the graphs start ${g.start}, the fight ${f.start}`);
      const detail = await call('fight', { start: f.start, end: f.end });
      for (const metric of ['dealt', 'taken', 'healing']) {
        const mine = new Map();
        for (const row of g[metric]) {
          const who = g.names[row[0]].toLowerCase();
          mine.set(who, (mine.get(who) ?? 0) + decode(row, metric === 'healing' ? 1 : 2));
        }
        const want = new Map((detail.metrics.find((m) => m.key === metric)?.rows ?? []).filter((x) => x.union).map((x) => [x.actor.toLowerCase(), x.union]));
        for (const [who, amount] of mine) if (!amount) mine.delete(who);
        if (mine.size !== want.size) out.push(`fight ${f.number}: ${metric} has ${mine.size} actors, Fights ${want.size}`);
        for (const [who, amount] of want) {
          if (mine.get(who) !== amount) { out.push(`fight ${f.number}: ${metric} of ${who} adds up to ${mine.get(who)}, Fights says ${amount}`); break; }
        }
      }
      // Mob by mob: the picker's hits ([actor, target, union, ...]).
      f.mobs.forEach((m, index) => {
        const want = new Map();
        for (const h of m.hits) want.set(seg.actors[h[0]], (want.get(seg.actors[h[0]]) ?? 0) + h[2]);
        const got = new Map();
        for (const row of g.dealt) if (row[1] === index) got.set(g.names[row[0]], (got.get(g.names[row[0]]) ?? 0) + decode(row, 2));
        for (const [who, amount] of want) {
          if (amount && got.get(who) !== amount) { out.push(`fight ${f.number} mob ${index}: ${who} dealt ${got.get(who)}, the picker ${amount}`); break; }
        }
      });
      if (out.length > 20) break;
    }
    return { problems: out, r: { fights: seg.fights.length, bytes, largest, marks, step } };
  });
  problems.push(...files.problems);
  r.files = files.r;

  // Include the mobs, as the Summary rows do (the pets are apart, above).
  const option = (name) => page.locator(`#graphs-view input[data-option="${name}"]`);
  if (!await option('mobs').isChecked()) await option('mobs').check();
  problems.push(...await againstSummary(page, 'everything'));

  // The marks and folds.
  const counted = await page.evaluate(() => ({
    deaths: document.querySelectorAll('#graphs-view .gr-mark[data-kind="death"]').length,
    folds: document.querySelectorAll('#graphs-view .gr-fold').length,
    kills: document.querySelectorAll('#graphs-view .gr-mark[data-kind="kill"]').length,
    summary: window.ForgeViews.segments.current().deaths.length,
    fights: window.ForgeViews.segments.current().fights.length
  }));
  r.marks = counted;
  // The Summary's deaths are the raid's (death marks) and the NPCs' (kill marks).
  if (counted.deaths + counted.kills !== counted.summary) problems.push(`${counted.deaths} death and ${counted.kills} kill marks, the Summary ${counted.summary} deaths`);
  if (counted.folds !== counted.fights - 1) problems.push(`${counted.folds} folds between ${counted.fights} fights`);

  // The Summary tab's graph, where the page has one (raid.html): at the top of the tab, its three totals equal to the
  // Summary's cards (players and pets: everyone but the picker's mobs), over the Summary's seconds, each a button that
  // hides or shows its line.
  if (await page.evaluate(() => (document.getElementById('graphs-view').dataset.views ?? '').split(' ').includes('summary'))) {
    await showView(page, 'summary');
    await page.waitForFunction(() => window.ForgeViews.graphs.table()?.metric === 'summary', null, { timeout: 60000 }).catch(() => {});
    await page.locator('#graphs-view').scrollIntoViewIfNeeded();
    await ready(page);
    const sum = await page.evaluate((metrics) => {
      const graph = document.getElementById('graphs-view');
      const panel = document.getElementById('panel-summary');
      const views = [...panel.querySelectorAll(':scope > [data-view], :scope > [data-views]')];
      const s = window.ForgeViews.segments.current();
      const mobs = window.ForgeViews.segments.mobActors();
      const want = Object.fromEntries(metrics.map((m) => [m, s[m].reduce((n, r) => n + (mobs.has(r.actor) ? 0 : r.union), 0)]));
      // The cards themselves, while they count players and pets only.
      const cards = document.querySelector('#summary-view .seg-mobs')?.checked ? null : Object.fromEntries(metrics.map((m) => {
        const digits = (document.querySelector(`#summary-view [data-stat="${m}"]`)?.title ?? '').replace(/\D/g, '');
        return [m, digits === '' ? null : Number(digits)];
      }));
      return { first: views[0] === graph, table: window.ForgeViews.graphs.table(), seconds: s.seconds, want, cards,
        title: graph.querySelector('.gr-head h2')?.textContent ?? '', lines: graph.querySelectorAll('.gr-line.sum').length,
        buttons: graph.querySelectorAll('.gr-sum[aria-pressed="true"]').length };
    }, METRICS);
    r.summaryGraph = { title: sum.title, totals: sum.table?.totals, cards: sum.cards, lines: sum.lines };
    if (!sum.first) problems.push('the Summary graph is not at the top of the Summary tab');
    if (sum.table?.metric !== 'summary') problems.push(`on the Summary tab the graph draws ${sum.table?.metric}`);
    else {
      if (sum.table.seconds !== sum.seconds) problems.push(`the Summary graph's ${sum.table.seconds} seconds, the Summary ${sum.seconds}`);
      for (const metric of METRICS) {
        if (sum.table.totals[metric] !== sum.want[metric]) problems.push(`the Summary graph's ${metric} ${sum.table.totals[metric]}, the Summary's ${sum.want[metric]}`);
        if (sum.cards && sum.cards[metric] !== sum.want[metric]) problems.push(`the Summary's ${metric} card says ${sum.cards[metric]}, its rows ${sum.want[metric]}`);
      }
    }
    if (sum.lines !== 3 || sum.buttons !== 3) problems.push(`the Summary graph draws ${sum.lines} lines with ${sum.buttons} totals on`);
    await page.locator('#graphs-view .gr-sum[data-sum="taken"]').click();
    const off = await page.evaluate(() => ({ lines: document.querySelectorAll('#graphs-view .gr-line.sum').length,
      pressed: document.querySelector('#graphs-view .gr-sum[data-sum="taken"]').getAttribute('aria-pressed') }));
    if (off.lines !== 2 || off.pressed !== 'false') problems.push(`switching off Damage taken left ${JSON.stringify(off)}`);
    await page.locator('#graphs-view').screenshot({ path: path.join(folder, 'graphs-summary.png') });
    await page.locator('#graphs-view .gr-sum[data-sum="taken"]').click();
  }

  // Pets in their owners' lines (pets.js, when the raid names them): the same total, and each row's pets its own.
  await metricTab(page, 'dealt');
  if (petsWere) {
    const apart = await page.evaluate(() => window.ForgeViews.graphs.table());
    await page.evaluate(() => window.ForgeViews.pets.set({ separate: false }));
    await ready(page);
    const together = await page.evaluate(() => {
      const t = window.ForgeViews.graphs.table();
      const p = window.ForgeViews.pets;
      return { ...t, strays: t.rows.filter((x) => x.pets.some((pet) => p.ownerOf(pet) !== x.actor) || (x.pets.length && x.owner))
        .map((x) => x.actor) };
    });
    const sum = (t) => t.rows.reduce((n, x) => n + x.amount, 0);
    if (sum(together) !== sum(apart)) problems.push(`with pets in their owners the damage done adds up to ${sum(together)}, apart ${sum(apart)}`);
    const folded = together.rows.reduce((n, x) => n + x.pets.length, 0);
    // An owner who did none of it themselves has a row only for their pets.
    const had = new Set(apart.rows.map((x) => x.actor));
    const added = together.rows.filter((x) => x.pets.length && !had.has(x.actor)).length;
    if (together.rows.length + folded - added !== apart.rows.length) {
      problems.push(`with pets in their owners ${together.rows.length} rows hold ${folded} pets, apart ${apart.rows.length} rows`);
    }
    if (together.strays.length) problems.push(`graph rows holding pets not theirs: ${together.strays.slice(0, 5).join(', ')}`);
    r.petsFolded = { rows: together.rows.length, pets: folded, apart: apart.rows.length };
    await page.evaluate(() => window.ForgeViews.pets.set({ separate: true }));
    await ready(page);
  }

  // Screenshots at two widths, everything picked.
  const size = page.viewportSize();
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(300);
    await page.locator('#graphs-view').scrollIntoViewIfNeeded();
    await page.locator('#graphs-view').screenshot({ path: path.join(folder, `graphs-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.waitForTimeout(300);

  // Hover: a tooltip.
  const plot = page.locator('#graphs-view .gr-hit');
  await plot.scrollIntoViewIfNeeded();
  const box = await plot.boundingBox();
  // Players' lines and the raid total: the total on its own right-hand scale, and the left scale fits the players
  // (their highest point in the top half of the plot).
  const scales = await page.evaluate(() => {
    const view = document.querySelector('#graphs-view');
    const hit = view.querySelector('.gr-hit');
    const top = +hit.getAttribute('y'), height = +hit.getAttribute('height');
    let high = Infinity;
    for (const line of view.querySelectorAll('.gr-line:not(.total)'))
      for (const [, , y] of (line.getAttribute('d') || '').matchAll(/[ML]([\d.]+) ([\d.]+)/g)) high = Math.min(high, +y);
    return { players: view.querySelectorAll('.gr-line:not(.total)').length, right: view.querySelectorAll('.gr-right').length,
      own: !!view.querySelector('.gr-line.total.own'), reach: Number.isFinite(high) ? (top + height - high) / height : null };
  });
  r.scales = scales;
  if (scales.players) {
    if (!scales.own || !scales.right) problems.push('the raid total is not on its own scale beside the players\' lines');
    if (scales.reach !== null && scales.reach < 0.5) problems.push(`the players' highest point reaches only ${Math.round(scales.reach * 100)}% of the plot`);
  }  // Hover the raid total's highest point (the x in the svg's own pixels), or the middle when there's no line.
  const peak = await page.evaluate(() => {
    const d = document.querySelector('#graphs-view .gr-line.total')?.getAttribute('d') || '';
    let best = null;
    for (const [, x, y] of d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)) if (!best || +y < best[1]) best = [+x, +y];
    const svg = document.querySelector('#graphs-view .gr-svg')?.getBoundingClientRect();
    return best && svg ? best[0] + svg.x : null;
  });
  const hx = peak ?? box.x + box.width * 0.45;
  await page.mouse.move(hx - 3, box.y + box.height / 2);
  await page.mouse.move(hx, box.y + box.height / 2);
  const tip = await page.locator('.gr-tip').innerText().catch(() => '');
  r.tooltip = tip.split('\n')[0];
  if (!/\d\d:\d\d:\d\d/.test(tip)) problems.push(`hovering the graph shows "${tip}"`);
  const section = await page.locator('#graphs-view').boundingBox();
  await page.screenshot({ path: path.join(folder, 'graphs-hover.png'),
    clip: { x: section.x, y: Math.max(0, box.y - 120), width: section.width, height: box.height + 260 } });

  // Drag to zoom: the range sent, and the table over it.
  const sent = page.evaluate(() => new Promise((resolve) => {
    const on = (e) => { if (e.detail?.source === 'graphs') { document.removeEventListener('forge:select-range', on); resolve(e.detail); } };
    document.addEventListener('forge:select-range', on);
    setTimeout(() => resolve(null), 10000);
  }));
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height / 2, { steps: 5 });
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  const range = await sent;
  if (!range) problems.push('dragging over the graph announced no range');
  else {
    r.zoom = { start: range.start, end: range.end };
    for (const metric of METRICS) {
      await metricTab(page, metric);
      const table = await page.evaluate(() => window.ForgeViews.graphs.table());
      if (JSON.stringify(table.range) !== JSON.stringify({ start: range.start, end: range.end })) {
        problems.push(`after the drag the table covers ${JSON.stringify(table.range)}, not the range sent`);
      }
      const want = await rangeSums(page, metric, range.start, range.end);
      if (table.seconds !== want.seconds) problems.push(`zoomed ${metric}: ${table.seconds} seconds, expected ${want.seconds}`);
      problems.push(...compareSums(`zoomed ${metric}`, table, want.sums));
      if (metric === 'dealt') await page.locator('#graphs-view').screenshot({ path: path.join(folder, 'graphs-zoom.png') });
    }
  }

  // Another view's range: the longest picked fight, whose Fights detail the table then equals.
  const fight = await page.evaluate(() => {
    const seg = window.ForgeViews.segments.data();
    const numbers = new Set(window.ForgeViews.segments.current().fights);
    const long = (x) => Date.parse(x.end) - Date.parse(x.start);
    const f = seg.fights.filter((x) => numbers.has(x.number)).sort((a, b) => long(b) - long(a))[0];
    return f && { number: f.number, start: f.start, end: f.end };
  });
  if (fight) {
    await page.evaluate((f) => document.dispatchEvent(new CustomEvent('forge:select-range',
      { detail: { start: f.start, end: f.end, source: 'e2e' } })), fight);
    for (const metric of METRICS) {
      await metricTab(page, metric);
      const got = await page.evaluate(async ({ f, metric }) => {
        const table = window.ForgeViews.graphs.table();
        const detail = await window.ForgeViews.segments.breakdown().call('fight', { start: f.start, end: f.end });
        return { table, want: Object.fromEntries((detail.metrics.find((m) => m.key === metric)?.rows ?? []).map((x) => [x.actor, x.union])),
          seconds: detail.seconds ?? null };
      }, { f: fight, metric });
      const followed = got.table.range && got.table.range.start === fight.start && got.table.range.end === fight.end;
      const all = await page.evaluate(() => window.ForgeViews.segments.current().fights.length);
      if (!followed && all > 1) problems.push(`fight ${fight.number}'s range wasn't followed: the table covers ${JSON.stringify(got.table.range)}`);
      // Fights spells actors its own way; compare by lower case.
      const lower = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]));
      problems.push(...compareSums(`fight ${fight.number}'s ${metric}`, { rows: got.table.rows.map((x) => ({ actor: x.actor.toLowerCase(), amount: x.amount })) }, lower(got.want)));
    }
    r.followed = fight.number;
    await metricTab(page, 'healing');
    await page.locator('#graphs-view').screenshot({ path: path.join(folder, 'graphs-healing.png') });
  }

  // Clear zoom: everything again.
  const clear = page.locator('#graphs-view .gr-clear');
  if (await clear.isVisible()) await clear.click();
  problems.push(...await againstSummary(page, 'after Clear zoom'));

  // The Kills pick, if there is one. The picker folds while pinned, so it's shown whole before its chips are clicked.
  const kills = page.locator('.seg [data-chip="kills"]');
  if (await kills.count() && !await kills.isDisabled()) {
    await showPicker(page);
    await kills.click();
    await page.waitForTimeout(200);
    await ready(page);
    await page.waitForFunction(() => {
      const t = window.ForgeViews.graphs.table(), s = window.ForgeViews.segments.current();
      return t && s && t.seconds === s.seconds;
    }, null, { timeout: 60000 }).catch(() => {});
    problems.push(...await againstSummary(page, 'kills'));
    r.kills = await page.evaluate(() => window.ForgeViews.segments.current().fights.length);
    await showPicker(page);
    await page.locator('.seg [data-chip="all"]').click();
    await page.waitForTimeout(200);
  }
  await metricTab(page, 'dealt');
  await option('mobs').uncheck();
  if (petsWere) {
    await page.evaluate((was) => window.ForgeViews.pets.set(was), petsWere);
    await ready(page);
  }
  if (size) await page.setViewportSize(size);
  return { r, problems };
}

module.exports = { checkGraphs };
