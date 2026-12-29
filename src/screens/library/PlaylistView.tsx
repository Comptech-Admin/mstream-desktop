import { useState } from "react";
import { errorText } from "../../api";
import { useLoad } from "../../hooks";
import { library, type PlaylistTrack } from "../../library";
import AddToPlaylist from "../../components/AddToPlaylist";
import SongList from "../../components/SongList";
import { usePlayer } from "../../player";

interface Props {
  playlist: string;
  onSessionLost: () => void;
}

/** One playlist: play it, remove tracks, add tracks to another playlist. */
export default function PlaylistView({ playlist, onSessionLost }: Props) {
  const player = usePlayer();
  const { data, loading, error, reload } = useLoad(
    `playlist:${playlist}`,
    () => library.playlistSongs(playlist),
    onSessionLost,
  );
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const tracks: PlaylistTrack[] = data ?? [];

  const remove = async (track: PlaylistTrack) => {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      await library.playlistRemove(track.id);
      reload();
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="row playlist-head">
          <button
            type="button"
            onClick={() => player.playQueue(tracks, 0, false)}
            disabled={tracks.length === 0}
          >
            ▶ Play
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => player.playQueue(tracks, Math.floor(Math.random() * tracks.length), true)}
            disabled={tracks.length === 0}
          >
            Shuffle
          </button>
          <AddToPlaylist
            filepaths={tracks.map((track) => track.filepath)}
            label="Add all to playlist"
            className="ghost"
          />
          <span className="muted">
            {tracks.length === 0 ? "" : tracks.length === 1 ? "1 track" : `${tracks.length} tracks`}
          </span>
        </div>
        {actionError && <div className="msg bad">{actionError}</div>}
      </div>

      <div className="card song-card">
        {loading && <p className="muted">Loading tracks…</p>}
        {error && <div className="msg bad">{error}</div>}
        {!loading && !error && (
          <SongList
            tracks={tracks}
            onRemove={busy ? undefined : (index) => void remove(tracks[index])}
            removeLabel="Remove from playlist"
          />
        )}
      </div>
    </div>
  );
}
