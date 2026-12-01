use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use tauri::Url;

pub(super) const MANIFEST: &str = "crewvela.launch.json";

const PROBE_TIMEOUT: Duration = Duration::from_millis(250);
const START_TIMEOUT: Duration = Duration::from_secs(30);
const LOG_LIMIT: usize = 16_384;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PreviewConfig {
    pub(super) program: String,
    #[serde(default)]
    pub(super) args: Vec<String>,
    pub(super) working_directory: String,
    pub(super) url: Option<String>,
}

impl PreviewConfig {

    pub(crate) fn validate(&self, root: &Path) -> Result<PathBuf> {
        ensure!(
            !self.program.trim().is_empty()
                && self.program.len() <= 512
                && !self.program.chars().any(char::is_control),
            "请填写启动程序，例如 node"
        );
        ensure!(
            self.args.len() <= 40
                && self
                    .args
                    .iter()
                    .all(|arg| arg.len() <= 1024 && !arg.chars().any(char::is_control)),
            "启动参数过多、过长或包含控制字符"
        );
        let relative = Path::new(&self.working_directory);
        ensure!(
            !self.working_directory.is_empty()
                && relative.components().all(|part| match part {
                    Component::CurDir => true,
                    Component::Normal(name) => !name.to_string_lossy().eq_ignore_ascii_case(".git"),
                    _ => false,
                }),
            "工作目录应为项目内的相对目录"
        );
        let root = root.canonicalize().context("项目目录不可访问")?;
        let cwd = root
            .join(relative)
            .canonicalize()
            .context("启动工作目录不存在")?;
        ensure!(
            cwd.is_dir() && cwd.starts_with(&root),
            "工作目录应位于项目目录内"
        );
        if let Some(url) = &self.url {
            local_url(url)?;
        }
        Ok(cwd)
    }

    fn executable(&self, cwd: &Path) -> Result<PathBuf> {
        let path = Path::new(self.program.trim());
        let executable = if path.is_absolute() {
            path.to_path_buf()
        } else if path.components().count() > 1 {
            cwd.join(path)
        } else {
            which::which(path).with_context(|| format!("找不到启动程序 {}", self.program))?
        };
        ensure!(executable.is_file(), "找不到启动程序 {}", self.program);
        Ok(crate::runtime::external_command_path(&executable))
    }
}

fn local_url(raw: &str) -> Result<Url> {
    let url = Url::parse(raw).context("请输入完整的本地 HTTP 地址")?;
    ensure!(
        url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
            && url.username().is_empty()
            && url.password().is_none()
            && url.port() != Some(0),
        "启动地址应为本机 HTTP 地址，例如 http://127.0.0.1:3000/"
    );
    Ok(url)
}

fn local_addresses(url: &Url) -> Vec<SocketAddr> {
    let port = url.port_or_known_default().unwrap_or(80);
    match url.host_str() {
        Some("[::1]") => vec![SocketAddr::new(
            IpAddr::V6(std::net::Ipv6Addr::LOCALHOST),
            port,
        )],
        Some("localhost") => vec![
            SocketAddr::from(([127, 0, 0, 1], port)),
            SocketAddr::new(IpAddr::V6(std::net::Ipv6Addr::LOCALHOST), port),
        ],
        _ => vec![SocketAddr::from(([127, 0, 0, 1], port))],
    }
}

fn readiness(url: &Url) -> Option<u16> {
    let mut stream = local_addresses(url)
        .into_iter()
        .find_map(|addr| TcpStream::connect_timeout(&addr, PROBE_TIMEOUT).ok())?;
    stream.set_write_timeout(Some(PROBE_TIMEOUT)).ok()?;
    let path = match url.query() {
        Some(query) => format!("{}?{query}", url.path()),
        None => url.path().to_owned(),
    };
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\n\r\n",
        url.host_str()?,
        url.port_or_known_default()?
    )
    .ok()?;
    let deadline = Instant::now() + PROBE_TIMEOUT;
    let mut bytes = [0; 512];
    let mut len = 0;
    let line = loop {
        let remaining = deadline.checked_duration_since(Instant::now())?;
        stream.set_read_timeout(Some(remaining)).ok()?;
        let read = stream.read(&mut bytes[len..]).ok()?;
        if read == 0 {
            return None;
        }
        len += read;
        if let Some(end) = bytes[..len].iter().position(|byte| *byte == b'\n') {
            break std::str::from_utf8(&bytes[..end]).ok()?;
        }
    };
    let mut parts = line.split_whitespace();
    parts.next()?.starts_with("HTTP/").then_some(())?;
    parts.next()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_preview_rejects_external_urls_and_directories() {
        assert!(local_url("https://127.0.0.1:3000").is_err());
        assert!(local_url("http://example.com:3000").is_err());
        assert!(local_url("http://localhost:0/").is_err());
        assert!(local_url("http://localhost:4567/app?lang=zh").is_ok());
        let config = PreviewConfig {
            program: "node".into(),
            args: vec![],
            working_directory: "..".into(),
            url: None,
        };
        assert!(config.validate(Path::new(".")).is_err());
    }

    #[test]
    fn local_project_services_run_and_stop_independently() {
        if which::which("node").is_err() { return; }
        let root = std::env::temp_dir().join(format!("crewvela-local-services-{}", uuid::Uuid::new_v4()));
        let script = r#"const response = require('node:fs').readFileSync('marker', 'utf8'); const s = require('node:http').createServer((q,r) => r.end(response)); s.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + s.address().port));"#;
        let registered = |id: &str, cwd: &str| {
            let dir = root.join(id);
            std::fs::create_dir_all(dir.join(cwd)).unwrap();
            std::fs::write(dir.join(cwd).join("marker"), id).unwrap();
            crate::projects::Project {
                id: id.into(), name: id.into(), path: dir.display().to_string(), badge_color: String::new(),
                created_at: 0, updated_at: 0, archived_at: None, last_opened_at: None,
                launch: Some(PreviewConfig { program: "node".into(), args: vec!["-e".into(), script.into()],
                    working_directory: cwd.into(), url: None }),

            }
        };
        let first = registered("converter", "apps/web");
        let second = registered("media", "server");
        let services = LocalProjectServices::default();
        {
            let mut values = services.instances.lock().unwrap();
            LocalProjectServices::start_locked(&mut values, &first, false).unwrap();
            LocalProjectServices::start_locked(&mut values, &second, false).unwrap();
        }
        let await_url = |id: &str| {
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                let status = services.status(id);
                if let Some(url) = status.url { break url; }
                assert!(Instant::now() < deadline, "{id}: {:?} {:?}", status.error, status.logs);
                std::thread::sleep(Duration::from_millis(25));
            }
        };
        let first_url = await_url(&first.id);
        let second_url = await_url(&second.id);
        assert_ne!(first_url, second_url);
        assert_eq!(services.stop(&first.id).state, "idle");
        assert_eq!(readiness(&local_url(&first_url).unwrap()), None);
        assert_eq!(readiness(&local_url(&second_url).unwrap()), Some(200));
        services.stop_all().unwrap();
        assert_eq!(readiness(&local_url(&second_url).unwrap()), None);
        std::fs::remove_dir_all(&root).unwrap();
    }

    struct GitFixture;
    impl GitFixture {

    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviewStatus {
    state: &'static str,
    url: Option<String>,
    error: Option<String>,
    logs: Option<String>,
}

impl Default for PreviewStatus {
    fn default() -> Self {
        Self {
            state: "idle",
            url: None,
            error: None,
            logs: None,
        }
    }
}

#[derive(Default)]
struct Output {
    tail: VecDeque<u8>,
    discovered_url: Option<Url>,
}

fn capture(reader: impl Read + Send + 'static, output: Arc<Mutex<Output>>, discover_url: bool) {
    std::thread::spawn(move || {
        let mut reader = reader;
        let mut buffer = [0; 2048];
        let mut pending = Vec::new();
        while let Ok(n) = reader.read(&mut buffer) {
            if n == 0 {
                break;
            }
            let mut output = output.lock().unwrap();
            output.tail.extend(&buffer[..n]);
            let extra = output.tail.len().saturating_sub(LOG_LIMIT);
            output.tail.drain(..extra);
            if discover_url && output.discovered_url.is_none() {
                pending.extend_from_slice(&buffer[..n]);
                let end = pending
                    .iter()
                    .rposition(|byte| byte.is_ascii_whitespace())
                    .map_or(0, |pos| pos + 1);
                output.discovered_url = String::from_utf8_lossy(&pending[..end])
                    .split_whitespace()
                    .filter_map(|word| local_url(word).ok())
                    .find(|url| url.port().is_some());
                pending.drain(..end);
                if pending.len() > 2048 {
                    pending.clear();
                }
            }
        }
    });
}

struct PreviewProcess {
    child: Child,
    _ownership: crate::acp::ProcessIdentityGuard,

}

struct Instance {
    process: Option<PreviewProcess>,
    output: Arc<Mutex<Output>>,
    fixed_url: Option<Url>,
    status: PreviewStatus,
    started: Instant,
    last_http_status: Option<u16>,
    dynamic_port: bool,
}

impl Instance {
    fn launch(config: &PreviewConfig, root: &Path, dynamic_port: bool) -> Result<Self> {
        let cwd = config.validate(root)?;
        let fixed_url = config.url.as_deref().map(local_url).transpose()?;
        if let Some(url) = &fixed_url {
            ensure!(
                !local_addresses(url).into_iter()
                    .any(|addr| TcpStream::connect_timeout(&addr, PROBE_TIMEOUT).is_ok()),
                "启动端口已被占用，请停止原服务或修改启动配置"
            );
        }
        let executable = config.executable(&cwd)?;
        let mut command = crate::runtime::command_for_path(&executable);
        command.args(&config.args).current_dir(crate::runtime::external_command_path(&cwd))
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if fixed_url.is_none() && dynamic_port {
            command.env("PORT", "0");
        }
        let (mut child, ownership) =
            crate::acp::spawn_owned_command(&mut command).context("启动项目失败")?;
        let output = Arc::new(Mutex::new(Output::default()));
        capture(child.stdout.take().expect("piped stdout"), output.clone(), fixed_url.is_none());
        capture(child.stderr.take().expect("piped stderr"), output.clone(), false);
        Ok(Self {
            process: Some(PreviewProcess { child, _ownership: ownership }),
            output, fixed_url,
            status: PreviewStatus { state: "starting", ..Default::default() },
            started: Instant::now(), last_http_status: None, dynamic_port,
        })
    }

    fn status(&self, logs: bool) -> PreviewStatus {
        let mut status = self.status.clone();
        if logs {
            let bytes: Vec<_> = self.output.lock().unwrap().tail.iter().copied().collect();
            status.logs = Some(String::from_utf8_lossy(&bytes).into_owned());
        }
        status
    }

    fn finish(&mut self, error: Option<String>) {
        if let Some(process) = &mut self.process {
            if let Err(reason) = crate::acp::stop_child_checked(&mut process.child) {
                let previous = error.as_deref().unwrap_or("停止项目失败");
                self.status = PreviewStatus {
                    state: "stopFailed",
                    error: Some(format!("{previous}。{reason:#}")),
                    ..Default::default()
                };
                return;
            }
        }
        self.process = None;
        self.status = PreviewStatus {
            state: if error.is_some() { "failed" } else { "idle" },
            error,
            ..Default::default()
        };
    }

    fn poll(&mut self) -> bool {
        let Some(process) = self.process.as_mut() else {
            return false;
        };
        if self.status.state == "stopFailed" {
            return false;
        }
        match process.child.try_wait() {
            Ok(Some(exit)) if !self.dynamic_port && self.fixed_url.is_none() && exit.success() => {
                self.finish(None);
                if self.status.state == "idle" { self.status.state = "completed"; }
                return false;
            }
            Ok(Some(exit)) => {
                self.finish(Some(format!("项目进程已退出（{exit}）")));
                return false;
            }
            Err(error) => {
                self.finish(Some(format!("无法检查项目进程：{error}")));
                return false;
            }
            Ok(None) => {}
        }
        if self.fixed_url.is_none() && !self.dynamic_port {
            self.status.state = "running";
            if self.status.url.is_none() {
                let url = self.output.lock().unwrap().discovered_url.clone();
                if let Some(url) = url.filter(|url| readiness(url).is_some_and(|code| (200..400).contains(&code))) {
                    self.status.url = Some(url.into());
                }
            }
            return true;
        }
        if self.status.state == "running" {
            return true;
        }
        let url = self
            .fixed_url
            .clone()
            .or_else(|| self.output.lock().unwrap().discovered_url.clone());
        if let Some(url) = url {
            self.last_http_status = readiness(&url).or(self.last_http_status);
            if self
                .last_http_status
                .is_some_and(|code| (200..400).contains(&code))
            {
                self.status = PreviewStatus {
                    state: "running",
                    url: Some(url.into()),
                    ..Default::default()
                };
                return true;
            }
        }
        if self.started.elapsed() >= START_TIMEOUT {
            let detail = self
                .last_http_status
                .map_or("未收到成功的 HTTP 响应".into(), |code| {
                    format!("页面返回 HTTP {code}")
                });
            self.finish(Some(format!("启动超时：{detail}。")));
            return false;
        }
        true
    }
}

impl Drop for Instance {
    fn drop(&mut self) {
        if let Some(process) = &mut self.process {
            let _ = crate::acp::stop_child_checked(&mut process.child);
        }
    }
}

#[derive(Clone, Default)]
pub(crate) struct LocalProjectServices {
    instances: Arc<Mutex<HashMap<String, Arc<Mutex<Instance>>>>>,
    preparing: Arc<Mutex<HashSet<String>>>,
}

struct PreparingProject<'a>(&'a Mutex<HashSet<String>>, &'a str);
impl Drop for PreparingProject<'_> {
    fn drop(&mut self) { self.0.lock().unwrap().remove(self.1); }
}

impl LocalProjectServices {
    pub(crate) fn start(&self, id: &str, recheck: bool) -> Result<PreviewStatus> {
        self.start_at(&crate::projects::projects_path()?, id, recheck)
    }

    fn start_at(&self, projects_file: &Path, id: &str, recheck: bool) -> Result<PreviewStatus> {
        let reservation = {
            let mut preparing = self.preparing.lock().unwrap();
            let instances = self.instances.lock().unwrap();
            if let Some(entry) = instances.get(id) {
                let entry = entry.lock().unwrap();
                if entry.process.is_some() { return Ok(entry.status(false)); }
            }
            ensure!(preparing.insert(id.into()), "正在识别本项目的启动方式");
            PreparingProject(&self.preparing, id)
        };
        let mut project = crate::projects::get_at(projects_file, id)?.context("找不到本地项目")?;
        ensure!(project.archived_at.is_none(), "请先恢复已归档的项目");
        let (config, from_manifest) = super::project_launch::resolve(&project, recheck)?;
        let mut instances = self.instances.lock().unwrap();
        if project.launch.as_ref() != Some(&config) {
            project = crate::projects::edit_at(projects_file, id, crate::projects::ProjectEdit::Launch { config: Some(config) })?;
        }
        let result = Self::start_locked(&mut instances, &project, from_manifest);
        drop(instances);
        drop(reservation);
        result
    }

    fn start_locked(instances: &mut HashMap<String, Arc<Mutex<Instance>>>, project: &crate::projects::Project, dynamic_port: bool) -> Result<PreviewStatus> {
        ensure!(project.archived_at.is_none(), "请先恢复已归档的项目");
        if let Some(entry) = instances.get(&project.id) {
            let entry = entry.lock().unwrap();
            if entry.process.is_some() { return Ok(entry.status(false)); }
        }
        let config = project.launch.as_ref().context("请先保存启动配置")?;
        let entry = Arc::new(Mutex::new(Instance::launch(config, Path::new(&project.path), dynamic_port)?));
        let status = entry.lock().unwrap().status(false);
        let observer = Arc::downgrade(&entry);
        instances.insert(project.id.clone(), entry);
        std::thread::spawn(move || {
            while let Some(entry) = observer.upgrade() {
                if !entry.lock().unwrap().poll() { break; }
                drop(entry);
                std::thread::sleep(Duration::from_millis(300));
            }
        });
        Ok(status)
    }

    pub(crate) fn statuses(&self) -> HashMap<String, PreviewStatus> {
        self.instances.lock().unwrap().iter()
            .map(|(id, entry)| (id.clone(), entry.lock().unwrap().status(false)))
            .collect()
    }

    #[cfg(any(windows, target_os = "macos"))]
    pub(crate) fn has_active_services(&self) -> bool {
        self.instances.lock().unwrap().values()
            .any(|entry| matches!(entry.lock().unwrap().status.state, "starting" | "running"))
    }

    pub(crate) fn status(&self, id: &str) -> PreviewStatus {
        self.instances.lock().unwrap().get(id)
            .map_or_else(PreviewStatus::default, |entry| entry.lock().unwrap().status(true))
    }

    pub(crate) fn stop(&self, id: &str) -> PreviewStatus {
        self.instances.lock().unwrap().get(id).map_or_else(PreviewStatus::default, |entry| {
            let mut entry = entry.lock().unwrap();
            entry.finish(None);
            entry.status(false)
        })
    }

    pub(crate) fn edit(&self, id: &str, edit: crate::projects::ProjectEdit) -> Result<crate::projects::Project> {
        use crate::projects::ProjectEdit;
        let affects_launch = matches!(edit, ProjectEdit::Directory { .. } | ProjectEdit::Archive { .. } | ProjectEdit::Launch { .. });
        let preparing = self.preparing.lock().unwrap();
        ensure!(!preparing.contains(id) || matches!(edit, ProjectEdit::Opened), "请等待本项目完成启动识别");
        let mut instances = self.instances.lock().unwrap();
        if affects_launch {
            ensure!(instances.get(id).is_none_or(|entry| entry.lock().unwrap().process.is_none()),
                "请先停止本项目的开发服务");
        }
        let result = crate::projects::edit(id, edit)?;
        if affects_launch { instances.remove(id); }
        Ok(result)
    }

    pub(crate) fn delete(&self, id: &str) -> Result<()> {
        let preparing = self.preparing.lock().unwrap();
        ensure!(!preparing.contains(id), "请等待本项目完成启动识别");
        let mut instances = self.instances.lock().unwrap();
        ensure!(instances.get(id).is_none_or(|entry| entry.lock().unwrap().process.is_none()),
            "请先停止本项目的开发服务");
        crate::projects::delete(id)?;
        instances.remove(id);
        Ok(())
    }

    pub(crate) fn stop_all(&self) -> Result<()> {
        for (id, entry) in self.instances.lock().unwrap().iter() {
            let mut entry = entry.lock().unwrap();
            if entry.process.is_none() { continue; }
            entry.finish(None);
            ensure!(entry.process.is_none(), "项目 {id}：{}", entry.status.error.as_deref().unwrap_or("停止开发服务失败"));
        }
        Ok(())
    }
}
