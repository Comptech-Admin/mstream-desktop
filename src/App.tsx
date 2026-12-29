import { useCallback, useEffect, useState } from "react";
import * as api from "./api";
import { applyTheme, nextTheme, saveTheme, savedTheme, type ThemePick } from "./theme";
import ConnectScreen from "./screens/ConnectScreen";
import LoginScreen from "./screens/LoginScreen";
import HomeScreen from "./screens/HomeScreen";
import PlayerProvider from "./player";

type View =
  | { name: "loading" }
  | { name: "connect"; serverUrl?: string; error?: string }
  | { name: "login"; serverUrl: string; notice?: string }
  | { name: "home"; session: api.Session };

export default function App() {
  const [view, setView] = useState<View>({ name: "loading" });
  const [theme, setTheme] = useState<ThemePick>(savedTheme());

  useEffect(() => {
    applyTheme(theme);
    // When the pick is "auto", follow the system setting while the app is open.
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => applyTheme(theme);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [theme]);

  const cycleTheme = useCallback(() => {
    setTheme((current) => {
      const next = nextTheme(current);
      saveTheme(next);
      return next;
    });
  }, []);

  const boot = useCallback(async () => {
    setView({ name: "loading" });
    try {
      const result = await api.restore();
      switch (result.status) {
        case "connected":
          if (result.session) {
            setView({ name: "home", session: result.session });
            return;
          }
          break;
        case "login_required":
          setView({
            name: "login",
            serverUrl: result.server_url ?? "",
            notice: "Enter your username and password to sign in.",
          });
          return;
        case "error":
          setView({
            name: "connect",
            serverUrl: result.server_url ?? undefined,
            error: result.error ?? "Could not reach the saved server.",
          });
          return;
      }
      setView({ name: "connect", error: result.error ?? undefined });
    } catch (err) {
      setView({ name: "connect", error: api.errorText(err) });
    }
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  const signOut = useCallback(async (session: api.Session) => {
    try {
      await api.logout();
    } catch {
      // The server address is still saved; the sign-in screen can be shown anyway.
    }
    setView({ name: "login", serverUrl: session.server_url, notice: "You signed out." });
  }, []);

  if (view.name === "loading") {
    return (
      <div className="app-center">
        <div className="card auth-card">
          <div className="brand">
            mStream<span>Desktop Player</span>
          </div>
          <p className="muted">Connecting to your server…</p>
        </div>
      </div>
    );
  }

  if (view.name === "connect") {
    return (
      <ConnectScreen
        initialUrl={view.serverUrl ?? ""}
        initialError={view.error}
        theme={theme}
        onCycleTheme={cycleTheme}
        onConnected={(session) => setView({ name: "home", session })}
        onLoginRequired={(serverUrl) => setView({ name: "login", serverUrl })}
      />
    );
  }

  if (view.name === "login") {
    return (
      <LoginScreen
        serverUrl={view.serverUrl}
        notice={view.notice}
        theme={theme}
        onCycleTheme={cycleTheme}
        onConnected={(session) => setView({ name: "home", session })}
        onChangeServer={() => setView({ name: "connect", serverUrl: view.serverUrl })}
      />
    );
  }

  const session = view.session;
  const handleSessionLost = () =>
    setView({
      name: "login",
      serverUrl: session.server_url,
      notice: "Your sign-in has ended. Sign in again.",
    });
  return (
    <PlayerProvider session={session} onSessionLost={handleSessionLost}>
      <HomeScreen
        session={session}
        theme={theme}
        onCycleTheme={cycleTheme}
        onSignOut={() => void signOut(session)}
        onSessionLost={handleSessionLost}
        onSessionUpdated={(next) => setView({ name: "home", session: next })}
      />
    </PlayerProvider>
  );
}
