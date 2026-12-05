use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

use anyhow::{anyhow, ensure, Context, Result};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Manager,
};
use uuid::Uuid;

const CHUNK_LIMIT: usize = 4 * 1024 * 1024;
const PARTIAL: &str = ".upload";
// Keep appends, finalization and cancellation mutually exclusive for the same file.
static FILE_IO: Mutex<()> = Mutex::new(());

fn store() -> Result<PathBuf> {
    Ok(crate::providers::config_dir()?.join("chat-attachments"))
}

fn start(root: &Path) -> Result<Uuid> {
    fs::create_dir_all(root)?;
    let id = Uuid::new_v4();
    let dir = root.join(id.to_string());
    fs::create_dir(&dir)?;
    if let Err(error) = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dir.join(PARTIAL))
    {
        let _ = fs::remove_dir(&dir);
        return Err(error.into());
    }
    Ok(id)
}

fn append(root: &Path, id: Uuid, offset: u64, bytes: &[u8]) -> Result<()> {
    ensure!(
        !bytes.is_empty() && bytes.len() <= CHUNK_LIMIT,
        "附件数据分块无效"
    );
    let _guard = FILE_IO.lock().map_err(|_| anyhow!("附件存储不可用"))?;
    let mut file = OpenOptions::new()
        .append(true)
        .open(root.join(id.to_string()).join(PARTIAL))?;
    ensure!(file.metadata()?.len() == offset, "附件写入位置不一致");
    file.write_all(bytes)?;
    Ok(())
}

fn file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let name = cleaned.trim_matches([' ', '.']);
    if name.is_empty() {
        return "附件".into();
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        })
    {
        return format!("_{name}");
    }
    name.to_owned()
}

fn finish(root: &Path, id: Uuid, name: &str, size: u64) -> Result<PathBuf> {
    let _guard = FILE_IO.lock().map_err(|_| anyhow!("附件存储不可用"))?;
    let dir = root.join(id.to_string());
    let pending = dir.join(PARTIAL);
    ensure!(fs::metadata(&pending)?.len() == size, "附件未完整写入");
    let target = dir.join(file_name(name));
    fs::rename(pending, &target)?;
    Ok(target)
}

fn discard(root: &Path, id: Uuid) -> Result<()> {
    let _guard = FILE_IO.lock().map_err(|_| anyhow!("附件存储不可用"))?;
    let dir = root.join(id.to_string());
    // A finalized file belongs to the conversation and cannot be removed by a late cancel.
    match fs::remove_file(dir.join(PARTIAL)) {
        Ok(()) => fs::remove_dir(dir)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    Ok(())
}

fn allow_image(app: &AppHandle, path: &Path) {
    if path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "avif"
            )
        })
    {
        let _ = app.asset_protocol_scope().allow_file(path);
    }
}

#[tauri::command]
pub(crate) async fn begin_chat_attachment() -> Result<Uuid, String> {
    crate::blocking_command(|| start(&store().map_err(crate::to_err)?).map_err(crate::to_err)).await
}

#[tauri::command]
pub(crate) async fn append_chat_attachment(request: Request<'_>) -> Result<(), String> {
    let header = |name| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
    };
    let id = header("x-crewvela-attachment")
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or_else(|| "附件编号无效".to_string())?;
    let offset = header("x-crewvela-offset")
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or_else(|| "附件写入位置无效".to_string())?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("附件数据无效".into());
    };
    if bytes.is_empty() || bytes.len() > CHUNK_LIMIT {
        return Err("附件数据分块无效".into());
    }
    let bytes = bytes.clone();
    crate::blocking_command(move || {
        append(&store().map_err(crate::to_err)?, id, offset, &bytes).map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn finish_chat_attachment(
    app: AppHandle,
    id: Uuid,
    name: String,
    size: u64,
) -> Result<String, String> {
    crate::blocking_command(move || {
        let path =
            finish(&store().map_err(crate::to_err)?, id, &name, size).map_err(crate::to_err)?;
        allow_image(&app, &path);
        Ok(path.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub(crate) async fn discard_chat_attachment(id: Uuid) -> Result<(), String> {
    crate::blocking_command(move || {
        discard(&store().map_err(crate::to_err)?, id).map_err(crate::to_err)
    })
    .await
}

fn clipboard_attachments(app: &AppHandle, capture_bitmap: bool) -> Result<Vec<String>> {
    let paths = crate::clipboard_image::clipboard_file_paths()
        .into_iter()
        .filter(|path| Path::new(path).is_file())
        .collect::<Vec<_>>();
    if !paths.is_empty() || !capture_bitmap {
        for path in &paths {
            allow_image(app, Path::new(path));
        }
        return Ok(paths);
    }
    let Some(bytes) = crate::clipboard_image::clipboard_png_bytes(app)? else {
        return Ok(Vec::new());
    };
    let root = store()?;
    let id = start(&root)?;
    let size = bytes.len() as u64;
    let result = (|| {
        for (index, chunk) in bytes.chunks(CHUNK_LIMIT).enumerate() {
            append(&root, id, (index * CHUNK_LIMIT) as u64, chunk)?;
        }
        finish(&root, id, "剪贴板图片.png", size)
    })();
    match result {
        Ok(path) => {
            allow_image(app, &path);
            Ok(vec![path.to_string_lossy().into_owned()])
        }
        Err(error) => {
            let _ = discard(&root, id);
            Err(error).context("保存剪贴板图片失败")
        }
    }
}

#[tauri::command]
pub(crate) async fn read_chat_clipboard_attachments(
    app: AppHandle,
    capture_bitmap: bool,
) -> Result<Vec<String>, String> {
    crate::blocking_command(move || {
        clipboard_attachments(&app, capture_bitmap).map_err(crate::to_err)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_binary_in_order_and_keeps_the_original_display_name() {
        let root = tempfile::tempdir().unwrap();
        let id = start(root.path()).unwrap();
        let data = vec![0x9a; CHUNK_LIMIT];
        append(root.path(), id, 0, &data).unwrap();
        assert!(append(root.path(), id, 0, b"duplicate").is_err());
        assert!(finish(root.path(), id, "资料 视频.mp4", 0).is_err());
        append(root.path(), id, CHUNK_LIMIT as u64, b"last").unwrap();
        let path = finish(root.path(), id, "资料 视频.mp4", CHUNK_LIMIT as u64 + 4).unwrap();
        discard(root.path(), id).unwrap();
        assert_eq!(path.file_name().unwrap(), "资料 视频.mp4");
        let written = fs::read(path).unwrap();
        assert_eq!(&written[..CHUNK_LIMIT], data);
        assert_eq!(&written[CHUNK_LIMIT..], b"last");
    }

    #[test]
    fn invalid_paths_and_cancelled_transfers_stay_inside_the_store() {
        let root = tempfile::tempdir().unwrap();
        let id = start(root.path()).unwrap();
        assert!(append(root.path(), id, 0, &vec![0; CHUNK_LIMIT + 1]).is_err());
        discard(root.path(), id).unwrap();
        assert!(!root.path().join(id.to_string()).exists());
        assert!(append(root.path(), id, 0, b"late").is_err());
        assert_eq!(file_name("../x.zip"), "_x.zip");
        assert_eq!(file_name("nul.jpg"), "_nul.jpg");
    }
}
