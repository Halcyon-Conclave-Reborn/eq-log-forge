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
  const QUEUE_RETRY_MS = 2 * 60 * 1000;
  const BUSY = new Set(['checking', 'queued', 'building']);

  const [id, hashToken] = decodeURIComponent(location.hash.slice(1)).split('/');
  if (hashToken) {
    store.saveEditToken(id, hashToken);
    // The edit link stays in this browser, not in the address bar where it's easy to share by mistake.
    history.replaceState(null, '', `#${id}`);
  }
  // report: a report is on the page; seen: one has been, since the page opened; engaged: the reader has used the Logs
  // card (or dropped files), so a first report opens on it rather than on the Summary.
  const state = { raid: null, shown: null, summary: '', poll: 0, sending: false, requestingMerge: false, queuedSince: null,
    report: false, seen: false, engaged: false };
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
  // A zone line with its zone shortened (a guild hall's address as "Guild Hall", zones.js), as written on hover.
  function zoneCell(text) {
    const shown = window.ForgeZones?.line(text) ?? text;
    return el('td', { title: shown !== text ? text : null }, shown);
  }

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
        case 'cc':
          // Raids built before the Crowd Control tab have no cc-N.json; cc.js says so.
          return manifest.cc ? get(`cc-${args.number}.json`) : null;
        case 'tanking':
          // Raids built before the Tanking tab have no tanking-N.json; the tab says so.
          return manifest.tanking ? get(`tanking-${args.number}.json`) : null;
        case 'roles':
          // Raids built before the role views have no roles-N.json; roles.js says so.
          return manifest.roles ? get(`roles-${args.number}.json`) : null;
        case 'support':
          // Raids built before the Support tab have no support-N.json; support.js says so. The raid dumps added on the
          // page are in them already (raid-dumps.js).
          return manifest.support ? get(`support-${args.number}.json`) : null;
        case 'supportRaid':
          return manifest.support ? get('support.json') : null;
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
  // An award's own copies: not those its late looted line settles for an earlier award (raids merged before settles
  // was worked out have none).
  const own = (award) => award.count - (award.settles ?? 0);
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
      .filter(({ award }) => award.method !== 'Unclaimed' && award.player.length > 0 && !skip.has(award.id) && own(award) > 0);
    // A raid merged before spell runes, keys and never-looted items were picked out has no kinds or notLooted.
    const kinds = all.kinds ?? null;
    const runes = new Set((kinds?.spellRunes ?? []).map(upper));
    const keys = new Set((kinds?.keys ?? []).map(upper));
    const suffix = upper(kinds?.keySuffix ?? '');
    const isRune = (item) => runes.has(upper(item));
    const isKey = (item) => keys.has(upper(item)) || (suffix.length > 0 && upper(item).endsWith(suffix));
    const notLooted = window.ForgeRaidsUi.unlootedAwards(all, isRune, isKey);
    const names = new Map();
    for (const name of [...counted.map((x) => x.award.player), ...trashNeeds.map((t) => t.player),
      ...(notLooted ?? []).map((n) => n.player)]) {
      if (!names.has(upper(name))) names.set(upper(name), name);
    }
    const rows = [...names.entries()].map(([key, player]) => {
      const mine = counted.filter((x) => upper(x.award.player) === key);
      const n = (...methods) => mine.filter((x) => methods.includes(x.award.method)).length;
      const copies = (kind) => mine.filter((x) => kind(x.award.item)).reduce((sum, x) => sum + own(x.award), 0);
      const need = mine.filter((x) => x.wanted && x.award.method === 'Need' && !isRune(x.award.item)).length;
      return { player, need, greed: n('Greed'), random: n('Random'), handedOut: n('Given', 'Grabbed'), looted: n('Looted'),
        items: mine.reduce((sum, x) => sum + own(x.award), 0), overLimit: settings.needLimit > 0 && need > settings.needLimit,
        trashNeed: trashNeeds.filter((t) => upper(t.player) === key).length, runes: copies(isRune), keys: copies(isKey),
        notLooted: (notLooted ?? []).filter((t) => upper(t.player) === key).reduce((sum, t) => sum + t.count, 0) };
    }).sort((a, b) => b.need - a.need || b.items - a.items || byName(a.player, b.player));
    return { id: all.id, reference: all.reference, start: all.start, end: all.end, settings, groups, players: rows, ignored,
      hiddenGroups, hiddenItems, ignoredItems, masterLooters: all.masterLooters, trashNeeds,
      hiddenUnseen, kinds, notLooted };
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
          if (award.method === 'Unclaimed' || own(award) <= 0 || !match.test(award.item) || seen.has(award.id)) continue;
          seen.add(award.id);
          holders.push({ item: award.item, player: award.player, count: own(award), method: award.method, time: award.time,
            source: group.title, raid, awardId: award.id, via: null, note: null });
        }
      }
      holders.sort((a, b) => byName(a.item, b.item) || (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    }
    return { query, holders, raids: 1, scanned: null };
  }

  // ---------- The raid ----------

  let loadVersion = 0;
  async function load() {
    clearTimeout(state.poll);
    const version = ++loadVersion;
    try {
      const raid = await api('GET', `raids/${encodeURIComponent(id)}`, undefined, token());
      // An edit (including Merge again) may already have returned a newer status while this poll was in flight.
      if (version !== loadVersion) return;
      if (token() && !raid.editor) {
        store.forgetEditToken(id);
        error("That edit link isn't right for this raid, so this page is read-only.");
      }
      state.raid = raid;
      render();
      await results();
    } catch (e) {
      if (version !== loadVersion) return;
      error(e.message);
      if (e.status === 404) return;
    }
    if (version === loadVersion && (BUSY.has(state.raid?.status) || state.raid?.uploads.some((u) => u.state === 'checking'))) {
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
    $('raid-actions').hidden = false;
    $('head-settings').hidden = !r.editor;
    const chip = $('raid-state');
    chip.hidden = false;
    chip.textContent = stateText(r);
    chip.className = `raid-state${r.status === 'failed' ? ' failed' : BUSY.has(r.status) ? ' busy' : ''}`;
    const senders = [...new Set(r.uploads.filter((u) => u.state === 'ready').map((u) => u.name))];
    chip.title = senders.length ? `Sent by ${senders.join(', ')}. Show the logs.` : 'Show the logs';
    // The page's first report comes in a moment: the Logs card waits in its tab rather than flashing up first.
    const base = results?.base ?? null;
    document.body.classList.toggle('report-coming', !!base && base !== state.shown && !state.seen && !state.engaged);
    $('uploads').hidden = false;
    const last = lastMerge(r);
    $('raid-status').textContent = [statusText(r), last].filter(Boolean).join(' ');
    if (last) chip.title += ` ${last}`;
    if (r.editor) mergeStatus(r);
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

  function lastMerge(r) {
    const stamp = r.results?.built;
    if (!stamp) return '';
    const when = new Date(stamp).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' });
    return `Last successful merge: ${when}.`;
  }

  function mergeStatus(r) {
    // A job lost before it starts stays queued, so don't lock the editor out of retrying it.
    if (r.status === 'queued' && !state.requestingMerge) state.queuedSince ??= Date.now();
    else state.queuedSince = null;
    const retry = state.queuedSince !== null && Date.now() - state.queuedSince >= QUEUE_RETRY_MS;
    $('rebuild').disabled = state.requestingMerge || (BUSY.has(r.status) && !retry) || r.status === 'empty';
    let progress = stateText(r);
    if (state.requestingMerge) progress = 'Requesting merge…';
    else if (retry) progress = 'Still waiting to merge. You can try again.';
    else if (r.status === 'empty') progress = 'Add a log first.';
    else if (r.status === 'ready') progress = $('edit-error').hidden ? 'Merge complete.' : '';
    $('rebuild-status').textContent = [progress, lastMerge(r)].filter(Boolean).join(' ');
  }

  // The same, short, for the header.
  function stateText(r) {
    const ready = r.uploads.filter((u) => u.state === 'ready').length;
    switch (r.status) {
      case 'empty': return 'No logs yet';
      case 'checking': return 'Checking a new clip…';
      case 'queued': return 'Waiting to merge…';
      case 'building': return 'Merging…';
      case 'failed': return 'Merge failed';
      default: return `${ready === 1 ? 'One log' : `${ready} logs`} merged`;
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
    // The page keeps its height while one report gives way to the next, so the reader's place isn't lost.
    const main = document.querySelector('main');
    if (state.report) main.style.minHeight = `${main.offsetHeight}px`;
    state.report = false;
    // Hiding the report (with the Logs card in its tab) loses the focus; the card gets it back once the report is back.
    const focused = document.activeElement;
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
    window.ForgeViews?.cc?.clear();
    window.ForgeViews?.tanking?.clear();
    window.ForgeViews?.support?.clear();
    window.ForgeViews?.dumps?.clear();
    $('step-result').hidden = true;
    $('head-download').hidden = $('head-copy').hidden = true;
    if (!base) {
      cards(false, focused);
      main.style.minHeight = '';
      return;
    }
    try {
      await showReport(base, focused);
    } catch (e) {
      if (base === state.shown) cards(false, focused);
      throw e;
    } finally {
      if (base === state.shown) document.body.classList.remove('report-coming');
      setTimeout(() => { main.style.minHeight = ''; }, 1500);
    }
  }

  async function showReport(base, focused) {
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
      el('td', { class: 'num' }, z.time.slice(11)), zoneCell(z.text), el('td', {}, z.observers.join(', ')))));
    $('summary-box').hidden = !state.summary;
    $('summary-text').value = state.summary;
    $('step-result').hidden = false;
    const call = engine(base, manifest);
    // Tools/web-e2e/raidpages.cjs checks these answers against the engine's.
    window.ForgeRaidResults = call;
    // A reader busy in the Logs card when the first report comes keeps it where it was, in the Logs tab.
    const keep = state.engaged && !state.seen ? $('add-log').getBoundingClientRect().top : null;
    window.ForgeViews?.tabs?.show();
    cards(true, focused);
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
    window.ForgeViews?.cc?.show(call, r);
    window.ForgeViews?.tanking?.show(call, r);
    window.ForgeViews?.support?.show(call, r);
    window.ForgeViews?.dumps?.show(call);
    state.report = state.seen = true;
    document.body.classList.add('has-report');
    $('head-download').hidden = !r.exportable;
    if (r.exportable) {
      $('head-download').href = $('download').href;
      $('head-download').setAttribute('download', manifest.fileName);
    }
    $('head-copy').hidden = !state.summary;
    if (keep !== null) {
      logsTab();
      align($('add-log'), keep);
    }
  }

  // The Logs card and the raid's settings: in the Logs tab above the master log while there's a report (tabs.js moves
  // every [data-view] into its tab, after what's there already), up front otherwise. Moving them loses the focus, so
  // whatever had it gets it back.
  function cards(inReport, focused = document.activeElement) {
    const at = inReport ? $('step-result') : $('report');
    if (inReport && !at.closest('[data-panel]')) return;
    if ($('uploads').nextElementSibling !== $('editor') || $('editor').nextElementSibling !== at) at.before($('uploads'), $('editor'));
    if (!inReport) document.body.classList.remove('has-report');
    if (focused && focused !== document.activeElement && focused.isConnected
      && ($('uploads').contains(focused) || $('editor').contains(focused))) focused.focus({ preventScroll: true });
  }

  function logsTab() {
    if (state.report && window.ForgeViews?.tabs?.current?.() !== 'logs') {
      document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab: 'logs' } }));
    }
  }

  // Scrolls target to `at` pixels from the top of the window (by default just under the report's bar), and keeps it
  // there for a few frames while the bar pins and folds (tabs.js).
  function align(target, at = null) {
    let frames = 12;
    const step = () => {
      const report = $('report');
      const bar = report?.classList.contains('pinned') ? report.querySelector('.report-top')?.offsetHeight ?? 0 : 0;
      const off = target.getBoundingClientRect().top - (at ?? bar + 12);
      if (Math.abs(off) > 1) window.scrollBy(0, off);
      if (--frames > 0) requestAnimationFrame(step);
    };
    step();
  }

  // The header's buttons: what they open is in the Logs tab when there's a report.
  function reveal(target) {
    state.engaged = true;
    document.body.classList.remove('report-coming');
    logsTab();
    align(target);
  }

  // ---------- Sending a clip ----------

  // Sends a clip to this raid (raid-common.js).
  const upload = (file, options) => window.ForgeRaidsUi.upload(id, file, options);

  // The raid's times on its reference character's clock: the ones its creator set, or those of the merged raid, with that
  // clock's UTC offset in minutes when the merge worked it out (null if not, or if the creator set another reference).
  function raidWindow() {
    const r = state.raid;
    const results = r?.results;
    const zone = (reference) => Number.isInteger(results?.utcOffset) && reference &&
      reference.toLowerCase() === results.reference?.toLowerCase() ? results.utcOffset : null;
    if (r?.start && r?.end) {
      const reference = r.reference || results?.reference || null;
      return { start: r.start, end: r.end, reference, utcOffset: zone(reference) };
    }
    if (results?.start && results.end) {
      return { start: results.start, end: results.end, reference: results.reference, utcOffset: zone(results.reference) };
    }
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
      loadVersion++;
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
    // A reload due while the server deletes (one follows every edit) would find the raid gone.
    clearTimeout(state.poll);
    try {
      await api('DELETE', `raids/${encodeURIComponent(id)}`, undefined, token());
      store.forgetEditToken(id);
      location.href = 'raids.html';
    } catch (e) {
      $('edit-error').hidden = false;
      $('edit-error').textContent = e.message;
      $('delete-yes').disabled = false;
      state.poll = setTimeout(load, 1000);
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
  $('rebuild').addEventListener('click', async () => {
    state.requestingMerge = true;
    mergeStatus(state.raid);
    try {
      await edit('POST', `raids/${encodeURIComponent(id)}/rebuild`, {});
    } finally {
      state.requestingMerge = false;
      mergeStatus(state.raid);
    }
  });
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
  $('head-copy').addEventListener('click', (e) => copy(state.summary, e.currentTarget));
  $('head-add').addEventListener('click', () => reveal($('add-log')));
  $('head-settings').addEventListener('click', () => reveal($('editor')));
  $('raid-state').addEventListener('click', () => reveal($('uploads')));
  for (const type of ['pointerdown', 'focusin']) $('uploads').addEventListener(type, () => { state.engaged = true; });
  // Files dragged over the page: wherever they're dropped they go to Add my log (send.js; a lone clip zip to "Add a zip
  // I already made", raid-send.js), which comes into sight in the Logs tab. Listening first, so the tab is open by then.
  const carriesFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
  // The overlay goes once the files leave the window or are dropped, or (a drag given up, say) when dragover stops coming.
  let dragTimer = 0;
  const dragging = (on) => {
    clearTimeout(dragTimer);
    document.body.classList.toggle('dragging', on);
    if (on) dragTimer = setTimeout(() => dragging(false), 1000);
  };
  for (const type of ['dragenter', 'dragover']) {
    document.addEventListener(type, (event) => {
      if (carriesFiles(event) && !$('uploads').hidden) dragging(true);
    }, true);
  }
  document.addEventListener('dragleave', (event) => {
    if (event.relatedTarget === null) dragging(false);
  }, true);
  document.addEventListener('drop', (event) => {
    dragging(false);
    if (!carriesFiles(event) || $('uploads').hidden) return;
    state.engaged = true;
    document.body.classList.remove('report-coming');
    if (!state.report) return;
    logsTab();
    // A lone zip is scrolled to by raid-send.js, everything else here.
    const items = [...(event.dataTransfer.items ?? [])].filter((item) => item.kind === 'file');
    const zip = items.length === 1 && !items[0].webkitGetAsEntry?.()?.isDirectory && /\.zip$/i.test(items[0].getAsFile()?.name ?? '');
    if (!zip) align($('add-log'));
  }, true);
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
