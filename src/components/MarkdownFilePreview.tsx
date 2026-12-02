import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Root, RootContent } from "hast";
import type { Components } from "react-markdown";
import { knownFilePreviewKind } from "../fileTypes";
import { useTranslation } from "../useInterfaceLanguage";
import { MarkdownBody } from "./MarkdownBody";

function workspaceLink(href: string, documentPath: string) {
  try {
    const hash = href.indexOf("#");
    const rawPath = hash < 0 ? href : href.slice(0, hash);
    const rawFragment = hash < 0 ? "" : href.slice(hash + 1);
    const path = decodeURIComponent(rawPath).replace(/\\/g, "/");
    const anchor = rawFragment ? decodeURIComponent(rawFragment) : undefined;
    if (path.startsWith("//") || /[\u0000-\u001f\u007f:?]/u.test(path)) return;
    if (!path) return { path: documentPath, anchor };
    const parts = path.startsWith("/") ? [] : documentPath.split("/").slice(0, -1);
    for (const segment of path.split("/")) {
      if (!segment || segment === ".") continue;
      if (segment === "..") {
        if (!parts.length) return;
        parts.pop();
      } else {
        parts.push(segment);
      }
    }
    if (parts.length) return { path: parts.join("/"), anchor };
  } catch { /* Malformed URL encoding cannot identify a workspace file. */ }
}

function headingText(node: RootContent): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return "";
  if (node.tagName === "img") return String(node.properties.alt ?? "");
  return node.children.map(headingText).join("");
}

function addHeadingAnchors() {
  return (tree: Root) => {
    const used = new Set<string>();
    function visit(node: RootContent) {
      if (node.type !== "element") return;
      if (/^h[1-6]$/.test(node.tagName)) {
        const base = headingText(node).trim().toLowerCase()
          .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "").replace(/\s+/g, "-");
        if (base) {
          let slug = base;
          for (let suffix = 1; used.has(slug); suffix++) slug = `${base}-${suffix}`;
          used.add(slug);
          node.properties.dataMarkdownHeading = slug;
        }
      }
      node.children.forEach(visit);
    }
    tree.children.forEach(visit);
  };
}

export function WorkspaceMarkdownImage({ root, path, alt, title }: { root: string; path: string; alt: string; title?: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let current = true;
    void invoke<string>("workspace_media_path", { root, relativePath: path }).then(value => {
      if (current) setSrc(convertFileSrc(value));
    }).catch(() => { /* Keep the image description visible when the target cannot be read. */ });
    return () => { current = false; };
  }, [root, path]);
  return src ? <img src={src} alt={alt} title={title} loading="lazy" onError={() => setSrc("")} /> : <span>{alt}</span>;
}

export function MarkdownFilePreview({ content, root, path, anchor, onOpen }: {
  content: string;
  root: string;
  path: string;
  anchor?: string;
  onOpen: (path: string, anchor?: string) => Promise<void>;
}) {
  const t = useTranslation();
  const article = useRef<HTMLElement>(null);
  const [error, setError] = useState("");
  const jumpTo = useCallback((fragment: string) => {
    const heading = Array.from(article.current?.querySelectorAll<HTMLElement>("[data-markdown-heading], [id]") ?? [])
      .find(item => item.dataset.markdownHeading === fragment || item.id === fragment);
    heading?.scrollIntoView({ block: "start" });
  }, []);
  useEffect(() => { if (anchor) jumpTo(anchor); }, [anchor, content, jumpTo]);
  const components = useMemo<Components>(() => ({
    a: ({ href, children, title }) => {
      if (!href) return <span>{children}</span>;
      const external = /^(https?:\/\/|mailto:)/i.test(href);
      const target = !external ? workspaceLink(href, path) : undefined;
      if (!external && !target) return <span>{children}</span>;
      return <a href={href} title={title} rel="noreferrer" onAuxClick={event => event.preventDefault()} onClick={event => {
        event.preventDefault();
        setError("");
        if (target?.path === path && target.anchor) {
          jumpTo(target.anchor);
        } else {
          const opened = target ? onOpen(target.path, target.anchor) : openUrl(href);
          void opened.catch(reason => setError(String(reason)));
        }
      }}>{children}</a>;
    },
    img: ({ src, alt = "", title }) => {
      if (src && /^https?:\/\//i.test(src)) return <img src={src} alt={alt} title={title} loading="lazy" referrerPolicy="no-referrer" />;
      const target = src && workspaceLink(src, path);
      if (!target || knownFilePreviewKind(target.path.split(".").pop() ?? "") !== "image") return <span>{alt}</span>;
      return <WorkspaceMarkdownImage key={JSON.stringify([root, target.path])} root={root} path={target.path} alt={alt} title={title} />;
    },
    table: ({ children }) => <div className="file-preview-markdown-table"><table>{children}</table></div>,
  }), [root, path, jumpTo, onOpen]);

  return <article className="file-preview-markdown" ref={article}>
    <div className="file-preview-markdown-content">
      <MarkdownBody rehypePlugins={[addHeadingAnchors]} components={components}>{content}</MarkdownBody>
      {error && <p className="file-preview-markdown-error" role="alert">{t("打开链接失败")} · {error}</p>}
    </div>
  </article>;
}
