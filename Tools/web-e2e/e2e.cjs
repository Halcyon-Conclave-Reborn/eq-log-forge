// Drives the web clipper in headless Edge. Usage: node e2e.cjs OUT_DIR
// The logs it uses come from Tools\local.json (see local.example.json and the README's Build section).
const { chromium } = require('playwright-core');
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const site = path.join(__dirname, '..', '..', 'Web', 'site');
const out = process.argv[2];
const local = path.join(__dirname, '..', 'local.json');
if (!fs.existsSync(local)) {
  console.error(`Missing ${local}: copy local.example.json beside it and fill in this PC's logs.`);
  process.exit(1);
}
const { logs, e2e: { raid, live: liveRaid, picker: pickerLogs, folderInput, renamed } } =
  JSON.parse(fs.readFileSync(local, 'utf8').replace(/^\uFEFF/, ''));
const log = (name) => path.resolve(logs, name);
const character = (name) => path.basename(name).split('_')[1];
const raider = character(raid.log);
const liveCharacter = character(liveRaid.log);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function unzip(file) {
  const raw = fs.readFileSync(file);
  let end = raw.length - 22;
  while (raw.readUInt32LE(end) !== 0x06054b50) end--;
  const entries = {};
  for (let at = raw.readUInt32LE(end + 16), i = 0; i < raw.readUInt16LE(end + 10); i++) {
    const nameLength = raw.readUInt16LE(at + 28);
    const name = raw.toString('latin1', at + 46, at + 46 + nameLength);
    const local = raw.readUInt32LE(at + 42);
    const start = local + 30 + raw.readUInt16LE(local + 26) + raw.readUInt16LE(local + 28);
    entries[name] = zlib.inflateRawSync(raw.subarray(start, start + raw.readUInt32LE(at + 20)));
    at += 46 + nameLength + raw.readUInt16LE(at + 30) + raw.readUInt16LE(at + 32);
  }
  return entries;
}

async function run() {
  fs.mkdirSync(out, { recursive: true });
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    const file = path.join(site, url === '/' ? 'index.html' : url);
    if (!file.startsWith(site) || !fs.existsSync(file)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const problems = [];
  const open = async (init, { expected = null } = {}) => {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1000, height: 900 } });
    const page = await context.newPage();
    const report = (text) => { if (!expected?.test(text)) problems.push(text); };
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') report(m.text()); });
    page.on('pageerror', (e) => report(e.message));
    if (init) await page.addInitScript(init);
    await page.goto(base);
    return page;
  };
  const shot = (page, name) => page.screenshot({ path: path.join(out, name), fullPage: true });
  const saveZip = async (page, target = null) => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
    const file = target ?? path.join(out, download.suggestedFilename());
    await download.saveAs(file);
    await page.waitForSelector('#result', { state: 'visible' });
    return file;
  };
  const results = {};

  // A: chosen files, e2e.raid's raid with its boxed character.
  {
    const page = await open();
    await shot(page, 'a1-start.png');
    await page.setInputFiles('#pick-files', [log(raid.log), log(raid.boxed)]);
    await page.waitForSelector('#logs li:nth-child(2)');
    await page.click(`#logs button:has-text("${raider}")`);
    let started = Date.now();
    await page.waitForSelector('#raids li', { timeout: 120000 });
    results.findSeconds = (Date.now() - started) / 1000;
    await shot(page, 'a2-raids.png');
    started = Date.now();
    await page.locator('#raids button').filter({ hasText: raid.day }).filter({ hasText: raid.time }).click();
    await page.waitForSelector('#save', { state: 'visible', timeout: 300000 });
    results.copySeconds = (Date.now() - started) / 1000;
    results.boxed = await page.locator('#boxed-list li').allTextContents();
    await shot(page, 'a3-boxed.png');
    results.a = await saveZip(page);
    results.aResult = await page.locator('#result').innerText();
    await shot(page, 'a4-saved.png');
    await page.context().close();
  }

  // B: the Edge/Chrome folder picker, given real folders from the browser's private storage: two installs chosen one
  // after the other add up, and both are offered again after a reload.
  {
    const installs = { EverQuest: pickerLogs[0], EverQuest2: pickerLogs[1] };
    const [first, both] = [pickerLogs[0].length, pickerLogs[0].length + pickerLogs[1].length];
    const files = Object.entries(installs).flatMap(([install, names]) =>
      names.map((name) => [install, path.basename(name), fs.readFileSync(log(name)).toString('base64')]));
    const picker = () => {
      const queue = ['EverQuest', 'EverQuest2'];
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(queue.shift());
    };
    let page = await open(picker);
    await page.evaluate(async (list) => {
      const root = await navigator.storage.getDirectory();
      for (const [install, name, data] of list) {
        const eq = await root.getDirectoryHandle(install, { create: true });
        await (await eq.getFileHandle('eqgame.exe', { create: true })).createWritable().then((w) => w.close());
        const folder = await eq.getDirectoryHandle('Logs', { create: true });
        const writer = await (await folder.getFileHandle(name, { create: true })).createWritable();
        await writer.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
        await writer.close();
      }
    }, files);
    await page.click('#pick-folder');
    await page.waitForSelector(`#logs li:nth-child(${first})`);
    results.addLabel = await page.locator('#pick-folder').innerText();
    await page.click('#pick-folder');
    await page.waitForSelector(`#logs li:nth-child(${both})`);
    results.pickerLogs = await page.locator('#logs .detail').allTextContents();
    await page.reload();
    await page.waitForSelector('.reuse', { state: 'visible' });
    results.reuse = await page.locator('.reuse').allTextContents();
    for (const button of await page.locator('.reuse').all()) await button.click();
    await page.waitForSelector(`#logs li:nth-child(${both})`);
    await page.click(`#logs button:has-text("${liveCharacter}")`);
    await page.waitForSelector('#raids li', { timeout: 60000 });
    await page.click('#raids li:first-child button');
    await page.waitForSelector('#save', { state: 'visible', timeout: 60000 });
    results.b = await saveZip(page);
    await shot(page, 'b-picker.png');
    await page.context().close();
  }

  // G: log files chosen from three folders, one pick after the other: nothing opens by itself, an older copy of a listed
  // log doesn't replace it, the boxed character is still found, and Start over clears the list.
  {
    const other = path.join(out, 'other-folder');
    const boxed = path.join(other, path.basename(raid.boxed));
    fs.mkdirSync(other, { recursive: true });
    fs.copyFileSync(log(raid.boxed), boxed);
    const stale = path.join(out, 'stale', path.basename(raid.log));
    fs.mkdirSync(path.dirname(stale), { recursive: true });
    fs.writeFileSync(stale, `[Mon Jan 05 20:00:00 2026] ${raider} hits a bat for 5 points of damage.\r\n`);
    fs.utimesSync(stale, new Date(2026, 0, 5), new Date(2026, 0, 5));
    const idle = () => page.waitForFunction(() => !document.body.classList.contains('busy'));
    const page = await open();
    await page.setInputFiles('#pick-files', log(raid.log));
    await page.waitForSelector('#logs li');
    await idle();
    results.gOpened = await page.locator('#step-raid').isVisible();
    await page.setInputFiles('#pick-files', boxed);
    await page.waitForSelector('#logs li:nth-child(2)');
    await idle();
    await page.setInputFiles('#pick-files', stale);
    await idle();
    results.staleNote = await page.locator('#status').innerText();
    results.gLogs = await page.locator('#logs .side').allTextContents();
    results.filesLabel = await page.locator('#pick-files-button').innerText();
    await page.click(`#logs button:has-text("${raider}")`);
    await page.waitForSelector('#raids li', { timeout: 120000 });
    await page.locator('#raids button').filter({ hasText: raid.day }).filter({ hasText: raid.time }).click();
    await page.waitForSelector('#save', { state: 'visible', timeout: 300000 });
    results.gBoxed = await page.locator('#boxed-list li').allTextContents();
    results.g = await saveZip(page, path.join(other, 'g.zip'));
    await page.click('#start-over');
    results.startOver = {
      logs: await page.locator('#logs li').count(),
      later: await page.locator('#step-character').isVisible(),
      buttons: [await page.locator('#pick-folder').innerText(), await page.locator('#pick-files-button').innerText()],
      startOver: await page.locator('#start-over').isVisible()
    };
    await page.context().close();
  }

  // C: Firefox-style folder input over a folder holding two installs.
  {
    const root = path.join(out, 'Installs');
    for (const [install, name] of [['EverQuest', folderInput[0]], ['EverQuest - Copy', folderInput[1]]]) {
      fs.mkdirSync(path.join(root, install, 'Logs'), { recursive: true });
      fs.copyFileSync(log(name), path.join(root, install, 'Logs', path.basename(name)));
      fs.writeFileSync(path.join(root, install, 'eqgame.exe'), '');
    }
    const page = await open(() => { Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }); });
    await page.setInputFiles('#pick-folder-input', root);
    await page.waitForSelector('#logs li:nth-child(2)');
    results.flatLogs = await page.locator('#logs .detail').allTextContents();
    await shot(page, 'c-folder-input.png');
    await page.context().close();
  }

  // D: a renamed log asks whose it is.
  {
    const page = await open();
    await page.setInputFiles('#pick-files', log(renamed.file));
    await page.waitForSelector('#logs li');
    await page.click('#logs button');
    await page.waitForSelector('#identity', { state: 'visible' });
    results.question = await page.locator('#identity-question').innerText();
    await page.fill('#identity-name', 'Raidmaster');
    await page.click('#identity button');
    results.rejected = await page.locator('#status').innerText();
    await page.fill('#identity-name', renamed.identity);
    await page.click('#identity button');
    await page.waitForSelector('#raids li', { timeout: 60000 });
    await shot(page, 'd-renamed.png');
    await page.click('#raids li:first-child button');
    await page.waitForSelector('#save', { state: 'visible', timeout: 60000 });
    results.d = await saveZip(page);
    await page.context().close();
  }

  // E: a chosen log that EverQuest writes to afterwards.
  {
    const live = path.join(out, 'live', path.basename(liveRaid.log));
    fs.mkdirSync(path.dirname(live), { recursive: true });
    fs.copyFileSync(log(liveRaid.log), live);
    const page = await open(null, { expected: /changed after it was chosen/ });
    await page.setInputFiles('#pick-files', live);
    await page.waitForSelector('#logs li');
    await new Promise((resolve) => setTimeout(resolve, 1100));
    fs.appendFileSync(live, `[Mon Dec 28 20:00:00 2026] ${liveCharacter} hits a bat for 5 points of damage.\r\n`);
    await page.click('#logs button');
    await page.waitForSelector('#status.error', { timeout: 60000 });
    results.liveMessage = await page.locator('#status').innerText();
    await page.context().close();
  }

  // F: a folder, then a file, dragged in from disk while EverQuest keeps writing to the log; both are read again.
  const expectedLive = Object.values(unzip(results.b))[0];
  {
    const install = path.join(out, 'drop', 'EverQuest');
    const live = path.join(install, 'Logs', path.basename(liveRaid.log));
    fs.mkdirSync(path.dirname(live), { recursive: true });
    fs.copyFileSync(log(liveRaid.log), live);
    fs.writeFileSync(path.join(install, 'eqgame.exe'), '');
    results.live = [];
    for (const dropped of [install, live]) {
      const page = await open();
      const cdp = await page.context().newCDPSession(page);
      const data = { items: [], files: [dropped], dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await cdp.send('Input.dispatchDragEvent', { type, x: 200, y: 200, data });
      }
      await page.waitForSelector('#logs li');
      for (const step of ['#logs button', `#raids li button:has-text("${liveRaid.day}"):has-text("${liveRaid.time}")`]) {
        await new Promise((resolve) => setTimeout(resolve, 1100));
        fs.appendFileSync(live, `[Mon Dec 28 20:00:00 2026] ${liveCharacter} hits a bat for 5 points of damage.\r\n`);
        await page.click(step);
      }
      await page.waitForSelector('#save', { state: 'visible', timeout: 60000 });
      const zip = path.join(out, 'drop', `live-${results.live.length}.zip`);
      await saveZip(page, zip);
      results.live.push(zip);
      await page.context().close();
    }
  }

  await browser.close();
  server.close();
  for (const key of ['a', 'b', 'd']) {
    results[key + 'Entries'] = Object.fromEntries(Object.entries(unzip(results[key])).map(([n, b]) => [n, b.length]));
  }
  results.liveSame = results.live.map((zip) => Object.values(unzip(zip))[0].equals(expectedLive));
  const [a, g] = [unzip(results.a), unzip(results.g)];
  results.gSameAsA = Object.keys(a).length === Object.keys(g).length &&
    Object.entries(a).every(([name, bytes]) => g[name]?.equals(bytes));
  results.problems = problems;
  console.log(JSON.stringify(results, null, 2));
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
