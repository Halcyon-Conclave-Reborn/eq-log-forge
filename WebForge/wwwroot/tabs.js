// EQ Log Forge page: the raid report's tabs, as on a Warcraft Logs report. The fight picker (segments.js) sits pinned
// at the top with the tabs under it, and every view's root ([data-view="<tab>"] in index.html and raid.html) is moved
// into its tab's panel. Inactive panels stay laid out (out of sight, inert), so a view can measure its width and an
// IntersectionObserver on its root sees it only while its tab is open.
// A view shared by several tabs ([data-views="<tab> <tab>…"], the graph of graphs.js) moves to the top of whichever of
// them is open, above that tab's own views.
// The address keeps the report: ?tab=<tab>, the 'forge:open' params (actor=…, fight=…), the pets' settings (pets.js:
// pets=separate, petDeaths=shown) and pick=<the pick, see segments.js get()>, so a copied link opens the same view, and
// Back/Forward step through the tabs and views opened.
// Hashes are left alone (raid.html#<id>, index.html#send). The old Timeline tab's address (?tab=graphs&metric=…)
// opens the table tab its graph now tops.
//   ForgeViews.tabs.show() after a merge, clear() before the next; count(tab, n) puts a number on a tab (null removes it).
// Any view can open a tab: document.dispatchEvent(new CustomEvent('forge:open', { detail: { tab, ...params } })).
(function () {
  'use strict';

  // soon: the tabs other parts of the page fill in; until their script is there, the tab says what's coming.
  const TABS = [
    { key: 'summary', name: 'Summary' },
    { key: 'damageDone', name: 'Damage Done' },
    { key: 'healing', name: 'Healing' },
    { key: 'damageTaken', name: 'Damage Taken' },
    { key: 'tanking', name: 'Tanking', soon: 'Who the mobs swung at, the tanks\' aggro abilities, and the mobs\' hits on others than their tank.' },
    { key: 'deaths', name: 'Deaths', soon: 'Each death with what led up to it: the hits, heals and effects in the last seconds.' },
    { key: 'cc', name: 'Crowd Control', soon: 'Mesmerized mobs: who woke them, whose mezzes landed and how long they held.' },
    { key: 'abilities', name: 'Abilities', soon: 'Every ability and spell used in the pick: who used it, on whom, and how often.' },
    { key: 'buffs', name: 'Buffs & Debuffs', soon: 'Which buffs and debuffs were up, on whom, and for how long.' },
    { key: 'support', name: 'Support', soon: 'What group buffs and songs added to the others\' damage, and how each group did.' },
    { key: 'events', name: 'Events', soon: 'Every event of the pick, one line each, to read through or filter.' },
    { key: 'loot', name: 'Loot' },
    { key: 'logs', name: 'Logs' }
  ];
  const KEYS = new Set(TABS.map((t) => t.key));
  const FIRST = 'summary';
  // The Timeline tab's graph is at the top of these now (graphs.js metrics).
  const GRAPHS = { dealt: 'damageDone', healing: 'healing', taken: 'damageTaken' };
  const graphsTab = (metric) => GRAPHS[metric] ?? GRAPHS.dealt;

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  const segments = () => window.ForgeViews?.segments;
  // The pets' settings (pets.js) are in the address too, beside the view's params.
  const pets = () => window.ForgeViews?.pets;
  const petKeys = () => new Set(pets()?.keys ?? []);
  const open = (tab, params = {}) => document.dispatchEvent(new CustomEvent('forge:open', { detail: { ...params, tab } }));

  let report = null;
  const parts = { tabs: {}, panels: {}, counts: {}, notes: {} };
  let current = FIRST;
  let params = {};
  let shown = false;
  let restoring = false;   // while the address is being read back: nothing is written to it
  let generation = 0;

  // ---------- The shell ----------

  function build() {
    report = document.getElementById('report');
    if (!report || parts.top) return !!report;
    parts.sentinel = el('div', { class: 'report-sentinel', 'aria-hidden': 'true' });
    parts.list = el('div', { class: 'report-tabs', role: 'tablist', 'aria-label': 'Raid report' });
    for (const t of TABS) {
      parts.counts[t.key] = el('span', { class: 'report-count', hidden: true });
      parts.tabs[t.key] = el('button', { type: 'button', role: 'tab', id: `tab-${t.key}`, class: 'report-tab', 'data-tab': t.key,
        'aria-controls': `panel-${t.key}`, 'aria-selected': 'false', tabindex: '-1', onclick: () => open(t.key) },
      el('span', { class: 'report-tab-name' }, t.name), parts.counts[t.key]);
      parts.list.append(parts.tabs[t.key]);
      parts.notes[t.key] = {
        soon: t.soon ? el('div', { class: 'report-note report-soon', hidden: true },
          el('p', {}, el('b', {}, `${t.name}: coming soon. `), t.soon)) : null,
        empty: el('p', { class: 'report-note report-empty', hidden: true }, 'Nothing to show here yet.')
      };
      parts.panels[t.key] = el('div', { class: 'report-panel', role: 'tabpanel', id: `panel-${t.key}`, 'data-panel': t.key,
        'aria-labelledby': `tab-${t.key}`, tabindex: '-1' }, parts.notes[t.key].soon, parts.notes[t.key].empty);
    }
    parts.list.addEventListener('keydown', keys);
    parts.top = el('div', { class: 'report-top' }, parts.list);
    parts.body = el('div', { class: 'report-body' }, TABS.map((t) => parts.panels[t.key]));
    report.append(parts.top, parts.sentinel, parts.body);

    // Pinned once the page scrolls past the whole picker: the bar sticks to the top, folded down to a line and the tabs.
    // The page scrolls back by what folded away, so what's being read stays put (and the sentinel stays out of sight).
    new IntersectionObserver(([entry]) => {
      const pinned = !entry.isIntersecting && entry.boundingClientRect.top < 0 && !report.hidden;
      if (pinned === report.classList.contains('pinned')) return;
      const y = window.scrollY;
      const before = parts.top.offsetHeight;
      report.classList.toggle('pinned', pinned);
      segments()?.expand?.();
      const folded = before - parts.top.offsetHeight;
      if (pinned && folded > 0) window.scrollTo(0, y - folded);
    }).observe(parts.sentinel);
    // The bar's height, for what sticks below it (the coverage timeline's axis) and for scrolling things into sight
    // below it rather than under it.
    new ResizeObserver(() => {
      const height = `${parts.top.offsetHeight}px`;
      report.style.setProperty('--report-top', height);
      if (report.classList.contains('pinned')) document.documentElement.style.setProperty('--report-bar', height);
    }).observe(parts.top);
    // Views show and hide their roots as they load: the notes follow.
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => { queued = false; notes(); });
    }).observe(parts.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
    return true;
  }

  // Every view's root into its tab, in page order; the picker into the bar.
  function place() {
    const picker = document.getElementById('segments');
    if (picker && picker.parentNode !== parts.top) parts.top.prepend(picker);
    for (const node of document.querySelectorAll('[data-view]')) {
      const panel = parts.panels[node.dataset.view];
      if (panel && node.parentNode !== panel) panel.append(node);
    }
    dock();
  }

  // Each shared view at the top of the open tab when it's one of its own; otherwise it stays in the last one (out of
  // sight with it), or goes to its first.
  function dock() {
    for (const node of document.querySelectorAll('[data-views]')) {
      const tabs = node.dataset.views.split(/\s+/).filter((key) => parts.panels[key]);
      if (!tabs.length) continue;
      const home = tabs.includes(current) ? current : tabs.includes(node.parentNode?.dataset?.panel) ? null : tabs[0];
      if (!home) continue;
      const panel = parts.panels[home];
      const first = panel.querySelector(':scope > [data-view]');
      if (node.parentNode === panel && (first === null || node.nextElementSibling === first)) continue;
      panel.insertBefore(node, first);
    }
  }

  function notes() {
    for (const t of TABS) {
      const views = [...parts.panels[t.key].querySelectorAll(':scope > [data-view]')];
      const soon = !!t.soon && (views.length === 0 || !window.ForgeViews?.[t.key]);
      // Only on a change: setting hidden again is still a mutation, and the observer would call this forever.
      hide(parts.notes[t.key].soon, !soon);
      hide(parts.notes[t.key].empty, soon || views.some((v) => !v.hidden));
    }
  }

  function hide(node, hidden) {
    if (node && node.hidden !== hidden) node.hidden = hidden;
  }

  // Arrows, Home and End move between the tabs; Enter or Space opens one.
  function keys(event) {
    const list = TABS.map((t) => parts.tabs[t.key]);
    const at = list.indexOf(document.activeElement);
    if (at < 0) return;
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = list[(to + list.length) % list.length];
    for (const tab of list) tab.tabIndex = tab === next ? 0 : -1;
    next.focus();
  }

  function select(key) {
    current = KEYS.has(key) ? key : FIRST;
    for (const t of TABS) {
      const on = t.key === current;
      parts.tabs[t.key].setAttribute('aria-selected', on ? 'true' : 'false');
      parts.tabs[t.key].tabIndex = on ? 0 : -1;
      parts.tabs[t.key].classList.toggle('on', on);
      parts.panels[t.key].classList.toggle('on', on);
      parts.panels[t.key].inert = !on;
    }
    dock();
    // The tab in sight in the strip (narrow screens scroll it sideways).
    const tab = parts.tabs[current];
    const strip = parts.list;
    if (tab.offsetLeft < strip.scrollLeft) strip.scrollLeft = tab.offsetLeft - 8;
    else if (tab.offsetLeft + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = tab.offsetLeft + tab.offsetWidth - strip.clientWidth + 8;
    }
    // A new tab from its top: just under the pinned bar.
    if (shown && report.classList.contains('pinned')) {
      window.scrollTo(0, parts.sentinel.getBoundingClientRect().top + window.scrollY + 2);
    }
    notes();
  }

  // ---------- The address ----------

  function read() {
    const query = new URLSearchParams(location.search);
    const out = { tab: query.get('tab') ?? FIRST, pick: query.get('pick') ?? '', params: {} };
    const skip = petKeys();
    for (const [key, value] of query) {
      if (key !== 'tab' && key !== 'pick' && !skip.has(key)) out.params[key] = /^-?\d{1,9}$/.test(value) ? Number(value) : value;
    }
    if (out.tab === 'graphs') {
      out.tab = graphsTab(out.params.metric);
      delete out.params.metric;
    }
    return out;
  }

  function write(mode) {
    if (restoring || !shown) return;
    const url = new URL(location.href);
    url.search = '';
    const query = url.searchParams;
    query.set('tab', current);
    for (const [key, value] of Object.entries(params)) {
      if (key !== 'tab' && key !== 'pick' && value !== null && value !== undefined && value !== '' && value !== false) {
        query.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
      }
    }
    for (const [key, value] of pets()?.query?.() ?? []) query.set(key, value);
    const pick = segments()?.get?.() ?? '';
    if (pick) query.set('pick', pick);
    if (url.href === location.href) return;
    history[mode === 'push' ? 'pushState' : 'replaceState'](history.state, '', url.href);
  }

  // Back or Forward: the tab, the pick and the view as the address has them.
  function restore() {
    const s = read();
    restoring = true;
    try {
      params = s.params;
      pets()?.restore?.();
      select(s.tab);
      segments()?.set?.(s.pick);
      if (Object.keys(s.params).length) open(s.tab, s.params);
      else open(s.tab);
    } finally {
      restoring = false;
    }
  }

  document.addEventListener('forge:open', (event) => {
    const { tab, ...rest } = event.detail ?? {};
    if (tab === 'graphs') {
      const { metric, ...others } = rest;
      open(graphsTab(metric), others);
      return;
    }
    if (!KEYS.has(tab) || !build()) return;
    params = Object.fromEntries(Object.entries(rest).filter(([key]) => key !== 'source'));
    select(tab);
    write('push');
  });

  document.addEventListener('forge:select-segments', (event) => {
    if (event.detail?.source === 'segments') write('replace');
  });

  // Every pick, the first (whole raid) one included, which sends no 'forge:select-segments'.
  document.addEventListener('forge:segments-pick', () => badge());
  // A pets' setting changed (pets.js): into the address, and the pets' deaths in or out of the count.
  document.addEventListener('forge:pets', () => {
    write('push');
    badge();
  });

  function badge() {
    const stats = segments()?.stats?.();
    if (parts.top) count('deaths', stats ? stats.deaths : null);
  }

  window.addEventListener('popstate', () => { if (shown) restore(); });

  // ---------- Showing ----------

  function show() {
    if (!build()) return;
    const mine = ++generation;
    place();
    report.hidden = false;
    shown = true;
    const s = read();
    params = s.params;
    restoring = true;
    pets()?.restore?.();
    select(s.tab);
    restoring = false;
    segments()?.set?.(s.pick);
    // The view the address names, once the pick is in place.
    if (Object.keys(s.params).length) {
      const ready = () => {
        document.removeEventListener('forge:segments-ready', ready);
        if (mine !== generation) return;
        restoring = true;
        try { open(current, s.params); } finally { restoring = false; }
      };
      document.addEventListener('forge:segments-ready', ready);
    }
    notes();
  }

  function clear() {
    generation++;
    shown = false;
    if (!report) return;
    report.hidden = true;
    report.classList.remove('pinned');
    for (const t of TABS) count(t.key, null);
  }

  function count(tab, n) {
    const badge = parts.counts[tab];
    if (!badge) return;
    badge.hidden = n === null || n === undefined;
    badge.textContent = badge.hidden ? '' : Math.round(n).toLocaleString('en-US');
    parts.tabs[tab].setAttribute('aria-label', badge.hidden ? TABS.find((t) => t.key === tab).name
      : `${TABS.find((t) => t.key === tab).name} (${badge.textContent})`);
  }

  window.ForgeViews = Object.assign(window.ForgeViews ?? {}, {
    tabs: { show, clear, count, current: () => current, params: () => ({ ...params }), names: () => TABS.map((t) => t.key) }
  });
})();
