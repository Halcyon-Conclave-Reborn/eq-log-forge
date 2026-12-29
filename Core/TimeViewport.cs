namespace Forge;

// UI extents are half-open; engine queries and selected ranges include the last second.
public readonly record struct TimeViewport(DateTime Origin, int Total, int Offset, int Length)
{
    public DateTime Start => Origin.AddSeconds(Offset);
    public DateTime End => Start.AddSeconds(Length - 1);

    public static TimeViewport Fit(DateTime start, DateTime end)
    {
        int length = checked((int)(end - start).TotalSeconds + 1);
        if (length < 1) throw new ArgumentOutOfRangeException(nameof(end));
        return new(start, length, 0, length);
    }

    public DateTime At(double position) =>
        Start.AddSeconds(Math.Clamp((int)Math.Floor(position * Length), 0, Length - 1));

    public double Position(DateTime time) => (time - Start).TotalSeconds / Length;

    public TimeViewport Pan(int seconds) => this with { Offset = Math.Clamp(Offset + seconds, 0, Total - Length) };

    public TimeViewport Zoom(double factor, double anchor)
    {
        var length = Math.Clamp((int)Math.Round(Length * factor), Math.Min(8, Total), Total);
        var offset = Offset + (int)Math.Round((Length - length) * Math.Clamp(anchor, 0, 1));
        return this with { Length = length, Offset = Math.Clamp(offset, 0, Total - length) };
    }

    public TimeViewport Focus(DateTime first, DateTime last)
    {
        var length = Math.Clamp((int)(last - first).TotalSeconds + 1, Math.Min(8, Total), Total);
        var center = (int)(first - Origin).TotalSeconds + (int)(last - first).TotalSeconds / 2;
        var offset = center - (length - 1) / 2;
        return this with { Offset = Math.Clamp(offset, 0, Total - length), Length = length };
    }
}
