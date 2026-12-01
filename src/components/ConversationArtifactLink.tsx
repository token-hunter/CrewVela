import { useState, type ReactNode } from "react";
import { ArrowUpRight, DownloadSimple, FileText, Image, Play, Table, VideoCamera } from "@phosphor-icons/react";
import { knownFilePreviewKind } from "../fileTypes";
import { useTranslation } from "../useInterfaceLanguage";

const spreadsheetExtensions = new Set(["csv", "tsv", "xls", "xlsx", "ods"]);
const displays = {
  spreadsheet: { Icon: Table, Action: DownloadSimple, label: "下载文件" },
  file: { Icon: FileText, Action: ArrowUpRight, label: "打开文件" },
  image: { Icon: Image, Action: ArrowUpRight, label: "预览图片" },
  video: { Icon: VideoCamera, Action: Play, label: "播放视频" },
};

export type OpenConversationArtifact = (path: string, download: boolean) => Promise<void>;

export function conversationArtifactPath(url?: string) {
  if (!url) return;
  let path: string;
  try { path = decodeURIComponent(url.replace(/^file:\/\/(?=\/)/i, "")); }
  catch { return; }
  path = path.replace(/\\/g, "/").replace(/^\/(?=[a-z]:\/)/i, "");
  if (path.startsWith("//") || /[\u0000-\u001f?#]/u.test(path) || path.replace(/^[a-z]:\//i, "").includes(":")) return;
  const parts = path.split("/");
  if (!/\.[\p{L}\p{N}]+$/u.test(parts[parts.length - 1]) || parts.some(part => part === ".." || /^\.git$/i.test(part))) return;
  return path.replace(/^\.\//, "");
}

export function ConversationArtifactLink({ path, children, onOpen }: {
  path: string;
  children?: ReactNode;
  onOpen: OpenConversationArtifact;
}) {
  const t = useTranslation();
  const name = path.slice(path.lastIndexOf("/") + 1);
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const preview = knownFilePreviewKind(extension);
  const kind = spreadsheetExtensions.has(extension) ? "spreadsheet" : preview === "image" || preview === "video" ? preview : "file";
  const { Icon, Action, label } = displays[kind];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const action = async () => {
    setBusy(true);
    setError("");
    try { await onOpen(path, kind === "spreadsheet"); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  return <span className="conversation-artifact-link" data-kind={kind}>
    <button type="button" className="conversation-artifact-button" title={`${t(label)} · ${path}`} disabled={busy} onClick={() => void action()}>
      <Icon className="conversation-artifact-icon" size={15} aria-hidden="true" />
      <span>{children || name}</span>
      <Action className="conversation-artifact-action" size={13} aria-hidden="true" />
    </button>
    {error && <span role="alert" className="conversation-link-error">{t("无法读取产物")} · {error}</span>}
  </span>;
}
