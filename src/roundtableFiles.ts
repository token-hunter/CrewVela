import { knownFilePreviewKind } from "./fileTypes";
import { parseFileLocation } from "./projectQuickOpen";

const sourceOrText = /^(?:txt|log|csv|tsv|jsonc?|ya?ml|toml|ini|sql|m?[jt]sx?|cjs|css|scss|rs|py|rb|go|java|kt|swift|c|cpp|h|hpp|cs|sh|ps1|bat|cmd|xml|vue|svelte)$/i;

export function roundtableFileReference(value: string) {
  let target = value.trim();
  if (/^file:\/\//i.test(target)) {
    try {
      const url = new URL(target);
      if (url.host && url.host.toLowerCase() !== "localhost") return null;
      target = url.pathname.replace(/^\/(?=[a-z]:\/)/i, "") + url.hash;
    } catch { return null; }
  } else if (/^(?:\/\/|[a-z][a-z\d+.-]*:)/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) {
    // Relative file:line references can look like URL schemes; retain a numeric suffix.
    if (!/^[-\w.]+:[1-9]\d*(?::[1-9]\d*)?$/.test(target)) return null;
  }
  try { target = decodeURIComponent(target); } catch { /* Literal percent in a path. */ }
  if (!target || target.length > 4096 || /[\u0000-\u001f<>|?*]/.test(target)) return null;
  const lineAnchor = /#L([1-9]\d*)(?:-L[1-9]\d*)?$/i.exec(target);
  if (lineAnchor) target = target.slice(0, lineAnchor.index) + `:${lineAnchor[1]}`;
  const location = parseFileLocation(target);
  const extension = /\.([a-z0-9]+)$/i.exec(location.path)?.[1] ?? "";
  const kind = knownFilePreviewKind(extension);
  if (!location.line && !kind && !sourceOrText.test(extension)) return null;
  if (!extension || location.path.split(/[\\/]/).includes("..") || (location.path.includes(":") && !/^[a-z]:[\\/]/i.test(location.path))) return null;
  return { ...location, kind };
}
