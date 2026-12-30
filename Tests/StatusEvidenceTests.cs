namespace Forge.Tests;

[TestClass]
public sealed class StatusEvidenceTests
{
    [TestMethod]
    public void OnlyDirectActivityBoundsDeathAndWitnessesDetermineCoverage()
    {
        var t = Sample.Start;
        UnionEvent Event(int seconds, string observer, string action)
        {
            var time = t.AddSeconds(seconds);
            var e = EqParser.Parse(time, seconds + 1, observer, action)!;
            return new(time, [new(observer, e)], false);
        }

        var raid = new Raid("teek", "Aria", t, t.AddMinutes(1), [],
            new([new("Aria", 0, 0, ""), new("Ben", 0, 0, "")],
            [
                Event(0, "Ben", "Aria was slain by a bat!"),
                Event(1, "Ben", "A bat has taken 100 damage from Poison by Aria."),
                Event(2, "Aria", "Ben healed you for 80 hit points by Remedy."),
                Event(3, "Ben", "Aria healed Ben over time for 22 hit points by Regen."),
                Event(4, "Aria", "A bat is pierced by YOUR thorns for 9 points of non-melee damage."),
                Event(5, "Ben", "Aria slashes a bat for 30 points of damage."),
                Event(6, "Aria", "You have been slain by a bat!")
            ]),
            [
                new("Aria", t.AddSeconds(5), "You have entered The Great Divide.", EventKind.Zone),
                new("Aria", t.AddSeconds(7), "LOADING, PLEASE WAIT...", EventKind.Loading)
            ]);

        var rows = new Analysis(raid).Statuses;
        Assert.AreEqual(5, rows.Length);
        Assert.AreEqual(t.AddSeconds(4), rows[0].Last);
        Assert.AreEqual(2, rows[0].Seen);
        Assert.AreEqual(3, rows[0].Missed);
        StringAssert.Contains(rows[0].Evidence, "observed gap");
        Assert.AreEqual(t.AddSeconds(5), rows.Single(r => r.Status == "Return to combat").Start);
        var lastDeath = rows.Last(r => r.Status == "Death");
        Assert.IsNull(lastDeath.Recovery);
        Assert.IsNull(lastDeath.Missed);
        Assert.IsFalse(rows.Any(r => r.Status == "Release"));
    }

    [TestMethod]
    public void BindReturnRequiresAPrecedingDeathAndDoesNotImplyCombat()
    {
        var t = Sample.Start;
        var death = EqParser.Parse(t, 1, "Aria", "You have been slain by a bat!")!;
        const string bind = "You have returned to your bind point.";
        var raid = new Raid("teek", "Aria", t.AddSeconds(-5), t.AddMinutes(1), [],
            new([new("Aria", 0, 0, "")], [new(t, [new("Aria", death)], false)]),
            [
                new("Aria", t.AddSeconds(-2), bind, EventKind.Release),
                new("Aria", t.AddSeconds(8), bind, EventKind.Release)
            ]);
        var rows = new Analysis(raid).Statuses;
        Assert.AreEqual(2, rows.Length);
        Assert.AreEqual(t.AddSeconds(8), rows.Single(r => r.Status == "Release").Start);
        Assert.IsNull(rows.Single(r => r.Status == "Death").Recovery);
    }

    [TestMethod]
    [DataRow("You have been charmed.", EventKind.Charm)]
    [DataRow("You are no longer charmed.", EventKind.CharmEnd)]
    [DataRow("You regain some experience from resurrection.", EventKind.Resurrection)]
    [DataRow("You regain some experience from resurrection. (8.252%)", EventKind.Resurrection)]
    [DataRow("You feel weak from your recent return to the living.", EventKind.Resurrection)]
    [DataRow("You have returned to your bind point.", EventKind.Release)]
    [DataRow("Returning to Bind Location. Please wait...", EventKind.Release)]
    public void StatusOnlySignalsAreLocal(string text, EventKind kind)
    {
        var signal = EqParser.Parse(default, 1, "Aria", text);
        Assert.IsNotNull(signal);
        Assert.AreEqual(kind, signal.Kind);
        Assert.IsFalse(signal.Exportable);
        Assert.AreEqual(text, signal.Text);
        Assert.IsNull(EqParser.Parse(default, 1, "Aria", $"Ben tells you, '{text}'"));
    }

    [TestMethod]
    [DataRow("You are released.")]
    [DataRow("You return to life.")]
    [DataRow("Ben has been charmed.")]
    [DataRow("Ben offers you a resurrection.")]
    // Some of these are spell messages (a landing or a wear-off, EventKind.Effect), never the observer's status.
    public void AmbiguousFadesAndOtherPlayersAreNotObserverStatus(string text) =>
        Assert.IsTrue(EqParser.Parse(default, 1, "Aria", text) is null or { Kind: EventKind.Effect });
}
