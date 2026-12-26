const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  screen,
  desktopCapturer,
  clipboard,
  shell,
  nativeImage,
  dialog,
  Notification,
  session,
  net,
  powerMonitor
} = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const { pathToFileURL } = require("url");
const crypto = require("crypto");
const zlib = require("zlib");
const { spawn, execFile, execFileSync } = require("child_process");
const agentToolsSchema = require(path.join(__dirname, "helpers", "agent", "tools-schema.js"));
const agentModelAdapter = require(path.join(__dirname, "helpers", "agent", "model-adapter.js"));
const agentContext = require(path.join(__dirname, "helpers", "agent", "context.js"));
const agentPrompts = require(path.join(__dirname, "helpers", "agent", "prompts.js"));

function detectRunningAsAdmin() {
  if (process.platform !== "win32") return false;
  try {
    execFileSync("net", ["session"], { windowsHide: true, stdio: "ignore", timeout: 1500 });
    return true;
  } catch (_) {
    return false;
  }
}
const isAppRunningAsAdmin = detectRunningAsAdmin();

// Единственный экземпляр приложения (передаём путь запущенного .exe в уже работающую копию)
const gotLock = app.requestSingleInstanceLock({
  portableExe: process.env.PORTABLE_EXECUTABLE_FILE || "",
  execPath: process.execPath,
  version: app.getVersion()
});
if (!gotLock) {
  app.quit();
  process.exit(0);
}

// ==================== КОНФИГУРАЦИЯ И КЛЮЧИ ====================
const DEFAULT_DEEPSEEK_KEY = process.env.VEKTOR_DEEPSEEK_KEY || "";
const DEFAULT_DEEPSEEK_URL = "https://routerai.ru/api/v1/chat/completions";
const DEFAULT_DEEPSEEK_MODEL = "deepseek/deepseek-v4.1-flash-1017";
const DEFAULT_GEMINI_KEY = process.env.VEKTOR_GEMINI_KEY || "";
const DEFAULT_GEMINI_MODEL = "routerai:deepseek/deepseek-v4.1-flash-1017";

// ==================== ОБНОВЛЕНИЯ (GITHUB RELEASES) И АВТО-ДОСТАВКА ЛОГОВ ====================
const GITHUB_RELEASES_REPO = "Aspire004/Vektor-AI";
// Российское зеркало релизов и хотфиксов (Yandex Object Storage — 30-100 МБ/с в РФ без ТСПУ)
const RU_MIRROR_BASE_URL = "https://storage.yandexcloud.net/vektor-ai-releases";
// Защищённый серверный прокси для всех публичных сборок (без GitHub-токена в клиенте!)
// Основной адрес в РФ (например, Yandex Cloud Functions — заполняется после деплоя) + резервный Cloudflare Workers
const RELAY_PRIMARY_RU_URL = "https://functions.yandexcloud.net/d4e8ceh5a5e24j3u2une";
const RELAY_API_URL = "https://vektor-relay.user7mon.workers.dev";
const GITHUB_LOGS_REPO = process.env.VEKTOR_LOGS_REPO || "";
// В рабочей сборке разработчика = true (принимает логи тестера в Desktop\Tester-Logs);
// в чистой сборке для пользователей автоматически переключается на false.
const IS_DEV_LOG_RECEIVER = false;
const LOG_SYNC_TOKEN_PARTS = []; // Токен не хранится в публичных исходниках
let lastWorkingRelayUrl = "";
let lastWorkingRelayAt = 0;

function getRelayApiUrls() {
  const raw = [RELAY_PRIMARY_RU_URL, RELAY_API_URL]
    .map((u) => String(u || "").trim().replace(/\/+$/, ""))
    .filter((u) => /^https?:\/\//i.test(u));
  const unique = Array.from(new Set(raw));
  if (lastWorkingRelayUrl && unique.includes(lastWorkingRelayUrl) && (Date.now() - lastWorkingRelayAt) < 5 * 60 * 1000) {
    return [lastWorkingRelayUrl, ...unique.filter((u) => u !== lastWorkingRelayUrl)];
  }
  return unique;
}
function getRelayApiUrl() {
  return getRelayApiUrls()[0] || "";
}
function getGitHubLogsToken() {
  try {
    return Buffer.from(LOG_SYNC_TOKEN_PARTS.join(""), "base64").toString("utf8").trim();
  } catch (_) {
    return "";
  }
}

const EXPLAIN_SYSTEM_PROMPT =
  "Ты эрудированный, дружелюбный и лаконичный ИИ-помощник. Объясняй на русском языке простыми и понятными словами суть, определение или контекст выделенного фрагмента (слова, фразы, термина, сокращения или концепции), а также чётко и по делу отвечай на уточняющие вопросы пользователя. Не пиши шаблонных приветствий и лишней воды, сразу переходи к сути. Если уместно, приводи краткий пример.";

const OCR_TRANSLATE_SYSTEM_PROMPT =
  "Ты точный OCR-распознаватель текста с изображений и скриншотов (субтитров, заголовков, интерфейсов, надписей). Распознай ВЕСЬ текст с изображения максимально точно, сохраняя структуру строк и оригинальный язык. НЕ переводи текст — перевод выполнится отдельно. На первый запрос с изображением выведи ответ СТРОГО в формате:\n[TEXT]\n<исходный распознанный текст как на картинке>\n[/TEXT]\nЕсли текста на фрагменте нет — напиши просто: Текст на выделенной области не найден. На последующие уточняющие вопросы пользователя отвечай обычным текстом кратко и по делу.";

const OCR_EXPLAIN_SYSTEM_PROMPT =
  "Ты эрудированный, дружелюбный и лаконичный ИИ-помощник. Пользователь выделил фрагмент экрана компьютера (текст, термин, сообщение об ошибке, фрагмент игры или программы, мем, формулу или объект). Понятно и по делу объясни на русском языке суть, значение и контекст того, что изображено на выделенном фрагменте. Не пиши шаблонных вступлений вроде «На изображении показано:», сразу переходи к сути. В самой последней строке ответа добавь короткий поисковый запрос (2–5 слов) для поиска картинок по этому объекту строго в формате: [IMG_QUERY: запрос]";

const OCR_ASK_SYSTEM_PROMPT =
  "Ты внимательный, эрудированный и лаконичный ИИ-помощник. Пользователь выделил фрагмент экрана компьютера (текст, код, ошибку, таблицу, задачу, игру или интерфейс) и задал конкретный вопрос по нему. Внимательно изучи изображение, прочитай вопрос пользователя и дай точный, понятный ответ на русском языке строго по существу, без лишней воды.";

const OCR_LINK_SYSTEM_PROMPT =
  "Ты точный распознаватель ссылок, доменов и QR-кодов на изображениях. Извлеки все URL-ссылки, домены (например example.com/path, t.me/..., youtu.be/...) или текстовое содержимое QR-кода, которые видны на изображении. Выведи каждую найденную ссылку или строку QR-кода на отдельной строке БЕЗ пояснений, кавычек и лишнего текста. Если на фрагменте нет ни ссылки, ни QR-кода, напиши только: Ссылка или QR-код не найдены.";

const AGENT_SYSTEM_PROMPT =
  "You are Vektor AI, a concise, accurate desktop AI assistant for Windows. Always reply to the user in Russian.\nAnalyze attached screenshots or files accurately with actionable steps. Once answered, stop immediately without follow-up filler like 'Что дальше?' or 'Чем ещё помочь?'.";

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

let _cp1251ReverseMap = null;
function getCp1251ReverseMap() {
  if (_cp1251ReverseMap) return _cp1251ReverseMap;
  const map = new Map();
  const dec = new TextDecoder("windows-1251");
  for (let b = 0x80; b <= 0xFF; b++) {
    const ch = dec.decode(Uint8Array.from([b]));
    if (ch && ch.length === 1 && !map.has(ch)) map.set(ch, b);
  }
  _cp1251ReverseMap = map;
  return map;
}

function decodeTextBuffer(buf, probeLimit = 8192) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || "");
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) {
    return { ok: true, text: b.subarray(2).toString("utf16le"), encoding: "utf16le", bom: true };
  }
  if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) {
    const body = Buffer.from(b.subarray(2));
    for (let i = 0; i + 1 < body.length; i += 2) {
      const t = body[i];
      body[i] = body[i + 1];
      body[i + 1] = t;
    }
    return { ok: true, text: body.toString("utf16le"), encoding: "utf16be", bom: true };
  }
  if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) {
    return { ok: true, text: b.subarray(3).toString("utf8"), encoding: "utf8", bom: true };
  }
  const probeLen = Math.min(b.length, Math.max(0, Number(probeLimit) || 8192));
  for (let i = 0; i < probeLen; i++) {
    if (b[i] === 0) return { ok: false, binary: true };
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(b);
    return { ok: true, text, encoding: "utf8", bom: false };
  } catch (_) {
    const text = new TextDecoder("windows-1251").decode(b);
    return { ok: true, text, encoding: "windows-1251", bom: false };
  }
}

function encodeUtf16BeBody(text) {
  const le = Buffer.from(String(text || ""), "utf16le");
  for (let i = 0; i + 1 < le.length; i += 2) {
    const t = le[i];
    le[i] = le[i + 1];
    le[i + 1] = t;
  }
  return le;
}

function encodeTextBufferWithMeta(text, encMeta = {}, filePath = "") {
  const str = String(text || "");
  const clean = str.startsWith("\uFEFF") ? str.slice(1) : str;
  const enc = String(encMeta.encoding || "utf8").toLowerCase();
  const isPsScript = /\.(?:ps1|psm1|psd1)$/i.test(String(filePath || ""));
  const hasNonAscii = /[^\x00-\x7F]/.test(clean);

  if (enc === "utf16le") {
    const body = Buffer.from(clean, "utf16le");
    return encMeta.bom !== false ? Buffer.concat([Buffer.from([0xFF, 0xFE]), body]) : body;
  }
  if (enc === "utf16be") {
    const body = encodeUtf16BeBody(clean);
    return encMeta.bom !== false ? Buffer.concat([Buffer.from([0xFE, 0xFF]), body]) : body;
  }
  if (enc === "windows-1251" && !(isPsScript && hasNonAscii)) {
    const rev = getCp1251ReverseMap();
    const out = Buffer.allocUnsafe(clean.length);
    let canEncode = true;
    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i);
      if (code < 0x80) {
        out[i] = code;
      } else {
        const mapped = rev.get(clean[i]);
        if (mapped === undefined) { canEncode = false; break; }
        out[i] = mapped;
      }
    }
    if (canEncode) return out;
  }
  const wantUtf8Bom = Boolean(encMeta.bom) || str.startsWith("\uFEFF") || (isPsScript && hasNonAscii);
  const body = Buffer.from(clean, "utf8");
  return wantUtf8Bom ? Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), body]) : body;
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

const VALID_THEMES = ["aurora", "windows", "emerald", "crimson", "oled", "cyber", "paper", "frosted"];
const DEFAULT_HOTKEYS = {
  capture: "F2",
  agent: "F8",
  textPrimary: "Alt+Q",
  textSecondary: "F4",
  ptt: "F9",
  liveTranslate: "Alt+Shift+T",
  colorPicker: "Alt+Shift+C",
  clipboardHistory: "Alt+V",
  fixLayout: "Alt+Shift+L",
  fullScreenshot: "CommandOrControl+PrintScreen"
};

let configPath = "";
let appConfig = {
  deepseekApiKey: DEFAULT_DEEPSEEK_KEY,
  deepseekApiUrl: DEFAULT_DEEPSEEK_URL,
  deepseekModel: DEFAULT_DEEPSEEK_MODEL,
  geminiApiKey: DEFAULT_GEMINI_KEY,
  agentModel: DEFAULT_GEMINI_MODEL,
  previousAgentModel: "",
  hotkeys: { ...DEFAULT_HOTKEYS },
  ambient: {
    enabled: true,
    preset: "space",
    volume: 0.22,
    autoDuck: true,
    showWidget: true
  },
  customBrowsers: [],
  customProviders: [],
  savedKeyBackups: [],
  googleAvailableModels: [],
  googleEnabledModels: [],
  googleModelStatuses: {},
  googleModelsConfigured: false,
  googleModelsUpdatedAt: "",
  onboardingSeen: false,
  showOnboardingOnStart: false,
  autostartEnabled: null,
  pcAgentEnabled: true,
  agentPermissionMode: "standard",
  userProfile: {
    enabled: true,
    name: "",
    city: "",
    role: "",
    style: "",
    notes: ""
  },
  agentProEnabled: false,
  agentProDisclaimerAccepted: false,
  agentProConfig: {
    smoothMouse: true,
    mouseSpeed: "medium",
    showKeyOverlay: true,
    showFloatingHud: true,
    hudPosition: "br",
    hudOpacity: 92,
    maxSteps: 0,
    focusChatOnDone: false,
    orchestratorMode: "off",
    autoVisionEyes: true,
    proModel: "routerai:openai/gpt-6.1-terra",
    visionModel: "routerai:deepseek/deepseek-v4.1-flash-1214"
  },
  agentProStats: {
    runs: 0,
    totalRub: 0,
    lastCosts: []
  },
  localScriptsEnabled: true,
  autoOpenCreatedFiles: false,
  f8StartFullscreen: false,
  showPomodoroNotes: true,
  dockOpacity: 0.64,
  quickNotes: "",
  pttTarget: "paste",
  pttInputMethod: "paste",
  savingsStats: {
    scriptsTotal: 0,
    spellTotal: 0,
    monthKey: "",
    scriptsMonth: 0,
    spellMonth: 0
  },
  spellCheckEnabled: false,
  spellCheckAuto: false,
  autoSendErrorLogs: true,
  f2ColorRulerEnabled: true,
  pinnedShotBorder: false,
  fullScreenshotToastEnabled: true,
  screenshotSaveDir: "",
  liveTranslateAiLimitRub: 5,
  f2Config: {
    showAnnotBar: true,
    showActionMenu: true,
    showBalance: true,
    buttons: {
      explain: true,
      ask: true,
      translate: true,
      liveTranslate: true,
      toExcel: true,
      copy: true,
      save: true,
      pin: true,
      link: true
    },
    tools: {
      blur: true,
      arrow: true,
      rect: true,
      marker: true,
      saveTool: true,
      pinTool: true
    },
    colors: ["#FF1E27", "#FFE600", "#00E65B", "#00B8FF"],
    strokeWidth: 3.5,
    markerOpacity: 48,
    selectionColor: "#00B8FF",
    veilOpacity: 46
  },
  voiceInputMode: "routerai",
  voiceIntroSeen: false,
  theme: "aurora",
  googleKeyDeclined: false,
  browserAutoSelectMenu: true,
  toolbarStyle: "list",
  toolbarFadeEnabled: true,
  toolbarAutoCloseFar: true,
  toolbarCloseDistance: 260,
  toolbarShowSmartHints: true,
  toolbarShowBalance: true,
  toolbarButtons: {
    explain: true,
    translate: true,
    spell: true,
    rewrite: true,
    tts: true,
    images: true,
    copy: true,
    yandex: true
  },
  favoriteModels: [`routerai:${DEFAULT_DEEPSEEK_MODEL}`]
};

const DEFAULT_TOOLBAR_BUTTONS = {
  explain: true,
  translate: true,
  spell: true,
  rewrite: true,
  tts: true,
  images: true,
  copy: true,
  yandex: true
};

function getToolbarButtonsConfig() {
  const raw = (appConfig && appConfig.toolbarButtons && typeof appConfig.toolbarButtons === "object")
    ? appConfig.toolbarButtons
    : {};
  const out = {};
  for (const k of Object.keys(DEFAULT_TOOLBAR_BUTTONS)) {
    out[k] = raw[k] !== false;
  }
  return out;
}

const MAX_FAVORITE_MODELS = 5;

function normalizeFavoriteModelId(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.startsWith("routerai:") || s.startsWith("custom:") || s.startsWith("gemini-") || s.startsWith("models/")) {
    return s;
  }
  if (s.includes("/")) return `routerai:${s}`;
  return s;
}

function sanitizeFavoriteModels(list) {
  const seen = new Set();
  const out = [];
  for (const raw of (Array.isArray(list) ? list : [])) {
    const norm = normalizeFavoriteModelId(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
    if (out.length >= MAX_FAVORITE_MODELS) break;
  }
  return out;
}

function getFavoriteModelsList() {
  if (!Array.isArray(appConfig.favoriteModels)) {
    appConfig.favoriteModels = [`routerai:${DEFAULT_DEEPSEEK_MODEL}`];
  }
  return sanitizeFavoriteModels(appConfig.favoriteModels);
}

function loadConfig() {
  configPath = path.join(app.getPath("userData"), "config.json");
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      appConfig = {
        ...appConfig,
        ...parsed,
        ambient: { ...appConfig.ambient, ...(parsed.ambient || {}) },
        hotkeys: { ...DEFAULT_HOTKEYS, ...((parsed.hotkeys && typeof parsed.hotkeys === "object") ? parsed.hotkeys : {}) },
        customBrowsers: Array.isArray(parsed.customBrowsers) ? parsed.customBrowsers : [],
        customProviders: Array.isArray(parsed.customProviders) ? parsed.customProviders : [],
        savedKeyBackups: Array.isArray(parsed.savedKeyBackups) ? parsed.savedKeyBackups : [],
        browserAutoSelectMenu: parsed.browserAutoSelectMenu !== false,
        toolbarStyle: ["list", "radial", "compact"].includes(parsed.toolbarStyle) ? parsed.toolbarStyle : "list",
        toolbarFadeEnabled: parsed.toolbarFadeEnabled !== false,
        toolbarAutoCloseFar: parsed.toolbarAutoCloseFar !== false,
        toolbarCloseDistance: (typeof parsed.toolbarCloseDistance === "number" && isFinite(parsed.toolbarCloseDistance))
          ? Math.max(140, Math.min(480, Math.round(parsed.toolbarCloseDistance)))
          : 260,
        toolbarShowSmartHints: parsed.toolbarShowSmartHints !== false,
        toolbarShowBalance: parsed.toolbarShowBalance !== false,
        toolbarButtons: {
          ...DEFAULT_TOOLBAR_BUTTONS,
          ...((parsed.toolbarButtons && typeof parsed.toolbarButtons === "object") ? parsed.toolbarButtons : {})
        },
        favoriteModels: Array.isArray(parsed.favoriteModels)
          ? sanitizeFavoriteModels(parsed.favoriteModels)
          : [`routerai:${DEFAULT_DEEPSEEK_MODEL}`],
        ultraChatOnlyMode: Boolean(parsed.ultraChatOnlyMode),
        deleteChatNoConfirm: Boolean(parsed.deleteChatNoConfirm),
        remoteOptProfile: (parsed.remoteOptProfile && typeof parsed.remoteOptProfile === "object") ? parsed.remoteOptProfile : null,
        remoteOptApplied: Boolean(parsed.remoteOptApplied),
        squareFrames: Boolean(parsed.squareFrames || parsed.theme === "sharp"),
        theme: parsed.theme === "sharp" ? "aurora" : (VALID_THEMES.includes(parsed.theme) ? parsed.theme : "aurora")
      };
      // Автосброс не-чат моделей (decisions/tts/transcribe/embeddings), если пользователь случайно выбрал их ранее
      if (typeof appConfig.agentModel === "string" && /decisions?\b|embedding|whisper|transcribe|\btts\b|speechify/i.test(appConfig.agentModel)) {
        appConfig.agentModel = DEFAULT_GEMINI_MODEL;
      }
      // Разовая миграция v5.2: отключаем скрытую подмену модели авто-оркестратором по умолчанию
      if (!appConfig.migratedOrchestratorOffV52) {
        if (!appConfig.agentProConfig || typeof appConfig.agentProConfig !== "object") {
          appConfig.agentProConfig = {};
        }
        appConfig.agentProConfig.orchestratorMode = "off";
        appConfig.migratedOrchestratorOffV52 = true;
        try { saveConfigSync(); } catch (_) {}
      }
    }
  } catch (_) {}
}

let configWriteInFlight = false;
let configWriteQueued = false;
let pendingConfigJson = "";

function saveConfigSync() {
  if (!configPath) return;
  try {
    configWriteQueued = false;
    const data = pendingConfigJson || JSON.stringify(appConfig, null, 2);
    pendingConfigJson = "";
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    const tmp = configPath + ".tmp";
    try {
      fs.writeFileSync(tmp, data, "utf8");
      fs.renameSync(tmp, configPath);
    } catch (_) {
      fs.writeFileSync(configPath, data, "utf8");
    }
  } catch (_) {}
}

function saveConfig() {
  if (!configPath) return;
  try {
    pendingConfigJson = JSON.stringify(appConfig, null, 2);
  } catch (_) {
    return;
  }
  if (configWriteInFlight) {
    configWriteQueued = true;
    return;
  }
  configWriteInFlight = true;
  const runWrite = async () => {
    while (pendingConfigJson) {
      const data = pendingConfigJson;
      pendingConfigJson = "";
      configWriteQueued = false;
      try {
        await fs.promises.mkdir(path.dirname(configPath), { recursive: true });
        const tmp = configPath + ".tmp";
        try {
          await fs.promises.writeFile(tmp, data, "utf8");
          await fs.promises.rename(tmp, configPath);
        } catch (_) {
          await fs.promises.writeFile(configPath, data, "utf8");
        }
      } catch (_) {}
      if (!configWriteQueued && !pendingConfigJson) break;
    }
    configWriteInFlight = false;
  };
  runWrite();
}

function getHelperPath(fileName) {
  if (global.__VEKTOR_HOTFIX_DIR) {
    const hfPath = path.join(global.__VEKTOR_HOTFIX_DIR, "helpers", fileName);
    if (fs.existsSync(hfPath)) return hfPath;
  }
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "helpers", fileName);
  }
  return path.join(__dirname, "helpers", fileName);
}

function getAssetPath(fileName) {
  if (global.__VEKTOR_HOTFIX_DIR) {
    const hfPath = path.join(global.__VEKTOR_HOTFIX_DIR, "assets", fileName);
    if (fs.existsSync(hfPath)) return hfPath;
  }
  if (app.isPackaged) {
    const extPath = path.join(process.resourcesPath, "assets", fileName);
    if (fs.existsSync(extPath)) return extPath;
  }
  return path.join(__dirname, "assets", fileName);
}

// ==================== ЕДИНОЕ ЛОГГИРОВАНИЕ ОШИБОК (DESKTOP + BROWSER) ====================
function getLogsDir() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "logs");
}

function getAgentChatsFilePath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "agent-chats.json");
}

function getApiLimitsFilePath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "api-limits.json");
}

function getSavedChatsExportDir() {
  try {
    const docs = app.getPath("documents");
    if (docs && fs.existsSync(docs)) {
      return path.join(docs, "DeepSeek-Chats");
    }
  } catch (_) {}
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "saved-chats");
}

function loadSavedAgentChats() {
  try {
    const file = getAgentChatsFilePath();
    if (!fs.existsSync(file)) return { activeTabId: null, tabs: [] };
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || !Array.isArray(parsed.tabs)) return { activeTabId: null, tabs: [] };
    return {
      activeTabId: parsed.activeTabId || null,
      tabs: parsed.tabs.slice(0, 30)
    };
  } catch (_) {
    return { activeTabId: null, tabs: [] };
  }
}

let chatsWriteInFlight = false;
let chatsWriteQueued = false;
let pendingChatsJson = "";
let pendingChatsPath = "";

function flushPendingDiskWritesSync() {
  if (pendingConfigJson || configWriteQueued) {
    saveConfigSync();
  }
  if (pendingChatsJson && pendingChatsPath) {
    try {
      const data = pendingChatsJson;
      const file = pendingChatsPath;
      pendingChatsJson = "";
      chatsWriteQueued = false;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + ".tmp";
      try {
        fs.writeFileSync(tmp, data, "utf8");
        fs.renameSync(tmp, file);
      } catch (_) {
        fs.writeFileSync(file, data, "utf8");
      }
    } catch (_) {}
  }
  try { flushBalanceHistorySync(); } catch (_) {}
  try { flushClipboardHistorySync(); } catch (_) {}
}

function saveAgentChatsToDisk(payload = {}) {
  try {
    const file = getAgentChatsFilePath();
    const rawTabs = Array.isArray(payload.tabs) ? payload.tabs.slice(0, 30) : [];
    const cleanTabs = rawTabs.map((t) => ({
      id: Number(t.id) || 1,
      num: Number(t.num) || 1,
      title: String(t.title || "Чат").slice(0, 80),
      custom: Boolean(t.custom),
      createdAt: t.createdAt || new Date().toISOString(),
      updatedAt: t.updatedAt || new Date().toISOString(),
      workspaceDir: String(t.workspaceDir || "").slice(0, 400),
      messages: Array.isArray(t.messages)
        ? t.messages.slice(-120).map((m) => {
            if (!m) return null;
            if (m.role === "tool") {
              return {
                role: "tool",
                toolCallId: String(m.toolCallId || m.tool_call_id || "").slice(0, 120),
                name: String(m.name || "tool").slice(0, 80),
                content: String(m.content !== undefined ? m.content : (m.text || "")).slice(0, 60000),
                hadScreen: Boolean(m.hadScreen)
              };
            }
            const cleanM = {
              role: m.role === "assistant" ? "assistant" : "user",
              text: String(m.text || "").slice(0, 100000),
              hadScreen: Boolean(m.hadScreen)
            };
            if (m.modelId) cleanM.modelId = String(m.modelId).slice(0, 160);
            if (cleanM.role === "assistant" && Array.isArray(m.toolCalls) && m.toolCalls.length) {
              cleanM.toolCalls = m.toolCalls.slice(0, 25).map((tc) => ({
                id: String((tc && tc.id) || "").slice(0, 120),
                name: String((tc && tc.name) || "").slice(0, 80),
                arguments: String((tc && tc.arguments) || "{}").slice(0, 80000)
              }));
            }
            return cleanM;
          }).filter(Boolean)
        : [],
      displayItems: Array.isArray(t.displayItems)
        ? t.displayItems.slice(-80).map((d) => ({
            kind: d.kind === "assistant" ? "assistant" : "user",
            text: String(d.text || "").slice(0, 100000),
            hadScreen: Boolean(d.hadScreen),
            at: d.at ? String(d.at).slice(0, 40) : undefined,
            modelId: d.modelId ? String(d.modelId).slice(0, 160) : undefined,
            modelLabel: d.modelLabel ? String(d.modelLabel).slice(0, 80) : undefined,
            costRub: (typeof d.costRub === "number" && isFinite(d.costRub)) ? Math.max(0, d.costRub) : undefined,
            stepsCount: (typeof d.stepsCount === "number" && isFinite(d.stepsCount)) ? Math.max(0, Math.round(d.stepsCount)) : undefined,
            filesModified: (typeof d.filesModified === "number" && isFinite(d.filesModified)) ? Math.max(0, Math.round(d.filesModified)) : undefined,
            durationSec: (typeof d.durationSec === "number" && isFinite(d.durationSec)) ? Math.max(0, Math.round(d.durationSec)) : undefined,
            attachments: Array.isArray(d.attachments)
              ? d.attachments.slice(0, 12).map((at) => ({
                  kind: String(at.kind || "file").slice(0, 16),
                  name: String(at.name || "файл").slice(0, 160),
                  sizeText: String(at.sizeText || "").slice(0, 32)
                }))
              : [],
            actions: Array.isArray(d.actions)
              ? d.actions.slice(0, 40).map((a) => ({
                  type: String(a.type || "").slice(0, 40),
                  icon: a.icon ? String(a.icon).slice(0, 32) : undefined,
                  ico: String(a.ico || "⚙️").slice(0, 8),
                  lbl: String(a.lbl || "").slice(0, 260),
                  status: String(a.status || "").slice(0, 120),
                  state: String(a.state || "ok").slice(0, 16),
                  path: String(a.path || "").slice(0, 400),
                  out: String(a.out || "").slice(0, 4000),
                  code: String(a.code || "").slice(0, 65536),
                  lang: String(a.lang || "").slice(0, 24),
                  undoId: a.undoId ? String(a.undoId).slice(0, 64) : undefined,
                  diffStats: (a.diffStats && typeof a.diffStats === "object")
                    ? { added: Number(a.diffStats.added) || 0, removed: Number(a.diffStats.removed) || 0 }
                    : undefined,
                  diffLines: Array.isArray(a.diffLines)
                    ? a.diffLines.slice(0, 34).map((dl) => ({
                        t: String((dl && dl.t) || " ").slice(0, 2),
                        s: String((dl && dl.s) || "").slice(0, 200)
                      }))
                    : undefined
                }))
              : []
          }))
        : [],
      logEntries: Array.isArray(t.logEntries) ? t.logEntries.slice(-120) : [],
      spendHistory: Array.isArray(t.spendHistory)
        ? t.spendHistory.slice(-80).map((e) => ({
            streamId: String((e && e.streamId) || "").slice(0, 80),
            label: String((e && e.label) || "").slice(0, 60),
            cost: (e && typeof e.cost === "number" && isFinite(e.cost)) ? Math.max(0, e.cost) : 0,
            note: String((e && e.note) || "").slice(0, 40)
          }))
        : []
    }));

    const out = JSON.stringify({
      version: 1,
      savedAt: new Date().toISOString(),
      activeTabId: payload.activeTabId || null,
      tabs: cleanTabs
    });

    pendingChatsPath = file;
    pendingChatsJson = out;
    if (chatsWriteInFlight) {
      chatsWriteQueued = true;
    } else {
      chatsWriteInFlight = true;
      (async () => {
        while (pendingChatsJson && pendingChatsPath) {
          const data = pendingChatsJson;
          const dest = pendingChatsPath;
          pendingChatsJson = "";
          chatsWriteQueued = false;
          try {
            await fs.promises.mkdir(path.dirname(dest), { recursive: true });
            const tmp = dest + ".tmp";
            try {
              await fs.promises.writeFile(tmp, data, "utf8");
              await fs.promises.rename(tmp, dest);
            } catch (_) {
              await fs.promises.writeFile(dest, data, "utf8");
            }
          } catch (_) {}
          if (!chatsWriteQueued && !pendingChatsJson) break;
        }
        chatsWriteInFlight = false;
      })();
    }
    return { ok: true, count: cleanTabs.length, filePath: file };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "Не удалось сохранить чаты" };
  }
}

function redactSecrets(text) {
  return String(text || "")
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, "sk-***REDACTED***")
    .replace(/\b(AIza[A-Za-z0-9_-]{12,})\b/g, "AIza***REDACTED***")
    .replace(/\b(AQ\.[A-Za-z0-9._-]{12,})\b/g, "AQ.***REDACTED***")
    .replace(/\b(github_pat_[A-Za-z0-9_]{16,})\b/g, "github_pat_***REDACTED***")
    .replace(/\b(ghp_[A-Za-z0-9]{16,})\b/g, "ghp_***REDACTED***")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, "$1***REDACTED***");
}

function formatLogTimestamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const datePart = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const timePart = `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  return { datePart, timePart, iso: d.toISOString() };
}

const recentLogFiles = new Map(); // key ("desktop"|"browser") -> { filePath, at }
const diagnosticBreadcrumbs = []; // кольцевой буфер последних 20 событий (только в памяти, пишется в лог при ошибке)

function addBreadcrumb(event, detail = "") {
  try {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    diagnosticBreadcrumbs.push(`[${t}] ${event}${detail ? `: ${redactSecrets(String(detail)).slice(0, 120)}` : ""}`);
    while (diagnosticBreadcrumbs.length > 20) diagnosticBreadcrumbs.shift();
  } catch (_) {}
}

function collectDiagnosticSnapshot() {
  try {
    const memMb = Math.round((process.memoryUsage().rss || 0) / (1024 * 1024));
    const now = Date.now();
    const connectedBrowsers = [];
    for (const [bid, p] of extPingsByBrowser.entries()) {
      if (p && now - p.at < 30000) {
        connectedBrowsers.push(`${bid}@v${p.version || "?"}`);
      }
    }
    return {
      os: `${os.platform()} ${os.release()} (${os.arch()})`,
      electron: process.versions.electron || "",
      node: process.versions.node || "",
      appVersion: app.getVersion(),
      packaged: app.isPackaged,
      uptimeSec: Math.round(process.uptime()),
      ramMb: memMb,
      openWindows: BrowserWindow.getAllWindows().length,
      activeStreams: activeStreams.size,
      bridgeAlive: Boolean(extBridgeServer),
      connectedBrowsers,
      audioMonitorAlive: Boolean(audioMonitorProc && !audioMonitorProc.killed),
      ambient: { enabled: appConfig.ambient.enabled, preset: appConfig.ambient.preset, ducked: ambientDucked },
      balanceRub: routerBalanceCache.value,
      recentEvents: diagnosticBreadcrumbs.slice(-15)
    };
  } catch (_) {
    return null;
  }
}

function writeErrorLog({ source = "desktop", version = "", context = "", message = "", stack = "", extra = null, timestamp = null } = {}) {
  try {
    const dir = getLogsDir();
    fs.mkdirSync(dir, { recursive: true });

    const normSource = source === "browser" ? "browser" : "desktop";
    const safeVer = String(version || (normSource === "desktop" ? app.getVersion() : "unknown"))
      .replace(/^v/i, "")
      .replace(/[^0-9A-Za-z._-]/g, "");
    const d = timestamp ? new Date(timestamp) : new Date();
    const validDate = isNaN(d.getTime()) ? new Date() : d;
    const ts = formatLogTimestamp(validDate);

    // Если за последние 8 секунд уже создали лог этого источника — дописываем в него, чтобы не плодить десятки файлов за секунду
    const prev = recentLogFiles.get(normSource);
    let filePath = "";
    let isNewFile = false;
    if (prev && Date.now() - prev.at < 8000 && fs.existsSync(prev.filePath)) {
      filePath = prev.filePath;
    } else {
      const baseName = `${ts.datePart}_${ts.timePart}_v${safeVer || "0"}_${normSource}`;
      filePath = path.join(dir, `${baseName}.log`);
      let suffix = 2;
      while (fs.existsSync(filePath) && suffix < 50) {
        filePath = path.join(dir, `${baseName}_${suffix}.log`);
        suffix += 1;
      }
      recentLogFiles.set(normSource, { filePath, at: Date.now() });
      isNewFile = true;
    }

    const lines = [
      `[${ts.iso}] [${normSource.toUpperCase()} v${safeVer || "?"}]${context ? ` [${context}]` : ""}`,
      `Message: ${redactSecrets(message || "Unknown error")}`
    ];
    if (stack) lines.push(`Stack:\n${redactSecrets(stack)}`);
    if (extra && typeof extra === "object") {
      try {
        lines.push(`Extra: ${redactSecrets(JSON.stringify(extra, null, 2))}`);
      } catch (_) {}
    }
    if (isNewFile) {
      const snap = collectDiagnosticSnapshot();
      if (snap) {
        lines.push(`Diagnostics: ${redactSecrets(JSON.stringify(snap, null, 2))}`);
      }
    }
    lines.push("------------------------------------------------------------\n");

    fs.appendFileSync(filePath, lines.join("\n"), "utf8");

    // Мягкая очистка старых логов, если накопилось больше 120 файлов
    try {
      const all = fs.readdirSync(dir).filter((f) => f.endsWith(".log")).sort();
      if (all.length > 120) {
        for (const old of all.slice(0, all.length - 120)) {
          fs.unlinkSync(path.join(dir, old));
        }
      }
    } catch (_) {}

    // Авто-отправка технического лога ошибки разработчику (только в сборке тестера)
    if (!IS_DEV_LOG_RECEIVER && appConfig.autoSendErrorLogs !== false) {
      scheduleRemoteLogUpload(filePath);
    }

    return filePath;
  } catch (_) {
    return "";
  }
}

// ==================== ТЕЛЕМЕТРИЯ ЛОГОВ (ТЕСТЕР -> GITHUB -> РАБОЧИЙ СТОЛ РАЗРАБОТЧИКА) ====================
const pendingUploadTimers = new Map();
let flushingRemoteLogs = false;
let pullingTesterLogs = false;

function getTesterMachineTag() {
  // Анонимный случайный идентификатор установки (НЕ содержит имя пользователя Windows или имя ПК)
  try {
    return `user_${crypto.randomBytes(5).toString("hex")}`;
  } catch (_) {
    return `user_${Math.random().toString(16).slice(2, 12)}`;
  }
}

function getPendingLogsQueuePath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "pending-remote-logs.json");
}

function getSyncedTesterLogsPath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "synced-tester-logs.json");
}

function getDeveloperTesterLogsDir() {
  return path.join(app.getPath("desktop"), "Tester-Logs");
}

function readPendingLogsQueue() {
  try {
    const p = getPendingLogsQueuePath();
    if (!fs.existsSync(p)) return [];
    const arr = JSON.parse(fs.readFileSync(p, "utf8"));
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
  } catch (_) {
    return [];
  }
}

function writePendingLogsQueue(arr) {
  try {
    const p = getPendingLogsQueuePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify([...new Set(arr)].slice(-40), null, 2), "utf8");
  } catch (_) {}
}

async function uploadLogFileToGitHub(filePath, kind = "error") {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;

    let raw = fs.readFileSync(filePath, "utf8");
    if (!raw || !raw.trim()) return false;
    raw = redactSecrets(raw);

    const baseName = path.basename(filePath).replace(/[^a-zA-Z0-9._-]/g, "_");
    const machineTag = getStableTesterId();

    const relayUrl = !IS_DEV_LOG_RECEIVER ? getRelayApiUrl() : "";
    if (relayUrl) {
      let relayContent = raw;
      if (relayContent.length > 62 * 1024) {
        relayContent = relayContent.slice(0, 12 * 1024) + "\n\n... [середина лога сокращена для быстрой отправки] ...\n\n" + relayContent.slice(-48 * 1024);
      }
      const res = await relayFetchJson("/v1/logs", {
        method: "POST",
        body: { testerId: machineTag, fileName: baseName, content: relayContent },
        timeoutMs: 20000
      });
      return Boolean(res && res.ok);
    }

    const token = getGitHubLogsToken();
    if (!token || !GITHUB_LOGS_REPO) return false;
    if (raw.length > 420 * 1024) {
      raw = raw.slice(0, 80 * 1024) + "\n\n... [обрезано для передачи] ...\n\n" + raw.slice(-320 * 1024);
    }

    const remotePath = `logs/${machineTag}/${baseName}`;
    const apiUrl = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${remotePath.split("/").map(encodeURIComponent).join("/")}`;
    const headers = {
      "User-Agent": `VektorAI/${app.getVersion()}`,
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json"
    };

    // Проверяем, есть ли уже такой файл (чтобы обновить дописанный лог по sha)
    let existingSha = "";
    try {
      const ctrl1 = new AbortController();
      const t1 = setTimeout(() => ctrl1.abort(), 5000);
      const rGet = await fetch(apiUrl, { headers, signal: ctrl1.signal });
      clearTimeout(t1);
      if (rGet.ok) {
        const jGet = await rGet.json().catch(() => null);
        if (jGet && jGet.sha) existingSha = jGet.sha;
      }
    } catch (_) {}

    const body = {
      message: `${kind === "chat" ? "chat" : "error"} log: ${machineTag}/${baseName} (v${app.getVersion()})`,
      content: Buffer.from(raw, "utf8").toString("base64")
    };
    if (existingSha) body.sha = existingSha;

    const ctrl2 = new AbortController();
    const t2 = setTimeout(() => ctrl2.abort(), 12000);
    const rPut = await fetch(apiUrl, {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
      signal: ctrl2.signal
    });
    clearTimeout(t2);
    return rPut.ok;
  } catch (_) {
    return false;
  }
}

function scheduleRemoteLogUpload(filePath) {
  if (!filePath || IS_DEV_LOG_RECEIVER || appConfig.autoSendErrorLogs === false) return;
  try {
    const q = readPendingLogsQueue();
    if (!q.includes(filePath)) {
      q.push(filePath);
      writePendingLogsQueue(q);
    }
    const prevT = pendingUploadTimers.get(filePath);
    if (prevT) clearTimeout(prevT);
    const timer = setTimeout(async () => {
      pendingUploadTimers.delete(filePath);
      const ok = await uploadLogFileToGitHub(filePath, "error");
      if (ok) {
        writePendingLogsQueue(readPendingLogsQueue().filter((x) => x !== filePath));
      }
    }, 4500);
    pendingUploadTimers.set(filePath, timer);
  } catch (_) {}
}

async function rotateLogsDirAsync(keepCount = 40) {
  try {
    const dir = getLogsDir();
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return { ok: false, removed: 0 };
    }
    const pendingSet = new Set(
      readPendingLogsQueue().map((fp) => path.resolve(String(fp)).toLowerCase())
    );
    const files = [];
    for (const ent of entries) {
      if (!ent || !ent.isFile()) continue;
      const fullPath = path.join(dir, ent.name);
      try {
        const st = await fs.promises.stat(fullPath);
        files.push({ fullPath, mtimeMs: st.mtimeMs || 0 });
      } catch (_) {}
    }
    if (files.length <= keepCount) return { ok: true, total: files.length, removed: 0 };
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let removed = 0;
    for (const f of files.slice(keepCount)) {
      if (pendingSet.has(path.resolve(f.fullPath).toLowerCase())) continue;
      try {
        await fs.promises.unlink(f.fullPath);
        removed += 1;
      } catch (_) {}
    }
    return { ok: true, total: files.length, removed };
  } catch (_) {
    return { ok: false, removed: 0 };
  }
}

async function flushPendingRemoteLogs() {
  if (flushingRemoteLogs || IS_DEV_LOG_RECEIVER || appConfig.autoSendErrorLogs === false) return;
  const queue = readPendingLogsQueue();
  if (!queue.length) return;
  flushingRemoteLogs = true;
  try {
    const remaining = [];
    for (const fp of queue) {
      if (!fs.existsSync(fp)) continue;
      const ok = await uploadLogFileToGitHub(fp, "error");
      if (!ok) remaining.push(fp);
    }
    writePendingLogsQueue(remaining);
  } finally {
    flushingRemoteLogs = false;
  }
}

async function pullTesterLogsToDesktop(manual = false) {
  if (!IS_DEV_LOG_RECEIVER || pullingTesterLogs) return { ok: false, count: 0 };
  const token = getGitHubLogsToken();
  if (!token || !GITHUB_LOGS_REPO) return { ok: false, count: 0 };
  pullingTesterLogs = true;
  try {
    const headers = {
      "User-Agent": `VektorAI/${app.getVersion()}`,
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${token}`
    };
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 9000);
    const rTree = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/git/trees/main?recursive=1&t=${Date.now()}`, {
      headers,
      signal: ctrl.signal
    });
    clearTimeout(tm);
    if (!rTree.ok) return { ok: false, count: 0 };
    const treeData = await rTree.json().catch(() => null);
    const blobs = (treeData && Array.isArray(treeData.tree) ? treeData.tree : [])
      .filter((it) => it && it.type === "blob" && String(it.path || "").startsWith("logs/") && String(it.path || "").endsWith(".log"));

    const statePath = getSyncedTesterLogsPath();
    let synced = {};
    try {
      if (fs.existsSync(statePath)) synced = JSON.parse(fs.readFileSync(statePath, "utf8")) || {};
    } catch (_) { synced = {}; }

    const toFetch = blobs.filter((b) => synced[b.path] !== b.sha);
    if (!toFetch.length) {
      if (manual && tray && typeof tray.displayBalloon === "function") {
        tray.displayBalloon({
          iconType: "info",
          title: "Логи тестера",
          content: "Новых логов от тестера пока нет."
        });
      }
      return { ok: true, count: 0 };
    }

    const destDir = getDeveloperTesterLogsDir();
    fs.mkdirSync(destDir, { recursive: true });
    let downloaded = 0;
    let lastFileName = "";

    for (const item of toFetch) {
      try {
        const c2 = new AbortController();
        const t2 = setTimeout(() => c2.abort(), 12000);
        const rBlob = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/git/blobs/${item.sha}`, {
          headers,
          signal: c2.signal
        });
        clearTimeout(t2);
        if (!rBlob.ok) continue;
        const blobJson = await rBlob.json().catch(() => null);
        if (!blobJson || !blobJson.content) continue;
        const decoded = Buffer.from(String(blobJson.content).replace(/\s+/g, ""), "base64").toString("utf8");

        const parts = item.path.split("/");
        const machine = parts.length >= 3 ? parts[1].replace(/[^a-zA-Z0-9_-]/g, "_") : "";
        const origName = parts[parts.length - 1].replace(/[^a-zA-Z0-9._-]/g, "_");
        const localName = machine ? `${machine}__${origName}` : origName;
        fs.writeFileSync(path.join(destDir, localName), decoded, "utf8");
        synced[item.path] = item.sha;
        downloaded += 1;
        lastFileName = localName;
      } catch (_) {}
    }

    if (downloaded > 0) {
      try {
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        fs.writeFileSync(statePath, JSON.stringify(synced, null, 2), "utf8");
      } catch (_) {}
  if (tray && typeof tray.displayBalloon === "function") {
        tray.displayBalloon({
          iconType: "warning",
          title: `📥 Прилетел лог от тестера (${downloaded})`,
          content: `Сохранено на Рабочий стол → Tester-Logs\\${lastFileName}`
        });
      }
    }
    return { ok: true, count: downloaded, dir: destDir };
  } catch (_) {
    return { ok: false, count: 0 };
  } finally {
    pullingTesterLogs = false;
  }
}

// ==================== МЕНЕДЖЕР ВЕРСИЙ ТЕСТЕРОВ И ПРЯМОЙ ЧАТ (РАЗРАБОТЧИК <-> ТЕСТЕР) ====================
let testerManagerWin = null;
let devChatWin = null;
let latestPublishedReleaseCache = { version: "", updatedAt: 0 };
let devUnreadCountTotal = 0;
let devNotifiedMsgIds = new Set();
let testerUnreadCount = 0;
let testerNotifiedMsgIds = new Set();

function getStableTesterId() {
  if (appConfig.testerId && typeof appConfig.testerId === "string" && /^user_[a-f0-9]{8,24}$/i.test(appConfig.testerId.trim())) {
    return appConfig.testerId.trim();
  }
  const tag = getTesterMachineTag();
  appConfig.testerId = tag;
  saveConfig();
  return tag;
}

function getStableTesterSecret() {
  if (appConfig.testerChatSecret && typeof appConfig.testerChatSecret === "string" && appConfig.testerChatSecret.trim().length >= 32) {
    return appConfig.testerChatSecret.trim();
  }
  const sec = crypto.randomBytes(24).toString("hex");
  appConfig.testerChatSecret = sec;
  saveConfig();
  return sec;
}

function buildRelayRequestUrl(base, endpoint) {
  const cleanBase = String(base || "").trim().replace(/\/+$/, "");
  const ep = String(endpoint || "/");
  // Yandex Cloud Functions прямой Invoke URL (https://functions.yandexcloud.net/<id>) не принимает суффикс пути — передаём route в query
  if (/functions\.yandexcloud\.net/i.test(cleanBase)) {
    const qIdx = ep.indexOf("?");
    const routePath = qIdx >= 0 ? ep.slice(0, qIdx) : ep;
    const extraQs = qIdx >= 0 ? ep.slice(qIdx + 1) : "";
    const sep = cleanBase.includes("?") ? "&" : "?";
    return `${cleanBase}${sep}route=${encodeURIComponent(routePath)}${extraQs ? `&${extraQs}` : ""}`;
  }
  return `${cleanBase}${ep}`;
}

async function relayFetchJson(endpoint, { method = "GET", body = null, timeoutMs = 15000 } = {}) {
  const urls = getRelayApiUrls();
  if (!urls.length) return { ok: false, error: "Сервер связи не настроен" };

  const bodyStr = body !== null ? JSON.stringify(body) : null;
  const useNetFetch = typeof net !== "undefined" && net && typeof net.fetch === "function";

  const attemptSingle = async (base, viaNetFetch) => {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers = {
        "User-Agent": `VektorAI/${app.getVersion()}`,
        "X-User-Secret": getStableTesterSecret()
      };
      const opts = { method, cache: "no-store", headers, signal: ctrl.signal };
      if (bodyStr !== null) {
        headers["Content-Type"] = "application/json";
        opts.body = bodyStr;
      }
      const fn = viaNetFetch ? net.fetch.bind(net) : fetch;
      const r = await fn(buildRelayRequestUrl(base, endpoint), opts);
      clearTimeout(tm);
      const j = await r.json().catch(() => null);
      return { ok: true, status: r.status, responseOk: r.ok, json: j };
    } catch (err) {
      clearTimeout(tm);
      const causeCode = (err && err.cause && err.cause.code) ? String(err.cause.code) : "";
      const rawMsg = (err && err.name === "AbortError")
        ? "Таймаут соединения"
        : ((err && err.message) || "Ошибка сети");
      return {
        ok: false,
        error: causeCode ? `${rawMsg} (${causeCode})` : rawMsg,
        isAbort: Boolean(err && err.name === "AbortError")
      };
    }
  };

  let lastErr = { ok: false, error: "Ошибка сети" };
  let primaryHttpErr = null;

  for (let i = 0; i < urls.length; i++) {
    const base = urls[i];
    // Сначала пробуем через Electron net.fetch (HTTP/2, системный прокси Windows, стабильная передача больших POST),
    // при сетевом обрыве делаем повтор через стандартный Node fetch
    const transports = useNetFetch ? [true, false] : [false, false];
    for (let tIdx = 0; tIdx < transports.length; tIdx++) {
      if (tIdx > 0) await new Promise((r) => setTimeout(r, 450));
      const res = await attemptSingle(base, transports[tIdx]);
      if (res.ok) {
        if (res.status >= 500) {
          const errObj = (res.json && typeof res.json === "object")
            ? { ...res.json, status: res.status }
            : { ok: false, status: res.status, error: `Ошибка сервера (HTTP ${res.status})` };
          if (i === 0 && !primaryHttpErr) primaryHttpErr = errObj;
          lastErr = errObj;
          break; // переходим к резервному релею
        }
        lastWorkingRelayUrl = base;
        lastWorkingRelayAt = Date.now();
        if (res.json && typeof res.json === "object") return res.json;
        return { ok: res.responseOk, status: res.status, error: `HTTP ${res.status}` };
      } else {
        lastErr = { ok: false, error: res.error || "Ошибка сети" };
        if (res.isAbort) break;
      }
    }
  }
  // Не затираем осмысленную ошибку основного РФ-релея на "fetch failed" от заблокированного резервного релея
  if (primaryHttpErr && /fetch failed/i.test(String(lastErr.error || ""))) {
    return primaryHttpErr;
  }
  return lastErr;
}

function getDefaultTesterDisplayName() {
  return getStableTesterId();
}

async function ghReadJsonFile(remotePath) {
  const token = getGitHubLogsToken();
  if (!token || !GITHUB_LOGS_REPO) return { exists: false, data: null, sha: "" };
  const encPath = remotePath.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encPath}?t=${Date.now()}`;
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), 9000);
  try {
    const r = await fetch(url, {
      cache: "no-store",
      headers: {
        "User-Agent": `VektorAI/${app.getVersion()}`,
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${token}`
      },
      signal: ctrl.signal
    });
    clearTimeout(tm);
    if (r.status === 404) return { exists: false, data: null, sha: "" };
    if (!r.ok) return { exists: false, data: null, sha: "", error: `HTTP ${r.status}` };
    const j = await r.json().catch(() => null);
    if (!j || !j.content) return { exists: false, data: null, sha: (j && j.sha) || "" };
    const raw = Buffer.from(String(j.content).replace(/\s+/g, ""), "base64").toString("utf8");
    const parsed = JSON.parse(raw);
    return { exists: true, data: parsed, sha: j.sha || "" };
  } catch (err) {
    clearTimeout(tm);
    return { exists: false, data: null, sha: "", error: (err && err.message) || "network" };
  }
}

async function ghWriteJsonFile(remotePath, dataObj, commitMessage, knownSha = "") {
  const token = getGitHubLogsToken();
  if (!token || !GITHUB_LOGS_REPO) return { ok: false, error: "Нет токена" };
  const encPath = remotePath.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encPath}`;
  const headers = {
    "User-Agent": `VektorAI/${app.getVersion()}`,
    "Accept": "application/vnd.github+json",
    "Authorization": `Bearer ${token}`,
    "Content-Type": "application/json"
  };

  let sha = knownSha;
  if (!sha) {
    const existing = await ghReadJsonFile(remotePath);
    if (existing && existing.sha) sha = existing.sha;
  }

  const body = {
    message: commitMessage || `update ${remotePath}`,
    content: Buffer.from(JSON.stringify(dataObj, null, 2), "utf8").toString("base64")
  };
  if (sha) body.sha = sha;

  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), 11000);
  try {
    const r = await fetch(url, { method: "PUT", headers, body: JSON.stringify(body), signal: ctrl.signal });
    clearTimeout(tm);
    if (r.ok) {
      const j = await r.json().catch(() => null);
      return { ok: true, sha: (j && j.content && j.content.sha) || "" };
    }
    return { ok: false, status: r.status, error: `HTTP ${r.status}` };
  } catch (err) {
    clearTimeout(tm);
    return { ok: false, error: (err && err.message) || "network" };
  }
}

async function ghDeleteFile(remotePath, commitMessage, knownSha = "") {
  const token = getGitHubLogsToken();
  if (!token || !GITHUB_LOGS_REPO) return { ok: false, error: "Нет токена" };
  const encPath = remotePath.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encPath}`;
  const headers = {
    "User-Agent": `VektorAI/${app.getVersion()}`,
    "Accept": "application/vnd.github+json",
    "Authorization": `Bearer ${token}`,
    "Content-Type": "application/json"
  };

  let sha = knownSha;
  if (!sha) {
    const existing = await ghReadJsonFile(remotePath);
    if (!existing || !existing.sha) return { ok: true, skipped: true };
    sha = existing.sha;
  }

  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), 11000);
  try {
    const r = await fetch(url, {
      method: "DELETE",
      headers,
      body: JSON.stringify({ message: commitMessage || `delete ${remotePath}`, sha }),
      signal: ctrl.signal
    });
    clearTimeout(tm);
    if (r.ok || r.status === 404) return { ok: true };
    return { ok: false, status: r.status, error: `HTTP ${r.status}` };
  } catch (err) {
    clearTimeout(tm);
    return { ok: false, error: (err && err.message) || "network" };
  }
}

async function ghWriteBinaryFile(remotePath, base64Content, commitMessage) {
  const token = getGitHubLogsToken();
  if (!token || !GITHUB_LOGS_REPO) return { ok: false, error: "Нет токена" };
  const encPath = remotePath.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encPath}`;
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(url, {
      method: "PUT",
      headers: {
        "User-Agent": `VektorAI/${app.getVersion()}`,
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        message: commitMessage || `upload ${remotePath}`,
        content: String(base64Content || "").replace(/\s+/g, "")
      }),
      signal: ctrl.signal
    });
    clearTimeout(tm);
    if (r.ok) {
      const j = await r.json().catch(() => null);
      return { ok: true, sha: (j && j.content && j.content.sha) || "" };
    }
    return { ok: false, status: r.status, error: `HTTP ${r.status}` };
  } catch (err) {
    clearTimeout(tm);
    return { ok: false, error: (err && err.message) || "network" };
  }
}

async function ghReadBinaryFile(remotePath) {
  const token = getGitHubLogsToken();
  if (!token || !GITHUB_LOGS_REPO) return { ok: false, error: "Нет токена" };
  if (!/^testers\/[a-zA-Z0-9_-]+\/files\/[a-zA-Z0-9._-]+$/.test(String(remotePath || ""))) {
    return { ok: false, error: "Некорректный путь вложения" };
  }
  const encPath = remotePath.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encPath}`;
  const headers = {
    "User-Agent": `VektorAI/${app.getVersion()}`,
    "Accept": "application/vnd.github+json",
    "Authorization": `Bearer ${token}`
  };
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(url, { cache: "no-store", headers, signal: ctrl.signal });
    clearTimeout(tm);
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
    const j = await r.json().catch(() => null);
    if (j && j.content) {
      return { ok: true, base64: String(j.content).replace(/\s+/g, "") };
    }
    if (j && j.sha) {
      const rb = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/git/blobs/${j.sha}`, {
        cache: "no-store",
        headers,
        signal: AbortSignal.timeout(15000)
      });
      if (rb.ok) {
        const bj = await rb.json().catch(() => null);
        if (bj && bj.content) return { ok: true, base64: String(bj.content).replace(/\s+/g, "") };
      }
    }
    return { ok: false, error: "Пустой файл" };
  } catch (err) {
    clearTimeout(tm);
    return { ok: false, error: (err && err.message) || "network" };
  }
}

async function deleteTesterFromRemote(testerId) {
  if (!IS_DEV_LOG_RECEIVER) return { ok: false, error: "Доступно только разработчику" };
  const tid = String(testerId || "").trim();
  if (!tid || /[\\/]|\.\./.test(tid)) return { ok: false, error: "Некорректный ID тестера" };

  let deletedFiles = 0;
  const targets = [`testers/${tid}/status.json`, `testers/${tid}/chat.json`];

  // Также удаляем загруженные вложения пользователя из testers/<tid>/files/
  try {
    const token = getGitHubLogsToken();
    const encDir = `testers/${tid}/files`.split("/").map(encodeURIComponent).join("/");
    const rDir = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encDir}`, {
      cache: "no-store",
      headers: {
        "User-Agent": `VektorAI/${app.getVersion()}`,
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${token}`
      },
      signal: AbortSignal.timeout(7000)
    });
    if (rDir.ok) {
      const list = await rDir.json().catch(() => null);
      if (Array.isArray(list)) {
        for (const f of list) {
          if (f && f.path && f.sha) {
            await ghDeleteFile(f.path, `remove attachment ${tid}`, f.sha);
            deletedFiles += 1;
          }
        }
      }
    }
  } catch (_) {}

  for (const remotePath of targets) {
    const res = await ghDeleteFile(remotePath, `remove tester ${tid}`);
    if (!res.ok) return { ok: false, error: res.error || `Не удалось удалить ${remotePath}` };
    if (!res.skipped) deletedFiles += 1;
  }

  try {
    const curNicks = await ghReadJsonFile("testers/_nicknames.json");
    if (curNicks.exists && curNicks.data && typeof curNicks.data === "object" && Object.prototype.hasOwnProperty.call(curNicks.data, tid)) {
      const nextMap = { ...curNicks.data };
      delete nextMap[tid];
      await ghWriteJsonFile("testers/_nicknames.json", nextMap, `remove nickname for ${tid}`, curNicks.sha || "");
    }
  } catch (_) {}

  if (appConfig.testerNicknames && Object.prototype.hasOwnProperty.call(appConfig.testerNicknames, tid)) {
    delete appConfig.testerNicknames[tid];
  }
  if (appConfig.devChatReadIds && Object.prototype.hasOwnProperty.call(appConfig.devChatReadIds, tid)) {
    delete appConfig.devChatReadIds[tid];
  }
  saveConfig();
  return { ok: true, deletedFiles };
}

async function getLatestPublishedVersion(force = false) {
  const TTL = 5 * 60 * 1000;
  if (!force && latestPublishedReleaseCache.version && Date.now() - latestPublishedReleaseCache.updatedAt < TTL) {
    return latestPublishedReleaseCache.version;
  }
  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 7000);
    const resp = await fetch(`https://api.github.com/repos/${GITHUB_RELEASES_REPO}/releases/latest`, {
      cache: "no-store",
      headers: { "User-Agent": `VektorAI/${app.getVersion()}`, "Accept": "application/vnd.github+json" },
      signal: ctrl.signal
    });
    clearTimeout(tm);
    if (resp.ok) {
      const rel = await resp.json().catch(() => null);
      if (rel && rel.tag_name) {
        const v = String(rel.tag_name).replace(/^v/i, "").trim();
        latestPublishedReleaseCache = { version: v, updatedAt: Date.now(), fromGithub: true };
        return v;
      }
    }
  } catch (_) {}
  return latestPublishedReleaseCache.version || app.getVersion();
}

const CHAT_FIRST_MSG_MAX_LEN = 200;
const CHAT_ALLOWED_MSG_MAX_LEN = 2000;
const CHAT_MAX_ATTACHMENT_BYTES = 1024 * 1024; // 1 МБ
const CHAT_MAX_VIDEO_SEC = 20;
const CHAT_MAX_ATTACHMENTS_PER_USER = 25;
const CHAT_MIN_SEND_INTERVAL_MS = 4000;
const CHAT_BLOCKED_EXT_RE = /\.(?:exe|bat|cmd|com|msi|msp|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|scr|pif|cpl|hta|reg|lnk|dll|sys|jar)$/i;
let lastTesterChatSendAt = 0;

function normalizeChatStatus(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "allowed" || s === "muted" || s === "blocked") return s;
  return "pending";
}

let heartbeatRetryTimer = null;
let heartbeatRetryAttempt = 0;

function scheduleHeartbeatRetry(force = false) {
  if (IS_DEV_LOG_RECEIVER) return;
  if (!force && appConfig.autoSendErrorLogs === false) return;
  if (heartbeatRetryTimer) return;
  // Быстрые повторы при сбое: 30с -> 30с -> 30с -> 60с -> 120с (вместо ожидания 10 минут)
  const delays = [30000, 30000, 30000, 60000, 120000];
  if (heartbeatRetryAttempt >= delays.length) return;
  const delayMs = delays[heartbeatRetryAttempt++];
  heartbeatRetryTimer = setTimeout(() => {
    heartbeatRetryTimer = null;
    pushTesterHeartbeat(force);
  }, delayMs);
}

async function pushTesterHeartbeat(force = false, { resetRetry = false } = {}) {
  if (IS_DEV_LOG_RECEIVER) return false;
  if (!force && appConfig.autoSendErrorLogs === false) return false;
  if (resetRetry) {
    heartbeatRetryAttempt = 0;
    if (heartbeatRetryTimer) { clearTimeout(heartbeatRetryTimer); heartbeatRetryTimer = null; }
  }
  try {
    const testerId = getStableTesterId();
    const now = Date.now();
    const connectedBrowsers = [];
    for (const [bid, p] of extPingsByBrowser.entries()) {
      if (p && now - p.at < 60000) connectedBrowsers.push(`${bid}@v${p.version || "?"}`);
    }
    const statusObj = {
      testerId,
      defaultName: getDefaultTesterDisplayName(),
      version: app.getVersion(),
      prevVersion: String(appConfig.versionUpdatedFrom || ""),
      updatedAt: String(appConfig.versionUpdatedAt || new Date().toISOString()),
      lastSeenAt: new Date().toISOString(),
      os: `${os.platform()} ${os.release()} (${os.arch()})`,
      theme: appConfig.theme || "aurora",
      gpuSafeMode: Boolean(appConfig.disableHardwareAcceleration),
      extBrowsers: connectedBrowsers
    };
    let ok = false;
    if (getRelayApiUrl()) {
      const res = await relayFetchJson("/v1/heartbeat", { method: "POST", body: statusObj, timeoutMs: 15000 });
      ok = Boolean(res && res.ok);
    } else {
      const res = await ghWriteJsonFile(`testers/${testerId}/status.json`, statusObj, `status: ${testerId} v${app.getVersion()}`);
      ok = Boolean(res && res.ok);
    }
    if (ok) {
      heartbeatRetryAttempt = 0;
      if (heartbeatRetryTimer) { clearTimeout(heartbeatRetryTimer); heartbeatRetryTimer = null; }
      return true;
    }
    scheduleHeartbeatRetry(force);
    return false;
  } catch (_) {
    scheduleHeartbeatRetry(force);
    return false;
  }
}

async function setTesterChatStatus(testerId, nextStatus) {
  if (!IS_DEV_LOG_RECEIVER) return { ok: false, error: "Доступно только разработчику" };
  const tid = String(testerId || "").trim();
  const status = normalizeChatStatus(nextStatus);
  if (!tid || /[\\/]|\.\./.test(tid)) return { ok: false, error: "Некорректный ID" };
  const remotePath = `testers/${tid}/chat.json`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const cur = await ghReadJsonFile(remotePath);
    const list = cur.exists && Array.isArray(cur.data && cur.data.messages) ? cur.data.messages.slice() : [];
    const payload = {
      testerId: tid,
      secretHash: (cur.data && cur.data.secretHash) || undefined,
      status,
      updatedAt: new Date().toISOString(),
      messages: list
    };
    const wr = await ghWriteJsonFile(remotePath, payload, `chat-status(${status}): ${tid}`, cur.sha || "");
    if (wr.ok) {
      if ((status === "muted" || status === "blocked") && list.length) {
        appConfig.devChatReadIds = appConfig.devChatReadIds || {};
        appConfig.devChatReadIds[tid] = list[list.length - 1].id;
        saveConfig();
      }
      return { ok: true, status, messages: list };
    }
    if (wr.status !== 409) return { ok: false, error: wr.error || "Ошибка обновления статуса" };
  }
  return { ok: false, error: "Конфликт записи, повторите" };
}

async function appendChatMessage(testerId, fromRole, text, attachment = null) {
  const isDev = fromRole === "dev";
  if (isDev && !IS_DEV_LOG_RECEIVER) return { ok: false, error: "Доступно только разработчику" };
  if (!testerId) return { ok: false, error: "Не указан ID чата" };

  if (!isDev) {
    const nowMs = Date.now();
    if (nowMs - lastTesterChatSendAt < CHAT_MIN_SEND_INTERVAL_MS) {
      return { ok: false, error: "Слишком частая отправка — подождите пару секунд." };
    }
    if (getRelayApiUrl()) {
      const r = await relayFetchJson("/v1/chat/send", {
        method: "POST",
        body: {
          testerId,
          text: redactSecrets(String(text || "").trim()),
          attachment: attachment && attachment.base64 && attachment.name ? attachment : null
        },
        timeoutMs: 35000
      });
      if (r && r.ok && r.message && r.message.id) {
        lastTesterChatSendAt = Date.now();
        appConfig.testerChatReadId = r.message.id;
        saveConfig();
      }
      return r || { ok: false, error: "Ошибка отправки" };
    }
  }

  let cleanText = redactSecrets(String(text || "").trim());
  const hasAtt = Boolean(attachment && attachment.base64 && attachment.name);
  if (!cleanText && !hasAtt) return { ok: false, error: "Пустое сообщение" };

  const remotePath = `testers/${testerId}/chat.json`;
  const msgId = `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const cur = await ghReadJsonFile(remotePath);
    const list = cur.exists && Array.isArray(cur.data && cur.data.messages) ? cur.data.messages.slice() : [];
    const chatStatus = normalizeChatStatus(cur.data && cur.data.status);

    if (!isDev) {
      if (chatStatus === "blocked") {
        return { ok: false, chatStatus, error: "Разработчик запретил отправку сообщений в этом чате." };
      }
      const testerMsgCount = list.filter((m) => m && m.from === "tester").length;
      if (chatStatus !== "allowed") {
        if (testerMsgCount >= 1) {
          return {
            ok: false,
            chatStatus,
            error: "Первое сообщение уже отправлено. Дальнейшая переписка откроется, если разработчик одобрит диалог."
          };
        }
        if (hasAtt) {
          return {
            ok: false,
            chatStatus,
            error: "Отправка файлов и медиа доступна только после одобрения диалога разработчиком."
          };
        }
        if (cleanText.length > CHAT_FIRST_MSG_MAX_LEN) {
          return {
            ok: false,
            chatStatus,
            error: `Первое сообщение не может превышать ${CHAT_FIRST_MSG_MAX_LEN} символов.`
          };
        }
      } else {
        cleanText = cleanText.slice(0, CHAT_ALLOWED_MSG_MAX_LEN);
      }
    } else {
      cleanText = cleanText.slice(0, 3500);
    }

    let uploadedAtt = null;
    if (hasAtt && !isDev) {
      const attCount = list.filter((m) => m && m.attachment).length;
      if (attCount >= CHAT_MAX_ATTACHMENTS_PER_USER) {
        return { ok: false, chatStatus, error: `Достигнут лимит вложений в этом чате (${CHAT_MAX_ATTACHMENTS_PER_USER}).` };
      }
      const rawName = path.basename(String(attachment.name || "file")).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "file.bin";
      if (CHAT_BLOCKED_EXT_RE.test(rawName)) {
        return { ok: false, chatStatus, error: "Исполняемые файлы (.exe, .bat, .ps1, .js и др.) запрещены из соображений безопасности." };
      }
      const b64Clean = String(attachment.base64 || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
      const byteSize = Math.floor((b64Clean.length * 3) / 4);
      if (byteSize <= 0 || byteSize > CHAT_MAX_ATTACHMENT_BYTES) {
        return { ok: false, chatStatus, error: "Размер файла превышает лимит 1 МБ." };
      }
      const mime = String(attachment.mime || "application/octet-stream").slice(0, 80);
      const kind = mime.startsWith("image/") ? "image" : (mime.startsWith("video/") ? "video" : "file");
      const dur = Number(attachment.durationSec || 0);
      if (kind === "video" && (!Number.isFinite(dur) || dur <= 0 || dur > CHAT_MAX_VIDEO_SEC + 0.5)) {
        return { ok: false, chatStatus, error: `Видео должно быть не длиннее ${CHAT_MAX_VIDEO_SEC} секунд (и до 1 МБ).` };
      }
      const attRemotePath = `testers/${testerId}/files/${msgId}_${rawName}`;
      const up = await ghWriteBinaryFile(attRemotePath, b64Clean, `chat-file: ${testerId}`);
      if (!up.ok) return { ok: false, chatStatus, error: up.error || "Не удалось загрузить файл" };
      uploadedAtt = {
        name: rawName,
        mime,
        size: byteSize,
        kind,
        durationSec: kind === "video" ? Math.round(dur) : 0,
        remotePath: attRemotePath
      };
    }

    const msg = {
      id: msgId,
      from: isDev ? "dev" : "tester",
      text: cleanText,
      at: new Date().toISOString()
    };
    if (uploadedAtt) msg.attachment = uploadedAtt;

    if (!list.some((x) => x && x.id === msg.id)) list.push(msg);
    const trimmed = list.slice(-150);
    const payload = {
      testerId,
      secretHash: (cur.data && cur.data.secretHash) || undefined,
      status: chatStatus,
      updatedAt: msg.at,
      messages: trimmed
    };
    const wr = await ghWriteJsonFile(remotePath, payload, `chat(${msg.from}): ${testerId}`, cur.sha || "");
    if (wr.ok) {
      if (isDev) {
        appConfig.devChatReadIds = appConfig.devChatReadIds || {};
        appConfig.devChatReadIds[testerId] = msg.id;
        saveConfig();
      } else {
        lastTesterChatSendAt = Date.now();
        appConfig.testerChatReadId = msg.id;
        saveConfig();
      }
      return { ok: true, chatStatus, message: msg, messages: trimmed };
    }
    if (wr.status !== 409) return { ok: false, chatStatus, error: wr.error || "Не удалось отправить сообщение" };
  }
  return { ok: false, error: "Конфликт записи, попробуйте ещё раз" };
}

async function fetchAllTestersOverview(forceRelease = false) {
  const token = getGitHubLogsToken();
  if (!token || !GITHUB_LOGS_REPO) return { ok: false, testers: [], latestRelease: app.getVersion() };
  try {
    const [latestRelease, nickRes] = await Promise.all([
      getLatestPublishedVersion(forceRelease),
      ghReadJsonFile("testers/_nicknames.json")
    ]);
    const remoteNicks = (nickRes.exists && nickRes.data && typeof nickRes.data === "object") ? nickRes.data : {};
    const mergedNicks = { ...(appConfig.testerNicknames || {}), ...remoteNicks };
    appConfig.testerNicknames = mergedNicks;

    const headers = {
      "User-Agent": `VektorAI/${app.getVersion()}`,
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${token}`
    };
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 9000);
    const rTree = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/git/trees/main?recursive=1&t=${Date.now()}`, {
      cache: "no-store",
      headers,
      signal: ctrl.signal
    });
    clearTimeout(tm);
    if (!rTree.ok) return { ok: false, testers: [], latestRelease };
    const treeData = await rTree.json().catch(() => null);
    const items = (treeData && Array.isArray(treeData.tree)) ? treeData.tree : [];

    const byTester = new Map();
    for (const it of items) {
      if (!it || it.type !== "blob") continue;
      const m = String(it.path || "").match(/^testers\/([^/]+)\/(status|chat)\.json$/);
      if (!m) continue;
      const tid = m[1];
      if (!byTester.has(tid)) byTester.set(tid, { testerId: tid, statusSha: "", chatSha: "" });
      if (m[2] === "status") byTester.get(tid).statusSha = it.sha;
      else if (m[2] === "chat") byTester.get(tid).chatSha = it.sha;
    }

    const fetchBlobJson = async (sha) => {
      if (!sha) return null;
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), 9000);
      try {
        const rb = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/git/blobs/${sha}`, {
          cache: "no-store",
          headers,
          signal: c.signal
        });
        clearTimeout(t);
        if (!rb.ok) return null;
        const bj = await rb.json().catch(() => null);
        if (!bj || !bj.content) return null;
        return JSON.parse(Buffer.from(String(bj.content).replace(/\s+/g, ""), "base64").toString("utf8"));
      } catch (_) {
        clearTimeout(t);
        return null;
      }
    };

    const readMap = appConfig.devChatReadIds || {};
    const testers = [];
    let totalUnread = 0;

    for (const entry of byTester.values()) {
      const [st, ch] = await Promise.all([fetchBlobJson(entry.statusSha), fetchBlobJson(entry.chatSha)]);
      const messages = (ch && Array.isArray(ch.messages)) ? ch.messages : [];
      const chatStatus = normalizeChatStatus(ch && ch.status);
      const isMutedOrBlocked = chatStatus === "muted" || chatStatus === "blocked";
      const lastReadId = readMap[entry.testerId] || "";
      let unread = 0;
      let newestTesterMsg = null;
      const lastReadIdx = lastReadId ? messages.findIndex((x) => x && x.id === lastReadId) : -1;
      for (let i = lastReadIdx + 1; i < messages.length; i++) {
        if (messages[i] && messages[i].from === "tester") {
          unread += 1;
          newestTesterMsg = messages[i];
        }
      }
      if (isMutedOrBlocked) unread = 0;
      totalUnread += unread;

      const ver = (st && st.version) || "?";
      const targetLatest = latestRelease || app.getVersion();
      const isUpToDate = ver !== "?" && compareSemver(ver, targetLatest) >= 0;
      const customName = String(mergedNicks[entry.testerId] || "").trim();
      const defaultName = (st && st.defaultName) || entry.testerId;

      testers.push({
        testerId: entry.testerId,
        customName,
        defaultName,
        displayName: customName || defaultName,
        version: ver,
        prevVersion: (st && st.prevVersion) || "",
        updatedAt: (st && st.updatedAt) || "",
        lastSeenAt: (st && st.lastSeenAt) || "",
        os: (st && st.os) || "",
        theme: (st && st.theme) || "",
        gpuSafeMode: Boolean(st && st.gpuSafeMode),
        extBrowsers: (st && Array.isArray(st.extBrowsers)) ? st.extBrowsers : [],
        isUpToDate,
        chatStatus,
        unread,
        messages,
        lastMessage: messages.length ? messages[messages.length - 1] : null
      });

      if (!isMutedOrBlocked && newestTesterMsg && !devNotifiedMsgIds.has(newestTesterMsg.id)) {
        devNotifiedMsgIds.add(newestTesterMsg.id);
        const isWinFocused = testerManagerWin && !testerManagerWin.isDestroyed() && testerManagerWin.isFocused();
        if (!isWinFocused && tray && typeof tray.displayBalloon === "function") {
          try {
            const preview = (newestTesterMsg.text || (newestTesterMsg.attachment ? `📎 ${newestTesterMsg.attachment.name}` : "")).slice(0, 140);
            tray.displayBalloon({
              iconType: "info",
              title: `💬 Сообщение от ${customName || defaultName}`,
              content: preview
            });
          } catch (_) {}
        }
      }
    }

    testers.sort((a, b) => (b.unread - a.unread) || String(b.lastSeenAt || "").localeCompare(String(a.lastSeenAt || "")));
    const prevUnread = devUnreadCountTotal;
    devUnreadCountTotal = totalUnread;
    if (prevUnread !== totalUnread) updateTrayMenu();

    return {
      ok: true,
      latestRelease: latestRelease || app.getVersion(),
      publishedRelease: latestRelease,
      githubReleaseOk: Boolean(latestPublishedReleaseCache && latestPublishedReleaseCache.fromGithub),
      devVersion: app.getVersion(),
      totalUnread,
      testers
    };
  } catch (err) {
    return { ok: false, testers: [], latestRelease: app.getVersion(), error: (err && err.message) || "Ошибка загрузки" };
  }
}

async function loadTesterChatState() {
  const testerId = getStableTesterId();
  if (!IS_DEV_LOG_RECEIVER && getRelayApiUrl()) {
    const r = await relayFetchJson(`/v1/chat?testerId=${encodeURIComponent(testerId)}`, { method: "GET", timeoutMs: 10000 });
    if (!r || !r.ok) return { ok: false, testerId, chatStatus: "pending", messages: [], error: (r && r.error) || "Ошибка загрузки" };
    return {
      ok: true,
      testerId,
      chatStatus: normalizeChatStatus(r.chatStatus),
      messages: Array.isArray(r.messages) ? r.messages : []
    };
  }
  const res = await ghReadJsonFile(`testers/${testerId}/chat.json`);
  const messages = (res.exists && Array.isArray(res.data && res.data.messages)) ? res.data.messages : [];
  const chatStatus = normalizeChatStatus(res.data && res.data.status);
  return { ok: true, testerId, chatStatus, messages };
}

async function pollDevChatForTester() {
  if (IS_DEV_LOG_RECEIVER) return { ok: false, messages: [], chatStatus: "pending" };
  try {
    const loaded = await loadTesterChatState();
    if (!loaded.ok) return { ok: false, messages: [], chatStatus: "pending", error: loaded.error };
    const { testerId, messages, chatStatus } = loaded;
    const lastReadId = appConfig.testerChatReadId || "";
    const lastReadIdx = lastReadId ? messages.findIndex((x) => x && x.id === lastReadId) : -1;
    let unread = 0;
    let newestDevMsg = null;
    for (let i = lastReadIdx + 1; i < messages.length; i++) {
      if (messages[i] && messages[i].from === "dev") {
        unread += 1;
        newestDevMsg = messages[i];
      }
    }
    const prevU = testerUnreadCount;
    testerUnreadCount = unread;
    if (prevU !== unread) updateTrayMenu();

    if (newestDevMsg && !testerNotifiedMsgIds.has(newestDevMsg.id)) {
      testerNotifiedMsgIds.add(newestDevMsg.id);
    }
    if (devChatWin && !devChatWin.isDestroyed()) {
      try { devChatWin.webContents.send("dev-chat-updated", { messages, unread, chatStatus }); } catch (_) {}
    }
    return { ok: true, testerId, chatStatus, messages, unread };
  } catch (err) {
    return { ok: false, messages: [], chatStatus: "pending", error: (err && err.message) || "Ошибка" };
  }
}

function openTesterManagerWindow() {
  if (!IS_DEV_LOG_RECEIVER) return null;
  if (testerManagerWin && !testerManagerWin.isDestroyed()) {
    bringWindowAboveEverything(testerManagerWin, true);
    return testerManagerWin;
  }
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  const w = Math.min(920, wa.width - 40);
  const h = Math.min(640, wa.height - 48);
  testerManagerWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    title: "Менеджер тестеров и чат",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: false,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  stripNativeWindowFrame(testerManagerWin);
  testerManagerWin.loadFile(path.join(__dirname, "ui", "tester-manager.html"));
  testerManagerWin.webContents.once("did-finish-load", () => {
    if (testerManagerWin && !testerManagerWin.isDestroyed()) {
      testerManagerWin.webContents.send("init-payload", {
        theme: appConfig.theme || "aurora",
        squareFrames: Boolean(appConfig.squareFrames),
        appVersion: app.getVersion()
      });
      bringWindowAboveEverything(testerManagerWin, false);
    }
  });
  testerManagerWin.on("closed", () => {
    testerManagerWin = null;
  });
  return testerManagerWin;
}

function openDevChatWindow() {
  if (devChatWin && !devChatWin.isDestroyed()) {
    bringWindowAboveEverything(devChatWin, true);
    return devChatWin;
  }
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  const w = 460;
  const h = Math.min(560, wa.height - 48);
  devChatWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    title: "Чат с разработчиком",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: false,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  stripNativeWindowFrame(devChatWin);
  devChatWin.loadFile(path.join(__dirname, "ui", "dev-chat.html"));
  devChatWin.webContents.once("did-finish-load", () => {
    if (devChatWin && !devChatWin.isDestroyed()) {
      devChatWin.webContents.send("init-payload", {
        theme: appConfig.theme || "aurora",
        squareFrames: Boolean(appConfig.squareFrames),
        appVersion: app.getVersion(),
        testerId: getStableTesterId()
      });
      bringWindowAboveEverything(devChatWin, false);
    }
  });
  devChatWin.on("closed", () => {
    devChatWin = null;
  });
  return devChatWin;
}

// ==================== МОНИТОРИНГ ЦЕН ROUTERAI ====================
let priceMonitorWin = null;
let priceMonitorChecking = false;
let priceMonitorStateCache = null;

const DEV_PRICE_TRACKED_MODELS = [
  { id: DEFAULT_DEEPSEEK_MODEL, label: "DeepSeek V4.1 Flash 1017 (по умолчанию)" },
  { id: "deepseek/deepseek-v4.1-flash-1017:tee", label: "DeepSeek V4.1 Flash 1017 (TEE)" },
  { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash (алиас)" },
  { id: "google/gemini-3.1-flash-lite", label: "Голосовой ввод (Gemini 3.1 Flash Lite)" },
  { id: "deepseek/deepseek-v4-flash", label: "Резервная DeepSeek V4 Flash" }
];

function getPrimaryMonitoredModelId() {
  const ag = String((appConfig && appConfig.agentModel) || "").trim();
  if (ag.startsWith("routerai:")) {
    const slug = ag.slice("routerai:".length).trim();
    if (slug) return slug;
  }
  const m = String((appConfig && appConfig.deepseekModel) || "").trim();
  return m || DEFAULT_DEEPSEEK_MODEL;
}

function syncPriceMonitorOnModelChange() {
  try {
    const st = loadDevPriceMonitorState();
    const nextPrimary = getPrimaryMonitoredModelId();
    if (st.primaryModelId !== nextPrimary) {
      st.primaryModelId = nextPrimary;
      // Если новой модели ещё нет в current, но она уже есть в списке альтернатив или всех DeepSeek — сразу подставим цену для мгновенного UI
      if (!st.current) st.current = {};
      if (!st.current[nextPrimary]) {
        const pool = [
          ...(Array.isArray(st.cheaperSmartAlternatives) ? st.cheaperSmartAlternatives : []),
          ...(Array.isArray(st.bestSmartBackup) ? st.bestSmartBackup : []),
          ...(Array.isArray(st.allDeepSeekModels) ? st.allDeepSeekModels : [])
        ];
        const hit = pool.find((x) => x && x.id === nextPrimary);
        if (hit && typeof hit.inRub === "number" && typeof hit.outRub === "number") {
          st.current[nextPrimary] = {
            available: true,
            name: hit.name || nextPrimary,
            inRub: hit.inRub,
            outRub: hit.outRub,
            cacheRub: typeof hit.cacheRub === "number" ? hit.cacheRub : null,
            tags: Array.isArray(hit.tags) ? hit.tags : []
          };
        }
      }
      saveDevPriceMonitorState(st);
      notifyPriceMonitorWindow();
      if (priceMonitorWin && !priceMonitorWin.isDestroyed()) {
        checkRouterAiPrices({ manual: false }).catch(() => {});
      }
    }
  } catch (_) {}
}

function getTrackedPriceModels() {
  const primaryId = getPrimaryMonitoredModelId();
  const list = [{ id: primaryId, label: "★ Текущая модель (F2 / F8 / Агент)" }];
  for (const item of DEV_PRICE_TRACKED_MODELS) {
    if (item.id !== primaryId) list.push(item);
  }
  return list;
}

function getDevPriceMonitorPath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "dev-price-monitor.json");
}

function loadDevPriceMonitorState() {
  if (priceMonitorStateCache) return priceMonitorStateCache;
  const primaryId = getPrimaryMonitoredModelId();
  const fallback = {
    primaryModelId: primaryId,
    alertThresholdPct: 15,
    hasUnreadAlert: false,
    lastCheckedAt: "",
    lastError: "",
    catalogTotal: 0,
    baseline: {},
    current: {},
    knownDeepSeekIds: [],
    newlyDiscovered: [],
    allDeepSeekModels: [],
    history: [],
    events: [],
    lastAlertedPriceKey: ""
  };
  try {
    const p = getDevPriceMonitorPath();
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
      if (parsed && typeof parsed === "object") {
        priceMonitorStateCache = { ...fallback, ...parsed, primaryModelId: primaryId };
        return priceMonitorStateCache;
      }
    }
  } catch (_) {}
  priceMonitorStateCache = fallback;
  return priceMonitorStateCache;
}

function saveDevPriceMonitorState(st) {
  try {
    const p = getDevPriceMonitorPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.promises.writeFile(p, JSON.stringify(st, null, 2), "utf8").catch(() => {});
  } catch (_) {}
}

function pushDevPriceEvent(st, level, text) {
  st.events = Array.isArray(st.events) ? st.events : [];
  st.events.push({ at: new Date().toISOString(), level, text });
  if (st.events.length > 60) st.events = st.events.slice(-60);
}

function getDevPricePayload() {
  const st = loadDevPriceMonitorState();
  const primaryId = getPrimaryMonitoredModelId();
  st.primaryModelId = primaryId;
  return {
    ...st,
    primaryModelId: primaryId,
    trackedList: getTrackedPriceModels(),
    favoriteModels: getFavoriteModelsList(),
    isDevReceiver: IS_DEV_LOG_RECEIVER
  };
}

function notifyPriceMonitorWindow() {
  if (priceMonitorWin && !priceMonitorWin.isDestroyed()) {
    try { priceMonitorWin.webContents.send("price-monitor-updated", getDevPricePayload()); } catch (_) {}
  }
}

function toRubPerMillion(raw) {
  const n = Number(raw);
  return (Number.isFinite(n) && n >= 0) ? Math.round(n * 1_000_000 * 10000) / 10000 : null;
}

function extractRouterModelCapabilityTags(m) {
  const tags = [];
  const add = (t) => { if (t && !tags.includes(t)) tags.push(t); };
  const id = String((m && m.id) || "").toLowerCase();
  const name = String((m && m.name) || "").toLowerCase();
  const arch = (m && m.architecture) || {};
  const inMods = Array.isArray(arch.input_modalities) ? arch.input_modalities.map((x) => String(x).toLowerCase()) : [];
  const modStr = String(arch.modality || "").toLowerCase();
  const params = Array.isArray(m && m.supported_parameters) ? m.supported_parameters.map((x) => String(x).toLowerCase()) : [];
  const ctx = Number(m && m.context_length) || 0;

  if (inMods.includes("image") || /\bimage\b|vision|\bvl\b/.test(modStr + " " + id)) add("👁 Зрение");
  if (inMods.includes("audio") || /\baudio\b/.test(modStr)) add("🎙 Аудио");
  if (inMods.includes("video") || /\bvideo\b/.test(modStr)) add("🎬 Видео");
  if (params.includes("tools") || params.includes("tool_choice")) add("🛠 Агент / ПК");
  if (params.includes("reasoning") || params.includes("include_reasoning") || /\br1\b|qwq|o3|o4|reason|think/.test(id + " " + name)) {
    add("🧠 Рассуждения");
  }
  if (/coder|codestral|devstral|deepseek-v[345]|deepseek-chat|qwen-?3|qwen-?2\.5|claude-(sonnet|opus|4|5)|gpt-(4\.1|4o|5)|glm-[45]|kimi-k2/.test(id)) {
    add("💻 Код");
  }
  if (/flash|mini|haiku|fast|lite/.test(id)) add("⚡ Быстрая");
  if (ctx >= 1_000_000) add("📄 1M контекст");
  else if (ctx >= 200_000) add(`📄 ${Math.round(ctx / 1000)}K контекст`);
  else if (ctx >= 120_000) add("📄 128K контекст");

  if (!tags.length) add("💬 Текст и чат");
  return tags.slice(0, 5);
}

function findSmartCheaperAlternatives(list, primaryId, primaryPricing) {
  const pIn = primaryPricing && primaryPricing.available && typeof primaryPricing.inRub === "number" ? primaryPricing.inRub : null;
  const pOut = primaryPricing && primaryPricing.available && typeof primaryPricing.outRub === "number" ? primaryPricing.outRub : null;
  const primaryAvg = (pIn != null && pOut != null) ? (pIn * 1500 + pOut * 600) / 1_000_000 : null;

  const scoreSmartModel = (id, ctx) => {
    const s = String(id || "").toLowerCase();
    if (/decisions?\b|embedding|whisper|\btts\b|moderation|transcribe|speechify|-image-|audio|guard|safeguard|rerank|:free\b/i.test(s)) return null;
    if (/(?:^|[-_/])(1b|2b|3b|4b|7b|8b|tiny|nano)(?:[-_/]|$)/i.test(s)) return null;
    if (ctx > 0 && ctx < 32000) return null;

    if (/deepseek\/deepseek-v[45]|deepseek\/deepseek-r1/i.test(s)) return { score: 94, reason: "Топ-уровень DeepSeek" };
    if (/deepseek\/deepseek-v3|deepseek\/deepseek-chat/i.test(s)) return { score: 89, reason: "Проверенный DeepSeek" };
    if (/google\/gemini-([345](\.\d)?|2\.5)-(pro|flash|neon|hydrogen|carbon|argon)(?!.*image)/i.test(s)) return { score: 91, reason: "Быстрый и умный Google" };
    if (/qwen\/qwen-?[345]|qwen\/qwq|qwen\/qwen-?2\.5-(72b|coder-32b)|qwen\/qwen-max|qwen\/qwen-plus/i.test(s)) return { score: 88, reason: "Сильный код и логика (Qwen)" };
    if (/anthropic\/claude-(sonnet|haiku|opus|fable|[456])/i.test(s)) return { score: 92, reason: "Высокий класс Anthropic" };
    if (/openai\/(gpt-[567]|gpt-4\.1|gpt-4o|o3-mini|o4-mini)/i.test(s)) return { score: 90, reason: "Универсальный OpenAI" };
    if (/z-ai\/glm-[456]|moonshotai\/kimi-k2|minimax\/minimax|mistralai\/mistral-(large|medium)|meta-llama\/llama-[45]|x-ai\/grok-[345]/i.test(s)) {
      return { score: 84, reason: "Сильный альтернативный ИИ" };
    }
    return null;
  };

  const candidates = [];
  for (const m of list) {
    if (!m || !m.id || m.id === primaryId) continue;
    const arch = m.architecture || {};
    const outMods = Array.isArray(arch.output_modalities) ? arch.output_modalities.map((x) => String(x).toLowerCase()) : [];
    const modStr = String(arch.modality || "").toLowerCase();
    if (outMods.length > 0 && !outMods.includes("text")) continue;
    if (modStr && modStr.includes("->") && !modStr.split("->")[1].includes("text")) continue;

    const inRub = toRubPerMillion(m.pricing && m.pricing.prompt);
    const outRub = toRubPerMillion(m.pricing && m.pricing.completion);
    if (inRub == null || outRub == null || outRub <= 0) continue;

    const ctx = Number(m.context_length) || 0;
    const quality = scoreSmartModel(m.id, ctx);
    if (!quality) continue;

    const avgRub = (inRub * 1500 + outRub * 600) / 1_000_000;
    const savePct = (primaryAvg && primaryAvg > 0) ? Math.round(((primaryAvg - avgRub) / primaryAvg) * 100) : null;
    candidates.push({
      id: m.id,
      name: String(m.name || m.id).replace(/^[A-Za-z0-9.\s-]+:\s*/, "").trim() || m.id,
      inRub,
      outRub,
      cacheRub: toRubPerMillion(m.pricing && m.pricing.input_cache_read),
      avgRub,
      savePct,
      smartScore: quality.score,
      reason: quality.reason,
      tags: extractRouterModelCapabilityTags(m),
      contextLength: ctx
    });
  }

  candidates.sort((a, b) => a.avgRub - b.avgRub || b.smartScore - a.smartScore);
  const cheaper = (primaryAvg != null)
    ? candidates.filter((c) => c.avgRub < primaryAvg * 0.98).slice(0, 6)
    : candidates.slice(0, 6);
  const backup = candidates.slice(0, 6);
  return { cheaper, backup };
}

async function checkRouterAiPrices({ manual = false } = {}) {
  const st = loadDevPriceMonitorState();
  const primaryId = getPrimaryMonitoredModelId();
  const trackedModels = getTrackedPriceModels();
  st.primaryModelId = primaryId;
  if (priceMonitorChecking) return getDevPricePayload();
  priceMonitorChecking = true;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const resp = await fetch("https://routerai.ru/api/v1/models", {
      headers: { "User-Agent": `VektorAI/${app.getVersion()}` },
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const json = await resp.json();
    const list = Array.isArray(json && json.data) ? json.data : (Array.isArray(json) ? json : []);
    if (!list.length) throw new Error("Пустой ответ каталога");

    const byId = new Map();
    for (const m of list) {
      if (m && m.id) byId.set(String(m.id), m);
    }

    const nowIso = new Date().toISOString();
    st.lastCheckedAt = nowIso;
    st.lastError = "";
    st.catalogTotal = list.length;
    st.catalogChatTotal = list.filter((m) => {
      if (!m || !m.id) return false;
      const id = String(m.id);
      const pr = m.pricing || {};
      const pOut = Number(pr.completion) || 0;
      const arch = m.architecture || {};
      const outMods = Array.isArray(arch.output_modalities) ? arch.output_modalities.map((x) => String(x).toLowerCase()) : [];
      const modStr = String(arch.modality || "").toLowerCase();
      if (outMods.length > 0 && !outMods.includes("text")) return false;
      if (modStr && modStr.includes("->") && !modStr.split("->")[1].includes("text")) return false;
      if (pOut <= 0 && !/:free\b/i.test(id)) return false;
      if (/decisions?\b|embedding|whisper|tts|moderation|transcribe|speechify|-image-/i.test(id)) return false;
      return true;
    }).length;

    const nextCurrent = {};
    for (const item of trackedModels) {
      const m = byId.get(item.id);
      if (!m) {
        nextCurrent[item.id] = { available: false, inRub: null, outRub: null, cacheRub: null };
      } else {
        const pr = m.pricing || {};
        nextCurrent[item.id] = {
          available: true,
          name: m.name || item.id,
          inRub: toRubPerMillion(pr.prompt),
          outRub: toRubPerMillion(pr.completion),
          cacheRub: toRubPerMillion(pr.input_cache_read),
          tags: extractRouterModelCapabilityTags(m)
        };
      }
    }
    st.current = nextCurrent;

    // Если базовой цены ещё нет — фиксируем текущую
    const isFirstBaseline = !st.baseline || !st.baseline[primaryId];
    st.baseline = st.baseline || {};
    for (const item of trackedModels) {
      const c = nextCurrent[item.id];
      if (!st.baseline[item.id] && c && c.available) {
        st.baseline[item.id] = { inRub: c.inRub, outRub: c.outRub, cacheRub: c.cacheRub, setAt: nowIso };
      }
    }
    if (isFirstBaseline && nextCurrent[primaryId] && nextCurrent[primaryId].available) {
      const p0 = nextCurrent[primaryId];
      pushDevPriceEvent(st, "info", `Зафиксирована база: ${primaryId} — ${p0.inRub.toFixed(2)} / ${p0.outRub.toFixed(2)} ₽ за 1M токенов.`);
    }

    // Все DeepSeek V4 / V5 в каталоге RouterAI + поиск новинок
    const allDs = list
      .filter((m) => m && typeof m.id === "string" && /deepseek\/deepseek-v[4-9]/i.test(m.id))
      .map((m) => ({
        id: m.id,
        name: m.name || m.id,
        inRub: toRubPerMillion(m.pricing && m.pricing.prompt),
        outRub: toRubPerMillion(m.pricing && m.pricing.completion)
      }))
      .sort((a, b) => (a.outRub ?? 999999) - (b.outRub ?? 999999));
    st.allDeepSeekModels = allDs;

    const prevKnown = new Set(Array.isArray(st.knownDeepSeekIds) ? st.knownDeepSeekIds : []);
    const newFlash = [];
    if (prevKnown.size > 0) {
      for (const m of allDs) {
        if (!prevKnown.has(m.id)) {
          newFlash.push(m);
        }
      }
    }
    st.knownDeepSeekIds = allDs.map((m) => m.id);
    if (newFlash.length > 0) {
      st.newlyDiscovered = Array.from(new Set([...(st.newlyDiscovered || []), ...newFlash.map((m) => m.id)])).slice(-20);
      const summary = newFlash.map((m) => `${m.id} (${m.inRub != null ? m.inRub.toFixed(2) : "?"}/${m.outRub != null ? m.outRub.toFixed(2) : "?"} ₽)`).join(", ");
      pushDevPriceEvent(st, "info", `В RouterAI появились новые DeepSeek: ${summary}`);
      if (IS_DEV_LOG_RECEIVER) {
        st.hasUnreadAlert = true;
        if (tray && typeof tray.displayBalloon === "function") {
          tray.displayBalloon({
            iconType: "info",
            title: "📊 RouterAI — новая модель DeepSeek",
            content: summary
          });
        }
      }
    }

    // История замеров основной модели (пишем, если прошло >= 25 мин или изменилась цена)
    const prim = nextCurrent[primaryId];
    if (prim && prim.available) {
      st.history = Array.isArray(st.history) ? st.history : [];
      const lastPt = st.history[st.history.length - 1];
      const changed = !lastPt || Math.abs((lastPt.inRub || 0) - prim.inRub) >= 0.01 || Math.abs((lastPt.outRub || 0) - prim.outRub) >= 0.01;
      const oldEnough = !lastPt || (Date.now() - Date.parse(lastPt.at || 0)) >= 25 * 60 * 1000;
      if (changed || oldEnough) {
        st.history.push({ at: nowIso, inRub: prim.inRub, outRub: prim.outRub });
        if (st.history.length > 160) st.history = st.history.slice(-160);
      }
    }

    // Подбор умных дешёвых аналогов на случай подорожания или пропажи основной модели
    const alts = findSmartCheaperAlternatives(list, primaryId, nextCurrent[primaryId]);
    st.cheaperSmartAlternatives = alts.cheaper;
    st.bestSmartBackup = alts.backup;
    const topRec = (alts.cheaper && alts.cheaper[0]) || (alts.backup && alts.backup[0]) || null;
    const recNote = topRec
      ? ` 💡 Аналог: ${topRec.name} (${topRec.inRub.toFixed(2)}/${topRec.outRub.toFixed(2)} ₽${topRec.savePct > 0 ? `, −${topRec.savePct}%` : ""}).`
      : "";

    // Проверка алертов по основной модели
    const basePrim = st.baseline[primaryId];
    const thr = Number(st.alertThresholdPct) || 15;
    if (prim && !prim.available) {
      const alertKey = `missing:${primaryId}`;
      if (st.lastAlertedPriceKey !== alertKey) {
        st.lastAlertedPriceKey = alertKey;
        pushDevPriceEvent(st, "bad", `ВНИМАНИЕ: текущая модель ${primaryId} пропала из каталога RouterAI!${recNote}`);
        if (IS_DEV_LOG_RECEIVER) {
          st.hasUnreadAlert = true;
          if (tray && typeof tray.displayBalloon === "function") {
            tray.displayBalloon({
              iconType: "warning",
              title: "⚠️ Модель пропала из RouterAI!",
              content: `Модель ${primaryId} не найдена в каталоге.${recNote || " Откройте «Цены RouterAI»."}`
            });
          }
        }
      }
    } else if (prim && prim.available && basePrim && basePrim.inRub > 0 && basePrim.outRub > 0) {
      const dIn = ((prim.inRub - basePrim.inRub) / basePrim.inRub) * 100;
      const dOut = ((prim.outRub - basePrim.outRub) / basePrim.outRub) * 100;
      const maxJump = Math.max(dIn, dOut);
      if (maxJump >= thr) {
        const alertKey = `up:${prim.inRub.toFixed(2)}:${prim.outRub.toFixed(2)}`;
        if (st.lastAlertedPriceKey !== alertKey) {
          st.lastAlertedPriceKey = alertKey;
          const msg = `${prim.name || primaryId} подорожала на +${maxJump.toFixed(1)}%! Сейчас: ${prim.inRub.toFixed(2)} / ${prim.outRub.toFixed(2)} ₽ за 1M (база ${basePrim.inRub.toFixed(2)} / ${basePrim.outRub.toFixed(2)} ₽).${recNote}`;
          pushDevPriceEvent(st, "warn", msg);
          if (IS_DEV_LOG_RECEIVER) {
            st.hasUnreadAlert = true;
            if (tray && typeof tray.displayBalloon === "function") {
              tray.displayBalloon({
                iconType: "warning",
                title: `📈 Подорожание модели (+${maxJump.toFixed(0)}%)`,
                content: msg
              });
            }
          }
        }
      } else if (st.lastAlertedPriceKey && st.lastAlertedPriceKey.startsWith("up:") && maxJump < thr * 0.6) {
        st.lastAlertedPriceKey = "";
        pushDevPriceEvent(st, "info", `Цена ${prim.name || primaryId} вернулась к норме: ${prim.inRub.toFixed(2)} / ${prim.outRub.toFixed(2)} ₽.`);
      }
    }

    saveDevPriceMonitorState(st);
    updateTrayMenu();
    notifyPriceMonitorWindow();
    return getDevPricePayload();
  } catch (err) {
    st.lastError = (err && err.message) || "Ошибка сети";
    if (manual) {
      pushDevPriceEvent(st, "warn", `Не удалось обновить каталог RouterAI: ${st.lastError}`);
      saveDevPriceMonitorState(st);
    }
    notifyPriceMonitorWindow();
    return getDevPricePayload();
  } finally {
    priceMonitorChecking = false;
  }
}

function openPriceMonitorWindow() {
  const st = loadDevPriceMonitorState();
  if (st.hasUnreadAlert) {
    st.hasUnreadAlert = false;
    saveDevPriceMonitorState(st);
    updateTrayMenu();
  }
  if (priceMonitorWin && !priceMonitorWin.isDestroyed()) {
    bringWindowAboveEverything(priceMonitorWin, true);
    checkRouterAiPrices({ manual: false });
    return priceMonitorWin;
  }
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  const w = Math.min(880, wa.width - 40);
  const h = Math.min(680, wa.height - 48);
  priceMonitorWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: false,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  stripNativeWindowFrame(priceMonitorWin);
  priceMonitorWin.loadFile(path.join(__dirname, "ui", "price-monitor.html"));
  priceMonitorWin.webContents.once("did-finish-load", () => {
    if (priceMonitorWin && !priceMonitorWin.isDestroyed()) {
      priceMonitorWin.webContents.send("init-payload", {
        theme: appConfig.theme || "aurora",
        squareFrames: Boolean(appConfig.squareFrames),
        appVersion: app.getVersion(),
        isDevReceiver: IS_DEV_LOG_RECEIVER
      });
      bringWindowAboveEverything(priceMonitorWin, false);
      checkRouterAiPrices({ manual: false });
    }
  });
  priceMonitorWin.on("closed", () => {
    priceMonitorWin = null;
  });
  return priceMonitorWin;
}

// ==================== АВТО-ОБНОВЛЕНИЕ ИЗ GITHUB RELEASES ====================
let updateWin = null;
let latestAvailableUpdate = null;
let updateCheckRunning = false;
let updateDownloadRunning = false;
let lastDownloadedUpdatePath = "";
let updateDismissedVersion = "";

function compareSemver(a, b) {
  const pa = String(a || "0").replace(/^v/i, "").split(".").map((x) => parseInt(x, 10) || 0);
  const pb = String(b || "0").replace(/^v/i, "").split(".").map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function openUpdateWindow(info) {
  const data = info || latestAvailableUpdate;
  if (!data) return null;
  if (updateWin && !updateWin.isDestroyed()) {
    bringWindowAboveEverything(updateWin, true);
    return updateWin;
  }
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  const w = 540;
  const h = Math.min(580, Math.max(460, wa.height - 48));
  updateWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  updateWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(updateWin);
  updateWin.loadFile(path.join(__dirname, "ui", "update-available.html"));
  updateWin.webContents.once("did-finish-load", () => {
    if (updateWin && !updateWin.isDestroyed()) {
      updateWin.webContents.send("init-payload", {
        ...data,
        currentVersion: app.getVersion(),
        theme: appConfig.theme || "aurora"
      });
      bringWindowAboveEverything(updateWin, true);
    }
  });
  updateWin.on("closed", () => {
    updateDismissedVersion = data.version || "";
    updateWin = null;
  });
  return updateWin;
}

function sameMajorMinor(a, b) {
  const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  return pa[0] === pb[0] && pa[1] === pb[1];
}

let silentHotfixStagedVersion = "";
let silentHotfixDownloading = false;

async function downloadAndStageSilentHotfix(remoteVer, downloadUrl) {
  if (!downloadUrl || silentHotfixDownloading) return { ok: false };
  if (silentHotfixStagedVersion === remoteVer) return { ok: true, alreadyStaged: true };
  silentHotfixDownloading = true;
  const hotfixRoot = path.join(app.getPath("userData"), "hotfix");
  const stagingDir = path.join(hotfixRoot, "staging");
  const tmpDir = path.join(hotfixRoot, `tmp_${Date.now()}`);
  const zipPath = path.join(hotfixRoot, `patch_${remoteVer}.zip`);
  try {
    // Проверяем, не подготовлена ли уже эта версия в staging
    try {
      const existingSt = JSON.parse(fs.readFileSync(path.join(stagingDir, "manifest.json"), "utf8").replace(/^\uFEFF/, ""));
      if (existingSt && existingSt.version === remoteVer && fs.existsSync(path.join(stagingDir, "main.js"))) {
        silentHotfixStagedVersion = remoteVer;
        return { ok: true, alreadyStaged: true };
      }
    } catch (_) {}

    fs.mkdirSync(hotfixRoot, { recursive: true });
    const hotfixUrls = [];
    if (RU_MIRROR_BASE_URL) {
      hotfixUrls.push({
        label: "ru-mirror",
        url: `${RU_MIRROR_BASE_URL.replace(/\/+$/, "")}/vektor-hotfix-v${remoteVer}.zip`,
        timeoutMs: 15000
      });
    }
    hotfixUrls.push({ label: "github", url: downloadUrl, timeoutMs: 35000 });

    let buf = null;
    let lastHfErr = null;
    for (const src of hotfixUrls) {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), src.timeoutMs);
      try {
        const resp = await fetch(src.url, {
          headers: { "User-Agent": `VektorAI/${app.getVersion()}` },
          redirect: "follow",
          signal: ctrl.signal
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const arrBuf = await resp.arrayBuffer();
        const candidate = Buffer.from(arrBuf);
        if (candidate.length < 4096 || candidate[0] !== 0x50 || candidate[1] !== 0x4b) {
          throw new Error("Invalid hotfix ZIP header");
        }
        buf = candidate;
        break;
      } catch (e) {
        lastHfErr = e;
      } finally {
        clearTimeout(tm);
      }
    }
    if (!buf) {
      throw lastHfErr || new Error("Hotfix download failed");
    }
    fs.writeFileSync(zipPath, buf);

    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });

    const escPs = (s) => String(s).replace(/'/g, "''");
    await new Promise((resolve, reject) => {
      execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${escPs(zipPath)}', '${escPs(tmpDir)}')`
        ],
        { windowsHide: true, timeout: 30000 },
        (err) => (err ? reject(err) : resolve())
      );
    });

    const manifestPath = path.join(tmpDir, "manifest.json");
    const mainPath = path.join(tmpDir, "main.js");
    const preloadPath = path.join(tmpDir, "preload.js");
    if (!fs.existsSync(manifestPath) || !fs.existsSync(mainPath) || !fs.existsSync(preloadPath)) {
      throw new Error("Incomplete hotfix archive");
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!manifest || String(manifest.version || "").trim() !== remoteVer) {
      throw new Error("Hotfix version mismatch");
    }

    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.renameSync(tmpDir, stagingDir);
    silentHotfixStagedVersion = remoteVer;
    addBreadcrumb("hotfix:staged", `v${remoteVer} (${Math.round(buf.length / 1024)} KB)`);

    // Если в хотфиксе обновилось браузерное расширение — сразу синхронизируем его локально
    const stagedExt = path.join(stagingDir, "bundled-extension");
    if (fs.existsSync(path.join(stagedExt, "manifest.json"))) {
      try {
        const destExt = getInstalledExtensionDir();
        const srcMeta = readExtMeta(stagedExt);
        const dstMeta = readExtMeta(destExt);
        if (srcMeta.buildId && srcMeta.buildId !== dstMeta.buildId) {
          fs.mkdirSync(destExt, { recursive: true });
          const copyRec = (from, to) => {
            for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
              const s = path.join(from, ent.name);
              const d = path.join(to, ent.name);
              if (ent.isDirectory()) { fs.mkdirSync(d, { recursive: true }); copyRec(s, d); }
              else fs.copyFileSync(s, d);
            }
          };
          copyRec(stagedExt, destExt);
          dispatchBridgeCommand("*", "reload", { nonce: ++extReloadNonce });
        }
      } catch (_) {}
    }

    return { ok: true, version: remoteVer, sizeKb: Math.round(buf.length / 1024) };
  } catch (err) {
    addBreadcrumb("hotfix:error", err && err.message ? err.message : String(err));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: err && err.message ? err.message : String(err) };
  } finally {
    try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (_) {}
    silentHotfixDownloading = false;
  }
}

async function checkForAppUpdates({ manual = false } = {}) {
  if (IS_DEV_LOG_RECEIVER && !manual) {
    return { ok: true, hasUpdate: false, currentVersion: app.getVersion() };
  }
  if (updateCheckRunning || !GITHUB_RELEASES_REPO) {
    return { ok: false, hasUpdate: Boolean(latestAvailableUpdate), update: latestAvailableUpdate };
  }
  updateCheckRunning = true;
  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 8000);
    const resp = await fetch(`https://api.github.com/repos/${GITHUB_RELEASES_REPO}/releases/latest`, {
      headers: {
        "User-Agent": `VektorAI/${app.getVersion()}`,
        "Accept": "application/vnd.github+json"
      },
      signal: ctrl.signal
    });
    clearTimeout(tm);

    if (resp.status === 404) {
      return { ok: true, hasUpdate: false, currentVersion: app.getVersion(), message: "Релизы пока не опубликованы — у вас актуальная версия." };
    }
    if (!resp.ok) {
      return { ok: false, hasUpdate: false, error: `GitHub ответил ${resp.status}` };
    }

    const rel = await resp.json().catch(() => null);
    if (!rel || !rel.tag_name) return { ok: false, hasUpdate: false };

    const remoteVer = String(rel.tag_name).replace(/^v/i, "").trim();
    const curVer = app.getVersion();
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const exeAsset = assets.find((a) => a && /\.exe$/i.test(String(a.name || ""))) || null;
    const hotfixAsset = assets.find((a) => a && /^vektor-hotfix\.zip$/i.test(String(a.name || ""))) || null;

    if (compareSemver(remoteVer, curVer) > 0) {
      // Тихий нативный хотфикс для минорных патчей той же ветки (например 3.1.3 -> 3.1.4):
      // качаем ~350 КБ полностью незаметно без уведомлений и без установщика!
      const baseVer = global.__VEKTOR_BASE_VERSION || curVer;
      // В дев-сборке разработчика публичный хотфикс не ставим поверх себя (чтобы не сбросить режим разработчика)
      if (!IS_DEV_LOG_RECEIVER && app.isPackaged && hotfixAsset && hotfixAsset.browser_download_url && sameMajorMinor(remoteVer, baseVer)) {
        const hfRes = await downloadAndStageSilentHotfix(remoteVer, hotfixAsset.browser_download_url);
        if (hfRes && hfRes.ok) {
          latestAvailableUpdate = null;
          updateTrayMenu();
          if (manual && tray && typeof tray.displayBalloon === "function") {
            tray.displayBalloon({
              iconType: "info",
              title: `✓ Установлен быстрый фикс v${remoteVer}`,
              content: "Исправления уже загружены в фоне и применятся автоматически при следующем запуске."
            });
          }
          return {
            ok: true,
            hasUpdate: false,
            silentHotfix: true,
            currentVersion: curVer,
            stagedVersion: remoteVer,
            message: `Быстрый фикс v${remoteVer} уже загружен в фоне и применится при следующем запуске.`
          };
        }
      }

      latestAvailableUpdate = {
        version: remoteVer,
        tag: rel.tag_name,
        notes: String(rel.body || "").trim(),
        htmlUrl: rel.html_url || `https://github.com/${GITHUB_RELEASES_REPO}/releases/latest`,
        downloadUrl: exeAsset ? exeAsset.browser_download_url : "",
        assetName: exeAsset ? exeAsset.name : "Vektor-AI-Setup.exe",
        assetSize: exeAsset ? Number(exeAsset.size || 0) : 0
      };
      updateTrayMenu();
      if (manual) {
        openUpdateWindow(latestAvailableUpdate);
      } else if (updateDismissedVersion !== remoteVer) {
        updateDismissedVersion = remoteVer;
        if (Notification.isSupported()) {
          try {
            const n = new Notification({
              title: `🚀 Доступно обновление Vektor AI v${remoteVer}`,
              body: "Нажмите здесь или выберите «Обновить приложение» в меню трея.",
              icon: getAssetPath("icon.png")
            });
            n.on("click", () => openUpdateWindow(latestAvailableUpdate));
            n.show();
          } catch (_) {}
        } else if (tray && typeof tray.displayBalloon === "function") {
          tray.displayBalloon({
            iconType: "info",
            title: `🚀 Доступно обновление Vektor AI v${remoteVer}`,
            content: "Выберите «Обновить приложение» в меню трея (ПКМ по иконке)."
          });
        }
      }
      return { ok: true, hasUpdate: true, update: latestAvailableUpdate, currentVersion: curVer };
    }

    latestAvailableUpdate = null;
    updateTrayMenu();
    if (manual && tray && typeof tray.displayBalloon === "function") {
      tray.displayBalloon({
        iconType: "info",
        title: `Vektor AI v${curVer}`,
        content: "У вас установлена самая свежая версия."
      });
    }
    return { ok: true, hasUpdate: false, currentVersion: curVer, message: `У вас самая свежая версия v${curVer}.` };
  } catch (err) {
    return { ok: false, hasUpdate: false, error: (err && err.message) || "Не удалось проверить обновления" };
  } finally {
    updateCheckRunning = false;
  }
}

async function downloadUpdateFileFast(sources, partExe, expectedSize, sendProg) {
  const ua = `VektorAI/${app.getVersion()}`;
  const CONCURRENCY = 6;
  const CHUNK_SIZE = 4 * 1024 * 1024; // 4 МБ на чанк (~27 чанков на 108 МБ)

  const makeSpeedTracker = (totalBytes, label, threads) => {
    const samples = [];
    let lastEmit = 0;
    return (downloadedBytes, force = false) => {
      const now = Date.now();
      samples.push({ t: now, b: downloadedBytes });
      while (samples.length > 2 && now - samples[0].t > 2600) samples.shift();
      if (!force && now - lastEmit < 160) return;
      lastEmit = now;
      let speedBps = 0;
      if (samples.length >= 2) {
        const dt = (samples[samples.length - 1].t - samples[0].t) / 1000;
        const db = samples[samples.length - 1].b - samples[0].b;
        if (dt > 0.12 && db >= 0) speedBps = db / dt;
      }
      const remBytes = totalBytes > 0 ? Math.max(0, totalBytes - downloadedBytes) : 0;
      const etaSec = speedBps > 8192 && remBytes > 0 ? Math.ceil(remBytes / speedBps) : 0;
      sendProg({
        phase: "downloading",
        percent: totalBytes > 0 ? Math.min(99, (downloadedBytes / totalBytes) * 100) : 0,
        downloadedMb: downloadedBytes / (1024 * 1024),
        totalMb: totalBytes > 0 ? totalBytes / (1024 * 1024) : 0,
        speedMbps: speedBps / (1024 * 1024),
        etaSec,
        source: label,
        threads
      });
    };
  };

  const downloadSingleStream = async (url, totalBytesHint, label) => {
    try { if (fs.existsSync(partExe)) fs.unlinkSync(partExe); } catch (_) {}
    const ctrl = new AbortController();
    let stallTm = setTimeout(() => ctrl.abort(new Error("Таймаут подключения")), 20000);
    const bumpStall = () => {
      clearTimeout(stallTm);
      stallTm = setTimeout(() => ctrl.abort(new Error("Соединение зависло")), 25000);
    };
    const ws = fs.createWriteStream(partExe);
    try {
      const resp = await fetch(url, { headers: { "User-Agent": ua }, redirect: "follow", signal: ctrl.signal });
      if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
      const totalBytes = Number(resp.headers.get("content-length") || totalBytesHint || 0);
      const emit = makeSpeedTracker(totalBytes, label, 1);
      const reader = resp.body.getReader();
      let downloadedBytes = 0;
      while (true) {
        bumpStall();
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length) {
          const okWrite = ws.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
          if (!okWrite) await new Promise((res) => ws.once("drain", res));
          downloadedBytes += value.length;
          emit(downloadedBytes);
        }
      }
      emit(downloadedBytes, true);
      await new Promise((resolve, reject) => {
        ws.on("finish", resolve);
        ws.on("error", reject);
        ws.end();
      });
    } catch (e) {
      try { ws.destroy(); } catch (_) {}
      throw e;
    } finally {
      clearTimeout(stallTm);
    }
  };

  const downloadMultiRange = async (finalUrl, totalBytes, label) => {
    try { if (fs.existsSync(partExe)) fs.unlinkSync(partExe); } catch (_) {}
    const chunks = [];
    for (let start = 0; start < totalBytes; start += CHUNK_SIZE) {
      const end = Math.min(totalBytes - 1, start + CHUNK_SIZE - 1);
      chunks.push({ idx: chunks.length, start, end, doneBytes: 0 });
    }
    const workersCount = Math.min(CONCURRENCY, chunks.length);
    const emit = makeSpeedTracker(totalBytes, label, workersCount);
    let totalDownloaded = 0;
    let nextChunkIdx = 0;
    let fatalError = null;

    const fh = await fs.promises.open(partExe, "w");
    try {
      await fh.truncate(totalBytes);

      const fetchChunk = async (chunk) => {
        const expectedLen = chunk.end - chunk.start + 1;
        let lastErr = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (fatalError) return;
          const ctrl = new AbortController();
          let stallTm = setTimeout(() => ctrl.abort(new Error("Таймаут чанка")), 15000);
          const bumpStall = () => {
            clearTimeout(stallTm);
            stallTm = setTimeout(() => ctrl.abort(new Error("Чанк завис")), 15000);
          };
          let written = 0;
          try {
            const resp = await fetch(finalUrl, {
              headers: {
                "User-Agent": ua,
                "Range": `bytes=${chunk.start}-${chunk.end}`
              },
              redirect: "follow",
              signal: ctrl.signal
            });
            if (resp.status !== 206 || !resp.body) {
              throw new Error(`Range HTTP ${resp.status}`);
            }
            const reader = resp.body.getReader();
            let writePos = chunk.start;
            while (true) {
              if (fatalError) {
                try { await reader.cancel(); } catch (_) {}
                return;
              }
              bumpStall();
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.length) {
                const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
                await fh.write(buf, 0, buf.length, writePos);
                writePos += buf.length;
                written += buf.length;
                if (written > chunk.doneBytes) {
                  totalDownloaded += written - chunk.doneBytes;
                  chunk.doneBytes = written;
                  emit(totalDownloaded);
                }
              }
            }
            if (written !== expectedLen) {
              throw new Error(`Неполный чанк (${written}/${expectedLen})`);
            }
            return;
          } catch (e) {
            lastErr = e;
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            }
          } finally {
            clearTimeout(stallTm);
          }
        }
        throw lastErr || new Error("Ошибка загрузки фрагмента");
      };

      const worker = async () => {
        while (!fatalError) {
          const i = nextChunkIdx++;
          if (i >= chunks.length) return;
          try {
            await fetchChunk(chunks[i]);
          } catch (e) {
            fatalError = e;
            return;
          }
        }
      };

      await Promise.all(Array.from({ length: workersCount }, () => worker()));
      if (fatalError) throw fatalError;
      emit(totalBytes, true);
    } finally {
      try { await fh.close(); } catch (_) {}
    }
  };

  let lastError = null;
  for (const src of sources) {
    if (!src || !src.url) continue;
    try {
      const headCtrl = new AbortController();
      const headTm = setTimeout(() => headCtrl.abort(), src.isMirror ? 7000 : 12000);
      let headResp = null;
      try {
        headResp = await fetch(src.url, {
          method: "HEAD",
          headers: { "User-Agent": ua },
          redirect: "follow",
          signal: headCtrl.signal
        });
      } finally {
        clearTimeout(headTm);
      }

      if (!headResp || !headResp.ok) {
        throw new Error(`${src.label}: HTTP ${headResp ? headResp.status : "network"}`);
      }
      const finalUrl = headResp.url || src.url;
      const totalBytes = Number(headResp.headers.get("content-length") || (src.isMirror ? 0 : expectedSize) || 0);
      const acceptsRanges = /bytes/i.test(String(headResp.headers.get("accept-ranges") || ""));

      // Для РФ-зеркала строго проверяем, что файл нужной версии и совпадает по размеру с релизом
      if (src.isMirror) {
        if (totalBytes < 20 * 1024 * 1024) throw new Error("РФ-зеркало: файл отсутствует");
        if (expectedSize > 0 && Math.abs(totalBytes - expectedSize) > Math.max(512 * 1024, expectedSize * 0.05)) {
          throw new Error("РФ-зеркало: несоответствие размера версии");
        }
      }

      if (acceptsRanges && totalBytes >= 8 * 1024 * 1024) {
        try {
          await downloadMultiRange(finalUrl, totalBytes, src.label);
          return { ok: true, source: src.label };
        } catch (multiErr) {
          addBreadcrumb("update:multi-fallback", `${src.label}: ${multiErr && multiErr.message ? multiErr.message : String(multiErr)}`);
          // Если многопоточная загрузка дала сбой на этом источнике — пробуем 1 поток перед сменой источника
          await downloadSingleStream(finalUrl, totalBytes, src.label);
          return { ok: true, source: src.label };
        }
      } else {
        await downloadSingleStream(finalUrl, totalBytes || expectedSize, src.label);
        return { ok: true, source: src.label };
      }
    } catch (err) {
      lastError = err;
      addBreadcrumb("update:src-fail", `${src.label}: ${err && err.message ? err.message : String(err)}`);
    }
  }
  throw lastError || new Error("Не удалось скачать обновление ни с одного источника.");
}

async function downloadAndInstallAppUpdate() {
  if (updateDownloadRunning) return { ok: false, error: "Обновление уже скачивается..." };
  if (!latestAvailableUpdate || !latestAvailableUpdate.downloadUrl) {
    return { ok: false, error: "В релизе не найден файл .exe для автоустановки." };
  }
  updateDownloadRunning = true;
  const sendProg = (payload) => {
    try {
      if (updateWin && !updateWin.isDestroyed()) updateWin.webContents.send("update-progress", payload);
    } catch (_) {}
  };

  try {
    const targetExe = getRealExePath();
    const targetDir = path.dirname(targetExe);
    const isInstallerAsset = /setup|install/i.test(String(latestAvailableUpdate.assetName || "")) || !process.env.PORTABLE_EXECUTABLE_FILE;
    let tempExe = "";
    if (isInstallerAsset) {
      let downloadsDir = "";
      try { downloadsDir = app.getPath("downloads"); } catch (_) {}
      if (!downloadsDir || !fs.existsSync(downloadsDir)) downloadsDir = path.join(os.homedir(), "Downloads");
      try {
        fs.mkdirSync(downloadsDir, { recursive: true });
        fs.accessSync(downloadsDir, fs.constants.W_OK);
        tempExe = path.join(downloadsDir, `Vektor-AI-Setup-v${latestAvailableUpdate.version}.exe`);
      } catch (_) {
        tempExe = path.join(os.tmpdir(), `Vektor-AI-Setup-v${latestAvailableUpdate.version}.exe`);
      }
    } else {
      tempExe = path.join(targetDir, `Vektor-AI-v${latestAvailableUpdate.version}.new.exe`);
      try {
        fs.accessSync(targetDir, fs.constants.W_OK);
      } catch (_) {
        tempExe = path.join(os.tmpdir(), `Vektor-AI-v${latestAvailableUpdate.version}.new.exe`);
      }
    }

    const partExe = `${tempExe}.part`;
    const downloadSources = [];
    if (RU_MIRROR_BASE_URL && isInstallerAsset && latestAvailableUpdate.version) {
      downloadSources.push({
        label: "РФ-зеркало",
        url: `${RU_MIRROR_BASE_URL.replace(/\/+$/, "")}/Vektor-AI-Setup-v${latestAvailableUpdate.version}.exe`,
        isMirror: true
      });
    }
    downloadSources.push({
      label: "GitHub",
      url: latestAvailableUpdate.downloadUrl,
      isMirror: false
    });

    await downloadUpdateFileFast(downloadSources, partExe, Number(latestAvailableUpdate.assetSize || 0), sendProg);

    const st = fs.statSync(partExe);
    // Проверяем размер и PE-заголовок MZ, чтобы никогда не запускать битый файл
    let isValidPe = false;
    try {
      const fd = fs.openSync(partExe, "r");
      const hdr = Buffer.alloc(2);
      fs.readSync(fd, hdr, 0, 2, 0);
      fs.closeSync(fd);
      isValidPe = hdr[0] === 0x4D && hdr[1] === 0x5A;
    } catch (_) {}
    if (st.size < 20 * 1024 * 1024 || !isValidPe) {
      try { fs.unlinkSync(partExe); } catch (_) {}
      throw new Error("Скачанный файл повреждён или не является установщиком.");
    }
    try { if (fs.existsSync(tempExe)) fs.unlinkSync(tempExe); } catch (_) {}
    fs.renameSync(partExe, tempExe);

    sendProg({ phase: "installing", percent: 100, installerPath: tempExe });

    // Сохраняем путь к скачанному установщику для кнопок «Запустить установку» / «Показать в Загрузках»
    lastDownloadedUpdatePath = tempExe;

    // Помечаем, что идёт обновление — после установки новая версия автоматически откроет вкладку «Что нового»
    try {
      appConfig.justUpdatedFrom = app.getVersion();
      saveConfigSync();
      flushPendingDiskWritesSync();
    } catch (_) {}

    // Удаляем старые копии установщика в «Загрузках», чтобы не копился мусор
    try {
      const dlDir = path.dirname(tempExe);
      const curBase = path.basename(tempExe).toLowerCase();
      for (const f of fs.readdirSync(dlDir)) {
        if (/^(?:Vektor-AI|DeepSeek-Assistant)-Setup.*\.exe$/i.test(f) && f.toLowerCase() !== curBase) {
          try { fs.unlinkSync(path.join(dlDir, f)); } catch (_) {}
        }
      }
    } catch (_) {}

    // Открываем красивый графический установщик напрямую через родной ShellExecute Windows (без скрытых скриптов!)
    // Окно обновления при этом остаётся открытым с кнопками «Запустить установку» и «Показать в Загрузках»,
    // а сам установщик корректно закроет старую версию в момент нажатия «Установить».
    let autoLaunched = false;
    try {
      const openErr = await shell.openPath(tempExe);
      autoLaunched = !openErr;
    } catch (_) {
      autoLaunched = false;
    }

    sendProg({ phase: "ready", percent: 100, installerPath: tempExe, autoLaunched });
    return { ok: true, installerPath: tempExe, autoLaunched };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "Ошибка скачивания обновления" };
  } finally {
    updateDownloadRunning = false;
  }
}

function openLogsFolder() {
  try {
    const dir = getLogsDir();
    fs.mkdirSync(dir, { recursive: true });
    shell.openPath(dir);
  } catch (_) {}
}

process.on("uncaughtException", (err) => {
  writeErrorLog({
    source: "desktop",
    context: "uncaughtException",
    message: err && err.message ? err.message : String(err),
    stack: err && err.stack ? err.stack : ""
  });
});

process.on("unhandledRejection", (reason) => {
  const err = reason instanceof Error ? reason : null;
  writeErrorLog({
    source: "desktop",
    context: "unhandledRejection",
    message: err ? err.message : String(reason),
    stack: err && err.stack ? err.stack : ""
  });
});

// ==================== СОСТОЯНИЕ ОКОН И ТРЕЯ ====================
let tray = null;
let trayMenuWin = null;
let trayMenuShownAt = 0;
let ambientWin = null;
let ambientReady = false;
let dockWin = null;
let captureWin = null;
let toolbarWin = null;
let undoWin = null;
let agentWin = null;
let f8ChooserWin = null;
let f8TargetBrowserHwnd = "";
let f8TargetBrowserProcess = "";
let captureTargetBrowserId = "";
let captureDisplayScale = 1;
let extInstallerWin = null;
let balanceHistoryWin = null;
let onboardingWin = null;
let modelsCatalogWin = null;
let ollamaLibraryWin = null;
let settingsWin = null;
let alreadyRunningWin = null;
let pendingRestartExe = "";
let extBridgeServer = null;
let extReloadNonce = 0;
let lastExtPing = { version: "", buildId: "", browserId: "", extId: "", at: 0 };
const extPingsByBrowser = new Map(); // browserId -> { version, buildId, extId, at }
const pendingUninstalls = new Map(); // browserId -> { extId, expiresAt }
const pendingBridgeActions = new Map(); // browserId -> { action, nonce, extra, expiresAt }
const pendingBridgeReplies = new Map(); // requestId -> { resolve, timer }
const bridgeListeners = new Map(); // browserId -> Set<{ res, timer, extId }>
const browserIconCache = new Map(); // exePath -> dataUrl
let isQuitting = false;

// Карты открытых и скрытых (для «Вернуть») окон-карточек
const cardMeta = new Map(); // winId -> { win, type, query, linkedGalleryId, linkedExplainId, stashed, destroyed, undoTimer }
const activeStreams = new Map(); // streamId -> AbortController

// Системный аудио-монитор Windows (WASAPI)
let audioMonitorProc = null;
let systemAudioPlaying = false;
let ambientResumeTimer = null;
let ambientDucked = false;

// Баланс RouterAI и постоянная история трат и пополнений
let routerBalanceCache = { value: null, updatedAt: 0 };
let balanceHistoryData = { lastKnownBalance: null, entries: [] };
let balanceHistoryLoaded = false;
let balanceSaveTimer = null;
let balanceWriteInFlight = false;
let balanceWriteQueued = false;
let balanceDirty = false;

function getBalanceHistoryPath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "balance-history.json");
}

function loadBalanceHistory() {
  if (balanceHistoryLoaded) return balanceHistoryData;
  balanceHistoryLoaded = true;
  try {
    const fp = getBalanceHistoryPath();
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
      if (parsed && typeof parsed === "object") {
        balanceHistoryData = {
          lastKnownBalance: typeof parsed.lastKnownBalance === "number" ? parsed.lastKnownBalance : null,
          entries: Array.isArray(parsed.entries) ? parsed.entries : []
        };
      }
    }
  } catch (_) {}
  return balanceHistoryData;
}

function serializeBalanceHistoryCompact() {
  if (balanceHistoryData.entries.length > 5000) {
    balanceHistoryData.entries = balanceHistoryData.entries.slice(-5000);
  }
  return JSON.stringify(balanceHistoryData);
}

function flushBalanceHistoryAsync() {
  if (balanceWriteInFlight) {
    balanceWriteQueued = true;
    return;
  }
  if (!balanceDirty && !balanceWriteQueued) return;
  balanceWriteInFlight = true;
  (async () => {
    while (balanceDirty || balanceWriteQueued) {
      balanceDirty = false;
      balanceWriteQueued = false;
      try {
        const fp = getBalanceHistoryPath();
        const data = serializeBalanceHistoryCompact();
        await fs.promises.mkdir(path.dirname(fp), { recursive: true });
        const tmp = fp + ".tmp";
        try {
          await fs.promises.writeFile(tmp, data, "utf8");
          await fs.promises.rename(tmp, fp);
        } catch (_) {
          await fs.promises.writeFile(fp, data, "utf8");
        }
      } catch (_) {}
    }
    balanceWriteInFlight = false;
  })();
}

function flushBalanceHistorySync() {
  if (balanceSaveTimer) {
    clearTimeout(balanceSaveTimer);
    balanceSaveTimer = null;
  }
  if (!balanceDirty && !balanceWriteQueued) return;
  balanceDirty = false;
  balanceWriteQueued = false;
  try {
    const fp = getBalanceHistoryPath();
    const data = serializeBalanceHistoryCompact();
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = fp + ".tmp";
    try {
      fs.writeFileSync(tmp, data, "utf8");
      fs.renameSync(tmp, fp);
    } catch (_) {
      fs.writeFileSync(fp, data, "utf8");
    }
  } catch (_) {}
}

function saveBalanceHistory() {
  if (balanceHistoryData.entries.length > 5000) {
    balanceHistoryData.entries = balanceHistoryData.entries.slice(-5000);
  }
  balanceDirty = true;
  if (balanceSaveTimer) clearTimeout(balanceSaveTimer);
  balanceSaveTimer = setTimeout(() => {
    balanceSaveTimer = null;
    flushBalanceHistoryAsync();
  }, 800);
}

function friendlyModelName(rawModel) {
  const m = String(rawModel || "").toLowerCase();
  if (m.includes("deepseek-v4.1") || m.includes("deepseek")) return "DeepSeek V4.1";
  if (m.includes("gemini-4-neon")) return "Gemini 4 Neon";
  if (m.includes("gemini-3.8-flash")) return "Gemini 3.8 Flash";
  if (m.includes("gemini-flash")) return "Gemini Flash";
  return String(rawModel || "RouterAI").replace(/^routerai:/i, "");
}

function addBalanceHistoryEntry(entry) {
  loadBalanceHistory();
  const amt = Number(entry && entry.amount);
  if (!isFinite(amt) || amt <= 0.00005) return null;

  const rec = {
    id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: entry.timestamp || new Date().toISOString(),
    type: entry.type === "topup" ? "topup" : "spend",
    amount: Math.round(amt * 10000) / 10000,
    balanceAfter: typeof entry.balanceAfter === "number" && isFinite(entry.balanceAfter)
      ? Math.round(entry.balanceAfter * 10000) / 10000
      : routerBalanceCache.value,
    source: entry.source === "browser" ? "browser" : "desktop",
    action: String(entry.action || (entry.type === "topup" ? "Пополнение баланса" : "Запрос к ИИ")).slice(0, 90),
    model: String(entry.model || "").slice(0, 50),
    detail: String(entry.detail || "").replace(/\s+/g, " ").trim().slice(0, 140)
  };

  balanceHistoryData.entries.push(rec);
  if (typeof rec.balanceAfter === "number") {
    balanceHistoryData.lastKnownBalance = rec.balanceAfter;
  }
  saveBalanceHistory();

  if (balanceHistoryWin && !balanceHistoryWin.isDestroyed()) {
    try {
      balanceHistoryWin.webContents.send("balance-history-updated", {
        balance: routerBalanceCache.value,
        entries: balanceHistoryData.entries
      });
    } catch (_) {}
  }
  return rec;
}

function describeDesktopSpend(mode, messages) {
  const userMsgs = Array.isArray(messages) ? messages.filter((m) => m && m.role === "user") : [];
  const lastUser = userMsgs.length ? userMsgs[userMsgs.length - 1] : null;
  const rawDetail = lastUser ? String(lastUser.text || lastUser.content || "") : "";
  const isFollowUp = userMsgs.length > 1;
  const cleanDetail = rawDetail
    .replace(/^Объясни простыми словами, что показано или написано на этом фрагменте экрана\.?/i, "")
    .replace(/^Распознай и переведи весь текст с этого изображения\.?/i, "")
    .replace(/^Извлеки все URL-ссылки, домены или содержимое QR-кода с этого изображения\.?/i, "")
    .replace(/\s+/g, " ")
    .trim();

  if (mode === "ocr_explain") {
    return { action: isFollowUp ? "Уточнение (F2 экран)" : "Объяснение с экрана (F2)", detail: cleanDetail || "Фрагмент экрана" };
  }
  if (mode === "ocr_ask") {
    return { action: isFollowUp ? "Уточнение по области (F2)" : "Вопрос по области (F2)", detail: cleanDetail || "Вопрос по скриншоту" };
  }
  if (mode === "ocr_translate") {
    return { action: isFollowUp ? "Уточнение перевода (F2)" : "Перевод с экрана (F2)", detail: cleanDetail || "Скриншот области" };
  }
  if (mode === "ocr_link") {
    return { action: "Поиск ссылки / QR (F2)", detail: cleanDetail || "Скриншот ссылки / QR" };
  }
  if (mode === "agent") {
    return { action: "Чат-агент (F8)", detail: cleanDetail || "Скриншот экрана" };
  }
  return { action: isFollowUp ? "Уточнение по тексту" : "Объяснение текста", detail: cleanDetail || "Выделенный фрагмент" };
}

async function fetchRouterBalance(force = false) {
  loadBalanceHistory();
  const TTL = 60 * 1000;
  if (!force && routerBalanceCache.value !== null && Date.now() - routerBalanceCache.updatedAt < TTL) {
    return { success: true, balance: routerBalanceCache.value };
  }
  const apiKey = (appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY;
  const apiUrl = (appConfig.deepseekApiUrl || "").trim() || DEFAULT_DEEPSEEK_URL;
  if (!apiKey || !apiUrl.includes("routerai.ru")) return { success: false };

  try {
    const resp = await fetch("https://routerai.ru/api/v1/credits", {
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    if (resp.ok) {
      const json = await resp.json();
      const credits = json && json.data && typeof json.data.credits === "number" ? json.data.credits : null;
      if (credits !== null) {
        const prev = routerBalanceCache.value;
        const prevPersisted = balanceHistoryData.lastKnownBalance;
        routerBalanceCache = { value: credits, updatedAt: Date.now() };

        // Автоматически фиксируем пополнение баланса RouterAI, если баланс вырос!
        if (typeof prevPersisted === "number" && credits - prevPersisted >= 0.005) {
          addBalanceHistoryEntry({
            type: "topup",
            amount: credits - prevPersisted,
            balanceAfter: credits,
            source: "desktop",
            action: "Пополнение баланса RouterAI",
            model: "RouterAI",
            detail: `Было ${prevPersisted.toFixed(2)} ₽ → стало ${credits.toFixed(2)} ₽`
          });
        } else if (balanceHistoryData.lastKnownBalance !== credits) {
          balanceHistoryData.lastKnownBalance = credits;
          saveBalanceHistory();
        }

        broadcastToAllWindows("balance-updated", { balance: credits, prev });
        return { success: true, balance: credits };
      }
    }
  } catch (_) {}

  return routerBalanceCache.value !== null
    ? { success: true, balance: routerBalanceCache.value }
    : { success: false };
}

function broadcastToAllWindows(channel, data) {
  BrowserWindow.getAllWindows().forEach((w) => {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send(channel, data); } catch (_) {}
    }
  });
}

// ==================== ФОНОВАЯ МУЗЫКА И СИСТЕМНАЯ ТИШИНА WINDOWS ====================
function getPublicAmbientState() {
  return {
    ...appConfig.ambient,
    ducked: ambientDucked
  };
}

function createAmbientEngineWindow() {
  if (ambientWin && !ambientWin.isDestroyed()) return;
  ambientWin = new BrowserWindow({
    width: 10,
    height: 10,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  ambientWin.loadFile(path.join(__dirname, "ui", "ambient.html"));
  ambientWin.on("closed", () => {
    ambientWin = null;
    ambientReady = false;
  });
}

function sendAmbientCommand(opts = false) {
  if (!ambientWin || ambientWin.isDestroyed() || !ambientReady) return;
  const o = typeof opts === "object" && opts !== null ? opts : { fastFade: Boolean(opts) };
  try {
    ambientWin.webContents.send("ambient-command", {
      playing: appConfig.ambient.enabled,
      ducked: appConfig.ambient.autoDuck ? ambientDucked : false,
      volume: appConfig.ambient.volume,
      preset: appConfig.ambient.preset,
      fastFade: Boolean(o.fastFade),
      fadeSec: typeof o.fadeSec === "number" ? o.fadeSec : undefined
    });
  } catch (_) {}
}

function broadcastAmbientState() {
  const st = getPublicAmbientState();
  broadcastToAllWindows("ambient-state", st);
  updateTrayMenu();
}

let audioMonitorStopping = false;
let audioMonitorRestartTimer = null;

function startSystemAudioMonitor() {
  stopSystemAudioMonitor();
  const exe = getHelperPath("AudioMonitor.exe");
  if (!fs.existsSync(exe)) return;

  // Игнорируем все PID нашего Electron-приложения (main + renderers + audio utility),
  // чтобы собственная фоновая музыка не заглушала саму себя!
  const ownPids = new Set([process.pid]);
  try {
    app.getAppMetrics().forEach((m) => {
      if (m && m.pid) ownPids.add(m.pid);
    });
  } catch (_) {}

  const pidArg = Array.from(ownPids).join(",");
  audioMonitorStopping = false;
  try {
    const proc = spawn(exe, [pidArg], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    });
    audioMonitorProc = proc;
    let buf = "";
    proc.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const line of lines) {
        const val = line.trim();
        if (val === "1" || val === "0") {
          handleSystemAudioChange(val === "1");
        }
      }
    });
    proc.on("exit", () => {
      if (audioMonitorProc === proc) audioMonitorProc = null;
      // Если AudioMonitor завершился неожиданно (сбой аудиослужбы Windows, смена наушников и т.п.) — самовосстанавливаемся через 1.5с
      if (!audioMonitorStopping && !isQuitting && appConfig.ambient && appConfig.ambient.enabled && appConfig.ambient.autoDuck) {
        if (audioMonitorRestartTimer) clearTimeout(audioMonitorRestartTimer);
        audioMonitorRestartTimer = setTimeout(() => {
          audioMonitorRestartTimer = null;
          if (!isQuitting && !audioMonitorProc && appConfig.ambient && appConfig.ambient.enabled && appConfig.ambient.autoDuck) {
            startSystemAudioMonitor();
          }
        }, 1500);
      }
    });
  } catch (_) {}
}

function stopSystemAudioMonitor() {
  audioMonitorStopping = true;
  if (audioMonitorRestartTimer) {
    clearTimeout(audioMonitorRestartTimer);
    audioMonitorRestartTimer = null;
  }
  if (audioMonitorProc) {
    try { audioMonitorProc.kill(); } catch (_) {}
    audioMonitorProc = null;
  }
}

// ==================== НАТИВНЫЙ НАБЛЮДАТЕЛЬ ВЫДЕЛЕНИЯ ТЕКСТА В БРАУЗЕРАХ (БЕЗ РАСШИРЕНИЯ) ====================
let browserSelectWatcherProc = null;
let browserSelectWatcherStopping = false;
let browserSelectRestartTimer = null;
let browserSelectBusy = false;
let lastBrowserSelectAt = 0;

function snapshotClipboardSafe() {
  try {
    const formats = clipboard.availableFormats() || [];
    const hasImg = formats.some((f) => /^image\//i.test(f));
    const snap = {
      formats,
      text: clipboard.readText() || "",
      html: formats.includes("text/html") ? (clipboard.readHTML() || "") : "",
      rtf: formats.includes("text/rtf") ? (clipboard.readRTF() || "") : "",
      image: hasImg ? clipboard.readImage() : null
    };
    return snap;
  } catch (_) {
    return null;
  }
}

function restoreClipboardSafe(snap) {
  if (!snap) return;
  try {
    if (snap.image && typeof snap.image.isEmpty === "function" && !snap.image.isEmpty()) {
      clipboard.writeImage(snap.image);
      return;
    }
    const payload = {};
    if (snap.text) payload.text = snap.text;
    if (snap.html) payload.html = snap.html;
    if (snap.rtf) payload.rtf = snap.rtf;
    if (Object.keys(payload).length > 0) {
      clipboard.write(payload);
    } else {
      clipboard.clear();
    }
  } catch (_) {}
}

async function handleBrowserAutoSelect(ev) {
  if (appConfig.browserAutoSelectMenu === false) return;
  if (browserSelectBusy || isQuitting) return;
  if (captureWin && !captureWin.isDestroyed()) return;
  if (toolbarWin && !toolbarWin.isDestroyed()) return;
  const now = Date.now();
  if (now - lastBrowserSelectAt < 280) return;

  browserSelectBusy = true;
  lastBrowserSelectAt = now;
  try {
    await new Promise((r) => setTimeout(r, ev && ev.isDbl ? 60 : 40));
    if (captureWin && !captureWin.isDestroyed()) return;

    const copyExe = getHelperPath("CopyTrigger.exe");
    if (!fs.existsSync(copyExe)) return;

    const prevSnap = snapshotClipboardSafe();
    const copyResult = await new Promise((resolve) => {
      execFile(copyExe, ["--check"], { windowsHide: true, timeout: 600 }, (err, stdout) => {
        if (err) return resolve("UNCHANGED");
        resolve(String(stdout || "").trim().toUpperCase());
      });
    });

    if (!copyResult.includes("CHANGED")) return;

    const selectedText = (clipboard.readText() || "").trim();
    restoreClipboardSafe(prevSnap);

    if (!selectedText || selectedText.length > 25000) return;
    // Если случайно скопировался URL без пробелов > 300 символов (например, data-ссылка), не мешаем
    if (selectedText.startsWith("data:image/")) return;

    const cursor = screen.getCursorScreenPoint();
    openFloatingToolbar({
      mode: "text",
      text: selectedText,
      cursor,
      sourceHwnd: String((ev && ev.hwnd) || "")
    });
  } catch (_) {
  } finally {
    browserSelectBusy = false;
  }
}

function startBrowserSelectWatcher() {
  stopBrowserSelectWatcher();
  if (appConfig.browserAutoSelectMenu === false || isQuitting) return;
  const exe = getHelperPath("BrowserSelectWatcher.exe");
  if (!fs.existsSync(exe)) return;
  browserSelectWatcherStopping = false;
  try {
    const proc = spawn(exe, ["--parent-pid", String(process.pid)], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    });
    browserSelectWatcherProc = proc;
    let buf = "";
    proc.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const line of lines) {
        const clean = line.trim();
        if (!clean || !clean.startsWith("{")) continue;
        try {
          const ev = JSON.parse(clean);
          if (ev && ev.type === "dismiss") {
            if (toolbarWin && !toolbarWin.isDestroyed()) {
              closeToolbarWindow();
            }
          } else if (ev && ev.type === "select") {
            handleBrowserAutoSelect(ev);
          }
        } catch (_) {}
      }
    });
    proc.on("exit", () => {
      if (browserSelectWatcherProc === proc) browserSelectWatcherProc = null;
      if (!browserSelectWatcherStopping && !isQuitting && appConfig.browserAutoSelectMenu !== false) {
        if (browserSelectRestartTimer) clearTimeout(browserSelectRestartTimer);
        browserSelectRestartTimer = setTimeout(() => {
          browserSelectRestartTimer = null;
          if (!isQuitting && !browserSelectWatcherProc && appConfig.browserAutoSelectMenu !== false) {
            startBrowserSelectWatcher();
          }
        }, 2000);
      }
    });
    proc.on("error", () => {
      if (browserSelectWatcherProc === proc) browserSelectWatcherProc = null;
    });
  } catch (_) {}
}

function stopBrowserSelectWatcher() {
  browserSelectWatcherStopping = true;
  if (browserSelectRestartTimer) {
    clearTimeout(browserSelectRestartTimer);
    browserSelectRestartTimer = null;
  }
  if (browserSelectWatcherProc) {
    try { browserSelectWatcherProc.kill(); } catch (_) {}
    browserSelectWatcherProc = null;
  }
}

function handleSystemAudioChange(otherPlaying) {
  systemAudioPlaying = otherPlaying;
  if (!appConfig.ambient.autoDuck) return;

  if (otherPlaying) {
    if (ambientResumeTimer) {
      clearTimeout(ambientResumeTimer);
      ambientResumeTimer = null;
    }
    if (!ambientDucked) {
      ambientDucked = true;
      // Быстро, но мягко уступаем звук видео/игре
      sendAmbientCommand({ fadeSec: 0.38 });
      broadcastAmbientState();
    }
  } else {
    if (ambientDucked && !ambientResumeTimer) {
      // Короткая пауза 650мс, чтобы не дёргаться между словами, затем плавное возвращение громкости (2.4с)
      ambientResumeTimer = setTimeout(() => {
        ambientResumeTimer = null;
        if (!systemAudioPlaying) {
          ambientDucked = false;
          sendAmbientCommand({ fadeSec: 2.4 });
          broadcastAmbientState();
        }
      }, 650);
    }
  }
}

// ==================== НЕНАВЯЗЧИВЫЙ МИНИ-ДОК В УГЛУ ЭКРАНА ====================
function createDockWindow() {
  if (dockWin && !dockWin.isDestroyed()) {
    if (appConfig.ambient.showWidget) dockWin.showInactive();
    else dockWin.hide();
    return;
  }

  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  const savedDock = (appConfig.dockPosition && typeof appConfig.dockPosition === "object") ? appConfig.dockPosition : null;
  const isRight = Boolean(savedDock && savedDock.dockedRight);
  const w = isRight ? 44 : (appConfig.showPomodoroNotes !== false ? 152 : 84);
  const h = isRight ? (appConfig.showPomodoroNotes !== false ? 150 : 84) : 40;
  let startX = wa.x + 10;
  let startY = wa.y + wa.height - h - 8;
  if (savedDock && typeof savedDock.x === "number" && typeof savedDock.y === "number") {
    const dMatch = screen.getDisplayNearestPoint({ x: Math.round(savedDock.x), y: Math.round(savedDock.y) }).workArea;
    startX = isRight
      ? (dMatch.x + dMatch.width - w - 6)
      : Math.max(dMatch.x + 6, Math.min(Math.round(savedDock.x), dMatch.x + dMatch.width - w - 6));
    startY = Math.max(dMatch.y + 6, Math.min(Math.round(savedDock.y), dMatch.y + dMatch.height - h - 6));
  }

  dockWin = new BrowserWindow({
    width: w,
    height: h,
    minWidth: 24,
    minHeight: 24,
    x: startX,
    y: startY,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    movable: false,
    roundedCorners: false,
    autoHideMenuBar: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  dockWin.setMenu(null);
  dockWin.setAlwaysOnTop(true, "screen-saver", 2);
  stripNativeWindowFrame(dockWin);
  dockWin.loadFile(path.join(__dirname, "ui", "dock.html"));
  dockWin.once("ready-to-show", () => {
    stripNativeWindowFrame(dockWin);
    if (appConfig.ambient.showWidget !== false) {
      setTimeout(() => {
        if (dockWin && !dockWin.isDestroyed()) {
          dockWin.setAlwaysOnTop(true, "screen-saver", 2);
          dockWin.showInactive();
        }
      }, 60);
    }
  });
  dockWin.on("blur", () => {
    if (dockWin && !dockWin.isDestroyed() && dockWin.isVisible()) {
      try { dockWin.setAlwaysOnTop(true, "screen-saver", 2); } catch (_) {}
    }
  });
  dockWin.on("closed", () => { dockWin = null; });
}

// ==================== БЕЗОПАСНЫЙ ИИ-АГЕНТ ДЛЯ ФАЙЛОВ ПК ====================
const pcAgentUndoMap = new Map(); // undoId -> { kind, path, prevContent, existed, from, to }
let pcUndoSeq = 0;

function resolvePcAgentPath(rawPath, workspaceDir = "") {
  const desktop = app.getPath("desktop");
  const wsClean = String(workspaceDir || "").trim();
  const baseDir = (wsClean && fs.existsSync(wsClean)) ? path.resolve(wsClean) : desktop;

  let s = String(rawPath || "").trim().replace(/^["']+|["']+$/g, "");
  if (!s || s === "." || s === "./" || s === ".\\") return baseDir;

  // Поддержка переменных окружения Windows: %APPDATA%, %LOCALAPPDATA%, %USERPROFILE%, %TEMP% и т.д.
  s = s.replace(/%([A-Za-z0-9_()]+)%/g, (full, varName) => {
    const target = String(varName || "").toLowerCase();
    for (const [k, v] of Object.entries(process.env)) {
      if (k.toLowerCase() === target && v) return v;
    }
    return full;
  });
  // Также поддерживаем PowerShell-переменные $env:APPDATA / $env:LOCALAPPDATA
  s = s.replace(/\$env:([A-Za-z0-9_]+)/gi, (full, varName) => {
    const target = String(varName || "").toLowerCase();
    for (const [k, v] of Object.entries(process.env)) {
      if (k.toLowerCase() === target && v) return v;
    }
    return full;
  });

  s = s.replace(/\//g, "\\");

  const safeAppPath = (name, fallback) => {
    try { return app.getPath(name); } catch (_) { return fallback; }
  };
  const docs = safeAppPath("documents", path.join(os.homedir(), "Documents"));
  const downloads = safeAppPath("downloads", path.join(os.homedir(), "Downloads"));
  const home = os.homedir();
  const pictures = safeAppPath("pictures", path.join(home, "Pictures"));
  const music = safeAppPath("music", path.join(home, "Music"));
  const videos = safeAppPath("videos", path.join(home, "Videos"));
  const tmpDir = os.tmpdir();
  const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");

  if (/^(?:~\\)?(?:desktop|рабочий\s*стол)(?:\\|$)/i.test(s)) {
    const rest = s.replace(/^(?:~\\)?(?:desktop|рабочий\s*стол)\\?/i, "");
    return rest ? path.join(desktop, rest) : desktop;
  }
  if (/^(?:~\\)?(?:documents|документы)(?:\\|$)/i.test(s)) {
    const rest = s.replace(/^(?:~\\)?(?:documents|документы)\\?/i, "");
    return rest ? path.join(docs, rest) : docs;
  }
  if (/^(?:~\\)?(?:downloads|загрузки)(?:\\|$)/i.test(s)) {
    const rest = s.replace(/^(?:~\\)?(?:downloads|загрузки)\\?/i, "");
    return rest ? path.join(downloads, rest) : downloads;
  }
  if (/^(?:~\\)?(?:pictures|изображения|картинки)(?:\\|$)/i.test(s)) {
    const rest = s.replace(/^(?:~\\)?(?:pictures|изображения|картинки)\\?/i, "");
    return rest ? path.join(pictures, rest) : pictures;
  }
  if (/^(?:~\\)?(?:music|музыка)(?:\\|$)/i.test(s)) {
    const rest = s.replace(/^(?:~\\)?(?:music|музыка)\\?/i, "");
    return rest ? path.join(music, rest) : music;
  }
  if (/^(?:~\\)?(?:videos|видео)(?:\\|$)/i.test(s)) {
    const rest = s.replace(/^(?:~\\)?(?:videos|видео)\\?/i, "");
    return rest ? path.join(videos, rest) : videos;
  }
  if (/^(?:~\\)?(?:temp|tmp)(?:\\|$)/i.test(s)) {
    const rest = s.replace(/^(?:~\\)?(?:temp|tmp)\\?/i, "");
    return rest ? path.join(tmpDir, rest) : tmpDir;
  }
  if (/^(?:~\\)?(?:userprofile|home|профиль)(?:\\|$)/i.test(s)) {
    const rest = s.replace(/^(?:~\\)?(?:userprofile|home|профиль)\\?/i, "");
    return rest ? path.join(home, rest) : home;
  }
  if (/^(?:~\\)?(?:localappdata|appdata\\local)(?:\\|$)/i.test(s)) {
    const rest = s.replace(/^(?:~\\)?(?:localappdata|appdata\\local)\\?/i, "");
    return rest ? path.join(localAppData, rest) : localAppData;
  }
  if (/^(?:~\\)?(?:appdata(?:\\roaming)?|roaming)(?:\\|$)/i.test(s)) {
    const rest = s.replace(/^(?:~\\)?(?:appdata(?:\\roaming)?|roaming)\\?/i, "");
    return rest ? path.join(appData, rest) : appData;
  }
  if (/^~(?:\\|$)/.test(s)) {
    const rest = s.replace(/^~\\?/, "");
    return rest ? path.join(home, rest) : home;
  }
  if (/^[a-zA-Z]:\\/.test(s) || /^\\\\/.test(s)) {
    return path.resolve(s);
  }
  // Относительный путь без явной системной папки — резолвим от активной рабочей папки чата (по умолчанию Desktop)
  return path.resolve(baseDir, s);
}

function buildCompactEditDiff(locatedEdits, normPrev) {
  const diffLines = [];
  let totalAdded = 0;
  let totalRemoved = 0;
  const MAX_LINES = 28;
  let overflowCount = 0;

  const pushLine = (t, s) => {
    if (diffLines.length >= MAX_LINES) {
      overflowCount += 1;
      return;
    }
    diffLines.push({ t, s: String(s || "").slice(0, 180) });
  };

  for (const seg of locatedEdits) {
    const startLine = normPrev.slice(0, seg.start).split("\n").length;
    const oldLines = normPrev.slice(seg.start, seg.end).split("\n");
    const newLines = String(seg.replacement ?? "").split("\n");

    let pre = 0;
    while (pre < oldLines.length && pre < newLines.length && oldLines[pre] === newLines[pre]) pre++;
    let suf = 0;
    while (
      suf < (oldLines.length - pre)
      && suf < (newLines.length - pre)
      && oldLines[oldLines.length - 1 - suf] === newLines[newLines.length - 1 - suf]
    ) {
      suf++;
    }

    const delLines = oldLines.slice(pre, oldLines.length - suf);
    const addLines = newLines.slice(pre, newLines.length - suf);
    totalRemoved += delLines.length;
    totalAdded += addLines.length;

    const hunkLine = startLine + pre;
    if (locatedEdits.length > 1 || hunkLine > 1) {
      pushLine("h", `@@ стр. ${hunkLine} @@`);
    }
    if (pre > 0) pushLine(" ", oldLines[pre - 1]);
    for (const l of delLines) pushLine("-", l);
    for (const l of addLines) pushLine("+", l);
    if (suf > 0) pushLine(" ", oldLines[oldLines.length - suf]);
  }
  if (overflowCount > 0) {
    diffLines.push({ t: "m", s: `… ещё ${overflowCount} строк` });
  }
  return { diffLines, diffStats: { added: totalAdded, removed: totalRemoved } };
}

const IGNORED_SEARCH_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "__pycache__", ".venv", "venv",
  ".next", ".nuxt", ".cache", "target", "obj", "bin", ".idea", ".vscode", "$recycle.bin"
]);

function wildcardToRegex(pattern) {
  const raw = String(pattern || "*").trim() || "*";
  const hasWildcard = /[*?]/.test(raw);
  const esc = raw.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(hasWildcard ? `^${esc}$` : esc, "i");
}

const utf8FatalConsoleDec = new TextDecoder("utf-8", { fatal: true });
let cp866ConsoleDec = null;
let win1251ConsoleDec = null;
try { cp866ConsoleDec = new TextDecoder("ibm866"); } catch (_) {}
try { win1251ConsoleDec = new TextDecoder("windows-1251"); } catch (_) {}

function decodeWinConsoleLineBytes(buf) {
  if (!buf || !buf.length) return "";
  let hasHigh = false;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] >= 0x80) { hasHigh = true; break; }
  }
  if (!hasHigh) return buf.toString("ascii");
  try {
    return utf8FatalConsoleDec.decode(buf);
  } catch (_) {}
  // Автоопределение CP866 (OEM консоль Windows: cmd.exe/dir/ping) vs Windows-1251
  let cp866Hits = 0;
  let win1251Hits = 0;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b < 0x80) continue;
    if (b >= 0x80 && b <= 0xAF) cp866Hits += 2;
    else if ((b >= 0xC0 && b <= 0xDF) || (b >= 0xF2 && b <= 0xFF)) win1251Hits += 2;
    else if (b === 0xF0 || b === 0xF1) win1251Hits += 1;
  }
  if (win1251Hits > cp866Hits && win1251ConsoleDec) {
    return win1251ConsoleDec.decode(buf);
  }
  if (cp866ConsoleDec) return cp866ConsoleDec.decode(buf);
  let out = "";
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b < 0x80) out += String.fromCharCode(b);
    else if (b >= 0x80 && b <= 0x9F) out += String.fromCharCode(0x0410 + (b - 0x80));
    else if (b >= 0xA0 && b <= 0xAF) out += String.fromCharCode(0x0430 + (b - 0xA0));
    else if (b >= 0xE0 && b <= 0xEF) out += String.fromCharCode(0x0440 + (b - 0xE0));
    else if (b === 0xF0) out += "Ё";
    else if (b === 0xF1) out += "ё";
    else if (b === 0xFC) out += "№";
    else out += " ";
  }
  return out;
}

function createWinConsoleDecoder() {
  let pending = Buffer.alloc(0);
  return {
    write(chunk) {
      if (!chunk || !chunk.length) return "";
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const combined = pending.length ? Buffer.concat([pending, buf]) : buf;
      const lastNl = combined.lastIndexOf(0x0A);
      if (lastNl === -1) {
        if (combined.length > 4096) {
          pending = Buffer.alloc(0);
          return decodeWinConsoleLineBytes(combined);
        }
        pending = combined;
        return "";
      }
      const complete = combined.subarray(0, lastNl + 1);
      pending = combined.subarray(lastNl + 1);
      let res = "";
      let start = 0;
      for (let i = 0; i < complete.length; i++) {
        if (complete[i] === 0x0A) {
          res += decodeWinConsoleLineBytes(complete.subarray(start, i + 1));
          start = i + 1;
        }
      }
      return res;
    },
    end() {
      if (!pending.length) return "";
      const rest = pending;
      pending = Buffer.alloc(0);
      return decodeWinConsoleLineBytes(rest);
    }
  };
}

function createHeadTailBuffer(headLimit = 4096, tailLimit = 16384) {
  let raw = "";
  let head = "";
  let tail = "";
  let overflowed = false;
  let totalChars = 0;
  return {
    append(chunk) {
      const s = String(chunk || "");
      if (!s) return;
      totalChars += s.length;
      if (!overflowed) {
        raw += s;
        if (raw.length > headLimit + tailLimit) {
          overflowed = true;
          head = raw.slice(0, headLimit);
          tail = raw.slice(-tailLimit);
          raw = "";
        }
      } else {
        tail += s;
        if (tail.length > tailLimit * 2) {
          tail = tail.slice(-tailLimit);
        }
      }
    },
    toString(maxChars = 6000) {
      if (!overflowed) {
        return truncateHeadTail(raw.trim(), maxChars);
      }
      const cleanTail = tail.slice(-tailLimit);
      const omitted = Math.max(0, totalChars - head.length - cleanTail.length);
      const combined = `${head}\n... [пропущено ${omitted} символов в середине вывода] ...\n${cleanTail}`.trim();
      return truncateHeadTail(combined, maxChars);
    }
  };
}

function truncateHeadTail(text, maxChars = 6000) {
  const s = String(text || "");
  if (s.length <= maxChars) return s;
  const headLen = Math.floor(maxChars * 0.45);
  const tailLen = Math.max(200, maxChars - headLen - 64);
  const omitted = s.length - headLen - tailLen;
  return `${s.slice(0, headLen)}\n... [обрезано ${omitted} символов] ...\n${s.slice(-tailLen)}`;
}

function isCriticalOsPath(fullPath) {
  const norm = path.resolve(String(fullPath || "")).toLowerCase();
  const sysRoot = (process.env.SystemRoot || "C:\\Windows").toLowerCase();
  if (/^[a-z]:\\?$/i.test(norm)) return true;
  const critical = [sysRoot, "c:\\recovery", "c:\\$recycle.bin", "c:\\system volume information"];
  return critical.some((b) => norm === b || norm.startsWith(b + "\\"));
}

function isProtectedUserRootPath(fullPath) {
  const norm = path.resolve(String(fullPath || "")).replace(/[\\/]+$/, "").toLowerCase();
  const home = os.homedir();
  const safeGet = (name, fb) => {
    try { return app.getPath(name); } catch (_) { return fb; }
  };
  const roots = [
    home,
    safeGet("desktop", path.join(home, "Desktop")),
    safeGet("documents", path.join(home, "Documents")),
    safeGet("downloads", path.join(home, "Downloads")),
    safeGet("pictures", path.join(home, "Pictures")),
    safeGet("music", path.join(home, "Music")),
    safeGet("videos", path.join(home, "Videos")),
    path.join(home, "AppData"),
    process.env.APPDATA || path.join(home, "AppData", "Roaming"),
    process.env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  ].filter(Boolean).map((p) => path.resolve(String(p)).replace(/[\\/]+$/, "").toLowerCase());
  return roots.includes(norm);
}

function isProtectedSystemPath(fullPath) {
  // Критические системные каталоги ОС (C:\Windows, C:\Recovery, корень диска) защищены ВСЕГДА, даже в Turbo!
  if (isCriticalOsPath(fullPath)) return true;
  if (appConfig && appConfig.agentPermissionMode === "turbo") return false;
  const norm = path.resolve(String(fullPath || "")).toLowerCase();
  const pf = (process.env.ProgramFiles || "C:\\Program Files").toLowerCase();
  const pf86 = (process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)").toLowerCase();
  const pd = (process.env.ProgramData || "C:\\ProgramData").toLowerCase();
  const standardBlocked = [pf, pf86, pd];
  return standardBlocked.some((b) => norm === b || norm.startsWith(b + "\\"));
}

function formatBytesHuman(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} Б`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} КБ`;
  return `${(b / (1024 * 1024)).toFixed(2)} МБ`;
}

// Песочница автопроверки HTML/JS-кода и игр для «Агент Pro»:
// запускает скрытый изолированный Chromium (без nodeIntegration и без выхода в сеть),
// собирает все console.error / runtime-исключения, проверяет рендер DOM/canvas и реакцию на клавиши.
async function verifyHtmlFileInSandbox(fullPath) {
  const name = path.basename(fullPath);
  const errors = [];
  const warnings = [];
  let win = null;
  let previewDataUrl = "";
  let canvasChangedPct = null;
  try {
    win = new BrowserWindow({
      width: 820,
      height: 540,
      show: false,
      paintWhenInitiallyHidden: true,
      skipTaskbar: true,
      backgroundColor: "#000000",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
        partition: "vektor-code-verify-sandbox"
      }
    });
    // Блокируем любые внешние сетевые запросы из проверяемого HTML, чтобы песочница была 100% безопасной и быстрой
    try {
      const ses = win.webContents.session;
      ses.webRequest.onBeforeRequest((details, callback) => {
        const u = String(details.url || "");
        if (u.startsWith("file://") || u.startsWith("data:") || u.startsWith("blob:")) {
          callback({ cancel: false });
        } else {
          callback({ cancel: true });
        }
      });
    } catch (_) {}

    win.webContents.on("console-message", (_ev, level, message, line) => {
      const msg = String(message || "").trim();
      if (!msg) return;
      const loc = line ? ` (строка ${line})` : "";
      if (level >= 3) {
        if (errors.length < 15) errors.push(`${msg}${loc}`);
      } else if (level === 2) {
        if (warnings.length < 10) warnings.push(`${msg}${loc}`);
      }
    });
    win.webContents.on("render-process-gone", (_ev, details) => {
      errors.push(`Процесс рендера упал: ${(details && details.reason) || "crash"}`);
    });

    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 6000);
      win.webContents.once("did-finish-load", () => { clearTimeout(timer); resolve(); });
      win.webContents.once("did-fail-load", (_e, code, desc) => {
        errors.push(`Ошибка загрузки HTML (${code}): ${desc}`);
        clearTimeout(timer);
        resolve();
      });
      win.loadFile(fullPath).catch((e) => {
        errors.push(`Не удалось открыть файл: ${e && e.message}`);
        clearTimeout(timer);
        resolve();
      });
    });

    // Даём игре/скрипту 850 мс на первый рендер и requestAnimationFrame
    await new Promise((r) => setTimeout(r, 850));

    // Замеряем состояние ДО управления, затем имитируем реальное управление (WASD + стрелки + Space) и замеряем ПОСЛЕ
    let domCheck = null;
    if (!win.isDestroyed()) {
      try {
        domCheck = await win.webContents.executeJavaScript(`(() => {
          const out = { title: document.title || "", textLen: (document.body && document.body.innerText ? document.body.innerText.trim().length : 0), canvases: [], jsErrors: [], changedPct: null };
          window.addEventListener("error", (ev) => { out.jsErrors.push(String(ev.message || "error") + (ev.lineno ? " (строка " + ev.lineno + ")" : "")); });
          window.addEventListener("unhandledrejection", (ev) => { out.jsErrors.push("UnhandledPromise: " + String(ev.reason || "")); });
          try {
            const startBtn = Array.from(document.querySelectorAll("button")).find((b) => /старт|играть|start|play|начать/i.test(b.textContent || ""));
            if (startBtn) startBtn.click();
          } catch (_) {}

          const sampleCanvas = (c) => {
            try {
              const ctx = c.getContext("2d");
              if (!ctx || c.width <= 0 || c.height <= 0) return null;
              const data = ctx.getImageData(0, 0, c.width, c.height).data;
              const step = Math.max(4, Math.floor((c.width * c.height) / 1400)) * 4;
              const samples = [];
              const cols = new Set();
              for (let i = 0; i < data.length; i += step) {
                const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
                samples.push(r, g, b);
                if (a >= 8) cols.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
              }
              return { samples, uniqueColors: cols.size };
            } catch (_) { return null; }
          };

          const firstCvs = document.querySelector("canvas");
          const before = firstCvs ? sampleCanvas(firstCvs) : null;

          // Зажимаем клавиши движения и действия на 380 мс, как реальный игрок
          const testKeys = [
            { key: "w", code: "KeyW" },
            { key: "ArrowUp", code: "ArrowUp" },
            { key: "ArrowRight", code: "ArrowRight" },
            { key: " ", code: "Space" }
          ];
          try {
            testKeys.forEach((tk) => window.dispatchEvent(new KeyboardEvent("keydown", { key: tk.key, code: tk.code, bubbles: true })));
          } catch (_) {}

          return new Promise((res) => {
            setTimeout(() => {
              try {
                testKeys.forEach((tk) => window.dispatchEvent(new KeyboardEvent("keyup", { key: tk.key, code: tk.code, bubbles: true })));
              } catch (_) {}
              const cvs = Array.from(document.querySelectorAll("canvas"));
              for (let idx = 0; idx < Math.min(cvs.length, 4); idx++) {
                const c = cvs[idx];
                const after = sampleCanvas(c);
                const info = {
                  w: c.width,
                  h: c.height,
                  uniqueColors: after ? after.uniqueColors : 0,
                  nonEmpty: Boolean(after && after.uniqueColors >= 2)
                };
                if (idx === 0 && before && after && before.samples.length === after.samples.length && before.samples.length > 0) {
                  let diffPx = 0;
                  const totalPx = before.samples.length / 3;
                  for (let j = 0; j < before.samples.length; j += 3) {
                    const d = Math.abs(before.samples[j] - after.samples[j]) + Math.abs(before.samples[j + 1] - after.samples[j + 1]) + Math.abs(before.samples[j + 2] - after.samples[j + 2]);
                    if (d > 18) diffPx++;
                  }
                  out.changedPct = Math.round((diffPx / totalPx) * 100);
                }
                out.canvases.push(info);
              }
              res(out);
            }, 420);
          });
        })()`, true);
      } catch (e) {
        errors.push(`Ошибка выполнения диагностики: ${(e && e.message) || e}`);
      }
    }

    // Делаем реальный скриншот запущенной игры/страницы прямо из скрытой песочницы!
    if (!win.isDestroyed()) {
      try {
        const capImg = await win.webContents.capturePage();
        if (capImg && !capImg.isEmpty()) {
          const sz = capImg.getSize();
          const resized = sz.width > 640 ? capImg.resize({ width: 640 }) : capImg;
          const jpg = resized.toJPEG(78);
          if (jpg && jpg.length > 200) {
            previewDataUrl = `data:image/jpeg;base64,${jpg.toString("base64")}`;
          }
        }
      } catch (_) {}
    }

    if (domCheck && Array.isArray(domCheck.jsErrors)) {
      for (const je of domCheck.jsErrors) {
        if (je && !errors.includes(je)) errors.push(je);
      }
    }
    if (domCheck && typeof domCheck.changedPct === "number") {
      canvasChangedPct = domCheck.changedPct;
    }

    const canvasInfo = (domCheck && Array.isArray(domCheck.canvases)) ? domCheck.canvases : [];
    const hasBlankCanvas = canvasInfo.length > 0 && canvasInfo.every((c) => !c.nonEmpty);
    if (hasBlankCanvas) {
      errors.push(`Canvas (${canvasInfo[0].w}×${canvasInfo[0].h}) пустой или однотонный — графика не отрисовалась на старте.`);
    }
    if (domCheck && domCheck.textLen === 0 && canvasInfo.length === 0) {
      errors.push("Страница отрендерилась полностью пустой (нет ни текста, ни canvas).");
    }

    const ok = errors.length === 0;
    const canvasDesc = canvasInfo.length
      ? canvasInfo.map((c) => `${c.w}×${c.h} (${c.nonEmpty ? `отрисован, ~${c.uniqueColors} цветов` : "ПУСТОЙ!"})`).join(", ")
      : "без canvas";
    const reactNote = typeof canvasChangedPct === "number"
      ? ` · реакция кадра на клавиши (W/стрелки/Space): ${canvasChangedPct}%${canvasChangedPct === 0 ? " ⚠️ ВНИМАНИЕ: кадр НЕ изменился при нажатии клавиш — возможно, игрок застрял в стене или управление не работает!" : ""}`
      : "";
    const visualNote = previewDataUrl
      ? "\nК этому сообщению прикреплён РЕАЛЬНЫЙ СКРИНШОТ из песочницы — внимательно осмотри его глазами! Если картинка сломана, игрок в стене или выглядит бедно — исправь код через edit_file и проверь снова."
      : "";
    const summaryText = ok
      ? `✅ Автопроверка HTML/JS (${name}): 0 ошибок в консоли, canvas: ${canvasDesc}${reactNote}.${visualNote}`
      : `❌ Автопроверка HTML/JS (${name}) нашла проблемы (${errors.length}):\n- ${errors.join("\n- ")}\nИсправь эти ошибки через edit_file (или [PC_FILE]) и снова вызови verify_code!${visualNote}`;
    return { ok, errors, warnings, canvasInfo, canvasChangedPct, previewDataUrl, summaryText };
  } catch (e) {
    return {
      ok: false,
      errors: [String((e && e.message) || e)],
      warnings,
      canvasInfo: [],
      canvasChangedPct: null,
      previewDataUrl: "",
      summaryText: `❌ Ошибка песочницы verify_code: ${(e && e.message) || e}`
    };
  } finally {
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch (_) {}
    }
  }
}

let agentProGlobalAbort = false;
let agentProEscRegistered = false;
let agentProRunStartBal = null;
let agentProHudWin = null;
let agentProHudHideTimer = null;
let agentProCurrentStep = 1;

const DEFAULT_AGENT_PRO_CONFIG = {
  smoothMouse: true,
  mouseSpeed: "medium",
  showKeyOverlay: true,
  showFloatingHud: true,
  hudPosition: "br",
  hudOpacity: 92,
  maxSteps: 0,
  focusChatOnDone: false,
  orchestratorMode: "off",
  autoVisionEyes: true,
  proModel: "routerai:openai/gpt-6.1-terra",
  visionModel: "routerai:deepseek/deepseek-v4.1-flash-1214"
};

const VALID_ORCH_PRO_MODELS = [
  "routerai:openai/gpt-6.1-terra",
  "routerai:google/gemini-3.8-flash",
  "routerai:anthropic/claude-sonnet-5.5",
  "routerai:qwen/qwen4-35b-a3b"
];
const VALID_ORCH_VISION_MODELS = [
  "routerai:deepseek/deepseek-v4.1-flash-1214",
  "routerai:deepseek/deepseek-v4.1-flash-1017",
  "routerai:qwen/qwen4-35b-a3b",
  "routerai:google/gemini-3.8-flash"
];

function getAgentProConfigNormalized() {
  const raw = (appConfig && appConfig.agentProConfig && typeof appConfig.agentProConfig === "object") ? appConfig.agentProConfig : {};
  const d = DEFAULT_AGENT_PRO_CONFIG;
  return {
    smoothMouse: raw.smoothMouse !== false,
    mouseSpeed: ["slow", "medium", "fast"].includes(raw.mouseSpeed) ? raw.mouseSpeed : d.mouseSpeed,
    showKeyOverlay: raw.showKeyOverlay !== false,
    showFloatingHud: raw.showFloatingHud !== false,
    hudPosition: ["br", "bl", "tr", "tl"].includes(raw.hudPosition) ? raw.hudPosition : d.hudPosition,
    hudOpacity: (typeof raw.hudOpacity === "number" && isFinite(raw.hudOpacity)) ? Math.max(60, Math.min(100, Math.round(raw.hudOpacity))) : d.hudOpacity,
    maxSteps: [0, 10, 16, 25, 50].includes(Number(raw.maxSteps)) ? Number(raw.maxSteps) : d.maxSteps,
    focusChatOnDone: Boolean(raw.focusChatOnDone),
    orchestratorMode: ["off", "economy", "smart"].includes(raw.orchestratorMode) ? raw.orchestratorMode : d.orchestratorMode,
    autoVisionEyes: raw.autoVisionEyes !== false,
    proModel: VALID_ORCH_PRO_MODELS.includes(raw.proModel) ? raw.proModel : d.proModel,
    visionModel: VALID_ORCH_VISION_MODELS.includes(raw.visionModel) ? raw.visionModel : d.visionModel
  };
}

function getShortModelDisplayName(modelId) {
  const s = String(modelId || "");
  if (s.includes("deepseek-v4.1-flash")) return "DeepSeek V4.1 Flash";
  if (s.includes("qwen4-35b")) return "Qwen4 35B A3B";
  if (s.includes("gemini-3.8-flash")) return "Gemini 3.8 Flash";
  if (s.includes("gpt-6.1-terra")) return "GPT-6.1 Terra";
  if (s.includes("claude-sonnet-5.5")) return "Claude Sonnet 5.5";
  if (s.includes("gemini-4-neon")) return "Gemini 4 Neon";
  return s.replace(/^routerai:|^custom:/i, "").split("/").pop() || s;
}

function getModelCapabilities(modelId) {
  const raw = String(modelId || "").trim();
  const low = raw.toLowerCase();
  if (!low) {
    return { supportsTools: true, supportsVision: true, supportsReasoning: false, supportsTemperature: true, contextLength: 128000 };
  }
  if (low.startsWith("routerai:")) {
    const hit = Array.isArray(routerModelsCache.items)
      ? routerModelsCache.items.find((x) => x && x.id === raw)
      : null;
    if (hit) {
      return {
        supportsTools: hit.supportsTools !== false,
        supportsVision: Boolean(hit.supportsVision),
        supportsReasoning: Boolean(hit.supportsReasoning),
        supportsTemperature: hit.supportsTemperature !== false,
        contextLength: Number(hit.contextLength) || 128000
      };
    }
    const noTemp = /(?:^|\/)(?:o1|o3|o4)(?:\b|-)|openai\/o[134]/i.test(low);
    const noTools = /deepseek-r1-distill-qwen-1\.5b|gemma-2|mistral-7b-instruct:free/i.test(low);
    return {
      supportsTools: !noTools,
      supportsVision: modelSupportsVisionById(raw),
      supportsReasoning: /\br1\b|reason|think|qwq|o[134](?:\b|-)/i.test(low),
      supportsTemperature: !noTemp,
      contextLength: 128000
    };
  }
  if (low.startsWith("custom:")) {
    const cid = raw.slice("custom:".length);
    const cp = (Array.isArray(appConfig.customProviders) ? appConfig.customProviders : []).find((p) => p && p.id === cid);
    const mName = String((cp && cp.model) || "").toLowerCase();
    const isOllama = Boolean(cp && /127\.0\.0\.1:11434|localhost:11434/i.test(String(cp.apiUrl || "")));
    return {
      supportsTools: !isOllama,
      supportsVision: modelSupportsVisionById(raw),
      supportsReasoning: /\br1\b|reason|think|qwq|o[134](?:\b|-)/i.test(mName),
      supportsTemperature: !/(?:^|\/)(?:o1|o3|o4)(?:\b|-)/i.test(mName),
      contextLength: 128000
    };
  }
  // Прямой Google Gemini API
  const isGemma = /gemma/i.test(low);
  return {
    supportsTools: !isGemma,
    supportsVision: !/gemma-2/i.test(low),
    supportsReasoning: /2\.5|3\.|4\.|thinking/i.test(low),
    supportsTemperature: true,
    contextLength: 1000000
  };
}

function modelSupportsVisionById(modelId) {
  const raw = String(modelId || "").trim();
  const low = raw.toLowerCase();
  if (!low) return true;
  if (low.startsWith("routerai:") && Array.isArray(routerModelsCache.items)) {
    const hit = routerModelsCache.items.find((x) => x && x.id === raw);
    if (hit && typeof hit.supportsVision === "boolean") return hit.supportsVision;
  }
  if (low.startsWith("custom:")) {
    const cid = raw.slice("custom:".length);
    const cp = (Array.isArray(appConfig.customProviders) ? appConfig.customProviders : []).find((p) => p && p.id === cid);
    const mName = String((cp && cp.model) || "").toLowerCase();
    return /vl\b|vision|llava|minicpm|pixtral|moondream|gemma3|llama3\.2-vision|qwen.*vl|gpt-4o|gpt-5|gpt-6|claude-3|claude-4|claude-5|gemini/i.test(mName);
  }
  if (!low.startsWith("routerai:")) {
    // Прямые модели Google AI Studio (Gemini / Gemma 3) — Gemini с Vision, текстовые старые Gemma 2 без
    return !/gemma-2/i.test(low);
  }
  // RouterAI: известные текстовые модели без Vision
  if (/deepseek-r1|deepseek-chat|deepseek-reasoner|deepseek-v3(?!\.2-vl)|qwen3-coder|codestral|mistral-small-24b/i.test(low)) {
    return false;
  }
  return true;
}

function isExpensiveModelId(modelId) {
  const low = String(modelId || "").toLowerCase();
  return /claude-sonnet|claude-opus|gpt-6|gpt-5|gpt-4\.5|gemini-4|gemini-3\.8|o3-|o1-/i.test(low);
}

function selectAgentProOrchestratorRoute(requestedModel, effectiveMessages, apCfg) {
  const mode = apCfg && apCfg.orchestratorMode ? apCfg.orchestratorMode : "off";
  if (mode === "off") return null;
  const routerKey = (appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY;
  if (!routerKey) return null;

  const list = Array.isArray(effectiveMessages) ? effectiveMessages : [];
  const lastMsg = list[list.length - 1] || {};
  const firstMsg = list[0] || {};
  const lastText = String(lastMsg.text || "");
  const firstText = String(firstMsg.text || "");
  const isObs = lastText.startsWith("[РЕЗУЛЬТАТ С ПК") || lastText.startsWith("[РЕЗУЛЬТАТ ВЫПОЛНЕНИЯ");
  const isWrapUp = lastText.startsWith("[ДОСТИГНУТ ЛИМИТ ШАГОВ");
  const isExpPrimary = isExpensiveModelId(requestedModel);
  const isLocalCustom = String(requestedModel || "").startsWith("custom:");
  const fastModelId = "routerai:deepseek/deepseek-v4.1-flash-1214";

  const hasErrorsOrStuck = /АНТИ-ЗАЦИКЛИВАНИЕ|КЛИК ЗАБЛОКИРОВАН|ОШИБКА|Command failed|HTTP 40[0-9]|HTTP 50[0-9]|console\.error|Uncaught|TypeError|SyntaxError|ReferenceError|клавиши:\s*0%|чёрн|пустой экран|не найден на экране|видео YouTube уже просмотрено/i.test(lastText);
  // Детект скрытого зацикливания: если 2 последних ответа ассистента содержат одинаковый вызов (например повторный fetch_url или mouse_click в ту же точку)
  let hasRepeatedAction = false;
  if (isObs && list.length >= 4) {
    const prevAsst = list.filter((m) => m && m.role === "assistant").slice(-2);
    if (prevAsst.length === 2) {
      const normAct = (t) => {
        const m = String(t || "").match(/\[PC_ACTIONS\]([\s\S]*?)\[\/PC_ACTIONS\]/i);
        return m ? m[1].replace(/\s+/g, "").slice(0, 220) : "";
      };
      const a1 = normAct(prevAsst[0].text);
      const a2 = normAct(prevAsst[1].text);
      if (a1 && a1 === a2) hasRepeatedAction = true;
    }
  }
  const isHeavyCodingTask = /(?:напиши|сделай|создай)\s+(?:мне\s+)?(?:игр|код|приложен|программ|скрипт|сайт|калькулятор|пакман|дум|doom|quake|змейк|тетрис|шахмат|арканоид|карт|бот|сервер)|исправь\s+баг|отлад/i.test(firstText);
  const isNuancedSelectTask = /не\s+смотрел|непросмотрен|ещё\s+не\s+видел|выбери\s+(лучш|сам|нов|подходящ)|сравни\s+|отфильтр|самый\s+(дешёв|выгодн|высок|свеж|нов)/i.test(firstText);
  const isScreenSelectionObs = isObs && lastText.includes("📸 Снимок экрана") && !/Во весь экран \(f\)|Выход из полноэкранного режима/i.test(lastText);

  // Режим ЭКОНОМИЯ (или УМНЫЙ на дорогой основной модели):
  // Рутинные промежуточные шаги (чтение выдачи поиска, клики, навигация без ошибок) отдаём быстрой дешёвой Flash-модели (~0,02 ₽),
  // а дорогая модель пользователя решает старт, сложные ошибки и финальный ответ!
  if (isExpPrimary && isObs && !isWrapUp && !hasErrorsOrStuck && !hasRepeatedAction && requestedModel !== fastModelId) {
    return {
      modelId: fastModelId,
      role: mode === "economy" ? "💰 Экономный шаг" : "⚡ Быстрый шаг",
      modelLabel: getShortModelDisplayName(fastModelId)
    };
  }

  // Режим УМНЫЙ на дешёвой/локальной модели:
  // Усиливаем модель на сложных инженерных шагах (написание сложного кода/задачи на 1-м шаге, 1-я ошибка/зацикливание, сложный визуальный выбор).
  if (mode === "smart" && !isExpPrimary && !isWrapUp) {
    const proId = apCfg.proModel || "routerai:openai/gpt-6.1-terra";
    if (proId && proId !== requestedModel) {
      const needVisualChoice = isNuancedSelectTask && isScreenSelectionObs && !isLocalCustom && modelSupportsVisionById(proId);
      const needProNow = hasErrorsOrStuck || hasRepeatedAction || needVisualChoice || (!isObs && list.length <= 2 && isHeavyCodingTask && !isLocalCustom);
      if (needProNow) {
        return {
          modelId: proId,
          role: (hasErrorsOrStuck || hasRepeatedAction) ? "🧠 Усиленная отладка" : (needVisualChoice ? "🧠 Умный визуальный выбор" : "🧠 Усиленная генерация"),
          modelLabel: getShortModelDisplayName(proId)
        };
      }
    }
  }

  return null;
}

const visionSidecarCache = new Map();
function makeVisionSidecarCacheKey(visId, images) {
  const h = crypto.createHash("sha1");
  h.update(String(visId || ""));
  for (const img of (images || []).slice(0, 2)) {
    h.update("|");
    h.update(String(img || ""));
  }
  return h.digest("hex");
}

async function describeImagesWithVisionSidecar(images, contextHint, apCfg, signal) {
  const apiKey = (appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY;
  const apiUrl = (appConfig.deepseekApiUrl || "").trim() || DEFAULT_DEEPSEEK_URL;
  if (!apiKey || !Array.isArray(images) || !images.length) return "";
  const visId = String((apCfg && apCfg.visionModel) || "routerai:deepseek/deepseek-v4.1-flash-1214").replace(/^routerai:/i, "");
  const cacheKey = makeVisionSidecarCacheKey(visId, images);
  if (visionSidecarCache.has(cacheKey)) {
    const cached = visionSidecarCache.get(cacheKey);
    visionSidecarCache.delete(cacheKey);
    visionSidecarCache.set(cacheKey, cached);
    return cached;
  }
  const content = [
    {
      type: "text",
      text: `You are precise Vision-eyes for a text AI agent. Describe the screenshot concisely in Russian (max 12 lines):\n1) Active app/site/game and key visible data (numbers, headings, tables).\n2) For sandbox game/page: check for blank/black screen, stuck player, broken layout.\n3) If blue coordinate grid & red crosshair ⊕ are visible: state crosshair position and key visible buttons/tabs.\nStep context: ${String(contextHint || "").slice(0, 260)}`
    }
  ];
  for (const imgUrl of images.slice(0, 2)) {
    if (imgUrl) content.push({ type: "image_url", image_url: { url: imgUrl } });
  }
  try {
    const resp = await fetch(apiUrl, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: visId,
        messages: [{ role: "user", content }],
        temperature: 0.15,
        max_tokens: 550,
        reasoning: { enabled: false }
      })
    });
    if (!resp.ok) return "";
    const data = await resp.json().catch(() => null);
    const txt = String(data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "").trim();
    if (txt) {
      visionSidecarCache.set(cacheKey, txt);
      if (visionSidecarCache.size > 16) {
        const oldestKey = visionSidecarCache.keys().next().value;
        visionSidecarCache.delete(oldestKey);
      }
    }
    return txt;
  } catch (_) {
    return "";
  }
}

function getAgentProMouseMoveMs() {
  const cfg = getAgentProConfigNormalized();
  if (!cfg.smoothMouse) return 0;
  if (cfg.mouseSpeed === "slow") return 420;
  if (cfg.mouseSpeed === "fast") return 90;
  return 200;
}

function isAgentChatCoveredOrHidden() {
  if (!agentWin || agentWin.isDestroyed()) return true;
  try {
    if (!agentWin.isVisible() || agentWin.isMinimized()) return true;
    return !agentWin.isFocused();
  } catch (_) {
    return true;
  }
}

function ensureAgentProHudWindow() {
  if (agentProHudWin && !agentProHudWin.isDestroyed()) return agentProHudWin;
  const wa = screen.getPrimaryDisplay().workArea;
  const cfg = getAgentProConfigNormalized();
  const w = 360, h = 152;
  const pad = 12;
  const x = (cfg.hudPosition === "bl" || cfg.hudPosition === "tl") ? (wa.x + pad) : (wa.x + wa.width - w - pad);
  const y = (cfg.hudPosition === "tr" || cfg.hudPosition === "tl") ? (wa.y + pad) : (wa.y + wa.height - h - pad);
  agentProHudWin = new BrowserWindow({
    x,
    y,
    width: w,
    height: h,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  agentProHudWin.setAlwaysOnTop(true, "screen-saver");
  agentProHudWin.setIgnoreMouseEvents(true, { forward: true });
  agentProHudWin.webContents.on("before-input-event", (_e, input) => {
    if (input && input.type === "keyDown" && input.key === "Escape") {
      if (agentProEscRegistered) {
        triggerAgentProEmergencyStop();
      } else if (agentProHudInteractive) {
        hideAgentProHudNow();
      }
    }
  });
  agentProHudWin.loadFile(path.join(__dirname, "ui", "agent-pro-hud.html"));
  agentProHudWin.on("closed", () => { agentProHudWin = null; });
  return agentProHudWin;
}

let agentProHudInteractive = false;
let agentProHudSize = { w: 360, h: 152 };
let agentProLastAppHwnd = 0;
let agentProLastActionType = "";
let agentProLastAppTitle = "";
let agentProQuietFinish = false;

function isIgnoredOverlayWindow(w) {
  if (!w) return true;
  if (w.overlay === true) return true;
  const t = String(w.title || "");
  const p = String(w.process || "");
  if (/deepseek assistant|vektor|touchmonitor|textinputhost/i.test(p)) return true;
  if (/^program manager$|^deskdisplayhost$|агент pro hud|klip overlay|^vektor ai/i.test(t.trim())) return true;
  return false;
}

function pickBestAppWindow(wins, targetQuery = "") {
  const list = Array.isArray(wins) ? wins : [];
  const q = String(targetQuery || "").trim();
  if (q && q !== "active" && q !== "primary") {
    const ql = q.toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, "");
    const byNum = /^\d+$/.test(q) ? Number(q) : 0;
    const hit = list.find((w) =>
      (byNum && Number(w.hwnd) === byNum)
      || String(w.title || "").toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, "").includes(ql)
      || String(w.process || "").toLowerCase().includes(ql)
    );
    if (hit) return hit;
  }
  const realWins = list.filter((w) => !isIgnoredOverlayWindow(w));
  const activeReal = realWins.find((w) => w.active && !w.minimized);
  if (activeReal) return activeReal;
  if (agentProLastAppHwnd) {
    const lastWin = realWins.find((w) => Number(w.hwnd) === Number(agentProLastAppHwnd) && !w.minimized);
    if (lastWin) return lastWin;
  }
  const firstVisibleReal = realWins.find((w) => !w.minimized);
  if (firstVisibleReal) return firstVisibleReal;
  return realWins[0] || null;
}

function positionAgentProHudWindow(wOverride, hOverride) {
  if (!agentProHudWin || agentProHudWin.isDestroyed()) return;
  const wa = screen.getPrimaryDisplay().workArea;
  const cfg = getAgentProConfigNormalized();
  const w = Math.max(320, Math.min(440, Math.round(Number(wOverride || agentProHudSize.w || 360))));
  const h = Math.max(140, Math.min(Math.min(460, wa.height - 40), Math.round(Number(hOverride || agentProHudSize.h || 152))));
  agentProHudSize = { w, h };
  const pad = 12;
  const x = (cfg.hudPosition === "bl" || cfg.hudPosition === "tl") ? (wa.x + pad) : (wa.x + wa.width - w - pad);
  const y = (cfg.hudPosition === "tr" || cfg.hudPosition === "tl") ? (wa.y + pad) : (wa.y + wa.height - h - pad);
  try { agentProHudWin.setBounds({ x, y, width: w, height: h }); } catch (_) {}
}

function setAgentProHudInteractive(on, estHeight = 290) {
  agentProHudInteractive = Boolean(on);
  if (!agentProHudWin || agentProHudWin.isDestroyed()) return;
  try {
    if (agentProHudInteractive) {
      agentProHudWin.setIgnoreMouseEvents(false);
      agentProHudWin.setFocusable(true);
      positionAgentProHudWindow(392, estHeight);
    } else {
      agentProHudWin.setIgnoreMouseEvents(true, { forward: true });
      agentProHudWin.setFocusable(false);
      positionAgentProHudWindow(360, 152);
    }
  } catch (_) {}
}

function updateAgentProHud(payload = {}) {
  const cfg = getAgentProConfigNormalized();
  const st = payload.state || "running";
  if (agentProQuietFinish && st === "running") return;
  const isInteractiveState = st === "question" || st === "incomplete" || st === "error";
  const hasKeys = !isInteractiveState && cfg.showKeyOverlay && Array.isArray(payload.keys) && payload.keys.length > 0;
  const showCard = cfg.showFloatingHud && (isAgentChatCoveredOrHidden() || payload.forceShow === true);
  if (!showCard && !hasKeys) {
    if (payload.hideIfHidden && agentProHudWin && !agentProHudWin.isDestroyed() && agentProHudWin.isVisible()) {
      try { agentProHudWin.hide(); } catch (_) {}
    }
    return;
  }
  if (agentProHudHideTimer) {
    clearTimeout(agentProHudHideTimer);
    agentProHudHideTimer = null;
  }
  const win = ensureAgentProHudWindow();
  if (isInteractiveState) {
    const chCount = Array.isArray(payload.choices) ? payload.choices.length : 0;
    const qt = String(payload.questionText || payload.text || "");
    const estH = Math.min(430, Math.max(200, 158 + chCount * 46 + (qt.length > 120 ? 44 : 0)));
    setAgentProHudInteractive(true, estH);
  } else {
    setAgentProHudInteractive(false);
  }
  const msg = {
    position: cfg.hudPosition,
    opacity: cfg.hudOpacity,
    showHudCard: showCard,
    maxSteps: cfg.maxSteps,
    step: typeof payload.step === "number" ? payload.step : agentProCurrentStep,
    state: st,
    questionMode: isInteractiveState ? (payload.questionMode || st) : "",
    text: payload.text,
    questionText: isInteractiveState ? String(payload.questionText || payload.text || "") : "",
    choices: isInteractiveState && Array.isArray(payload.choices) ? payload.choices.slice(0, 5) : [],
    tabId: isInteractiveState ? (payload.tabId || "") : "",
    keys: hasKeys ? payload.keys : undefined,
    keyKind: payload.keyKind || "combo",
    clearKeys: isInteractiveState ? true : payload.clearKeys
  };
  const deliver = () => {
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send("agent-pro-hud-update", msg); } catch (_) {}
    try {
      if (!win.isVisible()) win.showInactive();
      win.setAlwaysOnTop(true, "screen-saver");
    } catch (_) {}
  };
  if (win.webContents.isLoading()) {
    win.webContents.once("did-finish-load", deliver);
  } else {
    deliver();
  }
  if (!isInteractiveState && payload.autoHideMs > 0) {
    agentProHudHideTimer = setTimeout(() => {
      if (agentProHudWin && !agentProHudWin.isDestroyed() && !agentProHudInteractive) {
        try { agentProHudWin.hide(); } catch (_) {}
      }
    }, payload.autoHideMs);
  }
}

function hideAgentProHudNow() {
  if (agentProHudHideTimer) {
    clearTimeout(agentProHudHideTimer);
    agentProHudHideTimer = null;
  }
  setAgentProHudInteractive(false);
  if (agentProHudWin && !agentProHudWin.isDestroyed()) {
    try { agentProHudWin.hide(); } catch (_) {}
  }
}

let agentProEscWatcherProc = null;

function stopAgentProEscWatcher() {
  if (agentProEscWatcherProc) {
    const proc = agentProEscWatcherProc;
    agentProEscWatcherProc = null;
    try { proc.kill(); } catch (_) {}
  }
}

function startAgentProEscWatcher() {
  stopAgentProEscWatcher();
  const exePath = getHelperPath("WinGuiAgent.exe");
  if (!exePath || !fs.existsSync(exePath)) return;
  try {
    const proc = spawn(exePath, ["watch_esc"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    agentProEscWatcherProc = proc;
    let buf = "";
    proc.stdout.on("data", (chunk) => {
      buf += String(chunk || "");
      if (buf.includes("\"esc\":true") && agentProEscRegistered && !agentProGlobalAbort) {
        triggerAgentProEmergencyStop();
      }
    });
    proc.on("error", () => {
      if (agentProEscWatcherProc === proc) agentProEscWatcherProc = null;
    });
    proc.on("exit", () => {
      if (agentProEscWatcherProc === proc) agentProEscWatcherProc = null;
    });
  } catch (_) {}
}

function triggerAgentProEmergencyStop() {
  if (agentProGlobalAbort) return;
  agentProGlobalAbort = true;
  stopAgentProEscWatcher();
  try { globalShortcut.unregister("Escape"); } catch (_) {}
  agentProEscRegistered = false;
  // Обрываем все активные стримы и уведомляем окно F8
  for (const [, ctrl] of activeStreams.entries()) {
    try { ctrl.abort(); } catch (_) {}
  }
  updateAgentProHud({ state: "aborted", text: "Аварийная остановка (Esc)", clearKeys: true, autoHideMs: 2200, forceShow: true });
  if (agentWin && !agentWin.isDestroyed()) {
    try { agentWin.webContents.send("agent-pro-emergency-stop"); } catch (_) {}
    try { bringWindowAboveEverything(agentWin, agentWin.isAlwaysOnTop()); } catch (_) {}
  }
}

function setAgentProGlobalEsc(active) {
  if (active) {
    agentProGlobalAbort = false;
    if (!agentProEscRegistered) {
      let gsOk = false;
      try {
        gsOk = Boolean(globalShortcut.register("Escape", () => {
          triggerAgentProEmergencyStop();
        }));
      } catch (_) {}
      // Дублируем через GetAsyncKeyState(VK_ESCAPE) в WinGuiAgent.exe watch_esc —
      // срабатывает мгновенно из ЛЮБОГО окна Windows (даже прав администратора, игр и когда RegisterHotKey занят)!
      agentProEscRegistered = true;
      startAgentProEscWatcher();
      if (!gsOk) {
        addBreadcrumb("agent-pro", "globalShortcut Escape busy; using Win32 GetAsyncKeyState watcher");
      }
    }
  } else {
    stopAgentProEscWatcher();
    if (agentProEscRegistered) {
      try { globalShortcut.unregister("Escape"); } catch (_) {}
      agentProEscRegistered = false;
    }
  }
}

function runWinGuiAgent(args = [], timeoutMs = 8000) {
  return new Promise((resolve) => {
    const exePath = getHelperPath("WinGuiAgent.exe");
    if (!exePath || !fs.existsSync(exePath)) {
      return resolve({ ok: false, error: "Хелпер WinGuiAgent.exe не найден." });
    }
    execFile(exePath, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      const raw = String(stdout || "").trim();
      if (raw) {
        try {
          return resolve(JSON.parse(raw));
        } catch (_) {}
      }
      resolve({ ok: false, error: String(stderr || (err && err.message) || "Ошибка WinGuiAgent").trim() });
    });
  });
}

function runWinOcrLocate(imagePath, query, offsetX = 0, offsetY = 0, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const psPath = getHelperPath("win-ocr-locate.ps1");
    if (!psPath || !fs.existsSync(psPath)) {
      return resolve({ ok: false, error: "Хелпер win-ocr-locate.ps1 не найден.", matches: [] });
    }
    const qB64 = Buffer.from(String(query || ""), "utf8").toString("base64");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", psPath, "-ImagePath", imagePath, "-QueryB64", qB64, "-OffsetX", String(offsetX), "-OffsetY", String(offsetY)],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const raw = String(stdout || "").trim();
        if (raw) {
          const lines = raw.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
          const lastJson = lines[lines.length - 1] || raw;
          try {
            return resolve(JSON.parse(lastJson));
          } catch (_) {}
        }
        resolve({ ok: false, error: String(stderr || (err && err.message) || "Ошибка OCR-поиска").trim(), matches: [] });
      }
    );
  });
}

function getActiveMonitorPhysBounds(focusWin) {
  let capX = 0, capY = 0, capW = 1920, capH = 1080;
  try {
    const allD = screen.getAllDisplays();
    let chosen = screen.getPrimaryDisplay();
    if (focusWin && typeof focusWin.x === "number") {
      const cx = Math.round(focusWin.x + (focusWin.width || 200) / 2);
      const cy = Math.round(focusWin.y + (focusWin.height || 200) / 2);
      const matchD = allD.find((d) => {
        const sf = d.scaleFactor || 1;
        const px = Math.round(d.bounds.x * sf), py = Math.round(d.bounds.y * sf);
        const pw = Math.round(d.bounds.width * sf), ph = Math.round(d.bounds.height * sf);
        return cx >= px && cx < px + pw && cy >= py && cy < py + ph;
      });
      if (matchD) chosen = matchD;
    }
    const sf = chosen.scaleFactor || 1;
    capX = Math.round(chosen.bounds.x * sf);
    capY = Math.round(chosen.bounds.y * sf);
    capW = Math.round(chosen.bounds.width * sf);
    capH = Math.round(chosen.bounds.height * sf);
  } catch (_) {}
  return { capX, capY, capW, capH };
}

async function executePcAgentAction(action = {}) {
  const type = String(action.type || "").trim().toLowerCase();
  const wsDir = typeof action._workspaceDir === "string" ? action._workspaceDir.trim() : "";
  const resolvePath = (raw) => resolvePcAgentPath(raw, wsDir);
  addBreadcrumb("pc-agent", `${type} ${String(action.path || action.from || action.command || action.url || action.query || action.text || action.combo || "").slice(0, 60)}`);

  // Единая строгая валидация имени и обязательных полей инструмента (кроме легаси-алиасов hide_self)
  if (type !== "dismiss_self" && type !== "close_self") {
    const val = agentToolsSchema.validateToolCallArgs(type, action);
    if (!val.ok) {
      return {
        ok: false,
        validationError: true,
        type,
        error: val.error,
        hint: val.hint || ""
      };
    }
  }

  if (agentProGlobalAbort && ["mouse_click", "mouse_move", "mouse_scroll", "type_text", "hotkey", "wait", "window_focus", "open_app", "open_url", "screen_observe", "ui_tree", "click_text", "find_text"].includes(type)) {
    return { ok: false, aborted: true, type, error: "Остановлено пользователем (Esc)." };
  }

  // Когда Агент Pro управляет браузером/экраном, сворачиваем окно чата F8 (если оно раскрыто/закреплено поверх всех),
  // чтобы оно не перекрывало браузер и не попадало на скриншоты — управление берёт на себя компактный HUD в углу!
  if (
    agentProEscRegistered
    && ["open_url", "open_app", "window_focus", "screen_observe", "click_text", "find_text", "mouse_click", "mouse_move", "mouse_scroll"].includes(type)
    && agentWin && !agentWin.isDestroyed() && agentWin.isVisible() && !agentWin.isMinimized()
  ) {
    try {
      agentWin.minimize();
      await new Promise((r) => setTimeout(r, 90));
    } catch (_) {}
  }

  try {
    if (type === "write_file" || type === "append_file") {
      const fullPath = resolvePath(action.path);
      if (isProtectedSystemPath(fullPath)) {
        return { ok: false, error: `Запрещено изменять системную папку: ${fullPath}` };
      }
      const content = String(action.content !== undefined ? action.content : "");
      if (Buffer.byteLength(content, "utf8") > 4 * 1024 * 1024) {
        return { ok: false, error: "Файл слишком большой (лимит 4 МБ)." };
      }
      // Защита от галлюцинаций-заглушек: не позволяем модели перезаписать файл строкой «/* код записан */» или пустышкой
      const trimmedC = content.trim();
      const looksLikeStub =
        /^\s*(?:\/\*[\s\S]*?(?:код записан|остальной код|без изменений|содержимое файла)[\s\S]*?\*\/|\/\/.*(?:код записан|остальной код|без изменений).*|#\s*(?:код записан|остальной код|без изменений).*|\.\.\.|\[код.*?\])\s*$/i.test(trimmedC) ||
        (trimmedC.length < 90 && /\/\*\s*код записан\b/i.test(trimmedC));
      if (type === "write_file" && looksLikeStub) {
        return {
          ok: false,
          stubRejected: true,
          error: "ИИ вывел заглушку вместо полного кода файла — перезапись отменена, исходный файл сохранён."
        };
      }
      const existed = fs.existsSync(fullPath);
      let prevBuf = null;
      if (existed) {
        try {
          const st = fs.statSync(fullPath);
          if (st.isDirectory()) return { ok: false, error: "Указанный путь является папкой, а не файлом." };
          if (st.size <= 4 * 1024 * 1024) prevBuf = fs.readFileSync(fullPath);
        } catch (_) {}
      }
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      const isDocxTarget = /\.docx$/i.test(fullPath);
      const isRtfTarget = /\.rtf$/i.test(fullPath);
      const isXlsxTarget = /\.xlsx$/i.test(fullPath);
      const isPptxTarget = /\.pptx$/i.test(fullPath);
      let officeSummary = "";
      if (type === "write_file" && isDocxTarget && !content.startsWith("PK")) {
        const docxBuf = buildDocxBufferFromMarkdown(content);
        fs.writeFileSync(fullPath, docxBuf);
        const isGost = /\[(right|center|justify|sign)\]/i.test(content);
        officeSummary = isGost
          ? "Скомпилирован валидный OOXML .docx (ГОСТ: Times New Roman 14pt, A4, поля 30/15/20/20 мм, теги выравнивания и подписи применены)."
          : "Скомпилирован валидный OOXML .docx (Calibri 11pt, A4).";
      } else if (type === "write_file" && isXlsxTarget && !content.startsWith("PK")) {
        const xlsxBuf = buildXlsxBufferFromText(content);
        fs.writeFileSync(fullPath, xlsxBuf);
        officeSummary = "Скомпилирован валидный OOXML .xlsx (формулы записаны в <f>, числа и % в числовом формате Excel; проверить содержимое можно через read_file).";
      } else if (type === "write_file" && isPptxTarget && !content.startsWith("PK")) {
        const pptxBuf = buildPptxBufferFromMarkdown(content);
        fs.writeFileSync(fullPath, pptxBuf);
        officeSummary = "Скомпилирован валидный OOXML .pptx (слайды, списки и таблицы).";
      } else if (type === "write_file" && isRtfTarget && !/^\s*\{\\rtf/i.test(content)) {
        const rtfBuf = buildRtfBufferFromMarkdown(content);
        fs.writeFileSync(fullPath, rtfBuf);
        officeSummary = "Скомпилирован валидный .rtf (Times New Roman 14pt, кириллица).";
      } else if (type === "append_file" && existed) {
        let bomHead = prevBuf ? prevBuf.subarray(0, 3) : null;
        if (!bomHead) {
          try {
            const fd = fs.openSync(fullPath, "r");
            const tmp = Buffer.alloc(3);
            const n = fs.readSync(fd, tmp, 0, 3, 0);
            fs.closeSync(fd);
            bomHead = tmp.subarray(0, n);
          } catch (_) {}
        }
        if (bomHead && bomHead.length >= 2 && bomHead[0] === 0xFF && bomHead[1] === 0xFE) {
          fs.appendFileSync(fullPath, Buffer.from(content, "utf16le"));
        } else if (bomHead && bomHead.length >= 2 && bomHead[0] === 0xFE && bomHead[1] === 0xFF) {
          fs.appendFileSync(fullPath, encodeUtf16BeBody(content));
        } else {
          fs.appendFileSync(fullPath, content, "utf8");
        }
      } else {
        const needsPsBom = /\.(?:ps1|psm1|psd1)$/i.test(fullPath) && /[^\x00-\x7F]/.test(content) && !content.startsWith("\uFEFF");
        fs.writeFileSync(fullPath, needsPsBom ? ("\uFEFF" + content) : content, "utf8");
      }
      const undoId = `pcu_${++pcUndoSeq}_${Date.now()}`;
      pcAgentUndoMap.set(undoId, { kind: "write", path: fullPath, existed, prevBuf });
      if (pcAgentUndoMap.size > 200) {
        const oldest = pcAgentUndoMap.keys().next().value;
        pcAgentUndoMap.delete(oldest);
      }
      const bytes = fs.statSync(fullPath).size;
      let opened = false;
      let openSkippedReason = "";
      const wantOpen = action.open === true || action.open === "true";
      // По умолчанию созданные файлы/документы НЕ открываются автоматически — только если пользователь включил «Открывать файл при создании»
      const autoOpenAllowed = /\.(html?|svg|pdf|png|jpe?g|webp|gif|docx?|xlsx?|pptx?|rtf|odt)$/i.test(fullPath);
      if (wantOpen && Boolean(appConfig.autoOpenCreatedFiles) && autoOpenAllowed) {
        try {
          const errMsg = await shell.openPath(fullPath);
          opened = !errMsg;
        } catch (_) {}
      } else if (wantOpen && !appConfig.autoOpenCreatedFiles) {
        openSkippedReason = "autoOpenCreatedFiles выключено в настройках пользователя; вызови open_file явно, если нужно открыть файл.";
      }
      return {
        ok: true,
        type,
        path: fullPath,
        name: path.basename(fullPath),
        bytes,
        sizeText: formatBytesHuman(bytes),
        created: !existed,
        opened,
        ...(officeSummary ? { summaryText: officeSummary } : {}),
        ...(openSkippedReason ? { openSkippedReason } : {}),
        undoId
      };
    }

    if (type === "read_file") {
      const fullPath = resolvePath(action.path);
      if (!fs.existsSync(fullPath)) {
        return { ok: false, type, path: fullPath, error: `Файл не найден: ${fullPath}`, hint: "Проверь путь через list_dir или find_files." };
      }
      const st = fs.statSync(fullPath);
      if (st.isDirectory()) {
        return { ok: false, type, path: fullPath, error: "Это папка, используй list_dir или find_files." };
      }
      if (st.size > 12 * 1024 * 1024) {
        return { ok: false, type, path: fullPath, error: `Файл слишком большой для read_file (${formatBytesHuman(st.size)}).`, hint: "Используй grep_search или run_command для выборки из файлов >12 МБ." };
      }
      const buf = fs.readFileSync(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      let rawText = "";
      let extractedFormat = "";
      let detectedEncoding = "";
      let extraHint = "";

      if ([".docx", ".xlsx", ".pptx", ".rtf", ".pdf"].includes(ext)) {
        const v42 = getV42Tools();
        const isZipMagic = buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4B;
        if (ext === ".docx" || ext === ".xlsx" || ext === ".pptx") {
          let extracted = "";
          if (isZipMagic) {
            try {
              if (ext === ".docx") extracted = v42.extractTextFromDocx(buf);
              else if (ext === ".xlsx") extracted = v42.extractTextFromXlsx(buf);
              else if (ext === ".pptx") extracted = v42.extractTextFromPptx(buf);
            } catch (_) {
              extracted = "";
            }
          }
          if (extracted && extracted.trim()) {
            rawText = extracted;
            extractedFormat = ext.slice(1);
          } else {
            const dec = !isZipMagic ? decodeTextBuffer(buf, 8192) : { ok: false, binary: true };
            if (dec.ok && dec.text.trim()) {
              rawText = dec.text;
              extractedFormat = "text-fallback";
              detectedEncoding = dec.encoding;
              extraHint = `Внимание: файл ${path.basename(fullPath)} не является валидным OOXML/ZIP-архивом, но содержит текст — прочитан как обычный текст (${dec.encoding}).`;
            } else {
              return {
                ok: false,
                type,
                path: fullPath,
                error: `Файл ${ext} повреждён или пуст (не является валидным OOXML/ZIP-архивом): ${path.basename(fullPath)} (${formatBytesHuman(buf.length)}).`,
                hint: `Пересоздай документ через write_file (встроенный компилятор сам соберёт валидный ${ext}).`
              };
            }
          }
        } else if (ext === ".rtf") {
          const headStr = buf.subarray(0, 64).toString("latin1");
          let extracted = "";
          if (/^\s*\{\\rtf/i.test(headStr)) {
            try { extracted = v42.extractTextFromRtf(buf); } catch (_) { extracted = ""; }
          }
          if (extracted && extracted.trim()) {
            rawText = extracted;
            extractedFormat = "rtf";
          } else {
            const dec = decodeTextBuffer(buf, 8192);
            if (dec.ok && dec.text.trim()) {
              rawText = dec.text;
              extractedFormat = "text-fallback";
              detectedEncoding = dec.encoding;
            } else {
              return {
                ok: false,
                type,
                path: fullPath,
                error: `Файл .rtf повреждён или пуст: ${path.basename(fullPath)} (${formatBytesHuman(buf.length)}).`
              };
            }
          }
        } else if (ext === ".pdf") {
          let extracted = "";
          try { extracted = v42.extractTextFromPdf(buf); } catch (_) { extracted = ""; }
          if (extracted && extracted.trim()) {
            rawText = extracted;
            extractedFormat = "pdf";
          } else {
            return {
              ok: false,
              type,
              path: fullPath,
              error: `Не удалось извлечь текст из PDF ${path.basename(fullPath)} (возможно, файл содержит только сканы/изображения или повреждён).`
            };
          }
        }
      } else {
        const dec = decodeTextBuffer(buf, 8192);
        if (!dec.ok) {
          return { ok: false, type, path: fullPath, error: `Файл ${path.basename(fullPath)} является бинарным (${formatBytesHuman(buf.length)}), а не текстовым.` };
        }
        rawText = dec.text;
        detectedEncoding = dec.encoding;
      }

      const allLines = rawText.split(/\r?\n/);
      const totalLines = allLines.length;
      const reqStart = Number.isInteger(Number(action.start_line)) && Number(action.start_line) > 0
        ? Math.min(totalLines, Number(action.start_line))
        : 1;
      const defaultMaxLines = 400;
      const reqEnd = Number.isInteger(Number(action.end_line)) && Number(action.end_line) >= reqStart
        ? Math.min(totalLines, Number(action.end_line))
        : Math.min(totalLines, reqStart + defaultMaxLines - 1);

      const maxChars = 44000;
      const numbered = [];
      let charsUsed = 0;
      let actualEnd = reqStart - 1;
      let hitCharLimit = false;
      for (let ln = reqStart; ln <= reqEnd; ln++) {
        const lineStr = `${ln}: ${allLines[ln - 1]}`;
        if (charsUsed + lineStr.length + 1 > maxChars && numbered.length > 0) {
          hitCharLimit = true;
          break;
        }
        numbered.push(lineStr);
        charsUsed += lineStr.length + 1;
        actualEnd = ln;
      }
      const truncated = actualEnd < totalLines || reqStart > 1 || hitCharLimit;
      const pageHint = actualEnd < totalLines
        ? `Показаны строки ${reqStart}–${actualEnd} из ${totalLines}. Чтобы дочитать дальше, вызови read_file с start_line=${actualEnd + 1}.`
        : "";
      const hint = [extraHint, pageHint].filter(Boolean).join(" ");
      return {
        ok: true,
        type,
        path: fullPath,
        name: path.basename(fullPath),
        bytes: buf.length,
        sizeText: formatBytesHuman(buf.length),
        ...(extractedFormat ? { extractedFormat } : {}),
        ...(detectedEncoding ? { encoding: detectedEncoding } : {}),
        totalLines,
        startLine: reqStart,
        endLine: Math.max(reqStart, actualEnd),
        truncated,
        ...(hint ? { hint } : {}),
        content: numbered.join("\n")
      };
    }

    if (type === "find_files") {
      const rootPath = resolvePath(action.path || ".");
      if (!fs.existsSync(rootPath)) {
        return { ok: false, type, path: rootPath, error: `Папка не найдена: ${rootPath}` };
      }
      const stRoot = fs.statSync(rootPath);
      if (!stRoot.isDirectory()) {
        return { ok: false, type, path: rootPath, error: "Указанный путь — файл, а не папка." };
      }
      const patternStr = String(action.pattern || "*").trim() || "*";
      const rx = wildcardToRegex(patternStr);
      const maxDepth = Math.max(1, Math.min(8, parseInt(action.max_depth, 10) || 4));
      const maxResults = 100;
      const results = [];
      let truncated = false;
      let scannedDirs = 0;

      const walk = (dir, depth) => {
        if (truncated || scannedDirs > 1500) { truncated = true; return; }
        scannedDirs += 1;
        let entries;
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (_) {
          return;
        }
        for (const ent of entries) {
          if (results.length >= maxResults) { truncated = true; return; }
          const nameLow = ent.name.toLowerCase();
          if (ent.isDirectory() && IGNORED_SEARCH_DIRS.has(nameLow)) continue;
          const full = path.join(dir, ent.name);
          const rel = path.relative(rootPath, full).replace(/\\/g, "/");
          if (rx.test(ent.name) || rx.test(rel)) {
            let sizeText = "";
            if (!ent.isDirectory()) {
              try { sizeText = formatBytesHuman(fs.statSync(full).size); } catch (_) {}
            }
            results.push({
              path: full,
              relPath: rel,
              isDir: ent.isDirectory(),
              sizeText
            });
          }
          if (ent.isDirectory() && depth < maxDepth) {
            walk(full, depth + 1);
          }
        }
      };
      walk(rootPath, 1);

      const summaryLines = results.slice(0, 40).map((r) => `${r.isDir ? "[Папка]" : "[Файл]"} ${r.relPath}${r.sizeText ? ` (${r.sizeText})` : ""}`);
      return {
        ok: true,
        type,
        path: rootPath,
        pattern: patternStr,
        count: results.length,
        truncated,
        files: results,
        summaryText: `find_files "${patternStr}" в ${rootPath}: найдено ${results.length}${truncated ? " (показаны первые 100)" : ""}\n${summaryLines.join("\n") || "(ничего не найдено)"}`
      };
    }

    if (type === "grep_search") {
      const rootPath = resolvePath(action.path || ".");
      const query = String(action.query || "");
      if (!query) return { ok: false, type, path: rootPath, error: "Пустой поисковый запрос query." };
      if (!fs.existsSync(rootPath)) {
        return { ok: false, type, path: rootPath, error: `Путь не найден: ${rootPath}` };
      }
      let matchRe;
      try {
        if (action.is_regex) {
          matchRe = new RegExp(query, "i");
        } else {
          matchRe = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        }
      } catch (reErr) {
        return { ok: false, type, path: rootPath, error: `Некорректное регулярное выражение: ${reErr.message}` };
      }
      const globRe = action.glob ? wildcardToRegex(action.glob) : null;
      const maxMatches = 100;
      const maxFileSize = 2 * 1024 * 1024;
      const matches = [];
      let truncated = false;
      let filesSearched = 0;

      const searchOneFile = (fullFile, baseRoot) => {
        if (truncated || filesSearched > 2000) { truncated = true; return; }
        let st;
        try { st = fs.statSync(fullFile); } catch (_) { return; }
        if (!st.isFile() || st.size > maxFileSize) return;
        const baseName = path.basename(fullFile);
        if (globRe && !globRe.test(baseName)) return;
        let buf;
        try { buf = fs.readFileSync(fullFile); } catch (_) { return; }
        const dec = decodeTextBuffer(buf, 4096);
        if (!dec.ok) return; // пропускаем бинарные файлы
        filesSearched += 1;
        const lines = dec.text.split(/\r?\n/);
        const rel = baseRoot === fullFile ? baseName : path.relative(baseRoot, fullFile).replace(/\\/g, "/");
        for (let i = 0; i < lines.length; i++) {
          if (matchRe.test(lines[i])) {
            matches.push({
              file: fullFile,
              relPath: rel,
              line: i + 1,
              text: lines[i].trim().slice(0, 220)
            });
            if (matches.length >= maxMatches) {
              truncated = true;
              return;
            }
          }
        }
      };

      const stRoot = fs.statSync(rootPath);
      if (stRoot.isFile()) {
        searchOneFile(rootPath, rootPath);
      } else {
        const walkGrep = (dir, depth) => {
          if (truncated || depth > 7) return;
          let entries;
          try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
          for (const ent of entries) {
            if (truncated) return;
            if (ent.isDirectory()) {
              if (IGNORED_SEARCH_DIRS.has(ent.name.toLowerCase())) continue;
              walkGrep(path.join(dir, ent.name), depth + 1);
            } else if (ent.isFile()) {
              searchOneFile(path.join(dir, ent.name), rootPath);
            }
          }
        };
        walkGrep(rootPath, 1);
      }

      const previewLines = matches.slice(0, 40).map((m) => `${m.relPath}:${m.line}: ${m.text}`);
      return {
        ok: true,
        type,
        path: rootPath,
        query,
        count: matches.length,
        filesSearched,
        truncated,
        matches,
        summaryText: `grep_search "${query}" в ${rootPath}: ${matches.length} совпадений (${filesSearched} файл.)${truncated ? " [лимит 100]" : ""}\n${previewLines.join("\n") || "(совпадений не найдено)"}`
      };
    }

    if (type === "list_dir") {
      const fullPath = resolvePath(action.path || ".");
      if (!fs.existsSync(fullPath)) {
        return { ok: false, type, path: fullPath, error: `Папка не найдена: ${fullPath}` };
      }
      const stRoot = fs.statSync(fullPath);
      if (!stRoot.isDirectory()) {
        return { ok: false, type, path: fullPath, error: `Это файл, а не папка (${path.basename(fullPath)}) — используй read_file.` };
      }
      const ents = fs.readdirSync(fullPath, { withFileTypes: true });
      ents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "ru"));
      const MAX_LIST = 80;
      const sliced = ents.slice(0, MAX_LIST);
      const items = [];
      for (const e of sliced) {
        let size = 0;
        try {
          if (!e.isDirectory()) size = fs.statSync(path.join(fullPath, e.name)).size;
        } catch (_) {}
        items.push({
          name: e.name,
          isDir: e.isDirectory(),
          size,
          sizeText: e.isDirectory() ? "папка" : formatBytesHuman(size)
        });
      }
      const truncated = ents.length > MAX_LIST;
      const summaryLines = items.map((it) => `${it.isDir ? "[Папка]" : "[Файл]"} ${it.name}${it.isDir ? "" : ` (${it.sizeText})`}`);
      const headerSuffix = truncated
        ? ` (показаны первые ${MAX_LIST} из ${ents.length} — используй find_files для поиска остальных)`
        : ` (всего ${ents.length})`;
      return {
        ok: true,
        type,
        path: fullPath,
        count: ents.length,
        truncated,
        items,
        summaryText: `Содержимое ${fullPath}${headerSuffix}:\n${summaryLines.join("\n")}`
      };
    }

    if (type === "mkdir") {
      const fullPath = resolvePath(action.path);
      if (isProtectedSystemPath(fullPath)) {
        return { ok: false, error: `Запрещено создавать в системной папке: ${fullPath}` };
      }
      const existed = fs.existsSync(fullPath);
      fs.mkdirSync(fullPath, { recursive: true });
      const undoId = !existed ? `pcu_${++pcUndoSeq}_${Date.now()}` : "";
      if (undoId) pcAgentUndoMap.set(undoId, { kind: "mkdir", path: fullPath });
      return { ok: true, type, path: fullPath, name: path.basename(fullPath), created: !existed, undoId };
    }

    if (type === "rename_move") {
      let fromPath = resolvePath(action.from || action.path);
      let toPath = resolvePath(action.to);
      if (isProtectedSystemPath(fromPath) || isProtectedSystemPath(toPath)) {
        return { ok: false, type, error: "Запрещено перемещать системные файлы." };
      }
      if (isProtectedUserRootPath(fromPath)) {
        return { ok: false, type, path: fromPath, error: `Запрещено перемещать или переименовывать корневую папку пользователя целиком: ${fromPath}` };
      }
      if (!fs.existsSync(fromPath)) {
        // Проверяем также Общий рабочий стол (C:\Users\Public\Desktop), где Windows хранит ярлыки многих программ
        const pubDesktop = path.join(process.env.PUBLIC || "C:\\Users\\Public", "Desktop");
        const pubCand = path.join(pubDesktop, path.basename(fromPath));
        if (fs.existsSync(pubCand)) {
          fromPath = pubCand;
        } else {
          return { ok: false, type, error: `Исходный файл не найден: ${fromPath}` };
        }
      }
      // Если цель — уже существующая папка, автоматически кладём объект внутрь неё
      if (fs.existsSync(toPath)) {
        try {
          if (fs.statSync(toPath).isDirectory()) {
            const normFromLow = path.resolve(fromPath).toLowerCase();
            const normToLow = path.resolve(toPath).toLowerCase();
            if (normFromLow !== normToLow) {
              toPath = path.join(toPath, path.basename(fromPath));
            }
          }
        } catch (_) {}
      }
      const samePathCi = path.resolve(fromPath).toLowerCase() === path.resolve(toPath).toLowerCase();
      if (samePathCi && path.resolve(fromPath) === path.resolve(toPath)) {
        return {
          ok: true,
          type,
          from: fromPath,
          to: toPath,
          path: toPath,
          name: path.basename(toPath),
          unchanged: true,
          summaryText: `Источник и цель совпадают (${toPath}) — файл оставлен без изменений.`
        };
      }
      fs.mkdirSync(path.dirname(toPath), { recursive: true });
      try {
        fs.renameSync(fromPath, toPath);
      } catch (mvErr) {
        // Если перенос с другого диска или из Public Desktop — копируем (поддерживая и папки!) и убираем исходник в Корзину
        if (!samePathCi && mvErr && (mvErr.code === "EXDEV" || mvErr.code === "EPERM" || mvErr.code === "EACCES")) {
          const isSrcDir = fs.statSync(fromPath).isDirectory();
          if (isSrcDir) {
            fs.cpSync(fromPath, toPath, { recursive: true });
          } else {
            fs.copyFileSync(fromPath, toPath);
          }
          try { await shell.trashItem(fromPath); } catch (_) {}
        } else {
          throw mvErr;
        }
      }
      const undoId = `pcu_${++pcUndoSeq}_${Date.now()}`;
      pcAgentUndoMap.set(undoId, { kind: "move", from: fromPath, to: toPath });
      return { ok: true, type, from: fromPath, to: toPath, path: toPath, name: path.basename(toPath), undoId };
    }

    if (type && type !== "wait") agentProLastActionType = type;

    if (agentProEscRegistered && type && type !== "wait" && type !== "hide_self" && type !== "dismiss_self" && type !== "close_self") {
      const hudStatusMap = {
        web_search: `🔍 Ищу в интернете: ${String(action.query || "").slice(0, 38)}`,
        fetch_url: `📄 Читаю сайт: ${String(action.url || "").replace(/^https?:\/\//i, "").slice(0, 38)}`,
        write_file: `📝 Пишу файл: ${path.basename(String(action.path || "файл")).slice(0, 34)}`,
        edit_file: `✏️ Правлю файл: ${path.basename(String(action.path || "файл")).slice(0, 34)}`,
        verify_code: `🧪 Проверяю в песочнице: ${path.basename(String(action.path || "")).slice(0, 30)}`,
        list_dir: `📂 Смотрю папку: ${String(action.path || "").slice(0, 36)}`,
        read_file: `📖 Читаю файл: ${path.basename(String(action.path || "")).slice(0, 34)}`,
        run_command: `⚙️ Выполняю команду: ${String(action.command || "").slice(0, 34)}`,
        open_app: `🚀 Запускаю: ${String(action.app || "").slice(0, 34)}`,
        window_focus: `🪟 Переключаюсь на окно: ${String(action.query || action.title || "").slice(0, 30)}`,
        click_text: `🎯 Нажимаю «${String(action.text || "").slice(0, 32)}»`,
        type_text: `⌨️ Ввожу текст: «${String(action.text || "").slice(0, 28)}»`,
        hotkey: `⌨️ Нажимаю ${String(action.combo || "")}`,
        search_program: `🔎 Ищу программу: ${String(action.query || "").slice(0, 32)}`,
        install_program: `📦 Устанавливаю: ${String(action.name || action.wingetId || "").slice(0, 32)}`,
        download_file: `⬇️ Скачиваю: ${String(action.filename || action.url || "").slice(0, 32)}`
      };
      if (hudStatusMap[type]) {
        updateAgentProHud({ state: "running", text: hudStatusMap[type] });
      }
    }

    if (type === "open_file") {
      const fullPath = resolvePath(action.path);
      if (!fs.existsSync(fullPath)) {
        return { ok: false, path: fullPath, error: `Файл не найден: ${fullPath}` };
      }
      const errMsg = await shell.openPath(fullPath);
      return errMsg
        ? { ok: false, path: fullPath, error: errMsg }
        : { ok: true, type, path: fullPath, name: path.basename(fullPath) };
    }

    if (type === "open_url") {
      const rawUrl = String(action.url || "").trim();
      if (!/^https?:\/\//i.test(rawUrl)) {
        return { ok: false, type, error: "URL должен начинаться с http:// или https://" };
      }
      if (agentProEscRegistered) updateAgentProHud({ text: `🌐 Открываю ${rawUrl.replace(/^https?:\/\//i, "").slice(0, 38)}` });
      await shell.openExternal(rawUrl);
      return { ok: true, type, url: rawUrl, summaryText: `Открыт адрес в браузере: ${rawUrl}` };
    }

    if (type === "open_app") {
      const rawApp = String(action.app || action.name || action.path || "").trim();
      if (!rawApp) return { ok: false, type, error: "Не указано название программы." };
      if (agentProEscRegistered) updateAgentProHud({ text: `🚀 Запускаю ${rawApp}` });
      const low = rawApp.toLowerCase();
      const home = os.homedir();
      const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
      const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
      const progFiles = process.env.ProgramFiles || "C:\\Program Files";
      const progFiles86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
      const progData = process.env.ProgramData || "C:\\ProgramData";
      const pubDesktop = path.join(process.env.PUBLIC || "C:\\Users\\Public", "Desktop");
      let userDesktop = path.join(home, "Desktop");
      try { userDesktop = app.getPath("desktop"); } catch (_) {}

      const quickMap = {
        notepad: { exe: "notepad.exe", proc: "notepad", titleHint: "блокнот", system: true },
        блокнот: { exe: "notepad.exe", proc: "notepad", titleHint: "блокнот", system: true },
        calc: { exe: "calc.exe", proc: "calculator", titleHint: "калькулятор", system: true },
        калькулятор: { exe: "calc.exe", proc: "calculator", titleHint: "калькулятор", system: true },
        paint: { exe: "mspaint.exe", proc: "mspaint", titleHint: "paint", system: true },
        mspaint: { exe: "mspaint.exe", proc: "mspaint", titleHint: "paint", system: true },
        explorer: { exe: "explorer.exe", proc: "explorer", titleHint: "", system: true },
        проводник: { exe: "explorer.exe", proc: "explorer", titleHint: "", system: true },
        cmd: { exe: "cmd.exe", proc: "cmd", titleHint: "cmd", system: true },
        "командная строка": { exe: "cmd.exe", proc: "cmd", titleHint: "cmd", system: true },
        powershell: { exe: "powershell.exe", proc: "powershell", titleHint: "powershell", system: true },
        "настройки": { uri: "ms-settings:", proc: "systemsettings", titleHint: "параметры" },
        "параметры": { uri: "ms-settings:", proc: "systemsettings", titleHint: "параметры" },
        settings: { uri: "ms-settings:", proc: "systemsettings", titleHint: "параметры" },
        "диспетчер задач": { exe: "taskmgr.exe", proc: "taskmgr", titleHint: "диспетчер задач", system: true },
        taskmgr: { exe: "taskmgr.exe", proc: "taskmgr", titleHint: "диспетчер задач", system: true },
        "task manager": { exe: "taskmgr.exe", proc: "taskmgr", titleHint: "task manager", system: true },
        browser: { uri: "https://ya.ru", proc: "", titleHint: "" },
        браузер: { uri: "https://ya.ru", proc: "", titleHint: "" },
        chrome: { exe: "chrome.exe", proc: "chrome", titleHint: "chrome", keywords: ["google chrome", "chrome"], paths: [path.join(progFiles, "Google", "Chrome", "Application", "chrome.exe"), path.join(progFiles86, "Google", "Chrome", "Application", "chrome.exe"), path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe")] },
        "google chrome": { exe: "chrome.exe", proc: "chrome", titleHint: "chrome", keywords: ["google chrome", "chrome"], paths: [path.join(progFiles, "Google", "Chrome", "Application", "chrome.exe"), path.join(progFiles86, "Google", "Chrome", "Application", "chrome.exe")] },
        msedge: { exe: "msedge.exe", proc: "msedge", titleHint: "edge", keywords: ["microsoft edge", "edge"], paths: [path.join(progFiles86, "Microsoft", "Edge", "Application", "msedge.exe"), path.join(progFiles, "Microsoft", "Edge", "Application", "msedge.exe")] },
        edge: { exe: "msedge.exe", proc: "msedge", titleHint: "edge", keywords: ["microsoft edge", "edge"], paths: [path.join(progFiles86, "Microsoft", "Edge", "Application", "msedge.exe"), path.join(progFiles, "Microsoft", "Edge", "Application", "msedge.exe")] },
        firefox: { exe: "firefox.exe", proc: "firefox", titleHint: "firefox", keywords: ["firefox"], paths: [path.join(progFiles, "Mozilla Firefox", "firefox.exe"), path.join(progFiles86, "Mozilla Firefox", "firefox.exe")] },
        word: { exe: "winword.exe", proc: "winword", titleHint: "word", keywords: ["word", "winword", "wps writer"] },
        winword: { exe: "winword.exe", proc: "winword", titleHint: "word", keywords: ["word", "winword"] },
        excel: { exe: "excel.exe", proc: "excel", titleHint: "excel", keywords: ["excel", "wps spreadsheets"] },
        powerpoint: { exe: "powerpnt.exe", proc: "powerpnt", titleHint: "powerpoint", keywords: ["powerpoint", "powerpnt", "wps presentation"] },
        powerpnt: { exe: "powerpnt.exe", proc: "powerpnt", titleHint: "powerpoint", keywords: ["powerpoint", "powerpnt"] },
        telegram: { exe: "Telegram.exe", proc: "telegram", titleHint: "telegram", keywords: ["telegram"], paths: [path.join(appData, "Telegram Desktop", "Telegram.exe"), path.join(localAppData, "Telegram Desktop", "Telegram.exe")] },
        телеграм: { exe: "Telegram.exe", proc: "telegram", titleHint: "telegram", keywords: ["telegram"], paths: [path.join(appData, "Telegram Desktop", "Telegram.exe"), path.join(localAppData, "Telegram Desktop", "Telegram.exe")] },
        "яндекс браузер": { exe: "browser.exe", proc: "browser", titleHint: "яндекс", keywords: ["яндекс", "yandex"], paths: [path.join(localAppData, "Yandex", "YandexBrowser", "Application", "browser.exe")] },
        "yandex browser": { exe: "browser.exe", proc: "browser", titleHint: "yandex", keywords: ["yandex", "яндекс"], paths: [path.join(localAppData, "Yandex", "YandexBrowser", "Application", "browser.exe")] },
        vscode: { exe: "Code.exe", proc: "code", titleHint: "visual studio code", keywords: ["visual studio code", "vscode"], paths: [path.join(localAppData, "Programs", "Microsoft VS Code", "Code.exe"), path.join(progFiles, "Microsoft VS Code", "Code.exe")] },
        code: { exe: "Code.exe", proc: "code", titleHint: "visual studio code", keywords: ["visual studio code", "vscode"], paths: [path.join(localAppData, "Programs", "Microsoft VS Code", "Code.exe"), path.join(progFiles, "Microsoft VS Code", "Code.exe")] },
        steam: { exe: "steam.exe", proc: "steam", titleHint: "steam", keywords: ["steam"], paths: [path.join(progFiles86, "Steam", "steam.exe"), path.join(progFiles, "Steam", "steam.exe")] },
        discord: { exe: "Discord.exe", proc: "discord", titleHint: "discord", keywords: ["discord"], paths: [path.join(localAppData, "Discord", "Update.exe")] }
      };

      const findInPathEnv = (exeName) => {
        if (!exeName) return "";
        const candidates = /\.(?:exe|cmd|bat|com)$/i.test(exeName) ? [exeName] : [`${exeName}.exe`, `${exeName}.cmd`, `${exeName}.bat`];
        const sysRoot = process.env.SystemRoot || "C:\\Windows";
        const searchDirs = [
          path.join(sysRoot, "System32"),
          sysRoot,
          ...String(process.env.PATH || "").split(";").map((d) => d.trim()).filter(Boolean)
        ];
        for (const dir of searchDirs) {
          for (const c of candidates) {
            const full = path.join(dir, c);
            try {
              if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
            } catch (_) {}
          }
        }
        return "";
      };

      const findShortcutMatch = (keywords) => {
        const kwList = (Array.isArray(keywords) ? keywords : [keywords])
          .map((k) => String(k || "").trim().toLowerCase().replace(/\.exe$/i, ""))
          .filter((k) => k.length >= 2);
        if (!kwList.length) return "";
        const roots = [
          path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs"),
          path.join(progData, "Microsoft", "Windows", "Start Menu", "Programs"),
          userDesktop,
          pubDesktop
        ];
        let partialMatch = "";
        const scan = (dir, depth) => {
          if (depth > 3) return "";
          let ents;
          try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return ""; }
          for (const ent of ents) {
            const full = path.join(dir, ent.name);
            if (ent.isDirectory()) {
              const found = scan(full, depth + 1);
              if (found) return found;
            } else if (/\.(?:lnk|exe|url|appref-ms)$/i.test(ent.name)) {
              const baseLow = path.basename(ent.name, path.extname(ent.name)).toLowerCase();
              if (/uninstall|удалить|удаление|readme|help|справка/i.test(baseLow)) continue;
              for (const kw of kwList) {
                if (baseLow === kw) return full;
                if (!partialMatch && baseLow.includes(kw)) partialMatch = full;
              }
            }
          }
          return "";
        };
        for (const r of roots) {
          if (!r || !fs.existsSync(r)) continue;
          const exact = scan(r, 1);
          if (exact) return exact;
        }
        return partialMatch;
      };

      const prevListRes = await runWinGuiAgent(["list_windows"]);
      const prevHwnds = new Set(((prevListRes && prevListRes.ok && Array.isArray(prevListRes.windows)) ? prevListRes.windows : []).map((w) => Number(w.hwnd)));

      let procHint = "";
      let titleHint = "";
      let launched = false;
      let launchedTarget = "";

      const entry = quickMap[low];
      if (entry) {
        procHint = entry.proc || "";
        titleHint = entry.titleHint || "";
        if (entry.uri) {
          await shell.openExternal(entry.uri);
          launched = true;
          launchedTarget = entry.uri;
        } else {
          let targetPath = "";
          if (Array.isArray(entry.paths)) {
            targetPath = entry.paths.find((p) => { try { return fs.existsSync(p); } catch (_) { return false; } }) || "";
          }
          if (!targetPath && entry.exe) targetPath = findInPathEnv(entry.exe);
          if (!targetPath && entry.keywords) targetPath = findShortcutMatch(entry.keywords);
          if (targetPath) {
            if (/\.exe$/i.test(targetPath) && !/Update\.exe$/i.test(targetPath)) {
              const ch = spawn(targetPath, [], { detached: true, windowsHide: false, stdio: "ignore" });
              ch.on("error", () => {});
              ch.unref();
              launched = true;
              launchedTarget = targetPath;
            } else {
              const errMsg = await shell.openPath(targetPath);
              if (!errMsg) { launched = true; launchedTarget = targetPath; }
            }
          }
        }
      } else if (/^(?:ms-settings:|ms-windows-store:|mailto:|https?:\/\/)/i.test(rawApp)) {
        await shell.openExternal(rawApp);
        launched = true;
        launchedTarget = rawApp;
      } else {
        const resolved = resolvePath(rawApp);
        if (fs.existsSync(resolved)) {
          const errMsg = await shell.openPath(resolved);
          if (!errMsg) {
            launched = true;
            launchedTarget = resolved;
            procHint = path.basename(resolved, path.extname(resolved)).toLowerCase();
          }
        } else {
          const fromPath = findInPathEnv(rawApp);
          const fromShortcut = fromPath ? "" : findShortcutMatch([low]);
          const foundTarget = fromPath || fromShortcut;
          if (foundTarget) {
            procHint = path.basename(foundTarget, path.extname(foundTarget)).toLowerCase();
            if (/\.exe$/i.test(foundTarget)) {
              const ch = spawn(foundTarget, [], { detached: true, windowsHide: false, stdio: "ignore" });
              ch.on("error", () => {});
              ch.unref();
              launched = true;
              launchedTarget = foundTarget;
            } else {
              const errMsg = await shell.openPath(foundTarget);
              if (!errMsg) { launched = true; launchedTarget = foundTarget; }
            }
          }
        }
      }

      if (!launched) {
        return {
          ok: false,
          type,
          app: rawApp,
          error: `Программа «${rawApp}» не найдена на ПК.`,
          hint: "Проверь установленные программы через find_files или предложи установить через search_program."
        };
      }

      // Ждём до 2.0с появления нового окна запущенного приложения и СРАЗУ надёжно выводим его в фокус!
      let openedWin = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise((r) => setTimeout(r, 250));
        const curRes = await runWinGuiAgent(["list_windows"]);
        const curWins = (curRes && curRes.ok && Array.isArray(curRes.windows)) ? curRes.windows : [];
        openedWin = curWins.find((w) => !isIgnoredOverlayWindow(w) && !prevHwnds.has(Number(w.hwnd)) && (
          !procHint
          || String(w.process || "").toLowerCase().includes(procHint)
          || (titleHint && String(w.title || "").toLowerCase().includes(titleHint))
        )) || curWins.find((w) => !isIgnoredOverlayWindow(w) && !prevHwnds.has(Number(w.hwnd)));
        if (openedWin) break;
      }
      if (!openedWin && (procHint || titleHint)) {
        const curRes = await runWinGuiAgent(["list_windows"]);
        const curWins = (curRes && curRes.ok && Array.isArray(curRes.windows)) ? curRes.windows : [];
        openedWin = curWins.find((w) => !isIgnoredOverlayWindow(w) && !w.minimized && (
          (procHint && String(w.process || "").toLowerCase().includes(procHint))
          || (titleHint && String(w.title || "").toLowerCase().includes(titleHint))
        )) || curWins.find((w) => !isIgnoredOverlayWindow(w) && (
          (procHint && String(w.process || "").toLowerCase().includes(procHint))
          || (titleHint && String(w.title || "").toLowerCase().includes(titleHint))
        ));
      }
      if (openedWin && openedWin.hwnd) {
        let fr = null;
        // Если запущенное окно УЖЕ видимо, не свёрнуто и само в фокусе — НЕ трогаем его через ForceFocus!
        if (!openedWin.active || openedWin.minimized) {
          const hwndB64 = Buffer.from(String(openedWin.hwnd), "utf8").toString("base64");
          const isTextEditor = /notepad|wordpad|winword|code|sublime/i.test(String(openedWin.process || procHint || ""));
          fr = await runWinGuiAgent([isTextEditor ? "focus_edit" : "focus_window", hwndB64], 3000);
          if (!fr || !fr.focused) {
            await new Promise((r) => setTimeout(r, 120));
            fr = await runWinGuiAgent([isTextEditor ? "focus_edit" : "focus_window", hwndB64], 3000);
          }
        }
        agentProLastAppHwnd = Number(openedWin.hwnd);
        agentProLastAppTitle = String((fr && fr.title) || openedWin.title || rawApp);
        const fx = (fr && typeof fr.x === "number") ? fr.x : openedWin.x;
        const fy = (fr && typeof fr.y === "number") ? fr.y : openedWin.y;
        const fw = (fr && typeof fr.width === "number") ? fr.width : openedWin.width;
        const fh = (fr && typeof fr.height === "number") ? fr.height : openedWin.height;
        const isAct = Boolean(openedWin.active || (fr && fr.focused));
        return {
          ok: true,
          type,
          app: rawApp,
          path: launchedTarget,
          hwnd: openedWin.hwnd,
          title: agentProLastAppTitle,
          focused: isAct,
          summaryText: `Запущена и выведена в фокус программа: «${agentProLastAppTitle}» [${openedWin.process}] (pos=${fx},${fy} ${fw}x${fh}${isAct ? ", активна" : ""}). Можно сразу вводить текст через type_text.`
        };
      }
      return { ok: true, type, app: rawApp, path: launchedTarget, summaryText: `Запущена программа: ${rawApp} (${launchedTarget}).` };
    }

    if (type === "wait") {
      const prevWasFastGui = agentProLastActionType === "mouse_scroll" || agentProLastActionType === "hotkey" || agentProLastActionType === "mouse_move";
      const capMs = prevWasFastGui ? 450 : 2200;
      const ms = Math.max(50, Math.min(capMs, Number(action.ms) || 600));
      const endAt = Date.now() + ms;
      while (Date.now() < endAt) {
        if (agentProGlobalAbort) return { ok: false, aborted: true, type, error: "Остановлено пользователем (Esc)." };
        await new Promise((r) => setTimeout(r, Math.min(60, Math.max(10, endAt - Date.now()))));
      }
      return { ok: true, type, ms, summaryText: `Пауза ${ms} мс завершена.` };
    }

    if (type === "hide_self" || type === "dismiss_self" || type === "close_self") {
      agentProQuietFinish = true;
      hideAgentProHudNow();
      if (agentWin && !agentWin.isDestroyed() && agentWin.isVisible() && !agentWin.isMinimized()) {
        try { agentWin.minimize(); } catch (_) {}
      }
      return {
        ok: true,
        type: "hide_self",
        quietFinish: true,
        summaryText: "Окно чата и плавающая панель Vektor AI тихо скрыты — фокус оставлен на окне пользователя."
      };
    }

    if (type === "window_list") {
      const r = await runWinGuiAgent(["list_windows"]);
      if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Не удалось получить список окон." };
      const wins = Array.isArray(r.windows) ? r.windows.slice(0, 28) : [];
      const lines = wins.map((w, i) =>
        `${i + 1}. ${w.active ? "[АКТИВНО] " : (w.minimized ? "[СВЁРНУТО] " : "")}[${w.process}] «${w.title}» (hwnd=${w.hwnd}, pos=${w.x},${w.y} ${w.width}x${w.height})`
      );
      return {
        ok: true,
        type,
        count: wins.length,
        windows: wins,
        summaryText: wins.length ? `Открытые окна Windows (${wins.length}):\n${lines.join("\n")}` : "Видимых окон не найдено."
      };
    }

    if (type === "window_focus") {
      const q = String(action.query || action.title || action.hwnd || "").trim();
      if (!q) return { ok: false, type, error: "Укажите название окна, процесса или hwnd." };
      const b64 = Buffer.from(q, "utf8").toString("base64");
      const r = await runWinGuiAgent(["focus_window", b64]);
      if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || `Окно не найдено: ${q}` };
      if (r.hwnd && !isIgnoredOverlayWindow({ title: r.title })) {
        agentProLastAppHwnd = Number(r.hwnd) || agentProLastAppHwnd;
        agentProLastAppTitle = String(r.title || agentProLastAppTitle);
      }
      return {
        ok: true,
        type,
        hwnd: r.hwnd,
        title: r.title,
        summaryText: `Окно выведено на передний план: «${r.title}» (pos=${r.x},${r.y} ${r.width}x${r.height}${r.wasHidden ? ", восстановлено из скрытого состояния" : ""}).`
      };
    }

    if (type === "ui_tree") {
      const winParam = String(action.window || action.hwnd || "").trim();
      const elemQuery = String(action.query || "").trim();

      if (elemQuery) {
        const winsRes = await runWinGuiAgent(["list_windows"]);
        const wins = (winsRes && winsRes.ok && Array.isArray(winsRes.windows)) ? winsRes.windows : [];
        const focusWin = pickBestAppWindow(wins, winParam);
        if (focusWin && focusWin.hwnd && !isIgnoredOverlayWindow(focusWin)) {
          agentProLastAppHwnd = Number(focusWin.hwnd) || agentProLastAppHwnd;
        }
        const winTarget = focusWin ? String(focusWin.hwnd) : winParam;
        const winB64 = Buffer.from(winTarget, "utf8").toString("base64");
        const qB64 = Buffer.from(elemQuery, "utf8").toString("base64");
        const r = await runWinGuiAgent(["find_ui", winB64, qB64], 4500);
        if (!r || !r.ok) {
          return { ok: false, type, error: (r && r.error) || `Не удалось найти UI-элементы по запросу «${elemQuery}».` };
        }
        const matches = Array.isArray(r.matches) ? r.matches : (Array.isArray(r.elements) ? r.elements : []);
        const winTitle = String(r.title || (focusWin && focusWin.title) || "").trim();
        const lines = matches.slice(0, 40).map((m, i) => {
          const lbl = m.text || m.name || "";
          const sz = (m.w && m.h) ? ` [${m.w}x${m.h}]` : "";
          return `#${i + 1} [${m.type || "UI"}] "${lbl}" → центр (${m.cx}, ${m.cy})${sz}`;
        });
        return {
          ok: true,
          type,
          title: winTitle,
          query: elemQuery,
          count: matches.length,
          summaryText: `Глубокий поиск UI-элементов «${elemQuery}» в окне «${winTitle || "?"}» (найдено ${matches.length} шт.):\n${lines.length ? lines.join("\n") : "(совпадений в UIA-дереве не найдено — попробуй другое слово, click_text или screen_observe)"}`
        };
      }

      const args = winParam ? ["ui_tree", Buffer.from(winParam, "utf8").toString("base64")] : ["ui_tree"];
      const r = await runWinGuiAgent(args);
      if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Не удалось прочитать UI-дерево окна." };
      const els = Array.isArray(r.elements) ? r.elements : [];
      const lines = els.map((e) => `#${e.id} [${e.type}] "${e.name}" → центр (${e.cx}, ${e.cy}) [${e.w}x${e.h}]`);
      return {
        ok: true,
        type,
        title: r.title || "",
        count: els.length,
        summaryText: `UI-элементы окна «${r.title || "?"}» (${els.length} шт.):\n${lines.length ? lines.join("\n") : "(интерактивных UIA-элементов не найдено — используй screen_observe и координаты с сетки)"}`
      };
    }

    if (type === "screen_observe") {
      const target = String(action.target || "active").trim();
      const winsRes = await runWinGuiAgent(["list_windows"]);
      const wins = (winsRes && winsRes.ok && Array.isArray(winsRes.windows)) ? winsRes.windows : [];
      const focusWin = pickBestAppWindow(wins, target);
      if (focusWin && focusWin.hwnd && !isIgnoredOverlayWindow(focusWin)) {
        agentProLastAppHwnd = Number(focusWin.hwnd) || agentProLastAppHwnd;
      }

      let { capX, capY, capW, capH } = getActiveMonitorPhysBounds(focusWin);
      let isCrop = false;
      if (action.crop && typeof action.crop === "object") {
        const cx0 = Math.round(Number(action.crop.x));
        const cy0 = Math.round(Number(action.crop.y));
        const cw0 = Math.round(Number(action.crop.w || action.crop.width || 600));
        const ch0 = Math.round(Number(action.crop.h || action.crop.height || 400));
        if (isFinite(cx0) && isFinite(cy0) && isFinite(cw0) && isFinite(ch0) && cw0 >= 120 && ch0 >= 80) {
          capX = cx0;
          capY = cy0;
          capW = Math.min(2560, Math.max(160, cw0));
          capH = Math.min(1440, Math.max(120, ch0));
          isCrop = true;
        }
      }

      const tmpJpg = path.join(os.tmpdir(), `vektor_obs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.jpg`);
      const outB64 = Buffer.from(tmpJpg, "utf8").toString("base64");
      const hudWasVis = Boolean(agentProHudWin && !agentProHudWin.isDestroyed() && agentProHudWin.isVisible());
      if (hudWasVis) {
        try { agentProHudWin.hide(); } catch (_) {}
        await new Promise((r) => setTimeout(r, 35));
      }
      const jobs = [runWinGuiAgent(["capture_grid", outB64, String(capX), String(capY), String(capW), String(capH), "1"], 8000)];
      if (!isCrop) {
        jobs.push(runWinGuiAgent(focusWin ? ["ui_tree", Buffer.from(String(focusWin.hwnd), "utf8").toString("base64")] : ["ui_tree"], 4500));
      }
      const [capRes, uiRes] = await Promise.all(jobs);
      if (agentProEscRegistered) updateAgentProHud({ text: isCrop ? "🔍 Приближаю область" : "👁 Анализирую экран" });

      let previewDataUrl = "";
      try {
        if (fs.existsSync(tmpJpg)) {
          const buf = fs.readFileSync(tmpJpg);
          try { fs.unlinkSync(tmpJpg); } catch (_) {}
          if (buf && buf.length > 200) {
            previewDataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
          }
        }
      } catch (_) {}

      if (!previewDataUrl) {
        return { ok: false, type, error: (capRes && capRes.error) || "Не удалось сделать снимок экрана." };
      }

      const gridStep = capW <= 520 ? 25 : (capW <= 1050 ? 50 : 100);
      const els = (uiRes && uiRes.ok && Array.isArray(uiRes.elements)) ? uiRes.elements.slice(0, 50) : [];
      const uiLines = els.map((e) => `#${e.id} [${e.type}] "${e.name}" → (${e.cx}, ${e.cy})`);
      const winTitle = (uiRes && uiRes.title) || (focusWin && focusWin.title) || "Рабочий стол";

      // Умная подсказка для YouTube: если открыт плеер и видео уже просмотрено (>60с и >5%), предупреждаем агента!
      let ytWatchedAlert = "";
      if (/youtube/i.test(winTitle) && els.length) {
        const parseDurSec = (s) => {
          const h = (s.match(/(\d+)\s*(?:ч\.?|hours?|hr)/i) || [])[1];
          const m = (s.match(/(\d+)\s*(?:мин\.?|minutes?|min)/i) || [])[1];
          const sc = (s.match(/(\d+)\s*(?:сек\.?|seconds?|sec)/i) || [])[1];
          return (Number(h || 0) * 3600) + (Number(m || 0) * 60) + Number(sc || 0);
        };
        for (const el of els) {
          const nm = String(el.name || "");
          const mRu = nm.match(/^(.+?)\s*\(общая длительность\s+(.+?)\)/i);
          const mEn = !mRu ? nm.match(/^(.+?)\s+of\s+(.+?)$/i) : null;
          const mPair = mRu || mEn;
          if (mPair) {
            const curS = parseDurSec(mPair[1]);
            const totS = parseDurSec(mPair[2]);
            if (totS >= 120 && curS >= 60 && (curS / totS) >= 0.05) {
              const pct = Math.min(100, Math.round((curS / totS) * 100));
              ytWatchedAlert = `⚠️ ВНИМАНИЕ: это видео YouTube уже просмотрено примерно на ${pct}% (${nm})! Если пользователь просил НЕПРОСМОТРЕННОЕ видео — НЕ разворачивай его на весь экран, а перейди на вкладку «Видео» этого канала и выбери ролик БЕЗ красной полосы прогресса внизу обложки!`;
              break;
            }
          }
        }
      }

      const summaryText = [
        `${isCrop ? "🔍 Увеличенный фрагмент экрана" : "📸 Снимок экрана"} (область: x=${capX}..${capX + capW}, y=${capY}..${capY + capH}; голубая сетка каждые ${gridStep}px = ТОЧНЫЕ реальные координаты экрана; КРАСНЫЙ ПРИЦЕЛ ⊕ (x,y) = текущая позиция курсора!).`,
        `Активное окно: «${winTitle}»`,
        ytWatchedAlert,
        isCrop
          ? "Для клика по текстовой кнопке используй click_text; для наведения на точку графика используй координаты с крупной сетки выше."
          : (uiLines.length ? `Интерактивные элементы UIA (${uiLines.length}):\n${uiLines.join("\n")}` : "UIA-элементы не обнаружены — используй click_text для клика по кнопкам с текстом или координаты с сетки.")
      ].filter(Boolean).join("\n");

      return {
        ok: true,
        type,
        title: winTitle,
        previewDataUrl,
        summaryText
      };
    }

    if (type === "click_text" || type === "find_text") {
      const query = String(action.text || action.query || "").trim();
      if (!query) return { ok: false, type, error: "Не указан текст элемента (параметр text)." };
      const btn = ["left", "right", "double", "move"].includes(String(action.button || action.action || "").toLowerCase())
        ? String(action.button || action.action).toLowerCase()
        : "left";
      const nearX = isFinite(Number(action.nearX)) ? Number(action.nearX) : null;
      const nearY = isFinite(Number(action.nearY)) ? Number(action.nearY) : null;
      const wantIdx = Math.max(0, Math.round(Number(action.index || 0)));

      const winsRes = await runWinGuiAgent(["list_windows"]);
      const wins = (winsRes && winsRes.ok && Array.isArray(winsRes.windows)) ? winsRes.windows : [];
      const winQ = String(action.window || "").trim();
      const focusWin = pickBestAppWindow(wins, winQ);
      if (focusWin && focusWin.hwnd && !isIgnoredOverlayWindow(focusWin)) {
        agentProLastAppHwnd = Number(focusWin.hwnd) || agentProLastAppHwnd;
      }

      if (agentProEscRegistered) {
        updateAgentProHud({ text: `🔎 Ищу на экране «${query.slice(0, 22)}»` });
      }

      // Проход 1: глубокий UIA-поиск (включая DOM веб-страницы внутри Edge/Chrome!)
      let matches = [];
      let source = "UIA";
      const winB64 = Buffer.from(focusWin ? String(focusWin.hwnd) : "", "utf8").toString("base64");
      const qB64 = Buffer.from(query, "utf8").toString("base64");
      const uiaRes = await runWinGuiAgent(["find_ui", winB64, qB64], 4500);
      if (uiaRes && uiaRes.ok && Array.isArray(uiaRes.matches) && uiaRes.matches.length > 0) {
        matches = uiaRes.matches;
      }

      // Проход 2: если UIA не нашёл (например, Canvas / ленивый DOM браузера / игра) — нативный Windows OCR по 1:1 скриншоту!
      if (matches.length === 0) {
        source = "OCR";
        const { capX, capY, capW, capH } = getActiveMonitorPhysBounds(focusWin);
        const tmpPng = path.join(os.tmpdir(), `vektor_loc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`);
        const outB64 = Buffer.from(tmpPng, "utf8").toString("base64");
        const hudWasVis = Boolean(agentProHudWin && !agentProHudWin.isDestroyed() && agentProHudWin.isVisible());
        if (hudWasVis) {
          try { agentProHudWin.hide(); } catch (_) {}
          await new Promise((r) => setTimeout(r, 35));
        }
        const capRaw = await runWinGuiAgent(["capture_raw", outB64, String(capX), String(capY), String(capW), String(capH)], 6000);
        if (capRaw && capRaw.ok && fs.existsSync(tmpPng)) {
          const ocrRes = await runWinOcrLocate(tmpPng, query, capX, capY, 6500);
          try { fs.unlinkSync(tmpPng); } catch (_) {}
          if (ocrRes && ocrRes.ok && Array.isArray(ocrRes.matches) && ocrRes.matches.length > 0) {
            matches = ocrRes.matches;
          }
        } else {
          try { if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng); } catch (_) {}
        }
      }

      if (matches.length === 0) {
        return {
          ok: false,
          type,
          text: query,
          error: `Текст «${query}» не найден на экране (проверены UIA и OCR).`,
          summaryText: `❌ Текст «${query}» не найден на экране (ни в UIA, ни через OCR). Проверь точное написание на скриншоте, прокрути страницу (mouse_scroll) или используй screen_observe с crop.`
        };
      }

      // Сортируем совпадения с учётом nearX / nearY, если переданы
      const ranked = matches.slice();
      if (nearX !== null || nearY !== null) {
        ranked.sort((a, b) => {
          const da = Math.hypot((nearX !== null ? a.cx - nearX : 0), (nearY !== null ? a.cy - nearY : 0));
          const db = Math.hypot((nearX !== null ? b.cx - nearX : 0), (nearY !== null ? b.cy - nearY : 0));
          // Учитываем и качество совпадения, и близость к указанной зоне
          return (da - (a.score || 0) * 1.5) - (db - (b.score || 0) * 1.5);
        });
      }

      const listLines = ranked.slice(0, 6).map((m, i) => `[${i}] "${m.text}" (${m.type || source}) → (${m.cx}, ${m.cy})`);
      if (type === "find_text") {
        return {
          ok: true,
          type,
          text: query,
          source,
          matches: ranked.slice(0, 6),
          summaryText: `🔎 Найдено «${query}» (${source}, совпадений: ${ranked.length}):\n${listLines.join("\n")}`
        };
      }

      const pick = ranked[Math.min(wantIdx, ranked.length - 1)];
      // 🛡️ ЗАЩИТА ОКОН: не позволяем кликать по кнопкам заголовка окна «Закрыть / Свернуть / Закрыть вкладку»
      if (btn !== "move") {
        const dangerLblRe = /^(закрыть|свернуть|развернуть|восстановить|закрыть\s+вкладку|закрыть\s+окно|close|minimize|maximize|restore|close\s+tab|close\s+window)$/i;
        const qIsDanger = dangerLblRe.test(query.trim()) || dangerLblRe.test(String(pick.text || "").trim());
        if (qIsDanger) {
          const hitWin = wins.find((w) =>
            !isIgnoredOverlayWindow(w) && !w.minimized &&
            pick.cx >= w.x && pick.cx <= w.x + w.width &&
            pick.cy >= w.y && pick.cy <= w.y + 56
          );
          if (hitWin) {
            return {
              ok: false,
              type,
              text: query,
              error: `⛔ Заблокировано защитой окон: клик по кнопке «${pick.text || query}» в заголовке окна «${hitWin.title}» запрещён — ассистент не имеет права закрывать или сворачивать окна и вкладки пользователя!`
            };
          }
        }
      }
      const moveMs = getAgentProMouseMoveMs();
      if (btn === "move") {
        if (agentProEscRegistered) {
          updateAgentProHud({ text: `🎯 Навожу на «${query.slice(0, 20)}» → (${pick.cx}, ${pick.cy})`, keys: [`🎯 «${query.slice(0, 14)}»`], keyKind: "mouse" });
        }
        const mr = await runWinGuiAgent(["mouse_move", String(pick.cx), String(pick.cy), String(moveMs)]);
        if (!mr || !mr.ok) return { ok: false, type, error: (mr && mr.error) || "Ошибка наведения." };
        return {
          ok: true,
          type,
          text: query,
          x: pick.cx,
          y: pick.cy,
          source,
          summaryText: `🎯 Найдено «${pick.text}» (${source}) и курсор наведён точно в (${pick.cx}, ${pick.cy}).${ranked.length > 1 ? `\nДругие совпадения:\n${listLines.join("\n")}` : ""}`
        };
      }

      const btnLbl = btn === "right" ? "🖱 ПКМ" : (btn === "double" ? "🖱 2×ЛКМ" : "🖱 ЛКМ");
      if (agentProEscRegistered) {
        updateAgentProHud({ text: `${btnLbl} «${query.slice(0, 20)}» → (${pick.cx}, ${pick.cy})`, keys: [`${btnLbl} «${query.slice(0, 14)}»`], keyKind: "mouse" });
      }
      const cr = await runWinGuiAgent(["mouse_click", String(pick.cx), String(pick.cy), btn, String(moveMs)]);
      if (!cr || !cr.ok) return { ok: false, type, error: (cr && cr.error) || "Ошибка клика по тексту." };
      return {
        ok: true,
        type,
        text: query,
        x: pick.cx,
        y: pick.cy,
        button: btn,
        source,
        summaryText: `✅ Найдено «${pick.text}» (${source}) и выполнен клик (${btn}) точно в (${pick.cx}, ${pick.cy}).${ranked.length > 1 ? `\nВсе найденные совпадения (можно выбрать через index или nearY):\n${listLines.join("\n")}` : ""}`
      };
    }

    if (type === "mouse_move") {
      const x = Math.round(Number(action.x));
      const y = Math.round(Number(action.y));
      if (!isFinite(x) || !isFinite(y)) return { ok: false, type, error: "Некорректные координаты x, y." };
      const moveMs = getAgentProMouseMoveMs();
      if (agentProEscRegistered) {
        updateAgentProHud({ text: `🎯 Навожу курсор → (${x}, ${y})`, keys: [`🎯 Курсор (${x}, ${y})`], keyKind: "mouse" });
      }
      const r = await runWinGuiAgent(["mouse_move", String(x), String(y), String(moveMs)]);
      if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Ошибка перемещения мыши." };
      return { ok: true, type, x, y, summaryText: `Курсор наведён в точку (${x}, ${y}).` };
    }

    if (type === "mouse_click") {
      const x = Math.round(Number(action.x));
      const y = Math.round(Number(action.y));
      const btn = ["left", "right", "double"].includes(String(action.button || "").toLowerCase())
        ? String(action.button).toLowerCase()
        : "left";
      if (!isFinite(x) || !isFinite(y)) return { ok: false, type, error: "Некорректные координаты x, y." };
      // 🛡️ ЗАЩИТА ОКОН: блокируем клик по правым верхним кнопкам заголовка (Свернуть / Развернуть / Закрыть) активного окна пользователя
      try {
        const lw = await runWinGuiAgent(["list_windows"], 2500);
        const wList = (lw && lw.ok && Array.isArray(lw.windows)) ? lw.windows : [];
        const activeUserWin = wList.find((w) => w.active && !w.minimized && !isIgnoredOverlayWindow(w));
        if (
          activeUserWin &&
          activeUserWin.width >= 300 &&
          activeUserWin.height >= 200 &&
          x >= activeUserWin.x + activeUserWin.width - 155 &&
          x <= activeUserWin.x + activeUserWin.width + 4 &&
          y >= activeUserWin.y - 4 &&
          y <= activeUserWin.y + 44
        ) {
          return {
            ok: false,
            type,
            x,
            y,
            error: `⛔ Заблокировано защитой окон: клик в угол управления окном («Свернуть / ×») окна «${activeUserWin.title}» (${x}, ${y}) запрещён — ассистент не имеет права закрывать или прятать окна пользователя!`
          };
        }
      } catch (_) {}
      const moveMs = getAgentProMouseMoveMs();
      const btnLbl = btn === "right" ? "🖱 ПКМ" : (btn === "double" ? "🖱 2×ЛКМ" : "🖱 ЛКМ");
      if (agentProEscRegistered) {
        updateAgentProHud({ text: `${btnLbl} → (${x}, ${y})`, keys: [`${btnLbl} (${x}, ${y})`], keyKind: "mouse" });
      }
      const r = await runWinGuiAgent(["mouse_click", String(x), String(y), btn, String(moveMs)]);
      if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Ошибка клика." };
      return { ok: true, type, x, y, button: btn, summaryText: `Клик (${btn}) по координатам (${x}, ${y}).` };
    }

    if (type === "mouse_scroll") {
      const x = Math.round(Number(action.x || 640));
      const y = Math.round(Number(action.y || 400));
      const dirRaw = String(action.direction || "").trim().toLowerCase();
      let delta;
      if (dirRaw === "down" || dirRaw === "up") {
        const amt = Math.max(120, Math.min(3600, Math.round(Math.abs(Number(action.amount) || 600))));
        delta = dirRaw === "up" ? amt : -amt;
      } else {
        const rawDelta = Number(action.delta);
        delta = (isFinite(rawDelta) && rawDelta !== 0) ? Math.round(rawDelta) : -600;
      }
      const dirLabel = delta < 0 ? "вниз" : "вверх";
      const moveMs = Math.min(90, getAgentProMouseMoveMs());
      agentProLastActionType = "mouse_scroll";
      if (agentProEscRegistered) {
        updateAgentProHud({ text: `↕️ Прокрутка ${dirLabel} (${Math.abs(delta)})`, keys: [delta < 0 ? "🖱 Скролл ↓" : "🖱 Скролл ↑"], keyKind: "mouse" });
      }
      const r = await runWinGuiAgent(["mouse_scroll", String(x), String(y), String(delta), String(moveMs)]);
      if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Ошибка прокрутки." };
      return {
        ok: true,
        type,
        direction: delta < 0 ? "down" : "up",
        amount: Math.abs(delta),
        delta,
        summaryText: `Прокрутка колеса ${dirLabel} (amount=${Math.abs(delta)}, delta=${delta}) в точке (${x}, ${y}).`
      };
    }

    if (type === "type_text") {
      const txt = String(action.text !== undefined ? action.text : "");
      if (!txt) return { ok: false, type, error: "Пустой текст для ввода." };
      const wantWin = String(action.window || action.targetWindow || "").trim();

      // ПЕРЕПРОВЕРКА АКТИВНОГО ОКНА ПЕРЕД ВВОДОМ — чтобы агент НИКОГДА не печатал в чужой чат/IDE!
      const checkActiveWin = async () => {
        const lw = await runWinGuiAgent(["list_windows"], 3500);
        const list = (lw && lw.ok && Array.isArray(lw.windows)) ? lw.windows : [];
        return { list, active: list.find((w) => w.active) || null };
      };
      const matchesWinQuery = (w, q) => {
        if (!w || !q) return false;
        const ql = q.toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, "");
        const tl = String(w.title || "").toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, "");
        const pl = String(w.process || "").toLowerCase();
        const queries = [ql];
        if (ql.includes("блокнот")) queries.push("notepad");
        else if (ql.includes("notepad")) queries.push("блокнот");
        if (ql.includes("калькулятор")) queries.push("calc");
        else if (ql.includes("calc")) queries.push("калькулятор");
        if (ql.includes("проводник")) queries.push("explorer");
        return queries.some((x) => tl.includes(x) || pl.includes(x));
      };

      let { list: curWins, active: actWin } = await checkActiveWin();
      if (wantWin) {
        if (!matchesWinQuery(actWin, wantWin)) {
          let fr = await runWinGuiAgent(["focus_window", Buffer.from(wantWin, "utf8").toString("base64")], 3000);
          if ((!fr || !fr.ok) && agentProLastAppHwnd > 0) {
            const lastMatch = curWins.find((w) => Number(w.hwnd) === Number(agentProLastAppHwnd) && matchesWinQuery(w, wantWin));
            if (lastMatch) {
              fr = await runWinGuiAgent(["focus_window", Buffer.from(String(lastMatch.hwnd), "utf8").toString("base64")], 3000);
            }
          }
          await new Promise((res) => setTimeout(res, 110));
          ({ list: curWins, active: actWin } = await checkActiveWin());
          if (!matchesWinQuery(actWin, wantWin) && fr && fr.ok && fr.hwnd) {
            // Windows 10 Foreground Lock может не отдавать фокус без реального клика по полю ввода — фокусируем Edit/Document через UIA + клик!
            await runWinGuiAgent(["focus_edit", Buffer.from(String(fr.hwnd), "utf8").toString("base64")], 3500);
            await new Promise((res) => setTimeout(res, 110));
            ({ list: curWins, active: actWin } = await checkActiveWin());
          }
          if (!matchesWinQuery(actWin, wantWin)) {
            return {
              ok: false,
              type,
              error: `Ввод отменён: активное окно сейчас «${(actWin && actWin.title) || "неизвестно"}», а ожидалось «${wantWin}».`
            };
          }
        }
      } else if (agentProEscRegistered) {
        // Если агент ранее открывал/фокусировал конкретное окно (например Блокнот/Edge),
        // а фокус внезапно оказался в Vektor AI или постороннем окне вроде Antigravity — возвращаем фокус в целевое окно!
        const actProc = String((actWin && actWin.process) || "");
        const isWrongSafeGuard = !actWin
          || isIgnoredOverlayWindow(actWin)
          || (/antigravity/i.test(actProc) && agentProLastAppHwnd > 0 && Number(actWin.hwnd) !== Number(agentProLastAppHwnd));
        if (isWrongSafeGuard && agentProLastAppHwnd > 0 && curWins.some((w) => Number(w.hwnd) === Number(agentProLastAppHwnd))) {
          const hwndB64 = Buffer.from(String(agentProLastAppHwnd), "utf8").toString("base64");
          await runWinGuiAgent(["focus_window", hwndB64], 3000);
          await new Promise((res) => setTimeout(res, 110));
          ({ list: curWins, active: actWin } = await checkActiveWin());
          if (!actWin || isIgnoredOverlayWindow(actWin) || Number(actWin.hwnd) !== Number(agentProLastAppHwnd)) {
            await runWinGuiAgent(["focus_edit", hwndB64], 3500);
            await new Promise((res) => setTimeout(res, 110));
            ({ list: curWins, active: actWin } = await checkActiveWin());
          }
        }
        if (!actWin || isIgnoredOverlayWindow(actWin)) {
          return {
            ok: false,
            type,
            error: `Ввод отменён в целях безопасности: активное окно «${(actWin && actWin.title) || "нет"}» не подходит для ввода. Сначала вызови window_focus на нужное окно.`
          };
        }
      }

      const targetWinTitle = (actWin && actWin.title) || wantWin || "активное окно";
      if (agentProEscRegistered) {
        const shortTxt = txt.replace(/\s+/g, " ").trim();
        const clipShort = shortTxt.length > 26 ? shortTxt.slice(0, 25) + "…" : shortTxt;
        const kChips = [`⌨️ ${clipShort}`];
        if (action.pressEnter) kChips.push("⏎ Enter");
        updateAgentProHud({ text: `⌨️ Ввожу в «${targetWinTitle.slice(0, 22)}»`, keys: kChips, keyKind: "text" });
      }

      // Для нативных Win32-редакторов (Блокнот Windows 10/11, WordPad и т.д.) вставляем текст НАПРЯМУЮ в Edit-контрол через EM_REPLACESEL:
      // мгновенно, с полной поддержкой русского/₽/CRLF, без зависимости от раскладки и с мгновенной проверкой WM_GETTEXTLENGTH!
      const crlfTxt = txt.replace(/\r?\n/g, "\r\n") + (action.pressEnter === true ? "\r\n" : "");
      if (actWin && actWin.hwnd) {
        const hwndB64 = Buffer.from(String(actWin.hwnd), "utf8").toString("base64");
        const txtB64 = Buffer.from(crlfTxt, "utf8").toString("base64");
        const ir = await runWinGuiAgent(["insert_edit_text", hwndB64, txtB64], 4000);
        if (ir && ir.ok && Number(ir.charsInEdit || 0) > 0) {
          return {
            ok: true,
            type,
            summaryText: `Текст вставлен напрямую в редактор «${ir.title || targetWinTitle}» (${txt.length} симв., подтверждено в поле: ${ir.charsInEdit} симв.).`
          };
        }
      }

      // Длинный или многострочный текст (> 40 символов или с переносами строк) вставляем мгновенно через буфер обмена + Ctrl+V
      // (быстро, без таймаута 8с и без риска смены фокуса во время печати!), с восстановлением буфера пользователя!
      const useClipboardPaste = txt.length > 40 || /[\r\n]/.test(txt);
      if (useClipboardPaste) {
        let prevClip = "";
        try { prevClip = clipboard.readText(); } catch (_) {}
        try {
          clipboard.writeText(txt.replace(/\r?\n/g, "\r\n"));
          await new Promise((res) => setTimeout(res, 45));
          const pr = await runWinGuiAgent(["hotkey", "Ctrl+V"], 4000);
          if (!pr || !pr.ok) return { ok: false, type, error: (pr && pr.error) || "Ошибка вставки текста (Ctrl+V)." };
          if (action.pressEnter === true) {
            await new Promise((res) => setTimeout(res, 50));
            await runWinGuiAgent(["hotkey", "Enter"], 3000);
          }
        } finally {
          setTimeout(() => {
            try { if (typeof prevClip === "string") clipboard.writeText(prevClip); } catch (_) {}
          }, 220);
        }
        return {
          ok: true,
          type,
          summaryText: `Вставлен текст (${txt.length} симв.) в окно «${targetWinTitle}»${action.pressEnter ? " + нажата Enter" : ""}.`
        };
      }

      const b64 = Buffer.from(txt, "utf8").toString("base64");
      const pressEnter = action.pressEnter === true ? "1" : "0";
      const r = await runWinGuiAgent(["type_text", b64, pressEnter], 8000);
      if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Ошибка ввода текста." };
      return {
        ok: true,
        type,
        summaryText: `Введён текст «${txt.slice(0, 80)}» в окно «${targetWinTitle}»${action.pressEnter ? " + нажата Enter" : ""}.`
      };
    }

    if (type === "hotkey") {
      const combo = String(action.combo || action.keys || "").trim();
      if (!combo) return { ok: false, type, error: "Не указана комбинация клавиш." };
      // 🛡️ ЗАЩИТА ОКОН: жёсткий запрет на комбинации, закрывающие или прячущие окна/вкладки пользователя
      const normTokens = combo
        .toLowerCase()
        .replace(/\s+/g, "")
        .split("+")
        .filter(Boolean)
        .map((t) => (t === "control" ? "ctrl" : (t === "lwin" || t === "rwin" || t === "meta" || t === "super" ? "win" : t)));
      const hasTok = (k) => normTokens.includes(k);
      const isForbiddenWinCombo =
        (hasTok("alt") && hasTok("f4")) ||
        (hasTok("win") && (hasTok("d") || hasTok("m") || hasTok("down") || hasTok("home"))) ||
        (hasTok("ctrl") && (hasTok("w") || hasTok("q"))) ||
        (hasTok("alt") && (hasTok("space") || hasTok("esc") || hasTok("escape")));
      if (isForbiddenWinCombo) {
        return {
          ok: false,
          type,
          combo,
          error: `⛔ Заблокировано защитой окон: комбинация «${combo}» запрещена, так как она закрывает, сворачивает или прячет окна/вкладки пользователя! Никогда не закрывай и не сворачивай чужие окна — если мешает окно входа, остановись и попроси пользователя.`
        };
      }
      if (agentProEscRegistered) {
        const parts = combo.split("+").map((p) => p.trim()).filter(Boolean);
        updateAgentProHud({ text: `⌘ Нажимаю ${combo}`, keys: parts.length ? parts : [combo], keyKind: "combo" });
      }
      // Если сам агент нажимает Esc (например, чтобы закрыть попап браузера), на миг снимаем глобальный Esc-перехват, чтобы агент не остановил сам себя!
      const sendsEsc = /(^|\+)\s*esc(ape)?\s*(\+|$)/i.test(combo);
      const restoreEsc = Boolean(sendsEsc && agentProEscRegistered);
      if (restoreEsc) {
        setAgentProGlobalEsc(false);
      }
      let r;
      try {
        r = await runWinGuiAgent(["hotkey", combo]);
      } finally {
        if (restoreEsc && !agentProGlobalAbort) {
          await new Promise((res) => setTimeout(res, 70));
          setAgentProGlobalEsc(true);
        }
      }
      if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || `Не удалось нажать ${combo}` };
      return { ok: true, type, combo, summaryText: `Нажата комбинация: ${combo}` };
    }

    if (type === "edit_file") {
      const fullPath = resolvePath(action.path);
      if (isProtectedSystemPath(fullPath)) {
        return { ok: false, type, error: `Запрещено изменять системный файл: ${fullPath}` };
      }
      if (!fs.existsSync(fullPath)) {
        return { ok: false, type, path: fullPath, error: `Файл не найден: ${fullPath}`, hint: "Проверь путь через list_dir или find_files." };
      }
      const rawEdits = Array.isArray(action.edits) && action.edits.length > 0
        ? action.edits
        : [{ target: action.target, replacement: action.replacement }];

      for (let vi = 0; vi < rawEdits.length; vi++) {
        const it = rawEdits[vi];
        if (!it || typeof it !== "object" || typeof it.target !== "string" || !it.target.length) {
          return { ok: false, type, path: fullPath, error: `Пустой или неверный target в правке #${vi + 1}.` };
        }
        if (typeof it.replacement !== "string") {
          return {
            ok: false,
            type,
            path: fullPath,
            error: `Не передано поле replacement (правка #${vi + 1}).`,
            hint: "Передай replacement строкой (для удаления фрагмента передай пустую строку \"\")."
          };
        }
      }

      const prevBuf = fs.readFileSync(fullPath);
      const decoded = decodeTextBuffer(prevBuf, 8192);
      if (!decoded.ok) {
        return {
          ok: false,
          type,
          path: fullPath,
          error: `Файл ${path.basename(fullPath)} является бинарным (${formatBytesHuman(prevBuf.length)}) и не поддерживает текстовую правку edit_file.`,
          hint: "Для пересоздания Office-документов (.docx/.xlsx/.pptx/.rtf) используй write_file."
        };
      }
      const prevContent = decoded.text;
      const hadCrlf = prevContent.includes("\r\n");
      const normPrev = prevContent.replace(/\r\n/g, "\n");

      // Атомарная проверка уникальности и позиций всех правок до изменения файла
      const located = [];
      for (let ei = 0; ei < rawEdits.length; ei++) {
        const item = rawEdits[ei] || {};
        const normTarget = String(item.target || "").replace(/\r\n/g, "\n");
        const normRepl = String(item.replacement ?? "").replace(/\r\n/g, "\n");
        if (!normTarget) {
          return { ok: false, type, path: fullPath, error: `Пустой target в правке #${ei + 1}.` };
        }
        const matchOffsets = [];
        let searchFrom = 0;
        while (searchFrom <= normPrev.length) {
          const idx = normPrev.indexOf(normTarget, searchFrom);
          if (idx === -1) break;
          matchOffsets.push(idx);
          searchFrom = idx + Math.max(1, normTarget.length);
        }
        if (matchOffsets.length === 0) {
          return {
            ok: false,
            type,
            path: fullPath,
            error: `Фрагмент target (правка #${ei + 1}) не найден в ${path.basename(fullPath)}.`,
            hint: "Прочитай актуальный файл через read_file (с номерами строк) и передай точный фрагмент target."
          };
        }
        if (matchOffsets.length > 1) {
          const matchLines = matchOffsets.slice(0, 10).map((off) => normPrev.slice(0, off).split("\n").length);
          return {
            ok: false,
            type,
            path: fullPath,
            matchLines,
            error: `Неоднозначная правка #${ei + 1}: найдено ${matchOffsets.length} совпадений target на строках ${matchLines.join(", ")}.`,
            hint: "Добавь 2–3 соседние строки контекста вокруг target, чтобы совпадение стало единственным."
          };
        }
        located.push({
          start: matchOffsets[0],
          end: matchOffsets[0] + normTarget.length,
          replacement: normRepl
        });
      }

      // Проверка перекрывающихся диапазонов при пакетной правке edits[]
      located.sort((a, b) => a.start - b.start);
      for (let k = 1; k < located.length; k++) {
        if (located[k].start < located[k - 1].end) {
          return {
            ok: false,
            type,
            path: fullPath,
            error: "Правки в массиве edits[] перекрываются друг с другом.",
            hint: "Объедини соседние правки в один элемент target/replacement."
          };
        }
      }

      // Применяем от конца файла к началу, чтобы не сдвигать индексы
      let nextContent = normPrev;
      for (let k = located.length - 1; k >= 0; k--) {
        const seg = located[k];
        nextContent = nextContent.slice(0, seg.start) + seg.replacement + nextContent.slice(seg.end);
      }
      if (hadCrlf) nextContent = nextContent.replace(/\n/g, "\r\n");
      const outBuf = encodeTextBufferWithMeta(nextContent, decoded, fullPath);
      fs.writeFileSync(fullPath, outBuf);
      const diffPreview = buildCompactEditDiff(located, normPrev);
      const undoId = `pcu_${++pcUndoSeq}_${Date.now()}`;
      pcAgentUndoMap.set(undoId, { kind: "write", path: fullPath, existed: true, prevBuf });
      return {
        ok: true,
        type,
        path: fullPath,
        name: path.basename(fullPath),
        editsApplied: located.length,
        undoId,
        diffLines: diffPreview.diffLines,
        diffStats: diffPreview.diffStats,
        summaryText: `Файл ${path.basename(fullPath)} успешно обновлён (применено правок: ${located.length}).`
      };
    }

    if (type === "check_runtime") {
      const target = String(action.target || "all").trim().toLowerCase();
      const lines = [];
      const runQuick = (exe, args, timeoutMs = 4000) =>
        new Promise((resolve) => {
          execFile(exe, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
            if (err) resolve({ ok: false, out: String(stderr || err.message || "").trim() });
            else resolve({ ok: true, out: String(stdout || stderr || "").trim() });
          });
        });

      let pyExe = "";
      if (target === "all" || target === "python" || (target !== "node" && target !== "git")) {
        for (const cand of ["python", "py"]) {
          const r = await runQuick(cand, ["--version"]);
          if (r.ok && /python\s+\d/i.test(r.out)) {
            pyExe = cand;
            lines.push(`Python (${cand}): ${r.out}`);
            break;
          }
        }
        if (!pyExe) lines.push("Python: не установлен");
      }
      if (target === "all" || target === "node") {
        const r = await runQuick("node", ["--version"]);
        lines.push(r.ok ? `Node.js: ${r.out}` : "Node.js: не установлен");
      }
      if (pyExe && target && !["all", "python", "node", "git"].includes(target) && /^[a-z0-9_.-]{1,40}$/i.test(target)) {
        const pkg = target.replace(/[^a-z0-9_]/gi, "");
        const r = await runQuick(pyExe, ["-c", `import ${pkg}; print(getattr(${pkg}, '__version__', 'installed'))`]);
        lines.push(r.ok ? `Python-пакет ${pkg}: установлен (${r.out || "OK"})` : `Python-пакет ${pkg}: НЕ установлен`);
      }
      return {
        ok: true,
        type,
        summaryText: `Проверка окружения на ПК:\n${lines.join("\n")}`
      };
    }

    if (type === "verify_code") {
      const fullPath = resolvePath(action.path);
      if (!fs.existsSync(fullPath)) {
        return { ok: false, type, path: fullPath, error: `Файл для проверки не найден: ${fullPath}`, summaryText: `Ошибка verify_code: файл не найден (${fullPath})` };
      }
      const ext = path.extname(fullPath).toLowerCase();
      const name = path.basename(fullPath);

      if (ext === ".html" || ext === ".htm") {
        const report = await verifyHtmlFileInSandbox(fullPath);
        return {
          ok: report.ok,
          type,
          path: fullPath,
          name,
          errors: report.errors,
          warnings: report.warnings,
          canvasInfo: report.canvasInfo,
          canvasChangedPct: report.canvasChangedPct,
          previewDataUrl: report.previewDataUrl || "",
          summaryText: report.summaryText,
          error: report.ok ? "" : (report.errors[0] || "Найдены ошибки при проверке HTML")
        };
      }

      if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
        const rawBuf = fs.readFileSync(fullPath);
        const dec = decodeTextBuffer(rawBuf, 8192);
        const code = dec.ok ? dec.text : rawBuf.toString("utf8");
        try {
          const vm = require("vm");
          new vm.Script(code, { filename: name });
          return {
            ok: true,
            type,
            path: fullPath,
            name,
            summaryText: `✅ Синтаксис JS (${name}) проверен через V8: 0 ошибок.`
          };
        } catch (synErr) {
          const msg = String((synErr && synErr.message) || synErr);
          if (/Cannot use import statement outside a module|Unexpected token ['"]?export['"]?/i.test(msg)) {
            const nodeChk = await new Promise((resolve) => {
              execFile(
                process.execPath,
                ["--check", fullPath],
                { windowsHide: true, timeout: 8000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } },
                (err, stdout, stderr) => {
                  resolve({ ok: !err, out: String(stderr || stdout || (err && err.message) || "").trim() });
                }
              );
            });
            if (nodeChk.ok) {
              return {
                ok: true,
                type,
                path: fullPath,
                name,
                summaryText: `✅ Синтаксис ES-модуля JS (${name}) проверен через Node --check: 0 ошибок.`
              };
            }
            return {
              ok: false,
              type,
              path: fullPath,
              name,
              error: nodeChk.out || msg,
              summaryText: `❌ Синтаксическая ошибка в ES-модуле ${name}:\n${nodeChk.out || msg}\nИсправь через edit_file и проверь снова через verify_code.`
            };
          }
          return {
            ok: false,
            type,
            path: fullPath,
            name,
            error: msg,
            summaryText: `❌ Синтаксическая ошибка в ${name}:\n${msg}\nИсправь через edit_file и проверь снова через verify_code.`
          };
        }
      }

      if (ext === ".json") {
        try {
          const rawBuf = fs.readFileSync(fullPath);
          const dec = decodeTextBuffer(rawBuf, 8192);
          if (!dec.ok) throw new Error("Файл является бинарным, а не JSON.");
          const cleanJson = dec.text.replace(/^\uFEFF/, "");
          JSON.parse(cleanJson);
          return { ok: true, type, path: fullPath, name, summaryText: `✅ JSON (${name}) валиден.` };
        } catch (jErr) {
          const msg = String((jErr && jErr.message) || jErr);
          return { ok: false, type, path: fullPath, name, error: msg, summaryText: `❌ Невалидный JSON в ${name}: ${msg}` };
        }
      }

      if (ext === ".py") {
        const pyDir = path.dirname(fullPath);
        const runQuick = (exe, args, opts = {}) =>
          new Promise((resolve) => {
            execFile(exe, args, { windowsHide: true, timeout: 8000, cwd: pyDir, ...opts }, (err, stdout, stderr) => {
              resolve({ ok: !err, stdout: String(stdout || "").trim(), stderr: String(stderr || "").trim(), err });
            });
          });
        let pyExe = "";
        for (const cand of ["python", "py"]) {
          const v = await runQuick(cand, ["--version"]);
          if (v.ok && /python\s+\d/i.test(v.stdout || v.stderr)) {
            pyExe = cand;
            break;
          }
        }
        if (!pyExe) {
          return {
            ok: false,
            type,
            path: fullPath,
            name,
            error: "Python не установлен на этом ПК.",
            summaryText: `⚠️ Python не найден на ПК — невозможно проверить ${name}. Предложи пользователю либо HTML5-версию (работает без Python), либо установку Python через winget.`
          };
        }
        const comp = await runQuick(pyExe, ["-m", "py_compile", fullPath]);
        if (!comp.ok) {
          const errOut = comp.stderr || comp.stdout || "SyntaxError";
          return {
            ok: false,
            type,
            path: fullPath,
            name,
            error: errOut,
            summaryText: `❌ Ошибка синтаксиса Python в ${name}:\n${errOut}\nИсправь через edit_file и проверь снова.`
          };
        }
        // Проверяем импортируемые модули с учётом папки самого файла в sys.path (локальные модули рядом с файлом!)
        const rawBuf = fs.readFileSync(fullPath);
        const dec = decodeTextBuffer(rawBuf, 8192);
        const src = dec.ok ? dec.text : rawBuf.toString("utf8");
        const mods = new Set();
        for (const m of src.matchAll(/^\s*(?:import|from)\s+([a-zA-Z0-9_]+)/gm)) {
          mods.add(m[1]);
        }
        const missing = [];
        for (const mod of Array.from(mods).slice(0, 12)) {
          const chk = await runQuick(pyExe, [
            "-c",
            `import importlib.util, sys; sys.path.insert(0, ${JSON.stringify(pyDir)}); sys.exit(0 if importlib.util.find_spec(${JSON.stringify(mod)}) else 1)`
          ]);
          if (!chk.ok) missing.push(mod);
        }
        if (missing.length) {
          return {
            ok: false,
            type,
            path: fullPath,
            name,
            error: `Отсутствуют пакеты: ${missing.join(", ")}`,
            summaryText: `⚠️ Синтаксис ${name} корректен, но на ПК не установлены Python-модули: ${missing.join(", ")}. Предложи установить их (pip install ${missing.join(" ")}) или сделай самодостаточную версию без сторонних библиотек / HTML5.`
          };
        }
        return {
          ok: true,
          type,
          path: fullPath,
          name,
          summaryText: `✅ Python-файл ${name} прошёл проверку: синтаксис OK (py_compile), все импортируемые модули доступны.`
        };
      }

      if (ext === ".ps1" || ext === ".psm1" || ext === ".psd1") {
        const escPsPath = fullPath.replace(/'/g, "''");
        const astCmd = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $errs=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${escPsPath}', [ref]$null, [ref]$errs); if ($errs -and $errs.Count -gt 0) { $errs | ForEach-Object { Write-Output ($_.Extent.StartLineNumber.ToString() + ':' + $_.Extent.StartColumnNumber.ToString() + ' ' + $_.Message) }; exit 1 }`;
        const psChk = await new Promise((resolve) => {
          execFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", astCmd], { windowsHide: true, timeout: 10000 }, (err, stdout, stderr) => {
            resolve({ ok: !err, out: String(stdout || stderr || (err && err.message) || "").trim() });
          });
        });
        if (!psChk.ok) {
          return {
            ok: false,
            type,
            path: fullPath,
            name,
            error: psChk.out || "Ошибка синтаксиса PowerShell",
            summaryText: `❌ Синтаксическая ошибка PowerShell в ${name}:\n${psChk.out}\nИсправь через edit_file и проверь снова через verify_code.`
          };
        }
        return {
          ok: true,
          type,
          path: fullPath,
          name,
          summaryText: `✅ Синтаксис PowerShell (${name}) проверен через AST Parser: 0 ошибок.`
        };
      }

      return {
        ok: true,
        type,
        path: fullPath,
        name,
        summaryText: `Файл ${name} существует (${formatBytesHuman(fs.statSync(fullPath).size)}).`
      };
    }

    if (type === "show_in_folder") {
      const fullPath = resolvePath(action.path);
      if (!fs.existsSync(fullPath)) {
        return { ok: false, path: fullPath, error: `Файл не найден: ${fullPath}` };
      }
      shell.showItemInFolder(fullPath);
      return { ok: true, type, path: fullPath, name: path.basename(fullPath) };
    }

    if (type === "delete_to_trash") {
      const fullPath = resolvePath(action.path);
      if (isProtectedSystemPath(fullPath)) {
        return { ok: false, type, path: fullPath, error: `Запрещено удалять системный путь: ${fullPath}` };
      }
      if (isProtectedUserRootPath(fullPath)) {
        return { ok: false, type, path: fullPath, error: `Запрещено удалять корневую папку пользователя целиком: ${fullPath} (можно удалять только конкретные файлы или подпапки внутри неё).` };
      }
      const isTurbo = Boolean(appConfig && appConfig.agentPermissionMode === "turbo");
      if (action.confirmed !== true && !isTurbo) {
        return { ok: false, needsConfirm: true, error: "Требуется подтверждение пользователя." };
      }
      if (!fs.existsSync(fullPath)) {
        return { ok: false, path: fullPath, error: `Файл не найден: ${fullPath}` };
      }
      await shell.trashItem(fullPath);
      return { ok: true, type, path: fullPath, name: path.basename(fullPath) };
    }

function isDangerousDestructiveCommand(cmd) {
  const s = String(cmd || "");
  if (!s.trim()) return "";
  if (/\b(?:format(?:\.com)?\s+[a-z]:|diskpart\b|cipher\s+\/w:|bcdedit\s+\/delete)/i.test(s)) {
    return "Опасная системная команда форматирования/очистки диска запрещена.";
  }
  const hasDeleteOp = /(?:\bRemove-Item\b|\bri\s+|\brm\s+|\bdel\s+|\berase\s+|\brd\s+|\brmdir\s+|\bClear-Content\b|DeleteDirectory|DeleteFile|::Delete\s*\(|trashItem|MoveHere\s*\()/i.test(s);
  if (!hasDeleteOp) return "";

  const low = s.toLowerCase();
  if (/(?:^|[\s"'=([\\])(?:[a-z]:\\windows\b|[a-z]:\\program\s*files(?:\s*\(x86\))?\b|[a-z]:\\recovery\b|[a-z]:\\\$recycle\.bin\b|[a-z]:\\(?:["'\s*]|$))/i.test(low)) {
    return "Запрещено удалять системные файлы или корень диска через run_command даже в режиме Турбо.";
  }
  const userRootRe = /(?:(?:\$env:userprofile|%userprofile%|c:\\users\\[^\\/\s"']+|~|\\users\\[^\\/\s"']+)(?:[\\/]+(?:desktop|documents|downloads|pictures|music|videos|appdata|localappdata))?|\b(?:desktop|documents|downloads|pictures|music|videos|appdata)\b|getfolderpath\(\s*['"](?:desktop|mydocuments|mypictures|mymusic|myvideos)['"]\s*\))/i;
  if (userRootRe.test(s)) {
    const isBulkOrRoot =
      /(?:get-childitem|\bgci\b|\bdir\b|\bls\b|\bforeach\b|foreach-object|\|\s*(?:remove-item|ri|rm|del|%)|-recurse|\/s\b|\*["'\s;)]|(?:desktop|documents|downloads|pictures|music|videos|appdata|userprofile)["'\s;)]|getfolderpath\()/i.test(s);
    if (isBulkOrRoot) {
      return "Запрещено удалять или массово очищать корневые папки пользователя (Desktop, Documents, Downloads, Профиль и т.д.) через run_command даже в режиме Турбо.";
    }
  }
  return "";
}

    if (type === "run_command") {
      const isTurbo = Boolean(appConfig && appConfig.agentPermissionMode === "turbo");
      if (action.confirmed !== true && !isTurbo) {
        return { ok: false, needsConfirm: true, error: "Требуется подтверждение пользователя." };
      }
      const cmd = String(action.command || "").trim();
      if (!cmd) return { ok: false, type, error: "Пустая команда." };
      const dangerErr = isDangerousDestructiveCommand(cmd);
      if (dangerErr) {
        return {
          ok: false,
          type,
          command: cmd,
          error: dangerErr,
          hint: "Удаляй только конкретные файлы через delete_to_trash; массовая очистка Desktop/Documents/Downloads/Профиля и системных папок запрещена."
        };
      }

      // Явный выбор оболочки: powershell (по умолчанию) или cmd — без скрытого переключения по регулярке!
      const shellKind = String(action.shell || "powershell").trim().toLowerCase() === "cmd" ? "cmd" : "powershell";
      const useCmd = shellKind === "cmd";

      const explicitCwd = String(action.cwd || "").trim();
      const cwd = explicitCwd ? resolvePath(explicitCwd) : resolvePath("");
      if (explicitCwd && (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory())) {
        return {
          ok: false,
          type,
          shell: shellKind,
          cwd,
          command: cmd,
          exit_code: -1,
          stdout: "",
          stderr: "",
          error: `Рабочая папка cwd не найдена: ${cwd}`
        };
      }
      const safeCwd = (fs.existsSync(cwd) && fs.statSync(cwd).isDirectory()) ? cwd : os.homedir();

      const shellExe = useCmd ? "cmd.exe" : "powershell.exe";
      const shellArgs = useCmd
        ? ["/d", "/s", "/c", `"chcp 65001>nul & ${cmd}"`]
        : [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${cmd}`
          ];

      // Фоновый запуск долгих задач без блокировки и polling-цикла
      if (action.background === true) {
        try {
          const bgArgs = useCmd
            ? ["/k", `chcp 65001>nul & ${cmd}`]
            : ["-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-Command", cmd];
          const bgChild = spawn(shellExe, bgArgs, {
            cwd: safeCwd,
            detached: true,
            stdio: "ignore",
            windowsHide: false
          });
          bgChild.on("error", () => {});
          bgChild.unref();
          return {
            ok: true,
            type,
            shell: shellKind,
            cwd: safeCwd,
            command: cmd,
            background: true,
            pid: bgChild.pid || 0,
            exit_code: 0,
            stdout: "",
            stderr: "",
            summaryText: `Запущено в фоне в отдельном окне ${shellKind} (PID ${bgChild.pid || "?"}).`
          };
        } catch (bgErr) {
          return {
            ok: false,
            type,
            shell: shellKind,
            cwd: safeCwd,
            command: cmd,
            exit_code: -1,
            stdout: "",
            stderr: String((bgErr && bgErr.message) || ""),
            error: (bgErr && bgErr.message) || "Не удалось запустить фоновый процесс"
          };
        }
      }

      const rawTimeout = action.timeout_sec !== undefined ? Number(action.timeout_sec) : Number(action.timeout);
      const cmdTimeoutMs = (isFinite(rawTimeout) && rawTimeout > 0)
        ? Math.max(2000, Math.min(120000, rawTimeout > 500 ? rawTimeout : rawTimeout * 1000))
        : 45000;

      const killProcessTree = (ch) => {
        if (ch && ch.pid && process.platform === "win32") {
          try {
            execFile("taskkill", ["/PID", String(ch.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, () => {});
          } catch (_) {}
        }
        try { if (ch) ch.kill(); } catch (_) {}
      };

      return await new Promise((resolve) => {
        const outBuf = createHeadTailBuffer(4096, 16384);
        const errBuf = createHeadTailBuffer(2048, 8192);
        const outDec = createWinConsoleDecoder();
        const errDec = createWinConsoleDecoder();
        let settled = false;
        let lastLiveEmit = 0;
        const child = spawn(shellExe, shellArgs, {
          cwd: safeCwd,
          windowsHide: true,
          windowsVerbatimArguments: useCmd
        });

        const emitLiveLine = (chunk) => {
          const lines = String(chunk || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          if (!lines.length) return;
          const lastLine = lines[lines.length - 1].slice(0, 120);
          const now = Date.now();
          if (now - lastLiveEmit < 250) return;
          lastLiveEmit = now;
          if (agentWin && !agentWin.isDestroyed()) {
            try { agentWin.webContents.send("pc-cmd-live", { line: lastLine }); } catch (_) {}
          }
          if (agentProEscRegistered) {
            updateAgentProHud({ state: "running", text: `📺 ${lastLine.slice(0, 44)}` });
          }
        };

        if (child.stdout) {
          child.stdout.on("data", (d) => {
            const s = outDec.write(d);
            if (s) {
              outBuf.append(s);
              emitLiveLine(s);
            }
          });
        }
        if (child.stderr) {
          child.stderr.on("data", (d) => {
            const s = errDec.write(d);
            if (s) {
              errBuf.append(s);
              emitLiveLine(s);
            }
          });
        }

        const finish = (ok, exitCode, errMsg = "") => {
          if (settled) return;
          settled = true;
          clearTimeout(tm);
          clearInterval(abortPoll);
          const tailOut = outDec.end();
          if (tailOut) outBuf.append(tailOut);
          const tailErr = errDec.end();
          if (tailErr) errBuf.append(tailErr);
          const cleanOut = outBuf.toString(6000);
          const cleanErr = errBuf.toString(3000);
          const psChainHint = (!ok && !useCmd && /(?:The token ['"]?(?:&&|\|\|)['"]?|Лексема\s+["']?(?:&&|\|\|)["']?)/i.test(cleanErr + "\n" + cleanOut))
            ? "Windows PowerShell 5.1 не поддерживает && и ||. Используй ';' для разделения команд или вызови run_command с shell='cmd'."
            : "";
          resolve({
            ok,
            type,
            shell: shellKind,
            cwd: safeCwd,
            command: cmd,
            exit_code: typeof exitCode === "number" ? exitCode : (ok ? 0 : -1),
            stdout: cleanOut,
            stderr: cleanErr,
            ...(psChainHint ? { hint: psChainHint } : {}),
            error: ok ? "" : (errMsg || cleanErr.slice(0, 1200) || "Ошибка команды")
          });
        };

        const tm = setTimeout(() => {
          killProcessTree(child);
          finish(false, -1, `Таймаут команды (${Math.round(cmdTimeoutMs / 1000)}с). Если задача долгая, запусти с background=true.`);
        }, cmdTimeoutMs);

        const abortPoll = setInterval(() => {
          if (agentProGlobalAbort) {
            killProcessTree(child);
            finish(false, -1, "Остановлено пользователем (Esc).");
          }
        }, 180);

        child.on("error", (err) => finish(false, -1, (err && err.message) || "Не удалось запустить команду"));
        child.on("close", (code) => finish(code === 0, typeof code === "number" ? code : -1, code === 0 ? "" : `Команда завершилась с кодом ${code}`));
      });
    }

    if (type === "web_search") {
      const q = String(action.query || action.q || "").trim();
      if (!q) return { ok: false, error: "Пустой поисковый запрос." };
      const headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7"
      };
      const decodeHtml = (s) =>
        String(s || "")
          .replace(/<[^>]+>/g, " ")
          .replace(/&amp;/g, "&")
          .replace(/&quot;/g, '"')
          .replace(/&#x27;|&#39;|&apos;/g, "'")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&nbsp;/g, " ")
          .replace(/\s+/g, " ")
          .trim();

      let results = [];
      // 1. DuckDuckGo HTML (без VPN и без API-ключа)
      try {
        const resp = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
          headers,
          signal: AbortSignal.timeout(10000)
        });
        if (resp.ok) {
          const html = await resp.text();
          const parts = html.split(/class="result\s+results_links/i).slice(1);
          for (const chunk of parts) {
            if (results.length >= 6) break;
            const aM = chunk.match(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
            if (!aM) continue;
            let url = aM[1] || "";
            const ud = url.match(/uddg=([^&]+)/);
            if (ud) {
              try { url = decodeURIComponent(ud[1]); } catch (_) {}
            }
            if (!/^https?:\/\//i.test(url)) continue;
            const snM = chunk.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
            results.push({
              title: decodeHtml(aM[2]),
              url,
              snippet: decodeHtml(snM ? snM[1] : "").slice(0, 260)
            });
          }
        }
      } catch (_) {}

      // 2. Резерв: Bing HTML (cc=RU&setlang=ru-RU — чистая выдача без мусора Bing RSS!)
      if (!results.length) {
        try {
          const resp = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(q)}&cc=RU&setlang=ru-RU`, {
            headers,
            signal: AbortSignal.timeout(10000)
          });
          if (resp.ok) {
            const html = await resp.text();
            const parts = html.split(/<li\s+class="b_algo"/i).slice(1);
            for (const ch of parts) {
              if (results.length >= 6) break;
              const h2 = ch.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
              if (!h2) continue;
              const aM = h2[1].match(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
              if (!aM) continue;
              let url = String(aM[1] || "").replace(/&amp;/g, "&");
              const uM = url.match(/[?&]u=a1([A-Za-z0-9_-]+)/);
              if (uM) {
                try {
                  const b64 = uM[1].replace(/-/g, "+").replace(/_/g, "/");
                  const dec = Buffer.from(b64, "base64").toString("utf8");
                  if (/^https?:\/\//i.test(dec)) url = dec;
                } catch (_) {}
              }
              if (!/^https?:\/\//i.test(url)) continue;
              const snM = ch.match(/<div\s+class="b_caption"[^>]*>([\s\S]*?)<\/div>/i) || ch.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
              results.push({
                title: decodeHtml(aM[2]),
                url,
                snippet: decodeHtml(snM ? snM[1] : "").slice(0, 260)
              });
            }
          }
        } catch (_) {}
      }

      if (!results.length) {
        return { ok: false, type, query: q, error: "Не удалось получить результаты поиска (проверьте интернет)." };
      }

      const summaryText = `Результаты поиска «${q}» (${results.length}):\n` +
        results.map((r, i) => `${i + 1}. ${r.title}\n   URL: ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`).join("\n");
      return {
        ok: true,
        type,
        query: q,
        count: results.length,
        results,
        stdout: results.slice(0, 4).map((r, i) => `${i + 1}. ${r.title} — ${r.url}`).join("\n"),
        summaryText
      };
    }

    if (type === "fetch_url") {
      const rawUrl = String(action.url || "").trim();
      let parsedUrl;
      try { parsedUrl = new URL(rawUrl); } catch (_) {
        return { ok: false, error: "Некорректный URL." };
      }
      if (!/^https?:$/i.test(parsedUrl.protocol)) {
        return { ok: false, error: "Разрешены только http/https ссылки." };
      }
      const hostLow = parsedUrl.hostname.toLowerCase();
      if (hostLow === "localhost" || /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(hostLow)) {
        return { ok: false, error: "Доступ к локальным адресам запрещён." };
      }

      const resp = await fetch(parsedUrl.toString(), {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"
        },
        redirect: "follow",
        signal: AbortSignal.timeout(12000)
      });
      if (!resp.ok) {
        return { ok: false, url: rawUrl, error: `Сайт вернул HTTP ${resp.status}` };
      }
      const ctype = String(resp.headers.get("content-type") || "").toLowerCase();
      if (/octet-stream|zip|exe|msi|pdf|image\/|video\/|audio\//i.test(ctype)) {
        return { ok: false, url: rawUrl, error: `Это бинарный файл (${ctype}). Используйте download_file, чтобы скачать его.` };
      }
      const rawBuf = Buffer.from(await resp.arrayBuffer()).subarray(0, 320000);
      const headerCsM = ctype.match(/charset\s*=\s*["']?([a-z0-9_-]+)/i);
      const headAscii = rawBuf.subarray(0, 2048).toString("latin1");
      const metaCsM = headAscii.match(/<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_-]+)/i);
      const detectedCs = String((headerCsM && headerCsM[1]) || (metaCsM && metaCsM[1]) || "").toLowerCase();
      let rawText = "";
      if (/^(?:windows-?1251|cp1251|win-?1251)$/i.test(detectedCs)) {
        rawText = new TextDecoder("windows-1251").decode(rawBuf).slice(0, 260000);
      } else {
        try {
          rawText = new TextDecoder("utf-8", { fatal: true }).decode(rawBuf).slice(0, 260000);
        } catch (_) {
          rawText = new TextDecoder("windows-1251").decode(rawBuf).slice(0, 260000);
        }
      }
      const isPlainOrJson = /(?:application\/json|\+json|text\/plain)/i.test(ctype) && !ctype.includes("html");
      const dlLinks = [];
      const baseHref = resp.url || parsedUrl.toString();
      if (!isPlainOrJson && (ctype.includes("html") || /<html|<body/i.test(rawText.slice(0, 500)))) {
        for (const lm of rawText.matchAll(/href=["']([^"'#\s]+)["']/gi)) {
          if (dlLinks.length >= 12) break;
          const rawHref = String(lm[1] || "").trim();
          if (!rawHref || /^(?:javascript:|mailto:|tel:|data:)/i.test(rawHref)) continue;
          if (!/(?:\.exe|\.msi|\.zip|\.7z|\.tar\.gz|\.dmg|\/releases\/download\/|\/releases\/tag\/|\/downloads?\/[^"']+\.(?:zip|exe|msi|7z))/i.test(rawHref)) continue;
          try {
            const absUrl = new URL(rawHref, baseHref).toString();
            if (/^https?:$/i.test(new URL(absUrl).protocol) && !dlLinks.includes(absUrl)) {
              dlLinks.push(absUrl);
            }
          } catch (_) {}
        }
      }
      // Вырезаем навигацию, боковые меню, шапки и подвалы ДО обрезки текста,
      // чтобы документация (например esphome.io) отдавала суть и примеры кода с первого запроса!
      const stripChrome = (htmlStr) =>
        String(htmlStr || "")
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<script\b[\s\S]*$/i, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<style\b[\s\S]*$/i, " ")
          .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
          .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
          .replace(/<nav\b[\s\S]*?<\/nav>/gi, " ")
          .replace(/<aside\b[\s\S]*?<\/aside>/gi, " ")
          .replace(/<header\b[\s\S]*?<\/header>/gi, " ")
          .replace(/<footer\b[\s\S]*?<\/footer>/gi, " ");
      const htmlToPlain = (htmlStr) =>
        stripChrome(htmlStr)
          .replace(/<[^>]+>/g, " ")
          .replace(/&amp;/g, "&")
          .replace(/&quot;/g, '"')
          .replace(/&#x27;|&#39;|&apos;/g, "'")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&nbsp;/g, " ")
          .replace(/\s+/g, " ")
          .trim();

      const isHtmlDoc = !isPlainOrJson && (ctype.includes("html") || /<!doctype\s+html|<html\b|<body\b|<script\b|<div\b/i.test(rawText.slice(0, 1200)));
      let cleanText = "";
      if (isPlainOrJson) {
        cleanText = rawText.trim();
      } else {
        if (isHtmlDoc) {
          const mainM = rawText.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) || rawText.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
          if (mainM) {
            const mainClean = htmlToPlain(mainM[1]);
            if (mainClean.length >= 350) cleanText = mainClean;
          }
        }
        if (!cleanText) cleanText = htmlToPlain(rawText);
      }
      if ((isHtmlDoc || cleanText.length === 0) && cleanText.length < 80 && dlLinks.length === 0) {
        return {
          ok: false,
          type,
          url: resp.url || rawUrl,
          error: "Страница пуста (требуется JS/браузер). Открой её через open_url или используй web_search."
        };
      }
      const maxLen = 11000;
      const truncated = cleanText.length > maxLen;
      const content = cleanText.slice(0, maxLen);
      const linksNote = dlLinks.length ? `\n\nСсылки на скачивание со страницы:\n${dlLinks.join("\n")}` : "";
      return {
        ok: true,
        type,
        url: resp.url || rawUrl,
        sizeText: formatBytesHuman(Buffer.byteLength(content, "utf8")),
        truncated,
        content,
        summaryText: `Страница ${resp.url || rawUrl}${truncated ? " (сокращено)" : ""}:\n${content}${linksNote}`
      };
    }

    if (type === "search_program") {
      const q = String(action.query || action.name || "").trim();
      if (!q) return { ok: false, error: "Укажите название программы." };
      const stripAnsi = (s) => String(s || "").replace(/\x1B\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1B\][^\x07]*\x07/g, "");
      return await new Promise((resolve) => {
        execFile(
          "winget",
          ["search", q, "--accept-source-agreements", "--disable-interactivity"],
          { windowsHide: true, timeout: 25000, maxBuffer: 512 * 1024 },
          (err, stdout, stderr) => {
            if (err && err.code === "ENOENT") {
              resolve({
                ok: false,
                type,
                query: q,
                error: "Менеджер пакетов winget не найден на этом ПК.",
                hint: "Используй web_search + download_file с официального сайта программы или установи App Installer из Microsoft Store."
              });
              return;
            }
            const raw = stripAnsi(stdout).replace(/\r/g, "\n");
            const lines = raw
              .split("\n")
              .map((l) => l.trim())
              .filter((l) => l && !/^[-\\|/\s]+$/.test(l) && !/^\d+%/.test(l));
            const cleaned = lines.slice(0, 14).join("\n").slice(0, 2600);
            if (!cleaned) {
              resolve({ ok: false, type, query: q, error: stripAnsi(stderr) || (err && err.message) || "Ничего не найдено в winget" });
              return;
            }
            resolve({
              ok: true,
              type,
              query: q,
              stdout: cleaned.slice(0, 1200),
              summaryText: `Результаты winget search "${q}":\n${cleaned}`
            });
          }
        );
      });
    }

    if (type === "install_program") {
      const isTurbo = Boolean(appConfig && appConfig.agentPermissionMode === "turbo");
      if (action.confirmed !== true && !isTurbo) {
        return { ok: false, needsConfirm: true, error: "Требуется подтверждение пользователя." };
      }
      const wingetId = String(action.wingetId || action.id || "").trim();
      if (!/^[A-Za-z0-9._+-]{2,140}$/.test(wingetId)) {
        return { ok: false, error: `Некорректный идентификатор пакета winget: ${wingetId}` };
      }
      return await new Promise((resolve) => {
        execFile(
          "winget",
          ["install", "--id", wingetId, "-e", "--accept-package-agreements", "--accept-source-agreements"],
          { windowsHide: true, timeout: 300000, maxBuffer: 1024 * 1024 },
          (err, stdout, stderr) => {
            const out = String(stdout || "").replace(/\r/g, "\n").split("\n").map((l) => l.trim()).filter((l) => l && !/^[-\\|/\s]+$/.test(l)).slice(-12).join("\n");
            const errTxt = String(stderr || "").trim().slice(0, 1500);
            const alreadyInstalled = /уже установлен|already installed|no applicable upgrade/i.test(out + " " + errTxt);
            resolve({
              ok: !err || alreadyInstalled,
              type,
              wingetId,
              name: action.name || wingetId,
              stdout: out.slice(0, 2400),
              stderr: errTxt,
              error: (!err || alreadyInstalled) ? "" : (errTxt || out || (err && err.message) || "Ошибка установки winget")
            });
          }
        );
      });
    }

    if (type === "download_file") {
      const isTurbo = Boolean(appConfig && appConfig.agentPermissionMode === "turbo");
      if (action.confirmed !== true && !isTurbo) {
        return { ok: false, needsConfirm: true, error: "Требуется подтверждение пользователя." };
      }
      const rawUrl = String(action.url || "").trim();
      let parsedUrl;
      try { parsedUrl = new URL(rawUrl); } catch (_) {
        return { ok: false, error: "Некорректная ссылка на скачивание." };
      }
      if (!/^https?:$/i.test(parsedUrl.protocol)) {
        return { ok: false, error: "Разрешены только http/https ссылки." };
      }
      const hostLow = parsedUrl.hostname.toLowerCase();
      if (hostLow === "localhost" || /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(hostLow)) {
        return { ok: false, error: "Скачивание с локальных адресов запрещено." };
      }

      const resp = await fetch(parsedUrl.toString(), {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36" },
        redirect: "follow",
        signal: AbortSignal.timeout(180000)
      });
      if (!resp.ok || !resp.body) {
        return { ok: false, error: `Не удалось скачать файл (HTTP ${resp.status})` };
      }

      let fname = String(action.filename || "").trim();
      if (!fname) {
        const cd = String(resp.headers.get("content-disposition") || "");
        const m = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';\r\n]+)/i);
        if (m) {
          try { fname = decodeURIComponent(m[1]); } catch (_) { fname = m[1]; }
        }
      }
      if (!fname) {
        fname = path.basename(new URL(resp.url || rawUrl).pathname) || "downloaded_file.bin";
      }
      fname = fname.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").slice(0, 120) || "downloaded_file.bin";

      const targetDir = resolvePath(action.folder || "Downloads");
      if (isProtectedSystemPath(targetDir)) {
        return { ok: false, error: "Запрещено сохранять в системную папку." };
      }
      fs.mkdirSync(targetDir, { recursive: true });
      const destPath = path.join(targetDir, fname);

      const MAX_DL_BYTES = 500 * 1024 * 1024;
      let totalBytes = 0;
      const ws = fs.createWriteStream(destPath);
      const reader = resp.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > MAX_DL_BYTES) {
            reader.cancel();
            ws.destroy();
            try { fs.unlinkSync(destPath); } catch (_) {}
            return { ok: false, error: "Файл превышает лимит 500 МБ." };
          }
          ws.write(Buffer.from(value));
        }
        await new Promise((res, rej) => { ws.end(); ws.on("finish", res); ws.on("error", rej); });
      } catch (dlErr) {
        ws.destroy();
        try { fs.unlinkSync(destPath); } catch (_) {}
        throw dlErr;
      }

      const undoId = `pcu_${++pcUndoSeq}_${Date.now()}`;
      pcAgentUndoMap.set(undoId, { kind: "write", path: destPath, existed: false, prevBuf: null });
      return {
        ok: true,
        type,
        path: destPath,
        name: fname,
        bytes: totalBytes,
        sizeText: formatBytesHuman(totalBytes),
        undoId
      };
    }

    return { ok: false, error: `Неизвестное действие: ${type}` };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err || "Ошибка файловой операции") };
  }
}

// ==================== ЛОКАЛЬНЫЕ БЫСТРЫЕ СКРИПТЫ (0 ₽ БЕЗ ИИ) И ЭКОНОМИЯ ТОКЕНОВ ====================
let v42ToolsInstance = null;
function getV42Tools() {
  if (!v42ToolsInstance) {
    v42ToolsInstance = require(path.join(__dirname, "helpers", "v42-tools.js"));
  }
  return v42ToolsInstance;
}
let localScriptsEngine = null;
function getLocalScriptsEngine() {
  if (localScriptsEngine) return localScriptsEngine;
  const { createLocalScriptsEngine } = require(path.join(__dirname, "helpers", "local-scripts.js"));
  localScriptsEngine = createLocalScriptsEngine({
    app,
    clipboard,
    shell,
    Notification,
    execFile,
    spawn,
    crypto,
    fs,
    path,
    os,
    executePcAgentAction,
    getConfig: () => appConfig
  });
  return localScriptsEngine;
}

async function tryLocalFastScript(payload = {}) {
  try {
    return await getLocalScriptsEngine().tryLocalFastScript(payload);
  } catch (_) {
    return { handled: false };
  }
}

function compactMessagesForLlm(messages = [], opts = {}) {
  return agentContext.compactCanonicalContext(messages, opts);
}

async function undoPcAgentAction(undoId) {
  const rec = pcAgentUndoMap.get(undoId);
  if (!rec) return { ok: false, error: "Нет данных для отката." };
  pcAgentUndoMap.delete(undoId);
  try {
    if (rec.kind === "write") {
      if (rec.existed && rec.prevBuf !== null) {
        fs.writeFileSync(rec.path, rec.prevBuf);
        return { ok: true, message: `Восстановлен исходный файл: ${path.basename(rec.path)}` };
      }
      if (fs.existsSync(rec.path)) {
        await shell.trashItem(rec.path);
      }
      return { ok: true, message: `Созданный файл отправлен в Корзину: ${path.basename(rec.path)}` };
    }
    if (rec.kind === "mkdir") {
      if (fs.existsSync(rec.path)) {
        await shell.trashItem(rec.path);
      }
      return { ok: true, message: `Созданная папка отправлена в Корзину: ${path.basename(rec.path)}` };
    }
    if (rec.kind === "move") {
      if (fs.existsSync(rec.to)) {
        fs.renameSync(rec.to, rec.from);
        return { ok: true, message: `Возвращено обратно: ${path.basename(rec.from)}` };
      }
    }
    return { ok: false, error: "Не удалось откатить изменение." };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "Ошибка отката" };
  }
}

async function undoPcAgentBatch(undoIds) {
  const list = Array.isArray(undoIds) ? undoIds.filter(Boolean) : [];
  if (!list.length) return { ok: true, undoneCount: 0, failedCount: 0, details: [] };
  let undoneCount = 0;
  let failedCount = 0;
  const details = [];
  // Откатываем в обратном порядке (последние правки -> создание файла -> создание папки)
  for (let i = list.length - 1; i >= 0; i--) {
    const r = await undoPcAgentAction(list[i]);
    if (r && r.ok) {
      undoneCount++;
      if (r.message) details.push(r.message);
    } else {
      failedCount++;
      if (r && r.error) details.push(r.error);
    }
  }
  return { ok: undoneCount > 0 || failedCount === 0, undoneCount, failedCount, details };
}

// ==================== СИСТЕМНЫЙ ТРЕЙ ====================
function loadTrayIcon() {
  const icoPath = getAssetPath("icon.ico");
  const pngPath = getAssetPath("tray.png");
  try {
    if (fs.existsSync(icoPath)) {
      const ico = nativeImage.createFromPath(icoPath);
      if (ico && !ico.isEmpty()) return ico;
    }
  } catch (_) {}
  try {
    if (fs.existsSync(pngPath)) {
      const buf = fs.readFileSync(pngPath);
      const img = nativeImage.createFromBuffer(buf);
      if (img && !img.isEmpty()) return img.resize({ width: 16, height: 16 });
    }
  } catch (_) {}
  return nativeImage.createFromPath(pngPath);
}

function buildTray() {
  try {
    if (tray && !tray.isDestroyed()) {
      updateTrayMenu();
      return;
    }
    const icon = loadTrayIcon();
    tray = new Tray(icon);
    const hk = getHotkeys();
    tray.setToolTip(`Vektor AI v${app.getVersion()} · ${hk.capture || "F2"} экран · ${hk.textPrimary || hk.textSecondary || "Alt+Q"} текст · ${hk.agent || "F8"} чат`);
    tray.on("click", () => {
      hideCustomTrayMenu();
      openAgentWindow();
    });
    tray.on("double-click", () => {
      hideCustomTrayMenu();
      openAgentWindow();
    });
    tray.on("right-click", (_ev, bounds) => {
      toggleCustomTrayMenu(bounds);
    });
    ensureTrayMenuWindow();
    updateTrayMenu();
  } catch (_) {}
}

function ensureTray() {
  if (!tray || tray.isDestroyed()) {
    buildTray();
  }
}

function getRealExePath() {
  return (process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(process.env.PORTABLE_EXECUTABLE_FILE))
    ? process.env.PORTABLE_EXECUTABLE_FILE
    : process.execPath;
}

function getAutoStartEnabled() {
  try {
    const p = getRealExePath();
    const st = app.getLoginItemSettings({ path: p });
    return Boolean(st && st.openAtLogin);
  } catch (_) {
    return Boolean(appConfig.autostartEnabled);
  }
}

function setAutoStartEnabled(enabled) {
  const flag = Boolean(enabled);
  appConfig.autostartEnabled = flag;
  saveConfig();
  try {
    const p = getRealExePath();
    app.setLoginItemSettings({ openAtLogin: flag, path: p });
    // Если пользователь включает автозапуск — снимаем возможную блокировку в Диспетчере задач Windows (StartupApproved\Run)
    if (flag && process.platform === "win32") {
      execFile(
        "powershell.exe",
        [
          "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command",
          "Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' -Name 'electron.app.DeepSeek Assistant' -ErrorAction SilentlyContinue"
        ],
        { windowsHide: true, timeout: 6000 },
        () => {}
      );
    }
  } catch (_) {}
  updateTrayMenu();
  return flag;
}

// Удаляем старые/дублирующие записи автозапуска (например, от прошлой portable-версии DeepSeek-Assistant.exe)
function cleanupLegacyAutostartEntries(currentExe) {
  if (process.platform !== "win32" || !app.isPackaged) return;
  try {
    const normCurrent = path.resolve(String(currentExe || "")).toLowerCase();
    // 1. Зачистка устаревших ярлыков в папке «Автозагрузка» (Startup)
    try {
      const startupDir = path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
      if (startupDir && fs.existsSync(startupDir)) {
        for (const f of fs.readdirSync(startupDir)) {
          if (/deepseek[\s_-]?assistant/i.test(f) && /\.(lnk|url|bat|cmd)$/i.test(f)) {
            try { fs.unlinkSync(path.join(startupDir, f)); } catch (_) {}
          }
        }
      }
    } catch (_) {}

    // 2. Зачистка устаревших записей в HKCU\...\Run (корректно парсим пути с пробелами в кавычках!)
    const escPs = (s) => String(s || "").replace(/'/g, "''");
    const psCmd = [
      `$cur = '${escPs(normCurrent)}'`,
      `$runKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'`,
      `$props = Get-ItemProperty -Path $runKey -ErrorAction SilentlyContinue`,
      `if ($props) {`,
      `  foreach ($p in $props.PSObject.Properties) {`,
      `    if ($p.Name -like 'PS*') { continue }`,
      `    $n = [string]$p.Name; $v = [string]$p.Value`,
      `    if (($n -match 'DeepSeek[\\s_-]?Assistant|deepseek-desktop-assistant') -or ($v -match 'DeepSeek[\\s_-]?Assistant|deepseek-desktop-assistant')) {`,
      `      if ($v -match '^\\s*"([^"]+)"') { $clean = $Matches[1].Trim().ToLower() } else { $clean = ($v -replace '^\\s*(\\S+).*$', '$1').Trim().ToLower() }`,
      `      if ($clean -ne $cur) { Remove-ItemProperty -Path $runKey -Name $n -ErrorAction SilentlyContinue }`,
      `    }`,
      `  }`,
      `}`
    ].join("; ");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", psCmd],
      { windowsHide: true, timeout: 10000 },
      () => {}
    );
  } catch (_) {}
}

// Если пользователь обновился со старой portable-версии (v2.5.x) через автообновление
// (или запустил установщик с рабочего стола) — аккуратно прячем установщик в папку «Загрузки»
function handlePostInstallSetupMove() {
  if (process.platform !== "win32" || !app.isPackaged) return;
  try {
    const localBase = process.env.LOCALAPPDATA || app.getPath("userData");
    const markerPath = path.join(localBase, "DeepSeekAssistant", ".installer-source.txt");
    if (!fs.existsSync(markerPath)) return;
    const rawBuf = fs.readFileSync(markerPath);
    try { fs.unlinkSync(markerPath); } catch (_) {}
    const hasNulls = rawBuf.includes(0x00);
    const isUtf16LeBom = rawBuf.length >= 2 && rawBuf[0] === 0xFF && rawBuf[1] === 0xFE;
    const raw = (isUtf16LeBom ? rawBuf.slice(2).toString("utf16le") : hasNulls ? rawBuf.toString("utf16le") : rawBuf.toString("utf8"))
      .replace(/^\uFEFF/, "")
      .replace(/\0/g, "")
      .trim();
    if (!raw || !fs.existsSync(raw)) return;

    const srcPath = path.resolve(raw);
    const baseName = path.basename(srcPath);
    const lowerSrc = srcPath.toLowerCase();

    // Никогда не трогаем файлы разработки (dist/scratch) и не трогаем, если уже в «Загрузках»
    let downloadsDir = "";
    try { downloadsDir = app.getPath("downloads"); } catch (_) {}
    if (!downloadsDir) downloadsDir = path.join(os.homedir(), "Downloads");
    const normDownloads = path.resolve(downloadsDir).toLowerCase();
    if (lowerSrc.startsWith(normDownloads + "\\") || lowerSrc.includes("\\dist\\") || lowerSrc.includes("\\scratch\\")) {
      return;
    }

    // Остаток обновления со старой portable-версии (DeepSeek-Assistant.exe / *.new.exe) — переносим всегда.
    // Для тестеров также переносим Vektor-AI-Setup*.exe / DeepSeek-Assistant-Setup*.exe (например, если запускали с рабочего стола).
    const isLegacyPortableUpgrade = /^deepseek-assistant(\.exe|-v[\d.]+\.new\.exe)$/i.test(baseName);
    const isTesterSetupOnDesktop = !IS_DEV_LOG_RECEIVER && /^(?:vektor-ai|deepseek-assistant)-setup.*\.exe$/i.test(baseName);
    if (!isLegacyPortableUpgrade && !isTesterSetupOnDesktop) {
      return;
    }

    fs.mkdirSync(downloadsDir, { recursive: true });
    const destPath = path.join(downloadsDir, `Vektor-AI-Setup-v${app.getVersion()}.exe`);

    let attempts = 0;
    const tryMove = () => {
      attempts++;
      try {
        if (!fs.existsSync(srcPath)) return;
        try {
          if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        } catch (_) {}
        try {
          fs.renameSync(srcPath, destPath);
        } catch (_) {
          fs.copyFileSync(srcPath, destPath);
          fs.unlinkSync(srcPath);
        }
        // Удаляем более старые установщики Vektor-AI-Setup*.exe / DeepSeek-Assistant-Setup*.exe в «Загрузках»
        try {
          for (const f of fs.readdirSync(downloadsDir)) {
            const full = path.join(downloadsDir, f);
            if (/^(?:Vektor-AI|DeepSeek-Assistant)-Setup.*\.exe$/i.test(f) && path.resolve(full).toLowerCase() !== path.resolve(destPath).toLowerCase()) {
              try { fs.unlinkSync(full); } catch (_) {}
            }
          }
        } catch (_) {}
      } catch (_) {
        if (attempts < 20) setTimeout(tryMove, 500);
      }
    };
    setTimeout(tryMove, 600);
  } catch (_) {}
}

function getEffectiveFeatureCaps() {
  const ultra = Boolean(appConfig.ultraChatOnlyMode);
  const remoteActive = Boolean(appConfig.remoteOptApplied && appConfig.remoteOptProfile && typeof appConfig.remoteOptProfile === "object");
  const rp = remoteActive ? appConfig.remoteOptProfile : null;
  if (ultra) {
    return {
      ultra: true,
      remoteApplied: false,
      allowModelSelect: rp ? rp.allowModelSelect !== false : true,
      allowF2: false,
      allowAltQ: false,
      allowPtt: false,
      allowAmbient: false,
      allowDock: false,
      allowBrowserAutoSelect: false,
      allowPcAgent: true,
      allowLocalScripts: false,
      disableAnimations: true
    };
  }
  if (rp) {
    return {
      ultra: false,
      remoteApplied: true,
      allowModelSelect: rp.allowModelSelect !== false,
      allowF2: rp.allowF2 !== false,
      allowAltQ: rp.allowAltQ !== false,
      allowPtt: rp.allowPtt !== false,
      allowAmbient: rp.allowAmbient !== false,
      allowDock: rp.allowAmbient !== false,
      allowBrowserAutoSelect: rp.allowAltQ !== false,
      allowPcAgent: rp.allowPcAgent !== false,
      allowLocalScripts: rp.allowLocalScripts !== false,
      disableAnimations: Boolean(rp.disableAnimations)
    };
  }
  return {
    ultra: false,
    remoteApplied: false,
    allowModelSelect: true,
    allowF2: true,
    allowAltQ: true,
    allowPtt: true,
    allowAmbient: true,
    allowDock: true,
    allowBrowserAutoSelect: true,
    allowPcAgent: true,
    allowLocalScripts: true,
    disableAnimations: false
  };
}

function applyOptimizationCapsRuntime() {
  const caps = getEffectiveFeatureCaps();
  if (!caps.allowBrowserAutoSelect) {
    try { stopBrowserSelectWatcher(); } catch (_) {}
  } else if (appConfig.browserAutoSelectMenu) {
    try { startBrowserSelectWatcher(); } catch (_) {}
  }
  if (!caps.allowAmbient) {
    try { stopSystemAudioMonitor(); } catch (_) {}
    try {
      if (ambientWin && !ambientWin.isDestroyed()) ambientWin.close();
    } catch (_) {}
    try {
      if (dockWin && !dockWin.isDestroyed()) dockWin.close();
    } catch (_) {}
  }
  if (!caps.allowModelSelect) {
    appConfig.agentModel = DEFAULT_GEMINI_MODEL;
    appConfig.previousAgentModel = "";
  }
  if (caps.ultra) {
    try { stopClipboardHistoryWatcher(); } catch (_) {}
  } else {
    try { startClipboardHistoryWatcher(); } catch (_) {}
  }
  try { registerAllGlobalShortcuts(); } catch (_) {}
  try { updateTrayMenu(); } catch (_) {}
  return caps;
}

function buildTrayMenuState() {
  const caps = getEffectiveFeatureCaps();
  const amb = appConfig.ambient || {};
  const ambientStatus = !amb.enabled
    ? "Пауза"
    : (ambientDucked && amb.autoDuck ? "Тише" : "Играет");
  let priceSuffix = "";
  let priceAlert = false;
  if (IS_DEV_LOG_RECEIVER) {
    try {
      const pSt = loadDevPriceMonitorState();
      const primP = pSt.current && pSt.current[DEFAULT_DEEPSEEK_MODEL];
      priceSuffix = (primP && primP.available && typeof primP.inRub === "number" && typeof primP.outRub === "number")
        ? `: ${primP.inRub.toFixed(2)}/${primP.outRub.toFixed(2)}₽`
        : (primP && !primP.available ? ": ⚠" : "");
      priceAlert = Boolean(pSt.hasUnreadAlert);
    } catch (_) {}
  }
  return {
    theme: appConfig.theme || "aurora",
    squareFrames: Boolean(appConfig.squareFrames),
    version: app.getVersion(),
    balance: typeof routerBalanceCache.value === "number" ? routerBalanceCache.value : null,
    hotkeys: getHotkeys(),
    updateVersion: (latestAvailableUpdate && latestAvailableUpdate.version) ? latestAvailableUpdate.version : "",
    ambientEnabled: Boolean(amb.enabled),
    ambientStatus,
    isDev: Boolean(IS_DEV_LOG_RECEIVER),
    devUnread: Number(devUnreadCountTotal) || 0,
    testerUnread: Number(testerUnreadCount) || 0,
    autoSendErrorLogs: appConfig.autoSendErrorLogs !== false,
    priceSuffix,
    priceAlert,
    caps
  };
}

function estimateTrayMenuHeight(st) {
  let rows = 12; // Открыть чат, экран, текст, модели, подключение ключей, баланс, музыка, настройки, обновления, перезапустить, выход
  let seps = 4;
  if (st.isDev) { rows += 4; seps += 1; }
  else { rows += 1; seps += 1; }
  return Math.min(720, 78 + rows * 35 + seps * 8);
}

function getNativeHwndString(win) {
  try {
    if (!win || win.isDestroyed()) return "0";
    const buf = win.getNativeWindowHandle();
    if (!buf || buf.length < 4) return "0";
    if (buf.length >= 8) return buf.readBigInt64LE(0).toString();
    return String(buf.readInt32LE(0));
  } catch (_) {
    return "0";
  }
}

function dismissExplorerTaskbarMenu(targetWin) {
  if (process.platform !== "win32") return;
  const exe = getHelperPath("ForegroundHelper.exe");
  if (!fs.existsSync(exe)) return;
  const hwndStr = getNativeHwndString(targetWin);
  try {
    execFile(exe, ["--dismiss-taskbar-menu", hwndStr], { windowsHide: true, timeout: 1500 }, () => {});
  } catch (_) {}
}

let trayMenuShowTimer = null;
let trayMenuLastAnchor = null;
let trayMenuSeq = 0;
let trayMenuExactHeight = 0;
let trayMenuPendingReveal = null;
let trayMenuReady = false;

function ensureTrayMenuWindow() {
  if (trayMenuWin && !trayMenuWin.isDestroyed()) {
    const wc = trayMenuWin.webContents;
    if (!wc || wc.isDestroyed() || wc.isCrashed()) {
      try { trayMenuWin.destroy(); } catch (_) {}
      trayMenuWin = null;
      trayMenuReady = false;
      trayMenuPendingReveal = null;
    } else {
      return trayMenuWin;
    }
  }
  trayMenuReady = false;
  const win = new BrowserWindow({
    width: 306,
    height: 540,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    minimizable: false,
    movable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  trayMenuWin = win;
  win.setAlwaysOnTop(true, "screen-saver", 3);
  stripNativeWindowFrame(win);
  win.webContents.on("did-finish-load", () => {
    if (trayMenuWin !== win || win.isDestroyed()) return;
    trayMenuReady = true;
    if (trayMenuPendingReveal && !trayMenuPendingReveal.done && trayMenuPendingReveal.pendingState) {
      try {
        win.webContents.send("tray-menu-state", trayMenuPendingReveal.pendingState);
      } catch (_) {}
    }
  });
  win.webContents.on("did-fail-load", () => {
    if (trayMenuWin === win) trayMenuReady = false;
  });
  win.webContents.on("render-process-gone", () => {
    if (trayMenuWin === win) {
      trayMenuWin = null;
      trayMenuReady = false;
      trayMenuPendingReveal = null;
    }
    try { if (!win.isDestroyed()) win.destroy(); } catch (_) {}
  });
  win.loadFile(path.join(__dirname, "ui", "tray-menu.html"));
  win.on("blur", () => {
    if (Date.now() - trayMenuShownAt < 320) return;
    hideCustomTrayMenu();
  });
  win.on("closed", () => {
    if (trayMenuWin === win) {
      trayMenuWin = null;
      trayMenuReady = false;
      trayMenuPendingReveal = null;
    }
  });
  return win;
}

function hideCustomTrayMenu() {
  trayMenuPendingReveal = null;
  if (trayMenuShowTimer) {
    clearTimeout(trayMenuShowTimer);
    trayMenuShowTimer = null;
  }
  if (trayMenuWin && !trayMenuWin.isDestroyed() && trayMenuWin.isVisible()) {
    try {
      trayMenuWin.hide();
    } catch (_) {}
  }
}

function positionTrayMenuBounds(win, anchorPt, w, h) {
  const pt = anchorPt || screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(pt);
  const wa = disp.workArea;
  const clampedH = Math.min(Math.max(180, Math.round(h)), wa.height - 16);
  let x = Math.round(pt.x - w + 18);
  let y = Math.round(pt.y - clampedH - 8);
  if (x < wa.x + 6) x = Math.min(wa.x + wa.width - w - 6, Math.max(wa.x + 6, pt.x - 18));
  if (x + w > wa.x + wa.width - 6) x = wa.x + wa.width - w - 6;
  if (y < wa.y + 6) y = Math.min(wa.y + wa.height - clampedH - 6, pt.y + 8);
  if (y + clampedH > wa.y + wa.height - 6) y = wa.y + wa.height - clampedH - 6;
  try {
    const cur = win.getBounds();
    if (cur.x !== x || cur.y !== y || cur.width !== w || cur.height !== clampedH) {
      win.setBounds({ x, y, width: w, height: clampedH });
    }
  } catch (_) {}
}

function revealCustomTrayMenuNow(win, anchorPt, finalH) {
  if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed() || win.webContents.isCrashed()) return;
  try {
    positionTrayMenuBounds(win, anchorPt, 306, finalH);
    trayMenuShownAt = Date.now();
    win.setAlwaysOnTop(true, "screen-saver", 3);
    win.show();
    win.moveTop();
    win.focus();
  } catch (_) {}
}

function toggleCustomTrayMenu(trayBounds = null) {
  const win = ensureTrayMenuWindow();
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && Date.now() - trayMenuShownAt > 240) {
    hideCustomTrayMenu();
    return;
  }
  if (trayMenuShowTimer) {
    clearTimeout(trayMenuShowTimer);
    trayMenuShowTimer = null;
  }

  const cursor = screen.getCursorScreenPoint();
  const anchorPt = (trayBounds && typeof trayBounds.x === "number" && trayBounds.width > 0)
    ? { x: Math.round(trayBounds.x + trayBounds.width / 2), y: Math.round(trayBounds.y) }
    : cursor;
  trayMenuLastAnchor = anchorPt;

  const seq = ++trayMenuSeq;
  const st = { ...buildTrayMenuState(), seq };
  const fallbackH = trayMenuExactHeight > 120 ? trayMenuExactHeight : estimateTrayMenuHeight(st);
  const startedAt = Date.now();

  trayMenuPendingReveal = { seq, anchorPt, startedAt, done: false, pendingState: st };

  // Сначала даём Explorer завершить WM_RBUTTONUP и гасим нативное меню панели задач (#32768), пока наше окно ещё скрыто
  dismissExplorerTaskbarMenu(win);
  if (trayMenuReady) {
    try {
      win.webContents.send("tray-menu-state", st);
    } catch (_) {}
  }

  // Запасной показ, если рендерер ещё грузится при самом первом открытии или после пересоздания
  const fallbackDelay = trayMenuReady ? 90 : 450;
  trayMenuShowTimer = setTimeout(() => {
    trayMenuShowTimer = null;
    if (!trayMenuPendingReveal || trayMenuPendingReveal.seq !== seq || trayMenuPendingReveal.done) return;
    trayMenuPendingReveal.done = true;
    trayMenuPendingReveal = null;
    revealCustomTrayMenuNow(win, anchorPt, fallbackH);
  }, fallbackDelay);
}

function executeTrayMenuAction(action) {
  hideCustomTrayMenu();
  switch (String(action || "")) {
    case "open-update":
      if (latestAvailableUpdate) openUpdateWindow(latestAvailableUpdate);
      break;
    case "open-agent":
      openAgentWindow();
      break;
    case "capture-screen":
      startScreenCapture();
      break;
    case "live-translate":
      startScreenCapture({ captureMode: "live-translate" });
      break;
    case "clipboard-history":
      openClipboardHistoryWindow();
      break;
    case "text-menu":
      triggerTextSelectionMenu();
      break;
    case "models":
      openModelsCatalogWindow();
      break;
    case "connect-keys":
      openOnboardingWindow("router");
      break;
    case "balance":
      openBalanceHistoryWindow();
      break;
    case "toggle-ambient":
      updateAmbientConfig({ enabled: !(appConfig.ambient && appConfig.ambient.enabled) });
      break;
    case "settings":
      openSettingsWindow("general");
      break;
    case "extension":
      openExtensionInstallerWindow();
      break;
    case "check-updates":
      checkForAppUpdates({ manual: true });
      break;
    case "tester-manager":
      if (IS_DEV_LOG_RECEIVER) openTesterManagerWindow();
      break;
    case "price-monitor":
      if (IS_DEV_LOG_RECEIVER) openPriceMonitorWindow();
      break;
    case "pull-logs":
      if (IS_DEV_LOG_RECEIVER) pullTesterLogsToDesktop(true);
      break;
    case "open-tester-logs":
      if (IS_DEV_LOG_RECEIVER) {
        try {
          const d = getDeveloperTesterLogsDir();
          fs.mkdirSync(d, { recursive: true });
          shell.openPath(d);
        } catch (_) {}
      }
      break;
    case "dev-chat":
      if (!IS_DEV_LOG_RECEIVER) openDevChatWindow();
      break;
    case "restart":
      restartApplication();
      break;
    case "quit":
      isQuitting = true;
      app.quit();
      break;
    default:
      break;
  }
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  try {
    const hk = getHotkeys();
    tray.setToolTip(`Vektor AI v${app.getVersion()} · ${hk.capture || "—"} экран · ${hk.textPrimary || hk.textSecondary || "—"} текст · ${hk.agent || "—"} чат`);
  } catch (_) {}
  if (trayMenuWin && !trayMenuWin.isDestroyed()) {
    try {
      trayMenuWin.webContents.send("tray-menu-state", buildTrayMenuState());
    } catch (_) {}
  }
}

function updateAmbientConfig(patch) {
  if (typeof patch.enabled === "boolean") appConfig.ambient.enabled = patch.enabled;
  if (typeof patch.preset === "string" && ["space", "lofi", "zen", "rain", "fire", "ocean"].includes(patch.preset)) {
    appConfig.ambient.preset = patch.preset;
  }
  if (typeof patch.volume === "number" && isFinite(patch.volume)) {
    appConfig.ambient.volume = Math.max(0.02, Math.min(1, patch.volume));
  }
  if (typeof patch.autoDuck === "boolean") {
    appConfig.ambient.autoDuck = patch.autoDuck;
    if (!patch.autoDuck) ambientDucked = false;
    else ambientDucked = systemAudioPlaying;
  }
  if (typeof patch.showWidget === "boolean") {
    appConfig.ambient.showWidget = patch.showWidget;
  }
  saveConfig();
  // Показываем мини-кнопку музыки всегда, пока пользователь сам не скрыл её (при паузе не прячется!)
  const shouldShowDock = Boolean(appConfig.ambient.showWidget !== false);
  if (shouldShowDock) {
    if (!dockWin || dockWin.isDestroyed()) {
      createDockWindow();
    } else {
      dockWin.setAlwaysOnTop(true, "screen-saver", 2);
      dockWin.showInactive();
      try { dockWin.moveTop(); } catch (_) {}
    }
  } else if (dockWin && !dockWin.isDestroyed()) {
    try { dockWin.destroy(); } catch (_) {}
    dockWin = null;
  }
  if (appConfig.ambient.enabled) {
    if (!ambientWin || ambientWin.isDestroyed()) {
      createAmbientEngineWindow();
    } else {
      sendAmbientCommand(true);
      if (appConfig.ambient.autoDuck && (!audioMonitorProc || audioMonitorProc.killed)) {
        startSystemAudioMonitor();
      }
    }
  } else {
    sendAmbientCommand(true);
    stopSystemAudioMonitor();
  }
  broadcastAmbientState();
}

// ==================== УМНОЕ ПОЗИЦИОНИРОВАНИЕ ОКОН ====================
function clampBoundsToDisplay(x, y, w, h, cursorPoint) {
  const disp = screen.getDisplayNearestPoint(cursorPoint || screen.getCursorScreenPoint());
  const wa = disp.workArea;
  const pad = 10;
  let rx = Math.max(wa.x + pad, Math.min(x, wa.x + wa.width - w - pad));
  let ry = y;
  if (ry + h > wa.y + wa.height - pad) {
    // Пробуем открыть выше курсора
    const aboveY = (cursorPoint ? cursorPoint.y : y) - h - 12;
    ry = aboveY >= wa.y + pad ? aboveY : Math.max(wa.y + pad, wa.y + wa.height - h - pad);
  }
  ry = Math.max(wa.y + pad, ry);
  return { x: Math.round(rx), y: Math.round(ry), width: Math.round(w), height: Math.round(h) };
}

const DEFAULT_F2_CONFIG = {
  showAnnotBar: true,
  showActionMenu: true,
  showBalance: true,
  buttons: {
    explain: true,
    ask: true,
    translate: true,
    liveTranslate: true,
    toExcel: true,
    copy: true,
    save: true,
    pin: true,
    recordRegion: true,
    link: true,
    makeQr: true
  },
  tools: {
    blur: true,
    arrow: true,
    rect: true,
    marker: true,
    saveTool: true,
    pinTool: true
  },
  colors: ["#FF1E27", "#FFE600", "#00E65B", "#00B8FF"],
  strokeWidth: 3.5,
  markerOpacity: 48,
  selectionColor: "#00B8FF",
  veilOpacity: 46,
  multiPassMax: 2
};

function getScreenshotSaveDir() {
  const custom = String((appConfig && appConfig.screenshotSaveDir) || "").trim();
  if (custom) return custom;
  try {
    return path.join(app.getPath("pictures"), "Vektor AI");
  } catch (_) {
    return path.join(os.homedir(), "Pictures", "Vektor AI");
  }
}

function getF2ConfigNormalized() {
  const def = DEFAULT_F2_CONFIG;
  const raw = (appConfig && appConfig.f2Config && typeof appConfig.f2Config === "object") ? appConfig.f2Config : {};
  const rawBtns = (raw.buttons && typeof raw.buttons === "object") ? raw.buttons : {};
  const rawTools = (raw.tools && typeof raw.tools === "object") ? raw.tools : {};
  const hexOk = (c) => typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c.trim());
  const rawCols = Array.isArray(raw.colors) ? raw.colors : [];
  const colors = def.colors.map((dCol, idx) => (hexOk(rawCols[idx]) ? rawCols[idx].trim().toUpperCase() : dCol));
  return {
    showAnnotBar: raw.showAnnotBar !== false,
    showActionMenu: raw.showActionMenu !== false,
    showBalance: raw.showBalance !== false,
    buttons: {
      explain: rawBtns.explain !== false,
      ask: rawBtns.ask !== false,
      translate: rawBtns.translate !== false,
      liveTranslate: rawBtns.liveTranslate !== false,
      toExcel: rawBtns.toExcel !== false,
      copy: rawBtns.copy !== false,
      save: rawBtns.save !== false,
      pin: rawBtns.pin !== false,
      recordRegion: rawBtns.recordRegion !== false,
      link: rawBtns.link !== false,
      makeQr: rawBtns.makeQr !== false
    },
    tools: {
      blur: rawTools.blur !== false,
      arrow: rawTools.arrow !== false,
      rect: rawTools.rect !== false,
      marker: rawTools.marker !== false,
      saveTool: rawTools.saveTool !== false,
      pinTool: rawTools.pinTool !== false
    },
    colors,
    strokeWidth: (typeof raw.strokeWidth === "number" && isFinite(raw.strokeWidth))
      ? Math.max(2, Math.min(8, Math.round(raw.strokeWidth * 2) / 2))
      : def.strokeWidth,
    markerOpacity: (typeof raw.markerOpacity === "number" && isFinite(raw.markerOpacity))
      ? Math.max(20, Math.min(80, Math.round(raw.markerOpacity)))
      : def.markerOpacity,
    selectionColor: hexOk(raw.selectionColor) ? raw.selectionColor.trim().toUpperCase() : def.selectionColor,
    veilOpacity: (typeof raw.veilOpacity === "number" && isFinite(raw.veilOpacity))
      ? Math.max(0, Math.min(75, Math.round(raw.veilOpacity)))
      : def.veilOpacity,
    multiPassMax: [0, 2, 3, 4, 5].includes(Number(raw.multiPassMax)) ? Number(raw.multiPassMax) : def.multiPassMax
  };
}

let warmCaptureWin = null;
let warmCaptureLoaded = false;
let warmCaptureTimer = null;
let warmCaptureIdleTimer = null;
const WARM_CAPTURE_IDLE_MS = 3 * 60 * 1000;
let isSystemSuspendedOrLocked = false;

function destroyWarmCaptureWindow() {
  if (warmCaptureTimer) {
    clearTimeout(warmCaptureTimer);
    warmCaptureTimer = null;
  }
  if (warmCaptureIdleTimer) {
    clearTimeout(warmCaptureIdleTimer);
    warmCaptureIdleTimer = null;
  }
  if (warmCaptureWin && !warmCaptureWin.isDestroyed()) {
    try { warmCaptureWin.destroy(); } catch (_) {}
  }
  warmCaptureWin = null;
  warmCaptureLoaded = false;
}

function createCaptureBrowserWindow(bounds) {
  const { x, y, width, height } = bounds;
  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: false,
    backgroundColor: "#0b0d14",
    resizable: false,
    maximizable: false,
    movable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    enableLargerThanScreen: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(win);
  win.setBounds({ x, y, width, height });
  win.webContents.on("before-input-event", (_e, input) => {
    if (input && input.type === "keyDown" && input.key === "Escape") {
      if (!win.isDestroyed()) win.close();
    }
  });
  return win;
}

function scheduleWarmCaptureWindow(delayMs = 700) {
  if (warmCaptureTimer) clearTimeout(warmCaptureTimer);
  if (appConfig.ultraChatOnlyMode || isSystemSuspendedOrLocked) return;
  warmCaptureTimer = setTimeout(() => {
    warmCaptureTimer = null;
    if (appConfig.ultraChatOnlyMode || isSystemSuspendedOrLocked) return;
    if (warmCaptureWin && !warmCaptureWin.isDestroyed()) return;
    try {
      const allDisplays = screen.getAllDisplays();
      const vb = getVirtualDesktopBounds(allDisplays);
      const w = createCaptureBrowserWindow(vb);
      warmCaptureWin = w;
      warmCaptureLoaded = false;
      if (warmCaptureIdleTimer) clearTimeout(warmCaptureIdleTimer);
      warmCaptureIdleTimer = setTimeout(() => {
        warmCaptureIdleTimer = null;
        if (warmCaptureWin === w) destroyWarmCaptureWindow();
      }, WARM_CAPTURE_IDLE_MS);
      w.webContents.once("did-finish-load", () => {
        if (warmCaptureWin === w) warmCaptureLoaded = true;
      });
      w.on("closed", () => {
        if (warmCaptureWin === w) {
          if (warmCaptureIdleTimer) {
            clearTimeout(warmCaptureIdleTimer);
            warmCaptureIdleTimer = null;
          }
          warmCaptureWin = null;
          warmCaptureLoaded = false;
        }
      });
      w.loadFile(path.join(__dirname, "ui", "capture.html"));
    } catch (_) {}
  }, delayMs);
}

function captureAllDisplaysFastWin32() {
  return new Promise((resolve) => {
    const exePath = getHelperPath("FastScreenCap.exe");
    if (!fs.existsSync(exePath)) return resolve(null);
    // 100% оригинальное качество без потерь (lossless PNG)
    const tmpPath = path.join(os.tmpdir(), `vektor_f2_${process.pid}_${Date.now()}.png`);
    execFile(exePath, [tmpPath], { windowsHide: true, timeout: 2200 }, (err) => {
      if (err || !fs.existsSync(tmpPath)) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
        return resolve(null);
      }
      try {
        const buf = fs.readFileSync(tmpPath);
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        if (!buf || buf.length < 64) return resolve(null);
        resolve({
          dataUrl: `data:image/png;base64,${buf.toString("base64")}`,
          buffer: buf
        });
      } catch (_) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
        resolve(null);
      }
    });
  });
}

// ==================== ГЛОБАЛЬНЫЙ F2: ВЫДЕЛЕНИЕ ОБЛАСТИ ЭКРАНА (БЕЗ ДВОЙНОГО ПУСКА) ====================
async function startScreenCapture(opts = {}) {
  const captureMode = String((opts && opts.captureMode) || "");
  if (captureWin && !captureWin.isDestroyed()) {
    if (!captureMode) {
      try {
        captureWin.webContents.send("capture-hotkey-pressed");
        return;
      } catch (_) {}
    }
    captureWin.close();
    captureWin = null;
    if (!captureMode) return;
  }
  closeToolbarWindow();

  const cursor = screen.getCursorScreenPoint();
  const activeDisplay = screen.getDisplayNearestPoint(cursor);
  const allDisplays = screen.getAllDisplays();
  const virtualBounds = getVirtualDesktopBounds(allDisplays.length ? allDisplays : [activeDisplay]);
  captureDisplayScale = activeDisplay.scaleFactor || 1;
  const { x, y, width, height } = virtualBounds;

  // Определение активного окна запускаем в фоне — НЕ тормозим появление рамки F2!
  captureTargetBrowserId = "";
  captureSourceHwnd = 0;
  getForegroundWindowInfo()
    .then((fg) => {
      if (fg && fg.processName && BROWSER_PROCESS_NAMES.has(fg.processName)) {
        captureTargetBrowserId = processNameToBrowserId(fg.processName);
      }
      if (fg && fg.hwnd && fg.processName && !["electron", "vektor ai", "vektor-ai", "deepseek desktop assistant"].includes(fg.processName)) {
        const hNum = Number(fg.hwnd);
        if (isFinite(hNum) && hNum > 0) captureSourceHwnd = hNum;
      }
    })
    .catch(() => {});

  // Сверхбыстрый Win32 BitBlt как в Lightshot (~80 мс на все 3 монитора сразу!), с фоллбэком на desktopCapturer
  const shotPromise = (async () => {
    const fast = await captureAllDisplaysFastWin32();
    if (fast && fast.dataUrl) return fast.dataUrl;
    const res = await captureAllDisplaysClean(allDisplays.length ? allDisplays : [activeDisplay]);
    if (!res || !res.image || res.image.isEmpty()) return "";
    const jpg = res.image.toJPEG(86);
    if (jpg && jpg.length) return `data:image/jpeg;base64,${jpg.toString("base64")}`;
    return res.image.toDataURL();
  })().catch(() => "");

  // Берём заранее прогретое скрытое окно (0 мс на создание и загрузку HTML!) или создаём новое
  let winLoadedPromise = Promise.resolve();
  if (warmCaptureTimer) {
    clearTimeout(warmCaptureTimer);
    warmCaptureTimer = null;
  }
  if (warmCaptureIdleTimer) {
    clearTimeout(warmCaptureIdleTimer);
    warmCaptureIdleTimer = null;
  }
  if (warmCaptureWin && !warmCaptureWin.isDestroyed()) {
    captureWin = warmCaptureWin;
    const alreadyLoaded = warmCaptureLoaded;
    warmCaptureWin = null;
    warmCaptureLoaded = false;
    if (!alreadyLoaded) {
      winLoadedPromise = new Promise((resolve) => captureWin.webContents.once("did-finish-load", resolve));
    }
    try { captureWin.setBounds({ x, y, width, height }); } catch (_) {}
  } else {
    captureWin = createCaptureBrowserWindow(virtualBounds);
    winLoadedPromise = new Promise((resolve) => captureWin.webContents.once("did-finish-load", resolve));
    captureWin.loadFile(path.join(__dirname, "ui", "capture.html"));
  }
  captureWin._display = activeDisplay;
  captureWin._virtualBounds = virtualBounds;
  captureWin._preShotDataUrl = "";
  captureWin.on("closed", () => {
    captureWin = null;
    scheduleWarmCaptureWindow(650);
  });

  const [preShot] = await Promise.all([shotPromise, winLoadedPromise]);
  if (!captureWin || captureWin.isDestroyed()) return;
  captureWin._preShotDataUrl = preShot || "";
  try { captureWin.setBounds({ x, y, width, height }); } catch (_) {}
  captureWin.webContents.send("init-payload", {
    displayBounds: virtualBounds,
    activeDisplayBounds: activeDisplay.bounds,
    displaysBounds: (allDisplays.length ? allDisplays : [activeDisplay]).map((d) => d.bounds),
    winBounds: captureWin.getBounds(),
    balance: routerBalanceCache.value,
    colorRulerEnabled: appConfig.f2ColorRulerEnabled !== false,
    f2Config: getF2ConfigNormalized(),
    captureMode,
    preShotDataUrl: preShot || ""
  });
  setTimeout(() => {
    if (captureWin && !captureWin.isDestroyed()) {
      bringWindowAboveEverything(captureWin, true);
      try { captureWin.setBounds({ x, y, width, height }); } catch (_) {}
    }
  }, preShot ? 12 : 0);
  fetchRouterBalance(false);
}

function getVirtualDesktopBounds(displays) {
  const list = Array.isArray(displays) && displays.length ? displays : [screen.getPrimaryDisplay()];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const d of list) {
    if (!d || !d.bounds) continue;
    minX = Math.min(minX, d.bounds.x);
    minY = Math.min(minY, d.bounds.y);
    maxX = Math.max(maxX, d.bounds.x + d.bounds.width);
    maxY = Math.max(maxY, d.bounds.y + d.bounds.height);
  }
  if (!isFinite(minX)) return { x: 0, y: 0, width: 1920, height: 1080 };
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

async function captureAllDisplaysClean(displays) {
  const list = Array.isArray(displays) && displays.length ? displays : screen.getAllDisplays();
  const virtualBounds = getVirtualDesktopBounds(list);

  const capWasVisible = captureWin && !captureWin.isDestroyed() && captureWin.isVisible();
  const dockWasVisible = dockWin && !dockWin.isDestroyed() && dockWin.isVisible();
  if (capWasVisible) try { captureWin.hide(); } catch (_) {}
  if (dockWasVisible) try { dockWin.hide(); } catch (_) {}
  if (capWasVisible || dockWasVisible) {
    await new Promise((r) => setTimeout(r, 45));
  }

  let resultImage = null;
  try {
    if (list.length === 1) {
      const d = list[0];
      const scale = d.scaleFactor || 1;
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: Math.round(d.bounds.width * scale), height: Math.round(d.bounds.height * scale) }
      });
      const matched = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
      if (matched && matched.thumbnail && !matched.thumbnail.isEmpty()) {
        resultImage = matched.thumbnail;
      }
    } else {
      // Несколько мониторов (2, 3+): снимаем все экраны за один вызов и сшиваем их в один BGRA-буфер (~10 мс)
      const maxScale = Math.max(...list.map((d) => d.scaleFactor || 1));
      const targetScale = (virtualBounds.width * maxScale > 6400) ? 1 : maxScale;
      const maxW = Math.max(...list.map((d) => Math.round(d.bounds.width * targetScale)));
      const maxH = Math.max(...list.map((d) => Math.round(d.bounds.height * targetScale)));
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: maxW, height: maxH }
      });

      const totalW = Math.max(1, Math.round(virtualBounds.width * targetScale));
      const totalH = Math.max(1, Math.round(virtualBounds.height * targetScale));
      const outBuf = Buffer.allocUnsafe(totalW * totalH * 4);
      // C++ быстрое заполнение чёрным с alpha=255 (~1.5 мс вместо 6 млн JS-итераций!)
      outBuf.fill(Buffer.from([0, 0, 0, 255]));

      const usedSrcIdx = new Set();
      for (let di = 0; di < list.length; di++) {
        const d = list[di];
        let sIdx = sources.findIndex((s, i) => !usedSrcIdx.has(i) && String(s.display_id) === String(d.id));
        if (sIdx < 0) sIdx = sources.findIndex((_s, i) => !usedSrcIdx.has(i));
        if (sIdx < 0) continue;
        usedSrcIdx.add(sIdx);
        const src = sources[sIdx];
        if (!src || !src.thumbnail || src.thumbnail.isEmpty()) continue;

        const dw = Math.max(1, Math.round(d.bounds.width * targetScale));
        const dh = Math.max(1, Math.round(d.bounds.height * targetScale));
        const tSz = src.thumbnail.getSize();
        const img = (tSz.width === dw && tSz.height === dh)
          ? src.thumbnail
          : src.thumbnail.resize({ width: dw, height: dh, quality: "good" });
        const bmp = img.toBitmap();
        if (!bmp || bmp.length < dw * dh * 4) continue;

        const dstX = Math.max(0, Math.round((d.bounds.x - virtualBounds.x) * targetScale));
        const dstY = Math.max(0, Math.round((d.bounds.y - virtualBounds.y) * targetScale));
        const copyW = Math.min(dw, totalW - dstX);
        const copyH = Math.min(dh, totalH - dstY);
        const rowBytes = copyW * 4;
        for (let row = 0; row < copyH; row++) {
          const srcOff = row * dw * 4;
          const dstOff = ((dstY + row) * totalW + dstX) * 4;
          bmp.copy(outBuf, dstOff, srcOff, srcOff + rowBytes);
        }
      }
      resultImage = nativeImage.createFromBitmap(outBuf, { width: totalW, height: totalH });
    }
  } catch (_) {}

  if (capWasVisible && captureWin && !captureWin.isDestroyed()) try { captureWin.showInactive(); } catch (_) {}
  if (dockWasVisible && dockWin && !dockWin.isDestroyed()) try { dockWin.showInactive(); } catch (_) {}
  return { image: resultImage, virtualBounds };
}

let shotToastWin = null;
let shotToastTm = null;

function showSilentScreenshotToast(display, label = "Скриншот сделан") {
  if (appConfig.fullScreenshotToastEnabled === false) return;
  try {
    if (shotToastTm) { clearTimeout(shotToastTm); shotToastTm = null; }
    if (shotToastWin && !shotToastWin.isDestroyed()) {
      try { shotToastWin.close(); } catch (_) {}
    }
    const d = display || screen.getPrimaryDisplay();
    const wa = d.workArea || d.bounds;
    const tw = Math.max(196, Math.min(260, label.length * 9 + 46));
    const th = 38;
    const tx = Math.round(wa.x + wa.width - tw - 16);
    const ty = Math.round(wa.y + wa.height - th - 16);
    shotToastWin = new BrowserWindow({
      x: tx, y: ty, width: tw, height: th,
      frame: false,
      thickFrame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false
    });
    shotToastWin.setAlwaysOnTop(true, "screen-saver", 2);
    shotToastWin.setIgnoreMouseEvents(true);
    stripNativeWindowFrame(shotToastWin);
    const safeLbl = String(label || "Скриншот сделан").replace(/[<>&"]/g, "");
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>*{margin:0;padding:0;box-sizing:border-box;}html,body{width:100%;height:100%;background:transparent;overflow:hidden;font-family:"Segoe UI",system-ui,sans-serif;}@keyframes toastLife{0%{opacity:0;transform:translateY(6px)}14%{opacity:1;transform:translateY(0)}82%{opacity:1;transform:translateY(0)}100%{opacity:0;transform:translateY(4px)}}.pill{width:100%;height:100%;display:flex;align-items:center;justify-content:center;gap:7px;border-radius:10px;background:rgba(13,17,28,0.92);border:1px solid rgba(56,189,248,0.45);color:#f1f5f9;font-size:12.5px;font-weight:600;animation:toastLife 1.15s ease forwards;}.dot{width:7px;height:7px;border-radius:50%;background:#34d399;}</style></head><body><div class="pill"><span class="dot"></span><span>${safeLbl}</span></div></body></html>`;
    shotToastWin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    shotToastWin.webContents.once("did-finish-load", () => {
      if (shotToastWin && !shotToastWin.isDestroyed()) {
        try { shotToastWin.showInactive(); } catch (_) {}
      }
    });
    const curToast = shotToastWin;
    shotToastTm = setTimeout(() => {
      shotToastTm = null;
      if (curToast && !curToast.isDestroyed()) {
        try { curToast.close(); } catch (_) {}
      }
      if (shotToastWin === curToast) shotToastWin = null;
    }, 1220);
  } catch (_) {}
}

let fullShotBusy = false;
async function triggerFullVirtualScreenshot() {
  if (fullShotBusy) return;
  fullShotBusy = true;
  try {
    const cursor = screen.getCursorScreenPoint();
    const activeDisp = screen.getDisplayNearestPoint(cursor);
    const fast = await captureAllDisplaysFastWin32();
    if (fast && fast.buffer) {
      const img = nativeImage.createFromBuffer(fast.buffer);
      if (img && !img.isEmpty()) {
        clipboard.writeImage(img);
        showSilentScreenshotToast(activeDisp);
        return;
      }
    }
    const allDisplays = screen.getAllDisplays();
    const res = await captureAllDisplaysClean(allDisplays.length ? allDisplays : [activeDisp]);
    if (res && res.image && !res.image.isEmpty()) {
      clipboard.writeImage(res.image);
      showSilentScreenshotToast(activeDisp);
    }
  } catch (_) {}
  finally {
    fullShotBusy = false;
  }
}

async function captureDisplayClean(display) {
  const res = await captureAllDisplaysClean(display ? [display] : screen.getAllDisplays());
  if (!res || !res.image || res.image.isEmpty()) return "";
  const jpg = res.image.toJPEG(95);
  if (jpg && jpg.length) return `data:image/jpeg;base64,${jpg.toString("base64")}`;
  return res.image.toDataURL();
}

// ==================== ГЛОБАЛЬНЫЙ ALT+Q / F4: ВЫДЕЛЕННЫЙ ТЕКСТ В ЛЮБОЙ ПРОГРАММЕ ====================
async function triggerTextSelectionMenu() {
  const cursor = screen.getCursorScreenPoint();
  const fg = await getForegroundWindowInfo();
  const prevClip = clipboard.readText();

  // Вызываем 4КБ нативный CopyTrigger.exe (чистый Ctrl+C в активное окно)
  const copyExe = getHelperPath("CopyTrigger.exe");
  if (fs.existsSync(copyExe)) {
    await new Promise((resolve) => {
      execFile(copyExe, { windowsHide: true }, () => setTimeout(resolve, 115));
    });
  }

  let text = (clipboard.readText() || "").trim();
  if (!text) text = (prevClip || "").trim();
  if (!text) return;

  openFloatingToolbar({ mode: "text", text, cursor, sourceHwnd: fg.hwnd || "" });
}

let toolbarProximityTimer = null;
let toolbarOpenedAt = 0;
let toolbarCurrentStyle = "list";

function stopToolbarProximityTracker() {
  if (toolbarProximityTimer) {
    clearInterval(toolbarProximityTimer);
    toolbarProximityTimer = null;
  }
}

function startToolbarProximityTracker() {
  stopToolbarProximityTracker();
  const fadeEnabled = appConfig.toolbarFadeEnabled !== false;
  const autoCloseFar = appConfig.toolbarAutoCloseFar !== false;
  if (!fadeEnabled && !autoCloseFar) return;

  const closeDist = Math.max(140, Math.min(480, Number(appConfig.toolbarCloseDistance) || 260));
  const startFadeDist = 30;
  let lastOp = 1;
  let prevDist = 0;
  let farSince = 0;

  const sendOp = (val) => {
    if (!toolbarWin || toolbarWin.isDestroyed()) return;
    const rounded = Math.round(val * 100) / 100;
    if (Math.abs(rounded - lastOp) < 0.02) return;
    lastOp = rounded;
    try {
      toolbarWin.webContents.send("toolbar-opacity", rounded);
    } catch (_) {}
  };

  toolbarProximityTimer = setInterval(() => {
    if (!toolbarWin || toolbarWin.isDestroyed()) {
      stopToolbarProximityTracker();
      return;
    }
    try {
      const pt = screen.getCursorScreenPoint();
      const b = toolbarWin.getBounds();
      let dist = 0;

      if (toolbarCurrentStyle === "radial") {
        const cx = b.x + b.width / 2;
        const cy = b.y + b.height - 156;
        const r = 148;
        const radialDist = Math.max(0, Math.hypot(pt.x - cx, pt.y - cy) - r);
        const inHintZone = pt.x >= b.x + 12 && pt.x <= b.x + b.width - 12 && pt.y >= b.y && pt.y <= b.y + 68;
        dist = inHintZone ? 0 : radialDist;
      } else {
        const dx = Math.max(b.x - pt.x, 0, pt.x - (b.x + b.width));
        const dy = Math.max(b.y - pt.y, 0, pt.y - (b.y + b.height));
        dist = Math.hypot(dx, dy);
      }

      const elapsed = Date.now() - toolbarOpenedAt;
      const movingToward = prevDist - dist > 4;
      prevDist = dist;

      // Первую секунду (900 мс) не закрываем и держим чётко видимым (если юзер резко дёрнул рукой после выделения)
      if (elapsed < 900) {
        farSince = 0;
        sendOp(dist <= startFadeDist || movingToward ? 1 : 0.9);
        return;
      }

      // Если курсор внутри или приближается к меню — мгновенно возвращаем 100% яркость
      if (dist <= startFadeDist || movingToward) {
        farSince = 0;
        sendOp(1);
        return;
      }

      // Если курсор ушёл за дистанцию автозакрытия и держится там >= 180 мс — закрываем
      if (autoCloseFar && dist >= closeDist) {
        if (!farSince) farSince = Date.now();
        if (Date.now() - farSince >= 180) {
          closeToolbarWindow();
          return;
        }
      } else {
        farSince = 0;
      }

      if (fadeEnabled) {
        const t = Math.min(1, (dist - startFadeDist) / Math.max(80, closeDist - startFadeDist));
        const nextOp = Math.max(0.24, 1 - t * 0.76);
        sendOp(nextOp);
      } else {
        sendOp(1);
      }
    } catch (_) {}
  }, 35);
}

function closeToolbarWindow() {
  stopToolbarProximityTracker();
  if (toolbarWin && !toolbarWin.isDestroyed()) {
    toolbarWin.close();
  }
  toolbarWin = null;
}

function openFloatingToolbar({ mode, text, cursor, sourceHwnd = "" }) {
  closeToolbarWindow();
  const btns = getToolbarButtonsConfig();
  const visibleCount = Object.values(btns).filter(Boolean).length || 1;
  const style = ["list", "radial", "compact"].includes(appConfig.toolbarStyle) ? appConfig.toolbarStyle : "list";
  toolbarCurrentStyle = style;
  toolbarOpenedAt = Date.now();

  let w = 276;
  let h = Math.min(480, Math.max(100, 48 + visibleCount * 35));
  let targetX = cursor.x + 8;
  let targetY = cursor.y + 10;

  if (style === "radial") {
    w = 324;
    h = 376;
    // Центрируем колесо GTA V прямо под курсором мыши для мгновенного свайпа к любому сектору
    targetX = Math.round(cursor.x - w / 2);
    targetY = Math.round(cursor.y - (h - 156));
  } else if (style === "compact") {
    w = Math.max(240, Math.min(420, visibleCount * 40 + 28));
    h = 128;
    targetX = Math.round(cursor.x - w / 2);
    targetY = Math.round(cursor.y + 14);
  }

  const bounds = clampBoundsToDisplay(targetX, targetY, w, h, cursor);

  toolbarWin = new BrowserWindow({
    ...bounds,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  toolbarWin.setAlwaysOnTop(true, "screen-saver");
  stripNativeWindowFrame(toolbarWin);
  toolbarWin.loadFile(path.join(__dirname, "ui", "toolbar.html"));

  toolbarWin.webContents.once("did-finish-load", () => {
    if (toolbarWin && !toolbarWin.isDestroyed()) {
      toolbarWin.webContents.send("init-payload", {
        mode,
        text,
        sourceHwnd,
        balance: routerBalanceCache.value,
        toolbarStyle: style,
        toolbarShowSmartHints: appConfig.toolbarShowSmartHints !== false,
        toolbarShowBalance: appConfig.toolbarShowBalance !== false,
        toolbarButtons: btns,
        originCursor: cursor
      });
      toolbarWin.show();
      try { toolbarWin.focus(); } catch (_) {}
      startToolbarProximityTracker();
      fetchRouterBalance(false);
    }
  });

  toolbarWin.on("blur", () => {
    if (Date.now() - toolbarOpenedAt > 200) {
      closeToolbarWindow();
    }
  });
  toolbarWin.on("closed", () => {
    stopToolbarProximityTracker();
    toolbarWin = null;
  });
}

let textRewriteWin = null;
function openTextRewriteWindow({ text = "", mode = "spell", sourceHwnd = "", cursor = null } = {}) {
  if (textRewriteWin && !textRewriteWin.isDestroyed()) {
    try { textRewriteWin.close(); } catch (_) {}
    textRewriteWin = null;
  }
  const pt = cursor || screen.getCursorScreenPoint();
  const w = 516;
  const h = 456;
  const bounds = clampBoundsToDisplay(pt.x - Math.round(w / 2), pt.y - 40, w, h, pt);
  textRewriteWin = new BrowserWindow({
    ...bounds,
    title: "Vektor AI — Редактор текста",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  textRewriteWin.setAlwaysOnTop(true, "screen-saver", 2);
  stripNativeWindowFrame(textRewriteWin);
  textRewriteWin.loadFile(path.join(__dirname, "ui", "text-rewrite.html"));
  textRewriteWin.webContents.once("did-finish-load", () => {
    if (textRewriteWin && !textRewriteWin.isDestroyed()) {
      textRewriteWin.webContents.send("init-payload", {
        text,
        initialMode: mode,
        sourceHwnd,
        theme: appConfig.theme || "aurora"
      });
      bringWindowAboveEverything(textRewriteWin, true);
    }
  });
  textRewriteWin.on("closed", () => { textRewriteWin = null; });
}

let pttWin = null;
let pttEscWatchProc = null;
let pttSendWatchProc = null;

function stopPttEscWatcher() {
  if (pttEscWatchProc) {
    try { pttEscWatchProc.kill(); } catch (_) {}
    pttEscWatchProc = null;
  }
}

function stopPttSendWatcher() {
  if (pttSendWatchProc) {
    try { pttSendWatchProc.kill(); } catch (_) {}
    pttSendWatchProc = null;
  }
}

function startPttEscWatcher() {
  stopPttEscWatcher();
  const exe = getHelperPath("ForegroundHelper.exe");
  if (!fs.existsSync(exe)) return;
  try {
    const child = spawn(exe, ["--watch-esc"], { windowsHide: true });
    pttEscWatchProc = child;
    let out = "";
    child.stdout.on("data", (buf) => {
      out += buf.toString("utf8");
      if (out.includes("ESC")) {
        if (pttEscWatchProc === child) pttEscWatchProc = null;
        if (pttWin && !pttWin.isDestroyed()) {
          try { pttWin.webContents.send("ptt-esc-cancel"); } catch (_) {}
        }
      }
    });
    child.on("close", () => {
      if (pttEscWatchProc === child) pttEscWatchProc = null;
    });
    child.on("error", () => {
      if (pttEscWatchProc === child) pttEscWatchProc = null;
    });
  } catch (_) {}
}

async function triggerPushToTalk() {
  if (pttWin && !pttWin.isDestroyed() && pttWin.isVisible()) {
    try { pttWin.webContents.send("ptt-toggle-stop"); } catch (_) {}
    return;
  }
  stopPttEscWatcher();
  stopPttSendWatcher();
  const fg = await getForegroundWindowInfo();
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  const w = 520;
  const h = 114;
  const x = Math.round(wa.x + (wa.width - w) / 2);
  const y = Math.round(wa.y + wa.height - h - 22);
  pttWin = new BrowserWindow({
    x, y, width: w, height: h,
    title: "Vektor AI — Голосовая диктовка",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  pttWin.setAlwaysOnTop(true, "screen-saver", 3);
  stripNativeWindowFrame(pttWin);
  pttWin.loadFile(path.join(__dirname, "ui", "ptt-overlay.html"));
  pttWin.webContents.once("did-finish-load", () => {
    if (pttWin && !pttWin.isDestroyed()) {
      pttWin.webContents.send("init-payload", {
        sourceHwnd: fg.hwnd || "",
        sourceProc: fg.processName || "",
        pttTarget: appConfig.pttTarget || "paste",
        pttInputMethod: appConfig.pttInputMethod || "paste",
        hotkey: getHotkeys().ptt || "F9",
        theme: appConfig.theme || "aurora"
      });
      // Показываем БЕЗ перехвата фокуса (showInactive + focusable:false) — чтобы в играх не закрывался открытый чат!
      try { pttWin.showInactive(); } catch (_) { pttWin.show(); }
      try { pttWin.setAlwaysOnTop(true, "screen-saver", 3); } catch (_) {}
      startPttEscWatcher();
    }
  });
  pttWin.on("closed", () => {
    stopPttEscWatcher();
    stopPttSendWatcher();
    pttWin = null;
  });
}

// ==================== КАРТОЧКИ (ОБЪЯСНИТЬ / ПЕРЕВЕСТИ / КАРТИНКИ / F2 / F8) ====================
function dismissUndoWindow(destroyStashed = true) {
  if (!undoWin) return;
  const prevTargetId = undoWin._targetWinId;
  if (undoWin._timer) {
    clearTimeout(undoWin._timer);
    undoWin._timer = null;
  }
  if (!undoWin.isDestroyed()) undoWin.close();
  undoWin = null;

  if (destroyStashed && prevTargetId) {
    const meta = cardMeta.get(prevTargetId);
    if (meta && meta.stashed && !isHeldByLinkedOpenCard(meta)) {
      destroyCardPermanently(prevTargetId);
    }
  }
}

function isHeldByLinkedOpenCard(meta) {
  if (!meta) return false;
  if (meta.linkedGalleryId) {
    const g = cardMeta.get(meta.linkedGalleryId);
    if (g && !g.stashed && !g.destroyed && g.win && !g.win.isDestroyed()) return true;
  }
  if (meta.linkedExplainId) {
    const e = cardMeta.get(meta.linkedExplainId);
    if (e && !e.stashed && !e.destroyed && e.win && !e.win.isDestroyed()) return true;
  }
  return false;
}

function syncLinkedPairState(meta) {
  if (!meta) return;
  if (meta.linkedGalleryId) {
    const g = cardMeta.get(meta.linkedGalleryId);
    if (g && g.win && !g.win.isDestroyed()) {
      g.win.webContents.send("card-link-event", {
        kind: "explain-state",
        open: !meta.stashed && !meta.destroyed,
        canRestore: meta.stashed && !meta.destroyed
      });
    }
  }
  if (meta.linkedExplainId) {
    const e = cardMeta.get(meta.linkedExplainId);
    if (e && e.win && !e.win.isDestroyed()) {
      e.win.webContents.send("card-link-event", {
        kind: "gallery-state",
        open: !meta.stashed && !meta.destroyed,
        canRestore: meta.stashed && !meta.destroyed
      });
    }
  }
}

function destroyCardPermanently(winId) {
  const meta = cardMeta.get(winId);
  if (!meta || meta.destroyed) return;
  meta.destroyed = true;
  meta.stashed = false;
  cardMeta.delete(winId);

  if (meta.linkedExplainId) {
    const e = cardMeta.get(meta.linkedExplainId);
    if (e) {
      e.linkedGalleryId = null;
      syncLinkedPairState(e);
      if (e.stashed && !isHeldByLinkedOpenCard(e) && (!undoWin || undoWin._targetWinId !== e.winId)) {
        destroyCardPermanently(e.winId);
      }
    }
  }
  if (meta.linkedGalleryId) {
    const g = cardMeta.get(meta.linkedGalleryId);
    if (g) {
      g.linkedExplainId = null;
      syncLinkedPairState(g);
      if (g.stashed && !isHeldByLinkedOpenCard(g) && (!undoWin || undoWin._targetWinId !== g.winId)) {
        destroyCardPermanently(g.winId);
      }
    }
  }

  if (meta.win && !meta.win.isDestroyed()) {
    meta.win.destroy();
  }
}

function showUndoOrbForWindow(meta, bounds) {
  dismissUndoWindow(true);
  const orbSize = 96;
  const disp = screen.getDisplayNearestPoint({ x: bounds.x + bounds.width, y: bounds.y });
  const wa = disp.workArea;
  const x = Math.max(wa.x + 12, Math.min(bounds.x + bounds.width - orbSize + 4, wa.x + wa.width - orbSize - 12));
  const y = Math.max(wa.y + 12, Math.min(bounds.y + 4, wa.y + wa.height - orbSize - 12));

  undoWin = new BrowserWindow({
    x: Math.round(x),
    y: Math.round(y),
    width: orbSize,
    height: orbSize,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    movable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  undoWin._targetWinId = meta.winId;
  undoWin.setAlwaysOnTop(true, "screen-saver");
  stripNativeWindowFrame(undoWin);
  undoWin.loadFile(path.join(__dirname, "ui", "undo.html"));
  undoWin.webContents.once("did-finish-load", () => {
    if (undoWin && !undoWin.isDestroyed()) {
      undoWin.webContents.send("init-payload", { targetWinId: meta.winId, durationMs: 2800 });
    }
  });
}

function bringWindowAboveEverything(win, keepPinned = true) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  stripNativeWindowFrame(win);
  if (keepPinned) {
    win.setAlwaysOnTop(true, "screen-saver", 1);
  }
  win.show();
  win.moveTop();
  win.focus();
}

function stripNativeWindowFrame(_win) {
  // Исправлено нативно в Electron 39+ (PR #47386) через frame:false + thickFrame:false + transparent:true
}

function restoreStashedWindow(winId) {
  const meta = cardMeta.get(winId);
  if (!meta || meta.destroyed || !meta.win || meta.win.isDestroyed()) return;
  if (undoWin && undoWin._targetWinId === winId) {
    dismissUndoWindow(false);
  }
  meta.stashed = false;
  bringWindowAboveEverything(meta.win, meta.win.isAlwaysOnTop());
  syncLinkedPairState(meta);
}

function softCloseCardWindow(win) {
  if (!win || win.isDestroyed()) return;
  const meta = cardMeta.get(win.id);
  if (!meta) {
    win.close();
    return;
  }

  const bounds = win.getBounds();
  meta.stashed = true;
  win.hide();
  syncLinkedPairState(meta);

  if (!isHeldByLinkedOpenCard(meta)) {
    showUndoOrbForWindow(meta, bounds);
  }
}

function openCardWindow(payload, sourceWin = null) {
  const cursor = payload.cursor || screen.getCursorScreenPoint();
  const type = payload.type || "explain";

  // F8 окно — единственное со вкладками
  if (type === "agent") {
    return openAgentWindow();
  }

  // Если открываем галерею картинок из «Объяснить» и она уже существует — восстанавливаем/показываем её!
  if (type === "images" && sourceWin && !sourceWin.isDestroyed()) {
    const srcMeta = cardMeta.get(sourceWin.id);
    if (srcMeta && srcMeta.linkedGalleryId) {
      const existingG = cardMeta.get(srcMeta.linkedGalleryId);
      if (existingG && !existingG.destroyed && existingG.win && !existingG.win.isDestroyed()) {
        restoreStashedWindow(existingG.winId);
        return existingG.win;
      }
    }
  }

  const srcTextLen = String((payload && payload.text) || "").trim().length;
  const translateSz = srcTextLen > 600
    ? { w: 530, h: 480 }
    : (srcTextLen > 220
        ? { w: 495, h: 380 }
        : (srcTextLen > 60 ? { w: 455, h: 290 } : { w: 415, h: 225 }));
  const sizeMap = {
    translate: translateSz,
    explain: { w: 445, h: 470 },
    images: { w: 440, h: 460 },
    ocr_explain: { w: 445, h: 470 },
    ocr_ask: { w: 455, h: 485 },
    ocr_translate: { w: 445, h: 455 },
    ocr_excel: { w: 560, h: 495 },
    ocr_link: { w: 455, h: 400 },
    ocr_make_qr: { w: 430, h: 535 },
    ocr_elements: { w: 465, h: 440 }
  };
  const sz = sizeMap[type] || { w: 440, h: 450 };

  let startX = cursor.x + 8;
  let startY = cursor.y + 10;

  // Галерею картинок ставим аккуратно рядом с окном «Объяснить»
  if (type === "images" && sourceWin && !sourceWin.isDestroyed()) {
    const sb = sourceWin.getBounds();
    const disp = screen.getDisplayNearestPoint({ x: sb.x, y: sb.y });
    const wa = disp.workArea;
    if (sb.x + sb.width + 12 + sz.w <= wa.x + wa.width - 10) {
      startX = sb.x + sb.width + 12;
      startY = sb.y;
    } else if (sb.x - 12 - sz.w >= wa.x + 10) {
      startX = sb.x - sz.w - 12;
      startY = sb.y;
    } else {
      startX = sb.x + 28;
      startY = sb.y + 28;
    }
  }

  const bounds = clampBoundsToDisplay(startX, startY, sz.w, sz.h, cursor);
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 296,
    minHeight: 146,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(win);
  win.loadFile(path.join(__dirname, "ui", "card.html"));

  const meta = {
    winId: win.id,
    win,
    type,
    query: payload.text || "",
    linkedGalleryId: null,
    linkedExplainId: null,
    stashed: false,
    destroyed: false
  };
  cardMeta.set(win.id, meta);

  // Связываем «Объяснить» <-> «Картинки» в обе стороны
  if (type === "images" && sourceWin && !sourceWin.isDestroyed()) {
    const srcMeta = cardMeta.get(sourceWin.id);
    if (srcMeta) {
      srcMeta.linkedGalleryId = win.id;
      meta.linkedExplainId = srcMeta.winId;
    }
  }

  win.webContents.once("did-finish-load", () => {
    if (!win.isDestroyed()) {
      win.webContents.send("init-payload", {
        ...payload,
        winId: win.id,
        balance: routerBalanceCache.value,
        config: {
          agentModel: appConfig.agentModel,
          geminiApiKey: appConfig.geminiApiKey
        }
      });
      bringWindowAboveEverything(win, true);
      syncLinkedPairState(meta);
      fetchRouterBalance(false);
    }
  });

  win.on("close", (ev) => {
    if (!isQuitting && !meta.destroyed && !meta.stashed) {
      ev.preventDefault();
      softCloseCardWindow(win);
    }
  });

  win.on("closed", () => {
    cardMeta.delete(meta.winId);
  });

  return win;
}

function applyAgentFullscreenIfConfigured(win, meta, waOverride = null) {
  if (!win || win.isDestroyed() || !meta) return false;
  if (!appConfig.f8StartFullscreen) return Boolean(meta.isFullscreen);
  if (meta.isFullscreen) return true;
  try {
    const curBounds = win.getBounds();
    const wa = waOverride || screen.getDisplayNearestPoint({
      x: Math.round(curBounds.x + curBounds.width / 2),
      y: Math.round(curBounds.y + curBounds.height / 2)
    }).workArea;
    if (!meta.normalBounds) {
      const nw = curBounds.width >= 356 ? curBounds.width : 460;
      const nh = curBounds.height >= 376 ? curBounds.height : Math.min(560, wa.height - 40);
      meta.normalBounds = {
        x: Math.round(wa.x + wa.width - nw - 22),
        y: Math.round(wa.y + wa.height - nh - 22),
        width: nw,
        height: nh
      };
    }
    meta.normalAlwaysOnTop = win.isAlwaysOnTop();
    meta.isFullscreen = true;
    win.setAlwaysOnTop(false, "normal", 0);
    win.setBounds({ x: wa.x, y: wa.y, width: wa.width, height: wa.height });
    stripNativeWindowFrame(win);
    return true;
  } catch (_) {
    return Boolean(meta.isFullscreen);
  }
}

function openAgentWindow(prewarmOnly = false, opts = {}) {
  const keepCurrentTab = Boolean(opts && opts.keepCurrentTab);
  if (agentWin && !agentWin.isDestroyed()) {
    if (prewarmOnly) return agentWin;
    const meta = cardMeta.get(agentWin.id);
    if (meta && meta.prewarmed) {
      meta.prewarmed = false;
      const cursor = screen.getCursorScreenPoint();
      const wa = screen.getDisplayNearestPoint(cursor).workArea;
      try {
        const b = agentWin.getBounds();
        const w = b.width || Math.min(560, wa.width - 32);
        const h = b.height || Math.min(600, wa.height - 40);
        agentWin.setBounds({
          x: Math.round(wa.x + wa.width - w - 22),
          y: Math.round(wa.y + wa.height - h - 22),
          width: w,
          height: h
        });
      } catch (_) {}
      const isFs = applyAgentFullscreenIfConfigured(agentWin, meta, wa);
      if (meta.loaded) {
        bringWindowAboveEverything(agentWin, !isFs);
        try {
          agentWin.webContents.send("agent-opened", { freshChat: !keepCurrentTab, isFullscreen: isFs, pinned: agentWin.isAlwaysOnTop() });
        } catch (_) {}
        fetchRouterBalance(false);
      }
      return agentWin;
    }
    if (meta && meta.stashed) {
      restoreStashedWindow(agentWin.id);
    } else {
      if (agentWin.isMinimized()) agentWin.restore();
      bringWindowAboveEverything(agentWin, agentWin.isAlwaysOnTop());
    }
    const isFs = applyAgentFullscreenIfConfigured(agentWin, meta);
    if (meta && meta.loaded) {
      try {
        agentWin.webContents.send("agent-opened", { freshChat: !keepCurrentTab, isFullscreen: isFs, pinned: agentWin.isAlwaysOnTop() });
      } catch (_) {}
    }
    return agentWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = Math.min(560, wa.width - 32);
  const h = Math.min(600, wa.height - 40);

  agentWin = new BrowserWindow({
    x: wa.x + wa.width - w - 22,
    y: wa.y + wa.height - h - 22,
    width: w,
    height: h,
    minWidth: 480,
    minHeight: 376,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  agentWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(agentWin);
  agentWin.loadFile(path.join(__dirname, "ui", "card.html"));

  const meta = {
    winId: agentWin.id,
    win: agentWin,
    type: "agent",
    linkedGalleryId: null,
    linkedExplainId: null,
    stashed: false,
    destroyed: false,
    prewarmed: Boolean(prewarmOnly),
    loaded: false,
    isFullscreen: false,
    normalBounds: null,
    normalAlwaysOnTop: true
  };
  cardMeta.set(agentWin.id, meta);

  agentWin.webContents.once("did-finish-load", () => {
    meta.loaded = true;
    if (agentWin && !agentWin.isDestroyed()) {
      const startFs = !meta.prewarmed && Boolean(appConfig.f8StartFullscreen);
      if (startFs) {
        applyAgentFullscreenIfConfigured(agentWin, meta, wa);
      }
      agentWin.webContents.send("init-payload", {
        type: "agent",
        winId: agentWin.id,
        balance: routerBalanceCache.value,
        isFullscreen: Boolean(meta.isFullscreen),
        config: {
          agentModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
          previousAgentModel: appConfig.previousAgentModel || "",
          geminiApiKey: appConfig.geminiApiKey || "",
          hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
          hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
          googleModels: getEnabledGoogleModelsForUi(),
          pcAgentEnabled: appConfig.pcAgentEnabled !== false,
          agentPermissionMode: appConfig.agentPermissionMode === "turbo" ? "turbo" : "standard",
          isAdmin: isAppRunningAsAdmin,
          agentProEnabled: Boolean(appConfig.agentProEnabled),
          agentProDisclaimerAccepted: Boolean(appConfig.agentProDisclaimerAccepted),
          agentProConfig: getAgentProConfigNormalized(),
          agentProStats: appConfig.agentProStats || { runs: 0, totalRub: 0, lastCosts: [] },
          localScriptsEnabled: appConfig.localScriptsEnabled !== false,
          spellCheckEnabled: Boolean(appConfig.spellCheckEnabled),
          spellCheckAuto: Boolean(appConfig.spellCheckAuto),
          autoOpenCreatedFiles: Boolean(appConfig.autoOpenCreatedFiles),
          f8StartFullscreen: Boolean(appConfig.f8StartFullscreen),
          voiceInputMode: appConfig.voiceInputMode || "routerai",
          voiceIntroSeen: Boolean(appConfig.voiceIntroSeen),
          theme: appConfig.theme || "aurora",
        squareFrames: Boolean(appConfig.squareFrames),
          favoriteModels: getFavoriteModelsList(),
          customProviders: (appConfig.customProviders || []).map((c) => ({ id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl }))
        }
      });
      if (!meta.prewarmed) {
        bringWindowAboveEverything(agentWin, !meta.isFullscreen);
        fetchRouterBalance(true);
      }
    }
  });

  agentWin.on("close", (ev) => {
    if (!isQuitting && !meta.destroyed && !meta.stashed) {
      ev.preventDefault();
      softCloseCardWindow(agentWin);
    }
  });

  agentWin.on("closed", () => {
    setAgentProGlobalEsc(false);
    hideAgentProHudNow();
    cardMeta.delete(meta.winId);
    agentWin = null;
  });
  agentWin.on("blur", () => {
    if (agentProEscRegistered) {
      updateAgentProHud({ text: "Работаю в фоне", forceShow: true });
    }
  });
  agentWin.on("minimize", () => {
    if (agentProEscRegistered) {
      updateAgentProHud({ text: "Работаю в фоне", forceShow: true });
    }
  });
  agentWin.on("focus", () => {
    if (agentProEscRegistered || agentProHudInteractive) {
      hideAgentProHudNow();
    }
  });

  return agentWin;
}

// ==================== УМНАЯ БЕСПЛАТНАЯ ПРОВЕРКА ОРФОГРАФИИ И ГРАММАТИКИ (0 ₽) ====================
const LOCAL_TYPO_DICT = {
  "здраствуйте": "здравствуйте", "здраствуй": "здравствуй", "извените": "извините", "извени": "извини",
  "пожалуста": "пожалуйста", "пожалуйсто": "пожалуйста", "пажалуста": "пожалуйста", "пажалуйста": "пожалуйста",
  "пожалуиста": "пожалуйста", "вобще": "вообще", "ваще": "вообще", "вобщем": "в общем",
  "впринципе": "в принципе", "врятли": "вряд ли", "врядли": "вряд ли", "всетаки": "всё-таки",
  "почемуто": "почему-то", "както": "как-то", "чтото": "что-то", "гдето": "где-то", "ктото": "кто-то",
  "кудато": "куда-то", "откудато": "откуда-то", "когдато": "когда-то", "какойто": "какой-то",
  "симпотичный": "симпатичный", "правельно": "правильно", "правельный": "правильный", "сдесь": "здесь",
  "зделать": "сделать", "зделай": "сделай", "зделал": "сделал", "зделаю": "сделаю", "зделаем": "сделаем",
  "што": "что", "штобы": "чтобы", "штоб": "чтоб", "незнаю": "не знаю", "немогу": "не могу",
  "небуду": "не буду", "нехочу": "не хочу", "невидел": "не видел", "непонял": "не понял",
  "привед": "привет", "превет": "привет", "превед": "привет", "преветик": "приветик",
  "дила": "дела", "дилы": "дела", "канешна": "конечно", "канечно": "конечно", "канеш": "конечно",
  "сечас": "сейчас", "счас": "сейчас", "щас": "сейчас", "очеь": "очень", "очьень": "очень",
  "програма": "программа", "програму": "программу", "програмы": "программы",
  "кампьютер": "компьютер", "компютер": "компьютер", "интиресный": "интересный", "интиресно": "интересно",
  "конечноже": "конечно же", "такжеж": "также", "севодня": "сегодня", "завтро": "завтра",
  "коллиество": "количество", "колличество": "количество",
  "ашипка": "ошибка", "ашибка": "ошибка", "ошипка": "ошибка", "пишы": "пиши", "напишы": "напиши",
  "напесать": "написать", "напеши": "напиши", "помош": "помощь", "спасиба": "спасибо", "спасиб": "спасибо",
  "хороше": "хорошо", "харашо": "хорошо", "нормальна": "нормально", "быстра": "быстро", "медлено": "медленно",
  "обязательна": "обязательно", "дакумент": "документ", "докумен": "документ", "дакументы": "документы",
  "приложене": "приложение", "приложние": "приложение", "настроики": "настройки", "параметеры": "параметры",
  "функця": "функция", "сообшение": "сообщение", "ответть": "ответь", "отведь": "ответь", "проверьть": "проверить",
  "маладец": "молодец", "малодец": "молодец", "красавчек": "красавчик", "пака": "пока", "ниче": "ничего"
};

function preserveWordCase(orig, replacement) {
  if (!orig || !replacement) return replacement;
  if (orig === orig.toUpperCase() && orig.length > 1) return replacement.toUpperCase();
  if (orig[0] === orig[0].toUpperCase() && orig[0] !== orig[0].toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function levenshteinDist(a, b) {
  const s = String(a || "").toLowerCase();
  const t = String(b || "").toLowerCase();
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  const dp = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (s[i - 1] === t[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[t.length];
}

async function runSpellCheckScript(inputText) {
  const before = String(inputText || "");
  if (!before.trim()) {
    return { ok: true, before, after: before, changes: [], source: "local" };
  }

  // Защищаем блоки кода, инлайн-код и URL-ссылки, чтобы проверка орфографии их не ломала
  const kept = [];
  const maskToken = (m) => {
    const idx = kept.length;
    kept.push(m);
    return `ZZKEEP${idx}ZZ`;
  };
  let work = before
    .replace(/```[\s\S]*?```/g, maskToken)
    .replace(/`[^`\r\n]+`/g, maskToken)
    .replace(/https?:\/\/[^\s<>()]+/gi, maskToken);

  const changes = [];
  const pushChange = (from, to) => {
    if (!from || !to || from === to) return;
    if (!changes.some((c) => c.from === from && c.to === to)) {
      changes.push({ from, to });
    }
  };
  let usedYandex = false;
  let usedLanguageTool = false;

  // 1. Локальный словарь частых опечаток/сленга (мгновенно и работает даже офлайн)
  work = work.replace(/[а-яёА-ЯЁ]+/g, (word) => {
    const lo = word.toLowerCase();
    const rep = LOCAL_TYPO_DICT[lo];
    if (!rep || rep === lo) return word;
    const cased = preserveWordCase(word, rep);
    pushChange(word, cased);
    return cased;
  });

  // 2. Yandex.Speller (0 ₽, options=2: контекстная орфография, разделение слитных слов и неверная раскладка ghbdtn -> привет!)
  if (work.length <= 8000) {
    try {
      const form = new URLSearchParams();
      form.set("text", work);
      form.set("lang", "ru,en");
      form.set("options", "2");
      const r = await fetch("https://speller.yandex.net/services/spellservice.json/checkText", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: form.toString(),
        signal: AbortSignal.timeout(2600)
      });
      if (r.ok) {
        const list = await r.json().catch(() => null);
        if (Array.isArray(list)) {
          usedYandex = true;
          const sorted = list
            .filter((it) => it && typeof it.pos === "number" && typeof it.len === "number" && Array.isArray(it.s) && it.s.length > 0)
            .sort((a, b) => b.pos - a.pos);
          for (const it of sorted) {
            const orig = work.slice(it.pos, it.pos + it.len);
            if (!orig || /ZZKEEP\d+ZZ/i.test(orig)) continue;
            const sugg = preserveWordCase(orig, String(it.s[0]));
            if (sugg && sugg !== orig) {
              work = work.slice(0, it.pos) + sugg + work.slice(it.pos + it.len);
              pushChange(orig, sugg);
            }
          }
        }
      }
    } catch (_) {}
  }

  // 3. LanguageTool (0 ₽: грамматика, запятые, согласование, заглавные буквы и пропущенные опечатки)
  if (work.length <= 4000) {
    try {
      const hasCyr = /[а-яё]/i.test(work);
      const form = new URLSearchParams();
      form.set("text", work);
      form.set("language", hasCyr ? "ru-RU" : "en-US");
      const r = await fetch("https://api.languagetool.org/v2/check", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: form.toString(),
        signal: AbortSignal.timeout(3000)
      });
      if (r.ok) {
        const j = await r.json().catch(() => null);
        const matches = j && Array.isArray(j.matches) ? j.matches : null;
        if (matches) {
          usedLanguageTool = true;
          const sorted = matches
            .filter((m) => m && typeof m.offset === "number" && typeof m.length === "number" && Array.isArray(m.replacements) && m.replacements[0])
            .sort((a, b) => b.offset - a.offset);
          let lastAppliedOffset = Infinity;
          for (const m of sorted) {
            if (m.offset + m.length > lastAppliedOffset) continue; // избегаем наложения правок
            const orig = work.slice(m.offset, m.offset + m.length);
            if (!orig || /ZZKEEP\d+ZZ/i.test(orig)) continue;
            const ruleId = String((m.rule && m.rule.id) || "");
            let repl = String(m.replacements[0].value || "");
            if (!repl || repl === orig) continue;

            // Для чисто орфографического правила LT берём замену только если слова реально похожи (не портим термины!)
            if (ruleId === "MORFOLOGIK_RULE_RU_RU" || ruleId === "MORFOLOGIK_RULE_EN_US") {
              const dist = levenshteinDist(orig, repl);
              const maxAllowed = orig.length <= 3 ? 1 : 2;
              if (dist > maxAllowed) continue;
              repl = preserveWordCase(orig, repl);
            }
            // Пропускаем правило заглавной буквы, если весь ввод — одно короткое слово (или команда/имя файла)
            if (ruleId === "UPPERCASE_SENTENCE_START" && work.trim().split(/\s+/).length === 1 && !/[.!?]$/.test(work.trim())) {
              continue;
            }

            work = work.slice(0, m.offset) + repl + work.slice(m.offset + m.length);
            lastAppliedOffset = m.offset;
            pushChange(orig, repl);
          }
        }
      }
    } catch (_) {}
  }

  // 4. Повтор одинаковых слов подряд ("привет привет" -> "привет", с поддержкой кириллицы)
  work = work.replace(/(^|[\s,.;:!?])([а-яёa-z]{2,})\s+\2(?=$|[\s,.;:!?])/gi, (full, lead, w1) => {
    pushChange(`${w1} ${w1}`, w1);
    return `${lead}${w1}`;
  });

  // 5. Умная базовая пунктуация (запятые перед союзами «потому что», «чтобы», «так как», «однако», «но», «который/ая/ое/ые» + приветствия)
  const beforePunct = work;
  work = work
    .replace(/([а-яёa-z0-9])\s+(потому что|так как|чтобы|однако|который|которая|которое|которые)(?=$|[\s,.;:!?])/gi, "$1, $2")
    .replace(/([а-яёa-z0-9])\s+(но)\s+([а-яёa-z])/gi, "$1, $2 $3")
    .replace(/^(привет|здравствуй|здравствуйте)\s+(?!(?:и|или|,|\.|\!|\?))([а-яёa-z])/i, "$1, $2");
  if (work !== beforePunct) {
    pushChange("пунктуация", "запятые расставлены");
  }

  // 6. Аккуратная типографика и пробелы (не трогая переводы строк и числа/время)
  const beforeTypo = work;
  work = work
    .split("\n")
    .map((line) => line
      .replace(/[ \t]{2,}/g, " ")
      .replace(/[ \t]+([,.;:!?])/g, "$1")
      .replace(/([,;:])([а-яёА-ЯЁa-zA-Z])/g, "$1 $2")
      .replace(/([!?])([а-яёА-ЯЁa-zA-Z])/g, "$1 $2")
    )
    .join("\n")
    .trim();
  if (work !== beforeTypo && changes.length === 0) {
    pushChange("пробелы/знаки", "исправлено");
  }

  // Восстанавливаем защищённый код и ссылки
  const after = work.replace(/ZZKEEP(\d+)ZZ/g, (_m, idx) => kept[Number(idx)] ?? "");

  const source = (usedYandex && usedLanguageTool)
    ? "smart"
    : (usedYandex ? "speller" : (usedLanguageTool ? "languagetool" : "local"));

  return {
    ok: true,
    before,
    after,
    changes: changes.slice(0, 25),
    source
  };
}

// ==================== СТАТИСТИКА ЭКОНОМИИ (0 ₽ СКРИПТЫ И ОРФОГРАФИЯ) ====================
function getCurrentMonthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function getSavingsSnapshot() {
  const mk = getCurrentMonthKey();
  const st = (appConfig.savingsStats && typeof appConfig.savingsStats === "object")
    ? { ...appConfig.savingsStats }
    : { scriptsTotal: 0, spellTotal: 0, monthKey: mk, scriptsMonth: 0, spellMonth: 0 };
  if (st.monthKey !== mk) {
    st.monthKey = mk;
    st.scriptsMonth = 0;
    st.spellMonth = 0;
  }
  const monthTotal = (Number(st.scriptsMonth) || 0) + (Number(st.spellMonth) || 0);
  const allTotal = (Number(st.scriptsTotal) || 0) + (Number(st.spellTotal) || 0);
  // Средняя экономия ~0,025 ₽ за каждый запрос, выполненный бесплатно без вызова платной ИИ-модели
  return {
    monthKey: mk,
    scriptsMonth: Number(st.scriptsMonth) || 0,
    spellMonth: Number(st.spellMonth) || 0,
    scriptsTotal: Number(st.scriptsTotal) || 0,
    spellTotal: Number(st.spellTotal) || 0,
    monthTotal,
    allTotal,
    monthSavedRub: Number((monthTotal * 0.025).toFixed(2)),
    allSavedRub: Number((allTotal * 0.025).toFixed(2))
  };
}

function recordZeroRubSaving(kind) {
  const mk = getCurrentMonthKey();
  const st = (appConfig.savingsStats && typeof appConfig.savingsStats === "object")
    ? appConfig.savingsStats
    : { scriptsTotal: 0, spellTotal: 0, monthKey: mk, scriptsMonth: 0, spellMonth: 0 };
  if (st.monthKey !== mk) {
    st.monthKey = mk;
    st.scriptsMonth = 0;
    st.spellMonth = 0;
  }
  if (kind === "script") {
    st.scriptsTotal = (Number(st.scriptsTotal) || 0) + 1;
    st.scriptsMonth = (Number(st.scriptsMonth) || 0) + 1;
  } else if (kind === "spell") {
    st.spellTotal = (Number(st.spellTotal) || 0) + 1;
    st.spellMonth = (Number(st.spellMonth) || 0) + 1;
  }
  appConfig.savingsStats = st;
  saveConfig();
  broadcastToAllWindows("savings-updated", getSavingsSnapshot());
}

// Переписывание текста через быструю ИИ-модель в стиле: polite / shorter / formal / clear
async function rewriteTextWithAi(inputText, style = "polite") {
  const before = String(inputText || "").trim();
  if (!before) return { ok: false, error: "Пустой текст" };
  const apiKey = (appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY;
  const apiUrl = (appConfig.deepseekApiUrl || "").trim() || DEFAULT_DEEPSEEK_URL;
  if (!apiKey) {
    return {
      ok: false,
      errorCode: "ROUTERAI_KEY_MISSING",
      error: "Для переписывания через ИИ нужно привязать API-ключ RouterAI (нажмите кнопку «RouterAI» для инструкции)."
    };
  }
  const prompts = {
    polite: "Перепиши этот текст вежливее, дружелюбнее и тактичнее, сохранив точный смысл и язык оригинала. Верни ТОЛЬКО готовый текст без кавычек и комментариев.",
    shorter: "Сократи этот текст, сделав его максимально лаконичным и ясным, без потери главного смысла и на языке оригинала. Верни ТОЛЬКО готовый текст без кавычек и комментариев.",
    formal: "Перепиши этот текст в грамотном деловом / официальном стиле на языке оригинала. Верни ТОЛЬКО готовый текст без кавычек и комментариев.",
    clear: "Исправь ошибки и улучши формулировку этого текста, сделав его живым, понятным и естественным на языке оригинала. Верни ТОЛЬКО готовый текст без кавычек и комментариев."
  };
  const sys = prompts[style] || prompts.clear;
  try {
    const r = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: DEFAULT_DEEPSEEK_MODEL,
        stream: false,
        temperature: 0.35,
        max_tokens: 1800,
        messages: [
          { role: "system", content: sys },
          { role: "user", content: before }
        ],
        ...(apiUrl.includes("routerai.ru") ? { reasoning: { enabled: false } } : {})
      }),
      signal: AbortSignal.timeout(14000)
    });
    const j = await r.json().catch(() => null);
    const out = String(j?.choices?.[0]?.message?.content || "").trim();
    if (r.status === 401) {
      return {
        ok: false,
        errorCode: "ROUTERAI_KEY_INVALID",
        error: "API-ключ RouterAI недействителен (401). Проверьте ключ по кнопке «RouterAI»."
      };
    }
    if (!r.ok || !out) return { ok: false, error: "Не удалось переписать текст через ИИ" };
    return { ok: true, before, after: out };
  } catch (e) {
    return { ok: false, error: (e && e.message) || "Ошибка сети" };
  }
}

// Опциональное улучшение формулировки через быструю ИИ-модель (по кнопке в окне «До / После»)
async function polishTextWithAi(inputText) {
  const before = String(inputText || "").trim();
  if (!before) return { ok: false, error: "Пустой текст" };
  const apiKey = (appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY;
  const apiUrl = (appConfig.deepseekApiUrl || "").trim() || DEFAULT_DEEPSEEK_URL;
  if (!apiKey) {
    return {
      ok: false,
      errorCode: "ROUTERAI_KEY_MISSING",
      error: "Для переписывания через ИИ нужно привязать API-ключ RouterAI (нажмите кнопку «RouterAI» для инструкции)."
    };
  }
  const sys = "Ты корректор русского и английского языка. Исправь все орфографические, грамматические, пунктуационные ошибки, опечатки и раскладку клавиатуры. Сохрани смысл и стиль, не добавляй ничего от себя. Верни ТОЛЬКО исправленный текст без кавычек и пояснений.";
  try {
    const r = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: DEFAULT_DEEPSEEK_MODEL,
        stream: false,
        temperature: 0.1,
        max_tokens: 1500,
        messages: [
          { role: "system", content: sys },
          { role: "user", content: before }
        ],
        ...(apiUrl.includes("routerai.ru") ? { reasoning: { enabled: false } } : {})
      }),
      signal: AbortSignal.timeout(12000)
    });
    const j = await r.json().catch(() => null);
    const out = String(j?.choices?.[0]?.message?.content || "").trim();
    if (r.status === 401) {
      return {
        ok: false,
        errorCode: "ROUTERAI_KEY_INVALID",
        error: "API-ключ RouterAI недействителен (401). Проверьте ключ по кнопке «RouterAI»."
      };
    }
    if (!r.ok || !out) return { ok: false, error: "Не удалось улучшить текст через ИИ" };
    return { ok: true, before, after: out };
  } catch (e) {
    return { ok: false, error: (e && e.message) || "Ошибка сети" };
  }
}

// ==================== ТРЕКЕР ЛИМИТОВ ПОЛЬЗОВАТЕЛЬСКИХ API-КЛЮЧЕЙ (XP-ПОЛОСКА F8) ====================
let apiLimitsStoreCache = null;

function loadApiLimitsStore() {
  if (apiLimitsStoreCache) return apiLimitsStoreCache;
  try {
    const file = getApiLimitsFilePath();
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.buckets && typeof parsed.buckets === "object") {
        apiLimitsStoreCache = parsed;
        return apiLimitsStoreCache;
      }
    }
  } catch (_) {}
  apiLimitsStoreCache = { version: 1, buckets: {} };
  return apiLimitsStoreCache;
}

function saveApiLimitsStore() {
  try {
    const store = loadApiLimitsStore();
    const file = getApiLimitsFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const data = JSON.stringify(store, null, 2);
    const tmp = file + ".tmp";
    try {
      fs.writeFileSync(tmp, data, "utf8");
      fs.renameSync(tmp, file);
    } catch (_) {
      fs.writeFileSync(file, data, "utf8");
    }
  } catch (_) {}
}

function getDayKeyForTz(tz) {
  try {
    const now = new Date();
    if (tz === "America/Los_Angeles") {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Los_Angeles",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).formatToParts(now);
      const y = parts.find((p) => p.type === "year")?.value || "2026";
      const m = parts.find((p) => p.type === "month")?.value || "01";
      const d = parts.find((p) => p.type === "day")?.value || "01";
      return `${y}-${m}-${d}`;
    }
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  } catch (_) {
    return new Date().toISOString().slice(0, 10);
  }
}

function getMsUntilDayReset(tz) {
  try {
    const now = new Date();
    if (tz === "America/Los_Angeles") {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Los_Angeles",
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      }).formatToParts(now);
      const h = Number(parts.find((p) => p.type === "hour")?.value || 0) % 24;
      const mi = Number(parts.find((p) => p.type === "minute")?.value || 0);
      const s = Number(parts.find((p) => p.type === "second")?.value || 0);
      return Math.max(60000, (24 * 3600 - (h * 3600 + mi * 60 + s)) * 1000);
    }
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
    return Math.max(60000, next.getTime() - now.getTime());
  } catch (_) {
    return 12 * 3600 * 1000;
  }
}

function estimateGoogleFreeDefaults(rawModel) {
  const m = String(rawModel || "").toLowerCase();
  if (m.includes("gemma")) return { rpd: 14400, rpm: 30, tpm: 15000 };
  if (m.includes("flash-lite") || m.includes("lite")) return { rpd: 1000, rpm: 15, tpm: 250000 };
  if (m.includes("pro") || m.includes("neon") || m.includes("ultra")) return { rpd: 25, rpm: 2, tpm: 125000 };
  if (m.includes("flash")) return { rpd: 20, rpm: 5, tpm: 250000 };
  return { rpd: 20, rpm: 5, tpm: 250000 };
}

function resolveApiLimitTarget(modelId) {
  const mid = String(modelId || "").trim();
  if (!mid || mid.startsWith("routerai:")) return { tracked: false };

  if (mid.startsWith("custom:")) {
    const cid = mid.slice("custom:".length);
    const cp = (appConfig.customProviders || []).find((x) => x.id === cid);
    if (!cp) return { tracked: false };
    const apiKey = String(cp.apiKey || "").trim();
    const keyHash = apiKey
      ? crypto.createHash("sha256").update(apiKey).digest("hex").slice(0, 12)
      : `nokey_${cid}`;
    const apiUrl = String(cp.apiUrl || "").trim();
    const rawModel = String(cp.model || "").trim();
    let providerType = "custom";
    if (/openrouter\.ai/i.test(apiUrl)) providerType = "openrouter";
    else if (/api\.deepseek\.com/i.test(apiUrl)) providerType = "deepseek";
    else if (/api\.groq\.com/i.test(apiUrl)) providerType = "groq";
    else if (/api\.openai\.com/i.test(apiUrl)) providerType = "openai";
    return {
      tracked: true,
      bucketId: `custom:${keyHash}`,
      keyHash,
      providerKind: "custom",
      providerType,
      providerLabel: cp.name || "Свой API",
      modelId: mid,
      rawModel,
      apiUrl,
      apiKey,
      dayTz: "local",
      portalUrl: providerType === "openrouter"
        ? "https://openrouter.ai/settings/keys"
        : (providerType === "deepseek" ? "https://platform.deepseek.com/usage" : ""),
      defaults: { rpd: null, rpm: null, tpm: null }
    };
  }

  // Прямой ключ Google AI Studio
  const apiKey = (appConfig.geminiApiKey || "").trim() || DEFAULT_GEMINI_KEY;
  if (!apiKey) return { tracked: false };
  const keyHash = crypto.createHash("sha256").update(apiKey).digest("hex").slice(0, 12);
  const rawModel = mid.replace(/^models\//i, "");
  return {
    tracked: true,
    bucketId: `google:${keyHash}:${rawModel}`,
    keyHash,
    providerKind: "google",
    providerType: "google",
    providerLabel: "Google AI Studio",
    modelId: mid,
    rawModel,
    apiUrl: "https://generativelanguage.googleapis.com/v1beta",
    apiKey,
    dayTz: "America/Los_Angeles",
    portalUrl: "https://ai.dev/rate-limit",
    defaults: estimateGoogleFreeDefaults(rawModel)
  };
}

function getOrCreateLimitBucket(target) {
  const store = loadApiLimitsStore();
  const curDay = getDayKeyForTz(target.dayTz);
  let b = store.buckets[target.bucketId];
  if (!b || typeof b !== "object") {
    b = {
      bucketId: target.bucketId,
      providerKind: target.providerKind,
      providerType: target.providerType,
      providerLabel: target.providerLabel,
      modelId: target.modelId,
      rawModel: target.rawModel,
      dayKey: curDay,
      dayRequests: 0,
      dayTokens: 0,
      totalRequests: 0,
      totalTokens: 0,
      recentEvents: [],
      calibratedRpdLimit: null,
      estimatedRpdLimit: target.defaults.rpd,
      estimatedRpmLimit: target.defaults.rpm,
      estimatedTpmLimit: target.defaults.tpm,
      serverLimits: null,
      supportsServerLimits: target.providerKind === "google" ? false : null,
      cooldownUntil: 0,
      cooldownReason: "",
      lastNote: "",
      updatedAt: Date.now()
    };
    store.buckets[target.bucketId] = b;
  }
  b.providerLabel = target.providerLabel;
  b.modelId = target.modelId;
  b.rawModel = target.rawModel;
  b.estimatedRpdLimit = target.defaults.rpd;
  b.estimatedRpmLimit = target.defaults.rpm;
  b.estimatedTpmLimit = target.defaults.tpm;
  if (b.dayKey !== curDay) {
    b.dayKey = curDay;
    b.dayRequests = 0;
    b.dayTokens = 0;
    b.peakRpmToday = 0;
    b.peakTpmToday = 0;
    if (b.cooldownReason === "rpd") {
      b.cooldownUntil = 0;
      b.cooldownReason = "";
    }
  }
  const now = Date.now();
  b.recentEvents = Array.isArray(b.recentEvents) ? b.recentEvents.filter((e) => e && (now - e.t) < 60000) : [];
  if (b.cooldownUntil && now >= b.cooldownUntil) {
    b.cooldownUntil = 0;
    b.cooldownReason = "";
  }
  return b;
}

function parseRateLimitHeaders(headers) {
  if (!headers || typeof headers.get !== "function") return null;
  const g = (name) => headers.get(name);
  const num = (v) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const limitReq = num(g("x-ratelimit-limit-requests") ?? g("ratelimit-limit") ?? g("x-ratelimit-limit"));
  const remReq = num(g("x-ratelimit-remaining-requests") ?? g("ratelimit-remaining") ?? g("x-ratelimit-remaining"));
  const resetReq = g("x-ratelimit-reset-requests") || g("ratelimit-reset") || g("x-ratelimit-reset") || "";
  const limitTok = num(g("x-ratelimit-limit-tokens"));
  const remTok = num(g("x-ratelimit-remaining-tokens"));
  const resetTok = g("x-ratelimit-reset-tokens") || "";
  if (limitReq === null && remReq === null && limitTok === null && remTok === null) return null;
  return {
    kind: "requests",
    limit: limitReq,
    remaining: remReq,
    used: (limitReq !== null && remReq !== null) ? Math.max(0, limitReq - remReq) : null,
    resetText: String(resetReq || resetTok || "").slice(0, 40),
    tpmLimit: limitTok,
    tpmRemaining: remTok,
    updatedAt: Date.now()
  };
}

function parseRetryDelayMs(rawMsg, headers) {
  const ra = headers && typeof headers.get === "function" ? headers.get("retry-after") : null;
  if (ra && /^\d+$/.test(String(ra).trim())) {
    return Math.min(24 * 3600000, Math.max(5000, Number(ra) * 1000));
  }
  const s = String(rawMsg || "");
  const m = s.match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (m && (m[1] || m[2] || m[3])) {
    const ms = ((Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0)) * 1000;
    if (ms > 0) return Math.min(24 * 3600000, Math.max(5000, Math.round(ms)));
  }
  return 60000;
}

function buildApiLimitSnapshot(modelId) {
  const target = resolveApiLimitTarget(modelId);
  if (!target.tracked) {
    return {
      tracked: false,
      modelId: String(modelId || ""),
      noticeSeen: Boolean(appConfig.apiLimitsNoticeSeen),
      minimized: Boolean(appConfig.apiLimitsMinimized)
    };
  }
  const b = getOrCreateLimitBucket(target);
  const now = Date.now();
  const rpmUsed = b.recentEvents.length;
  const tpmUsed = b.recentEvents.reduce((acc, e) => acc + (Number(e.tok) || 0), 0);
  const resetInMs = getMsUntilDayReset(target.dayTz);

  // Определяем источник, потолок и процент заполнения (0..100)
  let source = "estimated"; // "server" | "custom" | "calibrated" | "estimated" | "local_unknown"
  let usedVal = b.dayRequests;
  let limitVal = (b.customRpdLimit && b.customRpdLimit > 0)
    ? b.customRpdLimit
    : (b.calibratedRpdLimit || b.estimatedRpdLimit || null);
  let unit = "req";
  let pct = 0;

  const sl = b.serverLimits;
  if (b.customRpdLimit && b.customRpdLimit > 0) {
    source = "custom";
    usedVal = b.dayRequests;
    limitVal = b.customRpdLimit;
    pct = Math.min(100, Math.max(0, (usedVal / limitVal) * 100));
  } else if (sl && sl.kind === "credits" && typeof sl.limit === "number" && sl.limit > 0) {
    source = "server";
    usedVal = typeof sl.used === "number" ? sl.used : 0;
    limitVal = sl.limit;
    unit = sl.unit || "USD";
    pct = Math.min(100, Math.max(0, (usedVal / limitVal) * 100));
  } else if (sl && sl.kind === "balance" && typeof sl.remaining === "number") {
    source = "server";
    usedVal = b.dayRequests;
    limitVal = null;
    unit = sl.unit || "USD";
    pct = 0;
  } else if (sl && sl.kind === "requests" && typeof sl.limit === "number" && sl.limit > 0 && typeof sl.used === "number") {
    source = "server";
    usedVal = sl.used;
    limitVal = sl.limit;
    unit = "req";
    pct = Math.min(100, Math.max(0, (usedVal / limitVal) * 100));
  } else if (b.calibratedRpdLimit && b.calibratedRpdLimit > 0) {
    source = "calibrated";
    usedVal = b.dayRequests;
    limitVal = b.calibratedRpdLimit;
    pct = Math.min(100, Math.max(0, (usedVal / limitVal) * 100));
  } else if (limitVal && limitVal > 0) {
    source = "estimated";
    pct = Math.min(100, Math.max(0, (usedVal / limitVal) * 100));
  } else {
    source = "local_unknown";
    pct = b.dayRequests > 0 ? Math.min(100, Math.max(4, Math.min(100, b.dayRequests))) : 0;
  }

  const probeInfo = target.providerKind === "google"
    ? (appConfig.googleModelProbes && appConfig.googleModelProbes[target.rawModel])
    : null;
  const paidOnlyHint = Boolean(probeInfo && probeInfo.tier === "paid");

  if (b.cooldownUntil && now < b.cooldownUntil && b.cooldownReason === "rpd") {
    pct = 100;
  }

  const effRpmLimit = (b.customRpmLimit && b.customRpmLimit > 0)
    ? b.customRpmLimit
    : ((sl && sl.kind === "requests" && sl.limit) ? sl.limit : b.estimatedRpmLimit);
  const effTpmLimit = (b.customTpmLimit && b.customTpmLimit > 0)
    ? b.customTpmLimit
    : ((sl && sl.tpmLimit) ? sl.tpmLimit : b.estimatedTpmLimit);

  return {
    tracked: true,
    bucketId: target.bucketId,
    modelId: target.modelId,
    rawModel: target.rawModel,
    providerKind: target.providerKind,
    providerType: target.providerType,
    providerLabel: target.providerLabel,
    portalUrl: target.portalUrl || "",
    source,
    supportsServerLimits: b.supportsServerLimits,
    paidOnlyHint,
    unit,
    usedVal,
    limitVal,
    pct: Number(pct.toFixed(1)),
    dayRequests: b.dayRequests,
    dayTokens: b.dayTokens,
    totalRequests: b.totalRequests,
    totalTokens: b.totalTokens,
    rpmUsed,
    rpmLimit: effRpmLimit || null,
    tpmUsed,
    tpmLimit: effTpmLimit || null,
    peakRpmToday: Math.max(rpmUsed, Number(b.peakRpmToday) || 0),
    peakTpmToday: Math.max(tpmUsed, Number(b.peakTpmToday) || 0),
    customRpdLimit: b.customRpdLimit || null,
    customRpmLimit: b.customRpmLimit || null,
    customTpmLimit: b.customTpmLimit || null,
    serverLimits: sl || null,
    resetInMs,
    cooldownUntil: b.cooldownUntil || 0,
    cooldownReason: b.cooldownReason || "",
    lastNote: b.lastNote || "",
    noticeSeen: Boolean(appConfig.apiLimitsNoticeSeen),
    minimized: Boolean(appConfig.apiLimitsMinimized)
  };
}

function broadcastApiLimits(modelId) {
  try {
    const snap = buildApiLimitSnapshot(modelId);
    broadcastToAllWindows("api-limits-updated", snap);
  } catch (_) {}
}

function recordApiLimitSuccess(modelId, { tokensTotal = 0, headers = null } = {}) {
  const target = resolveApiLimitTarget(modelId);
  if (!target.tracked) return null;
  const b = getOrCreateLimitBucket(target);
  const tok = Math.max(0, Math.round(Number(tokensTotal) || 0));
  b.dayRequests = (Number(b.dayRequests) || 0) + 1;
  b.dayTokens = (Number(b.dayTokens) || 0) + tok;
  b.totalRequests = (Number(b.totalRequests) || 0) + 1;
  b.totalTokens = (Number(b.totalTokens) || 0) + tok;
  b.recentEvents.push({ t: Date.now(), tok });
  if (b.recentEvents.length > 200) b.recentEvents = b.recentEvents.slice(-200);
  const curRpm = b.recentEvents.length;
  const curTpm = b.recentEvents.reduce((acc, e) => acc + (Number(e.tok) || 0), 0);
  b.peakRpmToday = Math.max(Number(b.peakRpmToday) || 0, curRpm);
  b.peakTpmToday = Math.max(Number(b.peakTpmToday) || 0, curTpm);
  b.cooldownUntil = 0;
  b.cooldownReason = "";
  const hdrLimits = parseRateLimitHeaders(headers);
  if (hdrLimits) {
    b.serverLimits = hdrLimits;
    b.supportsServerLimits = true;
    b.lastNote = "";
  } else if (target.providerKind === "custom" && b.supportsServerLimits === null) {
    b.supportsServerLimits = false;
  }
  b.updatedAt = Date.now();
  saveApiLimitsStore();
  broadcastApiLimits(modelId);
  return buildApiLimitSnapshot(modelId);
}

function recordApiLimit429(modelId, rawMsg, headers = null) {
  const target = resolveApiLimitTarget(modelId);
  if (!target.tracked) return null;
  const b = getOrCreateLimitBucket(target);
  const s = String(rawMsg || "");
  const isPaidOnly = /limit:\s*0\b/i.test(s);
  const isRpd = /per_day|per day|rpd|requests_per_day/i.test(s);
  const isTpm = /token/i.test(s) && !isRpd;
  const delayMs = isPaidOnly ? 0 : parseRetryDelayMs(s, headers);
  if (isPaidOnly) {
    b.lastNote = "Бесплатный лимит = 0 (модель только на платном биллинге)";
  } else {
    b.cooldownUntil = Date.now() + delayMs;
    b.cooldownReason = isRpd ? "rpd" : (isTpm ? "tpm" : "rpm");
    if (isRpd && b.dayRequests > 0) {
      b.calibratedRpdLimit = b.dayRequests;
    }
    b.lastNote = isRpd ? "Дневной лимит исчерпан" : (isTpm ? "Лимит токенов в минуту" : "Лимит запросов в минуту");
  }
  const hdrLimits = parseRateLimitHeaders(headers);
  if (hdrLimits) {
    b.serverLimits = hdrLimits;
    b.supportsServerLimits = true;
  }
  b.updatedAt = Date.now();
  saveApiLimitsStore();
  broadcastApiLimits(modelId);
  return buildApiLimitSnapshot(modelId);
}

function recalcApiLimitsFromChats(modelId) {
  const target = resolveApiLimitTarget(modelId);
  if (!target.tracked) return { ok: false, message: "Для этой модели локальный трекер лимитов не требуется." };
  const b = getOrCreateLimitBucket(target);
  const saved = loadSavedAgentChats();
  const tabs = Array.isArray(saved.tabs) ? saved.tabs : [];
  const curDay = getDayKeyForTz(target.dayTz);

  const dayOfIso = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    if (target.dayTz === "America/Los_Angeles") {
      try {
        const parts = new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/Los_Angeles",
          year: "numeric", month: "2-digit", day: "2-digit"
        }).formatToParts(d);
        return `${parts.find((p) => p.type === "year")?.value}-${parts.find((p) => p.type === "month")?.value}-${parts.find((p) => p.type === "day")?.value}`;
      } catch (_) {}
    }
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  let exactToday = 0;
  let exactTotal = 0;
  let untaggedToday = 0;
  const wantNorm = target.modelId.toLowerCase();
  const wantRaw = target.rawModel.toLowerCase();

  for (const t of tabs) {
    const items = Array.isArray(t.displayItems) && t.displayItems.length
      ? t.displayItems.filter((x) => x && x.kind === "assistant")
      : (Array.isArray(t.logEntries) ? t.logEntries.filter((x) => x && x.role === "assistant") : []);
    for (const it of items) {
      const m = String(it.modelId || "").toLowerCase();
      const atDay = dayOfIso(it.at || t.updatedAt);
      if (m) {
        if (m === wantNorm || m === wantRaw || m.endsWith("/" + wantRaw)) {
          exactTotal += 1;
          if (atDay === curDay) exactToday += 1;
        }
      } else if (atDay === curDay) {
        untaggedToday += 1;
      }
    }
  }

  if (exactTotal > 0) {
    b.dayRequests = Math.max(b.dayRequests, exactToday);
    b.totalRequests = Math.max(b.totalRequests, exactTotal);
    b.lastNote = `Пересчитано по ${tabs.length} чатам: сегодня ${exactToday}, всего ${exactTotal}`;
  } else {
    b.lastNote = untaggedToday > 0
      ? `В ${tabs.length} чатах старые сообщения без метки модели (сегодня ${untaggedToday} ответов) — новые ответы считаются точно`
      : `В ${tabs.length} сохранённых чатах ответов этой модели за сегодня не найдено`;
  }
  b.updatedAt = Date.now();
  saveApiLimitsStore();
  const snapshot = buildApiLimitSnapshot(modelId);
  broadcastApiLimits(modelId);
  return { ok: true, message: b.lastNote, snapshot };
}

async function probeApiLimitsFromProvider(modelId) {
  const target = resolveApiLimitTarget(modelId);
  if (!target.tracked) return { ok: false, message: "Модель не использует отдельный API-ключ." };
  const b = getOrCreateLimitBucket(target);

  // 1. OpenRouter: официальный бесплатный эндпоинт /api/v1/auth/key возвращает точные лимиты и траты!
  if (target.providerType === "openrouter" && target.apiKey) {
    try {
      const r = await fetch("https://openrouter.ai/api/v1/auth/key", {
        headers: { Authorization: `Bearer ${target.apiKey}` },
        signal: AbortSignal.timeout(7000)
      });
      const j = await r.json().catch(() => null);
      const d = j && j.data;
      if (r.ok && d) {
        const limit = typeof d.limit === "number" ? d.limit : null;
        const usage = typeof d.usage === "number" ? d.usage : 0;
        const rem = typeof d.limit_remaining === "number" ? d.limit_remaining : (limit !== null ? Math.max(0, limit - usage) : null);
        b.supportsServerLimits = true;
        b.serverLimits = {
          kind: limit !== null ? "credits" : "balance",
          limit,
          used: usage,
          remaining: rem,
          unit: "$",
          resetText: d.is_free_tier ? "Free tier" : "OpenRouter",
          updatedAt: Date.now()
        };
        b.lastNote = limit !== null
          ? `OpenRouter: потрачено $${usage.toFixed(4)} из $${limit.toFixed(2)}`
          : `OpenRouter: потрачено $${usage.toFixed(4)} (без жёсткого лимита ключа)`;
        b.updatedAt = Date.now();
        saveApiLimitsStore();
        const snapshot = buildApiLimitSnapshot(modelId);
        broadcastApiLimits(modelId);
        return { ok: true, message: b.lastNote, snapshot, portalUrl: target.portalUrl };
      }
    } catch (_) {}
  }

  // 2. DeepSeek Direct: официальный бесплатный эндпоинт /user/balance
  if (target.providerType === "deepseek" && target.apiKey) {
    try {
      const r = await fetch("https://api.deepseek.com/user/balance", {
        headers: { Authorization: `Bearer ${target.apiKey}` },
        signal: AbortSignal.timeout(7000)
      });
      const j = await r.json().catch(() => null);
      const info = j && Array.isArray(j.balance_infos) && j.balance_infos[0];
      if (r.ok && info) {
        const bal = Number(info.total_balance || 0);
        const cur = info.currency || "USD";
        b.supportsServerLimits = true;
        b.serverLimits = {
          kind: "balance",
          limit: null,
          used: null,
          remaining: bal,
          unit: cur,
          resetText: "DeepSeek API",
          updatedAt: Date.now()
        };
        b.lastNote = `DeepSeek API: остаток ${bal.toFixed(2)} ${cur}`;
        b.updatedAt = Date.now();
        saveApiLimitsStore();
        const snapshot = buildApiLimitSnapshot(modelId);
        broadcastApiLimits(modelId);
        return { ok: true, message: b.lastNote, snapshot, portalUrl: target.portalUrl };
      }
    } catch (_) {}
  }

  // 3. Google AI Studio: проверяем доступность ключа и честно уведомляем про отсутствие API-эндпоинта остатка
  if (target.providerKind === "google") {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(target.rawModel)}`;
      const r = await fetch(url, {
        headers: { "X-goog-api-key": target.apiKey },
        signal: AbortSignal.timeout(6500)
      });
      b.supportsServerLimits = false;
      if (r.ok) {
        b.lastNote = "Ключ активен, но Google API не отдаёт точный остаток по ключу — посмотрите в кабинете Google";
      } else {
        b.lastNote = `Google API ответил HTTP ${r.status} — проверьте ключ или VPN`;
      }
    } catch (_) {
      b.lastNote = "Не удалось связаться с Google API (проверьте VPN)";
    }
    b.updatedAt = Date.now();
    saveApiLimitsStore();
    const snapshot = buildApiLimitSnapshot(modelId);
    broadcastApiLimits(modelId);
    return { ok: false, message: b.lastNote, snapshot, portalUrl: target.portalUrl };
  }

  // 4. Прочие OpenAI-совместимые сервисы: пробуем GET /models (0 ₽) и читаем заголовки x-ratelimit-*
  try {
    const baseModelsUrl = target.apiUrl.replace(/\/chat\/completions\/?$/i, "/models");
    const hdrs = target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {};
    const r = await fetch(baseModelsUrl, { headers: hdrs, signal: AbortSignal.timeout(6500) });
    const parsedHdr = parseRateLimitHeaders(r.headers);
    if (parsedHdr) {
      b.supportsServerLimits = true;
      b.serverLimits = parsedHdr;
      b.lastNote = "Получены точные лимиты из заголовков сервиса";
      b.updatedAt = Date.now();
      saveApiLimitsStore();
      const snapshot = buildApiLimitSnapshot(modelId);
      broadcastApiLimits(modelId);
      return { ok: true, message: b.lastNote, snapshot, portalUrl: target.portalUrl };
    }
    b.supportsServerLimits = false;
    b.lastNote = "Этот сервис не отдаёт остаток лимитов по API-ключу — используется локальный счётчик";
  } catch (_) {
    b.supportsServerLimits = false;
    b.lastNote = "Не удалось запросить лимиты у сервиса — используется локальный счётчик";
  }
  b.updatedAt = Date.now();
  saveApiLimitsStore();
  const snapshot = buildApiLimitSnapshot(modelId);
  broadcastApiLimits(modelId);
  return { ok: false, message: b.lastNote, snapshot, portalUrl: target.portalUrl };
}

// ==================== IPC: ПЕРЕВОД, КАРТИНКИ, СТРИМИНГ ИИ ====================
// ==================== V4.2: БУФЕР ОБМЕНА, ЖИВОЙ ПЕРЕВОД ЭКРАНА И РАСКЛАДКА ====================
let clipboardHistoryWin = null;
let clipboardWatcherTimer = null;
let clipboardWatcherActive = false;
let clipboardHistoryItems = [];
let clipboardHistoryLoaded = false;
let clipboardLastTextSig = "";
let clipboardLastImgSig = "";
let clipboardSaveTimer = null;
let clipboardWriteInFlight = false;
let clipboardWriteQueued = false;
let clipboardDirty = false;
let clipboardSourceHwnd = "";
let clipboardLastActivityAt = Date.now();
const CLIPBOARD_POLL_ACTIVE_MS = 1400;
const CLIPBOARD_POLL_IDLE_MS = 4500;
const CLIPBOARD_IDLE_AFTER_MS = 60 * 1000;
let liveTranslatorWin = null;

function getClipboardHistoryPath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "clipboard-history.json");
}

function getClipboardImagesDir() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "clipboard-images");
}

function getClipboardImageFullPath(fileName) {
  const clean = path.basename(String(fileName || "").trim());
  if (!clean || clean === "." || clean === "..") return "";
  return path.join(getClipboardImagesDir(), clean);
}

function deleteClipboardImageFilesAsync(entries) {
  const list = Array.isArray(entries) ? entries : [entries];
  for (const it of list) {
    if (!it || it.kind !== "image") continue;
    for (const f of [it.imageFile, it.thumbFile]) {
      const fp = getClipboardImageFullPath(f);
      if (fp) fs.promises.unlink(fp).catch(() => {});
    }
  }
}

function serializeClipboardItemsForDisk(list = clipboardHistoryItems) {
  return (Array.isArray(list) ? list : []).slice(0, 80).map((it) => {
    if (!it || it.kind !== "image") return it;
    if (it.imageFile) {
      return {
        id: it.id,
        kind: "image",
        sig: it.sig || "",
        imageFile: it.imageFile,
        thumbFile: it.thumbFile || "",
        width: it.width || 0,
        height: it.height || 0,
        pinned: Boolean(it.pinned),
        at: it.at || 0
      };
    }
    return it;
  });
}

function serializeClipboardItemsForUi(list = clipboardHistoryItems) {
  return (Array.isArray(list) ? list : []).map((it) => {
    if (!it || it.kind !== "image") return it;
    const thumbPath = getClipboardImageFullPath(it.thumbFile || it.imageFile);
    let thumbUrl = "";
    if (thumbPath) {
      try { thumbUrl = pathToFileURL(thumbPath).href; } catch (_) {}
    }
    return {
      id: it.id,
      kind: "image",
      sig: it.sig || "",
      width: it.width || 0,
      height: it.height || 0,
      pinned: Boolean(it.pinned),
      at: it.at || 0,
      imageFile: it.imageFile || "",
      thumbFile: it.thumbFile || "",
      thumbUrl: thumbUrl || it.thumb || it.dataUrl || ""
    };
  });
}

async function migrateLegacyClipboardImagesAsync() {
  const legacyItems = clipboardHistoryItems.filter((it) => it && it.kind === "image" && !it.imageFile && (it.dataUrl || it.thumb));
  if (!legacyItems.length) return;
  const dir = getClipboardImagesDir();
  try {
    await fs.promises.mkdir(dir, { recursive: true });
  } catch (_) {
    return;
  }
  let migrated = 0;
  for (const it of legacyItems) {
    if (!clipboardHistoryItems.includes(it)) continue;
    try {
      const safeId = String(it.id || `cb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`).replace(/[^a-zA-Z0-9_-]/g, "_");
      const srcUrl = it.dataUrl || it.thumb || "";
      let pngBuf = null;
      let thumbBuf = null;
      const ni = nativeImage.createFromDataURL(srcUrl);
      if (ni && !ni.isEmpty()) {
        pngBuf = ni.toPNG();
        const sz = ni.getSize();
        if (!it.width && sz && sz.width) it.width = sz.width;
        if (!it.height && sz && sz.height) it.height = sz.height;
        const thumbImg = sz && sz.width > 360 ? ni.resize({ width: 360, quality: "good" }) : ni;
        thumbBuf = thumbImg.toJPEG(70);
      } else {
        const m = String(srcUrl).match(/^data:image\/[^;]+;base64,(.+)$/i);
        if (m && m[1]) {
          pngBuf = Buffer.from(m[1], "base64");
          thumbBuf = pngBuf;
        }
      }
      if (!pngBuf || !pngBuf.length) continue;
      const imageFile = `${safeId}.png`;
      const thumbFile = `${safeId}_thumb.jpg`;
      const imgFull = path.join(dir, imageFile);
      const thumbFull = path.join(dir, thumbFile);
      await Promise.all([
        fs.promises.writeFile(imgFull, pngBuf),
        fs.promises.writeFile(thumbFull, thumbBuf && thumbBuf.length ? thumbBuf : pngBuf)
      ]);
      if (!clipboardHistoryItems.includes(it)) {
        fs.promises.unlink(imgFull).catch(() => {});
        fs.promises.unlink(thumbFull).catch(() => {});
        continue;
      }
      it.imageFile = imageFile;
      it.thumbFile = thumbFile;
      delete it.dataUrl;
      delete it.thumb;
      migrated += 1;
    } catch (_) {}
  }
  if (migrated > 0) {
    scheduleSaveClipboardHistory();
    broadcastClipboardHistory();
  }
}

function loadClipboardHistory() {
  if (clipboardHistoryLoaded) return clipboardHistoryItems;
  clipboardHistoryLoaded = true;
  try {
    const p = getClipboardHistoryPath();
    if (fs.existsSync(p)) {
      const arr = JSON.parse(fs.readFileSync(p, "utf8"));
      if (Array.isArray(arr)) clipboardHistoryItems = arr.slice(0, 80);
    }
  } catch (_) {}
  if (clipboardHistoryItems.some((it) => it && it.kind === "image" && !it.imageFile && (it.dataUrl || it.thumb))) {
    setImmediate(() => { migrateLegacyClipboardImagesAsync().catch(() => {}); });
  }
  return clipboardHistoryItems;
}

function flushClipboardHistoryAsync() {
  if (clipboardWriteInFlight) {
    clipboardWriteQueued = true;
    return;
  }
  if (!clipboardDirty && !clipboardWriteQueued) return;
  clipboardWriteInFlight = true;
  (async () => {
    while (clipboardDirty || clipboardWriteQueued) {
      clipboardDirty = false;
      clipboardWriteQueued = false;
      try {
        const p = getClipboardHistoryPath();
        const data = JSON.stringify(serializeClipboardItemsForDisk(clipboardHistoryItems));
        await fs.promises.mkdir(path.dirname(p), { recursive: true });
        const tmp = p + ".tmp";
        try {
          await fs.promises.writeFile(tmp, data, "utf8");
          await fs.promises.rename(tmp, p);
        } catch (_) {
          await fs.promises.writeFile(p, data, "utf8");
        }
      } catch (_) {}
    }
    clipboardWriteInFlight = false;
  })();
}

function flushClipboardHistorySync() {
  if (clipboardSaveTimer) {
    clearTimeout(clipboardSaveTimer);
    clipboardSaveTimer = null;
  }
  if (!clipboardDirty && !clipboardWriteQueued) return;
  clipboardDirty = false;
  clipboardWriteQueued = false;
  try {
    const p = getClipboardHistoryPath();
    const data = JSON.stringify(serializeClipboardItemsForDisk(clipboardHistoryItems));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + ".tmp";
    try {
      fs.writeFileSync(tmp, data, "utf8");
      fs.renameSync(tmp, p);
    } catch (_) {
      fs.writeFileSync(p, data, "utf8");
    }
  } catch (_) {}
}

function scheduleSaveClipboardHistory() {
  clipboardDirty = true;
  if (clipboardSaveTimer) clearTimeout(clipboardSaveTimer);
  clipboardSaveTimer = setTimeout(() => {
    clipboardSaveTimer = null;
    flushClipboardHistoryAsync();
  }, 1500);
}

function broadcastClipboardHistory() {
  if (clipboardHistoryWin && !clipboardHistoryWin.isDestroyed()) {
    try { clipboardHistoryWin.webContents.send("clipboard-history-updated", serializeClipboardItemsForUi()); } catch (_) {}
  }
}

function pushClipboardEntry(entry) {
  loadClipboardHistory();
  if (!entry) return;
  const beforeItems = clipboardHistoryItems.slice();
  if (entry.kind === "text") {
    const txt = String(entry.text || "");
    if (!txt.trim()) return;
    const idx = clipboardHistoryItems.findIndex((it) => it.kind === "text" && it.text === txt);
    if (idx >= 0) {
      const existing = clipboardHistoryItems.splice(idx, 1)[0];
      existing.at = Date.now();
      clipboardHistoryItems.unshift(existing);
    } else {
      clipboardHistoryItems.unshift({
        id: `cb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: "text",
        text: txt.slice(0, 12000),
        pinned: false,
        at: Date.now()
      });
    }
  } else if (entry.kind === "image" && (entry.imageFile || entry.dataUrl)) {
    const idx = clipboardHistoryItems.findIndex((it) => it.kind === "image" && it.sig === entry.sig);
    if (idx >= 0) {
      const existing = clipboardHistoryItems.splice(idx, 1)[0];
      existing.at = Date.now();
      clipboardHistoryItems.unshift(existing);
      if (entry.imageFile && entry.imageFile !== existing.imageFile) {
        deleteClipboardImageFilesAsync(entry);
      }
    } else {
      const item = {
        id: entry.id || `cb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: "image",
        sig: entry.sig,
        width: entry.width || 0,
        height: entry.height || 0,
        pinned: false,
        at: Date.now()
      };
      if (entry.imageFile) {
        item.imageFile = entry.imageFile;
        item.thumbFile = entry.thumbFile || "";
      } else if (entry.dataUrl) {
        item.dataUrl = entry.dataUrl;
        item.thumb = entry.thumb || entry.dataUrl;
      }
      clipboardHistoryItems.unshift(item);
    }
    // Ограничиваем число незакреплённых картинок до 12
    let imgCount = 0;
    clipboardHistoryItems = clipboardHistoryItems.filter((it) => {
      if (it.kind !== "image" || it.pinned) return true;
      imgCount++;
      return imgCount <= 12;
    });
  }
  // Общий лимит 80 записей (закреплённые сохраняем)
  const pinned = clipboardHistoryItems.filter((i) => i.pinned);
  const regular = clipboardHistoryItems.filter((i) => !i.pinned).slice(0, Math.max(20, 80 - pinned.length));
  clipboardHistoryItems = [...pinned, ...regular].sort((a, b) => (b.at || 0) - (a.at || 0));

  const keptIds = new Set(clipboardHistoryItems.map((x) => x.id));
  const evicted = beforeItems.filter((x) => x && x.kind === "image" && !keptIds.has(x.id));
  if (evicted.length) deleteClipboardImageFilesAsync(evicted);

  scheduleSaveClipboardHistory();
  broadcastClipboardHistory();
}

async function saveAndPushClipboardImageAsync({ sig, png, thumbJpg, width, height }) {
  try {
    loadClipboardHistory();
    const existingIdx = clipboardHistoryItems.findIndex((it) => it && it.kind === "image" && it.sig === sig);
    if (existingIdx >= 0) {
      const existing = clipboardHistoryItems.splice(existingIdx, 1)[0];
      existing.at = Date.now();
      clipboardHistoryItems.unshift(existing);
      scheduleSaveClipboardHistory();
      broadcastClipboardHistory();
      return;
    }
    const id = `cb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const imageFile = `${id}.png`;
    const thumbFile = `${id}_thumb.jpg`;
    const dir = getClipboardImagesDir();
    await fs.promises.mkdir(dir, { recursive: true });
    await Promise.all([
      fs.promises.writeFile(path.join(dir, imageFile), png),
      fs.promises.writeFile(path.join(dir, thumbFile), thumbJpg && thumbJpg.length ? thumbJpg : png)
    ]);
    pushClipboardEntry({ kind: "image", id, sig, imageFile, thumbFile, width, height });
  } catch (_) {}
}

function computeFastImageSig(img) {
  try {
    const sz = img.getSize();
    if (!sz || !sz.width || !sz.height) return "";
    // Миниатюра 16x16 (~1 КБ, <1 мс) вместо тяжёлого img.toPNG() каждую секунду!
    const tiny = img.resize({ width: 16, height: 16, quality: "good" });
    const bmp = tiny.toBitmap();
    if (!bmp || !bmp.length) return `${sz.width}x${sz.height}`;
    let h1 = 2166136261 >>> 0;
    for (let i = 0; i < bmp.length; i += 4) {
      h1 ^= bmp[i];
      h1 = Math.imul(h1, 16777619) >>> 0;
      h1 ^= bmp[i + 1];
      h1 = Math.imul(h1, 16777619) >>> 0;
      h1 ^= bmp[i + 2];
      h1 = Math.imul(h1, 16777619) >>> 0;
    }
    return `${sz.width}x${sz.height}_${h1.toString(16)}`;
  } catch (_) {
    return "";
  }
}

function pollClipboardOnce() {
  try {
    const fmts = clipboard.availableFormats();
    if (!Array.isArray(fmts) || !fmts.length) return false;
    const hasText = fmts.some((f) => /text\/plain/i.test(f));
    if (hasText) {
      const txt = clipboard.readText() || "";
      if (txt.trim() && txt !== clipboardLastTextSig) {
        clipboardLastTextSig = txt;
        clipboardLastActivityAt = Date.now();
        pushClipboardEntry({ kind: "text", text: txt });
        return true;
      }
    }
    const hasImg = fmts.some((f) => /^image\//i.test(f));
    if (!hasImg) return false;
    const img = clipboard.readImage();
    if (img && !img.isEmpty()) {
      const sig = computeFastImageSig(img);
      if (sig && sig !== clipboardLastImgSig) {
        clipboardLastImgSig = sig;
        clipboardLastActivityAt = Date.now();
        const sz = img.getSize();
        const png = img.toPNG();
        if (png && png.length > 0 && png.length <= 1600 * 1024) {
          const thumbImg = sz.width > 360 ? img.resize({ width: 360, quality: "good" }) : img;
          const thumbJpg = thumbImg.toJPEG(70);
          saveAndPushClipboardImageAsync({ sig, png, thumbJpg, width: sz.width, height: sz.height }).catch(() => {});
          return true;
        }
      }
    }
  } catch (_) {}
  return false;
}

function scheduleNextClipboardPoll(resetActive = false) {
  if (clipboardWatcherTimer) {
    clearTimeout(clipboardWatcherTimer);
    clipboardWatcherTimer = null;
  }
  if (!clipboardWatcherActive || isSystemSuspendedOrLocked) return;
  if (resetActive) clipboardLastActivityAt = Date.now();
  const idleFor = Date.now() - clipboardLastActivityAt;
  const delay = idleFor > CLIPBOARD_IDLE_AFTER_MS ? CLIPBOARD_POLL_IDLE_MS : CLIPBOARD_POLL_ACTIVE_MS;
  clipboardWatcherTimer = setTimeout(() => {
    clipboardWatcherTimer = null;
    if (!clipboardWatcherActive || isSystemSuspendedOrLocked) return;
    const changed = pollClipboardOnce();
    if (changed) clipboardLastActivityAt = Date.now();
    scheduleNextClipboardPoll(false);
  }, delay);
}

function startClipboardHistoryWatcher() {
  if (clipboardWatcherActive) return;
  clipboardWatcherActive = true;
  clipboardLastActivityAt = Date.now();
  loadClipboardHistory();
  try {
    clipboardLastTextSig = clipboard.readText() || "";
    const fmts = clipboard.availableFormats();
    if (Array.isArray(fmts) && fmts.some((f) => /^image\//i.test(f))) {
      const img = clipboard.readImage();
      if (img && !img.isEmpty()) clipboardLastImgSig = computeFastImageSig(img);
    }
  } catch (_) {}
  scheduleNextClipboardPoll(true);
}

function stopClipboardHistoryWatcher() {
  clipboardWatcherActive = false;
  if (clipboardWatcherTimer) {
    clearTimeout(clipboardWatcherTimer);
    clipboardWatcherTimer = null;
  }
}

function sendCtrlVToHwnd(targetHwnd = "") {
  return new Promise((resolve) => {
    const hwndNum = parseInt(String(targetHwnd || "").trim(), 10) || 0;
    const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class VektorPaste {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static void DoPaste(long hwnd) {
    if (hwnd > 0) { SetForegroundWindow(new IntPtr(hwnd)); System.Threading.Thread.Sleep(55); }
    keybd_event(0x11, 0, 0, UIntPtr.Zero);
    keybd_event(0x56, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(25);
    keybd_event(0x56, 0, 2, UIntPtr.Zero);
    keybd_event(0x11, 0, 2, UIntPtr.Zero);
  }
}
"@
[VektorPaste]::DoPaste(${hwndNum})
`;
    execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], { windowsHide: true, timeout: 5000 }, () => resolve());
  });
}

async function triggerFixKeyboardLayout() {
  const fg = await getForegroundWindowInfo();
  const prevClip = clipboard.readText() || "";
  const copyExe = getHelperPath("CopyTrigger.exe");
  if (fs.existsSync(copyExe)) {
    await new Promise((resolve) => {
      execFile(copyExe, { windowsHide: true }, () => setTimeout(resolve, 120));
    });
  }
  const copied = (clipboard.readText() || "").trim();
  const target = copied || prevClip.trim();
  if (!target) return;
  const converted = getV42Tools().convertKeyboardLayout(target);
  if (!converted || converted === target) return;
  clipboardLastTextSig = converted;
  clipboard.writeText(converted);
  await sendCtrlVToHwnd(fg && fg.hwnd ? fg.hwnd : "");
  try {
    if (Notification.isSupported()) {
      new Notification({
        title: "⌨️ Раскладка исправлена (0 ₽)",
        body: converted.slice(0, 100),
        icon: getAssetPath("icon.png"),
        silent: true
      }).show();
    }
  } catch (_) {}
}

async function openClipboardHistoryWindow() {
  loadClipboardHistory();
  pollClipboardOnce();
  if (clipboardWatcherActive) scheduleNextClipboardPoll(true);
  try {
    const fg = await getForegroundWindowInfo();
    clipboardSourceHwnd = (fg && fg.hwnd) || "";
  } catch (_) {
    clipboardSourceHwnd = "";
  }
  if (clipboardHistoryWin && !clipboardHistoryWin.isDestroyed()) {
    broadcastClipboardHistory();
    bringWindowAboveEverything(clipboardHistoryWin, true);
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  const w = 470, h = 580;
  const x = Math.max(wa.x + 12, Math.min(cursor.x - Math.round(w / 2), wa.x + wa.width - w - 12));
  const y = Math.max(wa.y + 12, Math.min(cursor.y - 80, wa.y + wa.height - h - 12));

  clipboardHistoryWin = new BrowserWindow({
    x, y, width: w, height: h,
    minWidth: 380, minHeight: 400,
    title: "История буфера обмена — Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  clipboardHistoryWin.setAlwaysOnTop(true, "screen-saver", 2);
  stripNativeWindowFrame(clipboardHistoryWin);
  clipboardHistoryWin.loadFile(path.join(__dirname, "ui", "clipboard-history.html"));
  clipboardHistoryWin.webContents.once("did-finish-load", () => {
    if (clipboardHistoryWin && !clipboardHistoryWin.isDestroyed()) {
      bringWindowAboveEverything(clipboardHistoryWin, true);
    }
  });
  clipboardHistoryWin.on("closed", () => { clipboardHistoryWin = null; });
}

let liveRegionWin = null;
let captureSourceHwnd = 0;
let liveTargetHwnd = 0;
let liveVisTimer = null;
let liveHiddenByAppSwitch = false;
let liveAiSessionSpentRub = 0;

function getNativeHwndInt(win) {
  try {
    if (!win || win.isDestroyed()) return 0;
    const buf = win.getNativeWindowHandle();
    if (!buf || buf.length < 4) return 0;
    return buf.length >= 8 ? Number(buf.readBigInt64LE(0)) : buf.readInt32LE(0);
  } catch (_) {
    return 0;
  }
}

function stopLiveVisWatcher() {
  if (liveVisTimer) {
    clearInterval(liveVisTimer);
    liveVisTimer = null;
  }
  liveHiddenByAppSwitch = false;
  liveTargetHwnd = 0;
}

let liveVisInFlight = false;

function startLiveVisWatcher() {
  if (liveVisTimer) clearInterval(liveVisTimer);
  liveHiddenByAppSwitch = false;
  liveVisInFlight = false;
  if (!liveTargetHwnd) return;
  liveVisTimer = setInterval(async () => {
    if (!liveTranslatorWin || liveTranslatorWin.isDestroyed() || !liveTargetHwnd) {
      stopLiveVisWatcher();
      return;
    }
    if (liveVisInFlight || !liveOcrReady) return;
    liveVisInFlight = true;
    try {
      const ownHwnd = getNativeHwndInt(liveTranslatorWin);
      const res = await sendLiveWorkerCmd(`VIS ${liveTargetHwnd} ${ownHwnd}\n`, 1200, false);
      if (!res || typeof res.vis !== "boolean") return;
      if (!res.vis && !liveHiddenByAppSwitch) {
        liveHiddenByAppSwitch = true;
        try { if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) liveTranslatorWin.hide(); } catch (_) {}
        try { if (liveRegionWin && !liveRegionWin.isDestroyed()) liveRegionWin.hide(); } catch (_) {}
      } else if (res.vis && liveHiddenByAppSwitch) {
        liveHiddenByAppSwitch = false;
        try { if (liveRegionWin && !liveRegionWin.isDestroyed()) liveRegionWin.showInactive(); } catch (_) {}
        try { if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) liveTranslatorWin.showInactive(); } catch (_) {}
      }
    } finally {
      liveVisInFlight = false;
    }
  }, 480);
}

function closeLiveRegionOutline() {
  if (liveRegionWin && !liveRegionWin.isDestroyed()) {
    try { liveRegionWin.close(); } catch (_) {}
  }
  liveRegionWin = null;
}

function showLiveRegionOutline(region) {
  if (!region || !region.width || !region.height) return;
  const pad = 3;
  const bx = Math.round(region.x) - pad;
  const by = Math.round(region.y) - pad;
  const bw = Math.max(16, Math.round(region.width) + pad * 2);
  const bh = Math.max(16, Math.round(region.height) + pad * 2);

  if (liveRegionWin && !liveRegionWin.isDestroyed()) {
    try {
      liveRegionWin.setBounds({ x: bx, y: by, width: bw, height: bh });
      liveRegionWin.showInactive();
    } catch (_) {}
    return;
  }

  liveRegionWin = new BrowserWindow({
    x: bx, y: by, width: bw, height: bh,
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false
  });
  liveRegionWin.setAlwaysOnTop(true, "screen-saver", 1);
  liveRegionWin.setIgnoreMouseEvents(true, { forward: true });
  stripNativeWindowFrame(liveRegionWin);
  const svgHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>*{margin:0;padding:0;box-sizing:border-box;}html,body{width:100%;height:100%;background:transparent;overflow:hidden;}svg{display:block;width:100%;height:100%;}</style></head><body><svg xmlns="http://www.w3.org/2000/svg"><rect x="1" y="1" width="calc(100% - 2px)" height="calc(100% - 2px)" rx="4" ry="4" fill="none" stroke="rgba(125,211,252,0.24)" stroke-width="1.2" stroke-dasharray="4 18"/></svg></body></html>`;
  liveRegionWin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(svgHtml));
  liveRegionWin.webContents.once("did-finish-load", () => {
    if (liveRegionWin && !liveRegionWin.isDestroyed()) {
      try { liveRegionWin.showInactive(); } catch (_) {}
    }
  });
  liveRegionWin.on("closed", () => { liveRegionWin = null; });
}

function openLiveTranslatorWindow(region) {
  if (!region || !region.width || !region.height) return;
  if (captureSourceHwnd > 0) liveTargetHwnd = captureSourceHwnd;
  showLiveRegionOutline(region);
  const initLimit = (typeof appConfig.liveTranslateAiLimitRub === "number" && isFinite(appConfig.liveTranslateAiLimitRub))
    ? Math.max(0, appConfig.liveTranslateAiLimitRub)
    : 5;
  fetchRouterBalance(false).catch(() => {});
  if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
    liveTranslatorWin.webContents.send("init-payload", {
      region,
      balance: routerBalanceCache.value,
      aiLimitRub: initLimit,
      aiSpentRub: liveAiSessionSpentRub
    });
    bringWindowAboveEverything(liveTranslatorWin, true);
    startLiveVisWatcher();
    return;
  }
  liveAiSessionSpentRub = 0;
  const disp = screen.getDisplayNearestPoint({ x: Math.round(region.x + region.width / 2), y: Math.round(region.y + region.height / 2) });
  const wa = disp.workArea;
  const w = Math.max(300, Math.min(480, Math.round(region.width + 24)));
  const h = 136;
  let x = Math.max(wa.x + 8, Math.min(Math.round(region.x), wa.x + wa.width - w - 8));
  // Ставим окно ВЫШЕ выделенной области (с запасом 16px), чтобы оно не наезжало на чат; вниз — только если сверху совсем нет места
  let y = Math.round(region.y - h - 16);
  if (y < wa.y + 8) {
    y = Math.min(wa.y + wa.height - h - 8, Math.round(region.y + region.height + 14));
  }

  liveTranslatorWin = new BrowserWindow({
    x, y, width: w, height: h,
    minWidth: 220, minHeight: 68,
    title: "Живой перевод экрана — Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  liveTranslatorWin.setAlwaysOnTop(true, "screen-saver", 2);
  stripNativeWindowFrame(liveTranslatorWin);
  liveTranslatorWin.loadFile(path.join(__dirname, "ui", "live-translator.html"));
  liveTranslatorWin.webContents.once("did-finish-load", () => {
    if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
      liveTranslatorWin.webContents.send("init-payload", {
        region,
        balance: routerBalanceCache.value,
        aiLimitRub: initLimit,
        aiSpentRub: liveAiSessionSpentRub
      });
      bringWindowAboveEverything(liveTranslatorWin, true);
      startLiveVisWatcher();
    }
  });
  liveTranslatorWin.on("closed", () => {
    liveTranslatorWin = null;
    stopLiveVisWatcher();
    closeLiveRegionOutline();
    stopLiveOcrWorker();
  });
}

let liveOcrProc = null;
let liveOcrReady = false;
let liveOcrBuf = "";
let liveOcrPending = null;

function stopLiveOcrWorker() {
  if (liveOcrPending) {
    try { liveOcrPending.resolve({ error: "Окно закрыто" }); } catch (_) {}
    liveOcrPending = null;
  }
  if (liveOcrProc) {
    try { liveOcrProc.stdin.write("QUIT\n"); } catch (_) {}
    try { liveOcrProc.kill(); } catch (_) {}
    liveOcrProc = null;
  }
  liveOcrReady = false;
  liveOcrBuf = "";
}

function ensureLiveOcrWorker() {
  if (liveOcrProc && !liveOcrProc.killed && liveOcrReady) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    stopLiveOcrWorker();
    const psPath = getHelperPath("live-ocr-worker.ps1");
    if (!fs.existsSync(psPath)) return resolve(false);
    try {
      const proc = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psPath], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"]
      });
      liveOcrProc = proc;
      liveOcrBuf = "";
      let settled = false;
      const readyTm = setTimeout(() => {
        if (!settled) { settled = true; resolve(false); }
      }, 6000);

      proc.stdout.on("data", (chunk) => {
        liveOcrBuf += chunk.toString("utf8");
        let idx;
        while ((idx = liveOcrBuf.indexOf("\n")) >= 0) {
          const line = liveOcrBuf.slice(0, idx).trim();
          liveOcrBuf = liveOcrBuf.slice(idx + 1);
          if (!line) continue;
          let obj = null;
          try { obj = JSON.parse(line); } catch (_) {}
          if (!obj) continue;
          if (obj.ready) {
            liveOcrReady = true;
            if (!settled) { settled = true; clearTimeout(readyTm); resolve(true); }
            continue;
          }
          if (liveOcrPending) {
            const p = liveOcrPending;
            liveOcrPending = null;
            clearTimeout(p.tm);
            p.resolve(obj);
          }
        }
      });
      proc.on("exit", () => {
        if (liveOcrProc === proc) {
          liveOcrProc = null;
          liveOcrReady = false;
        }
        if (!settled) { settled = true; clearTimeout(readyTm); resolve(false); }
        if (liveOcrPending) {
          const p = liveOcrPending;
          liveOcrPending = null;
          clearTimeout(p.tm);
          p.resolve({ error: "Воркер OCR перезапускается..." });
        }
      });
    } catch (_) {
      resolve(false);
    }
  });
}

let liveWorkerChain = Promise.resolve();

function sendLiveWorkerCmd(cmdLine, timeoutMs = 5000, restartOnTimeout = false) {
  const run = async () => {
    const ok = await ensureLiveOcrWorker();
    if (!ok || !liveOcrProc || liveOcrProc.killed) {
      return { error: "Не удалось запустить модуль OCR" };
    }
    return await new Promise((resolve) => {
      const tm = setTimeout(() => {
        if (liveOcrPending) {
          liveOcrPending = null;
          if (restartOnTimeout) stopLiveOcrWorker();
          resolve({ error: "Таймаут распознавания области" });
        }
      }, timeoutMs);
      liveOcrPending = { resolve, tm };
      try {
        liveOcrProc.stdin.write(cmdLine);
      } catch (_) {
        clearTimeout(tm);
        liveOcrPending = null;
        if (restartOnTimeout) stopLiveOcrWorker();
        resolve({ error: "Сбой канала OCR" });
      }
    });
  };
  const next = liveWorkerChain.then(run, run);
  liveWorkerChain = next.catch(() => {});
  return next;
}

function queryLiveOcrWorker(physRect, force = false, ocrLang = "en") {
  const safeLang = ["en", "ru", "auto", "de", "uk"].includes(String(ocrLang || "").toLowerCase())
    ? String(ocrLang).toLowerCase()
    : "en";
  const cmd = `${Math.round(physRect.x)} ${Math.round(physRect.y)} ${Math.max(8, Math.round(physRect.width))} ${Math.max(8, Math.round(physRect.height))} ${force ? 1 : 0} ${safeLang}\n`;
  return sendLiveWorkerCmd(cmd, 6000, true);
}

async function translateTextFreeSimple(rawText, provider = "google", targetLang = "ru") {
  const raw = String(rawText || "").trim();
  if (!raw) return { ok: false, error: "Пустой текст" };
  const tl = ["ru", "en", "uk", "de"].includes(targetLang) ? targetLang : "ru";
  const uaHeaders = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"
  };

  const doPost = async (url, body) => {
    const fetchFn = (typeof net !== "undefined" && net && typeof net.fetch === "function") ? net.fetch.bind(net) : fetch;
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 7500);
    try {
      const r = await fetchFn(url, { method: "POST", headers: uaHeaders, body, signal: ctrl.signal });
      clearTimeout(tm);
      if (!r.ok) return null;
      return await r.text();
    } catch (_) {
      clearTimeout(tm);
      // Повтор через встроенный Node fetch если net.fetch не сработал
      if (fetchFn !== fetch) {
        try {
          const ctrl2 = new AbortController();
          const tm2 = setTimeout(() => ctrl2.abort(), 7000);
          const r2 = await fetch(url, { method: "POST", headers: uaHeaders, body, signal: ctrl2.signal });
          clearTimeout(tm2);
          if (r2.ok) return await r2.text();
        } catch (_2) {}
      }
      return null;
    }
  };

  const tryGoogleGtx = async () => {
    const txt = await doPost(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${tl}&dt=t`,
      "q=" + encodeURIComponent(raw.slice(0, 4000))
    );
    if (!txt) return null;
    try {
      const j = JSON.parse(txt);
      if (Array.isArray(j) && Array.isArray(j[0])) {
        const tr = j[0].map((s) => (Array.isArray(s) ? s[0] : "")).join("").trim();
        if (tr) return { ok: true, translation: tr, provider: "google" };
      }
    } catch (_) {}
    return null;
  };

  const tryGoogleC5 = async () => {
    const txt = await doPost(
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${tl}`,
      "q=" + encodeURIComponent(raw.slice(0, 4000))
    );
    if (!txt) return null;
    try {
      const j = JSON.parse(txt);
      if (Array.isArray(j) && j.length) {
        const tr = Array.isArray(j[0])
          ? j.map((row) => (Array.isArray(row) ? row[0] : String(row || ""))).join("").trim()
          : j.join("").trim();
        if (tr) return { ok: true, translation: tr, provider: "google" };
      }
    } catch (_) {}
    return null;
  };

  const tryYandex = async () => {
    const txt = await doPost(
      `https://translate.yandex.net/api/v1/tr.json/translate?srv=browser_video_translation&lang=${tl}`,
      "text=" + encodeURIComponent(raw.slice(0, 4000))
    );
    if (!txt) return null;
    try {
      const j = JSON.parse(txt);
      if (j && Array.isArray(j.text) && j.text.length) {
        const tr = j.text.join("\n").trim();
        if (tr) return { ok: true, translation: tr, provider: "yandex" };
      }
    } catch (_) {}
    return null;
  };

  const order = provider === "yandex"
    ? [tryYandex, tryGoogleGtx, tryGoogleC5]
    : [tryGoogleGtx, tryGoogleC5, tryYandex];

  for (const fn of order) {
    const res = await fn();
    if (res && res.ok) return res;
  }
  return { ok: false, error: "Переводчик временно недоступен (проверьте интернет)" };
}

function setupIpc() {
  ipcMain.handle("tray-menu-get-state", () => buildTrayMenuState());
  ipcMain.on("tray-menu-close", () => hideCustomTrayMenu());
  ipcMain.on("tray-menu-action", (_ev, { action } = {}) => executeTrayMenuAction(action));
  ipcMain.on("tray-menu-resize", (_ev, { height, seq } = {}) => {
    if (!trayMenuWin || trayMenuWin.isDestroyed()) return;
    const h = Math.round(Number(height) || 0);
    if (!isFinite(h) || h < 120 || h > 1200) return;
    trayMenuExactHeight = h;

    if (trayMenuPendingReveal && (!seq || trayMenuPendingReveal.seq === seq) && !trayMenuPendingReveal.done) {
      const pending = trayMenuPendingReveal;
      pending.done = true;
      trayMenuPendingReveal = null;
      if (trayMenuShowTimer) {
        clearTimeout(trayMenuShowTimer);
        trayMenuShowTimer = null;
      }
      const waitMore = Math.max(0, 36 - (Date.now() - pending.startedAt));
      if (waitMore > 0) {
        trayMenuShowTimer = setTimeout(() => {
          trayMenuShowTimer = null;
          revealCustomTrayMenuNow(trayMenuWin, pending.anchorPt, h);
        }, waitMore);
      } else {
        revealCustomTrayMenuNow(trayMenuWin, pending.anchorPt, h);
      }
      return;
    }

    if (trayMenuWin.isVisible()) {
      positionTrayMenuBounds(trayMenuWin, trayMenuLastAnchor, 306, h);
    }
  });

  // Плавающий мини-док: позиция, перетаскивание, вертикальный прилипающий режим у правого края
  let dockAnchorRect = null; // { x, y, w, h, dockedRight }

  function getDockAnchorState() {
    const disp = (dockWin && !dockWin.isDestroyed())
      ? screen.getDisplayMatching(dockWin.getBounds())
      : screen.getPrimaryDisplay();
    const wa = disp.workArea;
    const b = (dockWin && !dockWin.isDestroyed()) ? dockWin.getBounds() : { x: wa.x + 10, y: wa.y + wa.height - 48, width: 148, height: 40 };
    const saved = (appConfig.dockPosition && typeof appConfig.dockPosition === "object") ? appConfig.dockPosition : null;
    const dockedRight = Boolean(dockAnchorRect ? dockAnchorRect.dockedRight : (saved && saved.dockedRight));
    const ref = dockAnchorRect || { x: b.x, y: b.y, w: b.width, h: b.height, dockedRight };
    const centerX = ref.x + ref.w / 2;
    const centerY = ref.y + ref.h / 2;
    return {
      x: ref.x,
      y: ref.y,
      dockedRight,
      nearTop: centerY < wa.y + wa.height * 0.48,
      nearRight: dockedRight || centerX > wa.x + wa.width * 0.56,
      workArea: wa
    };
  }

  ipcMain.handle("dock-get-layout", () => getDockAnchorState());

  ipcMain.handle("dock-drag-move", (_ev, { offsetX, offsetY, pillW, pillH, verticalW, verticalH, wasDockedRight } = {}) => {
    if (!dockWin || dockWin.isDestroyed()) return null;
    // Берём реальные системные координаты курсора (устойчиво при любом DPI и при смене размера окна)
    const pt = screen.getCursorScreenPoint();
    const wa = screen.getDisplayNearestPoint(pt).workArea;
    const pw = Math.max(40, Math.round(Number(pillW) || 152));
    const ph = Math.max(36, Math.round(Number(pillH) || 40));
    const vw = Math.max(38, Math.round(Number(verticalW) || 44));
    const vh = Math.max(80, Math.round(Number(verticalH) || 150));

    // Единая метрика расстояния курсора от правого края с широким гистерезисом (42px вход / 115px выход) — полностью исключает дёрганье!
    const distFromRight = (wa.x + wa.width) - pt.x;
    let dockedRight = Boolean(wasDockedRight);
    if (!dockedRight && distFromRight <= 42) {
      dockedRight = true;
    } else if (dockedRight && distFromRight >= 115) {
      dockedRight = false;
    }

    const targetW = dockedRight ? vw : pw;
    const targetH = dockedRight ? vh : ph;
    const clampedX = dockedRight
      ? (wa.x + wa.width - targetW - 6)
      : Math.max(wa.x + 6, Math.min(Math.round(pt.x - Math.min(pw - 12, Math.max(8, Number(offsetX) || pw / 2))), wa.x + wa.width - targetW - 6));
    const clampedY = dockedRight
      ? Math.max(wa.y + 6, Math.min(Math.round(pt.y - targetH / 2), wa.y + wa.height - targetH - 6))
      : Math.max(wa.y + 6, Math.min(Math.round(pt.y - Math.min(ph - 8, Math.max(6, Number(offsetY) || ph / 2))), wa.y + wa.height - targetH - 6));

    dockAnchorRect = { x: clampedX, y: clampedY, w: targetW, h: targetH, dockedRight };
    try {
      const cur = dockWin.getBounds();
      if (cur.x !== clampedX || cur.y !== clampedY || cur.width !== targetW || cur.height !== targetH) {
        dockWin.setBounds({ x: clampedX, y: clampedY, width: targetW, height: targetH });
      }
    } catch (_) {}

    return {
      x: clampedX,
      y: clampedY,
      dockedRight,
      nearTop: (clampedY + targetH / 2) < wa.y + wa.height * 0.48,
      nearRight: dockedRight || (clampedX + targetW / 2) > wa.x + wa.width * 0.56
    };
  });

  ipcMain.handle("dock-drag-end", (_ev, pos = {}) => {
    if (!dockWin || dockWin.isDestroyed()) return { ok: false };
    const b = dockWin.getBounds();
    const dockedRight = Boolean(pos.dockedRight);
    dockAnchorRect = { x: b.x, y: b.y, w: b.width, h: b.height, dockedRight };
    appConfig.dockPosition = { x: b.x, y: b.y, dockedRight };
    saveConfig();
    return { ok: true, position: appConfig.dockPosition };
  });

  ipcMain.handle("dock-set-layout", (_ev, { expanded, width, height, pillW, pillH } = {}) => {
    if (!dockWin || dockWin.isDestroyed()) return null;
    const cur = dockWin.getBounds();
    const wa = screen.getDisplayMatching(cur).workArea;
    const saved = (appConfig.dockPosition && typeof appConfig.dockPosition === "object") ? appConfig.dockPosition : null;
    const dockedRight = Boolean(dockAnchorRect ? dockAnchorRect.dockedRight : (saved && saved.dockedRight));

    if (!dockAnchorRect) {
      dockAnchorRect = {
        x: saved && typeof saved.x === "number" ? saved.x : cur.x,
        y: saved && typeof saved.y === "number" ? saved.y : cur.y,
        w: Math.max(40, Math.round(Number(pillW) || cur.width)),
        h: Math.max(36, Math.round(Number(pillH) || cur.height)),
        dockedRight
      };
    }

    const w = Math.min(wa.width - 16, Math.max(40, Math.round(Number(width) || 148)));
    const h = Math.min(wa.height - 16, Math.max(36, Math.round(Number(height) || 40)));

    const nearTop = (dockAnchorRect.y + dockAnchorRect.h / 2) < wa.y + wa.height * 0.48;
    const nearRight = dockedRight || (dockAnchorRect.x + dockAnchorRect.w / 2) > wa.x + wa.width * 0.56;

    let nx;
    let ny;
    if (!expanded) {
      dockAnchorRect.w = w;
      dockAnchorRect.h = h;
      nx = dockedRight
        ? (wa.x + wa.width - w - 6)
        : Math.max(wa.x + 6, Math.min(dockAnchorRect.x, wa.x + wa.width - w - 6));
      ny = Math.max(wa.y + 6, Math.min(dockAnchorRect.y, wa.y + wa.height - h - 6));
      dockAnchorRect.x = nx;
      dockAnchorRect.y = ny;
    } else if (dockedRight) {
      nx = wa.x + wa.width - w - 6;
      const desiredY = nearTop
        ? dockAnchorRect.y
        : (dockAnchorRect.y + dockAnchorRect.h - h);
      ny = Math.max(wa.y + 6, Math.min(desiredY, wa.y + wa.height - h - 6));
    } else {
      const desiredX = nearRight
        ? (dockAnchorRect.x + dockAnchorRect.w - w)
        : dockAnchorRect.x;
      const desiredY = nearTop
        ? dockAnchorRect.y
        : (dockAnchorRect.y + dockAnchorRect.h - h);
      nx = Math.max(wa.x + 6, Math.min(desiredX, wa.x + wa.width - w - 6));
      ny = Math.max(wa.y + 6, Math.min(desiredY, wa.y + wa.height - h - 6));
    }

    try {
      if (cur.x !== nx || cur.y !== ny || cur.width !== w || cur.height !== h) {
        dockWin.setBounds({ x: Math.round(nx), y: Math.round(ny), width: w, height: h });
      }
    } catch (_) {}

    return { x: Math.round(nx), y: Math.round(ny), dockedRight, nearTop, nearRight };
  });
  ipcMain.handle("get-router-balance", async (_ev, { force }) => fetchRouterBalance(Boolean(force)));
  ipcMain.handle("spellcheck-text", async (_ev, { text } = {}) => {
    const res = await runSpellCheckScript(text);
    if (res && res.ok && String(text || "").trim()) recordZeroRubSaving("spell");
    return res;
  });
  ipcMain.handle("spellcheck-polish-ai", async (_ev, { text } = {}) => polishTextWithAi(text));
  ipcMain.on("open-text-rewrite", (_ev, payload = {}) => openTextRewriteWindow(payload));
  ipcMain.handle("rewrite-text-ai", async (_ev, { text, style } = {}) => rewriteTextWithAi(text, style));
  ipcMain.handle("paste-text-to-window", async (_ev, { text, hwnd, method, keepVisible } = {}) => {
    const clean = String(text || "");
    if (!clean) return { ok: false };
    clipboard.writeText(clean);
    // Сначала прячем окно F9 (если не запрошен предпросмотр с авто-Enter в игре)
    if (!keepVisible && pttWin && !pttWin.isDestroyed() && pttWin.isVisible()) {
      try { pttWin.hide(); } catch (_) {}
      await new Promise((r) => setTimeout(r, 45));
    }
    const exe = getHelperPath("ForegroundHelper.exe");
    const targetH = String(hwnd || "0");
    if (fs.existsSync(exe)) {
      const useType = method === "type";
      const helperArgs = useType
        ? ["--type", targetH, Buffer.from(clean, "utf8").toString("base64")]
        : ["--paste", targetH];
      const timeoutMs = useType ? Math.max(4000, Math.min(25000, clean.length * 25 + 2000)) : 2500;
      await new Promise((resolve) => {
        execFile(exe, helperArgs, { windowsHide: true, timeout: timeoutMs }, () => resolve());
      });
      return { ok: true, pasted: true, method: useType ? "type" : "paste" };
    }
    return { ok: true, pasted: false };
  });
  ipcMain.handle("ptt-game-autosend-wait", async (_ev, { hwnd, delayMs = 3000 } = {}) => {
    stopPttEscWatcher();
    stopPttSendWatcher();
    const exe = getHelperPath("ForegroundHelper.exe");
    if (!fs.existsSync(exe)) return { ok: false, result: "NO_HELPER" };
    const targetH = String(hwnd || "0");
    const safeDelay = Math.max(500, Math.min(15000, Number(delayMs) || 3000));
    return await new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        resolve({ ok: true, result });
      };
      try {
        const child = spawn(exe, ["--watch-send", targetH, String(safeDelay)], { windowsHide: true });
        pttSendWatchProc = child;
        let out = "";
        child.stdout.on("data", (buf) => { out += buf.toString("utf8"); });
        child.on("close", () => {
          if (pttSendWatchProc === child) pttSendWatchProc = null;
          const t = out.trim();
          if (t.includes("ESC")) return done("ESC");
          if (t.includes("ENTER")) return done("ENTER");
          if (t.includes("BLUR")) return done("BLUR");
          if (t.includes("SENT")) return done("SENT");
          done("CANCELLED");
        });
        child.on("error", () => {
          if (pttSendWatchProc === child) pttSendWatchProc = null;
          done("CANCELLED");
        });
      } catch (_) {
        done("CANCELLED");
      }
    });
  });
  ipcMain.handle("ptt-game-autosend-cancel", async () => {
    stopPttSendWatcher();
    return { ok: true };
  });
  ipcMain.handle("ptt-game-autosend-now", async (_ev, { hwnd } = {}) => {
    stopPttEscWatcher();
    stopPttSendWatcher();
    const exe = getHelperPath("ForegroundHelper.exe");
    if (!fs.existsSync(exe)) return { ok: false };
    const targetH = String(hwnd || "0");
    await new Promise((resolve) => {
      execFile(exe, ["--enter", targetH], { windowsHide: true, timeout: 2500 }, () => resolve());
    });
    return { ok: true, result: "SENT" };
  });
  ipcMain.handle("ptt-send-to-agent", async (_ev, { text } = {}) => {
    const clean = String(text || "").trim();
    if (!clean) return { ok: false };
    const win = openAgentWindow(false, { keepCurrentTab: true });
    if (!win || win.isDestroyed()) return { ok: false };
    const sendNow = () => {
      if (win && !win.isDestroyed()) {
        try { bringWindowAboveEverything(win, !cardMeta.get(win.id)?.isFullscreen); } catch (_) {}
        win.webContents.send("agent-new-chat-insert", { text: clean, autoSend: true });
      }
    };
    const meta = cardMeta.get(win.id);
    if (meta && meta.loaded) sendNow();
    else win.webContents.once("did-finish-load", () => setTimeout(sendNow, 100));
    return { ok: true };
  });
  ipcMain.handle("savings-stats-get", () => getSavingsSnapshot());
  ipcMain.on("pomodoro-notify", (_ev, { title, body } = {}) => {
    try {
      if (Notification.isSupported()) {
        new Notification({
          title: String(title || "⏱ Vektor AI — Помодоро"),
          body: String(body || "Сессия завершена!"),
          icon: getAssetPath("icon.png")
        }).show();
      }
    } catch (_) {}
  });
  ipcMain.handle("backup-export-zip", async (ev, { includeKeys = false } = {}) => {
    try {
      const parentWin = BrowserWindow.fromWebContents(ev.sender) || undefined;
      const d = new Date();
      const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const res = await dialog.showSaveDialog(parentWin, {
        title: "Экспорт резервной копии Vektor AI (ZIP)",
        defaultPath: path.join(app.getPath("desktop"), `VektorAI-Backup-${stamp}.zip`),
        filters: [{ name: "ZIP-архив (*.zip)", extensions: ["zip"] }]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };

      const userDir = app.getPath("userData");
      const cfgCopy = JSON.parse(JSON.stringify(appConfig));
      if (!includeKeys) {
        cfgCopy.deepseekApiKey = "";
        cfgCopy.geminiApiKey = "";
        cfgCopy.savedKeyBackups = [];
        if (Array.isArray(cfgCopy.customProviders)) {
          cfgCopy.customProviders = cfgCopy.customProviders.map((cp) => ({ ...cp, apiKey: "" }));
        }
      }
      const files = [
        { name: "meta.json", data: JSON.stringify({ app: "Vektor AI", version: app.getVersion(), exportedAt: new Date().toISOString(), includesKeys: Boolean(includeKeys) }, null, 2) },
        { name: "config.json", data: JSON.stringify(cfgCopy, null, 2) }
      ];
      for (const fname of ["agent-chats.json", "balance-history.json", "api-limits.json"]) {
        const fp = path.join(userDir, fname);
        if (fs.existsSync(fp)) {
          files.push({ name: fname, data: fs.readFileSync(fp) });
        }
      }
      const zipBuf = buildMinimalZipBuffer(files);
      fs.writeFileSync(res.filePath, zipBuf);
      return { ok: true, filePath: res.filePath, filesCount: files.length, includesKeys: Boolean(includeKeys) };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка экспорта ZIP" };
    }
  });
  ipcMain.handle("backup-import-zip", async (ev) => {
    try {
      const parentWin = BrowserWindow.fromWebContents(ev.sender) || undefined;
      const res = await dialog.showOpenDialog(parentWin, {
        title: "Восстановление резервной копии Vektor AI (ZIP)",
        filters: [{ name: "ZIP-архив (*.zip)", extensions: ["zip"] }],
        properties: ["openFile"]
      });
      if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
      const zipPath = res.filePaths[0];
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vektor-restore-"));
      try {
        const escPs = (s) => String(s || "").replace(/'/g, "''");
        await new Promise((resolve, reject) => {
          execFile(
            "powershell.exe",
            ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${escPs(zipPath)}', '${escPs(tmpDir)}')`],
            { windowsHide: true, timeout: 15000 },
            (err) => err ? reject(err) : resolve()
          );
        });
        const cfgFile = path.join(tmpDir, "config.json");
        if (!fs.existsSync(cfgFile)) {
          return { ok: false, error: "В архиве не найден config.json — это не резервная копия Vektor AI" };
        }
        const importedCfg = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
        const restoredItems = [];
        if (importedCfg && typeof importedCfg === "object") {
          const keepDeepseek = appConfig.deepseekApiKey;
          const keepGemini = appConfig.geminiApiKey;
          const keepBackups = appConfig.savedKeyBackups;
          const nextCfg = {
            ...appConfig,
            ...importedCfg,
            ambient: { ...appConfig.ambient, ...(importedCfg.ambient || {}) },
            hotkeys: { ...DEFAULT_HOTKEYS, ...(importedCfg.hotkeys || {}) }
          };
          if (!String(importedCfg.deepseekApiKey || "").trim()) nextCfg.deepseekApiKey = keepDeepseek;
          if (!String(importedCfg.geminiApiKey || "").trim()) nextCfg.geminiApiKey = keepGemini;
          if (!Array.isArray(importedCfg.savedKeyBackups) || !importedCfg.savedKeyBackups.length) nextCfg.savedKeyBackups = keepBackups;
          appConfig = nextCfg;
          saveConfigSync();
          restoredItems.push("настройки");
        }
        const userDir = app.getPath("userData");
        for (const [fname, label] of [["agent-chats.json", "чаты"], ["balance-history.json", "история баланса"], ["api-limits.json", "лимиты API"]]) {
          const srcF = path.join(tmpDir, fname);
          if (fs.existsSync(srcF)) {
            JSON.parse(fs.readFileSync(srcF, "utf8"));
            fs.copyFileSync(srcF, path.join(userDir, fname));
            restoredItems.push(label);
          }
        }
        apiLimitsStoreCache = null;
        registerAllGlobalShortcuts();
        broadcastToAllWindows("config-updated", {
          agentModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
          previousAgentModel: appConfig.previousAgentModel || "",
          hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
          hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
          googleModels: getEnabledGoogleModelsForUi(),
          pcAgentEnabled: appConfig.pcAgentEnabled !== false,
          agentPermissionMode: appConfig.agentPermissionMode === "turbo" ? "turbo" : "standard",
          isAdmin: isAppRunningAsAdmin,
          agentProEnabled: Boolean(appConfig.agentProEnabled),
          agentProDisclaimerAccepted: Boolean(appConfig.agentProDisclaimerAccepted),
          agentProConfig: getAgentProConfigNormalized(),
          agentProStats: appConfig.agentProStats || { runs: 0, totalRub: 0, lastCosts: [] },
          localScriptsEnabled: appConfig.localScriptsEnabled !== false,
          autoOpenCreatedFiles: Boolean(appConfig.autoOpenCreatedFiles),
          f8StartFullscreen: Boolean(appConfig.f8StartFullscreen),
          showPomodoroNotes: appConfig.showPomodoroNotes !== false,
      dockOpacity: typeof appConfig.dockOpacity === "number" ? appConfig.dockOpacity : 0.64,
          quickNotes: appConfig.quickNotes || "",
          spellCheckEnabled: Boolean(appConfig.spellCheckEnabled),
          spellCheckAuto: Boolean(appConfig.spellCheckAuto),
          theme: appConfig.theme || "aurora",
        squareFrames: Boolean(appConfig.squareFrames),
          favoriteModels: getFavoriteModelsList(),
          customProviders: (appConfig.customProviders || []).map((c) => ({ id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl }))
        });
        broadcastToAllWindows("savings-updated", getSavingsSnapshot());
        updateTrayMenu();
        return { ok: true, restored: restoredItems };
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      }
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось восстановить архив" };
    }
  });
  ipcMain.handle("api-limits-get", (_ev, { modelId } = {}) => buildApiLimitSnapshot(modelId));
  ipcMain.handle("api-limits-recalc", (_ev, { modelId } = {}) => recalcApiLimitsFromChats(modelId));
  ipcMain.handle("api-limits-probe-provider", async (_ev, { modelId } = {}) => probeApiLimitsFromProvider(modelId));
  ipcMain.handle("api-limits-set-ui", (_ev, patch = {}) => {
    if (typeof patch.noticeSeen === "boolean") appConfig.apiLimitsNoticeSeen = patch.noticeSeen;
    if (typeof patch.minimized === "boolean") appConfig.apiLimitsMinimized = patch.minimized;
    saveConfig();
    if (patch.modelId) {
      const snap = buildApiLimitSnapshot(patch.modelId);
      broadcastApiLimits(patch.modelId);
      return snap;
    }
    return { ok: true, noticeSeen: Boolean(appConfig.apiLimitsNoticeSeen), minimized: Boolean(appConfig.apiLimitsMinimized) };
  });
  ipcMain.handle("api-limits-set-custom", (_ev, { modelId, rpd, rpm, tpm } = {}) => {
    const target = resolveApiLimitTarget(modelId);
    if (!target.tracked) return { ok: false };
    const b = getOrCreateLimitBucket(target);
    const parsePos = (v) => {
      if (v === null || v === undefined || String(v).trim() === "") return null;
      const s = String(v).trim().toLowerCase().replace(/\s+/g, "").replace(",", ".");
      const m = s.match(/^(\d+(?:\.\d+)?)([km])?$/);
      if (!m) return null;
      let n = Number(m[1]);
      if (m[2] === "k") n *= 1000;
      else if (m[2] === "m") n *= 1000000;
      return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
    };
    b.customRpdLimit = parsePos(rpd);
    b.customRpmLimit = parsePos(rpm);
    b.customTpmLimit = parsePos(tpm);
    b.lastNote = (b.customRpdLimit || b.customRpmLimit || b.customTpmLimit)
      ? "Лимиты заданы вручную (можно сбросить, очистив поля)."
      : "";
    b.updatedAt = Date.now();
    saveApiLimitsStore();
    const snapshot = buildApiLimitSnapshot(modelId);
    broadcastApiLimits(modelId);
    return { ok: true, snapshot };
  });
  ipcMain.handle("get-config", () => {
    try { pruneLocalOllamaProviders([], { ollamaRunning: false }); } catch (_) {}
    syncInstalledOllamaCustomProviders(false).catch(() => {});
    return {
      ...appConfig,
      screenshotSaveDir: getScreenshotSaveDir(),
      f2Config: getF2ConfigNormalized(),
      agentProConfig: getAgentProConfigNormalized(),
      effectiveCaps: getEffectiveFeatureCaps()
    };
  });
  ipcMain.handle("save-config", (_ev, patch) => {
    if (patch && typeof patch === "object") {
      if (typeof patch.agentModel === "string") {
        const nextM = patch.agentModel.trim();
        if (nextM && appConfig.agentModel && appConfig.agentModel !== nextM) {
          appConfig.previousAgentModel = appConfig.agentModel;
        }
        appConfig.agentModel = nextM || DEFAULT_GEMINI_MODEL;
      }
      if (typeof patch.previousAgentModel === "string") appConfig.previousAgentModel = patch.previousAgentModel.trim();
      if (typeof patch.geminiApiKey === "string") appConfig.geminiApiKey = patch.geminiApiKey.trim();
      if (typeof patch.deepseekApiKey === "string") {
        appConfig.deepseekApiKey = patch.deepseekApiKey.trim();
        routerBalanceCache = { value: null, updatedAt: 0 };
      }
      if (typeof patch.onboardingSeen === "boolean") appConfig.onboardingSeen = patch.onboardingSeen;
      if (typeof patch.showOnboardingOnStart === "boolean") appConfig.showOnboardingOnStart = patch.showOnboardingOnStart;
      if (typeof patch.pcAgentEnabled === "boolean") appConfig.pcAgentEnabled = patch.pcAgentEnabled;
      if (typeof patch.agentProEnabled === "boolean") appConfig.agentProEnabled = patch.agentProEnabled;
      if (typeof patch.agentPermissionMode === "string" && ["standard", "turbo"].includes(patch.agentPermissionMode)) {
        appConfig.agentPermissionMode = patch.agentPermissionMode;
      }
      if (patch.userProfile && typeof patch.userProfile === "object") {
        const curP = (appConfig.userProfile && typeof appConfig.userProfile === "object") ? appConfig.userProfile : {};
        const p = patch.userProfile;
        appConfig.userProfile = {
          enabled: typeof p.enabled === "boolean" ? p.enabled : (curP.enabled !== false),
          name: typeof p.name === "string" ? p.name.trim().slice(0, 80) : (curP.name || ""),
          city: typeof p.city === "string" ? p.city.trim().slice(0, 100) : (curP.city || ""),
          role: typeof p.role === "string" ? p.role.trim().slice(0, 180) : (curP.role || ""),
          style: typeof p.style === "string" ? p.style.trim().slice(0, 180) : (curP.style || ""),
          notes: typeof p.notes === "string" ? p.notes.trim().slice(0, 1200) : (curP.notes || "")
        };
      }
      if (typeof patch.agentProDisclaimerAccepted === "boolean") appConfig.agentProDisclaimerAccepted = patch.agentProDisclaimerAccepted;
      if (patch.agentProConfig && typeof patch.agentProConfig === "object") {
        const curAp = getAgentProConfigNormalized();
        const pAp = patch.agentProConfig;
        appConfig.agentProConfig = {
          ...curAp,
          ...(typeof pAp.smoothMouse === "boolean" ? { smoothMouse: pAp.smoothMouse } : {}),
          ...(typeof pAp.mouseSpeed === "string" ? { mouseSpeed: pAp.mouseSpeed } : {}),
          ...(typeof pAp.showKeyOverlay === "boolean" ? { showKeyOverlay: pAp.showKeyOverlay } : {}),
          ...(typeof pAp.showFloatingHud === "boolean" ? { showFloatingHud: pAp.showFloatingHud } : {}),
          ...(typeof pAp.hudPosition === "string" ? { hudPosition: pAp.hudPosition } : {}),
          ...(typeof pAp.hudOpacity === "number" ? { hudOpacity: pAp.hudOpacity } : {}),
          ...(pAp.maxSteps !== undefined ? { maxSteps: Number(pAp.maxSteps) } : {}),
          ...(typeof pAp.focusChatOnDone === "boolean" ? { focusChatOnDone: pAp.focusChatOnDone } : {}),
          ...(typeof pAp.orchestratorMode === "string" ? { orchestratorMode: pAp.orchestratorMode } : {}),
          ...(typeof pAp.autoVisionEyes === "boolean" ? { autoVisionEyes: pAp.autoVisionEyes } : {}),
          ...(typeof pAp.proModel === "string" ? { proModel: pAp.proModel } : {}),
          ...(typeof pAp.visionModel === "string" ? { visionModel: pAp.visionModel } : {})
        };
        appConfig.agentProConfig = getAgentProConfigNormalized();
        positionAgentProHudWindow();
      }
      if (typeof patch.localScriptsEnabled === "boolean") appConfig.localScriptsEnabled = patch.localScriptsEnabled;
      if (typeof patch.autoOpenCreatedFiles === "boolean") appConfig.autoOpenCreatedFiles = patch.autoOpenCreatedFiles;
      if (typeof patch.f8StartFullscreen === "boolean") appConfig.f8StartFullscreen = patch.f8StartFullscreen;
      if (typeof patch.showPomodoroNotes === "boolean") appConfig.showPomodoroNotes = patch.showPomodoroNotes;
    if (typeof patch.dockOpacity === "number" && isFinite(patch.dockOpacity)) {
      appConfig.dockOpacity = Math.max(0.15, Math.min(1, Math.round(patch.dockOpacity * 100) / 100));
    }
      if (typeof patch.quickNotes === "string") appConfig.quickNotes = patch.quickNotes.slice(0, 12000);
      if (typeof patch.pttTarget === "string" && ["paste", "agent"].includes(patch.pttTarget)) appConfig.pttTarget = patch.pttTarget;
      if (typeof patch.pttInputMethod === "string" && ["paste", "type"].includes(patch.pttInputMethod)) appConfig.pttInputMethod = patch.pttInputMethod;
      if (typeof patch.spellCheckEnabled === "boolean") appConfig.spellCheckEnabled = patch.spellCheckEnabled;
      if (typeof patch.spellCheckAuto === "boolean") appConfig.spellCheckAuto = patch.spellCheckAuto;
      if (typeof patch.autoSendErrorLogs === "boolean") {
        const wasOff = appConfig.autoSendErrorLogs === false;
        appConfig.autoSendErrorLogs = patch.autoSendErrorLogs;
        updateTrayMenu();
        if (wasOff && patch.autoSendErrorLogs && !IS_DEV_LOG_RECEIVER) {
          setTimeout(() => { try { pushTesterHeartbeat(true, { resetRetry: true }); } catch (_) {} }, 500);
        }
      }
      if (typeof patch.f2ColorRulerEnabled === "boolean") appConfig.f2ColorRulerEnabled = patch.f2ColorRulerEnabled;
      if (typeof patch.pinnedShotBorder === "boolean") appConfig.pinnedShotBorder = patch.pinnedShotBorder;
      if (typeof patch.fullScreenshotToastEnabled === "boolean") appConfig.fullScreenshotToastEnabled = patch.fullScreenshotToastEnabled;
      if (typeof patch.screenshotSaveDir === "string") appConfig.screenshotSaveDir = patch.screenshotSaveDir.trim();
      if (typeof patch.liveTranslateAiLimitRub === "number" && isFinite(patch.liveTranslateAiLimitRub)) {
        appConfig.liveTranslateAiLimitRub = Math.max(0, Math.min(500, Math.round(patch.liveTranslateAiLimitRub * 100) / 100));
      }
      if (patch.f2Config && typeof patch.f2Config === "object") {
        const curF2 = getF2ConfigNormalized();
        const pF2 = patch.f2Config;
        appConfig.f2Config = {
          ...curF2,
          ...(typeof pF2.showAnnotBar === "boolean" ? { showAnnotBar: pF2.showAnnotBar } : {}),
          ...(typeof pF2.showActionMenu === "boolean" ? { showActionMenu: pF2.showActionMenu } : {}),
          ...(typeof pF2.showBalance === "boolean" ? { showBalance: pF2.showBalance } : {}),
          ...(pF2.buttons && typeof pF2.buttons === "object" ? { buttons: { ...curF2.buttons, ...pF2.buttons } } : {}),
          ...(pF2.tools && typeof pF2.tools === "object" ? { tools: { ...curF2.tools, ...pF2.tools } } : {}),
          ...(Array.isArray(pF2.colors) ? { colors: pF2.colors } : {}),
          ...(typeof pF2.strokeWidth === "number" ? { strokeWidth: pF2.strokeWidth } : {}),
          ...(typeof pF2.markerOpacity === "number" ? { markerOpacity: pF2.markerOpacity } : {}),
          ...(typeof pF2.selectionColor === "string" ? { selectionColor: pF2.selectionColor } : {}),
          ...(typeof pF2.veilOpacity === "number" ? { veilOpacity: pF2.veilOpacity } : {}),
          ...([0, 2, 3, 4, 5].includes(Number(pF2.multiPassMax)) ? { multiPassMax: Number(pF2.multiPassMax) } : {})
        };
        appConfig.f2Config = getF2ConfigNormalized();
      }
      if (typeof patch.voiceInputMode === "string" && ["routerai", "windows"].includes(patch.voiceInputMode)) {
        appConfig.voiceInputMode = patch.voiceInputMode;
      }
      if (typeof patch.voiceIntroSeen === "boolean") appConfig.voiceIntroSeen = patch.voiceIntroSeen;
      if (typeof patch.theme === "string") {
        if (patch.theme === "sharp") {
          appConfig.theme = "aurora";
          appConfig.squareFrames = true;
        } else if (VALID_THEMES.includes(patch.theme)) {
          appConfig.theme = patch.theme;
        }
      }
      if (typeof patch.squareFrames === "boolean") {
        appConfig.squareFrames = patch.squareFrames;
      }
      if (typeof patch.disableHardwareAcceleration === "boolean") {
        appConfig.disableHardwareAcceleration = patch.disableHardwareAcceleration;
      }
      if (typeof patch.googleKeyDeclined === "boolean") appConfig.googleKeyDeclined = patch.googleKeyDeclined;
      if (typeof patch.apiLimitsNoticeSeen === "boolean") appConfig.apiLimitsNoticeSeen = patch.apiLimitsNoticeSeen;
      if (typeof patch.apiLimitsMinimized === "boolean") appConfig.apiLimitsMinimized = patch.apiLimitsMinimized;
      if (typeof patch.browserAutoSelectMenu === "boolean") {
        appConfig.browserAutoSelectMenu = patch.browserAutoSelectMenu;
        if (appConfig.browserAutoSelectMenu) startBrowserSelectWatcher();
        else stopBrowserSelectWatcher();
      }
      if (typeof patch.toolbarStyle === "string" && ["list", "radial", "compact"].includes(patch.toolbarStyle)) {
        appConfig.toolbarStyle = patch.toolbarStyle;
      }
      if (typeof patch.toolbarFadeEnabled === "boolean") appConfig.toolbarFadeEnabled = patch.toolbarFadeEnabled;
      if (typeof patch.toolbarAutoCloseFar === "boolean") appConfig.toolbarAutoCloseFar = patch.toolbarAutoCloseFar;
      if (typeof patch.toolbarCloseDistance === "number" && isFinite(patch.toolbarCloseDistance)) {
        appConfig.toolbarCloseDistance = Math.max(140, Math.min(480, Math.round(patch.toolbarCloseDistance)));
      }
      if (typeof patch.toolbarShowSmartHints === "boolean") appConfig.toolbarShowSmartHints = patch.toolbarShowSmartHints;
      if (typeof patch.toolbarShowBalance === "boolean") appConfig.toolbarShowBalance = patch.toolbarShowBalance;
      if (patch.toolbarButtons && typeof patch.toolbarButtons === "object") {
        appConfig.toolbarButtons = { ...getToolbarButtonsConfig(), ...patch.toolbarButtons };
      }
      if (Array.isArray(patch.favoriteModels)) appConfig.favoriteModels = sanitizeFavoriteModels(patch.favoriteModels);
      let optChanged = false;
      if (typeof patch.ultraChatOnlyMode === "boolean") {
        appConfig.ultraChatOnlyMode = patch.ultraChatOnlyMode;
        // Объединяем безопасный графический режим с оптимизацией
        appConfig.disableHardwareAcceleration = patch.ultraChatOnlyMode;
        optChanged = true;
      }
      if (typeof patch.deleteChatNoConfirm === "boolean") {
        appConfig.deleteChatNoConfirm = patch.deleteChatNoConfirm;
      }
      if (typeof patch.remoteOptApplied === "boolean") {
        appConfig.remoteOptApplied = patch.remoteOptApplied && Boolean(appConfig.remoteOptProfile);
        if (appConfig.remoteOptApplied && appConfig.remoteOptProfile && appConfig.remoteOptProfile.disableHardwareAcceleration) {
          appConfig.disableHardwareAcceleration = true;
        }
        optChanged = true;
      }
      if (optChanged) {
        applyOptimizationCapsRuntime();
      }
      saveConfig();
      if (typeof patch.agentModel === "string") syncPriceMonitorOnModelChange();
      const effCaps = getEffectiveFeatureCaps();
      broadcastToAllWindows("config-updated", {
        agentModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
        previousAgentModel: appConfig.previousAgentModel || "",
        hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
        hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
        googleModels: getEnabledGoogleModelsForUi(),
        pcAgentEnabled: effCaps.allowPcAgent && appConfig.pcAgentEnabled !== false,
        agentProEnabled: effCaps.allowPcAgent && Boolean(appConfig.agentProEnabled),
        agentPermissionMode: appConfig.agentPermissionMode === "turbo" ? "turbo" : "standard",
        isAdmin: isAppRunningAsAdmin,
        userProfile: (appConfig.userProfile && typeof appConfig.userProfile === "object")
          ? { enabled: appConfig.userProfile.enabled !== false, name: appConfig.userProfile.name || "", city: appConfig.userProfile.city || "", role: appConfig.userProfile.role || "", style: appConfig.userProfile.style || "", notes: appConfig.userProfile.notes || "" }
          : { enabled: true, name: "", city: "", role: "", style: "", notes: "" },
        agentProDisclaimerAccepted: Boolean(appConfig.agentProDisclaimerAccepted),
        agentProConfig: getAgentProConfigNormalized(),
        agentProStats: appConfig.agentProStats || { runs: 0, totalRub: 0, lastCosts: [] },
        localScriptsEnabled: effCaps.allowLocalScripts && appConfig.localScriptsEnabled !== false,
        autoOpenCreatedFiles: Boolean(appConfig.autoOpenCreatedFiles),
        f8StartFullscreen: Boolean(appConfig.f8StartFullscreen),
        showPomodoroNotes: effCaps.allowDock && appConfig.showPomodoroNotes !== false,
      dockOpacity: typeof appConfig.dockOpacity === "number" ? appConfig.dockOpacity : 0.64,
        quickNotes: appConfig.quickNotes || "",
        pttTarget: appConfig.pttTarget || "paste",
        pttInputMethod: appConfig.pttInputMethod || "paste",
        spellCheckEnabled: Boolean(appConfig.spellCheckEnabled),
        spellCheckAuto: Boolean(appConfig.spellCheckAuto),
        f2ColorRulerEnabled: appConfig.f2ColorRulerEnabled !== false,
        pinnedShotBorder: Boolean(appConfig.pinnedShotBorder),
        fullScreenshotToastEnabled: appConfig.fullScreenshotToastEnabled !== false,
        screenshotSaveDir: getScreenshotSaveDir(),
        liveTranslateAiLimitRub: typeof appConfig.liveTranslateAiLimitRub === "number" ? appConfig.liveTranslateAiLimitRub : 5,
        f2Config: getF2ConfigNormalized(),
        voiceInputMode: appConfig.voiceInputMode || "routerai",
        voiceIntroSeen: Boolean(appConfig.voiceIntroSeen),
        theme: appConfig.theme || "aurora",
        squareFrames: Boolean(appConfig.squareFrames),
        browserAutoSelectMenu: effCaps.allowBrowserAutoSelect && appConfig.browserAutoSelectMenu !== false,
        toolbarStyle: appConfig.toolbarStyle || "list",
        toolbarFadeEnabled: appConfig.toolbarFadeEnabled !== false,
        toolbarAutoCloseFar: appConfig.toolbarAutoCloseFar !== false,
        toolbarCloseDistance: appConfig.toolbarCloseDistance || 260,
        toolbarShowSmartHints: appConfig.toolbarShowSmartHints !== false,
        toolbarShowBalance: appConfig.toolbarShowBalance !== false,
        toolbarButtons: getToolbarButtonsConfig(),
        favoriteModels: getFavoriteModelsList(),
        ultraChatOnlyMode: Boolean(appConfig.ultraChatOnlyMode),
        deleteChatNoConfirm: Boolean(appConfig.deleteChatNoConfirm),
        remoteOptProfile: appConfig.remoteOptProfile || null,
        remoteOptApplied: Boolean(appConfig.remoteOptApplied),
        effectiveCaps: effCaps,
        customProviders: (appConfig.customProviders || []).map((c) => ({ id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl }))
      });
      updateTrayMenu();
    }
    return { success: true };
  });

  // Менеджер API-ключей (встроенные + любые OpenAI-совместимые провайдеры + резервные копии с восстановлением)
  function broadcastConfigSnap() {
    broadcastToAllWindows("config-updated", {
      agentModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
      hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
      hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
      googleModels: getEnabledGoogleModelsForUi(),
      pcAgentEnabled: appConfig.pcAgentEnabled !== false,
      theme: appConfig.theme || "aurora",
      squareFrames: Boolean(appConfig.squareFrames),
      customProviders: (appConfig.customProviders || []).map((c) => ({ id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl }))
    });
  }

  function pushKeyBackup(entry) {
    if (!entry || !entry.apiKey) return null;
    const rec = {
      backupId: `kb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      savedAt: new Date().toISOString(),
      kind: entry.kind, // "routerai" | "google" | "custom"
      name: entry.name || entry.kind,
      apiUrl: entry.apiUrl || "",
      model: entry.model || "",
      apiKey: String(entry.apiKey || ""),
      reason: entry.reason || "delete"
    };
    appConfig.savedKeyBackups = [rec, ...(appConfig.savedKeyBackups || [])].slice(0, 40);
    return rec;
  }

  function dedupeCustomProvidersList(rawList) {
    const src = Array.isArray(rawList) ? rawList : [];
    const seen = new Map();
    for (const item of src) {
      if (!item || !item.apiUrl || !item.model) continue;
      const key = `${String(item.apiUrl).trim().replace(/\/+$/, "").toLowerCase()}|${String(item.model).trim().toLowerCase()}`;
      const prev = seen.get(key);
      // Если один из дублей сейчас выбран активной моделью — сохраняем именно его ID
      if (!prev || `custom:${item.id}` === appConfig.agentModel) {
        seen.set(key, item);
      } else if (`custom:${prev.id}` !== appConfig.agentModel) {
        seen.set(key, { ...prev, ...item, id: prev.id });
      }
    }
    return Array.from(seen.values());
  }

  function buildApiKeysState() {
    const rawCustoms = Array.isArray(appConfig.customProviders) ? appConfig.customProviders : [];
    const cleanCustoms = dedupeCustomProvidersList(rawCustoms);
    if (cleanCustoms.length !== rawCustoms.length) {
      appConfig.customProviders = cleanCustoms;
      saveConfig();
    }
    return {
      ok: true,
      routerai: {
        apiKey: (appConfig.deepseekApiKey || "").trim(),
        apiUrl: (appConfig.deepseekApiUrl || DEFAULT_DEEPSEEK_URL).trim()
      },
      google: {
        apiKey: (appConfig.geminiApiKey || "").trim(),
        availableModels: (Array.isArray(appConfig.googleAvailableModels) ? appConfig.googleAvailableModels : []).map((m) => ({
          ...m,
          modalities: (Array.isArray(m.modalities) && m.modalities.length) ? m.modalities : inferModelModalities(m.id, null, m.description || "")
        })),
        enabledModels: Array.isArray(appConfig.googleEnabledModels) ? appConfig.googleEnabledModels : [],
        statuses: (appConfig.googleModelStatuses && typeof appConfig.googleModelStatuses === "object") ? appConfig.googleModelStatuses : {},
        configured: Boolean(appConfig.googleModelsConfigured),
        updatedAt: String(appConfig.googleModelsUpdatedAt || "")
      },
      customProviders: (appConfig.customProviders || []).map((p) => ({ ...p })),
      savedKeyBackups: (appConfig.savedKeyBackups || []).map((b) => ({ ...b }))
    };
  }

  ipcMain.handle("api-keys-get", async () => {
    await syncInstalledOllamaCustomProviders(false);
    return buildApiKeysState();
  });

  ipcMain.handle("google-models-refresh", async () => {
    const res = await fetchGoogleAvailableModels();
    if (res && res.ok) {
      broadcastConfigSnap();
    }
    return { ...res, keysState: buildApiKeysState(), googleModels: getEnabledGoogleModelsForUi() };
  });

  ipcMain.handle("google-models-probe", async () => {
    const res = await probeGoogleModelsAccess();
    if (res && res.ok) {
      broadcastConfigSnap();
    }
    return { ...res, keysState: buildApiKeysState(), googleModels: getEnabledGoogleModelsForUi() };
  });

  ipcMain.handle("google-models-set-enabled", (_ev, { enabledIds } = {}) => {
    const avail = Array.isArray(appConfig.googleAvailableModels) ? appConfig.googleAvailableModels : [];
    const availSet = new Set(avail.map((m) => m.id));
    const clean = Array.isArray(enabledIds)
      ? Array.from(new Set(enabledIds.map((x) => String(x || "").trim()).filter((id) => id && (!availSet.size || availSet.has(id)))))
      : [];
    appConfig.googleEnabledModels = clean;
    appConfig.googleModelsConfigured = true;
    saveConfig();
    broadcastConfigSnap();
    return { ok: true, keysState: buildApiKeysState(), googleModels: getEnabledGoogleModelsForUi() };
  });

  ipcMain.handle("api-keys-save-builtin", (_ev, { provider, apiKey, backupOld } = {}) => {
    const cleanKey = String(apiKey || "").trim();
    if (provider === "routerai") {
      const prev = (appConfig.deepseekApiKey || "").trim();
      if (backupOld && prev && prev !== cleanKey) {
        pushKeyBackup({ kind: "routerai", name: "RouterAI", apiUrl: appConfig.deepseekApiUrl || DEFAULT_DEEPSEEK_URL, apiKey: prev, reason: "edit" });
      }
      appConfig.deepseekApiKey = cleanKey;
      routerBalanceCache = { value: null, updatedAt: 0 };
      saveConfig();
      fetchRouterBalance(true);
      broadcastConfigSnap();
      return buildApiKeysState();
    }
    if (provider === "google") {
      const prev = (appConfig.geminiApiKey || "").trim();
      if (backupOld && prev && prev !== cleanKey) {
        pushKeyBackup({ kind: "google", name: "Google AI Studio", apiKey: prev, reason: "edit" });
      }
      appConfig.geminiApiKey = cleanKey;
      if (prev !== cleanKey) {
        appConfig.googleAvailableModels = [];
        appConfig.googleEnabledModels = [];
        appConfig.googleModelStatuses = {};
        appConfig.googleModelsConfigured = false;
        appConfig.googleModelsUpdatedAt = "";
      }
      if (cleanKey) appConfig.googleKeyDeclined = false;
      saveConfig();
      broadcastConfigSnap();
      return buildApiKeysState();
    }
    return { ok: false, error: "Неизвестный провайдер" };
  });

  ipcMain.handle("api-keys-delete-builtin", (_ev, { provider, saveBackup } = {}) => {
    if (provider === "routerai") {
      const prev = (appConfig.deepseekApiKey || "").trim();
      if (saveBackup && prev) {
        pushKeyBackup({ kind: "routerai", name: "RouterAI", apiUrl: appConfig.deepseekApiUrl || DEFAULT_DEEPSEEK_URL, apiKey: prev, reason: "delete" });
      }
      appConfig.deepseekApiKey = "";
      routerBalanceCache = { value: null, updatedAt: 0 };
      saveConfig();
      broadcastConfigSnap();
      return buildApiKeysState();
    }
    if (provider === "google") {
      const prev = (appConfig.geminiApiKey || "").trim();
      if (saveBackup && prev) {
        pushKeyBackup({ kind: "google", name: "Google AI Studio", apiKey: prev, reason: "delete" });
      }
      appConfig.geminiApiKey = "";
      if (appConfig.agentModel && !String(appConfig.agentModel).startsWith("routerai:") && !String(appConfig.agentModel).startsWith("custom:")) {
        appConfig.agentModel = DEFAULT_GEMINI_MODEL;
      }
      saveConfig();
      broadcastConfigSnap();
      return buildApiKeysState();
    }
    return { ok: false, error: "Неизвестный провайдер" };
  });

  ipcMain.handle("ollama-check-pc", async () => {
    const cpus = os.cpus() || [];
    const cpuModel = (cpus[0] && cpus[0].model ? String(cpus[0].model).replace(/\s+/g, " ").trim() : "Неизвестный CPU");
    const cpuCores = cpus.length || 4;
    const ramGb = Math.max(1, Math.round(os.totalmem() / (1024 ** 3)));

    const runCmdText = (exe, args, timeoutMs = 2800) => new Promise((resolve) => {
      try {
        execFile(exe, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 512 * 1024 }, (err, stdout) => {
          resolve(err ? "" : String(stdout || "").trim());
        });
      } catch (_) {
        resolve("");
      }
    });

    // 1. Точное определение GPU и VRAM (сначала nvidia-smi, затем реестр Windows 64-bit qwMemorySize)
    let gpus = [];
    const nvOut = await runCmdText("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], 2400);
    if (nvOut) {
      for (const line of nvOut.split(/\r?\n/)) {
        const parts = line.split(",");
        if (parts.length >= 2) {
          const name = parts[0].trim();
          const mb = parseFloat(parts[1].trim()) || 0;
          if (name && mb > 256) gpus.push({ name, vramGb: +(mb / 1024).toFixed(1), vendor: "nvidia" });
        }
      }
    }
    if (!gpus.length) {
      const psScript = [
        "$out = @()",
        "$reg = Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue",
        "foreach ($r in $reg) {",
        "  $n = $r.'HardwareInformation.AdapterString'; if (-not $n) { $n = $r.DriverDesc }",
        "  $m = $r.'HardwareInformation.qwMemorySize'",
        "  if ($n -and $m -and [double]$m -gt 0) { $out += \"$n|$([math]::Round([double]$m / 1GB, 1))\" }",
        "}",
        "if ($out.Count -eq 0) {",
        "  Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object { $out += \"$($_.Name)|$([math]::Round([double]$_.AdapterRAM / 1GB, 1))\" }",
        "}",
        "$out -join \"`n\""
      ].join("; ");
      const psOut = await runCmdText("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript], 3500);
      if (psOut) {
        for (const line of psOut.split(/\r?\n/)) {
          const [rawName, rawGb] = line.split("|");
          const name = String(rawName || "").trim();
          const gb = parseFloat(String(rawGb || "0").replace(",", ".")) || 0;
          if (!name || /microsoft basic|parsec|spacedesk|virtual/i.test(name)) continue;
          const vendor = /nvidia|geforce|rtx|gtx|quadro/i.test(name) ? "nvidia" : /amd|radeon/i.test(name) ? "amd" : "intel";
          gpus.push({ name, vramGb: gb, vendor });
        }
      }
    }

    // Выбираем лучшую видеокарту (приоритет: дискретная с наибольшей VRAM)
    const isDiscreteGpu = (g) => {
      if (!g || !g.name) return false;
      if (/nvidia|geforce|rtx|gtx|quadro|arc\s+a\d|arc\s+b\d/i.test(g.name)) return true;
      if (/radeon\s+rx|radeon\s+pro|radeon\s+vii/i.test(g.name)) return true;
      return g.vramGb >= 4 && !/intel.*(uhd|hd|iris)|radeon\(tm\)\s+graphics|vega\s+\d/i.test(g.name);
    };
    gpus.sort((a, b) => (Number(isDiscreteGpu(b)) - Number(isDiscreteGpu(a))) || (b.vramGb - a.vramGb));
    const bestGpu = gpus[0] || { name: "Встроенная графика / не определена", vramGb: 0, vendor: "unknown" };
    const discrete = isDiscreteGpu(bestGpu);

    // Оценка пропускной способности памяти GPU (GB/s) для реалистичного расчёта ток/сек (Q4_K_M)
    const estimateGpuBw = (name, vram) => {
      const s = String(name || "").toLowerCase();
      if (/5090/.test(s)) return 1650;
      if (/4090|5080/.test(s)) return 960;
      if (/3090|4080|7900\s*xtx/.test(s)) return 820;
      if (/3080|4070\s*ti|5070|7900\s*xt|6900|6950/.test(s)) return 620;
      if (/4070|3070|6800|7800|7700|2080/.test(s)) return 460;
      if (/4060\s*ti|3060\s*ti|2070|6700|6750|7600/.test(s)) return 350;
      if (/4060|3060|2060|6600|6650|arc\s+[ab]/.test(s)) return 290;
      if (/3050|1660|1070|1080|5700|5600/.test(s)) return 230;
      if (/1650|1060|1050|rx\s*5[789]0|rx\s*6500/.test(s)) return 160;
      if (discrete && vram >= 12) return 450;
      if (discrete && vram >= 8) return 300;
      if (discrete && vram >= 4) return 190;
      return 0;
    };
    const gpuBw = discrete ? estimateGpuBw(bestGpu.name, bestGpu.vramGb) : 0;
    // Пропускная способность ОЗУ (CPU-инференс): ~28-45 GB/s в зависимости от числа потоков
    const cpuBw = Math.min(52, 22 + Math.min(16, cpuCores) * 1.6);

    const catalog = [
      { id: "llama3.2:3b", label: "Llama 3.2 3B (лёгкая)", sizeGb: 2.0 },
      { id: "qwen2.5:7b", label: "Qwen 2.5 7B (лучшая для RU)", sizeGb: 4.7 },
      { id: "qwen2.5:14b", label: "Qwen 2.5 14B (умная)", sizeGb: 9.0 },
      { id: "qwen2.5:32b", label: "Qwen 2.5 32B (флагман)", sizeGb: 19.8 }
    ];

    const models = catalog.map((m) => {
      const needMem = m.sizeGb + 1.1; // модель + KV-кэш
      let estTps = 0;
      let mode = "cpu";
      let status = "hard";
      let note = "";

      if (discrete && gpuBw > 0 && bestGpu.vramGb >= needMem) {
        // Полностью в VRAM (эффективность ~72% от пиковой полосы)
        estTps = Math.max(8, Math.round((gpuBw * 0.72) / m.sizeGb));
        mode = "gpu";
        status = estTps >= 25 ? "great" : estTps >= 12 ? "ok" : "slow";
        note = "Полностью на видеокарте (GPU)";
      } else if (ramGb >= needMem + 2) {
        if (discrete && gpuBw > 0 && bestGpu.vramGb >= m.sizeGb * 0.45) {
          // Гибрид GPU + CPU
          const gpuShare = Math.min(0.8, (bestGpu.vramGb - 0.6) / m.sizeGb);
          const effBw = 1 / ((gpuShare / (gpuBw * 0.65)) + ((1 - gpuShare) / (cpuBw * 0.72)));
          estTps = Math.max(3, Math.round(effBw / m.sizeGb));
          mode = "hybrid";
          status = estTps >= 18 ? "ok" : estTps >= 8 ? "slow" : "hard";
          note = "Частично GPU + ОЗУ (гибрид)";
        } else {
          // Полностью на CPU
          estTps = Math.max(1, Math.round((cpuBw * 0.72) / m.sizeGb));
          mode = "cpu";
          status = estTps >= 15 ? "ok" : estTps >= 7 ? "slow" : "hard";
          note = "Только процессор (CPU + ОЗУ)";
        }
      } else {
        estTps = 0;
        mode = "oom";
        status = "oom";
        note = `Не хватит памяти (нужно ~${Math.ceil(needMem + 2)} ГБ ОЗУ или ${Math.ceil(needMem)} ГБ VRAM)`;
      }
      return { ...m, estTps, mode, status, note };
    });

    // Подбираем лучшую комфортную модель
    let recommendedModel = "llama3.2:3b";
    let verdict = "";
    let tier = "mid";
    const m32 = models.find((x) => x.id === "qwen2.5:32b");
    const m14 = models.find((x) => x.id === "qwen2.5:14b");
    const m7 = models.find((x) => x.id === "qwen2.5:7b");
    const m3 = models.find((x) => x.id === "llama3.2:3b");

    if (m32 && m32.mode === "gpu" && m32.estTps >= 18) {
      recommendedModel = "qwen2.5:32b";
      tier = "great";
      verdict = `🔥 Мощный ПК! Потянет даже флагманскую qwen2.5:32b на видеокарте (~${m32.estTps} ток/с) и мгновенную qwen2.5:14b (~${m14.estTps} ток/с).`;
    } else if (m14 && m14.mode === "gpu" && m14.estTps >= 20) {
      recommendedModel = "qwen2.5:14b";
      tier = "great";
      verdict = `✅ Отличный ПК для Ollama! Комфортно пойдёт qwen2.5:14b (~${m14.estTps} ток/с) и очень быстрая qwen2.5:7b (~${m7.estTps} ток/с).`;
    } else if (m7 && m7.estTps >= 18) {
      recommendedModel = "qwen2.5:7b";
      tier = "great";
      verdict = `✅ Хорошо потянет qwen2.5:7b (~${m7.estTps} ток/с) — оптимальный баланс ума и скорости для русского языка.`;
    } else if (m3 && m3.estTps >= 10) {
      recommendedModel = "llama3.2:3b";
      tier = "mid";
      verdict = `🟡 Подойдут только лёгкие модели вроде llama3.2:3b (~${m3.estTps} ток/с). Модели 7B+ будут думать медленно — для сложных задач проще и быстрее использовать RouterAI.`;
    } else {
      recommendedModel = "llama3.2:3b";
      tier = "low";
      verdict = `🔴 Недостаточно видеопамяти / ОЗУ для комфортной локальной нейросети (ответы будут очень медленными). Рекомендуем использовать 🇷🇺 RouterAI (~0,01 ₽/запрос, нагрузка на ПК 0%).`;
    }

    // 2. Проверяем, запущена ли локальная Ollama прямо сейчас
    let ollamaRunning = false;
    let installedModels = [];
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 1300);
      const resp = await fetch("http://127.0.0.1:11434/api/tags", { signal: ctrl.signal });
      clearTimeout(tm);
      if (resp.ok) {
        ollamaRunning = true;
        const j = await resp.json().catch(() => null);
        if (j && Array.isArray(j.models)) {
          installedModels = j.models.map((x) => String(x.name || "").trim()).filter(Boolean);
        }
      }
    } catch (_) {}

    return {
      ok: true,
      cpuModel,
      cpuCores,
      ramGb,
      gpuName: bestGpu.name,
      vramGb: bestGpu.vramGb,
      isDiscrete: discrete,
      gpuBw,
      cpuBw,
      ollamaRunning,
      installedModels,
      recommendedModel,
      verdict,
      tier,
      models
    };
  });

  ipcMain.handle("collect-full-sysinfo", async () => {
    const cpus = os.cpus() || [];
    const cpuModel = (cpus[0] && cpus[0].model ? String(cpus[0].model).replace(/\s+/g, " ").trim() : "Неизвестно");
    const cpuSpeedMhz = cpus[0] && cpus[0].speed ? Number(cpus[0].speed) : 0;
    const cpuCores = cpus.length || 0;
    const ramTotalGb = +(os.totalmem() / (1024 ** 3)).toFixed(1);
    const ramFreeGb = +(os.freemem() / (1024 ** 3)).toFixed(1);
    let dispTxt = "—";
    try {
      const pd = screen.getPrimaryDisplay();
      if (pd && pd.size) dispTxt = `${pd.size.width}x${pd.size.height} (${Math.round((pd.scaleFactor || 1) * 100)}% DPI)`;
    } catch (_) {}

    const runPs = (cmd, ms = 3500) => new Promise((resolve) => {
      try {
        const wrapped = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${cmd}`;
        execFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", wrapped], { windowsHide: true, timeout: ms, maxBuffer: 256 * 1024 }, (err, out) => {
          resolve(err ? "" : String(out || "").trim());
        });
      } catch (_) { resolve(""); }
    });

    const gpuCmd = [
      "$out=@()",
      "$reg=Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue",
      "foreach($r in $reg){$n=$r.'HardwareInformation.AdapterString';if(-not $n){$n=$r.DriverDesc};$m=$r.'HardwareInformation.qwMemorySize';if($n -and $m -and [double]$m -gt 0){$out+=\"$n ($([math]::Round([double]$m/1GB,1)) GB)\"}}",
      "if($out.Count -eq 0){Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object {$out+=\"$($_.Name) ($([math]::Round([double]$_.AdapterRAM/1GB,1)) GB)\"}}",
      "$out -join '; '"
    ].join("; ");
    const diskCmd = [
      "$d=Get-PhysicalDisk -ErrorAction SilentlyContinue | Select-Object -First 2 | ForEach-Object {\"$($_.MediaType) $([math]::Round($_.Size/1GB)) GB\"};",
      "$c=Get-PSDrive C -ErrorAction SilentlyContinue;",
      "$cf=if($c){[math]::Round($c.Free/1GB,1)}else{0};",
      "\"$($d -join ', ') | FREE_C:$cf GB\""
    ].join(" ");
    const [gpuRaw, diskRaw] = await Promise.all([runPs(gpuCmd, 3500), runPs(diskCmd, 3000)]);
    const gpuStr = gpuRaw.replace(/\bGB\b/g, "ГБ");
    const diskStr = diskRaw.replace("FREE_C:", "Свободно на C: ").replace(/\bGB\b/g, "ГБ");

    return {
      ok: true,
      reportText: [
        `CPU: ${cpuModel} (${cpuCores} пот., ${cpuSpeedMhz} МГц)`,
        `ОЗУ: ${ramTotalGb} ГБ (свободно ${ramFreeGb} ГБ)`,
        `GPU: ${gpuStr || "Не определена"}`,
        `Диск: ${diskStr || "Не определён"}`,
        `ОС: Windows ${os.release()} (${process.arch})`,
        `Экран: ${dispTxt}`,
        `Vektor AI: v${app.getVersion()} · GPU-режим: ${appConfig.disableHardwareAcceleration ? "Безопасный (без GPU)" : "Обычный"}`
      ].join("\n")
    };
  });

  ipcMain.handle("save-remote-opt-profile", (_ev, profile) => {
    if (!profile || typeof profile !== "object") return { ok: false };
    appConfig.remoteOptProfile = {
      allowModelSelect: profile.allowModelSelect !== false,
      allowF2: profile.allowF2 !== false,
      allowAltQ: profile.allowAltQ !== false,
      allowPtt: profile.allowPtt !== false,
      allowAmbient: profile.allowAmbient !== false,
      allowPcAgent: profile.allowPcAgent !== false,
      allowLocalScripts: profile.allowLocalScripts !== false,
      disableAnimations: Boolean(profile.disableAnimations),
      disableHardwareAcceleration: Boolean(profile.disableHardwareAcceleration),
      note: String(profile.note || "").slice(0, 180),
      receivedAt: new Date().toISOString()
    };
    saveConfig();
    broadcastToAllWindows("config-updated", {
      remoteOptProfile: appConfig.remoteOptProfile,
      remoteOptApplied: Boolean(appConfig.remoteOptApplied),
      effectiveCaps: getEffectiveFeatureCaps()
    });
    return { ok: true, profile: appConfig.remoteOptProfile };
  });

  async function runWindowsOcrOnDataUrl(dataUrl) {
    const raw = String(dataUrl || "");
    const m = raw.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!m) return { ok: false, error: "Некорректное изображение" };
    const ext = m[1].toLowerCase().includes("png") ? "png" : "jpg";
    const tmpImg = path.join(os.tmpdir(), `vektor_ocr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`);
    try {
      fs.writeFileSync(tmpImg, Buffer.from(m[2], "base64"));
      const psScript = getHelperPath("win-ocr.ps1");
      if (!fs.existsSync(psScript)) return { ok: false, error: "Модуль Windows OCR не найден" };
      const text = await new Promise((resolve, reject) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psScript, "-ImagePath", tmpImg],
          { windowsHide: true, timeout: 12000, maxBuffer: 1024 * 1024 },
          (err, stdout, stderr) => {
            if (err) reject(new Error(String(stderr || err.message || "Windows OCR error")));
            else resolve(String(stdout || "").trim());
          }
        );
      });
      return { ok: true, text };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось распознать через Windows OCR" };
    } finally {
      try { if (fs.existsSync(tmpImg)) fs.unlinkSync(tmpImg); } catch (_) {}
    }
  }

  ipcMain.handle("windows-ocr-image", async (_ev, { dataUrl } = {}) => runWindowsOcrOnDataUrl(dataUrl));

  // ==================== V4.2 IPC: БУФЕР, ЖИВОЙ ПЕРЕВОД, РАСКЛАДКА, YOUTUBE, EXCEL, RAG ====================
  ipcMain.handle("clipboard-history-get", () => {
    loadClipboardHistory();
    pollClipboardOnce();
    if (clipboardWatcherActive) scheduleNextClipboardPoll(true);
    return { ok: true, items: serializeClipboardItemsForUi() };
  });
  ipcMain.handle("clipboard-history-pin", (_ev, { id } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    if (it) {
      it.pinned = !it.pinned;
      scheduleSaveClipboardHistory();
      broadcastClipboardHistory();
    }
    return { ok: true, items: serializeClipboardItemsForUi() };
  });
  ipcMain.handle("clipboard-history-delete", (_ev, { id } = {}) => {
    const removed = clipboardHistoryItems.filter((x) => x.id === id);
    clipboardHistoryItems = clipboardHistoryItems.filter((x) => x.id !== id);
    if (removed.length) deleteClipboardImageFilesAsync(removed);
    scheduleSaveClipboardHistory();
    broadcastClipboardHistory();
    return { ok: true, items: serializeClipboardItemsForUi() };
  });
  ipcMain.handle("clipboard-history-clear", () => {
    const removed = clipboardHistoryItems.filter((x) => !x.pinned);
    clipboardHistoryItems = clipboardHistoryItems.filter((x) => x.pinned);
    if (removed.length) deleteClipboardImageFilesAsync(removed);
    scheduleSaveClipboardHistory();
    broadcastClipboardHistory();
    return { ok: true, items: serializeClipboardItemsForUi() };
  });
  ipcMain.on("clipboard-history-paste", async (_ev, { id } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    if (!it) return;
    if (it.kind === "text") {
      clipboardLastTextSig = it.text;
      clipboard.writeText(it.text);
    } else if (it.kind === "image") {
      try {
        clipboardLastImgSig = it.sig || "";
        const imgPath = getClipboardImageFullPath(it.imageFile);
        let ni = null;
        if (imgPath && fs.existsSync(imgPath)) {
          ni = nativeImage.createFromPath(imgPath);
        } else if (it.dataUrl) {
          ni = nativeImage.createFromDataURL(it.dataUrl);
        }
        if (ni && !ni.isEmpty()) clipboard.writeImage(ni);
      } catch (_) {}
    }
    await sendCtrlVToHwnd(clipboardSourceHwnd);
  });
  ipcMain.on("clipboard-history-action", (_ev, { id, action } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    if (!it) return;
    const cursor = screen.getCursorScreenPoint();
    if (action === "f8") {
      const win = openAgentWindow(false, { keepCurrentTab: true });
      if (win && !win.isDestroyed()) {
        const sendPayload = async () => {
          if (!win || win.isDestroyed()) return;
          bringWindowAboveEverything(win, true);
          if (it.kind === "text") {
            win.webContents.send("agent-new-chat-insert", { text: it.text });
          } else if (it.kind === "image") {
            let imgDataUrl = it.dataUrl || "";
            if (!imgDataUrl && it.imageFile) {
              try {
                const imgPath = getClipboardImageFullPath(it.imageFile);
                if (imgPath && fs.existsSync(imgPath)) {
                  const buf = await fs.promises.readFile(imgPath);
                  if (buf && buf.length) imgDataUrl = `data:image/png;base64,${buf.toString("base64")}`;
                }
              } catch (_) {}
            }
            if (imgDataUrl && win && !win.isDestroyed()) {
              win.webContents.send("agent-new-chat-insert", { text: "", imageDataUrl: imgDataUrl });
            }
          }
        };
        const meta = cardMeta.get(win.id);
        if (meta && meta.loaded) sendPayload();
        else win.webContents.once("did-finish-load", () => setTimeout(() => { sendPayload(); }, 120));
      }
      return;
    }
    if (it.kind === "text" && (action === "translate" || action === "explain")) {
      openCardWindow({ type: action, text: it.text, cursor });
    }
  });

const liveLineTranslateCache = new Map();

function splitGameChatPrefix(line) {
  const s = String(line || "").trim();
  if (!s || /^https?:\/\//i.test(s) || /^\*{2,}/.test(s)) return { prefix: "", body: s };
  // Ловим игровые префиксы вида "19: Korhan: текст", "0: . : Korhan: текст", "[All] Player: текст"
  const m = s.match(/^((?:\[[^\]]{1,18}\]\s*)?(?:\d{1,3}:\s*)?(?:[^:\n]{1,22}:\s+){1,2})(.+)$/);
  if (m && m[1] && m[2] && !/https?:$/i.test(m[1].trim())) {
    return { prefix: m[1], body: m[2].trim() };
  }
  return { prefix: "", body: s };
}

async function translateLinesMultilingual(lines, provider = "google", targetLang = "ru") {
  const results = new Array(lines.length);
  const toFetch = [];
  let usedProvider = provider;

  for (let i = 0; i < lines.length; i++) {
    const { prefix, body } = splitGameChatPrefix(lines[i]);
    if (!body || !/[a-zA-Zа-яА-ЯёЁ\u00C0-\u024F\u0400-\u04FF\u0100-\u017F]/.test(body)) {
      results[i] = prefix + body;
      continue;
    }
    const cacheKey = `${provider}|${targetLang}|${body.toLowerCase()}`;
    if (liveLineTranslateCache.has(cacheKey)) {
      results[i] = prefix + liveLineTranslateCache.get(cacheKey);
      continue;
    }
    toFetch.push({ i, prefix, body, cacheKey });
  }

  let anyOk = results.some((r) => typeof r === "string");
  let lastErr = "";

  // Переводим новые строки параллельно (по 4 за раз), чтобы переводчик сам определял язык КАЖДОЙ строки (EN/DE/TR/PL/FR/ES...)
  for (let k = 0; k < toFetch.length; k += 4) {
    const chunk = toFetch.slice(k, k + 4);
    await Promise.all(chunk.map(async (item) => {
      const tr = await translateTextFreeSimple(item.body, provider, targetLang);
      if (tr && tr.ok && tr.translation) {
        anyOk = true;
        if (tr.provider) usedProvider = tr.provider;
        const cleanTr = String(tr.translation).replace(/\r?\n+/g, " ").trim();
        liveLineTranslateCache.set(item.cacheKey, cleanTr);
        if (liveLineTranslateCache.size > 400) {
          const firstKey = liveLineTranslateCache.keys().next().value;
          liveLineTranslateCache.delete(firstKey);
        }
        results[item.i] = item.prefix + cleanTr;
      } else {
        lastErr = (tr && tr.error) || lastErr;
        results[item.i] = item.prefix + item.body;
      }
    }));
  }

  if (!anyOk && toFetch.length > 0) {
    return { ok: false, error: lastErr || "Ошибка перевода" };
  }
  return { ok: true, translation: results.join("\n"), provider: usedProvider };
}

  ipcMain.handle("live-translate-tick", async (_ev, { region, provider = "google", targetLang = "ru", ocrLang = "", prevOrigNorm = "", force = false } = {}) => {
    if (!region || !region.width || !region.height) return { error: "Не задана область" };
    if (liveHiddenByAppSwitch) return { unchanged: true };
    const dipRect = {
      x: Math.round(region.x),
      y: Math.round(region.y),
      width: Math.max(8, Math.round(region.width)),
      height: Math.max(8, Math.round(region.height))
    };
    let physRect = dipRect;
    try {
      if (typeof screen.dipToScreenRect === "function") {
        physRect = screen.dipToScreenRect(null, dipRect);
      }
    } catch (_) {}

    // Режим ✨ ИИ (Vision) — для любых сложных/пёстрых фонов и игрового сленга, с жёстким лимитом расходов на окно
    if (provider === "ai") {
      const apiKey = (appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY;
      const apiUrl = (appConfig.deepseekApiUrl || "").trim() || DEFAULT_DEEPSEEK_URL;
      const model = (appConfig.deepseekModel || DEFAULT_DEEPSEEK_MODEL).trim();
      const limitRub = (typeof appConfig.liveTranslateAiLimitRub === "number" && isFinite(appConfig.liveTranslateAiLimitRub))
        ? Math.max(0, appConfig.liveTranslateAiLimitRub)
        : 5;

      if (!apiKey) {
        return { error: "Для ИИ-режима подключите API-ключ RouterAI в Настройках", balance: routerBalanceCache.value, spentRub: liveAiSessionSpentRub, limitRub };
      }
      if (limitRub > 0 && liveAiSessionSpentRub >= limitRub) {
        return { limitReached: true, spentRub: liveAiSessionSpentRub, limitRub, balance: routerBalanceCache.value };
      }

      let hidSelfAi = false;
      try {
        if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
          const wb = liveTranslatorWin.getBounds();
          const overlaps = !(wb.x + wb.width < dipRect.x || wb.x > dipRect.x + dipRect.width || wb.y + wb.height < dipRect.y || wb.y > dipRect.y + dipRect.height);
          if (overlaps) {
            liveTranslatorWin.setOpacity(0);
            hidSelfAi = true;
            await new Promise((r) => setTimeout(r, 20));
          }
        }
      } catch (_) {}

      let capRes = null;
      try {
        const capCmd = `CAPTURE ${Math.round(physRect.x)} ${Math.round(physRect.y)} ${Math.max(8, Math.round(physRect.width))} ${Math.max(8, Math.round(physRect.height))} ${force ? 1 : 0}\n`;
        capRes = await sendLiveWorkerCmd(capCmd, 5000, true);
      } finally {
        if (hidSelfAi && liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
          try { liveTranslatorWin.setOpacity(1); } catch (_) {}
        }
      }

      if (!capRes) return { error: "Нет кадра от захвата" };
      if (capRes.unchanged) return { unchanged: true, spentRub: liveAiSessionSpentRub, limitRub, balance: routerBalanceCache.value };
      if (capRes.error || !capRes.jpegBase64) return { error: capRes.error || "Не удалось снять кадр" };

      const langMap = { ru: "русский", en: "английский", uk: "украинский", de: "немецкий" };
      const targetName = langMap[targetLang] || "русский";
      const beforeBal = typeof routerBalanceCache.value === "number" ? routerBalanceCache.value : null;

      try {
        const resp = await fetch(apiUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model,
            stream: false,
            temperature: 0.15,
            max_tokens: 700,
            ...(apiUrl.includes("routerai.ru") && /deepseek/i.test(model) ? { reasoning: { enabled: false } } : {}),
            messages: [
              {
                role: "system",
                content: `Ты переводчик игровых чатов и субтитров по скриншоту. ОБЯЗАТЕЛЬНО переведи смысл КАЖДОЙ реплики на ${targetName} язык (английский, турецкий, немецкий, польский и любые другие языки). НИКОГДА не возвращай непереведённый оригинал! Ники игроков и номера в начале строки ("12: BlockFire:") оставляй как есть, а весь текст сообщения после двоеточия переводи на ${targetName} (пример: "10: Fumo: cool" -> "10: Fumo: круто"; "24: B12: seni kucuk cocuk sanmis" -> "24: B12: принял тебя за маленького ребёнка"). Понимай сленг (gg = хорошая игра, mb = моя ошибка, calm = спокойно, bruh = братан). Выводи ТОЛЬКО перевод построчно, без пояснений. Если текста нет — ответь EMPTY.`
              },
              {
                role: "user",
                content: [
                  { type: "text", text: `Переведи все реплики со скриншота на ${targetName} язык (не оставляй на иностранном):` },
                  { type: "image_url", image_url: { url: `data:image/jpeg;base64,${capRes.jpegBase64}` } }
                ]
              }
            ]
          })
        });
        if (!resp.ok) {
          const errTxt = await resp.text().catch(() => "");
          return { error: `ИИ: HTTP ${resp.status}${errTxt ? " · " + errTxt.slice(0, 80) : ""}`, spentRub: liveAiSessionSpentRub, limitRub, balance: routerBalanceCache.value };
        }
        const data = await resp.json().catch(() => null);
        const content = String((data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "").trim();
        const usage = (data && data.usage) || {};
        const pTok = Number(usage.prompt_tokens) || 400;
        const cTok = Number(usage.completion_tokens) || Math.max(20, Math.round(content.length / 3));

        // Обновляем баланс и считаем точный расход за этот кадр
        const balRes = await fetchRouterBalance(true).catch(() => null);
        const afterBal = (balRes && typeof balRes.balance === "number") ? balRes.balance : routerBalanceCache.value;
        let stepCost = 0;
        if (beforeBal !== null && typeof afterBal === "number" && beforeBal - afterBal > 0.0001 && beforeBal - afterBal < 5) {
          stepCost = beforeBal - afterBal;
        } else {
          stepCost = Math.max(0.01, pTok * 0.000012 + cTok * 0.000035);
        }
        liveAiSessionSpentRub = Math.round((liveAiSessionSpentRub + stepCost) * 10000) / 10000;

        if (!content || /^EMPTY$/i.test(content)) {
          return { empty: true, spentRub: liveAiSessionSpentRub, limitRub, balance: afterBal };
        }
        // Страховка: если ИИ вдруг просто переписал латинский текст без перевода на русский/украинский — допереводим бесплатно построчно!
        let finalTr = content;
        if (targetLang === "ru" || targetLang === "uk") {
          const cyrCount = (content.match(/[а-яА-ЯёЁіїєґІЇЄҐ]/g) || []).length;
          const latCount = (content.match(/[a-zA-Z]/g) || []).length;
          if (latCount >= 12 && cyrCount < Math.max(4, latCount * 0.14)) {
            const linesFallback = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            const trFb = await translateLinesMultilingual(linesFallback, "google", targetLang).catch(() => null);
            if (trFb && trFb.ok && trFb.translation) finalTr = trFb.translation;
          }
        }
        return {
          ok: true,
          original: "",
          translation: finalTr,
          provider: "ai",
          spentRub: liveAiSessionSpentRub,
          limitRub,
          balance: afterBal,
          limitReached: limitRub > 0 && liveAiSessionSpentRub >= limitRub
        };
      } catch (e) {
        return { error: `ИИ: ${(e && e.message) || "ошибка сети"}`, spentRub: liveAiSessionSpentRub, limitRub, balance: routerBalanceCache.value };
      }
    }

    // Если окно переводчика пересекается с выбранной областью — прячем его на 20мс для чистого кадра
    let hidSelf = false;
    try {
      if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
        const wb = liveTranslatorWin.getBounds();
        const overlaps = !(wb.x + wb.width < dipRect.x || wb.x > dipRect.x + dipRect.width || wb.y + wb.height < dipRect.y || wb.y > dipRect.y + dipRect.height);
        if (overlaps) {
          liveTranslatorWin.setOpacity(0);
          hidSelf = true;
          await new Promise((r) => setTimeout(r, 20));
        }
      }
    } catch (_) {}

    const effOcrLang = ocrLang || (targetLang === "en" ? "ru" : "en");
    let ocrRes = null;
    try {
      ocrRes = await queryLiveOcrWorker(physRect, Boolean(force || !prevOrigNorm), effOcrLang);
    } finally {
      if (hidSelf && liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
        try { liveTranslatorWin.setOpacity(1); } catch (_) {}
      }
    }

    if (!ocrRes) return { error: "Нет ответа от OCR" };
    if (ocrRes.unchanged) return { unchanged: true };
    if (ocrRes.error) return { error: ocrRes.error };

    const rawLines = String(ocrRes.text || "")
      .split(/\r?\n/)
      .map((l) => l
        .replace(/^\s*[^a-zA-Zа-яА-ЯёЁ0-9*#\[("'-]\s+/, "")
        .replace(/^\s*[a-zA-Z]\s+(\d{1,3}:\s+)/, "$1")
        // Частый артефакт OCR в игровых командах: "/credits" читается как "[credits" (без закрывающей скобки)
        .replace(/(["'«])\[([a-zA-Z0-9_-]{2,24})(["'»])/g, "$1/$2$3")
        .trim())
      .filter(Boolean);
    // Склеиваем переносы одного предложения (если следующая строка начинается со строчной буквы и не является новой репликой чата)
    const mergedLines = [];
    for (const ln of rawLines) {
      const prev = mergedLines.length ? mergedLines[mergedLines.length - 1] : "";
      const isNewChatLine = /^(\d{1,3}:\s|\*{2,}|\[|<|—|- )/.test(ln);
      const prevEndsSentence = /[.!?…:]$/.test(prev);
      const startsContinuation = /^[a-zа-яё,;)]/.test(ln);
      if (prev && !isNewChatLine && !prevEndsSentence && startsContinuation) {
        mergedLines[mergedLines.length - 1] = `${prev} ${ln}`;
      } else {
        mergedLines.push(ln);
      }
    }
    const text = mergedLines.join("\n").trim();
    if (!text) return { empty: true };

    const norm = text
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
    if (!force && prevOrigNorm && norm === prevOrigNorm) return { unchanged: true };

    const tr = await translateLinesMultilingual(mergedLines, provider, targetLang);
    if (!tr || !tr.ok) return { error: (tr && tr.error) || "Ошибка перевода" };
    return { ok: true, original: text, translation: tr.translation, provider: tr.provider };
  });

  ipcMain.on("live-translate-repick", () => {
    if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) liveTranslatorWin.close();
    startScreenCapture({ captureMode: "live-translate" });
  });

  ipcMain.handle("fix-layout-text", async (_ev, { text, replaceInWindow = false, sourceHwnd = "" } = {}) => {
    const converted = getV42Tools().convertKeyboardLayout(text || "");
    if (!converted) return { ok: false };
    clipboardLastTextSig = converted;
    clipboard.writeText(converted);
    if (replaceInWindow) {
      await sendCtrlVToHwnd(sourceHwnd || "");
    }
    return { ok: true, text: converted };
  });

  ipcMain.handle("youtube-fetch-transcript", async (_ev, { url } = {}) => {
    return await getV42Tools().fetchYoutubeTranscript(url || "");
  });

  ipcMain.handle("save-table-xlsx", async (_ev, { tsvText, suggestedName } = {}) => {
    try {
      const clean = String(tsvText || "").trim();
      if (!clean) return { ok: false, error: "Таблица пуста" };
      const buf = buildXlsxBufferFromText(clean);
      const dt = new Date();
      const stamp = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}_${String(dt.getHours()).padStart(2, "0")}-${String(dt.getMinutes()).padStart(2, "0")}`;
      const defName = String(suggestedName || `Vektor_Table_${stamp}.xlsx`).replace(/[<>:"/\\|?*]/g, "_");
      const res = await dialog.showSaveDialog({
        title: "Сохранить таблицу в Excel (.xlsx)",
        defaultPath: path.join(app.getPath("desktop"), defName.endsWith(".xlsx") ? defName : `${defName}.xlsx`),
        filters: [{ name: "Таблица Excel (*.xlsx)", extensions: ["xlsx"] }]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      fs.writeFileSync(res.filePath, buf);
      try { shell.showItemInFolder(res.filePath); } catch (_) {}
      return { ok: true, filePath: res.filePath };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка сохранения .xlsx" };
    }
  });

  ipcMain.handle("rag-pick-sources", async (_ev, { mode = "folder", sessionId = "" } = {}) => {
    const props = mode === "folder" ? ["openDirectory"] : ["openFile", "multiSelections"];
    const res = await dialog.showOpenDialog({
      title: mode === "folder" ? "Выберите папку с документами / кодом для чата" : "Выберите документы (PDF, DOCX, XLSX, TXT, код)",
      properties: props,
      filters: mode === "folder" ? undefined : [
        { name: "Документы и код", extensions: ["pdf", "docx", "xlsx", "txt", "md", "csv", "json", "js", "ts", "py", "html", "css", "sql", "xml", "log", "cs", "cpp", "java", "go"] },
        { name: "Все файлы", extensions: ["*"] }
      ]
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true };
    return getV42Tools().indexRagPaths(res.filePaths, sessionId);
  });

  ipcMain.handle("rag-index-paths", (_ev, { paths = [], sessionId = "" } = {}) => {
    return getV42Tools().indexRagPaths(paths, sessionId);
  });

  ipcMain.handle("rag-search", (_ev, { sessionId = "", query = "", topK = 6 } = {}) => {
    return getV42Tools().searchRagSession(sessionId, query, topK);
  });

  ipcMain.handle("rag-clear", (_ev, { sessionId = "" } = {}) => {
    return getV42Tools().clearRagSession(sessionId);
  });

  // ==================== ЖИВАЯ НАГРУЗКА ПК ДЛЯ ЛОКАЛЬНЫХ ИИ ====================
  let prevCpuTotals = null;
  let nvidiaSmiAvailable = null;

  function sampleCpuPercent() {
    const cpus = os.cpus() || [];
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      const t = c.times || {};
      idle += Number(t.idle || 0);
      total += Number(t.user || 0) + Number(t.nice || 0) + Number(t.sys || 0) + Number(t.idle || 0) + Number(t.irq || 0);
    }
    let pct = 0;
    if (prevCpuTotals && total > prevCpuTotals.total) {
      const dIdle = idle - prevCpuTotals.idle;
      const dTot = total - prevCpuTotals.total;
      pct = Math.max(0, Math.min(100, Math.round((1 - dIdle / dTot) * 100)));
    }
    prevCpuTotals = { idle, total };
    return pct;
  }

  ipcMain.handle("pc-live-load", async () => {
    const cpuPct = sampleCpuPercent();
    const totalMem = os.totalmem() || 1;
    const freeMem = os.freemem() || 0;
    const usedMem = Math.max(0, totalMem - freeMem);
    const ramTotalGb = +(totalMem / (1024 ** 3)).toFixed(1);
    const ramUsedGb = +(usedMem / (1024 ** 3)).toFixed(1);
    const ramPct = Math.max(0, Math.min(100, Math.round((usedMem / totalMem) * 100)));

    let hasGpuLoad = false;
    let gpuPct = 0;
    let vramUsedGb = 0;
    let vramTotalGb = 0;

    if (nvidiaSmiAvailable !== false) {
      const out = await new Promise((resolve) => {
        try {
          execFile(
            "nvidia-smi",
            ["--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
            { windowsHide: true, timeout: 1400, maxBuffer: 64 * 1024 },
            (err, stdout) => resolve(err ? "" : String(stdout || "").trim())
          );
        } catch (_) {
          resolve("");
        }
      });
      if (out) {
        nvidiaSmiAvailable = true;
        const firstLine = out.split(/\r?\n/)[0] || "";
        const parts = firstLine.split(",").map((s) => parseFloat(s.trim()));
        if (parts.length >= 3 && Number.isFinite(parts[0]) && Number.isFinite(parts[2]) && parts[2] > 0) {
          hasGpuLoad = true;
          gpuPct = Math.max(0, Math.min(100, Math.round(parts[0])));
          vramUsedGb = +(parts[1] / 1024).toFixed(1);
          vramTotalGb = +(parts[2] / 1024).toFixed(1);
        }
      } else if (nvidiaSmiAvailable === null) {
        nvidiaSmiAvailable = false;
      }
    }

    return {
      ok: true,
      cpuPct,
      ramPct,
      ramUsedGb,
      ramTotalGb,
      hasGpuLoad,
      gpuPct,
      vramUsedGb,
      vramTotalGb
    };
  });

  // ==================== КАТАЛОГ И МЕНЕДЖЕР МОДЕЛЕЙ OLLAMA ====================
  let ollamaLibraryCache = { items: [], fetchedAt: 0 };
  const ollamaActivePulls = new Map();

  function decodeHtmlEntitiesSimple(s) {
    return String(s || "")
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, "\"")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ");
  }

  function isLocalOllamaUrl(url) {
    return /127\.0\.0\.1:11434|localhost:11434/i.test(String(url || ""));
  }

  function isValidOllamaModelTag(tag) {
    const s = String(tag || "").trim();
    if (!s || s.length > 120) return false;
    return /^[a-z0-9][a-z0-9._:/-]*$/i.test(s);
  }

  function ollamaTagMatches(a, b) {
    const x = String(a || "").trim().toLowerCase();
    const y = String(b || "").trim().toLowerCase();
    if (!x || !y) return false;
    return x === y || `${x}:latest` === y || x === `${y}:latest`;
  }

  function pruneLocalOllamaProviders(installedList = [], { ollamaRunning = false } = {}) {
    const before = Array.isArray(appConfig.customProviders) ? appConfig.customProviders : [];
    if (!before.length) return false;
    const installedNames = Array.isArray(installedList)
      ? installedList.map((m) => (typeof m === "string" ? m : String((m && m.name) || ""))).filter(Boolean)
      : [];
    const removedIds = new Set();
    const after = before.filter((p) => {
      if (!p || !isLocalOllamaUrl(p.apiUrl)) return true;
      const m = String(p.model || "").trim();
      // Явно невалидные строки (пробелы, кириллица, "ollama run ...") удаляем всегда
      if (!isValidOllamaModelTag(m)) {
        removedIds.add(`custom:${p.id}`);
        return false;
      }
      // Если Ollama запущена — оставляем только реально скачанные модели
      if (ollamaRunning) {
        const exists = installedNames.some((inst) => ollamaTagMatches(inst, m));
        if (!exists) {
          removedIds.add(`custom:${p.id}`);
          return false;
        }
      }
      return true;
    });
    if (removedIds.size === 0) return false;
    appConfig.customProviders = after;
    if (Array.isArray(appConfig.favoriteModels)) {
      appConfig.favoriteModels = appConfig.favoriteModels.filter((fid) => !removedIds.has(String(fid || "")));
    }
    if (removedIds.has(String(appConfig.agentModel || ""))) {
      appConfig.agentModel = DEFAULT_GEMINI_MODEL;
    }
    if (removedIds.has(String(appConfig.previousAgentModel || ""))) {
      appConfig.previousAgentModel = "";
    }
    saveConfig();
    broadcastConfigSnap();
    return true;
  }

  let _ollamaSyncCache = { at: 0, running: false, installed: [] };
  async function syncInstalledOllamaCustomProviders(force = false) {
    const now = Date.now();
    let local = _ollamaSyncCache;
    if (force || (now - _ollamaSyncCache.at > 4000)) {
      const fresh = await fetchLocalOllamaTags();
      _ollamaSyncCache = { at: Date.now(), running: fresh.running, installed: fresh.installed };
      local = _ollamaSyncCache;
    }
    pruneLocalOllamaProviders(local.installed, { ollamaRunning: local.running });
    return { running: local.running, installed: local.installed };
  }

  async function fetchLocalOllamaTags() {
    let running = false;
    const installed = [];
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 1400);
      const resp = await fetch("http://127.0.0.1:11434/api/tags", { signal: ctrl.signal });
      clearTimeout(tm);
      if (resp.ok) {
        running = true;
        const j = await resp.json().catch(() => null);
        if (j && Array.isArray(j.models)) {
          for (const m of j.models) {
            const name = String(m.name || "").trim();
            if (!name) continue;
            const sizeBytes = Number(m.size || 0);
            installed.push({
              name,
              sizeGb: sizeBytes > 0 ? +(sizeBytes / (1024 ** 3)).toFixed(2) : 0,
              modifiedAt: m.modified_at || ""
            });
          }
        }
      }
    } catch (_) {}
    return { running, installed };
  }

  ipcMain.handle("ollama-get-installed", async (_ev, { force } = {}) => {
    const local = await syncInstalledOllamaCustomProviders(Boolean(force));
    return { ok: true, running: local.running, installed: local.installed };
  });

  async function findOllamaExecutable() {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const progFiles = process.env.ProgramFiles || "C:\\Program Files";
    const guiCandidates = [
      path.join(localApp, "Programs", "Ollama", "ollama app.exe"),
      path.join(progFiles, "Ollama", "ollama app.exe")
    ];
    for (const p of guiCandidates) {
      try { if (fs.existsSync(p)) return { exe: p, args: [], isGui: true }; } catch (_) {}
    }
    const cliCandidates = [
      path.join(localApp, "Programs", "Ollama", "ollama.exe"),
      path.join(progFiles, "Ollama", "ollama.exe")
    ];
    for (const p of cliCandidates) {
      try { if (fs.existsSync(p)) return { exe: p, args: ["serve"], isGui: false }; } catch (_) {}
    }
    // Попробуем найти через where ollama (если установлена в нестандартную папку и прописана в PATH)
    try {
      const found = await new Promise((resolve) => {
        execFile("where.exe", ["ollama"], { windowsHide: true, timeout: 3000 }, (err, stdout) => {
          if (err || !stdout) return resolve("");
          const first = String(stdout).split(/\r?\n/).map((s) => s.trim()).find((s) => s && fs.existsSync(s));
          resolve(first || "");
        });
      });
      if (found) {
        const guiSibling = path.join(path.dirname(found), "ollama app.exe");
        if (fs.existsSync(guiSibling)) return { exe: guiSibling, args: [], isGui: true };
        return { exe: found, args: ["serve"], isGui: false };
      }
    } catch (_) {}
    return null;
  }

  ipcMain.handle("ollama-start-service", async () => {
    const pre = await fetchLocalOllamaTags();
    if (pre.running) {
      _ollamaSyncCache = { at: Date.now(), running: true, installed: pre.installed };
      pruneLocalOllamaProviders(pre.installed, { ollamaRunning: true });
      return { ok: true, alreadyRunning: true, running: true, installed: pre.installed };
    }
    const bin = await findOllamaExecutable();
    if (!bin) {
      return {
        ok: false,
        notInstalled: true,
        error: "Ollama не найдена на компьютере. Скачайте и установите её с ollama.com/download"
      };
    }
    try {
      const child = spawn(bin.exe, bin.args, {
        detached: true,
        stdio: "ignore",
        windowsHide: !bin.isGui
      });
      child.unref();
    } catch (e) {
      return { ok: false, error: `Не удалось запустить Ollama: ${(e && e.message) || e}` };
    }
    // Ждём до 10 секунд, пока локальный сервер 127.0.0.1:11434 поднимется
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const cur = await fetchLocalOllamaTags();
      if (cur.running) {
        _ollamaSyncCache = { at: Date.now(), running: true, installed: cur.installed };
        pruneLocalOllamaProviders(cur.installed, { ollamaRunning: true });
        return { ok: true, running: true, installed: cur.installed };
      }
    }
    return {
      ok: false,
      error: "Ollama запускается слишком долго. Проверьте иконку 🦙 в трее и нажмите «Обновить» через пару секунд."
    };
  });

  ipcMain.on("open-ollama-library", () => {
    openOllamaLibraryWindow();
  });

  ipcMain.handle("ollama-library-fetch", async (_ev, { force } = {}) => {
    const localPromise = fetchLocalOllamaTags();
    let items = ollamaLibraryCache.items;
    let fetchError = "";

    if (force || !items.length || (Date.now() - ollamaLibraryCache.fetchedAt > 10 * 60 * 1000)) {
      try {
        const ctrl = new AbortController();
        const tm = setTimeout(() => ctrl.abort(), 15000);
        const r = await fetch("https://ollama.com/library", {
          headers: { "User-Agent": `VektorAI/${app.getVersion()}` },
          signal: ctrl.signal
        });
        clearTimeout(tm);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const html = await r.text();
        const blocks = html.split(/<li\s+class="flex items-baseline border-b/i).slice(1);
        const parsed = [];
        for (const raw of blocks) {
          const li = raw.split("</li>")[0] || "";
          const nameM = li.match(/href="\/library\/([^"]+)"/);
          if (!nameM) continue;
          const name = decodeHtmlEntitiesSimple(nameM[1]).trim();
          const descM = li.match(/<p[^>]*class="[^"]*max-w-lg[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
          const desc = descM ? decodeHtmlEntitiesSimple(descM[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : "";
          const caps = [...li.matchAll(/bg-indigo-50[^>]*>([^<]+)</gi)].map((m) => decodeHtmlEntitiesSimple(m[1]).trim().toLowerCase()).filter(Boolean);
          const sizes = [...li.matchAll(/bg-\[#ddf4ff\][^>]*>([^<]+)</gi)].map((m) => decodeHtmlEntitiesSimple(m[1]).trim()).filter(Boolean);
          const hasCloud = /bg-cyan-50[^>]*>\s*cloud\s*</i.test(li);
          const cloudOnly = hasCloud && sizes.length === 0;
          parsed.push({
            name,
            desc,
            caps: Array.from(new Set(caps)),
            sizes: Array.from(new Set(sizes)),
            hasCloud,
            cloudOnly,
            url: `https://ollama.com/library/${encodeURIComponent(name)}`
          });
        }
        if (parsed.length) {
          items = parsed;
          ollamaLibraryCache = { items: parsed, fetchedAt: Date.now() };
        }
      } catch (e) {
        fetchError = (e && e.message) || "Не удалось загрузить ollama.com/library";
      }
    }

    const local = await localPromise;
    _ollamaSyncCache = { at: Date.now(), running: local.running, installed: local.installed };
    pruneLocalOllamaProviders(local.installed, { ollamaRunning: local.running });
    return {
      ok: true,
      items,
      fetchError,
      ollamaRunning: local.running,
      installed: local.installed,
      activePulls: Array.from(ollamaActivePulls.keys())
    };
  });

  ipcMain.handle("ollama-pull-model", async (ev, { model } = {}) => {
    const tag = String(model || "").trim();
    if (!tag) return { ok: false, error: "Не указана модель" };
    if (ollamaActivePulls.has(tag)) return { ok: false, error: "Модель уже скачивается..." };

    const sendProg = (payload) => {
      const msg = { model: tag, ...payload };
      try { if (ev.sender && !ev.sender.isDestroyed()) ev.sender.send("ollama-pull-progress", msg); } catch (_) {}
      try {
        if (ollamaLibraryWin && !ollamaLibraryWin.isDestroyed() && ollamaLibraryWin.webContents !== ev.sender) {
          ollamaLibraryWin.webContents.send("ollama-pull-progress", msg);
        }
      } catch (_) {}
    };

    const ctrl = new AbortController();
    ollamaActivePulls.set(tag, ctrl);
    sendProg({ phase: "starting", status: "Подключение к Ollama...", percent: 0 });
    try {
      const resp = await fetch("http://127.0.0.1:11434/api/pull", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: tag, stream: true }),
        signal: ctrl.signal
      });
      if (!resp.ok || !resp.body) {
        const errTxt = await resp.text().catch(() => "");
        throw new Error(errTxt || `Ollama ответила HTTP ${resp.status}`);
      }
      const reader = resp.body.getReader();
      const dec = new TextDecoder("utf-8");
      let buf = "";
      let lastEmit = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          let obj = null;
          try { obj = JSON.parse(line); } catch (_) {}
          if (!obj) continue;
          if (obj.error) throw new Error(obj.error);
          const total = Number(obj.total || 0);
          const completed = Number(obj.completed || 0);
          const now = Date.now();
          if (now - lastEmit > 140 || obj.status === "success" || (total > 0 && completed >= total)) {
            lastEmit = now;
            sendProg({
              phase: obj.status === "success" ? "done" : "downloading",
              status: String(obj.status || "Загрузка..."),
              percent: total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0,
              completedMb: completed > 0 ? +(completed / (1024 * 1024)).toFixed(1) : 0,
              totalMb: total > 0 ? +(total / (1024 * 1024)).toFixed(1) : 0
            });
          }
        }
      }
      sendProg({ phase: "done", status: "Готово!", percent: 100 });
      const local = await fetchLocalOllamaTags();
      return { ok: true, model: tag, installed: local.installed };
    } catch (e) {
      const aborted = ctrl.signal.aborted;
      const rawMsg = (e && e.message) ? String(e.message) : "";
      const friendlyErr = /manifest.*file does not exist|file does not exist/i.test(rawMsg)
        ? "Эта модель не имеет локальных файлов для скачивания (доступна только в облаке Ollama Cloud или требуется другой тег размера)."
        : (rawMsg || "Не удалось скачать модель (проверьте, запущена ли Ollama)");
      const msg = aborted ? "Скачивание отменено" : friendlyErr;
      sendProg({ phase: aborted ? "aborted" : "error", status: msg, error: msg });
      return { ok: false, aborted, error: msg };
    } finally {
      ollamaActivePulls.delete(tag);
    }
  });

  ipcMain.on("ollama-pull-abort", (_ev, { model } = {}) => {
    const tag = String(model || "").trim();
    const ctrl = ollamaActivePulls.get(tag);
    if (ctrl) {
      try { ctrl.abort(); } catch (_) {}
      ollamaActivePulls.delete(tag);
    }
  });

  ipcMain.handle("ollama-delete-model", async (_ev, { model } = {}) => {
    const tag = String(model || "").trim();
    if (!tag) return { ok: false, error: "Не указана модель" };
    try {
      const resp = await fetch("http://127.0.0.1:11434/api/delete", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: tag })
      });
      if (!resp.ok) {
        const t = await resp.text().catch(() => "");
        throw new Error(t || `HTTP ${resp.status}`);
      }
      // Убираем удалённую модель из привязанных customProviders, звёздочек (favoriteModels) и активного выбора
      const before = Array.isArray(appConfig.customProviders) ? appConfig.customProviders : [];
      const removedIds = new Set();
      const after = before.filter((p) => {
        const isLocal = /127\.0\.0\.1:11434|localhost:11434/i.test(String(p.apiUrl || ""));
        const mLow = String(p.model || "").trim().toLowerCase();
        const tagLow = tag.toLowerCase();
        const same = mLow === tagLow || `${mLow}:latest` === tagLow || mLow === `${tagLow}:latest`;
        if (isLocal && same) {
          removedIds.add(`custom:${p.id}`);
          return false;
        }
        return true;
      });
      if (removedIds.size > 0) {
        appConfig.customProviders = after;
        if (Array.isArray(appConfig.favoriteModels)) {
          appConfig.favoriteModels = appConfig.favoriteModels.filter((fid) => !removedIds.has(String(fid || "")));
        }
        if (removedIds.has(String(appConfig.agentModel || ""))) {
          appConfig.agentModel = DEFAULT_GEMINI_MODEL;
        }
        if (removedIds.has(String(appConfig.previousAgentModel || ""))) {
          appConfig.previousAgentModel = "";
        }
        saveConfig();
        broadcastConfigSnap();
      }
      const local = await fetchLocalOllamaTags();
      return { ok: true, model: tag, installed: local.installed };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось удалить модель" };
    }
  });

  ipcMain.handle("ollama-unload-model", async (_ev, { model } = {}) => {
    const tag = String(model || "").trim();
    if (!tag) return { ok: false, error: "Не указана модель" };
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 5000);
      const resp = await fetch("http://127.0.0.1:11434/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: tag, keep_alive: 0 }),
        signal: ctrl.signal
      });
      clearTimeout(tm);
      if (!resp.ok) {
        const t = await resp.text().catch(() => "");
        throw new Error(t || `HTTP ${resp.status}`);
      }
      return { ok: true, model: tag };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось выгрузить модель" };
    }
  });

  ipcMain.handle("ollama-benchmark-model", async (_ev, { model } = {}) => {
    const tag = String(model || "").trim();
    if (!tag) return { ok: false, error: "Не указана модель" };
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 50000);
      const t0 = Date.now();
      const resp = await fetch("http://127.0.0.1:11434/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: tag,
          prompt: "Count from 1 to 20 separated by commas.",
          stream: false,
          options: { num_predict: 28, temperature: 0 }
        }),
        signal: ctrl.signal
      });
      clearTimeout(tm);
      if (!resp.ok) {
        const t = await resp.text().catch(() => "");
        throw new Error(t || `HTTP ${resp.status}`);
      }
      const j = await resp.json();
      const evalCount = Number(j.eval_count || 0);
      const evalNs = Number(j.eval_duration || 0);
      const loadNs = Number(j.load_duration || 0);
      const tps = evalCount > 0 && evalNs > 0 ? +(evalCount / (evalNs / 1e9)).toFixed(1) : 0;
      const loadSec = loadNs > 0 ? +(loadNs / 1e9).toFixed(2) : +((Date.now() - t0) / 1000).toFixed(2);
      return { ok: true, model: tag, tps, evalCount, loadSec };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось выполнить замер (проверьте, запущена ли Ollama)" };
    }
  });

  ipcMain.handle("api-keys-fetch-custom-models", async (_ev, { apiUrl = "", apiKey = "" } = {}) => {
    let rawUrl = String(apiUrl || "").trim();
    const key = String(apiKey || "").trim();
    if (!rawUrl) return { ok: false, error: "Сначала укажите URL API (например https://api.xingchiapi.com)." };
    if (!/^https?:\/\//i.test(rawUrl)) rawUrl = "https://" + rawUrl;
    let parsed;
    try { parsed = new URL(rawUrl); } catch (_) {
      return { ok: false, error: "Некорректный URL." };
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    let modelsUrl = "";
    let chatUrl = "";
    if (/\/v1\/chat\/completions$/i.test(cleanPath)) {
      modelsUrl = `${parsed.origin}${cleanPath.replace(/\/chat\/completions$/i, "/models")}`;
      chatUrl = `${parsed.origin}${cleanPath}`;
    } else if (/\/chat\/completions$/i.test(cleanPath)) {
      modelsUrl = `${parsed.origin}${cleanPath.replace(/\/chat\/completions$/i, "/models")}`;
      chatUrl = `${parsed.origin}${cleanPath}`;
    } else if (/\/v1$/i.test(cleanPath)) {
      modelsUrl = `${parsed.origin}${cleanPath}/models`;
      chatUrl = `${parsed.origin}${cleanPath}/chat/completions`;
    } else if (/\/v1\/models$/i.test(cleanPath)) {
      modelsUrl = `${parsed.origin}${cleanPath}`;
      chatUrl = `${parsed.origin}${cleanPath.replace(/\/models$/i, "/chat/completions")}`;
    } else {
      modelsUrl = `${parsed.origin}${cleanPath}/v1/models`;
      chatUrl = `${parsed.origin}${cleanPath}/v1/chat/completions`;
    }
    try {
      const headers = { Accept: "application/json" };
      if (key) headers.Authorization = `Bearer ${key}`;
      const resp = await fetch(modelsUrl, { headers, signal: AbortSignal.timeout(12000) });
      const txt = await resp.text();
      if (!resp.ok) {
        return { ok: false, error: `HTTP ${resp.status}: ${txt.slice(0, 180)}`, modelsUrl, chatUrl };
      }
      let json = null;
      try { json = JSON.parse(txt); } catch (_) {}
      const list = Array.isArray(json && json.data)
        ? json.data
        : (Array.isArray(json && json.models) ? json.models : (Array.isArray(json) ? json : []));
      const ids = [...new Set(
        list.map((m) => (typeof m === "string" ? m : String((m && (m.id || m.name)) || ""))).filter(Boolean)
      )].sort((a, b) => a.localeCompare(b));
      if (!ids.length) {
        return { ok: false, error: "Сервер ответил OK, но список моделей пуст.", modelsUrl, chatUrl };
      }
      return { ok: true, models: ids, modelsUrl, chatUrl };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось подключиться к /v1/models", modelsUrl, chatUrl };
    }
  });

  ipcMain.handle("api-keys-upsert-custom", async (_ev, payload = {}) => {
    const name = String(payload.name || "").trim();
    const apiUrl = String(payload.apiUrl || "").trim();
    let model = String(payload.model || "").trim();
    const apiKey = String(payload.apiKey || "").trim();
    if (!name || !apiUrl || !model) {
      return { ok: false, error: "Заполните название, URL API и ID модели." };
    }
    if (isLocalOllamaUrl(apiUrl)) {
      if (!isValidOllamaModelTag(model)) {
        return {
          ok: false,
          error: "Некорректное имя модели Ollama. Выберите реально скачанную модель из списка (без «ollama run» и кириллицы)."
        };
      }
      const local = await fetchLocalOllamaTags();
      _ollamaSyncCache = { at: Date.now(), running: local.running, installed: local.installed };
      pruneLocalOllamaProviders(local.installed, { ollamaRunning: local.running });
      if (!local.running) {
        return {
          ok: false,
          error: "Ollama не запущена. Запустите Ollama и сначала скачайте модель через «📚 Посмотреть модели»."
        };
      }
      const matched = (local.installed || []).find((m) => ollamaTagMatches(m.name, model));
      if (!matched) {
        return {
          ok: false,
          error: `Модель «${model}» не скачана в Ollama. Выберите установленную модель или скачайте её в «📚 Посмотреть модели».`
        };
      }
      model = matched.name;
    }
    const list = dedupeCustomProvidersList(appConfig.customProviders);
    const normUrl = apiUrl.replace(/\/+$/, "").toLowerCase();
    const normModel = model.toLowerCase();
    let existingIdx = payload.id ? list.findIndex((p) => p.id === payload.id) : -1;
    if (existingIdx < 0) {
      existingIdx = list.findIndex(
        (p) => String(p.apiUrl || "").trim().replace(/\/+$/, "").toLowerCase() === normUrl &&
               String(p.model || "").trim().toLowerCase() === normModel
      );
    }
    if (existingIdx >= 0) {
      const prev = list[existingIdx];
      if (payload.backupOld && prev.apiKey && prev.apiKey !== apiKey) {
        pushKeyBackup({ kind: "custom", name: prev.name, apiUrl: prev.apiUrl, model: prev.model, apiKey: prev.apiKey, reason: "edit" });
      }
      list[existingIdx] = { ...prev, name, apiUrl, model, apiKey };
    } else {
      const id = `cp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      list.push({ id, name, apiUrl, model, apiKey });
    }
    appConfig.customProviders = dedupeCustomProvidersList(list);
    saveConfig();
    broadcastConfigSnap();
    return buildApiKeysState();
  });

  ipcMain.handle("api-keys-delete-custom", (_ev, { id, saveBackup } = {}) => {
    const list = Array.isArray(appConfig.customProviders) ? [...appConfig.customProviders] : [];
    const idx = list.findIndex((p) => p.id === id);
    if (idx >= 0) {
      const prev = list[idx];
      if (saveBackup) {
        pushKeyBackup({ kind: "custom", name: prev.name, apiUrl: prev.apiUrl, model: prev.model, apiKey: prev.apiKey || "(без ключа)", reason: "delete" });
      }
      list.splice(idx, 1);
      appConfig.customProviders = list;
      const deadId = `custom:${id}`;
      if (Array.isArray(appConfig.favoriteModels)) {
        appConfig.favoriteModels = appConfig.favoriteModels.filter((fid) => String(fid || "") !== deadId);
      }
      if (appConfig.agentModel === deadId) {
        appConfig.agentModel = DEFAULT_GEMINI_MODEL;
      }
      if (appConfig.previousAgentModel === deadId) {
        appConfig.previousAgentModel = "";
      }
      saveConfig();
      broadcastConfigSnap();
    }
    return buildApiKeysState();
  });

  ipcMain.handle("api-keys-restore-backup", (_ev, { backupId } = {}) => {
    const backups = Array.isArray(appConfig.savedKeyBackups) ? [...appConfig.savedKeyBackups] : [];
    const idx = backups.findIndex((b) => b.backupId === backupId);
    if (idx < 0) return { ok: false, error: "Резервная копия не найдена." };
    const b = backups[idx];
    if (b.kind === "routerai") {
      appConfig.deepseekApiKey = b.apiKey;
      routerBalanceCache = { value: null, updatedAt: 0 };
      fetchRouterBalance(true);
    } else if (b.kind === "google") {
      appConfig.geminiApiKey = b.apiKey;
      appConfig.googleKeyDeclined = false;
    } else if (b.kind === "custom") {
      const id = `cp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      appConfig.customProviders = [
        ...(appConfig.customProviders || []),
        { id, name: b.name || "Свой провайдер", apiUrl: b.apiUrl || "", model: b.model || "", apiKey: b.apiKey === "(без ключа)" ? "" : b.apiKey }
      ];
    }
    backups.splice(idx, 1);
    appConfig.savedKeyBackups = backups;
    saveConfig();
    broadcastConfigSnap();
    return buildApiKeysState();
  });

  ipcMain.handle("api-keys-remove-backup", (_ev, { backupId } = {}) => {
    appConfig.savedKeyBackups = (appConfig.savedKeyBackups || []).filter((b) => b.backupId !== backupId);
    saveConfig();
    return buildApiKeysState();
  });

  ipcMain.handle("api-keys-export-file", async (_ev, { fileName, content } = {}) => {
    const parentWin = modelsCatalogWin && !modelsCatalogWin.isDestroyed() ? modelsCatalogWin : undefined;
    const res = await dialog.showSaveDialog(parentWin, {
      title: "Сохранить резервную копию API-ключа",
      defaultPath: path.join(app.getPath("desktop"), fileName || "api-key-backup.txt"),
      filters: [{ name: "Текстовый файл (*.txt)", extensions: ["txt"] }]
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    try {
      fs.writeFileSync(res.filePath, String(content || ""), "utf8");
      return { ok: true, filePath: res.filePath };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Ошибка сохранения файла" };
    }
  });

  ipcMain.on("open-models-catalog", () => {
    openModelsCatalogWindow();
  });

  ipcMain.on("open-settings", (_ev, tab = "general") => {
    openSettingsWindow(tab || "general");
  });

  ipcMain.on("open-balance-history", () => {
    openBalanceHistoryWindow();
  });

  ipcMain.on("open-logs-folder", () => {
    openLogsFolder();
  });

  ipcMain.on("restart-app", () => {
    restartApplication();
  });

  ipcMain.handle("get-user-data-overview", () => getUserDataOverview());

  ipcMain.handle("open-data-path", (_ev, { targetPath } = {}) => {
    if (!targetPath || !fs.existsSync(targetPath)) return { ok: false, error: "Путь ещё не создан" };
    try {
      const st = fs.statSync(targetPath);
      if (st.isDirectory()) shell.openPath(targetPath);
      else shell.showItemInFolder(targetPath);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle("uninstall-app", async (_ev, { mode = "wipe" } = {}) => uninstallApplication(mode));

  ipcMain.handle("get-models-catalog", async (_ev, { force } = {}) => {
    const [, catalog] = await Promise.all([
      syncInstalledOllamaCustomProviders(Boolean(force)),
      fetchRouterModelsCatalog(Boolean(force))
    ]);
    return catalog;
  });

  ipcMain.handle("select-agent-model", (_ev, { modelId } = {}) => {
    if (!modelId || typeof modelId !== "string") return { ok: false };
    const nextM = modelId.trim();
    if (nextM && appConfig.agentModel && appConfig.agentModel !== nextM) {
      appConfig.previousAgentModel = appConfig.agentModel;
    }
    appConfig.agentModel = nextM;
    saveConfig();
    syncPriceMonitorOnModelChange();
    broadcastToAllWindows("config-updated", {
      agentModel: appConfig.agentModel,
      previousAgentModel: appConfig.previousAgentModel || "",
      hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
      hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
      googleModels: getEnabledGoogleModelsForUi(),
      pcAgentEnabled: appConfig.pcAgentEnabled !== false,
      favoriteModels: getFavoriteModelsList()
    });
    return { ok: true, agentModel: appConfig.agentModel, previousAgentModel: appConfig.previousAgentModel || "" };
  });

  ipcMain.handle("toggle-favorite-model", (_ev, { modelId } = {}) => {
    const norm = normalizeFavoriteModelId(modelId);
    if (!norm) return { ok: false, favoriteModels: getFavoriteModelsList() };
    const cur = getFavoriteModelsList();
    const idx = cur.indexOf(norm);
    let action = "";
    if (idx >= 0) {
      cur.splice(idx, 1);
      action = "removed";
    } else {
      if (cur.length >= MAX_FAVORITE_MODELS) {
        return { ok: false, limitReached: true, max: MAX_FAVORITE_MODELS, favoriteModels: cur };
      }
      cur.push(norm);
      action = "added";
    }
    appConfig.favoriteModels = cur;
    saveConfig();
    broadcastToAllWindows("config-updated", {
      favoriteModels: cur
    });
    notifyPriceMonitorWindow();
    return { ok: true, action, max: MAX_FAVORITE_MODELS, favoriteModels: cur };
  });

  ipcMain.on("open-external", (_ev, { url }) => {
    if (url && (/^https?:\/\//i.test(url) || /^ms-settings:[a-z0-9_-]+$/i.test(url))) {
      shell.openExternal(url);
    }
  });

  ipcMain.on("copy-text", (_ev, { text }) => {
    if (typeof text === "string") clipboard.writeText(text);
  });

  ipcMain.handle("copy-image-data-url", (_ev, { dataUrl } = {}) => {
    try {
      const img = nativeImage.createFromDataURL(String(dataUrl || ""));
      if (!img || img.isEmpty()) return { ok: false, error: "Пустое изображение" };
      clipboard.writeImage(img);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка копирования" };
    }
  });

  ipcMain.handle("save-screenshot-file", (_ev, { dataUrl } = {}) => {
    try {
      if (!dataUrl || typeof dataUrl !== "string") return { ok: false, error: "Пустое изображение" };
      const dir = getScreenshotSaveDir();
      fs.mkdirSync(dir, { recursive: true });
      const now = new Date();
      const pad2 = (n) => String(n).padStart(2, "0");
      const name = `Vektor_${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}_${pad2(now.getHours())}-${pad2(now.getMinutes())}-${pad2(now.getSeconds())}.png`;
      const filePath = path.join(dir, name);
      const m = dataUrl.match(/^data:image\/[^;]+;base64,(.+)$/);
      const buf = m ? Buffer.from(m[1], "base64") : nativeImage.createFromDataURL(dataUrl).toPNG();
      if (!buf || !buf.length) return { ok: false, error: "Не удалось закодировать PNG" };
      fs.writeFileSync(filePath, buf);
      const cursor = screen.getCursorScreenPoint();
      const activeDisp = screen.getDisplayNearestPoint(cursor);
      showSilentScreenshotToast(activeDisp, "Скриншот сохранён");
      return { ok: true, filePath, fileName: name };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Ошибка сохранения" };
    }
  });

  ipcMain.handle("pick-screenshot-dir", async (ev) => {
    try {
      const parentWin = BrowserWindow.fromWebContents(ev.sender);
      const res = await dialog.showOpenDialog(parentWin || undefined, {
        title: "Выберите папку для сохранения скриншотов",
        defaultPath: getScreenshotSaveDir(),
        properties: ["openDirectory", "createDirectory"]
      });
      if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
      appConfig.screenshotSaveDir = res.filePaths[0];
      saveConfig();
      return { ok: true, dir: appConfig.screenshotSaveDir };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Ошибка выбора папки" };
    }
  });

  ipcMain.handle("open-screenshot-dir", async () => {
    try {
      const dir = getScreenshotSaveDir();
      fs.mkdirSync(dir, { recursive: true });
      await shell.openPath(dir);
      return { ok: true, dir };
    } catch (_) {
      return { ok: false };
    }
  });

  ipcMain.handle("pick-workspace-dir", async (ev) => {
    try {
      const parentWin = BrowserWindow.fromWebContents(ev.sender);
      const res = await dialog.showOpenDialog(parentWin || undefined, {
        title: "Выберите рабочую папку для этого чата",
        defaultPath: app.getPath("desktop"),
        properties: ["openDirectory", "createDirectory"]
      });
      if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
      const dir = path.resolve(res.filePaths[0]);
      return { ok: true, path: dir, name: path.basename(dir) || dir };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Ошибка выбора папки" };
    }
  });

  ipcMain.handle("validate-workspace-dir", async (_ev, { dirPath } = {}) => {
    try {
      let raw = String(dirPath || "").trim().replace(/^["']|["']$/g, "");
      if (/^file:\/\//i.test(raw)) {
        try {
          raw = decodeURIComponent(raw.replace(/^file:\/+/i, "")).replace(/\//g, "\\");
          if (/^\\[a-zA-Z]:\\/.test(raw)) raw = raw.slice(1);
        } catch (_) {}
      }
      if (!raw || !fs.existsSync(raw)) return { ok: false, error: "Папка не найдена" };
      const st = fs.statSync(raw);
      const dir = st.isDirectory() ? path.resolve(raw) : path.dirname(path.resolve(raw));
      return { ok: true, path: dir, name: path.basename(dir) || dir, fromFile: !st.isDirectory() };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось открыть папку" };
    }
  });

  ipcMain.handle("save-code-snippet", async (ev, { code, lang, suggestedName } = {}) => {
    try {
      const extMap = {
        python: "py", py: "py", javascript: "js", js: "js", typescript: "ts", ts: "ts",
        html: "html", css: "css", json: "json", yaml: "yaml", yml: "yaml",
        cpp: "cpp", "c++": "cpp", c: "c", ino: "ino", arduino: "ino",
        csharp: "cs", cs: "cs", java: "java", go: "go", rust: "rs", rs: "rs",
        php: "php", ruby: "rb", sql: "sql", bash: "sh", sh: "sh",
        powershell: "ps1", ps1: "ps1", bat: "bat", cmd: "cmd", xml: "xml",
        markdown: "md", md: "md", lua: "lua", txt: "txt"
      };
      const ext = extMap[String(lang || "").toLowerCase().trim()] || "txt";
      const baseName = String(suggestedName || `snippet.${ext}`).replace(/[<>:"/\\|?*]+/g, "_");
      const defaultPath = path.join(app.getPath("downloads"), baseName);
      const win = BrowserWindow.fromWebContents(ev.sender);
      const res = await dialog.showSaveDialog(win || undefined, {
        title: "Сохранить код",
        defaultPath,
        filters: [
          { name: `Файл кода (*.${ext})`, extensions: [ext] },
          { name: "Все файлы (*.*)", extensions: ["*"] }
        ]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      fs.writeFileSync(res.filePath, String(code || ""), "utf8");
      return { ok: true, path: res.filePath };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка сохранения" };
    }
  });

  ipcMain.handle("read-clipboard-text", () => {
    try {
      return clipboard.readText() || "";
    } catch (_) {
      return "";
    }
  });

  ipcMain.on("open-card", (ev, payload) => {
    const srcWin = BrowserWindow.fromWebContents(ev.sender);
    if (srcWin === toolbarWin) closeToolbarWindow();
    openCardWindow(payload, srcWin !== toolbarWin ? srcWin : null);
  });

  ipcMain.on("window-minimize-self", (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return;
    try { win.minimize(); } catch (_) {}
  });

  ipcMain.handle("app-check-updates", async (_ev, { manual = true } = {}) => checkForAppUpdates({ manual: Boolean(manual) }));
  ipcMain.handle("app-download-install-update", async () => downloadAndInstallAppUpdate());
  ipcMain.handle("app-launch-downloaded-update", async () => {
    if (!lastDownloadedUpdatePath || !fs.existsSync(lastDownloadedUpdatePath)) {
      return { ok: false, error: "Файл установщика не найден. Нажмите «Скачать обновление» ещё раз." };
    }
    try {
      const err = await shell.openPath(lastDownloadedUpdatePath);
      if (err) return { ok: false, error: err };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось запустить установщик" };
    }
  });
  ipcMain.handle("app-show-downloaded-update", () => {
    if (!lastDownloadedUpdatePath || !fs.existsSync(lastDownloadedUpdatePath)) return { ok: false };
    try { shell.showItemInFolder(lastDownloadedUpdatePath); return { ok: true }; } catch (_) { return { ok: false }; }
  });
  ipcMain.handle("telemetry-get-meta", () => ({
    isDevReceiver: IS_DEV_LOG_RECEIVER,
    appVersion: app.getVersion(),
    releasesRepo: GITHUB_RELEASES_REPO,
    autoSendErrorLogs: appConfig.autoSendErrorLogs !== false,
    latestUpdate: latestAvailableUpdate,
    testerUnreadCount,
    devUnreadCountTotal
  }));

  ipcMain.on("open-tester-manager", () => openTesterManagerWindow());
  ipcMain.on("open-dev-chat", () => {
    if (!IS_DEV_LOG_RECEIVER && appConfig.autoSendErrorLogs === false) return;
    openDevChatWindow();
  });
  ipcMain.on("open-price-monitor", () => openPriceMonitorWindow());
  ipcMain.handle("price-monitor-get", async () => {
    const st = loadDevPriceMonitorState();
    if (!st.lastCheckedAt) return await checkRouterAiPrices({ manual: false });
    return getDevPricePayload();
  });
  ipcMain.handle("price-monitor-refresh", async () => {
    return await checkRouterAiPrices({ manual: true });
  });
  ipcMain.handle("price-monitor-reset-baseline", async () => {
    const st = loadDevPriceMonitorState();
    const primaryId = getPrimaryMonitoredModelId();
    const trackedModels = getTrackedPriceModels();
    const nowIso = new Date().toISOString();
    st.baseline = {};
    for (const item of trackedModels) {
      const c = st.current && st.current[item.id];
      if (c && c.available) {
        st.baseline[item.id] = { inRub: c.inRub, outRub: c.outRub, cacheRub: c.cacheRub, setAt: nowIso };
      }
    }
    st.lastAlertedPriceKey = "";
    st.hasUnreadAlert = false;
    const prim = st.current && st.current[primaryId];
    pushDevPriceEvent(
      st,
      "info",
      prim && prim.available
        ? `Новая базовая цена зафиксирована вручную: ${prim.inRub.toFixed(2)} / ${prim.outRub.toFixed(2)} ₽ за 1M.`
        : "Базовая цена сброшена."
    );
    saveDevPriceMonitorState(st);
    updateTrayMenu();
    notifyPriceMonitorWindow();
    return getDevPricePayload();
  });
  ipcMain.handle("price-monitor-set-threshold", async (_ev, { pct = 15 } = {}) => {
    const st = loadDevPriceMonitorState();
    const val = Math.max(5, Math.min(200, Math.round(Number(pct) || 15)));
    st.alertThresholdPct = val;
    st.lastAlertedPriceKey = "";
    saveDevPriceMonitorState(st);
    notifyPriceMonitorWindow();
    return getDevPricePayload();
  });
  ipcMain.handle("price-monitor-clear-alert", async () => {
    const st = loadDevPriceMonitorState();
    if (st.hasUnreadAlert) {
      st.hasUnreadAlert = false;
      saveDevPriceMonitorState(st);
      updateTrayMenu();
    }
    return { ok: true };
  });
  ipcMain.handle("testers-get-overview", async (_ev, { forceRelease = false } = {}) => fetchAllTestersOverview(Boolean(forceRelease)));
  ipcMain.handle("testers-rename", async (_ev, { testerId = "", customName = "" } = {}) => {
    const tid = String(testerId || "").trim();
    if (!tid) return { ok: false, error: "Не указан тестер" };
    const clean = String(customName || "").trim().slice(0, 48);
    const cur = await ghReadJsonFile("testers/_nicknames.json");
    const map = (cur.exists && cur.data && typeof cur.data === "object") ? { ...cur.data } : { ...(appConfig.testerNicknames || {}) };
    if (clean) map[tid] = clean;
    else delete map[tid];
    appConfig.testerNicknames = map;
    saveConfig();
    const wr = await ghWriteJsonFile("testers/_nicknames.json", map, `rename tester ${tid}`, cur.sha || "");
    return { ok: true, savedRemote: Boolean(wr && wr.ok), customName: clean };
  });
  ipcMain.handle("testers-delete", async (_ev, { testerId = "" } = {}) => {
    return await deleteTesterFromRemote(testerId);
  });
  ipcMain.handle("testers-set-chat-status", async (_ev, { testerId = "", status = "pending" } = {}) => {
    return await setTesterChatStatus(testerId, status);
  });
  ipcMain.handle("testers-get-attachment", async (_ev, { remotePath = "", mime = "application/octet-stream", name = "file", saveToDisk = false } = {}) => {
    if (!IS_DEV_LOG_RECEIVER) return { ok: false, error: "Доступно только разработчику" };
    const r = await ghReadBinaryFile(remotePath);
    if (!r.ok) return r;
    if (saveToDisk) {
      try {
        const safeName = path.basename(String(name || "attachment")).replace(/[^a-zA-Z0-9._-]/g, "_") || "attachment";
        const picked = await dialog.showSaveDialog(testerManagerWin || null, {
          title: "Сохранить вложение из чата",
          defaultPath: path.join(app.getPath("downloads"), safeName)
        });
        if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
        fs.writeFileSync(picked.filePath, Buffer.from(r.base64, "base64"));
        return { ok: true, savedPath: picked.filePath };
      } catch (e) {
        return { ok: false, error: (e && e.message) || "Не удалось сохранить файл" };
      }
    }
    return { ok: true, dataUrl: `data:${mime};base64,${r.base64}` };
  });
  ipcMain.handle("testers-send-dev-msg", async (_ev, { testerId = "", text = "" } = {}) => {
    return await appendChatMessage(String(testerId || "").trim(), "dev", text);
  });
  ipcMain.handle("testers-mark-read", (_ev, { testerId = "", lastMsgId = "" } = {}) => {
    if (testerId && lastMsgId) {
      appConfig.devChatReadIds = appConfig.devChatReadIds || {};
      appConfig.devChatReadIds[testerId] = lastMsgId;
      saveConfig();
    }
    return { ok: true };
  });
  ipcMain.handle("dev-chat-load", async () => {
    const loaded = await loadTesterChatState();
    const { testerId, messages, chatStatus } = loaded;
    if (messages.length) {
      appConfig.testerChatReadId = messages[messages.length - 1].id;
      saveConfig();
      if (testerUnreadCount > 0) {
        testerUnreadCount = 0;
        updateTrayMenu();
      }
    }
    return { ok: Boolean(loaded.ok), testerId, chatStatus, messages, error: loaded.error };
  });
  ipcMain.handle("dev-chat-send", async (_ev, { text = "", attachment = null } = {}) => {
    if (!IS_DEV_LOG_RECEIVER && appConfig.autoSendErrorLogs === false) {
      return { ok: false, error: "Включите функцию «Отправлять обезличенную диагностику и логи ошибок разработчику» в Настройках → Основные, чтобы писать разработчику." };
    }
    const testerId = getStableTesterId();
    const res = await appendChatMessage(testerId, "tester", text, attachment);
    // Не создаём одновременную гонку POST-запросов на релей во время отправки вложения — обновляем статус после
    setTimeout(() => { try { pushTesterHeartbeat(true); } catch (_) {} }, 1200);
    return res;
  });
  ipcMain.handle("dev-chat-mark-read", (_ev, { lastMsgId = "" } = {}) => {
    if (lastMsgId) {
      appConfig.testerChatReadId = lastMsgId;
      saveConfig();
    }
    if (testerUnreadCount > 0) {
      testerUnreadCount = 0;
      updateTrayMenu();
    }
    return { ok: true };
  });

  // Голосовой ввод F8: распознавание через RouterAI (google/gemini-3.1-flash-lite, ~0.015–0.02 ₽ за 10с)
  ipcMain.handle("voice-transcribe-audio", async (_ev, { audioBase64 = "", durationSec = 0, filePath = "", format = "", fileName = "", fastDialogue = false } = {}) => {
    let b64 = String(audioBase64 || "").trim();
    let audioFmt = String(format || "").toLowerCase().replace(/^\./, "");
    const isFileMode = Boolean(filePath || fileName);
    if (!b64 && filePath) {
      try {
        const fp = String(filePath).trim();
        if (!fs.existsSync(fp)) return { ok: false, error: `Аудио-файл не найден: ${fp}` };
        const st = fs.statSync(fp);
        if (st.size > 25 * 1024 * 1024) {
          return { ok: false, error: "Аудио-файл больше 25 МБ — попробуйте обрезать или сжать его." };
        }
        b64 = fs.readFileSync(fp).toString("base64");
        if (!audioFmt) audioFmt = path.extname(fp).toLowerCase().replace(/^\./, "");
      } catch (e) {
        return { ok: false, error: `Не удалось прочитать аудио-файл: ${(e && e.message) || ""}` };
      }
    }
    if (!b64 || b64.length < 100) {
      return { ok: false, error: "Запись слишком короткая — удерживайте или говорите чуть дольше." };
    }
    if (audioFmt === "oga" || audioFmt === "opus") audioFmt = "ogg";
    if (!["wav", "mp3", "ogg", "m4a", "aac", "flac", "webm"].includes(audioFmt)) audioFmt = "wav";

    const apiKey = (appConfig.deepseekApiKey && appConfig.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
    const apiUrl = (appConfig.deepseekApiUrl && appConfig.deepseekApiUrl.trim()) || DEFAULT_DEEPSEEK_URL;
    if (!apiKey) {
      return {
        ok: false,
        errorCode: "ROUTERAI_KEY_MISSING",
        error: "Для ИИ-распознавания голоса и аудио нужен API-ключ RouterAI (нажмите «RouterAI» в справке)."
      };
    }

    const beforeBal = routerBalanceCache.value;
    const transcribePrompt = isFileMode
      ? "Ты точный расшифровщик аудио, голосовых сообщений и песен. Если на записи МУЗЫКАЛЬНАЯ ПЕСНЯ (музыка + вокал), на самой первой строке напиши строго: [SONG: Исполнитель — Название] (если узнал песню) или [SONG: UNKNOWN] (если не уверен), а со следующей строки максимально точно расшифруй ВСЕ услышанные слова песни (куплеты, припевы, на языке оригинала). Если это ОБЫЧНАЯ РЕЧЬ / голосовое сообщение (не песня) — НЕ пиши [SONG], просто выведи чистый текст речи с правильной пунктуацией и абзацами (если несколько говорящих — отделяй реплики), без вводных слов. Если на записи тишина или только шум без слов, ответь строго: [EMPTY]"
      : (fastDialogue
        ? "Расшифруй речь (обычно русский, возможны ИТ-термины). Выведи ТОЛЬКО текст без комментариев и кавычек. Если тишина/шум — строго [EMPTY]."
        : "Ты точный диктовщик. Расшифруй речь пользователя на том языке, на котором он говорит (обычно русский, возможны английские ИТ-термины и названия программ). Выведи ТОЛЬКО чистый распознанный текст с правильной пунктуацией, без комментариев, без кавычек и без меток времени. Если на записи тишина или неразборчивый шум, ответь строго: [EMPTY]");
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), isFileMode ? 75000 : (fastDialogue ? 12000 : 22000));
      const resp = await fetch(apiUrl, {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: "google/gemini-3.1-flash-lite",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: transcribePrompt },
                { type: "input_audio", input_audio: { data: b64, format: audioFmt } }
              ]
            }
          ],
          temperature: 0,
          max_tokens: isFileMode ? 4096 : (fastDialogue ? 220 : 1200)
        })
      });
      clearTimeout(tm);

      if (!resp.ok) {
        if (resp.status === 401) {
          return {
            ok: false,
            errorCode: "ROUTERAI_KEY_INVALID",
            error: "API-ключ RouterAI недействителен (401). Проверьте ключ по инструкции RouterAI."
          };
        }
        const errJ = await resp.json().catch(() => null);
        const msg = (errJ && errJ.error && (errJ.error.message || errJ.error)) || `Ошибка API (${resp.status})`;
        return { ok: false, error: typeof msg === "string" ? msg : JSON.stringify(msg) };
      }

      const data = await resp.json().catch(() => null);
      let text = String(data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "").trim();
      if (!text || /^\[EMPTY\]/i.test(text)) {
        return { ok: false, empty: true, error: isFileMode ? "В аудиозаписи не удалось распознать речь (тишина или сильный шум)." : "Речь не распознана — говорите чуть громче или проверьте выбранный микрофон Windows." };
      }
      let isSong = false;
      let songGuess = "";
      const songM = text.match(/^\[SONG:\s*([^\]]*)\]\s*(?:\r?\n|$)/i);
      if (songM) {
        isSong = true;
        const g = String(songM[1] || "").trim();
        if (g && !/^unknown$/i.test(g)) songGuess = g;
        text = text.slice(songM[0].length).trim();
      }
      text = text.replace(/^["«]|["»]$/g, "").trim();

      if (apiUrl.includes("routerai.ru")) {
        const dur = Math.max(1, Math.round(durationSec || 0));
        const lblName = fileName || (filePath ? path.basename(filePath) : "");
        setTimeout(async () => {
          try {
            const fresh = await fetchRouterBalance(true);
            if (fresh && fresh.success && typeof beforeBal === "number" && typeof fresh.balance === "number") {
              const spent = Math.max(0, beforeBal - fresh.balance);
              if (spent > 0.00005) {
                addBalanceHistoryEntry({
                  type: "spend",
                  amount: spent,
                  balanceAfter: fresh.balance,
                  action: isSong ? "🎵 Распознавание песни" : (isFileMode ? "🎙 Расшифровка аудио" : "🎙 Голосовой ввод"),
                  model: "google/gemini-3.1-flash-lite",
                  detail: isFileMode ? `${lblName}: ${text.slice(0, 60)}` : `${dur}с: ${text.slice(0, 60)}`
                });
              }
            }
          } catch (_) {}
        }, 2200);
      }
      return { ok: true, text, isSong, songGuess };
    } catch (err) {
      return { ok: false, error: (err && err.name === "AbortError") ? "Превышено время ожидания распознавания." : ((err && err.message) || "Ошибка соединения") };
    }
  });

  // Голосовой ввод F8: запуск встроенной бесплатной диктовки Windows (Win+H)
  ipcMain.handle("voice-trigger-win-dictation", async () => {
    try {
      const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinHDict {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static void Trigger() {
    keybd_event(0x5B, 0, 0, UIntPtr.Zero);
    keybd_event(0x48, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(45);
    keybd_event(0x48, 0, 2, UIntPtr.Zero);
    keybd_event(0x5B, 0, 2, UIntPtr.Zero);
  }
}
"@
[WinHDict]::Trigger()
`;
      await new Promise((resolve) => {
        execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], { windowsHide: true, timeout: 4500 }, () => resolve());
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось вызвать Win+H" };
    }
  });

  ipcMain.handle("save-chat-log", async (_ev, payload = {}) => {
    try {
      const dir = getLogsDir();
      fs.mkdirSync(dir, { recursive: true });
      const ts = formatLogTimestamp(new Date());
      const safeVer = String(app.getVersion() || "0").replace(/[^0-9A-Za-z._-]/g, "");
      const fileName = `${ts.datePart}_${ts.timePart}_v${safeVer}_chat.log`;
      const filePath = path.join(dir, fileName);

      const rawModelId = String(payload.model || "?");
      let modelDesc = rawModelId;
      let activeCustomInfo = null;
      if (rawModelId.startsWith("custom:")) {
        const cid = rawModelId.slice(7);
        const cp = (Array.isArray(appConfig.customProviders) ? appConfig.customProviders : []).find((p) => p && p.id === cid);
        if (cp) {
          modelDesc = `${rawModelId} (${cp.name || "Свой API"} · ${cp.model || "?"} @ ${cp.apiUrl || "?"})`;
          activeCustomInfo = {
            name: cp.name || "",
            model: cp.model || "",
            apiUrl: cp.apiUrl || "",
            isLocalOllama: isLocalOllamaUrl(cp.apiUrl)
          };
        }
      }

      const header = [
        `=== Vektor AI Chat Log ===`,
        `Time: ${ts.iso}`,
        `AppVersion: v${app.getVersion()} | OS: ${os.platform()} ${os.release()} (${os.arch()}) | Electron: ${process.versions.electron}`,
        `Tab: ${payload.tabTitle || "Чат"} | Model: ${modelDesc} | PcAgent: ${Boolean(payload.pcAgentEnabled)} | AgentPro: ${Boolean(payload.agentProEnabled)}`,
        `============================================================`,
        ""
      ];

      const entries = Array.isArray(payload.entries) ? payload.entries : [];
      const body = entries.map((e, idx) => {
        const lines = [`--- #${idx + 1} [${e.role || "?"}] ${e.at || ""} ---`];
        if (e.text) lines.push(redactSecrets(String(e.text)));
        if (e.raw && e.raw !== e.text) {
          lines.push(`[RAW AI OUTPUT]:\n${redactSecrets(String(e.raw))}`);
        }
        if (Array.isArray(e.actions) && e.actions.length) {
          lines.push(`[ACTIONS]:\n${redactSecrets(JSON.stringify(e.actions, null, 2))}`);
        }
        return lines.join("\n");
      });

      const snap = collectDiagnosticSnapshot();
      snap.activeModel = activeCustomInfo || { id: rawModelId, isLocalOllama: false };
      snap.ultraChatOnlyMode = Boolean(appConfig.ultraChatOnlyMode);
      snap.disableHardwareAcceleration = Boolean(appConfig.disableHardwareAcceleration);
      if (activeCustomInfo && activeCustomInfo.isLocalOllama) {
        try {
          const ol = await fetchLocalOllamaTags();
          snap.ollama = { running: ol.running, installedCount: ol.installed.length, installed: ol.installed.map((m) => m.name) };
        } catch (_) {
          snap.ollama = { running: false, installedCount: 0, installed: [] };
        }
      }
      const fullText = [
        ...header,
        ...body,
        "",
        "=== DIAGNOSTICS ===",
        redactSecrets(JSON.stringify(snap, null, 2))
      ].join("\n\n");

      fs.writeFileSync(filePath, fullText, "utf8");
      clipboard.writeText(fullText);
      let uploadedToDev = false;
      const diagDisabled = appConfig.autoSendErrorLogs === false;
      if (!IS_DEV_LOG_RECEIVER && !diagDisabled) {
        uploadedToDev = await uploadLogFileToGitHub(filePath, "chat");
      }
      return { ok: true, filePath, fileName, uploadedToDev, diagDisabled };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось сохранить лог чата" };
    }
  });

  ipcMain.handle("agent-chats-load", () => loadSavedAgentChats());
  ipcMain.handle("agent-new-chat-insert", async (_ev, payload = {}) => {
    const clean = String((payload && payload.text) || "").trim();
    const imgUrl = String((payload && payload.imageDataUrl) || "").trim();
    const autoSend = Boolean(payload && payload.autoSend);
    if (!clean && !imgUrl) return { success: false };
    const win = openAgentWindow(false, { keepCurrentTab: true });
    if (!win || win.isDestroyed()) return { success: false };
    const sendNow = () => {
      if (win && !win.isDestroyed()) {
        try { bringWindowAboveEverything(win, true); } catch (_) {}
        win.webContents.send("agent-new-chat-insert", { text: clean, autoSend, imageDataUrl: imgUrl });
      }
    };
    const meta = cardMeta.get(win.id);
    if (meta && meta.loaded) {
      sendNow();
    } else {
      win.webContents.once("did-finish-load", () => {
        setTimeout(sendNow, 80);
      });
    }
    return { success: true };
  });
  ipcMain.handle("agent-chats-save", (_ev, payload) => saveAgentChatsToDisk(payload));

  ipcMain.handle("export-chat-notepad", (_ev, payload = {}) => {
    try {
      const items = Array.isArray(payload.displayItems) ? payload.displayItems : [];
      if (!items.length) {
        return { ok: false, error: "Чат пока пустой — напишите хотя бы одно сообщение" };
      }

      const dir = getSavedChatsExportDir();
      fs.mkdirSync(dir, { recursive: true });
      const now = new Date();
      const ts = formatLogTimestamp(now);
      const rawTitle = String(payload.tabTitle || "Чат").trim();
      const safeTitle = rawTitle
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
        .replace(/\s+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 42) || "chat";
      const fileName = `${ts.datePart}_${ts.timePart}_${safeTitle}.txt`;
      const filePath = path.join(dir, fileName);

      const dateHuman = now.toLocaleString("ru-RU");
      const lines = [
        "================================================================================",
        "КОНТЕКСТ ДЛЯ ИИ (СОХРАНЁННАЯ / ПЕРЕНЕСЁННАЯ ПЕРЕПИСКА)",
        "================================================================================",
        "Ниже приведена переписка пользователя с ИИ-ассистентом.",
        "Пожалуйста, внимательно прочитай всю историю диалога, контекст, выполненные",
        "действия и полученные результаты.",
        "",
        "У пользователя будет вопрос по этой переписке: возможно, здесь осталась",
        "какая-то нерешённая задача, ошибка, которую нужно доработать, просьба",
        "продолжить работу с того места, на котором остановились, либо общий вопрос",
        "по содержанию этого диалога.",
        "Используй текст ниже как полный контекст переписки.",
        "",
        `Название чата: ${rawTitle}`,
        `Модель: ${payload.model || "DeepSeek"}`,
        `Дата сохранения: ${dateHuman}`,
        `Сохранено на ПК: ${filePath}`,
        "================================================================================",
        "",
        "--- НАЧАЛО ПЕРЕПИСКИ ---",
        ""
      ];

      items.forEach((item, idx) => {
        if (item.kind === "user") {
          const prefix = item.hadScreen ? "[Скриншот экрана] " : "";
          const attNames = Array.isArray(item.attachments) && item.attachments.length
            ? `[Вложения: ${item.attachments.map((a) => a.name).join(", ")}]\r\n`
            : "";
          lines.push(`[Пользователь #${idx + 1}]:`);
          lines.push(attNames + prefix + String(item.text || "").trim());
          lines.push("");
        } else {
          lines.push(`[ИИ-ассистент #${idx + 1}]:`);
          const txt = String(item.text || "").trim();
          if (txt) lines.push(txt);
          if (Array.isArray(item.actions) && item.actions.length) {
            lines.push("");
            lines.push("Выполненные действия на ПК:");
            item.actions.forEach((a) => {
              const pStr = a.path ? ` (${a.path})` : "";
              const stStr = a.status ? ` — ${a.status}` : "";
              lines.push(`  • ${a.lbl || "Действие"}${pStr}${stStr}`);
              if (a.out) {
                lines.push(`    Вывод: ${String(a.out).slice(0, 600).replace(/\r?\n/g, " | ")}`);
              }
            });
          }
          lines.push("");
        }
      });

      lines.push("--- КОНЕЦ ПЕРЕПИСКИ ---");
      lines.push("");
      lines.push("[МОЙ ВОПРОС / ЗАДАЧА ПО ЭТОЙ ПЕРЕПИСКЕ]:");
      lines.push("(Допишите ваш вопрос здесь или скопируйте весь текст выше и отправьте в другой ИИ)");
      lines.push("");

      const content = "\uFEFF" + lines.join("\r\n");
      fs.writeFileSync(filePath, content, "utf8");

      try {
        const child = spawn("notepad.exe", [filePath], { detached: true, stdio: "ignore" });
        child.unref();
      } catch (_) {
        shell.openPath(filePath);
      }

      return { ok: true, filePath, fileName, dir };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось сохранить чат в Блокнот" };
    }
  });

  ipcMain.on("window-close-self", (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return;
    if (win === toolbarWin) {
      closeToolbarWindow();
    } else if (win === captureWin || win === extInstallerWin || win === alreadyRunningWin || win === balanceHistoryWin || win === onboardingWin || win === modelsCatalogWin || win === settingsWin) {
      win.close();
    } else if (win === undoWin) {
      dismissUndoWindow(true);
    } else {
      softCloseCardWindow(win);
    }
  });

  ipcMain.on("already-running-action", (_ev, { action } = {}) => {
    const targetExe = pendingRestartExe;
    pendingRestartExe = "";
    closeAlreadyRunningPrompt();
    if (action === "restart") {
      restartApplication(targetExe);
    } else if (action === "open-chat") {
      openAgentWindow();
    }
  });

  // Инструкция при первом запуске
  ipcMain.handle("get-autostart", () => ({ enabled: getAutoStartEnabled() }));
  ipcMain.handle("set-autostart", (_ev, { enabled } = {}) => ({ enabled: setAutoStartEnabled(Boolean(enabled)) }));

  ipcMain.handle("hotkeys-pause", (_ev, { paused } = {}) => {
    hotkeysPausedForCapture = Boolean(paused);
    if (hotkeysPausedForCapture) {
      try { globalShortcut.unregisterAll(); } catch (_) {}
    } else {
      registerAllGlobalShortcuts();
    }
    return { ok: true, paused: hotkeysPausedForCapture };
  });

  ipcMain.handle("hotkeys-save", (_ev, { hotkeys } = {}) => {
    const prev = getHotkeys();
    const keysList = ["capture", "agent", "textPrimary", "textSecondary", "ptt", "liveTranslate", "colorPicker", "clipboardHistory", "fixLayout", "fullScreenshot"];
    const next = {};
    for (const k of keysList) {
      next[k] = typeof (hotkeys && hotkeys[k]) === "string" ? hotkeys[k].trim() : prev[k];
    }
    // Проверяем дубликаты (без учёта регистра)
    const used = new Map();
    for (const [k, v] of Object.entries(next)) {
      if (!v) continue;
      const norm = v.toLowerCase();
      if (used.has(norm)) {
        hotkeysPausedForCapture = false;
        registerAllGlobalShortcuts(prev);
        return { ok: false, error: `Комбинация «${v}» уже назначена на другое действие.`, hotkeys: prev };
      }
      used.set(norm, k);
    }
    hotkeysPausedForCapture = false;
    const reg = registerAllGlobalShortcuts(next);
    if (!reg.ok) {
      // Откатываем на предыдущие рабочие комбинации
      registerAllGlobalShortcuts(prev);
      const bad = reg.failed.map((f) => f.accelerator).join(", ");
      return { ok: false, error: `Комбинация «${bad}» занята Windows/другой программой или не поддерживается.`, hotkeys: prev };
    }
    appConfig.hotkeys = next;
    saveConfig();
    updateTrayMenu();
    return { ok: true, hotkeys: next };
  });

  ipcMain.handle("hotkeys-reset", () => {
    hotkeysPausedForCapture = false;
    appConfig.hotkeys = { ...DEFAULT_HOTKEYS };
    registerAllGlobalShortcuts(appConfig.hotkeys);
    saveConfig();
    updateTrayMenu();
    return { ok: true, hotkeys: getHotkeys() };
  });

  ipcMain.on("open-onboarding", (_ev, tab) => {
    openOnboardingWindow(typeof tab === "string" ? tab : "router");
  });

  // История трат и пополнений баланса
  ipcMain.handle("balance-history-get", async () => {
    loadBalanceHistory();
    await fetchRouterBalance(false);
    return {
      ok: true,
      balance: routerBalanceCache.value,
      entries: balanceHistoryData.entries
    };
  });

  ipcMain.handle("balance-history-clear", () => {
    loadBalanceHistory();
    balanceHistoryData.entries = [];
    saveBalanceHistory();
    return { ok: true, balance: routerBalanceCache.value, entries: [] };
  });

  // Отправка ошибок рендерера в единую папку логов
  ipcMain.on("report-renderer-error", (_ev, payload = {}) => {
    writeErrorLog({
      source: "desktop",
      context: payload.context || "renderer",
      message: payload.message || "Renderer error",
      stack: payload.stack || "",
      extra: payload.extra || null
    });
  });

  // Встроенный установщик и автообновление расширения для браузера
  ipcMain.on("open-extension-installer", () => {
    closeF8Chooser();
    openExtensionInstallerWindow();
  });

  ipcMain.handle("ext-get-info", async () => {
    const synced = syncBundledExtensionToLocal(false);
    const browsers = await detectInstalledBrowsersFull();
    const anyConnected = browsers.some((b) => b.connected) || (Date.now() - lastExtPing.at < 25000);
    return {
      ok: synced.ok,
      version: synced.version,
      buildId: synced.buildId,
      extDir: synced.extDir,
      browsers,
      connected: anyConnected,
      connectedVersion: lastExtPing.version || "",
      connectedBuildId: lastExtPing.buildId || "",
      lastPingAt: lastExtPing.at
    };
  });

  ipcMain.handle("ext-launch-install", async (_ev, { browserId } = {}) => {
    const synced = syncBundledExtensionToLocal(true);
    if (!synced.ok) return { ok: false, error: "Не удалось распаковать файлы расширения" };

    const browsers = await detectInstalledBrowsersFull();
    const chosen = browsers.find((b) => b.id === browserId) || browsers[0] || null;
    const isUpdateMode = Boolean(chosen && chosen.installed && (chosen.isOutdated || chosen.disabled));
    const extUrl = chosen ? chosen.extUrl : "chrome://extensions";
    const bName = chosen ? chosen.name : "браузер";
    const pingKey = chosen ? (chosen.pingKey || chosen.id) : "chromium";

    // Копируем адрес страницы расширений (chrome://extensions), чтобы пользователь просто нажал Ctrl+V -> Enter
    clipboard.writeText(extUrl);

    // Открываем понятную визуальную страницу-инструкцию прямо внутри выбранного браузера
    // (браузеры блокируют прямой запуск chrome:// из командной строки, а http://127.0.0.1 открывается всегда!)
    const guideUrl =
      `http://127.0.0.1:38472/install?browser=${encodeURIComponent(bName)}` +
      `&extUrl=${encodeURIComponent(extUrl)}` +
      `&browserId=${encodeURIComponent(pingKey)}` +
      `&mode=${isUpdateMode ? "update" : "install"}` +
      `&ver=${encodeURIComponent(synced.version || "2.33")}`;

    if (extInstallerWin && !extInstallerWin.isDestroyed()) {
      extInstallerWin.setAlwaysOnTop(false);
    }

    if (chosen && chosen.exe) {
      try {
        const child = spawn(chosen.exe, [guideUrl], {
          detached: true,
          stdio: "ignore",
          windowsHide: false
        });
        child.unref();
      } catch (_) {}
    }

    // НЕ открываем Проводник поверх всего экрана — пользователь спокойно видит понятную
    // пошаговую инструкцию в браузере (с кнопкой копирования пути или открытия папки по желанию)
    return {
      ok: true,
      mode: isUpdateMode ? "update" : "install",
      extDir: synced.extDir,
      browserId: chosen ? chosen.id : "",
      browserName: bName,
      extUrl
    };
  });

  ipcMain.handle("ext-uninstall-browser", async (_ev, { browserId } = {}) => {
    const browsers = await detectInstalledBrowsersFull();
    const chosen = browsers.find((b) => b.id === browserId);
    if (!chosen) return { ok: false, error: "Браузер не найден" };

    const pingKey = chosen.pingKey || chosen.id;
    const ping = extPingsByBrowser.get(pingKey);
    const isLive = Boolean(ping && Date.now() - ping.at < 25000);

    // Ставим команду самоудаления в очередь для моста (TTL 60с — успеет и после холодного старта + автообновления)
    pendingUninstalls.set(pingKey, {
      extId: chosen.extId || (ping && ping.extId) || "",
      expiresAt: Date.now() + 60000
    });
    const pushedNow = dispatchBridgeCommand(pingKey, "uninstall", { extId: chosen.extId || "", skipQueue: true });

    if (isLive || pushedNow) {
      setTimeout(() => {
        if (extInstallerWin && !extInstallerWin.isDestroyed()) {
          try { extInstallerWin.webContents.send("extension-ping-updated", { forceRefresh: true }); } catch (_) {}
        }
      }, 1800);
      return {
        ok: true,
        mode: "auto",
        browserName: chosen.name,
        message: `Удаляю расширение из ${chosen.name}...`
      };
    }

    // Если браузер закрыт или стоит старая версия (<2.28) — открываем понятную страницу-подсказку удаления прямо в браузере
    const extUrl = chosen.extUrl || "chrome://extensions";
    clipboard.writeText(extUrl);
    const uninstallGuideUrl =
      `http://127.0.0.1:38472/install?browser=${encodeURIComponent(chosen.name)}` +
      `&extUrl=${encodeURIComponent(extUrl)}` +
      `&browserId=${encodeURIComponent(pingKey)}` +
      `&mode=uninstall` +
      `&ver=${encodeURIComponent(chosen.installedVersion || "1.x")}`;

    if (extInstallerWin && !extInstallerWin.isDestroyed()) {
      extInstallerWin.setAlwaysOnTop(false);
    }

    if (chosen.exe && fs.existsSync(chosen.exe)) {
      try {
        const child = spawn(chosen.exe, [uninstallGuideUrl], {
          detached: true,
          stdio: "ignore",
          windowsHide: false
        });
        child.unref();
      } catch (_) {}
    }
    return {
      ok: true,
      mode: chosen.isOutdated ? "manual_old" : "browser",
      browserName: chosen.name,
      message: chosen.isOutdated
        ? `Открыта подсказка в ${chosen.name} (${extUrl} скопирован) — старую v${chosen.installedVersion} нужно удалить вручную`
        : `Открыл ${chosen.name} — автоудаление сработает само или удалите через ${extUrl}`
    };
  });

  ipcMain.handle("ext-pick-custom-browser", async () => {
    const res = await dialog.showOpenDialog(extInstallerWin && !extInstallerWin.isDestroyed() ? extInstallerWin : undefined, {
      title: "Выберите .exe файл браузера на движке Chromium",
      filters: [{ name: "Программы (*.exe)", extensions: ["exe"] }],
      properties: ["openFile"]
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) {
      return { ok: false, canceled: true };
    }
    const exePath = res.filePaths[0];
    const check = checkChromiumEngine(exePath);
    if (!check.ok) {
      return { ok: false, error: check.reason || "Движок Chromium не обнаружен", engine: check.engine };
    }

    const baseName = path.basename(exePath, path.extname(exePath));
    const parentName = path.basename(path.dirname(exePath));
    const niceName = /^chrome|browser|application|bin$/i.test(baseName)
      ? (parentName && !/^application|program files/i.test(parentName) ? parentName : baseName)
      : baseName.charAt(0).toUpperCase() + baseName.slice(1);

    const customId = "custom_" + Buffer.from(exePath.toLowerCase()).toString("hex").slice(0, 12);
    const existing = (appConfig.customBrowsers || []).find((b) => String(b.exe || "").toLowerCase() === exePath.toLowerCase());
    if (!existing) {
      appConfig.customBrowsers = [
        ...(appConfig.customBrowsers || []),
        {
          id: customId,
          name: niceName,
          exe: exePath,
          extUrl: "chrome://extensions",
          userDataDir: guessUserDataDirForExe(exePath)
        }
      ];
      saveConfig();
    }

    const browsers = await detectInstalledBrowsersFull();
    return {
      ok: true,
      engine: check.engine,
      name: existing ? existing.name : niceName,
      browsers
    };
  });

  ipcMain.handle("ext-remove-custom-browser", async (_ev, { browserId } = {}) => {
    appConfig.customBrowsers = (appConfig.customBrowsers || []).filter((b) => b.id !== browserId);
    saveConfig();
    const browsers = await detectInstalledBrowsersFull();
    return { ok: true, browsers };
  });

  ipcMain.handle("ext-open-folder", () => {
    const synced = syncBundledExtensionToLocal(false);
    if (synced.extDir && fs.existsSync(synced.extDir)) {
      try {
        const exp = spawn("explorer.exe", [`/select,${synced.extDir}`], {
          detached: true,
          stdio: "ignore"
        });
        exp.unref();
      } catch (_) {
        shell.openPath(synced.extDir);
      }
      return { ok: true, extDir: synced.extDir };
    }
    return { ok: false };
  });

  ipcMain.handle("ext-force-reload", () => {
    syncBundledExtensionToLocal(true);
    extReloadNonce += 1;
    dispatchBridgeCommand("*", "reload", { nonce: extReloadNonce });
    return { ok: true, reloadNonce: extReloadNonce };
  });

  ipcMain.handle("window-get-pin", (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    return Boolean(win && !win.isDestroyed() && win.isAlwaysOnTop());
  });

  ipcMain.handle("window-toggle-pin", (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return false;
    const next = !win.isAlwaysOnTop();
    if (next) {
      win.setAlwaysOnTop(true, "screen-saver", 1);
    } else {
      win.setAlwaysOnTop(false);
    }
    return win.isAlwaysOnTop();
  });

  ipcMain.handle("window-toggle-fullscreen", (ev, payload = {}) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return { isFullscreen: false, pinned: false };
    const meta = cardMeta.get(win.id) || {};
    const current = Boolean(meta.isFullscreen);
    const target = typeof payload.force === "boolean" ? payload.force : !current;
    if (target === current) {
      return { isFullscreen: current, pinned: win.isAlwaysOnTop() };
    }

    const curBounds = win.getBounds();
    const disp = screen.getDisplayNearestPoint({
      x: Math.round(curBounds.x + curBounds.width / 2),
      y: Math.round(curBounds.y + curBounds.height / 2)
    });
    const wa = disp.workArea;

    if (target) {
      meta.normalBounds = { ...curBounds };
      meta.normalAlwaysOnTop = win.isAlwaysOnTop();
      meta.isFullscreen = true;
      win.setAlwaysOnTop(false);
      win.setBounds({ x: wa.x, y: wa.y, width: wa.width, height: wa.height });
      stripNativeWindowFrame(win);
      win.focus();
      return { isFullscreen: true, pinned: false };
    } else {
      meta.isFullscreen = false;
      const nb = meta.normalBounds;
      const rw = nb ? Math.max(360, Math.min(nb.width, wa.width - 24)) : 460;
      const rh = nb ? Math.max(380, Math.min(nb.height, wa.height - 24)) : Math.min(560, wa.height - 40);
      const rx = nb
        ? Math.max(wa.x + 8, Math.min(nb.x, wa.x + wa.width - rw - 8))
        : (wa.x + wa.width - rw - 22);
      const ry = nb
        ? Math.max(wa.y + 8, Math.min(nb.y, wa.y + wa.height - rh - 8))
        : (wa.y + wa.height - rh - 22);
      const pin = meta.normalAlwaysOnTop !== false;
      win.setBounds({ x: Math.round(rx), y: Math.round(ry), width: Math.round(rw), height: Math.round(rh) });
      if (pin) win.setAlwaysOnTop(true, "screen-saver", 1);
      else win.setAlwaysOnTop(false);
      stripNativeWindowFrame(win);
      win.focus();
      return { isFullscreen: false, pinned: pin };
    }
  });

  ipcMain.on("window-move-self", (ev, { x, y }) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    win.setBounds({ x: Math.round(x), y: Math.round(y), width: b.width, height: b.height });
  });

  ipcMain.on("window-resize-self", (ev, { width, height, anchorBottom }) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return;
    const meta = cardMeta.get(win.id);
    if (meta && meta.isFullscreen) return;
    const b = win.getBounds();
    const nw = Math.max(40, Math.round(width));
    const nh = Math.max(36, Math.round(height));
    const ny = anchorBottom ? b.y + (b.height - nh) : b.y;
    const isToolbar = Boolean(toolbarWin && !toolbarWin.isDestroyed() && win.id === toolbarWin.id);
    const isLiveTr = Boolean(liveTranslatorWin && !liveTranslatorWin.isDestroyed() && win.id === liveTranslatorWin.id);
    if (isToolbar || isLiveTr) {
      const clamped = clampBoundsToDisplay(b.x, ny, nw, nh, { x: b.x + Math.round(nw / 2), y: ny + Math.round(nh / 2) });
      win.setBounds(clamped);
    } else {
      win.setBounds({ x: b.x, y: ny, width: nw, height: nh });
    }
    stripNativeWindowFrame(win);
  });

  // События от окна захвата F2
  ipcMain.handle("capture-region-shot", async () => {
    if (captureWin && !captureWin.isDestroyed() && captureWin._preShotDataUrl) {
      return { success: true, dataUrl: captureWin._preShotDataUrl };
    }
    const disp = (captureWin && captureWin._display) || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const dataUrl = await captureDisplayClean(disp);
    if (captureWin && !captureWin.isDestroyed()) {
      bringWindowAboveEverything(captureWin, true);
    }
    return { success: Boolean(dataUrl), dataUrl };
  });

  let pendingAgentRegionResolve = null;

  ipcMain.handle("capture-region-for-agent", async () => {
    if (pendingAgentRegionResolve) {
      try { pendingAgentRegionResolve({ success: false, dataUrl: "" }); } catch (_) {}
      pendingAgentRegionResolve = null;
    }
    if (captureWin && !captureWin.isDestroyed()) {
      try { captureWin.close(); } catch (_) {}
      captureWin = null;
    }
    const wasVisible = agentWin && !agentWin.isDestroyed() && agentWin.isVisible();
    const wasPinned = agentWin && !agentWin.isDestroyed() && agentWin.isAlwaysOnTop();
    if (wasVisible) agentWin.hide();
    await new Promise((r) => setTimeout(r, 110));

    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const { x, y, width, height } = display.bounds;
    const preShot = await captureDisplayClean(display);

    return await new Promise((resolve) => {
      const done = (result) => {
        if (!pendingAgentRegionResolve) return;
        pendingAgentRegionResolve = null;
        if (wasVisible && agentWin && !agentWin.isDestroyed()) {
          bringWindowAboveEverything(agentWin, wasPinned);
        }
        resolve(result);
      };
      pendingAgentRegionResolve = done;

      const hasFrozen = Boolean(preShot);
      captureWin = new BrowserWindow({
        x, y, width, height,
        title: "Vektor AI",
        frame: false,
        thickFrame: false,
        transparent: !hasFrozen,
        backgroundColor: hasFrozen ? "#0b0d14" : "#00000000",
        resizable: false,
        maximizable: false,
        movable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        show: false,
        enableLargerThanScreen: true,
        webPreferences: {
          preload: path.join(__dirname, "preload.js"),
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      captureWin.setAlwaysOnTop(true, "screen-saver", 1);
      stripNativeWindowFrame(captureWin);
      captureWin.setBounds({ x, y, width, height });
      captureWin._display = display;
      captureWin._preShotDataUrl = preShot || "";
      captureWin.loadFile(path.join(__dirname, "ui", "capture.html"));
      captureWin.webContents.on("before-input-event", (_e, input) => {
        if (input && input.type === "keyDown" && input.key === "Escape") {
          if (captureWin && !captureWin.isDestroyed()) captureWin.close();
        }
      });

      captureWin.webContents.once("did-finish-load", () => {
        if (captureWin && !captureWin.isDestroyed()) {
          captureWin.webContents.send("init-payload", {
            agentRegionMode: true,
            displayBounds: display.bounds,
            winBounds: captureWin.getBounds(),
            preShotDataUrl: preShot || ""
          });
          setTimeout(() => {
            if (captureWin && !captureWin.isDestroyed()) {
              bringWindowAboveEverything(captureWin, true);
            }
          }, hasFrozen ? 28 : 0);
        }
      });

      captureWin.on("closed", () => {
        captureWin = null;
        done({ success: false, dataUrl: "" });
      });
    });
  });

  ipcMain.on("capture-cancel", () => {
    if (captureWin && !captureWin.isDestroyed()) captureWin.close();
  });

  // Выбор режима F8, когда пользователь нажал F8 внутри браузера
  ipcMain.on("f8-chooser-result", (_ev, { choice }) => {
    const hwnd = f8TargetBrowserHwnd;
    const procName = f8TargetBrowserProcess;
    addBreadcrumb("f8:choice", `${choice} (${procName || "unknown"})`);
    f8TargetBrowserHwnd = "";
    f8TargetBrowserProcess = "";
    closeF8Chooser();

    if (choice === "desktop") {
      openAgentWindow();
      return;
    }

    const exe = getHelperPath("ForegroundHelper.exe");
    if (choice === "browser") {
      const targetBrowserId = processNameToBrowserId(procName);
      // 1. Возвращаем фокус в окно браузера мягко (без ShowWindow / keybd_event)
      if (fs.existsSync(exe) && hwnd) {
        execFile(exe, ["--focus", hwnd], { windowsHide: true }, () => {});
      }

      // 2. Если расширение на связи через локальный мост — открываем F8 напрямую (мгновенно и без имитации клавиш!)
      const delivered = dispatchBridgeCommand(targetBrowserId, "open-f8", { nonce: Date.now() });
      const recentPing = extPingsByBrowser.get(targetBrowserId);
      const hasLiveBridge = delivered || Boolean(recentPing && Date.now() - recentPing.at < 25000);
      if (hasLiveBridge) {
        return;
      }

      // 3. Резервный путь (только если в браузере старая версия расширения без моста): безопасный SendInput
      const agentAcc = getHotkeys().agent;
      if (agentAcc) { try { globalShortcut.unregister(agentAcc); } catch (_) {} }
      if (fs.existsSync(exe) && hwnd) {
        execFile(exe, ["--send-f8", hwnd], { windowsHide: true }, () => {
          setTimeout(() => registerF8Shortcut(), 260);
        });
      } else {
        setTimeout(() => registerF8Shortcut(), 260);
      }
      return;
    }

    // Отмена — просто возвращаем фокус в окно браузера
    if (fs.existsSync(exe) && hwnd) {
      execFile(exe, ["--focus", hwnd], { windowsHide: true }, () => {});
    }
  });

  ipcMain.on("capture-result", async (_ev, payload) => {
    const prevCapture = captureWin;
    const fgBrowserId = captureTargetBrowserId;
    const osScale = captureDisplayScale || 1;
    captureWin = null;
    if (payload && payload.actionMode === "agent_region") {
      const fn = pendingAgentRegionResolve;
      // ВАЖНО: сначала резолвим промис с вырезанным скриншотом, и ТОЛЬКО ПОТОМ закрываем captureWin,
      // иначе обработчик captureWin.on("closed") успевал перехватить и вернуть { success: false }!
      if (fn) fn({ success: Boolean(payload.croppedDataUrl), dataUrl: payload.croppedDataUrl || "" });
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      return;
    }
    if (payload && payload.actionMode === "eyedropper_picked") {
      const hex = Array.isArray(payload.preDecodedLinks) && payload.preDecodedLinks[0] ? String(payload.preDecodedLinks[0]) : "";
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      if (hex) {
        try {
          if (Notification.isSupported()) {
            new Notification({ title: "🎨 Цвет скопирован", body: `${hex} — в буфере обмена`, icon: getAssetPath("icon.png") }).show();
          }
        } catch (_) {}
      }
      return;
    }
    if (payload && payload.actionMode === "live_translate") {
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      if (payload.screenRect) openLiveTranslatorWindow(payload.screenRect);
      return;
    }
    if (payload && payload.actionMode === "record_region") {
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      if (payload.screenRect) openRegionRecordWindow(payload.screenRect);
      return;
    }
    if (payload && payload.actionMode === "pin_region") {
      if (payload.croppedDataUrl) {
        const sr = payload.screenRect || {};
        const pad = 20;
        const w = Math.max(90, Math.min(1200, Math.round(sr.width || 320)));
        const h = Math.max(70, Math.min(900, Math.round(sr.height || 220)));
        const x = Math.round((sr.left ?? 120) - 10);
        const y = Math.round((sr.top ?? 120) - 10);
        const pinWin = new BrowserWindow({
          x, y,
          width: w + pad,
          height: h + pad,
          title: "Vektor AI — Закреплённый скриншот",
          frame: false,
          thickFrame: false,
          transparent: true,
          backgroundColor: "#00000000",
          resizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          hasShadow: false,
          show: false,
          icon: getAssetPath("icon.png"),
          webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false
          }
        });
        pinWin.setAlwaysOnTop(true, "screen-saver", 2);
        stripNativeWindowFrame(pinWin);
        pinWin.loadFile(path.join(__dirname, "ui", "pinned-shot.html"));
        pinWin.webContents.once("did-finish-load", () => {
          if (!pinWin.isDestroyed()) {
            pinWin.webContents.send("init-payload", {
              dataUrl: payload.croppedDataUrl,
              width: w,
              height: h,
              showBorder: Boolean(appConfig.pinnedShotBorder)
            });
            bringWindowAboveEverything(pinWin, true);
          }
        });
      }
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      return;
    }
    if (!payload || !payload.actionMode) {
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      return;
    }

    // Если нажали «Перейти (ссылка / QR-код)» или «Детали кнопки» и нет локального QR —
    // запрашиваем код всех элементов (DOM) под рамкой выделения у нашего расширения за ~20мс!
    let preFoundButton = null;
    if (
      (payload.actionMode === "ocr_link" || payload.actionMode === "ocr_make_qr" || payload.actionMode === "ocr_elements") &&
      !(Array.isArray(payload.preDecodedLinks) && payload.preDecodedLinks.length) &&
      payload.screenRect
    ) {
      // Скрываем оверлей F2, чтобы браузер и его координаты оставались чистыми
      if (prevCapture && !prevCapture.isDestroyed()) {
        prevCapture.hide();
      }
      const targetId = fgBrowserId || findAnyConnectedBrowserId();
      if (targetId) {
        try {
          const domRes = await requestBrowserBridgeRpc(
            targetId,
            "inspect-screen-rect",
            { rect: payload.screenRect, osScale },
            750
          );
          if (domRes && domRes.found) {
            preFoundButton = { ...domRes, browserId: targetId };
          }
        } catch (_) {}
      }
    }

    // Сначала открываем карточку поверх всех окон, и только потом закрываем оверлей,
    // чтобы Windows не успела вернуть фокус игре/другому окну и спрятать карточку под него!
    const cardWin = openCardWindow({
      type: payload.actionMode,
      croppedDataUrl: payload.croppedDataUrl,
      question: payload.question || "",
      preDecodedLinks: payload.preDecodedLinks || null,
      preFoundButton,
      cursor: payload.cursor
    });
    if (prevCapture && !prevCapture.isDestroyed()) {
      prevCapture.hide();
      prevCapture.close();
    }
    bringWindowAboveEverything(cardWin, true);
    setTimeout(() => bringWindowAboveEverything(cardWin, true), 120);
  });

  let regionRecWin = null;
  let regionRecBorderWin = null;
  let regionRecEscReg = false;

  function setRegionRecordGlobalEsc(on) {
    if (on && !regionRecEscReg) {
      try {
        if (!globalShortcut.isRegistered("Escape")) {
          regionRecEscReg = globalShortcut.register("Escape", () => {
            closeRegionRecordWindows();
          });
        }
      } catch (_) {}
    } else if (!on && regionRecEscReg) {
      try { globalShortcut.unregister("Escape"); } catch (_) {}
      regionRecEscReg = false;
    }
  }

  function closeRegionRecordWindows() {
    setRegionRecordGlobalEsc(false);
    if (regionRecBorderWin && !regionRecBorderWin.isDestroyed()) {
      try { regionRecBorderWin.close(); } catch (_) {}
    }
    regionRecBorderWin = null;
    if (regionRecWin && !regionRecWin.isDestroyed()) {
      try { regionRecWin.close(); } catch (_) {}
    }
    regionRecWin = null;
  }

  function openRegionRecordWindow(sr) {
    closeRegionRecordWindows();
    const srX = Math.round(typeof sr.x === "number" ? sr.x : (sr.left || 0));
    const srY = Math.round(typeof sr.y === "number" ? sr.y : (sr.top || 0));
    const rectW = Math.max(40, Math.round(sr.width || 320));
    const rectH = Math.max(40, Math.round(sr.height || 220));
    const cx = Math.round(srX + rectW / 2);
    const cy = Math.round(srY + rectH / 2);
    const disp = screen.getDisplayNearestPoint({ x: cx, y: cy }) || screen.getPrimaryDisplay();
    const db = disp.bounds;
    const scale = disp.scaleFactor || 1;
    const relX = Math.max(0, Math.min(db.width - rectW, srX - db.x));
    const relY = Math.max(0, Math.min(db.height - rectH, srY - db.y));

    // Окно 1: только рамка строго СНАРУЖИ выделенной области (pad=6 при border=3 -> воздушный зазор 3px, рамка НИКОГДА не попадает в запись!)
    const pad = 6;
    const borderWin = new BrowserWindow({
      x: srX - pad,
      y: srY - pad,
      width: rectW + pad * 2,
      height: rectH + pad * 2,
      title: "Vektor AI — Контур записи",
      frame: false,
      thickFrame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    regionRecBorderWin = borderWin;
    borderWin.setAlwaysOnTop(true, "screen-saver", 3);
    stripNativeWindowFrame(borderWin);
    borderWin.setIgnoreMouseEvents(true);
    borderWin.loadFile(path.join(__dirname, "ui", "region-record-border.html"));
    borderWin.webContents.once("did-finish-load", () => {
      if (!borderWin.isDestroyed()) {
        try { borderWin.showInactive(); } catch (_) { borderWin.show(); }
        try { borderWin.setAlwaysOnTop(true, "screen-saver", 3); } catch (_) {}
      }
    });

    // Окно 2: компактная ВСЕГДА кликабельная панель управления (над или под выделенной областью)
    const barW = 280;
    const barH = 52;
    let barX = Math.round(srX + (rectW - barW) / 2);
    let barY = srY - barH - 10;
    if (barY < db.y + 6) barY = srY + rectH + 10;
    if (barY + barH > db.y + db.height - 6) barY = db.y + 12;
    barX = Math.max(db.x + 6, Math.min(db.x + db.width - barW - 6, barX));

    const barWin = new BrowserWindow({
      x: barX,
      y: barY,
      width: barW,
      height: barH,
      title: "Vektor AI — Запись области экрана",
      frame: false,
      thickFrame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: true,
      hasShadow: false,
      show: false,
      icon: getAssetPath("icon.png"),
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    regionRecWin = barWin;
    barWin.setAlwaysOnTop(true, "screen-saver", 4);
    stripNativeWindowFrame(barWin);
    barWin.loadFile(path.join(__dirname, "ui", "region-record.html"));
    barWin.webContents.once("did-finish-load", () => {
      if (!barWin.isDestroyed()) {
        barWin.webContents.send("init-payload", {
          displayId: String(disp.id),
          dispW: db.width,
          dispH: db.height,
          scale,
          relX,
          relY,
          rectW,
          rectH
        });
        try { barWin.showInactive(); } catch (_) { barWin.show(); }
        try { barWin.setAlwaysOnTop(true, "screen-saver", 4); } catch (_) {}
        setRegionRecordGlobalEsc(true);
      }
    });
    barWin.on("closed", () => {
      setRegionRecordGlobalEsc(false);
      if (regionRecBorderWin && !regionRecBorderWin.isDestroyed()) {
        try { regionRecBorderWin.close(); } catch (_) {}
      }
      regionRecBorderWin = null;
      if (regionRecWin === barWin) regionRecWin = null;
    });
  }
  global.__vektorStopRegionRecordIfActive = () => {
    if (regionRecWin && !regionRecWin.isDestroyed() && regionRecWin.isVisible()) {
      try { regionRecWin.webContents.send("region-record-stop"); } catch (_) {}
      return true;
    }
    return false;
  };

  ipcMain.on("region-record-phase", (_ev, { phase } = {}) => {
    if (regionRecBorderWin && !regionRecBorderWin.isDestroyed()) {
      try { regionRecBorderWin.webContents.send("region-record-phase", String(phase || "")); } catch (_) {}
    }
    if (phase === "done") {
      setRegionRecordGlobalEsc(false);
    }
  });

  ipcMain.on("region-record-resize", (_ev, { width, height } = {}) => {
    if (!regionRecWin || regionRecWin.isDestroyed()) return;
    try {
      const b = regionRecWin.getBounds();
      const disp = screen.getDisplayNearestPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }) || screen.getPrimaryDisplay();
      const db = disp.bounds;
      const nw = Math.max(220, Math.min(db.width - 16, Math.round(Number(width) || b.width)));
      const nh = Math.max(46, Math.min(90, Math.round(Number(height) || b.height)));
      const centerX = b.x + b.width / 2;
      const nx = Math.max(db.x + 6, Math.min(db.x + db.width - nw - 6, Math.round(centerX - nw / 2)));
      regionRecWin.setBounds({ x: nx, y: b.y, width: nw, height: nh });
    } catch (_) {}
  });

  ipcMain.handle("region-record-preview", async (_ev, { base64, width = 560, height = 380 } = {}) => {
    try {
      const buf = Buffer.from(String(base64 || ""), "base64");
      if (!buf.length) return { ok: false };
      const tmpPath = path.join(os.tmpdir(), `vektor_preview_${Date.now()}.webm`);
      fs.writeFileSync(tmpPath, buf);
      const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay();
      const wa = disp.workArea;
      const w = Math.max(420, Math.min(wa.width - 80, Math.round(width) + 40));
      const h = Math.max(300, Math.min(wa.height - 80, Math.round(height) + 90));
      const x = Math.round(wa.x + (wa.width - w) / 2);
      const y = Math.round(wa.y + (wa.height - h) / 2);
      const pvWin = new BrowserWindow({
        x, y, width: w, height: h,
        title: "Предпросмотр записи — Vektor AI",
        frame: false,
        transparent: false,
        backgroundColor: "#0f131f",
        resizable: true,
        alwaysOnTop: true,
        show: false,
        icon: getAssetPath("icon.png"),
        webPreferences: {
          preload: path.join(__dirname, "preload.js"),
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      pvWin.loadFile(path.join(__dirname, "ui", "region-preview.html"));
      pvWin.webContents.once("did-finish-load", () => {
        if (!pvWin.isDestroyed()) {
          const fileUrl = "file:///" + tmpPath.replace(/\\/g, "/");
          pvWin.webContents.send("init-payload", { videoUrl: fileUrl });
          pvWin.show();
          pvWin.focus();
        }
      });
      pvWin.on("closed", () => {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка предпросмотра" };
    }
  });

  ipcMain.handle("region-record-get-source", async (_ev, { displayId } = {}) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 }
      });
      const hit = sources.find((s) => String(s.display_id || "") === String(displayId || "")) || sources[0];
      if (!hit) return { ok: false, error: "Экран не найден" };
      return { ok: true, sourceId: hit.id };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка захвата экрана" };
    }
  });

  ipcMain.handle("region-record-save", async (_ev, { base64, ext = "webm", copyToClipboard = false } = {}) => {
    try {
      const safeExt = ext === "gif" ? "gif" : "webm";
      const dir = getScreenshotSaveDir();
      fs.mkdirSync(dir, { recursive: true });
      const d = new Date();
      const pad2 = (n) => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
      const filePath = path.join(dir, `VektorAI_rec_${stamp}.${safeExt}`);
      const buf = Buffer.from(String(base64 || ""), "base64");
      if (!buf.length) return { ok: false, error: "Пустая запись" };
      fs.writeFileSync(filePath, buf);
      if (copyToClipboard && process.platform === "win32") {
        const psEsc = filePath.replace(/'/g, "''");
        await new Promise((resolve) => {
          execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", `Set-Clipboard -Path '${psEsc}'`], { windowsHide: true, timeout: 6000 }, () => resolve());
        });
      }
      return { ok: true, path: filePath, bytes: buf.length };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось сохранить запись" };
    }
  });

  ipcMain.on("click-browser-element", (_ev, { browserId, clickId } = {}) => {
    if (!clickId) return;
    const targetId = browserId || findAnyConnectedBrowserId();
    if (targetId) {
      dispatchBridgeCommand(targetId, "click-inspected-element", { clickId });
    }
  });

  ipcMain.handle("edit-browser-element", async (_ev, payload = {}) => {
    const { browserId, clickId, mode, text, linkVal, html } = payload || {};
    if (!clickId) return { ok: false, error: "Элемент не найден" };
    const targetId = browserId || findAnyConnectedBrowserId();
    if (!targetId) return { ok: false, error: "Браузерное расширение не подключено" };
    const res = await requestBrowserBridgeRpc(
      targetId,
      "edit-inspected-element",
      { clickId, mode: mode || "fields", text, linkVal, html },
      1400
    );
    return (res && typeof res === "object") ? res : { ok: false, error: "Нет ответа от страницы браузера" };
  });

  // Связь «Объяснить» <-> «Картинки» и Undo Orb
  ipcMain.on("card-link-action", (ev, payload) => {
    if (!payload) return;
    if (payload.action === "restore-undo" && payload.targetWinId) {
      restoreStashedWindow(payload.targetWinId);
      return;
    }
    if (payload.action === "expire-undo") {
      dismissUndoWindow(true);
      return;
    }

    const srcWin = BrowserWindow.fromWebContents(ev.sender);
    if (!srcWin) return;
    const meta = cardMeta.get(srcWin.id);
    if (!meta) return;

    if (payload.action === "restore-explain" && meta.linkedExplainId) {
      restoreStashedWindow(meta.linkedExplainId);
    } else if (payload.action === "restore-gallery" && meta.linkedGalleryId) {
      restoreStashedWindow(meta.linkedGalleryId);
    }
  });

  // Фоновая музыка
  ipcMain.handle("ambient-get-state", () => getPublicAmbientState());
  ipcMain.handle("ambient-set-state", (_ev, patch) => {
    updateAmbientConfig(patch || {});
    return getPublicAmbientState();
  });
  ipcMain.on("ambient-engine-ready", () => {
    ambientReady = true;
    sendAmbientCommand(false);
    // Запускаем AudioMonitor только если фоновая музыка реально включена (экономит CPU/RAM на слабых ПК)
    if (appConfig.ambient.enabled && appConfig.ambient.autoDuck) {
      setTimeout(() => startSystemAudioMonitor(), 800);
    }
  });

  // Скриншот экрана для F8 агента
  ipcMain.handle("capture-screen-for-agent", async () => {
    const wasVisible = agentWin && !agentWin.isDestroyed() && agentWin.isVisible();
    if (wasVisible) try { agentWin.hide(); } catch (_) {}
    await new Promise((r) => setTimeout(r, 90));

    let dataUrl = null;
    try {
      const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: Math.min(1600, disp.bounds.width), height: Math.min(1000, disp.bounds.height) }
      });
      const matched = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[0];
      if (matched) dataUrl = matched.thumbnail.toDataURL();
    } catch (_) {}

    if (wasVisible && agentWin && !agentWin.isDestroyed()) try { agentWin.show(); } catch (_) {}
    return { success: Boolean(dataUrl), dataUrl };
  });

  function formatAttachSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} Б`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
    return `${(n / (1024 * 1024)).toFixed(1)} МБ`;
  }

  function nativeImgToDataUrl(img) {
    if (!img || img.isEmpty()) return "";
    let target = img;
    const sz = img.getSize();
    if (sz.width > 1600 || sz.height > 1600) {
      target = sz.width >= sz.height ? img.resize({ width: 1600 }) : img.resize({ height: 1600 });
    }
    try {
      const jpg = target.toJPEG(86);
      if (jpg && jpg.length > 0) return `data:image/jpeg;base64,${jpg.toString("base64")}`;
    } catch (_) {}
    return target.toDataURL();
  }

  function readFilePathAsAttachment(rawPath) {
    const filePath = String(rawPath || "").trim().replace(/^"|"$/g, "");
    if (!filePath || !fs.existsSync(filePath)) return null;
    const st = fs.statSync(filePath);
    const name = path.basename(filePath) || filePath;
    if (st.isDirectory()) {
      return {
        kind: "file",
        name,
        path: filePath,
        sizeText: "папка",
        isDir: true
      };
    }
    const ext = path.extname(name).toLowerCase();
    const sizeText = formatAttachSize(st.size);
    const imageExts = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".ico"]);
    const audioExts = new Set([".ogg", ".oga", ".opus", ".mp3", ".wav", ".m4a", ".webm", ".aac", ".flac"]);
    if (audioExts.has(ext) && st.size <= 25 * 1024 * 1024) {
      return { kind: "audio", name, path: filePath, sizeText, ext: ext.replace(/^\./, "") };
    }
    if (imageExts.has(ext)) {
      let dataUrl = "";
      try {
        const img = nativeImage.createFromPath(filePath);
        if (img && !img.isEmpty()) dataUrl = nativeImgToDataUrl(img);
      } catch (_) {}
      if (!dataUrl && st.size <= 5 * 1024 * 1024) {
        const mime = ext === ".png" ? "image/png" : (ext === ".webp" ? "image/webp" : (ext === ".gif" ? "image/gif" : "image/jpeg"));
        dataUrl = `data:${mime};base64,${fs.readFileSync(filePath).toString("base64")}`;
      }
      if (dataUrl) {
        return { kind: "image", name, path: filePath, sizeText, dataUrl };
      }
    }

    // Пробуем прочитать как текстовый/кодовый файл
    const MAX_READ = 96 * 1024;
    let buf;
    try {
      const fd = fs.openSync(filePath, "r");
      const toRead = Math.min(st.size, MAX_READ);
      buf = Buffer.alloc(toRead);
      fs.readSync(fd, buf, 0, toRead, 0);
      fs.closeSync(fd);
    } catch (_) {
      return { kind: "file", name, path: filePath, sizeText, isBinary: true };
    }

    const probeLen = Math.min(buf.length, 4096);
    let hasNull = false;
    for (let i = 0; i < probeLen; i++) {
      if (buf[i] === 0) { hasNull = true; break; }
    }
    if (hasNull) {
      return { kind: "file", name, path: filePath, sizeText, isBinary: true };
    }

    const content = buf.toString("utf8");
    return {
      kind: "text",
      name,
      path: filePath,
      sizeText,
      content: content.slice(0, 80000),
      truncated: st.size > MAX_READ || content.length > 80000
    };
  }

  ipcMain.handle("pick-agent-files", async (ev) => {
    try {
      const win = BrowserWindow.fromWebContents(ev.sender);
      const wasTop = win && !win.isDestroyed() && win.isAlwaysOnTop();
      if (wasTop) win.setAlwaysOnTop(false, "normal", 0);
      const res = await dialog.showOpenDialog(win || undefined, {
        title: "Прикрепить файлы в чат",
        properties: ["openFile", "multiSelections"],
        filters: [
          { name: "Все файлы", extensions: ["*"] },
          { name: "Голосовые и аудио (.ogg, .mp3, .wav)", extensions: ["ogg", "oga", "opus", "mp3", "wav", "m4a", "webm", "aac", "flac"] },
          { name: "Изображения", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] },
          { name: "Текст и код", extensions: ["txt", "md", "js", "ts", "py", "html", "css", "json", "xml", "csv", "log", "bat", "ps1", "cs", "cpp", "java", "sql", "yml", "yaml"] }
        ]
      });
      if (wasTop && win && !win.isDestroyed()) win.setAlwaysOnTop(true, "screen-saver", 1);
      if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: true, items: [] };
      const items = res.filePaths.map(readFilePathAsAttachment).filter(Boolean);
      return { ok: true, items };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось выбрать файл", items: [] };
    }
  });

  ipcMain.handle("read-agent-file-paths", (_ev, { paths } = {}) => {
    try {
      const arr = Array.isArray(paths) ? paths.slice(0, 12) : [];
      const items = arr.map(readFilePathAsAttachment).filter(Boolean);
      return { ok: true, items };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось прочитать файлы", items: [] };
    }
  });

  ipcMain.handle("read-clipboard-attachments", () => {
    try {
      const items = [];
      const img = clipboard.readImage();
      if (img && !img.isEmpty()) {
        const dataUrl = nativeImgToDataUrl(img);
        if (dataUrl) {
          const sz = img.getSize();
          items.push({
            kind: "image",
            name: `Буфер ${sz.width}×${sz.height}.png`,
            sizeText: formatAttachSize(Math.round(dataUrl.length * 0.75)),
            dataUrl
          });
        }
      }
      if (!items.length) {
        try {
          const rawBuf = clipboard.readBuffer("FileNameW");
          if (rawBuf && rawBuf.length >= 4) {
            const decoded = rawBuf.toString("utf16le").split("\0")[0].trim();
            if (decoded && fs.existsSync(decoded)) {
              const att = readFilePathAsAttachment(decoded);
              if (att) items.push(att);
            }
          }
        } catch (_) {}
      }
      return { ok: true, items };
    } catch (err) {
      return { ok: false, items: [], error: (err && err.message) || "Ошибка буфера" };
    }
  });

  // Живые курсы валют (ЦБ РФ / open.er-api, кэш 30 мин, 0 ₽) — для умных подсказок в меню выделения текста
  let exchangeRatesCache = { rates: null, updatedAt: 0 };
  ipcMain.handle("get-exchange-rates", async () => {
    const TTL = 30 * 60 * 1000;
    if (exchangeRatesCache.rates && Date.now() - exchangeRatesCache.updatedAt < TTL) {
      return { ok: true, rates: exchangeRatesCache.rates };
    }
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 5000);
      const r = await fetch("https://www.cbr-xml-daily.ru/daily_json.js", { signal: ctrl.signal });
      clearTimeout(tm);
      if (r.ok) {
        const j = await r.json();
        const val = j && j.Valute;
        if (val && typeof val === "object") {
          const rates = {};
          for (const code of Object.keys(val)) {
            const item = val[code];
            if (item && Number(item.Value) > 0 && Number(item.Nominal) > 0) {
              rates[code.toUpperCase()] = Number(item.Value) / Number(item.Nominal);
            }
          }
          if (rates.USD) {
            exchangeRatesCache = { rates, updatedAt: Date.now() };
            return { ok: true, rates };
          }
        }
      }
    } catch (_) {}
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 5000);
      const r = await fetch("https://open.er-api.com/v6/latest/RUB", { signal: ctrl.signal });
      clearTimeout(tm);
      if (r.ok) {
        const j = await r.json();
        if (j && j.rates && typeof j.rates === "object") {
          const rates = {};
          for (const [k, v] of Object.entries(j.rates)) {
            if (Number(v) > 0) rates[k.toUpperCase()] = 1 / Number(v);
          }
          if (rates.USD) {
            exchangeRatesCache = { rates, updatedAt: Date.now() };
            return { ok: true, rates };
          }
        }
      }
    } catch (_) {}
    return { ok: false, rates: exchangeRatesCache.rates || null };
  });

  // Плавающая мини-пилюля «Озвучка… [⏹ Стоп]» поверх всех окон во время TTS
  let ttsPillWin = null;
  function closeTtsPillWindow() {
    if (ttsPillWin && !ttsPillWin.isDestroyed()) {
      try { ttsPillWin.close(); } catch (_) {}
    }
    ttsPillWin = null;
  }
  function openTtsPillWindow() {
    if (ttsPillWin && !ttsPillWin.isDestroyed()) {
      try { ttsPillWin.showInactive(); } catch (_) {}
      return;
    }
    try {
      const disp = screen.getPrimaryDisplay();
      const wa = disp.workArea;
      const w = 196;
      const h = 42;
      ttsPillWin = new BrowserWindow({
        x: Math.round(wa.x + wa.width - w - 18),
        y: Math.round(wa.y + wa.height - h - 18),
        width: w,
        height: h,
        title: "Vektor AI",
        frame: false,
        thickFrame: false,
        transparent: true,
        backgroundColor: "#00000000",
        resizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        focusable: false,
        alwaysOnTop: true,
        hasShadow: false,
        show: false,
        webPreferences: {
          preload: path.join(__dirname, "preload.js"),
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      ttsPillWin.setAlwaysOnTop(true, "screen-saver");
      stripNativeWindowFrame(ttsPillWin);
      ttsPillWin.loadFile(path.join(__dirname, "ui", "tts-pill.html"));
      ttsPillWin.once("ready-to-show", () => {
        if (ttsPillWin && !ttsPillWin.isDestroyed()) {
          ttsPillWin.showInactive();
        }
      });
      ttsPillWin.on("closed", () => { ttsPillWin = null; });
    } catch (_) {}
  }

  // Бесплатная фоновая озвучка текста (0 ₽) через скрытое окно ambientWin (не обрывается при закрытии тулбара)
  ipcMain.handle("speak-text-tts", async (_ev, { text = "" } = {}) => {
    const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 6000);
    if (!clean) return { ok: false };
    try {
      if (!ambientWin || ambientWin.isDestroyed()) {
        createAmbientEngineWindow();
        await new Promise((resolve) => {
          if (!ambientWin || ambientWin.isDestroyed()) return resolve();
          if (ambientWin.webContents.isLoading()) {
            ambientWin.webContents.once("did-finish-load", () => setTimeout(resolve, 120));
          } else {
            resolve();
          }
        });
      }
      if (ambientWin && !ambientWin.isDestroyed()) {
        ambientWin.webContents.send("ambient-command", { type: "tts", text: clean });
        return { ok: true };
      }
    } catch (_) {}
    return { ok: false };
  });

  ipcMain.handle("stop-text-tts", () => {
    closeTtsPillWindow();
    if (ambientWin && !ambientWin.isDestroyed()) {
      try { ambientWin.webContents.send("ambient-command", { type: "tts-stop" }); } catch (_) {}
    }
    return { ok: true };
  });

  ipcMain.on("tts-state-changed", (_ev, { speaking = false } = {}) => {
    if (speaking) openTtsPillWindow();
    else closeTtsPillWindow();
  });

  ipcMain.on("preview-toolbar", (_ev, { text = "$49" } = {}) => {
    const cursor = screen.getCursorScreenPoint();
    openFloatingToolbar({ mode: "text", text: String(text || "$49"), cursor, sourceHwnd: "" });
  });

  // Скриптованный перевод текста с выбором движка: google (0 ₽ по умолчанию) | yandex (0 ₽) | ai (ИИ-перевод)
  ipcMain.handle("translate", async (_ev, { text, provider = "google" } = {}) => {
    const raw = String(text || "").trim();
    if (!raw) return { error: "Пустой текст" };
    const mode = ["google", "yandex", "ai"].includes(String(provider || "").toLowerCase())
      ? String(provider).toLowerCase()
      : "google";

    const safeJson = (txt) => {
      const s = String(txt || "").trim();
      if (!s || s.startsWith("<")) return null;
      try { return JSON.parse(s); } catch (_) { return null; }
    };
    const fetchWithTimeout = async (url, opts = {}, ms = 7500) => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), ms);
      try {
        return await fetch(url, { ...opts, signal: ctrl.signal });
      } finally {
        clearTimeout(t);
      }
    };
    const uaHeaders = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept": "application/json, text/plain, */*"
    };

    if (mode === "google") {
      // 1. Google Translate GTX (POST — 0 ₽, без лимита длины URL)
      try {
        const res = await fetchWithTimeout(
          "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t",
          {
            method: "POST",
            headers: { ...uaHeaders, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: "q=" + encodeURIComponent(raw)
          }
        );
        if (res.ok) {
          const data = safeJson(await res.text());
          if (Array.isArray(data) && Array.isArray(data[0])) {
            const translation = data[0].map((s) => (Array.isArray(s) ? s[0] : "")).join("").trim();
            const detectedLang = (typeof data[2] === "string" && data[2]) || "auto";
            if (translation) return { success: true, translation, detectedLang, provider: "google" };
          }
        }
      } catch (_) {}

      // 2. Резерв Google clients5 (0 ₽)
      try {
        const res = await fetchWithTimeout(
          "https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=ru",
          {
            method: "POST",
            headers: { ...uaHeaders, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: "q=" + encodeURIComponent(raw)
          }
        );
        if (res.ok) {
          const data = safeJson(await res.text());
          if (Array.isArray(data) && data.length) {
            let translation = "";
            let detectedLang = "auto";
            if (Array.isArray(data[0])) {
              translation = data.map((row) => (Array.isArray(row) ? row[0] : String(row || ""))).join("").trim();
              if (typeof data[0][1] === "string") detectedLang = data[0][1];
            } else if (typeof data[0] === "string") {
              translation = data.join("").trim();
            }
            if (translation) return { success: true, translation, detectedLang, provider: "google" };
          }
        }
      } catch (_) {}

      return { error: "Google Переводчик временно недоступен. Попробуйте Яндекс или ИИ-перевод." };
    }

    if (mode === "yandex") {
      try {
        const res = await fetchWithTimeout(
          "https://translate.yandex.net/api/v1/tr.json/translate?srv=browser_video_translation&lang=ru",
          {
            method: "POST",
            headers: { ...uaHeaders, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: "text=" + encodeURIComponent(raw.slice(0, 8000))
          },
          8000
        );
        if (res.ok) {
          const data = safeJson(await res.text());
          if (data && Array.isArray(data.text) && data.text.length) {
            const translation = data.text.join("\n").trim();
            const langPair = String(data.lang || "");
            const detectedLang = langPair.includes("-") ? langPair.split("-")[0] : "auto";
            if (translation) return { success: true, translation, detectedLang, provider: "yandex" };
          }
        }
      } catch (_) {}
      return { error: "Яндекс Переводчик временно недоступен. Попробуйте Google или ИИ-перевод." };
    }

    // mode === "ai" (ИИ-перевод через RouterAI)
    try {
      const apiKey = (appConfig.deepseekApiKey && appConfig.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
      const apiUrl = (appConfig.deepseekApiUrl && appConfig.deepseekApiUrl.trim()) || DEFAULT_DEEPSEEK_URL;
      const modelId = (appConfig.deepseekModel && appConfig.deepseekModel.trim()) || DEFAULT_DEEPSEEK_MODEL;
      if (!apiKey) {
        return {
          errorCode: "ROUTERAI_KEY_MISSING",
          error: "Для ИИ-перевода нужен API-ключ RouterAI (работает без VPN, ~0,01–0,03 ₽ за запрос). Бесплатно за 0 ₽ доступны Google и Яндекс."
        };
      }
      const res = await fetchWithTimeout(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: modelId,
          messages: [
            { role: "system", content: "Переведи текст пользователя на естественный, грамотный русский язык, сохраняя смысл, стиль и переносы строк. Выведи ТОЛЬКО перевод, без пояснений и кавычек." },
            { role: "user", content: raw.slice(0, 4500) }
          ],
          temperature: 0.25,
          max_tokens: 1800,
          reasoning: { enabled: false }
        })
      }, 15000);
      if (res.ok) {
        const data = safeJson(await res.text());
        const content = data && data.choices && data.choices[0] && data.choices[0].message && String(data.choices[0].message.content || "").trim();
        if (content) {
          return { success: true, translation: content, detectedLang: "ai", provider: "ai" };
        }
      }
      if (res.status === 401) {
        return {
          errorCode: "ROUTERAI_KEY_INVALID",
          error: "API-ключ RouterAI не подошёл или недействителен (401). Проверьте ключ по кнопке «RouterAI»."
        };
      }
      if (res.status === 402) {
        return {
          errorCode: "ROUTERAI_LOW_BALANCE",
          error: "На балансе RouterAI недостаточно средств для ИИ-перевода. Пополните счёт или выберите бесплатный перевод Google / Яндекс (0 ₽)."
        };
      }
      return { error: `ИИ-перевод вернул ошибку (HTTP ${res.status}).` };
    } catch (_) {
      return { error: "Не удалось выполнить ИИ-перевод. Проверьте соединение или ключ." };
    }
  });

  // Поиск картинок Bing + Wikimedia Commons
  ipcMain.handle("search-images", async (_ev, { query, first = 1, count = 24 }) => {
    const cleanQuery = String(query || "").replace(/\s+/g, " ").trim().slice(0, 90);
    if (!cleanQuery) return { success: false, error: "Пустой запрос" };

    const decodeHtml = (s) =>
      String(s || "")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");

    const images = [];
    const seen = new Set();

    try {
      const bingUrl = `https://www.bing.com/images/async?q=${encodeURIComponent(cleanQuery)}&first=${first}&count=${count}&adlt=moderate`;
      const resp = await fetch(bingUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"
        }
      });
      if (resp.ok) {
        const html = await resp.text();
        const re = /m="([^"]+)"/g;
        let m;
        while ((m = re.exec(html)) !== null) {
          try {
            const obj = JSON.parse(decodeHtml(m[1]));
            const thumb = obj && (obj.turl || obj.murl);
            const full = obj && (obj.murl || obj.turl);
            if (!thumb || !/^https?:\/\//i.test(thumb)) continue;
            const key = full || thumb;
            if (seen.has(key)) continue;
            seen.add(key);
            images.push({ thumb, full, title: (obj && obj.t) || cleanQuery });
            if (images.length >= count) break;
          } catch (_) {}
        }
      }
    } catch (_) {}

    if (images.length === 0 && first === 1) {
      try {
        const wikiUrl =
          `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
          `&gsrsearch=${encodeURIComponent(cleanQuery)}&gsrnamespace=6&gsrlimit=18` +
          `&prop=imageinfo&iiprop=url&iiurlwidth=480&format=json`;
        const r = await fetch(wikiUrl);
        if (r.ok) {
          const j = await r.json();
          const pages = j && j.query && j.query.pages ? Object.values(j.query.pages) : [];
          for (const p of pages) {
            const info = p && p.imageinfo && p.imageinfo[0];
            if (!info) continue;
            const thumb = info.thumburl || info.url;
            const full = info.url || info.thumburl;
            if (!thumb || /\.(svg|pdf|ogg|webm|tif)$/i.test(full || "")) continue;
            if (seen.has(full)) continue;
            seen.add(full);
            images.push({ thumb, full, title: (p.title || "").replace(/^File:/i, "") });
          }
        }
      } catch (_) {}
    }

    return { success: true, images, hasMore: images.length >= 10 };
  });

  ipcMain.handle("pc-agent-exec", async (_ev, action) => executePcAgentAction(action));
  ipcMain.handle("pc-agent-local-fast", async (_ev, payload) => {
    const res = await tryLocalFastScript(payload);
    if (res && res.handled) recordZeroRubSaving("script");
    return res;
  });
  ipcMain.handle("pc-agent-undo", async (_ev, { undoId } = {}) => undoPcAgentAction(undoId));
  ipcMain.handle("pc-agent-undo-batch", async (_ev, { undoIds } = {}) => undoPcAgentBatch(undoIds));
  ipcMain.handle("agent-set-permission-mode", async (_ev, { mode, relaunchStandard } = {}) => {
    const target = mode === "turbo" ? "turbo" : "standard";
    const psEsc = (s) => String(s || "").replace(/'/g, "''");

    if (target === "turbo") {
      if (isAppRunningAsAdmin) {
        appConfig.agentPermissionMode = "turbo";
        saveConfig();
        return { ok: true, mode: "turbo", isAdmin: true, relaunched: false };
      }
      // Запрашиваем права администратора через стандартный Windows UAC (RunAs)
      const prevMode = appConfig.agentPermissionMode || "standard";
      appConfig.agentPermissionMode = "turbo";
      saveConfig();
      const exePath = process.execPath;
      const launchArgs = app.isPackaged ? ["--open-f8"] : [app.getAppPath(), "--open-f8"];
      const argListPs = launchArgs.map((a) => `'${psEsc(a)}'`).join(",");
      const psCmd = `Start-Process -FilePath '${psEsc(exePath)}' -ArgumentList @(${argListPs}) -Verb RunAs`;
      const okUac = await new Promise((resolve) => {
        execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psCmd], { windowsHide: true, timeout: 60000 }, (err) => {
          resolve(!err);
        });
      });
      if (!okUac) {
        appConfig.agentPermissionMode = prevMode === "turbo" ? "standard" : prevMode;
        saveConfig();
        return { ok: false, cancelled: true, mode: appConfig.agentPermissionMode, isAdmin: false };
      }
      // Пользователь подтвердил UAC — освобождаем single-instance lock и тихо выходим, чтобы поднятый процесс сразу открыл F8
      setTimeout(() => {
        try { app.releaseSingleInstanceLock(); } catch (_) {}
        try { app.isQuitting = true; } catch (_) {}
        app.exit(0);
      }, 120);
      return { ok: true, mode: "turbo", isAdmin: true, relaunched: true };
    }

    // Переключение на стандартный режим (без прав администратора)
    appConfig.agentPermissionMode = "standard";
    saveConfig();
    if (relaunchStandard && isAppRunningAsAdmin && app.isPackaged) {
      // explorer.exe всегда работает на обычном (non-elevated) уровне — запуск через него снимает права админа!
      try {
        spawn("explorer.exe", [process.execPath], { detached: true, stdio: "ignore" }).unref();
        setTimeout(() => {
          try { app.releaseSingleInstanceLock(); } catch (_) {}
          try { app.isQuitting = true; } catch (_) {}
          app.exit(0);
        }, 200);
        return { ok: true, mode: "standard", isAdmin: false, relaunched: true };
      } catch (_) {}
    }
    return { ok: true, mode: "standard", isAdmin: isAppRunningAsAdmin, relaunched: false };
  });
  ipcMain.on("pc-agent-open-path", (_ev, { filePath, showInFolder, openMode } = {}) => {
    if (!filePath) return;
    try {
      const full = resolvePcAgentPath(filePath);
      if (openMode === "notepad" || showInFolder === "notepad") {
        spawn("notepad.exe", [full], { detached: true, stdio: "ignore" }).unref();
      } else if (showInFolder) {
        shell.showItemInFolder(full);
      } else {
        shell.openPath(full);
      }
    } catch (_) {}
  });

  // Стриминг ИИ (DeepSeek / RouterAI / Google Gemini API)
  ipcMain.on("stream-abort", (_ev, { streamId }) => {
    const ctrl = activeStreams.get(streamId);
    if (ctrl) ctrl.abort();
  });

  ipcMain.on("agent-pro-hud-status", (_ev, payload = {}) => {
    if (typeof payload.step === "number") agentProCurrentStep = payload.step;
    if (agentProEscRegistered || payload.state === "done" || payload.state === "aborted" || payload.state === "question") {
      updateAgentProHud(payload);
    }
  });

  ipcMain.on("agent-pro-hud-resize", (_ev, { height } = {}) => {
    if (!agentProHudInteractive || !agentProHudWin || agentProHudWin.isDestroyed()) return;
    const h = Math.round(Number(height));
    if (isFinite(h) && h >= 150 && h <= 460) {
      positionAgentProHudWindow(392, h);
    }
  });

  ipcMain.on("agent-pro-hud-reply", async (_ev, payload = {}) => {
    const act = String(payload.action || "reply");
    if (act === "dismiss") {
      hideAgentProHudNow();
      return;
    }
    if (act === "open_chat") {
      hideAgentProHudNow();
      if (agentWin && !agentWin.isDestroyed()) {
        try { bringWindowAboveEverything(agentWin, agentWin.isAlwaysOnTop()); } catch (_) {}
      }
      return;
    }
    const text = String(payload.text || "").trim();
    if (!text) return;
    setAgentProHudInteractive(false);
    // Возвращаем фокус в окно браузера/приложения, с которым работал агент, чтобы click_text/screen_observe не сбились!
    if (agentProLastAppHwnd > 0) {
      try {
        await runWinGuiAgent(["focus_window", Buffer.from(String(agentProLastAppHwnd), "utf8").toString("base64")], 2500);
      } catch (_) {}
    }
    updateAgentProHud({
      state: "running",
      step: 1,
      text: `💬 Ответ принят: «${text.slice(0, 30)}${text.length > 30 ? "…" : ""}»`,
      forceShow: true
    });
    if (agentWin && !agentWin.isDestroyed()) {
      try {
        agentWin.webContents.send("agent-pro-hud-reply", {
          text,
          tabId: payload.tabId || "",
          choiceIndex: typeof payload.choiceIndex === "number" ? payload.choiceIndex : -1
        });
      } catch (_) {}
    }
  });

  ipcMain.handle("set-agent-pro-running", async (_ev, { running, recordCost, aborted, question, quietFinish } = {}) => {
    const apCfg = getAgentProConfigNormalized();
    if (running) {
      agentProCurrentStep = 1;
      agentProQuietFinish = false;
      setAgentProGlobalEsc(true);
      if (agentProRunStartBal === null && typeof routerBalanceCache.value === "number" && isFinite(routerBalanceCache.value)) {
        agentProRunStartBal = routerBalanceCache.value;
      }
      updateAgentProHud({ state: "running", step: 1, text: "Думаю и планирую", hideIfHidden: true });
      return { ok: true, running: true };
    }
    setAgentProGlobalEsc(false);
    const isQuiet = Boolean(quietFinish || agentProQuietFinish);
    agentProQuietFinish = false;
    const qMode = question && question.mode ? String(question.mode) : "";
    const isErrMode = qMode === "error";
    const isIncMode = qMode === "incomplete";
    const hasQ = Boolean(question && (isErrMode || isIncMode || (!aborted && (question.summary || (Array.isArray(question.choices) && question.choices.length)))));
    if (isQuiet && !aborted && !isErrMode && !isIncMode && !(hasQ && qMode === "question")) {
      // Задание выполнено — тихо сворачиваем окно чата (если открыто), коротко показываем «✅ Готово» в HUD и плавно скрываем, НЕ забирая фокус!
      if (agentWin && !agentWin.isDestroyed() && agentWin.isVisible() && !agentWin.isMinimized()) {
        try { agentWin.minimize(); } catch (_) {}
      }
      if (apCfg.showFloatingHud) {
        updateAgentProHud({
          state: "done",
          text: "Готово!",
          clearKeys: true,
          autoHideMs: 2000,
          forceShow: true
        });
      } else {
        hideAgentProHudNow();
      }
    } else if (hasQ && apCfg.showFloatingHud && isAgentChatCoveredOrHidden()) {
      updateAgentProHud({
        state: isErrMode ? "error" : (isIncMode ? "incomplete" : "question"),
        questionMode: qMode || "question",
        text: question.title || "",
        questionText: question.summary || "",
        choices: Array.isArray(question.choices) ? question.choices : [],
        tabId: question.tabId || "",
        clearKeys: true,
        forceShow: true
      });
    } else if (apCfg.showFloatingHud && (isAgentChatCoveredOrHidden() || (agentProHudWin && !agentProHudWin.isDestroyed() && agentProHudWin.isVisible()))) {
      updateAgentProHud({
        state: aborted ? "aborted" : "done",
        text: aborted ? "Остановлено пользователем (Esc)" : "Готово!",
        clearKeys: true,
        autoHideMs: 2600,
        forceShow: true
      });
      if (!aborted && apCfg.focusChatOnDone && agentWin && !agentWin.isDestroyed()) {
        try { bringWindowAboveEverything(agentWin, agentWin.isAlwaysOnTop()); } catch (_) {}
      }
    } else {
      hideAgentProHudNow();
    }
    let recordedRub = null;
    if (recordCost && typeof agentProRunStartBal === "number" && isFinite(agentProRunStartBal)) {
      const startB = agentProRunStartBal;
      agentProRunStartBal = null;
      try {
        await fetchRouterBalance(true);
        const endB = routerBalanceCache.value;
        if (typeof endB === "number" && isFinite(endB)) {
          const delta = Math.round(Math.max(0, startB - endB) * 10000) / 10000;
          if (delta > 0.001 && delta < 500) {
            if (!appConfig.agentProStats || typeof appConfig.agentProStats !== "object") {
              appConfig.agentProStats = { runs: 0, totalRub: 0, lastCosts: [] };
            }
            const st = appConfig.agentProStats;
            if (!Array.isArray(st.lastCosts)) st.lastCosts = [];
            st.runs = (Number(st.runs) || 0) + 1;
            st.totalRub = Math.round(((Number(st.totalRub) || 0) + delta) * 10000) / 10000;
            st.lastCosts.push(delta);
            if (st.lastCosts.length > 20) st.lastCosts = st.lastCosts.slice(-20);
            saveConfig();
            recordedRub = delta;
          }
        }
      } catch (_) {}
    } else {
      agentProRunStartBal = null;
    }
    return { ok: true, running: false, recordedRub, stats: appConfig.agentProStats };
  });

  ipcMain.handle("record-agent-pro-cost", (_ev, { costRub } = {}) => {
    const val = Number(costRub);
    if (!appConfig.agentProStats || typeof appConfig.agentProStats !== "object") {
      appConfig.agentProStats = { runs: 0, totalRub: 0, lastCosts: [] };
    }
    const st = appConfig.agentProStats;
    if (!Array.isArray(st.lastCosts)) st.lastCosts = [];
    if (isFinite(val) && val >= 0) {
      st.runs = (Number(st.runs) || 0) + 1;
      st.totalRub = Math.round(((Number(st.totalRub) || 0) + val) * 10000) / 10000;
      st.lastCosts.push(Math.round(val * 10000) / 10000);
      if (st.lastCosts.length > 20) st.lastCosts = st.lastCosts.slice(-20);
      saveConfig();
    }
    return { ok: true, stats: st };
  });

  ipcMain.handle("get-model-capabilities", async (_ev, modelId) => {
    const id = String(modelId || appConfig.agentModel || DEFAULT_GEMINI_MODEL).trim();
    if (id.startsWith("routerai:") && (!routerModelsCache.items || routerModelsCache.items.length === 0)) {
      await Promise.race([
        fetchRouterModelsCatalog(false).catch(() => null),
        new Promise((r) => setTimeout(r, 2500))
      ]);
    }
    return { modelId: id, ...getModelCapabilities(id) };
  });

  ipcMain.on("stream-start", async (ev, payload) => {
    const sender = ev.sender;
    const { streamId, mode, messages, model: requestedModel, pcAgentEnabled, agentProEnabled, companionVoiceMode, workspaceDir } = payload || {};
    const controller = new AbortController();
    activeStreams.set(streamId, controller);

    const sendEv = (data) => {
      if (!sender.isDestroyed()) {
        try { sender.send("stream-event", { streamId, ...data }); } catch (_) {}
      }
    };

    let effectiveModel = requestedModel;
    const apCfg = getAgentProConfigNormalized();

    try {
      let effectiveMessages = Array.isArray(messages) ? messages : [];

      // Авто-оркестратор по умолчанию ВЫКЛЮЧЕН ("off"): работает строго выбранная пользователем модель
      if (mode === "agent" && pcAgentEnabled && agentProEnabled && apCfg.orchestratorMode !== "off") {
        const orchRoute = selectAgentProOrchestratorRoute(requestedModel, effectiveMessages, apCfg);
        if (orchRoute && orchRoute.modelId) {
          effectiveModel = orchRoute.modelId;
          sendEv({ type: "route", role: orchRoute.role, model: orchRoute.modelId, modelLabel: orchRoute.modelLabel });
          if (agentProEscRegistered) {
            updateAgentProHud({ text: `${orchRoute.role} (${orchRoute.modelLabel})` });
          }
        }
      }

      // Убеждаемся, что у нас есть метаданные выбранной RouterAI-модели (supportsTools / supportsVision / supportsTemperature / contextLength)
      if (String(effectiveModel || "").startsWith("routerai:") && (!routerModelsCache.items || routerModelsCache.items.length === 0)) {
        await Promise.race([
          fetchRouterModelsCatalog(false).catch(() => null),
          new Promise((r) => setTimeout(r, 2200))
        ]);
      }
      const modelCaps = getModelCapabilities(effectiveModel);

      const isLocalOllamaEarly = (() => {
        const rm = String(effectiveModel || "");
        if (!rm.startsWith("custom:")) return false;
        const cid = rm.slice("custom:".length);
        const cp = (Array.isArray(appConfig.customProviders) ? appConfig.customProviders : []).find((p) => p && p.id === cid);
        return Boolean(cp && /127\.0\.0\.1:11434|localhost:11434/i.test(String(cp.apiUrl || "")));
      })();

      const isCustomProvider =
        mode === "agent" &&
        effectiveModel &&
        String(effectiveModel).startsWith("custom:");

      const isDirectGemini =
        mode === "agent" &&
        effectiveModel &&
        !String(effectiveModel).startsWith("routerai:") &&
        !isCustomProvider;

      const nowSysDt = new Date();
      const todaySysStr = `${String(nowSysDt.getDate()).padStart(2, "0")}.${String(nowSysDt.getMonth() + 1).padStart(2, "0")}.${nowSysDt.getFullYear()}`;
      const lastUserTextForVoice = (() => {
        if (!companionVoiceMode || !Array.isArray(effectiveMessages) || !effectiveMessages.length) return "";
        for (let i = effectiveMessages.length - 1; i >= 0; i--) {
          if (effectiveMessages[i] && effectiveMessages[i].role === "user") {
            return String(effectiveMessages[i].text || "");
          }
        }
        return "";
      })();
      const voiceNeedsPcTools = !companionVoiceMode || !pcAgentEnabled
        ? Boolean(pcAgentEnabled)
        : /открой|закрой|сверни|разверни|окно|экран|запусти|выключи|перезагрузи|удали|создай|сохрани|файл|папк|проводник|браузер|сайт|ютуб|youtube|гугл|яндекс|поиск|найди|скачай|установи|кликни|нажми|введи|напечатай|скопируй|вставь|скрин|громкост|звук|музык|таймер|будильник|код|скрипт|игр|excel|word|docx|xlsx|pptx|блокнот|терминал|powershell|cmd|discord|telegram|chrome|edge|программ|приложен|переключи|покажи на экране|сделай/i.test(lastUserTextForVoice)
          || effectiveMessages.some((m) => m && (m.role === "tool" || (m.role === "user" && /\[РЕЗУЛЬТАТ С ПК/.test(String(m.text || "")))));

      const useNativeTools = Boolean(mode === "agent" && pcAgentEnabled && voiceNeedsPcTools && modelCaps.supportsTools && !isLocalOllamaEarly);
      if (mode === "agent" && pcAgentEnabled && !modelCaps.supportsTools) {
        sendEv({ type: "capability_notice", supportsTools: false, model: effectiveModel });
      }

      const validWorkspaceDir = (() => {
        const ws = String(workspaceDir || "").trim();
        if (!ws) return "";
        try {
          if (fs.existsSync(ws) && fs.statSync(ws).isDirectory()) return path.resolve(ws);
        } catch (_) {}
        return "";
      })();
      const promptBaseCtx = {
        todayStr: todaySysStr,
        year: String(nowSysDt.getFullYear()),
        workspaceDir: validWorkspaceDir,
        paths: {
          desktop: app.getPath("desktop"),
          documents: app.getPath("documents"),
          downloads: app.getPath("downloads"),
          appData: process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
          localAppData: process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
        },
        office: detectInstalledOfficeSuiteSync(),
        permissionMode: appConfig && appConfig.agentPermissionMode === "turbo" ? "turbo" : "standard",
        autoOpenCreatedFiles: Boolean(appConfig && appConfig.autoOpenCreatedFiles),
        userProfile: appConfig && appConfig.userProfile,
        companionVoiceMode: Boolean(companionVoiceMode)
      };
      const chatOnlySysPrompt = agentPrompts.composeAgentSystemPrompt({
        ...promptBaseCtx,
        useTools: false,
        agentProEnabled: false
      });
      const agentSysPrompt = useNativeTools
        ? agentPrompts.composeAgentSystemPrompt({
            ...promptBaseCtx,
            useTools: true,
            agentProEnabled: Boolean(agentProEnabled)
          })
        : chatOnlySysPrompt;

      // Умная бюджетная компактизация ПОСЛЕ получения modelCaps.contextLength и agentSysPrompt
      if (mode === "agent") {
        effectiveMessages = agentContext.compactCanonicalContext(effectiveMessages, {
          contextLength: modelCaps.contextLength,
          systemPromptChars: agentSysPrompt.length,
          useTools: useNativeTools,
          keepRecentSteps: 7
        });
      }

      // Авто-глаза (Vision Sidecar) для текстовых моделей без vision (и для user, и для tool-скриншотов!)
      if (mode === "agent" && apCfg.autoVisionEyes && !modelCaps.supportsVision && effectiveMessages.length > 0) {
        let lastImgIdx = -1;
        let lastImgs = [];
        for (let k = effectiveMessages.length - 1; k >= 0; k--) {
          const imgs = agentModelAdapter.extractMsgImages(effectiveMessages[k]);
          if (imgs.length > 0) {
            lastImgIdx = k;
            lastImgs = imgs;
            break;
          }
        }
        if (lastImgIdx !== -1 && lastImgs.length > 0) {
          const targetM = effectiveMessages[lastImgIdx];
          const visLabel = getShortModelDisplayName(apCfg.visionModel);
          const visIdForCache = String((apCfg && apCfg.visionModel) || "routerai:deepseek/deepseek-v4.1-flash-1214").replace(/^routerai:/i, "");
          const isCachedVis = visionSidecarCache.has(makeVisionSidecarCacheKey(visIdForCache, lastImgs));
          if (!isCachedVis) {
            sendEv({ type: "route", role: "👁 Vision-глаза", model: apCfg.visionModel, modelLabel: visLabel });
            if (agentProEscRegistered) {
              updateAgentProHud({ text: `👁 Vision-глаза (${visLabel}) осматривают экран` });
            }
          }
          const hintTxt = targetM.role === "tool" ? String(targetM.content || "") : String(targetM.text || "");
          const visDesc = await describeImagesWithVisionSidecar(lastImgs, hintTxt, apCfg, controller.signal);
          if (controller.signal.aborted) {
            sendEv({ type: "aborted", fullText: "" });
            return;
          }
          effectiveMessages = effectiveMessages.map((m, idx) => {
            if (!m) return m;
            const copy = { ...m };
            delete copy.imageDataUrl;
            delete copy.images;
            if (idx === lastImgIdx && visDesc) {
              if (copy.role === "tool") {
                try {
                  const obj = JSON.parse(String(copy.content || "{}"));
                  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
                    obj.vision_analysis = visDesc;
                    copy.content = JSON.stringify(obj);
                  } else {
                    copy.content = `${copy.content || ""}\n\n[👁 ВИЗУАЛЬНЫЙ АНАЛИЗ (${visLabel})]:\n${visDesc}`;
                  }
                } catch (_) {
                  copy.content = `${copy.content || ""}\n\n[👁 ВИЗУАЛЬНЫЙ АНАЛИЗ (${visLabel})]:\n${visDesc}`;
                }
              } else {
                copy.text = `${copy.text || ""}\n\n[👁 ВИЗУАЛЬНЫЙ АНАЛИЗ СКРИНШОТА (${visLabel})]:\n${visDesc}`;
              }
            }
            return copy;
          });
        } else {
          effectiveMessages = effectiveMessages.map((m) => {
            if (!m || (!m.imageDataUrl && !m.images)) return m;
            const copy = { ...m };
            delete copy.imageDataUrl;
            delete copy.images;
            return copy;
          });
        }
      }

      const extractPathHint = (tName, rawArgs) => {
        if (!rawArgs) return "";
        if (tName === "write_file" || tName === "edit_file" || tName === "read_file" || tName === "append_file" || tName === "verify_code") {
          const pm = String(rawArgs).match(/"path"\s*:\s*"([^"]{1,120})/);
          return pm ? pm[1] : "";
        }
        if (tName === "run_command") {
          const cm = String(rawArgs).match(/"command"\s*:\s*"([^"]{1,80})/);
          return cm ? cm[1] : "";
        }
        if (tName === "open_url" || tName === "fetch_url") {
          const um = String(rawArgs).match(/"url"\s*:\s*"([^"]{1,80})/);
          return um ? um[1] : "";
        }
        if (tName === "web_search") {
          const qm = String(rawArgs).match(/"query"\s*:\s*"([^"]{1,80})/);
          return qm ? qm[1] : "";
        }
        return "";
      };

      if (isDirectGemini) {
        const apiKey = (appConfig.geminiApiKey || "").trim() || DEFAULT_GEMINI_KEY;
        const geminiModel = String(effectiveModel).trim().replace(/^models\//i, "");
        const contents = agentModelAdapter.toGeminiContents(effectiveMessages, {
          targetModelId: effectiveModel,
          supportsVision: modelCaps.supportsVision,
          supportsTools: useNativeTools
        });

        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:streamGenerateContent?alt=sse`;
        const callGemini = async (withSysInstruction) => {
          const reqBody = {
            contents: withSysInstruction
              ? contents
              : contents.map((c, idx) => idx === 0
                  ? { ...c, parts: [{ text: `${agentSysPrompt}\n\n---\n\n` }, ...c.parts] }
                  : c),
            generationConfig: {
              temperature: useNativeTools ? 0.15 : (companionVoiceMode ? 0.45 : 0.55),
              maxOutputTokens: companionVoiceMode && !useNativeTools ? 420 : 8192
            }
          };
          if (withSysInstruction && agentSysPrompt) {
            reqBody.systemInstruction = { parts: [{ text: agentSysPrompt }] };
          }
          if (useNativeTools) {
            reqBody.tools = agentToolsSchema.getToolsForGemini({ agentProEnabled });
            reqBody.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
          }
          return await fetch(url, {
            method: "POST",
            signal: controller.signal,
            headers: { "Content-Type": "application/json", "X-goog-api-key": apiKey },
            body: JSON.stringify(reqBody)
          });
        };

        let resp = await callGemini(true);
        if (!resp.ok && resp.status === 400) {
          const firstErr = await resp.json().catch(() => null);
          const firstMsg = (firstErr && firstErr.error && firstErr.error.message) || "";
          if (/developer instruction is not enabled|systemInstruction/i.test(firstMsg)) {
            resp = await callGemini(false);
          } else {
            sendEv({ type: "error", error: formatGoogleApiError(firstMsg, geminiModel, 400) });
            return;
          }
        }

        if (!resp.ok) {
          const errJson = await resp.json().catch(() => null);
          const rawMsg = (errJson && errJson.error && errJson.error.message) || `Ошибка Gemini API (${resp.status})`;
          if (resp.status === 429) {
            recordApiLimit429(requestedModel, rawMsg, resp.headers);
          }
          sendEv({ type: "error", error: formatGoogleApiError(rawMsg, geminiModel, resp.status) });
          return;
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buf = "";
        let fullText = "";
        let geminiTotalTokens = 0;
        let gemThinkChars = 0;
        let gemLastThinkEmit = 0;
        let gemFinishReason = "";
        const geminiToolCalls = [];
        let gemCallSeq = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done || controller.signal.aborted) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() || "";
          for (const raw of lines) {
            const l = raw.trim();
            if (!l.startsWith("data:")) continue;
            try {
              const j = JSON.parse(l.slice(5).trim());
              if (j && j.usageMetadata && typeof j.usageMetadata.totalTokenCount === "number") {
                geminiTotalTokens = j.usageMetadata.totalTokenCount;
              }
              const cand = j?.candidates?.[0];
              if (cand && cand.finishReason) gemFinishReason = String(cand.finishReason);
              const parts = cand?.content?.parts || [];
              for (const p of parts) {
                if (p && p.thought && p.text) {
                  gemThinkChars += String(p.text).length;
                  const now = Date.now();
                  if (!fullText && now - gemLastThinkEmit > 250) {
                    gemLastThinkEmit = now;
                    sendEv({ type: "thinking", estTokens: Math.max(1, Math.round(gemThinkChars / 3.8)) });
                  }
                } else if (p && p.text) {
                  fullText += p.text;
                  sendEv({ type: "chunk", delta: p.text });
                } else if (p && p.functionCall && p.functionCall.name) {
                  const argsStr = JSON.stringify(p.functionCall.args || {});
                  const tc = {
                    id: `call_gem_${Date.now()}_${++gemCallSeq}`,
                    name: String(p.functionCall.name),
                    arguments: argsStr,
                    thoughtSignature: p.thoughtSignature || undefined
                  };
                  geminiToolCalls.push(tc);
                  sendEv({
                    type: "tool_call_progress",
                    name: tc.name,
                    bytes: argsStr.length,
                    pathHint: extractPathHint(tc.name, argsStr)
                  });
                }
              }
            } catch (_) {}
          }
        }

        if (!geminiTotalTokens) {
          geminiTotalTokens = Math.max(10, Math.round((fullText.length + JSON.stringify(contents).length * 0.25) / 4));
        }
        recordApiLimitSuccess(requestedModel, { tokensTotal: geminiTotalTokens, headers: resp.headers });

        if (controller.signal.aborted) {
          sendEv({ type: "aborted", fullText, toolCalls: [], modelId: effectiveModel, finishReason: gemFinishReason });
        } else {
          sendEv({ type: "done", fullText: fullText.trim(), toolCalls: geminiToolCalls, modelId: effectiveModel, finishReason: gemFinishReason });
        }
        sendEv({ type: "cost", cost: 0, provider: "Google API" });
        return;
      }

      // RouterAI или пользовательский OpenAI-совместимый провайдер (OpenRouter / OpenAI / Groq / Ollama и др.)
      const beforeVal = routerBalanceCache.value;
      let apiKey = (appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY;
      let apiUrl = (appConfig.deepseekApiUrl || "").trim() || DEFAULT_DEEPSEEK_URL;
      let model = (appConfig.deepseekModel || DEFAULT_DEEPSEEK_MODEL).trim();
      let isCustomNow = false;
      let customProviderName = "";

      if (isCustomProvider) {
        const cid = String(effectiveModel).slice("custom:".length);
        const cp = (appConfig.customProviders || []).find((x) => x.id === cid);
        if (!cp || !cp.apiUrl || !cp.model) {
          sendEv({ type: "error", error: "Выбранный пользовательский ИИ-провайдер не найден или удалён. Выберите модель в списке." });
          return;
        }
        isCustomNow = true;
        customProviderName = cp.name || "Свой ИИ";
        apiKey = String(cp.apiKey || "").trim();
        apiUrl = String(cp.apiUrl || "").trim();
        model = String(cp.model || "").trim();
      } else if (mode === "agent" && effectiveModel && String(effectiveModel).startsWith("routerai:")) {
        model = String(effectiveModel).slice("routerai:".length);
      }

      if (!isCustomNow && !apiKey) {
        sendEv({
          type: "error",
          errorCode: "ROUTERAI_KEY_MISSING",
          error: "Для работы ИИ-функций нужно привязать API-ключ RouterAI (работает в РФ без VPN, в среднем ~0,01–0,03 ₽ за запрос)."
        });
        return;
      }

      const sysPrompt =
        mode === "ocr_translate"
          ? OCR_TRANSLATE_SYSTEM_PROMPT
          : mode === "ocr_explain"
            ? OCR_EXPLAIN_SYSTEM_PROMPT
            : mode === "ocr_ask"
              ? OCR_ASK_SYSTEM_PROMPT
              : mode === "ocr_link"
              ? OCR_LINK_SYSTEM_PROMPT
              : mode === "agent"
                ? agentSysPrompt
                : EXPLAIN_SYSTEM_PROMPT;

      const openAiMessages = agentModelAdapter.toOpenAIChatMessages(effectiveMessages, {
        systemPrompt: sysPrompt,
        targetModelId: effectiveModel,
        supportsVision: modelCaps.supportsVision,
        supportsTools: useNativeTools
      });

      const reqHeaders = {
        "Content-Type": "application/json",
        Accept: "text/event-stream"
      };
      if (apiKey) reqHeaders.Authorization = `Bearer ${apiKey}`;

      const isLocalOllamaUrl = isCustomNow && /127\.0\.0\.1:11434|localhost:11434/i.test(String(apiUrl || ""));

      // Для локальной Ollama используем родной /api/chat с увеличенным num_ctx: 8192
      // (чтобы thinking-модели вроде qwen3-vl:8b не упирались в дефолтный лимит 4096 и не обрывались!)
      if (isLocalOllamaUrl) {
        const ollamaChatUrl = String(apiUrl).replace(/\/v1\/chat\/completions\/?$/i, "/api/chat");
        const ollamaMessages = openAiMessages.map((m) => {
          if (Array.isArray(m.content)) {
            let txt = "";
            const imgs = [];
            for (const part of m.content) {
              if (part && part.type === "text" && part.text) txt += (txt ? "\n" : "") + part.text;
              else if (part && part.type === "image_url" && part.image_url && part.image_url.url) {
                const b64 = String(part.image_url.url).replace(/^data:[^;]+;base64,/, "");
                if (b64) imgs.push(b64);
              }
            }
            return imgs.length ? { role: m.role, content: txt, images: imgs } : { role: m.role, content: txt };
          }
          return { role: m.role, content: String(m.content || "") };
        });

        const oResp = await fetch(ollamaChatUrl, {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            stream: true,
            messages: ollamaMessages,
            options: {
              num_ctx: 8192,
              num_predict: mode === "agent" ? 4096 : 2048,
              temperature: mode === "ocr_translate" || mode === "ocr_link" ? 0.2 : 0.55
            }
          })
        });
        if (!oResp.ok || !oResp.body) {
          const errTxt = await oResp.text().catch(() => "");
          sendEv({ type: "error", error: errTxt || `Ollama ответила HTTP ${oResp.status}` });
          return;
        }
        const reader = oResp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buf = "";
        let fullText = "";
        let thinkChars = 0;
        let lastThinkEmit = 0;
        let evalTokens = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done || controller.signal.aborted) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() || "";
          for (const raw of lines) {
            const l = raw.trim();
            if (!l) continue;
            try {
              const parsed = JSON.parse(l);
              if (parsed.error) throw new Error(parsed.error);
              if (parsed.eval_count) evalTokens = Number(parsed.eval_count) || 0;
              const msg = parsed.message || {};
              if (msg.thinking) {
                thinkChars += String(msg.thinking).length;
                const now = Date.now();
                if (!fullText && now - lastThinkEmit > 250) {
                  lastThinkEmit = now;
                  sendEv({ type: "thinking", estTokens: Math.max(1, Math.round(thinkChars / 3.6)) });
                }
              }
              if (msg.content) {
                fullText += msg.content;
                sendEv({ type: "chunk", delta: msg.content });
              }
            } catch (pe) {
              if (pe && pe.message && !/JSON/i.test(pe.message)) throw pe;
            }
          }
        }

        if (controller.signal.aborted) {
          sendEv({ type: "aborted", fullText: fullText.trim() });
        } else {
          sendEv({ type: "done", fullText: fullText.trim() });
        }
        const approxTok = evalTokens || Math.max(10, Math.round(fullText.length / 4));
        recordApiLimitSuccess(requestedModel, { tokensTotal: approxTok, headers: oResp.headers });
        sendEv({ type: "cost", cost: 0, provider: customProviderName || "Ollama (локально)" });
        return;
      }

      const runResponsesApiStream = async (responsesUrl) => {
        const { instructions, input: inputItems } = agentModelAdapter.toOpenAIResponsesInput(effectiveMessages, {
          systemPrompt: sysPrompt,
          supportsVision: modelCaps.supportsVision,
          supportsTools: useNativeTools
        });
        const rBody = {
          model,
          stream: true,
          input: inputItems,
          max_output_tokens: mode === "agent" ? 16384 : 3000
        };
        if (instructions) rBody.instructions = instructions;
        if (useNativeTools) {
          rBody.tools = agentToolsSchema.getToolsForResponsesApi({ agentProEnabled });
          rBody.tool_choice = "auto";
        }

        const rResp = await fetch(responsesUrl, {
          method: "POST",
          signal: controller.signal,
          headers: reqHeaders,
          body: JSON.stringify(rBody)
        });
        if (!rResp.ok) {
          const rErr = await rResp.json().catch(() => null);
          const rMsg = (rErr && rErr.error && (rErr.error.message || rErr.error)) || `Ошибка Responses API (${rResp.status})`;
          const rMsgStr = typeof rMsg === "string" ? rMsg : JSON.stringify(rMsg);
          if (isCustomNow && rResp.status === 429) recordApiLimit429(requestedModel, rMsgStr, rResp.headers);
          writeErrorLog({ source: "desktop", context: `api-responses-http:${rResp.status}:${mode || "chat"}`, message: rMsgStr, extra: { status: rResp.status, model } });
          sendEv({ type: "error", error: rMsgStr });
          return;
        }
        const rReader = rResp.body.getReader();
        const rDecoder = new TextDecoder("utf-8");
        let rBuf = "";
        let rFull = "";
        let rUsageTokens = 0;
        let rThinkChars = 0;
        let rLastThinkEmit = 0;
        const rCallsById = new Map();
        let rLastProgEmit = 0;
        while (true) {
          const { done, value } = await rReader.read();
          if (done || controller.signal.aborted) break;
          rBuf += rDecoder.decode(value, { stream: true });
          const lines = rBuf.split(/\r?\n/);
          rBuf = lines.pop() || "";
          for (const raw of lines) {
            const l = raw.trim();
            if (!l || !l.startsWith("data:")) continue;
            const d = l.slice(5).trim();
            if (!d || d === "[DONE]") continue;
            try {
              const ev = JSON.parse(d);
              const evType = String((ev && ev.type) || "");
              if (evType === "response.output_text.delta" && typeof ev.delta === "string" && ev.delta) {
                rFull += ev.delta;
                sendEv({ type: "chunk", delta: ev.delta });
              } else if ((evType === "response.reasoning_summary_text.delta" || evType === "response.reasoning.delta") && typeof ev.delta === "string") {
                rThinkChars += ev.delta.length;
                const now = Date.now();
                if (!rFull && now - rLastThinkEmit > 250) {
                  rLastThinkEmit = now;
                  sendEv({ type: "thinking", estTokens: Math.max(1, Math.round(rThinkChars / 3.6)) });
                }
              } else if (evType === "response.output_item.added" && ev.item && ev.item.type === "function_call") {
                const key = String(ev.item.id || ev.item.call_id || `fc_${rCallsById.size}`);
                rCallsById.set(key, {
                  id: String(ev.item.call_id || ev.item.id || `call_resp_${rCallsById.size + 1}`),
                  name: String(ev.item.name || ""),
                  arguments: String(ev.item.arguments || "")
                });
              } else if (evType === "response.function_call_arguments.delta" && typeof ev.delta === "string") {
                const key = String(ev.item_id || "");
                const cur = rCallsById.get(key);
                if (cur) {
                  cur.arguments += ev.delta;
                  const now = Date.now();
                  if (now - rLastProgEmit > 220) {
                    rLastProgEmit = now;
                    sendEv({ type: "tool_call_progress", name: cur.name, bytes: cur.arguments.length, pathHint: extractPathHint(cur.name, cur.arguments) });
                  }
                }
              } else if (evType === "response.output_item.done" && ev.item && ev.item.type === "function_call") {
                const key = String(ev.item.id || ev.item.call_id || `fc_${rCallsById.size}`);
                rCallsById.set(key, {
                  id: String(ev.item.call_id || ev.item.id || `call_resp_${rCallsById.size + 1}`),
                  name: String(ev.item.name || ""),
                  arguments: String(ev.item.arguments || "{}")
                });
              } else if (evType === "response.completed" && ev.response) {
                if (ev.response.usage && typeof ev.response.usage.total_tokens === "number") {
                  rUsageTokens = ev.response.usage.total_tokens;
                }
                if (!rFull && Array.isArray(ev.response.output)) {
                  const fallbackTxt = ev.response.output
                    .flatMap((o) => (Array.isArray(o && o.content) ? o.content : []))
                    .map((c) => (c && typeof c.text === "string" ? c.text : ""))
                    .join("");
                  if (fallbackTxt) {
                    rFull = fallbackTxt;
                    sendEv({ type: "chunk", delta: fallbackTxt });
                  }
                }
              } else if (evType === "response.failed" || evType === "error") {
                const em = (ev.error && (ev.error.message || ev.error)) || (ev.response && ev.response.error && ev.response.error.message) || "Ошибка Responses API";
                throw new Error(typeof em === "string" ? em : JSON.stringify(em));
              }
            } catch (pe) {
              if (pe && pe.message && !/JSON/i.test(pe.message)) throw pe;
            }
          }
        }
        const finalOut = rFull.trim();
        const rToolCalls = Array.from(rCallsById.values()).filter((tc) => tc && tc.name);
        if (controller.signal.aborted) {
          sendEv({ type: "aborted", fullText: finalOut, toolCalls: [], modelId: effectiveModel });
        } else {
          sendEv({ type: "done", fullText: finalOut, toolCalls: rToolCalls, modelId: effectiveModel });
        }
        const approxTok = rUsageTokens || Math.max(10, Math.round(rFull.length / 4));
        recordApiLimitSuccess(requestedModel, { tokensTotal: approxTok, headers: rResp.headers });
        sendEv({ type: "cost", cost: 0, provider: customProviderName || "Свой API (Responses)" });
      };

      if (isCustomNow && /\/responses(?:\?|$)/i.test(apiUrl)) {
        await runResponsesApiStream(apiUrl);
        return;
      }

      const openAiTools = useNativeTools ? agentToolsSchema.getToolsForOpenAI({ agentProEnabled }) : null;
      const fallbackSysPrompt = mode === "agent" ? chatOnlySysPrompt : sysPrompt;
      const buildChatReqBody = (withTools) => {
        const body = {
          model,
          stream: true,
          messages: withTools
            ? openAiMessages
            : agentModelAdapter.toOpenAIChatMessages(effectiveMessages, {
                systemPrompt: fallbackSysPrompt,
                targetModelId: effectiveModel,
                supportsVision: modelCaps.supportsVision,
                supportsTools: false
              }),
          max_tokens: companionVoiceMode ? (voiceNeedsPcTools ? 12000 : 420) : (mode === "agent" ? 16384 : 3000)
        };
        if (modelCaps.supportsTemperature !== false) {
          body.temperature = mode === "ocr_translate" || mode === "ocr_link"
            ? 0.2
            : (withTools ? 0.15 : (companionVoiceMode ? 0.45 : 0.55));
        }
        if (withTools && openAiTools && openAiTools.length) {
          body.tools = openAiTools;
          body.tool_choice = "auto";
        }
        // В агентском режиме НЕ отключаем мышление! Отключаем только для сверхбыстрой устной болтовни без инструментов
        if (!isCustomNow && apiUrl.includes("routerai.ru") && companionVoiceMode && !voiceNeedsPcTools && /deepseek|qwen|r1|thinking/i.test(model)) {
          body.reasoning = { enabled: false };
        }
        return body;
      };

      let resp = await fetch(apiUrl, {
        method: "POST",
        signal: controller.signal,
        headers: reqHeaders,
        body: JSON.stringify(buildChatReqBody(useNativeTools))
      });

      if (!resp.ok && useNativeTools && resp.status === 400) {
        const probeErr = await resp.clone().json().catch(() => null);
        const probeMsg = String((probeErr && probeErr.error && (probeErr.error.message || probeErr.error)) || "");
        if (/tool[_\s-]?use|tools?\b.*not\s+support|function\s+call.*not\s+support|unsupported.*tools/i.test(probeMsg)) {
          sendEv({ type: "capability_notice", supportsTools: false, model: effectiveModel });
          resp = await fetch(apiUrl, {
            method: "POST",
            signal: controller.signal,
            headers: reqHeaders,
            body: JSON.stringify(buildChatReqBody(false))
          });
        }
      }

      if (!resp.ok) {
        const errData = await resp.json().catch(() => null);
        const msg =
          (errData && errData.error && (errData.error.message || errData.error)) ||
          `Ошибка сервера (${resp.status})`;
        const msgStr = typeof msg === "string" ? msg : JSON.stringify(msg);
        // Авто-переключение на OpenAI Responses API (/v1/responses), если провайдер отключил /v1/chat/completions
        if (isCustomNow && /\/v1\/responses|responses\s+api/i.test(msgStr) && /\/chat\/completions(?:\?|$)/i.test(apiUrl)) {
          const autoResponsesUrl = apiUrl.replace(/\/chat\/completions(?=\?|$)/i, "/responses");
          try {
            const cid = String(requestedModel || "").startsWith("custom:") ? String(requestedModel).slice(7) : "";
            const cp = (appConfig.customProviders || []).find((x) => x && x.id === cid);
            if (cp) {
              cp.apiUrl = autoResponsesUrl;
              saveConfig();
            }
          } catch (_) {}
          await runResponsesApiStream(autoResponsesUrl);
          return;
        }
        if (isCustomNow && resp.status === 429) {
          recordApiLimit429(requestedModel, msgStr, resp.headers);
        }
        const isAuthErr = !isCustomNow && (resp.status === 401 || /unauthori[zs]ed|no auth credentials|invalid.*api.?key|authentication/i.test(msgStr));
        const isBalanceErr = !isCustomNow && (resp.status === 402 || /insufficient.*(credits|balance|funds)|not enough credits/i.test(msgStr));
        if (isAuthErr) {
          const authCode = !apiKey ? "ROUTERAI_KEY_MISSING" : "ROUTERAI_KEY_INVALID";
          const authMsg = !apiKey
            ? "Для работы ИИ-функций нужно привязать API-ключ RouterAI (работает в РФ без VPN, в среднем ~0,01–0,03 ₽ за запрос)."
            : "API-ключ RouterAI не подошёл или недействителен (401). Проверьте ключ или создайте новый по инструкции RouterAI.";
          sendEv({ type: "error", errorCode: authCode, error: authMsg });
          return;
        }
        if (isBalanceErr) {
          sendEv({
            type: "error",
            errorCode: "ROUTERAI_LOW_BALANCE",
            error: "На балансе RouterAI закончились средства. Пополните баланс в личном кабинете (от 50 ₽ хватит на тысячи запросов)."
          });
          return;
        }
        writeErrorLog({
          source: "desktop",
          context: `api-http:${resp.status}:${mode || "chat"}`,
          message: msgStr,
          extra: { status: resp.status, model }
        });
        sendEv({ type: "error", error: msgStr });
        return;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "";
      let fullText = "";
      let reasoningText = "";
      let lastThinkEmit = 0;
      let lastToolProgEmit = 0;
      let customUsageTokens = 0;
      let oaiFinishReason = "";
      const toolCallsByIndex = new Map();
      const reasoningDetailsMap = new Map();

      while (true) {
        const { done, value } = await reader.read();
        if (done || controller.signal.aborted) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || "";
        for (const raw of lines) {
          const l = raw.trim();
          if (!l || !l.startsWith("data:")) continue;
          const d = l.slice(5).trim();
          if (!d || d === "[DONE]") continue;
          try {
            const parsed = JSON.parse(d);
            if (parsed && parsed.usage && typeof parsed.usage.total_tokens === "number") {
              customUsageTokens = parsed.usage.total_tokens;
            }
            const choice0 = parsed?.choices?.[0];
            if (choice0 && choice0.finish_reason) oaiFinishReason = String(choice0.finish_reason);
            const delta = choice0?.delta;
            if (!delta) continue;
            if (delta.content) {
              fullText += delta.content;
              sendEv({ type: "chunk", delta: delta.content });
            }
            if (delta.reasoning || delta.reasoning_content) {
              reasoningText += String(delta.reasoning || delta.reasoning_content || "");
              const now = Date.now();
              if (!fullText && toolCallsByIndex.size === 0 && now - lastThinkEmit > 260) {
                lastThinkEmit = now;
                sendEv({ type: "thinking", estTokens: Math.max(1, Math.round(reasoningText.length / 3.8)) });
              }
            }
            if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length) {
              for (const rd of delta.reasoning_details) {
                agentModelAdapter.mergeReasoningDetailDelta(reasoningDetailsMap, rd);
              }
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                if (!tc) continue;
                const idx = typeof tc.index === "number" ? tc.index : 0;
                let entry = toolCallsByIndex.get(idx);
                if (!entry) {
                  entry = {
                    id: String(tc.id || `call_${Date.now()}_${idx}`),
                    name: "",
                    arguments: ""
                  };
                  toolCallsByIndex.set(idx, entry);
                } else if (tc.id) {
                  entry.id = String(tc.id);
                }
                if (tc.function) {
                  if (tc.function.name) entry.name += String(tc.function.name);
                  if (typeof tc.function.arguments === "string") entry.arguments += tc.function.arguments;
                }
                const now = Date.now();
                if (entry.name && (now - lastToolProgEmit > 200 || entry.arguments.length < 40)) {
                  lastToolProgEmit = now;
                  sendEv({
                    type: "tool_call_progress",
                    name: entry.name,
                    bytes: entry.arguments.length,
                    pathHint: extractPathHint(entry.name, entry.arguments)
                  });
                }
              }
            }
          } catch (_) {}
        }
      }

      const finalOutText = fullText.trim();
      const assembledToolCalls = Array.from(toolCallsByIndex.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v)
        .filter((tc) => tc && tc.name);

      const assembledReasoningDetails = agentModelAdapter.finalizeReasoningDetails(reasoningDetailsMap);

      if (controller.signal.aborted) {
        sendEv({ type: "aborted", fullText: finalOutText, toolCalls: [], modelId: effectiveModel, finishReason: oaiFinishReason });
      } else {
        sendEv({
          type: "done",
          fullText: finalOutText,
          toolCalls: assembledToolCalls,
          modelId: effectiveModel,
          finishReason: oaiFinishReason,
          reasoningDetails: assembledReasoningDetails
        });
      }

      if (isCustomNow) {
        const approxTok = customUsageTokens || Math.max(10, Math.round(fullText.length / 4));
        recordApiLimitSuccess(requestedModel, { tokensTotal: approxTok, headers: resp.headers });
        sendEv({ type: "cost", cost: 0, provider: customProviderName || "Свой API" });
        return;
      }

      // Обновляем баланс RouterAI через 2.2с после ответа (+ контрольная проверка ещё через 3с),
      // отправляем точное списание в окно и записываем в общую историю трат
      const spendDesc = describeDesktopSpend(mode, messages);
      const modelLabel = friendlyModelName(model);
      setTimeout(async () => {
        const r = await fetchRouterBalance(true);
        const spent1 = r.success && typeof beforeVal === "number" ? Math.max(0, beforeVal - r.balance) : 0;
        if (spent1 > 0.00005) {
          sendEv({ type: "cost", cost: spent1, balance: r.balance });
          addBalanceHistoryEntry({
            type: "spend",
            amount: spent1,
            balanceAfter: r.balance,
            source: "desktop",
            action: spendDesc.action,
            model: modelLabel,
            detail: spendDesc.detail
          });
        } else {
          setTimeout(async () => {
            const r2 = await fetchRouterBalance(true);
            const spent2 = r2.success && typeof beforeVal === "number" ? Math.max(0, beforeVal - r2.balance) : 0;
            sendEv({ type: "cost", cost: spent2, balance: r2.balance });
            if (spent2 > 0.00005) {
              addBalanceHistoryEntry({
                type: "spend",
                amount: spent2,
                balanceAfter: r2.balance,
                source: "desktop",
                action: spendDesc.action,
                model: modelLabel,
                detail: spendDesc.detail
              });
            }
          }, 3000);
        }
      }, 2200);
    } catch (err) {
      if (controller.signal.aborted) {
        sendEv({ type: "aborted", fullText: "" });
      } else {
        const errMsgRaw = (err && err.message) ? String(err.message) : "Сетевая ошибка";
        const causeCode = (err && err.cause && err.cause.code) ? String(err.cause.code) : "";
        const isOllamaConnErr = Boolean(isLocalOllamaEarly) && (
          /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|network/i.test(errMsgRaw) ||
          /ECONNREFUSED|ECONNRESET|ENOTFOUND/i.test(causeCode)
        );
        try {
          addBreadcrumb("stream:error", `${requestedModel || appConfig.deepseekModel}: ${errMsgRaw}${causeCode ? ` (${causeCode})` : ""}`);
        } catch (_) {}
        writeErrorLog({
          source: "desktop",
          context: `stream:${mode || "chat"}`,
          message: `${errMsgRaw}${causeCode ? ` (${causeCode})` : ""}`,
          stack: err && err.stack ? err.stack : "",
          extra: { model: requestedModel || appConfig.deepseekModel, isLocalOllama: Boolean(isLocalOllamaEarly) }
        });
        if (isOllamaConnErr) {
          sendEv({
            type: "error",
            errorCode: "OLLAMA_NOT_RUNNING",
            error: "Ollama сейчас не запущена на компьютере. Нажмите «▶ Запустить Ollama» ниже (или запустите Ollama вручную) и отправьте сообщение снова."
          });
        } else {
          sendEv({ type: "error", error: errMsgRaw });
        }
      }
    } finally {
      activeStreams.delete(streamId);
    }
  });
}

const BROWSER_PROCESS_NAMES = new Set([
  "msedge",
  "chrome",
  "opera",
  "opera_gx",
  "brave",
  "vivaldi",
  "yandex",
  "browser",
  "firefox",
  "arc",
  "chromium",
  "waterfox",
  "floorp"
]);

function getForegroundWindowInfo() {
  return new Promise((resolve) => {
    const exe = getHelperPath("ForegroundHelper.exe");
    if (!fs.existsSync(exe)) {
      resolve({ hwnd: "", processName: "" });
      return;
    }
    execFile(exe, ["--get"], { windowsHide: true, timeout: 1200 }, (err, stdout) => {
      if (err || !stdout) {
        resolve({ hwnd: "", processName: "" });
        return;
      }
      const parts = String(stdout).trim().split("|");
      resolve({
        hwnd: (parts[0] || "").trim(),
        processName: (parts[1] || "").trim().toLowerCase()
      });
    });
  });
}

function closeF8Chooser() {
  if (f8ChooserWin && !f8ChooserWin.isDestroyed()) {
    f8ChooserWin.close();
  }
  f8ChooserWin = null;
}

async function handleGlobalF8() {
  openAgentWindow();
}

let hotkeysPausedForCapture = false;

function getHotkeys() {
  const raw = (appConfig && appConfig.hotkeys && typeof appConfig.hotkeys === "object") ? appConfig.hotkeys : {};
  return {
    capture: typeof raw.capture === "string" ? raw.capture.trim() : DEFAULT_HOTKEYS.capture,
    agent: typeof raw.agent === "string" ? raw.agent.trim() : DEFAULT_HOTKEYS.agent,
    textPrimary: typeof raw.textPrimary === "string" ? raw.textPrimary.trim() : DEFAULT_HOTKEYS.textPrimary,
    textSecondary: typeof raw.textSecondary === "string" ? raw.textSecondary.trim() : DEFAULT_HOTKEYS.textSecondary,
    ptt: typeof raw.ptt === "string" ? raw.ptt.trim() : DEFAULT_HOTKEYS.ptt,
    liveTranslate: typeof raw.liveTranslate === "string" ? raw.liveTranslate.trim() : DEFAULT_HOTKEYS.liveTranslate,
    colorPicker: typeof raw.colorPicker === "string" ? raw.colorPicker.trim() : DEFAULT_HOTKEYS.colorPicker,
    clipboardHistory: typeof raw.clipboardHistory === "string" ? raw.clipboardHistory.trim() : DEFAULT_HOTKEYS.clipboardHistory,
    fixLayout: typeof raw.fixLayout === "string" ? raw.fixLayout.trim() : DEFAULT_HOTKEYS.fixLayout,
    fullScreenshot: typeof raw.fullScreenshot === "string" ? raw.fullScreenshot.trim() : DEFAULT_HOTKEYS.fullScreenshot
  };
}

function registerF8Shortcut() {
  if (hotkeysPausedForCapture) return;
  const acc = getHotkeys().agent;
  if (!acc) return;
  try {
    globalShortcut.register(acc, () => handleGlobalF8());
  } catch (_) {}
}

function registerAllGlobalShortcuts(overrideMap = null) {
  const hk = overrideMap || getHotkeys();
  try { globalShortcut.unregisterAll(); } catch (_) {}
  if (hotkeysPausedForCapture) return { ok: true, failed: [] };

  const failed = [];
  const tryReg = (keyName, acc, fn) => {
    const clean = String(acc || "").trim();
    if (!clean) return;
    let ok = false;
    try { ok = Boolean(globalShortcut.register(clean, fn)); } catch (_) { ok = false; }
    if (!ok) failed.push({ key: keyName, accelerator: clean });
  };

  const notifyOptBlocked = (label) => {
    try {
      if (Notification.isSupported()) {
        const n = new Notification({
          title: `⚡ ${label} отключено режимом оптимизации`,
          body: "Отключите оптимизацию в Настройках → Основные, чтобы снова использовать эту функцию.",
          icon: getAssetPath("icon.png")
        });
        n.on("click", () => openSettingsWindow("general"));
        n.show();
      } else if (tray && typeof tray.displayBalloon === "function") {
        tray.displayBalloon({
          iconType: "info",
          title: `⚡ ${label} отключено`,
          content: "Отключите оптимизацию в Настройках → Основные."
        });
      }
    } catch (_) {}
  };

  const caps = getEffectiveFeatureCaps();
  tryReg("capture", hk.capture, () => {
    if (!caps.allowF2) { notifyOptBlocked("Захват экрана (F2)"); return; }
    if (typeof global.__vektorStopRegionRecordIfActive === "function" && global.__vektorStopRegionRecordIfActive()) {
      return;
    }
    addBreadcrumb(`hotkey:${hk.capture}`);
    startScreenCapture();
  });
  tryReg("agent", hk.agent, () => handleGlobalF8());
  tryReg("textPrimary", hk.textPrimary, () => {
    if (!caps.allowAltQ) { notifyOptBlocked("Меню для текста (Alt+Q)"); return; }
    addBreadcrumb(`hotkey:${hk.textPrimary}`);
    triggerTextSelectionMenu();
  });
  tryReg("textSecondary", hk.textSecondary, () => {
    if (!caps.allowAltQ) { notifyOptBlocked("Меню для текста"); return; }
    addBreadcrumb(`hotkey:${hk.textSecondary}`);
    triggerTextSelectionMenu();
  });
  if (caps.allowPtt) tryReg("ptt", hk.ptt, () => { addBreadcrumb(`hotkey:${hk.ptt}`); triggerPushToTalk(); });
  tryReg("liveTranslate", hk.liveTranslate, () => {
    if (!caps.allowF2) { notifyOptBlocked("Живой перевод экрана"); return; }
    addBreadcrumb(`hotkey:${hk.liveTranslate}`);
    startScreenCapture({ captureMode: "live-translate" });
  });
  tryReg("colorPicker", hk.colorPicker, () => {
    if (!caps.allowF2) { notifyOptBlocked("Пипетка цвета"); return; }
    addBreadcrumb(`hotkey:${hk.colorPicker}`);
    startScreenCapture({ captureMode: "eyedropper" });
  });
  tryReg("clipboardHistory", hk.clipboardHistory, () => {
    if (caps.ultra) { notifyOptBlocked("История буфера обмена"); return; }
    addBreadcrumb(`hotkey:${hk.clipboardHistory}`);
    openClipboardHistoryWindow();
  });
  tryReg("fixLayout", hk.fixLayout, () => {
    if (!caps.allowAltQ) { notifyOptBlocked("Исправление раскладки"); return; }
    addBreadcrumb(`hotkey:${hk.fixLayout}`);
    triggerFixKeyboardLayout();
  });
  tryReg("fullScreenshot", hk.fullScreenshot, () => {
    if (!caps.allowF2) { notifyOptBlocked("Скриншот всех экранов"); return; }
    addBreadcrumb(`hotkey:${hk.fullScreenshot}`);
    triggerFullVirtualScreenshot();
  });

  if (tray && !tray.isDestroyed()) {
    try {
      tray.setToolTip(`Vektor AI v${app.getVersion()} · ${hk.capture || "—"} экран · ${hk.textPrimary || hk.textSecondary || "—"} текст · ${hk.agent || "—"} чат`);
    } catch (_) {}
  }
  return { ok: failed.length === 0, failed };
}

// ==================== ВСТРОЕННОЕ РАСШИРЕНИЕ И АВТО-ОБНОВЛЕНИЕ В БРАУЗЕРЕ ====================
function getBundledExtensionDir() {
  const candidates = [];
  if (global.__VEKTOR_HOTFIX_DIR) {
    candidates.push(path.join(global.__VEKTOR_HOTFIX_DIR, "bundled-extension"));
  }
  if (app.isPackaged) {
    candidates.push(path.join(process.resourcesPath, "browser-extension"));
  }
  candidates.push(path.join(__dirname, "bundled-extension"));
  candidates.push(path.resolve(__dirname, "..", "edge-translate-extension"));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "manifest.json"))) return dir;
  }
  return "";
}

function getInstalledExtensionDir() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "browser-extension");
}

function readExtMeta(dir) {
  let version = "";
  let buildId = "";
  try {
    const mp = path.join(dir, "manifest.json");
    if (fs.existsSync(mp)) {
      const m = JSON.parse(fs.readFileSync(mp, "utf8"));
      version = String(m.version || "").trim();
    }
  } catch (_) {}
  try {
    const ep = path.join(dir, "ext-meta.json");
    if (fs.existsSync(ep)) {
      const e = JSON.parse(fs.readFileSync(ep, "utf8"));
      if (e.version) version = String(e.version).trim();
      if (e.buildId) buildId = String(e.buildId).trim();
    }
  } catch (_) {}
  return { version, buildId };
}

function copyDirContents(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (ent.name === ".git" || ent.name === "node_modules") continue;
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyDirContents(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

function syncBundledExtensionToLocal(force = false) {
  const src = getBundledExtensionDir();
  const dst = getInstalledExtensionDir();
  if (!src) {
    const dstMeta = readExtMeta(dst);
    return { ok: Boolean(dstMeta.version), extDir: dst, version: dstMeta.version, buildId: dstMeta.buildId, updated: false };
  }

  const srcMeta = readExtMeta(src);
  const dstMeta = readExtMeta(dst);
  const needsCopy =
    force ||
    !fs.existsSync(path.join(dst, "manifest.json")) ||
    !fs.existsSync(path.join(dst, "background.js")) ||
    !fs.existsSync(path.join(dst, "content.js")) ||
    (srcMeta.buildId && srcMeta.buildId !== dstMeta.buildId) ||
    (srcMeta.version && srcMeta.version !== dstMeta.version);

  let updated = false;
  if (needsCopy) {
    try {
      copyDirContents(src, dst);
      updated = true;
    } catch (_) {}
  }

  const finalMeta = readExtMeta(dst);
  return {
    ok: fs.existsSync(path.join(dst, "manifest.json")),
    extDir: dst,
    version: finalMeta.version || srcMeta.version || "2.27",
    buildId: finalMeta.buildId || srcMeta.buildId || "",
    updated
  };
}

function getKnownBrowserDefs() {
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const la = process.env.LOCALAPPDATA || "";
  const ad = process.env.APPDATA || "";

  return [
    {
      id: "edge",
      pingKey: "edge",
      name: "Microsoft Edge",
      extUrl: "edge://extensions",
      userDataDirs: [path.join(la, "Microsoft", "Edge", "User Data")],
      paths: [
        path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(la, "Microsoft", "Edge", "Application", "msedge.exe")
      ]
    },
    {
      id: "chrome",
      pingKey: "chrome",
      name: "Google Chrome",
      extUrl: "chrome://extensions",
      userDataDirs: [path.join(la, "Google", "Chrome", "User Data")],
      paths: [
        path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(la, "Google", "Chrome", "Application", "chrome.exe")
      ]
    },
    {
      id: "yandex",
      pingKey: "yandex",
      name: "Яндекс Браузер",
      extUrl: "browser://extensions",
      userDataDirs: [path.join(la, "Yandex", "YandexBrowser", "User Data")],
      paths: [
        path.join(la, "Yandex", "YandexBrowser", "Application", "browser.exe"),
        path.join(pf86, "Yandex", "YandexBrowser", "Application", "browser.exe"),
        path.join(pf, "Yandex", "YandexBrowser", "Application", "browser.exe")
      ]
    },
    {
      id: "opera_gx",
      pingKey: "opera",
      name: "Opera GX",
      extUrl: "opera://extensions",
      userDataDirs: [path.join(ad, "Opera Software", "Opera GX Stable")],
      paths: [
        path.join(la, "Programs", "Opera GX", "opera.exe"),
        path.join(la, "Programs", "Opera GX", "launcher.exe"),
        path.join(pf, "Opera GX", "opera.exe")
      ]
    },
    {
      id: "opera",
      pingKey: "opera",
      name: "Opera",
      extUrl: "opera://extensions",
      userDataDirs: [path.join(ad, "Opera Software", "Opera Stable")],
      paths: [
        path.join(la, "Programs", "Opera", "opera.exe"),
        path.join(la, "Programs", "Opera", "launcher.exe"),
        path.join(pf, "Opera", "opera.exe"),
        path.join(pf86, "Opera", "opera.exe")
      ]
    },
    {
      id: "brave",
      pingKey: "brave",
      name: "Brave",
      extUrl: "brave://extensions",
      userDataDirs: [path.join(la, "BraveSoftware", "Brave-Browser", "User Data")],
      paths: [
        path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
        path.join(pf86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
        path.join(la, "BraveSoftware", "Brave-Browser", "Application", "brave.exe")
      ]
    },
    {
      id: "vivaldi",
      pingKey: "vivaldi",
      name: "Vivaldi",
      extUrl: "vivaldi://extensions",
      userDataDirs: [path.join(la, "Vivaldi", "User Data")],
      paths: [
        path.join(la, "Vivaldi", "Application", "vivaldi.exe"),
        path.join(pf, "Vivaldi", "Application", "vivaldi.exe"),
        path.join(pf86, "Vivaldi", "Application", "vivaldi.exe")
      ]
    },
    {
      id: "arc",
      pingKey: "arc",
      name: "Arc",
      extUrl: "arc://extensions",
      userDataDirs: [path.join(la, "Arc", "User Data")],
      paths: [
        path.join(la, "Programs", "Arc", "Arc.exe"),
        path.join(pf, "Arc", "Arc.exe")
      ]
    },
    {
      id: "cent",
      pingKey: "cent",
      name: "Cent Browser",
      extUrl: "chrome://extensions",
      userDataDirs: [path.join(la, "CentBrowser", "User Data")],
      paths: [
        path.join(la, "CentBrowser", "Application", "chrome.exe"),
        path.join(pf, "CentBrowser", "Application", "chrome.exe"),
        path.join(pf86, "CentBrowser", "Application", "chrome.exe")
      ]
    },
    {
      id: "thorium",
      pingKey: "thorium",
      name: "Thorium",
      extUrl: "chrome://extensions",
      userDataDirs: [path.join(la, "Thorium", "User Data")],
      paths: [
        path.join(la, "Thorium", "Application", "thorium.exe"),
        path.join(pf, "Thorium", "Application", "thorium.exe")
      ]
    },
    {
      id: "chromium",
      pingKey: "chromium",
      name: "Chromium",
      extUrl: "chrome://extensions",
      userDataDirs: [path.join(la, "Chromium", "User Data")],
      paths: [
        path.join(la, "Chromium", "Application", "chrome.exe"),
        path.join(pf, "Chromium", "Application", "chrome.exe"),
        path.join(pf86, "Chromium", "Application", "chrome.exe")
      ]
    },
    {
      id: "atom",
      pingKey: "atom",
      name: "Atom (VK)",
      extUrl: "atom://extensions",
      userDataDirs: [path.join(la, "Mail.Ru", "Atom", "User Data")],
      paths: [
        path.join(la, "Mail.Ru", "Atom", "Application", "atom.exe"),
        path.join(pf, "Mail.Ru", "Atom", "Application", "atom.exe")
      ]
    },
    {
      id: "dragon",
      pingKey: "chrome",
      name: "Comodo Dragon",
      extUrl: "chrome://extensions",
      userDataDirs: [path.join(la, "Comodo", "Dragon", "User Data")],
      paths: [
        path.join(pf, "Comodo", "Dragon", "dragon.exe"),
        path.join(pf86, "Comodo", "Dragon", "dragon.exe")
      ]
    },
    {
      id: "iron",
      pingKey: "chromium",
      name: "SRWare Iron",
      extUrl: "chrome://extensions",
      userDataDirs: [path.join(la, "Chromium", "User Data")],
      paths: [
        path.join(pf, "SRWare Iron (64-Bit)", "chrome.exe"),
        path.join(pf86, "SRWare Iron", "chrome.exe")
      ]
    }
  ];
}

function checkChromiumEngine(exePath) {
  try {
    if (!exePath || !fs.existsSync(exePath) || !/\.exe$/i.test(exePath)) {
      return { ok: false, engine: "Нет файла", reason: "Указанный .exe файл не найден." };
    }
    const baseName = path.basename(exePath).toLowerCase();
    const dir = path.dirname(exePath);

    // Собираем имена файлов в папке exe и на 1 уровень глубже (папки версий Chromium, например 131.0.xxxx.xx)
    const names = new Set();
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        names.add(ent.name.toLowerCase());
        if (ent.isDirectory()) {
          try {
            for (const sub of fs.readdirSync(path.join(dir, ent.name))) {
              names.add(sub.toLowerCase());
            }
          } catch (_) {}
        }
      }
    } catch (_) {}

    const geckoMarkers = ["xul.dll", "mozglue.dll", "firefox.exe", "waterfox.exe", "librewolf.exe", "zen.exe", "palemoon.exe"];
    if (geckoMarkers.includes(baseName) || names.has("xul.dll") || names.has("mozglue.dll")) {
      return {
        ok: false,
        engine: "Gecko (Firefox)",
        reason: "Обнаружен движок Gecko (Firefox). Он не совместим с Chromium-расширениями."
      };
    }

    const strongChromium = [
      "chrome.dll",
      "msedge.dll",
      "opera_browser.dll",
      "vivaldi.dll",
      "browser.dll",
      "chrome_elf.dll",
      "msedge_elf.dll",
      "brave_resources.pak",
      "thorium_100_percent.pak"
    ];
    const softChromium = [
      "icudtl.dat",
      "v8_context_snapshot.bin",
      "snapshot_blob.bin",
      "resources.pak",
      "chrome_100_percent.pak",
      "msedge_100_percent.pak",
      "opera.pak",
      "vivaldi_100_percent.pak",
      "libglesv2.dll",
      "libegl.dll"
    ];

    const hasStrong = strongChromium.some((m) => names.has(m));
    const softHits = softChromium.filter((m) => names.has(m)).length;

    if (hasStrong || softHits >= 2) {
      return { ok: true, engine: "Chromium" };
    }

    return {
      ok: false,
      engine: "Неизвестный",
      reason: "Движок Chromium в папке этого файла не найден. Выберите главный .exe файл браузера на базе Chromium."
    };
  } catch (e) {
    return { ok: false, engine: "Ошибка", reason: e.message || "Не удалось проверить файл." };
  }
}

function guessUserDataDirForExe(exePath) {
  try {
    const dir = path.dirname(exePath);
    const parent = path.dirname(dir);
    const candidates = [
      path.join(dir, "User Data"),
      path.join(parent, "User Data")
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  } catch (_) {}
  return "";
}

function checkExtensionInstalledInUserData(userDataDirs) {
  const dirs = Array.isArray(userDataDirs) ? userDataDirs : (userDataDirs ? [userDataDirs] : []);
  for (const rootDir of dirs) {
    if (!rootDir || !fs.existsSync(rootDir)) continue;
    const profileDirs = [rootDir];
    try {
      for (const ent of fs.readdirSync(rootDir, { withFileTypes: true })) {
        if (ent.isDirectory() && (ent.name === "Default" || /^Profile \d+$/i.test(ent.name))) {
          profileDirs.push(path.join(rootDir, ent.name));
        }
      }
    } catch (_) {}

    for (const pDir of profileDirs) {
      for (const fn of ["Secure Preferences", "Preferences"]) {
        const fp = path.join(pDir, fn);
        if (!fs.existsSync(fp)) continue;
        try {
          const raw = fs.readFileSync(fp, "utf8");
          if (
            !raw.includes("edge-translate-extension") &&
            !raw.includes("DeepSeekAssistant") &&
            !raw.includes("Быстрый перевод и объяснение")
          ) {
            continue;
          }
          const json = JSON.parse(raw);
          const settings = json && json.extensions && json.extensions.settings;
          if (!settings || typeof settings !== "object") continue;
          for (const [extId, info] of Object.entries(settings)) {
            if (!info || typeof info !== "object") continue;
            const ep = String(info.path || "");
            const mName = String((info.manifest && info.manifest.name) || "");
            if (
              /edge-translate-extension|DeepSeekAssistant[\\/]+browser-extension/i.test(ep) ||
              mName.includes("Быстрый перевод и объяснение")
            ) {
              const swVer = String(
                (info.service_worker_registration_info && info.service_worker_registration_info.version) ||
                (info.manifest && info.manifest.version) ||
                ""
              ).trim();
              const disabled = Boolean(
                info.state === 0 ||
                (Array.isArray(info.disable_reasons) && info.disable_reasons.length > 0)
              );
              const isOutdated = Boolean(swVer && !versionSupportsAutoUninstall(swVer));
              return {
                installed: true,
                extId,
                installedPath: ep,
                installedVersion: swVer,
                disabled,
                isOutdated,
                profile: path.basename(pDir)
              };
            }
          }
        } catch (_) {}
      }
    }
  }
  return { installed: false, extId: "", installedPath: "", installedVersion: "", disabled: false, isOutdated: false, profile: "" };
}

async function getBrowserIconDataUrl(exePath) {
  if (!exePath || !fs.existsSync(exePath)) return "";
  const key = exePath.toLowerCase();
  if (browserIconCache.has(key)) return browserIconCache.get(key);
  try {
    const img = await app.getFileIcon(exePath, { size: "normal" });
    if (img && !img.isEmpty()) {
      const url = img.toDataURL();
      browserIconCache.set(key, url);
      return url;
    }
  } catch (_) {}
  return "";
}

async function detectInstalledBrowsersFull() {
  const defs = getKnownBrowserDefs();
  const list = [];
  const seenExe = new Set();

  for (const d of defs) {
    const exe = d.paths.find((p) => p && fs.existsSync(p));
    if (!exe) continue;
    seenExe.add(exe.toLowerCase());
    list.push({
      id: d.id,
      pingKey: d.pingKey || d.id,
      name: d.name,
      extUrl: d.extUrl,
      exe,
      userDataDirs: d.userDataDirs,
      isCustom: false
    });
  }

  for (const cb of appConfig.customBrowsers || []) {
    if (!cb || !cb.exe || !fs.existsSync(cb.exe)) continue;
    if (seenExe.has(cb.exe.toLowerCase())) continue;
    seenExe.add(cb.exe.toLowerCase());
    list.push({
      id: cb.id,
      pingKey: cb.id,
      name: cb.name || path.basename(cb.exe, ".exe"),
      extUrl: cb.extUrl || "chrome://extensions",
      exe: cb.exe,
      userDataDirs: cb.userDataDir ? [cb.userDataDir] : [],
      isCustom: true
    });
  }

  const now = Date.now();
  const enriched = await Promise.all(
    list.map(async (b) => {
      const diskState = checkExtensionInstalledInUserData(b.userDataDirs);
      const ping = extPingsByBrowser.get(b.pingKey) || extPingsByBrowser.get(b.id) || null;
      const connected = Boolean(ping && now - ping.at < 25000);
      const installed = Boolean(diskState.installed || connected);
      const isOutdated = Boolean(!connected && diskState.installed && diskState.isOutdated);
      const disabled = Boolean(!connected && diskState.installed && diskState.disabled);
      const iconDataUrl = await getBrowserIconDataUrl(b.exe);
      return {
        id: b.id,
        pingKey: b.pingKey,
        name: b.name,
        extUrl: b.extUrl,
        exe: b.exe,
        isCustom: b.isCustom,
        installed,
        isOutdated,
        disabled,
        installedVersion: (connected && ping && ping.version) || diskState.installedVersion || "",
        connected,
        connectedVersion: connected && ping ? ping.version : "",
        extId: diskState.extId || (ping && ping.extId) || "",
        iconDataUrl
      };
    })
  );

  // Сначала установленные/подключённые, затем остальные
  enriched.sort((a, b) => Number(b.installed) - Number(a.installed) || Number(b.connected) - Number(a.connected));
  return enriched;
}

function processNameToBrowserId(procName) {
  const p = String(procName || "").toLowerCase();
  if (p === "msedge") return "edge";
  if (p === "chrome") return "chrome";
  if (p === "browser" || p === "yandex") return "yandex";
  if (p === "opera" || p === "opera_gx") return "opera";
  if (p === "brave") return "brave";
  if (p === "vivaldi") return "vivaldi";
  if (p === "arc") return "arc";
  if (p === "thorium") return "thorium";
  if (p === "atom") return "atom";
  return p || "chromium";
}

function dispatchBridgeCommand(browserId, action, extra = {}) {
  const payload = JSON.stringify({ ok: true, action, ...extra });
  let delivered = false;

  const targetKeys = browserId === "*" ? Array.from(bridgeListeners.keys()) : [browserId];
  for (const key of targetKeys) {
    const set = bridgeListeners.get(key);
    if (set && set.size > 0) {
      for (const item of Array.from(set)) {
        set.delete(item);
        clearTimeout(item.timer);
        try {
          if (!item.res.writableEnded) {
            item.res.writeHead(200);
            item.res.end(payload);
            delivered = true;
          }
        } catch (_) {}
      }
      if (set.size === 0) bridgeListeners.delete(key);
    }
  }

  // На случай, если сервис-воркер в браузере проснётся через 1–2с — также сохраняем короткую очередь
  if (!delivered && !extra.skipQueue && browserId && browserId !== "*" && action !== "reload") {
    pendingBridgeActions.set(browserId, {
      action,
      nonce: extra.nonce || Date.now(),
      extra,
      expiresAt: Date.now() + 8000
    });
  }
  return delivered;
}

function findAnyConnectedBrowserId() {
  const now = Date.now();
  for (const [bid, set] of bridgeListeners.entries()) {
    if (set && set.size > 0) return bid;
  }
  for (const [bid, p] of extPingsByBrowser.entries()) {
    if (p && now - p.at < 25000) return bid;
  }
  return "";
}

function requestBrowserBridgeRpc(browserId, action, payload = {}, timeoutMs = 750) {
  return new Promise((resolve) => {
    if (!browserId) {
      resolve(null);
      return;
    }
    const requestId = `rpc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const timer = setTimeout(() => {
      pendingBridgeReplies.delete(requestId);
      resolve(null);
    }, timeoutMs);
    pendingBridgeReplies.set(requestId, { resolve, timer });
    const delivered = dispatchBridgeCommand(browserId, action, { ...payload, requestId });
    if (!delivered) {
      // Если long-poll прямо сейчас переподключается — даём короткое окно (pendingBridgeActions доставит при подключении)
      const ping = extPingsByBrowser.get(browserId);
      if (!ping || Date.now() - ping.at > 25000) {
        clearTimeout(timer);
        pendingBridgeReplies.delete(requestId);
        resolve(null);
      }
    }
  });
}

function versionSupportsAutoUninstall(verStr) {
  const parts = String(verStr || "").split(".").map((n) => parseInt(n, 10) || 0);
  const major = parts[0] || 0;
  const minor = parts[1] || 0;
  return major > 2 || (major === 2 && minor >= 28);
}

function renderBrowserInstallGuideHtml({ browserName, extUrl, browserId, mode, version }) {
  const escH = (s) =>
    String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const isUpdate = mode === "update";
  const isUninstall = mode === "uninstall";
  const safeName = escH(browserName || "браузер");
  const safeUrl = escH(extUrl || "chrome://extensions");
  const safeId = escH(browserId || "chromium");
  const safeVer = escH(version || "2.37");
  const titleWord = isUninstall ? "Удаление" : (isUpdate ? "Обновление" : "Установка");

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <title>${titleWord} расширения · Vektor AI</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #f1f5f9;
      background:
        radial-gradient(ellipse 75% 55% at 15% 10%, rgba(59, 130, 246, 0.25), transparent 60%),
        radial-gradient(ellipse 70% 55% at 85% 90%, rgba(139, 92, 246, 0.24), transparent 60%),
        #0b0e19;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 18px 20px 36px;
    }
    @keyframes bob { 0%,100%{transform:translateY(0)} 50%{transform:translateY(-6px)} }
    .top-arrow {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      margin-bottom: 18px;
      color: #7dd3fc;
      font-size: 13.5px;
      font-weight: 700;
    }
    .arrow-ico {
      font-size: 24px;
      line-height: 1;
      animation: bob 1.3s ease-in-out infinite;
    }
    .card {
      width: 100%;
      max-width: 620px;
      border-radius: 22px;
      padding: 26px 28px;
      background: linear-gradient(160deg, rgba(20, 24, 42, 0.96), rgba(12, 15, 28, 0.98));
      border: 1px solid rgba(135, 165, 255, 0.32);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
      display: flex;
      flex-direction: column;
      gap: 18px;
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .title { font-size: 21px; font-weight: 800; color: #fff; }
    .badge {
      font-size: 12px;
      font-weight: 700;
      padding: 4px 11px;
      border-radius: 999px;
      background: rgba(59, 130, 246, 0.2);
      border: 1px solid rgba(125, 211, 252, 0.4);
      color: #bae6fd;
    }
    .step {
      display: flex;
      align-items: flex-start;
      gap: 14px;
      padding: 15px 16px;
      border-radius: 15px;
      background: rgba(255, 255, 255, 0.045);
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
    .num {
      width: 32px;
      height: 32px;
      border-radius: 999px;
      background: linear-gradient(135deg, #3b82f6, #6366f1);
      color: #fff;
      font-size: 15px;
      font-weight: 800;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .step-body { flex: 1; display: flex; flex-direction: column; gap: 9px; }
    .step-title { font-size: 15.5px; font-weight: 700; color: #f8fafc; line-height: 1.35; }
    .step-sub { font-size: 13.2px; color: #cbd5e1; line-height: 1.45; }
    kbd {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.12);
      border: 1px solid rgba(255, 255, 255, 0.24);
      color: #fff;
      font-family: Consolas, monospace;
      font-size: 12.5px;
      font-weight: 700;
    }
    .btn-row { display: flex; flex-wrap: wrap; gap: 8px; }
    .btn {
      border: 1px solid rgba(125, 211, 252, 0.5);
      border-radius: 11px;
      padding: 10px 16px;
      background: linear-gradient(135deg, #3b82f6, #6366f1);
      color: #fff;
      font-family: inherit;
      font-size: 13.5px;
      font-weight: 700;
      cursor: pointer;
      transition: filter 0.14s, transform 0.1s;
    }
    .btn:hover { filter: brightness(1.1); }
    .btn:active { transform: scale(0.97); }
    .btn-sec {
      background: rgba(255, 255, 255, 0.07);
      border-color: rgba(255, 255, 255, 0.18);
      color: #e2e8f0;
    }
    .btn-sec:hover { background: rgba(255, 255, 255, 0.14); filter: none; }
    .url-code {
      display: inline-block;
      padding: 3px 9px;
      border-radius: 7px;
      background: rgba(56, 189, 248, 0.15);
      border: 1px solid rgba(125, 211, 252, 0.35);
      color: #7dd3fc;
      font-family: Consolas, monospace;
      font-size: 13px;
      font-weight: 700;
    }
    .mock-toggle {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(59, 130, 246, 0.16);
      border: 1px solid rgba(96, 165, 250, 0.4);
      font-size: 12px;
      font-weight: 700;
      color: #bae6fd;
      vertical-align: middle;
    }
    .pill-dot {
      width: 22px; height: 12px; border-radius: 999px;
      background: #3b82f6; position: relative; display: inline-block;
    }
    .pill-dot::after {
      content: ""; position: absolute; right: 2px; top: 2px;
      width: 8px; height: 8px; border-radius: 999px; background: #fff;
    }
    .done-banner {
      display: none;
      padding: 18px;
      border-radius: 15px;
      background: rgba(16, 185, 129, 0.16);
      border: 1px solid rgba(52, 211, 153, 0.55);
      text-align: center;
      color: #d1fae5;
      font-size: 15px;
      font-weight: 700;
      line-height: 1.5;
    }
    .done-banner.show { display: block; }
  </style>
</head>
<body>
  <div class="top-arrow">
    <div class="arrow-ico">⬆️</div>
    <div>Адрес <span class="url-code">${safeUrl}</span> уже скопирован — вставьте его в адресную строку выше!</div>
  </div>

  <div class="card">
    <div class="head">
      <div class="title">🧩 ${titleWord} в ${safeName}</div>
      <div class="badge">v${safeVer}</div>
    </div>

    <div class="done-banner" id="doneBanner">
      ${isUninstall
        ? `✅ Расширение удалено из ${safeName}! Эту вкладку можно закрыть.`
        : `✅ Готово! Расширение v${safeVer} успешно подключилось к ${safeName}!<br>Дальше оно будет обновляться само — эту вкладку можно закрыть.`}
    </div>

    ${!isUninstall ? `
    <div style="padding:10px 13px;border-radius:12px;background:rgba(56,189,248,0.1);border:1px solid rgba(125,211,252,0.28);font-size:12.6px;line-height:1.45;color:#bae6fd;">
      💡 <b>Это займёт 15 секунд:</b> браузеры из соображений безопасности не разрешают программам ставить расширения втихую. Сделайте 3 простых клика ниже — а все будущие обновления установятся сами!
    </div>
    ` : ""}

    <div class="step">
      <div class="num">1</div>
      <div class="step-body">
        <div class="step-title">Откройте страницу расширений</div>
        <div class="step-sub">
          Адрес <span class="url-code">${safeUrl}</span> уже скопирован. Кликните в адресную строку сверху, нажмите <kbd>Ctrl</kbd> + <kbd>V</kbd> и <kbd>Enter</kbd>.
        </div>
        <div class="btn-row">
          <button class="btn" id="copyUrlBtn">📋 Скопировать ${safeUrl}</button>
        </div>
      </div>
    </div>

    ${isUninstall ? `
    <div class="step">
      <div class="num">2</div>
      <div class="step-body">
        <div class="step-title">Удалите карточку «Быстрый перевод и объяснение»</div>
        <div class="step-sub">
          Найдите на странице карточку <b>«Быстрый перевод и объяснение при выделении»</b> и нажмите на ней кнопку <b>«Удалить»</b>.<br>
          <span style="opacity:.78;">(Автоудаление работает автоматически только в открытом браузере с версией расширения ≥ 2.28.)</span>
        </div>
      </div>
    </div>
    ` : isUpdate ? `
    <div class="step">
      <div class="num">2</div>
      <div class="step-body">
        <div class="step-title">Обновите карточку «Быстрый перевод и объяснение»</div>
        <div class="step-sub">
          Нажмите на карточке значок <b>🔄</b> (обновить) и проверьте, что переключатель в правом нижнем углу карточки <b>включён</b> <span class="mock-toggle"><span class="pill-dot"></span> Вкл</span>.<br>
          Если карточки нет — скопируйте путь к папке ниже и нажмите «Загрузить распакованное».
        </div>
        <div class="btn-row">
          <button class="btn" id="copyPathBtn">📋 Скопировать путь к папке</button>
          <button class="btn btn-sec" id="openDirBtn">📁 Открыть папку</button>
        </div>
      </div>
    </div>
    ` : `
    <div class="step">
      <div class="num">2</div>
      <div class="step-body">
        <div class="step-title">Включите «Режим разработчика»</div>
        <div class="step-sub">
          В углу страницы расширений переключите тумблер <span class="mock-toggle"><span class="pill-dot"></span> Режим разработчика</span> — сверху появится кнопка <b>«Загрузить распакованное»</b>.
        </div>
      </div>
    </div>

    <div class="step">
      <div class="num">3</div>
      <div class="step-body">
        <div class="step-title">Нажмите «Загрузить распакованное» и вставьте путь к папке</div>
        <div class="step-sub">
          Нажмите синюю кнопку ниже (путь скопируется), затем на странице расширений нажмите <b>«Загрузить распакованное»</b> → в открывшемся окне вставьте путь (<kbd>Ctrl</kbd> + <kbd>V</kbd> → <kbd>Enter</kbd>) → <b>«Выбор папки»</b>.
        </div>
        <div class="btn-row">
          <button class="btn" id="copyPathBtn">📋 Скопировать путь к папке расширения</button>
          <button class="btn btn-sec" id="openDirBtn">📁 Или открыть папку (перетащить мышкой)</button>
        </div>
      </div>
    </div>
    `}
  </div>

<script>
(() => {
  const urlToCopy = ${JSON.stringify(extUrl || "chrome://extensions")};
  const extDirToCopy = ${JSON.stringify(getInstalledExtensionDir())};
  const targetBrowserId = ${JSON.stringify(browserId || "chromium")};
  const copyBtn = document.getElementById("copyUrlBtn");
  const copyPathBtn = document.getElementById("copyPathBtn");
  const openDirBtn = document.getElementById("openDirBtn");
  const doneBanner = document.getElementById("doneBanner");

  copyBtn.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(urlToCopy); } catch (_) {}
    copyBtn.textContent = "✓ Скопировано! Вставьте Ctrl+V в адресную строку сверху";
    setTimeout(() => { copyBtn.textContent = "📋 Скопировать " + urlToCopy; }, 3500);
  });

  if (copyPathBtn) {
    copyPathBtn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(extDirToCopy); } catch (_) {}
      copyPathBtn.textContent = "✓ Путь скопирован! Вставьте в «Загрузить распакованное» (Ctrl+V)";
      setTimeout(() => { copyPathBtn.textContent = "📋 Скопировать путь к папке расширения"; }, 4000);
    });
  }

  if (openDirBtn) {
    openDirBtn.addEventListener("click", () => {
      fetch("/open-folder").catch(() => {});
      openDirBtn.textContent = "📁 Папка открыта — перетащите browser-extension в браузер";
      setTimeout(() => { openDirBtn.textContent = "📁 Или открыть папку (перетащить мышкой)"; }, 3500);
    });
  }

  // Проверяем, подключилось ли расширение в этом браузере
  async function checkDone() {
    try {
      const r = await fetch("/is-browser-connected?browserId=" + encodeURIComponent(targetBrowserId), { cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        if (j && j.connected) {
          doneBanner.classList.add("show");
          return;
        }
      }
    } catch (_) {}
    setTimeout(checkDone, 2000);
  }
  setTimeout(checkDone, 2500);
})();
</script>
</body>
</html>`;
}

function startExtensionBridgeServer() {
  if (extBridgeServer) return;
  try {
    extBridgeServer = http.createServer((req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json; charset=utf-8");

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const parsedUrl = new URL(req.url || "/", "http://127.0.0.1:38472");

      // Понятная визуальная страница-инструкция, открываемая прямо в браузере
      if (parsedUrl.pathname === "/install" && req.method === "GET") {
        const html = renderBrowserInstallGuideHtml({
          browserName: parsedUrl.searchParams.get("browser") || "браузер",
          extUrl: parsedUrl.searchParams.get("extUrl") || "chrome://extensions",
          browserId: parsedUrl.searchParams.get("browserId") || "chromium",
          mode: parsedUrl.searchParams.get("mode") || "install",
          version: parsedUrl.searchParams.get("ver") || "2.37"
        });
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.writeHead(200);
        res.end(html);
        return;
      }

      if (parsedUrl.pathname === "/open-folder" && req.method === "GET") {
        const synced = syncBundledExtensionToLocal(false);
        if (synced.extDir && fs.existsSync(synced.extDir)) {
          try {
            const exp = spawn("explorer.exe", [`/select,${synced.extDir}`], { detached: true, stdio: "ignore" });
            exp.unref();
          } catch (_) {
            shell.openPath(synced.extDir);
          }
        }
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (parsedUrl.pathname === "/is-browser-connected" && req.method === "GET") {
        const bid = (parsedUrl.searchParams.get("browserId") || "chromium").toLowerCase();
        const ping = extPingsByBrowser.get(bid);
        const connected = Boolean(ping && Date.now() - ping.at < 25000);
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, connected, version: connected ? ping.version : "" }));
        return;
      }

      // Приём ответа от браузерного расширения на RPC-запрос Desktop (например, DOM-инспекция области F2)
      if (parsedUrl.pathname === "/bridge-reply" && req.method === "POST") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
          if (body.length > 64 * 1024) body = body.slice(0, 64 * 1024);
        });
        req.on("end", () => {
          try {
            const parsed = JSON.parse(body || "{}");
            const reqId = parsed && parsed.requestId;
            if (reqId && pendingBridgeReplies.has(reqId)) {
              const entry = pendingBridgeReplies.get(reqId);
              pendingBridgeReplies.delete(reqId);
              clearTimeout(entry.timer);
              entry.resolve(parsed.result || null);
            }
          } catch (_) {}
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }

      // Приём записей трат от браузерного расширения в общую историю баланса
      if (parsedUrl.pathname === "/log-balance" && req.method === "POST") {
        let body = "";
        let overLimit = false;
        req.on("data", (chunk) => {
          body += chunk;
          if (body.length > 128 * 1024) overLimit = true;
        });
        req.on("end", () => {
          if (!overLimit && body) {
            try {
              const parsed = JSON.parse(body);
              const entries = Array.isArray(parsed && parsed.entries) ? parsed.entries : [parsed];
              for (const e of entries) {
                if (!e || typeof e !== "object") continue;
                addBalanceHistoryEntry({
                  type: e.type === "topup" ? "topup" : "spend",
                  amount: Number(e.amount),
                  balanceAfter: typeof e.balanceAfter === "number" ? e.balanceAfter : routerBalanceCache.value,
                  source: "browser",
                  action: e.action || "Запрос в браузере",
                  model: e.model ? friendlyModelName(e.model) : "DeepSeek V4.1",
                  detail: e.detail || "",
                  timestamp: e.timestamp || null
                });
              }
            } catch (_) {}
          }
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }

      // Приём логов ошибок от браузерного расширения (в ту же папку с суффиксом _browser.log)
      if (parsedUrl.pathname === "/log-error" && req.method === "POST") {
        let body = "";
        let overLimit = false;
        req.on("data", (chunk) => {
          body += chunk;
          if (body.length > 128 * 1024) overLimit = true;
        });
        req.on("end", () => {
          if (!overLimit && body) {
            try {
              const parsed = JSON.parse(body);
              const entries = Array.isArray(parsed && parsed.entries) ? parsed.entries : [parsed];
              for (const e of entries) {
                if (!e || typeof e !== "object") continue;
                writeErrorLog({
                  source: "browser",
                  version: e.version || "",
                  context: e.context || "extension",
                  message: e.message || "Browser extension error",
                  stack: e.stack || "",
                  timestamp: e.timestamp || null,
                  extra: {
                    browserId: e.browserId || "",
                    url: e.url || "",
                    ...(e.extra && typeof e.extra === "object" ? e.extra : {})
                  }
                });
              }
            } catch (_) {}
          }
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      const qVer = parsedUrl.searchParams.get("version") || "";
      const qBuild = parsedUrl.searchParams.get("buildId") || "";
      const qBrowser = (parsedUrl.searchParams.get("browserId") || "chromium").toLowerCase();
      const qExtId = parsedUrl.searchParams.get("extId") || "";
      const now = Date.now();

      const recordPing = () => {
        if (qVer || qBuild) {
          lastExtPing = { version: qVer, buildId: qBuild, browserId: qBrowser, extId: qExtId, at: now };
          extPingsByBrowser.set(qBrowser, { version: qVer, buildId: qBuild, extId: qExtId, at: now });
          if (extInstallerWin && !extInstallerWin.isDestroyed()) {
            try {
              extInstallerWin.webContents.send("extension-ping-updated", {
                connected: true,
                browserId: qBrowser,
                connectedVersion: qVer,
                connectedBuildId: qBuild,
                extId: qExtId,
                lastPingAt: now
              });
            } catch (_) {}
          }
        }
      };

      const consumeQueuedAction = () => {
        const pendingUn = pendingUninstalls.get(qBrowser);
        if (pendingUn) {
          if (now > pendingUn.expiresAt) {
            pendingUninstalls.delete(qBrowser);
          } else if (versionSupportsAutoUninstall(qVer) && (!pendingUn.extId || !qExtId || pendingUn.extId === qExtId)) {
            pendingUninstalls.delete(qBrowser);
            extPingsByBrowser.delete(qBrowser);
            setTimeout(() => {
              if (extInstallerWin && !extInstallerWin.isDestroyed()) {
                try { extInstallerWin.webContents.send("extension-ping-updated", { forceRefresh: true }); } catch (_) {}
              }
            }, 1800);
            return { action: "uninstall" };
          }
        }
        const pendingAct = pendingBridgeActions.get(qBrowser);
        if (pendingAct) {
          pendingBridgeActions.delete(qBrowser);
          if (now <= pendingAct.expiresAt) {
            return { ...(pendingAct.extra || {}), action: pendingAct.action, nonce: pendingAct.nonce };
          }
        }
        return null;
      };

      // Мгновенный long-poll канал (открывает F8 в браузере за <5 мс без имитации клавиатуры)
      if (parsedUrl.pathname === "/extension-listen") {
        recordPing();
        const queued = consumeQueuedAction();
        if (queued) {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, ...queued }));
          return;
        }
        let set = bridgeListeners.get(qBrowser);
        if (!set) {
          set = new Set();
          bridgeListeners.set(qBrowser, set);
        }
        const entry = { res, extId: qExtId, timer: null };
        const cleanup = () => {
          clearTimeout(entry.timer);
          const s = bridgeListeners.get(qBrowser);
          if (s) {
            s.delete(entry);
            if (s.size === 0) bridgeListeners.delete(qBrowser);
          }
        };
        entry.timer = setTimeout(() => {
          cleanup();
          try {
            if (!res.writableEnded) {
              res.writeHead(200);
              res.end(JSON.stringify({ ok: true, action: "" }));
            }
          } catch (_) {}
        }, 18000);
        set.add(entry);
        req.on("close", cleanup);
        return;
      }

      if (parsedUrl.pathname === "/extension-status") {
        recordPing();
        const queued = consumeQueuedAction();
        const extDir = getInstalledExtensionDir();
        const meta = readExtMeta(extDir);
        res.writeHead(200);
        res.end(JSON.stringify({
          ok: true,
          appVersion: app.getVersion(),
          version: meta.version,
          buildId: meta.buildId,
          extDir,
          reloadNonce: extReloadNonce,
          action: queued ? queued.action : "",
          nonce: queued ? queued.nonce : 0,
          syncedKeys: {
            deepseekApiKey: String(appConfig.deepseekApiKey || "").trim(),
            deepseekApiUrl: String(appConfig.deepseekApiUrl || DEFAULT_DEEPSEEK_URL).trim(),
            geminiApiKey: String(appConfig.geminiApiKey || "").trim()
          }
        }));
        return;
      }

      res.writeHead(404);
      res.end(JSON.stringify({ ok: false }));
    });
    extBridgeServer.on("error", () => {
      extBridgeServer = null;
    });
    extBridgeServer.listen(38472, "127.0.0.1");
  } catch (_) {
    extBridgeServer = null;
  }
}

// ==================== КАТАЛОГ ВСЕХ ДОСТУПНЫХ МОДЕЛЕЙ (ROUTERAI + GOOGLE) ====================
let routerModelsCache = { items: [], updatedAt: 0 };

function classifyModelPriceRub(avgRub) {
  if (avgRub <= 0.08) return { tier: "cheap", tierLabel: "Дешёво" };
  if (avgRub <= 0.40) return { tier: "medium", tierLabel: "Средняя цена" };
  if (avgRub <= 1.25) return { tier: "expensive", tierLabel: "Дорого" };
  return { tier: "very_expensive", tierLabel: "Очень дорого" };
}

function formatGoogleApiError(rawMsg, modelId = "", status = 0) {
  const s = String(rawMsg || "").trim();
  const m = modelId ? `«${modelId}»` : "выбранная модель";
  if (/location is not supported/i.test(s)) {
    return "🌍 Google API заблокирован для вашего региона — включите VPN и повторите запрос.";
  }
  if (/api key not valid|invalid api key|unauthenticated/i.test(s) || status === 401) {
    return "🔑 Ключ Google API недействителен — проверьте его в «Управление API».";
  }
  if (/free_tier.*limit:\s*0|limit:\s*0.*free_tier|free tier.*limit:\s*0|limit:\s*0.*free tier/i.test(s)) {
    return `💳 Модель ${m} недоступна на бесплатном тарифе Google API (требуется платный биллинг). Откройте «Управление API → 🧪 Проверить модели», чтобы выбрать бесплатные.`;
  }
  if (/quota exceeded|rate limit|resource_exhausted/i.test(s) || status === 429) {
    const retryM = s.match(/retry in\s+([0-9hms.\s]+)/i);
    const waitTxt = retryM ? ` Повторите через ${retryM[1].trim()}.` : "";
    return `⏳ Превышен временный лимит запросов Google API для ${m}.${waitTxt}`;
  }
  if (/billing|payment required/i.test(s)) {
    return `💳 Для модели ${m} требуется подключённый платный биллинг в Google AI Studio.`;
  }
  if (/not found|is not supported for generateContent/i.test(s) || status === 404) {
    return `🚫 Модель ${m} недоступна или снята с поддержки Google API.`;
  }
  return s.length > 260 ? `${s.slice(0, 260)}…` : (s || `Ошибка Google API (${status || "?"})`);
}

function inferModelModalities(id, arch = null, description = "") {
  const mods = new Set();
  if (arch && typeof arch === "object") {
    const inp = Array.isArray(arch.input_modalities) ? arch.input_modalities : [];
    const out = Array.isArray(arch.output_modalities) ? arch.output_modalities : [];
    const all = [...inp, ...out].map((x) => String(x || "").toLowerCase());
    if (all.includes("text")) mods.add("text");
    if (all.includes("image")) mods.add("image");
    if (all.includes("audio") || all.includes("speech")) mods.add("audio");
    if (all.includes("video")) mods.add("video");
    const modStr = String(arch.modality || "").toLowerCase();
    if (modStr.includes("text")) mods.add("text");
    if (modStr.includes("image")) mods.add("image");
    if (modStr.includes("audio") || modStr.includes("speech")) mods.add("audio");
    if (modStr.includes("video")) mods.add("video");
  }
  const s = `${String(id || "")} ${String(description || "")}`.toLowerCase();
  const idLow = String(id || "").toLowerCase();
  if (!mods.size) {
    mods.add("text");
    if (/transcribe|audio|speech|whisper/i.test(idLow)) {
      mods.add("audio");
    } else if (/^gemini-(1\.5|2\.|3\.|4\.|5\.|exp|flash|pro)/i.test(idLow)) {
      mods.add("image");
      mods.add("audio");
      mods.add("video");
    } else if (/^gemma-3-(4b|12b|27b)/i.test(idLow) || /vision|\bvl\b|multimodal/i.test(idLow)) {
      mods.add("image");
    }
    if (/\bimage(s)?\b|\bvision\b|\bphoto/i.test(s)) mods.add("image");
    if (/\baudio\b|\bspeech\b|\btranscrib/i.test(s)) mods.add("audio");
    if (/\bvideo(s)?\b/i.test(s)) mods.add("video");
  }
  if (!mods.size) mods.add("text");
  return ["text", "image", "audio", "video"].filter((k) => mods.has(k));
}

function getEnabledGoogleModelsForUi() {
  const hasKey = Boolean((appConfig.geminiApiKey || "").trim());
  if (!hasKey) return [];
  const avail = Array.isArray(appConfig.googleAvailableModels) ? appConfig.googleAvailableModels : [];
  if (!avail.length) return [];
  const statuses = (appConfig.googleModelStatuses && typeof appConfig.googleModelStatuses === "object") ? appConfig.googleModelStatuses : {};
  const enabledList = Array.isArray(appConfig.googleEnabledModels) ? appConfig.googleEnabledModels : [];
  let chosen = avail;
  if (appConfig.googleModelsConfigured) {
    const set = new Set(enabledList);
    chosen = avail.filter((m) => set.has(m.id));
  } else if (enabledList.length) {
    const set = new Set(enabledList);
    chosen = avail.filter((m) => set.has(m.id));
  }
  return chosen.map((m) => {
    const st = statuses[m.id] || null;
    const accessStatus = st ? st.status : "unknown";
    const tierLabel = accessStatus === "free"
      ? "🟢 Бесплатно (Google)"
      : accessStatus === "paid"
        ? "💳 Платно (Google)"
        : accessStatus === "unavailable"
          ? "🚫 Недоступна"
          : "Свой ключ Google";
    const modalities = (Array.isArray(m.modalities) && m.modalities.length)
      ? m.modalities
      : inferModelModalities(m.id, null, m.description || "");
    return {
      id: m.id,
      rawId: m.id,
      name: `${m.name || m.id} (Google API)`,
      label: m.name || m.id,
      provider: "google-direct",
      avgRub: 0,
      tier: "google",
      tierLabel,
      accessStatus,
      accessNote: st ? (st.note || "") : "",
      modalities,
      supportsTools: !/gemma/i.test(String(m.id || "")),
      supportsVision: modalities.includes("image"),
      supportsReasoning: /thinking|2\.5|3\.|4\./i.test(String(m.id || "")),
      contextLength: Number(m.contextLength) || 0,
      isDefault: false
    };
  });
}

let googleProbeRunning = false;
async function probeGoogleModelsAccess() {
  const apiKey = (appConfig.geminiApiKey || "").trim();
  if (!apiKey) return { ok: false, error: "Сначала добавьте API-ключ Google AI Studio." };
  if (googleProbeRunning) return { ok: false, error: "Проверка моделей уже выполняется..." };

  let avail = Array.isArray(appConfig.googleAvailableModels) ? appConfig.googleAvailableModels : [];
  if (!avail.length) {
    const fetched = await fetchGoogleAvailableModels(apiKey);
    if (!fetched || !fetched.ok) return fetched;
    avail = fetched.availableModels || [];
  }
  if (!avail.length) return { ok: false, error: "Список моделей Google пуст." };

  googleProbeRunning = true;
  const statuses = { ...((appConfig.googleModelStatuses && typeof appConfig.googleModelStatuses === "object") ? appConfig.googleModelStatuses : {}) };
  let doneCount = 0;
  let abortedError = "";
  const total = avail.length;

  const emitProgress = (currentId) => {
    broadcastToAllWindows("google-models-probe-progress", {
      done: doneCount,
      total,
      currentId,
      statuses
    });
  };

  const probeOne = async (model) => {
    if (abortedError) return;
    const mid = model.id;
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mid)}:generateContent`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 9000);
      const resp = await fetch(url, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json", "X-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "." }] }],
          generationConfig: { maxOutputTokens: 1 }
        })
      });
      clearTimeout(timer);

      const nowIso = new Date().toISOString();
      if (resp.ok) {
        statuses[mid] = { status: "free", note: "Работает бесплатно по вашему ключу", checkedAt: nowIso };
      } else {
        const errJson = await resp.json().catch(() => null);
        const msg = (errJson && errJson.error && errJson.error.message) || `HTTP ${resp.status}`;
        if (/location is not supported/i.test(msg)) {
          abortedError = "Google ограничил доступ из вашего региона — включите VPN и повторите проверку.";
          return;
        }
        if (/api key not valid|invalid api key|unauthenticated/i.test(msg) || resp.status === 401) {
          abortedError = "Ключ Google API недействителен — проверьте ключ в Google AI Studio.";
          return;
        }
        if (resp.status === 429) {
          if (/free_tier.*limit:\s*0|limit:\s*0.*free_tier|free tier.*limit:\s*0|limit:\s*0.*free tier/i.test(msg)) {
            statuses[mid] = { status: "paid", note: "Только платный тариф (limit: 0 на Free Tier)", checkedAt: nowIso };
          } else {
            statuses[mid] = { status: "free", note: "Бесплатная (сейчас временный лимит запросов)", checkedAt: nowIso };
          }
        } else if (/billing|paid|payment/i.test(msg)) {
          statuses[mid] = { status: "paid", note: "Требуется платный биллинг Google", checkedAt: nowIso };
        } else {
          statuses[mid] = { status: "unavailable", note: msg.slice(0, 140), checkedAt: nowIso };
        }
      }
    } catch (err) {
      statuses[mid] = {
        status: "unavailable",
        note: (err && err.name === "AbortError") ? "Таймаут ответа" : ((err && err.message) || "Ошибка сети"),
        checkedAt: new Date().toISOString()
      };
    } finally {
      doneCount++;
      emitProgress(mid);
    }
  };

  try {
    const queue = [...avail];
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length && !abortedError) {
        const next = queue.shift();
        if (next) await probeOne(next);
      }
    });
    await Promise.all(workers);

    if (abortedError) {
      return { ok: false, error: abortedError };
    }

    appConfig.googleModelStatuses = statuses;
    // Если пользователь ещё вручную не фиксировал выбор — автоматически оставляем включёнными только бесплатные/рабочие модели!
    if (!appConfig.googleModelsConfigured) {
      const freeIds = avail.filter((m) => statuses[m.id] && statuses[m.id].status === "free").map((m) => m.id);
      if (freeIds.length) {
        appConfig.googleEnabledModels = freeIds;
      }
    }
    saveConfig();

    const freeCount = avail.filter((m) => statuses[m.id] && statuses[m.id].status === "free").length;
    const paidCount = avail.filter((m) => statuses[m.id] && statuses[m.id].status === "paid").length;
    const unavailCount = avail.filter((m) => statuses[m.id] && statuses[m.id].status === "unavailable").length;
    return { ok: true, total, freeCount, paidCount, unavailCount, statuses };
  } finally {
    googleProbeRunning = false;
  }
}

async function fetchGoogleAvailableModels(keyOverride = "") {
  const apiKey = String(keyOverride || appConfig.geminiApiKey || "").trim();
  if (!apiKey) {
    return { ok: false, error: "Сначала введите API-ключ Google AI Studio." };
  }
  try {
    const allRaw = [];
    let pageToken = "";
    for (let page = 0; page < 5; page++) {
      const qs = new URLSearchParams({ pageSize: "200" });
      if (pageToken) qs.set("pageToken", pageToken);
      const url = `https://generativelanguage.googleapis.com/v1beta/models?${qs.toString()}`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 14000);
      const resp = await fetch(url, {
        headers: { "X-goog-api-key": apiKey },
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (!resp.ok) {
        const errJson = await resp.json().catch(() => null);
        const rawMsg = (errJson && errJson.error && errJson.error.message) || `HTTP ${resp.status}`;
        if (/location is not supported/i.test(rawMsg)) {
          return { ok: false, error: "Google ограничил доступ из вашего региона — включите VPN и нажмите «Обновить модели» ещё раз." };
        }
        if (/api key not valid|invalid api key|unauthenticated|permission/i.test(rawMsg) || resp.status === 401 || resp.status === 403) {
          return { ok: false, error: `Ключ Google API отклонён: ${rawMsg}` };
        }
        return { ok: false, error: rawMsg };
      }
      const json = await resp.json();
      if (Array.isArray(json && json.models)) allRaw.push(...json.models);
      pageToken = (json && json.nextPageToken) || "";
      if (!pageToken) break;
    }

    const parsed = [];
    const seen = new Set();
    for (const m of allRaw) {
      if (!m || !m.name) continue;
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (methods.length && !methods.includes("generateContent")) continue;
      const id = String(m.name).replace(/^models\//i, "").trim();
      if (!id || seen.has(id)) continue;
      if (/embedding|aqa|imagen|veo|tts\b|whisper|robotics|bisociat|attribution|learnlm-audio/i.test(id)) continue;
      seen.add(id);
      parsed.push({
        id,
        name: String(m.displayName || id).trim(),
        description: String(m.description || "").trim().slice(0, 180),
        modalities: inferModelModalities(id, null, m.description || ""),
        contextLength: Number(m.inputTokenLimit) || 0,
        outputLimit: Number(m.outputTokenLimit) || 0
      });
    }

    const scoreModel = (id) => {
      const s = id.toLowerCase();
      let sc = 0;
      if (s.startsWith("gemini-")) sc += 1000;
      else if (s.startsWith("gemma-")) sc += 400;
      const vm = s.match(/(\d+)(?:\.(\d+))?/);
      if (vm) sc += Number(vm[1]) * 100 + Number(vm[2] || 0) * 10;
      if (s.includes("flash-lite")) sc += 28;
      else if (s.includes("flash")) sc += 30;
      else if (s.includes("pro")) sc += 25;
      if (s.includes("latest")) sc += 5;
      if (s.includes("exp") || s.includes("preview") || /-\d{3,4}$/.test(s)) sc -= 6;
      return sc;
    };
    parsed.sort((a, b) => scoreModel(b.id) - scoreModel(a.id) || a.id.localeCompare(b.id));

    appConfig.googleAvailableModels = parsed;
    appConfig.googleModelsUpdatedAt = new Date().toISOString();

    const availSet = new Set(parsed.map((m) => m.id));
    if (appConfig.googleModelsConfigured) {
      appConfig.googleEnabledModels = (appConfig.googleEnabledModels || []).filter((id) => availSet.has(id));
    } else {
      // Первый импорт: автоматически включаем актуальные модели Gemini (до 8 лучших), чтобы сразу работали в каталоге и F8
      const geminiOnly = parsed.filter((m) => /^gemini-/i.test(m.id));
      const initial = (geminiOnly.length ? geminiOnly : parsed).slice(0, 8).map((m) => m.id);
      appConfig.googleEnabledModels = initial;
    }
    saveConfig();
    return {
      ok: true,
      count: parsed.length,
      availableModels: parsed,
      enabledModels: appConfig.googleEnabledModels,
      updatedAt: appConfig.googleModelsUpdatedAt
    };
  } catch (err) {
    const msg = (err && err.name === "AbortError")
      ? "Таймаут подключения к Google API (проверьте интернет или VPN)."
      : ((err && err.message) || "Ошибка подключения к Google API.");
    return { ok: false, error: msg };
  }
}

async function fetchRouterModelsCatalog(force = false) {
  const TTL = 10 * 60 * 1000;
  if (!force && routerModelsCache.items.length > 0 && Date.now() - routerModelsCache.updatedAt < TTL) {
    return {
      ok: true,
      items: routerModelsCache.items,
      activeModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
      hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
      hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
      googleModels: getEnabledGoogleModelsForUi(),
      customProviders: (appConfig.customProviders || []).map((c) => ({ id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl }))
    };
  }

  try {
    const resp = await fetch("https://routerai.ru/api/v1/models");
    if (resp.ok) {
      const json = await resp.json();
      const raw = Array.isArray(json && json.data) ? json.data : [];
      const parsed = [];
      const activeAgentModel = String(appConfig.agentModel || "").trim();
      const favModelSet = new Set(Array.isArray(appConfig.favoriteModels) ? appConfig.favoriteModels.map((x) => String(x || "").trim()) : []);
      for (const m of raw) {
        if (!m || !m.id) continue;
        const id = String(m.id);
        if (id.startsWith("~")) {
          const fullAliasId = `routerai:${id}`;
          if (fullAliasId !== activeAgentModel && !favModelSet.has(fullAliasId)) continue;
        }
        const pr = m.pricing || {};
        const pIn = Number(pr.prompt) || 0;
        const pOut = Number(pr.completion) || 0;
        // Оставляем ТОЛЬКО реальные текстовые/мультимодальные чат-модели (исключаем decisions, embeddings, TTS, transcribe, image/video-only)
        const arch = m.architecture || {};
        const outMods = Array.isArray(arch.output_modalities) ? arch.output_modalities.map((x) => String(x).toLowerCase()) : [];
        const modStr = String(arch.modality || "").toLowerCase();
        if (outMods.length > 0 && !outMods.includes("text")) continue;
        if (modStr && modStr.includes("->") && !modStr.split("->")[1].includes("text")) continue;
        if (pOut <= 0 && !/:free\b/i.test(id)) continue;
        if (/decisions?\b|embedding|whisper|tts|moderation|transcribe|speechify|-image-/i.test(id)) continue;
        if (/(?:^|[-_/:])(?:hy-mt|translate|guard|safeguard|ocr|rerank|shieldgemma)/i.test(id)) continue;
        const contextLength = Number(m.context_length) || 0;
        if (id !== DEFAULT_DEEPSEEK_MODEL && contextLength > 0 && contextLength <= 8192) continue;
        // Средняя стоимость стандартного запроса (~1500 входных + ~600 выходных токенов) в рублях
        const avgRub = pIn * 1500 + pOut * 600;
        const { tier, tierLabel } = classifyModelPriceRub(avgRub);
        const cleanName = String(m.name || id).replace(/^[A-Za-z0-9.\s-]+:\s*/, "").trim() || id;
        const provider = id.includes("/") ? id.split("/")[0] : "routerai";
        const modalities = inferModelModalities(id, arch, m.description || "");
        const supportedParams = Array.isArray(m.supported_parameters)
          ? m.supported_parameters.map((x) => String(x).toLowerCase())
          : [];
        const supportsTools = supportedParams.length > 0
          ? (supportedParams.includes("tools") || supportedParams.includes("tool_choice"))
          : !/gemma-2|distill-qwen-1\.5b/i.test(id);
        const supportsVision = modalities.includes("image");
        const supportsReasoning = supportedParams.includes("reasoning")
          || supportedParams.includes("include_reasoning")
          || /\br1\b|qwq|o[134](?:\b|-)|reason|think/i.test(id + " " + cleanName);
        const supportsTemperature = supportedParams.length > 0
          ? supportedParams.includes("temperature")
          : !/(?:^|\/)(?:o1|o3|o4)(?:\b|-)/i.test(id);
        parsed.push({
          id: `routerai:${id}`,
          rawId: id,
          name: cleanName,
          provider,
          avgRub,
          tier,
          tierLabel,
          modalities,
          supportsTools,
          supportsVision,
          supportsReasoning,
          supportsTemperature,
          contextLength,
          created: Number(m.created) || 0,
          isDefault: id === DEFAULT_DEEPSEEK_MODEL
        });
      }
      // Сначала стандартная DeepSeek V4.1 Flash, затем сортировка по цене (от дешёвых к дорогим)
      parsed.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.avgRub - b.avgRub || a.name.localeCompare(b.name));
      routerModelsCache = { items: parsed, updatedAt: Date.now() };
    }
  } catch (_) {}

  return {
    ok: routerModelsCache.items.length > 0,
    items: routerModelsCache.items,
    activeModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
    hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
    googleModels: getEnabledGoogleModelsForUi(),
    customProviders: (appConfig.customProviders || []).map((c) => ({ id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl }))
  };
}

function openModelsCatalogWindow() {
  if (modelsCatalogWin && !modelsCatalogWin.isDestroyed()) {
    bringWindowAboveEverything(modelsCatalogWin, true);
    return modelsCatalogWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = Math.min(720, wa.width - 40);
  const h = Math.min(660, wa.height - 36);

  modelsCatalogWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 520,
    minHeight: 440,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  modelsCatalogWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(modelsCatalogWin);
  modelsCatalogWin.loadFile(path.join(__dirname, "ui", "models-catalog.html"));
  modelsCatalogWin.once("ready-to-show", () => {
    stripNativeWindowFrame(modelsCatalogWin);
    bringWindowAboveEverything(modelsCatalogWin, true);
  });
  modelsCatalogWin.on("closed", () => {
    modelsCatalogWin = null;
  });
  return modelsCatalogWin;
}

function openOllamaLibraryWindow() {
  if (ollamaLibraryWin && !ollamaLibraryWin.isDestroyed()) {
    bringWindowAboveEverything(ollamaLibraryWin, true);
    return ollamaLibraryWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = Math.min(920, wa.width - 48);
  const h = Math.min(720, wa.height - 44);

  ollamaLibraryWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 600,
    minHeight: 460,
    title: "Каталог моделей Ollama — Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: true,
    minimizable: true,
    maximizable: true,
    fullscreenable: true,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  ollamaLibraryWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(ollamaLibraryWin);
  ollamaLibraryWin.loadFile(path.join(__dirname, "ui", "ollama-library.html"));
  ollamaLibraryWin.once("ready-to-show", () => {
    stripNativeWindowFrame(ollamaLibraryWin);
    bringWindowAboveEverything(ollamaLibraryWin, true);
  });
  ollamaLibraryWin.on("closed", () => {
    ollamaLibraryWin = null;
  });
  return ollamaLibraryWin;
}

function getDirStatsSafe(dirPath) {
  let bytes = 0;
  let files = 0;
  const exists = Boolean(dirPath && fs.existsSync(dirPath));
  if (!exists) return { exists: false, bytes: 0, files: 0, sizeText: "не создана" };
  const walk = (d, depth) => {
    if (depth > 5) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else {
        files += 1;
        try { bytes += fs.statSync(full).size; } catch (_) {}
      }
    }
  };
  try {
    const st = fs.statSync(dirPath);
    if (st.isDirectory()) walk(dirPath, 0);
    else { files = 1; bytes = st.size; }
  } catch (_) {}
  return { exists: true, bytes, files, sizeText: formatBytesHuman(bytes) };
}

function getUserDataOverview() {
  const userDataDir = app.getPath("userData");
  const localBase = path.join(process.env.LOCALAPPDATA || userDataDir, "DeepSeekAssistant");
  const logsDir = getLogsDir();
  const extDir = path.join(localBase, "browser-extension");
  const chatsExportDir = getSavedChatsExportDir();
  const chatsFile = getAgentChatsFilePath();
  const balFile = path.join(localBase, "balance-history.json");

  const realExe = getRealExePath();
  const appInstallDir = app.isPackaged ? path.dirname(realExe) : app.getAppPath();
  const appDirStats = getDirStatsSafe(appInstallDir);

  const folderEntries = [
    { key: "config", label: "Настройки и API-ключи (config.json)", path: userDataDir, ...getDirStatsSafe(userDataDir) },
    { key: "local", label: "Чаты, история баланса и служебные данные", path: localBase, ...getDirStatsSafe(localBase) },
    { key: "logs", label: "Логи ошибок и лог чатов", path: logsDir, ...getDirStatsSafe(logsDir) },
    { key: "exports", label: "Сохранённые переписки для Блокнота", path: chatsExportDir, ...getDirStatsSafe(chatsExportDir) }
  ];

  // Считаем суммарный вес без двойного учёта вложенных папок (например, logs и browser-extension лежат внутри localBase)
  const sumUniqueRoots = (entries) => {
    const existing = entries
      .filter((e) => e && e.exists && e.path)
      .map((e) => ({ norm: path.resolve(e.path).toLowerCase().replace(/[\\/]+$/, ""), bytes: Number(e.bytes) || 0, files: Number(e.files) || 0 }));
    let bytes = 0;
    let files = 0;
    for (let i = 0; i < existing.length; i++) {
      const cur = existing[i];
      const isDuplicateOrNested = existing.some((other, j) => {
        if (i === j) return false;
        if (cur.norm === other.norm) return j < i;
        return cur.norm.startsWith(other.norm + path.sep);
      });
      if (!isDuplicateOrNested) {
        bytes += cur.bytes;
        files += cur.files;
      }
    }
    return { bytes, files };
  };
  const dataTotals = sumUniqueRoots(folderEntries);
  const allTotals = sumUniqueRoots([{ path: appInstallDir, ...appDirStats }, ...folderEntries]);
  const diskUsage = {
    appDir: appInstallDir,
    appBytes: appDirStats.bytes || 0,
    appText: formatBytesHuman(appDirStats.bytes || 0),
    dataBytes: dataTotals.bytes,
    dataText: formatBytesHuman(dataTotals.bytes),
    totalBytes: allTotals.bytes,
    totalFiles: allTotals.files,
    totalText: formatBytesHuman(allTotals.bytes)
  };

  const savedChats = loadSavedAgentChats();
  const chatSummaries = (savedChats.tabs || []).map((t) => ({
    title: t.title || "Чат",
    messagesCount: Array.isArray(t.displayItems) ? t.displayItems.length : (Array.isArray(t.messages) ? t.messages.length : 0),
    updatedAt: t.updatedAt || ""
  }));

  let balanceEventsCount = 0;
  try {
    if (fs.existsSync(balFile)) {
      const bj = JSON.parse(fs.readFileSync(balFile, "utf8"));
      if (bj && Array.isArray(bj.events)) balanceEventsCount = bj.events.length;
    }
  } catch (_) {}

  let exportedFiles = [];
  try {
    if (fs.existsSync(chatsExportDir)) {
      exportedFiles = fs.readdirSync(chatsExportDir).filter((f) => f.endsWith(".txt")).slice(0, 30);
    }
  } catch (_) {}

  const maskK = (k) => {
    const s = String(k || "").trim();
    if (!s) return "не задан";
    return s.length > 10 ? `${s.slice(0, 6)}••••${s.slice(-4)}` : "••••";
  };

  return {
    appVersion: app.getVersion(),
    exePath: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    autostartEnabled: getAutoStartEnabled(),
    diskUsage,
    folders: folderEntries,
    userData: {
      theme: appConfig.theme || "aurora",
      agentModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
      pcAgentEnabled: appConfig.pcAgentEnabled !== false,
      localScriptsEnabled: appConfig.localScriptsEnabled !== false,
      routerKeyMasked: maskK(appConfig.deepseekApiKey),
      googleKeyMasked: maskK(appConfig.geminiApiKey),
      customProviders: (appConfig.customProviders || []).map((c) => ({ name: c.name, model: c.model, apiUrl: c.apiUrl })),
      savedKeyBackupsCount: (appConfig.savedKeyBackups || []).length,
      savedChatsCount: chatSummaries.length,
      savedChats: chatSummaries,
      balanceEventsCount,
      lastBalance: routerBalanceCache.value,
      exportedFilesCount: exportedFiles.length,
      exportedFiles
    }
  };
}

async function uninstallApplication(mode = "wipe") {
  try {
    const userDataDir = app.getPath("userData");
    const localBase = path.join(process.env.LOCALAPPDATA || userDataDir, "DeepSeekAssistant");
    const chatsExportDir = getSavedChatsExportDir();
    let archivePath = "";

    // 1. Если выбран режим «Сохранить данные в архив на Рабочем столе и удалить»
    if (mode === "archive") {
      const desktopDir = app.getPath("desktop");
      const ts = formatLogTimestamp(new Date());
      const tmpStage = path.join(os.tmpdir(), `deepseek-backup-${Date.now()}`);
      fs.mkdirSync(tmpStage, { recursive: true });
      const copyIfExists = (src, dstName) => {
        if (!src || !fs.existsSync(src)) return;
        const dst = path.join(tmpStage, dstName);
        const st = fs.statSync(src);
        if (st.isDirectory()) fs.cpSync(src, dst, { recursive: true });
        else fs.copyFileSync(src, dst);
      };
      copyIfExists(path.join(userDataDir, "config.json"), "config.json");
      copyIfExists(path.join(localBase, "agent-chats.json"), "agent-chats.json");
      copyIfExists(path.join(localBase, "balance-history.json"), "balance-history.json");
      copyIfExists(chatsExportDir, "DeepSeek-Chats");
      fs.writeFileSync(
        path.join(tmpStage, "README-backup.txt"),
        `\uFEFFРезервная копия данных Vektor AI (${new Date().toLocaleString("ru-RU")})\r\n\r\nСодержимое:\r\n- agent-chats.json — сохранённые чаты F8\r\n- DeepSeek-Chats/ — переписки, сохранённые для Блокнота\r\n- balance-history.json — история трат и пополнений\r\n- config.json — настройки и API-ключи\r\n`,
        "utf8"
      );
      archivePath = path.join(desktopDir, `Vektor-AI-Backup-${ts.datePart}_${ts.timePart}.zip`);
      await new Promise((resolve, reject) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-Command", `Compress-Archive -Path '${tmpStage.replace(/'/g, "''")}\\*' -DestinationPath '${archivePath.replace(/'/g, "''")}' -Force`],
          { windowsHide: true, timeout: 45000 },
          (err) => (err ? reject(err) : resolve())
        );
      });
      try { fs.rmSync(tmpStage, { recursive: true, force: true }); } catch (_) {}
    }

    // 2. Убираем автозапуск из реестра Windows
    try { setAutoStartEnabled(false); } catch (_) {}

    // 3. Останавливаем вспомогательные процессы
    try { if (audioMonitorProc) audioMonitorProc.kill(); } catch (_) {}

    // 4. Планируем чистое удаление (для установленной NSIS-версии запускаем штатный деинсталлятор /S, затем чистим данные)
    const exeToRemove = process.env.PORTABLE_EXECUTABLE_FILE || (app.isPackaged ? process.execPath : "");
    const appDirPath = app.isPackaged ? path.dirname(process.execPath) : "";
    const nsisUninstaller = appDirPath
      ? (fs.existsSync(path.join(appDirPath, "Uninstall Vektor AI.exe"))
          ? path.join(appDirPath, "Uninstall Vektor AI.exe")
          : path.join(appDirPath, "Uninstall DeepSeek Assistant.exe"))
      : "";
    const hasNsisUninstaller = Boolean(nsisUninstaller && fs.existsSync(nsisUninstaller));
    const targets = [userDataDir, localBase];
    if (mode === "wipe") targets.push(chatsExportDir);
    if (!hasNsisUninstaller && exeToRemove && !/electron\.exe$/i.test(exeToRemove)) targets.push(exeToRemove);

    const psLines = ["Start-Sleep -Milliseconds 1400"];
    if (hasNsisUninstaller) {
      psLines.push(`Start-Process -FilePath '${nsisUninstaller.replace(/'/g, "''")}' -ArgumentList '/S' -Wait`);
    }
    for (const p of targets) {
      psLines.push(`Remove-Item -LiteralPath '${String(p).replace(/'/g, "''")}' -Recurse -Force -ErrorAction SilentlyContinue`);
    }
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psLines.join("; ")],
      { detached: true, stdio: "ignore", windowsHide: true }
    );
    child.unref();

    setTimeout(() => {
      isQuitting = true;
      app.quit();
    }, 350);

    return { ok: true, archivePath };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "Не удалось удалить программу" };
  }
}

function openSettingsWindow(initialTab = "general") {
  if (settingsWin && !settingsWin.isDestroyed()) {
    bringWindowAboveEverything(settingsWin, true);
    try { settingsWin.webContents.send("settings-switch-tab", initialTab); } catch (_) {}
    return settingsWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = Math.min(820, wa.width - 40);
  const h = Math.min(680, wa.height - 36);

  settingsWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 660,
    minHeight: 480,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  settingsWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(settingsWin);
  settingsWin.loadFile(path.join(__dirname, "ui", "settings.html"));
  settingsWin.webContents.once("did-finish-load", () => {
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.webContents.send("settings-switch-tab", initialTab);
    }
  });
  settingsWin.once("ready-to-show", () => {
    stripNativeWindowFrame(settingsWin);
    bringWindowAboveEverything(settingsWin, true);
  });
  settingsWin.on("closed", () => {
    settingsWin = null;
    if (hotkeysPausedForCapture) {
      hotkeysPausedForCapture = false;
      registerAllGlobalShortcuts();
    }
  });
  return settingsWin;
}

function openOnboardingWindow(initialTab = "router") {
  if (onboardingWin && !onboardingWin.isDestroyed()) {
    bringWindowAboveEverything(onboardingWin, true);
    try { onboardingWin.webContents.send("onboarding-switch-tab", initialTab); } catch (_) {}
    return onboardingWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = Math.min(620, wa.width - 40);
  const h = Math.min(640, wa.height - 36);

  onboardingWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 460,
    minHeight: 420,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  onboardingWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(onboardingWin);
  onboardingWin.loadFile(path.join(__dirname, "ui", "onboarding.html"));
  onboardingWin.webContents.once("did-finish-load", () => {
    if (onboardingWin && !onboardingWin.isDestroyed() && initialTab) {
      try { onboardingWin.webContents.send("onboarding-switch-tab", initialTab); } catch (_) {}
    }
  });
  onboardingWin.once("ready-to-show", () => {
    stripNativeWindowFrame(onboardingWin);
    bringWindowAboveEverything(onboardingWin, true);
  });
  onboardingWin.on("closed", () => {
    onboardingWin = null;
  });
  return onboardingWin;
}

function openBalanceHistoryWindow() {
  loadBalanceHistory();
  fetchRouterBalance(true);
  if (balanceHistoryWin && !balanceHistoryWin.isDestroyed()) {
    bringWindowAboveEverything(balanceHistoryWin, true);
    return balanceHistoryWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = 500;
  const h = Math.min(560, wa.height - 40);

  balanceHistoryWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 420,
    minHeight: 400,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  balanceHistoryWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(balanceHistoryWin);
  balanceHistoryWin.loadFile(path.join(__dirname, "ui", "balance-history.html"));
  balanceHistoryWin.once("ready-to-show", () => {
    stripNativeWindowFrame(balanceHistoryWin);
    bringWindowAboveEverything(balanceHistoryWin, true);
  });
  balanceHistoryWin.on("closed", () => {
    balanceHistoryWin = null;
  });
  return balanceHistoryWin;
}

function openExtensionInstallerWindow() {
  syncBundledExtensionToLocal(false);
  if (extInstallerWin && !extInstallerWin.isDestroyed()) {
    bringWindowAboveEverything(extInstallerWin, true);
    return extInstallerWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = 580;
  const h = Math.min(580, wa.height - 40);

  extInstallerWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 460,
    minHeight: 380,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  extInstallerWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(extInstallerWin);
  extInstallerWin.loadFile(path.join(__dirname, "ui", "extension-installer.html"));
  extInstallerWin.once("ready-to-show", () => {
    stripNativeWindowFrame(extInstallerWin);
    bringWindowAboveEverything(extInstallerWin, true);
  });
  extInstallerWin.on("closed", () => {
    extInstallerWin = null;
  });
  return extInstallerWin;
}

// ==================== ПОВТОРНЫЙ ЗАПУСК И ЧИСТЫЙ ПЕРЕЗАПУСК ====================
function closeAlreadyRunningPrompt() {
  if (alreadyRunningWin && !alreadyRunningWin.isDestroyed()) {
    alreadyRunningWin.close();
  }
  alreadyRunningWin = null;
}

function openAlreadyRunningPrompt(additionalData) {
  ensureTray();
  const candExe =
    (additionalData && additionalData.portableExe && fs.existsSync(additionalData.portableExe)
      ? additionalData.portableExe
      : "") ||
    (process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(process.env.PORTABLE_EXECUTABLE_FILE)
      ? process.env.PORTABLE_EXECUTABLE_FILE
      : "") ||
    process.execPath;
  pendingRestartExe = candExe;

  if (alreadyRunningWin && !alreadyRunningWin.isDestroyed()) {
    bringWindowAboveEverything(alreadyRunningWin, true);
    return alreadyRunningWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = 474;
  const h = 216;

  alreadyRunningWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  alreadyRunningWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(alreadyRunningWin);
  alreadyRunningWin.loadFile(path.join(__dirname, "ui", "already-running.html"));
  alreadyRunningWin.webContents.once("did-finish-load", () => {
    if (alreadyRunningWin && !alreadyRunningWin.isDestroyed()) {
      alreadyRunningWin.webContents.send("init-payload", { version: app.getVersion() });
      bringWindowAboveEverything(alreadyRunningWin, true);
    }
  });
  alreadyRunningWin.on("closed", () => {
    alreadyRunningWin = null;
  });
  return alreadyRunningWin;
}

function restartApplication(targetExeOverride = "") {
  const targetExe =
    (targetExeOverride && fs.existsSync(targetExeOverride) ? targetExeOverride : "") ||
    (process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(process.env.PORTABLE_EXECUTABLE_FILE)
      ? process.env.PORTABLE_EXECUTABLE_FILE
      : "") ||
    process.execPath;

  isQuitting = true;
  try { flushPendingDiskWritesSync(); } catch (_) {}
  try { globalShortcut.unregisterAll(); } catch (_) {}
  try { stopSystemAudioMonitor(); } catch (_) {}
  if (extBridgeServer) {
    try { extBridgeServer.close(); } catch (_) {}
    extBridgeServer = null;
  }
  if (tray && !tray.isDestroyed()) {
    try { tray.destroy(); } catch (_) {}
    tray = null;
  }
  try { app.releaseSingleInstanceLock(); } catch (_) {}

  try {
    if (app.isPackaged && targetExe && isAppRunningAsAdmin && appConfig.agentPermissionMode !== "turbo") {
      // В режиме «Спрашивать» перезапускаем через explorer.exe, чтобы сбросить права Администратора
      // (иначе Windows UIPI продолжает блокировать Drag-and-Drop из Проводника в окно Vektor AI)
      spawn("explorer.exe", [targetExe], { detached: true, stdio: "ignore" }).unref();
    } else if (app.isPackaged && targetExe) {
      app.relaunch({ execPath: targetExe, args: [] });
    } else {
      app.relaunch();
    }
  } catch (_) {
    try { app.relaunch(); } catch (__) {}
  }

  setTimeout(() => {
    app.exit(0);
  }, 80);
}

// ==================== ЗАПУСК ПРИЛОЖЕНИЯ ====================
// Оптимизация для слабых ПК: не замедляем предзагруженные/свёрнутые окна Chromium
app.commandLine.appendSwitch("disable-renderer-backgrounding");

// Если ранее был включён безопасный графический режим (или был сбой GPU-драйвера Intel HD) — отключаем аппаратное ускорение ДО app.whenReady()
let gpuSafeModeBootActive = false;
try {
  const earlyCfgPath = path.join(app.getPath("userData"), "config.json");
  if (fs.existsSync(earlyCfgPath)) {
    const earlyCfg = JSON.parse(fs.readFileSync(earlyCfgPath, "utf8"));
    if (earlyCfg && earlyCfg.disableHardwareAcceleration === true) {
      app.disableHardwareAcceleration();
      gpuSafeModeBootActive = true;
    }
  }
} catch (_) {}

// Единое русское контекстное меню (ПКМ -> Вставить / Копировать / Вырезать) для всех полей ввода и выделенного текста
app.on("web-contents-created", (_ev, wc) => {
  wc.on("context-menu", (_e, params) => {
    try {
      const items = [];
      if (params.isEditable) {
        items.push({ label: "📋 Вставить", role: "paste", enabled: Boolean(params.editFlags && params.editFlags.canPaste) });
        items.push({ type: "separator" });
        items.push({ label: "✂ Вырезать", role: "cut", enabled: Boolean(params.editFlags && params.editFlags.canCut) });
        items.push({ label: "📄 Копировать", role: "copy", enabled: Boolean(params.editFlags && params.editFlags.canCopy) });
        items.push({ label: "☑ Выделить всё", role: "selectAll", enabled: Boolean(params.editFlags && params.editFlags.canSelectAll) });
      } else if (params.selectionText && params.selectionText.trim()) {
        items.push({ label: "📄 Копировать", role: "copy" });
      }
      if (!items.length) return;
      const win = BrowserWindow.fromWebContents(wc);
      const menu = Menu.buildFromTemplate(items);
      menu.popup({ window: win || undefined });
    } catch (_) {}
  });
});

let autoSafeModeNotified = false;
let rendererCrashCount = 0;

function enableGpuSafeModeAndNotify(reasonText) {
  try {
    if (!appConfig.disableHardwareAcceleration) {
      appConfig.disableHardwareAcceleration = true;
      saveConfig();
    }
    if (!autoSafeModeNotified && tray && typeof tray.displayBalloon === "function") {
      autoSafeModeNotified = true;
      tray.displayBalloon({
        iconType: "warning",
        title: "Vektor AI — защита от вылетов GPU",
        content: `${reasonText}. Включён безопасный графический режим — перезапустите программу (ПКМ по трею → Перезапустить).`
      });
    }
  } catch (_) {}
}

function isExternalProcessTermination(details) {
  if (!details) return false;
  const reason = String(details.reason || "");
  if (reason === "clean-exit" || reason === "killed") return true;
  const code = Number(details.exitCode);
  // -1 (taskkill /F при обновлении установщиком), 0x40010004 (завершение при выключении Windows), 0xC000013A
  return code === -1 || code === 1073807364 || code === -1073741510;
}

app.on("render-process-gone", (_ev, wc, details) => {
  if (!isQuitting && details && details.reason && !isExternalProcessTermination(details)) {
    rendererCrashCount += 1;
    writeErrorLog({
      source: "desktop",
      context: "render-process-gone",
      message: `Renderer crashed: ${details.reason} (exitCode=${details.exitCode})`,
      extra: { ...details, gpuSafeModeBootActive }
    });
    // exitCode -2147483645 (0x80000003) — классический сбой GPU/VRAM на старых встроенных видеокартах Intel HD
    if (!gpuSafeModeBootActive && (details.exitCode === -2147483645 || rendererCrashCount >= 2)) {
      enableGpuSafeModeAndNotify("Сбой графического рендера");
    }
  }
  // Аккуратно уничтожаем окно с упавшим/убитым рендерером (включая trayMenuWin), чтобы оно не оставалось невидимым зомби
  if (!isQuitting && details && details.reason && details.reason !== "clean-exit") {
    try {
      const deadWin = wc ? BrowserWindow.fromWebContents(wc) : null;
      if (deadWin && !deadWin.isDestroyed()) {
        const meta = cardMeta.get(deadWin.id);
        if (meta) meta.destroyed = true;
        if (deadWin === trayMenuWin) {
          trayMenuWin = null;
          trayMenuReady = false;
          trayMenuPendingReveal = null;
        }
        deadWin.destroy();
      }
    } catch (_) {}
  }
});

let gpuCrashTimestamps = [];
app.on("child-process-gone", (_ev, details) => {
  if (!isQuitting && details && details.reason && !isExternalProcessTermination(details)) {
    writeErrorLog({
      source: "desktop",
      context: "child-process-gone",
      message: `Child process gone: ${details.type || "?"} (${details.reason})`,
      extra: { ...details, gpuSafeModeBootActive }
    });
    // Авто-включение безопасного графического режима ТОЛЬКО при повторяющихся реальных крашах GPU
    // (на слабых ПК >= 2 раза за 5 мин, на остальных >= 3 раза за 2 мин — никогда от 1 случайного сбоя драйвера/VRAM!)
    if (!gpuSafeModeBootActive && String(details.type || "").toUpperCase() === "GPU" && String(details.reason || "").toLowerCase() === "crashed") {
      const now = Date.now();
      const totalRamGb = os.totalmem() / (1024 ** 3);
      const isWeakSys = totalRamGb <= 8.5 || (os.cpus() || []).length < 8;
      const winMs = isWeakSys ? 5 * 60 * 1000 : 2 * 60 * 1000;
      const threshold = isWeakSys ? 2 : 3;
      gpuCrashTimestamps = gpuCrashTimestamps.filter((t) => now - t < winMs);
      gpuCrashTimestamps.push(now);
      if (gpuCrashTimestamps.length >= threshold) {
        enableGpuSafeModeAndNotify("Повторяющийся сбой GPU-процесса видеодрайвера");
      }
    }
  }
});

app.on("second-instance", (_ev, _argv, _cwd, additionalData) => {
  openAlreadyRunningPrompt(additionalData);
});

app.whenReady().then(() => {
  if (process.platform === "win32") {
    try { app.setAppUserModelId("Vektor AI"); } catch (_) {}
  }
  loadConfig();
  setTimeout(() => { try { probeOfficeAssociationAsync(); } catch (_) {} }, 1800);
  // Разрешаем доступ к микрофону для локальных окон приложения (голосовой ввод в F8)
  try {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      if (permission === "media" || permission === "microphone") return callback(true);
      callback(false);
    });
  } catch (_) {}
  if (app.isPackaged) {
    // Зачищаем старые/дублирующие записи автозапуска (например, от прошлой portable-версии)
    cleanupLegacyAutostartEntries(getRealExePath());
    // По умолчанию включаем автозапуск с Windows (если пользователь сам его явно не отключил в настройках)
    if (appConfig.autostartEnabled !== false) {
      setAutoStartEnabled(true);
    }
    // Если установщик остался на рабочем столе после перехода с portable v2.5.x — прячем его в «Загрузки»
    handlePostInstallSetupMove();
  } else if (appConfig.autostartEnabled === true) {
    setAutoStartEnabled(true);
  }
  setupIpc();
  buildTray();
  if (appConfig.ambient && appConfig.ambient.enabled) {
    createAmbientEngineWindow();
    if (appConfig.ambient.showWidget !== false) {
      createDockWindow();
    }
  }
  fetchRouterBalance(true);

  // Тихая очистка устаревшей папки browser-extension от прошлых версий v3.x (чтобы не дублировались меню)
  try {
    const legacyExtDir = path.join(process.env.LOCALAPPDATA || app.getPath("userData"), "DeepSeekAssistant", "browser-extension");
    if (fs.existsSync(legacyExtDir)) {
      fs.rmSync(legacyExtDir, { recursive: true, force: true });
    }
  } catch (_) {}

  // Регистрируем глобальные горячие клавиши на всю систему Windows
  addBreadcrumb("app:ready", `v${app.getVersion()}`);
  registerAllGlobalShortcuts();
  if (!process.argv.includes("--smoke-test") && appConfig.browserAutoSelectMenu !== false && getEffectiveFeatureCaps().allowBrowserAutoSelect) {
    setTimeout(() => startBrowserSelectWatcher(), 1200);
  }
  if (!process.argv.includes("--smoke-test") && !getEffectiveFeatureCaps().ultra) {
    setTimeout(() => startClipboardHistoryWatcher(), 1800);
  }

  // Пауза фоновой активности и освобождение warmCaptureWin при сне / блокировке экрана Windows
  if (!process.argv.includes("--smoke-test") && powerMonitor) {
    const onPowerPause = () => {
      isSystemSuspendedOrLocked = true;
      if (clipboardWatcherTimer) {
        clearTimeout(clipboardWatcherTimer);
        clipboardWatcherTimer = null;
      }
      destroyWarmCaptureWindow();
    };
    const onPowerResume = () => {
      isSystemSuspendedOrLocked = false;
      if (clipboardWatcherActive) {
        scheduleNextClipboardPoll(true);
      }
    };
    try {
      powerMonitor.on("suspend", onPowerPause);
      powerMonitor.on("lock-screen", onPowerPause);
      powerMonitor.on("resume", onPowerResume);
      powerMonitor.on("unlock-screen", onPowerResume);
    } catch (_) {}
  }

  // Тихий прогрев окна F8 в фоне через 2.2с после старта (или сразу открываем F8 после UAC-перезапуска в Турбо)
  if (!process.argv.includes("--smoke-test")) {
    setTimeout(() => { rotateLogsDirAsync(40).catch(() => {}); }, 9000);

    if (process.argv.includes("--open-f8")) {
      setTimeout(() => {
        try { openAgentWindow(false); } catch (_) {}
      }, 650);
    } else {
      setTimeout(() => {
        try {
          if (!agentWin || agentWin.isDestroyed()) openAgentWindow(true);
        } catch (_) {}
      }, 2200);
    }

    // Авто-проверка обновлений из GitHub Releases (12с после старта + каждые 15 минут)
    setTimeout(() => { if (!isSystemSuspendedOrLocked) checkForAppUpdates({ manual: false }); }, 12000);
    setInterval(() => { if (!isSystemSuspendedOrLocked) checkForAppUpdates({ manual: false }); }, 15 * 60 * 1000);

    if (IS_DEV_LOG_RECEIVER) {
      // В сборке разработчика: авто-приём новых логов от тестера + мониторинг версий, сообщений и цен RouterAI
      setTimeout(() => { if (!isSystemSuspendedOrLocked) pullTesterLogsToDesktop(false); }, 5000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) pullTesterLogsToDesktop(false); }, 90 * 1000);
      setTimeout(() => { if (!isSystemSuspendedOrLocked) checkRouterAiPrices({ manual: false }); }, 7000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) checkRouterAiPrices({ manual: false }); }, 30 * 60 * 1000);
      setTimeout(() => { if (!isSystemSuspendedOrLocked) fetchAllTestersOverview(false); }, 9000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) fetchAllTestersOverview(false); }, 45 * 1000);
    } else {
      // В сборке тестера: догружаем неотправленные оффлайн-логи, отправляем статус версии и проверяем ответы разработчика
      setTimeout(() => { if (!isSystemSuspendedOrLocked) flushPendingRemoteLogs(); }, 6000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) flushPendingRemoteLogs(); }, 3 * 60 * 1000);
      setTimeout(() => { if (!isSystemSuspendedOrLocked) pushTesterHeartbeat(false, { resetRetry: true }); }, 8000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) pushTesterHeartbeat(false, { resetRetry: true }); }, 10 * 60 * 1000);
      setTimeout(() => { if (!isSystemSuspendedOrLocked) pollDevChatForTester(); }, 15000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) pollDevChatForTester(); }, 45 * 1000);
    }
  }

  // Если запущены из тихого хотфикса — через 10с стабильной работы снимаем маркер booting.json (подтверждаем успешный старт)
  if (global.__VEKTOR_HOTFIX_BOOT_GUARD) {
    setTimeout(() => {
      try {
        if (fs.existsSync(global.__VEKTOR_HOTFIX_BOOT_GUARD)) {
          fs.unlinkSync(global.__VEKTOR_HOTFIX_BOOT_GUARD);
        }
      } catch (_) {}
    }, 10000);
  }

  const curAppVer = app.getVersion();
  const prevSeenVer = appConfig.justUpdatedFrom || appConfig.lastSeenVersion || "";
  const isSilentHotfixTransition = Boolean(
    global.__VEKTOR_HOTFIX_VERSION &&
    global.__VEKTOR_HOTFIX_VERSION === curAppVer &&
    prevSeenVer &&
    prevSeenVer !== curAppVer &&
    sameMajorMinor(prevSeenVer, curAppVer) &&
    !appConfig.justUpdatedFrom
  );
  const wasUpdated = Boolean(
    !isSilentHotfixTransition &&
    appConfig.onboardingSeen &&
    (appConfig.justUpdatedFrom || (appConfig.lastSeenVersion && appConfig.lastSeenVersion !== curAppVer) || !appConfig.lastSeenVersion)
  );
  if (!process.argv.includes("--smoke-test")) {
    if (wasUpdated || !appConfig.versionUpdatedAt) {
      appConfig.versionUpdatedAt = new Date().toISOString();
      if (prevSeenVer && prevSeenVer !== curAppVer) appConfig.versionUpdatedFrom = prevSeenVer;
    }
    if (appConfig.lastSeenVersion !== curAppVer || appConfig.justUpdatedFrom) {
      appConfig.lastSeenVersion = curAppVer;
      appConfig.justUpdatedFrom = "";
      saveConfig();
    }
  }

  if (!process.argv.includes("--smoke-test") && tray && typeof tray.displayBalloon === "function") {
    try {
      tray.displayBalloon({
        iconType: "info",
        title: wasUpdated ? `✨ Обновлено до v${curAppVer}` : `Vektor AI v${curAppVer}`,
        content: wasUpdated
          ? "Новая версия запущена! Посмотрите, что нового — все ключи и чаты сохранены."
          : "Запущен в трее (проверьте значок ^) · F2 экран · F8 чат · Alt+Q текст"
      });
    } catch (_) {}
  }

  if (!process.argv.includes("--smoke-test")) {
    if (!appConfig.onboardingSeen) {
      setTimeout(() => openOnboardingWindow("router"), 450);
    } else if (wasUpdated) {
      setTimeout(() => openOnboardingWindow("changelog"), 500);
    } else if (appConfig.showOnboardingOnStart) {
      setTimeout(() => openOnboardingWindow("router"), 450);
    }
  }

  if (process.argv.includes("--smoke-test")) {
    console.log("SMOKE_TEST_OK");
    setTimeout(() => {
      isQuitting = true;
      app.quit();
    }, 1200);
  }
});

app.on("window-all-closed", (ev) => {
  if (!isQuitting) ev.preventDefault();
});

app.on("will-quit", () => {
  try { setAgentProGlobalEsc(false); } catch (_) {}
  try { stopLiveOcrWorker(); } catch (_) {}
  try { stopClipboardHistoryWatcher(); } catch (_) {}
  try { destroyWarmCaptureWindow(); } catch (_) {}
  flushPendingDiskWritesSync();
  globalShortcut.unregisterAll();
  stopSystemAudioMonitor();
  stopBrowserSelectWatcher();
  if (extBridgeServer) {
    try { extBridgeServer.close(); } catch (_) {}
    extBridgeServer = null;
  }
});
