// End-to-end check of the shared raid pages against a local backend: the Functions host (Server/, `func start`) on
// Azurite, the pages served from the published wwwroot, headless Edge.
// node Tools/web-e2e/raidpages.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]
//   SITE_FOLDER: the published wwwroot. CONFIG: defaults to Tools/local.json; uses its "webForge" cases.
//   To run beside another backend, set FORGE_E2E_API (default http://localhost:7071/api), FORGE_E2E_STORAGE
//   (http://127.0.0.1:10000/devstoreaccount1), FORGE_E2E_CONNECTION (UseDevelopmentStorage=true; Azurite's connection
//   string when it runs on other ports) and FORGE_E2E_SITE_PORT (8080; Server/local.settings.json must allow the origin).
// For each case it makes clips the way raiders would send them (a clip zip as-is; raw logs clipped by raidclips.cs, plus
// one raw log zipped unclipped, which the server must re-filter), creates a raid on raids.html, adds the clips on
// raid.html under typed names and waits for the merge. Then:
// - the stored master log must be byte for byte the command-line Forge's on the server's re-filtered clips, over the
//   stored window;
// - every stored view file must equal what the merge page's engine (worker.js and the Bridge, in Edge) returns for the
//   same clips and window (encounters.json and segments.json too), and raid.js's Loot answers for other settings must
//   equal the engine's;
// - the bosses fought must be exactly the case's "encounters"; the manifest, the raid's results and (for listed raids) the
//   raid list carry the name they suggest and what was fought, the creator's title stays, and raid.html's Encounters
//   card lists the same bosses with no suggested name; clicking a boss whose span covers several stored fights picks
//   one (its kill, else its last pull) and Fights shows it without an error; the segment picker's sums must add up from
//   the stored segments.json, everything picked to the whole raid's (segments.cjs), and every pick's player breakdowns,
//   from the stored breakdown-N.json (which must equal the engine's), to the picker's rows (breakdown.cjs); the fight
//   bar says what's picked in words, and its strip, Previous and Next, ← and → and Whole raid pick what they say
//   (navigation.cjs); the stored events-N.json must equal the engine's, and the Events tab's rows the stored master
//   log's lines (events.cjs);
//   the Abilities and Buffs & Debuffs tabs, from the stored actions-N.json (which must equal the engine's, its spells
//   begun the stored master log's cast lines), must add up (actions.cjs); so must the Tanking tab, from the stored
//   tanking-N.json (which must equal the engine's and agree with its actions and the stored master log), and show the
//   case's facts; a raid merged before it says so (tanking.cjs); the Crowd Control tab, from the stored cc-N.json
//   (which must equal the engine's), must list the stored master log's mez breaks and landings (cc.cjs); the stored
//   roles-N.json must equal the engine's, and the Abilities tab's spell value, "used by most others of their class" and
//   healing, and the Class column and class row of the Damage Done, Healing and Damage Taken tables, be what the stored
//   files give, and a raid page built before the roles data was kept say so under a player's abilities (roles.cjs); the
//   classes the stored classes.json holds, as the raid server inferred them, must be those the raid page works out from
//   the raid dumps, the spells cast and the spell catalog, raider for raider (loot.cjs);
// - each part is read in its tab of the report; every tab opens, the Damage Done, Healing and Damage Taken tables match
//   the Summary, Back/Forward step through tabs and open rows, a copied address (tab, open row, pick) opens the same in
//   a fresh page, the old raid.html#<id> still opens the report, and only another raid's address reloads (tabs.cjs);
//   Healing's Overheal and Overheal % are the stored breakdowns' and the master log's, and a raid page built before
//   overheal was kept (or before breakdowns) shows "—" and says why (overheal.cjs);
// - each pet is counted in its owner's row in the Summary and the tables, with the same totals, and apart with "Show pets
//   separately"; pets' deaths are left out of every count until "Show pet deaths"; both settings open a fresh page from
//   its address, and a raid page built before pets were matched to their owners shows every pet apart and every death
//   (pets.cjs);
// - re-filtered clips must hold no chat; a broken upload must be turned away and can be removed with the edit link;
//   unlisted raids stay off the list;
// - starting a raid takes the guild code (Server/local.settings.json's hash is of CODE); a wrong one is refused;
// - the last raid is deleted with its edit link: the page goes back to the list, and the raid's rows and blobs are gone.
// Then "Add my log", with CONFIG's "send" section (as send.cjs): on a new raid's page, which must not load the engine
// before the raider starts, the folder is dropped, the character and raid picked (no raid is picked for them: the page
// has no times yet; once its creator sets times the raid that lines up is picked by itself, and they're unset again)
// and the clip sent, after which the character and raid lists fold away. The zip sent and the one stored must be
// EQLogClipper.exe's for the same logs and raid, byte for byte, and the master log the command-line Forge's on it. Sent
// again from a reloaded page, the raid must be picked by the page's times (and, the page's people being the clip's, not
// questioned); sent once more from the merge page (Save
// zip, Send it to a raid page, the offer on the raid page), which must make no request off its own site. Neither may
// change the master log, and the hand-over is forgotten once sent. A clip zip dropped on the raid page must go to
// "Add a zip I already made" without loading the engine.
// Then "Start from my log", with the same folder and raid: on raids.html, which must not load the engine before the raider
// starts, the folder is dropped and the character and raid picked; the page's name must be CONFIG's send.raid.title and
// its times and reference those of the raid. The raid page is started with the clip: the zip sent and the one stored
// must be the clipper's, byte for byte, and the master log the command-line Forge's. Its first upload is made to fail:
// then only the raider's name may be editable, and the retry sends the clip to the page already made. After Start over
// the first page is offered (raids/match: listed, the same time and people); declined, the same raid under another
// name must start a second raid page and leave the first as it was. Start over once more and the offer taken must
// send the clip to the offered page, leave its master log as it was and make no page. Then the same from the merge
// page (Save zip, Start a raid page with it), which must make no request off its own site, and raids.html's offer of
// it, which must not load the engine, is offered the raid's pages (declined) and is forgotten once started.
// On raids.html the empty-page form must start folded (under "No log yet?"), the "Start a raid page from my log" button
// must show without scrolling with its steps hidden until it is pressed (and again after Close), and clicking a row of
// the raid list must open its raid.
// Last, two made-up listed raids are sent their logs: their stored loot must keep the spell rune and key lists and the
// items never looted, raid.html's Loot tab must show them as worked out by hand (and say so for a raid merged before),
// and loot.html must add both up per person and per item, with its filters (loot.cjs; loot/loot-*.png).
// The stored support-N.json and support.json must be the engine's and keep its rules for groups, gifts and casts, and
// raid.html's Support tab must add them up, its exact proc damage no more than the stored master log's lines of those
// procs; a raid merged before the tab must say so. The first raid refuses a raid dump from another server, takes a made-up
// one of its own groups (merged in, placed by the time zones, its rows stored, not removable without the edit link), and
// gives the first merge back once its creator removes it (support.cjs; support-*.png, support-old.png, raid-dumps.png).
// Screenshots: raids.png, raid.png, encounters.png, segments.png, segments-kills.png, breakdown-*.png, events-*.png, graphs-*.png,
// tab-*.png, meter-*.png, overheal-*.png, tanking*.png, roles-*.png, support-*.png, support-old.png, raid-dumps.png,
// address-fresh.png, pets-*.png, add-my-log/*.png, start-from-log/*.png, loot/*.png.
const { chromium } = require('playwright-core');
const { execFileSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const [site, out, configPath = path.join(__dirname, '..', 'local.json')] = process.argv.slice(2);
if (!site || !out) throw new Error('Usage: node raidpages.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
const { cases } = config.webForge;
const sendConfig = config.send;
const { clipper, unzip, raidLine } = require('./clipper.cjs');
const { checkSegments } = require('./segments.cjs');
const { checkNavigation } = require('./navigation.cjs');
const { checkEvents } = require('./events.cjs');
const { checkTabs, checkAddress, checkDeathBadge } = require('./tabs.cjs');
const { showView } = require('./views.cjs');
const { checkDeaths } = require('./deaths.cjs');
const { checkOverheal, checkOldOverheal } = require('./overheal.cjs');
const { checkGraphs } = require('./graphs.cjs');
const { checkPets, checkOldPets } = require('./pets.cjs');
const actions = require('./actions.cjs');
const { checkCc } = require('./cc.cjs');
const tanking = require('./tanking.cjs');
const roles = require('./roles.cjs');
const loot = require('./loot.cjs');
const support = require('./support.cjs');
const root = path.join(__dirname, '..', '..');
const cli = path.join(root, 'Cli', 'bin', 'Release', 'net10.0', 'Forge.Cli.dll');
const dotnet = path.join(os.homedir(), '.dotnet', process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
const API = process.env.FORGE_E2E_API ?? 'http://localhost:7071/api';
const STORAGE = process.env.FORGE_E2E_STORAGE ?? 'http://127.0.0.1:10000/devstoreaccount1';
const CONNECTION = process.env.FORGE_E2E_CONNECTION ?? 'UseDevelopmentStorage=true';
const CODE = 'local-guild-code';
const PORT = Number(process.env.FORGE_E2E_SITE_PORT ?? 8080); // Server/local.settings.json allows this origin
const LOOT_SETTINGS = [
  { needLimit: 0, ignore: [], everything: false },
  { needLimit: 1, ignore: ['*Rune*', 'Cloth Cap'], everything: false },
  { needLimit: 2, ignore: ['*a*'], everything: true },
  {}
];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.json': 'application/json', '.zip': 'application/zip' };

// A case's "encounters" (one or a list of { name, zone, raid, attempts, killed }) must be exactly the bosses: same rows,
// same order, no extras. A row's "result" text (when read from the page) must say "Killed hh:mm:ss" or, for
// killed: null, "Not killed".
function encounterProblems(c, rows) {
  if (!('encounters' in c)) return [];
  const expected = [c.encounters].flat();
  const keys = ['name', 'zone', 'raid', 'attempts', 'killed'];
  const value = (v) => v === '' || v === undefined ? null : v;
  const problems = [];
  if (rows.length !== expected.length) {
    problems.push(`Encounters shows ${rows.length} rows (${rows.map((r) => r.name).join(', ')}), not ${expected.length}`);
  }
  expected.forEach((want, i) => {
    const row = rows[i];
    if (!row) return;
    if (keys.some((k) => k in want && value(want[k]) !== value(row[k]))) {
      problems.push(`Encounters row ${i + 1} is ${JSON.stringify(Object.fromEntries(keys.map((k) => [k, value(row[k])])))}, not ${JSON.stringify(want)}`);
    }
    if ('result' in row && 'killed' in want) {
      const says = want.killed ? `Killed ${want.killed.slice(11)}` : 'Not killed';
      if (row.result !== says) problems.push(`Encounters row ${i + 1} says "${row.result}", not "${says}"`);
    }
  });
  return problems;
}

const helper = (...args) => JSON.parse(execFileSync(dotnet, ['run', path.join(__dirname, 'raidclips.cs'), '--', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim().split(/\r?\n/).pop());

async function api(method, route, body) {
  const response = await fetch(`${API}/${route}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined });
  const json = await response.json();
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${json.error}`);
  return json;
}

// The site, pointed at the local backend: raid-config.js and the raid pages' Content-Security-Policy.
function localSite(target) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(site, target, { recursive: true });
  const config = fs.readFileSync(path.join(target, 'raid-config.js'), 'utf8');
  const [, apiUrl] = config.match(/api:\s*'([^']+)'/);
  const [, storageUrl] = config.match(/storage:\s*'([^']+)'/);
  fs.writeFileSync(path.join(target, 'raid-config.js'), config.replace(apiUrl, API).replace(storageUrl, STORAGE));
  for (const page of ['raids.html', 'raid.html', 'loot.html']) {
    const file = path.join(target, page);
    const html = fs.readFileSync(file, 'utf8');
    const local = html.replace(new URL(apiUrl).origin, new URL(API).origin).replace(new URL(storageUrl).origin, new URL(STORAGE).origin);
    if (local === html) throw new Error(`${page}'s CSP doesn't name ${new URL(apiUrl).origin}`);
    fs.writeFileSync(file, local);
  }
  // A page without the raid pages' CSP, for running the merge page's engine directly.
  fs.writeFileSync(path.join(target, '__bridge.html'), '<!doctype html><meta charset="utf-8"><title>bridge</title>');
}

// What raiders send for a case: a clip zip goes as it is; raw logs are clipped, except the last, which is zipped whole.
function uploads(c, folder) {
  const zips = c.files.filter((f) => /\.zip$/i.test(f));
  const raw = c.files.filter((f) => !/\.zip$/i.test(f)).map((file) => {
    const who = c.identities?.[path.basename(file)];
    if (!who) return file;
    const copy = path.join(folder, 'renamed', `eqlog_${who.character}_${who.server}.txt`);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(file, copy);
    return copy;
  });
  const sent = zips.map((file) => ({ file, name: path.basename(file).split('_')[1].split('+')[0] }));
  if (raw.length) {
    const clipped = raw.length > 1 ? raw.slice(0, -1) : raw;
    const made = helper('clip', path.join(folder, 'clips'), c.reference, '5', ...clipped);
    for (const file of made.clips) sent.push({ file, name: path.basename(file).split('_')[1] });
    if (raw.length > 1) {
      const whole = raw.at(-1);
      const zip = path.join(folder, 'clips', `${path.basename(whole, '.txt')}.zip`);
      fs.rmSync(zip, { force: true });
      execFileSync('pwsh', ['-NoProfile', '-Command', `Compress-Archive -LiteralPath '${whole}' -DestinationPath '${zip}'`]);
      sent.push({ file: zip, name: path.basename(whole).split('_')[1], whole: true });
    }
  }
  return sent;
}

// Lines a clip must never hold: tells, says, group/guild/raid/channel chat, auctions, out-of-character. The only says and
// shouts allowed are those of the case's "mobSpeakers", a fixed list checked by hand, so the check doesn't trust the
// rule it checks.
const CHAT = / (tells you|tell you|says?|shouts?|auctions?|tells (the )?(group|guild|raid)|tells \w+:\d+|says out of character)[,:]? '/;
const SAID = /^\[[^\]]+\] (.+?) (?:says|shouts), '/;

function chatIn(zip, folder, speakers = []) {
  fs.rmSync(folder, { recursive: true, force: true });
  execFileSync('pwsh', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${folder}'`]);
  const mobs = new Set(speakers);
  const found = [];
  for (const name of fs.readdirSync(folder)) {
    for (const line of fs.readFileSync(path.join(folder, name), 'utf8').split('\n')) {
      if (!CHAT.test(line)) continue;
      const said = SAID.exec(line);
      if (!said || !mobs.has(said[1])) found.push(line.slice(0, 27));
    }
  }
  return found;
}

function native(reference, start, end, clips, folder) {
  fs.rmSync(folder, { recursive: true, force: true });
  execFileSync(dotnet, [cli, reference, start, end, folder, ...clips], { encoding: 'utf8' });
  const master = fs.readdirSync(folder).find((name) => name.endsWith('.txt'));
  return { bytes: fs.readFileSync(path.join(folder, master)), name: master };
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const served = path.join(out, 'site');
  localSite(served);
  const clipRoot = path.join(out, 'served-clips');
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = pathname.startsWith('/__clips/') ? path.join(clipRoot, pathname.slice(9)) : path.join(served, pathname);
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  }).listen(PORT);
  const base = `http://localhost:${PORT}/`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const results = {};
  const problems = [];
  const raids = [];

  for (const [index, c] of cases.entries()) {
    const folder = path.join(out, c.name.replace(/\W+/g, '-'));
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    const r = { name: c.name };
    const problem = (text) => problems.push(`${c.name}: ${text}`);
    const sent = uploads(c, folder);
    r.sent = sent.map((s) => `${s.name}: ${path.basename(s.file)} (${fs.statSync(s.file).size} bytes${s.whole ? ', unclipped' : ''})`);

    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1100, height: 1000 } });
    const page = await context.newPage();
    page.on('dialog', (d) => d.accept());
    page.on('pageerror', (e) => problem(`page error ${e.message}`));
    page.on('console', (m) => {
      // A rejected upload's confirm answers 400 and a wrong guild code 403, which the browser also logs.
      if (m.type() === 'error' && !/favicon|status of 40[03]/.test(m.text())) problem(m.text());
    });

    // raids.html: create the raid (the second one unlisted).
    const unlisted = index % 2 === 1;
    await page.goto(base + 'raids.html');
    await page.waitForFunction(() => !document.getElementById('list-status').textContent.startsWith('Loading'));
    // The empty-page form is folded away under "No log yet?".
    if (await page.locator('#create-form').isVisible()) problem('the empty-page form is not folded away');
    await page.click('#create > summary');
    await page.fill('#title', `${c.name} (test)`);
    if (unlisted) await page.check('#unlisted');
    if (index === 0) {
      await page.fill('#create-code', 'not-the-code');
      await page.click('#create-button');
      await page.waitForSelector('#create-error', { state: 'visible', timeout: 30000 });
      r.wrongCode = await page.locator('#create-error').innerText();
      if (!/guild code isn't right/.test(r.wrongCode)) problem(`a wrong guild code says: ${r.wrongCode}`);
      if (await page.locator('#created').isVisible()) problem('a wrong guild code started a raid');
    }
    await page.fill('#create-code', CODE);
    await page.click('#create-button');
    await page.waitForSelector('#created', { state: 'visible' });
    const again = await context.newPage();
    await again.goto(base + 'raids.html');
    if (await again.inputValue('#create-code') !== CODE) problem('raids.html did not remember the guild code');
    await again.close();
    const editLink = await page.locator('#edit-link').innerText();
    const shareLink = await page.locator('#share-link').innerText();
    const [, id, token] = editLink.match(/#([^/]+)\/(.+)$/);
    if (!shareLink.endsWith(`raid.html#${id}`)) problem(`the share link is ${shareLink}`);
    raids.push({ id, title: `${c.name} (test)`, unlisted });
    r.raid = id;

    // raid.html: add the clips under typed names; the first case also sends a broken zip and removes it.
    await page.click('#open-raid');
    await page.waitForSelector('#uploads', { state: 'visible' });
    if (!page.url().endsWith(`#${id}`)) problem(`the edit token stayed in the address bar: ${page.url()}`);
    if (!await page.locator('#editor').isVisible()) problem('the edit link did not open the editor');
    const send = async (file, name) => {
      await page.evaluate(() => { document.getElementById('add-zip').open = true; });
      await page.fill('#uploader', name);
      await page.setInputFiles('#clip', file);
      await page.click('#add-button');
      await page.waitForFunction(() => {
        const s = document.getElementById('add-status').textContent;
        return !document.getElementById('add-button').disabled && s && !/^(Starting|Sending|Checking)/.test(s);
      }, null, { timeout: 120000 });
      return page.locator('#add-status').innerText();
    };
    if (index === 0) {
      const broken = path.join(folder, 'broken.zip');
      fs.writeFileSync(broken, 'not a zip');
      r.broken = await send(broken, 'Somebody');
      if (/Thanks/.test(r.broken)) problem(`the broken zip was taken: ${r.broken}`);
    }
    r.added = [];
    for (const s of sent) r.added.push(`${s.name}: ${await send(s.file, s.name)}`);
    if (index === 0) {
      const rows = page.locator('#upload-list tr.upload');
      await page.waitForFunction(() => document.querySelectorAll('#upload-list tr.upload').length > 0);
      r.uploadRows = await rows.evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, ' ').trim()));
      const broken = page.locator('#upload-list tr.upload', { hasText: 'broken.zip' });
      if (await broken.count()) {
        await broken.locator('button.remove').click();
        await page.waitForFunction(() => ![...document.querySelectorAll('#upload-list tr.upload')].some((row) => row.textContent.includes('broken.zip')),
          null, { timeout: 30000 }).catch(() => problem('the broken upload could not be removed'));
      }
    }

    // Wait for the merge.
    let t = Date.now();
    await page.waitForFunction(() => document.getElementById('raid-status').textContent.startsWith('Merged') ||
      document.getElementById('raid-status').classList.contains('error'), null, { timeout: 900000 });
    r.status = await page.locator('#raid-status').innerText();
    if (!r.status.startsWith('Merged')) { problem(`the merge failed: ${r.status}`); results[c.name] = r; await context.close(); continue; }
    await page.waitForSelector('#report', { state: 'visible', timeout: 60000 });
    r.mergeSeconds = (Date.now() - t) / 1000;
    const raid = await api('GET', `raids/${id}`);
    r.uploads = raid.uploads.map((u) => `${u.name}: ${u.state} ${u.characters.join('+')} ${u.lines} lines${u.message ? ` (${u.message})` : ''}`);
    const ready = raid.uploads.filter((u) => u.state === 'ready');
    if (ready.length !== sent.length) problem(`${ready.length} of ${sent.length} clips were merged in`);
    const stored = raid.results.base;
    const read = async (name, json = true) => {
      const response = await fetch(stored + name);
      if (!response.ok) throw new Error(`${name}: ${response.status}`);
      return json ? response.json() : Buffer.from(await response.arrayBuffer());
    };
    const manifest = await read('manifest.json');
    r.manifest = manifest;

    // The server's re-filtered clips: no chat, and the same merge as the command-line Forge.
    const clean = helper('fetch', CONNECTION, id, path.join(clipRoot, String(index)), ...ready.map((u) => u.id));
    r.chat = Object.fromEntries(clean.map((zip) => [path.basename(zip), chatIn(zip, path.join(folder, 'unzipped', path.basename(zip)), c.mobSpeakers).length]));
    for (const [zip, n] of Object.entries(r.chat)) if (n) problem(`${zip} still holds ${n} chat lines`);
    let master = null;
    if (manifest.exportable) {
      const expected = native(manifest.reference, manifest.start, manifest.end, clean, path.join(folder, 'native'));
      master = await read(manifest.fileName, false);
      r.master = { name: manifest.fileName, bytes: master.length, identical: master.equals(expected.bytes), sameName: expected.name === manifest.fileName };
      if (!r.master.identical || !r.master.sameName) problem(`the stored master log differs from the command-line Forge's (${expected.name})`);
    } else problem('the raid has no master log');

    // The merge page's engine on the same clips and window.
    const bridgePage = await context.newPage();
    await bridgePage.goto(base + '__bridge.html');
    const holderQueries = ['', 'rune', '*of*', 'zzz-nothing'];
    const engine = await bridgePage.evaluate(async ({ files, reference, start, end, bins, lootSettings, holderQueries }) => {
      const worker = new Worker('worker.js', { type: 'module' });
      await new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => data.ready ? resolve() : reject(new Error(data.error));
      });
      const pending = new Map();
      let next = 0;
      worker.onmessage = ({ data }) => {
        if (data.progress !== undefined) return;
        const p = pending.get(data.id);
        pending.delete(data.id);
        if (data.error) p.reject(new Error(data.error)); else p.resolve(data.result);
      };
      const call = (command, args = {}) => new Promise((resolve, reject) => {
        const id = ++next;
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, command, ...args });
      });
      const loaded = await Promise.all(files.map(async (f) => new File([await (await fetch(f.url)).blob()], f.name)));
      await call('add', { files: loaded });
      const got = { describe: await call('build', { reference, start, end }), note: await call('summary') };
      for (const b of bins) got[`timeline-${b}`] = await call('timeline', { bins: b });
      got.fights = await call('fights');
      got['fight-0'] = await call('fight', { start: got.fights.start, end: got.fights.end });
      for (const f of got.fights.fights) got[`fight-${f.number}`] = await call('fight', { start: f.start, end: f.end });
      for (const f of got.fights.fights) got[`breakdown-${f.number}`] = await call('breakdown', { number: f.number });
      for (const f of got.fights.fights) got[`events-${f.number}`] = await call('events', { number: f.number });
      for (const f of got.fights.fights) got[`deaths-${f.number}`] = await call('deaths', { number: f.number });
      for (const f of got.fights.fights) got[`graphs-${f.number}`] = await call('graphs', { number: f.number });
      for (const f of got.fights.fights) got[`actions-${f.number}`] = await call('actions', { number: f.number });
      for (const f of got.fights.fights) got[`cc-${f.number}`] = await call('cc', { number: f.number });
      for (const f of got.fights.fights) got[`tanking-${f.number}`] = await call('tanking', { number: f.number });
      for (const f of got.fights.fights) got[`roles-${f.number}`] = await call('roles', { number: f.number });
      for (const f of got.fights.fights) got[`support-${f.number}`] = await call('support', { number: f.number, dumps: [] });
      got.supportRaid = await call('supportRaid', { dumps: [] });
      got.loot = await call('loot', { settings: JSON.stringify({ everything: true }) });
      got.lootSettings = [];
      for (const s of lootSettings) got.lootSettings.push(await call('loot', { settings: JSON.stringify(s) }));
      got.holders = [];
      for (const q of holderQueries) got.holders.push(await call('lootHolders', { query: q }));
      got.encounters = await call('encounters');
      got.segments = await call('segments');
      worker.terminate();
      return got;
    }, { files: clean.map((zip) => ({ url: `/__clips/${index}/${path.basename(zip)}`, name: path.basename(zip) })),
      reference: manifest.reference, start: manifest.start, end: manifest.end, bins: manifest.timelines, lootSettings: LOOT_SETTINGS,
      holderQueries });
    await bridgePage.close();
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    r.compared = [];
    const files = ['describe', ...manifest.timelines.map((b) => `timeline-${b}`), 'fights', 'fight-0',
      ...engine.fights.fights.map((f) => `fight-${f.number}`), 'loot', 'encounters', 'segments'];
    for (const name of files) {
      const mine = await read(`${name}.json`);
      if (!same(mine, engine[name])) problem(`${name}.json differs from the engine's answer`);
      else r.compared.push(name);
    }
    // Each fight's player breakdown, and how big they are.
    if (!manifest.breakdown) problem('the manifest doesn\'t say the breakdowns are stored');
    r.breakdowns = { files: 0, bytes: 0, largest: 0 };
    for (const f of engine.fights.fights) {
      const raw = await read(`breakdown-${f.number}.json`, false);
      if (!same(JSON.parse(raw.toString('utf8')), engine[`breakdown-${f.number}`])) problem(`breakdown-${f.number}.json differs from the engine's answer`);
      Object.assign(r.breakdowns, { files: r.breakdowns.files + 1, bytes: r.breakdowns.bytes + raw.length, largest: Math.max(r.breakdowns.largest, raw.length) });
    }
    // Each fight's events, and how big they are.
    if (!manifest.events) problem('the manifest doesn\'t say the events are stored');
    r.events = { files: 0, bytes: 0, largest: 0 };
    for (const f of engine.fights.fights) {
      const raw = await read(`events-${f.number}.json`, false);
      if (!same(JSON.parse(raw.toString('utf8')), engine[`events-${f.number}`])) problem(`events-${f.number}.json differs from the engine's answer`);
      Object.assign(r.events, { files: r.events.files + 1, bytes: r.events.bytes + raw.length, largest: Math.max(r.events.largest, raw.length) });
    }
    // Each fight's death timelines (the Deaths tab).
    if (!manifest.deaths) problem('the manifest doesn\'t say the death timelines are stored');
    r.deathFiles = { files: 0, bytes: 0, largest: 0 };
    for (const f of engine.fights.fights) {
      const raw = await read(`deaths-${f.number}.json`, false);
      if (!same(JSON.parse(raw.toString('utf8')), engine[`deaths-${f.number}`])) problem(`deaths-${f.number}.json differs from the engine's answer`);
      Object.assign(r.deathFiles, { files: r.deathFiles.files + 1, bytes: r.deathFiles.bytes + raw.length, largest: Math.max(r.deathFiles.largest, raw.length) });
    }
    // Each fight's graphs.
    if (!manifest.graphs) problem('the manifest doesn\'t say the graphs are stored');
    r.graphs = { files: 0, bytes: 0, largest: 0 };
    for (const f of engine.fights.fights) {
      const raw = await read(`graphs-${f.number}.json`, false);
      if (!same(JSON.parse(raw.toString('utf8')), engine[`graphs-${f.number}`])) problem(`graphs-${f.number}.json differs from the engine's answer`);
      Object.assign(r.graphs, { files: r.graphs.files + 1, bytes: r.graphs.bytes + raw.length, largest: Math.max(r.graphs.largest, raw.length) });
    }
    // Each fight's actions (Abilities, Buffs & Debuffs), and its spells begun against the stored master log's cast lines.
    if (!manifest.actions) problem('the manifest doesn\'t say the actions are stored');
    r.actions = { files: 0, bytes: 0, largest: 0 };
    for (const f of engine.fights.fights) {
      const raw = await read(`actions-${f.number}.json`, false);
      if (!same(JSON.parse(raw.toString('utf8')), engine[`actions-${f.number}`])) problem(`actions-${f.number}.json differs from the engine's answer`);
      Object.assign(r.actions, { files: r.actions.files + 1, bytes: r.actions.bytes + raw.length, largest: Math.max(r.actions.largest, raw.length) });
    }
    if (manifest.exportable) {
      const cast = actions.countLog((await read(manifest.fileName, false)).toString('utf8'), engine.fights.fights.map((f) => {
        const a = engine[`actions-${f.number}`];
        return { number: f.number, start: a.start, seconds: a.seconds, casts: a.uses.filter((u) => u[3] === 0).length };
      }));
      Object.assign(r.actions, cast.r);
      for (const p of cast.problems) problem(`actions: ${p}`);
    }
    // Each fight's crowd control (the Crowd Control tab).
    if (!manifest.cc) problem('the manifest doesn\'t say the crowd control is stored');
    r.ccFiles = { files: 0, bytes: 0, largest: 0 };
    for (const f of engine.fights.fights) {
      const raw = await read(`cc-${f.number}.json`, false);
      if (!same(JSON.parse(raw.toString('utf8')), engine[`cc-${f.number}`])) problem(`cc-${f.number}.json differs from the engine's answer`);
      Object.assign(r.ccFiles, { files: r.ccFiles.files + 1, bytes: r.ccFiles.bytes + raw.length, largest: Math.max(r.ccFiles.largest, raw.length) });
    }
    // Each fight's tanking, against the engine's, its actions and the stored master log (tanking.cjs).
    const tankStored = await tanking.checkStored({ read, engine, manifest, master });
    r.tanking = tankStored.r;
    for (const p of tankStored.problems) problem(`tanking: ${p}`);
    // Each fight's support and the raid's groups, against the engine's and its rules (support.cjs).
    const supportStored = await support.checkStored({ read, engine, manifest });
    r.support = supportStored.r;
    for (const p of supportStored.problems) problem(`support: ${p}`);
    // Each fight's roles data (cast times, healing by target), and how big they are.
    if (!manifest.roles) problem('the manifest doesn\'t say the roles data is stored');
    r.roles = { files: 0, bytes: 0, largest: 0 };
    for (const f of engine.fights.fights) {
      const raw = await read(`roles-${f.number}.json`, false);
      if (!same(JSON.parse(raw.toString('utf8')), engine[`roles-${f.number}`])) problem(`roles-${f.number}.json differs from the engine's answer`);
      Object.assign(r.roles, { files: r.roles.files + 1, bytes: r.roles.bytes + raw.length, largest: Math.max(r.roles.largest, raw.length) });
    }
    if (manifest.fights !== engine.fights.fights.length) problem(`the manifest lists ${manifest.fights} fights, the engine ${engine.fights.fights.length}`);
    // What the raid fought: the case's bosses, and the name they suggest kept beside the creator's title, never over it.
    for (const p of encounterProblems(c, engine.encounters.encounters)) problem(p);
    r.encounters = { title: engine.encounters.title, fought: engine.encounters.fought, bosses: engine.encounters.encounters.length };
    if (manifest.title !== engine.encounters.title || manifest.fought !== engine.encounters.fought) {
      problem(`the manifest suggests "${manifest.title}" (${manifest.fought}), the engine "${engine.encounters.title}" (${engine.encounters.fought})`);
    }
    if (raid.results.suggested !== engine.encounters.title || (raid.results.fought ?? '') !== engine.encounters.fought) {
      problem(`the raid's results suggest ${JSON.stringify([raid.results.suggested, raid.results.fought])}`);
    }
    if (raid.title !== `${c.name} (test)`) problem(`the merge changed the raid's title to ${raid.title}`);
    if (!unlisted) {
      const item = (await api('GET', 'raids')).raids.find((x) => x.id === id);
      if ((item?.fought ?? '') !== engine.encounters.fought) problem(`the raid list says it fought ${item?.fought ?? 'nothing'}`);
    }
    const note = (await read('note.txt', false)).toString('utf8');
    if (note !== engine.note) problem('note.txt differs from the engine\'s summary'); else r.compared.push('note');
    // raid.js's own answers (what timeline.js, fights.js and loot.js get on the raid page).
    const adapter = await page.evaluate(async ({ lootSettings, holderQueries, fights }) => {
      const call = window.ForgeRaidResults;
      const got = { lootSettings: [], holders: [] };
      for (const s of lootSettings) got.lootSettings.push(await call('loot', { settings: JSON.stringify(s) }));
      for (const q of holderQueries) got.holders.push(await call('lootHolders', { query: q }));
      got.whole = await call('fight', { start: fights.start, end: fights.end });
      got.timeline = await call('timeline', { bins: 250 });
      got.otherRange = await call('fight', { start: fights.start, end: fights.start }).then(() => 'answered', (e) => e.message);
      return got;
    }, { lootSettings: LOOT_SETTINGS, holderQueries, fights: engine.fights });
    LOOT_SETTINGS.forEach((s, i) => {
      if (!same(adapter.lootSettings[i], engine.lootSettings[i])) problem(`raid.js's Loot for ${JSON.stringify(s)} differs from the engine's`);
    });
    holderQueries.forEach((q, i) => {
      if (!same(adapter.holders[i], engine.holders[i])) problem(`raid.js's holders for "${q}" differ from the engine's`);
    });
    if (!same(adapter.whole, engine['fight-0'])) problem('raid.js\'s whole-raid fight differs');
    if (!same(adapter.timeline, engine['timeline-200'])) problem('raid.js didn\'t answer 250 bins with the 200-bin timeline');
    r.otherRange = adapter.otherRange;
    r.loot = { groups: engine.loot.groups.length, players: engine.lootSettings[0].players.length,
      holders: engine.holders.map((h) => h.holders.length) };

    // The page itself, each part in its tab: timeline rows, fights, loot, no "What differed?", the download link.
    await showView(page, 'logs');
    await page.waitForSelector('#timeline .tl-row', { timeout: 60000 });
    r.page = {
      cards: await page.locator('#cards .metric').evaluateAll((cards) => cards.map((card) => card.innerText.replace(/\s+/g, ' '))),
      timelineRows: await page.locator('#timeline .tl-row').count(),
      download: await page.locator('#download').getAttribute('href')
    };
    const fights = page.locator('#fights .fight-row:not(.whole)');
    await fights.first().waitFor({ timeout: 60000 }).catch(() => {});
    r.page.fights = await fights.count();
    if (r.page.fights !== engine.fights.fights.length) problem(`raid.html lists ${r.page.fights} fights, not ${engine.fights.fights.length}`);
    if (r.page.fights) {
      const range = await fights.evaluateAll((rows) => {
        const row = rows.reduce((a, b) => Number(b.dataset.events) > Number(a.dataset.events) ? b : a);
        return `[data-start="${row.dataset.start}"][data-end="${row.dataset.end}"]`;
      });
      await page.click(`#fights .fight-row${range}`);
      const rows = page.locator(`#fights .fight-detail${range} .amounts tbody tr`);
      await rows.first().waitFor({ timeout: 60000 }).catch(() => problem('the busiest fight shows no rows'));
      r.page.inspectButtons = await page.locator('#fights .inspect:visible').count();
      if (r.page.inspectButtons) problem('raid.html offers "What differed?"');
    }
    await showView(page, 'loot');
    await page.waitForFunction(() => {
      const intro = document.getElementById('loot-intro');
      return intro && intro.textContent !== 'Reading the loot…' || document.querySelector('#loot .notice.error');
    }, null, { timeout: 60000 });
    for (const error of await page.locator('#loot .notice.error').allInnerTexts()) problem(`Loot view says ${error}`);
    r.page.loot = Object.fromEntries(await page.locator('#loot .metric').evaluateAll((cards) => cards.map((card) =>
      [card.querySelector('.label').textContent, card.querySelector('.value').textContent])));
    for (const [label, value] of Object.entries(c.loot ?? {})) {
      if (r.page.loot[label] !== value) problem(`raid.html's Loot shows ${label} ${r.page.loot[label] ?? 'nothing'}, expected ${value}`);
    }
    // Encounters: one row per boss the engine found, and no suggested name (the page has its own title).
    await showView(page, 'summary');
    await page.waitForSelector('#encounters .enc-row, #encounters .notice', { timeout: 60000 }).catch(() => {});
    r.page.encounters = await page.locator('#encounters .enc-row').evaluateAll((rows) => rows.map((row) =>
      [row.dataset.name, row.dataset.start, row.dataset.end, row.dataset.killed || null]));
    const bosses = engine.encounters.encounters.map((e) => [e.name, e.start, e.end, e.killed ?? null]);
    if (!same(r.page.encounters, bosses)) problem(`raid.html's Encounters shows ${JSON.stringify(r.page.encounters)}, not ${JSON.stringify(bosses)}`);
    const cardRows = await page.locator('#encounters .enc-row').evaluateAll((rows) => rows.map((row) => ({
      name: row.dataset.name, zone: row.dataset.zone, raid: row.dataset.raid, attempts: Number(row.dataset.attempts),
      killed: row.dataset.killed || null, result: row.querySelector('.result')?.textContent.trim() ?? null })));
    for (const p of encounterProblems(c, cardRows)) problem(`raid.html's ${p}`);
    if (await page.locator('#encounters .enc-title').count()) problem('raid.html suggests a raid page name');
    const stray = await page.locator('#encounters').evaluate((e) => [...e.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).length);
    if (stray) problem(`raid.html's Encounters card has ${stray} stray text nodes`);
    for (const error of await page.locator('#encounters .notice.error').allInnerTexts()) problem(`Encounters says ${error}`);
    if (r.page.encounters.length) await page.locator('#encounters').screenshot({ path: path.join(folder, 'encounters.png') });
    // A boss whose span covers several stored fights (several attempts, or a raid with no boss found) picks one stored
    // fight, the kill or else its last pull, because a raid page shows only those; Fights must show it, not an error.
    const storedFights = engine.fights.fights;
    r.page.encounterPicks = [];
    for (const e of engine.encounters.encounters) {
      if (storedFights.filter((f) => f.start <= e.end && f.end >= e.start).length < 2) continue;
      await showView(page, 'summary');
      const sent = page.evaluate(() => new Promise((resolve) =>
        document.addEventListener('forge:select-range', (ev) => resolve(ev.detail), { once: true })));
      await page.locator(`#encounters .enc-row[data-start="${e.start}"][data-end="${e.end}"]`).first().click();
      const pick = await Promise.race([sent, new Promise((resolve) => setTimeout(() => resolve(null), 10000))]);
      r.page.encounterPicks.push({ name: e.name, attempts: e.attempts, pick });
      const fight = pick && storedFights.find((f) => f.start === pick.start && f.end === pick.end);
      if (!fight) { problem(`clicking ${e.name} on raid.html picked ${JSON.stringify(pick)}, not a stored fight`); continue; }
      if (e.killed && !(fight.start <= e.killed && e.killed <= fight.end)) problem(`clicking ${e.name} picked fight ${fight.number}, not its kill`);
      await showView(page, 'logs');
      const shown = await page.locator(`#fights .fight-detail[data-start="${fight.start}"][data-end="${fight.end}"]`)
        .waitFor({ timeout: 60000 }).then(() => true, () => false);
      if (!shown) problem(`clicking ${e.name} on raid.html didn't show fight ${fight.number} in Fights`);
      for (const error of await page.locator('#fights .notice.error:visible').allInnerTexts()) {
        if (error.trim()) problem(`after clicking ${e.name}, Fights says ${error}`);
      }
    }
    if ([c.encounters ?? []].flat().some((e) => e.attempts > 1) && !r.page.encounterPicks.length) {
      problem('no encounter on raid.html spans several stored fights to click');
    }
    // The segment picker, from the stored segments.json.
    const segments = await checkSegments(page, folder);
    r.page.segments = segments.r;
    for (const p of segments.problems) problem(`raid.html's segments: ${p}`);
    // The fight bar: what's picked in words, the strip, Previous and Next, the arrow keys and Whole raid.
    const navigation = await checkNavigation(page, folder);
    r.page.navigation = navigation.r;
    for (const p of navigation.problems) problem(`raid.html's navigation: ${p}`);
    // The Events tab, from the stored events-N.json.
    if (master) {
      const events = await checkEvents(page, folder, master, { race: `${base}raid.html#${id}` });
      r.page.events = events.r;
      for (const p of events.problems) problem(`raid.html's events: ${p}`);
    }

    // The tabs, the tables, Back/Forward, and the address in a fresh page.
    const tabs = await checkTabs(page, folder);
    r.page.tabs = tabs.r;
    for (const p of tabs.problems) problem(`raid.html's tabs: ${p}`);
    const address = await checkAddress(page, context, base, id, folder);
    r.page.address = address.r;
    for (const p of address.problems) problem(`raid.html's address: ${p}`);
    // Pets in their owners' rows and their deaths, from the stored segments.json, the settings opening a fresh page; then
    // as a raid page built before owners were named shows them (pets.cjs).
    const pets = await checkPets(page, folder, { context, base, id });
    r.page.pets = pets.r;
    for (const p of pets.problems) problem(`raid.html's pets: ${p}`);
    const oldPets = await checkOldPets(browser, `${base}raid.html#${id}`, stored, folder);
    r.page.oldPets = oldPets.r;
    for (const p of oldPets.problems) problem(`raid.html's old pets: ${p}`);
    // Overheal from the stored breakdowns, against the stored master log; then as a raid page built before it was kept,
    // or before breakdowns, shows it (overheal.cjs).
    const overheal = await checkOverheal(page, folder, master);
    r.page.overheal = overheal.r;
    for (const p of overheal.problems) problem(`raid.html's overheal: ${p}`);
    const oldOverheal = await checkOldOverheal(browser, `${base}raid.html#${id}`, stored, folder);
    r.page.oldOverheal = oldOverheal.r;
    for (const p of oldOverheal.problems) problem(`raid.html's old overheal: ${p}`);

    // The Deaths tab from the stored deaths-N.json, against the stored master log (deaths.cjs).
    if (master) {
      const deaths = await checkDeaths(page, folder, master);
      r.page.deaths = deaths.r;
      for (const p of deaths.problems) problem(`raid.html's deaths: ${p}`);
    }
    // The Crowd Control tab from the stored cc-N.json, against the stored master log (cc.cjs).
    if (master) {
      const crowd = await checkCc(page, folder, master);
      r.page.cc = crowd.r;
      for (const p of crowd.problems) problem(`raid.html's cc: ${p}`);
    }
    // A raid merged before the Deaths tab (its manifest without "deaths"): a death in the Summary still opens its recap.
    // Nor "cc": the Crowd Control tab says it was merged before the tab existed.
    {
      const old = await browser.newPage();
      await old.route(`${stored}manifest.json`, async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        delete json.deaths;
        delete json.cc;
        await route.fulfill({ response, json });
      });
      await old.goto(`${base}raid.html#${id}`);
      const death = old.locator('.seg-panel[data-metric="deaths"] tbody tr button.bd-link').first();
      if (await death.waitFor({ timeout: 120000 }).then(() => true, () => false)) {
        await death.click();
        r.page.oldRaidRecap = await old.locator('dialog.bd-dialog[open] .bd-death.open').waitFor({ timeout: 60000 }).then(() => true, () => false);
        if (!r.page.oldRaidRecap) problem('on a raid merged before the Deaths tab, a death didn\'t open its recap');
        r.page.oldRaidTimelines = await old.evaluate(() => window.ForgeViews.deaths.has(1));
        if (r.page.oldRaidTimelines) problem('a raid merged before the Deaths tab says it has death timelines');
      } else if ((engine.segments?.fights ?? []).some((f) => f.deaths.some((d) => d[4] === 1 && d[5] !== 1))) {
        // A raider's death (not a pet's, which the Summary leaves out, pets.js).
        problem('on a raid merged before the Deaths tab, the Summary lists no deaths');
      }
      await old.waitForSelector('#report', { state: 'visible', timeout: 120000 }).catch(() => {});
      await showView(old, 'cc', {});
      r.page.oldRaidCc = await old.waitForFunction(() => {
        const shown = window.ForgeViews.cc?.current?.();
        return shown?.old ? document.querySelector('#cc-view .notice')?.textContent ?? '' : false;
      }, null, { timeout: 60000 }).then((h) => h.jsonValue(), () => null);
      if (!r.page.oldRaidCc?.includes('merged before the Crowd Control tab')) {
        problem(`on a raid merged before the Crowd Control tab, the tab says ${JSON.stringify(r.page.oldRaidCc)}`);
      }
      await old.close();
    }

    const graphs = await checkGraphs(page, folder);
    r.page.graphs = graphs.r;
    for (const p of graphs.problems) problem(`raid.html's graphs: ${p}`);

    // Abilities and Buffs & Debuffs, from the stored actions-N.json.
    const actionData = await actions.checkData(page);
    const actionViews = await actions.checkViews(page, folder);
    r.page.actions = actionViews.r;
    for (const p of [...actionData.problems, ...actionViews.problems]) problem(`raid.html's actions: ${p}`);
    if (r.page.download !== stored + manifest.fileName) problem(`the download link is ${r.page.download}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(folder, 'raid.png'), fullPage: true });
    // Tanking, from the stored tanking-N.json; a raid merged before it says so (tanking.cjs).
    const tank = await tanking.checkCase(page, folder, c.name, configPath);
    r.page.tanking = tank.r;
    for (const p of tank.problems) problem(`raid.html's tanking: ${p}`);
    const oldTanking = await tanking.checkOld(browser, `${base}raid.html#${id}`, stored, folder);
    r.page.oldTanking = oldTanking.r;
    for (const p of oldTanking.problems) problem(`raid.html's old tanking: ${p}`);

    // Spell value, what most of a class used, healing, and the meters' classes, from the stored roles-N.json (roles.cjs);
    // then a raid page stored before the roles data was kept.
    const roleData = await roles.checkData(page);
    const roleViews = await roles.checkViews(page, folder);
    // The raid server's classes (classes.json) against the page's, before the roles' check gives and forgets a raid dump.
    const storedClasses = await loot.checkStoredClasses(page, manifest.classes ? await read('classes.json') : null);
    r.page.storedClasses = storedClasses.r;
    for (const p of storedClasses.problems) problem(`the stored classes.json: ${p}`);
    const roleClasses = await roles.checkClasses(page, folder);
    r.page.roles = { fights: roleData.fights, heals: roleData.heals, views: roleViews.r, classes: roleClasses.r };
    for (const p of [...roleData.problems, ...roleViews.problems, ...roleClasses.problems]) problem(`raid.html's roles: ${p}`);
    for (const p of (await roles.checkOld(browser, `${base}raid.html#${id}`, stored)).problems) problem(`raid.html's old roles: ${p}`);

    // A reader without the edit link sees no editor (nor its Settings button); the header offers the rest.
    const reader = await browser.newPage();
    await reader.goto(`${base}raid.html#${id}`);
    await reader.waitForSelector('#raid-actions', { state: 'visible' });
    r.readerEditor = await reader.locator('#editor').isVisible() || await reader.locator('#head-settings').isVisible();
    if (r.readerEditor) problem('a reader without the edit link sees the editor');
    await reader.waitForSelector('#report', { state: 'visible', timeout: 120000 }).catch(() => {});
    const badge = await checkDeathBadge(reader);
    r.page.deathBadge = badge.r;
    for (const p of badge.problems) problem(`raid.html, freshly loaded: ${p}`);
    await reader.close();

    // The Support tab from the stored support-N.json, its procs against the stored master log; a raid merged before it says
    // so; and the first raid's raid dumps, added and removed (support.cjs). Each dump merges the raid again.
    const supportCase = await support.checkCase(page, folder, master ? { text: master.toString('utf8'), reference: manifest.reference } : null);
    r.page.support = supportCase.r;
    for (const p of supportCase.problems) problem(`raid.html's support: ${p}`);
    const oldSupport = await support.checkOld(browser, `${base}raid.html#${id}`, stored, folder);
    r.page.oldSupport = oldSupport.r;
    for (const p of oldSupport.problems) problem(`raid.html's old support: ${p}`);
    if (index === 0) {
      const dumps = await support.checkDumpUpload({ page, id, folder, api, apiBase: API, blobs: () => helper('blobs', CONNECTION, id),
        server: raid.server, data: supportCase.data });
      r.page.dumps = dumps.r;
      for (const p of dumps.problems) problem(`raid.html's raid dumps: ${p}`);
    }

    // Rename through the editor, which the header's Settings opens in the Logs tab.
    await page.click('#head-settings');
    await page.fill('#edit-title', `${c.name} (renamed)`);
    await page.click('#edit-form button[type=submit]');
    await page.waitForFunction((t) => document.getElementById('raid-title').textContent === t, `${c.name} (renamed)`, { timeout: 30000 })
      .catch(() => problem('renaming did not take'));
    raids.at(-1).title = `${c.name} (renamed)`;

    // Merge again (the editor's button, once, on the first raid): the same clips merged once more into new results, which
    // the page switches to by itself, with the same master log. A merge with the same inputs used to be skipped, so the
    // button did nothing for a raid merged before an update.
    if (index === 0) {
      const before = (await api('GET', `raids/${id}`)).results?.base;
      const previous = await page.locator('#rebuild-status').innerText();
      if (!previous.includes('Last successful merge:')) problem('the editor does not show the previous merge time');
      await page.click('#rebuild');
      await page.waitForFunction(() => document.getElementById('rebuild').disabled &&
        /Waiting to merge|Merging/.test(document.getElementById('rebuild-status').textContent), null, { timeout: 15000 })
        .catch(() => problem('Merge again did not show progress and prevent a second click'));
      let after = null;
      for (const started = Date.now(); Date.now() - started < 240000;) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const now = await api('GET', `raids/${id}`);
        if (now.status === 'ready' && now.results?.base && now.results.base !== before) { after = now; break; }
        if (now.status === 'failed') break;
      }
      r.mergeAgain = { before, after: after?.results?.base ?? null };
      if (!after) problem('Merge again did not merge the raid again into new results');
      else {
        await page.waitForFunction((b) => document.getElementById('download')?.href?.startsWith(b), after.results.base, { timeout: 60000 })
          .catch(() => problem("after Merge again the page didn't switch to the new results by itself"));
        const current = await page.locator('#rebuild-status').innerText();
        const stamp = current.split('Last successful merge: ')[1];
        if (current === previous || !current.startsWith('Merge complete.') || !stamp ||
            !(await page.locator('#raid-status').innerText()).includes(stamp) || await page.locator('#rebuild').isDisabled())
          problem('Merge again did not show the updated merge time in both settings and Logs and re-enable the button');
        const againManifest = await (await fetch(after.results.base + 'manifest.json')).json();
        const again = Buffer.from(await (await fetch(after.results.base + againManifest.fileName)).arrayBuffer());
        r.mergeAgain.sameMaster = master ? again.equals(master) : null;
        if (master && !again.equals(master)) problem('Merge again changed the master log');
      }
    }

    // The last raid: delete it with the edit link (asked first; "Keep it" keeps it).
    if (index === cases.length - 1) {
      await page.click('#delete-raid');
      await page.waitForSelector('#delete-confirm', { state: 'visible' });
      r.deleteQuestion = await page.locator('#delete-question').innerText();
      await page.click('#delete-no');
      if (await page.locator('#delete-confirm').isVisible() || !(await fetch(`${API}/raids/${id}`)).ok) problem('"Keep it" did not keep the raid');
      await page.click('#delete-raid');
      await Promise.all([page.waitForURL(/raids\.html$/, { timeout: 30000 }), page.click('#delete-yes')])
        .catch(() => problem('deleting did not go back to raids.html'));
      const gone = await fetch(`${API}/raids/${id}`);
      const left = helper('blobs', CONNECTION, id);
      r.deleted = { status: gone.status, blobs: left.length };
      if (gone.status !== 404) problem(`the deleted raid still answers ${gone.status}`);
      if (left.length) problem(`the deleted raid left ${left.join(', ')}`);
      raids.pop();
      r.deletedFromList = !(await api('GET', 'raids')).raids.some((x) => x.id === id);
      if (!r.deletedFromList) problem('the deleted raid is still on the public list');
    }
    results[c.name] = r;
    await context.close();
  }

  // Add my log: a clip made on raid.html itself, sent three ways to one new raid.
  if (sendConfig) {
    const want = sendConfig.raid;
    const r = {};
    const problem = (text) => problems.push(`Add my log: ${text}`);
    const folder = path.join(out, 'add-my-log');
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const shot = (page, name, part) => part ? page.locator(part).screenshot({ path: path.join(folder, name) })
      : page.screenshot({ path: path.join(folder, name), fullPage: true });
    const logsFolder = path.join(sendConfig.folder, 'Logs');
    const logs = fs.readdirSync(logsFolder).filter((name) => /^eqlog_.*\.txt$/i.test(name)).map((name) => path.join(logsFolder, name));
    const expected = await clipper(logs, path.join(folder, 'clipper'), {
      main: (line) => new RegExp(`^${want.character}\\s`).test(line), raidLine: raidLine(want) });
    const clip = fs.readFileSync(expected.zip);
    r.clipper = { name: path.basename(expected.zip), bytes: clip.length };

    const created = await fetch(`${API}/raids`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Create-Code': CODE },
      body: JSON.stringify({ title: 'Add my log (test)', listed: false }) }).then((res) => res.json());
    const id = created.id;
    raids.push({ id, title: 'Add my log (test)', unlisted: true });
    r.raid = id;
    // The raid's times as its creator might set them: the first and last line of the raider's own log in the clip (which
    // can start well before the raid, so the note may say the raid "ends with" them rather than lines up).
    const setTimes = (start, end) => fetch(`${API}/raids/${id}`, { method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Edit-Token': created.editToken },
      body: JSON.stringify({ start, end }) }).then((res) => { if (!res.ok) throw new Error(`setting the times: ${res.status}`); });
    const clipTimes = (() => {
      const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const [, text] = [...unzip(expected.zip)].find(([name]) => name.toLowerCase().includes(`_${want.character.toLowerCase()}_`));
      const stamps = text.toString('utf8').split(/\r?\n/).map((line) => /^\[\w{3} (\w{3}) (\d{1,2}) ([\d:]{8}) (\d{4})\]/.exec(line))
        .filter(Boolean).map(([, month, date, time, year]) =>
          `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}-${date.padStart(2, '0')} ${time}`);
      return { start: stamps[0], end: stamps.at(-1) };
    })();

    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1100, height: 1000 } });
    // The zips the pages PUT to storage, kept in the page: the browser doesn't hand a Blob body to the test.
    await context.addInitScript(() => {
      const { open, send } = XMLHttpRequest.prototype;
      XMLHttpRequest.prototype.open = function (method, ...rest) { this.put = method === 'PUT'; return open.call(this, method, ...rest); };
      XMLHttpRequest.prototype.send = function (body) {
        if (this.put && body instanceof Blob) (window.sentZips ??= []).push(body);
        return send.call(this, body);
      };
    });
    const sentZip = (page) => page.evaluate(async () => {
      const blob = window.sentZips?.at(-1);
      if (!blob) return null;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let text = '';
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(text);
    }).then((text) => text && Buffer.from(text, 'base64'));
    let failing = false;  // an upload made to fail on purpose: its error isn't a problem
    const watch = (page, name) => {
      page.on('pageerror', (e) => problem(`${name}: page error ${e.message}`));
      page.on('console', (m) => {
        if (['error', 'warning'].includes(m.type()) && !/favicon/.test(m.text()) && !failing) problem(`${name}: ${m.text()}`);
      });
    };
    const idle = (page) => page.waitForFunction(() => !document.getElementById('send-view').classList.contains('busy'),
      null, { timeout: 900000 });
    const drop = async (page, file) => {
      const cdp = await page.context().newCDPSession(page);
      const data = { items: [], files: [file], dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 300, y: 300, data });
    };
    const status = (page) => page.locator('#send-status').evaluate((box) => box.hidden ? '' : box.innerText);
    // The folder dropped and the character picked: the raids are listed, or one is picked and clipped.
    const start = async (page) => {
      await drop(page, sendConfig.folder);
      await page.waitForSelector('#send-list li', { timeout: 300000 });
      await idle(page);
      if (await page.locator('#send-more-logs').isVisible()) await page.click('#send-more-logs');
      await page.locator('#send-list button')
        .filter({ has: page.locator('.title', { hasText: new RegExp(`^${want.character}\\s`) }) }).first().click();
      await idle(page);
    };
    const pickRaid = async (page) => {
      const button = () => page.locator('#send-raids button').filter({ hasText: want.day }).filter({ hasText: want.time });
      if (await button().count() === 0 && await page.locator('#send-more-raids').isVisible()) await page.click('#send-more-raids');
      await button().first().click();
      await idle(page);
    };
    // The raid once it has merged this many clips, and its master log.
    const merged = async (count, raidId = id) => {
      const until = Date.now() + 900000;
      for (;;) {
        const raid = await api('GET', `raids/${raidId}`);
        const ready = raid.uploads.filter((u) => u.state === 'ready');
        if (raid.status === 'ready' && ready.length === count) {
          const manifest = await (await fetch(`${raid.results.base}manifest.json`)).json();
          const master = manifest.exportable
            ? Buffer.from(await (await fetch(raid.results.base + manifest.fileName)).arrayBuffer()) : null;
          return { raid, manifest, master };
        }
        if (raid.status === 'failed' || raid.uploads.some((u) => u.state === 'rejected')) {
          throw new Error(`the raid failed: ${raid.message ?? raid.uploads.map((u) => u.message).join(', ')}`);
        }
        if (Date.now() > until) throw new Error(`${ready.length} of ${count} clips merged in after 15 minutes`);
        await wait(2000);
      }
    };
    const unchanged = (name, now, first) => {
      const same = first.master && now.master?.equals(first.master) && now.manifest.fileName === first.manifest.fileName;
      if (!same) problem(`${name} changed the master log`);
      return same;
    };

    try {
      // 1. On the raid page, before it has times: the raid is picked by the raider.
      const page = await context.newPage();
      watch(page, 'raid.html');
      const requests = [];
      page.on('request', (req) => requests.push(req.url()));
      await page.goto(`${base}raid.html#${id}`);
      await page.waitForSelector('#send-folder', { state: 'visible' });
      await page.waitForFunction(() => /^No logs yet/.test(document.getElementById('raid-status').textContent));
      await wait(500);
      r.engineBeforeStart = page.workers().length + requests.filter((url) => /_framework\/|worker\.js/.test(url)).length;
      if (r.engineBeforeStart) problem('raid.html loaded the engine before the raider started');
      await shot(page, 'r1-raid-page.png');
      await start(page);
      r.noTimes = await page.locator('#send-raid-note').innerText();
      if (!/no raid time yet/.test(r.noTimes)) problem(`with no raid times the note says "${r.noTimes}"`);
      if (await page.locator('#send-raids button.chosen').count()) problem('a raid was picked although the page has no times');
      await shot(page, 'r2-raids.png');
      // The raid's creator sets its times while the raids are listed: the one that lines up is picked by itself. Then
      // they're unset again, so the first clip sets them.
      r.timesArrive = { times: clipTimes };
      await setTimes(clipTimes.start, clipTimes.end);
      await page.evaluate(() => window.ForgeRaidPage.reload());
      await page.waitForSelector('#send-raids button.chosen', { timeout: 60000 }).catch(() => {});
      await idle(page);
      r.timesArrive.chosen = await page.locator('#send-raids button.chosen .title').allInnerTexts();
      r.timesArrive.note = await page.locator('#send-raid-note').innerText();
      if (r.timesArrive.chosen.length !== 1 || !r.timesArrive.chosen[0].includes(want.day)
        || !r.timesArrive.chosen[0].includes(want.time)) problem(`once the page had times it picked ${r.timesArrive.chosen.join(', ') || 'nothing'}`);
      if (!/^Picked .* this raid page's /.test(r.timesArrive.note)) problem(`once the page had times the note says "${r.timesArrive.note}"`);
      await setTimes('', '');
      await page.evaluate(() => window.ForgeRaidPage.reload());
      await page.waitForFunction(() => window.ForgeRaidPage.window() === null, null, { timeout: 30000 });
      await pickRaid(page);
      r.boxed = await page.locator('#send-boxed-list input').evaluateAll((boxes) => boxes.map((box) => box.dataset.character));
      if (JSON.stringify(r.boxed) !== JSON.stringify(want.boxed)) problem(`boxed ${r.boxed}, expected ${want.boxed}`);
      r.name = await page.inputValue('#send-name');
      const characters = [want.character, ...r.boxed].join(' + ').slice(0, 40);
      if (r.name.toLowerCase() !== characters.toLowerCase()) problem(`the name is "${r.name}", expected "${characters}"`);
      r.button = await page.locator('#send-deliver').innerText();
      await page.locator('#send-save').scrollIntoViewIfNeeded();
      await shot(page, 'r3-ready.png');
      await page.click('#send-deliver');
      await idle(page);
      r.status = await status(page);
      if (r.status) problem(`sending says "${r.status}"`);
      r.result = await page.locator('#send-result-file').innerText();
      if (!/^Sent /.test(r.result)) problem(`after sending: "${r.result}"`);
      if (await page.locator('#send-deliver').isVisible()) problem('Send my clip is still offered after sending');
      r.folded = { character: await page.locator('#send-character').isVisible(), raid: await page.locator('#send-raid').isVisible() };
      if (r.folded.character || r.folded.raid) problem('the character and raid lists are still shown after sending');
      const first = await merged(1);
      await page.waitForFunction(() => document.getElementById('raid-status').textContent.startsWith('Merged'), null,
        { timeout: 60000 }).catch(() => problem('raid.html does not show the clip merged'));
      await shot(page, 'r4-sent.png', '#uploads');
      const sent = await sentZip(page);
      const upload = first.raid.uploads[0];
      const [clean] = helper('fetch', CONNECTION, id, path.join(clipRoot, 'add-my-log'), upload.id);
      r.sent = { name: upload.name, fileName: upload.fileName, characters: upload.characters, lines: upload.lines,
        sameName: upload.fileName === path.basename(expected.zip), sameBytes: sent?.equals(clip) ?? null,
        storedSameBytes: fs.readFileSync(clean).equals(clip) };
      if (!r.sent.sameName) problem(`the clip was sent as ${upload.fileName}, the clipper's is ${path.basename(expected.zip)}`);
      if (!r.sent.sameBytes) problem('the zip sent differs from the clipper\'s');
      if (!r.sent.storedSameBytes) problem('the stored clip differs from the clipper\'s zip');
      if (first.master) {
        const cli = native(first.manifest.reference, first.manifest.start, first.manifest.end, [clean], path.join(folder, 'native'));
        r.master = { name: first.manifest.fileName, bytes: first.master.length, identical: cli.bytes.equals(first.master),
          sameName: cli.name === first.manifest.fileName };
        if (!r.master.identical || !r.master.sameName) problem(`the master log differs from the command-line Forge's (${cli.name})`);
      } else problem('the clip gave no master log');

      // 2. Sent again from the reloaded page, which now has times: the raid is picked for the raider.
      await page.reload();
      await page.waitForFunction(() => window.ForgeRaidPage?.window() !== null, null, { timeout: 30000 });
      r.window = await page.evaluate(() => window.ForgeRaidPage.window());
      await start(page);
      r.matched = {
        chosen: await page.locator('#send-raids button.chosen .title').allInnerTexts(),
        note: await page.locator('#send-raid-note').innerText()
      };
      if (r.matched.chosen.length !== 1 || !r.matched.chosen[0].includes(want.day) || !r.matched.chosen[0].includes(want.time)) {
        problem(`the page picked ${r.matched.chosen.join(', ') || 'nothing'}`);
      }
      if (!/^Picked .* lines up with this raid page's/.test(r.matched.note)) problem(`the picked raid's note: "${r.matched.note}"`);
      if (!await page.locator('#send-deliver').isVisible()) problem('the picked raid was not made ready to send');
      // The page's people are the clip's: checked against them, and no "Is this the right raid?" warning.
      r.roster = { checked: await page.locator('#send-roster-warning').getAttribute('data-checked'),
        warned: await page.locator('#send-roster-warning').isVisible() };
      if (!r.roster.checked) problem('the clip was not checked against the raid page\'s people');
      if (r.roster.warned) problem(`the same clip was warned: "${await page.locator('#send-roster-warning').innerText()}"`);
      await page.locator('#send-raid').scrollIntoViewIfNeeded();
      await shot(page, 'r5-picked.png', '#send-raid');
      await page.click('#send-deliver');
      await idle(page);
      const second = await merged(2);
      r.secondSame = unchanged('sending the same clip again', second, first);

      // 3. From the merge page: Save zip, Send it to a raid page, then the offer on the raid page.
      const index = await context.newPage();
      watch(index, 'index.html');
      let onIndex = true;
      const offSite = [];
      index.on('request', (req) => {
        if (onIndex && !/^(blob|data):/.test(req.url()) && !req.url().startsWith(base)) offSite.push(req.url());
      });
      await index.goto(`${base}index.html#send`);
      await start(index);
      await pickRaid(index);
      const [download] = await Promise.all([index.waitForEvent('download'), index.click('#send-deliver')]);
      const saved = path.join(folder, 'saved', download.suggestedFilename());
      await download.saveAs(saved);
      await idle(index);
      r.handoff = { savedSame: fs.readFileSync(saved).equals(clip) };
      if (!r.handoff.savedSame) problem('Save zip on the merge page differs from the clipper\'s zip');
      await index.click('#send-handoff');
      await index.fill('#send-handoff-link', `${base}raids.html`);
      await index.click('#send-handoff-form button[type=submit]');
      r.handoff.wrongLink = await index.locator('#send-handoff-error').innerText();
      if (!/list of raids/.test(r.handoff.wrongLink)) problem(`a raids.html link says "${r.handoff.wrongLink}"`);
      await index.fill('#send-handoff-link', `${base}raid.html#${id}`);
      await shot(index, 'h1-merge-page.png', '#send-save');
      onIndex = false;
      await Promise.all([index.waitForURL(new RegExp(`raid\\.html#${id}$`)), index.click('#send-handoff-form button[type=submit]')]);
      r.handoff.offSite = offSite;
      if (offSite.length) problem(`the merge page made requests off its site: ${offSite.join(', ')}`);
      await index.waitForSelector('#handoff', { state: 'visible', timeout: 30000 });
      r.handoff.offer = (await index.locator('#handoff').innerText()).replace(/\s+/g, ' ').trim();
      if (!r.handoff.offer.includes(path.basename(saved))) problem(`the offer names no ${path.basename(saved)}: "${r.handoff.offer}"`);
      r.handoff.name = await index.inputValue('#handoff-name');
      r.handoff.engine = index.workers().length;
      if (r.handoff.engine) problem('the hand-over offer loaded the engine');
      await shot(index, 'h2-offer.png', '#handoff');
      await index.click('#handoff-send');
      await index.waitForFunction(() => !/^(Sending|Checking)|^$/.test(document.getElementById('handoff-status').textContent),
        null, { timeout: 120000 });
      r.handoff.status = await index.locator('#handoff-status').innerText();
      if (!/^Sent /.test(r.handoff.status)) problem(`the hand-over says "${r.handoff.status}"`);
      r.handoff.sentSame = (await sentZip(index))?.equals(clip) ?? null;
      if (!r.handoff.sentSame) problem('the handed-over zip sent differs from the clipper\'s');
      const third = await merged(3);
      r.handoff.same = unchanged('sending the handed-over clip', third, first);
      const [handed] = helper('fetch', CONNECTION, id, path.join(clipRoot, 'add-my-log-handed'),
        third.raid.uploads.find((u) => !first.raid.uploads.concat(second.raid.uploads).some((x) => x.id === u.id)).id);
      r.handoff.storedSameBytes = fs.readFileSync(handed).equals(clip);
      if (!r.handoff.storedSameBytes) problem('the handed-over clip stored differs from the clipper\'s zip');
      await index.waitForFunction(() => document.getElementById('raid-status').textContent.startsWith('Merged 3'), null,
        { timeout: 60000 }).catch(() => {});
      await shot(index, 'h3-sent.png', '#handoff');
      await index.reload();
      await index.waitForSelector('#raid-actions', { state: 'visible' });
      r.handoff.kept = await index.evaluate((raid) => window.ForgeViews.send.handoff.take(raid).then((entry) => entry !== null), id);
      if (r.handoff.kept || await index.locator('#handoff').isVisible()) problem('the handed-over clip is still offered after sending');
      // A clip zip dropped on the page goes to "Add a zip I already made", ready to send as it is; the engine stays unloaded.
      await drop(index, expected.zip);
      await index.waitForFunction(() => document.getElementById('clip').files.length === 1, null, { timeout: 10000 })
        .catch(() => {});
      r.droppedZip = await index.evaluate(() => ({ open: document.getElementById('add-zip').open,
        file: document.getElementById('clip').files[0]?.name ?? null, status: document.getElementById('add-status').textContent }));
      r.droppedZip.engine = index.workers().length;
      if (!r.droppedZip.open || r.droppedZip.file !== path.basename(expected.zip)) {
        problem(`a dropped clip zip went to ${r.droppedZip.open ? 'Add a zip without its file' : 'the send view'}`);
      }
      if (r.droppedZip.engine || await index.locator('#send-list li').count()) problem('a dropped clip zip started making a clip');
      await shot(index, 'h4-dropped-zip.png', '#add-log');
      r.uploads = third.raid.uploads.map((u) => `${u.name}: ${u.state} ${u.characters.join('+')} ${u.lines} lines`);
    } catch (e) {
      problem(e.message);
    }
    results.addMyLog = r;
    results.startFromLog = await startFromLog();
    await context.close();

    // Start from my log: a raid page started on raids.html from the raider's folder, then from the merge page's zip.
    async function startFromLog() {
      const s = {};
      const problem = (text) => problems.push(`Start from my log: ${text}`);
      const dir = path.join(out, 'start-from-log');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const shot = (page, name, part) => part ? page.locator(part).screenshot({ path: path.join(dir, name) })
        : page.screenshot({ path: path.join(dir, name), fullPage: true });
      const characters = [want.character, ...want.boxed].join(' + ').slice(0, 40);
      const engineLoaded = (page, requests) => page.workers().length + requests.filter((url) => /_framework\/|worker\.js/.test(url)).length;
      // The raid made, its clip as sent and stored, and its master log against the command-line Forge's.
      const check = async (page, editLinkId, title, name) => {
        const editLink = await page.locator(editLinkId).innerText();
        const [, raidId, token] = editLink.match(/#([^/]+)\/(.+)$/);
        const made = await merged(1, raidId);
        const upload = made.raid.uploads[0];
        const [stored] = helper('fetch', CONNECTION, raidId, path.join(clipRoot, `start-${name}`), upload.id);
        const got = { raid: raidId, title: made.raid.title, reference: made.raid.reference, start: made.raid.start,
          end: made.raid.end, listed: made.raid.listed, uploader: upload.name, fileName: upload.fileName,
          sentSame: (await sentZip(page))?.equals(clip) ?? null, storedSame: fs.readFileSync(stored).equals(clip),
          tokenKept: await page.evaluate(([id, t]) => window.ForgeRaidsUi.store.editToken(id) === t, [raidId, token]) };
        if (got.title !== title) problem(`${name}: the raid is called "${got.title}", not "${title}"`);
        if (got.fileName !== path.basename(expected.zip)) problem(`${name}: the clip was sent as ${got.fileName}`);
        if (!got.sentSame) problem(`${name}: the zip sent differs from the clipper's`);
        if (!got.storedSame) problem(`${name}: the stored clip differs from the clipper's zip`);
        if (!got.tokenKept) problem(`${name}: the edit link wasn't kept in this browser`);
        if (got.reference?.toLowerCase() !== want.character.toLowerCase() || !got.start || !got.end) {
          problem(`${name}: the raid's times are ${got.reference} ${got.start}–${got.end}`);
        }
        if (made.master) {
          const cli = native(made.manifest.reference, made.manifest.start, made.manifest.end, [stored], path.join(dir, `native-${name}`));
          got.master = { name: made.manifest.fileName, identical: cli.bytes.equals(made.master), sameName: cli.name === made.manifest.fileName };
          if (!got.master.identical || !got.master.sameName) problem(`${name}: the master log differs from the command-line Forge's (${cli.name})`);
        } else problem(`${name}: the clip gave no master log`);
        return got;
      };
      // The raid picked, then the server asked for raid pages it already has (raids/match): what the page offers.
      const matchOffer = async (page, prefix, answer) => {
        const res = await answer;
        await wait(300);
        const box = page.locator(`#${prefix}-match`);
        const offered = await box.isVisible();
        return { asked: res?.status() ?? null, offered, text: offered ? (await box.innerText()).replace(/\s+/g, ' ').trim() : '',
          target: offered && await page.locator(`#${prefix}-match-link`).count()
            ? (await page.locator(`#${prefix}-match-link`).getAttribute('href')).replace(/^raid\.html#/, '') : null };
      };
      // Picking the raid clips it and checks every other log first (minutes for a big folder on a busy machine).
      const asked = (page) => page.waitForResponse((res) => res.url().endsWith('/raids/match'), { timeout: 600000 }).catch(() => null);

      try {
        // 1. On raids.html: the folder dropped, the character and raid picked; the settings come from the clip.
        const page = await context.newPage();
        watch(page, 'raids.html');
        const requests = [];
        page.on('request', (req) => requests.push(req.url()));
        await page.goto(`${base}raids.html`);
        await page.waitForFunction(() => !document.getElementById('list-status').textContent.startsWith('Loading'));
        await wait(500);
        s.engineBeforeStart = engineLoaded(page, requests);
        if (s.engineBeforeStart) problem('raids.html loaded the engine before the raider started');
        // The start card stays folded away until the raider starts; its button shows without scrolling.
        s.atLoad = { card: await page.locator('#start').isVisible(),
          button: await page.locator('#start-open').evaluate((b) => b.getBoundingClientRect().bottom <= innerHeight) };
        if (s.atLoad.card) problem('the start card shows before the raider starts');
        if (!s.atLoad.button) problem('Start a raid page from my log is out of sight');
        await page.click('#start-open');
        await page.waitForSelector('#send-folder', { state: 'visible', timeout: 30000 }).catch(() => problem('the button showed no steps'));
        await page.click('#start-close');
        if (await page.locator('#start').isVisible()) problem('Close left the start card open');
        await start(page);
        let answer = asked(page);
        await pickRaid(page);
        // Earlier listed pages of this raid (the Dec 17 clip's) may be offered: this is a new page, so decline.
        s.match = await matchOffer(page, 'start', answer);
        if (s.match.asked !== 200) problem(`asking for the raid's pages answered ${s.match.asked}`);
        if (s.match.offered) await page.click('#start-match-new');
        if (await page.locator('#send-deliver').innerText() !== 'Create the raid page and send my clip') {
          problem(`declining the offer left "${await page.locator('#send-deliver').innerText()}"`);
        }
        s.form = await page.evaluate(() => Object.fromEntries(['title', 'reference', 'start', 'end', 'name', 'code']
          .map((key) => [key, document.getElementById(`start-${key}`).value])));
        s.found = await page.locator('#start-found li').allInnerTexts();
        if (s.form.title !== want.title) problem(`the name is "${s.form.title}", expected "${want.title}"`);
        if (s.form.reference.toLowerCase() !== want.character.toLowerCase()) problem(`whose clock: "${s.form.reference}"`);
        if (!s.form.start.includes(want.time) || !s.form.end) problem(`the times are ${s.form.start}–${s.form.end}`);
        if (s.form.name.toLowerCase() !== characters.toLowerCase()) problem(`your name is "${s.form.name}", expected "${characters}"`);
        if (!s.found.length || s.found.some((row) => /No raid bosses/.test(row))) problem('no raids or bosses were found');
        await page.fill('#start-code', CODE);
        await page.locator('#send-save').scrollIntoViewIfNeeded();
        await shot(page, 's1-ready.png', '#start');
        // The clip doesn't get through (its upload to storage fails): the page is made, so only the raider's name may
        // change before the retry sends the clip to it; the name and times it was made with stay locked.
        failing = true;
        await page.evaluate(() => {
          const { open, send } = XMLHttpRequest.prototype;
          window.forgeFailUploads = true;
          XMLHttpRequest.prototype.open = function (method, ...rest) {
            this.forgePut = method === 'PUT';
            return open.call(this, method, ...rest);
          };
          XMLHttpRequest.prototype.send = function (body) {
            if (this.forgePut && window.forgeFailUploads) {
              setTimeout(() => this.onerror?.(new ProgressEvent('error')));
              return undefined;
            }
            return send.call(this, body);
          };
        });
        await page.click('#send-deliver');
        await idle(page);
        await page.evaluate(() => { window.forgeFailUploads = false; });
        failing = false;
        s.failed = { status: await status(page), editable: await page.evaluate(() =>
          ['title', 'reference', 'start', 'end', 'unlisted', 'code', 'name'].filter((key) => !document.getElementById(`start-${key}`).disabled)) };
        if (!/press the button again/.test(s.failed.status)) problem(`a failed upload says "${s.failed.status}"`);
        if (s.failed.editable.join() !== 'name') problem(`after a failed upload these can be edited: ${s.failed.editable.join(', ')}`);
        await shot(page, 's1-failed.png', '#start');
        const old = await page.locator('#send-status').evaluate((box) => box.textContent);
        await page.click('#send-deliver');
        // The old error stays up until the retry's work starts: wait for its own outcome.
        await page.waitForFunction((old) => {
          const box = document.getElementById('send-status');
          return document.getElementById('send-result-file').textContent.trim() || (!box.hidden && box.textContent !== old);
        }, old, { timeout: 900000 });
        await idle(page);
        s.status = await status(page);
        if (s.status) problem(`starting says "${s.status}"`);
        s.result = await page.locator('#send-result-file').innerText();
        if (!/^Started the raid page /.test(s.result)) problem(`after starting: "${s.result}"`);
        s.fromFolder = await check(page, '#start-edit-link', s.form.title, 'from the folder');
        raids.push({ id: s.fromFolder.raid, title: s.form.title, unlisted: false });
        await shot(page, 's2-started.png', '#send-save');

        // Start over, the same raid again under another name: the first page is offered (listed, merged, the same
        // people), but the raider says it's a different raid: a second raid page, the first one left as it was.
        await page.click('#send-start-over');
        await start(page);
        answer = asked(page);
        await pickRaid(page);
        s.again = { match: await matchOffer(page, 'start', answer) };
        if (!s.again.match.offered || !s.again.match.text.includes(`${s.form.title}`)) {
          problem(`after Start over the first page isn't offered: "${s.again.match.text}"`);
        }
        s.again.button = await page.locator('#send-deliver').innerText();
        if (!/^Add my log to “.+” \(\d+ of your \d+ raiders are on it\)$/.test(s.again.button)) problem(`the offer's button says "${s.again.button}"`);
        await page.locator('#start-match').scrollIntoViewIfNeeded();
        await shot(page, 's3-offered.png', '#start');
        if (s.again.match.offered) await page.click('#start-match-new');
        s.again.refilled = await page.inputValue('#start-title');
        if (s.again.refilled !== want.title) problem(`after Start over the name is "${s.again.refilled}", expected "${want.title}"`);
        const title = `${want.title.slice(0, 70)} (again)`;
        await page.fill('#start-title', title);
        await page.click('#send-deliver');
        await idle(page);
        s.again.status = await status(page);
        if (s.again.status) problem(`starting again says "${s.again.status}"`);
        s.again.result = await page.locator('#send-result-file').innerText();
        if (!s.again.result.startsWith(`Started the raid page “${title}”`)) problem(`after starting again: "${s.again.result}"`);
        s.again.made = await check(page, '#start-edit-link', title, 'started again');
        if (s.again.made.raid === s.fromFolder.raid) problem('Start over sent the second clip to the first raid page');
        else raids.push({ id: s.again.made.raid, title, unlisted: false });
        const openAgain = await page.locator('#start-open-raid').getAttribute('href');
        const first = await api('GET', `raids/${s.fromFolder.raid}`);
        s.again.first = { title: first.title, uploads: first.uploads.length };
        if (first.title !== s.form.title || first.uploads.length !== 1) {
          problem(`starting again changed the first raid page: "${first.title}", ${first.uploads.length} uploads`);
        }

        // Start over once more and take the offer: the clip goes to the page the raid already has, and no page is made.
        await page.click('#send-start-over');
        await start(page);
        answer = asked(page);
        await pickRaid(page);
        s.join = { match: await matchOffer(page, 'start', answer) };
        // The first page started holds this very clip: pick it among the offers (others hold other clips).
        if (s.join.match.offered && s.join.match.target !== s.fromFolder?.raid) {
          const pick = page.locator('#start-match button', { hasText: `It's “${s.form.title}” (` });
          if (await pick.count() === 1) await pick.click();
          s.join.match.target = (await page.locator('#start-match-link').getAttribute('href')).replace(/^raid\.html#/, '');
        }
        const target = s.join.match.target;
        if (!target) problem('the third start offers no raid page');
        else if (target !== s.fromFolder?.raid) problem(`the first page started isn't among the offers: ${s.join.match.text}`);
        else {
          const before = (await api('GET', 'raids')).raids.length;
          const ready = (await api('GET', `raids/${target}`)).uploads.filter((u) => u.state === 'ready').length;
          const was = await merged(ready, target);
          await page.click('#send-deliver');
          await idle(page);
          s.join.status = await status(page);
          if (s.join.status) problem(`adding to the offered page says "${s.join.status}"`);
          s.join.result = await page.locator('#send-result-file').innerText();
          if (!/^Sent .* to the raid page “.+” as /.test(s.join.result)) problem(`after adding to the offered page: "${s.join.result}"`);
          const now = await merged(ready + 1, target);
          s.join.uploads = now.raid.uploads.length;
          s.join.same = Boolean(was.master && now.master?.equals(was.master));
          if (!s.join.same) problem('adding the same clip to the offered page changed its master log');
          s.join.made = (await api('GET', 'raids')).raids.length - before;
          if (s.join.made) problem('taking the offer made a new raid page');
          s.join.open = await page.locator('#start-open-joined').getAttribute('href');
          if (s.join.open !== `raid.html#${target}`) problem(`the link after adding is ${s.join.open}`);
          await shot(page, 's4-joined.png', '#send-save');
        }
        // Back to the second page, opened with its edit link.
        await page.goto(new URL(openAgain, `${base}raids.html`).href);
        await page.waitForURL(/raid\.html#[^/]+$/);
        await page.waitForSelector('#raid-actions', { state: 'visible' });
        s.opened = { editor: await page.locator('#head-settings').isVisible(), title: await page.locator('#raid-title').innerText() };
        if (!s.opened.editor) problem('the edit link did not open the editor');
        await page.close();

        // 2. From the merge page: Save zip, Start a raid page with it, then the offer on raids.html.
        const index = await context.newPage();
        watch(index, 'index.html');
        let onIndex = true;
        const offSite = [];
        const after = [];
        index.on('request', (req) => {
          if (onIndex && !/^(blob|data):/.test(req.url()) && !req.url().startsWith(base)) offSite.push(req.url());
          if (!onIndex) after.push(req.url());
        });
        // raids.html's own requests start once it has replaced the merge page.
        index.on('framenavigated', (frame) => {
          if (frame === index.mainFrame() && /raids\.html/.test(frame.url())) onIndex = false;
        });
        await index.goto(`${base}index.html#send`);
        await start(index);
        await pickRaid(index);
        await Promise.all([index.waitForEvent('download'), index.click('#send-deliver')]);
        await idle(index);
        await shot(index, 'h1-merge-page.png', '#send-save');
        answer = asked(index);
        await index.click('#send-start-raid');
        await index.waitForURL(/raids\.html#start$/, { timeout: 120000 });
        s.handoff = { offSite };
        if (offSite.length) problem(`the merge page made requests off its site: ${offSite.join(', ')}`);
        await index.waitForSelector('#start-handoff', { state: 'visible', timeout: 30000 });
        // The pages started above have this raid: offered here too, and declined for an unlisted page of its own.
        s.handoff.match = await matchOffer(index, 'start-handoff', answer);
        if (!s.handoff.match.offered) problem('the handed-over clip was not offered the raid\'s pages');
        else await index.click('#start-handoff-match-new');
        s.handoff.offer = (await index.locator('#start-handoff > p').first().innerText()).replace(/\s+/g, ' ').trim();
        if (!s.handoff.offer.includes(path.basename(expected.zip))) problem(`the offer names no ${path.basename(expected.zip)}: "${s.handoff.offer}"`);
        s.handoff.title = await index.inputValue('#start-handoff-title');
        if (s.handoff.title !== want.title) problem(`the handed-over name is "${s.handoff.title}", expected "${want.title}"`);
        s.handoff.engine = engineLoaded(index, after);
        if (s.handoff.engine) problem('the hand-over offer loaded the engine');
        await index.fill('#start-handoff-code', CODE);
        await index.check('#start-handoff-unlisted');
        await shot(index, 'h2-offer.png', '#start');
        await index.click('#start-handoff-create');
        await index.waitForFunction(() => !/^(Creating|Sending|Checking)|^$/.test(document.getElementById('start-handoff-status').textContent),
          null, { timeout: 120000 });
        s.handoff.status = await index.locator('#start-handoff-status').innerText();
        if (!/^Started the raid page /.test(s.handoff.status)) problem(`the hand-over says "${s.handoff.status}"`);
        s.handoff.made = await check(index, '#start-handoff-edit-link', s.handoff.title, 'handed over');
        if (s.handoff.made.listed) problem('the unlisted hand-over raid is listed');
        raids.push({ id: s.handoff.made.raid, title: s.handoff.title, unlisted: true });
        await shot(index, 'h3-started.png', '#start');
        await index.reload();
        await index.waitForFunction(() => !document.getElementById('list-status').textContent.startsWith('Loading'));
        s.handoff.kept = await index.evaluate(() => window.ForgeViews.send.handoff.take('new').then((entry) => entry !== null));
        if (s.handoff.kept || await index.locator('#start-handoff').isVisible()) problem('the hand-over is still offered after starting');
        await index.close();
      } catch (e) {
        problem(e.message);
      }
      return s;
    }
  }

  // The public list: listed raids only.
  const listed = (await api('GET', 'raids')).raids.map((x) => x.id);
  for (const raid of raids) {
    if (listed.includes(raid.id) === raid.unlisted) problems.push(`list: ${raid.title} is ${raid.unlisted ? '' : 'not '}on the public list`);
  }
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await page.goto(base + 'raids.html');
  await page.waitForSelector('#raids:not([hidden])', { timeout: 30000 }).catch(() => problems.push('raids.html shows no list'));
  results.list = await page.locator('#raids tbody tr').evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, ' ').trim()));
  await page.screenshot({ path: path.join(out, 'raids.png'), fullPage: true });
  // A click anywhere on a row opens its raid.
  const firstRow = page.locator('#raids tbody tr').first();
  const rowLink = await firstRow.getAttribute('data-href').catch(() => null);
  if (rowLink) {
    await firstRow.locator('td.logs').click();
    await page.waitForURL((url) => url.href.endsWith(rowLink), { timeout: 30000 })
      .catch(() => problems.push('clicking a row of the raid list did not open its raid'));
  }

  // Time zones: every upload came from this machine's browser, so each merged raid's clock is this machine's time zone
  // at the raid (RaidTimeZone), and a reader in New York sees the list and a raid page in their own time.
  const items = (await api('GET', 'raids')).raids.filter((x) => x.start);
  const here = (stamp) => -new Date(stamp.replace(' ', 'T')).getTimezoneOffset();
  const zoned = items.filter((x) => Number.isInteger(x.utcOffset));
  results.timeZones = items.map((x) => ({ title: x.title, start: x.start, utcOffset: x.utcOffset ?? null }));
  if (!zoned.length) problems.push('time zones: no merged raid on the list knows its clock\'s time zone');
  for (const x of zoned) {
    if (x.utcOffset !== here(x.start)) problems.push(`time zones: ${x.title} has utcOffset ${x.utcOffset}, this machine ${here(x.start)}`);
  }
  if (zoned.length) {
    const raid = zoned[0];
    const zone = 'America/New_York';
    const eastern = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'en-US', timezoneId: zone });
    const reader = await eastern.newPage();
    const tidy = (s) => (s ?? '').replace(/[\s\u202f]+/g, ' ').trim();
    const at = (stamp) => new Date(Date.UTC(+stamp.slice(0, 4), +stamp.slice(5, 7) - 1, +stamp.slice(8, 10), +stamp.slice(11, 13),
      +stamp.slice(14, 16), +stamp.slice(17, 19) || 0) - raid.utcOffset * 60000);
    const day = (d) => d.toLocaleDateString('en-US', { timeZone: zone, month: 'short', day: 'numeric', year: 'numeric' });
    const hour = (d) => d.toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' });
    const name = (d) => new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(d)
      .find((p) => p.type === 'timeZoneName').value;
    // New York's minutes east of UTC at that moment.
    const eastOf = (d) => {
      const m = /GMT([+-])(\d\d):(\d\d)/.exec(new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
        .formatToParts(d).find((p) => p.type === 'timeZoneName').value);
      return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
    };
    const from = at(raid.start), to = raid.end ? at(raid.end) : null;
    const want = tidy(`${day(from)} ${hour(from)}–${!to ? '' : day(to) === day(from) ? hour(to) : `${day(to)} ${hour(to)}`} ${name(to ?? from)}`);
    await reader.goto(base + 'raids.html');
    await reader.waitForSelector('#raids:not([hidden])', { timeout: 30000 }).catch(() => {});
    const row = reader.locator(`#raids tbody tr:has(a[href$="#${raid.id}"])`).first();
    const cell = await row.locator('td.when').evaluate((td) => ({ text: td.innerText, title: td.title })).catch(() => null);
    const apart = (raid.utcOffset - eastOf(from)) / 60;
    results.newYork = { raid: raid.title, want, list: cell && { text: tidy(cell.text), title: cell.title } };
    if (!cell || tidy(cell.text) !== want) problems.push(`time zones: in New York the list shows ${JSON.stringify(cell)}, expected "${want}"`);
    else if (!cell.title.includes(raid.start.slice(11, 16))) problems.push(`time zones: the list's hover "${cell.title}" doesn't give the raid's own clock`);
    await reader.screenshot({ path: path.join(out, 'raids-new-york.png'), fullPage: true });
    await reader.goto(`${base}raid.html#${raid.id}`);
    const meta = await reader.waitForFunction(() => {
      const text = document.getElementById('raid-meta')?.textContent ?? '';
      return /clock/.test(text) && text;
    }, null, { timeout: 60000 }).then((h) => h.jsonValue(), () => null);
    results.newYork.page = meta && tidy(meta);
    // Eastern is three hours ahead of Pacific; the raid's clock is this machine's.
    const behind = apart ? `${Math.abs(apart)} hour${Math.abs(apart) === 1 ? '' : 's'} ${apart < 0 ? 'behind' : 'ahead of'} yours` : 'the same as yours';
    if (!meta || !tidy(meta).startsWith(want) || !tidy(meta).includes(behind)) {
      problems.push(`time zones: in New York the raid page says "${meta}", expected "${want}" and "${behind}"`);
    }
    await eastern.close();
  }

  // Spell runes, keys, items never looted and loot.html, on two raids of their own (loot.cjs).
  const lootCheck = await loot.checkRaids({ browser, base, api: API, code: CODE, folder: path.join(out, 'loot') });
  results.loot = lootCheck.r;
  problems.push(...lootCheck.problems.map((p) => `loot: ${p}`));
  await browser.close();
  server.close();
  console.log(JSON.stringify({ results, problems }, null, 2));
  process.exitCode = problems.length ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });

