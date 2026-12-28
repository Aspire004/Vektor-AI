"use strict";

// helpers/quick-prompts.js — Пользовательские быстрые промпты (шаблоны команд) для Alt+Q, Ctrl+K и Настроек
// 0 внешних зависимостей.

const MAX_QUICK_PROMPTS = 20;
const VALID_QUICK_PROMPT_MODES = ["card", "chat"];
const VALID_QUICK_PROMPT_ICONS = new Set([
  "sparkles", "penLine", "feather", "terminal", "fileText", "globe", "lightbulb", "zap", "code", "listChecks", "messageSquare"
]);

const DEFAULT_QUICK_PROMPTS = [
  {
    id: "qp_grammar",
    title: "Проверь грамотность",
    icon: "penLine",
    mode: "card",
    prompt: "Исправь орфографические, пунктуационные и стилистические ошибки в тексте ниже, сохранив смысл и тон. Выведи исправленный вариант и кратко отметь главные правки."
  },
  {
    id: "qp_business",
    title: "Деловое письмо",
    icon: "feather",
    mode: "card",
    prompt: "Перепиши текст ниже в вежливом, чётком и лаконичном деловом стиле без воды."
  },
  {
    id: "qp_error",
    title: "Разбери ошибку / лог",
    icon: "terminal",
    mode: "card",
    prompt: "Проанализируй ошибку или фрагмент лога ниже: объясни простыми словами причину и дай конкретный пошаговый план исправления."
  },
  {
    id: "qp_table",
    title: "Собери в таблицу",
    icon: "fileText",
    mode: "card",
    prompt: "Структурируй информацию ниже в аккуратную наглядную Markdown-таблицу с понятными заголовками колонок."
  },
  {
    id: "qp_summary",
    title: "Кратко по сути",
    icon: "sparkles",
    mode: "card",
    prompt: "Выдели 3–5 главных тезисов из текста ниже коротким списком без лишней воды."
  }
];

function cloneDefaultQuickPrompts() {
  return DEFAULT_QUICK_PROMPTS.map((item) => ({ ...item }));
}

function normalizeOneQuickPrompt(raw, fallbackIdx = 0) {
  if (!raw || typeof raw !== "object") return null;
  const title = String(raw.title || "").replace(/\s+/g, " ").trim().slice(0, 48);
  const prompt = String(raw.prompt || "").trim().slice(0, 1200);
  if (!title || !prompt) return null;
  const idRaw = String(raw.id || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  const id = idRaw || `qp_${Date.now().toString(36)}_${fallbackIdx}`;
  const icon = VALID_QUICK_PROMPT_ICONS.has(String(raw.icon || "")) ? String(raw.icon) : "sparkles";
  const mode = VALID_QUICK_PROMPT_MODES.includes(String(raw.mode || "")) ? String(raw.mode) : "card";
  return { id, title, icon, mode, prompt };
}

function normalizeQuickPrompts(rawList) {
  if (rawList === undefined || rawList === null) {
    return cloneDefaultQuickPrompts();
  }
  if (!Array.isArray(rawList)) {
    return cloneDefaultQuickPrompts();
  }
  const out = [];
  const seen = new Set();
  for (let i = 0; i < rawList.length && out.length < MAX_QUICK_PROMPTS; i++) {
    const norm = normalizeOneQuickPrompt(rawList[i], i);
    if (!norm || seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
  }
  return out;
}

function upsertQuickPrompt(list, rawItem) {
  const current = normalizeQuickPrompts(list);
  const norm = normalizeOneQuickPrompt(rawItem, current.length);
  if (!norm) return current;
  const idx = current.findIndex((x) => x.id === norm.id);
  if (idx >= 0) {
    const next = current.slice();
    next[idx] = norm;
    return next;
  }
  if (current.length >= MAX_QUICK_PROMPTS) {
    return [...current.slice(0, MAX_QUICK_PROMPTS - 1), norm];
  }
  return [...current, norm];
}

function deleteQuickPrompt(list, id) {
  const targetId = String(id || "").trim();
  const current = normalizeQuickPrompts(list);
  return current.filter((x) => x.id !== targetId);
}

function buildQuickPromptMessage(promptItem, selectedText = "") {
  const instr = String((promptItem && promptItem.prompt) || promptItem || "").trim();
  const txt = String(selectedText || "").trim();
  if (!instr) return txt;
  if (!txt) return `${instr}\n\n`;
  return `${instr}\n\nТекст:\n${txt}`;
}

module.exports = {
  MAX_QUICK_PROMPTS,
  DEFAULT_QUICK_PROMPTS,
  cloneDefaultQuickPrompts,
  normalizeQuickPrompts,
  upsertQuickPrompt,
  deleteQuickPrompt,
  buildQuickPromptMessage
};
