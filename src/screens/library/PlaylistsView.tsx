import { useState } from "react";
import { errorText } from "../../api";
import { useLoad } from "../../hooks";
import { library } from "../../library";

interface Props {
  onOpenPlaylist: (name: string) => void;
  onSessionLost: () => void;
}

/** All playlists of the account: open, create, rename, delete. */
export default function PlaylistsView({ onOpenPlaylist, onSessionLost }: Props) {
  const { data, loading, error, reload } = useLoad("playlists", () => library.playlists(), onSessionLost);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const playlists = data ?? [];

  const run = async (task: () => Promise<unknown>, onDone?: () => void) => {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      await task();
      onDone?.();
      reload();
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const create = () => {
    const title = newName.trim();
    if (!title) return;
    void run(() => library.playlistCreate(title), () => setNewName(""));
  };

  const rename = (oldName: string) => {
    const title = renameText.trim();
    if (!title || title === oldName) {
      setRenaming(null);
      return;
    }
    void run(() => library.playlistRename(oldName, title), () => setRenaming(null));
  };

  const remove = (name: string) => {
    void run(() => library.playlistDelete(name), () => setConfirmDelete(null));
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="row list-tools">
          <input
            type="text"
            className="search-input"
            placeholder="New playlist name"
            aria-label="New playlist name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") create();
            }}
          />
          <button type="button" onClick={create} disabled={busy || newName.trim().length === 0}>
            Create playlist
          </button>
        </div>
        {actionError && <div className="msg bad">{actionError}</div>}
      </div>

      <div className="card">
        <h2>Your Playlists</h2>
        {loading && <p className="muted">Loading playlists…</p>}
        {error && <div className="msg bad">{error}</div>}
        {!loading && !error && playlists.length === 0 && (
          <p className="muted">No playlists yet. Make one above, or add tracks to a new playlist from any song list.</p>
        )}
        {!loading && !error && playlists.length > 0 && (
          <div className="list-rows">
            {playlists.map((playlist) => (
              <div className="playlist-row" key={playlist.name}>
                {renaming === playlist.name ? (
                  <div className="row playlist-edit">
                    <input
                      type="text"
                      className="queue-field"
                      aria-label={`New name for ${playlist.name}`}
                      value={renameText}
                      onChange={(e) => setRenameText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") rename(playlist.name);
                        if (e.key === "Escape") setRenaming(null);
                      }}
                      autoFocus
                    />
                    <button type="button" className="small" disabled={busy} onClick={() => rename(playlist.name)}>
                      Save
                    </button>
                    <button type="button" className="ghost small" onClick={() => setRenaming(null)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="list-row playlist-open"
                      onClick={() => onOpenPlaylist(playlist.name)}
                    >
                      <span>{playlist.name}</span>
                      <span className="muted row-arrow">›</span>
                    </button>
                    <div className="row playlist-row-actions">
                      {confirmDelete === playlist.name ? (
                        <>
                          <button
                            type="button"
                            className="danger small"
                            disabled={busy}
                            onClick={() => remove(playlist.name)}
                          >
                            Delete now
                          </button>
                          <button type="button" className="ghost small" onClick={() => setConfirmDelete(null)}>
                            Keep
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="ghost small"
                            onClick={() => {
                              setConfirmDelete(null);
                              setRenaming(playlist.name);
                              setRenameText(playlist.name);
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            className="ghost small"
                            onClick={() => setConfirmDelete(playlist.name)}
                          >
                            Delete
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
