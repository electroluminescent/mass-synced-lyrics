// MassSyncedLyrics3.exe: starts Mass Synced Lyrics 3 straight away.
// The app itself lives on this computer (%LOCALAPPDATA%\Programs\Mass Synced Lyrics 3\<build>): Electron can't
// start from a network drive, and unpacking a portable .exe on every start took ~15 s with nothing on screen.
// This launcher sits beside .app3\app.zip and .app3\build.txt (written by v3\build.ps1). When that build isn't on
// this computer yet, it's unpacked once, with a progress window; older builds are removed. Then the app starts.
// Written for the C# compiler that comes with Windows (C# 5).
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

static class Launcher
{
    const string Title = "Mass Synced Lyrics 3";

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            string here = AppDomain.CurrentDomain.BaseDirectory;
            string payload = Path.Combine(here, ".app3");
            string build = File.ReadAllText(Path.Combine(payload, "build.txt")).Trim();
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", Title);
            string dir = Path.Combine(root, build);
            string exe = Path.Combine(dir, "MassSyncedLyrics3.exe");
            if (!File.Exists(exe))
            {
                if (!Install(Path.Combine(payload, "app.zip"), dir)) return 1;
                Cleanup(root, build);
            }
            var psi = new ProcessStartInfo(exe, string.Join(" ", args.Select(Quote).ToArray()));
            psi.WorkingDirectory = dir;
            psi.UseShellExecute = false;
            Process.Start(psi);
            return 0;
        }
        catch (Exception e)
        {
            MessageBox.Show("Couldn't start " + Title + ":\n\n" + e.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    static string Quote(string a)
    {
        return a.IndexOfAny(new[] { ' ', '"', '\t' }) < 0 ? a : "\"" + a.Replace("\"", "\\\"") + "\"";
    }

    static bool Install(string zip, string dir)
    {
        Application.EnableVisualStyles();
        var form = new Form();
        form.Text = Title;
        form.FormBorderStyle = FormBorderStyle.FixedDialog;
        form.MaximizeBox = false;
        form.MinimizeBox = false;
        form.StartPosition = FormStartPosition.CenterScreen;
        form.ClientSize = new Size(420, 96);
        form.Font = new Font("Segoe UI", 9.5f);
        var label = new Label();
        label.Text = "Setting up this version on this computer (once)…";
        label.SetBounds(18, 16, 384, 22);
        var bar = new ProgressBar();
        bar.SetBounds(18, 48, 384, 18);
        bar.Maximum = 1000;
        form.Controls.Add(label);
        form.Controls.Add(bar);
        Exception error = null;
        bool ok = false;
        string part = dir + ".part";
        var worker = new Thread(() =>
        {
            try
            {
                if (Directory.Exists(part)) Directory.Delete(part, true);
                Directory.CreateDirectory(part);
                using (var archive = ZipFile.OpenRead(zip))
                {
                    long total = archive.Entries.Sum(x => x.Length), done = 0;
                    foreach (var entry in archive.Entries)
                    {
                        string target = Path.GetFullPath(Path.Combine(part, entry.FullName));
                        if (!target.StartsWith(Path.GetFullPath(part), StringComparison.OrdinalIgnoreCase)) continue;
                        if (entry.FullName.EndsWith("/")) { Directory.CreateDirectory(target); continue; }
                        Directory.CreateDirectory(Path.GetDirectoryName(target));
                        entry.ExtractToFile(target, true);
                        done += entry.Length;
                        long d = done;
                        form.BeginInvoke((Action)(() => { bar.Value = (int)Math.Min(1000, total > 0 ? d * 1000 / total : 0); }));
                    }
                }
                if (Directory.Exists(dir)) Directory.Delete(dir, true);
                Directory.Move(part, dir);
                ok = true;
            }
            catch (Exception e) { error = e; }
            form.BeginInvoke((Action)(() => form.Close()));
        });
        form.Shown += (s, e) => worker.Start();
        Application.Run(form);
        worker.Join();
        if (!ok)
        {
            MessageBox.Show("Couldn't set up " + Title + ":\n\n" + (error != null ? error.Message : "stopped"), Title,
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
        return true;
    }

    static void Cleanup(string root, string keep)
    {
        foreach (string d in Directory.GetDirectories(root))
        {
            if (string.Equals(Path.GetFileName(d), keep, StringComparison.OrdinalIgnoreCase)) continue;
            try { Directory.Delete(d, true); } catch { }      // in use (an older copy still open): next time
        }
    }
}
