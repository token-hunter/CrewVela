fn main() {
    println!("cargo:rerun-if-env-changed=CREWVELA_VOICE_ENGINE_ARCHIVE");
    let voice_asset = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap())
        .join("voice-engine.tar.gz");
    if let Some(source) = std::env::var_os("CREWVELA_VOICE_ENGINE_ARCHIVE") {
        let source = std::path::PathBuf::from(source);
        println!("cargo:rerun-if-changed={}", source.display());
        std::fs::copy(source, voice_asset).expect("copy pinned voice engine");
    } else {
        std::fs::write(voice_asset, []).expect("write empty voice engine asset");
    }
    let sdk = std::path::Path::new("../node_modules/@anthropic-ai/claude-agent-sdk");
    let sdk_module = sdk.join("sdk.mjs");
    let sdk_license = sdk.join("LICENSE.md");
    println!("cargo:rerun-if-changed=../package-lock.json");
    for source in [&sdk_module, &sdk_license] {
        println!("cargo:rerun-if-changed={}", source.display());
        let packaged = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap())
            .join(if source == &sdk_module { "roundtable-claude-sdk.mjs" } else { "roundtable-claude-sdk-license.md" });
        match std::fs::read(source) {
            Ok(bytes) => std::fs::write(packaged, bytes).expect("write Claude SDK build asset"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // Cargo-only installations can still use the existing CLI transport.
                std::fs::write(packaged, []).expect("write empty Claude SDK asset");
            }
            Err(error) => panic!("read Claude SDK build asset: {error}"),
        }
    }

    // A release profile alone does not enable Tauri's embedded asset protocol.
    // Refuse binaries that would still navigate to the Vite dev server.
    if std::env::var("PROFILE").as_deref() == Ok("release") && tauri_build::is_dev() {
        panic!("发布构建缺少 custom-protocol，会依赖 localhost 开发服务器。请使用 npm run build:desktop，或 cargo build --release --features custom-protocol");
    }
    // Emit Tauri's default controls-v6 dependency through the MSVC linker so
    // both the application and library tests receive it. Keep it out of the
    // binary-only resource to avoid embedding two manifests in the application.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(
            tauri_build::WindowsAttributes::new_without_app_manifest(),
        ))
        .expect("failed to build Tauri resources");
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
    } else {
        tauri_build::build();
    }
}
