import { useEffect, useState } from "react";
import { useLoad } from "../../hooks";
import { library, type AlbumRef, type SearchResults } from "../../library";
import AlbumGrid from "../../components/AlbumGrid";
import SongList from "../../components/SongList";

interface Props {
  onOpenArtist: (artist: string) => void;
  onOpenAlbum: (album: AlbumRef) => void;
  onSessionLost: () => void;
}

const EMPTY: SearchResults = { artists: [], albums: [], title: [], files: [], lyrics: [] };

export default function SearchView({ onOpenArtist, onOpenAlbum, onSessionLost }: Props) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");

  // Wait a moment after the last key press, so a fast typist sends one call.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(text.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [text]);

  const { data, loading, error } = useLoad(
    `search:${query}`,
    () => (query ? library.search(query) : Promise.resolve(EMPTY)),
    onSessionLost,
  );

  const results = data ?? EMPTY;
  const trackHits = results.title.length > 0 ? results.title : results.files;
  const hasAny =
    results.artists.length > 0 ||
    results.albums.length > 0 ||
    trackHits.length > 0 ||
    results.lyrics.length > 0;

  return (
    <div className="stack">
      <input
        type="search"
        className="search-input big-search"
        placeholder="Search artists, albums, and tracks"
        aria-label="Search your library"
        value={text}
        onChange={(e) => setText(e.target.value)}
        autoFocus
        spellCheck={false}
      />

      {!query && <p className="muted">Type a name, album, or track title. Results appear as you type.</p>}
      {query && loading && <p className="muted">Searching…</p>}
      {error && <div className="msg bad">{error}</div>}

      {query && !loading && !error && !hasAny && (
        <div className="msg warn">Nothing found for “{query}”. Check the spelling or try a shorter word.</div>
      )}

      {query && !loading && !error && results.artists.length > 0 && (
        <div className="card">
          <h2>Artists</h2>
          <div className="chip-row">
            {results.artists.map((hit) => (
              <button type="button" className="pill on chip-btn" key={hit.name} onClick={() => onOpenArtist(hit.name)}>
                {hit.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {query && !loading && !error && results.albums.length > 0 && (
        <div className="card">
          <h2>Albums</h2>
          <AlbumGrid
            albums={results.albums.map((hit) => ({
              ref: { name: hit.name, albumArtist: hit.album_artist ?? null, year: hit.year ?? null },
              art: hit.album_art_file ?? null,
              artists: hit.album_artist ? [hit.album_artist] : [],
            }))}
            onOpen={onOpenAlbum}
          />
        </div>
      )}

      {query && !loading && !error && trackHits.length > 0 && (
        <div className="card song-card">
          <h2>Tracks</h2>
          <SongList tracks={trackHits} />
        </div>
      )}
    </div>
  );
}
