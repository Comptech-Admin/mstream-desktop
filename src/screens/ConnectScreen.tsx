import { useState, type FormEvent } from "react";
import * as api from "../api";
import ThemeButton from "../components/ThemeButton";
import type { ThemePick } from "../theme";

interface Props {
  initialUrl: string;
  initialError?: string;
  theme: ThemePick;
  onCycleTheme: () => void;
  onConnected: (session: api.Session) => void;
  onLoginRequired: (serverUrl: string) => void;
}

export default function ConnectScreen({
  initialUrl,
  initialError,
  theme,
  onCycleTheme,
  onConnected,
  onLoginRequired,
}: Props) {
  const [url, setUrl] = useState(initialUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError ?? "");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.connect(url);
      if (result.status === "connected" && result.session) {
        onConnected(result.session);
      } else if (result.status === "login_required") {
        onLoginRequired(result.server_url ?? url.trim());
      } else {
        setError(result.error ?? "Could not connect to that server.");
      }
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
        <h2>Connect to Your Server</h2>
        <p className="sub">Enter the address of your mStream server. It waits for connections on this address.</p>

        <label htmlFor="server-url">Server Address</label>
        <input
          id="server-url"
          type="text"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://music.example.com"
          autoComplete="url"
          autoFocus
          spellCheck={false}
        />

        {error && (
          <div className="msg bad" role="alert">
            {error}
          </div>
        )}

        <div className="auth-actions">
          <button type="submit" disabled={busy || url.trim().length === 0}>
            {busy ? "Connecting…" : "Connect"}
          </button>
        </div>
        <p className="hint muted">
          HTTPS addresses work as they are. A plain local address like http://192.168.1.20:3000 also
          works.
        </p>
      </form>
    </div>
  );
}
