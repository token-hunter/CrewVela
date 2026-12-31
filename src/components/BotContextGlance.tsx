import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { BookmarkSimple, Clock, GitBranch, Play, ShieldWarning, Sparkle } from "@phosphor-icons/react";
import {
  BOT_AGENT_NAMES, botsClient, type BotGroup, type BotManagementTab, type BotMemory,
  type BotProfile, type BotScope, type GithubWatch, type GithubWrite,
} from "../botsClient";

type RoutineSummary = {
  id?: string;
  name: string;
  enabled: boolean;
  feishuBinding?: string;
  nextRunAt?: number | null;
  lastError?: string | null;
};

type Props = {
  scope: BotScope;
  profile?: BotProfile;
  group?: BotGroup;
  members: BotProfile[];
  suggestionsCount: number;
  refreshKey: number;
  onManage: (tab: BotManagementTab) => void;
  onMemorySuggestions: () => void;
  onGithubApprovals: () => void;
  onRunRoutine: (routineId: string) => Promise<void>;
};

function formatShortTime(ts?: number | null) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString([], { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function BotContextGlance({
  scope, profile, group, members, suggestionsCount, refreshKey,
  onManage, onMemorySuggestions, onGithubApprovals, onRunRoutine,
}: Props) {
  const [memories, setMemories] = useState<BotMemory[]>([]);
  const [routines, setRoutines] = useState<RoutineSummary[]>([]);
  const [repo, setRepo] = useState("");
  const [watch, setWatch] = useState<GithubWatch | null>(null);
  const [writes, setWrites] = useState<GithubWrite[]>([]);
  const [runningRoutineId, setRunningRoutineId] = useState<string>();

  useEffect(() => {
    let live = true;
    void Promise.allSettled([
      botsClient.memories(scope),
      invoke<RoutineSummary[]>("list_bot_routines", { scope }),
      invoke<string | null>("get_bot_github", { scope }),
      botsClient.githubWatch(scope),
      botsClient.githubWrites(scope),
    ]).then(([memories, routines, repo, watch, writes]) => {
      if (!live) return;
      setMemories(memories.status === "fulfilled" ? memories.value ?? [] : []);
      setRoutines(routines.status === "fulfilled" ? routines.value ?? [] : []);
      setRepo(repo.status === "fulfilled" ? repo.value ?? "" : "");
      setWatch(watch.status === "fulfilled" ? watch.value ?? null : null);
      setWrites(writes.status === "fulfilled" ? writes.value ?? [] : []);
    });
    return () => { live = false; };
  }, [scope, refreshKey]);

  const actionableWrites = writes.filter(item => item.phase === "pending" || item.phase === "unconfirmed").length;
  const directory = group?.directory || profile?.directory;
  const routinePreview = [...routines.filter(routine => routine.lastError), ...routines.filter(routine => !routine.lastError)].slice(0, 2);

  return (
    <aside className="bots-glance" aria-label="当前会话上下文速览">
      <div className="bots-glance-card">
        <div className="bots-glance-head">
          <strong className="bots-glance-title">{group ? "群聊概况" : "Bot 概况"}</strong>
          <button type="button" className="bots-glance-link" onClick={() => onManage("details")}>详情</button>
        </div>
        {group && <>
          <div className="bots-glance-kv"><span>负责人</span><span>{members.find(member => member.id === group.lead)?.name ?? "未指定"}</span></div>
          <div className="bots-glance-kv"><span>成员</span><span title={members.map(member => member.name).join("、")}>{members.map(member => member.name).join("、")}</span></div>
          {group.agentMemory && <div className="bots-glance-kv"><span>AgentMemory</span><span>{group.agentMemory.project}</span></div>}
          <div className="bots-glance-kv"><span>共享工作记忆</span><span>{group.sharedWorkMemory ? "已开启" : "已关闭"}</span></div>
          <div className="bots-glance-kv"><span>分派方式</span><span>{group.autoAssign ? "按职责分派" : "手动指定 / 负责人"}</span></div>
        </>}
        {profile && <div className="bots-glance-kv"><span>运行 Agent</span><span>{BOT_AGENT_NAMES[profile.agent]}</span></div>}
        {directory && <div className="bots-glance-kv"><span>工作目录</span><span title={directory}>{directory.split(/[\\/]/).filter(Boolean).pop() ?? directory}</span></div>}
      </div>

      {(repo || actionableWrites > 0 || watch?.lastError) && <div className="bots-glance-card">
        <div className="bots-glance-head">
          <span className="bots-glance-title"><GitBranch size={14} aria-hidden="true" /> GitHub</span>
          <button type="button" className="bots-glance-link" onClick={() => onManage("github")}>连接器设置</button>
        </div>
        {repo && <p className="bots-glance-desc" title={repo}>{repo}</p>}
        {watch?.lastError && <p className="bot-management-err">{watch.lastError}</p>}
        {actionableWrites > 0 && <button type="button" className="bots-glance-strip warn" onClick={onGithubApprovals}>
          <span><ShieldWarning size={13} aria-hidden="true" /> {actionableWrites} 项写入待处理</span>
        </button>}
      </div>}

      {routinePreview.length > 0 && <div className="bots-glance-card">
        <div className="bots-glance-head">
          <span className="bots-glance-title"><Clock size={14} aria-hidden="true" /> 定时任务</span>
          <button type="button" className="bots-glance-link" onClick={() => onManage("routines")}>管理任务</button>
        </div>
        <div className="bots-glance-list">{routinePreview.map(routine => <div className="bots-glance-rt-row" key={routine.id ?? routine.name}>
          <div className="bots-glance-rt-copy">
            <strong title={routine.name}>{routine.name}</strong>
            <small>{routine.enabled ? `下次 ${formatShortTime(routine.nextRunAt)}` : "已暂停"}</small>
            {routine.lastError && <p className="bot-management-err">{routine.lastError}</p>}
          </div>
          {routine.id && !routine.feishuBinding && <button type="button" className="bots-glance-run-btn" disabled={Boolean(runningRoutineId)}
            aria-label={`快捷试跑 ${routine.name}`} onClick={() => {
              setRunningRoutineId(routine.id!);
              void onRunRoutine(routine.id!).finally(() => setRunningRoutineId(undefined));
            }}><Play size={11} aria-hidden="true" /> 试跑</button>}
        </div>)}</div>
      </div>}

      {(memories.length > 0 || suggestionsCount > 0) && <div className="bots-glance-card">
        <div className="bots-glance-head">
          <span className="bots-glance-title"><BookmarkSimple size={14} aria-hidden="true" /> {group ? "群共享记忆" : "Bot 私有记忆"}</span>
          <button type="button" className="bots-glance-link" onClick={() => onManage("memory")}>管理记忆</button>
        </div>
        {suggestionsCount > 0 && <button type="button" className="bots-glance-strip suggest" onClick={onMemorySuggestions}>
          <span><Sparkle size={13} aria-hidden="true" /> {suggestionsCount} 条重复任务建议</span>
        </button>}
        {memories.length > 0 && <div className="bots-glance-mems">{memories.slice(0, 2).map(memory => <div className="bots-glance-mem-item" key={memory.id ?? memory.title}>
          <strong>{memory.title}</strong><p>{memory.body}</p>
        </div>)}</div>}
      </div>}
    </aside>
  );
}
