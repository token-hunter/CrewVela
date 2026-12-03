use super::*;
use serde_json::Map;
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, fs, io::Read};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const UNSUPPORTED: &str = "服务配置或传输方式暂不支持导入";
const CREDENTIALS: &str = "凭据需改用受支持的环境变量引用";
const DUPLICATE: &str = "已存在同名 MCP 服务标识";

struct Source {
    agent: Agent,
    path: PathBuf,
    project: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    id: String,
    name: String,
    agent: Agent,
    path: String,
    project: bool,
    transport: Option<McpTransport>,
    reason: Option<&'static str>,
}

#[derive(Serialize)]
pub(crate) struct Discovery {
    candidates: Vec<Candidate>,
    unreadable: usize,
}

fn sources(directory: Option<&str>) -> Result<Vec<Source>> {
    let home = dirs::home_dir().context("无法定位用户目录")?;
    let configured = |name: &str, fallback: PathBuf| {
        std::env::var_os(name)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or(fallback)
    };
    let claude = configured("CLAUDE_CONFIG_DIR", home.join(".claude"));
    let codex = configured("CODEX_HOME", home.join(".codex"));
    let xdg = configured("XDG_CONFIG_HOME", home.join(".config"));
    let opencode = configured("OPENCODE_CONFIG_DIR", xdg.join("opencode"));
    let mut sources = vec![
        Source {
            agent: Agent::ClaudeCode,
            path: home.join(".claude.json"),
            project: false,
        },
        Source {
            agent: Agent::ClaudeCode,
            path: claude.join("settings.json"),
            project: false,
        },
        Source {
            agent: Agent::Codex,
            path: codex.join("config.toml"),
            project: false,
        },
        Source {
            agent: Agent::OpenCode,
            path: opencode.join("opencode.json"),
            project: false,
        },
    ];
    if let Some(root) = directory.map(Path::new).filter(|root| root.is_absolute()) {
        sources.extend(
            [
                (Agent::ClaudeCode, ".mcp.json"),
                (Agent::ClaudeCode, ".claude/settings.json"),
                (Agent::Codex, ".codex/config.toml"),
                (Agent::OpenCode, "opencode.json"),
                (Agent::OpenCode, ".opencode/opencode.json"),
            ]
            .map(|(agent, path)| Source {
                agent,
                path: root.join(path),
                project: true,
            }),
        );
    }
    Ok(sources)
}

fn read_servers(source: &Source) -> Result<Option<Map<String, Value>>> {
    match fs::metadata(&source.path) {
        Ok(metadata) => ensure!(metadata.is_file(), "MCP 配置不是文件"),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    }
    let mut raw = String::new();
    fs::File::open(&source.path)?
        .take(MAX_FILE_BYTES + 1)
        .read_to_string(&mut raw)?;
    ensure!(raw.len() as u64 <= MAX_FILE_BYTES, "MCP 配置文件过大");
    let raw = raw.trim_start_matches('\u{feff}');
    let (document, key): (Value, _) = match source.agent {
        Agent::Codex => (
            serde_json::to_value(toml::from_str::<toml::Value>(raw)?)?,
            "mcp_servers",
        ),
        Agent::OpenCode => (serde_json::from_str(raw)?, "mcp"),
        _ => (serde_json::from_str(raw)?, "mcpServers"),
    };
    let root = document.as_object().context("无效的 MCP 配置文件")?;
    root.get(key)
        .map(|value| value.as_object().cloned().context("无效的 MCP 服务列表"))
        .transpose()
}

fn reference(value: &str) -> Option<&str> {
    ["${env:", "${", "{env:"].iter().find_map(|prefix| {
        value
            .strip_prefix(*prefix)?
            .strip_suffix('}')
            .filter(|name| valid_env(name))
    })
}

fn strings(value: Option<&Value>) -> Option<Vec<String>> {
    value.map_or_else(
        || Some(Vec::new()),
        |value| {
            value
                .as_array()?
                .iter()
                .map(|item| item.as_str().map(str::to_owned))
                .collect()
        },
    )
}

fn credential_key(key: &str) -> bool {
    matches!(
        key.trim_start_matches('-')
            .to_ascii_lowercase()
            .replace('-', "_")
            .as_str(),
        "token"
            | "api_key"
            | "apikey"
            | "access_token"
            | "auth_token"
            | "authorization"
            | "password"
            | "secret"
            | "client_secret"
    )
}

fn draft(name: &str, raw: &Value) -> std::result::Result<Draft, &'static str> {
    let raw = raw.as_object().ok_or(UNSUPPORTED)?;
    let kind = raw
        .get("type")
        .map(|kind| kind.as_str().ok_or(UNSUPPORTED))
        .transpose()?;
    if !matches!(
        kind,
        None | Some("stdio" | "local" | "http" | "remote" | "streamable-http")
    ) || raw.contains_key("cwd")
        || raw
            .get("oauth")
            .is_some_and(|value| value != &Value::Bool(false))
    {
        return Err(UNSUPPORTED);
    }
    let transport = if kind
        .is_some_and(|value| matches!(value, "http" | "remote" | "streamable-http"))
        || (kind.is_none() && raw.contains_key("url"))
    {
        McpTransport::Http
    } else {
        McpTransport::Stdio
    };
    let mut draft = Draft {
        name: name.into(),
        key: name.into(),
        transport,
        command: None,
        args: Vec::new(),
        url: None,
        bearer_token_env: None,
        env_refs: BTreeMap::new(),
        enabled: false,
        agents: Vec::new(),
    };
    if raw.get("http_headers").is_some_and(nonempty)
        || raw.get("env_http_headers").is_some_and(nonempty)
    {
        return Err(CREDENTIALS);
    }
    match transport {
        McpTransport::Stdio => {
            let command = raw.get("command").ok_or(UNSUPPORTED)?;
            if let Some(program) = command.as_str() {
                draft.command = Some(program.into());
                draft.args = strings(raw.get("args")).ok_or(UNSUPPORTED)?;
            } else {
                let values = strings(Some(command)).ok_or(UNSUPPORTED)?;
                let mut parts = values.into_iter();
                draft.command = parts.next();
                draft.args = parts.collect();
                if raw.get("args").is_some_and(nonempty) {
                    return Err(UNSUPPORTED);
                }
            }
            if draft
                .command
                .as_deref()
                .is_some_and(crate::handoff_privacy::contains_secret)
                || draft.args.iter().any(|arg| {
                    crate::handoff_privacy::contains_secret(arg)
                        || credential_key(arg.split('=').next().unwrap_or(arg))
                })
            {
                return Err(CREDENTIALS);
            }
            for field in ["env", "environment"] {
                if let Some(values) = raw.get(field) {
                    for (key, value) in values.as_object().ok_or(CREDENTIALS)? {
                        let source = value.as_str().and_then(reference).ok_or(CREDENTIALS)?;
                        draft.env_refs.insert(key.clone(), source.into());
                    }
                }
            }
            for var in strings(raw.get("env_vars")).ok_or(CREDENTIALS)? {
                draft.env_refs.entry(var.clone()).or_insert(var);
            }
            if raw.get("headers").is_some_and(nonempty) {
                return Err(CREDENTIALS);
            }
        }
        McpTransport::Http => {
            let url = raw.get("url").and_then(Value::as_str).ok_or(UNSUPPORTED)?;
            let parsed = reqwest::Url::parse(url).map_err(|_| UNSUPPORTED)?;
            if parsed.query_pairs().any(|(key, value)| {
                credential_key(&key) || crate::handoff_privacy::contains_secret(&value)
            }) || crate::handoff_privacy::contains_secret(url)
                || url.contains('{')
            {
                return Err(CREDENTIALS);
            }
            draft.url = Some(url.into());
            if let Some(value) = raw.get("bearer_token_env_var") {
                draft.bearer_token_env = Some(
                    value
                        .as_str()
                        .filter(|value| valid_env(value))
                        .ok_or(CREDENTIALS)?
                        .into(),
                );
            }
            if let Some(headers) = raw.get("headers") {
                for (key, value) in headers.as_object().ok_or(CREDENTIALS)? {
                    if !key.eq_ignore_ascii_case("authorization")
                        || draft.bearer_token_env.is_some()
                    {
                        return Err(CREDENTIALS);
                    }
                    let token = value
                        .as_str()
                        .and_then(|value| value.strip_prefix("Bearer "))
                        .and_then(reference)
                        .ok_or(CREDENTIALS)?;
                    draft.bearer_token_env = Some(token.into());
                }
            }
            if ["env", "environment", "env_vars"]
                .iter()
                .any(|key| raw.get(*key).is_some_and(nonempty))
            {
                return Err(CREDENTIALS);
            }
        }
        McpTransport::Sse => return Err(UNSUPPORTED),
    }
    draft.validate().map_err(|_| UNSUPPORTED)?;
    Ok(draft)
}

fn nonempty(value: &Value) -> bool {
    match value {
        Value::Object(values) => !values.is_empty(),
        Value::Array(values) => !values.is_empty(),
        Value::Null => false,
        _ => true,
    }
}

fn scan(sources: Vec<Source>, existing: &[Entry]) -> (Discovery, BTreeMap<String, Draft>) {
    let mut discovery = Discovery {
        candidates: Vec::new(),
        unreadable: 0,
    };
    let mut drafts = BTreeMap::new();
    let mut paths = BTreeSet::new();
    for source in sources {
        if !paths.insert(source.path.clone()) {
            continue;
        }
        let servers = match read_servers(&source) {
            Ok(Some(servers)) => servers,
            Ok(None) => continue,
            Err(_) => {
                discovery.unreadable += 1;
                continue;
            }
        };
        for (name, raw) in servers {
            let result = draft(&name, &raw);
            let path = source.path.to_string_lossy();
            let key = result.as_ref().map_or(name.as_str(), |draft| &draft.key);
            let mut hash = Sha256::new();
            hash.update(path.as_bytes());
            hash.update([0]);
            hash.update(name.as_bytes());
            hash.update([0]);
            hash.update(raw.to_string());
            let id = format!("{:x}", hash.finalize());
            let reason = if existing
                .iter()
                .any(|entry| entry.config.key.eq_ignore_ascii_case(key))
            {
                Some(DUPLICATE)
            } else {
                result.as_ref().err().copied()
            };
            discovery.candidates.push(Candidate {
                id: id.clone(),
                name,
                agent: source.agent,
                path: path.into_owned(),
                project: source.project,
                transport: result.as_ref().ok().map(|draft| draft.transport),
                reason,
            });
            if let (None, Ok(draft)) = (reason, result) {
                drafts.insert(id, draft);
            }
        }
    }
    (discovery, drafts)
}

pub(crate) fn discover(directory: Option<&str>) -> Result<Discovery> {
    let existing = read(&registry_path()?)?;
    Ok(scan(sources(directory)?, &existing).0)
}

pub(crate) fn import_selected(
    directory: Option<&str>,
    ids: &[String],
    agents: &[Agent],
) -> Result<usize> {
    import_at(&registry_path()?, sources(directory)?, ids, agents)
}

fn import_at(path: &Path, sources: Vec<Source>, ids: &[String], agents: &[Agent]) -> Result<usize> {
    ensure!(
        !ids.is_empty() && ids.len() <= 64,
        "请选择要导入的 MCP 服务"
    );
    let (_, mut drafts) = scan(sources, &[]);
    let _guard = CACHE.lock().map_err(|_| anyhow!("聊天 MCP 状态暂不可用"))?;
    let mut entries = read(path)?;
    ensure!(entries.len() + ids.len() <= 64, "无法添加更多 MCP 服务");
    let mut keys: BTreeSet<_> = entries
        .iter()
        .map(|entry| entry.config.key.to_ascii_lowercase())
        .collect();
    for id in ids {
        let mut config = drafts
            .remove(id)
            .context("导入来源或服务列表已变更，请重新扫描")?;
        config.agents = agents.to_vec();
        config.validate()?;
        ensure!(keys.insert(config.key.to_ascii_lowercase()), "{DUPLICATE}");
        entries.push(Entry {
            id: Uuid::new_v4(),
            revision: Uuid::new_v4(),
            config,
        });
    }
    write(path, &entries)?;
    Ok(ids.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_supported_sources_and_atomically_imports_only_reviewed_entries() {
        let root = std::env::temp_dir().join(format!("crewvela-mcp-import-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let claude = root.join(".mcp.json");
        let codex = root.join("config.toml");
        let opencode = root.join("opencode.json");
        let broken = root.join("broken.json");
        let registry = root.join("registry.json");
        fs::write(&claude, r#"{"mcpServers":{"docs":{"type":"http","url":"https://example.test/mcp","headers":{"Authorization":"Bearer ${DOCS_TOKEN}"}},"literal":{"command":"node","env":{"TOKEN":"TOP-SECRET"}},"old":{"type":"sse","url":"https://example.test/sse"}}}"#).unwrap();
        fs::write(
            &codex,
            r#"
[mcp_servers.DOCS]
url = "https://example.test/mcp"
[mcp_servers.runner]
command = "node"
args = ["run.js"]
env_vars = ["TOOL_TOKEN"]
"#,
        )
        .unwrap();
        fs::write(&opencode, r#"{"mcp":{"local":{"type":"local","command":["npx","tool"],"environment":{"KEY":"{env:LOCAL_KEY}"}}}}"#).unwrap();
        fs::write(&broken, "invalid JSON").unwrap();
        let sources = || {
            [
                (Agent::ClaudeCode, &claude, true),
                (Agent::Codex, &codex, false),
                (Agent::OpenCode, &opencode, true),
                (Agent::ClaudeCode, &broken, false),
            ]
            .into_iter()
            .map(|(agent, path, project)| Source {
                agent,
                path: path.clone(),
                project,
            })
            .collect()
        };
        let (preview, _) = scan(sources(), &[]);
        let get = |name: &str| {
            preview
                .candidates
                .iter()
                .find(|item| item.name == name)
                .unwrap()
        };
        let ids = |names: &[&str]| {
            names
                .iter()
                .map(|name| get(name).id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(preview.unreadable, 1);
        assert_eq!(get("literal").reason, Some(CREDENTIALS));
        assert_eq!(get("old").reason, Some(UNSUPPORTED));
        assert!(!serde_json::to_string(&preview)
            .unwrap()
            .contains("TOP-SECRET"));
        assert!(import_at(&registry, sources(), &ids(&["docs", "DOCS"]), &[]).is_err());
        assert!(read(&registry).unwrap().is_empty());
        let expected = [Agent::Codex, Agent::Pi];
        assert_eq!(
            import_at(
                &registry,
                sources(),
                &ids(&["docs", "runner", "local"]),
                &expected
            )
            .unwrap(),
            3
        );
        let saved = read(&registry).unwrap();
        assert!(saved
            .iter()
            .all(|entry| !entry.config.enabled && entry.config.agents == expected));
        assert_eq!(
            saved[0].config.bearer_token_env.as_deref(),
            Some("DOCS_TOKEN")
        );
        assert_eq!(saved[1].config.env_refs["TOOL_TOKEN"], "TOOL_TOKEN");
        assert_eq!(saved[2].config.args, ["tool"]);
        assert_eq!(saved[2].config.env_refs["KEY"], "LOCAL_KEY");
        assert!(
            scan(sources(), &saved)
                .0
                .candidates
                .iter()
                .find(|item| item.name == "DOCS")
                .unwrap()
                .reason
                == Some(DUPLICATE)
        );
        fs::write(&codex, "[mcp_servers.DOCS]\nurl='https://changed.test/mcp'").unwrap();
        assert!(import_at(&root.join("fresh.json"), sources(), &ids(&["DOCS"]), &[]).is_err());
        assert_eq!(read(&registry).unwrap().len(), 3);
        fs::remove_dir_all(root).unwrap();
    }
}
