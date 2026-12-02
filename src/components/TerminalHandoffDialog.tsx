import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./ui/Modal";
import { CLI_RUNTIMES } from "../runtimeLaunch";
import { RUNTIME_LABELS } from "../runtimeLogos";
import { useRuntimeAvailability } from "../runtimeAvailability";
import type { SessionRecord } from "../types";
import "../styles/terminal-handoff.css";

import type { Transfer } from "../terminalHandoff";
const phases: Record<string,string> = {
  preview: "待确认", starting: "正在准备目标", ready: "等待终端就绪", stopping: "正在停止来源",
  stopped: "来源已停止，交接资料待提交", dispatching: "已开始投递，等待终端提交回执",
  submitted: "已提交到接手终端", returned: "已接回", restoring: "等待恢复来源", cancelled: "已撤销",
};
export const handoffList = () => invoke<Transfer[]>("terminal_handoff_list");
type Props = {session: SessionRecord; onClose: () => void; onRecords: (records: Transfer[]) => void;
  onTarget: (id: string) => Promise<void>};
export function TerminalHandoffDialog({session,onClose,onRecords,onTarget}: Props) {
  const { isRuntimeEnabled } = useRuntimeAvailability();
  const kind = session.agentRuntimeKind ?? "claude_code";
  const choices = CLI_RUNTIMES.filter(k => k !== kind && isRuntimeEnabled(k));
  const [target,setTarget] = useState<string>(choices.includes("codex") ? "codex" : choices[0] ?? "");
  const [note,setNote] = useState("");
  const [record,setRecord] = useState<Transfer>();
  const [related,setRelated] = useState<Transfer[]>([]);
  const [loading,setLoading] = useState(true);
  const [watchReady,setWatchReady] = useState(false);
  const requestInFlight = useRef(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  useEffect(() => {
    let live = true;
    handoffList().then(all => {
      if (!live) return;
      const matches = all.filter(r => r.sourceId === session.id || r.targetId === session.id || (r.legacy && r.cwd===session.cwd));
      setRelated(matches);
      setRecord(matches.find(r => !r.legacy && !["preview","returned","cancelled"].includes(r.phase)));
    }).catch(e => { if(live) setError(String(e)); }).finally(()=>{if(live)setLoading(false);});
    return () => { live = false; };
  },[session.id]);
  useEffect(() => {
    if (record?.phase !== "dispatching") return;
    const timer = window.setInterval(() => { handoffList().then(all => {
      const next = all.find(r => r.id === record.id);
      if(next && next.phase !== "dispatching"){setRecord(next);onRecords(all);}
    }).catch(e => setError(String(e))); },900);
    return () => clearInterval(timer);
  },[record?.id,record?.phase,onRecords]);
  async function perform(action: "preview"|"confirm"|"restore"|"return") {
    if(requestInFlight.current) return;
    requestInFlight.current=true;
    setError(""); setBusy(true);
    try {
      let value: Transfer;
      if(action === "preview" || action === "return"){
        value = await invoke("terminal_handoff_preview",{sourceId: session.id,targetRuntime:action==="return" ? (
          (await invoke<SessionRecord[]>("list_sessions")).find(s => s.id===record?.sourceId)?.agentRuntimeKind ?? "claude_code"
        ) : target || choices[0],parentId:action==="return"?record?.id:null,note});
      } else { value = await invoke("terminal_handoff_action",{id:record!.id,action}); }
      setRecord(value);
      setWatchReady(action==="confirm" && value.phase==="ready");
      onRecords(await handoffList());
      if((value.phase==="ready" && record?.phase!=="ready") || ["dispatching","submitted"].includes(value.phase)) await onTarget(value.targetId);
      if(value.phase==="cancelled") await onTarget(value.sourceId);
    } catch(e) {
      setWatchReady(false); setError(String(e));
      if(record) { const all=await handoffList().catch(()=>null); if(all){setRecord(all.find(r=>r.id===record.id));onRecords(all);} }
    } finally {requestInFlight.current=false;setBusy(false);}
  }
  useEffect(() => {
    if(!watchReady || busy || record?.phase!=="ready") return;
    const timer=window.setTimeout(()=>void perform("confirm"),1200);
    return ()=>clearTimeout(timer);
  },[watchReady,busy,record]);
  const preparing=!record || ["returned","cancelled"].includes(record.phase);
  return <Modal className="editor terminal-handoff" ariaLabel="工作交接" onClose={() => {if(!busy) onClose();}}>
    <h2>工作交接</h2><p>{session.title} · {session.cwd}</p>
    {preparing && session.ptyId !== null && <>
      <label>接手 Agent<select value={target || choices[0] || ""} onChange={e=>setTarget(e.target.value)}>{choices.map(k=><option key={k} value={k}>{RUNTIME_LABELS[k]}</option>)}</select></label>
      <label>交代给接手者（可选）<textarea maxLength={3000} value={note} onChange={e=>setNote(e.target.value)} /></label>
    </>}
    {record && <><strong>{record.legacy ? "旧版交接记录" : phases[record.phase] ?? record.phase}</strong>
      <p>{record.sourceTitle} → {RUNTIME_LABELS[record.targetRuntime as keyof typeof RUNTIME_LABELS] ?? record.targetRuntime}</p>
      <pre>{record.context}</pre></>}
    {record?.phase==="preview" && !record.parent && record.sourceNative===null && <p role="alert">未取得来源 CLI 的原生续聊标识，暂不能停止该终端。请在来源完成一轮后重新预览。</p>}
    {record?.phase==="preview" && <p>确认后先启动接手终端。两个终端就绪后停止来源，并提交上面的资料。</p>}
    {record?.phase==="ready" && <p>可先关闭弹窗，在接手终端完成登录或信任提示，再点 ⇄ 继续。</p>}
    {related.some(r=>r.legacy) && <details><summary>重构前的交接记录</summary>{related.filter(r=>r.legacy).map(r=><details key={r.id}><summary>{r.sourceTitle} → {r.targetRuntime}</summary><pre>{r.context}</pre></details>)}</details>}
    {error && <p role="alert">{error}</p>}
    <footer><button className="btn" disabled={busy} onClick={onClose}>关闭</button>
      {preparing && session.ptyId!==null && <button className="btn primary" disabled={busy||loading||!choices.length} onClick={()=>void perform("preview")}>预览交接内容</button>}
      {record?.phase==="preview" && <button className="btn" disabled={busy} onClick={()=>setRecord(undefined)}>重新选择</button>}
      {record && ["preview","starting","ready","stopping","stopped"].includes(record.phase) && <button className="btn primary" disabled={busy || (record.phase==="preview" && !record.parent && record.sourceNative===null)} onClick={()=>void perform("confirm")}>{record.phase==="preview"?"确认交接":"继续交接"}</button>}
      {record && ["starting","ready","stopping","stopped","restoring","dispatching"].includes(record.phase) && <button className="btn" disabled={busy} onClick={()=>void perform("restore")}>撤销并恢复来源</button>}
      {record?.phase==="submitted" && session.id===record.targetId && <button className="btn" onClick={()=>setRecord(undefined)}>交给其他 Agent</button>}
      {record?.phase==="submitted" && session.id===record.targetId && <button className="btn primary" disabled={busy} onClick={()=>void perform("return")}>预览新增进展并接回原会话</button>}
      {record?.phase==="submitted" && session.id===record.sourceId && <button className="btn primary" onClick={()=>{void onTarget(record.targetId).then(onClose).catch(e=>setError(String(e)));}}>查看接手会话</button>}
    </footer>
  </Modal>;
}
