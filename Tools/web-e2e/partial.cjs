// End-to-end check of a raider whose log of a raid is in two files (send.js on a raid page: Add my log, and other
// raiders' logs) against a local backend, as raidpages.cjs runs it: the Functions host on Azurite, the pages served from
// the published wwwroot, headless Edge.
// node Tools/web-e2e/partial.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]
//   CONFIG: defaults to Tools/local.json; uses its send.folder (an EverQuest folder) and send.raid: the character whose
//   log is split, the raid's day and time, and boxed[0], another character in that raid, who sends the split log as
//   another raider's (step 5, skipped without one).
//   FORGE_E2E_API, FORGE_E2E_STORAGE and FORGE_E2E_SITE_PORT as in raidpages.cjs.
// The character's log of that day is split at their first login ("Welcome to EverQuest!") after joining the raid, with
// fighting on both sides of it: the first file, up to the login, keeps EverQuest's name; the second, the rest, is named
// and gzipped as EQLogParser's log archiving leaves a file it moved away (eqlog_<character>_<server>_<yyyyMMddHHmm>_
// <ssfff>.txt.gz). Then, on a new raid page:
// 1. Add my log with the whole day's log: the raid, picked by its day and time, is sent and gives the raid page its times.
// 2. Both files dropped together: one log of 2 files, whose raid is picked as the raid page's without a warning, and
//    whose clip sent is byte for byte the whole log's.
// 3. The first file alone, dropped: its raid is picked, with the warning that the log ends before the raid did
//    (screenshots 1280 and 1920 wide). The second file added then joins the log and the warning goes; a shorter copy of
//    the first added after that is left out as an older copy.
// 4. The second file alone: the warning that the log starts after the raid began.
// 5. Other raiders' logs: boxed[0]'s log with the two files on a clock 3 hours behind (another time zone). The first
//    file alone is listed with the warning that their log ends early; with the second added, the log is listed once,
//    "2 files", 3 hours behind, and the clip sent for it is the whole log's, 3 hours earlier.
// Screenshots in OUTPUT_FOLDER. Prints the results and "problems"; exits 1 if there are any.
const { chromium } = require('playwright-core');
const http = require('http');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');
const { unzip } = require('./clipper.cjs');

const [site, out, configPath = path.join(__dirname, '..', 'local.json')] = process.argv.slice(2);
if (!site || !out) throw new Error('Usage: node partial.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
const want = config.send?.raid;
if (!config.send?.folder || !want?.character || !want.day || !want.time) {
  throw new Error('CONFIG needs send.folder, and send.raid with character, day and time');
}
const API = process.env.FORGE_E2E_API ?? 'http://localhost:7071/api';
const STORAGE = process.env.FORGE_E2E_STORAGE ?? 'http://127.0.0.1:10000/devstoreaccount1';
const PORT = Number(process.env.FORGE_E2E_SITE_PORT ?? 8080);
const CODE = 'local-guild-code';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.json': 'application/json', '.zip': 'application/zip' };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const squash = (text) => text.replace(/\s+/g, ' ').trim();
const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const problems = [];
const results = {};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');
const MINUTE = 60000;
const HOURS = 3;  // the other raider's clock (step 5) is this many hours behind
const STAMP = /^\[\w{3} (\w{3}) (\d\d) (\d\d):(\d\d):(\d\d) (\d{4})\] /;
const JOIN = 'You have joined the raid.';
const WELCOME = 'Welcome to EverQuest!';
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
// As the page shows a time on the raider's clock ("4:39 PM"), and how long a gap is in words (exact under an hour, else
// to the nearest 5 minutes), for a number of minutes the page may have rounded either way.
const twelve = (at) => {
  const d = new Date(at);
  return `${d.getUTCHours() % 12 || 12}:${pad(d.getUTCMinutes())} ${d.getUTCHours() < 12 ? 'AM' : 'PM'}`;
};
const words = (minutes) => {
  const plural = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (minutes < 60) return plural(minutes, 'minute');
  const rounded = Math.round(minutes / 5) * 5;
  return plural(Math.floor(rounded / 60), 'hour') + (rounded % 60 ? ` ${plural(rounded % 60, 'minute')}` : '');
};
const gaps = (minutes) => [...new Set([Math.floor(minutes), Math.ceil(minutes)].map(words))].map(esc).join('|');
// A raid page's time ("2026-12-17 15:36:27") as UTC milliseconds.
const wallOf = (text) => {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/.exec(text ?? '');
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) : NaN;
};

// A log as EverQuest writes it, its clock moved by shift milliseconds, last written when its last line was (on a
// computer whose UTC offset is zone minutes) and a moment after: written there, by LogReader.WrittenHere. Archived
// (a time on the log's clock, shift included): gzipped and last written then, as EQLogParser's log archiving leaves it.
function writeLog(file, lines, shift, zone, archived = null) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = Buffer.from(lines.map((line) => stamp(line.at + shift) + line.text + '\r\n').join(''), 'latin1');
  fs.writeFileSync(file, archived === null ? text : zlib.gzipSync(text));
  const written = new Date((archived ?? lines.at(-1).at + shift + 437) - zone * MINUTE);
  fs.utimesSync(file, written, written);
}

// A sent zip's log of this character, or null.
function entryOf(zip, character, file) {
  fs.writeFileSync(file, zip);
  return [...unzip(file)].find(([name]) => name.toLowerCase().startsWith(`eqlog_${character.toLowerCase()}_`))?.[1] ?? null;
}

// A clip's text with every time stamp moved by `by` milliseconds.
const moved = (text, by) => Buffer.from(text.toString('latin1').replace(/^\[\w{3} (\w{3}) (\d\d) (\d\d):(\d\d):(\d\d) (\d{4})\] /gm,
  (_, month, date, h, m, s, year) => stamp(Date.UTC(+year, MONTHS.indexOf(month), +date, +h, +m, +s) + by)), 'latin1');

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const logs = path.join(out, 'logs');
  fs.rmSync(logs, { recursive: true, force: true });

  // The logs.
  const character = want.character;
  const sender = want.boxed?.[0] ?? null;
  const [month, date] = [want.day.split(' ')[0], Number(want.day.split(' ')[1])];
  const [hour, minute] = want.time.split(':').map(Number);
  const log = logOf(character);
  const years = await dayLines(log.file, month, date);
  const year = [...years.keys()].sort().findLast((y) => years.get(y).some((line) => clockOf(line.at) === want.time));
  if (!year) throw new Error(`${character}'s log has nothing at ${want.day} ${want.time}`);
  const lines = years.get(year);
  const raidAt = Date.UTC(year, MONTHS.indexOf(month), date, hour, minute);
  const join = lines.find((line) => line.at >= raidAt && line.text.trimEnd() === JOIN);
  if (!join) throw new Error(`${character} didn't join a raid after ${want.day} ${want.time}`);
  const fought = (from, to) => lines.some((line) => line.at > from && line.at < to && COMBAT.test(line.text));
  const login = lines.findIndex((line) => line.at > join.at && line.text.trimEnd() === WELCOME && fought(join.at, line.at) &&
    fought(line.at, line.at + 30 * MINUTE));
  if (login < 0) throw new Error(`${character} didn't log in again while fighting in the raid after ${want.day} ${want.time}`);
  const first = lines.slice(0, login + 1);
  const rest = lines.slice(login + 1);
  // This computer's UTC offset at the raid, and the other raider's computer's (step 5), 3 hours behind.
  const here = -new Date(year, MONTHS.indexOf(month), date, hour, minute).getTimezoneOffset();
  const west = here - HOURS * 60;
  const shift = -HOURS * 3600000;
  // EQLogParser names a file it archives by when it moved it (at a login or zoning, here a while after its last line).
  const base = path.basename(log.file);
  const archive = (by) => {
    const d = new Date(rest.at(-1).at + by + 95437);
    const when = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}` +
      `${pad(d.getUTCMinutes())}_${pad(d.getUTCSeconds())}${String(d.getUTCMilliseconds()).padStart(3, '0')}`;
    return { name: base.replace(/\.txt$/i, `_${when}.txt.gz`), at: d.getTime() };
  };
  const [archived, theirArchive] = [archive(0), archive(shift)];
  const files = {
    whole: path.join(logs, 'whole', base),
    first: path.join(logs, 'split', base),
    second: path.join(logs, 'split', archived.name),
    copy: path.join(logs, 'copy', base),
    theirFirst: path.join(logs, 'west', base),
    theirSecond: path.join(logs, 'west', theirArchive.name)
  };
  writeLog(files.whole, lines, 0, here);
  writeLog(files.first, first, 0, here);
  writeLog(files.second, rest, 0, here, archived.at);
  // An older copy of the first file, as it was half an hour before the login.
  writeLog(files.copy, first.filter((line) => line.at <= first.at(-1).at - 30 * MINUTE), 0, here);
  writeLog(files.theirFirst, first, shift, west);
  writeLog(files.theirSecond, rest, shift, west, theirArchive.at);
  if (sender) {
    const senderLog = logOf(sender, log.server);
    const senderLines = (await dayLines(senderLog.file, month, date)).get(year) ?? [];
    if (!senderLines.length) throw new Error(`${sender}'s log has nothing on ${want.day} ${year}`);
    files.sender = path.join(logs, 'sender', path.basename(senderLog.file));
    writeLog(files.sender, senderLines, 0, here);
  }
  const ends = first.at(-1).at;
  const begins = rest[0].at;
  results.logs = { whole: `${lines.length} lines`, first: `${first.length} lines, to ${clockOf(ends)}`,
    second: `${archived.name}: ${rest.length} lines, from ${clockOf(begins)}` };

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
  const viewport = { width: 1280, height: 1000 };
  const context = await browser.newContext({ viewport });
  // The zips the pages PUT to storage, kept in the page: the browser doesn't hand a Blob body to the test.
  await context.addInitScript(() => {
    const { open, send } = XMLHttpRequest.prototype;
    XMLHttpRequest.prototype.open = function (method, ...rest) { this.put = method === 'PUT'; return open.call(this, method, ...rest); };
    XMLHttpRequest.prototype.send = function (body) {
      if (this.put && body instanceof Blob) (window.sentZips ??= []).push(body);
      return send.call(this, body);
    };
  });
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
    : page.screenshot({ path: path.join(out, name) });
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
  const uploads = (raid, count, problem) => {
    const list = raid.uploads.map((u) => `${u.name}: ${u.state} ${u.characters.join('+')}`);
    if (raid.uploads.length !== count || raid.uploads.some((u) => u.state !== 'ready')) problem(`uploads: ${list}`);
    return list;
  };
  const open = async (page, id) => {
    await page.goto(`${origin}raid.html#${id}`);
    await page.waitForFunction(() => window.ForgeRaidPage?.window() !== undefined, null, { timeout: 30000 });
  };
  // Files dropped on the page, as from Explorer.
  const dropFiles = async (page, chosen) => {
    await page.evaluate(() => {
      if (document.getElementById('e2e-drop')) return;
      document.body.append(Object.assign(document.createElement('input'), { type: 'file', id: 'e2e-drop', multiple: true,
        hidden: true }));
    });
    await page.setInputFiles('#e2e-drop', chosen);
    await page.evaluate(() => {
      const data = new DataTransfer();
      for (const file of document.getElementById('e2e-drop').files) data.items.add(file);
      document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    });
  };
  // The log of this character in the list, and the ones listed: their titles and files.
  const entry = (page, who) => page.locator('#send-list button')
    .filter({ has: page.locator('.title', { hasText: new RegExp(`^${esc(who)}\\b`) }) }).first();
  const listedLogs = (page) => page.locator('#send-list button').evaluateAll((buttons) => buttons.map((b) => ({
    title: b.querySelector('.title').innerText.replace(/\s+/g, ' ').trim(),
    files: b.querySelector('.detail')?.innerText.replace(/\s+/g, ' ').trim() ?? '' })));
  // Chooses files (dropped, or with Choose log files), then the character's log: what the page said on adding them.
  const choose = async (page, chosen, who, drop = false) => {
    // Once the raid has a report, Add my log is in its Logs tab, which the button at the top opens.
    if (await page.locator('#head-add').isVisible()) await page.click('#head-add');
    if (drop) await dropFiles(page, chosen);
    else await page.setInputFiles('#send-pick-files', chosen);
    await page.waitForSelector('#send-list li', { timeout: 600000 });
    await idle(page);
    const said = await status(page);
    await entry(page, who).click();
    await idle(page);
    return said;
  };
  // Files added with Add log files once a log is listed: what the page said.
  const addFiles = async (page, chosen) => {
    await page.setInputFiles('#send-pick-files', chosen);
    await idle(page);
    return status(page);
  };
  const raids = (page) => page.locator('#send-raids button').evaluateAll((buttons) => buttons.map((b) => ({
    title: b.querySelector('.title').innerText.replace(/\s+/g, ' ').trim(),
    side: b.querySelector('.side').innerText.replace(/\s+/g, ' ').trim(), chosen: b.classList.contains('chosen') })));
  const picked = async (page) => (await raids(page)).filter((raid) => raid.chosen);
  const note = async (page) => squash(await page.locator('#send-raid-note').innerText());
  const cut = (page) => page.locator('#send-raid-cut').evaluate((p) => p.hidden ? null : p.innerText.replace(/\s+/g, ' ').trim());
  const summary = async (page) => squash(await page.locator('#send-summary').innerText());
  const listed = (page) => page.locator('#send-others-list > li:not(.ask)').evaluateAll((rows) => rows.map((row) => {
    const text = row.innerText.replace(/\s+/g, ' ').trim();
    const m = / (\d+) hours? (behind|ahead of) /.exec(text);
    return { character: row.querySelector('input').dataset.character, ticked: row.querySelector('input').checked,
      hours: m ? (m[2] === 'behind' ? 1 : -1) * Number(m[1]) : 0, cut: row.querySelector('.cut')?.innerText.trim() ?? null,
      text };
  }));
  const elsewhere = '— .*EQLogParser.* —';

  const created = await api('POST', 'raids', { title: 'Split raider log (test)', listed: false }, { 'X-Create-Code': CODE });
  if (!created?.id) throw new Error(`creating the raid page: ${JSON.stringify(created)}`);
  const id = created.id;
  const whole = {};
  let raidWindow = null;

  // 1. Add my log with the whole log.
  {
    const r = {};
    const problem = (text) => problems.push(`1 (whole log): ${text}`);
    const page = await context.newPage();
    watch(page, problem);
    try {
      await open(page, id);
      await choose(page, [files.whole], character);
      const button = () => page.locator('#send-raids button').filter({ hasText: want.day }).filter({ hasText: want.time });
      if (await button().count() === 0 && await page.locator('#send-more-raids').isVisible()) await page.click('#send-more-raids');
      await button().first().click();
      await idle(page);
      [whole.raid] = r.raids = await picked(page);
      whole.summary = r.summary = await summary(page);
      await page.click('#send-deliver');
      await idle(page);
      r.status = await status(page);
      if (r.status) problem(`sending says "${r.status}"`);
      const zips = await sentZips(page);
      if (zips.length !== 1) problem(`${zips.length} zips sent`);
      whole.zip = zips.at(-1);
      whole.text = whole.zip && entryOf(whole.zip, character, path.join(out, '1-whole.zip'));
      if (!whole.text) problem(`no log of ${character} in the zip sent`);
      r.zip = whole.zip?.length;
      const { raid } = await merged(id, 1);
      r.uploads = uploads(raid, 1, problem);
      results.whole = r;
    } catch (e) {
      problem(e.message);
      await shot(page, '1-error.png').catch(() => {});
      results.whole = r;
    }
    await page.close();
  }

  // 2. Both files dropped together.
  {
    const r = {};
    const problem = (text) => problems.push(`2 (both files): ${text}`);
    const page = await context.newPage();
    watch(page, problem);
    try {
      await open(page, id);
      await page.waitForFunction(() => window.ForgeRaidPage?.window()?.start, null, { timeout: 60000 });
      raidWindow = r.window = await page.evaluate(() => window.ForgeRaidPage.window());
      r.added = await choose(page, [files.first, files.second], character, true);
      if (r.added) problem(`adding them says "${r.added}"`);
      r.logs = await listedLogs(page);
      if (r.logs.length !== 1 || !/ · 2 files$/.test(r.logs[0].title)) problem(`the logs listed: ${JSON.stringify(r.logs)}`);
      await shot(page, '2-logs.png', '#send-list');
      r.raids = await picked(page);
      if (r.raids.length !== 1 || JSON.stringify(r.raids[0]) !== JSON.stringify(whole.raid)) {
        problem(`picked ${JSON.stringify(r.raids)}, from the whole log ${JSON.stringify(whole.raid)}`);
      }
      r.note = await note(page);
      if (!/^Picked /.test(r.note)) problem(`the note says "${r.note}"`);
      r.cut = await cut(page);
      if (r.cut !== null) problem(`a warning: "${r.cut}"`);
      r.summary = await summary(page);
      if (r.summary !== whole.summary) problem(`the clip: "${r.summary}", from the whole log "${whole.summary}"`);
      await page.click('#send-deliver');
      await idle(page);
      r.status = await status(page);
      if (r.status) problem(`sending says "${r.status}"`);
      const zip = (await sentZips(page)).at(-1);
      if (zip) fs.writeFileSync(path.join(out, '2-both.zip'), zip);
      r.zip = zip?.length;
      r.identical = !!zip && !!whole.zip && zip.equals(whole.zip);
      if (!r.identical) problem(`the zip sent (${zip?.length} bytes) isn't the whole log's (${whole.zip?.length} bytes)`);
      const { raid } = await merged(id, 2);
      r.uploads = uploads(raid, 2, problem);
      results.both = r;
    } catch (e) {
      problem(e.message);
      await shot(page, '2-error.png').catch(() => {});
      results.both = r;
    }
    await page.close();
  }

  // 3. The first file alone, then the second added, then an older copy of the first.
  {
    const r = {};
    const problem = (text) => problems.push(`3 (the first file): ${text}`);
    const page = await context.newPage();
    watch(page, problem);
    try {
      await open(page, id);
      await page.waitForFunction(() => window.ForgeRaidPage?.window()?.start, null, { timeout: 60000 });
      await choose(page, [files.first], character, true);
      r.raids = await picked(page);
      if (r.raids.length !== 1) problem(`picked ${JSON.stringify(r.raids)}`);
      r.note = await note(page);
      if (!/^Picked /.test(r.note) || /you left before it ended/.test(r.note)) problem(`the note says "${r.note}"`);
      r.cut = await cut(page);
      const early = (wallOf(raidWindow?.end) - ends) / MINUTE;
      const warning = new RegExp(`^Your log ends at ${esc(twelve(ends))}, (${gaps(early)}) before this raid ended\\. If the ` +
        `rest is in another file ${elsewhere} add that file too\\.$`);
      if (!warning.test(r.cut ?? '')) problem(`the warning: "${r.cut}", the raid page's raid ending ${raidWindow?.end}`);
      for (const width of [1280, 1920]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.locator('#send-raid').scrollIntoViewIfNeeded();
        await shot(page, `3-warning-${width}.png`, '#send-raid');
        await shot(page, `3-page-${width}.png`);
      }
      await page.setViewportSize(viewport);
      // The rest, from the archive folder.
      r.added = await addFiles(page, [files.second]);
      if (r.added) problem(`adding the second file says "${r.added}"`);
      r.logs = await listedLogs(page);
      if (r.logs.length !== 1 || !/ · 2 files$/.test(r.logs[0].title)) problem(`the logs listed: ${JSON.stringify(r.logs)}`);
      await entry(page, character).click();
      await idle(page);
      r.cutAfter = await cut(page);
      if (r.cutAfter !== null) problem(`with the second file, a warning: "${r.cutAfter}"`);
      r.summary = await summary(page);
      if (r.summary !== whole.summary) problem(`the clip: "${r.summary}", from the whole log "${whole.summary}"`);
      // An older copy of the first file.
      r.copy = await addFiles(page, [files.copy]);
      const older = new RegExp(`^Left out the copy of ${esc(base)} just chosen: it's an older copy of the one already listed\\.$`);
      if (!older.test(r.copy)) problem(`adding an older copy of the first file says "${r.copy}"`);
      r.logsAfter = await listedLogs(page);
      if (JSON.stringify(r.logsAfter) !== JSON.stringify(r.logs)) problem(`then the logs listed: ${JSON.stringify(r.logsAfter)}`);
      results.first = r;
    } catch (e) {
      problem(e.message);
      await shot(page, '3-error.png').catch(() => {});
      results.first = r;
    }
    await page.close();
  }

  // 4. The second file alone.
  {
    const r = {};
    const problem = (text) => problems.push(`4 (the second file): ${text}`);
    const page = await context.newPage();
    watch(page, problem);
    try {
      await open(page, id);
      await page.waitForFunction(() => window.ForgeRaidPage?.window()?.start, null, { timeout: 60000 });
      await choose(page, [files.second], character);
      r.logs = await listedLogs(page);
      if (r.logs.length !== 1 || / files$/.test(r.logs[0].title)) problem(`the logs listed: ${JSON.stringify(r.logs)}`);
      r.raids = await picked(page);
      if (r.raids.length !== 1) problem(`picked ${JSON.stringify(r.raids)}`);
      r.note = await note(page);
      if (!/^Picked /.test(r.note) || /you joined after it began/.test(r.note)) problem(`the note says "${r.note}"`);
      r.cut = await cut(page);
      const late = (begins - wallOf(raidWindow?.start)) / MINUTE;
      const warning = new RegExp(`^Your log starts at ${esc(twelve(begins))}, (${gaps(late)}) after this raid began\\. If ` +
        `the start is in another file ${elsewhere} add that file too\\.$`);
      if (!warning.test(r.cut ?? '')) problem(`the warning: "${r.cut}", the raid page's raid starting ${raidWindow?.start}`);
      await page.locator('#send-raid').scrollIntoViewIfNeeded();
      await shot(page, '4-warning.png', '#send-raid');
      results.second = r;
    } catch (e) {
      problem(e.message);
      await shot(page, '4-error.png').catch(() => {});
      results.second = r;
    }
    await page.close();
  }

  // 5. Other raiders' logs: the first file alone, then the second added.
  if (sender) {
    const r = {};
    const problem = (text) => problems.push(`5 (other raiders' logs): ${text}`);
    const page = await context.newPage();
    watch(page, problem);
    const theirs = async () => (await listed(page)).find((o) => o.character.toLowerCase() === character.toLowerCase());
    try {
      await open(page, id);
      await page.waitForFunction(() => window.ForgeRaidPage?.window()?.start, null, { timeout: 60000 });
      await choose(page, [files.sender, files.theirFirst], sender);
      r.first = await theirs();
      const warning = new RegExp(`^Their log ends at ${esc(twelve(ends + shift))}, .+ before this raid ended\\. If they ` +
        'have the rest in another file, add it too\\.$');
      if (!r.first || r.first.hours !== HOURS || !r.first.ticked || / files/.test(r.first.text) ||
        !warning.test(r.first.cut ?? '')) problem(`with the first file, ${character}'s log is listed as ${JSON.stringify(r.first)}`);
      await page.locator('#send-others').scrollIntoViewIfNeeded();
      await shot(page, '5-others-first.png', '#send-others');
      r.added = await addFiles(page, [files.theirSecond]);
      if (r.added) problem(`adding the second file says "${r.added}"`);
      await entry(page, sender).click();
      await idle(page);
      r.others = await listed(page);
      r.both = await theirs();
      if (r.others.filter((o) => o.character.toLowerCase() === character.toLowerCase()).length !== 1 || !r.both ||
        r.both.hours !== HOURS || !r.both.ticked || !/ · 2 files/.test(r.both.text) || r.both.cut !== null) {
        problem(`with both files, the other raiders' logs: ${JSON.stringify(r.others)}`);
      }
      await page.locator('#send-others').scrollIntoViewIfNeeded();
      await shot(page, '5-others.png', '#send-others');
      await page.click('#send-deliver');
      await idle(page);
      r.status = await status(page);
      if (r.status) problem(`sending says "${r.status}"`);
      const clips = (await sentZips(page)).map((zip, i) => entryOf(zip, character, path.join(out, `5-sent-${i + 1}.zip`)))
        .filter(Boolean);
      r.clips = clips.length;
      r.identical = clips.length === 1 && !!whole.text && clips[0].equals(moved(whole.text, shift));
      if (!r.identical) {
        const sent = clips[0]?.toString('latin1').split('\r\n') ?? [];
        const expected = whole.text ? moved(whole.text, shift).toString('latin1').split('\r\n') : [];
        const at = sent.findIndex((line, i) => line !== expected[i]);
        problem(`${clips.length} clips of ${character} sent, ${sent.length} lines, the whole log's ${expected.length}` +
          (at >= 0 ? `: line ${at + 1} is "${sent[at]}", not "${expected[at]}"` : ''));
      }
      const { raid } = await merged(id, 4);
      r.uploads = uploads(raid, 4, problem);
      results.others = r;
    } catch (e) {
      problem(e.message);
      await shot(page, '5-error.png').catch(() => {});
      results.others = r;
    }
    await page.close();
  } else {
    results.others = 'skipped: send.raid has no boxed character';
  }

  await api('DELETE', `raids/${id}`, null, { 'X-Edit-Token': created.editToken }).catch(() => {});
  await browser.close();
  server.close();
  fs.rmSync(logs, { recursive: true, force: true });
  console.log(JSON.stringify({ results, problems }, null, 2));
  process.exit(problems.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
