import { useLoad } from "../../hooks";
import { library } from "../../library";
import SongList from "../../components/SongList";

interface Props {
  genre: string;
  onSessionLost: () => void;
}

export default function GenreView({ genre, onSessionLost }: Props) {
  const { data, loading, error } = useLoad(
    `genre:${genre}`,
    () => library.genreSongs(genre),
    onSessionLost,
  );

  return (
    <div className="card song-card">
      {loading && <p className="muted">Loading tracks…</p>}
      {error && <div className="msg bad">{error}</div>}
      {!loading && !error && <SongList tracks={data ?? []} />}
    </div>
  );
}
