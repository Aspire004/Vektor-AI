const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const rootDir = path.resolve(__dirname, "..");
const srcDir = path.resolve(rootDir, "..", "edge-translate-extension");
const dstDir = path.join(rootDir, "bundled-extension");

if (!fs.existsSync(path.join(srcDir, "manifest.json"))) {
  console.error("Source extension folder not found:", srcDir);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, "manifest.json"), "utf8"));
const version = String(manifest.version || "2.27").trim();

// Собираем детерминированный хэш по всем файлам расширения (кроме ext-meta.json и строки EXT_BUILD_ID)
function collectFiles(dir, base = dir) {
  let out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === ".git" || ent.name === "node_modules" || ent.name === "ext-meta.json") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out = out.concat(collectFiles(full, base));
    } else {
      out.push({ rel: path.relative(base, full).replace(/\\/g, "/"), full });
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

const files = collectFiles(srcDir);
const hash = crypto.createHash("sha256");
for (const f of files) {
  hash.update(f.rel + "\0");
  let buf = fs.readFileSync(f.full);
  if (f.rel === "background.js") {
    const normalized = buf.toString("utf8").replace(/const EXT_BUILD_ID = "[^"]*";/, 'const EXT_BUILD_ID = "__HASH__";');
    buf = Buffer.from(normalized, "utf8");
  }
  hash.update(buf);
  hash.update("\0");
}

const shortHash = hash.digest("hex").slice(0, 10);
const buildId = `${version}-${shortHash}`;

// Обновляем EXT_BUILD_ID в исходном background.js, если изменился
const bgPath = path.join(srcDir, "background.js");
const bgOld = fs.readFileSync(bgPath, "utf8");
const bgNew = bgOld.replace(/const EXT_BUILD_ID = "[^"]*";/, `const EXT_BUILD_ID = "${buildId}";`);
if (bgNew !== bgOld) {
  fs.writeFileSync(bgPath, bgNew, "utf8");
}

// Записываем свежий ext-meta.json в исходную папку расширения
const metaJson = JSON.stringify({ version, buildId }, null, 2) + "\n";
fs.writeFileSync(path.join(srcDir, "ext-meta.json"), metaJson, "utf8");

// Копируем расширение начисто в bundled-extension/
fs.rmSync(dstDir, { recursive: true, force: true });
fs.mkdirSync(dstDir, { recursive: true });

function copyRecursive(from, to) {
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    if (ent.name === ".git" || ent.name === "node_modules") continue;
    const s = path.join(from, ent.name);
    const d = path.join(to, ent.name);
    if (ent.isDirectory()) {
      fs.mkdirSync(d, { recursive: true });
      copyRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

copyRecursive(srcDir, dstDir);
console.log(`Synced browser extension v${version} (buildId=${buildId}) -> ${dstDir}`);
