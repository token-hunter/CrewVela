/// <reference types="vite/client" />

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FileCode, FileImage, FilePdf, FileXls, FileZip, FilmSlate, Folder, Info, MusicNote } from "@phosphor-icons/react";
import { MicrosoftExcelLogoIcon } from "@phosphor-icons/react/dist/csr/MicrosoftExcelLogo";
import type { Element, Root } from "hast";
import { codeFileLanguage } from "../codeFileLanguages";
import { roundtableFileReference, type WorkspaceReferenceInfo } from "../roundtableFiles";

const windowsRoot = /^[a-z]:[\\/]|^\\\\/i;
const absolutePath = /^(?:[a-z]:[\\/]|[\\/])/i;

export function replyFilePath(directory: string, path: string) {
  if (absolutePath.test(path)) return path;
  const separator = directory.includes("\\") && windowsRoot.test(directory) ? "\\" : "/";
  const relative = path.replace(/^(?:\.[\\/])+/, "");
  return `${directory.replace(/[\\/]+$/, "")}${separator}${windowsRoot.test(directory) ? relative.replace(/[\\/]/g, separator) : relative}`;
}

function pathForComparison(path: string) {
  const normalized = windowsRoot.test(path) ? path.replace(/\\/g, "/").toLowerCase() : path;
  return normalized.replace(/\/+$/, "") || normalized;
}

export function replyFileLabel(directory: string, path: string, label: string, line?: number, column?: number) {
  const labelPath = roundtableFileReference(label, true)?.path;
  if (label && (!labelPath || pathForComparison(replyFilePath(directory, labelPath)) !== pathForComparison(replyFilePath(directory, path)))) return label;
  const name = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
  return line ? `${name}:${line}${column ? `:${column}` : ""}` : name;
}

// A reply may already put a copyable absolute path after the link. Keep that text in place.
export function keepReplyPaths(directory: string) {
  function visit(parent: Root | Element) {
    let reference: { node: Element; path: string } | undefined;
    for (const child of parent.children) {
      if (child.type === "element" && (child.tagName === "a" || child.tagName === "img")) {
        const url = child.properties[child.tagName === "a" ? "href" : "src"];
        const target = typeof url === "string" && roundtableFileReference(url, true);
        reference = target ? { node: child, path: replyFilePath(directory, target.path) } : undefined;
        continue;
      }
      if (reference && child.type === "element" && child.tagName === "code") {
        const code = child.children.length === 1 && child.children[0].type === "text" ? child.children[0].value : "";
        if (pathForComparison(code) === pathForComparison(reference.path)) {
          reference.node.properties.dataReplyPathProvided = true;
          child.properties.dataReplyCopyablePath = true;
        }
        reference = undefined;
      } else if (reference && child.type === "text") {
        const value = windowsRoot.test(reference.path) ? child.value.replace(/\\/g, "/").toLowerCase() : child.value;
        const path = pathForComparison(reference.path);
        const index = value.indexOf(path);
        if (index < 0) continue;
        const [next] = value.slice(index + path.length).replace(/^\/+/, "");
        if (!next || /[\s,;。；，、)）\]”"']/.test(next)) {
          reference.node.properties.dataReplyPathProvided = true;
          reference = undefined;
        }
      } else if (child.type === "element") {
        reference = undefined;
        visit(child);
      }
    }
  }
  return (tree: Root) => visit(tree);
}

const icons = {
  file: Info, folder: Folder, image: FileImage, audio: MusicNote, video: FilmSlate,
  spreadsheet: FileXls, archive: FileZip, pdf: FilePdf,
};
const codeLanguageLogos = import.meta.glob<string>("../assets/code-languages/*.svg", {
  eager: true,
  import: "default",
  query: "?url&no-inline",
});

export function ReplyFileIcon({ directory, path, kind, checkDirectory = false }: {
  directory: string;
  path: string;
  kind: Exclude<keyof typeof icons, "archive" | "folder">;
  checkDirectory?: boolean;
}) {
  const [folder, setFolder] = useState<{ directory: string; path: string }>();
  useEffect(() => {
    if (!checkDirectory || /[\\/]$/.test(path)) return;
    let current = true;
    void invoke<WorkspaceReferenceInfo>("workspace_reference_info", { root: directory, path }).then(info => {
      if (current && info.directory) setFolder({ directory, path });
    }, () => { /* Keep the generic icon if the workspace cannot resolve the reference. */ });
    return () => { current = false; };
  }, [checkDirectory, directory, path]);

  const type = /[\\/]$/.test(path) || (folder?.path === path && folder.directory === directory) ? "folder"
    : /\.(?:zip|7z|rar|tar|tgz|gz|bz2|xz)$/i.test(path) ? "archive" : kind;
  const language = type === "file" ? codeFileLanguage(path) : undefined;
  if (language) {
    const src = codeLanguageLogos[`../assets/code-languages/${language}.svg`];
    return src ? <img src={src} alt="" width={15} height={15} draggable={false} aria-hidden="true"
      className="reply-language-icon" data-language={language} />
      : <FileCode size={15} weight="fill" className="reply-language-icon" aria-hidden="true" />;
  }
  const excel = type === "spreadsheet" && /\.xls[xm]?$/i.test(path);
  const Icon = excel ? MicrosoftExcelLogoIcon : icons[type];
  return <Icon size={15} weight={excel ? "regular" : "fill"} className={excel ? "reply-excel-icon" : undefined}
    data-reply-file-kind={type} aria-hidden="true" />;
}
