// Windows adapter of the selection plugin. It only watches for selected text and shows the popup;
// translation stays in the app. Lines on stdin and stdout, with text in UTF-8 Base64:
//   in:  config <key=value lines>      show <id> <text>
//   out: translate <id> <text>         error <message>
// The adapter exits when stdin closes, so it never outlives the app.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Native
{
    public const int VkShift = 0x10, VkControl = 0x11, VkMenu = 0x12, VkLeftButton = 0x01;
    public const int VkC = Clip.VkC;

    [StructLayout(LayoutKind.Sequential)]
    public struct CursorInfo { public int Size; public int Flags; public IntPtr Cursor; public Point Position; }

    [DllImport("user32")] public static extern short GetAsyncKeyState(int key);
    [DllImport("user32")] public static extern bool GetCursorInfo(ref CursorInfo info);
    [DllImport("user32")] public static extern IntPtr LoadCursor(IntPtr instance, IntPtr name);
    [DllImport("user32")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32")] public static extern uint GetDoubleClickTime();
    [DllImport("user32")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);

    public static bool IsDown(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }
    // Also true for a press shorter than the watcher interval.
    public static bool WasDown(int key) { return GetAsyncKeyState(key) != 0; }

    // There Ctrl+C without a selection stops the running program.
    public static bool InTerminal()
    {
        var name = new StringBuilder(64);
        GetClassName(GetForegroundWindow(), name, name.Capacity);
        return name.ToString() == "ConsoleWindowClass" || name.ToString() == "CASCADIA_HOSTING_WINDOW_CLASS";
    }

    public static bool IsTextCursor()
    {
        var info = new CursorInfo { Size = Marshal.SizeOf(typeof(CursorInfo)) };
        return GetCursorInfo(ref info) && info.Cursor == LoadCursor(IntPtr.Zero, (IntPtr)32513);
    }

}

class Selection
{
    const int ResultWidth = 380, MaxResultHeight = 300, DragPixels = 6, ResultGap = 12;

    readonly Popup popup;
    readonly System.Windows.Forms.Timer watcher = new System.Windows.Forms.Timer();

    bool mouseWasDown, copyWasDown, startedOnText, bubbleShown;
    string[] styles = new string[0];
    string style = "", resultText = "";
    Point pressPoint;
    DateTime lastClick = DateTime.MinValue, lastCopy = DateTime.MinValue, bubbleUntil = DateTime.MaxValue;
    int requestId;

    public Selection(Popup popup)
    {
        this.popup = popup;
        popup.Chosen += Act;
        popup.HotKeyPressed += delegate(int id)
        {
            style = id > 1 ? styles[id - 2].Split(':')[0] : "";
            if (Native.InTerminal()) Request("");
            else TranslateSelection();
        };
        watcher.Interval = 30;
        watcher.Tick += delegate { Watch(); };
    }

    public void Command(string line)
    {
        var parts = line.Split(' ');
        if (parts[0] == "config") Configure(Popup.Decode(parts[1]));
        else if (parts[0] == "show" && parts[1] == requestId.ToString() && popup.Visible) ShowResult(Popup.Decode(parts[2]), parts.Length > 3);
    }

    void Configure(string text)
    {
        popup.Configure(text);
        Register(1, popup.Option("hotkey"));
        styles = popup.Option("styleKeys").Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
        for (var i = 0; i < styles.Length; i++) Register(i + 2, styles[i].Split(':')[1]);
        watcher.Start();
    }

    void Register(int id, string hotkey)
    {
        if (!Shortcut.Register(popup.Handle, id, hotkey)) Popup.Send("error " + Popup.Encode(hotkey));
    }

    void Watch()
    {
        var mouse = Native.IsDown(Native.VkLeftButton);
        var point = Cursor.Position;
        if (mouse && !mouseWasDown)
        {
            pressPoint = point;
            // Browsers show an arrow over the word the first click of a double click has just selected.
            var repeated = (DateTime.Now - lastClick).TotalMilliseconds < Native.GetDoubleClickTime();
            startedOnText = !popup.Over(point) && (repeated || Native.IsTextCursor());
        }
        if (!mouse && mouseWasDown && startedOnText) MouseReleased(point);
        mouseWasDown = mouse;

        var control = Native.WasDown(Native.VkControl);
        var copy = Native.WasDown(Native.VkC) && control;
        if (copy && !copyWasDown) CopyPressed();
        copyWasDown = copy;

        if (popup.Visible && bubbleShown && DateTime.Now > bubbleUntil) popup.Hide();
    }

    void MouseReleased(Point point)
    {
        if (popup.Option("bubble") != "on") return;
        var dragged = Math.Abs(point.X - pressPoint.X) + Math.Abs(point.Y - pressPoint.Y) >= DragPixels;
        var doubleClick = (DateTime.Now - lastClick).TotalMilliseconds < Native.GetDoubleClickTime();
        lastClick = DateTime.Now;
        if (dragged || doubleClick) ShowBubble(point);
    }

    uint copySequence;

    void CopyPressed()
    {
        var doublePress = (DateTime.Now - lastCopy).TotalMilliseconds < 500;
        lastCopy = DateTime.Now;
        if (!doublePress) copySequence = Native.GetClipboardSequenceNumber();
        if (!doublePress || popup.Option("doubleCopy") != "on" || Native.InTerminal()) return;
        lastCopy = DateTime.MinValue;
        Thread.Sleep(120);
        Request(CopiedText(copySequence));
    }

    // Above the cursor, so the bubble does not cover the line below the text; below only when the top has no room.
    void ShowBubble(Point point)
    {
        bubbleShown = true;
        bubbleUntil = DateTime.Now.AddSeconds(double.Parse(popup.Option("bubbleSeconds")));
        popup.CardWidth = 0;
        popup.Set(new[] { new Item("translate", popup.Option("translateLabel"), "p"), new Item("copy", popup.Option("copyLabel"), "i") });
        popup.Open(new Point(point.X + 8, point.Y), (int)popup.Number("bubbleGap"), true);
    }

    void ShowResult(string text, bool message = false)
    {
        resultText = text;
        bubbleShown = false;
        popup.CardWidth = ResultWidth;
        var note = message || text == popup.Option("pendingLabel") || text == popup.Option("emptyLabel");
        var card = new Item("", text, note ? "m" : "") { Max = MaxResultHeight };
        var copy = new Item("copy", popup.Option("copyLabel"), "");
        popup.Set(note ? new[] { card, copy } : new[] { card, copy, new Item("replace", popup.Option("replaceLabel"), "i") });
        if (!popup.Visible) popup.Open(new Point(Cursor.Position.X + 8, Cursor.Position.Y), ResultGap, false);
    }

    IntPtr source;

    void Act(string id)
    {
        if (bubbleShown)
        {
            if (id == "translate") TranslateSelection();
            else { Clip.PressWithControl(Clip.VkC); popup.Hide(); }
            return;
        }
        var text = resultText;
        if (text == popup.Option("pendingLabel")) return;
        popup.Hide();
        // Replace pastes only into the window the text came from, and never an old clipboard.
        if (id == "copy" || Native.GetForegroundWindow() != source) { Clip.Set(text); return; }
        var saved = Clip.Save();
        if (!Clip.Set(text)) return;
        Clip.PressWithControl(Clip.VkV);
        Thread.Sleep(300);
        Clip.Restore(saved);
    }

    void TranslateSelection()
    {
        var deadline = DateTime.Now.AddSeconds(1);
        while ((Native.IsDown(Native.VkMenu) || Native.IsDown(Native.VkControl) || Native.IsDown(Native.VkShift)) && DateTime.Now < deadline)
            Thread.Sleep(10);
        var saved = Clip.Save();
        // A clipboard that cannot be saved is not replaced by a copy.
        if (saved == null) { Request(""); return; }
        var before = Native.GetClipboardSequenceNumber();
        Clip.PressWithControl(Clip.VkC);
        var text = CopiedText(before);
        if (Native.GetClipboardSequenceNumber() != before) Clip.Restore(saved);
        Request(text);
    }

    // The source app empties the clipboard first and may keep it locked, so wait for the text itself.
    static string CopiedText(uint before)
    {
        var text = "";
        var deadline = DateTime.Now.AddSeconds(1);
        while (text == "" && DateTime.Now < deadline)
        {
            Thread.Sleep(20);
            if (Native.GetClipboardSequenceNumber() != before) text = Clip.Text();
        }
        return text;
    }

    void Request(string text)
    {
        requestId += 1;
        source = Native.GetForegroundWindow();
        ShowResult(text.Trim() == "" ? popup.Option("emptyLabel") : popup.Option("pendingLabel"));
        if (text.Trim() != "") Popup.Send("translate " + requestId + " " + Popup.Encode(text) + " " + style);
        style = "";
    }
}

static class Program
{
    [STAThread]
    static void Main()
    {
        var popup = new Popup();
        Popup.Run(popup, new Selection(popup).Command);
    }
}
