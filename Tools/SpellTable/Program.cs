// Reads a raider's own EverQuest spell files (spells_us.txt, spells_us_str.txt and, if present, dbstr_us.txt) and writes
//   Core/SpellTable.bin: the spell messages Forge reads logs with, and each spell family's duration, cast time and
//     whether it helps (embedded in Core, so every merge has it);
//   Core/SupportSpells.bin: the group spells, the procs and extra damage they give and the mass buffs, for the Support
//     tab and group finding (SupportSpells.cs; embedded in Core too);
//   WebForge/wwwroot/spells/*.js: the catalog the web pages load one piece at a time when a view describes a spell
//     (wwwroot/spells.js): classes and levels, duration, target, resist, messages and what each effect does;
//   Server/SpellClasses.bin: the catalog's class lists alone, for the raid server to infer raiders' classes as the pages
//     do (Core/SpellClasses.cs; embedded in the Server, not Core, so the web page's engine doesn't grow);
//   Core/MezSpells.txt: the mesmerize spells and the landing messages that are theirs, for the Crowd Control tab
//     (embedded in Core, read by Core/MezSpells.cs);
//   Core/CharmSpells.txt: the charm spells and the landing messages that are theirs, so a charmed mob isn't taken for a
//     raider's pet (embedded in Core, read by Core/CharmSpells.cs).
// The data is Daybreak Game Company's; the effect descriptions come from rumstil/eqspellparser's decoder (eqspellparser/).
//   dotnet run -c Release --project Tools/SpellTable -- ["C:\Users\Public\EverQuest"] [--level 90] [--core Core/SpellTable.bin]
//     [--support Core/SupportSpells.bin] [--catalog WebForge/wwwroot/spells] [--classes Server/SpellClasses.bin]
//     [--mez Core/MezSpells.txt] [--charm Core/CharmSpells.txt]
// --level is the server's level cap (Teek, on House of Thule: 90): durations and effects are worked out at it. Raise it
// and rebuild when the cap rises.
using System.Globalization;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;
using EQSpellParser;
using Forge;

var folder = @"C:\Users\Public\EverQuest";
var core = Path.Combine("Core", "SpellTable.bin");
var support = Path.Combine("Core", "SupportSpells.bin");
var catalog = Path.Combine("WebForge", "wwwroot", "spells");
var classesPath = Path.Combine("Server", "SpellClasses.bin");
var mez = Path.Combine("Core", "MezSpells.txt");
var charm = Path.Combine("Core", "CharmSpells.txt");
var level = 90;
for (var i = 0; i < args.Length; i++)
{
    if (args[i] == "--core" && i + 1 < args.Length) core = args[++i];
    else if (args[i] == "--support" && i + 1 < args.Length) support = args[++i];
    else if (args[i] == "--catalog" && i + 1 < args.Length) catalog = args[++i];
    else if (args[i] == "--classes" && i + 1 < args.Length) classesPath = args[++i];
    else if (args[i] == "--mez" && i + 1 < args.Length) mez = args[++i];
    else if (args[i] == "--charm" && i + 1 < args.Length) charm = args[++i];
    else if (args[i] == "--level" && i + 1 < args.Length && int.TryParse(args[i + 1], out var cap) && cap is >= 1 and <= Spell.MAX_LEVEL)
        (level, i) = (cap, i + 1);
    else if (!args[i].StartsWith("--", StringComparison.Ordinal)) folder = args[i];
    else
    {
        Console.Error.WriteLine("Usage: dotnet run -c Release --project Tools/SpellTable -- [EverQuest folder] [--level N] [--core file] [--support file] [--catalog folder] [--classes file] [--mez file] [--charm file]");
        return 1;
    }
}
var spellsPath = Path.Combine(folder, "spells_us.txt");
var stringsPath = Path.Combine(folder, "spells_us_str.txt");
if (!File.Exists(spellsPath) || !File.Exists(stringsPath))
{
    Console.Error.WriteLine($"No spells_us.txt and spells_us_str.txt in {folder}.");
    return 1;
}

Spell.CasterLevel = level;
var spells = SpellParser.LoadFromFile(spellsPath);
var byId = spells.ToDictionary(s => s.ID);
// SPELLINDEX^CASTERMETXT^CASTEROTHERTXT^CASTEDMETXT^CASTEDOTHERTXT^SPELLGONE^
var texts = new Dictionary<int, (string Self, string Other, string Gone)>();
foreach (var line in File.ReadLines(stringsPath, Encoding.Latin1))
{
    var fields = line.Split('^');
    if (fields.Length >= 6 && int.TryParse(fields[0], out var id))
        texts[id] = (Text(fields[3]), Text(fields[4]), Text(fields[5]));
}
static string Text(string value) => string.IsNullOrWhiteSpace(value) ? null : value.TrimEnd();
(string Self, string Other, string Gone) Messages(Spell spell) => texts.GetValueOrDefault(spell.ID);
int? Seconds(Spell spell) => spell.DurationTicks is > 0 and < 72000 ? spell.DurationTicks * 6 : null;

// Spells a log can name: anything with a message, anything a class casts, and what a log shows cast or activated
// (every named spell; the names are what logs print).
var sources = spells.Where(s => !string.IsNullOrWhiteSpace(s.Name)).Select(s => new SpellSource(s.ID, s.Name.Trim(), Seconds(s),
    s.Beneficial, (int)Math.Ceiling(s.CastingTime), Messages(s).Self, Messages(s).Other, Messages(s).Gone)
    { PlayerSpell = !string.IsNullOrEmpty(s.ClassesLevels), CastMilliseconds = (int)Math.Round(s.CastingTime * 1000) }).ToList();
var bytes = SpellTable.Build(sources);
Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(core))!);
File.WriteAllBytes(core, bytes);
var table = SpellTable.Load(new MemoryStream(bytes));
Console.WriteLine($"{table.MessageCount:N0} messages, {table.FamilyCount:N0} spell families -> {core} ({bytes.Length:N0} bytes)");

// The catalog: one entry per spell name (the version a class casts, else the one with messages, else the newest), in
// pieces chosen by the name without its rank, so every rank of a spell is in the same piece.
var groups = spells.Where(s => s.GroupID > 0).GroupBy(s => s.GroupID).ToDictionary(g => g.Key, g => g.First().Name);
var refs = new Regex(@"\[(Spell|Group|Item|AA)\s(\d+)\]");
// Debug builds of the decoder prefix each description with the raw slot ("SPA 0 Base1=.. --- ").
string Describe(string text) => refs.Replace(text[(text.IndexOf(" --- ", StringComparison.Ordinal) is var at and >= 0 ? at + 5 : 0)..], m => m.Groups[1].Value switch
{
    "Spell" when byId.TryGetValue(int.Parse(m.Groups[2].Value), out var s) => s.Name,
    "Group" when groups.TryGetValue(int.Parse(m.Groups[2].Value), out var name) => name,
    var kind => $"{kind.ToLowerInvariant()} {m.Groups[2].Value}"
});
var names = StringComparer.OrdinalIgnoreCase;
var chosen = spells.Where(s => !string.IsNullOrWhiteSpace(s.Name))
    .GroupBy(s => s.Name.Trim(), names)
    .Select(g => g.OrderByDescending(s => !string.IsNullOrEmpty(s.ClassesLevels))
        .ThenByDescending(s => Messages(s) != default).ThenByDescending(s => s.ID).First())
    .ToList();
var entries = new Dictionary<string, object>(names);
var supportSpells = new List<SupportSource>();
foreach (var spell in chosen)
{
    var (self, other, gone) = Messages(spell);
    string[] effects = [.. spell.Slots.Where(s => s?.Desc != null).Select(s => Describe(s.Desc))];
    entries[spell.Name.Trim()] = new Entry(spell.ID, spell.Name.Trim(),
        string.IsNullOrEmpty(spell.ClassesLevels) ? null : spell.ClassesLevels,
        Seconds(spell), spell.Beneficial, Spell.FormatEnum(spell.Target),
        spell.Beneficial ? null : Spell.FormatEnum(spell.ResistType), self, other, gone, effects);
    if (SupportSource.From(spell.Name.Trim(), Spell.FormatEnum(spell.Target), spell.Beneficial, Seconds(spell), effects) is { } helps)
        supportSpells.Add(helps);
}
var supportBytes = SupportSpells.Build(supportSpells);
Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(support))!);
File.WriteAllBytes(support, supportBytes);
Console.WriteLine($"{supportSpells.Count:N0} group and mass buff spells -> {support} ({supportBytes.Length:N0} bytes)");
// The names a view may ask for that no spell has: a family without its rank, and the base Forge names numbered lines
// by ("Abundant Healing" for "Abundant Healing I" .. "L").
foreach (var spell in chosen.OrderByDescending(s => s.ID))
{
    var family = SpellBook.Family(spell.Name.Trim());
    foreach (var alias in new[] { family, Base(family) })
        if (!entries.ContainsKey(alias)) entries[alias] = new Alias(spell.Name.Trim());
}
static string Base(string family) =>
    Regex.Replace(family, @"( [IVXLC]+)+$", "") is { Length: > 0 } stripped ? stripped : family;

const int Pieces = 256;
if (Directory.Exists(catalog))
    foreach (var old in Directory.GetFiles(catalog, "*.js")) File.Delete(old);
Directory.CreateDirectory(catalog);
var json = new JsonSerializerOptions
{
    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
};
long total = 0;
foreach (var piece in entries.GroupBy(p => Piece(p.Key)).OrderBy(g => g.Key))
{
    var content = piece.OrderBy(p => p.Key, StringComparer.Ordinal)
        .ToDictionary(p => p.Key.ToLowerInvariant(), p => p.Value);
    var path = Path.Combine(catalog, $"{piece.Key:x2}.js");
    var text = $"ForgeSpells.piece({piece.Key},{JsonSerializer.Serialize<object>(content, json)});\n";
    File.WriteAllText(path, text, new UTF8Encoding(false));
    total += Encoding.UTF8.GetByteCount(text);
}
Console.WriteLine($"{chosen.Count:N0} spells, {entries.Count - chosen.Count:N0} other names -> {catalog} ({total:N0} bytes)");
var classBytes = Forge.SpellClasses.Build(entries.Select(p => (p.Key, Piece(p.Key), (p.Value as Entry)?.Classes, (p.Value as Alias)?.See)));
Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(classesPath))!);
File.WriteAllBytes(classesPath, classBytes);
Console.WriteLine($"The class lists -> {classesPath} ({classBytes.Length:N0} bytes)");

// The mez list: spell families with the game's Mesmerize effect (31) that hold their target for more than a tick (the
// blinds and flashes that last a moment, "is momentarily blinded.", are left out), each with its longest cast, longest
// duration and the message others see when it lands; and the messages others see that are mostly a mez's (most of the
// families that use them are), so a landing the table can't name a spell for (" gazes happily into space." is dozens)
// still counts. Numbered lines are also listed by the base a landing names them by ("Beam of Slumber").
var named = spells.Where(s => !string.IsNullOrWhiteSpace(s.Name) && !s.Name.Contains(" / ", StringComparison.Ordinal))
    .Select(s => (Family: SpellBook.Family(s.Name.Trim()), Spell: s)).Where(p => !Placeholder(p.Family)).ToList();
bool Mesmerizes(Spell spell) => spell.DurationTicks >= 2 && spell.Slots.Any(slot => slot?.SPA == (int)SpellEffect.Mesmerize);
string SeenByOthers(Spell spell) => Messages(spell).Other?.TrimEnd() is { Length: >= 6 } t && t[0] is ' ' or '\'' && t.Any(char.IsLetter) ? t : null;
var mezzes = named.GroupBy(p => p.Family, names).Where(g => g.Any(p => Mesmerizes(p.Spell)))
    .ToDictionary(g => g.Key, g => new Mez(g.Max(p => (int)Math.Ceiling(p.Spell.CastingTime)),
        g.Where(p => Mesmerizes(p.Spell)).Max(p => Seconds(p.Spell) ?? 0),
        g.Select(p => SeenByOthers(p.Spell)).OfType<string>().GroupBy(m => m).OrderByDescending(m => m.Count()).Select(m => m.Key).FirstOrDefault() ?? "",
        g.Any(p => !string.IsNullOrEmpty(p.Spell.ClassesLevels))), names);
var familyNames = named.Select(p => p.Family).ToHashSet(names);
foreach (var group in mezzes.Keys.GroupBy(Base, names).ToList())
    if (!familyNames.Contains(group.Key) && group.Count() > 1)
    {
        var members = group.Select(f => mezzes[f]).ToList();
        mezzes[group.Key] = new(members.Max(m => m.Cast), members.Max(m => m.Seconds),
            members.Select(m => m.Message).Distinct().Count() == 1 ? members[0].Message : "", members.Any(m => m.Player));
    }
var mezMessages = named.Select(p => (p.Family, Text: SeenByOthers(p.Spell))).Where(p => p.Text is not null)
    .GroupBy(p => p.Text!, names)
    .Select(g => (Text: g.Key, Families: g.Select(p => p.Family).Distinct(names).ToArray()))
    .Where(m => m.Families.Count(mezzes.ContainsKey) * 2 > m.Families.Length)
    .Select(m => (m.Text, Seconds: m.Families.Where(mezzes.ContainsKey).Max(f => mezzes[f].Seconds)))
    .OrderBy(m => m.Text, StringComparer.Ordinal).ToList();
var mezText = new StringBuilder();
foreach (var line in (string[])[
    "# The game's mesmerize spells and the landing messages that are theirs, for Forge's Crowd Control tab (Core/MezSpells.cs).",
    "# Daybreak Game Company's data, from a raider's own spells_us.txt and spells_us_str.txt, written by Tools/SpellTable.",
    "# spell<TAB>family<TAB>longest cast (s)<TAB>longest duration (s)<TAB>message others see when it lands",
    "# message<TAB>message others see, most of whose spells are a mez<TAB>longest duration of those (s)"])
    mezText.Append(line).Append('\n');
foreach (var (name, info) in mezzes.Where(p => p.Value.Player).OrderBy(p => p.Key, StringComparer.Ordinal))
    mezText.Append(CultureInfo.InvariantCulture, $"spell\t{name}\t{info.Cast}\t{info.Seconds}\t{info.Message}\n");
foreach (var (text, seconds) in mezMessages) mezText.Append(CultureInfo.InvariantCulture, $"message\t{text}\t{seconds}\n");
Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(mez))!);
File.WriteAllText(mez, mezText.ToString(), new UTF8Encoding(false));
Console.WriteLine($"{mezzes.Count(p => p.Value.Player):N0} mez spells, {mezMessages.Count:N0} mez messages -> {mez}");

// The charm list: spell families with the game's Charm effect (22) in every spell a class casts by that name, or, when no
// class casts one, in every spell by that name (a mob's, such as a boss mind-controlling a raider): a mob's Commanding
// Voice charms, the raiders' is a group buff ("'s eyes gleam."). Numbered lines are also listed by the base a landing
// names them by. And the messages others see that are mostly a charm's, most of the families showing one doing so when
// they charm (" has been charmed.", a mob's " has lost their mind."), so a landing too many spells share to name one
// still counts.
bool Charms(Spell spell) => spell.Slots.Any(slot => slot?.SPA == (int)SpellEffect.Charm);
bool ClassCasts(Spell spell) => !string.IsNullOrEmpty(spell.ClassesLevels);
var charms = named.GroupBy(p => p.Family, names)
    .Where(g => (g.Any(p => ClassCasts(p.Spell)) ? g.Where(p => ClassCasts(p.Spell)) : g).All(p => Charms(p.Spell)))
    .Select(g => g.Key).ToHashSet(names);
foreach (var group in charms.GroupBy(Base, names).ToList())
    if (!familyNames.Contains(group.Key) && group.Count() > 1) charms.Add(group.Key);
var charmMessages = named.Select(p => (p.Family, p.Spell, Text: SeenByOthers(p.Spell))).Where(p => p.Text is not null)
    .GroupBy(p => p.Text!, names)
    .Where(g => g.GroupBy(p => p.Family, names).ToArray() is var families &&
                families.Count(family => family.All(p => Charms(p.Spell))) * 2 > families.Length)
    .Select(g => g.Key).OrderBy(text => text, StringComparer.Ordinal).ToList();
var charmText = new StringBuilder();
foreach (var line in (string[])[
    "# The game's charm spells and the landing messages that are theirs, so Forge never takes a charmed mob for a raider's pet",
    "# (Core/CharmSpells.cs). Daybreak Game Company's data, from a raider's own spells_us.txt and spells_us_str.txt, written by",
    "# Tools/SpellTable.",
    "# spell<TAB>family",
    "# message<TAB>message others see, most of whose spells are a charm"])
    charmText.Append(line).Append('\n');
foreach (var name in charms.Order(StringComparer.Ordinal)) charmText.Append(CultureInfo.InvariantCulture, $"spell\t{name}\n");
foreach (var text in charmMessages) charmText.Append(CultureInfo.InvariantCulture, $"message\t{text}\n");
Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(charm))!);
File.WriteAllText(charm, charmText.ToString(), new UTF8Encoding(false));
Console.WriteLine($"{charms.Count:N0} charm spells, {charmMessages.Count:N0} charm messages -> {charm}");
return 0;

static bool Placeholder(string family) =>
    family.StartsWith("N/A", StringComparison.Ordinal) || family.StartsWith("NA ", StringComparison.Ordinal) ||
    family.Split(' ').Any(word => word.Equals("Test", StringComparison.OrdinalIgnoreCase));

// FNV-1a (32-bit) over the lower-cased name without its rank; wwwroot/spells.js computes the same.
static int Piece(string name)
{
    var hash = 2166136261u;
    foreach (var c in SpellBook.Family(name).ToLowerInvariant()) hash = (hash ^ c) * 16777619u;
    return (int)(hash % Pieces);
}

sealed record Entry(int Id, string Name, string Classes, int? Duration, bool Beneficial, string Target, string Resist,
    string Self, string Other, string Gone, string[] Effects);

sealed record Alias(string See);

sealed record Mez(int Cast, int Seconds, string Message, bool Player);
