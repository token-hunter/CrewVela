import Markdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

export function MarkdownBody(props: Omit<Options, "remarkPlugins" | "skipHtml">) {
  return <Markdown {...props} remarkPlugins={[remarkGfm]} skipHtml />;
}
