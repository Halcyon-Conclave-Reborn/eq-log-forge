// The spell catalog (wwwroot/spells/xx.js, made by Tools/SpellTable from the game's spell files), loaded one piece at a
// time when a view describes a spell: ForgeSpells.describe("Shield Topple Rk. III") resolves to
// { name, description, duration, beneficial, classes, id, target, resist, self, other, gone, effects } or null.
// duration is in seconds (at the server's level cap, Tools/SpellTable --level), null when unknown or when the spell doesn't wear off with time, as
// SpellInfo.DurationSeconds.
// The pieces are scripts calling ForgeSpells.piece(n, entries), so they load under both pages' script-src 'self'.
(function () {
  'use strict';
  const PIECES = 256;
  const pieces = new Map();
  const waiting = new Map();

  // "Shield Topple Rk. III" -> "Shield Topple" (SpellBook.Family).
  function family(name) {
    const match = /^(.+) Rk\.\s*([IVX]+)\s*$/.exec(name);
    return match ? match[1] : name;
  }

  // "Abundant Healing VII" -> "Abundant Healing" (SpellTable.Base).
  function base(name) {
    const stripped = name.replace(/( [IVXLC]+)+$/, '');
    return stripped.length > 0 ? stripped : name;
  }

  // FNV-1a over the lower-cased family, as Tools/SpellTable names the pieces.
  function pieceOf(name) {
    let hash = 0x811c9dc5;
    const key = family(name).toLowerCase();
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619) >>> 0;
    return hash % PIECES;
  }

  function load(n) {
    if (pieces.has(n)) return Promise.resolve(pieces.get(n));
    if (!waiting.has(n)) {
      waiting.set(n, new Promise(resolve => {
        const script = document.createElement('script');
        script.src = 'spells/' + n.toString(16).padStart(2, '0') + '.js';
        script.async = true;
        script.onload = () => resolve(pieces.get(n) || null);
        script.onerror = () => {
          waiting.delete(n);
          script.remove();
          resolve(null);
        };
        document.head.appendChild(script);
      }));
    }
    return waiting.get(n);
  }

  async function lookup(name, depth) {
    const entries = await load(pieceOf(name));
    const entry = entries && entries[name.toLowerCase()];
    if (entry && entry.see && depth < 3) return lookup(entry.see, depth + 1);
    return entry && !entry.see ? entry : null;
  }

  async function describe(name) {
    if (typeof name !== 'string' || !name.trim()) return null;
    const trimmed = name.trim();
    const tries = [trimmed, family(trimmed), base(family(trimmed))].filter((n, i, all) => all.indexOf(n) === i);
    for (const n of tries) {
      const entry = await lookup(n, 0);
      if (entry) {
        return Object.assign({}, entry, {
          description: (entry.effects || []).join('\n'),
          duration: entry.duration ?? null,
          beneficial: !!entry.beneficial,
          classes: entry.classes ?? null
        });
      }
    }
    return null;
  }

  window.ForgeSpells = {
    piece(n, entries) {
      pieces.set(n, entries);
    },
    describe
  };
})();
