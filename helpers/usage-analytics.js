(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === "object") {
    root.VektorUsageAnalytics = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // helpers/usage-analytics.js — Классификация и аналитика расходов по функциям Vektor AI (0 внешних зависимостей)
  var USAGE_FEATURES = {
    chat: "Чат F8",
    agent: "Агент ПК / Pro",
    copilot: "ИИ-штурман",
    live_translate: "Живой перевод",
    voice: "Голос и STT",
    automation: "Автоматизации",
    tools: "Скриншоты F2 и текст",
    browser: "Браузер",
    other: "Прочее"
  };

  var FEATURE_ORDER = ["chat", "agent", "copilot", "live_translate", "voice", "automation", "tools", "browser", "other"];

  function classifyUsageFeature(entry) {
    if (!entry || typeof entry !== "object") return "other";
    var explicit = String(entry.feature || "").trim();
    if (explicit && Object.prototype.hasOwnProperty.call(USAGE_FEATURES, explicit)) {
      return explicit;
    }
    if (entry.source === "browser") return "browser";
    var act = String(entry.action || "").toLowerCase();
    if (/штурман|copilot/.test(act)) return "copilot";
    if (/живой перевод/.test(act)) return "live_translate";
    if (/голос|диалог|stt|песн|аудио|озвуч/.test(act)) return "voice";
    if (/сводка|автоматиз|дежурн/.test(act)) return "automation";
    if (/агент|pro/.test(act) && !/чат-агент/.test(act)) return "agent";
    if (/чат-агент|чат f8|\bf8\b/.test(act)) return "chat";
    if (/f2|экран|област|текст|перевод|перепис|объясн|промпт|qr|ссылк|таблиц|чек|документ/.test(act)) return "tools";
    return "other";
  }

  function aggregateUsageByFeature(entries, opts) {
    var options = opts || {};
    var list = Array.isArray(entries) ? entries : [];
    var buckets = Object.create(null);
    var totalSpend = 0;
    var totalCount = 0;
    var minTs = Infinity;
    var maxTs = 0;

    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!e || e.type === "topup") continue;
      var amt = Number(e.amount) || 0;
      if (!isFinite(amt) || amt <= 0) continue;
      var key = classifyUsageFeature(e);
      if (!buckets[key]) {
        buckets[key] = { key: key, label: USAGE_FEATURES[key] || USAGE_FEATURES.other, spend: 0, count: 0 };
      }
      buckets[key].spend += amt;
      buckets[key].count += 1;
      totalSpend += amt;
      totalCount += 1;

      var ts = Date.parse(e.timestamp || "");
      if (isFinite(ts) && ts > 0) {
        if (ts < minTs) minTs = ts;
        if (ts > maxTs) maxTs = ts;
      }
    }

    var items = [];
    for (var k in buckets) {
      if (!Object.prototype.hasOwnProperty.call(buckets, k)) continue;
      var b = buckets[k];
      items.push({
        key: b.key,
        label: b.label,
        spend: Math.round(b.spend * 10000) / 10000,
        count: b.count,
        pct: totalSpend > 0 ? Math.round((b.spend / totalSpend) * 1000) / 10 : 0
      });
    }

    items.sort(function (a, b) {
      if (b.spend !== a.spend) return b.spend - a.spend;
      return FEATURE_ORDER.indexOf(a.key) - FEATURE_ORDER.indexOf(b.key);
    });

    var spanDays = Number(options.periodDays) || 0;
    if (spanDays <= 0) {
      if (isFinite(minTs) && maxTs >= minTs) {
        spanDays = Math.max(1, Math.ceil((maxTs - minTs) / 86400000) + 1);
      } else {
        spanDays = 1;
      }
    }
    var forecast30d = totalSpend > 0
      ? Math.round((totalSpend / Math.max(1, spanDays)) * 30 * 100) / 100
      : 0;

    return {
      totalSpend: Math.round(totalSpend * 10000) / 10000,
      totalCount: totalCount,
      items: items,
      spanDays: spanDays,
      forecast30d: forecast30d
    };
  }

  return {
    USAGE_FEATURES: USAGE_FEATURES,
    classifyUsageFeature: classifyUsageFeature,
    aggregateUsageByFeature: aggregateUsageByFeature
  };
});
