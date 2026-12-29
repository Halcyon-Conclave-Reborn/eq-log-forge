using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace Forge;

public sealed class TimelinePlot : FrameworkElement
{
    internal Action<DrawingContext>? Paint { get; set; }
    protected override void OnRender(DrawingContext drawingContext) => Paint?.Invoke(drawingContext);
}

public partial class RaidTimeline : UserControl
{
    private const double Left = 151, Header = 109, OpenHeight = 76, ClosedHeight = 29;
    private readonly HashSet<string> folded = [];
    private readonly List<(string Name, double Top, double Height)> rows = [];
    private readonly List<(Rect Bounds, ObserverStatus Signal)> signals = [];
    private readonly Dictionary<string, ObserverStatus[]> statuses = [];
    private Analysis? analysis;
    private TimeViewport full, window, dragWindow;
    private DateTime first, last;
    private Point? down;
    private bool selecting, moved;
    private Slice[] slices = [];
    private (string? Name, DateTime Start, int Lane, ObserverStatus? Mark)? hover;
    private double WidthOfTime => Math.Max(1, surface.ActualWidth - Left - 5);
    private double X(DateTime time) => Left + window.Position(time) * WidthOfTime;
    private double Fraction(double x) => Math.Clamp((x - Left) / WidthOfTime, 0, 1);
    public event Action<DateTime, DateTime>? Selected;

    public RaidTimeline()
    {
        InitializeComponent();
        gapKey.Background = Hatching;
        foreach (var marker in new[] { DeathMark, FearMark, ControlMark, ZoneMark, ReturnMark })
        {
            markerKey.Children.Add(new System.Windows.Shapes.Path
            {
                Data = marker.Shape,
                Fill = marker.Color,
                Stretch = Stretch.Uniform,
                Width = 10,
                Height = 10,
                VerticalAlignment = VerticalAlignment.Center
            });
            markerKey.Children.Add(new TextBlock
            {
                Text = marker.Label,
                Foreground = marker.Color,
                FontSize = 11,
                Margin = new Thickness(3, 0, 9, 0)
            });
        }
        plot.Paint = Draw;
        Unloaded += (_, _) => HideTip();
    }

    public void LoadRaid(Analysis? view)
    {
        HideTip();
        analysis = view;
        folded.Clear();
        statuses.Clear();
        slices = [];
        rows.Clear();
        signals.Clear();
        tracks.Value = 0;
        if (view == null) return;
        var single = view.Names.Length == 1;
        scaleTitle.Text = single ? "ACTIVITY   Low " : "SEEN   Low ";
        scaleEnd.Text = single ? " Peak     " : " Full     ";
        gapKey.Visibility = single ? Visibility.Collapsed : Visibility.Visible;
        gapLabel.Text = single ? "Blank: no activity recorded      " :
            "  0% seen     Blank: no activity recorded     ≠ Different zone      ";
        foreach (var name in view.Names)
            statuses[name] = view.Statuses.Where(s => s.Character == name).OrderBy(s => s.Start).ToArray();
        full = TimeViewport.Fit(view.Raid.Start, view.Raid.End);
        first = full.Start;
        last = full.End;
        SetView(full);
    }

    public void Highlight(DateTime start, DateTime end)
    {
        first = start;
        last = end;
        if (first < window.Start || last > window.End) SetView(full.Focus(first, last));
        else plot.InvalidateVisual();
    }

    private void SetView(TimeViewport next)
    {
        if (analysis == null) return;
        HideTip();
        window = next;
        slices = analysis.Timeline.Slices(next.Start, next.End, Math.Max(1, (int)(WidthOfTime / 5)));
        clock.Text = $"{next.Start:MMM d HH:mm:ss} – {next.End:HH:mm:ss}   /   {analysis.Raid.Reference} clock";
        LayoutTracks();
    }

    private void LayoutTracks()
    {
        if (analysis == null) return;
        var size = analysis.Names.Sum(name => folded.Contains(name) ? ClosedHeight : OpenHeight);
        tracks.ViewportSize = Math.Max(1, surface.ActualHeight - Header);
        tracks.Maximum = Math.Max(0, size - tracks.ViewportSize);
        tracks.Visibility = tracks.Maximum > 0 ? Visibility.Visible : Visibility.Collapsed;
        fold.Content = folded.Count == analysis.Names.Length ? "Expand all" : "Collapse all";
        plot.InvalidateVisual();
    }

    private void Resized(object sender, SizeChangedEventArgs e) => SetView(window);
    private void TracksScrolled(object sender, RoutedPropertyChangedEventArgs<double> e)
    {
        HideTip();
        plot.InvalidateVisual();
    }
    private void FoldClick(object sender, RoutedEventArgs e)
    {
        if (analysis == null) return;
        if (folded.Count == analysis.Names.Length) folded.Clear();
        else folded.UnionWith(analysis.Names);
        tracks.Value = 0;
        LayoutTracks();
    }
    private void Earlier(object sender, RoutedEventArgs e) => SetView(window.Pan(-window.Length / 3));
    private void Later(object sender, RoutedEventArgs e) => SetView(window.Pan(window.Length / 3));
    private void FitClick(object sender, RoutedEventArgs e) => SetView(full);
    private void ZoomIn(object sender, RoutedEventArgs e) => SetView(window.Zoom(.5, .5));
    private void ZoomOut(object sender, RoutedEventArgs e) => SetView(window.Zoom(2, .5));
    private void Wheel(object sender, MouseWheelEventArgs e)
    {
        if (down.HasValue) return;
        var x = e.GetPosition(surface).X;
        if (x < Left || Keyboard.Modifiers.HasFlag(ModifierKeys.Shift)) tracks.Value -= Math.Sign(e.Delta) * OpenHeight;
        else SetView(window.Zoom(e.Delta > 0 ? .5 : 2, Fraction(x)));
        RefreshPointer();
        e.Handled = true;
    }
    private void TimelineKey(object sender, KeyEventArgs e)
    {
        if (e.OriginalSource != this || analysis == null) return;
        switch (e.Key)
        {
            case Key.Left: Earlier(sender, e); break;
            case Key.Right: Later(sender, e); break;
            case Key.Home: FitClick(sender, e); break;
            case Key.Add or Key.OemPlus: ZoomIn(sender, e); break;
            case Key.Subtract or Key.OemMinus: ZoomOut(sender, e); break;
            default: return;
        }
        e.Handled = true;
    }

    private string? RowAt(double y) => y < Header ? null :
        rows.FirstOrDefault(row => y >= row.Top && y < row.Top + row.Height).Name;
    private Period? EncounterAt(Point p) => p.Y is >= 22 and < 48 && analysis != null
        ? analysis.Periods.FirstOrDefault(period => period.Start <= window.At(Fraction(p.X)) &&
            period.End >= window.At(Fraction(p.X))) : null;
    private Slice SliceAt(double x)
    {
        var time = window.At(Fraction(x));
        return slices.First(s => time >= s.Start && time <= s.End);
    }

    private void PointerDown(object sender, MouseButtonEventArgs e)
    {
        if (analysis == null) return;
        Focus();
        HideTip();
        var p = e.GetPosition(surface);
        if (p.X < Left)
        {
            if (RowAt(p.Y) is { } name)
            {
                if (!folded.Remove(name)) folded.Add(name);
                LayoutTracks();
            }
            return;
        }
        moved = false;
        down = p;
        dragWindow = window;
        selecting = Keyboard.Modifiers.HasFlag(ModifierKeys.Shift);
        surface.CaptureMouse();
    }
    private void PointerMoved(object sender, MouseEventArgs e)
    {
        if (analysis == null || slices.Length == 0) return;
        var p = e.GetPosition(surface);
        if (down is Point origin)
        {
            if (!moved && Math.Abs(p.X - origin.X) < 3) return;
            moved = true;
            if (selecting)
            {
                var edge = Math.Clamp(p.X, Left, Left + WidthOfTime);
                Canvas.SetLeft(rubber, Math.Min(edge, origin.X));
                rubber.Width = Math.Abs(edge - origin.X);
                rubber.Height = surface.ActualHeight;
                rubber.Visibility = Visibility.Visible;
            }
            else
            {
                var seconds = (origin.X - p.X) * dragWindow.Length / WidthOfTime;
                var next = dragWindow.Pan((int)Math.Round(seconds));
                if (window != next) SetView(next);
            }
            return;
        }
        UpdateHover(p);
    }

    private void RefreshPointer()
    {
        // Hit rectangles are rebuilt during rendering, after zoom or pan changes the time scale.
        Dispatcher.InvokeAsync(() =>
        {
            if (surface.IsMouseOver && !down.HasValue) UpdateHover(Mouse.GetPosition(surface));
        }, System.Windows.Threading.DispatcherPriority.Loaded);
    }

    private void UpdateHover(Point p)
    {
        if (analysis == null || slices.Length == 0) return;
        surface.Cursor = p.X < Left ? Cursors.Hand : Cursors.Cross;
        if (p.X < Left || p.X > Left + WidthOfTime) { HideTip(); return; }
        var bin = SliceAt(p.X);
        var name = RowAt(p.Y);
        var mark = p.Y < Header ? null : signals.LastOrDefault(s => s.Bounds.Contains(p)).Signal;
        int lane = p.Y < 22 ? 0 : p.Y < 48 ? 1 : p.Y < Header ? 2 : 3;
        var time = window.At(Fraction(p.X));
        hair.Height = surface.ActualHeight;
        Canvas.SetLeft(hair, p.X);
        Canvas.SetLeft(stampBox, Math.Clamp(p.X - 34, Left, Math.Max(Left, surface.ActualWidth - 70)));
        stamp.Text = time.ToString("HH:mm:ss");
        hair.Visibility = stampBox.Visibility = Visibility.Visible;
        var key = (name, lane == 1 ? time : bin.Start, lane, mark);
        if (hover == key) return;
        hover = key;
        string text;
        if (name != null)
        {
            text = analysis.Timeline.Describe(name, bin.Start, bin.End);
            if (mark?.Recovery is { } until)
                text += $"\nThrough {until:HH:mm:ss}: {mark.Seen:N0} seen, {mark.Missed:N0} missed";
            if (mark != null && !text.Contains(mark.Evidence)) text += $"\n{mark.Start:HH:mm:ss}  {mark.Evidence}";
        }
        else if (EncounterAt(p) is { } period)
            text = $"{period.Target}   •   {period.Events:N0} events\n{period.Start:HH:mm:ss} – {period.End:HH:mm:ss}\nLeading target, not a confirmed boss. Click to compare.";
        else
            text = $"{bin.Start:HH:mm:ss} – {bin.End:HH:mm:ss}   •   {bin.Count:N0} combat events\n" +
                $"{bin.Seen.Count} of {analysis.Names.Length} observers saw combat";
        tipText.Text = text;
        tip.HorizontalOffset = p.X > surface.ActualWidth * .58 ? p.X - 368 : p.X + 16;
        tip.VerticalOffset = Math.Max(0, p.Y - 40);
        tip.IsOpen = true;
    }
    private void PointerUp(object sender, MouseButtonEventArgs e)
    {
        if (down is not Point origin) return;
        var p = e.GetPosition(surface);
        surface.ReleaseMouseCapture();
        if (moved)
        {
            if (selecting) Selected?.Invoke(window.At(Fraction(Math.Min(origin.X, p.X))),
                window.At(Fraction(Math.Max(origin.X, p.X))));
            RefreshPointer();
            return;
        }
        if (EncounterAt(origin) is { } period) Selected?.Invoke(period.Start, period.End);
        else if (origin.Y >= Header && signals.LastOrDefault(s => s.Bounds.Contains(origin)).Signal is { } mark)
            Selected?.Invoke(mark.Start, mark.Last);
        else
        {
            var bin = SliceAt(origin.X);
            Selected?.Invoke(bin.Start, bin.End);
        }
    }
    private void CaptureLost(object sender, MouseEventArgs e)
    {
        down = null;
        rubber.Visibility = Visibility.Collapsed;
    }
    private void PointerLeft(object sender, MouseEventArgs e) => HideTip();
    private void HideTip()
    {
        hover = null;
        tip.IsOpen = false;
        hair.Visibility = stampBox.Visibility = Visibility.Collapsed;
    }
}
