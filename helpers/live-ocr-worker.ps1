# helpers/live-ocr-worker.ps1 — Сверхбыстрый постоянный воркер захвата прямоугольника (Win32 BitBlt) + Windows WinRT OCR
# Оптимизирован для игр: 2x апскейл, усиление контраста светлого текста на тёмном/пестром фоне, выбор языка OCR (EN/RU/Auto).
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

  public static string QuickHash(Bitmap bmp) {
    int stepX = Math.Max(1, bmp.Width / 12);
    int stepY = Math.Max(1, bmp.Height / 12);
    char[] chars = new char[144];
    int k = 0;
    for (int j = 0; j < 12; j++) {
      int py = Math.Min(bmp.Height - 1, j * stepY + stepY / 2);
      for (int i = 0; i < 12; i++) {
        int px = Math.Min(bmp.Width - 1, i * stepX + stepX / 2);
        Color c = bmp.GetPixel(px, py);
        int lum = (c.R + c.G + c.B) / 48;
        chars[k++] = "0123456789ABCDEF"[lum & 15];
      }
    }
    return new string(chars);
  }

  public static Bitmap PrepareForOcr(Bitmap src) {
    // 1. Оцениваем среднюю яркость: если тёмный игровой фон — усиливаем контраст светлого/цветного текста
    int sw = src.Width;
    int sh = src.Height;
    double scale = (sw < 750 && sh < 320) ? 2.5 : ((sw < 950 && sh < 550) ? 2.0 : ((sw < 1200 && sh < 700) ? 1.5 : 1.0));
    int pad = 14;
    int nw = Math.Max(16, (int)Math.Round(sw * scale));
    int nh = Math.Max(16, (int)Math.Round(sh * scale));

    Bitmap dst = new Bitmap(nw + pad * 2, nh + pad * 2, PixelFormat.Format32bppArgb);
    using (Graphics g = Graphics.FromImage(dst)) {
      g.Clear(Color.Black);
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.SmoothingMode = SmoothingMode.HighQuality;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      g.DrawImage(src, pad, pad, nw, nh);
    }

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
      int avgLum = cnt > 0 ? (int)(sumLum / cnt) : 128;

      // Адаптивная подстройка под яркость и толщину шрифта на тёмном фоне:
      // не «раздуваем» тонкие штрихи (гамма 0.92), чтобы кавычки, слеши и буквы не сливались
      if (avgLum < 118 && maxLum > avgLum + 40) {
        int darkCut = Math.Min(120, Math.Max(avgLum + 26, (int)(avgLum + (maxLum - avgLum) * 0.24)));
        int span = Math.Max(32, maxLum - darkCut);
        for (int i = 0; i < len; i += 4) {
          int b = buf[i], g2 = buf[i + 1], r = buf[i + 2];
          int mx = Math.Max(r, Math.Max(g2, b));
          int lum = (r * 30 + g2 * 59 + b * 11) / 100;
          int v = Math.Max(lum, (mx * 85) / 100);
          int outVal;
          if (v <= darkCut) {
            outVal = 255; // фон -> чистый белый
          } else {
            double norm = (double)(v - darkCut) / span;
            norm = Math.Pow(Math.Min(1.0, Math.Max(0.0, norm)), 0.92);
            outVal = (int)Math.Round(255.0 * (1.0 - norm)); // светлый/цветной шрифт -> чёткий чёрный без «раздутия»
          }
          byte ob = (byte)Math.Max(0, Math.Min(255, outVal));
          buf[i] = ob;
          buf[i + 1] = ob;
          buf[i + 2] = ob;
          buf[i + 3] = 255;
        }
        Marshal.Copy(buf, 0, bd.Scan0, len);
      }
    } finally {
      dst.UnlockBits(bd);
    }
    return dst;
  }

  public static Bitmap PrepareLocalContrast(Bitmap src) {
    // Локальный адаптивный контраст (через интегральное изображение) для пёстрых и светлых фонов
    int sw = src.Width;
    int sh = src.Height;
    double scale = (sw < 750 && sh < 320) ? 2.0 : 1.5;
    int pad = 12;
    int nw = Math.Max(16, (int)Math.Round(sw * scale));
    int nh = Math.Max(16, (int)Math.Round(sh * scale));

    Bitmap dst = new Bitmap(nw + pad * 2, nh + pad * 2, PixelFormat.Format32bppArgb);
    using (Graphics g = Graphics.FromImage(dst)) {
      g.Clear(Color.White);
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.DrawImage(src, pad, pad, nw, nh);
    }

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

  public static string EncodeJpegBase64(Bitmap src, int maxWidth) {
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
          ep.Param[0] = new EncoderParameter(Encoder.Quality, 84L);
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

function Get-OcrEngine([string]$langKey) {
  $k = if ($langKey) { $langKey.ToLowerInvariant() } else { 'auto' }
  if ($engines.ContainsKey($k)) { return $engines[$k] }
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
  return $eng
}

$lastHash = ""
$lastLang = ""
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $trimmed = $line.Trim()
  if (-not $trimmed) { continue }
  if ($trimmed -eq 'QUIT') { break }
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
  if ($trimmed.StartsWith('CAPTURE ')) {
    try {
      $cp = $trimmed.Split(' ')
      $rx = [int]$cp[1]
      $ry = [int]$cp[2]
      $rw = [Math]::Max(8, [int]$cp[3])
      $rh = [Math]::Max(8, [int]$cp[4])
      $force = ($cp.Length -ge 6 -and $cp[5] -eq '1')
      $bmp = [VektorScreenCap]::CaptureRect($rx, $ry, $rw, $rh)
      $curHash = [VektorScreenCap]::QuickHash($bmp)
      if (-not $force -and $curHash -eq $lastHash -and $lastLang -eq 'AI') {
        $bmp.Dispose()
        [Console]::Out.WriteLine('{"unchanged":true}')
        [Console]::Out.Flush()
        continue
      }
      $lastHash = $curHash
      $lastLang = 'AI'
      $b64 = [VektorScreenCap]::EncodeJpegBase64($bmp, 960)
      $bmp.Dispose()
      $json = @{ ok = $true; jpegBase64 = $b64 } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($json)
      [Console]::Out.Flush()
    } catch {
      $errJson = @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($errJson)
      [Console]::Out.Flush()
    }
    continue
  }

  try {
    $parts = $trimmed.Split(' ')
    $rx = [int]$parts[0]
    $ry = [int]$parts[1]
    $rw = [Math]::Max(8, [int]$parts[2])
    $rh = [Math]::Max(8, [int]$parts[3])
    $force = ($parts.Length -ge 5 -and $parts[4] -eq '1')
    $ocrLang = if ($parts.Length -ge 6 -and $parts[5]) { $parts[5] } else { 'en' }

    $bmp = [VektorScreenCap]::CaptureRect($rx, $ry, $rw, $rh)
    $curHash = [VektorScreenCap]::QuickHash($bmp)

    if (-not $force -and $curHash -eq $lastHash -and $ocrLang -eq $lastLang) {
      $bmp.Dispose()
      [Console]::Out.WriteLine('{"unchanged":true}')
      [Console]::Out.Flush()
      continue
    }
    $lastHash = $curHash
    $lastLang = $ocrLang

    $ocrEngine = Get-OcrEngine $ocrLang
    if (-not $ocrEngine) {
      $bmp.Dispose()
      [Console]::Out.WriteLine('{"error":"Windows OCR не установлен в системе"}')
      [Console]::Out.Flush()
      continue
    }

    $workBmp = [VektorScreenCap]::PrepareForOcr($bmp)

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

    $res = Run-OcrOnBitmap $workBmp $ocrEngine
    $workBmp.Dispose()

    # Если первый проход нашёл очень мало текста (сложный светлый/пёстрый фон) — пробуем локальный адаптивный контраст!
    $firstCharCount = 0
    foreach ($ln in $res.Lines) { $firstCharCount += $ln.Text.Length }
    if ($firstCharCount -lt 4) {
      $lcBmp = [VektorScreenCap]::PrepareLocalContrast($bmp)
      $res2 = Run-OcrOnBitmap $lcBmp $ocrEngine
      $lcBmp.Dispose()
      $secondCharCount = 0
      foreach ($ln in $res2.Lines) { $secondCharCount += $ln.Text.Length }
      if ($secondCharCount -gt $firstCharCount) {
        $res = $res2
      }
    }
    $bmp.Dispose()

    # Собираем ВСЕ слова с их координатами BoundingRect и восстанавливаем РЕАЛЬНЫЕ визуальные строки (сверху вниз, слева направо).
    # Это полностью лечит баг WinRT OCR, когда номера игроков ("12:", "22:", "1:") выносятся в отдельную колонку сверху!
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
        $rowWords = $r.Words | Sort-Object X
        $lineStr = (($rowWords | ForEach-Object { $_.Text }) -join ' ').Trim()
        if ($lineStr) { $linesOut += $lineStr }
      }
    }
    $txt = ($linesOut -join "`n").Trim()
    $json = @{ ok = $true; text = $txt } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
  } catch {
    $errJson = @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($errJson)
    [Console]::Out.Flush()
  }
}
