import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { CanvasAddon } from "@xterm/addon-canvas";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { useTranslation } from "../useInterfaceLanguage";
import "@xterm/xterm/css/xterm.css";
import "../styles/file-types.css";
import { invoke } from "@tauri-apps/api/core";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { ArrowsLeftRightIcon } from "@phosphor-icons/react/dist/csr/ArrowsLeftRight";
import { CornersInIcon } from "@phosphor-icons/react/dist/csr/CornersIn";
import { CornersOutIcon } from "@phosphor-icons/react/dist/csr/CornersOut";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { TerminalWindowIcon } from "@phosphor-icons/react/dist/csr/TerminalWindow";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { SessionPet } from "./SessionPet";
import { CliSessionPet, isCliPetRuntimeKind } from "./CliSessionPet";
import {
  getTerminalAppearance,
  subscribeTerminalAppearance,
  FALLBACK_FONT_FAMILY,
} from "../terminalAppearance";
import {
  imagePasteSequence,
  isSupportedImageFile,
  isTerminalPasteShortcut,
  terminalDropIntent,
} from "./terminalPaste";
import { AgentAvatar } from "./AgentAvatar";
import type {
  AgentRuntimeKind,
  AppTheme,
  PtyChunk,
  SessionKind,
  SessionStatus,
  TerminalShell,
} from "../types";
import { terminalPaneHeaderPresentation } from "./terminalPaneHeader";
import { installTerminalFileLinks } from "./terminalFileLinks";
import { launchModeLabel } from "../runtimeLaunch";
import { resolveTerminalTheme } from "../terminalPalette";
import { recentPtyOutput, useCliPtyWorking } from "../ptyPolling";
import { TerminalStatusDetails } from "./TerminalStatusDetails";
import { TerminalImageTray, type TerminalImage } from "./TerminalImageTray";

interface Props {
  sessionId: number;
  title: string;
  providerName: string;
  kind: SessionKind;
  shell: TerminalShell | null;
  agentRuntimeKind?: AgentRuntimeKind | null;
  cliLaunchMode?: string | null;
  cwd: string;
  status: SessionStatus;
  theme: AppTheme;
  terminalTransparent?: boolean;
  preview?: boolean;
  hidden: boolean;
  maximized?: boolean;
  fullWidth?: boolean;
  communicationSessionId?: string;
  onHandoff?: () => void;
  onClose: () => void;
  onOpenFile?: (cwd: string, path: string) => void;
  onToggleMaximize?: () => void;
  dragged?: boolean;
  dropTarget?: boolean;
  onPaneDragStart?: () => void;
  onPaneDragEnd?: () => void;
  onPaneDragOver?: () => void;
  onPaneDragLeave?: () => void;
  onPaneDrop?: () => void;
}

const encoder = new TextEncoder();

type ClipboardSource = { kind: "bitmap"; sequence: number | null } | { kind: "file" | "text" };

function sendImagePaste(sessionId: number) {
  return invoke("pty_input", { sessionId, bytes: imagePasteSequence(navigator.platform) });
}

/**
 * 剪贴板有位图时发 Alt+V（Windows 下 claude 的 chat:imagePaste 绑定）让 claude
 * 自己读系统剪贴板——输入框出现原生 [Image #N] 占位符，随消息直接发给模型。
 * 剪贴板无位图时回落到 readText，保持原文本粘贴行为。
 *
 * 实测结论（diag_paste_image 探针，claude v2.1.220 + ConPTY）：claude 启用了
 * kitty keyboard 增强，legacy \x16（Ctrl+V）不再被识别，\x1bv（Alt+V）可靠触发
 * "Pasting…" → [Image#1]；claude 粘贴时文本优先于图片，故只在无文本冲突时用。
 */
async function pasteClipboard(term: Terminal, sessionId: number, onImage?: (image: Blob) => void) {
  try {
    const source = await invoke<ClipboardSource>("terminal_clipboard_source");
    if (source.kind === "bitmap") {
      await sendImagePaste(sessionId);
      if (onImage) {
        // The CLI can begin pasting before we read or encode the preview.
        void invoke<ArrayBuffer>("terminal_clipboard_preview", { sequence: source.sequence }).then(bytes => {
          if (bytes.byteLength) onImage(new Blob([bytes], { type: "image/png" }));
        }).catch(error => console.warn("终端图片预览读取失败:", error));
      }
      return;
    }
    if (source.kind === "file") {
      const bytes = await invoke<ArrayBuffer>("clipboard_image_file");
      if (bytes.byteLength) {
        const blob = new Blob([bytes]);
        await pasteImageFile(blob, "clipboard.png", sessionId);
        onImage?.(blob);
        return;
      }
    }
  } catch (error) {
    console.error("检查剪贴板位图失败:", error);
  }
  try {
    const text = await readText();
    if (text.length > 0) term.paste(text);
  } catch (error) {
    console.error("读取剪贴板文本失败:", error);
  }
}

async function decodeImageBlob(blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("无法创建图片解码画布");
    context.drawImage(bitmap, 0, 0);
    const image = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return {
      rgba: image.data.buffer,
      width: bitmap.width,
      height: bitmap.height,
    };
  } finally {
    bitmap.close();
  }
}

async function pasteImageFile(file: Blob, fileName: string, sessionId: number) {
  const { rgba, width, height } = await decodeImageBlob(file);
  await invoke("paste_dropped_image", rgba, {
    headers: {
      "x-crewvela-image-file": encodeURIComponent(fileName),
      "x-crewvela-image-width": String(width),
      "x-crewvela-image-height": String(height),
    },
  });
  await sendImagePaste(sessionId);
}

const STATUS_LABELS: Record<SessionStatus, string> = {
  pending: "未执行",
  running: "运行中",
  waiting: "等待确认",
  completed: "执行完毕",
  error: "执行失败",
  stopped: "已停止",
};

function safeFit(fit: FitAddon | null) {
  try {
    fit?.fit();
  } catch {
    /* */
  }
}

export function TerminalPane({
  sessionId,
  title,
  providerName,
  kind,
  shell,
  agentRuntimeKind = null,
  cliLaunchMode,
  cwd,
  status,
  theme,
  terminalTransparent = false,
  preview = false,
  hidden,
  maximized = false,
  fullWidth = false,
  communicationSessionId,
  onHandoff,
  onClose,
  onOpenFile,
  onToggleMaximize,
  dragged = false,
  dropTarget = false,
  onPaneDragStart,
  onPaneDragEnd,
  onPaneDragOver,
  onPaneDragLeave,
  onPaneDrop,
}: Props) {
  const t = useTranslation();
  const header = terminalPaneHeaderPresentation({
    title,
    providerName,
    kind,
    agentRuntimeKind,
    cwd,
  });
  const cliPetKind = kind === "terminal" && header.runtimeKind && isCliPetRuntimeKind(header.runtimeKind) ? header.runtimeKind : null;
  const cliWorking = useCliPtyWorking(cliPetKind && !preview ? sessionId : null);
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const previewImages = header.runtimeKind === "claude_code";
  const [pastedImages, setPastedImages] = useState<TerminalImage[]>([]);
  const pasteOrder = useRef(0);
  const pasteRevision = useRef(0);
  const openFileRef = useRef<((path: string) => void) | null>(null);
  const fileLinksEnabled = Boolean(onOpenFile && (header.runtimeKind === "claude_code" || header.runtimeKind === "codex"));
  openFileRef.current = fileLinksEnabled && onOpenFile ? (path) => onOpenFile(cwd, path) : null;
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matched, setMatched] = useState(false);
  const [scrolledBack, setScrolledBack] = useState(false);
  const openSearch = () => {
    const terminal = termRef.current;
    if (!terminal) return;
    if (!searchRef.current) {
      const addon = new SearchAddon();
      terminal.loadAddon(addon);
      searchRef.current = addon;
    }
    setSearchOpen(true);
    searchField.current?.focus();
  };
  const closeSearch = (focus = true) => {
    if (!searchRef.current) return;
    searchRef.current.dispose();
    searchRef.current = null;
    termRef.current?.clearSelection();
    setQuery("");
    setSearchOpen(false);
    if (focus) termRef.current?.focus();
  };
  const search = (text: string, reverse = false, incremental = false) => {
    const addon = searchRef.current;
    if (!addon) return;
    if (!text) addon.clearDecorations();
    setMatched(Boolean(text) && (reverse ? addon.findPrevious(text) : addon.findNext(text, { incremental })));
  };
  const returnToLive = () => {
    closeSearch(false);
    termRef.current?.scrollToBottom();
    termRef.current?.focus();
  };
  const [imageDropActive, setImageDropActive] = useState(false);
  const [terminalError, setTerminalError] = useState<string | null>(null);
  function clearImageTray() {
    pasteRevision.current++;
    setPastedImages(images => images.length ? [] : images);
  }

  function imageReceiver() {
    const revision = pasteRevision.current;
    const id = ++pasteOrder.current;
    return (blob: Blob) => {
      if (pasteRevision.current !== revision) return;
      setPastedImages(images => [...images, { id, blob }].sort((a, b) => a.id - b.id).slice(-8));
    };
  }
  // 从 pane-head-actions（按钮 / 宠物区）按下时阻断整行 dragstart，避免误触发拖拽。
  const blockDragRef = useRef(false);

  useEffect(() => {
    if (preview) return;
    const container = containerRef.current;
    if (!container) return;
    clearImageTray();
    // Create the terminal before the first poll can deliver output. Settings
    // arrive independently; waiting for them here drops early PTY chunks.
    let disposed = false;
    setTerminalError(null);
      const term = new Terminal({
        fontFamily: FALLBACK_FONT_FAMILY,
        fontSize: 12,
        theme: resolveTerminalTheme(theme, terminalTransparent),
        cursorBlink: true,
        scrollback: 3000,
        // CanvasAddon only clears transparent frames correctly when xterm owns
        // an alpha-enabled backing canvas. Keep this enabled for both themes so
        // switching transparency does not require recreating the PTY terminal.
        allowTransparency: true,
        allowProposedApi: true,
        customGlyphs: true,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(container);
      try { term.loadAddon(new CanvasAddon()); }
      catch (error) { console.warn("终端 Canvas 不可用，使用默认渲染器:", error); }
      termRef.current = term;
      fitRef.current = fit;

      const doFit = () => safeFit(fit);
      const focusFrame = requestAnimationFrame(() => {
        doFit();
        term.focus();
      });

      term.attachCustomKeyEventHandler((event) => {
        if (previewImages && event.type === "keydown" && event.key === "Enter" && !event.isComposing
          && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) clearImageTray();
        if (event.type === "keydown" && !event.isComposing && (event.ctrlKey || event.metaKey)
          && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
          event.preventDefault();
          event.stopPropagation();
          openSearch();
          return false;
        }
        if (!isTerminalPasteShortcut(event)) return true;

        event.preventDefault();
        event.stopPropagation();
        void pasteClipboard(term, sessionId, previewImages ? imageReceiver() : undefined);
        return false;
      });
      const updateScroll = () => setScrolledBack(term.buffer.active.viewportY < term.buffer.active.baseY);
      term.onScroll(updateScroll);
      term.onWriteParsed(updateScroll);

      term.onData((data: string) => {
        // 过滤 xterm focus reporting(1004)，避免 claude 对话框误退出
        if (data === "\x1b[I" || data === "\x1b[O") return;
        invoke("pty_input", { sessionId, bytes: Array.from(encoder.encode(data)) })
          .catch(error => { if (!disposed) setTerminalError(`终端输入失败：${String(error)}`); });
      });
      term.onResize(({ cols, rows }) => {
        invoke("pty_resize", { sessionId, rows, cols }).catch(() => {});
      });

      const ro = new ResizeObserver(() => doFit());
      ro.observe(container);

      // 监听 MultiTerminal 分发的 poll_all 数据，取本 session 的 chunk 写入
      const onChunk = (e: Event) => {
        const detail = (e as CustomEvent).detail as Record<string, PtyChunk>;
        const c = detail[String(sessionId)];
        if (c && c.data.length > 0) {
          term.write(c.data);
        }
      };
      window.addEventListener("pty:chunk", onChunk as EventListener);
      const replay = recentPtyOutput(sessionId);
      if (replay) term.write(replay);

      let appearanceRevision = 0;
      const updateAppearance = (next: { fontFamily: string; fontSize: number }) => {
        if (termRef.current !== term) return;
        term.options.fontFamily = next.fontFamily;
        term.options.fontSize = next.fontSize;
        safeFit(fit);
      };
      const unsubscribeAppearance = subscribeTerminalAppearance((next) => {
        appearanceRevision += 1;
        updateAppearance(next);
      });
      void getTerminalAppearance().then(next => {
        if (!disposed && appearanceRevision === 0) updateAppearance(next);
      }).catch(error => { if (!disposed) setTerminalError(`读取终端外观失败：${String(error)}`); });
    return () => {
        disposed = true;
        window.cancelAnimationFrame(focusFrame);
        ro.disconnect();
        window.removeEventListener("pty:chunk", onChunk as EventListener);
        unsubscribeAppearance();
        term.dispose();
        searchRef.current = null;
        termRef.current = null;
        fitRef.current = null;
        pasteRevision.current++;
    };
  }, [preview, previewImages, sessionId]);

  useEffect(() => { if (hidden) closeSearch(false); }, [hidden]);

  useEffect(() => {
    const terminal = termRef.current;
    const pane = containerRef.current?.parentElement;
    const screen = terminal?.element?.querySelector<HTMLElement>(".xterm-screen");
    if (!pastedImages.length || hidden || !terminal || !pane || !screen) return;
    const positionTray = () => {
      const buffer = terminal.buffer.active;
      const cursorRow = buffer.baseY - buffer.viewportY + buffer.cursorY;
      const rowsBelow = Math.max(1, terminal.rows - cursorRow);
      const height = screen.clientHeight;
      const offset = Math.min(height - 104, rowsBelow * height / terminal.rows + 16);
      pane.style.setProperty("--terminal-image-tray-bottom", `${Math.max(16, offset)}px`);
    };
    positionTray();
    const written = terminal.onWriteParsed(positionTray);
    const resized = terminal.onResize(positionTray);
    return () => { written.dispose(); resized.dispose(); };
  }, [hidden, pastedImages.length, sessionId]);

  useEffect(() => {
    const terminal = termRef.current;
    if (preview || !terminal || !fileLinksEnabled) return;
    return installTerminalFileLinks(terminal, (path) => openFileRef.current?.(path));
  }, [fileLinksEnabled, preview, sessionId]);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = resolveTerminalTheme(theme, terminalTransparent);
      // Repaint every row after changing the canvas alpha/background. Without
      // this, the canvas renderer can retain the previous opaque frame and
      // produce black rectangles or overlapping glyph trails.
      termRef.current.refresh(0, termRef.current.rows - 1);
    }
  }, [terminalTransparent, theme]);

  useEffect(() => {
    if (hidden) return;
    const frame = window.requestAnimationFrame(() => {
      safeFit(fitRef.current);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hidden, maximized]);

  return (
    <div
      data-communication-session={communicationSessionId}
      className={
        "pane" +
        (kind === "terminal" && header.runtimeKind && isCliPetRuntimeKind(header.runtimeKind) ? " pane-has-cli-pet" : "") +
        (header.runtimeKind === "claude_code" ? " pane-has-session-pet" : "") +
        (hidden ? " pane-hidden" : "") +
        (maximized ? " pane-maximized" : "") +
        (fullWidth ? " pane-layout-wide" : "") +
        (terminalTransparent ? " pane-transparent" : "") +
        (dragged ? " pane-dragging" : "") +
        (dropTarget || imageDropActive ? " pane-drop-target" : "")
      }
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setImageDropActive(true);
          return;
        }
        if (!onPaneDragOver) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        onPaneDragOver();
      }}
      onDragLeave={(event) => {
        const relatedTarget = event.relatedTarget;
        if (
          !(relatedTarget instanceof Node) ||
          !event.currentTarget.contains(relatedTarget)
        ) {
          setImageDropActive(false);
          onPaneDragLeave?.();
        }
      }}
      onDrop={(event) => {
        const files = Array.from(event.dataTransfer.files);
        const intent = terminalDropIntent(files);
        if (intent !== "pane") {
          event.preventDefault();
          event.stopPropagation();
          setImageDropActive(false);
          onPaneDragLeave?.();
          if (intent === "reject") {
            console.warn("终端只接受 PNG、JPG、JPEG、GIF 和 WebP 图片拖放");
            return;
          }
          const image = files.find(isSupportedImageFile);
          if (image) {
            const onImage = previewImages ? imageReceiver() : undefined;
            void pasteImageFile(image, image.name, sessionId)
              .then(() => { onImage?.(image); termRef.current?.focus(); })
              .catch((error) => console.error("拖放图片到终端失败:", error));
          }
          return;
        }
        if (!onPaneDrop) return;
        event.preventDefault();
        onPaneDrop();
      }}
    >
      <div
        className="pane-head"
        draggable={onPaneDragStart !== undefined}
        title="拖动标题栏可调整位置"
        onPointerDownCapture={(event) => {
          const target = event.target;
          blockDragRef.current =
            target instanceof Element &&
            Boolean(target.closest(".pane-head-actions, .pane-status-trigger"));
        }}
        onPointerUpCapture={() => {
          blockDragRef.current = false;
        }}
        onPointerCancel={() => {
          blockDragRef.current = false;
        }}
        onDragStart={(event) => {
          if (blockDragRef.current) {
            event.preventDefault();
            blockDragRef.current = false;
            return;
          }
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", String(sessionId));
          onPaneDragStart?.();
        }}
        onDragEnd={onPaneDragEnd}
      >
        {header.showShellIcon && (
          <span className={`pane-shell-icon ${shell ?? "terminal"}`} aria-hidden="true">
            <TerminalWindowIcon size={19} />
          </span>
        )}
        {header.runtimeKind && (
          <AgentAvatar className="pane-runtime-logo" runtimeKind={header.runtimeKind} />
        )}
        <span className="pane-id">
          <strong>{header.title}</strong>
          {header.subtitle && <span>· {header.subtitle}</span>}
          {cliLaunchMode && <span className="pane-launch-mode" title="创建此会话时选择的启动模式；运行中切换以 CLI 自身显示为准">· 启动：{launchModeLabel(agentRuntimeKind, cliLaunchMode)}</span>}
        </span>
        {kind === "terminal" && header.runtimeKind && !preview && !hidden
          ? <TerminalStatusDetails key={sessionId} ptyId={sessionId} status={status} label={STATUS_LABELS[status]} terminal={termRef} />
          : <span className={`pane-status ${status}`} title={STATUS_LABELS[status]}>
            <span className={`status-dot ${status}`} />
            <span className="pane-status-label">{STATUS_LABELS[status]}</span>
          </span>}
        <div className="pane-head-actions">
          {header.runtimeKind === "claude_code" && <SessionPet status={status} />}
          {cliPetKind && (
            <CliSessionPet runtimeKind={cliPetKind} working={preview ? status === "running" : cliWorking} hidden={hidden} />
          )}
          {onHandoff && (
            <button
              type="button"
              className="pane-handoff pane-handoff-relay"
              title="把当前工作交接给其它 Agent"
              aria-label="工作交接"
              onClick={onHandoff}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="6.5" cy="8" r="2.75" />
                <path d="M2.5 18c.5-2.6 2-4 4-4s3.5 1.4 4 4" />
                <path d="M13 8.5h7" />
                <path d="M17.5 6 20 8.5 17.5 11" />
                <circle cx="17.5" cy="16.5" r="2.5" />
              </svg>
            </button>
          )}
          {!preview && (
            <button
              type="button"
              className={`pane-handoff pane-search${searchOpen ? " is-active" : ""}`}
              title={`${t("搜索终端输出")} (Ctrl+F)`}
              aria-label={t("搜索终端输出")}
              aria-expanded={searchOpen}
              onClick={openSearch}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="6.5" />
                <path d="M16 16l4.5 4.5" />
              </svg>
            </button>
          )}
          {onToggleMaximize && (
            <button
              className={`pane-maximize${maximized ? " is-active" : ""}`}
              type="button"
              aria-label={maximized ? "还原会话" : "最大化会话"}
              title={maximized ? "还原会话（Esc）" : "最大化会话"}
              aria-pressed={maximized}
              onClick={onToggleMaximize}
            >
              {maximized ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M19 10h-5V5" />
                  <path d="M14 10l6-6" />
                  <path d="M5 14h5v5" />
                  <path d="M10 14l-6 6" />
                </svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 4h5v5" />
                  <path d="M14 10l6-6" />
                  <path d="M9 20H4v-5" />
                  <path d="M10 14l-6 6" />
                </svg>
              )}
            </button>
          )}
          <button className="pane-close" type="button" title="停止会话" onClick={onClose}>
            <XIcon size={14} />
          </button>
        </div>
      </div>
      {terminalError && <p role="alert" className="pane-terminal-error">{terminalError}</p>}
      <div className="pane-term" onClick={() => termRef.current?.focus()}>
        {!hidden && searchOpen && <div className="terminal-find" role="search" onClick={event => event.stopPropagation()}
          onKeyDown={event => {
            if (event.key === "Escape") { event.stopPropagation(); closeSearch(); }
          }}>
          <input ref={searchField} autoFocus aria-label={t("搜索终端输出")} placeholder={t("搜索终端输出")} value={query}
            onChange={event => { setQuery(event.target.value); search(event.target.value, false, true); }}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); search(query, event.shiftKey); }
            }} />
          {query && !matched && <span role="status">{t("没有匹配")}</span>}
          <button type="button" disabled={!query} onClick={() => search(query, true)} aria-label={t("上一个匹配")}>↑</button>
          <button type="button" disabled={!query} onClick={() => search(query)} aria-label={t("下一个匹配")}>↓</button>
          {scrolledBack && <button type="button" onClick={returnToLive} title={t("返回实时输出")} aria-label={t("返回实时输出")}>⇊</button>}
          <button type="button" onClick={() => closeSearch()} aria-label={t("关闭搜索")}>×</button>
        </div>}
        {!hidden && !searchOpen && scrolledBack && <button type="button" className="terminal-return-live" onClick={event => {
          event.stopPropagation();
          returnToLive();
        }}>{t("返回实时输出")} ↓</button>}
        {preview ? (
          <div className="terminal-preview" aria-label={`${title} 终端预览`}>
            {kind === "terminal" ? (
              shell === "powershell" ? (
                <>
                  <p>PS D:\projects\crewvela&gt; <span className="terminal-highlight">npm run build</span></p>
                  <p className="terminal-muted">&gt; crewvela@0.1.0 build</p>
                  <p className="terminal-muted">&gt; vite build</p>
                  <p className="terminal-success">✓ 32 modules transformed.</p>
                  <p className="terminal-success">✓ built in 2.41s</p>
                  <p>PS D:\projects\crewvela&gt; <span className="terminal-block-cursor" /></p>
                </>
              ) : (
                <>
                  <p>C:\projects\crewvela&gt; <span className="terminal-highlight">git status</span></p>
                  <p>On branch main</p>
                  <p>Your branch is up to date with 'origin/main'.</p>
                  <p className="terminal-muted">Changes not staged for commit:</p>
                  <p className="terminal-error">  modified: src/App.tsx</p>
                  <p>C:\projects\crewvela&gt; <span className="terminal-block-cursor" /></p>
                </>
              )
            ) : (
              <>
                <p className="terminal-command">&gt; 检查当前项目并继续执行</p>
                <p className="terminal-muted">Thought for 3s</p>
                <p>正在分析工作区结构与现有改动。</p>
                <p className="terminal-muted">＊ Loaded project context</p>
                <p className="terminal-command">&gt; 输出下一步计划</p>
                <p>{providerName} 已完成检查，准备继续处理任务。</p>
                <p className="terminal-muted">＊ Worked for 7s</p>
                <p className="terminal-cursor">&gt; <span /></p>
              </>
            )}
          </div>
        ) : (
          <div ref={containerRef} className="pane-term-surface" />
        )}
        {!preview && !hidden && !scrolledBack && pastedImages.length > 0 && <TerminalImageTray images={pastedImages} />}
      </div>
    </div>
  );
}
