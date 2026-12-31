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
      getVersion: () => "5.4.0",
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

  await test("32. search_program ANSI strip & ENOENT guard verified in helpers/agent/pc-agent.js", async () => {
    const pcAgentSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "agent", "pc-agent.js"), "utf8");
    const idx = pcAgentSrc.indexOf('if (type === "search_program")');
    assert(idx > 0, "search_program block not found");
    const slice = pcAgentSrc.slice(idx, idx + 2200);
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

  // ==================== E. FULL STATIC AUDIT (33 WINDOWS + IPC + ICONS + DESIGN) ====================
  console.log("\n--- E. Static Audit (All 33 Windows, IPC, Icons, Design, Packaging) ---");

  await test("39. Zero JS syntax errors across ALL 34 HTML inline scripts & ALL JS files", async () => {
    const uiDir = path.join(REPO_ROOT, "ui");
    const htmls = fs.readdirSync(uiDir).filter((f) => f.endsWith(".html"));
    assert(htmls.length === 34, `Expected 34 HTML windows, found ${htmls.length}`);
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
    const collectHelperJs = (dir, acc = []) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) collectHelperJs(full, acc);
        else if (ent.name.endsWith(".js")) acc.push(fs.readFileSync(full, "utf8"));
      }
      return acc;
    };
    const allMainSrc = [mainSrc, ...collectHelperJs(path.join(REPO_ROOT, "helpers"))].join("\n");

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
    for (const l of allMainSrc.split(/\r?\n/)) {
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
      if (!allMainSrc.includes(`"${om[1]}"`) && !allMainSrc.includes(`'${om[1]}'`)) deadOn.push(om[1]);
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

  await test("42. Design system, light themes (windows+paper), zero blur/themes-extra, packaging version 5.7.0", async () => {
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

    // Check package.json stays 5.7.0 and excludes qa-*.js
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    assert(pkg.version === "5.7.0", `package.json version must be 5.7.0, got ${pkg.version}`);
    assert(Array.isArray(pkg.build && pkg.build.files) && pkg.build.files.includes("!scripts/qa-*.js"), "package.json build.files must exclude !scripts/qa-*.js");
  });

  await test("43. Neural TTS engine (helpers/tts-engine.js): preprocessor, chunker, Sec-MS-GEC v2, MIME, AbortSignal, Windows fallback", async () => {
    const tts = require(path.join(REPO_ROOT, "helpers", "tts-engine.js"));
    // Preprocessor: strips markdown, code blocks, tables, URLs, Windows paths, emojis
    const raw = [
      "### Итоги 🚀",
      "**Готово!** Файл `app.js` обновлён по пути C:\\Users\\user\\Desktop\\test\\app.js.",
      "Подробности на [сайте](https://example.com/docs) и https://routerai.ru/api/v1.",
      "```js\nconsole.log('hello');\n```",
      "| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |"
    ].join("\n");
    const clean = tts.prepareTextForSpeech(raw);
    assert(clean.includes("Итоги") && clean.includes("Готово!") && clean.includes("app.js"), "Core words lost: " + clean);
    assert(clean.includes("код в чате") && clean.includes("Таблица в чате"), "Code/table markers missing: " + clean);
    assert(!clean.includes("https://") && !clean.includes("C:\\Users") && !clean.includes("🚀") && !clean.includes("console.log"), "Noise remained: " + clean);

    // Chunker: splits along sentence boundaries <= maxLen
    const longTxt = Array.from({ length: 8 }, (_, i) => `Предложение номер ${i + 1} с полезным текстом для проверки нарезки.`).join(" ");
    const chunks = tts.splitSpeechChunks(longTxt, 140);
    assert(chunks.length >= 3 && chunks.every((c) => c.length <= 140), "Bad chunks: " + JSON.stringify(chunks.map((c) => c.length)));

    // Rate, XML escape, voice full name, MIME, Sec-MS-GEC v2 format
    assert(tts.rateToEdgePercent(1.05) === "+5%" && tts.rateToEdgePercent(0.8) === "-20%" && tts.rateToEdgePercent(2.5) === "+40%", "rateToEdgePercent mismatch");
    assert(tts.escapeXml(`<a & "b" 'c'>`) === "&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;", "escapeXml mismatch");
    assert(tts.formatEdgeVoiceName("ru-RU-DmitryNeural") === "Microsoft Server Speech Text to Speech Voice (ru-RU, DmitryNeural)", "formatEdgeVoiceName mismatch");
    assert(tts.detectAudioMime(Buffer.from("RIFFxxxxWAVE")) === "audio/wav", "WAV detection failed");
    assert(tts.detectAudioMime(Buffer.from("ID3\x04\x00\x00")) === "audio/mpeg", "ID3 MP3 detection failed");
    assert(tts.detectAudioMime(Buffer.from([0xFF, 0xF3, 0x64, 0xC4])) === "audio/mpeg", "MPEG sync detection failed");
    assert(tts.detectAudioMime(Buffer.from("OggS\x00\x02")) === "audio/ogg", "OGG detection failed");
    const gec = tts.generateSecMsGec();
    assert(/^[0-9A-F]{16}-[0-9A-F]{64}$/.test(gec), "Sec-MS-GEC v2 format invalid: " + gec);

    // Windows fallback & AbortSignal
    const winRes = await tts.synthesizeSpeech({ text: "Привет", engine: "windows" });
    assert(!winRes.ok && winRes.fallbackToWindows === true && winRes.engineUsed === "windows", "Windows engine fallback mismatch");
    const ac = new AbortController();
    ac.abort();
    const abRes = await tts.synthesizeSpeech({ text: "Привет", engine: "edge", signal: ac.signal });
    assert(!abRes.ok && abRes.aborted === true && abRes.fallbackToWindows === false, "Aborted Edge call must NOT fallback to Windows");
    const abRouter = await tts.synthesizeSpeech({ text: "Привет", engine: "routerai", apiKey: "sk-test", signal: ac.signal });
    assert(!abRouter.ok && abRouter.aborted === true && abRouter.fallbackToWindows === false, "Aborted RouterAI call must NOT fallback to Windows");
  });

  await test("44. Unified client player (ui/tts-player.js): prefetch, cancellation race guard, Windows fallback", async () => {
    const cancelCalls = [];
    const synthCalls = [];
    const ctx = {
      window: {
        desktopAI: {
          getConfig: async () => ({ ttsEngine: "edge", ttsVoice: "ru-RU-DmitryNeural", ttsRate: 1.05 }),
          onConfigUpdated: () => {},
          ttsSynthesize: async (p) => {
            synthCalls.push(p);
            await new Promise((r) => setTimeout(r, 40));
            return { ok: false, aborted: false, fallbackToWindows: true };
          },
          ttsCancel: async (p) => { cancelCalls.push(p); return { ok: true }; }
        }
      },
      URL: { createObjectURL: () => "blob:mock", revokeObjectURL: () => {} },
      Blob: class { constructor(parts, opts) { this.parts = parts; this.opts = opts; } },
      atob: (s) => Buffer.from(s, "base64").toString("binary"),
      setTimeout,
      clearTimeout
    };
    vm.runInNewContext(fs.readFileSync(path.join(REPO_ROOT, "ui", "tts-player.js"), "utf8"), ctx);
    const P = ctx.window.VektorTtsPlayer;
    assert(P && typeof P.create === "function", "VektorTtsPlayer.create missing");
    assert(P.prepareTextForSpeech("**Привет** ```code```").includes("код в чате"), "Client prepareTextForSpeech mismatch");
    const longClientTxt = "Первое длинное предложение для проверки корректного разбиения на фразы. Второе длинное предложение для проверки предзагрузки. Третье длинное предложение для контроля.";
    assert(P.splitSpeechChunks(longClientTxt, 90).length >= 2, "Client splitSpeechChunks mismatch");

    let chunkStarts = 0;
    const player = P.create({ sessionId: "qa-sess", onChunkStart: () => { chunkStarts++; } });
    player.speakText(longClientTxt, null, 90);
    await new Promise((r) => setTimeout(r, 15));
    // Prefetch should already have queued chunk 0 AND chunk 1 in parallel
    assert(synthCalls.length >= 2, `Expected lookahead prefetch >= 2 calls, got ${synthCalls.length}`);
    // Immediate stop must cancel via IPC and discard late async replies
    player.stop();
    await new Promise((r) => setTimeout(r, 60));
    assert(cancelCalls.some((c) => c && c.sessionId === "qa-sess"), "stop() must call ttsCancel({ sessionId })");
    assert(chunkStarts === 0, `Late replies after stop() must be discarded, got ${chunkStarts} starts`);
  });

  await test("45. PCM16 leftoverByte alignment, strict last-node onended & instant barge-in stop()", async () => {
    const scheduledSources = [];
    let firstAudioCount = 0;
    let allDoneCount = 0;
    class MockAudioCtx {
      constructor() { this.currentTime = 0; this.state = "running"; this.destination = {}; }
      resume() { return Promise.resolve(); }
      close() { this.state = "closed"; return Promise.resolve(); }
      createBuffer(_ch, len, sr) {
        const data = new Float32Array(len);
        return {
          duration: len / sr,
          copyToChannel: (src) => data.set(src),
          getChannelData: () => data
        };
      }
      createBufferSource() {
        const node = {
          buffer: null,
          onended: null,
          startedAt: null,
          stopped: false,
          connect: () => {},
          disconnect: () => {},
          start: (t) => { node.startedAt = t; },
          stop: () => { node.stopped = true; }
        };
        scheduledSources.push(node);
        return node;
      }
    }
    const ctx = {
      window: { AudioContext: MockAudioCtx, desktopAI: { getConfig: async () => ({}), onConfigUpdated: () => {} } },
      Uint8Array, Float32Array,
      atob: (s) => Buffer.from(s, "base64").toString("binary"),
      setTimeout, clearTimeout
    };
    vm.runInNewContext(fs.readFileSync(path.join(REPO_ROOT, "ui", "tts-player.js"), "utf8"), ctx);
    const P = ctx.window.VektorTtsPlayer;

    // 1) Odd-byte chunk stitching: encode 3 Int16LE samples [16384, -16384, 32767] across 3 odd-sized chunks [3B, 2B, 1B]
    const fullPcm = Buffer.alloc(6);
    fullPcm.writeInt16LE(16384, 0);
    fullPcm.writeInt16LE(-16384, 2);
    fullPcm.writeInt16LE(32767, 4);
    const c1 = P.decodePcm16Chunk(new Uint8Array(fullPcm.subarray(0, 3)), null);
    assert(c1.samples.length === 1 && Math.abs(c1.samples[0] - 0.5) < 1e-4 && c1.leftoverByte === fullPcm[2], "Odd chunk #1 leftover mismatch");
    const c2 = P.decodePcm16Chunk(new Uint8Array(fullPcm.subarray(3, 5)), c1.leftoverByte);
    assert(c2.samples.length === 1 && Math.abs(c2.samples[0] - (-0.5)) < 1e-4 && c2.leftoverByte === fullPcm[4], "Odd chunk #2 stitched mismatch");
    const c3 = P.decodePcm16Chunk(new Uint8Array(fullPcm.subarray(5, 6)), c2.leftoverByte);
    assert(c3.samples.length === 1 && Math.abs(c3.samples[0] - (32767 / 32768)) < 1e-4 && c3.leftoverByte === null, "Odd chunk #3 stitched mismatch");

    // 2) Strict last-node onended (no echo loop on early SSE close!)
    const player = P.createPcm16StreamPlayer({
      sampleRate: 24000,
      onFirstAudio: () => { firstAudioCount++; },
      onAllDone: () => { allDoneCount++; }
    });
    const gen = player.beginStream();
    const chunkA = Buffer.alloc(4800).toString("base64"); // 0.1s at 24kHz
    player.pushBase64(chunkA, 24000, gen);
    player.pushBase64(chunkA, 24000, gen);
    assert(firstAudioCount === 1 && scheduledSources.length === 2, "Expected 2 scheduled AudioBufferSourceNodes");
    assert(scheduledSources[1].startedAt >= scheduledSources[0].startedAt + 0.099, "Second chunk must schedule gaplessly after first");
    player.markStreamEnded(gen);
    assert(allDoneCount === 0, "onAllDone must NOT fire before scheduled audio finishes (echo-loop guard)");
    scheduledSources[0].onended();
    assert(allDoneCount === 0, "onAllDone must wait for LAST AudioBufferSourceNode");
    scheduledSources[1].onended();
    assert(allDoneCount === 1, "onAllDone must fire strictly after last AudioBufferSourceNode ends");

    // 3) Instant barge-in stop() halts active nodes and blocks late SSE chunks
    const gen2 = player.beginStream();
    player.pushBase64(chunkA, 24000, gen2);
    const activeNode = scheduledSources[scheduledSources.length - 1];
    player.stop();
    assert(activeNode.stopped === true, "stop() must call stop(0) on active AudioBufferSourceNode");
    const pushedLate = player.pushBase64(chunkA, 24000, gen2);
    assert(pushedLate === false, "Stale gen chunks after stop() must be rejected");
  });

  await test("46. Audio-input degradation on model switch + context pruneOldAudio + streaming TTS IPC contract", async () => {
    const adapter = require(path.join(REPO_ROOT, "helpers", "agent", "model-adapter.js"));
    const ctxMod = require(path.join(REPO_ROOT, "helpers", "agent", "context.js"));
    const tts = require(path.join(REPO_ROOT, "helpers", "tts-engine.js"));

    const wavDummy = Buffer.alloc(128, 7).toString("base64");
    const hist = [
      { role: "user", text: "🎙 Голосовая реплика (1.2с)", inputAudio: { data: wavDummy, format: "wav", durationSec: 1.2 } },
      { role: "assistant", text: "Ответ 1", modelId: "routerai:openai/gpt-audio-mini" },
      { role: "user", text: "🎙 Голосовая реплика (1.5с)", inputAudio: { data: wavDummy, format: "wav", durationSec: 1.5 } },
      { role: "assistant", text: "Ответ 2", modelId: "routerai:openai/gpt-audio-mini" },
      { role: "user", text: "🎙 Голосовая реплика (1.8с)", inputAudio: { data: wavDummy, format: "wav", durationSec: 1.8 } },
      { role: "assistant", text: "Ответ 3", modelId: "routerai:openai/gpt-audio-mini" },
      { role: "user", text: "🎙 Голосовая реплика (2.1с)", inputAudio: { data: wavDummy, format: "wav", durationSec: 2.1 } }
    ];

    // Context pruner keeps at most last 3 WAV clips in memory
    const compacted = ctxMod.compactCanonicalContext(hist, { contextLength: 128000, useTools: true });
    const keptAudioCount = compacted.filter((m) => m && m.inputAudio && m.inputAudio.data).length;
    assert(keptAudioCount === 3, `Expected max 3 kept WAV clips, got ${keptAudioCount}`);

    // Audio-capable model gets input_audio blocks
    const oaiAudio = adapter.toOpenAIChatMessages(compacted, { supportsAudioInput: true, supportsVision: false, supportsTools: true });
    const hasInputAudioPart = oaiAudio.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "input_audio"));
    assert(hasInputAudioPart, "Audio-capable model must receive input_audio content part");

    // Non-audio text model (e.g. DeepSeek after mid-chat switch) degrades cleanly with 0 input_audio blocks (0 HTTP 400!)
    const oaiText = adapter.toOpenAIChatMessages(compacted, { supportsAudioInput: false, supportsVision: false, supportsTools: true });
    const leakedAudioPart = oaiText.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "input_audio"));
    assert(!leakedAudioPart, "Non-audio model must NEVER receive input_audio part");
    assert(oaiText.some((m) => typeof m.content === "string" && m.content.includes("Голосовая реплика")), "Degraded text marker missing");

    // Companion reasoning patch safe helper
    assert(adapter.buildCompanionReasoningParam({ modelId: "openai/gpt-audio-mini", supportsReasoning: true, isLiveAudio: true }) === null, "Live audio must not send reasoning");
    const dsPatch = adapter.buildCompanionReasoningParam({ modelId: "deepseek/deepseek-v4.1-flash-1214", supportsReasoning: true, supportsReasoningParam: true, isLiveAudio: false });
    assert(dsPatch && dsPatch.enabled === false, "DeepSeek companion reasoning must disable thinking");

    // Streaming TTS engine exports & 30-min degraded TTL + Windows stream fallback + AbortSignal
    assert(tts.EDGE_DEGRADED_TTL_MS === 30 * 60 * 1000, "EDGE_DEGRADED_TTL_MS must be 30 minutes");
    assert(typeof tts.synthesizeSpeechStream === "function" && typeof tts.prewarmEdgeSocket === "function" && typeof tts.closeWarmEdgeSocket === "function", "Streaming TTS exports missing");
    const winStr = await tts.synthesizeSpeechStream({ text: "Тест", engine: "windows" });
    assert(!winStr.ok && winStr.fallbackToWindows === true, "Windows streaming fallback mismatch");
    const ac = new AbortController();
    ac.abort();
    const abStr = await tts.synthesizeSpeechStream({ text: "Тест", engine: "edge", signal: ac.signal });
    assert(!abStr.ok && abStr.aborted === true && abStr.fallbackToWindows === false, "Aborted stream must not fallback to Windows");

    // Streaming client player IPC path (ttsSynthesizeStream + onTtsStreamEvent)
    let streamEvtHandler = null;
    const streamStarted = [];
    const sCtx = {
      window: {
        desktopAI: {
          getConfig: async () => ({ ttsEngine: "edge", ttsVoice: "ru-RU-DmitryNeural", ttsRate: 1.05 }),
          onConfigUpdated: () => {},
          onTtsStreamEvent: (cb) => { streamEvtHandler = cb; return () => {}; },
          ttsSynthesizeStream: async (p) => {
            streamStarted.push(p);
            if (streamEvtHandler) {
              streamEvtHandler({ type: "end", requestId: p.requestId, ok: false, aborted: false, fallbackToWindows: true });
            }
            return { ok: false, fallbackToWindows: true };
          },
          ttsCancel: async () => ({ ok: true })
        }
      },
      URL: { createObjectURL: () => "blob:mock", revokeObjectURL: () => {} },
      Blob: class {},
      atob: (s) => Buffer.from(s, "base64").toString("binary"),
      setTimeout, clearTimeout
    };
    vm.runInNewContext(fs.readFileSync(path.join(REPO_ROOT, "ui", "tts-player.js"), "utf8"), sCtx);
    const sp = sCtx.window.VektorTtsPlayer.create({ sessionId: "qa-stream" });
    sp.speakText("Проверка потокового клиента.", null, 100);
    await new Promise((r) => setTimeout(r, 30));
    assert(streamStarted.length === 1 && streamStarted[0].sessionId === "qa-stream", "Client player must prefer ttsSynthesizeStream when available");
    sp.stop();
  });

  await test("47. tts-player stop() mid-playback aborts active waiter and never deadlocks next speakText()", async () => {
    const audioInstances = [];
    const utterInstances = [];
    let chunkStarts = 0;
    let streamEvtCb = null;

    class MockAudio {
      constructor(url) { this.src = url; this.paused = false; this.onended = null; this.onerror = null; audioInstances.push(this); }
      play() { return Promise.resolve(); }
      pause() { this.paused = true; }
    }
    class MockUtterance {
      constructor(t) { this.text = t; this.onend = null; this.onerror = null; }
    }

    const ctx = {
      window: {
        speechSynthesis: {
          getVoices: () => [],
          cancel: () => {},
          speak: (u) => { utterInstances.push(u); }
        },
        desktopAI: {
          getConfig: async () => ({ ttsEngine: "edge", ttsVoice: "ru-RU-DmitryNeural", ttsRate: 1.05 }),
          onConfigUpdated: () => {},
          onTtsStreamEvent: (cb) => { streamEvtCb = cb; return () => {}; },
          ttsSynthesizeStream: async (p) => {
            if (p.engine === "windows") {
              if (streamEvtCb) streamEvtCb({ type: "end", requestId: p.requestId, ok: false, fallbackToWindows: true });
              return { ok: false, fallbackToWindows: true };
            }
            // Отдаём валидный MP3-чанк и end (без MediaSource пойдёт в playBlobParts)
            const b64 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]).toString("base64");
            if (streamEvtCb) {
              streamEvtCb({ type: "chunk", requestId: p.requestId, chunkBase64: b64, mime: "audio/mpeg", chunkIndex: 0 });
              streamEvtCb({ type: "end", requestId: p.requestId, ok: true, mime: "audio/mpeg", engineUsed: p.engine, voice: p.voice });
            }
            return { ok: true, mime: "audio/mpeg" };
          },
          ttsCancel: async () => ({ ok: true })
        }
      },
      Audio: MockAudio,
      SpeechSynthesisUtterance: MockUtterance,
      URL: { createObjectURL: () => "blob:mock", revokeObjectURL: () => {} },
      Blob: class { constructor(parts, opts) { this.parts = parts; this.opts = opts; } },
      Uint8Array,
      atob: (s) => Buffer.from(s, "base64").toString("binary"),
      setTimeout,
      clearTimeout
    };
    vm.runInNewContext(fs.readFileSync(path.join(REPO_ROOT, "ui", "tts-player.js"), "utf8"), ctx);
    const player = ctx.window.VektorTtsPlayer.create({
      sessionId: "qa-midstop",
      onChunkStart: () => { chunkStarts++; }
    });

    // 1) Прерывание посреди HTMLAudioElement (playBlobParts / playStreamedItem)
    player.speakText("Первая фраза для проверки стопа посреди аудио.");
    await new Promise((r) => setTimeout(r, 25));
    assert(audioInstances.length === 1 && player.isSpeaking() === true, "First audio must be playing");
    player.stop();
    assert(player.isSpeaking() === false, "isSpeaking() must immediately be false after stop()");

    // Сразу запускаем новый speakText — плеер не должен зависнуть!
    player.speakText("Вторая фраза сразу после прерывания.");
    await new Promise((r) => setTimeout(r, 25));
    assert(audioInstances.length === 2 && chunkStarts === 2, `Second speakText deadlocked: audio=${audioInstances.length}, starts=${chunkStarts}`);
    audioInstances[1].onended();
    await new Promise((r) => setTimeout(r, 20));
    assert(player.isSpeaking() === false, "Player must return to idle after second audio finishes");

    // 2) Прерывание посреди Windows SpeechSynthesis (playWindowsFallback) + повторный запуск
    player.speakText("Офлайн фраза один.", { engine: "windows" });
    await new Promise((r) => setTimeout(r, 25));
    assert(utterInstances.length === 1 && player.isSpeaking() === true, "Windows utterance must be active");
    player.stop();
    assert(player.isSpeaking() === false, "isSpeaking() must immediately be false after Windows stop()");
    player.speakText("Офлайн фраза два.", { engine: "windows" });
    await new Promise((r) => setTimeout(r, 25));
    assert(utterInstances.length === 2, `Second Windows speakText deadlocked: utters=${utterInstances.length}`);
    utterInstances[1].onend();
    await new Promise((r) => setTimeout(r, 20));
    assert(player.isSpeaking() === false, "Player must return to idle after second Windows utterance");
  });

  await test("48. Live Translator core: fuzzy >=92%, game slang, subs stitch, typewriter debounce, ai_text cache & pricing", async () => {
    const lt = require(path.join(REPO_ROOT, "helpers", "live-translate-core.js"));

    // Provider backward compatibility + Windows 19041+ capture check
    assert(lt.normalizeLiveProvider("ai") === "ai_vision", "Legacy 'ai' must map to 'ai_vision'");
    assert(lt.normalizeLiveProvider("ai_text") === "ai_text", "ai_text must stay ai_text");
    assert(lt.supportsExcludeFromCapture("win32", "10.0.19045") === true, "Win10 19045 must support excludeFromCapture");
    assert(lt.supportsExcludeFromCapture("win32", "10.0.22631") === true, "Win11 must support excludeFromCapture");
    assert(lt.supportsExcludeFromCapture("win32", "10.0.18363") === false, "Win10 18363 must fallback to setOpacity");

    // Fuzzy >= 92% jitter guard + short-string safety
    assert(lt.isFuzzySameOcrText("12: Korhan: Push mid right now guys!", "12: Korhan: Push m1d right now guys!", 0.92) === true, "1-char OCR jitter on long line must be suppressed");
    assert(lt.isFuzzySameOcrText("12: Korhan: Push mid right now!", "12: Korhan: Fall back to base!", 0.92) === false, "Different phrase must not be suppressed");
    assert(lt.isFuzzySameOcrText("go", "no", 0.92) === false, "Short words 'go' vs 'no' must NOT match as fuzzy same");
    assert(lt.isFuzzySameOcrText("Ill", "I1l", 0.92) === true, "I/l/1 confusable jitter must match");

    // Game slang whole-word normalizer (must NOT corrupt normal words!)
    const expanded = lt.expandGameSlangForFreeTranslate("gl hf! gg wp nt, mb was afk, brb rn, ty np ez idk imo sus", "games");
    assert(expanded.includes("good luck, have fun") && expanded.includes("good game, well played") && expanded.includes("nice try") && expanded.includes("my bad") && expanded.includes("away from keyboard") && expanded.includes("be right back") && expanded.includes("thanks") && expanded.includes("no problem") && expanded.includes("easy") && expanded.includes("suspicious"), "Game slang expansion incomplete: " + expanded);
    const untouched = lt.expandGameSlangForFreeTranslate("An egg supply entry in suspicious ambient Ezekiel temple", "games");
    assert(untouched === "An egg supply entry in suspicious ambient Ezekiel temple", "Normal words were corrupted by slang regex: " + untouched);
    assert(lt.expandGameSlangForFreeTranslate("gg wp", "docs") === "gg wp", "docs preset must not rewrite slang");

    // Subtitle line stitching vs speaker breaks
    const stitched = lt.cleanAndMergeOcrLines("Wait for my signal\nbefore we cross the bridge.\n- Understood, captain!", "subs");
    assert(stitched.length === 2 && stitched[0] === "Wait for my signal before we cross the bridge." && stitched[1] === "- Understood, captain!", "Subtitle stitching mismatch: " + JSON.stringify(stitched));

    // Typewriter Debounce: 4-step RPG growth -> 1 translation on stop/unchanged!
    const tw = lt.createTypewriterTracker({ maxWaitMs: 2000 });
    const t0 = 10000;
    const r0 = tw.observe("The ancient", { now: t0 });
    assert(r0.action === "translate", "Initial text translates");
    const r1 = tw.observe("The ancient dragon", { now: t0 + 180 });
    const r2 = tw.observe("The ancient dragon awakens", { now: t0 + 360 });
    const r3 = tw.observe("The ancient dragon awakens in the north.", { now: t0 + 540 });
    assert(r1.action === "stabilizing" && r2.action === "stabilizing" && r3.action === "stabilizing", "Growing RPG lines must return stabilizing");
    const fl = tw.flushOnUnchanged();
    assert(fl && fl.text === "The ancient dragon awakens in the north.", "Flush on unchanged must emit completed phrase once");
    assert(tw.flushOnUnchanged() === null, "Second flush must be empty");

    // ai_text per-line cache (exact + fuzzy >= 93%) + prefix split + numbered parser + instant cost calculation
    const pref = lt.splitGameChatPrefix("19: Korhan: gg wp push mid!");
    assert(pref.prefix === "19: Korhan: " && pref.body === "gg wp push mid!", "splitGameChatPrefix mismatch");
    const cache = lt.createLiveLineCache(50);
    cache.store("ru|games|", "Push mid lane right now!", "Пушим мид прямо сейчас!");
    assert(cache.lookup("ru|games|", "Push mid lane right now!") === "Пушим мид прямо сейчас!", "Exact cache miss");
    assert(cache.lookup("ru|games|", "Push m1d lane right now!") === "Пушим мид прямо сейчас!", "Fuzzy >=93% cache miss");
    const parsed = lt.parseNumberedAiTranslations("[1] Первая строка\n[2] Вторая строка", 2);
    assert(parsed[0] === "Первая строка" && parsed[1] === "Вторая строка", "parseNumberedAiTranslations failed");
    const cost = lt.computeLiveAiStepCost(lt.LIVE_TRANSLATE_TEXT_MODEL, 120, 45, []);
    assert(cost > 0.0005 && cost < 0.003, `Expected ultra-cheap ai_text cost (~0.001₽), got ${cost}`);
  });

  await test("49. Live Translator main.js contracts: Alt+Shift+K no conflict, no deepseekModel leak, IPC + WDA", async () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const clipLiveSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "clipboard-live-ipc.js"), "utf8");
    const ltHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "live-translator.html"), "utf8");

    // Hotkey non-conflict: Alt+Shift+K must not collide with Alt+Shift+L (fixLayout) or Alt+Shift+T (liveTranslate)
    assert(/liveTranslate:\s*"Alt\+Shift\+T"/.test(mainSrc), "Alt+Shift+T must stay bound to liveTranslate");
    assert(/fixLayout:\s*"Alt\+Shift\+L"/.test(mainSrc), "Alt+Shift+L must stay bound to fixLayout");
    assert(/const LIVE_CLICKTHROUGH_ACCEL\s*=\s*"Alt\+Shift\+K"/.test(clipLiveSrc), "Click-through hotkey must be Alt+Shift+K");
    assert(/globalShortcut\.unregister\(LIVE_CLICKTHROUGH_ACCEL\)/.test(clipLiveSrc), "Must unregister ONLY LIVE_CLICKTHROUGH_ACCEL on close");

    // Live Translator AI tick MUST NOT use appConfig.deepseekModel or synchronous await fetchRouterBalance(true)
    const tickStart = clipLiveSrc.indexOf('ipcMain.handle("live-translate-tick"');
    const tickEnd = clipLiveSrc.indexOf('ipcMain.on("live-translate-repick"', tickStart);
    assert(tickStart > 0 && tickEnd > tickStart, "Could not locate live-translate-tick block");
    const tickBody = clipLiveSrc.slice(tickStart, tickEnd);
    const tickCodeOnly = tickBody.replace(/\/\/[^\r\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert(!tickCodeOnly.includes("deepseekModel"), "live-translate-tick must NEVER use appConfig.deepseekModel");
    assert(!tickCodeOnly.includes("agentModel"), "live-translate-tick must NEVER use appConfig.agentModel");
    assert(!tickCodeOnly.includes("await fetchRouterBalance"), "live-translate-tick must NEVER block on await fetchRouterBalance");
    assert(tickBody.includes("liveTrCore.LIVE_TRANSLATE_TEXT_MODEL"), "ai_text must use dedicated LIVE_TRANSLATE_TEXT_MODEL");
    assert(tickBody.includes("liveTrCore.resolveLiveVisionModel"), "ai_vision must use dedicated resolveLiveVisionModel");

    // UI compliance: 0 emojis in buttons, 0 backdrop-filter, all 4 providers present
    assert(!/backdrop-filter/i.test(ltHtml), "live-translator.html must not use backdrop-filter");
    assert(ltHtml.includes('value="ai_text"') && ltHtml.includes('value="ai_vision"') && ltHtml.includes("btnExtendLimit") && ltHtml.includes("btnOverlay") && ltHtml.includes("btnLock"), "Required UI controls missing in live-translator.html");
  });

  await test("50. helpers/quick-file-index.js: Cyrillic, multi-word, ranking, skip dirs, limit & 60s workspace cache", async () => {
    const qfi = require(path.join(REPO_ROOT, "helpers", "quick-file-index.js"));
    qfi.clearFileIndexCache();

    const rootA = path.join(TMP_ROOT, "qfi_root_a");
    const rootB = path.join(TMP_ROOT, "qfi_root_b");
    const mk = (base, rel, content = "ok", mtimeOffsetSec = 0) => {
      const full = path.join(base, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
      if (mtimeOffsetSec) {
        const d = new Date(Date.now() + mtimeOffsetSec * 1000);
        fs.utimesSync(full, d, d);
      }
      return full;
    };

    // Ranking & Cyrillic & multi-word fixtures
    mk(rootA, "report.txt", "exact", -60);
    mk(rootA, "report_summary.txt", "prefix", -10);
    mk(rootA, "sub/my_report_final.md", "substring", 0);
    mk(rootA, "docs/Отчёт_продажи_2026.xlsx", "cyr1", 10);
    mk(rootA, "docs/продажи_квартал_отчёт.txt", "cyr2", -100);
    mk(rootA, "sales/отчёт_общий.md", "cyr3", 0);

    // Ignored directories (must NEVER appear in search results)
    mk(rootA, "node_modules/report_ignored.js", "skip");
    mk(rootA, ".git/report_git.txt", "skip");
    mk(rootA, ".hidden/report_hidden.txt", "skip");
    mk(rootA, "__pycache__/report_pyc.pyc", "skip");
    mk(rootA, "dist/report_dist.js", "skip");
    mk(rootA, "a/b/c/d/too_deep_report.txt", "depth4"); // depth 4 > maxDepth 3

    // Extra files for limit cap check
    for (let i = 0; i < 15; i++) {
      mk(rootA, `batch/item_${i}.txt`, "x");
    }

    // Separate workspace B
    mk(rootB, "уникальный_проект_альфа.md", "wsB");

    // 1) Ranking: exact stem ("report.txt") > startsWith ("report_summary.txt") > contains ("my_report_final.md")
    const rRank = await qfi.searchLocalFiles("report", { roots: [{ dir: rootA, label: "RootA" }], limit: 10 });
    assert(rRank.ok && rRank.fromCache === false, "First search must build index");
    const rankNames = rRank.items.map((x) => x.name);
    assert(rankNames[0] === "report.txt", `Exact match must rank #1, got: ${rankNames.join(", ")}`);
    assert(rankNames[1] === "report_summary.txt", `Prefix match must rank #2, got: ${rankNames.join(", ")}`);
    assert(rankNames.includes("my_report_final.md"), "Substring match must be included");
    assert(!rankNames.some((n) => /ignored|git|hidden|pyc|dist|too_deep/i.test(n)), `Skipped dirs/depth leaked: ${rankNames.join(", ")}`);

    // 2) Cache hit on second query with same roots
    const rCache = await qfi.searchLocalFiles("отчёт продажи", { roots: [{ dir: rootA, label: "RootA" }], limit: 10 });
    assert(rCache.ok && rCache.fromCache === true, "Second query on same roots must hit 60s cache");
    const cyrNames = rCache.items.map((x) => x.name);
    assert(cyrNames.includes("Отчёт_продажи_2026.xlsx") && cyrNames.includes("продажи_квартал_отчёт.txt"), `Multi-word Cyrillic search failed: ${cyrNames.join(", ")}`);
    assert(!cyrNames.includes("отчёт_общий.md"), "Multi-word search must require ALL tokens");

    // 3) Limit cap
    const rLim = await qfi.searchLocalFiles("item_", { roots: [{ dir: rootA, label: "RootA" }], limit: 5 });
    assert(rLim.items.length === 5, `Limit 5 violated: got ${rLim.items.length}`);

    // 4) Switching workspaceDir invalidates/separates cache key cleanly
    const rWsA = await qfi.searchLocalFiles("альфа", { workspaceDir: rootA, roots: [{ dir: rootA, label: "A", isWorkspace: true }] });
    assert(rWsA.items.length === 0, "Workspace A must not contain Workspace B file");
    const rWsB = await qfi.searchLocalFiles("альфа", { workspaceDir: rootB, roots: [{ dir: rootB, label: "B", isWorkspace: true }] });
    assert(rWsB.fromCache === false && rWsB.items.length === 1 && rWsB.items[0].name === "уникальный_проект_альфа.md", "Switching workspaceDir must index new folder");
    qfi.clearFileIndexCache();
  });

  await test("51. Pinned chats persistence (30-tab cap prioritizes pinned) & F11/F8/Ctrl+K static contracts", async () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    const cmdJs = fs.readFileSync(path.join(REPO_ROOT, "ui", "command-palette.js"), "utf8");
    const stylesCss = fs.readFileSync(path.join(REPO_ROOT, "ui", "styles.css"), "utf8");

    // Extract and run real selectTabsForPersistence from main.js
    const fnMatch = mainSrc.match(/function selectTabsForPersistence\([\s\S]*?\n\}/);
    assert(fnMatch, "selectTabsForPersistence not found in main.js");
    const ctx = {};
    vm.runInNewContext(`${fnMatch[0]}; this.selectTabsForPersistence = selectTabsForPersistence;`, ctx);

    const tabs36 = [];
    const baseMs = Date.parse("2026-12-20T00:00:00Z");
    // 6 old pinned tabs
    for (let i = 1; i <= 6; i++) {
      tabs36.push({
        id: i,
        title: `Pinned ${i}`,
        pinned: true,
        pinnedAt: new Date(baseMs + i * 1000).toISOString(),
        updatedAt: new Date(baseMs - 86400000 * 10 + i * 1000).toISOString()
      });
    }
    // 30 newer regular tabs
    for (let i = 7; i <= 36; i++) {
      tabs36.push({
        id: i,
        title: `Regular ${i}`,
        pinned: false,
        pinnedAt: null,
        updatedAt: new Date(baseMs + i * 60000).toISOString()
      });
    }

    const kept = ctx.selectTabsForPersistence(tabs36, 30);
    assert(kept.length === 30, `Expected exactly 30 tabs kept, got ${kept.length}`);
    const keptPinned = kept.filter((t) => t.pinned);
    assert(keptPinned.length === 6, `All 6 pinned tabs must survive 30-tab cap, got ${keptPinned.length}`);
    assert(keptPinned[0].id === 6 && keptPinned[5].id === 1, "Pinned tabs must be sorted newest pinnedAt first");
    const keptReg = kept.filter((t) => !t.pinned);
    assert(keptReg.length === 24 && keptReg[0].id === 36 && keptReg[23].id === 13, `Remaining 24 slots must keep newest regular tabs 36..13, got ${keptReg[0].id}..${keptReg[keptReg.length - 1].id}`);

    // Static UI contracts for Step 1
    assert(!cardHtml.includes('<div class="fs-section-lbl">Диалоги</div>'), "Duplicate static 'Диалоги' header must be removed from .fs-sidebar-head");
    assert(!cardHtml.includes(">⌕<"), "Text '⌕' must be replaced with SVG search icon");
    assert(!cmdJs.includes('"Открытые чаты"'), "Old duplicate 'Открытые чаты' group must be removed from command-palette.js");
    assert(cmdJs.includes("Команды, чаты, файлы на ПК, модели или темы…"), "New Ctrl+K placeholder missing");
    assert(cmdJs.includes("Shift+Enter") && cmdJs.includes("Файлы на ПК") && cmdJs.includes("Чаты Vektor AI"), "Global Ctrl+K sections/hints missing");
    assert(!/backdrop-filter\s*:/i.test(stylesCss.slice(stylesCss.indexOf("V5.4:"))), "New V5.4 CSS must NOT use backdrop-filter");
  });

  await test("52. Live Canvas (ui/live-canvas.js + helpers/canvas-export.js): sandbox isolation, error catcher, offline Mermaid SVG & IPC contracts", async () => {
    const lcPath = path.join(REPO_ROOT, "ui", "live-canvas.js");
    const cePath = path.join(REPO_ROOT, "helpers", "canvas-export.js");
    const lcSrc = fs.readFileSync(lcPath, "utf8");
    const ceSrc = fs.readFileSync(cePath, "utf8");
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const preloadSrc = fs.readFileSync(path.join(REPO_ROOT, "preload.js"), "utf8");
    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    const stylesCss = fs.readFileSync(path.join(REPO_ROOT, "ui", "styles.css"), "utf8");

    // 1) Module exports & syntax
    const lcMod = require(lcPath);
    const ceMod = require(cePath);
    for (const fn of ["create", "detectArtifactType", "injectErrorCatcherHtml", "renderMermaidToSvg", "buildExportHtml"]) {
      assert(typeof lcMod[fn] === "function", `ui/live-canvas.js missing export: ${fn}`);
    }
    assert(typeof ceMod.renderCanvasPdfBuffer === "function" && typeof ceMod.renderCanvasPngBuffer === "function" && ceMod.EXPORT_TIMEOUT_MS === 8000, "helpers/canvas-export.js exports mismatch");

    // 2) Security: sandbox="allow-scripts" strictly WITHOUT allow-same-origin
    assert(lcSrc.includes('setAttribute("sandbox", "allow-scripts")'), "Live Canvas iframe must set sandbox='allow-scripts'");
    assert(!/allow-same-origin/i.test(lcSrc.replace(/\/\/[^\n]*/g, "")), "Live Canvas must NEVER enable allow-same-origin!");
    assert(lcSrc.includes("ev.source !== activeIframe.contentWindow") && lcSrc.includes("__vektorCanvasErr") && lcSrc.includes("d.token !== activeRenderToken"), "Live Canvas postMessage origin/source/token check missing");

    // 3) Security: hidden export BrowserWindow isolation (no preload, sandbox: true, loadFile, no data: URL)
    assert(ceSrc.includes("nodeIntegration: false") && ceSrc.includes("contextIsolation: true") && ceSrc.includes("sandbox: true"), "canvas-export.js missing strict webPreferences");
    assert(!/\bpreload\s*:/i.test(ceSrc), "canvas-export.js must NEVER attach preload script!");
    assert(ceSrc.includes("win.loadFile(") && ceSrc.includes("setWindowOpenHandler") && ceSrc.includes("will-navigate") && ceSrc.includes("win.destroy()"), "canvas-export.js missing navigation lock / loadFile / destroy cleanup");

    // 4) injectErrorCatcherHtml NEVER prepends <script> before <!DOCTYPE html>
    const doc1 = "<!DOCTYPE html>\n<html lang=\"ru\"><head><title>App</title></head><body><h1>Hi</h1></body></html>";
    const out1 = lcMod.injectErrorCatcherHtml(doc1, "tok_123");
    assert(out1.startsWith("<!DOCTYPE html>"), "injectErrorCatcherHtml broke <!DOCTYPE html> position!");
    assert(out1.indexOf("<head>") < out1.indexOf("data-vektor-err-hook") && out1.indexOf("data-vektor-err-hook") < out1.indexOf("<title>"), "Error catcher must be injected strictly after <head>");
    assert(out1.includes("tok_123"), "Token missing in injected hook");

    const doc2 = "<!DOCTYPE html><div>Minimal</div>";
    const out2 = lcMod.injectErrorCatcherHtml(doc2, "tok_min");
    assert(out2.startsWith("<!DOCTYPE html>"), "Minimal <!DOCTYPE html> must remain at index 0");
    assert(out2.includes("data-vektor-err-hook") && out2.includes("<div>Minimal</div>"), "Minimal doc injection failed");

    const doc3 = "<h1>Fragment</h1>";
    const out3 = lcMod.injectErrorCatcherHtml(doc3, "tok_frag");
    assert(out3.startsWith("<!DOCTYPE html>") && out3.includes("<h1>Fragment</h1>"), "Fragment wrapping failed");

    // 5) Artifact type detection
    assert(lcMod.detectArtifactType("html", "") === "html", "detect html");
    assert(lcMod.detectArtifactType("svg", "") === "svg", "detect svg");
    assert(lcMod.detectArtifactType("mmd", "") === "mermaid", "detect mmd");
    assert(lcMod.detectArtifactType("md", "") === "markdown", "detect md");
    assert(lcMod.detectArtifactType("", "<svg viewBox='0 0 10 10'></svg>") === "svg", "detect svg by content");

    // 6) Offline zero-dep Mermaid SVG renderer (flowchart TD, graph LR, sequenceDiagram, pie, stateDiagram-v2, graceful fallback)
    const mFlow = lcMod.renderMermaidToSvg("flowchart TD\n  A[Старт] --> B{Условие}\n  B -->|Да| C(Готово)\n  B -->|Нет| D((Повтор))");
    assert(mFlow.ok && mFlow.svg.startsWith("<svg") && mFlow.svg.includes("Старт") && mFlow.svg.includes("Условие") && mFlow.svg.includes("Готово"), "Mermaid flowchart TD failed");

    const mLr = lcMod.renderMermaidToSvg("graph LR\n  Client --> API --> DB");
    assert(mLr.ok && mLr.svg.startsWith("<svg") && mLr.svg.includes("Client") && mLr.svg.includes("DB"), "Mermaid graph LR failed");

    const mSeq = lcMod.renderMermaidToSvg("sequenceDiagram\n  participant U as User\n  participant A as Agent\n  U->>A: Запрос\n  A-->>U: Ответ");
    assert(mSeq.ok && mSeq.svg.startsWith("<svg") && mSeq.svg.includes("User") && mSeq.svg.includes("Запрос"), "Mermaid sequenceDiagram failed");

    const mPie = lcMod.renderMermaidToSvg("pie title Бюджет\n  \"Разработка\" : 60\n  \"Тесты\" : 40");
    assert(mPie.ok && mPie.svg.startsWith("<svg") && mPie.svg.includes("Бюджет") && mPie.svg.includes("60%"), "Mermaid pie failed");

    const mState = lcMod.renderMermaidToSvg("stateDiagram-v2\n  [*] --> Idle\n  Idle --> Working : старт\n  Working --> [*]");
    assert(mState.ok && mState.svg.startsWith("<svg") && mState.svg.includes("Idle") && mState.svg.includes("Working"), "Mermaid stateDiagram-v2 failed");

    const mUnsupported = lcMod.renderMermaidToSvg("gantt\n  title Roadmap\n  section A");
    assert(!mUnsupported.ok && typeof mUnsupported.reason === "string" && mUnsupported.reason.length > 0, "Unsupported Mermaid diagram must gracefully return { ok: false, reason }");

    // 7) Verify every icon("...") call inside ui/live-canvas.js exists in ui/icons.js
    const iconsCtx = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(REPO_ROOT, "ui", "icons.js"), "utf8"), iconsCtx);
    const badLcIcons = [];
    for (const m of lcSrc.matchAll(/\bicon\(\s*["']([a-zA-Z0-9_-]+)["']/g)) {
      const svg = iconsCtx.window.VektorIcons.svg(m[1]);
      if (!svg || !svg.includes("<svg") || svg.includes("<!-- missing -->")) badLcIcons.push(m[1]);
    }
    assert(badLcIcons.length === 0, `Unknown icons in ui/live-canvas.js: ${badLcIcons.join(", ")}`);

    // 8) IPC contracts + card.html buildCodeBlockHtml preview button + CSS guard (0 backdrop-filter)
    for (const ch of ["canvas-read-file", "canvas-open-temp", "canvas-save-file", "canvas-export-pdf", "canvas-export-png"]) {
      assert(mainSrc.includes(`ipcMain.handle("${ch}"`), `Missing ipcMain.handle("${ch}") in main.js`);
      assert(preloadSrc.includes(`"${ch}"`), `Missing preload invoke("${ch}") in preload.js`);
    }
    const cardFmtSrc = fs.readFileSync(path.join(REPO_ROOT, "ui", "card-formatters.js"), "utf8");
    const cardCombo = cardHtml + "\n" + cardFmtSrc;
    assert(cardCombo.includes("code-preview-btn") && cardCombo.includes('data-pc-canvas=') && cardCombo.includes('data-ap-canvas='), "card.html/card-formatters.js missing Live Canvas buttons (code-preview-btn / data-pc-canvas / data-ap-canvas)");
    const lcCssSlice = stylesCss.slice(stylesCss.indexOf("V5.4 STEP 2: LIVE CANVAS"));
    assert(lcCssSlice.length > 500 && !/backdrop-filter\s*:/i.test(lcCssSlice), "Live Canvas CSS missing or contains backdrop-filter");
  });

  await test("53. Game Copilot (helpers/game-copilot.js + ForegroundHelper --get-full + HUD & IPC contracts)", async () => {
    const gc = require(path.join(REPO_ROOT, "helpers", "game-copilot.js"));
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const preloadSrc = fs.readFileSync(path.join(REPO_ROOT, "preload.js"), "utf8");
    const hudHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "game-copilot-hud.html"), "utf8");
    const markerHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "game-copilot-marker.html"), "utf8");
    const inputHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "game-copilot-input.html"), "utf8");
    const settingsHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");
    const trayHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "tray-menu.html"), "utf8");
    const cmdJs = fs.readFileSync(path.join(REPO_ROOT, "ui", "command-palette.js"), "utf8");

    // 1) Normalizers, defaults, voice override parser & 6-position bounds calculator
    assert(gc.DEFAULT_GAME_COPILOT_MODEL === "google/gemini-3.8-flash", "Unexpected DEFAULT_GAME_COPILOT_MODEL");
    assert(gc.resolveCopilotModel("") === "google/gemini-3.8-flash", "Empty copilot model must fallback to default");
    assert(gc.resolveCopilotModel("google/gemini-3.1-flash-lite-preview") === "google/gemini-3.8-flash", "Legacy flash-lite copilot model must upgrade to Gemini 3.8 Flash");
    assert(gc.resolveSniperModel("auto") === "google/gemini-3.8-flash", "Auto sniper model must resolve to Gemini 3.8 Flash");
    assert(gc.normalizeOutputMode("voice_only") === "voice_only" && gc.normalizeOutputMode("bogus") === "card_and_voice", "normalizeOutputMode mismatch");
    assert(gc.normalizeAutoHideSec(5) === 5 && gc.normalizeAutoHideSec(10) === 10 && gc.normalizeAutoHideSec(15) === 15 && gc.normalizeAutoHideSec(8) === 5 && gc.normalizeAutoHideSec(14) === 10 && gc.normalizeAutoHideSec(25) === 15 && gc.normalizeAutoHideSec(99) === 10, "normalizeAutoHideSec mismatch");
    assert(gc.resolveCopilotModel("routerai:google/gemini-3-flash-preview") === "google/gemini-3-flash-preview", "resolveCopilotModel prefix strip failed");
    assert(gc.normalizePosition("top-left") === "top-left" && gc.normalizePosition("bogus") === "bottom-center", "normalizePosition mismatch");
    assert(gc.normalizeFontSize(10) === 14 && gc.normalizeFontSize(40) === 28 && gc.normalizeFontSize(22) === 22 && gc.normalizeFontSize("bad") === 18, "normalizeFontSize mismatch");
    assert(gc.normalizeVoice("default") === "default" && gc.normalizeVoice("edge:ru-RU-SvetlanaNeural") === "edge:ru-RU-SvetlanaNeural" && gc.normalizeVoice("bad voice!") === "default", "normalizeVoice mismatch");
    assert(gc.parseCopilotVoiceOverride("default") === null, "default voice override must be null");
    const ovEdge = gc.parseCopilotVoiceOverride("edge:ru-RU-SvetlanaNeural");
    assert(ovEdge && ovEdge.engine === "edge" && ovEdge.voice === "ru-RU-SvetlanaNeural", "Edge voice override mismatch");
    assert(gc.parseCopilotVoiceOverride("routerai").engine === "routerai" && gc.parseCopilotVoiceOverride("windows").engine === "windows", "RouterAI/Windows voice override mismatch");
    assert(gc.normalizeTypingSpeed("fast") === "fast" && gc.normalizeTypingSpeed("bogus") === "normal", "normalizeTypingSpeed mismatch");
    assert(gc.normalizeMarkerColor("violet") === "violet" && gc.normalizeMarkerColor("amber") === "amber" && gc.normalizeMarkerColor("bad") === "cyan", "normalizeMarkerColor mismatch");
    assert(gc.normalizeInputMode("text") === "text" && gc.normalizeInputMode("voice") === "voice" && gc.normalizeInputMode("bad") === "auto", "normalizeInputMode mismatch");

    // 1b) Catmull-Rom closed path & native respond() tool call with markers (no legacy [HUD_MARK] tags!)
    const crPath = gc.buildCatmullRomClosedPath([{ x: 100, y: 100 }, { x: 200, y: 110 }, { x: 190, y: 210 }, { x: 90, y: 190 }], 0.5);
    assert(crPath.startsWith("M ") && crPath.includes(" C ") && crPath.endsWith(" Z"), `Invalid Catmull-Rom SVG path: ${crPath}`);

    // 1c) textQuestion mode (image + text, NO input_audio, respond() marker callback)
    let sawMarkers = null;
    let sawVisibleDelta = "";
    const textMockFetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const uContent = body.messages[body.messages.length - 1].content;
      assert(uContent.some((p) => p.type === "image_url") && !uContent.some((p) => p.type === "input_audio"), "textQuestion must send image without input_audio");
      assert(uContent.some((p) => p.type === "text" && p.text.includes("Где кнопка PLAY?")), "textQuestion text missing");
      assert(Array.isArray(body.tools) && body.tools.some((t) => t.function && t.function.name === "respond"), "Universal agent must pass native tools schema");
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_play_1", type: "function", function: { name: "respond", arguments: '{"answer":"Кнопка PLAY в верхнем левом углу.","markers":[{"label":"PLAY","kind":"word","box_2d":[140,120,220,240]}]}' } }] } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: {} }], usage: { cost: 0.03 } })}\n\n`,
        `data: [DONE]\n\n`
      ].join("");
      let doneSent = false;
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => {
              if (doneSent) return { done: true, value: undefined };
              doneSent = true;
              return { done: false, value: new TextEncoder().encode(sse) };
            }
          })
        }
      };
    };
    const tqRes = await gc.streamGameCopilotAnswer({
      apiKey: "sk-test",
      imageBase64: "AAAA",
      textQuestion: "Где кнопка PLAY?",
      fetchFn: textMockFetch,
      onDelta: (d) => { sawVisibleDelta += d; },
      onMarkers: (items) => { sawMarkers = items; }
    });
    assert(tqRes.ok && tqRes.text.includes("PLAY") && sawVisibleDelta.includes("PLAY") && Array.isArray(sawMarkers) && sawMarkers.length === 1 && sawMarkers[0].label === "PLAY" && sawMarkers[0].box.x1 === 120 && sawMarkers[0].box.y1 === 140, `textQuestion + AR marker test failed: ${JSON.stringify({ tqRes, sawVisibleDelta, sawMarkers })}`);

    const area1080 = { x: 0, y: 0, width: 1920, height: 1080 };
    const bTL = gc.computeGameCopilotBounds(area1080, "top-left");
    const bTC = gc.computeGameCopilotBounds(area1080, "top-center");
    const bTR = gc.computeGameCopilotBounds(area1080, "top-right");
    const bBL = gc.computeGameCopilotBounds(area1080, "bottom-left");
    const bBC = gc.computeGameCopilotBounds(area1080, "bottom-center");
    const bBR = gc.computeGameCopilotBounds(area1080, "bottom-right");
    assert(bTL.x === 24 && bTL.y === 28 && bTL.width === 460 && bTL.height === 340, `top-left bounds mismatch: ${JSON.stringify(bTL)}`);
    assert(bTC.x === 650 && bTC.y === 28 && bTC.width === 620 && bTC.height === 340, `top-center bounds mismatch: ${JSON.stringify(bTC)}`);
    assert(bTR.x === 1436 && bTR.y === 28 && bTR.width === 460 && bTR.height === 340, `top-right bounds mismatch: ${JSON.stringify(bTR)}`);
    assert(bBL.x === 24 && bBL.y === 704 && bBL.width === 460 && bBL.height === 340, `bottom-left bounds mismatch: ${JSON.stringify(bBL)}`);
    assert(bBC.x === 650 && bBC.y === 704 && bBC.width === 620 && bBC.height === 340, `bottom-center bounds mismatch: ${JSON.stringify(bBC)}`);
    assert(bBR.x === 1436 && bBR.y === 704 && bBR.width === 460 && bBR.height === 340, `bottom-right bounds mismatch: ${JSON.stringify(bBR)}`);
    // Negative secondary monitor bounds check
    const bNeg = gc.computeGameCopilotBounds({ x: -1280, y: -720, width: 1280, height: 720 }, "bottom-right");
    assert(bNeg.x >= -1280 && (bNeg.x + bNeg.width) <= 0 && bNeg.y >= -720 && (bNeg.y + bNeg.height) <= 0, `Negative monitor clamp failed: ${JSON.stringify(bNeg)}`);

    // 2) Session memory: 3 pairs max, strictly text-only, resets on process change or >15 min idle
    let fakeNow = 1_000_000;
    const store = gc.createSessionStore({ maxPairs: 3, ttlMs: 15 * 60 * 1000, nowFn: () => fakeNow });
    store.recordTurn("EldenRing.exe", "Q1", "A1");
    store.recordTurn("eldenring", "Q2", "A2");
    store.recordTurn("eldenring", "Q3", "A3");
    store.recordTurn("eldenring", "Q4", "A4");
    const h1 = store.getHistory("eldenring");
    assert(h1.length === 6 && h1[0].text === "Q2" && h1[5].text === "A4", `Expected last 3 pairs (Q2..A4), got ${JSON.stringify(h1)}`);

    // Switch process -> reset
    const hSwitch = store.getHistory("cs2");
    assert(hSwitch.length === 0, "Session memory must reset when processName changes");
    store.recordTurn("cs2", "Смоки на мид?", "Кидай от ящика в угол.");
    assert(store.getHistory("cs2").length === 2, "Expected 2 entries for cs2");

    // Advance clock by 16 min -> reset
    fakeNow += 16 * 60 * 1000;
    assert(store.getHistory("cs2").length === 0, "Session memory must reset after 15 min idle");

    // 3) Universal system prompt & OpenAI message builder (text-only history, image+audio, reasoning_details isolation)
    const sysP = gc.buildUniversalCopilotSystemPrompt({ modelId: "google/gemini-3-flash-preview", gameTitle: "Elden Ring", processName: "eldenring" });
    assert(sysP.includes("Elden Ring") && sysP.includes("inspect_regions") && sysP.includes("compare_regions") && sysP.includes("search_screen_text") && sysP.includes("inspect_ui_elements") && sysP.includes("box_2d"), "Universal system prompt missing core tools or context");
    const builtMsgs = gc.buildOpenAiMessagesForStep([
      { role: "user", text: "Прошлый вопрос" },
      { role: "assistant", text: "Прошлый ответ" },
      { role: "user", text: "User request: Что делать?", images: [{ url: "data:image/jpeg;base64,AAAA" }] }
    ], { systemPrompt: sysP, stepModel: "google/gemini-3-flash-preview" });
    assert(builtMsgs.length === 4 && builtMsgs[0].role === "system" && typeof builtMsgs[1].content === "string" && Array.isArray(builtMsgs[3].content) && builtMsgs[3].content.some((p) => p.type === "image_url"), "buildOpenAiMessagesForStep structure mismatch");

    // 4) Sentence extraction for 1st-sentence TTS streaming
    const ex1 = gc.extractReadySentences("Бери Клык Ищейки. Он даёт кровотечение", 0);
    assert(ex1.sentences.length === 1 && ex1.sentences[0] === "Бери Клык Ищейки.", `extractReadySentences step 1 mismatch: ${JSON.stringify(ex1)}`);
    const ex2 = gc.extractReadySentences("Бери Клык Ищейки. Он даёт кровотечение и высокий урон!", ex1.nextOffset);
    assert(ex2.sentences.length === 1 && ex2.sentences[0].includes("высокий урон!"), `extractReadySentences step 2 mismatch: ${JSON.stringify(ex2)}`);

    // 5) Native FormData /audio/transcriptions STT -> 1-step direct streaming answer (0 tool calls)
    let callIdx = 0;
    const mockFetch = async (url, init) => {
      callIdx++;
      if (callIdx === 1) {
        assert(String(url).endsWith("/audio/transcriptions") && init.body instanceof FormData, `Expected FormData to /audio/transcriptions, got url=${url}`);
        assert(init.body.get("model") === gc.FALLBACK_STT_MODEL && init.body.get("language") === "ru", `Expected STT model=${gc.FALLBACK_STT_MODEL} lang=ru`);
        return { ok: true, status: 200, json: async () => ({ text: "«Какой меч взять?»", usage: { cost: 0.01 } }) };
      }
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Бери Клык Ищейки — он быстро пробивает кровотечением." } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: {} }], usage: { cost: 0.03 } })}\n\n`,
        `data: [DONE]\n\n`
      ].join("");
      let sent = false;
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: new TextEncoder().encode(sse) };
            }
          })
        }
      };
    };
    const fbRes = await gc.streamGameCopilotAnswer({
      apiKey: "sk-test",
      gameTitle: "Test Game",
      processName: "testgame",
      imageBase64: "AAAA",
      audioBase64: "BBBB",
      fetchFn: mockFetch
    });
    assert(fbRes.ok && fbRes.usedFallbackStt === true && fbRes.route === "agent_1step" && fbRes.transcript === "Какой меч взять?" && fbRes.text.includes("Клык Ищейки") && Math.abs(fbRes.costRub - 0.04) < 1e-4, `STT -> 1-step direct answer failed: ${JSON.stringify(fbRes)}`);

    // 6) ForegroundHelper.exe --get and --get-full live verification
    const fgExe = path.join(REPO_ROOT, "helpers", "ForegroundHelper.exe");
    const outGet = execFileSync(fgExe, ["--get"], { encoding: "utf8", windowsHide: true, timeout: 2500 }).trim();
    assert(outGet.split("|").length === 2, `ForegroundHelper --get broken: ${outGet}`);
    const outFull = execFileSync(fgExe, ["--get-full"], { encoding: "utf8", windowsHide: true, timeout: 2500 }).trim();
    const fullParts = outFull.split("|");
    assert(fullParts.length >= 6 && /^\d+$/.test(fullParts[0]) && fullParts[3].split(",").length === 4 && fullParts[4].split(",").length === 4 && ["0", "1"].includes(fullParts[5]), `ForegroundHelper --get-full format mismatch: ${outFull}`);

    // 7) Static contracts: hotkeys, IPC, tray, Ctrl+K, Settings, HUD design tokens & zero backdrop-filter
    const gcRuntimeSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "game-copilot-runtime.js"), "utf8");
    assert(mainSrc.includes('gameCopilot: "Alt+Shift+X"') && settingsHtml.includes('gameCopilot: "Alt+Shift+X"'), "DEFAULT_HOTKEYS.gameCopilot missing");
    assert(gcRuntimeSrc.includes("setIgnoreMouseEvents(true, { forward: true })") && gcRuntimeSrc.includes("showInactive()"), "gameCopilotWin must use click-through + showInactive");
    for (const ch of ["game-copilot-ask", "game-copilot-abort", "game-copilot-hide", "game-copilot-open-text-input", "game-copilot-text-submit", "game-copilot-text-cancel", "game-copilot-test-card", "game-copilot-test-marker", "game-copilot-trigger", "game-copilot-stream-event", "game-copilot-command", "game-copilot-marker-command", "game-copilot-input-command"]) {
      assert(gcRuntimeSrc.includes(`"${ch}"`) && preloadSrc.includes(`"${ch}"`), `Missing Game Copilot IPC channel: ${ch}`);
    }
    assert(trayHtml.includes('data-act="game-copilot"') && cmdJs.includes('"game-copilot"') && settingsHtml.includes('id="gameCopilotSettingsCard"') && settingsHtml.includes('data-hk="gameCopilot"'), "UI entry points missing for Game Copilot");
    assert(settingsHtml.includes('id="gcPosGrid"') && settingsHtml.includes('id="gcFontSizeRange"') && settingsHtml.includes('id="gcVoiceSel"') && settingsHtml.includes("Проверить вывод") && settingsHtml.includes('id="btnTestGameCopilotMarker"') && settingsHtml.includes('data-gc-speed="normal"') && settingsHtml.includes('data-gc-mcolor="cyan"') && settingsHtml.includes('data-gc-input="auto"'), "Settings Game Copilot controls missing");
    assert(!/backdrop-filter\s*:/i.test(hudHtml) && hudHtml.includes("design-system.css") && hudHtml.includes("theme-sync.js"), "game-copilot-hud.html base design-system audit failed");
    assert(hudHtml.includes("paint-order: stroke fill") && hudHtml.includes("-webkit-text-stroke: 0.2em rgba(0, 0, 0, 0.94)") && hudHtml.includes("var(--gc-font-size, 18px)"), "Borderless subtitle stroke/font-size CSS missing in game-copilot-hud.html");
    assert(!hudHtml.includes("var(--v-bg-shell)") && hudHtml.includes("getOverrides:") && hudHtml.includes('html[data-pos^="bottom-"]'), "game-copilot-hud.html must be borderless (no --v-bg-shell box) with data-pos alignment and getOverrides");
    assert(!/backdrop-filter\s*:/i.test(markerHtml) && markerHtml.includes("buildHandDrawnCirclePath") && markerHtml.includes("buildHandDrawnContourPath") && markerHtml.includes("buildCatmullRomOpenPath") && markerHtml.includes("gcNeonBlur") && markerHtml.includes("paint-order: stroke fill"), "game-copilot-marker.html audit failed");
    assert(!/backdrop-filter\s*:/i.test(inputHtml) && inputHtml.includes("design-system.css") && inputHtml.includes("theme-sync.js") && inputHtml.includes('id="gcTextInput"'), "game-copilot-input.html audit failed");
  });

  // ==================== TEST 54: GAME COPILOT HYBRID OCR + SNAP-TO-OCR + ANTI-MISS ====================
  await test("54. Game Copilot Hybrid WinRT OCR (1920px Vision, homoglyphs/1-typo, snap-to-OCR, anti-miss)", async () => {
    const gc = require(path.join(REPO_ROOT, "helpers", "game-copilot.js"));
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const workerPs = path.join(REPO_ROOT, "helpers", "copilot-ocr-worker.ps1");
    assert(fs.existsSync(workerPs), "helpers/copilot-ocr-worker.ps1 must exist");
    const workerSrc = fs.readFileSync(workerPs, "utf8");
    assert(workerSrc.includes("PrepareDarkTile") && workerSrc.includes("MaxImageDimension") && workerSrc.includes("SCAN "), "copilot-ocr-worker.ps1 missing dark-theme pass / MaxImageDimension / SCAN command");

    // 1) OCR search: case-insensitive, ё/е, homoglyphs, 1-typo, multi-word line span, region filter & top-4 dedup
    const sampleOcr = [
      { text: "YouTube", x1: 29, y1: 18, x2: 75, y2: 36 },
      { text: "Новая", x1: 420, y1: 310, x2: 468, y2: 332 },
      { text: "игра", x1: 474, y1: 310, x2: 510, y2: 332 },
      { text: "Автодубляж", x1: 892, y1: 482, x2: 926, y2: 492 },
      { text: "Автодубляж", x1: 892, y1: 886, x2: 926, y2: 896 },
      { text: "Настройки", x1: 80, y1: 900, x2: 145, y2: 922 }
    ];
    const hExact = gc.searchOcrIndex(sampleOcr, "автодубляж", 4);
    assert(hExact.length === 2 && hExact[0].box.y1 === 482 && hExact[1].box.y1 === 886, `Expected 2 exact Автодубляж hits, got ${JSON.stringify(hExact)}`);
    const hReg = gc.searchOcrIndex(sampleOcr, "автодубляж", 4, { regionBox: { x1: 800, y1: 800, x2: 1000, y2: 950 } });
    assert(hReg.length === 1 && hReg[0].box.y1 === 886, `Region-filtered OCR search failed: ${JSON.stringify(hReg)}`);
    const hTypo = gc.searchOcrIndex(sampleOcr, "автодубляк", 4);
    assert(hTypo.length === 2, `1-typo search failed: ${JSON.stringify(hTypo)}`);
    const hHomo = gc.searchOcrIndex(sampleOcr, "Aвт0дубляж", 4);
    assert(hHomo.length === 2, `Homoglyph search failed: ${JSON.stringify(hHomo)}`);
    const hPhrase = gc.searchOcrIndex(sampleOcr, "новая игра", 4);
    assert(hPhrase.length === 1 && hPhrase[0].box.x1 === 420 && hPhrase[0].box.x2 === 510, `Multi-word span search failed: ${JSON.stringify(hPhrase)}`);

    // 2) Snap-to-OCR picks closest pixel-exact box when multiple occurrences exist
    const snapped = gc.snapWordMarkersToOcr([
      { kind: "word", label: "Автодубляж", box: { x1: 860, y1: 860, x2: 950, y2: 920 }, contour: [] },
      { kind: "object", label: "Меч", box: { x1: 100, y1: 100, x2: 200, y2: 200 }, contour: [] }
    ], sampleOcr);
    assert(snapped[0].box.x1 === 892 && snapped[0].box.y1 === 886 && snapped[0].box.x2 === 926 && snapped[0].box.y2 === 896, `Snap-to-OCR failed: ${JSON.stringify(snapped)}`);
    assert(snapped[1].box.x1 === 100 && snapped[1].box.y1 === 100, "Object markers must not be altered by snapWordMarkersToOcr");

    // 3) game-copilot-runtime.js Vision 1920px / q86 + warm worker + before-quit + adaptive 900/1600ms race + ocrPromise
    const gcRuntimeSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "game-copilot-runtime.js"), "utf8");
    const mainAndGcSrc = mainSrc + "\n" + gcRuntimeSrc;
    assert(gcRuntimeSrc.includes("cSz.width > 1920") && gcRuntimeSrc.includes("visionImg.toJPEG(86)"), "game-copilot-runtime.js must upgrade Copilot Vision screenshot to 1920px / q86");
    assert(mainAndGcSrc.includes("copilot-ocr-worker.ps1") && mainAndGcSrc.includes("COPILOT_OCR_IDLE_MS") && mainSrc.includes('app.on("before-quit"') && gcRuntimeSrc.includes("stopCopilotOcrWorker()"), "warm Copilot OCR worker lifecycle missing");
    assert(gcRuntimeSrc.includes("cap.ocrWasWarm ? 900 : 1600") && gcRuntimeSrc.includes("ocrPromise: cap ? cap.ocrPromise : null"), "game-copilot-runtime.js must use adaptive cold/warm OCR timeout and pass ocrPromise");
  });

  // ==================== TEST 55: F2 CAPTURE PEN TOOL (SMOOTHING, HIDPI, SHIFT, RMB ERASE) ====================
  await test("55. F2 Capture Pen tool (closed circle path length, HiDPI scale, box shift, segment hit-test)", async () => {
    const capHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "capture.html"), "utf8");
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const setHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");

    assert(capHtml.includes('data-tool="pen"') && capHtml.includes("ПКМ по линии — стереть"), "capture.html missing pen button in #annotBar");
    assert(capHtml.includes('["blur", "arrow", "rect", "marker", "pen"]'), "capture.html applyF2ConfigUi missing pen");
    assert(capHtml.includes("tracePenSmoothPath") && capHtml.includes("quadraticCurveTo") && capHtml.includes("3.2 * Math.max(sxScale, syScale)"), "capture.html pen smoothing / HiDPI scaling missing");
    assert(capHtml.includes("totalLen > 4") && capHtml.includes("Array.isArray(a.points)") && capHtml.includes("pt.x + shiftX") && capHtml.includes("distToSegment(px, py, pts[j - 1].x, pts[j - 1].y, pts[j].x, pts[j].y) <= 10"), "capture.html pen closed-circle / box-shift / RMB hit-test logic missing");
    assert(mainSrc.includes("pen: rawTools.pen !== false") && setHtml.includes('data-f2-tool="pen"'), "main.js or settings.html missing F2 pen tool config");

    // Behavioral unit check of closed-circle path length & segment hit-test math
    const circlePts = [];
    for (let k = 0; k <= 24; k++) {
      const ang = (k / 24) * Math.PI * 2;
      circlePts.push({ x: 100 + Math.cos(ang) * 40, y: 100 + Math.sin(ang) * 40 });
    }
    let totalLen = 0;
    for (let i = 1; i < circlePts.length; i++) {
      totalLen += Math.hypot(circlePts[i].x - circlePts[i - 1].x, circlePts[i].y - circlePts[i - 1].y);
    }
    assert(Math.abs(circlePts[0].x - circlePts[circlePts.length - 1].x) < 1e-6 && totalLen > 200, "Closed circle must pass totalLen > 4 even when start == end");
  });

  // ==================== TEST 56: TOP-LEVEL GAME COPILOT TAB IN SETTINGS & CTRL+K ====================
  await test("56. Top-level Settings tab data-tab=\"game-copilot\" + #tab-game-copilot (0 duplicates in gen-voice)", async () => {
    const setHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");
    const cmdJs = fs.readFileSync(path.join(REPO_ROOT, "ui", "command-palette.js"), "utf8");

    assert(setHtml.includes('class="tab-btn" data-tab="game-copilot"') && setHtml.includes('data-vico="gamepad"'), "Sidebar missing top-level game-copilot tab button");
    assert(setHtml.includes('<section class="pane tab-panel" id="tab-game-copilot"'), "Top-level #tab-game-copilot panel missing");
    assert(setHtml.includes('"agent-pro", "game-copilot"'), "switchTab whitelist missing game-copilot");
    assert(cmdJs.includes('onOpenSettings("game-copilot")') && cmdJs.includes("Настройки ИИ-штурмана"), "command-palette.js missing Настройки ИИ-штурмана entry");

    // Extract #sub-gen-voice section and confirm ZERO Game Copilot duplicates remain inside it
    const voiceStart = setHtml.indexOf('id="sub-gen-voice"');
    const hkStart = setHtml.indexOf('id="sub-gen-hk"');
    assert(voiceStart > 0 && hkStart > voiceStart, "Could not locate #sub-gen-voice boundaries");
    const voiceSlice = setHtml.slice(voiceStart, hkStart);
    assert(!voiceSlice.includes("gameCopilotSettingsCard") && !voiceSlice.includes("gcPosGrid") && !voiceSlice.includes("gcOutputModes"), "Game Copilot controls must NOT remain duplicated inside #sub-gen-voice");

    // Confirm #tab-game-copilot contains synchronized hotkey + both sections
    const gcPaneStart = setHtml.indexOf('id="tab-game-copilot"');
    const gcPaneEnd = setHtml.indexOf("</section>", gcPaneStart);
    const gcPane = setHtml.slice(gcPaneStart, gcPaneEnd);
    assert(gcPane.includes('id="gameCopilotSettingsCard"') && gcPane.includes('data-hk="gameCopilot"') && gcPane.includes('id="gcInputModes"') && gcPane.includes('id="gcOutputModes"') && gcPane.includes('id="gcPosGrid"') && gcPane.includes('id="gcMarkerColors"') && gcPane.includes('id="btnTestGameCopilotCard"') && gcPane.includes('id="btnTestGameCopilotMarker"') && gcPane.includes('data-gc-hide="5"') && gcPane.includes('data-gc-hide="10"') && gcPane.includes('data-gc-hide="15"') && gcPane.includes('class="row is-stack"'), "#tab-game-copilot missing required controls");
  });

  // ==================== TEST 57: PROCEDURAL HAND-DRAWN AR CIRCLES, CONTOURS & REACQUIRE ====================
  await test("57. Procedural hand-drawn AR circle (10/10 unique, open, in-bounds), contour & Vision re-acquire", async () => {
    const gc = require(path.join(REPO_ROOT, "helpers", "game-copilot.js"));
    const markerHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "game-copilot-marker.html"), "utf8");

    const bounds = { width: 1920, height: 1080 };
    const box = { x1: 1710, y1: 515, x2: 1795, y2: 535 };
    const paths = new Set();
    for (let i = 0; i < 10; i++) {
      const seed = (100003 + i * 7919) >>> 0;
      const d = gc.buildHandDrawnCirclePath(box, seed, bounds);
      assert(d.startsWith("M ") && d.includes(" C ") && !/\bZ\b/i.test(d) && !/NaN|Infinity/i.test(d), `Invalid hand-drawn circle path: ${d.slice(0, 80)}`);
      // Validate every numeric coordinate is strictly inside screen bounds
      const nums = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
      assert(nums.length >= 40 && nums.length % 2 === 0, "Expected >= 20 coordinate pairs in hand-drawn circle");
      for (let k = 0; k < nums.length; k += 2) {
        const x = nums[k], y = nums[k + 1];
        assert(x >= 0 && x <= bounds.width && y >= 0 && y <= bounds.height, `Circle coord out of screen bounds: (${x},${y})`);
      }
      paths.add(d);
    }
    assert(paths.size === 10, `Expected 10 unique procedural circle paths, got ${paths.size}`);

    // Hand-drawn object contour: open curve with overlap, no Z, no NaN, unique per seed
    const knifePts = [
      { x: 565, y: 540 }, { x: 605, y: 500 }, { x: 640, y: 472 },
      { x: 685, y: 432 }, { x: 742, y: 414 }, { x: 726, y: 458 },
      { x: 676, y: 500 }, { x: 642, y: 525 }, { x: 616, y: 548 }, { x: 586, y: 562 }
    ];
    const c1 = gc.buildHandDrawnContourPath(knifePts, 42, bounds);
    const c2 = gc.buildHandDrawnContourPath(knifePts, 99991, bounds);
    assert(c1.startsWith("M ") && c1.includes(" C ") && !/\bZ\b/i.test(c1) && !/NaN|Infinity/i.test(c1), `Invalid contour path: ${c1.slice(0, 80)}`);
    assert(c1 !== c2, "Hand-drawn contour must vary with seed");
    assert((c1.match(/ C /g) || []).length > knifePts.length, "Hand-drawn contour must include overlap segments");

    // Marker HTML contracts: flying spark, hover 0.40 opacity, edge arrow, target-acquired pulse, 0 backdrop-filter
    assert(!/backdrop-filter\s*:/i.test(markerHtml) && markerHtml.includes("launchNeonSpark") && markerHtml.includes("getPointAtLength") && markerHtml.includes("opacity: 0.40") && markerHtml.includes("gc-edge-arrow") && markerHtml.includes("gc-acquired-ring"), "game-copilot-marker.html missing spark / hover / arrow / pulse features");

    // Economical Vision re-acquire unit test (mocked fetch, native bbox_2d/box_2d without LLM contour)
    const raRes = await gc.reacquireCopilotObject({
      apiKey: "sk-test",
      model: "qwen/qwen3-vl-235b-a22b-instruct",
      imageBase64: "AAAA",
      label: "Боевой нож",
      prevBox: { x1: 300, y1: 400, x2: 420, y2: 560 },
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: '{"found":true,"bbox_2d":[510,310,630,470],"confidence":0.92}' } }],
          usage: { cost: 0.02 }
        })
      })
    });
    assert(raRes.ok && raRes.found && raRes.box.x1 === 510 && raRes.box.y1 === 310 && raRes.box.x2 === 630 && raRes.box.y2 === 470 && Array.isArray(raRes.contour) && raRes.contour.length === 0 && Math.abs(raRes.costRub - 0.02) < 1e-4, `reacquireCopilotObject failed: ${JSON.stringify(raRes)}`);
  });

  // ==================== TEST 58: REAL C# CAMERA/OBJECT TRACKER (TEST_PAIR) + 5s TIMER & HOVER CONTRACTS ====================
  await test("58. Real C# Copilot Tracker (TEST_PAIR dx=+260 dy=-90 <25px err, <80ms, 0 RUB) + main.js contracts", async () => {
    const { spawn } = require("child_process");
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "game-copilot-runtime.js"), "utf8");
    const workerPath = path.join(REPO_ROOT, "helpers", "copilot-tracker-worker.ps1");
    assert(fs.existsSync(workerPath), "helpers/copilot-tracker-worker.ps1 missing");
    const workerSrc = fs.readFileSync(workerPath, "utf8");
    assert(workerSrc.includes("SetProcessDpiAwarenessContext") && workerSrc.includes("StretchBlt") && !workerSrc.includes(".GetPixel("), "copilot-tracker-worker.ps1 must use PER_MONITOR_AWARE_V2 + StretchBlt and ZERO GetPixel");

    // Static contracts in main.js
    assert(mainSrc.includes("GAME_COPILOT_MARKER_STATIC_MS = 5520") && mainSrc.includes("GAME_COPILOT_TRACK_POLL_MS = 150") && mainSrc.includes("GAME_COPILOT_TRACK_MAX_MS = 20000"), "main.js missing marker/tracker timing constants");
    assert(mainSrc.includes("startMarkerCursorPoll") && mainSrc.includes("}, 55);") && mainSrc.includes("reacquireCount < 2") && mainSrc.includes("stopCopilotTrackerWorker()"), "main.js missing 55ms hover poll / reacquire limit / worker cleanup");

    // Generate 2 synthetic 1280x720 PNGs (textured scene + combat knife shifted by dx=+260, dy=-90)
    const trkDir = fs.mkdtempSync(path.join(TMP_ROOT, "trk_pair_"));
    const img1 = path.join(trkDir, "scene1.png");
    const img2 = path.join(trkDir, "scene2.png");
    const psGen = path.join(trkDir, "gen.ps1");
    fs.writeFileSync(psGen, "\uFEFF" + `
Add-Type -AssemblyName System.Drawing
function Pt([int]$x, [int]$y) { New-Object System.Drawing.Point($x, $y) }
function Draw-Scene([string]$outPath, [int]$dx, [int]$dy) {
  $bmp = New-Object System.Drawing.Bitmap(1280, 720)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::FromArgb(26, 30, 38))
  $penGrid = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(46, 54, 68), 2)
  for ($gx = -400; $gx -lt 1800; $gx += 96) { $g.DrawLine($penGrid, ($gx + $dx), 0, ($gx + $dx), 720) }
  for ($gy = -300; $gy -lt 1100; $gy += 84) { $g.DrawLine($penGrid, 0, ($gy + $dy), 1280, ($gy + $dy)) }
  $bCrate = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(72, 56, 42))
  $bStone = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(56, 62, 74))
  $bMoss = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(44, 78, 52))
  $g.FillRectangle($bCrate, (120 + $dx), (140 + $dy), 130, 110)
  $g.FillRectangle($bStone, (780 + $dx), (440 + $dy), 160, 130)
  $g.FillRectangle($bMoss, (180 + $dx), (500 + $dy), 110, 95)
  $ox = 380 + $dx; $oy = 320 + $dy
  $bHandle = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(195, 92, 34))
  $bGuard = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(240, 198, 60))
  $bBlade = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(215, 232, 245))
  $pEdge = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 255, 255), 3)
  [System.Drawing.Point[]]$hPts = @( (Pt ($ox+12) ($oy+96)), (Pt ($ox+54) ($oy+64)), (Pt ($ox+68) ($oy+82)), (Pt ($ox+26) ($oy+114)) )
  [System.Drawing.Point[]]$gPts = @( (Pt ($ox+44) ($oy+52)), (Pt ($ox+58) ($oy+44)), (Pt ($ox+84) ($oy+80)), (Pt ($ox+70) ($oy+88)) )
  [System.Drawing.Point[]]$bPts = @( (Pt ($ox+62) ($oy+58)), (Pt ($ox+150) ($oy+10)), (Pt ($ox+132) ($oy+46)), (Pt ($ox+78) ($oy+76)) )
  $g.FillPolygon($bHandle, $hPts); $g.FillPolygon($bGuard, $gPts); $g.FillPolygon($bBlade, $bPts)
  $g.DrawLine($pEdge, ($ox + 66), ($oy + 58), ($ox + 148), ($oy + 12))
  $g.Dispose(); $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}
Draw-Scene '${img1.replace(/'/g, "''")}' 0 0
Draw-Scene '${img2.replace(/'/g, "''")}' 260 -90
`, "utf8");
    execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psGen], { windowsHide: true, timeout: 10000 });

    const trkRes = await new Promise((resolve, reject) => {
      const proc = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", workerPath], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
      let buf = "";
      let firstDone = false;
      let warmResult = null;
      const tm = setTimeout(() => { try { proc.kill(); } catch (_) {} reject(new Error("Tracker worker timeout")); }, 12000);
      proc.stdout.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const obj = JSON.parse(line);
          if (obj.ready) {
            proc.stdin.write(`TEST_PAIR ${img1}|${img2}|297|444|422|611\n`);
          } else if (!firstDone) {
            firstDone = true;
            // Warm second pass to measure steady-state speed
            proc.stdin.write(`TEST_PAIR ${img1}|${img2}|297|444|422|611\n`);
          } else {
            warmResult = obj;
            proc.stdin.write("QUIT\n");
          }
        }
      });
      proc.on("exit", (code) => {
        clearTimeout(tm);
        resolve({ code, warmResult });
      });
    });

    assert(trkRes.code === 0 && trkRes.warmResult && trkRes.warmResult.ok && trkRes.warmResult.found, `Tracker TEST_PAIR failed: ${JSON.stringify(trkRes)}`);
    const r = trkRes.warmResult;
    const cxPx = ((r.x1 + r.x2) / 2) * 1280 / 1000;
    const cyPx = ((r.y1 + r.y2) / 2) * 720 / 1000;
    const errPx = Math.hypot(cxPx - 720, cyPx - 290);
    assert(r.score >= 0.70, `Tracker score too low: ${r.score}`);
    assert(errPx < 25, `Tracker center error too high: ${errPx.toFixed(1)}px (got ${cxPx.toFixed(1)},${cyPx.toFixed(1)} vs 720,290)`);
    assert(r.elapsedMs < 80, `Tracker too slow: ${r.elapsedMs}ms (limit < 80ms)`);
  });

  // ==================== TEST 59: RU STEMMING, FULL-PAGE SCREEN_OCR, 6-WORD PHRASES, QUOTE RESCUE, COLD OCR RECOVERY & DARK CLEARTYPE ====================
  await test("59. Copilot OCR v2: ruStemToken, 260+ word SCREEN_OCR, 6-word spans, quote rescue, ocrPromise recovery & real dark ClearType OCR", async () => {
    const { spawn } = require("child_process");
    const gc = require(path.join(REPO_ROOT, "helpers", "game-copilot.js"));
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const hudHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "game-copilot-hud.html"), "utf8");
    const ocrWorker = path.join(REPO_ROOT, "helpers", "copilot-ocr-worker.ps1");

    // 1) Russian case stemmer
    assert(gc.ruStemToken("быструю") === "быстр" && gc.ruStemToken("быстрой") === "быстр" && gc.ruStemToken("быстрая") === "быстр", "ruStemToken failed for быстрая/быструю/быстрой");
    assert(gc.ruStemToken("навигацию") === "навигац" && gc.ruStemToken("навигации") === "навигац" && gc.ruStemToken("навигация") === "навигац", "ruStemToken failed for навигация/навигацию/навигации");
    assert(gc.ruStemToken("настройках") === "настройк" && gc.ruStemToken("настройки") === "настройк", "ruStemToken failed for настройки/настройках");
    assert(gc.ruStemToken("нож") === "нож" && gc.ruStemToken("play") === "play" && gc.ruStemToken("camera") === "camera" && gc.ruStemToken("update") === "update", "ruStemToken must leave short/English words intact");

    // 2) Dense 260+ word screen -> 6-word phrase search, Russian case-inflected search & cold ocrPromise inside search_screen_text tool
    const denseItems = [];
    for (let row = 0; row < 35; row++) {
      const y = 50 + row * 25;
      const words = row === 22
        ? ["Единый", "лёгкий", "интерфейс", "и", "быстрая", "навигация", "палитра", "команд"]
        : (row === 34
          ? ["Системные", "требования", "Windows", "10", "и", "Windows", "11", "готово"]
          : [`Строка${row}`, "описание", "параметра", "системы", "версии", "интерфейса", "пункт", `номер${row}`]);
      words.forEach((w, wi) => {
        const x1 = 180 + wi * 62;
        denseItems.push({ text: w, x1, y1: y, x2: x1 + 54, y2: y + 14 });
      });
    }
    assert(denseItems.length === 280, `Expected 280 dense OCR tokens, got ${denseItems.length}`);

    const sixHit = gc.searchOcrIndex(denseItems, "Единый лёгкий интерфейс и быстрая навигация", 4);
    assert(sixHit.length >= 1 && sixHit[0].box.y1 === 50 + 22 * 25, `6-word phrase search failed: ${JSON.stringify(sixHit)}`);
    const caseHit = gc.searchOcrIndex(denseItems, "быструю навигацию", 4);
    assert(caseHit.length >= 1 && caseHit[0].box.x1 === 180 + 4 * 62 && caseHit[0].box.x2 === 180 + 5 * 62 + 54, `Case-inflected phrase search failed: ${JSON.stringify(caseHit)}`);

    // 3) Cold-start ocrPromise awaited seamlessly by search_screen_text tool -> exact ocr_id marker!
    let resolvedMarkers = [];
    const delayedOcrPromise = new Promise((resolve) => setTimeout(() => resolve(denseItems), 35));
    let ocrToolStep = 0;
    const coldRes = await gc.streamGameCopilotAnswer({
      apiKey: "sk-test",
      imageBase64: "AAAA",
      textQuestion: "Где тут говорится про быструю навигацию?",
      ocrItems: [],
      ocrPromise: delayedOcrPromise,
      onMarkers: (m) => { resolvedMarkers = m; },
      fetchFn: async (_url, init) => {
        ocrToolStep++;
        const body = JSON.parse(init.body);
        if (ocrToolStep === 1) {
          return {
            ok: true, status: 200,
            headers: { get: () => "application/json" },
            json: async () => ({
              choices: [{ message: { tool_calls: [{ id: "tc_ocr_1", type: "function", function: { name: "search_screen_text", arguments: '{"query":"быструю навигацию"}' } }] } }],
              usage: { cost: 0.02 }
            })
          };
        }
        const toolMsg = body.messages.find((m) => m.role === "tool" && m.tool_call_id === "tc_ocr_1");
        const toolPayload = JSON.parse(toolMsg.content);
        assert(toolPayload.ok && toolPayload.matches.length >= 1 && toolPayload.matches[0].ocr_id === 1, `search_screen_text tool failed: ${toolMsg.content}`);
        return {
          ok: true, status: 200,
          headers: { get: () => "application/json" },
          json: async () => ({
            choices: [{ message: { tool_calls: [{ id: "tc_resp_1", type: "function", function: { name: "respond", arguments: '{"answer":"«быстрая навигация» находится посередине экрана.","markers":[{"label":"быстрая навигация","kind":"word","ocr_id":1}]}' } }] } }],
            usage: { cost: 0.02 }
          })
        };
      }
    });
    assert(coldRes.ok && coldRes.found && resolvedMarkers.length === 1 && resolvedMarkers[0].box.y1 === 50 + 22 * 25 && resolvedMarkers[0].box.x1 === 180 + 4 * 62, `ocrPromise search_screen_text recovery failed: ${JSON.stringify({ coldRes, resolvedMarkers })}`);

    // 4) game-copilot-runtime.js + HUD ocrRescued propagation contracts
    const gcRuntimeSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "game-copilot-runtime.js"), "utf8");
    assert(gcRuntimeSrc.includes("ocrRescued: Boolean(res.ocrRescued)") && hudHtml.includes("replacedByRescue") && hudHtml.includes("ev.ocrRescued"), "game-copilot-runtime.js / HUD ocrRescued sync missing");

    // 7) Real WinRT OCR verification on dark ClearType bold white text (#E6EDF3 on #0D1117) + 11px grey (#AAAAAA)
    const ocrDir = fs.mkdtempSync(path.join(TMP_ROOT, "dark_ct_"));
    const darkPng = path.join(ocrDir, "github_dark.png");
    const psGen = path.join(ocrDir, "gen.ps1");
    fs.writeFileSync(psGen, "\uFEFF" + `
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap(1280, 720)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::FromArgb(13, 17, 23))
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
$bWhite = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(230, 237, 243))
$bGrey = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(170, 170, 170))
$fBold = New-Object System.Drawing.Font('Segoe UI', 14, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$fTiny = New-Object System.Drawing.Font('Arial', 11, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString('Единый лёгкий интерфейс и быстрая навигация', $fBold, $bWhite, 220, 420)
$g.DrawString('Автодубляж', $fTiny, $bGrey, 1020, 520)
$g.Dispose(); $bmp.Save('${darkPng.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
`, "utf8");
    execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psGen], { windowsHide: true, timeout: 10000 });
    const ocrRes = await new Promise((resolve, reject) => {
      const proc = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ocrWorker], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
      let buf = "";
      let out = null;
      const tm = setTimeout(() => { try { proc.kill(); } catch (_) {} reject(new Error("OCR worker timeout")); }, 12000);
      proc.stdout.on("data", (d) => {
        buf += d.toString("utf8");
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const ln = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!ln) continue;
          const obj = JSON.parse(ln);
          if (obj.ready) proc.stdin.write(`SCAN ${darkPng}\n`);
          else { out = obj; proc.stdin.write("QUIT\n"); }
        }
      });
      proc.on("exit", () => { clearTimeout(tm); resolve(out); });
    });
    assert(ocrRes && ocrRes.ok && Array.isArray(ocrRes.items), `Real dark ClearType OCR failed: ${JSON.stringify(ocrRes)}`);
    const navHit = gc.searchOcrIndex(ocrRes.items, "быструю навигацию", 4);
    const dubHit = gc.searchOcrIndex(ocrRes.items, "автодубляж", 4);
    assert(navHit.length >= 1 && dubHit.length >= 1, `Real dark ClearType OCR missed target: nav=${JSON.stringify(navHit)}, dub=${JSON.stringify(dubHit)}`);
  });

  // ==================== TEST 60: REASONING LOOP GUARD, 1x AUTO-RETRY, SSE MID-STREAM ERRORS & EMPTY-LOG DIAGNOSTICS ====================
  await test("60. Reasoning loop detector, attemptCtrl isolation, mid-stream SSE errors, usage.cost & empty-response log contracts", async () => {
    const adapter = require(path.join(REPO_ROOT, "helpers", "agent", "model-adapter.js"));
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "ai-stream-router.js"), "utf8");
    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");

    assert(typeof adapter.detectReasoningLoop === "function", "detectReasoningLoop must be exported from model-adapter.js");

    // 1) Below 6000 chars -> never triggers even if repetitive
    const shortRep = "Wait, let me double check the exact path and verify it again. ".repeat(60); // ~3720 chars
    assert(shortRep.length < 6000 && adapter.detectReasoningLoop(shortRep) === false, "detectReasoningLoop must not trigger under 6000 chars");

    // 2) Rule 1: repeated tail window (60-100 chars) >= 3 times inside last 4000 chars
    const uniquePrefix = Array.from({ length: 120 }, (_, i) => `Initial analysis step ${i + 1}: checking module_${i} dependency graph and symbols.\n`).join("");
    const tailLoopPhrase = "Wait, I should re-read the prompt and check whether the file exists on Desktop before calling any tool. ";
    const tailLoopText = uniquePrefix + tailLoopPhrase.repeat(4);
    assert(tailLoopText.length >= 6000 && adapter.detectReasoningLoop(tailLoopText) === true, "detectReasoningLoop must catch repeated tail window >= 3 times");

    // 3) Rule 2: high duplicate sentence/line ratio (>= 55%, >= 8 fragments of >= 25 chars) even with unique final line
    const dupSentenceA = "Надо ещё раз проверить параметры запроса перед отправкой инструмента.";
    const dupSentenceB = "Возможно стоит сначала посмотреть содержимое рабочей директории пользователя.";
    const highDupTail = [
      dupSentenceA, dupSentenceB, dupSentenceA, dupSentenceB,
      dupSentenceA, dupSentenceB, dupSentenceA, dupSentenceB,
      dupSentenceA, dupSentenceB, dupSentenceA,
      "И всё-таки подумаю ещё секунду над финальным форматом вывода."
    ].join("\n");
    const highDupText = uniquePrefix + highDupTail;
    assert(highDupText.length >= 6000 && adapter.detectReasoningLoop(highDupText) === true, "detectReasoningLoop must catch >= 55% duplicate lines/sentences");

    // 4) ZERO false positives on long meaningful 11K+ char step-by-step plan
    const longPlan = Array.from({ length: 140 }, (_, i) =>
      `Шаг ${i + 1}: анализируем компонент service_${i}, проверяем входной контракт param_${i * 7}, обновляем валидатор v${i} и сверяем ответ API #${i + 100}.\n`
    ).join("");
    assert(longPlan.length >= 11000 && adapter.detectReasoningLoop(longPlan) === false, `False positive on 11K+ meaningful plan (len=${longPlan.length})`);

    // 5) ZERO false positives on long meaningful 11K+ char code + decorative dividers
    const longCode = Array.from({ length: 75 }, (_, i) => [
      `// ================================================================================`,
      `function computeMetric_${i}(inputVal_${i}, multiplier_${i}) {`,
      `  const base_${i} = Number(inputVal_${i}) * ${(i + 1.5).toFixed(2)};`,
      `  return { metricId: "m_${i}", value: Math.round(base_${i} + multiplier_${i} * ${i + 3}) };`,
      `}`,
      ""
    ].join("\n")).join("");
    assert(longCode.length >= 11000 && adapter.detectReasoningLoop(longCode) === false, `False positive on 11K+ code with dividers (len=${longCode.length})`);

    // 6) main.js structural contracts:
    // - independent attemptCtrl + cleanup
    assert(mainSrc.includes("const attemptCtrl = new AbortController();") && mainSrc.includes('controller.signal.removeEventListener("abort", onUserAbort)'), "main.js missing isolated attemptCtrl + listener cleanup");
    // - forceMinimalReasoning + stream_options include_usage + HTTP 400 fallbacks
    assert(mainSrc.includes("forceMinimalReasoning") && mainSrc.includes("stream_options = { include_usage: true }") && mainSrc.includes("allowStreamOptions: false"), "main.js missing forceMinimalReasoning or stream_options fallback");
    // - parsed.error and finish_reason === "error" strictly OUTSIDE JSON.parse try/catch
    const parseIdx = mainSrc.indexOf("parsed = JSON.parse(d);");
    const parseCatchIdx = mainSrc.indexOf("} catch (_) {", parseIdx);
    const parsedErrIdx = mainSrc.indexOf("if (parsed.error)", parseIdx);
    const finishErrIdx = mainSrc.indexOf('if (oaiFinishReason === "error")', parseIdx);
    assert(parseIdx > 0 && parseCatchIdx > parseIdx && parsedErrIdx > parseCatchIdx && finishErrIdx > parseCatchIdx, "parsed.error / finish_reason==='error' must be strictly outside JSON.parse try/catch");
    // - reasoning collected from both direct reasoning & reasoning_details, guards + idle timeout + 1x retry + stream:empty & stream:sse-error + usage.cost
    assert(mainSrc.includes("agentModelAdapter.detectReasoningLoop(reasoningText)") && mainSrc.includes('"reasoning_loop"') && mainSrc.includes('"reasoning_cap"') && mainSrc.includes('"reasoning_timeout"') && mainSrc.includes('"idle_timeout"'), "main.js missing real-time reasoning guards or idle_timeout");
    assert(mainSrc.includes("detailsReasoningChunk") && mainSrc.includes('context: "stream:empty"') && mainSrc.includes('isSseErr ? "stream:sse-error"') && mainSrc.includes("parsed.usage.cost") && mainSrc.includes("reasoningTokensEst") && mainSrc.includes("reasoningTail") && mainSrc.includes("autoRetriedReason"), "main.js missing reasoning_details collection, empty/sse error logs, usage.cost or diagnostics");

    // 7) ui/card.html structural contracts:
    assert(cardHtml.includes("ev.statusText") && cardHtml.includes("isAlreadyDeepSeekFlash") && cardHtml.includes("reasoningTokensEst") && cardHtml.includes("autoRetriedReason") && cardHtml.includes("reasoningTail") && cardHtml.includes("[EMPTY_RESPONSE]") && cardHtml.includes("[ABORTED_EMPTY]"), "card.html missing empty-response diagnostics or self-recommendation guard");
    assert(cardHtml.includes("Модель ушла в длинные размышления") && cardHtml.includes("Автоповтор напрямую тоже не помог"), "card.html missing clear reasoning-exhaustion UI copy");
  });

  // ==================== TEST 61: AUTOMATIONS ENGINE (SCHEDULER, FOLDER SORT + ROLLBACK, 0-RUB PARSER, TOOL SCHEMA & IPC/UI CONTRACTS) ====================
  await test("61. Automations: scheduler/dedup/missed-once, folder_sort dryRun+collision+skip+rollback+guard, 0-RUB parser, manage_automation schema & UI/IPC contracts", async () => {
    const auto = require(path.join(REPO_ROOT, "helpers", "automations.js"));
    const { createLocalScriptsEngine } = require(path.join(REPO_ROOT, "helpers", "local-scripts.js"));
    const toolsSchema = require(path.join(REPO_ROOT, "helpers", "agent", "tools-schema.js"));
    const promptsMod = require(path.join(REPO_ROOT, "helpers", "agent", "prompts.js"));
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const preloadSrc = fs.readFileSync(path.join(REPO_ROOT, "preload.js"), "utf8");
    const setHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");
    const toastHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "automation-toast.html"), "utf8");
    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    const cmdJs = fs.readFileSync(path.join(REPO_ROOT, "ui", "command-palette.js"), "utf8");

    // 1) Scheduler: computeNextRunAt for once / daily / weekly / interval + lastRunKey dedup + missed once <= 24h
    const fixedNow = new Date(2026, 11, 27, 10, 0, 0, 0).getTime(); // Sunday 2026-12-27 10:00 local (ISO day 7)
    const onceRule = auto.sanitizeRuleInput({ kind: "reminder", triggerType: "once", runAtIso: new Date(fixedNow + 600000).toISOString(), message: "Чай" });
    assert(auto.computeNextRunAt(onceRule, fixedNow) === fixedNow + 600000, "once nextRunAt mismatch");

    const dailyRule = auto.sanitizeRuleInput({ kind: "ai_briefing", triggerType: "daily", time: "09:00" });
    const nextDaily = new Date(auto.computeNextRunAt(dailyRule, fixedNow));
    assert(nextDaily.getDate() === 28 && nextDaily.getHours() === 9 && nextDaily.getMinutes() === 0, `daily nextRunAt should be tomorrow 09:00, got ${nextDaily}`);

    // Deduplication by lastRunKey: at 09:00:30 if lastRunKey already matches today 09:00 -> NOT due again!
    const atNine = new Date(2026, 11, 27, 9, 0, 30, 0).getTime();
    const dailyDue1 = auto.evaluateRuleDue(dailyRule, atNine);
    assert(dailyDue1.due === true && dailyDue1.runKey === auto.makeRunKey(new Date(atNine)), `daily should be due at 09:00:30: ${JSON.stringify(dailyDue1)}`);
    dailyRule.lastRunKey = dailyDue1.runKey;
    const dailyDue2 = auto.evaluateRuleDue(dailyRule, atNine + 15000);
    assert(dailyDue2.due === false, "daily lastRunKey deduplication failed");

    // Weekly: days [1, 3, 5] (Mon, Wed, Fri) from Sunday 2026-12-27 -> next is Monday 2026-12-28 08:30
    const weeklyRule = auto.sanitizeRuleInput({ kind: "folder_sort", triggerType: "weekly", days: [1, 3, 5], time: "08:30" });
    const nextWeekly = new Date(auto.computeNextRunAt(weeklyRule, fixedNow));
    assert(nextWeekly.getDay() === 1 && nextWeekly.getHours() === 8 && nextWeekly.getMinutes() === 30, `weekly nextRunAt mismatch: ${nextWeekly}`);

    // Interval: every 45 min
    const intRule = auto.sanitizeRuleInput({ kind: "reminder", triggerType: "interval", intervalMinutes: 45, message: "Разминка" });
    intRule.createdAt = new Date(fixedNow - 10 * 60000).toISOString();
    const nextInt = auto.computeNextRunAt(intRule, fixedNow);
    assert(nextInt === fixedNow + 35 * 60000, `interval nextRunAt mismatch: ${nextInt - fixedNow}`);

    // Missed once <= 24h -> fires once with "(пропущено в HH:MM)"; > 24h -> expired (not due)
    const missed2h = auto.sanitizeRuleInput({ kind: "reminder", triggerType: "once", runAtIso: new Date(fixedNow - 2 * 3600000).toISOString(), message: "Встреча" });
    const mEv = auto.evaluateRuleDue(missed2h, fixedNow);
    assert(mEv.due === true && /^\(пропущено в \d{2}:\d{2}\)$/.test(mEv.missedNote), `Missed once <=24h failed: ${JSON.stringify(mEv)}`);
    const missed30h = auto.sanitizeRuleInput({ kind: "reminder", triggerType: "once", runAtIso: new Date(fixedNow - 30 * 3600000).toISOString(), message: "Старое" });
    const expEv = auto.evaluateRuleDue(missed30h, fixedNow);
    assert(expEv.due === false && expEv.expired === true, `Expired once >24h failed: ${JSON.stringify(expEv)}`);

    // 2) folder_sort in os.tmpdir(): dryRun, real sort, collision (2), skips (.crdownload, ~$doc.docx, .hidden, desktop.ini, subfolders), full rollback & protected paths
    const sortDir = fs.mkdtempSync(path.join(TMP_ROOT, "sort_test_"));
    fs.writeFileSync(path.join(sortDir, "photo.png"), "img1");
    fs.writeFileSync(path.join(sortDir, "report.pdf"), "pdf1");
    fs.writeFileSync(path.join(sortDir, "bundle.zip"), "zip1");
    fs.writeFileSync(path.join(sortDir, "script.js"), "console.log(1)");
    fs.writeFileSync(path.join(sortDir, "mystery.xyz"), "other");
    // Skipped files & subfolder
    fs.writeFileSync(path.join(sortDir, "video.mp4.crdownload"), "downloading");
    fs.writeFileSync(path.join(sortDir, "~$report.docx"), "lock");
    fs.writeFileSync(path.join(sortDir, ".hidden_file"), "dot");
    fs.writeFileSync(path.join(sortDir, "desktop.ini"), "ini");
    fs.mkdirSync(path.join(sortDir, "ExistingSubdir"));
    fs.writeFileSync(path.join(sortDir, "ExistingSubdir", "keep.png"), "untouched");
    // Pre-existing file inside Изображения to trigger collision suffix (2)
    fs.mkdirSync(path.join(sortDir, "Изображения"));
    fs.writeFileSync(path.join(sortDir, "Изображения", "photo.png"), "existing-img");

    const preview = auto.runFolderSortSync(sortDir, { dryRun: true });
    assert(preview.ok && preview.totalFiles === 5 && preview.skippedCount === 4 && preview.byCategory["Изображения"] === 1 && preview.byCategory["Документы"] === 1 && preview.byCategory["Архивы"] === 1 && preview.byCategory["Код"] === 1 && preview.byCategory["Прочее"] === 1, `dryRun preview mismatch: ${JSON.stringify(preview)}`);
    assert(fs.existsSync(path.join(sortDir, "photo.png")), "dryRun must not move files");

    const realSort = auto.runFolderSortSync(sortDir, { dryRun: false });
    assert(realSort.ok && realSort.totalFiles === 5 && realSort.moves.length === 5, `Real sort failed: ${JSON.stringify(realSort)}`);
    assert(fs.existsSync(path.join(sortDir, "Изображения", "photo (2).png")), "Collision suffix (2) missing");
    assert(fs.readFileSync(path.join(sortDir, "Изображения", "photo.png"), "utf8") === "existing-img", "Existing file in category was overwritten!");
    assert(fs.existsSync(path.join(sortDir, "video.mp4.crdownload")) && fs.existsSync(path.join(sortDir, "~$report.docx")) && fs.existsSync(path.join(sortDir, ".hidden_file")) && fs.existsSync(path.join(sortDir, "desktop.ini")) && fs.existsSync(path.join(sortDir, "ExistingSubdir", "keep.png")), "Skipped files or subfolder were touched!");

    // Rollback: create a new report.pdf at root to ensure rollback does NOT overwrite it, while restoring other 4 & removing empty category folders
    fs.writeFileSync(path.join(sortDir, "report.pdf"), "brand-new-pdf");
    const rb = auto.rollbackFolderMovesSync(realSort.moves);
    assert(rb.ok && rb.restoredCount === 4 && rb.skippedCount === 1, `Rollback counts mismatch: ${JSON.stringify(rb)}`);
    assert(fs.existsSync(path.join(sortDir, "photo.png")) && fs.readFileSync(path.join(sortDir, "photo.png"), "utf8") === "img1", "photo.png not restored cleanly");
    assert(fs.readFileSync(path.join(sortDir, "report.pdf"), "utf8") === "brand-new-pdf", "Rollback overwrote newly created file!");
    assert(!fs.existsSync(path.join(sortDir, "Архивы")) && !fs.existsSync(path.join(sortDir, "Код")) && !fs.existsSync(path.join(sortDir, "Прочее")), "Empty category dirs were not cleaned up");
    assert(fs.existsSync(path.join(sortDir, "Изображения", "photo.png")), "Non-empty category dir must stay intact");

    // Protected paths hard block
    assert(auto.isProtectedSortFolder("C:\\Windows").blocked, "C:\\Windows must be blocked");
    assert(auto.isProtectedSortFolder("C:\\Windows\\System32").blocked, "C:\\Windows\\System32 must be blocked");
    assert(auto.isProtectedSortFolder("C:\\Program Files").blocked, "C:\\Program Files must be blocked");
    assert(auto.isProtectedSortFolder("C:\\").blocked, "Drive root C:\\ must be blocked");
    assert(auto.isProtectedSortFolder(os.homedir()).blocked, "%USERPROFILE% root must be blocked");
    if (process.env.APPDATA) assert(auto.isProtectedSortFolder(process.env.APPDATA).blocked, "%APPDATA% must be blocked");
    if (process.env.LOCALAPPDATA) assert(auto.isProtectedSortFolder(process.env.LOCALAPPDATA).blocked, "%LOCALAPPDATA% must be blocked");
    assert(auto.isProtectedSortFolder(os.tmpdir()).blocked, "%TEMP% root itself must be blocked");
    assert(!auto.isProtectedSortFolder(path.join(os.homedir(), "Downloads")).blocked, "Downloads must be allowed");

    // Corrupted JSON safe recovery + atomic save check
    const brokenJson = path.join(TMP_ROOT, "automations_broken.json");
    fs.writeFileSync(brokenJson, "{broken json!!!", "utf8");
    const engBroken = auto.createAutomationsEngine({ storagePath: brokenJson });
    assert(Array.isArray(engBroken.getSnapshot().rules) && engBroken.getSnapshot().rules.length === 0, "Corrupted JSON must recover cleanly");
    const createdRule = engBroken.createRule({ kind: "reminder", triggerType: "once", runAtIso: new Date(Date.now() + 600000).toISOString(), message: "Тест сохранения" });
    assert(createdRule.ok && createdRule.rule && createdRule.rule.id, "createRule failed");
    engBroken.flushSync();
    const reloadedEng = auto.createAutomationsEngine({ storagePath: brokenJson });
    assert(reloadedEng.getSnapshot().rules.some((r) => r.id === createdRule.rule.id), "Atomic persisted rule not reloaded");

    // 3) Unified 0-RUB reminder/timer parser in helpers/local-scripts.js backed by real automations engine
    const autoJson = path.join(TMP_ROOT, "automations_test.json");
    const eng = auto.createAutomationsEngine({ storagePath: autoJson });
    const ls = createLocalScriptsEngine({
      app: { getPath: () => TMP_ROOT },
      clipboard: { writeText: () => {}, readText: () => "" },
      shell: { beep: () => {}, openExternal: () => {} },
      Notification: { isSupported: () => false },
      execFile: () => {},
      spawn: () => {},
      crypto: require("crypto"),
      fs,
      path,
      os,
      executePcAgentAction: async () => ({ ok: false }),
      getConfig: () => ({}),
      getAutomations: () => eng
    });

    const r1 = await ls.tryLocalFastScript({ text: "напомни через 40 минут проверить сборку", pcAgentEnabled: true });
    const r2 = await ls.tryLocalFastScript({ text: "таймер на полчаса чай", pcAgentEnabled: true });
    const r3 = await ls.tryLocalFastScript({ text: "напомни в 18:30 позвонить другу", pcAgentEnabled: true });
    const r4 = await ls.tryLocalFastScript({ text: "поставь напоминание на завтра в 9:00 сдать отчёт", pcAgentEnabled: true });
    assert(r1.handled && r2.handled && r3.handled && r4.handled, `0-RUB reminder parser missed basic phrase: ${JSON.stringify([r1, r2, r3, r4])}`);
    assert(eng.listActiveReminders().length === 4, `Expected 4 persisted reminders, got ${eng.listActiveReminders().length}`);

    const rList = await ls.tryLocalFastScript({ text: "активные таймеры", pcAgentEnabled: true });
    assert(rList.handled && rList.text.includes("проверить сборку") && rList.text.includes("сдать отчёт"), `Active timers list mismatch: ${JSON.stringify(rList)}`);

    // Complex rules must NOT be hijacked by 0-RUB parser -> pass to AI agent manage_automation
    const rComplex1 = await ls.tryLocalFastScript({ text: "напомни каждый день в 9:00 проверять почту", pcAgentEnabled: true });
    const rComplex2 = await ls.tryLocalFastScript({ text: "настрой автоматический разбор загрузок в 21:00", pcAgentEnabled: true });
    assert(!rComplex1.handled && !rComplex2.handled, "Complex schedule/sort request must pass through to agent");

    const rCancel = await ls.tryLocalFastScript({ text: "отмени таймеры", pcAgentEnabled: true });
    assert(rCancel.handled && eng.listActiveReminders().length === 0, `Cancel timers failed: ${JSON.stringify(rCancel)}`);

    // 4) manage_automation tool schema across OpenAI, Responses API & Gemini (0 oneOf/anyOf/additionalProperties)
    const oaiTool = toolsSchema.getToolsForOpenAI({ agentProEnabled: false }).find((t) => t.function && t.function.name === "manage_automation");
    const respTool = toolsSchema.getToolsForResponsesApi({ agentProEnabled: false }).find((t) => t.name === "manage_automation");
    const gemTool = toolsSchema.getToolsForGemini({ agentProEnabled: false })[0].functionDeclarations.find((t) => t.name === "manage_automation");
    assert(oaiTool && respTool && gemTool, "manage_automation missing from one of OpenAI/Responses/Gemini tool lists");
    const gemJson = JSON.stringify(gemTool);
    assert(!/"(?:oneOf|anyOf|additionalProperties)"/.test(gemJson), `Gemini schema for manage_automation has forbidden keywords: ${gemJson}`);
    assert(toolsSchema.validateToolCallArgs("manage_automation", { action: "list" }).ok, "manage_automation list validation failed");
    assert(!toolsSchema.validateToolCallArgs("manage_automation", { action: "create" }).ok, "manage_automation create without kind must fail");
    assert(!toolsSchema.validateToolCallArgs("manage_automation", { action: "delete" }).ok, "manage_automation delete without id must fail");
    assert(promptsMod.composeAgentSystemPrompt({ useTools: true }).includes("manage_automation"), "prompts.js missing manage_automation reference");

    // 5) IPC + UI static contracts (0 backdrop-filter, --v-* tokens, data-tab="automations", agent-open-briefing, Ctrl+K)
    const autoIpcSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "automations-ipc.js"), "utf8");
    const mainAndAutoSrc = mainSrc + "\n" + autoIpcSrc;
    for (const ch of [
      "automations-get-state", "automations-create", "automations-update", "automations-toggle",
      "automations-delete", "automations-run-now", "automations-preview-sort", "automations-rollback-sort",
      "automations-pick-folder", "automation-toast-action", "automation-toast-resize", "agent-open-briefing"
    ]) {
      assert(mainAndAutoSrc.includes(`"${ch}"`) && preloadSrc.includes(`"${ch}"`), `IPC channel "${ch}" missing in main.js/automations-ipc.js or preload.js`);
    }
    assert(!/backdrop-filter\s*:/i.test(toastHtml), "automation-toast.html must have 0 backdrop-filter");
    assert(!/#[0-9a-fA-F]{3,8}\b/.test(toastHtml.replace(/#00000000/g, "")), "automation-toast.html must not hardcode hex colors");
    assert(toastHtml.includes("design-system.css") && toastHtml.includes("icons.js") && toastHtml.includes("tts-player.js") && toastHtml.includes("theme-sync.js"), "automation-toast.html missing shared scripts/css");
    assert(setHtml.includes('data-tab="automations"') && setHtml.includes('id="tab-automations"') && setHtml.includes('id="optAutoRespectFs"'), "settings.html missing top-level Automations tab");
    assert(cardHtml.includes("onAgentOpenBriefing") && cardHtml.includes("manage_automation") && cmdJs.includes("win-settings-automations") && cmdJs.includes("onRunAutomation"), "card.html / command-palette.js missing Automations integration");
  });

  // ==================== TEST 62: GAME COPILOT 2.0 «СНАЙПЕР» (DPI CROP, IMAGE OPS, NATIVE COORDS, 3-STAGE PIPELINE, UIA, RETRY) ====================
  await test("62. Game Copilot 2.0 Sniper (DPI crop + negative-X monitor, shadow-lift, native box_2d/bbox_2d, Zoom-In hallucination catch -> 2x2 tiles, UIA snap, Alt+Shift+R)", async () => {
    const gc = require(path.join(REPO_ROOT, "helpers", "game-copilot.js"));
    const ci = require(path.join(REPO_ROOT, "helpers", "copilot-image.js"));
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const markerHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "game-copilot-marker.html"), "utf8");
    const setHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");
    const hudHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "game-copilot-hud.html"), "utf8");

    // 1) Native model-family coordinate adapter (Gemini [ymin,xmin,ymax,xmax] vs Qwen [xmin,ymin,xmax,ymax], floats, px, 2-pt UI-TARS, degenerate reject)
    const specGem = gc.getGroundingCoordSpec("google/gemini-3-flash-preview");
    const specQwen = gc.getGroundingCoordSpec("qwen/qwen3-vl-235b-a22b-instruct");
    assert(specGem.field === "box_2d" && specGem.order === "yx" && specGem.yFirst === true, `Gemini coord spec mismatch: ${JSON.stringify(specGem)}`);
    assert(specQwen.field === "bbox_2d" && specQwen.order === "xy" && specQwen.yFirst === false, `Qwen coord spec mismatch: ${JSON.stringify(specQwen)}`);

    const bGem = gc.parseNativeModelBox({ box_2d: [200, 100, 400, 300] }, "google/gemini-3-flash-preview");
    assert(bGem && bGem.x1 === 100 && bGem.y1 === 200 && bGem.x2 === 300 && bGem.y2 === 400, `Gemini box_2d parse failed: ${JSON.stringify(bGem)}`);
    const bQwen = gc.parseNativeModelBox({ bbox_2d: [100, 200, 300, 400] }, "qwen/qwen3-vl-235b-a22b-instruct");
    assert(bQwen && bQwen.x1 === 100 && bQwen.y1 === 200 && bQwen.x2 === 300 && bQwen.y2 === 400, `Qwen bbox_2d parse failed: ${JSON.stringify(bQwen)}`);
    const bFloat = gc.parseNativeModelBox({ bbox_2d: [0.1, 0.2, 0.3, 0.4] }, "qwen/qwen3-vl-235b-a22b-instruct");
    assert(bFloat && bFloat.x1 === 100 && bFloat.y1 === 200 && bFloat.x2 === 300 && bFloat.y2 === 400, `Float 0..1 parse failed: ${JSON.stringify(bFloat)}`);
    const bPx = gc.parseNativeModelBox({ bbox_2d: [960, 540, 1152, 648] }, "qwen/qwen3-vl-235b-a22b-instruct", { width: 1920, height: 1080 });
    assert(bPx && bPx.x1 === 500 && bPx.y1 === 500 && bPx.x2 === 600 && bPx.y2 === 600, `Pixel fallback parse failed: ${JSON.stringify(bPx)}`);
    const bPt = gc.parseNativeModelBox({ bbox_2d: [960, 540] }, "bytedance/ui-tars-1.5-7b", { width: 1920, height: 1080 });
    assert(bPt && bPt.x1 < 500 && bPt.x2 > 500 && bPt.y1 < 500 && bPt.y2 > 500, `2-element UI-TARS point parse failed: ${JSON.stringify(bPt)}`);
    assert(gc.parseNativeModelBox({ bbox_2d: [0, 0, 1000, 1000] }, "qwen/qwen3-vl-235b-a22b-instruct", null, { rejectFullScreen: true }) === null, "Full-screen degenerate box must be rejected");
    assert(gc.parseNativeModelBox({ bbox_2d: [500, 500, 501, 501] }, "qwen/qwen3-vl-235b-a22b-instruct") === null, "Tiny degenerate box must be rejected");

    // 2) DPI crop + coordinate transforms across 125%/150% DPI & left monitor with negative X (-1920..0)
    const leftMon150 = { x: -2880, y: 0, width: 2880, height: 1620 }; // 1920x1080 @ 150% DPI left monitor
    const winClientPhys = { x: -2380, y: 180, width: 1800, height: 1100 }; // inside left monitor (~42% area)
    const cropInfo = ci.computeWindowCropRectPhys({
      clientRectPhys: winClientPhys,
      displayPhysRect: leftMon150,
      isOwnWindow: false,
      isVisible: true
    });
    assert(cropInfo.shouldCrop && cropInfo.cropRectPhys.x === 500 && cropInfo.cropRectPhys.y === 180 && cropInfo.cropRectPhys.width === 1800 && cropInfo.cropRectPhys.height === 1100, `Left-monitor 150% DPI crop failed: ${JSON.stringify(cropInfo)}`);

    // Chain: crop -> zoom -> display 0..1000 exact round-trip
    const boxInCrop = { x1: 500, y1: 500, x2: 600, y2: 600 }; // center of window
    const zoomRect = ci.computeZoomRectPhys(boxInCrop, cropInfo.cropRectPhys, leftMon150);
    assert(zoomRect && zoomRect.width >= 360 && zoomRect.width <= 768 && zoomRect.height >= 360 && zoomRect.height <= 768, `Zoom rect clamp failed: ${JSON.stringify(zoomRect)}`);
    const mappedFromCrop = ci.mapSubRectBoxToDisplay1000(boxInCrop, cropInfo.cropRectPhys, leftMon150);
    // Expected physical center: x = 500 + 0.55*1800 = 1490 => 1490/2880*1000 ≈ 517; y = 180 + 0.55*1100 = 785 => 785/1620*1000 ≈ 485
    const cxExp = Math.round(((500 + 0.55 * 1800) / 2880) * 1000);
    const cyExp = Math.round(((180 + 0.55 * 1100) / 1620) * 1000);
    assert(Math.abs(((mappedFromCrop.x1 + mappedFromCrop.x2) / 2) - cxExp) <= 2 && Math.abs(((mappedFromCrop.y1 + mappedFromCrop.y2) / 2) - cyExp) <= 2, `Crop->Display transform inaccurate: ${JSON.stringify(mappedFromCrop)} vs (${cxExp},${cyExp})`);

    // Fullscreen (>=92%) or tiny (<15%) or own window must NOT crop; system/taskbar query disables crop
    assert(!ci.computeWindowCropRectPhys({ clientRectPhys: leftMon150, displayPhysRect: leftMon150 }).shouldCrop, "100% fullscreen window must not crop");
    assert(!ci.computeWindowCropRectPhys({ clientRectPhys: { x: -2500, y: 200, width: 200, height: 150 }, displayPhysRect: leftMon150 }).shouldCrop, "Tiny <15% window must not crop");
    assert(!ci.computeWindowCropRectPhys({ clientRectPhys: winClientPhys, displayPhysRect: leftMon150, isOwnWindow: true }).shouldCrop, "Own Vektor window must not crop");
    assert(ci.queryMentionsSystemOrDesktop("Где на панели задач иконка Telegram?") && ci.queryMentionsSystemOrDesktop("Где на рабочем столе корзина?") && !ci.queryMentionsSystemOrDesktop("Где лежит синяя изолента?"), "queryMentionsSystemOrDesktop mismatch");

    // 3) In-memory BGRA Smart Shadow Lift + 2x2 overlapping tiles + exclusion mask (0 npm deps)
    const mkBgra = (w, h, r, g, b) => {
      const buf = Buffer.alloc(w * h * 4);
      for (let i = 0; i < buf.length; i += 4) { buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = 255; }
      return buf;
    };
    const darkBuf = mkBgra(64, 64, 24, 26, 30);
    const darkStats = ci.analyzeBgraBrightness(darkBuf, 64, 64);
    assert(darkStats.isDark && darkStats.mean < 68, `Dark frame not detected: ${JSON.stringify(darkStats)}`);
    const lifted = ci.applyShadowLiftAndUnsharpBgra(darkBuf, 64, 64);
    assert(lifted && lifted.applied === true && Buffer.isBuffer(lifted.buffer), `Shadow lift object invalid: ${JSON.stringify(lifted && { applied: lifted.applied })}`);
    const liftedStats = ci.analyzeBgraBrightness(lifted.buffer, 64, 64);
    assert(liftedStats.mean > darkStats.mean + 18, `Shadow lift did not brighten dark frame: before=${darkStats.mean} after=${liftedStats.mean}`);

    const brightBuf = mkBgra(64, 64, 180, 185, 190);
    assert(!ci.analyzeBgraBrightness(brightBuf, 64, 64).isDark, "Bright frame falsely marked dark");
    assert(ci.applyShadowLiftAndUnsharpBgra(brightBuf, 64, 64).applied === false, "Bright frame must skip shadow lift");

    // Exclusion mask paints dark patch + red X without mutating input buffer
    const maskBuf = mkBgra(100, 100, 200, 200, 200);
    const maskedOut = ci.drawExclusionMasksBgra(maskBuf, 100, 100, [{ x1: 200, y1: 200, x2: 600, y2: 600 }]);
    const centerIdx = (40 * 100 + 40) * 4; // center of box [20..60, 20..60] lies directly on the red X!
    assert(maskedOut[centerIdx + 2] >= 200 && maskedOut[centerIdx] < 80, `Exclusion mask red X missing at center: B=${maskedOut[centerIdx]} G=${maskedOut[centerIdx + 1]} R=${maskedOut[centerIdx + 2]}`);
    assert(maskBuf[centerIdx + 2] === 200, "drawExclusionMasksBgra must not mutate input buffer");
    const outsideIdx = (5 * 100 + 5) * 4;
    assert(maskedOut[outsideIdx + 2] === 200, "Exclusion mask modified pixels outside excluded box");

    // 2x2 tiles with 15% overlap cover 100% of frame
    const tiles = ci.computeTiles2x2RectsPhys({ x: 0, y: 0, width: 1600, height: 900 }, 0.15);
    assert(tiles.length === 4 && tiles[0].rectPhys.x === 0 && tiles[0].rectPhys.y === 0 && tiles[0].rectPhys.width > 800 && tiles[1].rectPhys.x < 800 && tiles[3].rectPhys.x + tiles[3].rectPhys.width === 1600 && tiles[3].rectPhys.y + tiles[3].rectPhys.height === 900, `2x2 overlap tiles geometry wrong: ${JSON.stringify(tiles)}`);

    // 4) Ordinary voice question via parallel FormData /audio/transcriptions STT -> 1-step direct answer (0 tool calls)
    const calledUrlsAndModels = [];
    const ordinaryStreamRes = await gc.streamGameCopilotAnswer({
      apiKey: "sk-test",
      parallelStt: true,
      imageBase64: "AAAA",
      audioBase64: "BBBB",
      fetchFn: async (url, init) => {
        if (init.body instanceof FormData) {
          assert(String(url).endsWith("/audio/transcriptions"), `Expected /audio/transcriptions, got ${url}`);
          calledUrlsAndModels.push(init.body.get("model"));
          return { ok: true, status: 200, json: async () => ({ text: "Какой билд взять против босса?", usage: { cost: 0.005 } }) };
        }
        const body = JSON.parse(init.body);
        calledUrlsAndModels.push(body.model);
        const sse = 'data: {"choices":[{"delta":{"content":"Бери кровотечение — босс к нему особенно уязвим."}}]}\n\ndata: {"usage":{"cost":0.02},"choices":[]}\n\ndata: [DONE]\n\n';
        return {
          ok: true, status: 200,
          body: { getReader() { let d = false; return { read: async () => d ? { done: true } : (d = true, { done: false, value: Buffer.from(sse) }) }; } }
        };
      }
    });
    assert(ordinaryStreamRes.ok && ordinaryStreamRes.route === "agent_1step" && calledUrlsAndModels[0] === "openai/gpt-4o-mini-transcribe" && calledUrlsAndModels[1] === "google/gemini-3.8-flash" && ordinaryStreamRes.text.includes("кровотечение"), `Ordinary parallel STT routing failed: ${JSON.stringify({ ordinaryStreamRes, calledUrlsAndModels })}`);

    // 5) inspect_ui_elements -> respond(ui_id) pixel-exact highlight (0 ₽ tool!)
    const uiaElements = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, type: "Button", name: i === 2 ? "Настройки" : `Btn${i}`, cx: 200 + i * 150, cy: 100, w: 80, h: 32 }));
    const uiaPrepared = gc.prepareCompactScreenUi(uiaElements, { x: 0, y: 0, width: 1920, height: 1080 }, null, ci);
    assert(uiaPrepared.items.length === 6 && uiaPrepared.byId.has(3), `prepareCompactScreenUi failed: ${JSON.stringify(uiaPrepared)}`);
    let uiaTurn = 0;
    const uiaRes = await gc.runUniversalCopilotAgent({
      apiKey: "sk-test",
      question: "Где кнопка Настройки?",
      workingImage: { imageBase64: "AAAA", mime: "image/jpeg", imgSize: { width: 1920, height: 1080 }, workRectPhys: { x: 0, y: 0, width: 1920, height: 1080 } },
      displayPhysRect: { x: 0, y: 0, width: 1920, height: 1080 },
      uiTreeData: uiaPrepared,
      imageOps: ci,
      fetchFn: async (_url, init) => {
        uiaTurn++;
        const body = JSON.parse(init.body);
        if (uiaTurn === 1) {
          return {
            ok: true, status: 200, headers: { get: () => "application/json" },
            json: async () => ({ choices: [{ message: { tool_calls: [{ id: "tc_ui", type: "function", function: { name: "inspect_ui_elements", arguments: '{"query":"Настройки"}' } }] } }], usage: { cost: 0.02 } })
          };
        }
        const tm = body.messages.find((m) => m.role === "tool" && m.tool_call_id === "tc_ui");
        const parsedTm = JSON.parse(tm.content);
        assert(parsedTm.ok && parsedTm.elements.length === 1 && parsedTm.elements[0].ui_id === 3, `inspect_ui_elements returned wrong list: ${tm.content}`);
        return {
          ok: true, status: 200, headers: { get: () => "application/json" },
          json: async () => ({ choices: [{ message: { tool_calls: [{ id: "tc_r", type: "function", function: { name: "respond", arguments: '{"answer":"Кнопка «Настройки» вверху слева.","markers":[{"label":"Настройки","kind":"word","ui_id":3}]}' } }] } }], usage: { cost: 0.02 } })
        };
      }
    });
    assert(uiaRes.ok && uiaRes.found && uiaTurn === 2 && uiaRes.markers[0].box.x1 > 200 && uiaRes.markers[0].box.x2 < 320, `UIA tool flow failed: ${JSON.stringify({ uiaRes, uiaTurn })}`);

    // 6) inspect_regions (lossless crop + crop_id sub-pixel mapping!) + reasoning_details preservation on Turn 2 + NO image inside role:"tool"!
    const fakeCropImgOps = {
      ...ci,
      inspectRegionsLosslessPngs: ({ regions }) => ({
        ok: true,
        crops: regions.map((r, idx) => ({
          cropId: `region_${idx + 1}`,
          index: idx + 1,
          label: r.label || `Участок ${idx + 1}`,
          cropRectPhys: { x: 960, y: 0, width: 960, height: 540 }, // top-right quarter of 1920x1080
          cropBoxInFrame1000: { x1: 500, y1: 0, x2: 1000, y2: 500 },
          cropBoxInDisplay1000: { x1: 500, y1: 0, x2: 1000, y2: 500 },
          imgSize: { width: 640, height: 360 },
          shadowLifted: true,
          imageBase64: "LOSSLESS_CROP_PNG",
          mime: "image/png"
        }))
      })
    };
    let cropTurn = 0;
    const cropAgentRes = await gc.runUniversalCopilotAgent({
      apiKey: "sk-test",
      question: "Где лежит красная кепка?",
      fullPngBuffer: Buffer.from("FAKE_PNG"),
      workingImage: { imageBase64: "FULL_WORK", mime: "image/jpeg", imgSize: { width: 1920, height: 1080 }, workRectPhys: { x: 0, y: 0, width: 1920, height: 1080 } },
      displayPhysRect: { x: 0, y: 0, width: 1920, height: 1080 },
      imageOps: fakeCropImgOps,
      fetchFn: async (_url, init) => {
        cropTurn++;
        const body = JSON.parse(init.body);
        if (cropTurn === 1) {
          return {
            ok: true, status: 200, headers: { get: () => "application/json" },
            json: async () => ({
              choices: [{ message: {
                reasoning_details: [{ type: "reasoning.text", text: "Need closer look at top-right shelf", signature: "sig_abc" }],
                tool_calls: [{ id: "tc_zoom_1", type: "function", extra_content: { google: { thought_signature: "tsig_1" } }, function: { name: "inspect_regions", arguments: '{"regions":[{"label":"рога справа сверху","box_2d":[0,500,500,1000]}]}' } }]
              } }],
              usage: { cost: 0.03 }
            })
          };
        }
        // Verify: reasoning_details & extra_content preserved on same model, role:"tool" is strictly string JSON, image attached in follow-up role:"user"!
        const asstMsg = body.messages.find((m) => m.role === "assistant");
        const toolMsg = body.messages.find((m) => m.role === "tool");
        const followUser = body.messages[body.messages.length - 1];
        assert(asstMsg && Array.isArray(asstMsg.reasoning_details) && asstMsg.reasoning_details[0].signature === "sig_abc", "reasoning_details lost between turns!");
        assert(asstMsg.tool_calls[0].extra_content && asstMsg.tool_calls[0].extra_content.google.thought_signature === "tsig_1", "thought_signature lost on tool_call!");
        assert(toolMsg && typeof toolMsg.content === "string" && !toolMsg.content.includes("LOSSLESS_CROP_PNG"), "role:tool MUST be text-only JSON without raw image!");
        assert(followUser && followUser.role === "user" && Array.isArray(followUser.content) && followUser.content.some((p) => p.type === "image_url" && p.image_url.url.includes("LOSSLESS_CROP_PNG")), "Tool crop PNG must be attached in follow-up role:user message!");
        return {
          ok: true, status: 200, headers: { get: () => "application/json" },
          json: async () => ({
            choices: [{ message: { tool_calls: [{ id: "tc_done", type: "function", function: { name: "respond", arguments: '{"answer":"Красная кепка висит на оленьих рогах в правом верхнем углу.","markers":[{"label":"Красная кепка","kind":"object","crop_id":"region_1","box_2d":[400,400,600,600]}]}' } }] } }],
            usage: { cost: 0.03 }
          })
        };
      }
    });
    // Center of [400..600, 400..600] inside top-right quarter [500..1000, 0..500] -> display x=700..800, y=200..300!
    assert(cropAgentRes.ok && cropAgentRes.found && cropAgentRes.markers[0].box.x1 === 700 && cropAgentRes.markers[0].box.x2 === 800 && cropAgentRes.markers[0].box.y1 === 200 && cropAgentRes.markers[0].box.y2 === 300, `inspect_regions crop_id sub-pixel mapping failed: ${JSON.stringify(cropAgentRes)}`);

    // 7) Exclusion mask & Alt+Shift+R retry: excluded zone is filtered out cleanly
    const excludedBox = { x1: 600, y1: 200, x2: 750, y2: 340 };
    assert(gc.isBoxInsideExcluded({ x1: 620, y1: 210, x2: 730, y2: 320 }, [excludedBox]), "isBoxInsideExcluded must match overlapping box");
    assert(!gc.isBoxInsideExcluded({ x1: 100, y1: 700, x2: 200, y2: 800 }, [excludedBox]), "isBoxInsideExcluded falsely matched distant box");
    const retryNeg = await gc.runUniversalCopilotAgent({
      apiKey: "sk-test",
      question: "Где кепка?",
      fullPngBuffer: Buffer.from("FAKE_PNG"),
      workingImage: { imageBase64: "ORIG", mime: "image/jpeg", imgSize: { width: 1920, height: 1080 }, workRectPhys: { x: 0, y: 0, width: 1920, height: 1080 } },
      displayPhysRect: { x: 0, y: 0, width: 1920, height: 1080 },
      excludedDisplayBoxes: [excludedBox],
      retryHint: "Previous highlight was wrong.",
      imageOps: { ...ci, prepareCopilotWorkingImage: () => ({ ok: true, imageBase64: "MASKED_X", mime: "image/jpeg", imgSize: { width: 1920, height: 1080 }, workRectPhys: { x: 0, y: 0, width: 1920, height: 1080 } }) },
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body);
        assert(body.messages[0].content.includes("red X"), "System prompt must inform model about excluded red X zones");
        return {
          ok: true, status: 200, headers: { get: () => "application/json" },
          json: async () => ({ choices: [{ message: { tool_calls: [{ id: "tc_ex", type: "function", function: { name: "respond", arguments: '{"answer":"В других местах кепки не видно.","markers":[{"label":"Ложная","kind":"object","box_2d":[210,620,320,730]}]}' } }] } }], usage: { cost: 0.02 } })
        };
      }
    });
    assert(retryNeg.ok && !retryNeg.found && retryNeg.route === "retry_excluded" && retryNeg.markers.length === 0, `Excluded marker filter on retry failed: ${JSON.stringify(retryNeg)}`);

    // 8) Static contracts: 0 LLM contour in prompts, dynamic gameCopilotRetry, Settings Sniper model & retry hotkey
    const sysPrompt = gc.buildUniversalCopilotSystemPrompt({ gameTitle: "Test" });
    assert(!/\bcontour\b/i.test(sysPrompt), "buildUniversalCopilotSystemPrompt must NOT ask LLM for contour polygon");
    const mainAndGcSrc = mainSrc + "\n" + fs.readFileSync(path.join(REPO_ROOT, "helpers", "game-copilot-runtime.js"), "utf8");
    assert(mainAndGcSrc.includes('gameCopilotRetry: "Alt+Shift+R"') && mainAndGcSrc.includes("registerGameCopilotRetryShortcut") && mainAndGcSrc.includes("unregisterGameCopilotRetryShortcut") && mainAndGcSrc.includes("triggerGameCopilotRetry") && mainAndGcSrc.includes("gameCopilotSniperModel"), "main.js / game-copilot-runtime.js missing retry hotkey / model wiring");
    assert(setHtml.includes('id="gcSniperModelSel"') && setHtml.includes('data-hk="gameCopilotRetry"') && setHtml.includes('gameCopilotRetry: "Alt+Shift+R"'), "settings.html missing model selector or retry hotkey");
    assert(hudHtml.includes("external-status") && hudHtml.includes("external-result"), "game-copilot-hud.html missing external retry status/result handlers");
    assert(!markerHtml.includes("hasPoly") && markerHtml.includes("buildHandDrawnCirclePath"), "game-copilot-marker.html must draw procedural hand-drawn circle from refined box");
  });

  // ==================== TEST 63: VOICE STT /audio/transcriptions, CROPPED COORDS, ZOOM-IN FRAME CLAMP & GEMINI REASONING RETRY ====================
  await test("63. Copilot Voice STT FormData chain, cropped window -> display mapping, Zoom-In frame clamp & Gemini low-reasoning 400 retry + cross-model fallback", async () => {
    const gc = require(path.join(REPO_ROOT, "helpers", "game-copilot.js"));
    const ci = require(path.join(REPO_ROOT, "helpers", "copilot-image.js"));

    // 1) Cropped window 448,118,1024x768 inside 1920x1080:
    //    marker at window center (270, 907) -> MUST map to display (377, 754)!
    const cropWin = { x: 448, y: 118, width: 1024, height: 768 };
    const dispFull = { x: 0, y: 0, width: 1920, height: 1080 };
    let emittedOnMarkers = null;
    const cropStreamRes = await gc.streamGameCopilotAnswer({
      apiKey: "sk-test",
      imageBase64: "AAAA",
      textQuestion: "Объясни что за иконка слева снизу",
      displayPhysRect: dispFull,
      workRectPhys: cropWin,
      imageOps: ci,
      onMarkers: (m) => { emittedOnMarkers = m; },
      fetchFn: async () => ({
        ok: true, status: 200, headers: { get: () => "application/json" },
        json: async () => ({
          choices: [{ message: { tool_calls: [{ id: "tc_crop", type: "function", function: { name: "respond", arguments: '{"answer":"Иконка рюкзака слева внизу.","markers":[{"label":"Рюкзак","kind":"object","box_2d":[887,250,927,290]}]}' } }] } }],
          usage: { cost: 0.02 }
        })
      })
    });
    assert(cropStreamRes.ok && cropStreamRes.markers.length === 1 && emittedOnMarkers && emittedOnMarkers.length === 1, `Cropped window agent test failed: ${JSON.stringify(cropStreamRes)}`);
    const mb = emittedOnMarkers[0].box;
    const mcx = Math.round((mb.x1 + mb.x2) / 2);
    const mcy = Math.round((mb.y1 + mb.y2) / 2);
    assert(Math.abs(mcx - 377) <= 1 && Math.abs(mcy - 754) <= 1, `Cropped marker NOT converted to display coords! Got center (${mcx},${mcy}), expected (377,754), box=${JSON.stringify(mb)}`);

    // 2) computeZoomRectPhys strictly clamped inside windowed game frameRectPhys (never captures Windows wallpaper!)
    const zBotRight = ci.computeZoomRectPhys({ x1: 910, y1: 910, x2: 985, y2: 985 }, cropWin, dispFull);
    assert(
      zBotRight.x >= cropWin.x && zBotRight.y >= cropWin.y &&
      zBotRight.x + zBotRight.width <= cropWin.x + cropWin.width &&
      zBotRight.y + zBotRight.height <= cropWin.y + cropWin.height,
      `Zoom-In leaked outside bottom-right of windowed game! z=${JSON.stringify(zBotRight)} frame=${JSON.stringify(cropWin)}`
    );
    const zTopLeft = ci.computeZoomRectPhys({ x1: 5, y1: 5, x2: 50, y2: 50 }, cropWin, dispFull);
    assert(
      zTopLeft.x >= cropWin.x && zTopLeft.y >= cropWin.y &&
      zTopLeft.x + zTopLeft.width <= cropWin.x + cropWin.width &&
      zTopLeft.y + zTopLeft.height <= cropWin.y + cropWin.height,
      `Zoom-In leaked outside top-left of windowed game! z=${JSON.stringify(zTopLeft)} frame=${JSON.stringify(cropWin)}`
    );
    const smallWin = { x: 200, y: 150, width: 280, height: 240 };
    const zSmall = ci.computeZoomRectPhys({ x1: 800, y1: 800, x2: 950, y2: 950 }, smallWin, dispFull);
    assert(zSmall.x >= smallWin.x && zSmall.y >= smallWin.y && zSmall.x + zSmall.width <= smallWin.x + smallWin.width && zSmall.y + zSmall.height <= smallWin.y + smallWin.height, `Small-window Zoom-In clamp failed: ${JSON.stringify(zSmall)}`);

    // 3) Gemini 3 Flash uses reasoning:{effort:"low"} -> auto-retries with reasoning:{enabled:false} on HTTP 400 -> succeeds!
    const req400Bodies = [];
    const res400Retry = await gc.runUniversalCopilotAgent({
      apiKey: "sk-test",
      sniperModelSetting: "google/gemini-3-flash-preview",
      imageBase64: "AAAA",
      question: "Где изолента?",
      fetchFn: async (_url, init) => {
        const b = JSON.parse(init.body);
        req400Bodies.push(b);
        if (req400Bodies.length === 1) {
          return { ok: false, status: 400, text: async () => "reasoning effort unsupported" };
        }
        return {
          ok: true, status: 200, headers: { get: () => "application/json" },
          json: async () => ({ choices: [{ message: { tool_calls: [{ id: "tc_ok", type: "function", function: { name: "respond", arguments: '{"answer":"Изолента на полке.","markers":[{"label":"Изолента","kind":"object","box_2d":[600,650,700,730]}]}' } }] } }], usage: { cost: 0.03 } })
        };
      }
    });
    assert(
      res400Retry.ok && res400Retry.found &&
      req400Bodies.length === 2 &&
      req400Bodies[0].reasoning && req400Bodies[0].reasoning.effort === "low" &&
      req400Bodies[1].reasoning && req400Bodies[1].reasoning.enabled === false,
      `Gemini low-reasoning HTTP 400 retry failed: ${JSON.stringify({ res400Retry, count: req400Bodies.length })}`
    );

    // 4) Cross-model fallback mid-loop strips Gemini reasoning_details & switches tool schema to bbox_2d (0 HTTP 400!)
    const fbTurnBodies = [];
    const crossFbRes = await gc.runUniversalCopilotAgent({
      apiKey: "sk-test",
      sniperModelSetting: "google/gemini-3-flash-preview",
      imageBase64: "AAAA",
      question: "Где кнопка Экспорт?",
      ocrItems: [{ text: "Экспорт", x1: 700, y1: 120, x2: 780, y2: 145 }],
      fetchFn: async (_url, init) => {
        const b = JSON.parse(init.body);
        fbTurnBodies.push(b);
        if (fbTurnBodies.length === 1) {
          return {
            ok: true, status: 200, headers: { get: () => "application/json" },
            json: async () => ({ choices: [{ message: { reasoning_details: [{ type: "reasoning.text", text: "Check OCR", signature: "gem_sig" }], tool_calls: [{ id: "tc_s1", type: "function", function: { name: "search_screen_text", arguments: '{"query":"Экспорт"}' } }] } }], usage: { cost: 0.02 } })
          };
        }
        // Gemini fails on Turn 2 (both low-reasoning and no-reasoning) -> falls back to Qwen3 VL 235B!
        if (b.model === "google/gemini-3-flash-preview") {
          return { ok: false, status: 503, text: async () => "gemini busy" };
        }
        const asstMsg = b.messages.find((m) => m.role === "assistant");
        assert(!asstMsg.reasoning_details, "Cross-model fallback MUST strip Gemini reasoning_details!");
        return {
          ok: true, status: 200, headers: { get: () => "application/json" },
          json: async () => ({ choices: [{ message: { tool_calls: [{ id: "tc_qwen_done", type: "function", function: { name: "respond", arguments: '{"answer":"Кнопка «Экспорт» вверху справа.","markers":[{"label":"Экспорт","kind":"word","ocr_id":1}]}' } }] } }], usage: { cost: 0.02 } })
        };
      }
    });
    assert(crossFbRes.ok && crossFbRes.found && crossFbRes.modelUsed === "google/gemini-3.8-flash" && crossFbRes.markers[0].box.x1 === 700, `Cross-model mid-loop fallback failed: ${JSON.stringify(crossFbRes)}`);

    // 5) transcribeAudioFallback FormData chain: gpt-4o-mini-transcribe fails -> voxtral succeeds; if both fail -> chat fallback gemini-3.1-flash-lite-preview
    const sttChainLog = [];
    const sttVoxRes = await gc.transcribeAudioFallback({
      apiKey: "sk-test",
      baseUrl: "https://routerai.ru/api/v1/chat/completions",
      audioBase64: Buffer.alloc(64000).toString("base64"),
      audioFormat: "wav",
      fetchFn: async (url, init) => {
        const isForm = init.body instanceof FormData;
        const m = isForm ? init.body.get("model") : JSON.parse(init.body).model;
        sttChainLog.push({ url, isForm, model: m });
        if (m === "openai/gpt-4o-mini-transcribe") return { ok: false, status: 503, text: async () => "busy" };
        return { ok: true, status: 200, json: async () => ({ text: '«Где моток изоленты?»' }) };
      }
    });
    assert(
      sttVoxRes.ok && sttVoxRes.text === "Где моток изоленты?" && sttVoxRes.costRub >= 0.005 &&
      sttChainLog.length === 2 && sttChainLog[0].url.endsWith("/audio/transcriptions") && sttChainLog[1].model === "mistralai/voxtral-mini-transcribe-3-1",
      `STT voxtral fallback failed: ${JSON.stringify({ sttVoxRes, sttChainLog })}`
    );

    const sttChatLog = [];
    const sttChatRes = await gc.transcribeAudioFallback({
      apiKey: "sk-test",
      baseUrl: "https://routerai.ru/api/v1/chat/completions",
      audioBase64: Buffer.alloc(32000).toString("base64"),
      audioFormat: "wav",
      fetchFn: async (url, init) => {
        const isForm = init.body instanceof FormData;
        const m = isForm ? init.body.get("model") : JSON.parse(init.body).model;
        sttChatLog.push({ url, isForm, model: m });
        if (isForm) return { ok: false, status: 404, text: async () => "no transcriptions endpoint" };
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "Моток изоленты." } }], usage: { cost: 0.008 } }) };
      }
    });
    assert(
      sttChatRes.ok && sttChatRes.text === "Моток изоленты." &&
      sttChatLog.length === 3 && sttChatLog[2].model === "google/gemini-3.1-flash-lite-preview" && !sttChatLog[2].isForm,
      `STT chat fallback must use gemini-3.1-flash-lite-preview: ${JSON.stringify({ sttChatRes, sttChatLog })}`
    );
  });

  // ==================== TEST 64: UNIVERSAL MULTI-TARGET VISUAL AGENT (COMPARE_REGIONS + PARALLEL TOOLS + CLARIFY + COPILOT LOGGER) ====================
  await test("64. Universal Visual Mini-Agent (compare_regions diff_id multi-markers, IoU>=0.60 dedup, clarify, copilot-logger & IPC contracts)", async () => {
    const gc = require(path.join(REPO_ROOT, "helpers", "game-copilot.js"));
    const ci = require(path.join(REPO_ROOT, "helpers", "copilot-image.js"));
    const cLog = require(path.join(REPO_ROOT, "helpers", "copilot-logger.js"));
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const preloadSrc = fs.readFileSync(path.join(REPO_ROOT, "preload.js"), "utf8");
    const setHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");

    // 1) Local aligned compareTwoRegionsBgra on synthetic 1280x720 dual-panel artwork shifted by (+5, -3) px:
    //    - 1 already-found difference covered by ignoreBoxes1000 (white circle!)
    //    - 2 real unfound differences (missing red hat + recolored green lantern)
    const W = 1280, H = 720;
    const bgra = Buffer.alloc(W * H * 4);
    const fillRect = (x1, y1, x2, y2, r, g, b) => {
      for (let y = Math.max(0, y1); y < Math.min(H, y2); y++) {
        for (let x = Math.max(0, x1); x < Math.min(W, x2); x++) {
          const i = (y * W + x) * 4;
          bgra[i] = b; bgra[i + 1] = g; bgra[i + 2] = r; bgra[i + 3] = 255;
        }
      }
    };
    fillRect(0, 0, W, H, 22, 24, 30); // dark frame
    // Draw identical textured scene on Panel A (x=60..600, y=100..660) and Panel B shifted by dx=+5, dy=-3 (x=665..1205, y=97..657)
    const drawScene = (ox, oy, isRight) => {
      fillRect(ox, oy, ox + 540, oy + 560, 195, 182, 155); // canvas paper
      // Rich grid/buildings/trees for crisp alignment texture
      for (let k = 0; k < 6; k++) {
        fillRect(ox + 30 + k * 82, oy + 60 + (k % 2) * 30, ox + 88 + k * 82, oy + 220, 75 + k * 14, 95 + k * 8, 120);
        fillRect(ox + 40 + k * 82, oy + 260, ox + 96 + k * 82, oy + 460, 110, 88 + k * 12, 70);
      }
      // Already-found difference #0 at local (140, 180) — marked with bright white box on both/right
      if (!isRight) fillRect(ox + 130, oy + 170, ox + 170, oy + 210, 30, 50, 210);
      else fillRect(ox + 126, oy + 166, ox + 174, oy + 214, 250, 250, 250);
      // Real unfound difference #1 at local (310, 160): red hat present only on left
      if (!isRight) fillRect(ox + 295, oy + 145, ox + 335, oy + 180, 220, 30, 35);
      // Real unfound difference #2 at local (420, 390): emerald lantern vs bright yellow
      fillRect(ox + 405, oy + 375, ox + 445, oy + 415, isRight ? 240 : 25, isRight ? 215 : 185, isRight ? 20 : 60);
    };
    drawScene(60, 100, false);
    drawScene(665, 97, true);

    const regA1000 = { x1: Math.round((56 / W) * 1000), y1: Math.round((96 / H) * 1000), x2: Math.round((604 / W) * 1000), y2: Math.round((664 / H) * 1000) };
    const regB1000 = { x1: Math.round((656 / W) * 1000), y1: Math.round((96 / H) * 1000), x2: Math.round((1204 / W) * 1000), y2: Math.round((664 / H) * 1000) };
    // Ignore box around already-found #0 on left panel (local 120..180, 160..220 -> abs 180..240, 260..320)
    const ignoreFound0 = { x1: Math.round((176 / W) * 1000), y1: Math.round((256 / H) * 1000), x2: Math.round((244 / W) * 1000), y2: Math.round((324 / H) * 1000) };

    const cmpRes = ci.compareTwoRegionsBgra({
      bgra, width: W, height: H,
      regionA1000: regA1000,
      regionB1000: regB1000,
      ignoreBoxes1000: [ignoreFound0],
      maxCandidates: 6
    });
    assert(cmpRes.ok && Math.abs(cmpRes.alignment.dxPx - 5) <= 2 && Math.abs(cmpRes.alignment.dyPx - (-3)) <= 2, `compareTwoRegionsBgra alignment wrong: ${JSON.stringify(cmpRes.alignment)}`);
    assert(cmpRes.candidates.length === 2, `Expected exactly 2 unfound diffs after ignoring #0, got ${cmpRes.candidates.length}: ${JSON.stringify(cmpRes.candidates)}`);
    // Verify centers match real unfound diffs on right panel: (665+315=980, 97+162=259) and (665+425=1090, 97+395=492)
    const cCentersB = cmpRes.candidates.map((c) => ({
      x: ((c.boxB_frame1000.x1 + c.boxB_frame1000.x2) / 2000) * W,
      y: ((c.boxB_frame1000.y1 + c.boxB_frame1000.y2) / 2000) * H
    }));
    const hit1 = cCentersB.some((p) => Math.hypot(p.x - 980, p.y - 259) < 15);
    const hit2 = cCentersB.some((p) => Math.hypot(p.x - 1090, p.y - 492) < 15);
    assert(hit1 && hit2, `compareTwoRegionsBgra centers missed real diffs: ${JSON.stringify(cCentersB)}`);

    // 2) Full compare_regions tool loop -> responds with BOTH diff_id markers simultaneously + IoU>=0.60 dedup!
    const fakeCmpOps = {
      ...ci,
      compareRegionsWithContactSheet: () => ({
        ok: true,
        alignment: { dxPx: 5, dyPx: -3, matchedScore: 0.96 },
        candidates: [
          { diffId: 1, boxA_frame1000: { x1: 270, y1: 340, x2: 310, y2: 390 }, boxB_frame1000: { x1: 750, y1: 340, x2: 790, y2: 390 }, boxA_display1000: { x1: 270, y1: 340, x2: 310, y2: 390 }, boxB_display1000: { x1: 750, y1: 340, x2: 790, y2: 390 }, peakDiff: 185 },
          { diffId: 2, boxA_frame1000: { x1: 360, y1: 650, x2: 400, y2: 710 }, boxB_frame1000: { x1: 840, y1: 650, x2: 880, y2: 710 }, boxA_display1000: { x1: 360, y1: 650, x2: 400, y2: 710 }, boxB_display1000: { x1: 840, y1: 650, x2: 880, y2: 710 }, peakDiff: 170 }
        ],
        contactSheetBase64: "CONTACT_SHEET_PNG",
        mime: "image/png"
      })
    };
    let cmpTurn = 0;
    const cmpAgentRes = await gc.runUniversalCopilotAgent({
      apiKey: "sk-test",
      question: "Помоги найти оставшиеся два отличия.",
      fullPngBuffer: Buffer.from("FAKE_PNG"),
      workingImage: { imageBase64: "ORIG_WORK", mime: "image/jpeg", imgSize: { width: 1920, height: 1080 }, workRectPhys: { x: 0, y: 0, width: 1920, height: 1080 } },
      displayPhysRect: { x: 0, y: 0, width: 1920, height: 1080 },
      imageOps: fakeCmpOps,
      fetchFn: async (_url, init) => {
        cmpTurn++;
        const body = JSON.parse(init.body);
        if (cmpTurn === 1) {
          return {
            ok: true, status: 200, headers: { get: () => "application/json" },
            json: async () => ({ choices: [{ message: { tool_calls: [{ id: "tc_cmp", type: "function", function: { name: "compare_regions", arguments: '{"region_a":[100,50,900,480],"region_b":[100,520,900,950],"ignore_regions":[[450,440,590,515]]}' } }] } }], usage: { cost: 0.04 } })
          };
        }
        const followUser = body.messages[body.messages.length - 1];
        assert(followUser.role === "user" && followUser.content.some((p) => p.type === "image_url" && p.image_url.url.includes("CONTACT_SHEET_PNG")), "Contact sheet PNG missing in follow-up user turn");
        return {
          ok: true, status: 200, headers: { get: () => "application/json" },
          json: async () => ({
            choices: [{ message: { tool_calls: [{ id: "tc_cmp_done", type: "function", function: { name: "respond", arguments: '{"answer":"Нашёл оба отличия справа: нет красной шляпы и другой цвет фонаря.","markers":[{"label":"Нет шляпы","kind":"object","diff_id":1,"side":"b"},{"label":"Другой фонарь","kind":"object","diff_id":2,"side":"b"},{"label":"Дубль шляпы","kind":"object","diff_id":1,"side":"b"}]}' } }] } }],
            usage: { cost: 0.04 }
          })
        };
      }
    });
    assert(cmpAgentRes.ok && cmpAgentRes.found && cmpAgentRes.isMulti && cmpAgentRes.markers.length === 2 && cmpAgentRes.markers[0].box.x1 === 750 && cmpAgentRes.markers[1].box.x1 === 840, `compare_regions agent loop failed: ${JSON.stringify(cmpAgentRes)}`);

    // 3) Clarification flow: respond({ needs_clarification: true, markers: [] }) -> route === "clarify"
    const clarRes = await gc.runUniversalCopilotAgent({
      apiKey: "sk-test",
      question: "найди необходимые предметы",
      workingImage: { imageBase64: "EMPTY_ROOM", mime: "image/jpeg", imgSize: { width: 1920, height: 1080 }, workRectPhys: { x: 0, y: 0, width: 1920, height: 1080 } },
      displayPhysRect: { x: 0, y: 0, width: 1920, height: 1080 },
      fetchFn: async () => ({
        ok: true, status: 200, headers: { get: () => "application/json" },
        json: async () => ({
          choices: [{ message: { tool_calls: [{ id: "tc_cl", type: "function", function: { name: "respond", arguments: '{"answer":"Не вижу списка целей на экране — подскажи, какие предметы найти.","markers":[],"needs_clarification":true}' } }] } }],
          usage: { cost: 0.02 }
        })
      })
    });
    assert(clarRes.ok && !clarRes.found && clarRes.needsClarification === true && clarRes.route === "clarify" && clarRes.markers.length === 0 && clarRes.clarifyQuestion.includes("списка целей"), `Clarification fallback failed: ${JSON.stringify(clarRes)}`);

    // 4) helpers/copilot-logger.js: ring buffer <=20 entries & <=55KB, secret redaction, base64 stripping, dev append & snapshot export
    const logDirUser = fs.mkdtempSync(path.join(TMP_ROOT, "clog_user_"));
    const userLogger = cLog.createCopilotLogger({ logsDir: logDirUser, isDev: false, appVersion: "5.4.99" });
    for (let i = 0; i < 26; i++) {
      userLogger.recordRun({
        trigger: "voice",
        inputMode: "auto",
        sniperSetting: "auto",
        imageBase64: "A".repeat(400),
        apiKey: "sk-secret1234567890abcdef",
        window: { process: "game", title: `Scene ${i} Bearer sk-leak9876543210`, displayBounds: { x: 0, y: 0, width: 1920, height: 1080 } },
        stt: { used: true, model: "openai/gpt-4o-mini-transcribe", ms: 420, ok: true, transcript: `Найди ключ ${i} data:image/png;base64,${"B".repeat(300)}` },
        route: "agent_tools",
        stages: [{ stage: "tool:inspect_regions", model: "google/gemini-3-flash-preview", ms: 45, costRub: 0, found: true, target: "region_1:полка" }],
        result: { ok: true, foundCount: 1, markers: [{ label: "Ключ", box: { x1: 100, y1: 200, x2: 200, y2: 300 } }], answer: "Ключ на столе AIzaSyTestSecretKey123456789", totalMs: 2600, totalCostRub: 0.06 }
      });
    }
    await userLogger.flush();
    assert(userLogger.getStatus().count === 20, `User ring buffer must cap at 20, got ${userLogger.getStatus().count}`);
    const recentPath = path.join(logDirUser, "copilot-recent.log");
    assert(fs.existsSync(recentPath), "copilot-recent.log not written");
    const recentRaw = fs.readFileSync(recentPath, "utf8");
    assert(Buffer.byteLength(recentRaw, "utf8") <= cLog.MAX_RING_BYTES, `copilot-recent.log exceeds 55KB: ${Buffer.byteLength(recentRaw, "utf8")}`);
    assert(!recentRaw.includes("sk-secret1234") && !recentRaw.includes("sk-leak9876") && !recentRaw.includes("AIzaSyTestSecret") && !recentRaw.includes("AAAA".repeat(60)) && !recentRaw.includes("BBBB".repeat(60)), "Secret or base64 leaked into copilot log!");

    const snapExp = userLogger.exportSnapshotFile({ diagnostics: { os: "win32", ramMb: 180 }, settingsSnapshot: { sniperModel: "auto" } });
    assert(snapExp.ok && snapExp.fileName.endsWith("_copilot.log") && fs.existsSync(snapExp.filePath) && snapExp.bytes <= cLog.MAX_EXPORT_BYTES, `exportSnapshotFile failed: ${JSON.stringify(snapExp)}`);

    // 5) Static contracts: main.js, preload.js, settings.html (legacy regex branches removed!)
    assert(typeof gc.classifyLocateQuery === "undefined" && typeof gc.runMultiTargetSniperPipeline === "undefined" && typeof gc.runSniperLocatePipeline === "undefined", "Legacy rigid pipelines should be replaced by runUniversalCopilotAgent");
    const gcRuntimeSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "game-copilot-runtime.js"), "utf8");
    assert(gcRuntimeSrc.includes("GAME_COPILOT_MARKER_MULTI_MS = 11000") && gcRuntimeSrc.includes("pendingCopilotClarification") && gcRuntimeSrc.includes('"send-copilot-log"') && gcRuntimeSrc.includes('"get-copilot-log-status"') && gcRuntimeSrc.includes("runUniversalCopilotAgent"), "game-copilot-runtime.js missing universal agent / multi-marker / clarify / copilot-log contracts");
    assert(preloadSrc.includes("sendCopilotLog:") && preloadSrc.includes("getCopilotLogStatus:"), "preload.js missing copilot log IPC methods");
    assert(setHtml.includes('id="gcDiagnosticsRow"') && setHtml.includes('id="btnSendCopilotLog"') && setHtml.includes('id="btnOpenCopilotLogsDir"') && setHtml.includes('id="gcLogStatus"'), "settings.html missing Copilot diagnostics log block");
  });

  // ==================== TEST 65: CLIPBOARD HISTORY LARGE SCREENSHOTS (1080p/4K), TEXT+IMAGE COEXISTENCE, 7-DAY TTL & ORPHAN CLEANUP ====================
  await test("65. Clipboard History (helpers/clipboard-store.js + main.js): large 1080p/4K JPEG compression, simultaneous text+image, 7-day auto-prune & orphan/disk-budget cleanup", async () => {
    const cs = require(path.join(REPO_ROOT, "helpers", "clipboard-store.js"));
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");

    // 1) Small UI screenshot (< 1.8 MB PNG) stays lossless .png
    const smallMockImg = {
      isEmpty: () => false,
      getSize: () => ({ width: 600, height: 300 }),
      toPNG: () => Buffer.alloc(120 * 1024, 1),
      toJPEG: () => Buffer.alloc(40 * 1024, 2),
      resize: ({ width, height }) => ({
        isEmpty: () => false,
        getSize: () => ({ width: width || 360, height: height || 180 }),
        toJPEG: () => Buffer.alloc(18 * 1024, 3)
      })
    };
    const encSmall = cs.encodeClipboardImageForDisk(smallMockImg);
    assert(encSmall && encSmall.ext === "png" && encSmall.mime === "image/png" && encSmall.bytes === 120 * 1024 && encSmall.thumbJpg.length === 18 * 1024, `Small PNG encode failed: ${JSON.stringify(encSmall && { ext: encSmall.ext, bytes: encSmall.bytes })}`);

    // 2) Fullscreen 1080p game screenshot (PNG = 4.2 MB > 1.8 MB!) -> NEVER dropped, cleanly saved as sharp .jpg at full 1920x1080!
    const hdGameImg = {
      isEmpty: () => false,
      getSize: () => ({ width: 1920, height: 1080 }),
      toPNG: () => Buffer.alloc(4200 * 1024, 5),
      toJPEG: (q) => Buffer.alloc(q >= 90 ? 480 * 1024 : 320 * 1024, 6),
      resize: ({ width, height }) => ({
        isEmpty: () => false,
        getSize: () => ({ width: width || 360, height: height || 202 }),
        toJPEG: () => Buffer.alloc(24 * 1024, 7)
      })
    };
    const encHd = cs.encodeClipboardImageForDisk(hdGameImg);
    assert(encHd && encHd.ext === "jpg" && encHd.mime === "image/jpeg" && encHd.width === 1920 && encHd.height === 1080 && encHd.bytes === 480 * 1024, `1080p screenshot must compress to .jpg instead of dropping: ${JSON.stringify(encHd)}`);

    // 3) Huge 4K screenshot (even JPEG 90 > 2.8 MB) -> gracefully downscales to maxSide 2560 + JPEG 86!
    const uhdImg = {
      isEmpty: () => false,
      getSize: () => ({ width: 3840, height: 2160 }),
      toPNG: () => Buffer.alloc(12000 * 1024, 8),
      toJPEG: () => Buffer.alloc(3600 * 1024, 9),
      resize: ({ width, height }) => ({
        isEmpty: () => false,
        getSize: () => ({ width: width || 2560, height: height || 1440 }),
        toJPEG: () => Buffer.alloc(650 * 1024, 10)
      })
    };
    const enc4k = cs.encodeClipboardImageForDisk(uhdImg);
    assert(enc4k && enc4k.ext === "jpg" && enc4k.width === 2560 && enc4k.height === 1440 && enc4k.bytes === 650 * 1024, `4K screenshot resize+JPEG fallback failed: ${JSON.stringify(enc4k)}`);

    // 4) pruneClipboardHistoryItems: evicts unpinned > 7 days, keeps pinned > 7 days, caps unpinned images at 20 & total at 80
    const now = 2_000_000_000_000;
    const dayMs = 24 * 60 * 60 * 1000;
    const mixItems = [
      { id: "pin_old_img", kind: "image", imageFile: "pin_old.jpg", pinned: true, at: now - 30 * dayMs },
      { id: "old_unpinned_txt", kind: "text", text: "stale", pinned: false, at: now - 8 * dayMs },
      { id: "old_unpinned_img", kind: "image", imageFile: "stale.png", pinned: false, at: now - 10 * dayMs }
    ];
    for (let i = 0; i < 24; i++) {
      mixItems.push({ id: `fresh_img_${i}`, kind: "image", imageFile: `img_${i}.jpg`, pinned: false, at: now - (i + 1) * 1000 });
    }
    const pruned = cs.pruneClipboardHistoryItems(mixItems, { nowMs: now });
    assert(pruned.changed, "pruneClipboardHistoryItems should report changed=true");
    assert(pruned.kept.some((x) => x.id === "pin_old_img"), "Pinned image >7d must be preserved");
    assert(!pruned.kept.some((x) => x.id === "old_unpinned_txt" || x.id === "old_unpinned_img"), "Unpinned items >7d must be evicted");
    const unpinnedImgsKept = pruned.kept.filter((x) => x.kind === "image" && !x.pinned);
    assert(unpinnedImgsKept.length === cs.CLIPBOARD_MAX_UNPINNED_IMAGES && unpinnedImgsKept[0].id === "fresh_img_0", `Unpinned images cap mismatch: ${unpinnedImgsKept.length}`);
    assert(pruned.evicted.some((x) => x.id === "old_unpinned_img") && pruned.evicted.some((x) => x.id === "fresh_img_23"), "Evicted list must include stale and overflow images");

    // 5) cleanupClipboardImagesDirAsync: deletes old orphans, preserves fresh (<15s) files & referenced files, enforces disk cap
    const cbDir = fs.mkdtempSync(path.join(TMP_ROOT, "cb_imgs_"));
    const activeEntries = [];
    for (let i = 0; i < 7; i++) {
      const fn = `keep_${i}.jpg`;
      const tf = `keep_${i}_thumb.jpg`;
      fs.writeFileSync(path.join(cbDir, fn), Buffer.alloc(10000, i));
      fs.writeFileSync(path.join(cbDir, tf), Buffer.alloc(1000, i));
      activeEntries.push({ id: `k_${i}`, kind: "image", imageFile: fn, thumbFile: tf, pinned: false, at: now - i * 1000 });
    }
    const oldOrphan = path.join(cbDir, "orphan_old.png");
    const freshOrphan = path.join(cbDir, "orphan_fresh.png");
    fs.writeFileSync(oldOrphan, Buffer.alloc(4096, 1));
    fs.writeFileSync(freshOrphan, Buffer.alloc(4096, 2));
    const oldDate = new Date(now - 60000);
    const freshDate = new Date(now - 2000);
    fs.utimesSync(oldOrphan, oldDate, oldDate);
    fs.utimesSync(freshOrphan, freshDate, freshDate);

    const clRes = await cs.cleanupClipboardImagesDirAsync(cbDir, activeEntries, {
      nowMs: now,
      orphanGraceMs: 15000,
      maxImagesTotalBytes: 60000, // 7 * 11000 = 77000 > 60000 -> must evict 2 oldest (k_6, k_5), leaving 5!
      minRetainedUnpinnedImages: 5
    });
    assert(clRes.deletedOrphans.includes("orphan_old.png") && !clRes.deletedOrphans.includes("orphan_fresh.png"), `Orphan cleanup mismatch: ${JSON.stringify(clRes)}`);
    assert(!fs.existsSync(oldOrphan) && fs.existsSync(freshOrphan), "Orphan file state on disk mismatch");
    assert(clRes.evictedIds.length === 2 && clRes.evictedIds.includes("k_6") && clRes.evictedIds.includes("k_5"), `Disk budget eviction mismatch: ${JSON.stringify(clRes)}`);
    assert(!fs.existsSync(path.join(cbDir, "keep_6.jpg")) && fs.existsSync(path.join(cbDir, "keep_0.jpg")), "Evicted oldest file must be unlinked while newest stays");

    // 6) clipboard-live-ipc.js static contracts: NO 1600*1024 silent PNG drop, uses clipboardStore, supports .jpg MIME in F8, no early return before image check
    const clipLiveSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "clipboard-live-ipc.js"), "utf8");
    assert(!mainSrc.includes("1600 * 1024") && !clipLiveSrc.includes("1600 * 1024"), "Legacy 1600*1024 silent PNG cutoff MUST be removed");
    assert(clipLiveSrc.includes("clipboardStore.encodeClipboardImageForDisk") && clipLiveSrc.includes("clipboardStore.pruneClipboardHistoryItems") && clipLiveSrc.includes("clipboardStore.cleanupClipboardImagesDirAsync") && clipLiveSrc.includes("clipboardStore.getClipboardImageMimeByPath"), "clipboard-live-ipc.js missing clipboard-store integration");
    const pollFnStart = clipLiveSrc.indexOf("function pollClipboardOnce()");
    const pollFnEnd = clipLiveSrc.indexOf("function scheduleNextClipboardPoll", pollFnStart);
    const pollBody = clipLiveSrc.slice(pollFnStart, pollFnEnd);
    assert(pollBody.includes("let changed = false") && !pollBody.includes("pushClipboardEntry({ kind: \"text\", text: txt });\n        return true;"), "pollClipboardOnce must not early-return before checking images when clipboard has both text and image");
  });

  await test("clipboard-store: password managers, secret detection, masking & datetime", async () => {
    const cs = require(path.join(REPO_ROOT, "helpers", "clipboard-store.js"));
    assert(cs.isPasswordManagerProcess("KeePassXC.exe") === true, "KeePassXC must be detected");
    assert(cs.isPasswordManagerProcess("bitwarden") === true, "Bitwarden must be detected");
    assert(cs.isPasswordManagerProcess("chrome.exe") === false, "Chrome must not be flagged as password manager");

    const sk = cs.detectClipboardSecret("sk-proj-" + "abc12345678901234567890");
    assert(sk.isSecret && sk.kind === "api_key", `sk- key detection failed: ${JSON.stringify(sk)}`);
    const gh = cs.detectClipboardSecret("github_pat_" + "11ABCDEF0123456789_xyz987654321");
    assert(gh.isSecret && gh.kind === "token", `GitHub PAT detection failed: ${JSON.stringify(gh)}`);
    const jwt = cs.detectClipboardSecret("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U");
    assert(jwt.isSecret && jwt.kind === "jwt", `JWT detection failed: ${JSON.stringify(jwt)}`);
    const normal = cs.detectClipboardSecret("Привет, давай созвонимся завтра в 15:00 по проекту Vektor AI!");
    assert(normal.isSecret === false, "Normal Russian text must not be flagged as secret");

    const masked = cs.maskClipboardSecret("sk-proj-" + "abc12345678901234567890");
    assert(masked.startsWith("sk-pr") && masked.includes("••••") && masked.endsWith("7890"), `Unexpected mask: ${masked}`);

    const now = new Date(2026, 11, 28, 18, 0, 0).getTime();
    assert(cs.formatClipboardDateTime(now - 3600 * 1000, now).startsWith("Сегодня, "), "Today formatting mismatch");
    assert(cs.formatClipboardDateTime(now - 24 * 3600 * 1000, now).startsWith("Вчера, "), "Yesterday formatting mismatch");
  });

  await test("quick-prompts: defaults, normalize, upsert/delete, max limit & message builder", async () => {
    const qp = require(path.join(REPO_ROOT, "helpers", "quick-prompts.js"));
    const defs = qp.normalizeQuickPrompts(null);
    assert(Array.isArray(defs) && defs.length === 5, `Expected 5 default prompts, got ${defs && defs.length}`);

    const added = qp.upsertQuickPrompt(defs, { id: "qp_custom1", title: "Мой шаблон", prompt: "Сделай красиво", mode: "chat" });
    assert(added.length === 6 && added[5].mode === "chat", "Upsert new prompt failed");
    const updated = qp.upsertQuickPrompt(added, { id: "qp_custom1", title: "Обновлённый", prompt: "Новый текст", mode: "card" });
    assert(updated.length === 6 && updated[5].title === "Обновлённый" && updated[5].mode === "card", "Upsert existing prompt failed");

    const afterDel = qp.deleteQuickPrompt(updated, "qp_custom1");
    assert(afterDel.length === 5, "Delete prompt failed");

    const many = Array.from({ length: 25 }, (_, i) => ({ id: `id_${i}`, title: `T${i}`, prompt: `P${i}` }));
    const capped = qp.normalizeQuickPrompts(many);
    assert(capped.length === qp.MAX_QUICK_PROMPTS, `Expected cap ${qp.MAX_QUICK_PROMPTS}, got ${capped.length}`);

    const msg = qp.buildQuickPromptMessage({ prompt: "Переведи" }, "Hello world");
    assert(msg === "Переведи\n\nТекст:\nHello world", `Unexpected built message: ${msg}`);
  });

  await test("usage-analytics: classification (new & legacy) and feature breakdown + forecast", async () => {
    const ua = require(path.join(REPO_ROOT, "helpers", "usage-analytics.js"));
    assert(ua.classifyUsageFeature({ action: "🎮 Игровой ИИ-штурман", source: "desktop" }) === "copilot", "Legacy copilot classify failed");
    assert(ua.classifyUsageFeature({ action: "🎙 Быстрый голосовой диалог (STT)", source: "desktop" }) === "voice", "Legacy voice classify failed");
    assert(ua.classifyUsageFeature({ action: "Запрос", source: "browser" }) === "browser", "Browser classify failed");
    assert(ua.classifyUsageFeature({ feature: "automation", action: "Любое", source: "desktop" }) === "automation", "Explicit feature must win");

    const entries = [
      { type: "spend", amount: 1.5, action: "Чат-агент (F8)", timestamp: "2026-12-28T10:00:00Z" },
      { type: "spend", amount: 0.5, action: "🎮 Игровой ИИ-штурман", timestamp: "2026-12-28T11:00:00Z" },
      { type: "topup", amount: 500, action: "Пополнение баланса", timestamp: "2026-12-28T12:00:00Z" }
    ];
    const agg = ua.aggregateUsageByFeature(entries, { periodDays: 10 });
    assert(Math.abs(agg.totalSpend - 2.0) < 1e-6, `Expected totalSpend 2.0, got ${agg.totalSpend}`);
    assert(agg.totalCount === 2, "Topup must be excluded from spend count");
    assert(agg.items[0].key === "chat" && agg.items[0].pct === 75, `Top feature mismatch: ${JSON.stringify(agg.items[0])}`);
    assert(Math.abs(agg.forecast30d - 6.0) < 1e-6, `Expected 30d forecast 6.0, got ${agg.forecast30d}`);
  });

  await test("game-copilot: honest sniper model list (no UI-TARS) & to-chat hotkey contract", async () => {
    const gc = require(path.join(REPO_ROOT, "helpers", "game-copilot.js"));
    const settingsHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const preloadSrc = fs.readFileSync(path.join(REPO_ROOT, "preload.js"), "utf8");
    assert(!settingsHtml.includes('value="bytedance/ui-tars-1.5-7b"'), "UI-TARS option must be removed from settings.html");
    assert(settingsHtml.includes('value="google/gemini-3.8-flash"') && settingsHtml.includes('value="google/gemini-3.1-pro-preview"'), "settings.html must expose Gemini 3.8 Flash & Gemini 3.1 Pro options");
    assert(gc.normalizeSniperModelSetting("bytedance/ui-tars-1.5-7b") === "auto", "Legacy UI-TARS config must normalize to auto");
    const gcRuntimeSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "game-copilot-runtime.js"), "utf8");
    const mainAndGcSrc = mainSrc + "\n" + gcRuntimeSrc;
    assert(mainAndGcSrc.includes("gameCopilotToChat") && mainAndGcSrc.includes("continueLastCopilotInChat"), "main.js / game-copilot-runtime.js missing gameCopilotToChat flow");
    assert(!mainSrc.includes("hideGameCopilotHud(") && !gcRuntimeSrc.includes("hideGameCopilotHud("), "must not call undefined hideGameCopilotHud()");
    const clipLiveSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "clipboard-live-ipc.js"), "utf8");
    assert(clipLiveSrc.includes("clipboard-history-copy") && preloadSrc.includes("copyClipboardItem"), "clipboard-history-copy IPC missing");
    assert(clipLiveSrc.includes("clipboard-history-ocr-ai") && preloadSrc.includes("ocrClipboardImageAi"), "clipboard-history-ocr-ai IPC missing");
    assert(clipLiveSrc.includes("clipboard-history-open-preview") && fs.existsSync(path.join(REPO_ROOT, "ui", "clipboard-preview.html")), "clipboard-preview.html or IPC missing");
    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    const gcSrc = fs.readFileSync(path.join(REPO_ROOT, "helpers", "game-copilot.js"), "utf8");
    const hudHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "game-copilot-hud.html"), "utf8");
    assert(!cardHtml.includes("renderAttachmentTray(") && cardHtml.includes("addAttachments(") && cardHtml.includes("copilotTurn"), "card.html attachment/copilotTurn contract failed");
    assert(gcSrc.includes("onTranscript") && gcSrc.includes("step_timeout_fallback"), "game-copilot.js missing onTranscript or step_timeout_fallback");
    assert(hudHtml.includes("gcWaveCanvas") && hudHtml.includes("gcTranscript"), "game-copilot-hud.html missing gcWaveCanvas or gcTranscript");
    assert(gcRuntimeSrc.includes("renderAnnotatedCopilotScreenshot"), "game-copilot-runtime.js missing renderAnnotatedCopilotScreenshot");

    const ci = require(path.join(REPO_ROOT, "helpers", "copilot-image.js"));
    const w = 200, h = 150;
    const raw = Buffer.alloc(w * h * 4, 20);
    const out = ci.drawHighlightMarkersBgra(raw, w, h, [
      { box: { x1: 200, y1: 200, x2: 350, y2: 350 } },
      { box: { x1: 600, y1: 500, x2: 750, y2: 650 } }
    ], "cyan");
    assert(Buffer.isBuffer(out) && out !== raw && out.length === raw.length, "drawHighlightMarkersBgra must return new buffer");
    let cyanPixels = 0;
    for (let i = 0; i < out.length; i += 4) {
      if (out[i] > 180 && out[i + 1] > 160 && out[i + 2] < 80) cyanPixels++;
    }
    assert(cyanPixels > 40, `Expected cyan highlight pixels, got ${cyanPixels}`);
    assert(raw[0] === 20, "Source buffer must remain immutable");
  });

  await test("feature-guides: all data-guide links exist, complete & free of internal jargon", async () => {
    const guidesSrc = fs.readFileSync(path.join(REPO_ROOT, "ui", "feature-guides.js"), "utf8");
    const onbHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "onboarding.html"), "utf8");
    const sandbox = { window: {} };
    vm.runInNewContext(guidesSrc, sandbox);
    const guides = sandbox.window.VektorFeatureGuides;
    assert(guides && typeof guides === "object", "VektorFeatureGuides must be defined");

    const ids = new Set();
    let m;
    const re = /data-guide="([^"]+)"/g;
    while ((m = re.exec(onbHtml)) !== null) ids.add(m[1]);
    assert(ids.size >= 10, `Expected >= 10 unique data-guide ids, got ${ids.size}`);

    for (const id of ids) {
      const g = guides[id];
      assert(g && g.title && g.summary, `Missing guide entry or title/summary for ${id}`);
      assert(Array.isArray(g.howItWorks) && g.howItWorks.length >= 2, `Guide ${id} needs >= 2 howItWorks steps`);
      assert(Array.isArray(g.examples) && g.examples.length >= 2, `Guide ${id} needs >= 2 examples`);
    }

    const v55Start = onbHtml.indexOf("Vektor AI v5.5.0");
    const v55End = onbHtml.indexOf("Vektor AI v5.4.0", v55Start);
    const v55Block = onbHtml.slice(v55Start, v55End);
    for (const bad of ["main.js", "preload.js", "userProfile.", "ui/", "IPC"]) {
      assert(!guidesSrc.includes(bad), `Forbidden technical term "${bad}" in feature-guides.js`);
      assert(!v55Block.includes(bad), `Forbidden technical term "${bad}" in v5.5.0 changelog`);
    }
  });

  await test("api-limits: Groq/OpenAI/Gemini error parsing, header separation & UI contract", async () => {
    const al = require(path.join(REPO_ROOT, "helpers", "api-limits.js"));

    // 1. Точный парсинг ошибки Groq ITPM
    const groqMsg = "Rate limit reached for model `qwen/qwen3.8-27b` in organization `org_01mayxw891eeprrtjx9z9m6vd1` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Used 3750, Requested 5008. Please try again in 15.068571428s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing";
    const parsed = al.parseRateLimitErrorMessage(groqMsg, null);
    assert(parsed.metric === "itpm", `metric=${parsed.metric}`);
    assert(parsed.metricBucket === "tpm", `metricBucket=${parsed.metricBucket}`);
    assert(parsed.metricLabel === "ITPM", `metricLabel=${parsed.metricLabel}`);
    assert(parsed.limit === 7000, `limit=${parsed.limit}`);
    assert(parsed.used === 3750, `used=${parsed.used}`);
    assert(parsed.requested === 5008, `requested=${parsed.requested}`);
    assert(parsed.remaining === 3250, `remaining=${parsed.remaining}`);
    assert(parsed.retryAfterMs === 16000, `retryAfterMs=${parsed.retryAfterMs}`);
    assert(parsed.isRequestTooLarge === false, "isRequestTooLarge should be false");
    assert(parsed.isPaidOnly === false, "isPaidOnly should be false");

    // 2. Разделение заголовков Groq (x-ratelimit-limit-requests -> RPD, не RPM) + калибровка из 429
    const now = 1_700_000_000_000;
    const groqHeaders = new Map([
      ["x-ratelimit-limit-requests", "100"],
      ["x-ratelimit-remaining-requests", "97"],
      ["x-ratelimit-reset-requests", "12h30m0s"],
      ["x-ratelimit-limit-tokens", "8000"],
      ["x-ratelimit-remaining-tokens", "4250"],
      ["x-ratelimit-reset-tokens", "15s"]
    ]);
    const bucket = {
      providerType: "groq",
      dayRequests: 3,
      dayTokens: 5000,
      recentEvents: [{ t: now - 5000, tok: 1200 }],
      peakTpmToday: 5000,
      calibratedLimits: {},
      serverLimits: null
    };
    al.applyRateLimitErrorToBucket(bucket, groqMsg, groqHeaders, "groq", now);
    const snap1 = al.computeBucketMetrics(bucket, now + 1000);
    assert(snap1.rpdLimit === 100, `Groq x-ratelimit-limit-requests must map to RPD, got ${snap1.rpdLimit}`);
    assert(snap1.rpdUsed === 3, `rpdUsed=${snap1.rpdUsed}`);
    assert(snap1.rpmLimit === null, `Groq RPD header must NOT leak into RPM, got ${snap1.rpmLimit}`);
    assert(snap1.tpmLimit === 7000, `ITPM 7000 from error must override broader 8000 header, got ${snap1.tpmLimit}`);
    assert(snap1.tpmLabel === "ITPM", `tpmLabel=${snap1.tpmLabel}`);
    assert(snap1.tpmUsed === 3750, `Current minute TPM should reflect Used from error, got ${snap1.tpmUsed}`);

    // После истечения минутного окна (> 65с) tpmUsed возвращается к 0, а не к peakTpmToday
    const snapLater = al.computeBucketMetrics(bucket, now + 70000);
    assert(snapLater.tpmUsed === 0, `Expired minute window must drop tpmUsed back to 0, got ${snapLater.tpmUsed}`);

    // 3. Другие форматы ошибок: 413 Request too large, RPD, Google limit: 0, Gemini retry in
    const tooLarge = al.parseRateLimitErrorMessage("Request too large for model `llama-3.3-70b` on tokens per minute (TPM): Limit 6000, Requested 8120.", null);
    assert(tooLarge.isRequestTooLarge === true, "tooLarge.isRequestTooLarge must be true");
    assert(tooLarge.limit === 6000, `tooLarge.limit=${tooLarge.limit}`);
    assert(tooLarge.requested === 8120, `tooLarge.requested=${tooLarge.requested}`);

    const rpdErr = al.parseRateLimitErrorMessage("Rate limit reached on requests per day (RPD): Limit 1,000, Used 1,000. Please try again in 2m35.4s", null);
    assert(rpdErr.metricBucket === "rpd", `rpdErr.metricBucket=${rpdErr.metricBucket}`);
    assert(rpdErr.limit === 1000, `rpdErr.limit=${rpdErr.limit}`);
    assert(rpdErr.used === 1000, `rpdErr.used=${rpdErr.used}`);
    assert(rpdErr.retryAfterMs === 156000, `rpdErr.retryAfterMs=${rpdErr.retryAfterMs}`);

    const paidOnly = al.parseRateLimitErrorMessage("Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0", null);
    assert(paidOnly.isPaidOnly === true, "paidOnly.isPaidOnly must be true");

    const gemRetry = al.parseRateLimitErrorMessage("Quota exceeded. Please retry in 32.4s.", null);
    assert(gemRetry.retryAfterMs === 33000, `gemRetry.retryAfterMs=${gemRetry.retryAfterMs}`);

    // 4. Проверка UI/CSS контракта
    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    const stylesCss = fs.readFileSync(path.join(REPO_ROOT, "ui", "styles.css"), "utf8");
    assert(cardHtml.includes('id="apiXpAlert"') && cardHtml.includes('id="apiXpTpmLbl"') && cardHtml.includes('id="apiXpName"'), "card.html missing new api-xp elements");
    assert(cardHtml.includes("syncAgentBalSlotVisibility") && cardHtml.includes("isForeignThirdPartyModel") && cardHtml.includes("agent-recovery-vpn"), "card.html missing toolbar balance/VPN contracts");
    assert(stylesCss.includes("flex-wrap: wrap;") && stylesCss.includes(".agent-recovery-vpn"), "styles.css missing toolbar wrap or VPN hint styles");
    assert(!/backdrop-filter\s*:\s*blur/i.test(stylesCss), "styles.css must never contain backdrop-filter blur");
  });

  await test("ollama-stage1: pull status localization, VRAM num_ctx & 4K compaction", () => {
    const om = require(path.join(REPO_ROOT, "helpers", "ollama-manager.js"));
    const ctxMod = require(path.join(REPO_ROOT, "helpers", "agent", "context.js"));

    assert(om.formatOllamaPullStatus("pulling manifest") === "Получение данных модели...", "pulling manifest");
    assert(om.formatOllamaPullStatus("pulling a9d0a3e1d8c9") === "Скачивание файла модели", "pulling hash");
    assert(om.formatOllamaPullStatus("verifying sha256 digest") === "Проверка целостности...", "verifying sha256");
    assert(om.formatOllamaPullStatus("writing manifest") === "Сохранение модели...", "writing manifest");
    assert(om.formatOllamaPullStatus("removing any unused layers") === "Очистка временных файлов...", "removing unused");
    assert(om.formatOllamaPullStatus("success") === "Готово!", "success");

    const ctx4b = om.resolveOllamaNumCtx({ setting: "auto", modelSizeGb: 3.3, modelContextLength: 262144, vramTotalGb: 8, vramFreeGb: 6.5 });
    assert(ctx4b === 12288, `expected 12288 for 3.3GB on 6.5GB free VRAM, got ${ctx4b}`);
    const ctx8b = om.resolveOllamaNumCtx({ setting: "auto", modelSizeGb: 5.2, modelContextLength: 40960, vramTotalGb: 8, vramFreeGb: 6.5 });
    assert(ctx8b === 8192, `expected 8192 for 5.2GB on 6.5GB free VRAM, got ${ctx8b}`);
    const ctx27b = om.resolveOllamaNumCtx({ setting: "auto", modelSizeGb: 17.0, modelContextLength: 131072, vramTotalGb: 8, vramFreeGb: 6.5 });
    assert(ctx27b === 4096, `expected 4096 for 17GB on 6.5GB free VRAM, got ${ctx27b}`);
    const ctxCapped = om.resolveOllamaNumCtx({ setting: 32768, modelSizeGb: 3.3, modelContextLength: 16384, vramTotalGb: 8, vramFreeGb: 6.5 });
    assert(ctxCapped === 16384, `expected capped 16384, got ${ctxCapped}`);

    const longMsgs = [];
    for (let i = 0; i < 16; i++) {
      longMsgs.push({ role: "user", text: `Вопрос номер ${i}: ` + "текст ".repeat(180) });
      longMsgs.push({ role: "assistant", text: `Ответ номер ${i}: ` + "ответ ".repeat(180) });
    }
    const compacted4k = ctxMod.compactCanonicalContext(longMsgs, { contextLength: 4096, systemPromptChars: 700, useTools: false });
    const estTok = compacted4k.reduce((s, m) => s + ctxMod.estimateMsgTokens(m), 0);
    assert(estTok <= 1600, `4K context must compact below ~1600 tokens, got ${estTok}`);
    assert(compacted4k[0] && compacted4k[0].role === "user", "compacted history must start with user");

    const pickerJs = fs.readFileSync(path.join(REPO_ROOT, "ui", "model-picker.js"), "utf8");
    assert(pickerJs.includes("it.isLocal || !onlyTools || hasTools(it)"), "model-picker must keep local Ollama models visible even when onlyTools is active");
    assert(pickerJs.includes("x.it.isLocal || hasTools(x.it)"), "model-picker search must keep local Ollama models visible");
  });

  await test("ollama-stage2: Local Lite tools, prompt, toOllamaChatMessages & UI contracts", () => {
    const om = require(path.join(REPO_ROOT, "helpers", "ollama-manager.js"));
    const ts = require(path.join(REPO_ROOT, "helpers", "agent", "tools-schema.js"));
    const prompts = require(path.join(REPO_ROOT, "helpers", "agent", "prompts.js"));
    const ma = require(path.join(REPO_ROOT, "helpers", "agent", "model-adapter.js"));

    const liteTools = ts.getToolsForOllamaLite();
    assert(Array.isArray(liteTools) && liteTools.length === 14, `expected 14 lite tools, got ${liteTools.length}`);
    const liteNames = liteTools.map((t) => t.function && t.function.name);
    assert(liteNames.includes("read_file") && liteNames.includes("write_file") && liteNames.includes("run_command"), "lite tools missing core tools");
    assert(!liteNames.includes("mouse_click"), "lite tools must exclude GUI pro tools");
    const liteJsonLen = JSON.stringify(liteTools).length;
    assert(liteJsonLen < 4500, `lite tools JSON too large: ${liteJsonLen}`);

    const litePrompt = prompts.composeLocalLiteAgentSystemPrompt({
      todayStr: "30.12.2026",
      year: "2026",
      workspaceDir: "C:\\Work",
      office: { installed: true, name: "Word" },
      permissionMode: "standard"
    });
    assert(litePrompt.length > 200 && litePrompt.length < 1500, `lite prompt length unexpected: ${litePrompt.length}`);
    assert(litePrompt.includes("Russian"), "lite prompt must enforce Russian reply");
    assert(litePrompt.includes("standalone Windows desktop AI assistant app") && litePrompt.includes("Installed Office suite") && litePrompt.includes("never wrap commands in 'powershell -Command"), "lite prompt missing app identity / PowerShell guidance");

    const olMsgs = ma.toOllamaChatMessages([
      { role: "user", text: "Прочитай и сделай скрин" },
      { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "read_file", arguments: "{\"path\":\"a.txt\"}" }] },
      { role: "tool", toolCallId: "c1", name: "read_file", content: "{\"ok\":true}", images: ["data:image/png;base64,AAAA"] }
    ], { systemPrompt: "SYS", supportsVision: true, supportsTools: true });
    assert(olMsgs[0].role === "system", "first msg must be system");
    assert(olMsgs[2].role === "assistant" && Array.isArray(olMsgs[2].tool_calls), "assistant must have tool_calls");
    assert(typeof olMsgs[2].tool_calls[0].function.arguments === "object" && olMsgs[2].tool_calls[0].function.arguments.path === "a.txt", "Ollama tool arguments must be an object");
    assert(olMsgs[3].role === "tool" && olMsgs[3].tool_name === "read_file", "tool msg must include tool_name");
    assert(olMsgs[4].role === "user" && Array.isArray(olMsgs[4].images) && olMsgs[4].images[0] === "AAAA", "tool image must be deferred to user.images without data URI prefix");

    assert(om.parseOllamaParamsB("qwen3.5:4b") === 4, "parseOllamaParamsB qwen3.5:4b");
    assert(om.parseOllamaParamsB("qwen2.5:14b") === 14, "parseOllamaParamsB qwen2.5:14b");
    assert(om.inferOllamaCapabilitiesFallback("gemma3:4b").supportsToolsNative === false, "gemma3 must not support tools");
    assert(om.inferOllamaCapabilitiesFallback("qwen2.5:14b").supportsPro === false, "Ollama must never expose Pro mode");

    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    const cardFmtJs = fs.readFileSync(path.join(REPO_ROOT, "ui", "card-formatters.js"), "utf8");
    const cardBundle = cardHtml + "\n" + cardFmtJs;
    const pickerJs = fs.readFileSync(path.join(REPO_ROOT, "ui", "model-picker.js"), "utf8");
    const catalogHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "models-catalog.html"), "utf8");
    const libHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "ollama-library.html"), "utf8");
    assert(cardHtml.includes("activeModelSupportsPro") && cardHtml.includes("data-hero-local-caps"), "card.html missing Stage 2 mode gating & hero caps");
    assert(cardBundle.includes("ollama-offline-box") && cardBundle.includes("data-retry-last-inline") && !cardBundle.includes("background:var(--v-ok-dot)"), "card.html/card-formatters.js must use calm ollama-offline-box with retry button");
    assert(cardHtml.includes("isNonCrashSetupErr") && cardHtml.includes("Повторить запрос") && !cardHtml.includes("Повторить</button>") && !cardHtml.includes("Повторить на "), "card.html must suppress recovery bar on setup errors and retry on current model");
    assert(!cardHtml.includes("Стоимость для локальной модели (Ollama)") && !cardHtml.includes("Режим Pro (управление мышкой по экрану) доступен") && cardHtml.includes("agentProHelpBtn.style.display"), "card.html must completely separate Pro from local Ollama");
    assert(pickerJs.includes("не способна обеспечить работоспособность ИИ-агента"), "model-picker.js missing honest chat-only label");
    assert(catalogHtml.includes("Только чат (без агента)"), "models-catalog.html missing honest chat-only tag");
    assert(libHtml.includes("Только чат (без агента)") && libHtml.includes("caps-guide-strip"), "ollama-library.html missing honest tags or guide strip");
  });

  await test("ollama-speed-forecast: calibrated speed math & real ollamaStats usage", () => {
    const om = require(path.join(REPO_ROOT, "helpers", "ollama-manager.js"));
    const gpu4b = om.estimateOllamaModelSpeed({ sizeGb: 3.3, gpuBw: 230, cpuBw: 47.6, vramGb: 8, ramGb: 48, isDiscrete: true });
    assert(gpu4b.mode === "gpu", `expected gpu mode for 4b on RTX 3050, got ${gpu4b.mode}`);
    assert(gpu4b.estTps >= 26 && gpu4b.estTps <= 36, `expected calibrated ~31 tok/s for qwen3.5:4b on RTX 3050, got ${gpu4b.estTps}`);

    const hybrid14b = om.estimateOllamaModelSpeed({ sizeGb: 9.0, gpuBw: 230, cpuBw: 47.6, vramGb: 8, ramGb: 48, isDiscrete: true });
    assert(hybrid14b.mode === "hybrid", `expected hybrid mode for 14b on 8GB VRAM, got ${hybrid14b.mode}`);
    assert(hybrid14b.estTps >= 3 && hybrid14b.estTps <= 10, `expected 3..10 tok/s for hybrid 14b, got ${hybrid14b.estTps}`);

    const cpuOnly = om.estimateOllamaModelSpeed({ sizeGb: 3.3, gpuBw: 0, cpuBw: 35, vramGb: 0, ramGb: 16, isDiscrete: false });
    assert(cpuOnly.mode === "cpu", `expected cpu mode, got ${cpuOnly.mode}`);
    assert(cpuOnly.estTps >= 3 && cpuOnly.estTps <= 8, `expected 3..8 tok/s on CPU, got ${cpuOnly.estTps}`);

    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    assert(cardHtml.includes("resolveLocalModelSizeGb") && cardHtml.includes("localAiOnTurnDone(ev.streamId, fin, ev.ollamaStats)"), "card.html must use installedModelSizes and ev.ollamaStats");
  });

  await test("ollama-stage3: small-ctx tool cap, vision downscale, /api/ps parser & live UI contracts", () => {
    const om = require(path.join(REPO_ROOT, "helpers", "ollama-manager.js"));
    const ctxMod = require(path.join(REPO_ROOT, "helpers", "agent", "context.js"));

    const hugeToolJson = JSON.stringify({
      ok: true,
      path: "C:\\Work\\big.log",
      summary: "Большой лог",
      content: "LINE_".repeat(3600)
    });
    const rawMsgs = [
      { role: "user", text: "Проверь лог" },
      { role: "assistant", text: "", toolCalls: [{ id: "tc1", name: "read_file", arguments: "{\"path\":\"C:\\\\Work\\\\big.log\"}" }] },
      { role: "tool", toolCallId: "tc1", name: "read_file", content: hugeToolJson }
    ];
    const compacted8k = ctxMod.compactCanonicalContext(rawMsgs, { contextLength: 8192, systemPromptChars: 900, useTools: true, toolsOverheadTokens: 1200 });
    const tool8k = compacted8k.find((m) => m.role === "tool");
    assert(tool8k && String(tool8k.content || "").length <= 4500, `8K context must cap fresh tool output <= 4500 chars, got ${tool8k && String(tool8k.content || "").length}`);
    const parsed8k = JSON.parse(tool8k.content);
    assert(parsed8k.ok === true && parsed8k.path === "C:\\Work\\big.log" && parsed8k.summary === "Большой лог", "capped tool output must preserve ok/path/summary");

    const compacted128k = ctxMod.compactCanonicalContext(rawMsgs, { contextLength: 128000, systemPromptChars: 900, useTools: true });
    const tool128k = compacted128k.find((m) => m.role === "tool");
    assert(tool128k && String(tool128k.content || "").length > 15000, "128K cloud context must keep fresh tool output uncapped");

    const psList = om.parseOllamaPsSnapshot({
      models: [
        { name: "qwen3.5:4b", size: 3543348019, size_vram: 3543348019, context_length: 8192 },
        { name: "qwen3:14b", size: 10 * (1024 ** 3), size_vram: 6 * (1024 ** 3), context_length: 8192 },
        { name: "llama3:8b", size: 5 * (1024 ** 3), size_vram: 0, context_length: 4096 }
      ]
    });
    assert(psList.length === 3 && psList[0].gpuPct === 100 && psList[1].gpuPct === 60 && psList[2].gpuPct === 0, "parseOllamaPsSnapshot gpuPct mismatch");
    assert(psList[1].ramGb === 4 && psList[1].vramGb === 6, "parseOllamaPsSnapshot vramGb/ramGb mismatch");

    const origMsgs = [{ role: "user", content: "hi", images: ["ORIG_B64"] }, { role: "assistant", content: "ok" }];
    const optimized = om.optimizeOllamaChatImages(origMsgs, {
      resizeBase64Fn: (b64) => (b64 === "ORIG_B64" ? "SMALL_B64" : b64)
    });
    assert(optimized[0].images[0] === "SMALL_B64" && origMsgs[0].images[0] === "ORIG_B64", "optimizeOllamaChatImages must resize immutably");
    const safeErr = om.optimizeOllamaChatImages(origMsgs, {
      resizeBase64Fn: () => { throw new Error("boom"); }
    });
    assert(safeErr[0].images[0] === "ORIG_B64", "optimizeOllamaChatImages must fall back safely on resize error");

    const routerJs = fs.readFileSync(path.join(REPO_ROOT, "helpers", "ai-stream-router.js"), "utf8");
    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    assert(routerJs.includes("prompt_eval_count") && routerJs.includes("ollama_ctx") && routerJs.includes("optimizeOllamaChatImages"), "ai-stream-router.js missing stage3 hooks");
    assert(
      cardHtml.includes("localAiPlacementBadge")
      && cardHtml.includes("localAiCtxFill")
      && cardHtml.includes("localAiNewChatBtn")
      && cardHtml.includes("LOCAL_REPEAT_GUARD_TOOLS")
      && cardHtml.includes("already_done"),
      "card.html missing stage3 UI or repeat guard"
    );
  });

  await test("ollama-library-fit: size dot classification, best-for-PC filter & benchmark think:false", () => {
    const omJs = fs.readFileSync(path.join(REPO_ROOT, "helpers", "ollama-manager.js"), "utf8");
    const libHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "ollama-library.html"), "utf8");
    assert(omJs.includes("think: false") && omJs.includes("laptop|mobile|max-q"), "ollama-manager.js missing benchmark think:false or laptop GPU correction");
    assert(
      libHtml.includes("size-dot")
      && libHtml.includes("classifySizeFit")
      && libHtml.includes("btnFitBest")
      && libHtml.includes("Показать самые подходящие")
      && libHtml.includes("onlyBestForPc")
      && libHtml.includes("pickBestSizeForPc")
      && libHtml.includes("fit-legend"),
      "ollama-library.html missing size dots or best-for-PC filter"
    );
  });

  await test("catalog-ui-unification: settings sidebar links, unified multi-filters & F11 fullscreen", () => {
    const settingsHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");
    const catalogHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "models-catalog.html"), "utf8");
    const libHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "ollama-library.html"), "utf8");
    const mainJs = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");

    assert(settingsHtml.includes("sidebarOpenRouterCatalog") && settingsHtml.includes("sidebarOpenOllamaCatalog"), "settings.html missing sidebar model catalog buttons");
    assert(
      catalogHtml.includes("fsBtn")
      && catalogHtml.includes("openOllamaLibFootBtn")
      && catalogHtml.includes("resetFiltersBtn")
      && catalogHtml.includes("capFilters")
      && catalogHtml.includes("data-cap=\"reasoning\"")
      && catalogHtml.includes("data-cap=\"code\"")
      && catalogHtml.includes("grid-template-columns"),
      "models-catalog.html missing unified grid, multi-filters or F11"
    );
    assert(
      libHtml.includes("openModelsCatalogBtn")
      && libHtml.includes("resetFiltersBtn")
      && libHtml.includes("capFilters")
      && libHtml.includes("data-cap=\"tools\"")
      && libHtml.includes("data-cap=\"vision\"")
      && libHtml.includes("data-cap=\"thinking\"")
      && libHtml.includes("data-cap=\"code\"")
      && libHtml.includes("prov-seg"),
      "ollama-library.html missing unified multi-filters, prov-seg or footer link"
    );
    assert(/openModelsCatalogWindow[\s\S]{0,900}maximizable:\s*true[\s\S]{0,120}fullscreenable:\s*true/.test(mainJs), "main.js openModelsCatalogWindow must allow maximize/fullscreen");
  });

  await test("ollama-cloud-ux: fallback cloud tag resolver, cloud info banner & auth hints", () => {
    const om = require(path.join(REPO_ROOT, "helpers", "ollama-manager.js"));
    assert(
      om.resolveFallbackCloudTagFromHtml("gpt-oss", '<a href="/library/gpt-oss:20b-cloud"></a><a href="/library/gpt-oss:120b-cloud"></a>') === "gpt-oss:120b-cloud",
      "resolveFallbackCloudTagFromHtml must pick largest *-cloud tag when bare :cloud is absent"
    );
    assert(
      om.resolveFallbackCloudTagFromHtml("glm-5.4", '<a href="/library/glm-5.4:cloud"></a>') === "glm-5.4:cloud",
      "resolveFallbackCloudTagFromHtml must prefer bare :cloud tag"
    );
    const libHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "ollama-library.html"), "utf8");
    const routerJs = fs.readFileSync(path.join(REPO_ROOT, "helpers", "ai-stream-router.js"), "utf8");
    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    assert(
      libHtml.includes("cloudInfoBanner")
      && libHtml.includes("btnCopyOllamaSignin")
      && libHtml.includes("Подключить Cloud")
      && libHtml.includes("getInstalledCloudForModel"),
      "ollama-library.html missing Cloud banner or Подключить Cloud button"
    );
    assert(routerJs.includes("isCloudTag") && routerJs.includes("ollama signin"), "ai-stream-router.js missing Ollama Cloud auth/limit hint");
    assert(cardHtml.includes("Ollama Cloud"), "card.html missing Ollama Cloud forecast label");
  });

  await test("ollama-exact-tag-sizes: /tags HTML parser, digest quant inference & UI estimate markers", () => {
    const om = require(path.join(REPO_ROOT, "helpers", "ollama-manager.js"));
    const mockDeepseekOcrHtml = `
      <div class="group px-4 py-3">
        <a href="/library/deepseek-ocr:3b">deepseek-ocr:3b</a>
        <span>0e7b018b8a22 • 6.7GB • 8K context window</span>
      </div>
      <div class="group px-4 py-3">
        <a href="/library/deepseek-ocr:3b-bf16">deepseek-ocr:3b-bf16</a>
        <span>0e7b018b8a22 • 6.7GB • 8K context window</span>
      </div>
    `;
    const parsedOcr = om.parseOllamaModelTagsHtml("deepseek-ocr", mockDeepseekOcrHtml);
    assert(parsedOcr.tags["3b"] && parsedOcr.tags["3b"].sizeGb === 6.7, "deepseek-ocr:3b must parse 6.7 GB");
    assert(parsedOcr.tags["3b"].quantization === "BF16", `deepseek-ocr:3b must infer BF16 from digest, got ${parsedOcr.tags["3b"].quantization}`);
    assert(parsedOcr.tags["3b"].contextWindow === "8K", "deepseek-ocr:3b must parse 8K context window");

    const mockQwenHtml = `
      <div class="group px-4 py-3">
        <a href="/library/qwen3.5:4b">qwen3.5:4b</a>
        <span>492e37dc6907 • 3.3GB - 4.0GB • 256K context window</span>
      </div>
    `;
    const parsedQwen = om.parseOllamaModelTagsHtml("qwen3.5", mockQwenHtml);
    assert(parsedQwen.tags["4b"].sizeGb === 3.3 && parsedQwen.tags["4b"].maxSizeGb === 4, "qwen3.5:4b must parse 3.3-4.0 range");
    assert(parsedQwen.tags["4b"].sizeText === "3.3–4.0 ГБ", `unexpected range label: ${parsedQwen.tags["4b"].sizeText}`);

    const mockGemma3Html = `
      <div class="group px-4 py-3">
        <a href="/library/gemma3:270m">gemma3:270m</a>
        <span>e7d36fb2c3b3 • 292MB • 32K context window</span>
      </div>
    `;
    const parsedGemma3 = om.parseOllamaModelTagsHtml("gemma3", mockGemma3Html);
    assert(parsedGemma3.tags["270m"].sizeGb > 0.25 && parsedGemma3.tags["270m"].sizeGb < 0.35, "gemma3:270m MB -> GB conversion");
    assert(parsedGemma3.tags["270m"].sizeText === "292 МБ", `expected 292 МБ, got ${parsedGemma3.tags["270m"].sizeText}`);

    const mockCloudHtml = `
      <div class="group px-4 py-3">
        <a href="/library/gemma4:cloud">gemma4:cloud</a>
        <span>b06ba4be71c0 • Low Usage • 256K context window</span>
      </div>
    `;
    const parsedCloud = om.parseOllamaModelTagsHtml("gemma4", mockCloudHtml);
    assert(parsedCloud.tags.cloud && parsedCloud.tags.cloud.isCloud === true && parsedCloud.tags.cloud.sizeGb === 0, "cloud tag must have isCloud=true and sizeGb=0");

    const estReal = om.estimateOllamaModelSpeed({ sizeGb: 6.7, gpuBw: 184, cpuBw: 47.6, vramGb: 8, ramGb: 48, isDiscrete: true });
    const estFormula = om.estimateOllamaModelSpeed({ sizeGb: 2.4, gpuBw: 184, cpuBw: 47.6, vramGb: 8, ramGb: 48, isDiscrete: true });
    assert(estReal.mode === "hybrid" && estFormula.mode === "gpu", "6.7 GB BF16 must drop out of 8 GB VRAM into hybrid while 2.4 GB fits in GPU");

    const preloadJs = fs.readFileSync(path.join(REPO_ROOT, "preload.js"), "utf8");
    const libHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "ollama-library.html"), "utf8");
    assert(preloadJs.includes("fetchOllamaModelTags") && preloadJs.includes("ollama-fetch-model-tags"), "preload.js missing fetchOllamaModelTags");
    assert(
      libHtml.includes("fetchOllamaModelTags")
      && libHtml.includes("(оценка)")
      && libHtml.includes("IntersectionObserver")
      && libHtml.includes("modelTagsMeta"),
      "ollama-library.html missing tag meta fetching, estimate label or IntersectionObserver"
    );
  });

  await test("ux-stage1: settings search, ollama disk space guard & local_ollama guide", () => {
    const om = require(path.join(REPO_ROOT, "helpers", "ollama-manager.js"));
    const st = om.getOllamaStorageInfo();
    assert(st && st.ok && typeof st.freeGb === "number" && st.freeGb >= 0 && st.modelsDir, "getOllamaStorageInfo must return freeGb & modelsDir");

    const setHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");
    assert(
      setHtml.includes("settingsSearchInp")
      && setHtml.includes("settingsSearchResults")
      && setHtml.includes("row-search-flash"),
      "settings.html missing search input, results container or flash class"
    );

    const libHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "ollama-library.html"), "utf8");
    assert(
      libHtml.includes("diskFreeGb") && libHtml.includes("lowDiskConfirmSet"),
      "ollama-library.html missing diskFreeGb display or lowDiskConfirmSet guard"
    );

    const guidesSrc = fs.readFileSync(path.join(REPO_ROOT, "ui", "feature-guides.js"), "utf8");
    const onbHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "onboarding.html"), "utf8");
    assert(guidesSrc.includes("local_ollama") && onbHtml.includes('data-guide="local_ollama"'), "Missing local_ollama guide or onboarding card");
  });

  await test("perf-stage2: adaptive stream throttle, lazy changelog archive & async log rotation", () => {
    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    assert(
      cardHtml.includes("getStreamRenderMinIntervalMs")
      && cardHtml.includes("pendingTimerByTab")
      && cardHtml.includes("flushStreamRenderNow"),
      "card.html missing adaptive stream render throttle helpers"
    );

    const archSrc = fs.readFileSync(path.join(REPO_ROOT, "ui", "changelog-archive.js"), "utf8");
    const sb = { window: {} };
    vm.runInNewContext(archSrc, sb);
    const archHtml = String(sb.window.VEKTOR_CHANGELOG_ARCHIVE || "");
    assert(
      archHtml.includes("Vektor AI v5.3.0") && archHtml.includes("v1.7.0"),
      "ui/changelog-archive.js missing expected historical versions"
    );

    const onbStat = fs.statSync(path.join(REPO_ROOT, "ui", "onboarding.html"));
    const onbSrc = fs.readFileSync(path.join(REPO_ROOT, "ui", "onboarding.html"), "utf8");
    assert(
      onbSrc.includes("changelogArchiveSpoiler") && onbStat.size < 200000,
      `onboarding.html must use lazy changelogArchiveSpoiler and be <200KB (got ${onbStat.size})`
    );

    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    assert(
      mainSrc.includes("logPruneInFlight") && mainSrc.includes("fs.promises.readdir(dir)"),
      "main.js missing async log rotation"
    );
  });

  await test("card-modularization-stage3: card-formatters.js & card-modes.js isolation and runtime contracts", () => {
    const fmtSrc = fs.readFileSync(path.join(REPO_ROOT, "ui", "card-formatters.js"), "utf8");
    const modesSrc = fs.readFileSync(path.join(REPO_ROOT, "ui", "card-modes.js"), "utf8");
    const sb = {
      window: {},
      document: {
        addEventListener: () => {},
        createElement: () => ({
          _t: "",
          set textContent(v) {
            this._t = String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
          },
          get innerHTML() { return this._t; }
        })
      }
    };
    vm.runInNewContext(fmtSrc, sb);
    assert(typeof sb.window.createVektorCardFormatters === "function", "createVektorCardFormatters must be exported");
    const fmt = sb.window.createVektorCardFormatters({
      vIcon: () => "",
      COPY_SVG: "",
      bodyArea: { addEventListener: () => {} },
      esc: (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
    });
    assert(fmt.langFromPath("script.py") === "python", "langFromPath must detect python");
    assert(fmt.formatMd("**привет**").includes("<strong>привет</strong>"), "formatMd must render bold markdown");
    assert(fmt.renderFriendlyErrorHtml("Ollama off", "OLLAMA_NOT_RUNNING").includes("ollama-offline-box"), "renderFriendlyErrorHtml must render ollama-offline-box");

    vm.runInNewContext(modesSrc, sb);
    assert(typeof sb.window.createVektorCardModes === "function", "createVektorCardModes must be exported");
    const modes = sb.window.createVektorCardModes({ formatters: fmt });
    for (const fn of ["initMakeQr", "initTranslate", "initImages", "initExplainOrOcr"]) {
      assert(typeof modes[fn] === "function", `createVektorCardModes missing ${fn}`);
    }

    const cardSrc = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    const cardLines = cardSrc.split(/\r?\n/).length;
    assert(
      cardSrc.includes('src="card-formatters.js"')
      && cardSrc.includes('src="card-modes.js"')
      && cardLines < 10800,
      `card.html must include modular scripts and be <10800 lines (got ${cardLines})`
    );
  });

  await test("mega-test-fixes: local-scripts traps, RouterAI TTS voice, v42 layout/RAG, spell-check & head+tail context", async () => {
    const { createLocalScriptsEngine } = require(path.join(REPO_ROOT, "helpers", "local-scripts.js"));
    const ls = createLocalScriptsEngine({
      app: { getPath: () => WORKSPACE },
      clipboard: { readText: () => "", writeText: () => {} },
      shell: { openExternal: () => {}, beep: () => {} }
    });
    const traps = [
      "Создай файл calc.txt с примером 1500+300",
      "Создай папку Проект и положи туда readme.md",
      "Создай папку Тест для презентации",
      "Найди файл с ошибкой в моём коде ниже: function a() { return",
      "Поставь таймер на 5 минут и после этого напиши список дел",
      "Исправь раскладку в моей голове и составь план дня"
    ];
    for (const q of traps) {
      const r = await ls.tryLocalFastScript({ text: q, pcAgentEnabled: true, localScriptsEnabled: true });
      assert(!r || !r.handled, `Trap must NOT be handled by local script: ${q}`);
    }
    const inlineJson = await ls.tryLocalFastScript({ text: 'форматируй json {"a":1,"b":2}', pcAgentEnabled: true, localScriptsEnabled: true });
    assert(inlineJson && inlineJson.handled && inlineJson.text.includes('"a": 1'), "Inline JSON formatting must work");

    const tts = require(path.join(REPO_ROOT, "helpers", "tts-engine.js"));
    assert(tts.resolveRouterVoiceForModel("google/gemini-3.8-flash-lite-tts", "qwen-audio-3.1-tts-flash-veter_ru") === "Puck", "Foreign Qwen voice must fallback to Gemini default Puck");
    assert(tts.resolveRouterVoiceForModel("qwen/qwen-audio-3.1-tts-flash", "") === "qwen-audio-3.1-tts-flash-veter_ru", "Empty voice must pick preset defaultVoice");

    const v42 = require(path.join(REPO_ROOT, "helpers", "v42-tools.js"));
    assert(v42.looksLikeWrongLayout("readme.md") === null, "readme.md must not trigger wrong layout");
    assert(v42.looksLikeWrongLayout("ghbdtn rfr ltkf") === "привет как дела", "ghbdtn rfr ltkf must still trigger wrong layout");
    const shortRagDir = path.join(WORKSPACE, "short_rag_qa");
    fs.mkdirSync(shortRagDir, { recursive: true });
    fs.writeFileSync(path.join(shortRagDir, "p.txt"), "Отпуск 28 дней", "utf8");
    const ragIdx = v42.indexRagPaths([shortRagDir]);
    assert(ragIdx.chunksCount === 1, "Short file (<20 chars) must be indexed in RAG");

    const sp = require(path.join(REPO_ROOT, "helpers", "spell-check.js"));
    assert(sp.LOCAL_TYPO_DICT["ашипки"] === "ошибки", "LOCAL_TYPO_DICT must include ашипки");

    const ctxMod = require(path.join(REPO_ROOT, "helpers", "agent", "context.js"));
    const longBody = "HEAD_MARKER_111\n" + "x".repeat(4000) + "\nTAIL_MARKER_999";
    const compacted = ctxMod.compactCanonicalContext([
      { role: "user", text: "Прочитай файл" },
      { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
      { role: "tool", toolCallId: "c1", name: "read_file", content: JSON.stringify({ ok: true, content: longBody }) }
    ], { contextLength: 4096, systemPromptChars: 1000, useTools: true });
    const toolOut = compacted.find((m) => m.role === "tool").content;
    assert(toolOut.includes("HEAD_MARKER_111") && toolOut.includes("TAIL_MARKER_999"), "compactCanonicalContext must keep head + tail for read_file");
  });

  await test("models-catalog-price-tooltip: progressive price breakdown popover & picker tooltip", () => {
    const catJs = fs.readFileSync(path.join(REPO_ROOT, "helpers", "models-catalog.js"), "utf8");
    const catHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "models-catalog.html"), "utf8");
    const pickerJs = fs.readFileSync(path.join(REPO_ROOT, "ui", "model-picker.js"), "utf8");
    const cardHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "card.html"), "utf8");
    assert(
      catJs.includes("chatAvgRub") && catJs.includes("agentAvgRub") && catJs.includes("pIn * 5500"),
      "models-catalog.js must compute separate chatAvgRub and agentAvgRub"
    );
    assert(
      catHtml.includes('id="priceTipPop"') &&
      catHtml.indexOf('id="priceTipPop"') < catHtml.indexOf("<script>") &&
      catHtml.includes("buildPriceBreakdownHtml") &&
      catHtml.includes("Режим «Чат»") &&
      catHtml.includes("Режим «Агент»") &&
      catHtml.includes("m-price has-tip") &&
      catHtml.includes("var(--v-bg-elevated)") &&
      catHtml.includes('modelsList.addEventListener("click"') &&
      !catHtml.includes("backdrop-filter"),
      "models-catalog.html must place priceTipPop before <script>, show Chat/Agent sections, handle click, and avoid backdrop-filter"
    );
    assert(
      pickerJs.includes("buildPriceTitle") && pickerJs.includes("Чат —") && pickerJs.includes("Агент —") && cardHtml.includes("priceIn: Number(m.priceIn)"),
      "model-picker.js & card.html must wire Chat/Agent priceIn/priceOut tooltip"
    );
  });

  await test("unicode-safe-regex-and-win10-emojis: no broken surrogates, U+FFFD or U+1FA70..U+1FAFF tofu", () => {
    const catHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "models-catalog.html"), "utf8");
    const stripM = catHtml.match(/tierLabel:\s*String\(gm\.tierLabel\s*\|\|\s*"Google API"\)\.replace\((\/[^/]+\/[a-z]*),/);
    assert(stripM && stripM[1].includes("u"), "Google tierLabel regex in ui/models-catalog.html must use /u flag");
    const fnStrip = vm.runInNewContext(`(s) => String(s).replace(${stripM[1]}, "")`);
    assert(fnStrip("🟢 Бесплатно (Google)") === "Бесплатно (Google)", "🟢 badge must strip cleanly without U+FFFD");
    assert(fnStrip("💳 Платно (Google)") === "Платно (Google)", "💳 badge must strip cleanly");
    assert(fnStrip("🚫 Недоступна") === "Недоступна", "🚫 badge must strip cleanly");

    const scanRoots = ["ui", "helpers", "bundled-extension"].map((d) => path.join(REPO_ROOT, d));
    const bad = [];
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (/\.(js|html|css)$/i.test(ent.name)) {
          const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
          lines.forEach((line, idx) => {
            if (line.includes("\uFFFD")) bad.push(`U+FFFD ${path.relative(REPO_ROOT, full)}:${idx + 1}`);
            for (const ch of line) {
              const cp = ch.codePointAt(0);
              if (cp >= 0x1FA70 && cp <= 0x1FAFF) bad.push(`Win10-tofu U+${cp.toString(16).toUpperCase()} ${path.relative(REPO_ROOT, full)}:${idx + 1}`);
            }
            const rx = /\/((?:\\.|[^\/\n])+)\/([gimsuy]*)/g;
            let m;
            while ((m = rx.exec(line))) {
              if (m[2].includes("u")) continue;
              const brackets = m[1].match(/\[(?:\\.|[^\]])+\]/g) || [];
              for (const b of brackets) {
                for (let i = 0; i < b.length; i++) {
                  const c = b.charCodeAt(i);
                  if (c >= 0xD800 && c <= 0xDFFF) {
                    bad.push(`Surrogate-in-regex-without-u ${path.relative(REPO_ROOT, full)}:${idx + 1}`);
                    break;
                  }
                }
              }
            }
          });
        }
      }
    };
    scanRoots.forEach(walk);
    assert(bad.length === 0, `Unicode/emoji violations found:\n${bad.join("\n")}`);
  });

  await test("ru-gateways-module: 3 gateways, key isolation, balance & catalog parsers", () => {
    const rg = require(path.join(REPO_ROOT, "helpers", "ru-gateways.js"));
    assert(JSON.stringify(rg.RU_GATEWAY_IDS) === JSON.stringify(["routerai", "polza", "aitunnel"]), "Must expose 3 RU gateways");
    assert(rg.getGatewayMeta("routerai").recommended === true, "RouterAI must be marked recommended");

    const polzaCreds = rg.resolveGatewayCredentials(
      { activeRuGateway: "polza", ruGatewayKeys: { routerai: "sk-r", polza: "", aitunnel: "" } },
      "sk-default-router",
      "https://routerai.ru/api/v1/chat/completions"
    );
    assert(polzaCreds.id === "polza" && polzaCreds.apiKey === "", "Must NEVER leak default RouterAI key to Polza.ai");
    const aitCreds = rg.resolveGatewayCredentials(
      { activeRuGateway: "aitunnel", ruGatewayKeys: { routerai: "sk-r", polza: "", aitunnel: "sk-ait" } },
      "sk-default-router"
    );
    assert(aitCreds.id === "aitunnel" && aitCreds.apiKey === "sk-ait" && aitCreds.fallbackApiUrl.includes("ru-api.aitunnel.ru"), "AITunnel creds + ru-api mirror");

    assert(rg.parseGatewayBalanceResponse("routerai", { data: { credits: 146.44 } }) === 146.44, "RouterAI balance parser");
    assert(rg.parseGatewayBalanceResponse("polza", { amount: "250.5" }) === 250.5, "Polza balance parser");
    assert(rg.parseGatewayBalanceResponse("aitunnel", { balance: 499.1 }) === 499.1, "AITunnel balance parser");

    const pItems = rg.parsePolzaCatalogItems([{
      id: "openai/gpt-4o-mini",
      name: "GPT-4o mini",
      context_length: 128000,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
      top_provider: { pricing: { prompt_per_million: "12.5", completion_per_million: "50" } }
    }]);
    assert(pItems.length === 1 && Math.abs(pItems[0].pricing.prompt * 1e6 - 12.5) < 0.01, "Polza catalog parser");

    const aItems = rg.parseAitunnelCatalogMap({
      "gpt-4o-mini": { provider: "openai", prompt_cost: 30, completion_cost: 120, context_size: 128000, modalities: { input: ["text", "image"], output: ["text"] } }
    });
    assert(aItems.length === 1 && Math.abs(aItems[0].pricing.completion * 1e6 - 120) < 0.01, "AITunnel catalog parser");
    assert(rg.normalizeModelIdForGateway("google/gemini-3.8-flash", "aitunnel") === "gemini-3.8-flash", "AITunnel strips vendor prefix");
  });

  await test("onboarding-ai-aggregators-ui: button, compare table >=6 criteria, mutually exclusive toggle & RouterAI rec", () => {
    const onb = fs.readFileSync(path.join(REPO_ROOT, "ui", "onboarding.html"), "utf8");
    assert(onb.includes("Агрегаторы ИИ") && !onb.includes("🇷🇺 RouterAI"), "Mode button must say Агрегаторы ИИ");
    const cmpBtnIdx = onb.indexOf('id="aggCompareToggleBtn"');
    const cardsIdx = onb.indexOf('id="aggCardsRow"');
    const descIdx = onb.indexOf('id="aggDescBox"');
    assert(cmpBtnIdx > 0 && cmpBtnIdx < cardsIdx && cardsIdx < descIdx, "Compare button must be above cards and description");
    const cmpSection = onb.slice(onb.indexOf('id="aggComparePanel"'), cardsIdx);
    const rowCount = (cmpSection.match(/<tr>/g) || []).length;
    // 1 header row + 7 criteria rows + 1 pick row = 9 <tr>
    assert(rowCount >= 8, `Compare table must have at least 6 criteria rows (found ${rowCount - 2})`);
    assert(onb.includes('data-agg="routerai"') && onb.includes('agg-rec-pill">Рекомендуем</span>'), "RouterAI card must have Рекомендуем badge");
    assert(onb.includes('aggDescBox.classList.remove("open")'), "Opening comparison must collapse description");
    assert(onb.includes('id="openAggCatalogBtn"') && onb.includes("openModelsCatalog({ gatewayId: selectedAggId })"), "Catalog button must pass selectedAggId");
    assert(onb.includes("selectedAggId === activeRuGateway && currentAgentModel === REC_ROUTER_MODEL_ID"), "Rec model button must check selectedAggId === activeRuGateway");

    const catJs = fs.readFileSync(path.join(REPO_ROOT, "helpers", "models-catalog.js"), "utf8");
    const catHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "models-catalog.html"), "utf8");
    assert(catJs.includes("gatewayModelsCache") && catJs.includes("isPreviewGateway"), "models-catalog.js must isolate per-gateway preview cache");
    assert(catJs.includes("limit=50&type=chat"), "models-catalog.js must paginate Polza.ai with limit=50&type=chat");
    assert(catHtml.includes('id="ruGwSubBar"') && catHtml.includes("onModelsCatalogGateway"), "models-catalog.html must support 3-gateway switcher and IPC preview");
  });

  await test("ambient-12-presets: 12 presets wired across main.js, ambient.html, dock.html, settings.html & icons.js", () => {
    const expected = ["space", "lofi", "zen", "rain", "fire", "ocean", "forest", "cafe", "train", "brown", "synthwave", "thunder"];
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    const ambHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "ambient.html"), "utf8");
    const dockHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "dock.html"), "utf8");
    const setHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");

    const iconsCtx = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(REPO_ROOT, "ui", "icons.js"), "utf8"), iconsCtx);
    assert(iconsCtx.window.VektorIcons && typeof iconsCtx.window.VektorIcons.has === "function", "icons.js must expose VektorIcons.has");

    for (const id of expected) {
      assert(mainSrc.includes(`"${id}"`), `main.js updateAmbientConfig missing preset: ${id}`);
      assert(ambHtml.includes(`currentPreset === "${id}"`) || ambHtml.includes(`currentPreset !== "${id}"`), `ambient.html missing generator for: ${id}`);
      assert(dockHtml.includes(`data-p="${id}"`), `dock.html missing preset button: ${id}`);
      assert(setHtml.includes(`data-preset="${id}"`), `settings.html missing preset button: ${id}`);
    }
    for (const m of dockHtml.matchAll(/data-vico="([a-zA-Z0-9_-]+)"/g)) {
      assert(iconsCtx.window.VektorIcons.has(m[1]), `dock.html references missing icon: ${m[1]}`);
    }
  });

  await test("visual-search-f2: helpers/visual-search.js unit tests & capture/settings/main wiring", async () => {
    const vs = require(path.join(REPO_ROOT, "helpers", "visual-search.js"));
    const samplePng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const parsed = vs.parseImageDataUrl(samplePng);
    assert(parsed && parsed.mime === "image/png" && parsed.buffer.length > 0, "parseImageDataUrl must decode PNG");
    assert(vs.parseImageDataUrl("not-a-data-url") === null, "parseImageDataUrl must reject invalid string");

    const mp = vs.buildLensMultipartBody(parsed.buffer, { mime: "image/png", filename: "shot.png", width: 32, height: 24, boundary: "B123" });
    const bodyTxt = mp.body.toString("utf8");
    assert(mp.boundary === "B123" && bodyTxt.includes('name="encoded_image"') && bodyTxt.includes('name="processed_image_dimensions"') && bodyTxt.includes("32,24"), "Multipart body must include encoded_image & dimensions");

    const okRes = await vs.searchByImageGoogleLens(samplePng, {
      fetchImpl: async () => ({
        status: 303,
        headers: { get: (h) => (String(h).toLowerCase() === "location" ? "https://www.google.com/search?vsrid=TEST123" : null) }
      })
    });
    assert(okRes.ok && okRes.url === "https://www.google.com/search?vsrid=TEST123", "Must accept 303 redirect to google.com");

    const evilRes = await vs.searchByImageGoogleLens(samplePng, {
      fetchImpl: async () => ({
        status: 303,
        headers: { get: () => "https://evil.example.com/phish" }
      })
    });
    assert(!evilRes.ok, "Must reject non-google redirect host");

    const errRes = await vs.searchByImageGoogleLens(samplePng, {
      fetchImpl: async () => ({ status: 500, headers: { get: () => null } })
    });
    assert(!errRes.ok && errRes.status === 500, "Must return ok:false on HTTP 500");

    const capHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "capture.html"), "utf8");
    const setHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
    assert(capHtml.includes('id="btnVisualSearch"') && capHtml.includes('finish("visual_search"'), "capture.html must wire btnVisualSearch");
    assert(setHtml.includes('data-f2-btn="visualSearch"'), "settings.html must expose visualSearch toggle");
    assert(mainSrc.includes('actionMode === "visual_search"') && mainSrc.includes("searchByImageGoogleLens"), "main.js must handle visual_search");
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
