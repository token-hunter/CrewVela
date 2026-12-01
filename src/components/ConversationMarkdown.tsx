import { Children, isValidElement, useState, type ReactNode } from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Element, Root, RootContent } from "hast";
import { openUrl } from "@tauri-apps/plugin-opener";
import { mentionTextSegments } from "../multiAgentMention";
import { ConversationMessageCopy } from "./ConversationMessageCopy";
import { ConversationArtifactLink, conversationArtifactPath, type OpenConversationArtifact } from "./ConversationArtifactLink";

function artifactLabel(node: RootContent): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return "";
  if (node.tagName === "img") return String(node.properties.alt ?? "");
  return node.children.map(artifactLabel).join("");
}

function localArtifactPath(node: RootContent) {
  if (node.type !== "element") return;
  const url = node.tagName === "a" ? node.properties.href : node.tagName === "img" ? node.properties.src : undefined;
  return typeof url === "string" ? conversationArtifactPath(url) : undefined;
}

function keepArtifactLinks() {
  return (tree: Root) => {
    const links: Element[] = [];
    const paths = new Set<string>();
    function visit(node: RootContent) {
      if (node.type !== "element") return;
      const path = localArtifactPath(node);
      if (path) {
        if (!paths.has(path)) links.push(node);
        paths.add(path);
      } else node.children.forEach(visit);
    }
    tree.children.forEach(visit);
    tree.children = links;
  };
}

export function ConversationDeliveryArtifacts({ body, root, onOpen }: {
  body?: string;
  root: string;
  onOpen?: (root: string, path: string, download: boolean) => Promise<void>;
}) {
  return body && onOpen
    ? <ConversationMarkdown body={body} artifactsOnly onOpenArtifact={(path, download) => onOpen(root, path, download)} />
    : null;
}

/** Parse Markdown as React nodes; never execute model HTML or auto-load remote images. */
export function ConversationMarkdown({ body, mentionTokens, onOpenArtifact, artifactsOnly }: {
  body: string;
  mentionTokens?: readonly string[];
  onOpenArtifact?: OpenConversationArtifact;
  artifactsOnly?: boolean;
}) {
  const [error, setError] = useState("");
  const external = (href?: string) => !!href && /^(https?:\/\/|mailto:)/i.test(href);
  const open = (href: string) => { setError(""); void openUrl(href).catch(reason => setError(`打开链接失败：${String(reason)}`)); };
  const artifact = (url: string | undefined, children: ReactNode) => {
    const path = onOpenArtifact && conversationArtifactPath(url);
    return path && onOpenArtifact ? <ConversationArtifactLink path={path} onOpen={onOpenArtifact}>{children}</ConversationArtifactLink> : null;
  };
  return <div className={artifactsOnly ? "conversation-artifacts" : "conversation-message-body conversation-markdown"}>
    <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={artifactsOnly ? [keepArtifactLinks] : undefined}
      urlTransform={url => onOpenArtifact && conversationArtifactPath(url) ? url : defaultUrlTransform(url)}
      skipHtml components={{
      p: ({ children, node }) => {
        const nodes = node?.children.filter(child => child.type !== "text" || child.value.trim());
        const onlyArtifacts = onOpenArtifact && nodes?.length && nodes.every(child => !!localArtifactPath(child));
        return <p className={onlyArtifacts ? "conversation-artifact-paragraph" : undefined}>
          {mentionTokens?.length ? Children.map(children, child => typeof child === "string"
            ? mentionTextSegments(child, mentionTokens).map((part, index) => part.mention ? <span key={index} className="conversation-message-mention">{part.text}</span> : part.text)
            : child) : children}
        </p>;
      },
      a: ({ href, children, node }) => {
        if (external(href)) return <a href={href} rel="noreferrer" onClick={event => { event.preventDefault(); open(href!); }}>{children}</a>;
        return artifact(href, node && artifactLabel(node)) ?? <span>{children}</span>;
      },
      img: ({ src, alt }) => external(src) ? <a href={src} rel="noreferrer" onClick={event => { event.preventDefault(); open(src!); }}>查看图片{alt ? `：${alt}` : ""}</a> : artifact(src, alt) ?? <span>{alt}</span>,
      table: ({ children }) => <div className="conversation-markdown-table"><table>{children}</table></div>,
      pre: ({ children }) => {
        const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : null;
        if (!code || typeof code.children !== "string") return <pre>{children}</pre>;
        return <div className="conversation-code-block">
          <div className="conversation-code-heading"><span>{code.className?.replace(/^language-/u, "") || "Text"}</span>
            <ConversationMessageCopy body={code.children.replace(/\n$/u, "")} label="复制代码" /></div>
          <pre>{children}</pre>
        </div>;
      },
    }}>{body}</Markdown>
    {error && <p className="conversation-link-error" role="alert">{error}</p>}
  </div>;
}
