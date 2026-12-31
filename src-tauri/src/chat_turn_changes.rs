use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const MAX_FILE: usize = 128 * 1024;
const MAX_TOTAL: usize = 16 * 1024 * 1024;
const MAX_PATHS: usize = 4_000;
const MAX_DIFF: usize = 128 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnChanges {
    pub(crate) files: Vec<TurnFile>,
    pub(crate) checks: Vec<TurnCheck>,
    pub(crate) limited: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) new_artifacts: Vec<String>,
}

impl TurnChanges {
    pub(crate) fn shareable_paths(&self) -> impl Iterator<Item = &str> {
        self.files.iter().filter(|file| !file.private_material
            && !crate::handoff_privacy::sensitive_path(&file.path)
            && !crate::handoff_privacy::contains_secret(&file.patch))
            .map(|file| file.path.as_str())
    }

    pub(crate) fn handoff_excerpt(&self, max_bytes: usize) -> String {
        let mut excerpt = String::new();
        let mut limited = self.limited;
        let mut withheld = false;
        for file in &self.files {
            if file.private_material || crate::handoff_privacy::sensitive_path(&file.path)
                || crate::handoff_privacy::contains_secret(&file.patch) {
                withheld = true;
                continue;
            }
            let block = format!("文件 {}\n{}\n", file.path, file.patch);
            if excerpt.len() + block.len() > max_bytes {
                limited = true;
                break;
            }
            excerpt.push_str(&block);
        }
        for check in &self.checks {
            let result = check.exit_code.map_or("无确认退出码".to_owned(), |code| format!("退出码 {code}"));
            let origin = if check.source.as_deref() == Some("crewvela") { "CrewVela 验证命令" } else { "原生验证命令" };
            let block = format!("{origin} {}：{result}\n", crate::handoff_privacy::safe_context(&check.command));
            if excerpt.len() + block.len() > max_bytes {
                limited = true;
                break;
            }
            excerpt.push_str(&block);
        }
        if withheld {
            excerpt.push_str("可能包含凭据的改动仅保留在本地证据中。\n");
        }
        if limited {
            excerpt.push_str("差异或验证记录有所省略，请按需查看工作区。\n");
        }
        excerpt
    }

    pub(crate) fn has_failed_checks(&self) -> bool {
        self.checks.iter().any(|check| check.exit_code.is_some_and(|code| code != 0))
    }

    pub(crate) fn checks_confirmed(&self) -> bool {
        // Display labels omit sensitive arguments. Two identical labels can
        // represent distinct test targets, so a later pass cannot hide a failure.
        !self.checks.is_empty() && self.checks.iter().all(|check| check.exit_code == Some(0))
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct TurnFile {
    path: String,
    patch: String,
    #[serde(default)]
    private_material: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnCheck {
    pub(crate) command: String,
    pub(crate) exit_code: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) source: Option<String>,
}

impl TurnCheck {
    pub(crate) fn crewvela_test(command: &str, exit_code: Option<i64>) -> Self {
        Self { command: command.to_owned(), exit_code, source: Some("crewvela".into()) }
    }
}

pub(crate) struct WorktreeSnapshot {
    root: PathBuf,
    files: BTreeMap<String, Option<String>>,
    limited: bool,
    artifact_paths: Option<BTreeSet<String>>,
}

fn artifact_extension(path: &str) -> bool {
    Path::new(path).extension().and_then(|ext| ext.to_str()).is_some_and(|ext| {
        matches!(ext.to_ascii_lowercase().as_str(),
            "md" | "markdown" | "txt" | "csv" | "tsv" | "pdf" | "png" | "jpg" | "jpeg" | "gif"
            | "webp" | "svg" | "bmp" | "mp4" | "webm" | "mov" | "m4v" | "ogv" | "html" | "htm"
            | "docx" | "xlsx" | "pptx" | "zip")
    })
}

pub(crate) fn is_exclusive(root: &Path, owner: &str, sessions: &crate::sessions::SessionManager) -> bool {
    let Ok(root) = root.canonicalize() else { return false; };
    !sessions.list().iter().any(|session| {
        session.id != owner && Path::new(&session.cwd).canonicalize().is_ok_and(|cwd| cwd.starts_with(&root))
    })
}

impl WorktreeSnapshot {
    pub(crate) fn capture(root: &Path) -> Result<Self> {
        let root = root.canonicalize()?;
        let detected = crate::git_source_control::run_git_bytes(
            &root, &["rev-parse", "--show-toplevel"],
        )?;
        ensure!(Path::new(std::str::from_utf8(&detected)?.trim()).canonicalize()? == root,
            "工作树根目录已变化");
        let list = crate::git_source_control::run_git_bytes(
            &root, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        )?;
        // Record names independently from text diffs so binary deliverables
        // and previous files beyond the diff's byte limit are accounted for.
        let mut candidates = list.split(|&byte| byte == 0)
            .filter_map(|path| std::str::from_utf8(path).ok())
            .filter(|path| artifact_extension(path) && !crate::handoff_privacy::sensitive_path(path));
        let artifact_paths = candidates.by_ref().take(MAX_PATHS).map(str::to_owned).collect();
        let artifact_paths = candidates.next().is_none().then_some(artifact_paths);
        let mut files = BTreeMap::new();
        let mut total = 0;
        let mut limited = false;
        for raw in list.split(|&byte| byte == 0).filter(|part| !part.is_empty()) {
            if files.len() >= MAX_PATHS || total >= MAX_TOTAL {
                limited = true;
                break;
            }
            let Ok(name) = std::str::from_utf8(raw) else { limited = true; continue; };
            if files.contains_key(name) { continue; }
            let path = Path::new(name);
            if !path.components().all(|part| matches!(part, Component::Normal(_))) {
                limited = true;
                continue;
            }
            let contents = match read_file(&root, path, MAX_FILE.min(MAX_TOTAL - total)) {
                Ok(Some(text)) => { total += text.len(); Some(text) }
                Ok(None) => continue,
                Err(_) => { limited = true; None }
            };
            files.insert(name.to_owned(), contents);
        }
        Ok(Self { root, files, limited, artifact_paths })
    }

    pub(crate) fn finish(self, checks: Vec<TurnCheck>) -> Result<TurnChanges> {
        let after = Self::capture(&self.root)?;
        let new_artifacts = self.artifact_paths.as_ref().zip(after.artifact_paths.as_ref())
            .map(|(before, after)| after.difference(before).filter(|path| {
                crate::workspace_files::resolve_path(&self.root.to_string_lossy(), path)
                    .is_ok_and(|file| file.is_file())
            }).take(16).cloned().collect()).unwrap_or_default();
        let mut result = TurnChanges { files: Vec::new(), checks, limited: self.limited || after.limited, new_artifacts };
        // An incomplete enumeration can make files look spuriously deleted.
        let paths = self.files.keys().chain(after.files.keys()).collect::<BTreeSet<_>>();
        let mut changed = Vec::new();
        for path in paths {
            let before = self.files.get(path);
            let next = after.files.get(path);
            if before == next || matches!(before, Some(None)) || matches!(next, Some(None))
                || (self.limited && before.is_none()) || (after.limited && next.is_none()) {
                continue;
            }
            if changed.len() == 32 { result.limited = true; break; }
            changed.push((path, before.and_then(Option::as_deref).unwrap_or(""),
                next.and_then(Option::as_deref).unwrap_or("")));
        }
        if changed.is_empty() { return Ok(result); }
        let patches = diff_batch(&changed)?;
        let mut patch_bytes = 0;
        for ((path, before, next), patch) in changed.into_iter().zip(patches) {
            if patch_bytes + patch.len() > MAX_DIFF { result.limited = true; break; }
            patch_bytes += patch.len();
            let private_material = crate::handoff_privacy::contains_secret(before)
                || crate::handoff_privacy::contains_secret(next);
            result.files.push(TurnFile { path: path.clone(), patch, private_material });
        }
        Ok(result)
    }
}

/// Use one Git process for the whole turn. Only synthetic numbered paths enter
/// the temporary tree. Match both sides of each header to the original pair,
/// so skipped empty patches cannot shift evidence onto a different path.
fn diff_batch(changed: &[(&String, &str, &str)]) -> Result<Vec<String>> {
    let scratch = tempfile::Builder::new().prefix("crewvela-turn-diff-").tempdir()?;
    let left = scratch.path().join("before");
    let right = scratch.path().join("after");
    fs::create_dir(&left)?;
    fs::create_dir(&right)?;
    let mut headers = BTreeMap::new();
    for (index, (_, before, after)) in changed.iter().enumerate() {
        let name = format!("{index:02}");
        fs::write(left.join(&name), before)?;
        fs::write(right.join(&name), after)?;
        headers.insert(format!("diff --git a/before/{name} b/after/{name}"), index);
    }
    let output = crate::git_source_control::run_git_allow_failure(
        scratch.path(), &["-c", "core.safecrlf=false", "diff", "--no-index", "--no-textconv",
            "--no-ext-diff", "--no-color", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/",
            "--unified=3", "--", "before", "after"],
    )?;
    ensure!(matches!(output.status.code(), Some(0 | 1)), "无法读取本轮文件差异");
    let mut patches = vec![String::new(); changed.len()];
    let mut current = None;
    let delta = std::str::from_utf8(&output.stdout)?;
    for line in delta.lines() {
        if line.starts_with("diff --git ") {
            current = Some(headers.remove(line).context("无法匹配本轮文件差异")?);
        } else if let Some(index) = current {
            let patch = &mut patches[index];
            if !patch.is_empty() {
                patch.push('\n');
            } else if !line.starts_with("@@ ") {
                continue;
            }
            patch.push_str(line);
        }
    }
    ensure!(output.status.success() || current.is_some(), "本轮差异缺少 Git 文件头");
    Ok(patches)
}

fn read_file(root: &Path, relative: &Path, cap: usize) -> Result<Option<String>> {
    let mut path = root.to_path_buf();
    for part in relative {
        path.push(part);
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        ensure!(!metadata.is_symlink(), "跳过链接文件");
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            ensure!(metadata.file_attributes() & 0x400 == 0, "跳过目录联接");
        }
    }
    let resolved = path.canonicalize()?;
    ensure!(resolved.starts_with(root), "文件位于工作树外");
    let metadata = fs::metadata(&resolved)?;
    ensure!(metadata.is_file() && metadata.len() <= cap as u64, "跳过非文本或超限文件");
    let mut bytes = Vec::new();
    fs::File::open(&resolved).with_context(|| format!("读取轮次变更文件 {}", relative.display()))?
        .take(cap as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > cap || bytes.contains(&0) { bail!("跳过非文本或超限文件"); }
    Ok(Some(String::from_utf8(bytes)?))
}

pub(crate) fn test_checks(tools: impl Iterator<Item = Value>) -> Vec<TurnCheck> {
    tools.filter_map(|tool| {
        if !matches!(tool["status"].as_str(), Some("completed" | "failed")) { return None; }
        let command = tool["rawInput"]["command"].as_str()?;
        let mut parts = command.split_whitespace();
        let program = parts.next()?;
        let test = match program {
            "npm" | "pnpm" | "yarn" | "cargo" => parts.next() == Some("test"),
            "node" => parts.next() == Some("--test"),
            "pytest" | "vitest" => true,
            _ => false,
        };
        if !test { return None; }
        Some(TurnCheck {
            command: command.chars().take(500).collect(),
            exit_code: tool["rawOutput"]["exitCode"].as_i64()
                .or_else(|| tool["rawOutput"]["exit_code"].as_i64()),
            source: None,
        })
    }).take(12).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_diff_keeps_file_identity_across_empty_pairs_and_header_like_text() {
        let names = ["first", "empty", "last"].map(String::from);
        let patches = diff_batch(&[
            (&names[0], "first\n", ""),
            (&names[1], "", ""),
            (&names[2], "", "diff --git a/before/00 b/after/00\n最后一项\n"),
        ]).unwrap();
        assert!(patches[0].contains("-first"));
        assert!(!patches[0].contains("最后一项"));
        assert!(patches[1].is_empty());
        assert!(patches[2].contains("+diff --git a/before/00 b/after/00\n+最后一项"));
    }

    #[test]
    fn chat_turn_delta_excludes_preexisting_edits_and_reads_test_exit_evidence() {
        let root = std::env::temp_dir().join(format!("crewvela-turn-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        crate::git_source_control::run_git_bytes(&root, &["init", "-q"]).unwrap();
        fs::write(root.join("old.txt"), "old\n").unwrap();
        fs::write(root.join("dirty.txt"), "already dirty\n").unwrap();
        crate::git_source_control::run_git_bytes(&root, &["add", "old.txt"]).unwrap();
        let before = WorktreeSnapshot::capture(&root).unwrap();
        fs::write(root.join("old.txt"), "changed this round\n").unwrap();
        fs::write(root.join("new.txt"), "new this round\n").unwrap();
        let changes = before.finish(test_checks([
            serde_json::json!({"status":"completed","rawInput":{"command":"node --test"},"rawOutput":{"exitCode":0}}),
            serde_json::json!({"status":"completed","rawInput":{"command":"cargo test"}}),
            serde_json::json!({"status":"completed","rawInput":{"command":"git diff"}}),
        ].into_iter())).unwrap();
        assert_eq!(changes.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["new.txt", "old.txt"]);
        assert!(changes.files[1].patch.contains("+changed this round"));
        assert_eq!(changes.checks.iter().map(|check| check.exit_code).collect::<Vec<_>>(), [Some(0), None]);
        assert_eq!(changes.new_artifacts, ["new.txt"]);
        assert!(!changes.limited);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn binary_delivery_is_recorded_even_when_text_diff_cannot_preview_it() {
        let root = std::env::temp_dir().join(format!("crewvela-artifact-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        crate::git_source_control::run_git_bytes(&root, &["init", "-q"]).unwrap();
        fs::write(root.join("existing.png"), [0, 159, 0, 255]).unwrap();
        let before = WorktreeSnapshot::capture(&root).unwrap();
        fs::write(root.join("preview.png"), [0, 159, 0, 255]).unwrap();
        fs::write(root.join("demo.mp4"), [0, 159, 0, 255]).unwrap();
        fs::write(root.join("export.ts"), "source").unwrap();
        let changes = before.finish(Vec::new()).unwrap();
        assert_eq!(changes.new_artifacts, ["demo.mp4", "preview.png"]);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn later_success_cannot_overwrite_a_failed_check_with_the_same_display_name() {
        let check = |exit_code| TurnCheck { command: "node --test".into(), exit_code, source: None };
        let changes = TurnChanges { files: vec![], checks: vec![check(Some(1)), check(Some(0))], limited: false, new_artifacts: Vec::new() };
        assert!(changes.has_failed_checks());
        assert!(!changes.checks_confirmed());
    }
}
