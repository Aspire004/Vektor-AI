# helpers/copilot-tracker-worker.ps1 — Warm persistent 0 RUB local C# camera & object tracker for Game Copilot
# PER_MONITOR_AWARE_V2 + StretchBlt + GetDIBits/LockBits (ZERO Bitmap.GetPixel), 10-25ms per tick.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Drawing

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public class VektorCopilotTracker {
  public const int W = 320;
  public const int H = 180;
  public const int SW = 160;
  public const int SH = 90;
  public const int TPL = 24;
  const int SRCCOPY = 0x00CC0020;
  const int COLORONCOLOR = 3;
  const int CURSOR_SHOWING = 0x00000001;

  [StructLayout(LayoutKind.Sequential)]
  struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  struct CURSORINFO {
    public int cbSize;
    public int flags;
    public IntPtr hCursor;
    public POINT ptScreenPos;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct BITMAPINFOHEADER {
    public uint biSize;
    public int biWidth;
    public int biHeight;
    public ushort biPlanes;
    public ushort biBitCount;
    public uint biCompression;
    public uint biSizeImage;
    public int biXPelsPerMeter;
    public int biYPelsPerMeter;
    public uint biClrUsed;
    public uint biClrImportant;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct BITMAPINFO {
    public BITMAPINFOHEADER bmiHeader;
    public uint bmiColors;
  }

  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO pci);
  [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
  [DllImport("user32.dll")] static extern IntPtr GetWindowDC(IntPtr hWnd);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hDC);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr hDC, int nWidth, int nHeight);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);
  [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr hdc, int mode);
  [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr hdcDest, int xDest, int yDest, int wDest, int hDest, IntPtr hdcSrc, int xSrc, int ySrc, int wSrc, int hSrc, int rop);
  [DllImport("gdi32.dll")] static extern int GetDIBits(IntPtr hdc, IntPtr hbm, uint start, uint cLines, [Out] byte[] lpvBits, ref BITMAPINFO lpbmi, uint usage);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hDC);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);

  public static void EnsureDpiAware() {
    try {
      // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
      if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
        SetProcessDPIAware();
      }
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }
  }

  // Persistent capture buffers (zero per-frame heap churn)
  readonly byte[] bgraBuf = new byte[W * H * 4];
  readonly float[] curLum = new float[W * H];
  readonly float[] curGrad = new float[W * H];
  readonly float[] curR = new float[W * H];
  readonly float[] curG = new float[W * H];
  readonly float[] curB = new float[W * H];

  readonly float[] smallLum = new float[SW * SH];
  readonly float[] smallGrad = new float[SW * SH];
  readonly float[] prevSmallLum = new float[SW * SH];
  readonly float[] prevSmallGrad = new float[SW * SH];
  bool hasPrevSmall = false;

  // Object 24x24 template (gradient + luminance + RGB)
  readonly float[] tplGrad = new float[TPL * TPL];
  readonly float[] tplLum = new float[TPL * TPL];
  readonly float[] tplR = new float[TPL * TPL];
  readonly float[] tplG = new float[TPL * TPL];
  readonly float[] tplB = new float[TPL * TPL];
  float tplGradNorm = 0f;
  float tplLumNorm = 0f;
  bool initialized = false;

  // Physical display rect & target state in 320x180 coordinates
  int physX = 0, physY = 0, physW = 1920, physH = 1080;
  long sourceHwndVal = 0;
  double initW = 30, initH = 30;
  double curCx = 160, curCy = 90, curW = 30, curH = 30;
  double estCx = 160, estCy = 90;

  bool CaptureScreenToBgra(int rx, int ry, int rw, int rh) {
    IntPtr desk = GetDesktopWindow();
    IntPtr srcDc = GetWindowDC(desk);
    if (srcDc == IntPtr.Zero) return false;
    IntPtr dstDc = IntPtr.Zero;
    IntPtr hBmp = IntPtr.Zero;
    IntPtr old = IntPtr.Zero;
    try {
      dstDc = CreateCompatibleDC(srcDc);
      hBmp = CreateCompatibleBitmap(srcDc, W, H);
      if (dstDc == IntPtr.Zero || hBmp == IntPtr.Zero) return false;
      old = SelectObject(dstDc, hBmp);
      SetStretchBltMode(dstDc, COLORONCOLOR);
      StretchBlt(dstDc, 0, 0, W, H, srcDc, rx, ry, rw, rh, SRCCOPY);
      SelectObject(dstDc, old);
      old = IntPtr.Zero;

      BITMAPINFO bmi = new BITMAPINFO();
      bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
      bmi.bmiHeader.biWidth = W;
      bmi.bmiHeader.biHeight = -H; // top-down
      bmi.bmiHeader.biPlanes = 1;
      bmi.bmiHeader.biBitCount = 32;
      bmi.bmiHeader.biCompression = 0; // BI_RGB
      int lines = GetDIBits(dstDc, hBmp, 0, (uint)H, bgraBuf, ref bmi, 0);
      return lines > 0;
    } finally {
      if (old != IntPtr.Zero && dstDc != IntPtr.Zero) SelectObject(dstDc, old);
      if (hBmp != IntPtr.Zero) DeleteObject(hBmp);
      if (dstDc != IntPtr.Zero) DeleteDC(dstDc);
      ReleaseDC(desk, srcDc);
    }
  }

  bool LoadImageToBgra(string path) {
    using (var raw = new Bitmap(path))
    using (var scaled = new Bitmap(W, H, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Graphics.FromImage(scaled)) {
        g.InterpolationMode = InterpolationMode.Bilinear;
        g.DrawImage(raw, 0, 0, W, H);
      }
      BitmapData bd = scaled.LockBits(new Rectangle(0, 0, W, H), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      try {
        Marshal.Copy(bd.Scan0, bgraBuf, 0, W * H * 4);
      } finally {
        scaled.UnlockBits(bd);
      }
    }
    return true;
  }

  void ComputeFeatures() {
    for (int i = 0, p = 0; i < W * H; i++, p += 4) {
      float b = bgraBuf[p];
      float g = bgraBuf[p + 1];
      float r = bgraBuf[p + 2];
      curB[i] = b;
      curG[i] = g;
      curR[i] = r;
      curLum[i] = 0.299f * r + 0.587f * g + 0.114f * b;
    }
    // Fast Sobel edge magnitude on 320x180
    Array.Clear(curGrad, 0, curGrad.Length);
    for (int y = 1; y < H - 1; y++) {
      int r0 = (y - 1) * W;
      int r1 = y * W;
      int r2 = (y + 1) * W;
      for (int x = 1; x < W - 1; x++) {
        float gx = -curLum[r0 + x - 1] + curLum[r0 + x + 1]
                   - 2f * curLum[r1 + x - 1] + 2f * curLum[r1 + x + 1]
                   - curLum[r2 + x - 1] + curLum[r2 + x + 1];
        float gy = -curLum[r0 + x - 1] - 2f * curLum[r0 + x] - curLum[r0 + x + 1]
                   + curLum[r2 + x - 1] + 2f * curLum[r2 + x] + curLum[r2 + x + 1];
        curGrad[r1 + x] = (Math.Abs(gx) + Math.Abs(gy)) * 0.25f;
      }
    }
    // Downsample 2x2 into 160x90 for camera motion estimation
    for (int sy = 0; sy < SH; sy++) {
      int y0 = sy * 2;
      int row0 = y0 * W;
      int row1 = (y0 + 1) * W;
      int sOff = sy * SW;
      for (int sx = 0; sx < SW; sx++) {
        int x0 = sx * 2;
        smallLum[sOff + sx] = 0.25f * (curLum[row0 + x0] + curLum[row0 + x0 + 1] + curLum[row1 + x0] + curLum[row1 + x0 + 1]);
        smallGrad[sOff + sx] = 0.25f * (curGrad[row0 + x0] + curGrad[row0 + x0 + 1] + curGrad[row1 + x0] + curGrad[row1 + x0 + 1]);
      }
    }
  }

  void CopySmallToPrev() {
    Buffer.BlockCopy(smallLum, 0, prevSmallLum, 0, SW * SH * sizeof(float));
    Buffer.BlockCopy(smallGrad, 0, prevSmallGrad, 0, SW * SH * sizeof(float));
    hasPrevSmall = true;
  }

  void ExtractTemplate(double x1, double y1, double x2, double y2) {
    double bw = Math.Max(6.0, x2 - x1);
    double bh = Math.Max(6.0, y2 - y1);
    float meanG = 0f, meanL = 0f;
    for (int ty = 0; ty < TPL; ty++) {
      double fy = y1 + ((ty + 0.5) / TPL) * bh;
      int iy = Math.Max(0, Math.Min(H - 1, (int)Math.Round(fy)));
      int rowOff = iy * W;
      for (int tx = 0; tx < TPL; tx++) {
        double fx = x1 + ((tx + 0.5) / TPL) * bw;
        int ix = Math.Max(0, Math.Min(W - 1, (int)Math.Round(fx)));
        int idx = rowOff + ix;
        int ti = ty * TPL + tx;
        tplGrad[ti] = curGrad[idx];
        tplLum[ti] = curLum[idx];
        tplR[ti] = curR[idx];
        tplG[ti] = curG[idx];
        tplB[ti] = curB[idx];
        meanG += tplGrad[ti];
        meanL += tplLum[ti];
      }
    }
    int n = TPL * TPL;
    meanG /= n;
    meanL /= n;
    float sumG2 = 0f, sumL2 = 0f;
    for (int i = 0; i < n; i++) {
      tplGrad[i] -= meanG;
      tplLum[i] -= meanL;
      sumG2 += tplGrad[i] * tplGrad[i];
      sumL2 += tplLum[i] * tplLum[i];
    }
    tplGradNorm = (float)Math.Sqrt(sumG2);
    tplLumNorm = (float)Math.Sqrt(sumL2);
  }

  void EstimateCameraShift(out double camDx320, out double camDy320) {
    camDx320 = 0;
    camDy320 = 0;
    if (!hasPrevSmall) return;

    // 12 well-distributed patches (16x12) on 160x90
    int[] pxs = new int[] { 12, 48, 84, 120, 12, 48, 84, 120, 12, 48, 84, 120 };
    int[] pys = new int[] { 10, 10, 10, 10,  38, 38, 38, 38,  66, 66, 66, 66 };
    const int pw = 16, ph = 12;

    // Precompute gradient energy & luminance variance per patch; only textured patches vote
    bool[] active = new bool[12];
    int activeCnt = 0;
    for (int p = 0; p < 12; p++) {
      float sumE = 0f;
      for (int y = 0; y < ph; y += 2) {
        int ro = (pys[p] + y) * SW + pxs[p];
        for (int x = 0; x < pw; x += 2) sumE += prevSmallGrad[ro + x];
      }
      if (sumE > 28f) { active[p] = true; activeCnt++; }
    }
    if (activeCnt < 2) {
      for (int p = 0; p < 12; p++) active[p] = true;
      activeCnt = 12;
    }
    int minRequired = Math.Max(2, Math.Min(4, (activeCnt + 1) / 2));

    // Normalized similarity (NCC on luminance + gradient similarity) — immune to flat-background cheating!
    Func<int, int, int, float> evalShift = (int dx, int dy, int step) => {
      float totalScore = 0f;
      int used = 0;
      for (int p = 0; p < 12; p++) {
        if (!active[p]) continue;
        int nx = pxs[p] + dx;
        int ny = pys[p] + dy;
        if (nx < 1 || ny < 1 || nx + pw >= SW - 1 || ny + ph >= SH - 1) continue;

        float s1 = 0f, s2 = 0f, s11 = 0f, s22 = 0f, s12 = 0f;
        float g1 = 0f, g2 = 0f, g11 = 0f, g22 = 0f, g12 = 0f;
        int cnt = 0;
        for (int y = 0; y < ph; y += step) {
          int o1 = (pys[p] + y) * SW + pxs[p];
          int o2 = (ny + y) * SW + nx;
          for (int x = 0; x < pw; x += step) {
            float l1 = prevSmallLum[o1 + x], l2 = smallLum[o2 + x];
            s1 += l1; s2 += l2; s11 += l1 * l1; s22 += l2 * l2; s12 += l1 * l2;
            float e1 = prevSmallGrad[o1 + x], e2 = smallGrad[o2 + x];
            g1 += e1; g2 += e2; g11 += e1 * e1; g22 += e2 * e2; g12 += e1 * e2;
            cnt++;
          }
        }
        float inv = 1f / Math.Max(1, cnt);
        float v1 = Math.Max(0f, s11 - s1 * s1 * inv);
        float v2 = Math.Max(0f, s22 - s2 * s2 * inv);
        float nccL = (v1 > 1f && v2 > 1f) ? ((s12 - s1 * s2 * inv) / (float)Math.Sqrt(v1 * v2)) : 0f;

        float gv1 = Math.Max(0f, g11 - g1 * g1 * inv);
        float gv2 = Math.Max(0f, g22 - g2 * g2 * inv);
        float nccG = (gv1 > 0.5f && gv2 > 0.5f) ? ((g12 - g1 * g2 * inv) / (float)Math.Sqrt(gv1 * gv2)) : 0f;

        totalScore += 0.55f * nccL + 0.45f * nccG;
        used++;
      }
      if (used < minRequired) return -2f;
      // Gentle bonus for more overlapping patches + slight stability preference near (0,0) on ties
      return (totalScore / used) + Math.Min(used, 8) * 0.008f - (Math.Abs(dx) + Math.Abs(dy)) * 0.0003f;
    };

    int bestDx = 0, bestDy = 0;
    float bestScore = -2f;

    // Stage 1: Coarse scan dx in [-56..56], dy in [-32..32], step 4
    for (int dy = -32; dy <= 32; dy += 4) {
      for (int dx = -56; dx <= 56; dx += 4) {
        float sc = evalShift(dx, dy, 2);
        if (sc > bestScore) { bestScore = sc; bestDx = dx; bestDy = dy; }
      }
    }

    // Stage 2: Fine refinement +/-4 around coarse peak, step 1
    if (bestScore > 0.25f) {
      int cDx = bestDx, cDy = bestDy;
      bestScore = -2f;
      for (int dy = cDy - 4; dy <= cDy + 4; dy++) {
        for (int dx = cDx - 4; dx <= cDx + 4; dx++) {
          float sc = evalShift(dx, dy, 1);
          if (sc > bestScore) { bestScore = sc; bestDx = dx; bestDy = dy; }
        }
      }
    } else {
      bestDx = 0; bestDy = 0;
    }

    camDx320 = bestDx * 2.0;
    camDy320 = bestDy * 2.0;
  }

  float EvalTemplateAt(double cx, double cy, double bw, double bh, int stride) {
    double x1 = cx - bw * 0.5;
    double y1 = cy - bh * 0.5;
    if (x1 < -bw * 0.25 || y1 < -bh * 0.25 || x1 + bw > W + bw * 0.25 || y1 + bh > H + bh * 0.25) return -1f;

    float sumG = 0f, sumL = 0f, sumTG = 0f, sumTL = 0f;
    float dotG = 0f, dotL = 0f;
    float sumG2 = 0f, sumL2 = 0f;
    float sumTG2 = 0f, sumTL2 = 0f;
    float rgbDiff = 0f;
    int cnt = 0;

    for (int ty = 0; ty < TPL; ty += stride) {
      int iy = (int)Math.Round(y1 + ((ty + 0.5) / TPL) * bh);
      if (iy < 0) iy = 0; else if (iy >= H) iy = H - 1;
      int rowOff = iy * W;
      int tRow = ty * TPL;
      for (int tx = 0; tx < TPL; tx += stride) {
        int ix = (int)Math.Round(x1 + ((tx + 0.5) / TPL) * bw);
        if (ix < 0) ix = 0; else if (ix >= W) ix = W - 1;
        int idx = rowOff + ix;
        int ti = tRow + tx;

        float cg = curGrad[idx];
        float cl = curLum[idx];
        float tg = tplGrad[ti];
        float tl = tplLum[ti];
        sumG += cg; sumL += cl;
        sumTG += tg; sumTL += tl;
        sumG2 += cg * cg; sumL2 += cl * cl;
        sumTG2 += tg * tg; sumTL2 += tl * tl;
        dotG += tg * cg;
        dotL += tl * cl;

        rgbDiff += Math.Abs(curR[idx] - tplR[ti]) + Math.Abs(curG[idx] - tplG[ti]) + Math.Abs(curB[idx] - tplB[ti]);
        cnt++;
      }
    }
    if (cnt <= 4) return -1f;

    float invN = 1f / cnt;
    float varG = Math.Max(0f, sumG2 - sumG * sumG * invN);
    float varTG = Math.Max(0f, sumTG2 - sumTG * sumTG * invN);
    float varL = Math.Max(0f, sumL2 - sumL * sumL * invN);
    float varTL = Math.Max(0f, sumTL2 - sumTL * sumTL * invN);

    float covG = dotG - sumTG * sumG * invN;
    float covL = dotL - sumTL * sumL * invN;
    float nccG = (varTG > 1e-2f && varG > 1e-2f) ? (covG / (float)Math.Sqrt(varTG * varG)) : 0f;
    float nccL = (varTL > 1e-2f && varL > 1e-2f) ? (covL / (float)Math.Sqrt(varTL * varL)) : 0f;
    if (nccG < 0f) nccG = 0f; else if (nccG > 1f) nccG = 1f;
    if (nccL < 0f) nccL = 0f; else if (nccL > 1f) nccL = 1f;

    float meanRgb = rgbDiff / (cnt * 3f);
    float colorSim = Math.Max(0f, 1f - meanRgb / 96f);

    if (tplGradNorm < 25f) {
      return 0.52f * nccL + 0.48f * colorSim;
    }
    return 0.45f * nccG + 0.30f * nccL + 0.25f * colorSim;
  }

  public string InitFromScreen(int px, int py, int pw, int ph, double nx1, double ny1, double nx2, double ny2, long srcHwnd) {
    var sw = Stopwatch.StartNew();
    physX = px; physY = py;
    physW = Math.Max(64, pw);
    physH = Math.Max(64, ph);
    sourceHwndVal = srcHwnd;
    hasPrevSmall = false;

    if (!CaptureScreenToBgra(physX, physY, physW, physH)) {
      return "{\"ok\":false,\"error\":\"BitBlt capture failed\"}";
    }
    ComputeFeatures();
    CopySmallToPrev();

    double x1 = Math.Max(0, Math.Min(W - 4, (nx1 / 1000.0) * W));
    double y1 = Math.Max(0, Math.Min(H - 4, (ny1 / 1000.0) * H));
    double x2 = Math.Max(x1 + 4, Math.Min(W, (nx2 / 1000.0) * W));
    double y2 = Math.Max(y1 + 4, Math.Min(H, (ny2 / 1000.0) * H));
    initW = x2 - x1;
    initH = y2 - y1;
    curW = initW; curH = initH;
    curCx = (x1 + x2) * 0.5;
    curCy = (y1 + y2) * 0.5;
    estCx = curCx; estCy = curCy;
    ExtractTemplate(x1, y1, x2, y2);
    initialized = true;
    sw.Stop();
    return string.Format(System.Globalization.CultureInfo.InvariantCulture,
      "{{\"ok\":true,\"init\":true,\"elapsedMs\":{0}}}", sw.ElapsedMilliseconds);
  }

  string TrackCurrentBuffer(bool checkWindow, bool checkCursor, Stopwatch sw) {
    if (!initialized) {
      return "{\"ok\":false,\"error\":\"Tracker not initialized\"}";
    }
    if (checkWindow && sourceHwndVal != 0) {
      IntPtr fg = GetForegroundWindow();
      if (fg != IntPtr.Zero && fg.ToInt64() != sourceHwndVal) {
        sw.Stop();
        return string.Format(System.Globalization.CultureInfo.InvariantCulture,
          "{{\"ok\":true,\"windowChanged\":true,\"found\":false,\"elapsedMs\":{0}}}", sw.ElapsedMilliseconds);
      }
    }

    ComputeFeatures();
    double camDx320, camDy320;
    EstimateCameraShift(out camDx320, out camDy320);
    CopySmallToPrev();

    double predCx = estCx + camDx320;
    double predCy = estCy + camDy320;

    // Stage 1: Coarse search around camera-predicted position (+/-48x, +/-32y in 320x180)
    double bestCx = predCx, bestCy = predCy;
    float bestScore = -1f;
    double minSx = Math.Max(curW * 0.3, predCx - 48);
    double maxSx = Math.Min(W - curW * 0.3, predCx + 48);
    double minSy = Math.Max(curH * 0.3, predCy - 32);
    double maxSy = Math.Min(H - curH * 0.3, predCy + 32);

    for (double cy = minSy; cy <= maxSy; cy += 3.0) {
      for (double cx = minSx; cx <= maxSx; cx += 3.0) {
        float sc = EvalTemplateAt(cx, cy, curW, curH, 2);
        if (sc > bestScore) { bestScore = sc; bestCx = cx; bestCy = cy; }
      }
    }

    // Stage 1b: Fast wide fallback scan (step 5) if local peak is weak (< 0.62)
    if (bestScore < 0.62f) {
      double wx0 = Math.Max(8, curW * 0.35), wx1 = Math.Min(W - 8, W - curW * 0.35);
      double wy0 = Math.Max(8, curH * 0.35), wy1 = Math.Min(H - 8, H - curH * 0.35);
      for (double cy = wy0; cy <= wy1; cy += 5.0) {
        for (double cx = wx0; cx <= wx1; cx += 5.0) {
          float sc = EvalTemplateAt(cx, cy, curW, curH, 2);
          if (sc > bestScore) { bestScore = sc; bestCx = cx; bestCy = cy; }
        }
      }
    }

    // Stage 2: Fine 1px multi-scale (0.88x, 1.00x, 1.14x) refinement around best coarse match
    double fineCx = bestCx, fineCy = bestCy, fineW = curW, fineH = curH;
    float fineBest = -1f;
    double[] scales = new double[] { 0.88, 1.0, 1.14 };
    foreach (double scMul in scales) {
      double tw = Math.Max(8.0, Math.Min(W * 0.85, initW * scMul));
      double th = Math.Max(8.0, Math.Min(H * 0.85, initH * scMul));
      for (int dy = -4; dy <= 4; dy++) {
        double cy = bestCy + dy;
        for (int dx = -4; dx <= 4; dx++) {
          double cx = bestCx + dx;
          float sc = EvalTemplateAt(cx, cy, tw, th, 1);
          if (sc > fineBest) {
            fineBest = sc;
            fineCx = cx; fineCy = cy;
            fineW = tw; fineH = th;
          }
        }
      }
    }

    bool found = fineBest >= 0.56f;
    string offscreenDir = "";
    if (found) {
      curCx = fineCx; curCy = fineCy;
      curW = fineW; curH = fineH;
      estCx = fineCx; estCy = fineCy;
    } else {
      estCx = predCx;
      estCy = predCy;
      if (estCx < 14) offscreenDir = "left";
      else if (estCx > W - 14) offscreenDir = "right";
      else if (estCy < 12) offscreenDir = "top";
      else if (estCy > H - 12) offscreenDir = "bottom";
    }

    bool cursorHidden = false;
    int aimX = 500, aimY = 500;
    if (checkCursor) {
      CURSORINFO ci = new CURSORINFO();
      ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
      if (GetCursorInfo(ref ci)) {
        cursorHidden = (ci.flags & CURSOR_SHOWING) == 0;
        if (!cursorHidden) {
          aimX = Math.Max(0, Math.Min(1000, (int)Math.Round((ci.ptScreenPos.X - physX) * 1000.0 / physW)));
          aimY = Math.Max(0, Math.Min(1000, (int)Math.Round((ci.ptScreenPos.Y - physY) * 1000.0 / physH)));
        }
      }
    }

    int ox1 = Math.Max(0, Math.Min(1000, (int)Math.Round(((curCx - curW * 0.5) / W) * 1000.0)));
    int oy1 = Math.Max(0, Math.Min(1000, (int)Math.Round(((curCy - curH * 0.5) / H) * 1000.0)));
    int ox2 = Math.Max(ox1 + 2, Math.Min(1000, (int)Math.Round(((curCx + curW * 0.5) / W) * 1000.0)));
    int oy2 = Math.Max(oy1 + 2, Math.Min(1000, (int)Math.Round(((curCy + curH * 0.5) / H) * 1000.0)));
    double camDxNorm = Math.Round((camDx320 / W) * 1000.0, 2);
    double camDyNorm = Math.Round((camDy320 / H) * 1000.0, 2);

    sw.Stop();
    return string.Format(System.Globalization.CultureInfo.InvariantCulture,
      "{{\"ok\":true,\"found\":{0},\"score\":{1:F3},\"x1\":{2},\"y1\":{3},\"x2\":{4},\"y2\":{5},\"camDx\":{6},\"camDy\":{7},\"offscreenDir\":\"{8}\",\"cursorHidden\":{9},\"aimX\":{10},\"aimY\":{11},\"windowChanged\":false,\"elapsedMs\":{12}}}",
      found ? "true" : "false",
      Math.Max(0f, fineBest),
      ox1, oy1, ox2, oy2,
      camDxNorm, camDyNorm,
      offscreenDir,
      cursorHidden ? "true" : "false",
      aimX, aimY,
      sw.ElapsedMilliseconds);
  }

  public string TrackScreen() {
    var sw = Stopwatch.StartNew();
    if (!CaptureScreenToBgra(physX, physY, physW, physH)) {
      return "{\"ok\":false,\"error\":\"BitBlt capture failed\"}";
    }
    return TrackCurrentBuffer(true, true, sw);
  }

  public string TestPair(string img1Path, string img2Path, double nx1, double ny1, double nx2, double ny2) {
    hasPrevSmall = false;
    LoadImageToBgra(img1Path);
    ComputeFeatures();
    CopySmallToPrev();

    double x1 = Math.Max(0, Math.Min(W - 4, (nx1 / 1000.0) * W));
    double y1 = Math.Max(0, Math.Min(H - 4, (ny1 / 1000.0) * H));
    double x2 = Math.Max(x1 + 4, Math.Min(W, (nx2 / 1000.0) * W));
    double y2 = Math.Max(y1 + 4, Math.Min(H, (ny2 / 1000.0) * H));
    initW = x2 - x1;
    initH = y2 - y1;
    curW = initW; curH = initH;
    curCx = (x1 + x2) * 0.5;
    curCy = (y1 + y2) * 0.5;
    estCx = curCx; estCy = curCy;
    ExtractTemplate(x1, y1, x2, y2);
    initialized = true;

    LoadImageToBgra(img2Path);
    var sw = Stopwatch.StartNew();
    return TrackCurrentBuffer(false, false, sw);
  }
}
"@

[VektorCopilotTracker]::EnsureDpiAware()
$tracker = New-Object VektorCopilotTracker

[Console]::Out.WriteLine('{"ready":true,"worker":"copilot-tracker"}')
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
  if ($trimmed.StartsWith('INIT ')) {
    try {
      $p = $trimmed.Substring(5).Trim().Split(' ', [System.StringSplitOptions]::RemoveEmptyEntries)
      $px = [int]$p[0]; $py = [int]$p[1]; $pw = [int]$p[2]; $ph = [int]$p[3]
      $x1 = [double]::Parse($p[4], [System.Globalization.CultureInfo]::InvariantCulture)
      $y1 = [double]::Parse($p[5], [System.Globalization.CultureInfo]::InvariantCulture)
      $x2 = [double]::Parse($p[6], [System.Globalization.CultureInfo]::InvariantCulture)
      $y2 = [double]::Parse($p[7], [System.Globalization.CultureInfo]::InvariantCulture)
      $hwnd = if ($p.Length -ge 9 -and $p[8] -match '^\d+$') { [long]$p[8] } else { 0L }
      $out = $tracker.InitFromScreen($px, $py, $pw, $ph, $x1, $y1, $x2, $y2, $hwnd)
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    } catch {
      $err = @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($err)
      [Console]::Out.Flush()
    }
    continue
  }
  if ($trimmed -eq 'TRACK') {
    try {
      $out = $tracker.TrackScreen()
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    } catch {
      $err = @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($err)
      [Console]::Out.Flush()
    }
    continue
  }
  if ($trimmed.StartsWith('TEST_PAIR ')) {
    try {
      # Format: TEST_PAIR img1Path|img2Path|x1|y1|x2|y2  OR  space-separated without spaces in paths
      $rest = $trimmed.Substring(10).Trim()
      $p = if ($rest.Contains('|')) { $rest.Split('|') } else { $rest.Split(' ', [System.StringSplitOptions]::RemoveEmptyEntries) }
      $img1 = $p[0].Trim()
      $img2 = $p[1].Trim()
      $x1 = [double]::Parse($p[2].Trim(), [System.Globalization.CultureInfo]::InvariantCulture)
      $y1 = [double]::Parse($p[3].Trim(), [System.Globalization.CultureInfo]::InvariantCulture)
      $x2 = [double]::Parse($p[4].Trim(), [System.Globalization.CultureInfo]::InvariantCulture)
      $y2 = [double]::Parse($p[5].Trim(), [System.Globalization.CultureInfo]::InvariantCulture)
      $out = $tracker.TestPair($img1, $img2, $x1, $y1, $x2, $y2)
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    } catch {
      $err = @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($err)
      [Console]::Out.Flush()
    }
    continue
  }
  [Console]::Out.WriteLine('{"ok":false,"error":"Unknown command"}')
  [Console]::Out.Flush()
}
