using System;
using System.Runtime.InteropServices;
using System.Threading;

// Мгновенно отправляет Ctrl+C в активное окно Windows (нужно, чтобы подхватить выделенный текст по хоткею или выделению в браузере)
// С аргументом --check проверяет GetClipboardSequenceNumber() и печатает CHANGED / UNCHANGED
public class CopyTrigger {
    [DllImport("user32.dll")]
    static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    static extern uint GetClipboardSequenceNumber();

    const byte VK_CONTROL = 0x11;
    const byte VK_SHIFT = 0x10;
    const byte VK_MENU = 0x12; // Alt
    const byte VK_C = 0x43;
    const uint KEYEVENTF_KEYUP = 0x0002;

    public static void Main(string[] args) {
        bool checkMode = false;
        if (args != null) {
            for (int i = 0; i < args.Length; i++) {
                if (string.Equals(args[i], "--check", StringComparison.OrdinalIgnoreCase)) {
                    checkMode = true;
                }
            }
        }

        uint seqBefore = checkMode ? GetClipboardSequenceNumber() : 0;

        // Отпускаем возможные модификаторы, затем чисто жмём Ctrl+C
        keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        keybd_event(VK_CONTROL, 0, 0, UIntPtr.Zero);
        keybd_event(VK_C, 0, 0, UIntPtr.Zero);
        keybd_event(VK_C, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);

        if (!checkMode) return;

        bool changed = false;
        for (int i = 0; i < 10; i++) {
            Thread.Sleep(12);
            if (GetClipboardSequenceNumber() != seqBefore) {
                changed = true;
                break;
            }
        }
        Console.WriteLine(changed ? "CHANGED" : "UNCHANGED");
    }
}
