import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { defaultBotPreferences, type BotConversationSettings, type BotDraft, type BotGroupMessageInput, type BotPlan, type BotPlanInput, type BotPreferences, type BotPullReview, type BotReply, type BotWorkspaceData } from "./bots";
import { deliverDesktopNotice } from "./notificationCenter";
import { loadNotificationSettings } from "./notificationSettings";
import type { HarnessSessionSnapshot } from "./types";

interface NativeBotEvent {
  sessionId: string;
  kind: string;
  sequence: number;
  data: { status?: string; message?: string; requestId?: string; turnId?: string; cancelled?: boolean };
  snapshot?: HarnessSessionSnapshot;
}

interface BotPrCheckState {
  open?: boolean;
  url?: string;
  busy?: boolean;
  error?: string;
  report?: BotPullReview;
  botId?: string;
  requestedAt?: number;
  request?: string;
}

const empty: BotWorkspaceData = { revision: 0, bots: [], groups: [], preferences: defaultBotPreferences };

export function useBotsWorkspace(preview: boolean) {
  const [workspace, setWorkspace] = useState<BotWorkspaceData>(empty);
  const [snapshots, setSnapshots] = useState<Record<string, HarnessSessionSnapshot>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [activities, setActivities] = useState<Record<string, string>>({});
  const [plans, setPlans] = useState<BotPlan[]>([]);
  const planRequest = useRef(0);
  const [loadError, setLoadError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const current = useRef(empty);
  const [prChecks, setPrChecks] = useState<Record<string, BotPrCheckState>>({});
  const pendingPrChecks = useRef(new Set<string>());

  const applyWorkspace = useCallback((next: BotWorkspaceData) => {
    if (next.revision >= current.current.revision) {
      current.current = next;
      setWorkspace(next);
    }
    setLoaded(true);
  }, []);

  const applySnapshot = useCallback((snapshot: HarnessSessionSnapshot) => {
    setSnapshots(previous => previous[snapshot.sessionId]?.sequence > snapshot.sequence
      ? previous : { ...previous, [snapshot.sessionId]: snapshot });
  }, []);

  const reload = useCallback(async () => {
    try {
      if (preview) { applyWorkspace(current.current); return; }
      applyWorkspace(await invoke<BotWorkspaceData>("bots_workspace"));
      for (const snapshot of await invoke<HarnessSessionSnapshot[]>("bots_chat_snapshots")) applySnapshot(snapshot);
      setLoadError("");
    } catch (e) {
      setLoadError(String(e));
    }
  }, [applySnapshot, applyWorkspace, preview]);

  const refreshPlans = useCallback(async () => {
    if (preview) return;
    const request = ++planRequest.current;
    const value = await invoke<BotPlan[]>("bots_plans");
    if (!Array.isArray(value)) throw new Error("无法读取 Bot 运行计划");
    if (request === planRequest.current) setPlans(value);
  }, [preview]);

  useEffect(() => {
    if (preview) return;
    const lastSequence = new Map<string, number>();
    const onEvent = ({ payload: event }: { payload: NativeBotEvent }) => {
      const { bots, groups, preferences } = current.current;
      const group = groups.find(item => [...item.members, ...(item.formerMembers ?? [])].some(member => member.sessionId === event.sessionId));
      const botId = group && [...group.members, ...(group.formerMembers ?? [])].find(member => member.sessionId === event.sessionId)?.botId || event.sessionId;
      const bot = bots.find(item => item.id === botId);
      if (!bot || event.sequence <= (lastSequence.get(event.sessionId) ?? 0)) return;
      lastSequence.set(event.sessionId, event.sequence);
      if (event.snapshot) applySnapshot(event.snapshot);
      setActivities(previous => ({ ...previous, [event.sessionId]:
        event.kind === "turn_end" ? event.data.status ?? (event.data.cancelled ? "stopped" : "")
          : event.kind === "state" && event.data.status === "stopped" ? "stopped"
            : ["assistant_delta", "assistant_stream", "user_message"].includes(event.kind) ? event.kind : previous[event.sessionId] ?? "" }));
      if (event.kind === "error" || event.kind === "user_message") {
        setErrors(previous => ({
          ...previous, [event.sessionId]: event.kind === "error" ? event.data.message ?? "Bot 执行失败" : "",
        }));
      }
      const notifications = loadNotificationSettings();
      if (!notifications.enabled || (notifications.suppressWhenFocused && document.hasFocus())) return;
      const mode = (group ? group.notifications : bot.notifications) ?? "inherit";
      if (mode === "muted") return;
      const keyChanges = mode === "all" || mode === "important";
      const lastMessage = event.snapshot?.history.slice(-1)[0];
      const status = event.kind === "permission_request" && (keyChanges || preferences.waiting) ? "Bot 需要确认"
        : event.kind === "error" && (keyChanges || preferences.failed) ? "Bot 执行失败"
        : event.kind === "turn_end" && event.data.status === "completed" && (mode === "all" || (mode === "inherit" && preferences.completed)) ? "Bot 运行完成" : null;
      if (status) void deliverDesktopNotice({
        id: `bot:${event.sessionId}:${event.data.turnId ?? lastMessage?.id ?? Date.now()}:${event.kind}:${event.data.requestId ?? ""}`,
        title: status, body: group ? `${bot.name} · ${group.name}` : bot.name, category: "task",
      });
    };
    let disposed = false;
    const listeners = ["codex-chat-update", "claude-chat-update", "antigravity-bot-update"].map(name =>
      listen<NativeBotEvent>(name, event => { if (!disposed) onEvent(event); }).catch(() => undefined));
    const groupChanges = listen<number>("bots-group-deliveries-changed", ({ payload: revision }) => {
      if (disposed || revision <= current.current.revision) return;
      void invoke<BotWorkspaceData>("bots_workspace").then(next => { if (!disposed) applyWorkspace(next); })
        .catch(error => { if (!disposed) setLoadError(String(error)); });
    }).catch(() => undefined);
    void invoke<BotWorkspaceData>("bots_workspace").then(next => { if (!disposed) applyWorkspace(next); })
      .catch(error => { if (!disposed && current.current === empty) setLoadError(String(error)); });
    return () => {
      disposed = true;
      for (const listener of listeners) void listener.then(unlisten => unlisten?.());
      void groupChanges.then(unlisten => unlisten?.());
    };
  }, [applySnapshot, applyWorkspace, preview]);

  async function mutate(command: string, args: Record<string, unknown>) {
    const next = await invoke<BotWorkspaceData>(command, args);
    applyWorkspace(next);
    return next;
  }

  function updatePrCheck(botId: string, patch: BotPrCheckState) {
    setPrChecks(previous => ({ ...previous, [botId]: { ...previous[botId], ...patch } }));
  }

  async function checkPr(botId: string, url: string, english: boolean, groupId?: string, request?: string) {
    const key = groupId ?? botId;
    if (pendingPrChecks.current.has(key)) return false;
    pendingPrChecks.current.add(key);
    updatePrCheck(key, { busy: true, error: undefined, report: undefined, botId, request: request ?? url, requestedAt: Date.now() });
    try {
      const report = await invoke<BotPullReview>("bots_check_pr", { botId, url, english,
        ...(groupId ? { groupId } : {}), ...(request ? { request } : {}) });
      if (groupId) applyWorkspace(await invoke<BotWorkspaceData>("bots_workspace"));
      updatePrCheck(key, { report });
      return true;
    } catch (error) {
      updatePrCheck(key, { error: error instanceof Error ? error.message : String(error) });
      return false;
    } finally {
      pendingPrChecks.current.delete(key);
      updatePrCheck(key, { busy: false });
    }
  }

  return {
    workspace, snapshots, errors, activities, loaded, loadError, reload, plans, refreshPlans,
    prChecks, updatePrCheck, checkPr,
    createBot: async (input: BotDraft) => (await mutate("bots_create", { input })).bots.slice(-1)[0],
    createGroup: async (input: { name: string; botIds: string[] }) => (await mutate("bots_create_group", { input })).groups.slice(-1)[0],
    updateConversation: async (input: BotConversationSettings) => { await mutate("bots_update_conversation", { input }); },
    savePlan: async (input: BotPlanInput) => { await invoke("bots_save_plan", { input }); await refreshPlans(); },
    togglePlan: async (id: string, enabled: boolean) => { await invoke("set_automation_enabled", { id, enabled }); await refreshPlans(); },
    runPlan: async (id: string, requestId: string) => { await invoke("run_automation_now", { id, requestId }); await refreshPlans(); },
    acknowledgePlanRun: async (id: string, runId: string) => {
      await invoke("acknowledge_automation_run", { id, runId, confirmed: true });
      await refreshPlans();
    },
    savePreferences: async (preferences: BotPreferences) => { await mutate("bots_save_preferences", { preferences }); },
    sendGroup: async (input: BotGroupMessageInput) => { await mutate("bots_send_group", { input }); },
    retryGroupDelivery: async (messageId: string, turnId: string, confirmedUnknown = false) => {
      await mutate("bots_retry_group_delivery", { messageId, turnId, confirmedUnknown });
    },
    reconcileGroupDelivery: (messageId: string, turnId: string) => mutate("bots_reconcile_group_delivery", { messageId, turnId }),
    stopGroupRelay: async (rootMessageId: string) => { await mutate("bots_stop_group_relay", { rootMessageId }); },
    stopGroupDelivery: async (messageId: string, turnId: string) => { await mutate("bots_stop_group_delivery", { messageId, turnId }); },
    send: async (input: { botId: string; groupId?: string; message: string; replyTo?: BotReply; attachments?: string[] }) => {
      const snapshot = await invoke<HarnessSessionSnapshot>("bots_send", { input });
      applySnapshot(snapshot);
    },
  };
}

export type BotsWorkspaceController = ReturnType<typeof useBotsWorkspace>;
