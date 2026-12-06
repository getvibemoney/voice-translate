// Windows adapter of the OCR plugin. Reads a screen region with the Windows OCR model, offline.
//   in:  config <key=value lines>      show <id> <text>
//   out: translate <id> <text>         error <message>
// Text is UTF-8 Base64. The adapter exits when stdin closes.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Windows.Foundation;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage;

static class Recognizer
{
    const int MaxScale = 2;
    public const string ImageFile = "region.png";

    static T Wait<T>(IAsyncOperation<T> operation)
    {
        while (operation.Status == AsyncStatus.Started) Thread.Sleep(2);
        return operation.GetResults();
    }

    static string Read(string language)
    {
        var engine = OcrEngine.TryCreateFromLanguage(new Language(language)) ?? OcrEngine.TryCreateFromUserProfileLanguages();
        if (engine == null) return "";
        var file = Wait(StorageFile.GetFileFromPathAsync(Path.GetFullPath(ImageFile)));
        using (var stream = Wait(file.OpenAsync(FileAccessMode.Read)))
        {
            var decoder = Wait(BitmapDecoder.CreateAsync(stream));
            var result = Wait(engine.RecognizeAsync(Wait(decoder.GetSoftwareBitmapAsync())));
            return string.Join("\n", result.Lines.Select(line => line.Text));
        }
    }

    const int CommandTimeoutMs = 14000;

    // Any local engine can replace the system one: it gets the image path and prints the text.
    // A hung engine is stopped, so the screenshot does not stay on disk.
    static string External(string command)
    {
        var line = command.Replace("{image}", "\"" + Path.GetFullPath(ImageFile) + "\"");
        var info = new ProcessStartInfo("cmd.exe", "/s /c \"" + line + "\"");
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardOutput = true;
        info.StandardOutputEncoding = Encoding.UTF8;
        using (var process = Process.Start(info))
        {
            var output = process.StandardOutput.ReadToEndAsync();
            if (output.Wait(CommandTimeoutMs)) return output.Result.Trim();
            var stop = new ProcessStartInfo("taskkill.exe", "/PID " + process.Id + " /T /F");
            stop.UseShellExecute = false;
            stop.CreateNoWindow = true;
            Process.Start(stop).WaitForExit();
            return "";
        }
    }

    // A model reads other alphabets as noise, so the first language is kept only when its alphabet dominates.
    public static string Text(Bitmap region, string[] languages, string detect, string command)
    {
        var scale = Math.Max(region.Width, region.Height) * MaxScale > OcrEngine.MaxImageDimension ? 1 : MaxScale;
        using (var scaled = new Bitmap(region.Width * scale, region.Height * scale))
        {
            using (var graphics = Graphics.FromImage(scaled))
            {
                graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                graphics.DrawImage(region, 0, 0, scaled.Width, scaled.Height);
            }
            scaled.Save(ImageFile, ImageFormat.Png);
        }
        try
        {
            if (command != "") return External(command);
            var text = "";
            foreach (var language in languages)
            {
                text = Read(language);
                if (Regex.Matches(text, detect, RegexOptions.IgnoreCase).Count * 2 > text.Count(char.IsLetter)) break;
            }
            return text;
        }
        finally { File.Delete(ImageFile); }
    }
}

class Overlay : Form
{
    readonly Bitmap screen;
    Point start;
    public Rectangle Area;
    public Color Scrim, Accent;

    public Overlay(Bitmap screen, Rectangle bounds)
    {
        this.screen = screen;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Bounds = bounds;
        TopMost = true;
        ShowInTaskbar = false;
        DoubleBuffered = true;
        KeyPreview = true;
        Cursor = Cursors.Cross;
    }

    protected override void OnShown(EventArgs e) { base.OnShown(e); Activate(); }

    protected override void OnKeyDown(KeyEventArgs e) { if (e.KeyCode == Keys.Escape) Close(); }

    protected override void OnMouseDown(MouseEventArgs e) { start = e.Location; }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left) return;
        Area = Rectangle.FromLTRB(Math.Min(start.X, e.X), Math.Min(start.Y, e.Y), Math.Max(start.X, e.X), Math.Max(start.Y, e.Y));
        Invalidate();
    }

    protected override void OnMouseUp(MouseEventArgs e) { Close(); }

    protected override void OnPaint(PaintEventArgs e)
    {
        e.Graphics.DrawImageUnscaled(screen, 0, 0);
        using (var shade = new SolidBrush(Scrim)) e.Graphics.FillRectangle(shade, ClientRectangle);
        if (Area.Width == 0 || Area.Height == 0) return;
        e.Graphics.DrawImage(screen, Area, Area, GraphicsUnit.Pixel);
        using (var frame = new Pen(Accent)) e.Graphics.DrawRectangle(frame, Area);
    }
}

class Reader
{
    const int ReadTimeoutMs = 15000, ResultWidth = 460, BoxHeight = 120, ResultGap = 12;
    readonly Popup popup;
    string source = "", translation = "";
    int requestId;
    bool selecting;

    public Reader(Popup popup)
    {
        this.popup = popup;
        popup.Chosen += delegate(string id) { Copy(id == "copySource" ? source : translation); };
        popup.HotKeyPressed += delegate { if (!selecting) SelectRegion(); };
    }

    static void Copy(string text) { Clip.Set(text); }

    public void Command(string line)
    {
        var parts = line.Split(' ');
        if (parts[0] == "config") Configure(Popup.Decode(parts[1]));
        else if (parts[0] == "show" && parts[1] == requestId.ToString())
        {
            translation = Popup.Decode(parts[2]);
            if (popup.Visible) Present();
        }
    }

    void Configure(string text)
    {
        popup.Configure(text);
        if (File.Exists(Recognizer.ImageFile)) File.Delete(Recognizer.ImageFile);
        var hotkey = popup.Option("hotkey");
        if (!Shortcut.Register(popup.Handle, 1, hotkey)) Popup.Send("error " + Popup.Encode(hotkey));
    }

    // The recognized text on a sunken block, its translation below, each with its own copy button.
    void Present()
    {
        popup.CardWidth = ResultWidth;
        popup.Set(new[]
        {
            new Item("", popup.Option("title"), "m"),
            new Item("", source, "q") { Max = BoxHeight },
            new Item("copySource", popup.Option("copySourceLabel"), ""),
            new Item("", "-", ""),
            new Item("", translation, "") { Max = BoxHeight },
            new Item("copyTranslation", popup.Option("copyTranslationLabel"), "")
        });
        if (!popup.Visible) popup.Open(Cursor.Position, ResultGap, false);
    }

    void SelectRegion()
    {
        var bounds = SystemInformation.VirtualScreen;
        popup.Hide();
        selecting = true;
        using (var screen = new Bitmap(bounds.Width, bounds.Height))
        {
            using (var graphics = Graphics.FromImage(screen)) graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
            using (var overlay = new Overlay(screen, bounds) { Scrim = popup.Colour("scrim"), Accent = popup.Colour("accent") })
            {
                overlay.ShowDialog();
                selecting = false;
                var area = overlay.Area;
                if (area.Width < 4 || area.Height < 4) return;
                using (var region = screen.Clone(area, screen.PixelFormat)) Recognize(region);
            }
        }
    }

    void Recognize(Bitmap region)
    {
        var languages = popup.Option("languages").Split(',');
        var detect = popup.Option("detect");
        var command = popup.Option("command");
        var text = "";
        try
        {
            var reading = Task.Run(() => Recognizer.Text(region, languages, detect, command));
            if (reading.Wait(ReadTimeoutMs)) text = reading.Result;
        }
        catch (AggregateException) { }
        requestId += 1;
        source = text == "" ? popup.Option("emptyLabel") : text;
        translation = text == "" ? "" : popup.Option("pendingLabel");
        if (text != "") Popup.Send("translate " + requestId + " " + Popup.Encode(text));
        Present();
    }
}

static class Program
{
    [STAThread]
    static void Main()
    {
        var popup = new Popup();
        Popup.Run(popup, new Reader(popup).Command);
    }
}
