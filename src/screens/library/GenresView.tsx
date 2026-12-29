import { useState } from "react";
import { useLoad } from "../../hooks";
import { library } from "../../library";

interface Props {
  onOpenGenre: (genre: string) => void;
  onSessionLost: () => void;
}

export default function GenresView({ onOpenGenre, onSessionLost }: Props) {
  const { data, loading, error } = useLoad("genres", () => library.genres(), onSessionLost);
  const [filter, setFilter] = useState("");

  if (loading) return <p className="muted">Loading genres…</p>;
  if (error) return <div className="msg bad">{error}</div>;
  const genres = data ?? [];
  const needle = filter.trim().toLowerCase();
  const shown = needle ? genres.filter((g) => g.name.toLowerCase().includes(needle)) : genres;

  return (
    <div className="card">
      <div className="row list-tools">
        <input
          type="search"
          className="search-input"
          placeholder="Filter Genres"
          aria-label="Filter genres"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="muted">{genres.length} genres</span>
      </div>
      {shown.length === 0 ? (
        <p className="muted">{genres.length === 0 ? "No genres found in your libraries." : "No genre matches that filter."}</p>
      ) : (
        <div className="list-rows">
          {shown.map((genre) => (
            <button type="button" className="list-row" key={genre.name} onClick={() => onOpenGenre(genre.name)}>
              <span>{genre.name}</span>
              <span className="pill">{genre.track_count} tracks</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
