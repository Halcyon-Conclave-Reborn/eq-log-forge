// End-to-end check of other raiders' logs (send.js "Other raiders' logs") against a local backend, as raidpages.cjs runs
// it: the Functions host on Azurite, the pages served from the published wwwroot, headless Edge.
// node Tools/web-e2e/others.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]
//   CONFIG: defaults to Tools/local.json; uses its send.renamed: a renamed log (file, character, server), its "peers",
//   the raw logs of other raiders of the same raid, each on its own computer's clock (whole hours apart), and "day"
//   ('Dec 27': the raid as the raiders' raid lists show it). The first peer is the raider's own log.
//   FORGE_E2E_API, FORGE_E2E_STORAGE and FORGE_E2E_SITE_PORT as in raidpages.cjs.
// The logs are copied first: the raider's own as EverQuest leaves it (last written when its last line was), the others
// as files someone sent (last written now). Then:
// 1. Start from my log on raids.html with all of them chosen at once, the raider's own log picked: the renamed log is
//    asked whose it is (its character suggested), then each other log is listed with its clock's hours from the
//    raider's, and the page is started with one upload per log, each under its character's name; the merge lines all of
//    them up, and the raid's time zone is this computer's (only the raider's own log tells it). EverQuest writes to the
//    raider's log after the raid is picked, as when they send while still logged in: sending mustn't read it again.
// 2. The same with the renamed log picked as the raider's (said whose it is in step 2), the second other log's upload
//    made to fail once: the page says so and offers "Send the rest", which sends only that one. The raid's clock is the
//    renamed log's, so its time zone is this computer's plus the hours between the own log's clock and it: logs someone
//    sent don't claim this computer's time zone.
// 3. Add my log on a new raid page (raid.html) with the same logs, one other raider unticked: it's explained as not sent,
//    and the others go to that page.
// Screenshots in OUTPUT_FOLDER. Prints the results and "problems"; exits 1 if there are any.
const { chromium } = require('playwright-core');
const http = require('http');
const fs = require('fs');
const path = require('path');

const [site, out, configPath = path.join(__dirname, '..', 'local.json')] = process.argv.slice(2);
if (!site || !out) throw new Error('Usage: node others.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
const renamed = config.send?.renamed;
if (!renamed?.peers?.length || !renamed.day) throw new Error('CONFIG needs send.renamed with peers and day');
const API = process.env.FORGE_E2E_API ?? 'http://localhost:7071/api';
const STORAGE = process.env.FORGE_E2E_STORAGE ?? 'http://127.0.0.1:10000/devstoreaccount1';
const PORT = Number(process.env.FORGE_E2E_SITE_PORT ?? 8080);
const CODE = 'local-guild-code';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.json': 'application/json', '.zip': 'application/zip' };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const squash = (text) => text.replace(/\s+/g, ' ').trim();
const problems = [];
const results = {};

async function api(method, route, body, headers = {}) {
  const res = await fetch(`${API}/${route}`, { method, body: body && JSON.stringify(body),
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } });
  return res.status === 204 ? null : res.json();
}

function localSite(target) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(site, target, { recursive: true });
  const configJs = fs.readFileSync(path.join(target, 'raid-config.js'), 'utf8');
  const [, apiUrl] = configJs.match(/api:\s*'([^']+)'/);
  const [, storageUrl] = configJs.match(/storage:\s*'([^']+)'/);
  fs.writeFileSync(path.join(target, 'raid-config.js'), configJs.replace(apiUrl, API).replace(storageUrl, STORAGE));
  for (const page of ['raids.html', 'raid.html']) {
    const file = path.join(target, page);
    const html = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, html.replace(new URL(apiUrl).origin, new URL(API).origin).replace(new URL(storageUrl).origin, new URL(STORAGE).origin));
  }
}

// The last time stamp in a log, as a Date on this computer's clock.
function lastStamp(file) {
  const size = fs.statSync(file).size;
  const handle = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(Math.min(size, 65536));
  fs.readSync(handle, buffer, 0, buffer.length, size - buffer.length);
  fs.closeSync(handle);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const stamps = buffer.toString('latin1').split('\n').map((line) => /^\[\w{3} (\w{3}) +(\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})\]/.exec(line))
    .filter(Boolean).map(([, month, day, h, m, s, year]) => new Date(+year, MONTHS.indexOf(month), +day, +h, +m, +s));
  return stamps.reduce((a, b) => (b > a ? b : a));
}

// This computer's minutes east of UTC at a 'yyyy-MM-dd HH:mm:ss' time on its clock.
const here = (stamp) => -new Date(stamp.replace(' ', 'T')).getTimezoneOffset();

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const logs = path.join(out, 'logs');
  fs.rmSync(logs, { recursive: true, force: true });
  fs.mkdirSync(logs);
  const copy = (file) => {
    const to = path.join(logs, path.basename(file));
    fs.copyFileSync(file, to);
    return to;
  };
  const own = copy(renamed.peers[0]);
  // As EverQuest leaves a log: last written a moment after its last line (LogReader.WrittenHere).
  const ownWritten = new Date(lastStamp(own).getTime() + 437);
  fs.utimesSync(own, ownWritten, ownWritten);
  const others = renamed.peers.slice(1).map(copy);
  const renamedFile = copy(renamed.file);
  const files = [own, renamedFile, ...others];
  const character = (file) => /^eqlog_([^_]+)_/i.exec(path.basename(file))?.[1];
  const ownCharacter = character(own);

  const served = path.join(out, 'site');
  localSite(served);
  const server = http.createServer((req, res) => {
    let file = path.join(served, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  }).listen(PORT);
  const base = `http://localhost:${PORT}/`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const made = [];  // { id, token }

  const idle = (page) => page.waitForFunction(() => !document.getElementById('send-view').classList.contains('busy'),
    null, { timeout: 1800000 });
  const status = async (page) => squash(await page.locator('#send-status').evaluate((box) => box.hidden ? '' : box.innerText)
    .catch(() => ''));
  const items = async (page, selector) => (await page.locator(selector).allInnerTexts()).map(squash);
  const shot = (page, name) => page.screenshot({ path: path.join(out, name), fullPage: true });
  const watch = (page, problem, failing) => {
    page.on('pageerror', (e) => problem(`page error ${e.message}`));
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type()) && !/favicon/.test(m.text()) && !failing()) problem(m.text());
    });
  };
  // The raid once every upload is in, and its manifest.
  const merged = async (id, count) => {
    const until = Date.now() + 900000;
    for (;;) {
      const raid = await api('GET', `raids/${id}`);
      const done = raid.uploads.filter((u) => u.state === 'ready' || u.state === 'rejected');
      if (raid.status === 'ready' && done.length === raid.uploads.length && raid.uploads.length >= count) {
        const manifest = await (await fetch(`${raid.results.base}manifest.json`)).json();
        return { raid, manifest };
      }
      if (raid.status === 'failed' || Date.now() > until) return { raid, manifest: null };
      await wait(2000);
    }
  };
  const pickFiles = async (page, main) => {
    await page.setInputFiles('#send-pick-files', files);
    await page.waitForSelector('#send-list li', { timeout: 600000 });
    await idle(page);
    await page.locator('#send-list button').filter({ hasText: path.basename(main) }).first().click();
    await idle(page);
  };
  const pickRaid = async (page) => {
    if (await page.locator('#send-raids button.chosen').count()) return;
    if (await page.locator('#send-more-raids').isVisible()) await page.click('#send-more-raids');
    await page.locator('#send-raids button').filter({ hasText: renamed.day }).first().click();
    await idle(page);
  };
  // The others listed: by character, with their clock's hours from the raider's (+ when behind, as Bridge's Hours).
  const listed = (page) => page.locator('#send-others-list > li:not(.ask)').evaluateAll((rows) => rows.map((row) => {
    const text = row.innerText.replace(/\s+/g, ' ').trim();
    const m = / (\d+) hours? (behind|ahead of) /.exec(text);
    return { character: row.querySelector('input').dataset.character, ticked: row.querySelector('input').checked,
      hours: m ? (m[2] === 'behind' ? 1 : -1) * Number(m[1]) : 0, text };
  }));
  const answerAsks = async (page, r) => {
    r.asked = [];
    for (const ask of await page.locator('#send-others-list li.ask').all()) {
      const suggested = await ask.locator('[data-ask=character]').inputValue();
      r.asked.push({ text: squash(await ask.locator('p').innerText()), suggested });
      await ask.locator('[data-ask=character]').fill(renamed.character);
      await ask.locator('[data-ask=server]').fill(renamed.server);
      await ask.locator('button[type=submit]').click();
      await idle(page);
    }
  };
  const editLink = async (page) => {
    const [, id, token] = (await page.locator('#start-edit-link').innerText()).match(/#([^/]+)\/(.+)$/);
    made.push({ id, token });
    return id;
  };
  // An upload's PUT made to fail: the nth from now (1-based), once.
  const failPut = (page, nth) => page.evaluate((nth) => {
    const { open, send } = XMLHttpRequest.prototype;
    let puts = 0;
    XMLHttpRequest.prototype.open = function (method, ...rest) { this.forgePut = method === 'PUT'; return open.call(this, method, ...rest); };
    XMLHttpRequest.prototype.send = function (body) {
      if (this.forgePut && ++puts === nth) {
        setTimeout(() => this.onerror?.(new ProgressEvent('error')));
        return undefined;
      }
      return send.call(this, body);
    };
  }, nth);

  // 1. Start from my log, the raider's own log picked.
  {
    const r = {};
    const problem = (text) => problems.push(`1 (${ownCharacter}'s own log): ${text}`);
    const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
    watch(page, problem, () => false);
    try {
      await page.goto(base + 'raids.html');
      await page.click('#start-open');
      await pickFiles(page, own);
      await pickRaid(page);
      r.raid = await items(page, '#send-raids button.chosen');
      await answerAsks(page, r);
      if (r.asked.length !== 1 || r.asked[0].suggested.toLowerCase() !== renamed.character.toLowerCase()) {
        problem(`the renamed log was asked ${JSON.stringify(r.asked)}, expected ${renamed.character} suggested`);
      }
      r.others = await listed(page);
      const want = [renamed.character, ...others.map(character)].map((c) => c.toLowerCase()).sort();
      if (JSON.stringify(r.others.map((o) => o.character.toLowerCase()).sort()) !== JSON.stringify(want)) {
        problem(`other raiders listed: ${r.others.map((o) => o.character)}, expected ${want}`);
      }
      if (r.others.some((o) => !o.ticked)) problem('an other raider\'s log is unticked from the start');
      r.leftOut = await items(page, '#send-left-out-list > li');
      if (r.leftOut.length) problem(`left out: ${r.leftOut.join(' | ')}`);
      if (await page.locator('#start-match-new').isVisible()) await page.click('#start-match-new');
      r.form = await page.evaluate(() => Object.fromEntries(['title', 'reference', 'start', 'end', 'name']
        .map((key) => [key, document.getElementById(`start-${key}`).value])));
      await page.fill('#start-code', CODE);
      await shot(page, '1-ready.png');
      const entered = new Date(ownWritten.getTime() + 60000);
      fs.appendFileSync(own, `[${entered.toString().replace(/^(\w+ \w+ \d+) (\d+) ([\d:]+) .*$/, '$1 $3 $2')}] ` +
        'You have entered The Guild Hall.\r\n');
      await page.click('#send-deliver');
      await idle(page);
      // As EverQuest leaves it once that line is written, for the next steps.
      fs.utimesSync(own, entered, entered);
      r.status = await status(page);
      if (r.status) problem(`sending says "${r.status}"`);
      r.result = squash(await page.locator('#send-result-file').innerText());
      if (!/Also sent as their own logs: /.test(r.result)) problem(`after sending: "${r.result}"`);
      await shot(page, '1-sent.png');
      const id = await editLink(page);
      const { raid, manifest } = await merged(id, 1 + r.others.length);
      r.uploads = raid.uploads.map((u) => `${u.name}: ${u.state} ${u.characters.join('+')}`);
      const names = raid.uploads.map((u) => u.name.toLowerCase()).sort();
      if (JSON.stringify(names) !== JSON.stringify([ownCharacter.toLowerCase(), ...want].sort())) problem(`uploads: ${r.uploads}`);
      if (raid.uploads.some((u) => u.state !== 'ready')) problem(`uploads: ${r.uploads}`);
      r.aligned = manifest?.aligned;
      if (manifest?.aligned !== raid.uploads.length) problem(`${manifest?.aligned} of ${raid.uploads.length} logs lined up`);
      r.utcOffset = raid.results?.utcOffset ?? null;
      if (r.utcOffset !== here(raid.start)) problem(`the raid's time zone is ${r.utcOffset}, this computer's ${here(raid.start)}`);
      results.ownLog = { ...r, id };
    } catch (e) {
      problem(e.message);
      await shot(page, '1-error.png').catch(() => {});
      results.ownLog = r;
    }
    await page.close();
  }

  // 2. The renamed log picked as the raider's; the second other's upload fails once.
  {
    const r = {};
    let failing = false;
    const problem = (text) => problems.push(`2 (${renamed.character}'s renamed log): ${text}`);
    const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
    watch(page, problem, () => failing);
    try {
      await page.goto(base + 'raids.html');
      await page.click('#start-open');
      await pickFiles(page, renamedFile);
      if (!await page.locator('#send-identity').isVisible()) problem('the renamed log wasn\'t asked whose it is');
      await page.fill('#send-identity-name', renamed.character);
      await page.fill('#send-identity-server', renamed.server).catch(() => {});
      await page.click('#send-identity button[type=submit]');
      await idle(page);
      await pickRaid(page);
      r.others = await listed(page);
      const mine = r.others.find((o) => o.character.toLowerCase() === ownCharacter.toLowerCase());
      if (!mine) problem(`${ownCharacter}'s log isn't listed: ${r.others.map((o) => o.text).join(' | ')}`);
      r.leftOut = await items(page, '#send-left-out-list > li');
      if (r.leftOut.length) problem(`left out: ${r.leftOut.join(' | ')}`);
      if (await page.locator('#start-match-new').isVisible()) await page.click('#start-match-new');
      await page.fill('#start-code', CODE);
      failing = true;
      await failPut(page, 3);
      await page.click('#send-deliver');
      await idle(page);
      r.failed = { status: await status(page), button: await page.locator('#send-deliver').isVisible()
        ? await page.locator('#send-deliver').innerText() : null, result: squash(await page.locator('#send-result-file').innerText()) };
      const missed = r.others[1]?.character;
      if (!new RegExp(`${missed}'s log didn't get through`).test(r.failed.status)) problem(`after a failed upload: "${r.failed.status}"`);
      if (r.failed.button !== 'Send the rest') problem(`the button says "${r.failed.button}"`);
      await shot(page, '2-failed.png');
      const id = await editLink(page);
      failing = false;
      await page.click('#send-deliver');
      await idle(page);
      r.status = await status(page);
      if (r.status) problem(`sending the rest says "${r.status}"`);
      r.result = squash(await page.locator('#send-result-file').innerText());
      if (await page.locator('#send-deliver').isVisible()) problem('the button is still offered after sending the rest');
      await shot(page, '2-sent.png');
      const { raid, manifest } = await merged(id, 1 + r.others.length);
      r.uploads = raid.uploads.map((u) => `${u.name}: ${u.state} ${u.characters.join('+')}`);
      if (raid.uploads.length !== 1 + r.others.length) problem(`${raid.uploads.length} uploads: ${r.uploads}`);
      if (manifest?.aligned !== raid.uploads.length) problem(`${manifest?.aligned} of ${raid.uploads.length} logs lined up`);
      r.utcOffset = raid.results?.utcOffset ?? null;
      const ownStart = results.ownLog?.form?.start;
      if (mine && ownStart) {
        r.expected = here(ownStart) + 60 * mine.hours;
        if (r.utcOffset !== r.expected) problem(`the raid's time zone is ${r.utcOffset}, expected ${r.expected}`);
      }
      results.renamedLog = { ...r, id };
    } catch (e) {
      problem(e.message);
      await shot(page, '2-error.png').catch(() => {});
      results.renamedLog = r;
    }
    await page.close();
  }

  // 3. Add my log on a raid page, one other raider unticked.
  {
    const r = {};
    const problem = (text) => problems.push(`3 (Add my log): ${text}`);
    const created = await api('POST', 'raids', { title: 'Other raiders (test)', listed: false }, { 'X-Create-Code': CODE });
    made.push({ id: created.id, token: created.editToken });
    const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
    watch(page, problem, () => false);
    try {
      await page.goto(`${base}raid.html#${created.id}`);
      await page.waitForFunction(() => window.ForgeRaidPage?.window() !== undefined, null, { timeout: 30000 });
      await pickFiles(page, own);
      await pickRaid(page);
      await answerAsks(page, r);
      r.others = await listed(page);
      const skip = r.others.at(-1)?.character;
      await page.locator(`#send-others-list input[data-character="${skip}"]`).uncheck();
      r.leftOut = await page.locator('#send-left-out-list > li').evaluateAll((rows) => rows.map((row) => ({
        code: row.dataset.code, text: row.innerText.replace(/\s+/g, ' ').trim() })));
      if (!r.leftOut.some((out) => out.code === 'notsent' && out.text.includes(skip))) problem(`unticking ${skip}: ${JSON.stringify(r.leftOut)}`);
      await shot(page, '3-ready.png');
      await page.click('#send-deliver');
      await idle(page);
      r.status = await status(page);
      if (r.status) problem(`sending says "${r.status}"`);
      r.result = squash(await page.locator('#send-result-file').innerText());
      await shot(page, '3-sent.png');
      const { raid, manifest } = await merged(created.id, r.others.length);
      r.uploads = raid.uploads.map((u) => `${u.name}: ${u.state} ${u.characters.join('+')}`);
      const names = raid.uploads.map((u) => u.name.toLowerCase());
      if (raid.uploads.length !== r.others.length || names.includes(skip.toLowerCase())) problem(`uploads: ${r.uploads}`);
      if (manifest?.aligned !== raid.uploads.length) problem(`${manifest?.aligned} of ${raid.uploads.length} logs lined up`);
      results.addMyLog = { ...r, id: created.id };
    } catch (e) {
      problem(e.message);
      await shot(page, '3-error.png').catch(() => {});
      results.addMyLog = r;
    }
    await page.close();
  }

  for (const { id, token } of made) await api('DELETE', `raids/${id}`, null, { 'X-Edit-Token': token }).catch(() => {});
  await browser.close();
  server.close();
  fs.rmSync(logs, { recursive: true, force: true });
  console.log(JSON.stringify({ results, problems }, null, 2));
  process.exit(problems.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
