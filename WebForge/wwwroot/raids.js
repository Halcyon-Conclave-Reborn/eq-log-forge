// EQ Log Forge: raids.html. Lists the listed raids, newest first: a click on a row opens its raid page. Also starts an
// empty raid page; "Start a raid page from my log" is raid-start.js.
(function () {
  'use strict';

  const { el, api, store, raidLink, editLink, when, span, spanTitle, created, STATUS, copy } = window.ForgeRaidsUi;
  const $ = (id) => document.getElementById(id);
  const body = $('raids').tBodies[0];

  // Raid times are 'yyyy-MM-dd HH:mm:ss' on the raid's own clock; this reads one as if it were UTC.
  const utc = (stamp) => Date.UTC(Number(stamp.slice(0, 4)), Number(stamp.slice(5, 7)) - 1, Number(stamp.slice(8, 10)),
    Number(stamp.slice(11, 13)), Number(stamp.slice(14, 16)), Number(stamp.slice(17, 19)) || 0);

  // How long the raid lasted: "3h 05m", "48m".
  function length(start, end) {
    if (!start || !end) return '';
    const minutes = Math.round((utc(end) - utc(start)) / 60000);
    if (!(minutes >= 0)) return '';
    return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
  }

  // span() (the reader's own time when the raid's time zone is known) with its day on a line of its own.
  function whenLines(r) {
    if (!r.start) return [el('div', { class: 'day' }, `Started ${created(r.created)}`)];
    const text = span(r.start, r.end, r.utcOffset);
    const day = Number.isInteger(r.utcOffset)
      ? new Date(utc(r.start) - r.utcOffset * 60000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
      : when(r.start).slice(0, -6);
    return text.startsWith(`${day} `)
      ? [el('div', { class: 'day' }, day), el('div', { class: 'hours' }, text.slice(day.length + 1))]
      : [el('div', { class: 'day' }, text)];
  }

  const TONE = { ready: 'ready', empty: 'idle', failed: 'failed' };

  function row(r) {
    const href = `raid.html#${r.id}`;
    const fought = r.fought ?? (r.status === 'ready' ? 'No raid bosses' : null);
    return el('tr', { 'data-href': href },
      el('td', { class: 'name' },
        el('div', { class: 'title' }, el('a', { href }, r.title),
          store.editToken(r.id) ? el('span', { class: 'mine', title: 'You have its edit link in this browser' }, 'yours') : null),
        fought ? el('div', { class: 'fought' }, fought) : null),
      el('td', { class: 'when', title: spanTitle(r.start, r.end, r.utcOffset, r.reference) }, whenLines(r)),
      el('td', { class: 'num length' }, length(r.start, r.end) || '–'),
      el('td', { class: 'num logs' }, String(r.uploads)),
      el('td', { class: 'status' }, el('span', { class: `state ${TONE[r.status] ?? 'busy'}` }, STATUS[r.status] ?? r.status)));
  }

  // Rows holding every word typed in the filter.
  function filter() {
    const words = $('list-filter').value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const tr of body.rows) {
      const text = tr.textContent.toLowerCase();
      tr.hidden = !words.every((word) => text.includes(word));
      if (!tr.hidden) shown++;
    }
    $('list-none').hidden = shown > 0 || body.rows.length === 0;
  }

  async function list() {
    try {
      const { raids } = await api('GET', 'raids');
      $('list-status').textContent = raids.length ? '' : 'No shared raids yet. Start the first one from your log.';
      $('list-status').hidden = raids.length > 0;
      $('list-count').textContent = raids.length ? String(raids.length) : '';
      $('list-filter').hidden = raids.length < 8;
      $('list-add').hidden = raids.length === 0;
      $('raids').hidden = raids.length === 0;
      body.replaceChildren(...raids.map(row));
      filter();
    } catch (error) {
      $('list-status').textContent = error.message;
      $('list-status').className = 'notice error';
      $('list-status').hidden = false;
    }
  }

  // A click anywhere on a row opens its raid. The name is the row's real link, for the keyboard and opening elsewhere.
  const rowOf = (event) => event.target.closest('a') ? null : event.target.closest('tr[data-href]');
  body.addEventListener('click', (event) => {
    const tr = rowOf(event);
    if (!tr || String(getSelection())) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey) window.open(tr.dataset.href, '_blank', 'noopener');
    else location.href = tr.dataset.href;
  });
  body.addEventListener('auxclick', (event) => {
    const tr = rowOf(event);
    if (tr && event.button === 1) window.open(tr.dataset.href, '_blank', 'noopener');
  });

  async function create(event) {
    event.preventDefault();
    $('create-error').hidden = true;
    $('create-button').disabled = true;
    try {
      const code = $('create-code').value.trim();
      const made = await api('POST', 'raids', { title: $('title').value, listed: !$('unlisted').checked }, null,
        { 'X-Create-Code': code });
      store.saveCode(code);
      store.saveEditToken(made.id, made.editToken);
      $('share-link').textContent = raidLink(made.id);
      $('edit-link').textContent = editLink(made.id, made.editToken);
      $('open-raid').href = `raid.html#${made.id}/${made.editToken}`;
      $('create-form').hidden = true;
      $('created').hidden = false;
      list();
    } catch (error) {
      $('create-error').hidden = false;
      $('create-error').textContent = error.message;
    } finally {
      $('create-button').disabled = false;
    }
  }

  $('create-code').value = store.code();
  $('create-form').addEventListener('submit', create);
  $('copy-share').addEventListener('click', (e) => copy($('share-link').textContent, e.target));
  $('copy-edit').addEventListener('click', (e) => copy($('edit-link').textContent, e.target));
  $('list-filter').addEventListener('input', filter);
  list();
  // Start from my log (raid-start.js) shows the raid it started.
  window.ForgeRaidsPage = { list };
})();
