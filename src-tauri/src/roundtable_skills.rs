//! Discover user-invocable skills through the CLI that will execute the turn.
//! Catalog operations never submit the round's message or open a model turn.
use crate::runtime::{self, AgentRuntimeKind};
use anyhow::{bail, ensure, Context, Result};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Debug, Serialize)]
pub(crate) struct SkillChoice {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) description: String,
}

struct Entry {
    choice: SkillChoice,
    prefix: String,
}

struct ProbeDirectory(PathBuf);
impl ProbeDirectory {
    fn new() -> Result<Self> {
        let dir =
            std::env::temp_dir().join(format!("crewvela-skill-menu-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir)?;
        Ok(Self(dir))
    }
}
impl Drop for ProbeDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.0.join("catalog-settings.json"));
        let _ = fs::remove_dir(&self.0);
    }
}

pub(crate) fn list(kind: AgentRuntimeKind, directory: Option<&Path>) -> Result<Vec<SkillChoice>> {
    Ok(catalog(kind, directory)?
        .into_iter()
        .map(|entry| entry.choice)
        .collect())
}

pub(crate) fn invocation(kind: AgentRuntimeKind, cwd: &Path, ids: &[String]) -> Result<String> {
    let [id] = ids else {
        if ids.is_empty() {
            return Ok(String::new());
        }
        bail!("每位 Agent 每条消息可以调用一个技能");
    };
    // Re-resolve against the current CLI/project. An old queued selection must
    // never silently switch to another skill with the same display name.
    catalog(kind, Some(cwd))?
        .into_iter()
        .find(|e| e.choice.id == *id)
        .map(|e| e.prefix)
        .context("所选技能已停用、移除或不属于当前项目，请重新选择")
}

fn catalog(kind: AgentRuntimeKind, directory: Option<&Path>) -> Result<Vec<Entry>> {
    ensure!(
        matches!(
            kind,
            AgentRuntimeKind::Codex | AgentRuntimeKind::ClaudeCode | AgentRuntimeKind::Antigravity
        ),
        "该 Agent 不支持圆桌技能"
    );
    let _lease = crate::runtime_preferences::acquire(kind)?;
    let scratch = ProbeDirectory::new()?;
    let cwd = directory.unwrap_or(&scratch.0);
    ensure!(
        cwd.is_absolute() && cwd.is_dir(),
        "技能项目目录不存在或无法访问"
    );
    match kind {
        AgentRuntimeKind::Codex => {
            let data = crate::codex_title_summary::skill_catalog(cwd)
                .context("读取 Codex 原生技能目录失败")?;
            let skills = data
                .pointer("/data/0/skills")
                .and_then(Value::as_array)
                .context("Codex 没有返回当前目录的技能列表")?;
            Ok(entries(kind, skills, cwd))
        }
        AgentRuntimeKind::ClaudeCode | AgentRuntimeKind::Antigravity => {
            let path =
                runtime::resolve_runtime_executable_checked(kind).map_err(anyhow::Error::msg)?;
            let (mut command, input) = if kind == AgentRuntimeKind::ClaudeCode {
                let mut command = crate::title_summary::claude_command(&path)?;
                // Query the SDK's initialize control, with project hooks and MCP
                // startup disabled for catalog discovery only.
                let settings = scratch.0.join("catalog-settings.json");
                fs::write(&settings, br#"{"disableAllHooks":true}"#)?;
                command
                    .args([
                        "-p",
                        "--input-format",
                        "stream-json",
                        "--output-format",
                        "stream-json",
                        "--verbose",
                        "--no-session-persistence",
                        "--strict-mcp-config",
                        "--settings",
                    ])
                    .arg(settings);
                let mut input = serde_json::to_vec(
                    &json!({"type":"control_request","request_id":"menu","request":{"subtype":"initialize"}}),
                )?;
                input.push(b'\n');
                (command, Some(input))
            } else {
                let mut command = runtime::command_for_path(&path);
                crate::runtime_installation::configure_managed_antigravity(&mut command, &path);
                command.args(["--print", "/skills", "--output-format", "stream-json"]);
                (command, None)
            };
            command.current_dir(cwd);
            let output = crate::title_summary::run_cli_with_timeout(
                command,
                input,
                Duration::from_secs(25),
                4 * 1024 * 1024,
                "读取圆桌技能目录",
            )?;
            ensure!(
                output.status.success(),
                "{} 读取技能列表失败（{}）",
                kind.as_str(),
                output.status
            );
            for line in output.stdout.split(|b| *b == b'\n') {
                let Ok(frame) = serde_json::from_slice::<Value>(line) else {
                    continue;
                };
                let skills = match kind {
                    AgentRuntimeKind::ClaudeCode
                        if frame["type"] == "control_response"
                            && frame["response"]["request_id"] == "menu"
                            && frame["response"]["subtype"] == "success" =>
                    {
                        frame.pointer("/response/response/commands")
                    }
                    AgentRuntimeKind::Antigravity
                        if frame["event"] == "result"
                            && frame["result"]["status"] == "SUCCESS"
                            && frame["result"]["num_turns"] == 0
                            && frame["result"]["command"]["name"] == "skills" =>
                    {
                        frame.pointer("/result/command/data/skills")
                    }
                    _ => None,
                };
                if let Some(items) = skills.and_then(Value::as_array) {
                    return Ok(entries(kind, items, cwd));
                }
            }
            bail!("{} 未返回可用的技能目录，请检查 CLI 版本", kind.as_str())
        }
        _ => unreachable!(),
    }
}

fn entries(kind: AgentRuntimeKind, rows: &[Value], cwd: &Path) -> Vec<Entry> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let mut codex_names = HashMap::new();
    if kind == AgentRuntimeKind::Codex {
        for row in rows.iter().filter(|r| r["enabled"] == true) {
            if let Some(name) = row["name"].as_str() {
                *codex_names.entry(name).or_insert(0) += 1;
            }
        }
    }
    for row in rows {
        let Some(name) = row["name"].as_str().filter(|n| {
            !n.is_empty()
                && n.len() <= 192
                && n.chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ':' | '.'))
        }) else {
            continue;
        };
        let description = row["description"].as_str().unwrap_or_default();
        let path = row["path"].as_str().unwrap_or_default();
        let (identity, prefix) = match kind {
            AgentRuntimeKind::Codex
                if row["enabled"] == true
                    && !path.is_empty()
                    && !path.chars().any(char::is_control) =>
            {
                // Codex's linked mention parser ends at the first ')'. A plain
                // mention is safe only when the runtime lists a unique name.
                let simple = name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':'));
                let mention = if !path.contains(')') {
                    format!("[${}]({path})", if simple { name } else { "skill" })
                } else if simple && codex_names.get(name) == Some(&1) {
                    format!("${name}")
                } else {
                    continue;
                };
                (path.to_owned(), format!("{mention}\n"))
            }
            AgentRuntimeKind::ClaudeCode if row["builtin"] != true => {
                // Claude qualifies plugin names and appends scope to local
                // command descriptions, but does not expose their file paths.
                let source =
                    if description.ends_with("(project)") || description.ends_with("(local)") {
                        runtime::external_command_path(
                            &cwd.canonicalize().unwrap_or_else(|_| cwd.to_owned()),
                        )
                        .to_string_lossy()
                        .into_owned()
                    } else {
                        String::new()
                    };
                (format!("{source}\n{description}"), format!("/{name} "))
            }
            AgentRuntimeKind::Antigravity
                if !path.is_empty() && !(row["builtin"] == true && name == "migrate-workflows") =>
            {
                (path.to_owned(), format!("/{name} "))
            }
            _ => continue,
        };
        let id = format!(
            "{:x}",
            Sha256::digest(format!("{}\0{name}\0{identity}", kind.as_str()))
        );
        if seen.insert(id.clone()) {
            let mut description: String = description.chars().take(512).collect();
            if codex_names.get(name).is_some_and(|count| *count > 1) {
                if !description.is_empty() {
                    description.push_str(" · ");
                }
                description.push_str(path);
            }
            result.push(Entry {
                choice: SkillChoice {
                    id,
                    name: name.into(),
                    description,
                },
                prefix,
            });
        }
    }
    // Only Codex can disambiguate same-name skills by their native paths.
    // A plain slash command must resolve to exactly one catalog entry.
    if kind != AgentRuntimeKind::Codex {
        let mut names = HashSet::new();
        let mut duplicates = HashSet::new();
        for entry in &result {
            if !names.insert(&entry.choice.name) {
                duplicates.insert(entry.choice.name.clone());
            }
        }
        result.retain(|e| !duplicates.contains(&e.choice.name));
    }
    result.sort_by_cached_key(|s| s.choice.name.to_lowercase());
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use AgentRuntimeKind::{Antigravity, ClaudeCode, Codex};

    #[test]
    fn codex_links_the_enabled_skill_by_native_path_even_with_duplicate_names() {
        let rows = [
            json!({"name":"review", "path":"/a path/SKILL.md", "enabled":true}),
            json!({"name":"review", "path":"/b/SKILL.md", "enabled":true}),
            json!({"name":"skip", "path":"/a/skip/SKILL.md", "enabled":false}),
            json!({"name":"unknown", "path":"/a/unknown/SKILL.md"}),
        ];
        let hits = entries(Codex, &rows, Path::new("."));
        assert_eq!(hits.len(), 2);
        assert_ne!(hits[0].choice.id, hits[1].choice.id);
        assert_eq!(hits[0].prefix, "[$review](/a path/SKILL.md)\n");
        assert!(hits[0].choice.description.contains("/a path/SKILL.md"));
        assert_eq!(hits[1].prefix, "[$review](/b/SKILL.md)\n");
    }

    #[test]
    fn codex_uses_plain_mention_only_for_unique_representable_names() {
        let rows = [
            json!({"name":"hello", "path":"/a(b)/SKILL.md", "enabled":true}),
            json!({"name":"ambiguous", "path":"/a(b)/dup/SKILL.md", "enabled":true}),
            json!({"name":"ambiguous", "path":"/b/dup/SKILL.md", "enabled":true}),
            json!({"name":"本地技能", "path":"/local/SKILL.md", "enabled":true}),
            json!({"name":"invalid\nname", "path":"/local/no/SKILL.md", "enabled":true}),
        ];
        let hits = entries(Codex, &rows, Path::new("."));
        let prefixes: Vec<_> = hits.iter().map(|e| e.prefix.as_str()).collect();
        assert_eq!(
            prefixes,
            [
                "[$ambiguous](/b/dup/SKILL.md)\n",
                "$hello\n",
                "[$skill](/local/SKILL.md)\n"
            ]
        );
    }

    #[test]
    fn claude_user_and_plugin_commands_travel_but_project_commands_stay_scoped() {
        let rows = [
            json!({"name":"plug:review", "description":"Review (plugin)"}),
            json!({"name":"check", "description":"Check (project)"}),
            json!({"name":"compact", "builtin":true}),
        ];
        let a = entries(ClaudeCode, &rows, Path::new("first"));
        let b = entries(ClaudeCode, &rows, Path::new("second"));
        assert_eq!(a.len(), 2);
        assert_ne!(a[0].choice.id, b[0].choice.id);
        assert_eq!(a[1].prefix, "/plug:review ");
        assert_eq!(a[1].choice.id, b[1].choice.id);
    }

    #[test]
    fn antigravity_uses_only_unambiguous_headless_slash_commands() {
        let rows = [
            json!({"name":"check", "path":"/project/c/SKILL.md"}),
            json!({"name":"check", "path":"/project/c/SKILL.md"}),
            json!({"name":"duplicate", "path":"/project/d/SKILL.md"}),
            json!({"name":"duplicate", "path":"/plugin/d/SKILL.md"}),
            json!({"name":"migrate-workflows", "builtin":true, "path":"/builtin/m.md"}),
        ];
        let hits = entries(Antigravity, &rows, Path::new("."));
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].prefix, "/check ");
        assert_ne!(
            hits[0].choice.id,
            entries(ClaudeCode, &rows[..1], Path::new("."))[0].choice.id
        );
    }
}
