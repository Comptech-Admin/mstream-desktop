import { useState, type FormEvent } from "react";
import * as api from "../api";
import ThemeButton from "../components/ThemeButton";
import type { ThemePick } from "../theme";

interface Props {
  serverUrl: string;
  notice?: string;
  theme: ThemePick;
  onCycleTheme: () => void;
  onConnected: (session: api.Session) => void;
  onChangeServer: () => void;
}

export default function LoginScreen({
  serverUrl,
  notice,
  theme,
  onCycleTheme,
  onConnected,
  onChangeServer,
}: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const session = await api.login(serverUrl, username, password);
      setPassword("");
      onConnected(session);
    } catch (err) {
      setError(api.errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-center">
      <div className="auth-theme">
        <ThemeButton theme={theme} onCycle={onCycleTheme} />
      </div>
      <form className="card auth-card" onSubmit={submit}>
        <div className="brand">
          mStream<span>Desktop Player</span>
        </div>
        <p className="brand-tag muted">
          Unofficial client for mStream servers only. The mStream server is made by Paul Sori (IrosTheBeggar) and
          contributors.
        </p>
        <h2>Sign In</h2>
        <p className="sub">
          Server <span className="server-host">{serverUrl.replace(/^https?:\/\//, "")}</span>
        </p>

        {notice && !error && <div className="msg ok">{notice}</div>}

        <label htmlFor="username">Username</label>
        <input
          id="username"
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          autoFocus
          spellCheck={false}
        />

        <label htmlFor="password">Password</label>
        <input
          id="password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
        />
        <p className="hint muted">The token is kept in Windows Credential Manager. The password is never saved.</p>

        {error && (
          <div className="msg bad" role="alert">
            {error}
          </div>
        )}

        <div className="auth-actions">
          <button type="submit" disabled={busy || username.trim().length === 0 || password.length === 0}>
            {busy ? "Signing In…" : "Sign In"}
          </button>
          <button type="button" className="ghost" onClick={onChangeServer} disabled={busy}>
            Change Server
          </button>
        </div>
      </form>
    </div>
  );
}
