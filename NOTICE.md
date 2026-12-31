# Notice and credits

## mStream

**mStream Desktop** is an unofficial desktop **client** for mStream music servers.

- mStream server: <https://github.com/IrosTheBeggar/mStream>
- Website: <https://mstream.io/>
- Author: Paul Sori (GitHub: [IrosTheBeggar](https://github.com/IrosTheBeggar)) and contributors
- License of the mStream server: GNU General Public License v3.0

**This project is a client only.** It needs an mStream server that you run yourself, or that someone runs for you. It does not include, start, or replace the mStream server. The server is a separate program made by the mStream project.

This project is **not** a fork of the mStream repository. It is a separate program that talks to a running mStream server over the server's own HTTP API. No mStream server source code, web player code, or artwork is copied into this project.

The name "mStream" is used only to describe which servers this app connects to. This project is not affiliated with or endorsed by the mStream project.

If you fork or publish this repository, GitHub may ask if you want to fork the mStream repo instead. Do not do that: a GitHub fork would copy the mStream server code and history, which this project is not. Keep this as its own repository and keep the credit above.

## Theme and font

The interface uses a dark and light theme defined in `src/brand/tokens/theme.css`, plus the Figtree font in `src/brand/fonts/`. Figtree is licensed under the SIL Open Font License; see `src/brand/fonts/OFL.txt`.

The brand packets and design input files are kept out of this repository by `.gitignore`.

## Libraries

- [Tauri](https://tauri.app/) (Apache-2.0 / MIT)
- [React](https://react.dev/) (MIT)
- [Rust crates](src-tauri/Cargo.toml): `reqwest`, `serde`, `serde_json`, `keyring`, `base64`, `urlencoding`, `tiny_http`, `souvlaki`, `tauri-plugin-single-instance`, `tauri-plugin-opener`
