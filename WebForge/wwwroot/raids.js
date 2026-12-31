// EQ Log Forge: raids.html. Lists the listed raids and starts a new raid page.
(function () {
  'use strict';

  const { el, api, store, raidLink, editLink, span, spanTitle, created, STATUS, copy } = window.ForgeRaidsUi;
  const $ = (id) => document.getElementById(id);

  async function list() {
    try {
      const { raids } = await api('GET', 'raids');
      $('list-status').textContent = raids.length ? '' : 'No shared raids yet. Start one above.';
      $('list-status').hidden = raids.length > 0;
      $('raids').hidden = raids.length === 0;
      $('raids').tBodies[0].replaceChildren(...raids.map((r) => el('tr', {},
        el('td', {}, el('a', { href: `raid.html#${r.id}` }, r.title),
          store.editToken(r.id) ? el('span', { class: 'tag' }, ' yours') : null,
          r.fought ? el('div', { class: 'fought' }, r.fought) : null),
        el('td', { class: 'when', title: spanTitle(r.start, r.end, r.utcOffset, r.reference) },
          r.start ? span(r.start, r.end, r.utcOffset) : `Started ${created(r.created)}`),
        el('td', {}, r.server ?? ''),
        el('td', { class: 'num' }, String(r.uploads)),
        el('td', {}, STATUS[r.status] ?? r.status))));
    } catch (error) {
      $('list-status').textContent = error.message;
      $('list-status').className = 'notice error';
    }
  }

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
  list();
  // Start from my log (raid-start.js) shows the raid it started.
  window.ForgeRaidsPage = { list };
})();
