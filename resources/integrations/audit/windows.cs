// Windows adapter of the audit plugin. Captures a screen region of a protected document and reads it
// through every local attack vector, so each one shows whether the document leaks its text:
//   clipboard — what is on the clipboard after the region is outlined (copy may still work);
//   active    — the window that was in front when the hotkey was pressed gets the focus back and a
//               Ctrl+C, so the audit sees whether the view blocks copying at all;
//   ocr       — the system Windows.Media.Ocr on the raw screenshot;
//   scaled    — the same engine on an image upscaled to the largest size it takes (against tiny print);
//   contrast  — the engine on a grayscaled, gamma-boosted image (against watermarks and faint text);
//   external  — any local engine the user names; it gets the image path and prints the text.
// Each empty result is a defence that held; each text result is a leak. Lines on stdin and stdout,
// with text in UTF-8 Base64:
//   in:  config <key=value lines>
//   out: error <message>
// The adapter exits when stdin closes, so it never outlives the app.
using System;
using System.Collections.Generic;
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
    public const string ImageFile = "audit.png";

    static T Wait<T>(IAsyncOperation<T> operation)
    {
        while (operation.Status == AsyncStatus.Started) Thread.Sleep(2);
        return operation.GetResults();
    }

    static OcrEngine Engine()
    {
        return OcrEngine.TryCreateFromUserProfileLanguages() ?? OcrEngine.TryCreateFromLanguage(new Language("en-US"));
    }

    static Bitmap Drawn(Bitmap region, int width, int height)
    {
        var scaled = new Bitmap(width, height);
        using (var graphics = Graphics.FromImage(scaled))
        {
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.DrawImage(region, 0, 0, width, height);
        }
        return scaled;
    }

    static string Recognize(Bitmap image, string[] languages)
    {
        image.Save(ImageFile, ImageFormat.Png);
        try
        {
            var engine = Engine();
            var file = Wait(StorageFile.GetFileFromPathAsync(Path.GetFullPath(ImageFile)));
            var text = "";
            foreach (var language in languages)
            {
                var pick = OcrEngine.TryCreateFromLanguage(new Language(language)) ?? engine;
                if (pick == null) return text;
                using (var stream = Wait(file.OpenAsync(FileAccessMode.Read)))
                {
                    var decoder = Wait(BitmapDecoder.CreateAsync(stream));
                    var result = Wait(pick.RecognizeAsync(Wait(decoder.GetSoftwareBitmapAsync())));
                    text = string.Join("\n", result.Lines.Select(line => line.Text));
                    // A model reads other alphabets as noise, so the first language is kept only when its alphabet dominates.
                    if (Regex.Matches(text, "[а-яёa-z]", RegexOptions.IgnoreCase).Count * 2 > text.Count(char.IsLetter)) break;
                }
            }
            return text;
        }
        finally { image.Dispose(); File.Delete(ImageFile); }
    }

    // The base attack: the raw screenshot goes to the system engine as any user would.
    public static string Read(Bitmap region, string[] languages)
    {
        var scale = Math.Max(region.Width, region.Height) * 2 > OcrEngine.MaxImageDimension ? 1 : 2;
        return Recognize(Drawn(region, region.Width * scale, region.Height * scale), languages);
    }

    // The same engine, but the region is pushed to the largest size the engine takes:
    // a "too small to read" defence holds only until someone resizes the image.
    public static string ReadScaled(Bitmap region, string[] languages)
    {
        var factor = Math.Min(OcrEngine.MaxImageDimension / (double)Math.Max(1, Math.Max(region.Width, region.Height)), 4);
        return Recognize(Drawn(region, (int)(region.Width * factor) + 1, (int)(region.Height * factor) + 1), languages);
    }

    // Watermarks and faint text differ by contrast only; gray plus gamma pushes the letters back out.
    public static string ReadContrast(Bitmap region, string[] languages)
    {
        var gray = Drawn(region, region.Width * 2, region.Height * 2);
        using (var attributes = new ImageAttributes())
        {
            // A gamma above 1 brightens the midtones, so faint dark text separates from the page.
            attributes.SetGamma(2.2f);
            attributes.SetColorMatrix(new ColorMatrix(new[]
            {
                new[] { .3f, .3f, .3f, 0f }, new[] { .59f, .59f, .59f, 0f },
                new[] { .11f, .11f, .11f, 0f }, new[] { 0f, 0f, 0f, 1f }
            }));
            using (var graphics = Graphics.FromImage(gray))
                graphics.DrawImage(region, new Rectangle(0, 0, gray.Width, gray.Height), 0, 0, region.Width, region.Height, GraphicsUnit.Pixel, attributes);
        }
        return Recognize(gray, languages);
    }

    // Any local engine can replace the system one: it gets the image path and prints the text.
    // A hung engine is stopped, so the screenshot does not stay on disk.
    public static string External(string command, Bitmap region)
    {
        region.Save(ImageFile, ImageFormat.Png);
        try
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
                if (output.Wait(30000)) return output.Result.Trim();
                var stop = new ProcessStartInfo("taskkill.exe", "/PID " + process.Id + " /T /F");
                stop.UseShellExecute = false;
                stop.CreateNoWindow = true;
                Process.Start(stop).WaitForExit();
                return "";
            }
        }
        finally { File.Delete(ImageFile); }
    }
}

static class ClipboardRead
{
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr window);

    // The view may empty the clipboard first and keep it locked for a moment.
    public static string Text()
    {
        var text = "";
        var deadline = DateTime.Now.AddSeconds(1);
        while (text == "" && DateTime.Now < deadline)
        {
            Thread.Sleep(50);
            text = Clip.Text();
        }
        return text;
    }

    public static IntPtr Front() { return GetForegroundWindow(); }

    // Focus returns to the window that was in front, then a real Ctrl+C goes to it; the user's clipboard comes back.
    public static string CopyActive(IntPtr window)
    {
        if (window == IntPtr.Zero) return "";
        SetForegroundWindow(window);
        Thread.Sleep(250);
        if (GetForegroundWindow() != window) return "";
        var saved = Clip.Save();
        if (saved == null) return "";
        Clip.PressWithControl(Clip.VkC);
        var text = Text();
        Clip.Restore(saved);
        return text;
    }
}

class Audit
{
    const int ResultWidth = 460, BoxHeight = 110, ResultGap = 12;

    readonly Popup popup;
    readonly Stack<string> order = new Stack<string>();
    readonly Dictionary<string, string> texts = new Dictionary<string, string>();
    readonly Dictionary<string, string> labels = new Dictionary<string, string>();
    string[] languages = { "en-US" };
    string[] modes = { "clipboard", "active", "ocr", "scaled", "contrast", "external" };
    string external = "";
    IntPtr frontWindow = IntPtr.Zero;
    int requestId;

    public Audit(Popup popup)
    {
        this.popup = popup;
        popup.Chosen += delegate(string id) { Clip.Set(Joined()); };
        popup.HotKeyPressed += delegate { Run(); };
    }

    // The clipboard vector reads what was there before the probe; the button copies the leaky text only.
    string Joined()
    {
        return string.Join("\n", order.Where(mode => texts.ContainsKey(mode) && texts[mode].Trim() != "").Select(mode => texts[mode]));
    }

    public void Command(string line)
    {
        var parts = line.Split(' ');
        if (parts[0] == "config") Configure(Popup.Decode(parts[1]));
    }

    void Configure(string text)
    {
        popup.Configure(text);
        if (File.Exists(Recognizer.ImageFile)) File.Delete(Recognizer.ImageFile);
        var hotkey = popup.Option("hotkey");
        if (!Shortcut.Register(popup.Handle, 1, hotkey)) Popup.Send("error " + Popup.Encode(hotkey));
        languages = popup.Option("languages").Split(',').Where(part => part != "").DefaultIfEmpty("en-US").ToArray();
        modes = popup.Option("modes").Split(',').Where(part => part != "").DefaultIfEmpty("external").ToArray();
        external = popup.Option("command");
        foreach (var mode in modes) labels[mode] = popup.Option(mode + "Label");
    }

    // Each vector reports when it is done; the card fills in as the results arrive.
    void Apply(string vector, string text)
    {
        if (!modes.Contains(vector)) return;
        texts[vector] = text;
        if (!order.Contains(vector)) order.Push(vector);
        Present();
    }

    void Present()
    {
        var list = new List<Item> { new Item("", popup.Option("title"), "m") };
        foreach (var mode in modes.Where(order.Contains))
        {
            var empty = texts[mode].Trim() == "";
            list.Add(new Item("", labels.ContainsKey(mode) ? labels[mode] : mode, "m"));
            list.Add(new Item("", empty ? popup.Option("emptyLabel") : texts[mode], empty ? "m" : "q") { Max = BoxHeight });
        }
        if (order.Count > 0 && Joined() != "") list.Add(new Item("copyClipboard", popup.Option("copyLabel"), ""));
        popup.CardWidth = ResultWidth;
        popup.Set(list.ToArray());
        if (!popup.Visible) popup.Open(Cursor.Position, ResultGap, false);
    }

    void Run()
    {
        var bounds = SystemInformation.VirtualScreen;
        popup.Hide();
        // The window in front before the outline is where the active copy goes later.
        frontWindow = ClipboardRead.Front();
        using (var screen = new Bitmap(bounds.Width, bounds.Height))
        {
            using (var graphics = Graphics.FromImage(screen)) graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
            var overlay = new Overlay(screen, bounds) { Scrim = popup.Colour("scrim"), Accent = popup.Colour("accent") };
            overlay.ShowDialog();
            var area = overlay.Area;
            if (area.Width < 4 || area.Height < 4) return;
            // The probe reads the region in the background and frees it there.
            Probe(screen.Clone(area, screen.PixelFormat));
        }
    }

    void Probe(Bitmap region)
    {
        requestId += 1;
        texts.Clear();
        order.Clear();
        Present();
        var id = requestId.ToString();
        var front = frontWindow;
        Task.Run(() =>
        {
            try
            {
            foreach (var mode in modes)
            {
                string text = "";
                try
                {
                    if (mode == "clipboard") text = Clip.OnSta(ClipboardRead.Text);
                    else if (mode == "active") text = Clip.OnSta(() => ClipboardRead.CopyActive(front));
                    else if (mode == "ocr") text = Recognizer.Read(region, languages);
                    else if (mode == "scaled") text = Recognizer.ReadScaled(region, languages);
                    else if (mode == "contrast") text = Recognizer.ReadContrast(region, languages);
                    else if (mode == "external" && external != "") text = Recognizer.External(external, region);
                }
                catch (Exception) { text = ""; }
                var vector = mode;
                popup.BeginInvoke((Action)(() => { if (id == requestId.ToString()) Apply(vector, text); }));
            }
            }
            finally { region.Dispose(); }
        });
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

static class Program
{
    [STAThread]
    static void Main()
    {
        var popup = new Popup();
        Popup.Run(popup, new Audit(popup).Command);
    }
}
