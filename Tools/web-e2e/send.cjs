// End-to-end check of the web Forge's "Send my raid log" in headless Edge against the Windows clipper, on real logs.
// node Tools/web-e2e/send.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]
//   SITE_FOLDER: the published wwwroot (dotnet publish WebForge -o X  ->  X/wwwroot)
//   CONFIG: defaults to Tools/local.json; uses its "send" section (see Tools/local.example.json).
// Needs the clipper built in Release (dotnet build Clipper -c Release). Screenshots and zips go to OUTPUT_FOLDER.
// A: the page opens on Merge logs; Send my raid log; the EverQuest folder dropped, then a renamed log, a text file and
//    a broken zip chosen as files; the raid with its boxed characters; every other log explained; a boxed character
//    unticked and explained, then ticked again; the zip must be the clipper's for the same logs, byte for byte; then
//    added to Merge logs.
// B: a renamed log as the raider's own: the page suggests who recorded it; Cancel keeps the files; the zip is the clipper's.
// C: the Edge/Chrome folder picker over two installs, remembered after a reload.
// D: the Firefox folder input over a folder holding two installs, then Start over.
// E: a folder and a file dropped while EverQuest keeps writing are read again; a chosen file that changes is named.
const { chromium } = require('playwright-core');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const [site, out, configPath = path.join(__dirname, '..', 'local.json')] = process.argv.slice(2);
if (!site || !out) throw new Error('Usage: node send.cjs SITE_FOLDER OUTPUT_FOLDER [CONFIG]');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')).send;
const { raid, renamed, picker, live } = config;
const logsFolder = path.join(config.folder, 'Logs');
const log = (name) => path.join(logsFolder, name);
const clipperExe = path.join(__dirname, '..', '..', 'Clipper', 'bin', 'Release', 'net10.0', 'EQLogClipper.exe');
const character = (name) => path.basename(name).split('_')[1];
const liveCharacter = character(live.log);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.json': 'application/json' };
const problems = [];
const check = (ok, message) => { if (!ok) problems.push(message); return ok; };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function unzip(file) {
  const raw = fs.readFileSync(file);
  let end = raw.length - 22;
  while (raw.readUInt32LE(end) !== 0x06054b50) end--;
  const entries = new Map();
  for (let at = raw.readUInt32LE(end + 16), i = 0; i < raw.readUInt16LE(end + 10); i++) {
    const nameLength = raw.readUInt16LE(at + 28);
    const name = raw.toString('utf8', at + 46, at + 46 + nameLength);
    const local = raw.readUInt32LE(at + 42);
    const start = local + 30 + raw.readUInt16LE(local + 26) + raw.readUInt16LE(local + 28);
    const data = raw.subarray(start, start + raw.readUInt32LE(at + 20));
    entries.set(name, raw.readUInt16LE(at + 10) === 0 ? Buffer.from(data) : zlib.inflateRawSync(data));
    at += 46 + nameLength + raw.readUInt16LE(at + 30) + raw.readUInt16LE(at + 32);
  }
  return entries;
}

// The clipper's listing lines ("  2) ...") since the last header, and the number of the first one that matches.
function choice(text, header, match) {
  const lines = text.slice(text.lastIndexOf(header)).split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s+(\d+)\) (.*)$/.exec(line);
    if (m && match(m[2])) return m[1];
  }
  throw new Error(`The clipper didn't list a matching line after "${header}":\n${lines.join('\n')}`);
}

// Runs EQLogClipper.exe on the inputs and answers its questions as a raider would.
function clipper(inputs, folder, { main, identity = null, raidLine = null }) {
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  return new Promise((resolve, reject) => {
    const child = spawn(clipperExe, [...inputs, '--out', folder], { stdio: ['pipe', 'pipe', 'inherit'] });
    let text = '';
    let answered = 0;
    const prompts = [
      [/Which character\? \[1-\d+, Enter for 1\]: $/, () => choice(text, 'Character logs', main)],
      [/Which character wrote .+\? $/, () => identity.character],
      [/Server \[teek\]: $/, () => identity.server],
      [/Which raid\? \[1-\d+, Enter for 1\]: $/, () => raidLine ? choice(text, 'Raids, newest first', raidLine) : ''],
      [/Add them to the same zip\? .*: $/, () => ''],
      [/Press Enter to close\.$/, () => '']
    ];
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      text += chunk;
      if (text.length === answered) return;
      const line = text.slice(text.lastIndexOf('\n') + 1);
      if (/Drag your EverQuest Logs folder/.test(line)) {
        child.kill();
        reject(new Error(`The clipper found no logs in ${inputs.join(', ')}`));
        return;
      }
      for (const [prompt, reply] of prompts) {
        if (!prompt.test(line)) continue;
        answered = text.length;
        try {
          const value = reply();
          text += `${value}\n`;
          answered = text.length;
          child.stdin.write(`${value}\r\n`);
          if (/Press Enter/.test(line)) child.stdin.end();
        } catch (error) {
          child.kill();
          reject(error);
        }
        return;
      }
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      const zip = fs.readdirSync(folder).find((name) => name.endsWith('.zip'));
      if (code !== 0 || !zip) reject(new Error(`The clipper failed (${code}):\n${text}`));
      else resolve({ text, zip: path.join(folder, zip) });
    });
  });
}

// The web zip against the clipper's: the same file name and the same bytes. When they differ, the entries say where.
function compare(name, web, native) {
  const [a, b] = [unzip(web), unzip(native)];
  const result = {
    name: path.basename(web),
    sameName: path.basename(web) === path.basename(native),
    entries: [...a.keys()],
    sameEntries: JSON.stringify([...a.keys()]) === JSON.stringify([...b.keys()]),
    identical: a.size === b.size && [...a].every(([entry, bytes]) => b.get(entry)?.equals(bytes)),
    sameBytes: fs.readFileSync(web).equals(fs.readFileSync(native)),
    bytes: Object.fromEntries([...a].map(([entry, bytes]) => [entry, bytes.length]))
  };
  check(result.sameName, `${name}: the web zip is ${path.basename(web)}, the clipper's ${path.basename(native)}`);
  check(result.sameEntries, `${name}: entries differ: ${[...a.keys()]} vs ${[...b.keys()]}`);
  check(result.identical, `${name}: entry contents differ from the clipper's`);
  check(result.sameBytes, `${name}: the zip's bytes differ from the clipper's`);
  return result;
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

  const open = async (name, { hash = '#send', init = null, expected = null } = {}) => {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1100, height: 1000 } });
    const page = await context.newPage();
    const report = (text) => { if (!expected?.test(text) && !/favicon/.test(text)) problems.push(`${name}: ${text}`); };
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') report(m.text()); });
    page.on('pageerror', (e) => report(`page error ${e.message}`));
    if (init) await page.addInitScript(init);
    await page.goto(base + hash);
    return page;
  };
  const shot = (page, name) => page.screenshot({ path: path.join(out, name), fullPage: true });
  const idle = (page) => page.waitForFunction(() => !document.getElementById('send-view').classList.contains('busy'),
    null, { timeout: 900000 });
  const drop = async (page, file) => {
    const cdp = await page.context().newCDPSession(page);
    const data = { items: [], files: [file], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 300, y: 300, data });
  };
  const status = (page) => page.locator('#send-status').evaluate((box) => box.hidden ? '' : box.innerText);
  const logButton = (page, who) => page.locator('#send-list button')
    .filter({ has: page.locator('.title', { hasText: new RegExp(`^${who}\\s`) }) }).first();
  const pickRaid = async (page, day, time) => {
    const button = () => page.locator('#send-raids button').filter({ hasText: day }).filter({ hasText: time });
    if (await button().count() === 0 && await page.locator('#send-more-raids').isVisible()) await page.click('#send-more-raids');
    await button().first().click();
    await idle(page);
  };
  // Older logs wait behind "Show N older".
  const allLogs = async (page) => {
    if (await page.locator('#send-more-logs').isVisible()) await page.click('#send-more-logs');
  };
  const leftOut = (page) => page.locator('#send-left-out-list > li').evaluateAll((items) => items.map((li) =>
    ({ code: li.dataset.code, who: li.querySelector('strong').textContent, text: li.querySelector('p').textContent })));
  // Every explanation is a plain sentence: no engine wording, nothing left to fill in.
  const plain = (name, list) => {
    for (const out of list) {
      check(/^[A-Z].{20,}[.]$/s.test(out.text) && !/exception|undefined|null|\{|\}|\|/i.test(out.text),
        `${name}: ${out.who} (${out.code}) explained as "${out.text}"`);
    }
  };
  const save = async (page, folder) => {
    fs.mkdirSync(folder, { recursive: true });
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#send-deliver')]);
    const file = path.join(folder, download.suggestedFilename());
    await download.saveAs(file);
    await idle(page);
    await page.waitForSelector('#send-result', { state: 'visible' });
    return file;
  };

  // A
  {
    const r = {};
    const folder = path.join(out, 'A');
    fs.mkdirSync(folder, { recursive: true });
    const notes = path.join(folder, 'notes.txt');
    fs.writeFileSync(notes, 'Bring a fire resist set.\r\nAsk about the key.\r\n');
    const broken = path.join(folder, 'broken.zip');
    fs.writeFileSync(broken, 'not a zip');
    const page = await open('A', { hash: '' });
    await page.waitForSelector('#engine', { state: 'hidden', timeout: 120000 });
    r.landing = { merge: await page.locator('#merge-view').isVisible(), send: await page.locator('#send-view').isVisible() };
    check(r.landing.merge && !r.landing.send, 'A: the page did not open on Merge logs');
    await shot(page, 'a1-landing.png');
    await page.click('#path-send');
    await page.waitForSelector('#send-folder', { state: 'visible' });
    await shot(page, 'a2-send.png');
    let t = Date.now();
    await drop(page, config.folder);
    await page.waitForSelector('#send-list li');
    await idle(page);
    await page.setInputFiles('#send-pick-files', [renamed.file, notes, broken]);
    await idle(page);
    r.addSeconds = (Date.now() - t) / 1000;
    r.addStatus = await status(page);
    r.addButtons = [await page.locator('#send-folder').innerText(), await page.locator('#send-files').innerText()];
    const logs = fs.readdirSync(logsFolder).filter((name) => /^eqlog_.*\.txt$/i.test(name));
    await shot(page, 'a3-logs.png');
    await allLogs(page);
    r.logs = await page.locator('#send-list li').count();
    check(r.logs === logs.length + 1, `A: ${r.logs} logs listed, expected ${logs.length + 1}`);
    check(r.addStatus.includes('notes.txt') && r.addStatus.includes('broken.zip'), 'A: notes.txt or broken.zip not named');

    t = Date.now();
    await logButton(page, raid.character).click();
    await idle(page);
    r.raidSeconds = (Date.now() - t) / 1000;
    r.raids = (await page.locator('#send-raids .title').allTextContents()).slice(0, 3);
    await shot(page, 'a4-raids.png');
    t = Date.now();
    await pickRaid(page, raid.day, raid.time);
    r.clipSeconds = (Date.now() - t) / 1000;
    r.summary = await page.locator('#send-summary').innerText();
    r.boxed = await page.locator('#send-boxed-list input').evaluateAll((boxes) => boxes.map((box) => box.dataset.character));
    check(JSON.stringify(r.boxed) === JSON.stringify(raid.boxed), `A: boxed ${r.boxed}, expected ${raid.boxed}`);
    r.leftOut = await leftOut(page);
    const named = r.leftOut.filter((out) => !['notlog', 'unreadable', 'master', 'older'].includes(out.code)).length;
    check(named + r.boxed.length === r.logs - 1, `A: ${r.logs - 1} other logs, but ${r.boxed.length} boxed and ${named} explained`);
    check(r.leftOut.some((out) => out.who === path.basename(renamed.file) && out.code === 'renamed'),
      `A: ${path.basename(renamed.file)} not explained as renamed`);
    check(r.leftOut.some((out) => out.who === 'notes.txt' && out.code === 'notlog'), 'A: notes.txt not explained');
    check(r.leftOut.some((out) => out.who === 'broken.zip' && out.code === 'unreadable'), 'A: broken.zip not explained');
    plain('A', r.leftOut);
    check(!(await status(page)), `A: status after clipping: ${await status(page)}`);
    await shot(page, 'a5-save.png');

    if (r.boxed.length) {
      const box = page.locator(`#send-boxed-list input[data-character="${r.boxed[0]}"]`);
      await box.uncheck();
      r.unticked = (await leftOut(page)).find((out) => out.code === 'unticked');
      check(r.unticked?.who === r.boxed[0] && /send their own log/.test(r.unticked.text) &&
        await page.locator('#send-left-out').evaluate((box) => box.open),
      `A: unticking ${r.boxed[0]} gave ${JSON.stringify(r.unticked)}`);
      await page.locator('#send-left-out').scrollIntoViewIfNeeded();
      await shot(page, 'a6-left-out.png');
      await box.check();
      check(!(await leftOut(page)).some((out) => out.code === 'unticked'), 'A: ticking it again left it explained');
    }

    const web = await save(page, folder);
    r.result = await page.locator('#send-result').innerText();
    await shot(page, 'a7-saved.png');
    const inputs = [...logs.map(log), renamed.file];
    const native = await clipper(inputs, path.join(folder, 'clipper'), {
      main: (line) => new RegExp(`^${raid.character}\\s`).test(line),
      raidLine: (line) => {
        const [month, date] = raid.day.split(' ');
        return line.includes(`${month} ${date.padStart(2, '0')}  ${raid.time} -`);
      }
    });
    r.parity = compare('A', web, native.zip);

    await page.click('#send-to-merge');
    await page.waitForFunction(() => document.body.dataset.path === 'merge' && !document.body.classList.contains('busy') &&
      document.querySelectorAll('#sources .source').length > 0, null, { timeout: 300000 });
    r.merge = {
      hash: await page.evaluate(() => location.hash),
      sources: await page.locator('#sources .source').evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, ' ').trim())),
      status: await page.locator('#status').innerText()
    };
    check(r.merge.sources.length === r.parity.entries.length, `A: Merge logs lists ${r.merge.sources.length} logs from the zip`);
    await shot(page, 'a8-merge.png');
    results.A = r;
    await page.context().close();
  }

  // B
  {
    const r = {};
    const folder = path.join(out, 'B');
    const page = await open('B');
    const files = [renamed.file, ...renamed.peers];
    await page.setInputFiles('#send-pick-files', files);
    await idle(page);
    await allLogs(page);
    r.logs = await page.locator('#send-list .title').allTextContents();
    await page.locator('#send-list button').filter({ hasText: 'Renamed log' }).click();
    await page.waitForSelector('#send-working', { state: 'visible' });
    await page.click('#send-cancel');
    // Cancelling the restart as well must not lose the logs.
    await page.waitForFunction(() => /Restarting/.test(document.getElementById('send-working').innerText));
    await page.click('#send-cancel');
    await idle(page);
    await allLogs(page);
    r.cancelled = { status: await status(page), logs: await page.locator('#send-list li').count() };
    if (!check(r.cancelled.status.startsWith('Cancelled') && r.cancelled.logs === files.length,
      `B: after Cancel twice: "${r.cancelled.status}", ${r.cancelled.logs} logs`)) {
      throw new Error(problems.at(-1));
    }

    await page.locator('#send-list button').filter({ hasText: 'Renamed log' }).click();
    await idle(page);
    r.question = await page.locator('#send-identity-question').innerText();
    r.suggested = await page.locator('#send-identity-name').inputValue();
    r.hint = await page.locator('#send-identity-hint').innerText();
    check(r.suggested === renamed.character, `B: suggested ${r.suggested || 'nobody'}, expected ${renamed.character}`);
    await shot(page, 'b1-renamed.png');
    await page.fill('#send-identity-server', renamed.server);
    await page.click('#send-identity button[type=submit]');
    await idle(page);
    r.raids = (await page.locator('#send-raids .title').allTextContents()).slice(0, 3);
    await page.click('#send-raids li:first-child button');
    await idle(page);
    r.summary = await page.locator('#send-summary').innerText();
    r.boxed = await page.locator('#send-boxed-list input').evaluateAll((boxes) => boxes.map((box) => box.dataset.character));
    r.leftOut = await leftOut(page);
    check(r.boxed.length + r.leftOut.length === files.length - 1, 'B: not every other log is boxed or explained');
    plain('B', r.leftOut);
    await shot(page, 'b2-save.png');
    const web = await save(page, folder);
    const native = await clipper(files, path.join(folder, 'clipper'), {
      main: (line) => line.includes(path.basename(renamed.file)),
      identity: renamed
    });
    r.parity = compare('B', web, native.zip);

    // Opened on #send, only the send engine runs until the zip goes to Merge logs.
    for (let i = 0; i < 50 && page.workers().length !== 1; i++) await page.waitForTimeout(100);
    r.engines = page.workers().length;
    check(r.engines === 1, `B: ${r.engines} engines running on Send my raid log`);
    await page.click('#send-to-merge');
    await page.waitForFunction(() => document.body.dataset.path === 'merge' && !document.body.classList.contains('busy') &&
      document.querySelectorAll('#sources .source').length > 0, null, { timeout: 300000 });
    r.merged = await page.locator('#sources .source').count();
    check(r.merged === r.parity.entries.length, `B: Merge logs lists ${r.merged} logs from the zip`);
    results.B = r;
    await page.context().close();
  }

  // C
  {
    const r = {};
    const installs = { EverQuest: picker[0], EverQuest2: picker[1] };
    const [first, both] = [picker[0].length, picker[0].length + picker[1].length];
    const files = Object.entries(installs).flatMap(([install, names]) =>
      names.map((name) => [install, name, fs.readFileSync(log(name)).toString('base64')]));
    const init = () => {
      const queue = ['EverQuest', 'EverQuest2'];
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(queue.shift());
    };
    let page = await open('C', { init });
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
    await page.click('#send-folder');
    await idle(page);
    await allLogs(page);
    check(await page.locator('#send-list li').count() === first, 'C: first install not listed');
    r.addLabel = await page.locator('#send-folder').innerText();
    await page.click('#send-folder');
    await idle(page);
    await allLogs(page);
    r.logs = await page.locator('#send-list .detail').allTextContents();
    check(r.logs.length === both, `C: ${r.logs.length} logs after two folders, expected ${both}`);
    await page.reload();
    await page.waitForSelector('.reuse', { state: 'visible' });
    r.reuse = await page.locator('.reuse').allTextContents();
    await shot(page, 'c1-remembered.png');
    for (const button of await page.locator('.reuse').all()) {
      await button.click();
      await idle(page);
    }
    await allLogs(page);
    r.reused = await page.locator('#send-list li').count();
    check(r.reused === both, `C: ${r.reused} logs after using both remembered folders, expected ${both}`);
    await logButton(page, liveCharacter).click();
    await idle(page);
    await pickRaid(page, live.day, live.time);
    r.boxed = await page.locator('#send-boxed-list input').evaluateAll((boxes) => boxes.map((box) => box.dataset.character));
    await shot(page, 'c2-picker.png');
    r.zip = await save(page, path.join(out, 'C'));
    results.C = r;
    await page.context().close();
  }

  // D
  {
    const r = {};
    const root = path.join(out, 'D', 'Installs');
    const installs = [['EverQuest', picker[0]], ['EverQuest - Copy', picker[1]]];
    for (const [install, names] of installs) {
      fs.mkdirSync(path.join(root, install, 'Logs'), { recursive: true });
      fs.writeFileSync(path.join(root, install, 'eqgame.exe'), '');
      for (const name of names) fs.copyFileSync(log(name), path.join(root, install, 'Logs', name));
    }
    const page = await open('D', { init: () => { Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }); } });
    await page.setInputFiles('#send-pick-folder', root);
    await idle(page);
    await allLogs(page);
    r.logs = await page.locator('#send-list .detail').allTextContents();
    check(r.logs.length === picker.flat().length && r.logs.some((d) => d.includes('in EverQuest - Copy')),
      `D: folder input listed ${r.logs.join(' / ')}`);
    await shot(page, 'd1-folder-input.png');
    await page.click('#send-start-over');
    r.startOver = { logs: await page.locator('#send-list li').count(), character: await page.locator('#send-character').isVisible(),
      buttons: [await page.locator('#send-folder').innerText(), await page.locator('#send-files').innerText()] };
    check(r.startOver.logs === 0 && !r.startOver.character, 'D: Start over left logs listed');
    results.D = r;
    await page.context().close();
  }

  // E
  {
    const r = { live: [] };
    const folder = path.join(out, 'E');
    const expected = [...unzip(results.C.zip).values()][0];
    const append = () => fs.appendFileSync(path.join(folder, 'EverQuest', 'Logs', live.log),
      `[Mon Dec 28 20:00:00 2026] ${liveCharacter} hits a bat for 5 points of damage.\r\n`);
    for (const dropped of [path.join(folder, 'EverQuest'), path.join(folder, 'EverQuest', 'Logs', live.log)]) {
      fs.rmSync(path.join(folder, 'EverQuest'), { recursive: true, force: true });
      fs.mkdirSync(path.join(folder, 'EverQuest', 'Logs'), { recursive: true });
      fs.writeFileSync(path.join(folder, 'EverQuest', 'eqgame.exe'), '');
      fs.copyFileSync(log(live.log), path.join(folder, 'EverQuest', 'Logs', live.log));
      const page = await open('E');
      await drop(page, dropped);
      await page.waitForSelector('#send-list li');
      await idle(page);
      await wait(1100);
      append();
      await logButton(page, liveCharacter).click();
      await idle(page);
      await wait(1100);
      append();
      await pickRaid(page, live.day, live.time);
      check(!(await status(page)), `E: ${await status(page)}`);
      const zip = await save(page, path.join(folder, `live-${r.live.length}`));
      const same = [...unzip(zip).values()][0].equals(expected);
      check(same, `E: the clip of ${path.basename(dropped)}, written to while open, differs`);
      r.live.push(same);
      await page.context().close();
    }

    const page = await open('E', { expected: /changed after it was chosen/ });
    await page.setInputFiles('#send-pick-files', path.join(folder, 'EverQuest', 'Logs', live.log));
    await idle(page);
    await wait(1100);
    append();
    await logButton(page, liveCharacter).click();
    await idle(page);
    r.changed = await status(page);
    check(/changed after it was chosen/.test(r.changed), `E: a changed chosen file gave "${r.changed}"`);
    await shot(page, 'e1-changed.png');
    results.E = r;
    await page.context().close();
  }

  await browser.close();
  server.close();
  console.log(JSON.stringify({ results, problems }, null, 2));
  process.exitCode = problems.length ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
