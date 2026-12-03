use std::{
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;

#[derive(Default)]
pub(super) struct VoiceInput(Mutex<Option<(String, mpsc::Sender<CaptureEvent>)>>);

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum SpeechFrame {
    Ready,
    Result { text: String },
    Error { code: String },
}

enum CaptureEvent {
    Speech(SpeechFrame),
    Closed,
    Stop,
    Cancel,
}

impl VoiceInput {
    pub(super) fn control(&self, id: &str, cancel: bool) {
        let active = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if let Some((active_id, sender)) = &*active {
            if active_id == id {
                let _ = sender.send(if cancel {
                    CaptureEvent::Cancel
                } else {
                    CaptureEvent::Stop
                });
            }
        }
    }
}

pub(super) async fn capture(
    state: &VoiceInput,
    id: String,
    language: String,
    on_ready: tauri::ipc::Channel<()>,
) -> Result<String, String> {
    if !matches!(language.as_str(), "zh-CN" | "en-US") {
        return Err("language".into());
    }
    let (sender, events) = mpsc::channel();
    {
        let mut active = state.0.lock().map_err(|_| "unavailable")?;
        if active.is_some() {
            return Err("busy".into());
        }
        *active = Some((id, sender.clone()));
    }
    let result =
        tauri::async_runtime::spawn_blocking(move || run(&language, on_ready, sender, events))
            .await;
    state.0.lock().map_err(|_| "unavailable")?.take();
    result.map_err(|_| "unavailable".to_owned())?
}

fn run(
    language: &str,
    on_ready: tauri::ipc::Channel<()>,
    sender: mpsc::Sender<CaptureEvent>,
    events: mpsc::Receiver<CaptureEvent>,
) -> Result<String, String> {
    if matches!(events.try_recv(), Ok(CaptureEvent::Cancel)) {
        return Err("cancelled".into());
    }
    let path = PathBuf::from(std::env::var_os("SystemRoot").ok_or("unavailable")?)
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let script = include_str!("windows.ps1")
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect::<Vec<_>>();
    let mut child = Command::new(path)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            &STANDARD.encode(script),
        ])
        .env("CREWVELA_SPEECH_LANGUAGE", language)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000)
        .spawn()
        .map_err(|_| "unavailable")?;
    let stdout = child.stdout.take().expect("stdout was piped");
    std::thread::scope(|scope| {
        scope.spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(frame) = serde_json::from_str(&line) {
                    if sender.send(CaptureEvent::Speech(frame)).is_err() {
                        return;
                    }
                }
            }
            let _ = sender.send(CaptureEvent::Closed);
        });
        let result = receive(&mut child, on_ready, events);
        // Cancellation or a timeout must release the microphone even if the recognizer is hung.
        let _ = child.kill();
        let _ = child.wait();
        result
    })
}

fn receive(
    child: &mut Child,
    on_ready: tauri::ipc::Channel<()>,
    events: mpsc::Receiver<CaptureEvent>,
) -> Result<String, String> {
    let mut deadline = Instant::now() + Duration::from_secs(12);
    let mut recording = false;
    loop {
        match events.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(CaptureEvent::Speech(SpeechFrame::Ready)) => {
                on_ready.send(()).map_err(|_| "cancelled")?;
                recording = true;
                deadline = Instant::now() + Duration::from_secs(120);
            }
            Ok(CaptureEvent::Stop) | Err(mpsc::RecvTimeoutError::Timeout) if recording => {
                child
                    .stdin
                    .take()
                    .ok_or("unavailable")?
                    .write_all(b"stop\n")
                    .map_err(|_| "unavailable")?;
                recording = false;
                deadline = Instant::now() + Duration::from_secs(10);
            }
            Ok(CaptureEvent::Speech(SpeechFrame::Result { text })) => return Ok(text),
            Ok(CaptureEvent::Speech(SpeechFrame::Error { code })) => return Err(code),
            Ok(CaptureEvent::Cancel) => return Err("cancelled".into()),
            Err(mpsc::RecvTimeoutError::Timeout) => return Err("timeout".into()),
            Ok(CaptureEvent::Stop) => {}
            _ => return Err("unavailable".into()),
        }
    }
}
