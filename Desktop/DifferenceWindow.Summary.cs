using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace Forge;

public partial class DifferenceWindow
{
    private Grid? focusedRow;
    private Border? focusedBar;
    private static readonly Brush TrackBackground = new SolidColorBrush(Color.FromRgb(22, 42, 61));
    private static readonly Brush FocusBackground = new SolidColorBrush(Color.FromRgb(48, 76, 99));

    private void RenderSummary(DifferenceSummary summary)
    {
        ResetFocus();
        contextRows.Children.Clear();
        contextScroller.ScrollToTop();
        axisStart.Text = summary.Start.ToString("HH:mm:ss");
        axisEnd.Text = summary.End.ToString("HH:mm:ss");
        var scale = TimeViewport.Fit(summary.Start, summary.End);
        axisMiddle.Text = scale.Length > 2 ? scale.At(.5).ToString("HH:mm:ss") : "";
        if (summary.Contexts.Length == 0)
        {
            contextRows.Children.Add(new TextBlock { Text = "No events match the current filters.", Margin = new Thickness(6) });
            return;
        }
        foreach (var context in summary.Contexts)
        {
            var row = new Grid
            {
                Height = 30,
                Background = TrackBackground,
                Margin = new Thickness(0, 0, 0, 2),
                Cursor = Cursors.Hand,
                Focusable = true
            };
            foreach (var column in summaryHeader.ColumnDefinitions)
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = column.Width });
            var color = Lane(context.Lane);
            string description = $"{context.Side}  /  {context.Context}";
            string tooltip = $"{description}\n{context.Count:N0} events · {context.Amount:N0} {measure}";
            AutomationProperties.SetName(row, tooltip);
            row.ToolTip = tooltip;
            row.MouseLeftButtonDown += (_, _) => FocusContext(row, context);
            row.KeyDown += (_, e) =>
            {
                if (e.Key is Key.Enter or Key.Space)
                {
                    FocusContext(row, context);
                    e.Handled = true;
                }
            };
            void AddText(int column, string value, Brush? brush = null)
            {
                var text = new TextBlock
                {
                    Text = value,
                    Foreground = brush ?? Brushes.White,
                    TextTrimming = TextTrimming.CharacterEllipsis,
                    VerticalAlignment = VerticalAlignment.Center,
                    Margin = new Thickness(column == 0 ? 6 : 0, 0, 5, 0)
                };
                Grid.SetColumn(text, column);
                row.Children.Add(text);
            }
            AddText(0, context.Side, color);
            AddText(1, context.Context);
            AddText(2, context.Count.ToString("N0"));
            AddText(3, context.Amount.ToString("N0"), color);
            AddText(4, context.Share?.ToString("P1") ?? "—");
            var track = new Canvas { ClipToBounds = true };
            Grid.SetColumn(track, 5);
            row.Children.Add(track);
            foreach (var bucket in context.Buckets)
            {
                var bar = new Border
                {
                    Background = color,
                    CornerRadius = new CornerRadius(1),
                    BorderBrush = Brushes.White,
                    Height = 5 + 20d * bucket.Amount / Math.Max(1, summary.Peak),
                    ToolTip = $"{description}\n{bucket.Start:HH:mm:ss} – {bucket.End:HH:mm:ss}\n" +
                        $"{bucket.Count:N0} events · {bucket.Amount:N0} {measure}\nClick to inspect this interval"
                };
                ToolTipService.SetInitialShowDelay(bar, 100);
                Canvas.SetBottom(bar, 2);
                bar.MouseLeftButtonDown += (_, e) =>
                {
                    e.Handled = true;
                    FocusContext(row, context, bar, bucket);
                };
                track.Children.Add(bar);
            }
            track.SizeChanged += (_, _) =>
            {
                for (int i = 0; i < context.Buckets.Length; i++)
                {
                    var bucket = context.Buckets[i];
                    var bar = (Border)track.Children[i];
                    double x = scale.Position(bucket.Start) * track.ActualWidth;
                    double edge = scale.Position(bucket.End.AddSeconds(1)) * track.ActualWidth;
                    Canvas.SetLeft(bar, x);
                    bar.Width = Math.Max(1, edge - x - 1);
                }
            };
            contextRows.Children.Add(row);
        }
    }

    private void FocusContext(Grid row, ContextSummary context, Border? bar = null, DifferenceBucket? bucket = null)
    {
        if (focusedRow == row && focusedBar == bar)
        {
            ResetFocus();
            ShowRows(filteredRows);
            return;
        }
        ResetFocus();
        focusedRow = row;
        row.Background = FocusBackground;
        focusedBar = bar;
        if (bar != null) bar.BorderThickness = new Thickness(1.5);
        clearFocus.IsEnabled = true;
        ShowRows(context.Rows.Where(r => bucket == null || (r.Time >= bucket.Start && r.Time <= bucket.End)).ToArray());
        if (bucket != null) filtered.Text += $"   /   {bucket.Start:HH:mm:ss} – {bucket.End:HH:mm:ss}";
    }

    private void ResetFocus()
    {
        if (focusedRow != null) focusedRow.Background = TrackBackground;
        if (focusedBar != null) focusedBar.BorderThickness = new Thickness(0);
        focusedRow = null;
        focusedBar = null;
        clearFocus.IsEnabled = false;
    }

    private void ClearFocus(object sender, RoutedEventArgs e)
    {
        ResetFocus();
        ShowRows(filteredRows);
    }

    private void ToggleSummary(object sender, RoutedEventArgs e)
    {
        bool hide = summaryPanel.IsVisible;
        summaryPanel.Visibility = hide ? Visibility.Collapsed : Visibility.Visible;
        toggleSummary.Content = hide ? "Show summary" : "Hide summary";
    }
}
