import type { WorkspaceFileEntry } from "./components/FileExplorerPanel";

export interface FileLocation {
  path: string;
  line?: number;
  column?: number;
}

export function parseFileLocation(input: string): FileLocation {
  const value = input.trim().replace(/^["'`]|["'`]$/g, "");
  const match = /^(.+?):([1-9]\d*)(?::([1-9]\d*))?$/.exec(value);
  if (!match) return { path: value };
  const line = Number(match[2]);
  const column = match[3] ? Number(match[3]) : undefined;
  if (!Number.isSafeInteger(line) || (column && !Number.isSafeInteger(column))) return { path: value };
  return { path: match[1].replace(/["'`]$/, ""), line, column };
}

function storageKey(root: string) {
  const windowsPath = /^[a-z]:[\\/]/i.test(root) || root.startsWith("\\\\");
  const key = windowsPath ? root.replace(/\\/g, "/").toLocaleLowerCase() : root;
  return "crewvela-recent-files:" + key.replace(/\/+$/, "");
}

export function recentProjectFiles(root: string): string[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(storageKey(root)) ?? "[]");
    return Array.isArray(items) ? items.filter((item): item is string => typeof item === "string").slice(0, 20) : [];
  } catch { return []; }
}

export function rememberProjectFile(root: string, path: string) {
  try {
    const items = recentProjectFiles(root).filter(previous => previous !== path);
    localStorage.setItem(storageKey(root), JSON.stringify([path, ...items].slice(0, 20)));
  } catch { /* The file can still be opened when storage is unavailable. */ }
}

export function rankProjectFiles(entries: WorkspaceFileEntry[], query: string, recent: string[]) {
  const needle = query.toLowerCase().replace(/\\/g, "/");
  const score = (entry: WorkspaceFileEntry) => {
    const name = entry.name.toLowerCase();
    return entry.relativePath.toLowerCase() === needle ? 0 : name === needle ? 1 : name.startsWith(needle) ? 2 : 3;
  };
  const recency = (entry: WorkspaceFileEntry) => {
    const index = recent.indexOf(entry.relativePath);
    return index < 0 ? Infinity : index;
  };
  return [...entries].sort((a, b) => score(a) - score(b) || recency(a) - recency(b) || a.relativePath.localeCompare(b.relativePath));
}
