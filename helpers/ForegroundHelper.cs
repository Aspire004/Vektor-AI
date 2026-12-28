using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

// Помощник для определения активного окна Windows и безопасного возврата фокуса в браузер.
public class ForegroundHelper {
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    static extern uint MapVirtualKey(uint uCode, uint uMapType);

    [DllImport("user32.dll")]
    static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
    static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
    static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll", SetLastError = true)]
    static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool SetWindowTextW(IntPtr hWnd, string lpString);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowTextW(IntPtr hWnd, System.Text.StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll", SetLastError = true)]
    static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll", SetLastError = true)]
    static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll", SetLastError = true)]
    static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);

    [DllImport("user32.dll", SetLastError = true)]
    static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    [StructLayout(LayoutKind.Sequential)]
    struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct POINT {
        public int X;
        public int Y;
    }

    static void EnablePerMonitorDpiAwareness() {
        try {
            // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (IntPtr)(-4)
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        } catch {}
        try { SetProcessDPIAware(); } catch {}
    }

    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    const uint WM_CLOSE = 0x0010;
    const uint WM_CANCELMODE = 0x001F;
    const uint MN_CANCELMENUS = 0x01E6;

    const int GWL_STYLE = -16;
    const int GWL_EXSTYLE = -20;
    const long WS_POPUP = 0x80000000L;
    const long WS_CAPTION = 0x00C00000L;
    const long WS_THICKFRAME = 0x00040000L;
    const long WS_BORDER = 0x00800000L;
    const long WS_DLGFRAME = 0x00400000L;
    const long WS_SYSMENU = 0x00080000L;
    const long WS_MINIMIZEBOX = 0x00020000L;
    const long WS_MAXIMIZEBOX = 0x00010000L;
    const long WS_EX_DLGMODALFRAME = 0x00000001L;
    const long WS_EX_WINDOWEDGE = 0x00000100L;
    const long WS_EX_CLIENTEDGE = 0x00000200L;
    const long WS_EX_STATICEDGE = 0x00020000L;
    const uint SWP_NOSIZE = 0x0001;
    const uint SWP_NOMOVE = 0x0002;
    const uint SWP_NOZORDER = 0x0004;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint SWP_FRAMECHANGED = 0x0020;

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT {
        public uint type;
        public InputUnion u;
    }

    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT {
        public int dx, dy;
        public uint mouseData, dwFlags, time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    const uint INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_UNICODE = 0x0004;
    const ushort VK_F8 = 0x77;
    const ushort VK_LCONTROL = 0xA2;
    const ushort VK_CONTROL = 0x11;
    const ushort VK_V = 0x56;
    const ushort VK_RETURN = 0x0D;
    const int VK_ESCAPE = 0x1B;
    const int SW_RESTORE = 9;

    static void SendKey(ushort vk, ushort scan, uint flags) {
        INPUT[] inp = new INPUT[1];
        inp[0].type = INPUT_KEYBOARD;
        inp[0].u.ki.wVk = vk;
        inp[0].u.ki.wScan = scan;
        inp[0].u.ki.dwFlags = flags;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    static void FocusSafely(IntPtr ptr) {
        if (ptr == IntPtr.Zero) return;
        if (GetForegroundWindow() == ptr && !IsIconic(ptr)) return;
        if (IsIconic(ptr)) {
            ShowWindow(ptr, SW_RESTORE);
        }
        SetForegroundWindow(ptr);
    }

    public static void Main(string[] args) {
        EnablePerMonitorDpiAwareness();
        if (args.Length == 0 || args[0] == "--get") {
            IntPtr hwnd = GetForegroundWindow();
            uint pid = 0;
            GetWindowThreadProcessId(hwnd, out pid);
            string procName = "";
            if (pid > 0) {
                try { procName = Process.GetProcessById((int)pid).ProcessName; } catch {}
            }
            Console.WriteLine(hwnd.ToInt64().ToString() + "|" + procName);
            return;
        }

        if (args[0] == "--get-full") {
            try { Console.OutputEncoding = System.Text.Encoding.UTF8; } catch {}
            IntPtr hwnd = GetForegroundWindow();
            uint pid = 0;
            GetWindowThreadProcessId(hwnd, out pid);
            string procName = "";
            if (pid > 0) {
                try { procName = Process.GetProcessById((int)pid).ProcessName; } catch {}
            }
            string title = "";
            if (hwnd != IntPtr.Zero) {
                var sbTitle = new System.Text.StringBuilder(512);
                int len = GetWindowTextW(hwnd, sbTitle, sbTitle.Capacity);
                if (len > 0) title = sbTitle.ToString(0, len);
            }
            title = title.Replace("|", "/").Replace("\r", " ").Replace("\n", " ").Trim();
            procName = procName.Replace("|", "/").Replace("\r", " ").Replace("\n", " ").Trim();
            RECT rc;
            rc.Left = 0; rc.Top = 0; rc.Right = 0; rc.Bottom = 0;
            RECT clientScreen;
            clientScreen.Left = 0; clientScreen.Top = 0; clientScreen.Right = 0; clientScreen.Bottom = 0;
            bool visible = false;
            if (hwnd != IntPtr.Zero) {
                visible = IsWindowVisible(hwnd) && !IsIconic(hwnd);
                GetWindowRect(hwnd, out rc);
                RECT cr;
                if (GetClientRect(hwnd, out cr) && cr.Right > cr.Left && cr.Bottom > cr.Top) {
                    POINT pt;
                    pt.X = cr.Left;
                    pt.Y = cr.Top;
                    if (ClientToScreen(hwnd, ref pt)) {
                        clientScreen.Left = pt.X;
                        clientScreen.Top = pt.Y;
                        clientScreen.Right = pt.X + (cr.Right - cr.Left);
                        clientScreen.Bottom = pt.Y + (cr.Bottom - cr.Top);
                    } else {
                        clientScreen = rc;
                    }
                } else {
                    clientScreen = rc;
                }
            }
            Console.WriteLine(
                hwnd.ToInt64().ToString() + "|" +
                procName + "|" +
                title + "|" +
                rc.Left + "," + rc.Top + "," + rc.Right + "," + rc.Bottom + "|" +
                clientScreen.Left + "," + clientScreen.Top + "," + clientScreen.Right + "," + clientScreen.Bottom + "|" +
                (visible ? "1" : "0")
            );
            return;
        }

        if (args[0] == "--focus" && args.Length >= 2) {
            long h;
            if (long.TryParse(args[1], out h) && h != 0) {
                FocusSafely(new IntPtr(h));
            }
            return;
        }

        if (args[0] == "--strip-frame" && args.Length >= 2) {
            long h;
            if (long.TryParse(args[1], out h) && h != 0) {
                IntPtr ptr = new IntPtr(h);
                long style = GetWindowLongPtr64(ptr, GWL_STYLE).ToInt64();
                long cleaned = (style & ~(WS_CAPTION | WS_THICKFRAME | WS_BORDER | WS_DLGFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX)) | WS_POPUP;
                long ex = GetWindowLongPtr64(ptr, GWL_EXSTYLE).ToInt64();
                long cleanedEx = ex & ~(WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_STATICEDGE);
                bool changed = false;
                if (cleaned != style) {
                    SetWindowLongPtr64(ptr, GWL_STYLE, new IntPtr(cleaned));
                    changed = true;
                }
                if (cleanedEx != ex) {
                    SetWindowLongPtr64(ptr, GWL_EXSTYLE, new IntPtr(cleanedEx));
                    changed = true;
                }
                if (changed) {
                    SetWindowPos(ptr, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
                }
            }
            return;
        }

        if (args[0] == "--dismiss-taskbar-menu") {
            long targetH = 0;
            if (args.Length >= 2) long.TryParse(args[1], out targetH);
            IntPtr targetPtr = targetH != 0 ? new IntPtr(targetH) : IntPtr.Zero;
            IntPtr trayWnd = FindWindow("Shell_TrayWnd", null);
            IntPtr secTrayWnd = FindWindow("Shell_SecondaryTrayWnd", null);
            uint trayPid = 0;
            if (trayWnd != IntPtr.Zero) GetWindowThreadProcessId(trayWnd, out trayPid);

            for (int i = 0; i < 12; i++) {
                bool foundExplorerMenu = false;
                EnumWindows((hWnd, lParam) => {
                    if (!IsWindowVisible(hWnd)) return true;
                    var sb = new System.Text.StringBuilder(64);
                    GetClassName(hWnd, sb, sb.Capacity);
                    string cls = sb.ToString();
                    if (cls == "#32768") {
                        uint pid = 0;
                        GetWindowThreadProcessId(hWnd, out pid);
                        if (trayPid == 0 || pid == trayPid) {
                            foundExplorerMenu = true;
                            PostMessage(hWnd, MN_CANCELMENUS, IntPtr.Zero, IntPtr.Zero);
                            PostMessage(hWnd, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                            PostMessage(hWnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                            if (trayWnd != IntPtr.Zero) PostMessage(trayWnd, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                            if (secTrayWnd != IntPtr.Zero) PostMessage(secTrayWnd, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                        }
                    }
                    return true;
                }, IntPtr.Zero);

                if (foundExplorerMenu && targetPtr != IntPtr.Zero) {
                    Thread.Sleep(12);
                    FocusSafely(targetPtr);
                }
                if (i < 11) Thread.Sleep(16);
            }
            if (targetPtr != IntPtr.Zero && IsWindowVisible(targetPtr)) {
                FocusSafely(targetPtr);
            }
            return;
        }

        if (args[0] == "--paste" && args.Length >= 2) {
            long h;
            if (long.TryParse(args[1], out h) && h != 0) {
                IntPtr ptr = new IntPtr(h);
                if (GetForegroundWindow() != ptr) {
                    FocusSafely(ptr);
                    Thread.Sleep(90);
                }
            }
            // Раздельные нажатия VK_LCONTROL + VK_V с реальными паузами — чтобы игровые циклы (DirectInput/RawInput/60fps) успели считать комбинацию!
            ushort scanCtrl = (ushort)MapVirtualKey(VK_LCONTROL, 0);
            ushort scanV = (ushort)MapVirtualKey(VK_V, 0);
            SendKey(VK_LCONTROL, scanCtrl, 0);
            Thread.Sleep(28);
            SendKey(VK_V, scanV, 0);
            Thread.Sleep(36);
            SendKey(VK_V, scanV, KEYEVENTF_KEYUP);
            Thread.Sleep(20);
            SendKey(VK_LCONTROL, scanCtrl, KEYEVENTF_KEYUP);
            return;
        }

        if (args[0] == "--type" && args.Length >= 3) {
            long h;
            if (long.TryParse(args[1], out h) && h != 0) {
                IntPtr ptr = new IntPtr(h);
                if (GetForegroundWindow() != ptr) {
                    FocusSafely(ptr);
                    Thread.Sleep(90);
                }
            }
            string txt = "";
            try { txt = System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(args[2])); } catch {}
            foreach (char ch in txt) {
                if (ch == '\r') continue;
                if (ch == '\n') {
                    ushort scanRet = (ushort)MapVirtualKey(VK_RETURN, 0);
                    SendKey(VK_RETURN, scanRet, 0);
                    Thread.Sleep(16);
                    SendKey(VK_RETURN, scanRet, KEYEVENTF_KEYUP);
                    Thread.Sleep(12);
                    continue;
                }
                SendKey(0, (ushort)ch, KEYEVENTF_UNICODE);
                Thread.Sleep(4);
                SendKey(0, (ushort)ch, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
                Thread.Sleep(6);
            }
            return;
        }

        if (args[0] == "--send-f8" && args.Length >= 2) {
            long h;
            if (long.TryParse(args[1], out h) && h != 0) {
                FocusSafely(new IntPtr(h));
                Thread.Sleep(70);
            }
            ushort scan = (ushort)MapVirtualKey(VK_F8, 0);
            INPUT[] inputs = new INPUT[2];
            inputs[0].type = INPUT_KEYBOARD;
            inputs[0].u.ki.wVk = VK_F8;
            inputs[0].u.ki.wScan = scan;
            inputs[0].u.ki.dwFlags = 0;

            inputs[1].type = INPUT_KEYBOARD;
            inputs[1].u.ki.wVk = VK_F8;
            inputs[1].u.ki.wScan = scan;
            inputs[1].u.ki.dwFlags = KEYEVENTF_KEYUP;

            SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
            return;
        }

        if (args[0] == "--watch-esc") {
            // Ждём отпускания Esc, если он вдруг был зажат при старте (до 200 мс)
            int waited = 0;
            while (((GetAsyncKeyState(VK_ESCAPE) & 0x8000) != 0) && waited < 200) {
                Thread.Sleep(15);
                waited += 15;
            }
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 90000) {
                if ((GetAsyncKeyState(VK_ESCAPE) & 0x8000) != 0) {
                    Console.WriteLine("ESC");
                    return;
                }
                Thread.Sleep(20);
            }
            Console.WriteLine("TIMEOUT");
            return;
        }

        if (args[0] == "--enter" && args.Length >= 2) {
            long h;
            if (long.TryParse(args[1], out h) && h != 0) {
                IntPtr ptr = new IntPtr(h);
                if (GetForegroundWindow() != ptr) {
                    FocusSafely(ptr);
                    Thread.Sleep(70);
                }
            }
            ushort scanEnter = (ushort)MapVirtualKey(VK_RETURN, 0);
            SendKey(VK_RETURN, scanEnter, 0);
            Thread.Sleep(35);
            SendKey(VK_RETURN, scanEnter, KEYEVENTF_KEYUP);
            Console.WriteLine("SENT");
            return;
        }

        if (args[0] == "--watch-send" && args.Length >= 3) {
            long h = 0;
            long.TryParse(args[1], out h);
            IntPtr ptr = h != 0 ? new IntPtr(h) : IntPtr.Zero;
            int delayMs = 3000;
            if (int.TryParse(args[2], out delayMs)) {
                if (delayMs < 500) delayMs = 500;
                if (delayMs > 15000) delayMs = 15000;
            } else {
                delayMs = 3000;
            }

            bool escWasDown = (GetAsyncKeyState(VK_ESCAPE) & 0x8000) != 0;
            bool enterWasDown = (GetAsyncKeyState(VK_RETURN) & 0x8000) != 0;
            var sw = Stopwatch.StartNew();

            while (sw.ElapsedMilliseconds < delayMs) {
                bool escNow = (GetAsyncKeyState(VK_ESCAPE) & 0x8000) != 0;
                bool enterNow = (GetAsyncKeyState(VK_RETURN) & 0x8000) != 0;
                if (!escWasDown && escNow) {
                    Console.WriteLine("ESC");
                    return;
                }
                if (!enterWasDown && enterNow) {
                    Console.WriteLine("ENTER");
                    return;
                }
                escWasDown = escNow;
                enterWasDown = enterNow;

                if (ptr != IntPtr.Zero && GetForegroundWindow() != ptr) {
                    Console.WriteLine("BLUR");
                    return;
                }
                Thread.Sleep(20);
            }

            if (ptr != IntPtr.Zero && GetForegroundWindow() != ptr) {
                Console.WriteLine("BLUR");
                return;
            }

            ushort scanEnter = (ushort)MapVirtualKey(VK_RETURN, 0);
            SendKey(VK_RETURN, scanEnter, 0);
            Thread.Sleep(35);
            SendKey(VK_RETURN, scanEnter, KEYEVENTF_KEYUP);
            Console.WriteLine("SENT");
            return;
        }
    }
}
