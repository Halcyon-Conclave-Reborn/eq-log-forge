using System.Globalization;
using System.Windows;
using System.Windows.Media;

namespace Forge;

public partial class RaidTimeline
{
    private static readonly Brush TextColor = Ink("#E3EEFC"), Soft = Ink("#A6BCD3"), Empty = Ink("#27394E");
    private static readonly Brush Mint = Ink("#62E8C2"), Violet = Ink("#CE9EFF"), Coral = Ink("#FF867E");
    private static readonly Brush Gold = Ink("#FFCB60"), Sky = Ink("#80BEFF"), GridInk = Ink("#28435C");
    private static readonly Brush Back = Ink("#122133"), Gap = Ink("#622F3C"), Zone = Ink("#293955");
    private static readonly Brush[] Bands = [Ink("#24566C"), Ink("#434775"), Ink("#285A55")];
    private static readonly Typeface Regular = new("Segoe UI"), Bold = new("Segoe UI Semibold");
    private static readonly Brush[] Scale = Enumerable.Range(0, 101).Select(CoverageInk).ToArray();
    private static readonly Brush Hatching = HatchBrush();
    private sealed record Marker(string Label, Brush Color, Geometry Shape);
    private static readonly Geometry Diamond = Geometry.Parse("M 0,-5 L 5,0 0,5 -5,0 Z");
    private static readonly Geometry Circle = new EllipseGeometry(new Point(), 4.5, 4.5);
    private static readonly Marker DeathMark = new("Death", Coral, Diamond);
    private static readonly Marker FearMark = new("Fear", Gold, Circle);
    private static readonly Marker ControlMark = new("Control / charm", Sky, Circle);
    private static readonly Marker ZoneMark = new("Zone / release", Violet, Diamond);
    private static readonly Marker ReturnMark = new("Rez / return", Mint, Diamond);

    private static void DrawMarker(DrawingContext dc, Marker marker, double x, double y)
    {
        dc.PushTransform(new TranslateTransform(x, y));
        dc.DrawGeometry(marker.Color, new Pen(Back, 1), marker.Shape);
        dc.Pop();
    }

    private static Brush HatchBrush()
    {
        var pattern = new DrawingGroup();
        using (var tile = pattern.Open())
        {
            tile.DrawRectangle(Ink("#333C47"), null, new Rect(0, 0, 7, 7));
            tile.DrawLine(new Pen(Ink("#C4CDD6"), 1.5), new Point(0, 7), new Point(7, 0));
        }
        var brush = new DrawingBrush(pattern)
        {
            TileMode = TileMode.Tile,
            ViewportUnits = BrushMappingMode.Absolute,
            ViewboxUnits = BrushMappingMode.Absolute,
            Viewport = new Rect(0, 0, 7, 7),
            Viewbox = new Rect(0, 0, 7, 7)
        };
        brush.Freeze();
        return brush;
    }

    private static Brush Ink(string hex)
    {
        var brush = (SolidColorBrush)new BrushConverter().ConvertFromString(hex)!;
        brush.Freeze();
        return brush;
    }

    private static Brush CoverageInk(int percent)
    {
        var (a, b, t) = (Color.FromRgb(33, 114, 118), Color.FromRgb(83, 229, 186), percent / 100d);
        byte Blend(byte x, byte y) => (byte)Math.Round(x + (y - x) * t);
        var brush = new SolidColorBrush(Color.FromRgb(Blend(a.R, b.R), Blend(a.G, b.G), Blend(a.B, b.B)));
        brush.Freeze();
        return brush;
    }

    private void Label(DrawingContext dc, string text, double x, double y, double width, Brush ink,
        double size = 11, bool bold = false, TextAlignment align = TextAlignment.Left)
    {
        if (width < 10) return;
        var run = new FormattedText(text, CultureInfo.CurrentCulture, FlowDirection.LeftToRight,
            bold ? Bold : Regular, size, ink, VisualTreeHelper.GetDpi(this).PixelsPerDip)
        {
            MaxTextWidth = width,
            MaxLineCount = 1,
            Trimming = TextTrimming.CharacterEllipsis,
            TextAlignment = align
        };
        dc.DrawText(run, new Point(x, y));
    }

    private void Draw(DrawingContext dc)
    {
        signals.Clear();
        rows.Clear();
        if (analysis is not { } data || slices.Length == 0 || surface.ActualHeight <= Header) return;
        double bottom = surface.ActualHeight;
        var right = Left + WidthOfTime;
        int[] steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200];
        int step = steps.FirstOrDefault(n => n * WidthOfTime / window.Length >= 79, 86400);
        var tick = window.Start.AddSeconds((step - window.Start.TimeOfDay.TotalSeconds % step) % step);
        for (; tick <= window.End; tick = tick.AddSeconds(step))
        {
            double x = X(tick);
            dc.DrawRectangle(GridInk, null, new(x, 17, 1, bottom - 17));
            Label(dc, tick.ToString(step < 60 ? "HH:mm:ss" : "HH:mm"), Math.Clamp(x - 31, Left, right - 62),
                1, 62, Soft, align: TextAlignment.Center);
        }
        Label(dc, $"CLOCK   /   {window.Start:MMM d}", 5, 1, Left - 10, Soft);
        Label(dc, "Encounters", 5, 26, 125, TextColor, 12, true);
        Label(dc, "Raid activity", 5, 57, 125, TextColor, 12, true);
        Label(dc, "Observers reporting", 5, 87, 144, Soft);
        var attempts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < data.Periods.Count; i++)
        {
            var period = data.Periods[i];
            int attempt = attempts[period.Target] = attempts.GetValueOrDefault(period.Target) + 1;
            if (period.End < window.Start || period.Start > window.End) continue;
            var left = Math.Max(Left, X(period.Start));
            var width = Math.Max(1, Math.Min(right, X(period.End.AddSeconds(1))) - left - 1);
            dc.DrawRoundedRectangle(Bands[i % Bands.Length], null, new(left, 22, width, 23), 4, 4);
            Label(dc, $"{i + 1:00}   {period.Target}" + (attempt > 1 ? $"  ·  #{attempt}" : ""),
                left + 6, 25, width - 12, TextColor, 12, true);
        }
        var peak = Math.Max(1, slices.Max(s => s.Count));
        var total = slices.Sum(s => s.Count);
        Label(dc, $"{total:N0}", 92, 58, 49, Soft, align: TextAlignment.Right);
        int lastCount = -1;
        double nextLabel = Left;
        foreach (var bin in slices)
        {
            var x = X(bin.Start);
            double width = Math.Max(.5, X(bin.End.AddSeconds(1)) - x - .65);
            if (bin.Count == 0)
            {
                lastCount = -1;
                continue;
            }
            double height = 2 + 31d * bin.Count / peak;
            dc.DrawRectangle(Soft, null, new(x, 82 - height, width, height));
            dc.DrawRectangle(Scale[bin.Seen.Count * 100 / data.Names.Length],
                null, new(x, 85, width, 3));
            if (x >= nextLabel && (bin.Seen.Count != lastCount || x >= nextLabel + 48))
            {
                Label(dc, $"{bin.Seen.Count}", x, 88, 20, Soft, 10);
                nextLabel = x + 19;
                lastCount = bin.Seen.Count;
            }
        }
        dc.PushClip(new RectangleGeometry(new(0, Header, right, bottom - Header)));
        double y = Header - tracks.Value;
        foreach (var name in data.Names)
        {
            bool collapsed = folded.Contains(name);
            var height = collapsed ? ClosedHeight : OpenHeight;
            if (y >= bottom) break;
            if (y + height > Header)
            {
                rows.Add((name, y, height));
                DrawRow(dc, data, name, y, total, peak, collapsed);
            }
            y += height;
        }
        dc.Pop();
        if ((first != full.Start || last != full.End) && last >= window.Start && first <= window.End)
        {
            var x = Math.Max(Left, X(first));
            var edge = Math.Min(right, X(last.AddSeconds(1)));
            dc.DrawRectangle(Ink("#145BF2C4"), new Pen(Mint, 1), new(x, 19, Math.Max(1, edge - x), bottom - 20));
        }
    }

    private void DrawRow(DrawingContext dc, Analysis data, string name, double top, int total, int peak, bool collapsed)
    {
        dc.DrawRectangle(GridInk, null, new(0, top, Left + WidthOfTime, 1));
        Label(dc, (collapsed ? "▸  " : "▾  ") + name, 4, top + 5, 96, TextColor, 13, true);
        int observed = 0;
        var single = data.Names.Length == 1;
        foreach (var bin in slices)
        {
            int count = bin.Seen.GetValueOrDefault(name);
            if (count == 0) continue;
            observed += count;
            var x = X(bin.Start);
            var width = Math.Max(.5, X(bin.End.AddSeconds(1)) - x - .7);
            var ratio = (double)count / (single ? peak : bin.Count);
            var height = 4 + 11 * ratio;
            dc.DrawRoundedRectangle(Scale[(int)Math.Round(100 * ratio)], null,
                new(x, top + 21 - height, width, height), 1.4, 1.4);
        }
        var gaps = data.Timeline.Gaps(name, slices).ToArray();
        foreach (var gap in gaps)
        {
            var x = X(gap.Start);
            var width = X(gap.End.AddSeconds(1)) - x;
            dc.DrawRectangle(Hatching, null, new(x, top + 6, width, 15));
            if (width < 65) continue;
            var shortLabel = $"{gap.Missed:N0} missed";
            if (DrawGapLabel(dc, gap.Label, x, top, width)) continue;
            if (gap.DifferentZone && DrawGapLabel(dc, shortLabel + " · Different zone", x, top, width)) continue;
            DrawGapLabel(dc, shortLabel, x, top, width);
        }
        Label(dc, single ? "Solo" : total == 0 ? "—" : $"{100d * observed / total:0.#}%", 95, top + 6, 47,
            Mint, 11, true, TextAlignment.Right);
        if (collapsed) return;
        Label(dc, "Status", 21, top + 29, 106, Soft);
        Label(dc, "Zone", 21, top + 51, 106, Soft);
        dc.DrawRectangle(Empty, null, new(Left, top + 36, WidthOfTime, 2));
        var entries = statuses[name];
        DrawZone(dc, entries, gaps, top + 50);
        var visible = entries.Where(s => s.Start <= window.End && s.Last >= window.Start &&
            s.Status is not ("Loading" or "Zone entry")).ToArray();
        for (int i = 0; i < visible.Length; i++)
        {
            var s = visible[i];
            var x = Math.Max(Left, X(s.Start));
            var until = Math.Min(Left + WidthOfTime, X(s.Last.AddSeconds(1)));
            var marker = s.Status switch
            {
                "Death" => DeathMark,
                "Fear" => FearMark,
                "Control loss" or "Charm" => ControlMark,
                "Release" => ZoneMark,
                _ => ReturnMark
            };
            var color = marker.Color;
            var endOfLabel = i + 1 < visible.Length ? X(visible[i + 1].Start) : Left + WidthOfTime;
            if (s.Recovery.HasValue)
            {
                dc.DrawRoundedRectangle(s.Status == "Death" ? Gap : Back, null,
                    new(x, top + 27, until - x, 18), 3, 3);
                dc.DrawRectangle(color, null, new(x, top + 43, until - x, 2));
                dc.DrawRectangle(color, null, new(until - 1, top + 30, 1, 15));
            }
            var label = s.Status switch
            {
                "Death" when s.Recovery.HasValue => "Death → next action",
                "Return to combat" => "Back in combat",
                "Resurrection" => "Rez",
                _ => s.Status
            };
            if (s.Start >= window.Start)
            {
                DrawMarker(dc, marker, x, top + 36);
                double textWidth = Math.Min(123, endOfLabel - x - 12);
                var before = i == 0 ? Left : X(visible[i - 1].Last.AddSeconds(1));
                if (textWidth < 44 && x - before > 65)
                {
                    Label(dc, s.Status, x - 75, top + 27, 67, color, 11, true, TextAlignment.Right);
                }
                else if (textWidth > 17)
                {
                    if (label.Length * 6 > textWidth && s.Status == "Death") label = "Death";
                    Label(dc, label, x + 7, top + 27, textWidth, color, 11, true);
                }
            }
            signals.Add((new Rect(x - 5, top + 25, Math.Max(11, until - x + 5), 22), s));
        }
    }

    private bool DrawGapLabel(DrawingContext dc, string label, double x, double top, double width)
    {
        var text = new FormattedText(label, CultureInfo.CurrentCulture, FlowDirection.LeftToRight,
            Bold, 11, TextColor, VisualTreeHelper.GetDpi(this).PixelsPerDip);
        if (text.Width + 22 > width) return false;
        var left = x + (width - text.Width) / 2;
        dc.DrawRoundedRectangle(Back, null, new(left - 4, top + 5, text.Width + 8, 17), 3, 3);
        dc.DrawText(text, new(left, top + 6));
        return true;
    }

    private void DrawZone(DrawingContext dc, ObserverStatus[] entries, CoverageGap[] gaps, double y)
    {
        var x = Left;
        string label = "Unconfirmed";
        var color = Soft;
        void Segment(double end)
        {
            if (end <= x) return;
            dc.DrawRoundedRectangle(Zone, null, new(x, y, Math.Max(1, end - x - 1), 18), 3, 3);
            var different = false;
            foreach (var gap in gaps)
            {
                if (!gap.DifferentZone) continue;
                var left = Math.Max(x, X(gap.Start));
                var right = Math.Min(end, X(gap.End.AddSeconds(1)));
                if (left >= right) continue;
                different = true;
                dc.DrawRectangle(Hatching, null, new(left, y + 14, right - left, 5));
            }
            var caption = different ? $"≠  {label}   ·   Different zone" : label;
            Label(dc, caption, x + 6, y + 1, end - x - 10, different ? Brushes.White : color, 11, different);
            x = end;
        }
        foreach (var s in entries)
        {
            if (s.Start > window.End) break;
            if (s.Status is not ("Zone entry" or "Loading")) continue;
            Segment(Math.Max(Left, X(s.Start)));
            color = s.Status == "Loading" ? Violet : TextColor;
            label = s.Status == "Loading" ? "Loading…" :
                s.Evidence.Replace("You have entered ", "", StringComparison.OrdinalIgnoreCase).TrimEnd('.');
        }
        Segment(Left + WidthOfTime);
        foreach (var s in entries)
        {
            if (s.Start < window.Start || s.Start > window.End || s.Status is not ("Loading" or "Zone entry")) continue;
            var edge = X(s.Start);
            DrawMarker(dc, ZoneMark, edge, y + 9);
            signals.Add((new Rect(edge - 5, y, 11, 18), s));
        }
    }
}
