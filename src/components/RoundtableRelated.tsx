import { UsersThree, ArrowSquareOut, ArrowLeft, CaretDown, ChatCircleText, X } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import type { RoundtableClient, RoundtableNativeChild, RoundtableNativeChildRef, RoundtableSummary, RoundtableThread } from "../roundtableModel";
import { relatedOpenInMain } from "../roundtableRelated";
import { useRoundtableText, type RoundtableTextKey } from "../roundtableText";
import { MarkdownBody } from "./MarkdownBody";

export function RelatedOpenButton({ open, children, onMouseDown, ...props }: Omit<ComponentProps<"button">, "onClick" | "onAuxClick"> & {
  open: (main: boolean) => void;
}) {
  return <button type="button" {...props} onClick={event => open(relatedOpenInMain(event))}
    onMouseDown={event => {
      // Keep the middle click available to the button inside scrollable chat.
      if (event.button === 1) event.preventDefault();
      onMouseDown?.(event);
    }}
    onAuxClick={event => {
      if (event.button !== 1) return;
      event.preventDefault();
      open(true);
    }}>{children}</button>;
}

export function RelatedChatMenu({ threads, onOpen }: {
  threads: RoundtableSummary[];
  onOpen: (thread: RoundtableSummary, main: boolean) => void;
}) {
  const t = useRoundtableText();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => document.removeEventListener("pointerdown", dismissOutside, true);
  }, [open]);

  function closeAndFocusTrigger() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return <div className="roundtable-related-menu" ref={menu}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDown={event => {
      if (!open || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeAndFocusTrigger();
    }}>
    <button ref={trigger} type="button" className="roundtable-related-toggle" aria-expanded={open} aria-controls={listId}
      onClick={() => setOpen(!open)}>{t("关联会话")}<CaretDown size={12} aria-hidden="true" /></button>
    <div id={listId} className="roundtable-popup roundtable-related-menu-popup" role="group" aria-label={t("关联会话")} hidden={!open}>
      {threads.map(thread => <RelatedOpenButton key={thread.id} title={thread.title} open={main => {
        closeAndFocusTrigger();
        onOpen(thread, main);
      }}><ChatCircleText size={14} aria-hidden="true" /><span>{thread.title}</span></RelatedOpenButton>)}
    </div>
  </div>;
}

export const nativeChildStatus: Record<RoundtableNativeChild["status"], RoundtableTextKey> = {
  running: "执行中", completed: "已完成", failed: "执行失败", stopped: "已停止", unconfirmed: "结果未确认",
};

export function RoundtableNativeChildPanel({ reference, client, active, main, onMove, onSource, onClose, onTitle }: {
  reference: RoundtableNativeChildRef;
  client: RoundtableClient;
  active: boolean;
  main?: boolean;
  onMove: () => void;
  onSource: (thread: RoundtableThread) => void;
  onClose?: () => void;
  onTitle?: (reference: RoundtableNativeChildRef, title: string) => void;
}) {
  const t = useRoundtableText();
  const [state, setState] = useState<{ thread?: RoundtableThread; child?: RoundtableNativeChild; index?: number; error?: boolean }>();
  const { threadId, roundId, stepId, childId } = reference;
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: number | undefined;
    async function load() {
      try {
        const thread = await client.thread(threadId);
        if (!live) return;
        const round = thread.rounds.find(item => item.id === roundId);
        const children = round?.steps.find(item => item.id === stepId)?.progress?.children ?? [];
        const index = children.findIndex(item => item.id === childId);
        const child = children[index];
        setState({ thread, child, index, error: !child });
        if (round?.status === "queued" || round?.status === "running") timer = window.setTimeout(load, 800);
      } catch {
        if (live) setState({ error: true });
      }
    }
    void load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [client, active, threadId, roundId, stepId, childId]);
  const child = state?.child;
  const title = child?.title || (child && state?.index !== undefined ? `${t("子智能体")} ${state.index + 1}` : t("子智能体"));
  useEffect(() => {
    if (child) onTitle?.({ threadId, roundId, stepId, childId }, title);
  }, [child, onTitle, threadId, roundId, stepId, childId, title]);
  return <section className="roundtable roundtable-native-child" aria-label={t("子智能体")}>
    <header className="roundtable-related-bar">
      <UsersThree size={16} aria-hidden="true" /><strong>{title}</strong>
      {child && <span>{t(nativeChildStatus[child.status])}</span>}
      <div>
        {state?.thread && <button type="button" title={t("返回原聊天")} aria-label={t("返回原聊天")}
          onClick={() => onSource(state.thread!)}><ArrowLeft size={16} /></button>}
        <button type="button" title={t(main ? "在右侧打开" : "在主视图打开")} aria-label={t(main ? "在右侧打开" : "在主视图打开")}
          onClick={onMove}><ArrowSquareOut size={16} /></button>
        {onClose && <button type="button" aria-label={t("关闭")} onClick={onClose}><X size={16} /></button>}
      </div>
    </header>
    <div className="roundtable-transcript roundtable-native-transcript">
      {!state ? <p role="status">{t("加载中…")}</p> : state.error ? <p role="status">{t("子智能体记录不可用")}</p>
        : child && <>
          {child.description && <p>{child.description}</p>}
          {child.text && <MarkdownBody>{child.text}</MarkdownBody>}
          {child.summary && child.summary !== child.text && <MarkdownBody>{child.summary}</MarkdownBody>}
          {!child.text && !child.summary && <p role="status">{t("暂无子智能体输出")}</p>}
        </>}
    </div>
  </section>;
}
