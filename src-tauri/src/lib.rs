mod acp;
mod app_instance;
mod app_help;
mod app_updater;
mod approvals;
mod automation;
mod automation_runtime;
mod runtime_installation;
mod browser_control;
mod browser_panel;
#[cfg(target_os = "macos")]
mod browser_panel_macos;
mod clipboard_image;
mod codex_accounts;
mod codex_storage;
#[cfg(all(test, windows))]
mod settings_frame_native_tests;
mod codex_quota;
mod codex_title_summary;
mod brand;
pub mod test_profile;
mod session_input;
pub mod general_settings;
mod native_language;
mod terminal_fonts;
mod git_source_control;
mod chat_turn_changes;
mod handoff_privacy;
mod keep_awake;
mod kimi_title_summary;
mod launcher;
mod mcp;
mod runtime;
mod native_cli_history;
mod project_preview;
mod project_launch;
mod native_acp_sessions;
mod native_pi_sessions;
mod native_session_titles;
mod native_zcode_sessions;
mod harness_control;
mod notification_history;
mod presets;
mod projects;
mod prompt_optimizer;
mod providers;
mod pty;
mod retired_integrations;
mod roundtable;
mod roundtable_runtime;
mod runtime_preferences;
mod runtime_launch;
mod runtime_dependencies;
mod runtime_admission;
mod secrets;
mod sessions;
mod skill_center;
mod telemetry;
mod title_summary;
mod transcript;
mod usage;
#[cfg(target_os = "windows")]
mod windows_notification;
mod workspace_files;
mod workspace_trust;
mod worktree;
mod worktree_lifecycle;
mod worktree_management;
mod worktree_runtime;

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(test)]
use std::sync::atomic::AtomicBool;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Position, State,
    WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

use acp::{AcpManager, AcpPromptResult, AcpStatus};
use approvals::{collect_approval_cards, ApprovalAutoResponder, ApprovalCard, ApprovalDecision};
use automation::{
    Automation, AutomationAction, AutomationManager, NewAutomation, SessionEventKind,
};
use codex_quota::{
    CheckReceipt as CodexQuotaCheckReceipt, CodexQuotaMonitor,
    MonitorStatus as CodexQuotaMonitorStatus, StoredQuotaNotification,
};
use session_input::{QueuedMessage, SessionActionQueue};
use native_acp_sessions::{HarnessSessionSnapshot, NativeAcpSessions, NativeChatFlavor, NativeClaudeSessions, NativeCodexChatSessions, NativeKimiSessions, NativeOpenCodeChatSessions};
use native_pi_sessions::NativePiSessions;
use native_zcode_sessions::{NativeZCodeSessions, ZCodeSnapshot};
use git_source_control::{GitActionReceipt, GitBranchOption, GitSettings, GitStatusSnapshot};
use runtime::{check_runtime_updates, probe_all_runtimes, upgrade_runtime, AgentRuntimeKind, RuntimeProbe, RuntimeUpgradeReceipt};
use notification_history::{NotificationHistoryRecord, NotificationHistoryStore};
use presets::LaunchPreset;
use projects::Project;
use providers::ProviderConfig;
use pty::{PtyManager, PtyOpenOptions};
use sessions::{
    ApprovalPolicy, NewRuntimeSession, NewSession, NewTerminalSession, PermissionMode, SessionKind,
    SessionManager, SessionRecord, SessionStatus, TerminalShell,
};
use skill_center::{
    DeploySkillInput, DiscoveredSkill, ImportSkillInput, InstallSkillMarketInput,
    SaveSkillMarketRepositoryInput, SaveSkillSetInput, SkillAsset, SkillCenter,
    SkillCenterSnapshot, SkillDeployment, SkillMarketBrowseResult, SkillMarketRepository,
    SkillPreview, SkillSet, SkillsShSearchResult,
};
use telemetry::RuntimeTelemetrySnapshot;
use transcript::TranscriptMessage;
use usage::{SessionUsage, UsageTracker};

pub fn run_session_hook(events_dir: &str, app_session_id: Option<&str>) -> anyhow::Result<()> {
    sessions::run_hook(std::path::Path::new(events_dir), app_session_id)
}

pub fn run_agent_turn_hook(
    events_dir: &str,
    app_session_id: &str,
    payload: &str,
) -> anyhow::Result<()> {
    sessions::run_agent_turn_hook(std::path::Path::new(events_dir), app_session_id, payload)
}

pub fn run_session_statusline(events_dir: &str, app_session_id: &str) -> anyhow::Result<String> {
    use std::io::Read;
    let mut payload = String::new();
    std::io::stdin().read_to_string(&mut payload)?;
    telemetry::store_claude_statusline(std::path::Path::new(events_dir), app_session_id, &payload)
}

#[tauri::command]
fn test_profile_info() -> Option<test_profile::Profile> { test_profile::current().cloned() }

fn to_err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// Slow filesystem, database and CLI work must leave both the window thread
/// and Tokio's event-loop workers available for input, cancellation and IPC.
async fn blocking_command<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(operation).await.map_err(to_err)?
}

#[tauri::command]
fn get_runtime_preferences() -> Result<runtime_preferences::RuntimePreferences, String> {
    runtime_preferences::get().map_err(to_err)
}

#[tauri::command]
fn set_runtime_launch_default(kind: String, mode: String, app: AppHandle) -> Result<runtime_preferences::RuntimePreferences, String> {
    let preferences = runtime_preferences::set_launch_default(&kind, &mode).map_err(to_err)?;
    if let Err(error) = app.emit("runtime-preferences-changed", &preferences) {
        eprintln!("[crewvela] 启动默认值已保存，但窗口通知失败：{error}");
    }
    Ok(preferences)
}

#[tauri::command]
fn set_runtime_enabled(
    kind: AgentRuntimeKind,
    enabled: bool,
    app: AppHandle,
    sessions: State<'_, SessionManager>,
    ptys: State<'_, PtyManager>,
) -> Result<runtime_preferences::RuntimePreferences, String> {
    let preferences = runtime_preferences::set_enabled(kind, enabled, || {
        for record in sessions.list().into_iter().chain(sessions.list_archived()) {
            if runtime_preferences::session_runtime(&record)? == Some(kind)
                && record.pty_id.is_some_and(|pty_id| ptys.is_running(pty_id))
            {
                return Ok(true);
            }
        }
        Ok(false)
    })
    .map_err(to_err)?;
    app.emit("runtime-preferences-changed", &preferences)
        .map_err(to_err)?;
    Ok(preferences)
}

/// 把首轮对话完成后的摘要请求派发给后台任务，用会话自己的 provider 生成标题。
/// 任何一步失败都静默跳过——截断标题已经就位。
fn flush_title_summaries(app: &AppHandle, session_state: &SessionManager) {
    static LAST_NATIVE_TITLE_READ: AtomicU64 = AtomicU64::new(0);
    let now = automation::now_millis();
    let last = LAST_NATIVE_TITLE_READ.load(Ordering::Relaxed);
    if now.saturating_sub(last) >= 3000 && LAST_NATIVE_TITLE_READ.compare_exchange(last, now, Ordering::AcqRel, Ordering::Relaxed).is_ok() {
        let state = session_state.clone();
        tauri::async_runtime::spawn_blocking(move || {
            for request in state.native_title_candidates() {
                if let Ok(Some(title)) = native_session_titles::read(&request) {
                    if let Err(error) = state.apply_title_request(&request, &title) { eprintln!("[crewvela] 保存原生 CLI 标题失败: {error:#}"); }
                }
            }
        });
    }
    for request in session_state.drain_summary_requests() {
        let app_handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let session_id = request.session_id.clone();
            let apply_request = request.clone();
            let outcome =
                tauri::async_runtime::spawn_blocking(move || summarize_title_request(&request))
                    .await;
            if let Ok(Ok(title)) = outcome {
                eprintln!("[crewvela] 摘要成功 session={session_id} title={title}");
                let state = app_handle.state::<SessionManager>();
                if let Err(error) = state.apply_title_request(&apply_request, &title) {
                    eprintln!("[crewvela] 应用摘要标题失败 session={session_id} err={error:#}");
                }
            } else if let Ok(Err(error)) = outcome {
                eprintln!("[crewvela] 摘要生成失败 session={session_id} err={error:#}");
            } else if let Err(error) = outcome {
                eprintln!("[crewvela] 摘要任务异常 session={session_id} err={error}");
            }
        });
    }
}

fn summarize_title_request(request: &sessions::SummaryRequest) -> anyhow::Result<String> {
    if let Some(kind) = request.runtime_kind.as_deref() {
        if let Ok(Some(title)) = native_session_titles::read(request) { return Ok(title); }
        if matches!(kind, "opencode" | "opencode_chat") {
            // 原生标题任务异步落盘，不另开 Agent，也不把输入截断冒充摘要。
            for _ in 0..30 {
                std::thread::sleep(std::time::Duration::from_millis(500));
                if let Ok(Some(title)) = native_session_titles::read(request) { return Ok(title); }
            }
            return Err(anyhow::anyhow!("原生标题任务尚未生成有效标题；保留当前名称"));
        }
        return title_summary::summarize_runtime(kind, &request.prompt, None);
    }
    let provider = providers::get(&request.provider_id)?
        .ok_or_else(|| anyhow::anyhow!("未找到 provider: {}", request.provider_id))?;
    let key = String::new();
    title_summary::summarize_title(&provider, &key, &request.prompt)
}

fn should_stop_sessions_for_window(label: &str) -> bool {
    label == "main"
}


const NOTIFICATION_WINDOW_LABEL: &str = "notification-overlay";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NotificationOverlayPayload {
    title: String,
    body: String,
    url: Option<String>,
    revision: u64,
}

#[derive(Default)]
struct NotificationOverlayState {
    current: std::sync::Mutex<Option<NotificationOverlayPayload>>,
    revision: AtomicU64,
}

fn position_notification_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    let monitor = window
        .app_handle()
        .get_webview_window("main")
        .map(|main| main.current_monitor())
        .transpose()
        .map_err(to_err)?
        .flatten()
        .or(window.primary_monitor().map_err(to_err)?)
        .ok_or_else(|| "无法确定通知显示器".to_string())?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let size = &area.size;
    let origin = &area.position;
    let width = (520.0 * scale).round() as i32;
    let height = (176.0 * scale).round() as i32;
    let margin = (22.0 * scale).round() as i32;
    window
        .set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
            width as u32,
            height as u32,
        )))
        .map_err(to_err)?;
    let outer = window.outer_size().map_err(to_err)?;
    window
        .set_position(Position::Physical(PhysicalPosition::new(
            origin.x + size.width as i32 - outer.width as i32 - margin,
            origin.y + size.height as i32 - outer.height as i32 - margin,
        )))
        .map_err(to_err)
}

fn notification_initialization_script(
    payload: &NotificationOverlayPayload,
) -> Result<String, String> {
    let json = serde_json::to_string(payload).map_err(to_err)?;
    Ok(format!("window.__CREWVELA_NOTIFICATION__ = {json};"))
}
#[tauri::command]
async fn show_notification_overlay(
    app: AppHandle,
    state: State<'_, NotificationOverlayState>,
    title: String,
    body: String,
    url: Option<String>,
) -> Result<bool, String> {
    let revision = state.revision.fetch_add(1, Ordering::AcqRel) + 1;
    let payload = NotificationOverlayPayload {
        title,
        body,
        url,
        revision,
    };
    *state.current.lock().map_err(to_err)? = Some(payload.clone());

    if let Some(window) = app.get_webview_window(NOTIFICATION_WINDOW_LABEL) {
        window
            .emit("notification-overlay-updated", payload)
            .map_err(to_err)?;
        position_notification_window(&window)?;
        return Ok(true);
    }

    let initialization_script = notification_initialization_script(&payload)?;
    let window = WebviewWindowBuilder::new(
        &app,
        NOTIFICATION_WINDOW_LABEL,
        WebviewUrl::App("index.html#notification".into()),
    )
    .initialization_script(initialization_script)
    .title("通知")
    .inner_size(520.0, 176.0)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .shadow(true)
    .build()
    .map_err(|error| {
        let message = format!("notification window build failed: {error}");
        eprintln!("[crewvela] {message}");
        let _ = std::fs::write(
            std::env::temp_dir().join("crewvela-notification-error.log"),
            &message,
        );
        message
    })?;
    position_notification_window(&window)?;
    Ok(true)
}

#[tauri::command]
fn notification_overlay_current(
    state: State<'_, NotificationOverlayState>,
) -> Result<Option<NotificationOverlayPayload>, String> {
    state
        .current
        .lock()
        .map(|value| value.clone())
        .map_err(to_err)
}

#[tauri::command]
fn notification_overlay_ready(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(NOTIFICATION_WINDOW_LABEL) {
        position_notification_window(&window)?;
        window.show().map_err(to_err)?;
    }
    Ok(())
}

#[tauri::command]
fn close_notification_overlay(
    app: AppHandle,
    state: State<'_, NotificationOverlayState>,
) -> Result<(), String> {
    *state.current.lock().map_err(to_err)? = None;
    if let Some(window) = app.get_webview_window(NOTIFICATION_WINDOW_LABEL) {
        window.close().map_err(to_err)?;
    }
    Ok(())
}

#[tauri::command]
fn focus_main_from_notification(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        window.show().map_err(to_err)?;
        window.unminimize().map_err(to_err)?;
        window.set_focus().map_err(to_err)?;
    }
    Ok(())
}

// ---- provider 配置 ----

// Provider config and keychain mutations form one operation. In particular,
// deletion must not race a save that introduces another reference to its key.
static PROVIDER_MUTATION_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[tauri::command]
async fn notification_history_list(
    state: State<'_, NotificationHistoryStore>,
) -> Result<Vec<NotificationHistoryRecord>, String> {
    let state = state.inner().clone();
    blocking_command(move || {
        state.list().map_err(to_err)
    }).await
}

#[tauri::command]
async fn notification_history_append(
    record: NotificationHistoryRecord,
    state: State<'_, NotificationHistoryStore>,
) -> Result<Vec<NotificationHistoryRecord>, String> {
    let state = state.inner().clone();
    blocking_command(move || {
        state.append(&record).map_err(to_err)?;
        state.list().map_err(to_err)
    }).await
}

#[tauri::command]
async fn notification_history_import(
    records: Vec<NotificationHistoryRecord>,
    state: State<'_, NotificationHistoryStore>,
) -> Result<Vec<NotificationHistoryRecord>, String> {
    let state = state.inner().clone();
    blocking_command(move || {
        state.import(&records).map_err(to_err)?;
        state.list().map_err(to_err)
    }).await
}

#[tauri::command]
async fn notification_history_mark_all_read(
    state: State<'_, NotificationHistoryStore>,
) -> Result<Vec<NotificationHistoryRecord>, String> {
    let state = state.inner().clone();
    blocking_command(move || {
        state.mark_all_read().map_err(to_err)?;
        state.list().map_err(to_err)
    }).await
}

#[tauri::command]
async fn notification_history_clear(state: State<'_, NotificationHistoryStore>) -> Result<(), String> {
    let state = state.inner().clone();
    blocking_command(move || {
        state.clear().map_err(to_err)
    }).await
}

#[tauri::command]
fn send_windows_unpacked_notification(
    title: String,
    body: String,
    system_sound: bool,
) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        return windows_notification::send_if_unpacked(&title, &body, system_sound).map_err(to_err);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (title, body, system_sound);
        Ok(false)
    }
}
// ---- 项目（会话分组） ----

#[tauri::command]
fn list_projects() -> Result<Vec<Project>, String> {
    projects::list().map_err(to_err)
}

#[tauri::command]
fn create_project(name: Option<String>, path: String) -> Result<Project, String> {
    projects::create(name.as_deref(), &path).map_err(to_err)
}

#[tauri::command]
fn update_project(
    id: String,
    name: Option<String>,
    badge_color: Option<String>,
) -> Result<Project, String> {
    projects::update(&id, name.as_deref(), badge_color.as_deref()).map_err(to_err)
}

/// 删除项目只解除分组：项目下的会话保留并回到未分组。
#[tauri::command]
fn delete_project(id: String, session_state: State<'_, SessionManager>,
    services: State<'_, project_preview::LocalProjectServices>) -> Result<(), String> {
    services.delete(&id).map_err(to_err)?;
    session_state.clear_project(&id).map_err(to_err)?;
    Ok(())
}

#[tauri::command]
async fn edit_local_project(id: String, edit: projects::ProjectEdit,
    services: State<'_, project_preview::LocalProjectServices>) -> Result<Project, String> {
    let services = services.inner().clone();
    blocking_command(move || {
        services.edit(&id, edit).map_err(to_err)
    }).await
}

#[tauri::command]
async fn local_project_service_start(id: String, recheck: Option<bool>, app: AppHandle,
    services: State<'_, project_preview::LocalProjectServices>) -> Result<project_preview::PreviewStatus, String> {
    let _admission = app.state::<runtime_admission::RuntimeAdmission>().admit().map_err(to_err)?;
    let services = services.inner().clone();
    blocking_command(move || services.start(&id, recheck.unwrap_or(false)).map_err(to_err)).await
}

#[tauri::command]
async fn local_project_service_stop(id: String,
    services: State<'_, project_preview::LocalProjectServices>) -> Result<project_preview::PreviewStatus, String> {
    let services = services.inner().clone();
    blocking_command(move || Ok(services.stop(&id))).await
}

#[tauri::command]
async fn local_project_service_logs(id: String,
    services: State<'_, project_preview::LocalProjectServices>) -> Result<project_preview::PreviewStatus, String> {
    let services = services.inner().clone();
    blocking_command(move || Ok(services.status(&id))).await
}

#[tauri::command]
async fn local_project_service_statuses(
    services: State<'_, project_preview::LocalProjectServices>,
) -> Result<std::collections::HashMap<String, project_preview::PreviewStatus>, String> {
    let services = services.inner().clone();
    blocking_command(move || Ok(services.statuses())).await
}

// ---- AI 创作工作台（独立于现有会话分组项目） ----

#[tauri::command]
fn list_launch_presets() -> Result<Vec<LaunchPreset>, String> {
    presets::list().map_err(to_err)
}

#[tauri::command]
fn create_launch_preset(
    name: String,
    provider_id: String,
    cwds: Vec<String>,
    yolo: bool,
    auto_mode: bool,
    use_worktree: bool,
    initial_prompt: Option<String>,
) -> Result<LaunchPreset, String> {
    presets::create(presets::NewPreset {
        name,
        provider_id,
        cwds,
        yolo,
        auto_mode,
        use_worktree,
        initial_prompt,
    })
    .map_err(to_err)
}

#[tauri::command]
fn delete_launch_preset(id: String) -> Result<(), String> {
    presets::delete(&id).map_err(to_err)
}

// ---- API key（keychain） ----
// ---- claude 路径 ----

#[tauri::command]
fn claude_path() -> Result<String, String> {
    launcher::resolve_claude()
        .map(|p| p.display().to_string())
        .map_err(to_err)
}

#[tauri::command]
fn paste_clipboard_image(app: AppHandle) -> Result<Option<String>, String> {
    clipboard_image::write_clipboard_image_to_temp(&app).map_err(to_err)
}

#[tauri::command]
fn clipboard_has_image(app: AppHandle) -> bool {
    clipboard_image::clipboard_has_image(&app)
}

/// 剪贴板 CF_HDROP 文件列表（资源管理器复制的原始文件路径），供聊天输入框粘贴附件直引。
#[tauri::command]
fn clipboard_file_paths() -> Vec<String> {
    clipboard_image::clipboard_file_paths()
}

/// WebView 粘贴/拖放给出的文件字节兜底落盘：系统剪贴板直读不可用时由前端整包传入。
#[tauri::command]
fn write_pasted_files_to_temp(
    files: Vec<clipboard_image::PastedFilePayload>,
) -> Result<Vec<String>, String> {
    clipboard_image::write_pasted_files_to_temp(files).map_err(to_err)
}

#[tauri::command]
fn codex_quota_monitor_status(
    state: State<'_, CodexQuotaMonitor>,
) -> Result<CodexQuotaMonitorStatus, String> {
    state.status().map_err(to_err)
}

#[tauri::command]
fn list_codex_quota_notifications(
    state: State<'_, CodexQuotaMonitor>,
) -> Result<Vec<StoredQuotaNotification>, String> {
    state.notifications().map_err(to_err)
}

#[tauri::command]
async fn cid_list_accounts() -> Result<codex_accounts::CodexAccountSnapshot, String> {
    tauri::async_runtime::spawn_blocking(codex_accounts::list)
        .await
        .map_err(to_err)?
}

#[tauri::command]
async fn cid_init_accounts() -> Result<codex_accounts::CodexAccountActionReceipt, String> {
    tauri::async_runtime::spawn_blocking(codex_accounts::init)
        .await
        .map_err(to_err)?
}

#[tauri::command]
async fn cid_add_account() -> Result<codex_accounts::CodexAccountActionReceipt, String> {
    tauri::async_runtime::spawn_blocking(codex_accounts::add)
        .await
        .map_err(to_err)?
}

#[tauri::command]
async fn cid_add_token(token: String) -> Result<codex_accounts::CodexAccountActionReceipt, String> {
    tauri::async_runtime::spawn_blocking(move || codex_accounts::add_token(token))
        .await
        .map_err(to_err)?
}

#[tauri::command]
async fn cid_use_account(
    selector: Option<String>,
) -> Result<codex_accounts::CodexAccountActionReceipt, String> {
    tauri::async_runtime::spawn_blocking(move || codex_accounts::use_account(selector))
        .await
        .map_err(to_err)?
}

#[tauri::command]
async fn cid_remove_account(
    selector: String,
) -> Result<codex_accounts::CodexAccountActionReceipt, String> {
    tauri::async_runtime::spawn_blocking(move || codex_accounts::remove(selector))
        .await
        .map_err(to_err)?
}

#[tauri::command]
async fn restart_codex_app() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(codex_accounts::restart_codex_app)
        .await
        .map_err(to_err)?
}

#[tauri::command]
async fn check_codex_quota_updates(
    state: State<'_, CodexQuotaMonitor>,
) -> Result<CodexQuotaCheckReceipt, String> {
    state.check().await.map_err(to_err)
}

#[tauri::command]
fn clipboard_image_file() -> Result<Option<clipboard_image::ClipboardImageFile>, String> {
    clipboard_image::read_clipboard_image_file().map_err(to_err)
}

#[tauri::command]
fn paste_dropped_image(
    app: AppHandle,
    file_name: String,
    rgba: Vec<u8>,
    width: u32,
    height: u32,
) -> Result<(), String> {
    clipboard_image::write_dropped_image_to_clipboard(&app, &file_name, rgba, width, height)
        .map_err(to_err)
}

// ---- Multi-Agent 控制平面 ----

#[tauri::command]
async fn runtime_probe_all() -> Result<Vec<RuntimeProbe>, String> {
    tauri::async_runtime::spawn_blocking(probe_all_runtimes)
        .await
        .map_err(to_err)
}

#[tauri::command]
async fn runtime_check_updates() -> Result<Vec<RuntimeProbe>, String> {
    tauri::async_runtime::spawn_blocking(check_runtime_updates)
        .await
        .map_err(to_err)
}

#[tauri::command]
async fn runtime_upgrade(kind: AgentRuntimeKind) -> Result<RuntimeUpgradeReceipt, String> {
    if cfg!(windows) && matches!(kind, AgentRuntimeKind::ClaudeCode | AgentRuntimeKind::Codex | AgentRuntimeKind::OpenCode | AgentRuntimeKind::KimiCode | AgentRuntimeKind::Pi) {
        let started = runtime_installation::start(kind)?;
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            let job = runtime_installation::status(kind).filter(|job| job.id == started.id).ok_or("安装状态丢失")?;
            match job.phase.as_str() {
                "ready" => {
                    let runtime = tauri::async_runtime::spawn_blocking(move || probe_all_runtimes().into_iter().find(|probe| probe.kind == kind)).await.map_err(to_err)?.ok_or("Runtime 检测结果缺失")?;
                    return Ok(RuntimeUpgradeReceipt { kind, output: job.message, runtime });
                }
                "failed" | "cancelled" => return Err(job.error.unwrap_or(job.message)),
                _ => {}
            }
        }
    }
    tauri::async_runtime::spawn_blocking(move || upgrade_runtime(kind))
        .await
        .map_err(to_err)?
}

#[tauri::command]
async fn runtime_install_environment(kind: AgentRuntimeKind) -> Result<runtime_installation::Environment, String> { runtime_installation::environment(kind).await }
#[tauri::command]
async fn runtime_set_zcode_cli_path(path: Option<std::path::PathBuf>) -> Result<runtime_installation::Environment, String> {
    blocking_command(move || runtime_installation::zcode_cli::configure(path).map_err(to_err)).await
}
#[tauri::command]
async fn runtime_chat_dependencies() -> Result<HashMap<String, runtime_installation::ChatDependencySummary>, String> { runtime_installation::chat_dependencies().await }
#[tauri::command]
async fn runtime_install_latest_version(kind: AgentRuntimeKind) -> Result<String, String> { runtime_installation::latest_version(kind).await }
#[tauri::command]
fn runtime_install_start(kind: AgentRuntimeKind) -> Result<runtime_installation::InstallJob, String> { runtime_installation::start(kind) }
#[tauri::command]
fn runtime_install_status(kind: AgentRuntimeKind) -> Option<runtime_installation::InstallJob> { runtime_installation::status(kind) }
#[tauri::command]
fn runtime_install_cancel(id: String) -> Result<(), String> { runtime_installation::cancel(&id) }
#[tauri::command]
fn runtime_open_login(kind: AgentRuntimeKind) -> Result<(), String> { runtime_installation::open_login(kind) }

#[tauri::command]
async fn workspace_list_directory(
    root: String,
    relative_path: String,
) -> Result<Vec<workspace_files::WorkspaceFileEntry>, String> {
    blocking_command(move || {
        workspace_files::list_directory(&root, &relative_path).map_err(to_err)
    }).await
}

#[tauri::command]
async fn workspace_read_text(root: String, relative_path: String) -> Result<String, String> {
    blocking_command(move || {
        workspace_files::read_text(&root, &relative_path).map_err(to_err)
    }).await
}

#[tauri::command]
async fn workspace_resolve_terminal_file(
    root: String,
    path: String,
) -> Result<workspace_files::WorkspaceFileEntry, String> {
    blocking_command(move || {
        workspace_files::resolve_terminal_file(&root, &path).map_err(to_err)
    }).await
}

#[tauri::command]
async fn workspace_save_file_copy(window: tauri::WebviewWindow, root: String, path: String) -> Result<(), String> {
    use tauri_plugin_dialog::DialogExt;

    let entry = blocking_command({
        let root = root.clone();
        move || workspace_files::resolve_terminal_file(&root, &path).map_err(to_err)
    }).await?;
    let (selected, selection) = tokio::sync::oneshot::channel();
    window.dialog().file().set_parent(&window)
        .set_file_name(entry.name)
        .save_file(move |path| { let _ = selected.send(path); });
    let Some(destination) = selection.await.map_err(|_| "无法打开保存窗口")? else { return Ok(()); };
    let destination = destination.into_path().map_err(to_err)?;
    blocking_command(move || workspace_files::save_file_copy(&root, &entry.relative_path, &destination).map_err(to_err)).await
}

#[tauri::command]
async fn workspace_search_files(
    root: String,
    query: String,
) -> Result<Vec<workspace_files::WorkspaceFileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || workspace_files::search(&root, &query))
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
async fn workspace_quick_open(
    root: String,
    query: String,
) -> Result<workspace_files::QuickOpenResults, String> {
    blocking_command(move || workspace_files::quick_open(&root, &query).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_status() -> Result<Vec<roundtable::Availability>, String> {
    blocking_command(|| Ok(roundtable::availability())).await
}

#[tauri::command]
async fn roundtable_list(
    directory: Option<String>,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<Vec<roundtable::ThreadSummary>, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.list(directory.as_deref()).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_thread(
    thread_id: String,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.thread(&thread_id).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_request_thread(
    request_id: String,
    directory: String,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<Option<roundtable::Thread>, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.request_thread(&request_id, &directory).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_send(
    request: roundtable::SendRequest,
    state: State<'_, roundtable::RoundtableState>,
    sessions: State<'_, SessionManager>,
    admission: State<'_, runtime_admission::RuntimeAdmission>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    let sessions = sessions.inner().clone();
    let admission = admission.inner().clone();
    blocking_command(move || {
        let _start = admission.admit().map_err(to_err)?;
        manager.send(request, sessions).map_err(to_err)
    }).await
}

#[tauri::command]
async fn roundtable_queue_message(
    request: roundtable::SendRequest,
    state: State<'_, roundtable::RoundtableState>,
    admission: State<'_, runtime_admission::RuntimeAdmission>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    let admission = admission.inner().clone();
    blocking_command(move || {
        let _start = admission.admit().map_err(to_err)?;
        manager.queue_message(request).map_err(to_err)
    }).await
}

#[tauri::command]
async fn roundtable_remove_queued(
    thread_id: String,
    message_id: String,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.remove_queued(&thread_id, &message_id).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_resume_queue(
    thread_id: String,
    message_id: String,
    state: State<'_, roundtable::RoundtableState>,
    sessions: State<'_, SessionManager>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    let sessions = sessions.inner().clone();
    blocking_command(move || manager.resume_queue(&thread_id, &message_id, sessions).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_retry(
    thread_id: String,
    round_id: String,
    request_id: String,
    test_command: Option<roundtable_runtime::TestCommand>,
    state: State<'_, roundtable::RoundtableState>,
    sessions: State<'_, SessionManager>,
    admission: State<'_, runtime_admission::RuntimeAdmission>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    let sessions = sessions.inner().clone();
    let admission = admission.inner().clone();
    blocking_command(move || {
        let _start = admission.admit().map_err(to_err)?;
        manager.retry(&thread_id, &round_id, &request_id, test_command, sessions).map_err(to_err)
    }).await
}

#[tauri::command]
async fn roundtable_stop(
    thread_id: String,
    round_id: String,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.stop(&thread_id, &round_id).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_diff(
    thread_id: String,
    round_id: String,
    step_id: String,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<Option<roundtable::RoundEvidence>, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.diff(&thread_id, &round_id, &step_id).map_err(to_err)).await
}

#[tauri::command]
fn workspace_media_path(
    app: AppHandle,
    root: String,
    relative_path: String,
) -> Result<String, String> {
    let path = workspace_files::resolve_path(&root, &relative_path).map_err(to_err)?;
    if !path.is_file() {
        return Err("目标不是文件".into());
    }
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(to_err)?;
    Ok(path.display().to_string())
}

#[tauri::command]
fn workspace_open_path(root: String, relative_path: String) -> Result<(), String> {
    let path = workspace_files::resolve_path(&root, &relative_path).map_err(to_err)?;
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(to_err)
}

#[tauri::command]
async fn workspace_write_text(
    root: String,
    relative_path: String,
    contents: String,
    expected_contents: String,
) -> Result<u64, String> {
    blocking_command(move || {
        workspace_files::write_text(&root, &relative_path, &contents, &expected_contents).map_err(to_err)
    }).await
}

#[tauri::command]
fn workspace_reveal_path(root: String, relative_path: String) -> Result<(), String> {
    let path = workspace_files::resolve_path(&root, &relative_path).map_err(to_err)?;
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(to_err)
}

// ---- 终端会话 ----

fn open_session(
    record: &SessionRecord,
    provider: &ProviderConfig,
    key: &str,
    resume: bool,
    pty_state: &PtyManager,
    session_state: &SessionManager,
) -> Result<SessionRecord, String> {
    let _admission = pty_state.admit_start().map_err(to_err)?;
    worktree_management::verify_start(record, session_state).map_err(to_err)?;
    runtime_preferences::ensure_session_available(record).map_err(to_err)?;

    if let Some(pty_id) = record.pty_id {
        if pty_state.is_running(pty_id) {
            return Ok(record.clone());
        }
        pty_state.kill(pty_id).map_err(to_err)?;
    }
    pty_state.kill_for_app_session(&record.id).map_err(to_err)?;

    let hook_command = session_state.hook_command(&record.id).map_err(to_err)?;
    let status_line_command = session_state
        .status_line_command(&record.id)
        .map_err(to_err)?;
    telemetry::clear_claude_statusline(&record.id).map_err(to_err)?;
    // 从未产生 transcript 的会话（如卡在 trust 对话框被停止，claude 没跑到
    // 写 conversation）没有可恢复的内容，--resume 会直接报
    // "No conversation found with session ID" 退出。退化为 --session-id
    // 全新启动：同一 session id，等价于把会话重新拉起来。
    let resume = resume && crate::usage::transcript_path(record).is_some_and(|path| path.exists());
    // 保留配置中启用的 MCP server 注入本次会话；配置读取失败不阻塞会话启动。
    let mcp_servers = crate::mcp::enabled_claude_map().unwrap_or_else(|error| {
        eprintln!("[crewvela] 读取 MCP 配置失败：{error:#}");
        serde_json::Map::new()
    });

    let _starting = session_state
        .begin_runtime_start(&record.id)
        .map_err(to_err)?;
    let pty_id = pty_state
        .open(PtyOpenOptions {
            provider,
            key,
            cwd: Some(&record.cwd),
            yolo: record.yolo,
            auto_mode: record.auto_mode,
            app_session_id: &record.id,
            claude_session_id: &record.claude_session_id,
            resume,
            hook_command: &hook_command,
            status_line_command: &status_line_command,
            auto_confirm_trust: record.yolo || record.worktree.is_some(),
            mcp_servers: Some(&mcp_servers),
        })
        .map_err(to_err)?;
    match session_state.attach_runtime(&record.id, pty_id) {
        Ok(updated) => Ok(updated),
        Err(error) => {
            match pty_state.kill(pty_id) {
                Ok(()) => Err(error.to_string()),
                Err(stop) => Err(format!("保存会话失败：{error}；新终端停止未获确认，保留跟踪并禁止替代启动：{stop}")),
            }
        }
    }
}

fn open_terminal_session(
    record: &SessionRecord,
    pty_state: &PtyManager,
    session_state: &SessionManager,
) -> Result<SessionRecord, String> {
    let _admission = pty_state.admit_start().map_err(to_err)?;
    if let Some(pty_id) = record.pty_id {
        if pty_state.is_running(pty_id) {
            return Ok(record.clone());
        }
        pty_state.kill(pty_id).map_err(to_err)?;
    }
    pty_state.kill_for_app_session(&record.id).map_err(to_err)?;
    let shell = record
        .shell
        .ok_or_else(|| "终端会话缺少 Shell 类型".to_string())?;
    let pty_id = pty_state
        .open_terminal(shell, Some(&record.cwd), &record.id)
        .map_err(to_err)?;
    match session_state.attach_runtime(&record.id, pty_id) {
        Ok(updated) => Ok(updated),
        Err(error) => {
            match pty_state.kill(pty_id) {
                Ok(()) => Err(error.to_string()),
                Err(stop) => Err(format!("保存会话失败：{error}；新终端停止未获确认，保留跟踪并禁止替代启动：{stop}")),
            }
        }
    }
}

#[tauri::command]
async fn skill_center_snapshot(app: AppHandle) -> Result<SkillCenterSnapshot, String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.snapshot().map_err(to_err)
    }).await
}

#[tauri::command]
fn skill_center_update_checks(
    state: State<'_, SkillCenter>,
) -> Result<Vec<skill_center::SkillUpdateCheck>, String> {
    state.update_checks().map_err(to_err)
}

#[tauri::command]
async fn skill_center_check_updates(
    app: AppHandle,
    skill_id: Option<String>,
    replacement_archive: Option<String>,
) -> Result<Vec<skill_center::SkillUpdateCheck>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<SkillCenter>();
        match skill_id {
            Some(id) => state
                .check_update(&id, replacement_archive)
                .map(|check| vec![check])
                .map_err(to_err),
            None => state.check_all_updates().map_err(to_err),
        }
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
fn skill_center_versions(
    state: State<'_, SkillCenter>,
    skill_id: String,
) -> Result<Vec<skill_center::SkillVersionInfo>, String> {
    state.versions(&skill_id).map_err(to_err)
}

#[tauri::command]
async fn skill_center_prepare_rollback(
    app: AppHandle,
    skill_id: String,
    version_id: String,
) -> Result<skill_center::SkillUpdateCheck, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<SkillCenter>()
            .prepare_rollback(&skill_id, &version_id)
            .map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn skill_center_apply_update(
    app: AppHandle,
    skill_id: String,
    check_id: String,
    trust_confirmed: bool,
) -> Result<SkillAsset, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<SkillCenter>()
            .apply_update(&skill_id, &check_id, trust_confirmed)
            .map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn skill_center_sync_update(
    app: AppHandle,
    skill_id: String,
    deployment_ids: Vec<String>,
    expected_hash: String,
) -> Result<Vec<SkillDeployment>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<SkillCenter>()
            .sync_update_deployments(&skill_id, deployment_ids, &expected_hash)
            .map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn skill_center_import(
    input: ImportSkillInput,
    app: AppHandle,
) -> Result<Vec<SkillAsset>, String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.import(input).map_err(to_err)
    }).await
}
#[tauri::command]
fn skill_center_market_repositories(
    state: State<'_, SkillCenter>,
) -> Result<Vec<SkillMarketRepository>, String> {
    state.list_market_repositories().map_err(to_err)
}

#[tauri::command]
fn skill_center_market_repository_save(
    input: SaveSkillMarketRepositoryInput,
    state: State<'_, SkillCenter>,
) -> Result<SkillMarketRepository, String> {
    state.save_market_repository(input).map_err(to_err)
}

#[tauri::command]
fn skill_center_market_repository_delete(
    id: String,
    state: State<'_, SkillCenter>,
) -> Result<(), String> {
    state.delete_market_repository(&id).map_err(to_err)
}

#[tauri::command]
async fn skill_center_market_browse(
    app: AppHandle,
) -> Result<SkillMarketBrowseResult, String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.browse_market().map_err(to_err)
    }).await
}

#[tauri::command]
async fn skill_center_skills_sh_search(
    query: String,
    limit: usize,
    offset: usize,
    state: State<'_, SkillCenter>,
) -> Result<SkillsShSearchResult, String> {
    state
        .search_skills_sh(&query, limit, offset)
        .await
        .map_err(to_err)
}

#[tauri::command]
async fn skill_center_market_install(
    input: InstallSkillMarketInput,
    app: AppHandle,
) -> Result<SkillAsset, String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.install_market(input).map_err(to_err)
    }).await
}

#[tauri::command]
fn skill_center_set_trust(
    skill_id: String,
    trust_state: String,
    state: State<'_, SkillCenter>,
) -> Result<SkillAsset, String> {
    state.set_trust(&skill_id, &trust_state).map_err(to_err)
}

#[tauri::command]
async fn skill_center_delete_asset(
    skill_id: String,
    app: AppHandle,
) -> Result<(), String> {
    blocking_command(move || app.state::<SkillCenter>().delete_asset(&skill_id).map_err(to_err)).await
}

#[tauri::command]
async fn skill_center_preview(
    skill_id: String,
    app: AppHandle,
) -> Result<SkillPreview, String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.preview(&skill_id).map_err(to_err)
    }).await
}

#[tauri::command]
async fn skill_center_read_file(
    skill_id: String,
    relative_path: String,
    app: AppHandle,
) -> Result<String, String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.read_file(&skill_id, &relative_path).map_err(to_err)
    }).await
}

#[tauri::command]
async fn skill_center_discover(
    project_paths: Vec<String>,
    app: AppHandle,
) -> Result<Vec<DiscoveredSkill>, String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.discover(&project_paths).map_err(to_err)
    }).await
}

#[tauri::command]
async fn skill_center_deploy_batch(
    inputs: Vec<DeploySkillInput>,
    app: AppHandle,
) -> Result<Vec<SkillDeployment>, String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.deploy_batch(inputs).map_err(to_err)
    }).await
}

#[tauri::command]
async fn skill_center_undeploy(
    deployment_id: String,
    app: AppHandle,
) -> Result<(), String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.undeploy(&deployment_id).map_err(to_err)
    }).await
}

#[tauri::command]
async fn skill_center_undeploy_batch(
    deployment_ids: Vec<String>,
    app: AppHandle,
) -> Result<(), String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.undeploy_batch(deployment_ids).map_err(to_err)
    }).await
}

#[tauri::command]
fn skill_center_save_set(
    input: SaveSkillSetInput,
    state: State<'_, SkillCenter>,
) -> Result<SkillSet, String> {
    state.save_skill_set(input).map_err(to_err)
}

#[tauri::command]
fn skill_center_delete_set(id: String, state: State<'_, SkillCenter>) -> Result<(), String> {
    state.delete_skill_set(&id).map_err(to_err)
}

#[tauri::command]
async fn skill_center_apply_set(
    id: String,
    trust_confirmed: bool,
    app: AppHandle,
) -> Result<Vec<SkillDeployment>, String> {
    blocking_command(move || {
        let state = app.state::<SkillCenter>();
        state.apply_skill_set(&id, trust_confirmed).map_err(to_err)
    }).await
}

#[tauri::command]
fn git_settings_get() -> Result<GitSettings, String> {
    git_source_control::load_settings().map_err(to_err)
}

#[tauri::command]
fn git_settings_save(settings: GitSettings) -> Result<GitSettings, String> {
    git_source_control::save_settings(settings).map_err(to_err)
}

#[tauri::command]
async fn git_status(
    cwd: String,
    compare_strategy: Option<String>,
) -> Result<GitStatusSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::status(std::path::Path::new(&cwd), compare_strategy.as_deref())
            .map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn git_diff(
    cwd: String,
    path: Option<String>,
    area: String,
    base: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::diff(
            std::path::Path::new(&cwd),
            path.as_deref(),
            &area,
            base.as_deref(),
        )
        .map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn git_stage(cwd: String, paths: Vec<String>) -> Result<GitStatusSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::stage(std::path::Path::new(&cwd), &paths).map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn git_unstage(cwd: String, paths: Vec<String>) -> Result<GitStatusSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::unstage(std::path::Path::new(&cwd), &paths).map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn git_discard(
    cwd: String,
    paths: Vec<String>,
    confirmed: bool,
) -> Result<GitStatusSnapshot, String> {
    if !confirmed {
        return Err("Discard 需要明确确认".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::discard(std::path::Path::new(&cwd), &paths).map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn git_commit(
    cwd: String,
    message: String,
    push_after: bool,
) -> Result<GitActionReceipt, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::commit(std::path::Path::new(&cwd), &message, push_after).map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn git_remote(
    cwd: String,
    action: String,
    confirmed: bool,
) -> Result<GitActionReceipt, String> {
    if action == "force_push" && !confirmed {
        return Err("Force Push 需要明确确认".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::remote(std::path::Path::new(&cwd), &action).map_err(to_err)
    })
    .await
    .map_err(to_err)?
}
#[tauri::command]
async fn git_branches(cwd: String) -> Result<Vec<GitBranchOption>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::branches(std::path::Path::new(&cwd)).map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn git_merge(
    cwd: String,
    source: String,
    no_ff: bool,
    confirmed: bool,
) -> Result<GitActionReceipt, String> {
    if !confirmed {
        return Err("Merge 需要明确确认".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::merge(std::path::Path::new(&cwd), &source, no_ff).map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn git_merge_abort(cwd: String, confirmed: bool) -> Result<GitActionReceipt, String> {
    if !confirmed {
        return Err("取消 Merge 需要明确确认".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::merge_abort(std::path::Path::new(&cwd)).map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn git_generate_commit_message(
    cwd: String,
    provider_id: String,
    instruction: String,
) -> Result<String, String> {
    let provider = providers::local_cli();
    let key = String::new();
    tauri::async_runtime::spawn_blocking(move || {
        git_source_control::generate_commit_message(
            std::path::Path::new(&cwd),
            &provider,
            &key,
            &instruction,
        )
        .map_err(to_err)
    })
    .await
    .map_err(to_err)?
}

fn standalone_runtime_kind(record: &SessionRecord) -> Result<AgentRuntimeKind, String> {
    match record.agent_runtime_kind.as_deref() {
        Some("claude_code") => Ok(AgentRuntimeKind::ClaudeCode),
        Some("codex") => Ok(AgentRuntimeKind::Codex),
        Some("kimi_code") => Ok(AgentRuntimeKind::KimiCode),
        Some("minimax_code") => Err("MiniMax CLI 已移除，历史会话不能启动或恢复".into()),
        Some("pi") => Ok(AgentRuntimeKind::Pi),
        Some("oh_my_pi") => Err("该 CLI 已移除，历史会话不能启动或恢复".to_string()),
        Some("opencode") => Ok(AgentRuntimeKind::OpenCode),
        Some("deepseek_harness") => Ok(AgentRuntimeKind::DeepSeekHarness),
        Some("zcode") => Ok(AgentRuntimeKind::ZCode),
        Some("zcode_cli") => Ok(AgentRuntimeKind::ZCodeCli),
        Some("antigravity") => Ok(AgentRuntimeKind::Antigravity),
        Some(value) => Err(format!("暂不支持交互式 Runtime 会话: {value}")),
        None => Err("Runtime 会话缺少 Runtime 类型".to_string()),
    }
}

fn configure_yolo_runtime_command(
    kind: AgentRuntimeKind,
    command: &mut Command,
    record: &SessionRecord,
    session_state: &SessionManager,
) -> Result<(), String> {
    match kind {
        AgentRuntimeKind::ClaudeCode => {
            command
                .args(["--permission-mode", "bypassPermissions"])
                .arg("--dangerously-skip-permissions");
        }
        AgentRuntimeKind::ClaudeChat => {}
        AgentRuntimeKind::KimiChat => {}
        AgentRuntimeKind::PiChat => {}
        AgentRuntimeKind::CodexChat => {}
        AgentRuntimeKind::OpenCodeChat => {}
        AgentRuntimeKind::Codex => {
            let notify = session_state
                .agent_turn_hook_command(&record.id)
                .map_err(to_err)?;
            command
                .arg("--no-alt-screen")
                .arg("--dangerously-bypass-hook-trust")
                .arg("--dangerously-bypass-approvals-and-sandbox")
                .arg("-c")
                .arg(format!(
                    "notify={}",
                    serde_json::to_string(&notify).map_err(to_err)?
                ));
        }
        AgentRuntimeKind::KimiCode => {
            command.arg("--yolo");
        }
        AgentRuntimeKind::Unsupported => return Err("该 Runtime 已移除或不受支持，不能启动或恢复".into()),
        AgentRuntimeKind::MiniMaxCode => return Err("MiniMax CLI 已移除，历史会话不能启动或恢复".into()),
        AgentRuntimeKind::Pi => {}
        AgentRuntimeKind::OhMyPi => {
            return Err("该 CLI 已移除，历史会话不能启动或恢复".to_string())
        }
        AgentRuntimeKind::OpenCode => {
            command
                .arg("--dangerously-skip-permissions")
                .arg("--dir")
                .arg(&record.cwd);
        }
        AgentRuntimeKind::ZCode => {
            return Err("ZCode Desktop 使用原生聊天视图".into())
        }
        // zcode CLI TUI 在会话内自行管理权限模式，启动无需附加参数。
        AgentRuntimeKind::ZCodeCli => {}
        AgentRuntimeKind::Antigravity => return Err("Antigravity CLI 请在原生会话内管理权限".into()),
        AgentRuntimeKind::DeepSeekHarness => {
            return Err("DeepSeek Harness 使用原生聊天视图".into())
        }
    }
    Ok(())
}

fn configure_runtime_hooks(
    kind: AgentRuntimeKind,
    command: &mut Command,
    record: &SessionRecord,
    session_state: &SessionManager,
) -> Result<(), String> {
    // Readiness hooks and tool identity are required in ordinary permission mode too.
    // Keeping them separate from YOLO must never grant additional permissions.
    if kind == AgentRuntimeKind::ClaudeCode {
        let hook = session_state.hook_command(&record.id).map_err(to_err)?;
        let identity = HashMap::from([("CREWVELA_SESSION_ID".to_string(), record.id.clone())]);
        command
            .arg("--settings")
            .arg(pty::build_settings_json(&identity, &hook));
    }
    if kind == AgentRuntimeKind::Codex {
        let notify = session_state.agent_turn_hook_command(&record.id).map_err(to_err)?;
        command.arg("-c").arg(format!("notify={}", serde_json::to_string(&notify).map_err(to_err)?));
        // 保留配置中启用的 stdio server（浏览器控制等）注入 codex 会话；
        // 读取失败在 mcp 侧静默返回空列表，不阻塞会话启动。
        for override_value in crate::mcp::codex_cli_mcp_overrides() {
            command.arg("-c").arg(override_value);
        }
    }
    if kind == AgentRuntimeKind::Pi {
        session_state
            .configure_pi_readiness(command, &record.id)
            .map_err(to_err)?;
    }
    Ok(())
}

fn open_runtime_session_with_yolo(
    record: &SessionRecord,
    pty_state: &PtyManager,
    session_state: &SessionManager,
    yolo: bool,
) -> Result<SessionRecord, String> {
    open_runtime_session_checked(record, pty_state, session_state, yolo, None)
}

fn open_runtime_session_checked(
    record: &SessionRecord,
    pty_state: &PtyManager,
    session_state: &SessionManager,
    yolo: bool,
    launch_models: Option<&runtime::models::Selection>,
) -> Result<SessionRecord, String> {
    let _admission = pty_state.admit_start().map_err(to_err)?;
    worktree_management::verify_start(record, session_state).map_err(to_err)?;
    let kind = standalone_runtime_kind(record)?;
    kind.ensure_available().map_err(to_err)?;
    if matches!(kind, AgentRuntimeKind::DeepSeekHarness | AgentRuntimeKind::ZCode) {
        return Err("此运行时使用原生聊天视图".into());
    }
    if let Some(pty_id) = record.pty_id {
        if pty_state.is_running(pty_id) {
            return Ok(record.clone());
        }
        pty_state.kill(pty_id).map_err(to_err)?;
    }
    pty_state.kill_for_app_session(&record.id).map_err(to_err)?;

    let executable = runtime::resolve_runtime_executable_checked(kind)?;
    let _starting = session_state
        .begin_runtime_start(&record.id)
        .map_err(to_err)?;
    // zcode CLI 独立会话直接进入交互式 TUI；cjs 入口需要 node 直启。
    let mut command: Command = if kind == AgentRuntimeKind::ZCodeCli {
        runtime::zcode::cli_tui_command().map_err(to_err)?
    } else {
        runtime::command_for_path(&executable)
    };
    if kind == AgentRuntimeKind::Codex && !record.codex_storage.is_personal() {
        record.codex_storage.configure(&mut command, false).map_err(to_err)?;
    }
    let runtime_cwd = runtime::external_command_path(std::path::Path::new(&record.cwd));
    if kind == AgentRuntimeKind::Antigravity { runtime_installation::configure_managed_antigravity(&mut command, &executable); }
    command.current_dir(&runtime_cwd);
    command.env("TERM", "xterm-256color");
    session_state
        .configure_runtime_resume(&mut command, record)
        .map_err(to_err)?;
    configure_runtime_hooks(kind, &mut command, record, session_state)?;
        if let Some(mode) = record.cli_launch_mode.as_deref() {
            runtime_launch::configure(&mut command, kind.as_str(), mode).map_err(to_err)?;
        }
        if let Some(models) = launch_models {
            runtime_launch::configure_models(&mut command, kind.as_str(), models).map_err(to_err)?;
        }
    if yolo {
        configure_yolo_runtime_command(kind, &mut command, record, session_state)?;
    }
    let pty_id = pty_state
        .open_agent_program(&command, &record.id, yolo)
        .map_err(to_err)?;
    match session_state.attach_runtime(&record.id, pty_id) {
        Ok(updated) => Ok(updated),
        Err(error) => {
            match pty_state.kill(pty_id) {
                Ok(()) => Err(error.to_string()),
                Err(stop) => Err(format!("保存会话失败：{error}；新终端停止未获确认，保留跟踪并禁止替代启动：{stop}")),
            }
        }
    }
}

/// 单个 claude 会话的创建+启动+初始 prompt 排队：launch_multi 与自动化 Launch 动作共用。
#[allow(clippy::too_many_arguments)]
fn launch_one_session(
    provider: &ProviderConfig,
    key: &str,
    cwd: String,
    yolo: bool,
    auto_mode: bool,
    use_worktree: bool,
    initial_prompt: Option<&str>,
    project_id: Option<String>,
    pty_state: &PtyManager,
    session_state: &SessionManager,
    action_queue: &SessionActionQueue,
) -> Result<SessionRecord, String> {
    let cwd = if project_id.is_some() {
        runtime_project_cwd(Some(cwd), project_id.as_deref(), |id| projects::get(id).map_err(to_err))?
    } else { cwd };
    let options = use_worktree.then(worktree::WorktreeOptions::default);
    let record = worktree_management::create_session(session_state, &cwd, options.as_ref(),
        |id, actual, tree| session_state.create_claude_in(NewSession {
            provider_id: provider.id.clone(), provider_name: provider.name.clone(),
            cwd: actual, yolo, auto_mode, project_id,
        }, id, tree), |_| Ok(()))?;
    let lifecycle = session_state.lifecycle_lock(&record.id);
    let _guard = lifecycle.lock().unwrap();
    let record = session_state.get(&record.id).ok_or_else(|| "会话已删除".to_string())?;
    match open_session(&record, provider, key, false, pty_state, session_state) {
        Ok(started) => {
            if let Some(prompt) = initial_prompt {
                action_queue.enqueue_messages_durable(vec![(started.id.clone(), QueuedMessage::new(prompt.to_owned()))]).map_err(to_err)?;
            }
            Ok(started)
        }
        Err(error) => {
            let _ = session_state.mark_error(&record.id, error.clone());
            Err(error)
        }
    }
}

#[tauri::command(async)]
fn launch_multi(
    provider_id: String,
    cwds: Vec<String>,
    count: u32,
    yolo: bool,
    auto_mode: bool,
    use_worktree: Option<bool>,
    initial_prompt: Option<String>,
    project_id: Option<String>,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
) -> Result<Vec<SessionRecord>, String> {
    if yolo && auto_mode {
        return Err("Auto 模式与 YOLO 模式不能同时启用".to_string());
    }
    let use_worktree = use_worktree.unwrap_or(false);
    // 归属项目必须真实存在，避免前端传入已删除项目产生孤儿分组。
    if let Some(project_id) = project_id.as_deref() {
        if projects::get(project_id).map_err(to_err)?.is_none() {
            return Err(format!("未找到项目: {project_id}"));
        }
    }
    // 初始 Prompt 逐字保留（与广播同规则），仅过滤空白；排队后由
    // SessionStart hook 置位 ready，pty_poll_all 的 flush_ready 自动派发——
    // readiness 是 hook 驱动的，trust 对话框确认前绝不会发出。
    let initial_prompt = initial_prompt.filter(|prompt| !prompt.trim().is_empty());
    if let Some(prompt) = &initial_prompt {
        if prompt.chars().count() > 32_000 {
            return Err("初始 Prompt 不能超过 32000 个字符".to_string());
        }
    }
    let provider = providers::get(&provider_id)
        .map_err(to_err)?
        .ok_or_else(|| format!("未找到 provider: {provider_id}"))?;
    let key = String::new();
    let mut sessions = Vec::new();
    for i in 0..count {
        let cwd = launcher::pick_cwd(&cwds, i as usize)
            .map(str::to_string)
            .or_else(|| dirs::home_dir().map(|path| path.display().to_string()))
            .unwrap_or_else(|| ".".to_string());
        sessions.push(launch_one_session(
            &provider,
            &key,
            cwd,
            yolo,
            auto_mode,
            use_worktree,
            initial_prompt.as_deref(),
            project_id.clone(),
            &pty_state,
            &session_state,
            &action_queue,
        )?);
    }
    Ok(sessions)
}

#[tauri::command]
fn launch_terminal(
    shell: TerminalShell,
    cwd: Option<String>,
    project_id: Option<String>,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
) -> Result<SessionRecord, String> {
    let cwd = runtime_project_cwd(cwd, project_id.as_deref(), |id| projects::get(id).map_err(to_err))?;
    let record = session_state
        .create_terminal(NewTerminalSession {
            shell,
            cwd,
            project_id,
        })
        .map_err(to_err)?;
    let lifecycle = session_state.lifecycle_lock(&record.id);
    let _guard = lifecycle.lock().unwrap();
    let record = session_state.get(&record.id).ok_or_else(|| "会话已删除".to_string())?;
    match open_terminal_session(&record, &pty_state, &session_state) {
        Ok(started) => Ok(started),
        Err(error) => {
            let _ = session_state.mark_error(&record.id, error.clone());
            Err(error)
        }
    }
}

fn runtime_project_cwd(
    cwd: Option<String>,
    project_id: Option<&str>,
    lookup: impl FnOnce(&str) -> Result<Option<projects::Project>, String>,
) -> Result<String, String> {
    let cwd = cwd.filter(|value| !value.trim().is_empty());
    if let Some(id) = project_id {
        let project = lookup(id)?.ok_or_else(|| format!("未找到项目: {id}"))?;
        let cwd = cwd.unwrap_or_else(|| project.path.clone());
        let project_path = std::fs::canonicalize(&project.path).map_err(|error| format!("项目目录不可访问: {error}"))?;
        let cwd_path = std::fs::canonicalize(&cwd).map_err(|error| format!("工作目录不可访问: {error}"))?;
        if !project_path.is_dir() || !cwd_path.is_dir() || !cwd_path.starts_with(&project_path) {
            return Err("项目会话必须使用该项目目录或其子目录".into());
        }
        return Ok(cwd);
    }
    Ok(cwd.or_else(|| dirs::home_dir().map(|path| path.display().to_string())).unwrap_or_else(|| ".".into()))
}

#[tauri::command]
async fn cli_session_model_options(
    runtime_kind: AgentRuntimeKind,
    model: Option<String>,
) -> Result<runtime::models::RuntimeModelOptions, String> {
    blocking_command(move || {
        let selection = runtime::models::Selection { model, reasoning: None };
        runtime::models::cli_options(runtime_kind, &selection).map_err(to_err)
    }).await
}

// Permission and model probing wait for child processes; keep them off the WebView/UI thread.
#[tauri::command(async)]
fn launch_runtime_session(
    runtime_kind: String,
    cwd: Option<String>,
    project_id: Option<String>,
    launch_mode: Option<String>,
    launch_models: Option<runtime::models::Selection>,
    worktree_options: Option<worktree::WorktreeOptions>,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
) -> Result<SessionRecord, String> {
    let mode = runtime_launch::resolve(&runtime_kind, launch_mode.as_deref(), &runtime_preferences::get().map_err(to_err)?.default_launch_modes).map_err(to_err)?;
    let cwd = runtime_project_cwd(cwd, project_id.as_deref(), |id| projects::get(id).map_err(to_err))?;
    let launch_models = launch_models.as_ref().filter(|selection| selection.is_custom());
    if let Some(selection) = launch_models {
        let kind = serde_json::from_value(serde_json::Value::String(runtime_kind.clone())).map_err(to_err)?;
        runtime::models::cli_options(kind, selection).map_err(to_err)?;
    }
    let record = worktree_management::create_session(&session_state, &cwd, worktree_options.as_ref(),
        |id, actual, tree| session_state.create_runtime_in(NewRuntimeSession {
            runtime_kind, cwd: actual, project_id,
        }, id, Some(mode), tree, None), |_| Ok(()))?;
    let lifecycle = session_state.lifecycle_lock(&record.id);
    let _guard = lifecycle.lock().unwrap();
    let record = session_state.get(&record.id).ok_or_else(|| "会话已删除".to_string())?;
    match open_runtime_session_checked(&record, &pty_state, &session_state, false, launch_models) {
        Ok(started) => Ok(started),
        Err(error) => {
            let _ = session_state.mark_error(&record.id, error.clone());
            Err(error)
        }
    }
}

#[tauri::command(async)]
fn create_zcode_session(cwd: String, project_id: Option<String>, worktree_options: Option<worktree::WorktreeOptions>, source_session_id: Option<String>, session_state: State<'_, SessionManager>, native_zcode: State<'_, NativeZCodeSessions>) -> Result<SessionRecord,String> {
    let _lease = runtime_preferences::acquire(AgentRuntimeKind::ZCode).map_err(to_err)?;
    worktree_management::create_chat(&session_state, "zcode", cwd, project_id, worktree_options, source_session_id,
        |record| native_zcode.register(&record.id, &record.cwd))
}
#[tauri::command]
fn zcode_snapshot(session_id:String,native_zcode:State<'_,NativeZCodeSessions>)->Result<ZCodeSnapshot,String> { native_zcode.snapshot(&session_id).map_err(to_err) }
#[tauri::command]
async fn start_zcode_session(app:AppHandle,session_id:String,session_state:State<'_,SessionManager>,native_zcode:State<'_,NativeZCodeSessions>)->Result<ZCodeSnapshot,String> {
    let record=session_state.get(&session_id).ok_or_else(||format!("未找到会话: {session_id}"))?;
    let manager=native_zcode.inner().clone();let sessions=session_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {let lock=sessions.lifecycle_lock(&record.id);let _guard=lock.lock().unwrap();manager.start(app,&sessions,&record)}).await.map_err(to_err)?.map_err(to_err)
}
fn zcode_input_admission(
    sessions: &SessionManager,
    id: &str,
    admit: impl FnOnce() -> anyhow::Result<native_zcode_sessions::PendingZCodeInput>,
) -> anyhow::Result<native_zcode_sessions::PendingZCodeInput> {
    let lifecycle = sessions.lifecycle_lock(id);
    let _guard = lifecycle.lock().unwrap();

    admit()
}

fn send_zcode_message_blocking(sessions: &SessionManager, manager: &NativeZCodeSessions, id: &str, text: &str, attachments: &[String], plan_enabled: bool) -> anyhow::Result<String> {
    let pending = zcode_input_admission(sessions, id, || manager.admit_input(id, text, attachments, plan_enabled))?;
    pending.wait()
}

#[tauri::command]
async fn send_zcode_message(
    session_id: String,
    message: String,
    attachments: Option<Vec<String>>,
    plan_enabled: Option<bool>,
    session_state: State<'_, SessionManager>,
    native_zcode: State<'_, NativeZCodeSessions>,
) -> Result<String, String> {
    let manager = native_zcode.inner().clone();
    let sessions = session_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        send_zcode_message_blocking(&sessions, &manager, &session_id, &message, &attachments.unwrap_or_default(), plan_enabled.unwrap_or(false))
    })
    .await
    .map_err(to_err)?
    .map_err(to_err)
}
#[tauri::command]
async fn edit_zcode_message(session_id: String, row_id: u64, entity_id: String, message: String, session_state: State<'_, SessionManager>, native_zcode: State<'_, NativeZCodeSessions>) -> Result<String, String> {
    let manager = native_zcode.inner().clone();
    let sessions = session_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let pending = zcode_input_admission(&sessions, &session_id, || manager.admit_edit(&session_id, row_id, &entity_id, &message))?;
        pending.wait()
    }).await.map_err(to_err)?.map_err(to_err)
}
#[tauri::command]
async fn zcode_slash_command(
    session_id: String,
    kind: String,
    text: Option<String>,
    display_text: Option<String>,
    native_zcode: State<'_, NativeZCodeSessions>,
) -> Result<(), String> {
    let manager = native_zcode.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.slash_command(&session_id, &kind, text.as_deref(), display_text.as_deref())
    })
    .await
    .map_err(to_err)?
    .map_err(to_err)
}

#[tauri::command]
async fn zcode_composer_catalog(session_id:String,native_zcode:State<'_,NativeZCodeSessions>)->Result<serde_json::Value,String> {
    let manager=native_zcode.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.composer_catalog(&session_id)).await.map_err(to_err)?.map_err(to_err)
}
#[tauri::command]
fn zcode_attachment_info(session_id:String,paths:Vec<String>,native_zcode:State<'_,NativeZCodeSessions>)->Result<Vec<serde_json::Value>,String> {native_zcode.attachment_info(&session_id,&paths).map_err(to_err)}
#[tauri::command]
async fn set_zcode_model(session_id:String,model_id:String,native_zcode:State<'_,NativeZCodeSessions>)->Result<ZCodeSnapshot,String> {
    let manager=native_zcode.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.set_model(&session_id,&model_id)).await.map_err(to_err)?.map_err(to_err)
}
#[tauri::command]
async fn set_zcode_permission_mode(session_id:String,mode:String,native_zcode:State<'_,NativeZCodeSessions>)->Result<ZCodeSnapshot,String> {
    let manager=native_zcode.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.set_permission_mode(&session_id,&mode)).await.map_err(to_err)?.map_err(to_err)
}
#[tauri::command]
async fn zcode_queue_action(
    session_id: String,
    queue_item_id: Option<String>,
    op: Option<String>,
    new_text: Option<String>,
    native_zcode: State<'_, NativeZCodeSessions>,
) -> Result<ZCodeSnapshot, String> {
    let manager = native_zcode.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.queue_action_op(&session_id, queue_item_id.as_deref(), op.as_deref(), new_text.as_deref())
    })
    .await
    .map_err(to_err)?
    .map_err(to_err)
}

#[tauri::command]
fn recover_zcode_queue_input(
    session_id: String,
    queue_item_id: String,
    discard: Option<bool>,
    native_zcode: State<'_, NativeZCodeSessions>,
) -> Result<serde_json::Value, String> {
    native_zcode
        .recover_queue_input(&session_id, &queue_item_id, discard.unwrap_or(false))
        .map_err(to_err)
}
#[tauri::command]
fn answer_zcode_permission(session_id:String,request_id:String,allow:bool,native_zcode:State<'_,NativeZCodeSessions>)->Result<(),String> {native_zcode.answer(&session_id,&request_id,allow).map_err(to_err)}
#[tauri::command]
fn cancel_zcode_turn(session_id:String,native_zcode:State<'_,NativeZCodeSessions>)->Result<bool,String> {native_zcode.cancel(&session_id).map_err(to_err)}

#[tauri::command(async)]
fn create_deepseek_harness_session(
    cwd: String,
    project_id: Option<String>, worktree_options: Option<worktree::WorktreeOptions>, source_session_id: Option<String>,
    session_state: State<'_, SessionManager>,
    native_acp: State<'_, NativeAcpSessions>,
) -> Result<SessionRecord, String> {
    AgentRuntimeKind::DeepSeekHarness.ensure_available().map_err(to_err)?;
    worktree_management::create_chat(&session_state, "deepseek_harness", cwd, project_id, worktree_options, source_session_id,
        |record| native_acp.register(&record.id, &record.cwd))
}

#[tauri::command]
fn deepseek_harness_snapshot(
    session_id: String,
    native_acp: State<'_, NativeAcpSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    native_acp.snapshot(&session_id).map_err(to_err)
}

#[tauri::command]
async fn start_deepseek_harness_session(
    app: AppHandle,
    session_id: String,
    session_state: State<'_, SessionManager>,
    native_acp: State<'_, NativeAcpSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let record = session_state
        .get(&session_id)
        .ok_or_else(|| format!("未找到会话: {session_id}"))?;
    if !sessions::is_standalone_deepseek_harness(&record) {
        return Err("会话不是独立 DeepSeek Harness ACP 会话".into());
    }
    let app = app.clone();
    let session_state = session_state.inner().clone();
    let native_acp = native_acp.inner().clone();
    tauri::async_runtime::spawn_blocking(move || { let lifecycle = session_state.lifecycle_lock(&record.id); let _guard = lifecycle.lock().unwrap();  native_acp.start(app, &session_state, &record) })
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
async fn set_deepseek_harness_model(
    session_id: String,
    value: String,
    config_id: Option<String>,
    native_acp: State<'_, NativeAcpSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let native_acp = native_acp.inner().clone();
    tauri::async_runtime::spawn_blocking(move || native_acp.set_config(&session_id, config_id.as_deref().unwrap_or("model"), &value))
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
async fn control_deepseek_harness_session(
    app: AppHandle, session_id: String, action: String, value: String,
    native_acp: State<'_, NativeAcpSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let native_acp = native_acp.inner().clone();
    tauri::async_runtime::spawn_blocking(move || native_acp.control(&app, &session_id, &action, &value))
        .await.map_err(to_err)?.map_err(to_err)
}

#[tauri::command]
fn send_deepseek_harness_message(
    app: AppHandle,
    session_id: String,
    message: String,
    attachments: Option<Vec<String>>,
    session_state: State<'_, SessionManager>,
    native_acp: State<'_, NativeAcpSessions>,
) -> Result<(), String> {
    let lifecycle = session_state.lifecycle_lock(&session_id);
    let _guard = lifecycle.lock().unwrap();

    native_acp
        .send_message_with_attachments(app, &session_state, &session_id, &message, &attachments.unwrap_or_default())
        .map_err(to_err)
}

#[tauri::command]
fn answer_deepseek_harness_permission(
    session_id: String,
    request_id: String,
    allow: bool,
    native_acp: State<'_, NativeAcpSessions>,
) -> Result<(), String> {
    native_acp
        .answer_permission(&session_id, &request_id, allow)
        .map_err(to_err)
}

#[tauri::command]
fn cancel_deepseek_harness_turn(
    session_id: String,
    native_acp: State<'_, NativeAcpSessions>,
) -> Result<bool, String> {
    native_acp.cancel_turn(&session_id).map_err(to_err)
}

#[tauri::command(async)]
fn create_claude_chat_session(
    cwd: String,
    project_id: Option<String>, worktree_options: Option<worktree::WorktreeOptions>, source_session_id: Option<String>,
    session_state: State<'_, SessionManager>,
    native_claude: State<'_, NativeClaudeSessions>,
) -> Result<SessionRecord, String> {
    AgentRuntimeKind::ClaudeChat.ensure_available().map_err(to_err)?;
    worktree_management::create_chat(&session_state, "claude_chat", cwd, project_id, worktree_options, source_session_id,
        |record| native_claude.0.register(&record.id, &record.cwd))
}

#[tauri::command]
fn claude_chat_snapshot(
    session_id: String,
    native_claude: State<'_, NativeClaudeSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    native_claude.0.snapshot(&session_id).map_err(to_err)
}

#[tauri::command]
async fn start_claude_chat_session(
    app: AppHandle,
    session_id: String,
    session_state: State<'_, SessionManager>,
    native_claude: State<'_, NativeClaudeSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let record = session_state
        .get(&session_id)
        .ok_or_else(|| format!("未找到会话: {session_id}"))?;
    if !sessions::is_standalone_claude_chat(&record) {
        return Err("会话不是独立 Claude Code Chat ACP 会话".into());
    }
    let app = app.clone();
    let session_state = session_state.inner().clone();
    let native_claude = native_claude.inner().clone();
    tauri::async_runtime::spawn_blocking(move || { let lifecycle = session_state.lifecycle_lock(&record.id); let _guard = lifecycle.lock().unwrap();  native_claude.0.start(app, &session_state, &record) })
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
async fn set_claude_chat_config(
    session_id: String,
    value: String,
    config_id: Option<String>,
    native_claude: State<'_, NativeClaudeSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let native_claude = native_claude.inner().clone();
    tauri::async_runtime::spawn_blocking(move || native_claude.0.set_config(&session_id, config_id.as_deref().unwrap_or("model"), &value))
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
fn send_claude_chat_message(
    app: AppHandle,
    session_id: String,
    message: String,
    attachments: Option<Vec<String>>,
    session_state: State<'_, SessionManager>,
    native_claude: State<'_, NativeClaudeSessions>,
) -> Result<(), String> {
    let lifecycle = session_state.lifecycle_lock(&session_id);
    let _guard = lifecycle.lock().unwrap();

    native_claude
        .0
        .send_message_with_attachments(app, &session_state, &session_id, &message, &attachments.unwrap_or_default())
        .map_err(to_err)
}

#[tauri::command]
fn answer_claude_chat_permission(
    session_id: String,
    request_id: String,
    allow: bool,
    native_claude: State<'_, NativeClaudeSessions>,
) -> Result<(), String> {
    native_claude
        .0
        .answer_permission(&session_id, &request_id, allow)
        .map_err(to_err)
}

#[tauri::command]
fn cancel_claude_chat_turn(
    session_id: String,
    native_claude: State<'_, NativeClaudeSessions>,
) -> Result<bool, String> {
    native_claude.0.cancel_turn(&session_id).map_err(to_err)
}

#[tauri::command(async)]
fn create_kimi_chat_session(
    cwd: String,
    project_id: Option<String>, worktree_options: Option<worktree::WorktreeOptions>, source_session_id: Option<String>,
    session_state: State<'_, SessionManager>,
    native_kimi: State<'_, NativeKimiSessions>,
) -> Result<SessionRecord, String> {
    // kimi_chat 原生聊天持独立启停开关；探测/升级仍复用 kimi_code CLI。
    AgentRuntimeKind::KimiChat.ensure_available().map_err(to_err)?;
    worktree_management::create_chat(&session_state, "kimi_chat", cwd, project_id, worktree_options, source_session_id,
        |record| native_kimi.0.register(&record.id, &record.cwd))
}

#[tauri::command]
fn kimi_chat_snapshot(
    session_id: String,
    native_kimi: State<'_, NativeKimiSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    native_kimi.0.snapshot(&session_id).map_err(to_err)
}

#[tauri::command]
async fn start_kimi_chat_session(
    app: AppHandle,
    session_id: String,
    session_state: State<'_, SessionManager>,
    native_kimi: State<'_, NativeKimiSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let record = session_state
        .get(&session_id)
        .ok_or_else(|| format!("未找到会话: {session_id}"))?;
    if !sessions::is_standalone_kimi_chat(&record) {
        return Err("会话不是独立 Kimi Code Chat ACP 会话".into());
    }
    let app = app.clone();
    let session_state = session_state.inner().clone();
    let native_kimi = native_kimi.inner().clone();
    tauri::async_runtime::spawn_blocking(move || { let lifecycle = session_state.lifecycle_lock(&record.id); let _guard = lifecycle.lock().unwrap();  native_kimi.0.start(app, &session_state, &record) })
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
async fn set_kimi_chat_config(
    session_id: String,
    value: String,
    config_id: Option<String>,
    native_kimi: State<'_, NativeKimiSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let native_kimi = native_kimi.inner().clone();
    tauri::async_runtime::spawn_blocking(move || native_kimi.0.set_config(&session_id, config_id.as_deref().unwrap_or("model"), &value))
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
fn send_kimi_chat_message(
    app: AppHandle,
    session_id: String,
    message: String,
    attachments: Option<Vec<String>>,
    session_state: State<'_, SessionManager>,
    native_kimi: State<'_, NativeKimiSessions>,
) -> Result<(), String> {
    let lifecycle = session_state.lifecycle_lock(&session_id);
    let _guard = lifecycle.lock().unwrap();

    native_kimi
        .0
        .send_message_with_attachments(app, &session_state, &session_id, &message, &attachments.unwrap_or_default())
        .map_err(to_err)
}

#[tauri::command]
fn answer_kimi_chat_permission(
    session_id: String,
    request_id: String,
    allow: bool,
    native_kimi: State<'_, NativeKimiSessions>,
) -> Result<(), String> {
    native_kimi
        .0
        .answer_permission(&session_id, &request_id, allow)
        .map_err(to_err)
}

#[tauri::command]
fn cancel_kimi_chat_turn(
    session_id: String,
    native_kimi: State<'_, NativeKimiSessions>,
) -> Result<bool, String> {
    native_kimi.0.cancel_turn(&session_id).map_err(to_err)
}

#[tauri::command(async)]
fn create_opencode_chat_session(
    cwd: String,
    project_id: Option<String>, worktree_options: Option<worktree::WorktreeOptions>, source_session_id: Option<String>,
    session_state: State<'_, SessionManager>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
) -> Result<SessionRecord, String> {
    // opencode_chat 原生聊天持独立启停开关；探测/升级仍复用 opencode CLI。
    AgentRuntimeKind::OpenCodeChat.ensure_available().map_err(to_err)?;
    worktree_management::create_chat(&session_state, "opencode_chat", cwd, project_id, worktree_options, source_session_id,
        |record| native_opencode.0.register(&record.id, &record.cwd))
}

#[tauri::command]
fn opencode_chat_snapshot(
    session_id: String,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    native_opencode.0.snapshot(&session_id).map_err(to_err)
}

#[tauri::command]
async fn start_opencode_chat_session(
    app: AppHandle,
    session_id: String,
    session_state: State<'_, SessionManager>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let record = session_state
        .get(&session_id)
        .ok_or_else(|| format!("未找到会话: {session_id}"))?;
    if !sessions::is_standalone_opencode_chat(&record) {
        return Err("会话不是独立 OpenCode Chat ACP 会话".into());
    }
    let app = app.clone();
    let session_state = session_state.inner().clone();
    let native_opencode = native_opencode.inner().clone();
    tauri::async_runtime::spawn_blocking(move || { let lifecycle = session_state.lifecycle_lock(&record.id); let _guard = lifecycle.lock().unwrap();  native_opencode.0.start(app, &session_state, &record) })
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
async fn set_opencode_chat_config(
    session_id: String,
    value: String,
    config_id: Option<String>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let native_opencode = native_opencode.inner().clone();
    tauri::async_runtime::spawn_blocking(move || native_opencode.0.set_config(&session_id, config_id.as_deref().unwrap_or("model"), &value))
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
fn send_opencode_chat_message(
    app: AppHandle,
    session_id: String,
    message: String,
    attachments: Option<Vec<String>>,
    session_state: State<'_, SessionManager>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
) -> Result<(), String> {
    let lifecycle = session_state.lifecycle_lock(&session_id);
    let _guard = lifecycle.lock().unwrap();

    native_opencode
        .0
        .send_message_with_attachments(app, &session_state, &session_id, &message, &attachments.unwrap_or_default())
        .map_err(to_err)
}

#[tauri::command]
fn answer_opencode_chat_permission(
    session_id: String,
    request_id: String,
    allow: bool,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
) -> Result<(), String> {
    native_opencode
        .0
        .answer_permission(&session_id, &request_id, allow)
        .map_err(to_err)
}

#[tauri::command]
fn cancel_opencode_chat_turn(
    session_id: String,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
) -> Result<bool, String> {
    native_opencode.0.cancel_turn(&session_id).map_err(to_err)
}

#[tauri::command(async)]
fn create_codex_chat_session(
    cwd: String,
    project_id: Option<String>, worktree_options: Option<worktree::WorktreeOptions>, source_session_id: Option<String>,
    session_state: State<'_, SessionManager>,
    native_codex: State<'_, NativeCodexChatSessions>,
) -> Result<SessionRecord, String> {
    // codex_chat 原生聊天持独立启停开关；适配器仍需本机 codex CLI 已登录。
    AgentRuntimeKind::CodexChat.ensure_available().map_err(to_err)?;
    worktree_management::create_chat(&session_state, "codex_chat", cwd, project_id, worktree_options, source_session_id,
        |record| native_codex.0.register(&record.id, &record.cwd))
}

#[tauri::command]
fn codex_chat_snapshot(
    session_id: String,
    native_codex: State<'_, NativeCodexChatSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    native_codex.0.snapshot(&session_id).map_err(to_err)
}

#[tauri::command]
async fn start_codex_chat_session(
    app: AppHandle,
    session_id: String,
    session_state: State<'_, SessionManager>,
    native_codex: State<'_, NativeCodexChatSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let record = session_state
        .get(&session_id)
        .ok_or_else(|| format!("未找到会话: {session_id}"))?;
    if !sessions::is_standalone_codex_chat(&record) {
        return Err("会话不是独立 Codex Chat ACP 会话".into());
    }
    let app = app.clone();
    let session_state = session_state.inner().clone();
    let native_codex = native_codex.inner().clone();
    tauri::async_runtime::spawn_blocking(move || { let lifecycle = session_state.lifecycle_lock(&record.id); let _guard = lifecycle.lock().unwrap();  native_codex.0.start(app, &session_state, &record) })
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
async fn set_codex_chat_config(
    session_id: String,
    value: String,
    config_id: Option<String>,
    native_codex: State<'_, NativeCodexChatSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let native_codex = native_codex.inner().clone();
    tauri::async_runtime::spawn_blocking(move || native_codex.0.set_config(&session_id, config_id.as_deref().unwrap_or("model"), &value))
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
async fn send_codex_chat_message(
    app: AppHandle,
    session_id: String,
    message: String,
    attachments: Option<Vec<String>>,
    plugins: Option<Vec<String>>,
    session_state: State<'_, SessionManager>,
    native_codex: State<'_, NativeCodexChatSessions>,
) -> Result<(), String> {
    let manager = native_codex.0.clone();
    let sessions = session_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || { let lifecycle = sessions.lifecycle_lock(&session_id); let _guard = lifecycle.lock().unwrap();  manager.send_codex_message_with_plugins(app, &sessions, &session_id, &message, &attachments.unwrap_or_default(), &plugins.unwrap_or_default()) })
        .await.map_err(to_err)?.map_err(to_err)
}

#[tauri::command]
async fn get_codex_chat_plugins(session_id: String, native_codex: State<'_, NativeCodexChatSessions>) -> Result<serde_json::Value, String> {
    let manager = native_codex.0.clone();
    tauri::async_runtime::spawn_blocking(move || manager.codex_plugins(&session_id)).await.map_err(to_err)?.map_err(to_err)
}

#[tauri::command]
fn control_codex_chat_goal(
    app: AppHandle,
    session_id: String,
    action: String,
    objective: Option<String>,
    native_codex: State<'_, NativeCodexChatSessions>,
) -> Result<(), String> {
    native_codex.0.control_codex_goal(app, &session_id, &action, objective.as_deref()).map_err(to_err)
}

#[tauri::command]
fn answer_codex_chat_permission(
    session_id: String,
    request_id: String,
    allow: bool,
    native_codex: State<'_, NativeCodexChatSessions>,
) -> Result<(), String> {
    native_codex
        .0
        .answer_permission(&session_id, &request_id, allow)
        .map_err(to_err)
}

#[tauri::command]
fn cancel_codex_chat_turn(
    session_id: String,
    native_codex: State<'_, NativeCodexChatSessions>,
) -> Result<bool, String> {
    native_codex.0.cancel_turn(&session_id).map_err(to_err)
}

#[tauri::command(async)]
fn create_pi_chat_session(
    cwd: String,
    project_id: Option<String>, worktree_options: Option<worktree::WorktreeOptions>, source_session_id: Option<String>,
    session_state: State<'_, SessionManager>,
    native_pi: State<'_, NativePiSessions>,
) -> Result<SessionRecord, String> {
    // pi_chat 原生聊天持独立启停开关；探测/升级仍复用 pi CLI。
    AgentRuntimeKind::PiChat.ensure_available().map_err(to_err)?;
    worktree_management::create_chat(&session_state, "pi_chat", cwd, project_id, worktree_options, source_session_id,
        |record| native_pi.register(&record.id, &record.cwd))
}

#[tauri::command]
fn pi_chat_snapshot(
    session_id: String,
    native_pi: State<'_, NativePiSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    native_pi.snapshot(&session_id).map_err(to_err)
}

#[tauri::command]
async fn start_pi_chat_session(
    app: AppHandle,
    session_id: String,
    session_state: State<'_, SessionManager>,
    native_pi: State<'_, NativePiSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let record = session_state
        .get(&session_id)
        .ok_or_else(|| format!("未找到会话: {session_id}"))?;
    if !sessions::is_standalone_pi_chat(&record) {
        return Err("会话不是独立 Pi Chat 会话".into());
    }
    let app = app.clone();
    let session_state = session_state.inner().clone();
    let native_pi = native_pi.inner().clone();
    tauri::async_runtime::spawn_blocking(move || { let lifecycle = session_state.lifecycle_lock(&record.id); let _guard = lifecycle.lock().unwrap();  native_pi.start(app, &session_state, &record) })
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
async fn set_pi_chat_config(
    session_id: String,
    value: String,
    config_id: Option<String>,
    native_pi: State<'_, NativePiSessions>,
) -> Result<HarnessSessionSnapshot, String> {
    let native_pi = native_pi.inner().clone();
    tauri::async_runtime::spawn_blocking(move || native_pi.set_config(&session_id, config_id.as_deref().unwrap_or("model"), &value))
        .await
        .map_err(to_err)?
        .map_err(to_err)
}

#[tauri::command]
fn send_pi_chat_message(
    app: AppHandle,
    session_id: String,
    message: String,
    attachments: Option<Vec<String>>,
    session_state: State<'_, SessionManager>,
    native_pi: State<'_, NativePiSessions>,
) -> Result<(), String> {
    let lifecycle = session_state.lifecycle_lock(&session_id);
    let _guard = lifecycle.lock().unwrap();

    native_pi
        .send_message_with_attachments(app, &session_state, &session_id, &message, &attachments.unwrap_or_default())
        .map_err(to_err)
}

#[tauri::command]
fn answer_pi_chat_permission(
    session_id: String,
    request_id: String,
    allow: bool,
    native_pi: State<'_, NativePiSessions>,
) -> Result<(), String> {
    native_pi
        .answer_permission(&session_id, &request_id, allow)
        .map_err(to_err)
}

#[tauri::command]
fn cancel_pi_chat_turn(
    session_id: String,
    native_pi: State<'_, NativePiSessions>,
) -> Result<bool, String> {
    native_pi.cancel_turn(&session_id).map_err(to_err)
}

#[tauri::command]
async fn list_sessions(
    app: AppHandle,
    state: State<'_, SessionManager>,
) -> Result<Vec<SessionRecord>, String> {
    let state = state.inner().clone();
    blocking_command(move || {
        state.ingest_events().map_err(to_err)?;
        flush_title_summaries(&app, &state);
        Ok(state.list())
    }).await
}

#[tauri::command]
async fn list_archived_sessions(
    app: AppHandle,
    state: State<'_, SessionManager>,
) -> Result<Vec<SessionRecord>, String> {
    let state = state.inner().clone();
    blocking_command(move || {
        state.ingest_events().map_err(to_err)?;
        flush_title_summaries(&app, &state);
        Ok(state.list_archived())
    }).await
}

#[tauri::command]
async fn session_snapshot(app: AppHandle, state: State<'_, SessionManager>) -> Result<Vec<SessionRecord>, String> {
    let state = state.inner().clone();
    blocking_command(move || {
        flush_title_summaries(&app, &state);
        Ok(state.list())
    }).await
}

/// 全部会话的累计 token 用量（增量解析 transcript；前端低频轮询）。
#[tauri::command]
async fn session_usages(
    session_state: State<'_, SessionManager>,
    usage_state: State<'_, UsageTracker>,
) -> Result<HashMap<String, SessionUsage>, String> {
    let session_state = session_state.inner().clone();
    let usage_state = usage_state.inner().clone();
    blocking_command(move || Ok(usage_state.usage_batch(&session_state.list()))).await
}

#[tauri::command]
async fn session_telemetry(
    session_ids: Option<Vec<String>>,
    session_state: State<'_, SessionManager>,
    pty_state: State<'_, PtyManager>,
    usage_state: State<'_, UsageTracker>,
) -> Result<Vec<RuntimeTelemetrySnapshot>, String> {
    let session_state = session_state.inner().clone();
    let pty_state = pty_state.inner().clone();
    let usage_state = usage_state.inner().clone();
    blocking_command(move || {
        session_state.ingest_events().map_err(to_err)?;
        let requested = session_ids.map(|ids| ids.into_iter().collect::<HashSet<_>>());
        let sessions = session_state
            .list()
            .into_iter()
            .filter(|session| {
                requested
                    .as_ref()
                    .map_or(true, |ids| ids.contains(&session.id))
            })
            .collect::<Vec<_>>();
        Ok(telemetry::snapshot_batch(
            &sessions,
            &pty_state,
            &usage_state,
        ))
    }).await
}

/// 历史会话内容回看：transcript 尾部 200 条消息（user/assistant/tool 摘要）。
#[tauri::command]
async fn session_transcript(
    app: AppHandle,
    session_id: String,
    session_state: State<'_, SessionManager>,
) -> Result<Vec<TranscriptMessage>, String> {
    let record = session_state
        .get(&session_id)
        .ok_or_else(|| format!("未找到会话: {session_id}"))?;
    let sessions = session_state.inner().clone();
    blocking_command(move || {
        let result = match record.agent_runtime_kind.as_deref() {
            Some("claude_chat") => app.state::<NativeClaudeSessions>().0.history(&record.id),
            Some("kimi_chat") => app.state::<NativeKimiSessions>().0.history(&record.id),
            Some("codex_chat") => app.state::<NativeCodexChatSessions>().0.history(&record.id),
            Some("opencode_chat") => app.state::<NativeOpenCodeChatSessions>().0.history(&record.id),
            Some("deepseek_harness") => app.state::<NativeAcpSessions>().history(&record.id),
            Some("pi_chat") => app.state::<NativePiSessions>().history(&record.id),
            Some("zcode") => app.state::<NativeZCodeSessions>().history(&record.id),
            Some("zcode_cli") if record.native_zcode_cli => app.state::<NativeZCodeSessions>().history(&record.id),
            _ => native_cli_history::read(&record, &sessions),
        };
        result.map_err(to_err)
    }).await
}

#[tauri::command]
async fn resume_session(
    app: AppHandle,
    session_id: String,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    native_acp: State<'_, NativeAcpSessions>,
    native_zcode: State<'_, NativeZCodeSessions>,
    native_claude: State<'_, NativeClaudeSessions>,
    native_kimi: State<'_, NativeKimiSessions>,
    native_codex: State<'_, NativeCodexChatSessions>,
    native_pi: State<'_, NativePiSessions>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
) -> Result<SessionRecord, String> {
    let pty_state = pty_state.inner().clone();
    let session_state = session_state.inner().clone();
    let native_acp = native_acp.inner().clone();
    let native_zcode = native_zcode.inner().clone();
    let native_claude = native_claude.inner().clone();
    let native_kimi = native_kimi.inner().clone();
    let native_codex = native_codex.inner().clone();
    let native_pi = native_pi.inner().clone();
    let native_opencode = native_opencode.inner().clone();
    // ACP 初始化和恢复可能等待子进程；不得阻塞 Tauri 窗口线程。
    tauri::async_runtime::spawn_blocking(move || {
        let lifecycle = session_state.lifecycle_lock(&session_id);
        let _lifecycle = lifecycle.lock().unwrap();
        session_state.ingest_events().map_err(to_err)?;
        let record = session_state
            .get(&session_id)
            .ok_or_else(|| format!("未找到会话: {session_id}"))?;

        if record.retired_agent_runtime {
            return Err("该历史会话的运行时已退役".into());
        }
        if sessions::is_standalone_zcode(&record) {
            native_zcode.start(app, &session_state, &record).map_err(to_err)?;
            return session_state.get(&session_id).ok_or_else(|| "ZCode Desktop 会话已删除".into());
        }
        if sessions::is_standalone_deepseek_harness(&record) {
            return match native_acp.start(app, &session_state, &record) {
                Ok(_) => session_state.get(&session_id).ok_or_else(|| format!("未找到会话: {session_id}")),
                Err(error) => {
                    let message = to_err(error);
                    let _ = session_state.mark_error(&record.id, message.clone());
                    Err(message)
                }
            };
        }
        if sessions::is_standalone_claude_chat(&record) {
            return match native_claude.0.start(app, &session_state, &record) {
                Ok(_) => session_state.get(&session_id).ok_or_else(|| format!("未找到会话: {session_id}")),
                Err(error) => {
                    let message = to_err(error);
                    let _ = session_state.mark_error(&record.id, message.clone());
                    Err(message)
                }
            };
        }
        if sessions::is_standalone_kimi_chat(&record) {
            return match native_kimi.0.start(app, &session_state, &record) {
                Ok(_) => session_state.get(&session_id).ok_or_else(|| format!("未找到会话: {session_id}")),
                Err(error) => {
                    let message = to_err(error);
                    let _ = session_state.mark_error(&record.id, message.clone());
                    Err(message)
                }
            };
        }
        if sessions::is_standalone_codex_chat(&record) {
            return match native_codex.0.start(app, &session_state, &record) {
                Ok(_) => session_state.get(&session_id).ok_or_else(|| format!("未找到会话: {session_id}")),
                Err(error) => {
                    let message = to_err(error);
                    let _ = session_state.mark_error(&record.id, message.clone());
                    Err(message)
                }
            };
        }
        if sessions::is_standalone_opencode_chat(&record) {
            return match native_opencode.0.start(app, &session_state, &record) {
                Ok(_) => session_state.get(&session_id).ok_or_else(|| format!("未找到会话: {session_id}")),
                Err(error) => {
                    let message = to_err(error);
                    let _ = session_state.mark_error(&record.id, message.clone());
                    Err(message)
                }
            };
        }
        if sessions::is_standalone_pi_chat(&record) {
            return match native_pi.start(app, &session_state, &record) {
                Ok(_) => session_state.get(&session_id).ok_or_else(|| format!("未找到会话: {session_id}")),
                Err(error) => {
                    let message = to_err(error);
                    let _ = session_state.mark_error(&record.id, message.clone());
                    Err(message)
                }
            };
        }
        if matches!(record.agent_runtime_kind.as_deref(), Some("oh_my_pi" | "minimax_code")) {
            return Err("该 CLI 已移除，历史会话不能启动或恢复".to_string());
        }
        if record.kind == SessionKind::Terminal {
            let opened = if record.agent_runtime_kind.is_some() {
                open_runtime_session(&record, &pty_state, &session_state)
            } else {
                open_terminal_session(&record, &pty_state, &session_state)
            };
            return match opened {
                Ok(started) => Ok(started),
                Err(error) => {
                    let _ = session_state.mark_error(&record.id, error.clone());
                    Err(error)
                }
            };
        }
        let provider = providers::get(&record.provider_id)
            .map_err(to_err)?
            .ok_or_else(|| format!("未找到 provider: {}", record.provider_id))?;
        let key = String::new();
        match open_session(&record, &provider, &key, true, &pty_state, &session_state) {
            Ok(started) => Ok(started),
            Err(error) => {
                let _ = session_state.mark_error(&record.id, error.clone());
                Err(error)
            }
        }
    }).await.map_err(to_err)?
}

#[tauri::command]
fn rename_session(
    session_id: String,
    title: String,
    state: State<'_, SessionManager>,
) -> Result<SessionRecord, String> {
    state.rename(&session_id, &title).map_err(to_err)
}

fn stop_zcode_session_blocking<R: tauri::Runtime>(app: &AppHandle<R>, id: &str, sessions: &SessionManager, manager: &NativeZCodeSessions) -> Result<SessionRecord, String> {
    let lifecycle = sessions.lifecycle_lock(id);
    let _guard = lifecycle.lock().unwrap();
    let record = sessions.get(id).ok_or_else(|| "会话已删除".to_string())?;
    if !sessions::is_standalone_zcode(&record) { return Err("会话 Runtime 已变化".into()); }
    manager.stop(id, sessions, app).map_err(to_err)
}

#[tauri::command]
fn stop_session(
    session_id: String,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
    native_acp: State<'_, NativeAcpSessions>,
    native_zcode: State<'_, NativeZCodeSessions>,
    native_claude: State<'_, NativeClaudeSessions>,
    native_kimi: State<'_, NativeKimiSessions>,
    native_codex: State<'_, NativeCodexChatSessions>,
    native_pi: State<'_, NativePiSessions>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
    app: AppHandle,
) -> Result<SessionRecord, String> {
    if session_state.get(&session_id).is_some_and(|record| sessions::is_standalone_zcode(&record)) {
        return stop_zcode_session_blocking(&app, &session_id, &session_state, &native_zcode);
    }
    let lifecycle = session_state.lifecycle_lock(&session_id);
    let _lifecycle = lifecycle.lock().unwrap();
    if session_state.get(&session_id).is_some_and(|record| sessions::is_standalone_deepseek_harness(&record)) {
        return native_acp.stop(&session_id, &session_state, &app).map_err(to_err);
    }
    if session_state.get(&session_id).is_some_and(|record| sessions::is_standalone_zcode(&record)) {
        return native_zcode.stop(&session_id, &session_state, &app).map_err(to_err);
    }
    if session_state.get(&session_id).is_some_and(|record| sessions::is_standalone_claude_chat(&record)) {
        return native_claude.0.stop(&session_id, &session_state, &app).map_err(to_err);
    }
    if session_state.get(&session_id).is_some_and(|record| sessions::is_standalone_kimi_chat(&record)) {
        return native_kimi.0.stop(&session_id, &session_state, &app).map_err(to_err);
    }
    if session_state.get(&session_id).is_some_and(|record| sessions::is_standalone_codex_chat(&record)) {
        return native_codex.0.stop(&session_id, &session_state, &app).map_err(to_err);
    }
    if session_state.get(&session_id).is_some_and(|record| sessions::is_standalone_opencode_chat(&record)) {
        return native_opencode.0.stop(&session_id, &session_state, &app).map_err(to_err);
    }
    if session_state.get(&session_id).is_some_and(|record| sessions::is_standalone_pi_chat(&record)) {
        return native_pi.stop(&session_id, &session_state, &app).map_err(to_err);
    }
    detach_session_runtime(&session_id, &pty_state, &session_state, &action_queue)?;
    session_state.mark_stopped(&session_id).map_err(to_err)
}

#[tauri::command(async)]
fn archive_session(
    session_id: String,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
    native_acp: State<'_, NativeAcpSessions>,
    native_zcode: State<'_, NativeZCodeSessions>,
    native_claude: State<'_, NativeClaudeSessions>,
    native_kimi: State<'_, NativeKimiSessions>,
    native_codex: State<'_, NativeCodexChatSessions>,
    native_pi: State<'_, NativePiSessions>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
    app: AppHandle,
) -> Result<SessionRecord, String> {
    let lifecycle = session_state.lifecycle_lock(&session_id);
    let _lifecycle = lifecycle.lock().unwrap();
    let archived = (|| -> Result<SessionRecord, String> {
    let record = detach_session_runtime(&session_id, &pty_state, &session_state, &action_queue)?;
    if sessions::is_standalone_zcode(&record) { native_zcode.stop(&session_id,&session_state,&app).map_err(to_err)?; return session_state.archive(&session_id).map_err(to_err); }
    if sessions::is_standalone_deepseek_harness(&record) {
        return native_acp.archive(&session_id, &session_state, &app).map_err(to_err);
    }
    if sessions::is_standalone_claude_chat(&record) {
        return native_claude.0.archive(&session_id, &session_state, &app).map_err(to_err);
    }
    if sessions::is_standalone_kimi_chat(&record) {
        return native_kimi.0.archive(&session_id, &session_state, &app).map_err(to_err);
    }
    if sessions::is_standalone_codex_chat(&record) {
        return native_codex.0.archive(&session_id, &session_state, &app).map_err(to_err);
    }
    if sessions::is_standalone_opencode_chat(&record) {
        return native_opencode.0.archive(&session_id, &session_state, &app).map_err(to_err);
    }
    if sessions::is_standalone_pi_chat(&record) {
        native_pi.stop(&session_id, &session_state, &app).map_err(to_err)?;
        return session_state.archive(&session_id).map_err(to_err);
    }
    if record.pty_id.is_some() {
        session_state.mark_stopped(&session_id).map_err(to_err)?;
    }
    session_state.archive(&session_id).map_err(to_err)
    })()?;
    worktree_management::after_archive(&app, &session_state, &archived)?;
    Ok(archived)
}

#[tauri::command]
fn restore_archived_session(
    session_id: String,
    session_state: State<'_, SessionManager>,
) -> Result<SessionRecord, String> {
    let lifecycle = session_state.lifecycle_lock(&session_id);
    let _guard = lifecycle.lock().unwrap();
    session_state.restore(&session_id).map_err(to_err)
}

#[tauri::command(async)]
fn archive_project_sessions(
    project_id: String,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
    native_acp: State<'_, NativeAcpSessions>,
    native_zcode: State<'_, NativeZCodeSessions>,
    native_claude: State<'_, NativeClaudeSessions>,
    native_kimi: State<'_, NativeKimiSessions>,
    native_codex: State<'_, NativeCodexChatSessions>,
    native_pi: State<'_, NativePiSessions>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
    app: AppHandle,
) -> Result<usize, String> {
    let sessions = session_state
        .list()
        .into_iter()
        .filter(|session| session.project_id.as_deref() == Some(project_id.as_str()))
        .collect::<Vec<_>>();
    for session in &sessions {
        let lifecycle = session_state.lifecycle_lock(&session.id);
        let _lifecycle = lifecycle.lock().unwrap();
        detach_session_runtime(&session.id, &pty_state, &session_state, &action_queue)?;
        if sessions::is_standalone_zcode(session) { native_zcode.stop(&session.id,&session_state,&app).map_err(to_err)?; }
        if sessions::is_standalone_claude_chat(session) { native_claude.0.stop(&session.id,&session_state,&app).map_err(to_err)?; }
        if sessions::is_standalone_kimi_chat(session) { native_kimi.0.stop(&session.id,&session_state,&app).map_err(to_err)?; }
        if sessions::is_standalone_codex_chat(session) { native_codex.0.stop(&session.id,&session_state,&app).map_err(to_err)?; }
        if sessions::is_standalone_opencode_chat(session) { native_opencode.0.stop(&session.id,&session_state,&app).map_err(to_err)?; }
        if sessions::is_standalone_pi_chat(session) { native_pi.stop(&session.id,&session_state,&app).map_err(to_err)?; }
        if sessions::is_standalone_deepseek_harness(session) {
            native_acp.archive(&session.id, &session_state, &app).map_err(to_err)?;
        } else if session.pty_id.is_some() {
            session_state.mark_stopped(&session.id).map_err(to_err)?;
        }
    }
    let count = session_state.archive_project_sessions(&project_id).map_err(to_err)?;
    let mut retained = Vec::new();
    for record in sessions.iter().filter(|record| record.worktree.is_some()) {
        let lifecycle = session_state.lifecycle_lock(&record.id);
        let _guard = lifecycle.lock().unwrap();
        if let Some(archived) = session_state.get(&record.id).filter(|r| r.archived_at.is_some()) {
            if let Err(reason) = worktree_management::after_archive(&app, &session_state, &archived) {
                retained.push(format!("{}：{reason}", record.title));
            }
        }
    }
    if retained.is_empty() { Ok(count) } else { Err(retained.join("；")) }
}

fn detach_session_runtime(
    session_id: &str,
    pty_state: &PtyManager,
    session_state: &SessionManager,
    action_queue: &SessionActionQueue,
) -> Result<SessionRecord, String> {
    let record = session_state
        .get(session_id)
        .ok_or_else(|| format!("未找到会话: {session_id}"))?;
    if let Some(pty_id) = record.pty_id {
        pty_state.kill(pty_id).map_err(to_err)?;
    }
    pty_state.kill_for_app_session(session_id).map_err(to_err)?;
    action_queue.discard_on_stop(session_id);
    Ok(record)
}

#[tauri::command(async)]
fn delete_session(
    app: AppHandle,
    session_id: String,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
    usage_state: State<'_, UsageTracker>,
    native_acp: State<'_, NativeAcpSessions>,
    native_zcode: State<'_, NativeZCodeSessions>,
    native_claude: State<'_, NativeClaudeSessions>,
    native_kimi: State<'_, NativeKimiSessions>,
    native_codex: State<'_, NativeCodexChatSessions>,
    native_pi: State<'_, NativePiSessions>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
) -> Result<(), String> {
    delete_session_inner(&app, &session_id, &pty_state, &session_state, &action_queue, Some(&usage_state), &native_acp, &native_zcode, &native_claude, &native_kimi, &native_codex, &native_pi, &native_opencode)
}

fn delete_session_inner<R: tauri::Runtime>(
    app: &AppHandle<R>, session_id: &str, pty_state: &PtyManager, session_state: &SessionManager,
    action_queue: &SessionActionQueue, usage_state: Option<&UsageTracker>,
    native_acp: &NativeAcpSessions, native_zcode: &NativeZCodeSessions,
    native_claude: &NativeClaudeSessions, native_kimi: &NativeKimiSessions,
    native_codex: &NativeCodexChatSessions, native_pi: &NativePiSessions,
    native_opencode: &NativeOpenCodeChatSessions,
) -> Result<(), String> {
    let lifecycle = session_state.lifecycle_lock(&session_id);
    let _lifecycle = lifecycle.lock().unwrap();

    if let Some(record) = session_state.get(session_id) {
        worktree_management::verify_process_owner(&record).map_err(to_err)?;
    }
    let record = detach_session_runtime(&session_id, &pty_state, &session_state, &action_queue)?;
    if sessions::is_standalone_deepseek_harness(&record) {
        native_acp.stop(&session_id, &session_state, &app).map_err(to_err)?;
    }
    if sessions::is_standalone_claude_chat(&record) { native_claude.0.stop(&session_id,&session_state,&app).map_err(to_err)?; }
    if sessions::is_standalone_kimi_chat(&record) { native_kimi.0.stop(&session_id,&session_state,&app).map_err(to_err)?; }
    if sessions::is_standalone_codex_chat(&record) { native_codex.0.stop(&session_id,&session_state,&app).map_err(to_err)?; }
    if sessions::is_standalone_opencode_chat(&record) { native_opencode.0.stop(&session_id,&session_state,&app).map_err(to_err)?; }
    if sessions::is_standalone_pi_chat(&record) { native_pi.stop(&session_id,&session_state,&app).map_err(to_err)?; }
    if sessions::is_standalone_zcode(&record) { native_zcode.stop(&session_id,&session_state,&app).map_err(to_err)?; }
    // Worktree 有未提交改动时拒绝删除会话，避免静默丢掉 Agent 写入的代码。
    if let Some(worktree) = &record.worktree {
        if std::path::Path::new(&worktree.path).try_exists().map_err(to_err)? {
            worktree_management::clean_locked(session_state, &record).map_err(to_err)?;
        } else {
            session_state.with_worktree_records(|records| {
                worktree_management::unshared(records, session_id, worktree)?;
                worktree::forget_missing_checkout(worktree, session_id)
            }).map_err(to_err)?;
        }
    }
    if let Some(usage) = usage_state { usage.drop_session(session_id); }
    let deleted = if sessions::is_standalone_deepseek_harness(&record) {
        native_acp.delete_with(session_id, || session_state.delete(session_id))
    } else if sessions::is_standalone_claude_chat(&record) {
        native_claude.0.delete_with(session_id, || session_state.delete(session_id))
    } else if sessions::is_standalone_kimi_chat(&record) {
        native_kimi.0.delete_with(session_id, || session_state.delete(session_id))
    } else if sessions::is_standalone_codex_chat(&record) {
        native_codex.0.delete_with(session_id, || session_state.delete(session_id))
    } else if sessions::is_standalone_opencode_chat(&record) {
        native_opencode.0.delete_with(session_id, || session_state.delete(session_id))
    } else if sessions::is_standalone_zcode(&record) {
        native_zcode.delete_with(session_id, || session_state.delete(session_id))
    } else if sessions::is_standalone_pi_chat(&record) {
        native_pi.delete_with(session_id, || session_state.delete(session_id))
    } else {
        session_state.delete(session_id)
    };
    deleted.map_err(to_err)?;
    if action_queue.has_pending_work(session_id) { action_queue.discard(session_id); }
    Ok(())
}

fn delete_session_batch(
    batch: Vec<SessionRecord>, mut delete: impl FnMut(&str) -> Result<(), String>,
) -> Result<usize, String> {
    let mut deleted = 0;
    let mut blocked = Vec::new();
    for record in batch {
        match delete(&record.id) {
            Ok(()) => deleted += 1,
            Err(error) => blocked.push(format!("「{}」：{error}", record.title)),
        }
    }
    if blocked.is_empty() { Ok(deleted) }
    else { Err(format!("已删除 {deleted} 个会话；以下会话因停止/保护检查未通过而保留：{}", blocked.join("；"))) }
}

#[tauri::command(async)]
fn delete_all_sessions(
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
    native_acp: State<'_, NativeAcpSessions>,
    native_zcode: State<'_, NativeZCodeSessions>,
    native_claude: State<'_, NativeClaudeSessions>,
    native_kimi: State<'_, NativeKimiSessions>,
    native_codex: State<'_, NativeCodexChatSessions>,
    native_pi: State<'_, NativePiSessions>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
    app: AppHandle,
) -> Result<usize, String> {
    // Fixed batch: sessions attached/created after this snapshot belong to the
    // next user action. Each old record uses exactly the single-delete guard.
    let batch = session_state.list();
    let result = delete_session_batch(batch, |id| {
        delete_session_inner(&app, id, &pty_state, &session_state, &action_queue, None, &native_acp, &native_zcode, &native_claude, &native_kimi, &native_codex, &native_pi, &native_opencode)
    });
    result
}

fn start_legacy_acp(manager: &AcpManager, admission: &runtime_admission::RuntimeAdmission, cwd: &str, session_id: Option<&str>, new_session: bool) -> Result<AcpStatus, String> {
    let _admission = admission.admit().map_err(to_err)?;
    if new_session { manager.new_session(cwd) } else { manager.start(cwd, session_id) }.map_err(to_err)
}

#[tauri::command]
async fn acp_start(
    cwd: String,
    session_id: Option<String>,
    state: State<'_, AcpManager>,
    admission: State<'_, runtime_admission::RuntimeAdmission>,
) -> Result<AcpStatus, String> {
    let manager = state.inner().clone();
    let admission = admission.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_legacy_acp(&manager, &admission, &cwd, session_id.as_deref(), false)
    })
    .await
    .map_err(to_err)?
}

#[tauri::command]
async fn acp_new_session(cwd: String, state: State<'_, AcpManager>, admission: State<'_, runtime_admission::RuntimeAdmission>) -> Result<AcpStatus, String> {
    let manager = state.inner().clone();
    let admission = admission.inner().clone();
    tauri::async_runtime::spawn_blocking(move || start_legacy_acp(&manager, &admission, &cwd, None, true))
        .await
        .map_err(to_err)?
}

#[tauri::command]
async fn acp_prompt(
    cwd: String,
    message: String,
    state: State<'_, AcpManager>,
) -> Result<AcpPromptResult, String> {
    let manager = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.prompt(&cwd, &message).map_err(to_err))
        .await
        .map_err(to_err)?
}

#[tauri::command]
fn acp_cancel(state: State<'_, AcpManager>) -> Result<bool, String> {
    state.cancel_prompt().map_err(to_err)
}

fn ensure_session_message_target(target: &SessionRecord) -> Result<(), String> {
    if target.retired_agent_runtime { return Err("目标会话已因 Runtime 切换退役，请重新选择成员当前会话".into()); }
    if target.archived_at.is_some() { return Err("目标会话已归档，请恢复会话或选择当前会话".into()); }
    runtime_preferences::ensure_session_available(target).map_err(to_err)
}

/// 执行一条到点的自动化动作，返回 (是否成功, 历史记录描述)。不 panic、不向上抛，
/// 失败全部转化为熔断计数——自动化是无人值守路径，错误必须留在历史里。
/// 时间型自动化出列执行。pty_poll_all 主循环会调用；另外由独立的
/// automation_tick 心跳驱动——没有终端会话时主轮询不跑，调度器不会停摆。
#[tauri::command]
fn submit_session_prompt(session_id: String, text: String, sessions: State<'_, SessionManager>, queue: State<'_, SessionActionQueue>) -> Result<(), String> {
    if text.trim().is_empty() || text.chars().count() > 32_000 { return Err("指令不能为空且最多 32000 字".into()); }
    let lock = sessions.lifecycle_lock(&session_id);
    let _guard = lock.lock().unwrap();
    let target = sessions.get(&session_id).ok_or("目标会话不存在")?;
    ensure_session_message_target(&target)?;
    if target.pty_id.is_none() { return Err("请先启动终端会话".into()); }
    queue.enqueue_messages_durable(vec![(session_id, QueuedMessage::new(text))]).map_err(to_err)
}

fn busy_automation_ids(automations: &AutomationManager, sessions: &SessionManager, queue: &SessionActionQueue) -> HashSet<String> {
    automations.list().into_iter().filter(|item| item.recent_runs.iter().any(|r| automation::is_active_stage(r.stage.as_deref().unwrap_or("unconfirmed"))) || item.active_session_ids.iter().any(|id| {
        if queue.has_pending_work(id) { return true; }
        let Some(session) = sessions.get(id) else { return false; };
        if matches!(session.status, SessionStatus::Pending | SessionStatus::Waiting) || (session.status == SessionStatus::Running && !sessions.is_ready_for_prompt(id)) { return true; }
        false
    })).map(|item| item.id).collect()
}

fn dispatch_due_automations(
    pty_state: &PtyManager,
    session_state: &SessionManager,
    action_queue: &SessionActionQueue,
    automation_state: &AutomationManager,
) -> Result<(), String> {
    let now = automation::now_millis();
    automation_state.reconcile(action_queue, session_state, now).map_err(to_err)?;
    let mut report_error = None;
    let busy = busy_automation_ids(automation_state, session_state, action_queue);
    for (automation_id, execution_id, action) in automation_state.collect_due_with_busy(now, &busy).map_err(to_err)? {
        let mut targets = Vec::new();
        let (ok, detail) = execute_automation_action_tracked(
            &action,
            pty_state,
            session_state,
            action_queue,
            &mut targets,
            Some((automation_state, &execution_id)),
        );
        if let Err(error) = automation_state.finish_dispatch(&automation_id, &execution_id, ok, detail, now) {
            report_error.get_or_insert_with(|| to_err(error));
        }
    }
    if let Err(error) = dispatch_session_event_automations(
        pty_state, session_state, action_queue, automation_state,
    ) {
        report_error.get_or_insert(error);
    }
    report_error.map_or(Ok(()), Err)
}

#[tauri::command]
async fn optimize_prompt(
    draft: String,
    context: Option<String>,
) -> Result<prompt_optimizer::PromptOptimization, String> {
    // CLI 首调可能拉起进程，放后台线程避免阻塞 IPC。
    tauri::async_runtime::spawn_blocking(move || {
        prompt_optimizer::optimize_prompt(&draft, context.as_deref())
    })
    .await
    .map_err(to_err)?
    .map_err(to_err)
}

#[tauri::command(async)]
fn automation_tick(
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
    automation_state: State<'_, AutomationManager>,
) -> Result<(), String> {
    session_state.ingest_events().map_err(to_err)?;
    dispatch_due_automations(
        &pty_state,
        &session_state,
        &action_queue,
        &automation_state,
    )?;
    action_queue.flush_ready(&session_state, &pty_state);
    action_queue.flush_pending_submits(&session_state, &pty_state);
    automation_state.reconcile(&action_queue, &session_state, automation::now_millis()).map_err(to_err)?;
    Ok(())
}

/// 一轮已摄取 hook 并处理 PTY 退出后，按事件种类合并触发一次。
fn dispatch_session_event_automations(
    pty_state: &PtyManager,
    session_state: &SessionManager,
    action_queue: &SessionActionQueue,
    automation_state: &AutomationManager,
) -> Result<(), String> {
    let mut pending: Vec<_> = session_state
        .drain_transitions()
        .into_iter()
        .filter(|transition| {
            matches!(
                transition.to,
                SessionStatus::Completed | SessionStatus::Error
            )
        })
        .collect();
    let now = automation::now_millis();
    let mut report_error = None;
    for (event, status) in [
        (SessionEventKind::Completed, SessionStatus::Completed),
        (SessionEventKind::Failed, SessionStatus::Error),
    ] {
        if !pending.iter().any(|transition| transition.to == status) {
            continue;
        }
        let sources = pending.iter().filter(|transition| transition.to == status).filter_map(|transition| session_state.get(&transition.session_id)).collect::<Vec<_>>();
        let busy = busy_automation_ids(automation_state, session_state, action_queue);
        let actions = match automation_state.collect_event_filtered(event, now, &sources, &busy) {
            Ok(actions) => actions,
            Err(error) => {
                session_state.restore_transitions(pending);
                return Err(to_err(error));
            }
        };
        pending.retain(|transition| transition.to != status);
        for (automation_id, execution_id, action) in actions {
            let mut targets = Vec::new();
            let (ok, detail) = execute_automation_action_tracked(
                &action,
                pty_state,
                session_state,
                action_queue,
                &mut targets,
                Some((automation_state, &execution_id)),
            );
            if let Err(error) = automation_state.finish_dispatch(&automation_id, &execution_id, ok, detail, now) {
                report_error.get_or_insert_with(|| to_err(error));
            }
        }
    }
    report_error.map_or(Ok(()), Err)
}

fn process_polled_session_exits(
    chunks: &mut std::collections::HashMap<u32, pty::PtyChunk>,
    pty_state: &PtyManager,
    session_state: &SessionManager,
    action_queue: &SessionActionQueue,
    automation_state: &AutomationManager,
) -> Result<(), String> {
    for (pty_id, chunk) in chunks {
        if let Some(code) = chunk.code {
            let lifecycle = session_state.lifecycle_lock(&chunk.app_session_id);
            let _guard = lifecycle.lock().unwrap();
            let Some(current) = session_state.get(&chunk.app_session_id) else { continue; };
            if current.pty_id != Some(*pty_id) { continue; }
            // Root exit is only an observation, not proof that descendants are
            // gone. Never clear a restored B binding using a stale A chunk.
            let stopped = pty_state.stop_for_exit(*pty_id).map_err(to_err)?;
            chunk.data.push_str(&stopped.data);
            if let Some(warning) = stopped.warning {
                eprintln!("[crewvela] {warning}");
                chunk.data.push_str(&format!("\r\n[输出警告] {warning}\r\n"));
            }
            if session_state.mark_exit_if_pty(&chunk.app_session_id, *pty_id, code).map_err(to_err)?.is_some() {
                action_queue.discard_on_stop(&chunk.app_session_id);
            }
        }
    }
    dispatch_session_event_automations(
        pty_state,
        session_state,
        action_queue,
        automation_state,
    )
}

#[cfg(test)]
fn execute_automation_action(action: &AutomationAction, pty: &PtyManager, sessions: &SessionManager, queue: &SessionActionQueue) -> (bool, String) {
    execute_automation_action_tracked(action, pty, sessions, queue, &mut Vec::new(), None)
}

fn execute_automation_action_tracked(
    action: &AutomationAction,
    pty_state: &PtyManager,
    session_state: &SessionManager,
    action_queue: &SessionActionQueue,
    targets: &mut Vec<String>,
    execution: Option<(&AutomationManager, &str)>,
) -> (bool, String) {
    let enqueue = |deliveries: Vec<(String, QueuedMessage)>| -> Result<(), String> {
        let mut tracked = Vec::new();
        for (session_id, mut message) in deliveries {
            if let Some((manager, run_id)) = execution {
                message.id = format!("automation-{run_id}-{}", message.id);
                manager.register_target(run_id, automation::AutomationTarget {
                    session_id: session_id.clone(), message_id: message.id.clone(),
                    task_id: None,
                    project_id: None, run_id: None, stage: "queued".into(), detail: "等待投递".into(),
                }).map_err(to_err)?;
            }
            tracked.push((session_id, message));
        }
        action_queue.enqueue_messages_durable(tracked).map_err(to_err)
    };

    match action {
        AutomationAction::RunAgent { runtime_kind, provider_id, model, cwd, prompt } => {
            let result = (|| -> Result<SessionRecord, String> {
                automation_runtime::validate_launch(*runtime_kind, provider_id.as_deref(), model.as_deref(), cwd).map_err(to_err)?;
                runtime_kind.ensure_available().map_err(to_err)?;
                if !std::path::Path::new(cwd).is_dir() { return Err("工作目录不存在或不是目录".into()); }
                let record = session_state.create_runtime(NewRuntimeSession { runtime_kind: runtime_kind.as_str().into(), cwd: cwd.clone(), project_id: None }).map_err(to_err)?;
                targets.push(record.id.clone());
                let lifecycle = session_state.lifecycle_lock(&record.id);
                let _guard = lifecycle.lock().unwrap();
                match open_runtime_session(&record, pty_state, session_state) {
                    Ok(started) => {
                        enqueue(vec![(started.id.clone(), QueuedMessage::new(prompt.clone()))])
                            .map_err(|e| format!("会话已启动但任务排队失败，会话保留：{e:#}"))?;
                        Ok(started)
                    }
                    Err(error) => { let _ = session_state.mark_error(&record.id, error.clone()); Err(error) }
                }
            })();
            match result {
                Ok(started) => { if !targets.contains(&started.id) { targets.push(started.id.clone()); } (true, format!("已启动 {} 会话「{}」，任务已排队；不代表任务完成", runtime_kind.as_str(), started.title)) },
                Err(error) => (false, error),
            }
        }
        AutomationAction::SendAgent { runtime_kind, session_id, body, .. } => {
            let result = (|| -> Result<(), String> {
                runtime_kind.ensure_available().map_err(to_err)?;
                let target = session_state.get(session_id).ok_or("目标会话不存在")?;
                let lifecycle = session_state.lifecycle_lock(&target.id);
                let _guard = lifecycle.lock().unwrap();
                let target = session_state.get(&target.id).ok_or("目标会话已删除")?;
                ensure_session_message_target(&target)?;
                if !automation_runtime::message_candidate(&target, Some(*runtime_kind)) { return Err("目标会话已归档或 Agent 类型变化".into()); }
                if !automation_runtime::live_candidate(&target, *runtime_kind) { return Err("目标会话已停止或异常，请先恢复会话".into()); }
                targets.push(target.id.clone());
                enqueue(vec![(target.id, QueuedMessage::new(body.clone()))])
            })();
            match result { Ok(()) => (true, "任务已排队；不代表已投递或任务完成".into()), Err(error) => (false, error) }
        }
        AutomationAction::Launch {
            provider_id,
            cwd,
            prompt,
            ..
        } => {
            let result = (|| -> Result<SessionRecord, String> {
                let provider = providers::get(provider_id)
                    .map_err(to_err)?
                    .ok_or_else(|| format!("未找到 provider: {provider_id}"))?;
                let key = String::new();
                let cwd = cwd
                    .clone()
                    .filter(|value| !value.trim().is_empty())
                    .or_else(|| dirs::home_dir().map(|path| path.display().to_string()))
                    .unwrap_or_else(|| ".".to_string());
                let started = launch_one_session(
                    &provider,
                    &key,
                    cwd,
                    false,
                    false,
                    false,
                    None,
                    None,
                    pty_state,
                    session_state,
                    action_queue,
                )?;
                if let Err(error) = enqueue(vec![(started.id.clone(), QueuedMessage::new(prompt.clone()))]) { targets.push(started.id.clone()); return Err(format!("会话已启动但任务排队失败：{error:#}")); }
                Ok(started)
            })();
            match result {
                Ok(started) => { targets.push(started.id.clone()); (true, format!("已启动会话「{}」，Prompt 已排队；不代表任务完成", started.title)) },
                Err(error) => (false, error),
            }
        }
        AutomationAction::Message {
            session_id, body, ..
        } => {
            let lifecycle = session_state.lifecycle_lock(session_id);
            let _guard = lifecycle.lock().unwrap();
            match session_state.get(session_id) {
            Some(target) => {
                targets.push(target.id.clone());
                if let Err(error) = ensure_session_message_target(&target) {
                    return (false, error);
                }
                match enqueue(vec![(session_id.clone(), QueuedMessage::new(body.clone()))]) {
                    Ok(()) => (true, format!("已排队发给「{}」", target.title)),
                    Err(error) => (false, format!("{error:#}")),
                }
            }
            None => (
                false,
                format!("目标会话不存在: {}", session_id.chars().take(8).collect::<String>()),
            ),
            }
        },
    }
}

#[tauri::command(async)]
fn run_automation_now(id: String, request_id: String, retry_of: Option<String>,
    pty: State<'_, PtyManager>, sessions: State<'_, SessionManager>, queue: State<'_, SessionActionQueue>,
    state: State<'_, AutomationManager>, admission: State<'_, runtime_admission::RuntimeAdmission>,
) -> Result<Vec<Automation>, String> {
    let _admission = admission.admit().map_err(to_err)?;
    state.reconcile(&queue, &sessions, automation::now_millis()).map_err(to_err)?;
    if let Some((run_id, action)) = state.begin_manual(&id, &request_id, retry_of.as_deref(), automation::now_millis()).map_err(to_err)? {
        let mut targets = Vec::new();
        let (ok, detail) = execute_automation_action_tracked(&action, &pty, &sessions, &queue, &mut targets, Some((&state, &run_id)));
        state.finish_dispatch(&id, &run_id, ok, detail, automation::now_millis()).map_err(to_err)?;
    }
    Ok(state.list())
}

#[tauri::command(async)]
fn stop_automation_run(id: String, run_id: String, state: State<'_, AutomationManager>, queue: State<'_, SessionActionQueue>) -> Result<Vec<Automation>, String> {
    state.cancel_queued_run(&id, &run_id, &queue).map_err(to_err)?;
    Ok(state.list())
}

#[tauri::command]
fn list_automations(state: State<'_, AutomationManager>) -> Vec<Automation> {
    state.list()
}

#[tauri::command(async)]
fn acknowledge_automation_run(id:String,run_id:String,confirmed:bool,state:State<'_,AutomationManager>,queue:State<'_,SessionActionQueue>) -> Result<Vec<Automation>,String> {
    if !confirmed {return Err("请先检查原会话，确认原任务不再执行".into());}
    state.acknowledge_unknown(&id,&run_id,&queue).map_err(to_err)?;
    Ok(state.list())
}

#[tauri::command]
fn create_automation(
    input: NewAutomation,
    session_state: State<'_, SessionManager>,
    automation_state: State<'_, AutomationManager>,
) -> Result<Automation, String> {
    create_automation_inner(input, &session_state, &automation_state)
}

fn create_automation_inner(input: NewAutomation, session_state: &SessionManager, automation_state: &AutomationManager) -> Result<Automation, String> {
    save_automation_inner(None, input, session_state, automation_state)
}

#[tauri::command]
fn update_automation(
    id: String,
    input: NewAutomation,
    session_state: State<'_, SessionManager>,
    automation_state: State<'_, AutomationManager>,
) -> Result<Automation, String> {
    save_automation_inner(Some(&id), input, &session_state, &automation_state)
}

fn save_automation_inner(id: Option<&str>, input: NewAutomation, session_state: &SessionManager, automation_state: &AutomationManager) -> Result<Automation, String> {
    let direct_target_lifecycle = match &input.action {
        AutomationAction::Message { session_id, project_id: None, agent_id: None, .. } | AutomationAction::SendAgent { session_id, project_id: None, agent_id: None, .. } => Some(session_state.lifecycle_lock(session_id)),
        _ => None,
    };
    let _direct_target_guard = direct_target_lifecycle.as_ref().map(|lock| lock.lock().unwrap());
    if let automation::AutomationTrigger::OnSessionEventFiltered { runtime_kind, project_id, session_id, .. } = &input.trigger {
        if let Some(kind) = runtime_kind { kind.ensure_available().map_err(to_err)?; }
        if let Some(id) = project_id { projects::get(id).map_err(to_err)?.ok_or("项目不存在")?; }
        if let Some(id) = session_id { let source = session_state.get(id).ok_or("事件来源会话不存在")?; ensure_session_message_target(&source)?; }
    }
    // 模块外校验：provider / 目标会话真实存在（模块内只校验自洽性）。
    match &input.action {
        AutomationAction::RunAgent { runtime_kind, provider_id, model, cwd, .. } => {
            automation_runtime::validate_launch(*runtime_kind, provider_id.as_deref(), model.as_deref(), cwd).map_err(to_err)?;
            runtime_kind.ensure_available().map_err(to_err)?;
            if !std::path::Path::new(cwd).is_dir() { return Err("工作目录不存在或不是目录".into()); }
            if let Some(id) = provider_id { providers::get(id).map_err(to_err)?.ok_or_else(|| "Provider 不存在".to_string())?; }
        }
        AutomationAction::SendAgent { runtime_kind, session_id, .. } => {
            runtime_kind.ensure_available().map_err(to_err)?;
            let target = session_state.get(session_id).ok_or("目标会话不存在")?;
            ensure_session_message_target(&target)?;
            if !automation_runtime::message_candidate(&target, Some(*runtime_kind)) { return Err("目标运行时类型不符".into()); }
        }
        AutomationAction::Launch { provider_id, .. } => { providers::get(provider_id).map_err(to_err)?.ok_or("未找到 Provider")?; }
        AutomationAction::Message { session_id, .. } => { ensure_session_message_target(&session_state.get(session_id).ok_or("目标会话不存在")?)?; }
    }
    let now = automation::now_millis();
    match id {
        Some(id) => automation_state.update(id, input, now),
        None => automation_state.create(input, now),
    }.map_err(to_err)
 }

#[tauri::command]
fn set_automation_enabled(
    id: String,
    enabled: bool,
    state: State<'_, AutomationManager>,
) -> Result<Automation, String> {
    state
        .set_enabled(&id, enabled, automation::now_millis())
        .map_err(to_err)
}

#[tauri::command]
fn delete_automation(id: String, state: State<'_, AutomationManager>) -> Result<(), String> {
    state.delete(&id).map_err(to_err)
}

/// cron 高级模式的实时预览：返回接下来 3 个触发点（毫秒），非法表达式报错。
#[tauri::command]
fn preview_cron_trigger(expr: String) -> Result<Vec<u64>, String> {
    automation::cron_next_runs(&expr, automation::now_millis(), 3).map_err(to_err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PollResult {
    chunks: std::collections::HashMap<u32, pty::PtyChunk>,
    sessions: Vec<SessionRecord>,
    working_cli_pty_ids: Vec<u32>,
}

fn mark_interactive_runtime_prompts(
    chunks: &std::collections::HashMap<u32, pty::PtyChunk>,
    session_state: &SessionManager,
) {
    for (pty_id, chunk) in chunks.iter().filter(|(_, chunk)| chunk.code.is_none()) {
        let lifecycle = session_state.lifecycle_lock(&chunk.app_session_id);
        let _guard = lifecycle.lock().unwrap();
        let Some(session) = session_state.get(&chunk.app_session_id) else {
            continue;
        };
        if session.pty_id != Some(*pty_id) { continue; }
        if let Ok(kind) = standalone_runtime_kind(&session) {
            // Lifecycle hooks/bridges own readiness for these runtimes; redraws must not revoke it.
            if matches!(
                kind,
                AgentRuntimeKind::ClaudeCode | AgentRuntimeKind::Pi
            ) {
                continue;
            }
            session_state.observe_runtime_prompt_output_with_blocker(
                &chunk.app_session_id,
                &chunk.data,
                |output| runtime::interactive_runtime_prompt_ready(kind, output),
                runtime::interactive_runtime_prompt_blocked,
            );
        }
    }
}

fn open_runtime_session(
    record: &SessionRecord,
    pty_state: &PtyManager,
    session_state: &SessionManager,
) -> Result<SessionRecord, String> {
    open_runtime_session_with_yolo(record, pty_state, session_state, false)
}

#[tauri::command(async)]
fn pty_poll_all(
    app: AppHandle,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
    automation_state: State<'_, AutomationManager>,
    approvals_state: State<'_, ApprovalAutoResponder>,
) -> Result<PollResult, String> {
    session_state.ingest_events().map_err(to_err)?;
    flush_title_summaries(&app, &session_state);
    // Allow/Deny 审批策略的等待会话直接代答；Ask 的出卡片等人工（list_approval_cards）。
    approvals_state.flush(&pty_state, &session_state, &action_queue);
    // 到点自动化任务出列执行；消息/广播类动作随本轮 flush 一并投递。
    dispatch_due_automations(
        &pty_state,
        &session_state,
        &action_queue,
        &automation_state,
    )?;
    let mut chunks = pty_state.poll_all();
    mark_interactive_runtime_prompts(&chunks, &session_state);
    process_polled_session_exits(
        &mut chunks,
        &pty_state,
        &session_state,
        &action_queue,
        &automation_state,
    )?;
    action_queue.flush_ready(&session_state, &pty_state);
    // 文本已投递的会话补发提交回车（延迟到达的在本轮生效）。
    action_queue.flush_pending_submits(&session_state, &pty_state);
    let sessions = session_state.list();
    let working_cli_pty_ids = session_state.working_cli_pty_ids(&sessions);
    Ok(PollResult { chunks, sessions, working_cli_pty_ids })
}

#[tauri::command]
fn pty_input(
    session_id: u32,
    bytes: Vec<u8>,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
) -> Result<(), String> {
    // PermissionRequest 的 hook 文件一定先于终端中的确认操作产生。先摄取它，
    // 避免极快确认时出现“先恢复 running，下一轮又被旧 waiting 事件覆盖”的竞态。
    session_state.ingest_events().map_err(to_err)?;
    let record = session_state
        .list()
        .into_iter()
        .find(|record| record.pty_id == Some(session_id));
    if let Some(record) = record.as_ref() {
        runtime_preferences::ensure_session_available(&record).map_err(to_err)?;
    }
    pty_state.write(session_id, &bytes).map_err(to_err)?;
    if terminal_input_is_submit(&bytes) {
        if let Some(record) = record.as_ref() {
            if record.status == SessionStatus::Waiting || session_state.runtime_prompt_is_blocked(&record.id) {
                action_queue.hold_pending_submit_for_blocker(&record.id);
            } else {
                action_queue.cancel_pending_submit(&record.id);
            }
        }
        session_state
            .mark_terminal_submission(session_id)
            .map_err(to_err)?;
    }
    Ok(())
}

fn terminal_input_is_submit(bytes: &[u8]) -> bool {
    // Enter is a separate xterm input event. Newlines inside pasted text (including
    // bracketed paste) must not confirm an approval or acknowledge queued delivery.
    matches!(bytes, b"\r" | b"\n" | b"\r\n")
}

#[tauri::command]
fn pty_resize(
    session_id: u32,
    rows: u16,
    cols: u16,
    state: State<'_, PtyManager>,
    sessions: State<'_, SessionManager>,
) -> Result<(), String> {
    state.resize(session_id, rows, cols).map_err(to_err)?;
    if let Some(session) = sessions.list().into_iter().find(|session| session.pty_id == Some(session_id)) {
        sessions.resize_runtime_prompt(&session.id, rows, cols);
    }
    Ok(())
}

#[tauri::command]
fn list_approval_cards(
    session_state: State<'_, SessionManager>,
) -> Result<Vec<ApprovalCard>, String> {
    Ok(collect_approval_cards(&session_state))
}

fn respond_session_approval_inner(
    session_id: &str, action: ApprovalDecision, expected_pty_id: u32, expected_waiting_since: u64,
    ptys: &PtyManager, sessions: &SessionManager,
    queue: &SessionActionQueue,
) -> Result<SessionRecord, String> {
    let lifecycle = sessions.lifecycle_lock(session_id);
    let _guard = lifecycle.lock().unwrap();
    sessions.ingest_events().map_err(to_err)?;
    // Acquire queue guards before the session approval gate, matching handoff.
    queue.hold_pending_submit_for_blocker(session_id);
    sessions.respond_waiting_approval(session_id, expected_pty_id, expected_waiting_since, action == ApprovalDecision::Allow, |pty| {
        ptys.write_for_app_session_bounded(pty, session_id, action.keys(), std::time::Duration::from_secs(2))
    }).map_err(to_err)
}

#[tauri::command]
fn respond_session_approval(
    session_id: String,
    action: ApprovalDecision,
    expected_pty_id: u32,
    expected_waiting_since: u64,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
) -> Result<SessionRecord, String> {
    respond_session_approval_inner(&session_id, action, expected_pty_id, expected_waiting_since, &pty_state, &session_state, &action_queue)
}

#[tauri::command]
fn set_session_approval_policy(
    session_id: String,
    policy: ApprovalPolicy,
    session_state: State<'_, SessionManager>,
) -> Result<SessionRecord, String> {
    session_state
        .set_approval_policy(&session_id, policy)
        .map_err(to_err)
}

#[tauri::command]
fn pty_kill_all(
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
    native_acp: State<'_, NativeAcpSessions>,
    native_zcode: State<'_, NativeZCodeSessions>,
    native_claude: State<'_, NativeClaudeSessions>,
    native_kimi: State<'_, NativeKimiSessions>,
    native_codex: State<'_, NativeCodexChatSessions>,
    native_pi: State<'_, native_pi_sessions::NativePiSessions>,
    native_opencode: State<'_, NativeOpenCodeChatSessions>,
    app: AppHandle,
) -> Result<(), String> {
    pty_state.kill_all().map_err(to_err)?;
    native_acp.stop_all(&session_state, &app).map_err(to_err)?;
    native_zcode.stop_all(&session_state, &app).map_err(to_err)?;
    native_claude.0.stop_all(&session_state, &app).map_err(to_err)?;
    native_kimi.0.stop_all(&session_state, &app).map_err(to_err)?;
    native_codex.0.stop_all(&session_state, &app).map_err(to_err)?;
    native_pi.stop_all(&session_state, &app).map_err(to_err)?;
    native_opencode.0.stop_all(&session_state, &app).map_err(to_err)?;
    action_queue.clear();
    session_state.mark_all_stopped().map_err(to_err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Finder does not inherit the user's terminal PATH. Initialize before any
    // runtime discovery or application worker starts; Windows is a no-op.
    if !test_profile::active() { launcher::initialize_platform_path(); }
    let storage_migration = brand::prepare_app_storage_aliases();
    let mut context=tauri::generate_context!();
    #[cfg(any(windows, target_os = "macos"))]
    let updater_key = app_updater::embedded_key();
    #[cfg(any(windows, target_os = "macos"))]
    if let Some(pubkey) = updater_key {
        app_updater::configure_context(&mut context, pubkey);
    }
    let isolated_windows=test_profile::configure_context(&mut context);
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .setup(move |app| {
            storage_migration.map_err(|error| -> Box<dyn std::error::Error> { error.into() })?;
            let config_dir = providers::config_dir()
                .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?;
            match app_instance::AppInstanceGuard::acquire(&config_dir)? {
                Some(guard) => { app.manage(guard); }
                None => {
                    use tauri_plugin_dialog::DialogExt;
                    if let Some(window) = app.get_webview_window("main") { window.hide()?; }
                    app.dialog().message("CrewVela 已在运行，请回到已打开的窗口。重复启动会干扰会话就绪状态和消息投递。升级时请先从旧窗口或托盘退出旧版，再打开新版。")
                        .title("CrewVela 已在运行").show(|_| std::process::exit(0));
                    // No sessions, workers or agents have been opened in this process.
                    return Ok(());
                }
            }
            #[cfg(any(windows, target_os = "macos"))]
            if updater_key.is_some() {
                if let Err(error) = app_updater::register(app.handle()) {
                    eprintln!("[crewvela] 无法初始化应用内更新，将使用官方发布页：{error}");
                }
            }
            #[cfg(target_os = "windows")]
            if !test_profile::active() { if let Err(error) = windows_notification::initialize() {
                eprintln!("[crewvela] 初始化 Windows 通知身份失败：{error:#}");
            } }
            if let Err(error) = mcp::retire_removed_integrations_at(&config_dir) {
                eprintln!("[crewvela] 清理已移除集成的旧配置失败：{error:#}");
            }
            runtime_preferences::get()
                .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?;
            let runtime_admission = runtime_admission::RuntimeAdmission::default();
            app.manage(PtyManager::with_admission(runtime_admission.clone()));
            app.manage(roundtable::RoundtableState::with_admission(
                &config_dir.join("roundtable.db"), runtime_admission.clone(),
            ));
            app.manage(runtime_admission);
            app.manage(ApprovalAutoResponder::default());
            if !test_profile::active() { browser_control::start_panel_request_service(app.handle(), &config_dir)?; }
            app.manage(
                SessionActionQueue::open_at(config_dir.join("session-prompts.json"))
                .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            app.manage(
                AutomationManager::open_at(config_dir.join("automations.json"))
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            app.manage(NotificationOverlayState::default());
            app.manage(AcpManager::default());
            app.manage(
                CodexQuotaMonitor::new()
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            app.manage(
                NotificationHistoryStore::new()
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            app.manage(
                SkillCenter::new()
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            for warning in retired_integrations::retire_owned_skills(&config_dir, &app.state::<SkillCenter>()).map_err(|e| -> Box<dyn std::error::Error> { e.into() })? { eprintln!("[crewvela] {warning}"); }
            if !test_profile::active() { browser_control::refresh_installed_skill(app.handle()); }
            app.manage(UsageTracker::default());
            app.manage(project_preview::LocalProjectServices::default());
            let session_manager = SessionManager::new()
                .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?;
            let native_acp = NativeAcpSessions::open_at(config_dir.join("deepseek-harness-sessions.json"))
                .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?;
            let native_claude = NativeClaudeSessions(
                NativeAcpSessions::open_at_flavor(config_dir.join("claude-chat-sessions.json"), NativeChatFlavor::ClaudeChat)
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            let native_kimi = NativeKimiSessions(
                NativeAcpSessions::open_at_flavor(config_dir.join("kimi-chat-sessions.json"), NativeChatFlavor::KimiChat)
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            let native_codex = NativeCodexChatSessions(
                NativeAcpSessions::open_at_flavor(config_dir.join("codex-chat-sessions.json"), NativeChatFlavor::CodexChat)
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            let native_opencode = NativeOpenCodeChatSessions(
                NativeAcpSessions::open_at_flavor(config_dir.join("opencode-chat-sessions.json"), NativeChatFlavor::OpenCodeChat)
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            let native_pi = native_pi_sessions::NativePiSessions::open_at(config_dir.join("pi-chat-sessions.json"))
                .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?;
            for record in session_manager.list() {
                if (sessions::is_standalone_deepseek_harness(&record) || sessions::is_standalone_zcode(&record) || sessions::is_standalone_claude_chat(&record) || sessions::is_standalone_kimi_chat(&record) || sessions::is_standalone_codex_chat(&record) || sessions::is_standalone_pi_chat(&record) || sessions::is_standalone_opencode_chat(&record))
                    && matches!(record.status, SessionStatus::Pending | SessionStatus::Running | SessionStatus::Waiting)
                {
                    session_manager
                        .mark_stopped(&record.id)
                        .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?;
                }
            }
            app.manage(NativeZCodeSessions::open_at(config_dir.join("zcode-sessions.json"))
                .map_err(|error| -> Box<dyn std::error::Error> {error.into()})?);
            app.manage(native_acp);
            app.manage(native_claude);
            app.manage(native_kimi);
            app.manage(native_codex);
            app.manage(native_opencode);
            app.manage(native_pi);
            app.manage(session_manager);
            general_settings::apply_process_env(&general_settings::load_cached());
            keep_awake::start(app.handle().clone());
            setup_tray(app).map_err(|error| -> Box<dyn std::error::Error> {
                error.into()
            })?;
            // Isolated macOS windows must receive the store ID on the actual
            // builder, after all command state and the instance guard are ready.
            test_profile::build_isolated_windows(app,&isolated_windows)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // 通用设置：关闭主窗口 = 隐藏到托盘，Agent 会话继续运行；
                // 从托盘菜单「退出」才会真正结束应用。
                if window.label() == "main" && !test_profile::active() && general_settings::load_cached().close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                    return;
                }
                if !should_stop_sessions_for_window(window.label()) {
                    return;
                }
                if !shutdown_all_sessions(window.app_handle()) {
                    api.prevent_close();
                }
            }
        })
        .invoke_handler({ let handler:fn(tauri::ipc::Invoke<tauri::Wry>)->bool=tauri::generate_handler![
            test_profile_info,
            get_runtime_preferences,
            set_runtime_launch_default,
            set_runtime_enabled,
            skill_center_snapshot,
            skill_center_update_checks,
            skill_center_check_updates,
            skill_center_versions,
            skill_center_prepare_rollback,
            skill_center_apply_update,
            skill_center_sync_update,
            skill_center_import,
            skill_center_set_trust,
            skill_center_delete_asset,
            skill_center_preview,
            skill_center_read_file,
            skill_center_discover,
            skill_center_deploy_batch,
            skill_center_undeploy,
            skill_center_undeploy_batch,
            skill_center_market_repositories,
            skill_center_market_repository_save,
            skill_center_market_repository_delete,
            skill_center_market_browse,
            skill_center_skills_sh_search,
            skill_center_market_install,
            skill_center_save_set,
            skill_center_delete_set,
            skill_center_apply_set,
            native_language::set_interface_language,
            git_settings_get,
            git_settings_save,
            git_status,
            git_diff,
            git_stage,
            git_unstage,
            git_discard,
            git_commit,
            git_branches,
            git_merge,
            git_merge_abort,
            git_remote,
            git_generate_commit_message,
            notification_history_list,
            notification_history_append,
            notification_history_import,
            notification_history_mark_all_read,
            notification_history_clear,
            workspace_list_directory,
            workspace_read_text,
            workspace_resolve_terminal_file,
            workspace_save_file_copy,
            workspace_search_files,
            workspace_quick_open,
            roundtable_status,
            roundtable_list,
            roundtable_thread,
            roundtable_request_thread,
            roundtable_send,
            roundtable_queue_message,
            roundtable_remove_queued,
            roundtable_resume_queue,
            roundtable_retry,
            roundtable_stop,
            roundtable_diff,
            workspace_media_path,
            workspace_open_path,
            workspace_write_text,
            workspace_reveal_path,
            worktree_management::worktree_branches,
            worktree_management::worktree_overview,
            worktree_management::worktree_set_root,
            worktree_management::worktree_clean,
            worktree_management::worktree_lifecycle_prepare,
            worktree_management::worktree_lifecycle_restore,
            worktree_lifecycle::worktree_lifecycle_get,
            worktree_lifecycle::worktree_lifecycle_save,
            browser_control::browser_control_get,
            browser_control::browser_control_save,
            browser_control::browser_control_ego_probe,
            general_settings::general_settings_get,
            app_help::app_check_update,
            app_updater::app_download_update,
            app_updater::app_install_update,
            app_help::app_data_directory,
            general_settings::general_settings_save,
            terminal_fonts::terminal_fonts_list,
            send_windows_unpacked_notification,
            list_projects,
            create_project,
            update_project,
            delete_project,
            edit_local_project,
            local_project_service_start,
            local_project_service_stop,
            local_project_service_logs,
            local_project_service_statuses,
            list_launch_presets,
            create_launch_preset,
            delete_launch_preset,
            codex_quota_monitor_status,
            list_codex_quota_notifications,
            check_codex_quota_updates,
            cid_list_accounts,
            cid_init_accounts,
            cid_add_account,
            cid_add_token,
            cid_use_account,
            cid_remove_account,
            restart_codex_app,
            claude_path,
            paste_clipboard_image,
            clipboard_has_image,
            clipboard_file_paths,
            write_pasted_files_to_temp,
            clipboard_image_file,
            paste_dropped_image,
            runtime_probe_all,
            runtime_check_updates,
            runtime_upgrade,
            runtime_install_environment,
            runtime_set_zcode_cli_path,
            runtime_chat_dependencies,
            runtime_install_latest_version,
            runtime_install_start,
            runtime_install_status,
            runtime_install_cancel,
            runtime_open_login,
            submit_session_prompt,
            launch_multi,
            launch_terminal,
            launch_runtime_session,
            cli_session_model_options,
            create_zcode_session, zcode_snapshot, start_zcode_session, send_zcode_message, edit_zcode_message, zcode_slash_command,  zcode_composer_catalog, zcode_attachment_info, set_zcode_model, set_zcode_permission_mode, zcode_queue_action,  recover_zcode_queue_input, answer_zcode_permission, cancel_zcode_turn,
            create_deepseek_harness_session,
            deepseek_harness_snapshot,
            start_deepseek_harness_session,
            set_deepseek_harness_model,
            control_deepseek_harness_session,
            send_deepseek_harness_message,
            answer_deepseek_harness_permission,
            cancel_deepseek_harness_turn,
            create_claude_chat_session,
            claude_chat_snapshot,
            start_claude_chat_session,
            set_claude_chat_config,
            send_claude_chat_message,
            answer_claude_chat_permission,
            cancel_claude_chat_turn,
            create_kimi_chat_session,
            kimi_chat_snapshot,
            start_kimi_chat_session,
            set_kimi_chat_config,
            send_kimi_chat_message,
            answer_kimi_chat_permission,
            cancel_kimi_chat_turn,
            create_opencode_chat_session,
            opencode_chat_snapshot,
            start_opencode_chat_session,
            set_opencode_chat_config,
            send_opencode_chat_message,
            answer_opencode_chat_permission,
            cancel_opencode_chat_turn,
            create_codex_chat_session,
            codex_chat_snapshot,
            start_codex_chat_session,
            set_codex_chat_config,
            control_codex_chat_goal,
            send_codex_chat_message,
            get_codex_chat_plugins,
            answer_codex_chat_permission,
            cancel_codex_chat_turn,
            create_pi_chat_session,
            pi_chat_snapshot,
            start_pi_chat_session,
            set_pi_chat_config,
            send_pi_chat_message,
            answer_pi_chat_permission,
            cancel_pi_chat_turn,
            list_sessions,
            list_archived_sessions,
            list_approval_cards,
            respond_session_approval,
            set_session_approval_policy,
            session_snapshot,
            session_usages,
            session_telemetry,
            session_transcript,
            resume_session,
            rename_session,
            stop_session,
            archive_session,
            restore_archived_session,
            archive_project_sessions,
            delete_session,
            delete_all_sessions,
            acp_start,
            acp_new_session,
            acp_prompt,
            acp_cancel,
            list_automations,
            run_automation_now,
            stop_automation_run,
            acknowledge_automation_run,
            create_automation,
            update_automation,
            set_automation_enabled,
            delete_automation,
            preview_cron_trigger,
            automation_tick,
            optimize_prompt,
            pty_poll_all,
            pty_input,
            pty_resize,
            pty_kill_all,
            show_notification_overlay,
            notification_overlay_current,
            notification_overlay_ready,
            close_notification_overlay,
            focus_main_from_notification,
            browser_panel::browser_panel_open,
            browser_panel::browser_panel_close,
            browser_panel::browser_panel_set_bounds,
            browser_panel::browser_panel_set_visible,
            browser_panel::browser_panel_navigate,
            browser_panel::browser_panel_history,
            browser_panel::browser_panel_current_url,
        ]; move |invoke:tauri::ipc::Invoke<tauri::Wry>| {
            if test_profile::active() && !test_profile::allowed_command(invoke.message.command()) {
                invoke.resolver.reject(test_profile::BLOCKED_MESSAGE);true
            } else { handler(invoke) }
        } })
        .build(context)
        .expect("error while building crewvela")
        .run(|app, event| {
            // Native application-menu or system termination can skip WindowEvent::CloseRequested.
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<roundtable::RoundtableState>() {
                    if let Ok(manager) = state.manager() {
                        if manager.has_active() {
                            if let Err(error) = manager.shutdown(std::time::Duration::from_secs(10)) {
                                eprintln!("[crewvela] 退出时无法确认圆桌进程已停止：{error:#}");
                            }
                        }
                    }
                }
            }
        });
}

fn report_shutdown_failure<R: tauri::Runtime>(app: &AppHandle<R>, message: impl Into<String>) -> bool {
    let message = message.into();
    eprintln!("[crewvela] {message}");
    let _ = app.emit("app-shutdown-error", message);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
    false
}

/// 全量停机：停掉所有原生聊天 ACP 会话、PTY与控制面后退出。
/// 真关窗（未开托盘）与托盘「退出」共用；返回 false = 某一步失败已发事件、勿退出。
fn shutdown_all_sessions<R: tauri::Runtime>(app: &AppHandle<R>) -> bool {
    let runtime_shutdown = if let Some(admission) = app.try_state::<runtime_admission::RuntimeAdmission>() {
        match admission.begin_shutdown(std::time::Duration::from_secs(10)) {
            Ok(guard) => Some(guard),
            Err(error) => return report_shutdown_failure(app, format!("等待会话启动结束失败，未退出应用：{error:#}")),
        }
    } else { None };
    if let Some(state) = app.try_state::<roundtable::RoundtableState>() {
        let result = state.manager().map_or(Ok(()), |manager| manager.shutdown(std::time::Duration::from_secs(10)));
        if let Err(error) = result {
            return report_shutdown_failure(app, format!("圆桌任务停止未确认，未退出应用：{error:#}"));
        }
    }
    if let Some(services) = app.try_state::<project_preview::LocalProjectServices>() {
        if let Err(error) = services.stop_all() {
            return report_shutdown_failure(app, format!("开发服务停止未确认，未退出应用：{error:#}"));
        }
    }
    if let (Some(m), Some(sessions)) = (
        app.try_state::<NativeAcpSessions>(),
        app.try_state::<SessionManager>(),
    ) {
        if let Err(error) = m.stop_all(&sessions, app) {
            let _ = app.emit("deepseek-harness-error", format!("停止 DeepSeek Harness 会话失败，未退出应用：{error}"));
            return report_shutdown_failure(app, format!("停止会话失败，未退出应用：{error}"));
        }
    }
    if let (Some(m), Some(sessions)) = (app.try_state::<NativeZCodeSessions>(), app.try_state::<SessionManager>()) {
        if let Err(error) = m.stop_all(&sessions, app) {
            let _ = app.emit("zcode-session-error", error.to_string());
            return report_shutdown_failure(app, format!("停止会话失败，未退出应用：{error}"));
        }
    }
    if let (Some(m), Some(sessions)) = (app.try_state::<NativeClaudeSessions>(), app.try_state::<SessionManager>()) {
        if let Err(error) = m.0.stop_all(&sessions, app) {
            let _ = app.emit(NativeChatFlavor::ClaudeChat.error_event_name(), error.to_string());
            return report_shutdown_failure(app, format!("停止会话失败，未退出应用：{error}"));
        }
    }
    if let (Some(m), Some(sessions)) = (app.try_state::<NativeKimiSessions>(), app.try_state::<SessionManager>()) {
        if let Err(error) = m.0.stop_all(&sessions, app) {
            let _ = app.emit(NativeChatFlavor::KimiChat.error_event_name(), error.to_string());
            return report_shutdown_failure(app, format!("停止会话失败，未退出应用：{error}"));
        }
    }
    if let (Some(m), Some(sessions)) = (app.try_state::<NativeCodexChatSessions>(), app.try_state::<SessionManager>()) {
        if let Err(error) = m.0.stop_all(&sessions, app) {
            let _ = app.emit(NativeChatFlavor::CodexChat.error_event_name(), error.to_string());
            return report_shutdown_failure(app, format!("停止会话失败，未退出应用：{error}"));
        }
    }
    if let (Some(m), Some(sessions)) = (app.try_state::<NativeOpenCodeChatSessions>(), app.try_state::<SessionManager>()) {
        if let Err(error) = m.0.stop_all(&sessions, app) {
            let _ = app.emit(NativeChatFlavor::OpenCodeChat.error_event_name(), error.to_string());
            return report_shutdown_failure(app, format!("停止会话失败，未退出应用：{error}"));
        }
    }
    if let (Some(m), Some(sessions)) = (app.try_state::<native_pi_sessions::NativePiSessions>(), app.try_state::<SessionManager>()) {
        if let Err(error) = m.stop_all(&sessions, app) {
            let _ = app.emit("pi-chat-error", error.to_string());
            return report_shutdown_failure(app, format!("停止会话失败，未退出应用：{error}"));
        }
    }
    if let Some(m) = app.try_state::<PtyManager>() {
        if let Err(error) = m.kill_all() {
            let _ = app.emit("pty-stop-error", format!("终端停止未确认，保留窗口和队列：{error}"));
            return report_shutdown_failure(app, format!("停止会话失败，未退出应用：{error}"));
        }
    }
    if let Some(m) = app.try_state::<AcpManager>() {
        if let Err(error) = m.stop() {
            let _ = app.emit("acp-error", format!("ACP 停止未确认，未退出应用：{error}"));
            return report_shutdown_failure(app, format!("停止会话失败，未退出应用：{error}"));
        }
    }
    if let Some(m) = app.try_state::<SessionManager>() {
        if let Err(error) = m.mark_all_stopped() {
            let _ = app.emit("pty-stop-error", format!("停止状态保存失败，未退出应用：{error}"));
            return report_shutdown_failure(app, format!("停止会话失败，未退出应用：{error}"));
        }
    }
    if let Some(m) = app.try_state::<SessionActionQueue>() {
        m.clear();
    }
    if let Some(guard) = runtime_shutdown { guard.commit(); }
    app.exit(0);
    true
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// 系统托盘（通用设置「关闭窗口时隐藏到托盘」的载体）：
/// 右键菜单 显示/退出；左键单击直接唤回主窗口。
fn setup_tray(app: &tauri::App) -> anyhow::Result<()> {
    if test_profile::active() { return Ok(()); }
    use tauri::menu::Menu;
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let (show_label, quit_label) = native_language::InterfaceLanguage::load().tray_labels();
    let show = tauri::menu::MenuItem::with_id(app, "show", show_label, true, None::<&str>)?;
    let quit = tauri::menu::MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let mut builder = TrayIconBuilder::with_id("crewvela-tray")
        .tooltip("CrewVela")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "quit" => {
                if !shutdown_all_sessions(app) {
                    eprintln!("[crewvela] 托盘退出时部分会话停止失败，保留窗口和进程跟踪");
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    app.manage(native_language::TrayMenuItems { show, quit });
    Ok(())
}

#[cfg(all(test, windows))]
mod terminal_launch_acceptance;

#[cfg(test)]
mod tests {

    #[tokio::test(flavor = "current_thread")]
    async fn audit_blocking_commands_leave_the_event_loop_responsive_and_preserve_errors() {
        let (release, wait) = std::sync::mpsc::channel();
        let task = super::blocking_command(move || {
            wait.recv_timeout(std::time::Duration::from_secs(2)).map_err(super::to_err)?;
            Ok(42)
        });
        tokio::pin!(task);
        let still_running = tokio::time::timeout(std::time::Duration::from_millis(50), &mut task).await;
        release.send(()).unwrap();
        assert!(still_running.is_err(), "the event-loop timer must fire while the worker waits");
        assert_eq!(task.await.unwrap(), 42);
        assert_eq!(super::blocking_command(|| Err::<(), _>("fixture failure".to_string())).await.unwrap_err(), "fixture failure");
    }

    #[tokio::test]
    async fn audit_workspace_command_roundtrip_preserves_conflicts_and_path_boundaries() {
        let root = std::env::temp_dir().join(format!("crewvela-command-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("test.txt"), "before").unwrap();
        let dir = root.to_string_lossy().into_owned();
        assert_eq!(super::workspace_list_directory(dir.clone(), "".into()).await.unwrap().len(), 1);
        assert_eq!(super::workspace_read_text(dir.clone(), "test.txt".into()).await.unwrap(), "before");
        super::workspace_write_text(dir.clone(), "test.txt".into(), "after".into(), "before".into()).await.unwrap();
        let conflict = super::workspace_write_text(dir.clone(), "test.txt".into(), "stale".into(), "before".into()).await;
        assert!(conflict.unwrap_err().contains("其他程序修改"));
        assert!(super::workspace_read_text(dir.clone(), "../outside.txt".into()).await.is_err());
        assert_eq!(std::fs::read_to_string(root.join("test.txt")).unwrap(), "after");
        std::fs::remove_dir_all(root).unwrap();
    }
    use super::*;

    #[cfg(windows)]
    pub(crate) fn lifecycle_node_pty(ptys: &PtyManager, app_id: &str, exit_root: bool) -> (u32, u32, u32) {
        let mut command = std::process::Command::new(which::which("node").unwrap());
        command.args(["-e", if exit_root {
            "const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore',windowsHide:true});console.log('ROOT_PID='+process.pid+' CHILD_PID='+c.pid);c.unref();process.exit(7)"
        } else { "console.log('ROOT_PID='+process.pid+' CHILD_PID=0');setInterval(()=>{},1000)" }]);
        let id = ptys.open_agent_program(&command, app_id, false).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut output = String::new();
        loop {
            if let Some(chunk) = ptys.poll_all().remove(&id) { output.push_str(&chunk.data); }
            let number = |label: &str| output.split(label).nth(1).and_then(|tail| tail.split(|c: char| !c.is_ascii_digit()).next()).and_then(|pid| pid.parse::<u32>().ok());
            if let (Some(root), Some(child)) = (number("ROOT_PID="), number("CHILD_PID=")) {
                if !exit_root || !ptys.is_running(id) { return (id, root, child); }
            }
            assert!(std::time::Instant::now() < deadline, "{output}");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    #[cfg(windows)]
    fn lifecycle_process_exists(pid: u32) -> bool {
        let output = std::process::Command::new("tasklist.exe").args(["/FO", "CSV", "/NH"]).output().unwrap();
        assert!(output.status.success());
        String::from_utf8_lossy(&output.stdout).lines().any(|line| line.split("\",\"").nth(1).and_then(|field| field.trim_matches('"').parse::<u32>().ok()) == Some(pid))
    }

    #[cfg(windows)]
    #[test]
    fn lifecycle_stale_exit_chunk_cannot_clear_restored_binding_and_failed_tree_stop_keeps_messages() {
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create_runtime(NewRuntimeSession { runtime_kind:"codex".into(), cwd:root.display().to_string(), project_id:None }).unwrap();
        let ptys = PtyManager::new();
        let (a, root_pid, child_pid) = lifecycle_node_pty(&ptys, &record.id, true);
        sessions.attach_runtime(&record.id, a).unwrap();
        assert!(lifecycle_process_exists(child_pid), "fixture child must survive its root");
        let mut chunks = ptys.poll_all();
        assert_eq!(chunks[&a].code, Some(7));
        let queue = SessionActionQueue::new();
        queue.enqueue_message(&record.id, QueuedMessage::new("keep before confirmed stop".into()));
        let automations = AutomationManager::new();
        let refusal = acp::TestStopFailureGuard::new(root_pid);
        assert!(process_polled_session_exits(&mut chunks, &ptys, &sessions, &queue, &automations).is_err());
        assert_eq!(sessions.get(&record.id).unwrap().pty_id, Some(a));
        assert!(queue.peek_next(&record.id).is_some());
        assert!(lifecycle_process_exists(child_pid));
        drop(refusal);
        process_polled_session_exits(&mut chunks, &ptys, &sessions, &queue, &automations).unwrap();
        assert!(sessions.get(&record.id).unwrap().pty_id.is_none());
        assert!(queue.peek_next(&record.id).is_none());
        assert!(!lifecycle_process_exists(child_pid));
        let (b, _, _) = lifecycle_node_pty(&ptys, &record.id, false);
        sessions.attach_runtime(&record.id, b).unwrap();
        queue.enqueue_message(&record.id, QueuedMessage::new("restored B message".into()));
        process_polled_session_exits(&mut chunks, &ptys, &sessions, &queue, &automations).unwrap();
        assert_eq!(sessions.get(&record.id).unwrap().pty_id, Some(b));
        assert_eq!(sessions.get(&record.id).unwrap().status, SessionStatus::Running);
        assert_eq!(queue.peek_next(&record.id).unwrap().body, "restored B message");
        assert!(ptys.is_running(b));
        ptys.kill(b).unwrap(); sessions.mark_stopped(&record.id).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn lifecycle_fixed_delete_batch_preserves_new_attached_session_and_refuses_old_unverified_stop() {
        let (root, sessions) = lifecycle_fixture();
        let old = sessions.create_runtime(NewRuntimeSession { runtime_kind:"codex".into(), cwd:root.display().to_string(), project_id:None }).unwrap();
        let ptys = PtyManager::new();
        let (old_pty, old_pid, _) = lifecycle_node_pty(&ptys, &old.id, false);
        sessions.attach_runtime(&old.id, old_pty).unwrap();
        let batch = sessions.list();
        // Deterministic barrier between snapshot and per-item cleanup.
        let fresh = sessions.create_runtime(NewRuntimeSession { runtime_kind:"codex".into(), cwd:root.display().to_string(), project_id:None }).unwrap();
        let (fresh_pty, _, _) = lifecycle_node_pty(&ptys, &fresh.id, false);
        sessions.attach_runtime(&fresh.id, fresh_pty).unwrap();
        let queue = SessionActionQueue::new();
        queue.enqueue_message(&old.id, QueuedMessage::new("keep old failure".into()));
        queue.enqueue_message(&fresh.id, QueuedMessage::new("keep new session".into()));
        let refusal = acp::TestStopFailureGuard::new(old_pid);
        let delete = |id: &str| {
            let lifecycle = sessions.lifecycle_lock(id); let _guard = lifecycle.lock().unwrap();
            detach_session_runtime(id, &ptys, &sessions, &queue)?;
            sessions.delete(id).map_err(to_err)
        };
        assert!(delete_session_batch(batch.clone(), delete).is_err());
        assert_eq!(sessions.get(&old.id).unwrap().pty_id, Some(old_pty));
        assert!(queue.peek_next(&old.id).is_some());
        assert!(sessions.get(&fresh.id).is_some()); assert!(ptys.is_running(fresh_pty));
        drop(refusal);
        assert_eq!(delete_session_batch(batch, delete).unwrap(), 1);
        assert!(sessions.get(&old.id).is_none());
        assert_eq!(sessions.get(&fresh.id).unwrap().pty_id, Some(fresh_pty));
        assert!(queue.peek_next(&fresh.id).is_some());
        assert!(ptys.is_running(fresh_pty));
        ptys.kill(fresh_pty).unwrap(); sessions.mark_stopped(&fresh.id).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    fn approval_recorder_pty(ptys: &PtyManager, app_id: &str, input_file: &std::path::Path) -> u32 {
        let mut command = std::process::Command::new(which::which("node").unwrap());
        command.args(["-e", "const fs=require('node:fs'),file=process.argv[1];if(process.stdin.setRawMode)process.stdin.setRawMode(true);process.stdin.on('data',bytes=>fs.appendFileSync(file,bytes));console.log('RECORDER_READY');setInterval(()=>{},1000)"]).arg(input_file);
        let id = ptys.open_agent_program(&command, app_id, false).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut output = String::new();
        while !output.contains("RECORDER_READY") {
            output.push_str(&ptys.poll_all().remove(&id).unwrap().data);
            assert!(std::time::Instant::now() < deadline, "{output}");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        id
    }

    #[cfg(windows)]
    #[test]
    fn lifecycle_old_approval_card_never_writes_new_pty_or_new_waiting_generation() {
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create(sessions::NewSession { provider_id:"fixture".into(), provider_name:"fixture".into(), cwd:root.display().to_string(), yolo:false, auto_mode:false, project_id:None }).unwrap();
        let ptys = PtyManager::new();
        let first = approval_recorder_pty(&ptys, &record.id, &root.join("input-a"));
        sessions.attach_runtime(&record.id, first).unwrap();
        let notification = serde_json::json!({"session_id":record.claude_session_id,"hook_event_name":"Notification","notification_type":"permission_prompt","message":"fixture tool approval"});
        sessions.apply_hook_value(&notification).unwrap();
        let old = collect_approval_cards(&sessions).pop().unwrap();
        ptys.kill(first).unwrap(); sessions.mark_stopped(&record.id).unwrap();
        let input = root.join("input-b");
        let second = approval_recorder_pty(&ptys, &record.id, &input);
        sessions.attach_runtime(&record.id, second).unwrap(); sessions.apply_hook_value(&notification).unwrap();
        let current = collect_approval_cards(&sessions).pop().unwrap();
        assert_ne!(old.pty_id, current.pty_id);
        assert!(respond_session_approval_inner(&record.id, ApprovalDecision::Allow, old.pty_id, old.waiting_since, &ptys, &sessions, &SessionActionQueue::new()).is_err());
        assert!(!input.exists(), "stale A card must send zero keys to actual B process");
        assert_eq!(sessions.get(&record.id).unwrap().status, SessionStatus::Waiting);
        respond_session_approval_inner(&record.id, ApprovalDecision::Allow, current.pty_id, current.waiting_since, &ptys, &sessions, &SessionActionQueue::new()).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        let sent = loop {
            if let Ok(bytes) = std::fs::read(&input) { if bytes.contains(&b'1') { break bytes; } }
            assert!(std::time::Instant::now() < deadline, "valid approval did not reach actual PTY child");
            std::thread::sleep(std::time::Duration::from_millis(10));
        };
        assert_eq!(sent.iter().filter(|byte| **byte == b'1').count(), 1);
        assert!(respond_session_approval_inner(&record.id, ApprovalDecision::Allow, current.pty_id, current.waiting_since, &ptys, &sessions, &SessionActionQueue::new()).is_err());
        sessions.apply_hook_value(&notification).unwrap();
        let next = collect_approval_cards(&sessions).pop().unwrap();
        assert!(next.waiting_since > current.waiting_since);
        assert_eq!(next.pty_id, current.pty_id);
        assert!(respond_session_approval_inner(&record.id, ApprovalDecision::Allow, current.pty_id, current.waiting_since, &ptys, &sessions, &SessionActionQueue::new()).is_err());
        assert_eq!(std::fs::read(&input).unwrap(), sent, "old same-PTY waiting generation must send zero keys");
        respond_session_approval_inner(&record.id, ApprovalDecision::Deny, next.pty_id, next.waiting_since, &ptys, &sessions, &SessionActionQueue::new()).unwrap();
        assert!(respond_session_approval_inner(&record.id, ApprovalDecision::Deny, next.pty_id, next.waiting_since, &ptys, &sessions, &SessionActionQueue::new()).is_err());
        ptys.kill(second).unwrap(); sessions.mark_stopped(&record.id).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn lifecycle_shutdown_refusal_keeps_window_session_binding_and_queue() {
        use tauri::Listener;
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create_runtime(NewRuntimeSession { runtime_kind:"codex".into(), cwd:root.display().to_string(), project_id:None }).unwrap();
        let ptys = PtyManager::new();
        let (pty, root_pid, _) = lifecycle_node_pty(&ptys, &record.id, false);
        sessions.attach_runtime(&record.id, pty).unwrap();
        let queue = SessionActionQueue::new();
        queue.enqueue_message(&record.id, QueuedMessage::new("keep on refused quit".into()));
        let app = tauri::test::mock_app();
        app.manage(sessions.clone()); app.manage(ptys.clone()); app.manage(queue);
        let errors = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = std::sync::Arc::clone(&errors);
        app.listen("app-shutdown-error", move |event| captured.lock().unwrap().push(event.payload().to_string()));
        let refusal = acp::TestStopFailureGuard::new(root_pid);
        assert!(!shutdown_all_sessions(app.handle()));
        assert_eq!(sessions.get(&record.id).unwrap().pty_id, Some(pty));
        assert_eq!(sessions.get(&record.id).unwrap().status, SessionStatus::Running);
        assert!(app.state::<SessionActionQueue>().peek_next(&record.id).is_some());
        assert!(ptys.is_running(pty)); assert!(!errors.lock().unwrap().is_empty());
        drop(refusal);
        ptys.kill(pty).unwrap(); sessions.mark_stopped(&record.id).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lifecycle_closed_runtime_admission_rejects_legacy_acp_entry_points() {
        let admission = runtime_admission::RuntimeAdmission::default();
        admission.begin_shutdown(std::time::Duration::from_secs(1)).unwrap().commit();
        let manager = AcpManager::default();
        for new_session in [false, true] {
            let error = start_legacy_acp(&manager, &admission, "unused-before-spawn", None, new_session).unwrap_err();
            assert!(error.contains("正在退出"));
        }
        manager.stop().unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn lifecycle_real_pty_exit_poll_preserves_trailing_output_marker() {
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create_runtime(NewRuntimeSession { runtime_kind:"codex".into(), cwd:root.display().to_string(), project_id:None }).unwrap();
        let ptys = PtyManager::new();
        let mut command = std::process::Command::new(which::which("node").unwrap());
        command.args(["-e", "process.stdout.write('x'.repeat(1024*1024),()=>process.stdout.write('UNIQUE_COMPLETE_TAIL_MARKER',()=>process.exit(0)));"]);
        let pty = ptys.open_agent_program(&command, &record.id, false).unwrap();
        sessions.attach_runtime(&record.id, pty).unwrap();
        let queue = SessionActionQueue::new(); let automations = AutomationManager::new();
        let mut output = String::new();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            let mut chunks = ptys.poll_all();
            process_polled_session_exits(&mut chunks, &ptys, &sessions, &queue, &automations).unwrap();
            if let Some(chunk) = chunks.get(&pty) { output.push_str(&chunk.data); }
            if sessions.get(&record.id).unwrap().pty_id.is_none() { break; }
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        assert!(output.contains("UNIQUE_COMPLETE_TAIL_MARKER"), "real exit polling lost CLI trailing marker ({} bytes observed)", output.len());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn lifecycle_verified_exit_with_missing_reader_eof_warns_and_settles_binding() {
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create_runtime(NewRuntimeSession { runtime_kind:"codex".into(), cwd:root.display().to_string(), project_id:None }).unwrap();
        let ptys = PtyManager::new();
        PtyManager::suppress_next_fixture_reader_eof();
        let mut command = std::process::Command::new(which::which("node").unwrap());
        command.args(["-e", "process.stdout.write('available fixture output',()=>process.exit(0));"]);
        let pty = ptys.open_agent_program(&command, &record.id, false).unwrap();
        sessions.attach_runtime(&record.id, pty).unwrap();
        let queue = SessionActionQueue::new();
        queue.enqueue_message(&record.id, QueuedMessage::new("discard after verified exit".into()));
        let automations = AutomationManager::new(); let mut output = String::new();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            let mut chunks = ptys.poll_all();
            process_polled_session_exits(&mut chunks, &ptys, &sessions, &queue, &automations).unwrap();
            if let Some(chunk) = chunks.get(&pty) { output.push_str(&chunk.data); }
            if sessions.get(&record.id).unwrap().pty_id.is_none() { break; }
            assert!(std::time::Instant::now() < deadline); std::thread::sleep(std::time::Duration::from_millis(1));
        }
        assert!(output.contains("available fixture output"));
        assert!(output.contains("[输出警告]") && output.contains("尾部输出可能不完整"));
        let final_record = sessions.get(&record.id).unwrap();
        assert!(final_record.pty_id.is_none()); assert_ne!(final_record.status, SessionStatus::Running);
        assert!(ptys.poll_all().is_empty()); assert!(queue.peek_next(&record.id).is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    fn lifecycle_fixture() -> (std::path::PathBuf, SessionManager) {
        let root = std::env::temp_dir().join(format!("lifecycle-guards-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let sessions = SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        (root, sessions)
    }

    #[test]
    fn lifecycle_delete_failed_native_launches_without_locators() {
        let (root, sessions) = lifecycle_fixture();
        let app = tauri::test::mock_app();
        let ptys = PtyManager::new();
        let queue = SessionActionQueue::new();
        let deepseek = NativeAcpSessions::open_at(root.join("deepseek.json")).unwrap();
        let claude = NativeClaudeSessions(NativeAcpSessions::open_at_flavor(root.join("claude.json"), NativeChatFlavor::ClaudeChat).unwrap());
        let kimi = NativeKimiSessions(NativeAcpSessions::open_at_flavor(root.join("kimi.json"), NativeChatFlavor::KimiChat).unwrap());
        let codex = NativeCodexChatSessions(NativeAcpSessions::open_at_flavor(root.join("codex.json"), NativeChatFlavor::CodexChat).unwrap());
        let opencode = NativeOpenCodeChatSessions(NativeAcpSessions::open_at_flavor(root.join("opencode.json"), NativeChatFlavor::OpenCodeChat).unwrap());
        let pi = NativePiSessions::open_at(root.join("pi.json")).unwrap();
        let zcode = NativeZCodeSessions::open_at(root.join("zcode.json")).unwrap();
        let retained = sessions.create_runtime(NewRuntimeSession {
            runtime_kind: "deepseek_harness".into(), cwd: root.display().to_string(), project_id: None,
        }).unwrap();
        deepseek.register(&retained.id, &retained.cwd).unwrap();
        let retained_history = std::fs::read(root.join("deepseek.json")).unwrap();
        let mut failures = Vec::new();
        for kind in ["deepseek_harness", "claude_chat", "kimi_chat", "codex_chat", "opencode_chat", "pi_chat"] {
            // A failed launch can persist the outer record before registration.
            let record = sessions.create_runtime(NewRuntimeSession {
                runtime_kind: kind.into(), cwd: root.display().to_string(), project_id: None,
            }).unwrap();
            let result = delete_session_inner(app.handle(), &record.id, &ptys, &sessions, &queue, None,
                    &deepseek, &zcode, &claude, &kimi, &codex, &pi, &opencode);
            if let Err(error) = result { failures.push(format!("{kind}: {error}")); }
            else { assert!(sessions.get(&record.id).is_none(), "{kind}"); }
        }
        assert!(failures.is_empty(), "{}", failures.join("; "));
        assert!(sessions.get(&retained.id).is_some());
        assert!(deepseek.contains(&retained.id));
        assert_eq!(std::fs::read(root.join("deepseek.json")).unwrap(), retained_history);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lifecycle_automation_direct_target_rechecks_retired_and_archived_at_creation_and_execution() {
        let (root, sessions) = lifecycle_fixture();
        let automations = AutomationManager::new();
        let queue = SessionActionQueue::new();
        {
            let record = sessions.create_runtime(NewRuntimeSession {runtime_kind:"codex".into(),cwd:root.display().to_string(),project_id:None}).unwrap();
            let action = AutomationAction::Message { session_id:record.id.clone(), body:"must not enqueue".into(), project_id:None, agent_id:None };
            // Simulate a definition created before its target became history.
            let input = NewAutomation { name:"old direct target".into(), trigger:automation::AutomationTrigger::Once { at:1 }, action:action.clone(), max_runs:None, max_consecutive_failures:Some(1), overlap_policy: automation::OverlapPolicy::Allow };
            let legacy = automations.create(input.clone(), automation::now_millis()).unwrap();
            sessions.archive(&record.id).unwrap();
            assert!(create_automation_inner(input.clone(), &sessions, &automations).is_err());
            let before_edit = serde_json::to_value(automations.list()).unwrap();
            assert!(save_automation_inner(Some(&legacy.id), input, &sessions, &automations).is_err());
            assert_eq!(serde_json::to_value(automations.list()).unwrap(), before_edit);
            dispatch_due_automations(&PtyManager::new(), &sessions, &queue, &automations).unwrap();
            assert!(queue.peek_next(&record.id).is_none());
            let task = automations.list().into_iter().find(|task| task.id == legacy.id).unwrap();
            assert_eq!(task.run_count, 1);
            assert_eq!(task.consecutive_failures, 1);
            assert!(!task.enabled);
            assert_eq!(task.recent_runs.len(), 1);
            assert!(!task.recent_runs[0].ok);
            assert!(task.recent_runs[0].detail.contains("归档"));
        }
        let (ok, detail) = execute_automation_action(&AutomationAction::Message { session_id:"不存在的会话标识".into(), body:"text".into(), project_id:None, agent_id:None }, &PtyManager::new(), &sessions, &queue);
        assert!(!ok); assert!(detail.contains("目标会话不存在"));
        drop(sessions); std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn automation_message_reports_disk_failure_without_publishing_a_delivery() {
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create_runtime(NewRuntimeSession { runtime_kind: "codex".into(), cwd: root.display().to_string(), project_id: None }).unwrap();
        let mailbox = root.join("mailbox.json");
        let queue = SessionActionQueue::open_at(mailbox.clone()).unwrap();
        std::fs::create_dir(&mailbox).unwrap();
        let action = AutomationAction::Message { session_id: record.id.clone(), body: "test".into(), project_id: None, agent_id: None };
        let (ok, detail) = execute_automation_action(&action, &PtyManager::new(), &sessions, &queue);
        assert!(!ok && detail.contains("持久化失败"), "{detail}");
        assert!(queue.peek_next(&record.id).is_none());
        std::fs::remove_dir(&mailbox).unwrap();
        assert!(execute_automation_action(&action, &PtyManager::new(), &sessions, &queue).0);
        drop(queue);
        let reopened = SessionActionQueue::open_at(mailbox).unwrap();
        assert_eq!(reopened.peek_next(&record.id).unwrap().body, "test");
        drop(reopened); drop(sessions);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lifecycle_zcode_ui_wrapper_releases_lifecycle_while_waiting_for_native_queue_ack() {
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create_runtime(NewRuntimeSession { runtime_kind:"zcode".into(), cwd:root.display().to_string(), project_id:None }).unwrap();
        let mut manager = NativeZCodeSessions::open_at(root.join("zcode.json")).unwrap();
        manager.test_peer = Some((std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/native-zcode-agent.mjs"), "queue_slow".into()));
        manager.register(&record.id, &record.cwd).unwrap();
        let app = tauri::test::mock_app();
        manager.start(app.handle().clone(), &sessions, &record).unwrap();
        send_zcode_message_blocking(&sessions, &manager, &record.id, "current", &[], false).unwrap();
        std::thread::scope(|scope| {
            let pending = scope.spawn(|| send_zcode_message_blocking(&sessions, &manager, &record.id, "delayed", &[], false));
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            while !manager.snapshot(&record.id).unwrap().recoverable_inputs.iter().any(|input| input["text"] == "delayed") {
                assert!(std::time::Instant::now() < deadline); std::thread::sleep(std::time::Duration::from_millis(5));
            }
            assert!(!pending.is_finished());
            let started = std::time::Instant::now();
            stop_zcode_session_blocking(app.handle(), &record.id, &sessions, &manager).unwrap();
            assert!(started.elapsed() < std::time::Duration::from_secs(2), "UI stop must not wait for the native ACK lifecycle lock");
            let error = pending.join().unwrap().unwrap_err();
            assert!(error.to_string().starts_with("ZCODE_INPUT_UNCERTAIN:"), "{error:#}");
        });
        let recovered = NativeZCodeSessions::open_at(root.join("zcode.json")).unwrap().snapshot(&record.id).unwrap().recoverable_inputs;
        assert_eq!(recovered.len(), 1); assert_eq!(recovered[0]["text"], "delayed");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lifecycle_zcode_input_admission_holds_the_session_lock() {
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create_runtime(NewRuntimeSession { runtime_kind:"zcode".into(), cwd:root.display().to_string(), project_id:None }).unwrap();
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let (sessions_ref, id) = (&sessions, &record.id);
            let admitting = scope.spawn(move || zcode_input_admission(sessions_ref, id, || {
                entered_tx.send(()).unwrap(); release_rx.recv().unwrap();
                Err(anyhow::anyhow!("fixture admission refused before any send"))
            }));
            entered_rx.recv().unwrap();
            let lifecycle = sessions.lifecycle_lock(&record.id);
            assert!(lifecycle.try_lock().is_err(), "delete must not cross admission");
            release_tx.send(()).unwrap();
            assert!(admitting.join().unwrap().is_err());
            assert!(lifecycle.try_lock().is_ok());
        });
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_runtime_location_rejects_unknown_project_and_other_directory() {
        let root = std::env::temp_dir().join(format!("crewvela-project-runtime-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("project")).unwrap();
        std::fs::create_dir_all(root.join("other")).unwrap();
        let project = projects::Project { id: "project".into(), name: "Project".into(),
            path: root.join("project").display().to_string(), badge_color: "blue".into(), created_at: 0, updated_at: 0,
            archived_at: None, last_opened_at: None, launch: None };
        assert!(runtime_project_cwd(Some(project.path.clone()), Some("unknown"), |_| Ok(None)).is_err());
        assert!(runtime_project_cwd(Some(root.join("other").display().to_string()), Some("project"), |_| Ok(Some(project.clone()))).is_err());
        assert_eq!(runtime_project_cwd(None, Some("project"), |_| Ok(Some(project.clone()))).unwrap(), project.path);
        assert_eq!(runtime_project_cwd(Some(root.join("project/.").display().to_string()), Some("project"), |_| Ok(Some(project.clone()))).unwrap(), root.join("project/.").display().to_string());
        let cwd = root.join("other").display().to_string();
        assert_eq!(runtime_project_cwd(Some(cwd.clone()), None, |_| panic!("legacy global creation must not look up a project")).unwrap(), cwd);
        let sessions = SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let legacy = sessions.create_runtime(NewRuntimeSession { runtime_kind: "codex".into(), cwd, project_id: None }).unwrap();
        assert!(legacy.project_id.is_none());
        for runtime in ["codex", "kimi_code", "pi", "opencode", "deepseek_harness"] {
            let record = sessions.create_runtime(NewRuntimeSession { runtime_kind: runtime.into(), cwd: project.path.clone(), project_id: Some(project.id.clone()) }).unwrap();
            assert_eq!(record.project_id.as_deref(), Some("project"));
            assert_eq!(record.cwd, project.path);
            assert_eq!(record.agent_runtime_kind.as_deref(), Some(runtime));
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn final_session_exit_triggers_failed_automation_in_same_poll() {
        let root =
            std::env::temp_dir().join(format!("crewvela-final-exit-{}", uuid::Uuid::new_v4()));
        let sessions =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let session = sessions
            .create_runtime(sessions::NewRuntimeSession {
                runtime_kind: "codex".into(),
                cwd: ".".into(),
                project_id: None,
            })
            .unwrap();
        let automations = AutomationManager::new();
        let task = automations
            .create(
                NewAutomation {
                    name: "退出提醒".into(),
                    trigger: automation::AutomationTrigger::OnSessionEvent {
                        event: SessionEventKind::Failed,
                    },
                    action: AutomationAction::Message { session_id: "missing-test-session".into(), project_id: None, agent_id: None,
                        body: "已失败".into(),
                    },
                    max_runs: None,
                    max_consecutive_failures: None, overlap_policy: automation::OverlapPolicy::Allow,
                },
                automation::now_millis(),
            )
            .unwrap();

        let ptys = PtyManager::new();
        let mut command = std::process::Command::new(which::which("node").unwrap());
        command.args(["-e", "process.exit(1)"]);
        let pty_id = ptys.open_agent_program(&command, &session.id, false).unwrap();
        sessions.attach_runtime(&session.id, pty_id).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut chunks = loop {
            let mut chunks = ptys.poll_all();
            if chunks.get(&pty_id).is_some_and(|chunk| chunk.code == Some(1)) { break chunks; }
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(std::time::Duration::from_millis(10));
        };
        process_polled_session_exits(&mut chunks, &ptys, &sessions, &SessionActionQueue::new(), &automations).unwrap();
        let fired = automations
            .list()
            .into_iter()
            .find(|item| item.id == task.id)
            .unwrap();
        assert_eq!(fired.run_count, 1);
        assert_eq!(fired.recent_runs.len(), 1);
        assert!(sessions.drain_transitions().is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_event_save_keeps_transition_for_retry() {
        let root =
            std::env::temp_dir().join(format!("crewvela-event-retry-{}", uuid::Uuid::new_v4()));
        let sessions =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let session = sessions
            .create_runtime(sessions::NewRuntimeSession {
                runtime_kind: "codex".into(),
                cwd: ".".into(),
                project_id: None,
            })
            .unwrap();
        let path = root.join("automations.json");
        let automations = AutomationManager::open_at(path.clone()).unwrap();
        let task = automations
            .create(
                NewAutomation {
                    name: "失败重试".into(),
                    trigger: automation::AutomationTrigger::OnSessionEvent {
                        event: SessionEventKind::Failed,
                    },
                    action: AutomationAction::Message { session_id: "missing-test-session".into(), project_id: None, agent_id: None,
                        body: "失败".into(),
                    },
                    max_runs: None,
                    max_consecutive_failures: None, overlap_policy: automation::OverlapPolicy::Allow,
                },
                automation::now_millis(),
            )
            .unwrap();
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        sessions.mark_exit(&session.id, 1).unwrap();
        assert!(dispatch_session_event_automations(
            &PtyManager::new(),
            &sessions,
            &SessionActionQueue::new(),
            &automations,
        )
        .is_err());
        std::fs::remove_dir(&path).unwrap();
        dispatch_session_event_automations(&PtyManager::new(), &sessions, &SessionActionQueue::new(), &automations)
        .unwrap();
        assert_eq!(
            automations
                .list()
                .into_iter()
                .find(|item| item.id == task.id)
                .unwrap()
                .run_count,
            1
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn claude_hook_readiness_survives_terminal_redraws() {
        let root =
            std::env::temp_dir().join(format!("cc-claude-readiness-{}", uuid::Uuid::new_v4()));
        let sessions =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let session = sessions
            .create_runtime(crate::sessions::NewRuntimeSession { runtime_kind: "claude_code".into(), cwd: ".".into(), project_id: None })
            .unwrap();
        sessions.attach_runtime(&session.id, 7).unwrap();
        let hook = |name: &str| {
            sessions
                .apply_hook_value(&serde_json::json!({
                    "session_id": session.claude_session_id,
                    "_crewvela_app_session_id": session.id,
                    "hook_event_name": name,
                }))
                .unwrap()
        };
        let redraw = |data: &str| {
            mark_interactive_runtime_prompts(
                &std::collections::HashMap::from([(
                    7,
                    pty::PtyChunk {
                        app_session_id: session.id.clone(),
                        data: data.into(),
                        running: true,
                        code: None,
                    },
                )]),
                &sessions,
            )
        };

        hook("SessionStart");
        assert!(sessions.is_ready_for_prompt(&session.id));
        redraw("Claude Code v2.1.285\n> \nbypass permissions on");
        assert!(
            sessions.is_ready_for_prompt(&session.id),
            "启动重绘不能撤销 Hook 就绪状态"
        );
        sessions.mark_prompt_dispatched(&session.id);
        redraw("> ");
        assert!(
            !sessions.is_ready_for_prompt(&session.id),
            "投递后不能因旧输入框再次就绪"
        );
        hook("UserPromptSubmit");
        redraw("Thinking...\nesc to interrupt");
        assert!(!sessions.is_ready_for_prompt(&session.id));
        hook("Stop");
        redraw("Worked for 2s\n> ");
        assert!(
            sessions.is_ready_for_prompt(&session.id),
            "完成重绘不能撤销 Hook 就绪状态"
        );
        sessions
            .apply_hook_value(&serde_json::json!({
                "session_id": session.claude_session_id,
                "_crewvela_app_session_id": session.id,
                "hook_event_name": "Notification",
                "notification_type": "permission_prompt",
            }))
            .unwrap();
        redraw("Allow once\n> ");
        assert!(
            !sessions.is_ready_for_prompt(&session.id),
            "审批等待仍由 Hook 阻止投递"
        );
        drop(sessions);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ordinary_runtime_hooks_preserve_permissions_and_reject_retired_cli() {
        let root = std::env::temp_dir().join(format!("cc-runtime-hooks-{}", uuid::Uuid::new_v4()));
        let sessions =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        for kind in [AgentRuntimeKind::ClaudeCode, AgentRuntimeKind::Codex] {
            let record = sessions
                .create_runtime(sessions::NewRuntimeSession {
                    runtime_kind: kind.as_str().into(),
                    cwd: ".".into(),
                    project_id: None,
                })
                .unwrap();
            let mut command = Command::new("runtime");
            configure_runtime_hooks(kind, &mut command, &record, &sessions).unwrap();
            let args = command
                .get_args()
                .map(|value| value.to_string_lossy().into_owned())
                .collect::<Vec<_>>();
            assert!(args.iter().any(|value| value.contains("session-hook") || value.contains("agent-turn-hook")));
            assert!(!args
                .iter()
                .any(|value| value.contains("bypass") || value.contains("skip-permissions")));
            if kind == AgentRuntimeKind::ClaudeCode {
                assert!(args.contains(&"--settings".into()));
                let settings: serde_json::Value =
                    serde_json::from_str(args.last().unwrap()).unwrap();
                assert!(settings["hooks"]["SessionStart"].is_array());
                assert!(settings["hooks"]["Stop"].is_array());
                assert_eq!(settings["env"]["CREWVELA_SESSION_ID"], record.id);
                // Local Claude launch must leave account, endpoint and model
                // selection to the CLI's own settings/environment.
                assert_eq!(record.provider_id, "local-runtime-claude_code");
                assert!(!settings.as_object().unwrap().contains_key("model"));
                assert!(settings["env"].as_object().unwrap().keys().all(|key| key.starts_with("CREWVELA_")));
                assert!(!args.iter().any(|arg| arg == "--model" || arg == "--setting-sources"));
                assert!(!command.get_envs().any(|(key, _)| key.to_string_lossy().starts_with("ANTHROPIC_")));
            }
        }
        assert!(sessions.create_runtime(sessions::NewRuntimeSession {
            runtime_kind: "minimax_code".into(), cwd: ".".into(), project_id: None,
        }).unwrap_err().to_string().contains("已移除"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "launches installed ZCode CLI and executes only local /help; no model request"]
    fn real_zcode_automation_executes_local_help_after_startup() {
        let root = std::env::temp_dir().join(format!("crewvela-zcode-automation-live-{}", uuid::Uuid::new_v4()));
        let sessions = SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let queue = SessionActionQueue::open_at(root.join("mailbox.json")).unwrap();
        let ptys = PtyManager::new();
        let action = AutomationAction::RunAgent { runtime_kind: AgentRuntimeKind::ZCodeCli, provider_id: None, model: None, cwd: root.display().to_string(), prompt: "/help".into() };
        let (ok, _) = execute_automation_action(&action, &ptys, &sessions, &queue);
        assert!(ok, "native ZCode automation startup failed");
        let record = sessions.list().into_iter().next().unwrap();
        let id = record.pty_id.unwrap();
        ptys.resize(id, 50, 180).unwrap();
        sessions.resize_runtime_prompt(&record.id, 50, 180);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(50);
        let mut received_help = false;
        let mut received_followup = false;
        let mut was_ready = false;
        while ptys.is_running(id) && std::time::Instant::now() < deadline {
            let chunks = ptys.poll_all();
            mark_interactive_runtime_prompts(&chunks, &sessions);
            was_ready |= sessions.is_ready_for_prompt(&record.id);
            queue.flush_ready(&sessions, &ptys);
            queue.flush_pending_submits(&sessions, &ptys);
            let output = runtime::strip_terminal_control_sequences(&String::from_utf8_lossy(&ptys.transcript_tail(id, 256 * 1024).unwrap()));
            // This text is returned by the CLI's local slash-command handler,
            // so seeing it proves more than writing Enter or draining a queue.
            if !received_help && output.contains("for details.") && output.contains("/help") && !queue.has_pending_work(&record.id) {
                received_help = true;
                queue.enqueue_messages_durable(vec![(record.id.clone(), QueuedMessage::new("/help crewvela-local-probe".into()))]).unwrap();
            }
            if received_help && output.contains("Unknown slash command: /crewvela-local-probe.") && !queue.has_pending_work(&record.id) {
                received_followup = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        eprintln!("ZCode native verification: ready={was_ready}, help_response={received_help}, followup_response={received_followup}, pending={}", queue.has_pending_work(&record.id));
        ptys.kill_all().unwrap();
        drop(ptys); drop(queue); drop(sessions);
        // ConPTY's reader can briefly retain the working-directory handle.
        let cleanup_deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        loop {
            match std::fs::remove_dir_all(&root) {
                Ok(()) => break,
                Err(_) if std::time::Instant::now() < cleanup_deadline => std::thread::sleep(std::time::Duration::from_millis(50)),
                Err(error) => panic!("native test cleanup failed: {error}"),
            }
        }
        assert!(received_help && received_followup, "ZCode automation must return both local command responses in the same session");
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "launches installed Codex with real configuration; does not send a model prompt"]
    fn real_codex_startup_becomes_ready_after_update_skip() {
        let root = std::env::temp_dir().join(format!("crewvela-codex-ready-{}", uuid::Uuid::new_v4()));
        let sessions = SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let record = sessions.create_runtime(sessions::NewRuntimeSession {
            runtime_kind: "codex".into(), cwd: root.display().to_string(), project_id: None,
        }).unwrap();
        let ptys = PtyManager::new();
        let started = open_runtime_session(&record, &ptys, &sessions).unwrap();
        let id = started.pty_id.unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(25);
        let mut skipped = false;
        while ptys.is_running(id) && std::time::Instant::now() < deadline {
            mark_interactive_runtime_prompts(&ptys.poll_all(), &sessions);
            let output = String::from_utf8_lossy(&ptys.transcript_tail(id, 128 * 1024).unwrap()).into_owned();
            if !skipped && output.contains("Update now") && output.contains("Skip") {
                ptys.write(id, b"\x1b").unwrap();
                skipped = true;
            }
            if sessions.is_ready_for_prompt(&record.id) { break; }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let output = String::from_utf8_lossy(&ptys.transcript_tail(id, 128 * 1024).unwrap()).into_owned();
        let ready = sessions.is_ready_for_prompt(&record.id);
        let blocked = sessions.runtime_prompt_is_blocked(&record.id);
        ptys.kill(id).unwrap();
        let evidence = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../.scratch/codex-delivery-hook");
        std::fs::create_dir_all(&evidence).unwrap();
        std::fs::write(evidence.join("codex-startup-raw.log"), &output).unwrap();
        assert!(ready, "installed Codex composer never became input-ready; update_skipped={skipped}, blocked={blocked}; see .scratch/codex-delivery-hook/codex-startup-raw.log");
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "launches installed interactive Codex locally, without sending a prompt"]
    fn real_codex_interactive_startup_reaches_tui_without_exit() {
        let root = std::env::temp_dir().join(format!("crewvela-codex-startup-{}", uuid::Uuid::new_v4()));
        let sessions = SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let cwd = std::env::var("CREWVELA_STARTUP_TEST_CWD").unwrap_or_else(|_| root.display().to_string());
        let record = sessions.create_runtime(sessions::NewRuntimeSession {
            runtime_kind: "codex".into(), cwd, project_id: None,
        }).unwrap();
        let ptys = PtyManager::new();
        let started = open_runtime_session(&record, &ptys, &sessions).unwrap();
        let id = started.pty_id.unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        let stable_after = std::time::Instant::now() + std::time::Duration::from_secs(6);
        let mut output = String::new();
        loop {
            output = String::from_utf8_lossy(&ptys.transcript_tail(id, 64 * 1024).unwrap()).into_owned();
            if !ptys.is_running(id) || (std::time::Instant::now() >= stable_after
                && (output.contains("OpenAI Codex") || output.contains("Do you trust"))) {
                break;
            }
            if std::time::Instant::now() >= deadline { break; }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let running = ptys.is_running(id);
        ptys.kill(id).unwrap();
        assert!(running && (output.contains("OpenAI Codex") || output.contains("Do you trust")),
            "interactive Codex exited or never reached TUI: {output}");
        drop(sessions);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn explicitly_requested_yolo_runtime_commands_keep_their_supported_flags() {
        let root = std::env::temp_dir().join(format!("crewvela-yolo-{}", uuid::Uuid::new_v4()));
        let sessions =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        for (runtime, expected) in [
            (
                AgentRuntimeKind::ClaudeCode,
                "--dangerously-skip-permissions",
            ),
            (
                AgentRuntimeKind::Codex,
                "--dangerously-bypass-approvals-and-sandbox",
            ),
            (AgentRuntimeKind::KimiCode, "--yolo"),
        ] {
            let record = sessions
                .create_runtime(NewRuntimeSession {
                    runtime_kind: runtime.as_str().into(),
                    cwd: ".".into(),
                    project_id: None,
                })
                .unwrap();
            let mut command = Command::new("runtime");
            configure_yolo_runtime_command(runtime, &mut command, &record, &sessions).unwrap();
            let args = command
                .get_args()
                .map(|arg| arg.to_string_lossy())
                .collect::<Vec<_>>();
            assert!(
                args.iter().any(|arg| arg == expected),
                "{runtime:?}: {args:?}"
            );
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn pi_rendering_does_not_override_extension_readiness() {
        let root = std::env::temp_dir().join(format!("cc-pi-redraw-{}", uuid::Uuid::new_v4()));
        let sessions =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let record = sessions
            .create_runtime(sessions::NewRuntimeSession {
                runtime_kind: "pi".into(),
                cwd: ".".into(),
                project_id: None,
            })
            .unwrap();
        sessions.attach_runtime(&record.id, 42).unwrap();
        assert!(sessions.mark_runtime_prompt_ready(&record.id));
        let chunks = std::collections::HashMap::from([(
            42,
            pty::PtyChunk {
                app_session_id: record.id.clone(),
                data: "arbitrary Pi UI rendering".into(),
                running: true,
                code: None,
            },
        )]);
        mark_interactive_runtime_prompts(&chunks, &sessions);
        assert!(sessions.is_ready_for_prompt(&record.id));
        sessions.mark_prompt_dispatched(&record.id);
        mark_interactive_runtime_prompts(&chunks, &sessions);
        assert!(!sessions.is_ready_for_prompt(&record.id));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "requires the installed Kimi Code CLI"]
    fn real_kimi_prompt_accepts_a_queued_message() {
        let root = std::env::temp_dir().join(format!("crewvela-kimi-pty-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let sessions =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let pty = PtyManager::new();
        let queue = SessionActionQueue::new();
        let record = sessions
            .create_runtime(sessions::NewRuntimeSession {
                runtime_kind: "kimi_code".into(),
                cwd: dirs::home_dir().unwrap().display().to_string(),
                project_id: None,
            })
            .unwrap();
        let started = open_runtime_session(&record, &pty, &sessions).unwrap();
        let pty_id = started.pty_id.unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        while !sessions.is_ready_for_prompt(&record.id) && std::time::Instant::now() < deadline {
            let chunks = pty.poll_all();
            mark_interactive_runtime_prompts(&chunks, &sessions);
            std::thread::sleep(std::time::Duration::from_millis(80));
        }
        assert!(sessions.is_ready_for_prompt(&record.id));

        let marker = "CREWVELA_KIMI_PTY_OK";
        queue.enqueue_message(&record.id, QueuedMessage::new(marker.into()));
        assert_eq!(queue.flush_ready(&sessions, &pty), vec![record.id.clone()]);
        std::thread::sleep(std::time::Duration::from_millis(700));
        queue.flush_pending_submits(&sessions, &pty);
        std::thread::sleep(std::time::Duration::from_millis(500));
        let transcript_bytes = pty.transcript_tail(pty_id, 16_384).unwrap();
        let transcript = String::from_utf8_lossy(&transcript_bytes);
        assert!(transcript.contains(marker));

        let _ = pty.kill(pty_id);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn cli_pets_follow_terminal_and_pi_turn_signals_without_changing_session_status() {
        let (_root, sessions) = lifecycle_fixture();
        for (index, (runtime, idle, working)) in [
            ("codex", "\x1b]7501;state=idle:app=codex\x07", "\x1b]7501;state=working:app=codex\x07"),
            ("kimi_code", "│ > ", "Thinking…\r\nesc to interrupt"),
            ("opencode", "Build · MiniMax M3\r\nctrl+p commands", "Thinking…\r\nesc interrupt"),
            ("zcode_cli", "Type a prompt", "Calling model…\r\nType to queue input\r\nesc to interrupt"),
        ].into_iter().enumerate() {
            let pty_id = index as u32 + 1;
            let record = sessions.create_runtime(sessions::NewRuntimeSession {
                runtime_kind: runtime.into(), cwd: ".".into(), project_id: None,
            }).unwrap();
            sessions.attach_runtime(&record.id, pty_id).unwrap();
            let active = || sessions.working_cli_pty_ids(&sessions.list()).contains(&pty_id);
            let output = |text: &str| mark_interactive_runtime_prompts(
                &[(pty_id, pty::PtyChunk {
                    app_session_id: record.id.clone(), data: format!("\x1b[2J\x1b[H{text}"),
                    running: true, code: None,
                })].into_iter().collect(), &sessions,
            );
            assert!(!active(), "{runtime} PTY attach is idle");
            output(idle);
            assert!(!active(), "{runtime} ready composer is idle");
            output(working);
            assert!(active(), "{runtime} accepted working evidence");
            assert!(active(), "{runtime} remains working without fresh output");
            output(idle);
            assert!(!active(), "{runtime} returned to composer");
            assert_eq!(sessions.get(&record.id).unwrap().status, SessionStatus::Running);
            output(working);
            output("Permission required · Allow once");
            assert!(!active(), "{runtime} waits without playing the work motion");
        }

        let pi = sessions.create_runtime(sessions::NewRuntimeSession {
            runtime_kind: "pi".into(), cwd: ".".into(), project_id: None,
        }).unwrap();
        let token = sessions.configure_pi_readiness(&mut Command::new("pi"), &pi.id).unwrap();
        sessions.attach_runtime(&pi.id, 8).unwrap();
        let active = || sessions.working_cli_pty_ids(&sessions.list()).contains(&8);
        let event = |sequence, ready, working| serde_json::json!({
            "_crewvela_app_session_id": pi.id, "session_id": pi.id, "hook_event_name": "RuntimePromptState",
            "runtime_kind": "pi", "runtime_token": token, "runtime_sequence": sequence, "ready": ready,
            "agent_working": working,
        });
        assert!(!active(), "Pi is idle at PTY attachment");
        sessions.apply_hook_value(&event(1, false, false)).unwrap();
        assert!(!active(), "Pi input preparation is not an Agent turn");
        sessions.apply_hook_value(&event(2, false, true)).unwrap();
        assert!(active(), "Pi emitted Agent start");
        sessions.apply_hook_value(&event(3, true, false)).unwrap();
        assert!(!active(), "Pi emitted settlement");
        sessions.apply_hook_value(&event(2, false, true)).unwrap();
        assert!(!active(), "old events cannot restart the work motion");
    }

    #[test]
    #[ignore = "requires installed, signed-in CLIs; submits one short model request per runtime in a temporary workspace"]
    fn cli_pets_verify_live_turns() {
        use std::time::{Duration, Instant};
        let root = std::env::temp_dir().join(format!("crewvela-cli-pet-live-{}", uuid::Uuid::new_v4()));
        test_profile::initialize(&root).unwrap();
        let selection = std::env::var("CREWVELA_CLI_PET_TEST_RUNTIMES").ok();
        let runtimes = ["codex", "kimi_code", "opencode", "zcode_cli", "pi"].into_iter()
            .filter(|runtime| selection.as_deref().is_none_or(|value| value.split(',').any(|item| item == *runtime)))
            .collect::<Vec<_>>();
        assert!(!runtimes.is_empty());
        let mut failures = Vec::new();
        std::thread::scope(|scope| {
            let probes: Vec<_> = runtimes.iter().map(|&runtime| {
                let dir = root.join(runtime);
                (runtime, scope.spawn(move || -> anyhow::Result<()> {
                    std::fs::create_dir_all(&dir)?;
                    let sessions = SessionManager::open_at(dir.join("sessions.json"), dir.join("events"))?;
                    let pty = PtyManager::new();
                    let result = (|| -> anyhow::Result<()> {
                        let cwd = if runtime == "kimi_code" {
                            std::env::var("CREWVELA_CLI_PET_KIMI_CWD").unwrap_or_else(|_| dir.display().to_string())
                        } else { dir.display().to_string() };
                        let record = sessions.create_runtime(sessions::NewRuntimeSession {
                            runtime_kind: runtime.into(), cwd, project_id: None,
                        })?;
                        let started = open_runtime_session(&record, &pty, &sessions).map_err(anyhow::Error::msg)?;
                        let pty_id = started.pty_id.unwrap();
                        pty.resize(pty_id, 38, 115)?;
                        sessions.resize_runtime_prompt(&record.id, 38, 115);
                        let save_screen = || -> anyhow::Result<()> {
                            let tail = pty.transcript_tail(pty_id, 65536)?;
                            let mut screen = vt100::Parser::new(
                                std::num::NonZeroU16::new(38).unwrap(), std::num::NonZeroU16::new(115).unwrap(), 0);
                            screen.process(&tail);
                            std::fs::write(dir.join("screen.txt"), screen.screen().contents())?;
                            Ok(())
                        };
                        let poll = || -> anyhow::Result<bool> {
                            sessions.ingest_events()?;
                            mark_interactive_runtime_prompts(&pty.poll_all(), &sessions);
                            Ok(sessions.working_cli_pty_ids(&sessions.list()).contains(&pty_id))
                        };
                        let startup = Instant::now() + Duration::from_secs(18);
                        while !sessions.is_ready_for_prompt(&record.id) && Instant::now() < startup {
                            poll()?;
                            std::thread::sleep(Duration::from_millis(60));
                        }
                        if !sessions.is_ready_for_prompt(&record.id) {
                            save_screen()?;
                            anyhow::bail!("idle composer was not recognized");
                        }
                        anyhow::ensure!(!poll()?, "the idle composer is animated as working");
                        pty.write(pty_id, b"Reply with PET followed immediately by _OK. Do not use any tools.")?;
                        std::thread::sleep(Duration::from_millis(350));
                        pty.write(pty_id, b"\r")?;
                        sessions.mark_terminal_submission(pty_id)?;
                        let deadline = Instant::now() + Duration::from_secs(40);
                        let mut worked = false;
                        while pty.is_running(pty_id) && Instant::now() < deadline {
                            let working = poll()?;
                            worked |= working;
                            let tail = pty.transcript_tail(pty_id, 65536)?;
                            let replied = runtime::strip_terminal_control_sequences(&String::from_utf8_lossy(&tail)).contains("PET_OK");
                            if replied && worked && !working {
                                return Ok(());
                            }
                            std::thread::sleep(Duration::from_millis(45));
                        }
                        let tail = pty.transcript_tail(pty_id, 65536).unwrap_or_default();
                        let replied = runtime::strip_terminal_control_sequences(&String::from_utf8_lossy(&tail)).contains("PET_OK");
                        save_screen()?;
                        anyhow::bail!("turn did not settle: observed working={worked}, still working={}, model replied={replied}, composer ready={}",
                            sessions.working_cli_pty_ids(&sessions.list()).contains(&pty_id),
                            sessions.is_ready_for_prompt(&record.id))
                    })();
                    let cleanup = pty.kill_all();
                    result?;
                    cleanup
                }))
            }).collect();
            for (runtime, probe) in probes {
                let result = probe.join().unwrap_or_else(|_| Err(anyhow::anyhow!("probe panicked")));
                eprintln!("{runtime} CLI pet: {result:?}");
                if result.is_err() { failures.push(runtime); }
            }
        });
        if !failures.is_empty() { eprintln!("Isolated terminal screens: {}", root.display()); }
        assert!(failures.is_empty(), "live probes with unverified transitions: {failures:?}");
    }

    #[test]
    fn only_closing_the_main_window_stops_managed_sessions() {
        assert!(should_stop_sessions_for_window("main"));
        assert!(!should_stop_sessions_for_window("control"));
    }

    #[test]
    fn only_enter_acknowledges_terminal_submission_not_multiline_paste() {
        for input in [b"\r".as_slice(), b"\n", b"\r\n"] {
            assert!(terminal_input_is_submit(input));
        }
        for input in [b"".as_slice(), b"hello\nworld", b"hello\r", b"\x1b[200~a\nb\x1b[201~", b"\x1b[A"] {
            assert!(!terminal_input_is_submit(input), "{input:?}");
        }
    }

    #[test]
    fn codex_completed_turn_can_receive_without_a_window_redraw() {
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create_runtime(crate::sessions::NewRuntimeSession { runtime_kind: "codex".into(), cwd: root.display().to_string(), project_id: None }).unwrap();
        sessions.attach_runtime(&record.id, 42).unwrap();
        sessions.register_agent_prompt(&record.id, "previous turn");
        let frame = |text: &str| HashMap::from([(42, pty::PtyChunk {
            app_session_id: record.id.clone(), data: text.into(), running: true, code: None,
        })]);
        mark_interactive_runtime_prompts(&frame("Working (3s · esc to interrupt)\n› Ask Codex to do anything\n"), &sessions);
        assert!(!sessions.is_ready_for_prompt(&record.id));
        sessions.apply_hook_value(&serde_json::json!({
            "_crewvela_app_session_id": record.id,
            "session_id": record.claude_session_id,
            "hook_event_name": "AgentTurnComplete", "input_prompt": "previous turn",
            "last_assistant_message": "done",
        })).unwrap().expect("owned completion accepted");
        assert!(sessions.is_ready_for_prompt(&record.id), "completed Codex must not retain the previous turn's busy blocker");
        mark_interactive_runtime_prompts(&frame("\x1b[0m\x1b[?25h"), &sessions);
        assert!(sessions.is_ready_for_prompt(&record.id), "cursor-only rendering must not revoke confirmed completion");
        mark_interactive_runtime_prompts(&frame("\x1b[H\x1b[1;1H\x1b[0m"), &sessions);
        assert!(sessions.is_ready_for_prompt(&record.id), "moving the cursor home does not replace the screen or revoke a completed turn");
        mark_interactive_runtime_prompts(&frame("\x1b[H\x1b[0Junknown replacement screen"), &sessions);
        assert!(!sessions.is_ready_for_prompt(&record.id), "home followed by display erasure must revoke readiness");
        mark_interactive_runtime_prompts(&frame("\x1b]7501;state=done:app=codex\x1b\\"), &sessions);
        assert!(sessions.is_ready_for_prompt(&record.id));
        mark_interactive_runtime_prompts(&frame("Working (3s · esc to interrupt) · Running hooks\n› Ask Codex to do anything\n"), &sessions);
        assert!(!sessions.is_ready_for_prompt(&record.id));
        mark_interactive_runtime_prompts(&frame("\x1b]7501;state=done:app=codex\x1b\\"), &sessions);
        assert!(sessions.is_ready_for_prompt(&record.id), "native completion must release the final hooks redraw without a resize");
        mark_interactive_runtime_prompts(&frame("\x1b]7501;state=done:app=codex\x07Working (1s · esc to interrupt)\n› Ask Codex to do anything\n"), &sessions);
        assert!(!sessions.is_ready_for_prompt(&record.id), "a later busy frame wins over an old native completion");
        mark_interactive_runtime_prompts(&frame("\x1b]7501;state=do"), &sessions);
        assert!(!sessions.is_ready_for_prompt(&record.id));
        mark_interactive_runtime_prompts(&frame("ne:app=codex\x1b\\"), &sessions);
        assert!(sessions.is_ready_for_prompt(&record.id), "split native status must be assembled");
        for dialog in ["Permission required\nAllow once\nenter to confirm", "Update available\nenter continue · esc skip"] {
            mark_interactive_runtime_prompts(&frame(dialog), &sessions);
            sessions.apply_hook_value(&serde_json::json!({
                "_crewvela_app_session_id": record.id, "session_id": record.claude_session_id,
                "hook_event_name": "AgentTurnComplete", "input_prompt": "previous turn",
            })).unwrap();
            mark_interactive_runtime_prompts(&frame("\x1b]7501;state=done:app=codex\x07"), &sessions);
            assert!(!sessions.is_ready_for_prompt(&record.id), "completion cannot dismiss a dialog");
            mark_interactive_runtime_prompts(&frame("Working (1s · esc to interrupt)\n› Ask Codex to do anything\n"), &sessions);
            mark_interactive_runtime_prompts(&frame("\x1b]7501;state=done:app=codex\x07"), &sessions);
            assert!(!sessions.is_ready_for_prompt(&record.id), "busy rendering cannot downgrade a modal blocker");
            mark_interactive_runtime_prompts(&frame("\x1b[2JWorked for 3s\n› Ask Codex to do anything\n"), &sessions);
            assert!(sessions.is_ready_for_prompt(&record.id));
        }
        mark_interactive_runtime_prompts(&frame("\x1b[2J\x1b[HUnknown replacement screen"), &sessions);
        assert!(!sessions.is_ready_for_prompt(&record.id), "completion must not make an unknown replacement screen ready");
        sessions.mark_prompt_dispatched(&record.id);
        mark_interactive_runtime_prompts(&frame("\x1b[0m\x1b[?25h"), &sessions);
        assert!(!sessions.is_ready_for_prompt(&record.id), "rendering cannot revive a dispatched prompt");
        drop(sessions); std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stale_pty_frames_cannot_change_the_replacement_process_prompt_blocker() {
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create_runtime(NewRuntimeSession { runtime_kind: "codex".into(), cwd: root.display().to_string(), project_id: None }).unwrap();
        let ready = ">_ OpenAI Codex (v0.162.1)\nC:\\fixture\n› Ask Codex to do anything\n";
        let blocked = "Update available\n› 1. Update now\n2. Skip\nenter continue · esc skip";
        let frame = |pty_id, text: &str| HashMap::from([(pty_id, pty::PtyChunk {
            app_session_id: record.id.clone(), data: text.into(), running: true, code: None,
        })]);
        sessions.attach_runtime(&record.id, 1).unwrap();
        sessions.attach_runtime(&record.id, 2).unwrap();
        mark_interactive_runtime_prompts(&frame(2, blocked), &sessions);
        assert!(sessions.runtime_prompt_is_blocked(&record.id));
        mark_interactive_runtime_prompts(&frame(1, ready), &sessions);
        assert!(sessions.runtime_prompt_is_blocked(&record.id));
        assert!(!sessions.is_ready_for_prompt(&record.id));
        mark_interactive_runtime_prompts(&frame(2, ready), &sessions);
        assert!(sessions.is_ready_for_prompt(&record.id));
        mark_interactive_runtime_prompts(&frame(1, blocked), &sessions);
        assert!(!sessions.runtime_prompt_is_blocked(&record.id));
        assert!(sessions.is_ready_for_prompt(&record.id));
        drop(sessions); std::fs::remove_dir_all(root).unwrap();
    }

}
