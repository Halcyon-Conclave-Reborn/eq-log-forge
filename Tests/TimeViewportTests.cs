namespace Forge.Tests;

[TestClass]
public sealed class TimeViewportTests
{
    [TestMethod]
    public void AnchoredZoomAndPanKeepLastSecondReachableAcrossMidnight()
    {
        var start = new DateTime(2026, 12, 27, 23, 59, 0);
        var full = TimeViewport.Fit(start, start.AddSeconds(119));
        var zoom = full.Zoom(.5, .75);
        Assert.AreEqual(full.At(.75), zoom.At(.75));
        Assert.AreEqual(start, zoom.Pan(-200).At(0));
        Assert.AreEqual(full.End, zoom.Pan(200).At(1));
        Assert.AreEqual(full, zoom.Zoom(10, 0));
        Assert.AreEqual(start.AddSeconds(60), full.At(.5));
    }

    [TestMethod]
    public void FocusPreservesBothEndpointsAndDoesNotLosePointMarkers()
    {
        var full = TimeViewport.Fit(Sample.Start, Sample.Start.AddHours(3));
        var section = full.Focus(Sample.Start.AddSeconds(8), Sample.Start.AddSeconds(21));
        Assert.AreEqual(14, section.Length);
        Assert.AreEqual(1d, section.Position(section.End.AddSeconds(1)));
        Assert.AreEqual(full.End, full.Focus(full.End, full.End).End);
        Assert.AreEqual(8, full.Zoom(.0001, 0).Length);
    }
}
