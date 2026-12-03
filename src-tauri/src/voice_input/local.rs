use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    FromSample, SizedSample,
};
use tauri::ipc::Channel;

use super::engine::{self, MAX_SECONDS, SAMPLE_RATE};

#[derive(Default)]
pub(super) struct LocalCapture(Mutex<Option<(String, mpsc::Sender<bool>)>>);

impl LocalCapture {
    pub(super) fn control(&self, id: &str, cancel: bool) {
        if let Ok(active) = self.0.lock() {
            if let Some((active_id, sender)) = &*active {
                if active_id == id {
                    let _ = sender.send(cancel);
                }
            }
        }
    }

    pub(super) async fn start(
        &self,
        id: String,
        root: PathBuf,
        model: PathBuf,
        ready: Channel<()>,
    ) -> Result<String, &'static str> {
        let (sender, control) = mpsc::channel();
        {
            let mut state = self.0.lock().map_err(|_| "unavailable")?;
            if state.is_some() {
                return Err("busy");
            }
            *state = Some((id, sender));
        }
        let result = tauri::async_runtime::spawn_blocking(move || {
            let folder = engine::prepare(&root).map_err(|_| "unavailable")?;
            let data = record(&control, ready)?;
            infer(&folder, &model, data, &control)
        })
        .await;
        self.0.lock().map_err(|_| "unavailable")?.take();
        result.map_err(|_| "unavailable")?
    }
}

fn record(control: &mpsc::Receiver<bool>, ready: Channel<()>) -> Result<Vec<f32>, &'static str> {
    if matches!(control.try_recv(), Ok(true)) {
        return Err("cancelled");
    }
    let mic = cpal::default_host()
        .default_input_device()
        .ok_or("microphone")?;
    let format = mic.default_input_config().map_err(|_| "microphone")?;
    let config = format.config();
    let mono = Arc::new(Mutex::new(Vec::new()));
    let failed = Arc::new(AtomicBool::new(false));
    let stream = match format.sample_format() {
        cpal::SampleFormat::F32 => input::<f32>(&mic, &config, mono.clone(), failed.clone()),
        cpal::SampleFormat::I16 => input::<i16>(&mic, &config, mono.clone(), failed.clone()),
        cpal::SampleFormat::I32 => input::<i32>(&mic, &config, mono.clone(), failed.clone()),
        cpal::SampleFormat::U16 => input::<u16>(&mic, &config, mono.clone(), failed.clone()),
        _ => return Err("microphone"),
    }
    .map_err(|_| "microphone")?;
    stream.play().map_err(|_| "microphone")?;
    ready.send(()).map_err(|_| "cancelled")?;
    let deadline = Instant::now() + Duration::from_secs(MAX_SECONDS as u64);
    loop {
        match control.recv_timeout(Duration::from_millis(100)) {
            Ok(true) | Err(RecvTimeoutError::Disconnected) => return Err("cancelled"),
            Ok(false) => break,
            Err(RecvTimeoutError::Timeout) if failed.load(Ordering::Relaxed) => {
                return Err("microphone")
            }
            Err(RecvTimeoutError::Timeout) if Instant::now() >= deadline => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
    drop(stream);
    let audio = mono.lock().map_err(|_| "microphone")?;
    Ok(resample(&audio, config.sample_rate.0 as usize))
}

fn input<T: SizedSample>(
    mic: &cpal::Device,
    config: &cpal::StreamConfig,
    samples: Arc<Mutex<Vec<f32>>>,
    failed: Arc<AtomicBool>,
) -> Result<cpal::Stream, cpal::BuildStreamError>
where
    f32: FromSample<T>,
{
    let channels = usize::from(config.channels).max(1);
    let limit = config.sample_rate.0 as usize * MAX_SECONDS;
    mic.build_input_stream(
        config,
        move |data: &[T], _| {
            if let Ok(mut samples) = samples.lock() {
                let remaining = limit.saturating_sub(samples.len());
                samples.extend(data.chunks_exact(channels).take(remaining).map(|frame| {
                    let sample = frame
                        .iter()
                        .copied()
                        .map(<f32 as FromSample<T>>::from_sample_)
                        .sum::<f32>()
                        / channels as f32;
                    if sample.is_finite() {
                        sample.clamp(-1.0, 1.0)
                    } else {
                        0.0
                    }
                }));
            }
        },
        move |_| failed.store(true, Ordering::Relaxed),
        None,
    )
}

fn resample(audio: &[f32], rate: usize) -> Vec<f32> {
    if rate == SAMPLE_RATE {
        return audio.to_owned();
    }
    (0..audio.len() * SAMPLE_RATE / rate)
        .map(|index| {
            let start = index * rate / SAMPLE_RATE;
            let end = ((index + 1) * rate / SAMPLE_RATE).max(start + 1);
            audio[start..end].iter().sum::<f32>() / (end - start) as f32
        })
        .collect()
}

fn infer(
    folder: &Path,
    model: &Path,
    samples: Vec<f32>,
    control: &mpsc::Receiver<bool>,
) -> Result<String, &'static str> {
    if samples.len() < SAMPLE_RATE / 10 {
        return Ok(String::new());
    }
    let mut child = engine::command(folder, model)
        .map_err(|_| "unavailable")?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "unavailable")?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    std::thread::scope(|scope| {
        let write = scope.spawn(move || {
            let bytes: Vec<_> = samples.into_iter().flat_map(f32::to_le_bytes).collect();
            stdin.write_all(&bytes)
        });
        let read = scope.spawn(move || {
            let mut text = String::new();
            stdout.take(65_536).read_to_string(&mut text).map(|_| text)
        });
        let deadline = Instant::now() + Duration::from_secs(75);
        let result = loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break Ok(()),
                Ok(Some(_)) | Err(_) => break Err("unavailable"),
                Ok(None) => {}
            }
            match control.recv_timeout(Duration::from_millis(40)) {
                Ok(true) | Err(RecvTimeoutError::Disconnected) => break Err("cancelled"),
                _ if Instant::now() >= deadline => break Err("timeout"),
                _ => {}
            }
        };
        if result.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let wrote = write.join().map_err(|_| "unavailable")?;
        let text = read.join().map_err(|_| "unavailable")?;
        result?;
        wrote.map_err(|_| "unavailable")?;
        text.map_err(|_| "unavailable")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downmix_resampling_keeps_length_and_averages_source_frames() {
        assert_eq!(
            resample(&[0., 0.3, 0.6, 0.3, 0.6, 0.9], 48_000),
            vec![0.3, 0.59999996]
        );
        assert_eq!(resample(&[0.5], 8_000), vec![0.5, 0.5]);
    }
}
