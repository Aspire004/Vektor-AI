// Автономный генератор QR-кодов (ISO/IEC 18004, версии 1–20, уровень коррекции M, UTF-8 Byte Mode, 0 зависимостей)
(function (root) {
  "use strict";

  // ISO/IEC 18004 Table 9 (ECC Level M): [eccCodewordsPerBlock, totalBlocks] для версий 1..20
  const ECC_M = [
    null,
    [10, 1], [16, 1], [26, 1], [18, 2], [24, 2],
    [16, 4], [18, 4], [22, 4], [22, 5], [26, 5],
    [30, 5], [22, 8], [22, 9], [24, 9], [24, 10],
    [28, 10], [28, 11], [26, 13], [26, 14], [26, 16]
  ];

  // GF(256) с примитивным полиномом x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
  function gfMul(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }

  function rsGenerator(degree) {
    let poly = new Uint8Array(degree);
    poly[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < degree; j++) {
        poly[j] = gfMul(poly[j], root);
        if (j + 1 < degree) poly[j] ^= poly[j + 1];
      }
      root = gfMul(root, 0x02);
    }
    return poly;
  }

  function rsRemainder(data, eccLen) {
    const gen = rsGenerator(eccLen);
    const rem = new Uint8Array(eccLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < eccLen - 1; j++) rem[j] = rem[j + 1];
      rem[eccLen - 1] = 0;
      for (let j = 0; j < eccLen; j++) {
        rem[j] ^= gfMul(gen[j], factor);
      }
    }
    return rem;
  }

  function getAlignmentCenters(ver) {
    if (ver <= 1) return [];
    const numAlign = Math.floor(ver / 7) + 2;
    const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
    const res = [6];
    for (let pos = ver * 4 + 10; res.length < numAlign; pos -= step) {
      res.splice(1, 0, pos);
    }
    return res;
  }

  function getNumRawDataModules(ver) {
    let res = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const numAlign = Math.floor(ver / 7) + 2;
      res -= (25 * numAlign - 10) * numAlign - 55;
      if (ver >= 7) res -= 36;
    }
    return res;
  }

  function getDataCapacityBytes(ver) {
    const totalCw = Math.floor(getNumRawDataModules(ver) / 8);
    const [eccPerBlock, numBlocks] = ECC_M[ver];
    return totalCw - eccPerBlock * numBlocks;
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return Array.from(new TextEncoder().encode(String(str || "")));
    }
    const enc = unescape(encodeURIComponent(String(str || "")));
    const arr = [];
    for (let i = 0; i < enc.length; i++) arr.push(enc.charCodeAt(i));
    return arr;
  }

  function pickVersion(byteLen) {
    for (let v = 1; v <= 20; v++) {
      const countBits = v <= 9 ? 8 : 16;
      const capBits = getDataCapacityBytes(v) * 8;
      if (4 + countBits + byteLen * 8 <= capBits) return v;
    }
    return -1;
  }

  function buildDataCodewords(bytes, ver) {
    const capBytes = getDataCapacityBytes(ver);
    const capBits = capBytes * 8;
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    // Byte mode indicator = 0100
    pushBits(0x4, 4);
    pushBits(bytes.length, ver <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    // Terminator (до 4 нулей) + выравнивание до границы байта
    const term = Math.min(4, capBits - bits.length);
    for (let i = 0; i < term; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    // Заполнение чередующимися байтами 0xEC, 0x11
    let padToggle = 0;
    while (bits.length < capBits) {
      pushBits(padToggle ? 0x11 : 0xEC, 8);
      padToggle ^= 1;
    }

    const out = new Uint8Array(capBytes);
    for (let i = 0; i < capBytes; i++) {
      let b = 0;
      for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k];
      out[i] = b;
    }
    return out;
  }

  function interleaveBlocks(dataCw, ver) {
    const totalCw = Math.floor(getNumRawDataModules(ver) / 8);
    const [eccPerBlock, numBlocks] = ECC_M[ver];
    const numShortBlocks = numBlocks - (totalCw % numBlocks);
    const shortBlockLen = Math.floor(totalCw / numBlocks);

    const dataBlocks = [];
    const eccBlocks = [];
    let offset = 0;
    for (let i = 0; i < numBlocks; i++) {
      const dataLen = shortBlockLen - eccPerBlock + (i < numShortBlocks ? 0 : 1);
      const blk = dataCw.slice(offset, offset + dataLen);
      offset += dataLen;
      dataBlocks.push(blk);
      eccBlocks.push(rsRemainder(blk, eccPerBlock));
    }

    const res = [];
    const maxDataLen = shortBlockLen - eccPerBlock + (numShortBlocks < numBlocks ? 1 : 0);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < numBlocks; b++) {
        if (i < dataBlocks[b].length) res.push(dataBlocks[b][i]);
      }
    }
    for (let i = 0; i < eccPerBlock; i++) {
      for (let b = 0; b < numBlocks; b++) {
        res.push(eccBlocks[b][i]);
      }
    }
    return new Uint8Array(res);
  }

  function createMatrix(size) {
    const m = [];
    for (let y = 0; y < size; y++) m.push(new Uint8Array(size));
    return m;
  }

  function drawFunctionPatterns(ver, size, modules, isFunc) {
    const setF = (x, y, dark) => {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      modules[y][x] = dark ? 1 : 0;
      isFunc[y][x] = 1;
    };

    // Линии синхронизации (Timing patterns)
    for (let i = 0; i < size; i++) {
      setF(6, i, i % 2 === 0);
      setF(i, 6, i % 2 === 0);
    }

    // 3 поисковых узора (Finder patterns + разделители)
    const drawFinder = (cx, cy) => {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setF(cx + dx, cy + dy, dist !== 2 && dist !== 4);
        }
      }
    };
    drawFinder(3, 3);
    drawFinder(size - 4, 3);
    drawFinder(3, size - 4);

    // Направляющие узоры (Alignment patterns)
    const centers = getAlignmentCenters(ver);
    for (let i = 0; i < centers.length; i++) {
      for (let j = 0; j < centers.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) {
          continue;
        }
        const cx = centers[i], cy = centers[j];
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const dist = Math.max(Math.abs(dx), Math.abs(dy));
            setF(cx + dx, cy + dy, dist !== 1);
          }
        }
      }
    }

    // Резерв под Format Info (перезапишется после выбора маски)
    drawFormatBits(size, 0, modules, isFunc);

    // Version Info для версий >= 7
    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
      const bits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const dark = ((bits >>> i) & 1) !== 0;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setF(a, b, dark);
        setF(b, a, dark);
      }
    }
  }

  function drawFormatBits(size, mask, modules, isFunc) {
    // ECC Level M = 00 (в 5-битном формате: 00 << 3 | mask)
    const data = (0 << 3) | (mask & 7);
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;

    const setF = (x, y, dark) => {
      modules[y][x] = dark ? 1 : 0;
      isFunc[y][x] = 1;
    };

    for (let i = 0; i <= 5; i++) setF(8, i, ((bits >>> i) & 1) !== 0);
    setF(8, 7, ((bits >>> 6) & 1) !== 0);
    setF(8, 8, ((bits >>> 7) & 1) !== 0);
    setF(7, 8, ((bits >>> 8) & 1) !== 0);
    for (let i = 9; i < 15; i++) setF(14 - i, 8, ((bits >>> i) & 1) !== 0);

    for (let i = 0; i < 8; i++) setF(size - 1 - i, 8, ((bits >>> i) & 1) !== 0);
    for (let i = 8; i < 15; i++) setF(8, size - 15 + i, ((bits >>> i) & 1) !== 0);
    setF(8, size - 8, true); // Обязательный тёмный модуль
  }

  function placeCodewords(size, allCw, modules, isFunc) {
    let bitIdx = 0;
    const totalBits = allCw.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!isFunc[y][x] && bitIdx < totalBits) {
            const dark = ((allCw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
            modules[y][x] = dark ? 1 : 0;
            bitIdx++;
          }
        }
      }
    }
  }

  function applyMask(size, mask, modules, isFunc) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (isFunc[y][x]) continue;
        let inv = false;
        switch (mask) {
          case 0: inv = (x + y) % 2 === 0; break;
          case 1: inv = y % 2 === 0; break;
          case 2: inv = x % 3 === 0; break;
          case 3: inv = (x + y) % 3 === 0; break;
          case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
          case 5: inv = (x * y) % 2 + (x * y) % 3 === 0; break;
          case 6: inv = ((x * y) % 2 + (x * y) % 3) % 2 === 0; break;
          case 7: inv = ((x + y) % 2 + (x * y) % 3) % 2 === 0; break;
        }
        if (inv) modules[y][x] ^= 1;
      }
    }
  }

  function computePenalty(size, modules) {
    let pen = 0;
    // 1. Строки и столбцы с 5+ одинаковыми модулями подряд
    for (let y = 0; y < size; y++) {
      let runCol = modules[y][0], runLen = 1;
      for (let x = 1; x < size; x++) {
        if (modules[y][x] === runCol) {
          runLen++;
          if (runLen === 5) pen += 3;
          else if (runLen > 5) pen += 1;
        } else {
          runCol = modules[y][x];
          runLen = 1;
        }
      }
    }
    for (let x = 0; x < size; x++) {
      let runCol = modules[0][x], runLen = 1;
      for (let y = 1; y < size; y++) {
        if (modules[y][x] === runCol) {
          runLen++;
          if (runLen === 5) pen += 3;
          else if (runLen > 5) pen += 1;
        } else {
          runCol = modules[y][x];
          runLen = 1;
        }
      }
    }
    // 2. Блоки 2x2 одного цвета
    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const c = modules[y][x];
        if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) pen += 3;
      }
    }
    // 3. Баланс тёмных и светлых модулей
    let dark = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) dark += modules[y][x];
    }
    const total = size * size;
    const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
    if (k > 0) pen += k * 10;
    return pen;
  }

  function encode(text) {
    const bytes = utf8Bytes(text);
    const ver = pickVersion(bytes.length);
    if (ver < 1) {
      throw new Error("Текст слишком длинный для QR-кода (макс. 666 байт)");
    }
    const size = ver * 4 + 17;
    const dataCw = buildDataCodewords(bytes, ver);
    const allCw = interleaveBlocks(dataCw, ver);

    const modules = createMatrix(size);
    const isFunc = createMatrix(size);
    drawFunctionPatterns(ver, size, modules, isFunc);
    placeCodewords(size, allCw, modules, isFunc);

    let bestMask = 0;
    let minPen = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      applyMask(size, mask, modules, isFunc);
      drawFormatBits(size, mask, modules, isFunc);
      const p = computePenalty(size, modules);
      if (p < minPen) {
        minPen = p;
        bestMask = mask;
      }
      applyMask(size, mask, modules, isFunc); // откат
    }

    applyMask(size, bestMask, modules, isFunc);
    drawFormatBits(size, bestMask, modules, isFunc);
    return { version: ver, size, mask: bestMask, modules };
  }

  function drawToCanvas(canvas, text, opts = {}) {
    const qr = encode(text);
    const quiet = typeof opts.quiet === "number" ? opts.quiet : 4;
    const fg = opts.fg || "#0f172a";
    const bg = opts.bg || "#ffffff";
    const targetPx = Math.max(120, Number(opts.size) || 260);
    const totalModules = qr.size + quiet * 2;
    const scale = Math.max(2, Math.floor(targetPx / totalModules));
    const pxSize = totalModules * scale;

    canvas.width = pxSize;
    canvas.height = pxSize;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, pxSize, pxSize);
    ctx.fillStyle = fg;
    for (let y = 0; y < qr.size; y++) {
      for (let x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) {
          ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
        }
      }
    }
    return { ...qr, pxSize };
  }

  function toDataUrl(text, opts = {}) {
    if (typeof document === "undefined") return "";
    const c = document.createElement("canvas");
    drawToCanvas(c, text, { size: 520, quiet: 4, ...opts });
    return c.toDataURL("image/png");
  }

  const api = { encode, drawToCanvas, toDataUrl };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.VektorQR = api;
})(typeof window !== "undefined" ? window : globalThis);
