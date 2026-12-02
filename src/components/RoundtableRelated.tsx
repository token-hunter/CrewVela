import { ChatCircleText, ArrowSquareOut, ArrowLeft, X } from "@phosphor-icons/react";
import { useEffect, useState, type ComponentProps } from "react";
import type { RoundtableClient, RoundtableNativeChild, RoundtableNativeChildRef, RoundtableThread } from "../roundtableModel";
import { relatedOpenInMain } from "../roundtableRelated";
import { useRoundtableText, type RoundtableTextKey } from "../roundtableText";
import { MarkdownBody } from "./MarkdownBody";

export function RelatedOpenButton({ open, children, ...props }: Omit<ComponentProps<"button">, "onClick" | "onAuxClick"> & {
  open: (main: boolean) => void;
}) {
  return <button type="button" {...props} onClick={event => open(relatedOpenInMain(event))}
    onAuxClick={event => {
      if (event.button !== 1) return;
      event.preventDefault();
      open(true);
    }}>{children}</button>;
}

export const nativeChildStatus: Record<RoundtableNativeChild["status"], RoundtableTextKey> = {
  running: "执行中", completed: "已完成", failed: "执行失败", stopped: "已停止", unconfirmed: "结果未确认",
};

export function RoundtableNativeChildPanel({ reference, client, active, main, onMove, onSource, onClose }: {
  reference: RoundtableNativeChildRef;
  client: RoundtableClient;
  active: boolean;
  main?: boolean;
  onMove: () => void;
  onSource: (thread: RoundtableThread) => void;
  onClose?: () => void;
}) {
  const t = useRoundtableText();
  const [state, setState] = useState<{ thread?: RoundtableThread; child?: RoundtableNativeChild; error?: boolean }>();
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
        const child = round?.steps.find(item => item.id === stepId)?.progress?.children?.find(item => item.id === childId);
        setState({ thread, child, error: !child });
        if (round?.status === "queued" || round?.status === "running") timer = window.setTimeout(load, 800);
      } catch {
        if (live) setState({ error: true });
      }
    }
    void load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [client, active, threadId, roundId, stepId, childId]);
  const child = state?.child;
  return <section className="roundtable roundtable-native-child" aria-label={t("子智能体")}>
    <header className="roundtable-related-bar">
      <ChatCircleText size={16} /><strong>{child?.title || t("子智能体")}</strong>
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
