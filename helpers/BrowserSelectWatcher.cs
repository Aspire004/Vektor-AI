using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

// Лёгкий нативный наблюдатель выделения текста мышкой ТОЛЬКО в браузерах (WH_MOUSE_LL, ~0% CPU в покое)
// 1) При выделении текста курсором I-beam (drag или dblclick) в браузере шлёт {"type":"select",...}
// 2) При клике/скролле вне окон родительского приложения шлёт {"type":"dismiss"} для мгновенного закрытия всплывающего меню
public class BrowserSelectWatcher {
    private const int WH_MOUSE_LL = 14;
    private const int WM_LBUTTONDOWN = 0x0201;
    private const int WM_LBUTTONUP = 0x0202;
    private const int WM_RBUTTONDOWN = 0x0204;
    private const int WM_MOUSEWHEEL = 0x020A;
    private const uint GA_ROOT = 2;
    private const int VK_CONTROL = 0x11;
    private const int VK_MENU = 0x12;
    private const int IDC_IBEAM = 32513;

    private static readonly HashSet<string> BrowserProcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "chrome", "msedge", "browser", "firefox", "opera", "opera_gx",
        "brave", "vivaldi", "waterfox", "zen", "arc", "cent",
        "thorium", "chromium", "librewolf", "floorp", "yabrowser",
        "whale", "maxthon", "comet", "dragon", "iron", "slimjet"
    };

    private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);
    private static LowLevelMouseProc _proc = HookCallback;
    private static IntPtr _hookID = IntPtr.Zero;
    private static IntPtr _ibeamCursor = IntPtr.Zero;
    private static uint _dblClickTime = 500;
    private static int _parentPid = 0;

    private static bool _downValid = false;
    private static int _downX = 0;
    private static int _downY = 0;
    private static int _downTick = 0;
    private static bool _downIsIbeam = false;

    private static int _lastUpX = -9999;
    private static int _lastUpY = -9999;
    private static int _lastUpTick = 0;
    private static int _lastEmitTick = 0;
    private static int _lastDismissTick = 0;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT {
        public int x;
        public int y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSLLHOOKSTRUCT {
        public POINT pt;
        public uint mouseData;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CURSORINFO {
        public int cbSize;
        public int flags;
        public IntPtr hCursor;
        public POINT ptScreenPos;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG {
        public IntPtr hwnd;
        public uint message;
        public UIntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
    }

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT pt);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    private static extern bool GetCursorInfo(ref CURSORINFO pci);

    [DllImport("user32.dll")]
    private static extern IntPtr LoadCursor(IntPtr hInstance, int lpCursorName);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll")]
    private static extern uint GetDoubleClickTime();

    [DllImport("user32.dll")]
    private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);

    private static bool IsCursorIbeam() {
        try {
            CURSORINFO ci = new CURSORINFO();
            ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
            if (GetCursorInfo(ref ci) && ci.flags != 0) {
                return ci.hCursor == _ibeamCursor;
            }
        } catch { }
        return false;
    }

    private static uint GetPidAtPoint(POINT pt, out IntPtr rootHwnd) {
        rootHwnd = IntPtr.Zero;
        try {
            IntPtr h = WindowFromPoint(pt);
            if (h == IntPtr.Zero) h = GetForegroundWindow();
            if (h == IntPtr.Zero) return 0;
            IntPtr root = GetAncestor(h, GA_ROOT);
            if (root == IntPtr.Zero) root = h;
            rootHwnd = root;
            uint pid;
            GetWindowThreadProcessId(root, out pid);
            return pid;
        } catch {
            return 0;
        }
    }

    private static bool TryGetBrowserAt(POINT pt, out IntPtr rootHwnd, out string procName, out RECT winRect) {
        rootHwnd = IntPtr.Zero;
        procName = "";
        winRect = new RECT();
        try {
            uint pid = GetPidAtPoint(pt, out rootHwnd);
            if (pid == 0 || (_parentPid > 0 && (int)pid == _parentPid)) return false;

            using (Process p = Process.GetProcessById((int)pid)) {
                string name = (p.ProcessName ?? "").Trim();
                if (!BrowserProcs.Contains(name)) return false;
                if (!GetWindowRect(rootHwnd, out winRect)) return false;
                procName = name.ToLowerInvariant();
                return true;
            }
        } catch {
            return false;
        }
    }

    private static void EmitDismissIfOutsideApp(POINT pt) {
        int now = Environment.TickCount;
        if (unchecked(now - _lastDismissTick) < 60) return;
        IntPtr root;
        uint pid = GetPidAtPoint(pt, out root);
        if (_parentPid > 0 && (int)pid == _parentPid) return;
        _lastDismissTick = now;
        Console.WriteLine("{\"type\":\"dismiss\"}");
        Console.Out.Flush();
    }

    private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
        if (nCode >= 0) {
            int msg = wParam.ToInt32();
            if (msg == WM_RBUTTONDOWN || msg == WM_MOUSEWHEEL) {
                MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                EmitDismissIfOutsideApp(info.pt);
            } else if (msg == WM_LBUTTONDOWN) {
                MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                EmitDismissIfOutsideApp(info.pt);
                _downValid = false;
                if ((GetAsyncKeyState(VK_CONTROL) & 0x8000) == 0 && (GetAsyncKeyState(VK_MENU) & 0x8000) == 0) {
                    IntPtr root;
                    string proc;
                    RECT wr;
                    if (TryGetBrowserAt(info.pt, out root, out proc, out wr)) {
                        bool inChromeTop = (info.pt.y - wr.Top) < 88;
                        bool inScrollbar = (wr.Right - info.pt.x) < 20;
                        if (!inChromeTop && !inScrollbar) {
                            _downValid = true;
                            _downX = info.pt.x;
                            _downY = info.pt.y;
                            _downTick = Environment.TickCount;
                            _downIsIbeam = IsCursorIbeam();
                        }
                    }
                }
            } else if (msg == WM_LBUTTONUP && _downValid) {
                MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                _downValid = false;

                if ((GetAsyncKeyState(VK_CONTROL) & 0x8000) == 0 && (GetAsyncKeyState(VK_MENU) & 0x8000) == 0) {
                    int now = Environment.TickCount;
                    int dx = info.pt.x - _downX;
                    int dy = info.pt.y - _downY;
                    double dist = Math.Sqrt((double)dx * dx + (double)dy * dy);
                    int dur = unchecked(now - _downTick);
                    bool upIsIbeam = IsCursorIbeam();

                    bool isDrag = dist >= 10.0 && dur >= 0 && dur <= 25000 && (_downIsIbeam || upIsIbeam || dist >= 18.0);
                    int sinceLastUp = unchecked(now - _lastUpTick);
                    int ldx = info.pt.x - _lastUpX;
                    int ldy = info.pt.y - _lastUpY;
                    double ldist = Math.Sqrt((double)ldx * ldx + (double)ldy * ldy);
                    bool isDbl = dist <= 6.0 && sinceLastUp >= 25 && sinceLastUp <= (int)_dblClickTime && ldist <= 6.0 && (_downIsIbeam || upIsIbeam);

                    _lastUpX = info.pt.x;
                    _lastUpY = info.pt.y;
                    _lastUpTick = now;

                    if ((isDrag || isDbl) && unchecked(now - _lastEmitTick) >= 220) {
                        IntPtr root;
                        string proc;
                        RECT wr;
                        if (TryGetBrowserAt(info.pt, out root, out proc, out wr)) {
                            _lastEmitTick = now;
                            string hwndStr = root.ToInt64().ToString();
                            string safeProc = proc.Replace("\"", "").Replace("\\", "");
                            Console.WriteLine("{\"type\":\"select\",\"hwnd\":\"" + hwndStr + "\",\"proc\":\"" + safeProc + "\",\"isDbl\":" + (isDbl ? "true" : "false") + "}");
                            Console.Out.Flush();
                        }
                    }
                }
            }
        }
        return CallNextHookEx(_hookID, nCode, wParam, lParam);
    }

    public static void Main(string[] args) {
        try { SetProcessDPIAware(); } catch { }
        _ibeamCursor = LoadCursor(IntPtr.Zero, IDC_IBEAM);
        uint dt = GetDoubleClickTime();
        if (dt >= 150 && dt <= 1200) _dblClickTime = dt;

        if (args != null) {
            for (int i = 0; i < args.Length - 1; i++) {
                if (string.Equals(args[i], "--parent-pid", StringComparison.OrdinalIgnoreCase)) {
                    int.TryParse(args[i + 1], out _parentPid);
                }
            }
        }

        if (_parentPid > 0) {
            Thread watchdog = new Thread(() => {
                while (true) {
                    Thread.Sleep(4000);
                    try {
                        Process p = Process.GetProcessById(_parentPid);
                        if (p == null || p.HasExited) Environment.Exit(0);
                    } catch {
                        Environment.Exit(0);
                    }
                }
            });
            watchdog.IsBackground = true;
            watchdog.Start();
        }

        using (Process curProcess = Process.GetCurrentProcess())
        using (ProcessModule curModule = curProcess.MainModule) {
            _hookID = SetWindowsHookEx(WH_MOUSE_LL, _proc, GetModuleHandle(curModule.ModuleName), 0);
        }
        if (_hookID == IntPtr.Zero) return;

        Console.WriteLine("{\"type\":\"ready\"}");
        Console.Out.Flush();

        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) {
            TranslateMessage(ref msg);
            DispatchMessage(ref msg);
        }

        UnhookWindowsHookEx(_hookID);
    }
}
