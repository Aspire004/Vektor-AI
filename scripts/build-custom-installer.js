const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const appDir = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8"));
const version = String(pkg.version || "2.6.3").trim();
const fileVer = /^\d+\.\d+\.\d+$/.test(version) ? `${version}.0` : "2.6.3.0";

const unpackedDir = path.join(appDir, "dist", "win-unpacked");
const outSetupExe = path.join(appDir, "dist", "Vektor-AI-Setup.exe");
const legacySetupExe = path.join(appDir, "dist", "DeepSeek-Assistant-Setup.exe");
try { if (fs.existsSync(legacySetupExe)) fs.unlinkSync(legacySetupExe); } catch (_) {}
const srcCs = path.join(appDir, "installer", "DeepSeekSetup.cs");
const iconIco = path.join(appDir, "assets", "icon.ico");
const iconPng = path.join(appDir, "assets", "icon.png");

if (!fs.existsSync(unpackedDir)) {
  throw new Error("win-unpacked not found: " + unpackedDir);
}
if (!fs.existsSync(srcCs)) {
  throw new Error("DeepSeekSetup.cs not found: " + srcCs);
}

const fwDir = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319";
const cscExe = path.join(fwDir, "csc.exe");
const wpfDir = path.join(fwDir, "WPF");
if (!fs.existsSync(cscExe)) {
  throw new Error("csc.exe not found: " + cscExe);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsa-setup-build-"));
const verCs = path.join(tmpDir, "AssemblyVer.cs");
const stubExe = path.join(tmpDir, "DeepSeekSetupStub.exe");
const payloadZip = path.join(tmpDir, "payload.zip");

try {
  fs.writeFileSync(
    verCs,
    [
      "using System.Reflection;",
      `[assembly: AssemblyVersion("${fileVer}")]`,
      `[assembly: AssemblyFileVersion("${fileVer}")]`,
      `[assembly: AssemblyInformationalVersion("${version}")]`,
      ""
    ].join("\r\n"),
    "utf8"
  );

  // 1. Compile custom Dark Aurora WPF Setup stub
  console.log(`Compiling custom WPF installer v${version}...`);
  const cscArgs = [
    "/nologo",
    "/target:winexe",
    "/optimize+",
    "/platform:anycpu",
    "/utf8output",
    `/out:${stubExe}`,
    `/win32icon:${iconIco}`,
    `/resource:${iconPng},AppIcon.png`,
    `/r:${path.join(wpfDir, "PresentationFramework.dll")}`,
    `/r:${path.join(wpfDir, "PresentationCore.dll")}`,
    `/r:${path.join(wpfDir, "WindowsBase.dll")}`,
    `/r:${path.join(fwDir, "System.Xaml.dll")}`,
    `/r:${path.join(fwDir, "System.IO.Compression.dll")}`,
    `/r:${path.join(fwDir, "System.IO.Compression.FileSystem.dll")}`,
    `/r:${path.join(fwDir, "System.Windows.Forms.dll")}`,
    `/r:${path.join(fwDir, "System.Drawing.dll")}`,
    `/r:${path.join(fwDir, "Microsoft.CSharp.dll")}`,
    srcCs,
    verCs
  ];
  execFileSync(cscExe, cscArgs, { stdio: "inherit" });

  // 2. Pack dist/win-unpacked into optimal ZIP using built-in .NET ZipFile
  console.log("Packing win-unpacked into ZIP payload...");
  const escPs = (s) => String(s).replace(/'/g, "''");
  const psZipCmd = [
    "Add-Type -AssemblyName System.IO.Compression",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    `if (Test-Path '${escPs(payloadZip)}') { Remove-Item -Force '${escPs(payloadZip)}' }`,
    `[System.IO.Compression.ZipFile]::CreateFromDirectory('${escPs(unpackedDir)}', '${escPs(payloadZip)}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`
  ].join("; ");
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psZipCmd], { stdio: "inherit" });

  // 3. Concatenate [stubExe] + [payloadZip] + [8-byte offset][8-byte length][8-byte "DSASETUP"]
  const stubStat = fs.statSync(stubExe);
  const zipStat = fs.statSync(payloadZip);
  const offset = BigInt(stubStat.size);
  const length = BigInt(zipStat.size);

  const footer = Buffer.alloc(24);
  footer.writeBigInt64LE(offset, 0);
  footer.writeBigInt64LE(length, 8);
  footer.write("DSASETUP", 16, 8, "ascii");

  if (fs.existsSync(outSetupExe)) fs.unlinkSync(outSetupExe);
  const outFd = fs.openSync(outSetupExe, "w");
  try {
    const copyInto = (filePath) => {
      const inFd = fs.openSync(filePath, "r");
      const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
      try {
        let bytesRead;
        while ((bytesRead = fs.readSync(inFd, buf, 0, buf.length, null)) > 0) {
          fs.writeSync(outFd, buf, 0, bytesRead);
        }
      } finally {
        fs.closeSync(inFd);
      }
    };
    copyInto(stubExe);
    copyInto(payloadZip);
    fs.writeSync(outFd, footer, 0, footer.length);
  } finally {
    fs.closeSync(outFd);
  }

  const finalMb = (fs.statSync(outSetupExe).size / (1024 * 1024)).toFixed(2);
  console.log(
    `Custom WPF Setup built OK: ${outSetupExe} (${finalMb} MB; stub=${(stubStat.size / 1024).toFixed(1)} KB, zip=${(zipStat.size / (1024 * 1024)).toFixed(2)} MB)`
  );
} finally {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
}
