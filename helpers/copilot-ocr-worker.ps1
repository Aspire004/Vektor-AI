# helpers/copilot-ocr-worker.ps1 — Warm persistent WinRT OCR worker for Game Copilot (RU+EN, dark-theme contrast boost + 2x tile upscale)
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

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class VektorCopilotOcrImg {
  public static Bitmap LoadBitmapFile(string path) {
    using (var raw = new Bitmap(path)) {
      Bitmap copy = new Bitmap(raw.Width, raw.Height, PixelFormat.Format32bppArgb);
      using (Graphics g = Graphics.FromImage(copy)) {
        g.DrawImage(raw, 0, 0, raw.Width, raw.Height);
      }
      return copy;
    }
  }

  // Returns [avgLum, darkPct, lightPct] for the specified tile rect (row-by-row LockBits safe for sub-rects)
  public static int[] AnalyzeTile(Bitmap src, int tx, int ty, int tw, int th) {
    int x0 = Math.Max(0, Math.Min(src.Width - 1, tx));
    int y0 = Math.Max(0, Math.Min(src.Height - 1, ty));
    int w = Math.Max(1, Math.Min(src.Width - x0, tw));
    int h = Math.Max(1, Math.Min(src.Height - y0, th));
    BitmapData bd = src.LockBits(new Rectangle(x0, y0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      int stride = bd.Stride;
      int rowBytes = w * 4;
      byte[] rowBuf = new byte[rowBytes];
      long sumLum = 0;
      int darkCnt = 0;
      int lightCnt = 0;
      int cnt = 0;
      for (int y = 0; y < h; y += 4) {
        IntPtr rowPtr = new IntPtr(bd.Scan0.ToInt64() + (long)y * stride);
        Marshal.Copy(rowPtr, rowBuf, 0, rowBytes);
        for (int x = 0; x < w; x += 4) {
          int idx = x * 4;
          int b = rowBuf[idx], g2 = rowBuf[idx + 1], r = rowBuf[idx + 2];
          int l = (r * 30 + g2 * 59 + b * 11) / 100;
          sumLum += l;
          if (l < 105) darkCnt++;
          else if (l > 155) lightCnt++;
          cnt++;
        }
      }
      if (cnt <= 0) return new int[] { 128, 50, 50 };
      int avg = (int)(sumLum / cnt);
      int dPct = (darkCnt * 100) / cnt;
      int lPct = (lightCnt * 100) / cnt;
      return new int[] { avg, dPct, lPct };
    } finally {
      src.UnlockBits(bd);
    }
  }

  static Bitmap CropAndScale(Bitmap src, int tx, int ty, int tw, int th, double scale, int pad, Color padColor) {
    int nw = Math.Max(16, (int)Math.Round(tw * scale));
    int nh = Math.Max(16, (int)Math.Round(th * scale));
    Bitmap dst = new Bitmap(nw + pad * 2, nh + pad * 2, PixelFormat.Format32bppArgb);
    using (Graphics g = Graphics.FromImage(dst)) {
      g.Clear(padColor);
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.SmoothingMode = SmoothingMode.HighQuality;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      g.DrawImage(src, new Rectangle(pad, pad, nw, nh), new Rectangle(tx, ty, tw, th), GraphicsUnit.Pixel);
    }
    return dst;
  }

  // Dark-theme pass: ClearType-safe linear inversion (preserves sharp bold white #E6EDF3 on GitHub/Discord/games
  // AND keeps subtle grey #AAAAAA on #0F0F0F crisp without fattening subpixel fringes into blobs)
  public static Bitmap PrepareDarkTile(Bitmap src, int tx, int ty, int tw, int th, double scale, int pad) {
    Bitmap dst = CropAndScale(src, tx, ty, tw, th, scale, pad, Color.Black);
    Rectangle rect = new Rectangle(0, 0, dst.Width, dst.Height);
    BitmapData bd = dst.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
    try {
      int len = Math.Abs(bd.Stride) * bd.Height;
      byte[] buf = new byte[len];
      Marshal.Copy(bd.Scan0, buf, 0, len);

      long darkSum = 0;
      int darkCnt = 0;
      int maxLum = 0;
      for (int i = 0; i < len; i += 24) {
        int b = buf[i], g2 = buf[i + 1], r = buf[i + 2];
        int l = (r * 30 + g2 * 59 + b * 11) / 100;
        if (l < 110) { darkSum += l; darkCnt++; }
        if (l > maxLum) maxLum = l;
      }
      int bgLum = darkCnt > 16 ? (int)(darkSum / darkCnt) : 16;
      // Keep floor right at dark canvas (#0D1117=17, #0F0F0F=15) so ClearType subpixel edges stay razor-sharp
      int darkCut = Math.Min(24, Math.Max(10, bgLum));
      // Never clip bright white text (#E6EDF3/#FFFFFF); only gently stretch if tile has dim grey text only (maxLum < 195)
      int brightCap = (maxLum < 195) ? Math.Max(darkCut + 95, maxLum) : Math.Max(242, maxLum);
      int span = Math.Max(64, brightCap - darkCut);

      for (int i = 0; i < len; i += 4) {
        int b = buf[i], g2 = buf[i + 1], r = buf[i + 2];
        int lum = (r * 30 + g2 * 59 + b * 11) / 100;
        int outVal;
        if (lum <= darkCut) {
          outVal = 255;
        } else if (lum >= brightCap) {
          outVal = 0;
        } else {
          // Pure linear inversion (gamma = 1.0) preserves exact ClearType anti-aliasing weights
          double norm = (double)(lum - darkCut) / span;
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

  // Light-theme pass: upscales & enhances dark/grey text on bright backgrounds
  public static Bitmap PrepareLightTile(Bitmap src, int tx, int ty, int tw, int th, double scale, int pad) {
    Bitmap dst = CropAndScale(src, tx, ty, tw, th, scale, pad, Color.White);
    Rectangle rect = new Rectangle(0, 0, dst.Width, dst.Height);
    BitmapData bd = dst.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
    try {
      int len = Math.Abs(bd.Stride) * bd.Height;
      byte[] buf = new byte[len];
      Marshal.Copy(bd.Scan0, buf, 0, len);

      long lightSum = 0;
      int lightCnt = 0;
      for (int i = 0; i < len; i += 24) {
        int b = buf[i], g2 = buf[i + 1], r = buf[i + 2];
        int l = (r * 30 + g2 * 59 + b * 11) / 100;
        if (l > 140) { lightSum += l; lightCnt++; }
      }
      int bgLum = lightCnt > 16 ? (int)(lightSum / lightCnt) : 240;
      int hiCut = Math.Max(165, Math.Min(244, bgLum - 14));
      int loCut = Math.Max(20, hiCut - 125);
      int span = Math.Max(36, hiCut - loCut);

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
          norm = Math.Pow(Math.Min(1.0, Math.Max(0.0, norm)), 1.05);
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
}
"@

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRT($op, $resultType) {
  $t = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $t.Wait() | Out-Null
  return $t.Result
}

$maxOcrDim = 2600
try {
  $md = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  if ($md -ge 1000) { $maxOcrDim = $md }
} catch {}

$availLangs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
$ruEngine = $null
$enEngine = $null
$installedLangTags = @()

if ($availLangs) {
  foreach ($l in $availLangs) {
    $tag = [string]$l.LanguageTag
    $installedLangTags += $tag
    $low = $tag.ToLowerInvariant()
    if (-not $ruEngine -and $low.StartsWith('ru')) {
      $ruEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($l)
    }
    if (-not $enEngine -and $low.StartsWith('en')) {
      $enEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($l)
    }
  }
}

$primaryEngine = $ruEngine
if (-not $primaryEngine) { $primaryEngine = $enEngine }
if (-not $primaryEngine) { $primaryEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if (-not $primaryEngine -and $availLangs -and $availLangs.Count -gt 0) {
  $primaryEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($availLangs[0])
}

function Run-OcrOnBitmap([System.Drawing.Bitmap]$imgBmp, $eng) {
  $ms0 = New-Object System.IO.MemoryStream
  try {
    $imgBmp.Save($ms0, [System.Drawing.Imaging.ImageFormat]::Png)
    $ms0.Position = 0
    $ras0 = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms0)
    try {
      $dec0 = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras0)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $sbm0 = Await-WinRT ($dec0.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      try {
        return Await-WinRT ($eng.RecognizeAsync($sbm0)) ([Windows.Media.Ocr.OcrResult])
      } finally {
        if ($sbm0) { $sbm0.Dispose() }
      }
    } finally {
      if ($ras0) { $ras0.Dispose() }
    }
  } finally {
    $ms0.Dispose()
  }
}

function Clamp-Coord([double]$v) {
  $n = [int][Math]::Round($v)
  if ($n -lt 0) { return 0 }
  if ($n -gt 1000) { return 1000 }
  return $n
}

function Collect-OcrWords($ocrRes, [int]$tx, [int]$ty, [double]$scale, [int]$pad, [int]$fullW, [int]$fullH, [System.Collections.ArrayList]$outList) {
  if (-not $ocrRes -or -not $ocrRes.Lines) { return }
  foreach ($ln in $ocrRes.Lines) {
    foreach ($w in $ln.Words) {
      $txt = ([string]$w.Text).Trim()
      if (-not $txt) { continue }
      $br = $w.BoundingRect
      if ($br.Width -le 1 -or $br.Height -le 1) { continue }
      $ox1 = $tx + (($br.X - $pad) / $scale)
      $oy1 = $ty + (($br.Y - $pad) / $scale)
      $ox2 = $tx + (($br.X + $br.Width - $pad) / $scale)
      $oy2 = $ty + (($br.Y + $br.Height - $pad) / $scale)
      $nx1 = Clamp-Coord ($ox1 * 1000.0 / $fullW)
      $ny1 = Clamp-Coord ($oy1 * 1000.0 / $fullH)
      $nx2 = Clamp-Coord ($ox2 * 1000.0 / $fullW)
      $ny2 = Clamp-Coord ($oy2 * 1000.0 / $fullH)
      if ($nx2 -le $nx1) { $nx2 = [Math]::Min(1000, $nx1 + 2) }
      if ($ny2 -le $ny1) { $ny2 = [Math]::Min(1000, $ny1 + 2) }
      $null = $outList.Add([PSCustomObject]@{
        text = $txt
        norm = $txt.ToLowerInvariant().Replace([char]0x0451, [char]0x0435)
        x1 = $nx1
        y1 = $ny1
        x2 = $nx2
        y2 = $ny2
        cx = [double](($nx1 + $nx2) * 0.5)
        cy = [double](($ny1 + $ny2) * 0.5)
        area = ($nx2 - $nx1) * ($ny2 - $ny1)
      })
    }
  }
}

function Scan-ImageFile([string]$imgPath) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  if (-not $primaryEngine) {
    return @{ ok = $false; error = 'Windows WinRT OCR unavailable'; items = @(); ms = 0 }
  }
  if (-not (Test-Path -LiteralPath $imgPath)) {
    return @{ ok = $false; error = 'Image not found'; items = @(); ms = 0 }
  }

  $bmp = [VektorCopilotOcrImg]::LoadBitmapFile($imgPath)
  try {
    $fullW = $bmp.Width
    $fullH = $bmp.Height
    if ($fullW -lt 8 -or $fullH -lt 8) {
      return @{ ok = $false; error = 'Image too small'; items = @(); ms = 0 }
    }

    # Build overlapping tile grid so 1920x1080+ gets crisp 2.0x upscale inside OcrEngine.MaxImageDimension (typically 2600px)
    $xTiles = @()
    if ($fullW -gt 1250) {
      $cols = if ($fullW -gt 2400) { 3 } else { 2 }
      $ovX = 84
      $stepX = [int][Math]::Ceiling($fullW / $cols)
      for ($c = 0; $c -lt $cols; $c++) {
        $tx = [Math]::Max(0, $c * $stepX - $(if ($c -gt 0) { [int]($ovX / 2) } else { 0 }))
        $txEnd = [Math]::Min($fullW, ($c + 1) * $stepX + $(if ($c -lt $cols - 1) { [int]($ovX / 2) } else { 0 }))
        $xTiles += ,@($tx, ($txEnd - $tx))
      }
    } else {
      $xTiles += ,@(0, $fullW)
    }

    $yTiles = @()
    if ($fullH -gt 1250) {
      $rows = if ($fullH -gt 2200) { 3 } else { 2 }
      $ovY = 64
      $stepY = [int][Math]::Ceiling($fullH / $rows)
      for ($r = 0; $r -lt $rows; $r++) {
        $ty = [Math]::Max(0, $r * $stepY - $(if ($r -gt 0) { [int]($ovY / 2) } else { 0 }))
        $tyEnd = [Math]::Min($fullH, ($r + 1) * $stepY + $(if ($r -lt $rows - 1) { [int]($ovY / 2) } else { 0 }))
        $yTiles += ,@($ty, ($tyEnd - $ty))
      }
    } else {
      $yTiles += ,@(0, $fullH)
    }

    $rawWords = New-Object System.Collections.ArrayList
    $pad = 10
    $safeMax = [Math]::Max(1200, $maxOcrDim - ($pad * 2) - 8)

    foreach ($yt in $yTiles) {
      $ty = [int]$yt[0]; $th = [int]$yt[1]
      foreach ($xt in $xTiles) {
        $tx = [int]$xt[0]; $tw = [int]$xt[1]
        $scaleX = [double]$safeMax / [Math]::Max(1, $tw)
        $scaleY = [double]$safeMax / [Math]::Max(1, $th)
        $targetScale = if ($tw -le 1120 -and $th -le 1120) { 2.5 } else { 2.0 }
        $scale = [Math]::Min($targetScale, [Math]::Min($scaleX, $scaleY))
        if ($scale -lt 1.0) { $scale = [Math]::Max(0.5, [Math]::Min($scaleX, $scaleY)) }

        $stats = [VektorCopilotOcrImg]::AnalyzeTile($bmp, $tx, $ty, $tw, $th)
        $avgLum = $stats[0]
        $darkPct = $stats[1]
        $lightPct = $stats[2]

        $runDark = ($avgLum -lt 135) -or ($darkPct -ge 24)
        $runLight = ($avgLum -ge 135) -or ($lightPct -ge 24)

        if ($runDark) {
          $wbDark = [VektorCopilotOcrImg]::PrepareDarkTile($bmp, $tx, $ty, $tw, $th, $scale, $pad)
          try {
            $resD = Run-OcrOnBitmap $wbDark $primaryEngine
            Collect-OcrWords $resD $tx $ty $scale $pad $fullW $fullH $rawWords
          } finally {
            $wbDark.Dispose()
          }
        }
        if ($runLight) {
          $wbLight = [VektorCopilotOcrImg]::PrepareLightTile($bmp, $tx, $ty, $tw, $th, $scale, $pad)
          try {
            $resL = Run-OcrOnBitmap $wbLight $primaryEngine
            Collect-OcrWords $resL $tx $ty $scale $pad $fullW $fullH $rawWords
          } finally {
            $wbLight.Dispose()
          }
        }
      }
    }

    # Deduplicate overlapping words from tile seams or dual dark/light passes
    $dedup = New-Object System.Collections.ArrayList
    $byNorm = @{}
    foreach ($it in $rawWords) {
      $k = $it.norm
      if (-not $byNorm.ContainsKey($k)) {
        $byNorm[$k] = New-Object System.Collections.ArrayList
      }
      $bucket = $byNorm[$k]
      $merged = $false
      for ($bi = 0; $bi -lt $bucket.Count; $bi++) {
        $ex = $bucket[$bi]
        if ([Math]::Abs($ex.cx - $it.cx) -le 18 -and [Math]::Abs($ex.cy - $it.cy) -le 14) {
          # Keep tighter box if same token detected twice
          if ($it.area -gt 0 -and ($ex.area -le 0 -or $it.area -lt $ex.area)) {
            $ex.x1 = $it.x1; $ex.y1 = $it.y1; $ex.x2 = $it.x2; $ex.y2 = $it.y2
            $ex.cx = $it.cx; $ex.cy = $it.cy; $ex.area = $it.area; $ex.text = $it.text
          }
          $merged = $true
          break
        }
      }
      if (-not $merged) {
        $null = $bucket.Add($it)
        $null = $dedup.Add($it)
      }
    }

    # Sort in reading order (band y1 by ~10 units, then x1)
    $ordered = $dedup | Sort-Object @{ Expression = { [int]([Math]::Floor($_.y1 / 12)) } }, x1
    $outItems = New-Object System.Collections.ArrayList
    foreach ($w in $ordered) {
      $null = $outItems.Add(@{
        text = $w.text
        x1 = $w.x1
        y1 = $w.y1
        x2 = $w.x2
        y2 = $w.y2
      })
    }

    $sw.Stop()
    return @{
      ok = $true
      w = $fullW
      h = $fullH
      ms = [int]$sw.ElapsedMilliseconds
      count = $outItems.Count
      items = @($outItems)
    }
  } finally {
    $bmp.Dispose()
  }
}

$readyPayload = @{
  ready = $true
  maxDim = $maxOcrDim
  hasRu = ($null -ne $ruEngine)
  hasEn = ($null -ne $enEngine)
  langs = @($installedLangTags)
} | ConvertTo-Json -Compress
[Console]::Out.WriteLine($readyPayload)
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $trimmed = $line.Trim()
  if (-not $trimmed) { continue }
  if ($trimmed -eq 'QUIT') { break }
  if ($trimmed -eq 'PING') {
    [Console]::Out.WriteLine('{"ok":true,"pong":true}')
    [Console]::Out.Flush()
    continue
  }
  if ($trimmed.StartsWith('SCAN ')) {
    $p = $trimmed.Substring(5).Trim()
    try {
      $res = Scan-ImageFile $p
      $json = $res | ConvertTo-Json -Compress -Depth 5
      [Console]::Out.WriteLine($json)
      [Console]::Out.Flush()
    } catch {
      $errJson = @{ ok = $false; error = $_.Exception.Message; items = @() } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($errJson)
      [Console]::Out.Flush()
    }
    continue
  }
  [Console]::Out.WriteLine('{"ok":false,"error":"Unknown command","items":[]}')
  [Console]::Out.Flush()
}
