// EQ Log Forge page: the Loot view. After a merge it shows who got what from each chest or boss in the raid: the
// winner, need or greed, hand-outs, the rolls, who won more need rolls on boss loot than the guild allows, and every
// need win on trash (trash is free to win, but with greed). "Who has this?"
// looks an item up across every raid merged since the page opened. The engine works it all out
// (WebForge/Bridge.Loot.cs, Core/Loot.cs); this file only draws it and keeps the reader's settings.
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
  const PLACES = { Chest: 'Chest', Boss: 'Boss', Corpse: 'Corpse', Unknown: 'Source not seen' };

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const count = (n) => n.toLocaleString('en-US');
  const plural = (n, word, many = `${word}s`) => `${count(n)} ${n === 1 ? word : many}`;
  const hhmm = (stamp) => stamp.slice(11, 16);
  const when = (stamp) => `${MONTHS[Number(stamp.slice(5, 7)) - 1]} ${Number(stamp.slice(8, 10))} ${hhmm(stamp)}`;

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

  function itemRow(award, ignored, trash) {
    const unclaimed = award.method === 'Unclaimed';
    return el('tr', { class: [ignored.has(award.id) ? 'ignored' : '', trash.has(award.id) ? 'trash-need' : ''].join(' ').trim() || null },
      el('td', {}, itemName(award.item, award.count), ignored.has(award.id) ? el('span', { class: 'tag' }, ' ignored') : null,
        trash.has(award.id) ? el('span', { class: 'tag trash-need', title: TRASH_NEED }, ' need on trash') : null,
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

  function groupCard(group, ignored, trash) {
    const rows = [...group.items.map((a) => ({ time: a.time, row: itemRow(a, ignored, trash) })),
      ...group.randoms.map((r) => ({ time: r.time, row: randomRow(r) }))]
      .sort((a, b) => a.time.localeCompare(b.time)).map((r) => r.row);
    const items = group.items.reduce((n, a) => n + a.count, 0);
    // The whole header picks this chest's stretch of the raid, so the timeline and Fights show it too.
    return el('div', { class: `loot-group ${group.place.toLowerCase()}${picked(group) ? ' picked' : ''}`,
      'data-start': group.start, 'data-end': group.end },
      el('button', { type: 'button', class: 'loot-head', title: 'Show this stretch in the timeline and Fights',
        onclick: () => pick(group) },
        el('span', { class: `place ${group.place.toLowerCase()}` }, PLACES[group.place] ?? group.place),
        el('span', { class: 'title' }, group.title),
        group.place === 'Boss' && group.source ? el('span', { class: 'muted' }, `from ${group.source}`) : null,
        el('span', { class: 'side' }, el('span', { class: 'time' }, `${hhmm(group.start)}–${hhmm(group.end)}`), ' · ',
          plural(items, 'item'), group.randoms.length ? ` · ${plural(group.randoms.length, '/random round')}` : '')),
      el('div', { class: 'scroll' }, el('table', { class: 'grid loot-items' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Item'), el('th', {}, 'Went to'), el('th', {}, 'How'),
          el('th', { class: 'num' }, 'Roll'), el('th', {}, 'Looted'))),
        el('tbody', {}, rows))));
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

  function players(view) {
    if (!view.players.length) return null;
    const limit = view.settings.needLimit;
    const over = view.players.filter((p) => p.overLimit).length;
    const trashy = (view.trashNeeds ?? []).length > 0;
    return [
      el('h3', {}, 'Per player'),
      limit > 0 ? el('p', { class: 'hint' }, over
        ? `${plural(over, 'player')} won more than ${plural(limit, 'need roll')} on chest and boss loot.`
        : `No one won more than ${plural(limit, 'need roll')} on chest and boss loot.`) : null,
      el('div', { class: 'scroll' }, el('table', { class: 'grid loot-players' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Player'),
          [['Need', 'Need rolls won on chest and boss loot; one roll for several copies counts once'],
            ...(trashy ? [['Need on trash', 'Need rolls won on trash corpses, shown or not. Trash should be greed']] : []),
            ['Greed', 'Greed rolls won'],
            ['/random', '/random rounds won'], ['Handed out', 'Given by the master looter, or grabbed without a roll'],
            ['Looted', 'Looted with no roll or hand-out seen'], ['Items', 'Every item, counting each copy']]
            .map(([h, title]) => el('th', { class: 'num', title }, h)))),
        el('tbody', {}, view.players.map((p) => el('tr', { class: p.overLimit ? 'over' : null },
          el('td', {}, p.player, p.overLimit ? el('span', { class: 'tag over' }, ' over the limit') : null),
          [p.need, ...(trashy ? [p.trashNeed] : []), p.greed, p.random, p.handedOut, p.looted, p.items].map((n, i) =>
            el('td', { class: trashy && i === 1 && n ? 'num trash-need' : 'num' }, n ? count(n) : el('span', { class: 'muted' }, '0'))))))))];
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
          title: 'Highlight anyone who won more need rolls on chest and boss loot than this. Trash never counts. 0 turns it off.',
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

  function body(view) {
    if (!view) return [state.error ? el('p', { class: 'notice error' }, state.error) : null];
    const ignored = new Set(view.ignored);
    const trash = new Set((view.trashNeeds ?? []).map((t) => t.id));
    const wanted = new Set(view.groups.filter((g) => g.place === 'Chest' || g.place === 'Boss').flatMap((g) => g.items.map((a) => a.id)));
    const claimed = view.groups.flatMap((g) => g.items).filter((a) => a.method !== 'Unclaimed' && !ignored.has(a.id));
    const wins = (methods) => claimed.filter((a) => methods.includes(a.method)).length;
    const empty = !view.groups.length;
    return [
      state.error ? el('p', { class: 'notice error' }, state.error) : null,
      empty ? null : el('div', { class: 'cards' },
        metric(view.settings.everything ? 'Chests and corpses' : 'Chests', count(view.groups.length)),
        metric('Items', count(claimed.reduce((n, a) => n + a.count, 0))),
        metric('Need / greed wins', `${count(claimed.filter((a) => a.method === 'Need' && wanted.has(a.id)).length)} / ` +
          `${count(wins(['Greed']))}`),
        metric('Handed out', count(wins(['Given', 'Grabbed'])))),
      note(view),
      trashNeeds(view),
      empty ? el('p', { class: 'notice' }, view.hiddenGroups
        ? `No chest loot in this raid. Tick "Show everything" to see ${hiddenGroups(view, 'the ')}.`
        : view.ignoredItems ? 'Every chest item in this raid is on the ignored list.'
          : 'No loot in this raid: no log recorded rolls, hand-outs or looted items. Clips made by the web clipper, or by '
            + 'EQLogClipper before it kept loot, leave loot out; merge the full logs or fresh clips to see it.') : null,
      view.groups.map((g) => groupCard(g, ignored, trash)),
      players(view)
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
