const fs = require("fs");
const path = require("path");

// После упаковки Electron удаляем неиспользуемый балласт Chromium (~82 МБ):
// - 53 лишних языковых пакета в locales/ (оставляем только ru.pak и en-US.pak)
// - LICENSES.chromium.html (~14.4 МБ)
// - dxcompiler.dll и dxil.dll (~25 МБ, нужны только для WebGPU)
exports.default = async function afterPack(context) {
  const appOutDir = context.appOutDir;
  let savedBytes = 0;
  let removedCount = 0;

  const removeFile = (fp) => {
    try {
      if (fs.existsSync(fp)) {
        const st = fs.statSync(fp);
        fs.unlinkSync(fp);
        savedBytes += st.size;
        removedCount += 1;
      }
    } catch (_) {}
  };

  // 1. Чистим locales/ — оставляем только ru.pak и en-US.pak
  const localesDir = path.join(appOutDir, "locales");
  if (fs.existsSync(localesDir)) {
    const keep = new Set(["ru.pak", "en-us.pak"]);
    for (const name of fs.readdirSync(localesDir)) {
      if (!keep.has(name.toLowerCase())) {
        removeFile(path.join(localesDir, name));
      }
    }
  }

  // 2. Удаляем тяжёлый файл лицензий Chromium и WebGPU-компиляторы
  for (const fname of ["LICENSES.chromium.html", "dxcompiler.dll", "dxil.dll"]) {
    removeFile(path.join(appOutDir, fname));
  }

  const savedMb = (savedBytes / (1024 * 1024)).toFixed(1);
  console.log(`  • afterPack optimize: removed ${removedCount} unused files, saved ${savedMb} MB`);
};
