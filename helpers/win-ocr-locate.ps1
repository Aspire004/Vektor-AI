param(
  [Parameter(Mandatory=$true)][string]$ImagePath,
  [Parameter(Mandatory=$true)][string]$QueryB64,
  [int]$OffsetX = 0,
  [int]$OffsetY = 0
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

function Esc-Json([string]$s) {
  if ($null -eq $s) { return "" }
  $sb = New-Object System.Text.StringBuilder ($s.Length + 8)
  foreach ($ch in $s.ToCharArray()) {
    switch ($ch) {
      '\' { [void]$sb.Append('\\') }
      '"' { [void]$sb.Append('\"') }
      "`n" { [void]$sb.Append('\n') }
      "`r" { [void]$sb.Append('\r') }
      "`t" { [void]$sb.Append('\t') }
      default {
        if ([int]$ch -lt 32) { [void]$sb.Append('\u' + ([int]$ch).ToString('x4')) }
        else { [void]$sb.Append($ch) }
      }
    }
  }
  return $sb.ToString()
}

try {
  $query = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($QueryB64)).Trim()
  if (-not $query) {
    Write-Output '{"ok":false,"error":"Empty query","matches":[]}'
    exit 0
  }

  Add-Type -AssemblyName System.Runtime.WindowsRuntime

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

  function Await-WinRT($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
  }

  [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
  [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
  [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null

  $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
  $stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

  $hasCyr = ($query -match '[\u0400-\u04FF]')
  $avail = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  $engines = @()
  if ($avail -and $avail.Count -gt 0) {
    $enLang = $avail | Where-Object { $_.LanguageTag -like 'en*' } | Select-Object -First 1
    $ruLang = $avail | Where-Object { $_.LanguageTag -like 'ru*' } | Select-Object -First 1
    if ($hasCyr) {
      if ($ruLang) { $engines += [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($ruLang) }
      if ($enLang) { $engines += [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($enLang) }
    } else {
      if ($enLang) { $engines += [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($enLang) }
      if ($ruLang) { $engines += [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($ruLang) }
    }
  }
  if ($engines.Count -eq 0) {
    $defEng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($defEng) { $engines += $defEng }
  }
  $engines = @($engines | Where-Object { $_ -ne $null })
  if ($engines.Count -eq 0) {
    Write-Output '{"ok":false,"error":"NO_OCR_ENGINE","matches":[]}'
    exit 0
  }

  function Norm-Homoglyphs([string]$s) {
    if (-not $s) { return "" }
    $t = $s.ToLowerInvariant()
    # Приводим визуально идентичные кириллические буквы к латинице (если Windows OCR имеет только ru-RU пакет!)
    $t = $t.Replace([char]0x0430, 'a') # а -> a
    $t = $t.Replace([char]0x0435, 'e') # е -> e
    $t = $t.Replace([char]0x0451, 'e') # ё -> e
    $t = $t.Replace([char]0x043A, 'k') # к -> k
    $t = $t.Replace([char]0x043C, 'm') # м -> m
    $t = $t.Replace([char]0x043D, 'h') # н -> h
    $t = $t.Replace([char]0x043E, 'o') # о -> o
    $t = $t.Replace([char]0x0440, 'p') # р -> p
    $t = $t.Replace([char]0x0441, 'c') # с -> c
    $t = $t.Replace([char]0x0442, 't') # т -> t
    $t = $t.Replace([char]0x0443, 'y') # у -> y
    $t = $t.Replace([char]0x0445, 'x') # х -> x
    $t = $t.Replace([char]0x0432, 'b') # в -> b
    $t = $t.Replace([char]0x0437, '3') # з -> 3
    return ($t -replace '[^a-zа-я0-9]', '')
  }

  $qLow = $query.ToLowerInvariant()
  $qNorm = ($qLow -replace '\s+', ' ').Trim()
  $qTokens = @($qNorm.Split(' ', [System.StringSplitOptions]::RemoveEmptyEntries))
  $qCompact = ($qNorm -replace '[^a-zа-я0-9]', '')
  $qHomo = Norm-Homoglyphs $qNorm

  $found = New-Object System.Collections.ArrayList

  function Add-Match([string]$txt, [double]$x, [double]$y, [double]$w, [double]$h, [int]$score) {
    $cx = [int][Math]::Round($OffsetX + $x + ($w / 2.0))
    $cy = [int][Math]::Round($OffsetY + $y + ($h / 2.0))
    # Дедупликация по близости (в пределах 16px)
    foreach ($ex in $found) {
      if ([Math]::Abs($ex.cx - $cx) -le 16 -and [Math]::Abs($ex.cy - $cy) -le 16) {
        if ($score -gt $ex.score) {
          $ex.score = $score
          $ex.text = $txt
          $ex.cx = $cx
          $ex.cy = $cy
          $ex.w = [int][Math]::Round($w)
          $ex.h = [int][Math]::Round($h)
        }
        return
      }
    }
    [void]$found.Add([PSCustomObject]@{
      text = $txt
      cx = $cx
      cy = $cy
      w = [int][Math]::Round($w)
      h = [int][Math]::Round($h)
      score = $score
    })
  }

  foreach ($eng in $engines) {
    $ocrRes = Await-WinRT ($eng.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    if (-not $ocrRes -or -not $ocrRes.Lines) { continue }

    foreach ($ln in $ocrRes.Lines) {
      $words = @($ln.Words)
      if ($words.Count -eq 0) { continue }

      if ($qTokens.Count -eq 1) {
        # Однословный запрос (например "1Y", "6M", "Chart", "Max", "Найти")
        foreach ($wd in $words) {
          $wt = ([string]$wd.Text).Trim()
          if (-not $wt) { continue }
          $wl = $wt.ToLowerInvariant()
          $wc = ($wl -replace '[^a-zа-я0-9]', '')
          $wh = Norm-Homoglyphs $wl
          $r = $wd.BoundingRect
          if ($wl -eq $qNorm) {
            Add-Match $wt $r.X $r.Y $r.Width $r.Height 100
          } elseif ($qCompact -and $wc -eq $qCompact) {
            Add-Match $wt $r.X $r.Y $r.Width $r.Height 94
          } elseif ($qHomo -and $wh -eq $qHomo) {
            Add-Match $wt $r.X $r.Y $r.Width $r.Height 90
          } elseif ($qNorm.Length -ge 3 -and ($wl.StartsWith($qNorm) -or ($qHomo.Length -ge 3 -and $wh.StartsWith($qHomo)))) {
            Add-Match $wt $r.X $r.Y $r.Width $r.Height 75
          } elseif ($qNorm.Length -ge 3 -and ($wl.Contains($qNorm) -or ($qHomo.Length -ge 3 -and $wh.Contains($qHomo)))) {
            Add-Match $wt $r.X $r.Y $r.Width $r.Height 60
          } elseif ($qNorm.Length -eq 2 -and ($wl.Contains($qNorm) -or ($qHomo.Length -eq 2 -and $wh.Contains($qHomo))) -and $wl.Length -le 4) {
            # Например "1Y," или "[1Y]"
            Add-Match $wt $r.X $r.Y $r.Width $r.Height 70
          }
        }
        # Также проверяем склейку 2 соседних слов (иногда OCR разбивает "1Y" на "1" + "Y"!)
        if ($qCompact.Length -ge 2) {
          for ($i = 0; $i -lt $words.Count - 1; $i++) {
            $w1 = $words[$i]; $w2 = $words[$i + 1]
            $gap = $w2.BoundingRect.X - ($w1.BoundingRect.X + $w1.BoundingRect.Width)
            if ($gap -gt 18) { continue }
            $pairRaw = (([string]$w1.Text).Trim() + ([string]$w2.Text).Trim())
            $pairLow = $pairRaw.ToLowerInvariant()
            $pairCmp = ($pairLow -replace '[^a-zа-я0-9]', '')
            $pairHomo = Norm-Homoglyphs $pairLow
            if ($pairLow -eq $qNorm -or ($qCompact -and $pairCmp -eq $qCompact) -or ($qHomo -and $pairHomo -eq $qHomo)) {
              $x1 = [Math]::Min($w1.BoundingRect.X, $w2.BoundingRect.X)
              $y1 = [Math]::Min($w1.BoundingRect.Y, $w2.BoundingRect.Y)
              $x2 = [Math]::Max($w1.BoundingRect.X + $w1.BoundingRect.Width, $w2.BoundingRect.X + $w2.BoundingRect.Width)
              $y2 = [Math]::Max($w1.BoundingRect.Y + $w1.BoundingRect.Height, $w2.BoundingRect.Y + $w2.BoundingRect.Height)
              Add-Match $pairRaw $x1 $y1 ($x2 - $x1) ($y2 - $y1) 95
            }
          }
        }
      } else {
        # Многословная фраза (например "Historical Data" или "Принять все")
        $n = $qTokens.Count
        if ($words.Count -ge $n) {
          for ($i = 0; $i -le $words.Count - $n; $i++) {
            $slice = $words[$i..($i + $n - 1)]
            $joined = (($slice | ForEach-Object { ([string]$_.Text).Trim() }) -join ' ')
            $jLow = $joined.ToLowerInvariant()
            $jCmp = ($jLow -replace '[^a-zа-я0-9]', '')
            $jHomo = Norm-Homoglyphs $jLow
            $score = 0
            if ($jLow -eq $qNorm) { $score = 100 }
            elseif ($qCompact -and $jCmp -eq $qCompact) { $score = 92 }
            elseif ($qHomo -and $jHomo -eq $qHomo) { $score = 88 }
            elseif ($jLow.Contains($qNorm) -or ($qHomo.Length -ge 4 -and $jHomo.Contains($qHomo))) { $score = 72 }
            if ($score -gt 0) {
              $x1 = 1e9; $y1 = 1e9; $x2 = 0.0; $y2 = 0.0
              foreach ($sw in $slice) {
                $sr = $sw.BoundingRect
                if ($sr.X -lt $x1) { $x1 = $sr.X }
                if ($sr.Y -lt $y1) { $y1 = $sr.Y }
                if (($sr.X + $sr.Width) -gt $x2) { $x2 = $sr.X + $sr.Width }
                if (($sr.Y + $sr.Height) -gt $y2) { $y2 = $sr.Y + $sr.Height }
              }
              Add-Match $joined $x1 $y1 ($x2 - $x1) ($y2 - $y1) $score
            }
          }
        }
      }
    }

    # Если уже нашли точное совпадение на первом языке — второй движок не гоняем
    if (($found | Where-Object { $_.score -ge 90 }).Count -gt 0) { break }
  }

  $sorted = @($found | Sort-Object -Property @{Expression='score';Descending=$true}, @{Expression='cy';Ascending=$true} | Select-Object -First 12)
  $parts = @()
  foreach ($m in $sorted) {
    $parts += ('{"text":"' + (Esc-Json $m.text) + '","cx":' + $m.cx + ',"cy":' + $m.cy + ',"w":' + $m.w + ',"h":' + $m.h + ',"score":' + $m.score + '}')
  }
  Write-Output ('{"ok":true,"matches":[' + ($parts -join ',') + ']}')
} catch {
  $errMsg = Esc-Json ($_.Exception.Message)
  Write-Output ('{"ok":false,"error":"' + $errMsg + '","matches":[]}')
}
