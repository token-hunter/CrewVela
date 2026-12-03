import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Bell, BookmarkSimple, CaretRight, Clock, GearSix, GitBranch, Play, ShieldWarning, Sparkle, Users } from "@phosphor-icons/react";
import {
  BOT_AGENT_NAMES,
  botsClient,
  type BotGroup,
  type BotMemory,
  type BotProfile,
  type BotScope,
  type GithubWatch,
  type GithubWrite,
} from "../botsClient";
import { BotAvatar } from "./BotAvatarVisual";

type RoutineSummary = {
  id?: string;
  name: string;
  enabled: boolean;
  nextRunAt?: number | null;
  lastError?: string | null;
};

type Props = {
  scope: BotScope;
  profile?: BotProfile;
  group?: BotGroup;
  members: BotProfile[];
  recipients: string[];
  suggestionsCount: number;
  refreshKey: number;
  onQuickDispatch: (memberId: string) => void;
  onOpenPanel: (panel: "profile" | "group" | "memory" | "routines" | "github") => void;
  onRunRoutine: (routineId: string) => Promise<void>;
};

function formatShortTime(ts?: number | null) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString([], { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function shortDirectory(path?: string | null) {
  if (!path) return "未设置";
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

export function BotContextGlance({
  scope,
  profile,
  group,
  members,
  recipients,
  suggestionsCount,
  refreshKey,
  onQuickDispatch,
  onOpenPanel,
  onRunRoutine,
}: Props) {
  const [memories, setMemories] = useState<BotMemory[]>([]);
  const [routines, setRoutines] = useState<RoutineSummary[]>([]);
  const [repo, setRepo] = useState("");
  const [watch, setWatch] = useState<GithubWatch | null>(null);
  const [writes, setWrites] = useState<GithubWrite[]>([]);
  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.allSettled([
      botsClient.memories(scope),
      invoke<RoutineSummary[]>("list_bot_routines", { scope }),
      invoke<string | null>("get_bot_github", { scope }),
      botsClient.githubWatch(scope),
      botsClient.githubWrites(scope),
    ]).then(([memRes, rtRes, repoRes, watchRes, writesRes]) => {
      if (!alive) return;
      if (memRes.status === "fulfilled") setMemories(memRes.value ?? []);
      if (rtRes.status === "fulfilled") setRoutines(rtRes.value ?? []);
      if (repoRes.status === "fulfilled") setRepo(repoRes.value ?? "");
      if (watchRes.status === "fulfilled") setWatch(watchRes.value ?? null);
      if (writesRes.status === "fulfilled") setWrites(writesRes.value ?? []);
    });
    return () => { alive = false; };
  }, [scope.kind, scope.id, refreshKey]);

  const leadName = group ? (members.find(m => m.id === group.lead)?.name ?? "未指定") : "";
  const pendingWrites = writes.filter(item => item.phase === "pending" || item.phase === "unconfirmed").length;
  const watchTags: string[] = [];
  if (watch?.options.pullRequest) watchTags.push("PR 更新");
  if (watch?.options.ciFailure) watchTags.push("CI 失败");
  const detailPanel = group ? "group" : "profile";

  return (
    <aside className="bots-glance" aria-label="当前会话上下文速览">
      <div className="bots-glance-card">
        <div className="bots-glance-head">
          <span className="bots-glance-title"><GearSix size={14} /><span>{group ? "群聊概况" : "Bot 配置"}</span></span>
          <button type="button" className="bots-glance-link" aria-label="编辑当前概况" onClick={() => onOpenPanel(detailPanel)}>编辑</button>
        </div>
        {group ? (
          <>
            <div className="bots-glance-kv"><span>负责人</span><span>{leadName}</span></div>
            <div className="bots-glance-kv"><span>分派模式</span><span>{group.autoAssign ? "按职责自动分派" : "手动指定 / 负责人"}</span></div>
            <div className="bots-glance-kv"><span>工作目录</span><span title={group.directory}>{shortDirectory(group.directory)}</span></div>
          </>
        ) : profile ? (
          <>
            <p className="bots-glance-desc">{profile.instructions}</p>
            <div className="bots-glance-kv"><span>引擎</span><span>{BOT_AGENT_NAMES[profile.agent]}</span></div>
            <div className="bots-glance-kv"><span>模型</span><span>{profile.model || "跟随 Agent"}</span></div>
            <div className="bots-glance-kv"><span>Skills / MCP</span><span>{profile.skills.length} / {profile.mcpServers.length}</span></div>
          </>
        ) : null}
      </div>

      {group && (
        <div className="bots-glance-card">
          <div className="bots-glance-head">
            <span className="bots-glance-title"><Users size={14} /><span>成员阵容（{members.length}）</span></span>
            <button type="button" className="bots-glance-link" aria-label="调整群聊成员" onClick={() => onOpenPanel("group")}>调整</button>
          </div>
          <div className="bots-glance-members">
            {members.map(member => member.id && (
              <button
                type="button"
                key={member.id}
                className="bots-glance-member"
                aria-label={`快捷派发给 ${member.name}`}
                aria-pressed={recipients.includes(member.id)}
                onClick={() => onQuickDispatch(member.id!)}
                title="点击切换 @派发名单"
              >
                <BotAvatar name={member.avatar} size={24} />
                <span className="bots-glance-member-copy">
                  <strong>{member.name}{member.id === group.lead ? " · 负责" : ""}</strong>
                  <small>{BOT_AGENT_NAMES[member.agent]}</small>
                </span>
                {recipients.includes(member.id) && <span className="bot-pill" data-tone="running">@已选</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="bots-glance-card">
        <div className="bots-glance-head">
          <span className="bots-glance-title"><GitBranch size={14} /><span>GitHub 连接器</span></span>
          <button type="button" className="bots-glance-link" aria-label="管理 GitHub 连接器" onClick={() => onOpenPanel("github")}>
            {repo ? "管理" : "绑定"}
          </button>
        </div>
        {repo ? (
          <>
            <div className="bots-glance-repo-row">
              <strong title={repo}>{repo}</strong>
              <span className="bot-pill" data-tone="done">已连接</span>
            </div>
            {watchTags.length > 0 && (
              <div className="bots-glance-meta-pill">
                <Bell size={12} /><span>事件监听：{watchTags.join(" · ")}</span>
              </div>
            )}
            {pendingWrites > 0 && (
              <button
                type="button"
                className="bots-glance-strip warn"
                aria-label={`查看 ${pendingWrites} 项 GitHub 写入待审批`}
                onClick={() => onOpenPanel("github")}
              >
                <span><ShieldWarning size={13} />{pendingWrites} 项写入待审批</span>
                <CaretRight size={13} />
              </button>
            )}
          </>
        ) : (
          <p className="bots-glance-empty">未绑定仓库，绑定后可接入 PR / CI 事件触发与写入审批。</p>
        )}
      </div>

      <div className="bots-glance-card">
        <div className="bots-glance-head">
          <span className="bots-glance-title"><Clock size={14} /><span>定时任务（{routines.length}）</span></span>
          <button type="button" className="bots-glance-link" aria-label="管理全部定时任务" onClick={() => onOpenPanel("routines")}>全部</button>
        </div>
        {routines.length > 0 ? (
          <div className="bots-glance-list">
            {routines.slice(0, 2).map(rt => (
              <div className="bots-glance-rt-row" key={rt.id ?? rt.name}>
                <div className="bots-glance-rt-copy">
                  <strong title={rt.name}>{rt.name}</strong>
                  <small>{rt.enabled ? `下次 ${formatShortTime(rt.nextRunAt)}` : "已暂停"}</small>
                </div>
                {rt.id && (
                  <button
                    type="button"
                    className="bots-glance-run-btn"
                    aria-label={`快捷试跑 ${rt.name}`}
                    disabled={runningRoutineId === rt.id}
                    onClick={() => {
                      setRunningRoutineId(rt.id!);
                      void onRunRoutine(rt.id!).finally(() => setRunningRoutineId(null));
                    }}
                  >
                    <Play size={11} />
                    <span aria-hidden="true">试跑</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="bots-glance-empty">暂无定时任务。</p>
        )}
      </div>

      <div className="bots-glance-card">
        <div className="bots-glance-head">
          <span className="bots-glance-title"><BookmarkSimple size={14} /><span>{group ? "群共享记忆" : "Bot 私有记忆"}（{memories.length}）</span></span>
          <button type="button" className="bots-glance-link" aria-label="管理会话记忆" onClick={() => onOpenPanel("memory")}>管理</button>
        </div>
        {suggestionsCount > 0 && (
          <button
            type="button"
            className="bots-glance-strip suggest"
            aria-label={`查看 ${suggestionsCount} 条重复任务建议`}
            onClick={() => onOpenPanel("memory")}
          >
            <span><Sparkle size={13} />{suggestionsCount} 条重复任务建议</span>
            <CaretRight size={13} />
          </button>
        )}
        {memories.length > 0 ? (
          <div className="bots-glance-mems">
            {memories.slice(0, 2).map(memory => (
              <div className="bots-glance-mem-item" key={memory.id ?? memory.title}>
                <strong>{memory.title}</strong>
                <p>{memory.body}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="bots-glance-empty">尚未沉淀记忆条目。</p>
        )}
      </div>
    </aside>
  );
}
