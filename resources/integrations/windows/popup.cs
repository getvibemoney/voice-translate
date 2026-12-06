// Shared window of the Windows adapters: the one place that decides how their windows look.
// A layered card with per-pixel alpha, drawn by hand: rounded corners, soft shadow, text rows with hover.
// It never takes focus and hides on a click elsewhere or Esc. Colours and sizes come from the adapter settings:
//   card text muted sunken hover line accent on-accent (#RRGGBB or #RRGGBBAA), radius shadow (pixels at 96 dpi).
// Items are laid out in lines. Flags: r menu row, p filled button, i same line as the previous item, d disabled,
// c checked, m muted text, q text on a sunken block. An item without id is a wrapped text, the text "-" a separator.
#pragma warning disable 649
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

class Item
{
    public string Id, Text, Flags;
    public int Max, Scroll, Full;
    public Rectangle Box;

    public Item(string id, string text, string flags) { Id = id; Text = text; Flags = flags; }

    public bool Has(char flag) { return Flags.IndexOf(flag) >= 0; }
    public bool Button { get { return Id != "" && Text != "-"; } }
    public bool Active { get { return Button && !Has('d'); } }
    public bool Pill { get { return Button && !Has('r'); } }
}

static class Shortcut
{
    [DllImport("user32")] static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
    [DllImport("user32")] static extern bool UnregisterHotKey(IntPtr window, int id);

    // "Ctrl+Alt+G". False only when a key is named and Windows refuses it.
    public static bool Register(IntPtr window, int id, string text)
    {
        uint modifiers = 0, key = 0;
        foreach (var part in text.Split('+'))
        {
            if (part == "Ctrl") modifiers |= 2;
            else if (part == "Alt") modifiers |= 1;
            else if (part == "Shift") modifiers |= 4;
            else if (part == "Win") modifiers |= 8;
            else if (part != "")
            {
                Keys parsed;
                if (!Enum.TryParse(part, true, out parsed)) return false;
                key = (uint)parsed;
            }
        }
        UnregisterHotKey(window, id);
        return key == 0 || RegisterHotKey(window, id, modifiers, key);
    }
}

class Popup : Form
{
    const int WmHotKey = 0x312, WmMouseActivate = 0x21, MaNoActivate = 3, VkEscape = 0x1B;
    const int WsExLayered = 0x80000, WsExTopmost = 0x8, WsExToolWindow = 0x80, WsExNoActivate = 0x8000000;
    // Sizes at 96 dpi.
    const int Pad = 6, Gap = 2, TextPad = 12, TextRise = 6, Pill = 28, PillPad = 12, Rule = 9, Mark = 18;
    const float ShadowPeak = 0.14f, Soft = 0.6f;

    [StructLayout(LayoutKind.Sequential)]
    struct Blend { public byte Op, Flags, Alpha, Format; }

    [DllImport("user32")] static extern bool SetProcessDPIAware();
    [DllImport("user32")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32")] static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("user32")] static extern bool UpdateLayeredWindow(IntPtr window, IntPtr screen, ref Point position, ref Size size, IntPtr source, ref Point origin, int key, ref Blend blend, int flags);
    [DllImport("gdi32")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32")] static extern IntPtr SelectObject(IntPtr dc, IntPtr item);
    [DllImport("gdi32")] static extern bool DeleteObject(IntPtr item);
    [DllImport("gdi32")] static extern bool DeleteDC(IntPtr dc);

    static readonly object output = new object();
    readonly Dictionary<string, string> config = new Dictionary<string, string>();
    readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer();
    readonly StringFormat wrap = new StringFormat(StringFormat.GenericTypographic), line = new StringFormat(StringFormat.GenericTypographic);
    Item[] items = new Item[0];
    Item hot;
    Font font;
    Rectangle frame, card;
    Point anchor;
    int distance, margin;
    float scale = 1;
    int[] shade = new int[0];
    bool above, pressed, marks, mouseWas;

    // CardWidth: fixed width at 96 dpi, or 0 to fit the content. CardMin: the least width of a fitted card.
    public int CardWidth, CardMin;
    public event Action<string> Chosen;
    public event Action<int> HotKeyPressed;

    static Popup() { SetProcessDPIAware(); }

    public Popup()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        line.FormatFlags |= StringFormatFlags.NoWrap;
        line.LineAlignment = StringAlignment.Center;
        line.Trimming = StringTrimming.EllipsisCharacter;
        poll.Interval = 30;
        poll.Tick += delegate { Poll(); };
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams
    {
        get
        {
            var value = base.CreateParams;
            value.ExStyle |= WsExLayered | WsExTopmost | WsExToolWindow | WsExNoActivate;
            return value;
        }
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == WmMouseActivate) { message.Result = (IntPtr)MaNoActivate; return; }
        if (message.Msg == WmHotKey && HotKeyPressed != null) HotKeyPressed(message.WParam.ToInt32());
        base.WndProc(ref message);
    }

    protected override void OnPaintBackground(PaintEventArgs e) { }

    protected override void OnVisibleChanged(EventArgs e)
    {
        base.OnVisibleChanged(e);
        hot = null;
        pressed = false;
        mouseWas = Buttons();
        poll.Enabled = Visible;
    }

    static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }
    static bool Buttons() { return Down(1) || Down(2) || Down(4); }

    void Poll()
    {
        var down = Buttons();
        if ((down && !mouseWas && !Over(Cursor.Position)) || Down(VkEscape)) Hide();
        mouseWas = down;
    }

    // Lines of the adapter protocol: text is UTF-8 Base64.
    public static string Encode(string text) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(text)); }
    public static string Decode(string text) { return Encoding.UTF8.GetString(Convert.FromBase64String(text)); }

    public static void Send(string text) { lock (output) { Console.Out.WriteLine(text); Console.Out.Flush(); } }

    // Reads the commands from stdin and runs them on the window thread. The adapter ends when stdin closes.
    public static void Run(Popup popup, Action<string> command)
    {
        GC.KeepAlive(popup.Handle);
        var reader = new Thread(delegate()
        {
            string text;
            while ((text = Console.In.ReadLine()) != null)
            {
                var item = text;
                // A bad line is reported, never a dialog that freezes the helper.
                popup.BeginInvoke((Action)delegate
                {
                    try { command(item); }
                    catch (Exception error) { Send("error " + Encode(error.Message)); }
                });
            }
            popup.BeginInvoke((Action)Application.Exit);
        });
        reader.IsBackground = true;
        reader.Start();
        Application.Run();
    }

    public void Configure(string text)
    {
        foreach (var item in text.Split('\n'))
        {
            var index = item.IndexOf('=');
            if (index > 0) config[item.Substring(0, index)] = item.Substring(index + 1);
        }
    }

    public string Option(string key) { string value; return config.TryGetValue(key, out value) ? value : ""; }

    public float Number(string key)
    {
        float value;
        return float.TryParse(Option(key), NumberStyles.Float, CultureInfo.InvariantCulture, out value) ? value : 0;
    }

    public Color Colour(string key)
    {
        uint value;
        var hex = Option(key).TrimStart('#');
        if ((hex.Length != 6 && hex.Length != 8) || !uint.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out value)) return Color.Empty;
        return hex.Length == 8 ? Color.FromArgb((int)(value & 255), (int)(value >> 24), (int)(value >> 16 & 255), (int)(value >> 8 & 255))
            : Color.FromArgb((int)(value >> 16), (int)(value >> 8 & 255), (int)(value & 255));
    }

    static Color Mix(Color a, Color b, float part)
    {
        return Color.FromArgb(a.A, (int)(a.R + (b.R - a.R) * part), (int)(a.G + (b.G - a.G) * part), (int)(a.B + (b.B - a.B) * part));
    }

    int S(float value) { return (int)Math.Round(value * scale); }

    float Radius() { return Math.Min(Number("radius") * scale, Math.Min(card.Width, card.Height) / 2f); }

    // The card of the window in screen pixels, without the shadow.
    public bool Over(Point point)
    {
        return Visible && new Rectangle(frame.X + card.X, frame.Y + card.Y, card.Width, card.Height).Contains(point);
    }

    // Replaces the content. A window that is already shown keeps its anchor and changes size in place.
    public void Set(Item[] list)
    {
        items = list;
        hot = null;
        using (var g = Graphics.FromHwnd(IntPtr.Zero))
        {
            scale = g.DpiX / 96;
            g.TextRenderingHint = TextRenderingHint.AntiAlias;
            if (font != null) font.Dispose();
            font = new Font(Option("font"), Number("fontSize") * scale, FontStyle.Regular, GraphicsUnit.Pixel);
            Measure(g);
        }
        if (Visible) Reposition();
    }

    // Shows the card with its left edge at the point, the given distance above it (below when there is no room).
    public void Open(Point point, int away, bool top)
    {
        anchor = point;
        distance = away;
        above = top;
        Reposition();
        if (!Visible) Show();
    }

    void Measure(Graphics g)
    {
        var lines = new List<List<Item>>();
        foreach (var item in items)
        {
            if (!item.Has('i') || lines.Count == 0) lines.Add(new List<Item>());
            lines[lines.Count - 1].Add(item);
        }
        marks = items.Any(item => item.Has('c'));
        int gap = S(Gap), inner = CardWidth > 0 ? S(CardWidth) - 2 * S(Pad) : 0;
        foreach (var item in items)
        {
            if (item.Text == "-") item.Box = new Rectangle(0, 0, 0, S(Rule));
            else if (item.Id == "")
            {
                var size = g.MeasureString(item.Text, font, inner > 0 ? inner - 2 * S(TextPad) : 100000, wrap);
                item.Full = (int)Math.Ceiling(size.Height);
                var shown = item.Max > 0 ? Math.Min(item.Full, S(item.Max) / font.Height * font.Height) : item.Full;
                item.Box = new Rectangle(0, 0, (int)Math.Ceiling(size.Width) + 2 * S(TextPad), shown + 2 * S(TextRise));
            }
            else
            {
                var width = (int)Math.Ceiling(g.MeasureString(item.Text, font, 100000, line).Width);
                item.Box = item.Pill ? new Rectangle(0, 0, width + 2 * S(PillPad), S(Pill))
                    : new Rectangle(0, 0, width + 2 * S(TextPad) + (marks ? S(Mark) : 0), S(Number("row")));
            }
        }
        if (inner == 0) inner = Math.Max(lines.Count == 0 ? 0 : lines.Max(row => row.Sum(item => item.Box.Width) + gap * (row.Count - 1)), S(CardMin) - 2 * S(Pad));
        var y = S(Pad);
        foreach (var row in lines)
        {
            int x = S(Pad), height = row.Max(item => item.Box.Height);
            foreach (var item in row)
            {
                var width = item.Pill || row.Count > 1 ? item.Box.Width : inner;
                item.Box = new Rectangle(x, y + (height - item.Box.Height) / 2, width, item.Box.Height);
                x += width + gap;
            }
            y += height + gap;
        }
        var blur = S(Number("shadow"));
        margin = blur + blur / 3;
        card = new Rectangle(margin, margin, inner + 2 * S(Pad), Math.Max(y - gap + S(Pad), 2 * S(Pad)));
        frame.Size = new Size(card.Width + 2 * margin, card.Height + 2 * margin);
        shade = Shade(blur);
    }

    // A soft shadow: distance to the rounded card, a Gaussian falloff, a little lower than the card.
    int[] Shade(int blur)
    {
        var pixels = new int[frame.Width * frame.Height];
        float radius = Radius(), sigma = blur / 3f, cx = card.X + card.Width / 2f, cy = card.Y + card.Height / 2f + blur / 3f;
        for (var y = 0; y < frame.Height && blur > 0; y++)
        {
            for (var x = 0; x < frame.Width; x++)
            {
                float qx = Math.Abs(x + 0.5f - cx) - (card.Width / 2f - radius), qy = Math.Abs(y + 0.5f - cy) - (card.Height / 2f - radius);
                var d = (float)Math.Sqrt(Math.Pow(Math.Max(qx, 0), 2) + Math.Pow(Math.Max(qy, 0), 2)) + Math.Min(Math.Max(qx, qy), 0) - radius;
                if (d < blur) pixels[y * frame.Width + x] = (int)(255 * ShadowPeak * Math.Exp(-Math.Pow(Math.Max(d, 0) / sigma, 2) / 2)) << 24;
            }
        }
        return pixels;
    }

    void Reposition()
    {
        var area = Screen.FromPoint(anchor).WorkingArea;
        var x = Math.Max(area.Left, Math.Min(anchor.X, area.Right - card.Width));
        var y = anchor.Y - S(distance) - card.Height;
        if (!above || y < area.Top) y = anchor.Y + S(distance);
        y = Math.Max(area.Top, Math.Min(y, area.Bottom - card.Height));
        frame.Location = new Point(x - margin, y - margin);
        Push();
    }

    void Push()
    {
        var screen = GetDC(IntPtr.Zero);
        var memory = CreateCompatibleDC(screen);
        Point position = frame.Location, origin = Point.Empty;
        var size = frame.Size;
        var blend = new Blend { Alpha = 255, Format = 1 };
        using (var bitmap = Render())
        {
            var handle = bitmap.GetHbitmap(Color.FromArgb(0));
            var old = SelectObject(memory, handle);
            UpdateLayeredWindow(Handle, screen, ref position, ref size, memory, ref origin, 0, ref blend, 2);
            SelectObject(memory, old);
            DeleteObject(handle);
        }
        DeleteDC(memory);
        ReleaseDC(IntPtr.Zero, screen);
    }

    // The window as a bitmap with premultiplied alpha.
    public Bitmap Render()
    {
        var bitmap = new Bitmap(frame.Width, frame.Height, PixelFormat.Format32bppPArgb);
        var data = bitmap.LockBits(new Rectangle(Point.Empty, frame.Size), ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
        Marshal.Copy(shade, 0, data.Scan0, shade.Length);
        bitmap.UnlockBits(data);
        using (var g = Graphics.FromImage(bitmap))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.AntiAlias;
            Fill(g, card, Colour("card"), Radius());
            g.TranslateTransform(card.X, card.Y);
            foreach (var item in items) Draw(g, item);
        }
        return bitmap;
    }

    static void Fill(Graphics g, Rectangle r, Color color, float radius)
    {
        using (var path = new GraphicsPath())
        using (var brush = new SolidBrush(color))
        {
            var d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
            if (d < 1) path.AddRectangle(r);
            else
            {
                path.AddArc(r.X, r.Y, d, d, 180, 90);
                path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
                path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
                path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
                path.CloseFigure();
            }
            g.FillPath(brush, path);
        }
    }

    void Draw(Graphics g, Item item)
    {
        var box = item.Box;
        int pad = S(TextPad), rise = S(TextRise);
        var inner = Radius() * Soft;
        if (item.Text == "-")
        {
            Fill(g, new Rectangle(box.X + pad, box.Y + box.Height / 2, box.Width - 2 * pad, Math.Max(1, S(1))), Colour("line"), 0);
            return;
        }
        if (item.Id == "")
        {
            if (item.Has('q')) Fill(g, box, Colour("sunken"), inner);
            var text = new Rectangle(box.X + pad, box.Y + rise, box.Width - 2 * pad, box.Height - 2 * rise);
            using (var brush = new SolidBrush(Colour(item.Has('m') ? "muted" : "text")))
            {
                g.SetClip(text);
                g.DrawString(item.Text, font, brush, new RectangleF(text.X, text.Y - item.Scroll, text.Width, item.Full + text.Height), wrap);
                g.ResetClip();
            }
            if (item.Full > text.Height)
                Fill(g, new Rectangle(box.Right - S(6), text.Y + (int)((long)text.Height * item.Scroll / item.Full), S(3), text.Height * text.Height / item.Full),
                    Color.FromArgb(110, Colour("muted")), S(1.5f));
            return;
        }
        var primary = item.Has('p');
        var on = item == hot && item.Active;
        Color back = primary ? Colour("accent") : Color.Empty;
        if (on) back = primary ? Mix(back, Colour("text"), pressed ? 0.35f : 0.18f) : Colour(pressed ? "line" : "hover");
        if (back.A > 0) Fill(g, box, back, inner);
        var left = box.X + (item.Pill ? S(PillPad) : pad + (marks ? S(Mark) : 0));
        if (item.Has('c'))
        {
            float unit = S(1), x = box.X + pad, y = box.Y + box.Height / 2f;
            using (var pen = new Pen(Colour("accent"), 1.6f * scale) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                g.DrawLines(pen, new[] { new PointF(x, y), new PointF(x + 3 * unit, y + 3 * unit), new PointF(x + 9 * unit, y - 3.5f * unit) });
        }
        using (var brush = new SolidBrush(Colour(primary ? "on-accent" : item.Active && !item.Has('m') ? "text" : "muted")))
            g.DrawString(item.Text, font, brush, new RectangleF(left, box.Y, box.Right - left - pad, box.Height), line);
    }

    Item At(MouseEventArgs e)
    {
        var point = new Point(e.X - card.X, e.Y - card.Y);
        return items.FirstOrDefault(item => item.Box.Contains(point));
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        var found = At(e);
        if (found != null && !found.Active) found = null;
        if (found == hot) return;
        hot = found;
        Push();
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        base.OnMouseLeave(e);
        if (pressed) return;
        hot = null;
        Push();
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left || hot == null) return;
        pressed = true;
        Push();
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        var found = At(e);
        var chosen = pressed && found == hot ? hot : null;
        pressed = false;
        if (chosen == null) { hot = null; Push(); return; }
        Push();
        if (Chosen != null) Chosen(chosen.Id);
    }

    protected override void OnMouseWheel(MouseEventArgs e)
    {
        var item = At(e);
        var shown = item == null ? 0 : item.Box.Height - 2 * S(TextRise);
        if (item == null || item.Id != "" || item.Full <= shown) return;
        item.Scroll = Math.Max(0, Math.Min(item.Scroll - e.Delta / 120 * 3 * font.Height, item.Full - shown));
        Push();
    }
}

/* The clipboard belongs to the user: what an adapter puts there for a moment goes back. Calls need an STA thread. */
static class Clip
{
    public const byte VkC = 0x43, VkV = 0x56;
    const byte VkControl = 0x11;
    const uint KeyUp = 2;
    [DllImport("user32")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);

    public static void PressWithControl(byte key)
    {
        keybd_event(VkControl, 0, 0, UIntPtr.Zero);
        keybd_event(key, 0, 0, UIntPtr.Zero);
        keybd_event(key, 0, KeyUp, UIntPtr.Zero);
        keybd_event(VkControl, 0, KeyUp, UIntPtr.Zero);
    }

    // Password managers mark what they copy.
    public static string Text()
    {
        try { return Clipboard.ContainsText() && !Clipboard.ContainsData("ExcludeClipboardContentFromMonitorProcessing") ? Clipboard.GetText() : ""; }
        catch (ExternalException) { return ""; }
    }

    public static bool Set(string text)
    {
        if (text == "") return false;
        try { Clipboard.SetDataObject(text, true, 5, 50); return true; }
        catch (ExternalException) { return false; }
    }

    /* Null means the content could not be copied, so the caller must not replace it. */
    public static DataObject Save()
    {
        try
        {
            var source = Clipboard.GetDataObject();
            var copy = new DataObject();
            if (source == null) return copy;
            var formats = source.GetFormats(false);
            foreach (var format in formats)
            {
                try { copy.SetData(format, false, source.GetData(format, false)); }
                catch (Exception) { }
            }
            return formats.Length > 0 && copy.GetFormats().Length == 0 ? null : copy;
        }
        catch (ExternalException) { return null; }
    }

    public static void Restore(DataObject saved)
    {
        try
        {
            if (saved == null) return;
            if (saved.GetFormats().Length == 0) Clipboard.Clear();
            else Clipboard.SetDataObject(saved, true, 5, 50);
        }
        catch (ExternalException) { }
    }

    /* Clipboard calls from a pool thread throw, so they run on a short STA thread. */
    public static string OnSta(Func<string> read)
    {
        var result = "";
        var thread = new Thread(() => { try { result = read(); } catch (Exception) { } });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        return result;
    }
}
