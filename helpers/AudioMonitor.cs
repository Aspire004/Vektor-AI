using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

// Лёгкий нативный помощник Windows Core Audio (WASAPI):
// раз в 150мс проверяет, издаёт ли хоть одна ДРУГАЯ программа звук (игнорируя PID нашего приложения),
// и печатает в stdout "1" (есть звук) или "0" (тишина в системе).
public class AudioMonitor {
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumerator {}

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator {
        int NotImpl1();
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
    }

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice {
        int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    }

    [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2 {
        int NotImpl1();
        int NotImpl2();
        int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
    }

    [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator {
        int GetCount(out int SessionCount);
        int GetSession(int SessionCount, out IAudioSessionControl Session);
    }

    [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl {
        int GetState(out int pRetVal);
    }

    [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2 {
        int GetState(out int pRetVal);
        int NotImpl2(); int NotImpl3(); int NotImpl4(); int NotImpl5(); int NotImpl6(); int NotImpl7(); int NotImpl8(); int NotImpl9(); int NotImpl10(); int NotImpl11();
        int GetProcessId(out uint pRetVal);
    }

    [Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioMeterInformation {
        int GetPeakValue(out float pfPeak);
    }

    static IMMDeviceEnumerator sharedEnumerator = null;

    static void SafeRelease(object obj) {
        if (obj != null && Marshal.IsComObject(obj)) {
            try { Marshal.ReleaseComObject(obj); } catch {}
        }
    }

    static bool IsOtherAudioPlaying(HashSet<uint> ignorePids) {
        IMMDevice device = null;
        object mgrObj = null;
        IAudioSessionEnumerator sessionEnum = null;
        try {
            if (sharedEnumerator == null) {
                sharedEnumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
            }
            sharedEnumerator.GetDefaultAudioEndpoint(0, 1, out device);
            if (device == null) return false;

            Guid iid = typeof(IAudioSessionManager2).GUID;
            device.Activate(ref iid, 23, IntPtr.Zero, out mgrObj);
            var mgr = mgrObj as IAudioSessionManager2;
            if (mgr == null) return false;
            mgr.GetSessionEnumerator(out sessionEnum);
            if (sessionEnum == null) return false;

            int count;
            sessionEnum.GetCount(out count);

            for (int i = 0; i < count; i++) {
                IAudioSessionControl ctrl = null;
                try {
                    sessionEnum.GetSession(i, out ctrl);
                    if (ctrl == null) continue;
                    int state;
                    ctrl.GetState(out state);
                    if (state != 1) continue; // Active only

                    uint pid = 0;
                    var ctrl2 = ctrl as IAudioSessionControl2;
                    if (ctrl2 != null) ctrl2.GetProcessId(out pid);
                    if (ignorePids.Contains(pid)) continue;

                    var meter = ctrl as IAudioMeterInformation;
                    if (meter != null) {
                        float peak;
                        meter.GetPeakValue(out peak);
                        if (peak > 0.006f) return true;
                    }
                } finally {
                    SafeRelease(ctrl);
                }
            }
            return false;
        } catch {
            SafeRelease(sharedEnumerator);
            sharedEnumerator = null;
            return false;
        } finally {
            SafeRelease(sessionEnum);
            SafeRelease(mgrObj);
            SafeRelease(device);
        }
    }

    [STAThread]
    public static void Main(string[] args) {
        var ignorePids = new HashSet<uint>();
        bool once = false;
        foreach (var a in args) {
            if (a == "--once") { once = true; continue; }
            foreach (var part in a.Split(',')) {
                uint p;
                if (uint.TryParse(part.Trim(), out p) && p > 0) ignorePids.Add(p);
            }
        }

        if (once) {
            Console.WriteLine(IsOtherAudioPlaying(ignorePids) ? "1" : "0");
            return;
        }

        int last = -1;
        int playStreak = 0;
        while (true) {
            bool rawPlaying = IsOtherAudioPlaying(ignorePids);
            // 2 подряд замера (300мс) отсеивают случайные микро-щелчки/фоновые вкладки, но мгновенно ловят видео/игры
            if (rawPlaying) playStreak = Math.Min(playStreak + 1, 3);
            else playStreak = 0;

            int cur = (playStreak >= 2) ? 1 : (rawPlaying && last == 1 ? 1 : 0);
            if (cur != last) {
                last = cur;
                Console.WriteLine(cur);
                Console.Out.Flush();
            }
            Thread.Sleep(150);
        }
    }
}
