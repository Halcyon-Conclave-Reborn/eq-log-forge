namespace Forge;

public static class Sample
{
    public static readonly DateTime Start = new(2026, 12, 27, 19, 0, 0);
    public static readonly LogSource[] Sources = new[] { "Aria", "Borin", "Calen" }
        .Select(name => new LogSource($"eqlog_{name}_teek_sample.txt", null, name, "teek")).ToArray();

    public static Raid Build(string reference, DateTime start, DateTime end, CancellationToken token = default)
    {
        if (start >= end || end - start > TimeSpan.FromHours(24))
            throw new ArgumentException("Choose a window up to 24 hours long.");
        List<Capture> logs = [];
        foreach (var source in Sources)
        {
            List<Observation> events = [];
            int shift = source.Character switch { "Borin" => 4, "Calen" => -2, _ => 0 };
            void See(int second, string text)
            {
                var e = EqParser.Parse(Start.AddSeconds(second + shift), events.Count + 1, source.Character, text);
                events.Add(e ?? throw new InvalidDataException("Unsupported sample event: " + text));
            }
            See(2, "You have entered The Great Divide.");
            foreach (var player in Sources) See(5, $"{player.Character} joined the raid.");
            for (var pull = 0; pull < 3; pull++)
            {
                var target = pull switch { 0 => "a frost giant", 1 => "a storm giant", _ => "a stone guardian" };
                int t = 10 + pull * 240;
                if (source.Character == "Aria" && pull == 1)
                {
                    See(160, "You have returned to your bind point.");
                    See(161, "LOADING, PLEASE WAIT...");
                    See(175, "You have entered The Plane of Knowledge.");
                    See(t + 150, "You regain some experience from resurrection.");
                    See(t + 151, "LOADING, PLEASE WAIT...");
                    See(t + 165, "You have entered The Great Divide.");
                    continue;
                }
                See(t, $"Targeted (NPC): {target}");
                for (var i = 0; i < 140; i += 2)
                {
                    if (source.Character == "Borin" && i == 36)
                        See(t + i, pull switch
                        {
                            0 => "You flee in panic.",
                            1 => "You lose control of yourself.",
                            _ => "You have been charmed."
                        });
                    if (source.Character == "Borin" && i == 60)
                        See(t + i, pull switch
                        {
                            0 => "You are no longer afraid.",
                            1 => "You regain control of yourself.",
                            _ => "You are no longer charmed."
                        });
                    if (source.Character == "Borin" && i is >= 36 and < 60) continue;
                    See(t + i, $"Borin slashes {target} for {1000 + t + i} points of damage.");
                    See(t + i, $"{target} hits Borin for {402 + t + i} points of damage.");
                    if (pull != 1 && (source.Character != "Calen" || i % 6 == 0))
                        See(t + i + (i == 24 && shift == 4 ? 1 : 0),
                            $"Aria hit {target} for {800 + t + i} points of fire damage by Flame.");
                    See(t + i + 1, $"Calen healed Borin for {150 + t + i} hit points by Remedy.");
                }
                if (pull == 0) See(t + 139, $"Aria was slain by {target}!");
                See(t + 140, $"{target} was slain by Borin!");
            }
            logs.Add(new(source, events));
        }
        var result = Merger.Merge(logs, reference, start, end, token);
        return new("teek", reference, start, end, Sources, result, Raid.GetBoundaries(logs, result, start, end));
    }
}
