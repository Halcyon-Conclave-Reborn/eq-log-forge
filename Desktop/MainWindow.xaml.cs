using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using Microsoft.Win32;

namespace Forge;

public partial class MainWindow : Window
{
    private const string Format = "yyyy-MM-dd HH:mm";
    private const string PreciseFormat = "yyyy-MM-dd HH:mm:ss";
    private const int PageSize = 200;
    private readonly List<LogSource> sources = [];
    private Analysis? analysis;
    private DateTime from, to;
    private int offset;
    private CancellationTokenSource? work;
    private bool sample;
    private bool updatingInputs;
    private LogSource[] scannedSources = [];

    public MainWindow()
    {
        InitializeComponent();
        timeline.Selected += SetRange;
        start.Text = DateTime.Today.AddHours(18).ToString(Format, CultureInfo.InvariantCulture);
        end.Text = DateTime.Today.AddHours(23).AddMinutes(59).ToString(Format, CultureInfo.InvariantCulture);
        Column(clocks, "Observer", "Character");
        Column(clocks, "Shift (s)", "Offset", "+0;-0;0");
        Column(clocks, "Anchors", "Evidence", "N0");
        Column(clocks, "Decision", "Reason", fill: true);
        Column(clocks, "Sub-second lean (one-second matches)", "Lean", fill: true);
        Column(zones, "Observer", "Character");
        Column(zones, "Aligned time", "Time", "MMM dd HH:mm:ss");
        Column(zones, "Zone or loading  ·  Merged log rows are written to the export", "Text", fill: true);
        Column(statuses, "Observer", "Character");
        Column(statuses, "Signal", "Status");
        Column(statuses, "Start", "Start", "HH:mm:ss");
        Column(statuses, "Recovery", "Until");
        Column(statuses, "Seen", "Seen", "N0");
        Column(statuses, "Missed", "Missed", "N0");
        Column(statuses, "Evidence", "Evidence", fill: true);
        var wrap = new Style(typeof(TextBlock));
        wrap.Setters.Add(new Setter(TextBlock.TextWrappingProperty, TextWrapping.Wrap));
        ((DataGridTextColumn)statuses.Columns.Last()).ElementStyle = wrap;
        Column(periods, "From", "Start", "HH:mm:ss");
        Column(periods, "To", "End", "HH:mm:ss");
        Column(periods, "Events", "Events", "N0");
        Column(periods, "Leading target", "Target", fill: true);
        Column(inspector, "Time", "Time", "HH:mm:ss");
        Column(inspector, "Seen by", "Witnesses.Count");
        Column(inspector, "Type", "Representative.Kind");
        Column(inspector, "Normalized action", "Representative.Text", fill: true);
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        WindowPlacement.Center(new WindowInteropHelper(this).Handle);
    }

    private static void Column(DataGrid table, string header, string path, string? format = null, bool fill = false)
    {
        table.Columns.Add(new DataGridTextColumn
        {
            Header = header,
            Binding = new Binding(path) { StringFormat = format },
            MinWidth = 85,
            Width = fill ? new DataGridLength(1, DataGridLengthUnitType.Star) : DataGridLength.Auto
        });
    }

    private async Task Run(string message, Func<CancellationToken, Task> action)
    {
        if (work != null) return;
        using var operation = new CancellationTokenSource();
        work = operation;
        settings.IsEnabled = demo.IsEnabled = export.IsEnabled = copyNote.IsEnabled = empty.IsEnabled = false;
        cancel.Visibility = Visibility.Visible;
        status.Text = message;
        try { await action(operation.Token); }
        catch (OperationCanceledException) { status.Text = "Cancelled."; }
        catch (Exception ex) { status.Text = ex.Message; }
        finally
        {
            work = null;
            cancel.Visibility = Visibility.Collapsed;
            settings.IsEnabled = demo.IsEnabled = empty.IsEnabled = true;
            export.IsEnabled = copyNote.IsEnabled = analysis is { Names.Length: >= 2, Combat: > 0 };
        }
    }

    private void CancelClick(object sender, RoutedEventArgs e) => work?.Cancel();
    private void OnClosed(object? sender, EventArgs e) => work?.Cancel();
    private void DragFiles(object sender, DragEventArgs e)
    {
        e.Effects = work == null && e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
        e.Handled = true;
    }
    private async void FilesDropped(object sender, DragEventArgs e)
    {
        if (e.Data.GetData(DataFormats.FileDrop) is string[] paths) await Add(paths);
    }
    private async void FilesClick(object sender, RoutedEventArgs e)
    {
        var picker = new OpenFileDialog { Filter = "EQ logs and archives|*.txt;*.log;*.gz;*.zip", Multiselect = true };
        if (picker.ShowDialog(this) == true) await Add(picker.FileNames);
    }
    private async void FolderClick(object sender, RoutedEventArgs e)
    {
        var picker = new OpenFolderDialog { Title = "Select a folder of downloaded raid logs" };
        if (picker.ShowDialog(this) == true) await Add([picker.FolderName]);
    }
    private Task Add(string[] paths) => Run("Finding logs...", async token =>
    {
        var found = await Task.Run(() => LogReader.DiscoverForImport(paths, token), token);
        token.ThrowIfCancellationRequested();
        if (found.Count == 0) throw new InvalidDataException("No EQ logs found. Choose a timestamped TXT, LOG, GZ or ZIP file.");
        var incoming = found.Where(log => sample || !sources.Any(s => s.SameFile(log))).ToList();
        if (incoming.Count == 0)
        {
            status.Text = "Those logs are already loaded.";
            return;
        }
        if (incoming.Any(log => log.NeedsIdentity))
        {
            var known = (sample ? Enumerable.Empty<LogSource>() : sources)
                .Concat(incoming.Where(s => !s.NeedsIdentity)).ToList();
            status.Text = "Looking for matching first-person combat in other logs...";
            var unknown = incoming.Where(s => s.NeedsIdentity).ToArray();
            var hints = await Task.Run(() => ObserverFinder.Suggest(unknown, known, token), token);
            token.ThrowIfCancellationRequested();
            var dialog = new IdentifyLogsWindow(incoming, known, hints) { Owner = this };
            if (dialog.ShowDialog() != true)
            {
                status.Text = "Import cancelled. No logs changed.";
                return;
            }
            incoming = dialog.Identified;
        }
        if (sample) sources.Clear();
        sample = false;
        sources.AddRange(incoming);
        await ShowSources(token);
    });
    private void ClearClick(object sender, RoutedEventArgs e)
    {
        sources.Clear();
        sample = false;
        RefreshSources();
        ResetSessions();
        status.Text = "Ready for another raid.";
    }
    private async Task ShowSources(CancellationToken token)
    {
        RefreshSources();
        if (!ReferenceLogs.SequenceEqual(scannedSources) || sources.Count == 0)
            await ScanSessions(token);
        else if (Observers == 1)
            await Analyze(token);
        else
            status.Text = $"{Observers} observers. Review the time window, then reconstruct the raid.";
    }

    private int Observers => sources.Select(s => s.Character).Distinct(StringComparer.OrdinalIgnoreCase).Count();

    private void RefreshSources()
    {
        Invalidate();
        updatingInputs = true;
        var chosen = reference.SelectedItem as string;
        sourceRows.Children.Clear();
        foreach (var log in sources)
        {
            var row = new DockPanel { Margin = new Thickness(0, 3, 0, 3), ToolTip = log.Label };
            if (!sample)
            {
                var remove = new Button { Content = "×", Padding = new Thickness(7, 2, 7, 2), ToolTip = "Remove source" };
                remove.Click += async (_, _) => await Run("Updating sources...", async token =>
                {
                    sources.Remove(log);
                    await ShowSources(token);
                });
                DockPanel.SetDock(remove, Dock.Right);
                row.Children.Add(remove);
            }
            var parts = sources.Where(s => s.Character.Equals(log.Character, StringComparison.OrdinalIgnoreCase)).ToList();
            row.Children.Add(new TextBlock
            {
                Text = $"{log.Character}  /  {log.Server}" +
                    (parts.Count > 1 ? $"  ·  file {parts.IndexOf(log) + 1} of {parts.Count}" : ""),
                TextTrimming = TextTrimming.CharacterEllipsis,
                VerticalAlignment = VerticalAlignment.Center
            });
            sourceRows.Children.Add(row);
        }
        var characters = sources.Select(s => s.Character).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        reference.ItemsSource = characters;
        reference.SelectedItem = characters.FirstOrDefault(c => c.Equals(chosen, StringComparison.OrdinalIgnoreCase))
            ?? characters.FirstOrDefault();
        build.Content = characters.Count == 1 ? "View timeline" : "Reconstruct raid";
        rescan.IsEnabled = !sample && sources.Count != 0;
        updatingInputs = false;
    }

    // Every file recorded by the reference character; several files are combined into one observer.
    private LogSource[] ReferenceLogs => sources
        .Where(s => s.Character.Equals(reference.SelectedItem as string, StringComparison.OrdinalIgnoreCase)).ToArray();

    private void ResetSessions()
    {
        updatingInputs = true;
        scannedSources = [];
        sessions.ItemsSource = null;
        sessions.IsEnabled = false;
        sessionTitle.Text = "Sessions";
        evidence.Text = "";
        updatingInputs = false;
    }

    private async void ReferenceChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded || updatingInputs) return;
        Invalidate();
        if (!sample) await Run("Switching reference...", ScanSessions);
    }

    private async void RescanClick(object sender, RoutedEventArgs e) => await Run("Scanning...", ScanSessions);

    private async Task ScanSessions(CancellationToken token)
    {
        Invalidate();
        ResetSessions();
        if (ReferenceLogs is not { Length: > 0 } logs) { status.Text = "Add a character log."; return; }
        var log = logs[0];
        status.Text = $"Scanning {log.Character} for raid and combat sessions...";
        var choices = await Task.Run(() => SessionFinder.Find(logs, token), token);
        token.ThrowIfCancellationRequested();
        scannedSources = logs;
        sessionTitle.Text = $"{choices.Count(s => s.LikelyRaid)} raids · {choices.Count} sessions";
        if (choices.Count == 0)
        {
            status.Text = "No recognized combat sessions in this log. Check the file or set a manual time range.";
            return;
        }
        var ordered = choices.OrderByDescending(s => s.LikelyRaid).ToArray();
        var suggested = ordered[0];
        updatingInputs = true;
        sessions.ItemsSource = ordered;
        sessions.IsEnabled = true;
        sessions.SelectedItem = suggested;
        updatingInputs = false;
        ApplySession(suggested);
        if (Observers == 1) await Analyze(token);
        else status.Text = $"Suggested {suggested.Label}. Check the times and select Reconstruct raid.";
    }

    private void ApplySession(LogSession choice)
    {
        updatingInputs = true;
        start.Text = choice.Start.ToString(PreciseFormat, CultureInfo.InvariantCulture);
        end.Text = choice.End.ToString(PreciseFormat, CultureInfo.InvariantCulture);
        evidence.Text = choice.Evidence;
        updatingInputs = false;
        Invalidate();
    }

    private async void SessionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (updatingInputs || sessions.SelectedItem is not LogSession choice) return;
        ApplySession(choice);
        await Build();
    }
    private void InputsChanged(object sender, RoutedEventArgs e)
    {
        if (!IsLoaded || updatingInputs) return;
        sessions.SelectedIndex = -1;
        evidence.Text = "Manual window";
        Invalidate();
    }
    private void Invalidate()
    {
        analysis = null;
        export.IsEnabled = copyNote.IsEnabled = false;
        results.Visibility = Visibility.Collapsed;
        empty.Visibility = Visibility.Visible;
        timeline.LoadRaid(null);
        statuses.ItemsSource = null;
        comparison.ItemsSource = inspector.ItemsSource = periods.ItemsSource = clocks.ItemsSource = zones.ItemsSource = null;
        detail.Clear();
    }

    private async void DemoClick(object sender, RoutedEventArgs e)
    {
        if (sources.Count > 0 && !sample && MessageBox.Show(this, "Replace the current selection with sample logs?",
            "Try sample raid", MessageBoxButton.OKCancel) != MessageBoxResult.OK) return;
        sample = true;
        sources.Clear();
        sources.AddRange(Sample.Sources);
        ResetSessions();
        RefreshSources();
        reference.SelectedIndex = 0;
        start.Text = Sample.Start.ToString(Format, CultureInfo.InvariantCulture);
        end.Text = Sample.Start.AddMinutes(11).ToString(Format, CultureInfo.InvariantCulture);
        await Build();
    }
    private async void BuildClick(object sender, RoutedEventArgs e) => await Build();
    private Task Build() => Run("Preparing raid...", Analyze);
    private async Task Analyze(CancellationToken token)
    {
        string[] formats = [PreciseFormat, Format];
        if (!DateTime.TryParseExact(start.Text.Trim(), formats, CultureInfo.InvariantCulture, DateTimeStyles.None, out var first) ||
            !DateTime.TryParseExact(end.Text.Trim(), formats, CultureInfo.InvariantCulture, DateTimeStyles.None, out var last))
            throw new ArgumentException("Use yyyy-MM-dd HH:mm or yyyy-MM-dd HH:mm:ss.");
        if (end.Text.Trim().Length == Format.Length) last = last.AddSeconds(59);
        if (reference.SelectedItem is not string name) throw new ArgumentException("Add your character logs first.");
        var progress = new Progress<string>(text => { if (work?.Token == token) status.Text = text; });
        var files = sources.ToArray();
        Invalidate();
        var view = await Task.Run(() =>
        {
            var raid = sample ? Sample.Build(name, first, last, token)
                : Raid.Build(files, name, first, last, token, progress);
            return new Analysis(raid);
        }, token);
        token.ThrowIfCancellationRequested();
        analysis = view;
        Present(view);
    }
    private void Present(Analysis view)
    {
        var raid = view.Raid;
        results.Visibility = Visibility.Visible;
        empty.Visibility = Visibility.Collapsed;
        metrics.Children.Clear();
        var single = view.Names.Length == 1;
        comparisonTab.Header = single ? "Recorded totals" : "Disagreements";
        inspectDifference.Content = single ? "Inspect events" : "What differed?";
        statusHelp.Text = single
            ? "Death spans end at the next observed combat action, not necessarily resurrection. Double-click a signal to focus the timeline."
            : "Death spans end at the next observed combat action, not necessarily resurrection. Seen and missed measure observations, not range. Double-click to compare.";
        statuses.Columns.Single(c => c.Header is "Missed").Visibility = single ? Visibility.Collapsed : Visibility.Visible;
        missing.Visibility = uncertain.Visibility = lag.Visibility = single ? Visibility.Collapsed : Visibility.Visible;
        Card(single ? "OBSERVER" : "ALIGNED LOGS", single ? raid.Reference : $"{view.Names.Length} / {raid.Observers}");
        Card("COMBAT EVENTS", $"{view.Combat:N0}");
        if (single)
        {
            Card("ACTIVITY PERIODS", $"{view.Periods.Count:N0}");
            Card("OBSERVER DEATHS", $"{view.Statuses.Count(s => s.Status == "Death"):N0}");
        }
        else
        {
            Card("NOT IN REFERENCE", $"+{view.Recovered:N0}");
            Card("UNCERTAIN PAIRS", $"{view.Uncertain:N0}");
        }
        clocks.ItemsSource = raid.Result.Alignments.Select(a => new
        {
            a.Character,
            a.Offset,
            a.Evidence,
            a.Reason,
            Lean = string.Join("   ·   ", raid.Result.Leans.Where(l => l.Late == a.Character).Select(l =>
                $"1 s after {l.Early} in {l.Share:P1} of {l.Agree + l.Against:N0}" + (l.Learned ? "" : " (not learned)")))
        }).ToList();
        zones.ItemsSource = raid.Boundaries.Where(b => b.Kind is EventKind.Zone or EventKind.Loading)
            .Concat(raid.Zones.Select(z => new Boundary("Merged log", z.Time,
                $"{z.Text}   ·   agreed by {string.Join(", ", z.Observers)}", EventKind.Zone)))
            .OrderBy(b => b.Time).ToList();
        statuses.ItemsSource = view.Statuses.Where(s => s.Start >= raid.Start);
        periods.ItemsSource = view.Periods;
        timeline.LoadRaid(view);
        SetRange(raid.Start, raid.End);
        var excluded = raid.Observers - view.Names.Length;
        if (excluded > 0) tabs.SelectedItem = clockTab;
        if (single)
        {
            status.Text = $"{raid.Reference} only. " + (excluded > 0 ? $"{excluded} excluded; see Clocks & zones. " : "") +
                "Only recorded activity is visible. Coverage comparisons and master export need two aligned logs.";
            return;
        }
        status.Text = (sample ? "SIMULATED RAID    /    " : "") +
            $"{view.Observations:N0} observations → {raid.Result.Events.Count:N0} log lines. " +
            (excluded == 0 ? "" : $"{excluded} excluded; see Clocks & zones. ") +
            $"{view.LeanMatches:N0} one-second matches follow the learned clock lean and {view.Uncertain:N0} stay uncertain; both count once. " +
            $"{view.PossibleLag:N0} possible lag events kept separate. Export uses the full window.";
    }
    private void Card(string label, string value)
    {
        var panel = new StackPanel();
        panel.Children.Add(new TextBlock { Text = label, FontSize = 11, Foreground = (Brush)FindResource("Muted") });
        panel.Children.Add(new TextBlock { Text = value, FontSize = 23, FontWeight = FontWeights.SemiBold });
        metrics.Children.Add(new Border
        {
            Child = panel,
            Background = ColorBrush("#17293D"),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(12, 9, 12, 9),
            Margin = new Thickness(0, 0, 6, 0)
        });
    }
    private static Brush ColorBrush(string hex) => (Brush)new BrushConverter().ConvertFromString(hex)!;
    private void ResetClick(object sender, RoutedEventArgs e)
    {
        if (analysis != null) SetRange(analysis.Raid.Start, analysis.Raid.End);
    }
    private void SetRange(DateTime first, DateTime last)
    {
        from = first;
        to = last;
        timeline.Highlight(first, last);
        scope.Text = analysis?.Names.Length == 1 ? $"Recorded   {first:MMM d HH:mm:ss} – {last:MMM d HH:mm:ss}" :
            $"Comparing   {first:MMM d HH:mm:ss} – {last:MMM d HH:mm:ss}     /     Export always covers the whole raid";
        tabs.SelectedIndex = 0;
        query.Clear();
        uncertain.IsChecked = missing.IsChecked = lag.IsChecked = false;
        offset = 0;
        Compare();
        Events();
    }
    private void MetricChanged(object sender, SelectionChangedEventArgs e) => Compare();
    private void Compare()
    {
        if (analysis is not { } view) return;
        comparison.Columns.Clear();
        Column(comparison, metric.SelectedIndex == 1 ? "Target" : "Actor", "Actor", fill: true);
        for (int i = 0; i < view.Names.Length; i++) Column(comparison, view.Names[i], $"Seen[{i}]", "N0");
        if (view.Names.Length > 1)
        {
            Column(comparison, "Union", "Combined", "N0");
            Column(comparison, $"+ vs {view.Names[0]}", "Missing", "N0");
            Column(comparison, "Uncertain", "Uncertain", "N0");
            Column(comparison, "Low", "AtLeast", "N0");
            comparison.Columns[^1].Header = new TextBlock
            {
                Text = "Low",
                ToolTip = "Union if every possible-lag pair were one event recorded late"
            };
            Column(comparison, "High", "UpTo", "N0");
            comparison.Columns[^1].Header = new TextBlock
            {
                Text = "High",
                ToolTip = "Union if every uncertain one-second match were two separate events"
            };
        }
        comparison.ItemsSource = view.Compare(from, to, metric.SelectedIndex == 2 ? EventKind.Heal : EventKind.Damage,
            metric.SelectedIndex == 1);
    }
    private void FocusPeriod(object sender, MouseButtonEventArgs e)
    {
        if (periods.SelectedItem is Period p) SetRange(p.Start, p.End);
    }
    private void FocusStatus(object sender, MouseButtonEventArgs e)
    {
        if (statuses.SelectedItem is ObserverStatus row) SetRange(row.Start, row.Last);
    }
    private void ComparisonSelected(object sender, SelectionChangedEventArgs e) =>
        inspectDifference.IsEnabled = comparison.SelectedItem is Difference;

    private void InspectActor(object sender, RoutedEventArgs e)
    {
        if (comparison.SelectedItem is not Difference row || analysis is not { } view) return;
        if (view.Names.Length > 1)
        {
            new DifferenceWindow(view, row.Actor, from, to, metric.SelectedIndex == 2 ? EventKind.Heal : EventKind.Damage,
                metric.SelectedIndex == 1)
            { Owner = this }.ShowDialog();
            return;
        }
        uncertain.IsChecked = lag.IsChecked = false;
        missing.IsChecked = row.Missing > 0;
        query.Text = row.Actor;
        offset = 0;
        Events();
        tabs.SelectedIndex = 2;
    }
    private void QueryChanged(object sender, RoutedEventArgs e) { offset = 0; Events(); }
    private void PreviousClick(object sender, RoutedEventArgs e) { offset = Math.Max(0, offset - PageSize); Events(); }
    private void NextClick(object sender, RoutedEventArgs e)
    {
        if (inspector.Items.Count == PageSize) { offset += PageSize; Events(); }
    }
    private void Events()
    {
        if (analysis is not { } view) return;
        var text = query.Text.Trim();
        var onlyUncertain = uncertain.IsChecked == true;
        var onlyMissing = missing.IsChecked == true;
        var onlyLag = lag.IsChecked == true;
        var selected = view.Range(from, to).Where(item => (!onlyUncertain || item.Uncertain) &&
            (!onlyLag || item.PossibleLag) &&
            (!onlyMissing || !item.Witnesses.Any(w => w.Character == view.Raid.Reference)) &&
            item.Representative.Text.Contains(text, StringComparison.OrdinalIgnoreCase))
            .Skip(offset).Take(PageSize).ToArray();
        inspector.ItemsSource = selected;
        inspector.SelectedIndex = selected.Length > 0 ? 0 : -1;
        page.Text = selected.Length == 0 ? "No more results" : $"{offset + 1:N0}–{offset + selected.Length:N0}";
    }
    private void InspectEvent(object sender, SelectionChangedEventArgs e)
    {
        detail.Text = inspector.SelectedItem is UnionEvent item ?
            $"{(item.Uncertain ? "Uncertain ±1s • counted once" : item.LeanMatch ? "One-second clock lean • counted once" : "Observed")}" +
            $"{(item.PossibleLag ? " • possible lag, kept separate" : "")}   /   {item.Representative.Text}\n" +
            string.Join("\n", item.Witnesses.Select(w =>
                $"{w.Character}    line {w.Event.Line:N0}{(w.Event.Origin is { } file ? $" of {file}" : "")}    " +
                $"{w.Event.Time:MMM dd HH:mm:ss} → {item.Time:MMM dd HH:mm:ss}")) : "";
    }
    private void CopyNoteClick(object sender, RoutedEventArgs e)
    {
        if (analysis is not { } view) return;
        try
        {
            Clipboard.SetText(CoverageNote.Create(view));
            status.Text = "Copied a short summary of how this parse was built. Paste it next to the parse in Discord.";
        }
        catch (System.Runtime.InteropServices.ExternalException)
        {
            status.Text = "The clipboard is busy. Try Copy summary again.";
        }
    }
    private async void ExportClick(object sender, RoutedEventArgs e)
    {
        if (analysis is not { } view) return;
        var picker = new SaveFileDialog { FileName = view.Raid.FileName, Filter = "EQ log|*.txt", OverwritePrompt = false };
        if (picker.ShowDialog(this) != true) return;
        bool proof = audit.IsChecked == true;
        var path = picker.FileName;
        await Run("Writing master log...", async token =>
        {
            await Task.Run(() => view.Raid.Export(path, proof, token), token);
            status.Text = $"Saved {path}. Open in EQLogParser with Everything." + (proof ? " Keep the audit local." : "");
        });
    }
}
