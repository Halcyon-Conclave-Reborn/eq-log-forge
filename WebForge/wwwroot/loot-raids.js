// EQ Log Forge: loot.html, loot across the shared raids. Reads the raid list, then each listed raid's stored Loot view
// (loot.json: LootLedger.View in Core/Loot.cs with everything shown) and who was there (manifest.json's roster) from the
// raid server's storage, and adds up per person and per item the spell runes, keys, needs used and items handed out or
// won but never looted. Each raider's spell runes are set beside what their class can use (the reward lines kept in
// loot.json's kinds, Core/LootKinds.cs RuneRewards), the class from each raid's classes.json (Core/RaidClasses.cs: raid
// dumps' classes, and the spells each raider cast, guessed as the raid page does, classes.js). Nothing is sent anywhere;
// the dates, item and person are kept in the address, so a link shows the same.
(function () {
  'use strict';

  const { el, api, when, span, spanTitle, count } = window.ForgeRaidsUi;
  const $ = (id) => document.getElementById(id);
  const AT_ONCE = 4;        // raids read at the same time
  const DAYS = 30;          // shown at first: the month up to the newest raid
  const MAX_ITEMS = 40;     // items shown for a search that matches many
  const LISTED = 200;       // the most raids the raid list holds, newest first (Server/RaidApi.cs)
  const NEVER = 'Handed out or won, but no log saw them loot it afterwards in that raid';
  const METHODS = { Need: 'Need', Greed: 'Greed', Random: '/random', Given: 'Handed out', Grabbed: 'Grabbed', Looted: 'Looted' };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const upper = (text) => text.toUpperCase();
  const an = (word) => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
  const plural = (n, word, many = `${word}s`) => `${count(n)} ${n === 1 ? word : many}`;
  const byName = (a, b) => { const x = upper(a), y = upper(b); return x < y ? -1 : x > y ? 1 : 0; };
  const day = (stamp) => `${MONTHS[Number(stamp.slice(5, 7)) - 1]} ${Number(stamp.slice(8, 10))}, ${stamp.slice(0, 4)}`;
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // An award's own copies: a looted line too late to join its win or hand-out settles that award's copies, which count
  // there, not again. Raids merged before that was worked out have no settles.
  const own = (award) => award.count - (award.settles ?? 0);
  // As the Loot view's ignored items and "Who has this?": * matches any text, and partial matches part of a name.
  function pattern(text, partial) {
    const body = escape(text).replace(/\\\*/g, '.*');
    return new RegExp(partial && !text.includes('*') ? body : `^${body}$`, 'i');
  }

  // "Minor", "Lesser", …: the spell runes' names without the words they all end with.
  function shortNames(names) {
    if (names.length < 2) return names;
    const words = names.map((n) => n.split(' '));
    const end = (w, i) => w[w.length - 1 - i];
    let common = 0;
    while (words.every((w) => w.length > common + 1 && end(w, common) === end(words[0], common))) common++;
    return words.map((w) => w.slice(0, w.length - common).join(' '));
  }

  // The need limit and ignored items set on a raid's Loot view in this browser (loot.js): needs used leave the ignored
  // items out, as there.
  function readerSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem('forge.loot') ?? '{}') ?? {};
      return {
        needLimit: Number.isInteger(saved.needLimit) && saved.needLimit > 0 ? saved.needLimit : 0,
        ignore: Array.isArray(saved.ignore) ? saved.ignore.filter((i) => typeof i === 'string' && i.trim()).map((i) => i.trim()) : []
      };
    } catch {
      return { needLimit: 0, ignore: [] };
    }
  }

  // ---------- What to show, kept in the address ----------

  const DATE = /^\d{4}-\d\d-\d\d$/;

  // from is null when the address doesn't say (the month up to the newest raid), '' for no limit.
  function readAddress() {
    const p = new URLSearchParams(location.hash.slice(1));
    const date = (key) => DATE.test(p.get(key) ?? '') ? p.get(key) : '';
    return { from: p.has('from') ? date('from') : null, to: date('to'), item: (p.get('item') ?? '').trim(),
      person: (p.get('person') ?? '').trim() };
  }

  function address(f) {
    const p = new URLSearchParams();
    p.set('from', f.from);
    if (f.to) p.set('to', f.to);
    if (f.item) p.set('item', f.item);
    if (f.person) p.set('person', f.person);
    return `#${p}`;
  }

  function defaultFrom(list) {
    const newest = list.map((r) => r.start?.slice(0, 10)).filter(Boolean).sort().at(-1);
    if (!newest) return '';
    const date = new Date(`${newest}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - DAYS);
    return date.toISOString().slice(0, 10);
  }

  // ---------- Reading the raids ----------

  const state = { list: null, asked: 0, typing: 0 };
  const cache = new Map();   // raid id -> what was read (a promise)

  function read(raid) {
    if (!cache.has(raid.id)) {
      const reading = load(raid);
      cache.set(raid.id, reading);
      // A raid that couldn't be read is tried again next time.
      reading.then((got) => { if (got.state === 'failed' && cache.get(raid.id) === reading) cache.delete(raid.id); });
    }
    return cache.get(raid.id);
  }

  // state: ok; old (merged before spell runes, keys and items never looted were picked out); noloot (merged before loot
  // was kept); waiting (no logs yet); unmerged; failed. classes: the raid's classes.json, null when merged before it was
  // kept (or it couldn't be read: classesFailed).
  async function load(raid) {
    if (raid.status === 'empty') return { state: 'waiting' };
    let view;
    try {
      view = await api('GET', `raids/${encodeURIComponent(raid.id)}`);
    } catch (error) {
      return { state: 'failed', error: error.message };
    }
    const base = view.results?.base;
    if (!base) return { state: 'unmerged', failed: view.status === 'failed' };
    const get = async (name) => {
      let response;
      try {
        response = await fetch(base + name, { credentials: 'omit' });
      } catch {
        throw new Error("Couldn't reach the raid storage. Check your connection and try again.");
      }
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`The raid storage answered ${response.status}.`);
      return response.json();
    };
    try {
      const [loot, manifest] = await Promise.all([get('loot.json'), get('manifest.json').catch(() => null)]);
      const roster = Array.isArray(manifest?.roster) ? manifest.roster.filter((n) => typeof n === 'string' && n) : null;
      if (!loot) return { state: 'noloot', roster };
      let classes = null, classesFailed = false;
      if (manifest?.classes) {
        classes = await get('classes.json').catch(() => null);
        if (!classes || typeof classes !== 'object' || !Array.isArray(classes.spells)) [classes, classesFailed] = [null, true];
      }
      return { state: loot.kinds ? 'ok' : 'old', loot, roster, classes, classesFailed };
    } catch (error) {
      return { state: 'failed', error: error.message };
    }
  }

  async function readAll(raids, progress) {
    const found = new Array(raids.length);
    let next = 0, done = 0;
    const reader = async () => {
      while (next < raids.length) {
        const i = next++;
        found[i] = await read(raids[i]);
        progress(++done);
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, raids.length) }, reader));
    return found;
  }

  // ---------- Adding it up ----------

  // entries: [{ raid, got }], newest raid first. Each raid uses its own spell rune and key lists (Core/LootKinds.cs as it
  // was when merged); a raid merged before those were kept uses the newest raid's.
  function tally(entries, settings) {
    const newest = entries.find((e) => e.got.loot?.kinds)?.got.loot.kinds ?? null;
    const runeNames = [];
    for (const { got } of entries) {
      for (const name of got.loot?.kinds?.spellRunes ?? []) if (!runeNames.some((n) => upper(n) === upper(name))) runeNames.push(name);
    }
    const kindsOf = (loot) => {
      const kinds = loot.kinds ?? newest;
      const runes = new Set((kinds?.spellRunes ?? []).map(upper));
      const keys = new Set((kinds?.keys ?? []).map(upper));
      const suffix = upper(kinds?.keySuffix ?? '');
      return { isRune: (item) => runes.has(upper(item)),
        isKey: (item) => keys.has(upper(item)) || (suffix.length > 0 && upper(item).endsWith(suffix)) };
    };
    const ignores = settings.ignore.map((p) => pattern(p, false));
    const ignored = (item) => ignores.some((p) => p.test(item));

    const people = new Map();   // upper name -> what they got
    const person = (name) => {
      const key = upper(name);
      if (!people.has(key)) people.set(key, { name, raids: new Set(), needs: 0, needsBy: [], over: 0, runes: new Map(), keys: new Map(), never: 0 });
      return people.get(key);
    };
    const items = new Map();    // upper item -> who has it
    const never = [];
    for (const { raid, got } of entries) {
      for (const name of got.roster ?? []) person(name).raids.add(raid.id);
      const loot = got.loot;
      if (!loot) continue;
      const kinds = kindsOf(loot);
      const needs = new Map();
      for (const group of loot.groups ?? []) {
        const wanted = group.place === 'Chest' || group.place === 'Boss';
        for (const a of group.items ?? []) {
          if (a.method === 'Unclaimed' || !a.player) continue;
          const p = person(a.player);
          p.raids.add(raid.id);
          const n = own(a);
          if (n <= 0) continue;
          const rune = kinds.isRune(a.item), key = !rune && kinds.isKey(a.item);
          if (wanted && a.method === 'Need' && !rune && !ignored(a.item)) needs.set(p, (needs.get(p) ?? 0) + 1);
          if (!items.has(upper(a.item))) items.set(upper(a.item), { item: a.item, rune, key, holders: new Map() });
          const item = items.get(upper(a.item));
          item.rune ||= rune;
          item.key ||= key;
          if (!item.holders.has(upper(a.player))) item.holders.set(upper(a.player), { person: p, count: 0, never: 0, raids: new Set() });
          const holder = item.holders.get(upper(a.player));
          holder.count += n;
          holder.never += a.neverLooted ?? 0;
          holder.raids.add(raid);
          if (rune || key) {
            const mine = rune ? p.runes : p.keys;
            const entry = mine.get(upper(a.item)) ?? { item: a.item, count: 0 };
            entry.count += n;
            mine.set(upper(a.item), entry);
          }
        }
      }
      for (const [p, n] of needs) {
        p.needs += n;
        p.needsBy.push({ raid, n });
        if (settings.needLimit > 0 && n > settings.needLimit) p.over++;
      }
      for (const n of window.ForgeRaidsUi.unlootedAwards(loot, kinds.isRune, kinds.isKey) ?? []) {
        never.push({ raid, ...n });
        person(n.player).never += n.count;
      }
    }
    return { runeNames, newest, people, items, never };
  }

  // ---------- Drawing ----------

  function metric(label, value) {
    return el('div', { class: 'metric' }, el('div', { class: 'label' }, label), el('div', { class: 'value' }, value));
  }

  const pill = (method) => el('span', { class: `pill ${method.toLowerCase()}` }, METHODS[method] ?? method);
  const raidLink = (raid) => el('a', { href: `raid.html#${encodeURIComponent(raid.id)}` }, raid.title || 'Untitled raid');
  const shortDay = (raid) => `${MONTHS[Number(raid.start.slice(5, 7)) - 1]} ${Number(raid.start.slice(8, 10))}`;
  const none = (text = '0') => el('span', { class: 'muted' }, text);

  function section(id, title, side, ...children) {
    return el('section', { class: 'card lr-section', id },
      el('h2', {}, title, side ? el('span', { class: 'muted' }, ` · ${side}`) : null), ...children);
  }

  // Everyone who used a need, got a spell rune or a key, or left something unlooted.
  function peopleCard(t, filters, show, settings) {
    const names = shortNames(t.runeNames);
    const matched = [...t.people.values()].filter((p) => show(p.name));
    const listed = matched.filter((p) => p.needs || p.runes.size || p.keys.size || p.never).sort((a, b) => byName(a.name, b.name));
    const others = matched.length - listed.length;
    const left = settings.ignore.length ? `spell runes and the ${plural(settings.ignore.length, 'item')} on your ignored list left out`
      : 'spell runes left out';
    const keysOf = (p) => [...p.keys.values()].sort((a, b) => byName(a.item, b.item));
    let empty = null;
    if (!listed.length) {
      empty = filters.person && !matched.length ? `No one in these raids matches "${filters.person}".`
        : !t.people.size ? 'None of these raids has loot to show yet.'
          : 'No one here used a need, got a spell rune or key, or left anything unlooted.';
    }
    return section('lr-people', 'Per person', listed.length ? plural(listed.length, 'raider') : '',
      el('p', { class: 'hint' }, `Needs used: need rolls won on chest and boss loot, ${left}. Spell runes and keys count ` +
        'each copy.' + (others > 0 ? ` ${plural(others, 'other raider was', 'other raiders were')} in these raids with none of these.` : '') +
        (filters.item ? ' The item search doesn\'t change this table.' : '')),
      empty ? el('p', { class: 'notice' }, empty) : el('div', { class: 'scroll' }, el('table', { class: 'grid lr-table', id: 'lr-people-table' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Person'),
          el('th', { class: 'num', title: 'Raids read that they were in' }, 'Raids'),
          el('th', { class: 'num', title: `Need rolls won on chest and boss loot, ${left}` }, 'Needs used'),
          names.map((n, i) => el('th', { class: 'num', title: t.runeNames[i] }, n)),
          el('th', {}, 'Keys'),
          el('th', { class: 'num', title: NEVER }, 'Never looted'))),
        el('tbody', {}, listed.map((p) => el('tr', { 'data-person': p.name, 'data-raids': String(p.raids.size),
          'data-needs': String(p.needs), 'data-runes': t.runeNames.map((r) => p.runes.get(upper(r))?.count ?? 0).join(','),
          'data-keys': keysOf(p).map((k) => `${k.item}:${k.count}`).join(','), 'data-never': String(p.never) },
          el('td', { class: 'person' }, p.name),
          el('td', { class: 'num' }, count(p.raids.size)),
          el('td', { class: 'num', title: p.needsBy.length ? p.needsBy.map(({ raid, n }) => `${shortDay(raid)}: ${n}`).join(' · ') : null },
            p.needs ? count(p.needs) : none(),
            p.over ? el('div', { class: 'unlooted', title: `More than ${plural(settings.needLimit, 'need roll')} in a raid, the limit set on the Loot view` },
              `over the limit in ${plural(p.over, 'raid')}`) : null),
          t.runeNames.map((r) => {
            const n = p.runes.get(upper(r))?.count ?? 0;
            return el('td', { class: 'num' }, n ? count(n) : none());
          }),
          el('td', {}, p.keys.size ? el('div', { class: 'runes' }, keysOf(p).map((k) =>
            el('span', { class: 'lr-chip key' }, k.count > 1 ? `${k.item} ×${k.count}` : k.item))) : none('—')),
          el('td', { class: p.never ? 'num unlooted' : 'num', title: p.never ? NEVER : null }, p.never ? count(p.never) : none())))))));
  }

  // Each spell rune and key, or each item matching the search: who has it, and who of the people in these raids doesn't.
  function itemsCard(t, filters, show) {
    let list;
    if (filters.item) {
      const match = pattern(filters.item, true);
      list = [...t.items.values()].filter((x) => match.test(x.item)).sort((a, b) => byName(a.item, b.item));
    } else {
      const order = (x) => x.rune ? t.runeNames.findIndex((n) => upper(n) === upper(x.item)) : t.runeNames.length;
      list = [...t.items.values()].filter((x) => x.rune || x.key).sort((a, b) => order(a) - order(b) || byName(a.item, b.item));
    }
    const total = list.length;
    list = list.slice(0, MAX_ITEMS);
    const people = [...t.people.values()].filter((p) => show(p.name)).sort((a, b) => byName(a.name, b.name));
    const blocks = list.map((x) => {
      const has = [...x.holders.values()].filter((h) => show(h.person.name)).sort((a, b) => byName(a.person.name, b.person.name));
      const have = new Set(has.map((h) => upper(h.person.name)));
      const missing = people.filter((p) => !have.has(upper(p.name)));
      const copies = has.reduce((n, h) => n + h.count, 0);
      return el('div', { class: 'lr-item', 'data-item': x.item,
        'data-has': has.map((h) => `${h.person.name}:${h.count}${h.never ? `:${h.never}` : ''}`).join(','),
        'data-missing': missing.map((p) => p.name).join(',') },
        el('div', { class: 'lr-item-head' },
          x.rune ? el('span', { class: 'place rune' }, 'Spell rune') : x.key ? el('span', { class: 'place key' }, 'Key') : null,
          el('span', { class: 'title' }, x.item),
          el('span', { class: 'side' }, `${count(has.length)} ${has.length === 1 ? 'has it' : 'have it'}` +
            `${copies > has.length ? ` (${plural(copies, 'copy', 'copies')})` : ''} · ${count(missing.length)} ` +
            `${missing.length === 1 ? "doesn't" : "don't"}`)),
        el('div', { class: 'lr-item-body' },
          el('div', {}, el('h3', {}, 'Has it'), has.length ? el('ul', { class: 'lr-list has' }, has.map((h) =>
            el('li', { title: [...h.raids].map(shortDay).join(', ') }, h.person.name,
              h.count > 1 ? el('span', { class: 'muted' }, ` ×${h.count}`) : null,
              h.never ? el('span', { class: 'unlooted', title: NEVER }, h.never === h.count ? ' · never looted' : ` · ${count(h.never)} never looted`) : null)))
            : el('p', { class: 'hint' }, filters.person ? 'No one of them.' : 'No one.')),
          el('div', {}, el('h3', {}, "Doesn't have it"), missing.length
            ? el('ul', { class: 'lr-list missing' }, missing.map((p) => el('li', {}, p.name)))
            : el('p', { class: 'hint' }, filters.person ? 'Everyone of them has one.' : 'Everyone in these raids has one.'))));
    });
    const intro = filters.item ? `Items matching "${filters.item}" that went to someone in these raids.`
      : 'The spell runes and keys that went to someone in these raids; search for an item above to see any other.';
    return section('lr-items', 'Per item', total ? plural(total, 'item') : '',
      el('p', { class: 'hint' }, `${intro} Who doesn't have it is everyone else seen in these raids.`),
      blocks.length ? blocks : el('p', { class: 'notice' }, filters.item
        ? `Nothing matching "${filters.item}" went to anyone in these raids.` : 'No spell runes or keys went to anyone in these raids.'),
      total > MAX_ITEMS ? el('p', { class: 'hint' }, `And ${plural(total - MAX_ITEMS, 'more item')}: type more of the name to see them.`) : null);
  }

  function neverCard(t, filters, show) {
    const match = filters.item ? pattern(filters.item, true) : null;
    const list = t.never.filter((n) => show(n.player) && (!match || match.test(n.item)))
      .sort((a, b) => b.raid.start.localeCompare(a.raid.start) || a.time.localeCompare(b.time));
    const copies = list.reduce((n, x) => n + x.count, 0);
    return section('lr-never', 'Handed out or won but never looted', copies ? plural(copies, 'item') : '',
      el('p', { class: 'hint' }, 'No log saw them loot these afterwards in that raid. Ordinary trash is left out. Times ' +
        'are on the raid\'s own clock, as its Loot view shows them.'),
      list.length ? el('div', { class: 'scroll' }, el('table', { class: 'grid lr-table', id: 'lr-never-table' },
        el('thead', {}, el('tr', {}, ['When', 'Raid', 'Person', 'Item', 'How', 'From'].map((h) => el('th', {}, h)))),
        el('tbody', {}, list.map((n) => el('tr', { 'data-raid': n.raid.id, 'data-person': n.player, 'data-item': n.item,
          'data-count': String(n.count) },
          el('td', { class: 'num' }, when(n.time)),
          el('td', {}, raidLink(n.raid)),
          el('td', { class: 'person' }, n.player),
          el('td', {}, n.item, n.count > 1 ? el('span', { class: 'muted' }, ` ×${n.count}`) : null),
          el('td', {}, pill(n.method)),
          el('td', {}, n.source || none('not seen')))))))
        : el('p', { class: 'notice' }, 'No missing pickups to check.'));
  }

  // ---------- Spell runes each class can use ----------

  const QUESTS = 'https://everquest.allakhazam.com/db/quest.html?quest=';
  const family = (name) => name.replace(/ Rk\.\s*[IVX]+\s*$/, '');

  // The spell runes' reward lines (Core/LootKinds.cs RuneRewards) from the newest raid that has them, with its runes.
  function rewardsOf(entries) {
    const kinds = entries.find((e) => e.got.loot?.kinds?.runeRewards?.lines && e.got.loot.kinds.spellRunes?.length)?.got.loot.kinds;
    return kinds ? { runes: kinds.spellRunes, levels: kinds.runeRewards.levels ?? [], quests: kinds.runeRewards.quests ?? [],
      lines: kinds.runeRewards.lines } : null;
  }

  // A raid's classes.json by upper name: each raider's class as the raid server told it (raiders: from a raid dump, else
  // inferred as the raid's page does), and the class spells each cast with the classes they name ({ name, codes }), to put
  // several raids together. A raid merged before the server told classes (old) keeps the raid dumps' classes and the
  // spells' names alone, which take the spell catalog.
  function classIndex(got) {
    if (!got.classIndex) {
      const c = got.classes;
      const told = !!c.raiders && typeof c.raiders === 'object' && Array.isArray(c.evidence);
      const spells = (list) => (Array.isArray(list) ? list : []).filter((i) => typeof c.spells[i] === 'string' && c.spells[i])
        .map((i) => told ? { name: c.spells[i], codes: c.evidence[i] } : c.spells[i]);
      got.classIndex = {
        old: !told,
        raiders: new Map(told ? Object.entries(c.raiders).map(([n, r]) => [upper(n), window.ForgeClasses.told(r)]).filter(([, g]) => g) : []),
        dumps: new Map(Object.entries(c.dumps ?? {}).filter(([, v]) => typeof v === 'string').map(([n, v]) => [upper(n), v])),
        used: new Map(Object.entries(c.used ?? {}).map(([n, list]) => [upper(n), spells(list)]))
      };
    }
    return got.classIndex;
  }

  // One person's class over the raids read, as the raid page tells it (classes.js): each raid's raid dump, else the spells
  // they cast there; if no raid tells it alone, the spells they cast in all of them together. A character's class can
  // change between raids (Personas), so raids that disagree leave it unclear. The raid server tells each raid's; only a
  // raid merged before it did needs the spell catalog, asked for those who got a spell rune (runed) alone. { guess, raids,
  // dumped, together } for one class, { unclear: [[class, raids], …] }, or { unknown: 'old' | 'early' | 'spells' }.
  async function classOver(p, entries, runed) {
    const read = entries.filter((e) => e.got.classes && p.raids.has(e.raid.id));
    if (!read.length || !window.ForgeClasses?.stored) return { unknown: 'old' };
    const key = upper(p.name);
    const usable = read.filter(({ got }) => runed || !classIndex(got).old);
    if (!usable.length) return { unknown: 'early' };
    const each = await Promise.all(usable.map(async ({ got }) => {
      const index = classIndex(got);
      const spells = index.used.get(key) ?? [];
      return { spells, guess: index.old ? await window.ForgeClasses.stored(index.dumps.get(key), spells) : index.raiders.get(key) ?? null };
    }));
    const by = new Map();
    for (const x of each.filter((e) => e.guess)) by.set(x.guess.name, [...(by.get(x.guess.name) ?? []), x.guess]);
    if (by.size > 1) return { unclear: [...by].map(([name, list]) => [name, list.length]).sort((a, b) => b[1] - a[1] || byName(a[0], b[0])) };
    if (by.size === 1) {
      const [list] = by.values();
      return { guess: list[0], raids: list.length, dumped: list.filter((g) => g.dump).length, together: false };
    }
    const seen = new Set();
    const familyOf = (s) => upper(family(typeof s === 'string' ? s : s.name));
    const all = each.flatMap((x) => x.spells).filter((s) => !seen.has(familyOf(s)) && seen.add(familyOf(s)));
    const together = usable.length > 1 ? await window.ForgeClasses.stored(null, all) : null;
    return together ? { guess: together, raids: usable.length, dumped: 0, together: true } : { unknown: 'spells' };
  }

  function classTitle(c, p) {
    if (c.unknown === 'old') return `${p.name}'s raids here were merged before classes were kept`;
    if (c.unknown === 'early') return `${p.name}'s raids here were merged before the raid server worked out classes, and ` +
      'they got no spell runes in them, so their class wasn\'t looked up';
    if (c.unknown) return `No raid dump names ${p.name}, and the spells they cast don't point to one class`;
    if (c.unclear) return `The raids disagree (a character's class can change between raids): ` +
      c.unclear.map(([name, n]) => `${name} in ${plural(n, 'raid')}`).join(', ');
    const g = c.guess;
    if (c.dumped === c.raids) return `${g.name}, from raid dump${c.raids > 1 ? ` in ${plural(c.raids, 'raid')}` : ''}`;
    if (c.together) return `${g.name}, inferred: ${g.votes} of the ${plural(g.of, 'class spell')} they cast over ` +
      `${plural(c.raids, 'raid')} are ${g.name} spells`;
    return `${g.name}, ${c.dumped ? `from raid dump in ${plural(c.dumped, 'raid')}, else ` : ''}inferred from the spells they ` +
      `cast${c.raids > 1 ? ` in ${plural(c.raids - c.dumped, 'raid')}` : ''}`;
  }

  function runeClass(c) {
    if (c.unknown) return el('td', { class: 'lr-class none' }, 'Class unknown');
    if (c.unclear) return el('td', { class: 'lr-class none' }, 'Class unclear');
    return el('td', { class: 'lr-class' }, c.guess.name, el('div', { class: 'muted' },
      c.dumped === c.raids ? 'from raid dump' : c.dumped ? 'from raid dump, else inferred' : 'inferred'));
  }

  // One level's cell: how many they can still use, from what they got here.
  function runeLeft(got, can, className, rune) {
    if (can === undefined) return el('td', { class: 'num', title: `${count(got)} ${rune} in these raids` }, got ? `got ${count(got)}` : none());
    if (got > can) {
      return el('td', { class: 'num lr-left over', title: `${count(got)} ${rune} in these raids; ${an(className)} has ` +
        `${plural(can, 'reward line')} for them` }, el('div', {}, 'none left'),
        el('div', { class: 'unlooted' }, `got ${count(got)}, more than ${an(className)} can use`));
    }
    const left = can - got;
    return el('td', { class: `num lr-left${left ? '' : ' done'}`, title: `${count(got)} ${rune} in these raids; ${an(className)} ` +
      `has ${plural(can, 'reward line')} for them, so at most ${count(left)} more can be used` },
      el('div', {}, left ? `${count(left)} left` : 'none left'), el('div', { class: 'muted' }, `got ${count(got)} of ${count(can)}`));
  }

  // Each person's spell runes beside the reward lines of their class: worked out once the spell catalog is read, so the
  // section is drawn with a placeholder, then filled in (data-state: working, then ready).
  function runesCard(t, entries, show, asked) {
    const table = rewardsOf(entries);
    const read = entries.filter((e) => e.got.loot);
    const title = 'Spell runes by class';
    const ready = (box) => { box.dataset.state = 'ready'; return box; };
    if (!read.length) return null;
    if (!table) {
      return ready(section('lr-runes', title, '', el('p', { class: 'notice', id: 'lr-runes-old' },
        `${read.length === 1 ? 'This raid was' : 'These raids were'} merged before the spell runes each class can use were ` +
        'kept. Whoever has a raid\'s edit link can press Merge again on its page to add them.')));
    }
    const names = shortNames(table.runes);
    const links = names.map((n, i) => [n, table.quests[i]]).filter(([, q]) => Number.isInteger(q));
    const hint = el('p', { class: 'hint' }, 'Spensur in The Grounds trades one spell rune for one reward line of the raider\'s ' +
      `class at the rune's spell level (${names.map((n, i) => `${n} ${table.levels[i] ?? ''}`.trim()).join(', ')}): their pick ` +
      'of their class\'s rank 3 spells of that level, some lines giving two spells together. So a class can use as many ' +
      'runes of a level as it has reward lines there. ', el('b', {}, 'Only the runes from the raids picked here are counted: '),
      'runes they got before these raids, or in raids not shared here, aren\'t known, so "left" is the most they could still ' +
      'use. Classes are from raid dumps, else inferred from the spells they cast.');
    const source = el('p', { class: 'hint lr-source' }, 'Reward lines per class: Allakhazam\'s Spensur quests (',
      links.flatMap(([n, q], i) => [i ? ', ' : '', el('a', { href: `${QUESTS}${q}`, rel: 'noopener noreferrer', target: '_blank' }, n)]),
      '), Daybreak Game Company\'s game data.');
    const old = read.filter((e) => !e.got.classes && !e.got.classesFailed).length;
    const early = read.filter((e) => e.got.classes && classIndex(e.got).old).length;
    const failed = read.filter((e) => e.got.classesFailed).length;
    const notes = [
      old ? el('p', { class: 'notice warn', id: 'lr-runes-old' }, old === read.length
        ? `${read.length === 1 ? 'This raid was' : 'These raids were'} merged before classes were kept, so no one's class is ` +
          'known here. Whoever has a raid\'s edit link can press Merge again on its page to add them.'
        : `${count(old)} of these ${plural(read.length, 'raid')} ${old === 1 ? 'was' : 'were'} merged before classes were ` +
          'kept, so their raiders\' classes come from the other raids only. Whoever has a raid\'s edit link can press Merge ' +
          'again on its page to add them.') : null,
      early ? el('p', { class: 'notice', id: 'lr-runes-early' }, `${early === read.length ? early === 1 ? 'This raid was'
        : 'These raids were' : `${count(early)} of these ${plural(read.length, 'raid')} ${early === 1 ? 'was' : 'were'}`} ` +
        `merged before the raid server worked out classes. For ${early === 1 ? 'it' : 'them'}, only raiders who got a spell ` +
        'rune have their class worked out here, which takes a little longer. Whoever has a raid\'s edit link can press Merge ' +
        'again on its page to bring it up to date.') : null,
      failed ? el('p', { class: 'notice warn' }, `The classes of ${plural(failed, 'raid')} couldn't be read; press Show to try again.`)
        : null];
    const box = section('lr-runes', title, '', hint, source, ...notes.filter(Boolean),
      el('p', { class: 'hint', id: 'lr-runes-working' }, 'Working out classes from raid dumps and the spells cast…'));
    box.dataset.state = 'working';
    const people = [...t.people.values()].filter((p) => show(p.name));
    const runed = (p) => table.runes.some((r) => (p.runes.get(upper(r))?.count ?? 0) > 0);
    Promise.all(people.map((p) => classOver(p, entries, runed(p)).catch(() => ({ unknown: 'spells' })))).then((classes) => {
      if (asked !== state.asked || !box.isConnected) return;
      const rows = people.map((p, i) => ({ p, c: classes[i], name: classes[i].guess?.name ?? null }))
        .sort((a, b) => (a.name === null) - (b.name === null) || byName(a.name ?? '', b.name ?? '') || byName(a.p.name, b.p.name));
      const known = rows.filter((r) => r.name).length;
      box.querySelector('h2').append(el('span', { class: 'muted' }, ` · ${plural(rows.length, 'raider')}`));
      box.querySelector('#lr-runes-working').replaceWith(rows.length ? el('div', { class: 'scroll' },
        el('table', { class: 'grid lr-table lr-runes', id: 'lr-runes-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Person'), el('th', {}, 'Class'),
            names.map((n, i) => el('th', { class: 'num', title: `${table.runes[i]}: level ${table.levels[i]} spells. Left: how many ` +
              'more their class can use, at most' }, n)))),
          el('tbody', {}, rows.map(({ p, c, name }) => {
            const got = table.runes.map((r) => p.runes.get(upper(r))?.count ?? 0);
            const can = name ? table.lines[name] : null;
            return el('tr', { 'data-person': p.name, 'data-class': name ?? (c.unclear ? 'unclear' : 'unknown'),
              'data-got': got.join(','), 'data-can': can ? can.join(',') : '',
              'data-left': can ? got.map((n, i) => Math.max(0, can[i] - n)).join(',') : '' },
              el('td', { class: 'person' }, p.name),
              Object.assign(runeClass(c), { title: classTitle(c, p) }),
              got.map((n, i) => runeLeft(n, can?.[i], name, table.runes[i])));
          }))))
        : el('p', { class: 'notice' }, 'No one here matches the person typed.'));
      if (rows.length && known < rows.length) {
        const unknown = rows.length - known;
        box.querySelector('#lr-runes-table').parentElement.before(el('p', { class: 'hint' }, unknown === 1
          ? '1 raider\'s class isn\'t known for sure, so only what they got is shown: hover the class for why.'
          : `${count(unknown)} raiders' classes aren't known for sure, so only what they got is shown: hover the class for why.`));
      }
      box.dataset.state = 'ready';
    });
    return box;
  }

  const NOTES = {
    old: 'Merged before spell runes, keys and items never looted were picked out. Merge it again to bring it up to date.',
    noloot: 'Merged before loot was kept. Merge it again to see its loot.',
    waiting: 'Waiting for logs.',
    unmerged: 'Not merged yet.'
  };

  function raidsCard(entries) {
    return section('lr-raids', 'Raids read', plural(entries.length, 'raid'),
      el('div', { class: 'scroll' }, el('table', { class: 'grid lr-table lr-raids', id: 'lr-raids-table' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Raid'), el('th', {}, 'When'),
          el('th', { class: 'num', title: 'Items that went to someone, counting each copy' }, 'Items'), el('th', {}, 'Note'))),
        el('tbody', {}, entries.map(({ raid, got }) => {
          const copies = (got.loot?.groups ?? []).flatMap((g) => g.items ?? []).filter((a) => a.method !== 'Unclaimed' && a.player)
            .reduce((n, a) => n + own(a), 0);
          const note = got.state === 'failed' ? `Couldn't read its loot: ${got.error}`
            : got.state === 'unmerged' && got.failed ? "Couldn't merge its logs." : NOTES[got.state] ?? '';
          return el('tr', { class: got.state === 'ok' ? null : got.state === 'failed' ? 'failed' : 'old', 'data-raid': raid.id,
            'data-state': got.state },
            el('td', { class: 'title' }, raidLink(raid)),
            el('td', { class: 'num', title: spanTitle(raid.start, raid.end, raid.utcOffset, raid.reference) },
              span(raid.start, raid.end, raid.utcOffset)),
            el('td', { class: 'num' }, got.loot ? count(copies) : none('—')),
            el('td', { class: 'note' }, note || none('Read'),
              got.state === 'ok' && !got.roster ? ' Who was there is known only from its loot.' : null));
        })))));
  }

  // The friendly word on raids merged before spell runes, keys and items never looted were picked out.
  function oldNote(entries, t) {
    const old = entries.filter((e) => e.got.state === 'old').length;
    if (!old) return null;
    const again = 'Whoever has a raid\'s edit link can press Merge again on its page to bring it up to date.';
    if (!t.newest) {
      return el('p', { class: 'notice warn', id: 'lr-old' }, `${old === 1 ? 'This raid was' : `These ${count(old)} raids were`} ` +
        `merged before spell runes, keys and items never looted were picked out, so only ${old === 1 ? 'its' : 'their'} ` +
        `needs are shown, and those still count spell runes. ${again}`);
    }
    return el('p', { class: 'notice warn', id: 'lr-old' }, `${count(old)} of these ${plural(entries.filter((e) => e.got.loot).length, 'raid')} ` +
      `${old === 1 ? 'was' : 'were'} merged before spell runes, keys and items never looted were picked out: their spell ` +
      `runes and keys are found with the newer raids' lists, but no one knows what in them was never looted. ${again}`);
  }

  // ---------- The page ----------

  function status(text, tone) {
    const box = $('lr-status');
    box.textContent = text;
    box.dataset.state = tone;
    box.className = tone === 'error' ? 'notice error' : tone === 'partial' ? 'notice warn' : 'hint';
  }

  // Puts what is shown in the boxes, leaving alone one being typed in that already says it.
  function fill(filters) {
    const put = (id, value) => { if ($(id).value.trim() !== value) $(id).value = value; };
    put('lr-from', filters.from);
    put('lr-to', filters.to);
    put('lr-item', filters.item);
    put('lr-person', filters.person);
  }

  async function show() {
    const asked = ++state.asked;
    const filters = readAddress();
    const results = $('lr-results');
    const done = (text, tone) => {
      status(text, tone);
      results.dataset.hash = location.hash;
    };
    if (!state.list) {
      status('Loading the raids…', 'loading');
      try {
        const list = (await api('GET', 'raids')).raids ?? [];
        state.list ??= list;
      } catch (error) {
        if (asked === state.asked) done(error.message, 'error');
        return;
      }
    }
    if (asked !== state.asked) return;
    if (filters.from === null) filters.from = defaultFrom(state.list);
    if (filters.from && filters.to && filters.from > filters.to) [filters.from, filters.to] = [filters.to, filters.from];
    fill(filters);
    const picked = state.list.filter((r) => r.start && (!filters.from || r.start.slice(0, 10) >= filters.from) &&
      (!filters.to || r.start.slice(0, 10) <= filters.to)).sort((a, b) => b.start.localeCompare(a.start));
    const range = filters.from && filters.to ? `from ${day(filters.from)} to ${day(filters.to)}`
      : filters.from ? `from ${day(filters.from)} on` : filters.to ? `up to ${day(filters.to)}` : 'at any time';
    if (!picked.length) {
      results.replaceChildren();
      done(state.list.length ? `No shared raids started ${range}. Pick other dates.` : 'No raids are shared yet.', 'ready');
      return;
    }
    status(`Reading the loot of ${plural(picked.length, 'raid')}…`, 'loading');
    const found = await readAll(picked, (n) => {
      if (asked === state.asked) status(`Reading the loot of ${plural(picked.length, 'raid')}… ${count(n)} read`, 'loading');
    });
    if (asked !== state.asked) return;
    const entries = picked.map((raid, i) => ({ raid, got: found[i] }));
    const settings = readerSettings();
    const t = tally(entries, settings);
    const terms = filters.person.split(',').map((s) => s.trim()).filter(Boolean).map((s) => pattern(s, true));
    const shown = (name) => !terms.length || terms.some((p) => p.test(name));
    const people = [...t.people.values()];
    const copies = (kind) => people.reduce((n, p) => n + [...p[kind].values()].reduce((m, x) => m + x.count, 0), 0);
    const failed = entries.filter((e) => e.got.state === 'failed').length;
    results.replaceChildren(...[
      el('div', { class: 'cards', id: 'lr-cards', title: 'For every raid picked, whatever the item and person' },
        metric('Raids read', count(entries.filter((e) => e.got.loot).length)),
        metric('Raiders seen', count(people.length)),
        metric('Spell runes', count(copies('runes'))),
        metric('Keys', count(copies('keys'))),
        metric('Never looted', count(t.never.reduce((n, x) => n + x.count, 0)))),
      oldNote(entries, t),
      peopleCard(t, filters, shown, settings),
      runesCard(t, entries, shown, asked),
      itemsCard(t, filters, shown),
      neverCard(t, filters, shown),
      raidsCard(entries)].filter(Boolean));
    const more = state.list.length >= LISTED ? ` Only the newest ${count(LISTED)} shared raids can be read here.` : '';
    done(`${plural(picked.length, 'shared raid')} started ${range}.` +
      (failed ? ` ${plural(failed, "raid couldn't", "raids couldn't")} be read; see Raids read below, or press Show to try again.` : '') + more,
      failed ? 'partial' : 'ready');
  }

  // Shows what the boxes say. While typing, the address is replaced rather than added to the browser's history.
  function apply(typing) {
    clearTimeout(state.typing);
    const hash = address({ from: $('lr-from').value, to: $('lr-to').value, item: $('lr-item').value.trim(),
      person: $('lr-person').value.trim() });
    if (location.hash === hash) show();
    else if (typing) {
      history.replaceState(null, '', hash);
      show();
    } else location.hash = hash;
  }

  $('lr-filters').addEventListener('submit', (event) => { event.preventDefault(); apply(false); });
  for (const id of ['lr-from', 'lr-to']) $(id).addEventListener('change', () => apply(false));
  for (const id of ['lr-item', 'lr-person']) {
    $(id).addEventListener('input', () => {
      clearTimeout(state.typing);
      state.typing = setTimeout(() => apply(true), 400);
    });
  }
  $('lr-clear').addEventListener('click', () => {
    $('lr-item').value = '';
    $('lr-person').value = '';
    apply(false);
  });
  window.addEventListener('hashchange', show);
  show();
})();
