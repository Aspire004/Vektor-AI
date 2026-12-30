// helpers/v42-tools.js — Модуль утилит Vektor AI v4.2:
// 1) Исправление раскладки клавиатуры EN <-> RU (0 ₽)
// 2) Извлечение субтитров YouTube с таймкодами (0 ₽)
// 3) Локальный индексатор и BM25-поиск по папкам и документам (PDF / DOCX / XLSX / TXT / код)

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

// ==================== 1. ИСПРАВЛЕНИЕ РАСКЛАДКИ EN <-> RU ====================
const EN_CHARS = "`qwertyuiop[]asdfghjkl;'zxcvbnm,./~QWERTYUIOP{}ASDFGHJKL:\"ZXCVBNM<>?@#$^&";
const RU_CHARS = "ёйцукенгшщзхъфывапролджэячсмитьбю.ЁЙЦУКЕНГШЩЗХЪФЫВАПРОЛДЖЭЯЧСМИТЬБЮ,\"№;:?";
const EN_TO_RU = new Map();
const RU_TO_EN = new Map();
for (let i = 0; i < Math.min(EN_CHARS.length, RU_CHARS.length); i++) {
  if (!EN_TO_RU.has(EN_CHARS[i])) EN_TO_RU.set(EN_CHARS[i], RU_CHARS[i]);
  if (!RU_TO_EN.has(RU_CHARS[i])) RU_TO_EN.set(RU_CHARS[i], EN_CHARS[i]);
}

function convertKeyboardLayout(text) {
  const raw = String(text || "");
  if (!raw) return "";
  let latinCount = 0;
  let cyrCount = 0;
  for (const ch of raw) {
    if (/[a-zA-Z]/.test(ch)) latinCount++;
    else if (/[а-яА-ЯёЁ]/.test(ch)) cyrCount++;
  }
  const map = latinCount >= cyrCount ? EN_TO_RU : RU_TO_EN;
  let out = "";
  for (const ch of raw) {
    out += map.has(ch) ? map.get(ch) : ch;
  }
  return out;
}

function looksLikeWrongLayout(text) {
  const s = String(text || "").trim();
  if (s.length < 3 || s.length > 220) return null;
  if (/^https?:\/\//i.test(s) || /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(s)) return null;
  if (/[\\/]/.test(s)) return null;
  if (/^[a-z0-9_.-]+\.(?:md|txt|js|ts|mjs|cjs|jsx|tsx|py|json|html|htm|css|scss|yml|yaml|xml|csv|pdf|docx|xlsx|pptx|rtf|exe|dll|zip|rar|7z|png|jpg|jpeg|webp|gif|svg|mp3|mp4|wav|sh|ps1|bat|cmd|log|ini|cfg|conf|env|lock|ru|com|org|net|io|ai|dev|app|gg|me|tv)$/i.test(s)) {
    return null;
  }
  // Если в тексте смесь латиницы и типичных клавиш-знаков, дающих русские буквы ([, ], ;, ', ,)
  const hasLat = /[a-zA-Z]{2,}/.test(s);
  const hasCyr = /[а-яА-ЯёЁ]{2,}/.test(s);
  if (hasLat && !hasCyr) {
    // Проверяем: после перевода в RU становится много русских гласных/согласных, а в EN странные сочетания
    const hasWeirdEn = /[bcdfghjklmnpqrstvwxz]{4,}|[a-z][\[\];',][a-z]|^(ghbdtn|rfr|ltkf|cgfcb,j|gj;fkeqcnf|pltcm|njkmrj|vj;yj|xnj|rnj|ult|rju|yf|gj|d|b)\b/i.test(s);
    if (hasWeirdEn) {
      const conv = convertKeyboardLayout(s);
      if (conv !== s && /[аеёиоуыэюяАЕЁИОУЫЭЮЯ]/.test(conv)) return conv;
    }
  }
  if (hasCyr && !hasLat) {
    const hasWeirdRu = /^(руддщ|цщкдв|пщщпду|нщгегиу|знерщт|офмфыскшзе)/i.test(s);
    if (hasWeirdRu) {
      const conv = convertKeyboardLayout(s);
      if (conv !== s && /[aeiouyAEIOUY]/.test(conv)) return conv;
    }
  }
  return null;
}

// ==================== 2. YOUTUBE ТРАНСКРИПТ / СУБТИТРЫ ====================
function extractYoutubeVideoId(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  const patterns = [
    /(?:youtube\.com\/watch\?(?:[^#\s]*&)?v=)([A-Za-z0-9_-]{11})/i,
    /(?:youtu\.be\/)([A-Za-z0-9_-]{11})/i,
    /(?:youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/i,
    /(?:youtube\.com\/embed\/)([A-Za-z0-9_-]{11})/i,
    /(?:youtube\.com\/live\/)([A-Za-z0-9_-]{11})/i
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m && m[1]) return m[1];
  }
  return "";
}

function fmtSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(r).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function decodeXmlEntities(str, preserveLines = false) {
  const decoded = String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
  if (preserveLines) {
    return decoded.replace(/\r\n?/g, "\n");
  }
  return decoded.replace(/\s+/g, " ").trim();
}

function extractBalancedJson(src, startIdx) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = startIdx; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === "\"") inStr = false;
      continue;
    }
    if (ch === "\"") inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(startIdx, i + 1);
    }
  }
  return "";
}

async function fetchYoutubeTranscript(rawUrl) {
  const videoId = extractYoutubeVideoId(rawUrl);
  if (!videoId) return { ok: false, error: "Не удалось распознать ссылку на YouTube-видео." };

  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 14000);
    const resp = await fetch(watchUrl, {
      headers: { "User-Agent": ua, "Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7" },
      signal: ctrl.signal
    });
    clearTimeout(tm);
    if (!resp.ok) throw new Error(`YouTube ответил HTTP ${resp.status}`);
    const html = await resp.text();

    let playerResp = null;
    const markerIdx = html.indexOf("ytInitialPlayerResponse");
    if (markerIdx >= 0) {
      const braceIdx = html.indexOf("{", markerIdx);
      if (braceIdx >= 0) {
        const jsonStr = extractBalancedJson(html, braceIdx);
        if (jsonStr) {
          try { playerResp = JSON.parse(jsonStr); } catch (_) {}
        }
      }
    }

    const vd = (playerResp && playerResp.videoDetails) || {};
    const title = String(vd.title || "").trim() || `YouTube (${videoId})`;
    const author = String(vd.author || "").trim();
    const lengthSeconds = Number(vd.lengthSeconds || 0);
    const shortDesc = String(vd.shortDescription || "").trim().slice(0, 1200);

    let tracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

    // Fallback через YouTube InnerTube API (Android client), если HTML не отдал captionTracks
    const fetchInnerTubePlayer = async () => {
      try {
        const cIt = new AbortController();
        const tIt = setTimeout(() => cIt.abort(), 10000);
        const itResp = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip"
          },
          body: JSON.stringify({
            videoId,
            context: { client: { clientName: "ANDROID", clientVersion: "20.10.38", hl: "ru", gl: "US" } }
          }),
          signal: cIt.signal
        });
        clearTimeout(tIt);
        if (itResp.ok) return await itResp.json().catch(() => null);
      } catch (_) {}
      return null;
    };

    if (!Array.isArray(tracks) || !tracks.length) {
      const itData = await fetchInnerTubePlayer();
      const itTracks = itData?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      if (Array.isArray(itTracks) && itTracks.length) {
        tracks = itTracks;
      }
    }

    if (!Array.isArray(tracks) || !tracks.length) {
      return {
        ok: false,
        videoId,
        title,
        author,
        lengthSeconds,
        shortDesc,
        error: "У этого видео на YouTube отключены субтитры (или YouTube требует вход/VPN в вашем регионе)."
      };
    }

    // Приоритет: ручные ru -> авто ru -> ручные en -> авто en -> первая дорожка
    const scoreTrack = (t) => {
      const lc = String(t.languageCode || "").toLowerCase();
      const isAsr = t.kind === "asr";
      if (lc.startsWith("ru")) return isAsr ? 90 : 100;
      if (lc.startsWith("en")) return isAsr ? 70 : 80;
      return isAsr ? 10 : 20;
    };
    const chosen = [...tracks].sort((a, b) => scoreTrack(b) - scoreTrack(a))[0];
    let baseUrl = String(chosen.baseUrl || "");
    if (!baseUrl) return { ok: false, error: "Пустая ссылка на дорожку субтитров YouTube." };

    const fetchCuesFromBaseUrl = async (trackUrl) => {
      const found = [];
      const json3Url = trackUrl.includes("fmt=") ? trackUrl.replace(/fmt=[^&]+/, "fmt=json3") : `${trackUrl}&fmt=json3`;
      const c2 = new AbortController();
      const t2 = setTimeout(() => c2.abort(), 12000);
      const subResp = await fetch(json3Url, { headers: { "User-Agent": ua }, signal: c2.signal }).catch(() => null);
      clearTimeout(t2);

      if (subResp && subResp.ok) {
        const rawTxt = await subResp.text().catch(() => "");
        if (rawTxt.trim().startsWith("{")) {
          try {
            const j = JSON.parse(rawTxt);
            for (const ev of (j.events || [])) {
              if (!ev || !Array.isArray(ev.segs)) continue;
              const txt = ev.segs.map((sg) => sg && sg.utf8 ? String(sg.utf8) : "").join("").replace(/\s+/g, " ").trim();
              if (!txt) continue;
              found.push({ sec: Math.floor(Number(ev.tStartMs || 0) / 1000), text: txt });
            }
          } catch (_) {}
        }
        if (!found.length && rawTxt.includes("<text")) {
          const re = /<text[^>]*start="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/gi;
          let m;
          while ((m = re.exec(rawTxt)) !== null) {
            const txt = decodeXmlEntities(m[2]);
            if (txt) found.push({ sec: Math.floor(parseFloat(m[1]) || 0), text: txt });
          }
        }
      }
      if (!found.length) {
        const c3 = new AbortController();
        const t3 = setTimeout(() => c3.abort(), 10000);
        const r3 = await fetch(trackUrl, { headers: { "User-Agent": ua }, signal: c3.signal }).catch(() => null);
        clearTimeout(t3);
        if (r3 && r3.ok) {
          const xml = await r3.text().catch(() => "");
          const re = /<text[^>]*start="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/gi;
          let m;
          while ((m = re.exec(xml)) !== null) {
            const txt = decodeXmlEntities(m[2]);
            if (txt) found.push({ sec: Math.floor(parseFloat(m[1]) || 0), text: txt });
          }
        }
      }
      return found;
    };

    let cues = await fetchCuesFromBaseUrl(baseUrl);
    if (!cues.length) {
      const itData = await fetchInnerTubePlayer();
      const itTracks = itData?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      if (Array.isArray(itTracks) && itTracks.length) {
        const itChosen = [...itTracks].sort((a, b) => scoreTrack(b) - scoreTrack(a))[0];
        if (itChosen && itChosen.baseUrl) {
          cues = await fetchCuesFromBaseUrl(String(itChosen.baseUrl));
        }
      }
    }

    if (!cues.length) {
      return {
        ok: false,
        videoId,
        title,
        author,
        error: "Не удалось загрузить текст субтитров с YouTube (возможно, субтитры отключены или заблокированы в вашем регионе — попробуйте с VPN)."
      };
    }

    // Группируем реплики в абзацы примерно по 25–35 секунд с таймкодом
    const blocks = [];
    let curStart = cues[0].sec;
    let curParts = [];
    for (const c of cues) {
      if (c.sec - curStart >= 30 && curParts.length > 0) {
        blocks.push(`[${fmtSec(curStart)}] ${curParts.join(" ")}`);
        curStart = c.sec;
        curParts = [c.text];
      } else {
        curParts.push(c.text);
      }
    }
    if (curParts.length) blocks.push(`[${fmtSec(curStart)}] ${curParts.join(" ")}`);

    // Если видео очень длинное — равномерно прореживаем/ограничиваем до ~22 000 символов
    let transcript = blocks.join("\n");
    const MAX_CHARS = 22000;
    if (transcript.length > MAX_CHARS) {
      const step = Math.ceil(transcript.length / MAX_CHARS);
      const sampled = blocks.filter((_, idx) => idx % step === 0 || idx === blocks.length - 1);
      transcript = sampled.join("\n").slice(0, MAX_CHARS);
    }

    return {
      ok: true,
      videoId,
      watchUrl,
      title,
      author,
      lengthSeconds,
      durationLabel: fmtSec(lengthSeconds),
      lang: chosen.languageCode || "",
      transcript,
      cuesCount: cues.length
    };
  } catch (e) {
    return {
      ok: false,
      videoId,
      error: (e && e.name === "AbortError")
        ? "Превышено время ожидания ответа от YouTube (возможно, нужен VPN)."
        : ((e && e.message) || "Не удалось получить субтитры YouTube")
    };
  }
}

// ==================== 3. ЛОКАЛЬНЫЙ RAG (ПАПКИ / PDF / DOCX / XLSX / КОД) ====================
const TEXT_EXTS = new Set([
  ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".xml", ".yaml", ".yml", ".ini", ".cfg", ".conf", ".env", ".log",
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".html", ".htm", ".css", ".scss", ".less",
  ".sql", ".sh", ".ps1", ".bat", ".cmd", ".cs", ".cpp", ".cc", ".c", ".h", ".hpp", ".java", ".kt", ".go", ".rs", ".php", ".rb", ".swift"
]);
const SKIP_DIRS = new Set([
  "node_modules", ".git", ".svn", ".hg", "dist", "build", "out", ".next", ".nuxt", "__pycache__", ".venv", "venv", "target", "bin", "obj"
]);

function readZipEntries(buf) {
  // Минимальный надёжный парсер Central Directory ZIP (без зависимостей)
  const entries = new Map();
  let eocdOffset = -1;
  const minOff = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return entries;
  const cdCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  let pos = cdOffset;
  for (let idx = 0; idx < cdCount && pos + 46 <= buf.length; idx++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const compMethod = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    const name = buf.slice(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;

    if (localOff + 30 > buf.length) continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const rawSlice = buf.slice(dataStart, dataStart + compSize);
    try {
      let dataBuf = null;
      if (compMethod === 0) dataBuf = rawSlice;
      else if (compMethod === 8) dataBuf = zlib.inflateRawSync(rawSlice);
      if (dataBuf) entries.set(name, dataBuf);
    } catch (_) {}
  }
  return entries;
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

function extractTextFromDocx(filePathOrBuf) {
  const buf = Buffer.isBuffer(filePathOrBuf) ? filePathOrBuf : fs.readFileSync(filePathOrBuf);
  const entries = readZipEntries(buf);
  const xmlBuf = entries.get("word/document.xml");
  if (!xmlBuf) return "";
  const xml = xmlBuf.toString("utf8");
  return decodeXmlEntities(
    xml
      .replace(/<\/w:p>/gi, "\n")
      .replace(/<w:tab[^>]*\/>/gi, "\t")
      .replace(/<w:br[^>]*\/>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
    true
  )
    .split("\n")
    .map((l) => l.replace(/^[ \t]+|[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractTextFromXlsx(filePathOrBuf) {
  const buf = Buffer.isBuffer(filePathOrBuf) ? filePathOrBuf : fs.readFileSync(filePathOrBuf);
  const entries = readZipEntries(buf);
  const sharedStrings = [];
  const ssBuf = entries.get("xl/sharedStrings.xml");
  if (ssBuf) {
    const ssXml = ssBuf.toString("utf8");
    const siRe = /<si[\s\S]*?<\/si>/gi;
    let m;
    while ((m = siRe.exec(ssXml)) !== null) {
      sharedStrings.push(decodeXmlEntities(m[0].replace(/<[^>]+>/g, "")));
    }
  }
  const sheetEntries = [];
  for (const [name, sBuf] of entries.entries()) {
    const sm = name.match(/^xl\/worksheets\/sheet(\d+)\.xml$/i);
    if (sm) sheetEntries.push({ num: Number(sm[1]), name, buf: sBuf });
  }
  sheetEntries.sort((a, b) => a.num - b.num);

  const sheetLines = [];
  for (const sEnt of sheetEntries) {
    const sXml = sEnt.buf.toString("utf8");
    const rowRe = /<row[^>]*>([\s\S]*?)<\/row>/gi;
    let rm;
    while ((rm = rowRe.exec(sXml)) !== null) {
      const cells = [];
      const cellRe = /<c([^>]*)>([\s\S]*?)<\/c>/gi;
      let cm;
      while ((cm = cellRe.exec(rm[1])) !== null) {
        const attrs = cm[1] || "";
        const body = cm[2] || "";
        const isShared = /t="s"/.test(attrs);
        const isInline = /t="inlineStr"/.test(attrs);
        if (isInline) {
          cells.push(decodeXmlEntities(body.replace(/<[^>]+>/g, "")));
        } else {
          const vm = body.match(/<v[^>]*>([\s\S]*?)<\/v>/i);
          const fm = body.match(/<f[^>]*>([\s\S]*?)<\/f>/i);
          if (vm && vm[1].trim() !== "") {
            const val = vm[1].trim();
            cells.push(isShared ? (sharedStrings[Number(val)] || "") : val);
          } else if (fm && fm[1].trim() !== "") {
            cells.push("=" + decodeXmlEntities(fm[1].trim()));
          }
        }
      }
      if (cells.some(Boolean)) sheetLines.push(cells.join(" | "));
    }
  }
  return sheetLines.join("\n").trim();
}

function extractTextFromPptx(filePathOrBuf) {
  const buf = Buffer.isBuffer(filePathOrBuf) ? filePathOrBuf : fs.readFileSync(filePathOrBuf);
  const entries = readZipEntries(buf);
  const slides = [];
  for (const [name, sBuf] of entries.entries()) {
    const m = name.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (m) slides.push({ num: Number(m[1]), buf: sBuf });
  }
  slides.sort((a, b) => a.num - b.num);
  const blocks = [];
  for (const sl of slides) {
    const xml = sl.buf.toString("utf8");
    const txt = decodeXmlEntities(
      xml
        .replace(/<\/a:p>/gi, "\n")
        .replace(/<a:br[^>]*\/>/gi, "\n")
        .replace(/<a:tab[^>]*\/>/gi, "\t")
        .replace(/<[^>]+>/g, ""),
      true
    )
      .split("\n")
      .map((l) => l.replace(/^[ \t]+|[ \t]+$/g, ""))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (txt) blocks.push(`--- Слайд ${sl.num} ---\n${txt}`);
  }
  return blocks.join("\n\n").trim();
}

function extractTextFromRtf(filePathOrBuf) {
  const buf = Buffer.isBuffer(filePathOrBuf) ? filePathOrBuf : fs.readFileSync(filePathOrBuf);
  const src = buf.toString("latin1");
  const cp1251 = new TextDecoder("windows-1251");
  const skipDestinations = new Set([
    "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "themedata",
    "colorschememapping", "datastore", "latentstyles", "listtable", "listoverridetable",
    "rsidtbl", "generator", "xmlnstbl", "mmathPr", "header", "footer", "headerl", "headerr",
    "headerf", "footerl", "footerr", "footerf", "fldinst"
  ]);
  const stack = [{ uc: 1, skip: false }];
  let out = "";
  let hexBytes = [];
  const flushHex = () => {
    if (!hexBytes.length) return;
    out += cp1251.decode(Uint8Array.from(hexBytes));
    hexBytes = [];
  };

  let i = 0;
  const len = src.length;
  while (i < len) {
    const ch = src[i];
    const cur = stack[stack.length - 1];
    if (ch === "{") {
      flushHex();
      stack.push({ uc: cur.uc, skip: cur.skip });
      i++;
      continue;
    }
    if (ch === "}") {
      flushHex();
      if (stack.length > 1) stack.pop();
      i++;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "\\") {
      const next = src[i + 1];
      if (next === undefined) break;
      if (next === "'" && i + 3 < len && /^[0-9a-fA-F]{2}$/.test(src.slice(i + 2, i + 4))) {
        if (!cur.skip) hexBytes.push(parseInt(src.slice(i + 2, i + 4), 16));
        i += 4;
        continue;
      }
      flushHex();
      if (next === "\\" || next === "{" || next === "}") {
        if (!cur.skip) out += next;
        i += 2;
        continue;
      }
      if (next === "~") {
        if (!cur.skip) out += " ";
        i += 2;
        continue;
      }
      if (next === "_") {
        if (!cur.skip) out += "-";
        i += 2;
        continue;
      }
      if (next === "-") {
        i += 2;
        continue;
      }
      if (next === "*") {
        cur.skip = true;
        i += 2;
        continue;
      }
      if (next === "\r" || next === "\n") {
        if (!cur.skip) out += "\n";
        i += 2;
        continue;
      }
      const ctrlMatch = src.slice(i + 1).match(/^([a-zA-Z]+)(-?\d+)? ?/);
      if (ctrlMatch) {
        const word = ctrlMatch[1];
        const param = ctrlMatch[2] !== undefined ? parseInt(ctrlMatch[2], 10) : null;
        i += 1 + ctrlMatch[0].length;
        if (word === "uc" && param !== null) {
          cur.uc = Math.max(0, param);
        } else if (skipDestinations.has(word)) {
          cur.skip = true;
        } else if (!cur.skip) {
          if (word === "u" && param !== null) {
            const code = param < 0 ? param + 65536 : param;
            out += String.fromCharCode(code);
            // Пропускаем uc символов-заменителей после \uN (обычно '?' или \'xx)
            let toSkip = cur.uc;
            while (toSkip > 0 && i < len) {
              if (src[i] === "\\" && src[i + 1] === "'" && i + 3 < len) i += 4;
              else if (src[i] === "{" || src[i] === "}") break;
              else i += 1;
              toSkip--;
            }
          } else if (word === "par" || word === "line" || word === "row") {
            out += "\n";
          } else if (word === "tab" || word === "cell") {
            out += "\t";
          } else if (word === "emdash") {
            out += "—";
          } else if (word === "endash") {
            out += "–";
          } else if (word === "lquote" || word === "rquote") {
            out += "'";
          } else if (word === "ldblquote" || word === "rdblquote") {
            out += '"';
          }
        }
        continue;
      }
      i += 2;
      continue;
    }
    flushHex();
    if (!cur.skip) out += ch;
    i++;
  }
  flushHex();
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function extractTextFromPdf(filePathOrBuf) {
  const buf = Buffer.isBuffer(filePathOrBuf) ? filePathOrBuf : fs.readFileSync(filePathOrBuf);
  const latin = buf.toString("latin1");
  const texts = [];

  const collectFromStreamText = (s) => {
    // Вытаскиваем строковые литералы PDF (...) и hex <...> рядом с Tj / TJ
    const litRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
    let m;
    while ((m = litRe.exec(s)) !== null) {
      const cleaned = m[1]
        .replace(/\\n/g, "\n").replace(/\\r/g, " ").replace(/\\t/g, " ")
        .replace(/\\\(/g, "(").replace(/\\\)/g, ")").replace(/\\\\/g, "\\");
      if (cleaned.trim()) texts.push(cleaned);
    }
    const arrRe = /\[([^\]]{1,4000})\]\s*TJ/g;
    while ((m = arrRe.exec(s)) !== null) {
      let piece = "";
      const innerRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
      let im;
      while ((im = innerRe.exec(m[1])) !== null) {
        piece += im[1].replace(/\\\(/g, "(").replace(/\\\)/g, ")").replace(/\\\\/g, "\\");
      }
      if (piece.trim()) texts.push(piece);
    }
  };

  // Проходим по всем stream...endstream и пробуем inflate
  const stRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let sm;
  let scanned = 0;
  while ((sm = stRe.exec(latin)) !== null && scanned < 250) {
    scanned++;
    const rawChunk = Buffer.from(sm[1], "latin1");
    let decoded = "";
    try {
      decoded = zlib.inflateSync(rawChunk).toString("utf8");
    } catch (_) {
      try { decoded = zlib.inflateRawSync(rawChunk).toString("utf8"); } catch (_2) { decoded = sm[1]; }
    }
    if (decoded.includes("Tj") || decoded.includes("TJ")) {
      collectFromStreamText(decoded);
    }
  }

  let out = texts.join(" ").replace(/[^\x09\x0A\x0D\x20-\x7E\u0400-\u04FF«»—–№€₽£$%.,:;!?()[\]{}"'\/\\\-+=*@#&_]+/g, " ").replace(/\s+/g, " ").trim();
  if (out.length < 30) {
    // Fallback для PDF с открытым UTF-8/ASCII текстом
    const plainMatches = buf.toString("utf8").match(/[A-Za-zА-Яа-яЁё0-9][A-Za-zА-Яа-яЁё0-9 ,.:;!?()\-]{14,}/g) || [];
    out = plainMatches.filter((x) => !/^(obj|endobj|stream|endstream|xref|trailer|FlateDecode|FontDescriptor)/i.test(x.trim())).slice(0, 400).join("\n");
  }
  return out;
}

function readDocumentText(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const stat = fs.statSync(filePath);
  if (stat.size > 15 * 1024 * 1024) return ""; // пропускаем гигантские файлы >15 МБ
  if (ext === ".docx") return extractTextFromDocx(filePath);
  if (ext === ".xlsx") return extractTextFromXlsx(filePath);
  if (ext === ".pptx") return extractTextFromPptx(filePath);
  if (ext === ".rtf") return extractTextFromRtf(filePath);
  if (ext === ".pdf") return extractTextFromPdf(filePath);
  if (TEXT_EXTS.has(ext) || stat.size < 300 * 1024) {
    const raw = fs.readFileSync(filePath);
    const decoded = decodeTextBuffer(raw, 8192);
    return decoded.ok ? decoded.text : "";
  }
  return "";
}

const ragSessions = new Map();

function tokenizeForRag(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .map((w) => (w.length > 5 ? w.slice(0, w.length - 2) : w));
}

function indexRagPaths(pathsList, existingSessionId = "") {
  const files = [];
  const collect = (p, baseDir) => {
    if (files.length >= 80) return;
    let st;
    try { st = fs.statSync(p); } catch (_) { return; }
    if (st.isDirectory()) {
      const bn = path.basename(p).toLowerCase();
      if (SKIP_DIRS.has(bn)) return;
      let ents = [];
      try { ents = fs.readdirSync(p, { withFileTypes: true }); } catch (_) { return; }
      for (const ent of ents) {
        if (files.length >= 80) break;
        collect(path.join(p, ent.name), baseDir);
      }
    } else if (st.isFile()) {
      const ext = path.extname(p).toLowerCase();
      if (TEXT_EXTS.has(ext) || ext === ".pdf" || ext === ".docx" || ext === ".xlsx" || ext === ".pptx" || ext === ".rtf") {
        files.push({ fullPath: p, relName: baseDir ? path.relative(baseDir, p) : path.basename(p) });
      }
    }
  };

  for (const rawP of (Array.isArray(pathsList) ? pathsList : [])) {
    if (!rawP || !fs.existsSync(rawP)) continue;
    let st;
    try { st = fs.statSync(rawP); } catch (_) { continue; }
    collect(rawP, st.isDirectory() ? rawP : path.dirname(rawP));
  }

  const prev = existingSessionId && ragSessions.has(existingSessionId) ? ragSessions.get(existingSessionId) : null;
  const chunks = prev ? [...prev.chunks] : [];
  const indexedFiles = prev ? [...prev.files] : [];
  const seenPaths = new Set(indexedFiles.map((f) => f.fullPath));

  let totalChars = chunks.reduce((a, c) => a + c.text.length, 0);
  const MAX_TOTAL_CHARS = 6 * 1024 * 1024;
  const CHUNK_SIZE = 950;
  const CHUNK_OVERLAP = 160;

  for (const f of files) {
    if (seenPaths.has(f.fullPath) || totalChars >= MAX_TOTAL_CHARS) continue;
    let content = "";
    try { content = readDocumentText(f.fullPath); } catch (_) { continue; }
    content = String(content || "").trim();
    if (!content) continue;
    seenPaths.add(f.fullPath);
    let fileChunks = 0;
    for (let pos = 0; pos < content.length && totalChars < MAX_TOTAL_CHARS; pos += (CHUNK_SIZE - CHUNK_OVERLAP)) {
      const slice = content.slice(pos, pos + CHUNK_SIZE).trim();
      if (slice.length < 20 && (pos > 0 || slice.length < 2)) continue;
      const tokens = tokenizeForRag(`${f.relName} ${slice}`);
      const tf = new Map();
      for (const tok of tokens) tf.set(tok, (tf.get(tok) || 0) + 1);
      chunks.push({
        file: f.relName,
        text: slice,
        len: tokens.length || 1,
        tf
      });
      totalChars += slice.length;
      fileChunks++;
      if (pos + CHUNK_SIZE >= content.length) break;
    }
    if (fileChunks > 0) {
      indexedFiles.push({ fullPath: f.fullPath, name: f.relName, chunks: fileChunks });
    }
  }

  const sessionId = existingSessionId && ragSessions.has(existingSessionId)
    ? existingSessionId
    : `rag_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  ragSessions.set(sessionId, { id: sessionId, files: indexedFiles, chunks, createdAt: Date.now() });

  // Ограничиваем память макс. 6 сессиями
  if (ragSessions.size > 6) {
    const oldest = [...ragSessions.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
    if (oldest && oldest.id !== sessionId) ragSessions.delete(oldest.id);
  }

  return {
    ok: true,
    sessionId,
    filesCount: indexedFiles.length,
    chunksCount: chunks.length,
    fileNames: indexedFiles.map((f) => f.name)
  };
}

function searchRagSession(sessionId, query, topK = 6) {
  const sess = ragSessions.get(sessionId);
  if (!sess || !sess.chunks.length) return { ok: true, results: [], contextText: "" };
  const qTokens = Array.from(new Set(tokenizeForRag(query)));
  const N = sess.chunks.length;
  const avgLen = sess.chunks.reduce((a, c) => a + c.len, 0) / Math.max(1, N);

  let scored = [];
  if (qTokens.length > 0) {
    const df = new Map();
    for (const qt of qTokens) {
      let cnt = 0;
      for (const ch of sess.chunks) if (ch.tf.has(qt)) cnt++;
      df.set(qt, cnt);
    }
    for (const ch of sess.chunks) {
      let score = 0;
      for (const qt of qTokens) {
        const f = ch.tf.get(qt) || 0;
        if (!f) continue;
        const idf = Math.log(1 + (N - (df.get(qt) || 0) + 0.5) / ((df.get(qt) || 0) + 0.5));
        score += idf * ((f * 2.2) / (f + 1.2 * (1 - 0.75 + 0.75 * (ch.len / Math.max(1, avgLen)))));
      }
      if (score > 0) scored.push({ ch, score });
    }
    scored.sort((a, b) => b.score - a.score);
  }

  // Если запрос общий («о чём эти документы?», «сделай конспект») — берём первые фрагменты разных файлов
  let picked = scored.slice(0, topK).map((x) => x.ch);
  if (picked.length < Math.min(3, sess.chunks.length)) {
    const seen = new Set(picked);
    for (const ch of sess.chunks) {
      if (picked.length >= topK) break;
      if (!seen.has(ch)) { picked.push(ch); seen.add(ch); }
    }
  }

  const contextText = picked
    .map((ch, i) => `--- Фрагмент #${i + 1} [Файл: ${ch.file}] ---\n${ch.text}`)
    .join("\n\n");

  return {
    ok: true,
    results: picked.map((ch) => ({ file: ch.file, text: ch.text })),
    filesCount: sess.files.length,
    contextText
  };
}

function clearRagSession(sessionId) {
  if (sessionId) ragSessions.delete(sessionId);
  return { ok: true };
}

module.exports = {
  convertKeyboardLayout,
  looksLikeWrongLayout,
  extractYoutubeVideoId,
  fetchYoutubeTranscript,
  decodeTextBuffer,
  extractTextFromDocx,
  extractTextFromXlsx,
  extractTextFromPptx,
  extractTextFromRtf,
  extractTextFromPdf,
  readDocumentText,
  indexRagPaths,
  searchRagSession,
  clearRagSession
};
