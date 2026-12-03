use super::*;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;

const MAX_FILE_BYTES: u64 = 512 * 1024;
pub(super) const CONTEXT_CHARS: usize = 1600;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileWatch {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<FileField>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct FileField {
    pub key: String,
    pub expected: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub(super) struct WatchState {
    observed: Option<String>,
    pub(super) pending: Option<Change>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Change {
    pub(super) id: String,
    context: String,
}

pub(super) struct Observation {
    fingerprint: String,
    matches: bool,
}

impl FileWatch {
    pub(super) fn validate(&self) -> Result<()> {
        anyhow::ensure!(
            Path::new(&self.path).is_absolute()
                && self.path.chars().count() <= 800
                && !self.path.chars().any(char::is_control),
            "监控文件需要本地绝对路径（最多 800 字）"
        );
        #[cfg(windows)]
        {
            // File polling must not open named pipes, devices or UNC shares.
            let path = self.path.replace('/', "\\");
            let drive = path.as_bytes();
            anyhow::ensure!(
                drive.len() >= 3
                    && drive[0].is_ascii_alphabetic()
                    && drive[1] == b':'
                    && drive[2] == b'\\'
                    && !path[2..].contains(':'),
                "监控文件需要本地磁盘路径"
            );
        }
        if let Some(field) = &self.field {
            anyhow::ensure!(
                field.key.chars().count() <= 160
                    && field.key.split('.').all(|key| !key.is_empty()
                        && key
                            .chars()
                            .all(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '-'))),
                "请输入 JSON 字段名，嵌套字段用点分隔"
            );
            anyhow::ensure!(
                (1..=160).contains(&field.expected.chars().count())
                    && !field.expected.chars().any(char::is_control),
                "请填写 JSON 字段的目标值（最多 160 字）"
            );
        }
        Ok(())
    }

    pub(super) fn read(&self) -> Result<Observation> {
        self.validate()?;
        let path = Path::new(&self.path);
        let link = std::fs::symlink_metadata(path).context("无法读取监控文件")?;
        anyhow::ensure!(
            link.is_file() && !link.file_type().is_symlink(),
            "请选择普通文件"
        );
        let file = std::fs::File::open(path).context("无法打开监控文件")?;
        let before = file.metadata()?;
        anyhow::ensure!(
            before.is_file() && before.len() <= MAX_FILE_BYTES,
            "监控文件须为不超过 512 KiB 的普通文件"
        );
        let mut bytes = Vec::new();
        (&file)
            .take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .context("读取监控文件失败")?;
        let after = std::fs::metadata(path).context("监控文件正在替换")?;
        anyhow::ensure!(
            bytes.len() as u64 == before.len()
                && before.len() == after.len()
                && before.modified().ok() == after.modified().ok(),
            "监控文件正在写入，请等下一次检查"
        );
        let (fingerprint, matches) = if let Some(field) = &self.field {
            let value: serde_json::Value =
                serde_json::from_slice(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes))
                    .context("监控文件不是有效的 JSON")?;
            let selected = field
                .key
                .split('.')
                .try_fold(&value, |value, key| value.as_object()?.get(key))
                .context("监控文件中找不到指定的 JSON 字段")?;
            anyhow::ensure!(
                selected.is_string()
                    || selected.is_number()
                    || selected.is_boolean()
                    || selected.is_null(),
                "监控字段应为字符串、数字、布尔值或 null"
            );
            let encoded = selected.to_string();
            let matches = selected.as_str().unwrap_or(&encoded) == field.expected;
            (Sha256::digest(encoded.as_bytes()), matches)
        } else {
            (Sha256::digest(&bytes), true)
        };
        Ok(Observation {
            fingerprint: format!("{fingerprint:x}"),
            matches,
        })
    }
}

impl WatchState {
    pub(super) fn record(
        &mut self,
        spec: &FileWatch,
        observed: Observation,
    ) -> Option<&'static str> {
        let previous = self.observed.replace(observed.fingerprint.clone());
        let Some(previous) = previous else {
            return Some("已记录首次检查作为基准，本轮未启动 Agent");
        };
        if previous == observed.fingerprint {
            return Some("未发现变化，本轮未启动 Agent");
        }
        if !observed.matches {
            return Some("监控值未达到目标值，本轮未启动 Agent");
        }
        let change = if let Some(field) = &spec.field {
            format!(
                "检测时，JSON 字段 {} 已变为目标值 {}。",
                field.key, field.expected
            )
        } else {
            format!(
                "检测到内容变化。SHA-256 {} → {}。",
                previous, observed.fingerprint
            )
        };
        self.pending = Some(Change {
            id: uuid::Uuid::new_v4().to_string(),
            context: format!("监控文件：{}\n{change}", spec.path),
        });
        None
    }

    pub(super) fn consume(item: &mut Automation, id: Option<&str>) {
        let Some(state) = &mut item.watch_state else {
            return;
        };
        if id.is_some() && state.pending.as_ref().map(|change| change.id.as_str()) == id {
            state.pending = None;
        }
    }
}

impl Change {
    pub(super) fn apply(&self, action: &AutomationAction) -> AutomationAction {
        let mut action = action.clone();
        let body =
            match &mut action {
                AutomationAction::RunAgent { prompt, .. }
                | AutomationAction::Launch { prompt, .. } => prompt,
                AutomationAction::SendAgent { body, .. }
                | AutomationAction::Message { body, .. } => body,
            };
        body.push_str("\n\n[自动化观察记录]\n");
        body.push_str(&self.context);
        action
    }
}
