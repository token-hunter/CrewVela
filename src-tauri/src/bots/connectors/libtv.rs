use super::{drivers, BotStore, Kind};
use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::{path::Path, process::Command, sync::{atomic::AtomicBool, Mutex}, time::Duration};
use tauri::State;
use uuid::Uuid;

pub(super) fn system_command() -> Result<Command> {
    let name = if cfg!(windows) { "libtv.exe" } else { "libtv" };
    let path = dirs::home_dir()
        .map(|home| home.join(".libtv").join(name))
        .filter(|path| path.is_file())
        .or_else(|| which::which(name).ok())
        .context("找不到 LibTV CLI，请先安装")?;
    Ok(Command::new(crate::runtime::external_command_path(&path)))
}

pub(super) fn canvas_id(value: &str) -> Result<Uuid> {
    let id = Uuid::parse_str(value).ok().or_else(|| {
        let url = reqwest::Url::parse(value).ok()?;
        if url.origin().ascii_serialization() != "https://www.liblib.tv" || url.path() != "/canvas"
            || !url.username().is_empty() || url.password().is_some() {
            return None;
        }
        let mut ids = url.query_pairs().filter(|(key, _)| key == "projectId");
        let (_, id) = ids.next()?;
        ids.next().is_none().then(|| Uuid::parse_str(&id).ok()).flatten()
    }).filter(|id| !id.is_nil()).context("请输入 LibTV 画布链接或 UUID")?;
    Ok(id)
}

pub(super) fn use_browser_credentials(command: &mut Command) {
    command.env_remove("LIBTV_TOKEN").env_remove("LIBTV_DEBUG");
}

pub(super) fn logged_in(store: &BotStore) -> Result<bool> {
    let status = drivers::run(store, Kind::Libtv, &["status".into()], None, &AtomicBool::new(false))?;
    Ok(status.pointer("/auth/loggedIn").and_then(Value::as_bool) == Some(true))
}

pub(super) fn probe(store: &BotStore, target: &str) -> Result<()> {
    let args = if target.is_empty() {
        vec!["project".into(), "list".into(), "--page-size".into(), "1".into()]
    } else {
        vec!["project".into(), canvas_id(target)?.to_string()]
    };
    drivers::run(store, Kind::Libtv, &args, None, &AtomicBool::new(false)).map(|_| ())
}

pub(super) fn generate(store: &BotStore, args: &[String], directory: &Path) -> Result<bool> {
    let mut command = drivers::command(store, Kind::Libtv)?;
    use_browser_credentials(&mut command);
    command.args(args).current_dir(directory);
    let output = crate::title_summary::run_cli_to_completion(command, 1_048_576, "LibTV 生成")?;
    let result: Value = serde_json::from_slice(&output.stdout).context("LibTV 未返回生成终态")?;
    generation_completed(output.status.success(), &result)
}

fn generation_completed(exit_success: bool, result: &Value) -> Result<bool> {
    match result.get("status").and_then(Value::as_u64) {
        Some(2) if exit_success && result["ok"] != false => Ok(true),
        Some(3 | 4) => Ok(false),
        _ => anyhow::bail!("无法确认 LibTV 生成结果，请查看画布"),
    }
}

static LOGIN: Mutex<()> = Mutex::new(());

#[tauri::command]
pub(crate) async fn login_bot_libtv_connector(store: State<'_, BotStore>) -> Result<(), String> {
    let path = store.path.clone();
    crate::blocking_command(move || (|| -> Result<()> {
        let _guard = LOGIN.try_lock().map_err(|_| anyhow::anyhow!("已有一个 LibTV 登录正在等待浏览器授权"))?;
        let store = BotStore::new(path);
        let mut command = drivers::command(&store, Kind::Libtv)?;
        use_browser_credentials(&mut command);
        command.args(["login", "web", "--open"]);
        let output = crate::title_summary::run_cli_until_cancelled(command, None, Duration::from_secs(300), 16_384, "LibTV 登录", None)?;
        ensure!(output.status.success() && logged_in(&store)?, "LibTV 登录未完成，请重试");
        Ok(())
    })().map_err(crate::to_err)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn canvas_binding_accepts_only_an_id_or_the_official_canvas_url() {
        let id = Uuid::new_v4();
        assert_eq!(canvas_id(&id.to_string()).unwrap(), id);
        assert_eq!(canvas_id(&format!("https://www.liblib.tv/canvas?projectId={id}")).unwrap(), id);
        assert!(canvas_id(&format!("https://example.com/canvas?projectId={id}")).is_err());
        assert!(canvas_id(&format!("https://www.liblib.tv/canvas?projectId={id}&projectId={id}")).is_err());
        assert!(canvas_id(&Uuid::nil().to_string()).is_err());
    }

    #[test]
    fn only_confirmed_libtv_terminal_status_completes_a_generation() {
        assert!(generation_completed(true, &json!({"status": 2, "ok": true})).unwrap());
        assert!(!generation_completed(false, &json!({"status": 3})).unwrap());
        assert!(!generation_completed(false, &json!({"status": 4})).unwrap());
        assert!(generation_completed(true, &json!({"taskId": "pending"})).is_err());
        assert!(generation_completed(false, &json!({"status": 2})).is_err());
    }
}
