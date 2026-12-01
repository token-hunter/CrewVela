import { useState } from "react";
import { createRoot } from "react-dom/client";
import { FileExplorerPanel } from "../../src/components/FileExplorerPanel";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark";
const entry = (name: string, relativePath = name) => ({
  name, relativePath, directory: false, size: 12, modifiedAt: 0, extension: name.split(".").pop(),
});
const files = new Map<string, string>([["A/a.txt", "A original"], ["A/b.txt", "B original"], ["B/a.txt", "Other workspace"]]);
if (params.has("markdown")) {
  files.set("A/docs/交付说明.md", [
    "# 交付说明", "", "本轮包含 **四个测试产物**，保存在 `artifact-demo/` 目录。", "",
    "[查看详细说明](#详细说明) · [打开操作指南](./操作指南.markdown#使用方法) · [项目主页](https://example.test/project)", "",
    "## 产物清单", "", "| 类型 | 文件 |", "| --- | --- |", "| 表格 | `筛选清单.csv` |", "| 视频 | `操作演示.mp4` |", "",
    "- 核对文件路径", "  - 可在 CrewVela 内打开", "",
    "> 这些文件用于验证交付流程。", "",
    "![本地截图](../media/overview%20one.png) ![远程徽章](https://example.test/badge.png)", "",
    "```sh", "node --test tests/artifact-demo.test.cjs", "```", "",
    "[越界文件](../../outside.md) [脚本链接](javascript:alert(1)) [打开不存在的文件](./missing.md)", "",
    "![越界图片](../../outside.png)", "", "<img src='https://example.test/raw.png' alt='原始 HTML 图片'>", "",
    ...Array.from({ length: 10 }, () => "这段文字用于验证章节链接和窄窗口中的滚动。\n"),
    "## 详细说明", "", "交付文件已经核对。",
  ].join("\n"));
  files.set("A/docs/操作指南.markdown", [
    "# 操作指南", "", ...Array.from({ length: 28 }, () => "从工作台选择文件，即可在同一面板看到预览。\n"), "## 使用方法", "", "已打开链接的目标章节。",
  ].join("\n"));
}
const held = new Set<string>();
const pending: Array<{ command: string; args: any; resolve: (value: any) => void; reject: (reason: string) => void }> = [];
const calls: Array<{ command: string; args: any }> = [];
const result = (command: string, args: any) => {
  if (command === "workspace_list_directory") {
    if (args.root === "A" && params.has("markdown")) {
      if (args.relativePath === "docs") return [entry("交付说明.md", "docs/交付说明.md"), entry("操作指南.markdown", "docs/操作指南.markdown")];
      return [{ ...entry("docs"), directory: true }];
    }
    return args.relativePath ? [entry("nested.txt")] : args.root === "A" ? [entry("a.txt"), entry("b.txt"), { ...entry("folder"), directory: true }] : [entry("a.txt"), entry("other.txt")];
  }
  if (command === "workspace_search_files") return [entry(`${args.query}.txt`)];
  if (command === "workspace_read_text") return files.get(`${args.root}/${args.relativePath}`) ?? args.relativePath;
  if (command === "workspace_resolve_terminal_file" && params.has("markdown")) {
    if (files.has(`${args.root}/${args.path}`)) return entry(args.path.split("/").pop(), args.path);
    throw new Error(`文件不存在: ${args.path}`);
  }
  if (command === "workspace_media_path" && args.root === "A" && args.relativePath === "media/overview one.png") return "/src/assets/agent-codex.png";
  if (command === "workspace_write_text") {
    const key = `${args.root}/${args.relativePath}`;
    if ((files.get(key) ?? args.relativePath) !== args.expectedContents) {
      throw new Error("文件已被其他程序修改，未覆盖磁盘内容；请保留草稿并重新打开文件后合并修改。");
    }
    files.set(key, args.contents);
    return args.contents.length;
  }
  return null;
};
(window as any).__TAURI_INTERNALS__ = {
  invoke: (command: string, args: any) => {
    calls.push({ command, args });
    if (held.has(`${args.root}:${command}`)) return new Promise((resolve, reject) => pending.push({ command, args, resolve, reject }));
    return Promise.resolve(result(command, args));
  },
  convertFileSrc: (path: string) => path,
};
(window as any).fileExplorerMock = {
  held, calls, files, pending,
  release(command: string, workspace: string, failure?: string) {
    const index = pending.findIndex(item => item.command === command && item.args.root === workspace);
    if (index < 0) throw new Error("No pending mock request");
    const [item] = pending.splice(index, 1);
    if (failure) item.reject(failure);
    else {
      try { item.resolve(result(command, item.args)); }
      catch (error) { item.reject(String(error)); }
    }
  },
};
function Fixture() {
  const [root, setRoot] = useState("A");
  return <><nav className="fixture-controls"><button onClick={() => setRoot("A")}>工作区 A</button><button onClick={() => setRoot("B")}>工作区 B</button><strong>当前 {root}</strong></nav><FileExplorerPanel root={root} active /></>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
