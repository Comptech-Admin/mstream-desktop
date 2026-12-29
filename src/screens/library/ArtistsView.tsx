import { useState } from "react";
import { useLoad } from "../../hooks";
import { library } from "../../library";

interface Props {
  onOpenArtist: (artist: string) => void;
  onSessionLost: () => void;
}

export default function ArtistsView({ onOpenArtist, onSessionLost }: Props) {
  const { data, loading, error } = useLoad("artists", () => library.artists(), onSessionLost);
  const [filter, setFilter] = useState("");

  if (loading) return <p className="muted">Loading artists…</p>;
  if (error) return <div className="msg bad">{error}</div>;
  const artists = data ?? [];
  const needle = filter.trim().toLowerCase();
  const shown = needle ? artists.filter((a) => a.toLowerCase().includes(needle)) : artists;

  return (
    <div className="card">
      <div className="row list-tools">
        <input
          type="search"
          className="search-input"
          placeholder="Filter Artists"
          aria-label="Filter artists"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="muted">{artists.length} artists</span>
      </div>
      {shown.length === 0 ? (
        <p className="muted">{artists.length === 0 ? "No artists found in your libraries." : "No artist matches that filter."}</p>
      ) : (
        <div className="list-rows">
          {shown.map((artist) => (
            <button type="button" className="list-row" key={artist} onClick={() => onOpenArtist(artist)}>
              <span>{artist}</span>
              <span className="muted row-arrow">›</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
