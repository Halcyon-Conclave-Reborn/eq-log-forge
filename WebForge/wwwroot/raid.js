// EQ Log Forge: raid.html, one shared raid. Shows who sent which clip, takes new ones, lets the creator (with the edit
// link) change the raid, and draws the merged results with the merge page's own timeline.js, encounters.js, fights.js and
// loot.js.
// Here those views read the JSON the server stored after merging (Server/Builder.cs) instead of asking the engine
// worker; engine() below answers their calls from those files.
(function () {
  'use strict';

  const { el, api, store, editLink, span, spanTitle, clock, created, count, size, STATUS, copy } = window.ForgeRaidsUi;
  const $ = (id) => document.getElementById(id);
  const MAX_BYTES = 25 * 1024 * 1024;
  const POLL_MS = 4000;
  const BUSY = new Set(['checking', 'queued', 'building']);

  const [id, hashToken] = decodeURIComponent(location.hash.slice(1)).split('/');
  if (hashToken) {
    store.saveEditToken(id, hashToken);
    // The edit link stays in this browser, not in the address bar where it's easy to share by mistake.
    history.replaceState(null, '', `#${id}`);
  }
  const state = { raid: null, shown: null, summary: '', poll: 0, sending: false };
  const watchers = [];
  const token = () => store.editToken(id);

  const shift = (seconds) => {
    if (!seconds) return '0 s';
    const sign = seconds < 0 ? '−' : '+';
    const s = Math.abs(seconds);
    const parts = [];
    if (s >= 3600) parts.push(`${Math.floor(s / 3600)} h`);
    if (s >= 60) parts.push(`${Math.floor(s / 60) % 60} m`);
    parts.push(`${s % 60} s`);
    return sign + parts.join(' ');
  };

  // ---------- The stored results, in place of the engine ----------

  function engine(base, manifest) {
    const files = new Map();
    const get = (name) => {
      if (!files.has(name)) {
        const file = fetch(base + name, { credentials: 'omit' }).then((r) => {
          if (!r.ok) throw new Error(`The raid's results couldn't be read (${r.status}). Reload the page.`);
          return r.json();
        });
        files.set(name, file);
        // A failed read is asked again next time (the graph tries again when its tab is opened).
        file.catch(() => { if (files.get(name) === file) files.delete(name); });
      }
      return files.get(name);
    };
    return async (command, args = {}) => {
      switch (command) {
        case 'timeline': {
          const fits = manifest.timelines.filter((b) => b <= args.bins);
          return get(`timeline-${fits.length ? Math.max(...fits) : Math.min(...manifest.timelines)}.json`);
        }
        case 'fights':
          return get('fights.json');
        case 'fight': {
          const list = await get('fights.json');
          if (args.start === list.start && args.end === list.end) return get('fight-0.json');
          const fight = list.fights.find((f) => f.start === args.start && f.end === args.end);
          if (fight) return get(`fight-${fight.number}.json`);
          throw new Error('A shared raid page shows the whole raid or one fight at a time. Choose a fight in the list, ' +
            'or merge the clips on the merge page to look at any stretch.');
        }
        case 'encounters':
          // Raids merged before the Encounters view have no encounters.json; the view then stays hidden.
          return get('encounters.json').catch(() => null);
        case 'loot':
          return lootView(await get('loot.json'), JSON.parse(args.settings));
        case 'lootHolders':
          return lootHolders(await get('loot.json'), args.query);
        case 'segments':
          // Raids built before the segment picker have no segments.json; the picker then stays hidden.
          return manifest.segments ? get('segments.json') : null;
        case 'breakdown':
          // Raids built before the breakdowns have no breakdown-N.json; breakdown.js says so.
          return manifest.breakdown ? get(`breakdown-${args.number}.json`) : null;
        case 'events':
          // Raids built before the Events tab have no events-N.json; events.js says so.
          return manifest.events ? get(`events-${args.number}.json`) : null;
        case 'deaths':
          // Raids built before the Deaths tab have no deaths-N.json; their Summary opens the breakdowns' recap instead.
          return manifest.deaths ? get(`deaths-${args.number}.json`) : null;
        case 'graphs':
          // Raids built before the graphs have no graphs-N.json; graphs.js says so.
          return manifest.graphs ? get(`graphs-${args.number}.json`) : null;
        case 'actions':
          // Raids built before the Abilities and Buffs & Debuffs tabs have no actions-N.json; the tabs say so.
          return manifest.actions ? get(`actions-${args.number}.json`) : null;
        default:
          // timelineDetail and whatDiffered need the engine; the views manage without them.
          throw new Error('Not available on a shared raid page.');
      }
    };
  }

  // LootLedger.View (Core/Loot.cs) for the reader's settings. The server stores the view with everything shown and
  // nothing ignored, which still holds every chest, corpse and item, so this only has to leave things out.
  const upper = (text) => text.toUpperCase();
  const byName = (a, b) => { const x = upper(a), y = upper(b); return x < y ? -1 : x > y ? 1 : 0; };
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function pattern(text, partial) {
    const body = escape(text).replace(/\\\*/g, '.*');
    return new RegExp(partial && !text.includes('*') ? body : `^${body}$`, 'i');
  }

  function lootView(all, chosen) {
    const settings = { needLimit: chosen?.needLimit ?? 0, ignore: chosen?.ignore ?? null, everything: chosen?.everything ?? false };
    const patterns = (settings.ignore ?? []).map((p) => p.trim()).filter((p) => p.length > 0).map((p) => pattern(p, false));
    const ignores = (item) => patterns.some((p) => p.test(item));
    const groups = [];
    const ignored = [];
    let hiddenGroups = 0, hiddenItems = 0, ignoredItems = 0, hiddenUnseen = 0;
    for (const group of all.groups) {
      if (!settings.everything && group.place !== 'Chest' && group.place !== 'Boss') {
        hiddenGroups++;
        if (group.place === 'Unknown') hiddenUnseen++;
        hiddenItems += group.items.length;
        continue;
      }
      const items = [];
      for (const award of group.items) {
        if (ignores(award.item)) {
          ignoredItems++;
          if (!settings.everything) continue;
          ignored.push(award.id);
        }
        items.push(award);
      }
      if (items.length + group.randoms.length > 0) groups.push({ ...group, items });
    }
    const skip = new Set(ignored);
    const trashNeeds = all.groups.filter((g) => g.place === 'Corpse').flatMap((g) => g.items
      .filter((a) => a.method === 'Need' && a.player.length > 0)
      .map((a) => ({ id: a.id, time: a.time, item: a.item, count: a.count, player: a.player, source: g.title })))
      .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    const counted = groups.flatMap((g) => g.items.map((award) => ({ award, wanted: g.place === 'Chest' || g.place === 'Boss' })))
      .filter(({ award }) => award.method !== 'Unclaimed' && award.player.length > 0 && !skip.has(award.id));
    const names = new Map();
    for (const name of [...counted.map((x) => x.award.player), ...trashNeeds.map((t) => t.player)]) {
      if (!names.has(upper(name))) names.set(upper(name), name);
    }
    const rows = [...names.entries()].map(([key, player]) => {
      const mine = counted.filter((x) => upper(x.award.player) === key);
      const n = (...methods) => mine.filter((x) => methods.includes(x.award.method)).length;
      const need = mine.filter((x) => x.wanted && x.award.method === 'Need').length;
      return { player, need, greed: n('Greed'), random: n('Random'), handedOut: n('Given', 'Grabbed'), looted: n('Looted'),
        items: mine.reduce((sum, x) => sum + x.award.count, 0), overLimit: settings.needLimit > 0 && need > settings.needLimit,
        trashNeed: trashNeeds.filter((t) => upper(t.player) === key).length };
    }).sort((a, b) => b.need - a.need || b.items - a.items || byName(a.player, b.player));
    return { id: all.id, reference: all.reference, start: all.start, end: all.end, settings, groups, players: rows, ignored,
      hiddenGroups, hiddenItems, ignoredItems, masterLooters: all.masterLooters, trashNeeds,
      hiddenUnseen };
  }

  // LootLedger.Holders for this raid alone.
  function lootHolders(all, query) {
    query = query.trim();
    const holders = [];
    if (query) {
      const match = pattern(query, true);
      const seen = new Set();
      const raid = `${all.start.slice(0, 16)} (${all.reference})`;
      for (const group of all.groups) {
        for (const award of group.items) {
          if (award.method === 'Unclaimed' || !match.test(award.item) || seen.has(award.id)) continue;
          seen.add(award.id);
          holders.push({ item: award.item, player: award.player, count: award.count, method: award.method, time: award.time,
            source: group.title, raid, awardId: award.id, via: null, note: null });
        }
      }
      holders.sort((a, b) => byName(a.item, b.item) || (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    }
    return { query, holders, raids: 1, scanned: null };
  }

  // ---------- The raid ----------

  async function load() {
    clearTimeout(state.poll);
    try {
      const raid = await api('GET', `raids/${encodeURIComponent(id)}`, undefined, token());
      if (token() && !raid.editor) {
        store.forgetEditToken(id);
        error("That edit link isn't right for this raid, so this page is read-only.");
      }
      state.raid = raid;
      render();
      await results();
    } catch (e) {
      error(e.message);
      if (e.status === 404) return;
    }
    if (BUSY.has(state.raid?.status) || state.raid?.uploads.some((u) => u.state === 'checking')) {
      state.poll = setTimeout(load, POLL_MS);
    }
  }

  function error(message) {
    $('raid-error').hidden = !message;
    $('raid-error').textContent = message ?? '';
  }

  function render() {
    const r = state.raid;
    document.title = `${r.title} · EQ Log Forge`;
    $('raid-title').textContent = r.title;
    const results = r.results;
    const when = results ? span(results.start, results.end, results.utcOffset) : r.start ? span(r.start, r.end)
      : `Started ${created(r.created)}`;
    // Shown in the reader's own time when the raid clock's time zone is known; the raid's own times (fights, deaths, loot)
    // stay on its clock, so the line says how far that is from the reader's.
    const own = results ? clock(results.reference, results.utcOffset, results.start) : null;
    $('raid-meta').textContent = [when, r.server, own && Number.isInteger(results.utcOffset) ? `times in the raid on ${own}` : own,
      r.listed ? null : 'Unlisted'].filter(Boolean).join(' · ');
    $('raid-meta').title = (results && spanTitle(results.start, results.end, results.utcOffset, results.reference)) ?? '';
    $('uploads').hidden = false;
    $('raid-status').textContent = statusText(r);
    $('raid-status').className = r.status === 'failed' ? 'notice error' : 'notice';
    $('upload-list').hidden = r.uploads.length === 0;
    $('upload-list').tBodies[0].replaceChildren(...r.uploads.map((u) => el('tr', { class: `upload ${u.state}` },
      el('td', {}, u.name, el('div', { class: 'muted' }, `${u.fileName} · ${size(u.size)}`)),
      el('td', {}, u.characters.join(', ')),
      el('td', { class: 'num' }, u.lines ? count(u.lines) : ''),
      el('td', {}, uploadState(u)),
      el('td', {}, r.editor ? el('button', { type: 'button', class: 'remove', title: `Remove ${u.name}'s clip`,
        'aria-label': `Remove ${u.name}'s clip`, onclick: () => remove(u) }, '×') : null))));
    if (!$('uploader').value) $('uploader').value = store.name();

    $('editor').hidden = !r.editor;
    if (r.editor && document.activeElement?.closest('#edit-form') == null) {
      $('edit-title').value = r.title;
      $('edit-unlisted').checked = !r.listed;
      $('edit-reference').value = r.reference ?? '';
      $('edit-start').value = r.start ?? '';
      $('edit-end').value = r.end ?? '';
    }
    for (const watch of watchers) watch();
  }

  function statusText(r) {
    const ready = r.uploads.filter((u) => u.state === 'ready').length;
    switch (r.status) {
      case 'empty': return 'No logs yet. Add yours below, and share this page with the other raiders.';
      case 'checking': return 'Checking a new clip…';
      case 'queued': return `Waiting to merge ${ready === 1 ? 'the clip' : `${ready} clips`}…`;
      case 'building': return `Merging ${ready === 1 ? 'the clip' : `${ready} clips`}… This can take a minute.`;
      case 'failed': return `${STATUS.failed}: ${r.message ?? 'something went wrong.'}`;
      default: return `Merged ${ready === 1 ? 'one clip' : `${ready} clips`}. Anyone can add theirs below; the raid is merged again each time.`;
    }
  }

  function uploadState(u) {
    switch (u.state) {
      case 'ready': return 'Merged in';
      case 'checking': return 'Checking…';
      case 'rejected': return el('span', { class: 'bad' }, `Not used: ${u.message ?? ''}`);
      default: return u.state;
    }
  }

  // ---------- Results ----------

  function metric(label, value) {
    return el('div', { class: 'metric' }, el('div', { class: 'label' }, label), el('div', { class: 'value' }, value));
  }

  async function results() {
    const base = state.raid.results?.base ?? null;
    if (base === state.shown) return;
    state.shown = base;
    state.roster = null;
    window.ForgeViews?.timeline?.clear();
    window.ForgeViews?.fights?.clear();
    window.ForgeViews?.deaths?.clear();
    window.ForgeViews?.loot?.clear();
    window.ForgeViews?.events?.clear();
    window.ForgeViews?.encounters?.clear();
    window.ForgeViews?.meters?.clear();
    window.ForgeViews?.tabs?.clear();
    window.ForgeViews?.graphs?.clear();
    window.ForgeViews?.abilities?.clear();
    window.ForgeViews?.buffs?.clear();
    $('step-result').hidden = true;
    if (!base) return;
    const read = async (name, json = true) => {
      const response = await fetch(base + name, { credentials: 'omit' });
      if (!response.ok) throw new Error(`The raid's results couldn't be read (${response.status}). Reload the page.`);
      return json ? response.json() : response.text();
    };
    const [manifest, r] = await Promise.all([read('manifest.json'), read('describe.json')]);
    state.summary = r.exportable ? await read('note.txt', false) : '';
    if (base !== state.shown) return;
    state.roster = manifest.roster?.length ? { start: manifest.start, end: manifest.end, characters: manifest.roster } : null;
    const single = r.aligned < 2;
    $('cards').replaceChildren(...(single
      ? [metric('Observer', r.reference), metric('Combat events', count(r.combat))]
      : [metric('Logs lined up', `${r.aligned} / ${r.observers}`), metric('Combat events', count(r.combat)),
        metric(`Not in ${r.reference}'s log`, `+${count(r.recovered)}`), metric('Uncertain matches', count(r.uncertain))]));
    $('result-status').textContent = r.status;
    $('download').hidden = $('copy-summary').hidden = $('next-steps').hidden = !r.exportable;
    if (r.exportable) {
      $('download').href = base + manifest.fileName;
      $('download').setAttribute('download', manifest.fileName);
    }
    $('not-exportable').hidden = r.exportable;
    $('clocks').tBodies[0].replaceChildren(...r.clocks.map((c) => el('tr', {},
      el('td', {}, c.character),
      el('td', { class: 'num' }, c.offset === null ? 'not lined up' : shift(c.offset)),
      el('td', { class: 'num' }, count(c.evidence)),
      el('td', {}, c.reason, c.lean ? el('div', { class: 'lean' }, c.lean) : null))));
    $('zones-box').hidden = r.zones.length === 0;
    $('zones').tBodies[0].replaceChildren(...r.zones.map((z) => el('tr', {},
      el('td', { class: 'num' }, z.time.slice(11)), el('td', {}, z.text), el('td', {}, z.observers.join(', ')))));
    $('summary-box').hidden = !state.summary;
    $('summary-text').value = state.summary;
    $('step-result').hidden = false;
    const call = engine(base, manifest);
    // Tools/web-e2e/raidpages.cjs checks these answers against the engine's.
    window.ForgeRaidResults = call;
    window.ForgeViews?.tabs?.show();
    window.ForgeViews?.timeline?.show(call);
    window.ForgeViews?.encounters?.show(call, r, { suggest: false, storedFights: true });
    window.ForgeViews?.fights?.show(call, r, { differ: false });
    window.ForgeViews?.deaths?.show(call);
    window.ForgeViews?.loot?.show(call);
    window.ForgeViews?.events?.show(call, r);
    window.ForgeViews?.meters?.show(call, r);
    window.ForgeViews?.graphs?.show(call, r);
    window.ForgeViews?.abilities?.show(call, r);
    window.ForgeViews?.buffs?.show(call, r);
  }

  // ---------- Sending a clip ----------

  // Sends a clip to this raid (raid-common.js).
  const upload = (file, options) => window.ForgeRaidsUi.upload(id, file, options);

  // The raid's times on its reference character's clock: the ones its creator set, or those of the merged raid.
  function raidWindow() {
    const r = state.raid;
    if (r?.start && r?.end) return { start: r.start, end: r.end, reference: r.reference || r.results?.reference || null };
    if (r?.results?.start && r.results.end) return { start: r.results.start, end: r.results.end, reference: r.results.reference };
    return null;
  }

  async function send(event) {
    event.preventDefault();
    if (state.sending) return;
    const file = $('clip').files[0];
    const name = $('uploader').value.trim();
    const say = (text) => { $('add-status').textContent = text; };
    if (!file) return say('Choose your clip first.');
    if (!/\.zip$/i.test(file.name)) return say('Send the clip zip (the file ends in .zip).');
    if (file.size > MAX_BYTES) return say('That file is over 25 MB. Send a clip of just the raid instead of a whole log.');
    state.sending = true;
    $('add-button').disabled = true;
    store.saveName(name);
    try {
      say('Starting…');
      await upload(file, { name, fileName: file.name, at: raidWindow()?.start,
        progress: (part) => say(`Sending… ${Math.round(part * 100)}%`), checking: () => say('Checking…') });
      say('Thanks! Your clip is in; the raid is merged again in a moment.');
      $('clip').value = '';
    } catch (e) {
      say(e.message);
    } finally {
      state.sending = false;
      $('add-button').disabled = false;
      load();
    }
  }

  // ---------- Editing ----------

  async function edit(method, path, body) {
    $('edit-error').hidden = true;
    try {
      state.raid = await api(method, path, body, token());
      render();
      clearTimeout(state.poll);
      state.poll = setTimeout(load, 1000);
    } catch (e) {
      $('edit-error').hidden = false;
      $('edit-error').textContent = e.message;
    }
  }

  function askDelete() {
    const clips = (state.raid?.uploads ?? []).filter((u) => u.state !== 'rejected').length;
    $('delete-question').textContent = `Delete "${state.raid?.title ?? 'this raid'}" for everyone? Its ${clips === 1 ? 'clip' : `${clips} clips`}, ` +
      'merged results and master log are removed for good, and its links stop working.';
    $('delete-confirm').hidden = false;
    $('delete-raid').hidden = true;
    $('delete-no').focus();
  }

  function keepRaid() {
    $('delete-confirm').hidden = true;
    $('delete-raid').hidden = false;
  }

  async function deleteRaid() {
    $('edit-error').hidden = true;
    $('delete-yes').disabled = true;
    try {
      await api('DELETE', `raids/${encodeURIComponent(id)}`, undefined, token());
      clearTimeout(state.poll);
      store.forgetEditToken(id);
      location.href = 'raids.html';
    } catch (e) {
      $('edit-error').hidden = false;
      $('edit-error').textContent = e.message;
      $('delete-yes').disabled = false;
    }
  }

  function remove(upload) {
    if (!confirm(`Remove ${upload.name}'s clip (${upload.fileName}) from this raid? The raid is merged again without it.`)) return;
    edit('DELETE', `raids/${encodeURIComponent(id)}/uploads/${encodeURIComponent(upload.id)}`);
  }

  $('add-form').addEventListener('submit', send);
  $('edit-form').addEventListener('submit', (event) => {
    event.preventDefault();
    edit('PATCH', `raids/${encodeURIComponent(id)}`, {
      title: $('edit-title').value, listed: !$('edit-unlisted').checked, reference: $('edit-reference').value.trim(),
      start: $('edit-start').value.trim(), end: $('edit-end').value.trim()
    });
  });
  $('rebuild').addEventListener('click', () => edit('POST', `raids/${encodeURIComponent(id)}/rebuild`, {}));
  $('copy-edit').addEventListener('click', (e) => copy(editLink(id, token()), e.target));
  $('forget-edit').addEventListener('click', () => {
    if (!confirm('Forget the edit link in this browser? You will need the link itself to edit this raid again.')) return;
    store.forgetEditToken(id);
    load();
  });
  $('delete-raid').addEventListener('click', askDelete);
  $('delete-no').addEventListener('click', keepRaid);
  $('delete-yes').addEventListener('click', deleteRaid);
  $('copy-summary').addEventListener('click', (e) => copy(state.summary, e.target));
  // A link to another raid (or an edit link) in the same tab: load that one. The report's own address changes (the
  // tab, the pick: tabs.js) keep the same raid.
  window.addEventListener('hashchange', () => {
    const [next, nextToken] = decodeURIComponent(location.hash.slice(1)).split('/');
    if (next !== id || nextToken) location.reload();
  });

  // For raid-send.js, which makes the raider's clip on this page and sends it here. changed(fn): fn runs each time the
  // raid is shown again (new uploads, merged results, edits). roster(): who the last merge found on the raid, with its
  // times ({ start, end, characters }), or null.
  window.ForgeRaidPage = { id, raid: () => state.raid, window: raidWindow, upload, reload: load,
    changed: (fn) => watchers.push(fn), roster: () => state.roster ?? null };

  if (!/^[A-Za-z0-9_-]{22}$/.test(id ?? '')) {
    error('This link is missing its raid. Pick one from the list of shared raids.');
    $('raid-meta').replaceChildren(el('a', { href: 'raids.html' }, 'All shared raids'));
  } else {
    load();
  }
})();
