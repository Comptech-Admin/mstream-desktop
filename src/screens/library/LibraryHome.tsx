import * as api from "../../api";
import { useLoad } from "../../hooks";
import { library } from "../../library";
import LibraryAccess from "../../components/LibraryAccess";
import SongList from "../../components/SongList";

interface Props {
  session: api.Session;
  onSessionLost: () => void;
  onSessionUpdated: (session: api.Session) => void;
}

export default function LibraryHome({ session, onSessionLost, onSessionUpdated }: Props) {
  // Reload when the folder list changes, for example after access is granted.
  const recent = useLoad(`recent:${session.vpaths.join(",")}`, () => library.recentAdded(15), onSessionLost);
  // Old servers (v6.2.0) do not say who is signed in, and older settings files
  // did not save the login name. Do not call a signed-in user "Public Access".
  const who = session.username ?? (session.public_mode ? "Public Access" : "Signed In");
  const role = session.admin ? "Admin" : session.public_mode ? "Open Server" : "Listener";

  return (
    <>
      {session.public_mode && (
        <div className="msg warn">This server is open to everyone. No sign-in was needed.</div>
      )}
      <LibraryAccess session={session} onSessionUpdated={onSessionUpdated} />

      <div className="grid">
        <div className="card stat">
          <div className="n">{session.vpaths.length}</div>
          <div className="l">Libraries Visible</div>
        </div>
        <div className="card stat">
          <div className="n">{session.version ?? "—"}</div>
          <div className="l">Server Version</div>
        </div>
        <div className="card stat">
          <div className="n stat-text">{who}</div>
          <div className="l">{role}</div>
        </div>
      </div>

      <div className="stack">
        <div className="card">
          <h2>Recently Added</h2>
          {recent.loading && <p className="muted">Loading…</p>}
          {recent.error && <div className="msg bad">{recent.error}</div>}
          {recent.data && <SongList tracks={recent.data} />}
        </div>

        <div className="card">
          <h2>Your Libraries</h2>
          {session.vpaths.length > 0 ? (
            <ul className="plain-list">
              {session.vpaths.map((name) => (
                <li key={name}>
                  <span className="pill on">Library</span>
                  <span>{name}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">
              No libraries are visible to this account. Check the library permissions on the server.
            </p>
          )}
        </div>
      </div>
    </>
  );
}
