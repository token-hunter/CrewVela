# Download and install

[简体中文](downloads.md)

[Windows x64 v0.1.17 Beta](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.17-beta.20261206) · [macOS Apple Silicon v0.1.10 Beta](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.10-beta.20261201)

## Windows x64

The Windows installer was built from the [v0.1.17-beta.20261206 tag](https://github.com/token-hunter/CrewVela/tree/v0.1.17-beta.20261206).

1. Download the [Windows installer](https://github.com/token-hunter/CrewVela/releases/download/v0.1.17-beta.20261206/CrewVela-0.1.17-beta.20261206-windows-x64-setup.exe) and [SHA256SUMS.txt](https://github.com/token-hunter/CrewVela/releases/download/v0.1.17-beta.20261206/SHA256SUMS.txt).
2. In PowerShell, run the command below from your downloads folder. Compare the `Hash` value with the entry in `SHA256SUMS.txt`.
3. Run the installer. It installs for the current Windows user and offers English and Simplified Chinese. The package has a Tauri updater signature. Windows Authenticode signing is pending. In the app, choose your interface language in **Settings → General**.

```powershell
Get-FileHash .\CrewVela-0.1.17-beta.20261206-windows-x64-setup.exe -Algorithm SHA256
```

Windows WebView2 is required. The installer can download its bootstrapper if WebView2 is missing. Install and sign in to the agents you plan to use. Some native-chat integrations require Node.js and an ACP adapter. Rust and MSVC are only needed to build CrewVela from source.

**Update checks at startup.** When a compatible signed update is available, click **Update** in the bottom-right notice of a Windows x64 release build. CrewVela downloads and verifies the package, installs it, and restarts automatically. If a session or task is still running, let it finish and click **Restart to install**. Updating from a `--no-bundle` build launches the new version through the regular Windows installer. If your older build offers only a release page or manual download, exit from the system tray and run the installer above once.

Settings, sessions, and credentials are stored separately from the application. The release notes list the checks performed on each build.

## macOS Apple Silicon

The v0.1.10 Beta DMG was built from [`efacbaa`](https://github.com/token-hunter/CrewVela/commit/efacbaaa147a80bacdc99dfcc875327be367509b). It is ad-hoc signed and has not been notarized by Apple.

Download the ARM64 DMG and its `.sha256` file into the same folder from the [macOS release page](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.10-beta.20261201). If the asset links return 404, download both through the GitHub API:

```sh
dmg=CrewVela_0.1.10-beta.20261201_macos_aarch64.dmg
curl -fL -H 'Accept: application/octet-stream' https://api.github.com/repos/token-hunter/CrewVela/releases/assets/815808589 -o "$dmg"
curl -fL -H 'Accept: application/octet-stream' https://api.github.com/repos/token-hunter/CrewVela/releases/assets/815808590 -o "$dmg.sha256"
```

Run `shasum -a 256 -c CrewVela_0.1.10-beta.20261201_macos_aarch64.dmg.sha256` from the download folder. After verification, open the DMG and drag CrewVela into Applications. See the [macOS source build instructions](../README.en.md#run-from-source) to build locally. Intel Mac and Linux currently have no verified installers.
