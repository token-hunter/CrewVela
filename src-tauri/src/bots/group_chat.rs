use std::collections::HashSet;

use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use uuid::Uuid;

use super::{
    active_project, checked_text, send_with_delivery, BotMessage, BotReply, BotWorkspace,
    BotsStore, BusyBot,
};
use crate::sessions::{SessionManager, SessionStatus};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum DeliveryStage {
    Queued,
    Starting,
    Running,
    Completed,
    Failed,
    Stopped,
    Unconfirmed,
}

impl DeliveryStage {
    fn active(self) -> bool {
        matches!(self, Self::Queued | Self::Starting | Self::Running)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Delivery {
    pub(super) bot_id: String,
    pub(super) session_id: String,
    pub(super) turn_id: String,
    pub(super) stage: DeliveryStage,
    pub(super) detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) relay_notice: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) stage_started_at: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GroupMessage {
    pub(super) id: String,
    pub(super) group_id: String,
    pub(super) created_at: u64,
    pub(super) text: String,
    pub(super) reply_to: Option<BotReply>,
    pub(super) attachments: Vec<String>,
    pub(super) deliveries: Vec<Delivery>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) relay: Option<super::group_relay::Relay>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(super) relay_stopped: bool,
}

impl GroupMessage {
    pub(super) fn root_id(&self) -> &str {
        self.relay.as_ref().map_or(&self.id, |relay| &relay.root_message_id)
    }
}

fn round_stopped(workspace: &BotWorkspace, message: &GroupMessage) -> bool {
    workspace.group_messages.iter().any(|root| {
        root.id == message.root_id() && root.group_id == message.group_id && root.relay_stopped
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SendGroupMessage {
    id: String,
    group_id: String,
    bot_ids: Vec<String>,
    message: String,
    reply_to: Option<BotReply>,
    #[serde(default)]
    attachments: Vec<String>,
}

pub(super) fn enqueue(workspace: &mut BotWorkspace, mut input: SendGroupMessage) -> Result<bool> {
    Uuid::parse_str(&input.id).context("群消息编号无效")?;
    ensure!(input.attachments.len() <= 16, "每条消息最多附加 16 个文件");
    let text = if input.message.trim().is_empty() && !input.attachments.is_empty() {
        String::new()
    } else {
        checked_text(&input.message, 16_000, "消息")?
    };
    let mut seen = HashSet::new();
    input.bot_ids.retain(|id| seen.insert(id.clone()));
    if let Some(original) = workspace
        .group_messages
        .iter()
        .find(|message| message.id == input.id)
    {
        ensure!(
            original.group_id == input.group_id
                && original.text == text
                && original.reply_to == input.reply_to
                && original.attachments == input.attachments
                && original
                    .deliveries
                    .iter()
                    .map(|delivery| &delivery.bot_id)
                    .eq(&input.bot_ids),
            "此群消息已用于另一条请求"
        );
        return Ok(false);
    }
    let group = workspace.group(&input.group_id)?;
    ensure!(
        !input.bot_ids.is_empty() && input.bot_ids.len() <= group.members.len(),
        "请选择有效的群聊 Bot"
    );
    let now = crate::automation::now_millis();
    let deliveries = input
        .bot_ids
        .into_iter()
        .map(|bot_id| {
            let member = group
                .members
                .iter()
                .find(|member| member.bot_id == bot_id)
                .context("该 Bot 不在此群聊中")?;
            Ok(Delivery {
                bot_id,
                session_id: member.session_id.clone(),
                turn_id: Uuid::new_v4().to_string(),
                stage: DeliveryStage::Queued,
                detail: None,
                relay_notice: None,
                stage_started_at: Some(now),
            })
        })
        .collect::<Result<Vec<_>>>()?;
    super::group_context::publish_user(
        workspace
            .group_context
            .entry(input.group_id.clone())
            .or_default(),
        &input.group_id,
        &input.id,
        &text,
    );
    workspace.group_messages.push(GroupMessage {
        id: input.id,
        group_id: input.group_id,
        text,
        reply_to: input.reply_to,
        created_at: now,
        attachments: input.attachments,
        deliveries,
        relay: None,
        relay_stopped: false,
    });
    Ok(true)
}

#[tauri::command]
pub(crate) async fn bots_send_group(
    app: AppHandle,
    input: SendGroupMessage,
) -> Result<BotWorkspace, String> {
    crate::blocking_command(move || {
        let store = app.state::<BotsStore>();
        let workspace = store.read().map_err(crate::to_err)?;
        if !workspace
            .group_messages
            .iter()
            .any(|item| item.id == input.id)
        {
            let group = workspace.group(&input.group_id).map_err(crate::to_err)?;
            active_project(&group.project_id).map_err(crate::to_err)?;
            super::group_context::prepare(&app, &input.group_id).map_err(crate::to_err)?;
        }
        let next = store
            .update_if(|workspace| enqueue(workspace, input))
            .map_err(crate::to_err)?;
        pump(&app);
        Ok(next)
    })
    .await
}

pub(super) fn notify<R: Runtime>(app: &AppHandle<R>, revision: u64) {
    if let Err(error) = app.emit("bots-group-deliveries-changed", revision) {
        eprintln!("[crewvela] 群聊投递通知失败：{error}");
    }
}

fn locate<'a>(
    workspace: &'a BotWorkspace,
    message_id: &str,
    turn_id: &str,
) -> Option<(&'a GroupMessage, &'a Delivery)> {
    let message = workspace
        .group_messages
        .iter()
        .find(|message| message.id == message_id)?;
    Some((
        message,
        message
            .deliveries
            .iter()
            .find(|delivery| delivery.turn_id == turn_id)?,
    ))
}

pub(super) fn may_submit(store: &BotsStore, message_id: &str, turn_id: &str) -> Result<bool> {
    Ok(locate(&store.read()?, message_id, turn_id)
        .is_some_and(|(_, delivery)| delivery.stage == DeliveryStage::Starting))
}

fn transition<R: Runtime>(
    app: &AppHandle<R>,
    message_id: &str,
    turn_id: &str,
    expected: &[DeliveryStage],
    stage: DeliveryStage,
    detail: Option<String>,
) -> Result<bool> {
    let Some(store) = app.try_state::<BotsStore>() else {
        return Ok(false);
    };
    let mut changed = false;
    let next = store.update_if(|workspace| {
        let stopped = stage == DeliveryStage::Queued
            && locate(workspace, message_id, turn_id)
                .is_some_and(|(message, _)| round_stopped(workspace, message));
        let Some(delivery) = workspace
            .group_messages
            .iter_mut()
            .find(|message| message.id == message_id)
            .and_then(|message| {
                message
                    .deliveries
                    .iter_mut()
                    .find(|delivery| delivery.turn_id == turn_id)
            })
        else {
            return Ok(false);
        };
        if !expected.contains(&delivery.stage) {
            return Ok(false);
        }
        delivery.stage = if stopped { DeliveryStage::Stopped } else { stage };
        delivery.detail = if stopped { Some("本轮接力已停止".into()) } else { detail };
        delivery.stage_started_at = Some(crate::automation::now_millis());
        changed = true;
        Ok(true)
    })?;
    if changed {
        notify(app, next.revision);
    }
    Ok(changed)
}

pub(crate) fn finish<R: Runtime>(
    app: &AppHandle<R>,
    message_id: &str,
    turn_id: &str,
    outcome: SessionStatus,
    detail: Option<String>,
) {
    let stage = match outcome {
        SessionStatus::Completed => DeliveryStage::Completed,
        SessionStatus::Stopped => DeliveryStage::Stopped,
        _ => DeliveryStage::Failed,
    };
    let result = transition(
        app,
        message_id,
        turn_id,
        &[DeliveryStage::Starting, DeliveryStage::Running],
        stage,
        detail,
    );
    if let Err(error) = result {
        eprintln!("[crewvela] 保存群聊投递结果失败：{error:#}");
    }
}

pub(crate) fn pump<R: Runtime>(app: &AppHandle<R>) {
    let Some(store) = app.try_state::<BotsStore>() else {
        return;
    };
    let Ok(workspace) = store
        .read()
        .inspect_err(|error| eprintln!("[crewvela] 读取群聊投递队列失败：{error:#}"))
    else {
        return;
    };
    let mut seen = HashSet::new();
    let Ok(mut dispatching) = store.group_dispatching.lock() else {
        return;
    };
    for message in &workspace.group_messages {
        for delivery in message
            .deliveries
            .iter()
            .filter(|delivery| delivery.stage.active())
        {
            if !seen.insert(&delivery.session_id) || dispatching.contains(&delivery.session_id) {
                continue;
            }
            let Ok(bot) = workspace.bot(&delivery.bot_id) else {
                continue;
            };
            let cli = bot.runtime.manager(app);
            if cli.contains(&delivery.session_id)
                && cli
                    .snapshot(&delivery.session_id)
                    .is_ok_and(|snapshot| snapshot.busy)
            {
                continue;
            }
            dispatching.insert(delivery.session_id.clone());
            let app = app.clone();
            let message_id = message.id.clone();
            let turn_id = delivery.turn_id.clone();
            let session_id = delivery.session_id.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = dispatch(&app, &message_id, &turn_id) {
                    eprintln!("[crewvela] 群聊派发失败：{error:#}");
                }
                if let Ok(mut active) = app.state::<BotsStore>().group_dispatching.lock() {
                    active.remove(&session_id);
                }
            });
        }
    }
}

fn dispatch<R: Runtime>(app: &AppHandle<R>, message_id: &str, turn_id: &str) -> Result<()> {
    let _admission = app
        .state::<crate::runtime_admission::RuntimeAdmission>()
        .admit()?;
    let workspace = app.state::<BotsStore>().read()?;
    let Some((message, delivery)) = locate(&workspace, message_id, turn_id) else {
        return Ok(());
    };
    if delivery.stage != DeliveryStage::Queued {
        if matches!(delivery.stage, DeliveryStage::Starting | DeliveryStage::Running) {
            reconcile_delivery(app, &workspace, message, delivery)?;
        }
        return Ok(());
    }
    if !transition(
        app,
        message_id,
        turn_id,
        &[DeliveryStage::Queued],
        DeliveryStage::Starting,
        None,
    )? {
        return Ok(());
    }
    let result = send_with_delivery(
        app,
        BotMessage {
            bot_id: delivery.bot_id.clone(),
            group_id: Some(message.group_id.clone()),
            message: message.text.clone(),
            reply_to: message.reply_to.clone(),
            attachments: message.attachments.clone(),
        },
        None,
        Some((message_id, turn_id)),
    );
    let (stage, detail) = match result {
        Ok(_) => (DeliveryStage::Running, None),
        Err(error) if error.is::<BusyBot>() => (DeliveryStage::Queued, None),
        Err(error) => {
            let cli = workspace.bot(&delivery.bot_id)?.runtime.manager(app);
            let accepted = cli.contains(&delivery.session_id)
                && cli.snapshot(&delivery.session_id).is_ok_and(|snapshot| {
                    snapshot
                        .history
                        .iter()
                        .any(|item| item.id == turn_id && item.role == "user")
                });
            (
                if accepted {
                    DeliveryStage::Unconfirmed
                } else {
                    DeliveryStage::Failed
                },
                Some(format!("{error:#}")),
            )
        }
    };
    transition(
        app,
        message_id,
        turn_id,
        &[DeliveryStage::Starting],
        stage,
        detail,
    )?;
    Ok(())
}

fn reconcile_delivery<R: Runtime>(
    app: &AppHandle<R>,
    workspace: &BotWorkspace,
    message: &GroupMessage,
    delivery: &Delivery,
) -> Result<Option<DeliveryStage>> {
    let runtime = workspace.bot(&delivery.bot_id)?.runtime.manager(app);
    let snapshot = runtime.contains(&delivery.session_id)
        .then(|| runtime.snapshot(&delivery.session_id))
        .transpose()?;
    if snapshot.as_ref().is_some_and(|snapshot| snapshot.busy) {
        return Ok(None);
    }
    let history = snapshot.as_ref().map_or(&[][..], |snapshot| snapshot.history.as_slice());
    let reply = history.iter().find(|item| item.id == delivery.turn_id && item.role == "assistant");
    let metadata = history.iter().find(|item| item.id == delivery.turn_id && item.role == "user")
        .and_then(|item| item.bot_metadata.as_ref())
        .filter(|metadata| metadata.group_message_id.as_deref() == Some(message.id.as_str()));
    let stage = match metadata.and_then(|metadata| metadata.group_delivery_outcome) {
        Some(SessionStatus::Completed) => DeliveryStage::Completed,
        Some(SessionStatus::Error) => DeliveryStage::Failed,
        Some(SessionStatus::Stopped) => DeliveryStage::Stopped,
        _ => match reply.map(|item| item.stream_status.as_str()) {
            Some("completed") => DeliveryStage::Completed,
            Some("failed") => DeliveryStage::Failed,
            _ => DeliveryStage::Unconfirmed,
        },
    };
    if stage == DeliveryStage::Completed {
        if let Some(cursor) = metadata.and_then(|metadata| metadata.group_context.as_ref())
        {
            super::group_context::completed(app, cursor, &delivery.session_id, &delivery.turn_id, reply.map_or("", |reply| reply.text.as_str()));
        }
    }
    if stage != delivery.stage {
        let detail = match stage {
            DeliveryStage::Unconfirmed => Some("上次投递结果未确认，请先核对原会话".into()),
            DeliveryStage::Failed => delivery.detail.clone(),
            _ => None,
        };
        transition(app, &message.id, &delivery.turn_id, &[delivery.stage], stage, detail)?;
    }
    Ok(Some(stage))
}

fn stop_round(workspace: &mut BotWorkspace, root_message_id: &str) -> Result<bool> {
    let root = workspace.group_messages.iter_mut()
        .find(|message| message.id == root_message_id && message.relay.is_none())
        .context("找不到本轮接力的原始消息")?;
    if root.relay_stopped {
        return Ok(false);
    }
    let group_id = root.group_id.clone();
    root.relay_stopped = true;
    let now = crate::automation::now_millis();
    for message in &mut workspace.group_messages {
        if message.group_id == group_id && message.root_id() == root_message_id {
            for delivery in &mut message.deliveries {
                if delivery.stage == DeliveryStage::Queued {
                    delivery.stage = DeliveryStage::Stopped;
                    delivery.detail = Some("本轮接力已停止".into());
                    delivery.stage_started_at = Some(now);
                }
            }
        }
    }
    Ok(true)
}

#[tauri::command]
pub(crate) async fn bots_stop_group_relay(
    app: AppHandle,
    root_message_id: String,
) -> Result<BotWorkspace, String> {
    crate::blocking_command(move || {
        let next = app.state::<BotsStore>()
            .update_if(|workspace| stop_round(workspace, &root_message_id))
            .map_err(crate::to_err)?;
        notify(&app, next.revision);
        Ok(next)
    }).await
}

#[tauri::command]
pub(crate) async fn bots_reconcile_group_delivery(
    app: AppHandle,
    message_id: String,
    turn_id: String,
) -> Result<BotWorkspace, String> {
    crate::blocking_command(move || {
        let store = app.state::<BotsStore>();
        let workspace = store.read().map_err(crate::to_err)?;
        let (message, delivery) = locate(&workspace, &message_id, &turn_id)
            .context("找不到该投递").map_err(crate::to_err)?;
        if delivery.stage == DeliveryStage::Unconfirmed {
            let sessions = app.state::<SessionManager>();
            let lock = sessions.lifecycle_lock(&delivery.session_id);
            let _guard = lock.lock().map_err(|_| "Bot 会话锁已损坏".to_string())?;
            if reconcile_delivery(&app, &workspace, message, delivery).map_err(crate::to_err)?.is_none() {
                return Err("原会话正在运行，请等它结束后再核对。".into());
            }
        }
        store.read().map_err(crate::to_err)
    }).await
}

#[tauri::command]
pub(crate) async fn bots_retry_group_delivery(
    app: AppHandle,
    message_id: String,
    turn_id: String,
    confirmed_unknown: Option<bool>,
) -> Result<BotWorkspace, String> {
    crate::blocking_command(move || {
        let store = app.state::<BotsStore>();
        let before = store.read().map_err(crate::to_err)?;
        let (message, delivery) = locate(&before, &message_id, &turn_id)
            .context("找不到该投递").map_err(crate::to_err)?;
        let sessions = app.state::<SessionManager>();
        let lock = sessions.lifecycle_lock(&delivery.session_id);
        let _guard = lock.lock().map_err(|_| "Bot 会话锁已损坏".to_string())?;
        if delivery.stage == DeliveryStage::Unconfirmed && confirmed_unknown == Some(true) {
            match reconcile_delivery(&app, &before, message, delivery).map_err(crate::to_err)? {
                Some(DeliveryStage::Completed) => return store.read().map_err(crate::to_err),
                None => return Err("原会话正在运行，请等它结束后再核对。".into()),
                _ => {}
            }
        }
        let next = store
            .update_if(|workspace| {
                let (message, delivery) =
                    locate(workspace, &message_id, &turn_id).context("找不到该投递")?;
                ensure!(
                    matches!(
                        delivery.stage,
                        DeliveryStage::Failed | DeliveryStage::Stopped
                    ) || (delivery.stage == DeliveryStage::Unconfirmed && confirmed_unknown == Some(true)),
                    "该投递暂不能重试"
                );
                ensure!(!round_stopped(workspace, message), "本轮接力已停止");
                let group = workspace.group(&message.group_id)?;
                ensure!(
                    group
                        .members
                        .iter()
                        .any(|member| member.session_id == delivery.session_id),
                    "该 Bot 不在此群聊中"
                );
                let delivery = workspace
                    .group_messages
                    .iter_mut()
                    .find(|message| message.id == message_id)
                    .and_then(|message| {
                        message
                            .deliveries
                            .iter_mut()
                            .find(|delivery| delivery.turn_id == turn_id)
                    })
                    .context("找不到该投递")?;
                delivery.turn_id = Uuid::new_v4().to_string();
                delivery.stage = DeliveryStage::Queued;
                delivery.detail = None;
                delivery.relay_notice = None;
                delivery.stage_started_at = Some(crate::automation::now_millis());
                Ok(true)
            })
            .map_err(crate::to_err)?;
        drop(_guard);
        notify(&app, next.revision);
        pump(&app);
        Ok(next)
    })
    .await
}

#[tauri::command]
pub(crate) async fn bots_stop_group_delivery(
    app: AppHandle,
    message_id: String,
    turn_id: String,
) -> Result<BotWorkspace, String> {
    crate::blocking_command(move || -> Result<BotWorkspace, String> {
        let stop = || -> Result<BotWorkspace> {
            let store = app.state::<BotsStore>();
            if transition(
                &app,
                &message_id,
                &turn_id,
                &[DeliveryStage::Queued],
                DeliveryStage::Stopped,
                None,
            )? {
                return store.read();
            }
            let workspace = store.read()?;
            let (_, delivery) =
                locate(&workspace, &message_id, &turn_id).context("找不到该投递")?;
            if !matches!(
                delivery.stage,
                DeliveryStage::Starting | DeliveryStage::Running
            ) {
                return Ok(workspace);
            }
            let sessions = app.state::<SessionManager>();
            let lock = sessions.lifecycle_lock(&delivery.session_id);
            let _guard = lock
                .lock()
                .map_err(|_| anyhow::anyhow!("Bot 会话锁已损坏"))?;
            let cli = workspace.bot(&delivery.bot_id)?.runtime.manager(&app);
            let snapshot = cli
                .contains(&delivery.session_id)
                .then(|| cli.snapshot(&delivery.session_id))
                .transpose()?;
            if snapshot.as_ref().is_some_and(|snapshot| {
                snapshot.busy
                    && snapshot
                        .history
                        .iter()
                        .rev()
                        .find(|item| item.role == "user")
                        .is_some_and(|item| item.id == turn_id)
            }) {
                cli.cancel_turn(&delivery.session_id)?;
            } else if !snapshot.as_ref().is_some_and(|snapshot| {
                snapshot
                    .history
                    .iter()
                    .any(|item| item.id == turn_id && item.role == "user")
            }) {
                transition(
                    &app,
                    &message_id,
                    &turn_id,
                    &[DeliveryStage::Queued, DeliveryStage::Starting],
                    DeliveryStage::Stopped,
                    None,
                )?;
            }
            store.read()
        };
        stop().map_err(crate::to_err)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn workspace() -> BotWorkspace {
        serde_json::from_value(json!({"groups":[{
            "id":"group","name":"验收群","projectId":"project","members":[
                {"botId":"one","sessionId":"session-one"},
                {"botId":"two","sessionId":"session-two"},
                {"botId":"three","sessionId":"session-three"}
            ]
        }]}))
        .unwrap()
    }

    fn request(id: &str, targets: &[&str]) -> SendGroupMessage {
        SendGroupMessage {
            id: id.into(),
            group_id: "group".into(),
            message: "执行一次群聊验收".into(),
            bot_ids: targets.iter().map(|id| (*id).to_owned()).collect(),
            reply_to: None,
            attachments: Vec::new(),
        }
    }

    #[test]
    fn bot_group_relay_runs_only_the_addressed_claude_session_and_keeps_report_in_group() {
        use crate::native_acp_sessions::{NativeAcpSessions, NativeChatFlavor, NativeClaudeSessions, NativeCodexChatSessions};
        use std::{fs, path::Path, time::{Duration, Instant}};

        let directory = std::env::temp_dir().join(format!("crewvela-bot-relay-{}", Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let path = directory.display().to_string();
        fs::write(directory.join("projects.json"), json!({"version":1,"projects":[{
            "id":"project","name":"群聊接力验收","path":path,"badgeColor":"#000000","createdAt":0,"updatedAt":0
        }]}).to_string()).unwrap();
        let ids: Vec<_> = (0..3).map(|_| Uuid::new_v4().to_string()).collect();
        let app = tauri::test::mock_app();
        app.manage(BotsStore::new(directory.join("bots-workspace.json")));
        app.manage(SessionManager::open_at(directory.join("sessions.json"), directory.join("events")).unwrap());
        app.manage(crate::runtime_admission::RuntimeAdmission::default());
        let mut claude = NativeAcpSessions::open_at_flavor(directory.join("claude.json"), NativeChatFlavor::ClaudeChat).unwrap();
        claude.test_peer = Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/native-claude-acp.mjs"));
        app.manage(NativeClaudeSessions(claude.clone()));
        let codex = NativeAcpSessions::open_at_flavor(directory.join("codex.json"), NativeChatFlavor::CodexChat).unwrap();
        app.manage(NativeCodexChatSessions(codex.clone()));
        let store = app.state::<BotsStore>();
        let root_id = Uuid::new_v4().to_string();
        store.update(|workspace| {
            *workspace = serde_json::from_value(json!({
                "bots":[
                    {"id":"brief","name":"开发简报","instructions":"汇总风险","runtime":"claude_chat","projectId":"project","cwd":path},
                    {"id":"reviewer","name":"Claude Code","instructions":"核对风险","runtime":"claude_chat","projectId":"project","cwd":path},
                    {"id":"standby","name":"Codex CLI","instructions":"保持待命","runtime":"codex_chat","projectId":"project","cwd":path}
                ],
                "groups":[{"id":"group","name":"验收群","projectId":"project","members":[
                    {"botId":"brief","sessionId":ids[0]},
                    {"botId":"reviewer","sessionId":ids[1]},
                    {"botId":"standby","sessionId":ids[2]}
                ]}]
            }))?;
            let mut input = request(&root_id, &["brief"]);
            input.message = "CV_RELAY_FIXTURE_START".into();
            enqueue(workspace, input)?;
            Ok(())
        }).unwrap();

        let deadline = Instant::now() + Duration::from_secs(20);
        let settled = loop {
            pump(app.handle());
            let workspace = store.read().unwrap();
            if workspace.group_messages.len() == 2 && workspace.group_messages.iter().all(|message| {
                message.deliveries[0].stage == DeliveryStage::Completed
            }) {
                break workspace;
            }
            assert!(Instant::now() < deadline, "{}", serde_json::to_string(&workspace.group_messages).unwrap());
            std::thread::sleep(Duration::from_millis(30));
        };
        assert_eq!(settled.group_messages[0].deliveries[0].bot_id, "brief");
        let relay = &settled.group_messages[1];
        assert_eq!(relay.relay.as_ref().unwrap().sender_bot_id, "brief");
        assert_eq!(relay.deliveries[0].bot_id, "reviewer");
        assert_eq!(relay.group_id, "group");
        let report = claude.snapshot(&ids[1]).unwrap();
        assert!(report.history.iter().any(|message| message.role == "assistant" && message.text == "已核对，@Codex CLI 仅作说明。"));
        assert_eq!(claude.snapshot(&ids[0]).unwrap().history.iter().filter(|item| item.role == "user").count(), 1);
        assert!(!codex.contains(&ids[2]));
        assert!(app.state::<SessionManager>().get(&ids[2]).is_none());
        let unknown = store.update_if(|workspace| {
            workspace.group_messages[1].deliveries[0].stage = DeliveryStage::Unconfirmed;
            Ok(true)
        }).unwrap();
        let message = &unknown.group_messages[1];
        assert_eq!(
            reconcile_delivery(app.handle(), &unknown, message, &message.deliveries[0]).unwrap(),
            Some(DeliveryStage::Completed)
        );
        assert_eq!(store.read().unwrap().group_messages[1].deliveries[0].stage, DeliveryStage::Completed);
        for id in &ids[..2] {
            claude.stop(id, &app.state::<SessionManager>(), app.handle()).unwrap();
        }
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn bot_group_stop_round_cancels_only_its_queued_deliveries_and_blocks_followups_after_reload() {
        let app = tauri::test::mock_app();
        let directory = std::env::temp_dir().join(format!("crewvela-relay-stop-{}", Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        app.manage(BotsStore::new(directory.join("bots.json")));
        let store = app.state::<BotsStore>();
        let root = Uuid::new_v4().to_string();
        let child = Uuid::new_v4().to_string();
        let other_root = Uuid::new_v4().to_string();
        store.update(|state| {
            *state = workspace();
            enqueue(state, request(&root, &["one", "two", "three"]))?;
            enqueue(state, request(&child, &["two"]))?;
            enqueue(state, request(&other_root, &["one"]))?;
            state.group_messages[0].deliveries[0].stage = DeliveryStage::Running;
            state.group_messages[0].deliveries[2].stage = DeliveryStage::Starting;
            state.group_messages[1].relay = Some(serde_json::from_value(json!({
                "senderBotId":"one","rootMessageId":root,"sourceMessageId":root,"depth":1,"purpose":"question"
            }))?);
            assert!(stop_round(state, &root)?);
            assert!(!stop_round(state, &root)?);
            Ok(())
        }).unwrap();
        let reopened = store.read().unwrap();
        assert!(reopened.group_messages[0].relay_stopped);
        let stages = |index: usize| reopened.group_messages[index].deliveries.iter().map(|item| item.stage).collect::<Vec<_>>();
        assert_eq!(stages(0), [DeliveryStage::Running, DeliveryStage::Stopped, DeliveryStage::Starting]);
        assert_eq!(stages(1), [DeliveryStage::Stopped]);
        assert_eq!(stages(2), [DeliveryStage::Queued]);

        let in_start = &reopened.group_messages[0].deliveries[2].turn_id;
        assert!(transition(app.handle(), &root, in_start, &[DeliveryStage::Starting], DeliveryStage::Queued, None).unwrap());
        let mut stopped = store.read().unwrap();
        assert_eq!(stopped.group_messages[0].deliveries[2].stage, DeliveryStage::Stopped);
        let turn = stopped.group_messages[0].deliveries[0].turn_id.clone();
        let action = json!({"turnId":turn,"targetBotId":"two","message":"核对一下","purpose":"question"});
        assert!(!super::super::group_relay::enqueue(
            &mut stopped, "group", "session-one", &turn,
            &format!("<crewvela-bot-action>{action}</crewvela-bot-action>")
        ));
        assert_eq!(stopped.group_messages.len(), 3);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn bot_group_message_accepts_multiple_members_and_replays_same_submission() {
        let mut workspace = workspace();
        let id = Uuid::new_v4().to_string();
        assert!(enqueue(
            &mut workspace,
            request(&id, &["two", "one", "three", "two"])
        )
        .unwrap());
        let message = &workspace.group_messages[0];
        let turns = message
            .deliveries
            .iter()
            .map(|delivery| delivery.turn_id.clone())
            .collect::<Vec<_>>();
        assert_eq!(
            message
                .deliveries
                .iter()
                .map(|delivery| delivery.session_id.as_str())
                .collect::<Vec<_>>(),
            ["session-two", "session-one", "session-three"]
        );
        assert!(message
            .deliveries
            .iter()
            .all(|delivery| delivery.stage == DeliveryStage::Queued));
        let mut restored: BotWorkspace =
            serde_json::from_slice(&serde_json::to_vec(&workspace).unwrap()).unwrap();
        assert!(!enqueue(&mut restored, request(&id, &["two", "one", "three"])).unwrap());
        assert_eq!(restored.group_messages.len(), 1);
        assert_eq!(
            restored.group_messages[0]
                .deliveries
                .iter()
                .map(|delivery| &delivery.turn_id)
                .collect::<Vec<_>>(),
            turns.iter().collect::<Vec<_>>()
        );
        assert!(enqueue(&mut restored, request(&id, &["one"])).is_err());
        assert!(enqueue(
            &mut restored,
            request(&Uuid::new_v4().to_string(), &["outside"])
        )
        .is_err());
        assert_eq!(restored.group_messages.len(), 1);
    }

    #[test]
    fn bot_group_receipts_persist_independent_outcomes_and_fence_cancelled_submissions() {
        let directory =
            std::env::temp_dir().join(format!("crewvela-bot-delivery-{}", Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join("bots.json");
        let app = tauri::test::mock_app();
        app.manage(BotsStore::new(path.clone()));
        let store = app.state::<BotsStore>();
        let id = Uuid::new_v4().to_string();
        let saved = store
            .update(|state| {
                *state = workspace();
                enqueue(state, request(&id, &["one", "two", "three"]))?;
                Ok(())
            })
            .unwrap();
        let [one, two, three] = saved.group_messages[0].deliveries.as_slice() else {
            panic!("expected three recipients")
        };
        assert!(transition(
            app.handle(),
            &id,
            &one.turn_id,
            &[DeliveryStage::Queued],
            DeliveryStage::Starting,
            None
        )
        .unwrap());
        assert!(transition(
            app.handle(),
            &id,
            &two.turn_id,
            &[DeliveryStage::Queued],
            DeliveryStage::Starting,
            None
        )
        .unwrap());
        assert!(may_submit(&store, &id, &one.turn_id).unwrap());
        assert!(transition(
            app.handle(),
            &id,
            &two.turn_id,
            &[DeliveryStage::Starting],
            DeliveryStage::Stopped,
            None
        )
        .unwrap());
        assert!(!may_submit(&store, &id, &two.turn_id).unwrap());
        finish(
            app.handle(),
            &id,
            &one.turn_id,
            SessionStatus::Completed,
            None,
        );
        finish(
            app.handle(),
            &id,
            &two.turn_id,
            SessionStatus::Completed,
            None,
        );
        let reopened = BotsStore::new(path.clone()).read().unwrap();
        assert_eq!(
            locate(&reopened, &id, &one.turn_id).unwrap().1.stage,
            DeliveryStage::Completed
        );
        assert_eq!(
            locate(&reopened, &id, &two.turn_id).unwrap().1.stage,
            DeliveryStage::Stopped
        );
        assert_eq!(
            locate(&reopened, &id, &three.turn_id).unwrap().1.stage,
            DeliveryStage::Queued
        );
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }
}
