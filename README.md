# Trauso (TeraBox Downloader)

![Version](https://img.shields.io/github/v/release/aruxyz/trauso?label=version)

A TeraBox downloader for Windows, built with **Tauri v2** (Rust + React) and powered by `aria2`.

## Features

- **Paste a link, pick files.** Browse shared folders, search, select, and download. Password-protected links are supported.
- **Preview before downloading.** Look at pictures and play videos without saving them first. MP4 works best. Some formats (such as MKV or HEVC) may not play, but can still be downloaded.
- **TeraBox sign-in when needed.** Some links require an account. You sign in inside a TeraBox window. The session is kept on your computer and sent only to TeraBox.
- **Download queue.** One file at a time or up to 5, with pause, resume, and retry. Folder structure is kept, and the list is still there after you close the app.
- **Speed limits** for all downloads or for each file.
- **Automatic updates.** Trauso checks GitHub Releases on startup and asks before installing.

## Installation

1. Open the [latest release](https://github.com/aruxyz/trauso/releases/latest).
2. Download the file ending in `x64-setup.exe` and run it. No admin rights needed.

The installer is not code-signed, so Windows SmartScreen may show an "unknown publisher" warning.

## How to use

1. Paste a TeraBox link and press Enter.
2. Enter the link password or sign in, if asked.
3. All files are selected at first. Untick the ones you do not want, then press **Download**.
4. Follow progress on the **Downloads** tab. Use **Show in folder** on a finished file to find it.

Files are saved to `Downloads\Trauso` by default. Change the folder, the number of files at the same time, speed limits, and your TeraBox account in **Settings** (gear icon).

## Troubleshooting

- **The link cannot be read:** check that the whole link was copied, that it has not expired, and that your internet connection works.
- **A file stops after signing in:** TeraBox refused that file for your account. Try again later or ask for a new link.
- **Downloads are slow:** speed depends on TeraBox and your connection. Also check the speed limits in Settings.
- **Unfinished downloads after reopening:** press **Resume all**.

## Development

Requirements: [Node.js](https://nodejs.org/) 22, [Rust](https://www.rust-lang.org/tools/install) (stable), and [C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/).

```bash
git clone https://github.com/aruxyz/trauso.git
cd trauso
npm ci

npm run tauri dev                                        # run with hot reload
cargo test --lib --manifest-path src-tauri/Cargo.toml    # Rust tests
npm run tauri build                                      # build the installer
```

The installer is written to `src-tauri/target/release/bundle/nsis/`. A full build also signs the update files, so it needs `TAURI_SIGNING_PRIVATE_KEY`. Without the key, build with:

```bash
npm run tauri build -- --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

## Releasing a new version

1. Set the same new version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and `package.json`, and update the lock files.
2. Commit and push, then tag it, for example `git tag v1.2.0` and `git push origin v1.2.0`.
3. GitHub Actions tests, builds, and creates a **draft** release with the installer and update files.
4. Check the draft, then click **Publish**. Installed apps are offered the update on their next start.

The repository needs the `TAURI_SIGNING_PRIVATE_KEY` secret (and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if the key has one). It must match the public key in `tauri.conf.json`.

## License

MIT. The bundled `aria2c.exe` is [aria2](https://github.com/aria2/aria2), licensed under [GPL-2.0](aria2/COPYING).

## Support

If you find this useful, consider supporting the development:

[![Saweria](https://img.shields.io/badge/Saweria-Support%20via%20Saweria-orange)](https://saweria.co/arumam)

---

*Disclaimer: this tool is for educational purposes only. Please respect copyright law and the TeraBox terms of service.*
