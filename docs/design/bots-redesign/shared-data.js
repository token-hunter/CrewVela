/* CrewVela Bots Redesign Prototypes — Shared Realistic Dataset, Bloub-inspired Avatars & Icons */
(function () {
  const BOT_AGENT_NAMES = {
    codex: "Codex",
    claude_code: "Claude Code",
    antigravity: "Google Antigravity",
    deepseek_harness: "DeepSeek Harness",
    opencode: "OpenCode",
    pi: "Pi",
  };

  const PERMISSION_CHOICES = {
    codex: [
      { value: "codex_ask", label: "每次询问", expands: false },
      { value: "codex_auto_review", label: "自动审查写入", expands: false },
      { value: "codex_full", label: "完全自主执行", expands: true },
    ],
    claude_code: [
      { value: "claude_manual", label: "手动确认", expands: false },
      { value: "claude_accept_edits", label: "自动接受编辑", expands: false },
      { value: "claude_plan", label: "仅规划模式", expands: false },
      { value: "claude_auto", label: "智能授权", expands: true },
      { value: "claude_yolo", label: "跳过全部确认", expands: true },
    ],
    antigravity: [
      { value: "antigravity_review", label: "审慎模式", expands: false },
      { value: "antigravity_default", label: "默认平衡", expands: false },
      { value: "antigravity_auto", label: "自动执行", expands: true },
      { value: "antigravity_turbo", label: "极速全自动", expands: true },
    ],
    deepseek_harness: [
      { value: "deepseek_read_only", label: "仅只读分析", expands: false },
      { value: "deepseek_workspace", label: "工作区读写", expands: false },
      { value: "deepseek_full", label: "完全执行", expands: true },
    ],
    opencode: [
      { value: "opencode_restrict_changes", label: "限制代码变更", expands: false },
    ],
    pi: [
      { value: "pi_read_only", label: "仅只读", expands: false },
      { value: "pi_ask_each_tool", label: "逐工具确认", expands: false },
    ],
  };

  const MODEL_OPTIONS = {
    codex: {
      model: [
        { value: "gpt-5.4", label: "GPT-5.4" },
        { value: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
        { value: "o3-pro", label: "o3-pro" },
      ],
      reasoning: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
        { value: "xhigh", label: "Extra High" },
      ],
    },
    claude_code: {
      model: [
        { value: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
        { value: "claude-opus-4-6", label: "Claude Opus 4.6" },
      ],
      reasoning: [
        { value: "default", label: "默认" },
        { value: "extended", label: "深度思考" },
      ],
    },
    antigravity: {
      model: [
        { value: "gemini-3-pro", label: "Gemini 3 Pro" },
        { value: "gemini-3-flash", label: "Gemini 3 Flash" },
      ],
      reasoning: [
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
      ],
    },
    deepseek_harness: {
      model: [
        { value: "deepseek-r1", label: "DeepSeek R1" },
        { value: "deepseek-v3.2", label: "DeepSeek V3.2" },
      ],
      reasoning: [{ value: "high", label: "High" }],
    },
    opencode: {
      model: [{ value: "claude-opus-4-6", label: "Claude Opus 4.6" }],
      reasoning: [{ value: "medium", label: "Medium" }],
    },
    pi: {
      model: [{ value: "pi-fast", label: "Pi Fast" }],
      reasoning: [{ value: "default", label: "默认" }],
    },
  };

  const BUILT_IN_SKILLS = [
    { id: "crewvela:bot:review", name: "代码审查", builtin: true },
    { id: "crewvela:bot:release", name: "发布检查", builtin: true },
    { id: "crewvela:bot:brief", name: "项目简报", builtin: true },
    { id: "crewvela:bot:diagnose", name: "问题排查", builtin: true },
  ];

  const DIRECTORY_SKILLS = [
    { id: "code-review", name: "code-review" },
    { id: "release-checklist", name: "release-checklist" },
    { id: "diagnosing-bugs", name: "diagnosing-bugs" },
    { id: "security-audit", name: "security-audit" },
    { id: "domain-modeling", name: "domain-modeling" },
    { id: "changelog-gen", name: "changelog-gen" },
  ];

  const MCP_SERVICES = [
    { id: "mcp-github", config: { name: "GitHub MCP", enabled: true, agents: ["codex", "claude_code", "antigravity", "deepseek_harness", "opencode"] } },
    { id: "mcp-sentry", config: { name: "Sentry 日志追踪", enabled: true, agents: ["codex", "claude_code", "antigravity"] } },
    { id: "mcp-postgres", config: { name: "本地 Postgres 只读", enabled: true, agents: ["antigravity", "claude_code", "opencode"] } },
    { id: "mcp-playwright", config: { name: "Playwright UI 验收", enabled: true, agents: ["codex", "claude_code", "antigravity"] } },
  ];

  const PROJECTS = [
    { id: "p1", name: "CrewVela Desktop", path: "F:/project/CrewVela-public" },
    { id: "p2", name: "CrewVela Runtime", path: "F:/project/crewvela-runtime" },
    { id: "p3", name: "Design Tokens Kit", path: "F:/project/crewvela-tokens" },
  ];

  const AVATAR_META = {
    bot: { label: "默认", color: "#b474f4", darkBg: "#251d2f", lightBg: "#f6f1fe", shape: "squircle", eyes: "calm" },
    review: { label: "审查", color: "#4699fe", darkBg: "#162232", lightBg: "#ecf4ff", shape: "circle", eyes: "focused" },
    release: { label: "发布", color: "#07b655", darkBg: "#152619", lightBg: "#ebf7ed", shape: "pebble", eyes: "happy" },
    brief: { label: "简报", color: "#e5a50a", darkBg: "#2a200d", lightBg: "#faf2e6", shape: "cloud", eyes: "wink" },
    diagnose: { label: "排查", color: "#f75d59", darkBg: "#311b19", lightBg: "#ffefed", shape: "hex", eyes: "alert" },
  };

  function renderBloubSvg(avatarKey, size) {
    const meta = AVATAR_META[avatarKey] || AVATAR_META.bot;
    const s = size || 36;
    const uid = "bl_" + avatarKey + "_" + Math.random().toString(36).slice(2, 7);
    let bodyPath = "";
    switch (meta.shape) {
      case "circle":
        bodyPath = `<circle cx="50" cy="52" r="38" fill="url(#${uid})" />`;
        break;
      case "pebble":
        bodyPath = `<path d="M50 14 C75 14, 90 29, 88 54 C86 78, 71 90, 49 89 C25 88, 12 75, 13 51 C14 27, 27 14, 50 14 Z" fill="url(#${uid})" />`;
        break;
      case "cloud":
        bodyPath = `<path d="M32 23 C40 13, 60 13, 68 23 C81 24, 90 36, 87 50 C90 66, 79 84, 62 86 C55 90, 45 90, 38 86 C21 84, 10 66, 13 50 C10 36, 19 24, 32 23 Z" fill="url(#${uid})" />`;
        break;
      case "hex":
        bodyPath = `<path d="M50 12 L81 28 C86 31, 88 35, 88 41 L88 64 C88 70, 86 74, 81 77 L50 92 L19 77 C14 74, 12 70, 12 64 L12 41 C12 35, 14 31, 19 28 Z" fill="url(#${uid})" />`;
        break;
      default:
        bodyPath = `<rect x="13" y="14" width="74" height="74" rx="28" fill="url(#${uid})" />`;
    }
    let eyes = "";
    if (meta.eyes === "focused") {
      eyes = `
        <ellipse cx="38" cy="51" rx="4.2" ry="6.2" fill="#0d0d10"/>
        <ellipse cx="62" cy="51" rx="4.2" ry="6.2" fill="#0d0d10"/>
        <circle cx="39.5" cy="48.5" r="1.5" fill="#fff" opacity="0.9"/>
        <circle cx="63.5" cy="48.5" r="1.5" fill="#fff" opacity="0.9"/>
      `;
    } else if (meta.eyes === "happy") {
      eyes = `
        <path d="M32 52 Q38 44 44 52" stroke="#0d0d10" stroke-width="4.4" stroke-linecap="round" fill="none"/>
        <path d="M56 52 Q62 44 68 52" stroke="#0d0d10" stroke-width="4.4" stroke-linecap="round" fill="none"/>
      `;
    } else if (meta.eyes === "wink") {
      eyes = `
        <ellipse cx="38" cy="51" rx="4.2" ry="5.6" fill="#0d0d10"/>
        <circle cx="39.5" cy="49" r="1.4" fill="#fff" opacity="0.9"/>
        <path d="M56 51 Q62 46 68 51" stroke="#0d0d10" stroke-width="4.2" stroke-linecap="round" fill="none"/>
      `;
    } else if (meta.eyes === "alert") {
      eyes = `
        <circle cx="38" cy="51" r="5.2" fill="#0d0d10"/>
        <circle cx="62" cy="51" r="5.2" fill="#0d0d10"/>
        <circle cx="39.6" cy="49.2" r="1.8" fill="#fff"/>
        <circle cx="63.6" cy="49.2" r="1.8" fill="#fff"/>
      `;
    } else {
      eyes = `
        <ellipse cx="38" cy="51" rx="4.5" ry="6.8" fill="#0d0d10"/>
        <ellipse cx="62" cy="51" rx="4.5" ry="6.8" fill="#0d0d10"/>
        <circle cx="39.6" cy="48.4" r="1.6" fill="#fff" opacity="0.92"/>
        <circle cx="63.6" cy="48.4" r="1.6" fill="#fff" opacity="0.92"/>
      `;
    }
    return `
      <svg class="bloub-svg" width="${s}" height="${s}" viewBox="0 0 100 100" aria-hidden="true">
        <defs>
          <radialGradient id="${uid}" cx="35%" cy="28%" r="72%">
            <stop offset="0%" stop-color="#ffffff" stop-opacity="0.34"/>
            <stop offset="28%" stop-color="${meta.color}" stop-opacity="1"/>
            <stop offset="100%" stop-color="${meta.color}" stop-opacity="0.82"/>
          </radialGradient>
        </defs>
        ${bodyPath}
        <ellipse cx="38" cy="29" rx="14" ry="7" fill="#ffffff" opacity="0.22" transform="rotate(-18 38 29)"/>
        ${eyes}
      </svg>
    `;
  }

  function renderAvatarHtml(avatarKey, size) {
    const meta = AVATAR_META[avatarKey] || AVATAR_META.bot;
    return `<span class="ob-avatar" style="--av-size:${size || 36}px;--av-color:${meta.color}" data-avatar="${avatarKey || "bot"}">${renderBloubSvg(avatarKey, size || 36)}</span>`;
  }

  function renderGroupClusterHtml(memberProfiles, size) {
    const sz = size || 40;
    const shown = memberProfiles.slice(0, 3);
    const extra = memberProfiles.length - 3;
    const faceSize = Math.round(sz * 0.56);
    if (memberProfiles.length <= 1) {
      return renderAvatarHtml(memberProfiles[0]?.avatar || "bot", sz);
    }
    return `<span class="ob-avatar-cluster" style="--cluster-size:${sz}px;--face-size:${faceSize}px">
      ${shown.map(m => `<span class="ob-cluster-cell">${renderBloubSvg(m.avatar, faceSize)}</span>`).join("")}
      ${extra > 0 ? `<span class="ob-cluster-count">+${extra}</span>` : memberProfiles.length === 2 ? "" : ""}
    </span>`;
  }

  const ICONS = {
    arrowLeft: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>`,
    plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>`,
    search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
    settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
    clipboard: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M9 12h6"/><path d="M9 16h4"/></svg>`,
    bookmark: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`,
    clock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
    link: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
    at: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg>`,
    arrowUp: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>`,
    chevronRight: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>`,
    x: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`,
    sparkles: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>`,
    diff: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v14"/><path d="M5 10h14"/><path d="M5 21h14"/></svg>`,
    folder: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`,
    users: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    bot: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="12" rx="4"/><path d="M12 8V4"/><circle cx="12" cy="3" r="1"/><circle cx="9" cy="14" r="1" fill="currentColor"/><circle cx="15" cy="14" r="1" fill="currentColor"/></svg>`,
    archive: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>`,
    layers: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
    sun: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`,
    moon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`,
    quote: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 17H5a2 2 0 0 1-2-2v-3a5 5 0 0 1 5-5"/><path d="M19 17h-4a2 2 0 0 1-2-2v-3a5 5 0 0 1 5-5"/></svg>`,
    play: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
    stop: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`,
    refresh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>`,
    share: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>`,
    check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    github: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"/></svg>`,
    panelRight: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M15 3v18"/></svg>`,
    shieldAlert: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>`,
    terminal: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`,
    copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
    download: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
    upload: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
    fileCode: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><polyline points="14 2 14 8 20 8"/><path d="m10 13-2 2 2 2"/><path d="m14 17 2-2-2-2"/></svg>`,
    external: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
    inbox: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`,
    gitPr: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" y1="9" x2="6" y2="21"/></svg>`,
    bell: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>`,
    route: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg>`,
  };

  function createInitialState() {
    const now = Date.now();
    const min = 60 * 1000;

    const profiles = [
      {
        id: "bot-review",
        name: "代码审查",
        avatar: "review",
        instructions: "审查 Git diff 与 PR 改动，聚焦类型安全、边界状态、回归风险和样式令牌一致性，给出可直接定位到文件与行号的修改建议。",
        directory: "F:/project/CrewVela-public",
        agent: "codex",
        model: "gpt-5.4",
        reasoning: "high",
        permission: "codex_auto_review",
        skills: ["crewvela:bot:review", "code-review", "security-audit"],
        mcpServers: ["mcp-github", "mcp-sentry"],
        routingKeywords: ["审查", "PR", "差异", "review"],
      },
      {
        id: "bot-release",
        name: "发布检查",
        avatar: "release",
        instructions: "核对 Windows/macOS 构建产物、打包脚本、变更日志与核心测试回执，列出阻断发布的缺项并给出验证命令。",
        directory: "F:/project/CrewVela-public",
        agent: "claude_code",
        model: "claude-sonnet-4-6",
        reasoning: "extended",
        permission: "claude_accept_edits",
        skills: ["crewvela:bot:release", "release-checklist", "changelog-gen"],
        mcpServers: ["mcp-github", "mcp-playwright"],
        routingKeywords: ["发布", "版本", "回执", "构建"],
      },
      {
        id: "bot-diagnose",
        name: "故障排查",
        avatar: "diagnose",
        instructions: "复现异常日志与 UI 回归，定位最小根因并提供可验证修复补丁，必要时请求运行诊断脚本。",
        directory: "F:/project/CrewVela-public",
        agent: "antigravity",
        model: "gemini-3-pro",
        reasoning: "high",
        permission: "antigravity_review",
        skills: ["diagnosing-bugs"],
        mcpServers: ["mcp-sentry", "mcp-postgres"],
        routingKeywords: ["报错", "崩溃", "排查", "慢"],
      },
      {
        id: "bot-brief",
        name: "晨间简报",
        avatar: "brief",
        instructions: "汇总每日仓库动态、开放 PR、失败 CI 与阻塞任务，生成 3 分钟可读的研发晨报。",
        directory: "F:/project/CrewVela-public",
        agent: "deepseek_harness",
        model: "deepseek-r1",
        reasoning: "high",
        permission: "deepseek_read_only",
        skills: ["changelog-gen"],
        mcpServers: ["mcp-github"],
        routingKeywords: ["简报", "日报", "周报"],
      },
      {
        id: "bot-arch",
        name: "架构顾问",
        avatar: "bot",
        instructions: "维护领域术语与 ADR 决策边界，评估跨模块改动对前后端契约及可测试性的影响。",
        directory: "F:/project/CrewVela-public",
        agent: "opencode",
        model: "claude-opus-4-6",
        reasoning: "medium",
        permission: "opencode_restrict_changes",
        skills: ["domain-modeling"],
        mcpServers: ["mcp-github"],
        routingKeywords: ["架构", "ADR", "契约"],
      },
    ];

    const groups = [
      {
        id: "grp-release",
        name: "发布准备群",
        directory: "F:/project/CrewVela-public",
        members: ["bot-release", "bot-review", "bot-diagnose"],
        lead: "bot-release",
        autoAssign: true,
        archived: false,
      },
      {
        id: "grp-dev",
        name: "日常研发协作群",
        directory: "F:/project/CrewVela-public",
        members: ["bot-review", "bot-arch"],
        lead: "bot-review",
        autoAssign: false,
        archived: false,
      },
      {
        id: "grp-archive",
        name: "v0.1.12 回归归档群",
        directory: "F:/project/CrewVela-public",
        members: ["bot-release", "bot-diagnose"],
        lead: "bot-release",
        autoAssign: true,
        archived: true,
      },
    ];

    const templates = [
      {
        name: "代码审查",
        avatar: "review",
        instructions: "审查指定代码差异，按严重程度指出问题并附文件和行号。",
        agent: "codex",
        skills: ["crewvela:bot:review", "code-review"],
        mcpServers: ["mcp-github"],
        routingKeywords: ["审查", "差异", "review"],
      },
      {
        name: "发布检查",
        avatar: "release",
        instructions: "核对发布所需的变更和测试回执，列出阻塞项及证据。",
        agent: "claude_code",
        skills: ["crewvela:bot:release", "release-checklist"],
        mcpServers: ["mcp-github"],
        routingKeywords: ["发布", "打包", "CI"],
      },
      {
        name: "项目简报",
        avatar: "brief",
        instructions: "依据当前项目记录汇总进展、验证结果和下一步。",
        agent: "deepseek_harness",
        skills: ["crewvela:bot:brief", "changelog-gen"],
        mcpServers: ["mcp-github"],
        routingKeywords: ["简报", "日报", "周报"],
      },
      {
        name: "问题排查",
        avatar: "diagnose",
        instructions: "整理问题的复现条件和证据，逐步收敛根因。",
        agent: "antigravity",
        skills: ["crewvela:bot:diagnose", "diagnosing-bugs"],
        mcpServers: ["mcp-sentry"],
        routingKeywords: ["排查", "报错", "回归"],
      },
    ];

    const conversations = {
      "group:grp-release": [
        {
          id: "m-rel-1",
          text: "请分别核对 v0.1.14 发布前的 Bots 前端变更与测试回执，重点看是否存在未定义 CSS 变量或构建阻塞项。",
          createdAt: now - 26 * min,
          runs: [
            {
              id: "run-rel-1-plan",
              botId: "bot-release",
              botName: "发布检查",
              threadId: "thr-rel-1-plan",
              cancelled: false,
              planOnly: true,
              round: {
                id: "r0",
                status: "completed",
                steps: [{ id: "s0", agent: "claude_code", status: "completed", hasChanges: false, text: "" }],
              },
            },
            {
              id: "run-rel-1a",
              botId: "bot-review",
              botName: "代码审查",
              threadId: "thr-rel-1",
              cancelled: false,
              instruction: "核对 src/styles/bots.css 与 BotsWorkspace.tsx 的样式令牌一致性与回归风险",
              round: {
                id: "r1",
                status: "completed",
                steps: [
                  {
                    id: "s1",
                    agent: "codex",
                    status: "completed",
                    hasChanges: true,
                    text: "已完成对 `src/styles/bots.css` 与 `src/components/BotsWorkspace.tsx` 的审查：\n\n1. **发现高优样式隐患**：`bots.css` 中有 11 处引用 `var(--muted)`，但 `src/styles/tokens.css` 仅定义了 `--text-dim` / `--text-faint`，导致所有副标题、时间戳与空态文案回退成主前景色，信息层级偏平。\n2. **结构与交互完整**：新增的 `BotInbox`、`BotLearningSuggestions` 与 GitHub 事件监听 / 写入审批链路清晰，但原生 `<fieldset>` 与 `<select>` 风格割裂。\n\n```css\n/* 建议映射至统一语义令牌 */\n--bot-text-muted: var(--text-dim, #979797);\n--bot-border-subtle: rgba(255, 255, 255, 0.06);\n```\n\n已同步生成可回溯补丁回执，点击下方 **改动与回执** 可逐行核对并引用。",
                  },
                ],
              },
            },
            {
              id: "run-rel-1b",
              botId: "bot-release",
              botName: "发布检查",
              threadId: "thr-rel-1",
              cancelled: false,
              instruction: "核对 v0.1.14 构建命令与 tests/botsWorkspace.ui.mjs 回归断言回执",
              round: {
                id: "r2",
                status: "completed",
                steps: [
                  {
                    id: "s2",
                    agent: "claude_code",
                    status: "completed",
                    hasChanges: false,
                    text: "发布核对清单已完成校验（基于 `package.json` `0.1.14-beta.20261203`）：\n\n- **Windows 构建命令**：`npm run tauri -- build --no-bundle` 配置无误\n- **UI 回归脚本**：`tests/botsWorkspace.ui.mjs` 全部通过（内置 Skills、群聊、记忆学习建议、定时试跑、GitHub 监听与写入审批、跨会话待处理收件箱）\n- **待跟进项**：建议等 Bots 前端优化合入后再统一打正式标签。",
                  },
                ],
              },
            },
          ],
        },
        {
          id: "m-rel-2",
          text: "顺便跑一下最新的前端构建和 Bots Playwright 回归，把浅色/深色主题的对比度一并排查一下。",
          createdAt: now - 4 * min,
          runs: [
            {
              id: "run-rel-2a",
              botId: "bot-diagnose",
              botName: "故障排查",
              threadId: "thr-rel-2",
              cancelled: false,
              round: {
                id: "r3",
                status: "running",
                steps: [
                  {
                    id: "s3",
                    agent: "antigravity",
                    status: "running",
                    hasChanges: false,
                    text: "准备在本地工作区执行 UI 对比度巡检脚本，需授权运行只读检查命令：",
                    pendingApproval: {
                      id: "appr-1",
                      tool: "PowerShell",
                      input: "node tests/botsWorkspace.ui.mjs --theme=both --check-contrast",
                    },
                  },
                ],
              },
            },
            {
              id: "run-rel-2b",
              botId: "bot-release",
              botName: "发布检查",
              threadId: "thr-rel-2",
              cancelled: false,
              round: {
                id: "r4",
                status: "running",
                steps: [
                  {
                    id: "s4",
                    agent: "claude_code",
                    status: "running",
                    hasChanges: false,
                    progress: { preview: "正在运行 `npm run build` 检查 TypeScript 与 Vite 打包产物，已编译 142/186 个模块…" },
                  },
                ],
              },
            },
            {
              id: "run-rel-2c",
              botId: "bot-review",
              botName: "代码审查",
              threadId: "thr-rel-2",
              cancelled: false,
              error: "上游模型限流（429 Too Many Requests），本次差异复核未完成。可直接重试或改派给其他群成员。",
              round: {
                id: "r5",
                status: "failed",
                steps: [
                  {
                    id: "s5",
                    agent: "codex",
                    status: "failed",
                    hasChanges: false,
                    error: "上游模型限流（429 Too Many Requests），本次差异复核未完成。",
                  },
                ],
              },
            },
          ],
        },
      ],
      "group:grp-dev": [
        {
          id: "m-dev-1",
          text: "我们要给 Bots 抽屉补一个统一的配置导航结构，请先确认信息分组方案再动手改代码。",
          createdAt: now - 14 * min,
          runs: [
            {
              id: "run-dev-1a",
              botId: "bot-review",
              botName: "代码审查",
              threadId: "thr-dev-1",
              cancelled: false,
              round: {
                id: "rd1",
                status: "running",
                steps: [
                  {
                    id: "sd1",
                    agent: "codex",
                    status: "running",
                    hasChanges: false,
                    text: "在调整抽屉结构前，请确认你偏好的桌面端面板呈现方式：",
                    pendingApproval: {
                      id: "appr-q1",
                      tool: "AskUserQuestion",
                      input: "",
                      questions: [
                        {
                          question: "当右侧打开记忆 / 定时任务 / 会话详情面板时，你更偏好哪种交互？",
                          multiSelect: false,
                          options: [
                            { label: "停靠挤压式检查器", description: "与对话流并排展示，不遮挡消息内容（参考 OpenBot Side Panel）" },
                            { label: "悬浮毛玻璃抽屉", description: "保持对话列宽不变，以高质感浮层覆盖右侧" },
                          ],
                        },
                      ],
                    },
                  },
                ],
              },
            },
            {
              id: "run-dev-1b",
              botId: "bot-arch",
              botName: "架构顾问",
              threadId: "thr-dev-1",
              cancelled: false,
              round: {
                id: "rd2",
                status: "completed",
                steps: [
                  {
                    id: "sd2",
                    agent: "opencode",
                    status: "completed",
                    hasChanges: false,
                    text: "架构层面建议保持 `BotsWorkspace.tsx` 的 `Drawer` 联合类型与所有 `botsClient` IPC 契约完全不变，只重构展示层结构与样式令牌，确保 `tests/botsWorkspace.ui.mjs` 零破坏通过。",
                  },
                ],
              },
            },
          ],
        },
      ],
      "group:grp-archive": [
        {
          id: "m-arc-1",
          text: "归档确认：v0.1.12 热修复全部验证完毕，本群仅保留历史回执供审计。",
          createdAt: now - 1800 * min,
          runs: [
            {
              id: "run-arc-1a",
              botId: "bot-release",
              botName: "发布检查",
              threadId: "thr-arc-1",
              cancelled: false,
              round: {
                id: "ra1",
                status: "completed",
                steps: [
                  {
                    id: "sa1",
                    agent: "claude_code",
                    status: "completed",
                    hasChanges: false,
                    text: "已记录归档快照。所有 32 项自动化测试与安装包校验通过，如需继续使用可在右上角「会话详情」取消归档。",
                  },
                ],
              },
            },
          ],
        },
      ],
      "bot:bot-review": [
        {
          id: "m-br-1",
          text: "帮我看下 `src/styles/bots.css` 的响应式断点在 720px 下有没有挤压风险。",
          createdAt: now - 42 * min,
          runs: [
            {
              id: "run-br-1a",
              botId: "bot-review",
              botName: "代码审查",
              threadId: "thr-br-1",
              cancelled: false,
              round: {
                id: "rbr1",
                status: "completed",
                steps: [
                  {
                    id: "sbr1",
                    agent: "codex",
                    status: "completed",
                    hasChanges: true,
                    text: "检查了 `src/styles/bots.css#L100-L107`：\n\n- 当前在 `@media (max-width: 720px)` 下左侧列最小仅 `135px`，同时还要容纳头像、两行文本与时间戳，会出现严重截断。\n- 建议在窄屏下隐藏时间戳或切换为紧凑头像 rail 模式（参考 OpenBot `app-shell.css` 的 `@container (max-width: 210px)` 规则）。",
                  },
                ],
              },
            },
          ],
        },
      ],
      "bot:bot-release": [
        {
          id: "m-brel-1",
          text: "列出今天打包 Windows EXE 需要执行的命令与注意事项。",
          createdAt: now - 95 * min,
          runs: [
            {
              id: "run-brel-1a",
              botId: "bot-release",
              botName: "发布检查",
              threadId: "thr-brel-1",
              cancelled: false,
              round: {
                id: "rbrel1",
                status: "completed",
                steps: [
                  {
                    id: "sbrel1",
                    agent: "claude_code",
                    status: "completed",
                    hasChanges: false,
                    text: "按照项目约定，Windows EXE 默认打包命令为：\n\n```powershell\nnpm run tauri -- build --no-bundle\n```\n\n建议执行前先跑一遍 `npm run build` 与 `tests/botsWorkspace.ui.mjs` 确认前端类型和 UI 回归零报错。",
                  },
                ],
              },
            },
          ],
        },
      ],
      "bot:bot-diagnose": [],
      "bot:bot-brief": [],
      "bot:bot-arch": [],
    };

    const memories = {
      "group:grp-release": [
        {
          id: "mem-1",
          title: "Windows EXE 默认打包约定",
          body: "发布 Windows 桌面端统一使用 `npm run tauri -- build --no-bundle`，避免触发多余的 NSIS 打包流程。",
          source: { threadId: "thr-rel-1", roundId: "r2", stepId: "s2", preview: "发布核对清单已完成校验：Windows 构建命令 `npm run tauri -- build --no-bundle` 配置无误，UI 回归脚本全部通过。" },
        },
        {
          id: "mem-2",
          title: "Bots 样式令牌基线",
          body: "不要在 bots.css 中使用未定义的 --muted，次级文字统一绑定到 --text-dim 与 --text-faint，确保深浅主题下对比度达标。",
          source: { threadId: "thr-rel-1", roundId: "r1", stepId: "s1", preview: "发现高优样式隐患：bots.css 中有 11 处引用 var(--muted)，但 tokens.css 仅定义了 --text-dim / --text-faint。" },
        },
        {
          id: "mem-3",
          title: "Bots 样式令牌基线",
          body: "不要在 bots.css 中使用未定义的 --muted，次级文字统一绑定到 --text-dim 与 --text-faint，确保深浅主题下对比度达标。",
          source: null,
        },
      ],
      "bot:bot-review": [
        {
          id: "mem-4",
          title: "审查优先级准则",
          body: "先查状态机竞态与 IPC 契约回归，再查 CSS 令牌、键盘焦点环和窄屏响应式溢出。",
          source: null,
        },
      ],
    };

    const routines = {
      "group:grp-release": [
        {
          id: "rt-1",
          name: "发布前 PR 与 CI 巡检",
          prompt: "核对当前仓库开放的 PR、失败的 GitHub Actions 工作流和阻塞项，如有变化输出风险清单。",
          trigger: { kind: "daily", hour: 9, minute: 30 },
          enabled: true,
          github: true,
          quiet: true,
          nextRunAt: now + 11 * 60 * min,
          lastRunAt: now - 3 * 60 * min,
          lastError: null,
          recent: [
            { at: now - 3 * 60 * min, manual: false, messageId: "m-rel-1", error: null },
            { at: now - 27 * 60 * min, manual: true, messageId: null, error: null },
          ],
        },
        {
          id: "rt-2",
          name: "每小时构建健康度抽检",
          prompt: "检查最近一次主干构建日志是否出现新的 TypeScript 警告或打包体积激增。",
          trigger: { kind: "interval", minutes: 60 },
          enabled: false,
          github: false,
          quiet: true,
          nextRunAt: null,
          lastRunAt: now - 8 * 60 * min,
          lastError: "上次巡检因本地 git fetch 超时中止",
          recent: [
            { at: now - 8 * 60 * min, manual: false, messageId: null, error: "git fetch 超时（30s）" },
          ],
        },
      ],
    };

    const githubBindings = {
      "group:grp-release": {
        repo: "crewvela/crewvela-desktop",
        watch: {
          options: { pullRequest: true, ciFailure: true },
          nextCheck: now + 4 * min,
          baseline: true,
          lastError: null,
        },
        writes: [
          {
            id: "ghw-1",
            scope: { kind: "group", id: "grp-release" },
            repo: "crewvela/crewvela-desktop",
            action: {
              kind: "comment",
              pull: 218,
              body: "发布检查：v0.1.14-beta 核对通过，Windows EXE 默认打包命令与 Playwright UI 回归全部绿灯，可进入最终合入阶段。",
            },
            phase: "pending",
            createdAt: now - 3 * min,
            receipt: null,
          },
          {
            id: "ghw-2",
            scope: { kind: "group", id: "grp-release" },
            repo: "crewvela/crewvela-desktop",
            action: {
              kind: "status",
              sha: "a8f31c90e41b77d92c01f4e81234abcd5678ef90",
              state: "success",
              description: "CrewVela Bots 发布前回归检查全部通过",
            },
            phase: "sent",
            createdAt: now - 21 * min,
            receipt: "201 Created · statuses/a8f31c90e41b",
          },
        ],
        result: {
          pullRequests: [
            { number: 218, title: "feat(bots): adopt OpenBot neutral surfaces and avatar clusters" },
            { number: 214, title: "fix(roundtable): preserve scroll anchor on approval card expansion" },
          ],
          workflowRuns: [
            { id: 901, name: "Desktop CI / Windows & macOS", status: "completed", conclusion: "success" },
            { id: 902, name: "Playwright UI Regression", status: "completed", conclusion: "success" },
            { id: 903, name: "Token Contrast & Lint Audit", status: "in_progress", conclusion: null },
          ],
        },
      },
    };

    const suggestions = {
      "group:grp-release": [
        {
          id: "bot-release:sug-release-check",
          bot: "发布检查",
          title: "核对这次发布的测试结果与打包回执",
          samples: [
            {
              request: "请分别核对 v0.1.14 发布前的 Bots 前端变更与测试回执，重点看阻塞项。",
              reply: "发布核对清单已完成校验：Windows 构建命令与 tests/botsWorkspace.ui.mjs 回归全部通过。",
              location: { threadId: "thr-rel-1", roundId: "r2", stepId: "s2", preview: "发布核对清单已完成校验：Windows 构建命令 `npm run tauri -- build --no-bundle` 配置无误，UI 回归全部通过。" },
            },
            {
              request: "核对 v0.1.13 Beta 发布前的测试回执和安装包清单。",
              reply: "已核对版本号、变更日志与 Playwright UI 测试，全部通过，无阻塞项。",
              location: { threadId: "thr-rel-0", roundId: "r-prev-1", stepId: "s-prev-1", preview: "已核对 v0.1.13 Beta 版本号、变更日志与 Playwright UI 测试，全部通过。" },
            },
            {
              request: "核对 v0.1.12 热修复的测试结果与构建状态。",
              reply: "32 项自动化测试与安装包校验通过，已生成归档快照。",
              location: { threadId: "thr-arc-1", roundId: "ra1", stepId: "sa1", preview: "已记录归档快照。所有 32 项自动化测试与安装包校验通过。" },
            },
          ],
        },
      ],
    };

    const evidenceSample = {
      root: "F:/project/CrewVela-public",
      files: [
        {
          path: "src/styles/bots.css",
          rows: [
            { before: 18, after: 18, tone: "ctx", text: ".bot-icon.btn { display: inline-grid; place-items: center; }" },
            { before: 19, after: null, tone: "del", text: ".bots-search { color: var(--muted); border-radius: 8px; }" },
            { before: null, after: 19, tone: "add", text: ".bots-search { color: var(--openbot-text-muted); border-radius: 999px; }" },
            { before: 27, after: null, tone: "del", text: ".bots-list-section h3 { color: var(--muted); font-size: 12px; }" },
            { before: null, after: 27, tone: "add", text: ".bots-list-section h3 { color: var(--openbot-text-readable); font-size: 12px; }" },
            { before: 34, after: 34, tone: "ctx", text: ".bot-list-row strong { font-size: 14px; font-weight: 500; }" },
          ],
        },
        {
          path: "src/components/BotsWorkspace.tsx",
          rows: [
            { before: 230, after: 230, tone: "ctx", text: "<header className=\"bots-conversation-head\">" },
            { before: 231, after: null, tone: "del", text: "  <BotAvatar name={profile?.avatar} group={!!group} />" },
            { before: null, after: 231, tone: "add", text: "  <BotAvatar name={profile?.avatar} group={!!group} members={members} />" },
          ],
        },
      ],
      checks: [
        { source: "crewvela", command: "npm run build", exitCode: 0 },
        { source: "crewvela", command: "node tests/botsWorkspace.ui.mjs", exitCode: 0 },
      ],
    };

    return {
      profiles,
      groups,
      templates,
      builtInSkills: BUILT_IN_SKILLS.slice(),
      settings: {
        defaultAgent: "codex",
        defaultPermission: "codex_auto_review",
        autoAssignNewGroups: true,
      },
      conversations,
      memories,
      suggestions,
      routines,
      githubBindings,
      evidenceSample,
      previews: {
        "group:grp-release": { text: "故障排查等待审批 · 发布检查执行中", createdAt: now - 4 * min },
        "group:grp-dev": { text: "代码审查向你发起了 1 个确认问题", createdAt: now - 14 * min },
        "group:grp-archive": { text: "已记录归档快照，32 项自动化测试通过", createdAt: now - 1800 * min },
        "bot:bot-review": { text: "检查了 bots.css 在 720px 下的响应截断风险", createdAt: now - 42 * min },
        "bot:bot-release": { text: "Windows EXE 默认命令：npm run tauri -- build --no-bundle", createdAt: now - 95 * min },
      },
    };
  }

  function runStatus(run) {
    if (run.cancelled) return "已取消";
    if (run.error) return "失败";
    const step = run.round?.steps?.[0];
    if (step?.pendingApproval) {
      return step.pendingApproval.questions?.length ? "等待回答" : "等待审批";
    }
    switch (run.round?.status) {
      case "running": return "执行中";
      case "completed": return "已完成";
      case "failed": return "失败";
      case "cancelled": return "已取消";
      case "interrupted": return "已中断";
      default: return "排队中";
    }
  }

  function scopeKey(scope) {
    return scope ? `${scope.kind}:${scope.id}` : "";
  }

  function formatHHMM(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function formatFullTime(ts) {
    if (!ts) return "—";
    const d = new Date(ts);
    return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderSimpleMarkdown(text) {
    if (!text) return "";
    const blocks = text.split(/```(\w*)\n([\s\S]*?)```/g);
    let out = "";
    for (let i = 0; i < blocks.length; i += 3) {
      const prose = blocks[i] || "";
      const htmlProse = escapeHtml(prose)
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/`([^`]+)`/g, (m, code) => {
          if (/\.(css|tsx|ts|mjs|json)(#L\d+-L\d+)?$/.test(code) || code.includes("/")) {
            return `<button type="button" class="ob-file-chip" data-open-file="${escapeHtml(code)}">${ICONS.fileCode}<span>${code}</span></button>`;
          }
          return `<code class="ob-inline-code">${code}</code>`;
        })
        .replace(/\n\n/g, "</p><p>")
        .replace(/\n- /g, "<br>• ")
        .replace(/\n(\d+)\. /g, "<br>$1. ")
        .replace(/\n/g, "<br>");
      if (htmlProse.trim()) out += `<p>${htmlProse}</p>`;
      if (i + 2 < blocks.length) {
        const lang = escapeHtml(blocks[i + 1] || "code");
        const code = escapeHtml(blocks[i + 2].replace(/\n$/, ""));
        out += `<div class="ob-code-block"><div class="ob-code-head"><span>${lang}</span><button type="button" class="ob-copy-btn" data-copy-code="${escapeHtml(blocks[i + 2].replace(/\n$/, ""))}">${ICONS.copy}<span>复制</span></button></div><pre><code>${code}</code></pre></div>`;
      }
    }
    return out;
  }

  function getScopeStatusSummary(state, scope) {
    const msgs = state.conversations[scopeKey(scope)] || [];
    let waiting = 0, running = 0, failed = 0;
    for (const m of msgs) {
      for (const r of m.runs) {
        if (r.planOnly && r.round?.status === "completed") continue;
        const st = runStatus(r);
        if (st === "等待审批" || st === "等待回答") waiting++;
        else if (st === "执行中" || st === "排队中") running++;
        else if (st === "失败" || st === "已中断") failed++;
      }
    }
    const gh = state.githubBindings[scopeKey(scope)];
    const ghWaiting = (gh?.writes || []).filter(w => w.phase === "pending" || w.phase === "unconfirmed").length;
    return { waiting, running, failed, ghWaiting, pending: waiting + running + failed + ghWaiting };
  }

  function getInboxData(state) {
    const tasks = [];
    const github = [];
    const scopes = [
      ...state.profiles.map(p => ({ scope: { kind: "bot", id: p.id }, name: p.name })),
      ...state.groups.filter(g => !g.archived).map(g => ({ scope: { kind: "group", id: g.id }, name: g.name })),
    ];
    for (const { scope, name } of scopes) {
      const key = scopeKey(scope);
      const gh = state.githubBindings[key];
      if (gh?.writes?.length) {
        for (const w of gh.writes) {
          if (w.phase === "pending" || w.phase === "unconfirmed") github.push(w);
        }
      }
      const msgs = state.conversations[key] || [];
      for (const msg of msgs) {
        msg.runs.forEach((run, idx) => {
          if (run.cancelled) return;
          if (run.planOnly && run.round?.status === "completed") return;
          if (msg.runs.slice(idx + 1).some(later => later.supersedes === run.id)) return;
          const st = runStatus(run);
          const map = { "等待回答": "question", "等待审批": "approval", "执行中": "running", "排队中": "queued", "失败": "failed", "已中断": "interrupted" };
          const code = map[st];
          if (!code) return;
          tasks.push({
            scope,
            name,
            id: msg.id,
            at: msg.createdAt,
            text: (run.instruction || msg.text).slice(0, 170),
            bot: run.botName,
            state: code,
          });
        });
      }
    }
    const rank = { approval: 0, question: 0, failed: 1, interrupted: 1, running: 2, queued: 2 };
    tasks.sort((a, b) => (rank[a.state] - rank[b.state]) || (b.at - a.at));
    return { tasks, github };
  }

  function getManagementRows(state) {
    const scopes = [
      ...state.profiles.map(p => ({ scope: { kind: "bot", id: p.id }, name: p.name })),
      ...state.groups.filter(g => !g.archived).map(g => ({ scope: { kind: "group", id: g.id }, name: g.name })),
    ];
    return scopes.map(({ scope, name }) => {
      const key = scopeKey(scope);
      return {
        scope,
        name,
        repository: state.githubBindings[key]?.repo || null,
        memories: (state.memories[key] || []).length,
        routines: state.routines[key] || [],
      };
    });
  }

  window.CREWVELA_BOTS_MOCK = {
    BOT_AGENT_NAMES,
    PERMISSION_CHOICES,
    MODEL_OPTIONS,
    BUILT_IN_SKILLS,
    DIRECTORY_SKILLS,
    MCP_SERVICES,
    PROJECTS,
    AVATAR_META,
    ICONS,
    createInitialState,
    runStatus,
    scopeKey,
    formatHHMM,
    formatFullTime,
    escapeHtml,
    renderBloubSvg,
    renderAvatarHtml,
    renderGroupClusterHtml,
    renderSimpleMarkdown,
    getScopeStatusSummary,
    getInboxData,
    getManagementRows,
  };
})();
