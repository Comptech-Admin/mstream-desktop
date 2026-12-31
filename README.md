# mStream Desktop

An unofficial Windows 11 desktop **client** for [mStream](https://mstream.io/) music servers.

This project is a client only. It does not include the mStream server. You need an mStream server, version 6.2.0 or newer, that you run yourself or that someone runs for you. The server is made by [Paul Sori (IrosTheBeggar)](https://github.com/IrosTheBeggar) and the [mStream contributors](https://github.com/IrosTheBeggar/mStream/graphs/contributors).

mStream's own player runs in a web browser. This app gives you a native window, a tray icon, media keys, and a Windows media overlay. All server calls go through a small Rust backend, so your login token stays in Windows Credential Manager and never reaches the web page.

Website: <https://comptech-admin.github.io/mstream-desktop/>

> mStream Desktop is an independent project. It is not made by, affiliated with, or endorsed by the mStream project. See [Credits](#credits).

## Features

- **Sign in** to an mStream server. It remembers the server and token between starts, and supports open servers with no login.
- **Library browsing**: artists, albums, genres, search, and recently added tracks, with cover art.
- **Player**: play, pause, next, previous, seek, shuffle, repeat, volume, and a queue panel. The queue is saved between restarts.
- **Auto DJ**: pick the folders to use, then the app keeps adding random tracks from the server until you stop it.
- **Playlists**: create, rename, delete, and add tracks or the whole queue to a playlist.
- **Transcoding**: optional server-side MP3, Opus, or AAC stream, with automatic fallback for file types the server cannot send directly.
- **Volume normalization**: every measured song is matched to the same loudness (-16 LUFS), with a true-peak cap so boosts do not clip. A song is measured in the background only after you play it. On by default, with a switch at the bottom of the side menu.
- **Lyrics** on servers that support the lyrics route (newer than v6.2.0).
- **Windows shell**: media keys and media overlay, tray menu with playback controls, single-instance lock, and close-to-tray.
- **Themes**: dark and light.

Works with mStream **v6.2.0** and newer server versions. It does not work without an mStream server.

## Screenshots

![mStream Desktop library](docs/images/library.png)

| Albums | Queue |
| --- | --- |
| ![Albums](docs/images/albums.png) | ![Queue](docs/images/queue.png) |
| Auto DJ | Playlists |
| ![Auto DJ](docs/images/autodj.png) | ![Playlists](docs/images/playlists.png) |

## Install

1. Download the setup file (`mStream.Desktop_0.2.0_x64-setup.exe`) or the zip package from the [Releases](../../releases) page.
2. Close the app if it is already open.
3. Run the setup file.
   - If mStream Desktop is not installed, pick who to install for:
     - **All users** installs to `C:\Program Files\mStream Desktop` and asks for admin rights.
     - **Only me** installs to `%LOCALAPPDATA%\mStream Desktop` and needs no admin rights.
   - If mStream Desktop is already installed, the installer asks you to pick **Update mStream Desktop** or **Uninstall mStream Desktop**. Pick **Update** to keep your settings.

Requires Windows 10 or 11, 64-bit, and an mStream server (v6.2.0 or newer).

The installer is not code-signed yet, so Windows SmartScreen may show a warning. Choose **More info** then **Run anyway** if you trust the download.

## Update

When the app starts, it asks GitHub for the latest release. If a newer version is out, the bottom of the side menu shows **Version X.Y.Z is available** with a **View release** button. The button opens the [Releases](../../releases) page in your browser. If you are offline or no newer version exists, nothing is shown. The check only reads the public release list from GitHub; it sends no personal data. The first 0.1.0 build did not have this check. If your 0.1.0 build does not show **Version 0.2.0 is available**, download the 0.2.0 setup file from the [Releases](../../releases) page and run it.

To update to a newer version:

1. In the app, choose **Quit mStream Desktop** in the tray menu, or close it from the tray.
2. Download the new setup file from the [Releases](../../releases) page.
3. Run it. If mStream Desktop is already installed, the installer asks you to pick **Update mStream Desktop** or **Uninstall mStream Desktop**. Pick **Update**. It installs over the old version. Your settings, queue, and saved login stay.
4. Start the app. The version shows at the bottom of the side menu.

On Linux, install the newer `.deb` the same way (`sudo apt install ./mStream.Desktop_<version>_amd64.deb`), or download the newer AppImage.

## Linux (preview)

The same code builds for Linux desktop (x64). The `.github/workflows/linux.yml` workflow builds a Debian package (`.deb`) and an AppImage (`.AppImage`) on every push that changes the code, and on demand from the **Actions** tab. The files from the latest successful build are attached to the [v0.2.0 release](../../releases/tag/v0.2.0).

The first Linux packages passed these checks on Ubuntu desktop x64 in a virtual machine: start, sign-in, playback, transcoding, tray, close-to-tray, media keys, and the media overlay. The 0.2.0 Linux packages are built by GitHub Actions. The volume normalization feature is not tested on Linux yet (see [Volume normalization](#volume-normalization)).

- Download the [.deb package](../../releases/download/v0.2.0/mStream.Desktop_0.2.0_amd64.deb) or the [AppImage](../../releases/download/v0.2.0/mStream.Desktop_0.2.0_amd64.AppImage).
- Checksums: [SHA256SUMS.txt](../../releases/download/v0.2.0/SHA256SUMS.txt).
- Debian/Ubuntu: install the `.deb` with `sudo apt install ./mStream.Desktop_0.2.0_amd64.deb`, or make the AppImage executable (`chmod +x`) and run it.
- A tray icon needs AppIndicator support on your desktop. Media keys and the MPRIS overlay use D-Bus.
- Audio playback uses GStreamer. The AppImage bundles its own GStreamer plugins. The `.deb` uses the plugins from your system; they usually come with WebKitGTK. On a minimal system, install them: `sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-libav`.

The login token is kept in your desktop keyring (Secret Service, for example GNOME Keyring or KWallet). On a desktop with no keyring, sign-in will not work yet.

This is still a preview: it has only been tested on Ubuntu so far. Report what breaks on other desktops.

### Linux troubleshooting

- **The AppImage does not start:** if the error is `Permission denied`, run `chmod +x mStream.Desktop_0.2.0_amd64.AppImage` first. Do not run it with `sudo`. If it says FUSE is missing (Ubuntu 22.04 and similar), install FUSE with `sudo apt install libfuse2`, or run it with `./mStream.Desktop_0.2.0_amd64.AppImage --appimage-extract-and-run`.
- **To remove the `.deb` install:** run `sudo apt remove m-stream-desktop`. Your settings stay in `~/.config/com.comptech-admin.mstream-desktop`.
- **The window is blank (common in a virtual machine):** start the app with `WEBKIT_DISABLE_DMABUF_RENDERER=1 mstream-desktop`. For the AppImage, put the same setting in front of the file path.
- **No sound, or the terminal says `GStreamer element autoaudiosink not found`:** use the current AppImage, which bundles the GStreamer plugins. For the `.deb`, install the plugins with `sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-libav`, then start the app again.
- **`libEGL`, `MESA`, `ZINK`, or `Gtk-CRITICAL` warnings in the terminal:** these are common in a virtual machine with no 3D graphics. They do not stop the app. If the window is blank or slow, use the `WEBKIT_DISABLE_DMABUF_RENDERER=1` setting above.
- **To see errors:** start the app from a terminal. Run `mstream-desktop` for the `.deb` install, or the AppImage path. The app prints errors in that terminal. Copy them into your problem report.

## Use

- Start the app and enter your server address, for example `https://music.example.com`, then sign in.
- **Auto DJ** in the side menu lets you choose the folders and start random playback.
- The **X** button hides the window to the tray. Music keeps playing. Use **Quit mStream** in the tray menu to stop the app.
- Media keys on your keyboard control playback. The current track shows in the Windows media overlay.
- If your account card says **Signed In** instead of your username (older servers like v6.2.0 do not say who is signed in), sign out and sign in again once. The app then saves the name.

## Volume normalization

Songs from different albums often have different loudness. With **Volume normalization** on, mStream Desktop brings each measured song to the same level: -16 LUFS (LUFS is a loudness unit that matches how ears hear level). Loud songs are turned down. Quiet songs are turned up, but only as far as their true peak allows, with a -1 dBFS cap, so the sound does not clip.

- The app measures a song in the background only after you play it, one at a time, and only while it runs and the switch is on. Songs that wait in the queue are not downloaded ahead of time.
- For a measurement, it reads the song once from your server and saves the result in `normalize_cache.json` in the app settings folder. Your music files and the server do not change.
- A song with no measurement yet plays at its normal volume and gets the matched level from its next play. The level of the song that is playing never changes in the middle.
- Formats: MP3, AAC/M4A, FLAC, Ogg Vorbis, WAV and PCM. A song in another format (for example Opus or WMA) plays at its normal volume.
- The switch is on by default. It is at the bottom of the side menu. When it is off, the background work pauses.
- Linux: this feature is not tested in the Ubuntu virtual machine yet. Volume cuts use the normal audio path. Boosts use Web Audio; if Web Audio is not available, boosted songs play at their normal level.

## Build from source

You need [Node.js](https://nodejs.org/) 20 or newer, [Rust](https://www.rust-lang.org/tools/install), and the Tauri prerequisites (WebView2 is already present on Windows 11).

```bash
npm install
npm run tauri -- dev            # run in development
npm run tauri -- build          # release build + NSIS installer
```

Output:

- App: `src-tauri/target/release/mstream-desktop.exe`
- Installer: `src-tauri/target/release/bundle/nsis/mStream Desktop_0.2.0_x64-setup.exe`

Debug build (no installer): `npm run tauri -- build --debug --no-bundle` writes to `src-tauri/target/debug/mstream-desktop.exe`.

On Linux, install the packages listed in `.github/workflows/linux.yml`, then run `npm run tauri -- build --bundles deb,appimage`.

## Project layout

| Path | What it is |
| --- | --- |
| `src/` | React + TypeScript user interface |
| `src-tauri/` | Rust backend: server calls, token storage, audio stream proxy, tray, media keys |
| `src/brand/` | Theme colors and font |
| `src-tauri/tauri.conf.json` | Window, bundle, and installer settings |
| `docs/images/` | Screenshots used by the README and the website |
| `site/` | Source of the GitHub Pages website (built by `.github/workflows/website.yml`) |

## Credits

mStream is created by **Paul Sori** ([IrosTheBeggar](https://github.com/IrosTheBeggar)) and the [mStream contributors](https://github.com/IrosTheBeggar/mStream/graphs/contributors). The server is free software under the GNU General Public License v3.0: <https://github.com/IrosTheBeggar/mStream>.

This project is a separate client. It calls the mStream HTTP API and contains no mStream server code. "mStream" is used only to say which servers this app works with.

See [NOTICE.md](NOTICE.md) for details.

## License

GNU General Public License v3.0. See [LICENSE](LICENSE).
