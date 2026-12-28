"use strict";

// helpers/copilot-image.js — Быстрая локальная обработка кадров в памяти для ИИ-штурмана 2.0 («Снайпер»)
// 0 внешних npm-зависимостей: чистая работа с BGRA-буферами Electron nativeImage (~15–25 мс, 0 ₽).
// - Анализ яркости + Smart Shadow Lift (нелинейная LUT-кривая только для теней) + мягкий unsharp 3x3
// - Вырезка Zoom-In в lossless PNG из оригинального fullPngBuffer
// - Нарезка 2x2 перекрывающихся квадрантов (15% overlap)
// - Маска исключения (полупрозрачное затемнение + красный крест X) для «Не туда — ищи ещё»
// - DPI-точный пересчёт координат crop -> display, zoom -> crop -> display, tile -> crop -> display

const DARK_LUMA_THRESHOLD = 68;
const ZOOM_PAD_FACTOR = 2.6;
const ZOOM_MIN_SIDE_PX = 360;
const ZOOM_MAX_SIDE_PX = 768;
const TILE_OVERLAP_RATIO = 0.15;
const TILE_MAX_WIDTH_PX = 1024;
const WINDOW_CROP_MIN_AREA_RATIO = 0.15;
const WINDOW_CROP_MAX_AREA_RATIO = 0.92;

const SYSTEM_SCREEN_QUERY_RE = /(?:панел[ьи]\s+задач|рабоч(?:ий|его|ем)\s+стол|тре[йяе]|системн\w*\s+лоток|друго[емй]\s+окн|на\s+втором\s+монитор|весь\s+экран|весь\s+монитор|часы\s+справа\s+внизу|кнопк[ауи]\s+пуск|taskbar|system\s+tray|desktop)/i;

function clampInt(v, min, max) {
  const n = Math.round(Number(v) || 0);
  return Math.max(min, Math.min(max, n));
}

function clamp1000(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1000, n));
}

function queryMentionsSystemOrDesktop(questionText = "") {
  const q = String(questionText || "").trim();
  if (!q) return false;
  return SYSTEM_SCREEN_QUERY_RE.test(q);
}

/**
 * Вычисляет физический прямоугольник клиентской области окна (относительно верхнего левого угла активного монитора).
 * Возвращает { shouldCrop, cropRectPhys, areaRatio, reason }.
 * displayPhysRect: { x, y, width, height } (x/y могут быть отрицательными для левого/верхнего монитора!)
 * clientRectPhys:  { x, y, width, height } (физические экранные координаты из ForegroundHelper --get-full)
 */
function computeWindowCropRectPhys({
  clientRectPhys = null,
  displayPhysRect = null,
  isOwnWindow = false,
  isVisible = true,
  questionText = ""
} = {}) {
  const disp = displayPhysRect && Number(displayPhysRect.width) > 0 && Number(displayPhysRect.height) > 0
    ? {
        x: Math.round(Number(displayPhysRect.x) || 0),
        y: Math.round(Number(displayPhysRect.y) || 0),
        width: Math.round(Number(displayPhysRect.width)),
        height: Math.round(Number(displayPhysRect.height))
      }
    : { x: 0, y: 0, width: 1920, height: 1080 };

  const fullLocal = { x: 0, y: 0, width: disp.width, height: disp.height };

  if (isOwnWindow) return { shouldCrop: false, cropRectPhys: fullLocal, areaRatio: 1, reason: "own_window" };
  if (!isVisible) return { shouldCrop: false, cropRectPhys: fullLocal, areaRatio: 1, reason: "not_visible" };
  if (queryMentionsSystemOrDesktop(questionText)) {
    return { shouldCrop: false, cropRectPhys: fullLocal, areaRatio: 1, reason: "system_query" };
  }
  if (!clientRectPhys || !(Number(clientRectPhys.width) > 32) || !(Number(clientRectPhys.height) > 32)) {
    return { shouldCrop: false, cropRectPhys: fullLocal, areaRatio: 1, reason: "no_client_rect" };
  }

  const cLeft = Math.round(Number(clientRectPhys.x) || 0);
  const cTop = Math.round(Number(clientRectPhys.y) || 0);
  const cRight = cLeft + Math.round(Number(clientRectPhys.width));
  const cBottom = cTop + Math.round(Number(clientRectPhys.height));

  const dLeft = disp.x;
  const dTop = disp.y;
  const dRight = disp.x + disp.width;
  const dBottom = disp.y + disp.height;

  const ix1 = Math.max(dLeft, cLeft);
  const iy1 = Math.max(dTop, cTop);
  const ix2 = Math.min(dRight, cRight);
  const iy2 = Math.min(dBottom, cBottom);
  const iw = ix2 - ix1;
  const ih = iy2 - iy1;
  if (iw < 120 || ih < 90) {
    return { shouldCrop: false, cropRectPhys: fullLocal, areaRatio: 0, reason: "too_small_intersection" };
  }

  const dispArea = Math.max(1, disp.width * disp.height);
  const areaRatio = (iw * ih) / dispArea;
  const cropLocal = {
    x: ix1 - dLeft,
    y: iy1 - dTop,
    width: iw,
    height: ih
  };

  if (areaRatio < WINDOW_CROP_MIN_AREA_RATIO) {
    return { shouldCrop: false, cropRectPhys: fullLocal, areaRatio, reason: "area_below_15pct" };
  }
  if (areaRatio > WINDOW_CROP_MAX_AREA_RATIO) {
    return { shouldCrop: false, cropRectPhys: fullLocal, areaRatio, reason: "fullscreen_or_borderless" };
  }

  return {
    shouldCrop: true,
    cropRectPhys: cropLocal,
    areaRatio: Math.round(areaRatio * 1000) / 1000,
    reason: "window_crop"
  };
}

/**
 * Обратный пересчёт координат [0..1000] из подпрямоугольника subRectPhys обратно в [0..1000] родителя/монитора.
 * Работает для цепочек:
 *   - crop -> display:  mapSubRectBoxToDisplay1000(boxInCrop, windowCropPhys, displayPhysSize)
 *   - zoom -> display:  mapSubRectBoxToDisplay1000(boxInZoom, zoomRectPhys, displayPhysSize)
 *   - zoom -> crop -> display: двойной вызов (zoomRectInCrop -> cropPhysSize, затем cropPhys -> displayPhysSize)
 *   - tile -> crop -> display: аналогично
 */
function mapSubRectBoxToDisplay1000(box1000, subRectPhys, displayPhysSize) {
  if (!box1000 || typeof box1000 !== "object") return null;
  const x1 = Number(box1000.x1);
  const y1 = Number(box1000.y1);
  const x2 = Number(box1000.x2);
  const y2 = Number(box1000.y2);
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;

  const dw = Math.max(1, Number(displayPhysSize && displayPhysSize.width) || 1920);
  const dh = Math.max(1, Number(displayPhysSize && displayPhysSize.height) || 1080);
  const sub = subRectPhys && Number(subRectPhys.width) > 0 && Number(subRectPhys.height) > 0
    ? {
        x: Number(subRectPhys.x) || 0,
        y: Number(subRectPhys.y) || 0,
        width: Number(subRectPhys.width),
        height: Number(subRectPhys.height)
      }
    : { x: 0, y: 0, width: dw, height: dh };

  const px1 = sub.x + (Math.min(x1, x2) / 1000) * sub.width;
  const py1 = sub.y + (Math.min(y1, y2) / 1000) * sub.height;
  const px2 = sub.x + (Math.max(x1, x2) / 1000) * sub.width;
  const py2 = sub.y + (Math.max(y1, y2) / 1000) * sub.height;

  const nx1 = clamp1000((px1 / dw) * 1000);
  const ny1 = clamp1000((py1 / dh) * 1000);
  const nx2 = Math.max(nx1 + 2, clamp1000((px2 / dw) * 1000));
  const ny2 = Math.max(ny1 + 2, clamp1000((py2 / dh) * 1000));
  return {
    x1: Math.min(nx1, 998),
    y1: Math.min(ny1, 998),
    x2: Math.min(1000, nx2),
    y2: Math.min(1000, ny2)
  };
}

/**
 * Прямой пересчёт координат из [0..1000] полного монитора в [0..1000] конкретного подпрямоугольника subRectPhys.
 * Возвращает null, если прямоугольник лежит полностью вне subRectPhys.
 */
function mapDisplayBoxToSubRect1000(displayBox1000, subRectPhys, displayPhysSize) {
  if (!displayBox1000 || typeof displayBox1000 !== "object") return null;
  const dw = Math.max(1, Number(displayPhysSize && displayPhysSize.width) || 1920);
  const dh = Math.max(1, Number(displayPhysSize && displayPhysSize.height) || 1080);
  const sub = subRectPhys && Number(subRectPhys.width) > 0 && Number(subRectPhys.height) > 0
    ? subRectPhys
    : { x: 0, y: 0, width: dw, height: dh };

  const px1 = (Math.min(Number(displayBox1000.x1), Number(displayBox1000.x2)) / 1000) * dw;
  const py1 = (Math.min(Number(displayBox1000.y1), Number(displayBox1000.y2)) / 1000) * dh;
  const px2 = (Math.max(Number(displayBox1000.x1), Number(displayBox1000.x2)) / 1000) * dw;
  const py2 = (Math.max(Number(displayBox1000.y1), Number(displayBox1000.y2)) / 1000) * dh;

  const ix1 = Math.max(sub.x, px1);
  const iy1 = Math.max(sub.y, py1);
  const ix2 = Math.min(sub.x + sub.width, px2);
  const iy2 = Math.min(sub.y + sub.height, py2);
  if (ix2 - ix1 < 2 || iy2 - iy1 < 2) return null;

  return {
    x1: clamp1000(((ix1 - sub.x) / sub.width) * 1000),
    y1: clamp1000(((iy1 - sub.y) / sub.height) * 1000),
    x2: clamp1000(((ix2 - sub.x) / sub.width) * 1000),
    y2: clamp1000(((iy2 - sub.y) / sub.height) * 1000)
  };
}

/**
 * Переводит абсолютный физический прямоугольник элемента (например, из WinGuiAgent ui_tree)
 * в [0..1000] относительно текущего рабочего кадра (displayPhysRect + subRectPhys).
 */
function mapAbsolutePhysRectToFrame1000(absRectPhys, displayPhysRect, frameSubRectPhys) {
  if (!absRectPhys || !displayPhysRect) return null;
  const frame = frameSubRectPhys && frameSubRectPhys.width > 0 && frameSubRectPhys.height > 0
    ? frameSubRectPhys
    : { x: 0, y: 0, width: displayPhysRect.width, height: displayPhysRect.height };
  const frameAbsX = (Number(displayPhysRect.x) || 0) + (Number(frame.x) || 0);
  const frameAbsY = (Number(displayPhysRect.y) || 0) + (Number(frame.y) || 0);

  const ax1 = Number(absRectPhys.x);
  const ay1 = Number(absRectPhys.y);
  const ax2 = ax1 + Number(absRectPhys.width);
  const ay2 = ay1 + Number(absRectPhys.height);
  if (![ax1, ay1, ax2, ay2].every(Number.isFinite)) return null;

  const ix1 = Math.max(frameAbsX, ax1);
  const iy1 = Math.max(frameAbsY, ay1);
  const ix2 = Math.min(frameAbsX + frame.width, ax2);
  const iy2 = Math.min(frameAbsY + frame.height, ay2);
  if (ix2 - ix1 < 4 || iy2 - iy1 < 4) return null;

  return {
    x1: clamp1000(((ix1 - frameAbsX) / frame.width) * 1000),
    y1: clamp1000(((iy1 - frameAbsY) / frame.height) * 1000),
    x2: clamp1000(((ix2 - frameAbsX) / frame.width) * 1000),
    y2: clamp1000(((iy2 - frameAbsY) / frame.height) * 1000)
  };
}

/**
 * Анализ яркости BGRA-буфера (< 2 мс через шаг выборки и 256-биновую гистограмму).
 */
function analyzeBgraBrightness(bgraBuf, width, height) {
  const w = Math.max(0, Math.round(Number(width) || 0));
  const h = Math.max(0, Math.round(Number(height) || 0));
  if (!bgraBuf || !w || !h || bgraBuf.length < w * h * 4) {
    return { mean: 128, median: 128, isDark: false };
  }
  const hist = new Uint32Array(256);
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 18000)));
  let sum = 0;
  let count = 0;
  for (let y = 0; y < h; y += step) {
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x += step) {
      const idx = rowOff + x * 4;
      const b = bgraBuf[idx];
      const g = bgraBuf[idx + 1];
      const r = bgraBuf[idx + 2];
      // Rec.709 fast integer luminance
      const yVal = (54 * r + 183 * g + 19 * b) >> 8;
      hist[yVal] += 1;
      sum += yVal;
      count += 1;
    }
  }
  if (!count) return { mean: 128, median: 128, isDark: false };
  const mean = sum / count;
  const half = count >> 1;
  let acc = 0;
  let median = 128;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= half) {
      median = i;
      break;
    }
  }
  return {
    mean: Math.round(mean * 10) / 10,
    median,
    isDark: mean < DARK_LUMA_THRESHOLD || median < DARK_LUMA_THRESHOLD
  };
}

/**
 * Строит 256-элементную нелинейную LUT-кривую подъёма теней (светлые участки >195 почти не меняются).
 */
function buildShadowLiftLut(lumaRef = 40) {
  const lut = new Uint8Array(256);
  const darkFactor = Math.max(0.35, Math.min(1.0, (78 - Number(lumaRef || 40)) / 52));
  const gain = 0.50 * darkFactor;
  let prev = 0;
  for (let v = 0; v < 256; v++) {
    const t = v / 255;
    const lifted = t + gain * Math.pow(1 - t, 1.85) * Math.pow(t + 0.018, 0.36);
    const out = Math.max(prev, Math.min(255, Math.round(lifted * 255)));
    lut[v] = out;
    prev = out;
  }
  return lut;
}

/**
 * Smart Shadow Lift + мягкий unsharp 3x3 для тёмного BGRA-буфера.
 * Никогда не мутирует входной буфер. Если буфер светлый и force !== true — возвращает { applied: false, buffer: bgraBuf }.
 */
function applyShadowLiftAndUnsharpBgra(bgraBuf, width, height, { force = false, unsharpAmount = 0.34, brightness = null } = {}) {
  const w = Math.max(0, Math.round(Number(width) || 0));
  const h = Math.max(0, Math.round(Number(height) || 0));
  if (!bgraBuf || !w || !h || bgraBuf.length < w * h * 4) {
    return { applied: false, buffer: bgraBuf, stats: { mean: 128, median: 128, isDark: false } };
  }
  const stats = brightness || analyzeBgraBrightness(bgraBuf, w, h);
  if (!force && !stats.isDark) {
    return { applied: false, buffer: bgraBuf, stats };
  }

  const lumaRef = Math.min(stats.mean, stats.median);
  const lut = buildShadowLiftLut(lumaRef);
  const totalBytes = w * h * 4;
  const lifted = Buffer.allocUnsafe(totalBytes);
  for (let i = 0; i < totalBytes; i += 4) {
    lifted[i] = lut[bgraBuf[i]];
    lifted[i + 1] = lut[bgraBuf[i + 1]];
    lifted[i + 2] = lut[bgraBuf[i + 2]];
    lifted[i + 3] = bgraBuf[i + 3];
  }

  const amt = Number(unsharpAmount) || 0;
  if (amt <= 0 || w < 3 || h < 3) {
    return { applied: true, buffer: lifted, stats };
  }

  const out = Buffer.from(lifted);
  const rowStride = w * 4;
  for (let y = 1; y < h - 1; y++) {
    const rPrev = (y - 1) * rowStride;
    const rCur = y * rowStride;
    const rNext = (y + 1) * rowStride;
    for (let x = 1; x < w - 1; x++) {
      const p = rCur + x * 4;
      const pL = p - 4;
      const pR = p + 4;
      const pU = rPrev + x * 4;
      const pUL = pU - 4;
      const pUR = pU + 4;
      const pD = rNext + x * 4;
      const pDL = pD - 4;
      const pDR = pD + 4;

      for (let c = 0; c < 3; c++) {
        const center = lifted[p + c];
        const avg9 = (
          lifted[pUL + c] + lifted[pU + c] + lifted[pUR + c] +
          lifted[pL + c] + center + lifted[pR + c] +
          lifted[pDL + c] + lifted[pD + c] + lifted[pDR + c]
        ) / 9;
        const sharp = center + (center - avg9) * amt;
        out[p + c] = sharp <= 0 ? 0 : (sharp >= 255 ? 255 : Math.round(sharp));
      }
    }
  }

  return { applied: true, buffer: out, stats };
}

/**
 * Вычисляет квадрат Zoom-In с запасом 2.6x вокруг найденного box1000 (сторона 360..768 px)
 * в физических координатах относительно активного монитора displayPhysSize.
 */
function computeZoomRectPhys(box1000, frameRectPhys, displayPhysSize, { padFactor = ZOOM_PAD_FACTOR, minSide = ZOOM_MIN_SIDE_PX, maxSide = ZOOM_MAX_SIDE_PX } = {}) {
  const dw = Math.max(1, Math.round(Number(displayPhysSize && displayPhysSize.width) || 1920));
  const dh = Math.max(1, Math.round(Number(displayPhysSize && displayPhysSize.height) || 1080));
  const hasFrame = Boolean(frameRectPhys && Number(frameRectPhys.width) > 0 && Number(frameRectPhys.height) > 0);
  const fx = hasFrame ? clampInt(frameRectPhys.x, 0, Math.max(0, dw - 1)) : 0;
  const fy = hasFrame ? clampInt(frameRectPhys.y, 0, Math.max(0, dh - 1)) : 0;
  const frame = hasFrame
    ? {
        x: fx,
        y: fy,
        width: clampInt(frameRectPhys.width, 1, dw - fx),
        height: clampInt(frameRectPhys.height, 1, dh - fy)
      }
    : { x: 0, y: 0, width: dw, height: dh };

  const bx1 = frame.x + (Math.min(Number(box1000.x1), Number(box1000.x2)) / 1000) * frame.width;
  const by1 = frame.y + (Math.min(Number(box1000.y1), Number(box1000.y2)) / 1000) * frame.height;
  const bx2 = frame.x + (Math.max(Number(box1000.x1), Number(box1000.x2)) / 1000) * frame.width;
  const by2 = frame.y + (Math.max(Number(box1000.y1), Number(box1000.y2)) / 1000) * frame.height;

  const bw = Math.max(12, bx2 - bx1);
  const bh = Math.max(12, by2 - by1);

  // Зажимаем Zoom-In строго внутри активного окна frame (если окно не вырожденно маленькое),
  // чтобы у краёв оконной игры в кроп никогда не попадали обои рабочего стола/проводник.
  const clampToFrame = frame.width >= 64 && frame.height >= 64;
  const boundX = clampToFrame ? frame.x : 0;
  const boundY = clampToFrame ? frame.y : 0;
  const boundW = clampToFrame ? frame.width : dw;
  const boundH = clampToFrame ? frame.height : dh;

  const maxAllowed = Math.max(64, Math.min(boundW, boundH, maxSide));
  const minAllowed = Math.min(minSide, maxAllowed);
  const side = clampInt(Math.max(bw, bh) * padFactor, minAllowed, maxAllowed);

  const cx = (bx1 + bx2) / 2;
  const cy = (by1 + by2) / 2;
  const x = clampInt(cx - side / 2, boundX, boundX + Math.max(0, boundW - side));
  const y = clampInt(cy - side / 2, boundY, boundY + Math.max(0, boundH - side));

  return {
    x,
    y,
    width: Math.min(side, boundX + boundW - x),
    height: Math.min(side, boundY + boundH - y)
  };
}

/**
 * Делит рабочую область окна workRectPhys на 4 перекрывающихся квадранта 2x2 с перекрытием 15%.
 */
function computeTiles2x2RectsPhys(workRectPhys, overlapRatio = TILE_OVERLAP_RATIO) {
  const rx = Math.max(0, Math.round(Number(workRectPhys && workRectPhys.x) || 0));
  const ry = Math.max(0, Math.round(Number(workRectPhys && workRectPhys.y) || 0));
  const rw = Math.max(64, Math.round(Number(workRectPhys && workRectPhys.width) || 1920));
  const rh = Math.max(64, Math.round(Number(workRectPhys && workRectPhys.height) || 1080));
  const ov = Math.max(0.05, Math.min(0.35, Number(overlapRatio) || TILE_OVERLAP_RATIO));

  const tw = Math.min(rw, Math.max(32, Math.round(rw * (0.5 + ov / 2))));
  const th = Math.min(rh, Math.max(32, Math.round(rh * (0.5 + ov / 2))));
  const rightX = rx + Math.max(0, rw - tw);
  const bottomY = ry + Math.max(0, rh - th);

  return [
    { id: "tl", labelRu: "верхний левый сектор", rectPhys: { x: rx, y: ry, width: tw, height: th } },
    { id: "tr", labelRu: "верхний правый сектор", rectPhys: { x: rightX, y: ry, width: tw, height: th } },
    { id: "bl", labelRu: "нижний левый сектор", rectPhys: { x: rx, y: bottomY, width: tw, height: th } },
    { id: "br", labelRu: "нижний правый сектор", rectPhys: { x: rightX, y: bottomY, width: tw, height: th } }
  ];
}

/**
 * Рисует поверх копии BGRA-буфера полупрозрачное тёмное пятно + красный крест X в исключённых зонах (0..1000).
 * Никаких сеток или текстовых подписей поверх сцены!
 */
function drawExclusionMasksBgra(bgraBuf, width, height, excludedBoxes1000 = []) {
  const w = Math.max(0, Math.round(Number(width) || 0));
  const h = Math.max(0, Math.round(Number(height) || 0));
  if (!bgraBuf || !w || !h || bgraBuf.length < w * h * 4 || !Array.isArray(excludedBoxes1000) || !excludedBoxes1000.length) {
    return bgraBuf;
  }
  const out = Buffer.from(bgraBuf);

  const setRedPx = (px, py) => {
    if (px < 0 || py < 0 || px >= w || py >= h) return;
    const idx = (py * w + px) * 4;
    out[idx] = 36;      // B
    out[idx + 1] = 36;  // G
    out[idx + 2] = 240; // R
    out[idx + 3] = 255; // A
  };

  const drawThickLine = (x0, y0, x1, y1, radius) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
    for (let i = 0; i <= steps; i++) {
      const cx = Math.round(x0 + (dx * i) / steps);
      const cy = Math.round(y0 + (dy * i) / steps);
      for (let oy = -radius; oy <= radius; oy++) {
        for (let ox = -radius; ox <= radius; ox++) {
          if (ox * ox + oy * oy <= radius * radius + 1) {
            setRedPx(cx + ox, cy + oy);
          }
        }
      }
    }
  };

  for (const box of excludedBoxes1000) {
    if (!box || typeof box !== "object") continue;
    const bx1 = clampInt((Math.min(Number(box.x1), Number(box.x2)) / 1000) * w - 4, 0, w - 1);
    const by1 = clampInt((Math.min(Number(box.y1), Number(box.y2)) / 1000) * h - 4, 0, h - 1);
    const bx2 = clampInt((Math.max(Number(box.x1), Number(box.x2)) / 1000) * w + 4, 0, w - 1);
    const by2 = clampInt((Math.max(Number(box.y1), Number(box.y2)) / 1000) * h + 4, 0, h - 1);
    if (bx2 - bx1 < 6 || by2 - by1 < 6) continue;

    // 1) Полупрозрачное затемнение исключённой области (alpha = 0.65 к тёмному фону)
    for (let y = by1; y <= by2; y++) {
      const rowOff = y * w * 4;
      for (let x = bx1; x <= bx2; x++) {
        const idx = rowOff + x * 4;
        out[idx] = Math.round(out[idx] * 0.35 + 12 * 0.65);
        out[idx + 1] = Math.round(out[idx + 1] * 0.35 + 10 * 0.65);
        out[idx + 2] = Math.round(out[idx + 2] * 0.35 + 16 * 0.65);
      }
    }

    // 2) Чёткая красная рамка + диагональный крест X
    const bw = bx2 - bx1;
    const bh = by2 - by1;
    const borderR = 1;
    const crossR = Math.max(2, Math.min(6, Math.round(Math.min(bw, bh) * 0.055)));
    drawThickLine(bx1, by1, bx2, by1, borderR);
    drawThickLine(bx1, by2, bx2, by2, borderR);
    drawThickLine(bx1, by1, bx1, by2, borderR);
    drawThickLine(bx2, by1, bx2, by2, borderR);
    drawThickLine(bx1 + 2, by1 + 2, bx2 - 2, by2 - 2, crossR);
    drawThickLine(bx2 - 2, by1 + 2, bx1 + 2, by2 - 2, crossR);
  }

  return out;
}

const MARKER_COLOR_RGB = {
  cyan: [34, 211, 238],
  violet: [192, 132, 252],
  emerald: [52, 211, 153],
  amber: [251, 191, 36]
};

/**
 * Рисует живую неоновую обводку найденных маркеров (0..1000) прямо поверх BGRA-буфера.
 */
function drawHighlightMarkersBgra(bgraBuf, width, height, markers = [], colorName = "cyan") {
  const w = Math.max(0, Math.round(Number(width) || 0));
  const h = Math.max(0, Math.round(Number(height) || 0));
  if (!bgraBuf || !w || !h || bgraBuf.length < w * h * 4 || !Array.isArray(markers) || !markers.length) {
    return bgraBuf;
  }
  const out = Buffer.from(bgraBuf);
  const rgb = MARKER_COLOR_RGB[String(colorName || "cyan").toLowerCase()] || MARKER_COLOR_RGB.cyan;
  const [cr, cg, cb] = rgb;

  const blendPx = (px, py, r, g, b, alpha) => {
    if (px < 0 || py < 0 || px >= w || py >= h) return;
    const idx = (py * w + px) * 4;
    const inv = 1 - alpha;
    out[idx] = Math.round(out[idx] * inv + b * alpha);
    out[idx + 1] = Math.round(out[idx + 1] * inv + g * alpha);
    out[idx + 2] = Math.round(out[idx + 2] * inv + r * alpha);
    out[idx + 3] = 255;
  };

  const drawDot = (cx, cy, radius, r, g, b, alpha) => {
    const r2 = radius * radius + 1;
    const x0 = Math.round(cx), y0 = Math.round(cy);
    for (let oy = -radius; oy <= radius; oy++) {
      for (let ox = -radius; ox <= radius; ox++) {
        if (ox * ox + oy * oy <= r2) {
          blendPx(x0 + ox, y0 + oy, r, g, b, alpha);
        }
      }
    }
  };

  const isMulti = markers.length > 1;
  markers.forEach((m, idx) => {
    const box = (m && m.box && typeof m.box === "object") ? m.box : m;
    if (!box || typeof box !== "object") return;
    const x1 = clampInt((Math.min(Number(box.x1), Number(box.x2)) / 1000) * w, 0, w - 1);
    const y1 = clampInt((Math.min(Number(box.y1), Number(box.y2)) / 1000) * h, 0, h - 1);
    const x2 = clampInt((Math.max(Number(box.x1), Number(box.x2)) / 1000) * w, 0, w - 1);
    const y2 = clampInt((Math.max(Number(box.y1), Number(box.y2)) / 1000) * h, 0, h - 1);
    const bw = Math.max(4, x2 - x1);
    const bh = Math.max(4, y2 - y1);
    const padX = Math.max(10, Math.min(20, Math.round(bw * 0.14)));
    const padY = Math.max(8, Math.min(18, Math.round(bh * 0.14)));
    const rx = Math.max(18, bw / 2 + padX);
    const ry = Math.max(14, bh / 2 + padY);
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;

    const pts = [];
    const step = 0.015;
    for (let th = 0; th <= Math.PI * 2 + step; th += step) {
      const wobble = 1 + 0.028 * Math.sin(3 * th + idx * 1.3);
      pts.push({
        x: cx + rx * wobble * Math.cos(th),
        y: cy + ry * wobble * Math.sin(th)
      });
    }

    for (const p of pts) drawDot(p.x, p.y, 6, cr, cg, cb, 0.22);
    for (const p of pts) drawDot(p.x, p.y, 3, 10, 14, 22, 0.78);
    for (const p of pts) drawDot(p.x, p.y, 2, cr, cg, cb, 0.98);

    if (isMulti) {
      const tag = String(idx + 1);
      const badgeW = 10 + tag.length * 11;
      const badgeH = 22;
      const bx = clampInt(cx - rx * 0.7 - badgeW / 2, 4, Math.max(4, w - badgeW - 4));
      const by = clampInt(cy - ry * 0.7 - badgeH / 2, 4, Math.max(4, h - badgeH - 4));
      for (let yy = by; yy < by + badgeH; yy++) {
        for (let xx = bx; xx < bx + badgeW; xx++) {
          const isEdge = xx === bx || xx === bx + badgeW - 1 || yy === by || yy === by + badgeH - 1;
          if (isEdge) blendPx(xx, yy, cr, cg, cb, 0.95);
          else blendPx(xx, yy, 10, 14, 22, 0.90);
        }
      }
      drawMiniTextBgra(out, w, h, tag, bx + 5, by + 4, 2, rgb);
    }
  });

  return out;
}

/**
 * Рендерит JPEG data URL скриншота с обведёнными результатами штурмана (для переноса в чат F8).
 */
function renderAnnotatedCopilotScreenshot({
  fullPngBuffer = null,
  imageBase64 = "",
  markers = [],
  markerColor = "cyan",
  maxWidth = 1920,
  jpegQuality = 88,
  nativeImage = null
} = {}) {
  const ni = resolveNativeImage(nativeImage);
  if (!ni) return "";
  try {
    let img = null;
    if (fullPngBuffer && Buffer.isBuffer(fullPngBuffer) && fullPngBuffer.length) {
      img = ni.createFromBuffer(fullPngBuffer);
    } else if (imageBase64) {
      const s = String(imageBase64).trim();
      const dataUrl = s.startsWith("data:") ? s : `data:image/jpeg;base64,${s}`;
      img = ni.createFromDataURL(dataUrl);
    }
    if (!img || (typeof img.isEmpty === "function" && img.isEmpty())) return "";
    let sz = img.getSize();
    if (!sz || !sz.width || !sz.height) return "";
    if (sz.width > maxWidth && typeof img.resize === "function") {
      img = img.resize({ width: maxWidth, quality: "good" });
      sz = img.getSize();
    }
    const bmp = img.toBitmap();
    const annotated = drawHighlightMarkersBgra(bmp, sz.width, sz.height, markers, markerColor);
    const outImg = ni.createFromBitmap(annotated, { width: sz.width, height: sz.height });
    const jpg = outImg.toJPEG(jpegQuality);
    if (!jpg || !jpg.length) return "";
    return `data:image/jpeg;base64,${jpg.toString("base64")}`;
  } catch (_) {
    return "";
  }
}

// ==================== ELECTRON nativeImage ОБЁРТКИ ====================
function resolveNativeImage(optNativeImage) {
  if (optNativeImage) return optNativeImage;
  try {
    return require("electron").nativeImage;
  } catch (_) {
    return null;
  }
}

/**
 * Готовит рабочий кадр для ИИ из оригинального fullPngBuffer:
 * кроп окна (если передан cropRectPhys), ресайз до maxWidth, Smart Shadow Lift при тёмной сцене,
 * опционально маска excludedBoxes (в координатах 0..1000 полного монитора), и JPEG-кодирование.
 */
function prepareCopilotWorkingImage({
  fullPngBuffer,
  cropRectPhys = null,
  displayPhysSize = null,
  maxWidth = 1920,
  jpegQuality = 88,
  excludedDisplayBoxes1000 = [],
  applyShadowLift = true,
  nativeImage: niOverride = null
} = {}) {
  const ni = resolveNativeImage(niOverride);
  if (!ni || !fullPngBuffer || !fullPngBuffer.length) {
    return { ok: false, imageBase64: "", mime: "image/jpeg", imgSize: { width: 0, height: 0 }, shadowLifted: false, brightness: null, workRectPhys: null };
  }
  const baseImg = ni.createFromBuffer(fullPngBuffer);
  if (!baseImg || baseImg.isEmpty()) {
    return { ok: false, imageBase64: "", mime: "image/jpeg", imgSize: { width: 0, height: 0 }, shadowLifted: false, brightness: null, workRectPhys: null };
  }
  const fullSz = baseImg.getSize();
  const dispSize = displayPhysSize && displayPhysSize.width > 0 && displayPhysSize.height > 0
    ? displayPhysSize
    : { width: fullSz.width, height: fullSz.height };

  let workRectPhys = { x: 0, y: 0, width: fullSz.width, height: fullSz.height };
  let workImg = baseImg;
  if (cropRectPhys && cropRectPhys.width > 64 && cropRectPhys.height > 64) {
    const cx = clampInt(cropRectPhys.x, 0, Math.max(0, fullSz.width - 1));
    const cy = clampInt(cropRectPhys.y, 0, Math.max(0, fullSz.height - 1));
    const cw = clampInt(cropRectPhys.width, 1, fullSz.width - cx);
    const ch = clampInt(cropRectPhys.height, 1, fullSz.height - cy);
    if (cw < fullSz.width || ch < fullSz.height) {
      workImg = baseImg.crop({ x: cx, y: cy, width: cw, height: ch });
      workRectPhys = { x: cx, y: cy, width: cw, height: ch };
    }
  }

  let curSz = workImg.getSize();
  if (maxWidth > 0 && curSz.width > maxWidth) {
    workImg = workImg.resize({ width: maxWidth, quality: "good" });
    curSz = workImg.getSize();
  }

  let bgra = workImg.toBitmap();
  const brightness = analyzeBgraBrightness(bgra, curSz.width, curSz.height);
  let shadowLifted = false;
  let dirty = false;

  if (applyShadowLift && brightness.isDark) {
    const res = applyShadowLiftAndUnsharpBgra(bgra, curSz.width, curSz.height, { brightness });
    if (res.applied) {
      bgra = res.buffer;
      shadowLifted = true;
      dirty = true;
    }
  }

  if (Array.isArray(excludedDisplayBoxes1000) && excludedDisplayBoxes1000.length) {
    const localBoxes = excludedDisplayBoxes1000
      .map((b) => mapDisplayBoxToSubRect1000(b, workRectPhys, dispSize))
      .filter(Boolean);
    if (localBoxes.length) {
      bgra = drawExclusionMasksBgra(bgra, curSz.width, curSz.height, localBoxes);
      dirty = true;
    }
  }

  const finalImg = dirty ? ni.createFromBitmap(bgra, { width: curSz.width, height: curSz.height }) : workImg;
  const jpg = finalImg.toJPEG(clampInt(jpegQuality, 60, 98));
  return {
    ok: Boolean(jpg && jpg.length),
    imageBase64: jpg && jpg.length ? jpg.toString("base64") : "",
    mime: "image/jpeg",
    bytes: jpg ? jpg.length : 0,
    imgSize: { width: curSz.width, height: curSz.height },
    workRectPhys,
    displayPhysSize: dispSize,
    shadowLifted,
    brightness
  };
}

/**
 * Вырезает Zoom-In квадрат 2.6x (360..768 px) прямо из оригинального lossless fullPngBuffer.
 * Возвращает несжатый PNG (toPNG()) + локальный shadow-lift только если сам фрагмент тёмный.
 */
function cropZoomInLosslessPng({
  fullPngBuffer,
  box1000,
  frameRectPhys = null,
  displayPhysSize = null,
  excludedDisplayBoxes1000 = [],
  nativeImage: niOverride = null
} = {}) {
  const ni = resolveNativeImage(niOverride);
  if (!ni || !fullPngBuffer || !fullPngBuffer.length || !box1000) {
    return { ok: false, imageBase64: "", mime: "image/png", zoomRectPhys: null, imgSize: null, shadowLifted: false };
  }
  const baseImg = ni.createFromBuffer(fullPngBuffer);
  if (!baseImg || baseImg.isEmpty()) {
    return { ok: false, imageBase64: "", mime: "image/png", zoomRectPhys: null, imgSize: null, shadowLifted: false };
  }
  const fullSz = baseImg.getSize();
  const dispSize = displayPhysSize && displayPhysSize.width > 0 && displayPhysSize.height > 0
    ? displayPhysSize
    : { width: fullSz.width, height: fullSz.height };
  const zoomRectPhys = computeZoomRectPhys(box1000, frameRectPhys, dispSize);

  const cropped = baseImg.crop(zoomRectPhys);
  if (!cropped || cropped.isEmpty()) {
    return { ok: false, imageBase64: "", mime: "image/png", zoomRectPhys, imgSize: null, shadowLifted: false };
  }
  const zSz = cropped.getSize();
  let bgra = cropped.toBitmap();
  const brightness = analyzeBgraBrightness(bgra, zSz.width, zSz.height);
  let shadowLifted = false;
  let dirty = false;

  if (brightness.isDark) {
    const res = applyShadowLiftAndUnsharpBgra(bgra, zSz.width, zSz.height, { brightness });
    if (res.applied) {
      bgra = res.buffer;
      shadowLifted = true;
      dirty = true;
    }
  }

  if (Array.isArray(excludedDisplayBoxes1000) && excludedDisplayBoxes1000.length) {
    const localEx = excludedDisplayBoxes1000
      .map((b) => mapDisplayBoxToSubRect1000(b, zoomRectPhys, dispSize))
      .filter(Boolean);
    if (localEx.length) {
      bgra = drawExclusionMasksBgra(bgra, zSz.width, zSz.height, localEx);
      dirty = true;
    }
  }

  const finalImg = dirty ? ni.createFromBitmap(bgra, { width: zSz.width, height: zSz.height }) : cropped;
  const pngBuf = finalImg.toPNG();
  return {
    ok: Boolean(pngBuf && pngBuf.length),
    imageBase64: pngBuf && pngBuf.length ? pngBuf.toString("base64") : "",
    mime: "image/png",
    bytes: pngBuf ? pngBuf.length : 0,
    zoomRectPhys,
    imgSize: { width: zSz.width, height: zSz.height },
    shadowLifted,
    brightness
  };
}

/**
 * Нарезает рабочую область окна на 4 перекрывающихся квадранта 2x2 (15% overlap, до 1024px, JPEG 92, shadow-lift + маска исключения).
 */
function buildTiles2x2Jpegs({
  fullPngBuffer,
  workRectPhys = null,
  displayPhysSize = null,
  excludedDisplayBoxes1000 = [],
  maxTileWidth = TILE_MAX_WIDTH_PX,
  jpegQuality = 92,
  nativeImage: niOverride = null
} = {}) {
  const ni = resolveNativeImage(niOverride);
  if (!ni || !fullPngBuffer || !fullPngBuffer.length) return [];
  const baseImg = ni.createFromBuffer(fullPngBuffer);
  if (!baseImg || baseImg.isEmpty()) return [];

  const fullSz = baseImg.getSize();
  const dispSize = displayPhysSize && displayPhysSize.width > 0 && displayPhysSize.height > 0
    ? displayPhysSize
    : { width: fullSz.width, height: fullSz.height };
  const activeWork = workRectPhys && workRectPhys.width > 64 && workRectPhys.height > 64
    ? workRectPhys
    : { x: 0, y: 0, width: fullSz.width, height: fullSz.height };

  const specs = computeTiles2x2RectsPhys(activeWork, TILE_OVERLAP_RATIO);
  const tiles = [];

  for (const spec of specs) {
    const r = {
      x: clampInt(spec.rectPhys.x, 0, Math.max(0, fullSz.width - 1)),
      y: clampInt(spec.rectPhys.y, 0, Math.max(0, fullSz.height - 1)),
      width: clampInt(spec.rectPhys.width, 1, fullSz.width - clampInt(spec.rectPhys.x, 0, Math.max(0, fullSz.width - 1))),
      height: clampInt(spec.rectPhys.height, 1, fullSz.height - clampInt(spec.rectPhys.y, 0, Math.max(0, fullSz.height - 1)))
    };
    let tileImg = baseImg.crop(r);
    if (!tileImg || tileImg.isEmpty()) continue;
    let tSz = tileImg.getSize();
    if (maxTileWidth > 0 && tSz.width > maxTileWidth) {
      tileImg = tileImg.resize({ width: maxTileWidth, quality: "good" });
      tSz = tileImg.getSize();
    }

    let bgra = tileImg.toBitmap();
    const brightness = analyzeBgraBrightness(bgra, tSz.width, tSz.height);
    let shadowLifted = false;
    let dirty = false;

    if (brightness.isDark) {
      const res = applyShadowLiftAndUnsharpBgra(bgra, tSz.width, tSz.height, { brightness });
      if (res.applied) {
        bgra = res.buffer;
        shadowLifted = true;
        dirty = true;
      }
    }

    if (Array.isArray(excludedDisplayBoxes1000) && excludedDisplayBoxes1000.length) {
      const localEx = excludedDisplayBoxes1000
        .map((b) => mapDisplayBoxToSubRect1000(b, r, dispSize))
        .filter(Boolean);
      if (localEx.length) {
        bgra = drawExclusionMasksBgra(bgra, tSz.width, tSz.height, localEx);
        dirty = true;
      }
    }

    const finalImg = dirty ? ni.createFromBitmap(bgra, { width: tSz.width, height: tSz.height }) : tileImg;
    const jpg = finalImg.toJPEG(clampInt(jpegQuality, 70, 98));
    if (!jpg || !jpg.length) continue;

    tiles.push({
      id: spec.id,
      labelRu: spec.labelRu,
      rectPhys: r,
      imgSize: { width: tSz.width, height: tSz.height },
      imageBase64: jpg.toString("base64"),
      mime: "image/jpeg",
      bytes: jpg.length,
      shadowLifted,
      brightness
    });
  }

  return tiles;
}

// ==================== УНИВЕРСАЛЬНЫЕ ВИЗУАЛЬНЫЕ ИНСТРУМЕНТЫ (INSPECT_REGIONS + COMPARE_REGIONS) ====================

// Компактный 5x7 растровый шрифт для чистых подписей на тёмной шапке контакт-листа (0 внешних зависимостей)
const MINI_FONT_5X7 = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  "#": ["01010", "01010", "11111", "01010", "11111", "01010", "01010"],
  "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"]
};

function drawMiniTextBgra(buf, bufW, bufH, text, startX, startY, scale = 2, rgb = [240, 246, 255]) {
  const s = String(text || "").toUpperCase();
  const sc = Math.max(1, Math.round(scale));
  let penX = Math.round(startX);
  const baseY = Math.round(startY);
  for (let ci = 0; ci < s.length; ci++) {
    const glyph = MINI_FONT_5X7[s[ci]] || MINI_FONT_5X7[" "];
    for (let gy = 0; gy < 7; gy++) {
      const row = glyph[gy];
      for (let gx = 0; gx < 5; gx++) {
        if (row[gx] !== "1") continue;
        for (let sy = 0; sy < sc; sy++) {
          const py = baseY + gy * sc + sy;
          if (py < 0 || py >= bufH) continue;
          for (let sx = 0; sx < sc; sx++) {
            const px = penX + gx * sc + sx;
            if (px < 0 || px >= bufW) continue;
            const idx = (py * bufW + px) * 4;
            buf[idx] = rgb[2];     // B
            buf[idx + 1] = rgb[1]; // G
            buf[idx + 2] = rgb[0]; // R
            buf[idx + 3] = 255;    // A
          }
        }
      }
    }
    penX += 6 * sc;
  }
}

function blitBgraPatch(dst, dstW, dstH, src, srcW, srcH, dstX, dstY) {
  const x0 = Math.round(dstX);
  const y0 = Math.round(dstY);
  for (let y = 0; y < srcH; y++) {
    const dy = y0 + y;
    if (dy < 0 || dy >= dstH) continue;
    const srcOff = y * srcW * 4;
    const dstOff = (dy * dstW + x0) * 4;
    const copyStart = x0 < 0 ? -x0 : 0;
    const copyEnd = Math.min(srcW, dstW - x0);
    if (copyEnd <= copyStart) continue;
    src.copy(dst, dstOff + copyStart * 4, srcOff + copyStart * 4, srcOff + copyEnd * 4);
  }
}

/**
 * Вырезает 1..4 произвольные области экрана (в координатах 0..1000 рабочего кадра frameRectPhys)
 * прямо из оригинального lossless fullPngBuffer с авто-осветлением теней на тёмных участках.
 * Универсальный инструмент-лупа для текста/кода, мелких деталей, иконок, таблиц и UI.
 */
function inspectRegionsLosslessPngs({
  fullPngBuffer,
  regions = [],
  frameRectPhys = null,
  displayPhysSize = null,
  excludedDisplayBoxes1000 = [],
  maxRegions = 4,
  minSidePx = 96,
  maxSidePx = 640,
  nativeImage: niOverride = null
} = {}) {
  const ni = resolveNativeImage(niOverride);
  if (!ni || !fullPngBuffer || !fullPngBuffer.length || !Array.isArray(regions) || !regions.length) {
    return { ok: false, crops: [], error: "Нет данных для приближения областей" };
  }
  const baseImg = ni.createFromBuffer(fullPngBuffer);
  if (!baseImg || baseImg.isEmpty()) {
    return { ok: false, crops: [], error: "Не удалось декодировать исходный кадр" };
  }
  const fullSz = baseImg.getSize();
  const dispSize = displayPhysSize && displayPhysSize.width > 0 && displayPhysSize.height > 0
    ? displayPhysSize
    : { width: fullSz.width, height: fullSz.height };
  const hasFrame = Boolean(frameRectPhys && Number(frameRectPhys.width) > 32 && Number(frameRectPhys.height) > 32);
  const fx = hasFrame ? clampInt(frameRectPhys.x, 0, Math.max(0, fullSz.width - 1)) : 0;
  const fy = hasFrame ? clampInt(frameRectPhys.y, 0, Math.max(0, fullSz.height - 1)) : 0;
  const frame = hasFrame
    ? { x: fx, y: fy, width: clampInt(frameRectPhys.width, 1, fullSz.width - fx), height: clampInt(frameRectPhys.height, 1, fullSz.height - fy) }
    : { x: 0, y: 0, width: fullSz.width, height: fullSz.height };

  const capCount = Math.max(1, Math.min(4, Number(maxRegions) || 4));
  const crops = [];

  for (let i = 0; i < regions.length && crops.length < capCount; i++) {
    const reg = regions[i];
    const box = reg && (reg.box1000 || reg.box);
    if (!box || typeof box !== "object") continue;
    const x1n = Math.min(Number(box.x1), Number(box.x2));
    const y1n = Math.min(Number(box.y1), Number(box.y2));
    const x2n = Math.max(Number(box.x1), Number(box.x2));
    const y2n = Math.max(Number(box.y1), Number(box.y2));
    if (![x1n, y1n, x2n, y2n].every(Number.isFinite) || x2n <= x1n || y2n <= y1n) continue;

    // Небольшой естественный запас по краям (8%) и гарантированный минимальный размер (minSidePx) для контекста
    const rawPx1 = frame.x + (clamp1000(x1n) / 1000) * frame.width;
    const rawPy1 = frame.y + (clamp1000(y1n) / 1000) * frame.height;
    const rawPx2 = frame.x + (clamp1000(x2n) / 1000) * frame.width;
    const rawPy2 = frame.y + (clamp1000(y2n) / 1000) * frame.height;
    const rawW = Math.max(8, rawPx2 - rawPx1);
    const rawH = Math.max(8, rawPy2 - rawPy1);
    const padX = Math.max(6, Math.round(rawW * 0.08));
    const padY = Math.max(6, Math.round(rawH * 0.08));
    const cx = (rawPx1 + rawPx2) / 2;
    const cy = (rawPy1 + rawPy2) / 2;
    const targetW = Math.min(frame.width, Math.max(minSidePx, Math.round(rawW + padX * 2)));
    const targetH = Math.min(frame.height, Math.max(minSidePx, Math.round(rawH + padY * 2)));

    const cropX = clampInt(cx - targetW / 2, frame.x, frame.x + Math.max(0, frame.width - targetW));
    const cropY = clampInt(cy - targetH / 2, frame.y, frame.y + Math.max(0, frame.height - targetH));
    const cropRectPhys = {
      x: cropX,
      y: cropY,
      width: Math.max(8, Math.min(targetW, frame.x + frame.width - cropX)),
      height: Math.max(8, Math.min(targetH, frame.y + frame.height - cropY))
    };

    let cropped = baseImg.crop(cropRectPhys);
    if (!cropped || cropped.isEmpty()) continue;
    let cSz = cropped.getSize();
    const maxDim = Math.max(cSz.width, cSz.height);
    if (maxSidePx > 0 && maxDim > maxSidePx) {
      const sc = maxSidePx / maxDim;
      cropped = cropped.resize({
        width: Math.max(16, Math.round(cSz.width * sc)),
        height: Math.max(16, Math.round(cSz.height * sc)),
        quality: "good"
      });
      cSz = cropped.getSize();
    }

    let bgra = cropped.toBitmap();
    const brightness = analyzeBgraBrightness(bgra, cSz.width, cSz.height);
    let shadowLifted = false;
    let dirty = false;

    if (brightness.isDark) {
      const lifted = applyShadowLiftAndUnsharpBgra(bgra, cSz.width, cSz.height, { brightness });
      if (lifted.applied) {
        bgra = lifted.buffer;
        shadowLifted = true;
        dirty = true;
      }
    }

    if (Array.isArray(excludedDisplayBoxes1000) && excludedDisplayBoxes1000.length) {
      const localEx = excludedDisplayBoxes1000
        .map((b) => mapDisplayBoxToSubRect1000(b, cropRectPhys, dispSize))
        .filter(Boolean);
      if (localEx.length) {
        bgra = drawExclusionMasksBgra(bgra, cSz.width, cSz.height, localEx);
        dirty = true;
      }
    }

    const finalImg = dirty ? ni.createFromBitmap(bgra, { width: cSz.width, height: cSz.height }) : cropped;
    const pngBuf = finalImg.toPNG();
    if (!pngBuf || !pngBuf.length) continue;

    const cropId = `region_${crops.length + 1}`;
    const cropBoxInFrame1000 = mapDisplayBoxToSubRect1000(
      mapSubRectBoxToDisplay1000({ x1: 0, y1: 0, x2: 1000, y2: 1000 }, cropRectPhys, dispSize),
      frame,
      dispSize
    );
    const cropBoxInDisplay1000 = mapSubRectBoxToDisplay1000({ x1: 0, y1: 0, x2: 1000, y2: 1000 }, cropRectPhys, dispSize);

    crops.push({
      cropId,
      index: crops.length + 1,
      label: String((reg && reg.label) || `Участок ${crops.length + 1}`).replace(/\s+/g, " ").trim().slice(0, 48),
      cropRectPhys,
      cropBoxInFrame1000,
      cropBoxInDisplay1000,
      imgSize: { width: cSz.width, height: cSz.height },
      shadowLifted,
      brightness,
      imageBase64: pngBuf.toString("base64"),
      mime: "image/png",
      bytes: pngBuf.length
    });
  }

  return { ok: crops.length > 0, crops };
}

/**
 * Локальное попиксельное сравнение любых двух областей BGRA-буфера с авто-выравниванием смещения (dx, dy)
 * и 3x3 симметричной Chamfer-защитой от субпиксельного дрожания граней/шрифтов (0 ₽, ~15–45 мс).
 * Возвращает список кандидатов-расхождений с точными координатами в обеих областях (A и B).
 */
function compareTwoRegionsBgra({
  bgra,
  width,
  height,
  regionA1000,
  regionB1000,
  ignoreBoxes1000 = [],
  maxCandidates = 6,
  workMaxSide = 520
} = {}) {
  const w = Math.round(Number(width) || 0);
  const h = Math.round(Number(height) || 0);
  if (!bgra || w < 32 || h < 32 || bgra.length < w * h * 4 || !regionA1000 || !regionB1000) {
    return { ok: false, candidates: [], alignment: { dxPx: 0, dyPx: 0, matchedScore: 0 }, error: "Некорректные входные области" };
  }

  const normBoxPx = (b) => {
    const x1 = clampInt((Math.min(Number(b.x1), Number(b.x2)) / 1000) * w, 0, w - 1);
    const y1 = clampInt((Math.min(Number(b.y1), Number(b.y2)) / 1000) * h, 0, h - 1);
    const x2 = clampInt((Math.max(Number(b.x1), Number(b.x2)) / 1000) * w, 0, w);
    const y2 = clampInt((Math.max(Number(b.y1), Number(b.y2)) / 1000) * h, 0, h);
    return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
  };

  const rA = normBoxPx(regionA1000);
  const rB = normBoxPx(regionB1000);
  const commonW = Math.min(rA.width, rB.width);
  const commonH = Math.min(rA.height, rB.height);
  if (commonW < 24 || commonH < 24) {
    return { ok: false, candidates: [], alignment: { dxPx: 0, dyPx: 0, matchedScore: 0 }, error: "Слишком маленькие области для сравнения" };
  }

  // Масштабируем на рабочую сетку <= workMaxSide px (без искажения пропорций)
  const scale = Math.min(1, Math.max(160, Number(workMaxSide) || 520) / Math.max(commonW, commonH));
  const gw = Math.max(24, Math.round(commonW * scale));
  const gh = Math.max(24, Math.round(commonH * scale));
  // Запас для авто-выравнивания смещения (позволяет компенсировать неточность боксов модели до ~30–50 физических пикселей)
  const maxShift = Math.min(28, Math.max(6, Math.round(Math.min(gw, gh) * 0.08)));

  // Выборка RGB (bilinear/nearest area) из исходного BGRA-кадра
  const sampleRgbGrid = (origX, origY, outW, outH) => {
    const out = new Uint8Array(outW * outH * 3);
    const invS = 1 / scale;
    for (let y = 0; y < outH; y++) {
      const sy = clampInt(origY + y * invS, 0, h - 1);
      const rowOff = sy * w * 4;
      const dstRow = y * outW * 3;
      for (let x = 0; x < outW; x++) {
        const sx = clampInt(origX + x * invS, 0, w - 1);
        const si = rowOff + sx * 4;
        const di = dstRow + x * 3;
        out[di] = bgra[si + 2];     // R
        out[di + 1] = bgra[si + 1]; // G
        out[di + 2] = bgra[si];     // B
      }
    }
    return out;
  };

  // Центрируем область обзора внутри rA и rB, чтобы при разнице размеров rA/rB сравнивались центры
  const aOrigX = rA.x + Math.floor((rA.width - commonW) / 2);
  const aOrigY = rA.y + Math.floor((rA.height - commonH) / 2);
  const bOrigX = rB.x + Math.floor((rB.width - commonW) / 2);
  const bOrigY = rB.y + Math.floor((rB.height - commonH) / 2);

  const gridA = sampleRgbGrid(aOrigX, aOrigY, gw, gh);
  const haloPx = maxShift / scale;
  const bw = gw + maxShift * 2;
  const bh = gh + maxShift * 2;
  const gridB = sampleRgbGrid(bOrigX - haloPx, bOrigY - haloPx, bw, bh);

  // 1) Грубо-точное 2D-выравнивание (dx, dy) по градиентно-взвешенным текстурным пикселям
  const marginAlign = Math.max(4, Math.round(Math.min(gw, gh) * 0.08));
  const stepAlign = Math.max(2, Math.floor(Math.sqrt((gw * gh) / 3600)));
  const alignSamples = [];
  for (let y = marginAlign; y < gh - marginAlign; y += stepAlign) {
    for (let x = marginAlign; x < gw - marginAlign; x += stepAlign) {
      const i = (y * gw + x) * 3;
      const iR = i + 3;
      const iD = ((y + 1) * gw + x) * 3;
      const grad =
        Math.abs(gridA[i] - gridA[iR]) + Math.abs(gridA[i + 1] - gridA[iR + 1]) + Math.abs(gridA[i + 2] - gridA[iR + 2]) +
        Math.abs(gridA[i] - gridA[iD]) + Math.abs(gridA[i + 1] - gridA[iD + 1]) + Math.abs(gridA[i + 2] - gridA[iD + 2]);
      const weight = grad >= 24 ? 3 : 1;
      alignSamples.push(x, y, gridA[i], gridA[i + 1], gridA[i + 2], weight);
    }
  }

  const evalShift = (dx, dy) => {
    let sumErr = 0;
    let sumW = 0;
    const ox = maxShift + dx;
    const oy = maxShift + dy;
    for (let k = 0; k < alignSamples.length; k += 6) {
      const x = alignSamples[k];
      const y = alignSamples[k + 1];
      const bx = x + ox;
      const by = y + oy;
      if (bx < 0 || by < 0 || bx >= bw || by >= bh) continue;
      const bi = (by * bw + bx) * 3;
      const d =
        Math.abs(alignSamples[k + 2] - gridB[bi]) +
        Math.abs(alignSamples[k + 3] - gridB[bi + 1]) +
        Math.abs(alignSamples[k + 4] - gridB[bi + 2]);
      // Обрезаем выбросы (реальные отличия!), чтобы 2–5 реальных отличий не сбивали выравнивание фона!
      const clipped = d > 90 ? 90 : d;
      const wt = alignSamples[k + 5];
      sumErr += clipped * wt;
      sumW += wt;
    }
    return sumW > 0 ? sumErr / (sumW * 3) : 999;
  };

  let bestDx = 0;
  let bestDy = 0;
  let bestErr = evalShift(0, 0);
  const coarseStep = maxShift >= 12 ? 3 : 2;
  for (let dy = -maxShift; dy <= maxShift; dy += coarseStep) {
    for (let dx = -maxShift; dx <= maxShift; dx += coarseStep) {
      const err = evalShift(dx, dy);
      if (err < bestErr) {
        bestErr = err;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }
  const fineRad = coarseStep;
  const fMinY = Math.max(-maxShift, bestDy - fineRad);
  const fMaxY = Math.min(maxShift, bestDy + fineRad);
  const fMinX = Math.max(-maxShift, bestDx - fineRad);
  const fMaxX = Math.min(maxShift, bestDx + fineRad);
  for (let dy = fMinY; dy <= fMaxY; dy++) {
    for (let dx = fMinX; dx <= fMaxX; dx++) {
      const err = evalShift(dx, dy);
      if (err < bestErr) {
        bestErr = err;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  // Лёгкая компенсация глобального сдвига яркости/оттенка между половинками (зажато в [-16..+16])
  let sumDR = 0, sumDG = 0, sumDB = 0, cntBias = 0;
  const bOffX = maxShift + bestDx;
  const bOffY = maxShift + bestDy;
  for (let y = marginAlign; y < gh - marginAlign; y += 3) {
    for (let x = marginAlign; x < gw - marginAlign; x += 3) {
      const ai = (y * gw + x) * 3;
      const bi = ((y + bOffY) * bw + (x + bOffX)) * 3;
      const dr = gridA[ai] - gridB[bi];
      const dg = gridA[ai + 1] - gridB[bi + 1];
      const db = gridA[ai + 2] - gridB[bi + 2];
      if (Math.abs(dr) + Math.abs(dg) + Math.abs(db) < 60) {
        sumDR += dr; sumDG += dg; sumDB += db; cntBias++;
      }
    }
  }
  const biasR = cntBias > 20 ? Math.max(-16, Math.min(16, Math.round(sumDR / cntBias))) : 0;
  const biasG = cntBias > 20 ? Math.max(-16, Math.min(16, Math.round(sumDG / cntBias))) : 0;
  const biasB = cntBias > 20 ? Math.max(-16, Math.min(16, Math.round(sumDB / cntBias))) : 0;

  // 2) Симметричная 3x3 Chamfer-карта различий (подавляет 0.5-1px субпиксельное дрожание на тонких линиях/тексте!)
  const diffRaw = new Uint8Array(gw * gh);
  const pxDiffRgb = (r1, g1, b1, r2, g2, b2) => {
    const dr = Math.abs(r1 - (r2 + biasR));
    const dg = Math.abs(g1 - (g2 + biasG));
    const db = Math.abs(b1 - (b2 + biasB));
    const mx = dr >= dg ? (dr >= db ? dr : db) : (dg >= db ? dg : db);
    const av = (dr + dg + db) * 0.3333;
    const v = mx * 0.72 + av * 0.28;
    return v > 255 ? 255 : v;
  };

  for (let y = 1; y < gh - 1; y++) {
    const rowA = y * gw;
    const by = y + bOffY;
    for (let x = 1; x < gw - 1; x++) {
      const ai = (rowA + x) * 3;
      const rA0 = gridA[ai], gA0 = gridA[ai + 1], bA0 = gridA[ai + 2];
      const bx = x + bOffX;
      const bi = (by * bw + bx) * 3;
      const rB0 = gridB[bi], gB0 = gridB[bi + 1], bB0 = gridB[bi + 2];

      const centerD = pxDiffRgb(rA0, gA0, bA0, rB0, gB0, bB0);
      if (centerD <= 15) {
        diffRaw[rowA + x] = centerD | 0;
        continue;
      }

      // Минимум A(x,y) по 3x3 окрестности в B
      let minAB = centerD;
      for (let oy = -1; oy <= 1 && minAB > 12; oy++) {
        const nbRow = (by + oy) * bw;
        for (let ox = -1; ox <= 1; ox++) {
          if (ox === 0 && oy === 0) continue;
          const nbi = (nbRow + bx + ox) * 3;
          const d = pxDiffRgb(rA0, gA0, bA0, gridB[nbi], gridB[nbi + 1], gridB[nbi + 2]);
          if (d < minAB) minAB = d;
        }
      }
      // Минимум B(x,y) по 3x3 окрестности в A
      let minBA = centerD;
      for (let oy = -1; oy <= 1 && minBA > 12; oy++) {
        const naRow = (y + oy) * gw;
        for (let ox = -1; ox <= 1; ox++) {
          if (ox === 0 && oy === 0) continue;
          const nai = (naRow + x + ox) * 3;
          const d = pxDiffRgb(gridA[nai], gridA[nai + 1], gridA[nai + 2], rB0, gB0, bB0);
          if (d < minBA) minBA = d;
        }
      }
      diffRaw[rowA + x] = (minAB >= minBA ? minAB : minBA) | 0;
    }
  }

  // 3) Сглаживание 3x3 + маска краёв рамки (2.2%) + маска ignoreBoxes1000 (уже отмеченные зоны / UI / прошлые исключения)
  const diffSmooth = new Uint8Array(gw * gh);
  const borderX = Math.max(3, Math.round(gw * 0.022));
  const borderY = Math.max(3, Math.round(gh * 0.022));

  // Маска исключений: 1 = исключено
  const ignoredMask = new Uint8Array(gw * gh);
  const markIgnoredRect = (ix1, iy1, ix2, iy2) => {
    const pad = Math.max(4, Math.round(Math.min(gw, gh) * 0.015));
    const cx1 = clampInt(ix1 - pad, 0, gw - 1);
    const cy1 = clampInt(iy1 - pad, 0, gh - 1);
    const cx2 = clampInt(ix2 + pad, 0, gw - 1);
    const cy2 = clampInt(iy2 + pad, 0, gh - 1);
    for (let y = cy1; y <= cy2; y++) {
      const off = y * gw;
      for (let x = cx1; x <= cx2; x++) ignoredMask[off + x] = 1;
    }
  };

  if (Array.isArray(ignoreBoxes1000) && ignoreBoxes1000.length) {
    const bAlignOrigX = bOrigX + bestDx / scale;
    const bAlignOrigY = bOrigY + bestDy / scale;
    for (const ib of ignoreBoxes1000) {
      if (!ib || typeof ib !== "object") continue;
      const px1 = (Math.min(Number(ib.x1), Number(ib.x2)) / 1000) * w;
      const py1 = (Math.min(Number(ib.y1), Number(ib.y2)) / 1000) * h;
      const px2 = (Math.max(Number(ib.x1), Number(ib.x2)) / 1000) * w;
      const py2 = (Math.max(Number(ib.y1), Number(ib.y2)) / 1000) * h;
      if (![px1, py1, px2, py2].every(Number.isFinite) || px2 <= px1 || py2 <= py1) continue;
      // Проверяем пересечение и с областью A, и с выровненной областью B
      for (const [ox, oy] of [[aOrigX, aOrigY], [bAlignOrigX, bAlignOrigY]]) {
        const lx1 = (px1 - ox) * scale;
        const ly1 = (py1 - oy) * scale;
        const lx2 = (px2 - ox) * scale;
        const ly2 = (py2 - oy) * scale;
        if (lx2 > 0 && ly2 > 0 && lx1 < gw && ly1 < gh) {
          markIgnoredRect(lx1, ly1, lx2, ly2);
        }
      }
    }
  }

  let sumD = 0;
  let sumD2 = 0;
  let validCnt = 0;
  for (let y = borderY; y < gh - borderY; y++) {
    const r0 = (y - 1) * gw;
    const r1 = y * gw;
    const r2 = (y + 1) * gw;
    for (let x = borderX; x < gw - borderX; x++) {
      if (ignoredMask[r1 + x]) continue;
      const avg = (
        diffRaw[r0 + x - 1] + diffRaw[r0 + x] + diffRaw[r0 + x + 1] +
        diffRaw[r1 + x - 1] + diffRaw[r1 + x] * 2 + diffRaw[r1 + x + 1] +
        diffRaw[r2 + x - 1] + diffRaw[r2 + x] + diffRaw[r2 + x + 1]
      ) / 10;
      const v = avg | 0;
      diffSmooth[r1 + x] = v;
      sumD += v;
      sumD2 += v * v;
      validCnt++;
    }
  }

  if (validCnt < 100) {
    return { ok: true, candidates: [], alignment: { dxPx: Math.round(bestDx / scale), dyPx: Math.round(bestDy / scale), matchedScore: Math.round((1 - Math.min(1, bestErr / 60)) * 100) / 100 } };
  }

  const meanD = sumD / validCnt;
  const stdD = Math.sqrt(Math.max(0, sumD2 / validCnt - meanD * meanD));
  const thr = Math.max(18, Math.min(54, Math.round(meanD + 2.75 * stdD)));

  // 4) Поиск 8-связных компонент
  const visited = new Uint8Array(gw * gh);
  const queue = new Int32Array(gw * gh);
  const rawBlobs = [];
  const panelArea = gw * gh;

  for (let y = borderY; y < gh - borderY; y++) {
    const row = y * gw;
    for (let x = borderX; x < gw - borderX; x++) {
      const idx = row + x;
      if (visited[idx] || diffSmooth[idx] < thr) continue;
      visited[idx] = 1;
      let head = 0;
      let tail = 0;
      queue[tail++] = idx;

      let minX = x, maxX = x, minY = y, maxY = y;
      let pixCnt = 0;
      let sumVal = 0;
      let peakVal = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % gw;
        const cy = (cur - cx) / gw;
        const val = diffSmooth[cur];
        pixCnt++;
        sumVal += val;
        if (val > peakVal) peakVal = val;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let oy = -1; oy <= 1; oy++) {
          const ny = cy + oy;
          if (ny < borderY || ny >= gh - borderY) continue;
          const nrow = ny * gw;
          for (let ox = -1; ox <= 1; ox++) {
            if (ox === 0 && oy === 0) continue;
            const nx = cx + ox;
            if (nx < borderX || nx >= gw - borderX) continue;
            const nIdx = nrow + nx;
            if (!visited[nIdx] && diffSmooth[nIdx] >= thr) {
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }
      }

      const bwBlob = maxX - minX + 1;
      const bhBlob = maxY - minY + 1;
      if (pixCnt < 10 || (bwBlob < 4 && bhBlob < 4)) continue;
      if (bwBlob * bhBlob > panelArea * 0.34) continue;
      if (peakVal < Math.max(24, thr + 3)) continue;

      rawBlobs.push({
        x1: minX,
        y1: minY,
        x2: maxX,
        y2: maxY,
        pixCnt,
        sumVal,
        peakVal
      });
    }
  }

  // 5) Слияние близких фрагментов одного отличия (например, шляпа + лицо в пределах 2.8% ширины панели)
  const mergeGap = Math.max(8, Math.round(Math.min(gw, gh) * 0.028));
  const merged = [];
  for (const b of rawBlobs) {
    merged.push({ ...b });
  }
  let didMerge = true;
  while (didMerge) {
    didMerge = false;
    for (let i = 0; i < merged.length; i++) {
      for (let j = i + 1; j < merged.length; j++) {
        const a = merged[i];
        const b = merged[j];
        const overlapX = a.x1 - mergeGap <= b.x2 && b.x1 - mergeGap <= a.x2;
        const overlapY = a.y1 - mergeGap <= b.y2 && b.y1 - mergeGap <= a.y2;
        if (overlapX && overlapY) {
          const nx1 = Math.min(a.x1, b.x1);
          const ny1 = Math.min(a.y1, b.y1);
          const nx2 = Math.max(a.x2, b.x2);
          const ny2 = Math.max(a.y2, b.y2);
          if ((nx2 - nx1 + 1) * (ny2 - ny1 + 1) <= panelArea * 0.34) {
            a.x1 = nx1; a.y1 = ny1; a.x2 = nx2; a.y2 = ny2;
            a.pixCnt += b.pixCnt;
            a.sumVal += b.sumVal;
            a.peakVal = Math.max(a.peakVal, b.peakVal);
            merged.splice(j, 1);
            didMerge = true;
            break;
          }
        }
      }
      if (didMerge) break;
    }
  }

  // 6) Ранжирование и пересчёт координат обратно в [0..1000] исходного кадра для A и выровненного B
  const bAlignOrigX = bOrigX + bestDx / scale;
  const bAlignOrigY = bOrigY + bestDy / scale;
  const invS = 1 / scale;

  const toFrameBox = (origX, origY, b) => {
    const padWork = 2;
    const px1 = Math.max(0, origX + (b.x1 - padWork) * invS);
    const py1 = Math.max(0, origY + (b.y1 - padWork) * invS);
    const px2 = Math.min(w, origX + (b.x2 + 1 + padWork) * invS);
    const py2 = Math.min(h, origY + (b.y2 + 1 + padWork) * invS);
    const nx1 = clamp1000((px1 / w) * 1000);
    const ny1 = clamp1000((py1 / h) * 1000);
    const nx2 = Math.max(nx1 + 4, clamp1000((px2 / w) * 1000));
    const ny2 = Math.max(ny1 + 4, clamp1000((py2 / h) * 1000));
    return { x1: Math.min(nx1, 996), y1: Math.min(ny1, 996), x2: Math.min(1000, nx2), y2: Math.min(1000, ny2) };
  };

  const scored = merged
    .map((b) => {
      const meanVal = b.sumVal / Math.max(1, b.pixCnt);
      const score = Math.sqrt(b.pixCnt) * (meanVal * 0.58 + b.peakVal * 0.42);
      return {
        blob: b,
        meanDiff: Math.round(meanVal * 10) / 10,
        peakDiff: Math.round(b.peakVal),
        pixelCount: b.pixCnt,
        score: Math.round(score * 10) / 10,
        boxA_frame1000: toFrameBox(aOrigX, aOrigY, b),
        boxB_frame1000: toFrameBox(bAlignOrigX, bAlignOrigY, b)
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(10, Number(maxCandidates) || 6)))
    .map((c, idx) => ({
      diffId: idx + 1,
      boxA_frame1000: c.boxA_frame1000,
      boxB_frame1000: c.boxB_frame1000,
      score: c.score,
      meanDiff: c.meanDiff,
      peakDiff: c.peakDiff,
      pixelCount: c.pixelCount
    }));

  return {
    ok: true,
    candidates: scored,
    alignment: {
      dxPx: Math.round(bestDx * invS),
      dyPx: Math.round(bestDy * invS),
      matchedScore: Math.round((1 - Math.min(1, bestErr / 60)) * 100) / 100,
      threshold: thr
    }
  };
}

/**
 * Полный инструмент compare_regions: локально сравнивает две области (regionA1000, regionB1000)
 * из оригинального lossless fullPngBuffer и собирает пронумерованный контакт-лист PNG (#1 [A|B], #2 [A|B]...),
 * чтобы сама VLM визуально отсеяла рамки/UI/уже отмеченные зоны и подтвердила только реальные отличия.
 */
function compareRegionsWithContactSheet({
  fullPngBuffer,
  workRectPhys = null,
  displayPhysSize = null,
  regionA1000,
  regionB1000,
  ignoreFrameBoxes1000 = [],
  excludedDisplayBoxes1000 = [],
  maxCandidates = 6,
  nativeImage: niOverride = null
} = {}) {
  const ni = resolveNativeImage(niOverride);
  if (!ni || !fullPngBuffer || !fullPngBuffer.length || !regionA1000 || !regionB1000) {
    return { ok: false, candidates: [], contactSheetBase64: "", mime: "image/png", error: "Нет исходного кадра или областей" };
  }
  const baseImg = ni.createFromBuffer(fullPngBuffer);
  if (!baseImg || baseImg.isEmpty()) {
    return { ok: false, candidates: [], contactSheetBase64: "", mime: "image/png", error: "Ошибка чтения кадра" };
  }
  const fullSz = baseImg.getSize();
  const dispSize = displayPhysSize && displayPhysSize.width > 0 && displayPhysSize.height > 0
    ? displayPhysSize
    : { width: fullSz.width, height: fullSz.height };
  const hasFrame = Boolean(workRectPhys && Number(workRectPhys.width) > 32 && Number(workRectPhys.height) > 32);
  const fx = hasFrame ? clampInt(workRectPhys.x, 0, Math.max(0, fullSz.width - 1)) : 0;
  const fy = hasFrame ? clampInt(workRectPhys.y, 0, Math.max(0, fullSz.height - 1)) : 0;
  const frame = hasFrame
    ? { x: fx, y: fy, width: clampInt(workRectPhys.width, 1, fullSz.width - fx), height: clampInt(workRectPhys.height, 1, fullSz.height - fy) }
    : { x: 0, y: 0, width: fullSz.width, height: fullSz.height };

  const frameImg = (frame.x === 0 && frame.y === 0 && frame.width === fullSz.width && frame.height === fullSz.height)
    ? baseImg
    : baseImg.crop(frame);
  if (!frameImg || frameImg.isEmpty()) {
    return { ok: false, candidates: [], contactSheetBase64: "", mime: "image/png", error: "Пустой рабочий кадр" };
  }
  const fSz = frameImg.getSize();
  const frameBgra = frameImg.toBitmap();

  // Собираем все маски игнорирования (от модели + прошлые исключения Alt+Shift+R) в координатах кадра
  const allIgnoreFrame = Array.isArray(ignoreFrameBoxes1000) ? ignoreFrameBoxes1000.filter(Boolean).slice() : [];
  if (Array.isArray(excludedDisplayBoxes1000) && excludedDisplayBoxes1000.length) {
    for (const ex of excludedDisplayBoxes1000) {
      const m = mapDisplayBoxToSubRect1000(ex, frame, dispSize);
      if (m) allIgnoreFrame.push(m);
    }
  }

  const cmp = compareTwoRegionsBgra({
    bgra: frameBgra,
    width: fSz.width,
    height: fSz.height,
    regionA1000,
    regionB1000,
    ignoreBoxes1000: allIgnoreFrame,
    maxCandidates: Math.max(1, Math.min(6, Number(maxCandidates) || 6))
  });
  if (!cmp.ok) {
    return { ok: false, candidates: [], alignment: cmp.alignment, contactSheetBase64: "", mime: "image/png", error: cmp.error || "Ошибка сравнения" };
  }

  const enriched = cmp.candidates.map((c) => ({
    ...c,
    boxA_display1000: mapSubRectBoxToDisplay1000(c.boxA_frame1000, frame, dispSize),
    boxB_display1000: mapSubRectBoxToDisplay1000(c.boxB_frame1000, frame, dispSize)
  }));

  if (!enriched.length) {
    return {
      ok: true,
      candidates: [],
      alignment: cmp.alignment,
      contactSheetBase64: "",
      mime: "image/png",
      sheetSize: { width: 0, height: 0 }
    };
  }

  // Строим пронумерованный lossless контакт-лист #1..#K: сверху тёмная шапка (#N  A  |  B), ниже пара [A | B] без оверлеев поверх картинки
  const cellW = 196;
  const cellH = 196;
  const headerH = 26;
  const midGap = 6;
  const tileGap = 10;
  const tileW = cellW * 2 + midGap;
  const tileH = headerH + cellH;
  const cols = enriched.length >= 4 ? 2 : 1;
  const rows = Math.ceil(enriched.length / cols);
  const sheetW = cols * tileW + (cols + 1) * tileGap;
  const sheetH = rows * tileH + (rows + 1) * tileGap;

  const sheetBgra = Buffer.alloc(sheetW * sheetH * 4);
  // Тёмно-графитовый фон листа (#12161E)
  for (let i = 0; i < sheetBgra.length; i += 4) {
    sheetBgra[i] = 30;      // B
    sheetBgra[i + 1] = 22;  // G
    sheetBgra[i + 2] = 18;  // R
    sheetBgra[i + 3] = 255; // A
  }

  const cropPatchToCell = (boxFrame1000, sidePhys) => {
    const cx = frame.x + ((boxFrame1000.x1 + boxFrame1000.x2) / 2000) * frame.width;
    const cy = frame.y + ((boxFrame1000.y1 + boxFrame1000.y2) / 2000) * frame.height;
    const sx = clampInt(cx - sidePhys / 2, 0, Math.max(0, fullSz.width - sidePhys));
    const sy = clampInt(cy - sidePhys / 2, 0, Math.max(0, fullSz.height - sidePhys));
    const sw = Math.max(8, Math.min(sidePhys, fullSz.width - sx));
    const sh = Math.max(8, Math.min(sidePhys, fullSz.height - sy));
    let img = baseImg.crop({ x: sx, y: sy, width: sw, height: sh });
    if (!img || img.isEmpty()) return null;
    img = img.resize({ width: cellW, height: cellH, quality: "good" });
    let bg = img.toBitmap();
    const br = analyzeBgraBrightness(bg, cellW, cellH);
    if (br.isDark) {
      const lifted = applyShadowLiftAndUnsharpBgra(bg, cellW, cellH, { brightness: br });
      if (lifted.applied) bg = lifted.buffer;
    }
    return bg;
  };

  for (let idx = 0; idx < enriched.length; idx++) {
    const c = enriched[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const tx = tileGap + col * (tileW + tileGap);
    const ty = tileGap + row * (tileH + tileGap);

    // Заливка шапки тайла (#1E2634)
    for (let y = ty; y < ty + headerH; y++) {
      for (let x = tx; x < tx + tileW; x++) {
        const p = (y * sheetW + x) * 4;
        sheetBgra[p] = 52; sheetBgra[p + 1] = 38; sheetBgra[p + 2] = 30; sheetBgra[p + 3] = 255;
      }
    }
    // Яркий вертикальный разделитель между A и B (#38BDF8)
    for (let y = ty + headerH; y < ty + tileH; y++) {
      for (let x = tx + cellW; x < tx + cellW + midGap; x++) {
        const p = (y * sheetW + x) * 4;
        sheetBgra[p] = 248; sheetBgra[p + 1] = 189; sheetBgra[p + 2] = 56; sheetBgra[p + 3] = 255;
      }
    }

    drawMiniTextBgra(sheetBgra, sheetW, sheetH, `#${c.diffId}`, tx + 8, ty + 6, 2, [56, 224, 255]);
    drawMiniTextBgra(sheetBgra, sheetW, sheetH, "A", tx + Math.round(cellW / 2) - 5, ty + 6, 2, [235, 242, 252]);
    drawMiniTextBgra(sheetBgra, sheetW, sheetH, "B", tx + cellW + midGap + Math.round(cellW / 2) - 5, ty + 6, 2, [235, 242, 252]);

    const bwPx = Math.max(((c.boxA_frame1000.x2 - c.boxA_frame1000.x1) / 1000) * frame.width, ((c.boxB_frame1000.x2 - c.boxB_frame1000.x1) / 1000) * frame.width);
    const bhPx = Math.max(((c.boxA_frame1000.y2 - c.boxA_frame1000.y1) / 1000) * frame.height, ((c.boxB_frame1000.y2 - c.boxB_frame1000.y1) / 1000) * frame.height);
    const sidePhys = clampInt(Math.max(bwPx, bhPx) * 2.6, 108, Math.min(320, Math.min(fullSz.width, fullSz.height)));

    const patchA = cropPatchToCell(c.boxA_frame1000, sidePhys);
    const patchB = cropPatchToCell(c.boxB_frame1000, sidePhys);
    if (patchA) blitBgraPatch(sheetBgra, sheetW, sheetH, patchA, cellW, cellH, tx, ty + headerH);
    if (patchB) blitBgraPatch(sheetBgra, sheetW, sheetH, patchB, cellW, cellH, tx + cellW + midGap, ty + headerH);
  }

  const sheetImg = ni.createFromBitmap(sheetBgra, { width: sheetW, height: sheetH });
  const pngBuf = sheetImg.toPNG();
  return {
    ok: true,
    candidates: enriched,
    alignment: cmp.alignment,
    contactSheetBase64: pngBuf && pngBuf.length ? pngBuf.toString("base64") : "",
    mime: "image/png",
    bytes: pngBuf ? pngBuf.length : 0,
    sheetSize: { width: sheetW, height: sheetH }
  };
}

module.exports = {
  DARK_LUMA_THRESHOLD,
  ZOOM_PAD_FACTOR,
  ZOOM_MIN_SIDE_PX,
  ZOOM_MAX_SIDE_PX,
  TILE_OVERLAP_RATIO,
  TILE_MAX_WIDTH_PX,
  WINDOW_CROP_MIN_AREA_RATIO,
  WINDOW_CROP_MAX_AREA_RATIO,
  queryMentionsSystemOrDesktop,
  computeWindowCropRectPhys,
  mapSubRectBoxToDisplay1000,
  mapDisplayBoxToSubRect1000,
  mapAbsolutePhysRectToFrame1000,
  analyzeBgraBrightness,
  buildShadowLiftLut,
  applyShadowLiftAndUnsharpBgra,
  computeZoomRectPhys,
  computeTiles2x2RectsPhys,
  drawExclusionMasksBgra,
  drawHighlightMarkersBgra,
  renderAnnotatedCopilotScreenshot,
  prepareCopilotWorkingImage,
  cropZoomInLosslessPng,
  buildTiles2x2Jpegs,
  inspectRegionsLosslessPngs,
  compareTwoRegionsBgra,
  compareRegionsWithContactSheet
};
