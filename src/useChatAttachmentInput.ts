import { invoke, isTauri } from "@tauri-apps/api/core";
import { useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { roundtableTitle, type RoundtableAttachment } from "./roundtableModel";

const CHUNK_SIZE = 2 * 1024 * 1024;

function transferredFiles(data: DataTransfer): File[] {
  const items = Array.from(data.items).filter(item => item.kind === "file");
  if (!items.length) return Array.from(data.files);
  return items.flatMap(item => {
    if (item.webkitGetAsEntry?.()?.isDirectory) return [];
    const file = item.getAsFile();
    return file ? [file] : [];
  });
}

async function importFile(file: File, isCurrent: () => boolean): Promise<RoundtableAttachment | undefined> {
  const id = await invoke<string>("begin_chat_attachment");
  let finished = false;
  try {
    for (let offset = 0; offset < file.size && isCurrent(); offset += CHUNK_SIZE) {
      const chunk = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer();
      if (!isCurrent()) return;
      await invoke("append_chat_attachment", chunk, { headers: {
        "x-crewvela-attachment": id,
        "x-crewvela-offset": String(offset),
      } });
    }
    if (!isCurrent()) return;
    const path = await invoke<string>("finish_chat_attachment", { id, name: file.name, size: file.size });
    finished = true;
    return { path, name: file.name || roundtableTitle(path), preview: true };
  } finally {
    if (!finished) await invoke("discard_chat_attachment", { id }).catch(() => {});
  }
}

type Owner = { pending: number };
type Feedback = { owner: Owner; pending: number; error?: string };

export function useChatAttachmentInput(
  conversationKey: string,
  enabled: boolean,
  onAdd: (attachments: RoundtableAttachment[]) => void,
) {
  const owner = useMemo<Owner>(() => ({ pending: 0 }), [conversationKey, enabled]);
  const current = useRef<Owner>();
  const onAddRef = useRef(onAdd);
  onAddRef.current = onAdd;
  const [highlighted, setHighlighted] = useState<Owner>();
  const [feedback, setFeedback] = useState<Feedback>();
  const pasteSequence = useRef(0);
  useLayoutEffect(() => {
    current.current = owner;
    return () => { current.current = undefined; };
  }, [owner]);

  async function receive(files: File[], clipboard = false) {
    if (!enabled || current.current !== owner) return;
    const stillCurrent = () => current.current === owner;
    const update = (error?: string) => {
      if (!stillCurrent()) return;
      setFeedback(previous => ({
        owner, pending: owner.pending,
        error: error ?? (previous?.owner === owner ? previous.error : undefined),
      }));
    };
    owner.pending++;
    if (owner.pending === 1) setFeedback({ owner, pending: owner.pending });
    else update();
    try {
      if (!isTauri()) throw new Error("本地附件需要在 CrewVela 桌面端添加");
      if (clipboard) {
        const paths = await invoke<string[]>("read_chat_clipboard_attachments", { captureBitmap: files.length === 0 })
          .catch(reason => {
            if (files.length) return [];
            throw reason;
          });
        if (!stillCurrent()) return;
        if (paths.length) {
          onAddRef.current(paths.map(path => ({ path, name: roundtableTitle(path), preview: true })));
          return;
        }
      }
      for (const file of files) {
        if (!stillCurrent()) return;
        try {
          const attachment = await importFile(file, stillCurrent);
          if (attachment && stillCurrent()) onAddRef.current([attachment]);
        } catch (reason) {
          update(`${file.name} · ${String(reason)}`);
        }
      }
    } catch (reason) {
      update(String(reason));
    } finally {
      owner.pending--;
      update();
    }
  }

  function onPaste(event: ClipboardEvent<HTMLFormElement>) {
    if (!enabled || event.defaultPrevented || !(event.target instanceof HTMLTextAreaElement)) return;
    pasteSequence.current++;
    const data = event.clipboardData;
    if (!data) return;
    const files = transferredFiles(data);
    if (!files.length && data.getData("text/plain")) return;
    if (files.length) {
      event.preventDefault();
      void receive(files, event.isTrusted);
    } else if (event.isTrusted) {
      void receive([], true);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (!enabled || event.defaultPrevented || !event.isTrusted || event.repeat || !isTauri()
      || !(event.target instanceof HTMLTextAreaElement)
      || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "v") return;
    const attempt = ++pasteSequence.current;
    // WebView may omit the paste event when its clipboard contains only native file paths.
    window.setTimeout(() => {
      if (pasteSequence.current === attempt && current.current === owner) void receive([], true);
    }, 80);
  }

  function onDragOver(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = enabled ? "copy" : "none";
    if (enabled) setHighlighted(owner);
  }

  function onDragLeave(event: DragEvent<HTMLFormElement>) {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setHighlighted(undefined);
  }

  function onDrop(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    setHighlighted(undefined);
    if (!enabled) return;
    const files = transferredFiles(event.dataTransfer);
    if (files.length) void receive(files);
  }

  return {
    form: {
      onKeyDown, onPaste, onDragOver, onDragLeave, onDrop,
      "data-attachment-drop": highlighted === owner || undefined,
    },
    receive,
    pending: feedback?.owner === owner && feedback.pending > 0,
    error: feedback?.owner === owner ? feedback.error : undefined,
  };
}
