# Download and install

[简体中文](downloads.md)

The [2026-12-01 Beta](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.10-beta.20261201) provides the latest Windows x64 installer. The macOS Apple Silicon installer is available in the [2026-11-26 Beta](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.0-beta.20261126).

## Windows x64

The Windows installer was built from the [v0.1.10-beta.20261201 tag](https://github.com/token-hunter/CrewVela/tree/v0.1.10-beta.20261201).

1. Download the [Windows installer](https://github.com/token-hunter/CrewVela/releases/download/v0.1.10-beta.20261201/CrewVela-0.1.10-beta.20261201-windows-x64-setup.exe) and [SHA256SUMS.txt](https://github.com/token-hunter/CrewVela/releases/download/v0.1.10-beta.20261201/SHA256SUMS.txt).
2. In PowerShell, run the command below from your downloads folder. Compare the `Hash` value with the entry in `SHA256SUMS.txt`.
3. Run the installer. It installs for the current Windows user and offers English and Simplified Chinese. The package has a Tauri updater signature. Windows Authenticode signing is pending. In the app, choose your interface language in **Settings → General**.

```powershell
Get-FileHash .\CrewVela-0.1.10-beta.20261201-windows-x64-setup.exe -Algorithm SHA256
```

Windows WebView2 is required. The installer can download its bootstrapper if WebView2 is missing. Install and sign in to the agents you plan to use. Some native-chat integrations require Node.js and an ACP adapter. Rust and MSVC are only needed to build CrewVela from source.

**One-click in-app updates.** If you're using an older build, exit CrewVela from the system tray and run the latest Windows x64 installer above once to upgrade. When a future release is available, click **Update** in the bottom-right notice. CrewVela downloads and verifies the package, installs it, and restarts automatically. If the notice shows a task is still running, let it finish and then click **Restart to install**.

Settings, sessions, and credentials are stored separately from the application. The release notes list the checks performed on each build.

## macOS Apple Silicon

The DMG was built from [`35d1c0e`](https://github.com/token-hunter/CrewVela/commit/35d1c0ea35b141b5b61afe14f7a29758417391ef). It is ad-hoc signed and has not been notarized by Apple.

Download the [ARM64 DMG](https://github.com/token-hunter/CrewVela/releases/download/v0.1.0-beta.20261126/CrewVela_0.1.0_macos_aarch64.dmg) and its [SHA-256 file](https://github.com/token-hunter/CrewVela/releases/download/v0.1.0-beta.20261126/CrewVela_0.1.0_macos_aarch64.dmg.sha256) into the same folder, then run:

```sh
shasum -a 256 -c CrewVela_0.1.0_macos_aarch64.dmg.sha256
```

After verification, open the DMG and drag CrewVela into Applications. See the [macOS source build instructions](../README.en.md#run-from-source) to build locally. Intel Mac and Linux currently have no verified installers.
