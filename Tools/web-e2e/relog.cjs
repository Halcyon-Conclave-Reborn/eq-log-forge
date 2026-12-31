// End-to-end check of a raider who logged out and back in during a raid (send.js on a raid page: Add my log and other
// raiders' logs) against a local backend, as raidpages.cjs runs it: the Functions host on Azurite, the pages served from
// the published wwwroot, headless Edge.
// node Tools/web-e2e/relog.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]
//   CONFIG: defaults to Tools/local.json; uses its send.folder (an EverQuest folder) and send.raid: the character whose
//   log is the raid page's reference, the raid's day and time, and boxed[0], another character in that raid, whose log
//   becomes the raider's who relogged.
//   FORGE_E2E_API, FORGE_E2E_STORAGE and FORGE_E2E_SITE_PORT as in raidpages.cjs.
// The logs are made from that day of both logs: the reference's as it is, written on this computer; the raider's from
// half an hour before they joined the raid, on a clock 3 hours ahead (a computer 3 time zones east), with 20 minutes
// cut out 10 minutes into their fighting. EverQuest writes no leave line when a player logs out, so the cut ends with
// them logging back in and accepting the same raid leader's invitation again: half a minute after logging in ("relog"),
// or 14 minutes after, which reads as two separate raid sessions ("late"). Then:
// 1. Add my log on a new raid page with the reference's log and the late one, chosen as files: the raider is listed among
//    other raiders' logs, 3 hours ahead and in 2 parts, and the clip sent for them holds both. The raid's time zone is
//    this computer's.
// 2. Add my log with the relog one, in a browser 3 time zones east of this computer: its raid is one session with a
//    rejoin, picked at the 3 hours the two time zones are apart (the note says so), and sent whole; the raid's time zone
//    stays.
// 3. The same with the late one: its two sessions are listed as one entry, relogged in 2 parts, which is picked,
//    explained and clipped whole. Picking the first part instead clips only that.
// Screenshots in OUTPUT_FOLDER. Prints the results and "problems"; exits 1 if there are any.
const { chromium } = require('playwright-core');
const http = require('http');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { unzip } = require('./clipper.cjs');

const [site, out, configPath = path.join(__dirname, '..', 'local.json')] = process.argv.slice(2);
if (!site || !out) throw new Error('Usage: node relog.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
const want = config.send?.raid;
if (!config.send?.folder || !want?.character || !want.boxed?.length || !want.day || !want.time) {
  throw new Error('CONFIG needs send.folder, and send.raid with character, day, time and boxed');
}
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');
const MINUTE = 60000;
const HOURS = 3;  // the raider's clock is this many hours ahead of the reference's
const STAMP = /^\[\w{3} (\w{3}) (\d\d) (\d\d):(\d\d):(\d\d) (\d{4})\] /;
const JOIN = 'You have joined the raid.';
// As SessionFinder tells combat from other lines, roughly.
const COMBAT = / damage|\bhealed |, but | slain | died\.$/;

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

// A character's log in the EverQuest folder (the biggest, if it has one on several servers, unless server says which).
function logOf(character, server) {
  const folder = path.join(config.send.folder, 'Logs');
  const found = fs.readdirSync(folder).map((name) => ({ name, m: /^eqlog_([^_]+)_([^_.]+)\.txt$/i.exec(name) }))
    .filter(({ m }) => m && m[1].toLowerCase() === character.toLowerCase() && (!server || m[2].toLowerCase() === server.toLowerCase()))
    .map(({ name, m }) => ({ file: path.join(folder, name), server: m[2], size: fs.statSync(path.join(folder, name)).size }))
    .sort((a, b) => b.size - a.size);
  if (!found.length) throw new Error(`No log of ${character} in ${folder}`);
  return found[0];
}

// A log's lines on one day of the year ('Dec', 17), by year: the time on its clock (as UTC milliseconds) and the text.
async function dayLines(file, month, date) {
  const key = `${month} ${pad(date)}`;
  const years = new Map();
  const lines = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'latin1' }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.slice(5, 11) !== key) continue;
    const m = STAMP.exec(line);
    if (!m) continue;
    const year = Number(m[6]);
    if (!years.has(year)) years.set(year, []);
    years.get(year).push({ at: Date.UTC(year, MONTHS.indexOf(m[1]), +m[2], +m[3], +m[4], +m[5]), text: line.slice(m[0].length) });
  }
  return years;
}

const stamp = (at) => {
  const d = new Date(at);
  return `[${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:` +
    `${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ${d.getUTCFullYear()}] `;
};
const clockOf = (at) => stamp(at).slice(12, 17);

// A log as EverQuest writes it, its clock moved by shift milliseconds, last written when its last line was (on a
// computer whose UTC offset is zone minutes) and a moment after: written there, by LogReader.WrittenHere.
function writeLog(file, lines, shift, zone) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => stamp(line.at + shift) + line.text + '\r\n').join(''), 'latin1');
  const written = new Date(lines.at(-1).at + shift + 437 - zone * MINUTE);
  fs.utimesSync(file, written, written);
}

// The time stamps in a sent zip's log of this character, on its own clock.
function sentStamps(zip, character, file) {
  fs.writeFileSync(file, zip);
  const entry = [...unzip(file)].find(([name]) => name.toLowerCase().includes(`_${character.toLowerCase()}_`));
  if (!entry) return null;
  return entry[1].toString('latin1').split(/\r?\n/).map((line) => STAMP.exec(line)).filter(Boolean)
    .map((m) => Date.UTC(+m[6], MONTHS.indexOf(m[1]), +m[2], +m[3], +m[4], +m[5]));
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const logs = path.join(out, 'logs');
  fs.rmSync(logs, { recursive: true, force: true });

  // The logs.
  const reference = want.character;
  const raider = want.boxed[0];
  const [month, date] = [want.day.split(' ')[0], Number(want.day.split(' ')[1])];
  const [hour, minute] = want.time.split(':').map(Number);
  const refLog = logOf(reference);
  const raiderLog = logOf(raider, refLog.server);
  const refYears = await dayLines(refLog.file, month, date);
  const year = [...refYears.keys()].sort()
    .findLast((y) => refYears.get(y).some((line) => clockOf(line.at) === want.time));
  if (!year) throw new Error(`${reference}'s log has nothing at ${want.day} ${want.time}`);
  const refLines = refYears.get(year);
  const raiderLines = (await dayLines(raiderLog.file, month, date)).get(year) ?? [];
  const raidAt = Date.UTC(year, MONTHS.indexOf(month), date, hour, minute);
  const join = raiderLines.find((line) => line.at >= raidAt && line.text.trimEnd() === JOIN);
  if (!join) throw new Error(`${raider} didn't join a raid after ${want.day} ${want.time}`);
  const invite = raiderLines.findLast((line) => line.at <= join.at && join.at - line.at <= 10 * MINUTE &&
    / invites you to join a raid\./.test(line.text));
  if (!invite) throw new Error(`${raider} wasn't invited to the raid just before joining it`);
  const fought = raiderLines.find((line) => line.at >= join.at && COMBAT.test(line.text));
  if (!fought) throw new Error(`${raider} has no fighting in the raid`);
  const cut = { start: fought.at + 10 * MINUTE, end: fought.at + 30 * MINUTE };
  if (!raiderLines.some((line) => line.at >= cut.end && COMBAT.test(line.text))) {
    throw new Error(`${raider} fought for less than half an hour in the raid, so there's nothing after the cut`);
  }
  const zoned = raiderLines.findLast((line) => line.at < cut.start && line.text.startsWith('You have entered '));
  const kept = raiderLines.filter((line) => line.at >= join.at - 30 * MINUTE && (line.at < cut.start || line.at >= cut.end));
  const relogged = (login) => [...kept, { at: login, text: 'Welcome to EverQuest!' },
    ...(zoned ? [{ at: login + 2000, text: zoned.text }] : []),
    { at: cut.end - 10000, text: invite.text }, { at: cut.end - 7000, text: JOIN }].sort((a, b) => a.at - b.at);
  const relogLines = relogged(cut.end - 40000);
  const lateLines = relogged(cut.start + 6 * MINUTE);
  // This computer's UTC offset at the raid, and the raider's 3 hours east (a fixed zone, Etc/GMT's signs reversed).
  const here = -new Date(year, MONTHS.indexOf(month), date, hour, minute).getTimezoneOffset();
  const east = here + HOURS * 60;
  if (east % 60 || east > 14 * 60) throw new Error(`No time zone ${HOURS} hours east of this computer's (UTC${here / 60})`);
  const timezoneId = east === 0 ? 'Etc/GMT' : `Etc/GMT${east > 0 ? '-' : '+'}${Math.abs(east) / 60}`;
  const shift = HOURS * 3600000;
  const files = {
    reference: path.join(logs, 'reference', path.basename(refLog.file)),
    relog: path.join(logs, 'relog', path.basename(raiderLog.file)),
    late: path.join(logs, 'late', path.basename(raiderLog.file))
  };
  writeLog(files.reference, refLines, 0, here);
  writeLog(files.relog, relogLines, shift, east);
  writeLog(files.late, lateLines, shift, east);
  // On the raider's clock: the cut, and when they joined again.
  const theirs = { cutStart: cut.start + shift, cutEnd: cut.end + shift, rejoined: cut.end - 7000 + shift };
  results.logs = { reference: `${refLines.length} lines`, relog: `${relogLines.length} lines`, late: `${lateLines.length} lines`,
    from: clockOf(kept[0].at + shift), cut: `${clockOf(theirs.cutStart)} – ${clockOf(theirs.cutEnd)} on the raider's clock`,
    timezoneId };
  // HH:mm on the raider's clock as minutes from two hours before their log begins, so a raid past midnight compares too.
  const dawn = Math.floor((kept[0].at + shift) / MINUTE) - 120;
  const minutes = (text) => {
    const [h, m] = text.split(':').map(Number);
    return (((h * 60 + m - dawn) % 1440) + 1440) % 1440;
  };
  const at = (time) => minutes(clockOf(time));

  const served = path.join(out, 'site');
  localSite(served);
  const server = http.createServer((req, res) => {
    let file = path.join(served, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  }).listen(PORT);
  const origin = `http://localhost:${PORT}/`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const viewport = { width: 1100, height: 1000 };
  // The zips the pages PUT to storage, kept in the page: the browser doesn't hand a Blob body to the test.
  const capture = (context) => context.addInitScript(() => {
    const { open, send } = XMLHttpRequest.prototype;
    XMLHttpRequest.prototype.open = function (method, ...rest) { this.put = method === 'PUT'; return open.call(this, method, ...rest); };
    XMLHttpRequest.prototype.send = function (body) {
      if (this.put && body instanceof Blob) (window.sentZips ??= []).push(body);
      return send.call(this, body);
    };
  });
  const home = await browser.newContext({ viewport });
  const away = await browser.newContext({ viewport, timezoneId });
  await capture(home);
  await capture(away);
  const sentZips = (page) => page.evaluate(() => Promise.all((window.sentZips ?? []).map(async (blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }))).then((list) => list.map((text) => Buffer.from(text, 'base64')));

  const idle = (page) => page.waitForFunction(() => !document.getElementById('send-view').classList.contains('busy'),
    null, { timeout: 1800000 });
  const status = async (page) => squash(await page.locator('#send-status').evaluate((box) => box.hidden ? '' : box.innerText)
    .catch(() => ''));
  const shot = (page, name, selector) => selector
    ? page.locator(selector).screenshot({ path: path.join(out, name) })
    : page.screenshot({ path: path.join(out, name), fullPage: true });
  const watch = (page, problem) => {
    page.on('pageerror', (e) => problem(`page error ${e.message}`));
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type()) && !/favicon/.test(m.text())) problem(m.text());
    });
  };
  // The raid once it has this many uploads, all in, and its manifest.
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
  const pickFiles = async (page, chosen, main) => {
    // Once the raid has a report, Add my log is in its Logs tab, which the button at the top opens.
    if (await page.locator('#head-add').isVisible()) await page.click('#head-add');
    await page.setInputFiles('#send-pick-files', chosen);
    await page.waitForSelector('#send-list li', { timeout: 600000 });
    await idle(page);
    await page.locator('#send-list button').filter({ hasText: path.basename(main) }).first().click();
    await idle(page);
  };
  const raids = (page) => page.locator('#send-raids button').evaluateAll((buttons) => buttons.map((b) => ({
    title: b.querySelector('.title').innerText.replace(/\s+/g, ' ').trim(),
    side: b.querySelector('.side').innerText.replace(/\s+/g, ' ').trim(),
    parts: b.dataset.parts ?? null, chosen: b.classList.contains('chosen') })));
  const span = (text) => (/(\d\d:\d\d) – (\d\d:\d\d)/.exec(text) ?? []).slice(1);
  // The summary: its first and last line's times, and whether they're from both sides of the cut.
  const summary = async (page) => {
    const text = squash(await page.locator('#send-summary').innerText());
    const [first, last] = span(text);
    return { text, first, last, whole: !!first && minutes(first) < at(theirs.cutStart) && minutes(last) >= at(theirs.cutEnd) };
  };
  const zone = new RegExp(`your computer's time zone is ${HOURS} hours ahead of ${reference}'s, so your log's times are ` +
    `${HOURS} hours later`, 'i');
  const listed = (page) => page.locator('#send-others-list > li:not(.ask)').evaluateAll((rows) => rows.map((row) => {
    const text = row.innerText.replace(/\s+/g, ' ').trim();
    const m = / (\d+) hours? (behind|ahead of) /.exec(text);
    return { character: row.querySelector('input').dataset.character, ticked: row.querySelector('input').checked,
      hours: m ? (m[2] === 'behind' ? 1 : -1) * Number(m[1]) : 0, text };
  }));
  // A sent zip's log of the raider: its first and last time, and whether it has both sides of the cut.
  const clipped = (zips, name) => {
    for (const [i, zip] of zips.entries()) {
      const stamps = sentStamps(zip, raider, path.join(out, `${name}-${i + 1}.zip`));
      if (!stamps?.length) continue;
      return { first: clockOf(stamps[0]), last: clockOf(stamps.at(-1)), lines: stamps.length,
        whole: stamps.some((t) => t < theirs.cutStart) && stamps.some((t) => t >= theirs.cutEnd) };
    }
    return null;
  };

  const created = await api('POST', 'raids', { title: 'Relogged raider (test)', listed: false }, { 'X-Create-Code': CODE });
  if (!created?.id) throw new Error(`creating the raid page: ${JSON.stringify(created)}`);
  const id = created.id;
  let utcOffset = null;

  // 1. Other raiders' logs: the late one, chosen beside the reference's.
  {
    const r = {};
    const problem = (text) => problems.push(`1 (other raiders' logs): ${text}`);
    const page = await home.newPage();
    watch(page, problem);
    try {
      await page.goto(`${origin}raid.html#${id}`);
      await page.waitForFunction(() => window.ForgeRaidPage?.window() !== undefined, null, { timeout: 30000 });
      await pickFiles(page, [files.reference, files.late], files.reference);
      const button = () => page.locator('#send-raids button').filter({ hasText: want.day }).filter({ hasText: want.time });
      if (await button().count() === 0 && await page.locator('#send-more-raids').isVisible()) await page.click('#send-more-raids');
      await button().first().click();
      await idle(page);
      r.others = await listed(page);
      const row = r.others.find((o) => o.character.toLowerCase() === raider.toLowerCase());
      if (!row) problem(`${raider} isn't among other raiders' logs: ${JSON.stringify(r.others)}`);
      else if (row.hours !== -HOURS || !row.ticked || !row.text.includes(', in 2 parts (logged out and back in)')) {
        problem(`${raider}'s log is listed as "${row.text}"${row.ticked ? '' : ', unticked'}`);
      }
      await page.locator('#send-others').scrollIntoViewIfNeeded();
      await shot(page, '1-others.png', '#send-others');
      await page.click('#send-deliver');
      await idle(page);
      r.status = await status(page);
      if (r.status) problem(`sending says "${r.status}"`);
      r.result = squash(await page.locator('#send-result-file').innerText());
      r.clip = clipped(await sentZips(page), '1-sent');
      if (!r.clip?.whole) problem(`the clip sent for ${raider}: ${JSON.stringify(r.clip)}, cut ${results.logs.cut}`);
      const { raid, manifest } = await merged(id, 2);
      r.uploads = raid.uploads.map((u) => `${u.name}: ${u.state} ${u.characters.join('+')}`);
      if (raid.uploads.length !== 2 || raid.uploads.some((u) => u.state !== 'ready')) problem(`uploads: ${r.uploads}`);
      r.aligned = manifest?.aligned;
      if (r.aligned !== 2) problem(`${r.aligned} of 2 logs lined up`);
      utcOffset = r.utcOffset = raid.results?.utcOffset ?? null;
      if (r.utcOffset !== here) problem(`the raid's time zone is ${r.utcOffset}, this computer's ${here}`);
      results.others = r;
    } catch (e) {
      problem(e.message);
      await shot(page, '1-error.png').catch(() => {});
      results.others = r;
    }
    await page.close();
  }

  // 2. Add my log, relogged within a minute: one session.
  {
    const r = {};
    const problem = (text) => problems.push(`2 (relogged): ${text}`);
    const page = await away.newPage();
    watch(page, problem);
    try {
      await page.goto(`${origin}raid.html#${id}`);
      await page.waitForFunction(() => window.ForgeRaidPage?.window()?.start, null, { timeout: 60000 });
      r.window = await page.evaluate(() => window.ForgeRaidPage.window());
      if (r.window.utcOffset !== utcOffset) problem(`the raid page's window: ${JSON.stringify(r.window)}`);
      await pickFiles(page, [files.relog], files.relog);
      r.raids = await raids(page);
      const chosen = r.raids.filter((raid) => raid.chosen);
      if (chosen.length !== 1 || chosen[0].parts || !/rejoin/.test(chosen[0].side)) problem(`picked ${JSON.stringify(chosen)}`);
      if (r.raids.some((raid) => raid.parts)) problem(`a raid in parts is listed: ${JSON.stringify(r.raids)}`);
      r.note = squash(await page.locator('#send-raid-note').innerText());
      if (!/^Picked /.test(r.note) || !zone.test(r.note) || / parts /.test(r.note)) problem(`the note says "${r.note}"`);
      r.summary = await summary(page);
      if (!r.summary.whole) problem(`the clip: "${r.summary.text}", cut ${results.logs.cut}`);
      await page.locator('#send-raid').scrollIntoViewIfNeeded();
      await shot(page, '2-relogged.png', '#send-raid');
      await page.click('#send-deliver');
      await idle(page);
      r.status = await status(page);
      if (r.status) problem(`sending says "${r.status}"`);
      r.result = squash(await page.locator('#send-result-file').innerText());
      r.clip = clipped((await sentZips(page)).slice(-1), '2-sent');
      if (!r.clip?.whole) problem(`the clip sent: ${JSON.stringify(r.clip)}, cut ${results.logs.cut}`);
      const { raid, manifest } = await merged(id, 3);
      r.uploads = raid.uploads.map((u) => `${u.name}: ${u.state} ${u.characters.join('+')}`);
      if (raid.uploads.length !== 3 || raid.uploads.some((u) => u.state !== 'ready')) problem(`uploads: ${r.uploads}`);
      r.aligned = manifest?.aligned;
      if (r.aligned !== 2) problem(`${r.aligned} of 2 characters lined up`);
      r.utcOffset = raid.results?.utcOffset ?? null;
      if (r.utcOffset !== utcOffset) problem(`the raid's time zone changed from ${utcOffset} to ${r.utcOffset}`);
      results.relogged = r;
    } catch (e) {
      problem(e.message);
      await shot(page, '2-error.png').catch(() => {});
      results.relogged = r;
    }
    await page.close();
  }

  // 3. Add my log, back 14 minutes after logging in: two sessions, picked as one.
  {
    const r = {};
    const problem = (text) => problems.push(`3 (in 2 parts): ${text}`);
    const page = await away.newPage();
    watch(page, problem);
    try {
      await page.goto(`${origin}raid.html#${id}`);
      await page.waitForFunction(() => window.ForgeRaidPage?.window()?.start, null, { timeout: 60000 });
      await pickFiles(page, [files.late], files.late);
      r.raids = await raids(page);
      const chosen = r.raids.filter((raid) => raid.chosen);
      if (chosen.length !== 1 || chosen[0].parts !== '2' || !chosen[0].side.includes('relogged, 2 parts')) {
        problem(`picked ${JSON.stringify(chosen)}`);
      }
      r.note = squash(await page.locator('#send-raid-note').innerText());
      const parts = /in 2 parts \((\d\d:\d\d – \d\d:\d\d) and (\d\d:\d\d – \d\d:\d\d)\): they're sent together as one clip\./
        .exec(r.note);
      if (!/^Picked /.test(r.note) || !zone.test(r.note) || !parts) problem(`the note says "${r.note}"`);
      r.summary = await summary(page);
      if (!r.summary.whole) problem(`the clip: "${r.summary.text}", cut ${results.logs.cut}`);
      await page.locator('#send-raid').scrollIntoViewIfNeeded();
      await shot(page, '3-parts.png', '#send-raid');
      // The raider can still pick one part alone.
      if (parts) {
        const first = () => page.locator('#send-raids button:not([data-parts])').filter({ hasText: parts[1] });
        if (await first().count() === 0 && await page.locator('#send-more-raids').isVisible()) await page.click('#send-more-raids');
        await first().first().click();
        await idle(page);
        r.firstPart = await summary(page);
        if (!r.firstPart.last || minutes(r.firstPart.last) >= at(theirs.rejoined)) {
          problem(`the first part alone: "${r.firstPart.text}"`);
        }
      }
      results.inParts = r;
    } catch (e) {
      problem(e.message);
      await shot(page, '3-error.png').catch(() => {});
      results.inParts = r;
    }
    await page.close();
  }

  await api('DELETE', `raids/${id}`, null, { 'X-Edit-Token': created.editToken }).catch(() => {});
  await browser.close();
  server.close();
  fs.rmSync(logs, { recursive: true, force: true });
  console.log(JSON.stringify({ results, problems }, null, 2));
  process.exit(problems.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
