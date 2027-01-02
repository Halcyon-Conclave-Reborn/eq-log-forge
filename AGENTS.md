# Working on EQ Log Forge

EQ Log Forge merges several EverQuest raiders' logs into one deduplicated master log and shows the raid as a report:
the merge page and shared raid pages on GitHub Pages, backed by an Azure Functions app. `README.md` has the details;
this file is the short version of the rules and the checks. If `local/HANDOFF.md` exists (git-ignored), read it first:
it holds this PC's setup and the work in progress.

## Product rules
- **EverQuest, the Teek server** (level cap 90, House of Thule), not WoW and not EverQuest Legends. Warcraft Logs is
  only a layout reference: never copy WoW-only ideas (for example "Active %": EQ fights have long quiet stretches).
- Logs have no hit points, mana, hate, positions or gear. Never invent them, and word guesses honestly ("took 3 hits
  from", "likely pulled aggro", "inferred").
- Bosses are the game's raid bosses (`Core\RaidNames.Data.cs`). Named mobs outside the game's raids are trash.
- The owner isn't a programmer and the readers are guild members: page text is plain, friendly English.
- **Privacy.** Clips keep only what `EqParser` parses (`RaidClip`), and the server filters every clip again with the
  same code. Never keep tells, group/guild/raid/channel/OOC/auction chat, or anything a player typed. A player's
  name inside a game message is fine; their messages are not. A newly kept line must be the game's own exact
  message. When kept lines change, update together: `README.md`, `KEPT` in `WebForge\wwwroot\send.js`, and the hints in
  `raid.html` and `raids.html`.
- The merge page (`index.html`) makes no network requests (its CSP). Raid pages may reach only the API and storage
  named in `raid-config.js` and in their CSP (`RaidPagesTests` checks they agree). No external libraries or CDNs;
  charts are SVG or canvas.
- **Never commit real character names, log file names or paths.** Tests and examples use made-up names. Real logs
  are read through git-ignored `Tools\local.json` and `Tools\local-data\` (copy `Tools\local.example.json`).
- Spell data (`Core\SpellTable.bin`, `Core\SpellEffects.bin`, `Core\MezSpells.txt`, `Core\CharmSpells.txt`,
  `WebForge\wwwroot\spells\`, `Server\SpellClasses.bin`) is Daybreak's, not MIT; rebuild it with `Tools\SpellTable`
  (README), which credits rumstil/eqspellparser. So is the spell rune reward lines table (`RuneRewards` in
  `Core\LootKinds.cs`), typed in from Allakhazam's Spensur quests.

## Layout
- `Core\`: parsing (`EqParser`), merging (`Raid`), and the plain C# records behind every view.
- `Cli\`, `Desktop\` (WPF), `Clipper\` (EQ Log Clipper): Windows tools on Core.
- `WebForge\`: Core as WebAssembly in a Web Worker (`Bridge.<Area>.cs`) plus the pages in `wwwroot\`.
- `Server\`: Azure Functions (.NET 10 isolated): the raid API and the queue job that merges a raid's clips with Core
  and writes the same JSON the Bridge returns (`Builder.cs`). `infra\main.bicep` describes its Azure resources.
- `Tests\` (MSTest), `Tools\web-e2e\` (headless Edge checks), `Tools\SpellTable`, `Tools\RaidNames.cs`.

## Build and test
- .NET 10 (`global.json`). If the machine-wide `dotnet` is older, point `DOTNET_ROOT` and `PATH` at a .NET 10 SDK.
- `dotnet test Tests`. With `FORGE_AZURITE` set to an Azurite connection string, the storage tests run too.
- Web build: `dotnet publish WebForge -c Release -o <folder>` compiles ahead of time (about 2 minutes, needs the
  `wasm-tools` workload); add `-p:RunAOTCompilation=false` for a quick build while working. Delete `WebForge\bin` and
  `WebForge\obj` when switching between the two.
- Browser checks (Node 22+, `cd Tools\web-e2e; npm install`, Edge): `node Tools\web-e2e\<script>.cjs <wwwroot>
  <output folder>`. Every run must end with `problems: []`.
  - Without a backend: `forge.cjs` (merges must be byte-identical to the CLI's; it also runs most view modules) and
    `send.cjs` (clips must be byte-identical to `EQLogClipper.exe`'s). Build `Cli` and `Clipper` in Release first.
  - Against a local backend (Azurite + `func host start`, README "Locally"): `raidpages.cjs`, `others.cjs`,
    `relog.cjs`, `partial.cjs`. Use fresh Azurite storage for every run (the server allows 10 new raids an hour per
    address). Several backends can run side by side on other ports with `FORGE_E2E_API`, `FORGE_E2E_STORAGE`,
    `FORGE_E2E_CONNECTION` and `FORGE_E2E_SITE_PORT`; avoid ports Chromium blocks (such as 10080).
- Before shipping: a clean ahead-of-time build and every check above. A push to `main` runs
  `.github\workflows\pages.yml` (tests, publish the pages) and `deploy-raids.yml` (the server).

## How a view fits in
- A view is `WebForge\wwwroot\<area>.js`, a classic script setting `window.ForgeViews.<area> = { show, clear }`.
  `app.js` (merge page) and `raid.js` (raid pages) each call every view's show and clear from one list.
- Its data: plain C# records in Core; a `[JSExport]` in `WebForge\Bridge.<Area>.cs` with **its own**
  `JsonSerializerContext`; `Server\Builder.cs` writes the same JSON as `<area>-N.json` per fight with a manifest flag;
  `raid.js` serves it in its engine. The stored files must equal the Bridge's answer (`raidpages.cjs` checks), a
  failure building them never fails the merge, and a raid merged before the change shows a friendly "merged before
  this existed" note, never an error.
- Page events: `forge:segments-pick` (every pick), `forge:segments-ready`, `forge:select-segments`,
  `forge:select-range` (`{ start, end, source }` on the reference clock) and `forge:open` (`{ tab, ...params }`).
  `ForgeViews.segments.breakdown()` gives the current pick.
- Shared files (`Builder.cs`, `raid.js`, `app.js`, `worker.js`, `tabs.js`, `index.html`, `raid.html`, `style.css`,
  `forge.cjs`, `raidpages.cjs`, the README): small, append-only edits. Style goes in a `/* <area> */` section at the
  end of `style.css`; a check goes in its own `Tools\web-e2e\<area>.cjs` called from `forge.cjs` and `raidpages.cjs`.
  Use view-specific class names and data attributes: the checks read the page broadly, and a reused marker from
  another view breaks them.
- Look at the result in headless Edge at 1280 and 1920 wide and fix anything cramped or unclear; keep the dark theme.

## Working in parallel
Agents work in git worktrees (one branch each) with their own ports and temp folders, commit but don't push, and
stop only the processes they started. Add focused tests for new Core logic, with made-up names.
