import { useTranslation } from "../useInterfaceLanguage";
import { open as openDirectory } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { ChatCircleDotsIcon } from "@phosphor-icons/react/dist/csr/ChatCircleDots";
import { FolderSimpleIcon } from "@phosphor-icons/react/dist/csr/FolderSimple";
import { GearSixIcon } from "@phosphor-icons/react/dist/csr/GearSix";
import { RobotIcon } from "@phosphor-icons/react/dist/csr/Robot";
import { TerminalIcon } from "@phosphor-icons/react/dist/csr/Terminal";
import { useRuntimeAvailability } from "../runtimeAvailability";
import type { Project, SessionDirectory } from "../types";
import { TERMINAL_AGENTS } from "../newSessionAgents";
import { resolveSessionDirectory } from "../sessionDirectory";
import type { PetDefinition } from "../petSettings";

interface Props {
  projects: Project[];
  directory: SessionDirectory | null;
  workspacePet: PetDefinition;
  onDirectoryChange: (directory: SessionDirectory) => void;
  onNewChat: (directory: SessionDirectory) => void;
  onOpenBots: (directory?: SessionDirectory) => void;
  onLaunch: (directory: SessionDirectory) => void;
  onManageAgents: () => void;
}

export function EmptyWorkspaceLauncher({ projects, directory, workspacePet, onDirectoryChange, onNewChat, onOpenBots, onLaunch, onManageAgents }: Props) {
  const t = useTranslation();
  const { isRuntimeEnabled, ready, error, refresh } = useRuntimeAvailability();
  const hasEnabledAgent = ready && TERMINAL_AGENTS.some(isRuntimeEnabled);
  const chosenId = directory?.id ?? null;
  const [picking, setPicking] = useState(false);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const pickingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const pickDirectory = async () => {
    if (pickingRef.current) return;
    pickingRef.current = true;
    setPicking(true);
    setDirectoryError(null);
    try {
      const selected = await openDirectory({ directory: true, multiple: false, title: "选择工作目录", defaultPath: directory?.path });
      if (!mountedRef.current || typeof selected !== "string" || !selected.trim()) return;
      onDirectoryChange(resolveSessionDirectory(selected, projects));
    } catch (reason) {
      if (mountedRef.current) setDirectoryError(`选择目录失败：${String(reason)}`);
    } finally {
      pickingRef.current = false;
      if (mountedRef.current) setPicking(false);
    }
  };

  const forceExpanded = Boolean(picking || directoryError || (ready && !hasEnabledAgent) || (!ready && error));

  return (
    <div className="empty-state">
      <section className="ews-card" aria-label={t("新建会话")} data-expanded={forceExpanded ? "true" : undefined}>
        <img className="ews-mascot" src={workspacePet.src} alt="" aria-hidden="true" draggable={false} />
        <div className="ews-projects" role="radiogroup" aria-label={t("工作目录")}>
          {projects.map((project) => (
            <label key={project.id} className="ews-row" title={project.path}>
              <input
                type="radio"
                name="ews-project"
                checked={project.id === chosenId}
                disabled={picking}
                onChange={() => { setDirectoryError(null); onDirectoryChange(project); }}
              />
              <FolderSimpleIcon size={16} aria-hidden="true" />
              <span className="ews-row-label">{project.name}</span>
              {project.id === chosenId && <CheckIcon className="ews-check" size={15} weight="bold" aria-hidden="true" />}
            </label>
          ))}
          {directory && !directory.id && (
            <label className="ews-row" title={directory.path}>
              <input type="radio" name="ews-project" checked disabled={picking} onChange={() => {}} />
              <FolderSimpleIcon size={16} aria-hidden="true" />
              <span className="ews-row-label">{directory.name}</span>
              <CheckIcon className="ews-check" size={15} weight="bold" aria-hidden="true" />
            </label>
          )}
          <button type="button" className="ews-row is-other" disabled={picking} onClick={() => void pickDirectory()}>
            <FolderSimpleIcon size={16} aria-hidden="true" />
            <span className="ews-row-label">{picking ? "正在选择目录…" : t("选择其他目录…")}</span>
          </button>
        </div>
        {directoryError && <div role="alert">{directoryError}</div>}
        <div className="ews-peek-cue" aria-hidden="true">
          <span className="ews-peek-bar" />
        </div>
        <div className="ews-actions-collapse">
          <div className="ews-actions-inner">
            <div className="ews-divider" />
            <div className="ews-actions">
              <button type="button" className="ews-pill" disabled={picking || !directory}
                onClick={() => { if (directory && !pickingRef.current) onNewChat(directory); }}>
                <ChatCircleDotsIcon size={16} aria-hidden="true" />
                <span>{t("新建聊天")}</span>
              </button>
              <button type="button" className="ews-pill" disabled={picking || !directory || !hasEnabledAgent}
                aria-haspopup="dialog" onClick={() => { if (directory && !pickingRef.current) onLaunch(directory); }}>
                <TerminalIcon size={16} aria-hidden="true" />
                <span>{t("新建CLI")}</span>
              </button>
              <button type="button" className="ews-pill" disabled={picking}
                onClick={() => { if (!pickingRef.current) onOpenBots(directory ?? undefined); }}>
                <RobotIcon size={16} aria-hidden="true" />
                <span>{t("打开Bots")}</span>
              </button>
            </div>
          </div>
        </div>
        {ready && !hasEnabledAgent && <button type="button" className="ews-row is-other" onClick={onManageAgents}>
          <GearSixIcon size={16} aria-hidden="true" />
          <span className="ews-row-label">{t("前往 Runtime")}</span>
        </button>}
        {!ready && error && <div className="ews-runtime-error" role="alert">
          <span>{error}</span><button type="button" className="btn secondary" onClick={() => void refresh()}>{t("重新读取配置")}</button>
        </div>}
      </section>
    </div>
  );
}
