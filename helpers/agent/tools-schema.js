// Реестр инструментов Vektor AI в каноническом формате OpenAI JSON Schema
// + конвертеры для OpenAI Chat Completions, OpenAI Responses API и Google Gemini API
// + валидатор вызовов инструментов перед исполнением.

const TOOL_DEFINITIONS = [
  // ==================== МЕТА-ИНСТРУМЕНТЫ (ВСЕГДА ДОСТУПНЫ АГЕНТУ) ====================
  {
    name: "update_plan",
    group: "meta",
    readOnly: true,
    gatedInStandard: false,
    description:
      "Update the live visual progress checklist for multi-step or coding tasks. Use concise Russian step titles. Set each step's status to 'pending', 'in_progress', or 'done'.",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          description: "Ordered list of plan steps (2 to 10 items).",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Short Russian step title." },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "done"],
                description: "Current step status."
              }
            },
            required: ["title", "status"]
          }
        }
      },
      required: ["steps"]
    }
  },
  {
    name: "ask_user_choices",
    group: "meta",
    readOnly: true,
    gatedInStandard: false,
    description:
      "Ask the user a blocking clarifying question with clickable choices BEFORE acting when intent or required parameters are genuinely ambiguous. NEVER call this after a task is already completed.",
    parameters: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "Brief clarifying question in Russian."
        },
        choices: {
          type: "array",
          description: "2 to 5 clickable Russian options.",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Short button label in Russian." },
              desc: { type: "string", description: "Optional brief description." },
              prompt: { type: "string", description: "Optional exact answer text when clicked." },
              needsInput: {
                type: "boolean",
                description: "If true, clicking asks the user to type extra details."
              }
            },
            required: ["label"]
          }
        }
      },
      required: ["question", "choices"]
    }
  },

  // ==================== ФАЙЛЫ И ПОИСК НА ПК ====================
  {
    name: "read_file",
    group: "base",
    readOnly: true,
    gatedInStandard: false,
    description:
      "Read a text/code file (UTF-8, UTF-16, Windows-1251) or extract text from Office/PDF documents (.docx, .xlsx, .pptx, .rtf, .pdf) with 1-indexed line numbers. Use start_line and end_line to read specific ranges of large files.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Absolute path or shortcut prefix (Desktop/..., Documents/..., Downloads/..., AppData/..., LocalAppData/...)."
        },
        start_line: {
          type: "integer",
          description: "Optional 1-indexed first line to read."
        },
        end_line: {
          type: "integer",
          description: "Optional 1-indexed last line to read (inclusive)."
        }
      },
      required: ["path"]
    }
  },
  {
    name: "write_file",
    group: "base",
    readOnly: false,
    gatedInStandard: false,
    description:
      "Create or overwrite a file with FULL complete content (NEVER use placeholders like '// ...' or 'rest unchanged'). Parent folders auto-create. Supports automatic compilation of Markdown into .docx, .xlsx (Markdown table with 1 Excel formula per cell), .pptx (slides separated by ---), and .rtf. Set open=true only if you want to open the created file when user enabled auto-open in settings (or call open_file explicitly).",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Target file path (e.g. 'Desktop/app.html', 'Desktop/report.docx', or absolute path)."
        },
        content: {
          type: "string",
          description: "Complete file content."
        },
        open: {
          type: "boolean",
          description: "Optional hint to open file after write (obeys user setting autoOpenCreatedFiles; use open_file to open unconditionally)."
        }
      },
      required: ["path", "content"]
    }
  },
  {
    name: "append_file",
    group: "base",
    readOnly: false,
    gatedInStandard: false,
    description: "Append text content to the end of an existing file (or create it if missing).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Target file path." },
        content: { type: "string", description: "Text to append." }
      },
      required: ["path", "content"]
    }
  },
  {
    name: "edit_file",
    group: "base",
    readOnly: false,
    gatedInStandard: false,
    description:
      "Make targeted exact-match replacements in an existing text/code file without rewriting the whole file. Provide either (target + replacement) for a single edit or edits[] for multiple non-overlapping edits. Each target must match uniquely.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to existing file." },
        target: { type: "string", description: "Exact existing snippet to replace (for single edit)." },
        replacement: { type: "string", description: "Replacement text (for single edit)." },
        edits: {
          type: "array",
          description: "Optional list of multiple exact replacements applied atomically.",
          items: {
            type: "object",
            properties: {
              target: { type: "string" },
              replacement: { type: "string" }
            },
            required: ["target", "replacement"]
          }
        }
      },
      required: ["path"]
    }
  },
  {
    name: "list_dir",
    group: "base",
    readOnly: true,
    gatedInStandard: false,
    description: "List files and subdirectories in a folder (instant, no confirmation required).",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Folder path (e.g. 'Desktop', 'Downloads', 'Documents', or full Windows path)."
        }
      },
      required: ["path"]
    }
  },
  {
    name: "find_files",
    group: "base",
    readOnly: true,
    gatedInStandard: false,
    description: "Recursively find files or folders matching a wildcard pattern (e.g. '*.py', '*report*'). Instant read-only search.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Root folder to search (e.g. 'Desktop', 'Downloads', 'C:\\Projects')." },
        pattern: { type: "string", description: "Glob/wildcard pattern or substring (default '*')." },
        max_depth: { type: "integer", description: "Maximum recursion depth (1..8, default 4)." }
      },
      required: ["path"]
    }
  },
  {
    name: "grep_search",
    group: "base",
    readOnly: true,
    gatedInStandard: false,
    description: "Search for text or regex inside files under a folder or single file, returning matching file paths and 1-indexed line numbers.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Folder or file path to search." },
        query: { type: "string", description: "Text or regular expression to search for." },
        is_regex: { type: "boolean", description: "Treat query as regex (default false)." },
        glob: { type: "string", description: "Optional filename wildcard filter (e.g. '*.js', '*.py')." }
      },
      required: ["path", "query"]
    }
  },
  {
    name: "mkdir",
    group: "base",
    readOnly: false,
    gatedInStandard: false,
    description: "Create a directory (including nested parent directories).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Folder path to create." }
      },
      required: ["path"]
    }
  },
  {
    name: "rename_move",
    group: "base",
    readOnly: false,
    gatedInStandard: false,
    description: "Rename or move a file or directory.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "Current source path." },
        to: { type: "string", description: "New destination path." }
      },
      required: ["from", "to"]
    }
  },
  {
    name: "open_file",
    group: "base",
    readOnly: false,
    gatedInStandard: false,
    description: "Open a file with its default Windows application, or open a folder in File Explorer.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File or folder path." }
      },
      required: ["path"]
    }
  },
  {
    name: "show_in_folder",
    group: "base",
    readOnly: true,
    gatedInStandard: false,
    description: "Open File Explorer and highlight the specified file.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to reveal." }
      },
      required: ["path"]
    }
  },
  {
    name: "delete_to_trash",
    group: "base",
    readOnly: false,
    gatedInStandard: true,
    description: "Move a file or folder safely to the Windows Recycle Bin (critical OS paths are always protected).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File or folder path to move to Recycle Bin." }
      },
      required: ["path"]
    }
  },

  // ==================== ТЕРМИНАЛ, ИНТЕРНЕТ, ПРОГРАММЫ ====================
  {
    name: "run_command",
    group: "base",
    readOnly: false,
    gatedInStandard: true,
    description:
      "Execute a Windows command via Windows PowerShell 5.1 (default; do NOT chain with && or || — use ';' instead) or cmd.exe. Use background=true for long-running jobs (>25s) so they run detached without blocking or polling.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Command string to execute." },
        shell: {
          type: "string",
          enum: ["powershell", "cmd"],
          description: "Shell to use: 'powershell' (default) or 'cmd'."
        },
        cwd: { type: "string", description: "Optional working directory (default Desktop)." },
        timeout_sec: { type: "integer", description: "Optional timeout in seconds (10..120, default 45)." },
        background: {
          type: "boolean",
          description: "If true, launch detached in a visible terminal/background process and return immediately with PID."
        }
      },
      required: ["command"]
    }
  },
  {
    name: "web_search",
    group: "base",
    readOnly: true,
    gatedInStandard: false,
    description: "Search the web for current information, docs, prices, weather, or download pages.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query." }
      },
      required: ["query"]
    }
  },
  {
    name: "fetch_url",
    group: "base",
    readOnly: true,
    gatedInStandard: false,
    description: "Fetch and extract readable text and download links from a web page URL.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "HTTP/HTTPS URL to fetch." }
      },
      required: ["url"]
    }
  },
  {
    name: "search_program",
    group: "base",
    readOnly: true,
    gatedInStandard: false,
    description: "Search official Windows packages via winget before installing software.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Application name to search in winget." }
      },
      required: ["query"]
    }
  },
  {
    name: "install_program",
    group: "base",
    readOnly: false,
    gatedInStandard: true,
    description: "Install an official Windows package via winget using its exact wingetId.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Human-readable program name." },
        wingetId: { type: "string", description: "Exact winget package ID (e.g. 'VideoLAN.VLC')." }
      },
      required: ["name", "wingetId"]
    }
  },
  {
    name: "download_file",
    group: "base",
    readOnly: false,
    gatedInStandard: true,
    description: "Download a file from a direct HTTP/HTTPS URL into Downloads.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Direct file URL." },
        filename: { type: "string", description: "Optional destination filename." }
      },
      required: ["url"]
    }
  },
  {
    name: "manage_automation",
    group: "base",
    readOnly: false,
    gatedInStandard: false,
    description:
      "Manage persistent local Vektor AI automations: reminders/timers (0 RUB), scheduled or watched folder sorting with preview & rollback (0 RUB), and scheduled AI briefings (weather + CBR rates + news). Use action='list'|'create'|'update'|'toggle'|'delete'|'run_now'|'preview_sort'|'rollback_sort'.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "create", "update", "toggle", "delete", "run_now", "preview_sort", "rollback_sort"],
          description: "Automation operation to execute."
        },
        id: { type: "string", description: "Rule ID (for update/toggle/delete/run_now) or run ID (for rollback_sort)." },
        kind: {
          type: "string",
          enum: ["reminder", "folder_sort", "ai_briefing"],
          description: "Rule type (required for create)."
        },
        name: { type: "string", description: "Short human-readable Russian rule name." },
        enabled: { type: "boolean", description: "Whether the rule is active." },
        trigger_type: {
          type: "string",
          enum: ["once", "daily", "weekly", "interval", "folder_watch"],
          description: "Schedule or watcher trigger type."
        },
        time: { type: "string", description: "Local clock time in HH:MM format (e.g. '09:00', '21:00')." },
        days: {
          type: "array",
          description: "ISO weekdays 1..7 (1=Mon..7=Sun) for weekly trigger.",
          items: { type: "integer" }
        },
        delay_minutes: { type: "number", description: "Minutes from now for trigger_type='once'." },
        run_at_iso: { type: "string", description: "Exact ISO-8601 timestamp for trigger_type='once'." },
        interval_minutes: { type: "integer", description: "Repeat period in minutes for trigger_type='interval'." },
        message: { type: "string", description: "Reminder message text." },
        speak: { type: "boolean", description: "Read notification aloud via TTS." },
        folder_path: { type: "string", description: "Folder path for folder_sort or preview_sort (e.g. 'Downloads')." },
        prompt: { type: "string", description: "Custom AI instruction for ai_briefing." },
        weather: { type: "boolean", description: "Include weather in ai_briefing." },
        city: { type: "string", description: "City name for weather in ai_briefing." },
        rates: { type: "boolean", description: "Include CBR USD/EUR/CNY rates in ai_briefing." },
        news: { type: "boolean", description: "Include top news headlines in ai_briefing." },
        max_rub_per_run: { type: "number", description: "Max RUB spend cap per ai_briefing run (default 0.50)." }
      },
      required: ["action"]
    }
  },

  // ==================== PRO: ПЕСОЧНИЦА, ОКНА И GUI ====================
  {
    name: "verify_code",
    group: "pro",
    readOnly: true,
    gatedInStandard: false,
    description:
      "Verify a local code file in a hidden isolated sandbox (HTML/JS in headless Chromium with console errors, key-press diff % and real screenshot; JS via V8; Python via py_compile + imports; JSON/CSS validator). Not visible on desktop — never click on it with mouse tools.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to code/HTML file to verify." }
      },
      required: ["path"]
    }
  },
  {
    name: "check_runtime",
    group: "pro",
    readOnly: true,
    gatedInStandard: false,
    description: "Check installed runtimes (Python, Node.js, etc.) or a specific Python/Node package.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "'all', 'python', 'node', or package name." }
      }
    }
  },
  {
    name: "open_url",
    group: "base",
    readOnly: false,
    gatedInStandard: false,
    description: "Open a URL in the user's default web browser.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full HTTP/HTTPS URL." }
      },
      required: ["url"]
    }
  },
  {
    name: "open_app",
    group: "base",
    readOnly: false,
    gatedInStandard: false,
    description: "Launch a Windows desktop application by name or executable (e.g. 'notepad', 'calc', 'chrome', 'edge', 'telegram').",
    parameters: {
      type: "object",
      properties: {
        app: { type: "string", description: "App name or executable path." }
      },
      required: ["app"]
    }
  },
  {
    name: "window_list",
    group: "pro",
    readOnly: true,
    gatedInStandard: false,
    description: "List all visible top-level Windows desktop windows with titles, handles, and bounds.",
    parameters: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "window_focus",
    group: "pro",
    readOnly: false,
    gatedInStandard: false,
    description: "Bring an open window matching query substring to the foreground.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Window title or process substring (e.g. 'Edge', 'Блокнот')." }
      },
      required: ["query"]
    }
  },
  {
    name: "screen_observe",
    group: "pro",
    readOnly: true,
    gatedInStandard: false,
    description:
      "Capture the screen (or a zoomed crop region) with a coordinate grid, cursor crosshair, and interactive UIA element list. Use crop for tiny targets or dense UI.",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          enum: ["active", "full"],
          description: "Capture active window monitor ('active', default) or full desktop ('full')."
        },
        crop: {
          type: "object",
          description: "Optional zoom region in screen coordinates.",
          properties: {
            x: { type: "integer" },
            y: { type: "integer" },
            w: { type: "integer" },
            h: { type: "integer" }
          },
          required: ["x", "y", "w", "h"]
        }
      }
    }
  },
  {
    name: "ui_tree",
    group: "pro",
    readOnly: true,
    gatedInStandard: false,
    description:
      "Inspect interactive Windows UI Automation elements of a window. Pass 'query' to deep-search matching elements across the entire window/web page tree (including browser DOM); omit 'query' to list top-level interactive elements.",
    parameters: {
      type: "object",
      properties: {
        window: { type: "string", description: "Optional window title substring or hwnd (defaults to active app window)." },
        query: { type: "string", description: "Optional element text filter for deep UIA search across the full page/window tree." }
      }
    }
  },
  {
    name: "click_text",
    group: "pro",
    readOnly: false,
    gatedInStandard: false,
    description:
      "Primary GUI click tool: locate visible text via UIA + 1:1 OCR and click its center accurately.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "Exact or substring label visible on screen." },
        button: { type: "string", enum: ["left", "right", "double", "move"], description: "Click mode (default 'left')." },
        index: { type: "integer", description: "Optional 0-based match index when multiple matches exist." },
        nearX: { type: "integer", description: "Optional preferred X coordinate." },
        nearY: { type: "integer", description: "Optional preferred Y coordinate." }
      },
      required: ["text"]
    }
  },
  {
    name: "find_text",
    group: "pro",
    readOnly: true,
    gatedInStandard: false,
    description: "Find screen coordinates of visible text via UIA + OCR without clicking.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to locate on screen." }
      },
      required: ["text"]
    }
  },
  {
    name: "mouse_move",
    group: "pro",
    readOnly: false,
    gatedInStandard: false,
    description: "Move the mouse cursor to absolute screen coordinates (x, y).",
    parameters: {
      type: "object",
      properties: {
        x: { type: "integer" },
        y: { type: "integer" }
      },
      required: ["x", "y"]
    }
  },
  {
    name: "mouse_click",
    group: "pro",
    readOnly: false,
    gatedInStandard: false,
    description: "Click at absolute screen coordinates (x, y). Prefer click_text whenever the target has a visible label.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "integer" },
        y: { type: "integer" },
        button: { type: "string", enum: ["left", "right", "double"], description: "Mouse button (default 'left')." }
      },
      required: ["x", "y"]
    }
  },
  {
    name: "mouse_scroll",
    group: "pro",
    readOnly: false,
    gatedInStandard: false,
    description:
      "Scroll the mouse wheel at (x, y). ALWAYS prefer direction ('down' or 'up') + positive amount (default 600). Legacy signed delta is also supported (negative=down, positive=up).",
    parameters: {
      type: "object",
      properties: {
        x: { type: "integer" },
        y: { type: "integer" },
        direction: { type: "string", enum: ["down", "up"], description: "Scroll direction: 'down' or 'up' (preferred over delta)." },
        amount: { type: "integer", description: "Positive scroll distance in wheel units (default 600; e.g. 400=small, 800=large)." },
        delta: { type: "integer", description: "Optional legacy signed wheel delta (negative=down, positive=up). Ignored if direction is set." }
      },
      required: ["x", "y"]
    }
  },
  {
    name: "type_text",
    group: "pro",
    readOnly: false,
    gatedInStandard: false,
    description:
      "Type or paste Unicode text into a target window. ALWAYS pass 'window' (substring of target window title) so input never leaks into the wrong app.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to type." },
        window: { type: "string", description: "Target window title substring." },
        pressEnter: { type: "boolean", description: "Press Enter after typing (default false)." }
      },
      required: ["text"]
    }
  },
  {
    name: "hotkey",
    group: "pro",
    readOnly: false,
    gatedInStandard: false,
    description: "Press a keyboard shortcut (e.g. 'Ctrl+L', 'Ctrl+S', 'Enter', 'PageDown', 'f'). Never use Alt+F4, Win+D, Win+M, or Ctrl+W on user windows.",
    parameters: {
      type: "object",
      properties: {
        combo: { type: "string", description: "Key or shortcut combination." }
      },
      required: ["combo"]
    }
  },
  {
    name: "wait",
    group: "pro",
    readOnly: true,
    gatedInStandard: false,
    description: "Pause briefly (milliseconds, capped at 2200ms) for UI/page transitions.",
    parameters: {
      type: "object",
      properties: {
        ms: { type: "integer", description: "Milliseconds to wait (100..2200)." }
      },
      required: ["ms"]
    }
  },
  {
    name: "hide_self",
    group: "pro",
    readOnly: false,
    gatedInStandard: false,
    description:
      "Silently hide Vektor AI windows without stealing focus. Call ONLY as a final step when the user asked to hide/close the assistant and the goal is verified.",
    parameters: {
      type: "object",
      properties: {}
    }
  }
];

const TOOL_MAP = new Map(TOOL_DEFINITIONS.map((t) => [t.name, t]));

function getActiveToolDefs({ agentProEnabled = false } = {}) {
  return TOOL_DEFINITIONS.filter((t) => t.group !== "pro" || Boolean(agentProEnabled));
}

function getToolsForOpenAI(opts = {}) {
  return getActiveToolDefs(opts).map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters
    }
  }));
}

function getToolsForResponsesApi(opts = {}) {
  return getActiveToolDefs(opts).map((t) => ({
    type: "function",
    name: t.name,
    description: t.description,
    parameters: t.parameters
  }));
}

function toGeminiSchema(schema) {
  if (!schema || typeof schema !== "object") return { type: "OBJECT", properties: {} };
  const mapType = (t) => {
    const up = String(t || "string").toUpperCase();
    if (["STRING", "NUMBER", "INTEGER", "BOOLEAN", "ARRAY", "OBJECT"].includes(up)) return up;
    return "STRING";
  };
  const out = { type: mapType(schema.type) };
  if (schema.description) out.description = String(schema.description);
  if (Array.isArray(schema.enum) && schema.enum.length) out.enum = schema.enum.map(String);
  if (out.type === "OBJECT") {
    out.properties = {};
    const props = schema.properties || {};
    for (const [k, v] of Object.entries(props)) {
      out.properties[k] = toGeminiSchema(v);
    }
    if (Array.isArray(schema.required) && schema.required.length) {
      out.required = schema.required.slice();
    }
  } else if (out.type === "ARRAY" && schema.items) {
    out.items = toGeminiSchema(schema.items);
  }
  return out;
}

function getToolsForGemini(opts = {}) {
  return [
    {
      functionDeclarations: getActiveToolDefs(opts).map((t) => ({
        name: t.name,
        description: t.description,
        parameters: toGeminiSchema(t.parameters)
      }))
    }
  ];
}

function validateToolCallArgs(name, rawArgs) {
  const toolName = String(name || "").trim();
  const def = TOOL_MAP.get(toolName);
  if (!def) {
    return {
      ok: false,
      error: `Unknown tool "${toolName}".`,
      hint: `Available tools: ${TOOL_DEFINITIONS.map((t) => t.name).join(", ")}`
    };
  }
  let args = rawArgs;
  if (typeof rawArgs === "string") {
    const trimmed = rawArgs.trim();
    if (!trimmed) {
      args = {};
    } else {
      try {
        args = JSON.parse(trimmed);
      } catch (err) {
        return {
          ok: false,
          error: `Invalid JSON in arguments for "${toolName}": ${err.message}`,
          hint: `Return valid JSON object matching required fields: ${(def.parameters.required || []).join(", ") || "(none)"}`
        };
      }
    }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return {
      ok: false,
      error: `Arguments for "${toolName}" must be a JSON object.`,
      hint: `Required fields: ${(def.parameters.required || []).join(", ") || "(none)"}`
    };
  }
  const req = Array.isArray(def.parameters && def.parameters.required) ? def.parameters.required : [];
  const missing = req.filter((k) => {
    const v = args[k];
    return v === undefined || v === null || (typeof v === "string" && v.trim() === "" && k !== "content" && k !== "replacement");
  });
  if (missing.length) {
    return {
      ok: false,
      error: `Missing required parameter(s) for "${toolName}": ${missing.join(", ")}`,
      hint: `Provide all required fields: ${req.join(", ")}`
    };
  }
  if (toolName === "edit_file") {
    const hasEditsArr = Array.isArray(args.edits) && args.edits.length > 0;
    if (hasEditsArr) {
      for (let i = 0; i < args.edits.length; i++) {
        const el = args.edits[i];
        if (!el || typeof el !== "object" || typeof el.target !== "string" || !el.target) {
          return {
            ok: false,
            error: `edit_file edits[${i}] is missing a non-empty "target" string.`,
            hint: `Each item in edits[] must have { target: "...", replacement: "..." }.`
          };
        }
        if (el.replacement === undefined || el.replacement === null || typeof el.replacement !== "string") {
          return {
            ok: false,
            error: `edit_file edits[${i}] is missing "replacement" string (empty "" is allowed for deletion).`,
            hint: `Pass replacement: "" to delete target, or a string replacement.`
          };
        }
      }
    } else {
      if (typeof args.target !== "string" || !args.target) {
        return {
          ok: false,
          error: `edit_file requires either "target" + "replacement" or a non-empty "edits" array.`,
          hint: `Pass { path, target, replacement } or { path, edits: [{ target, replacement }] }.`
        };
      }
      if (args.replacement === undefined || args.replacement === null || typeof args.replacement !== "string") {
        return {
          ok: false,
          error: `edit_file is missing "replacement" string (empty "" is allowed for deletion).`,
          hint: `Pass replacement: "" to delete target, or a string replacement.`
        };
      }
    }
  }
  if (toolName === "mouse_scroll") {
    const dir = String(args.direction || "").trim().toLowerCase();
    const hasDir = dir === "down" || dir === "up";
    const hasDelta = args.delta !== undefined && args.delta !== null && args.delta !== "" && isFinite(Number(args.delta)) && Number(args.delta) !== 0;
    if (!hasDir && !hasDelta) {
      return {
        ok: false,
        error: `mouse_scroll requires direction ("down" or "up") or a non-zero delta.`,
        hint: `Pass { x, y, direction: "down", amount: 600 } (or "up").`
      };
    }
  }
  if (toolName === "manage_automation") {
    const validActions = ["list", "create", "update", "toggle", "delete", "run_now", "preview_sort", "rollback_sort"];
    const actName = String(args.action || "").trim();
    if (!validActions.includes(actName)) {
      return {
        ok: false,
        error: `manage_automation invalid action "${actName}".`,
        hint: `Use one of: ${validActions.join(", ")}.`
      };
    }
    if (actName === "create") {
      const k = String(args.kind || "").trim();
      if (!["reminder", "folder_sort", "ai_briefing"].includes(k)) {
        return {
          ok: false,
          error: `manage_automation action="create" requires kind ("reminder", "folder_sort", or "ai_briefing").`,
          hint: `Pass kind="reminder" | "folder_sort" | "ai_briefing".`
        };
      }
    }
    if (["update", "toggle", "delete", "run_now"].includes(actName) && !String(args.id || "").trim()) {
      return {
        ok: false,
        error: `manage_automation action="${actName}" requires non-empty "id".`,
        hint: `Call manage_automation(action="list") first to get rule IDs.`
      };
    }
  }
  return { ok: true, def, args };
}

const OLLAMA_LITE_TOOL_NAMES = [
  "list_dir",
  "find_files",
  "grep_search",
  "read_file",
  "write_file",
  "edit_file",
  "mkdir",
  "rename_move",
  "delete_to_trash",
  "run_command",
  "open_file",
  "open_url",
  "open_app",
  "web_search"
];

const OLLAMA_LITE_SHORT_DESC = {
  list_dir: "List files and folders inside a directory.",
  find_files: "Find files by glob pattern (e.g. *.js, *report*).",
  grep_search: "Search text or regex inside files.",
  read_file: "Read file text (supports .txt, code, .docx, .xlsx, .pptx, .pdf).",
  write_file: "Create or overwrite a file (auto-compiles .docx/.xlsx/.pptx/.rtf from Markdown).",
  edit_file: "Replace an exact substring in an existing file.",
  mkdir: "Create a new directory.",
  rename_move: "Rename or move a file or directory.",
  delete_to_trash: "Move a file or subfolder to Windows Recycle Bin.",
  run_command: "Run a PowerShell or cmd command on Windows.",
  open_file: "Open a file with its default Windows application.",
  open_url: "Open a URL in the user's browser.",
  open_app: "Launch an installed Windows application.",
  web_search: "Search the web and return top results."
};

function compactSchemaForLocal(schema) {
  if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
  const out = {};
  if (schema.type) out.type = schema.type;
  if (Array.isArray(schema.enum)) out.enum = schema.enum;
  if (Array.isArray(schema.required)) out.required = schema.required;
  if (schema.items && typeof schema.items === "object") {
    out.items = compactSchemaForLocal(schema.items);
  }
  if (schema.properties && typeof schema.properties === "object") {
    out.properties = {};
    for (const [k, v] of Object.entries(schema.properties)) {
      out.properties[k] = compactSchemaForLocal(v);
    }
  }
  return out;
}

function getToolsForOllamaLite() {
  return OLLAMA_LITE_TOOL_NAMES
    .map((name) => TOOL_MAP.get(name))
    .filter(Boolean)
    .map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: OLLAMA_LITE_SHORT_DESC[t.name] || String(t.description || "").split(/\.\s+/)[0].slice(0, 85),
        parameters: compactSchemaForLocal(t.parameters)
      }
    }));
}

module.exports = {
  TOOL_DEFINITIONS,
  TOOL_MAP,
  OLLAMA_LITE_TOOL_NAMES,
  getActiveToolDefs,
  getToolsForOpenAI,
  getToolsForResponsesApi,
  getToolsForGemini,
  getToolsForOllamaLite,
  validateToolCallArgs
};
