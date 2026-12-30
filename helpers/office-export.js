"use strict";

// helpers/office-export.js — Детектор установленного Office, упаковщик PKZIP 2.0
// и генераторы документов .docx, .rtf, .xlsx, .pptx (0 внешних зависимостей).

const fs = require("fs");
const path = require("path");
const os = require("os");
const zlib = require("zlib");
const { execFile } = require("child_process");

// ==================== ДЕТЕКТОР WORD/АНАЛОГОВ И ГЕНЕРАТОР НАСТОЯЩИХ .DOCX / .RTF ====================
let cachedOfficeInfo = null;
let officeRegistryChecked = false;

function detectInstalledOfficeSuiteSync() {
  if (cachedOfficeInfo && cachedOfficeInfo.checkedAt && (Date.now() - cachedOfficeInfo.checkedAt < 10 * 60 * 1000)) {
    return cachedOfficeInfo;
  }
  const pf = process.env["ProgramFiles"] || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const candidates = [
    { name: "Microsoft Word", paths: [
      path.join(pf, "Microsoft Office", "root", "Office16", "WINWORD.EXE"),
      path.join(pf86, "Microsoft Office", "root", "Office16", "WINWORD.EXE"),
      path.join(pf, "Microsoft Office", "Office16", "WINWORD.EXE"),
      path.join(pf86, "Microsoft Office", "Office16", "WINWORD.EXE"),
      path.join(pf, "Microsoft Office", "Office15", "WINWORD.EXE"),
      path.join(pf86, "Microsoft Office", "Office15", "WINWORD.EXE"),
      path.join(pf, "Microsoft Office", "Office14", "WINWORD.EXE"),
      path.join(pf86, "Microsoft Office", "Office14", "WINWORD.EXE")
    ] },
    { name: "LibreOffice Writer", paths: [
      path.join(pf, "LibreOffice", "program", "swriter.exe"),
      path.join(pf86, "LibreOffice", "program", "swriter.exe"),
      path.join(pf, "LibreOffice", "program", "soffice.exe")
    ] },
    { name: "ONLYOFFICE", paths: [
      path.join(pf, "ONLYOFFICE", "DesktopEditors", "DesktopEditors.exe"),
      path.join(pf86, "ONLYOFFICE", "DesktopEditors", "DesktopEditors.exe"),
      path.join(localApp, "Programs", "ONLYOFFICE", "DesktopEditors", "DesktopEditors.exe")
    ] },
    { name: "WPS Office", paths: [
      path.join(localApp, "Kingsoft", "WPS Office", "ksolaunch.exe"),
      path.join(pf86, "Kingsoft", "WPS Office", "ksolaunch.exe"),
      path.join(pf, "Kingsoft", "WPS Office", "ksolaunch.exe")
    ] },
    { name: "Р7-Офис", paths: [
      path.join(pf, "R7-Office", "DesktopEditors", "DesktopEditors.exe"),
      path.join(pf86, "R7-Office", "DesktopEditors", "DesktopEditors.exe")
    ] },
    { name: "МойОфис", paths: [
      path.join(pf, "MyOffice", "MyOffice Text", "MyOfficeText.exe"),
      path.join(pf86, "MyOffice", "MyOffice Text", "MyOfficeText.exe")
    ] }
  ];
  for (const c of candidates) {
    for (const p of c.paths) {
      try {
        if (p && fs.existsSync(p)) {
          cachedOfficeInfo = { installed: true, name: c.name, exePath: p, checkedAt: Date.now() };
          return cachedOfficeInfo;
        }
      } catch (_) {}
    }
  }
  if (cachedOfficeInfo && cachedOfficeInfo.installed) return cachedOfficeInfo;
  cachedOfficeInfo = { installed: false, name: "", exePath: "", checkedAt: Date.now() };
  return cachedOfficeInfo;
}

function probeOfficeAssociationAsync() {
  if (officeRegistryChecked) return;
  officeRegistryChecked = true;
  const quick = detectInstalledOfficeSuiteSync();
  if (quick.installed) return;
  const ps = `
    $app = '';
    $uc = (Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.docx\\UserChoice' -ErrorAction SilentlyContinue).ProgId;
    if ($uc) { $app = $uc }
    if (-not $app) { $app = (Get-ItemProperty -Path 'Registry::HKEY_CLASSES_ROOT\\.docx' -ErrorAction SilentlyContinue).'(default)' }
    $wp = (Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Winword.exe' -ErrorAction SilentlyContinue).'(default)';
    if ($wp -and (Test-Path $wp)) { Write-Output ('WORD|' + $wp) }
    elseif ($app -and $app -notmatch '^(Unknown|AppX|EdgeHTML)') { Write-Output ('ASSOC|' + $app) }
  `;
  execFile("powershell.exe", ["-NoProfile", "-Command", ps], { windowsHide: true, timeout: 4500 }, (_err, stdout) => {
    const out = String(stdout || "").trim();
    if (!out) return;
    if (out.startsWith("WORD|")) {
      cachedOfficeInfo = { installed: true, name: "Microsoft Word", exePath: out.slice(5).trim(), checkedAt: Date.now() };
    } else if (out.startsWith("ASSOC|")) {
      const progId = out.slice(6).trim();
      let friendly = "редактор документов (.docx)";
      if (/word/i.test(progId)) friendly = "Microsoft Word";
      else if (/libreoffice|soffice/i.test(progId)) friendly = "LibreOffice Writer";
      else if (/onlyoffice/i.test(progId)) friendly = "ONLYOFFICE";
      else if (/wps|kwps|kingsoft/i.test(progId)) friendly = "WPS Office";
      else if (/r7/i.test(progId)) friendly = "Р7-Офис";
      else if (/myoffice/i.test(progId)) friendly = "МойОфис";
      cachedOfficeInfo = { installed: true, name: friendly, exePath: "", checkedAt: Date.now() };
    }
  });
}

// Стандартный CRC32 + упаковщик ZIP (PKZIP 2.0, без внешних библиотек) для генерации 100% валидных .docx
const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32Buf(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function buildMinimalZipBuffer(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 0x1F) << 11) | ((now.getMinutes() & 0x3F) << 5) | ((now.getSeconds() >> 1) & 0x1F);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7F) << 9) | (((now.getMonth() + 1) & 0x0F) << 5) | (now.getDate() & 0x1F);

  for (const f of files) {
    const nameBuf = Buffer.from(String(f.name).replace(/\\/g, "/"), "utf8");
    const rawBuf = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data || ""), "utf8");
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 6 });
    const crc = crc32Buf(rawBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lh.writeUInt16LE(8, 8);      // Deflate
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, compBuf);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function xmlEsc(s) {
  return String(s || "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildWordRunsFromInlineMd(text, baseOpts = {}) {
  const src = String(text || "");
  const tokens = [];
  const pushPlain = (txt) => {
    if (!txt) return;
    const prev = tokens[tokens.length - 1];
    if (prev && !prev.bold && !prev.italic && !prev.strike && !prev.code) prev.text += txt;
    else tokens.push({ text: txt });
  };
  // Сначала защищаем серии из 3+ подчёркиваний (поля бланков ____), а __bold__ матчим строго вне серий _ и без пробелов по краям
  const re = /(_{3,})|\*\*([^*\n]+?)\*\*|(?<!_)__(?!_|\s)([^_\n]+?)(?<!\s)__(?!_)|`([^`\n]+)`|~~([^~\n]+?)~~|\*([^*\n]+?)\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) pushPlain(src.slice(last, m.index));
    if (m[1] !== undefined) pushPlain(m[1]);
    else if (m[2] !== undefined) tokens.push({ text: m[2], bold: true });
    else if (m[3] !== undefined) tokens.push({ text: m[3], bold: true });
    else if (m[4] !== undefined) tokens.push({ text: m[4], code: true });
    else if (m[5] !== undefined) tokens.push({ text: m[5], strike: true });
    else if (m[6] !== undefined) tokens.push({ text: m[6], italic: true });
    last = re.lastIndex;
  }
  if (last < src.length) pushPlain(src.slice(last));
  if (!tokens.length) tokens.push({ text: "" });

  return tokens.map((tk) => {
    const rPr = [];
    if (tk.bold || baseOpts.bold) rPr.push("<w:b/>");
    if (tk.italic || baseOpts.italic) rPr.push("<w:i/>");
    if (tk.strike) rPr.push("<w:strike/>");
    if (tk.code) {
      rPr.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>');
      rPr.push('<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>');
      rPr.push('<w:sz w:val="20"/><w:szCs w:val="20"/>');
    } else if (baseOpts.color) {
      rPr.push(`<w:color w:val="${baseOpts.color}"/>`);
    }
    const rPrXml = rPr.length ? `<w:rPr>${rPr.join("")}</w:rPr>` : "";
    return `<w:r>${rPrXml}<w:t xml:space="preserve">${xmlEsc(tk.text)}</w:t></w:r>`;
  }).join("");
}

function isRussianOfficialDocumentMarkdown(mdText) {
  const src = String(mdText || "");
  if (/\[(?:right|sign)\]/i.test(src)) return true;
  return /(?:^|\n)\s*(?:\[center\]\s*)?(?:#{1,3}\s*)?(?:\*\*|__)?\s*(?:ЗАЯВЛЕНИЕ|ПРИКАЗ|ДОГОВОР|ДОВЕРЕННОСТЬ|ОБЪЯСНИТЕЛЬНАЯ|РАСПОРЯЖЕНИЕ|СЛУЖЕБНАЯ\s+ЗАПИСКА|АКТ|ПРЕТЕНЗИЯ|ХОДАТАЙСТВО)\b/i.test(src);
}

function buildDocxBufferFromMarkdown(mdText) {
  const rawMd = String(mdText || "").replace(/\r\n/g, "\n");
  const isRuOfficial = isRussianOfficialDocumentMarkdown(rawMd);
  const lines = rawMd.split("\n");
  const bodyBlocks = [];
  let inCode = false;
  let codeLines = [];
  let activeAlign = ""; // "" | "right" | "center" | "justify"
  let i = 0;

  const flushCode = () => {
    if (!codeLines.length) return;
    const rows = codeLines.map((cl) =>
      `<w:p><w:pPr><w:spacing w:before="20" w:after="20" w:line="240" w:lineRule="auto"/><w:ind w:left="240"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr><w:t xml:space="preserve">${xmlEsc(cl)}</w:t></w:r></w:p>`
    ).join("");
    bodyBlocks.push(rows);
    codeLines = [];
  };

  const renderAlignedParagraph = (text, align, isSingleLineTag = false) => {
    const t = String(text || "");
    const hM = t.trim().match(/^(#{1,3})\s+(.+)$/);
    if (hM) {
      const lvl = hM[1].length;
      const styleId = lvl === 1 ? "Heading1" : (lvl === 2 ? "Heading2" : "Heading3");
      const jcXml = align === "right" ? '<w:jc w:val="right"/>'
        : (align === "center" ? '<w:jc w:val="center"/>'
          : (align === "justify" ? '<w:jc w:val="both"/>' : ""));
      bodyBlocks.push(`<w:p><w:pPr><w:pStyle w:val="${styleId}"/>${jcXml}</w:pPr>${buildWordRunsFromInlineMd(hM[2])}</w:p>`);
      return;
    }
    if (align === "right") {
      bodyBlocks.push(`<w:p><w:pPr><w:jc w:val="right"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${buildWordRunsFromInlineMd(t)}</w:p>`);
      return;
    }
    if (align === "center") {
      const sp = isSingleLineTag
        ? '<w:spacing w:before="280" w:after="200" w:line="276" w:lineRule="auto"/>'
        : '<w:spacing w:before="120" w:after="120" w:line="276" w:lineRule="auto"/>';
      bodyBlocks.push(`<w:p><w:pPr><w:jc w:val="center"/>${sp}</w:pPr>${buildWordRunsFromInlineMd(t)}</w:p>`);
      return;
    }
    if (align === "justify") {
      bodyBlocks.push(`<w:p><w:pPr><w:jc w:val="both"/><w:ind w:firstLine="709"/><w:spacing w:before="0" w:after="120" w:line="276" w:lineRule="auto"/></w:pPr>${buildWordRunsFromInlineMd(t)}</w:p>`);
      return;
    }
    bodyBlocks.push(`<w:p><w:pPr><w:spacing w:before="0" w:after="120" w:line="276" w:lineRule="auto"/></w:pPr>${buildWordRunsFromInlineMd(t)}</w:p>`);
  };

  const renderSignLine = (inner) => {
    const cleanInner = String(inner || "").trim();
    const pipeIdx = cleanInner.indexOf("|");
    if (pipeIdx !== -1) {
      const leftPart = cleanInner.slice(0, pipeIdx).trim();
      const rightPart = cleanInner.slice(pipeIdx + 1).trim();
      bodyBlocks.push(
        `<w:p><w:pPr><w:spacing w:before="720" w:after="120" w:line="276" w:lineRule="auto"/><w:tabs><w:tab w:val="right" w:pos="9638"/></w:tabs></w:pPr>` +
        `${buildWordRunsFromInlineMd(leftPart)}<w:r><w:tab/></w:r>${buildWordRunsFromInlineMd(rightPart)}</w:p>`
      );
    } else {
      bodyBlocks.push(
        `<w:p><w:pPr><w:spacing w:before="720" w:after="120" w:line="276" w:lineRule="auto"/></w:pPr>${buildWordRunsFromInlineMd(cleanInner)}</w:p>`
      );
    }
  };

  while (i < lines.length) {
    let rawLine = lines[i];
    let trimmed = rawLine.trim();

    if (/^```/.test(trimmed)) {
      if (inCode) { flushCode(); inCode = false; }
      else { inCode = true; codeLines = []; }
      i++;
      continue;
    }
    if (inCode) {
      codeLines.push(rawLine);
      i++;
      continue;
    }

    // Тег подписи [sign]левая | правая[/sign] или однострочный [sign]левая | правая
    const signInline = trimmed.match(/^\[sign\](.+?)(?:\[\/sign\])?$/i);
    if (signInline && !/^\[sign\]$/i.test(trimmed)) {
      renderSignLine(signInline[1]);
      i++;
      continue;
    }
    if (/^\[sign\]$/i.test(trimmed)) {
      const signParts = [];
      i++;
      while (i < lines.length && !/^\[\/sign\]$/i.test(lines[i].trim())) {
        if (lines[i].trim()) signParts.push(lines[i].trim());
        i++;
      }
      if (i < lines.length && /^\[\/sign\]$/i.test(lines[i].trim())) i++;
      if (signParts.length) {
        for (const sp of signParts) renderSignLine(sp);
      }
      continue;
    }

    // Блочные и однострочные теги выравнивания [right] / [center] / [justify]
    const openOnly = trimmed.match(/^\[(right|center|justify)\]$/i);
    if (openOnly) {
      activeAlign = openOnly[1].toLowerCase();
      i++;
      continue;
    }
    const closeOnly = trimmed.match(/^\[\/(right|center|justify)\]$/i);
    if (closeOnly) {
      activeAlign = "";
      i++;
      continue;
    }
    const inlineAlignM = trimmed.match(/^\[(right|center|justify)\]([\s\S]*?)\[\/\1\]$/i);
    if (inlineAlignM) {
      const al = inlineAlignM[1].toLowerCase();
      const inner = inlineAlignM[2].trim();
      if (inner) renderAlignedParagraph(inner, al, true);
      i++;
      continue;
    }
    let closeAfterLine = false;
    const openPrefixM = trimmed.match(/^\[(right|center|justify)\](.+)$/i);
    if (openPrefixM) {
      activeAlign = openPrefixM[1].toLowerCase();
      rawLine = openPrefixM[2].trim();
      trimmed = rawLine;
    }
    const closeSuffixM = trimmed.match(/^(.+?)\[\/(right|center|justify)\]$/i);
    if (closeSuffixM) {
      rawLine = closeSuffixM[1].trim();
      trimmed = rawLine;
      closeAfterLine = true;
    }

    // Markdown-таблица (| col1 | col2 |)
    if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.split("|").length >= 3) {
      const tblLines = [];
      while (i < lines.length && lines[i].trim().startsWith("|") && lines[i].trim().endsWith("|")) {
        tblLines.push(lines[i].trim());
        i++;
      }
      const dataRows = tblLines
        .filter((l) => !/^\|[\s:|-]+\|$/.test(l))
        .map((l) => l.slice(1, -1).split("|").map((c) => c.trim()));
      if (dataRows.length) {
        const rowsXml = dataRows.map((cells, rIdx) => {
          const isHead = rIdx === 0 && tblLines.length >= 2 && /^\|[\s:|-]+\|$/.test(tblLines[1]);
          const cellsXml = cells.map((cell) => {
            const shd = isHead ? '<w:shd w:val="clear" w:color="auto" w:fill="E8EEF6"/>' : "";
            return `<w:tc><w:tcPr>${shd}<w:tcMar><w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar></w:tcPr><w:p><w:pPr><w:spacing w:before="20" w:after="20"/></w:pPr>${buildWordRunsFromInlineMd(cell, { bold: isHead })}</w:p></w:tc>`;
          }).join("");
          return `<w:tr>${cellsXml}</w:tr>`;
        }).join("");
        bodyBlocks.push(
          `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>` +
          `<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `<w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `<w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `</w:tblBorders></w:tblPr>${rowsXml}</w:tbl>`
        );
        bodyBlocks.push("<w:p/>");
        if (closeAfterLine) activeAlign = "";
        continue;
      }
    }

    if (!trimmed) {
      const emptyJc = activeAlign === "right" ? '<w:jc w:val="right"/>' : (activeAlign === "center" ? '<w:jc w:val="center"/>' : "");
      bodyBlocks.push(`<w:p><w:pPr>${emptyJc}<w:spacing w:before="0" w:after="80"/></w:pPr></w:p>`);
      if (closeAfterLine) activeAlign = "";
      i++;
      continue;
    }

    // Разделитель только из дефисов или звёздочек (подчёркивания _____ оставляем текстом — это поля бланков!)
    if (/^[-*]{3,}$/.test(trimmed)) {
      bodyBlocks.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr><w:spacing w:before="100" w:after="120"/></w:pPr></w:p>');
      if (closeAfterLine) activeAlign = "";
      i++;
      continue;
    }

    if (activeAlign) {
      renderAlignedParagraph(rawLine, activeAlign, false);
      if (closeAfterLine) activeAlign = "";
      i++;
      continue;
    }

    const hM = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hM) {
      const lvl = hM[1].length;
      const styleId = lvl === 1 ? "Heading1" : (lvl === 2 ? "Heading2" : "Heading3");
      bodyBlocks.push(`<w:p><w:pPr><w:pStyle w:val="${styleId}"/></w:pPr>${buildWordRunsFromInlineMd(hM[2])}</w:p>`);
      i++;
      continue;
    }

    const ulM = rawLine.match(/^(\s*)[-*•]\s+(.+)$/);
    if (ulM) {
      const indent = 360 + Math.min(3, Math.floor((ulM[1] || "").length / 2)) * 240;
      bodyBlocks.push(`<w:p><w:pPr><w:ind w:left="${indent}" w:hanging="220"/><w:spacing w:before="30" w:after="60"/></w:pPr><w:r><w:t xml:space="preserve">• </w:t></w:r>${buildWordRunsFromInlineMd(ulM[2])}</w:p>`);
      i++;
      continue;
    }

    const olM = rawLine.match(/^(\s*)(\d+[.)])\s+(.+)$/);
    if (olM) {
      const indent = 360 + Math.min(3, Math.floor((olM[1] || "").length / 2)) * 240;
      bodyBlocks.push(`<w:p><w:pPr><w:ind w:left="${indent}" w:hanging="260"/><w:spacing w:before="30" w:after="60"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${xmlEsc(olM[2])} </w:t></w:r>${buildWordRunsFromInlineMd(olM[3])}</w:p>`);
      i++;
      continue;
    }

    const bqM = trimmed.match(/^>\s*(.+)$/);
    if (bqM) {
      bodyBlocks.push(`<w:p><w:pPr><w:ind w:left="480"/><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="6366F1"/></w:pBdr><w:spacing w:before="60" w:after="80"/></w:pPr>${buildWordRunsFromInlineMd(bqM[1], { italic: true, color: "475569" })}</w:p>`);
      i++;
      continue;
    }

    bodyBlocks.push(`<w:p><w:pPr><w:spacing w:before="0" w:after="120" w:line="276" w:lineRule="auto"/></w:pPr>${buildWordRunsFromInlineMd(rawLine)}</w:p>`);
    i++;
  }
  if (inCode) flushCode();

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = isRuOfficial
    ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>
        <w:sz w:val="28"/><w:szCs w:val="28"/>
        <w:color w:val="000000"/>
        <w:lang w:val="ru-RU"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="240" w:after="160"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="000000"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="000000"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="160" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="000000"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>
  </w:style>
</w:styles>`
    : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>
        <w:sz w:val="22"/><w:szCs w:val="22"/>
        <w:color w:val="1E293B"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="1E3A8A"/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="1E40AF"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="160" w:after="60"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="334155"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>
  </w:style>
</w:styles>`;

  const pgMarXml = isRuOfficial
    ? '<w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/>'
    : '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/>';

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyBlocks.join("\n    ")}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      ${pgMarXml}
    </w:sectPr>
  </w:body>
</w:document>`;

  return buildMinimalZipBuffer([
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: rootRelsXml },
    { name: "word/_rels/document.xml.rels", data: docRelsXml },
    { name: "word/styles.xml", data: stylesXml },
    { name: "word/document.xml", data: documentXml }
  ]);
}

function buildRtfBufferFromMarkdown(mdText) {
  const rawMd = String(mdText || "").replace(/\r\n/g, "\n");
  const isRuOfficial = isRussianOfficialDocumentMarkdown(rawMd);
  const baseFs = isRuOfficial ? 28 : 22;
  const fontName = isRuOfficial ? "Times New Roman" : "Calibri";

  const escRtf = (str) => {
    let out = "";
    for (const ch of String(str || "")) {
      const code = ch.charCodeAt(0);
      if (ch === "\\" || ch === "{" || ch === "}") out += "\\" + ch;
      else if (code < 128) out += ch;
      else out += `\\u${code > 32767 ? code - 65536 : code}?`;
    }
    return out;
  };
  const inlineRtf = (s) => {
    const src = String(s || "");
    const re = /(_{3,})|\*\*([^*\n]+?)\*\*|(?<!_)__(?!_|\s)([^_\n]+?)(?<!\s)__(?!_)|\*([^*\n]+?)\*/g;
    let out = "";
    let last = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) out += escRtf(src.slice(last, m.index));
      if (m[1] !== undefined) out += escRtf(m[1]);
      else if (m[2] !== undefined) out += `{\\b ${escRtf(m[2])}}`;
      else if (m[3] !== undefined) out += `{\\b ${escRtf(m[3])}}`;
      else if (m[4] !== undefined) out += `{\\i ${escRtf(m[4])}}`;
      last = re.lastIndex;
    }
    if (last < src.length) out += escRtf(src.slice(last));
    return out;
  };

  const lines = rawMd.split("\n");
  const paras = [];
  let activeAlign = "";
  const formatLine = (lineText, align, isSingle = false) => {
    const t = String(lineText || "").trim();
    const h = t.match(/^(#{1,3})\s+(.+)$/);
    if (h) {
      const sz = isRuOfficial ? 28 : (h[1].length === 1 ? 34 : (h[1].length === 2 ? 28 : 24));
      const aCtrl = align === "right" ? "\\qr" : (align === "center" ? "\\qc" : (align === "justify" ? "\\qj" : ""));
      return `\\pard${aCtrl}\\sa140\\sb180{\\b\\fs${sz} ${escRtf(h[2])}}\\par`;
    }
    if (align === "right") return `\\pard\\qr\\sb0\\sa0\\fs${baseFs} ${inlineRtf(lineText)}\\par`;
    if (align === "center") return `\\pard\\qc\\sb${isSingle ? 280 : 120}\\sa${isSingle ? 200 : 120}\\fs${baseFs} ${inlineRtf(lineText)}\\par`;
    if (align === "justify") return `\\pard\\qj\\fi709\\sa100\\fs${baseFs} ${inlineRtf(lineText)}\\par`;
    return `\\pard\\sa100\\fs${baseFs} ${inlineRtf(lineText)}\\par`;
  };

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    let t = line.trim();
    const signInline = t.match(/^\[sign\]([\s\S]*?)\[\/sign\]$/i);
    if (signInline) {
      const inner = signInline[1].trim();
      const pIdx = inner.indexOf("|");
      if (pIdx !== -1) {
        paras.push(`\\pard\\sb720\\sa120\\tqr\\tx9638\\fs${baseFs} ${inlineRtf(inner.slice(0, pIdx).trim())}\\tab ${inlineRtf(inner.slice(pIdx + 1).trim())}\\par`);
      } else {
        paras.push(`\\pard\\sb720\\sa120\\fs${baseFs} ${inlineRtf(inner)}\\par`);
      }
      continue;
    }
    if (/^\[sign\]$/i.test(t)) {
      i++;
      while (i < lines.length && !/^\[\/sign\]$/i.test(lines[i].trim())) {
        const inner = lines[i].trim();
        if (inner) {
          const pIdx = inner.indexOf("|");
          if (pIdx !== -1) {
            paras.push(`\\pard\\sb720\\sa120\\tqr\\tx9638\\fs${baseFs} ${inlineRtf(inner.slice(0, pIdx).trim())}\\tab ${inlineRtf(inner.slice(pIdx + 1).trim())}\\par`);
          } else {
            paras.push(`\\pard\\sb720\\sa120\\fs${baseFs} ${inlineRtf(inner)}\\par`);
          }
        }
        i++;
      }
      continue;
    }
    const openOnly = t.match(/^\[(right|center|justify)\]$/i);
    if (openOnly) { activeAlign = openOnly[1].toLowerCase(); continue; }
    if (/^\[\/(right|center|justify)\]$/i.test(t)) { activeAlign = ""; continue; }
    const inlineM = t.match(/^\[(right|center|justify)\]([\s\S]*?)\[\/\1\]$/i);
    if (inlineM) {
      if (inlineM[2].trim()) paras.push(formatLine(inlineM[2].trim(), inlineM[1].toLowerCase(), true));
      continue;
    }
    let closeAfter = false;
    const openPref = t.match(/^\[(right|center|justify)\](.+)$/i);
    if (openPref) { activeAlign = openPref[1].toLowerCase(); line = openPref[2].trim(); t = line; }
    const closeSuf = t.match(/^(.+?)\[\/(right|center|justify)\]$/i);
    if (closeSuf) { line = closeSuf[1].trim(); t = line; closeAfter = true; }

    if (!t) {
      paras.push("\\pard\\sa80\\par");
    } else {
      paras.push(formatLine(line, activeAlign, false));
    }
    if (closeAfter) activeAlign = "";
  }

  const margins = isRuOfficial ? "\\paperw11906\\paperh16838\\margl1417\\margr850\\margt1134\\margb1134" : "";
  const doc = `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 ${fontName};}}${margins}\\uc1\n${paras.join("\n")}\n}`;
  return Buffer.from(doc, "ascii");
}

// ==================== ГЕНЕРАТОР НАСТОЯЩИХ EXCEL (.XLSX) С ФОРМУЛАМИ И СТИЛЯМИ ====================
function excelColLetter(idx0) {
  let n = idx0 + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function normalizeExcelFormula(raw) {
  let f = String(raw || "").trim().replace(/^=+/, "");
  const ruMap = [
    [/СУММЕСЛИМН\s*\(/gi, "SUMIFS("],
    [/СУММЕСЛИ\s*\(/gi, "SUMIF("],
    [/СУММ\s*\(/gi, "SUM("],
    [/СРЗНАЧЕСЛИ\s*\(/gi, "AVERAGEIF("],
    [/СРЗНАЧ\s*\(/gi, "AVERAGE("],
    [/СЧЁТЕСЛИ\s*\(/gi, "COUNTIF("],
    [/СЧЕТЕСЛИ\s*\(/gi, "COUNTIF("],
    [/СЧЁТЗ\s*\(/gi, "COUNTA("],
    [/СЧЕТЗ\s*\(/gi, "COUNTA("],
    [/СЧЁТ\s*\(/gi, "COUNT("],
    [/СЧЕТ\s*\(/gi, "COUNT("],
    [/МИН\s*\(/gi, "MIN("],
    [/МАКС\s*\(/gi, "MAX("],
    [/ЕСЛИОШИБКА\s*\(/gi, "IFERROR("],
    [/ЕСЛИ\s*\(/gi, "IF("],
    [/ОКРУГЛ\s*\(/gi, "ROUND("],
    [/ВПР\s*\(/gi, "VLOOKUP("]
  ];
  for (const [re, en] of ruMap) f = f.replace(re, en);

  // Определяем, используется ли «;» как разделитель аргументов вне строковых кавычек (русский стиль Excel)
  let inStr = false;
  let hasSemiOutsideQuotes = false;
  for (let i = 0; i < f.length; i++) {
    const ch = f[i];
    if (ch === '"') inStr = !inStr;
    else if (!inStr && ch === ";") { hasSemiOutsideQuotes = true; break; }
  }

  // Если разделитель аргументов «;» — безопасно заменяем десятичную запятую (\d),(\d) -> $1.$2 вне кавычек,
  // а затем переводим «;» -> «,» для OOXML. Если разделитель уже «,» — запятые между цифрами НЕ трогаем!
  inStr = false;
  let out = "";
  for (let i = 0; i < f.length; i++) {
    const ch = f[i];
    if (ch === '"') {
      inStr = !inStr;
      out += ch;
      continue;
    }
    if (!inStr && hasSemiOutsideQuotes) {
      if (ch === "," && i > 0 && i + 1 < f.length && /\d/.test(f[i - 1]) && /\d/.test(f[i + 1])) {
        out += ".";
        continue;
      }
      if (ch === ";") {
        out += ",";
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function parseCsvRowSmart(line, sep) {
  const cells = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else {
      if (ch === '"' && cur.trim().length === 0) { cur = ""; inQ = true; }
      else if (ch === sep) { cells.push(cur.trim()); cur = ""; }
      else cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseSpreadsheetInput(rawText) {
  const txt = String(rawText || "").replace(/^\uFEFF/, "").trim();
  const sanitizeSheetName = (n, idx) => {
    const clean = String(n || "").replace(/[\\/*?:[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31);
    return clean || `Лист ${idx + 1}`;
  };

  // 1. Попытка JSON: {"sheets":[{"name":"...","rows":[...]}]} или массив строк [[...]]
  if (txt.startsWith("{") || txt.startsWith("[")) {
    try {
      const parsed = JSON.parse(txt);
      if (parsed && Array.isArray(parsed.sheets) && parsed.sheets.length) {
        return parsed.sheets.map((sh, i) => ({
          name: sanitizeSheetName(sh.name, i),
          rows: Array.isArray(sh.rows) ? sh.rows.map((r) => Array.isArray(r) ? r : [r]) : []
        })).filter((s) => s.rows.length > 0);
      }
      if (Array.isArray(parsed) && parsed.length && Array.isArray(parsed[0])) {
        return [{ name: "Таблица", rows: parsed }];
      }
    } catch (_) {}
  }

  // 2. Markdown-таблицы (поддерживает несколько таблиц с заголовками ## Лист)
  const lines = txt.replace(/\r\n/g, "\n").split("\n");
  const mdSheets = [];
  let curHeading = "";
  let curRows = [];
  const flushMd = () => {
    if (curRows.length > 0) {
      mdSheets.push({ name: sanitizeSheetName(curHeading, mdSheets.length), rows: curRows });
      curRows = [];
    }
  };
  for (const rawLine of lines) {
    const t = rawLine.trim();
    const hm = t.match(/^#{1,3}\s+(.+)$/);
    if (hm) {
      flushMd();
      curHeading = hm[1].replace(/[*_`]/g, "").trim();
      continue;
    }
    if (t.includes("|")) {
      if (/^\|?[\s:|-]+\|?$/.test(t) && t.includes("-")) continue;
      let inner = t;
      if (inner.startsWith("|")) inner = inner.slice(1);
      if (inner.endsWith("|")) inner = inner.slice(0, -1);
      const cols = inner.split("|").map((c) => c.trim().replace(/^\*\*(.+)\*\*$/, "$1"));
      if (cols.length >= 2) {
        curRows.push(cols);
        continue;
      }
    }
    if (!t && curRows.length > 0) flushMd();
  }
  flushMd();
  if (mdSheets.length > 0) return mdSheets;

  // 3. CSV / TSV / «;»
  const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
  if (nonEmpty.length) {
    const sample = nonEmpty.slice(0, 5).join("\n");
    const tabCnt = (sample.match(/\t/g) || []).length;
    const semiCnt = (sample.match(/;/g) || []).length;
    const commaCnt = (sample.match(/,/g) || []).length;
    const sep = tabCnt >= semiCnt && tabCnt >= commaCnt && tabCnt > 0
      ? "\t"
      : (semiCnt >= commaCnt && semiCnt > 0 ? ";" : (commaCnt > 0 ? "," : null));
    if (sep) {
      return [{ name: "Таблица", rows: nonEmpty.map((l) => parseCsvRowSmart(l, sep)) }];
    }
    return [{ name: "Таблица", rows: nonEmpty.map((l) => [l]) }];
  }
  return [{ name: "Лист 1", rows: [["Пусто"]] }];
}

function buildXlsxBufferFromText(rawText) {
  const escXml = (s) => String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");

  const sheets = parseSpreadsheetInput(rawText);
  const usedNames = new Set();
  for (let i = 0; i < sheets.length; i++) {
    let nm = sheets[i].name;
    let k = 2;
    while (usedNames.has(nm.toLowerCase())) {
      nm = `${sheets[i].name.slice(0, 27)} (${k++})`;
    }
    usedNames.add(nm.toLowerCase());
    sheets[i].name = nm;
  }

  const zipFiles = [];

  const ctOverrides = [
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`,
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
  ];
  const wbSheetsXml = [];
  const wbRelsXml = [];

  sheets.forEach((sh, sIdx) => {
    const sheetNum = sIdx + 1;
    const rId = `rId${sheetNum}`;
    ctOverrides.push(`<Override PartName="/xl/worksheets/sheet${sheetNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    wbSheetsXml.push(`<sheet name="${escXml(sh.name)}" sheetId="${sheetNum}" r:id="${rId}"/>`);
    wbRelsXml.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheetNum}.xml"/>`);

    const rows = sh.rows || [];
    const maxCols = Math.max(1, ...rows.map((r) => r.length));
    const colWidths = new Array(maxCols).fill(10);

    const rowsXml = rows.map((row, rIdx) => {
      const rNum = rIdx + 1;
      const isHeader = rIdx === 0;
      const firstCellStr = String(row[0] ?? "").trim().toLowerCase();
      const isTotalRow = !isHeader && /^(итого|всего|сумма|total|итог)\b/i.test(firstCellStr);

      const cellsXml = row.map((rawVal, cIdx) => {
        const ref = `${excelColLetter(cIdx)}${rNum}`;
        const strVal = rawVal === null || rawVal === undefined ? "" : String(rawVal).trim();
        const dispLen = strVal.startsWith("=") ? Math.max(12, strVal.length) : strVal.length;
        colWidths[cIdx] = Math.min(54, Math.max(colWidths[cIdx], dispLen + 4));

        const styleId = isHeader ? 1 : (isTotalRow ? 4 : (rIdx % 2 === 0 ? 3 : 2));
        if (!strVal) return `<c r="${ref}" s="${styleId}"/>`;

        if (strVal.startsWith("=") && strVal.length > 1) {
          // Защита только от двух отдельных формул в одной ячейке (вроде "=SUM(B2:B6) / =AVERAGE(B2:B6)"),
          // при этом операторы >=, <=, <>, = внутри формулы и внутри кавычек полностью разрешены!
          let safeFormulaRaw = strVal.replace(/\s*[\/|;]\s*=\s*[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_.]*\s*\([\s\S]*$/, "").trim();
          const formula = normalizeExcelFormula(safeFormulaRaw);
          const openP = (formula.match(/\(/g) || []).length;
          const closeP = (formula.match(/\)/g) || []).length;
          const hasSecondFormula = /[\/|;]\s*=\s*[A-Za-z_][A-Za-z0-9_.]*\s*\(/.test(formula);
          if (formula && openP === closeP && !hasSecondFormula) {
            return `<c r="${ref}" s="${styleId}"><f>${escXml(formula)}</f></c>`;
          }
          return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t xml:space="preserve">${escXml(strVal)}</t></is></c>`;
        }
        // Процентное значение (15%, 12,5%, -3.2%) как реальное число с форматом numFmtId="10"
        const pctCand = strVal.replace(/\u00A0/g, " ").replace(/(\d)\s+(\d)/g, "$1$2");
        if (!isHeader && /^-?\d+(?:[.,]\d+)?\s*%$/.test(pctCand)) {
          const pctNum = Number(pctCand.replace("%", "").replace(",", ".").trim()) / 100;
          if (Number.isFinite(pctNum)) {
            const pctStyleId = isTotalRow ? 7 : (rIdx % 2 === 0 ? 6 : 5);
            return `<c r="${ref}" s="${pctStyleId}"><v>${pctNum}</v></c>`;
          }
        }
        // Число (включая пробелы-разделители тысяч и десятичную запятую)
        const numCand = pctCand.replace(",", ".");
        if (!isHeader && /^-?\d+(?:\.\d+)?$/.test(numCand) && !(numCand.length > 1 && /^0\d/.test(numCand))) {
          const n = Number(numCand);
          if (Number.isFinite(n)) {
            return `<c r="${ref}" s="${styleId}"><v>${n}</v></c>`;
          }
        }
        return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t xml:space="preserve">${escXml(strVal)}</t></is></c>`;
      }).join("");

      const ht = isHeader ? ` ht="24" customHeight="1"` : "";
      return `<row r="${rNum}"${ht}>${cellsXml}</row>`;
    }).join("");

    const colsXml = `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`;
    const wsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="19"/>
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
    zipFiles.push({ name: `xl/worksheets/sheet${sheetNum}.xml`, data: wsXml });
  });

  const stylesRelId = `rId${sheets.length + 1}`;
  wbRelsXml.push(`<Relationship Id="${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`);

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="3">
    <font><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF3B499F"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE0E7FF"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="8">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="10" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="10" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="10" fontId="2" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
  </cellXfs>
</styleSheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${ctOverrides.join("\n  ")}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${wbSheetsXml.join("")}</sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRelsXml.join("\n  ")}
</Relationships>`;

  zipFiles.unshift(
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: rootRelsXml },
    { name: "xl/workbook.xml", data: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", data: workbookRelsXml },
    { name: "xl/styles.xml", data: stylesXml }
  );
  return buildMinimalZipBuffer(zipFiles);
}

// ==================== ГЕНЕРАТОР НАСТОЯЩИХ ПРЕЗЕНТАЦИЙ POWERPOINT (.PPTX, 16:9) ====================
function parsePresentationInput(rawText) {
  const txt = String(rawText || "").replace(/^\uFEFF/, "").trim();
  if (txt.startsWith("{") || txt.startsWith("[")) {
    try {
      const parsed = JSON.parse(txt);
      const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.slides) ? parsed.slides : null);
      if (arr && arr.length) {
        const mapped = arr.map((s, i) => ({
          title: String((s && s.title) || `Слайд ${i + 1}`).trim(),
          subtitle: String((s && s.subtitle) || "").trim(),
          bullets: Array.isArray(s && s.bullets) ? s.bullets.map((b) => String(b || "").trim()).filter(Boolean) : [],
          table: Array.isArray(s && s.table)
            ? s.table.map((row) => Array.isArray(row) ? row.map((c) => String(c ?? "").trim()) : [String(row ?? "").trim()]).filter((r) => r.length > 0)
            : []
        }));
        if (!Array.isArray(parsed) && parsed && parsed.title && String(parsed.title).trim()) {
          const topTitle = String(parsed.title).trim();
          if (mapped[0] && mapped[0].title !== topTitle) {
            mapped.unshift({
              title: topTitle,
              subtitle: String(parsed.subtitle || "").trim(),
              bullets: [],
              table: []
            });
          }
        }
        return mapped;
      }
    } catch (_) {}
  }

  // Разбиваем по --- или по заголовкам # / ##
  const hasDiv = /^\s*---\s*$/m.test(txt);
  const rawChunks = hasDiv
    ? txt.split(/^\s*---\s*$/m).map((c) => c.trim()).filter(Boolean)
    : txt.split(/(?=^#{1,2}\s+)/m).map((c) => c.trim()).filter(Boolean);

  const slides = [];
  for (const chunk of rawChunks) {
    const lines = chunk.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    let title = "";
    let subtitle = "";
    const bullets = [];
    const table = [];
    for (const l of lines) {
      const clean = l.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");
      // Markdown-таблица: | Колон 1 | Колон 2 |
      const isTableRow = /^\|.*\|$/.test(clean) || (clean.split("|").length >= 3 && !/^[-*•]\s+/.test(clean));
      if (isTableRow) {
        if (/^\|?\s*[:\-]{2,}\s*(?:\|\s*[:\-]{2,}\s*)+\|?$/.test(clean)) continue;
        const cells = clean.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
        if (cells.length >= 2 && cells.some(Boolean)) {
          table.push(cells);
          continue;
        }
      }
      if (!title && /^#{1,3}\s+/.test(clean)) {
        title = clean.replace(/^#{1,3}\s+/, "").replace(/^Слайд\s+\d+\s*[:.—-]\s*/i, "").trim();
      } else if (!title && /^Слайд\s+\d+/i.test(clean)) {
        title = clean.replace(/^Слайд\s+\d+\s*[:.—-]?\s*/i, "").trim() || clean;
      } else if (!title) {
        title = clean;
      } else if (/^[-*•]\s+/.test(clean) || /^\d+[.)]\s+/.test(clean)) {
        bullets.push(clean.replace(/^(?:[-*•]|\d+[.)])\s+/, "").trim());
      } else if (!subtitle && bullets.length === 0 && table.length === 0 && slides.length === 0) {
        subtitle = clean;
      } else {
        bullets.push(clean);
      }
    }
    slides.push({ title: title || `Слайд ${slides.length + 1}`, subtitle, bullets, table });
  }
  return slides.length ? slides : [{ title: "Презентация", subtitle: "Создано в Vektor AI", bullets: [] }];
}

function buildPptxBufferFromMarkdown(mdText) {
  const escXml = (s) => String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");

  const slides = parsePresentationInput(mdText);
  const zipFiles = [];
  const ctOverrides = [
    `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>`,
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>`,
    `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>`,
    `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>`
  ];
  const sldIdList = [];
  const presRels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`
  ];

  // 16:9 widescreen: 12192000 x 6858000 EMU
  slides.forEach((sl, idx) => {
    const n = idx + 1;
    const rId = `rId${n + 1}`;
    const sldId = 256 + idx;
    const isCover = idx === 0;
    ctOverrides.push(`<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);
    sldIdList.push(`<p:sldId id="${sldId}" r:id="${rId}"/>`);
    presRels.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${n}.xml"/>`);

    const bgColor = isCover ? "0F172A" : "F8FAFC";
    const titleColor = isCover ? "FFFFFF" : "0F172A";
    const bodyColor = isCover ? "CBD5E1" : "1E293B";

    let shapesXml = "";
    if (isCover) {
      // Accent bar + centered hero title + subtitle
      shapesXml = `
        <p:sp>
          <p:nvSpPr><p:cNvPr id="2" name="AccentBar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr>
            <a:xfrm><a:off x="914400" y="1828800"/><a:ext cx="1371600" cy="91440"/></a:xfrm>
            <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            <a:solidFill><a:srgbClr val="38BDF8"/></a:solidFill>
            <a:ln><a:noFill/></a:ln>
          </p:spPr>
        </p:sp>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="3" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="914400" y="2100000"/><a:ext cx="10363200" cy="1800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
          <p:txBody>
            <a:bodyPr wrap="square" anchor="t"/><a:lstStyle/>
            <a:p><a:r><a:rPr lang="ru-RU" sz="4400" b="1"><a:solidFill><a:srgbClr val="${titleColor}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${escXml(sl.title)}</a:t></a:r></a:p>
          </p:txBody>
        </p:sp>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="4" name="Subtitle"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="914400" y="4050000"/><a:ext cx="10363200" cy="1600000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
          <p:txBody>
            <a:bodyPr wrap="square" anchor="t"/><a:lstStyle/>
            ${(sl.subtitle ? [sl.subtitle, ...sl.bullets] : (sl.bullets.length ? sl.bullets : ["Презентация · Vektor AI"])).slice(0, 5).map((line) =>
              `<a:p><a:pPr spcBef="120"/><a:r><a:rPr lang="ru-RU" sz="2200"><a:solidFill><a:srgbClr val="${bodyColor}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${escXml(line)}</a:t></a:r></a:p>`
            ).join("")}
          </p:txBody>
        </p:sp>`;
    } else {
      const tblRows = Array.isArray(sl.table) && sl.table.length >= 2 ? sl.table.slice(0, 9) : [];
      let tableXml = "";
      let bodyY = 1520000;
      let bodyH = 4600000;

      if (tblRows.length) {
        const colCount = Math.max(2, ...tblRows.map((r) => r.length));
        const totalW = 10668000;
        const maxLens = Array.from({ length: colCount }, (_, ci) =>
          Math.max(4, ...tblRows.map((r) => String(r[ci] || "").length))
        );
        const sumLen = maxLens.reduce((a, b) => a + b, 0) || colCount;
        const minColW = Math.max(200000, Math.min(900000, Math.floor(totalW / colCount)));
        let colWidths = maxLens.map((l) => Math.max(minColW, Math.round((l / sumLen) * totalW)));
        let curSumW = colWidths.reduce((a, b) => a + b, 0);
        if (curSumW > totalW) {
          const scale = totalW / curSumW;
          colWidths = colWidths.map((w) => Math.max(150000, Math.floor(w * scale)));
          curSumW = colWidths.reduce((a, b) => a + b, 0);
        }
        const diffW = totalW - curSumW;
        if (diffW !== 0) {
          let widestIdx = 0;
          for (let ci = 1; ci < colWidths.length; ci++) {
            if (colWidths[ci] > colWidths[widestIdx]) widestIdx = ci;
          }
          colWidths[widestIdx] = Math.max(150000, colWidths[widestIdx] + diffW);
        }

        const rowH = tblRows.length <= 5 ? 480000 : (tblRows.length <= 7 ? 410000 : 350000);
        const tblH = rowH * tblRows.length;
        const borderXml = `<a:ln w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>`;
        const gridColsXml = colWidths.map((w) => `<a:gridCol w="${w}"/>`).join("");
        const trXml = tblRows.map((row, ri) => {
          const isHdr = ri === 0;
          const fill = isHdr ? "4F46E5" : (ri % 2 === 1 ? "FFFFFF" : "EEF2FF");
          const txtClr = isHdr ? "FFFFFF" : "1E293B";
          const fSz = isHdr ? "1500" : "1400";
          const boldAttr = isHdr ? ' b="1"' : "";
          const cells = Array.from({ length: colCount }, (_, ci) => {
            const val = String(row[ci] ?? "").trim();
            return `<a:tc>
              <a:txBody><a:bodyPr wrap="square" anchor="ctr"/><a:lstStyle/>
                <a:p><a:r><a:rPr lang="ru-RU" sz="${fSz}"${boldAttr}><a:solidFill><a:srgbClr val="${txtClr}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${escXml(val)}</a:t></a:r></a:p>
              </a:txBody>
              <a:tcPr marL="91440" marR="91440" marT="45720" marB="45720" anchor="ctr">
                <a:lnL w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnL>
                <a:lnR w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnR>
                <a:lnT w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnT>
                <a:lnB w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnB>
                <a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>
              </a:tcPr>
            </a:tc>`;
          }).join("");
          return `<a:tr h="${rowH}">${cells}</a:tr>`;
        }).join("");

        tableXml = `
        <p:graphicFrame>
          <p:nvGraphicFramePr>
            <p:cNvPr id="6" name="Table"/>
            <p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>
            <p:nvPr/>
          </p:nvGraphicFramePr>
          <p:xfrm><a:off x="762000" y="1480000"/><a:ext cx="${totalW}" cy="${tblH}"/></p:xfrm>
          <a:graphic>
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
              <a:tbl>
                <a:tblPr firstRow="1" bandRow="1"/>
                <a:tblGrid>${gridColsXml}</a:tblGrid>
                ${trXml}
              </a:tbl>
            </a:graphicData>
          </a:graphic>
        </p:graphicFrame>`;
        bodyY = 1480000 + tblH + 220000;
        bodyH = Math.max(900000, 6150000 - bodyY);
      }

      const bulletList = (sl.bullets.length ? sl.bullets : (tblRows.length ? [] : [sl.subtitle || ""])).filter(Boolean).slice(0, tblRows.length ? 4 : 10);
      const bulletSz = tblRows.length ? "1700" : "2100";
      const bulletParas = bulletList.map((b) =>
        `<a:p><a:pPr marL="342900" indent="-228600"><a:spcAft><a:spcPts val="900"/></a:spcAft><a:buChar char="•"/></a:pPr><a:r><a:rPr lang="ru-RU" sz="${bulletSz}"><a:solidFill><a:srgbClr val="${bodyColor}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${escXml(b)}</a:t></a:r></a:p>`
      ).join("") || `<a:p><a:endParaRPr lang="ru-RU"/></a:p>`;

      const bodyShapeXml = bulletList.length ? `
        <p:sp>
          <p:nvSpPr><p:cNvPr id="4" name="SlideBody"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="762000" y="${bodyY}"/><a:ext cx="10668000" cy="${bodyH}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
          <p:txBody>
            <a:bodyPr wrap="square" anchor="t"/><a:lstStyle/>
            ${bulletParas}
          </p:txBody>
        </p:sp>` : "";

      shapesXml = `
        <p:sp>
          <p:nvSpPr><p:cNvPr id="2" name="TopBar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr>
            <a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="110000"/></a:xfrm>
            <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            <a:solidFill><a:srgbClr val="4F46E5"/></a:solidFill>
            <a:ln><a:noFill/></a:ln>
          </p:spPr>
        </p:sp>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="3" name="SlideTitle"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="762000" y="420000"/><a:ext cx="10668000" cy="950000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
          <p:txBody>
            <a:bodyPr wrap="square" anchor="ctr"/><a:lstStyle/>
            <a:p><a:r><a:rPr lang="ru-RU" sz="3200" b="1"><a:solidFill><a:srgbClr val="${titleColor}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${escXml(sl.title)}</a:t></a:r></a:p>
          </p:txBody>
        </p:sp>
        ${tableXml}
        ${bodyShapeXml}
        <p:sp>
          <p:nvSpPr><p:cNvPr id="5" name="SlideNum"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="10300000" y="6280000"/><a:ext cx="1200000" cy="360000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
          <p:txBody>
            <a:bodyPr wrap="none" anchor="ctr"/><a:lstStyle/>
            <a:p><a:pPr algn="r"/><a:r><a:rPr lang="ru-RU" sz="1200"><a:solidFill><a:srgbClr val="64748B"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${n} / ${slides.length}</a:t></a:r></a:p>
          </p:txBody>
        </p:sp>`;
    }

    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgColor}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${shapesXml}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;

    const slideRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`;

    zipFiles.push({ name: `ppt/slides/slide${n}.xml`, data: slideXml });
    zipFiles.push({ name: `ppt/slides/_rels/slide${n}.xml.rels`, data: slideRelsXml });
  });

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${ctOverrides.join("\n  ")}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;

  const presentationXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${sldIdList.join("")}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`;

  const presRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${presRels.join("\n  ")}
</Relationships>`;

  const slideMasterXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`;

  const slideMasterRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`;

  const slideLayoutXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;

  const slideLayoutRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`;

  const themeXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="VektorTheme">
  <a:themeElements>
    <a:clrScheme name="Vektor">
      <a:dk1><a:srgbClr val="0F172A"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="334155"/></a:dk2>
      <a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
      <a:accent1><a:srgbClr val="4F46E5"/></a:accent1>
      <a:accent2><a:srgbClr val="06B6D4"/></a:accent2>
      <a:accent3><a:srgbClr val="10B981"/></a:accent3>
      <a:accent4><a:srgbClr val="F59E0B"/></a:accent4>
      <a:accent5><a:srgbClr val="EC4899"/></a:accent5>
      <a:accent6><a:srgbClr val="8B5CF6"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink>
      <a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Vektor">
      <a:majorFont><a:latin typeface="Segoe UI"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Segoe UI"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Vektor">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`;

  zipFiles.unshift(
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: rootRelsXml },
    { name: "ppt/presentation.xml", data: presentationXml },
    { name: "ppt/_rels/presentation.xml.rels", data: presRelsXml },
    { name: "ppt/slideMasters/slideMaster1.xml", data: slideMasterXml },
    { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: slideMasterRelsXml },
    { name: "ppt/slideLayouts/slideLayout1.xml", data: slideLayoutXml },
    { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: slideLayoutRelsXml },
    { name: "ppt/theme/theme1.xml", data: themeXml }
  );
  return buildMinimalZipBuffer(zipFiles);
}

module.exports = {
  detectInstalledOfficeSuiteSync,
  probeOfficeAssociationAsync,
  crc32Buf,
  buildMinimalZipBuffer,
  xmlEsc,
  buildWordRunsFromInlineMd,
  isRussianOfficialDocumentMarkdown,
  buildDocxBufferFromMarkdown,
  buildRtfBufferFromMarkdown,
  excelColLetter,
  normalizeExcelFormula,
  parseCsvRowSmart,
  parseSpreadsheetInput,
  buildXlsxBufferFromText,
  parsePresentationInput,
  buildPptxBufferFromMarkdown
};
