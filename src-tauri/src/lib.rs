//! mStream Desktop — Rust backend.
//!
//! The frontend never talks to the server directly. Every call goes through a
//! command here, so the login token stays out of the webview. The token is kept
//! in the system key store (Windows Credential Manager, or Secret Service on
//! Linux) and only sent to the server as a header.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Duration;

use keyring::Entry;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, PlatformConfig};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};

mod normalize;

const KEYRING_SERVICE: &str = "mstream-desktop";
const USER_AGENT: &str = "mStream Desktop/0.1";
const RELEASES_PAGE: &str = "https://github.com/Comptech-Admin/mstream-desktop/releases";
const LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/Comptech-Admin/mstream-desktop/releases/latest";

// ── Errors ───────────────────────────────────────────────────────────────────

/// Error sent to the frontend. `code` tells the UI how to react:
/// "session" → show the sign-in screen again, "input" → fix what was typed,
/// "network" / "server" → show the message, "storage" → local file or keyring.
#[derive(Serialize, Debug, Clone)]
struct ApiError {
    code: &'static str,
    message: String,
}

impl ApiError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
    fn session(message: impl Into<String>) -> Self {
        Self::new("session", message)
    }
    fn network(message: impl Into<String>) -> Self {
        Self::new("network", message)
    }
    fn server(message: impl Into<String>) -> Self {
        Self::new("server", message)
    }
    fn input(message: impl Into<String>) -> Self {
        Self::new("input", message)
    }
    fn storage(message: impl Into<String>) -> Self {
        Self::new("storage", message)
    }
}

// ── State ────────────────────────────────────────────────────────────────────

#[derive(Clone, Default)]
struct AppState {
    /// Base URL of the server this window is talking to.
    base_url: Arc<Mutex<Option<String>>>,
    /// In-memory copy of the login token: (server base URL, token).
    token: Arc<Mutex<Option<(String, String)>>>,
    /// Port of the local audio stream proxy on 127.0.0.1.
    proxy_port: Arc<Mutex<Option<u16>>>,
    /// True when the server uses the old API shape (v6.2.0): folders come from
    /// /api/v1/ping and album songs are looked up without an album artist.
    legacy_api: Arc<Mutex<bool>>,
    /// Background loudness measurement for volume normalization.
    normalize: Arc<NormalizeShared>,
}

impl AppState {
    fn set_legacy_api(&self, legacy: bool) {
        if let Ok(mut guard) = self.legacy_api.lock() {
            *guard = legacy;
        }
    }

    fn is_legacy_api(&self) -> bool {
        self.legacy_api.lock().map(|guard| *guard).unwrap_or(false)
    }

    fn set_base_url(&self, base_url: &str) {
        if let Ok(mut guard) = self.base_url.lock() {
            *guard = Some(base_url.to_string());
        }
    }

    fn current_base_url(&self) -> Result<String, ApiError> {
        self.base_url
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
            .ok_or_else(|| ApiError::session("Sign in to your server first."))
    }

    fn token_for(&self, base_url: &str) -> Option<String> {
        let guard = self.token.lock().ok()?;
        match guard.as_ref() {
            Some((url, token)) if url == base_url => Some(token.clone()),
            _ => None,
        }
    }

    fn set_token(&self, base_url: &str, token: Option<String>) {
        if let Ok(mut guard) = self.token.lock() {
            *guard = token.map(|t| (base_url.to_string(), t));
        }
    }
}

// ── Data sent to the frontend ────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
struct Session {
    server_url: String,
    /// True when the server has no users and lets anyone in.
    public_mode: bool,
    version: Option<String>,
    instance_id: Option<String>,
    api_versions: Vec<String>,
    features: Value,
    username: Option<String>,
    vpaths: Vec<String>,
    admin: bool,
}

#[derive(Serialize, Debug)]
struct ConnectResult {
    /// "connected" | "login_required" | "no_server" | "error"
    status: &'static str,
    session: Option<Session>,
    server_url: Option<String>,
    error: Option<String>,
}

impl ConnectResult {
    fn new(status: &'static str, session: Option<Session>) -> Self {
        Self { status, session, server_url: None, error: None }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
struct TranscodePrefs {
    enabled: bool,
    codec: String,
    bitrate: String,
}

impl Default for TranscodePrefs {
    fn default() -> Self {
        Self {
            enabled: false,
            codec: "mp3".to_string(),
            bitrate: "192k".to_string(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
struct Settings {
    server_url: String,
    /// Name used at the last sign-in. Older servers do not report it.
    username: String,
    transcode: TranscodePrefs,
    /// Match the loudness of every song during playback. On by default.
    normalize_playback: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            server_url: String::new(),
            username: String::new(),
            transcode: TranscodePrefs::default(),
            normalize_playback: true,
        }
    }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

fn make_client() -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| ApiError::network(format!("Could not start the network client: {e}")))
}

/// Turn the typed address into a base URL. A missing scheme becomes https://.
fn normalize_url(input: &str) -> Result<String, ApiError> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(ApiError::input(
            "Enter the server address, for example https://music.example.com.",
        ));
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = reqwest::Url::parse(&with_scheme).map_err(|_| {
        ApiError::input(
            "That does not look like a server address. Use a full address like https://music.example.com.",
        )
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ApiError::input("Use an http:// or https:// address."));
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err(ApiError::input("The address has no server name."));
    }
    Ok(with_scheme)
}

/// Make a network error readable for the user.
fn describe_error(err: &reqwest::Error, base_url: &str) -> ApiError {
    if err.is_timeout() {
        return ApiError::network(
            "The server did not answer in time. Check the address and your connection.",
        );
    }

    let mut text = err.to_string();
    let mut source: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(err);
    while let Some(s) = source {
        text.push(' ');
        text.push_str(&s.to_string());
        source = s.source();
    }
    let lower = text.to_lowercase();
    let cert_problem = lower.contains("certificate")
        || lower.contains("unknown issuer")
        || lower.contains("invalid peer")
        || lower.contains("handshake")
        || lower.contains("self-signed")
        || lower.contains("self signed");
    if cert_problem {
        return ApiError::network(format!(
            "Could not verify the HTTPS certificate for {base_url}. This PC does not trust the server certificate."
        ));
    }
    if err.is_connect() {
        return ApiError::network(format!(
            "Could not reach the server at {base_url}. Check the address, the port and that the server is running."
        ));
    }
    if err.is_decode() {
        return ApiError::network(
            "The server sent an answer this app could not read. Check that the address is an mStream server.",
        );
    }
    ApiError::network(format!("The request to {base_url} failed: {err}"))
}

fn session_from_api(base_url: &str, api: &Value, public_mode: bool) -> Session {
    let user = &api["user"];
    Session {
        server_url: base_url.to_string(),
        public_mode,
        version: api["server"].as_str().map(str::to_string),
        instance_id: api["instanceId"].as_str().map(str::to_string),
        api_versions: api["apiVersions"]
            .as_array()
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
        features: api["features"].clone(),
        username: user["username"].as_str().map(str::to_string),
        vpaths: user["vpaths"]
            .as_array()
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
        admin: user["admin"].as_bool().unwrap_or(false),
    }
}

/// Build the session from the answer to GET /api.
///
/// Current servers put the signed-in user and folders under `user`. Older
/// servers (v6.2.0 and others) answer /api with only the version and API
/// list; their folders and capabilities come from GET /api/v1/ping.
async fn build_session(
    state: &AppState,
    client: &reqwest::Client,
    base: &str,
    token: Option<&str>,
    api: &Value,
    public_mode: bool,
    username_hint: Option<&str>,
) -> Result<Session, ApiError> {
    if api.get("user").is_some() {
        state.set_legacy_api(false);
        return Ok(session_from_api(base, api, public_mode));
    }

    state.set_legacy_api(true);
    let mut request = client.get(format!("{base}/api/v1/ping"));
    if let Some(t) = token {
        request = request.header("x-access-token", t);
    }
    let response = request.send().await.map_err(|e| describe_error(&e, base))?;
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(ApiError::session("Your sign-in has ended. Sign in again."));
    }
    if !status.is_success() {
        return Err(ApiError::server(format!(
            "The server answered with HTTP {} while loading your folders.",
            status.as_u16()
        )));
    }
    let ping: Value = response.json().await.map_err(|e| describe_error(&e, base))?;

    // Old servers do not say who is signed in. On v6.2.0 the admin routes
    // answer HTTP 405 to other accounts or when the admin API is locked, so a
    // good answer from the small admin config call means this is an admin.
    let mut admin = ping["admin"].as_bool().unwrap_or(public_mode);
    if ping.get("admin").is_none() {
        if let Some(t) = token {
            if let Ok(r) = client
                .get(format!("{base}/api/v1/admin/config"))
                .header("x-access-token", t)
                .send()
                .await
            {
                admin = r.status().is_success();
            }
        }
    }

    // The player reads transcode and the playable file types from features.
    let mut features = serde_json::Map::new();
    for key in ["transcode", "supportedAudioFiles"] {
        if let Some(value) = ping.get(key) {
            features.insert(key.to_string(), value.clone());
        }
    }

    Ok(Session {
        server_url: base.to_string(),
        public_mode,
        version: api["server"]
            .as_str()
            .or_else(|| ping["server"].as_str())
            .map(str::to_string),
        instance_id: ping["instanceId"].as_str().map(str::to_string),
        api_versions: api["apiVersions"]
            .as_array()
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
        features: Value::Object(features),
        username: if public_mode {
            None
        } else {
            ping["username"]
                .as_str()
                .map(str::to_string)
                .or_else(|| username_hint.map(str::to_string))
        },
        vpaths: ping["vpaths"]
            .as_array()
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
        admin,
    })
}

// ── Settings file ────────────────────────────────────────────────────────────

fn settings_path(app: &AppHandle) -> Result<PathBuf, ApiError> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| ApiError::storage(format!("Could not find the app settings folder: {e}")))?;
    Ok(dir.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> Result<Settings, ApiError> {
    let path = settings_path(app)?;
    match fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text)
            .map_err(|e| ApiError::storage(format!("The settings file is damaged: {e}"))),
        Err(_) => Ok(Settings::default()),
    }
}

fn write_settings(app: &AppHandle, settings: &Settings) -> Result<(), ApiError> {
    let path = settings_path(app)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)
            .map_err(|e| ApiError::storage(format!("Could not create the settings folder: {e}")))?;
    }
    let text = serde_json::to_string_pretty(settings)
        .map_err(|e| ApiError::storage(format!("Could not write the settings: {e}")))?;
    fs::write(&path, text)
        .map_err(|e| ApiError::storage(format!("Could not save the settings: {e}")))
}

fn save_server_url(app: &AppHandle, base_url: &str) -> Result<(), ApiError> {
    let mut settings = load_settings(app)?;
    if settings.server_url != base_url {
        settings.server_url = base_url.to_string();
        write_settings(app, &settings)?;
    }
    Ok(())
}

fn save_login(app: &AppHandle, base_url: &str, username: &str) -> Result<(), ApiError> {
    let mut settings = load_settings(app)?;
    if settings.server_url != base_url || settings.username != username {
        settings.server_url = base_url.to_string();
        settings.username = username.to_string();
        write_settings(app, &settings)?;
    }
    Ok(())
}

// ── Token in Windows Credential Manager ──────────────────────────────────────

fn keyring_entry(base_url: &str) -> Result<Entry, ApiError> {
    Entry::new(KEYRING_SERVICE, base_url)
        .map_err(|e| ApiError::storage(format!("Could not open Windows Credential Manager: {e}")))
}

fn stored_token(base_url: &str) -> Option<String> {
    keyring_entry(base_url).ok()?.get_password().ok()
}

fn save_token(state: &AppState, base_url: &str, token: &str) -> Result<(), ApiError> {
    keyring_entry(base_url)?.set_password(token).map_err(|e| {
        ApiError::storage(format!("Could not save the login token in Windows Credential Manager: {e}"))
    })?;
    state.set_token(base_url, Some(token.to_string()));
    Ok(())
}

fn forget_token(state: &AppState, base_url: &str) {
    state.set_token(base_url, None);
    if let Ok(entry) = keyring_entry(base_url) {
        // A missing entry is fine: the user is already signed out.
        let _ = entry.delete_credential();
    }
}

fn token_for_state(state: &AppState, base_url: &str) -> Option<String> {
    let token = state.token_for(base_url).or_else(|| stored_token(base_url));
    if let Some(t) = &token {
        state.set_token(base_url, Some(t.clone()));
    }
    token
}

// ── Auth commands ────────────────────────────────────────────────────────────

/// Probe a server. Calls GET /api, with the saved token when there is one.
#[tauri::command]
async fn connect(
    app: AppHandle,
    state: State<'_, AppState>,
    server_url: String,
) -> Result<ConnectResult, ApiError> {
    let base = normalize_url(&server_url)?;
    let client = make_client()?;
    let token = token_for_state(&state, &base);

    let mut request = client.get(format!("{base}/api"));
    if let Some(t) = &token {
        request = request.header("x-access-token", t);
    }
    let response = request.send().await.map_err(|e| describe_error(&e, &base))?;
    let status = response.status();

    if status == reqwest::StatusCode::UNAUTHORIZED {
        // The saved token is missing, expired, or the server was rebuilt.
        if token.is_some() {
            forget_token(&state, &base);
        }
        save_server_url(&app, &base)?;
        state.set_base_url(&base);
        let mut result = ConnectResult::new("login_required", None);
        result.server_url = Some(base);
        return Ok(result);
    }
    if !status.is_success() {
        return Err(ApiError::server(format!(
            "The server answered with HTTP {}. Check that the address is your mStream server.",
            status.as_u16()
        )));
    }

    let api: Value = response.json().await.map_err(|e| describe_error(&e, &base))?;
    let public_mode = token.is_none();
    // The saved login name belongs to the saved server, and never to public mode.
    let username_hint = load_settings(&app)
        .ok()
        .filter(|s| !public_mode && s.server_url == base)
        .map(|s| s.username)
        .filter(|s| !s.is_empty());
    let session = build_session(
        &state,
        &client,
        &base,
        token.as_deref(),
        &api,
        public_mode,
        username_hint.as_deref(),
    )
    .await?;
    save_server_url(&app, &base)?;
    state.set_base_url(&base);
    Ok(ConnectResult::new("connected", Some(session)))
}

/// Sign in with username and password. Saves the token on success.
#[tauri::command]
async fn login(
    app: AppHandle,
    state: State<'_, AppState>,
    server_url: String,
    username: String,
    password: String,
) -> Result<Session, ApiError> {
    let base = normalize_url(&server_url)?;
    if username.trim().is_empty() {
        return Err(ApiError::input("Enter your username."));
    }
    if password.is_empty() {
        return Err(ApiError::input("Enter your password."));
    }
    let client = make_client()?;

    let response = client
        .post(format!("{base}/api/v1/auth/login"))
        .json(&json!({ "username": username.trim(), "password": password }))
        .send()
        .await
        .map_err(|e| describe_error(&e, &base))?;
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::BAD_REQUEST {
        return Err(ApiError::input("Wrong username or password. Try again."));
    }
    if !status.is_success() {
        return Err(ApiError::server(format!(
            "Login failed. The server answered with HTTP {}.",
            status.as_u16()
        )));
    }

    let body: Value = response.json().await.map_err(|e| describe_error(&e, &base))?;
    let token = body["token"]
        .as_str()
        .ok_or_else(|| ApiError::server("The server did not send a login token."))?
        .to_string();

    // Read the server info with the new token before saving it.
    let api_response = client
        .get(format!("{base}/api"))
        .header("x-access-token", &token)
        .send()
        .await
        .map_err(|e| describe_error(&e, &base))?;
    let api_status = api_response.status();
    if !api_status.is_success() {
        return Err(ApiError::server(format!(
            "Signed in, but the server refused the new session (HTTP {}).",
            api_status.as_u16()
        )));
    }
    let api: Value = api_response.json().await.map_err(|e| describe_error(&e, &base))?;

    let username = username.trim();
    let session = build_session(
        &state,
        &client,
        &base,
        Some(token.as_str()),
        &api,
        false,
        Some(username),
    )
    .await?;
    save_token(&state, &base, &token)?;
    save_login(&app, &base, username)?;
    state.set_base_url(&base);
    Ok(session)
}

/// Start-up check: use the saved server and the saved token, if any.
#[tauri::command]
async fn restore(app: AppHandle, state: State<'_, AppState>) -> Result<ConnectResult, ApiError> {
    let settings = match load_settings(&app) {
        Ok(s) => s,
        Err(err) => {
            let mut result = ConnectResult::new("error", None);
            result.error = Some(err.message);
            return Ok(result);
        }
    };
    if settings.server_url.trim().is_empty() {
        return Ok(ConnectResult::new("no_server", None));
    }
    let base = match normalize_url(&settings.server_url) {
        Ok(b) => b,
        Err(err) => {
            let mut result = ConnectResult::new("no_server", None);
            result.error = Some(err.message);
            return Ok(result);
        }
    };
    let client = match make_client() {
        Ok(c) => c,
        Err(err) => {
            let mut result = ConnectResult::new("error", None);
            result.server_url = Some(base);
            result.error = Some(err.message);
            return Ok(result);
        }
    };
    let token = token_for_state(&state, &base);

    let mut request = client.get(format!("{base}/api"));
    if let Some(t) = &token {
        request = request.header("x-access-token", t);
    }
    let response = match request.send().await {
        Ok(r) => r,
        // Saved server is down or offline: show the connect screen with the error.
        Err(e) => {
            let mut result = ConnectResult::new("error", None);
            result.error = Some(format!(
                "Could not reach {} this time. {}",
                base,
                describe_error(&e, &base).message
            ));
            result.server_url = Some(base);
            return Ok(result);
        }
    };
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        if token.is_some() {
            forget_token(&state, &base);
        }
        state.set_base_url(&base);
        let mut result = ConnectResult::new("login_required", None);
        result.server_url = Some(base);
        return Ok(result);
    }
    if !status.is_success() {
        let mut result = ConnectResult::new("error", None);
        result.error = Some(format!("The server answered with HTTP {}.", status.as_u16()));
        result.server_url = Some(base);
        return Ok(result);
    }
    let api: Value = match response.json().await {
        Ok(v) => v,
        Err(e) => {
            let mut result = ConnectResult::new("error", None);
            result.error = Some(describe_error(&e, &base).message);
            result.server_url = Some(base);
            return Ok(result);
        }
    };
    let username_hint = Some(settings.username.as_str()).filter(|s| !s.is_empty());
    let session = match build_session(
        &state,
        &client,
        &base,
        token.as_deref(),
        &api,
        token.is_none(),
        username_hint.as_deref(),
    )
    .await
    {
        Ok(session) => session,
        Err(err) if err.code == "session" => {
            if token.is_some() {
                forget_token(&state, &base);
            }
            state.set_base_url(&base);
            let mut result = ConnectResult::new("login_required", None);
            result.server_url = Some(base);
            return Ok(result);
        }
        Err(err) => {
            let mut result = ConnectResult::new("error", None);
            result.error = Some(err.message);
            result.server_url = Some(base);
            return Ok(result);
        }
    };
    state.set_base_url(&base);
    Ok(ConnectResult::new("connected", Some(session)))
}

/// Sign out. Removes the token but remembers the server address.
#[tauri::command]
fn logout(app: AppHandle, state: State<'_, AppState>) -> Result<(), ApiError> {
    let settings = load_settings(&app)?;
    if !settings.server_url.is_empty() {
        forget_token(&state, &settings.server_url);
    }
    state.set_token("", None);
    state.normalize.clear_queue();
    Ok(())
}

#[tauri::command]
fn get_settings(app: AppHandle) -> Result<Settings, ApiError> {
    load_settings(&app)
}

/// App version, shown at the bottom of the side menu.
#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

// ── Update check ─────────────────────────────────────────────────────────────

#[derive(Serialize, Debug, Clone)]
struct UpdateInfo {
    available: bool,
    current: String,
    latest: Option<String>,
    url: String,
}

/// True when `latest` is a newer version than `current`. Accepts a leading "v"
/// and ignores a pre-release suffix such as "-beta.1". Bad input gives false.
fn is_newer_version(latest: &str, current: &str) -> bool {
    fn parts(version: &str) -> Option<Vec<u64>> {
        let version = version.trim().trim_start_matches(['v', 'V']);
        let core = version.split(['-', '+']).next()?;
        let list: Vec<u64> = core
            .split('.')
            .map(|p| p.parse().ok())
            .collect::<Option<_>>()?;
        if list.is_empty() { None } else { Some(list) }
    }
    let (Some(latest), Some(current)) = (parts(latest), parts(current)) else {
        return false;
    };
    for i in 0..latest.len().max(current.len()) {
        let a = latest.get(i).copied().unwrap_or(0);
        let b = current.get(i).copied().unwrap_or(0);
        if a != b {
            return a > b;
        }
    }
    false
}

/// Ask GitHub for the latest published release. `/releases/latest` skips drafts
/// and pre-releases. The check is silent: the UI hides any error.
#[tauri::command]
async fn check_for_update() -> Result<UpdateInfo, ApiError> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let client = make_client()?;
    let response = client
        .get(LATEST_RELEASE_API)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| ApiError::network(format!("Could not check GitHub for updates: {e}")))?;
    if !response.status().is_success() {
        return Err(ApiError::server(format!(
            "GitHub answered with HTTP {} while checking for updates.",
            response.status().as_u16()
        )));
    }
    let release: Value = response
        .json()
        .await
        .map_err(|e| ApiError::network(format!("Could not read the GitHub release: {e}")))?;
    let tag = release["tag_name"].as_str().map(str::trim).unwrap_or("");
    let latest = tag.trim_start_matches(['v', 'V']).to_string();
    let available = !latest.is_empty() && is_newer_version(&latest, &current);
    let url = release["html_url"]
        .as_str()
        .filter(|u| u.starts_with("https://github.com/Comptech-Admin/mstream-desktop/releases/"))
        .unwrap_or(RELEASES_PAGE)
        .to_string();
    Ok(UpdateInfo {
        available,
        current,
        latest: if latest.is_empty() { None } else { Some(latest) },
        url,
    })
}

// ── Shared API call ──────────────────────────────────────────────────────────

/// Send one authenticated call to the current server and return the JSON answer.
async fn call(
    state: &AppState,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, ApiError> {
    let base = state.current_base_url()?;
    let client = make_client()?;
    let token = token_for_state(state, &base)
        .ok_or_else(|| ApiError::session("Sign in to your server first."))?;

    let url = format!("{base}{path}");
    let mut request = client.request(method, &url).header("x-access-token", &token);
    if let Some(payload) = body {
        request = request.json(&payload);
    }
    let response = request.send().await.map_err(|e| describe_error(&e, &base))?;
    let status = response.status();
    let text = response.text().await.map_err(|e| describe_error(&e, &base))?;

    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(ApiError::session("Your sign-in has ended. Sign in again."));
    }
    if !status.is_success() {
        let detail = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| {
                v["error"]
                    .as_str()
                    .or_else(|| v["message"].as_str())
                    .map(str::to_string)
            })
            .filter(|m| !m.trim().is_empty());
        return Err(ApiError::server(match detail {
            Some(message) => format!("The server refused the request: {message}"),
            None => format!("The server answered with HTTP {}.", status.as_u16()),
        }));
    }
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str::<Value>(&text)
        .map_err(|_| ApiError::server("The server sent an answer this app could not read."))
}

// ── Library commands (Phase 2) ───────────────────────────────────────────────

#[tauri::command]
async fn lib_artists(state: State<'_, AppState>) -> Result<Value, ApiError> {
    let answer = call(&state, reqwest::Method::GET, "/api/v1/db/artists", None).await?;
    Ok(answer["artists"].clone())
}

#[tauri::command]
async fn lib_albums(state: State<'_, AppState>) -> Result<Value, ApiError> {
    let answer = call(&state, reqwest::Method::GET, "/api/v1/db/albums", None).await?;
    Ok(answer["albums"].clone())
}

#[tauri::command]
async fn lib_artist_albums(state: State<'_, AppState>, artist: String) -> Result<Value, ApiError> {
    let answer = call(
        &state,
        reqwest::Method::POST,
        "/api/v1/db/artists-albums",
        Some(json!({ "artist": artist })),
    )
    .await?;
    Ok(answer["albums"].clone())
}

#[tauri::command]
async fn lib_album_songs(
    state: State<'_, AppState>,
    album: Option<String>,
    album_artist: Option<String>,
    year: Option<i64>,
) -> Result<Value, ApiError> {
    let name = album.filter(|a| !a.trim().is_empty());
    let mut body = json!({ "album": name });
    // v6.2.0 has no album_artist field on album-songs; album and year are enough.
    if !state.is_legacy_api() {
        if let Some(artist) = album_artist.filter(|a| !a.trim().is_empty()) {
            body["album_artist"] = json!(artist);
        }
    }
    if let Some(y) = year {
        body["year"] = json!(y);
    }
    call(&state, reqwest::Method::POST, "/api/v1/db/album-songs", Some(body)).await
}

#[tauri::command]
async fn lib_genres(state: State<'_, AppState>) -> Result<Value, ApiError> {
    let answer = call(&state, reqwest::Method::GET, "/api/v1/db/genres", None).await?;
    Ok(answer["genres"].clone())
}

#[tauri::command]
async fn lib_genre_songs(state: State<'_, AppState>, genre: String) -> Result<Value, ApiError> {
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/db/genre-songs",
        Some(json!({ "genre": genre })),
    )
    .await
}

#[tauri::command]
async fn lib_recent(state: State<'_, AppState>, limit: u32) -> Result<Value, ApiError> {
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/db/recent/added",
        Some(json!({ "limit": limit })),
    )
    .await
}

#[tauri::command]
async fn lib_search(state: State<'_, AppState>, query: String) -> Result<Value, ApiError> {
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/db/search",
        Some(json!({ "search": query })),
    )
    .await
}

/// Fetch one cover image and return it as a data URL. The token is sent when
/// there is one: new servers ignore it here, v6.2.0 requires it.
#[tauri::command]
async fn album_art(
    state: State<'_, AppState>,
    file: String,
    compress: Option<String>,
) -> Result<Option<String>, ApiError> {
    use base64::Engine as _;

    let file = file.trim();
    if file.is_empty() {
        return Ok(None);
    }
    let base = state.current_base_url()?;
    let client = make_client()?;
    let mut url = format!("{base}/album-art/{}", urlencoding::encode(file));
    // Covers are stored as zl-<file> and zs-<file>; the server adds the "z".
    let size = match compress.as_deref() {
        Some("zl") => Some("l"),
        Some("zs") => Some("s"),
        _ => None,
    };
    if let Some(size) = size {
        url.push_str(&format!("?compress={}", urlencoding::encode(size)));
    }
    let mut request = client.get(&url);
    if let Some(token) = token_for_state(&state, &base) {
        request = request.header("x-access-token", token);
    }
    let response = request.send().await.map_err(|e| describe_error(&e, &base))?;
    if !response.status().is_success() {
        return Ok(None);
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();
    if !content_type.starts_with("image/") {
        return Ok(None);
    }
    let bytes = response.bytes().await.map_err(|e| describe_error(&e, &base))?;
    if bytes.is_empty() || bytes.len() > 12 * 1024 * 1024 {
        return Ok(None);
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(Some(format!("data:{content_type};base64,{encoded}")))
}

// ── Playlists and lyrics (Phase 4) ───────────────────────────────────────────

/// All playlists of the signed-in account: [{ name }].
#[tauri::command]
async fn playlists(state: State<'_, AppState>) -> Result<Value, ApiError> {
    call(&state, reqwest::Method::GET, "/api/v1/playlist/getall", None).await
}

/// Playlist tracks in order. Each has a playlist track id, a filepath and metadata.
#[tauri::command]
async fn playlist_songs(state: State<'_, AppState>, name: String) -> Result<Value, ApiError> {
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/playlist/load",
        Some(json!({ "playlistname": name })),
    )
    .await
}

#[tauri::command]
async fn playlist_create(state: State<'_, AppState>, title: String) -> Result<Value, ApiError> {
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/playlist/new",
        Some(json!({ "title": title })),
    )
    .await
}

#[tauri::command]
async fn playlist_rename(
    state: State<'_, AppState>,
    old_name: String,
    new_name: String,
) -> Result<Value, ApiError> {
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/playlist/rename",
        Some(json!({ "oldName": old_name, "newName": new_name })),
    )
    .await
}

#[tauri::command]
async fn playlist_delete(state: State<'_, AppState>, name: String) -> Result<Value, ApiError> {
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/playlist/delete",
        Some(json!({ "playlistname": name })),
    )
    .await
}

/// Add one track (by filepath) to the end of a playlist.
#[tauri::command]
async fn playlist_add(
    state: State<'_, AppState>,
    name: String,
    song: String,
) -> Result<Value, ApiError> {
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/playlist/add-song",
        Some(json!({ "playlist": name, "song": song })),
    )
    .await
}

/// Remove one track from a playlist by its playlist track id.
#[tauri::command]
async fn playlist_remove(state: State<'_, AppState>, id: i64) -> Result<Value, ApiError> {
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/playlist/remove-song",
        Some(json!({ "id": id })),
    )
    .await
}

/// Lyrics for one track. Returns null when the track has none, and also when
/// the server has no lyrics route (v6.2.0 answers HTTP 404 there).
#[tauri::command]
async fn track_lyrics(state: State<'_, AppState>, path: String) -> Result<Value, ApiError> {
    let path = path.trim();
    if path.is_empty() {
        return Ok(Value::Null);
    }
    let base = state.current_base_url()?;
    let client = make_client()?;
    let token = token_for_state(&state, &base)
        .ok_or_else(|| ApiError::session("Sign in to your server first."))?;
    let url = format!("{base}/api/v1/lyrics?path={}", urlencoding::encode(path));
    let response = client
        .get(&url)
        .header("x-access-token", token)
        .send()
        .await
        .map_err(|e| describe_error(&e, &base))?;
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(ApiError::session("Your sign-in has ended. Sign in again."));
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(Value::Null);
    }
    if !status.is_success() {
        return Err(ApiError::server(format!(
            "The server answered with HTTP {} while loading lyrics.",
            status.as_u16()
        )));
    }
    let body: Value = response.json().await.map_err(|e| describe_error(&e, &base))?;
    Ok(body)
}

// ── Player (Phase 3) ─────────────────────────────────────────────────────────

fn valid_codec(codec: &str) -> bool {
    matches!(codec, "mp3" | "opus" | "aac")
}

fn valid_bitrate(bitrate: &str) -> bool {
    matches!(bitrate, "64k" | "96k" | "128k" | "192k" | "256k" | "320k")
}

/// Bitrate the server accepts for a codec. Opus and AAC stop at 192k.
fn codec_bitrate<'a>(codec: &str, bitrate: &'a str) -> &'a str {
    if codec != "mp3" && matches!(bitrate, "256k" | "320k") {
        "192k"
    } else {
        bitrate
    }
}

/// Save the transcode choice for playback.
#[tauri::command]
fn set_transcode(
    app: AppHandle,
    enabled: bool,
    codec: String,
    bitrate: String,
) -> Result<Settings, ApiError> {
    if !valid_codec(&codec) {
        return Err(ApiError::input("Pick mp3, opus or aac."));
    }
    if !valid_bitrate(&bitrate) {
        return Err(ApiError::input("Pick a bitrate from the list."));
    }
    let mut settings = load_settings(&app)?;
    settings.transcode = TranscodePrefs { enabled, codec, bitrate };
    write_settings(&app, &settings)?;
    Ok(settings)
}

/// Turn volume normalization on or off. On by default. The background
/// measurement pauses while it is off.
#[tauri::command]
fn set_normalize(app: AppHandle, state: State<'_, AppState>, enabled: bool) -> Result<Settings, ApiError> {
    let mut settings = load_settings(&app)?;
    settings.normalize_playback = enabled;
    write_settings(&app, &settings)?;
    state.normalize.set_enabled(enabled);
    Ok(settings)
}

const ADMIN_ONLY: &str = "Only a server admin can change folder access. Ask the server admin to turn on folder access for this account in the mStream server admin.";

/// Give the signed-in admin account access to every folder on the server.
/// The server links folders to accounts in user_libraries; `/api/v1/admin/users/vpaths`
/// replaces that list, so this sends all folder names, then reloads the session.
#[tauri::command]
async fn grant_all_libraries(app: AppHandle, state: State<'_, AppState>) -> Result<Session, ApiError> {
    let base = state.current_base_url()?;
    let client = make_client()?;
    let api = call(&state, reqwest::Method::GET, "/api", None).await?;

    let username: String;
    if api.get("user").is_some() {
        if api["user"]["admin"].as_bool() != Some(true) {
            return Err(ApiError::input(ADMIN_ONLY));
        }
        if api.get("admin").is_none() {
            return Err(ApiError::input(
                "The server has its admin API locked. Turn on folder access for this account in the server settings.",
            ));
        }
        username = api["user"]["username"]
            .as_str()
            .filter(|name| !name.trim().is_empty())
            .ok_or_else(|| ApiError::server("The server did not say which account is signed in."))?
            .to_string();
    } else {
        // Older server (v6.2.0): /api has no user info. Use the saved login
        // name. The admin routes answer HTTP 405 to other accounts and when
        // the admin API is locked.
        username = load_settings(&app)?.username;
        if username.trim().is_empty() {
            return Err(ApiError::input("Sign out and sign in again, then try this button."));
        }
        if call(&state, reqwest::Method::GET, "/api/v1/admin/config", None).await.is_err() {
            return Err(ApiError::input(ADMIN_ONLY));
        }
    }

    let libraries = call(&state, reqwest::Method::GET, "/api/v1/admin/directories", None).await?;
    let names: Vec<String> = libraries
        .as_object()
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default();
    if names.is_empty() {
        return Err(ApiError::input(
            "The server has no music folders yet. Add a folder in the mStream server admin first.",
        ));
    }
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/admin/users/vpaths",
        Some(json!({ "username": username, "vpaths": names })),
    )
    .await?;

    let token = token_for_state(&state, &base);
    let refreshed = call(&state, reqwest::Method::GET, "/api", None).await?;
    build_session(&state, &client, &base, token.as_deref(), &refreshed, false, Some(&username)).await
}

/// Auto DJ: ask the server for a random song from the allowed folders and skip
/// the songs it picked before. Returns { songs, ignoreList } from the server.
#[tauri::command]
async fn dj_pick(
    state: State<'_, AppState>,
    // Written as ignore_v_paths: Tauri turns underscores into word breaks, so
    // this becomes ignoreVPaths for the webview call.
    ignore_v_paths: Vec<String>,
    ignore_list: Vec<i64>,
) -> Result<Value, ApiError> {
    call(
        &state,
        reqwest::Method::POST,
        "/api/v1/db/random-songs",
        Some(json!({ "ignoreVPaths": ignore_v_paths, "ignoreList": ignore_list })),
    )
    .await
}

/// Address of the local audio stream proxy. The webview sends audio here so the
/// token never leaves the Rust side.
#[tauri::command]
fn stream_base(state: State<'_, AppState>) -> Result<String, ApiError> {
    let port = state
        .proxy_port
        .lock()
        .ok()
        .and_then(|guard| *guard)
        .ok_or_else(|| ApiError::server("The audio player is not ready. Restart the app."))?;
    Ok(format!("http://127.0.0.1:{port}"))
}

/// One long-lived client for audio streams: no total timeout, so long tracks
/// and transcodes can run for as long as the user listens.
fn proxy_client() -> &'static reqwest::blocking::Client {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .user_agent(USER_AGENT)
            .build()
            .unwrap_or_else(|_| reqwest::blocking::Client::new())
    })
}

fn push_header(headers: &mut Vec<tiny_http::Header>, name: &str, value: &str) {
    if let Ok(header) = tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes()) {
        headers.push(header);
    }
}

/// Origins the app's own webview uses: WebView2 on Windows, WebKitGTK on
/// Linux, and the Vite dev server. No other site may read the audio proxy.
fn webview_origin(request: &tiny_http::Request) -> Option<String> {
    let origin = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("origin"))
        .map(|h| h.value.as_str().trim().to_string())?;
    let allowed = matches!(
        origin.as_str(),
        "http://tauri.localhost"
            | "https://tauri.localhost"
            | "tauri://localhost"
            | "http://localhost:1420"
            | "http://127.0.0.1:1420"
    );
    allowed.then_some(origin)
}

fn add_cors_headers(headers: &mut Vec<tiny_http::Header>, origin: &str) {
    push_header(headers, "Access-Control-Allow-Origin", origin);
    push_header(headers, "Vary", "Origin");
    push_header(
        headers,
        "Access-Control-Expose-Headers",
        "Content-Length, Content-Range, Accept-Ranges",
    );
}

/// Encode each path part for the server's /media/ and /transcode/ routes.
fn encode_media_path(filepath: &str) -> String {
    filepath
        .split('/')
        .filter(|part| !part.is_empty())
        .map(|part| urlencoding::encode(part).into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

/// Start the local stream proxy on 127.0.0.1 with a free port.
fn start_proxy(state: AppState) -> Result<u16, String> {
    let server = tiny_http::Server::http(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let port = server
        .server_addr()
        .to_ip()
        .map(|addr| addr.port())
        .ok_or_else(|| "The stream proxy has no port.".to_string())?;
    std::thread::spawn(move || {
        for request in server.incoming_requests() {
            let state = state.clone();
            std::thread::spawn(move || handle_stream_request(request, state));
        }
    });
    Ok(port)
}

/// Forward one audio request to the server with the token and stream the answer back.
///
/// Local paths:
///   /media?f=<filepath>                              direct file stream
///   /transcode?f=<filepath>&c=<codec>&b=<bitrate>&o=<seconds>   server transcode
fn handle_stream_request(request: tiny_http::Request, state: AppState) {
    let method_text = request.method().as_str().to_ascii_uppercase();
    let is_head = method_text == "HEAD";
    // The webview sends an Origin header on CORS requests (the Web Audio path
    // for boosted songs). Only the app's own origins may read the answer.
    let origin = webview_origin(&request);
    if method_text == "OPTIONS" {
        let mut headers: Vec<tiny_http::Header> = Vec::new();
        if let Some(origin) = &origin {
            push_header(&mut headers, "Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
            push_header(&mut headers, "Access-Control-Allow-Headers", "Range");
            push_header(&mut headers, "Access-Control-Max-Age", "600");
            add_cors_headers(&mut headers, origin);
        }
        let mut response = tiny_http::Response::empty(204);
        for header in headers {
            response.add_header(header);
        }
        let _ = request.respond(response);
        return;
    }
    let raw_url = request.url().to_string();
    let parsed = match reqwest::Url::parse(&format!("http://proxy{raw_url}")) {
        Ok(url) => url,
        Err(_) => {
            let _ = request.respond(tiny_http::Response::from_string("Bad request").with_status_code(400));
            return;
        }
    };
    let kind = parsed.path().trim_matches('/').to_string();
    let mut filepath = String::new();
    let mut codec = String::new();
    let mut bitrate = String::new();
    let mut offset: Option<f64> = None;
    for (key, value) in parsed.query_pairs() {
        match key.as_ref() {
            "f" => filepath = value.into_owned(),
            "c" => codec = value.into_owned(),
            "b" => bitrate = value.into_owned(),
            "o" => offset = value.parse::<f64>().ok(),
            _ => {}
        }
    }
    if (kind != "media" && kind != "transcode") || filepath.trim().is_empty() {
        let _ = request.respond(tiny_http::Response::from_string("Not found").with_status_code(404));
        return;
    }

    let base = match state.current_base_url() {
        Ok(base) => base,
        Err(_) => {
            let _ = request.respond(tiny_http::Response::from_string("Sign in first").with_status_code(401));
            return;
        }
    };
    let token = state.token_for(&base).or_else(|| token_for_state(&state, &base));

    let encoded = encode_media_path(&filepath);

    let upstream_url = if kind == "transcode" {
        let mut query: Vec<String> = Vec::new();
        if valid_codec(&codec) {
            query.push(format!("codec={codec}"));
        }
        if valid_bitrate(&bitrate) {
            query.push(format!("bitrate={}", codec_bitrate(&codec, &bitrate)));
        }
        if let Some(seconds) = offset.filter(|s| *s > 0.05) {
            query.push(format!("offset={seconds:.3}"));
        }
        if query.is_empty() {
            format!("{base}/transcode/{encoded}")
        } else {
            format!("{base}/transcode/{encoded}?{}", query.join("&"))
        }
    } else {
        format!("{base}/media/{encoded}")
    };

    let range = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("range"))
        .map(|h| h.value.as_str().to_string());

    let method = if is_head { reqwest::Method::HEAD } else { reqwest::Method::GET };
    let mut builder = proxy_client().request(method, &upstream_url);
    if let Some(t) = &token {
        builder = builder.header("x-access-token", t);
    }
    if let Some(r) = &range {
        builder = builder.header(reqwest::header::RANGE, r);
    }

    let upstream = match builder.send() {
        Ok(response) => response,
        Err(err) => {
            let message = describe_error(&err, &base).message;
            let _ = request.respond(tiny_http::Response::from_string(message).with_status_code(502));
            return;
        }
    };

    let status = upstream.status();
    let code = status.as_u16();
    let header_text = |name: reqwest::header::HeaderName| -> Option<String> {
        upstream
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let content_type = header_text(reqwest::header::CONTENT_TYPE);
    let content_range = header_text(reqwest::header::CONTENT_RANGE);
    let accept_ranges = header_text(reqwest::header::ACCEPT_RANGES);
    let length = upstream
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok());

    let mut headers: Vec<tiny_http::Header> = Vec::new();
    let mut push = |name: &[u8], value: Option<String>| {
        if let Some(value) = value {
            if let Ok(header) = tiny_http::Header::from_bytes(name, value.as_bytes()) {
                headers.push(header);
            }
        }
    };
    push(b"Content-Type", content_type);
    push(b"Content-Range", content_range);
    push(b"Accept-Ranges", accept_ranges);
    if let Some(origin) = &origin {
        add_cors_headers(&mut headers, origin);
    }

    // Pass the length only for successful answers; errors and live transcodes
    // have no known size and go back chunked.
    let data_length = if (200..300).contains(&code) { length } else { None };
    let response = tiny_http::Response::new(
        tiny_http::StatusCode(code),
        headers,
        upstream,
        data_length,
        None,
    );
    let _ = request.respond(response);
}

// ── Volume normalization ─────────────────────────────────────────────────────

/// One song's cached loudness result. `duration` is the track length from the
/// library metadata when it was measured; a different length means the file
/// changed and the song is measured again.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct LoudnessEntry {
    gain_db: f64,
    #[serde(default)]
    duration: Option<f64>,
}

/// One song to measure. `duration` is the length from the library metadata.
#[derive(Deserialize, Clone, Debug)]
struct NormalizeItem {
    path: String,
    #[serde(default)]
    duration: Option<f64>,
}

/// Answer of normalize_lookup: the gain for each song already measured.
#[derive(Serialize, Clone, Debug)]
struct GainInfo {
    gain_db: f64,
}

/// Sent as "normalize-ready" when the background worker finishes a song.
#[derive(Serialize, Clone, Debug)]
struct GainReady {
    path: String,
    gain_db: f64,
}

#[derive(Default)]
struct NormalizeState {
    /// Songs waiting for a measurement, in the order the player asked for them.
    queue: VecDeque<NormalizeItem>,
    /// Paths that are waiting or being measured now (no duplicates).
    in_use: HashSet<String>,
    /// The path the worker is measuring right now.
    current: Option<String>,
}

/// Shared state of the background loudness worker. It wakes only when it has
/// work and normalization is on, so it uses no CPU while idle.
struct NormalizeShared {
    enabled: AtomicBool,
    state: Mutex<NormalizeState>,
    wake: Condvar,
    /// Cached results per server URL: server → file path → result.
    cache: Mutex<HashMap<String, HashMap<String, LoudnessEntry>>>,
}

impl Default for NormalizeShared {
    fn default() -> Self {
        Self {
            enabled: AtomicBool::new(true),
            state: Mutex::new(NormalizeState::default()),
            wake: Condvar::new(),
            cache: Mutex::new(HashMap::new()),
        }
    }
}

impl NormalizeShared {
    fn set_enabled(&self, enabled: bool) {
        // Hold the worker's mutex across the flag change and the wake-up. A
        // worker that is about to wait then cannot miss the notification.
        let guard = self.state.lock();
        self.enabled.store(enabled, Ordering::Relaxed);
        self.wake.notify_all();
        drop(guard);
    }

    /// Sign-out drops the waiting work. A song being measured finishes or
    /// fails on its own; its path stays marked so a quick sign-in cannot queue
    /// it twice.
    fn clear_queue(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.queue.clear();
            guard.in_use.clear();
            let current = guard.current.clone();
            if let Some(current) = current {
                guard.in_use.insert(current);
            }
        }
    }
}

/// Two lengths match when they are within 2.5 seconds. Library metadata and
/// the decoded audio can differ by a fraction of a second.
fn durations_match(cached: Option<f64>, current: Option<f64>) -> bool {
    match (cached, current) {
        (Some(a), Some(b)) => (a - b).abs() <= 2.5,
        _ => true,
    }
}

fn normalize_cache_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("normalize_cache.json"))
}

fn save_normalize_cache(app: &AppHandle, text: &str) {
    let Some(path) = normalize_cache_path(app) else {
        return;
    };
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    // Write a temp file, then swap it in, so a crash cannot leave half a file.
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, text).is_ok() {
        let _ = fs::rename(&tmp, &path);
    }
}

/// Load the setting and the cache, then start the worker. Called once at start.
fn init_normalizer(app: AppHandle, state: AppState) {
    if let Ok(settings) = load_settings(&app) {
        state.normalize.enabled.store(settings.normalize_playback, Ordering::Relaxed);
    }
    if let Some(path) = normalize_cache_path(&app) {
        if let Ok(text) = fs::read_to_string(&path) {
            match serde_json::from_str::<HashMap<String, HashMap<String, LoudnessEntry>>>(&text) {
                Ok(parsed) => {
                    if let Ok(mut guard) = state.normalize.cache.lock() {
                        *guard = parsed;
                    }
                }
                // A damaged cache only costs a new measurement.
                Err(err) => eprintln!("loudness cache ignored: {err}"),
            }
        }
    }
    let _ = std::thread::Builder::new()
        .name("loudness".to_string())
        .spawn(move || normalize_worker(app, state));
}

/// The frontend asks for saved gains with `measure` off, which only reads the
/// local cache. For a song that starts to play, it sends that one song with
/// `measure` on: cached songs come back with their gain, and the rest go to
/// the background worker. Songs waiting in the queue are never sent with
/// `measure` on, so they are not downloaded ahead of time.
#[tauri::command]
fn normalize_lookup(
    state: State<'_, AppState>,
    items: Vec<NormalizeItem>,
    measure: bool,
) -> HashMap<String, GainInfo> {
    let mut out: HashMap<String, GainInfo> = HashMap::new();
    let Ok(base) = state.current_base_url() else {
        return out;
    };
    let mut missing: Vec<NormalizeItem> = Vec::new();
    {
        let Ok(cache) = state.normalize.cache.lock() else {
            return out;
        };
        let server = cache.get(&base);
        let mut seen: HashSet<&str> = HashSet::new();
        for item in &items {
            // Keep the path exactly as the player sends it, so the answer keys
            // match the file paths the frontend looks up.
            let path = item.path.as_str();
            if path.trim().is_empty() || !seen.insert(path) {
                continue;
            }
            if let Some(entry) = server.and_then(|map| map.get(path)) {
                if durations_match(entry.duration, item.duration) {
                    out.insert(path.to_string(), GainInfo { gain_db: entry.gain_db });
                    continue;
                }
            }
            if measure {
                missing.push(NormalizeItem {
                    path: path.to_string(),
                    duration: item.duration.filter(|d| d.is_finite() && *d > 0.0),
                });
            }
        }
    }
    if !measure || missing.is_empty() {
        return out;
    }
    if let Ok(mut guard) = state.normalize.state.lock() {
        // The newest request goes first. Push to the front in reverse so the
        // caller's order is kept. Songs requested earlier stay behind and
        // wait their turn.
        let fresh: Vec<NormalizeItem> = missing
            .into_iter()
            .filter(|item| guard.in_use.insert(item.path.clone()))
            .collect();
        let queued = !fresh.is_empty();
        for item in fresh.into_iter().rev() {
            guard.queue.push_front(item);
        }
        drop(guard);
        if queued {
            state.normalize.wake.notify_all();
        }
    }
    out
}

/// Take the next song, waiting while the queue is empty or normalization is off.
fn next_normalize_item(state: &AppState) -> Option<NormalizeItem> {
    let shared = &state.normalize;
    let mut guard = shared.state.lock().ok()?;
    loop {
        if shared.enabled.load(Ordering::Relaxed) {
            if let Some(item) = guard.queue.pop_front() {
                guard.current = Some(item.path.clone());
                return Some(item);
            }
        }
        guard = shared.wake.wait(guard).ok()?;
    }
}

/// The background worker: measure one song at a time, forever.
fn normalize_worker(app: AppHandle, state: AppState) {
    loop {
        let Some(item) = next_normalize_item(&state) else {
            return;
        };
        match measure_track_for_normalizer(&state, &item) {
            Ok(measured) => {
                // Drop the result if the signed-in server changed meanwhile.
                if state.current_base_url().ok().as_deref() == Some(measured.base.as_str()) {
                    let m = measured.measurement;
                    let entry = LoudnessEntry {
                        gain_db: m.gain_db,
                        duration: item.duration.or_else(|| {
                            (m.seconds.is_finite() && m.seconds > 0.0).then_some(m.seconds)
                        }),
                    };
                    let serialized = state.normalize.cache.lock().ok().and_then(|mut cache| {
                        cache
                            .entry(measured.base.clone())
                            .or_default()
                            .insert(item.path.clone(), entry.clone());
                        serde_json::to_string(&*cache).ok()
                    });
                    if let Some(text) = serialized {
                        save_normalize_cache(&app, &text);
                    }
                    let _ = app.emit(
                        "normalize-ready",
                        GainReady { path: item.path.clone(), gain_db: entry.gain_db },
                    );
                }
            }
            Err(MeasureError::Skip(reason)) => {
                eprintln!("volume normalization skipped {}: {reason}", item.path);
            }
            Err(MeasureError::Backoff(reason)) => {
                // Server down or session refused: wait, then stop trying this
                // song. Playing it again asks for a new measurement.
                eprintln!("volume normalization paused: {reason}");
                std::thread::sleep(Duration::from_secs(20));
            }
            Err(MeasureError::Paused) => {
                // The switch went off mid-download. Put the song back at the
                // front so it resumes when the switch comes on again.
                if let Ok(mut guard) = state.normalize.state.lock() {
                    guard.current = None;
                    guard.queue.push_front(item);
                }
                continue;
            }
        }
        if let Ok(mut guard) = state.normalize.state.lock() {
            guard.in_use.remove(&item.path);
            if guard.current.as_deref() == Some(item.path.as_str()) {
                guard.current = None;
            }
        }
    }
}

enum MeasureError {
    /// This song cannot be measured (missing, damaged, unsupported). Skip it.
    Skip(String),
    /// The server or the session is a problem for every song right now.
    Backoff(String),
    /// The switch went off while this song was being downloaded.
    Paused,
}

/// Files larger than this are not downloaded for a measurement.
const MAX_NORMALIZE_BYTES: u64 = 600 * 1024 * 1024;

struct MeasuredTrack {
    base: String,
    measurement: normalize::Measurement,
}

/// Temp file that removes itself, even when an error returns early.
struct TempAudioFile {
    path: PathBuf,
}

impl TempAudioFile {
    fn for_source(source_path: &str) -> Result<Self, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let ext: String = source_path
            .rsplit('/')
            .next()
            .and_then(|name| name.rsplit_once('.'))
            .map(|(_, ext)| {
                ext.chars()
                    .filter(|c| c.is_ascii_alphanumeric())
                    .take(5)
                    .collect::<String>()
                    .to_ascii_lowercase()
            })
            .filter(|ext| !ext.is_empty())
            .unwrap_or_else(|| "audio".to_string());
        let path = std::env::temp_dir().join(format!(
            "mstream-loudness-{}-{}.{ext}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
        ));
        Ok(Self { path })
    }
}

impl Drop for TempAudioFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

/// Download one song to a temp file and measure it.
fn measure_track_for_normalizer(
    state: &AppState,
    item: &NormalizeItem,
) -> Result<MeasuredTrack, MeasureError> {
    let base = state
        .current_base_url()
        .map_err(|e| MeasureError::Backoff(e.message))?;
    let token = state.token_for(&base).or_else(|| token_for_state(state, &base));
    let url = format!("{base}/media/{}", encode_media_path(&item.path));
    let mut request = proxy_client().get(&url);
    if let Some(t) = &token {
        request = request.header("x-access-token", t);
    }
    let mut response = request
        .send()
        .map_err(|e| MeasureError::Backoff(describe_error(&e, &base).message))?;
    let status = response.status();
    if !status.is_success() {
        let code = status.as_u16();
        let reason = format!("the server answered HTTP {code}");
        // Server or session trouble hits every song: wait before the next one.
        // Other answers (missing file, bad request) only concern this song.
        return Err(if matches!(code, 401 | 403 | 408 | 429) || code >= 500 {
            MeasureError::Backoff(reason)
        } else {
            MeasureError::Skip(reason)
        });
    }
    if response
        .content_length()
        .map(|len| len > MAX_NORMALIZE_BYTES)
        .unwrap_or(false)
    {
        return Err(MeasureError::Skip(
            "the file is too large to measure".to_string(),
        ));
    }

    let temp = TempAudioFile::for_source(&item.path).map_err(MeasureError::Skip)?;
    {
        let mut file = fs::File::create(&temp.path)
            .map_err(|e| MeasureError::Skip(format!("could not make a temp file: {e}")))?;
        let mut buf = [0u8; 64 * 1024];
        let mut total: u64 = 0;
        loop {
            if !state.normalize.enabled.load(Ordering::Relaxed) {
                return Err(MeasureError::Paused);
            }
            let read = response
                .read(&mut buf)
                .map_err(|e| MeasureError::Backoff(format!("download stopped: {e}")))?;
            if read == 0 {
                break;
            }
            total += read as u64;
            if total > MAX_NORMALIZE_BYTES {
                return Err(MeasureError::Skip(
                    "the file is too large to measure".to_string(),
                ));
            }
            file.write_all(&buf[..read])
                .map_err(|e| MeasureError::Skip(format!("could not write a temp file: {e}")))?;
        }
    }

    if !state.normalize.enabled.load(Ordering::Relaxed) {
        return Err(MeasureError::Paused);
    }
    let measurement = normalize::measure_file(&temp.path).map_err(MeasureError::Skip)?;
    Ok(MeasuredTrack { base, measurement })
}

// ── Windows shell: tray, media keys, single instance (Phase 5) ───────────────

/// Windows media controls (taskbar overlay and media keys). Set up once at start.
static MEDIA_CONTROLS: Mutex<Option<MediaControls>> = Mutex::new(None);

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Media keys and the Windows media overlay. Key presses go to the webview as
/// a "media-control" event: play, pause, toggle, next, previous, stop.
fn setup_media_controls(app: &tauri::App) {
    // Windows needs the window handle for the system media overlay. Linux and
    // macOS use the display name and D-Bus name only.
    #[cfg(target_os = "windows")]
    let hwnd: Option<*mut std::ffi::c_void> = {
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        match window.hwnd() {
            Ok(hwnd) => Some(hwnd.0 as *mut std::ffi::c_void),
            Err(err) => {
                eprintln!("media keys did not start: {err}");
                return;
            }
        }
    };
    #[cfg(not(target_os = "windows"))]
    let hwnd: Option<*mut std::ffi::c_void> = None;

    let config = PlatformConfig {
        display_name: "mStream Desktop",
        dbus_name: "mstream-desktop",
        hwnd,
    };
    let mut controls = match MediaControls::new(config) {
        Ok(controls) => controls,
        Err(err) => {
            eprintln!("media keys did not start: {err}");
            return;
        }
    };
    let handle = app.handle().clone();
    let attached = controls.attach(move |event: MediaControlEvent| {
        let action = match event {
            MediaControlEvent::Play => "play",
            MediaControlEvent::Pause => "pause",
            MediaControlEvent::Toggle => "toggle",
            MediaControlEvent::Next => "next",
            MediaControlEvent::Previous => "previous",
            MediaControlEvent::Stop => "stop",
            _ => return,
        };
        let _ = handle.emit("media-control", action);
    });
    if let Err(err) = attached {
        eprintln!("media keys did not attach: {err}");
        return;
    }
    if let Ok(mut guard) = MEDIA_CONTROLS.lock() {
        *guard = Some(controls);
    }
}

/// Tray icon: show the window, playback controls, and quit.
fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show mStream", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Play / Pause", true, None::<&str>)?;
    let previous = MenuItem::with_id(app, "previous", "Previous track", true, None::<&str>)?;
    let next = MenuItem::with_id(app, "next", "Next track", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit mStream", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &toggle, &previous, &next, &separator, &quit])?;

    let mut tray = TrayIconBuilder::with_id("main-tray")
        .tooltip("mStream Desktop")
        .menu(&menu)
        .show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.on_menu_event(|app, event| match event.id().as_ref() {
        "show" => show_main_window(app),
        "toggle" | "previous" | "next" => {
            let _ = app.emit("media-control", event.id().as_ref());
        }
        "quit" => app.exit(0),
        _ => {}
    })
    .on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = event
        {
            show_main_window(tray.app_handle());
        }
    })
    .build(app)?;
    Ok(())
}

/// Title, artist, and album for the Windows media overlay.
#[tauri::command]
fn media_metadata(
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    duration: Option<f64>,
) -> Result<(), ApiError> {
    let mut guard = MEDIA_CONTROLS
        .lock()
        .map_err(|_| ApiError::server("Media controls are not available."))?;
    let Some(controls) = guard.as_mut() else {
        return Ok(());
    };
    let metadata = MediaMetadata {
        title: title.as_deref(),
        artist: artist.as_deref(),
        album: album.as_deref(),
        cover_url: None,
        duration: duration
            .filter(|s| s.is_finite() && *s > 0.0)
            .map(Duration::from_secs_f64),
    };
    controls
        .set_metadata(metadata)
        .map_err(|e| ApiError::server(format!("Could not update the media overlay: {e}")))?;
    Ok(())
}

/// Play or pause state for the Windows media overlay.
#[tauri::command]
fn media_playback(playing: bool) -> Result<(), ApiError> {
    let mut guard = MEDIA_CONTROLS
        .lock()
        .map_err(|_| ApiError::server("Media controls are not available."))?;
    let Some(controls) = guard.as_mut() else {
        return Ok(());
    };
    let state = if playing {
        MediaPlayback::Playing { progress: None }
    } else {
        MediaPlayback::Paused { progress: None }
    };
    controls
        .set_playback(state)
        .map_err(|e| ApiError::server(format!("Could not update the media overlay: {e}")))?;
    Ok(())
}

// ── App entry ────────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // A second start shows the window that is already open.
            show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .setup(|app| {
            let state = app.state::<AppState>().inner().clone();
            match start_proxy(state.clone()) {
                Ok(port) => {
                    if let Ok(mut guard) = app.state::<AppState>().proxy_port.lock() {
                        *guard = Some(port);
                    }
                }
                Err(err) => eprintln!("audio stream proxy did not start: {err}"),
            }
            init_normalizer(app.handle().clone(), state);
            if let Err(err) = setup_tray(app) {
                eprintln!("tray icon did not start: {err}");
            }
            setup_media_controls(app);
            Ok(())
        })
        .on_window_event(|window, event| {
            // Close hides to the tray so the music keeps playing. Quit is in the tray menu.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            connect,
            login,
            restore,
            logout,
            get_settings,
            app_version,
            check_for_update,
            lib_artists,
            lib_albums,
            lib_artist_albums,
            lib_album_songs,
            lib_genres,
            lib_genre_songs,
            lib_recent,
            lib_search,
            album_art,
            set_transcode,
            set_normalize,
            normalize_lookup,
            stream_base,
            dj_pick,
            grant_all_libraries,
            playlists,
            playlist_songs,
            playlist_create,
            playlist_rename,
            playlist_delete,
            playlist_add,
            playlist_remove,
            track_lyrics,
            media_metadata,
            media_playback
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{Settings, durations_match, encode_media_path, is_newer_version};

    #[test]
    fn settings_without_the_field_turn_normalization_on() {
        // A settings.json from before volume normalization must default to on.
        let old = r#"{"server_url":"https://music.example.com","username":"","transcode":{"enabled":false,"codec":"mp3","bitrate":"192k"}}"#;
        let settings: Settings = serde_json::from_str(old).expect("old settings parse");
        assert!(settings.normalize_playback);
        // A saved choice to turn it off stays off.
        let off = r#"{"server_url":"https://music.example.com","username":"","transcode":{"enabled":false,"codec":"mp3","bitrate":"192k"},"normalize_playback":false}"#;
        let settings: Settings = serde_json::from_str(off).expect("settings parse");
        assert!(!settings.normalize_playback);
    }

    #[test]
    fn loudness_cache_duration_check() {
        assert!(durations_match(Some(200.0), Some(200.5)));
        assert!(durations_match(Some(200.0), Some(202.4)));
        assert!(!durations_match(Some(200.0), Some(203.0)));
        assert!(!durations_match(Some(200.0), Some(150.0)));
        // Unknown lengths cannot prove the file changed, so keep the cache.
        assert!(durations_match(None, Some(200.0)));
        assert!(durations_match(Some(200.0), None));
        assert!(durations_match(None, None));
    }

    #[test]
    fn media_path_keeps_folders_and_encodes_names() {
        assert_eq!(encode_media_path("music/Artist/My Song #1.mp3"), "music/Artist/My%20Song%20%231.mp3");
        assert_eq!(encode_media_path("/music/a&b.flac"), "music/a%26b.flac");
    }

    #[test]
    fn version_compare() {
        assert!(is_newer_version("0.2.0", "0.1.0"));
        assert!(is_newer_version("v1.0.0", "0.9.9"));
        assert!(is_newer_version("0.1.10", "0.1.9"));
        assert!(is_newer_version("0.2", "0.1.9"));
        assert!(is_newer_version("0.2.0-beta.1", "0.1.0"));
        assert!(!is_newer_version("0.1.0", "0.1.0"));
        assert!(!is_newer_version("v0.1.0", "0.1.0"));
        assert!(!is_newer_version("0.0.9", "0.1.0"));
        assert!(!is_newer_version("", "0.1.0"));
        assert!(!is_newer_version("nightly", "0.1.0"));
    }
}
