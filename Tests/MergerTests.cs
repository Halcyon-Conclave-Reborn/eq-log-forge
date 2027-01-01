using Forge;

namespace Forge.Tests;

[TestClass]
public class MergerTests
{
    private static readonly DateTime Zero = new(2026, 1, 1);

    private static Observation Hit(int second, string key, EventKind kind = EventKind.Damage) =>
        new(Zero.AddSeconds(second), 0, kind, "A", "Boss", 1, key, key);

    private static Capture Log(string name, params Observation[] events) =>
        new(new(name, null, name, "Server"), events.Select((e, i) => e with { Line = i + 1 }).ToArray());

    private static Observation[] Sync(int second, string prefix = "sync") =>
        [Hit(second, prefix + "1"), Hit(second + 1, prefix + "2"), Hit(second + 2, prefix + "3", EventKind.Heal)];

    private static Reconstruction Merge(params Capture[] captures) =>
        Merger.Merge(captures, "A", Zero, Zero.AddMinutes(10), default);

    [TestMethod]
    public void OneSecondMatchesFollowingALearnedClockLeanAreNotUncertain()
    {
        // B's PC runs a fraction of a second ahead, so shared events often land a second later in B's log.
        List<Observation> a = [.. Sync(0)], b = [.. Sync(0)];
        for (var i = 0; i < 20; i++)
        {
            a.Add(Hit(10 + 5 * i, $"lean{i}", EventKind.Defense));
            b.Add(Hit(11 + 5 * i, $"lean{i}", EventKind.Defense));
        }
        a.Add(Hit(200, "against", EventKind.Defense));
        b.Add(Hit(199, "against", EventKind.Defense));
        var result = Merge(Log("A", [.. a]), Log("B", [.. b]));
        var lean = result.Leans.Single();
        Assert.AreEqual(("A", "B", 20, 1, true), (lean.Early, lean.Late, lean.Agree, lean.Against, lean.Learned));
        Assert.AreEqual(20, result.Events.Count(e => e.LeanMatch && !e.Uncertain && e.Witnesses.Count == 2));
        Assert.IsTrue(result.Events.Single(e => e.Representative.Signature == "against").Uncertain);

        // Too few matches teach nothing.
        var few = Merge(Log("A", [.. a.Take(13)]), Log("B", [.. b.Take(13)]));
        Assert.IsFalse(few.Leans.Single().Learned);
        Assert.AreEqual(10, few.Events.Count(e => e.Uncertain));
    }

    [TestMethod]
    public void IndirectOverlapRecoversMissingFightAndTrimsAfterCorrection()
    {
        var a = Log("A", Sync(0));
        var b = Log("B", [.. Sync(60), .. Sync(90, "bridge")]);
        var c = Log("C", [.. Sync(-90, "bridge"), Hit(-121, "before"), Hit(-60, "open"),
            Hit(-59, "zone", EventKind.Zone), Hit(-59, "cast", EventKind.Cast),
            Hit(-58, "end", EventKind.Death), Hit(-57, "after")]);
        var result = Merger.Merge([c, a, b], "a", Zero, Zero.AddSeconds(62), default);
        Assert.AreEqual(-60, result.Alignments.Single(x => x.Character == "B").Offset);
        Assert.AreEqual(120, result.Alignments.Single(x => x.Character == "C").Offset);
        CollectionAssert.AreEqual(new[] { "open", "cast", "end" },
            result.Events.Skip(6).Select(x => x.Representative.Signature).ToArray());
        Assert.AreEqual(Zero.AddSeconds(60), result.Events[6].Time);
    }

    [TestMethod]
    public void YesterdayCannotOverruleAnInWindowClock()
    {
        var a = Log("A", Sync(0));
        var b = Log("B", [.. Sync(-3600, "yesterday"), .. Sync(0), .. Sync(20, "shared")]);
        var c = Log("C", [.. Sync(-3400, "yesterday"), .. Sync(30, "shared"), Hit(100, "recovered")]);
        var result = Merge(a, b, c);
        Assert.AreEqual(-10, result.Alignments[2].Offset);
        Assert.AreEqual(Zero.AddSeconds(90), result.Events[^1].Time);
    }

    [TestMethod]
    public void ExactSlotsPrecedeAdjacentMatchesAndPreserveLineOrder()
    {
        var result = Merge(Log("A", [.. Sync(0), Hit(10, "x"), Hit(10, "other"), Hit(10, "x")]),
            Log("B", [.. Sync(5), Hit(15, "x"), Hit(16, "x")]),
            Log("C", [.. Sync(0), Hit(11, "x"), Hit(12, "x")]));
        var rows = result.Events.Skip(3).ToArray();
        CollectionAssert.AreEqual(new[] { "x", "other", "x", "x" },
            rows.Select(x => x.Representative.Signature).ToArray());
        Assert.IsFalse(rows[0].Uncertain);
        Assert.AreEqual(2, rows[0].Witnesses.Count);
        Assert.IsTrue(rows[2].Uncertain);
        Assert.AreEqual(3, rows[2].Witnesses.Count);
        Assert.AreEqual(Zero.AddSeconds(12), rows[3].Time);
    }

    [TestMethod]
    public void MissingSameSecondLinesStayBetweenSharedLines()
    {
        var result = Merge(Log("A", [.. Sync(0), Hit(10, "first"), Hit(10, "last")]),
            Log("B", [.. Sync(0), Hit(10, "first"), Hit(10, "middle"), Hit(10, "last")]));
        CollectionAssert.AreEqual(new[] { "first", "middle", "last" },
            result.Events.Skip(3).Select(x => x.Representative.Signature).ToArray());
    }

    [TestMethod]
    public void AdjacentDisjointWitnessesNeverChainOrReplaceReferenceTime()
    {
        var result = Merge(Log("A", [.. Sync(0), Hit(11, "x")]),
            Log("B", [.. Sync(0), Hit(10, "x")]), Log("C", [.. Sync(0), Hit(12, "x")]));
        var rows = result.Events.Skip(3).ToArray();
        Assert.AreEqual(2, rows.Length);
        Assert.AreEqual(Zero.AddSeconds(11), rows[0].Time);
        Assert.AreEqual("A", rows[0].Witnesses[0].Character);
        Assert.AreEqual(2, rows[0].Witnesses.Count);
        Assert.IsTrue(rows[0].Uncertain);
        Assert.IsFalse(rows[1].Uncertain);
    }

    [TestMethod]
    public void JitterIsToleratedButASecondClockRegimeIsExcluded()
    {
        var a = Log("A", [.. Sync(0), .. Sync(50, "later")]);
        var b = Log("B", Hit(5, "sync1"), Hit(7, "sync2"), Hit(7, "sync3", EventKind.Heal));
        var aligned = Merge(a, b);
        Assert.AreEqual(-5, aligned.Alignments[1].Offset);
        Assert.IsTrue(aligned.Events[1].Uncertain);
        var changed = Merge(a, Log("C", [.. Sync(5), .. Sync(75, "later"), Hit(90, "excluded")]));
        Assert.IsNull(changed.Alignments[1].Offset);
        Assert.AreEqual(6, changed.Events.Count);
    }

    [TestMethod]
    public void ScatteredCollisionsDoNotOverruleConsistentAnchors()
    {
        var a = Log("A", [.. Sync(0), .. Sync(10, "later"), Hit(30, "x"), Hit(40, "y"), Hit(50, "z")]);
        var b = Log("B", [.. Sync(5), .. Sync(15, "later"), Hit(120, "x"), Hit(260, "y"), Hit(350, "z")]);
        var result = Merge(a, b);
        Assert.AreEqual(-5, result.Alignments[1].Offset);
        Assert.AreEqual(6, result.Alignments[1].Evidence);
        Assert.AreEqual(12, result.Events.Count);
    }

    [TestMethod]
    public void ConflictingPathsExcludeTheWeakerObserver()
    {
        var a = Log("A", [.. Sync(0), Hit(3, "extra"), .. Sync(20, "direct")]);
        var b = Log("B", [.. Sync(0), Hit(3, "extra"), .. Sync(30, "shared")]);
        var c = Log("C", [.. Sync(20, "direct"), .. Sync(40, "shared")]);
        var result = Merge(c, b, a);
        Assert.AreEqual(0, result.Alignments.Single(x => x.Character == "B").Offset);
        Assert.IsNull(result.Alignments.Single(x => x.Character == "C").Offset);
    }

    [TestMethod]
    public void SharedInterveningHitResolvesCrossedRepeatedShotsInEitherClock()
    {
        var x = Hit(10, "x") with { Amount = 14021 };
        var y = Hit(11, "y") with { Amount = 1723 };
        var a = Log("A", [.. Sync(0), x, y, x with { Time = Zero.AddSeconds(11) }]);
        var b = Log("B", [.. Sync(0), x with { Time = Zero.AddSeconds(11) }, y, x with { Time = Zero.AddSeconds(12) }]);
        foreach (var clock in new[] { "A", "B" })
        {
            var result = Merger.Merge([a, b], clock, Zero, Zero.AddMinutes(1), default);
            var events = result.Events.Skip(3).ToArray();
            CollectionAssert.AreEqual(new long[] { 14021, 1723, 14021 },
                events.Select(e => e.Representative.Amount).ToArray());
            Assert.AreEqual(2, events.Count(e => e.Uncertain));
            Assert.IsTrue(events.All(e => e.Witnesses.Count == 2 && e.Witnesses[0].Character == clock));
            foreach (var name in new[] { "A", "B" })
                CollectionAssert.AreEqual(new[] { 4, 5, 6 },
                    events.Select(e => e.Witnesses.Single(w => w.Character == name).Event.Line).ToArray());
        }
    }

    [TestMethod]
    public void CrossedRepeatsAreResolvedWhenSeveralLogsShareEachClock()
    {
        var x = Hit(10, "x") with { Amount = 14021 };
        var y = Hit(11, "y") with { Amount = 1723 };
        Observation[] early = [.. Sync(0), x, y, x with { Time = Zero.AddSeconds(11) }];
        Observation[] late = [.. Sync(0), x with { Time = Zero.AddSeconds(11) }, y, x with { Time = Zero.AddSeconds(12) }];
        var logs = new[] { Log("A", early), Log("B", late), Log("C", late) };
        foreach (var clock in new[] { "A", "B" })
        {
            var events = Merger.Merge(logs, clock, Zero, Zero.AddMinutes(1), default).Events.Skip(3).ToArray();
            CollectionAssert.AreEqual(new long[] { 14021, 1723, 14021 }, events.Select(e => e.Representative.Amount).ToArray());
            Assert.IsTrue(events.All(e => e.Witnesses.Count == 3 && e.Witnesses[0].Character == clock));
            Assert.AreEqual(2, events.Count(e => e.Uncertain));
        }
    }

    [TestMethod]
    public void WithoutSharedOrderingEvidenceLagCandidatesStaySeparate()
    {
        var x = Hit(10, "x") with { Amount = 14021 };
        var y = Hit(11, "y") with { Amount = 1723 };
        var a = Log("A", [.. Sync(0), x, y, x with { Time = Zero.AddSeconds(11) }]);
        var b = Log("B", [.. Sync(0), y, x with { Time = Zero.AddSeconds(11) }, x with { Time = Zero.AddSeconds(12) }]);
        var events = Merge(a, b).Events.Skip(3).ToArray();
        Assert.AreEqual(3, events.Count(e => e.Representative.Amount == 14021));
        Assert.AreEqual(2, events.Count(e => e.PossibleLag));
    }

    [TestMethod]
    public void LaggedCopiesAreFlaggedWithoutCollapsingOrdinaryRepeats()
    {
        var a = Log("A", [.. Sync(0), Hit(10, "ordinary"), Hit(12, "ordinary"), Hit(30, "lag")]);
        var b = Log("B", [.. Sync(0), Hit(33, "lag")]);
        var rows = Merge(a, b).Events;
        Assert.AreEqual(7, rows.Count);
        Assert.AreEqual(2, rows.Count(r => r.PossibleLag));
        Assert.IsTrue(rows.All(r => r.PossibleLag == (r.Representative.Signature == "lag")));
    }

    [TestMethod]
    public void RepeatedOrSingleSecondEvidenceDoesNotAlign()
    {
        var repeated = Log("A", [.. Sync(0), .. Sync(4)]);
        Assert.IsNull(Merge(repeated, Log("B", Sync(0))).Alignments[1].Offset);
        var burst = new[] { Hit(2, "x"), Hit(2, "y"), Hit(2, "z") };
        Assert.IsNull(Merge(Log("A", burst), Log("B", burst)).Alignments[1].Offset);
    }

    [TestMethod]
    public void LootSeenByEveryLogCountsOnceAfterClockAlignment()
    {
        const string gem = "--Bob has looted a Gem from an ornate chest .--";
        Observation Loot(string owner, int second, string action) => EqParser.Parse(Zero.AddSeconds(second), 0, owner, action)!;
        // B's clock runs 30 seconds ahead. Bob loots two gems; B stamps the second one two seconds late.
        var a = Log("A", [.. Sync(0), Loot("A", 20, gem), Loot("A", 21, gem)]);
        var b = Log("B", [.. Sync(30), Loot("B", 50, gem), Loot("B", 53, gem), Loot("B", 70, "You rolled a 5 on Ring.")]);
        var result = Merge(a, b);
        Assert.AreEqual(-30, result.Alignments[1].Offset);
        var loot = result.Events.Where(e => e.Representative.Kind == EventKind.Loot).ToArray();
        Assert.AreEqual(3, loot.Length);
        Assert.IsTrue(loot.Take(2).All(e => e.Representative.Text == gem && e.Witnesses.Count == 2));
        Assert.AreEqual(("B rolled a 5 on Ring.", Zero.AddSeconds(40)), (loot[2].Representative.Text, loot[2].Time));
        Assert.AreEqual(3, result.Events.Count(e => e.Representative.IsCombat));
    }

    [TestMethod]
    public void AnAeMezBreakEveryLogSawKeepsEachMobWokenOnce()
    {
        const string woke = "A gnoll has been awakened by Dara.";
        Observation Break(string owner, int second) => EqParser.Parse(Zero.AddSeconds(second), 0, owner, woke)!;
        // Dara wakes three gnolls in one second, and both logs write the same three lines.
        var a = Log("A", [.. Sync(0), Break("A", 20), Break("A", 20), Break("A", 20)]);
        var b = Log("B", [.. Sync(0), Break("B", 20), Break("B", 20), Break("B", 20)]);
        var breaks = Merge(a, b).Events.Where(e => e.Representative.Kind == EventKind.MezBreak).ToArray();
        Assert.AreEqual(3, breaks.Length);
        Assert.IsTrue(breaks.All(e => e.Representative.Text == woke && e.Witnesses.Count == 2));
    }
}
