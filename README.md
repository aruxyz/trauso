> [!IMPORTANT]
> **MAJOR UPDATE: THE BIG ARCHITECTURE HAS BEEN FIXED!**
> Trauso was reworked from the inside, and downloads now recover by themselves when TeraBox refuses a link. Had problems with an old version? [Get the latest release](https://github.com/aruxyz/trauso/releases/latest).

<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="88" alt="">

# Trauso

**TeraBox downloader for Windows.** Paste a link, look at the files, download what you want.

[![Version](https://img.shields.io/github/v/release/aruxyz/trauso?label=version)](https://github.com/aruxyz/trauso/releases/latest)

[**Download for Windows**](https://github.com/aruxyz/trauso/releases/latest) · [Sign-in](#do-i-need-to-sign-in) · [Help](#troubleshooting) · [Development](#development)

<img src="ss/start.png" width="860" alt="Trauso start screen with a box to paste a TeraBox link">

</div>

## Features

- **Pick only what you need.** Browse folders, search, and select files. Links with a password work too.
- **Preview first.** Look at photos and play videos before you download them.
- **Download queue.** Up to 5 files at a time, with pause, resume, and retry. The list is still there after you close the app.
- **Speed limits** for all downloads or for each file.
- **Automatic updates.** Trauso asks before it installs one.

| Pick your files | Find them in Downloads |
| --- | --- |
| <img src="ss/files.png" alt="A PDF from a TeraBox link, selected and ready to download"> | <img src="ss/downloads.png" alt="The Downloads tab showing the saved PDF"> |

## Install

1. Open the [latest release](https://github.com/aruxyz/trauso/releases/latest).
2. Download the file ending in `x64-setup.exe` and run it. No admin rights needed.

The installer is not code-signed, so Windows SmartScreen may show an "unknown publisher" warning.

## How to use

1. Paste a TeraBox link and press Enter.
2. All files are selected at first. Untick the ones you do not want.
3. Press **Download**. The first time, Trauso asks you to [sign in to TeraBox](#do-i-need-to-sign-in).
4. Follow progress on the **Downloads** tab. **Show in folder** opens a finished file's location.

Files are saved to `Downloads\Trauso`. You can change the folder, speed limits, and more in **Settings** (gear icon).

## Do I need to sign in?

**Yes, to download files or play videos.** You need a TeraBox account for that.

| What you do | Sign-in needed? |
| --- | --- |
| Open a link and browse the files | Usually no, but some links ask for it |
| Look at photos | No, once the link is open |
| Play a video | **Yes** |
| Download | **Yes** |

- Trauso asks when it is needed. You can also sign in or out in **Settings**.
- You sign in on TeraBox's own page, and normally only once. The download then starts by itself.
- Your session is kept on your computer and sent only to TeraBox.

## Troubleshooting

- **The link cannot be read:** check that the whole link was copied, that it has not expired, and that your internet connection works.
- **A video does not play:** MP4 works best. Some formats, such as MKV or HEVC, may not play but can still be downloaded.
- **A file stops after signing in:** TeraBox refused that file for your account. Try again later or ask for a new link.
- **Downloads are slow:** speed depends on TeraBox and your connection. Also check the speed limits in Settings.
- **Unfinished downloads after reopening:** press **Resume all**.

## Development

Built with [Tauri v2](https://tauri.app/) (Rust and React) and [aria2](https://github.com/aria2/aria2).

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

### Releasing a new version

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
