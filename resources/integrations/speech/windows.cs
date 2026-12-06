// Windows adapter of the conversation mode: offline system voices read the text aloud.
//   in:  say <language code> <text>
//   out: novoice <language code>
// Text is UTF-8 Base64. The adapter exits when stdin closes.
using System;
using System.Linq;
using System.Speech.Synthesis;
using System.Text;

public static class Program
{
    static void Main()
    {
        using (var speaker = new SpeechSynthesizer())
        {
            speaker.SetOutputToDefaultAudioDevice();
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                var parts = line.Trim().Split(' ');
                if (parts.Length != 3 || parts[0] != "say") continue;
                var voice = speaker.GetInstalledVoices().FirstOrDefault(item => item.Enabled && item.VoiceInfo.Culture.TwoLetterISOLanguageName == parts[1]);
                if (voice == null)
                {
                    Console.Out.WriteLine("novoice " + parts[1]);
                    continue;
                }
                speaker.SpeakAsyncCancelAll();
                speaker.SelectVoice(voice.VoiceInfo.Name);
                speaker.SpeakAsync(Encoding.UTF8.GetString(Convert.FromBase64String(parts[2])));
            }
        }
    }
}
