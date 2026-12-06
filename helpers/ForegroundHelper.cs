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
    const ushort VK_F8 = 0x77;
    const ushort VK_CONTROL = 0x11;
    const ushort VK_V = 0x56;
    const int SW_RESTORE = 9;

    static void FocusSafely(IntPtr ptr) {
        if (ptr == IntPtr.Zero) return;
        if (IsIconic(ptr)) {
            ShowWindow(ptr, SW_RESTORE);
        }
        SetForegroundWindow(ptr);
    }

    public static void Main(string[] args) {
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
                FocusSafely(new IntPtr(h));
                Thread.Sleep(85);
            }
            ushort scanCtrl = (ushort)MapVirtualKey(VK_CONTROL, 0);
            ushort scanV = (ushort)MapVirtualKey(VK_V, 0);
            INPUT[] inputs = new INPUT[4];
            inputs[0].type = INPUT_KEYBOARD;
            inputs[0].u.ki.wVk = VK_CONTROL;
            inputs[0].u.ki.wScan = scanCtrl;
            inputs[0].u.ki.dwFlags = 0;

            inputs[1].type = INPUT_KEYBOARD;
            inputs[1].u.ki.wVk = VK_V;
            inputs[1].u.ki.wScan = scanV;
            inputs[1].u.ki.dwFlags = 0;

            inputs[2].type = INPUT_KEYBOARD;
            inputs[2].u.ki.wVk = VK_V;
            inputs[2].u.ki.wScan = scanV;
            inputs[2].u.ki.dwFlags = KEYEVENTF_KEYUP;

            inputs[3].type = INPUT_KEYBOARD;
            inputs[3].u.ki.wVk = VK_CONTROL;
            inputs[3].u.ki.wScan = scanCtrl;
            inputs[3].u.ki.dwFlags = KEYEVENTF_KEYUP;

            SendInput(4, inputs, Marshal.SizeOf(typeof(INPUT)));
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
        }
    }
}
