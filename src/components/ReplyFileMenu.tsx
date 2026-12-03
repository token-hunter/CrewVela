import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import type { FileLocation } from "../projectQuickOpen";
import type { WorkspaceReferenceInfo } from "../roundtableFiles";
import type { RoundtableText, RoundtableTextKey } from "../roundtableText";
import type { RoundtableOpenFile } from "./RoundtableEvidence";

export interface ReplyFileMenuTarget {
  root: string;
  location: FileLocation;
  trigger: HTMLButtonElement;
  x: number;
  y: number;
}

interface Props {
  t: RoundtableText;
  target: ReplyFileMenuTarget;
  onClose: () => void;
  onOpenFile: RoundtableOpenFile;
  onOpenTerminal?: (directory: string) => Promise<void>;
  onError: (message: string) => void;
  copyText: (text: string) => Promise<boolean>;
}

export function ReplyFileMenu({ t, target, onClose, onOpenFile, onOpenTerminal, onError, copyText }: Props) {
  const { root, location, trigger, x, y } = target;
  const menu = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<WorkspaceReferenceInfo>();
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void invoke<WorkspaceReferenceInfo>("workspace_reference_info", { root, path: location.path, menu: true })
      .then(value => { if (!cancelled) setInfo(value); }, reason => { if (!cancelled) setError(String(reason)); });
    return () => { cancelled = true; };
  }, [root, location.path]);

  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const margin = 8;
    element.style.left = `${Math.max(margin, Math.min(x, innerWidth - element.offsetWidth - margin))}px`;
    element.style.top = `${Math.max(margin, Math.min(y, innerHeight - element.offsetHeight - margin))}px`;
  }, [x, y, info, error]);

  useLayoutEffect(() => { menu.current?.focus({ preventScroll: true }); }, []);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) onClose();
    };
    const onWheel = (event: WheelEvent) => {
      if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) onClose();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("wheel", onWheel, { capture: true, passive: true });
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const dismiss = () => {
    onClose();
    trigger.focus({ preventScroll: true });
  };
  const actions: { label: RoundtableTextKey; run: () => void | Promise<void> }[] = [];
  if (info) {
    const args = { root, relativePath: info.relativePath };
    const systemOpen = () => invoke<void>("workspace_open_path", args);
    const openWith = (application: "vs_code" | "wsl") => invoke<void>("workspace_open_reference", {
      ...args, application, line: location.line, column: location.column,
    });
    const copy = async (text: string) => {
      if (!await copyText(text)) throw Error(t("无法复制到剪贴板"));
    };
    actions.push(
      info.directory
        ? { label: "打开文件夹", run: systemOpen }
        : { label: "在右侧辅助栏打开", run: () => onOpenFile(root, info.relativePath, location.line, location.column) },
      { label: "在 VS Code 中打开", run: () => openWith("vs_code") },
    );
    if (!info.directory) {
      actions.push(
        { label: "用默认应用打开", run: systemOpen },
        { label: "在文件管理器中定位", run: () => invoke("workspace_reveal_path", args) },
      );
    }
    if (onOpenTerminal) actions.push({ label: "在所在目录打开终端", run: () => onOpenTerminal(info.terminalDirectory) });
    if (info.wsl) actions.push({ label: "在 WSL 中打开所在目录", run: () => openWith("wsl") });
    actions.push({ label: "复制路径", run: () => copy(info.absolutePath) });
    if (info.copyableText) {
      actions.push({ label: "复制文件内容", run: async () => {
        const text = await invoke<string>("workspace_read_text", args);
        if (text.includes("\0")) throw Error(t("该文件不是可复制的文本"));
        await copy(text);
      } });
    }
    if (!info.directory) {
      actions.push({ label: "另存为", run: () => invoke("workspace_save_file_copy", { root, path: info.relativePath }) });
    }
  }

  return createPortal(<div ref={menu} role="menu" tabIndex={-1} className="roundtable-file-menu"
    aria-label={t("文件链接操作")} aria-busy={!info && !error}
    onContextMenu={event => event.preventDefault()}
    onKeyDown={event => {
      if (event.key === "Escape" || event.key === "Tab") {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); }
        dismiss();
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const buttons = Array.from(menu.current?.querySelectorAll("button") ?? []);
        const index = buttons.findIndex(button => button === document.activeElement);
        if (event.key === "Home" || (index < 0 && event.key === "ArrowDown")) buttons[0]?.focus();
        else if (event.key === "End" || index < 0) buttons[buttons.length - 1]?.focus();
        else buttons[(index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
      }
    }}>
    {actions.map(({ label, run }) => <button key={label} type="button" role="menuitem" tabIndex={-1}
      onClick={() => {
        dismiss();
        void Promise.resolve().then(run).catch(reason => onError(String(reason)));
      }}>{t(label)}</button>)}
    {error ? <div role="alert">{error}</div> : !info && <div role="status">{t("正在读取…")}</div>}
  </div>, document.body);
}
