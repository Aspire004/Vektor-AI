using System;
using System.Runtime.InteropServices;

// Мгновенно отправляет Ctrl+C в активное окно Windows (нужно, чтобы подхватить выделенный текст по хоткею из любой программы)
public class CopyTrigger {
    [DllImport("user32.dll")]
    static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    const byte VK_CONTROL = 0x11;
    const byte VK_SHIFT = 0x10;
    const byte VK_MENU = 0x12; // Alt
    const byte VK_C = 0x43;
    const uint KEYEVENTF_KEYUP = 0x0002;

    public static void Main() {
        // Отпускаем возможные модификаторы, затем чисто жмём Ctrl+C
        keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        keybd_event(VK_CONTROL, 0, 0, UIntPtr.Zero);
        keybd_event(VK_C, 0, 0, UIntPtr.Zero);
        keybd_event(VK_C, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }
}
