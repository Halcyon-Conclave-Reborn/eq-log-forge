namespace Forge.Tests;

[TestClass]
public class ObserverStatusTests
{
    [TestMethod]
    public void SampleCorrectsClockAndDistinguishesControlLossFromFearAndDeath()
    {
        var raid = Sample.Build("Aria", Sample.Start, Sample.Start.AddMinutes(12));
        var rows = new Analysis(raid).Statuses;
        var fear = rows.First(r => r.Status == "Fear");
        Assert.AreEqual(Sample.Start.AddSeconds(46), fear.Start);
        Assert.AreEqual(Sample.Start.AddSeconds(70), fear.Recovery);
        Assert.AreEqual(0, fear.Seen);
        Assert.IsTrue(fear.Missed > 0);
        Assert.AreEqual(1, rows.Count(r => r.Status == "Control loss"));
        Assert.AreEqual("Borin", rows.Single(r => r.Status == "Charm").Character);
        var death = rows.Single(r => r.Status == "Death");
        Assert.AreEqual("Aria", death.Character);
        Assert.IsTrue(death.Start < rows.Single(r => r.Status == "Release").Start);
        Assert.IsTrue(rows.Single(r => r.Status == "Resurrection").Start < death.Recovery);
        Assert.AreEqual(Sample.Start.AddSeconds(490), death.Recovery);
        Assert.AreEqual(death.Recovery, rows.Single(r => r.Status == "Return to combat").Start);
        Assert.IsTrue(death.Seen > 0 && death.Missed > 0);
        Assert.IsTrue(rows.Any(r => r.Status == "Zone entry" && r.Evidence == "You have entered The Plane of Knowledge."));
        Assert.IsTrue(raid.Result.Events.All(e => e.Representative.Exportable));
    }

    [TestMethod]
    public void ControlLossDoesNotImplyMissingCombatAndDoesNotExtendPastLoading()
    {
        var t = Sample.Start;
        var hit = EqParser.Parse(t, 2, "Aria", "You slash a bat for 17 points of damage.")!;
        var raid = new Raid("teek", "Aria", t, t.AddMinutes(3), [],
            new([new("Aria", 0, 0, "")], [new(t, [new("Aria", hit)], false), new(t.AddSeconds(5), [new("Other", hit)], false)]),
            [new("Aria", t, "Control lost", EventKind.ControlLost),
             new("Aria", t.AddSeconds(5), "Recovered", EventKind.ControlEnd),
             new("Aria", t.AddSeconds(8), "Fear", EventKind.Fear),
             new("Aria", t.AddSeconds(9), "Loading", EventKind.Loading),
             new("Aria", t.AddSeconds(30), "Fear ended", EventKind.FearEnd)]);
        var rows = new Analysis(raid).Statuses;
        Assert.AreEqual(1, rows[0].Seen);
        Assert.AreEqual(0, rows[0].Missed);
        Assert.IsNull(rows[1].Recovery);
        Assert.IsNull(rows[1].Missed);
    }

    [TestMethod]
    public void ExactObserverTextOnly()
    {
        Assert.AreEqual(EventKind.ControlLost, EqParser.Parse(default, 1, "Aria", "You have lost control of yourself!")?.Kind);
        Assert.AreEqual(EventKind.Fear, EqParser.Parse(default, 2, "Aria", "You are overcome with fear!")?.Kind);
        Assert.IsNull(EqParser.Parse(default, 3, "Aria", "Borin tells you, 'You flee in panic.'"));
    }
}
