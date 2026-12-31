mod acp;
mod agent_diagnostics;
mod app_instance;
mod app_help;
mod app_updater;
mod approvals;
mod automation;
mod automation_runtime;
mod bots;
mod runtime_installation;
mod browser_control;
mod browser_panel;
#[cfg(target_os = "macos")]
mod browser_panel_macos;
mod clipboard_image;
mod chat_attachments;
mod codex_accounts;
mod codex_storage;
#[cfg(all(test, windows))]
mod settings_frame_native_tests;
mod codex_quota;
mod codex_title_summary;
mod brand;
pub mod test_profile;
mod session_input;
mod terminal_handoff;
mod messaging;
mod communication_skill;
mod session_mcp;
pub use messaging::run_cli as run_messaging_cli;
pub use session_mcp::run_stdio as run_session_message_mcp;
mod roundtable_approval;
pub use roundtable_approval::run_stdio as run_roundtable_approval_mcp;
pub use bots::memory_tools::run_stdio as run_bot_memory_mcp;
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
mod retired_chat_history;
mod pi_model_catalog;
mod project_preview;
mod project_launch;
mod native_session_titles;
mod notification_history;
mod presets;
mod projects;
mod prompt_optimizer;
mod providers;
mod pty;
mod retired_integrations;
mod roundtable;
mod project_memory;
mod roundtable_runtime;
mod roundtable_skills;
mod roundtable_mcp;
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
mod voice_input;
pub use voice_input::run_voice_worker;
#[cfg(target_os = "windows")]
mod windows_notification;
mod workspace_files;
mod workspace_spreadsheet;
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

use approvals::{collect_approval_cards, ApprovalAutoResponder, ApprovalCard, ApprovalDecision};
use automation::{
    Automation, AutomationAction, AutomationManager, NewAutomation, SessionEventKind,
};
use codex_quota::{
    CheckReceipt as CodexQuotaCheckReceipt, CodexQuotaMonitor,
    MonitorStatus as CodexQuotaMonitorStatus, StoredQuotaNotification,
};
use session_input::{QueuedMessage, SessionActionQueue};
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

#[tauri::command(async)]
fn get_runtime_preferences() -> Result<runtime_preferences::RuntimePreferences, String> {
    runtime_preferences::get().map_err(to_err)
}

#[tauri::command]
async fn set_runtime_launch_default(kind: String, mode: String, app: AppHandle) -> Result<runtime_preferences::RuntimePreferences, String> {
    blocking_command(move || {
        let preferences = runtime_preferences::set_launch_default(&kind, &mode).map_err(to_err)?;
        if let Err(error) = app.emit("runtime-preferences-changed", &preferences) {
            eprintln!("[crewvela] 启动默认值已保存，但窗口通知失败：{error}");
        }
        Ok(preferences)
    }).await
}

#[tauri::command]
async fn set_runtime_enabled(
    kind: AgentRuntimeKind,
    enabled: bool,
    app: AppHandle,
) -> Result<runtime_preferences::RuntimePreferences, String> {
    blocking_command(move || {
        let sessions = app.state::<SessionManager>();
        let ptys = app.state::<PtyManager>();
        let preferences = runtime_preferences::set_enabled(kind, enabled, || {
            let attached = sessions.with_records(|records| records.iter()
                .filter(|record| record.pty_id.is_some()).cloned().collect::<Vec<_>>());
            for record in attached {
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
    }).await
}

/// 把首轮对话完成后的摘要请求派发给后台任务，用会话自己的 provider 生成标题。
/// 任何一步失败都静默跳过——截断标题已经就位。
fn flush_title_summaries(app: &AppHandle, session_state: &SessionManager) {
    static LAST_NATIVE_TITLE_READ: AtomicU64 = AtomicU64::new(0);
    let now = automation::now_millis();
    let last = LAST_NATIVE_TITLE_READ.load(Ordering::Relaxed);
    if now.saturating_sub(last) >= 3000 && LAST_NATIVE_TITLE_READ.compare_exchange(last, u64::MAX, Ordering::AcqRel, Ordering::Relaxed).is_ok() {
        let state = session_state.clone();
        tauri::async_runtime::spawn_blocking(move || {
            struct FinishScan;
            impl Drop for FinishScan {
                fn drop(&mut self) {
                    LAST_NATIVE_TITLE_READ.store(automation::now_millis(), Ordering::Release);
                }
            }
            let _finish = FinishScan;
            native_session_titles::read_batch(&state.native_title_candidates(), |request, title| {
                if let Err(error) = state.apply_title_request(request, &title) { eprintln!("[crewvela] 保存原生 CLI 标题失败: {error:#}"); }
            });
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
        if kind == "opencode" {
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
    // Serialize creation, positioning and dismissal without blocking the UI
    // thread while a second command waits for the single overlay window.
    current: tokio::sync::Mutex<Option<NotificationOverlayPayload>>,
    revision: AtomicU64,
}

impl NotificationOverlayState {
    async fn for_revision(
        &self,
        revision: u64,
    ) -> Option<tokio::sync::MutexGuard<'_, Option<NotificationOverlayPayload>>> {
        let current = self.current.lock().await;
        (current.as_ref()?.revision == revision).then_some(current)
    }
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
    let mut current = state.current.lock().await;
    let revision = state.revision.fetch_add(1, Ordering::AcqRel) + 1;
    let payload = NotificationOverlayPayload {
        title,
        body,
        url,
        revision,
    };
    *current = Some(payload.clone());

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
async fn notification_overlay_current(
    state: State<'_, NotificationOverlayState>,
) -> Result<Option<NotificationOverlayPayload>, String> {
    Ok(state.current.lock().await.clone())
}

#[tauri::command]
async fn notification_overlay_ready(
    app: AppHandle,
    state: State<'_, NotificationOverlayState>,
    revision: u64,
) -> Result<(), String> {
    let Some(_current) = state.for_revision(revision).await else { return Ok(()); };
    if let Some(window) = app.get_webview_window(NOTIFICATION_WINDOW_LABEL) {
        position_notification_window(&window)?;
        window.show().map_err(to_err)?;
    }
    Ok(())
}

#[tauri::command]
async fn close_notification_overlay(
    app: AppHandle,
    state: State<'_, NotificationOverlayState>,
    revision: u64,
) -> Result<(), String> {
    let Some(mut current) = state.for_revision(revision).await else { return Ok(()); };
    if let Some(window) = app.get_webview_window(NOTIFICATION_WINDOW_LABEL) {
        window.close().map_err(to_err)?;
    }
    *current = None;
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
    include_history: Option<bool>,
    state: State<'_, NotificationHistoryStore>,
) -> Result<Option<Vec<NotificationHistoryRecord>>, String> {
    let state = state.inner().clone();
    blocking_command(move || {
        state.append_for_client(&record, include_history.unwrap_or(true)).map_err(to_err)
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
async fn send_windows_unpacked_notification(
    title: String,
    body: String,
    system_sound: bool,
) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        blocking_command(move || {
            windows_notification::send_if_unpacked(&title, &body, system_sound).map_err(to_err)
        }).await
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (title, body, system_sound);
        Ok(false)
    }
}
// ---- 项目（会话分组） ----

#[tauri::command]
async fn list_projects() -> Result<Vec<Project>, String> {
    blocking_command(move || projects::list().map_err(to_err)).await
}

#[tauri::command]
async fn create_project(name: Option<String>, path: String) -> Result<Project, String> {
    blocking_command(move || projects::create(name.as_deref(), &path).map_err(to_err)).await
}

#[tauri::command]
async fn update_project(
    id: String,
    name: Option<String>,
    badge_color: Option<String>,
) -> Result<Project, String> {
    blocking_command(move || projects::update(&id, name.as_deref(), badge_color.as_deref()).map_err(to_err)).await
}

/// 删除项目只解除分组：项目下的会话保留并回到未分组。
#[tauri::command]
async fn delete_project(
    id: String,
    app: AppHandle,
) -> Result<(), String> {
    blocking_command(move || {
        let session_state = app.state::<SessionManager>();
        let services = app.state::<project_preview::LocalProjectServices>();
        services.delete(&id).map_err(to_err)?;
        session_state.clear_project(&id).map_err(to_err)?;
        Ok(())
    }).await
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
async fn list_launch_presets() -> Result<Vec<LaunchPreset>, String> {
    blocking_command(move || presets::list().map_err(to_err)).await
}

#[tauri::command]
async fn create_launch_preset(
    name: String,
    provider_id: String,
    cwds: Vec<String>,
    yolo: bool,
    auto_mode: bool,
    use_worktree: bool,
    initial_prompt: Option<String>,
) -> Result<LaunchPreset, String> {
    blocking_command(move || {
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
    }).await
}

#[tauri::command]
async fn delete_launch_preset(id: String) -> Result<(), String> {
    blocking_command(move || presets::delete(&id).map_err(to_err)).await
}

// ---- API key（keychain） ----
// ---- claude 路径 ----

#[tauri::command]
async fn claude_path() -> Result<String, String> {
    blocking_command(move || {
        launcher::resolve_claude()
            .map(|p| p.display().to_string())
            .map_err(to_err)
    }).await
}

#[tauri::command]
async fn paste_clipboard_image(app: AppHandle) -> Result<Option<String>, String> {
    blocking_command(move || clipboard_image::write_clipboard_image_to_temp(&app).map_err(to_err)).await
}

#[tauri::command]
async fn terminal_clipboard_source(app: AppHandle) -> Result<clipboard_image::TerminalClipboardSource, String> {
    blocking_command(move || {
        #[cfg(windows)]
        let source = { let _ = app; clipboard_image::terminal_clipboard_source() };
        #[cfg(not(windows))]
        let source = clipboard_image::terminal_clipboard_source(&app);
        Ok(source)
    }).await
}

#[tauri::command]
async fn terminal_clipboard_preview(app: AppHandle, sequence: Option<u32>) -> Result<tauri::ipc::Response, String> {
    blocking_command(move || {
        clipboard_image::terminal_clipboard_preview(&app, sequence).map(tauri::ipc::Response::new).map_err(to_err)
    }).await
}

/// 剪贴板 CF_HDROP 文件列表（资源管理器复制的原始文件路径），供聊天输入框粘贴附件直引。
#[tauri::command]
async fn clipboard_file_paths() -> Result<Vec<String>, String> {
    blocking_command(|| Ok(clipboard_image::clipboard_file_paths())).await
}

/// WebView 粘贴/拖放给出的文件字节兜底落盘：系统剪贴板直读不可用时由前端整包传入。
#[tauri::command]
async fn write_pasted_files_to_temp(
    files: Vec<clipboard_image::PastedFilePayload>,
) -> Result<Vec<String>, String> {
    blocking_command(move || clipboard_image::write_pasted_files_to_temp(files).map_err(to_err)).await
}

// The optional quota database must not prevent the workspace from opening.
// Failed initialization leaves the cell empty so a later request can retry.
type QuotaState = tokio::sync::OnceCell<CodexQuotaMonitor>;

async fn quota_monitor(state: &QuotaState) -> Result<CodexQuotaMonitor, String> {
    state.get_or_try_init(|| blocking_command(|| {
        CodexQuotaMonitor::new().map_err(|error| format!("{error:#}"))
    })).await.cloned()
}

#[tauri::command]
async fn codex_quota_monitor_status(
    state: State<'_, QuotaState>,
) -> Result<CodexQuotaMonitorStatus, String> {
    let monitor = quota_monitor(&state).await?;
    blocking_command(move || monitor.status().map_err(to_err)).await
}

#[tauri::command]
async fn list_codex_quota_notifications(
    state: State<'_, QuotaState>,
) -> Result<Vec<StoredQuotaNotification>, String> {
    let monitor = quota_monitor(&state).await?;
    blocking_command(move || monitor.notifications().map_err(to_err)).await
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
    state: State<'_, QuotaState>,
) -> Result<CodexQuotaCheckReceipt, String> {
    quota_monitor(&state).await?.check().await.map_err(to_err)
}

#[tauri::command]
async fn clipboard_image_file() -> Result<tauri::ipc::Response, String> {
    blocking_command(|| clipboard_image::read_clipboard_image_file().map(tauri::ipc::Response::new).map_err(to_err)).await
}

#[tauri::command]
async fn paste_dropped_image(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let header = |name| request.headers().get(name).and_then(|value| value.to_str().ok());
    let file_name = header("x-crewvela-image-file").ok_or("图片文件名无效")?.to_owned();
    let width = header("x-crewvela-image-width").and_then(|value| value.parse().ok()).ok_or("图片宽度无效")?;
    let height = header("x-crewvela-image-height").and_then(|value| value.parse().ok()).ok_or("图片高度无效")?;
    let tauri::ipc::InvokeBody::Raw(rgba) = request.body() else {
        return Err("图片像素数据无效".into());
    };
    let rgba = rgba.clone();
    blocking_command(move || {
        clipboard_image::write_dropped_image_to_clipboard(&app, &file_name, rgba, width, height).map_err(to_err)
    }).await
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
        let started = runtime_install_start(kind).await?;
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            let job = runtime_installation::status(kind).filter(|job| job.id == started.id).ok_or("安装状态丢失")?;
            match job.phase.as_str() {
                "ready" => {
                    let runtime = tauri::async_runtime::spawn_blocking(move || runtime::probe_runtime_kind(kind)).await.map_err(to_err)?.ok_or("Runtime 检测结果缺失")?;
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
async fn runtime_install_latest_version(kind: AgentRuntimeKind) -> Result<String, String> { runtime_installation::latest_version(kind).await }
#[tauri::command]
async fn runtime_install_start(kind: AgentRuntimeKind) -> Result<runtime_installation::InstallJob, String> {
    blocking_command(move || runtime_installation::start(kind)).await
}
#[tauri::command]
fn runtime_install_status(kind: AgentRuntimeKind) -> Option<runtime_installation::InstallJob> { runtime_installation::status(kind) }
#[tauri::command]
fn runtime_install_cancel(id: String) -> Result<(), String> { runtime_installation::cancel(&id) }
#[tauri::command]
async fn runtime_open_login(kind: AgentRuntimeKind) -> Result<(), String> {
    blocking_command(move || runtime_installation::open_login(kind)).await
}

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
async fn workspace_reference_info(root: String, path: String, menu: Option<bool>) -> Result<workspace_files::WorkspaceReference, String> {
    blocking_command(move || workspace_files::resolve_reference(&root, &path, menu.unwrap_or(false)).map_err(to_err)).await
}

#[tauri::command]
async fn workspace_open_reference(
    root: String, relative_path: String, application: workspace_files::ReferenceApplication,
    line: Option<u32>, column: Option<u32>,
) -> Result<(), String> {
    blocking_command(move || workspace_files::open_reference(&root, &relative_path, application, line, column).map_err(to_err)).await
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
async fn roundtable_skills(
    agent: roundtable::Agent, directory: Option<String>,
) -> Result<Vec<roundtable_skills::SkillChoice>, String> {
    blocking_command(move || {
        roundtable_skills::list(agent.kind(), directory.as_deref().map(std::path::Path::new)).map_err(to_err)
    }).await
}

#[tauri::command]
async fn roundtable_status() -> Result<Vec<roundtable::Availability>, String> {
    blocking_command(|| Ok(roundtable::availability())).await
}

#[tauri::command]
async fn roundtable_mcp_list() -> Result<Vec<roundtable_mcp::Row>, String> {
    blocking_command(|| roundtable_mcp::list().map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_mcp_discover(directory: Option<String>) -> Result<roundtable_mcp::Discovery, String> {
    if test_profile::active() { return Err(test_profile::BLOCKED_MESSAGE.into()); }
    blocking_command(move || roundtable_mcp::discover(directory.as_deref()).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_mcp_import(
    directory: Option<String>, ids: Vec<String>, agents: Vec<roundtable_mcp::Agent>,
) -> Result<usize, String> {
    if test_profile::active() { return Err(test_profile::BLOCKED_MESSAGE.into()); }
    blocking_command(move || roundtable_mcp::import_selected(directory.as_deref(), &ids, &agents).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_mcp_save(id: Option<uuid::Uuid>, revision: Option<uuid::Uuid>, config: roundtable_mcp::Draft) -> Result<(), String> {
    blocking_command(move || roundtable_mcp::save(id, revision, config).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_mcp_delete(id: uuid::Uuid, revision: uuid::Uuid) -> Result<(), String> {
    blocking_command(move || roundtable_mcp::delete(id, revision).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_mcp_probe(id: uuid::Uuid, revision: uuid::Uuid) -> Result<roundtable_mcp::Probe, String> {
    if test_profile::active() { return Err(test_profile::BLOCKED_MESSAGE.into()); }
    roundtable_mcp::probe(id, revision).await.map_err(to_err)
}

#[tauri::command]
async fn roundtable_deepseek_model_options(model: Option<String>) -> Result<runtime::models::RuntimeModelOptions, String> {
    if test_profile::active() { return Err(test_profile::BLOCKED_MESSAGE.into()); }
    blocking_command(move || roundtable_runtime::deepseek_acp::catalog(model.as_deref()).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_embedded_model_options(agent: roundtable::Agent, model: Option<String>) -> Result<runtime::models::RuntimeModelOptions, String> {
    if test_profile::active() { return Err(test_profile::BLOCKED_MESSAGE.into()); }
    blocking_command(move || roundtable_runtime::embedded_chat::catalog(agent.kind(), model).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_acp_model_options(agent: roundtable::Agent, model: Option<String>) -> Result<runtime::models::RuntimeModelOptions, String> {
    if test_profile::active() { return Err(test_profile::BLOCKED_MESSAGE.into()); }
    blocking_command(move || runtime::models::chat_acp_options(agent.kind(), model).map_err(to_err)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentDiagnosticIncidents {
    incidents: Vec<agent_diagnostics::Incident>,
    roundtable_unavailable: bool,
}

#[tauri::command]
async fn agent_diagnostic_incidents(app: AppHandle) -> Result<AgentDiagnosticIncidents, String> {
    blocking_command(move || {
        let mut incidents = agent_diagnostics::terminal_incidents(&app.state::<SessionManager>(),
            &app.state::<PtyManager>(), &app.state::<SessionActionQueue>());
        let chat_state = app.state::<roundtable::RoundtableState>();
        let chat = chat_state.manager().ok().and_then(|manager| manager.diagnostic_incidents().ok());
        let roundtable_unavailable = chat.is_none();
        incidents.extend(chat.unwrap_or_default());
        agent_diagnostics::newest_first(&mut incidents);
        Ok(AgentDiagnosticIncidents { incidents, roundtable_unavailable })
    }).await
}

#[tauri::command]
async fn agent_diagnostic_cli_status() -> Result<Vec<agent_diagnostics::CliStatus>, String> {
    blocking_command(|| Ok(agent_diagnostics::cli_inventory())).await
}

#[tauri::command]
async fn roundtable_worktree_options(directory: String) -> Result<Option<worktree::ChatWorktreeOptions>, String> {
    blocking_command(move || worktree::chat_options(std::path::Path::new(&directory)).map_err(to_err)).await
}

#[tauri::command]
async fn project_memory_status(project_id: Option<String>, directory: Option<String>, state: State<'_, roundtable::RoundtableState>) -> Result<Option<project_memory::Status>, String> {
    let memory = state.manager()?.memory.clone();
    blocking_command(move || (|| -> anyhow::Result<_> {
        let scope = if let Some(id) = project_id { Some(memory.for_project(&id)?) }
        else if let Some(directory) = directory { memory.for_directory(std::path::Path::new(&directory))? }
        else { None };
        scope.map(|scope| memory.status(scope)).transpose()
    })().map_err(to_err)).await
}

#[tauri::command]
async fn project_memory_enable(scope: project_memory::Scope, enabled: bool, state: State<'_, roundtable::RoundtableState>) -> Result<project_memory::Status, String> {
    let memory = state.manager()?.memory.clone();
    blocking_command(move || memory.set_enabled(scope, enabled).map_err(to_err)).await
}

#[tauri::command]
async fn project_memory_search(scope: project_memory::Scope, query: String, state: State<'_, roundtable::RoundtableState>) -> Result<Vec<project_memory::Note>, String> {
    let memory = state.manager()?.memory.clone();
    blocking_command(move || memory.search(&scope, &query).map_err(to_err)).await
}

#[tauri::command]
async fn project_memory_save(scope: project_memory::Scope, previous: Option<project_memory::Reference>, title: String, body: String, source: Option<project_memory::SourceRef>, state: State<'_, roundtable::RoundtableState>) -> Result<(), String> {
    let manager = state.manager()?.clone();
    blocking_command(move || (|| -> anyhow::Result<()> {
        let source = source.map(|source| manager.project_memory_source(&scope, source)).transpose()?;
        manager.memory.save(&scope, previous.as_ref(), &title, &body, source)
    })().map_err(to_err)).await
}

#[tauri::command]
async fn project_memory_delete(scope: project_memory::Scope, item: project_memory::Reference, state: State<'_, roundtable::RoundtableState>) -> Result<(), String> {
    let memory = state.manager()?.memory.clone();
    blocking_command(move || memory.delete(&scope, &item).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_list(
    directory: Option<String>,
    include_archived: Option<bool>,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<Vec<roundtable::ThreadSummary>, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || {
        manager
            .list_threads(directory.as_deref(), include_archived.unwrap_or(false))
            .map_err(to_err)
    }).await
}

#[tauri::command]
async fn roundtable_manage_thread(
    thread_id: String,
    action: roundtable::ThreadAction,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<(), String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.manage_thread(&thread_id, action).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_search_messages(
    directory: String,
    query: String,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<Vec<roundtable::MessageSearchHit>, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.search_messages(&directory, &query).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_message_source(
    location: roundtable::MessageLocation,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<roundtable::MessageSource, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.message_source(&location).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_handoff_brief(
    directory: String,
    query: String,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<roundtable::HandoffBrief, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.handoff_brief(&directory, &query).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_generate_skill_draft(
    location: roundtable::MessageLocation,
    generator: roundtable::Agent,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<roundtable::SkillDraft, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.generate_skill_draft(&location, generator).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_save_skill_draft(
    location: roundtable::MessageLocation,
    draft: roundtable::SkillDraft,
    app: AppHandle,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<SkillAsset, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || {
        let source = manager.skill_draft_source_ref(&location).map_err(to_err)?;
        app.state::<SkillCenter>().save_chat_draft(draft, source).map_err(to_err)
    }).await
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
async fn roundtable_create_related(
    request: roundtable::CreateRelated,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.create_related(request).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_fork_chat(
    request: roundtable::ForkChat,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    blocking_command(move || manager.fork_chat(request).map_err(to_err)).await
}

#[tauri::command]
async fn roundtable_send(
    request: roundtable::SendRequest,
    state: State<'_, roundtable::RoundtableState>,
    sessions: State<'_, SessionManager>,
    admission: State<'_, runtime_admission::RuntimeAdmission>,
) -> Result<roundtable::Thread, String> {
    request.ensure_reply().map_err(to_err)?;
    let manager = state.manager()?.clone();
    let sessions = sessions.inner().clone();
    let admission = admission.inner().clone();
    blocking_command(move || {
        let _start = admission.admit().map_err(to_err)?;
        manager.send(request, sessions).map_err(to_err)
    }).await
}

#[tauri::command]
async fn roundtable_start_goal(
    request: roundtable::SendRequest, goal: roundtable::GoalInput,
    state: State<'_, roundtable::RoundtableState>, sessions: State<'_, SessionManager>,
    admission: State<'_, runtime_admission::RuntimeAdmission>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    let sessions = sessions.inner().clone();
    let admission = admission.inner().clone();
    blocking_command(move || {
        let _start = admission.admit().map_err(to_err)?;
        manager.start_goal(request, goal, sessions).map_err(to_err)
    }).await
}

#[tauri::command]
async fn roundtable_control_goal(
    thread_id: String, round_id: String, request_id: String, action: roundtable::GoalControl,
    state: State<'_, roundtable::RoundtableState>, sessions: State<'_, SessionManager>,
    admission: State<'_, runtime_admission::RuntimeAdmission>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    let sessions = sessions.inner().clone();
    let admission = admission.inner().clone();
    blocking_command(move || {
        let _start = admission.admit().map_err(to_err)?;
        manager.control_goal(&thread_id, &round_id, &request_id, action, sessions).map_err(to_err)
    }).await
}

#[tauri::command]
async fn roundtable_queue_message(
    request: roundtable::SendRequest,
    state: State<'_, roundtable::RoundtableState>,
    admission: State<'_, runtime_admission::RuntimeAdmission>,
) -> Result<roundtable::Thread, String> {
    request.ensure_reply().map_err(to_err)?;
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
    permissions: Option<std::collections::BTreeMap<roundtable::Agent, roundtable_runtime::permission::ChatPermission>>,
    state: State<'_, roundtable::RoundtableState>,
    sessions: State<'_, SessionManager>,
    admission: State<'_, runtime_admission::RuntimeAdmission>,
) -> Result<roundtable::Thread, String> {
    let manager = state.manager()?.clone();
    let sessions = sessions.inner().clone();
    let admission = admission.inner().clone();
    blocking_command(move || {
        let _start = admission.admit().map_err(to_err)?;
        manager.ensure_reply_round(&thread_id, &round_id).map_err(to_err)?;
        manager.retry_with_permissions(&thread_id, &round_id, &request_id, None, permissions, sessions).map_err(to_err)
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
async fn roundtable_decide_approval(
    window: tauri::WebviewWindow,
    thread_id: String,
    round_id: String,
    step_id: String,
    request_id: String,
    allow: bool,
    answers: Option<roundtable_approval::QuestionAnswers>,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<(), String> {
    if window.label() != "main" { return Err("只能从聊天工作区处理工具审批".into()); }
    let manager = state.manager()?.clone();
    blocking_command(move || manager.decide_approval(&thread_id, &round_id, &step_id, &request_id, allow, answers).map_err(to_err)).await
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
async fn roundtable_telemetry(
    thread_id: Option<String>,
    agent: roundtable::Agent,
    force_refresh: Option<bool>,
    state: State<'_, roundtable::RoundtableState>,
) -> Result<roundtable::RoundtableTelemetry, String> {
    let manager = state.manager()?.clone();
    let refresh = force_refresh.unwrap_or(false);
    let mut telemetry = blocking_command(move || {
        manager
            .telemetry(thread_id.as_deref(), agent, refresh)
            .map_err(to_err)
    })
    .await?;
    if agent == roundtable::Agent::ClaudeCode {
        if let Some(remote_quota) = roundtable::fetch_claude_remote_quota(refresh).await {
            telemetry.quota = remote_quota;
        }
    }
    Ok(telemetry)
}

#[tauri::command]
async fn workspace_media_path(
    app: AppHandle,
    root: String,
    relative_path: String,
) -> Result<String, String> {
    blocking_command(move || {
        let relative_path = if std::path::Path::new(&relative_path).is_absolute() {
            workspace_files::resolve_terminal_file(&root, &relative_path).map_err(to_err)?.relative_path
        } else {
            relative_path
        };
        let path = workspace_files::resolve_path(&root, &relative_path).map_err(to_err)?;
        if !path.is_file() {
            return Err("目标不是文件".into());
        }
        app.asset_protocol_scope()
            .allow_file(&path)
            .map_err(to_err)?;
        Ok(path.display().to_string())
    }).await
}

#[tauri::command]
async fn workspace_spreadsheet_preview(
    root: String, path: String, sheet: usize,
) -> Result<workspace_spreadsheet::SpreadsheetPreview, String> {
    blocking_command(move || workspace_spreadsheet::preview(&root, &path, sheet).map_err(to_err)).await
}

#[tauri::command]
async fn workspace_open_path(root: String, relative_path: String) -> Result<(), String> {
    blocking_command(move || {
        let path = workspace_files::resolve_path(&root, &relative_path).map_err(to_err)?;
        tauri_plugin_opener::open_path(path, None::<&str>).map_err(to_err)
    }).await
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
async fn workspace_reveal_path(root: String, relative_path: String) -> Result<(), String> {
    blocking_command(move || {
        let path = workspace_files::resolve_path(&root, &relative_path).map_err(to_err)?;
        tauri_plugin_opener::reveal_item_in_dir(path).map_err(to_err)
    }).await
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
    let pty_state = &pty_state.admitted().map_err(to_err)?;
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
    let pty_state = &pty_state.admitted().map_err(to_err)?;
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
async fn skill_center_update_checks(app: AppHandle) -> Result<Vec<skill_center::SkillUpdateCheck>, String> {
    blocking_command(move || app.state::<SkillCenter>().update_checks().map_err(to_err)).await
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
async fn skill_center_versions(skill_id: String, app: AppHandle) -> Result<Vec<skill_center::SkillVersionInfo>, String> {
    blocking_command(move || app.state::<SkillCenter>().versions(&skill_id).map_err(to_err)).await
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
async fn skill_center_market_repositories(app: AppHandle) -> Result<Vec<SkillMarketRepository>, String> {
    blocking_command(move || app.state::<SkillCenter>().list_market_repositories().map_err(to_err)).await
}

#[tauri::command]
async fn skill_center_market_repository_save(input: SaveSkillMarketRepositoryInput, app: AppHandle) -> Result<SkillMarketRepository, String> {
    blocking_command(move || app.state::<SkillCenter>().save_market_repository(input).map_err(to_err)).await
}

#[tauri::command]
async fn skill_center_market_repository_delete(id: String, app: AppHandle) -> Result<(), String> {
    blocking_command(move || app.state::<SkillCenter>().delete_market_repository(&id).map_err(to_err)).await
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
async fn skill_center_set_trust(
    skill_id: String,
    trust_state: String,
    app: AppHandle,
) -> Result<SkillAsset, String> {
    blocking_command(move || app.state::<SkillCenter>().set_trust(&skill_id, &trust_state).map_err(to_err)).await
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
async fn skill_center_save_set(input: SaveSkillSetInput, app: AppHandle) -> Result<SkillSet, String> {
    blocking_command(move || app.state::<SkillCenter>().save_skill_set(input).map_err(to_err)).await
}

#[tauri::command]
async fn skill_center_delete_set(id: String, app: AppHandle) -> Result<(), String> {
    blocking_command(move || app.state::<SkillCenter>().delete_skill_set(&id).map_err(to_err)).await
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
async fn git_settings_get() -> Result<GitSettings, String> {
    blocking_command(move || git_source_control::load_settings().map_err(to_err)).await
}

#[tauri::command]
async fn git_settings_save(settings: GitSettings) -> Result<GitSettings, String> {
    blocking_command(move || git_source_control::save_settings(settings).map_err(to_err)).await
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
        Some("mcode_cli") => Ok(AgentRuntimeKind::MCodeCli),
        Some("pi") => Ok(AgentRuntimeKind::Pi),
        Some("oh_my_pi") => Err("该 CLI 已移除，历史会话不能启动或恢复".to_string()),
        Some("opencode") => Ok(AgentRuntimeKind::OpenCode),
        Some("zcode_cli" | "z_code_cli") => Ok(AgentRuntimeKind::ZCodeCli),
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
        AgentRuntimeKind::Pi => {}
        AgentRuntimeKind::OpenCode => {
            command
                .arg("--dangerously-skip-permissions")
                .arg("--dir")
                .arg(&record.cwd);
        }
        // zcode CLI TUI 在会话内自行管理权限模式，启动无需附加参数。
        AgentRuntimeKind::ZCodeCli => {}
        AgentRuntimeKind::Antigravity => return Err("Antigravity CLI 请在原生会话内管理权限".into()),
        _ => return Err("该运行环境已移除，不能启动或恢复".into()),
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
    let registry = session_state.registry_directory();
    command.env("CREWVELA_SESSION_DIR", registry);
    if kind == AgentRuntimeKind::ClaudeCode {
        let hook = session_state.hook_command(&record.id).map_err(to_err)?;
        let mut identity = pty::session_identity(&record.id).map_err(to_err)?;
        identity.insert("CREWVELA_SESSION_DIR".into(), registry.display().to_string());
        let server = session_mcp::claude_server(&record.id, registry).map_err(to_err)?;
        command.arg("--mcp-config").arg(serde_json::json!({"mcpServers":{"crewvela_sessions":server}}).to_string());
        command
            .arg("--settings")
            .arg(pty::build_settings_json(&identity, &hook));
    }
    if kind == AgentRuntimeKind::Codex {
        for (key, value) in pty::session_identity(&record.id).map_err(to_err)? {
            pty::configure_codex_tool_env(command, &key, &value).map_err(to_err)?;
        }
        pty::configure_codex_tool_env(command, "CREWVELA_SESSION_DIR", &registry.display().to_string()).map_err(to_err)?;
        session_mcp::configure_codex(command, &record.id, registry).map_err(to_err)?;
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
    open_runtime_session_with_resume_policy(record, pty_state, session_state, yolo, launch_models, false)
}

fn open_runtime_session_with_resume_policy(
    record: &SessionRecord,
    pty_state: &PtyManager,
    session_state: &SessionManager,
    yolo: bool,
    launch_models: Option<&runtime::models::Selection>,
    require_original: bool,
) -> Result<SessionRecord, String> {
    let pty_state = &pty_state.admitted().map_err(to_err)?;
    worktree_management::verify_start(record, session_state).map_err(to_err)?;
    let kind = standalone_runtime_kind(record)?;
    kind.ensure_available().map_err(to_err)?;
    if let Some(pty_id) = record.pty_id {
        if pty_state.is_running(pty_id) {
            return Ok(record.clone());
        }
        pty_state.kill(pty_id).map_err(to_err)?;
    }
    if require_original {
        if pty_state.app_session_running(&record.id) { return Err("原终端进程仍在运行".into()); }
    } else {
        pty_state.kill_for_app_session(&record.id).map_err(to_err)?;
    }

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
    let previous_arg_count = command.get_args().count();
    session_state
        .configure_runtime_resume(&mut command, record)
        .map_err(to_err)?;
    if require_original && !command.get_args().skip(previous_arg_count)
        .any(|arg| matches!(arg.to_str(), Some("resume" | "--resume" | "--session"))) {
        return Err("该 CLI 没有可用的原生会话定位，未启动新会话".into());
    }
    configure_runtime_hooks(kind, &mut command, record, session_state)?;
        if let Some(mode) = record.cli_launch_mode.as_deref() {
            let new_session = record.status == sessions::SessionStatus::Pending && record.created_at == record.updated_at;
            let mode = runtime_launch::session_mode(kind.as_str(), mode, new_session);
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
async fn launch_terminal(
    shell: TerminalShell,
    cwd: Option<String>,
    project_id: Option<String>,
    app: AppHandle,
) -> Result<SessionRecord, String> {
    blocking_command(move || {
        let pty_state = app.state::<PtyManager>().admitted().map_err(to_err)?;
        let session_state = app.state::<SessionManager>();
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
    }).await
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

#[derive(Serialize)]
#[serde(untagged)]
enum SessionSnapshot {
    All(Vec<SessionRecord>),
    Versioned { version: u64, sessions: Option<Vec<SessionRecord>> },
}

#[tauri::command]
async fn session_snapshot(
    app: AppHandle,
    state: State<'_, SessionManager>,
    known_version: Option<u64>,
) -> Result<SessionSnapshot, String> {
    let state = state.inner().clone();
    blocking_command(move || {
        flush_title_summaries(&app, &state);
        // Direct readers (quick commands, runtime management) expect a list.
        // The periodic reader shares the same exact snapshot as pty_poll_all.
        let Some(version) = known_version else { return Ok(SessionSnapshot::All(state.list())) };
        let snapshot = poll_session_records(&app, &state);
        Ok(SessionSnapshot::Versioned {
            version: snapshot.version,
            sessions: snapshot.for_client(Some(version)),
        })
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
    session_id: String,
    session_state: State<'_, SessionManager>,
) -> Result<Vec<TranscriptMessage>, String> {
    let record = session_state
        .get(&session_id)
        .ok_or_else(|| format!("未找到会话: {session_id}"))?;
    let sessions = session_state.inner().clone();
    blocking_command(move || {
        retired_chat_history::read(&record)
            .and_then(|history| match history {
                Some(history) => Ok(history),
                None => native_cli_history::read(&record, &sessions),
            }).map_err(to_err)
    }).await
}

#[tauri::command]
async fn resume_session(
    session_id: String,
    require_original: Option<bool>,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
) -> Result<SessionRecord, String> {
    let pty_state = pty_state.inner().clone();
    let session_state = session_state.inner().clone();
    // CLI 初始化和恢复可能等待子进程；不得阻塞 Tauri 窗口线程。
    tauri::async_runtime::spawn_blocking(move || {
        let lifecycle = session_state.lifecycle_lock(&session_id);
        let _lifecycle = lifecycle.lock().unwrap();
        terminal_handoff::ensure_resume_allowed(session_state.registry_directory(), &session_id).map_err(to_err)?;
        session_state.ingest_events().map_err(to_err)?;
        let record = session_state
            .get(&session_id)
            .ok_or_else(|| format!("未找到会话: {session_id}"))?;

        if record.retired_agent_runtime {
            return Err("该历史会话的运行时已退役".into());
        }
        let strict_resume = require_original == Some(true);
        if strict_resume {
            if record.pty_id.is_some() || record.archived_at.is_some() {
                return Err("原会话正在运行或已归档，请先到原工作区处理".into());
            }
            if record.kind == SessionKind::Terminal && record.agent_runtime_kind.is_none() {
                return Err("普通终端没有可恢复的原生 Agent 会话".into());
            }
            if record.kind != SessionKind::Terminal && record.claude_session_id.is_empty() {
                return Err("该会话没有可用的原生会话 ID".into());
            }
        }
        if record.kind == SessionKind::Terminal {
            let opened = if record.agent_runtime_kind.is_some() {
                open_runtime_session_with_resume_policy(&record, &pty_state, &session_state, false, None, strict_resume)
            } else {
                open_terminal_session(&record, &pty_state, &session_state)
            };
            return match opened {
                Ok(started) => Ok(started),
                Err(error) => {
                    if !strict_resume { let _ = session_state.mark_error(&record.id, error.clone()); }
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
                if !strict_resume { let _ = session_state.mark_error(&record.id, error.clone()); }
                Err(error)
            }
        }
    }).await.map_err(to_err)?
}

#[tauri::command]
async fn rename_session(
    session_id: String,
    title: String,
    app: AppHandle,
) -> Result<SessionRecord, String> {
    blocking_command(move || app.state::<SessionManager>().rename(&session_id, &title).map_err(to_err)).await
}

#[tauri::command]
async fn stop_session(session_id: String, app: AppHandle) -> Result<SessionRecord, String> {
    blocking_command(move || {
        let pty_state = app.state::<PtyManager>();
        let session_state = app.state::<SessionManager>();
        let action_queue = app.state::<SessionActionQueue>();
        let lifecycle = session_state.lifecycle_lock(&session_id);
        let _lifecycle = lifecycle.lock().unwrap();
        detach_session_runtime(&session_id, &pty_state, &session_state, &action_queue)?;
        session_state.mark_stopped(&session_id).map_err(to_err)
    }).await
}

#[tauri::command(async)]
fn archive_session(
    session_id: String,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
    app: AppHandle,
) -> Result<SessionRecord, String> {
    let lifecycle = session_state.lifecycle_lock(&session_id);
    let _lifecycle = lifecycle.lock().unwrap();
    let archived = (|| -> Result<SessionRecord, String> {
    let record = detach_session_runtime(&session_id, &pty_state, &session_state, &action_queue)?;
    if record.pty_id.is_some() {
        session_state.mark_stopped(&session_id).map_err(to_err)?;
    }
    session_state.archive(&session_id).map_err(to_err)
    })()?;
    worktree_management::after_archive(&app, &session_state, &archived)?;
    Ok(archived)
}

#[tauri::command]
async fn restore_archived_session(session_id: String, app: AppHandle) -> Result<SessionRecord, String> {
    blocking_command(move || {
        let session_state = app.state::<SessionManager>();
        let lifecycle = session_state.lifecycle_lock(&session_id);
        let _guard = lifecycle.lock().unwrap();
        session_state.restore(&session_id).map_err(to_err)
    }).await
}

#[tauri::command(async)]
fn archive_project_sessions(
    project_id: String,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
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
        let record = detach_session_runtime(&session.id, &pty_state, &session_state, &action_queue)?;
        if record.pty_id.is_some() {
            session_state.mark_stopped(&session.id).map_err(to_err)?;
        }
    }
    // A launch or restore may finish while the old processes are stopping.
    // Only archive records whose lifecycle we actually checked.
    let ids = sessions.iter().map(|record| record.id.clone()).collect();
    let count = session_state.archive_project_batch(&project_id, &ids).map_err(to_err)?;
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
    session_id: String,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
    usage_state: State<'_, UsageTracker>,
) -> Result<(), String> {
    delete_session_inner(&session_id, &pty_state, &session_state, &action_queue, &usage_state)
}

fn delete_session_inner(
    session_id: &str, pty_state: &PtyManager, session_state: &SessionManager,
    action_queue: &SessionActionQueue, usage_state: &UsageTracker,
) -> Result<(), String> {
    let lifecycle = session_state.lifecycle_lock(session_id);
    let _lifecycle = lifecycle.lock().unwrap();

    if let Some(record) = session_state.get(session_id) {
        worktree_management::verify_process_owner(&record).map_err(to_err)?;
    }
    let record = detach_session_runtime(session_id, pty_state, session_state, action_queue)?;
    // A later worktree protection check can refuse deletion. The surviving
    // record must not point at a terminal that has already been stopped.
    if record.pty_id.is_some() {
        session_state.mark_stopped(session_id).map_err(to_err)?;
    }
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
    session_state.delete(session_id).map_err(to_err)?;
    usage_state.drop_session(session_id);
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
    usage_state: State<'_, UsageTracker>,
) -> Result<usize, String> {
    // Fixed batch: sessions attached/created after this snapshot belong to the
    // next user action. Each old record uses exactly the single-delete guard.
    let batch = session_state.list();
    delete_session_batch(batch, |id| {
        delete_session_inner(id, &pty_state, &session_state, &action_queue, &usage_state)
    })
}

fn ensure_session_message_target(target: &SessionRecord) -> Result<(), String> {
    if target.retired_agent_runtime { return Err("目标会话已因 Runtime 切换退役，请重新选择成员当前会话".into()); }
    if target.archived_at.is_some() { return Err("目标会话已归档，请恢复会话或选择当前会话".into()); }
    if target.agent_runtime_kind.as_deref() == Some("mcode_cli") {
        return Err("请在 MiniMax Code 的独立终端中输入消息".into());
    }
    runtime_preferences::ensure_session_available(target).map_err(to_err)
}

/// 执行一条到点的自动化动作，返回 (是否成功, 历史记录描述)。不 panic、不向上抛，
/// 失败全部转化为熔断计数——自动化是无人值守路径，错误必须留在历史里。
/// 时间型自动化出列执行。pty_poll_all 主循环会调用；另外由独立的
/// automation_tick 心跳驱动——没有终端会话时主轮询不跑，调度器不会停摆。
#[tauri::command]
async fn submit_session_prompt(
    session_id: String,
    text: String,
    app: AppHandle,
) -> Result<(), String> {
    blocking_command(move || {
        let sessions = app.state::<SessionManager>();
        let queue = app.state::<SessionActionQueue>();
        if text.trim().is_empty() || text.chars().count() > 32_000 { return Err("指令不能为空且最多 32000 字".into()); }
        let lock = sessions.lifecycle_lock(&session_id);
        let _guard = lock.lock().unwrap();
        let target = sessions.get(&session_id).ok_or("目标会话不存在")?;
        ensure_session_message_target(&target)?;
        if target.pty_id.is_none() { return Err("请先启动终端会话".into()); }
        queue.enqueue_messages_durable(vec![(session_id, QueuedMessage::new(text))]).map_err(to_err)
    }).await
}

fn busy_automation_ids(automations: &AutomationManager, sessions: &SessionManager, queue: &SessionActionQueue) -> HashSet<String> {
    automations.activity_snapshot().into_iter().filter(|(_, active, ids)| *active || ids.iter().any(|id| {
        if queue.has_pending_work(id) { return true; }
        let Some(session) = sessions.get(id) else { return false; };
        matches!(session.status, SessionStatus::Pending | SessionStatus::Waiting)
            || (session.status == SessionStatus::Running && !sessions.is_ready_for_prompt(id))
    })).map(|(id, _, _)| id).collect()
}

fn dispatch_due_automations(
    pty_state: &PtyManager,
    session_state: &SessionManager,
    action_queue: &SessionActionQueue,
    automation_state: &AutomationManager,
) -> Result<(), String> {
    // Leave due tasks in the scheduler while shutdown owns the managers.
    let Ok(admitted) = pty_state.admitted() else { return Ok(()) };
    let pty_state = &admitted;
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
    session_state.flush_peer_receipts();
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
    // The exit poll can run during shutdown. Preserve events for a retry
    // if shutdown is cancelled.
    let Ok(admitted) = pty_state.admitted() else { return Ok(()) };
    let pty_state = &admitted;
    let mut pending: Vec<_> = session_state
        .drain_transitions()
        .into_iter()
        .filter(|transition| {
            matches!(
                transition.to,
                SessionStatus::Completed | SessionStatus::Error
            )
                && !session_state.get(&transition.session_id).is_some_and(|session| {
                    session.agent_runtime_kind.as_deref() == Some("mcode_cli")
                })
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
    let mut errors = Vec::new();
    for (pty_id, chunk) in chunks {
        if let Some(code) = chunk.code {
            let lifecycle = session_state.lifecycle_lock(&chunk.app_session_id);
            let _guard = lifecycle.lock().unwrap();
            let Some(current) = session_state.get(&chunk.app_session_id) else { continue; };
            if current.pty_id != Some(*pty_id) { continue; }
            // Root exit is only an observation, not proof that descendants are
            // gone. Never clear a restored B binding using a stale A chunk.
            let stopped = match pty_state.stop_for_exit(*pty_id) {
                Ok(stopped) => stopped,
                Err(error) => {
                    errors.push(format!("终端 {pty_id} 清理失败：{error:#}"));
                    continue;
                }
            };
            chunk.data.push_str(&stopped.data);
            if let Some(warning) = stopped.warning {
                eprintln!("[crewvela] {warning}");
                chunk.data.push_str(&format!("\r\n[输出警告] {warning}\r\n"));
            }
            match session_state.mark_exit_if_pty(&chunk.app_session_id, *pty_id, code) {
                Ok(Some(_)) => action_queue.discard_on_stop(&chunk.app_session_id),
                Ok(None) => {}
                Err(error) => {
                    // The process tree has stopped even if saving its exit failed.
                    action_queue.discard_on_stop(&chunk.app_session_id);
                    errors.push(format!("终端 {pty_id} 退出状态保存失败：{error:#}"));
                }
            }
        }
    }
    if let Err(error) = dispatch_session_event_automations(
        pty_state,
        session_state,
        action_queue,
        automation_state,
    ) {
        errors.push(error);
    }
    if errors.is_empty() { Ok(()) } else { Err(errors.join("；")) }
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
    state: State<'_, AutomationManager>,
) -> Result<Vec<Automation>, String> {
    let pty = pty.admitted().map_err(to_err)?;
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
async fn list_automations(app: AppHandle) -> Result<Vec<Automation>, String> {
    blocking_command(move || Ok(app.state::<AutomationManager>().list())).await
}

#[tauri::command(async)]
fn acknowledge_automation_run(id:String,run_id:String,confirmed:bool,state:State<'_,AutomationManager>,queue:State<'_,SessionActionQueue>) -> Result<Vec<Automation>,String> {
    if !confirmed {return Err("请先检查原会话，确认原任务不再执行".into());}
    state.acknowledge_unknown(&id,&run_id,&queue).map_err(to_err)?;
    Ok(state.list())
}

#[tauri::command]
async fn create_automation(input: NewAutomation, app: AppHandle) -> Result<Automation, String> {
    blocking_command(move || {
        let session_state = app.state::<SessionManager>();
        let automation_state = app.state::<AutomationManager>();
        create_automation_inner(input, &session_state, &automation_state)
    }).await
}

fn create_automation_inner(input: NewAutomation, session_state: &SessionManager, automation_state: &AutomationManager) -> Result<Automation, String> {
    save_automation_inner(None, input, session_state, automation_state)
}

#[tauri::command]
async fn update_automation(
    id: String,
    input: NewAutomation,
    app: AppHandle,
) -> Result<Automation, String> {
    blocking_command(move || {
        let session_state = app.state::<SessionManager>();
        let automation_state = app.state::<AutomationManager>();
        save_automation_inner(Some(&id), input, &session_state, &automation_state)
    }).await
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
async fn set_automation_enabled(
    id: String,
    enabled: bool,
    app: AppHandle,
) -> Result<Automation, String> {
    blocking_command(move || {
        let state = app.state::<AutomationManager>();
        state
            .set_enabled(&id, enabled, automation::now_millis())
            .map_err(to_err)
    }).await
}

#[tauri::command]
async fn delete_automation(id: String, app: AppHandle) -> Result<(), String> {
    blocking_command(move || app.state::<AutomationManager>().delete(&id).map_err(to_err)).await
}

/// cron 高级模式的实时预览：返回接下来 3 个触发点（毫秒），非法表达式报错。
#[tauri::command]
async fn preview_cron_trigger(expr: String) -> Result<Vec<u64>, String> {
    blocking_command(move || automation::cron_next_runs(&expr, automation::now_millis(), 3).map_err(to_err)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CliTerminalStatus {
    process_running: bool,
    input_ready: bool,
    working: bool,
    waiting_for_trust: bool,
    status: SessionStatus,
    blocker: Option<sessions::RuntimePromptBlocker>,
    queued_input: bool,
}

#[tauri::command(async)]
fn cli_terminal_status(
    pty_id: u32,
    pty_state: State<'_, PtyManager>,
    session_state: State<'_, SessionManager>,
    action_queue: State<'_, SessionActionQueue>,
) -> Option<CliTerminalStatus> {
    let (record, input_ready, blocker) = session_state.cli_prompt_diagnostics(pty_id)?;
    Some(CliTerminalStatus {
        process_running: pty_state.is_running(pty_id),
        input_ready,
        working: !session_state.working_cli_pty_ids(std::slice::from_ref(&record)).is_empty(),
        waiting_for_trust: matches!(pty_state.workspace_trust_state(&record.id), pty::WorkspaceTrustState::Awaiting),
        status: record.status,
        blocker,
        queued_input: action_queue.has_pending_work(&record.id),
    })
}

#[tauri::command(async)]
fn cli_message_receipts(pty_id: u32, state: State<'_, SessionManager>) -> Result<Vec<serde_json::Value>, String> {
    let Some((record, _, _)) = state.cli_prompt_diagnostics(pty_id) else { return Ok(Vec::new()); };
    messaging::recent(&state.registry_directory().join(messaging::MAILBOX), &record.id).map_err(to_err)
}

#[tauri::command]
async fn cli_export_terminal_text(window: tauri::WebviewWindow, text: String) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;

    if text.trim().is_empty() || text.len() > 1024 * 1024 {
        return Err("终端输出为空或超过导出大小上限".into());
    }
    let (selected, selection) = tokio::sync::oneshot::channel();
    window.dialog().file().set_parent(&window).set_file_name("terminal-output.txt")
        .save_file(move |path| { let _ = selected.send(path); });
    let Some(destination) = selection.await.map_err(|_| "无法打开保存窗口")? else { return Ok(false); };
    let destination = destination.into_path().map_err(to_err)?;
    blocking_command(move || providers::write_atomic(&destination, text.as_bytes()).map(|()| true).map_err(to_err)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PollResult {
    chunks: std::collections::HashMap<u32, pty::PtyChunk>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sessions: Option<Vec<SessionRecord>>,
    session_version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<String>,
    working_cli_pty_ids: Vec<u32>,
    communication_deliveries: Vec<messaging::CommunicationDelivery>,
    cli_attention: std::collections::HashMap<String, &'static str>,
}

// Compare the actual records, including changes in the same millisecond.
// Keep the registry order for a linear comparison and sort only for delivery.
#[derive(Default)]
struct PollSessions {
    records: std::sync::Arc<Vec<SessionRecord>>,
    version: u64,
}

impl PollSessions {
    fn refresh(&mut self, records: &[SessionRecord]) -> Self {
        let visible = records.iter().filter(|record| record.archived_at.is_none());
        if self.version == 0 || !visible.clone().eq(self.records.iter()) {
            self.records = std::sync::Arc::new(visible.cloned().collect());
            self.version += 1;
        }
        Self { records: self.records.clone(), version: self.version }
    }

    fn for_client(&self, known_version: Option<u64>) -> Option<Vec<SessionRecord>> {
        if known_version == Some(self.version) { return None; }
        let mut records = self.records.as_ref().clone();
        records.sort_by_key(|session| std::cmp::Reverse(session.updated_at));
        Some(records)
    }
}

fn poll_session_records(app: &AppHandle, session_state: &SessionManager) -> PollSessions {
    let cache = app.state::<std::sync::Mutex<PollSessions>>();
    session_state.with_records(|records| cache.lock().unwrap().refresh(records))
}

fn mark_interactive_runtime_prompts(
    chunks: &std::collections::HashMap<u32, pty::PtyChunk>,
    session_state: &SessionManager,
) {
    for (pty_id, chunk) in chunks.iter().filter(|(_, chunk)| chunk.code.is_none() && !chunk.data.is_empty()) {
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
                AgentRuntimeKind::ClaudeCode | AgentRuntimeKind::Pi | AgentRuntimeKind::MCodeCli
            ) {
                continue;
            }
            session_state.observe_runtime_prompt_output_with_blocker(
                &chunk.app_session_id,
                &chunk.data,
                |output| runtime::interactive_runtime_prompt_ready(kind, output),
                |screen| {
                    if kind == AgentRuntimeKind::Antigravity {
                        // The visible idle footer supersedes any old dialog text above it.
                        !runtime::interactive_runtime_prompt_ready(kind, screen) && runtime::interactive_runtime_prompt_blocked(screen)
                    } else { runtime::interactive_runtime_prompt_blocked(screen) }
                },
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

#[tauri::command]
async fn pty_poll_all(app: AppHandle, known_version: Option<u64>) -> Result<PollResult, String> {
    blocking_command(move || poll_terminals(&app, known_version)).await
}

fn poll_terminals(app: &AppHandle, known_version: Option<u64>) -> Result<PollResult, String> {
    let pty_state = app.state::<PtyManager>();
    let session_state = app.state::<SessionManager>();
    let action_queue = app.state::<SessionActionQueue>();
    let automation_state = app.state::<AutomationManager>();
    let approvals_state = app.state::<ApprovalAutoResponder>();
    session_state.ingest_events().map_err(to_err)?;
    flush_title_summaries(app, &session_state);
    // Allow/Deny 审批策略的等待会话直接代答；Ask 的出卡片等人工（list_approval_cards）。
    approvals_state.flush(&pty_state, &session_state, &action_queue);
    // 到点自动化任务出列执行；消息/广播类动作随本轮 flush 一并投递。
    let dispatch = dispatch_due_automations(
        &pty_state,
        &session_state,
        &action_queue,
        &automation_state,
    );
    let mut chunks = pty_state.poll_all();
    mark_interactive_runtime_prompts(&chunks, &session_state);
    // poll_all drains every terminal. A single cleanup or automation failure
    // must not discard this batch, including output from unrelated terminals.
    let exits = process_polled_session_exits(
        &mut chunks,
        &pty_state,
        &session_state,
        &action_queue,
        &automation_state,
    );
    let warning = match (dispatch, exits) {
        (Err(first), Err(second)) => Some(format!("{first}；{second}")),
        (Err(error), _) | (_, Err(error)) => Some(error),
        _ => None,
    };
    action_queue.flush_ready(&session_state, &pty_state);
    // 文本已投递的会话补发提交回车（延迟到达的在本轮生效）。
    action_queue.flush_pending_submits(&session_state, &pty_state);
    session_state.flush_peer_receipts();
    let snapshot = poll_session_records(app, &session_state);
    let sessions = &snapshot.records;
    let working_cli_pty_ids = session_state.working_cli_pty_ids(sessions);
    let communication_deliveries = action_queue.take_communication_deliveries();
    let blockers = session_state.interactive_cli_blockers();
    let awaiting_trust = pty_state.awaiting_workspace_trust();
    let cli_attention = sessions.iter().filter(|record| {
        record.pty_id.is_some() && messaging::is_agent(record)
    }).filter_map(|record| {
        let reason = if awaiting_trust.contains(&record.id) {
            "trust"
        } else if let Some(blocker) = blockers.get(&record.id) {
            match blocker {
                sessions::RuntimePromptBlocker::Update => "update",
                sessions::RuntimePromptBlocker::Dialog => "dialog",
                sessions::RuntimePromptBlocker::Busy => return None,
            }
        } else { return None; };
        Some((record.id.clone(), reason))
    }).collect();
    Ok(PollResult {
        chunks, sessions: snapshot.for_client(known_version), session_version: snapshot.version,
        warning, working_cli_pty_ids, communication_deliveries, cli_attention,
    })
}

#[tauri::command]
async fn pty_input(
    session_id: u32,
    bytes: Vec<u8>,
    app: AppHandle,
) -> Result<(), String> {
    blocking_command(move || {
        let pty_state = app.state::<PtyManager>();
        let session_state = app.state::<SessionManager>();
        let action_queue = app.state::<SessionActionQueue>();
        write_terminal_input(&session_state, &action_queue, session_id, &bytes, || {
            pty_state.write(session_id, &bytes).map_err(to_err)
        })
    }).await
}

fn write_terminal_input(
    sessions: &SessionManager,
    queue: &SessionActionQueue,
    pty_id: u32,
    bytes: &[u8],
    write: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let submit = terminal_input_is_submit(bytes);
    // Background polling ingests hooks. Only a submission can acknowledge a
    // prompt, so drain earlier permission events before Enter, not every byte.
    if submit {
        sessions.ingest_events().map_err(to_err)?;
    }
    let record = active_pty_session(sessions, pty_id);
    if let Some(record) = record.as_ref() {
        runtime_preferences::ensure_session_available(record).map_err(to_err)?;
    }
    write()?;
    if submit {
        if let Some(record) = record {
            if record.status == SessionStatus::Waiting || sessions.runtime_prompt_is_blocked(&record.id) {
                queue.hold_pending_submit_for_blocker(&record.id);
            } else {
                queue.cancel_pending_submit(&record.id);
            }
        }
        sessions.mark_terminal_submission(pty_id).map_err(to_err)?;
    }
    Ok(())
}

fn terminal_input_is_submit(bytes: &[u8]) -> bool {
    // Enter is a separate xterm input event. Newlines inside pasted text (including
    // bracketed paste) must not confirm an approval or acknowledge queued delivery.
    matches!(bytes, b"\r" | b"\n" | b"\r\n")
}

fn active_pty_session(sessions: &SessionManager, pty_id: u32) -> Option<SessionRecord> {
    sessions.with_records(|records| records.iter()
        .find(|record| record.archived_at.is_none() && record.pty_id == Some(pty_id))
        .cloned())
}

#[tauri::command]
async fn pty_resize(
    session_id: u32,
    rows: u16,
    cols: u16,
    app: AppHandle,
) -> Result<(), String> {
    blocking_command(move || {
        let state = app.state::<PtyManager>();
        let sessions = app.state::<SessionManager>();
        state.resize(session_id, rows, cols).map_err(to_err)?;
        if let Some(session) = active_pty_session(&sessions, session_id) {
            sessions.resize_runtime_prompt(&session.id, rows, cols);
        }
        Ok(())
    }).await
}

#[tauri::command]
async fn list_approval_cards(app: AppHandle) -> Result<Vec<ApprovalCard>, String> {
    blocking_command(move || {
        let session_state = app.state::<SessionManager>();
        Ok(collect_approval_cards(&session_state))
    }).await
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
async fn respond_session_approval(
    session_id: String,
    action: ApprovalDecision,
    expected_pty_id: u32,
    expected_waiting_since: u64,
    app: AppHandle,
) -> Result<SessionRecord, String> {
    blocking_command(move || {
        let pty_state = app.state::<PtyManager>();
        let session_state = app.state::<SessionManager>();
        let action_queue = app.state::<SessionActionQueue>();
        respond_session_approval_inner(&session_id, action, expected_pty_id, expected_waiting_since, &pty_state, &session_state, &action_queue)
    }).await
}

#[tauri::command]
async fn set_session_approval_policy(
    session_id: String,
    policy: ApprovalPolicy,
    app: AppHandle,
) -> Result<SessionRecord, String> {
    blocking_command(move || {
        let session_state = app.state::<SessionManager>();
        session_state
            .set_approval_policy(&session_id, policy)
            .map_err(to_err)
    }).await
}

#[tauri::command]
async fn pty_kill_all(app: AppHandle) -> Result<(), String> {
    blocking_command(move || {
        let pty_state = app.state::<PtyManager>();
        let session_state = app.state::<SessionManager>();
        let action_queue = app.state::<SessionActionQueue>();
        pty_state.kill_all().map_err(to_err)?;
        action_queue.clear();
        session_state.mark_all_stopped().map_err(to_err)
    }).await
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
    voice_input::configure(tauri::Builder::default())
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
            app.manage(bots::BotStore::new(config_dir.join("bots.db")));
            app.manage(runtime_admission);
            app.manage(ApprovalAutoResponder::default());
            if !test_profile::active() { browser_control::start_panel_request_service(app.handle(), &config_dir); }
            app.manage(
                SessionActionQueue::open_at(config_dir.join("session-prompts.json"))
                .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            app.manage(
                AutomationManager::open_at(config_dir.join("automations.json"))
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            app.manage(NotificationOverlayState::default());
            codex_quota::retire_legacy_token();
            app.manage(QuotaState::new());
            app.manage(
                NotificationHistoryStore::new()
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            app.manage(
                SkillCenter::new()
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?,
            );
            for warning in retired_integrations::retire_owned_skills(&config_dir, &app.state::<SkillCenter>()).map_err(|e| -> Box<dyn std::error::Error> { e.into() })? { eprintln!("[crewvela] {warning}"); }
            if !test_profile::active() {
                if let Err(error) = communication_skill::sync_installed() { eprintln!("[crewvela] 同步会话通信技能失败：{error:#}"); }
            }
            if !test_profile::active() { browser_control::refresh_installed_skill(app.handle()); }
            app.manage(UsageTracker::default());
            app.manage(std::sync::Mutex::new(PollSessions::default()));
            app.manage(project_preview::LocalProjectServices::default());
            let session_manager = SessionManager::new()
                .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?;
            let mailbox = session_manager.registry_directory().join(messaging::MAILBOX);
            if let Err(error) = messaging::recover_incomplete_execution(&mailbox) {
                eprintln!("[crewvela] 恢复上次会话消息回执失败：{error:#}");
            }
            app.manage(session_manager);
            general_settings::apply_process_env(&general_settings::load_cached());
            keep_awake::start(app.handle().clone());
            setup_tray(app).map_err(|error| -> Box<dyn std::error::Error> {
                error.into()
            })?;
            // Isolated macOS windows must receive the store ID on the actual
            // builder, after all command state and the instance guard are ready.
            test_profile::build_isolated_windows(app,&isolated_windows)?;
            if let Ok(manager) = app.state::<roundtable::RoundtableState>().manager() {
                bots::telegram::start(config_dir.join("bots.db"), manager.clone(), app.state::<SessionManager>().inner().clone());
                bots::discord::start(config_dir.join("bots.db"), manager.clone(), app.state::<SessionManager>().inner().clone());
            }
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
            workspace_reference_info,
            workspace_open_reference,
            workspace_save_file_copy,
            workspace_search_files,
            workspace_quick_open,
            roundtable_status,
            roundtable_skills,
            bots::list_bot_workspace,
            bots::save_bot_profile,
            bots::save_bot_settings,
            bots::copy_bot_draft,
            bots::export_bot_template,
            bots::import_bot_template,
            bots::save_bot_group,
            bots::agent_memory::agent_memory_status,
            bots::agent_memory::prepare_agent_memory,
            bots::agent_memory::search_agent_memory,
            bots::agent_memory::publish_agent_memory,
            bots::agent_memory::automatic::agent_memory_history,
            bots::agent_memory::automatic::retry_agent_memory,
            bots::list_bot_memories,
            bots::memory::search_bot_memories,
            bots::memory::list_bot_memory_proposals,
            bots::memory::decide_bot_memory_proposal,
            bots::memory_review::bot_memory_review,
            bots::memory_review::save_bot_memory_review,
            bots::memory_review::run_bot_memory_review,
            bots::save_bot_memory,
            bots::delete_bot_memory,
            bots::send_bot_message,
            bots::load_bot_conversation,
            bots::search::search_bot_messages,
            bots::reports::get_bot_report_settings,
            bots::reports::save_bot_report_settings,
            bots::reports::list_bot_reports,
            bots::reports::generate_bot_report,
            bots::reports::mark_bot_report_read,
            bots::task_templates::list_bot_task_templates,
            bots::task_templates::save_bot_task_template,
            bots::task_templates::delete_bot_task_template,
            bots::tasks::get_bot_group_message_execution,
            bots::tasks::list_bot_group_tasks,
            bots::tasks::save_bot_group_task,
            bots::tasks::delete_bot_group_task,
            bots::tasks::start_bot_group_task,
            bots::conversation_actions::decide_bot_conversation_action,
            bots::change_bot_run,
            bots::topics::create_bot_topic,
            bots::topics::preview_bot_topic,
            bots::topics::finish_bot_topic,
            bots::topics::restore_bot_topic,
            bots::topics::share_bot_topic,
            bots::topics::summarize_bot_topic,
            bots::zcode_models::bot_zcode_models,
            bots::reset_bot_native_session,
            bots::save_bot_template_as,
            bots::generate_bot_draft,
            bots::routines::list_bot_routines,
            bots::routines::list_bot_routine_misses,
            bots::routines::resolve_bot_routine_miss,
            bots::routines::save_bot_routine,
            bots::routines::run_bot_routine,
            bots::routines::delete_bot_routine,
            bots::routines::get_bot_github,
            bots::routines::bind_bot_github,
            bots::routines::check_bot_github,
            bots::connectors::list_bot_cli_connectors,
            bots::connectors::feishu::bot_feishu_reply_status,
            bots::connectors::feishu::wizard::list_feishu_im_profiles,
            bots::connectors::feishu::wizard::list_feishu_im_destinations,
            bots::connectors::feishu::wizard::list_feishu_im_chats,
            bots::connectors::feishu::wizard::save_feishu_im_binding,
            bots::connectors::feishu::wizard::save_feishu_im_account_binding,
            bots::connectors::feishu::onboarding::feishu_im_cli_ready,
            bots::connectors::feishu::onboarding::feishu_im_account,
            bots::connectors::feishu::onboarding::feishu_im_health,
            bots::connectors::feishu::onboarding::begin_feishu_im_onboarding,
            bots::connectors::feishu::onboarding::feishu_im_onboarding_status,
            bots::connectors::feishu::onboarding::cancel_feishu_im_onboarding,
            bots::connectors::feishu::pairing::begin_feishu_im_pairing,
            bots::connectors::feishu::pairing::feishu_im_pairing_status,
            bots::connectors::feishu::pairing::cancel_feishu_im_pairing,
            bots::telegram::telegram_im_status,
            bots::telegram::telegram_im_destinations,
            bots::telegram::telegram_im_configure,
            bots::telegram::telegram_im_pair,
            bots::telegram::telegram_im_remove,
            bots::discord::discord_im_status,
            bots::discord::discord_im_destinations,
            bots::discord::discord_im_configure,
            bots::discord::discord_im_pair,
            bots::discord::discord_im_remove,
            bots::connectors::installation::start_bot_cli_installation,
            bots::connectors::installation::list_bot_cli_installations,
            bots::connectors::save_bot_cli_connector,
            bots::connectors::test_bot_cli_connector,
            bots::connectors::boss::login_bot_boss_connector,
            bots::connectors::douyin::authorize_bot_douyin_connector,
            bots::connectors::libtv::login_bot_libtv_connector,
            bots::connectors::boss::logout_bot_boss_connector,
            bots::connectors::jobs::list_bot_cli_jobs,
            bots::connectors::jobs::open_bot_cli_artifact,
            bots::routines::bots_tick,
            bots::inbox::list_bot_inbox,
            bots::inbox::list_bot_management,
            bots::github::bot_github_watch,
            bots::github::save_bot_github_watch,
            bots::github::list_bot_github_writes,
            bots::github::request_bot_github_write,
            bots::github::decide_bot_github_write,
            bots::suggestions::list_bot_suggestions,
            bots::suggestions::dismiss_bot_suggestion,
            bots::suggestions::generate_bot_skill_suggestion,
            roundtable_mcp_list,
            roundtable_mcp_discover,
            roundtable_mcp_import,
            roundtable_mcp_save,
            roundtable_mcp_delete,
            roundtable_mcp_probe,
            roundtable_deepseek_model_options,
            roundtable_embedded_model_options,
            roundtable_acp_model_options,
            roundtable_list,
            voice_input::chat_voice_start,
            voice_input::chat_voice_control,
            voice_input::chat_voice_model_status,
            voice_input::chat_voice_model_download,
            roundtable_search_messages,
            roundtable_message_source,
            roundtable_handoff_brief,
            roundtable_generate_skill_draft,
            roundtable_save_skill_draft,
            agent_diagnostic_incidents,
            agent_diagnostic_cli_status,
            roundtable_worktree_options,
            roundtable_manage_thread,
            roundtable_thread,
            roundtable_request_thread,
            roundtable_create_related,
            roundtable_fork_chat,
            roundtable_send,
            roundtable_start_goal,
            roundtable_control_goal,
            project_memory_status,
            project_memory_enable,
            project_memory_search,
            project_memory_save,
            project_memory_delete,
            roundtable_queue_message,
            roundtable_remove_queued,
            roundtable_resume_queue,
            roundtable_retry,
            roundtable_stop,
            roundtable_decide_approval,
            roundtable_diff,
            roundtable_telemetry,
            workspace_media_path,
            workspace_spreadsheet_preview,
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
            terminal_clipboard_source,
            terminal_clipboard_preview,
            clipboard_file_paths,
            chat_attachments::begin_chat_attachment,
            chat_attachments::append_chat_attachment,
            chat_attachments::finish_chat_attachment,
            chat_attachments::discard_chat_attachment,
            chat_attachments::read_chat_clipboard_attachments,
            write_pasted_files_to_temp,
            clipboard_image_file,
            paste_dropped_image,
            runtime_probe_all,
            runtime_check_updates,
            runtime_upgrade,
            runtime_install_environment,
            runtime_set_zcode_cli_path,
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
            list_sessions,
            list_archived_sessions,
            list_approval_cards,
            respond_session_approval,
            set_session_approval_policy,
            session_snapshot,
            session_usages,
            session_telemetry,
            session_transcript,
            terminal_handoff::terminal_handoff_list,
            terminal_handoff::terminal_handoff_preview,
            terminal_handoff::terminal_handoff_action,
            resume_session,
            rename_session,
            stop_session,
            archive_session,
            restore_archived_session,
            archive_project_sessions,
            delete_session,
            delete_all_sessions,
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
            cli_terminal_status,
            cli_message_receipts,
            cli_export_terminal_text,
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
                bots::connectors::boss::close_browsers();
                if let Some(state) = app.try_state::<roundtable::RoundtableState>() {
                    if let Ok(manager) = state.manager() {
                        if manager.has_active() {
                            if let Err(error) = manager.shutdown(std::time::Duration::from_secs(10)) {
                                eprintln!("[crewvela] 退出时无法确认聊天进程已停止：{error:#}");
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
            return report_shutdown_failure(app, format!("聊天任务停止未确认，未退出应用：{error:#}"));
        }
    }
    if let Some(services) = app.try_state::<project_preview::LocalProjectServices>() {
        if let Err(error) = services.stop_all() {
            return report_shutdown_failure(app, format!("开发服务停止未确认，未退出应用：{error:#}"));
        }
    }
    if let Some(m) = app.try_state::<PtyManager>() {
        if let Err(error) = m.kill_all() {
            let _ = app.emit("pty-stop-error", format!("终端停止未确认，保留窗口和队列：{error}"));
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

    #[tokio::test]
    async fn old_notification_commands_cannot_close_or_resurface_a_newer_notice() {
        let state = super::NotificationOverlayState::default();
        let mut updating = state.current.lock().await;
        *updating = Some(super::NotificationOverlayPayload {
            title: "latest".into(), body: String::new(), url: None, revision: 2,
        });
        let stale = state.for_revision(1);
        drop(updating);
        assert!(stale.await.is_none());
        let mut active = state.for_revision(2).await.unwrap();
        assert_eq!(active.as_ref().unwrap().title, "latest");
        *active = None;
        drop(active);
        assert!(state.for_revision(2).await.is_none());
    }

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
    fn snapshot_wire_format_distinguishes_no_change_from_empty_and_direct_reads() {
        let direct = SessionSnapshot::All(vec![]);
        assert_eq!(serde_json::to_string(&direct).unwrap(), "[]");
        let snapshot = PollSessions::default().refresh(&[]);
        for (known, expected) in [(0, serde_json::json!([])), (snapshot.version, serde_json::Value::Null)] {
            let response = SessionSnapshot::Versioned {
                version: snapshot.version, sessions: snapshot.for_client(Some(known)),
            };
            assert_eq!(serde_json::to_value(response).unwrap(),
                serde_json::json!({ "version": snapshot.version, "sessions": expected }));
        }
    }

    #[test]
    fn poll_sessions_acknowledges_only_exact_visible_records_and_sends_empty_snapshots() {
        let (root, sessions) = lifecycle_fixture();
        let mut cache = PollSessions::default();
        let first = cache.refresh(&[]);
        assert_eq!(first.for_client(None), Some(vec![]));
        let mut record = sessions.create_runtime(NewRuntimeSession {
            runtime_kind: "codex".into(), cwd: root.display().to_string(), project_id: None,
        }).unwrap();
        record.updated_at = 1;
        let mut newer = record.clone();
        newer.id = "new".into();
        newer.updated_at = 2;
        let mut records = [record, newer];
        let initial = cache.refresh(&records);
        let sorted = initial.for_client(Some(first.version)).unwrap();
        assert_eq!(sorted[0].id, "new");
        let stable = cache.refresh(&records);
        assert!(std::sync::Arc::ptr_eq(&stable.records, &initial.records));
        assert!(stable.for_client(Some(initial.version)).is_none());
        records[1].approval_policy = ApprovalPolicy::Deny;
        let changed = cache.refresh(&records);
        assert_eq!(changed.for_client(Some(initial.version)).unwrap()[0].approval_policy, ApprovalPolicy::Deny);
        assert_eq!(initial.for_client(None).unwrap()[0].approval_policy, ApprovalPolicy::Ask);
        for record in &mut records { record.archived_at = Some(3); }
        let cleared = cache.refresh(&records);
        assert_eq!(cleared.for_client(Some(changed.version)), Some(vec![]));
        records[0].title = "archived edit".into();
        assert!(cache.refresh(&records).for_client(Some(cleared.version)).is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn poll_unchanged_workspace_omits_history_but_keeps_live_output() {
        let (root, sessions) = lifecycle_fixture();
        let mut seed = sessions.create_runtime(NewRuntimeSession {
            runtime_kind: "codex".into(), cwd: ".".into(), project_id: None,
        }).unwrap();
        seed.title = "检查工作区".into();
        let records: Vec<_> = (0..1000).map(|i| {
            let mut record = seed.clone();
            record.id = format!("session-{i:04}");
            record
        }).collect();
        let mut cache = PollSessions::default();
        let mut poll = |known| {
            let snapshot = cache.refresh(&records);
            serde_json::to_vec(&PollResult {
                chunks: HashMap::from([(7, pty::PtyChunk {
                    app_session_id: "session-0000".into(), data: "新输出".into(), running: true, code: None,
                })]),
                sessions: snapshot.for_client(known), session_version: snapshot.version,
                warning: None, working_cli_pty_ids: vec![7], communication_deliveries: vec![],
                cli_attention: HashMap::new(),
            }).unwrap()
        };
        let full = poll(None);
        let incremental = poll(Some(1));
        let payload: serde_json::Value = serde_json::from_slice(&incremental).unwrap();
        assert!(payload.get("sessions").is_none());
        assert_eq!(payload["chunks"]["7"]["data"], "新输出");
        assert_eq!(payload["workingCliPtyIds"][0], 7);
        assert!(incremental.len() < 1024 && full.len() > 100 * incremental.len());
        eprintln!("1000 sessions, full poll {} bytes, acknowledged poll {} bytes", full.len(), incremental.len());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn poll_exit_errors_preserve_output_and_report_each_failed_cleanup() {
        let (root, sessions) = lifecycle_fixture();
        let mut chunks = HashMap::new();
        for pty_id in 1..=3 {
            let record = sessions.create_runtime(NewRuntimeSession {
                runtime_kind: "codex".into(), cwd: root.display().to_string(), project_id: None,
            }).unwrap();
            sessions.attach_runtime(&record.id, pty_id).unwrap();
            assert_eq!(active_pty_session(&sessions, pty_id).unwrap().id, record.id);
            chunks.insert(pty_id, pty::PtyChunk {
                app_session_id: record.id, data: format!("output {pty_id}"),
                running: pty_id == 3, code: (pty_id != 3).then_some(1),
            });
        }
        let warning = process_polled_session_exits(
            &mut chunks, &PtyManager::new(), &sessions, &SessionActionQueue::new(), &AutomationManager::new(),
        ).unwrap_err();
        assert!(warning.contains("终端 1") && warning.contains("终端 2"));
        assert_eq!(chunks[&3].data, "output 3");
        assert_eq!(chunks[&1].data, "output 1");
        assert!(active_pty_session(&sessions, 1).is_some());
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
        for runtime in ["claude_code", "codex", "kimi_code", "pi", "opencode", "antigravity", "zcode_cli"] {
            let record = sessions.create_runtime(NewRuntimeSession { runtime_kind: runtime.into(), cwd: project.path.clone(), project_id: Some(project.id.clone()) }).unwrap();
            assert_eq!(record.project_id.as_deref(), Some("project"));
            assert_eq!(record.cwd, project.path);
            assert_eq!(record.agent_runtime_kind.as_deref(), Some(runtime));
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn closing_does_not_consume_automation_transitions() {
        let (root, sessions) = lifecycle_fixture();
        let record = sessions.create_runtime(NewRuntimeSession {
            runtime_kind: "codex".into(), cwd: root.display().to_string(), project_id: None,
        }).unwrap();
        sessions.mark_exit(&record.id, 1).unwrap();
        let admission = runtime_admission::RuntimeAdmission::default();
        let ptys = PtyManager::with_admission(admission.clone());
        let _closing = admission.begin_shutdown(std::time::Duration::from_secs(1)).unwrap();
        dispatch_session_event_automations(&ptys, &sessions, &SessionActionQueue::new(), &AutomationManager::new()).unwrap();
        assert!(sessions.drain_transitions().iter().any(|t| t.session_id == record.id && t.to == SessionStatus::Error));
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
    fn terminal_input_does_not_reparse_unrelated_hooks_on_each_key() {
        let root = tempfile::tempdir().unwrap();
        let events = root.path().join("events");
        let sessions = SessionManager::open_at(root.path().join("sessions.json"), events.clone()).unwrap();
        let queue = SessionActionQueue::new();
        for index in 0..50 {
            let event = serde_json::json!({
                "session_id": format!("other-instance-{index}"),
                "hook_event_name": "Notification", "notification_type": "permission_prompt",
            });
            std::fs::write(events.join(format!("{index}.json")), event.to_string()).unwrap();
        }
        let start = std::time::Instant::now();
        for _ in 0..24 {
            assert_eq!(sessions.ingest_events().unwrap(), 0);
        }
        let scan_time = start.elapsed();
        let start = std::time::Instant::now();
        let mut writes = 0;
        for _ in 0..24 {
            write_terminal_input(&sessions, &queue, 42, b"x", || { writes += 1; Ok(()) }).unwrap();
        }
        eprintln!("24 keys, 50 other hooks: repeated scans {scan_time:?}, input handling {:?}", start.elapsed());
        assert_eq!(writes, 24);
        assert_eq!(std::fs::read_dir(events).unwrap().count(), 50);
    }

    #[test]
    fn terminal_typing_preserves_hooks_and_enter_observes_them_before_writing() {
        let root = tempfile::tempdir().unwrap();
        let events = root.path().join("events");
        let sessions = SessionManager::open_at(root.path().join("sessions.json"), events.clone()).unwrap();
        let queue = SessionActionQueue::new();
        let session = sessions.create(sessions::NewSession {
            provider_id: "test".into(), provider_name: "test".into(), cwd: root.path().display().to_string(),
            yolo: false, auto_mode: false, project_id: None,
        }).unwrap();
        sessions.attach_runtime(&session.id, 42).unwrap();
        let prompt = events.join("waiting.json");
        std::fs::write(&prompt, serde_json::json!({
            "session_id": session.claude_session_id, "hook_event_name": "Notification",
            "notification_type": "permission_prompt", "message": "fixture tool approval",
        }).to_string()).unwrap();
        for input in [b"x".as_slice(), b"\x1b[A", b"\x1b[200~a\nb\x1b[201~"] {
            write_terminal_input(&sessions, &queue, 42, input, || Ok(())).unwrap();
            assert!(prompt.exists(), "typing and paste must not scan the hook directory");
        }
        runtime_preferences::with_disabled_for_test(AgentRuntimeKind::ClaudeCode, || {
            assert!(write_terminal_input(&sessions, &queue, 42, b"x", || panic!("disabled input")).is_err());
        });
        let failed = write_terminal_input(&sessions, &queue, 42, b"\r", || {
            assert!(!prompt.exists());
            assert_eq!(sessions.get(&session.id).unwrap().status, SessionStatus::Waiting);
            Err("write failed".into())
        });
        assert_eq!(failed.unwrap_err(), "write failed");
        assert_eq!(sessions.get(&session.id).unwrap().status, SessionStatus::Waiting);
        write_terminal_input(&sessions, &queue, 42, b"\r", || Ok(())).unwrap();
        assert_eq!(sessions.get(&session.id).unwrap().status, SessionStatus::Running);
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
