// Лёгкий отказоустойчивый загрузчик тихих хотфиксов Vektor AI (0 изменений app.asar!)
// При наличии свежего патча той же ветки (например 3.1.3 -> 3.1.4) в %APPDATA%\...\hotfix\
// незаметно запускает обновлённый main.js/ui/helpers; при любом сбое мгновенно откатывается на встроенный app.asar.
const fs = require("fs");
const path = require("path");
const { app } = require("electron");

function parseVer(v) {
  return String(v || "0.0.0")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
}

function compareSemver(a, b) {
  const pa = parseVer(a);
  const pb = parseVer(b);
  for (let i = 0; i < 3; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function sameMajorMinor(a, b) {
  const pa = parseVer(a);
  const pb = parseVer(b);
  return pa[0] === pb[0] && pa[1] === pb[1];
}

function readJsonSafe(p) {
  try {
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
  } catch (_) {
    return null;
  }
}

function rmSafe(p) {
  try {
    if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
  } catch (_) {}
}

const origGetVersion = app.getVersion.bind(app);
const baseVersion = origGetVersion();
global.__VEKTOR_BASE_VERSION = baseVersion;
global.__VEKTOR_HOTFIX_DIR = "";
global.__VEKTOR_HOTFIX_VERSION = "";
global.__VEKTOR_HOTFIX_BOOT_GUARD = "";

function bootFromHotfixIfAvailable() {
  if (!app.isPackaged) return false;

  const hotfixRoot = path.join(app.getPath("userData"), "hotfix");
  const activeDir = path.join(hotfixRoot, "active");
  const stagingDir = path.join(hotfixRoot, "staging");
  const bootGuardPath = path.join(hotfixRoot, "booting.json");
  const failedVerPath = path.join(hotfixRoot, "failed-version.txt");

  // 1. Атомарно переводим скачанный в фоне staging -> active до блокировки файлов
  try {
    const stManifest = readJsonSafe(path.join(stagingDir, "manifest.json"));
    const stMain = path.join(stagingDir, "main.js");
    if (stManifest && stManifest.version && fs.existsSync(stMain)) {
      if (compareSemver(stManifest.version, baseVersion) > 0 && sameMajorMinor(stManifest.version, baseVersion)) {
        rmSafe(activeDir);
        rmSafe(bootGuardPath);
        rmSafe(failedVerPath);
        fs.renameSync(stagingDir, activeDir);
      } else {
        rmSafe(stagingDir);
      }
    }
  } catch (_) {
    rmSafe(stagingDir);
  }

  // 2. Проверяем активный хотфикс
  const manifest = readJsonSafe(path.join(activeDir, "manifest.json"));
  const activeMain = path.join(activeDir, "main.js");
  if (!manifest || !manifest.version || !fs.existsSync(activeMain)) {
    return false;
  }

  // Если пользователь установил новую базовую версию (например 3.2.0) — удаляем старый хотфикс
  if (compareSemver(manifest.version, baseVersion) <= 0 || !sameMajorMinor(manifest.version, baseVersion)) {
    rmSafe(activeDir);
    rmSafe(bootGuardPath);
    return false;
  }

  // Защита от зацикливания сбоя при старте
  let failedVer = "";
  try {
    if (fs.existsSync(failedVerPath)) failedVer = fs.readFileSync(failedVerPath, "utf8").trim();
  } catch (_) {}
  if (failedVer && failedVer === manifest.version) {
    rmSafe(activeDir);
    rmSafe(bootGuardPath);
    return false;
  }

  const prevGuard = readJsonSafe(bootGuardPath);
  const attempts = (prevGuard && prevGuard.version === manifest.version && (Date.now() - (prevGuard.at || 0) < 10 * 60 * 1000))
    ? Number(prevGuard.attempts || 0) + 1
    : 1;
  if (attempts >= 3) {
    try { fs.writeFileSync(failedVerPath, String(manifest.version), "utf8"); } catch (_) {}
    rmSafe(activeDir);
    rmSafe(bootGuardPath);
    return false;
  }

  try {
    fs.mkdirSync(hotfixRoot, { recursive: true });
    fs.writeFileSync(bootGuardPath, JSON.stringify({ version: manifest.version, attempts, at: Date.now() }), "utf8");
  } catch (_) {}

  global.__VEKTOR_HOTFIX_DIR = activeDir;
  global.__VEKTOR_HOTFIX_VERSION = String(manifest.version);
  global.__VEKTOR_HOTFIX_BOOT_GUARD = bootGuardPath;
  app.getVersion = () => String(manifest.version);

  try {
    require(activeMain);
    return true;
  } catch (err) {
    // Мгновенный безопасный откат на встроенный app.asar
    app.getVersion = origGetVersion;
    global.__VEKTOR_HOTFIX_DIR = "";
    global.__VEKTOR_HOTFIX_VERSION = "";
    global.__VEKTOR_HOTFIX_BOOT_GUARD = "";
    try { fs.writeFileSync(failedVerPath, String(manifest.version), "utf8"); } catch (_) {}
    rmSafe(activeDir);
    rmSafe(bootGuardPath);
    return false;
  }
}

if (!bootFromHotfixIfAvailable()) {
  require("./main.js");
}
