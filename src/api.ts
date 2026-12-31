import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";

/** Server facts from GET /api, plus the address it came from. */
export interface Session {
  server_url: string;
  /** True when the server has no users and lets anyone in. */
  public_mode: boolean;
  version: string | null;
  instance_id: string | null;
  api_versions: string[];
  features: Record<string, unknown>;
  username: string | null;
  /** Library names (vpaths) this user may see. */
  vpaths: string[];
  admin: boolean;
}

export interface ConnectResult {
  status: "connected" | "login_required" | "no_server" | "error";
  session: Session | null;
  server_url: string | null;
  error: string | null;
}

export interface TranscodePrefs {
  enabled: boolean;
  codec: string;
  bitrate: string;
}

export interface Settings {
  server_url: string;
  username: string;
  transcode: TranscodePrefs;
  /** Match the loudness of every song during playback. On by default. */
  normalize_playback: boolean;
}

/** Errors from the Rust backend: { code, message }. */
export interface BackendError {
  code: "session" | "network" | "server" | "input" | "storage";
  message: string;
}

/** Probe a server with GET /api. Uses the saved token when there is one. */
export function connect(serverUrl: string): Promise<ConnectResult> {
  return invoke<ConnectResult>("connect", { serverUrl });
}

/** Sign in and save the token in Windows Credential Manager. */
export function login(serverUrl: string, username: string, password: string): Promise<Session> {
  return invoke<Session>("login", { serverUrl, username, password });
}

/** Start-up check with the saved server and token. */
export function restore(): Promise<ConnectResult> {
  return invoke<ConnectResult>("restore");
}

/** Sign out: remove the token, keep the server address. */
export function logout(): Promise<void> {
  return invoke<void>("logout");
}

export function getSettings(): Promise<Settings> {
  return invoke<Settings>("get_settings");
}

/** App version string, for example "0.1.0". */
export function appVersion(): Promise<string> {
  return invoke<string>("app_version");
}

/** Answer from the GitHub release check. `url` is the release page. */
export interface UpdateInfo {
  available: boolean;
  current: string;
  latest: string | null;
  url: string;
}

/** Ask GitHub for the latest release. Throws on network errors. */
export function checkForUpdate(): Promise<UpdateInfo> {
  return invoke<UpdateInfo>("check_for_update");
}

/** Open the Releases page in the default browser. */
export function openReleasePage(url: string): Promise<void> {
  return openUrl(url);
}

/** Local audio proxy address. The token stays in Rust; audio goes through this address. */
export function streamBase(): Promise<string> {
  return invoke<string>("stream_base");
}

/** Admin only: link the signed-in account to every folder on the server. Returns the new session. */
export function grantAllLibraries(): Promise<Session> {
  return invoke<Session>("grant_all_libraries");
}

/** Save the new transcode choice and return the new settings. */
export function setTranscode(enabled: boolean, codec: string, bitrate: string): Promise<Settings> {
  return invoke<Settings>("set_transcode", { enabled, codec, bitrate });
}

/** Save the new volume normalization choice and return the new settings. */
export function setNormalize(enabled: boolean): Promise<Settings> {
  return invoke<Settings>("set_normalize", { enabled });
}

/** One song to look up loudness for. `duration` is the library length in seconds. */
export interface NormalizeItem {
  path: string;
  duration: number | null;
}

/** Volume change for one song at playback, in dB. */
export interface GainInfo {
  gain_db: number;
}

/**
 * Gains for the songs that are already measured. When `measure` is true, the
 * rest go to the background worker, which sends "normalize-ready" when a song
 * is done. Use `measure: false` for a cache-only lookup.
 */
export function normalizeLookup(
  items: NormalizeItem[],
  measure: boolean,
): Promise<Record<string, GainInfo>> {
  return invoke<Record<string, GainInfo>>("normalize_lookup", { items, measure });
}

/** Fires when the background worker finishes measuring a song. */
export function onNormalizeReady(
  handler: (info: { path: string; gain_db: number }) => void,
): Promise<UnlistenFn> {
  return listen<{ path: string; gain_db: number }>("normalize-ready", (event) => handler(event.payload));
}

function asBackendError(err: unknown): BackendError | null {
  if (err && typeof err === "object" && "message" in err && "code" in err) {
    const e = err as { message: unknown; code: unknown };
    if (typeof e.message === "string") {
      return { code: (e.code as BackendError["code"]) ?? "server", message: e.message };
    }
  }
  return null;
}

/** Turn a Rust error value into readable text. */
export function errorText(err: unknown): string {
  const backend = asBackendError(err);
  if (backend) return backend.message;
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return "Something went wrong. Try again.";
}

/** Media keys, the tray menu, and the Windows media overlay send these actions. */
export function onMediaControl(handler: (action: string) => void): Promise<UnlistenFn> {
  return listen<string>("media-control", (event) => handler(event.payload));
}

export interface MediaInfo {
  title: string | null;
  artist: string | null;
  album: string | null;
  /** Track length in seconds, or null when unknown. */
  duration: number | null;
}

/** Show the current track in the Windows media overlay. */
export function setMediaMetadata(info: MediaInfo): Promise<void> {
  return invoke<void>("media_metadata", { ...info });
}

/** Show play or pause in the Windows media overlay. */
export function setMediaPlayback(playing: boolean): Promise<void> {
  return invoke<void>("media_playback", { playing });
}

/** True when the server no longer accepts the session (the user must sign in again). */
export function isSessionError(err: unknown): boolean {
  return asBackendError(err)?.code === "session";
}
