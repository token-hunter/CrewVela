use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use tauri::{AppHandle, Manager, State};

use super::{active_project, send, BotMessage, BotsStore, BotWorkspace, ScheduledSource};
use crate::automation::{self, Automation, AutomationAction, AutomationManager, AutomationTarget, AutomationTrigger, BotGithubEvent, NewAutomation, OverlapPolicy};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlanInput {
    id: Option<String>,
    name: String,
    bot_id: String,
    group_id: Option<String>,
    body: String,
    weekdays: Vec<u32>,
    hour: u32,
    minute: u32,
    offset_minutes: Option<i32>,
    github: Option<GithubPlanInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GithubPlanInput {
    repository: String,
    branch: String,
    event: BotGithubEvent,
}

pub(super) fn target_session<'a>(workspace: &'a BotWorkspace, bot_id: &str, group_id: Option<&str>) -> Result<&'a str> {
    let bot = workspace.bot(bot_id)?;
    active_project(&bot.project_id)?;
    match group_id {
        None => Ok(&bot.id),
        Some(id) => {
            let group = workspace.group(id)?;
            ensure!(group.project_id == bot.project_id, "Bot 与群聊不属于同一项目");
            group.members.iter().find(|member| member.bot_id == bot.id)
                .map(|member| member.session_id.as_str()).context("计划指定的 Bot 已不在该群聊")
        }
    }
}

fn bot_plan(state: &AutomationManager, id: &str) -> Result<Automation> {
    state.list().into_iter().find(|plan| plan.id == id && matches!(plan.action, AutomationAction::BotConversation { .. }))
        .context("Bot 运行计划不存在")
}

#[tauri::command(async)]
pub(crate) fn bots_plans(state: State<'_, AutomationManager>) -> Vec<Automation> {
    state.list().into_iter().filter(|plan| matches!(plan.action, AutomationAction::BotConversation { .. })).collect()
}

#[tauri::command(async)]
pub(crate) fn bots_save_plan(input: PlanInput, store: State<'_, BotsStore>, state: State<'_, AutomationManager>) -> Result<Automation, String> {
    (|| {
        let workspace = store.read()?;
        target_session(&workspace, &input.bot_id, input.group_id.as_deref())?;
        ensure!(matches!(input.offset_minutes, None | Some(0 | 480)), "请选择本机时区、北京时间或 UTC");
        let draft = NewAutomation {
            name: super::conversation_name(&input.name, "计划名称")?,
            action: AutomationAction::BotConversation { bot_id: input.bot_id, group_id: input.group_id, body: input.body },
            trigger: match input.github {
                Some(github) => AutomationTrigger::BotGithub {
                    repository: github.repository.trim().to_ascii_lowercase(),
                    branch: github.branch.trim().into(),
                    event: github.event,
                },
                None => AutomationTrigger::BotCalendar {
                    weekdays: input.weekdays, hour: input.hour, minute: input.minute, offset_minutes: input.offset_minutes,
                },
            },
            max_runs: None,
            max_consecutive_failures: None,
            overlap_policy: OverlapPolicy::Skip,
        };
        let now = automation::now_millis();
        if let Some(id) = input.id {
            let original = bot_plan(&state, &id)?;
            if let (AutomationAction::BotConversation { bot_id, group_id, .. }, AutomationAction::BotConversation { bot_id: next_bot, group_id: next_group, .. }) = (&original.action, &draft.action) {
                ensure!(group_id == next_group && (group_id.is_some() || bot_id == next_bot), "计划必须保留在原会话");
            }
            state.update(&id, draft, now)
        } else {
            state.create(draft, now)
        }
    })().map_err(crate::to_err)
}

pub(crate) fn dispatch(
    app: &AppHandle, manager: &AutomationManager, id: &str, run_id: &str,
    bot_id: &str, group_id: Option<&str>, body: &str,
) -> Result<()> {
    let result = (|| {
        let plan = bot_plan(manager, id)?;
        let origin = plan.recent_runs.iter().find(|run| run.id == run_id)
            .context("未找到本轮 Bot 计划")?.origin.clone();
        let workspace = app.state::<BotsStore>().read()?;
        let session_id = target_session(&workspace, bot_id, group_id)?;
        manager.register_target(run_id, AutomationTarget {
            session_id: session_id.into(), message_id: run_id.into(), project_id: None,
            task_id: None, run_id: None, stage: "queued".into(), detail: "等待 Bot 接手".into(),
        })?;
        send(app, BotMessage {
            bot_id: bot_id.into(), group_id: group_id.map(str::to_owned), message: body.into(), reply_to: None, attachments: Vec::new(),
        }, Some(ScheduledSource { plan_id: id.into(), name: plan.name, turn_id: run_id.into(), origin }))?;
        Ok::<_, anyhow::Error>(())
    })();
    let detail = result.as_ref().map(|_| "计划已派发到原会话".into()).unwrap_or_else(|error| format!("{error:#}"));
    manager.finish_dispatch(id, run_id, result.is_ok(), detail, automation::now_millis())
}
