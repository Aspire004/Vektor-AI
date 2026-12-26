using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

class WinGuiAgent
{
    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT
    {
        public uint type;
        public InputUnion u;
    }

    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    const uint INPUT_MOUSE = 0;
    const uint INPUT_KEYBOARD = 1;
    const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    const uint MOUSEEVENTF_LEFTUP = 0x0004;
    const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    const uint MOUSEEVENTF_MOVE = 0x0001;
    const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    const uint MOUSEEVENTF_WHEEL = 0x0800;
    const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
    const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
    const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_UNICODE = 0x0004;
    const int SW_SHOWNORMAL = 1;
    const int SW_RESTORE = 9;
    const int SW_SHOW = 5;

    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int maxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int nWidth, int nHeight);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr hdcDest, int xDest, int yDest, int w, int h, IntPtr hdcSrc, int xSrc, int ySrc, uint rop);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int dwProcessId);
    [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint uCode, uint uMapType);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, string lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);

    static string Esc(string s)
    {
        if (s == null) return "";
        var sb = new StringBuilder(s.Length + 8);
        foreach (char c in s)
        {
            switch (c)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 32) sb.Append("\\u" + ((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        return sb.ToString();
    }

    static string GetProcName(uint pid)
    {
        try
        {
            using (var p = Process.GetProcessById((int)pid))
                return p.ProcessName ?? "";
        }
        catch { return ""; }
    }

    static string GetWinTitle(IntPtr hWnd)
    {
        int len = GetWindowTextLength(hWnd);
        if (len <= 0) return "";
        var sb = new StringBuilder(len + 2);
        GetWindowText(hWnd, sb, sb.Capacity);
        return sb.ToString();
    }

    static List<Dictionary<string, object>> CollectWindows()
    {
        var fg = GetForegroundWindow();
        var list = new List<Dictionary<string, object>>();
        EnumWindows((hWnd, lParam) =>
        {
            if (!IsWindowVisible(hWnd)) return true;
            string title = GetWinTitle(hWnd).Trim();
            if (string.IsNullOrEmpty(title)) return true;
            bool isMin = IsIconic(hWnd);
            RECT r;
            if (!GetWindowRect(hWnd, out r)) return true;
            int w = r.Right - r.Left;
            int h = r.Bottom - r.Top;
            // Свёрнутые окна в Windows имеют размер 160x28 в (-32000,-32000) — НЕ отбрасываем их, иначе window_focus не сможет их развернуть!
            if (!isMin && (w < 60 || h < 40)) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            string pname = GetProcName(pid);
            if (pname.Equals("TextInputHost", StringComparison.OrdinalIgnoreCase)) return true;
            int exStyle = GetWindowLong(hWnd, -20); // GWL_EXSTYLE
            bool isOverlay = ((exStyle & 0x00000080) != 0) // WS_EX_TOOLWINDOW
                || ((exStyle & 0x08000000) != 0) // WS_EX_NOACTIVATE
                || title.Equals("Program Manager", StringComparison.OrdinalIgnoreCase)
                || title.Equals("DeskDisplayHost", StringComparison.OrdinalIgnoreCase)
                || title.IndexOf("Overlay", StringComparison.OrdinalIgnoreCase) >= 0
                || pname.Equals("TouchMonitor", StringComparison.OrdinalIgnoreCase);
            var d = new Dictionary<string, object>();
            d["hwnd"] = hWnd.ToInt64();
            d["title"] = title;
            d["process"] = pname;
            d["x"] = r.Left;
            d["y"] = r.Top;
            d["width"] = w;
            d["height"] = h;
            d["active"] = (hWnd == fg);
            d["minimized"] = isMin;
            d["overlay"] = isOverlay;
            list.Add(d);
            return true;
        }, IntPtr.Zero);
        return list;
    }

    static string WinToJson(Dictionary<string, object> d)
    {
        return string.Format(
            "{{\"hwnd\":{0},\"title\":\"{1}\",\"process\":\"{2}\",\"x\":{3},\"y\":{4},\"width\":{5},\"height\":{6},\"active\":{7},\"minimized\":{8},\"overlay\":{9}}}",
            d["hwnd"], Esc((string)d["title"]), Esc((string)d["process"]),
            d["x"], d["y"], d["width"], d["height"],
            ((bool)d["active"]) ? "true" : "false",
            ((bool)d["minimized"]) ? "true" : "false",
            ((bool)d["overlay"]) ? "true" : "false"
        );
    }

    static string NormSearchText(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length);
        bool prevSpace = false;
        foreach (char c in s)
        {
            if (c == '\u200B' || c == '\u200C' || c == '\u200D' || c == '\uFEFF') continue;
            char ch = (c == '\u00A0' || c == '\t' || c == '\r' || c == '\n') ? ' ' : char.ToLowerInvariant(c);
            if (ch == ' ')
            {
                if (!prevSpace && sb.Length > 0) sb.Append(' ');
                prevSpace = true;
            }
            else
            {
                sb.Append(ch);
                prevSpace = false;
            }
        }
        return sb.ToString().Trim();
    }

    static List<string> ExpandWinAliases(string q)
    {
        var list = new List<string> { q };
        if (q.Contains("блокнот")) list.Add("notepad");
        else if (q.Contains("notepad")) list.Add("блокнот");
        if (q.Contains("калькулятор")) list.Add("calc");
        else if (q.Contains("calc")) list.Add("калькулятор");
        if (q.Contains("проводник")) list.Add("explorer");
        return list;
    }

    static IntPtr FindWindowByQuery(string query)
    {
        long hwndNum;
        if (long.TryParse(query, out hwndNum) && hwndNum > 0)
        {
            IntPtr hp = new IntPtr(hwndNum);
            return IsWindow(hp) ? hp : IntPtr.Zero;
        }
        string q = NormSearchText(query);
        if (string.IsNullOrEmpty(q)) return GetForegroundWindow();
        var aliases = ExpandWinAliases(q);
        var wins = CollectWindows();
        // Сначала ищем среди не-свёрнутых и не-оверлейных окон, затем среди остальных (включая свёрнутые)
        for (int pass = 0; pass < 2; pass++)
        {
            foreach (var d in wins)
            {
                bool isMin = (bool)d["minimized"];
                bool isOv = (bool)d["overlay"];
                if (pass == 0 && (isMin || isOv)) continue;
                string t = NormSearchText((string)d["title"]);
                string p = NormSearchText((string)d["process"]);
                foreach (var al in aliases)
                {
                    if (t.Contains(al) || p.Contains(al))
                        return new IntPtr((long)d["hwnd"]);
                }
            }
        }
        // Fallback: все слова запроса присутствуют в заголовке/процессе
        var tokens = q.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
        if (tokens.Length > 1)
        {
            foreach (var d in wins)
            {
                string tp = NormSearchText((string)d["title"]) + " " + NormSearchText((string)d["process"]);
                bool allOk = true;
                foreach (var tk in tokens) { if (!tp.Contains(tk)) { allOk = false; break; } }
                if (allOk) return new IntPtr((long)d["hwnd"]);
            }
        }
        // Fallback 3: если окно было скрыто (SW_HIDE / !IsWindowVisible), но процесс жив с окном верхнего уровня и заголовком — найдём и вернём!
        IntPtr hiddenHit = IntPtr.Zero;
        EnumWindows((hWnd, lParam) =>
        {
            if (IsWindowVisible(hWnd)) return true;
            if (GetParent(hWnd) != IntPtr.Zero) return true;
            string title = GetWinTitle(hWnd).Trim();
            if (string.IsNullOrEmpty(title)) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            string p = NormSearchText(GetProcName(pid));
            string t = NormSearchText(title);
            foreach (var al in aliases)
            {
                if (t.Contains(al) || p.Contains(al))
                {
                    hiddenHit = hWnd;
                    return false;
                }
            }
            return true;
        }, IntPtr.Zero);
        return hiddenHit;
    }

    static void ForceFocus(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return;
        // Если окно УЖЕ видимо, не свёрнуто и в фокусе — НЕ трогаем его (никаких лишних AttachThreadInput/SetWindowPos)!
        if (IsWindowVisible(hWnd) && !IsIconic(hWnd) && GetForegroundWindow() == hWnd)
        {
            return;
        }
        if (!IsWindowVisible(hWnd))
        {
            ShowWindow(hWnd, SW_SHOWNORMAL);
            Thread.Sleep(60);
        }
        else if (IsIconic(hWnd))
        {
            ShowWindow(hWnd, SW_RESTORE);
            Thread.Sleep(80);
        }
        else
        {
            ShowWindow(hWnd, SW_SHOW);
        }
        try { AllowSetForegroundWindow(-1); } catch { }
        try { SwitchToThisWindow(hWnd, true); } catch { }
        BringWindowToTop(hWnd);
        SetForegroundWindow(hWnd);
        Thread.Sleep(80);
    }

    static IntPtr FindNativeEditChild(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) return IntPtr.Zero;
        // Classic Win10 Notepad: прямой дочерний Edit; Win11 Notepad: NotepadTextBox -> RichEditD2DPT
        string[] directClasses = new string[] { "Edit", "RichEditD2DPT", "RICHEDIT50W", "RichEdit20W" };
        foreach (string cls in directClasses)
        {
            IntPtr child = FindWindowEx(hWnd, IntPtr.Zero, cls, null);
            if (child != IntPtr.Zero) return child;
        }
        IntPtr sub = FindWindowEx(hWnd, IntPtr.Zero, "NotepadTextBox", null);
        if (sub != IntPtr.Zero)
        {
            foreach (string cls in directClasses)
            {
                IntPtr child = FindWindowEx(sub, IntPtr.Zero, cls, null);
                if (child != IntPtr.Zero) return child;
            }
        }
        return IntPtr.Zero;
    }

    static string FocusWindowEditArea(IntPtr hWnd)
    {
        ForceFocus(hWnd);
        bool clicked = false;
        RECT wr;
        bool hasWr = GetWindowRect(hWnd, out wr);
        try
        {
            var root = AutomationElement.FromHandle(hWnd);
            if (root != null)
            {
                var cond = new OrCondition(
                    new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
                    new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document)
                );
                var ed = root.FindFirst(TreeScope.Descendants, cond);
                if (ed != null)
                {
                    try { ed.SetFocus(); } catch { }
                    Thread.Sleep(40);
                    if (GetForegroundWindow() != hWnd)
                    {
                        var br = ed.Current.BoundingRectangle;
                        if (!br.IsEmpty && br.Width >= 20 && br.Height >= 16)
                        {
                            int cx = (int)Math.Round(br.Left + Math.Min(br.Width * 0.5, 180));
                            int cy = (int)Math.Round(br.Top + Math.Min(br.Height * 0.5, 120));
                            if (!hasWr || (cx > wr.Left + 8 && cx < wr.Right - 8 && cy > wr.Top + 32 && cy < wr.Bottom - 8))
                            {
                                DoClick(cx, cy, "left", 0);
                                clicked = true;
                                Thread.Sleep(70);
                            }
                        }
                    }
                }
            }
        }
        catch { }

        if (GetForegroundWindow() != hWnd && hasWr && (wr.Right - wr.Left) >= 120 && (wr.Bottom - wr.Top) >= 100)
        {
            // Последний рубеж для текстовых окон: клик в центр клиентской области ниже заголовка
            int cx = (wr.Left + wr.Right) / 2;
            int cy = wr.Top + Math.Min(110, (wr.Bottom - wr.Top) / 2);
            DoClick(cx, cy, "left", 0);
            clicked = true;
            Thread.Sleep(70);
        }

        RECT r;
        GetWindowRect(hWnd, out r);
        bool focused = (GetForegroundWindow() == hWnd);
        uint pid;
        GetWindowThreadProcessId(hWnd, out pid);
        return string.Format(
            "{{\"ok\":true,\"hwnd\":{0},\"title\":\"{1}\",\"process\":\"{2}\",\"focused\":{3},\"clicked\":{4},\"x\":{5},\"y\":{6},\"width\":{7},\"height\":{8}}}",
            hWnd.ToInt64(), Esc(GetWinTitle(hWnd)), Esc(GetProcName(pid)),
            focused ? "true" : "false", clicked ? "true" : "false",
            r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top
        );
    }

    static void MoveCursorSmooth(int targetX, int targetY, int durationMs)
    {
        if (durationMs <= 0)
        {
            SetCursorPos(targetX, targetY);
            Thread.Sleep(20);
            return;
        }
        POINT start;
        if (!GetCursorPos(out start))
        {
            SetCursorPos(targetX, targetY);
            Thread.Sleep(20);
            return;
        }
        double dx = targetX - start.X;
        double dy = targetY - start.Y;
        double dist = Math.Sqrt(dx * dx + dy * dy);
        if (dist < 4)
        {
            SetCursorPos(targetX, targetY);
            Thread.Sleep(20);
            return;
        }
        // Адаптируем длительность под расстояние, чтобы короткие ходы были аккуратными, а длинные — ровными и хорошо заметными
        int adjMs = (int)Math.Round(durationMs * Math.Max(0.45, Math.Min(1.35, dist / 650.0)));
        int steps = Math.Max(10, Math.Min(90, adjMs / 11));
        int delay = Math.Max(6, adjMs / steps);
        for (int i = 1; i <= steps; i++)
        {
            double t = (double)i / steps;
            int cx = (int)Math.Round(start.X + dx * t);
            int cy = (int)Math.Round(start.Y + dy * t);
            SetCursorPos(cx, cy);
            Thread.Sleep(delay);
        }
        SetCursorPos(targetX, targetY);
        Thread.Sleep(28);
    }

    static void SendAbsoluteMouseMove(int x, int y)
    {
        int vx = GetSystemMetrics(76); // SM_XVIRTUALSCREEN
        int vy = GetSystemMetrics(77); // SM_YVIRTUALSCREEN
        int vw = Math.Max(1, GetSystemMetrics(78)); // SM_CXVIRTUALSCREEN
        int vh = Math.Max(1, GetSystemMetrics(79)); // SM_CYVIRTUALSCREEN
        int nx = (int)Math.Round(((x - vx) * 65535.0) / Math.Max(1, vw - 1));
        int ny = (int)Math.Round(((y - vy) * 65535.0) / Math.Max(1, vh - 1));
        var inp = new INPUT[1];
        inp[0].type = INPUT_MOUSE;
        inp[0].u.mi.dx = nx;
        inp[0].u.mi.dy = ny;
        inp[0].u.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    static void DoClick(int x, int y, string button, int moveMs)
    {
        MoveCursorSmooth(x, y, moveMs);
        SendAbsoluteMouseMove(x, y);
        Thread.Sleep(45);
        string b = (button ?? "left").ToLowerInvariant();
        if (b == "right")
        {
            SendMouseFlags(MOUSEEVENTF_RIGHTDOWN, 0);
            Thread.Sleep(45);
            SendMouseFlags(MOUSEEVENTF_RIGHTUP, 0);
        }
        else if (b == "double")
        {
            SendMouseFlags(MOUSEEVENTF_LEFTDOWN, 0);
            Thread.Sleep(35);
            SendMouseFlags(MOUSEEVENTF_LEFTUP, 0);
            Thread.Sleep(60);
            SendMouseFlags(MOUSEEVENTF_LEFTDOWN, 0);
            Thread.Sleep(35);
            SendMouseFlags(MOUSEEVENTF_LEFTUP, 0);
        }
        else
        {
            SendMouseFlags(MOUSEEVENTF_LEFTDOWN, 0);
            Thread.Sleep(45);
            SendMouseFlags(MOUSEEVENTF_LEFTUP, 0);
        }
    }

    static void SendMouseFlags(uint flags, uint mouseData)
    {
        var inp = new INPUT[1];
        inp[0].type = INPUT_MOUSE;
        inp[0].u.mi.dwFlags = flags;
        inp[0].u.mi.mouseData = mouseData;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    static void SendKeyVk(ushort vk, bool keyUp, bool extended = false)
    {
        var inp = new INPUT[1];
        inp[0].type = INPUT_KEYBOARD;
        inp[0].u.ki.wVk = vk;
        inp[0].u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        inp[0].u.ki.dwFlags = (keyUp ? KEYEVENTF_KEYUP : 0) | (extended ? KEYEVENTF_EXTENDEDKEY : 0);
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    static void TypeUnicodeText(string text)
    {
        foreach (char ch in text)
        {
            if (ch == '\r') continue;
            if (ch == '\n')
            {
                SendKeyVk(0x0D, false);
                Thread.Sleep(10);
                SendKeyVk(0x0D, true);
                Thread.Sleep(15);
                continue;
            }
            var pair = new INPUT[2];
            pair[0].type = INPUT_KEYBOARD;
            pair[0].u.ki.wScan = (ushort)ch;
            pair[0].u.ki.dwFlags = KEYEVENTF_UNICODE;
            pair[1].type = INPUT_KEYBOARD;
            pair[1].u.ki.wScan = (ushort)ch;
            pair[1].u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
            SendInput(2, pair, Marshal.SizeOf(typeof(INPUT)));
            Thread.Sleep(6);
        }
    }

    static ushort ParseVk(string token, out bool ext)
    {
        ext = false;
        string k = (token ?? "").Trim().ToLowerInvariant();
        if (k == "ctrl" || k == "control") return 0x11;
        if (k == "alt" || k == "menu") return 0x12;
        if (k == "shift") return 0x10;
        if (k == "win" || k == "super" || k == "lwin") { ext = true; return 0x5B; }
        if (k == "enter" || k == "return") return 0x0D;
        if (k == "tab") return 0x09;
        if (k == "esc" || k == "escape") return 0x1B;
        if (k == "space") return 0x20;
        if (k == "backspace" || k == "bs") return 0x08;
        if (k == "delete" || k == "del") { ext = true; return 0x2E; }
        if (k == "home") { ext = true; return 0x24; }
        if (k == "end") { ext = true; return 0x23; }
        if (k == "pageup" || k == "pgup") { ext = true; return 0x21; }
        if (k == "pagedown" || k == "pgdn") { ext = true; return 0x22; }
        if (k == "up" || k == "arrowup") { ext = true; return 0x26; }
        if (k == "down" || k == "arrowdown") { ext = true; return 0x28; }
        if (k == "left" || k == "arrowleft") { ext = true; return 0x25; }
        if (k == "right" || k == "arrowright") { ext = true; return 0x27; }
        if (k.Length == 1)
        {
            char c = char.ToUpperInvariant(k[0]);
            if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) return (ushort)c;
        }
        if (k.StartsWith("f") && k.Length <= 3)
        {
            int fn;
            if (int.TryParse(k.Substring(1), out fn) && fn >= 1 && fn <= 12)
                return (ushort)(0x6F + fn);
        }
        return 0;
    }

    static bool DoHotkey(string combo)
    {
        var parts = (combo ?? "").Split(new char[] { '+' }, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) return false;
        var vks = new List<Tuple<ushort, bool>>();
        foreach (var p in parts)
        {
            bool ext;
            ushort vk = ParseVk(p, out ext);
            if (vk == 0) return false;
            vks.Add(Tuple.Create(vk, ext));
        }
        foreach (var kv in vks)
        {
            SendKeyVk(kv.Item1, false, kv.Item2);
            Thread.Sleep(18);
        }
        Thread.Sleep(30);
        for (int i = vks.Count - 1; i >= 0; i--)
        {
            SendKeyVk(vks[i].Item1, true, vks[i].Item2);
            Thread.Sleep(15);
        }
        return true;
    }

    static AutomationElement FindActiveDocument(AutomationElement root)
    {
        try
        {
            var cond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document);
            var docs = root.FindAll(TreeScope.Descendants, cond);
            if (docs == null || docs.Count == 0) return null;
            AutomationElement best = null;
            double bestArea = 0;
            foreach (AutomationElement d in docs)
            {
                try
                {
                    if (d.Current.IsOffscreen) continue;
                    var r = d.Current.BoundingRectangle;
                    if (r.IsEmpty || r.Width < 150 || r.Height < 120) continue;
                    double area = r.Width * r.Height;
                    if (area > bestArea) { bestArea = area; best = d; }
                }
                catch { }
            }
            return best;
        }
        catch { return null; }
    }

    static bool IsWindowChromeDangerButton(string name, int cx, int cy, RECT winRect, bool hasWinRect)
    {
        if (string.IsNullOrEmpty(name)) return false;
        string n = NormSearchText(name);
        bool isDangerName =
            n == "закрыть" || n == "close" ||
            n == "свернуть" || n == "minimize" ||
            n == "развернуть" || n == "maximize" ||
            n == "восстановить" || n == "restore" ||
            n == "закрыть вкладку" || n == "close tab" ||
            n == "закрыть окно" || n == "close window" ||
            n.StartsWith("закрыть вкладку") || n.StartsWith("close tab");
        if (!isDangerName) return false;
        if (!hasWinRect) return true;
        // В верхней полосе заголовка / вкладок окна (до 52px от верха) — это системные кнопки управления окном/вкладками!
        return cy <= winRect.Top + 52;
    }

    static string CollectUiTree(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) hWnd = GetForegroundWindow();
        if (hWnd == IntPtr.Zero) return "{\"ok\":false,\"error\":\"No window\"}";
        var root = AutomationElement.FromHandle(hWnd);
        if (root == null) return "{\"ok\":false,\"error\":\"UIA root not found\"}";

        var items = new List<string>();
        var walker = TreeWalker.ControlViewWalker;
        var wantedTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "ControlType.Button",
            "ControlType.Edit",
            "ControlType.Hyperlink",
            "ControlType.TabItem",
            "ControlType.MenuItem",
            "ControlType.CheckBox",
            "ControlType.RadioButton",
            "ControlType.ComboBox",
            "ControlType.ListItem"
        };

        RECT winRect;
        bool hasWinRect = GetWindowRect(hWnd, out winRect);
        var sw = Stopwatch.StartNew();

        // Проверяем, есть ли внутри окна веб-страница (Document в Edge/Chrome/Firefox)
        var docEl = FindActiveDocument(root);
        if (docEl != null)
        {
            // 1. Сначала добавим только ключевые элементы панели браузера (адресная строка + пара кнопок), без спама из 17 вкладок
            var chromeQ = new Queue<Tuple<AutomationElement, int>>();
            chromeQ.Enqueue(Tuple.Create(root, 0));
            int cVisited = 0;
            int tabAdded = 0;
            while (chromeQ.Count > 0 && items.Count < 10 && cVisited < 180 && sw.ElapsedMilliseconds < 450)
            {
                var pair = chromeQ.Dequeue();
                var el = pair.Item1;
                int depth = pair.Item2;
                cVisited++;
                try
                {
                    if (depth > 0)
                    {
                        var ct = el.Current.ControlType;
                        string ctName = ct != null ? ct.ProgrammaticName : "";
                        if (ctName == "ControlType.Document") continue;
                        if (ctName == "ControlType.TabItem")
                        {
                            if (tabAdded >= 2) continue;
                            tabAdded++;
                        }
                        if ((ctName == "ControlType.Edit" || ctName == "ControlType.Button") && !el.Current.IsOffscreen)
                        {
                            var r = el.Current.BoundingRectangle;
                            if (!r.IsEmpty && r.Width >= 14 && r.Height >= 14 && r.Width < 2500 && r.Height < 120)
                            {
                                string name = (el.Current.Name ?? "").Trim();
                                if (name.Length > 60) name = name.Substring(0, 60);
                                if (ctName == "ControlType.Edit" || name.Contains("Адрес") || name.Contains("Address") || name.Contains("Назад") || name.Contains("Back") || name.Contains("Обновить") || name.Contains("Reload"))
                                {
                                    int cx = (int)Math.Round(r.Left + r.Width / 2.0);
                                    int cy = (int)Math.Round(r.Top + r.Height / 2.0);
                                    if (IsWindowChromeDangerButton(name, cx, cy, winRect, hasWinRect)) continue;
                                    items.Add(string.Format(
                                        "{{\"id\":{0},\"type\":\"{1}\",\"name\":\"{2}\",\"cx\":{3},\"cy\":{4},\"w\":{5},\"h\":{6}}}",
                                        items.Count + 1, Esc(ctName.Replace("ControlType.", "")), Esc(name),
                                        cx, cy, (int)Math.Round(r.Width), (int)Math.Round(r.Height)
                                    ));
                                }
                            }
                        }
                    }
                    if (depth < 7)
                    {
                        var child = walker.GetFirstChild(el);
                        int cc = 0;
                        while (child != null && cc < 28 && sw.ElapsedMilliseconds < 450)
                        {
                            chromeQ.Enqueue(Tuple.Create(child, depth + 1));
                            child = walker.GetNextSibling(child);
                            cc++;
                        }
                    }
                }
                catch { }
            }

            // 2. Теперь глубоко обходим САМУ веб-страницу (Document), чтобы ИИ видел кнопки на сайте ("1Y", "6M", "Chart", "Найти" и т.д.)!
            var docQ = new Queue<Tuple<AutomationElement, int>>();
            docQ.Enqueue(Tuple.Create(docEl, 0));
            int dVisited = 0;
            var seenPos = new HashSet<string>();
            while (docQ.Count > 0 && items.Count < 65 && dVisited < 1500 && sw.ElapsedMilliseconds < 1650)
            {
                var pair = docQ.Dequeue();
                var el = pair.Item1;
                int depth = pair.Item2;
                dVisited++;
                try
                {
                    if (depth > 0)
                    {
                        var ct = el.Current.ControlType;
                        string ctName = ct != null ? ct.ProgrammaticName : "";
                        if (wantedTypes.Contains(ctName) && !el.Current.IsOffscreen)
                        {
                            var r = el.Current.BoundingRectangle;
                            if (!r.IsEmpty && r.Width >= 10 && r.Height >= 10 && r.Width <= 1400 && r.Height <= 350)
                            {
                                int cx = (int)Math.Round(r.Left + r.Width / 2.0);
                                int cy = (int)Math.Round(r.Top + r.Height / 2.0);
                                bool inWin = !hasWinRect || (cx >= winRect.Left && cx <= winRect.Right && cy >= winRect.Top + 60 && cy <= winRect.Bottom);
                                if (inWin)
                                {
                                    string name = (el.Current.Name ?? "").Trim();
                                    if (name.Length > 70) name = name.Substring(0, 70);
                                    if (!string.IsNullOrEmpty(name) || ctName == "ControlType.Edit")
                                    {
                                        string posKey = (cx / 8) + "_" + (cy / 8) + "_" + name;
                                        if (seenPos.Add(posKey))
                                        {
                                            items.Add(string.Format(
                                                "{{\"id\":{0},\"type\":\"{1}\",\"name\":\"{2}\",\"cx\":{3},\"cy\":{4},\"w\":{5},\"h\":{6}}}",
                                                items.Count + 1, Esc(ctName.Replace("ControlType.", "")), Esc(name),
                                                cx, cy, (int)Math.Round(r.Width), (int)Math.Round(r.Height)
                                            ));
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if (depth < 24)
                    {
                        var child = walker.GetFirstChild(el);
                        int cc = 0;
                        while (child != null && cc < 55 && sw.ElapsedMilliseconds < 1650)
                        {
                            docQ.Enqueue(Tuple.Create(child, depth + 1));
                            child = walker.GetNextSibling(child);
                            cc++;
                        }
                    }
                }
                catch { }
            }
        }
        else
        {
            // Обычное нативное окно Windows (Блокнот, Проводник, Калькулятор и т.д.)
            wantedTypes.Add("ControlType.Document");
            var queue = new Queue<Tuple<AutomationElement, int>>();
            queue.Enqueue(Tuple.Create(root, 0));
            int visited = 0;
            while (queue.Count > 0 && items.Count < 65 && visited < 650 && sw.ElapsedMilliseconds < 1500)
            {
                var pair = queue.Dequeue();
                var el = pair.Item1;
                int depth = pair.Item2;
                visited++;
                try
                {
                    if (depth > 0)
                    {
                        var ct = el.Current.ControlType;
                        string ctName = ct != null ? ct.ProgrammaticName : "";
                        if (wantedTypes.Contains(ctName) && !el.Current.IsOffscreen)
                        {
                            var r = el.Current.BoundingRectangle;
                            if (!r.IsEmpty && r.Width >= 8 && r.Height >= 8 && r.Width < 5000 && r.Height < 3000)
                            {
                                string name = (el.Current.Name ?? "").Trim();
                                if (name.Length > 80) name = name.Substring(0, 80);
                                if (!string.IsNullOrEmpty(name) || ctName == "ControlType.Edit" || ctName == "ControlType.Document")
                                {
                                    int cx = (int)Math.Round(r.Left + r.Width / 2.0);
                                    int cy = (int)Math.Round(r.Top + r.Height / 2.0);
                                    if (IsWindowChromeDangerButton(name, cx, cy, winRect, hasWinRect)) continue;
                                    items.Add(string.Format(
                                        "{{\"id\":{0},\"type\":\"{1}\",\"name\":\"{2}\",\"cx\":{3},\"cy\":{4},\"w\":{5},\"h\":{6}}}",
                                        items.Count + 1, Esc(ctName.Replace("ControlType.", "")), Esc(name),
                                        cx, cy, (int)Math.Round(r.Width), (int)Math.Round(r.Height)
                                    ));
                                }
                            }
                        }
                    }
                    if (depth < 10)
                    {
                        var child = walker.GetFirstChild(el);
                        int cCount = 0;
                        while (child != null && cCount < 45 && sw.ElapsedMilliseconds < 1500)
                        {
                            queue.Enqueue(Tuple.Create(child, depth + 1));
                            child = walker.GetNextSibling(child);
                            cCount++;
                        }
                    }
                }
                catch { }
            }
        }

        string title = GetWinTitle(hWnd);
        return "{\"ok\":true,\"hwnd\":" + hWnd.ToInt64() + ",\"title\":\"" + Esc(title) + "\",\"hasDocument\":" + (docEl != null ? "true" : "false") + ",\"elements\":[" + string.Join(",", items.ToArray()) + "]}";
    }

    static string FindUiElements(IntPtr hWnd, string query)
    {
        if (hWnd == IntPtr.Zero) hWnd = GetForegroundWindow();
        if (hWnd == IntPtr.Zero) return "{\"ok\":false,\"error\":\"No window\",\"matches\":[]}";
        string qNorm = NormSearchText(query);
        if (string.IsNullOrEmpty(qNorm)) return "{\"ok\":false,\"error\":\"Empty query\",\"matches\":[]}";

        var root = AutomationElement.FromHandle(hWnd);
        if (root == null) return "{\"ok\":false,\"error\":\"UIA root not found\",\"matches\":[]}";

        RECT winRect;
        bool hasWinRect = GetWindowRect(hWnd, out winRect);
        var clickableTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "ControlType.Button", "ControlType.Hyperlink", "ControlType.TabItem",
            "ControlType.MenuItem", "ControlType.RadioButton", "ControlType.CheckBox",
            "ControlType.ComboBox", "ControlType.ListItem", "ControlType.Edit"
        };

        var found = new List<Tuple<int, string, string, int, int, int, int>>();
        var seenPos = new HashSet<string>();
        var walker = TreeWalker.ControlViewWalker;
        var sw = Stopwatch.StartNew();

        Action<AutomationElement, int, int, int> scanFrom = (startEl, maxDepth, maxVisited, maxMs) =>
        {
            if (startEl == null) return;
            var q = new Queue<Tuple<AutomationElement, int>>();
            q.Enqueue(Tuple.Create(startEl, 0));
            int vis = 0;
            while (q.Count > 0 && vis < maxVisited && sw.ElapsedMilliseconds < maxMs && found.Count < 16)
            {
                var pair = q.Dequeue();
                var el = pair.Item1;
                int depth = pair.Item2;
                vis++;
                try
                {
                    if (depth > 0 && !el.Current.IsOffscreen)
                    {
                        var r = el.Current.BoundingRectangle;
                        if (!r.IsEmpty && r.Width >= 8 && r.Height >= 8 && r.Width <= 1400 && r.Height <= 300)
                        {
                            string rawName = (el.Current.Name ?? "").Trim();
                            string nameNorm = NormSearchText(rawName);
                            if (!string.IsNullOrEmpty(nameNorm))
                            {
                                int score = 0;
                                if (nameNorm == qNorm) score = 100;
                                else if (qNorm.Length >= 2 && (nameNorm.StartsWith(qNorm + " ") || nameNorm.EndsWith(" " + qNorm) || nameNorm.Contains(" " + qNorm + " "))) score = 88;
                                else if (qNorm.Length >= 3 && nameNorm.StartsWith(qNorm)) score = 78;
                                else if (qNorm.Length >= 3 && nameNorm.Contains(qNorm)) score = 65;

                                if (score > 0)
                                {
                                    var ct = el.Current.ControlType;
                                    string ctName = ct != null ? ct.ProgrammaticName : "";
                                    if (clickableTypes.Contains(ctName)) score += 15;
                                    int cx = (int)Math.Round(r.Left + r.Width / 2.0);
                                    int cy = (int)Math.Round(r.Top + r.Height / 2.0);
                                    if (IsWindowChromeDangerButton(rawName, cx, cy, winRect, hasWinRect)) continue;
                                    bool inWin = !hasWinRect || (cx >= winRect.Left && cx <= winRect.Right && cy >= winRect.Top && cy <= winRect.Bottom);
                                    if (inWin)
                                    {
                                        string pk = (cx / 12) + "_" + (cy / 12);
                                        if (seenPos.Add(pk))
                                        {
                                            string disp = rawName.Length > 70 ? rawName.Substring(0, 70) : rawName;
                                            found.Add(Tuple.Create(score, ctName.Replace("ControlType.", ""), disp, cx, cy, (int)Math.Round(r.Width), (int)Math.Round(r.Height)));
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if (depth < maxDepth)
                    {
                        var child = walker.GetFirstChild(el);
                        int cc = 0;
                        while (child != null && cc < 60 && sw.ElapsedMilliseconds < maxMs)
                        {
                            q.Enqueue(Tuple.Create(child, depth + 1));
                            child = walker.GetNextSibling(child);
                            cc++;
                        }
                    }
                }
                catch { }
            }
        };

        var docEl = FindActiveDocument(root);
        if (docEl != null)
        {
            // Сначала ищем прямо на веб-странице (Document)
            scanFrom(docEl, 28, 2200, 1700);
        }
        if (found.Count == 0)
        {
            // Затем в самом окне (нативное меню, панель браузера, кнопки диалогов)
            scanFrom(root, 12, 800, 2200);
        }

        found.Sort((a, b) => b.Item1.CompareTo(a.Item1));
        var jsonItems = new List<string>();
        foreach (var m in found)
        {
            jsonItems.Add(string.Format(
                "{{\"score\":{0},\"type\":\"{1}\",\"text\":\"{2}\",\"cx\":{3},\"cy\":{4},\"w\":{5},\"h\":{6}}}",
                m.Item1, Esc(m.Item2), Esc(m.Item3), m.Item4, m.Item5, m.Item6, m.Item7
            ));
        }
        return "{\"ok\":true,\"matches\":[" + string.Join(",", jsonItems.ToArray()) + "]}";
    }

    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        try { SetProcessDPIAware(); } catch { }
        if (args.Length == 0)
        {
            Console.WriteLine("{\"ok\":false,\"error\":\"No command\"}");
            return 1;
        }
        string cmd = args[0].ToLowerInvariant();
        try
        {
            if (cmd == "watch_esc")
            {
                const int VK_ESCAPE = 0x1B;
                // Если Esc уже зажат на старте — ждём отпускания, чтобы не сработать ложно
                while ((GetAsyncKeyState(VK_ESCAPE) & 0x8000) != 0) Thread.Sleep(25);
                // Сбрасываем накопленный бит предыдущего нажатия
                GetAsyncKeyState(VK_ESCAPE);
                while (true)
                {
                    short st = GetAsyncKeyState(VK_ESCAPE);
                    if ((st & 0x8000) != 0 || (st & 0x0001) != 0)
                    {
                        Console.WriteLine("{\"ok\":true,\"esc\":true}");
                        Console.Out.Flush();
                        return 0;
                    }
                    Thread.Sleep(35);
                }
            }
            if (cmd == "list_windows")
            {
                var wins = CollectWindows();
                var parts = new List<string>();
                foreach (var w in wins) parts.Add(WinToJson(w));
                Console.WriteLine("{\"ok\":true,\"windows\":[" + string.Join(",", parts.ToArray()) + "]}");
                return 0;
            }
            if (cmd == "focus_window")
            {
                string q = args.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[1])) : "";
                IntPtr h = FindWindowByQuery(q);
                if (h == IntPtr.Zero)
                {
                    Console.WriteLine("{\"ok\":false,\"error\":\"Окно не найдено: " + Esc(q) + "\"}");
                    return 0;
                }
                bool wasHidden = !IsWindowVisible(h);
                ForceFocus(h);
                RECT r;
                GetWindowRect(h, out r);
                bool focused = (GetForegroundWindow() == h);
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                Console.WriteLine(string.Format(
                    "{{\"ok\":true,\"hwnd\":{0},\"title\":\"{1}\",\"process\":\"{2}\",\"focused\":{3},\"minimized\":{4},\"wasHidden\":{5},\"x\":{6},\"y\":{7},\"width\":{8},\"height\":{9}}}",
                    h.ToInt64(), Esc(GetWinTitle(h)), Esc(GetProcName(pid)),
                    focused ? "true" : "false", IsIconic(h) ? "true" : "false", wasHidden ? "true" : "false",
                    r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top
                ));
                return 0;
            }
            if (cmd == "focus_edit")
            {
                string q = args.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[1])) : "";
                IntPtr h = FindWindowByQuery(q);
                if (h == IntPtr.Zero)
                {
                    Console.WriteLine("{\"ok\":false,\"error\":\"Окно не найдено: " + Esc(q) + "\"}");
                    return 0;
                }
                Console.WriteLine(FocusWindowEditArea(h));
                return 0;
            }
            if (cmd == "insert_edit_text")
            {
                string q = args.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[1])) : "";
                string txt = args.Length > 2 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[2])) : "";
                IntPtr h = string.IsNullOrEmpty(q) ? GetForegroundWindow() : FindWindowByQuery(q);
                if (h == IntPtr.Zero)
                {
                    Console.WriteLine("{\"ok\":false,\"noEdit\":true,\"error\":\"Окно не найдено\"}");
                    return 0;
                }
                IntPtr ed = FindNativeEditChild(h);
                if (ed == IntPtr.Zero)
                {
                    Console.WriteLine("{\"ok\":false,\"noEdit\":true}");
                    return 0;
                }
                // EM_REPLACESEL (0x00C2) вставляет UTF-16 текст напрямую в Edit-контрол (мгновенно, без буфера и без зависимости от раскладки!)
                SendMessage(ed, 0x00C2, (IntPtr)1, txt);
                int charsInEdit = (int)SendMessage(ed, 0x000E, IntPtr.Zero, IntPtr.Zero); // WM_GETTEXTLENGTH
                Console.WriteLine(string.Format(
                    "{{\"ok\":true,\"hwnd\":{0},\"title\":\"{1}\",\"charsInEdit\":{2}}}",
                    h.ToInt64(), Esc(GetWinTitle(h)), charsInEdit
                ));
                return 0;
            }
            if (cmd == "ui_tree")
            {
                string q = args.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[1])) : "";
                IntPtr h = string.IsNullOrEmpty(q) ? GetForegroundWindow() : FindWindowByQuery(q);
                Console.WriteLine(CollectUiTree(h));
                return 0;
            }
            if (cmd == "find_ui")
            {
                string qWin = args.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[1])) : "";
                string qTxt = args.Length > 2 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[2])) : "";
                IntPtr h = string.IsNullOrEmpty(qWin) ? GetForegroundWindow() : FindWindowByQuery(qWin);
                Console.WriteLine(FindUiElements(h, qTxt));
                return 0;
            }
            if (cmd == "capture_raw")
            {
                string outPath = args.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[1])) : "";
                int rx = args.Length > 2 ? int.Parse(args[2]) : 0;
                int ry = args.Length > 3 ? int.Parse(args[3]) : 0;
                int rw = args.Length > 4 ? int.Parse(args[4]) : GetSystemMetrics(0);
                int rh = args.Length > 5 ? int.Parse(args[5]) : GetSystemMetrics(1);
                if (rw <= 0) rw = 1920;
                if (rh <= 0) rh = 1080;
                IntPtr hdcScreen = GetDC(IntPtr.Zero);
                IntPtr hdcMem = CreateCompatibleDC(hdcScreen);
                IntPtr hBmp = CreateCompatibleBitmap(hdcScreen, rw, rh);
                IntPtr hOld = SelectObject(hdcMem, hBmp);
                BitBlt(hdcMem, 0, 0, rw, rh, hdcScreen, rx, ry, 0x00CC0020);
                SelectObject(hdcMem, hOld);
                using (Bitmap rawBmp = Image.FromHbitmap(hBmp))
                {
                    DeleteObject(hBmp);
                    DeleteDC(hdcMem);
                    ReleaseDC(IntPtr.Zero, hdcScreen);
                    rawBmp.Save(outPath, ImageFormat.Png);
                }
                Console.WriteLine(string.Format("{{\"ok\":true,\"x\":{0},\"y\":{1},\"w\":{2},\"h\":{3}}}", rx, ry, rw, rh));
                return 0;
            }
            if (cmd == "mouse_click")
            {
                int x = int.Parse(args[1]);
                int y = int.Parse(args[2]);
                string btn = args.Length > 3 ? args[3] : "left";
                int moveMs = args.Length > 4 ? int.Parse(args[4]) : 0;
                DoClick(x, y, btn, moveMs);
                Console.WriteLine(string.Format("{{\"ok\":true,\"x\":{0},\"y\":{1},\"button\":\"{2}\"}}", x, y, Esc(btn)));
                return 0;
            }
            if (cmd == "mouse_move")
            {
                int x = int.Parse(args[1]);
                int y = int.Parse(args[2]);
                int moveMs = args.Length > 3 ? int.Parse(args[3]) : 0;
                MoveCursorSmooth(x, y, moveMs);
                Console.WriteLine(string.Format("{{\"ok\":true,\"x\":{0},\"y\":{1}}}", x, y));
                return 0;
            }
            if (cmd == "mouse_scroll")
            {
                int x = int.Parse(args[1]);
                int y = int.Parse(args[2]);
                int delta = int.Parse(args[3]);
                int moveMs = args.Length > 4 ? int.Parse(args[4]) : 0;
                MoveCursorSmooth(x, y, moveMs);
                SendMouseFlags(MOUSEEVENTF_WHEEL, unchecked((uint)delta));
                Console.WriteLine("{\"ok\":true}");
                return 0;
            }
            if (cmd == "type_text")
            {
                string txt = args.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[1])) : "";
                bool enter = args.Length > 2 && args[2] == "1";
                TypeUnicodeText(txt);
                if (enter)
                {
                    Thread.Sleep(35);
                    SendKeyVk(0x0D, false);
                    Thread.Sleep(15);
                    SendKeyVk(0x0D, true);
                }
                Console.WriteLine("{\"ok\":true,\"len\":" + txt.Length + "}");
                return 0;
            }
            if (cmd == "hotkey")
            {
                string combo = args.Length > 1 ? args[1] : "";
                bool ok = DoHotkey(combo);
                Console.WriteLine(ok ? "{\"ok\":true,\"combo\":\"" + Esc(combo) + "\"}" : "{\"ok\":false,\"error\":\"Неизвестная комбинация: " + Esc(combo) + "\"}");
                return 0;
            }
            if (cmd == "capture_grid")
            {
                string outPath = args.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[1])) : "";
                int rx = args.Length > 2 ? int.Parse(args[2]) : 0;
                int ry = args.Length > 3 ? int.Parse(args[3]) : 0;
                int rw = args.Length > 4 ? int.Parse(args[4]) : GetSystemMetrics(0);
                int rh = args.Length > 5 ? int.Parse(args[5]) : GetSystemMetrics(1);
                if (rw <= 0) rw = 1920;
                if (rh <= 0) rh = 1080;
                bool drawGrid = !(args.Length > 6 && args[6] == "0");

                IntPtr hdcScreen = GetDC(IntPtr.Zero);
                IntPtr hdcMem = CreateCompatibleDC(hdcScreen);
                IntPtr hBmp = CreateCompatibleBitmap(hdcScreen, rw, rh);
                IntPtr hOld = SelectObject(hdcMem, hBmp);
                BitBlt(hdcMem, 0, 0, rw, rh, hdcScreen, rx, ry, 0x00CC0020);
                SelectObject(hdcMem, hOld);
                using (Bitmap rawBmp = Image.FromHbitmap(hBmp))
                {
                    DeleteObject(hBmp);
                    DeleteDC(hdcMem);
                    ReleaseDC(IntPtr.Zero, hdcScreen);

                    int maxW = 1280;
                    double scale = rw > maxW ? (double)maxW / rw : (rw < 760 ? Math.Min(2.0, 1100.0 / Math.Max(1, rw)) : 1.0);
                    int tw = Math.Max(1, (int)Math.Round(rw * scale));
                    int th = Math.Max(1, (int)Math.Round(rh * scale));

                    using (Bitmap dst = new Bitmap(tw, th, PixelFormat.Format24bppRgb))
                    using (Graphics g = Graphics.FromImage(dst))
                    {
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.DrawImage(rawBmp, 0, 0, tw, th);

                        if (drawGrid)
                        {
                            int step = rw <= 520 ? 25 : (rw <= 1050 ? 50 : 100);
                            int majorMod = step * 2;
                            int startX = ((int)Math.Ceiling((double)rx / step)) * step;
                            int startY = ((int)Math.Ceiling((double)ry / step)) * step;
                            using (Pen gridPen = new Pen(Color.FromArgb(72, 0, 210, 255), 1f))
                            using (Pen majorPen = new Pen(Color.FromArgb(120, 0, 225, 255), 1.2f))
                            using (Font lblFont = new Font("Consolas", 8.5f, FontStyle.Bold))
                            using (SolidBrush bgBr = new SolidBrush(Color.FromArgb(190, 10, 14, 24)))
                            using (SolidBrush fgBr = new SolidBrush(Color.FromArgb(245, 125, 240, 255)))
                            {
                                for (int gx = startX; gx < rx + rw; gx += step)
                                {
                                    float px = (float)((gx - rx) * scale);
                                    bool isMajor = (gx % majorMod == 0);
                                    g.DrawLine(isMajor ? majorPen : gridPen, px, 0, px, th);
                                    string lbl = gx.ToString();
                                    SizeF sz = g.MeasureString(lbl, lblFont);
                                    g.FillRectangle(bgBr, px + 1, 1, sz.Width + 1, sz.Height);
                                    g.DrawString(lbl, lblFont, fgBr, px + 2, 1);
                                }
                                for (int gy = startY; gy < ry + rh; gy += step)
                                {
                                    float py = (float)((gy - ry) * scale);
                                    bool isMajor = (gy % majorMod == 0);
                                    g.DrawLine(isMajor ? majorPen : gridPen, 0, py, tw, py);
                                    string lbl = gy.ToString();
                                    SizeF sz = g.MeasureString(lbl, lblFont);
                                    g.FillRectangle(bgBr, 1, py + 1, sz.Width + 1, sz.Height);
                                    g.DrawString(lbl, lblFont, fgBr, 2, py + 1);
                                }
                            }
                            // Рисуем яркий красный прицел ⊕ в текущей позиции курсора, чтобы ИИ точно видел, куда попал последний клик!
                            POINT curPt;
                            if (GetCursorPos(out curPt) && curPt.X >= rx && curPt.X < rx + rw && curPt.Y >= ry && curPt.Y < ry + rh)
                            {
                                float cpx = (float)((curPt.X - rx) * scale);
                                float cpy = (float)((curPt.Y - ry) * scale);
                                using (Pen ringOut = new Pen(Color.FromArgb(230, 0, 0, 0), 4f))
                                using (Pen ringIn = new Pen(Color.FromArgb(255, 255, 30, 60), 2.2f))
                                using (Font curFont = new Font("Consolas", 9f, FontStyle.Bold))
                                using (SolidBrush cBg = new SolidBrush(Color.FromArgb(215, 200, 16, 46)))
                                using (SolidBrush cFg = new SolidBrush(Color.White))
                                {
                                    g.DrawEllipse(ringOut, cpx - 10, cpy - 10, 20, 20);
                                    g.DrawEllipse(ringIn, cpx - 10, cpy - 10, 20, 20);
                                    g.DrawLine(ringIn, cpx - 16, cpy, cpx + 16, cpy);
                                    g.DrawLine(ringIn, cpx, cpy - 16, cpx, cpy + 16);
                                    string cLbl = string.Format("({0},{1})", curPt.X, curPt.Y);
                                    SizeF csz = g.MeasureString(cLbl, curFont);
                                    float lx = Math.Min(tw - csz.Width - 4, Math.Max(4, cpx + 12));
                                    float ly = Math.Min(th - csz.Height - 4, Math.Max(4, cpy - csz.Height - 6));
                                    g.FillRectangle(cBg, lx, ly, csz.Width + 2, csz.Height);
                                    g.DrawString(cLbl, curFont, cFg, lx + 1, ly);
                                }
                            }
                        }

                        ImageCodecInfo jpgEnc = null;
                        foreach (var c in ImageCodecInfo.GetImageEncoders())
                        {
                            if (c.MimeType == "image/jpeg") { jpgEnc = c; break; }
                        }
                        if (jpgEnc != null)
                        {
                            using (var ep = new EncoderParameters(1))
                            {
                                ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 76L);
                                dst.Save(outPath, jpgEnc, ep);
                            }
                        }
                        else
                        {
                            dst.Save(outPath, ImageFormat.Jpeg);
                        }
                    }
                }
                Console.WriteLine(string.Format("{{\"ok\":true,\"x\":{0},\"y\":{1},\"w\":{2},\"h\":{3}}}", rx, ry, rw, rh));
                return 0;
            }
            Console.WriteLine("{\"ok\":false,\"error\":\"Unknown command: " + Esc(cmd) + "\"}");
            return 1;
        }
        catch (Exception ex)
        {
            Console.WriteLine("{\"ok\":false,\"error\":\"" + Esc(ex.Message) + "\"}");
            return 1;
        }
    }
}
