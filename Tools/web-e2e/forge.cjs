// End-to-end check of the web Forge in headless Edge against the command-line Forge, on real logs.
// node Tools/web-e2e/forge.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]
//   SITE_FOLDER: the published wwwroot (dotnet publish WebForge -o X  ->  X/wwwroot)
//   CONFIG: defaults to Tools/local.json; uses its "webForge" section (see Tools/local.example.json).
// Each case adds its renamed logs, then the rest plus a broken zip (which must be named in an error while the rest
// load), answers "Whose log is …?" with the suggested name, picks the reference character and its newest raid, merges,
// and downloads the master log. The command-line Forge merges the same files over the same times (renamed logs are
// copied to eqlog_<Character>_<server>.txt for it) and the two files must be identical. After the merge the coverage
// timeline must have one row per lined-up log, and the Fights view must list fights and show damage rows for the one
// with the most combat (fights.png). A range dragged on the timeline must open in Fights, and the fight chosen in Fights
// must be marked on the timeline. The Loot view must draw without an error, and show a case's optional "loot" cards
// ({ "Items": "51" }); clicking its first chest must pick that chest's stretch on the timeline and in Fights (loot.png).
// Encounters must list exactly the case's optional "encounters" bosses ({ name, zone, raid, attempts, killed }, same rows
// in the same order, killed: null for "Not killed"); clicking the first must pick its fight on the timeline and in Fights
// (encounters.png), and the copied summary note must name each expected kill. The segment picker's sums must add up
// (segments.cjs; segments.png, segments-kills.png), and so must every pick's player breakdowns, which must also match each
// fight's detail in Fights (breakdown.cjs; breakdown-*.png). The fight bar must say what's picked in words, and its strip
// of fights, Previous and Next, ← and → and Whole raid must pick what they say (navigation.cjs; nav.png, nav-pinned.png).
// Each view is read in its tab of the report, every tab must open, the Damage Done, Healing and Damage Taken tables must
// match the Summary, and Back/Forward must step through the tabs and open rows (tabs.cjs; tab-*.png, meter-*.png).
// Choosing a boss must also pick its fights in the fight picker.
// Each pet must be counted in its owner's row in the Summary and those tables, with the same totals, and apart with "Show
// pets separately"; pets' deaths must be left out of every count until "Show pet deaths"; guild hall addresses must show
// as "Guild Hall" (pets.cjs; pets-*.png; a raider's own case from Tools/local-data/pets.json, in pets-private).
// The Deaths tab's timelines must match the downloaded master log (deaths.cjs; deaths.png, deaths-detail.png). The Events
// tab's rows must be the downloaded master log's lines fight by fight, and its filters and clicks must work (events.cjs;
// events-1280.png, events-1920.png). Healing's Overheal and Overheal % must be what the breakdowns and the master log
// give (overheal.cjs; overheal-*.png).
// The Abilities and Buffs & Debuffs tabs must add up to each fight's actions, whose spells begun must be the downloaded
// master log's cast lines, and draw a constructed fight with effects as worked out by hand (actions.cjs; abilities*.png,
// buffs*.png).
// The Crowd Control tab's mez breaks and landings must be the downloaded master log's, and its filters and Events links
// must work; a raider's own case, local-data/mez.json beside CONFIG, must show exactly its logs' (cc.cjs; cc.png,
// mez/cc-1280.png, mez/cc-1920.png).
// The Tanking tab must add up to each fight's tanking, agree with its actions and the downloaded master log's melee swings,
// taunts and aggro landings, and show a case's facts; so must the facts file's extra cases (tanking.cjs; tanking*.png).
// The Abilities tab's spell value, "used by most others of their class" and healing, and the Class column and class row of
// the Damage Done, Healing and Damage Taken tables, must be what each fight's roles data, actions and breakdowns give,
// worked out again on their own, and draw a constructed raid as worked out by hand (roles.cjs; roles-*.png, meter-class*.png).
// A made-up raid's Loot view must list its spell runes on their own, out of the need count, with its keys and the items
// never looted, as worked out by hand; no case's Loot view may show a stray null, undefined or NaN; a case named in the
// private Tools/local-data/loot.json must flag the items never looted that it lists (loot.cjs; loot-sample-*.png).
// The Support tab's buffers and groups must be each fight's support data summed again on their own, that data must keep
// the engine's rules for groups, gifts and casts, and its exact proc damage can't be more than the downloaded master log's
// lines of those procs; the first case drops a broken raid dump (refused) and a made-up one of its own groups beside its
// logs (placed on the raid's clock, its groups exact and its classes known), then removes it; a raider's own case,
// local-data/support.json beside CONFIG, must show the numbers it expects (support.cjs; support-*.png, dumps.png,
// support/support-own-*.png).
const { chromium } = require('playwright-core');
const { execFileSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { checkSegments } = require('./segments.cjs');
const { checkNavigation } = require('./navigation.cjs');
const { checkEvents } = require('./events.cjs');
const { checkTabs, checkDeathBadge } = require('./tabs.cjs');
const { showView } = require('./views.cjs');
const { checkDeaths } = require('./deaths.cjs');
const { checkOverheal } = require('./overheal.cjs');
const { checkGraphs } = require('./graphs.cjs');
const { checkPets, checkPetsPrivate } = require('./pets.cjs');
const actions = require('./actions.cjs');
const cc = require('./cc.cjs');
const tanking = require('./tanking.cjs');
const roles = require('./roles.cjs');
const loot = require('./loot.cjs');
const support = require('./support.cjs');

const [site, out, configPath = path.join(__dirname, '..', 'local.json')] = process.argv.slice(2);
if (!site || !out) throw new Error('Usage: node forge.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]');
const { cases } = JSON.parse(fs.readFileSync(configPath, 'utf8')).webForge;
const root = path.join(__dirname, '..', '..');
const cli = path.join(root, 'Cli', 'bin', 'Release', 'net10.0', 'Forge.Cli.dll');
const dotnet = path.join(os.homedir(), '.dotnet', process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.json': 'application/json' };

// A case's "encounters" (one or a list of { name, zone, raid, attempts, killed }) must be exactly the rows shown: same
// rows, same order, no extras. A row's "result" text (when read from the page) must say "Killed hh:mm:ss" or, for
// killed: null, "Not killed".
function encounterProblems(c, rows) {
  if (!('encounters' in c)) return [];
  const expected = [c.encounters].flat();
  const keys = ['name', 'zone', 'raid', 'attempts', 'killed'];
  const value = (v) => v === '' || v === undefined ? null : v;
  const problems = [];
  if (rows.length !== expected.length) {
    problems.push(`${c.name}: Encounters shows ${rows.length} rows (${rows.map((r) => r.name).join(', ')}), not ${expected.length}`);
  }
  expected.forEach((want, i) => {
    const row = rows[i];
    if (!row) return;
    if (keys.some((k) => k in want && value(want[k]) !== value(row[k]))) {
      problems.push(`${c.name}: Encounters row ${i + 1} is ${JSON.stringify(Object.fromEntries(keys.map((k) => [k, value(row[k])])))}, not ${JSON.stringify(want)}`);
    }
    if ('result' in row && 'killed' in want) {
      const says = want.killed ? `Killed ${want.killed.slice(11)}` : 'Not killed';
      if (row.result !== says) problems.push(`${c.name}: Encounters row ${i + 1} says "${row.result}", not "${says}"`);
    }
  });
  return problems;
}

function native(c, start, end, folder) {
  const inputs = path.join(folder, 'native-input');
  fs.mkdirSync(inputs, { recursive: true });
  const files = c.files.map((file) => {
    const who = c.identities?.[path.basename(file)];
    if (!who) return file;
    const copy = path.join(inputs, `eqlog_${who.character}_${who.server}.txt`);
    fs.copyFileSync(file, copy);
    return copy;
  });
  const target = path.join(folder, 'native');
  fs.rmSync(target, { recursive: true, force: true });
  const text = execFileSync(dotnet, [cli, c.reference, start, end, target, ...files], { encoding: 'utf8' });
  const master = fs.readdirSync(target).find((name) => name.endsWith('.txt'));
  return { text: text.trim().split(/\r?\n/), bytes: fs.readFileSync(path.join(target, master)), name: master };
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const server = http.createServer((req, res) => {
    let file = path.join(site, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  }).listen(0);
  const base = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const results = {};
  const problems = [];

  for (const c of cases) {
    const folder = path.join(out, c.name.replace(/\W+/g, '-'));
    fs.mkdirSync(folder, { recursive: true });
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1100, height: 1000 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push(`${c.name}: page error ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) problems.push(`${c.name}: ${m.text()}`); });
    const r = { name: c.name };
    const idle = () => page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 600000 });
    let t = Date.now();
    await page.goto(base);
    await page.waitForSelector('#engine', { state: 'hidden', timeout: 120000 });
    r.engineSeconds = (Date.now() - t) / 1000;

    t = Date.now();
    const broken = path.join(folder, 'broken.zip');
    fs.writeFileSync(broken, 'not a zip');
    // Renamed logs go in first, on their own, so their guess has to come from the logs added after them.
    const renamed = c.files.filter((file) => c.identities?.[path.basename(file)]);
    if (renamed.length) {
      await page.setInputFiles('#pick-files', renamed);
      await idle();
    }
    await page.setInputFiles('#pick-files', [...c.files.filter((file) => !renamed.includes(file)), broken]);
    await idle();
    r.addSeconds = (Date.now() - t) / 1000;
    r.addStatus = await page.locator('#status').innerText();
    if (!r.addStatus.includes("Couldn't read broken.zip")) problems.push(`${c.name}: no error for broken.zip`);
    r.hints = [];
    for (const [file, who] of Object.entries(c.identities ?? {})) {
      const row = page.locator('.source.unknown').filter({ hasText: file });
      r.hints.push(await row.locator('.identity p').innerText());
      const suggested = await row.locator('.identity input').first().inputValue();
      if (suggested !== who.character) problems.push(`${c.name}: suggested ${suggested || 'nobody'} for ${file}, expected ${who.character}`);
      await row.locator('.identity input').first().fill(who.character);
      await row.locator('.identity input').nth(1).fill(who.server);
      await row.locator('button[type=submit]').click();
      await idle();
    }
    r.sources = await page.locator('#sources .source').evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, ' ').trim()));
    await page.selectOption('#reference', c.reference);
    await idle();
    r.sessions = (await page.locator('#sessions .title').allTextContents()).slice(0, 3);
    const start = await page.inputValue('#start');
    const end = await page.inputValue('#end');
    r.window = `${start} – ${end}`;
    for (const [box, label] of [['#start', 'From'], ['#end', 'To']]) {
      if (!(await page.locator(box).isVisible())) problems.push(`${c.name}: the ${label} box is hidden`);
    }

    if (c.cancel) {
      // Cancel part-way through a merge, then again while the engine restarts: the page must end up with the same files
      // and answers, unlocked.
      await page.click('#build');
      await page.waitForSelector('#working', { state: 'visible' });
      await page.waitForTimeout(1500);
      const during = await page.evaluate(async () => {
        document.getElementById('cancel').click();
        await new Promise((resolve) => setTimeout(resolve, 50));
        const text = document.querySelector('#working span').textContent;
        document.getElementById('cancel').click();
        return text;
      });
      if (during !== 'Restarting…') problems.push(`${c.name}: the second Cancel came during "${during}", not the restart`);
      await idle();
      r.afterCancel = { status: await page.locator('#status').innerText(), sources: await page.locator('#sources .source').count(),
        unknown: await page.locator('.source.unknown').count(), window: `${await page.inputValue('#start')} – ${await page.inputValue('#end')}` };
      if (r.afterCancel.sources !== r.sources.length || r.afterCancel.unknown !== 0) {
        problems.push(`${c.name}: after cancelling twice the page lists ${r.afterCancel.sources} logs (${r.afterCancel.unknown} unanswered)`);
      }
    }

    t = Date.now();
    await page.click('#build');
    await page.waitForSelector('#report', { state: 'visible', timeout: 600000 });
    await idle();
    r.mergeSeconds = (Date.now() - t) / 1000;
    const badge = await checkDeathBadge(page);
    r.deathBadge = badge.r;
    for (const p of badge.problems) problems.push(`${c.name}: ${p}`);
    await showView(page, 'logs');
    r.cards = await page.locator('#cards .metric').evaluateAll((cards) => cards.map((card) => card.innerText.replace(/\s+/g, ' ')));
    r.clocks = await page.locator('#clocks tbody tr').evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, ' ').trim()));
    r.status = await page.locator('#result-status').innerText();

    // The coverage timeline: one row per log that lined up, and dragging across it picks a time range.
    t = Date.now();
    await page.waitForSelector('#timeline .tl-row', { timeout: 120000 });
    r.timelineSeconds = (Date.now() - t) / 1000;
    const aligned = await page.locator('#clocks tbody tr').evaluateAll((rows) => rows
      .filter((row) => row.cells[1].innerText.trim() !== 'not lined up').map((row) => row.cells[0].innerText.trim()).sort());
    r.timelineRows = await page.locator('#timeline .tl-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-name')).sort());
    if (JSON.stringify(r.timelineRows) !== JSON.stringify(aligned)) {
      problems.push(`${c.name}: the timeline has rows for ${r.timelineRows.join(', ')}, but ${aligned.join(', ')} lined up`);
    }
    const chart = page.locator('#timeline .tl-body');
    // The page scrolls smoothly to the result after a merge: let it finish, or the drag lands wherever the chart was.
    const settle = () => page.evaluate(() => new Promise((resolve) => {
      let last = null, still = 0;
      const tick = () => {
        still = scrollY === last ? still + 1 : 0;
        last = scrollY;
        if (still > 10) resolve();
        else requestAnimationFrame(tick);
      };
      tick();
    }));
    await settle();
    await page.evaluate(() => document.getElementById('timeline').scrollIntoView({ block: 'start' }));
    await settle();
    const box = await chart.boundingBox();
    const picked = page.evaluate(() => new Promise((resolve) => {
      document.addEventListener('forge:select-range', (e) => resolve(e.detail), { once: true });
      setTimeout(() => resolve(null), 30000);
    }));
    const from = { x: box.x + box.width * 0.45, y: box.y + 8 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + 8, { steps: 5 });
    await page.mouse.up();
    r.timelinePick = await picked ?? {};
    if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(r.timelinePick.start) || !(r.timelinePick.start < r.timelinePick.end)) {
      const under = await page.evaluate(({ x, y }) => {
        const e = document.elementFromPoint(x, y);
        return `${e?.tagName}.${e?.getAttribute('class')} (scrollY ${scrollY})`;
      }, from);
      problems.push(`${c.name}: dragging across the timeline picked ${JSON.stringify(r.timelinePick)}; the drag began on ${under}`);
    }
    // Fights (in the same tab) follows a range picked on the timeline.
    r.fightsFollowPick = await page.locator(`#fights .fight-detail[data-start="${r.timelinePick.start}"][data-end="${r.timelinePick.end}"]`)
      .waitFor({ timeout: 120000 }).then(() => true, () => false);
    if (!r.fightsFollowPick) problems.push(`${c.name}: Fights didn't show the range picked on the timeline`);
    await page.mouse.move(box.x + box.width * 0.6, box.y + Math.min(box.height - 6, 40));
    await page.waitForTimeout(400);
    // The hover text is fixed to the window, so the picture takes in both it and the timeline.
    const shot = await page.evaluate(() => {
      const boxes = ['#timeline', '#timeline .tl-tip'].map((s) => document.querySelector(s))
        .filter((e) => e && !e.hidden).map((e) => e.getBoundingClientRect());
      const left = Math.max(0, Math.min(...boxes.map((b) => b.left))), top = Math.max(0, Math.min(...boxes.map((b) => b.top)));
      return { x: left, y: top, width: Math.min(innerWidth, Math.max(...boxes.map((b) => b.right))) - left,
        height: Math.min(innerHeight, Math.max(...boxes.map((b) => b.bottom))) - top };
    });
    await page.screenshot({ path: path.join(folder, 'timeline.png'), clip: shot });
    await page.mouse.move(0, 0);
    // The Loot view draws itself after the merge; it must not show an error.
    await showView(page, 'loot');
    await page.waitForFunction(() => {
      const intro = document.getElementById('loot-intro');
      return intro && intro.textContent !== 'Reading the loot…' || document.querySelector('#loot .notice.error');
    }, null, { timeout: 60000 });
    r.loot = {
      cards: Object.fromEntries(await page.locator('#loot .metric').evaluateAll((cards) => cards.map((card) =>
        [card.querySelector('.label').textContent, card.querySelector('.value').textContent]))),
      groups: await page.locator('#loot .loot-head').evaluateAll((heads) => heads.map((head) => head.innerText.replace(/\s+/g, ' '))),
      empty: await page.locator('#loot-body > .notice').allInnerTexts()
    };
    for (const error of await page.locator('#loot .notice.error').allInnerTexts()) problems.push(`${c.name}: Loot view says ${error}`);
    for (const [label, value] of Object.entries(c.loot ?? {})) {
      if (r.loot.cards[label] !== value) problems.push(`${c.name}: Loot view shows ${label} ${r.loot.cards[label] ?? 'nothing'}, expected ${value}`);
    }
    await showView(page, 'logs');
    await page.screenshot({ path: path.join(folder, 'result.png'), fullPage: true });

    // Fights: listed after the merge, and choosing the one with the most combat shows its damage by actor.
    const fights = page.locator('#fights .fight-row:not(.whole)');
    await fights.first().waitFor({ timeout: 120000 }).catch(() => {});
    r.fights = await fights.count();
    if (r.fights === 0) problems.push(`${c.name}: no fights listed`);
    else {
      const biggest = await fights.evaluateAll((rows) => {
        const row = rows.reduce((a, b) => Number(b.dataset.events) > Number(a.dataset.events) ? b : a);
        return { start: row.dataset.start, end: row.dataset.end, events: Number(row.dataset.events) };
      });
      const range = `[data-start="${biggest.start}"][data-end="${biggest.end}"]`;
      await page.click(`#fights .fight-row${range}`);
      const actors = page.locator(`#fights .fight-detail${range} .amounts tbody tr`);
      await actors.first().waitFor({ timeout: 120000 }).catch(() => {});
      r.biggestFight = { events: biggest.events, actors: await actors.count() };
      if (r.biggestFight.actors === 0) problems.push(`${c.name}: the biggest fight shows no damage rows`);
      // ...and the timeline marks the fight chosen here.
      const span = `${biggest.start.slice(11)} – ${biggest.end.slice(11)}`;
      r.timelineFollowsFight = await page.waitForFunction((s) => document.querySelector('#timeline .tl-selected')?.textContent.includes(s),
        span, { timeout: 10000 }).then(() => true, () => false);
      if (!r.timelineFollowsFight) problems.push(`${c.name}: the timeline didn't mark the chosen fight ${span}`);
      await page.locator('#fights').screenshot({ path: path.join(folder, 'fights.png') });
    }

    // Clicking a chest in the Loot view picks its stretch, and the timeline and Fights follow (loot.png).
    const chest = page.locator('#loot .loot-group').first();
    if (await chest.count()) {
      await showView(page, 'loot');
      const range = await chest.evaluate((g) => ({ start: g.dataset.start, end: g.dataset.end }));
      const sent = page.evaluate(() => new Promise((resolve) =>
        document.addEventListener('forge:select-range', (e) => resolve(e.detail), { once: true })));
      await chest.locator('.loot-head').click();
      r.lootPick = await sent;
      if (r.lootPick.source !== 'loot' || r.lootPick.start !== range.start || r.lootPick.end !== range.end) {
        problems.push(`${c.name}: clicking a chest sent ${JSON.stringify(r.lootPick)}, not ${JSON.stringify(range)} from loot`);
      }
      const span = `${range.start.slice(11)} – ${range.end.slice(11)}`;
      r.timelineFollowsLoot = await page.waitForFunction((s) => document.querySelector('#timeline .tl-selected')?.textContent.includes(s),
        span, { timeout: 10000 }).then(() => true, () => false);
      if (!r.timelineFollowsLoot) problems.push(`${c.name}: the timeline didn't mark the chest's stretch ${span}`);
      await showView(page, 'logs');
      r.fightsFollowLoot = await page.locator(`#fights .fight-detail[data-start="${range.start}"][data-end="${range.end}"]`)
        .waitFor({ timeout: 120000 }).then(() => true, () => false);
      if (!r.fightsFollowLoot) problems.push(`${c.name}: Fights didn't show the chest's stretch`);
      if (!await chest.evaluate((g) => g.classList.contains('picked'))) problems.push(`${c.name}: the clicked chest isn't marked`);
      const rolls = chest.locator('details.rolls').first();
      if (await rolls.count()) await rolls.evaluate((d) => { d.open = true; });
      await showView(page, 'loot');
      await page.locator('#loot').screenshot({ path: path.join(folder, 'loot.png') });
    }

    // Encounters: the bosses the raid fought must match the case's "encounters", and choosing one picks its fight on the
    // timeline and in Fights (encounters.png).
    await showView(page, 'summary');
    await page.waitForSelector('#encounters .enc-row, #encounters .notice', { timeout: 120000 }).catch(() => {});
    r.encounters = await page.locator('#encounters .enc-row').evaluateAll((rows) => rows.map((row) => ({
      name: row.dataset.name, zone: row.dataset.zone, raid: row.dataset.raid, attempts: Number(row.dataset.attempts),
      killed: row.dataset.killed || null, result: row.querySelector('.result')?.textContent.trim() ?? null,
      start: row.dataset.start, end: row.dataset.end })));
    r.encounterTitle = await page.locator('#encounters .enc-title .value').textContent().catch(() => null);
    for (const error of await page.locator('#encounters .notice.error').allInnerTexts()) problems.push(`${c.name}: Encounters says ${error}`);
    problems.push(...encounterProblems(c, r.encounters));
    const boss = page.locator('#encounters .enc-row').first();
    if (await boss.count()) {
      const range = await boss.evaluate((b) => ({ start: b.dataset.start, end: b.dataset.end }));
      const sent = page.evaluate(() => new Promise((resolve) =>
        document.addEventListener('forge:select-range', (e) => resolve(e.detail), { once: true })));
      await boss.click();
      r.encounterPick = await sent;
      if (r.encounterPick.source !== 'encounters' || r.encounterPick.start !== range.start || r.encounterPick.end !== range.end) {
        problems.push(`${c.name}: clicking a boss sent ${JSON.stringify(r.encounterPick)}, not ${JSON.stringify(range)} from encounters`);
      }
      const span = `${range.start.slice(11)} – ${range.end.slice(11)}`;
      r.timelineFollowsEncounter = await page.waitForFunction((s) => document.querySelector('#timeline .tl-selected')?.textContent.includes(s),
        span, { timeout: 10000 }).then(() => true, () => false);
      if (!r.timelineFollowsEncounter) problems.push(`${c.name}: the timeline didn't mark the boss's fight ${span}`);
      // ...and the fight picker picks the fights it touches.
      r.pickFollowsEncounter = await page.evaluate(({ start, end }) => {
        const segments = window.ForgeViews.segments;
        const want = segments.data().fights.filter((f) => f.start <= end && f.end >= start).map((f) => f.number);
        return segments.current().fights.join() === want.join();
      }, range);
      if (!r.pickFollowsEncounter) problems.push(`${c.name}: the fight picker didn't pick the boss's fights`);
      await showView(page, 'logs');
      r.fightsFollowEncounter = await page.locator(`#fights .fight-detail[data-start="${range.start}"][data-end="${range.end}"]`)
        .waitFor({ timeout: 120000 }).then(() => true, () => false);
      if (!r.fightsFollowEncounter) problems.push(`${c.name}: Fights didn't show the boss's fight`);
      if (!await boss.evaluate((b) => b.classList.contains('picked'))) problems.push(`${c.name}: the clicked boss isn't marked`);
      await showView(page, 'summary');
      await page.locator('#encounters').screenshot({ path: path.join(folder, 'encounters.png') });
    }

    const segments = await checkSegments(page, folder);
    r.segments = segments.r;
    problems.push(...segments.problems.map((p) => `${c.name}: segments: ${p}`));
    const navigation = await checkNavigation(page, folder);
    r.navigation = navigation.r;
    problems.push(...navigation.problems.map((p) => `${c.name}: navigation: ${p}`));
    const graphs = await checkGraphs(page, folder);
    r.graphs = graphs.r;
    problems.push(...graphs.problems.map((p) => `${c.name}: graphs: ${p}`));

    const tabs = await checkTabs(page, folder);
    r.tabs = tabs.r;
    problems.push(...tabs.problems.map((p) => `${c.name}: tabs: ${p}`));
    // Pets in their owners' rows, their deaths, and shortened zone names (pets.cjs).
    const pets = await checkPets(page, folder);
    r.pets = pets.r;
    problems.push(...pets.problems.map((p) => `${c.name}: pets: ${p}`));

    // Abilities and Buffs & Debuffs (actions.cjs); the casts are checked against the master log once it's downloaded.
    const actionData = await actions.checkData(page);
    const actionViews = await actions.checkViews(page, folder);
    r.actions = { bytes: actionData.bytes, largest: actionData.largest, views: actionViews.r };
    problems.push(...[...actionData.problems, ...actionViews.problems].map((p) => `${c.name}: actions: ${p}`));
    if (!Object.keys(results).length) problems.push(...(await actions.checkSample(context, page.url(), folder)).map((p) => `actions: ${p}`));

    // Tanking (tanking.cjs); the swings, taunts and landings are checked against the master log once it's downloaded.
    const tank = await tanking.checkCase(page, folder, c.name, configPath);
    r.tanking = tank.r;
    problems.push(...tank.problems.map((p) => `${c.name}: tanking: ${p}`));

    // Spell value, what most of a class used, healing, and the meters' classes (roles.cjs), with the whole raid picked.
    const roleData = await roles.checkData(page);
    const roleViews = await roles.checkViews(page, folder);
    const roleClasses = await roles.checkClasses(page, folder);
    r.roles = { fights: roleData.fights, heals: roleData.heals, bytes: roleData.bytes, largest: roleData.largest, views: roleViews.r, classes: roleClasses.r };
    problems.push(...[...roleData.problems, ...roleViews.problems, ...roleClasses.problems].map((p) => `${c.name}: roles: ${p}`));
    if (!Object.keys(results).length) {
      const sample = await roles.checkSample(context, page.url(), folder);
      r.roles.sample = sample.r;
      problems.push(...sample.problems.map((p) => `roles: sample: ${p}`));
    }

    // Spell runes, keys and items never looted (loot.cjs): a made-up raid once, and the case's own if loot.json names it.
    const lootCheck = await loot.checkForge(page, folder, c.name);
    r.lootKinds = lootCheck.r;
    problems.push(...lootCheck.problems.map((p) => `${c.name}: loot: ${p}`));

    // The Support tab and its Groups view (support.cjs); the procs are checked against the master log once it's downloaded.
    // The first case also takes a made-up raid dump of its own groups.
    const supportCase = await support.checkCase(page, folder);
    r.support = supportCase.r;
    problems.push(...supportCase.problems.map((p) => `${c.name}: support: ${p}`));
    if (!Object.keys(results).length) {
      const drop = await support.checkDumpDrop(page, folder, supportCase.data);
      r.support.dump = drop.r;
      problems.push(...drop.problems.map((p) => `${c.name}: raid dumps: ${p}`));
    }

    await showView(page, 'logs');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
    const saved = path.join(folder, download.suggestedFilename());
    await download.saveAs(saved);
    await idle();
    r.saved = await page.locator('#saved').innerText();
    await page.click('#copy-summary');
    r.clipboard = (await page.evaluate(() => navigator.clipboard.readText())).split('\n').slice(0, 2);
    for (const want of [c.encounters ?? []].flat().filter((e) => e.killed)) {
      if (!/Killed: .*/.test(r.clipboard[1] ?? '') || !(r.clipboard[1] ?? '').includes(want.name)) problems.push(`${c.name}: the summary note doesn't say ${want.name} was killed`);
    }

    const expected = native(c, start, end, folder);
    const web = fs.readFileSync(saved);
    r.native = expected.text.slice(0, -1);
    r.sameName = expected.name === download.suggestedFilename();
    r.identical = web.equals(expected.bytes);
    r.bytes = web.length;
    const cast = actions.countLog(web.toString('utf8'), actionData.fights);
    const sums = (key) => actionData.fights.reduce((n, f) => n + f[key], 0);
    Object.assign(r.actions, cast.r, Object.fromEntries(['abilities', 'interrupts', 'landings', 'carried', 'timed', 'fades', 'deaths'].map((k) => [k, sums(k)])));
    problems.push(...cast.problems.map((p) => `${c.name}: actions: ${p}`));
    const tankLog = tanking.countLog(web.toString('utf8'), tank.fights);
    Object.assign(r.tanking, tankLog.r);
    problems.push(...tankLog.problems.map((p) => `${c.name}: tanking: ${p}`));
    const supportLog = support.countLog(web.toString('utf8'), supportCase.data, c.reference, supportCase.families);
    Object.assign(r.support, supportLog.r);
    problems.push(...supportLog.problems.map((p) => `${c.name}: support: ${p}`));
    if (!r.identical || !r.sameName) problems.push(`${c.name}: web master log differs from the command-line Forge`);

    // The Deaths tab, every death against the master log (deaths.cjs; deaths.png, deaths-detail.png).
    const deaths = await checkDeaths(page, folder, web);
    r.deaths = deaths.r;
    problems.push(...deaths.problems.map((p) => `${c.name}: deaths: ${p}`));

    const events = await checkEvents(page, folder, web);
    r.events = events.r;
    problems.push(...events.problems.map((p) => `${c.name}: events: ${p}`));

    // The Crowd Control tab, every mez break and landing against the master log (cc.cjs; cc.png).
    const crowd = await cc.checkCc(page, folder, web);
    r.cc = crowd.r;
    problems.push(...crowd.problems.map((p) => `${c.name}: cc: ${p}`));

    // Overheal in the Healing table and breakdown, against the master log (overheal.cjs).
    const overheal = await checkOverheal(page, folder, web);
    r.overheal = overheal.r;
    problems.push(...overheal.problems.map((p) => `${c.name}: overheal: ${p}`));

    if (c.startOver) {
      await page.click('#start-over');
      await idle();
      r.startOver = { sources: await page.locator('#sources li').count(), raidStep: await page.locator('#step-raid').isVisible(),
        result: await page.locator('#step-result').isVisible(), button: await page.locator('#add-files').innerText() };
    }
    results[c.name] = r;
    await context.close();
  }
  // A raider's own pets and guild hall, when Tools/local-data/pets.json has them (pets.cjs).
  const petsPrivate = await checkPetsPrivate(browser, base, configPath, path.join(out, 'pets-private'));
  results.petsPrivate = petsPrivate.r;
  problems.push(...petsPrivate.problems.map((p) => `pets (private): ${p}`));
  // A raider's own mez case (cc.cjs), when local-data/mez.json is there.
  const mez = await cc.checkPrivate(browser, base, configPath, path.join(out, 'mez'));
  results.mez = mez.r;
  problems.push(...mez.problems.map((p) => `mez: ${p}`));
  // The facts file's extra cases for the Tanking tab, when there are any (tanking.cjs).
  const extra = await tanking.checkExtra(browser, base, out, configPath);
  if (Object.keys(extra.r).length) results.tankingExtra = extra.r;
  problems.push(...extra.problems.map((p) => `tanking: ${p}`));
  // A raider's own Support case (support.cjs), when local-data/support.json is there.
  const own = await support.checkPrivate(browser, base, configPath, path.join(out, 'support'));
  results.support = own.r;
  problems.push(...own.problems.map((p) => `support: ${p}`));
  await browser.close();
  server.close();
  console.log(JSON.stringify({ results, problems }, null, 2));
  process.exitCode = problems.length ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
