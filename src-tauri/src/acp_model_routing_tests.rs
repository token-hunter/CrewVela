//! Explicit live regression for the managed Codex boundary used by group chat.
//! The caller supplies a fresh temporary CODEX_HOME containing only its own
//! authentication copy and inert model settings; production history is never read.
use super::*;

fn session_models(root: &Path, session_id: &str) -> Result<Vec<String>> {
    let mut models = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            models.extend(session_models(&entry.path(), session_id)?);
        } else if entry.file_name().to_string_lossy().ends_with(&format!("-{session_id}.jsonl")) {
            for line in std::fs::read_to_string(entry.path())?.lines() {
                let frame: Value = serde_json::from_str(line)?;
                if frame["type"] == "turn_context" {
                    if let Some(model) = frame.pointer("/payload/model").and_then(Value::as_str) {
                        models.push(model.into());
                    }
                }
            }
        }
    }
    Ok(models)
}
