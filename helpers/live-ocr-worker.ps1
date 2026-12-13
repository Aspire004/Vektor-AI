# helpers/live-ocr-worker.ps1 — Сверхбыстрый постоянный воркер захвата прямоугольника (Win32 BitBlt) + Windows WinRT OCR
# Работает только пока открыто окно «Живой перевод экрана». 0 лагов DWM, 0 временных файлов на диске, ~3 мс если кадр не менялся.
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
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class VektorScreenCap {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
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
        int lum = (c.R + c.G + c.B) / 48; // 0..15 (устойчиво к мелкому шуму)
        chars[k++] = "0123456789ABCDEF"[lum & 15];
      }
    }
    return new string(chars);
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

$ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $ocrEngine) {
  $avail = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  if ($avail.Count -gt 0) {
    $ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($avail[0])
  }
}

$lastHash = ""
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $trimmed = $line.Trim()
  if (-not $trimmed) { continue }
  if ($trimmed -eq 'QUIT') { break }

  try {
    $parts = $trimmed.Split(' ')
    $rx = [int]$parts[0]
    $ry = [int]$parts[1]
    $rw = [Math]::Max(8, [int]$parts[2])
    $rh = [Math]::Max(8, [int]$parts[3])
    $force = ($parts.Length -ge 5 -and $parts[4] -eq '1')

    $bmp = [VektorScreenCap]::CaptureRect($rx, $ry, $rw, $rh)
    $curHash = [VektorScreenCap]::QuickHash($bmp)

    if (-not $force -and $curHash -eq $lastHash) {
      $bmp.Dispose()
      [Console]::Out.WriteLine('{"unchanged":true}')
      [Console]::Out.Flush()
      continue
    }
    $lastHash = $curHash

    if (-not $ocrEngine) {
      $bmp.Dispose()
      [Console]::Out.WriteLine('{"error":"Windows OCR не установлен в системе"}')
      [Console]::Out.Flush()
      continue
    }

    $workBmp = $bmp
    if ($rw -lt 700 -and $rh -lt 450) {
      $nw = [int]($rw * 1.5)
      $nh = [int]($rh * 1.5)
      $up = New-Object System.Drawing.Bitmap($nw, $nh, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      $ug = [System.Drawing.Graphics]::FromImage($up)
      $ug.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $ug.DrawImage($bmp, 0, 0, $nw, $nh)
      $ug.Dispose()
      $bmp.Dispose()
      $workBmp = $up
    }

    $ms = New-Object System.IO.MemoryStream
    $workBmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $workBmp.Dispose()
    $ms.Position = 0
    $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)

    $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sbm = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await-WinRT ($ocrEngine.RecognizeAsync($sbm)) ([Windows.Media.Ocr.OcrResult])
    $ras.Dispose()
    $ms.Dispose()

    $linesOut = @()
    foreach ($ln in $res.Lines) { $linesOut += $ln.Text }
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
