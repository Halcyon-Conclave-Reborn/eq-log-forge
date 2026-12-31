// The segment picker's end-to-end checks (WebForge/wwwroot/segments.js), shared by forge.cjs (the merge page) and
// raidpages.cjs (a shared raid page). The picker is clicked to Everything, each of Raids / Bosses / Trash it offers,
// Kills only, and the second mob of the busiest fight with several; each time its sums (ForgeViews.segments.current())
// must equal the ones worked out here from the segment data alone: damage dealt and taken summed over the picked mobs'
// hits, healing over every fight with something picked, the deaths that go with them, the fights and the picked time.
// Everything must also equal the whole raid's Fights detail. The picker must announce each pick, the Fights list must
// then show just the picked fights and the timeline shade the picked stretches.
// Screenshots: segments.png (everything picked), segments-kills.png (Kills only). Every pick's player breakdowns are
// checked against it too (breakdown.cjs).
const path = require('path');
const breakdown = require('./breakdown.cjs');
const { showView, showPicker } = require('./views.cjs');

const METRICS = ['dealt', 'taken', 'healing'];

const parse = (stamp) => {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(stamp);
  return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
};

// The sums of the mobs on(fight index, mob index) picks.
function expected(seg, on) {
  const logs = seg.logs.length;
  const want = { dealt: new Map(), taken: new Map(), healing: new Map(), fights: [], deaths: 0, seconds: 0 };
  const add = (map, who, row, at) => {
    const key = seg.actors[who].toLowerCase();
    let a = map.get(key);
    if (!a) map.set(key, a = { union: 0, uncertain: 0, low: 0, high: 0, seen: new Array(logs).fill(0) });
    a.union += row[at];
    a.uncertain += row[at + 1];
    a.low += row[at] - row[at + 2];
    a.high += row[at] + row[at + 3];
    for (let i = 0; i < logs; i++) a.seen[i] += row[at + 4 + i];
  };
  const stretches = [];
  seg.fights.forEach((fight, f) => {
    const picked = fight.mobs.map((_, m) => on(f, m));
    if (!picked.some(Boolean)) return;
    want.fights.push(fight.number);
    fight.mobs.forEach((mob, m) => {
      if (!picked[m]) return;
      for (const hit of mob.hits) {
        add(want.dealt, hit[0], hit, 2);
        add(want.taken, hit[1], hit, 2);
      }
      if (!picked.every(Boolean)) stretches.push([parse(mob.start), parse(mob.end)]);
    });
    for (const row of fight.healing) add(want.healing, row[0], row, 1);
    want.deaths += fight.deaths.filter((d) => d[3] < 0 || picked[d[3]]).length;
    if (picked.every(Boolean)) stretches.push([parse(fight.start), parse(fight.end)]);
  });
  stretches.sort((a, b) => a[0] - b[0]);
  const ranges = [];
  for (const [from, to] of stretches) {
    const last = ranges[ranges.length - 1];
    if (last && from <= last[1] + 1000) last[1] = Math.max(last[1], to);
    else ranges.push([from, to]);
  }
  want.ranges = ranges.length;
  want.seconds = ranges.reduce((n, [from, to]) => n + (to - from) / 1000 + 1, 0);
  return want;
}

function compare(label, want, got) {
  const problems = [];
  for (const metric of METRICS) {
    const rows = new Map(got[metric].map((r) => [r.actor.toLowerCase(), r]));
    if (rows.size !== want[metric].size) problems.push(`${label}: ${metric} has ${rows.size} rows, expected ${want[metric].size}`);
    for (const [who, a] of want[metric]) {
      const r = rows.get(who);
      if (!r || r.union !== a.union || r.uncertain !== a.uncertain || r.low !== a.low || r.high !== a.high ||
        r.seen.join() !== a.seen.join()) {
        problems.push(`${label}: ${metric} of ${who} is ${JSON.stringify(r)}, expected ${JSON.stringify(a)}`);
        break;
      }
    }
  }
  if (got.fights.join() !== want.fights.join()) problems.push(`${label}: picked fights ${got.fights.join()}, expected ${want.fights.join()}`);
  if (got.deaths.length !== want.deaths) problems.push(`${label}: ${got.deaths.length} deaths, expected ${want.deaths}`);
  if (got.seconds !== want.seconds) problems.push(`${label}: ${got.seconds} seconds, expected ${want.seconds}`);
  if (got.ranges.length !== want.ranges) problems.push(`${label}: ${got.ranges.length} stretches, expected ${want.ranges}`);
  return problems;
}

// Everything picked must be the whole raid's Fights detail, row for row.
function compareWhole(whole, got) {
  const problems = [];
  for (const metric of METRICS) {
    const rows = whole.metrics.find((m) => m.key === metric)?.rows ?? [];
    const mine = new Map(got[metric].map((r) => [r.actor.toLowerCase(), r]));
    if (rows.length !== mine.size) problems.push(`everything: ${metric} has ${mine.size} rows, the whole raid ${rows.length}`);
    for (const row of rows) {
      const r = mine.get(row.actor.toLowerCase());
      if (!r || r.union !== row.union || r.missing !== row.missing || r.uncertain !== row.uncertain || r.low !== row.low ||
        r.high !== row.high || r.seen.join() !== row.seen.join()) {
        problems.push(`everything: ${metric} of ${row.actor} is ${JSON.stringify(r)}, the whole raid's ${JSON.stringify(row)}`);
        break;
      }
    }
  }
  return problems;
}

async function checkSegments(page, folder) {
  const problems = [];
  const r = {};
  await showView(page, 'summary');
  await showPicker(page);
  await page.waitForSelector('.seg .seg-tree', { timeout: 120000 }).catch(() => {});
  const seg = await page.evaluate(() => window.ForgeViews?.segments?.data());
  if (!seg) return { r, problems: ['no segment picker'] };
  r.bytes = JSON.stringify(seg).length;
  r.fights = seg.fights.length;
  r.attempts = seg.encounters.map((e) => `${e.name}: ${e.attempts.map((a) => `${a.outcome} (${a.label})`).join('; ')}`);
  // Each fight is in its encounter's attempt and in no other.
  const owner = new Map();
  seg.encounters.forEach((e, at) => e.attempts.forEach((a, n) => a.fights.forEach((number) => {
    if (owner.has(number)) problems.push(`fight ${number} is in two attempts`);
    owner.set(number, `${at}/${n + 1}`);
  })));
  for (const f of seg.fights) {
    const mine = f.encounter < 0 ? undefined : `${f.encounter}/${f.attempt}`;
    if (owner.get(f.number) !== mine) problems.push(`fight ${f.number} says ${mine}, its attempt ${owner.get(f.number)}`);
  }

  const leaf = [];
  seg.fights.forEach((f, i) => f.mobs.forEach((_, m) => leaf.push([i, m])));
  const kind = (f) => f.encounter < 0 ? 'trash' : seg.encounters[f.encounter].instance ? 'raids' : 'bosses';
  const busiest = seg.fights.filter((f) => f.mobs.filter((m) => m.name).length >= 2)
    .sort((a, b) => b.events - a.events)[0];
  const picks = [
    { key: 'all', on: () => true },
    ...['raids', 'bosses', 'trash'].map((key) => ({ key, on: (f) => kind(seg.fights[f]) === key })),
    { key: 'kills', on: (f) => !!seg.fights[f].bosses }
  ];
  if (busiest) {
    const f = seg.fights.indexOf(busiest);
    const second = busiest.mobs.findIndex((m, i) => i > busiest.mobs.findIndex((x) => x.name) && m.name);
    picks.push({ key: 'mob', mob: leaf.findIndex(([i, m]) => i === f && m === second), on: (i, m) => i === f && m === second,
      name: busiest.mobs[second].name });
  }
  r.picks = {};
  for (const pick of picks) {
    let button;
    await showPicker(page);
    if (pick.mob !== undefined) {
      // Open the tree until the mob's row is drawn.
      const row = page.locator(`.seg [data-key="mob/${pick.mob}"]`);
      for (let i = 0; i < 10 && !await row.count(); i++) {
        await page.evaluate(() => { for (const b of document.querySelectorAll('.seg button.seg-toggle[aria-expanded="false"]')) b.click(); });
      }
      button = row.locator(':scope > .seg-row button.seg-only');
    } else {
      button = page.locator(`.seg [data-chip="${pick.key}"]`);
      if (!await button.count()) {
        if (pick.key === 'all' || pick.key === 'kills' || seg.fights.some((f) => kind(f) === pick.key) &&
          new Set(seg.fights.map(kind)).size > 1) problems.push(`no ${pick.key} chip`);
        continue;
      }
      if (await button.isDisabled()) continue;
    }
    const sent = page.evaluate(() => new Promise((resolve) =>
      document.addEventListener('forge:select-segments', (e) => resolve(e.detail), { once: true })));
    // A tree row's buttons are clicked in the page: scrolling to one could pin the picker, which folds the tree.
    if (pick.mob !== undefined) await button.evaluate((b) => b.click());
    else await button.click();
    const detail = await sent;
    const got = await page.evaluate(() => window.ForgeViews.segments.current());
    const want = expected(seg, (f, m) => pick.on(f, m));
    const label = pick.name ? `${pick.key} ${pick.name}` : pick.key;
    problems.push(...compare(label, want, got));
    // Each actor's breakdown adds up to their Summary rows (breakdown.cjs).
    problems.push(...await breakdown.checkPick(page, label));
    if (detail.source !== 'segments' || detail.all !== (pick.key === 'all') || detail.fights.join() !== want.fights.join()) {
      problems.push(`${label}: announced ${JSON.stringify({ ...detail, ranges: detail.ranges.length })}`);
    }
    r.picks[label] = { fights: got.fights.length, seconds: got.seconds, stretches: got.ranges.length, deaths: got.deaths.length,
      dealt: got.dealt.reduce((n, a) => n + a.union, 0) };
    if (pick.key === 'all') {
      await showPicker(page);
      const whole = await page.evaluate(() => window.ForgeViews.segments.whole());
      problems.push(...compareWhole(whole, got));
      await page.locator('.seg').screenshot({ path: path.join(folder, 'segments.png') });
      const fights = await breakdown.checkFights(page);
      const clicks = await breakdown.checkClicks(page, folder);
      r.breakdown = { ...fights.r, ...clicks.r };
      problems.push(...fights.problems.map((p) => `breakdown: ${p}`), ...clicks.problems.map((p) => `breakdown: ${p}`));
    } else {
      // The Fights list shows just the picked fights, and the timeline shades the picked stretches.
      const starts = await page.locator('#fights .fight-row:not(.whole)').evaluateAll((rows) => rows.map((row) => row.dataset.start));
      const wanted = want.fights.map((n) => seg.fights[n - 1].start);
      if (starts.join() !== wanted.join()) problems.push(`${label}: Fights lists ${starts.length} fights, not the ${wanted.length} picked`);
      const shaded = await page.locator('#timeline .tl-segments').textContent().catch(() => '');
      if (!shaded.includes(`Shaded: ${want.ranges} stretch`)) problems.push(`${label}: the timeline says "${shaded}"`);
    }
    if (pick.key === 'kills') await showPicker(page);
    if (pick.key === 'kills') await page.locator('.seg').screenshot({ path: path.join(folder, 'segments-kills.png') });
    if (pick.key === 'mob') problems.push(...(await breakdown.checkMob(page, folder, label)).map((p) => `breakdown: ${p}`));
  }
  await showPicker(page);
  await page.locator('.seg [data-chip="all"]').click();
  await page.evaluate(() => window.ForgeViews.segments.expand(false));
  return { r, problems };
}

module.exports = { checkSegments };
