// End-to-end check of the shared raid pages against a local backend: the Functions host (Server/, `func start`) on
// Azurite, the pages served from the published wwwroot, headless Edge.
// node Tools/web-e2e/raidpages.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]
//   SITE_FOLDER: the published wwwroot. CONFIG: defaults to Tools/local.json; uses its "webForge" cases.
// For each case it makes clips the way raiders would send them (a clip zip as-is; raw logs clipped by raidclips.cs, plus
// one raw log zipped unclipped, which the server must re-filter), creates a raid on raids.html, adds the clips on
// raid.html under typed names and waits for the merge. Then:
// - the stored master log must be byte for byte the command-line Forge's on the server's re-filtered clips, over the
//   stored window;
// - every stored view file must equal what the merge page's engine (worker.js and the Bridge, in Edge) returns for the
//   same clips and window, and raid.js's Loot answers for other settings must equal the engine's;
// - re-filtered clips must hold no chat; a broken upload must be turned away and can be removed with the edit link;
//   unlisted raids stay off the list;
// - starting a raid takes the guild code (Server/local.settings.json's hash is of CODE); a wrong one is refused;
// - the last raid is deleted with its edit link: the page goes back to the list, and the raid's rows and blobs are gone.
// Screenshots: raids.png, raid.png.
const { chromium } = require('playwright-core');
const { execFileSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const [site, out, configPath = path.join(__dirname, '..', 'local.json')] = process.argv.slice(2);
if (!site || !out) throw new Error('Usage: node raidpages.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]');
const { cases } = JSON.parse(fs.readFileSync(configPath, 'utf8')).webForge;
const root = path.join(__dirname, '..', '..');
const cli = path.join(root, 'Cli', 'bin', 'Release', 'net10.0', 'Forge.Cli.dll');
const dotnet = path.join(os.homedir(), '.dotnet', process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
const API = 'http://localhost:7071/api';
const STORAGE = 'http://127.0.0.1:10000/devstoreaccount1';
const CONNECTION = 'UseDevelopmentStorage=true';
const CODE = 'local-guild-code';
const PORT = 8080; // Server/local.settings.json allows this origin
const LOOT_SETTINGS = [
  { needLimit: 0, ignore: [], everything: false },
  { needLimit: 1, ignore: ['*Rune*', 'Cloth Cap'], everything: false },
  { needLimit: 2, ignore: ['*a*'], everything: true },
  {}
];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.json': 'application/json', '.zip': 'application/zip' };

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
  for (const page of ['raids.html', 'raid.html']) {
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

// Lines a clip must never hold: tells, says, group/guild/raid/channel chat, auctions, out-of-character.
const CHAT = / (tells you|tell you|says?|shouts?|auctions?|tells (the )?(group|guild|raid)|tells \w+:\d+|says out of character)[,:]? '/;

function chatIn(zip, folder) {
  fs.rmSync(folder, { recursive: true, force: true });
  execFileSync('pwsh', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${folder}'`]);
  const found = [];
  for (const name of fs.readdirSync(folder)) {
    for (const line of fs.readFileSync(path.join(folder, name), 'utf8').split('\n')) if (CHAT.test(line)) found.push(line.slice(0, 27));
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
    await page.waitForSelector('#step-result', { state: 'visible', timeout: 60000 });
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
    r.chat = Object.fromEntries(clean.map((zip) => [path.basename(zip), chatIn(zip, path.join(folder, 'unzipped', path.basename(zip))).length]));
    for (const [zip, n] of Object.entries(r.chat)) if (n) problem(`${zip} still holds ${n} chat lines`);
    if (manifest.exportable) {
      const expected = native(manifest.reference, manifest.start, manifest.end, clean, path.join(folder, 'native'));
      const master = await read(manifest.fileName, false);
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
      got.loot = await call('loot', { settings: JSON.stringify({ everything: true }) });
      got.lootSettings = [];
      for (const s of lootSettings) got.lootSettings.push(await call('loot', { settings: JSON.stringify(s) }));
      got.holders = [];
      for (const q of holderQueries) got.holders.push(await call('lootHolders', { query: q }));
      worker.terminate();
      return got;
    }, { files: clean.map((zip) => ({ url: `/__clips/${index}/${path.basename(zip)}`, name: path.basename(zip) })),
      reference: manifest.reference, start: manifest.start, end: manifest.end, bins: manifest.timelines, lootSettings: LOOT_SETTINGS,
      holderQueries });
    await bridgePage.close();
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    r.compared = [];
    const files = ['describe', ...manifest.timelines.map((b) => `timeline-${b}`), 'fights', 'fight-0',
      ...engine.fights.fights.map((f) => `fight-${f.number}`), 'loot'];
    for (const name of files) {
      const mine = await read(`${name}.json`);
      if (!same(mine, engine[name])) problem(`${name}.json differs from the engine's answer`);
      else r.compared.push(name);
    }
    if (manifest.fights !== engine.fights.fights.length) problem(`the manifest lists ${manifest.fights} fights, the engine ${engine.fights.fights.length}`);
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

    // The page itself: timeline rows, fights, loot, no "What differed?", the download link.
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
    if (r.page.download !== stored + manifest.fileName) problem(`the download link is ${r.page.download}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(folder, 'raid.png'), fullPage: true });

    // A reader without the edit link sees no editor.
    const reader = await browser.newPage();
    await reader.goto(`${base}raid.html#${id}`);
    await reader.waitForSelector('#uploads', { state: 'visible' });
    r.readerEditor = await reader.locator('#editor').isVisible();
    if (r.readerEditor) problem('a reader without the edit link sees the editor');
    await reader.close();

    // Rename through the editor.
    await page.fill('#edit-title', `${c.name} (renamed)`);
    await page.click('#edit-form button[type=submit]');
    await page.waitForFunction((t) => document.getElementById('raid-title').textContent === t, `${c.name} (renamed)`, { timeout: 30000 })
      .catch(() => problem('renaming did not take'));
    raids.at(-1).title = `${c.name} (renamed)`;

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

  // The public list: listed raids only.
  const listed = (await api('GET', 'raids')).raids.map((x) => x.id);
  for (const raid of raids) {
    if (listed.includes(raid.id) === raid.unlisted) problem(`${raid.title} is ${raid.unlisted ? '' : 'not '}on the public list`);
  }
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await page.goto(base + 'raids.html');
  await page.waitForSelector('#raids:not([hidden])', { timeout: 30000 }).catch(() => problems.push('raids.html shows no list'));
  results.list = await page.locator('#raids tbody tr').evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, ' ').trim()));
  await page.screenshot({ path: path.join(out, 'raids.png'), fullPage: true });
  await browser.close();
  server.close();
  console.log(JSON.stringify({ results, problems }, null, 2));
  process.exitCode = problems.length ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });

