import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { sameSessionSnapshot, sessionSnapshotRevision } from "../sessionSnapshot";
import type {
  LaunchPreset,
  Project,
  ProviderConfig,
  SessionRecord,
} from "../types";

export interface UseSessionDataOptions {
  uiPreview: boolean;
  setProviders: Dispatch<SetStateAction<ProviderConfig[]>>;
  setKeyStates: Dispatch<SetStateAction<Record<string, boolean>>>;
  setSessions: Dispatch<SetStateAction<SessionRecord[]>>;
  setArchivedSessions: Dispatch<SetStateAction<SessionRecord[]>>;
  setProjects: Dispatch<SetStateAction<Project[]>>;
  setPresets: Dispatch<SetStateAction<LaunchPreset[]>>;
}

export interface UseSessionDataResult {
  sessionsReady: boolean;
  refreshProviders: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  refreshPresets: () => Promise<void>;
}

/** providers/会话/项目/预设的加载与 400ms 轮询快照。由 App.tsx 搬移而来。 */
export function useSessionData({
  uiPreview,
  setProviders,
  setKeyStates,
  setSessions,
  setArchivedSessions,
  setProjects,
  setPresets,
}: UseSessionDataOptions): UseSessionDataResult {
  const [sessionsReady, setSessionsReady] = useState(uiPreview);
  const requests = useRef({ providers: 0, sessions: 0, archivedSessions: 0, projects: 0, presets: 0 });
  useEffect(() => () => {
    for (const key of Object.keys(requests.current) as (keyof typeof requests.current)[]) ++requests.current[key];
  }, []);

  const refreshProviders = useCallback(async () => { setProviders([]); setKeyStates({}); }, [setProviders, setKeyStates]);

  const refreshSessions = useCallback(async () => {
    const request = ++requests.current.sessions;
    const revision = sessionSnapshotRevision();
    const archivedRequest = ++requests.current.archivedSessions;
    try {
      const [active, archived] = await Promise.all([
        invoke<SessionRecord[]>("list_sessions"),
        invoke<SessionRecord[]>("list_archived_sessions"),
      ]);
      if (request === requests.current.sessions && revision === sessionSnapshotRevision()) {
        setSessions(active);
        setSessionsReady(true);
      }
      if (archivedRequest === requests.current.archivedSessions) setArchivedSessions(archived);
    } catch (e) {
      console.error("加载会话失败:", e);
    }
  }, [setArchivedSessions, setSessions]);

  const refreshProjects = useCallback(async () => {
    const request = ++requests.current.projects;
    try {
      const projects = await invoke<Project[]>("list_projects");
      if (request === requests.current.projects) setProjects(projects);
    } catch (e) {
      console.error("加载项目失败:", e);
    }
  }, [setProjects]);

  const refreshPresets = useCallback(async () => {
    const request = ++requests.current.presets;
    try {
      const presets = await invoke<LaunchPreset[]>("list_launch_presets");
      if (request === requests.current.presets) setPresets(presets);
    } catch (e) {
      console.error("加载预设失败:", e);
    }
  }, [setPresets]);

  useEffect(() => {
    if (uiPreview) return;
    void refreshProviders();
    void refreshSessions();
    void refreshProjects();
    void refreshPresets();
  }, [
    refreshPresets,
    refreshProjects,
    refreshProviders,
    refreshSessions,
    uiPreview,
  ]);

  useEffect(() => {
    if (uiPreview) return;
    let disposed = false;
    let timer: number | undefined;

    const pollSessions = async () => {
      const request = ++requests.current.sessions;
      const revision = sessionSnapshotRevision();
      try {
        const snapshot = await invoke<SessionRecord[]>("session_snapshot");
        if (disposed) return;

        if (request === requests.current.sessions && revision === sessionSnapshotRevision()) {
          setSessions((current) => sameSessionSnapshot(current, snapshot) ? current : snapshot);
          setSessionsReady(true);
        }
      } catch {
        // 应用关闭或窗口重载时终止本轮轮询。
      } finally {
        if (!disposed) {
          timer = window.setTimeout(pollSessions, 400);
        }
      }
    };

    void pollSessions();

    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [
    setSessions,
    uiPreview,
  ]);

  return {
    sessionsReady,
    refreshProviders,
    refreshSessions,
    refreshProjects,
    refreshPresets,
  };
}
