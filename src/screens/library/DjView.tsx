import * as api from "../../api";
import LibraryAccess from "../../components/LibraryAccess";
import { usePlayer } from "../../player";

interface Props {
  session: api.Session;
  onSessionUpdated: (session: api.Session) => void;
}

/** Auto DJ: choose the folders, then let the app play random tracks from them. */
export default function DjView({ session, onSessionUpdated }: Props) {
  const p = usePlayer();
  const all = session.vpaths;
  const chosen = all.filter((name) => p.djVpaths.includes(name));
  // No saved choice, or names saved for another server: start with all folders on.
  const included = p.djVpaths.length === 0 || chosen.length === 0 ? all : chosen;
  const includedSet = new Set(included);

  const toggle = (name: string) => {
    const next = new Set(includedSet);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    if (next.size === 0) return; // At least one folder must stay on.
    p.setDjVpaths(next.size === all.length ? [] : all.filter((v) => next.has(v)));
  };

  return (
    <div className="stack">
      <div className="card">
        <h2>Auto DJ</h2>
        <p className="muted">
          Auto DJ picks random tracks from the folders you choose. Each track plays in turn, and a new
          pick starts when the queue ends.
        </p>

        <h3 className="section-h">Folders</h3>
        {all.length === 0 ? (
          <LibraryAccess session={session} onSessionUpdated={onSessionUpdated} />
        ) : (
          <div className="chip-row" role="group" aria-label="Folders Auto DJ may use">
            {all.map((name) => {
              const on = includedSet.has(name);
              return (
                <button
                  type="button"
                  key={name}
                  className={`pill chip-btn ${on ? "on" : "off"}`}
                  aria-pressed={on}
                  title={on ? `Included: ${name}` : `Not used: ${name}`}
                  onClick={() => toggle(name)}
                >
                  {name}
                </button>
              );
            })}
          </div>
        )}
        <p className="muted small-note">Click a folder to turn it on or off. Keep at least one folder on.</p>

        <div className="row dj-actions">
          {p.djOn ? (
            <button type="button" className="danger" onClick={p.stopDj}>
              Stop DJ
            </button>
          ) : (
            <button type="button" onClick={p.startDj} disabled={all.length === 0 || p.djBusy}>
              {p.djBusy ? "Picking a song…" : "▶ Start DJ"}
            </button>
          )}
          {p.djOn && <span className="pill on">DJ is on</span>}
        </div>
        {p.djOn && (
          <p className="muted small-note dj-status">
            {included.length === all.length
              ? "Picking from all folders."
              : `Picking from: ${included.join(", ")}.`}
          </p>
        )}
        {p.error && <div className="msg bad">{p.error}</div>}
      </div>
    </div>
  );
}
