using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using Microsoft.Win32;
using IOPath = System.IO.Path;

[assembly: AssemblyTitle("Vektor AI Setup")]
[assembly: AssemblyProduct("Vektor AI")]
[assembly: AssemblyCompany("Vektor AI")]

namespace DeepSeekSetup
{
    // Read-only bounded stream over the appended ZIP payload inside this .exe
    internal sealed class SubStream : Stream
    {
        private readonly Stream _base;
        private readonly long _offset;
        private readonly long _length;
        private long _pos;

        public SubStream(Stream baseStream, long offset, long length)
        {
            _base = baseStream;
            _offset = offset;
            _length = length;
            _pos = 0;
            _base.Seek(_offset, SeekOrigin.Begin);
        }

        public override bool CanRead { get { return true; } }
        public override bool CanSeek { get { return true; } }
        public override bool CanWrite { get { return false; } }
        public override long Length { get { return _length; } }
        public override long Position
        {
            get { return _pos; }
            set { Seek(value, SeekOrigin.Begin); }
        }

        public override void Flush() { }

        public override int Read(byte[] buffer, int offset, int count)
        {
            long remaining = _length - _pos;
            if (remaining <= 0) return 0;
            if (count > remaining) count = (int)remaining;
            if (_base.Position != _offset + _pos) _base.Seek(_offset + _pos, SeekOrigin.Begin);
            int read = _base.Read(buffer, offset, count);
            _pos += read;
            return read;
        }

        public override long Seek(long offset, SeekOrigin origin)
        {
            long target = _pos;
            if (origin == SeekOrigin.Begin) target = offset;
            else if (origin == SeekOrigin.Current) target = _pos + offset;
            else if (origin == SeekOrigin.End) target = _length + offset;
            if (target < 0) target = 0;
            if (target > _length) target = _length;
            _pos = target;
            _base.Seek(_offset + _pos, SeekOrigin.Begin);
            return _pos;
        }

        public override void SetLength(long value) { throw new NotSupportedException(); }
        public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
    }

    internal static class InstallerCore
    {
        public const string AppName = "Vektor AI";
        public const string LegacyAppName = "DeepSeek Assistant";
        public const string ExeName = "Vektor AI.exe";
        public const string LegacyExeName = "DeepSeek Assistant.exe";
        public const string UninstallerName = "Uninstall Vektor AI.exe";
        public const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\DeepSeekAssistant";
        public const string RunRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        public const string Magic = "DSASETUP";

        public static string GetAppVersion()
        {
            try
            {
                var attr = Assembly.GetExecutingAssembly()
                    .GetCustomAttributes(typeof(AssemblyInformationalVersionAttribute), false)
                    .OfType<AssemblyInformationalVersionAttribute>()
                    .FirstOrDefault();
                if (attr != null && !string.IsNullOrWhiteSpace(attr.InformationalVersion))
                    return attr.InformationalVersion.Trim();
            }
            catch { }
            return "2.6.3";
        }

        public static string GetDefaultInstallDir()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(UninstallRegPath))
                {
                    if (key != null)
                    {
                        var existing = key.GetValue("InstallLocation") as string;
                        if (!string.IsNullOrWhiteSpace(existing)) return existing.Trim();
                    }
                }
            }
            catch { }
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return IOPath.Combine(local, "Programs", AppName);
        }

        public static bool TryReadPayloadBounds(string exePath, out long offset, out long length)
        {
            offset = 0;
            length = 0;
            try
            {
                using (var fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                {
                    if (fs.Length < 24) return false;
                    fs.Seek(-24, SeekOrigin.End);
                    byte[] footer = new byte[24];
                    if (fs.Read(footer, 0, 24) != 24) return false;
                    string tag = Encoding.ASCII.GetString(footer, 16, 8);
                    if (tag != Magic) return false;
                    offset = BitConverter.ToInt64(footer, 0);
                    length = BitConverter.ToInt64(footer, 8);
                    return offset > 0 && length > 1024 && (offset + length + 24) <= fs.Length;
                }
            }
            catch { return false; }
        }

        public static void StopRunningAppProcesses()
        {
            string[] targets = { "Vektor AI", "DeepSeek Assistant", "AudioMonitor", "ForegroundHelper", "CopyTrigger", "WinGuiAgent", "BrowserSelectWatcher", "FastScreenCap" };
            for (int pass = 0; pass < 3; pass++)
            {
                foreach (string name in targets)
                {
                    try
                    {
                        foreach (var p in Process.GetProcessesByName(name))
                        {
                            try
                            {
                                if (p.Id == Process.GetCurrentProcess().Id) continue;
                                p.Kill();
                                p.WaitForExit(3000);
                            }
                            catch { }
                        }
                    }
                    catch { }
                }
                Thread.Sleep(350);
            }
        }

        public static void CreateShortcut(string lnkPath, string targetPath, string workingDir, string description)
        {
            try
            {
                string dir = IOPath.GetDirectoryName(lnkPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return;
                dynamic shell = Activator.CreateInstance(shellType);
                dynamic sc = shell.CreateShortcut(lnkPath);
                sc.TargetPath = targetPath;
                sc.WorkingDirectory = workingDir;
                sc.IconLocation = targetPath + ",0";
                sc.Description = description;
                sc.Save();
                Marshal.FinalReleaseComObject(sc);
                Marshal.FinalReleaseComObject(shell);
            }
            catch { }
        }

        public static void CleanupLegacyAutostart(string keepExePath)
        {
            string normKeep = string.IsNullOrEmpty(keepExePath) ? "" : IOPath.GetFullPath(keepExePath).ToLowerInvariant();
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunRegPath, true))
                {
                    if (key != null)
                    {
                        foreach (string name in key.GetValueNames())
                        {
                            string val = Convert.ToString(key.GetValue(name) ?? "");
                            string lowN = name.ToLowerInvariant();
                            string lowV = val.ToLowerInvariant();
                            if (lowN.Contains("deepseek") || lowV.Contains("deepseek-assistant") || lowV.Contains("deepseek assistant"))
                            {
                                string cleaned = val.Trim().Trim('"');
                                int exeIdx = cleaned.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
                                if (exeIdx > 0) cleaned = cleaned.Substring(0, exeIdx + 4);
                                string normVal = "";
                                try { normVal = IOPath.GetFullPath(cleaned).ToLowerInvariant(); } catch { normVal = cleaned.ToLowerInvariant(); }
                                if (string.IsNullOrEmpty(normKeep) || normVal != normKeep)
                                {
                                    try { key.DeleteValue(name, false); } catch { }
                                }
                            }
                        }
                    }
                }
            }
            catch { }

            try
            {
                string startupDir = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
                if (Directory.Exists(startupDir))
                {
                    foreach (string f in Directory.GetFiles(startupDir))
                    {
                        string bn = IOPath.GetFileName(f).ToLowerInvariant();
                        if (bn.Contains("deepseek") && (bn.EndsWith(".lnk") || bn.EndsWith(".bat") || bn.EndsWith(".cmd")))
                        {
                            try { File.Delete(f); } catch { }
                        }
                    }
                }
            }
            catch { }
        }

        public static void SetAutostart(string exePath, bool enabled)
        {
            CleanupLegacyAutostart(enabled ? exePath : "");
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunRegPath, true))
                {
                    if (key != null)
                    {
                        key.DeleteValue("electron.app.DeepSeek Assistant", false);
                        if (enabled) key.SetValue("Vektor AI", "\"" + exePath + "\"");
                        else key.DeleteValue("Vektor AI", false);
                    }
                }
            }
            catch { }
        }

        public static void WriteInstallMarker(string installerExePath)
        {
            try
            {
                string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string dir = IOPath.Combine(local, "DeepSeekAssistant");
                Directory.CreateDirectory(dir);
                File.WriteAllText(IOPath.Combine(dir, ".installer-source.txt"), installerExePath, Encoding.Unicode);
            }
            catch { }
        }

        public static void RegisterUninstaller(string installDir, string exePath, string uninstPath, long totalBytes)
        {
            try
            {
                using (var key = Registry.CurrentUser.CreateSubKey(UninstallRegPath))
                {
                    if (key == null) return;
                    key.SetValue("DisplayName", AppName);
                    key.SetValue("DisplayVersion", GetAppVersion());
                    key.SetValue("Publisher", AppName);
                    key.SetValue("DisplayIcon", exePath + ",0");
                    key.SetValue("InstallLocation", installDir);
                    key.SetValue("UninstallString", "\"" + uninstPath + "\" /UNINSTALL");
                    key.SetValue("QuietUninstallString", "\"" + uninstPath + "\" /UNINSTALL /S");
                    key.SetValue("EstimatedSize", (int)Math.Max(1, totalBytes / 1024), RegistryValueKind.DWord);
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
            catch { }
        }

        public static void RunInstall(
            string installDir,
            bool desktopShortcut,
            bool startMenuShortcut,
            bool autostart,
            bool preserveAutostartSetting,
            Action<double, string> onProgress)
        {
            string selfExe = Process.GetCurrentProcess().MainModule.FileName;
            long payloadOffset, payloadLength;
            if (!TryReadPayloadBounds(selfExe, out payloadOffset, out payloadLength))
                throw new InvalidOperationException("Внутри установщика не найден архив приложения.");

            onProgress(3, "Завершение старых процессов приложения...");
            StopRunningAppProcesses();

            installDir = IOPath.GetFullPath(installDir.Trim());
            Directory.CreateDirectory(installDir);

            long extractedBytes = 0;
            using (var fs = new FileStream(selfExe, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            using (var sub = new SubStream(fs, payloadOffset, payloadLength))
            using (var zip = new ZipArchive(sub, ZipArchiveMode.Read))
            {
                var entries = zip.Entries.ToList();
                long totalUncompressed = entries.Sum(e => Math.Max(1L, e.Length));
                long doneUncompressed = 0;
                int count = 0;

                foreach (var entry in entries)
                {
                    count++;
                    string rel = entry.FullName.Replace('/', IOPath.DirectorySeparatorChar);
                    if (string.IsNullOrEmpty(rel)) continue;
                    string destPath = IOPath.GetFullPath(IOPath.Combine(installDir, rel));
                    if (!destPath.StartsWith(installDir, StringComparison.OrdinalIgnoreCase)) continue;

                    if (rel.EndsWith(IOPath.DirectorySeparatorChar.ToString()))
                    {
                        Directory.CreateDirectory(destPath);
                        continue;
                    }

                    string parent = IOPath.GetDirectoryName(destPath);
                    if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);

                    // Retry briefly if AV or exiting child briefly holds a handle
                    for (int attempt = 0; attempt < 8; attempt++)
                    {
                        try
                        {
                            using (var src = entry.Open())
                            using (var dst = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.None))
                            {
                                src.CopyTo(dst, 131072);
                            }
                            break;
                        }
                        catch
                        {
                            if (attempt == 7) throw;
                            Thread.Sleep(250);
                        }
                    }

                    extractedBytes += entry.Length;
                    doneUncompressed += Math.Max(1L, entry.Length);
                    double pct = 6.0 + (82.0 * doneUncompressed / Math.Max(1L, totalUncompressed));
                    if (count % 3 == 0 || entry.Length > 1000000 || count == entries.Count)
                    {
                        onProgress(Math.Min(88.0, pct), "Распаковка: " + IOPath.GetFileName(destPath));
                    }
                }
            }

            string exePath = IOPath.Combine(installDir, ExeName);
            string legacyExePath = IOPath.Combine(installDir, LegacyExeName);
            try { if (File.Exists(legacyExePath)) File.Delete(legacyExePath); } catch { }
            string uninstPath = IOPath.Combine(installDir, UninstallerName);

            onProgress(91, "Создание встроенного деинсталлятора...");
            try
            {
                // Copy only the tiny WPF stub (bytes 0..payloadOffset) as Uninstall DeepSeek Assistant.exe
                using (var src = new FileStream(selfExe, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                using (var dst = new FileStream(uninstPath, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    byte[] buf = new byte[65536];
                    long left = payloadOffset;
                    while (left > 0)
                    {
                        int r = src.Read(buf, 0, (int)Math.Min(buf.Length, left));
                        if (r <= 0) break;
                        dst.Write(buf, 0, r);
                        left -= r;
                    }
                }
            }
            catch { }

            onProgress(94, "Создание ярлыков и регистрация в Windows...");
            RegisterUninstaller(installDir, exePath, uninstPath, extractedBytes);

            if (desktopShortcut)
            {
                string deskDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                try { string oldLnk = IOPath.Combine(deskDir, LegacyAppName + ".lnk"); if (File.Exists(oldLnk)) File.Delete(oldLnk); } catch { }
                string deskLnk = IOPath.Combine(deskDir, AppName + ".lnk");
                CreateShortcut(deskLnk, exePath, installDir, "Vektor AI — ИИ-ассистент на ПК");
            }
            if (startMenuShortcut)
            {
                string smDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                try { string oldSm = IOPath.Combine(smDir, LegacyAppName + ".lnk"); if (File.Exists(oldSm)) File.Delete(oldSm); } catch { }
                string smLnk = IOPath.Combine(smDir, AppName + ".lnk");
                CreateShortcut(smLnk, exePath, installDir, "Vektor AI — ИИ-ассистент на ПК");
            }

            onProgress(97, "Настройка автозапуска и очистка старых записей...");
            if (preserveAutostartSetting)
            {
                CleanupLegacyAutostart(exePath);
            }
            else
            {
                SetAutostart(exePath, autostart);
            }
            WriteInstallMarker(selfExe);

            onProgress(100, "Установка успешно завершена!");
        }

        public static void RunUninstall(Action<double, string> onProgress)
        {
            onProgress(15, "Закрытие Vektor AI...");
            StopRunningAppProcesses();

            string installDir = GetDefaultInstallDir();
            try
            {
                string selfDir = IOPath.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName);
                if (!string.IsNullOrEmpty(selfDir) && File.Exists(IOPath.Combine(selfDir, ExeName)))
                    installDir = selfDir;
            }
            catch { }

            onProgress(45, "Удаление ярлыков и записей автозапуска...");
            CleanupLegacyAutostart("");
            try
            {
                string deskDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string deskLnk = IOPath.Combine(deskDir, AppName + ".lnk");
                if (File.Exists(deskLnk)) File.Delete(deskLnk);
                string oldDeskLnk = IOPath.Combine(deskDir, LegacyAppName + ".lnk");
                if (File.Exists(oldDeskLnk)) File.Delete(oldDeskLnk);
            }
            catch { }
            try
            {
                string smDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                string smLnk = IOPath.Combine(smDir, AppName + ".lnk");
                if (File.Exists(smLnk)) File.Delete(smLnk);
                string oldSmLnk = IOPath.Combine(smDir, LegacyAppName + ".lnk");
                if (File.Exists(oldSmLnk)) File.Delete(oldSmLnk);
            }
            catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(UninstallRegPath, false); } catch { }

            onProgress(80, "Удаление файлов программы...");
            if (!string.IsNullOrEmpty(installDir) && Directory.Exists(installDir))
            {
                string selfPath = Process.GetCurrentProcess().MainModule.FileName;
                foreach (var dir in Directory.GetDirectories(installDir))
                {
                    try { Directory.Delete(dir, true); } catch { }
                }
                foreach (var file in Directory.GetFiles(installDir))
                {
                    if (string.Equals(IOPath.GetFullPath(file), IOPath.GetFullPath(selfPath), StringComparison.OrdinalIgnoreCase)) continue;
                    try { File.Delete(file); } catch { }
                }
                // Schedule removal of self + empty folder right after exit
                try
                {
                    string cmd = "/C ping 127.0.0.1 -n 2 > nul & rd /s /q \"" + installDir + "\"";
                    Process.Start(new ProcessStartInfo("cmd.exe", cmd)
                    {
                        CreateNoWindow = true,
                        UseShellExecute = false,
                        WindowStyle = ProcessWindowStyle.Hidden
                    });
                }
                catch { }
            }
            onProgress(100, "Vektor AI удалён.");
        }
    }

    internal sealed class SetupWindow : Window
    {
        private readonly bool _isUninstallMode;
        private readonly string _version;
        private string _installDir;
        private bool _desktopShortcut = true;
        private bool _startMenuShortcut = true;
        private bool _autostart = true;
        private bool _busy;

        private Grid _stepMain;
        private Grid _stepProgress;
        private Grid _stepDone;
        private TextBox _pathBox;
        private TextBlock _spaceNote;
        private Border _progFill;
        private TextBlock _progPctText;
        private TextBlock _progStatusText;
        private TextBlock _doneTitle;
        private TextBlock _doneSub;
        private Button _launchBtn;

        private static SolidColorBrush Hex(string hex)
        {
            return (SolidColorBrush)new BrushConverter().ConvertFromString(hex);
        }

        private static BitmapImage LoadEmbeddedIcon()
        {
            try
            {
                var asm = Assembly.GetExecutingAssembly();
                using (var s = asm.GetManifestResourceStream("AppIcon.png"))
                {
                    if (s == null) return null;
                    var img = new BitmapImage();
                    img.BeginInit();
                    img.CacheOption = BitmapCacheOption.OnLoad;
                    img.StreamSource = s;
                    img.EndInit();
                    img.Freeze();
                    return img;
                }
            }
            catch { return null; }
        }

        public SetupWindow(bool isUninstallMode, string initialDir)
        {
            _isUninstallMode = isUninstallMode;
            _version = InstallerCore.GetAppVersion();
            _installDir = string.IsNullOrWhiteSpace(initialDir) ? InstallerCore.GetDefaultInstallDir() : initialDir;

            Title = isUninstallMode ? "Удаление Vektor AI" : "Установка Vektor AI";
            Width = 660;
            MinHeight = isUninstallMode ? 360 : 590;
            SizeToContent = SizeToContent.Height;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            FontFamily = new FontFamily("Segoe UI");

            var iconImg = LoadEmbeddedIcon();
            if (iconImg != null) Icon = iconImg;

            // Outer glowing shell
            var outer = new Border
            {
                Margin = new Thickness(12),
                CornerRadius = new CornerRadius(18),
                BorderThickness = new Thickness(1),
                BorderBrush = Hex("#3A4D8F"),
                ClipToBounds = true,
                Effect = new DropShadowEffect
                {
                    BlurRadius = 26,
                    ShadowDepth = 6,
                    Opacity = 0.72,
                    Color = Colors.Black
                }
            };

            var shellBg = new LinearGradientBrush
            {
                StartPoint = new Point(0, 0),
                EndPoint = new Point(1, 1)
            };
            shellBg.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString("#0D1326"), 0.0));
            shellBg.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString("#090D1A"), 0.55));
            shellBg.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString("#101228"), 1.0));
            outer.Background = shellBg;

            var rootGrid = new Grid();
            // Ambient aurora radial glow overlays (decorative, non-hit-testable)
            var glow1 = new Ellipse
            {
                Width = 340, Height = 260,
                HorizontalAlignment = HorizontalAlignment.Left,
                VerticalAlignment = VerticalAlignment.Top,
                Margin = new Thickness(-90, -100, 0, 0),
                IsHitTestVisible = false,
                Fill = new RadialGradientBrush(
                    Color.FromArgb(44, 56, 189, 248),
                    Color.FromArgb(0, 56, 189, 248))
            };
            var glow2 = new Ellipse
            {
                Width = 360, Height = 280,
                HorizontalAlignment = HorizontalAlignment.Right,
                VerticalAlignment = VerticalAlignment.Bottom,
                Margin = new Thickness(0, 0, -100, -110),
                IsHitTestVisible = false,
                Fill = new RadialGradientBrush(
                    Color.FromArgb(46, 139, 92, 246),
                    Color.FromArgb(0, 139, 92, 246))
            };
            rootGrid.Children.Add(glow1);
            rootGrid.Children.Add(glow2);

            var layout = new DockPanel { LastChildFill = true };
            layout.Children.Add(BuildTopBar(iconImg));

            var bodyHost = new Grid { Margin = new Thickness(24, 14, 24, 22) };
            _stepMain = _isUninstallMode ? BuildUninstallMainStep() : BuildInstallMainStep();
            _stepProgress = BuildProgressStep();
            _stepProgress.Visibility = Visibility.Collapsed;
            _stepDone = BuildDoneStep();
            _stepDone.Visibility = Visibility.Collapsed;

            bodyHost.Children.Add(_stepMain);
            bodyHost.Children.Add(_stepProgress);
            bodyHost.Children.Add(_stepDone);
            layout.Children.Add(bodyHost);

            rootGrid.Children.Add(layout);
            outer.Child = rootGrid;
            Content = outer;
        }

        private UIElement BuildTopBar(BitmapImage iconImg)
        {
            var bar = new Border
            {
                Height = 52,
                Padding = new Thickness(20, 0, 14, 0),
                BorderThickness = new Thickness(0, 0, 0, 1),
                BorderBrush = Hex("#1F2A4D"),
                Background = new SolidColorBrush(Color.FromArgb(95, 16, 22, 42))
            };
            DockPanel.SetDock(bar, Dock.Top);
            bar.MouseLeftButtonDown += (s, e) => { if (e.ButtonState == MouseButtonState.Pressed) DragMove(); };

            var dp = new DockPanel { VerticalAlignment = VerticalAlignment.Center };

            var rightBtns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            DockPanel.SetDock(rightBtns, Dock.Right);

            var minBtn = MakeWindowBtn("—", false);
            minBtn.Click += (s, e) => WindowState = WindowState.Minimized;
            var closeBtn = MakeWindowBtn("✕", true);
            closeBtn.Margin = new Thickness(6, 0, 0, 0);
            closeBtn.Click += (s, e) => { if (!_busy) Close(); };
            rightBtns.Children.Add(minBtn);
            rightBtns.Children.Add(closeBtn);
            dp.Children.Add(rightBtns);

            var left = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            if (iconImg != null)
            {
                left.Children.Add(new Image
                {
                    Source = iconImg,
                    Width = 24, Height = 24,
                    Margin = new Thickness(0, 0, 10, 0),
                    SnapsToDevicePixels = true
                });
            }
            left.Children.Add(new TextBlock
            {
                Text = _isUninstallMode ? "Удаление Vektor AI" : "Vektor AI",
                FontSize = 14.5,
                FontWeight = FontWeights.Bold,
                Foreground = Hex("#F8FAFC"),
                VerticalAlignment = VerticalAlignment.Center
            });

            var verPill = new Border
            {
                Margin = new Thickness(10, 0, 0, 0),
                Padding = new Thickness(8, 2, 8, 2),
                CornerRadius = new CornerRadius(99),
                Background = new SolidColorBrush(Color.FromArgb(42, 56, 189, 248)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(115, 56, 189, 248)),
                BorderThickness = new Thickness(1),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock
                {
                    Text = "v" + _version,
                    FontSize = 11,
                    FontWeight = FontWeights.Bold,
                    Foreground = Hex("#7DD3FC")
                }
            };
            left.Children.Add(verPill);
            dp.Children.Add(left);
            bar.Child = dp;
            return bar;
        }

        private Button MakeWindowBtn(string text, bool isClose)
        {
            var btn = new Button
            {
                Content = text,
                Width = 30, Height = 28,
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Foreground = Hex("#CBD5E1"),
                Background = new SolidColorBrush(Color.FromArgb(20, 255, 255, 255)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(35, 255, 255, 255)),
                BorderThickness = new Thickness(1),
                Cursor = Cursors.Hand
            };
            ApplyRoundedButtonTemplate(btn, 8,
                new SolidColorBrush(Color.FromArgb(20, 255, 255, 255)),
                isClose ? new SolidColorBrush(Color.FromArgb(110, 239, 68, 68)) : new SolidColorBrush(Color.FromArgb(45, 255, 255, 255)));
            return btn;
        }

        private static void ApplyRoundedButtonTemplate(Button btn, double radius, Brush normalBg, Brush hoverBg)
        {
            var tmpl = new ControlTemplate(typeof(Button));
            var border = new FrameworkElementFactory(typeof(Border));
            border.Name = "bd";
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(radius));
            border.SetValue(Border.BackgroundProperty, normalBg);
            border.SetValue(Border.BorderBrushProperty, btn.BorderBrush);
            border.SetValue(Border.BorderThicknessProperty, btn.BorderThickness);
            border.SetValue(Border.PaddingProperty, btn.Padding);

            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            cp.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(cp);
            tmpl.VisualTree = border;

            var hoverTrigger = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hoverTrigger.Setters.Add(new Setter(Border.BackgroundProperty, hoverBg, "bd"));
            tmpl.Triggers.Add(hoverTrigger);

            var disTrigger = new Trigger { Property = UIElement.IsEnabledProperty, Value = false };
            disTrigger.Setters.Add(new Setter(UIElement.OpacityProperty, 0.55, "bd"));
            tmpl.Triggers.Add(disTrigger);

            btn.Template = tmpl;
        }

        private Button MakePrimaryButton(string text)
        {
            var grad = new LinearGradientBrush(
                (Color)ColorConverter.ConvertFromString("#3B82F6"),
                (Color)ColorConverter.ConvertFromString("#6366F1"),
                0);
            var gradHover = new LinearGradientBrush(
                (Color)ColorConverter.ConvertFromString("#4F92FF"),
                (Color)ColorConverter.ConvertFromString("#7578FF"),
                0);
            var btn = new Button
            {
                Content = text,
                Height = 40,
                Padding = new Thickness(20, 0, 20, 0),
                FontSize = 13.5,
                FontWeight = FontWeights.Bold,
                Foreground = Brushes.White,
                BorderBrush = new SolidColorBrush(Color.FromArgb(120, 125, 211, 252)),
                BorderThickness = new Thickness(1),
                Cursor = Cursors.Hand
            };
            ApplyRoundedButtonTemplate(btn, 10, grad, gradHover);
            return btn;
        }

        private Button MakeSecondaryButton(string text, double height = 36)
        {
            var btn = new Button
            {
                Content = text,
                Height = height,
                Padding = new Thickness(14, 0, 14, 0),
                FontSize = 12.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = Hex("#E2E8F0"),
                BorderBrush = Hex("#2B3966"),
                BorderThickness = new Thickness(1),
                Cursor = Cursors.Hand
            };
            ApplyRoundedButtonTemplate(btn, 9,
                new SolidColorBrush(Color.FromArgb(24, 255, 255, 255)),
                new SolidColorBrush(Color.FromArgb(46, 255, 255, 255)));
            return btn;
        }

        private Border MakeFeatureCard(string badge, string title, string desc)
        {
            var card = new Border
            {
                Padding = new Thickness(12, 10, 12, 10),
                CornerRadius = new CornerRadius(11),
                Background = new SolidColorBrush(Color.FromArgb(16, 255, 255, 255)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(32, 148, 163, 184)),
                BorderThickness = new Thickness(1)
            };
            var sp = new StackPanel();
            var head = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 3) };
            head.Children.Add(new Border
            {
                Padding = new Thickness(6, 1, 6, 1),
                Margin = new Thickness(0, 0, 7, 0),
                CornerRadius = new CornerRadius(5),
                Background = new SolidColorBrush(Color.FromArgb(42, 99, 102, 241)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(100, 129, 140, 248)),
                BorderThickness = new Thickness(1),
                Child = new TextBlock { Text = badge, FontSize = 10.5, FontWeight = FontWeights.Bold, Foreground = Hex("#C7D2FE") }
            });
            head.Children.Add(new TextBlock
            {
                Text = title,
                FontSize = 12.5,
                FontWeight = FontWeights.Bold,
                Foreground = Hex("#F1F5F9"),
                VerticalAlignment = VerticalAlignment.Center
            });
            sp.Children.Add(head);
            sp.Children.Add(new TextBlock
            {
                Text = desc,
                FontSize = 11.2,
                Foreground = Hex("#94A3B8"),
                TextWrapping = TextWrapping.Wrap,
                LineHeight = 15.5
            });
            card.Child = sp;
            return card;
        }

        private Border MakeDarkCheckbox(string label, bool initial, Action<bool> onChange)
        {
            bool state = initial;
            var box = new Border
            {
                Width = 17, Height = 17,
                CornerRadius = new CornerRadius(4),
                BorderThickness = new Thickness(1.5),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 9, 0)
            };
            var mark = new TextBlock
            {
                Text = "✓",
                FontSize = 11.5,
                FontWeight = FontWeights.Bold,
                Foreground = Brushes.White,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center
            };
            box.Child = mark;

            Action sync = () =>
            {
                box.Background = state ? Hex("#3B82F6") : new SolidColorBrush(Color.FromArgb(18, 255, 255, 255));
                box.BorderBrush = state ? Hex("#7DD3FC") : Hex("#475569");
                mark.Visibility = state ? Visibility.Visible : Visibility.Collapsed;
            };
            sync();

            var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            row.Children.Add(box);
            row.Children.Add(new TextBlock
            {
                Text = label,
                FontSize = 12.2,
                Foreground = Hex("#CBD5E1"),
                VerticalAlignment = VerticalAlignment.Center
            });

            var host = new Border
            {
                Background = Brushes.Transparent,
                Padding = new Thickness(2, 3, 2, 3),
                Cursor = Cursors.Hand,
                Child = row
            };
            host.MouseLeftButtonUp += (s, e) =>
            {
                state = !state;
                sync();
                onChange(state);
            };
            return host;
        }

        private void UpdateFreeSpaceNote()
        {
            if (_spaceNote == null) return;
            string availStr = "";
            try
            {
                string root = IOPath.GetPathRoot(_installDir);
                if (!string.IsNullOrEmpty(root))
                {
                    var di = new DriveInfo(root);
                    availStr = string.Format(" · свободно {0:F1} ГБ", di.AvailableFreeSpace / (1024.0 * 1024.0 * 1024.0));
                }
            }
            catch { }
            _spaceNote.Text = "Требуется ~245 МБ (<2.5 МБ код приложения + ~242 МБ движок Electron/Chromium, лишнее вырезано)" + availStr;
        }

        private Grid BuildInstallMainStep()
        {
            var g = new Grid();
            g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Subtitle
            g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // 2x2 features
            g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Path box
            g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Checkboxes
            g.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Spacer
            g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Footer actions

            var sub = new TextBlock
            {
                Text = "Умный ИИ-помощник, Агент ПК и переводчик — установка без прав администратора с мгновенным запуском.",
                FontSize = 12.5,
                Foreground = Hex("#94A3B8"),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 0, 0, 12)
            };
            Grid.SetRow(sub, 0);
            g.Children.Add(sub);

            var featGrid = new Grid { Margin = new Thickness(0, 0, 0, 14) };
            featGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            featGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(10) });
            featGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            featGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            featGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(9) });
            featGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            var c1 = MakeFeatureCard("F2", "Экран и OCR", "Объяснение, «Вопрос по области», перевод, копирование Ctrl+C, пипетка и линейка (0 ₽).");
            var c2 = MakeFeatureCard("F8", "ИИ-чат и Агент ПК", "Файлы ПК (с «Отменить»), окошки кода, поиск, голос и бесплатные локальные скрипты.");
            var c3 = MakeFeatureCard("Alt+Q", "Быстрый текст", "Перевод, объяснение и поиск картинок для любого выделенного текста. Клавиши настраиваются.");
            var c4 = MakeFeatureCard("Локально", "Приватность и скорость", "Все чаты и API-ключи хранятся только на вашем ПК. Повторный запуск за < 0.5 сек.");

            Grid.SetRow(c1, 0); Grid.SetColumn(c1, 0);
            Grid.SetRow(c2, 0); Grid.SetColumn(c2, 2);
            Grid.SetRow(c3, 2); Grid.SetColumn(c3, 0);
            Grid.SetRow(c4, 2); Grid.SetColumn(c4, 2);
            featGrid.Children.Add(c1); featGrid.Children.Add(c2);
            featGrid.Children.Add(c3); featGrid.Children.Add(c4);
            Grid.SetRow(featGrid, 1);
            g.Children.Add(featGrid);

            // Folder selector panel
            var pathCard = new Border
            {
                Padding = new Thickness(12, 10, 12, 10),
                CornerRadius = new CornerRadius(11),
                Background = new SolidColorBrush(Color.FromArgb(20, 255, 255, 255)),
                BorderBrush = Hex("#26355E"),
                BorderThickness = new Thickness(1),
                Margin = new Thickness(0, 0, 0, 10)
            };
            var pathStack = new StackPanel();
            pathStack.Children.Add(new TextBlock
            {
                Text = "Папка установки",
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = Hex("#7DD3FC"),
                Margin = new Thickness(0, 0, 0, 6)
            });

            var pathRow = new DockPanel();
            var browseBtn = MakeSecondaryButton("Обзор...", 34);
            DockPanel.SetDock(browseBtn, Dock.Right);
            browseBtn.Margin = new Thickness(8, 0, 0, 0);
            browseBtn.Click += (s, e) =>
            {
                using (var dlg = new System.Windows.Forms.FolderBrowserDialog())
                {
                    dlg.Description = "Выберите папку для установки Vektor AI";
                    dlg.SelectedPath = Directory.Exists(_installDir) ? _installDir : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                    if (dlg.ShowDialog() == System.Windows.Forms.DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                    {
                        string p = dlg.SelectedPath.Trim();
                        if (!p.EndsWith(InstallerCore.AppName, StringComparison.OrdinalIgnoreCase))
                            p = IOPath.Combine(p, InstallerCore.AppName);
                        _installDir = p;
                        _pathBox.Text = _installDir;
                        UpdateFreeSpaceNote();
                    }
                }
            };
            pathRow.Children.Add(browseBtn);

            _pathBox = new TextBox
            {
                Text = _installDir,
                Height = 34,
                Padding = new Thickness(9, 6, 9, 4),
                FontFamily = new FontFamily("Consolas"),
                FontSize = 12,
                Foreground = Hex("#F1F5F9"),
                Background = Hex("#0B1020"),
                BorderBrush = Hex("#2D3D6B"),
                BorderThickness = new Thickness(1),
                CaretBrush = Hex("#7DD3FC"),
                VerticalContentAlignment = VerticalAlignment.Center
            };
            _pathBox.TextChanged += (s, e) => { _installDir = _pathBox.Text.Trim(); UpdateFreeSpaceNote(); };
            pathRow.Children.Add(_pathBox);
            pathStack.Children.Add(pathRow);

            _spaceNote = new TextBlock
            {
                FontSize = 10.6,
                Foreground = Hex("#94A3B8"),
                Margin = new Thickness(0, 6, 0, 0),
                TextWrapping = TextWrapping.Wrap
            };
            UpdateFreeSpaceNote();
            pathStack.Children.Add(_spaceNote);
            pathCard.Child = pathStack;
            Grid.SetRow(pathCard, 2);
            g.Children.Add(pathCard);

            // Checkboxes
            var chkStack = new StackPanel { Margin = new Thickness(2, 0, 0, 0) };
            chkStack.Children.Add(MakeDarkCheckbox("Создать ярлык на Рабочем столе", _desktopShortcut, v => _desktopShortcut = v));
            chkStack.Children.Add(MakeDarkCheckbox("Создать ярлык в меню «Пуск»", _startMenuShortcut, v => _startMenuShortcut = v));
            chkStack.Children.Add(MakeDarkCheckbox("Запускать вместе с Windows (старые версии уберутся автоматически)", _autostart, v => _autostart = v));
            Grid.SetRow(chkStack, 3);
            g.Children.Add(chkStack);

            // Bottom buttons (always clearly separated with breathing room)
            var footWrap = new Border
            {
                Margin = new Thickness(0, 14, 0, 0),
                Padding = new Thickness(0, 14, 0, 0),
                BorderThickness = new Thickness(0, 1, 0, 0),
                BorderBrush = Hex("#1F2A4D")
            };
            var foot = new DockPanel();
            var cancelBtn = MakeSecondaryButton("Отмена", 40);
            cancelBtn.Click += (s, e) => Close();
            DockPanel.SetDock(cancelBtn, Dock.Left);
            foot.Children.Add(cancelBtn);

            var instBtn = MakePrimaryButton("Установить Vektor AI");
            DockPanel.SetDock(instBtn, Dock.Right);
            instBtn.Click += (s, e) => StartInstallFlow();
            foot.Children.Add(instBtn);
            foot.Children.Add(new Border()); // filler
            footWrap.Child = foot;

            Grid.SetRow(footWrap, 5);
            g.Children.Add(footWrap);
            return g;
        }

        private Grid BuildUninstallMainStep()
        {
            var g = new Grid();
            g.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            var box = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            box.Children.Add(new TextBlock
            {
                Text = "Удалить Vektor AI с компьютера?",
                FontSize = 17,
                FontWeight = FontWeights.Bold,
                Foreground = Hex("#F8FAFC"),
                Margin = new Thickness(0, 0, 0, 10)
            });
            box.Children.Add(new TextBlock
            {
                Text = "Будут удалены файлы программы, ярлыки и запись автозапуска Windows.\nВаши сохранённые чаты и настройки в профиле пользователя останутся нетронутыми (их можно удалить отдельно в «Настройки → Данные и удаление»).",
                FontSize = 12.5,
                Foreground = Hex("#94A3B8"),
                TextWrapping = TextWrapping.Wrap,
                LineHeight = 19
            });
            Grid.SetRow(box, 0);
            g.Children.Add(box);

            var foot = new DockPanel { Margin = new Thickness(0, 14, 0, 0) };
            var cancelBtn = MakeSecondaryButton("Отмена", 38);
            cancelBtn.Click += (s, e) => Close();
            DockPanel.SetDock(cancelBtn, Dock.Left);
            foot.Children.Add(cancelBtn);

            var remBtn = MakePrimaryButton("🗑  Удалить программу");
            DockPanel.SetDock(remBtn, Dock.Right);
            remBtn.Click += (s, e) => StartUninstallFlow();
            foot.Children.Add(remBtn);
            foot.Children.Add(new Border());
            Grid.SetRow(foot, 1);
            g.Children.Add(foot);
            return g;
        }

        private Grid BuildProgressStep()
        {
            var g = new Grid { MinHeight = 320 };
            var center = new StackPanel { VerticalAlignment = VerticalAlignment.Center };

            center.Children.Add(new TextBlock
            {
                Text = _isUninstallMode ? "Удаление Vektor AI..." : "Установка Vektor AI...",
                FontSize = 17,
                FontWeight = FontWeights.Bold,
                Foreground = Hex("#F8FAFC"),
                Margin = new Thickness(0, 0, 0, 6)
            });

            var statusRow = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
            _progPctText = new TextBlock
            {
                Text = "0%",
                FontSize = 13,
                FontWeight = FontWeights.Bold,
                FontFamily = new FontFamily("Consolas"),
                Foreground = Hex("#7DD3FC")
            };
            DockPanel.SetDock(_progPctText, Dock.Right);
            statusRow.Children.Add(_progPctText);

            _progStatusText = new TextBlock
            {
                Text = "Подготовка...",
                FontSize = 12.5,
                Foreground = Hex("#94A3B8"),
                TextTrimming = TextTrimming.CharacterEllipsis
            };
            statusRow.Children.Add(_progStatusText);
            center.Children.Add(statusRow);

            var barTrack = new Border
            {
                Height = 12,
                CornerRadius = new CornerRadius(99),
                Background = new SolidColorBrush(Color.FromArgb(30, 148, 163, 184)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(55, 125, 211, 252)),
                BorderThickness = new Thickness(1),
                ClipToBounds = true
            };
            var fillBrush = new LinearGradientBrush(
                (Color)ColorConverter.ConvertFromString("#38BDF8"),
                (Color)ColorConverter.ConvertFromString("#6366F1"),
                0);
            _progFill = new Border
            {
                Height = 12,
                Width = 0,
                HorizontalAlignment = HorizontalAlignment.Left,
                CornerRadius = new CornerRadius(99),
                Background = fillBrush
            };
            barTrack.Child = _progFill;
            center.Children.Add(barTrack);

            center.Children.Add(new TextBlock
            {
                Text = "Пожалуйста, не закрывайте окно — это займёт несколько секунд.",
                FontSize = 11.4,
                Foreground = Hex("#64748B"),
                Margin = new Thickness(0, 12, 0, 0)
            });

            g.Children.Add(center);
            return g;
        }

        private Grid BuildDoneStep()
        {
            var g = new Grid { MinHeight = 320 };
            g.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            var center = new StackPanel { VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center };
            center.Children.Add(new Border
            {
                Width = 60, Height = 60,
                CornerRadius = new CornerRadius(30),
                Background = new SolidColorBrush(Color.FromArgb(44, 16, 185, 129)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(140, 52, 211, 153)),
                BorderThickness = new Thickness(1.5),
                Margin = new Thickness(0, 0, 0, 14),
                Child = new TextBlock
                {
                    Text = "✓",
                    FontSize = 28,
                    FontWeight = FontWeights.Bold,
                    Foreground = Hex("#6EE7B7"),
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center
                }
            });

            _doneTitle = new TextBlock
            {
                Text = "Установка завершена!",
                FontSize = 18,
                FontWeight = FontWeights.Bold,
                Foreground = Hex("#F8FAFC"),
                TextAlignment = TextAlignment.Center,
                Margin = new Thickness(0, 0, 0, 8)
            };
            center.Children.Add(_doneTitle);

            _doneSub = new TextBlock
            {
                Text = "Vektor AI готов к работе. Запускайте его по клавишам F2 (экран), F8 (ИИ-чат) и Alt+Q (текст) или через значок в трее возле часов.",
                FontSize = 12.5,
                Foreground = Hex("#94A3B8"),
                TextAlignment = TextAlignment.Center,
                TextWrapping = TextWrapping.Wrap,
                MaxWidth = 480,
                LineHeight = 19
            };
            center.Children.Add(_doneSub);
            Grid.SetRow(center, 0);
            g.Children.Add(center);

            var foot = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 14, 0, 0) };
            var closeBtn = MakeSecondaryButton("Закрыть", 40);
            closeBtn.Click += (s, e) => Close();
            foot.Children.Add(closeBtn);

            _launchBtn = MakePrimaryButton("▶  Запустить Vektor AI");
            _launchBtn.Margin = new Thickness(10, 0, 0, 0);
            _launchBtn.Click += (s, e) =>
            {
                try
                {
                    string exe = IOPath.Combine(_installDir, InstallerCore.ExeName);
                    if (File.Exists(exe))
                        Process.Start(new ProcessStartInfo(exe) { WorkingDirectory = _installDir, UseShellExecute = true });
                }
                catch { }
                Close();
            };
            foot.Children.Add(_launchBtn);
            Grid.SetRow(foot, 1);
            g.Children.Add(foot);
            return g;
        }

        private void SetProgress(double pct, string status)
        {
            Dispatcher.Invoke(() =>
            {
                double clamped = Math.Max(0, Math.Min(100, pct));
                _progPctText.Text = string.Format("{0:F0}%", clamped);
                _progStatusText.Text = status;
                _progFill.Width = (576.0 * clamped) / 100.0;
            });
        }

        private async void StartInstallFlow()
        {
            if (_busy) return;
            if (string.IsNullOrWhiteSpace(_installDir))
            {
                MessageBox.Show(this, "Укажите папку для установки.", "Vektor AI", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            _busy = true;
            _stepMain.Visibility = Visibility.Collapsed;
            _stepProgress.Visibility = Visibility.Visible;

            try
            {
                await Task.Run(() => InstallerCore.RunInstall(
                    _installDir,
                    _desktopShortcut,
                    _startMenuShortcut,
                    _autostart,
                    false,
                    SetProgress));
                _stepProgress.Visibility = Visibility.Collapsed;
                _stepDone.Visibility = Visibility.Visible;
                _launchBtn.Visibility = Visibility.Visible;
                _doneTitle.Text = "Vektor AI v" + _version + " установлен!";
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Ошибка установки:\n" + ex.Message, "Vektor AI", MessageBoxButton.OK, MessageBoxImage.Error);
                _stepProgress.Visibility = Visibility.Collapsed;
                _stepMain.Visibility = Visibility.Visible;
            }
            finally
            {
                _busy = false;
            }
        }

        private async void StartUninstallFlow()
        {
            if (_busy) return;
            _busy = true;
            _stepMain.Visibility = Visibility.Collapsed;
            _stepProgress.Visibility = Visibility.Visible;

            try
            {
                await Task.Run(() => InstallerCore.RunUninstall(SetProgress));
                _stepProgress.Visibility = Visibility.Collapsed;
                _stepDone.Visibility = Visibility.Visible;
                _launchBtn.Visibility = Visibility.Collapsed;
                _doneTitle.Text = "Vektor AI удалён";
                _doneSub.Text = "Программа, ярлыки и записи автозапуска успешно удалены с компьютера.";
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Ошибка удаления:\n" + ex.Message, "Vektor AI", MessageBoxButton.OK, MessageBoxImage.Error);
                _stepProgress.Visibility = Visibility.Collapsed;
                _stepMain.Visibility = Visibility.Visible;
            }
            finally
            {
                _busy = false;
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            bool silent = false;
            bool uninstall = false;
            string customDir = "";

            string selfName = IOPath.GetFileName(Process.GetCurrentProcess().MainModule.FileName) ?? "";
            if (selfName.StartsWith("Uninstall", StringComparison.OrdinalIgnoreCase))
                uninstall = true;

            foreach (string raw in args ?? new string[0])
            {
                string a = (raw ?? "").Trim();
                if (string.Equals(a, "/S", StringComparison.OrdinalIgnoreCase) || string.Equals(a, "--silent", StringComparison.OrdinalIgnoreCase))
                    silent = true;
                else if (string.Equals(a, "/UNINSTALL", StringComparison.OrdinalIgnoreCase) || string.Equals(a, "--uninstall", StringComparison.OrdinalIgnoreCase))
                    uninstall = true;
                else if (a.StartsWith("/D=", StringComparison.OrdinalIgnoreCase))
                    customDir = a.Substring(3).Trim().Trim('"');
            }

            if (!uninstall && !silent)
            {
                bool is64 = Environment.Is64BitOperatingSystem;
                int majorVer = 10;
                try
                {
                    using (var rk = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
                    {
                        if (rk != null)
                        {
                            object mj = rk.GetValue("CurrentMajorVersionNumber");
                            if (mj != null) majorVer = Convert.ToInt32(mj);
                            else
                            {
                                string cv = Convert.ToString(rk.GetValue("CurrentVersion") ?? "");
                                if (cv.StartsWith("6.")) majorVer = 6;
                            }
                        }
                    }
                }
                catch { }
                if (!is64 || majorVer < 10)
                {
                    MessageBox.Show(
                        "Vektor AI поддерживает только Windows 10 и Windows 11 (64-bit).\n\nНа Windows 7 / 8 / 32-bit движок приложения (Electron 39 / Chromium) не поддерживается.",
                        "Несовместимая версия Windows",
                        MessageBoxButton.OK,
                        MessageBoxImage.Warning
                    );
                    return 1;
                }
            }

            if (silent)
            {
                try
                {
                    if (uninstall)
                    {
                        InstallerCore.RunUninstall((p, s) => { });
                    }
                    else
                    {
                        string targetDir = string.IsNullOrWhiteSpace(customDir) ? InstallerCore.GetDefaultInstallDir() : customDir;
                        InstallerCore.RunInstall(targetDir, true, true, true, true, (p, s) => { });
                        // Гарантированно запускаем обновлённое приложение после тихого обновления со старых версий
                        try
                        {
                            string exePath = IOPath.Combine(targetDir, InstallerCore.ExeName);
                            if (File.Exists(exePath) && Process.GetProcessesByName("Vektor AI").Length == 0 && Process.GetProcessesByName("DeepSeek Assistant").Length == 0)
                            {
                                Process.Start(new ProcessStartInfo(exePath) { UseShellExecute = true, WorkingDirectory = targetDir });
                            }
                        }
                        catch { }
                    }
                    return 0;
                }
                catch
                {
                    // Если тихая установка не удалась — НЕ закрываемся молча, а открываем красивый графический мастер!
                    try
                    {
                        var fallbackApp = new Application();
                        fallbackApp.Run(new SetupWindow(uninstall, customDir));
                        return 0;
                    }
                    catch
                    {
                        return 1;
                    }
                }
            }

            var app = new Application();
            app.Run(new SetupWindow(uninstall, customDir));
            return 0;
        }
    }
}
