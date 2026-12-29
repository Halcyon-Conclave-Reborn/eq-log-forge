using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Interop;
using System.Windows.Media;

namespace Forge;

public partial class DifferenceWindow : Window
{
    private const string OutsideSpan = "Outside shared span";
    private readonly Analysis view;
    private readonly DateTime start, end;
    private readonly UnionEvent[] items;
    private readonly List<CheckBox> choices = [];
    private readonly List<DataGridColumn> markColumns = [];
    private EventComparison? comparison;
    private (string Label, Func<EventDifference, bool> Keep)[] filters = [];
    private EventDifference[] filteredRows = [];
    private readonly string measure;
    private bool updating = true;

    public DifferenceWindow(Analysis view, string actor, DateTime start, DateTime end, EventKind kind, bool byTarget)
    {
        InitializeComponent();
        this.view = view;
        this.start = start;
        this.end = end;
        items = view.MetricEvents(start, end, kind, byTarget, actor).ToArray();
        string metric = byTarget ? "Damage taken" : kind == EventKind.Heal ? "Healing" : "Damage dealt";
        measure = kind == EventKind.Heal ? "healing" : "damage";
        amountLabel.Text = measure.ToUpperInvariant();
        SizeChanged += (_, _) => contextScroller.MaxHeight = Math.Clamp(ActualHeight - 592 - 18 * view.Names.Length, 55, 175);
        heading.Text = $"{actor}   /   {metric}   •   {start:MMM dd HH:mm:ss} – {end:MMM dd HH:mm:ss}";
        for (var i = 0; i < view.Names.Length; i++)
        {
            var box = new CheckBox
            {
                Content = view.Names[i],
                IsChecked = true,
                Margin = new Thickness(0, 0, 16, 0),
                VerticalAlignment = VerticalAlignment.Center,
                Foreground = Lane(i)
            };
            box.Click += ChangeObservers;
            choices.Add(box);
            observerChecks.Children.Add(box);
        }
        updating = false;
        RefreshComparison();
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        WindowPlacement.Center(new WindowInteropHelper(this).Handle);
    }

    // Color is never the only cue: every lane is also labelled by name.
    private static readonly Brush[] Palette = new[] { "#62E8C2", "#87CEFA", "#E69F00", "#CC79A7", "#F0E442", "#D55E00", "#56B4E9" }
        .Select(hex => (Brush)new BrushConverter().ConvertFromString(hex)!).ToArray();
    private Brush Lane(int lane) => lane switch
    {
        ContextSummary.Shared => Brushes.LightSteelBlue,
        ContextSummary.Elsewhere => Brushes.Silver,
        _ => Palette[Array.IndexOf(view.Names, comparison?.Observers[lane] ?? view.Names[lane]) % Palette.Length]
    };

    private string[] Selected => choices.Where(c => c.IsChecked == true).Select(c => (string)c.Content).ToArray();

    private void ChangeObservers(object sender, RoutedEventArgs e)
    {
        if (Selected.Length < 2)
        {
            ((CheckBox)sender).IsChecked = true;
            span.Text = "Keep at least two logs ticked to compare them.";
            return;
        }
        RefreshComparison();
    }

    private void RefreshComparison()
    {
        updating = true;
        var names = Selected;
        comparison = new EventComparison(view, items, names, start, end);
        overlap.IsEnabled = comparison.Overlap != null;
        if (!overlap.IsEnabled) overlap.IsChecked = false;
        var files = names.Length == 2 ? "both files" : $"all {names.Length} files";
        span.Text = comparison.Overlap is { } shared
            ? $"Shared time span of {files}: {shared.First:MMM dd HH:mm:ss} – {shared.Last:MMM dd HH:mm:ss}   /   " +
                $"{view.Raid.Reference} clock   /   {comparison.Rows.Count(r => !r.InOverlap):N0} events outside this span"
            : $"No time span shared by {files}.";
        filters = Filters(names);
        direction.ItemsSource = filters.Select(f => f.Label).ToArray();
        direction.SelectedIndex = 0;
        query.Clear();
        foreach (var column in markColumns) events.Columns.Remove(column);
        markColumns.Clear();
        var seen = new Style(typeof(TextBlock));
        seen.Triggers.Add(new Trigger { Property = TextBlock.TextProperty, Value = "✓", Setters = { new Setter(TextBlock.ForegroundProperty, Palette[0]) } });
        seen.Triggers.Add(new Trigger { Property = TextBlock.TextProperty, Value = "no file", Setters = { new Setter(TextBlock.ForegroundProperty, Brushes.Gray) } });
        for (var i = 0; i < names.Length; i++)
        {
            var column = new DataGridTextColumn
            {
                Header = names[i],
                Binding = new Binding($"Marks[{i}]"),
                Width = 92,
                ElementStyle = seen
            };
            events.Columns.Insert(2 + i, column);
            markColumns.Add(column);
        }
        updating = false;
        RefreshRows();
    }

    private (string, Func<EventDifference, bool>)[] Filters(string[] names)
    {
        List<(string, Func<EventDifference, bool>)> list = [("Differences", r => r.Group == VisibilityGroup.Partial)];
        for (var i = 0; i < names.Length; i++)
        {
            var index = i;
            list.Add(($"Missed by {names[i]}", r => r.Group == VisibilityGroup.Partial && !r.Sightings[index].Seen));
        }
        if (names.Length > 2)
            for (var i = 0; i < names.Length; i++)
            {
                var index = i;
                list.Add(($"Only {names[i]}", r => r.Seen.Length == 1 && r.Sightings[index].Seen));
            }
        list.Add((names.Length == 2 ? "Both" : "Seen by all", r => r.Group == VisibilityGroup.All));
        list.Add(("All events", _ => true));
        list.Add(("Uncertain matches", r => r.Item.Uncertain));
        list.Add(("Clock lean matches", r => r.Item.LeanMatch));
        list.Add(("Possible lag", r => r.Item.PossibleLag));
        list.Add((OutsideSpan, r => !r.InOverlap && comparison?.Overlap != null));
        if (names.Length < view.Names.Length) list.Add(("Other logs only", r => r.Group == VisibilityGroup.Neither));
        return [.. list];
    }

    private void FilterChanged(object sender, RoutedEventArgs e)
    {
        if (updating) return;
        var outside = direction.SelectedItem as string == OutsideSpan;
        updating = true;
        if (sender == overlap && overlap.IsChecked == true && outside) direction.SelectedIndex = 0;
        if (sender == direction && outside) overlap.IsChecked = false;
        updating = false;
        RefreshRows();
    }

    private void RefreshRows()
    {
        if (comparison == null || direction.SelectedIndex < 0) return;
        var names = comparison.Observers;
        var rows = overlap.IsChecked == true ? comparison.Rows.Where(r => r.InOverlap).ToArray() : comparison.Rows;
        var observers = EventComparison.Totals(names, rows);
        long union = rows.Where(r => r.Group != VisibilityGroup.Neither).Sum(r => r.Amount);
        long shared = rows.Where(r => r.Group == VisibilityGroup.All).Sum(r => r.Amount);
        long other = rows.Where(r => r.Group == VisibilityGroup.Neither).Sum(r => r.Amount);
        string Share(long amount) => union > 0 ? $"{(double)amount / union:P1}" : "—";
        totals.Text = names.Count == 2
            ? $"{names[0]}  {observers[0].SeenAmount:N0}     /     {names[1]}  {observers[1].SeenAmount:N0}     /     " +
                $"{names[0]} minus {names[1]}  {observers[0].SeenAmount - observers[1].SeenAmount:+#,0;-#,0;0}     /     Pair union  {union:N0}"
            : $"Union of {names.Count} logs  {union:N0}     /     Seen by all  {shared:N0} ({Share(shared)})     /     " +
                $"Seen by only some  {union - shared:N0}";
        var counted = rows.Where(r => r.Group != VisibilityGroup.Neither).ToArray();
        long doubt = counted.Where(r => r.Item.Uncertain).Sum(r => r.Amount);
        long lagged = counted.Where(r => view.LagCopies.Contains(r.Item)).Sum(r => r.Amount);
        groups.Text = string.Join(Environment.NewLine, observers.Select(t =>
            $"{t.Observer}:  saw {t.SeenAmount:N0} ({Share(t.SeenAmount)})   ·   missed {t.MissedAmount:N0} in {t.Missed:N0} events while their file ran" +
            (t.OutsideFile > 0 ? $"   ·   {t.OutsideAmount:N0} in {t.OutsideFile:N0} events outside their file" : ""))) +
            (other > 0 ? $"{Environment.NewLine}Other logs only:  {other:N0}" : "") +
            $"{Environment.NewLine}Range  {union - lagged:N0} – {union + doubt:N0}   ·   " +
            $"uncertain one-second matches: {counted.Count(r => r.Item.Uncertain):N0} ({doubt:N0}), counted once   ·   " +
            $"possible-lag copies: {counted.Count(r => view.LagCopies.Contains(r.Item)):N0} ({lagged:N0}), counted separately   ·   " +
            $"clock lean matches: {counted.Count(r => r.Item.LeanMatch):N0}";
        var search = query.Text.Trim();
        var keep = filters[direction.SelectedIndex].Keep;
        filteredRows = rows.Where(keep).Where(r => r.Action.Contains(search, StringComparison.OrdinalIgnoreCase) ||
            r.Context.Contains(search, StringComparison.OrdinalIgnoreCase) ||
            r.SeenBy.Contains(search, StringComparison.OrdinalIgnoreCase)).ToArray();
        var range = overlap.IsChecked == true ? comparison.Overlap : null;
        RenderSummary(DifferenceSummary.Create(filteredRows, names, range?.First ?? start, range?.Last ?? end));
        ShowRows(filteredRows);
    }

    private void ShowRows(EventDifference[] selected)
    {
        events.ItemsSource = selected;
        events.SelectedIndex = selected.Length > 0 ? 0 : -1;
        if (selected.Length > 0) events.ScrollIntoView(selected[0]);
        else evidence.Text = "No matching events. Choose All events to include shared observations.";
        filtered.Text = $"Showing {selected.Length:N0} events · {selected.Sum(r => r.Amount):N0} {measure}";
    }

    private void ShowEvidence(object sender, RoutedEventArgs e)
    {
        if (events.SelectedItem is not EventDifference row || comparison == null) return;
        var lines = new List<string> { $"{row.Time:MMM dd HH:mm:ss}   {row.Action}" };
        foreach (var name in comparison.Observers.Concat(row.Item.Witnesses.Select(w => w.Character)).Distinct())
        {
            var witness = row.Item.Witnesses.FirstOrDefault(w => w.Character == name);
            if (witness == null)
            {
                var missing = row.Sightings.FirstOrDefault(s => s.Observer == name);
                lines.Add($"{name}: no matched line.   {missing?.Reason}");
                continue;
            }
            var shift = view.Raid.Result.Alignments.Single(a => a.Character == name).Offset.GetValueOrDefault();
            var file = witness.Event.Origin ?? view.Raid.Sources
                .First(s => s.Character.Equals(name, StringComparison.OrdinalIgnoreCase)).Label;
            lines.Add($"{name}   /   {file}   /   line {witness.Event.Line:N0}   /   " +
                $"{witness.Event.Time:MMM dd HH:mm:ss} → {witness.Event.Time.AddSeconds(shift):MMM dd HH:mm:ss}   {witness.Event.Text}");
        }
        evidence.Text = string.Join(Environment.NewLine, lines);
    }
}
