use super::{
    active_recipient, drivers, identifier, load, validate_auto_reply, BotStore, Kind, MemoryScope,
    Settings,
};
use crate::bots::connectors::{persist_settings, valid_setting};
use anyhow::{ensure, Context, Result};
use rusqlite::TransactionBehavior;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::atomic::AtomicBool, time::Duration};
use tauri::State;
use uuid::Uuid;

fn read_as_bot(store: &BotStore, profile: &str, args: &[&str]) -> Result<Value> {
    ensure!(identifier(profile, 80), "飞书账号配置名称无效");
    let args = ["--profile", profile].into_iter().chain(args.iter().copied()).chain(["--as", "bot"])
        .map(str::to_owned).collect::<Vec<_>>();
    drivers::run_in(store, Kind::Feishu, &args, None, &AtomicBool::new(false), None, Duration::from_secs(12))
}

pub(super) fn bot_open_id(store: &BotStore, profile: &str) -> Result<String> {
    let result = read_as_bot(store, profile, &["api", "GET", "/open-apis/bot/v3/info"])?;
    parse_bot_open_id(&result).map(str::to_owned)
}

fn parse_bot_open_id(result: &Value) -> Result<&str> {
    let id = if result["ok"] == true && result["identity"] == "bot" {
        result.pointer("/data/open_id")
    } else if result["code"] == 0 {
        result.pointer("/bot/open_id")
    } else {
        None
    };
    id.and_then(Value::as_str)
        .filter(|id| id.starts_with("ou_") && identifier(id, 128))
        .context("无法获取飞书机器人的身份")
}

pub(super) fn require_mentions_cli(store: &BotStore) -> Result<()> {
    let mut command = drivers::command(store, Kind::Feishu)?;
    command.arg("--version");
    let version = crate::title_summary::run_cli_with_timeout(command, None, Duration::from_secs(8), 4096, "飞书 CLI 版本检查")?;
    let output = String::from_utf8_lossy(&version.stdout);
    let supported = output.split_whitespace().last().and_then(|word| semver::Version::parse(word.trim_start_matches('v')).ok())
        .is_some_and(|number| number >= semver::Version::new(1, 0, 69));
    ensure!(version.status.success() && supported, "自动识别发送者需要 lark-cli 1.0.69 或更新版本，请更新飞书 CLI 后重试");
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) struct Chat {
    chat_id: String,
    name: String,
    #[serde(default, skip_serializing)]
    chat_mode: String,
    #[serde(default, skip_serializing)]
    chat_status: String,
}

#[tauri::command]
pub(crate) async fn list_feishu_im_chats(profile: String, store: State<'_, BotStore>) -> Result<Vec<Chat>, String> {
    let store = BotStore::new(store.path.clone());
    crate::blocking_command(move || {
        (|| -> Result<Vec<Chat>> {
            let mut chats = Vec::new();
            let mut token = String::new();
            for _ in 0..10 {
                let mut args = vec!["im", "+chat-list", "--page-size", "100"];
                if !token.is_empty() { args.extend(["--page-token", token.as_str()]); }
                let mut result = read_as_bot(&store, &profile, &args)?;
                let page: Vec<Chat> = serde_json::from_value(result["data"]["chats"].take())
                    .context("无法读取飞书群列表")?;
                chats.extend(page.into_iter().filter(|chat| chat.chat_id.starts_with("oc_")
                    && identifier(&chat.chat_id, 128) && !chat.name.trim().is_empty()
                    && matches!(chat.chat_mode.as_str(), "group" | "topic")
                    && !matches!(chat.chat_status.as_str(), "dissolved" | "dissolved_save")));
                if result["data"]["has_more"] != true { break; }
                let Some(next) = result["data"]["page_token"].as_str().filter(|value| !value.is_empty() && *value != token) else { break; };
                token = next.to_owned();
            }
            Ok(chats)
        })().map_err(crate::to_err)
    }).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Destination {
    scope: MemoryScope,
    name: String,
    can_reply: bool,
    binding: Option<Binding>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Binding {
    revision: Uuid,
    profile: String,
    target: String,
    sender_id: String,
    auto_reply: bool,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Profile {
    name: String,
    active: bool,
    #[serde(default, rename = "tokenStatus")]
    token_status: Option<String>,
}

#[tauri::command]
pub(crate) async fn list_feishu_im_profiles(
    store: State<'_, BotStore>,
) -> Result<Vec<Profile>, String> {
    let store = BotStore::new(store.path.clone());
    crate::blocking_command(move || {
        (|| -> Result<Vec<Profile>> {
            let args = ["profile".into(), "list".into()];
            let output = drivers::run_in(
                &store,
                Kind::Feishu,
                &args,
                None,
                &AtomicBool::new(false),
                None,
                Duration::from_secs(12),
            )?;
            let mut profiles: Vec<Profile> =
                serde_json::from_value(output).context("无法读取飞书 CLI 的账号列表")?;
            profiles.retain(|profile| identifier(&profile.name, 80));
            Ok(profiles)
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_feishu_im_destinations(
    store: State<'_, BotStore>,
) -> Result<Vec<Destination>, String> {
    let store = BotStore::new(store.path.clone());
    crate::blocking_command(move || {
        (|| -> Result<Vec<Destination>> {
            let workspace = store.workspace()?;
            let db = store.connect()?;
            let bots = workspace
                .profiles
                .into_iter()
                .filter_map(|bot| bot.id.map(|id| (MemoryScope::Bot { id }, bot.name)));
            let groups = workspace
                .groups
                .into_iter()
                .filter(|group| !group.archived)
                .filter_map(|group| group.id.map(|id| (MemoryScope::Group { id }, group.name)));
            bots.chain(groups)
                .map(|(scope, name)| {
                    let binding = load(&db, scope, Kind::Feishu)?.map(|config| Binding {
                        revision: config.id,
                        profile: config.settings.profile,
                        target: config.settings.target,
                        sender_id: config.settings.sender_id,
                        auto_reply: config.settings.auto_reply,
                    });
                    Ok(Destination {
                        scope,
                        name,
                        can_reply: active_recipient(&db, scope)?.is_some(),
                        binding,
                    })
                })
                .collect()
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Setup {
    scope: MemoryScope,
    revision: Option<Uuid>,
    profile: String,
    target: String,
    sender_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AccountSetup {
    scope: MemoryScope,
    revision: Option<Uuid>,
    profile: String,
    target: String,
}

#[tauri::command]
pub(crate) async fn save_feishu_im_account_binding(
    setup: AccountSetup, store: State<'_, BotStore>,
) -> Result<Binding, String> {
    let store = BotStore::new(store.path.clone());
    crate::blocking_command(move || {
        (|| -> Result<Binding> {
            let sender_id = super::onboarding::authorized_account(&store, &setup.profile)?.sender_id
                .context("请先授权当前飞书账号")?;
            save(&store, Setup { scope: setup.scope, revision: setup.revision,
                profile: setup.profile, target: setup.target, sender_id }, |settings| check_group(&store, settings))
        })().map_err(crate::to_err)
    }).await
}

#[tauri::command]
pub(crate) async fn save_feishu_im_binding(
    setup: Setup,
    store: State<'_, BotStore>,
) -> Result<Binding, String> {
    let store = BotStore::new(store.path.clone());
    crate::blocking_command(move || {
        save(&store, setup, |settings| check_group(&store, settings)).map_err(crate::to_err)
    })
    .await
}

fn save(
    store: &BotStore,
    setup: Setup,
    verify: impl FnOnce(&Settings) -> Result<()>,
) -> Result<Binding> {
    let mut settings = Settings {
        profile: setup.profile.trim().into(),
        target: setup.target.trim().into(),
        sender_id: setup.sender_id.trim().into(),
        listen: true,
        auto_reply: true,
        ..Settings::default()
    };
    valid_setting(Kind::Feishu, &settings)?;
    let mut db = store.connect()?;
    validate_auto_reply(&db, setup.scope, &settings)?;
    verify(&settings)?;
    let transaction = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let previous = load(&transaction, setup.scope, Kind::Feishu)?;
    ensure!(
        previous.as_ref().map(|config| config.id) == setup.revision,
        "飞书绑定已在其他位置修改，请重新读取后再保存"
    );
    validate_auto_reply(&transaction, setup.scope, &settings)?;
    settings.allow_actions = previous.as_ref().is_some_and(|config| {
        config.settings.allow_actions
            && config.settings.profile == settings.profile
            && config.settings.target == settings.target
    });
    let revision = persist_settings(
        &transaction,
        setup.scope,
        Kind::Feishu,
        previous.as_ref(),
        &settings,
        None,
    )?;
    transaction.commit()?;
    Ok(Binding {
        revision,
        profile: settings.profile,
        target: settings.target,
        sender_id: settings.sender_id,
        auto_reply: settings.auto_reply,
    })
}

pub(super) fn check_group(store: &BotStore, settings: &Settings) -> Result<()> {
    let mut command = drivers::command(store, Kind::Feishu)?;
    let params = json!({ "chat_id": settings.target }).to_string();
    command
        .args([
            "--profile",
            &settings.profile,
            "im",
            "chats",
            "get",
            "--as",
            "bot",
            "--params",
            &params,
        ])
        .env("NO_COLOR", "1");
    let output = crate::title_summary::run_cli_with_timeout(
        command,
        None,
        Duration::from_secs(15),
        256 * 1024,
        "飞书群验证",
    )
    .context("飞书群验证请求失败，请检查账号与网络后重试")?;
    validate_group_response(&output.stdout, &output.stderr, output.status.success())
}

fn cli_json(bytes: &[u8]) -> Option<Value> {
    let text = std::str::from_utf8(bytes)
        .ok()?
        .trim_start_matches('\u{feff}')
        .trim();
    let start = text
        .match_indices('{')
        .map(|(index, _)| index)
        .find(|&index| index == 0 || text.as_bytes().get(index - 1) == Some(&b'\n'))?;
    serde_json::from_str(&text[start..]).ok()
}

fn validate_group_response(stdout: &[u8], stderr: &[u8], success: bool) -> Result<()> {
    let result = if success {
        cli_json(stdout)
    } else {
        cli_json(stderr).or_else(|| cli_json(stdout))
    }
    .context("未能读取飞书群验证结果，请检查连接状态")?;
    let code = result["error"]["code"]
        .as_i64()
        .or_else(|| result["code"].as_i64());
    if !success || result["ok"] == false || code.is_some_and(|code| code != 0) {
        match code {
            Some(232006) => anyhow::bail!("飞书群 ID 无效，请从目标群重新获取"),
            Some(232011) => anyhow::bail!("飞书机器人尚未加入该群，请在群设置中添加机器人后重试"),
            Some(232010) => anyhow::bail!("飞书机器人和目标群不在同一组织，请检查账号和群 ID"),
            Some(232025) => anyhow::bail!("飞书应用尚未启用机器人能力"),
            _ => anyhow::bail!("飞书机器人无法读取群信息，请检查是否已入群及群信息读取权限"),
        }
    }
    ensure!(
        (code == Some(0) && result.get("ok").is_none())
            || (result["ok"] == true && result["identity"] == "bot"),
        "未能确认飞书机器人可以读取这个群"
    );
    let chat = &result["data"];
    match chat["chat_mode"].as_str() {
        Some("p2p") => anyhow::bail!("这个 ID 是飞书单聊，请填写已添加机器人的飞书群 ID"),
        Some("group" | "topic") => {}
        _ => anyhow::bail!("无法确认该会话的群聊类型，请检查飞书群 ID"),
    }
    ensure!(
        chat["chat_status"] != "dissolved" && chat["chat_status"] != "dissolved_save",
        "该飞书群已解散，请更换群 ID"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_bot_identity_from_current_and_legacy_cli_output() {
        let legacy = json!({"code": 0, "bot": {"open_id": "ou_test"}});
        let current = json!({"ok": true, "identity": "bot", "data": {"open_id": "ou_test"}});
        assert_eq!(parse_bot_open_id(&legacy).unwrap(), "ou_test");
        assert_eq!(parse_bot_open_id(&current).unwrap(), "ou_test");
        assert!(parse_bot_open_id(&json!({"ok": true, "identity": "user", "data": {"open_id": "ou_other"}})).is_err());
    }

    #[test]
    fn distinguishes_feishu_raw_group_success_private_chat_and_bot_membership() {
        let group =
            br#"{"code":0,"msg":"success","data":{"chat_mode":"group","chat_status":"normal"}}"#;
        let topic = br#"{"ok":true,"identity":"bot","data":{"chat_mode":"topic"}}"#;
        let private =
            br#"{"code":0,"msg":"success","data":{"chat_mode":"p2p","chat_status":"normal"}}"#;
        let missing_bot = b"[lark-cli] warning\r\n{\n\"ok\":false,\"identity\":\"bot\",\"error\":{\"code\":232011}}";
        assert!(validate_group_response(group, &[], true).is_ok());
        assert!(validate_group_response(topic, &[], true).is_ok());
        assert!(validate_group_response(private, &[], true)
            .unwrap_err()
            .to_string()
            .contains("单聊"));
        assert!(validate_group_response(&[], missing_bot, false)
            .unwrap_err()
            .to_string()
            .contains("尚未加入"));
        let wrong_identity =
            br#"{"ok":true,"identity":"user","code":0,"data":{"chat_mode":"group"}}"#;
        assert!(validate_group_response(wrong_identity, &[], true).is_err());
        let failed = br#"{"code":99991672,"data":{"chat_mode":"group"}}"#;
        assert!(validate_group_response(failed, &[], true).is_err());
    }

    #[test]
    fn verifies_before_saving_and_does_not_transfer_group_write_permissions() {
        let root = tempfile::tempdir().unwrap();
        let store = BotStore::new(root.path().join("bots.db"));
        let mut draft = crate::bots::templates().remove(0);
        draft.directory = Some(root.path().to_owned());
        let scope = MemoryScope::Bot {
            id: store.save_profile(draft).unwrap().id.unwrap(),
        };
        let db = store.connect().unwrap();
        let previous = Settings {
            profile: "work".into(),
            target: "oc_previous".into(),
            allow_actions: true,
            ..Settings::default()
        };
        let revision = persist_settings(&db, scope, Kind::Feishu, None, &previous, None).unwrap();
        let setup = |target: &str| Setup {
            scope,
            revision: Some(revision),
            profile: "work".into(),
            target: target.into(),
            sender_id: "ou_allowed".into(),
        };
        assert!(save(&store, setup("oc_denied"), |_| anyhow::bail!("无法访问")).is_err());
        assert_eq!(
            load(&db, scope, Kind::Feishu).unwrap().unwrap().id,
            revision
        );

        let binding = save(&store, setup("oc_new"), |settings| {
            assert_eq!(settings.target, "oc_new");
            Ok(())
        })
        .unwrap();
        let saved = load(&db, scope, Kind::Feishu).unwrap().unwrap();
        assert_ne!(binding.revision, revision);
        assert!(saved.settings.listen && saved.settings.auto_reply);
        assert!(!saved.settings.allow_actions);
        assert!(save(&store, setup("oc_stale"), |_| Ok(())).is_err());
        assert_eq!(
            load(&db, scope, Kind::Feishu)
                .unwrap()
                .unwrap()
                .settings
                .target,
            "oc_new"
        );
    }
}
