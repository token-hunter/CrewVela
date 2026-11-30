import type { IBuffer, IBufferRange, Terminal } from "@xterm/xterm";
import { fileDisplayKind, knownFilePreviewKind, type FileDisplayKind } from "../fileTypes";

const MAX_WRAPPED_ROWS = 16;
const BARE_FILE = /^(?:\.[\w.-]+|(?:README|LICENSE|NOTICE|Makefile|Dockerfile|AGENTS|CHANGELOG)|.+\.(?:[cm]?[jt]sx?|rs|py|go|java|kt|cs|cpp|c|h|hpp|sh|ps1|bat|cmd|vue|svelte|css|scss|jsonc?|ya?ml|toml|ini|xml|sql|txt|log|csv))$/iu;

interface FileLink {
  text: string;
  path: string;
  kind: FileDisplayKind;
  range: IBufferRange;
}

function scanFileLinks(buffer: IBuffer, lineNumber: number): { links: FileLink[]; nextLine: number } {
  const row = lineNumber - 1;
  let first = row;
  while (first > 0 && row - first < MAX_WRAPPED_ROWS && buffer.getLine(first)?.isWrapped) first--;
  if (buffer.getLine(first)?.isWrapped) return { links: [], nextLine: lineNumber + 1 };

  let text = "";
  const positions: { x: number; y: number; width: number }[] = [];
  const cell = buffer.getNullCell();
  let last = first;
  for (; last - first < MAX_WRAPPED_ROWS; last++) {
    const line = buffer.getLine(last);
    if (!line) break;
    const next = buffer.getLine(last + 1);
    const wraps = next?.isWrapped === true;
    for (let col = 0; col < line.length; col++) {
      const current = line.getCell(col, cell);
      if (!current?.getWidth()) continue;
      const chars = current.getChars();
      if (!chars && wraps && col === line.length - 1 && next.getCell(0)?.getWidth() === 2) break;
      const value = chars || " ";
      text += value;
      for (let i = 0; i < value.length; i++) positions.push({ x: col + 1, y: last + 1, width: current.getWidth() });
    }
    if (!wraps) break;
  }
  if (row > last || last - first === MAX_WRAPPED_ROWS) return { links: [], nextLine: Math.max(lineNumber + 1, last + 1) };

  const links: FileLink[] = [];
  for (const token of text.matchAll(/`([^`]+)`|"([^"]+)"|'([^']+)'|[^\s`"'<>\[\]{}(),;，。；：、！？]+/gu)) {
    const quoted = token[1] ?? token[2] ?? token[3];
    const label = quoted ?? token[0].replace(/[.!?]+$/u, "");
    const path = label.replace(/:\d+(?::\d+)?$/u, "");
    if (!path || path.includes("://") || /[*<>?|]/u.test(path)) continue;
    const localPart = path.replace(/^[a-z]:[\\/]/iu, "");
    if (localPart.includes(":") || /^[\\/]{2}/u.test(path)) continue;
    const parts = localPart.split(/[\\/]/u);
    const filename = parts[parts.length - 1];
    const dot = filename.lastIndexOf(".");
    const previewKind = dot > 0 ? knownFilePreviewKind(filename.slice(dot + 1)) : undefined;
    if (!previewKind && !BARE_FILE.test(filename) && !(parts.length > 1 && /.+\.[\p{L}\p{N}_-]+$/u.test(filename))) continue;

    const offset = token.index + (quoted === undefined ? 0 : 1);
    const start = positions[offset];
    const end = positions[offset + label.length - 1];
    links.push({
      text: label,
      path,
      kind: fileDisplayKind(previewKind),
      range: { start: { x: start.x, y: start.y }, end: { x: end.x + end.width - 1, y: end.y } },
    });
  }
  return { links, nextLine: last + 2 };
}

export function installTerminalFileLinks(terminal: Terminal, open: (path: string) => void) {
  const element = terminal.element;
  const screen = element?.querySelector(".xterm-screen");
  if (!element || !screen) return;

  let down: { x: number; y: number } | null = null;
  let activatedByProvider = false;
  const activateAt = (event: MouseEvent) => {
    if (event.button !== 0 || !down || terminal.hasSelection()
      || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
    const rect = screen.getBoundingClientRect();
    if (!rect.width || !rect.height || event.clientX < rect.left || event.clientX >= rect.right
      || event.clientY < rect.top || event.clientY >= rect.bottom) return;
    const buffer = terminal.buffer.active;
    const column = Math.floor((event.clientX - rect.left) * terminal.cols / rect.width) + 1;
    const line = buffer.viewportY + Math.floor((event.clientY - rect.top) * terminal.rows / rect.height) + 1;
    const { links } = scanFileLinks(buffer, line);
    const link = links.find(({ range }) => line >= range.start.y && line <= range.end.y
      && (line !== range.start.y || column >= range.start.x)
      && (line !== range.end.y || column <= range.end.x));
    if (link) open(link.path);
  };

  const provider = terminal.registerLinkProvider({
    provideLinks(lineNumber, callback) {
      const { links } = scanFileLinks(terminal.buffer.active, lineNumber);
      callback(links.filter(({ range }) => lineNumber >= range.start.y && lineNumber <= range.end.y)
        .map(({ text, range }) => ({
          text, range,
          activate(event) {
            activatedByProvider = true;
            activateAt(event);
          },
        })));
    },
  });
  const recordDown = (event: MouseEvent) => {
    activatedByProvider = false;
    down = { x: event.clientX, y: event.clientY };
  };
  const handleClick = (event: MouseEvent) => {
    // xterm may cache an empty link-provider reply after a TUI rewrites the same row.
    // Leave xterm's own OSC hyperlink handling in control whenever it has a link.
    if (!activatedByProvider && !element.classList.contains("xterm-cursor-pointer")) activateAt(event);
    down = null;
  };
  element.addEventListener("mousedown", recordDown);
  element.addEventListener("click", handleClick);

  // The read-only overlay works with both xterm renderers and both buffers,
  // without writing ANSI sequences into the terminal or moving its cursor.
  const layer = document.createElement("div");
  layer.className = "terminal-file-highlights";
  layer.setAttribute("aria-hidden", "true");
  screen.append(layer);
  let frame: number | null = null;
  let rendered = "";

  const render = () => {
    frame = null;
    const buffer = terminal.buffer.active;
    const first = buffer.viewportY + 1;
    const last = Math.min(buffer.length, first + terminal.rows - 1);
    const spans: { x: number; y: number; width: number; kind: FileDisplayKind }[] = [];
    for (let line = first; line <= last;) {
      const { links, nextLine } = scanFileLinks(buffer, line);
      for (const { kind, range } of links) {
        for (let row = Math.max(first, range.start.y); row <= Math.min(last, range.end.y); row++) {
          const x = row === range.start.y ? range.start.x : 1;
          const end = row === range.end.y ? range.end.x : terminal.cols;
          spans.push({ x, y: row - first + 1, width: end - x + 1, kind });
        }
      }
      line = nextLine;
    }

    const signature = JSON.stringify([terminal.cols, terminal.rows, spans]);
    if (signature === rendered) return;
    rendered = signature;
    layer.style.gridTemplateColumns = `repeat(${terminal.cols}, minmax(0, 1fr))`;
    layer.style.gridTemplateRows = `repeat(${terminal.rows}, minmax(0, 1fr))`;
    const highlights = spans.map(({ x, y, width, kind }) => {
      const node = document.createElement("span");
      node.className = "terminal-file-highlight";
      node.dataset.fileKind = kind;
      node.style.gridColumn = `${x} / span ${width}`;
      node.style.gridRow = String(y);
      return node;
    });
    layer.replaceChildren(...highlights);
  };

  const schedule = () => {
    if (frame === null) frame = requestAnimationFrame(render);
  };
  const updates = [
    terminal.onWriteParsed(schedule),
    terminal.onScroll(schedule),
    terminal.onResize(schedule),
    terminal.buffer.onBufferChange(schedule),
  ];
  schedule();
  return () => {
    if (frame !== null) cancelAnimationFrame(frame);
    for (const update of updates) update.dispose();
    provider.dispose();
    element.removeEventListener("mousedown", recordDown);
    element.removeEventListener("click", handleClick);
    layer.remove();
  };
}
