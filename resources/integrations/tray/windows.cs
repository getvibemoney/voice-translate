// Windows adapter of the tray icon. It shows the icon and its menu; what the items do stays in the app.
// The menu is drawn by the shared popup window, so it looks like the other windows and takes no focus.
// The icons are white with no background; on a light taskbar they are painted black.
// Item flags: d disabled, c checked; the text - is a separator. Lines on stdin and stdout, with payloads in UTF-8 Base64:
//   in:  config <key=value lines>      icon <PNG bytes>      menu <lines, one item each: id TAB flags TAB text>      hide
//   out: click (left button)           menu <id>             hotkey (the hotkey setting was pressed)      error <keys>
// The adapter exits when stdin closes, so it never outlives the app.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

class Tray
{
    const int ReopenMs = 300;
    readonly Popup popup;
    readonly NotifyIcon icon = new NotifyIcon();
    Item[] menu = new Item[0];
    IntPtr handle;
    int closed = Environment.TickCount - ReopenMs;

    [DllImport("user32")] static extern bool DestroyIcon(IntPtr icon);
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string className, string title);
    [DllImport("user32")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32")] static extern bool GetWindowRect(IntPtr window, out Box box);
    [DllImport("user32")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);

    struct Box { public int Left, Top, Right, Bottom; }

    // Windows gives the foreground only to the process that got the click and only until the next input,
    // so the window is raised here at once, not after the trip through the page.
    void Raise()
    {
        const int Show = 5, Restore = 9;
        const uint Keep = 0x13, Move = 0x15; // no resize, no activation; Keep also no move, Move also no change of order
        var window = FindWindow(popup.Option("windowClass"), popup.Option("windowTitle"));
        ShowWindow(window, IsIconic(window) ? Restore : Show);
        // A window started hidden sits far off the screen, and so does one left on a monitor that is gone.
        Box box;
        GetWindowRect(window, out box);
        var place = Rectangle.FromLTRB(box.Left, box.Top, box.Right, box.Bottom);
        var area = Screen.FromRectangle(place).WorkingArea;
        if (!area.IntersectsWith(place)) SetWindowPos(window, IntPtr.Zero, area.Left + (area.Width - place.Width) / 2, area.Top + (area.Height - place.Height) / 2, 0, 0, Move);
        SetWindowPos(window, new IntPtr(-1), 0, 0, 0, 0, Keep);
        SetWindowPos(window, new IntPtr(-2), 0, 0, 0, 0, Keep);
        SetForegroundWindow(window);
    }

    public Tray(Popup popup)
    {
        this.popup = popup;
        popup.Chosen += delegate(string id) { popup.Hide(); if (id == "open") Raise(); Popup.Send("menu " + id); };
        popup.HotKeyPressed += delegate { Popup.Send("hotkey"); };
        // A click on the icon closes the open menu first, and must not open it again.
        popup.VisibleChanged += delegate { if (!popup.Visible) closed = Environment.TickCount; };
        icon.MouseClick += delegate(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left) { Raise(); Popup.Send("click"); }
            else if (e.Button == MouseButtons.Right && Environment.TickCount - closed > ReopenMs)
            {
                popup.CardMin = (int)popup.Number("minWidth");
                popup.Set(menu);
                popup.Open(Cursor.Position, 0, true);
            }
        };
    }

    public void Command(string line)
    {
        var parts = line.Split(' ');
        if (parts[0] == "config") Configure(Popup.Decode(parts[1]));
        else if (parts[0] == "icon") SetIcon(Convert.FromBase64String(parts[1]));
        else if (parts[0] == "menu") SetMenu(Popup.Decode(parts[1]));
        else if (parts[0] == "hide") icon.Visible = false;
    }

    void Configure(string text)
    {
        popup.Configure(text);
        var hotkey = popup.Option("hotkey");
        if (!Shortcut.Register(popup.Handle, 1, hotkey)) Popup.Send("error " + Popup.Encode(hotkey));
    }

    // The PNG is scaled to the size the taskbar asks for; the previous icon handle is freed.
    void SetIcon(byte[] png)
    {
        using (var source = new Bitmap(new MemoryStream(png)))
        using (var small = new Bitmap(SystemInformation.SmallIconSize.Width, SystemInformation.SmallIconSize.Height))
        {
            using (var g = Graphics.FromImage(small))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                using (var paint = new ImageAttributes())
                {
                    if (LightTaskbar()) paint.SetColorMatrix(new ColorMatrix { Matrix00 = 0, Matrix11 = 0, Matrix22 = 0 });
                    g.DrawImage(source, new Rectangle(Point.Empty, small.Size), 0, 0, source.Width, source.Height, GraphicsUnit.Pixel, paint);
                }
            }
            var old = handle;
            handle = small.GetHicon();
            icon.Icon = Icon.FromHandle(handle);
            if (old != IntPtr.Zero) DestroyIcon(old);
        }
        icon.Visible = true;
    }

    static bool LightTaskbar()
    {
        return 1.Equals(Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "SystemUsesLightTheme", 0));
    }

    void SetMenu(string text)
    {
        var items = new List<Item>();
        foreach (var line in text.Split('\n'))
        {
            var fields = line.TrimEnd('\r').Split(new[] { '\t' }, 3);
            if (fields.Length == 3) items.Add(new Item(fields[0], fields[2], "r" + fields[1]));
        }
        menu = items.ToArray();
    }

    public void Close() { icon.Dispose(); }
}

static class Program
{
    [STAThread]
    static void Main()
    {
        var popup = new Popup();
        var tray = new Tray(popup);
        Popup.Run(popup, tray.Command);
        tray.Close();
    }
}
