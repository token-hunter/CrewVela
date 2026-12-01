import { useTranslation } from "../useInterfaceLanguage";
import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { MinusIcon } from "@phosphor-icons/react/dist/csr/Minus";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { SidebarSimpleIcon } from "@phosphor-icons/react/dist/csr/SidebarSimple";
import { SquareIcon } from "@phosphor-icons/react/dist/csr/Square";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import type { WorkspaceTab } from "../workspaceTabs";
import type { AppViewMenuProps } from "../appView";
import { CollapsedAppTools } from "./AppToolsMenu";

interface Props {
  tabs: WorkspaceTab[];
  roundtable?: boolean;
  activeTabId: string;
  onSelect: (tabId: string) => void;
  onAdd: () => void;
  onClose: (tab: WorkspaceTab) => void;
  canClose?: boolean;
  onRename: (tab: WorkspaceTab, title: string) => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenSettings?: () => void;
  rightSidebarOpen: boolean;
  onToggleRightSidebar: () => void;
  viewMenu?: AppViewMenuProps;
}

export function WorkspaceTabs({
  tabs, roundtable,
  activeTabId,
  onSelect,
  onAdd,
  onClose,
  canClose = true,
  onRename,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenSettings,
  rightSidebarOpen,
  onToggleRightSidebar,
  viewMenu,
}: Props) {
  const t = useTranslation();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (renamingId !== null) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [renamingId]);

  const startRename = (tab: WorkspaceTab) => {
    setDraft(tab.title);
    setRenamingId(tab.id);
  };

  const commitRename = (tab: WorkspaceTab) => {
    const title = draft.trim();
    if (title && title !== tab.title) onRename(tab, title);
    setRenamingId(null);
  };

  const appWindow =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
      ? getCurrentWindow()
      : null;
  const reportWindowError = (action: string) => (error: unknown) =>
    console.error(`窗口${action}失败:`, error);

  return (
    <div
      className="workspace-tabs"
      role="tablist"
      aria-label={t("工作区页签")}
      data-tauri-drag-region
    >
      {roundtable && <span className="roundtable-wordmark" data-tauri-drag-region><strong>CrewVela</strong><span>{t("圆桌对话")}</span></span>}
      {sidebarCollapsed && <CollapsedAppTools view={viewMenu} onSettings={onOpenSettings} />}
      {sidebarCollapsed && (
        <button
          type="button"
          className="workspace-sidebar-expand"
          aria-label={t("展开侧栏")}
          title={t("展开侧栏")}
          onClick={onToggleSidebar}
        >
          <SidebarSimpleIcon size={18} />
        </button>
      )}
      {tabs.map((tab) => {
        const active = tab.id === activeTabId;
        const renaming = renamingId === tab.id;
        return (
          <div
            key={tab.id}
            className={`workspace-tab${active ? " active" : ""}`}
            role="tab"
            aria-selected={active}
          >
            {renaming ? (
              <input
                ref={inputRef}
                className="workspace-tab-input"
                value={draft}
                maxLength={24}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => commitRename(tab)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                  if (event.key === "Enter") commitRename(tab);
                  if (event.key === "Escape") setRenamingId(null);
                }}
              />
            ) : (
              <button
                type="button"
                className="workspace-tab-title"
                title={t("双击重命名")}
                onClick={() => onSelect(tab.id)}
                onDoubleClick={() => startRename(tab)}
              >
                {tab.title}
              </button>
            )}
            {tabs.length > 1 && (
              <button
                type="button"
                className="workspace-tab-close"
                aria-label={t("关闭页签 {title}", { title: tab.title })}
                title={canClose ? `关闭页签 ${tab.title}` : "会话数据正在加载"}
                disabled={!canClose}
                onClick={() => onClose(tab)}
              >
                <XIcon size={11} weight="bold" />
              </button>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="workspace-tab-add"
        aria-label={t("新增页签")}
        title={t("新增页签")}
        onClick={onAdd}
      >
        <PlusIcon size={13} weight="bold" />
      </button>
      <button
        type="button"
        className={`workspace-right-sidebar-toggle${rightSidebarOpen ? " active" : ""}`}
        aria-label={t("切换右侧栏")}
        title={t("切换右侧栏")}
        aria-pressed={rightSidebarOpen}
        onClick={onToggleRightSidebar}
      >
        <SidebarSimpleIcon size={18} />
      </button>
      <div className="window-controls">
        <button
          type="button"
          className="window-control"
          aria-label={t("最小化")}
          title={t("最小化")}
          onClick={() =>
            void appWindow?.minimize().catch(reportWindowError("最小化"))
          }
        >
          <MinusIcon size={13} />
        </button>
        <button
          type="button"
          className="window-control"
          aria-label={t("最大化 / 还原")}
          title={t("最大化 / 还原")}
          onClick={() =>
            void appWindow
              ?.toggleMaximize()
              .catch(reportWindowError("最大化切换"))
          }
        >
          <SquareIcon size={12} />
        </button>
        <button
          type="button"
          className="window-control window-control-close"
          aria-label={t("关闭")}
          title={t("关闭")}
          onClick={() =>
            void appWindow?.close().catch(reportWindowError("关闭"))
          }
        >
          <XIcon size={13} weight="bold" />
        </button>
      </div>
    </div>
  );
}
