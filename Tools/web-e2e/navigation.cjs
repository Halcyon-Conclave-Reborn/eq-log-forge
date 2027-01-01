// The fight bar of a raid report (segments.js), on a merge (forge.cjs) and on a shared raid page (raidpages.cjs):
// - the strip under the bar has every fight once, in order; every kill and wipe is a boss button marked so, a kill named
//   after the bosses that died, and the only other boss buttons are a raid's pulls and the pulls of a boss killed that
//   night: a named mob outside the game's raids is trash, with no encounter of its own in the picker or the Encounters card;
// - with everything picked the bar says exactly "Whole raid" over "N fights · K boss kills · W wipes · T of fighting ·
//   hh:mm–hh:mm" (boss kills and wipes when there are any);
// - a click on the first kill picks just it (the address's pick is its number), announces it, presses it in the strip,
//   and the bar says exactly "<bosses> — kill · T · P players" over "Fight n of N · <raid> · hh:mm–hh:mm · D died";
// - Next and Previous, and → and ←, step through the fights worth stepping to (the boss fights and the fights a named mob
//   was hurt in): from the whole raid to the first or the last, and off at the ends; the arrows leave the tabs alone;
// - the arrows step from the bar (after a click on its line) and nowhere else: after a click in a table (Compare logs) or on
//   a heading they leave the pick alone and the key to the page, which scrolls with them; pinned, so do they after a click
//   in the strip when it's a row wider than the screen (made so in a narrower window if need be), which they scroll;
// - the focus stays in sight: Enter on Next up to the last fight, on Previous down to the first and on Whole raid leaves it
//   on the button, off (aria-disabled) rather than disabled, and Enter again does nothing; Enter on Only or a quick pick in
//   the Fight list folds the list and leaves it on Fight list;
// - Ctrl-click adds a second kill, and the bar names the two (or the quick pick they make up, such as Boss kills);
// - the first stretch of two trash fights or more is named after the boss fights either side and picks just its fights;
// - set() (the pick in a shared link) says what a click says;
// - Whole raid picks everything again and is then off;
// - the bar's line and Whole raid stay in sight and clickable, on an opaque bar, just before the bar pins (where it used to
//   scroll away first) and at the bottom of the page, pinned (the page ends with the report: hidden tabs used to stretch
//   it into blank space without the bar), where Whole raid works too;
// - pinned, the Fight list opens over the page, and a quick pick there (Boss kills) closes it.
// Screenshots: nav.png (the bar with a kill picked) and nav-pinned.png (pinned, Boss kills picked).
const path = require('path');
const { showView } = require('./views.cjs');

const pad = (n) => String(n).padStart(2, '0');
const count = (n) => Math.round(n).toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const duration = (s) => s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s`
  : `${Math.floor(s / 3600)}h ${pad(Math.floor(s / 60) % 60)}m`;
const names = (list) => list.length <= 2 ? list.join(', ') : `${list[0]}, ${list[1]} + ${list.length - 2} more`;
const hm = (stamp) => stamp.slice(11, 16);
const parse = (stamp) => Date.parse(`${stamp.replace(' ', 'T')}Z`);
const join = (...parts) => parts.filter(Boolean).join(' · ');

// The time of whole fights: their stretches, those a second apart or less joined, each with its last second.
function seconds(fights) {
  const ranges = [];
  for (const s of fights.filter((f) => f.mobs.length).map((f) => ({ from: parse(f.start), to: parse(f.end) })).sort((a, b) => a.from - b.from)) {
    const last = ranges.at(-1);
    if (last && s.from <= last.to + 1000) last.to = Math.max(last.to, s.to);
    else ranges.push({ ...s });
  }
  return ranges.reduce((n, r) => n + (r.to - r.from) / 1000 + 1, 0);
}

// Fight numbers as the bar shortens them: '2, 16' or '3–15'.
function runs(numbers) {
  const list = [];
  for (const n of numbers) {
    const last = list.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else list.push([n, n]);
  }
  const text = list.map(([a, b]) => a === b ? `${a}` : `${a}–${b}`);
  return text.length <= 6 ? text.join(', ') : `${text.slice(0, 5).join(', ')} + ${text.length - 5} more`;
}

// Whole fights as the address writes them (segments.get()): runs 'a-b' joined by '_'.
function address(seg, numbers) {
  const on = new Set(numbers);
  const parts = [];
  let run = null;
  const close = () => { if (run) parts.push(run.from === run.to ? `${run.from}` : `${run.from}-${run.to}`); run = null; };
  for (const f of seg.fights) {
    if (!f.mobs.length) continue;
    if (!on.has(f.number)) { close(); continue; }
    if (run && run.to === f.number - 1) run.to = f.number;
    else { close(); run = { from: f.number, to: f.number }; }
  }
  close();
  return parts.join('_');
}

async function walk(page, folder, problems, r) {
  await showView(page, 'summary');
  const seg = await page.evaluate(() => window.ForgeViews?.segments?.data?.());
  if (!seg?.fights?.length) { r.skipped = 'no fight picker'; return; }
  if (seg.fights.filter((f) => f.mobs.length).length < 2) { r.skipped = 'fewer than two fights to step through'; return; }
  if (!await page.locator('.seg .nav-strip').count()) { problems.push('the bar has no strip of fights'); return; }
  const all = seg.fights.length;
  const byNumber = (n) => seg.fights[n - 1];
  const kills = seg.fights.filter((f) => f.bosses?.length);
  const wipes = seg.fights.filter((f) => f.wipe);
  const open = (f) => f.encounter >= 0 && !seg.encounters[f.encounter].instance;
  const worth = seg.fights.filter((f) => f.mobs.length && (f.bosses?.length || f.wipe || open(f) || f.mobs.some((m) => m.name)));
  const steps = (worth.length ? worth : seg.fights.filter((f) => f.mobs.length)).map((f) => f.number);
  // The quick picks, in the order the bar has them, which name a pick they make up exactly.
  const inside = (list) => list.flatMap((e) => e.attempts.flatMap((a) => a.fights)).map(byNumber);
  const trash = seg.fights.filter((f) => f.encounter < 0);
  const roots = [seg.encounters.length ? ['Raids', inside(seg.encounters)] : null, trash.length ? ['Trash outside raids', trash] : null]
    .filter(Boolean);
  const key = (fights) => fights.filter((f) => f.mobs.length).map((f) => f.number).sort((a, b) => a - b).join();
  const chips = [...(roots.length > 1 ? roots : []), ['Boss kills', seg.fights.filter((f) => f.bosses)],
    ...seg.encounters.map((e) => [e.name, inside([e])])].map(([label, fights]) => ({ label, key: key(fights) }));
  const picked = (fights, labels) => chips.find((c) => c.key && c.key === key(fights))?.label
    ?? `${plural(fights.length, 'fight')}: ${names([...new Set(labels)])}`;
  r.fights = all;
  r.kills = kills.map((f) => f.number);
  r.steps = runs(steps);

  const read = () => page.evaluate(() => ({
    title: document.querySelector('.seg .nav-title')?.textContent ?? null,
    sub: document.querySelector('.seg .nav-sub')?.textContent ?? null,
    mark: document.querySelector('.seg .seg-picked > .seg-mark')?.textContent ?? '',
    line: document.querySelector('.seg .seg-picked')?.textContent ?? null,
    pick: window.ForgeViews.segments.get()
  }));
  // Waits for the pick the address should then have, and compares the bar's line (nothing in it but its mark, title and
  // what's under it).
  const expect = async (label, pick, want) => {
    await page.waitForFunction((p) => window.ForgeViews.segments.get() === p, pick, { timeout: 30000 }).catch(() => {});
    const { line, mark, ...got } = await read();
    if (got.pick !== pick) problems.push(`${label}: the pick is "${got.pick}", not "${pick}"`);
    if (want?.title !== undefined && got.title !== want.title) problems.push(`${label}: the bar says "${got.title}", not "${want.title}"`);
    if (want?.sub !== undefined && got.sub !== want.sub) problems.push(`${label}: under it "${got.sub}", not "${want.sub}"`);
    if (line !== `${mark}${got.title}${got.sub}`) problems.push(`${label}: the bar's line reads "${line}"`);
    return got;
  };
  const set = (text) => page.evaluate((text) => window.ForgeViews.segments.set(text), text);
  const wholeLine = {
    title: 'Whole raid',
    sub: join(plural(all, 'fight'), kills.length ? plural(kills.length, 'boss kill') : null, wipes.length ? plural(wipes.length, 'wipe') : null,
      `${duration(seconds(seg.fights))} of fighting`, `${hm(seg.fights[0].start)}–${hm(seg.fights.at(-1).end)}`)
  };
  const killLine = (f) => ({
    title: `${names(f.bosses)} — kill · ${duration(f.seconds)}${f.players ? ` · ${plural(f.players, 'player')}` : ''}`,
    sub: join(`Fight ${f.number} of ${all}`, f.raid ?? f.zone, `${hm(f.start)}–${hm(f.end)}`, f.died ? `${count(f.died)} died` : null)
  });
  const fightsLine = (fights) => join(`fights ${runs(fights.map((f) => f.number))}`,
    fights.some((f) => f.bosses?.length) ? plural(fights.filter((f) => f.bosses?.length).length, 'boss kill') : null,
    `${duration(seconds(fights))} of fighting`, `${hm(fights[0].start)}–${hm(fights.at(-1).end)}`);
  const button = (name) => page.locator(`.seg .nav-buttons .nav-${name}`);
  const LABELS = { prev: 'Previous', next: 'Next', whole: 'Whole raid', toggle: 'Fight list' };
  // Off is aria-disabled: the button keeps the focus and a click on it does nothing. Disabled would drop the focus to the page.
  const state = (name) => button(name).evaluate((b) => b.disabled ? 'disabled' : b.getAttribute('aria-disabled') === 'true' ? 'off' : 'on');
  const off = async (name, where) => {
    const now = await state(name);
    if (now !== 'off') problems.push(`${where}, ${LABELS[name]} is ${now === 'on' ? 'on' : 'disabled, which drops the focus'}, not off`);
  };
  const focused = () => page.evaluate(() => {
    const at = document.activeElement;
    if (!at || at === document.body || at === document.documentElement) return 'the page';
    const mine = [['toggle', '.seg .seg-tree-toggle'], ['prev', '.seg .nav-prev'], ['next', '.seg .nav-next'], ['whole', '.seg .nav-whole']]
      .find(([, selector]) => at.matches(selector));
    return mine ? mine[0] : `${at.tagName.toLowerCase()}.${String(at.className).trim().split(/\s+/).join('.')}`;
  });
  const where = (name) => LABELS[name] ?? name;
  // A key as a reader presses it, and whether the page then took it (the bar's arrows do) and what's picked.
  const press = async (key) => {
    await page.evaluate(() => { window.navigationKey = null; });
    await page.keyboard.press(key);
    await page.waitForTimeout(300);
    return page.evaluate(() => ({ pick: window.ForgeViews.segments.get(), taken: window.navigationKey?.taken ?? null }));
  };
  // A mouse click where the thing is, as a reader's would be, on it and not on something over it (the pinned bar).
  const click = async (locator) => {
    const spot = async () => {
      const box = await locator.boundingBox();
      if (!box) throw new Error(`${locator} isn't shown`);
      const x = box.x + Math.min(box.width / 2, 20), y = box.y + box.height / 2;
      const on = await locator.evaluate((node, [x, y]) => { const hit = document.elementFromPoint(x, y); return !!hit && node.contains(hit); }, [x, y]);
      return on ? { x, y } : null;
    };
    await locator.scrollIntoViewIfNeeded();
    let at = await spot();
    if (!at) {
      await locator.evaluate((node) => node.scrollIntoView({ block: 'center' }));
      at = await spot();
    }
    if (!at) throw new Error(`${locator} is under something else`);
    await page.mouse.click(at.x, at.y);
  };
  const top = async (by = 0) => {
    await page.evaluate((by) => {
      const report = document.getElementById('report');
      window.scrollTo(0, Math.max(0, report.getBoundingClientRect().top + window.scrollY + by));
    }, by);
    await page.waitForFunction(() => !document.querySelector('#report.pinned'), null, { timeout: 10000 }).catch(() => {});
  };
  // The last pick announced.
  await page.evaluate(() => {
    if (window.navigationHeard) return;
    window.navigationHeard = true;
    document.addEventListener('forge:select-segments', (e) => { window.navigationLast = e.detail; });
    // Whether the page took the last key from the browser, heard after everything else.
    window.addEventListener('keydown', (e) => { window.navigationKey = { key: e.key, taken: e.defaultPrevented }; });
  });

  await top();
  await set('');
  await page.evaluate(() => window.ForgeViews.segments.expand(false));

  // The strip: every fight once, in order; the kills and wipes marked.
  const strip = await page.locator('.seg .nav-strip [data-fight]').evaluateAll((items) => items.map((b) => ({
    n: Number(b.dataset.fight), boss: b.classList.contains('nav-boss'), killed: b.classList.contains('killed'),
    wipe: b.classList.contains('wipe'), name: b.querySelector('.nav-boss-name')?.textContent ?? null })));
  if (strip.map((s) => s.n).join() !== seg.fights.map((f) => f.number).join()) {
    problems.push(`the strip has fights ${runs(strip.map((s) => s.n))}, not 1–${all} in order`);
  }
  for (const f of kills) {
    const item = strip.find((s) => s.n === f.number);
    if (!item?.boss || !item.killed || item.name !== names(f.bosses)) problems.push(`kill ${f.number} is in the strip as ${JSON.stringify(item)}`);
  }
  for (const f of wipes.filter((w) => !w.bosses?.length)) {
    const item = strip.find((s) => s.n === f.number);
    if (!item?.boss || !item.wipe) problems.push(`wipe ${f.number} is in the strip as ${JSON.stringify(item)}`);
  }
  // A named mob fought outside the game's raids is trash: no encounter of its own, in the picker or the Encounters card, no
  // boss kill, and no boss in the strip, whose boss fights are the kills, the wipes, a raid's pulls and the pulls of a boss
  // killed that night.
  for (const e of seg.encounters.filter((e) => !e.instance && !e.raid)) problems.push(`${e.name}, outside the game's raids, is an encounter`);
  const raidBosses = new Set(seg.encounters.filter((e) => e.instance || e.raid).flatMap((e) => [e.name, ...e.attempts.flatMap((a) =>
    [a.killed ?? [], ...a.fights.map((n) => byNumber(n).bosses ?? [])].flat())]).map((name) => name.toLowerCase()));
  for (const f of trash) {
    const named = (f.bosses ?? []).filter((name) => !raidBosses.has(name.toLowerCase()));
    if (named.length) problems.push(`fight ${f.number}'s ${names(named)}, outside the game's raids, is a boss kill`);
  }
  await page.waitForSelector('#encounters .enc-row, #encounters .notice', { timeout: 60000 }).catch(() => {});
  const card = await page.locator('#encounters .enc-row[data-raid=""]').evaluateAll((rows) => rows.map((row) => row.dataset.name));
  if (card.length) problems.push(`the Encounters card lists ${card.join(', ')}, outside the game's raids`);
  const slain = new Set(kills.flatMap((f) => f.bosses.map((b) => b.toLowerCase())));
  const boss = (f) => !!(f.bosses?.length || f.wipe || open(f) || f.mobs.some((m) => m.name && slain.has(m.name.toLowerCase())));
  const wrong = strip.filter((s) => s.boss !== boss(byNumber(s.n))).map((s) => `${s.n} (${s.boss ? s.name : 'trash'})`);
  if (wrong.length) problems.push(`the strip has fights ${wrong.join(', ')} the wrong way round between boss and trash`);
  r.strip = { bosses: strip.filter((s) => s.boss).length, trash: await page.locator('.seg .nav-strip .nav-trash').count() };

  // Whole raid.
  r.whole = (await expect('the whole raid', '', wholeLine)).sub;
  await off('whole', 'with the whole raid shown');

  // From the whole raid, Next goes to the first fight worth seeing and Previous to the last; each is off at its end.
  await button('next').click();
  await expect('Next from the whole raid', address(seg, [steps[0]]));
  await off('prev', `at the first fight worth stepping to (${steps[0]})`);
  await button('whole').click();
  await expect('Whole raid after Next', '', wholeLine);
  await button('prev').click();
  await expect('Previous from the whole raid', address(seg, [steps.at(-1)]));
  await off('next', `at the last fight worth stepping to (${steps.at(-1)})`);
  await set('');
  await expect('back to the whole raid', '', wholeLine);

  const clickable = kills.filter((f) => f.mobs.length);
  const first = clickable[0];
  if (first) {
    // A click on the first kill: just it, announced, pressed in the strip, said in words.
    await page.evaluate(() => { window.navigationLast = null; });
    await page.locator(`.seg .nav-strip .nav-boss[data-fight="${first.number}"]`).click();
    r.kill = await expect(`a click on kill ${first.number}`, `${first.number}`, killLine(first));
    const told = await page.evaluate(() => window.navigationLast);
    if (told?.source !== 'segments' || told.all || told.fights?.join() !== `${first.number}`) {
      problems.push(`a click on kill ${first.number} announced ${JSON.stringify(told && { ...told, ranges: told.ranges?.length })}`);
    }
    const pressed = await page.locator('.seg .nav-strip [aria-pressed="true"]').evaluateAll((items) => items.map((b) => b.dataset.fight ?? 'trash'));
    if (pressed.join() !== `${first.number}`) problems.push(`with kill ${first.number} picked, the strip has ${pressed.join() || 'nothing'} pressed`);
    await page.locator('.seg').screenshot({ path: path.join(folder, 'nav.png') });

    // Next and Previous from it, and the arrow keys.
    const after = steps.find((n) => n > first.number);
    const before = steps.findLast((n) => n < first.number);
    if (after) {
      await button('next').click();
      await expect(`Next from kill ${first.number}`, address(seg, [after]));
      await button('prev').click();
      await expect(`Previous from fight ${after}`, `${first.number}`, killLine(first));
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('ArrowRight');
      await expect(`→ from kill ${first.number}`, address(seg, [after]));
      await page.keyboard.press('ArrowLeft');
      await expect(`← from fight ${after}`, `${first.number}`, killLine(first));
    }
    if (before) {
      await button('prev').click();
      await expect(`Previous from kill ${first.number}`, address(seg, [before]));
      await button('next').click();
      await expect(`Next from fight ${before}`, `${first.number}`, killLine(first));
    }
    // On the report's tabs the arrows move between the tabs, not the fights.
    const tab = page.locator('.report-tabs [role=tab][aria-selected="true"]');
    if (await tab.count() === 1) {
      await tab.focus();
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(300);
      const pick = await page.evaluate(() => window.ForgeViews.segments.get());
      if (pick !== `${first.number}`) problems.push(`→ on the report's tabs changed the pick to "${pick}"`);
      await showView(page, 'summary');
      await top();
    }

    // Ctrl-click a second kill: both.
    const second = clickable[1];
    if (second) {
      await page.locator(`.seg .nav-strip .nav-boss[data-fight="${second.number}"]`).click({ modifiers: ['Control'] });
      await expect(`Ctrl-click on kill ${second.number}`, address(seg, [first.number, second.number]),
        { title: picked([first, second], [first, second].map((f) => names(f.bosses))), sub: fightsLine([first, second]) });
    }

    // The pick in a shared link: the last kill, said as a click says it.
    const last = clickable.at(-1);
    await set(`${last.number}`);
    await expect(`set("${last.number}")`, `${last.number}`, killLine(last));
  }

  // The first stretch of trash with two fights or more: named after the boss fights either side, just its fights.
  const stretch = await page.evaluate(() => {
    for (const group of document.querySelectorAll('.seg .nav-strip .nav-trash')) {
      const fights = [...group.querySelectorAll('.nav-dot:not(:disabled)')].map((d) => Number(d.dataset.fight));
      if (fights.length < 2) continue;
      const side = (node) => node?.classList.contains('nav-boss') ? node.querySelector('.nav-boss-name').textContent : null;
      return { key: group.dataset.group, fights, before: side(group.previousElementSibling), after: side(group.nextElementSibling) };
    }
    return null;
  });
  if (stretch) {
    const { before, after } = stretch;
    const name = before && after ? (before === after ? `Trash between two ${before} fights` : `Trash between ${before} and ${after}`)
      : after ? `Trash before ${after}` : before ? `Trash after ${before}` : 'Trash';
    await page.locator(`.seg .nav-strip .nav-trash[data-group="${stretch.key}"] > .nav-trash-pick`).click();
    await expect(`the trash ${runs(stretch.fights)}`, address(seg, stretch.fights), { title: name, sub: fightsLine(stretch.fights.map(byNumber)) });
    r.trash = `${name}: fights ${runs(stretch.fights)}`;
  }

  // Whole raid again.
  if (await state('whole') === 'on') {
    await button('whole').click();
    await expect('Whole raid', '', wholeLine);
    await off('whole', 'after picking the whole raid');
  }

  // The focus stays in sight. Enter on Next up to the last fight, on Previous down to the first and on Whole raid leaves it
  // on the button, now off, where Enter again does nothing.
  await top();
  const keep = async (name, from, to, want) => {
    await set(from);
    await expect(`${LABELS[name]} from the keyboard: set("${from}")`, from);
    await button(name).evaluate((b) => b.focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
    await expect(`Enter on ${LABELS[name]} from "${from}"`, to, want);
    await page.evaluate(() => { window.navigationLast = null; });
    const again = await press('Enter');
    const told = await page.evaluate(() => !!window.navigationLast);
    if (again.pick !== to || told) problems.push(`Enter again on ${LABELS[name]}, off at "${to}", picked "${again.pick}"${told ? ' and announced it' : ''}`);
    const at = await focused();
    if (at !== name) problems.push(`after Enter on ${LABELS[name]} up to "${to}", the focus is on ${where(at)}, not on ${LABELS[name]}`);
    await off(name, `after Enter on it up to "${to}"`);
  };
  if (steps.length >= 2) {
    await keep('next', address(seg, [steps.at(-2)]), address(seg, [steps.at(-1)]));
    await keep('prev', address(seg, [steps[1]]), address(seg, [steps[0]]));
  }
  await keep('whole', address(seg, [steps[0]]), '', wholeLine);
  // Enter on Only or a quick pick in the Fight list folds the list and leaves the focus on Fight list, in sight.
  for (const [what, selector] of [['Only', '.seg .seg-tree li:not(.seg-root) > .seg-row > .seg-only:visible'],
    ['a quick pick', '.seg .seg-chip:not([data-chip="all"]):not(:disabled):visible']]) {
    await set('');
    await page.evaluate(() => window.ForgeViews.segments.expand(true));
    const target = page.locator(selector).first();
    if (!await target.count()) { problems.push(`the Fight list has no ${what} to press`); continue; }
    const name = await target.evaluate((b) => b.title || b.textContent);
    await target.evaluate((b) => b.focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !!document.querySelector('.seg.tree-closed'), null, { timeout: 5000 }).catch(() => {});
    if (!await page.locator('.seg.tree-closed').count()) problems.push(`Enter on ${what} (${name}) left the Fight list open`);
    const at = await focused();
    if (at !== 'toggle') problems.push(`after Enter on ${what} (${name}), the focus is on ${where(at)}, not on Fight list`);
  }

  // ← and → step the fights from the bar: after a click on its line they step and the page takes them; after a click on a
  // heading, or in a table (which they scroll when it's wider than its box), they leave the pick alone and the key to the page.
  if (steps.length >= 2) {
    const at = address(seg, [steps[0]]), next = address(seg, [steps[1]]);
    const arrow = async (label, locator) => {
      await set(at);
      await expect(`${label}: set("${at}")`, at);
      await click(locator);
      return press('ArrowRight');
    };
    await top();
    const line = await arrow('→ after a click on the bar\'s line', page.locator('.seg .nav-title'));
    if (line.pick !== next || !line.taken) problems.push(`→ after a click on the bar's line picked "${line.pick}", not "${next}"${line.taken ? '' : ', and left the key to the page'}`);
    // The line is drawn again with the pick it now says; the arrows still step from it.
    if (steps.length >= 3 && line.pick === next) {
      const again = await press('ArrowRight');
      if (again.pick !== address(seg, [steps[2]])) problems.push(`→ again after a click on the bar's line picked "${again.pick}", not "${address(seg, [steps[2]])}"`);
    }
    const away = (label, got) => {
      if (got.pick !== at) problems.push(`→ after a click ${label} changed the pick to "${got.pick}"`);
      else if (got.taken !== false) problems.push(`→ after a click ${label} was taken from the page`);
    };
    away('on the Summary\'s heading', await arrow('→ after a click on the Summary\'s heading', page.locator('#summary-view .seg-report-head h2')));
    await showView(page, 'logs');
    const cell = page.locator('#compare-view .seg-scroll td').first();
    if (await cell.count()) {
      away('in Compare logs', await arrow('→ after a click in Compare logs', cell));
      r.table = await cell.evaluate((td) => { const box = td.closest('.scroll'); return box.scrollWidth > box.clientWidth + 1 ? 'wider than its box' : 'fits'; });
    } else problems.push('the Logs tab has no Compare logs table to click in');
    await showView(page, 'summary');
    await top();
    await set('');
  }

  // In sight and clickable on an opaque bar: just before the bar pins, and pinned at the bottom of the page.
  const sight = (where) => page.evaluate((where) => {
    const out = [];
    for (const selector of ['.seg .nav-title', '.seg .nav-whole']) {
      const node = document.querySelector(selector);
      const box = node?.getBoundingClientRect();
      if (!box || box.width === 0) { out.push(`${where}: ${selector} isn't shown`); continue; }
      if (box.top < 0 || box.bottom > window.innerHeight) { out.push(`${where}: ${selector} is out of sight (${Math.round(box.top)}–${Math.round(box.bottom)})`); continue; }
      const hit = document.elementFromPoint(box.left + Math.min(box.width / 2, 24), box.top + box.height / 2);
      if (!hit || !(hit === node || node.contains(hit))) out.push(`${where}: ${selector} is under ${hit?.tagName.toLowerCase()}.${hit?.className}`);
    }
    const color = getComputedStyle(document.querySelector('.report-top')).backgroundColor;
    const alpha = /rgba\([^)]*,\s*([\d.]+)\)/.exec(color)?.[1];
    if (alpha !== undefined && Number(alpha) < 1) out.push(`${where}: the bar is see-through (${color})`);
    return out;
  }, where);
  if (first) await set(`${first.number}`);
  await page.evaluate(() => window.scrollTo(0, document.querySelector('.report-sentinel').getBoundingClientRect().top + window.scrollY - 12));
  await page.waitForTimeout(300);
  if (await page.locator('#report.pinned').count()) problems.push('the bar pins before the page scrolls past it');
  problems.push(...await sight('just before the bar pins'));
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const room = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight >
    document.querySelector('.report-sentinel').getBoundingClientRect().top + window.scrollY);
  const pinned = room && await page.waitForFunction(() => !!document.querySelector('#report.pinned'), null, { timeout: 10000 }).then(() => true, () => false);
  r.pinned = room ? pinned : 'the page is too short to pin the bar';
  if (pinned) {
    problems.push(...await sight('pinned'));
    // Clicked where they are, as a reader would: scrolling the pinned bar "into view" first would unpin it.
    const tap = async (locator) => {
      const box = await locator.boundingBox();
      if (!box) throw new Error(`pinned, ${locator} isn't shown`);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };
    if (first) {
      await tap(button('whole'));
      await expect('Whole raid, pinned', '', wholeLine);
    }
    // The Fight list over the page; a quick pick closes it.
    await tap(page.locator('.seg .seg-tree-toggle'));
    const list = await page.evaluate(() => {
      const panel = document.querySelector('.seg .nav-panel');
      const box = panel?.getBoundingClientRect();
      return { position: panel && getComputedStyle(panel).position, shown: !!box && box.height > 0 && box.top < window.innerHeight };
    });
    if (list.position !== 'absolute' || !list.shown) problems.push(`pinned, the Fight list opens as ${JSON.stringify(list)}`);
    const chip = page.locator('.seg .seg-chip[data-chip="kills"]');
    if (clickable.length && await chip.isVisible()) {
      await tap(chip);
      await expect('Boss kills, pinned', address(seg, kills.map((f) => f.number)), clickable.length === 1 ? killLine(clickable[0])
        : { title: picked(clickable, clickable.map((f) => names(f.bosses))), sub: fightsLine(clickable) });
      if (!await page.locator('.seg.tree-closed').count()) problems.push('the Fight list stays open after a quick pick');
    } else if (clickable.length) problems.push('pinned, the Fight list has no Boss kills');
    await page.screenshot({ path: path.join(folder, 'nav-pinned.png') });

    // Pinned, the strip is a row that scrolls sideways when the night is wider than the screen (in a narrower window if
    // need be): after a click in it, → scrolls it and leaves the pick alone.
    const size = page.viewportSize();
    const wide = () => page.evaluate(() => {
      const strip = document.querySelector('.seg .nav-strip');
      return !!document.querySelector('#report.pinned') && strip.scrollWidth > strip.clientWidth + 1;
    });
    let narrowed = false;
    try {
      if (!await wide() && size) {
        narrowed = true;
        await page.setViewportSize({ width: 760, height: size.height });
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.waitForFunction(() => !!document.querySelector('#report.pinned'), null, { timeout: 10000 }).catch(() => {});
      }
      if (await wide()) {
        const n = await page.evaluate(() => {
          const strip = document.querySelector('.seg .nav-strip').getBoundingClientRect();
          const item = [...document.querySelectorAll('.seg .nav-strip [data-fight]:not(:disabled)')].find((b) => {
            const box = b.getBoundingClientRect();
            return box.width > 0 && box.left >= strip.left && box.right <= strip.right;
          });
          return item ? Number(item.dataset.fight) : null;
        });
        if (n) {
          await tap(page.locator(`.seg .nav-strip [data-fight="${n}"]`));
          const one = address(seg, [n]);
          await expect(`pinned, a click on fight ${n} in the strip`, one);
          const got = await press('ArrowRight');
          if (got.pick !== one) problems.push(`pinned, → after a click in the strip (wider than the screen) changed the pick to "${got.pick}"`);
          else if (got.taken !== false) problems.push('pinned, → after a click in the strip (wider than the screen) was taken from it');
          r.pinnedStrip = narrowed ? 'a row wider than the screen at 760px' : 'a row wider than the screen';
        } else problems.push('pinned, the strip shows no whole fight to click');
      } else r.pinnedStrip = narrowed ? 'no row wider than the screen, even at 760px' : 'fits';
    } finally {
      if (narrowed && size) await page.setViewportSize(size);
    }
  } else if (room) problems.push('the bar never pinned at the bottom of the page');
}

async function checkNavigation(page, folder) {
  const problems = [];
  const r = {};
  try {
    await walk(page, folder, problems, r);
  } catch (error) {
    problems.push(`stopped: ${String(error?.message ?? error).split('\n')[0]}`);
  }
  // The page as the check found it: everything picked, the list folded, at the top.
  await page.evaluate(() => {
    window.ForgeViews?.segments?.set?.('');
    window.ForgeViews?.segments?.expand?.(false);
    window.scrollTo(0, 0);
  }).catch(() => {});
  return { r, problems };
}

module.exports = { checkNavigation };
