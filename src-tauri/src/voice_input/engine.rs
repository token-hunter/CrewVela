use std::{
    ffi::{c_char, c_int, c_void, CStr, CString},
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::Command,
    ptr,
};

use anyhow::{bail, ensure, Context, Result};

const ARCHIVE: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/voice-engine.tar.gz"));
const LIBRARY: &str = if cfg!(windows) {
    "transcribe.dll"
} else {
    "libtranscribe.dylib"
};
const ARCHIVE_ROOT: &str = if cfg!(windows) {
    "transcribe-native-windows-x86_64-cpu-vulkan"
} else if cfg!(target_arch = "aarch64") {
    "transcribe-native-macos-arm64-metal"
} else {
    "transcribe-native-macos-x86_64-cpu"
};
pub(super) const SAMPLE_RATE: usize = 16_000;
pub(super) const MAX_SECONDS: usize = 120;

fn framework_dir() -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        let dir = std::env::current_exe()
            .ok()?
            .parent()?
            .parent()?
            .join("Frameworks");
        if dir.join(LIBRARY).is_file() {
            return Some(dir);
        }
    }
    None
}

pub(super) fn available() -> bool {
    !ARCHIVE.is_empty() || framework_dir().is_some()
}

pub(super) fn prepare(root: &Path) -> Result<PathBuf> {
    if let Some(framework) = framework_dir() {
        return Ok(framework);
    }
    ensure!(!ARCHIVE.is_empty(), "本地语音引擎未随应用构建");
    let root = root.join("voice-engine");
    let dest = root.join(format!("0.4.1-{ARCHIVE_ROOT}"));
    if dest.join(LIBRARY).is_file() {
        return Ok(dest);
    }
    fs::create_dir_all(&root)?;
    let staging = tempfile::tempdir_in(&root)?;
    tar::Archive::new(flate2::read::GzDecoder::new(ARCHIVE)).unpack(staging.path())?;
    let unpacked = staging.path().join(ARCHIVE_ROOT);
    ensure!(unpacked.join(LIBRARY).is_file(), "本地语音引擎资源不完整");
    match fs::rename(unpacked, &dest) {
        Ok(()) => {}
        Err(_) if dest.join(LIBRARY).is_file() => {}
        Err(error) => return Err(error.into()),
    }
    Ok(dest)
}

pub(super) fn command(folder: &Path, model: &Path) -> Result<Command> {
    let mut command = Command::new(std::env::current_exe()?);
    command
        .arg("--chat-voice-worker")
        .arg(folder)
        .arg(model)
        .current_dir(folder);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    Ok(command)
}

pub fn worker(folder: &Path, model: &Path) -> Result<()> {
    use std::os::raw::c_float;

    // The parent sends bounded f32 PCM over an anonymous pipe. Read the EOF
    // before loading the model so cancellation closes the pipe and frees audio.
    let mut bytes = Vec::new();
    let max_bytes = MAX_SECONDS * SAMPLE_RATE * size_of::<c_float>();
    io::stdin()
        .lock()
        .take((max_bytes + 1) as u64)
        .read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() <= max_bytes && bytes.len() % 4 == 0,
        "语音音频长度无效"
    );
    if bytes.is_empty() {
        return Ok(());
    }
    let samples: Vec<_> = bytes
        .chunks_exact(4)
        .map(|chunk| f32::from_le_bytes(chunk.try_into().unwrap()))
        .collect();
    drop(bytes);
    if !samples.iter().any(|sample| sample.abs() >= 0.003) {
        return Ok(());
    }
    let text = transcribe(folder, model, &samples)?;
    io::stdout().lock().write_all(text.as_bytes())?;
    Ok(())
}

// Pinned transcribe.h v0.4.1. The C API accepts NULL for session/run defaults.
#[repr(C)]
struct BackendParams {
    struct_size: u64,
    artifact_dir: *const c_char,
    allowed_backends: u32,
}

#[repr(C)]
struct LoadParams {
    struct_size: u64,
    backend: c_int,
    device: *mut c_void,
    no_mmap: bool,
}

fn transcribe(folder: &Path, model: &Path, samples: &[f32]) -> Result<String> {
    let library = folder.join(LIBRARY);
    let model = CString::new(model.to_str().context("语音模型路径无法编码为 UTF-8")?)?;
    // SAFETY: library path and API are pinned to the build asset. Session
    // pointers and borrowed text are consumed before the library is dropped.
    unsafe {
        #[cfg(windows)]
        let native: libloading::Library = libloading::os::windows::Library::load_with_flags(
            library,
            0x100 | 0x1000, // DLL_LOAD_DIR | DEFAULT_DIRS
        )?
        .into();
        #[cfg(not(windows))]
        let native = libloading::Library::new(library)?;
        let version =
            native.get::<unsafe extern "C" fn() -> *const c_char>(b"transcribe_version")?;
        ensure!(
            CStr::from_ptr(version()).to_bytes() == b"0.4.1",
            "语音引擎版本不匹配"
        );
        let engine_dir = CString::new(folder.to_str().context("语音引擎路径无法编码为 UTF-8")?)?;
        let init = native.get::<unsafe extern "C" fn(*const BackendParams) -> c_int>(
            b"transcribe_init_backends_ex",
        )?;
        let backends = BackendParams {
            struct_size: size_of::<BackendParams>() as u64,
            artifact_dir: engine_dir.as_ptr(),
            allowed_backends: 1, // TRANSCRIBE_BACKEND_MASK_CPU
        };
        let status = init(&backends);
        ensure!(status == 0, "初始化本地语音引擎失败 ({status})");
        let open = native.get::<unsafe extern "C" fn(
            *const c_char,
            *const LoadParams,
            *const c_void,
            *mut *mut c_void,
        ) -> c_int>(b"transcribe_open")?;
        let free = native.get::<unsafe extern "C" fn(*mut c_void)>(b"transcribe_session_free")?;
        let run = native.get::<unsafe extern "C" fn(
            *mut c_void,
            *const f32,
            c_int,
            *const c_void,
        ) -> c_int>(b"transcribe_run")?;
        let result = native
            .get::<unsafe extern "C" fn(*const c_void) -> *const c_char>(b"transcribe_full_text")?;
        let mut session = ptr::null_mut();
        let params = LoadParams {
            struct_size: size_of::<LoadParams>() as u64,
            backend: 1, // TRANSCRIBE_BACKEND_CPU
            device: ptr::null_mut(),
            no_mmap: false,
        };
        let status = open(model.as_ptr(), &params, ptr::null(), &mut session);
        ensure!(
            status == 0 && !session.is_null(),
            "打开本地语音模型失败 ({status})"
        );
        let transcript = (|| {
            let mut output = Vec::new();
            // SenseVoice accepts at most 30 s per call. Keep room below that ceiling.
            for segment in samples.chunks(SAMPLE_RATE * 28) {
                if segment.len() < SAMPLE_RATE / 10
                    || !segment.iter().any(|sample| sample.abs() >= 0.003)
                {
                    continue;
                }
                let status = run(
                    session,
                    segment.as_ptr(),
                    segment.len() as c_int,
                    ptr::null(),
                );
                if status != 0 {
                    bail!("本地语音转写失败 ({status})");
                }
                let text = result(session);
                if !text.is_null() {
                    let text = CStr::from_ptr(text).to_str()?.trim();
                    if !text.is_empty() {
                        output.push(text.to_owned());
                    }
                }
            }
            Ok(output.join(" "))
        })();
        free(session);
        transcript
    }
}
