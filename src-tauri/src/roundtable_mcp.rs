//! Explicit roundtable assignments. The legacy MCP registry is used by independent
//! CLIs and browser control and has its own storage and lifecycle.
use crate::mcp::{self, McpServerConfig, McpTransport};
use anyhow::{anyhow, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::{Path, PathBuf}, sync::{LazyLock, Mutex}};
use uuid::Uuid;

mod import;
pub(crate) use import::{discover, import_selected, Discovery};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Agent { ClaudeCode, Codex, OpenCode, Pi, Antigravity, KimiCode, #[serde(rename = "mcode_cli")] MCodeCli, #[serde(rename = "deepseek_harness")] DeepSeekHarness }

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Draft {
    name: String,
    key: String,
    transport: McpTransport,
    command: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    url: Option<String>,
    bearer_token_env: Option<String>,
    #[serde(default)]
    env_refs: BTreeMap<String, String>,
    enabled: bool,
    agents: Vec<Agent>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: Uuid,
    revision: Uuid,
    config: Draft,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum State { Loaded, Connected, Configured, NoTools, NeedsAuth, Unavailable, Conflict, Pending, Failed }

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Observation {
    state: State,
    tools: Option<usize>,
}

impl Observation {
    pub(crate) fn new(state: State) -> Self { Self { state, tools: None } }
    pub(crate) fn catalog(tools: usize) -> Self {
        Self { state: if tools == 0 { State::NoTools } else { State::Loaded }, tools: Some(tools) }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Row {
    #[serde(flatten)]
    entry: Entry,
    statuses: BTreeMap<Agent, Observation>,
}

#[derive(Default)]
struct Cache {
    statuses: BTreeMap<(Uuid, Uuid, Agent), Observation>,
}
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Mutex::default);

fn registry_path() -> Result<PathBuf> {
    Ok(crate::providers::config_dir()?.join("roundtable-mcp.json"))
}

fn read(path: &Path) -> Result<Vec<Entry>> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).context("读取聊天 MCP 配置失败"),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.into()),
    }
}

fn valid_env(name: &str) -> bool {
    let mut bytes = name.bytes();
    name.len() <= 128 && bytes.next().is_some_and(|byte| byte == b'_' || byte.is_ascii_alphabetic())
        && bytes.all(|byte| byte == b'_' || byte.is_ascii_alphanumeric())
}

impl Draft {
    fn validate(&mut self) -> Result<()> {
        self.name = self.name.trim().into();
        self.key = self.key.trim().into();
        ensure!(!self.name.is_empty() && self.name.chars().count() <= 80 && !self.name.chars().any(char::is_control), "请输入有效的服务名称");
        ensure!(!self.key.is_empty() && self.key.len() <= 64
            && self.key.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte)), "服务标识只能使用英文字母、数字、下划线和连字符");
        self.agents.sort_unstable();
        self.agents.dedup();
        ensure!(!self.agents.contains(&Agent::DeepSeekHarness) || self.key.len() <= 32,
            "分配给 DeepSeek Harness 的服务标识最多 32 个字符");
        match self.transport {
            McpTransport::Stdio => {
                let command = self.command.as_deref().unwrap_or_default().trim();
                ensure!(!command.is_empty() && command.len() <= 4096 && !command.chars().any(char::is_control), "请输入有效的启动命令");
                self.command = Some(command.into());
                ensure!(self.args.len() <= 128 && self.args.iter().all(|arg| arg.len() <= 8192 && !arg.contains('\0')), "MCP 启动参数超出限制");
                ensure!(self.env_refs.len() <= 64 && self.env_refs.iter().all(|(key, value)| valid_env(key) && valid_env(value)), "环境变量引用无效");
                self.url = None;
                self.bearer_token_env = None;
            }
            McpTransport::Http => {
                let url = reqwest::Url::parse(self.url.as_deref().unwrap_or_default().trim()).context("请输入有效的 MCP 服务地址")?;
                ensure!(matches!(url.scheme(), "http" | "https") && url.host().is_some()
                    && url.username().is_empty() && url.password().is_none() && url.fragment().is_none(), "请输入无内嵌凭据的 HTTP 或 HTTPS 地址");
                self.url = Some(url.into());
                self.bearer_token_env = self.bearer_token_env.take().map(|name| name.trim().to_owned()).filter(|name| !name.is_empty());
                ensure!(self.bearer_token_env.as_deref().is_none_or(valid_env), "令牌环境变量名称无效");
                self.command = None;
                self.args.clear();
                self.env_refs.clear();
            }
            McpTransport::Sse => anyhow::bail!("请选择 stdio 或 Streamable HTTP"),
        }
        Ok(())
    }
}

pub(crate) fn list() -> Result<Vec<Row>> { list_at(&registry_path()?) }

fn list_at(path: &Path) -> Result<Vec<Row>> {
    let cache = CACHE.lock().map_err(|_| anyhow!("聊天 MCP 状态暂不可用"))?;
    Ok(read(path)?.into_iter().map(|entry| {
        let statuses = entry.config.agents.iter().filter_map(|&agent| {
            cache.statuses.get(&(entry.id, entry.revision, agent)).copied().map(|status| (agent, status))
        }).collect();
        Row { entry, statuses }
    }).collect())
}

pub(crate) fn save(id: Option<Uuid>, revision: Option<Uuid>, config: Draft) -> Result<()> {
    save_at(&registry_path()?, id, revision, config)
}

fn save_at(path: &Path, id: Option<Uuid>, revision: Option<Uuid>, mut config: Draft) -> Result<()> {
    config.validate()?;
    let mut cache = CACHE.lock().map_err(|_| anyhow!("聊天 MCP 状态暂不可用"))?;
    let mut entries = read(path)?;
    ensure!(!entries.iter().any(|entry| Some(entry.id) != id && entry.config.key.eq_ignore_ascii_case(&config.key)), "已存在同名 MCP 服务标识");
    let current = if let Some(id) = id {
        let existing = entries.iter_mut().find(|entry| entry.id == id && Some(entry.revision) == revision)
            .context("服务配置已更新，请重新打开后再保存")?;
        *existing = Entry { id, revision: Uuid::new_v4(), config };
        id
    } else {
        ensure!(revision.is_none() && entries.len() < 64, "无法添加更多 MCP 服务");
        let id = Uuid::new_v4();
        entries.push(Entry { id, revision: Uuid::new_v4(), config });
        id
    };
    write(path, &entries)?;
    cache.statuses.retain(|(id, _, _), _| *id != current);
    Ok(())
}

pub(crate) fn delete(id: Uuid, revision: Uuid) -> Result<()> {
    let path = registry_path()?;
    let mut cache = CACHE.lock().map_err(|_| anyhow!("聊天 MCP 状态暂不可用"))?;
    let mut entries = read(&path)?;
    let index = entries.iter().position(|entry| entry.id == id && entry.revision == revision)
        .context("服务配置已更新，请重新打开后再删除")?;
    entries.remove(index);
    write(&path, &entries)?;
    cache.statuses.retain(|(key, _, _), _| *key != id);
    Ok(())
}

fn write(path: &Path, entries: &[Entry]) -> Result<()> {
    if let Some(parent) = path.parent() { std::fs::create_dir_all(parent)?; }
    crate::providers::write_atomic(path, &serde_json::to_vec_pretty(entries)?)
}

fn credential(name: &str) -> std::result::Result<String, State> {
    std::env::var(name).ok().filter(|value| !value.is_empty()).ok_or(State::NeedsAuth)
}

impl Entry {
    fn resolve(&self) -> std::result::Result<McpServerConfig, State> {
        let config = &self.config;
        let mut headers = BTreeMap::new();
        if let Some(name) = &config.bearer_token_env {
            let value = format!("Bearer {}", credential(name)?);
            if reqwest::header::HeaderValue::from_str(&value).is_err() { return Err(State::NeedsAuth); }
            headers.insert("Authorization".into(), value);
        }
        let env = config.env_refs.iter().map(|(key, name)| Ok((key.clone(), credential(name)?)))
            .collect::<std::result::Result<_, State>>()?;
        let mut command = config.command.clone();
        let mut args = config.args.clone();
        if let Some(program) = &command {
            let result = which::which(program).ok().filter(|path| path.is_absolute()).ok_or(State::Unavailable)?;
            if cfg!(windows) && result.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat")) {
                let runtime = crate::runtime::command_for_path(&result);
                args.splice(..0, runtime.get_args().map(|arg| arg.to_string_lossy().into_owned()));
                command = Some(runtime.get_program().to_string_lossy().into_owned());
            } else {
                command = Some(crate::runtime::external_command_path(&result).to_string_lossy().into_owned());
            }
        }
        Ok(McpServerConfig {
            id: self.id.to_string(), name: config.key.clone(), transport: config.transport,
            command, args, env, url: config.url.clone(), headers, enabled: true,
            source_plugin: None, created_at: 0, updated_at: 0,
        })
    }
}

#[derive(Default)]
pub(crate) struct Snapshot {
    entries: Vec<Entry>,
    bot_memory: Option<McpServerConfig>,
}

impl Snapshot {
    pub(crate) fn load(agent: Agent) -> Self {
        Self::load_with_extras(agent, &[])
    }

    fn load_with_extras(agent: Agent, extra_ids: &[Uuid]) -> Self {
        if cfg!(test) || crate::test_profile::active() { return Self::default(); }
        let entries = registry_path().and_then(|path| read(&path)).unwrap_or_default();
        Self::from_entries(agent, extra_ids, entries)
    }

    fn from_entries(agent: Agent, extra_ids: &[Uuid], mut entries: Vec<Entry>) -> Self {
        entries.retain_mut(|entry| {
            if !entry.config.enabled { return false; }
            if !entry.config.agents.contains(&agent) {
                if !extra_ids.contains(&entry.id) { return false; }
                // Validate the effective assignment, including agent-specific limits.
                entry.config.agents.push(agent);
            }
            entry.config.validate().is_ok()
        });
        Self { entries, bot_memory: None }
    }

    pub(crate) fn for_turn(agent: Agent, live: &crate::roundtable_runtime::LiveTurn) -> Self {
        if live.parallel_read_only {
            return Self::default();
        }
        let mut snapshot = Self::load_with_extras(agent, live.bot_mcp.as_deref().unwrap_or_default());
        snapshot.bot_memory = live.bot_memory.as_ref().map(|bridge| bridge.config());
        snapshot
    }

    pub(crate) fn active(&self) -> bool { !self.entries.is_empty() || self.bot_memory.is_some() }

    pub(crate) fn configurations(&self, agent: Agent) -> serde_json::Map<String, Value> {
        let mut configured: serde_json::Map<String,Value> = self.entries.iter().filter_map(|entry| {
            let server = match entry.resolve() {
                Ok(server) => server,
                Err(state) => {
                    self.report(agent, &entry.config.key, Observation::new(state));
                    return None;
                }
            };
            let value = Self::configuration(agent, &server, entry.config.bearer_token_env.as_deref());
            Some((entry.config.key.clone(), value))
        }).collect();
        if let Some(server) = &self.bot_memory {
            configured.insert(server.name.clone(), Self::configuration(agent, server, None));
        }
        configured
    }

    fn configuration(agent: Agent, server: &McpServerConfig, bearer_token_env: Option<&str>) -> Value {
        match agent {
                Agent::ClaudeCode => mcp::claude_settings_entry(server),
                Agent::Codex if server.transport == McpTransport::Stdio => json!({
                    "command": server.command, "args": server.args, "env": server.env,
                }),
                Agent::Codex => {
                    let mut value = json!({"url": server.url});
                    if let Some(reference) = bearer_token_env {
                        value["bearer_token_env_var"] = json!(reference);
                    }
                    value
                },
                Agent::OpenCode if server.transport == McpTransport::Stdio => json!({
                    "type":"local", "command":server.command.iter().chain(&server.args).collect::<Vec<_>>(),
                    "environment":server.env, "codemode":false,
                }),
                Agent::OpenCode => json!({"type":"remote","url":server.url,"headers":server.headers,"codemode":false}),
                Agent::Pi if server.transport == McpTransport::Stdio => json!({
                    "command":server.command,"args":server.args,"env":server.env,"exposure":"direct",
                }),
                Agent::Pi => json!({"url":server.url,"headers":server.headers,"exposure":"direct"}),
                Agent::Antigravity | Agent::DeepSeekHarness | Agent::KimiCode | Agent::MCodeCli => {
                    let pairs = |values: &BTreeMap<String, String>| values.iter()
                        .map(|(name, value)| json!({"name":name,"value":value})).collect::<Vec<_>>();
                    if server.transport == McpTransport::Stdio {
                        json!({"name":server.name,"command":server.command,"args":server.args,"env":pairs(&server.env)})
                    } else {
                        json!({"name":server.name,"type":"http","url":server.url,"headers":pairs(&server.headers)})
                    }
                },
        }
    }

    pub(crate) fn report(&self, agent: Agent, key: &str, status: Observation) {
        let Some(entry) = self.entries.iter().find(|entry| entry.config.key == key) else { return };
        if let Ok(mut cache) = CACHE.lock() {
            // A response from an earlier configuration may arrive after the UI saves.
            if registry_path().and_then(|path| read(&path)).is_ok_and(|current|
                current.iter().any(|item| item.id == entry.id && item.revision == entry.revision)) {
                cache.statuses.insert((entry.id, entry.revision, agent), status);
            }
        }
    }

    pub(crate) fn unavailable(&self, agent: Agent) {
        for entry in &self.entries {
            self.report(agent, &entry.config.key, Observation::new(State::Unavailable));
        }
    }

    pub(crate) fn acp_servers(&self, agent: Agent, capabilities: &Value) -> Vec<Value> {
        self.configurations(agent).into_iter().filter_map(|(key, value)| {
            // ACP v1 always supports stdio. Some Antigravity versions omit the
            // capability object while accepting standard streamable HTTP.
            let http = &capabilities["mcpCapabilities"]["http"];
            if value["type"] == "http" && (http == false || (agent != Agent::Antigravity && http != true)) {
                self.report(agent, &key, Observation::new(State::Unavailable));
                None
            } else { Some(value) }
        }).collect()
    }

    pub(crate) fn report_acp(&self, agent: Agent, servers: &[Value], accepted: bool) {
        for server in servers {
            if let Some(key) = server["name"].as_str() {
                self.report(agent, key, Observation::new(if accepted { State::Configured } else { State::Unavailable }));
            }
        }
    }

    pub(crate) fn report_worker(&self, agent: Agent, frame: &Value) {
        let Some(key) = frame["key"].as_str() else { return };
        let status = match frame["state"].as_str() {
            Some("loaded") => {
                let Some(count) = frame["tools"].as_u64().and_then(|count| usize::try_from(count).ok()) else { return };
                Observation::catalog(count)
            }
            Some("connected") => Observation::new(State::Connected),
            Some("configured") => Observation::new(State::Configured),
            Some("pending") => Observation::new(State::Pending),
            Some("needs_auth") => Observation::new(State::NeedsAuth),
            Some("conflict") => Observation::new(State::Conflict),
            Some("unavailable") => Observation::new(State::Unavailable),
            Some("failed") => Observation::new(State::Failed),
            _ => return,
        };
        self.report(agent, key, status);
    }
}


#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Probe {
    ok: bool,
    tools: usize,
    state: Option<State>,
}

pub(crate) async fn probe(id: Uuid, revision: Uuid) -> Result<Probe> {
    let entry = read(&registry_path()?)?.into_iter()
        .find(|entry| entry.id == id && entry.revision == revision).context("服务配置已更新，请刷新后重新测试")?;
    let server = match entry.resolve() {
        Ok(server) => server,
        Err(state) => return Ok(Probe { ok: false, tools: 0, state: Some(state) }),
    };
    let report = match server.transport {
        McpTransport::Stdio => tauri::async_runtime::spawn_blocking(move || mcp::probe_stdio(&server)).await?,
        McpTransport::Http => mcp::probe_remote(&server).await,
        McpTransport::Sse => anyhow::bail!("请选择 stdio 或 Streamable HTTP"),
    };
    // MCP errors may include a credential or an authenticated URL.
    let state = (!report.ok).then(|| {
        if report.error.as_deref().is_some_and(|error| error.contains("HTTP 401") || error.contains("HTTP 403")) { State::NeedsAuth }
        else { State::Failed }
    });
    Ok(Probe { ok: report.ok, tools: report.tools.len(), state })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bot_mcp_adds_services_without_filtering_agent_assignments() {
        let fixture = |key: &str, enabled: bool, agents: &[Agent]| Entry {
            id: Uuid::new_v4(),
            revision: Uuid::new_v4(),
            config: serde_json::from_value(json!({
                "name":key, "key":key, "transport":"http", "enabled":enabled,
                "url":"http://127.0.0.1:36712/mcp", "agents":agents,
            })).unwrap(),
        };
        let native = fixture("native", true, &[Agent::Codex]);
        let extra = fixture("extra", true, &[Agent::ClaudeCode]);
        let disabled = fixture("disabled", false, &[Agent::Codex]);
        let unselected = fixture("unselected", true, &[]);
        let ids = [native.id, extra.id, disabled.id];
        let entries = vec![native, extra, disabled, unselected];
        let inherited = Snapshot::from_entries(Agent::Codex, &[], entries.clone()).configurations(Agent::Codex);
        let with_bot_extras = Snapshot::from_entries(Agent::Codex, &ids, entries).configurations(Agent::Codex);
        assert_eq!(inherited.keys().map(String::as_str).collect::<Vec<_>>(), ["native"]);
        assert_eq!(with_bot_extras.keys().map(String::as_str).collect::<Vec<_>>(), ["extra", "native"]);
        assert_eq!(with_bot_extras["native"], inherited["native"]);
    }

    #[test]
    fn settings_select_all_six_agents_and_encode_each_native_transport() {
        let agents = [Agent::ClaudeCode, Agent::Codex, Agent::OpenCode, Agent::Pi, Agent::Antigravity, Agent::DeepSeekHarness];
        let mut config: Draft = serde_json::from_value(json!({
            "name":"Docs","key":"docs","enabled":true,"agents":agents,
            "transport":"http","url":"http://127.0.0.1:36712/mcp",
        })).unwrap();
        config.validate().unwrap();
        assert_eq!(config.agents, agents);
        let snapshot = |config| Snapshot { entries: vec![Entry { id: Uuid::new_v4(), revision: Uuid::new_v4(), config }], ..Snapshot::default() };
        let http = snapshot(config.clone());
        assert_eq!(http.configurations(Agent::OpenCode)["docs"]["type"], "remote");
        assert_eq!(http.configurations(Agent::Pi)["docs"]["exposure"], "direct");
        for agent in [Agent::Antigravity, Agent::DeepSeekHarness] {
            let wire = http.acp_servers(agent, &json!({"mcpCapabilities":{"http":true}}));
            assert_eq!(wire, [json!({"name":"docs","type":"http","url":"http://127.0.0.1:36712/mcp","headers":[]})]);
            assert!(http.acp_servers(agent, &json!({"mcpCapabilities":{"http":false}})).is_empty());
        }
        config.transport = McpTransport::Stdio;
        config.command = Some(std::env::current_exe().unwrap().into_os_string().into_string().unwrap());
        config.args = vec!["--fixture".into()];
        config.validate().unwrap();
        let stdio = snapshot(config);
        assert_eq!(stdio.configurations(Agent::OpenCode)["docs"]["command"][1], "--fixture");
        for agent in [Agent::Pi, Agent::Antigravity, Agent::DeepSeekHarness] {
            let wire = &stdio.configurations(agent)["docs"];
            assert!(wire["command"].as_str().is_some());
            assert_eq!(wire["args"], json!(["--fixture"]));
        }
    }

    #[test]
    fn roundtable_mcp_persists_assignments_and_credential_references_with_edit_guard() {
        let path = std::env::temp_dir().join(format!("crewvela-roundtable-mcp-{}.json", Uuid::new_v4()));
        let config: Draft = serde_json::from_value(json!({
            "name": "团队文档", "key": "team-docs", "transport": "http", "enabled": true,
            "url": "https://example.com/mcp", "bearerTokenEnv": "CREWVELA_FIXTURE_NONEXISTENT_TOKEN",
            "agents": ["codex", "claude_code", "codex"],
        })).unwrap();
        save_at(&path, None, None, config.clone()).unwrap();
        let stored = read(&path).unwrap().pop().unwrap();
        assert_eq!(stored.config.agents, [Agent::ClaudeCode, Agent::Codex]);
        assert!(matches!(stored.resolve(), Err(State::NeedsAuth)));
        assert!(save_at(&path, None, None, config.clone()).is_err());
        let mut edited = config.clone();
        edited.agents = vec![Agent::Codex];
        save_at(&path, Some(stored.id), Some(stored.revision), edited).unwrap();
        assert!(save_at(&path, Some(stored.id), Some(stored.revision), config.clone()).is_err());
        assert_eq!(read(&path).unwrap()[0].config.agents, [Agent::Codex]);
        let mut invalid = config;
        invalid.url = Some("https://name:secret@example.com/mcp".into());
        assert!(invalid.validate().is_err());
        let contents = std::fs::read_to_string(&path).unwrap();
        assert!(contents.contains("CREWVELA_FIXTURE_NONEXISTENT_TOKEN"));
        assert!(!contents.contains("Authorization"));
        std::fs::remove_file(path).unwrap();
    }
}
