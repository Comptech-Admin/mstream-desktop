import { useEffect, useState } from "react";
import { errorText } from "../api";
import { library, type Playlist } from "../library";

interface Props {
  /** Tracks to add, as file paths inside the server's libraries. */
  filepaths: string[];
  /** Button text. Short, for example "+" or "Save". */
  label?: string;
  className?: string;
  title?: string;
}

/** Button that opens a small picker: add the tracks to a playlist or a new one. */
export default function AddToPlaylist({
  filepaths,
  label = "+",
  className = "row-action",
  title = "Add to playlist",
}: Props) {
  const [open, setOpen] = useState(false);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [newName, setNewName] = useState("");

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError("");
    setNewName("");
    library
      .playlists()
      .then((list) => {
        if (alive) setPlaylists(list);
      })
      .catch((err) => {
        if (alive) setError(errorText(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      alive = false;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (filepaths.length === 0) return null;

  const addAll = async (name: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      for (const filepath of filepaths) {
        await library.playlistAdd(name, filepath);
      }
      setOpen(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const createAndAdd = async () => {
    const title = newName.trim();
    if (!title || busy) return;
    setBusy(true);
    setError("");
    try {
      await library.playlistCreate(title);
      for (const filepath of filepaths) {
        await library.playlistAdd(title, filepath);
      }
      setOpen(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const count = filepaths.length;

  return (
    <>
      <button
        type="button"
        className={className}
        title={title}
        aria-label={title}
        disabled={busy && open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {label}
      </button>

      {open && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(false);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h2>{title}</h2>
              <button type="button" className="ghost small" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
            <p className="muted small-note">
              {count === 1 ? "1 track" : `${count} tracks`}
            </p>

            {loading && <p className="muted">Loading playlists…</p>}
            {error && <div className="msg bad">{error}</div>}

            {!loading && playlists.length > 0 && (
              <div className="playlist-pick-list">
                {playlists.map((playlist) => (
                  <button
                    type="button"
                    key={playlist.name}
                    className="ghost"
                    disabled={busy}
                    onClick={() => void addAll(playlist.name)}
                  >
                    {playlist.name}
                  </button>
                ))}
              </div>
            )}
            {!loading && playlists.length === 0 && !error && (
              <p className="muted">No playlists yet. Make one below.</p>
            )}

            <div className="row modal-actions">
              <input
                type="text"
                className="queue-field"
                placeholder="New playlist name"
                aria-label="New playlist name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") void createAndAdd();
                }}
              />
              <button
                type="button"
                onClick={() => void createAndAdd()}
                disabled={busy || newName.trim().length === 0}
              >
                {busy ? "Adding…" : "Create and add"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
