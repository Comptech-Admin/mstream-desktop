import { useLoad } from "../../hooks";
import { formatDuration, library, type AlbumRef } from "../../library";
import AddToPlaylist from "../../components/AddToPlaylist";
import AlbumArt from "../../components/AlbumArt";
import SongList from "../../components/SongList";
import { usePlayer } from "../../player";

interface Props {
  album: AlbumRef;
  onSessionLost: () => void;
}

export default function AlbumView({ album, onSessionLost }: Props) {
  const player = usePlayer();
  const key = `album:${album.name}|${album.albumArtist ?? ""}|${album.year ?? ""}`;
  const { data, loading, error } = useLoad(key, () => library.albumSongs(album), onSessionLost);

  const tracks = data ?? [];
  const artFile = tracks.find((t) => t.metadata["album-art"])?.metadata["album-art"] ?? null;
  const firstArtist =
    tracks.find((t) => t.metadata["album-artist"])?.metadata["album-artist"] ??
    tracks.find((t) => t.metadata.artist)?.metadata.artist;
  const artistLine = album.albumArtist ?? firstArtist ?? "Unknown Artist";
  const totalSeconds = tracks.reduce((sum, t) => sum + (t.metadata.duration ?? 0), 0);

  return (
    <div className="stack">
      <div className="album-head">
        <AlbumArt file={artFile} size="zl" className="album-head-art" />
        <div className="album-head-text">
          <h2 className="album-head-name">{album.name}</h2>
          <p className="album-head-artist">{artistLine}</p>
          <p className="muted album-head-meta">
            {[album.year ? String(album.year) : null, `${tracks.length} tracks`, totalSeconds > 0 ? formatDuration(totalSeconds) : null]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <div className="row album-actions">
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
              filepaths={tracks.map((t) => t.filepath)}
              label="Add to playlist"
              title="Add album to playlist"
              className="ghost"
            />
          </div>
        </div>
      </div>

      <div className="card song-card">
        {loading && <p className="muted">Loading tracks…</p>}
        {error && <div className="msg bad">{error}</div>}
        {!loading && !error && <SongList tracks={tracks} />}
      </div>
    </div>
  );
}
