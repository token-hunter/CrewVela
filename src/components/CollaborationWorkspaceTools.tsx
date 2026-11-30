import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { FileText, GitDiff, Globe, SidebarSimple } from "@phosphor-icons/react";
import type { ArtifactRecord } from "../types";
import { useTranslation } from "../useInterfaceLanguage";
import { BrowserPanel } from "./BrowserPanel";
import { FileExplorerPanel } from "./FileExplorerPanel";
import { CommitDiffContent } from "./FormalConversationPlan";

const tools = [
  { id: "changes", label: "改动", Icon: GitDiff },
  { id: "files", label: "文件", Icon: FileText },
  { id: "browser", label: "浏览器", Icon: Globe },
] as const;
export type CollaborationWorkspaceTool = typeof tools[number]["id"];

const WIDTH_KEY = "crewvela-collaboration-tools-width";
const MIN_WIDTH = 252;

function loadWidth(): number | null {
  try {
    const width = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(width) && width > 0 ? width : null;
  } catch { return null; }
}

function widthRange(panel: HTMLElement) {
  const max = Number.parseFloat(getComputedStyle(panel).maxWidth);
  return { min: Math.min(MIN_WIDTH, max), max };
}

export function CollaborationWorkspaceTools({ active, visible, tab, root, artifact, onTab, onClose }: {
  active: boolean;
  visible: boolean;
  tab: CollaborationWorkspaceTool;
  root: string | null;
  artifact?: ArtifactRecord;
  onTab: (value: CollaborationWorkspaceTool) => void;
  onClose: () => void;
}) {
  const t = useTranslation();
  const [browserId] = useState(() => crypto.randomUUID());
  const [browserMounted, setBrowserMounted] = useState(tab === "browser");
  const [preferredWidth, setPreferredWidth] = useState(loadWidth);
  const [size, setSize] = useState({ width: MIN_WIDTH, min: MIN_WIDTH, max: MIN_WIDTH });
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ pointerId: number; startX: number; width: number; preference: number | null } | null>(null);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!visible || !node || !node.parentElement) return;
    const measure = () => setSize({ width: node.getBoundingClientRect().width, ...widthRange(node) });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(node.parentElement);
    return () => observer.disconnect();
  }, [visible]);

  const clamp = (width: number) => {
    const range = panel.current ? widthRange(panel.current) : size;
    return Math.round(Math.min(range.max, Math.max(range.min, width)));
  };
  const saveWidth = (width: number | null) => {
    setPreferredWidth(width);
    try {
      if (width === null) localStorage.removeItem(WIDTH_KEY);
      else localStorage.setItem(WIDTH_KEY, String(width));
    } catch { /* The current split can still be resized without storage. */ }
  };
  const finishResize = (event: PointerEvent<HTMLDivElement>) => {
    const session = drag.current;
    if (session?.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.type !== "pointerup" || event.clientX === session.startX) {
      setPreferredWidth(session.preference);
      return;
    }
    saveWidth(clamp(session.width + session.startX - event.clientX));
  };

  return <aside ref={panel} className="team-workspace-tools" aria-label={t("协作工作面板")} hidden={!visible}
    style={preferredWidth === null ? undefined : { "--team-workspace-tools-width": `${preferredWidth}px` } as CSSProperties}>
    <div className="team-workspace-tools-resizer" role="separator" aria-label={t("调整协作工作面板宽度")}
      aria-orientation="vertical" aria-valuemin={Math.round(size.min)} aria-valuemax={Math.round(size.max)}
      aria-valuenow={Math.round(size.width)} tabIndex={0}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current || !panel.current) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        drag.current = { pointerId: event.pointerId, startX: event.clientX,
          width: panel.current.getBoundingClientRect().width, preference: preferredWidth };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const session = drag.current;
        if (session?.pointerId === event.pointerId) setPreferredWidth(clamp(session.width + session.startX - event.clientX));
      }}
      onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={finishResize}
      onDoubleClick={() => saveWidth(null)}
      onKeyDown={event => {
        if (!panel.current || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        event.preventDefault();
        const width = panel.current.getBoundingClientRect().width;
        saveWidth(clamp(width + (event.key === "ArrowLeft" ? 24 : -24)));
      }} />
    <div className="team-workspace-tools-tabs">
      {tools.map(({ id, label, Icon }) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => {
        if (id === "browser") setBrowserMounted(true);
        onTab(id);
      }}>
        <Icon size={16} aria-hidden="true" />{t(label)}
      </button>)}
      <button type="button" className="team-workspace-tools-close" aria-label={t("收起协作工作面板")} onClick={onClose}>
        <SidebarSimple size={17} aria-hidden="true" />
      </button>
    </div>
    {tab === "changes" && <div className="team-workspace-tool-content">
      {artifact ? <>
        <p className="team-workspace-commit">{t("提交")} <code title={artifact.contentHash ?? undefined}>{artifact.contentHash?.slice(0, 12)}</code></p>
        <CommitDiffContent key={artifact.id} artifact={artifact} files />
      </> : <p>{t("本话题暂无可查看的提交")}</p>}
    </div>}
    {tab === "files" && <div className="team-workspace-tool-content team-workspace-tool-files">
      <FileExplorerPanel root={root} active={active && visible} />
    </div>}
    {browserMounted && <div className="team-workspace-tool-content team-workspace-tool-browser" hidden={tab !== "browser"}>
      <BrowserPanel panelId={browserId} active={active && visible && tab === "browser"} />
    </div>}
  </aside>;
}
