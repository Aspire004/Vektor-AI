// ui/live-canvas.js — Самодостаточная боковая панель живого предпросмотра (Live Canvas / Artifacts)
// 0 внешних зависимостей. Поддержка: html, svg, mermaid (офлайн SVG-рендерер), markdown.
// Изоляция: <iframe sandbox="allow-scripts"> строго БЕЗ allow-same-origin.
(() => {
  "use strict";

  const CANVAS_WIDTH_KEY = "vektor_live_canvas_w";

  function escHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizePathKey(p) {
    return String(p || "").trim().replace(/\//g, "\\").toLowerCase();
  }

  function detectArtifactType(langOrExt, content = "") {
    const raw = String(langOrExt || "").trim().toLowerCase().replace(/^\./, "");
    if (raw === "html" || raw === "htm") return "html";
    if (raw === "svg") return "svg";
    if (raw === "mermaid" || raw === "mmd") return "mermaid";
    if (raw === "md" || raw === "markdown") return "markdown";
    const src = String(content || "").trim();
    if (/^<svg\b/i.test(src)) return "svg";
    if (/^<!doctype\s+html|^<html\b/i.test(src)) return "html";
    if (/^(?:flowchart|graph|sequenceDiagram|pie\b|stateDiagram)/im.test(src)) return "mermaid";
    return "markdown";
  }

  /**
   * Безопасное внедрение крошечного перехватчика JS-ошибок внутрь HTML для iframe.
   * Строго ПОСЛЕ <head> или ПОСЛЕ <!DOCTYPE html> — НИКОГДА до <!DOCTYPE>, чтобы не ломать standards mode!
   */
  function injectErrorCatcherHtml(rawHtml, token) {
    const html = String(rawHtml || "");
    const safeTok = JSON.stringify(String(token || ""));
    const hookScript =
      `<script data-vektor-err-hook="1">(function(){var T=${safeTok};` +
      `function send(m,l){try{parent.postMessage({__vektorCanvasErr:true,token:T,message:String(m||"Ошибка скрипта").slice(0,500),line:Number(l)||0},"*");}catch(e){}}` +
      `window.addEventListener("error",function(ev){var msg=(ev&&(ev.message||(ev.error&&ev.error.message)))||"Runtime error";send(msg,ev&&ev.lineno);});` +
      `window.addEventListener("unhandledrejection",function(ev){var r=ev&&ev.reason;var msg=(r&&typeof r==="object"&&r.message)?r.message:String(r||"Promise rejected");send("Unhandled Promise: "+msg,0);});` +
      `var oe=console.error;console.error=function(){try{var p=[];for(var i=0;i<arguments.length;i++){var a=arguments[i];p.push(a instanceof Error?(a.message||String(a)):(typeof a==="object"&&a?(function(o){try{return JSON.stringify(o);}catch(_){return String(o);}})(a):String(a)));}send(p.join(" "),0);}catch(e){}if(oe)return oe.apply(console,arguments);};` +
      `})();</script>`;

    const headMatch = html.match(/<head\b[^>]*>/i);
    if (headMatch) {
      const idx = headMatch.index + headMatch[0].length;
      return html.slice(0, idx) + hookScript + html.slice(idx);
    }
    const htmlMatch = html.match(/<html\b[^>]*>/i);
    if (htmlMatch) {
      const idx = htmlMatch.index + htmlMatch[0].length;
      return html.slice(0, idx) + `<head>${hookScript}</head>` + html.slice(idx);
    }
    const doctypeMatch = html.match(/<!doctype\b[^>]*>/i);
    if (doctypeMatch) {
      const idx = doctypeMatch.index + doctypeMatch[0].length;
      return html.slice(0, idx) + `\n<html><head><meta charset="UTF-8">${hookScript}</head><body>` + html.slice(idx) + `</body></html>`;
    }
    return `<!DOCTYPE html><html><head><meta charset="UTF-8">${hookScript}</head><body>${html}</body></html>`;
  }

  // ==================== ОФЛАЙН ZERO-DEP MERMAID SVG-РЕНДЕРЕР ====================
  // Поддерживает: flowchart / graph (TD/TB/LR/RL), sequenceDiagram, pie, stateDiagram-v2
  function defaultMermaidTheme(custom = {}) {
    return {
      bg: custom.bg || "#0f172a",
      surface: custom.surface || "#1e293b",
      border: custom.border || "#475569",
      text: custom.text || "#f1f5f9",
      muted: custom.muted || "#94a3b8",
      accent: custom.accent || "#60a5fa",
      accentSoft: custom.accentSoft || "rgba(96, 165, 250, 0.16)"
    };
  }

  function wrapLines(text, maxChars = 22) {
    const clean = String(text || "").replace(/<br\s*\/?>/gi, "\n").trim();
    if (!clean) return [""];
    const out = [];
    for (const para of clean.split(/\r?\n/)) {
      const words = para.trim().split(/\s+/).filter(Boolean);
      if (!words.length) continue;
      let cur = "";
      for (const w of words) {
        if (!cur) cur = w;
        else if ((cur.length + 1 + w.length) <= maxChars) cur += " " + w;
        else { out.push(cur); cur = w; }
      }
      if (cur) out.push(cur);
    }
    return out.length ? out.slice(0, 4) : [clean.slice(0, maxChars)];
  }

  function renderSvgTextLines(lines, cx, cy, fill, fontSize = 13, fontWeight = 600) {
    const lh = Math.round(fontSize * 1.28);
    const startY = cy - ((lines.length - 1) * lh) / 2;
    return lines.map((ln, idx) =>
      `<text x="${cx}" y="${Math.round(startY + idx * lh)}" text-anchor="middle" dominant-baseline="central" fill="${fill}" font-family="Segoe UI, system-ui, sans-serif" font-size="${fontSize}" font-weight="${fontWeight}">${escHtml(ln)}</text>`
    ).join("");
  }

  function parseMermaidNodeToken(rawToken) {
    const s = String(rawToken || "").trim();
    if (!s) return null;
    if (s === "[*]") return { id: "__start_end__", label: "", shape: "dot" };
    // Порядок важен: сначала двойные скобки, потом одиночные
    const patterns = [
      { re: /^([A-Za-z0-9_.-]+)\s*\(\(([\s\S]+?)\)\)$/, shape: "circle" },
      { re: /^([A-Za-z0-9_.-]+)\s*\(\[([\s\S]+?)\]\)$/, shape: "stadium" },
      { re: /^([A-Za-z0-9_.-]+)\s*\[([\s\S]+?)\]$/, shape: "rect" },
      { re: /^([A-Za-z0-9_.-]+)\s*\(([\s\S]+?)\)$/, shape: "round" },
      { re: /^([A-Za-z0-9_.-]+)\s*\{([\s\S]+?)\}$/, shape: "diamond" },
      { re: /^([A-Za-z0-9_.-]+)$/, shape: "rect" }
    ];
    for (const p of patterns) {
      const m = s.match(p.re);
      if (m) {
        const id = m[1];
        const rawLbl = m[2] !== undefined ? m[2].trim().replace(/^["']|["']$/g, "") : id;
        return { id, label: rawLbl || id, shape: p.shape };
      }
    }
    return null;
  }

  function layoutDirectedGraph(nodesMap, edges, dir, th, isState = false) {
    const nodeIds = Array.from(nodesMap.keys());
    if (!nodeIds.length) return { ok: false, reason: "Не найдено узлов диаграммы" };

    // Топологическое разбиение по уровням (BFS с защитой от циклов)
    const inDeg = new Map(nodeIds.map((id) => [id, 0]));
    const adj = new Map(nodeIds.map((id) => [id, []]));
    for (const e of edges) {
      if (!nodesMap.has(e.from) || !nodesMap.has(e.to)) continue;
      adj.get(e.from).push(e.to);
      if (e.from !== e.to) inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
    }

    const layerOf = new Map();
    const q = [];
    for (const id of nodeIds) {
      if ((inDeg.get(id) || 0) === 0) {
        layerOf.set(id, 0);
        q.push(id);
      }
    }
    if (!q.length) {
      layerOf.set(nodeIds[0], 0);
      q.push(nodeIds[0]);
    }

    const visitedGuard = new Map();
    while (q.length) {
      const u = q.shift();
      const lu = layerOf.get(u) || 0;
      for (const v of (adj.get(u) || [])) {
        if (v === u) continue;
        const cnt = (visitedGuard.get(`${u}->${v}`) || 0) + 1;
        if (cnt > 2) continue;
        visitedGuard.set(`${u}->${v}`, cnt);
        const nextL = lu + 1;
        if (!layerOf.has(v) || (layerOf.get(v) < nextL && nextL <= nodeIds.length)) {
          layerOf.set(v, nextL);
          q.push(v);
        }
      }
    }
    for (const id of nodeIds) {
      if (!layerOf.has(id)) layerOf.set(id, 0);
    }

    const layers = new Map();
    let maxLayer = 0;
    for (const id of nodeIds) {
      const l = layerOf.get(id) || 0;
      if (l > maxLayer) maxLayer = l;
      if (!layers.has(l)) layers.set(l, []);
      layers.get(l).push(id);
    }

    // Размеры узлов
    for (const [id, nd] of nodesMap.entries()) {
      if (nd.shape === "start" || nd.shape === "end") {
        nd.w = 28;
        nd.h = 28;
        nd.lines = [];
      } else {
        const lines = wrapLines(nd.label, nd.shape === "diamond" ? 16 : 22);
        nd.lines = lines;
        const maxCh = Math.max(...lines.map((x) => x.length), 4);
        nd.w = Math.max(96, Math.min(220, maxCh * 8 + 34));
        nd.h = Math.max(42, lines.length * 18 + 22);
        if (nd.shape === "diamond") {
          nd.w = Math.max(nd.w + 26, 116);
          nd.h = Math.max(nd.h + 18, 66);
        } else if (nd.shape === "circle") {
          const d = Math.max(54, Math.min(110, Math.max(nd.w, nd.h)));
          nd.w = d;
          nd.h = d;
        }
      }
    }

    const horiz = dir === "LR" || dir === "RL";
    const reverse = dir === "RL" || dir === "BT";
    const pad = 34;
    const gapLayer = horiz ? 72 : 56;
    const gapSibling = horiz ? 30 : 34;

    // Вычисляем координаты центров
    const layerMeta = [];
    for (let l = 0; l <= maxLayer; l++) {
      const ids = layers.get(l) || [];
      let mainSize = 0;
      let crossTotal = 0;
      ids.forEach((id, idx) => {
        const nd = nodesMap.get(id);
        mainSize = Math.max(mainSize, horiz ? nd.w : nd.h);
        crossTotal += (horiz ? nd.h : nd.w) + (idx > 0 ? gapSibling : 0);
      });
      layerMeta.push({ l, ids, mainSize: mainSize || 48, crossTotal });
    }
    const maxCross = Math.max(...layerMeta.map((m) => m.crossTotal), 180);

    let cursorMain = pad;
    const orderedLayers = reverse ? layerMeta.slice().reverse() : layerMeta;
    for (const lm of orderedLayers) {
      let cursorCross = pad + Math.round((maxCross - lm.crossTotal) / 2);
      for (const id of lm.ids) {
        const nd = nodesMap.get(id);
        if (horiz) {
          nd.cx = Math.round(cursorMain + lm.mainSize / 2);
          nd.cy = Math.round(cursorCross + nd.h / 2);
          cursorCross += nd.h + gapSibling;
        } else {
          nd.cx = Math.round(cursorCross + nd.w / 2);
          nd.cy = Math.round(cursorMain + lm.mainSize / 2);
          cursorCross += nd.w + gapSibling;
        }
      }
      cursorMain += lm.mainSize + gapLayer;
    }

    const totalW = Math.max(320, horiz ? (cursorMain - gapLayer + pad) : (maxCross + pad * 2));
    const totalH = Math.max(200, horiz ? (maxCross + pad * 2) : (cursorMain - gapLayer + pad));

    let svgEdges = "";
    for (const e of edges) {
      const a = nodesMap.get(e.from);
      const b = nodesMap.get(e.to);
      if (!a || !b) continue;
      let x1 = a.cx, y1 = a.cy, x2 = b.cx, y2 = b.cy;
      const dx = b.cx - a.cx;
      const dy = b.cy - a.cy;
      if (horiz) {
        x1 = dx >= 0 ? (a.cx + a.w / 2) : (a.cx - a.w / 2);
        x2 = dx >= 0 ? (b.cx - b.w / 2) : (b.cx + b.w / 2);
      } else {
        y1 = dy >= 0 ? (a.cy + a.h / 2) : (a.cy - a.h / 2);
        y2 = dy >= 0 ? (b.cy - b.h / 2) : (b.cy + b.h / 2);
      }
      const dash = e.dashed ? ' stroke-dasharray="5 4"' : "";
      const sw = e.thick ? "2.4" : "1.65";
      let pathD = "";
      let lx = Math.round((x1 + x2) / 2);
      let ly = Math.round((y1 + y2) / 2);
      if (a.id === b.id) {
        pathD = `M ${a.cx + a.w / 2} ${a.cy - 6} C ${a.cx + a.w / 2 + 38} ${a.cy - 28}, ${a.cx + a.w / 2 + 38} ${a.cy + 28}, ${a.cx + a.w / 2} ${a.cy + 6}`;
        lx = a.cx + a.w / 2 + 36;
        ly = a.cy;
      } else if (horiz) {
        const mx = Math.round((x1 + x2) / 2);
        pathD = `M ${Math.round(x1)} ${Math.round(y1)} C ${mx} ${Math.round(y1)}, ${mx} ${Math.round(y2)}, ${Math.round(x2)} ${Math.round(y2)}`;
      } else {
        const my = Math.round((y1 + y2) / 2);
        pathD = `M ${Math.round(x1)} ${Math.round(y1)} C ${Math.round(x1)} ${my}, ${Math.round(x2)} ${my}, ${Math.round(x2)} ${Math.round(y2)}`;
      }
      svgEdges += `<path d="${pathD}" fill="none" stroke="${th.muted}" stroke-width="${sw}"${dash} marker-end="url(#lc-arrow)"/>`;
      if (e.label) {
        const lblW = Math.max(28, e.label.length * 7 + 14);
        svgEdges += `<rect x="${lx - Math.round(lblW / 2)}" y="${ly - 10}" width="${lblW}" height="20" rx="5" fill="${th.bg}" stroke="${th.border}" stroke-width="1"/>`;
        svgEdges += `<text x="${lx}" y="${ly}" text-anchor="middle" dominant-baseline="central" fill="${th.muted}" font-family="Segoe UI, system-ui, sans-serif" font-size="11" font-weight="600">${escHtml(e.label)}</text>`;
      }
    }

    let svgNodes = "";
    for (const nd of nodesMap.values()) {
      const x = Math.round(nd.cx - nd.w / 2);
      const y = Math.round(nd.cy - nd.h / 2);
      if (nd.shape === "start") {
        svgNodes += `<circle cx="${nd.cx}" cy="${nd.cy}" r="9" fill="${th.accent}"/>`;
      } else if (nd.shape === "end") {
        svgNodes += `<circle cx="${nd.cx}" cy="${nd.cy}" r="11" fill="none" stroke="${th.accent}" stroke-width="2"/><circle cx="${nd.cx}" cy="${nd.cy}" r="6" fill="${th.accent}"/>`;
      } else if (nd.shape === "diamond") {
        const pts = `${nd.cx},${y} ${x + nd.w},${nd.cy} ${nd.cx},${y + nd.h} ${x},${nd.cy}`;
        svgNodes += `<polygon points="${pts}" fill="${th.accentSoft}" stroke="${th.accent}" stroke-width="1.6"/>`;
        svgNodes += renderSvgTextLines(nd.lines, nd.cx, nd.cy, th.text, 12.5, 600);
      } else if (nd.shape === "circle") {
        svgNodes += `<circle cx="${nd.cx}" cy="${nd.cy}" r="${Math.round(nd.w / 2)}" fill="${th.surface}" stroke="${th.accent}" stroke-width="1.6"/>`;
        svgNodes += renderSvgTextLines(nd.lines, nd.cx, nd.cy, th.text, 12.5, 600);
      } else {
        const rx = nd.shape === "stadium" ? Math.round(nd.h / 2) : (nd.shape === "round" || isState ? 12 : 8);
        svgNodes += `<rect x="${x}" y="${y}" width="${nd.w}" height="${nd.h}" rx="${rx}" fill="${th.surface}" stroke="${th.border}" stroke-width="1.5"/>`;
        svgNodes += renderSvgTextLines(nd.lines, nd.cx, nd.cy, th.text, 13, 600);
      }
    }

    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" role="img" aria-label="Mermaid diagram">` +
      `<defs><marker id="lc-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">` +
      `<path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="${th.muted}"/></marker></defs>` +
      `<rect width="${totalW}" height="${totalH}" rx="10" fill="${th.bg}"/>` +
      svgEdges + svgNodes +
      `</svg>`;
    return { ok: true, svg, type: isState ? "stateDiagram" : "flowchart" };
  }

  function renderMermaidFlowchart(lines, dir, th) {
    const nodes = new Map();
    const edges = [];
    const ensureNode = (tok) => {
      const parsed = parseMermaidNodeToken(tok);
      if (!parsed) return null;
      if (!nodes.has(parsed.id)) {
        nodes.set(parsed.id, parsed);
      } else {
        const cur = nodes.get(parsed.id);
        if (parsed.label !== parsed.id) cur.label = parsed.label;
        if (parsed.shape !== "rect") cur.shape = parsed.shape;
      }
      return parsed.id;
    };

    const edgeSplitRe = /\s*(-->|==>|-\.->|---)\s*(?:\|([^|]*)\|)?\s*/g;
    const inlineLblRe = /\s*--\s+([^->\n]+?)\s+(-->|-\.->)\s*/;

    for (const rawLine of lines) {
      const line = rawLine.replace(/%%.*$/, "").trim();
      if (!line || /^(?:subgraph\b|end\b|classDef\b|class\b|style\b|linkStyle\b|direction\b)/i.test(line)) continue;

      // Форма A -- label --> B
      const inM = line.match(inlineLblRe);
      if (inM) {
        const leftPart = line.slice(0, inM.index).trim();
        const rightPart = line.slice(inM.index + inM[0].length).trim();
        const fromId = ensureNode(leftPart);
        const toId = ensureNode(rightPart);
        if (fromId && toId) {
          edges.push({ from: fromId, to: toId, label: inM[1].trim().replace(/^["']|["']$/g, ""), dashed: inM[2].includes("."), thick: false });
        }
        continue;
      }

      // Цепочки A --> B -->|label| C
      edgeSplitRe.lastIndex = 0;
      const matches = [];
      let m;
      while ((m = edgeSplitRe.exec(line)) !== null) {
        matches.push({ idx: m.index, end: edgeSplitRe.lastIndex, op: m[1], label: (m[2] || "").trim() });
      }
      if (matches.length) {
        let prevEnd = 0;
        const segments = [];
        for (const mm of matches) {
          segments.push(line.slice(prevEnd, mm.idx).trim());
          prevEnd = mm.end;
        }
        segments.push(line.slice(prevEnd).trim());
        for (let i = 0; i < matches.length; i++) {
          const fromId = ensureNode(segments[i]);
          const toId = ensureNode(segments[i + 1]);
          if (fromId && toId) {
            edges.push({
              from: fromId,
              to: toId,
              label: matches[i].label.replace(/^["']|["']$/g, ""),
              dashed: matches[i].op.includes("."),
              thick: matches[i].op.includes("=")
            });
          }
        }
      } else {
        ensureNode(line);
      }
    }
    return layoutDirectedGraph(nodes, edges, dir, th, false);
  }

  function renderMermaidState(lines, th) {
    const nodes = new Map();
    const edges = [];
    let startCount = 0;
    let endCount = 0;
    const ensureState = (raw, isTarget) => {
      const s = String(raw || "").trim();
      if (s === "[*]") {
        const id = isTarget ? `__end_${++endCount}` : `__start_${++startCount}`;
        nodes.set(id, { id, label: "", shape: isTarget ? "end" : "start" });
        return id;
      }
      if (!nodes.has(s)) nodes.set(s, { id: s, label: s, shape: "round" });
      return s;
    };

    for (const rawLine of lines) {
      const line = rawLine.replace(/%%.*$/, "").trim();
      if (!line || /^(?:direction\b|note\b|end note|\{|\})/i.test(line)) continue;
      const aliasM = line.match(/^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)/i);
      if (aliasM) {
        nodes.set(aliasM[2], { id: aliasM[2], label: aliasM[1], shape: "round" });
        continue;
      }
      const trM = line.match(/^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/);
      if (trM) {
        const fromId = ensureState(trM[1], false);
        const toId = ensureState(trM[2], true);
        edges.push({ from: fromId, to: toId, label: (trM[3] || "").trim(), dashed: false, thick: false });
      }
    }
    return layoutDirectedGraph(nodes, edges, "TD", th, true);
  }

  function renderMermaidSequence(lines, th) {
    const actors = [];
    const actorMap = new Map();
    const msgs = [];
    const ensureActor = (id, label = null) => {
      const key = String(id || "").trim();
      if (!key) return null;
      if (!actorMap.has(key)) {
        const rec = { id: key, label: label || key };
        actorMap.set(key, rec);
        actors.push(rec);
      } else if (label) {
        actorMap.get(key).label = label;
      }
      return key;
    };

    for (const rawLine of lines) {
      const line = rawLine.replace(/%%.*$/, "").trim();
      if (!line || /^(?:autonumber|loop\b|alt\b|else\b|opt\b|end\b|note\b|activate\b|deactivate\b)/i.test(line)) continue;
      const pM = line.match(/^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i);
      if (pM) {
        ensureActor(pM[1], pM[2] ? pM[2].trim() : pM[1]);
        continue;
      }
      const mM = line.match(/^([A-Za-z0-9_.-]+)\s*(-->>|-->|->>|->|-x|--x)\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
      if (mM) {
        const from = ensureActor(mM[1]);
        const to = ensureActor(mM[3]);
        msgs.push({ from, to, dashed: mM[2].startsWith("--"), text: mM[4].trim() });
      }
    }
    if (!actors.length) return { ok: false, reason: "Не найдено участников sequenceDiagram" };

    const colW = 165;
    const padX = 36;
    const topY = 24;
    const boxH = 38;
    const rowStep = 44;
    const totalW = Math.max(340, padX * 2 + Math.max(1, actors.length - 1) * colW + 130);
    const bodyTop = topY + boxH + 26;
    const bottomBoxY = bodyTop + Math.max(1, msgs.length) * rowStep + 14;
    const totalH = bottomBoxY + boxH + 24;

    const xOf = new Map();
    actors.forEach((a, i) => {
      xOf.set(a.id, padX + 65 + i * colW);
    });

    let body = "";
    // Вертикальные линии жизни
    for (const a of actors) {
      const x = xOf.get(a.id);
      body += `<line x1="${x}" y1="${topY + boxH}" x2="${x}" y2="${bottomBoxY}" stroke="${th.border}" stroke-width="1.3" stroke-dasharray="5 5"/>`;
    }
    // Сообщения
    msgs.forEach((m, idx) => {
      const y = bodyTop + idx * rowStep;
      const x1 = xOf.get(m.from);
      const x2 = xOf.get(m.to);
      const dash = m.dashed ? ' stroke-dasharray="5 4"' : "";
      if (x1 === x2) {
        body += `<path d="M ${x1} ${y - 6} H ${x1 + 42} V ${y + 14} H ${x1 + 3}" fill="none" stroke="${th.accent}" stroke-width="1.6"${dash} marker-end="url(#lc-seq-arrow)"/>`;
        if (m.text) body += `<text x="${x1 + 48}" y="${y + 4}" fill="${th.text}" font-family="Segoe UI, system-ui, sans-serif" font-size="11.5">${escHtml(m.text.slice(0, 42))}</text>`;
      } else {
        const dir = x2 > x1 ? 1 : -1;
        body += `<line x1="${x1}" y1="${y}" x2="${x2 - dir * 3}" y2="${y}" stroke="${th.accent}" stroke-width="1.6"${dash} marker-end="url(#lc-seq-arrow)"/>`;
        if (m.text) {
          const mx = Math.round((x1 + x2) / 2);
          body += `<text x="${mx}" y="${y - 8}" text-anchor="middle" fill="${th.text}" font-family="Segoe UI, system-ui, sans-serif" font-size="11.8">${escHtml(m.text.slice(0, 46))}</text>`;
        }
      }
    });
    // Шапки и подвалы участников
    for (const a of actors) {
      const cx = xOf.get(a.id);
      const bw = Math.max(96, Math.min(148, a.label.length * 8 + 26));
      const x = Math.round(cx - bw / 2);
      for (const y of [topY, bottomBoxY]) {
        body += `<rect x="${x}" y="${y}" width="${bw}" height="${boxH}" rx="8" fill="${th.surface}" stroke="${th.border}" stroke-width="1.5"/>`;
        body += `<text x="${cx}" y="${y + Math.round(boxH / 2)}" text-anchor="middle" dominant-baseline="central" fill="${th.text}" font-family="Segoe UI, system-ui, sans-serif" font-size="12.5" font-weight="600">${escHtml(a.label.slice(0, 20))}</text>`;
      }
    }

    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" role="img" aria-label="Sequence diagram">` +
      `<defs><marker id="lc-seq-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto">` +
      `<path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="${th.accent}"/></marker></defs>` +
      `<rect width="${totalW}" height="${totalH}" rx="10" fill="${th.bg}"/>` +
      body + `</svg>`;
    return { ok: true, svg, type: "sequenceDiagram" };
  }

  function renderMermaidPie(lines, th) {
    let title = "";
    const slices = [];
    for (const rawLine of lines) {
      const line = rawLine.replace(/%%.*$/, "").trim();
      if (!line) continue;
      const tM = line.match(/^title\s+(.+)$/i);
      if (tM) { title = tM[1].trim(); continue; }
      const sM = line.match(/^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/);
      if (sM) {
        const val = parseFloat(sM[2]);
        if (Number.isFinite(val) && val > 0) slices.push({ label: sM[1], val });
      }
    }
    if (!slices.length) return { ok: false, reason: "Не найдено секторов для pie-диаграммы" };

    const palette = ["#60a5fa", "#34d399", "#fbbf24", "#f472b6", "#a78bfa", "#38bdf8", "#fb7185", "#4ade80"];
    const total = slices.reduce((s, x) => s + x.val, 0);
    const cx = 145, cy = title ? 158 : 132, r = 92;
    const totalW = 460;
    const totalH = Math.max(cy + r + 32, 70 + slices.length * 26 + 24);

    let out = `<rect width="${totalW}" height="${totalH}" rx="10" fill="${th.bg}"/>`;
    if (title) {
      out += `<text x="${Math.round(totalW / 2)}" y="30" text-anchor="middle" fill="${th.text}" font-family="Segoe UI, system-ui, sans-serif" font-size="15" font-weight="700">${escHtml(title)}</text>`;
    }

    let angle = -Math.PI / 2;
    slices.forEach((sl, idx) => {
      const frac = sl.val / total;
      const sweep = frac * Math.PI * 2;
      const col = palette[idx % palette.length];
      if (slices.length === 1) {
        out += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${col}"/>`;
      } else {
        const x1 = cx + r * Math.cos(angle);
        const y1 = cy + r * Math.sin(angle);
        const x2 = cx + r * Math.cos(angle + sweep);
        const y2 = cy + r * Math.sin(angle + sweep);
        const large = sweep > Math.PI ? 1 : 0;
        out += `<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${col}" stroke="${th.bg}" stroke-width="2"/>`;
      }
      angle += sweep;
      const ly = (title ? 76 : 52) + idx * 26;
      const pct = Math.round(frac * 100);
      out += `<rect x="270" y="${ly - 7}" width="13" height="13" rx="3" fill="${col}"/>`;
      out += `<text x="291" y="${ly}" dominant-baseline="central" fill="${th.text}" font-family="Segoe UI, system-ui, sans-serif" font-size="12">${escHtml(sl.label.slice(0, 22))} (${pct}%)</text>`;
    });

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" role="img" aria-label="Pie chart">${out}</svg>`;
    return { ok: true, svg, type: "pie" };
  }

  function renderMermaidToSvg(rawCode, customTheme = {}) {
    const src = String(rawCode || "").trim();
    if (!src) return { ok: false, reason: "Пустой код диаграммы" };
    const th = defaultMermaidTheme(customTheme);
    const lines = src.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
    if (!lines.length) return { ok: false, reason: "Пустая диаграмма" };

    const head = lines[0];
    const flowM = head.match(/^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i);
    if (flowM || /^(?:flowchart|graph)\b/i.test(head)) {
      const dir = flowM ? flowM[1].toUpperCase() : "TD";
      return renderMermaidFlowchart(lines.slice(1), dir, th);
    }
    if (/^sequenceDiagram\b/i.test(head)) {
      return renderMermaidSequence(lines.slice(1), th);
    }
    if (/^pie\b/i.test(head)) {
      const rest = lines.slice(1);
      const inlineTitle = head.match(/^pie\s+(?:showData\s+)?title\s+(.+)$/i);
      if (inlineTitle) rest.unshift(`title ${inlineTitle[1]}`);
      return renderMermaidPie(rest, th);
    }
    if (/^stateDiagram(?:-v2)?\b/i.test(head)) {
      return renderMermaidState(lines.slice(1), th);
    }
    return { ok: false, reason: `Тип диаграммы «${head.slice(0, 32)}» пока поддерживается в режиме «Код»` };
  }

  function readComputedThemePalette() {
    try {
      const cs = getComputedStyle(document.documentElement);
      const g = (v, fb) => (cs.getPropertyValue(v) || "").trim() || fb;
      return {
        bg: g("--v-bg-shell", "#0f172a"),
        surface: g("--v-bg-elevated", "#1e293b"),
        border: g("--v-border-strong", "#475569"),
        text: g("--v-text-strong", "#f1f5f9"),
        muted: g("--v-muted", "#94a3b8"),
        accent: g("--v-accent", "#60a5fa"),
        accentSoft: g("--v-accent-soft", "rgba(96, 165, 250, 0.16)"),
        codeBg: g("--v-code-bg", "#0b1120")
      };
    } catch (_) {
      return defaultMermaidTheme();
    }
  }

  function buildExportHtml(artifact, opts = {}) {
    if (!artifact) return "";
    const type = artifact.type || detectArtifactType(artifact.lang || artifact.ext, artifact.content);
    const title = escHtml(artifact.title || "Vektor AI Artifact");
    const th = opts.theme || readComputedThemePalette();

    if (type === "html") {
      return String(artifact.content || "");
    }
    if (type === "svg") {
      return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>${title}</title><style>*{box-sizing:border-box;margin:0;padding:0;}html,body{width:100%;min-height:100vh;display:flex;align-items:center;justify-content:center;background:${th.bg};padding:24px;}svg{max-width:100%;height:auto;}</style></head><body>${String(artifact.content || "")}</body></html>`;
    }
    if (type === "mermaid") {
      const rendered = renderMermaidToSvg(artifact.content || "", th);
      const body = rendered.ok
        ? rendered.svg
        : `<pre style="padding:18px;border-radius:10px;background:${th.surface};color:${th.text};overflow:auto;">${escHtml(artifact.content || "")}</pre>`;
      return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>${title}</title><style>*{box-sizing:border-box;margin:0;padding:0;}html,body{width:100%;min-height:100vh;display:flex;align-items:center;justify-content:center;background:${th.bg};padding:24px;font-family:Segoe UI,system-ui,sans-serif;}svg{max-width:100%;height:auto;}</style></head><body>${body}</body></html>`;
    }
    const mdHtml = typeof opts.formatMd === "function"
      ? opts.formatMd(String(artifact.content || ""), false)
      : `<pre>${escHtml(artifact.content || "")}</pre>`;
    return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>${title}</title><style>*{box-sizing:border-box;}body{margin:0;padding:28px 32px;background:${th.bg};color:${th.text};font-family:Segoe UI,system-ui,sans-serif;font-size:14.5px;line-height:1.65;}article{max-width:780px;margin:0 auto;}h1,h2,h3,.md-h{margin:16px 0 8px;color:${th.text};}p{margin:0 0 10px;}code{padding:2px 5px;border-radius:4px;background:${th.codeBg};font-family:Consolas,monospace;font-size:13px;}pre{padding:12px 14px;border-radius:8px;background:${th.codeBg};overflow:auto;}table{border-collapse:collapse;width:100%;margin:12px 0;}th,td{border:1px solid ${th.border};padding:6px 10px;text-align:left;}a{color:${th.accent};}</style></head><body><article>${mdHtml}</article></body></html>`;
  }

  // ==================== UI КОНТРОЛЛЕР ПАНЕЛИ LIVE CANVAS ====================
  function create(deps) {
    const hostEl = deps && deps.container;
    const shellEl = deps && deps.shell;
    if (!hostEl || !shellEl) return null;

    const icon = (name, sz = 13) => (window.VektorIcons ? window.VektorIcons.svg(name, sz) : "");

    let currentTab = null;
    let activeArtifact = null;
    let viewMode = "preview"; // "preview" | "code"
    let zoomLevel = 1;
    let activeRenderToken = "";
    let activeIframe = null;
    let lastRuntimeError = null;
    let exportMenuOpen = false;
    let artSeq = 1;

    // Восстановление ширины панели в F11
    try {
      const savedW = localStorage.getItem(CANVAS_WIDTH_KEY);
      if (savedW && /^\d+(?:\.\d+)?(?:px|%|vw)$/.test(savedW)) {
        shellEl.style.setProperty("--canvas-w", savedW);
      }
    } catch (_) {}

    hostEl.innerHTML = `
      <div class="lc-resize-handle" id="lcResizeHandle" title="Потяните, чтобы изменить ширину панели"></div>
      <div class="lc-compact-bar" id="lcCompactBar">
        <button type="button" class="lc-btn" id="lcBackBtn">${icon("arrowLeft", 12)}<span>К чату</span></button>
        <button type="button" class="lc-btn is-accent" id="lcToFsBtn">${icon("maximize", 12)}<span>Рядом в F11</span></button>
      </div>
      <div class="lc-header" id="lcHeader">
        <div class="lc-head-left">
          <span class="lc-type-ico" id="lcTypeIco">${icon("fileCode", 14)}</span>
          <span class="lc-title" id="lcTitle">Предпросмотр</span>
          <select class="lc-art-sel" id="lcArtSel" title="Выбрать артефакт этой вкладки" style="display:none;"></select>
        </div>
        <div class="lc-head-right">
          <div class="lc-seg" role="tablist">
            <button type="button" class="lc-seg-btn active" id="lcModePreview" data-lc-mode="preview">Превью</button>
            <button type="button" class="lc-seg-btn" id="lcModeCode" data-lc-mode="code">Код</button>
          </div>
          <button type="button" class="lc-icon-btn" id="lcReloadBtn" title="Обновить предпросмотр">${icon("refreshCw", 13)}</button>
          <button type="button" class="lc-icon-btn" id="lcBrowserBtn" title="Открыть в браузере">${icon("externalLink", 13)}</button>
          <div class="lc-export-wrap">
            <button type="button" class="lc-icon-btn" id="lcExportBtn" title="Экспорт (HTML / SVG / PDF / PNG)">${icon("download", 13)}</button>
            <div class="lc-export-menu" id="lcExportMenu">
              <button type="button" class="lc-export-opt" id="lcExpSrc">${icon("fileCode", 13)}<span id="lcExpSrcLbl">Сохранить HTML</span></button>
              <button type="button" class="lc-export-opt" id="lcExpPdf">${icon("fileText", 13)}<span>Экспорт в PDF</span></button>
              <button type="button" class="lc-export-opt" id="lcExpPng">${icon("image", 13)}<span>Скриншот PNG</span></button>
            </div>
          </div>
          <button type="button" class="lc-btn" id="lcFixBtn" title="Поправить артефакт через ИИ">${icon("penLine", 12)}<span>Поправить</span></button>
          <button type="button" class="lc-icon-btn is-close" id="lcCloseBtn" title="Закрыть панель (Esc)">${icon("x", 13)}</button>
        </div>
      </div>
      <div class="lc-stage" id="lcStage"></div>
      <div class="lc-err-bar" id="lcErrBar">
        <span class="lc-err-ico">${icon("alertTriangle", 14)}</span>
        <span class="lc-err-msg" id="lcErrMsg"></span>
        <button type="button" class="lc-err-fix" id="lcErrFixBtn">${icon("sparkles", 12)}<span>Исправить через ИИ</span></button>
        <button type="button" class="lc-icon-btn" id="lcErrDismissBtn" title="Скрыть ошибку">${icon("x", 12)}</button>
      </div>
    `;

    const resizeHandle = hostEl.querySelector("#lcResizeHandle");
    const backBtn = hostEl.querySelector("#lcBackBtn");
    const toFsBtn = hostEl.querySelector("#lcToFsBtn");
    const typeIcoEl = hostEl.querySelector("#lcTypeIco");
    const titleEl = hostEl.querySelector("#lcTitle");
    const artSelEl = hostEl.querySelector("#lcArtSel");
    const modePrevBtn = hostEl.querySelector("#lcModePreview");
    const modeCodeBtn = hostEl.querySelector("#lcModeCode");
    const reloadBtn = hostEl.querySelector("#lcReloadBtn");
    const browserBtn = hostEl.querySelector("#lcBrowserBtn");
    const exportBtn = hostEl.querySelector("#lcExportBtn");
    const exportMenu = hostEl.querySelector("#lcExportMenu");
    const expSrcBtn = hostEl.querySelector("#lcExpSrc");
    const expSrcLbl = hostEl.querySelector("#lcExpSrcLbl");
    const expPdfBtn = hostEl.querySelector("#lcExpPdf");
    const expPngBtn = hostEl.querySelector("#lcExpPng");
    const fixBtn = hostEl.querySelector("#lcFixBtn");
    const closeBtn = hostEl.querySelector("#lcCloseBtn");
    const stageEl = hostEl.querySelector("#lcStage");
    const errBarEl = hostEl.querySelector("#lcErrBar");
    const errMsgEl = hostEl.querySelector("#lcErrMsg");
    const errFixBtn = hostEl.querySelector("#lcErrFixBtn");
    const errDismissBtn = hostEl.querySelector("#lcErrDismissBtn");

    function updateResponsiveMode() {
      const isOpen = shellEl.classList.contains("has-live-canvas");
      if (!isOpen) {
        shellEl.classList.remove("is-canvas-overlay");
        return;
      }
      const wideEnough = window.innerWidth >= 960;
      const isFs = shellEl.classList.contains("is-fullscreen");
      const useOverlay = !(isFs && wideEnough);
      shellEl.classList.toggle("is-canvas-overlay", useOverlay);
    }

    function setExportMenuOpen(open) {
      exportMenuOpen = Boolean(open);
      exportMenu.classList.toggle("open", exportMenuOpen);
      exportBtn.classList.toggle("active", exportMenuOpen);
    }

    function clearErrorBar() {
      lastRuntimeError = null;
      errBarEl.classList.remove("show");
      errMsgEl.textContent = "";
    }

    function showErrorBar(msg, line) {
      const txt = line > 0 ? `${msg} (стр. ${line})` : msg;
      lastRuntimeError = { message: msg, line: Number(line) || 0, fullText: txt };
      errMsgEl.textContent = txt;
      errMsgEl.title = txt;
      errBarEl.classList.add("show");
    }

    function iconForType(type) {
      if (type === "svg") return "image";
      if (type === "mermaid") return "layers";
      if (type === "markdown") return "fileText";
      return "fileCode";
    }

    function extForType(type) {
      if (type === "svg") return "svg";
      if (type === "mermaid") return "svg";
      if (type === "markdown") return "md";
      return "html";
    }

    function syncHeader() {
      if (!activeArtifact) return;
      const type = activeArtifact.type;
      typeIcoEl.innerHTML = icon(iconForType(type), 14);
      const list = (currentTab && Array.isArray(currentTab.canvasArtifacts)) ? currentTab.canvasArtifacts : [];
      if (list.length > 1) {
        titleEl.style.display = "none";
        artSelEl.style.display = "";
        artSelEl.innerHTML = "";
        list.forEach((a) => {
          const opt = document.createElement("option");
          opt.value = a.id;
          opt.textContent = a.title || "Артефакт";
          artSelEl.appendChild(opt);
        });
        artSelEl.value = activeArtifact.id;
      } else {
        artSelEl.style.display = "none";
        titleEl.style.display = "";
        titleEl.textContent = activeArtifact.title || "Предпросмотр";
        titleEl.title = activeArtifact.filePath || activeArtifact.title || "";
      }
      expSrcLbl.textContent = type === "svg"
        ? "Сохранить SVG"
        : (type === "mermaid" ? "Сохранить SVG" : (type === "markdown" ? "Сохранить HTML" : "Сохранить HTML"));
      modePrevBtn.classList.toggle("active", viewMode === "preview");
      modeCodeBtn.classList.toggle("active", viewMode === "code");
    }

    function renderZoomableSvgStage(svgMarkup, fallbackNote = "") {
      stageEl.innerHTML = `
        <div class="lc-svg-wrap" id="lcSvgWrap">
          ${fallbackNote ? `<div class="lc-mermaid-note">${escHtml(fallbackNote)}</div>` : ""}
          <div class="lc-svg-viewport" id="lcSvgViewport">
            <div class="lc-svg-inner" id="lcSvgInner"></div>
          </div>
          <div class="lc-zoom-bar">
            <button type="button" class="lc-zoom-btn" id="lcZoomOut" title="Уменьшить">${icon("minus", 11)}</button>
            <button type="button" class="lc-zoom-pct" id="lcZoomReset" title="Сбросить масштаб (100%)">100%</button>
            <button type="button" class="lc-zoom-btn" id="lcZoomIn" title="Увеличить">${icon("plus", 11)}</button>
          </div>
        </div>
      `;
      const inner = stageEl.querySelector("#lcSvgInner");
      const vp = stageEl.querySelector("#lcSvgViewport");
      const pctBtn = stageEl.querySelector("#lcZoomReset");
      inner.innerHTML = svgMarkup;

      const applyZoom = (next) => {
        zoomLevel = Math.max(0.25, Math.min(3.0, Math.round(next * 20) / 20));
        inner.style.transform = `scale(${zoomLevel})`;
        pctBtn.textContent = `${Math.round(zoomLevel * 100)}%`;
      };
      applyZoom(zoomLevel);

      stageEl.querySelector("#lcZoomOut").addEventListener("click", () => applyZoom(zoomLevel - 0.15));
      stageEl.querySelector("#lcZoomIn").addEventListener("click", () => applyZoom(zoomLevel + 0.15));
      pctBtn.addEventListener("click", () => applyZoom(1));
      vp.addEventListener("wheel", (ev) => {
        if (ev.ctrlKey) {
          ev.preventDefault();
          applyZoom(zoomLevel + (ev.deltaY < 0 ? 0.15 : -0.15));
        }
      }, { passive: false });
    }

    function renderCodeStage() {
      if (!activeArtifact) return;
      const lang = activeArtifact.lang || activeArtifact.type || "code";
      const codeStr = String(activeArtifact.content || "");
      const highlighted = (deps && typeof deps.highlightCodeSafe === "function")
        ? deps.highlightCodeSafe(codeStr, lang)
        : escHtml(codeStr);
      stageEl.innerHTML = `
        <div class="lc-code-view">
          <div class="lc-code-bar">
            <span class="lc-code-lang">${escHtml(lang)} · ${codeStr.split(/\r?\n/).length} стр.</span>
            <button type="button" class="lc-btn" id="lcCodeCopyBtn">${icon("copy", 12)}<span>Копировать</span></button>
          </div>
          <pre class="lc-code-pre"><code>${highlighted}</code></pre>
        </div>
      `;
      const cpBtn = stageEl.querySelector("#lcCodeCopyBtn");
      if (cpBtn) {
        cpBtn.addEventListener("click", () => {
          if (deps && typeof deps.onCopyText === "function") deps.onCopyText(codeStr);
          cpBtn.innerHTML = `${icon("check", 12)}<span>Скопировано</span>`;
          setTimeout(() => { cpBtn.innerHTML = `${icon("copy", 12)}<span>Копировать</span>`; }, 1200);
        });
      }
    }

    function renderStage() {
      activeIframe = null;
      activeRenderToken = "";
      clearErrorBar();
      if (!activeArtifact) {
        stageEl.innerHTML = "";
        return;
      }
      syncHeader();

      if (viewMode === "code") {
        renderCodeStage();
        return;
      }

      const type = activeArtifact.type;
      const content = String(activeArtifact.content || "");

      if (type === "html") {
        activeRenderToken = `lc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const iframe = document.createElement("iframe");
        iframe.className = "lc-iframe";
        // СТРОГО sandbox="allow-scripts" БЕЗ allow-same-origin!
        iframe.setAttribute("sandbox", "allow-scripts");
        iframe.setAttribute("referrerpolicy", "no-referrer");
        iframe.srcdoc = injectErrorCatcherHtml(content, activeRenderToken);
        stageEl.innerHTML = "";
        stageEl.appendChild(iframe);
        activeIframe = iframe;
        return;
      }

      if (type === "svg") {
        zoomLevel = 1;
        renderZoomableSvgStage(content);
        return;
      }

      if (type === "mermaid") {
        zoomLevel = 1;
        const rendered = renderMermaidToSvg(content, readComputedThemePalette());
        if (rendered.ok && rendered.svg) {
          renderZoomableSvgStage(rendered.svg);
        } else {
          stageEl.innerHTML = `
            <div class="lc-mermaid-fallback">
              <div class="lc-mermaid-fb-head">
                <span>${icon("info", 14)} ${escHtml(rendered.reason || "Не удалось построить SVG-схему")}</span>
                <button type="button" class="lc-btn" id="lcMermaidToCodeBtn">${icon("code", 12)}<span>Открыть код</span></button>
              </div>
              <pre class="lc-code-pre"><code>${escHtml(content)}</code></pre>
            </div>
          `;
          const b = stageEl.querySelector("#lcMermaidToCodeBtn");
          if (b) b.addEventListener("click", () => { viewMode = "code"; renderStage(); });
        }
        return;
      }

      // markdown -> изолированная типографическая страница в iframe
      activeRenderToken = `lc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const mdDoc = buildExportHtml(activeArtifact, {
        theme: readComputedThemePalette(),
        formatMd: deps && deps.formatMd
      });
      const iframe = document.createElement("iframe");
      iframe.className = "lc-iframe is-md";
      iframe.setAttribute("sandbox", "allow-scripts");
      iframe.setAttribute("referrerpolicy", "no-referrer");
      iframe.srcdoc = mdDoc;
      stageEl.innerHTML = "";
      stageEl.appendChild(iframe);
      activeIframe = iframe;
    }

    // Безопасный приём ошибок только от текущего активного iframe с совпадающим токеном
    window.addEventListener("message", (ev) => {
      if (!activeIframe || !activeRenderToken) return;
      if (ev.source !== activeIframe.contentWindow) return;
      const d = ev.data;
      if (!d || d.__vektorCanvasErr !== true || d.token !== activeRenderToken) return;
      showErrorBar(String(d.message || "Ошибка JavaScript"), Number(d.line) || 0);
    });

    function openArtifact(tab, artInput, opts = {}) {
      if (!tab || !artInput) return;
      currentTab = tab;
      if (!Array.isArray(tab.canvasArtifacts)) tab.canvasArtifacts = [];

      const content = String(artInput.content || "");
      const type = artInput.type || detectArtifactType(artInput.lang || artInput.ext, content);
      const filePath = String(artInput.filePath || "").trim();
      const normFp = filePath ? normalizePathKey(filePath) : "";
      const title = String(artInput.title || (filePath ? filePath.split(/[\\/]/).pop() : "") || (type === "mermaid" ? "Диаграмма Mermaid" : type === "svg" ? "SVG-графика" : type === "markdown" ? "Документ Markdown" : "HTML-приложение")).trim();

      let existing = null;
      if (artInput.id) existing = tab.canvasArtifacts.find((a) => a.id === artInput.id);
      if (!existing && normFp) existing = tab.canvasArtifacts.find((a) => a.filePath && normalizePathKey(a.filePath) === normFp);

      if (existing) {
        existing.content = content;
        existing.type = type;
        existing.title = title;
        existing.lang = artInput.lang || existing.lang || type;
        if (filePath) existing.filePath = filePath;
        activeArtifact = existing;
      } else {
        const rec = {
          id: artInput.id || `art_${Date.now()}_${artSeq++}`,
          title,
          type,
          lang: artInput.lang || type,
          filePath,
          content
        };
        tab.canvasArtifacts.push(rec);
        if (tab.canvasArtifacts.length > 20) tab.canvasArtifacts.shift();
        activeArtifact = rec;
      }

      tab.activeCanvasId = activeArtifact.id;
      tab.canvasOpen = true;
      if (opts.mode === "code" || opts.mode === "preview") viewMode = opts.mode;
      else viewMode = "preview";

      shellEl.classList.add("has-live-canvas");
      updateResponsiveMode();
      renderStage();
    }

    function syncTab(tab) {
      currentTab = tab || null;
      setExportMenuOpen(false);
      if (!tab || !tab.canvasOpen || !Array.isArray(tab.canvasArtifacts) || !tab.canvasArtifacts.length) {
        activeArtifact = null;
        activeIframe = null;
        activeRenderToken = "";
        clearErrorBar();
        shellEl.classList.remove("has-live-canvas", "is-canvas-overlay");
        stageEl.innerHTML = "";
        return;
      }
      const found = tab.canvasArtifacts.find((a) => a.id === tab.activeCanvasId) || tab.canvasArtifacts[tab.canvasArtifacts.length - 1];
      activeArtifact = found;
      tab.activeCanvasId = found.id;
      shellEl.classList.add("has-live-canvas");
      updateResponsiveMode();
      renderStage();
    }

    function close() {
      setExportMenuOpen(false);
      if (currentTab) currentTab.canvasOpen = false;
      activeArtifact = null;
      activeIframe = null;
      activeRenderToken = "";
      clearErrorBar();
      shellEl.classList.remove("has-live-canvas", "is-canvas-overlay");
      stageEl.innerHTML = "";
    }

    function refreshIfFileOpen(tab, filePath, newContent) {
      if (!tab || !filePath || !Array.isArray(tab.canvasArtifacts)) return false;
      const norm = normalizePathKey(filePath);
      const hit = tab.canvasArtifacts.find((a) => a.filePath && normalizePathKey(a.filePath) === norm);
      if (!hit) return false;
      hit.content = String(newContent || "");
      if (currentTab === tab && tab.canvasOpen && activeArtifact && activeArtifact.id === hit.id) {
        renderStage();
      }
      return true;
    }

    // Перетаскиваемая граница ширины (pointer-events: none на iframe во время ресайза!)
    let resizing = false;
    let startX = 0;
    let startW = 0;
    resizeHandle.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0 || shellEl.classList.contains("is-canvas-overlay")) return;
      ev.preventDefault();
      resizing = true;
      startX = ev.clientX;
      startW = hostEl.getBoundingClientRect().width;
      shellEl.classList.add("is-canvas-resizing");
    });
    window.addEventListener("mousemove", (ev) => {
      if (!resizing) return;
      const maxPx = Math.max(360, Math.round(window.innerWidth * 0.62));
      const nextW = Math.max(340, Math.min(maxPx, Math.round(startW + (startX - ev.clientX))));
      shellEl.style.setProperty("--canvas-w", `${nextW}px`);
    });
    window.addEventListener("mouseup", () => {
      if (!resizing) return;
      resizing = false;
      shellEl.classList.remove("is-canvas-resizing");
      const curW = shellEl.style.getPropertyValue("--canvas-w");
      if (curW) {
        try { localStorage.setItem(CANVAS_WIDTH_KEY, curW); } catch (_) {}
      }
    });

    // Обработчики кнопок шапки
    modePrevBtn.addEventListener("click", () => {
      if (viewMode === "preview") return;
      viewMode = "preview";
      renderStage();
    });
    modeCodeBtn.addEventListener("click", () => {
      if (viewMode === "code") return;
      viewMode = "code";
      renderStage();
    });
    artSelEl.addEventListener("change", () => {
      if (!currentTab || !Array.isArray(currentTab.canvasArtifacts)) return;
      const hit = currentTab.canvasArtifacts.find((a) => a.id === artSelEl.value);
      if (hit) {
        activeArtifact = hit;
        currentTab.activeCanvasId = hit.id;
        renderStage();
      }
    });
    reloadBtn.addEventListener("click", () => renderStage());
    browserBtn.addEventListener("click", () => {
      if (!activeArtifact) return;
      if (activeArtifact.filePath && deps && deps.onOpenFile) {
        deps.onOpenFile(activeArtifact.filePath);
        return;
      }
      if (deps && deps.onOpenTemp) {
        const isRawSvg = activeArtifact.type === "svg";
        const content = isRawSvg
          ? activeArtifact.content
          : buildExportHtml(activeArtifact, { theme: readComputedThemePalette(), formatMd: deps.formatMd });
        deps.onOpenTemp({
          content,
          ext: isRawSvg ? "svg" : "html",
          title: activeArtifact.title || "preview"
        });
      }
    });

    exportBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setExportMenuOpen(!exportMenuOpen);
    });
    document.addEventListener("click", (ev) => {
      if (exportMenuOpen && (!ev.target || !exportMenu.contains(ev.target))) {
        setExportMenuOpen(false);
      }
    });

    expSrcBtn.addEventListener("click", async () => {
      setExportMenuOpen(false);
      if (!activeArtifact || !deps || !deps.onSaveFile) return;
      const type = activeArtifact.type;
      let content = activeArtifact.content;
      let ext = extForType(type);
      if (type === "mermaid") {
        const rendered = renderMermaidToSvg(activeArtifact.content, readComputedThemePalette());
        if (rendered.ok && rendered.svg) { content = rendered.svg; ext = "svg"; }
        else { ext = "mmd"; }
      } else if (type === "markdown") {
        content = buildExportHtml(activeArtifact, { theme: readComputedThemePalette(), formatMd: deps.formatMd });
        ext = "html";
      }
      const baseName = String(activeArtifact.title || "artifact").replace(/\.[^.]+$/, "");
      await deps.onSaveFile({ content, suggestedName: `${baseName}.${ext}`, ext });
    });

    expPdfBtn.addEventListener("click", async () => {
      setExportMenuOpen(false);
      if (!activeArtifact || !deps || !deps.onExportPdf) return;
      const html = buildExportHtml(activeArtifact, { theme: readComputedThemePalette(), formatMd: deps.formatMd });
      const baseName = String(activeArtifact.title || "artifact").replace(/\.[^.]+$/, "");
      await deps.onExportPdf({ html, suggestedName: `${baseName}.pdf` });
    });

    expPngBtn.addEventListener("click", async () => {
      setExportMenuOpen(false);
      if (!activeArtifact || !deps || !deps.onExportPng) return;
      const html = buildExportHtml(activeArtifact, { theme: readComputedThemePalette(), formatMd: deps.formatMd });
      const rect = stageEl.getBoundingClientRect();
      const baseName = String(activeArtifact.title || "artifact").replace(/\.[^.]+$/, "");
      await deps.onExportPng({
        html,
        width: Math.max(640, Math.round(rect.width) || 960),
        height: Math.max(480, Math.round(rect.height) || 700),
        suggestedName: `${baseName}.png`
      });
    });

    fixBtn.addEventListener("click", () => {
      if (!activeArtifact || !deps || !deps.onFixWithAi) return;
      deps.onFixWithAi(activeArtifact, null);
    });
    errFixBtn.addEventListener("click", () => {
      if (!activeArtifact || !deps || !deps.onFixWithAi) return;
      deps.onFixWithAi(activeArtifact, lastRuntimeError);
    });
    errDismissBtn.addEventListener("click", clearErrorBar);

    closeBtn.addEventListener("click", close);
    backBtn.addEventListener("click", close);
    toFsBtn.addEventListener("click", () => {
      if (deps && typeof deps.onExpandToFullscreen === "function") {
        deps.onExpandToFullscreen();
      }
    });

    // Закрытие по Esc, если фокус внутри панели и не открыта палитра Ctrl+K
    hostEl.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (deps && typeof deps.isCmdPaletteOpen === "function" && deps.isCmdPaletteOpen()) return;
        ev.preventDefault();
        ev.stopPropagation();
        close();
      }
    });

    window.addEventListener("resize", updateResponsiveMode);

    return {
      openArtifact,
      syncTab,
      close,
      refreshIfFileOpen,
      updateResponsiveMode,
      refreshTheme: () => {
        if (activeArtifact && (activeArtifact.type === "mermaid" || activeArtifact.type === "markdown") && viewMode === "preview") {
          renderStage();
        }
      },
      isOpen: () => shellEl.classList.contains("has-live-canvas"),
      getActiveArtifact: () => activeArtifact,
      setViewMode: (m) => { if (m === "preview" || m === "code") { viewMode = m; renderStage(); } }
    };
  }

  const api = {
    create,
    detectArtifactType,
    injectErrorCatcherHtml,
    renderMermaidToSvg,
    buildExportHtml
  };

  if (typeof window !== "undefined") window.VektorLiveCanvas = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
