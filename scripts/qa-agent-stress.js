#!/usr/bin/env node
/**
 * Vektor AI — Comprehensive QA Stress Test Suite (42 automated checks)
 * NOT packaged in production app.asar or vektor-hotfix.zip.
 * Run: node scripts/qa-agent-stress.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");
const vm = require("vm");
const Module = require("module");
const { execFileSync } = require("child_process");

const REPO_ROOT = path.resolve(__dirname, "..");
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "vektor-qa-stress-"));
const MOCK_USER_DATA = path.join(TMP_ROOT, "_mock_userdata");
const WORKSPACE = path.join(TMP_ROOT, "Тестовая папка 1");
fs.mkdirSync(MOCK_USER_DATA, { recursive: true });
fs.mkdirSync(WORKSPACE, { recursive: true });

// ---------------------------------------------------------------------------
// 1. Load REAL main.js in-memory with a clean isolated Electron mock
// ---------------------------------------------------------------------------
function loadMainHarness() {
  const mockElectron = {
    app: {
      isPackaged: false,
      getVersion: () => "5.3.0",
      getPath: (name) => {
        if (name === "userData") return MOCK_USER_DATA;
        if (name === "desktop") return path.join(os.homedir(), "Desktop");
        if (name === "documents") return path.join(os.homedir(), "Documents");
        if (name === "downloads") return path.join(os.homedir(), "Downloads");
        if (name === "pictures") return path.join(os.homedir(), "Pictures");
        if (name === "music") return path.join(os.homedir(), "Music");
        if (name === "videos") return path.join(os.homedir(), "Videos");
        if (name === "temp") return os.tmpdir();
        if (name === "home") return os.homedir();
        return MOCK_USER_DATA;
      },
      requestSingleInstanceLock: () => true,
      whenReady: () => new Promise(() => {}),
      on: () => {},
      once: () => {},
      quit: () => {},
      exit: () => {},
      relaunch: () => {},
      disableHardwareAcceleration: () => {},
      setAppUserModelId: () => {},
      setLoginItemSettings: () => {},
      getLoginItemSettings: () => ({ openAtLogin: false }),
      commandLine: { appendSwitch: () => {} }
    },
    BrowserWindow: Object.assign(function MockBW() {}, {
      getAllWindows: () => [],
      fromWebContents: () => null
    }),
    Tray: function MockTray() {},
    Menu: { buildFromTemplate: () => ({ popup: () => {} }), setApplicationMenu: () => {} },
    globalShortcut: { register: () => true, unregister: () => {}, unregisterAll: () => {} },
    ipcMain: { handle: () => {}, on: () => {}, removeHandler: () => {} },
    screen: {
      getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }),
      getAllDisplays: () => [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }],
      getCursorScreenPoint: () => ({ x: 500, y: 500 }),
      getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 })
    },
    desktopCapturer: { getSources: async () => [] },
    clipboard: { readText: () => "", writeText: () => {}, readImage: () => ({ isEmpty: () => true }), availableFormats: () => [] },
    shell: {
      trashItem: async (p) => { fs.rmSync(p, { recursive: true, force: true }); },
      openPath: async () => "",
      openExternal: async () => {},
      showItemInFolder: () => {}
    },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createFromDataURL: () => ({ isEmpty: () => true }), createEmpty: () => ({ isEmpty: () => true }) },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }), showMessageBox: async () => ({ response: 0 }) },
    Notification: Object.assign(function MockNotif() { this.show = () => {}; }, { isSupported: () => false }),
    session: { defaultSession: { setPermissionRequestHandler: () => {} } },
    net: { request: () => {} },
    powerMonitor: { on: () => {} }
  };

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return mockElectron;
    return origLoad.apply(this, arguments);
  };
  try {
    const mainPath = path.join(REPO_ROOT, "main.js");
    const src = fs.readFileSync(mainPath, "utf8") + `\n;module.exports = {
      executePcAgentAction,
      decodeTextBuffer,
      encodeTextBufferWithMeta,
      buildXlsxBufferFromText,
      buildPptxBufferFromMarkdown,
      parsePresentationInput,
      normalizeExcelFormula,
      resolvePcAgentPath,
      isProtectedSystemPath,
      isProtectedUserRootPath,
      getModelCapabilities,
      getAppConfig: () => appConfig,
      patchAppConfig: (p) => Object.assign(appConfig, p)
    };\n`;
    const m = new Module(mainPath, module);
    m.filename = mainPath;
    m.paths = Module._nodeModulePaths(REPO_ROOT);
    m._compile(src, mainPath);
    return m.exports;
  } finally {
    Module._load = origLoad;
  }
}

// ---------------------------------------------------------------------------
// 2. Helpers: strict assertions & .NET ZIP+XML validator
// ---------------------------------------------------------------------------
function assert(cond, msg) {
  if (!cond) throw new Error(msg || "Assertion failed");
}

function validateOoxmlWithDotNet(zipFilePath) {
  const psScript = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $OutputEncoding = [System.Text.Encoding]::UTF8
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($env:QA_ZIP_PATH)
    $entries = @{}
    try {
      foreach ($e in $zip.Entries) {
        $sr = New-Object System.IO.StreamReader($e.Open(), [System.Text.Encoding]::UTF8)
        $txt = $sr.ReadToEnd()
        $sr.Close()
        if ($e.FullName -match '\\.(xml|rels)$') {
          $xd = New-Object System.Xml.XmlDocument
          $xd.LoadXml($txt)
        }
        $entries[$e.FullName] = $txt
      }
    } finally {
      $zip.Dispose()
    }
    $entries | ConvertTo-Json -Compress -Depth 4
  `;
  const out = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript],
    {
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, QA_ZIP_PATH: zipFilePath }
    }
  );
  return JSON.parse(out.trim());
}

// Simple Windows-1251 encoder for test fixtures (ASCII + Cyrillic А-я + Ё/ё + №)
function encodeWin1251(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c >= 0x0410 && c <= 0x044F) bytes.push(c - 0x0410 + 0xC0);
    else if (c === 0x0401) bytes.push(0xA8); // Ё
    else if (c === 0x0451) bytes.push(0xB8); // ё
    else if (c === 0x2116) bytes.push(0xB9); // №
    else bytes.push(0x3F);
  }
  return Buffer.from(bytes);
}

// Extract card.html validateNativeToolAction for testing
function extractCardToolValidator() {
  const card = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
  const extractBlock = (startMarker) => {
    const start = card.indexOf(startMarker);
    assert(start >= 0, `Could not locate ${startMarker} in ui/card.html`);
    let i = card.indexOf("{", start);
    let depth = 0, inStr = "", esc = false;
    for (; i < card.length; i++) {
      const ch = card[i];
      if (esc) { esc = false; continue; }
      if (inStr) {
        if (ch === "\\") esc = true;
        else if (ch === inStr) inStr = "";
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") { inStr = ch; continue; }
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return card.slice(start, i + 1);
      }
    }
    throw new Error(`Unbalanced braces for ${startMarker}`);
  };
  const b1 = extractBlock("const NATIVE_TOOL_REQUIRED_FIELDS");
  const b2 = extractBlock("function validateNativeToolAction(act)");
  const ctx = {};
  vm.runInNewContext(`${b1};\n${b2}\nthis.validate = validateNativeToolAction;`, ctx);
  return ctx.validate;
}

// ---------------------------------------------------------------------------
// 3. Test Runner
// ---------------------------------------------------------------------------
const results = [];
async function test(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  [PASS] ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - t0, err: err && err.message ? err.message : String(err) });
    console.error(`  [FAIL] ${name}: ${err && err.message ? err.message : err}`);
  }
}

async function main() {
  console.log("=== Vektor AI QA Stress Suite ===");
  console.log("Loading real main.js harness...");
  const M = loadMainHarness();
  const toolsSchema = require(path.join(REPO_ROOT, "helpers", "agent", "tools-schema.js"));
  const modelAdapter = require(path.join(REPO_ROOT, "helpers", "agent", "model-adapter.js"));
  const agentContext = require(path.join(REPO_ROOT, "helpers", "agent", "context.js"));
  const agentPrompts = require(path.join(REPO_ROOT, "helpers", "agent", "prompts.js"));
  const v42 = require(path.join(REPO_ROOT, "helpers", "v42-tools.js"));
  const cardValidate = extractCardToolValidator();

  // Helper to run action inside test workspace in turbo mode unless overridden
  M.patchAppConfig({ agentPermissionMode: "turbo", autoOpenCreatedFiles: false });
  const exec = (act) => M.executePcAgentAction({ _workspaceDir: WORKSPACE, confirmed: true, ...act });

  // ==================== A. ENCODINGS & FILE I/O ====================
  console.log("\n--- A. Encodings & File I/O ---");

  await test("01. UTF-8 read/write with Cyrillic & spaces in path", async () => {
    const rel = "привет мир.txt";
    const wr = await exec({ type: "write_file", path: rel, content: "Первая строка\nВторая строка: Ёж и №5" });
    assert(wr.ok, wr.error);
    const rd = await exec({ type: "read_file", path: rel });
    assert(rd.ok && rd.content.includes("Вторая строка: Ёж и №5"), "UTF-8 read mismatch: " + rd.content);
  });

  await test("02. UTF-8 BOM read/edit preserves BOM & Cyrillic", async () => {
    const p = path.join(WORKSPACE, "utf8_bom.txt");
    fs.writeFileSync(p, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from("Заголовок: Альфа\r\nЗначение: 100", "utf8")]));
    const rd = await exec({ type: "read_file", path: p });
    assert(rd.ok && rd.content.includes("Заголовок: Альфа"), "UTF-8 BOM read failed");
    const ed = await exec({ type: "edit_file", path: p, target: "Значение: 100", replacement: "Значение: 250" });
    assert(ed.ok, ed.error);
    const raw = fs.readFileSync(p);
    assert(raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF, "UTF-8 BOM lost after edit_file");
    assert(raw.slice(3).toString("utf8").includes("Значение: 250"), "Edit content missing");
  });

  await test("03. UTF-16 LE BOM read_file, grep_search, edit_file & append_file", async () => {
    const p = path.join(WORKSPACE, "шаблон utf16le.txt");
    const txt = "Договор №42\r\nФирма: ООО Вектор\r\nДата: 26.12.2026";
    fs.writeFileSync(p, Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(txt, "utf16le")]));
    const rd = await exec({ type: "read_file", path: p });
    assert(rd.ok && rd.content.includes("Фирма: ООО Вектор"), "UTF-16 LE falsely rejected or misread: " + JSON.stringify(rd));
    const gr = await exec({ type: "grep_search", path: WORKSPACE, query: "ООО Вектор" });
    assert(gr.ok && Array.isArray(gr.matches) && gr.matches.some((m) => m.file.includes("utf16le")), "grep_search missed UTF-16 LE");
    const ed = await exec({ type: "edit_file", path: p, target: "ООО Вектор", replacement: "ООО Горизонт" });
    assert(ed.ok, ed.error);
    const raw1 = fs.readFileSync(p);
    assert(raw1[0] === 0xFF && raw1[1] === 0xFE, "UTF-16 LE BOM lost on edit_file");
    const ap = await exec({ type: "append_file", path: p, content: "\r\nПодпись: Иванов" });
    assert(ap.ok, ap.error);
    const raw2 = fs.readFileSync(p);
    assert(raw2[0] === 0xFF && raw2[1] === 0xFE, "UTF-16 LE BOM lost on append_file");
    const dec = M.decodeTextBuffer(raw2);
    assert(dec.ok && dec.text.includes("ООО Горизонт") && dec.text.includes("Подпись: Иванов"), "UTF-16 LE roundtrip broken");
  });

  await test("04. UTF-16 BE BOM read_file & edit_file preserve BE BOM", async () => {
    const p = path.join(WORKSPACE, "utf16be.txt");
    const le = Buffer.from("Привет BE мир\nСтрока 2", "utf16le");
    const be = Buffer.alloc(le.length);
    for (let i = 0; i < le.length - 1; i += 2) { be[i] = le[i + 1]; be[i + 1] = le[i]; }
    fs.writeFileSync(p, Buffer.concat([Buffer.from([0xFE, 0xFF]), be]));
    const rd = await exec({ type: "read_file", path: p });
    assert(rd.ok && rd.content.includes("Привет BE мир"), "UTF-16 BE read failed: " + rd.error);
    const ed = await exec({ type: "edit_file", path: p, target: "Строка 2", replacement: "Строка два" });
    assert(ed.ok, ed.error);
    const raw = fs.readFileSync(p);
    assert(raw[0] === 0xFE && raw[1] === 0xFF, "UTF-16 BE BOM lost");
    const dec = M.decodeTextBuffer(raw);
    assert(dec.ok && dec.text.includes("Строка два"), "UTF-16 BE edited text wrong");
  });

  await test("05. Windows-1251 (CP1251) read_file & grep_search with zero mojibake", async () => {
    const p = path.join(WORKSPACE, "старый cp1251.txt");
    const sample = "Отчёт бухгалтерии №7\r\nИтоговая сумма: 15000 руб.\r\nЁлка зелёная";
    fs.writeFileSync(p, encodeWin1251(sample));
    const rd = await exec({ type: "read_file", path: p });
    assert(rd.ok && !rd.content.includes("\uFFFD") && rd.content.includes("Отчёт бухгалтерии") && rd.content.includes("Ёлка"), "CP1251 read mojibake: " + rd.content);
    const gr = await exec({ type: "grep_search", path: WORKSPACE, query: "Отчёт бухгалтерии" });
    assert(gr.ok && gr.matches.some((m) => m.file.includes("cp1251")), "grep_search missed CP1251");
    const v42Rd = v42.readDocumentText(p);
    assert(typeof v42Rd === "string" && v42Rd.includes("Отчёт бухгалтерии") && !v42Rd.includes("\uFFFD"), "v42 readDocumentText failed CP1251: " + v42Rd);
  });

  await test("06. Binary file with NUL bytes rejected by read_file & edit_file", async () => {
    const p = path.join(WORKSPACE, "blob.bin");
    fs.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x00, 0x00, 0x01, 0x02]));
    const rd = await exec({ type: "read_file", path: p });
    assert(!rd.ok, "Binary file should fail read_file");
    const ed = await exec({ type: "edit_file", path: p, target: "PNG", replacement: "JPG" });
    assert(!ed.ok, "Binary file should fail edit_file");
  });

  await test("07. PowerShell .ps1 with Cyrillic gets automatic UTF-8 BOM on write & edit", async () => {
    const p = path.join(WORKSPACE, "привет.ps1");
    const wr = await exec({ type: "write_file", path: p, content: 'Write-Output "Привет, мир!"\n' });
    assert(wr.ok, wr.error);
    const b1 = fs.readFileSync(p);
    assert(b1[0] === 0xEF && b1[1] === 0xBB && b1[2] === 0xBF, ".ps1 missing UTF-8 BOM after write_file");
    const ed = await exec({ type: "edit_file", path: p, target: "Привет, мир!", replacement: "Тест ОК!" });
    assert(ed.ok, ed.error);
    const b2 = fs.readFileSync(p);
    assert(b2[0] === 0xEF && b2[1] === 0xBB && b2[2] === 0xBF, ".ps1 lost UTF-8 BOM after edit_file");
  });

  await test("08. edit_file preserves CRLF/LF and applies atomic multi edits[]", async () => {
    const p = path.join(WORKSPACE, "crlf_multi.js");
    fs.writeFileSync(p, "const a = 1;\r\nconst b = 2;\r\nconst c = 3;\r\n", "utf8");
    const ed = await exec({
      type: "edit_file",
      path: p,
      edits: [
        { target: "const a = 1;", replacement: "const a = 10;" },
        { target: "const c = 3;", replacement: "const c = 30;" }
      ]
    });
    assert(ed.ok, ed.error);
    const out = fs.readFileSync(p, "utf8");
    assert(out === "const a = 10;\r\nconst b = 2;\r\nconst c = 30;\r\n", "CRLF or multi-edit mismatch: " + JSON.stringify(out));
  });

  await test("09. edit_file rejects overlapping edits[] atomically without mutating file", async () => {
    const p = path.join(WORKSPACE, "overlap.txt");
    const orig = "alpha beta gamma";
    fs.writeFileSync(p, orig, "utf8");
    const ed = await exec({
      type: "edit_file",
      path: p,
      edits: [
        { target: "alpha beta", replacement: "X" },
        { target: "beta gamma", replacement: "Y" }
      ]
    });
    assert(!ed.ok, "Overlapping edits must be rejected");
    assert(fs.readFileSync(p, "utf8") === orig, "File mutated despite rejected overlapping edits");
  });

  await test("10. edit_file rejects undefined replacement across schema/main/card, allows empty ''", async () => {
    const p = path.join(WORKSPACE, "del_line.txt");
    fs.writeFileSync(p, "keep\nremove_me\nend\n", "utf8");
    const vSchema1 = toolsSchema.validateToolCallArgs("edit_file", { path: p, target: "remove_me" });
    assert(!vSchema1.ok, "tools-schema must reject missing replacement");
    const vSchema2 = toolsSchema.validateToolCallArgs("edit_file", { path: p, edits: [{ target: "remove_me" }] });
    assert(!vSchema2.ok, "tools-schema must reject edits[] item missing replacement");
    const vCard1 = cardValidate({ type: "edit_file", path: p, target: "remove_me" });
    assert(!vCard1.ok, "card.html validator must reject missing replacement");
    const vCard2 = cardValidate({ type: "edit_file", path: p, edits: [{ target: "remove_me" }] });
    assert(!vCard2.ok, "card.html validator must reject edits[] item missing replacement");
    const vCardOk = cardValidate({ type: "edit_file", path: p, target: "remove_me\n", replacement: "" });
    assert(vCardOk.ok, "card.html validator must allow empty string replacement");
    const edBad = await exec({ type: "edit_file", path: p, target: "remove_me" });
    assert(!edBad.ok, "main.js must reject missing replacement");
    const edOk = await exec({ type: "edit_file", path: p, target: "remove_me\n", replacement: "" });
    assert(edOk.ok, "main.js must allow empty string replacement: " + edOk.error);
    assert(fs.readFileSync(p, "utf8") === "keep\nend\n", "Empty string replacement result mismatch");
  });

  // ==================== B. OFFICE DOCUMENTS & OOXML ====================
  console.log("\n--- B. Office Documents (.docx, .xlsx, .pptx, .rtf) ---");

  await test("11. GOST .docx compiler: XML validity, TNR 14pt, alignment, bold __, underline _____, round-trip", async () => {
    const p = path.join(WORKSPACE, "Заявление ГОСТ.docx");
    const content = [
      "[right]Директору ООО «Вектор»",
      "[right]Петрову И.И.",
      "[right]от Иванова А.С.",
      "",
      "[center]ЗАЯВЛЕНИЕ",
      "",
      "[justify]Прошу предоставить __ежегодный оплачиваемый отпуск__ с 01.07.2026 на 14 дней.",
      "",
      "[sign]26.12.2026 | _________ / Иванов А.С. /"
    ].join("\n");
    const wr = await exec({ type: "write_file", path: p, content });
    assert(wr.ok, wr.error);
    const entries = validateOoxmlWithDotNet(p);
    const docXml = entries["word/document.xml"] || "";
    const stylesXml = entries["word/styles.xml"] || "";
    assert(docXml.includes("Times New Roman") || stylesXml.includes("Times New Roman"), "GOST font Times New Roman missing");
    assert(stylesXml.includes('w:val="28"') || docXml.includes('w:val="28"'), "GOST 14pt (28 half-pt) missing");
    assert(docXml.includes('w:val="right"') && docXml.includes('w:val="center"') && docXml.includes('w:val="both"'), "GOST alignments missing");
    assert(docXml.includes("<w:b/>") && docXml.includes("ежегодный оплачиваемый отпуск"), "__bold__ not rendered");
    assert(docXml.includes("_________"), "Signature underscores lost or broken");
    assert(!docXml.includes("<w:pBdr>"), "Unexpected paragraph border on signature underscores");
    const rd = await exec({ type: "read_file", path: p });
    assert(rd.ok && rd.content.includes("ЗАЯВЛЕНИЕ") && rd.content.includes("ежегодный оплачиваемый отпуск"), "docx read_file roundtrip failed");
  });

  await test("12. Normal (non-GOST) .docx uses Calibri 11pt & valid XML", async () => {
    const p = path.join(WORKSPACE, "Обычная заметка.docx");
    const wr = await exec({ type: "write_file", path: p, content: "# Заметки по проекту\n\n- Пункт первый\n- Пункт второй\n" });
    assert(wr.ok, wr.error);
    const entries = validateOoxmlWithDotNet(p);
    const stylesXml = entries["word/styles.xml"] || "";
    assert(stylesXml.includes("Calibri") && stylesXml.includes('w:val="22"'), "Normal docx should use Calibri 11pt");
    const rd = await exec({ type: "read_file", path: p });
    assert(rd.ok && rd.content.includes("Заметки по проекту") && rd.content.includes("Пункт второй"), "Normal docx read_file failed");
  });

  await test("13. Corrupt 152B .docx (truncated PK rejected; plain text renamed .docx warns text-fallback)", async () => {
    const p1 = path.join(WORKSPACE, "broken_text.docx");
    fs.writeFileSync(p1, "A".repeat(152), "utf8");
    const r1 = await exec({ type: "read_file", path: p1 });
    assert(r1.ok && /text-fallback|не является валидным/i.test((r1.hint || "") + (r1.format || "") + (r1.summaryText || "")), "Non-PK text .docx should warn text-fallback: " + JSON.stringify(r1));

    const p2 = path.join(WORKSPACE, "broken_pk.docx");
    fs.writeFileSync(p2, Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(148, 0x41)]));
    const r2 = await exec({ type: "read_file", path: p2 });
    assert(!r2.ok, "Truncated PK corrupt .docx must fail read_file");
  });

  await test("14. .xlsx formulas (>=, <=, =Да, RU decimal commas, EN commas) & percentages (numFmtId=10) + XML check", async () => {
    // Direct unit check on normalizeExcelFormula (strips leading '=' for OOXML <f>)
    assert(M.normalizeExcelFormula("=ЕСЛИ(A2>=1,5; B2*1,2; 0)") === "IF(A2>=1.5, B2*1.2, 0)", "RU decimal comma formula wrong: " + M.normalizeExcelFormula("=ЕСЛИ(A2>=1,5; B2*1,2; 0)"));
    assert(M.normalizeExcelFormula("=IF(A2>1,2,3)") === "IF(A2>1,2,3)", "EN comma args broken: " + M.normalizeExcelFormula("=IF(A2>1,2,3)"));
    assert(M.normalizeExcelFormula('=СУММЕСЛИ(A2:A5;"=Да";B2:B5)') === 'SUMIF(A2:A5,"=Да",B2:B5)', "SUMIF =Да broken");

    const p = path.join(WORKSPACE, "Бюджет 2026.xlsx");
    const tsv = [
      "Категория\tСумма\tСкидка\tСтатус\tПроверка\tРусФормула\tИтогоОк",
      'Ок\t100\t15%\tДа\t=IF(B2>=100,"Да","Нет")\t=ЕСЛИ(B2>=1,5; B2*1,2; 0)\t=SUMIF(A2:A3,"=Ок",B2:B3)',
      'Нет\t50\t12,5%\tНет\t=IF(B3>=100,"Да","Нет")\t=IF(B3>1,2,3)\t=SUM(B2:B3)'
    ].join("\n");
    const wr = await exec({ type: "write_file", path: p, content: tsv });
    assert(wr.ok, wr.error);
    const entries = validateOoxmlWithDotNet(p);
    const sheetXml = entries["xl/worksheets/sheet1.xml"] || "";
    const stylesXml = entries["xl/styles.xml"] || "";
    assert(stylesXml.includes('numFmtId="10"'), "Percentage style numFmtId=10 missing in xl/styles.xml");
    assert(sheetXml.includes('<v>0.15</v>') && sheetXml.includes('<v>0.125</v>'), "Percent cells not stored as numeric 0.15 / 0.125");
    assert(sheetXml.includes('<f>IF(B2&gt;=100,&quot;Да&quot;,&quot;Нет&quot;)</f>'), ">= formula dropped or quotes lost! XML: " + sheetXml);
    assert(sheetXml.includes('<f>IF(B2&gt;=1.5, B2*1.2, 0)</f>'), "Russian decimal comma formula missing in <f>");
    assert(sheetXml.includes('<f>SUMIF(A2:A3,&quot;=Ок&quot;,B2:B3)</f>'), 'SUMIF "=Ок" dropped or quotes lost!');
    assert(sheetXml.includes('<f>IF(B3&gt;1,2,3)</f>'), "English IF(B3>1,2,3) mangled!");
    assert(sheetXml.includes('<f>SUM(B2:B3)</f>'), "SUM formula missing");
    const rd = await exec({ type: "read_file", path: p });
    assert(rd.ok && rd.content.includes("Категория") && rd.content.includes("100") && rd.content.includes("=SUM(B2:B3)") && rd.content.includes('=IF(B2>=100,"Да","Нет")'), "xlsx read_file failed or dropped formulas: " + rd.content);
  });

  await test("15. .pptx JSON table preserved + 14-column table strictly positive gridCol w + XML check", async () => {
    const p = path.join(WORKSPACE, "Отчёт.pptx");
    const cols14 = Array.from({ length: 14 }, (_, i) => `К${i + 1}`);
    const row14 = Array.from({ length: 14 }, (_, i) => String((i + 1) * 10));
    const jsonSpec = JSON.stringify({
      title: "Квартальный отчёт",
      subtitle: "Сводные таблицы",
      slides: [
        {
          title: "Широкая таблица (14 колонок)",
          bullets: ["Тезис 1"],
          table: [cols14, row14]
        }
      ]
    });
    const wr = await exec({ type: "write_file", path: p, content: jsonSpec });
    assert(wr.ok, wr.error);
    const entries = validateOoxmlWithDotNet(p);
    const slide2 = entries["ppt/slides/slide2.xml"] || "";
    assert(slide2.includes("<a:tbl>"), "JSON slide table was dropped!");
    const widths = [...slide2.matchAll(/<a:gridCol w="(-?\d+)"\/>/g)].map((m) => Number(m[1]));
    assert(widths.length === 14, `Expected 14 gridCol elements, got ${widths.length}`);
    assert(widths.every((w) => w > 0), `Found non-positive gridCol width: ${widths.join(",")}`);
    const rd = await exec({ type: "read_file", path: p });
    assert(rd.ok && rd.content.includes("Квартальный отчёт") && rd.content.includes("Широкая таблица"), "pptx read_file failed");
  });

  await test("16. .rtf Cyrillic write & read_file round-trip without mojibake", async () => {
    const p = path.join(WORKSPACE, "Письмо.rtf");
    const wr = await exec({ type: "write_file", path: p, content: "[center]УВЕДОМЛЕНИЕ\n\n[justify]Уважаемый коллега, проверка кодировки Ёж №12 прошла успешно." });
    assert(wr.ok, wr.error);
    const rd = await exec({ type: "read_file", path: p });
    assert(rd.ok && rd.content.includes("УВЕДОМЛЕНИЕ") && rd.content.includes("Уважаемый коллега"), "RTF roundtrip failed: " + rd.content);
  });

  // ==================== C. FILE MGMT, SAFETY, TERMINAL, SANDBOX, WEB ====================
  console.log("\n--- C. File Management, Safety, Terminal, Sandbox & Web ---");

  await test("17. rename_move: file->existing dir auto-expands, dir move, self-move no-op", async () => {
    const f1 = path.join(WORKSPACE, "move_src.txt");
    const d1 = path.join(WORKSPACE, "ArchiveDir");
    fs.writeFileSync(f1, "payload-123", "utf8");
    fs.mkdirSync(d1, { recursive: true });

    // Move onto itself -> clean no-op, file still intact
    const rSelf = await exec({ type: "rename_move", from: f1, to: f1 });
    assert(rSelf.ok && fs.existsSync(f1) && fs.readFileSync(f1, "utf8") === "payload-123", "Self-move failed or lost file");

    // Move file into existing directory -> ArchiveDir/move_src.txt
    const rDir = await exec({ type: "rename_move", from: f1, to: d1 });
    const expected = path.join(d1, "move_src.txt");
    assert(rDir.ok && fs.existsSync(expected) && !fs.existsSync(f1), "File->dir rename_move failed: " + JSON.stringify(rDir));

    // Move directory to new path
    const d2 = path.join(WORKSPACE, "ArchiveDirRenamed");
    const rDirMove = await exec({ type: "rename_move", from: d1, to: d2 });
    assert(rDirMove.ok && fs.existsSync(path.join(d2, "move_src.txt")), "Directory rename_move failed");
  });

  await test("18. Protected user roots & system dirs blocked in delete_to_trash & rename_move EVEN IN TURBO", async () => {
    M.patchAppConfig({ agentPermissionMode: "turbo" });
    const protectedTargets = [
      os.homedir(),
      path.join(os.homedir(), "Desktop"),
      path.join(os.homedir(), "Documents"),
      path.join(os.homedir(), "Downloads"),
      "C:\\Windows"
    ];
    for (const target of protectedTargets) {
      const rDel = await exec({ type: "delete_to_trash", path: target, confirmed: true });
      assert(!rDel.ok, `delete_to_trash MUST block protected root: ${target}`);
      const rMov = await exec({ type: "rename_move", from: target, to: path.join(WORKSPACE, "stolen"), confirmed: true });
      assert(!rMov.ok, `rename_move MUST block protected root: ${target}`);
    }
    // Also verify run_command blocks bulk wiping Desktop/Documents/C:\Windows even in Turbo!
    const badCmds = [
      'Get-ChildItem "$env:USERPROFILE\\Desktop" | ForEach-Object { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($_.FullName,"OnlyErrorDialogs","SendToRecycleBin") }',
      'Remove-Item "$env:USERPROFILE\\Desktop\\*" -Recurse -Force',
      'Remove-Item "C:\\Windows\\System32" -Recurse -Force',
      'rd /s /q "%USERPROFILE%\\Documents"'
    ];
    for (const bc of badCmds) {
      const rCmd = await exec({ type: "run_command", command: bc, confirmed: true });
      assert(!rCmd.ok && /запрещ/i.test(rCmd.error || ""), `run_command MUST block destructive bulk wipe: ${bc}`);
    }
    // Verify safe read-only listing of Desktop is still allowed
    const rSafe = await exec({ type: "run_command", command: 'Get-ChildItem "$env:USERPROFILE\\Desktop" | Select-Object -First 1 Name', confirmed: true });
    assert(rSafe.ok, "Safe read-only Get-ChildItem on Desktop was falsely blocked: " + JSON.stringify(rSafe));
  });

  await test("19. list_dir rejects file with hint; sorts dirs first & truncates 108 entries to 80", async () => {
    const f = path.join(WORKSPACE, "привет мир.txt");
    const rFile = await exec({ type: "list_dir", path: f });
    assert(!rFile.ok && /read_file/i.test(rFile.error || ""), "list_dir on file should mention read_file: " + JSON.stringify(rFile));

    const bigDir = path.join(WORKSPACE, "BigListDir");
    fs.mkdirSync(bigDir, { recursive: true });
    for (let i = 1; i <= 105; i++) fs.writeFileSync(path.join(bigDir, `file_${String(i).padStart(3, "0")}.txt`), "x");
    fs.mkdirSync(path.join(bigDir, "Я_папка_последняя"), { recursive: true });
    fs.mkdirSync(path.join(bigDir, "А_папка_первая"), { recursive: true });
    const rDir = await exec({ type: "list_dir", path: bigDir });
    assert(rDir.ok && rDir.truncated === true && rDir.count === 107 && Array.isArray(rDir.items) && rDir.items.length === 80, "list_dir truncation failed: " + JSON.stringify({ count: rDir.count, len: rDir.items && rDir.items.length, trunc: rDir.truncated }));
    assert(rDir.items[0].isDir && rDir.items[0].name === "А_папка_первая", "Dirs not sorted first: " + JSON.stringify(rDir.items[0]));
    assert(rDir.items[1].isDir && rDir.items[1].name === "Я_папка_последняя", "Second dir not sorted before files");
    assert(/80 из 107/.test(rDir.summaryText || ""), "Summary missing '80 из 107': " + rDir.summaryText);
  });

  await test("20. resolvePcAgentPath handles Pictures/Music/Videos/Temp/Home & workspaceDir", async () => {
    const h = os.homedir();
    assert(M.resolvePcAgentPath("Pictures/a.png") === path.join(h, "Pictures", "a.png"), "Pictures alias failed");
    assert(M.resolvePcAgentPath("Изображения/a.png") === path.join(h, "Pictures", "a.png"), "Изображения alias failed");
    assert(M.resolvePcAgentPath("Музыка/t.mp3") === path.join(h, "Music", "t.mp3"), "Музыка alias failed");
    assert(M.resolvePcAgentPath("Видео/v.mp4") === path.join(h, "Videos", "v.mp4"), "Видео alias failed");
    assert(M.resolvePcAgentPath("Temp/x.tmp") === path.join(os.tmpdir(), "x.tmp"), "Temp alias failed");
    assert(M.resolvePcAgentPath("Home/k.txt") === path.join(h, "k.txt"), "Home alias failed");
    assert(M.resolvePcAgentPath("sub/f.txt", WORKSPACE) === path.join(WORKSPACE, "sub", "f.txt"), "workspaceDir relative failed");
  });

  await test("21. find_files & grep_search skip node_modules/.git and match Cyrillic", async () => {
    const nm = path.join(WORKSPACE, "node_modules", "pkg");
    fs.mkdirSync(nm, { recursive: true });
    fs.writeFileSync(path.join(nm, "needle_ignored.js"), "NEEDLE_TOKEN_999");
    const okF = path.join(WORKSPACE, "нужный файл.js");
    fs.writeFileSync(okF, "const x = 'NEEDLE_TOKEN_999';\n", "utf8");

    const ff = await exec({ type: "find_files", path: WORKSPACE, pattern: "*нужный*" });
    const ffNames = (ff.files || []).map((x) => (typeof x === "string" ? x : (x.relPath || x.path || "")));
    assert(ff.ok && ffNames.some((x) => x.includes("нужный файл.js")), "find_files missed Cyrillic file: " + JSON.stringify(ff));
    const ffSkip = await exec({ type: "find_files", path: WORKSPACE, pattern: "*needle_ignored*" });
    assert(ffSkip.ok && (ffSkip.files || []).length === 0, "find_files failed to skip node_modules");
    const gs = await exec({ type: "grep_search", path: WORKSPACE, query: "NEEDLE_TOKEN_999" });
    assert(gs.ok && gs.matches.length === 1 && gs.matches[0].file.includes("нужный файл.js"), "grep_search failed to skip node_modules or find match");
  });

  await test("22. verify_code handles valid ESM .js & catches broken ESM .js", async () => {
    const okJs = path.join(WORKSPACE, "mod_ok.mjs");
    const badJs = path.join(WORKSPACE, "mod_bad.mjs");
    fs.writeFileSync(okJs, "export const sum = (a, b) => a + b;\nexport default sum;\n", "utf8");
    fs.writeFileSync(badJs, "export const broken = (a, b => { return a + ; }\n", "utf8");
    const r1 = await exec({ type: "verify_code", path: okJs });
    assert(r1.ok, "Valid ESM .mjs failed verify_code: " + JSON.stringify(r1));
    const r2 = await exec({ type: "verify_code", path: badJs });
    assert(!r2.ok, "Broken ESM .mjs should fail verify_code");
  });

  await test("23. verify_code handles .json with UTF-8 BOM & catches broken .json", async () => {
    const okJ = path.join(WORKSPACE, "bom.json");
    const badJ = path.join(WORKSPACE, "bad.json");
    fs.writeFileSync(okJ, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('{"привет": 123}', "utf8")]));
    fs.writeFileSync(badJ, '{"a": 1,}', "utf8");
    const r1 = await exec({ type: "verify_code", path: okJ });
    assert(r1.ok, "UTF-8 BOM JSON failed verify_code: " + JSON.stringify(r1));
    const r2 = await exec({ type: "verify_code", path: badJ });
    assert(!r2.ok, "Broken JSON should fail verify_code");
  });

  await test("24. verify_code on .py with local sibling module import", async () => {
    const pyDir = path.join(WORKSPACE, "py_proj");
    fs.mkdirSync(pyDir, { recursive: true });
    fs.writeFileSync(path.join(pyDir, "helper_local_qa.py"), "def greet(n):\n    return f'Привет, {n}'\n", "utf8");
    const mainPy = path.join(pyDir, "app.py");
    fs.writeFileSync(mainPy, "import helper_local_qa\nprint(helper_local_qa.greet('Vektor'))\n", "utf8");
    const r = await exec({ type: "verify_code", path: mainPy });
    // If python isn't installed, accept clear error; if installed, must pass!
    if (!/не найден/i.test(r.error || "")) {
      assert(r.ok, "Python local import verify_code failed: " + JSON.stringify(r));
    }
  });

  await test("25. verify_code on valid & broken .ps1 via PowerShell AST parser", async () => {
    const okPs = path.join(WORKSPACE, "ok_ast.ps1");
    const badPs = path.join(WORKSPACE, "bad_ast.ps1");
    fs.writeFileSync(okPs, 'function Test-Me { param($x) Write-Output "ОК: $x" }\nTest-Me 42\n', "utf8");
    fs.writeFileSync(badPs, 'function Broken-Me { if ($true) { Write-Output "oops" \n', "utf8");
    const r1 = await exec({ type: "verify_code", path: okPs });
    assert(r1.ok, "Valid .ps1 failed AST verify_code: " + JSON.stringify(r1));
    const r2 = await exec({ type: "verify_code", path: badPs });
    assert(!r2.ok && /Отсутствует|ошибк|AST/i.test((r2.error || "") + (r2.summaryText || "")), "Broken .ps1 should fail AST verify_code: " + JSON.stringify(r2));
  });

  await test("26. run_command PowerShell Cyrillic UTF-8 & && returns PowerShell 5.1 hint", async () => {
    const r1 = await exec({ type: "run_command", command: 'Write-Output "Кириллица Ёж №1"' });
    assert(r1.ok && r1.stdout.includes("Кириллица Ёж №1") && !r1.stdout.includes("\uFFFD"), "PowerShell Cyrillic output broken: " + JSON.stringify(r1));
    const r2 = await exec({ type: "run_command", command: "echo 1 && echo 2" });
    assert(!r2.ok && /PowerShell 5\.1|;/i.test(r2.hint || ""), "PowerShell && missing hint: " + JSON.stringify(r2));
  });

  await test("27. run_command shell:'cmd' with parentheses echo (test) succeeds", async () => {
    const r = await exec({ type: "run_command", shell: "cmd", command: "echo (test-ok)" });
    assert(r.ok && r.stdout.includes("(test-ok)"), "cmd parentheses failed: " + JSON.stringify(r));
  });

  await test("28. run_command nonexistent explicit cwd returns ok:false", async () => {
    const r = await exec({ type: "run_command", command: "Write-Output 1", cwd: path.join(WORKSPACE, "no_such_dir_999") });
    assert(!r.ok && /не найдена/i.test(r.error || ""), "Nonexistent cwd should fail cleanly: " + JSON.stringify(r));
  });

  await test("29. run_command short 2s timeout kills child process tree cleanly", async () => {
    const t0 = Date.now();
    const r = await exec({ type: "run_command", command: "Start-Sleep -Seconds 25", timeout: 2 });
    const dt = Date.now() - t0;
    assert(!r.ok && /таймаут/i.test(r.error || ""), "Expected timeout error: " + JSON.stringify(r));
    assert(dt < 12000, `Timeout took too long (${dt}ms) — process tree may not have been killed`);
  });

  await test("30. open_app on nonexistent app returns ok:false cleanly", async () => {
    const r = await exec({ type: "open_app", app: "NonExistentApp_QA_99999" });
    assert(!r.ok && /не найдена/i.test(r.error || ""), "open_app should return honest ok:false: " + JSON.stringify(r));
  });

  await test("31. fetch_url SSRF blocks localhost, decodes Windows-1251, preserves JSON, flags empty JS-SPA", async () => {
    const rSsrf = await exec({ type: "fetch_url", url: "http://127.0.0.1:8080/secret" });
    assert(!rSsrf.ok && /локальн/i.test(rSsrf.error || ""), "SSRF guard must block 127.0.0.1");

    const origFetch = global.fetch;
    global.fetch = async (url) => {
      const makeResp = (buf, contentType) => ({
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === "content-type" ? contentType : null) },
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      });
      if (String(url).includes("/cp1251")) {
        const html = "<html><head><meta charset='windows-1251'><title>Тест 1251</title></head><body><h1>Привет из кодировки Windows-1251!</h1><p>Текст длиннее восьмидесяти символов для проверки извлечения содержимого страницы без кракозябр и ошибок декодирования.</p></body></html>";
        return makeResp(encodeWin1251(html), "text/html; charset=windows-1251");
      }
      if (String(url).includes("/json")) {
        return makeResp(Buffer.from(JSON.stringify({ ok: true, currency: "RUB", rate: 83.45, note: "Данные <без> искажения" }), "utf8"), "application/json; charset=utf-8");
      }
      if (String(url).includes("/spa")) {
        return makeResp(Buffer.from("<!doctype html><html><body><div id='root'></div><script>window.__APP=1;</script></body></html>", "utf8"), "text/html; charset=utf-8");
      }
      return { ok: false, status: 404, headers: { get: () => "text/plain" }, arrayBuffer: async () => new ArrayBuffer(0) };
    };
    try {
      const r1 = await exec({ type: "fetch_url", url: "https://example.test/cp1251" });
      assert(r1.ok && String(r1.content || "").includes("Привет из кодировки Windows-1251") && !String(r1.content || "").includes("\uFFFD"), "fetch_url cp1251 failed: " + JSON.stringify(r1));
      const r2 = await exec({ type: "fetch_url", url: "https://example.test/json" });
      assert(r2.ok && String(r2.content || "").includes('"currency":"RUB"') && String(r2.content || "").includes("Данные <без> искажения"), "fetch_url JSON mangled: " + JSON.stringify(r2));
      const r3 = await exec({ type: "fetch_url", url: "https://example.test/spa" });
      assert(!r3.ok && /JS|open_url|web_search/i.test((r3.error || "") + (r3.hint || "")), "fetch_url empty SPA should return ok:false with hint: " + JSON.stringify(r3));
    } finally {
      global.fetch = origFetch;
    }
  });

  await test("32. search_program ANSI strip & ENOENT guard verified in main.js", async () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const idx = mainSrc.indexOf('if (type === "search_program")');
    assert(idx > 0, "search_program block not found");
    const slice = mainSrc.slice(idx, idx + 2200);
    assert(slice.includes("ENOENT") && slice.includes("\\x1B"), "search_program missing ENOENT or ANSI strip");
  });

  // ==================== D. AGENT CORE (ADAPTER, CONTEXT, PROMPTS, SCHEMA) ====================
  console.log("\n--- D. Agent Core (model-adapter, context, prompts, tools-schema) ---");

  await test("33. Mid-chat model switch preserves tool history & strips foreign reasoningDetails", async () => {
    const hist = [
      { role: "user", text: "Проверь папку" },
      {
        role: "assistant",
        text: "",
        modelId: "routerai:deepseek/deepseek-v4.1-flash-1214",
        reasoningDetails: [{ type: "reasoning.text", text: "secret", signature: "sig_ds" }],
        toolCalls: [{ id: "tc_1", name: "list_dir", arguments: { path: "Desktop" } }]
      },
      { role: "tool", toolCallId: "tc_1", name: "list_dir", text: '{"ok":true,"items":[]}' },
      { role: "assistant", text: "Пусто." },
      { role: "user", text: "Теперь создай файл" }
    ];
    // Same model keeps reasoning_details
    const sameM = modelAdapter.toOpenAIChatMessages(hist, { systemPrompt: "SYS", targetModelId: "routerai:deepseek/deepseek-v4.1-flash-1214", supportsVision: true });
    const asstSame = sameM.find((m) => m.role === "assistant" && m.tool_calls);
    assert(asstSame && Array.isArray(asstSame.reasoning_details) && asstSame.reasoning_details.length === 1, "Same-model reasoning_details dropped: " + JSON.stringify(asstSame));

    // Different model strips reasoning_details (prevents HTTP 400!)
    const diffM = modelAdapter.toOpenAIChatMessages(hist, { systemPrompt: "SYS", targetModelId: "routerai:anthropic/claude-sonnet-4", supportsVision: true });
    const asstDiff = diffM.find((m) => m.role === "assistant" && m.tool_calls);
    assert(asstDiff && !asstDiff.reasoning_details, "Foreign reasoning_details leaked across model switch!");

    // Gemini conversion also succeeds cleanly
    const gem = modelAdapter.toGeminiContents(hist, { targetModelId: "gemini-2.5-flash", supportsVision: true });
    assert(Array.isArray(gem) && gem.length >= 4 && gem[0].role === "user", "Gemini conversion failed after model switch");
  });

  await test("34. Dangling tool_call_id automatically repaired by sanitizeCanonicalMessages", async () => {
    const broken = [
      { role: "user", text: "Открой файл" },
      { role: "assistant", text: "", toolCalls: [{ id: "tc_dangling", name: "read_file", arguments: { path: "a.txt" } }] },
      { role: "user", text: "Забудь, сделай другое" }
    ];
    const clean = modelAdapter.sanitizeCanonicalMessages(broken);
    const tcIdx = clean.findIndex((m) => m.role === "assistant" && m.toolCalls && m.toolCalls.length);
    assert(tcIdx >= 0 && clean[tcIdx + 1] && clean[tcIdx + 1].role === "tool" && clean[tcIdx + 1].toolCallId === "tc_dangling", "Dangling tool_call_id not repaired!");
  });

  await test("35. Screenshot after role:'tool' goes to separate role:'user' in OpenAI & inlineData in Gemini", async () => {
    const fakePng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const msgs = [
      { role: "user", text: "Посмотри экран" },
      { role: "assistant", text: "", toolCalls: [{ id: "tc_obs", name: "screen_observe", arguments: {} }] },
      { role: "tool", toolCallId: "tc_obs", name: "screen_observe", text: '{"ok":true,"has_screenshot":true}', images: [fakePng] }
    ];
    const oai = modelAdapter.toOpenAIChatMessages(msgs, { systemPrompt: "SYS", supportsVision: true });
    const toolMsg = oai.find((m) => m.role === "tool");
    assert(toolMsg && typeof toolMsg.content === "string", "OpenAI role:tool content MUST be string (never array with image_url!)");
    const toolIdx = oai.indexOf(toolMsg);
    const nextMsg = oai[toolIdx + 1];
    assert(nextMsg && nextMsg.role === "user" && Array.isArray(nextMsg.content) && nextMsg.content.some((p) => p.type === "image_url"), "Screenshot not attached as following user image_url message: " + JSON.stringify(oai));

    const gem = modelAdapter.toGeminiContents(msgs, { supportsVision: true });
    const hasInlineImg = gem.some((c) => (c.parts || []).some((p) => p.inline_data && p.inline_data.mime_type === "image/png"));
    assert(hasInlineImg, "Gemini conversion lost tool screenshot inline_data");
  });

  await test("36. mouse_scroll accepts direction & legacy delta in both tools-schema and card.html validator", async () => {
    assert(toolsSchema.validateToolCallArgs("mouse_scroll", { x: 500, y: 400, direction: "down", amount: 500 }).ok, "tools-schema rejected direction:'down'");
    assert(toolsSchema.validateToolCallArgs("mouse_scroll", { x: 500, y: 400, delta: -600 }).ok, "tools-schema rejected legacy delta");
    assert(!toolsSchema.validateToolCallArgs("mouse_scroll", { x: 500, y: 400 }).ok, "tools-schema must reject mouse_scroll without direction/delta");
    assert(cardValidate({ type: "mouse_scroll", x: 500, y: 400, direction: "up" }).ok, "card validator rejected direction:'up'");
    assert(cardValidate({ type: "mouse_scroll", x: 500, y: 400, delta: 300 }).ok, "card validator rejected legacy delta");
    assert(!cardValidate({ type: "mouse_scroll", x: 500, y: 400 }).ok, "card validator must reject mouse_scroll without direction/delta");
  });

  await test("37. compactCanonicalContext preserves atomic tool groups & guarantees role:'user' first", async () => {
    const bigHist = [];
    for (let i = 0; i < 25; i++) {
      bigHist.push({ role: "user", text: `Запрос шаг #${i + 1}: проверь лог ${"A".repeat(400)}` });
      bigHist.push({ role: "assistant", text: "", toolCalls: [{ id: `tc_${i}`, name: "read_file", arguments: { path: `f${i}.txt` } }] });
      bigHist.push({ role: "tool", toolCallId: `tc_${i}`, name: "read_file", text: `Результат файла #${i}: ` + "X".repeat(3000) });
      bigHist.push({ role: "assistant", text: `Итог шага #${i + 1}: готово.` });
    }
    bigHist.push({ role: "user", text: "АКТУАЛЬНЫЙ ЗАПРОС ПОЛЬЗОВАТЕЛЯ: посчитай финал" });
    const compacted = agentContext.compactCanonicalContext(bigHist, { contextLength: 8000, systemPromptChars: 3000 });
    assert(Array.isArray(compacted) && compacted.length > 0 && compacted[0].role === "user", "Compacted history MUST start with role:'user', got: " + (compacted[0] && compacted[0].role));
    // Verify no orphan tool messages & every toolCall has its matching tool reply
    const tcIds = new Set();
    const replyIds = new Set();
    for (const m of compacted) {
      if (m.role === "assistant" && Array.isArray(m.toolCalls)) m.toolCalls.forEach((t) => tcIds.add(t.id));
      if (m.role === "tool") {
        assert(tcIds.has(m.toolCallId), `Orphan role:tool ${m.toolCallId} after compaction!`);
        replyIds.add(m.toolCallId);
      }
    }
    for (const id of tcIds) assert(replyIds.has(id), `Unclosed toolCall ${id} after compaction!`);
    assert(compacted.some((m) => m.role === "user" && String(m.text || "").includes("АКТУАЛЬНЫЙ ЗАПРОС ПОЛЬЗОВАТЕЛЯ")), "Latest user request lost!");
  });

  await test("38. composeAgentSystemPrompt is compact, Russian-output, zero legacy tag/DSML clutter", async () => {
    const pr = agentPrompts.composeAgentSystemPrompt({
      mode: "pro",
      permissionMode: "standard",
      isAdmin: false,
      workspaceDir: WORKSPACE,
      autoOpenCreatedFiles: false,
      supportsVision: true
    });
    const estTok = agentContext.estimateTextTokens(pr);
    assert(estTok < 1800, `System prompt too bloated: ~${estTok} tokens`);
    assert(/Russian|русск/i.test(pr), "Missing Russian reply rule");
    assert(!pr.includes("[PC_ACTIONS]") && !pr.includes("[PC_FILE]") && !pr.includes("DSML"), "Legacy tag clutter found in system prompt!");
  });

  // ==================== E. FULL STATIC AUDIT (29 WINDOWS + IPC + ICONS + DESIGN) ====================
  console.log("\n--- E. Static Audit (All 29 Windows, IPC, Icons, Design, Packaging) ---");

  await test("39. Zero JS syntax errors across ALL 29 HTML inline scripts & ALL JS files", async () => {
    const uiDir = path.join(REPO_ROOT, "ui");
    const htmls = fs.readdirSync(uiDir).filter((f) => f.endsWith(".html"));
    assert(htmls.length === 29, `Expected 29 HTML windows, found ${htmls.length}`);
    for (const f of htmls) {
      const txt = fs.readFileSync(path.join(uiDir, f), "utf8");
      const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
      let m, idx = 0;
      while ((m = re.exec(txt)) !== null) {
        idx++;
        new vm.Script(m[1], { filename: `ui/${f}#script${idx}` });
      }
    }
    for (const rel of ["main.js", "preload.js", "bootstrap.js"]) {
      new vm.Script(fs.readFileSync(path.join(REPO_ROOT, rel), "utf8"), { filename: rel });
    }
    for (const dir of ["ui", "helpers", "helpers/agent"]) {
      for (const f of fs.readdirSync(path.join(REPO_ROOT, dir)).filter((x) => x.endsWith(".js"))) {
        const p = path.join(REPO_ROOT, dir, f);
        new vm.Script(fs.readFileSync(p, "utf8"), { filename: `${dir}/${f}` });
      }
    }
  });

  await test("40. IPC integrity: 0 broken desktopAI.*, 0 duplicate preload/ipcMain keys, 0 dead channels", async () => {
    const preloadSrc = fs.readFileSync(path.join(REPO_ROOT, "preload.js"), "utf8");
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");

    // Preload keys & duplicates
    const pKeys = new Map();
    const keyRe = /^\s{2}([a-zA-Z0-9_]+)\s*:/gm;
    let m;
    while ((m = keyRe.exec(preloadSrc)) !== null) {
      pKeys.set(m[1], (pKeys.get(m[1]) || 0) + 1);
    }
    const dupPreload = [...pKeys.entries()].filter(([, c]) => c > 1).map(([k]) => k);
    assert(dupPreload.length === 0, `Duplicate keys in preload.js: ${dupPreload.join(", ")}`);

    // Check every desktopAI.X across all ui/*.html and ui/*.js
    const uiDir = path.join(REPO_ROOT, "ui");
    const brokenCalls = [];
    for (const f of fs.readdirSync(uiDir).filter((x) => x.endsWith(".html") || x.endsWith(".js"))) {
      const txt = fs.readFileSync(path.join(uiDir, f), "utf8");
      const re = /desktopAI\.([a-zA-Z0-9_]+)/g;
      let cm;
      while ((cm = re.exec(txt)) !== null) {
        if (!pKeys.has(cm[1])) brokenCalls.push(`ui/${f}: desktopAI.${cm[1]}`);
      }
    }
    assert(brokenCalls.length === 0, `Broken desktopAI.* calls: ${brokenCalls.join("; ")}`);

    // Duplicate ipcMain.handle / ipcMain.on
    const handles = new Map(), ons = new Map();
    for (const l of mainSrc.split(/\r?\n/)) {
      const hm = l.match(/ipcMain\.handle\(\s*["']([^"']+)["']/);
      if (hm) handles.set(hm[1], (handles.get(hm[1]) || 0) + 1);
      const om = l.match(/ipcMain\.on\(\s*["']([^"']+)["']/);
      if (om) ons.set(om[1], (ons.get(om[1]) || 0) + 1);
    }
    const dupH = [...handles.entries()].filter(([, c]) => c > 1).map(([k]) => k);
    const dupO = [...ons.entries()].filter(([, c]) => c > 1).map(([k]) => k);
    assert(dupH.length === 0 && dupO.length === 0, `Duplicate ipcMain handlers: handle=[${dupH}] on=[${dupO}]`);

    // Dead ipcRenderer.invoke / send / on
    const deadInvoke = [], deadSend = [], deadOn = [];
    for (const im of preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*["']([^"']+)["']/g)) {
      if (!handles.has(im[1])) deadInvoke.push(im[1]);
    }
    for (const sm of preloadSrc.matchAll(/ipcRenderer\.send\(\s*["']([^"']+)["']/g)) {
      if (!ons.has(sm[1])) deadSend.push(sm[1]);
    }
    for (const om of preloadSrc.matchAll(/ipcRenderer\.on\(\s*["']([^"']+)["']/g)) {
      if (!mainSrc.includes(`"${om[1]}"`) && !mainSrc.includes(`'${om[1]}'`)) deadOn.push(om[1]);
    }
    assert(deadInvoke.length === 0 && deadSend.length === 0 && deadOn.length === 0,
      `Dead IPC channels: invoke=[${deadInvoke}] send=[${deadSend}] on=[${deadOn}]`);

    // Verify cardMeta.ready bug is gone
    assert(!mainSrc.includes("meta.ready"), "Regressed: meta.ready found in main.js (must be meta.loaded)");
  });

  await test("41. 100% of vIcon(...) and data-vico icon names exist in ui/icons.js", async () => {
    const iconsCtx = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(REPO_ROOT, "ui", "icons.js"), "utf8"), iconsCtx);
    const iconNames = new Set(Object.keys(iconsCtx.window.VektorIcons.PATHS || iconsCtx.window.VektorIcons.names || {}));
    // Fallback: inspect svg(name) works
    const hasIcon = (name) => {
      if (iconNames.size && iconNames.has(name)) return true;
      const svg = iconsCtx.window.VektorIcons.svg(name);
      return typeof svg === "string" && svg.includes("<svg") && !svg.includes("<!-- missing -->");
    };
    const uiDir = path.join(REPO_ROOT, "ui");
    const bad = [];
    for (const f of fs.readdirSync(uiDir).filter((x) => x.endsWith(".html") || x.endsWith(".js"))) {
      if (f === "icons.js") continue;
      const txt = fs.readFileSync(path.join(uiDir, f), "utf8");
      for (const m of txt.matchAll(/data-vico="([^"]+)"/g)) {
        if (!hasIcon(m[1])) bad.push(`ui/${f}: data-vico="${m[1]}"`);
      }
      for (const m of txt.matchAll(/\bvIcon\(\s*["']([a-zA-Z0-9_-]+)["']/g)) {
        if (!hasIcon(m[1])) bad.push(`ui/${f}: vIcon("${m[1]}")`);
      }
    }
    assert(bad.length === 0, `Unknown icon refs: ${bad.join("; ")}`);
  });

  await test("42. Design system, light themes (windows+paper), zero blur/themes-extra, packaging version 5.3.0", async () => {
    assert(!fs.existsSync(path.join(REPO_ROOT, "ui", "themes-extra.css")), "Legacy ui/themes-extra.css must stay deleted");
    const uiDir = path.join(REPO_ROOT, "ui");
    for (const f of fs.readdirSync(uiDir).filter((x) => x.endsWith(".html"))) {
      const txt = fs.readFileSync(path.join(uiDir, f), "utf8");
      assert(!txt.includes("themes-extra.css"), `themes-extra.css referenced in ui/${f}`);
      assert(!/backdrop-filter\s*:\s*(?!none)/i.test(txt), `Active backdrop-filter found in ui/${f}`);
      if (f !== "region-record-border.html") {
        const tm = txt.match(/<title>([^<]+)<\/title>/i);
        assert(tm && tm[1].trim().length > 0, `Empty <title> in ui/${f}`);
      }
    }
    // Check card.html has zero dark-only inline hex colors (#94a3b8, #cbd5e1, #c7d2fe, #fecaca, #6ee7b7, #fbbf24, #f8fafc)
    const cardTxt = fs.readFileSync(path.join(uiDir, "card.html"), "utf8");
    const badCardHex = [];
    cardTxt.split(/\r?\n/).forEach((l, i) => {
      if (/(?:style\s*=\s*["'`][^"'`]*|\.style\.[a-z]+\s*=\s*["'`])[^"'`]*#(?:94a3b8|cbd5e1|c7d2fe|fecaca|6ee7b7|fbbf24|f8fafc)/i.test(l)) {
        badCardHex.push(`card.html:${i + 1}`);
      }
    });
    assert(badCardHex.length === 0, `Dark-only inline hex colors in card.html: ${badCardHex.join(", ")}`);

    // Check settings.html has zero #fb923c unread hacks
    const setTxt = fs.readFileSync(path.join(uiDir, "settings.html"), "utf8");
    assert(!setTxt.includes("#fb923c"), "Hardcoded #fb923c still present in ui/settings.html");

    // Check styles.css paper theme covers key chat components
    const stylesTxt = fs.readFileSync(path.join(uiDir, "styles.css"), "utf8");
    for (const cls of [".msg-assistant", ".pc-act-card", ".choice-btn", ".balance-pill", ".toggles-popover", ".scroll-bottom-btn", ".mp-filter-btn.active"]) {
      assert(stylesTxt.includes(`html[data-theme="paper"] ${cls}`), `Missing paper light-theme override for ${cls}`);
    }

    // Check package.json stays 5.3.0 and excludes qa-*.js
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    assert(pkg.version === "5.3.0", `package.json version must be 5.3.0, got ${pkg.version}`);
    assert(Array.isArray(pkg.build && pkg.build.files) && pkg.build.files.includes("!scripts/qa-*.js"), "package.json build.files must exclude !scripts/qa-*.js");
  });

  // ==================== SUMMARY ====================
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  console.log(`\n========================================`);
  console.log(`QA STRESS RESULT: ${passed}/${results.length} PASSED`);
  if (failed.length) {
    console.log("FAILED TESTS:");
    failed.forEach((f) => console.log(`  - ${f.name}: ${f.err}`));
  }
  console.log(`========================================`);

  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error("FATAL QA RUNNER ERROR:", err);
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_) {}
  process.exit(1);
});
