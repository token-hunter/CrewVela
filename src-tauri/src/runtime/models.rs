//! Model and reasoning choices advertised by a local CLI.
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::AgentRuntimeKind;
use crate::acp::ManagedAcpKind;
use crate::codex_storage::CodexStorage;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Selection {
    pub model: Option<String>,
    pub reasoning: Option<String>,
}

impl Selection {
    pub(crate) fn is_custom(&self) -> bool { self.model.is_some() || self.reasoning.is_some() }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeModelOptions {
    supported: bool,
    observed: bool,
    selection: Selection,
    model: Vec<Choice>,
    reasoning: Vec<Choice>,
}

#[derive(Deserialize, Serialize)]
struct Choice {
    value: String,
    label: String,
}

fn acp_kind(runtime: AgentRuntimeKind) -> Option<ManagedAcpKind> {
    match runtime {
        AgentRuntimeKind::ClaudeCode => Some(ManagedAcpKind::ClaudeCode),
        AgentRuntimeKind::Codex => Some(ManagedAcpKind::Codex),
        AgentRuntimeKind::KimiCode => Some(ManagedAcpKind::Kimi),
        AgentRuntimeKind::MCodeCli => Some(ManagedAcpKind::MCode),
        AgentRuntimeKind::OpenCode => Some(ManagedAcpKind::OpenCode),
        AgentRuntimeKind::Antigravity => Some(ManagedAcpKind::Antigravity),
        _ => None,
    }
}

pub(crate) fn option(catalog: &[Value], model: bool) -> Option<&Value> {
    catalog.iter().find(|item| {
        let id = item["id"].as_str().unwrap_or_default();
        let category = item["category"].as_str().unwrap_or_default();
        let keys: &[_] = if model { &["model"] } else { &["effort", "reasoning", "thinking", "thought_level", "reasoning_effort"] };
        !id.is_empty() && (keys.contains(&id) || keys.contains(&category)) && item["type"] == "select"
    })
}

fn choices(root: Option<&Value>) -> Vec<Choice> {
    fn visit(nodes: &Value, output: &mut Vec<Choice>) {
        let Some(nodes) = nodes.as_array() else { return };
        for node in nodes {
            if node["disabled"].as_bool().unwrap_or(false) { continue; }
            if let Some(value) = node["value"].as_str().filter(|value| !value.is_empty()) {
                if !output.iter().any(|choice| choice.value == value) {
                    output.push(Choice {value:value.into(), label:node["name"].as_str().unwrap_or(value).into()});
                }
            }
            visit(&node["options"], output);
        }
    }
    let mut output = Vec::new();
    if let Some(root) = root { visit(&root["options"], &mut output); }
    output
}

fn response(runtime: AgentRuntimeKind, saved: Option<(Vec<Value>, Selection)>) -> RuntimeModelOptions {
    let observed = saved.is_some();
    let (catalog, selection) = saved.unwrap_or_default();
    RuntimeModelOptions { supported: supports_options(runtime), observed, selection, model:choices(option(&catalog,true)), reasoning:choices(option(&catalog,false)) }
}

fn supports_options(runtime: AgentRuntimeKind) -> bool {
    runtime == AgentRuntimeKind::Pi || acp_kind(runtime).is_some()
}

pub(crate) fn validate_selection(catalog: &[Value], selection: &Selection) -> Result<()> {
    for (value, model) in [(&selection.model, true), (&selection.reasoning, false)] {
        if let Some(value) = value {
            ensure!(choices(option(catalog, model)).iter().any(|choice| choice.value == *value), "此选项已不可用，请重新选择");
        }
    }
    Ok(())
}

pub(crate) fn validate_chat_acp_selection(selection: &Selection) -> Result<()> {
    for value in [&selection.model, &selection.reasoning].into_iter().flatten() {
        ensure!(!value.trim().is_empty() && value.len() <= 512 && !value.chars().any(char::is_control), "聊天模型或推理级别选项无效");
    }
    Ok(())
}

pub(crate) fn chat_acp_options(runtime: AgentRuntimeKind, model: Option<String>) -> Result<RuntimeModelOptions> {
    ensure!(matches!(runtime, AgentRuntimeKind::KimiCode | AgentRuntimeKind::MCodeCli), "此 Agent 不使用聊天 ACP 模型目录");
    let selection = Selection { model, reasoning: None };
    validate_chat_acp_selection(&selection)?;
    let catalog = discover_model_options_with_storage(runtime, selection.model.as_deref(), CodexStorage::Personal)?;
    Ok(response(runtime, Some((catalog, selection))))
}

pub(crate) fn deepseek_model_values(catalog: &[Value]) -> Vec<String> {
    choices(option(catalog, true)).into_iter().map(|choice| choice.value).collect()
}

pub(crate) fn deepseek_flash_replacement(model: &str, offered: &[String]) -> Option<String> {
    let [provider, id] = serde_json::from_str::<[String; 2]>(model).ok()?;
    if !matches!(provider.as_str(), "deepseek-official" | "deepseek-account")
        || !matches!(id.as_str(), "deepseek-v4-flash" | "deepseek-v4-flash-vision-exp")
    {
        return None;
    }
    let canonical = serde_json::to_string(&[provider.as_str(), "deepseek-flash"]).ok()?;
    offered.contains(&canonical).then_some(canonical)
}

pub(crate) fn deepseek_options(catalog: &[Value], selected_model: Option<String>) -> Result<RuntimeModelOptions> {
    let mut model = choices(option(catalog, true));
    ensure!(!model.is_empty(), "DeepSeek Harness 未公布可用模型");
    let offered: Vec<_> = model.iter().map(|choice| choice.value.clone()).collect();
    model.retain(|choice| deepseek_flash_replacement(&choice.value, &offered).is_none());
    let mut label_counts = std::collections::HashMap::new();
    for choice in &model {
        *label_counts.entry(choice.label.clone()).or_insert(0) += 1;
    }
    for choice in &mut model {
        if label_counts.get(&choice.label).copied().unwrap_or(0) > 1 {
            if let Ok([provider, _]) = serde_json::from_str::<[String; 2]>(&choice.value) {
                let provider = match provider.as_str() {
                    "deepseek-official" => "DeepSeek API",
                    "deepseek-account" => "DeepSeek Account",
                    other => other,
                };
                choice.label.push_str(&format!(" · {provider}"));
            }
        }
    }
    let reasoning = if selected_model.is_some() { choices(option(catalog, false)) } else { Vec::new() };
    Ok(RuntimeModelOptions {
        supported: true,
        observed: true,
        selection: Selection { model: selected_model, reasoning: None },
        model,
        reasoning,
    })
}

pub(crate) fn cli_options(runtime: AgentRuntimeKind, selection: &Selection) -> Result<RuntimeModelOptions> {
    crate::runtime_launch::validate_models(runtime.as_str(), selection)?;
    let _lease = crate::runtime_preferences::acquire(runtime)?;
    let model = if crate::runtime_launch::supports_reasoning(runtime.as_str()) {
        selection.model.as_deref()
    } else {
        None
    };
    let catalog = if runtime == AgentRuntimeKind::Codex {
        crate::roundtable_runtime::codex_catalog(model).or_else(|err| {
            if err.is::<crate::title_summary::CliStopPending>() { return Err(err); }
            discover_model_options_with_storage(runtime, model, CodexStorage::Personal)
        })?
    } else {
        discover_model_options_with_storage(runtime, model, CodexStorage::Personal)?
    };
    let antigravity_orchestrator = runtime == AgentRuntimeKind::Antigravity
        && model.or_else(|| option(&catalog, true)?.get("currentValue")?.as_str())
            .is_some_and(|value| value.contains("orchestrator"));
    ensure!(!antigravity_orchestrator || selection.reasoning.is_none(),
        "Antigravity 编排模型不支持单独指定推理级别");
    validate_selection(&catalog, selection)?;
    let mut options = response(runtime, Some((catalog, Selection::default())));
    options.model.retain(|choice| crate::runtime_launch::valid_model_id(&choice.value));
    options.reasoning.retain(|choice| crate::runtime_launch::valid_reasoning(runtime.as_str(), &choice.value));
    if antigravity_orchestrator { options.reasoning.clear(); }
    Ok(options)
}

fn discover_model_options_with_storage(runtime: AgentRuntimeKind, saved_model: Option<&str>, codex_storage: CodexStorage) -> Result<Vec<Value>> {
    // Do not load project-local hooks, extensions or scripts for a menu read.
    let directory = std::env::temp_dir().join(format!("crewvela-model-catalog-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&directory).context("无法创建模型目录读取所需的临时目录")?;
    let cwd = directory.to_string_lossy();
    let result = if runtime == AgentRuntimeKind::Pi {
        crate::pi_model_catalog::conversation_config_options(&cwd, saved_model, None)
    } else {
        acp_kind(runtime).context("此 Runtime 未提供模型选项")
            .and_then(|kind| crate::acp::conversation_model_catalog(kind, &cwd, saved_model, codex_storage))
    };
    // The scratch directory does not own provider home data.
    let _ = std::fs::remove_dir(directory);
    result
}

pub(crate) fn apply_acp(connection: &mut crate::acp::AcpConnection, selection: &Selection) -> Result<()> {
    for (value, model) in [(&selection.model, true), (&selection.reasoning, false)] {
        let Some(value) = value else { continue };
        let item = option(connection.config_options(), model).context("当前会话没有公布所选配置")?;
        if item["currentValue"] == *value { continue; }
        ensure!(choices(Some(item)).iter().any(|choice| choice.value == *value), "此选项已不可用，请重新选择");
        let id = item["id"].as_str().context("配置选项缺少身份")?.to_owned();
        let options = connection.set_config_option(&id, value)?;
        ensure!(options.iter().any(|item| item["id"] == id && item["currentValue"] == *value),
            "Agent 未确认{}已切换，请在成员菜单重新选择", if model {"模型"} else {"推理级别"});
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acp::AcpConnection;
    use std::{path::Path, process::Command};

    #[test]
    #[ignore = "Requires locally installed runtimes and their adapters. Reads catalogs only, sends no prompt."]
    fn installed_cli_model_catalogs_before_launch() {
        let mut failures = Vec::new();
        for runtime in [AgentRuntimeKind::ClaudeCode, AgentRuntimeKind::Codex, AgentRuntimeKind::Pi,
            AgentRuntimeKind::Antigravity, AgentRuntimeKind::KimiCode, AgentRuntimeKind::OpenCode] {
            let result = (|| -> Result<()> {
                let options = cli_options(runtime, &Selection::default())?;
                eprintln!("{}: {} models, {} reasoning levels", runtime.as_str(), options.model.len(), options.reasoning.len());
                let candidate = options.model.iter().find(|choice| choice.value != "default"
                    && !choice.value.contains("orchestrator")).context("目录未返回可选模型")?;
                let selected = cli_options(runtime, &Selection { model: Some(candidate.value.clone()), reasoning: None })?;
                if crate::runtime_launch::supports_reasoning(runtime.as_str()) {
                    let mut reasoning_available = !selected.reasoning.is_empty();
                    for candidate in options.model.iter().filter(|choice| choice.value.contains("gemini")).take(3) {
                        if reasoning_available { break; }
                        let selected = cli_options(runtime, &Selection { model: Some(candidate.value.clone()), reasoning: None })?;
                        reasoning_available = !selected.reasoning.is_empty();
                    }
                    ensure!(reasoning_available, "未从测试模型获取推理级别");
                } else {
                    ensure!(selected.reasoning.is_empty(), "只支持模型选择的 CLI 返回了推理级别");
                }
                if runtime == AgentRuntimeKind::Antigravity {
                    if let Some(model) = options.model.iter().find(|choice| choice.value.contains("orchestrator")) {
                        let selected = cli_options(runtime, &Selection { model: Some(model.value.clone()), reasoning: None })?;
                        ensure!(selected.reasoning.is_empty(), "编排模型仍返回推理级别");
                        eprintln!("antigravity: confirmed Orchestrator has no separate reasoning selector");
                    }
                }
                Ok(())
            })();
            if let Err(error) = result { failures.push(format!("{}: {error}", runtime.as_str())); }
        }
        assert!(failures.is_empty(), "{failures:?}");
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Starts installed CLI terminals in fresh temporary directories without sending prompts or accepting trust."]
    fn installed_cli_launch_accepts_model_arguments() {
        use crate::{pty::PtyManager, sessions::{NewRuntimeSession, SessionManager}};
        use std::num::NonZeroU16;
        use std::time::{Duration, Instant};

        let only_runtime = std::env::var("CREWVELA_STARTUP_TEST_RUNTIME").ok();
        let mut tested = 0;
        let mut failed = Vec::new();
        for (runtime, mode, terminal_marker) in [
            (AgentRuntimeKind::ClaudeCode, "plan", "Claude Code"),
            (AgentRuntimeKind::Codex, "read_only", "OpenAI Codex"),
            (AgentRuntimeKind::Pi, "read_tools", "pi v"),
            (AgentRuntimeKind::Antigravity, "cli_default", "Antigravity"),
            (AgentRuntimeKind::KimiCode, "plan", "Kimi"),
            (AgentRuntimeKind::OpenCode, "build", "OpenCode"),
        ] {
            if only_runtime.as_deref().is_some_and(|kind| kind != runtime.as_str()) { continue; }
            tested += 1;
            let options = cli_options(runtime, &Selection::default()).unwrap();
            let model = options.model.iter().find(|choice| choice.value != "default" && !choice.value.contains("orchestrator")).unwrap();
            let options = cli_options(runtime, &Selection { model: Some(model.value.clone()), reasoning: None }).unwrap();
            let reasoning = options.reasoning.iter().find(|choice| choice.value == "high").or(options.reasoning.first());
            let selection = Selection { model: Some(model.value.clone()), reasoning: reasoning.map(|choice| choice.value.clone()) };
            cli_options(runtime, &selection).unwrap();

            let root = std::env::temp_dir().join(format!("crewvela-launch-models-{}", uuid::Uuid::new_v4()));
            let sessions = SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
            let record = sessions.create_runtime_with_launch_mode(NewRuntimeSession {
                runtime_kind: runtime.as_str().into(), cwd: root.display().to_string(), project_id: None,
            }, mode).unwrap();
            let ptys = PtyManager::new();
            let started = crate::open_runtime_session_checked(&record, &ptys, &sessions, false, Some(&selection)).unwrap();
            let id = started.pty_id.unwrap();
            let deadline = Instant::now() + Duration::from_secs(15);
            let mut reached_terminal = false;
            let mut model_visible = false;
            let mut reasoning_visible = None;
            let new_screen = || vt100::Parser::new(NonZeroU16::new(24).unwrap(), NonZeroU16::new(80).unwrap(), 0);
            let mut screen = new_screen();
            while ptys.is_running(id) && Instant::now() < deadline {
                let chunks = ptys.poll_all();
                crate::mark_interactive_runtime_prompts(&chunks, &sessions);
                let bytes = ptys.transcript_tail(id, 64 * 1024).unwrap();
                screen = new_screen();
                screen.process(&bytes);
                let output = crate::runtime::strip_terminal_control_sequences(&String::from_utf8_lossy(&bytes));
                let visible = screen.screen().contents();
                model_visible = [&output, &visible].iter().any(|text| text.contains(&model.value) || text.contains(&model.label));
                reasoning_visible = reasoning.map(|choice| model_visible && visible.split_whitespace().any(|word| word.eq_ignore_ascii_case(&choice.value)));
                let waiting_for_trust = output.contains("Do you trust") || output.contains("trust this");
                reached_terminal |= model_visible || waiting_for_trust || output.contains(terminal_marker)
                    || sessions.is_ready_for_prompt(&record.id);
                if (model_visible && reasoning_visible != Some(false)) || waiting_for_trust { break; }
                std::thread::sleep(Duration::from_millis(150));
            }
            let running = ptys.is_running(id);
            ptys.kill_all().unwrap();
            drop(ptys);
            drop(sessions);
            let temp = std::env::temp_dir().canonicalize().unwrap();
            if root.canonicalize().is_ok_and(|path| path.parent() == Some(temp.as_path())) {
                let _ = std::fs::remove_dir_all(root);
            }
            eprintln!("{}: interactive terminal={}, selected model visible={}, reasoning visible={:?}",
                runtime.as_str(), reached_terminal && running, model_visible, reasoning_visible);
            if !reached_terminal || !running { failed.push((runtime.as_str(), running, reached_terminal, screen.screen().contents().len())); }
        }
        assert!(tested > 0, "Unknown CREWVELA_STARTUP_TEST_RUNTIME");
        assert!(failed.is_empty(), "Failed to reach interactive terminal: {failed:?}");
    }

    #[test]
    fn cli_model_catalog_requires_confirmation_from_adapter() {
        let cwd = env!("CARGO_MANIFEST_DIR");
        let mut command = Command::new(which::which("node").unwrap());
        command.arg(Path::new(cwd).join("../tests/fixtures/native-harness-acp.mjs"))
            .args(["--provider-effort", "--catalog-only"])
            .env("DSH_PERMISSION_MODE", "read-only");
        let mut connection = AcpConnection::start_catalog(ManagedAcpKind::Kimi, cwd, command).unwrap();
        apply_acp(&mut connection, &Selection {model:Some("model-b".into()), reasoning:Some("high".into())}).unwrap();
        assert_eq!(option(connection.config_options(), true).unwrap()["currentValue"], "model-b");
        assert_eq!(option(connection.config_options(), false).unwrap()["currentValue"], "high");
        assert!(apply_acp(&mut connection, &Selection {model:None, reasoning:Some("max".into())})
            .unwrap_err().to_string().contains("未确认"));
        connection.stop().unwrap();
    }

}
