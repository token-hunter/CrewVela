//! Resolve development launch configuration from the current checkout.
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

use anyhow::{ensure, Context, Result};
use serde_json::Value;

use super::project_preview::{PreviewConfig, MANIFEST};
use crate::projects::Project;

fn read_project_file(root: &Path, path: &Path, limit: usize) -> Result<Option<Vec<u8>>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    ensure!(metadata.is_file() && path.canonicalize()?.starts_with(root), "启动描述必须是项目内的普通文件");
    let mut bytes = Vec::new();
    File::open(path)?.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= limit, "启动描述文件超过大小限制");
    Ok(Some(bytes))
}

fn package_entries(root: &Path, directory: &Path) -> Result<Vec<PreviewConfig>> {
    let Some(raw) = read_project_file(root, &directory.join("package.json"), 256 * 1024)? else { return Ok(Vec::new()); };
    let metadata: Value = serde_json::from_slice(&raw).context("package.json 格式无效")?;
    let script = ["dev", "start"].into_iter().find(|name| {
        metadata["scripts"][*name].as_str().is_some_and(|value| !value.trim().is_empty())
    });
    let Some(script) = script else { return Ok(Vec::new()); };
    let manager = metadata["packageManager"].as_str().and_then(|name| name.split('@').next());
    let managers = if let Some(manager) = manager {
        ensure!(matches!(manager, "npm" | "pnpm" | "yarn" | "bun"), "项目指定了暂不支持的包管理器");
        vec![manager]
    } else {
        let locks: [(&str, &[&str]); 4] = [
            ("npm", &["package-lock.json", "npm-shrinkwrap.json"]), ("pnpm", &["pnpm-lock.yaml"]),
            ("yarn", &["yarn.lock"]), ("bun", &["bun.lock", "bun.lockb"]),
        ];
        let detect = |dir: &Path| locks.iter().filter_map(|(manager, files)|
            files.iter().any(|file| dir.join(file).is_file()).then_some(*manager)).collect::<Vec<_>>();
        let mut found = detect(directory);
        if found.is_empty() && directory != root { found = detect(root); }
        if found.is_empty() { found.push("npm"); }
        found
    };
    let relative = directory.strip_prefix(root)?;
    let working_directory = if relative.as_os_str().is_empty() { ".".into() } else { relative.to_string_lossy().into_owned() };
    Ok(managers.into_iter().map(|manager| PreviewConfig {
        program: manager.into(), args: vec!["run".into(), script.into()], working_directory: working_directory.clone(), url: None,
    }).collect())
}

fn detect_entries(root: &Path) -> Result<Vec<PreviewConfig>> {
    let root_entries = package_entries(root, root)?;
    if !root_entries.is_empty() { return Ok(root_entries); }
    let mut entries = Vec::new();
    for base in ["apps", "packages", "services", "frontend", "backend", "web", "server"] {
        let directory = root.join(base);
        if !fs::symlink_metadata(&directory).is_ok_and(|metadata| metadata.is_dir()) || !directory.canonicalize()?.starts_with(root) { continue; }
        entries.extend(package_entries(root, &directory)?);
        if !matches!(base, "apps" | "packages" | "services") { continue; }
        for child in fs::read_dir(&directory)?.take(128) {
            let child = child?;
            if child.file_type()?.is_dir() && child.path().canonicalize()?.starts_with(root) {
                entries.extend(package_entries(root, &child.path())?);
            }
        }
    }
    if entries.is_empty() {
        for name in ["README.md", "README.zh-CN.md"] {
            let Some(readme) = read_project_file(root, &root.join(name), 128 * 1024)? else { continue; };
            for (program, file) in [("node", "server.js"), ("python", "app.py"), ("python3", "app.py")] {
                let documented = String::from_utf8_lossy(&readme).lines().any(|line| {
                    let line = line.trim().trim_matches('`').trim_start_matches("$ ");
                    line == format!("{program} {file}")
                });
                let entry = root.join(file);
                if documented && entry.is_file() && entry.canonicalize()?.starts_with(root) {
                    let candidate = PreviewConfig { program: program.into(), args: vec![file.into()], working_directory: ".".into(), url: None };
                    if !entries.contains(&candidate) { entries.push(candidate); }
                }
            }
        }
    }
    entries.sort_by(|a, b| (&a.working_directory, &a.program).cmp(&(&b.working_directory, &b.program)));
    ensure!(entries.len() <= 32, "发现过多启动入口，请让项目 Agent 登记主入口");
    Ok(entries)
}

fn single_entry(mut entries: Vec<PreviewConfig>) -> Result<PreviewConfig> {
    ensure!(entries.len() == 1, "请在项目设置中指定启动命令，或在项目根目录添加 crewvela.launch.json");
    Ok(entries.remove(0))
}

pub(super) fn resolve(project: &Project, recheck: bool) -> Result<(PreviewConfig, bool)> {
    let root = Path::new(&project.path).canonicalize().context("项目目录不可访问")?;
    let manifest = read_project_file(&root, &root.join(MANIFEST), 8192)?;
    let config = match manifest.as_ref() {
        Some(content) => serde_json::from_slice(content).with_context(|| format!("无法读取 {MANIFEST}"))?,
        None => match project.launch.as_ref().filter(|_| !recheck) {
            Some(config) => config.clone(),
            None => single_entry(detect_entries(&root)?)?,
        },
    };
    config.validate(&root)?;
    Ok((config, manifest.is_some()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_launch_detects_manifest_free_workspace_script_and_its_package_manager() {
        let root = std::env::temp_dir().join(format!("crewvela-launch-detect-{}", uuid::Uuid::new_v4()));
        let workspace = root.join("apps/web");
        fs::create_dir_all(&workspace).unwrap();
        fs::write(root.join("package.json"), "{}").unwrap();
        fs::write(root.join("pnpm-lock.yaml"), "lockfileVersion: 9").unwrap();
        fs::write(workspace.join("package.json"), r#"{"scripts":{"test":"test","dev":"vite"}}"#).unwrap();
        let found = detect_entries(&root.canonicalize().unwrap()).unwrap();
        let config = single_entry(found).unwrap();
        assert_eq!(config.program, "pnpm");
        assert_eq!(config.args, ["run", "dev"]);
        assert_eq!(Path::new(&config.working_directory), Path::new("apps/web"));
        fs::remove_dir_all(root).unwrap();
    }
}
