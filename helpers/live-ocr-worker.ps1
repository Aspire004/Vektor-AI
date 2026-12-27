# helpers/live-ocr-worker.ps1 — Persistent Win32 BitBlt capture + EdgeHash + Multi-pass Windows WinRT OCR worker
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType = WindowsRuntime]

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class VektorScreenCap {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
  [DllImport("user32.dll")] static extern IntPtr GetWindowDC(IntPtr hWnd);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hDC);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr hDC, int nWidth, int nHeight);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr hDestDC, int x, int y, int nWidth, int nHeight, IntPtr hSrcDC, int xSrc, int ySrc, int dwRop);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hDC);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);

  public static Bitmap CaptureRect(int x, int y, int w, int h) {
    IntPtr desktop = GetDesktopWindow();
    IntPtr srcDc = GetWindowDC(desktop);
    IntPtr dstDc = CreateCompatibleDC(srcDc);
    IntPtr hBmp = CreateCompatibleBitmap(srcDc, w, h);
    IntPtr old = SelectObject(dstDc, hBmp);
    BitBlt(dstDc, 0, 0, w, h, srcDc, x, y, 0x00CC0020);
    SelectObject(dstDc, old);
    Bitmap bmp = Image.FromHbitmap(hBmp);
    DeleteObject(hBmp);
    DeleteDC(dstDc);
    ReleaseDC(desktop, srcDc);
    return bmp;
  }

  public static Bitmap LoadBitmapFile(string path) {
    using (var raw = new Bitmap(path)) {
      Bitmap copy = new Bitmap(raw.Width, raw.Height, PixelFormat.Format32bppArgb);
      using (Graphics g = Graphics.FromImage(copy)) {
        g.DrawImage(raw, 0, 0, raw.Width, raw.Height);
      }
      return copy;
    }
  }

  // Legacy QuickHash kept for compatibility
  public static string QuickHash(Bitmap bmp) {
    return EdgeHash(bmp);
  }

  // Structural 24x16 EdgeHash: measures high-contrast local gradients per cell.
  // Smooth 3D clouds/shadows/lighting behind translucent game chat produce sub-threshold gradients (0),
  // whereas text glyph changes alter high-contrast cell energy cleanly.
  public static string EdgeHash(Bitmap src) {
    const int cols = 24;
    const int rows = 16;
    int w = src.Width;
    int h = src.Height;
    char[] chars = new char[cols * rows];
    if (w < 4 || h < 4) {
      for (int k = 0; k < chars.Length; k++) chars[k] = '0';
      return new string(chars);
    }

    Bitmap work = src;
    bool owned = false;
    if (src.PixelFormat != PixelFormat.Format32bppArgb) {
      work = new Bitmap(w, h, PixelFormat.Format32bppArgb);
      using (Graphics g = Graphics.FromImage(work)) {
        g.DrawImage(src, 0, 0, w, h);
      }
      owned = true;
    }

    Rectangle rect = new Rectangle(0, 0, w, h);
    BitmapData bd = work.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      int stride = Math.Abs(bd.Stride);
      int len = stride * h;
      byte[] buf = new byte[len];
      Marshal.Copy(bd.Scan0, buf, 0, len);

      int k = 0;
      for (int cy = 0; cy < rows; cy++) {
        int y0 = (cy * h) / rows;
        int y1 = Math.Max(y0 + 1, ((cy + 1) * h) / rows);
        int sy = Math.Max(1, (y1 - y0) / 4);
        for (int cx = 0; cx < cols; cx++) {
          int x0 = (cx * w) / cols;
          int x1 = Math.Max(x0 + 1, ((cx + 1) * w) / cols);
          int sx = Math.Max(1, (x1 - x0) / 4);

          long edgeSum = 0;
          int peakEdge = 0;
          int samples = 0;
          for (int py = y0; py < y1 - 1; py += sy) {
            int r0 = py * stride;
            int r1 = (py + 1) * stride;
            for (int px = x0; px < x1 - 1; px += sx) {
              int i0 = r0 + px * 4;
              int iR = r0 + (px + 1) * 4;
              int iD = r1 + px * 4;
              int l0 = (buf[i0 + 2] * 30 + buf[i0 + 1] * 59 + buf[i0] * 11) / 100;
              int lR = (buf[iR + 2] * 30 + buf[iR + 1] * 59 + buf[iR] * 11) / 100;
              int lD = (buf[iD + 2] * 30 + buf[iD + 1] * 59 + buf[iD] * 11) / 100;
              int gx = Math.Abs(lR - l0);
              int gy = Math.Abs(lD - l0);
              int grad = gx + gy;
              // Suppress smooth background/fog/shadow gradients (< 22)
              if (grad >= 22) {
                int eff = grad - 18;
                edgeSum += eff;
                if (eff > peakEdge) peakEdge = eff;
              }
              samples++;
            }
          }
          int avgEdge = samples > 0 ? (int)(edgeSum / samples) : 0;
          // Combine average sharp edge density and peak stroke contrast
          int energy = (avgEdge * 2 + peakEdge) / 3;
          int q = Math.Max(0, Math.Min(15, energy / 14));
          chars[k++] = "0123456789ABCDEF"[q];
        }
      }
      return new string(chars);
    } finally {
      work.UnlockBits(bd);
      if (owned) work.Dispose();
    }
  }

  public static double EdgeDiffPct(string prevHash, string curHash) {
    if (string.IsNullOrEmpty(prevHash) || string.IsNullOrEmpty(curHash) || prevHash.Length != curHash.Length) {
      return 100.0;
    }
    int n = curHash.Length;
    int changed = 0;
    for (int i = 0; i < n; i++) {
      int a = HexVal(prevHash[i]);
      int b = HexVal(curHash[i]);
      // Ignore +/- 1 bin micro-jitter from video compression / translucent 3D background
      if (Math.Abs(a - b) >= 2 || ((a == 0) != (b == 0) && Math.Abs(a - b) >= 1 && (a + b) >= 2)) {
        changed++;
      }
    }
    return Math.Round((changed * 100.0) / n, 2);
  }

  static int HexVal(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    return 0;
  }

  public static int EstimateAvgLum(Bitmap src) {
    int w = src.Width, h = src.Height;
    if (w <= 0 || h <= 0) return 128;
    Bitmap work = src;
    bool owned = false;
    if (src.PixelFormat != PixelFormat.Format32bppArgb) {
      work = new Bitmap(w, h, PixelFormat.Format32bppArgb);
      using (Graphics g = Graphics.FromImage(work)) { g.DrawImage(src, 0, 0, w, h); }
      owned = true;
    }
    BitmapData bd = work.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      int len = Math.Abs(bd.Stride) * h;
      byte[] buf = new byte[len];
      Marshal.Copy(bd.Scan0, buf, 0, len);
      long sum = 0;
      int cnt = 0;
      for (int i = 0; i < len; i += 24) {
        int b = buf[i], g2 = buf[i + 1], r = buf[i + 2];
        sum += (r * 30 + g2 * 59 + b * 11) / 100;
        cnt++;
      }
      return cnt > 0 ? (int)(sum / cnt) : 128;
    } finally {
      work.UnlockBits(bd);
      if (owned) work.Dispose();
    }
  }

  static Bitmap UpscaleWithPad(Bitmap src, Color padColor, double minScale) {
    int sw = src.Width;
    int sh = src.Height;
    double scale = (sw < 750 && sh < 320) ? 2.5 : ((sw < 950 && sh < 550) ? 2.0 : ((sw < 1200 && sh < 700) ? 1.5 : 1.0));
    if (scale < minScale && sw < 1400 && sh < 800) scale = minScale;
    int pad = 14;
    int nw = Math.Max(16, (int)Math.Round(sw * scale));
    int nh = Math.Max(16, (int)Math.Round(sh * scale));

    Bitmap dst = new Bitmap(nw + pad * 2, nh + pad * 2, PixelFormat.Format32bppArgb);
    using (Graphics g = Graphics.FromImage(dst)) {
      g.Clear(padColor);
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.SmoothingMode = SmoothingMode.HighQuality;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      g.DrawImage(src, pad, pad, nw, nh);
    }
    return dst;
  }

  // Preset: dark (light/colored text on dark game chat/HUD background -> black text on pure white)
  public static Bitmap PrepareDark(Bitmap src) {
    Bitmap dst = UpscaleWithPad(src, Color.Black, 1.5);
    Rectangle rect = new Rectangle(0, 0, dst.Width, dst.Height);
    BitmapData bd = dst.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
    try {
      int len = Math.Abs(bd.Stride) * bd.Height;
      byte[] buf = new byte[len];
      Marshal.Copy(bd.Scan0, buf, 0, len);

      long sumLum = 0;
      int maxLum = 0;
      int cnt = 0;
      for (int i = 0; i < len; i += 16) {
        int b = buf[i], g2 = buf[i + 1], r = buf[i + 2];
        int l = (r * 30 + g2 * 59 + b * 11) / 100;
        sumLum += l;
        if (l > maxLum) maxLum = l;
        cnt++;
      }
      int avgLum = cnt > 0 ? (int)(sumLum / cnt) : 64;
      int darkCut = Math.Min(132, Math.Max(avgLum + 24, (int)(avgLum + (maxLum - avgLum) * 0.24)));
      int span = Math.Max(32, maxLum - darkCut);
      for (int i = 0; i < len; i += 4) {
        int b = buf[i], g2 = buf[i + 1], r = buf[i + 2];
        int mx = Math.Max(r, Math.Max(g2, b));
        int lum = (r * 30 + g2 * 59 + b * 11) / 100;
        int v = Math.Max(lum, (mx * 86) / 100);
        int outVal;
        if (v <= darkCut) {
          outVal = 255;
        } else {
          double norm = (double)(v - darkCut) / span;
          norm = Math.Pow(Math.Min(1.0, Math.Max(0.0, norm)), 0.92);
          outVal = (int)Math.Round(255.0 * (1.0 - norm));
        }
        byte ob = (byte)Math.Max(0, Math.Min(255, outVal));
        buf[i] = ob; buf[i + 1] = ob; buf[i + 2] = ob; buf[i + 3] = 255;
      }
      Marshal.Copy(buf, 0, bd.Scan0, len);
    } finally {
      dst.UnlockBits(bd);
    }
    return dst;
  }

  // Preset: light (dark text on light/pastel/paper background -> enhanced black ink on crisp white)
  public static Bitmap PrepareLight(Bitmap src) {
    Bitmap dst = UpscaleWithPad(src, Color.White, 1.5);
    Rectangle rect = new Rectangle(0, 0, dst.Width, dst.Height);
    BitmapData bd = dst.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
    try {
      int len = Math.Abs(bd.Stride) * bd.Height;
      byte[] buf = new byte[len];
      Marshal.Copy(bd.Scan0, buf, 0, len);

      int minLum = 255;
      long sumLum = 0;
      int cnt = 0;
      for (int i = 0; i < len; i += 16) {
        int b = buf[i], g2 = buf[i + 1], r = buf[i + 2];
        int l = (r * 30 + g2 * 59 + b * 11) / 100;
        if (l < minLum) minLum = l;
        sumLum += l;
        cnt++;
      }
      int avgLum = cnt > 0 ? (int)(sumLum / cnt) : 220;
      int hiCut = Math.Max(140, Math.Min(245, avgLum - 18));
      int loCut = Math.Min(hiCut - 24, Math.Max(0, minLum + 8));
      int span = Math.Max(24, hiCut - loCut);
      for (int i = 0; i < len; i += 4) {
        int b = buf[i], g2 = buf[i + 1], r = buf[i + 2];
        int lum = (r * 30 + g2 * 59 + b * 11) / 100;
        int outVal;
        if (lum >= hiCut) {
          outVal = 255;
        } else if (lum <= loCut) {
          outVal = 0;
        } else {
          double norm = (double)(lum - loCut) / span;
          norm = Math.Pow(Math.Min(1.0, Math.Max(0.0, norm)), 1.08);
          outVal = (int)Math.Round(255.0 * norm);
        }
        byte ob = (byte)Math.Max(0, Math.Min(255, outVal));
        buf[i] = ob; buf[i + 1] = ob; buf[i + 2] = ob; buf[i + 3] = 255;
      }
      Marshal.Copy(buf, 0, bd.Scan0, len);
    } finally {
      dst.UnlockBits(bd);
    }
    return dst;
  }

  // Preset: subs (white/yellow/cyan subtitles with dark outline or drop-shadow over noisy/bright video)
  // Uses an O(1) integral image of dark outline pixels to isolate bright glyphs adjacent to dark borders!
  public static Bitmap PrepareSubs(Bitmap src) {
    Bitmap dst = UpscaleWithPad(src, Color.Black, 2.0);
    int w = dst.Width, h = dst.Height;
    Rectangle rect = new Rectangle(0, 0, w, h);
    BitmapData bd = dst.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
    try {
      int stride = Math.Abs(bd.Stride);
      int len = stride * h;
      byte[] buf = new byte[len];
      Marshal.Copy(bd.Scan0, buf, 0, len);

      int[] lum = new int[w * h];
      int[] mxArr = new int[w * h];
      int[] darkInteg = new int[(w + 1) * (h + 1)];

      for (int y = 0; y < h; y++) {
        int rowSum = 0;
        int rowOff = y * stride;
        int iOff = (y + 1) * (w + 1);
        int pOff = y * (w + 1);
        for (int x = 0; x < w; x++) {
          int idx = rowOff + x * 4;
          int b = buf[idx], g2 = buf[idx + 1], r = buf[idx + 2];
          int l = (r * 30 + g2 * 59 + b * 11) / 100;
          int mx = Math.Max(r, Math.Max(g2, b));
          lum[y * w + x] = l;
          mxArr[y * w + x] = mx;
          // Dark outline / shadow pixel (also covers deep dark-gray outline)
          int isDark = (l <= 92 && mx <= 112) ? 1 : 0;
          rowSum += isDark;
          darkInteg[iOff + x + 1] = darkInteg[pOff + x + 1] + rowSum;
        }
      }

      // Radius scaled to upscaled glyph stroke width (~6..8 px)
      int rad = Math.Max(6, Math.Min(10, Math.Min(w, h) / 18));
      for (int y = 0; y < h; y++) {
        int y1 = Math.Max(0, y - rad);
        int y2 = Math.Min(h - 1, y + rad);
        int rowOff = y * stride;
        for (int x = 0; x < w; x++) {
          int pos = y * w + x;
          int l = lum[pos];
          int mx = mxArr[pos];
          int outVal = 255; // default white background
          // White, yellow (high R+G, high lum), or bright cyan subtitle core
          if (mx >= 175 && l >= 148) {
            int x1 = Math.Max(0, x - rad);
            int x2 = Math.Min(w - 1, x + rad);
            int darkCount = darkInteg[(y2 + 1) * (w + 1) + (x2 + 1)]
                          - darkInteg[y1 * (w + 1) + (x2 + 1)]
                          - darkInteg[(y2 + 1) * (w + 1) + x1]
                          + darkInteg[y1 * (w + 1) + x1];
            if (darkCount >= 2) {
              // Soft anti-aliased ink mapping so OCR gets smooth edges
              double strength = Math.Min(1.0, Math.Max(0.0, (mx - 165.0) / 70.0));
              outVal = (int)Math.Round(255.0 * (1.0 - strength));
            }
          }
          byte ob = (byte)Math.Max(0, Math.Min(255, outVal));
          int idx = rowOff + x * 4;
          buf[idx] = ob; buf[idx + 1] = ob; buf[idx + 2] = ob; buf[idx + 3] = 255;
        }
      }
      Marshal.Copy(buf, 0, bd.Scan0, len);
    } finally {
      dst.UnlockBits(bd);
    }
    return dst;
  }

  public static Bitmap PrepareForOcr(Bitmap src) {
    int avgLum = EstimateAvgLum(src);
    return avgLum < 125 ? PrepareDark(src) : PrepareLight(src);
  }

  public static Bitmap PrepareLocalContrast(Bitmap src) {
    Bitmap dst = UpscaleWithPad(src, Color.White, 1.5);
    int w = dst.Width, h = dst.Height;
    Rectangle rect = new Rectangle(0, 0, w, h);
    BitmapData bd = dst.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
    try {
      int stride = Math.Abs(bd.Stride);
      int len = stride * h;
      byte[] buf = new byte[len];
      Marshal.Copy(bd.Scan0, buf, 0, len);

      int[] lum = new int[w * h];
      long[] integ = new long[(w + 1) * (h + 1)];
      for (int y = 0; y < h; y++) {
        long rowSum = 0;
        int rowOff = y * stride;
        int iOff = (y + 1) * (w + 1);
        int pOff = y * (w + 1);
        for (int x = 0; x < w; x++) {
          int idx = rowOff + x * 4;
          int v = (buf[idx + 2] * 30 + buf[idx + 1] * 59 + buf[idx] * 11) / 100;
          lum[y * w + x] = v;
          rowSum += v;
          integ[iOff + x + 1] = integ[pOff + x + 1] + rowSum;
        }
      }

      int rad = 9;
      for (int y = 0; y < h; y++) {
        int y1 = Math.Max(0, y - rad);
        int y2 = Math.Min(h - 1, y + rad);
        int rowOff = y * stride;
        for (int x = 0; x < w; x++) {
          int x1 = Math.Max(0, x - rad);
          int x2 = Math.Min(w - 1, x + rad);
          long area = (long)(x2 - x1 + 1) * (y2 - y1 + 1);
          long s = integ[(y2 + 1) * (w + 1) + (x2 + 1)]
                 - integ[y1 * (w + 1) + (x2 + 1)]
                 - integ[(y2 + 1) * (w + 1) + x1]
                 + integ[y1 * (w + 1) + x1];
          int localMean = (int)(s / Math.Max(1, area));
          int diff = Math.Abs(lum[y * w + x] - localMean);
          byte ob = (byte)(diff > 28 ? 0 : 255);
          int idx = rowOff + x * 4;
          buf[idx] = ob; buf[idx + 1] = ob; buf[idx + 2] = ob; buf[idx + 3] = 255;
        }
      }
      Marshal.Copy(buf, 0, bd.Scan0, len);
    } finally {
      dst.UnlockBits(bd);
    }
    return dst;
  }

  public static string EncodeJpegBase64(Bitmap src, int maxWidth, long quality) {
    long q = Math.Max(35L, Math.Min(95L, quality > 0 ? quality : 74L));
    Bitmap outBmp = src;
    bool owned = false;
    if (src.Width > maxWidth && maxWidth > 64) {
      int nh = Math.Max(16, (int)Math.Round((double)src.Height * maxWidth / src.Width));
      outBmp = new Bitmap(maxWidth, nh, PixelFormat.Format24bppRgb);
      using (Graphics g = Graphics.FromImage(outBmp)) {
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.DrawImage(src, 0, 0, maxWidth, nh);
      }
      owned = true;
    }
    try {
      using (var ms = new System.IO.MemoryStream()) {
        ImageCodecInfo jpg = null;
        foreach (var c in ImageCodecInfo.GetImageEncoders()) {
          if (c.MimeType == "image/jpeg") { jpg = c; break; }
        }
        if (jpg != null) {
          var ep = new EncoderParameters(1);
          ep.Param[0] = new EncoderParameter(Encoder.Quality, q);
          outBmp.Save(ms, jpg, ep);
        } else {
          outBmp.Save(ms, ImageFormat.Png);
        }
        return Convert.ToBase64String(ms.ToArray());
      }
    } finally {
      if (owned) outBmp.Dispose();
    }
  }
}
"@
try { [VektorScreenCap]::SetProcessDPIAware() | Out-Null } catch {}

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRT($op, $resultType) {
  $t = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $t.Wait() | Out-Null
  return $t.Result
}

$availLangs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
$engines = @{}
$langInstalledMap = @{}

if ($availLangs) {
  foreach ($l in $availLangs) {
    $tag = $l.LanguageTag.ToLowerInvariant()
    $code = ($tag -split '-')[0]
    $langInstalledMap[$code] = $true
  }
}

function Get-OcrEngineInfo([string]$langKey) {
  $k = if ($langKey) { $langKey.ToLowerInvariant() } else { 'auto' }
  $exact = $false
  if ($k -eq 'auto') {
    $exact = $true
  } elseif ($langInstalledMap.ContainsKey($k)) {
    $exact = $true
  }
  if ($engines.ContainsKey($k)) {
    return @{ Engine = $engines[$k]; Missing = (-not $exact) }
  }
  $eng = $null
  if ($k -ne 'auto' -and $availLangs -and $availLangs.Count -gt 0) {
    foreach ($l in $availLangs) {
      if ($l.LanguageTag.ToLowerInvariant().StartsWith($k)) {
        $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($l)
        if ($eng) { break }
      }
    }
  }
  if (-not $eng) {
    $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  }
  if (-not $eng -and $availLangs -and $availLangs.Count -gt 0) {
    $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($availLangs[0])
  }
  $engines[$k] = $eng
  return @{ Engine = $eng; Missing = (-not $exact) }
}

function Run-OcrOnBitmap([System.Drawing.Bitmap]$imgBmp, $eng) {
  $ms0 = New-Object System.IO.MemoryStream
  $imgBmp.Save($ms0, [System.Drawing.Imaging.ImageFormat]::Png)
  $ms0.Position = 0
  $ras0 = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms0)
  $dec0 = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras0)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $sbm0 = Await-WinRT ($dec0.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $res0 = Await-WinRT ($eng.RecognizeAsync($sbm0)) ([Windows.Media.Ocr.OcrResult])
  $ras0.Dispose()
  $ms0.Dispose()
  return $res0
}

function Format-OcrLines($res) {
  $words = New-Object System.Collections.ArrayList
  foreach ($ln in $res.Lines) {
    foreach ($w in $ln.Words) {
      $br = $w.BoundingRect
      $null = $words.Add([PSCustomObject]@{
        X = [double]$br.X
        Y = [double]$br.Y
        H = [double]$br.Height
        CY = [double]($br.Y + $br.Height * 0.5)
        Text = [string]$w.Text
      })
    }
  }
  $linesOut = @()
  if ($words.Count -gt 0) {
    $sorted = $words | Sort-Object CY, X
    $rows = New-Object System.Collections.ArrayList
    foreach ($wd in $sorted) {
      $placed = $false
      for ($ri = $rows.Count - 1; $ri -ge 0; $ri--) {
        $row = $rows[$ri]
        $tol = [Math]::Max($row.AvgH, $wd.H) * 0.58
        if ([Math]::Abs($wd.CY - $row.AvgCY) -le $tol) {
          $null = $row.Words.Add($wd)
          $n = $row.Words.Count
          $row.AvgCY = (($row.AvgCY * ($n - 1)) + $wd.CY) / $n
          $row.AvgH = (($row.AvgH * ($n - 1)) + $wd.H) / $n
          $placed = $true
          break
        }
      }
      if (-not $placed) {
        $wl = New-Object System.Collections.ArrayList
        $null = $wl.Add($wd)
        $null = $rows.Add([PSCustomObject]@{
          AvgCY = $wd.CY
          AvgH = $wd.H
          Words = $wl
        })
      }
    }
    $orderedRows = $rows | Sort-Object AvgCY
    foreach ($r in $orderedRows) {
      $rowWords = @($r.Words | Sort-Object X)
      $sb = New-Object System.Text.StringBuilder
      for ($wi = 0; $wi -lt $rowWords.Count; $wi++) {
        $tok = [string]$rowWords[$wi].Text
        if ($wi -gt 0) {
          $prevTok = [string]$rowWords[$wi - 1].Text
          $bothCjk = ($prevTok -match '[\u3040-\u30FF\u4E00-\u9FFF]$') -and ($tok -match '^[\u3040-\u30FF\u4E00-\u9FFF]')
          if (-not $bothCjk) { $null = $sb.Append(' ') }
        }
        $null = $sb.Append($tok)
      }
      $lineStr = $sb.ToString().Trim()
      if ($lineStr) { $linesOut += $lineStr }
    }
  }
  return ($linesOut -join "`n").Trim()
}

function Score-OcrText([string]$txt) {
  if (-not $txt) { return @{ Score = 0.0; Ratio = 0.0; Len = 0 } }
  $compact = [regex]::Replace($txt, '\s+', '')
  $len = $compact.Length
  if ($len -eq 0) { return @{ Score = 0.0; Ratio = 0.0; Len = 0 } }

  $letters = ([regex]::Matches($compact, '\p{L}')).Count
  $digits = ([regex]::Matches($compact, '\p{Nd}')).Count
  $allowedPunct = ([regex]::Matches($compact, '[\.,!\?:;''"\(\)\-\[\]/]')).Count
  $garbage = [Math]::Max(0, $len - $letters - $digits - $allowedPunct)

  $tokens = @([regex]::Split($txt.Trim(), '\s+') | Where-Object { $_ })
  $coherentChars = 0
  $junkTokens = 0
  foreach ($tk in $tokens) {
    $lCnt = ([regex]::Matches($tk, '\p{L}')).Count
    $cjkCnt = ([regex]::Matches($tk, '[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]')).Count
    if ($lCnt -ge 2 -or $cjkCnt -ge 1) {
      $coherentChars += $lCnt
    } elseif ($tk.Length -eq 1 -and $tk -notmatch '^[aAI0-9]$') {
      $junkTokens++
    } elseif ($lCnt -eq 0 -and $tk -notmatch '^\d{1,4}[:\.\-%]?$') {
      $junkTokens++
    }
  }

  $validRatio = ($letters + $digits * 0.65) / [Math]::Max(1, $len)
  $score = ($coherentChars * 2.1) + ($letters * 0.5) + ($digits * 0.25) - ($garbage * 3.2) - ($junkTokens * 2.2)
  if ($validRatio -lt 0.55) { $score = $score * ($validRatio / 0.55) }
  return @{
    Score = [Math]::Round($score, 2)
    Ratio = [Math]::Round($validRatio, 3)
    Len = $len
  }
}

function Invoke-SmartOcr([System.Drawing.Bitmap]$bmp, $ocrEngine, [string]$bgMode) {
  $mode = if ($bgMode) { $bgMode.ToLowerInvariant() } else { 'auto' }
  $bestText = ""
  $bestEval = @{ Score = -999.0; Ratio = 0.0; Len = 0 }
  $usedPass = $mode

  $tryPass = {
    param([string]$passName)
    $wb = $null
    switch ($passName) {
      'dark'  { $wb = [VektorScreenCap]::PrepareDark($bmp) }
      'light' { $wb = [VektorScreenCap]::PrepareLight($bmp) }
      'subs'  { $wb = [VektorScreenCap]::PrepareSubs($bmp) }
      default { $wb = [VektorScreenCap]::PrepareLocalContrast($bmp) }
    }
    try {
      $r = Run-OcrOnBitmap $wb $ocrEngine
      $t = Format-OcrLines $r
      $ev = Score-OcrText $t
      return @{ Text = $t; Eval = $ev; Pass = $passName }
    } finally {
      if ($wb) { $wb.Dispose() }
    }
  }

  if ($mode -eq 'dark' -or $mode -eq 'light' -or $mode -eq 'subs') {
    $p1 = & $tryPass $mode
    $bestText = $p1.Text; $bestEval = $p1.Eval; $usedPass = $p1.Pass
    # Single rescue fallback if requested preset found almost nothing or pure garbage
    if ($bestEval.Len -lt 3 -or ($bestEval.Ratio -lt 0.45 -and $bestEval.Score -lt 6)) {
      $fbMode = if ($mode -eq 'subs') { 'dark' } else { 'local' }
      $p2 = & $tryPass $fbMode
      if ($p2.Eval.Score -gt $bestEval.Score + 2.0) {
        $bestText = $p2.Text; $bestEval = $p2.Eval; $usedPass = $p2.Pass
      }
    }
  } else {
    $avgLum = [VektorScreenCap]::EstimateAvgLum($bmp)
    $firstPass = if ($avgLum -lt 125) { 'dark' } else { 'light' }
    $p1 = & $tryPass $firstPass
    $bestText = $p1.Text; $bestEval = $p1.Eval; $usedPass = $p1.Pass

    # Auto multi-pass: if pass 1 returned too little text or noisy symbols (low quality ratio/score), try subs & local contrast
    if ($bestEval.Len -lt 4 -or $bestEval.Ratio -lt 0.62 -or $bestEval.Score -lt 10.0) {
      $pSubs = & $tryPass 'subs'
      if ($pSubs.Eval.Score -gt $bestEval.Score + 1.5) {
        $bestText = $pSubs.Text; $bestEval = $pSubs.Eval; $usedPass = $pSubs.Pass
      }
      if ($bestEval.Len -lt 6 -or $bestEval.Ratio -lt 0.70 -or $bestEval.Score -lt 12.0) {
        $pLoc = & $tryPass 'local'
        if ($pLoc.Eval.Score -gt $bestEval.Score + 1.5) {
          $bestText = $pLoc.Text; $bestEval = $pLoc.Eval; $usedPass = $pLoc.Pass
        }
      }
    }
  }

  return @{
    Text = $bestText
    Score = $bestEval.Score
    Ratio = $bestEval.Ratio
    Pass = $usedPass
  }
}

$lastHash = ""
$lastModeSig = ""
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $trimmed = $line.Trim()
  if (-not $trimmed) { continue }
  if ($trimmed -eq 'QUIT') { break }

  if ($trimmed -eq 'LANGS') {
    try {
      $langsOut = @()
      $codes = @()
      if ($availLangs) {
        foreach ($l in $availLangs) {
          $tag = [string]$l.LanguageTag
          $code = ($tag.ToLowerInvariant() -split '-')[0]
          $langsOut += @{ tag = $tag; code = $code; name = [string]$l.DisplayName }
          if ($codes -notcontains $code) { $codes += $code }
        }
      }
      $json = @{ ok = $true; langs = $langsOut; installedCodes = $codes } | ConvertTo-Json -Compress -Depth 4
      [Console]::Out.WriteLine($json)
      [Console]::Out.Flush()
    } catch {
      $errJson = @{ ok = $false; error = $_.Exception.Message; langs = @(); installedCodes = @() } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($errJson)
      [Console]::Out.Flush()
    }
    continue
  }

  if ($trimmed.StartsWith('VIS ')) {
    try {
      $vp = $trimmed.Split(' ')
      $tHwnd = [IntPtr]([Int64]$vp[1])
      $oHwnd = if ($vp.Length -ge 3) { [IntPtr]([Int64]$vp[2]) } else { [IntPtr]::Zero }
      $vis = $true
      if ($tHwnd -ne [IntPtr]::Zero -and [VektorScreenCap]::IsWindow($tHwnd)) {
        if ([VektorScreenCap]::IsIconic($tHwnd)) {
          $vis = $false
        } else {
          $fg = [VektorScreenCap]::GetForegroundWindow()
          if ($fg -ne $tHwnd -and $fg -ne $oHwnd) { $vis = $false }
        }
      }
      [Console]::Out.WriteLine(('{"vis":' + ($vis.ToString().ToLowerInvariant()) + '}'))
      [Console]::Out.Flush()
    } catch {
      [Console]::Out.WriteLine('{"vis":true}')
      [Console]::Out.Flush()
    }
    continue
  }

  # Diagnostic/test helper commands for offline verification on generated PNG/BMP files
  if ($trimmed.StartsWith('TESTFILE ')) {
    try {
      $tp = $trimmed.Split('|')
      $fPath = $tp[0].Substring(9).Trim()
      $tLang = if ($tp.Length -ge 2 -and $tp[1]) { $tp[1].Trim() } else { 'en' }
      $tBg   = if ($tp.Length -ge 3 -and $tp[2]) { $tp[2].Trim() } else { 'auto' }
      $bmp = [VektorScreenCap]::LoadBitmapFile($fPath)
      $eh = [VektorScreenCap]::EdgeHash($bmp)
      $engInfo = Get-OcrEngineInfo $tLang
      $ocr = if ($engInfo.Engine) { Invoke-SmartOcr $bmp $engInfo.Engine $tBg } else { @{ Text = ''; Score = 0; Ratio = 0; Pass = 'none' } }
      $bmp.Dispose()
      $json = @{
        ok = $true
        text = $ocr.Text
        score = $ocr.Score
        ratio = $ocr.Ratio
        pass = $ocr.Pass
        edgeHash = $eh
        langMissing = [bool]$engInfo.Missing
      } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($json)
      [Console]::Out.Flush()
    } catch {
      $errJson = @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($errJson)
      [Console]::Out.Flush()
    }
    continue
  }

  if ($trimmed.StartsWith('EDGEHASH_CMP ')) {
    try {
      $ep = $trimmed.Substring(13).Split('|')
      $b1 = [VektorScreenCap]::LoadBitmapFile($ep[0].Trim())
      $b2 = [VektorScreenCap]::LoadBitmapFile($ep[1].Trim())
      $h1 = [VektorScreenCap]::EdgeHash($b1)
      $h2 = [VektorScreenCap]::EdgeHash($b2)
      $dp = [VektorScreenCap]::EdgeDiffPct($h1, $h2)
      $b1.Dispose()
      $b2.Dispose()
      $json = @{ ok = $true; diffPct = $dp } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($json)
      [Console]::Out.Flush()
    } catch {
      $errJson = @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($errJson)
      [Console]::Out.Flush()
    }
    continue
  }

  # CAPTURE x y w h force [maxWidth] [quality] [ocrLang] [bgMode]
  if ($trimmed.StartsWith('CAPTURE ')) {
    try {
      $cp = $trimmed.Split(' ')
      $rx = [int]$cp[1]
      $ry = [int]$cp[2]
      $rw = [Math]::Max(8, [int]$cp[3])
      $rh = [Math]::Max(8, [int]$cp[4])
      $force = ($cp.Length -ge 6 -and $cp[5] -eq '1')
      $maxW = if ($cp.Length -ge 7 -and [int]$cp[6] -gt 64) { [int]$cp[6] } else { 640 }
      $qual = if ($cp.Length -ge 8 -and [int]$cp[7] -ge 35) { [long]$cp[7] } else { 74L }
      $preLang = if ($cp.Length -ge 9 -and $cp[8]) { $cp[8] } else { '' }
      $preBg = if ($cp.Length -ge 10 -and $cp[9]) { $cp[9] } else { 'auto' }

      $bmp = [VektorScreenCap]::CaptureRect($rx, $ry, $rw, $rh)
      $curHash = [VektorScreenCap]::EdgeHash($bmp)
      $modeSig = "AI|$preLang|$preBg"
      $diffPct = if ($lastModeSig -eq $modeSig -and $lastHash) { [VektorScreenCap]::EdgeDiffPct($lastHash, $curHash) } else { 100.0 }

      if (-not $force -and $lastModeSig -eq $modeSig -and $diffPct -lt 1.2) {
        $bmp.Dispose()
        $json = @{ unchanged = $true; diffPct = $diffPct } | ConvertTo-Json -Compress
        [Console]::Out.WriteLine($json)
        [Console]::Out.Flush()
        continue
      }
      $lastHash = $curHash
      $lastModeSig = $modeSig

      $ocrPreText = ""
      if ($preLang -and $preLang -ne 'none') {
        try {
          $engInfo = Get-OcrEngineInfo $preLang
          if ($engInfo.Engine) {
            # Single fast pass for Vision precheck to keep frame latency minimal
            $avgLum = [VektorScreenCap]::EstimateAvgLum($bmp)
            $wb = if ($preBg -eq 'subs') { [VektorScreenCap]::PrepareSubs($bmp) } elseif ($preBg -eq 'light' -or ($preBg -eq 'auto' -and $avgLum -ge 125)) { [VektorScreenCap]::PrepareLight($bmp) } else { [VektorScreenCap]::PrepareDark($bmp) }
            try {
              $rPre = Run-OcrOnBitmap $wb $engInfo.Engine
              $ocrPreText = Format-OcrLines $rPre
            } finally {
              if ($wb) { $wb.Dispose() }
            }
          }
        } catch {}
      }

      $b64 = [VektorScreenCap]::EncodeJpegBase64($bmp, $maxW, $qual)
      $bmp.Dispose()
      $json = @{ ok = $true; jpegBase64 = $b64; diffPct = $diffPct; ocrText = $ocrPreText } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($json)
      [Console]::Out.Flush()
    } catch {
      $errJson = @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($errJson)
      [Console]::Out.Flush()
    }
    continue
  }

  # Standard OCR tick: x y w h force ocrLang [bgMode]
  try {
    $parts = $trimmed.Split(' ')
    $rx = [int]$parts[0]
    $ry = [int]$parts[1]
    $rw = [Math]::Max(8, [int]$parts[2])
    $rh = [Math]::Max(8, [int]$parts[3])
    $force = ($parts.Length -ge 5 -and $parts[4] -eq '1')
    $ocrLang = if ($parts.Length -ge 6 -and $parts[5]) { $parts[5] } else { 'en' }
    $bgMode = if ($parts.Length -ge 7 -and $parts[6]) { $parts[6] } else { 'auto' }

    $bmp = [VektorScreenCap]::CaptureRect($rx, $ry, $rw, $rh)
    $curHash = [VektorScreenCap]::EdgeHash($bmp)
    $modeSig = "OCR|$ocrLang|$bgMode"
    $diffPct = if ($lastModeSig -eq $modeSig -and $lastHash) { [VektorScreenCap]::EdgeDiffPct($lastHash, $curHash) } else { 100.0 }

    if (-not $force -and $lastModeSig -eq $modeSig -and $diffPct -lt 1.2) {
      $bmp.Dispose()
      $json = @{ unchanged = $true; diffPct = $diffPct } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($json)
      [Console]::Out.Flush()
      continue
    }
    $lastHash = $curHash
    $lastModeSig = $modeSig

    $engInfo = Get-OcrEngineInfo $ocrLang
    $ocrEngine = $engInfo.Engine
    if (-not $ocrEngine) {
      $bmp.Dispose()
      [Console]::Out.WriteLine('{"error":"Windows OCR is not available on this system"}')
      [Console]::Out.Flush()
      continue
    }

    $ocrOut = Invoke-SmartOcr $bmp $ocrEngine $bgMode
    $bmp.Dispose()

    $json = @{
      ok = $true
      text = $ocrOut.Text
      score = $ocrOut.Score
      ratio = $ocrOut.Ratio
      pass = $ocrOut.Pass
      diffPct = $diffPct
      langMissing = [bool]$engInfo.Missing
    } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
  } catch {
    $errJson = @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($errJson)
    [Console]::Out.Flush()
  }
}
