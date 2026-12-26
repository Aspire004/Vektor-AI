// Качественный автономный кодировщик GIF89a (0 зависимостей, адаптивная 256-цветная палитра Median-Cut + Bayer 2x2 dithering + LZW)
(function (root) {
  "use strict";

  // Строим адаптивную 256-цветную палитру по реальным цветам кадров (5-битный куб 32x32x32 -> Median Cut)
  function buildAdaptivePalette(frames, width, height) {
    const hist = new Uint32Array(32768);
    const totalPx = width * height;
    const stepF = Math.max(1, Math.floor(frames.length / 24));
    const stepP = Math.max(1, Math.floor(totalPx / 25000));

    for (let f = 0; f < frames.length; f += stepF) {
      const data = frames[f];
      for (let i = 0; i < totalPx; i += stepP) {
        const p = i * 4;
        const idx = ((data[p] >> 3) << 10) | ((data[p + 1] >> 3) << 5) | (data[p + 2] >> 3);
        hist[idx]++;
      }
    }

    const entries = [];
    for (let i = 0; i < 32768; i++) {
      if (hist[i] > 0) {
        entries.push({
          r: ((i >> 10) & 31) * 8 + 4,
          g: ((i >> 5) & 31) * 8 + 4,
          b: (i & 31) * 8 + 4,
          c: hist[i]
        });
      }
    }

    if (!entries.length) {
      const fallback = new Uint8Array(256 * 3);
      return { pal: fallback, lut: new Uint8Array(32768) };
    }

    // Median-Cut разбиение на <= 256 корзин
    const makeBox = (arr) => {
      let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0, count = 0;
      for (let i = 0; i < arr.length; i++) {
        const e = arr[i];
        if (e.r < rMin) rMin = e.r; if (e.r > rMax) rMax = e.r;
        if (e.g < gMin) gMin = e.g; if (e.g > gMax) gMax = e.g;
        if (e.b < bMin) bMin = e.b; if (e.b > bMax) bMax = e.b;
        count += e.c;
      }
      const dr = rMax - rMin, dg = gMax - gMin, db = bMax - bMin;
      const span = Math.max(dr, dg, db);
      const axis = dr >= dg && dr >= db ? "r" : (dg >= db ? "g" : "b");
      return { arr, count, span, axis };
    };

    const boxes = [makeBox(entries)];
    while (boxes.length < 256) {
      let bestIdx = -1;
      let bestScore = -1;
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (b.arr.length < 2 || b.span <= 0) continue;
        const sc = b.span * Math.log(b.count + 2);
        if (sc > bestScore) {
          bestScore = sc;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;
      const box = boxes.splice(bestIdx, 1)[0];
      const ax = box.axis;
      box.arr.sort((a, b) => a[ax] - b[ax]);
      const half = box.count / 2;
      let acc = 0;
      let split = 1;
      for (let i = 0; i < box.arr.length - 1; i++) {
        acc += box.arr[i].c;
        if (acc >= half) { split = i + 1; break; }
      }
      boxes.push(makeBox(box.arr.slice(0, split)));
      boxes.push(makeBox(box.arr.slice(split)));
    }

    const pal = new Uint8Array(256 * 3);
    const palCount = Math.min(256, boxes.length);
    for (let i = 0; i < palCount; i++) {
      const arr = boxes[i].arr;
      let sr = 0, sg = 0, sb = 0, sc = 0;
      for (let j = 0; j < arr.length; j++) {
        const e = arr[j];
        sr += e.r * e.c;
        sg += e.g * e.c;
        sb += e.b * e.c;
        sc += e.c;
      }
      pal[i * 3] = Math.min(255, Math.round(sr / Math.max(1, sc)));
      pal[i * 3 + 1] = Math.min(255, Math.round(sg / Math.max(1, sc)));
      pal[i * 3 + 2] = Math.min(255, Math.round(sb / Math.max(1, sc)));
    }

    // Быстрая таблица соответствия 15-bit RGB -> ближайший индекс в адаптивной палитре
    const lut = new Uint8Array(32768);
    for (let i = 0; i < 32768; i++) {
      if (hist[i] === 0 && false) continue; // заполняем все 32768 с учётом дизеринга
      const r = ((i >> 10) & 31) * 8 + 4;
      const g = ((i >> 5) & 31) * 8 + 4;
      const b = (i & 31) * 8 + 4;
      let best = 0;
      let bestDist = 1e9;
      for (let p = 0; p < palCount; p++) {
        const dr = r - pal[p * 3];
        const dg = g - pal[p * 3 + 1];
        const db = b - pal[p * 3 + 2];
        // Взвешенное перцептивное расстояние (глаз чувствительнее к зелёному)
        const d = dr * dr * 2 + dg * dg * 4 + db * db;
        if (d < bestDist) {
          bestDist = d;
          best = p;
          if (d <= 12) break;
        }
      }
      lut[i] = best;
    }

    return { pal, lut };
  }

  // Лёгкий упорядоченный дизеринг Bayer 2x2 (убирает ступеньки на градиентах, не мылит мелкий текст)
  const BAYER2 = [-4, 4, 2, -2];

  function quantizeFrameWithLut(rgba, width, height, lut) {
    const out = new Uint8Array(width * height);
    let idx = 0;
    for (let y = 0; y < height; y++) {
      const by = (y & 1) << 1;
      for (let x = 0; x < width; x++) {
        const p = idx << 2;
        const d = BAYER2[by | (x & 1)];
        let r = rgba[p] + d; if (r < 0) r = 0; else if (r > 255) r = 255;
        let g = rgba[p + 1] + d; if (g < 0) g = 0; else if (g > 255) g = 255;
        let b = rgba[p + 2] + d; if (b < 0) b = 0; else if (b > 255) b = 255;
        out[idx++] = lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
      }
    }
    return out;
  }

  function lzwEncode(indices, minCodeSize) {
    const clearCode = 1 << minCodeSize;
    const endCode = clearCode + 1;
    const out = [];
    let curByte = 0;
    let bitPos = 0;

    const emit = (code, size) => {
      let c = code;
      for (let i = 0; i < size; i++) {
        if (c & 1) curByte |= (1 << bitPos);
        c >>>= 1;
        bitPos++;
        if (bitPos === 8) {
          out.push(curByte);
          curByte = 0;
          bitPos = 0;
        }
      }
    };

    let codeSize = minCodeSize + 1;
    let nextCode = endCode + 1;
    const table = new Map();

    const reset = () => {
      table.clear();
      codeSize = minCodeSize + 1;
      nextCode = endCode + 1;
    };

    emit(clearCode, codeSize);
    if (indices.length === 0) {
      emit(endCode, codeSize);
      if (bitPos > 0) out.push(curByte);
      return out;
    }

    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      const hit = table.get(key);
      if (hit !== undefined) {
        prefix = hit;
      } else {
        emit(prefix, codeSize);
        if (nextCode < 4096) {
          table.set(key, nextCode++);
          if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
        } else {
          emit(clearCode, codeSize);
          reset();
        }
        prefix = k;
      }
    }
    emit(prefix, codeSize);
    emit(endCode, codeSize);
    if (bitPos > 0) out.push(curByte);
    return out;
  }

  function encodeGif(frames, width, height, delayCs = 8) {
    const { pal, lut } = buildAdaptivePalette(frames, width, height);
    const bytes = [];
    const pushStr = (s) => { for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i)); };
    const push16 = (v) => { bytes.push(v & 0xFF, (v >>> 8) & 0xFF); };

    pushStr("GIF89a");
    push16(width);
    push16(height);
    bytes.push(0xF7, 0x00, 0x00);
    for (let i = 0; i < pal.length; i++) bytes.push(pal[i]);

    // Netscape 2.0 loop forever
    bytes.push(0x21, 0xFF, 0x0B);
    pushStr("NETSCAPE2.0");
    bytes.push(0x03, 0x01, 0x00, 0x00, 0x00);

    const safeDelay = Math.max(4, Math.min(100, Math.round(delayCs)));
    for (let f = 0; f < frames.length; f++) {
      const idxData = quantizeFrameWithLut(frames[f], width, height, lut);
      bytes.push(0x21, 0xF9, 0x04, 0x04);
      push16(safeDelay);
      bytes.push(0x00, 0x00);

      bytes.push(0x2C);
      push16(0);
      push16(0);
      push16(width);
      push16(height);
      bytes.push(0x00);

      bytes.push(0x08);
      const lzw = lzwEncode(idxData, 8);
      for (let off = 0; off < lzw.length; off += 255) {
        const chunkLen = Math.min(255, lzw.length - off);
        bytes.push(chunkLen);
        for (let j = 0; j < chunkLen; j++) bytes.push(lzw[off + j]);
      }
      bytes.push(0x00);
    }

    bytes.push(0x3B);
    return new Uint8Array(bytes);
  }

  const api = { encodeGif };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.VektorGif = api;
})(typeof window !== "undefined" ? window : globalThis);
