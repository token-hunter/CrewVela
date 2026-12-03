#[cfg(any(all(windows, target_arch = "x86_64"), target_os = "macos"))]
mod engine;
#[cfg(any(all(windows, target_arch = "x86_64"), target_os = "macos"))]
mod local;
#[cfg(any(all(windows, target_arch = "x86_64"), target_os = "macos"))]
mod model;
#[cfg(windows)]
mod windows;

use tauri::Manager;

#[derive(Default)]
struct VoiceCaptureGate(tokio::sync::Mutex<()>);

#[tauri::command]
pub(crate) async fn chat_voice_start(
    window: tauri::WebviewWindow,
    id: String,
    language: String,
    use_model: Option<bool>,
    on_ready: tauri::ipc::Channel<()>,
) -> Result<String, String> {
    if window.label() != "main" || uuid::Uuid::parse_str(&id).is_err() {
        return Err("unavailable".into());
    }
    let gate = window.state::<VoiceCaptureGate>();
    let _guard = gate.0.try_lock().map_err(|_| "busy")?;
    if use_model == Some(true) {
        #[cfg(any(all(windows, target_arch = "x86_64"), target_os = "macos"))]
        {
            let root = crate::providers::config_dir().map_err(|_| "unavailable")?;
            let model = model::installed(&root).ok_or("model_missing")?;
            return window
                .state::<local::LocalCapture>()
                .start(id, root, model, on_ready)
                .await
                .map_err(str::to_owned);
        }
        #[cfg(not(any(all(windows, target_arch = "x86_64"), target_os = "macos")))]
        return Err("unavailable".into());
    }
    #[cfg(windows)]
    {
        windows::capture(
            window.state::<windows::VoiceInput>().inner(),
            id,
            language,
            on_ready,
        )
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (language, on_ready);
        Err("unavailable".into())
    }
}

#[tauri::command]
pub(crate) fn chat_voice_control(window: tauri::WebviewWindow, id: String, cancel: bool) {
    if window.label() != "main" {
        return;
    }
    #[cfg(any(all(windows, target_arch = "x86_64"), target_os = "macos"))]
    window.state::<local::LocalCapture>().control(&id, cancel);
    #[cfg(windows)]
    {
        window.state::<windows::VoiceInput>().control(&id, cancel);
    }
    #[cfg(not(windows))]
    let _ = (id, cancel);
}

#[tauri::command]
pub(crate) fn chat_voice_model_status(window: tauri::WebviewWindow) -> serde_json::Value {
    #[cfg(any(all(windows, target_arch = "x86_64"), target_os = "macos"))]
    if window.label() == "main" {
        if let Ok(root) = crate::providers::config_dir() {
            return serde_json::to_value(model::status(&root)).unwrap_or_default();
        }
    }
    let _ = window;
    serde_json::json!({ "available": false, "ready": false, "bytes": 0 })
}

#[tauri::command]
pub(crate) async fn chat_voice_model_download(
    window: tauri::WebviewWindow,
    progress: tauri::ipc::Channel<u8>,
) -> Result<(), String> {
    #[cfg(any(all(windows, target_arch = "x86_64"), target_os = "macos"))]
    if window.label() == "main" {
        let root = crate::providers::config_dir().map_err(|error| error.to_string())?;
        return window
            .state::<model::ModelDownload>()
            .download(&root, progress)
            .await
            .map_err(|error| {
                tracing::warn!(%error, "local voice model download failed");
                "download_failed".into()
            });
    }
    let _ = (window, progress);
    Err("unavailable".into())
}

pub fn run_voice_worker(
    directory: &std::path::Path,
    model: &std::path::Path,
) -> anyhow::Result<()> {
    #[cfg(any(all(windows, target_arch = "x86_64"), target_os = "macos"))]
    return engine::worker(directory, model);
    #[cfg(not(any(all(windows, target_arch = "x86_64"), target_os = "macos")))]
    {
        let _ = (directory, model);
        anyhow::bail!("本地语音引擎不可用");
    }
}

pub(crate) fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    let builder = builder.manage(VoiceCaptureGate::default());
    #[cfg(any(all(windows, target_arch = "x86_64"), target_os = "macos"))]
    let builder = builder
        .manage(local::LocalCapture::default())
        .manage(model::ModelDownload::default());
    #[cfg(windows)]
    let builder = builder.manage(windows::VoiceInput::default());
    builder
}
