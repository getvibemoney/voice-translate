// Windows adapter of the recording indicator. Windows itself records which app holds the microphone.
// The state is on only for a recording started with translateKey: the adapter asks about these keys alone and stores nothing.
// It also plays the start and stop signals for apps listed in soundApps: one pair for translation, one for dictation.
// A new config replaces the settings, play sounds a signal, armed marks the next recording as translation.
//   in:  config <key=value lines>, play [translate], armed
//   out: state on|off, done after any recording
// Text is UTF-8 Base64. The adapter exits when stdin closes.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

public static class Program
{
    const string Store = @"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged";
    const int PollMs = 150, KeyPollMs = 30, KeyMemoryMs = 2000, Rate = 44100, TailMs = 120, BurstMs = 2, Ring = 10;
    const double MaxLevel = 0.5;
    const uint SoundMemory = 4, SoundNoDefault = 2;

    static Dictionary<string, string> settings = new Dictionary<string, string>();
    static byte[] start, stop, translateStart, translateStop;
    static int[] translateKeys;
    static int pressed = Environment.TickCount - KeyMemoryMs;
    static bool shown;

    [DllImport("winmm")] static extern bool PlaySound(byte[] sound, IntPtr module, uint flags);
    [DllImport("user32")] static extern short GetAsyncKeyState(int key);

    // A crash leaves the mark in place, so the app must also be running.
    static string Recording(string[] apps)
    {
        using (var store = Registry.CurrentUser.OpenSubKey(Store))
        {
            if (store == null) return "";
            foreach (var name in store.GetSubKeyNames())
            {
                var app = apps.FirstOrDefault(item => name.EndsWith("#" + item, StringComparison.OrdinalIgnoreCase));
                if (app == null) continue;
                using (var key = store.OpenSubKey(name))
                {
                    if (key != null && Convert.ToInt64(key.GetValue("LastUsedTimeStop", 1L)) == 0
                        && Process.GetProcessesByName(Path.GetFileNameWithoutExtension(app)).Length > 0) return app;
                }
            }
        }
        return "";
    }

    // A signal is hits "delayMs,hertz,decayMs,level;...": a short soft noise burst rings a damped resonator, like a struck part.
    // Each hit fades below one sample step and a silent tail follows, so the device closes without a click.
    public static byte[] Wave(string signal, double volume)
    {
        var hits = signal.Split(';').Select(hit => hit.Split(',').Select(item => double.Parse(item, CultureInfo.InvariantCulture)).ToArray()).ToArray();
        int count = (int)(hits.Max(hit => hit[0] + hit[2] * Ring) * Rate / 1000), tail = Rate * TailMs / 1000, size = (count + tail) * 2;
        var samples = new double[count];
        var noise = new Random(1);
        foreach (var hit in hits)
        {
            var ring = new double[count];
            int first = (int)(hit[0] * Rate / 1000), burst = Rate * BurstMs / 1000;
            double pull = 2 * Math.Exp(-1000 / (hit[2] * Rate)) * Math.Cos(2 * Math.PI * hit[1] / Rate), damping = Math.Exp(-2000 / (hit[2] * Rate));
            for (var i = first; i < count; i++)
            {
                var edge = i - first < burst ? Math.Sin(Math.PI * (i - first) / burst) : 0;
                ring[i] = (noise.NextDouble() * 2 - 1) * edge * edge + (i > 0 ? pull * ring[i - 1] : 0) - (i > 1 ? damping * ring[i - 2] : 0);
            }
            var peak = ring.Max(item => Math.Abs(item));
            for (var i = first; i < count; i++) samples[i] += ring[i] / peak * hit[3];
        }
        var stream = new MemoryStream();
        var writer = new BinaryWriter(stream);
        writer.Write(Encoding.ASCII.GetBytes("RIFF"));
        writer.Write(36 + size);
        writer.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
        writer.Write(16);
        writer.Write((short)1);
        writer.Write((short)1);
        writer.Write(Rate);
        writer.Write(Rate * 2);
        writer.Write((short)2);
        writer.Write((short)16);
        writer.Write(Encoding.ASCII.GetBytes("data"));
        writer.Write(size);
        var loudest = samples.Max(item => Math.Abs(item));
        foreach (var sample in samples) writer.Write((short)(short.MaxValue * MaxLevel * volume * sample / loudest));
        writer.Write(new byte[tail * 2]);
        return stream.ToArray();
    }

    static string Option(string name)
    {
        string value;
        return settings.TryGetValue(name, out value) ? value : "";
    }

    static byte[] Signal(string name)
    {
        if (Option(name) == "" || Option("volume") == "") return null;
        var level = double.Parse(Option("volume"), CultureInfo.InvariantCulture) / 100;
        return level > 0 ? Wave(Option(name), level) : null;
    }

    // "ctrl+shift+space" as virtual keys. An unknown name means the tray shows every recording.
    static int[] Keys(string binding)
    {
        var names = new Dictionary<string, int> { { "ctrl", 0x11 }, { "control", 0x11 }, { "shift", 0x10 }, { "alt", 0x12 }, { "space", 0x20 } };
        var keys = binding.ToLowerInvariant().Split('+').Select(item =>
            names.ContainsKey(item) ? names[item] : item.Length == 1 && char.IsLetterOrDigit(item[0]) ? char.ToUpperInvariant(item[0]) : 0).ToArray();
        return keys.Contains(0) ? null : keys;
    }

    static void Say(string line)
    {
        Console.Out.WriteLine(line);
        Console.Out.Flush();
    }

    static bool Down(int[] keys)
    {
        return keys != null && keys.All(key => (GetAsyncKeyState(key) & 0x8000) != 0);
    }

    static void Watch()
    {
        var apps = Option("apps").Split(',');
        var last = "";
        for (var tick = 0; ; tick++)
        {
            if (Down(translateKeys)) pressed = Environment.TickCount;
            Thread.Sleep(KeyPollMs);
            if (tick % (PollMs / KeyPollMs) != 0) continue;
            var now = Recording(apps);
            if ((now != "") != (last != ""))
            {
                var was = shown;
                var on = now != "" && (translateKeys == null || Environment.TickCount - pressed < KeyMemoryMs);
                if (on != shown) Say("state " + (on ? "on" : "off"));
                shown = on;
                if (now == "") Say("done");
                var sound = now != "" ? (on ? translateStart : start) : (was ? translateStop : stop);
                if (sound != null && Option("soundApps").Split(',').Contains(now != "" ? now : last)) PlaySound(sound, IntPtr.Zero, SoundMemory | SoundNoDefault);
            }
            last = now;
        }
    }

    static void Main()
    {
        string line;
        Thread watcher = null;
        while ((line = Console.In.ReadLine()) != null)
        {
            var parts = line.Split(' ');
            if (parts[0] == "armed") pressed = Environment.TickCount;
            var preview = parts.Length > 1 ? translateStart : start;
            if (parts[0] == "play" && preview != null) PlaySound(preview, IntPtr.Zero, SoundMemory | SoundNoDefault);
            if (parts[0] != "config") continue;
            settings = Encoding.UTF8.GetString(Convert.FromBase64String(parts[1])).Split('\n')
                .Where(item => item.IndexOf('=') > 0)
                .ToDictionary(item => item.Substring(0, item.IndexOf('=')), item => item.Substring(item.IndexOf('=') + 1));
            start = Signal("start");
            stop = Signal("stop");
            translateStart = Signal("translateStart");
            translateStop = Signal("translateStop");
            translateKeys = Keys(Option("translateKey"));
            if (watcher != null) continue;
            watcher = new Thread(Watch);
            watcher.IsBackground = true;
            watcher.Start();
        }
    }
}
