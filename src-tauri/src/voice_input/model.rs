use std::{
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{ensure, Result};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;

const MODEL_URL: &str = "https://huggingface.co/handy-computer/SenseVoiceSmall-gguf/resolve/4a08b8e900b38a977e32eb08d5d0697d6e72ba04/SenseVoiceSmall-Q8_0.gguf";
const MODEL_SHA: &str = "6c759ee4c9748c9b3f7a5a60ca74f0f7e685fb9d45d1378fce7cfd62f59adf29";
const MODEL_BYTES: u64 = 252_684_608;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelStatus {
    available: bool,
    ready: bool,
    bytes: u64,
}

#[derive(Default)]
pub(super) struct ModelDownload(tokio::sync::Mutex<()>);

fn path(root: &Path) -> PathBuf {
    root.join("voice-models")
        .join("SenseVoiceSmall-Q8_0-6c759ee4.gguf")
}

pub(super) fn installed(root: &Path) -> Option<PathBuf> {
    let file = path(root);
    let info = file.symlink_metadata().ok()?;
    (info.is_file() && info.len() == MODEL_BYTES).then_some(file)
}

pub(super) fn status(root: &Path) -> ModelStatus {
    ModelStatus {
        available: super::engine::available(),
        ready: installed(root).is_some(),
        bytes: MODEL_BYTES,
    }
}

impl ModelDownload {
    pub(super) async fn download(&self, root: &Path, progress: Channel<u8>) -> Result<()> {
        ensure!(super::engine::available(), "本地语音引擎未就绪");
        let _guard = self.0.lock().await;
        if installed(root).is_some() {
            return Ok(());
        }
        let model = path(root);
        let directory = model.parent().unwrap();
        std::fs::create_dir_all(directory)?;
        let client = crate::general_settings::configure_http_client(
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                .timeout(Duration::from_secs(1_800)),
        )
        .build()?;
        let response = client.get(MODEL_URL).send().await?.error_for_status()?;
        save_download(response, &model, MODEL_BYTES, MODEL_SHA, |percent| {
            let _ = progress.send(percent);
        })
        .await
    }
}

async fn save_download(
    mut response: reqwest::Response,
    model: &Path,
    size: u64,
    sha256: &str,
    mut progress: impl FnMut(u8),
) -> Result<()> {
    if let Some(length) = response.content_length() {
        ensure!(length == size, "语音模型下载大小不匹配");
    }
    let mut staged = tempfile::NamedTempFile::new_in(model.parent().unwrap())?;
    let mut hash = Sha256::new();
    let mut received = 0;
    let mut last = 0;
    while let Some(bytes) = response.chunk().await? {
        received += bytes.len() as u64;
        ensure!(received <= size, "语音模型下载大小超出限制");
        hash.update(&bytes);
        staged.write_all(&bytes)?;
        let percent = (received * 99 / size) as u8;
        if percent > last {
            last = percent;
            progress(percent);
        }
    }
    ensure!(
        received == size && format!("{:x}", hash.finalize()) == sha256,
        "语音模型校验失败"
    );
    staged.as_file().sync_all()?;
    staged.persist(model)?;
    progress(100);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Read, net::TcpListener};

    async fn fixture(body: &'static [u8], length: usize) -> reqwest::Response {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut socket, _) = server.accept().unwrap();
            let mut request = [0; 4096];
            let _ = socket.read(&mut request);
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            socket.write_all(body).unwrap();
        });
        reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(format!("http://{address}"))
            .send()
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn only_verified_downloads_replace_existing_model() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("model.gguf");
        std::fs::write(&path, b"existing").unwrap();
        let hash = format!("{:x}", Sha256::digest(b"model"));
        for response in [fixture(b"wrong", 5).await, fixture(b"mod", 5).await] {
            assert!(save_download(response, &path, 5, &hash, |_| {})
                .await
                .is_err());
            assert_eq!(std::fs::read(&path).unwrap(), b"existing");
            assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
        }
        let mut progress = Vec::new();
        save_download(fixture(b"model", 5).await, &path, 5, &hash, |percent| {
            progress.push(percent)
        })
        .await
        .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"model");
        assert_eq!(progress, [99, 100]);
    }
}
