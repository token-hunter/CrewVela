import { FileArchive, FileAudio, FileCode, FileText, FileVideo, Image as ImageIcon, X } from "@phosphor-icons/react";
import { convertFileSrc, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { createPortal } from "react-dom";
import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { roundtableTitle, type RoundtableAttachment } from "../roundtableModel";
import type { RoundtableText } from "../roundtableText";
import "../styles/roundtable.css";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif|heic)$/i;
const THUMBNAIL_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|c|cc|cpp|h|hpp|cs|rb|php|sh|ps1|bat|cmd|sql|json|yaml|yml|toml|xml|html|css|scss|less|vue|svelte)$/i;

export function AttachmentIcon({ name }: { name: string }) {
  if (IMAGE_EXT.test(name)) return <ImageIcon size={14} aria-hidden="true" />;
  if (/\.(zip|7z|rar|tar|gz|bz2|xz|tgz)$/i.test(name)) return <FileArchive size={14} aria-hidden="true" />;
  if (/\.(mp3|m4a|aac|wav|flac|ogg|opus)$/i.test(name)) return <FileAudio size={14} aria-hidden="true" />;
  if (/\.(mp4|mov|mkv|avi|m4v|webm|mpeg|mpg)$/i.test(name)) return <FileVideo size={14} aria-hidden="true" />;
  if (CODE_EXT.test(name)) return <FileCode size={14} aria-hidden="true" />;
  return <FileText size={14} aria-hidden="true" />;
}

export function AttachmentVisual({ file }: { file: RoundtableAttachment }) {
  const [failed, setFailed] = useState(false);
  if (file.preview && !failed && THUMBNAIL_EXT.test(file.name)) {
    return <img className="chat-attachment-thumbnail" src={convertFileSrc(file.path)} alt="" onError={() => setFailed(true)} />;
  }
  return <AttachmentIcon name={file.name} />;
}

export function mergeChatAttachments(existing: RoundtableAttachment[], incoming: RoundtableAttachment[]) {
  const seen = new Set(existing.map(item => item.path));
  const merged = [...existing];
  for (const file of incoming) {
    const path = file.path.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    merged.push({ ...file, path, name: file.name || roundtableTitle(path) });
  }
  return merged.length === existing.length ? existing : merged;
}

export function ChatAttachmentDialog({ t, directory, onAdd, onImport, onClose }: {
  t: RoundtableText;
  directory?: string;
  onAdd: (attachments: RoundtableAttachment[]) => void;
  onImport: (files: File[]) => void;
  onClose: () => void;
}) {
  const attachTitleId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [pickingFiles, setPickingFiles] = useState(false);
  const mounted = useRef(false);
  const onAddRef = useRef(onAdd);
  const onCloseRef = useRef(onClose);
  onAddRef.current = onAdd;
  onCloseRef.current = onClose;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", dismiss, true);
    return () => window.removeEventListener("keydown", dismiss, true);
  }, []);

  async function chooseFiles() {
    if (pickingFiles) return;
    if (isTauri()) {
      setPickingFiles(true);
      try {
        const selected = await openFileDialog({
          multiple: true,
          directory: false,
          title: t("上传或添加文件"),
          defaultPath: directory,
        });
        const paths = Array.isArray(selected) ? selected : typeof selected === "string" ? [selected] : [];
        if (mounted.current && paths.length > 0) {
          onAddRef.current(paths.map(path => ({ path, name: roundtableTitle(path), preview: true })));
          onCloseRef.current();
        }
        return;
      } catch {
        // Fall through to native file input when dialog IPC is unavailable (e.g. fixture mocks).
      } finally {
        if (mounted.current) setPickingFiles(false);
      }
    }
    if (mounted.current) fileInputRef.current?.click();
  }

  function handleBrowserFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    onImport(Array.from(fileList));
    onCloseRef.current();
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    handleBrowserFiles(event.dataTransfer.files);
  }

  useEffect(() => {
    if (!isTauri()) return;
    let activeListener = true;
    let unlisten: (() => void) | undefined;
    try {
      void getCurrentWindow().onDragDropEvent(event => {
        if (!activeListener) return;
        const type = event.payload.type;
        if (type === "enter" || type === "over") {
          setDragOver(true);
        } else if (type === "leave") {
          setDragOver(false);
        } else if (type === "drop") {
          setDragOver(false);
          const paths = event.payload.paths ?? [];
          if (paths.length > 0) {
            onAddRef.current(paths.map(path => ({ path, name: roundtableTitle(path) })));
            onCloseRef.current();
          }
        }
      }).then(fn => {
        if (activeListener) unlisten = fn;
        else fn();
      }).catch(() => {});
    } catch {
      // Non-windowed mock environment.
    }
    return () => {
      activeListener = false;
      unlisten?.();
    };
  }, []);

  return createPortal(
      <div className="roundtable-upload-backdrop" onClick={onClose}
        onDragOver={event => event.stopPropagation()} onDrop={event => { event.preventDefault(); event.stopPropagation(); }}
        onPaste={event => event.stopPropagation()}>
      <div
        className="roundtable-upload-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={attachTitleId}
        onClick={event => event.stopPropagation()}
      >
        <div className="roundtable-upload-header">
          <h2 id={attachTitleId}>{t("上传或添加文件")}</h2>
          <button type="button" className="roundtable-upload-close" aria-label={t("关闭")} title={t("关闭")} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div
          className={`roundtable-upload-dropzone${dragOver ? " is-drag-over" : ""}`}
          onDragEnter={event => { event.preventDefault(); setDragOver(true); }}
          onDragOver={event => { event.preventDefault(); setDragOver(true); }}
          onDragLeave={event => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
          }}
          onDrop={handleDrop}
        >
          <p className="roundtable-upload-title">{t("将文件或照片拖到此处")}</p>
          <p className="roundtable-upload-subtitle">{t("文档、图片、电子表格和代码文件")}</p>
          <button type="button" className="roundtable-upload-choose" disabled={pickingFiles} onClick={() => void chooseFiles()}>
            {t("选择文件")}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            aria-hidden="true"
            onChange={event => {
              handleBrowserFiles(event.currentTarget.files);
              event.currentTarget.value = "";
            }}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
