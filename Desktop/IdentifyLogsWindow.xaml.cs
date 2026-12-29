using System.Windows;
using System.Windows.Controls;

namespace Forge;

public partial class IdentifyLogsWindow : Window
{
    private readonly IReadOnlyList<LogSource> incoming;
    private readonly IReadOnlyList<LogSource> known;
    private readonly Dictionary<LogSource, (CheckBox Include, TextBox Name)> fields = [];
    internal List<LogSource> Identified { get; private set; } = [];

    internal IdentifyLogsWindow(IReadOnlyList<LogSource> incoming, IReadOnlyList<LogSource> known,
        IReadOnlyDictionary<LogSource, ObserverHint> hints)
    {
        InitializeComponent();
        this.incoming = incoming;
        this.known = known;
        server.Text = known.FirstOrDefault()?.Server ?? "teek";
        server.IsReadOnly = known.Count > 0;
        foreach (var source in incoming.Where(log => log.NeedsIdentity))
        {
            var row = new DockPanel { Margin = new Thickness(0, 4, 5, 4) };
            var include = new CheckBox
            {
                IsChecked = true,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 8, 0),
                ToolTip = "Include this log"
            };
            var name = new TextBox { Width = 165, MaxLength = 24, ToolTip = "Character name" };
            include.Checked += (_, _) => name.IsEnabled = true;
            include.Unchecked += (_, _) => name.IsEnabled = false;
            DockPanel.SetDock(name, Dock.Right);
            row.Children.Add(include);
            row.Children.Add(name);
            var details = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            details.Children.Add(new TextBlock
            {
                Text = source.Entry == null ? source.Label : $"{System.IO.Path.GetFileName(source.Path)} : {source.Entry}",
                VerticalAlignment = VerticalAlignment.Center,
                TextTrimming = TextTrimming.CharacterEllipsis,
                ToolTip = source.Path + (source.Entry == null ? "" : Environment.NewLine + source.Entry)
            });
            var reason = "No clear match · enter a character";
            if (hints.TryGetValue(source, out var hint))
            {
                name.Text = hint.Character;
                reason = $"Suggested · {hint.Matches:N0} matches in best log · {hint.Peers} supporting {(hint.Peers == 1 ? "log" : "logs")}";
                if (known.Any(log => log.Character.Equals(hint.Character, StringComparison.OrdinalIgnoreCase)))
                    reason += $" · combines with the {hint.Character} log already loaded";
            }
            details.Children.Add(new TextBlock { Text = reason, FontSize = 11, Foreground = (System.Windows.Media.Brush)FindResource("Mint") });
            row.Children.Add(details);
            rows.Children.Add(row);
            fields.Add(source, (include, name));
        }
        Loaded += (_, _) =>
        {
            var first = fields.Values.First().Name;
            first.Focus();
            first.SelectAll();
        };
    }

    private void ImportClick(object sender, RoutedEventArgs e)
    {
        var assigned = new List<LogSource>();
        foreach (var source in incoming)
        {
            if (!fields.TryGetValue(source, out var field))
            {
                assigned.Add(source);
                continue;
            }
            if (field.Include.IsChecked != true) continue;
            try
            {
                // A second file for a character already loaded is combined with it, not treated as another player.
                assigned.Add(source.Identify(field.Name.Text, server.Text));
            }
            catch (ArgumentException ex)
            {
                message.Text = $"{source.Label}: {ex.Message}";
                field.Name.Focus();
                return;
            }
        }
        if (assigned.Count == 0)
        {
            message.Text = "Choose at least one log or cancel the import.";
            return;
        }
        Identified = assigned;
        DialogResult = true;
    }
}
