// End-to-end check of spell runes, keys, items never looted and loot.html. Spell runes (the Tangible Dream Fragments)
// are listed on their own and left out of the need count; the check also covers who got which key, items handed out,
// won or grabbed but never looted, copies looted more than 15 minutes late (counted once), and loot.html, the loot
// across the shared raids. It writes two made-up raids' logs in the real logs' line shapes. Every number expected below
// was worked out by hand from those lines, not by the code under test.
// - checkForge(page, folder, caseName), from forge.cjs after each case:
//   - The first time only, raid A's log is merged on the merge page in a browser context of its own. Its Loot view
//     must be exactly as worked out: the chest's items without the spell runes, the Spell runes group, Keys, the
//     never-looted notice and the per-player table, with a spell rune and a key looted late each counted once, and each
//     raider's spell runes beside what their class can use (the class inferred from the spells they cast, or unknown). A
//     need limit must leave spell runes out (loot-sample-1280.png, loot-sample-1920.png).
//   - For each case that Tools/local-data/loot.json (private, not in git) names, the case's own never-looted list must
//     include the items the file says and leave out the ones it says.
// - checkRaids({ browser, base, api, code, folder }), from raidpages.cjs with its local backend:
//   - Two listed raid pages are started through the API, and each is sent its log zipped.
//   - Once merged, the stored loot.json must carry the spell rune and key lists and the rune reward lines, the items
//     never looted and the late looted lines that complete an award; manifest.json who was there; and classes.json each
//     raider's class as the raid server inferred it, and the class spells each cast, one per family, with their classes.
//   - raid.html's Loot tab must show raid A as the merge page did. With fewer reward lines for a Cleric than
//     Quillfeather's runes, it must say he got more than a Cleric can use; without the reward lines, that the raid was
//     merged before they were kept. As a raid merged before all this was kept (its loot.json without it), the tab must
//     say so and count spell runes as needs (loot-raid-*.png).
//   - loot.html must add up both raids exactly: its cards, per person, spell runes by class (each raider's class, and
//     how many runes of each kind it can still use), per item (who has it and who doesn't), the never-looted list and
//     the raids read. Its first month, item and person filters, typing an item and "any date" must work. With raid B's
//     classes.json naming classes from a raid dump (one disagreeing with raid A's spells) and fewer Cleric reward
//     lines, it must show those classes, the disagreement and "more than a Cleric can use" (loot-across-classes.png).
//     None of this may load the spell catalog (spells/NN.js): the raid server tells the classes.
//   - loot.html must say so, and show what it can, when raid A was merged before all this, then when raid B was also
//     merged before loot was kept (loot-across-*.png); and with both raids' classes.json as kept before the raid server
//     told classes (the spells' names alone), the same classes from the spell catalog for the raiders who got a spell
//     rune, and a plain word for the one who didn't (loot-across-early.png).
// - checkStoredClasses(page, classes), from raidpages.cjs for each case: the classes a raid's classes.json holds must be
//   the ones classes.js works out on its raid page (the Bridge's casts and the spell catalog), raider for raider.
//   - Both raids are deleted afterwards.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { showView } = require('./views.cjs');

const ME = 'Quillfeather';
const RUNES = ['Minor Tangible Dream Fragment', 'Lesser Tangible Dream Fragment', 'Median Tangible Dream Fragment',
  'Greater Tangible Dream Fragment', 'Glowing Tangible Dream Fragment'];
const KEYS = ['Rusty Gate Key', 'Sanctum Key', 'Tremulous Key'];
const PRIVATE = process.env.FORGE_E2E_LOOT ?? path.join(__dirname, '..', 'local-data', 'loot.json');
// The raid server counts its limits per address (Server/Limiter.cs): this check's calls count as an address of their
// own, so the raid pages it starts don't use up those of the checks before it.
const ADDRESS = '10.77.0.1';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const lines = (text) => text.trim().split('\n').map((line) => [line.slice(0, 8), line.slice(9).trim()]);

// Raid A: Quillfeather's log (the reference). Brindlewick, Tosspot and Fernwhistle join; Brindlewick kills Gorvath the
// Drowned and the ornate chest is opened. Tosspot grabs the Rusty Gate Key and is handed the Glowing Tangible Dream
// Fragment, but no one sees him loot either. The spell runes are a Minor handed out, 2 Lesser won with one need roll, a
// Greater won with need, the Glowing, and a Median that Fernwhistle wins with need. The Minor Nebulous Dream Fragment is
// ordinary loot. Fernwhistle is also handed the Tremulous Key, and loots it and his Median only after some trash, more
// than 15 minutes later: each looted line is a row of its own, and each copy counts once. The sentry's missing shell
// belongs in the item history but not the warning. During the fight Quillfeather
// casts four spells only clerics have, Brindlewick sings four only bards have and Fernwhistle casts four only druids
// have (the spell catalog's class lists, level 86), so each one's class is inferred; Tosspot casts nothing, so his isn't.
const A = {
  name: 'a', title: 'Loot check A (test)', day: '2031-03-04', start: '2031-03-04 19:55', end: '2031-03-04 20:30',
  lines: lines(`
19:58:00 You have entered The Drowned Hall.
19:58:05 You have joined the raid.
19:58:10 Brindlewick joined the raid.
19:58:12 Tosspot joined the raid.
19:58:14 Fernwhistle joined the raid.
20:00:00 Brindlewick slashes Gorvath the Drowned for 1204 points of damage.
20:00:01 Tosspot pierces Gorvath the Drowned for 988 points of damage.
20:00:02 You crush Gorvath the Drowned for 650 points of damage.
20:00:05 You begin casting Earnest Remedy Rk. III.
20:00:08 Brindlewick begins singing Aria of the Composer Rk. III.
20:00:11 Fernwhistle begins casting Thornspur Rk. III.
20:00:15 You begin casting Word of Awakening Rk. III.
20:00:18 Brindlewick begins singing Lullaby of the Lost Rk. III.
20:00:21 Fernwhistle begins casting Scorching Sunray Rk. III.
20:00:30 Brindlewick slashes Gorvath the Drowned for 1311 points of damage.
20:00:40 You begin casting Vow of Vanquishing Rk. III.
20:00:43 Brindlewick begins singing Pulse of Renewal Rk. III.
20:00:46 Fernwhistle begins casting Nature's Harmony Rk. III.
20:01:00 Tosspot pierces Gorvath the Drowned for 1020 points of damage.
20:01:10 You begin casting Symbol of Ealdun Rk. III.
20:01:13 Brindlewick begins singing Silence of the Dreamer Rk. III.
20:01:16 Fernwhistle begins casting Cyclonic Hail Rk. III.
20:01:30 You crush Gorvath the Drowned for 702 points of damage.
20:02:00 Gorvath the Drowned has been slain by Brindlewick!
20:03:00 Tosspot pierces an ornate chest for 304 points of damage.
20:03:20 An ornate chest has been defeated by a group of hardy adventurers! Please join us in congratulating Tosspot along with everyone else who participated in this achievement!
20:04:00 Tosspot grabbed a Rusty Gate Key from an ornate chest .
20:04:30 A Minor Tangible Dream Fragment was given to you.
20:04:32 --You have looted a Minor Tangible Dream Fragment from an ornate chest .--
20:05:00 Brindlewick rolled a 412 on Lesser Tangible Dream Fragment.
20:05:00 Quillfeather rolled a 871 on Lesser Tangible Dream Fragment.
20:05:00 Quillfeather won the need roll on 2 item(s): Lesser Tangible Dream Fragment with a roll of 871.
20:05:02 --You have looted 2 Lesser Tangible Dream Fragment from an ornate chest .--
20:05:40 Quillfeather rolled a 655 on Minor Nebulous Dream Fragment.
20:05:40 Quillfeather won the need roll on 1 item(s): Minor Nebulous Dream Fragment with a roll of 655.
20:05:42 --You have looted a Minor Nebulous Dream Fragment from an ornate chest .--
20:06:10 Brindlewick rolled a 990 on Greater Tangible Dream Fragment.
20:06:10 Tosspot rolled a 120 on Greater Tangible Dream Fragment.
20:06:10 Brindlewick won the need roll on 1 item(s): Greater Tangible Dream Fragment with a roll of 990.
20:06:12 --Brindlewick has looted a Greater Tangible Dream Fragment from an ornate chest .--
20:06:40 Brindlewick rolled a 777 on Cloak of the Drowned Tide.
20:06:40 Brindlewick won the need roll on 1 item(s): Cloak of the Drowned Tide with a roll of 777.
20:06:42 --Brindlewick has looted a Cloak of the Drowned Tide from an ornate chest .--
20:06:50 Quillfeather rolled a 500 on Drowned Tide Bracer.
20:06:50 Quillfeather won the need roll on 1 item(s): Drowned Tide Bracer with a roll of 500.
20:06:52 --You have looted a Drowned Tide Bracer from an ornate chest .--
20:07:00 A Sanctum Key was given to you.
20:07:02 --You have looted a Sanctum Key from an ornate chest .--
20:07:30 A Glowing Tangible Dream Fragment was given to Tosspot.
20:07:40 Fernwhistle rolled a 705 on Median Tangible Dream Fragment.
20:07:40 Fernwhistle won the need roll on 1 item(s): Median Tangible Dream Fragment with a roll of 705.
20:07:50 A Tremulous Key was given to Fernwhistle.
20:08:00 Tosspot rolled a 333 on Barnacle Encrusted Shield.
20:08:00 Tosspot won the greed roll on 1 item(s): Barnacle Encrusted Shield with a roll of 333.
20:08:02 --Tosspot has looted a Barnacle Encrusted Shield from an ornate chest .--
20:12:00 You have entered The Drowned Hall.
20:16:00 Tosspot pierces a drowned sentry for 310 points of damage.
20:16:01 Brindlewick slashes a drowned sentry for 402 points of damage.
20:18:00 You crush a drowned sentry for 215 points of damage.
20:20:00 Brindlewick slashes a drowned sentry for 388 points of damage.
20:21:00 a drowned sentry has been slain by Brindlewick!
20:23:10 --Fernwhistle has looted a Median Tangible Dream Fragment from an ornate chest .--
20:23:20 --Fernwhistle has looted a Tremulous Key from an ornate chest .--
20:24:00 --Tosspot has looted a Pearl from a drowned sentry's corpse.--
20:24:01 Tosspot won the greed roll on 1 item(s): Cracked Shell with a roll of 42.
20:25:00 You have entered The Drowned Hall.`)
};

// Raid B, two days later: Marrowdeep instead of Fernwhistle, and Tosspot kills Vessaran the Tidecaller. Brindlewick is
// handed a Lesser Tangible Dream Fragment he is never seen looting.
const B = {
  name: 'b', title: 'Loot check B (test)', day: '2031-03-06', start: '2031-03-06 19:55', end: '2031-03-06 20:30',
  lines: lines(`
19:58:00 You have entered The Drowned Hall.
19:58:05 You have joined the raid.
19:58:10 Brindlewick joined the raid.
19:58:12 Tosspot joined the raid.
19:58:14 Marrowdeep joined the raid.
20:00:00 Tosspot pierces Vessaran the Tidecaller for 1130 points of damage.
20:00:01 Brindlewick slashes Vessaran the Tidecaller for 1247 points of damage.
20:00:02 You crush Vessaran the Tidecaller for 615 points of damage.
20:01:00 Tosspot pierces Vessaran the Tidecaller for 1092 points of damage.
20:02:00 Vessaran the Tidecaller has been slain by Tosspot!
20:03:00 Brindlewick slashes an ornate chest for 512 points of damage.
20:03:20 An ornate chest has been defeated by a group of hardy adventurers! Please join us in congratulating Brindlewick along with everyone else who participated in this achievement!
20:04:00 Quillfeather rolled a 802 on Median Tangible Dream Fragment.
20:04:00 Quillfeather won the need roll on 1 item(s): Median Tangible Dream Fragment with a roll of 802.
20:04:02 --You have looted a Median Tangible Dream Fragment from an ornate chest .--
20:04:30 A Tremulous Key was given to Tosspot.
20:04:32 --Tosspot has looted a Tremulous Key from an ornate chest .--
20:05:00 A Lesser Tangible Dream Fragment was given to Brindlewick.
20:05:30 Brindlewick rolled a 640 on Drowned Tide Bracer.
20:05:30 Brindlewick won the need roll on 1 item(s): Drowned Tide Bracer with a roll of 640.
20:05:32 --Brindlewick has looted a Drowned Tide Bracer from an ornate chest .--
20:12:00 You have entered The Drowned Hall.`)
};

// ---------- What the Loot view must show for raid A ----------

const FROM_A = 'Gorvath the Drowned · An ornate chest';
const FROM_B = 'Vessaran the Tidecaller · An ornate chest';
// Rows read as their cells joined by |, then {tags}, (the "from" line) and [the row's class] when there are any.
// Fernwhistle's Median and Tremulous Key count once, with their win and hand-out ("looted later"); the looted lines that
// complete them stay in the chest's list, tagged "looted late", and count nowhere.
const VIEW_A = {
  cards: { Chests: '1', Items: '13', 'Need / greed wins': '6 / 1', 'Handed out': '5', 'Spell runes': '6', 'Never looted': '2' },
  old: '',
  groups: [`chest|${FROM_A}|20:04–20:23 · 7 items · 6 spell runes`],
  rows: [
    'Rusty Gate Key|Tosspot|Grabbed||never looted {key} [unlooted]',
    'Minor Nebulous Dream Fragment|Quillfeather|Need|655|looted 20:05',
    'Cloak of the Drowned Tide|Brindlewick|Need|777|looted 20:06',
    'Drowned Tide Bracer|Quillfeather|Need|500|looted 20:06',
    'Sanctum Key|Quillfeather|Handed out||looted 20:07 {key}',
    'Tremulous Key|Fernwhistle|Handed out||looted later {key}',
    'Barnacle Encrusted Shield|Tosspot|Greed|333|looted 20:08',
    'Median Tangible Dream Fragment|Fernwhistle|Looted||looted 20:23 {looted late}',
    'Tremulous Key|Fernwhistle|Looted||looted 20:23 {key,looted late}'
  ],
  runes: {
    title: 'Spell runes (don\'t count toward needs)', side: '6 runes · 4 raiders',
    head: 'Player|Minor|Lesser|Median|Greater|Glowing|Total',
    people: ['Quillfeather|1|2|0|0|0|3', 'Brindlewick|0|0|0|1|0|1', 'Fernwhistle|0|0|1|0|0|1', 'Tosspot|0|0|0|0|1|1'],
    list: [
      `Minor Tangible Dream Fragment|Quillfeather|Handed out||looted 20:04 (from ${FROM_A})`,
      `Lesser Tangible Dream Fragment ×2|Quillfeather|Need|871|looted 20:05 (from ${FROM_A})`,
      `Greater Tangible Dream Fragment|Brindlewick|Need|990|looted 20:06 (from ${FROM_A})`,
      `Glowing Tangible Dream Fragment|Tosspot|Handed out||never looted (from ${FROM_A}) [unlooted]`,
      `Median Tangible Dream Fragment|Fernwhistle|Need|705|looted later (from ${FROM_A})`
    ]
  },
  keys: {
    side: '3 keys',
    rows: [`Rusty Gate Key|Tosspot|Grabbed|20:04|${FROM_A}|never looted [unlooted]`,
      `Sanctum Key|Quillfeather|Handed out|20:07|${FROM_A}|looted 20:07`,
      `Tremulous Key|Fernwhistle|Handed out|20:07|${FROM_A}|looted later`]
  },
  never: {
    text: '2 items handed out or won but never looted (Tosspot 2). No log confirmed pickup. Check with the winners. ' +
      'Ordinary trash is left out.',
    rows: [`20:04:00|Tosspot|Rusty Gate Key|Grabbed|${FROM_A}`, `20:07:30|Tosspot|Glowing Tangible Dream Fragment|Handed out|${FROM_A}`]
  },
  // Each rune kind's copies "of" the reward lines the raider's class has for it (a Cleric and a Druid 6, a Bard 4
  // Greater), then the class and how it was told; Tosspot's class is unknown, so his Glowing has no count beside it.
  players: {
    hint: '',
    head: 'Player|Need|Greed|/random|Handed out|Looted|Items|Spell runes|Runes their class can use|Keys|Never looted',
    rows: ['Quillfeather|2|0|0|2|0|6|3|Minor 1 of 6 Lesser 2 of 6 / Cleric · inferred|1|0',
      'Brindlewick|1|0|0|0|0|2|1|Greater 1 of 4 / Bard · inferred|0|0', 'Tosspot|0|1|0|2|0|3|1|Glowing 1 / Class unknown|1|2',
      'Fernwhistle|0|0|0|1|0|2|1|Median 1 of 6 / Druid · inferred|1|0'],
    runeUse: ['Quillfeather|Cleric|1,2,0,0,0|6,6,6,6,6', 'Brindlewick|Bard|0,0,0,1,0|6,6,6,4,6', 'Tosspot||0,0,0,0,1|',
      'Fernwhistle|Druid|0,0,1,0,0|6,6,6,6,6'],
    runeNote: 'Runes their class can use: "Minor 1 of 6" is 1 Minor Tangible Dream Fragment in this raid, where their ' +
      'class has 6 Minor reward lines at Spensur in The Grounds (one rune buys one line). Only this raid\'s runes count; ' +
      'Loot across raids adds them up over the shared raids.'
  }
};
// With a need limit of 1: Quillfeather's two need wins are over it, Brindlewick's Greater Tangible Dream Fragment and
// Fernwhistle's Median don't count.
const LIMITED_A = {
  ...VIEW_A,
  players: {
    ...VIEW_A.players,
    hint: '1 player won more than 1 need roll on chest and boss loot, spell runes left out.',
    rows: [`${VIEW_A.players.rows[0]} {over the limit} [over]`, ...VIEW_A.players.rows.slice(1)]
  }
};
// Raid A with a Cleric given a single Lesser reward line (its loot.json changed on the way): Quillfeather's 2 are more
// than a Cleric can use. This and the next keep the need limit of 1 the browser was given.
const OVER_A = {
  players: {
    ...LIMITED_A.players,
    rows: ['Quillfeather|2|0|0|2|0|6|3|Minor 1 of 6 Lesser 2 of 1 / More Lesser runes than a Cleric can use / Cleric · ' +
      'inferred|1|0 {over the limit} [over]', ...VIEW_A.players.rows.slice(1)],
    runeUse: ['Quillfeather|Cleric|1,2,0,0,0|6,1,6,6,6', ...VIEW_A.players.runeUse.slice(1)]
  }
};
// Raid A merged before the reward lines were kept (its loot.json's kinds without them): no column, and a note.
const NOLINES_A = {
  players: {
    hint: LIMITED_A.players.hint,
    head: 'Player|Need|Greed|/random|Handed out|Looted|Items|Spell runes|Keys|Never looted',
    rows: ['Quillfeather|2|0|0|2|0|6|3|1|0 {over the limit} [over]', 'Brindlewick|1|0|0|0|0|2|1|0|0', 'Tosspot|0|1|0|2|0|3|1|1|2',
      'Fernwhistle|0|0|0|1|0|2|1|1|0'],
    runeUse: [],
    runeNote: 'This raid was merged before the spell runes each class can use were kept, so they aren\'t shown. Whoever ' +
      'has the raid\'s edit link can press Merge again to add them.'
  }
};
// Raid A merged before spell runes, keys and items never looted were picked out (its loot.json without kinds,
// notLooted, neverLooted and settles), still with the need limit of 1: every item in the chest's list, spell runes
// counted as needs, no Spell runes, Keys or never-looted list, and a note saying so. Fernwhistle's late looted lines
// count again, as no one knew then which win or hand-out they complete.
const OLD_A = {
  cards: { Chests: '1', Items: '15', 'Need / greed wins': '6 / 1', 'Handed out': '5' },
  old: 'This raid was merged before spell runes, keys and items never looted were picked out, so here spell runes still ' +
    'count toward needs. Whoever has the raid\'s edit link can press Merge again to bring it up to date.',
  groups: [`chest|${FROM_A}|20:04–20:23 · 15 items`],
  rows: [
    'Rusty Gate Key|Tosspot|Grabbed||not looted yet',
    'Minor Tangible Dream Fragment|Quillfeather|Handed out||looted 20:04',
    'Lesser Tangible Dream Fragment ×2|Quillfeather|Need|871|looted 20:05',
    'Minor Nebulous Dream Fragment|Quillfeather|Need|655|looted 20:05',
    'Greater Tangible Dream Fragment|Brindlewick|Need|990|looted 20:06',
    'Cloak of the Drowned Tide|Brindlewick|Need|777|looted 20:06',
    'Drowned Tide Bracer|Quillfeather|Need|500|looted 20:06',
    'Sanctum Key|Quillfeather|Handed out||looted 20:07',
    'Glowing Tangible Dream Fragment|Tosspot|Handed out||not looted yet',
    'Median Tangible Dream Fragment|Fernwhistle|Need|705|not looted yet',
    'Tremulous Key|Fernwhistle|Handed out||not looted yet',
    'Barnacle Encrusted Shield|Tosspot|Greed|333|looted 20:08',
    'Median Tangible Dream Fragment|Fernwhistle|Looted||looted 20:23',
    'Tremulous Key|Fernwhistle|Looted||looted 20:23'
  ],
  runes: null,
  keys: null,
  never: null,
  players: {
    hint: '2 players won more than 1 need roll on chest and boss loot.',
    head: 'Player|Need|Greed|/random|Handed out|Looted|Items',
    rows: ['Quillfeather|3|0|0|2|0|6 {over the limit} [over]', 'Brindlewick|2|0|0|0|0|2 {over the limit} [over]',
      'Fernwhistle|1|0|0|1|2|4', 'Tosspot|0|1|0|2|0|3'],
    runeUse: [],
    runeNote: ''
  }
};

// The stored files (Server/Builder.cs): loot.json with the lists it was made with, the items never looted and the late
// looted lines that complete an award, manifest.json's roster, and classes.json (Core/RaidClasses.cs): no raid dumps;
// each raider's spells, one per family, named once in a list of them, the raiders in name order, with the classes the
// spell catalog lists for each (each only one, level 86); and so each one's class, 4 of their 4 class spells naming it.
// The reward lines: Core/LootKinds.cs RuneRewards, from Allakhazam's Spensur quests.
const REWARDS = {
  levels: [86, 87, 88, 89, 90], quests: [5137, 5138, 5139, 5140, 5141],
  lines: { Bard: [6, 6, 6, 4, 6], Beastlord: [6, 6, 6, 6, 5], Berserker: [4, 3, 3, 3, 3], Cleric: [6, 6, 6, 6, 6],
    Druid: [6, 6, 6, 6, 6], Enchanter: [6, 6, 6, 6, 6], Magician: [6, 6, 6, 6, 6], Monk: [3, 2, 2, 3, 4],
    Necromancer: [6, 6, 6, 6, 6], Paladin: [6, 6, 6, 5, 5], Ranger: [6, 5, 6, 5, 6], Rogue: [4, 3, 3, 3, 4],
    'Shadow Knight': [6, 5, 6, 6, 6], Shaman: [6, 6, 6, 6, 6], Warrior: [3, 3, 2, 3, 4], Wizard: [6, 6, 6, 6, 6] }
};
const STORED = {
  a: {
    notLooted: [`2031-03-04 20:04:00|Tosspot|Rusty Gate Key|1|Grabbed|${FROM_A}`,
      `2031-03-04 20:07:30|Tosspot|Glowing Tangible Dream Fragment|1|Given|${FROM_A}`],
    settles: ['2031-03-04 20:23:10|Fernwhistle|Median Tangible Dream Fragment|1',
      '2031-03-04 20:23:20|Fernwhistle|Tremulous Key|1'],
    roster: ['Brindlewick', 'Fernwhistle', 'Quillfeather', 'Tosspot'],
    classes: {
      dumps: {},
      spells: ['Aria of the Composer Rk. III', 'Lullaby of the Lost Rk. III', 'Pulse of Renewal Rk. III',
        'Silence of the Dreamer Rk. III', 'Thornspur Rk. III', 'Scorching Sunray Rk. III', 'Nature\'s Harmony Rk. III',
        'Cyclonic Hail Rk. III', 'Earnest Remedy Rk. III', 'Word of Awakening Rk. III', 'Vow of Vanquishing Rk. III',
        'Symbol of Ealdun Rk. III'],
      evidence: ['BRD', 'BRD', 'BRD', 'BRD', 'DRU', 'DRU', 'DRU', 'DRU', 'CLR', 'CLR', 'CLR', 'CLR'],
      used: { Brindlewick: [0, 1, 2, 3], Fernwhistle: [4, 5, 6, 7], Quillfeather: [8, 9, 10, 11] },
      raiders: { Brindlewick: { code: 'BRD', source: 'inferred', votes: 4, of: 4 },
        Fernwhistle: { code: 'DRU', source: 'inferred', votes: 4, of: 4 },
        Quillfeather: { code: 'CLR', source: 'inferred', votes: 4, of: 4 } }
    }
  },
  b: {
    notLooted: [`2031-03-06 20:05:00|Brindlewick|Lesser Tangible Dream Fragment|1|Given|${FROM_B}`],
    settles: [],
    roster: ['Brindlewick', 'Marrowdeep', 'Quillfeather', 'Tosspot'],
    classes: { dumps: {}, spells: [], evidence: [], used: {}, raiders: {} }
  }
};

// ---------- What loot.html must show for both ----------

const RANGE = '#from=2031-01-01&to=2031-12-31';
const NEEDS = 'Needs used: need rolls won on chest and boss loot, spell runes left out. Spell runes and keys count each copy.';
const ITEM_SEARCH = ' The item search doesn\'t change this table.';
const NOTHING_NEVER = 'No missing pickups to check.';
const OLD_NOTE = 'Merged before spell runes, keys and items never looted were picked out. Merge it again to bring it up to date.';
const NEVER_B = `Mar 6, 2031 20:05|${B.title}|Brindlewick|Lesser Tangible Dream Fragment|Handed out|${FROM_B}`;
const NEVER_RUSTY = `Mar 4, 2031 20:04|${A.title}|Tosspot|Rusty Gate Key|Grabbed|${FROM_A}`;
const NEVER_GLOWING = `Mar 4, 2031 20:07|${A.title}|Tosspot|Glowing Tangible Dream Fragment|Handed out|${FROM_A}`;
// People: person|raids|needs used|spell runes by kind|keys|never looted. Items: item|who has it (name:copies, then
// :never looted)|who of the people seen doesn't. Fernwhistle's late looted Median and Tremulous Key count once.
const ACROSS = {
  status: 'ready|2 shared raids started from Jan 1, 2031 to Dec 31, 2031.',
  boxes: '2031-01-01|2031-12-31||',
  cards: { 'Raids read': '2', 'Raiders seen': '5', 'Spell runes': '8', Keys: '4', 'Never looted': '3' },
  old: '',
  hint: `${NEEDS} 1 other raider was in these raids with none of these.`,
  people: ['Brindlewick|2|2|0,1,0,1,0||1', 'Fernwhistle|1|0|0,0,1,0,0|Tremulous Key:1|0',
    'Quillfeather|2|2|1,2,1,0,0|Sanctum Key:1|0', 'Tosspot|2|0|0,0,0,0,1|Rusty Gate Key:1,Tremulous Key:1|2'],
  items: [
    'Minor Tangible Dream Fragment|Quillfeather:1|Brindlewick,Fernwhistle,Marrowdeep,Tosspot',
    'Lesser Tangible Dream Fragment|Brindlewick:1:1,Quillfeather:2|Fernwhistle,Marrowdeep,Tosspot',
    'Median Tangible Dream Fragment|Fernwhistle:1,Quillfeather:1|Brindlewick,Marrowdeep,Tosspot',
    'Greater Tangible Dream Fragment|Brindlewick:1|Fernwhistle,Marrowdeep,Quillfeather,Tosspot',
    'Glowing Tangible Dream Fragment|Tosspot:1:1|Brindlewick,Fernwhistle,Marrowdeep,Quillfeather',
    'Rusty Gate Key|Tosspot:1:1|Brindlewick,Fernwhistle,Marrowdeep,Quillfeather',
    'Sanctum Key|Quillfeather:1|Brindlewick,Fernwhistle,Marrowdeep,Tosspot',
    'Tremulous Key|Fernwhistle:1,Tosspot:1|Brindlewick,Marrowdeep,Quillfeather'
  ],
  noItems: '',
  never: [NEVER_B, NEVER_RUSTY, NEVER_GLOWING],
  noNever: '',
  raids: [`${B.title}|ok|4|Read`, `${A.title}|ok|15|Read`],
  // Spell runes by class: person|class|each kind (how many their class can still use, then what they got of its reward
  // lines), by class, then those whose class isn't known. Only raid A tells classes (raid B has no casts): a Bard has
  // 4 Greater lines, a Cleric and a Druid 6 of each. Tosspot and Marrowdeep cast nothing.
  runesHead: 'Spell runes by class · 5 raiders',
  runes: [
    'Brindlewick|Bard / inferred|6 left / got 0 of 6|5 left / got 1 of 6|6 left / got 0 of 6|3 left / got 1 of 4|6 left / got 0 of 6',
    'Quillfeather|Cleric / inferred|5 left / got 1 of 6|4 left / got 2 of 6|5 left / got 1 of 6|6 left / got 0 of 6|6 left / got 0 of 6',
    'Fernwhistle|Druid / inferred|6 left / got 0 of 6|6 left / got 0 of 6|5 left / got 1 of 6|6 left / got 0 of 6|6 left / got 0 of 6',
    'Marrowdeep|Class unknown|0|0|0|0|0',
    'Tosspot|Class unknown|0|0|0|0|got 1'
  ],
  runesData: ['Brindlewick|Bard|0,1,0,1,0|6,6,6,4,6|6,5,6,3,6', 'Quillfeather|Cleric|1,2,1,0,0|6,6,6,6,6|5,4,5,6,6',
    'Fernwhistle|Druid|0,0,1,0,0|6,6,6,6,6|6,6,5,6,6', 'Marrowdeep|unknown|0,0,0,0,0||', 'Tosspot|unknown|0,0,0,0,1||'],
  runesOld: '',
  runesEarly: ''
};
const ACROSS_VIEWS = [
  // No address: the month up to the newest raid.
  ['first', '', { ...ACROSS, status: 'ready|2 shared raids started from Feb 4, 2031 on.', boxes: '2031-02-04|||' }],
  ['range', RANGE, ACROSS],
  ['trash', `${RANGE}&item=Shell`, {
    ...ACROSS, boxes: '2031-01-01|2031-12-31|Shell|', hint: ACROSS.hint + ITEM_SEARCH,
    items: ['Cracked Shell|Tosspot:1:1|Brindlewick,Fernwhistle,Marrowdeep,Quillfeather'], never: [], noNever: NOTHING_NEVER
  }],
  ['bracer', `${RANGE}&item=Bracer`, {
    ...ACROSS, boxes: '2031-01-01|2031-12-31|Bracer|', hint: ACROSS.hint + ITEM_SEARCH,
    items: ['Drowned Tide Bracer|Brindlewick:1,Quillfeather:1|Fernwhistle,Marrowdeep,Tosspot'], never: [], noNever: NOTHING_NEVER
  }],
  ['tosspot', `${RANGE}&person=Tosspot`, {
    ...ACROSS, boxes: '2031-01-01|2031-12-31||Tosspot', hint: NEEDS, people: [ACROSS.people[3]],
    runesHead: 'Spell runes by class · 1 raider', runes: [ACROSS.runes[4]], runesData: [ACROSS.runesData[4]],
    items: ['Minor Tangible Dream Fragment||Tosspot', 'Lesser Tangible Dream Fragment||Tosspot',
      'Median Tangible Dream Fragment||Tosspot', 'Greater Tangible Dream Fragment||Tosspot',
      'Glowing Tangible Dream Fragment|Tosspot:1:1|', 'Rusty Gate Key|Tosspot:1:1|', 'Sanctum Key||Tosspot', 'Tremulous Key|Tosspot:1|'],
    never: [NEVER_RUSTY, NEVER_GLOWING]
  }]
];
// "Key" typed in the item box, from the range.
const TYPED = {
  ...ACROSS, boxes: '2031-01-01|2031-12-31|Key|', hint: ACROSS.hint + ITEM_SEARCH, items: ACROSS.items.slice(5), never: [NEVER_RUSTY]
};
// Raid A merged before spell runes, keys and items never looted were picked out: its runes and keys are found with raid
// B's lists, but nothing in it is known to be never looted, and Fernwhistle's late looted lines count again.
const ACROSS_OLD = {
  ...ACROSS,
  cards: { ...ACROSS.cards, 'Spell runes': '9', Keys: '5', 'Never looted': '1' },
  old: '1 of these 2 raids was merged before spell runes, keys and items never looted were picked out: their spell runes ' +
    'and keys are found with the newer raids\' lists, but no one knows what in them was never looted. Whoever has a ' +
    'raid\'s edit link can press Merge again on its page to bring it up to date.',
  people: [ACROSS.people[0], 'Fernwhistle|1|0|0,0,2,0,0|Tremulous Key:2|0', ACROSS.people[2],
    'Tosspot|2|0|0,0,0,0,1|Rusty Gate Key:1,Tremulous Key:1|0'],
  items: ACROSS.items.map((x) => x.replace('Tosspot:1:1', 'Tosspot:1').replace('Fernwhistle:1', 'Fernwhistle:2')),
  never: [NEVER_B],
  raids: [ACROSS.raids[0], `${A.title}|old|17|${OLD_NOTE}`],
  // Raid B's reward lines; raid A's classes.json still tells the classes. Fernwhistle's Median counts twice.
  runes: ACROSS.runes.map((x) => x.startsWith('Fernwhistle') ? x.replace('5 left / got 1 of 6', '4 left / got 2 of 6') : x),
  runesData: ACROSS.runesData.map((x) => x.startsWith('Fernwhistle') ? 'Fernwhistle|Druid|0,0,2,0,0|6,6,6,6,6|6,6,4,6,6' : x)
};
// And raid B merged before loot was kept (no loot.json): no raid knows the lists, so only needs are shown, with spell
// runes counted.
const ACROSS_NOLOOT = {
  ...ACROSS,
  cards: { 'Raids read': '1', 'Raiders seen': '5', 'Spell runes': '0', Keys: '0', 'Never looted': '0' },
  old: 'This raid was merged before spell runes, keys and items never looted were picked out, so only its needs are ' +
    'shown, and those still count spell runes. Whoever has a raid\'s edit link can press Merge again on its page to ' +
    'bring it up to date.',
  hint: `${NEEDS} 2 other raiders were in these raids with none of these.`,
  people: ['Brindlewick|2|2|||0', 'Fernwhistle|1|1|||0', 'Quillfeather|2|3|||0'],
  items: [],
  noItems: 'No spell runes or keys went to anyone in these raids.',
  never: [],
  noNever: NOTHING_NEVER,
  raids: [`${B.title}|noloot|—|Merged before loot was kept. Merge it again to see its loot.`, `${A.title}|old|17|${OLD_NOTE}`],
  runesHead: 'Spell runes by class',
  runes: [],
  runesData: [],
  runesOld: 'This raid was merged before the spell runes each class can use were kept. Whoever has a raid\'s edit link ' +
    'can press Merge again on its page to add them.'
};
// Raid B's classes.json naming classes from a raid dump (Marrowdeep a Shadow Knight, Tosspot a Rogue by its code, and
// Brindlewick an Enchanter, though raid A's songs say Bard), and raid B's loot.json giving a Cleric a single Lesser
// reward line: Quillfeather's 2 are more than a Cleric can use, and Brindlewick's class is unclear.
const B_CLASSES = { dumps: { marrowdeep: 'Shadow Knight', Tosspot: 'ROG', Brindlewick: 'Enchanter' }, spells: [], evidence: [],
  used: {}, raiders: { Brindlewick: { code: 'ENC', source: 'dump' }, marrowdeep: { code: 'SHD', source: 'dump' },
    Tosspot: { code: 'ROG', source: 'dump' } } };
const ACROSS_CLASSES = {
  ...ACROSS,
  runes: [
    'Quillfeather|Cleric / inferred|5 left / got 1 of 6|none left / got 2, more than a Cleric can use|5 left / got 1 of 6|' +
      '6 left / got 0 of 6|6 left / got 0 of 6',
    ACROSS.runes[2],
    'Tosspot|Rogue / from raid dump|4 left / got 0 of 4|3 left / got 0 of 3|3 left / got 0 of 3|3 left / got 0 of 3|3 left / got 1 of 4',
    'Marrowdeep|Shadow Knight / from raid dump|6 left / got 0 of 6|5 left / got 0 of 5|6 left / got 0 of 6|6 left / got 0 of 6|' +
      '6 left / got 0 of 6',
    'Brindlewick|Class unclear|0|got 1|0|got 1|0'
  ],
  runesData: ['Quillfeather|Cleric|1,2,1,0,0|6,1,6,6,6|5,0,5,6,6', ACROSS.runesData[2],
    'Tosspot|Rogue|0,0,0,0,1|4,3,3,3,4|4,3,3,3,3', 'Marrowdeep|Shadow Knight|0,0,0,0,0|6,5,6,6,6|6,5,6,6,6',
    'Brindlewick|unclear|0,1,0,1,0||'],
  runesTitles: ['Cleric, inferred from the spells they cast', 'Druid, inferred from the spells they cast',
    'Rogue, from raid dump', 'Shadow Knight, from raid dump',
    'The raids disagree (a character\'s class can change between raids): Bard in 1 raid, Enchanter in 1 raid']
};
// Both raids' classes.json as kept before the raid server told classes: the raid dumps' classes and the spells' names
// alone. The raiders who got a spell rune get the same classes from the spell catalog; Marrowdeep, who got none, is
// said to be unknown for that.
const EARLY = { a: { dumps: {}, spells: STORED.a.classes.spells, used: STORED.a.classes.used }, b: { dumps: {}, spells: [], used: {} } };
const ACROSS_EARLY = {
  ...ACROSS,
  runesTitles: ['Bard, inferred from the spells they cast', 'Cleric, inferred from the spells they cast',
    'Druid, inferred from the spells they cast', 'Marrowdeep\'s raids here were merged before the raid server worked out ' +
    'classes, and they got no spell runes in them, so their class wasn\'t looked up',
    'No raid dump names Tosspot, and the spells they cast don\'t point to one class'],
  runesEarly: 'These raids were merged before the raid server worked out classes. For them, only raiders who got a spell ' +
    'rune have their class worked out here, which takes a little longer. Whoever has a raid\'s edit link can press Merge ' +
    'again on its page to bring it up to date.'
};

// ---------- Helpers ----------

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function compare(seen, expected, what) {
  const problems = [];
  for (const [key, want] of Object.entries(expected)) {
    if (!same(seen[key], want)) problems.push(`${what}: ${key} is ${JSON.stringify(seen[key])}, not ${JSON.stringify(want)}`);
  }
  if (seen.junk?.length) problems.push(`${what}: the page shows ${seen.junk.join(', ')} as text`);
  return problems;
}

// A log as EverQuest writes it, last written a moment after its last line on this computer's clock.
function writeLog(file, raid) {
  const [y, m, d] = raid.day.split('-').map(Number);
  const weekday = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, raid.lines.map(([time, text]) => `[${weekday} ${MONTHS[m - 1]} ${pad(d)} ${time} ${y}] ${text}\r\n`)
    .join(''), 'latin1');
  const [h, mi, s] = raid.lines.at(-1)[0].split(':').map(Number);
  const written = new Date(new Date(y, m - 1, d, h, mi, s).getTime() + 437);
  fs.utimesSync(file, written, written);
}

// The spell catalog's pieces (spells/NN.js) a page asks for, as they're asked.
function catalogReads(page) {
  const asked = [];
  page.on('request', (request) => {
    if (/\/spells\/[0-9a-f]{2}\.js$/.test(new URL(request.url()).pathname)) asked.push(request.url());
  });
  return asked;
}
const noCatalog = (asked, what) => asked.length
  ? [`${what} read ${asked.length} pieces of the spell catalog (${asked[0]}…), though the raid server tells the classes`] : [];

// Errors in a page are problems, except those expected (such as a 404 the check makes on purpose).
function watch(page, problems, what, expected = null) {
  page.on('pageerror', (e) => problems.push(`${what}: page error ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/favicon/.test(m.text()) && !(expected && expected.test(m.text()))) {
      problems.push(`${what}: ${m.text()}`);
    }
  });
}

// Serves a stored loot.json as a raid merged before spell runes, keys and items never looted were picked out kept it:
// without the lists, the items never looted and the late looted lines that complete an award.
async function mergedBefore(route) {
  const response = await route.fetch();
  const json = await response.json();
  delete json.kinds;
  delete json.notLooted;
  for (const group of json.groups) {
    for (const award of group.items) {
      delete award.neverLooted;
      delete award.settles;
    }
  }
  await route.fulfill({ response, json });
}

// A saved raid from before trash was left out of the warning, as seen on both shared pages.
async function withTrashWarning(route) {
  const response = await route.fetch();
  const json = await response.json();
  const corpse = json.groups.find((g) => g.place === 'Corpse');
  const shell = corpse.items.find((a) => a.item === 'Cracked Shell');
  json.notLooted.push({ ...shell, count: shell.neverLooted, source: corpse.title });
  await route.fulfill({ response, json });
}

// Runs in the page: the Loot view as rows of text.
function readLoot() {
  const text = (node) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const cell = (td) => {
    // What their class can use of their spell runes: its parts, one after another.
    if (td.classList.contains('rune-use')) return [...td.children].map(text).join(' / ');
    const copy = td.cloneNode(true);
    for (const part of copy.querySelectorAll('details, .tag, .from')) part.remove();
    return text(copy);
  };
  const row = (tr) => {
    const tags = [...tr.querySelectorAll('.tag')].map(text).join(',');
    const from = text(tr.querySelector('.from'));
    return [...tr.cells].map(cell).join('|') + (tags ? ` {${tags}}` : '') + (from ? ` (${from})` : '') +
      (tr.className ? ` [${tr.className}]` : '');
  };
  const rows = (selector) => [...document.querySelectorAll(selector)].map(row);
  const head = (selector) => [...(document.querySelector(selector)?.cells ?? [])].map(text).join('|');
  const body = document.getElementById('loot-body');
  const runes = document.getElementById('loot-runes');
  const keys = document.getElementById('loot-keys');
  const never = document.getElementById('loot-not-looted');
  const perPlayer = [...body.querySelectorAll('h3')].find((h) => text(h) === 'Per player');
  const hint = perPlayer?.nextElementSibling?.matches('p.hint') ? text(perPlayer.nextElementSibling) : '';
  return {
    cards: Object.fromEntries([...body.querySelectorAll('.cards .metric')].map((m) =>
      [text(m.querySelector('.label')), text(m.querySelector('.value'))])),
    old: text(document.getElementById('loot-old')),
    groups: [...body.querySelectorAll('.loot-group')].map((g) =>
      `${g.classList.contains('chest') ? 'chest' : g.className}|${text(g.querySelector('.loot-head .title'))}|` +
      text(g.querySelector('.loot-head .side'))),
    rows: rows('#loot-body .loot-group tbody tr'),
    runes: runes && {
      title: text(runes.querySelector('.loot-kind-head .title')), side: text(runes.querySelector('.loot-kind-head .side')),
      head: head('#loot-runes .loot-rune-people thead tr'), people: rows('#loot-runes .loot-rune-people tbody tr'),
      list: rows('#loot-runes .loot-kind-list tbody tr')
    },
    keys: keys && { side: text(keys.querySelector('.loot-kind-head .side')), rows: rows('#loot-keys tbody tr') },
    never: never && { text: text(never.firstElementChild), rows: rows('#loot-not-looted tbody tr') },
    players: { hint, head: head('#loot-body .loot-players thead tr'), rows: rows('#loot-body .loot-players tbody tr'),
      runeUse: [...document.querySelectorAll('#loot-body .loot-players td.rune-use[data-rune-got]')].map((td) =>
        [td.closest('tr').dataset.player, td.dataset.class, td.dataset.runeGot, td.dataset.runeCan].join('|')),
      runeNote: text(document.getElementById('loot-rune-use-note')) },
    // Words a missing value turns into when it's drawn, read text node by text node and title by title.
    junk: ((root) => {
      const found = [];
      const words = (s) => found.push(...(s.match(/\b(?:null|undefined|NaN)\b/g) ?? []));
      for (const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); walk.nextNode();) words(walk.currentNode.data);
      for (const node of root.querySelectorAll('[title]')) words(node.title);
      return found;
    })(body)
  };
}

// The Loot view drawn, the raiders' classes worked out (the spells they cast, read with the spell catalog) included.
const lootShown = (page) => page.waitForFunction(() => {
  const intro = document.getElementById('loot-intro');
  return intro && intro.textContent !== 'Reading the loot…' && !document.querySelector('#loot-body td.rune-use[data-class="working"]') ||
    document.querySelector('#loot .notice.error');
}, null, { timeout: 120000 });

// The Loot view with the need limit set to n (what the reader types in its box).
async function setLimit(page, n) {
  await page.locator('#loot-limit').fill(String(n));
  await page.locator('#loot-limit').dispatchEvent('change');
  await page.waitForFunction((n) => {
    const head = [...document.querySelectorAll('#loot-body h3')].find((h) => h.textContent === 'Per player');
    const hint = head?.nextElementSibling?.matches('p.hint') ? head.nextElementSibling.textContent : '';
    return n > 0 ? hint.includes(`than ${n} need roll`) : !hint;
  }, n, { timeout: 60000 });
}

// The Loot view as one picture, taken from the top of the page so the pinned tabs don't cover it.
async function shootLoot(page, file) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = await page.locator('#loot').boundingBox();
  await page.screenshot({ path: file, fullPage: true, clip: box });
}

// The Loot view at both widths, with its lists opened.
async function lootShots(page, folder, name) {
  await page.evaluate(() => {
    for (const d of document.querySelectorAll('#loot-not-looted details, #loot-runes details.loot-kind-list')) d.open = true;
  });
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await shootLoot(page, path.join(folder, `${name}-${width}.png`));
  }
}

// ---------- The merge page ----------

let sampled = false;

async function sample(browser, url, folder) {
  const problems = [];
  const r = {};
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  try {
    const page = await context.newPage();
    watch(page, problems, 'merge page');
    const log = path.join(folder, 'loot-sample', `eqlog_${ME}_test.txt`);
    writeLog(log, A);
    const idle = () => page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 600000 });
    await page.goto(url);
    await page.waitForSelector('#engine', { state: 'hidden', timeout: 120000 });
    await page.setInputFiles('#pick-files', [log]);
    await idle();
    await page.selectOption('#reference', ME);
    await idle();
    // The raid the page suggests: from the raid join to the log's last line, which holds all of raid A's loot.
    r.window = `${await page.inputValue('#start')} – ${await page.inputValue('#end')}`;
    await page.click('#build');
    await page.waitForSelector('#report', { state: 'visible', timeout: 600000 });
    await idle();
    await showView(page, 'loot');
    await lootShown(page);
    r.view = await page.evaluate(readLoot);
    problems.push(...compare(r.view, VIEW_A, 'raid A'));
    await setLimit(page, 1);
    const limited = await page.evaluate(readLoot);
    r.limited = limited.players;
    problems.push(...compare({ players: r.limited, junk: limited.junk }, { players: LIMITED_A.players }, 'raid A with a need limit of 1'));
    await lootShots(page, folder, 'loot-sample');
  } catch (e) {
    problems.push(e.message.split('\n')[0]);
  } finally {
    await context.close();
  }
  return { r, problems };
}

// The case's own Loot view against Tools/local-data/loot.json's "forge" entry for it, if any:
// { "neverLooted": ["hh:mm:ss|Player|Item|How", ...], "looted": [...] }. Each row of the never-looted list is read as its
// first four cells; those named in neverLooted must be there, those in looted must not.
async function ownCase(page, caseName) {
  if (!fs.existsSync(PRIVATE)) return null;
  const want = JSON.parse(fs.readFileSync(PRIVATE, 'utf8').replace(/^\uFEFF/, '')).forge?.[caseName];
  if (!want) return null;
  const problems = [];
  await showView(page, 'loot');
  await lootShown(page);
  const rows = await page.locator('#loot-not-looted tbody tr').evaluateAll((trs) => trs.map((tr) =>
    [...tr.cells].slice(0, 4).map((td) => td.textContent.replace(/\s+/g, ' ').trim()).join('|')));
  for (const row of want.neverLooted ?? []) if (!rows.includes(row)) problems.push(`the never-looted list leaves out ${row}`);
  for (const row of want.looted ?? []) if (rows.includes(row)) problems.push(`the never-looted list has ${row}, which was looted`);
  return { r: { neverLooted: rows.length }, problems };
}

async function checkForge(page, folder, caseName) {
  const problems = [];
  const r = {};
  if (!sampled) {
    sampled = true;
    const done = await sample(page.context().browser(), new URL('index.html', page.url()).href, folder);
    r.sample = done.r;
    problems.push(...done.problems);
  }
  // Every case's own Loot view, whatever it holds, must not draw a missing value as text.
  await showView(page, 'loot');
  await lootShown(page);
  problems.push(...compare({ junk: (await page.evaluate(readLoot)).junk }, {}, 'its Loot view'));
  const own = await ownCase(page, caseName);
  if (own) {
    r.own = own.r;
    problems.push(...own.problems);
  }
  return { r, problems };
}

// ---------- The raid pages ----------

// Runs in the page: loot.html as rows of text.
function readAcross() {
  const text = (node) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const status = document.getElementById('lr-status');
  return {
    status: `${status.dataset.state}|${text(status)}`,
    boxes: ['lr-from', 'lr-to', 'lr-item', 'lr-person'].map((id) => document.getElementById(id).value).join('|'),
    cards: Object.fromEntries([...document.querySelectorAll('#lr-cards .metric')].map((m) =>
      [text(m.querySelector('.label')), text(m.querySelector('.value'))])),
    old: text(document.getElementById('lr-old')),
    hint: text(document.querySelector('#lr-people p.hint')),
    people: [...document.querySelectorAll('#lr-people-table tbody tr')].map((tr) =>
      ['person', 'raids', 'needs', 'runes', 'keys', 'never'].map((k) => tr.dataset[k]).join('|')),
    items: [...document.querySelectorAll('#lr-items .lr-item')].map((x) => `${x.dataset.item}|${x.dataset.has}|${x.dataset.missing}`),
    noItems: text(document.querySelector('#lr-items .notice')),
    never: [...document.querySelectorAll('#lr-never-table tbody tr')].map((tr) => [...tr.cells].map(text).join('|')),
    noNever: text(document.querySelector('#lr-never .notice')),
    raids: [...document.querySelectorAll('#lr-raids-table tbody tr')].map((tr) =>
      `${text(tr.cells[0])}|${tr.dataset.state}|${text(tr.cells[2])}|${text(tr.cells[3])}`),
    // Spell runes by class: each cell's lines joined by " / ".
    runesHead: text(document.querySelector('#lr-runes h2')),
    runes: [...document.querySelectorAll('#lr-runes-table tbody tr')].map((tr) => [...tr.cells].map((td) =>
      td.querySelector(':scope > div') ? [[...td.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(''),
        ...[...td.children].map(text)].map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' / ') : text(td)).join('|')),
    runesData: [...document.querySelectorAll('#lr-runes-table tbody tr')].map((tr) =>
      ['person', 'class', 'got', 'can', 'left'].map((k) => tr.dataset[k]).join('|')),
    runesTitles: [...document.querySelectorAll('#lr-runes-table td.lr-class')].map((td) => td.title),
    runesOld: text(document.getElementById('lr-runes-old')),
    runesEarly: text(document.getElementById('lr-runes-early')),
    ids: Object.fromEntries([...document.querySelectorAll('#lr-raids-table tbody tr')].map((tr) => [tr.dataset.raid, tr.dataset.state])),
    // Words a missing value turns into when it's drawn, read text node by text node and title by title.
    junk: [status, document.getElementById('lr-results')].flatMap((root) => {
      const found = [];
      const words = (s) => found.push(...(s.match(/\b(?:null|undefined|NaN)\b/g) ?? []));
      for (const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); walk.nextNode();) words(walk.currentNode.data);
      for (const node of root.querySelectorAll('[title]')) words(node.title);
      return found;
    })
  };
}

// loot.html once it has shown what the address says.
async function across(page, hash) {
  if (hash !== null) await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForFunction(() => document.getElementById('lr-results').dataset.hash === location.hash &&
    ['ready', 'partial', 'error'].includes(document.getElementById('lr-status').dataset.state) &&
    document.getElementById('lr-runes')?.dataset.state !== 'working', null, { timeout: 120000 });
  const seen = await page.evaluate(readAcross);
  seen.hash = await page.evaluate(() => location.hash);
  return seen;
}

async function checkRaids({ browser, base, api, code, folder }) {
  const problems = [];
  const r = {};
  fs.mkdirSync(folder, { recursive: true });
  const call = async (method, route, body, headers = {}) => {
    const response = await fetch(`${api}/${route}`, { method,
      headers: { 'X-Forwarded-For': ADDRESS, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const made = [];
  try {
    // Start both raid pages and send each its log, zipped as the page would.
    for (const raid of [A, B]) {
      const log = path.join(folder, raid.name, `eqlog_${ME}_test.txt`);
      writeLog(log, raid);
      const zip = path.join(folder, raid.name, `eqlog_${ME}_test.zip`);
      fs.rmSync(zip, { force: true });
      execFileSync('pwsh', ['-NoProfile', '-Command', `Compress-Archive -LiteralPath '${log}' -DestinationPath '${zip}'`]);
      const created = await call('POST', 'raids', { title: raid.title, listed: true, reference: ME, start: raid.start, end: raid.end },
        { 'X-Create-Code': code });
      made.push({ raid, id: created.id, token: created.editToken });
      const bytes = fs.readFileSync(zip);
      const [y, m, d] = raid.day.split('-').map(Number);
      const ticket = await call('POST', `raids/${created.id}/uploads`, { name: ME, fileName: path.basename(zip), size: bytes.length,
        utcOffset: -new Date(y, m - 1, d, 20).getTimezoneOffset() });
      const put = await fetch(ticket.url, { method: 'PUT', headers: { 'x-ms-blob-type': 'BlockBlob' }, body: bytes });
      if (!put.ok) throw new Error(`sending raid ${raid.name.toUpperCase()}'s zip: ${put.status}`);
      await call('POST', `raids/${created.id}/uploads/${ticket.id}/confirm`, {});
    }
    // Both merged, and what they stored.
    const until = Date.now() + 900000;
    for (const m of made) {
      for (;;) {
        const view = await call('GET', `raids/${m.id}`);
        const done = view.uploads.every((u) => u.state === 'ready' || u.state === 'rejected');
        if (view.status === 'ready' && done && view.results?.base) {
          m.base = view.results.base;
          for (const u of view.uploads.filter((x) => x.state === 'rejected')) problems.push(`raid ${m.raid.name.toUpperCase()}'s log was rejected: ${u.message}`);
          break;
        }
        if (view.status === 'failed' || Date.now() > until) throw new Error(`raid ${m.raid.name.toUpperCase()} didn't merge: ${view.status} ${view.message ?? ''}`);
        await wait(2000);
      }
      const loot = await (await fetch(`${m.base}loot.json`)).json();
      const manifest = await (await fetch(`${m.base}manifest.json`)).json();
      const classes = manifest.classes ? await (await fetch(`${m.base}classes.json`)).json() : null;
      const stored = {
        kinds: loot.kinds,
        notLooted: (loot.notLooted ?? []).map((n) => [n.time, n.player, n.item, n.count, n.method, n.source].join('|')),
        settles: (loot.groups ?? []).flatMap((g) => g.items ?? []).filter((x) => x.settles > 0)
          .map((x) => [x.time, x.player, x.item, x.settles].join('|')),
        roster: manifest.roster,
        classes
      };
      r[`stored${m.raid.name.toUpperCase()}`] = stored;
      problems.push(...compare(stored, { kinds: { spellRunes: RUNES, keys: KEYS, keySuffix: ' Key', runeRewards: REWARDS },
        ...STORED[m.raid.name] }, `raid ${m.raid.name.toUpperCase()}'s stored files`));
    }
    const [a, b] = made;

    // raid.html: raid A's Loot tab, then with the need limit, then as a raid merged before.
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
      const page = await context.newPage();
      watch(page, problems, 'raid.html');
      await page.route((url) => url.href === `${a.base}loot.json`, withTrashWarning);
      await page.goto(`${base}raid.html#${a.id}`);
      await page.waitForSelector('#report', { state: 'visible', timeout: 120000 });
      await showView(page, 'loot');
      await lootShown(page);
      r.raidPage = await page.evaluate(readLoot);
      problems.push(...compare(r.raidPage, VIEW_A, 'raid.html, raid A'));
      const classesA = await checkStoredClasses(page, r.storedA?.classes);
      r.raidPageClasses = classesA.r;
      problems.push(...classesA.problems.map((p) => `raid A's stored classes.json: ${p}`));
      await setLimit(page, 1);
      const limited = await page.evaluate(readLoot);
      r.raidPageLimited = limited.players;
      problems.push(...compare({ players: r.raidPageLimited, junk: limited.junk }, { players: LIMITED_A.players },
        'raid.html, raid A with a need limit of 1'));
      await lootShots(page, folder, 'loot-raid');
      await page.check('#loot-everything');
      await page.waitForSelector('#loot-body .loot-group tr.unlooted:has-text("Cracked Shell")', { state: 'attached' });
      const all = await page.evaluate(readLoot);
      problems.push(...compare(all, { never: VIEW_A.never }, 'raid.html, showing trash'));
      await page.uncheck('#loot-everything');

      const old = await context.newPage();
      watch(old, problems, 'raid.html, raid A merged before');
      await old.route((url) => url.href === `${a.base}loot.json`, (route) => mergedBefore(route));
      await old.goto(`${base}raid.html#${a.id}`);
      await old.waitForSelector('#report', { state: 'visible', timeout: 120000 });
      await showView(old, 'loot');
      await lootShown(old);
      r.raidPageOld = await old.evaluate(readLoot);
      problems.push(...compare(r.raidPageOld, OLD_A, 'raid.html, raid A merged before'));
      await shootLoot(old, path.join(folder, 'loot-raid-old.png'));

      // Raid A's loot.json with a Cleric given a single Lesser reward line, then without the reward lines.
      for (const [name, change, want] of [
        ['over', (json) => { json.kinds.runeRewards.lines.Cleric = [6, 1, 6, 6, 6]; }, OVER_A],
        ['nolines', (json) => { delete json.kinds.runeRewards; }, NOLINES_A]]) {
        const changed = await context.newPage();
        watch(changed, problems, `raid.html, raid A (${name})`);
        await changed.route((url) => url.href === `${a.base}loot.json`, async (route) => {
          const response = await route.fetch();
          const json = await response.json();
          change(json);
          await route.fulfill({ response, json });
        });
        await changed.goto(`${base}raid.html#${a.id}`);
        await changed.waitForSelector('#report', { state: 'visible', timeout: 120000 });
        await showView(changed, 'loot');
        await lootShown(changed);
        const seen = await changed.evaluate(readLoot);
        r[`raidPage${name[0].toUpperCase()}${name.slice(1)}`] = seen.players;
        problems.push(...compare({ players: seen.players, junk: seen.junk }, want, `raid.html, raid A (${name})`));
        if (name === 'over') await shootLoot(changed, path.join(folder, 'loot-raid-over.png'));
        await changed.close();
      }
      await context.close();
    }

    // loot.html, in a browser that hasn't set a need limit or ignored items.
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
      const page = await context.newPage();
      watch(page, problems, 'loot.html');
      await page.route((url) => url.href === `${a.base}loot.json`, withTrashWarning);
      const asked = catalogReads(page);
      await page.goto(`${base}loot.html`);
      r.across = {};
      for (const [name, hash, want] of ACROSS_VIEWS) {
        const seen = await across(page, name === 'first' ? null : hash);
        r.across[name] = seen;
        if (name !== 'first' && seen.hash !== hash) problems.push(`loot.html (${name}): the address is ${seen.hash}, not ${hash}`);
        problems.push(...compare(seen, want, `loot.html (${name})`));
        if (name === 'range') {
          for (const width of [1280, 1920]) {
            await page.setViewportSize({ width, height: 1000 });
            await page.screenshot({ path: path.join(folder, `loot-across-${width}.png`), fullPage: true });
          }
          await page.setViewportSize({ width: 1280, height: 1000 });
        }
      }
      // Typing an item: the address follows (replaced, not added to the history), and so does what is shown.
      await across(page, RANGE);
      const typed = `${RANGE}&item=Key`;
      await page.fill('#lr-item', 'Key');
      await page.waitForFunction((h) => location.hash === h, typed, { timeout: 30000 })
        .catch(() => problems.push('loot.html: typing Key in the item box didn\'t change the address'));
      r.across.typed = await across(page, null);
      problems.push(...compare(r.across.typed, TYPED, 'loot.html (typed Key)'));
      // Any date: every listed raid is read, the other checks' too; none may fail.
      r.across.all = await across(page, '#from=');
      for (const m of made) {
        if (r.across.all.ids[m.id] !== 'ok') problems.push(`loot.html (any date): raid ${m.raid.name.toUpperCase()} is ${r.across.all.ids[m.id] ?? 'not read'}`);
      }
      const failed = Object.entries(r.across.all.ids).filter(([, state]) => state === 'failed');
      if (failed.length) problems.push(`loot.html (any date): ${failed.length} raids couldn't be read`);
      if (!r.across.all.status.startsWith('ready|')) problems.push(`loot.html (any date) says ${r.across.all.status}`);
      problems.push(...compare(r.across.all, {}, 'loot.html (any date)'));
      r.across.catalogPieces = asked.length;
      problems.push(...noCatalog(asked, 'loot.html'));
      await context.close();
    }

    // loot.html with raid A merged before spell runes, keys and never-looted items were kept, then raid B before loot was.
    for (const [name, want, noLoot] of [['old', ACROSS_OLD, false], ['noloot', ACROSS_NOLOOT, true]]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
      const page = await context.newPage();
      watch(page, problems, `loot.html (${name})`, noLoot ? /status of 404/ : null);
      const asked = catalogReads(page);
      await page.route((url) => url.href === `${a.base}loot.json`, (route) => mergedBefore(route));
      if (noLoot) {
        await page.route((url) => url.href === `${b.base}loot.json`, (route) =>
          route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' }));
      }
      await page.goto(`${base}loot.html${RANGE}`);
      const seen = await across(page, null);
      r.across[name] = seen;
      problems.push(...compare(seen, want, `loot.html (${name})`));
      problems.push(...noCatalog(asked, `loot.html (${name})`));
      await page.screenshot({ path: path.join(folder, `loot-across-${name}.png`), fullPage: true });
      await context.close();
    }

    // loot.html with raid B's classes.json naming classes from a raid dump and its loot.json giving a Cleric a single
    // Lesser reward line.
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
      const page = await context.newPage();
      watch(page, problems, 'loot.html (classes)');
      const asked = catalogReads(page);
      await page.route((url) => url.href === `${b.base}classes.json`, (route) =>
        route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
          body: JSON.stringify(B_CLASSES) }));
      await page.route((url) => url.href === `${b.base}loot.json`, async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        json.kinds.runeRewards.lines.Cleric = [6, 1, 6, 6, 6];
        await route.fulfill({ response, json });
      });
      await page.goto(`${base}loot.html${RANGE}`);
      const seen = await across(page, null);
      r.across.classes = seen;
      problems.push(...compare(seen, ACROSS_CLASSES, 'loot.html (classes)'));
      problems.push(...noCatalog(asked, 'loot.html (classes)'));
      await page.locator('#lr-runes').screenshot({ path: path.join(folder, 'loot-across-classes.png') });
      await context.close();
    }

    // loot.html with both raids' classes.json as kept before the raid server told classes: the spell catalog then.
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
      const page = await context.newPage();
      watch(page, problems, 'loot.html (early)');
      const asked = catalogReads(page);
      for (const m of made) {
        await page.route((url) => url.href === `${m.base}classes.json`, (route) =>
          route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
            body: JSON.stringify(EARLY[m.raid.name]) }));
      }
      await page.goto(`${base}loot.html${RANGE}`);
      const seen = await across(page, null);
      r.across.early = { ...seen, catalogPieces: asked.length };
      problems.push(...compare(seen, ACROSS_EARLY, 'loot.html (early)'));
      if (!asked.length) problems.push('loot.html (early): the spell catalog wasn\'t read for the classes kept as spell names');
      await page.locator('#lr-runes').screenshot({ path: path.join(folder, 'loot-across-early.png') });
      await context.close();
    }
  } catch (e) {
    problems.push(e.message.split('\n')[0]);
  } finally {
    for (const m of made) {
      await call('DELETE', `raids/${m.id}`, null, { 'X-Edit-Token': m.token })
        .catch((e) => problems.push(`deleting raid ${m.raid.name.toUpperCase()}: ${e.message}`));
    }
  }
  return { r, problems };
}

// The classes a raid's classes.json holds (the raid server's, Core/RaidClasses.cs) against those classes.js works out on
// its raid page for the whole raid, from the raid dumps and the spells cast: the same raiders, each with the same class
// and, inferred, the same votes out of the same number of class spells.
async function checkStoredClasses(page, stored) {
  const problems = [];
  if (!stored?.raiders) return { r: null, problems: ['the raid stored no classes.json with its raiders\' classes'] };
  const told = (c) => c.dump || c.source === 'dump' ? `${c.code} from raid dump` : `${c.code} ${c.votes} of ${c.of}`;
  const page0 = await page.evaluate(async () => {
    const known = window.ForgeClasses?.of(window.ForgeViews.segments.breakdown());
    if (!known) return null;
    await known.promise;
    return [...known.result].filter(([, c]) => c).map(([name, c]) => [name, c]);
  });
  if (!page0) return { r: null, problems: ['the raid page works out no classes'] };
  const seen = Object.fromEntries(page0.map(([name, c]) => [name, told(c)]).sort((x, y) => x[0].localeCompare(y[0])));
  const want = Object.fromEntries(Object.entries(stored.raiders).map(([name, c]) => [name.toLowerCase(), told(c)])
    .sort((x, y) => x[0].localeCompare(y[0])));
  for (const name of new Set([...Object.keys(seen), ...Object.keys(want)])) {
    if (seen[name] !== want[name]) problems.push(`${name} is ${want[name] ?? 'not there'} in it, but ${seen[name] ?? 'not told'} on the raid page`);
  }
  return { r: { raiders: Object.keys(want).length, inferred: Object.values(want).filter((x) => !x.endsWith('raid dump')).length },
    problems: problems.slice(0, 10) };
}

module.exports = { checkForge, checkRaids, checkStoredClasses };
