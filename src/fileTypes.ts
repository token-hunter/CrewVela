import type { FilePreviewKind } from "./filePreviewSettings";

export function isDelimitedSpreadsheet(extension: string): boolean {
  return /^(?:csv|tsv)$/i.test(extension);
}

const PREVIEW_EXTENSIONS = {
  image: new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"]),
  video: new Set(["mp4", "webm", "mov", "m4v", "ogv"]),
  audio: new Set(["mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac"]),
  spreadsheet: new Set(["xlsx"]),
  markdown: new Set(["md", "markdown"]),
  html: new Set(["html", "htm"]),
  pdf: new Set(["pdf"]),
  binary: new Set(["doc", "docx", "xls", "xlsm", "ppt", "pptx", "zip", "7z", "rar"]),
};

export type FileDisplayKind = "file" | "image" | "video";

export function knownFilePreviewKind(extension: string): Exclude<FilePreviewKind, "code"> | undefined {
  const normalized = extension.toLowerCase();
  if (PREVIEW_EXTENSIONS.image.has(normalized)) return "image";
  if (PREVIEW_EXTENSIONS.video.has(normalized)) return "video";
  if (PREVIEW_EXTENSIONS.audio.has(normalized)) return "audio";
  if (PREVIEW_EXTENSIONS.spreadsheet.has(normalized) || isDelimitedSpreadsheet(normalized)) return "spreadsheet";
  if (PREVIEW_EXTENSIONS.markdown.has(normalized)) return "markdown";
  if (PREVIEW_EXTENSIONS.html.has(normalized)) return "html";
  if (PREVIEW_EXTENSIONS.pdf.has(normalized)) return "pdf";
  if (PREVIEW_EXTENSIONS.binary.has(normalized)) return "binary";
}

export function fileDisplayKind(kind?: FilePreviewKind): FileDisplayKind {
  return kind === "image" || kind === "video" ? kind : "file";
}
