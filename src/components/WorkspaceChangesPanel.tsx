import { useEffect, useState, type Ref } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ArtifactRecord, GitStatusSnapshot } from "../types";
import { useTranslation } from "../useInterfaceLanguage";

function DiffText({ diff }: { diff: string }) {
  return <pre><code>{diff.split("\n").map((line, index) => <span key={index}
    data-line={line.startsWith("+") && !line.startsWith("+++") ? "added" : line.startsWith("-") && !line.startsWith("---") ? "removed" : undefined}>
    {line || "\u00a0"}</span>)}</code></pre>;
}

function patchFilename(patch: string) {
  const header = patch.split(/^@@/mu, 1)[0];
  const destination = /^(?:rename|copy) to (.+)$/mu.exec(header)?.[1];
  if (destination) return destination;
  const paths = [...header.matchAll(/^(?:\+\+\+|---) (\S[^\r\n]*)/gmu)]
    .map(match => match[1].trim()).filter(path => path !== "/dev/null");
  const path = paths[paths.length - 1] ?? /^diff --git .+ ("?b\/[^\r\n]+)$/mu.exec(header)?.[1];
  return path?.replace(/^"(.*)"$/u, "$1").replace(/^[ab]\//u, "");
}

export function CommitDiffContent({ artifact, files = false }: { artifact: ArtifactRecord; files?: boolean }) {
  const t = useTranslation();
  const { uri, contentHash } = artifact;
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [selectedFile, setSelectedFile] = useState(0);
  useEffect(() => {
    if (diff !== null || error) return;
    let current = true;
    void invoke<string>("git_diff", { cwd: uri, path: null, area: "commit", base: contentHash })
      .then(value => { if (current) setDiff(value); })
      .catch(reason => { if (current) setError(String(reason)); });
    return () => { current = false; };
  }, [uri, contentHash, diff, error]);
  if (error) return <div role="alert">{error} <button type="button" onClick={() => setError("")}>{t("重试")}</button></div>;
  if (diff === null) return <p role="status">{t("正在读取提交差异…")}</p>;
  if (!diff || !files) return <pre>{diff || t("此提交没有文件差异")}</pre>;
  const patches = diff.split(/(?=^diff --git )/mu).filter(Boolean);
  return <div className="team-workspace-diff">
    <div className="team-workspace-changed-files">{patches.map((patch, index) =>
      <button type="button" key={index} aria-pressed={selectedFile === index} onClick={() => setSelectedFile(index)}>{patchFilename(patch) ?? t("改动详情")}</button>)}</div>
    <DiffText diff={patches[selectedFile] ?? diff} />
  </div>;
}

type ChangeArea = "staged" | "unstaged" | "untracked";
const areaLabels: Record<ChangeArea, string> = { staged: "已暂存", unstaged: "未暂存", untracked: "未跟踪" };
const changeKey = (path: string, area: ChangeArea) => JSON.stringify([path, area]);

function WorkingTreeChanges({ root, active }: { root: string; active: boolean }) {
  const t = useTranslation();
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<GitStatusSnapshot | null>(null);
  const [statusError, setStatusError] = useState("");
  const [selection, setSelection] = useState("");
  const [preview, setPreview] = useState<{ key: string; text?: string; error?: string }>();
  useEffect(() => {
    if (!active) return;
    let current = true;
    void invoke<GitStatusSnapshot>("git_status", { cwd: root })
      .then(value => { if (current) { setStatus(value); setStatusError(""); } })
      .catch(reason => { if (current) { setStatus(null); setStatusError(String(reason)); } });
    return () => { current = false; };
  }, [root, active, revision]);

  const changes = (status?.entries ?? []).flatMap(entry => {
    const areas: ChangeArea[] = [];
    if (entry.untracked) areas.push("untracked");
    else {
      if (entry.staged) areas.push("staged");
      if (entry.unstaged || entry.conflicted) areas.push("unstaged");
    }
    return areas.map(area => ({ area, path: entry.path, key: changeKey(entry.path, area) }));
  });
  const selected = changes.find(change => change.key === selection) ?? changes[0];
  const path = selected?.path, area = selected?.area;
  const previewKey = JSON.stringify([path, area, revision]);
  useEffect(() => {
    if (!active || !path || !area) return;
    let current = true;
    void invoke<string>("git_diff", { cwd: root, path, area, base: null })
      .then(text => { if (current) setPreview({ key: previewKey, text }); })
      .catch(reason => { if (current) setPreview({ key: previewKey, error: String(reason) }); });
    return () => { current = false; };
  }, [active, root, path, area, previewKey]);

  const result = preview?.key === previewKey ? preview : undefined;
  return <div className="team-workspace-diff">
    <div className="workspace-diff-toolbar">
      <h2 className="team-workspace-commit">{t("工作区改动")}</h2>
      <button type="button" className="conversation-text-button" onClick={() => setRevision(value => value + 1)}>{t("刷新")}</button>
    </div>
    {statusError ? <p role="alert">{statusError}</p> : !status ? <p role="status">{t("正在读取工作区改动…")}</p> : !selected
      ? <p>{t("工作区没有未提交的改动")}</p>
      : <>
        <div className="team-workspace-changed-files">{changes.map(change => <button type="button" key={change.key}
          aria-pressed={selected.key === change.key} onClick={() => setSelection(change.key)}>
          {change.path} <small>{t(areaLabels[change.area])}</small>
        </button>)}</div>
        {result?.error ? <p role="alert">{result.error}</p> : !result ? <p role="status">{t("正在读取 Diff…")}</p>
          : result.text ? <DiffText diff={result.text} /> : <p>{t("此文件没有可显示的差异")}</p>}
      </>}
  </div>;
}

export function WorkspaceChangesPanel({ root, active, artifact, commitHeadingRef }: {
  root: string | null;
  active: boolean;
  artifact?: ArtifactRecord;
  commitHeadingRef?: Ref<HTMLHeadingElement>;
}) {
  const t = useTranslation();
  if (artifact) return <>
    <h2 className="team-workspace-commit" ref={commitHeadingRef} tabIndex={-1}>
      {t("提交")} <code title={artifact.contentHash ?? undefined}>{artifact.contentHash?.slice(0, 12)}</code>
    </h2>
    <CommitDiffContent key={JSON.stringify([artifact.uri, artifact.contentHash])} artifact={artifact} files />
  </>;
  return root ? <WorkingTreeChanges key={root} root={root} active={active} /> : <p>{t("请先打开一个工作区")}</p>;
}
