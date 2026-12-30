"use strict";

// ==================== РАСШИРЕННЫЙ ДВИЖОК ЛОКАЛЬНЫХ СКРИПТОВ (0 ₽ БЕЗ ИИ) ====================
// Обрабатывает 45+ категорий повседневных задач мгновенно и бесплатно, не тратя токены LLM.

function evalSafeArithmetic(rawExpr) {
  let expr = String(rawExpr || "")
    .replace(/,/g, ".")
    .replace(/[×х]/g, "*")
    .replace(/÷/g, "/")
    .replace(/[−–—]/g, "-")
    .replace(/\*\*/g, "^")
    .replace(/(\d)\s+(?=\d{3}(?:\D|$))/g, "$1") // 150 000 -> 150000
    .replace(/\s+/g, "");

  // Суффиксы тысяч и миллионов: 15к, 2.5млн, 10k
  expr = expr
    .replace(/(\d+(?:\.\d+)?)(?:млн|m\b)/gi, "($1*1000000)")
    .replace(/(\d+(?:\.\d+)?)(?:тыс\.?|к|k)/gi, "($1*1000)");

  // Проценты в выражениях: 5000-20% -> 5000*(1-20/100), 1000+18% -> 1000*(1+18/100)
  expr = expr.replace(/(\d+(?:\.\d+)?|\))([+-])(\d+(?:\.\d+)?)%/g, "($1*(1$2($3/100)))");
  expr = expr.replace(/(\d+(?:\.\d+)?)%/g, "($1/100)");

  // Факториал: 5! -> 120 (до 20!)
  let hadFuncOrFact = false;
  expr = expr.replace(/(\d{1,2})!/g, (_m, nStr) => {
    const n = Number(nStr);
    if (!Number.isInteger(n) || n < 0 || n > 20) return "NaN";
    hadFuncOrFact = true;
    let f = 1;
    for (let i = 2; i <= n; i++) f *= i;
    return String(f);
  });

  // Математические функции (безопасная подстановка аргументов-чисел)
  const fnMap = {
    sqrt: (x) => (x >= 0 ? Math.sqrt(x) : NaN),
    abs: (x) => Math.abs(x),
    sin: (x) => Math.sin((x * Math.PI) / 180),
    cos: (x) => Math.cos((x * Math.PI) / 180),
    tan: (x) => Math.tan((x * Math.PI) / 180),
    tg: (x) => Math.tan((x * Math.PI) / 180),
    log10: (x) => Math.log10(x),
    log2: (x) => Math.log2(x),
    ln: (x) => Math.log(x),
    log: (x) => Math.log10(x),
    round: (x) => Math.round(x)
  };
  for (let pass = 0; pass < 4; pass++) {
    const prev = expr;
    expr = expr.replace(/\b(sqrt|abs|sin|cos|tan|tg|log10|log2|ln|log|round)\((-?\d+(?:\.\d+)?)\)/gi, (_m, fn, arg) => {
      const f = fnMap[fn.toLowerCase()];
      const v = f ? f(Number(arg)) : NaN;
      if (Number.isFinite(v)) hadFuncOrFact = true;
      return Number.isFinite(v) ? `(${v})` : "NaN";
    });
    if (expr === prev) break;
  }

  // Константы pi / e
  expr = expr.replace(/\bpi\b/gi, `(${Math.PI})`);

  if (!expr || !/^[0-9.+\-*/^()]+$/.test(expr) || expr.length > 120) return null;
  // Должен быть хотя бы один оператор или функция/факториал (чтобы просто число "2026" не считалось выражением)
  if (!hadFuncOrFact && !/[+\-*/^]/.test(expr)) return null;

  let pos = 0;
  const peek = () => expr[pos];
  const parseExpr = () => {
    let left = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = expr[pos++];
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };
  const parseTerm = () => {
    let left = parsePow();
    while (peek() === "*" || peek() === "/") {
      const op = expr[pos++];
      const right = parsePow();
      if (op === "/" && right === 0) throw new Error("div0");
      left = op === "*" ? left * right : left / right;
    }
    return left;
  };
  const parsePow = () => {
    let base = parseUnary();
    if (peek() === "^") {
      pos++;
      const exp = parsePow();
      base = Math.pow(base, exp);
    }
    return base;
  };
  const parseUnary = () => {
    if (peek() === "+") { pos++; return parseUnary(); }
    if (peek() === "-") { pos++; return -parseUnary(); }
    if (peek() === "(") {
      pos++;
      const val = parseExpr();
      if (peek() !== ")") throw new Error("paren");
      pos++;
      return val;
    }
    const start = pos;
    while (pos < expr.length && /[0-9.]/.test(expr[pos])) pos++;
    if (start === pos) throw new Error("num");
    const num = Number(expr.slice(start, pos));
    if (!Number.isFinite(num)) throw new Error("nan");
    return num;
  };
  try {
    const val = parseExpr();
    if (pos !== expr.length || !Number.isFinite(val)) return null;
    return val;
  } catch (_) {
    return null;
  }
}

const QUICK_WINGET_APPS = [
  { re: /^(vlc|vlc media player|влс)$/i, name: "VLC Media Player", wingetId: "VideoLAN.VLC" },
  { re: /^(telegram|телеграм|телеграмм|тг)$/i, name: "Telegram Desktop", wingetId: "Telegram.TelegramDesktop" },
  { re: /^(discord|дискорд)$/i, name: "Discord", wingetId: "Discord.Discord" },
  { re: /^(7zip|7-zip|7 зип)$/i, name: "7-Zip", wingetId: "7zip.7zip" },
  { re: /^(winrar|винрар)$/i, name: "WinRAR", wingetId: "RARLab.WinRAR" },
  { re: /^(notepad\+\+|нотепад\+\+)$/i, name: "Notepad++", wingetId: "Notepad++.Notepad++" },
  { re: /^(obs|obs studio|обс)$/i, name: "OBS Studio", wingetId: "OBSProject.OBSStudio" },
  { re: /^(steam|стим)$/i, name: "Steam", wingetId: "Valve.Steam" },
  { re: /^(qbittorrent|кьюбитторрент|торрент)$/i, name: "qBittorrent", wingetId: "qBittorrent.qBittorrent" },
  { re: /^(vscode|vs code|visual studio code|вс код)$/i, name: "Visual Studio Code", wingetId: "Microsoft.VisualStudioCode" },
  { re: /^(python|питон)$/i, name: "Python 3.12", wingetId: "Python.Python.3.12" },
  { re: /^(node|nodejs|node\.js|нода)$/i, name: "Node.js LTS", wingetId: "OpenJS.NodeJS.LTS" },
  { re: /^(git|гит)$/i, name: "Git", wingetId: "Git.Git" },
  { re: /^(chrome|google chrome|хром|гугл хром)$/i, name: "Google Chrome", wingetId: "Google.Chrome" },
  { re: /^(firefox|mozilla firefox|фаерфокс)$/i, name: "Mozilla Firefox", wingetId: "Mozilla.Firefox" },
  { re: /^(anydesk|энидеск)$/i, name: "AnyDesk", wingetId: "AnyDeskSoftwareGmbH.AnyDesk" },
  { re: /^(spotify|спотифай)$/i, name: "Spotify", wingetId: "Spotify.Spotify" },
  { re: /^(sharex|шарекс)$/i, name: "ShareX", wingetId: "ShareX.ShareX" },
  { re: /^(audacity|аудасити)$/i, name: "Audacity", wingetId: "Audacity.Audacity" },
  { re: /^(blender|блендер)$/i, name: "Blender", wingetId: "BlenderFoundation.Blender" },
  { re: /^(gimp|гимп)$/i, name: "GIMP", wingetId: "GIMP.GIMP.3" },
  { re: /^(ffmpeg)$/i, name: "FFmpeg", wingetId: "Gyan.FFmpeg" },
  { re: /^(everything)$/i, name: "Everything (быстрый поиск файлов)", wingetId: "voidtools.Everything" },
  { re: /^(powertoys)$/i, name: "Microsoft PowerToys", wingetId: "Microsoft.PowerToys" },
  { re: /^(potplayer|потплеер)$/i, name: "PotPlayer", wingetId: "Daum.PotPlayer" },
  { re: /^(zoom|зум)$/i, name: "Zoom Workplace", wingetId: "Zoom.Zoom" },
  { re: /^(obsidian|обсидиан)$/i, name: "Obsidian", wingetId: "Obsidian.Obsidian" },
  { re: /^(notion|ноушн)$/i, name: "Notion", wingetId: "Notion.Notion" },
  { re: /^(postman|постман)$/i, name: "Postman", wingetId: "Postman.Postman" },
  { re: /^(figma|фигма)$/i, name: "Figma", wingetId: "Figma.Figma" },
  { re: /^(docker|докер)$/i, name: "Docker Desktop", wingetId: "Docker.DockerDesktop" },
  { re: /^(yandex browser|яндекс браузер|ябраузер)$/i, name: "Яндекс Браузер", wingetId: "Yandex.Browser" },
  { re: /^(opera|опера)$/i, name: "Opera", wingetId: "Opera.Opera" },
  { re: /^(opera gx|опера gx)$/i, name: "Opera GX", wingetId: "Opera.OperaGX" },
  { re: /^(brave|брейв)$/i, name: "Brave Browser", wingetId: "Brave.Brave" },
  { re: /^(libreoffice|либреофис|либре офис)$/i, name: "LibreOffice", wingetId: "TheDocumentFoundation.LibreOffice" },
  { re: /^(onlyoffice|онлиофис|онли офис)$/i, name: "ONLYOFFICE Desktop Editors", wingetId: "ONLYOFFICE.DesktopEditors" },
  { re: /^(wps|wps office|впс офис)$/i, name: "WPS Office", wingetId: "Kingsoft.WPSOffice" },
  { re: /^(ollama|оллама)$/i, name: "Ollama (локальные ИИ)", wingetId: "Ollama.Ollama" },
  { re: /^(rustdesk|растдеск)$/i, name: "RustDesk", wingetId: "RustDesk.RustDesk" },
  { re: /^(teamviewer|тимвьювер)$/i, name: "TeamViewer", wingetId: "TeamViewer.TeamViewer" },
  { re: /^(whatsapp|ватсап|вотсап)$/i, name: "WhatsApp", wingetId: "9NKSQGP7F2NH" },
  { re: /^(sublime|sublime text|саблайм)$/i, name: "Sublime Text 4", wingetId: "SublimeHQ.SublimeText.4" },
  { re: /^(cursor|курсор)$/i, name: "Cursor AI Editor", wingetId: "Anysphere.Cursor" },
  { re: /^(filezilla|файлзилла)$/i, name: "FileZilla", wingetId: "TimKosse.FileZilla.Client" },
  { re: /^(winscp|винскп)$/i, name: "WinSCP", wingetId: "WinSCP.WinSCP" },
  { re: /^(putty|патти)$/i, name: "PuTTY", wingetId: "PuTTY.PuTTY" },
  { re: /^(cpu-z|cpuz)$/i, name: "CPU-Z", wingetId: "CPUID.CPU-Z" },
  { re: /^(gpu-z|gpuz)$/i, name: "GPU-Z", wingetId: "TechPowerUp.GPU-Z" },
  { re: /^(hwinfo|хвинфо)$/i, name: "HWiNFO", wingetId: "REALiX.HWiNFO" },
  { re: /^(crystaldiskinfo|кристалдиск|кристал диск)$/i, name: "CrystalDiskInfo", wingetId: "CrystalDewWorld.CrystalDiskInfo" },
  { re: /^(krita|крита)$/i, name: "Krita", wingetId: "KDE.Krita" },
  { re: /^(inkscape|инкскейп)$/i, name: "Inkscape", wingetId: "Inkscape.Inkscape" },
  { re: /^(handbrake|хэндбрейк)$/i, name: "HandBrake", wingetId: "HandBrake.HandBrake" },
  { re: /^(screentogif|скринтугиф)$/i, name: "ScreenToGif", wingetId: "NickeManarin.ScreenToGif" },
  { re: /^(flameshot|флеймшот)$/i, name: "Flameshot", wingetId: "Flameshot.Flameshot" },
  { re: /^(epic games|эпик геймс|egs)$/i, name: "Epic Games Launcher", wingetId: "EpicGames.EpicGamesLauncher" },
  { re: /^(gog|gog galaxy|гог)$/i, name: "GOG Galaxy", wingetId: "GOG.Galaxy" },
  { re: /^(prism launcher|призм лаунчер)$/i, name: "Prism Launcher", wingetId: "PrismLauncher.PrismLauncher" },
  { re: /^(rufus|руфус)$/i, name: "Rufus", wingetId: "Rufus.Rufus" },
  { re: /^(bitwarden|битварден)$/i, name: "Bitwarden", wingetId: "Bitwarden.Bitwarden" },
  { re: /^(keepassxc|кипасс)$/i, name: "KeePassXC", wingetId: "KeePassXCTeam.KeePassXC" },
  { re: /^(sumatrapdf|суматра)$/i, name: "SumatraPDF", wingetId: "SumatraPDF.SumatraPDF" },
  { re: /^(aimp|аимп)$/i, name: "AIMP", wingetId: "AIMP.AIMP" },
  { re: /^(xnview|xnview mp)$/i, name: "XnView MP", wingetId: "XxnSoft.XnViewMP" },
  { re: /^(peazip|пизип)$/i, name: "PeaZip", wingetId: "Giorgiotani.Peazip" },
  { re: /^(bleachbit|бличбит)$/i, name: "BleachBit", wingetId: "BleachBit.BleachBit" },
  { re: /^(calibre|калибре)$/i, name: "Calibre", wingetId: "calibre.calibre" },
  { re: /^(java|openjdk|джава)$/i, name: "Eclipse Temurin JDK 21", wingetId: "EclipseAdoptium.Temurin.21.JDK" }
];

const WORLD_TIMEZONES = {
  "москва": { tz: "Europe/Moscow", label: "Москва" },
  "москве": { tz: "Europe/Moscow", label: "Москва" },
  "мск": { tz: "Europe/Moscow", label: "Москва" },
  "питер": { tz: "Europe/Moscow", label: "Санкт-Петербург" },
  "питере": { tz: "Europe/Moscow", label: "Санкт-Петербург" },
  "спб": { tz: "Europe/Moscow", label: "Санкт-Петербург" },
  "калининград": { tz: "Europe/Kaliningrad", label: "Калининград" },
  "калининграде": { tz: "Europe/Kaliningrad", label: "Калининград" },
  "самара": { tz: "Europe/Samara", label: "Самара" },
  "самаре": { tz: "Europe/Samara", label: "Самара" },
  "екатеринбург": { tz: "Asia/Yekaterinburg", label: "Екатеринбург" },
  "екатеринбурге": { tz: "Asia/Yekaterinburg", label: "Екатеринбург" },
  "екб": { tz: "Asia/Yekaterinburg", label: "Екатеринбург" },
  "уфа": { tz: "Asia/Yekaterinburg", label: "Уфа" },
  "уфе": { tz: "Asia/Yekaterinburg", label: "Уфа" },
  "челябинск": { tz: "Asia/Yekaterinburg", label: "Челябинск" },
  "челябинске": { tz: "Asia/Yekaterinburg", label: "Челябинск" },
  "омск": { tz: "Asia/Omsk", label: "Омск" },
  "омске": { tz: "Asia/Omsk", label: "Омск" },
  "новосибирск": { tz: "Asia/Novosibirsk", label: "Новосибирск" },
  "новосибирске": { tz: "Asia/Novosibirsk", label: "Новосибирск" },
  "нск": { tz: "Asia/Novosibirsk", label: "Новосибирск" },
  "красноярск": { tz: "Asia/Krasnoyarsk", label: "Красноярск" },
  "красноярске": { tz: "Asia/Krasnoyarsk", label: "Красноярск" },
  "иркутск": { tz: "Asia/Irkutsk", label: "Иркутск" },
  "иркутске": { tz: "Asia/Irkutsk", label: "Иркутск" },
  "якутск": { tz: "Asia/Yakutsk", label: "Якутск" },
  "владивосток": { tz: "Asia/Vladivostok", label: "Владивосток" },
  "владивостоке": { tz: "Asia/Vladivostok", label: "Владивосток" },
  "камчатка": { tz: "Asia/Kamchatka", label: "Камчатка" },
  "камчатке": { tz: "Asia/Kamchatka", label: "Камчатка" },
  "минск": { tz: "Europe/Minsk", label: "Минск" },
  "минске": { tz: "Europe/Minsk", label: "Минск" },
  "киев": { tz: "Europe/Kyiv", label: "Киев" },
  "киеве": { tz: "Europe/Kyiv", label: "Киев" },
  "алматы": { tz: "Asia/Almaty", label: "Алматы" },
  "астана": { tz: "Asia/Almaty", label: "Астана" },
  "астане": { tz: "Asia/Almaty", label: "Астана" },
  "ташкент": { tz: "Asia/Tashkent", label: "Ташкент" },
  "ташкенте": { tz: "Asia/Tashkent", label: "Ташкент" },
  "тбилиси": { tz: "Asia/Tbilisi", label: "Тбилиси" },
  "ереван": { tz: "Asia/Yerevan", label: "Ереван" },
  "ереване": { tz: "Asia/Yerevan", label: "Ереван" },
  "баку": { tz: "Asia/Baku", label: "Баку" },
  "стамбул": { tz: "Europe/Istanbul", label: "Стамбул" },
  "стамбуле": { tz: "Europe/Istanbul", label: "Стамбул" },
  "анталья": { tz: "Europe/Istanbul", label: "Анталья" },
  "дубай": { tz: "Asia/Dubai", label: "Дубай" },
  "дубае": { tz: "Asia/Dubai", label: "Дубай" },
  "лондон": { tz: "Europe/London", label: "Лондон" },
  "лондоне": { tz: "Europe/London", label: "Лондон" },
  "париж": { tz: "Europe/Paris", label: "Париж" },
  "париже": { tz: "Europe/Paris", label: "Париж" },
  "берлин": { tz: "Europe/Berlin", label: "Берлин" },
  "берлине": { tz: "Europe/Berlin", label: "Берлин" },
  "варшава": { tz: "Europe/Warsaw", label: "Варшава" },
  "варшаве": { tz: "Europe/Warsaw", label: "Варшава" },
  "прага": { tz: "Europe/Prague", label: "Прага" },
  "праге": { tz: "Europe/Prague", label: "Прага" },
  "рим": { tz: "Europe/Rome", label: "Рим" },
  "риме": { tz: "Europe/Rome", label: "Рим" },
  "мадрид": { tz: "Europe/Madrid", label: "Мадрид" },
  "мадриде": { tz: "Europe/Madrid", label: "Мадрид" },
  "нью-йорк": { tz: "America/New_York", label: "Нью-Йорк" },
  "нью-йорке": { tz: "America/New_York", label: "Нью-Йорк" },
  "нью йорк": { tz: "America/New_York", label: "Нью-Йорк" },
  "нью йорке": { tz: "America/New_York", label: "Нью-Йорк" },
  "лос-анджелес": { tz: "America/Los_Angeles", label: "Лос-Анджелес" },
  "лос-анджелесе": { tz: "America/Los_Angeles", label: "Лос-Анджелес" },
  "майами": { tz: "America/New_York", label: "Майами" },
  "чикаго": { tz: "America/Chicago", label: "Чикаго" },
  "торонто": { tz: "America/Toronto", label: "Торонто" },
  "токио": { tz: "Asia/Tokyo", label: "Токио" },
  "сеул": { tz: "Asia/Seoul", label: "Сеул" },
  "сеуле": { tz: "Asia/Seoul", label: "Сеул" },
  "пекин": { tz: "Asia/Shanghai", label: "Пекин" },
  "пекине": { tz: "Asia/Shanghai", label: "Пекин" },
  "шанхай": { tz: "Asia/Shanghai", label: "Шанхай" },
  "шанхае": { tz: "Asia/Shanghai", label: "Шанхай" },
  "бангкок": { tz: "Asia/Bangkok", label: "Бангкок" },
  "бангкоке": { tz: "Asia/Bangkok", label: "Бангкок" },
  "пхукет": { tz: "Asia/Bangkok", label: "Пхукет" },
  "пхукете": { tz: "Asia/Bangkok", label: "Пхукет" },
  "бали": { tz: "Asia/Makassar", label: "Бали" },
  "сингапур": { tz: "Asia/Singapore", label: "Сингапур" },
  "сингапуре": { tz: "Asia/Singapore", label: "Сингапур" },
  "сидней": { tz: "Australia/Sydney", label: "Сидней" },
  "сиднее": { tz: "Australia/Sydney", label: "Сидней" },
  "utc": { tz: "UTC", label: "UTC" },
  "gmt": { tz: "UTC", label: "GMT/UTC" }
};

const RU_NUM_WORDS = {
  "один": 1, "одну": 1, "одна": 1, "два": 2, "две": 2, "три": 3, "четыре": 4, "пять": 5,
  "шесть": 6, "семь": 7, "восемь": 8, "девять": 9, "десять": 10, "одиннадцать": 11,
  "двенадцать": 12, "пятнадцать": 15, "двадцать": 20, "двадцать пять": 25,
  "тридцать": 30, "сорок": 40, "сорок пять": 45, "пятьдесят": 50, "шестьдесят": 60
};

function fixKeyboardLayout(str) {
  const en = "`qwertyuiop[]asdfghjkl;'zxcvbnm,./~QWERTYUIOP{}ASDFGHJKL:\"ZXCVBNM<>?";
  const ru = "ёйцукенгшщзхъфывапролджэячсмитьбю.ЁЙЦУКЕНГШЩЗХЪФЫВАПРОЛДЖЭЯЧСМИТЬБЮ,";
  const enCount = (str.match(/[a-zA-Z]/g) || []).length;
  const ruCount = (str.match(/[а-яА-ЯёЁ]/g) || []).length;
  const from = enCount >= ruCount ? en : ru;
  const to = enCount >= ruCount ? ru : en;
  let out = "";
  for (const ch of str) {
    const idx = from.indexOf(ch);
    out += idx >= 0 ? to[idx] : ch;
  }
  return { out, direction: enCount >= ruCount ? "EN → RU" : "RU → EN" };
}

function parseHumanNumber(raw) {
  if (!raw) return NaN;
  let s = String(raw).trim().toLowerCase().replace(/\s+/g, "").replace(",", ".");
  let mult = 1;
  if (/(?:млн|m)$/.test(s)) { mult = 1_000_000; s = s.replace(/(?:млн|m)$/, ""); }
  else if (/(?:тыс\.?|к|k)$/.test(s)) { mult = 1_000; s = s.replace(/(?:тыс\.?|к|k)$/, ""); }
  const n = Number(s);
  return Number.isFinite(n) ? n * mult : NaN;
}

function createLocalScriptsEngine(deps) {
  const {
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
    getConfig,
    getAutomations
  } = deps;

  // Кэши в памяти (экономят время и не дёргают API зря)
  let cbrCache = { data: null, at: 0 };
  const weatherCache = new Map();
  let lastWeatherCity = "";
  const activeTimersFallback = []; // Фоллбэк только если движок automations не передан (в проде всё идёт в automations.json)
  let nextTimerId = 1;

  const fetchCbrRates = async () => {
    if (cbrCache.data && Date.now() - cbrCache.at < 30 * 60 * 1000) return cbrCache.data;
    try {
      const r = await fetch("https://www.cbr-xml-daily.ru/daily_json.js", {
        headers: { "User-Agent": "VektorAI/3.1" },
        signal: AbortSignal.timeout(6000)
      });
      if (r.ok) {
        const j = await r.json();
        if (j && j.Valute) {
          cbrCache = { data: j.Valute, at: Date.now() };
          return j.Valute;
        }
      }
    } catch (_) {}
    // Резервный бесплатный источник (open.er-api.com), если cbr-xml-daily недоступен
    try {
      const r2 = await fetch("https://open.er-api.com/v6/latest/RUB", { signal: AbortSignal.timeout(6000) });
      if (r2.ok) {
        const j2 = await r2.json();
        if (j2 && j2.rates) {
          const synth = {};
          for (const [code, rateFromRub] of Object.entries(j2.rates)) {
            if (rateFromRub > 0) synth[code] = { Value: 1 / rateFromRub, Nominal: 1 };
          }
          cbrCache = { data: synth, at: Date.now() };
          return synth;
        }
      }
    } catch (_) {}
    return null;
  };

  const fetchCryptoUsd = async (symbol) => {
    const sym = String(symbol || "").toUpperCase();
    if (sym === "USDT" || sym === "USDC") return 1;
    const pair = `${sym}USDT`;
    const r = await fetch(`https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(pair)}`, {
      signal: AbortSignal.timeout(5000)
    });
    if (!r.ok) return null;
    const j = await r.json();
    const price = Number(j && j.lastPrice);
    const changePct = Number(j && j.priceChangePercent);
    return Number.isFinite(price) && price > 0 ? { price, changePct: Number.isFinite(changePct) ? changePct : null } : null;
  };

  const findStartMenuShortcut = (query) => {
    const q = String(query || "").trim().toLowerCase();
    if (!q || q.length < 2) return null;
    const roots = [
      path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs"),
      path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"),
      app.getPath("desktop")
    ].filter((p) => p && fs.existsSync(p));

    let best = null;
    const walk = (dir, depth) => {
      if (depth > 3) return;
      let ents;
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of ents) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(full, depth + 1);
        } else if (/\.(lnk|url)$/i.test(e.name)) {
          const base = e.name.replace(/\.(lnk|url)$/i, "");
          const bl = base.toLowerCase();
          if (bl.includes("uninstall") || bl.includes("удалить") || bl.includes("удаление")) continue;
          if (bl === q) { best = { name: base, path: full, score: 100 }; return; }
          if (bl.startsWith(q) && (!best || best.score < 80)) best = { name: base, path: full, score: 80 };
          else if (bl.includes(q) && (!best || best.score < 50)) best = { name: base, path: full, score: 50 };
        }
      }
    };
    for (const r of roots) {
      walk(r, 0);
      if (best && best.score === 100) break;
    }
    return best;
  };

  const setExactWindowsVolume = (percent) => {
    const p = Math.max(0, Math.min(100, Math.round(percent)));
    const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int clsCtx, IntPtr activationParams, out IAudioEndpointVolume aev); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
public class VolCtrl {
  public static void Set(float level) {
    var e = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
    IMMDevice dev; e.GetDefaultAudioEndpoint(0, 1, out dev);
    var iid = typeof(IAudioEndpointVolume).GUID;
    IAudioEndpointVolume aev; dev.Activate(ref iid, 23, IntPtr.Zero, out aev);
    aev.SetMute(false, Guid.Empty);
    aev.SetMasterVolumeLevelScalar(level, Guid.Empty);
  }
}
"@
[VolCtrl]::Set(${(p / 100).toFixed(2)})
`;
    execFile("powershell.exe", ["-NoProfile", "-Command", ps], { windowsHide: true, timeout: 6000 }, () => {});
  };

  async function tryLocalFastScript({ text, pcAgentEnabled, localScriptsEnabled } = {}) {
    const cfg = typeof getConfig === "function" ? getConfig() : {};
    if (localScriptsEnabled === false || cfg.localScriptsEnabled === false) return { handled: false };
    const raw = String(text || "").trim();
    if (!raw || raw.length > 320) return { handled: false };

    const lowOrig = raw.toLowerCase().replace(/\s+/g, " ").replace(/(?<!\d)[?!.,;:]+$/g, "").trim();
    // Не перехватываем запросы про написание кода / учебные объяснения / развёрнутые тексты
    if (/(?:напиши\s+(?:код|скрипт|программу|эссе|сочинение|письмо|пост|реферат)|объясни\s+(?:как|почему|подробно)|расскажи\s+(?:про|о\s+том|подробно)|сделай\s+(?:игру|сайт|бота)|на\s+(?:python|питон|js|javascript|c#|c\+\+|java|rust|go)\b|в\s+html)/i.test(lowOrig)) {
      return { handled: false };
    }

    const normalizeQuery = (s) => s
      .replace(/^(?:(?:эй|слушай|привет|окей|ок|а\s+ну|ну|а|давай|пожалуйста|плиз|плз|пж|пож|подскажи(?:-ка)?|скажи(?:-ка)?|ответь|можешь(?:\s+ли)?|сможешь|будь\s+добр|помоги|чекни|посмотри|глянь|вкратце|быстренько)(?![а-яёa-z])[\s,:-]*)+/i, "")
      .replace(/^(?:мне\s+|быстро\s+|срочно\s+|сейчас\s+|пж\s+|плиз\s+)+/i, "")
      .replace(/[\s,]+(?:пожалуйста|плиз|плз|пж|пож|брат|бро|друже|спс|спасибо)$/i, "")
      .replace(/(?<![а-яё])(?:скок|скока|скоко)(?![а-яё])/g, "сколько")
      .replace(/(?<![а-яё])(?:щас|ща|счас)(?![а-яё])/g, "сейчас")
      .replace(/(?<![а-яё])(?:компе|компа|компьютере|компьютера|компьютер|комп|ноуте|ноут|ноутбуке|ноутбук)(?![а-яё])/g, "пк")
      .replace(/(?<![а-яё])(?:инет|инете|интернете)(?![а-яё])/g, "интернет")
      .replace(/(?<![а-яё])(?:диспечер|диспетчера)(?![а-яё])/g, "диспетчер")
      .replace(/(?<![а-яё])(?:калькулятора|кальк)(?![а-яё])/g, "калькулятор")
      .replace(/(?<![а-яё])(?:парол|пасс)(?![а-яё])/g, "пароль")
      .replace(/(?<![а-яё])(?:таймр)(?![а-яё])/g, "таймер")
      .replace(/\s+/g, " ")
      .trim();

    const low = normalizeQuery(lowOrig);
    if (!low) return { handled: false };

    // 0. Шпаргалка по всем бесплатным 0 ₽ командам
    if (/^(?:помощь\s+скрипты|бесплатные\s+(?:команды|скрипты)|список\s+(?:скриптов|бесплатных\s+команд)|что\s+ты\s+умеешь\s+бесплатно|скрипты\s+0\s*₽?)$/.test(low)) {
      return {
        handled: true,
        badge: "Справка · 0 ₽",
        text:
          "**Бесплатные локальные команды (0 ₽ без ИИ):**\n" +
          "- **🧮 Математика и финансы:** `15к * 12`, `5000 - 20%`, `ндс 20% от 50000`, `ипотека 5000000 на 20 лет под 18%`, `вклад 500к на 1 год под 18%`, `раздели счёт 4800 на 3`, `sin(30)`, `5!`\n" +
          "- **💱 Валюты и крипто:** `курс доллара`, `100$`, `50 евро в руб`, `курс биткоина`, `100 ton в руб`\n" +
          "- **🕒 Время и даты:** `время`, `время в Токио`, `сколько дней до 1 июня`, `какая дата через 45 дней`, `сколько лет 15.04.1998`\n" +
          "- **🌤 Погода:** `погода`, `погода Москва`, `погода Питер на 3 дня`\n" +
          "- **📏 Конвертер:** `100 км/ч в м/с`, `500 мбит/с в мб/с`, `150 л.с. в квт`, `255 в hex`, `имт 75 180`\n" +
          "- **🔤 Текст и перевод:** `переведи привет мир на английский`, `исправь раскладку`, `проверь орфографию ...`, `форматируй json`, `хэш sha256 ...`, `пароль 20`, `uuid`\n" +
          "- **📚 Википедия:** `кто такой Илон Маск`, `что такое квантовый компьютер`\n" +
          "- **💻 Управление ПК:** `громкость 40%`, `яркость 70%`, `пауза` / `следующий трек`, `таймер на полчаса`, `активные таймеры`, `открой <любую программу>`, `закрой <программу>`, `заряд батареи`, `какой wifi`, `проверь сайт ya.ru`, `выключи пк через час`"
      };
    }

    // ==================== 1. ФИНАНСЫ И КАЛЬКУЛЯТОР (0 ₽) ====================

    // 1a. Ипотека / Кредит: "ипотека 5000000 на 20 лет под 18%", "кредит 300к на 24 месяца 22%"
    const loanM = low.match(/^(?:ипотека|кредит)\s+(\d+(?:[.,]\d+)?(?:\s*(?:тыс\.?|к|k|млн|m))?)\s+(?:на\s+)?(\d+(?:[.,]\d+)?)\s*(год(?:а)?|лет|месяц(?:а|ев)?|мес\.?)\s+(?:под\s+)?(\d+(?:[.,]\d+)?)\s*%?$/);
    if (loanM) {
      const principal = parseHumanNumber(loanM[1]);
      const termNum = Number(loanM[2].replace(",", "."));
      const isYears = /^(?:год|лет)/.test(loanM[3]);
      const months = Math.round(isYears ? termNum * 12 : termNum);
      const rateYear = Number(loanM[4].replace(",", "."));
      if (principal > 0 && months >= 1 && months <= 600 && rateYear >= 0 && rateYear <= 200) {
        const r = rateYear / 100 / 12;
        const monthly = r === 0 ? principal / months : (principal * r * Math.pow(1 + r, months)) / (Math.pow(1 + r, months) - 1);
        const total = monthly * months;
        const overpay = total - principal;
        const fmt = (x) => Math.round(x).toLocaleString("ru-RU");
        return {
          handled: true,
          badge: "Кредитный калькулятор · 0 ₽",
          text:
            `**Расчёт (${fmt(principal)} ₽ на ${months} мес. под ${rateYear}% годовых):**\n` +
            `- 💳 Ежемесячный платёж: **${fmt(monthly)} ₽**\n` +
            `- 📈 Переплата: **${fmt(overpay)} ₽** (${((overpay / principal) * 100).toFixed(1)}%)\n` +
            `- 💰 Итого к выплате: **${fmt(total)} ₽**`
        };
      }
    }

    // 1b. Вклад / Депозит: "вклад 500к на 1 год под 18%"
    const depM = low.match(/^(?:вклад|депозит)\s+(\d+(?:[.,]\d+)?(?:\s*(?:тыс\.?|к|k|млн|m))?)\s+(?:на\s+)?(\d+(?:[.,]\d+)?)\s*(год(?:а)?|лет|месяц(?:а|ев)?|мес\.?)\s+(?:под\s+)?(\d+(?:[.,]\d+)?)\s*%?$/);
    if (depM) {
      const principal = parseHumanNumber(depM[1]);
      const termNum = Number(depM[2].replace(",", "."));
      const isYears = /^(?:год|лет)/.test(depM[3]);
      const months = Math.round(isYears ? termNum * 12 : termNum);
      const rateYear = Number(depM[4].replace(",", "."));
      if (principal > 0 && months >= 1 && months <= 600 && rateYear >= 0 && rateYear <= 200) {
        const simpleProfit = principal * (rateYear / 100) * (months / 12);
        const capTotal = principal * Math.pow(1 + rateYear / 100 / 12, months);
        const capProfit = capTotal - principal;
        const fmt = (x) => Math.round(x).toLocaleString("ru-RU");
        return {
          handled: true,
          badge: "Вклад · 0 ₽",
          text:
            `**Вклад ${fmt(principal)} ₽ на ${months} мес. под ${rateYear}% годовых:**\n` +
            `- Без капитализации: **+${fmt(simpleProfit)} ₽** (итого **${fmt(principal + simpleProfit)} ₽**)\n` +
            `- С ежемесячной капитализацией: **+${fmt(capProfit)} ₽** (итого **${fmt(capTotal)} ₽**)`
        };
      }
    }

    // 1c. НДС (VAT): "ндс 20% от 50000", "выдели ндс из 120000"
    const vatM = low.match(/^(?:выдели\s+|выделить\s+|начисли\s+|посчитай\s+)?ндс(?:\s+(\d+(?:[.,]\d+)?)\s*%?)?\s+(?:от|из|с|на)\s+(\d+(?:[.,]\d+)?(?:\s*(?:тыс\.?|к|k|млн|m))?)$/);
    if (vatM) {
      const rate = vatM[1] ? Number(vatM[1].replace(",", ".")) : 20;
      const sum = parseHumanNumber(vatM[2]);
      if (Number.isFinite(sum) && sum > 0 && rate > 0 && rate < 100) {
        const addVat = sum * (rate / 100);
        const inclVat = (sum * rate) / (100 + rate);
        const fmt = (x) => x.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return {
          handled: true,
          badge: "НДС · 0 ₽",
          text:
            `**НДС ${rate}% для суммы ${fmt(sum)} ₽:**\n` +
            `- **Начислить сверху:** НДС **${fmt(addVat)} ₽** → итого **${fmt(sum + addVat)} ₽**\n` +
            `- **Выделить из суммы (в т.ч. НДС):** НДС **${fmt(inclVat)} ₽** → без НДС **${fmt(sum - inclVat)} ₽**`
        };
      }
    }

    // 1d. Деление счёта / чаевые: "раздели счёт 4800 на 3", "скидка 30% на 4500"
    const splitM = low.match(/^(?:раздели|подели)\s+(?:сч[её]т|чек|сумму)\s+(\d+(?:[.,]\d+)?(?:\s*(?:тыс\.?|к|k))?)\s+на\s+(\d{1,3})(?:\s*(?:чел(?:овек)?|персон[уы]?|частей))?$/);
    if (splitM) {
      const total = parseHumanNumber(splitM[1]);
      const n = Number(splitM[2]);
      if (total > 0 && n >= 2) {
        const each = total / n;
        const fmt = (x) => x.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
        return {
          handled: true,
          badge: "Счёт · 0 ₽",
          text: `🍽 **${fmt(total)} ₽** на **${n}** чел. = **${fmt(each)} ₽** с каждого *(+10% чаевых: **${fmt(each * 1.1)} ₽**)*`
        };
      }
    }
    const discM = low.match(/^скидка\s+(\d+(?:[.,]\d+)?)\s*%?\s+(?:на|от)\s+(\d+(?:[.,]\d+)?(?:\s*(?:тыс\.?|к|k|млн|m))?)$/);
    if (discM) {
      const p = Number(discM[1].replace(",", "."));
      const base = parseHumanNumber(discM[2]);
      if (Number.isFinite(p) && Number.isFinite(base)) {
        const saved = (p / 100) * base;
        const finalPrice = base - saved;
        const fmt = (x) => x.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
        return {
          handled: true,
          badge: "Скидка · 0 ₽",
          text: `🏷 Скидка **${p}%** от **${fmt(base)}**: экономия **${fmt(saved)}**, к оплате **${fmt(finalPrice)}**`
        };
      }
    }

    // 1e. Проценты
    const pctShareM = low.match(/^(?:сколько\s+(?:процентов|%)\s+(?:составляет\s+)?)(\d+(?:[.,]\d+)?)\s+(?:от|из)\s+(\d+(?:[.,]\d+)?)$/);
    if (pctShareM) {
      const part = Number(pctShareM[1].replace(",", "."));
      const total = Number(pctShareM[2].replace(",", "."));
      if (Number.isFinite(part) && Number.isFinite(total) && total !== 0) {
        const pct = (part / total) * 100;
        const fmt = Number.isInteger(pct) ? String(pct) : pct.toLocaleString("ru-RU", { maximumFractionDigits: 4 });
        return { handled: true, badge: "Калькулятор · 0 ₽", text: `**${pctShareM[1]}** от **${pctShareM[2]}** — это **${fmt}%**` };
      }
    }
    const pctDeltaM = low.match(/^(?:прибавь\s+|добавь\s+|плюс\s+|\+|вычти\s+|убери\s+|минус\s+|-)(\d+(?:[.,]\d+)?)\s*(?:%|процент(?:ов|а)?)\s+(?:к|от|из)\s+(\d+(?:[.,]\d+)?)$/);
    if (pctDeltaM) {
      const isMinus = /^(?:вычти|убери|минус|-)/.test(low);
      const p = Number(pctDeltaM[1].replace(",", "."));
      const base = Number(pctDeltaM[2].replace(",", "."));
      if (Number.isFinite(p) && Number.isFinite(base)) {
        const delta = (p / 100) * base;
        const res = isMinus ? base - delta : base + delta;
        const fmtRes = Number.isInteger(res) ? res.toLocaleString("ru-RU") : res.toLocaleString("ru-RU", { maximumFractionDigits: 4 });
        const fmtD = Number.isInteger(delta) ? delta.toLocaleString("ru-RU") : delta.toLocaleString("ru-RU", { maximumFractionDigits: 4 });
        return {
          handled: true,
          badge: "Калькулятор · 0 ₽",
          text: `**${pctDeltaM[2]} ${isMinus ? "−" : "+"} ${pctDeltaM[1]}%** (${isMinus ? "−" : "+"}${fmtD}) = **${fmtRes}**`
        };
      }
    }
    const pctM = low.match(/^(?:сколько\s+будет\s+|посчитай\s+|вычисли\s+|найди\s+)?(\d+(?:[.,]\d+)?)\s*(?:%|процент(?:ов|а)?)\s+(?:от|из)\s+(\d+(?:[.,]\d+)?(?:\s*(?:тыс\.?|к|k|млн|m))?)$/);
    if (pctM) {
      const p = Number(pctM[1].replace(",", "."));
      const total = parseHumanNumber(pctM[2]);
      if (Number.isFinite(p) && Number.isFinite(total)) {
        const val = (p / 100) * total;
        const fmt = Number.isInteger(val) ? val.toLocaleString("ru-RU") : val.toLocaleString("ru-RU", { maximumFractionDigits: 6 });
        return { handled: true, badge: "Калькулятор · 0 ₽", text: `**${pctM[1]}%** от **${total.toLocaleString("ru-RU")}** = **${fmt}**` };
      }
    }

    // 1f. Корень, степень и арифметика
    const sqrtM = low.match(/^(?:квадратный\s+)?корень\s+(?:из\s+)?(\d+(?:[.,]\d+)?)$/);
    if (sqrtM) {
      const n = Number(sqrtM[1].replace(",", "."));
      if (Number.isFinite(n) && n >= 0) {
        const r = Math.sqrt(n);
        const fmt = Number.isInteger(r) ? r.toLocaleString("ru-RU") : r.toLocaleString("ru-RU", { maximumFractionDigits: 6 });
        return { handled: true, badge: "Калькулятор · 0 ₽", text: `√**${sqrtM[1]}** = **${fmt}**` };
      }
    }

    let mathPrep = low
      .replace(/^(?:сколько\s+будет|посчитай|вычисли|реши|=)\s*/i, "")
      .replace(/^умножь\s+(-?\d+(?:[.,]\d+)?(?:к|k|млн)?)\s+на\s+(-?\d+(?:[.,]\d+)?(?:к|k|млн)?)$/i, "$1 * $2")
      .replace(/^(?:раздели|подели)\s+(-?\d+(?:[.,]\d+)?(?:к|k|млн)?)\s+на\s+(-?\d+(?:[.,]\d+)?(?:к|k|млн)?)$/i, "$1 / $2")
      .replace(/(\d+(?:[.,]\d+)?)\s+в\s+степени\s+(-?\d+(?:[.,]\d+)?)/gi, "$1^$2")
      .replace(/(\d+(?:[.,]\d+)?)\s+в\s+квадрате/gi, "$1^2")
      .replace(/(\d+(?:[.,]\d+)?)\s+в\s+кубе/gi, "$1^3")
      .replace(/(?<![а-яё])плюс(?![а-яё])/gi, "+")
      .replace(/(?<![а-яё])минус(?![а-яё])/gi, "-")
      .replace(/(?<![а-яё])умножить\s+на(?![а-яё])/gi, "*")
      .replace(/(\d(?:[.,]\d+)?(?:к|k)?)\s+на\s+(\d)/gi, "$1 * $2")
      .replace(/(?<![а-яё])(?:разделить|поделить)\s+на(?![а-яё])/gi, "/")
      .replace(/[?=\s]+$/g, "");
    const mathVal = evalSafeArithmetic(mathPrep);
    if (mathVal !== null) {
      const fmt = Number.isInteger(mathVal)
        ? mathVal.toLocaleString("ru-RU")
        : mathVal.toLocaleString("ru-RU", { maximumFractionDigits: 6 });
      return { handled: true, badge: "Калькулятор · 0 ₽", text: `\`${mathPrep}\` = **${fmt}**` };
    }

    // ==================== 2. ЗДОРОВЬЕ (0 ₽) ====================
    const bmiM = low.match(/^(?:имт|bmi|индекс\s+массы\s+тела)(?:\s+вес)?\s+(\d{2,3}(?:[.,]\d+)?)\s*(?:кг)?\s+(?:рост\s+)?(\d{2,3}(?:[.,]\d+)?)\s*(?:см|м)?$/);
    if (bmiM) {
      let w = Number(bmiM[1].replace(",", "."));
      let h = Number(bmiM[2].replace(",", "."));
      if (h > 3) h = h / 100;
      if (w >= 20 && w <= 300 && h >= 0.8 && h <= 2.5) {
        const bmi = w / (h * h);
        const cat = bmi < 18.5 ? "Недостаток веса" : (bmi < 25 ? "Норма ✅" : (bmi < 30 ? "Избыточный вес" : "Ожирение"));
        const normMin = Math.round(18.5 * h * h);
        const normMax = Math.round(24.9 * h * h);
        return {
          handled: true,
          badge: "Здоровье · 0 ₽",
          text: `⚖️ **ИМТ: ${bmi.toFixed(1)}** (${cat})\n- Нормальный вес для вашего роста: **${normMin}–${normMax} кг**`
        };
      }
    }
    const waterM = low.match(/^норма\s+воды(?:\s+(?:на|для|при\s+весе))?\s+(\d{2,3})\s*(?:кг)?$/);
    if (waterM) {
      const w = Number(waterM[1]);
      if (w >= 20 && w <= 250) {
        return {
          handled: true,
          badge: "Здоровье · 0 ₽",
          text: `💧 Дневная норма воды для **${w} кг**: **${(w * 0.03).toFixed(2)} – ${(w * 0.035).toFixed(2)} л/день**`
        };
      }
    }

    // ==================== 3. ВРЕМЯ, МИРОВЫЕ ЧАСЫ И КАЛЕНДАРЬ (0 ₽) ====================

    // 3a. Мировое время: "время в Токио", "сколько времени в Нью-Йорке"
    const worldTimeM = low.match(/^(?:сколько\s+(?:сейчас\s+)?времен[ия]|который\s+(?:сейчас\s+)?час|время)\s+(?:сейчас\s+)?(?:в|на)\s+([а-яёa-z\s-]+)$/);
    if (worldTimeM) {
      const cityKey = worldTimeM[1].trim();
      const tzInfo = WORLD_TIMEZONES[cityKey];
      if (tzInfo) {
        try {
          const now = new Date();
          const tStr = new Intl.DateTimeFormat("ru-RU", { timeZone: tzInfo.tz, hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(now);
          const dStr = new Intl.DateTimeFormat("ru-RU", { timeZone: tzInfo.tz, weekday: "long", day: "numeric", month: "long" }).format(now);
          return { handled: true, badge: "Мировое время · 0 ₽", text: `🌍 В **${tzInfo.label}** сейчас **${tStr}** (${dStr}).` };
        } catch (_) {}
      }
    }

    if (/^(?:сколько\s+(?:сейчас\s+)?времен[ия]|который\s+(?:сейчас\s+)?час|текущее\s+время|какое\s+(?:сейчас\s+)?время|время\s+сейчас|время|часы|во\s+сколько\s+сейчас)$/.test(low)) {
      const now = new Date();
      const tStr = now.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      const dStr = now.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
      return { handled: true, badge: "Часы · 0 ₽", text: `Сейчас **${tStr}** (${dStr}).` };
    }
    if (/^(?:какая\s+(?:сегодня\s+)?дата|какое\s+(?:сегодня\s+)?число|сегодняшняя\s+дата|какой\s+(?:сегодня\s+)?день(?:\s+недели)?|день\s+недели|дата(?:\s+сегодня)?|какая\s+(?:сейчас\s+)?неделя(?:\s+года)?)$/.test(low)) {
      const now = new Date();
      const dStr = now.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
      const startYear = new Date(now.getFullYear(), 0, 1);
      const weekNum = Math.ceil((((now - startYear) / 86400000) + startYear.getDay() + 1) / 7);
      return { handled: true, badge: "Календарь · 0 ₽", text: `Сегодня **${dStr}** (неделя №${weekNum}).` };
    }
    const tsRevM = low.match(/^(?:unix\s*time(?:stamp)?|таймстамп|timestamp)\s+(\d{10,13})$/);
    if (tsRevM) {
      const n = Number(tsRevM[1]);
      const ms = tsRevM[1].length >= 13 ? n : n * 1000;
      const d = new Date(ms);
      if (!isNaN(d.getTime())) {
        return {
          handled: true,
          badge: "Время · 0 ₽",
          text: `🕒 \`${tsRevM[1]}\` → **${d.toLocaleString("ru-RU")}** (UTC: \`${d.toISOString()}\`)`
        };
      }
    }
    if (/^(?:unix\s*time(?:stamp)?|таймстамп|timestamp|юникс\s+время)$/.test(low)) {
      const ts = Math.floor(Date.now() / 1000);
      clipboard.writeText(String(ts));
      return { handled: true, badge: "Время · 0 ₽", text: `Unix Timestamp: \`${ts}\` (скопирован в буфер).` };
    }

    // 3b. Календарные вычисления
    const ruMonths = {
      "январ": 0, "феврал": 1, "март": 2, "апрел": 3, "ма": 4, "июн": 5,
      "июл": 6, "август": 7, "сентябр": 8, "октябр": 9, "ноябр": 10, "декабр": 11
    };
    const parseRuDateTarget = (str, allowPast = false) => {
      const s = str.trim().toLowerCase();
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const nextOccur = (m, d, label) => {
        let dt = new Date(today.getFullYear(), m, d);
        if (!allowPast && dt < today) dt = new Date(today.getFullYear() + 1, m, d);
        return { date: dt, label };
      };
      if (/^(?:нового\s+года|нг|новый\s+год)$/.test(s)) return nextOccur(0, 1, "Нового года");
      if (/^(?:лета|лето)$/.test(s)) return nextOccur(5, 1, "лета");
      if (/^(?:весны|весна)$/.test(s)) return nextOccur(2, 1, "весны");
      if (/^(?:осени|осень)$/.test(s)) return nextOccur(8, 1, "осени");
      if (/^(?:зимы|зима)$/.test(s)) return nextOccur(11, 1, "зимы");
      const dotM = s.match(/^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?$/);
      if (dotM) {
        const d = Number(dotM[1]), m = Number(dotM[2]) - 1;
        let y = dotM[3] ? Number(dotM[3]) : today.getFullYear();
        if (y < 100) y += (y > 35 ? 1900 : 2000);
        let dt = new Date(y, m, d);
        if (!allowPast && !dotM[3] && dt < today) dt = new Date(y + 1, m, d);
        if (!isNaN(dt.getTime()) && dt.getMonth() === m && dt.getDate() === d) {
          return { date: dt, label: dt.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" }) };
        }
      }
      const wordM = s.match(/^(\d{1,2})\s+([а-яё]+)(?:\s+(\d{4}))?$/);
      if (wordM) {
        const d = Number(wordM[1]);
        const mKey = Object.keys(ruMonths).find((k) => wordM[2].startsWith(k));
        if (mKey !== undefined) {
          const m = ruMonths[mKey];
          const y = wordM[3] ? Number(wordM[3]) : today.getFullYear();
          let dt = new Date(y, m, d);
          if (!allowPast && !wordM[3] && dt < today) dt = new Date(y + 1, m, d);
          if (!isNaN(dt.getTime()) && dt.getMonth() === m && dt.getDate() === d) {
            return { date: dt, label: dt.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" }) };
          }
        }
      }
      return null;
    };

    const dateOffsetM = low.match(/^(?:какая\s+дата|какое\s+число)\s+(через|назад)\s+(\d{1,4})\s*(дн(?:я|ей)?|день|недел(?:и|ь|ю)?|месяц(?:а|ев)?)$/);
    const dateOffsetBackM = low.match(/^(?:какая\s+дата|какое\s+число)\s+(?:было\s+|была\s+)?(\d{1,4})\s*(дн(?:я|ей)?|день|недел(?:и|ь|ю)?|месяц(?:а|ев)?)\s+назад$/);
    if (dateOffsetM || dateOffsetBackM) {
      const sign = dateOffsetBackM || (dateOffsetM && dateOffsetM[1] === "назад") ? -1 : 1;
      const n = Number(dateOffsetBackM ? dateOffsetBackM[1] : dateOffsetM[2]);
      const unit = dateOffsetBackM ? dateOffsetBackM[2] : dateOffsetM[3];
      const dt = new Date();
      if (unit.startsWith("нед")) dt.setDate(dt.getDate() + sign * n * 7);
      else if (unit.startsWith("мес")) dt.setMonth(dt.getMonth() + sign * n);
      else dt.setDate(dt.getDate() + sign * n);
      const full = dt.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
      return { handled: true, badge: "Календарь · 0 ₽", text: `📅 **${full}**` };
    }

    const daysBetweenM = low.match(/^(?:сколько\s+дней\s+между|разница\s+между)\s+(.+?)\s+и\s+(.+)$/);
    if (daysBetweenM) {
      const d1 = parseRuDateTarget(daysBetweenM[1], true);
      const d2 = parseRuDateTarget(daysBetweenM[2], true);
      if (d1 && d2) {
        const diff = Math.abs(Math.round((d2.date - d1.date) / 86400000));
        return {
          handled: true,
          badge: "Календарь · 0 ₽",
          text: `📅 Между **${d1.label}** и **${d2.label}**: **${diff} дн.** (~${(diff / 7).toFixed(1)} нед.)`
        };
      }
    }

    const ageM = low.match(/^(?:сколько\s+(?:мне\s+)?лет|возраст)\s+(.+)$/);
    if (ageM) {
      const b = parseRuDateTarget(ageM[1], true);
      if (b && b.date < new Date()) {
        const now = new Date();
        let years = now.getFullYear() - b.date.getFullYear();
        const mDiff = now.getMonth() - b.date.getMonth();
        if (mDiff < 0 || (mDiff === 0 && now.getDate() < b.date.getDate())) years--;
        const days = Math.floor((now - b.date) / 86400000);
        return {
          handled: true,
          badge: "Возраст · 0 ₽",
          text: `🎂 Дата рождения **${b.label}** → **${years} лет** (${days.toLocaleString("ru-RU")} дн.)`
        };
      }
    }

    const daysToM = low.match(/^(?:сколько\s+(?:дней|осталось(?:\s+дней)?)\s+до|дней\s+до)\s+(.+)$/);
    if (daysToM) {
      const parsed = parseRuDateTarget(daysToM[1]);
      if (parsed) {
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const diffDays = Math.round((parsed.date - today) / 86400000);
        const wd = parsed.date.toLocaleDateString("ru-RU", { weekday: "long" });
        return {
          handled: true,
          badge: "Календарь · 0 ₽",
          text: diffDays === 0
            ? `**${parsed.label}** — это **сегодня** (${wd})!`
            : `До **${parsed.label}** (${wd}) осталось **${diffDays} дн.**`
        };
      }
    }
    const dowM = low.match(/^(?:какой\s+день\s+недели(?:\s+(?:будет|был))?|день\s+недели)\s+(.+)$/);
    if (dowM) {
      const parsed = parseRuDateTarget(dowM[1], true);
      if (parsed) {
        const full = parsed.date.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
        return { handled: true, badge: "Календарь · 0 ₽", text: `📅 **${full}**` };
      }
    }

    // ==================== 4. СИСТЕМА ПК, ДИСКИ, БАТАРЕЯ, WI-FI, IP (0 ₽) ====================
    if (/^(?:характеристики(?:\s+пк)?|параметры\s+пк|информация\s+о\s+пк|железо(?:\s+пк)?|конфигурация(?:\s+пк)?|сколько\s+(?:у\s+меня\s+)?(?:оперативки|озу|памяти|ram)|какой\s+(?:у\s+меня\s+)?(?:процессор|проц|цп|cpu)|uptime|сколько\s+работает\s+пк)$/.test(low)) {
      const cpus = os.cpus() || [];
      const cpuName = (cpus[0] && cpus[0].model) ? cpus[0].model.trim() : "Неизвестно";
      const totalRam = (os.totalmem() / (1024 ** 3)).toFixed(1);
      const freeRam = (os.freemem() / (1024 ** 3)).toFixed(1);
      const upHrs = Math.floor(os.uptime() / 3600);
      const upMins = Math.floor((os.uptime() % 3600) / 60);
      return {
        handled: true,
        badge: "Система ПК · 0 ₽",
        text: `**Ваш компьютер (${os.hostname()}):**\n- **Процессор:** ${cpuName} (${cpus.length} потоков)\n- **Оперативная память:** свободно **${freeRam} ГБ** из **${totalRam} ГБ**\n- **ОС:** Windows ${os.release()} (${os.arch()})\n- **Время работы:** ${upHrs} ч ${upMins} мин`
      };
    }

    if (/^(?:заряд(?:\s+батареи)?|сколько\s+(?:заряда|батареи)|батарея|аккумулятор)$/.test(low)) {
      const out = await new Promise((resolve) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-Command", "$b = Get-CimInstance Win32_Battery | Select-Object -First 1; if ($b) { Write-Output ($b.EstimatedChargeRemaining.ToString() + '|' + $b.BatteryStatus.ToString() + '|' + $b.EstimatedRunTime.ToString()) } else { Write-Output 'NONE' }"],
          { windowsHide: true, timeout: 5000 },
          (_e, stdout) => resolve(String(stdout || "").trim())
        );
      });
      if (out === "NONE" || !out) {
        return { handled: true, badge: "Батарея · 0 ₽", text: "🔌 Батарея не обнаружена (стационарный ПК или питание от сети)." };
      }
      const [pct, status, runMin] = out.split("|");
      const charging = status === "2" || status === "6" || status === "7" || status === "8";
      const timeNote = !charging && Number(runMin) > 0 && Number(runMin) < 10000
        ? ` (осталось ≈ **${Math.floor(Number(runMin) / 60)} ч ${Number(runMin) % 60} мин**)`
        : "";
      return {
        handled: true,
        badge: "Батарея · 0 ₽",
        text: `🔋 Заряд батареи: **${pct}%** — ${charging ? "⚡ заряжается / от сети" : "от аккумулятора"}${timeNote}`
      };
    }

    if (/^(?:какой\s+(?:wi-?fi|вайфай)|сеть\s+(?:wi-?fi|вайфай)|статус\s+(?:wi-?fi|вайфай)|сигнал\s+(?:wi-?fi|вайфай))$/.test(low)) {
      const out = await new Promise((resolve) => {
        execFile("netsh", ["wlan", "show", "interfaces"], { windowsHide: true, timeout: 4500 }, (_e, stdout) => resolve(String(stdout || "")));
      });
      const ssid = (out.match(/^\s*SSID\s*:\s*(.+)$/m) || [])[1];
      const sig = (out.match(/(?:Signal|Сигнал)\s*:\s*(\d+%)/i) || [])[1];
      const rx = (out.match(/(?:Receive rate|Скорость приема)[^:]*:\s*([^\r\n]+)/i) || [])[1];
      if (ssid) {
        return {
          handled: true,
          badge: "Wi-Fi · 0 ₽",
          text: `📶 **Wi-Fi:** \`${ssid.trim()}\`${sig ? ` · Сигнал: **${sig}**` : ""}${rx ? ` · Скорость: **${rx.trim()} Мбит/с**` : ""}`
        };
      }
      return { handled: true, badge: "Wi-Fi · 0 ₽", text: "🔌 Активное Wi-Fi подключение не найдено (возможно, подключён кабель Ethernet)." };
    }

    if (/^(?:сколько\s+(?:свободного\s+)?места(?:\s+на\s+диск(?:е|ах)(?:\s+[a-zа-я])?)?|свободное\s+место(?:\s+на\s+диск(?:е|ах))?|место\s+на\s+диск(?:е|ах)|память\s+на\s+диск(?:е|ах)|диски)$/.test(low)) {
      const rows = await new Promise((resolve) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-Command", "Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Used -ne $null -or $_.Free -ne $null } | ForEach-Object { $f=[math]::Round($_.Free/1GB,1); $t=[math]::Round(($_.Used+$_.Free)/1GB,1); Write-Output ($_.Name + '|' + $f + '|' + $t) }"],
          { windowsHide: true, timeout: 6000 },
          (_err, stdout) => resolve(String(stdout || "").trim().split(/\r?\n/).filter(Boolean))
        );
      });
      if (rows.length) {
        const formatted = rows.map((r) => {
          const [drv, freeGb, totGb] = r.split("|");
          return `- **Диск ${drv}:** свободно **${freeGb} ГБ** из **${totGb} ГБ**`;
        });
        return { handled: true, badge: "Диски · 0 ₽", text: `**Свободное место на дисках:**\n${formatted.join("\n")}` };
      }
    }

    if (/^(?:мой\s+ip|какой\s+(?:у\s+меня\s+)?(?:ip|айпи)|локальный\s+(?:ip|айпи)|ip\s+адрес|мой\s+айпи|айпи)$/.test(low)) {
      const ifs = os.networkInterfaces();
      const ips = [];
      for (const [name, list] of Object.entries(ifs)) {
        for (const item of list || []) {
          if (item.family === "IPv4" && !item.internal) ips.push(`- **${name}:** \`${item.address}\``);
        }
      }
      if (ips.length) return { handled: true, badge: "Сеть · 0 ₽", text: `**Локальные IPv4-адреса:**\n${ips.join("\n")}` };
    }

    // ==================== 5. ЦВЕТА, ТЕКСТ, РАСКЛАДКА, ОРФОГРАФИЯ, ПЕРЕВОД (0 ₽) ====================
    if (/^(?:случайный\s+цвет|рандомный\s+цвет|сгенерируй\s+цвет|дай\s+цвет|random\s+color)$/.test(low)) {
      const r = crypto.randomInt(0, 256), g = crypto.randomInt(0, 256), b = crypto.randomInt(0, 256);
      const hex = `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
      clipboard.writeText(hex);
      return {
        handled: true,
        badge: "Цвет · 0 ₽",
        text: `🎨 Случайный цвет (скопирован в буфер):\n- **HEX:** \`${hex}\`\n- **RGB:** \`rgb(${r}, ${g}, ${b})\``
      };
    }
    const hexToRgbM = low.match(/^(?:переведи\s+|конвертируй\s+)?#?([0-9a-f]{6}|[0-9a-f]{3})\s+(?:в|->)\s+rgb$/);
    if (hexToRgbM) {
      let h = hexToRgbM[1];
      if (h.length === 3) h = h.split("").map((c) => c + c).join("");
      const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
      const rgb = `rgb(${r}, ${g}, ${b})`;
      clipboard.writeText(rgb);
      return { handled: true, badge: "Цвет · 0 ₽", text: `🎨 \`#${h.toUpperCase()}\` → \`${rgb}\` (скопировано в буфер)` };
    }
    const rgbToHexM = low.match(/^(?:переведи\s+|конвертируй\s+)?(?:rgb\s*\(\s*)?(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*\)?\s+(?:в|->)\s+hex$/);
    if (rgbToHexM) {
      const r = Number(rgbToHexM[1]), g = Number(rgbToHexM[2]), b = Number(rgbToHexM[3]);
      if (r <= 255 && g <= 255 && b <= 255) {
        const hex = `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
        clipboard.writeText(hex);
        return { handled: true, badge: "Цвет · 0 ₽", text: `🎨 \`rgb(${r}, ${g}, ${b})\` → \`${hex}\` (скопировано в буфер)` };
      }
    }

    // 5a. Исправление раскладки клавиатуры (из запроса или из буфера!)
    const layoutM = raw.match(/^(?:исправь\s+раскладку|раскладка|переключи\s+раскладку)(?:([:\s]+)(.+))?$/i);
    if (layoutM) {
      const sep = layoutM[1] || "";
      const inlineArg = (layoutM[2] || "").trim();
      const isNaturalRuPrompt = inlineArg && !sep.includes(":") && (
        /[а-яёА-ЯЁ]{2,}/.test(inlineArg) &&
        !/^(руддщ|цщкдв|пщщпду|нщгегиу|знерщт|офмфыскшзе)/i.test(inlineArg) &&
        (/(?:^|\s)(?:и|потом|затем|чтобы|для)\s+.*\b(?:составь|напиши|сделай|объясни|расскажи|найди|открой|помоги)|(?:^|\s)(?:и|потом|затем|чтобы|для)\s+(?:составь|напиши|сделай|объясни|расскажи|найди|открой|помоги)/i.test(inlineArg) ||
          inlineArg.split(/\s+/).length > 3)
      );
      if (!isNaturalRuPrompt) {
        const src = inlineArg || (clipboard.readText() || "").trim();
        if (src) {
          const { out, direction } = fixKeyboardLayout(src);
          clipboard.writeText(out);
          return { handled: true, badge: `Раскладка (${direction}) · 0 ₽`, text: `\`${out}\`\n_(скопировано в буфер)_` };
        }
      }
    }

    // 5b. Форматирование JSON (из сообщения или из буфера)
    const jsonM = raw.match(/^(?:форматируй|отформатируй|причеши|красивый)\s+json(?:[:\s]+([\s\S]+))?$/i);
    if (jsonM) {
      const inlineJson = (jsonM[1] || "").trim();
      if (!inlineJson || /^[\[{]/.test(inlineJson)) {
        const src = inlineJson || (clipboard.readText() || "").trim();
        if (src) {
          try {
            const pretty = JSON.stringify(JSON.parse(src), null, 2);
            clipboard.writeText(pretty);
            return {
              handled: true,
              badge: "JSON · 0 ₽",
              text: `✅ JSON отформатирован и скопирован в буфер (${pretty.length} симв.):\n\`\`\`json\n${pretty.slice(0, 1200)}${pretty.length > 1200 ? "\n..." : ""}\n\`\`\``
            };
          } catch (err) {
            return { handled: true, badge: "JSON · 0 ₽", text: `❌ ${inlineJson ? "Передан" : "В буфере"} невалидный JSON: \`${err.message}\`` };
          }
        }
      }
    }

    // 5c. Хэш MD5 / SHA256 и URL encode/decode
    const hashM = raw.match(/^(?:х[еэ]ш|hash)\s+(md5|sha1|sha256|sha512)[:\s]+(.+)$/i);
    if (hashM) {
      const alg = hashM[1].toLowerCase();
      const digest = crypto.createHash(alg).update(hashM[2].trim(), "utf8").digest("hex");
      clipboard.writeText(digest);
      return { handled: true, badge: `Hash ${alg.toUpperCase()} · 0 ₽`, text: `\`${digest}\`\n_(скопировано в буфер)_` };
    }
    const urlEncM = raw.match(/^url\s*(?:encode|кодируй)[:\s]+(.+)$/i);
    if (urlEncM) {
      const out = encodeURIComponent(urlEncM[1].trim());
      clipboard.writeText(out);
      return { handled: true, badge: "URL Encode · 0 ₽", text: `\`${out}\`\n_(скопировано в буфер)_` };
    }
    const urlDecM = raw.match(/^url\s*(?:decode|декодируй)[:\s]+(.+)$/i);
    if (urlDecM) {
      try {
        const out = decodeURIComponent(urlDecM[1].trim());
        clipboard.writeText(out);
        return { handled: true, badge: "URL Decode · 0 ₽", text: `\`${out}\`\n_(скопировано в буфер)_` };
      } catch (_) {}
    }

    // 5d. UUID, PIN, регистр, транслит, Base64, статистика текста
    if (/^(?:(?:сгенерируй|создай|дай|новый)\s+)?(?:uuid|guid|юид|гуид)$/.test(low)) {
      const id = crypto.randomUUID ? crypto.randomUUID() : ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) => (c ^ crypto.randomBytes(1)[0] & 15 >> c / 4).toString(16));
      clipboard.writeText(id);
      return { handled: true, badge: "UUID · 0 ₽", text: `Сгенерирован UUID v4 (скопирован в буфер):\n\`${id}\`` };
    }
    const pinM = low.match(/^(?:(?:сгенерируй|дай|новый)\s+)?(?:пин|pin)(?:-?код)?(?:\s+(?:из\s+|на\s+)?(\d{1,2}))?$/);
    if (pinM) {
      const len = Math.max(4, Math.min(12, Number(pinM[1] || 4)));
      let pin = "";
      for (let i = 0; i < len; i++) pin += String(crypto.randomInt(0, 10));
      clipboard.writeText(pin);
      return { handled: true, badge: "PIN · 0 ₽", text: `🔢 PIN-код (${len} цифр, скопирован в буфер): \`${pin}\`` };
    }
    const capsM = raw.match(/^(?:в\s+капс|капсом|большими\s+буквами|верхний\s+регистр)[:\s]+(.+)$/i);
    if (capsM) {
      const out = capsM[1].trim().toUpperCase();
      clipboard.writeText(out);
      return { handled: true, badge: "Текст · 0 ₽", text: `\`${out}\`\n_(скопировано в буфер)_` };
    }
    const lowerM = raw.match(/^(?:маленькими\s+буквами|строчными|нижний\s+регистр)[:\s]+(.+)$/i);
    if (lowerM) {
      const out = lowerM[1].trim().toLowerCase();
      clipboard.writeText(out);
      return { handled: true, badge: "Текст · 0 ₽", text: `\`${out}\`\n_(скопировано в буфер)_` };
    }
    const translitM = raw.match(/^(?:транслит|транслитерация|на\s+латинице)[:\s]+(.+)$/i);
    if (translitM) {
      const map = {
        а:"a",б:"b",в:"v",г:"g",д:"d",е:"e",ё:"yo",ж:"zh",з:"z",и:"i",й:"y",к:"k",л:"l",м:"m",
        н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"kh",ц:"ts",ч:"ch",ш:"sh",щ:"shch",
        ъ:"",ы:"y",ь:"",э:"e",ю:"yu",я:"ya"
      };
      const out = translitM[1].trim().split("").map((ch) => {
        const lo = ch.toLowerCase();
        if (!(lo in map)) return ch;
        const tr = map[lo];
        return ch !== lo ? (tr.charAt(0).toUpperCase() + tr.slice(1)) : tr;
      }).join("");
      clipboard.writeText(out);
      return { handled: true, badge: "Транслит · 0 ₽", text: `\`${out}\`\n_(скопировано в буфер)_` };
    }
    const b64EncM = raw.match(/^(?:(?:закодируй|переведи)\s+в\s+base64|base64)[:\s]+(.+)$/i);
    if (b64EncM) {
      const out = Buffer.from(b64EncM[1].trim(), "utf8").toString("base64");
      clipboard.writeText(out);
      return { handled: true, badge: "Base64 · 0 ₽", text: `\`${out}\`\n_(скопировано в буфер)_` };
    }
    const b64DecM = raw.match(/^(?:расшифруй|декодируй|раскодируй)\s+base64[:\s]+([A-Za-z0-9+/=\s]+)$/i);
    if (b64DecM) {
      try {
        const out = Buffer.from(b64DecM[1].trim(), "base64").toString("utf8");
        clipboard.writeText(out);
        return { handled: true, badge: "Base64 · 0 ₽", text: `Результат (скопирован в буфер):\n\`${out}\`` };
      } catch (_) {}
    }
    const countTxtM = raw.match(/^(?:сколько\s+(?:символов|букв|слов)\s+в|посчитай\s+(?:символы|слова))[:\s]+(.+)$/i);
    if (countTxtM) {
      const txt = countTxtM[1].trim();
      const words = txt ? txt.split(/\s+/).length : 0;
      return {
        handled: true,
        badge: "Статистика текста · 0 ₽",
        text: `- Символов: **${txt.length}** (без пробелов: **${txt.replace(/\s/g, "").length}**)\n- Слов: **${words}**`
      };
    }

    // 5e. Бесплатная проверка орфографии (Яндекс.Спеллер · 0 ₽)
    const spellM = raw.match(/^(?:проверь\s+орфографию|исправь\s+ошибки|орфография)(?:[:\s]+(.+))?$/i);
    if (spellM) {
      const src = (spellM[1] || "").trim() || (clipboard.readText() || "").trim();
      if (src && src.length <= 2000) {
        try {
          const r = await fetch(`https://speller.yandex.net/services/spellservice.json/checkText?text=${encodeURIComponent(src)}`, {
            signal: AbortSignal.timeout(5000)
          });
          if (r.ok) {
            const errs = await r.json();
            if (Array.isArray(errs)) {
              if (!errs.length) {
                return { handled: true, badge: "Орфография · 0 ₽", text: "✅ Ошибок не найдено!" };
              }
              let fixed = src;
              for (const e of errs.slice().sort((a, b) => b.pos - a.pos)) {
                if (e.s && e.s[0]) fixed = fixed.slice(0, e.pos) + e.s[0] + fixed.slice(e.pos + e.len);
              }
              clipboard.writeText(fixed);
              return {
                handled: true,
                badge: "Орфография · 0 ₽",
                text: `Исправлено **${errs.length}** (скопировано в буфер):\n${fixed}`
              };
            }
          }
        } catch (_) {}
      }
    }

    // 5f. Бесплатный быстрый перевод (Google Translate · 0 ₽)
    const langMap = {
      "английский": "en", "английском": "en", "англ": "en", "en": "en", "english": "en",
      "русский": "ru", "русском": "ru", "рус": "ru", "ru": "ru",
      "немецкий": "de", "немецком": "de", "de": "de",
      "испанский": "es", "испанском": "es", "es": "es",
      "французский": "fr", "французском": "fr", "fr": "fr",
      "китайский": "zh-CN", "китайском": "zh-CN", "zh": "zh-CN",
      "японский": "ja", "японском": "ja", "ja": "ja",
      "корейский": "ko", "корейском": "ko", "ko": "ko",
      "турецкий": "tr", "турецком": "tr", "tr": "tr",
      "итальянский": "it", "итальянском": "it", "it": "it",
      "польский": "pl", "польском": "pl", "pl": "pl"
    };
    const trM = raw.match(/^(?:переведи|перевести)\s+(.+?)\s+на\s+([а-яёa-z-]+)\s*$/i)
      || raw.match(/^(?:переведи|перевести)\s+на\s+([а-яёa-z-]+)[:\s]+(.+)$/i);
    if (trM) {
      const isLangFirst = /^перевед[иь]\s+на\s+/i.test(raw);
      const targetKey = (isLangFirst ? trM[1] : trM[2]).trim().toLowerCase();
      const srcTxt = (isLangFirst ? trM[2] : trM[1]).trim().replace(/^[«"']|[»"']$/g, "");
      const tl = langMap[targetKey];
      if (tl && srcTxt && srcTxt.length <= 240) {
        try {
          const u = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(srcTxt)}`;
          const r = await fetch(u, { signal: AbortSignal.timeout(5000) });
          if (r.ok) {
            const j = await r.json();
            const translated = Array.isArray(j && j[0]) ? j[0].map((seg) => (seg && seg[0]) || "").join("") : "";
            if (translated) {
              clipboard.writeText(translated);
              return {
                handled: true,
                badge: `Перевод (${tl.toUpperCase()}) · 0 ₽`,
                text: `🌐 **${translated}**\n_(скопировано в буфер)_`
              };
            }
          }
        } catch (_) {}
      }
    }

    // ==================== 6. КОНВЕРТЕР ЕДИНИЦ И СИСТЕМ СЧИСЛЕНИЯ (0 ₽) ====================
    const unitRe = "км\\/ч|м\\/с|узл(?:ов|а|ы)?|мбит\\/с|мб\\/с|квт|л\\.?с\\.?|мм\\s*рт\\s*ст|атм|бар|psi|мм|см|дюйм(?:ов|а)?|м2|м²|соток|сотки|га|км|мил[ьия]|м|фут(?:ов|а)?|ярд(?:ов|а)?|мг|кг|г|т|унц(?:ий|ия|ии)?|фунт(?:ов|а)?|мл|л|галлон(?:ов|а)?|бит|байт(?:ов|а)?|кб|мб|гб|тб|сек|мин|час(?:ов|а)?|дн(?:ей|я)?|нед(?:ель|ели)?|c|°c|f|°f|k";
    const convM = low.match(new RegExp(`^(?:переведи\\s+|конвертируй\\s+|сколько\\s+будет\\s+)?(-?\\d+(?:[.,]\\d+)?)\\s*(${unitRe})\\s+(?:в|->|=)\\s+(${unitRe})$`));
    if (convM) {
      const v = Number(convM[1].replace(",", "."));
      const normU = (u) => u.replace("°", "").replace(/\s+/g, " ").replace(/^л\.?с\.?$/, "лс").replace(/^м²$/, "м2").replace(/^соток|сотки$/, "сотка").replace(/^узл.*$/, "узел").replace(/^дюйм.*$/, "дюйм").replace(/^фут.*$/, "фут").replace(/^ярд.*$/, "ярд").replace(/^мил.*$/, "миля").replace(/^унц.*$/, "унция").replace(/^фунт.*$/, "фунт").replace(/^галлон.*$/, "галлон").replace(/^байт.*$/, "байт").replace(/^час.*$/, "час").replace(/^дн.*$/, "дн").replace(/^нед.*$/, "нед");
      const u1 = normU(convM[2]);
      const u2 = normU(convM[3]);
      let resVal = null;
      const groups = [
        { "мм": 0.001, "см": 0.01, "м": 1, "км": 1000, "дюйм": 0.0254, "фут": 0.3048, "ярд": 0.9144, "миля": 1609.344 },
        { "мг": 0.001, "г": 1, "кг": 1000, "т": 1_000_000, "унция": 28.3495, "фунт": 453.59237 },
        { "мл": 0.001, "л": 1, "галлон": 3.78541178 },
        { "м2": 1, "сотка": 100, "га": 10000 },
        { "м/с": 1, "км/ч": 1 / 3.6, "узел": 0.514444 },
        { "бит": 1 / 8, "байт": 1, "кб": 1024, "мб": 1024 ** 2, "гб": 1024 ** 3, "тб": 1024 ** 4 },
        { "мбит/с": 1, "мб/с": 8 },
        { "квт": 1, "лс": 0.73549875 },
        { "бар": 1, "атм": 1.01325, "psi": 0.0689476, "мм рт ст": 0.00133322 },
        { "сек": 1, "мин": 60, "час": 3600, "дн": 86400, "нед": 604800 }
      ];
      if (u1 === "c" && u2 === "f") resVal = (v * 9) / 5 + 32;
      else if (u1 === "f" && u2 === "c") resVal = ((v - 32) * 5) / 9;
      else if (u1 === "c" && u2 === "k") resVal = v + 273.15;
      else if (u1 === "k" && u2 === "c") resVal = v - 273.15;
      else if (u1 === "f" && u2 === "k") resVal = ((v - 32) * 5) / 9 + 273.15;
      else if (u1 === "k" && u2 === "f") resVal = ((v - 273.15) * 9) / 5 + 32;
      else {
        for (const g of groups) {
          if (g[u1] && g[u2]) { resVal = (v * g[u1]) / g[u2]; break; }
        }
      }
      if (resVal !== null && Number.isFinite(resVal)) {
        const fmt = resVal.toLocaleString("ru-RU", { maximumFractionDigits: 4 });
        return { handled: true, badge: "Конвертер · 0 ₽", text: `**${convM[1]} ${convM[2]}** = **${fmt} ${convM[3]}**` };
      }
    }

    const baseM = low.match(/^(?:переведи\s+|конвертируй\s+)?(0b[01]+|0x[0-9a-f]+|\d+)\s+(?:в|->)\s+(двоичную|bin|восьмеричную|oct|hex|шестнадцатеричную|десятичную|dec)$/);
    if (baseM) {
      const src = baseM[1];
      const num = src.startsWith("0x") ? parseInt(src, 16) : (src.startsWith("0b") ? parseInt(src.slice(2), 2) : parseInt(src, 10));
      if (Number.isSafeInteger(num)) {
        const target = baseM[2];
        const out = (target === "двоичную" || target === "bin")
          ? `0b${num.toString(2)}`
          : ((target === "восьмеричную" || target === "oct")
            ? `0o${num.toString(8)}`
            : ((target === "hex" || target === "шестнадцатеричную") ? `0x${num.toString(16).toUpperCase()}` : String(num)));
        return { handled: true, badge: "Системы счисления · 0 ₽", text: `\`${src}\` → \`${out}\`` };
      }
    }

    // ==================== 7. БУФЕР ОБМЕНА И РАНДОМ (0 ₽) ====================
    if (/^(?:посчитай\s+(?:символы|буквы|слова)\s+в\s+буфере|сколько\s+(?:символов|букв|слов)\s+в\s+буфере|длина\s+буфера|статистика\s+буфера)$/.test(low)) {
      const txt = clipboard.readText() || "";
      const words = txt.trim() ? txt.trim().split(/\s+/).length : 0;
      const lines = txt ? txt.split(/\r?\n/).length : 0;
      return {
        handled: true,
        badge: "Буфер обмена · 0 ₽",
        text: `**В буфере обмена:**\n- Символов: **${txt.length}** (без пробелов: **${txt.replace(/\s/g, "").length}**)\n- Слов: **${words}**\n- Строк: **${lines}**`
      };
    }
    if (/^(?:убери|удали)\s+дубликаты(?:\s+в\s+буфере)?$/.test(low)) {
      const txt = clipboard.readText() || "";
      if (txt) {
        const lines = txt.split(/\r?\n/);
        const uniq = Array.from(new Set(lines));
        clipboard.writeText(uniq.join("\n"));
        return { handled: true, badge: "Буфер обмена · 0 ₽", text: `✅ Убрано дубликатов: **${lines.length - uniq.length}** (осталось **${uniq.length}** строк, скопировано в буфер).` };
      }
    }
    if (/^(?:отсортируй|сортируй)\s+строки(?:\s+в\s+буфере)?$/.test(low)) {
      const txt = clipboard.readText() || "";
      if (txt) {
        const lines = txt.split(/\r?\n/).sort((a, b) => a.localeCompare(b, "ru"));
        clipboard.writeText(lines.join("\n"));
        return { handled: true, badge: "Буфер обмена · 0 ₽", text: `✅ Отсортировано **${lines.length}** строк по алфавиту и скопировано в буфер.` };
      }
    }
    if (/^(?:очисти|очистить|сотри|удали)\s+буфер(?:\s+обмена)?$/.test(low)) {
      clipboard.clear();
      return { handled: true, badge: "Буфер обмена · 0 ₽", text: "Буфер обмена очищен." };
    }

    if (/^(?:(?:подбрось|подкинь|брось|кинь)\s+монет[ук]у?|ор[её]л\s+или\s+решка|монетка)$/.test(low)) {
      const side = crypto.randomInt(0, 2) === 0 ? "💰 **Орёл!**" : "💰 **Решка!**";
      return { handled: true, badge: "Рандом · 0 ₽", text: side };
    }
    const diceM = low.match(/^(?:(?:брось|кинь|подбрось)\s+)?(?:кубик|кость|(\d{1,2})?d(\d{1,4}))$/);
    if (diceM) {
      const count = Math.max(1, Math.min(20, Number(diceM[1] || 1)));
      const sides = Math.max(2, Math.min(1000, Number(diceM[2] || 6)));
      const rolls = Array.from({ length: count }, () => crypto.randomInt(1, sides + 1));
      const sum = rolls.reduce((a, b) => a + b, 0);
      return {
        handled: true,
        badge: "Рандом · 0 ₽",
        text: count === 1
          ? `🎲 Выпало (d${sides}): **${rolls[0]}**`
          : `🎲 Бросок ${count}d${sides}: **${rolls.join(" + ")}** = **${sum}**`
      };
    }
    const rndM = low.match(/^(?:случайное\s+число|рандомное\s+число|выбери\s+число|рандом|random|число)(?:\s+от)?\s+(\d+)\s+(?:до|-|\.\.|\s)\s*(\d+)$/);
    if (rndM) {
      const a = Number(rndM[1]), b = Number(rndM[2]);
      const min = Math.min(a, b), max = Math.max(a, b);
      if (max - min <= 1e9) {
        return { handled: true, badge: "Рандом · 0 ₽", text: `🎲 Случайное число (${min}..${max}): **${crypto.randomInt(min, max + 1)}**` };
      }
    }
    const pickM = raw.match(/^(?:выбери(?:\s+из)?|что\s+выбрать|рандом\s+из)[:\s]+(.+)$/i);
    if (pickM) {
      const opts = pickM[1].split(/\s*(?:,|;|\s+или\s+)\s*/i).map((s) => s.trim()).filter(Boolean);
      if (opts.length >= 2) {
        const winner = opts[crypto.randomInt(0, opts.length)];
        return { handled: true, badge: "Рандом · 0 ₽", text: `🎯 Я выбираю: **${winner}**` };
      }
    }

    // ==================== 8. СЕТЬ, ПИНГ САЙТОВ И IP (0 ₽) ====================
    const pingSiteM = low.match(/^(?:проверь\s+сайт|пинг|ping|доступен\s+ли)\s+([a-z0-9.-]+\.[a-z]{2,10})$/);
    if (pingSiteM) {
      const host = pingSiteM[1];
      const t0 = Date.now();
      try {
        const r = await fetch(`https://${host}`, { method: "HEAD", signal: AbortSignal.timeout(5000) });
        return {
          handled: true,
          badge: "Проверка сайта · 0 ₽",
          text: `🌐 **${host}**: ✅ доступен (HTTP ${r.status}, **${Date.now() - t0} мс**)`
        };
      } catch (e) {
        return {
          handled: true,
          badge: "Проверка сайта · 0 ₽",
          text: `🌐 **${host}**: ❌ недоступен (${(e && e.name === "TimeoutError") ? "таймаут" : "ошибка соединения"})`
        };
      }
    }
    if (/^(?:проверь\s+интернет|проверка\s+(?:интернета|сети|связи)|проверить\s+интернет|пинг|ping|есть\s+(?:ли\s+)?интернет|интернет\s+работает|работает\s+(?:ли\s+)?интернет)$/.test(low)) {
      const probe = async (name, url) => {
        const t0 = Date.now();
        try {
          await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(4500) });
          return `- **${name}:** ✅ онлайн (**${Date.now() - t0} мс**)`;
        } catch (_) {
          return `- **${name}:** ❌ недоступен`;
        }
      };
      const [ya, cf, rt] = await Promise.all([
        probe("Яндекс (ya.ru)", "https://ya.ru"),
        probe("Cloudflare (1.1.1.1)", "https://1.1.1.1"),
        probe("RouterAI", "https://routerai.ru")
      ]);
      return { handled: true, badge: "Проверка сети · 0 ₽", text: `**Состояние интернета:**\n${ya}\n${cf}\n${rt}` };
    }
    if (/^(?:мой\s+внешний\s+(?:ip|айпи)|внешний\s+(?:ip|айпи)|публичный\s+(?:ip|айпи)|белый\s+(?:ip|айпи))$/.test(low)) {
      try {
        const r = await fetch("https://api.ipify.org?format=json", { signal: AbortSignal.timeout(5000) });
        const j = await r.json();
        if (j && j.ip) {
          clipboard.writeText(j.ip);
          return { handled: true, badge: "Сеть · 0 ₽", text: `Ваш внешний IP: \`${j.ip}\` (скопирован в буфер).` };
        }
      } catch (_) {}
    }

    // ==================== 9. ВАЛЮТЫ ЦБ РФ И КРИПТО (0 ₽) ====================
    const cryptoMap = {
      "биткоин": "BTC", "биткоина": "BTC", "битка": "BTC", "биток": "BTC", "btc": "BTC", "bitcoin": "BTC",
      "эфир": "ETH", "эфира": "ETH", "эфириум": "ETH", "eth": "ETH", "ethereum": "ETH",
      "тон": "TON", "тона": "TON", "ton": "TON", "toncoin": "TON",
      "солана": "SOL", "соланы": "SOL", "sol": "SOL", "solana": "SOL",
      "usdt": "USDT", "bnb": "BNB", "doge": "DOGE", "xrp": "XRP"
    };
    const cryptoRe = Object.keys(cryptoMap).join("|");
    const cryptoConvM = low.match(new RegExp(`^(?:переведи\\s+|сколько\\s+(?:будет\\s+|стоит\\s+)?)?(\\d+(?:[.,]\\d+)?)\\s*(${cryptoRe})(?:\\s+(?:в|->)\\s*(\\$|доллар(?:ах|ов|ы)?|usd|₽|рубл(?:ях|ей|и)?|руб|rub))?$`));
    if (cryptoConvM) {
      const amt = Number(cryptoConvM[1].replace(",", "."));
      const sym = cryptoMap[cryptoConvM[2]];
      const targetStr = cryptoConvM[3] || "usd";
      const wantRub = /₽|руб|rub/.test(targetStr);
      if (Number.isFinite(amt) && sym) {
        try {
          const [info, rates] = await Promise.all([fetchCryptoUsd(sym), wantRub ? fetchCbrRates() : Promise.resolve(null)]);
          if (info && info.price) {
            const usdVal = amt * info.price;
            if (wantRub && rates && rates.USD) {
              const rubVal = usdVal * Number(rates.USD.Value);
              return {
                handled: true,
                badge: "Крипто · 0 ₽",
                text: `💰 **${cryptoConvM[1]} ${sym}** ≈ **${rubVal.toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₽** ($${usdVal.toLocaleString("ru-RU", { maximumFractionDigits: 2 })})`
              };
            }
            return {
              handled: true,
              badge: "Крипто · 0 ₽",
              text: `💰 **${cryptoConvM[1]} ${sym}** ≈ **$${usdVal.toLocaleString("ru-RU", { maximumFractionDigits: 2 })}**`
            };
          }
        } catch (_) {}
      }
    }
    const cryptoRateM = low.match(new RegExp(`^(?:курс|цена|сколько\\s+стоит|поч[её]м)\\s+(${cryptoRe})$`));
    if (cryptoRateM) {
      const sym = cryptoMap[cryptoRateM[1]];
      try {
        const [info, rates] = await Promise.all([fetchCryptoUsd(sym), fetchCbrRates()]);
        if (info && info.price) {
          const ch = info.changePct !== null ? ` (${info.changePct >= 0 ? "+" : ""}${info.changePct.toFixed(2)}% за 24ч)` : "";
          const rubStr = rates && rates.USD ? ` · ≈ **${(info.price * Number(rates.USD.Value)).toLocaleString("ru-RU", { maximumFractionDigits: 0 })} ₽**` : "";
          return {
            handled: true,
            badge: "Крипто Binance · 0 ₽",
            text: `💰 **${sym}:** **$${info.price.toLocaleString("ru-RU", { maximumFractionDigits: 2 })}**${ch}${rubStr}`
          };
        }
      } catch (_) {}
    }

    const curTok = "\\$|доллар(?:ов|ах|а|ы)?|бакс(?:ов|ах|а|ы)?|usd|€|евро|eur|юан(?:ей|ях|я|ь|и)?|cny|₽|рубл(?:ей|ях|я|ь|и)?|руб|rub|фунт(?:ов|ах|а|ы)?|gbp|лир(?:а|ы|ах)?|try|тенге|kzt|грив(?:ен|ны|на|нах)|uah|бел\\.?\\s*руб(?:лей|ля)?|byn|иен(?:а|ы)?|jpy|дирхам(?:ов|а)?|aed|франк(?:ов|а)?|chf";
    const normCur = (s) => {
      if (/\$|доллар|бакс|usd/.test(s)) return "USD";
      if (/€|евро|eur/.test(s)) return "EUR";
      if (/юан|cny/.test(s)) return "CNY";
      if (/фунт|gbp/.test(s)) return "GBP";
      if (/лир|try/.test(s)) return "TRY";
      if (/тенге|kzt/.test(s)) return "KZT";
      if (/грив|uah/.test(s)) return "UAH";
      if (/бел|byn/.test(s)) return "BYN";
      if (/иен|jpy/.test(s)) return "JPY";
      if (/дирхам|aed/.test(s)) return "AED";
      if (/франк|chf/.test(s)) return "CHF";
      return "RUB";
    };
    const fxConvM = low.match(new RegExp(`^(?:переведи\\s+|сколько\\s+(?:будет\\s+|стоит\\s+)?)?(\\d+(?:[.,]\\d+)?)\\s*(${curTok})(?:\\s+(?:в|->)\\s*(${curTok}))?$`));
    if (fxConvM) {
      const amt = Number(fxConvM[1].replace(",", "."));
      const c1 = normCur(fxConvM[2]);
      const c2 = fxConvM[3] ? normCur(fxConvM[3]) : (c1 === "RUB" ? "USD" : "RUB");
      if (Number.isFinite(amt) && c1 !== c2) {
        try {
          const v = await fetchCbrRates();
          if (v) {
            const toRub = (code) => code === "RUB" ? 1 : (v[code] ? Number(v[code].Value) / Number(v[code].Nominal || 1) : null);
            const r1 = toRub(c1), r2 = toRub(c2);
            if (r1 && r2) {
              const res = (amt * r1) / r2;
              const fmt = res.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
              return { handled: true, badge: "Конвертер ЦБ РФ · 0 ₽", text: `💱 **${fxConvM[1]} ${c1}** ≈ **${fmt} ${c2}** *(по курсу ЦБ РФ)*` };
            }
          }
        } catch (_) {}
      }
    }
    if (/^(?:курс\s+(?:доллара|бакса|usd|евро|eur|юаня|cny|фунта|лиры|тенге|валют)|курсы(?:\s+валют)?|поч[её]м\s+(?:сейчас\s+)?(?:доллар|бакс|евро|юань)|сколько\s+стоит\s+(?:доллар|бакс|евро|юань))$/.test(low)) {
      try {
        const v = await fetchCbrRates();
        if (v && v.USD && v.EUR) {
          const fmt = (c) => `${(Number(c.Value) / Number(c.Nominal || 1)).toFixed(2)} ₽`;
          return {
            handled: true,
            badge: "Курсы ЦБ РФ · 0 ₽",
            text: `**Официальные курсы ЦБ РФ:**\n- 💵 **USD (Доллар):** ${fmt(v.USD)}\n- 💶 **EUR (Евро):** ${fmt(v.EUR)}${v.CNY ? `\n- 💴 **CNY (Юань):** ${fmt(v.CNY)}` : ""}${v.GBP ? `\n- 💷 **GBP (Фунт):** ${fmt(v.GBP)}` : ""}${v.TRY ? `\n- 🇹🇷 **TRY (Лира):** ${fmt(v.TRY)}` : ""}`
          };
        }
      } catch (_) {}
    }

    // ==================== 10. ПОГОДА И ПРОГНОЗ (0 ₽, с кэшем и авто-городом) ====================
    const wSimple = /^(?:какая\s+|ч[её]\s+по\s+|прогноз\s+)?погод[аеу](?:\s+(?:сейчас|сегодня|завтра|на\s+3\s+дня|на\s+неделю))?$/.test(low);
    const wCityM = low.match(/^(?:(?:какая\s+|ч[её]\s+по\s+|прогноз\s+)?погод[аеу]|сколько\s+градусов|температура)(?:\s+(?:сейчас|сегодня|завтра|на\s+3\s+дня|на\s+неделю))?(?:\s+в)?\s+([а-яёa-z0-9\s-]{2,38}?)(?:\s+(сейчас|сегодня|завтра|на\s+3\s+дня|на\s+неделю))?$/i);
    if (wSimple || wCityM) {
      const wantForecast = /завтра|на\s+3\s+дня|на\s+неделю/i.test(low);
      const forecastDays = /на\s+неделю/i.test(low) ? 5 : (wantForecast ? 3 : 1);
      let rawCity = wCityM ? wCityM[1].trim() : lastWeatherCity;
      if (!rawCity) {
        try {
          const ipRes = await fetch("http://ip-api.com/json/?fields=city&lang=ru", { signal: AbortSignal.timeout(3500) });
          if (ipRes.ok) {
            const ipJ = await ipRes.json().catch(() => null);
            if (ipJ && ipJ.city) rawCity = ipJ.city;
          }
        } catch (_) {}
      }
      if (rawCity) {
        const cityAliases = {
          "москве": "Москва", "мск": "Москва",
          "питере": "Санкт-Петербург", "питер": "Санкт-Петербург", "спб": "Санкт-Петербург", "санкт-петербурге": "Санкт-Петербург",
          "екатеринбурге": "Екатеринбург", "екб": "Екатеринбург",
          "новосибирске": "Новосибирск", "нск": "Новосибирск",
          "казани": "Казань", "тюмени": "Тюмень", "перми": "Пермь", "уфе": "Уфа",
          "самаре": "Самара", "краснодаре": "Краснодар", "сочи": "Сочи",
          "нижнем новгороде": "Нижний Новгород", "нн": "Нижний Новгород",
          "ростове": "Ростов-на-Дону", "ростове-на-дону": "Ростов-на-Дону",
          "челябинске": "Челябинск", "омске": "Омск", "воронеже": "Воронеж",
          "волгограде": "Волгоград", "красноярске": "Красноярск", "владивостоке": "Владивосток",
          "калининграде": "Калининград", "минске": "Минск", "алматы": "Алматы", "астане": "Астана"
        };
        const wmoRu = (code) => {
          if (code === 0) return "Ясно ☀️";
          if (code === 1) return "Преимущественно ясно 🌤";
          if (code === 2) return "Переменная облачность ⛅";
          if (code === 3) return "Пасмурно ☁️";
          if (code === 45 || code === 48) return "Туман 🌫";
          if (code >= 51 && code <= 57) return "Морось 🌦";
          if (code >= 61 && code <= 67) return "Дождь 🌧";
          if (code >= 71 && code <= 77) return "Снег ❄️";
          if (code >= 80 && code <= 82) return "Ливень 🌧";
          if (code >= 85 || code === 86) return "Снегопад ❄️";
          if (code >= 95) return "Гроза ⛈";
          return "Облачно";
        };
        const windDirRu = (deg) => ["С", "СВ", "В", "ЮВ", "Ю", "ЮЗ", "З", "СЗ"][Math.round((((Number(deg) || 0) % 360) / 45)) % 8];

        const cacheKey = `${rawCity.toLowerCase()}|${forecastDays}`;
        const cached = weatherCache.get(cacheKey);
        if (cached && Date.now() - cached.at < 10 * 60 * 1000) {
          return cached.res;
        }

        try {
          const candidates = [cityAliases[rawCity.toLowerCase()] || rawCity];
          if (!cityAliases[rawCity.toLowerCase()] && /[еиуя]$/i.test(rawCity) && rawCity.length >= 4) {
            candidates.push(rawCity.slice(0, -1));
            if (/е$/i.test(rawCity)) candidates.push(rawCity.slice(0, -1) + "а");
          }
          let loc = null;
          for (const qCity of candidates) {
            const gRes = await fetch(
              `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(qCity)}&count=1&language=ru&format=json`,
              { signal: AbortSignal.timeout(4500) }
            );
            if (gRes.ok) {
              const gJson = await gRes.json().catch(() => null);
              if (gJson && Array.isArray(gJson.results) && gJson.results[0]) {
                loc = gJson.results[0];
                break;
              }
            }
          }
          if (loc && typeof loc.latitude === "number" && typeof loc.longitude === "number") {
            const fUrl =
              `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}` +
              `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m` +
              `&daily=weather_code,temperature_2m_min,temperature_2m_max&wind_speed_unit=ms&timezone=auto&forecast_days=${forecastDays}`;
            const fRes = await fetch(fUrl, { signal: AbortSignal.timeout(4500) });
            if (fRes.ok) {
              const fJson = await fRes.json().catch(() => null);
              const cur = fJson && fJson.current;
              if (cur && typeof cur.temperature_2m === "number") {
                lastWeatherCity = loc.name || rawCity;
                const t = Math.round(cur.temperature_2m);
                const fl = Math.round(cur.apparent_temperature);
                const hum = Math.round(cur.relative_humidity_2m || 0);
                const wind = Number(cur.wind_speed_10m || 0).toFixed(1);
                const wdir = windDirRu(cur.wind_direction_10m);
                let extra = "";
                if (forecastDays > 1 && fJson.daily && Array.isArray(fJson.daily.time)) {
                  const lines = fJson.daily.time.map((dtStr, i) => {
                    const d = new Date(dtStr + "T12:00:00");
                    const dLbl = i === 0 ? "Сегодня" : (i === 1 ? "Завтра" : d.toLocaleDateString("ru-RU", { weekday: "short", day: "numeric", month: "short" }));
                    const mn = Math.round(fJson.daily.temperature_2m_min[i]);
                    const mx = Math.round(fJson.daily.temperature_2m_max[i]);
                    const wc = wmoRu(fJson.daily.weather_code[i]);
                    return `- **${dLbl}:** ${mn > 0 ? "+" + mn : mn}…${mx > 0 ? "+" + mx : mx}°C, ${wc}`;
                  });
                  extra = `\n\n**Прогноз:**\n${lines.join("\n")}`;
                } else if (fJson.daily && Array.isArray(fJson.daily.temperature_2m_min)) {
                  const minT = Math.round(fJson.daily.temperature_2m_min[0]);
                  const maxT = Math.round(fJson.daily.temperature_2m_max[0]);
                  extra = `\n- 📅 Сегодня: от **${minT}°C** до **${maxT}°C**`;
                }
                const outRes = {
                  handled: true,
                  badge: "Погода · 0 ₽",
                  text:
                    `**Погода — ${lastWeatherCity}:**\n` +
                    `- 🌡 Сейчас: **${t > 0 ? "+" + t : t}°C** (ощущается как **${fl > 0 ? "+" + fl : fl}°C**)\n` +
                    `- ☁️ Состояние: ${wmoRu(cur.weather_code)}\n` +
                    `- 💨 Ветер: **${wind} м/с** (${wdir}) · 💧 Влажность: **${hum}%**${extra}`
                };
                weatherCache.set(cacheKey, { res: outRes, at: Date.now() });
                return outRes;
              }
            }
          }
        } catch (_) {}
      }
    }

    // ==================== 11. БЫСТРЫЕ ФАКТЫ ИЗ ВИКИПЕДИИ (0 ₽) ====================
    const wikiM = low.match(/^(?:кто\s+так(?:ой|ая|ие)|что\s+такое|вики(?:педия)?)\s+([а-яёa-z0-9\s-]{2,48})$/);
    if (wikiM) {
      const term = wikiM[1].trim();
      const words = term.split(/\s+/);
      if (words.length <= 5 && !/\b(?:лучше|сравн|почему|как|для\s+чего|разница|пример)\b/.test(term)) {
        try {
          const searchR = await fetch(
            `https://ru.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(term)}&limit=1&format=json`,
            { headers: { "User-Agent": "VektorAI/3.1" }, signal: AbortSignal.timeout(4000) }
          );
          if (searchR.ok) {
            const sj = await searchR.json().catch(() => null);
            const title = Array.isArray(sj) && Array.isArray(sj[1]) ? sj[1][0] : "";
            if (title) {
              const sumR = await fetch(
                `https://ru.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`,
                { headers: { "User-Agent": "VektorAI/3.1" }, signal: AbortSignal.timeout(4000) }
              );
              if (sumR.ok) {
                const sumJ = await sumR.json().catch(() => null);
                if (sumJ && sumJ.type === "standard" && sumJ.extract && sumJ.extract.length >= 40) {
                  const link = sumJ.content_urls && sumJ.content_urls.desktop && sumJ.content_urls.desktop.page;
                  const shortExtract = sumJ.extract.length > 520 ? sumJ.extract.slice(0, 517).trim() + "..." : sumJ.extract;
                  return {
                    handled: true,
                    badge: "Википедия · 0 ₽",
                    text: `**${sumJ.title}**\n\n${shortExtract}${link ? `\n\n[Открыть в Википедии](${link})` : ""}`
                  };
                }
              }
            }
          }
        } catch (_) {}
      }
    }

    // ==================== 12. ПАРОЛИ И ТАЙМЕРЫ (работают всегда, 0 ₽) ====================
    const pwdM = low.match(/^(?:(?:сгенерируй|сгенери|придумай|создай|сделай|дай|выдай|новый)\s+)?(?:мне\s+)?(?:над[её]жный\s+|случайный\s+|рандомный\s+|сложный\s+|сильный\s+|безопасный\s+)?пароль(?:\s+(?:из\s+|на\s+|длиной\s+)?(\d{1,2})\s*(?:символ(?:ов|а)?|знак(?:ов|а)?)?)?$/);
    if (pwdM) {
      const len = Math.max(8, Math.min(64, Number(pwdM[1] || 16)));
      const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*_-+=";
      const bytes = crypto.randomBytes(len);
      let pwd = "";
      for (let i = 0; i < len; i++) pwd += chars[bytes[i] % chars.length];
      clipboard.writeText(pwd);
      return {
        handled: true,
        badge: "Генератор паролей · 0 ₽",
        text: `Сгенерирован надёжный пароль (${len} симв.) и **скопирован в буфер обмена**:\n\`${pwd}\``
      };
    }

    // Активные таймеры / напоминания и отмена (унифицированы с постоянным движком automations.js!)
    const autoEng = typeof getAutomations === "function" ? getAutomations() : null;
    if (/^(?:активные\s+(?:таймеры|напоминания)|мои\s+(?:таймеры|напоминания)|список\s+(?:таймеров|напоминаний)|сколько\s+осталось\s+(?:до\s+)?таймера)$/.test(low)) {
      if (autoEng && typeof autoEng.listActiveReminders === "function") {
        const list = autoEng.listActiveReminders();
        if (!list.length) return { handled: true, badge: "Напоминания · 0 ₽", text: "Активных таймеров и напоминаний сейчас нет." };
        const lines = list.map((r, idx) => {
          const nextMs = r.nextRunMs;
          let whenStr = "";
          if (nextMs && Number.isFinite(nextMs)) {
            const remSec = Math.max(0, Math.round((nextMs - Date.now()) / 1000));
            const dtStr = new Date(nextMs).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
            if (remSec < 3600) {
              const mm = Math.floor(remSec / 60), ss = remSec % 60;
              whenStr = `в **${dtStr}** (через ${mm} мин ${ss} сек)`;
            } else {
              const dLabel = new Date(nextMs).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
              whenStr = `**${dLabel} в ${dtStr}**`;
            }
          }
          return `- **${idx + 1}.** ${r.message}${whenStr ? ` — ${whenStr}` : ""}`;
        });
        return { handled: true, badge: "Напоминания · 0 ₽", text: `**Активные таймеры и напоминания (${list.length}):**\n${lines.join("\n")}\n_(Управлять всеми правилами: Настройки → Автоматизации)_` };
      }
      if (!activeTimersFallback.length) return { handled: true, badge: "Таймер · 0 ₽", text: "Активных таймеров сейчас нет." };
      const lines = activeTimersFallback.map((t) => {
        const remSec = Math.max(0, Math.round((t.fireAt - Date.now()) / 1000));
        const mm = Math.floor(remSec / 60), ss = remSec % 60;
        return `- **#${t.id}** — ${t.label} (осталось **${mm} мин ${ss} сек**)`;
      });
      return { handled: true, badge: "Таймер · 0 ₽", text: `**Активные таймеры:**\n${lines.join("\n")}` };
    }
    if (/^(?:отмени|удали|останови|сбрось)\s+(?:все\s+)?(?:таймер(?:ы)?|напоминани[ея])$/.test(low)) {
      if (autoEng && typeof autoEng.cancelAllActiveReminders === "function") {
        const cnt = autoEng.cancelAllActiveReminders();
        return { handled: true, badge: "Напоминания · 0 ₽", text: cnt ? `Отменено активных таймеров и напоминаний: **${cnt}**.` : "Активных таймеров и напоминаний не было." };
      }
      const cnt = activeTimersFallback.length;
      while (activeTimersFallback.length) {
        const t = activeTimersFallback.pop();
        clearTimeout(t.timerObj);
      }
      return { handled: true, badge: "Таймер · 0 ₽", text: cnt ? `Отменено таймеров: **${cnt}**.` : "Активных таймеров не было." };
    }

    // Сложные запросы про регулярное расписание, разбор папок, ИИ-сводки или составные задачи НЕ перехватываем — отдаём агенту
    const isComplexAutomationReq = /(?:кажд(?:ый|ое|ую|ые)|ежедневно|еженедельно|по\s+будням|по\s+выходным|по\s+понедельникам|по\s+вторникам|по\s+средам|по\s+четвергам|по\s+пятницам|сортир|разб(?:ирай|ор|ери)|загрузк|сводк|брифинг|автоматизац)/i.test(low) ||
      /(?:и\s+(?:после\s+этого|потом|затем)|а\s+потом)\s+(?:напиши|составь|создай|сделай|объясни|расскажи|найди|открой)/i.test(low);

    const scheduleOneShotReminder = (fireTs, label, note, durationDesc) => {
      const fireAt = new Date(fireTs);
      const fireTimeStr = fireAt.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: (fireTs - Date.now()) < 90000 ? "2-digit" : undefined });
      const isTomorrow = fireAt.getDate() !== new Date().getDate();
      const whenLabel = isTomorrow ? `завтра в **${fireTimeStr}**` : `в **${fireTimeStr}**`;
      if (autoEng && typeof autoEng.createRule === "function") {
        const created = autoEng.createRule({
          kind: "reminder",
          name: (note || label).slice(0, 64),
          enabled: true,
          triggerType: "once",
          runAtIso: fireAt.toISOString(),
          message: note || label,
          speak: false
        });
        if (created && created.ok) {
          return {
            handled: true,
            badge: "Напоминание · 0 ₽",
            text: `Напоминание установлено${durationDesc ? ` на **${durationDesc}**` : ""} (сработает ${whenLabel})${note ? `.\nТекст: **${note}**` : "."}\n_(Сохраняется после перезапуска · Отменить: «отмени таймеры»)_`
          };
        }
      }
      const tid = nextTimerId++;
      const ms = Math.max(1000, fireTs - Date.now());
      const timerObj = setTimeout(() => {
        const idx = activeTimersFallback.findIndex((x) => x.id === tid);
        if (idx >= 0) activeTimersFallback.splice(idx, 1);
        try {
          if (Notification && Notification.isSupported()) {
            new Notification({ title: "Vektor AI — Таймер", body: note || label }).show();
          }
          shell.beep();
        } catch (_) {}
      }, ms);
      activeTimersFallback.push({ id: tid, label: note || label, fireAt: fireTs, timerObj });
      return {
        handled: true,
        badge: "Таймер · 0 ₽",
        text: `Таймер #${tid} установлен${durationDesc ? ` на **${durationDesc}**` : ""} (сработает ${whenLabel})${note ? `.\nНапоминание: **${note}**` : "."}\n_(Отменить: «отмени таймеры»)_`
      };
    };

    if (!isComplexAutomationReq) {
      // A) Относительный таймер / напоминание: "напомни через 40 минут ...", "таймер на полчаса ...", "через 15 минут напомни ..."
      let tmrPrep = raw
        .replace(/(?<![а-яё])полчаса(?![а-яё])/gi, "30 минут")
        .replace(/(?<![а-яё])полтора\s+часа(?![а-яё])/gi, "90 минут")
        .replace(/(?<![а-яё])четверть\s+часа(?![а-яё])/gi, "15 минут")
        .replace(/(?<![а-яё])(таймер|засеки|через|напомни|напоминание)\s+(?:на\s+)?час(?![а-яё])/gi, "$1 1 час")
        .replace(/(?<![а-яё])(таймер|засеки|через|напомни|напоминание)\s+(?:на\s+)?минуту(?![а-яё])/gi, "$1 1 минуту");
      for (const [word, num] of Object.entries(RU_NUM_WORDS)) {
        tmrPrep = tmrPrep.replace(new RegExp(`(?<![а-яё])${word}(?![а-яё])`, "gi"), String(num));
      }
      let tmrM = tmrPrep.match(/^(?:(?:поставь|установи|включи|запусти|сделай|создай)\s+)?(?:таймер|напомни(?:\s+мне)?|напоминание|будильник|засеки)(?:\s+(?:на|через))?\s+(\d{1,4})\s*(с(?:ек(?:унд[уы]?)?)?|м(?:ин(?:ут[уы]?)?)?|ч(?:ас(?:а|ов)?)?)(?:[\s,.:—-]+(.+))?$/i);
      if (!tmrM) {
        tmrM = tmrPrep.match(/^через\s+(\d{1,4})\s*(с(?:ек(?:унд[уы]?)?)?|м(?:ин(?:ут[уы]?)?)?|ч(?:ас(?:а|ов)?)?)\s+(?:напомни(?:\s+мне)?|таймер|будильник)(?:[\s,.:—-]+(.+))?$/i);
      }
      if (tmrM) {
        const val = Number(tmrM[1]);
        const unit = tmrM[2].toLowerCase();
        const note = String(tmrM[3] || "").replace(/^(?:чтобы|о\s+том\s+чтобы|про|о|об)\s+/i, "").trim();
        const mult = unit.startsWith("ч") ? 3600000 : (unit.startsWith("м") ? 60000 : 1000);
        const ms = val * mult;
        if (ms >= 1000 && ms <= 24 * 3600000) {
          const unitLabel = unit.startsWith("ч") ? "ч." : (unit.startsWith("м") ? "мин." : "сек.");
          return scheduleOneShotReminder(Date.now() + ms, `Таймер на ${val} ${unitLabel}`, note, `${val} ${unitLabel}`);
        }
      }

      // B) Точное время сегодня или завтра: "напомни в 18:30 ...", "поставь напоминание на завтра в 9:00 ...", "напомни завтра в 9:00 ..."
      const clockM = raw.match(/^(?:(?:поставь|установи|создай|сделай)\s+)?(?:напомни(?:\s+мне)?|напоминание|будильник)\s+(?:на\s+)?(?:(сегодня|завтра)\s+)?в\s+(\d{1,2})[:.](\d{2})(?:[\s,.:—-]+(.+))?$/i);
      if (clockM) {
        const dayWord = String(clockM[1] || "").toLowerCase();
        const hh = Number(clockM[2]);
        const mm = Number(clockM[3]);
        const note = String(clockM[4] || "").replace(/^(?:чтобы|о\s+том\s+чтобы|про|о|об)\s+/i, "").trim();
        if (Number.isInteger(hh) && Number.isInteger(mm) && hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
          const now = new Date();
          const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
          if (dayWord === "завтра") {
            target.setDate(target.getDate() + 1);
          } else if (target.getTime() <= Date.now()) {
            target.setDate(target.getDate() + 1);
          }
          const hhmm = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
          return scheduleOneShotReminder(target.getTime(), `Напоминание на ${hhmm}`, note, "");
        }
      }
    }

    if (!pcAgentEnabled) return { handled: false };

    // ==================== 13. УПРАВЛЕНИЕ ЗВУКОМ, МЕДИА И ЯРКОСТЬЮ (0 ₽) ====================
    const volExactM = low.match(/^(?:поставь\s+|установи\s+|сделай\s+)?(?:громкость|звук)(?:\s+на)?\s+(\d{1,3})\s*%?$/);
    if (volExactM) {
      const pct = Math.max(0, Math.min(100, Number(volExactM[1])));
      setExactWindowsVolume(pct);
      return { handled: true, badge: "Звук Windows · 0 ₽", text: `🔊 Громкость установлена на **${pct}%**.` };
    }
    if (/^(?:громкость|звук)\s+(?:на\s+)?(?:максимум|макс|100)$/.test(low)) {
      setExactWindowsVolume(100);
      return { handled: true, badge: "Звук Windows · 0 ₽", text: "🔊 Громкость установлена на **100%**." };
    }
    if (/^(?:выключи\s+звук|отключи\s+звук|убери\s+звук|без\s+звука|заглуши\s+звук|мут|mute|включи\s+звук|верни\s+звук|анмут|unmute)$/.test(low)) {
      execFile("powershell.exe", ["-NoProfile", "-Command", "$w=New-Object -ComObject WScript.Shell; $w.SendKeys([char]173)"], { windowsHide: true }, () => {});
      return { handled: true, badge: "Звук Windows · 0 ₽", text: "🔇 Переключил состояние звука (Mute / Unmute)." };
    }
    if (/^(?:сделай\s+(?:по)?громче|погромче|прибавь\s+(?:звук|громкость)|громче|увеличь\s+громкость)$/.test(low)) {
      execFile("powershell.exe", ["-NoProfile", "-Command", "$w=New-Object -ComObject WScript.Shell; 1..5 | ForEach-Object { $w.SendKeys([char]175) }"], { windowsHide: true }, () => {});
      return { handled: true, badge: "Звук Windows · 0 ₽", text: "🔊 Громкость увеличена (+10%)." };
    }
    if (/^(?:сделай\s+(?:по)?тише|потише|убавь\s+(?:звук|громкость)|тише|уменьши\s+громкость)$/.test(low)) {
      execFile("powershell.exe", ["-NoProfile", "-Command", "$w=New-Object -ComObject WScript.Shell; 1..5 | ForEach-Object { $w.SendKeys([char]174) }"], { windowsHide: true }, () => {});
      return { handled: true, badge: "Звук Windows · 0 ₽", text: "🔉 Громкость уменьшена (−10%)." };
    }

    // Медиа-клавиши (пауза / следующий / предыдущий трек)
    if (/^(?:пауза|поставь\s+на\s+паузу|продолжи(?:ть)?\s+музыку|плей|play|pause|стоп\s+музыка)$/.test(low)) {
      execFile("powershell.exe", ["-NoProfile", "-Command", "$w=New-Object -ComObject WScript.Shell; $w.SendKeys([char]179)"], { windowsHide: true }, () => {});
      return { handled: true, badge: "Медиа · 0 ₽", text: "⏯ Play / Pause." };
    }
    if (/^(?:следующий\s+трек|следующая\s+песня|дальше\s+трек|next\s+track|переключи\s+трек)$/.test(low)) {
      execFile("powershell.exe", ["-NoProfile", "-Command", "$w=New-Object -ComObject WScript.Shell; $w.SendKeys([char]176)"], { windowsHide: true }, () => {});
      return { handled: true, badge: "Медиа · 0 ₽", text: "⏭ Следующий трек." };
    }
    if (/^(?:предыдущий\s+трек|предыдущая\s+песня|прошлый\s+трек|prev(?:ious)?\s+track)$/.test(low)) {
      execFile("powershell.exe", ["-NoProfile", "-Command", "$w=New-Object -ComObject WScript.Shell; $w.SendKeys([char]177)"], { windowsHide: true }, () => {});
      return { handled: true, badge: "Медиа · 0 ₽", text: "⏮ Предыдущий трек." };
    }

    // Яркость экрана (ноутбуки с WMI)
    const brightM = low.match(/^(?:поставь\s+|установи\s+|сделай\s+)?яркость(?:\s+экрана)?(?:\s+на)?\s+(\d{1,3})\s*%?$/);
    if (brightM) {
      const b = Math.max(5, Math.min(100, Number(brightM[1])));
      execFile("powershell.exe", ["-NoProfile", "-Command", `(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1, ${b})`], { windowsHide: true }, () => {});
      return { handled: true, badge: "Яркость · 0 ₽", text: `☀️ Яркость экрана установлена на **${b}%** _(работает на ноутбуках с поддержкой WMI)_.` };
    }

    // ==================== 14. ЗАПУСК ПРИЛОЖЕНИЙ, САЙТОВ И ПОИСК В МЕНЮ ПУСК (0 ₽) ====================
    const openVerb = "(?:открой|открыть|запусти|запустить|включи|включить|покажи|перейди\\s+в)";
    const openMap = [
      { re: new RegExp(`^${openVerb}\\s+(?:мой\\s+)?(?:рабочий\\s+стол|desktop|раб\\s*стол)$`), fn: () => shell.openPath(app.getPath("desktop")), lbl: "Открыт Рабочий стол." },
      { re: new RegExp(`^${openVerb}\\s+(?:папку\\s+)?(?:загрузки|downloads|скачанное|загруженные)$`), fn: () => shell.openPath(app.getPath("downloads")), lbl: "Открыта папка «Загрузки»." },
      { re: new RegExp(`^${openVerb}\\s+(?:папку\\s+)?(?:документы|documents|доки)$`), fn: () => shell.openPath(app.getPath("documents")), lbl: "Открыта папка «Документы»." },
      { re: new RegExp(`^${openVerb}\\s+(?:папку\\s+)?(?:изображения|картинки|фото|pictures)$`), fn: () => shell.openPath(app.getPath("pictures")), lbl: "Открыта папка «Изображения»." },
      { re: new RegExp(`^${openVerb}\\s+(?:блокнот|блокнотик|notepad)$`), fn: () => spawn("notepad.exe", [], { detached: true, stdio: "ignore" }).unref(), lbl: "Открыт Блокнот." },
      { re: new RegExp(`^${openVerb}\\s+(?:калькулятор|calc)$`), fn: () => spawn("calc.exe", [], { detached: true, stdio: "ignore" }).unref(), lbl: "Открыт Калькулятор." },
      { re: new RegExp(`^${openVerb}\\s+(?:проводник|explorer|мой\\s+пк|этот\\s+пк)$`), fn: () => spawn("explorer.exe", [], { detached: true, stdio: "ignore" }).unref(), lbl: "Открыт Проводник." },
      { re: new RegExp(`^${openVerb}\\s+(?:диспетчер\\s+задач|диспетчер|taskmgr|таск\\s*менеджер)$`), fn: () => spawn("taskmgr.exe", [], { detached: true, stdio: "ignore" }).unref(), lbl: "Открыт Диспетчер задач." },
      { re: new RegExp(`^${openVerb}\\s+(?:корзину|корзина|мусорку)$`), fn: () => spawn("explorer.exe", ["shell:RecycleBinFolder"], { detached: true, stdio: "ignore" }).unref(), lbl: "Открыта Корзина." },
      { re: new RegExp(`^${openVerb}\\s+(?:настройки|параметры)(?:\\s+(?:windows|виндовс|винды|системы))?$`), fn: () => shell.openExternal("ms-settings:"), lbl: "Открыты параметры Windows." },
      { re: new RegExp(`^${openVerb}\\s+(?:панель\\s+управления|control)$`), fn: () => spawn("control.exe", [], { detached: true, stdio: "ignore" }).unref(), lbl: "Открыта Панель управления." },
      { re: new RegExp(`^${openVerb}\\s+(?:paint|пэинт|пейнт|рисовалку)$`), fn: () => spawn("mspaint.exe", [], { detached: true, stdio: "ignore" }).unref(), lbl: "Открыт Paint." },
      { re: new RegExp(`^${openVerb}\\s+(?:консоль|терминал|cmd|командную\\s+строку|powershell)$`), fn: () => spawn("cmd.exe", ["/c", "start", "powershell.exe"], { detached: true, stdio: "ignore" }).unref(), lbl: "Открыт терминал PowerShell." },
      { re: new RegExp(`^${openVerb}\\s+(?:ютуб|ютубчик|youtube|ютюб)$`), fn: () => shell.openExternal("https://www.youtube.com"), lbl: "Открыт YouTube." },
      { re: new RegExp(`^${openVerb}\\s+(?:вк|вконтакте|vk)$`), fn: () => shell.openExternal("https://vk.com"), lbl: "Открыт ВКонтакте." },
      { re: new RegExp(`^${openVerb}\\s+(?:гитхаб|github)$`), fn: () => shell.openExternal("https://github.com"), lbl: "Открыт GitHub." },
      { re: new RegExp(`^${openVerb}\\s+(?:гугл|google)$`), fn: () => shell.openExternal("https://www.google.com"), lbl: "Открыт Google." },
      { re: new RegExp(`^${openVerb}\\s+(?:яндекс|yandex)$`), fn: () => shell.openExternal("https://ya.ru"), lbl: "Открыт Яндекс." },
      { re: new RegExp(`^${openVerb}\\s+(?:яндекс\\s+музыку|яндекс\\s+музыка)$`), fn: () => shell.openExternal("https://music.yandex.ru"), lbl: "Открыта Яндекс Музыка." },
      { re: new RegExp(`^${openVerb}\\s+(?:переводчик|гугл\\s+переводчик|яндекс\\s+переводчик)$`), fn: () => shell.openExternal("https://translate.yandex.ru"), lbl: "Открыт Переводчик." },
      { re: new RegExp(`^${openVerb}\\s+(?:википедию|википедия|вики|wikipedia)$`), fn: () => shell.openExternal("https://ru.wikipedia.org"), lbl: "Открыта Википедия." },
      { re: new RegExp(`^${openVerb}\\s+(?:озон|ozon)$`), fn: () => shell.openExternal("https://www.ozon.ru"), lbl: "Открыт Ozon." },
      { re: new RegExp(`^${openVerb}\\s+(?:вб|вайлдберриз|wildberries)$`), fn: () => shell.openExternal("https://www.wildberries.ru"), lbl: "Открыт Wildberries." },
      { re: new RegExp(`^${openVerb}\\s+(?:авито|avito)$`), fn: () => shell.openExternal("https://www.avito.ru"), lbl: "Открыт Авито." },
      { re: new RegExp(`^${openVerb}\\s+(?:кинопоиск|kinopoisk)$`), fn: () => shell.openExternal("https://www.kinopoisk.ru"), lbl: "Открыт Кинопоиск." },
      { re: new RegExp(`^${openVerb}\\s+(?:твич|twitch)$`), fn: () => shell.openExternal("https://www.twitch.tv"), lbl: "Открыт Twitch." },
      { re: new RegExp(`^${openVerb}\\s+(?:хабр|habr)$`), fn: () => shell.openExternal("https://habr.com"), lbl: "Открыт Хабр." },
      { re: new RegExp(`^${openVerb}\\s+(?:реддит|reddit)$`), fn: () => shell.openExternal("https://www.reddit.com"), lbl: "Открыт Reddit." },
      { re: new RegExp(`^${openVerb}\\s+(?:почту|gmail|гмейл)$`), fn: () => shell.openExternal("https://mail.google.com"), lbl: "Открыта почта Gmail." },
      { re: new RegExp(`^${openVerb}\\s+(?:routerai|роутераи)$`), fn: () => shell.openExternal("https://routerai.ru"), lbl: "Открыт RouterAI." },
      { re: new RegExp(`^${openVerb}\\s+(?:гугл\\s+докс|google\\s+docs)$`), fn: () => shell.openExternal("https://docs.google.com"), lbl: "Открыт Google Docs." },
      { re: new RegExp(`^${openVerb}\\s+(?:гугл\\s+таблицы|google\\s+sheets)$`), fn: () => shell.openExternal("https://sheets.google.com"), lbl: "Открыт Google Sheets." },
      { re: new RegExp(`^${openVerb}\\s+(?:карты|яндекс\\s+карты|гугл\\s+карты)$`), fn: () => shell.openExternal("https://yandex.ru/maps"), lbl: "Открыты Яндекс Карты." }
    ];
    for (const item of openMap) {
      if (item.re.test(low)) {
        try { await item.fn(); } catch (_) {}
        return { handled: true, badge: "Быстрый запуск · 0 ₽", text: item.lbl };
      }
    }

    // Умный запуск любой установленной программы из меню «Пуск» / Рабочего стола
    const smartOpenM = low.match(new RegExp(`^${openVerb}\\s+(?:программу\\s+|приложение\\s+)?([а-яёa-z0-9.+\\s-]{2,35})$`));
    if (smartOpenM) {
      const target = smartOpenM[1].trim();
      const aliasMap = {
        "телеграм": "telegram", "телеграмм": "telegram", "тг": "telegram",
        "дискорд": "discord", "стим": "steam", "спотифай": "spotify",
        "хром": "chrome", "фаерфокс": "firefox", "обс": "obs",
        "ворд": "word", "эксель": "excel", "фотошоп": "photoshop",
        "вс код": "visual studio code", "vscode": "visual studio code",
        "обсидиан": "obsidian", "ноушн": "notion", "фигма": "figma"
      };
      const searchName = aliasMap[target] || target;
      const hit = findStartMenuShortcut(searchName);
      if (hit) {
        try { await shell.openPath(hit.path); } catch (_) {}
        return { handled: true, badge: "Быстрый запуск · 0 ₽", text: `🚀 Запущено: **${hit.name}**` };
      }
      if (searchName === "telegram") {
        shell.openExternal("https://web.telegram.org");
        return { handled: true, badge: "Быстрый запуск · 0 ₽", text: "Открыт Telegram Web." };
      }
    }

    // Безопасное закрытие популярных приложений
    const closeM = low.match(/^(?:закрой|закрыть|выруби)\s+(?:программу\s+|приложение\s+)?([а-яёa-z0-9\s.-]{2,30})$/);
    if (closeM) {
      const procMap = {
        "блокнот": "notepad", "notepad": "notepad",
        "калькулятор": "CalculatorApp", "calc": "CalculatorApp",
        "paint": "mspaint", "пейнт": "mspaint", "пэинт": "mspaint",
        "телеграм": "Telegram", "телеграмм": "Telegram", "тг": "Telegram", "telegram": "Telegram",
        "дискорд": "Discord", "discord": "Discord",
        "стим": "steam", "steam": "steam",
        "спотифай": "Spotify", "spotify": "Spotify",
        "хром": "chrome", "chrome": "chrome",
        "vlc": "vlc", "влс": "vlc",
        "obs": "obs64", "обс": "obs64"
      };
      const proc = procMap[closeM[1].trim()];
      if (proc) {
        execFile("powershell.exe", ["-NoProfile", "-Command", `Get-Process -Name '${proc}' -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() | Out-Null }`], { windowsHide: true }, () => {});
        return { handled: true, badge: "Окна ПК · 0 ₽", text: `✅ Отправлен сигнал закрытия для **${proc}**.` };
      }
    }

    // Быстрый поиск в Google / Яндекс / YouTube
    const webSearchM = raw.match(/^(?:погугли|загугли|найди\s+в\s+гугле|поиск\s+в\s+google)[:\s]+(.+)$/i);
    if (webSearchM) {
      const qStr = webSearchM[1].trim();
      shell.openExternal(`https://www.google.com/search?q=${encodeURIComponent(qStr)}`);
      return { handled: true, badge: "Поиск в браузере · 0 ₽", text: `Открыл поиск в Google по запросу **«${qStr}»**.` };
    }
    const yaSearchM = raw.match(/^(?:найди\s+в\s+яндексе|поиск\s+в\s+яндексе)[:\s]+(.+)$/i);
    if (yaSearchM) {
      const qStr = yaSearchM[1].trim();
      shell.openExternal(`https://ya.ru/search/?text=${encodeURIComponent(qStr)}`);
      return { handled: true, badge: "Поиск в браузере · 0 ₽", text: `Открыл поиск в Яндексе по запросу **«${qStr}»**.` };
    }
    const ytSearchM = raw.match(/^(?:найди\s+на\s+(?:ютубе|youtube)|поиск\s+на\s+(?:ютубе|youtube))[:\s]+(.+)$/i);
    if (ytSearchM) {
      const qStr = ytSearchM[1].trim();
      shell.openExternal(`https://www.youtube.com/results?search_query=${encodeURIComponent(qStr)}`);
      return { handled: true, badge: "YouTube · 0 ₽", text: `Открыл поиск на YouTube по запросу **«${qStr}»**.` };
    }

    // ==================== 15. ФАЙЛЫ, ПРОЦЕССЫ, WINGET, ПИТАНИЕ ПК (0 ₽) ====================
    const listM = low.match(/^(?:покажи|посмотри|список|что\s+(?:лежит\s+|есть\s+)?на|какие\s+файлы(?:\s+и\s+папки)?(?:\s+сейчас)?(?:\s+есть)?\s+на|что\s+(?:лежит\s+|есть\s+)?в|какие\s+файлы(?:\s+и\s+папки)?(?:\s+сейчас)?(?:\s+есть)?\s+в)\s+(?:мо[её]м\s+|моих\s+|папке\s+)?(рабочем\s+столе|рабочий\s+стол|загрузках|загрузки|документах|документы)$/);
    if (listM && typeof executePcAgentAction === "function") {
      const targetKey = /загруз/i.test(listM[1]) ? "Downloads" : (/документ/i.test(listM[1]) ? "Documents" : "Desktop");
      const res = await executePcAgentAction({ type: "list_dir", path: targetKey });
      if (res && res.ok) {
        const top = (res.items || []).slice(0, 35).map((it) => `- ${it.isDir ? "📁" : "📄"} **${it.name}**${it.isDir ? "" : ` (${it.sizeText})`}`);
        const more = res.count > 35 ? `\n\n_...и ещё ${res.count - 35} эл._` : "";
        return { handled: true, badge: "Файлы ПК · 0 ₽", text: `**${res.path}** (всего: ${res.count}):\n${top.join("\n")}${more}` };
      }
    }

    // Составные команды (например «создай папку на рабочем столе, в ней создай блокнот 123 и напиши 321»)
    // НЕ перехватываем простым скриптом — отдаём полноценному ИИ-агенту!
    const isCompoundFsTask = /[,;]|(?<![а-яё])(?:в\s+ней|в\s+н[её]м|внутри|блокнот|напиши|запиши|помести|добавь|и\s+создай|и\s+сделай|и\s+открой|и\s+положи|и\s+скопируй|и\s+перенеси|и\s+перемести|положи\s+туда|с\s+(?:текстом|примером|заметк\w*|кодом|содержим\w*|списком|данными|формул\w*|таблиц\w*)|со\s+списком|для\s+\S+)(?![а-яё])/i.test(raw);
    const mkdirM = !isCompoundFsTask
      ? raw.match(/^(?:создай|сделай|новая)\s+папк[уа]\s+(?:(?:на\s+рабочем\s+столе|в\s+документах|в\s+загрузках)\s+)?([«"']?)([^«"'\r\n\\/]+?)\1(?:\s+(?:на\s+рабочем\s+столе|в\s+документах|в\s+загрузках))?\s*$/i)
      : null;
    if (mkdirM) {
      const hasQuotes = Boolean(mkdirM[1]);
      const folderName = mkdirM[2].trim().replace(/^(?:с\s+именем|под\s+названием|назвав(?:\s+е[её])?)\s+/i, "").trim();
      const tooComplexDir = !hasQuotes && (folderName.split(/\s+/).length > 3 || /(?<![а-яё])(?:и|для|про|чтобы|куда|туда)(?![а-яё])/i.test(folderName));
      if (folderName && folderName.length <= 50 && !tooComplexDir && !/^(?:на\s+рабочем\s+столе|в\s+документах|в\s+загрузках)$/i.test(folderName)) {
        const baseKey = /в\s+документах/i.test(raw) ? "Documents" : (/в\s+загрузках/i.test(raw) ? "Downloads" : "Desktop");
        return {
          handled: true,
          badge: "Файлы ПК · 0 ₽",
          text: `Создаю папку **${folderName}**.`,
          actions: [{ type: "mkdir", path: `${baseKey}/${folderName}` }]
        };
      }
    }

    const instM = low.match(/^(?:скачай\s+и\s+установи|установи|поставь|скачай|загрузи|инсталлируй)\s+(?:мне\s+)?(?:программу\s+|приложение\s+)?(.+)$/);
    if (instM && !/\b(?:видео|музык|песн|картинк|фото|файл|торрент\s+файл|модель|ollama\s+pull)\b/i.test(instM[1])) {
      const progName = instM[1].trim().replace(/[?.!]+$/, "").trim();
      const hit = QUICK_WINGET_APPS.find((a) => a.re.test(progName));
      if (hit) {
        return {
          handled: true,
          badge: "Мастер установки · 0 ₽",
          text: [
            `📦 Нашёл официальный пакет **${hit.name}** (\`${hit.wingetId}\`) в Microsoft winget.`,
            "",
            "**Как пройдёт установка:**",
            "1. Нажмите кнопку **«Установить»** ниже — Vektor AI сам скачает официальный установщик.",
            "2. Если Windows покажет запрос прав администратора (UAC) — нажмите **«Да»**.",
            "3. Дождитесь зелёного статуса **«Установлено»** — программа сразу появится в меню «Пуск»."
          ].join("\n"),
          actions: [{ type: "install_program", name: hit.name, wingetId: hit.wingetId }]
        };
      }
      // Если программы нет в быстром списке, но это короткое название — ищем через winget search (0 ₽)
      if (progName.length >= 2 && progName.length <= 36 && typeof executePcAgentAction === "function") {
        try {
          const sr = await executePcAgentAction({ type: "search_program", query: progName });
          if (sr && sr.ok && sr.summaryText) {
            const lines = String(sr.summaryText).split(/\r?\n/).filter((l) => /\s{2,}[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+/.test(l));
            const first = lines[0] || "";
            const idMatch = first.match(/\s{2,}([A-Za-z0-9][A-Za-z0-9._-]*\.[A-Za-z0-9._-]+)/);
            if (idMatch && idMatch[1]) {
              const foundId = idMatch[1].trim();
              const foundName = first.slice(0, idMatch.index).trim() || progName;
              return {
                handled: true,
                badge: "Мастер установки · 0 ₽",
                text: [
                  `🔎 Нашёл в Microsoft winget: **${foundName}** (\`${foundId}\`).`,
                  "",
                  "**Сопровождение установки:**",
                  "1. Нажмите **«Установить»** ниже для автоматического скачивания и установки.",
                  "2. При запросе контроля учётных записей Windows (UAC) нажмите **«Да»**.",
                  "3. После завершения статус обновится прямо в этой карточке."
                ].join("\n"),
                actions: [{ type: "install_program", name: foundName, wingetId: foundId }]
              };
            }
          }
        } catch (_) {}
      }
    }

    if (/^(?:топ\s+процессов|что\s+(?:грузит|тормозит|жр[её]т)\s+(?:пк|память|озу|оперативку|систему)|кто\s+(?:грузит|жр[её]т)\s+(?:пк|память|озу)|процессы|список\s+процессов|диспетчер\s+процессов)$/.test(low)) {
      const rows = await new Promise((resolve) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-Command", "Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 8 | ForEach-Object { Write-Output ($_.ProcessName + '|' + [math]::Round($_.WorkingSet64/1MB)) }"],
          { windowsHide: true, timeout: 6000 },
          (_err, stdout) => resolve(String(stdout || "").trim().split(/\r?\n/).filter(Boolean))
        );
      });
      if (rows.length) {
        const formatted = rows.map((r, i) => {
          const [name, mb] = r.split("|");
          return `${i + 1}. **${name}** — **${mb} МБ**`;
        });
        return { handled: true, badge: "Монитор ПК · 0 ₽", text: `**Топ-8 процессов по оперативной памяти:**\n${formatted.join("\n")}` };
      }
    }

    if (/^(?:заблокируй|залочь|локни)\s+(?:экран|пк)$|^блокировка\s+экрана$/.test(low)) {
      try { spawn("rundll32.exe", ["user32.dll,LockWorkStation"], { detached: true, stdio: "ignore" }).unref(); } catch (_) {}
      return { handled: true, badge: "Windows · 0 ₽", text: "🔒 Экран заблокирован." };
    }
    if (/^(?:сверни|свернуть|скрой)\s+все\s+окна$|^покажи\s+рабочий\s+стол$/.test(low)) {
      try { execFile("powershell.exe", ["-NoProfile", "-Command", "(New-Object -ComObject Shell.Application).MinimizeAll()"], { windowsHide: true }, () => {}); } catch (_) {}
      return { handled: true, badge: "Windows · 0 ₽", text: "Все окна свёрнуты." };
    }
    if (/^(?:отмени|отмена)\s+(?:выключение|выключения|перезагрузку)(?:\s+пк)?$/.test(low)) {
      try { spawn("shutdown.exe", ["/a"], { windowsHide: true, detached: true, stdio: "ignore" }).unref(); } catch (_) {}
      return { handled: true, badge: "Питание ПК · 0 ₽", text: "✅ Запланированное выключение/перезагрузка ПК отменены (`shutdown /a`)." };
    }
    const shutPrep = low
      .replace(/(?<![а-яё])полчаса(?![а-яё])/g, "30 минут")
      .replace(/(?<![а-яё])полтора\s+часа(?![а-яё])/g, "90 минут")
      .replace(/(?<![а-яё])через\s+час(?![а-яё])/g, "через 1 час");
    const shutM = shutPrep.match(/^(выключи|выключить|перезагрузи|перезагрузить)\s+пк\s+через\s+(\d{1,4})\s*(с(?:ек(?:унд[уы]?)?)?|м(?:ин(?:ут[уы]?)?)?|ч(?:ас(?:а|ов)?)?)$/);
    if (shutM) {
      const isReboot = shutM[1].startsWith("перезагруз");
      const val = Number(shutM[2]);
      const u = shutM[3];
      const sec = u.startsWith("ч") ? val * 3600 : (u.startsWith("м") ? val * 60 : val);
      if (sec >= 30 && sec <= 24 * 3600) {
        try { spawn("shutdown.exe", [isReboot ? "/r" : "/s", "/t", String(sec)], { windowsHide: true, detached: true, stdio: "ignore" }).unref(); } catch (_) {}
        const fireAt = new Date(Date.now() + sec * 1000).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
        return {
          handled: true,
          badge: "Питание ПК · 0 ₽",
          text: `⏻ Запланировано ${isReboot ? "перезагрузка" : "выключение"} ПК через **${val} ${u.startsWith("ч") ? "ч." : (u.startsWith("м") ? "мин." : "сек.")}** (в **${fireAt}**).\nЧтобы отменить — напишите **«отмени выключение пк»**.`
        };
      }
    }

    const mkFileM = !isCompoundFsTask
      ? raw.match(/^(?:создай|сделай|новый)\s+файл\s+([«"']?)([^«"'\r\n\\/]+?)\1(?:\s+(?:на\s+рабочем\s+столе|в\s+документах|в\s+загрузках))?\s*$/i)
      : null;
    if (mkFileM) {
      const hasFileQuotes = Boolean(mkFileM[1]);
      let fname = mkFileM[2].trim();
      const midExtOrManyWords = !hasFileQuotes && (/\.[a-z0-9]{1,6}\s+/i.test(fname) || fname.split(/\s+/).length > 3);
      if (fname.length <= 80 && !midExtOrManyWords && !/код|игр|скрипт/i.test(raw)) {
        if (!/\.[a-z0-9]{1,8}$/i.test(fname)) fname += ".txt";
        const baseKey = /в\s+документах/i.test(raw) ? "Documents" : (/в\s+загрузках/i.test(raw) ? "Downloads" : "Desktop");
        return {
          handled: true,
          badge: "Файлы ПК · 0 ₽",
          text: `Создаю файл **${fname}** и открываю его.`,
          actions: [{ type: "write_file", path: `${baseKey}/${fname}`, content: "", open: true }]
        };
      }
    }

    const findM = raw.match(/^(?:найди|поищи|где)\s+файл\s+[«"']?([^«"'\r\n]{2,60})[»"']?\s*$/i);
    const isCodeOrComplexFind = findM && (
      /[\r\n{};()=<>]/.test(findM[1]) ||
      /(?<![а-яёa-z])(?:function|const|let|var|def|class|import|return|ошибк\w*|коде)(?![а-яёa-z])/i.test(findM[1]) ||
      findM[1].trim().length > 45 ||
      findM[1].trim().split(/\s+/).length > 4
    );
    if (findM && !isCodeOrComplexFind) {
      const needle = findM[1].trim().toLowerCase();
      const roots = [app.getPath("desktop"), app.getPath("documents"), app.getPath("downloads")];
      const hits = [];
      const walk = (dir, depth) => {
        if (depth > 3 || hits.length >= 15) return;
        let ents;
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
        for (const e of ents) {
          if (hits.length >= 15) break;
          const full = path.join(dir, e.name);
          if (e.name.toLowerCase().includes(needle)) hits.push({ name: e.name, path: full, isDir: e.isDirectory() });
          if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") walk(full, depth + 1);
        }
      };
      roots.forEach((r) => { if (r && fs.existsSync(r)) walk(r, 0); });
      if (hits.length) {
        return {
          handled: true,
          badge: "Поиск файлов · 0 ₽",
          text: `**Найдено по запросу «${findM[1].trim()}» (${hits.length}):**\n` + hits.map((h) => `- ${h.isDir ? "📁" : "📄"} \`${h.path}\``).join("\n")
        };
      }
      return {
        handled: true,
        badge: "Поиск файлов · 0 ₽",
        text: `В папках Рабочий стол, Документы и Загрузки файлы с «**${findM[1].trim()}**» не найдены.`
      };
    }

    return { handled: false };
  }

  return { tryLocalFastScript, evalSafeArithmetic };
}

module.exports = { createLocalScriptsEngine, evalSafeArithmetic, fixKeyboardLayout };
