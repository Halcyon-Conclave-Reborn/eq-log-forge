// EQ Log Forge page: the Loot view. After a merge it shows who got what from each chest or boss in the raid: the
// winner, need or greed, hand-outs, the rolls, who won more need rolls on boss loot than the guild allows, and every
// need win on trash (trash is free to win, but with greed). Spell runes get a list of their own, as they don't count
// toward the need limit; keys are listed with who got them, and items handed out or won but never looted are flagged.
// Per player, each raider's spell runes sit beside how many of each their class can use (its reward lines at Spensur,
// Core/LootKinds.cs RuneRewards), the class from a raid dump or the spells they cast (classes.js).
// "Who has this?" looks an item up across every raid merged since the page opened. The engine works it all out
// (WebForge/Bridge.Loot.cs, Core/Loot.cs, Core/LootKinds.cs); this file only draws it and keeps the reader's settings.
(function () {
  'use strict';

  // Settings stay in this browser. They are plain LootSettings, so a raid page can keep them later.
  const KEY = 'forge.loot';
  const METHODS = {
    Need: ['Need', 'Won the need roll'],
    Greed: ['Greed', 'Won the greed roll'],
    Random: ['/random', 'Highest /random'],
    Given: ['Handed out', 'The master looter gave it'],
    Grabbed: ['Grabbed', 'Taken from the loot window without a roll'],
    Looted: ['Looted', 'Looted with no roll or hand-out seen'],
    Unclaimed: ['No one rolled', 'No one was interested'],
    Transfer: ['Moved', 'An officer moved it']
  };
  const TRASH_NEED = 'Won with need on a trash corpse. Trash is free to win, but with greed: need is for boss loot.';
  const RUNES = 'Spell runes (don\'t count toward needs)';
  const NEVER = 'Handed out or won, but no log saw them loot it afterwards in this raid';
  const LATE = 'Looted more than 15 minutes after it was won or handed out, so that looted line is a row of its own, ' +
    'marked looted late';
  const PLACES = { Chest: 'Chest', Boss: 'Boss', Corpse: 'Corpse', Unknown: 'Source not seen' };

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const count = (n) => n.toLocaleString('en-US');
  const plural = (n, word, many = `${word}s`) => `${count(n)} ${n === 1 ? word : many}`;
  const hhmm = (stamp) => stamp.slice(11, 16);
  const when = (stamp) => `${MONTHS[Number(stamp.slice(5, 7)) - 1]} ${Number(stamp.slice(8, 10))} ${hhmm(stamp)}`;
  // An award's own copies: a looted line too late to join its win or hand-out settles that award's copies, which count
  // there, not again. Raids merged before that was worked out have no settles.
  const own = (award) => award.count - (award.settles ?? 0);
  const lower = (s) => (s ?? '').toLowerCase();
  const an = (word) => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'value') node.value = value;
      else if (key === 'checked') node.checked = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
      return {
        needLimit: Number.isInteger(saved.needLimit) && saved.needLimit > 0 ? saved.needLimit : 0,
        ignore: Array.isArray(saved.ignore) ? saved.ignore.filter((i) => typeof i === 'string' && i.trim()) : [],
        everything: saved.everything === true
      };
    } catch {
      return { needLimit: 0, ignore: [], everything: false };
    }
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state.settings)); } catch { /* private browsing: kept for this visit */ }
  }

  const state = {
    call: null, busy: null, settings: load(),
    view: null, error: '', asked: 0,        // the raid's LootView, and which request it answers
    query: '', search: null, scanned: '',   // "Who has this?"
    range: null                             // the time range picked here or in another view
  };
  const section = () => document.getElementById('loot');
  const quiet = (error) => error?.cancelled;

  async function refresh() {
    const asked = ++state.asked;
    try {
      const view = await state.call('loot', { settings: JSON.stringify(state.settings) });
      if (asked !== state.asked || !state.call) return;
      state.view = view;
      state.error = '';
    } catch (error) {
      if (asked !== state.asked || quiet(error)) return;
      state.error = error.message || String(error);
    }
    render();
  }

  async function lookUp(query, scroll = true) {
    const call = state.call;
    if (!call) return;
    state.query = query.trim();
    if (!state.query) {
      state.search = null;
      return render();
    }
    let search;
    try {
      search = await call('lootHolders', { query: state.query });
    } catch (error) {
      if (quiet(error)) return;
      search = { query: state.query, holders: [], raids: 0, error: error.message || String(error) };
    }
    if (call !== state.call) return;
    state.search = search;
    render();
    if (scroll) document.getElementById('loot-holders')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function scan() {
    const reference = state.view?.reference;
    if (!reference || !state.busy) return;
    state.busy(async () => {
      const found = await state.call('lootScan', { reference });
      state.scanned = `Read ${plural(found.raids, 'raid')} in ${reference}'s logs: ${plural(found.withLoot, 'raid')} ` +
        `with loot, ${plural(found.items, 'item')}.`;
      if (state.query) await lookUp(state.query, false);
      else render();
    });
  }

  // ---------- Drawing ----------

  function pill(method, extra) {
    const [label, title] = METHODS[method] ?? [method, ''];
    return el('span', { class: `pill ${method.toLowerCase()}`, title }, extra ? `${label} ${extra}` : label);
  }

  function rolls(list, winner) {
    if (!list?.length) return null;
    return el('details', { class: 'rolls' },
      el('summary', {}, plural(list.length, 'roll')),
      el('ol', {}, list.map((r) => el('li', { class: r.player === winner ? 'top' : null },
        el('span', { title: r.player }, r.player), el('span', { class: 'num' }, count(r.value))))));
  }

  function looted(award) {
    if (award.method === 'Unclaimed') return el('span', { class: 'muted' }, '—');
    if (award.lootedCount >= award.count && award.lootedAt) return `looted ${hhmm(award.lootedAt)}`;
    // neverLooted is missing from raids merged before it was worked out.
    if (award.neverLooted > 0) {
      return el('span', { class: 'unlooted', title: NEVER }, award.neverLooted < award.count
        ? `${count(award.neverLooted)} of ${count(award.count)} never looted` : 'never looted');
    }
    if (award.neverLooted === 0) return el('span', { class: 'muted', title: LATE }, 'looted later');
    if (award.lootedCount > 0) return el('span', { class: 'waiting' }, `looted ${award.lootedCount} of ${award.count}`);
    return el('span', { class: 'waiting', title: 'No log saw it looted before the raid ended' }, 'not looted yet');
  }

  function itemName(name, n) {
    return [el('button', { type: 'button', class: 'item', title: 'Who has this?', onclick: () => ask(name) }, name),
      n > 1 ? el('span', { class: 'muted' }, ` ×${n}`) : null];
  }

  function ask(name) {
    const box = document.getElementById('loot-query');
    if (box) box.value = name;
    lookUp(name);
  }

  // The raid's spell runes and keys, from the lists its Loot view was made with (Core/LootKinds.cs). A raid merged
  // before they were picked out has none.
  function kindsOf(view) {
    const upper = (text) => text.toUpperCase();
    const runes = (view.kinds?.spellRunes ?? []).map(upper);
    const keys = new Set((view.kinds?.keys ?? []).map(upper));
    const suffix = upper(view.kinds?.keySuffix ?? '');
    return {
      known: !!view.kinds,
      runes: view.kinds?.spellRunes ?? [],
      rune: (item) => runes.indexOf(upper(item)),
      isRune: (item) => runes.includes(upper(item)),
      isKey: (item) => keys.has(upper(item)) || (suffix.length > 0 && upper(item).endsWith(suffix))
    };
  }

  // "Minor", "Lesser", …: the names without the words they all end with.
  function shortNames(names) {
    if (names.length < 2) return names;
    const words = names.map((n) => n.split(' '));
    const end = (w, i) => w[w.length - 1 - i];
    let common = 0;
    while (words.every((w) => w.length > common + 1 && end(w, common) === end(words[0], common))) common++;
    return words.map((w) => w.slice(0, w.length - common).join(' '));
  }

  // marks: { ignored, trash, kinds } for the whole view. from: the chest a spell rune came from, in the runes list.
  function itemRow(award, marks, from) {
    const { ignored, trash, kinds } = marks;
    const unclaimed = award.method === 'Unclaimed';
    const key = kinds.isKey(award.item);
    return el('tr', { class: [ignored.has(award.id) ? 'ignored' : '', trash.has(award.id) ? 'trash-need' : '',
      award.neverLooted > 0 ? 'unlooted' : ''].join(' ').trim() || null, 'data-id': award.id },
      el('td', {}, itemName(award.item, award.count), ignored.has(award.id) ? el('span', { class: 'tag' }, ' ignored') : null,
        trash.has(award.id) ? el('span', { class: 'tag trash-need', title: TRASH_NEED }, ' need on trash') : null,
        key ? el('span', { class: 'tag key', title: 'A key: see who got which under Keys' }, ' key') : null,
        award.settles > 0 ? el('span', { class: 'tag late', title: award.settles < award.count
          ? `${count(award.settles)} of these were won or handed out more than 15 minutes before, and count there, not again`
          : 'Won or handed out more than 15 minutes before: it counts there, not again' }, ' looted late') : null,
        from ? el('div', { class: 'muted from' }, `from ${from}`) : null,
        rolls(award.rolls, award.player)),
      el('td', {}, unclaimed ? el('span', { class: 'muted' }, 'No one') : award.player),
      el('td', {}, pill(award.method, award.method === 'Random' && award.range ? award.range : null)),
      el('td', { class: 'num' }, award.roll === null || award.roll === undefined ? '' : count(award.roll)),
      el('td', {}, looted(award)));
  }

  function randomRow(round) {
    return el('tr', {},
      el('td', {}, el('span', { class: 'muted' }, 'An item named only in chat'), rolls(round.rolls, round.winner)),
      el('td', {}, round.winner),
      el('td', {}, pill('Random', round.range)),
      el('td', { class: 'num' }, count(round.rolls[0].value)),
      el('td', {}, el('span', { class: 'muted', title: when(round.time) }, hhmm(round.time))));
  }

  function groupCard(group, marks) {
    // Spell runes are listed on their own (runesCard), all but a looted line that only completes one listed there.
    const runes = group.items.filter((a) => marks.kinds.isRune(a.item));
    const rows = [...group.items.filter((a) => !marks.kinds.isRune(a.item) || own(a) <= 0)
      .map((a) => ({ time: a.time, row: itemRow(a, marks) })),
      ...group.randoms.map((r) => ({ time: r.time, row: randomRow(r) }))]
      .sort((a, b) => a.time.localeCompare(b.time)).map((r) => r.row);
    const copies = (list) => list.reduce((n, a) => n + own(a), 0);
    const items = copies(group.items) - copies(runes);
    // The whole header picks this chest's stretch of the raid, so the timeline and Fights show it too.
    return el('div', { class: `loot-group ${group.place.toLowerCase()}${picked(group) ? ' picked' : ''}`,
      'data-start': group.start, 'data-end': group.end },
      el('button', { type: 'button', class: 'loot-head', title: 'Show this stretch in the timeline and Fights',
        onclick: () => pick(group) },
        el('span', { class: `place ${group.place.toLowerCase()}` }, PLACES[group.place] ?? group.place),
        el('span', { class: 'title' }, group.title),
        group.place === 'Boss' && group.source ? el('span', { class: 'muted' }, `from ${group.source}`) : null,
        el('span', { class: 'side' }, el('span', { class: 'time' }, `${hhmm(group.start)}–${hhmm(group.end)}`), ' · ',
          plural(items, 'item'), copies(runes) ? ` · ${plural(copies(runes), 'spell rune')}` : '',
          group.randoms.length ? ` · ${plural(group.randoms.length, '/random round')}` : '')),
      el('div', { class: 'scroll' }, el('table', { class: 'grid loot-items' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Item'), el('th', {}, 'Went to'), el('th', {}, 'How'),
          el('th', { class: 'num' }, 'Roll'), el('th', {}, 'Looted'))),
        el('tbody', {}, rows.length ? rows : el('tr', {}, el('td', { class: 'muted', colspan: '5' },
          'Only spell runes, listed under Spell runes below.'))))));
  }

  // Every spell rune in the shown chests, which needing on doesn't count toward the need limit: who got how many of
  // each kind, then the list. A looted line that only completes a win or hand-out listed here stays in its chest.
  function runesCard(view, marks) {
    const { kinds } = marks;
    const list = view.groups.flatMap((g) => g.items.filter((a) => kinds.isRune(a.item) && own(a) > 0).map((a) => ({ a, from: g.title })))
      .sort((x, y) => x.a.time.localeCompare(y.a.time));
    if (!list.length) return null;
    const sum = (row) => row.reduce((n, x) => n + x, 0);
    const people = [...runesBy(view, marks).values()].map((p) => [p.player, p.row])
      .sort((x, y) => sum(y[1]) - sum(x[1]) || x[0].localeCompare(y[0]));
    const names = shortNames(kinds.runes);
    const total = list.reduce((n, { a }) => n + own(a), 0);
    return el('div', { class: 'loot-kind runes', id: 'loot-runes' },
      el('div', { class: 'loot-kind-head' },
        el('span', { class: 'place rune' }, 'Spell runes'),
        el('span', { class: 'title' }, RUNES),
        el('span', { class: 'side' }, plural(total, 'rune'), people.length ? ` · ${plural(people.length, 'raider')}` : '')),
      people.length ? el('div', { class: 'scroll' }, el('table', { class: 'grid loot-rune-people' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Player'),
          names.map((n, i) => el('th', { class: 'num', title: kinds.runes[i] }, n)), el('th', { class: 'num' }, 'Total'))),
        el('tbody', {}, people.map(([player, row]) => el('tr', { 'data-player': player, 'data-runes': row.join(',') },
          el('td', {}, player),
          row.map((n) => el('td', { class: 'num' }, n ? count(n) : el('span', { class: 'muted' }, '0'))),
          el('td', { class: 'num' }, count(sum(row)))))))) : null,
      el('details', { class: 'loot-kind-list' },
        el('summary', {}, 'List them'),
        el('div', { class: 'scroll' }, el('table', { class: 'grid loot-items' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Item'), el('th', {}, 'Went to'), el('th', {}, 'How'),
            el('th', { class: 'num' }, 'Roll'), el('th', {}, 'Looted'))),
          el('tbody', {}, list.map(({ a, from }) => itemRow(a, marks, from)))))));
  }

  // Who got which key, from the shown chests. A looted line that only completes a key listed here stays in its chest.
  function keysCard(view, marks) {
    const list = view.groups.flatMap((g) => g.items.filter((a) => marks.kinds.isKey(a.item) && a.method !== 'Unclaimed' &&
      a.player && !marks.ignored.has(a.id) && own(a) > 0).map((a) => ({ a, from: g.title })))
      .sort((x, y) => x.a.time.localeCompare(y.a.time));
    if (!list.length) return null;
    return el('div', { class: 'loot-kind keys', id: 'loot-keys' },
      el('div', { class: 'loot-kind-head' },
        el('span', { class: 'place key' }, 'Keys'),
        el('span', { class: 'title' }, 'Who got which key'),
        el('span', { class: 'side' }, plural(list.reduce((n, { a }) => n + own(a), 0), 'key'))),
      el('div', { class: 'scroll' }, el('table', { class: 'grid loot-key-list' },
        el('thead', {}, el('tr', {}, ['Key', 'Went to', 'How', 'When', 'From', 'Looted'].map((h) => el('th', {}, h)))),
        el('tbody', {}, list.map(({ a, from }) => el('tr', { class: a.neverLooted > 0 ? 'unlooted' : null, 'data-id': a.id },
          el('td', {}, itemName(a.item, a.count)),
          el('td', {}, a.player),
          el('td', {}, pill(a.method)),
          el('td', { class: 'num' }, hhmm(a.time)),
          el('td', {}, from),
          el('td', {}, looted(a))))))));
  }

  function pick(group) {
    state.range = { start: group.start, end: group.end };
    markPicked();
    document.dispatchEvent(new CustomEvent('forge:select-range',
      { detail: { start: group.start, end: group.end, source: 'loot' } }));
  }

  // A chest is marked while the range picked here or in another view overlaps its loot.
  const picked = (group) => !!state.range && group.start <= state.range.end && group.end >= state.range.start;

  function markPicked() {
    for (const card of section()?.querySelectorAll('.loot-group') ?? []) {
      card.classList.toggle('picked', picked({ start: card.dataset.start, end: card.dataset.end }));
    }
  }

  document.addEventListener('forge:select-range', (event) => {
    const { start, end } = event.detail ?? {};
    if (typeof start !== 'string' || typeof end !== 'string') return;
    const view = state.view;
    // Going back to the whole raid picks nothing in particular.
    state.range = view && start <= view.start && end >= view.end ? null : { start, end };
    markPicked();
  });

  // Each raider's spell runes in the shown chests, as the Per player table counts them: lower name -> { player, row },
  // row holding the copies of each kind, lowest level first.
  function runesBy(view, marks) {
    const who = new Map();
    for (const a of view.groups.flatMap((g) => g.items)) {
      if (!marks.kinds.isRune(a.item) || own(a) <= 0 || a.method === 'Unclaimed' || !a.player || marks.ignored.has(a.id)) continue;
      let mine = who.get(lower(a.player));
      if (!mine) who.set(lower(a.player), mine = { player: a.player, row: marks.kinds.runes.map(() => 0) });
      mine.row[marks.kinds.rune(a.item)] += own(a);
    }
    return who;
  }

  // The raiders' classes over the whole raid (classes.js: a raid dump's, else the one the spells they cast agree on):
  // Map(lower name -> guess or null) once known; undefined while being worked out, the table drawing again then; null
  // when they can't be (a raid page built before the fight picker, or no spell catalog). Worked out only once the Loot
  // tab is open, as reading every fight's casts takes a while.
  let awaited = null;
  const lootOpen = () => !window.ForgeViews?.tabs?.current || window.ForgeViews.tabs.current() === 'loot';
  function raidClasses() {
    const segs = window.ForgeViews?.segments;
    if (!window.ForgeClasses?.of || !segs?.ready) return null;
    if (!segs.ready() || !lootOpen()) return undefined;
    const pick = segs.breakdown?.();
    const known = pick ? window.ForgeClasses.of(pick) : null;
    if (!known) return null;
    if (known.result === undefined && awaited !== known) {
      awaited = known;
      known.promise.then(redrawPlayers);
    }
    return known.result;
  }

  function redrawPlayers() {
    const box = document.getElementById('loot-players');
    if (box && state.view) box.replaceWith(players(state.view, marksOf(state.view)));
  }
  document.addEventListener('forge:segments-ready', redrawPlayers);
  document.addEventListener('forge:classes', redrawPlayers);
  // Once the tab has switched (tabs.js listens to the same event).
  document.addEventListener('forge:open', (event) => {
    const box = document.getElementById('loot-players');
    if (event.detail?.tab === 'loot' && box?.querySelector('td.rune-use[data-class="working"]')) setTimeout(redrawPlayers);
  });

  const RUNE_USE = 'What their class can buy with the spell runes they got in this raid. Spensur in The Grounds trades one ' +
    'spell rune for one reward line of the raider\'s class at the rune\'s spell level: their pick of that class\'s rank 3 ' +
    'spells of the level, some lines giving two spells together. "Minor 1 of 6": 1 Minor rune in this raid, and their class ' +
    'has 6 Minor lines. The class is from a raid dump, else inferred from the spells they cast.';

  // One raider's spell runes beside what their class can use. classes as raidClasses() gives them.
  function runeUse(view, kinds, mine, classes) {
    if (!mine) return el('td', { class: 'rune-use' }, el('span', { class: 'muted' }, '—'));
    const names = shortNames(kinds.runes);
    const table = view.kinds.runeRewards;
    const c = classes === undefined ? undefined : classes?.get(lower(mine.player)) ?? null;
    const lines = c ? table.lines?.[c.name] : null;
    const over = [];
    const chips = mine.row.map((n, i) => {
      if (!n) return null;
      const can = lines?.[i];
      const label = `${names[i]} (level ${table.levels?.[i] ?? '?'})`;
      if (can === undefined) return el('span', { class: 'rune-chip', title: `${count(n)} ${kinds.runes[i]} in this raid` },
        `${names[i]} ${count(n)}`);
      if (n > can) over.push(names[i]);
      return el('span', { class: `rune-chip${n > can ? ' over' : ''}`, title: `${count(n)} ${kinds.runes[i]} in this raid. ` +
        `${an(c.name)} has ${plural(can, 'reward line')} for ${label} runes${n > can ? ', fewer than they got' : ''}.` },
        `${names[i]} ${count(n)} of ${count(can)}`);
    });
    let said;
    if (c === undefined) said = el('div', { class: 'rune-class muted' }, 'Working out their class…');
    else if (!lines) {
      said = el('div', { class: 'rune-class muted', title: c ? `No reward lines are known for ${c.name}s` : 'Neither a raid dump ' +
        'nor the spells they cast in this raid tell their class, so what it can use isn\'t shown' }, c ? `${c.name}: lines not known`
        : 'Class unknown');
    } else {
      said = el('div', { class: 'rune-class muted', title: window.ForgeClasses.inferredText(c) },
        `${c.name} · ${c.dump ? 'from raid dump' : 'inferred'}`);
    }
    return el('td', { class: 'rune-use', 'data-class': c?.name ?? (c === undefined ? 'working' : ''), 'data-rune-got': mine.row.join(','),
      'data-rune-can': lines ? lines.join(',') : '' },
      el('div', { class: 'rune-chips' }, chips.filter(Boolean).flatMap((chip, i) => i ? [' ', chip] : [chip])),
      over.length ? el('div', { class: 'rune-over' }, `More ${over.join(' and ')} runes than ${an(c.name)} can use`) : null,
      said);
  }

  function players(view, marks) {
    if (!view.players.length) return null;
    const limit = view.settings.needLimit;
    const over = view.players.filter((p) => p.overLimit).length;
    const trashy = (view.trashNeeds ?? []).length > 0;
    // Columns for spell runes, keys and never-looted items only when someone has any.
    const extra = [['runes', 'Spell runes', 'Spell runes, counting each copy. Needing on them doesn\'t count toward the need limit'],
      ['keys', 'Keys', 'Keys, counting each copy'],
      ['notLooted', 'Never looted', 'Handed out or won, but never seen looted afterwards, shown or not']]
      .filter(([key]) => view.players.some((p) => p[key] > 0));
    const limited = `on chest and boss loot${view.kinds ? ', spell runes left out' : ''}`;
    // What each raider's class can use of their spell runes, from a view made with the reward lines.
    const runed = runesBy(view, marks);
    const uses = runed.size > 0 && !!view.kinds?.runeRewards;
    const classes = uses ? raidClasses() : null;
    const cells = (p) => [[p.need], ...(trashy ? [[p.trashNeed, 'trash-need']] : []), [p.greed], [p.random], [p.handedOut],
      [p.looted], [p.items], ...extra.map(([key]) => [p[key], key === 'notLooted' ? 'unlooted' : ''])].map(([n, marked]) =>
      el('td', { class: n && marked ? `num ${marked}` : 'num' }, n ? count(n) : el('span', { class: 'muted' }, '0')));
    const runesAt = extra.findIndex(([key]) => key === 'runes') + 1;
    const heads = [['Need', `Need rolls won ${limited}; one roll for several copies counts once`],
      ...(trashy ? [['Need on trash', 'Need rolls won on trash corpses, shown or not. Trash should be greed']] : []),
      ['Greed', 'Greed rolls won'],
      ['/random', '/random rounds won'], ['Handed out', 'Given by the master looter, or grabbed without a roll'],
      ['Looted', 'Looted with no roll or hand-out seen'], ['Items', 'Every item, counting each copy'],
      ...extra.map(([, h, title]) => [h, title])].map(([h, title]) => el('th', { class: 'num', title }, h));
    const at = heads.length - extra.length + runesAt;
    if (uses) heads.splice(at, 0, el('th', { class: 'rune-use', title: RUNE_USE }, 'Runes their class can use'));
    return el('div', { id: 'loot-players' },
      el('h3', {}, 'Per player'),
      limit > 0 ? el('p', { class: 'hint' }, over
        ? `${plural(over, 'player')} won more than ${plural(limit, 'need roll')} ${limited}.`
        : `No one won more than ${plural(limit, 'need roll')} ${limited}.`) : null,
      el('div', { class: 'scroll' }, el('table', { class: 'grid loot-players' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Player'), heads)),
        el('tbody', {}, view.players.map((p) => {
          const row = cells(p);
          if (uses) row.splice(at, 0, runeUse(view, marks.kinds, runed.get(lower(p.player)), classes));
          return el('tr', { class: p.overLimit ? 'over' : null, 'data-player': p.player },
            el('td', {}, p.player, p.overLimit ? el('span', { class: 'tag over' }, ' over the limit') : null), row);
        })))),
      uses ? el('p', { class: 'hint', id: 'loot-rune-use-note' }, 'Runes their class can use: "Minor 1 of 6" is 1 Minor ' +
        'Tangible Dream Fragment in this raid, where their class has 6 Minor reward lines at Spensur in The Grounds (one ' +
        'rune buys one line). Only this raid\'s runes count; Loot across raids adds them up over the shared raids.')
        : runed.size > 0 && view.kinds && !view.kinds.runeRewards ? el('p', { class: 'hint', id: 'loot-rune-use-note' },
          'This raid was merged before the spell runes each class can use were kept, so they aren\'t shown. Whoever has the ' +
          'raid\'s edit link can press Merge again to add them.') : null);
  }

  // "2 trash corpses and 1 with its source not seen": loot no log saw looted isn't known to be trash.
  function hiddenGroups(view, the = '') {
    const unseen = view.hiddenUnseen ?? 0, corpses = view.hiddenGroups - unseen;
    const parts = [];
    if (corpses) parts.push(`${the}${plural(corpses, 'trash corpse')}`);
    const its = unseen === 1 ? 'its' : 'their';
    if (unseen) parts.push(corpses ? `${count(unseen)} with ${its} source not seen`
      : `${the}${plural(unseen, 'group')} of loot with ${its} source not seen`);
    return parts.join(' and ');
  }

  function note(view) {
    const parts = [];
    if (view.hiddenGroups) parts.push(`${hiddenGroups(view)} (${plural(view.hiddenItems, 'item')}) hidden`);
    if (view.ignoredItems) parts.push(view.settings.everything
      ? `${plural(view.ignoredItems, 'ignored item')} shown dimmed` : `${plural(view.ignoredItems, 'ignored item')} hidden`);
    const masters = [...new Set(view.masterLooters.filter((m) => m.delegated).map((m) => m.player))];
    if (masters.length) parts.push(`Master looter: ${masters.join(', then ')}`);
    return parts.length ? el('p', { class: 'hint' }, parts.join(' · ')) : null;
  }

  // Every need win on trash, even while trash is hidden, so a raider rolling need by mistake is easy to spot.
  function trashNeeds(view) {
    const list = view.trashNeeds ?? [];
    if (!list.length) return null;
    const who = new Map();
    for (const t of list) who.set(t.player, (who.get(t.player) ?? 0) + 1);
    const people = [...who.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([player, n]) => `${player} ${count(n)}`).join(', ');
    return el('div', { class: 'notice warn loot-trash-need', id: 'loot-trash-need' },
      el('div', {}, el('strong', {}, `${plural(list.length, 'need win')} on trash`), ` (${people}). `,
        'Trash is free to win, but with greed: need is for boss loot. ',
        view.settings.everything ? null : el('button', { type: 'button', class: 'link', id: 'loot-show-trash',
          onclick: () => changeSettings({ everything: true }) }, 'Show them')),
      el('details', {},
        el('summary', {}, 'List them'),
        el('div', { class: 'scroll' }, el('table', { class: 'grid loot-trash' },
          el('thead', {}, el('tr', {}, ['When', 'Player', 'Item', 'Corpse'].map((h) => el('th', {}, h)))),
          el('tbody', {}, list.map((t) => el('tr', {},
            el('td', { class: 'num' }, t.time.slice(11, 19)),
            el('td', {}, t.player),
            el('td', {}, itemName(t.item, t.count)),
            el('td', {}, t.source))))))));
  }

  // Every item handed out or won that its new owner was never seen looting, even in hidden loot: a key or rune left
  // behind is easy to miss.
  function notLooted(view) {
    const list = view.notLooted ?? [];
    if (!list.length) return null;
    const who = new Map();
    for (const n of list) who.set(n.player, (who.get(n.player) ?? 0) + n.count);
    const people = [...who.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([player, n]) => `${player} ${count(n)}`).join(', ');
    const copies = list.reduce((n, x) => n + x.count, 0);
    return el('div', { class: 'notice warn loot-not-looted', id: 'loot-not-looted' },
      el('div', {}, el('strong', {}, `${plural(copies, 'item')} handed out or won but never looted`), ` (${people}). `,
        'No log saw them loot these afterwards in this raid, so check they really have them.'),
      el('details', {},
        el('summary', {}, 'List them'),
        el('div', { class: 'scroll' }, el('table', { class: 'grid loot-trash loot-never-list' },
          el('thead', {}, el('tr', {}, ['When', 'Player', 'Item', 'How', 'From'].map((h) => el('th', {}, h)))),
          el('tbody', {}, list.map((n) => el('tr', { 'data-id': n.id },
            el('td', { class: 'num' }, n.time.slice(11, 19)),
            el('td', {}, n.player),
            el('td', {}, itemName(n.item, n.count)),
            el('td', {}, pill(n.method)),
            el('td', {}, n.source))))))));
  }

  // A raid page merged before spell runes, keys and never-looted items were picked out.
  function oldRaid(view) {
    if (view.kinds) return null;
    return el('p', { class: 'notice loot-old', id: 'loot-old' }, 'This raid was merged before spell runes, keys and ' +
      'items never looted were picked out, so here spell runes still count toward needs. Whoever has the raid\'s edit ' +
      'link can press Merge again to bring it up to date.');
  }

  function changeSettings(update) {
    Object.assign(state.settings, update);
    save();
    const box = document.getElementById('loot-everything');
    if (box) box.checked = state.settings.everything;
    refresh();
  }

  function settingsPanel() {
    const s = state.settings;
    const change = changeSettings;
    return el('div', { class: 'loot-settings' },
      el('label', { class: 'field inline' }, 'Need wins limit',
        el('input', { type: 'number', id: 'loot-limit', min: '0', step: '1', value: String(s.needLimit),
          title: 'Highlight anyone who won more need rolls on chest and boss loot than this. Trash and spell runes never ' +
            'count. 0 turns it off.',
          onchange: (e) => change({ needLimit: Math.max(0, Math.floor(Number(e.target.value) || 0)) }) }),
        el('span', { class: 'muted' }, '0 is off')),
      el('label', { class: 'check' },
        el('input', { type: 'checkbox', id: 'loot-everything', checked: s.everything,
          onchange: (e) => change({ everything: e.target.checked }) }),
        'Show everything: trash corpses and ignored items'),
      el('details', { class: 'loot-ignore' },
        el('summary', { id: 'loot-ignore-count' }, 'Ignored items'),
        el('p', { class: 'hint' }, 'Items to leave out, such as tradeskill drops from chests. One per line; * matches any ' +
          'text, so "*Rk. II" leaves out every Rk. II spell.'),
        el('textarea', { id: 'loot-ignore', rows: '4', spellcheck: 'false', value: s.ignore.join('\n'),
          onchange: (e) => change({ ignore: e.target.value.split('\n').map((l) => l.trim()).filter(Boolean) }) })));
  }

  function results() {
    const search = state.search;
    if (!search) return [];
    const raids = `${plural(search.raids, 'raid')} searched`;
    if (search.error) return [el('p', { class: 'notice error' }, search.error)];
    if (!search.holders.length) return [el('p', { class: 'hint' }, `No one got an item matching "${search.query}" (${raids}).`)];
    return [
      el('p', { class: 'hint' }, `${plural(search.holders.length, 'item')} matching "${search.query}" (${raids}).`),
      el('div', { class: 'scroll' }, el('table', { class: 'grid loot-who' },
        el('thead', {}, el('tr', {}, ['Player', 'Item', 'How', 'When', 'From', 'Raid'].map((h) => el('th', {}, h)))),
        el('tbody', {}, search.holders.map((h) => el('tr', {},
          el('td', {}, h.player),
          el('td', {}, h.item, h.count > 1 ? el('span', { class: 'muted' }, ` ×${h.count}`) : null),
          el('td', {}, pill(h.method), h.via ? el('div', { class: 'muted' }, `from ${h.via}`) : null,
            h.note ? el('div', { class: 'muted' }, h.note) : null),
          el('td', { class: 'num' }, when(h.time)),
          el('td', {}, h.source || el('span', { class: 'muted' }, 'not seen')),
          el('td', { class: 'muted' }, h.raid))))))];
  }

  function marksOf(view) {
    return { ignored: new Set(view.ignored), trash: new Set((view.trashNeeds ?? []).map((t) => t.id)), kinds: kindsOf(view) };
  }

  function body(view) {
    if (!view) return [state.error ? el('p', { class: 'notice error' }, state.error) : null];
    const marks = marksOf(view);
    const { ignored, kinds } = marks;
    const wanted = new Set(view.groups.filter((g) => g.place === 'Chest' || g.place === 'Boss').flatMap((g) => g.items.map((a) => a.id)));
    const claimed = view.groups.flatMap((g) => g.items).filter((a) => a.method !== 'Unclaimed' && !ignored.has(a.id));
    const wins = (methods) => claimed.filter((a) => methods.includes(a.method)).length;
    const copies = (list) => list.reduce((n, a) => n + own(a), 0);
    const runes = copies(claimed.filter((a) => kinds.isRune(a.item)));
    const never = copies(view.notLooted ?? []);
    const empty = !view.groups.length;
    return [
      state.error ? el('p', { class: 'notice error' }, state.error) : null,
      oldRaid(view),
      empty ? null : el('div', { class: 'cards' },
        metric(view.settings.everything ? 'Chests and corpses' : 'Chests', count(view.groups.length)),
        metric('Items', count(copies(claimed))),
        metric('Need / greed wins', `${count(claimed.filter((a) => a.method === 'Need' && wanted.has(a.id)).length)} / ` +
          `${count(wins(['Greed']))}`),
        metric('Handed out', count(wins(['Given', 'Grabbed']))),
        runes ? metric('Spell runes', count(runes)) : null,
        never ? metric('Never looted', count(never)) : null),
      note(view),
      trashNeeds(view),
      notLooted(view),
      empty ? el('p', { class: 'notice' }, view.hiddenGroups
        ? `No chest loot in this raid. Tick "Show everything" to see ${hiddenGroups(view, 'the ')}.`
        : view.ignoredItems ? 'Every chest item in this raid is on the ignored list.'
          : 'No loot in this raid: no log recorded rolls, hand-outs or looted items. Clips made by the web clipper, or by '
            + 'EQLogClipper before it kept loot, leave loot out; merge the full logs or fresh clips to see it.') : null,
      view.groups.map((g) => groupCard(g, marks)),
      runesCard(view, marks),
      keysCard(view, marks),
      players(view, marks)
    ];
  }

  function metric(label, value) {
    return el('div', { class: 'metric' }, el('div', { class: 'label' }, label), el('div', { class: 'value' }, value));
  }

  // The settings and the search box are drawn once per raid, so typing in them never loses focus; the rest redraws.
  function build() {
    const box = section();
    if (!box) return;
    box.replaceChildren(
      el('h2', {}, 'Loot'),
      el('p', { class: 'hint', id: 'loot-intro' }),
      settingsPanel(),
      el('div', { id: 'loot-body' }),
      el('div', { id: 'loot-holders' },
        el('h3', {}, 'Who has this?'),
        el('form', { class: 'loot-search', onsubmit: (e) => { e.preventDefault(); lookUp(e.target.elements.query.value); } },
          el('input', { type: 'text', name: 'query', id: 'loot-query', value: state.query, spellcheck: 'false',
            placeholder: 'Item name, such as Sanctum Key', 'aria-label': 'Item name' }),
          el('button', { type: 'submit' }, 'Search'),
          el('button', { type: 'button', class: 'link', id: 'loot-scan', hidden: true, onclick: scan })),
        el('p', { class: 'hint', id: 'loot-scan-note' }),
        el('div', { id: 'loot-results' })));
    box.hidden = false;
  }

  function render() {
    const box = section();
    if (!box || !state.call || !box.firstChild) return;
    const view = state.view;
    const $ = (id) => document.getElementById(id);
    $('loot-intro').textContent = view ? 'Who got what from each chest, from the rolls, hand-outs and looted lines in the ' +
      `logs. Times are ${view.reference}'s clock. Click an item to see who else has one.` : 'Reading the loot…';
    $('loot-ignore-count').textContent = state.settings.ignore.length
      ? `Ignored items (${state.settings.ignore.length})` : 'Ignored items';
    $('loot-body').replaceChildren(...body(view).flat().filter(Boolean));
    const reference = view?.reference;
    $('loot-scan').hidden = !reference || !state.busy;
    $('loot-scan').textContent = `Look through all of ${reference}'s raids`;
    $('loot-scan-note').textContent = 'Searches every raid merged since this page opened. Looking through all raids ' +
      `reads ${reference ?? 'the reference'}'s logs alone, so hand-outs only other raiders saw are missed there.` +
      (state.scanned ? ` ${state.scanned}` : '');
    $('loot-results').replaceChildren(...results());
  }

  window.ForgeViews = window.ForgeViews || {};
  window.ForgeViews.loot = {
    // call(command, args) runs an engine command; busy(work), when given, locks the page around long work, with Cancel.
    async show(call, busy) {
      state.call = call;
      state.busy = busy ?? null;
      state.view = null;
      state.search = null;
      state.error = '';
      state.range = null;
      build();
      render();
      await refresh();
      if (state.query && state.call === call) await lookUp(state.query, false);
    },
    clear() {
      state.call = null;
      state.view = null;
      state.search = null;
      state.scanned = '';
      state.range = null;
      state.asked++;
      const box = section();
      if (box) {
        box.hidden = true;
        box.replaceChildren();
      }
    }
  };
})();
