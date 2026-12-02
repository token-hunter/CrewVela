import {useState} from "react";
import {createRoot} from "react-dom/client";
import {mockIPC} from "@tauri-apps/api/mocks";
import {MultiTerminal} from "../../src/components/MultiTerminal";
import {TerminalHandoffDialog} from "../../src/components/TerminalHandoffDialog";
import type {Transfer} from "../../src/terminalHandoff";
import type {SessionRecord} from "../../src/types";
import "../../src/styles.css";
const initial={id:"source",ptyId:1,title:"CLI fixture",kind:"terminal",status:"completed",cwd:"G:\\tmp",agentRuntimeKind:"claude_code",providerName:"Claude Code"} as SessionRecord;
const next={...initial,id:"target",ptyId:2,title:"Codex",agentRuntimeKind:"codex"} as SessionRecord;
const rows:Transfer[]=[];
let fail=true;
mockIPC((command,args:any)=>{
  if(command==="get_runtime_preferences")return {disabledRuntimes:[]};
  if(command==="list_sessions")return [initial,next];
  if(command==="terminal_handoff_list")return rows;
  if(command==="terminal_handoff_preview"){
    const row={id:String(rows.length),sourceId:args.sourceId,sourceTitle:args.sourceId,targetId:args.parentId?"source":"target",targetRuntime:args.targetRuntime,phase:"preview",context:args.parentId?"新增进展：测试通过":"工作目录：G:\\tmp\n"+args.note,cwd:initial.cwd,parent:args.parentId,legacy:false};rows.unshift(row);return row;
  }
  if(command==="terminal_handoff_action"){
    const row=rows.find(r=>r.id===args.id)!;
    if(fail&&args.action==="confirm"){fail=false;row.phase="starting";throw new Error("目标启动失败");}
    row.phase=args.action==="restore"?"cancelled":"submitted";return row;
  }
  return null;
});
function App(){
  const [session,setSession]=useState(initial),[open,setOpen]=useState<SessionRecord>();
  return <><MultiTerminal sessions={[session]} selectedSessionId={session.id} theme="dark" preview onClose={()=>{}} onToggleMaximize={()=>{}} onSessionsChange={()=>{}} onHandoff={setOpen}/>
    {open&&<TerminalHandoffDialog session={open} onClose={()=>setOpen(undefined)} onRecords={()=>{}} onTarget={async id=>setSession(id==="source"?initial:next)}/>}</>;
}
createRoot(document.getElementById("root")!).render(<App/>);
