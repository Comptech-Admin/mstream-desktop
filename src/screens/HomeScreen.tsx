import { useEffect, useState } from "react";
import * as api from "../api";
import ThemeButton from "../components/ThemeButton";
import PlayerBar from "../components/PlayerBar";
import QueuePanel from "../components/QueuePanel";
import { usePlayer } from "../player";
import type { ThemePick } from "../theme";
import type { AlbumRef } from "../library";
import LibraryHome from "./library/LibraryHome";
import ArtistsView from "./library/ArtistsView";
import ArtistView from "./library/ArtistView";
import AlbumsView from "./library/AlbumsView";
import AlbumView from "./library/AlbumView";
import GenresView from "./library/GenresView";
import GenreView from "./library/GenreView";
import SearchView from "./library/SearchView";
import PlaylistsView from "./library/PlaylistsView";
import PlaylistView from "./library/PlaylistView";
import DjView from "./library/DjView";

interface Props {
  session: api.Session;
  theme: ThemePick;
  onCycleTheme: () => void;
  onSignOut: () => void;
  onSessionLost: () => void;
  onSessionUpdated: (session: api.Session) => void;
}

type Route =
  | { name: "library" }
  | { name: "playlists" }
  | { name: "playlist"; playlist: string }
  | { name: "dj" }
  | { name: "artists" }
  | { name: "artist"; artist: string }
  | { name: "albums" }
  | { name: "album"; album: AlbumRef }
  | { name: "genres" }
  | { name: "genre"; genre: string }
  | { name: "search" };

type NavKey = "library" | "playlists" | "dj" | "artists" | "albums" | "genres" | "search";

const NAV: { key: NavKey; label: string }[] = [
  { key: "library", label: "Library" },
  { key: "playlists", label: "Playlists" },
  { key: "dj", label: "Auto DJ" },
  { key: "artists", label: "Artists" },
  { key: "albums", label: "Albums" },
  { key: "genres", label: "Genres" },
  { key: "search", label: "Search" },
];

function navKeyOf(route: Route): NavKey {
  switch (route.name) {
    case "artist":
      return "artists";
    case "album":
      return "albums";
    case "genre":
      return "genres";
    case "playlist":
      return "playlists";
    case "playlists":
    case "dj":
    case "artists":
    case "albums":
    case "genres":
    case "search":
      return route.name;
    default:
      return "library";
  }
}

function titleOf(route: Route): { title: string; sub: string } {
  switch (route.name) {
    case "library":
      return { title: "Library", sub: "" };
    case "playlists":
      return { title: "Playlists", sub: "" };
    case "playlist":
      return { title: route.playlist, sub: "Playlist" };
    case "dj":
      return { title: "Auto DJ", sub: "Random picks from your folders" };
    case "artists":
      return { title: "Artists", sub: "" };
    case "artist":
      return { title: route.artist, sub: "Artist" };
    case "albums":
      return { title: "Albums", sub: "" };
    case "album":
      return {
        title: route.album.name,
        sub: [route.album.albumArtist, route.album.year ? String(route.album.year) : null]
          .filter(Boolean)
          .join(" · "),
      };
    case "genres":
      return { title: "Genres", sub: "" };
    case "genre":
      return { title: route.genre, sub: "Genre" };
    case "search":
      return { title: "Search", sub: "" };
  }
}

export default function HomeScreen({ session, theme, onCycleTheme, onSignOut, onSessionLost, onSessionUpdated }: Props) {
  const [stack, setStack] = useState<Route[]>([{ name: "library" }]);
  const [version, setVersion] = useState("");
  const [update, setUpdate] = useState<api.UpdateInfo | null>(null);
  useEffect(() => {
    api
      .appVersion()
      .then(setVersion)
      .catch(() => undefined);
    // Silent check: an offline PC or a rate limit shows nothing.
    api
      .checkForUpdate()
      .then((info) => setUpdate(info.available ? info : null))
      .catch(() => undefined);
  }, []);
  const route = stack[stack.length - 1];
  const activeNav = navKeyOf(route);
  const host = session.server_url.replace(/^https?:\/\//, "");
  const heading = titleOf(route);
  const player = usePlayer();
  const hasPlayer = player.currentTrack !== null;

  const open = (next: Route) => setStack((current) => [...current, next]);
  const back = () => setStack((current) => (current.length > 1 ? current.slice(0, -1) : current));
  const goNav = (key: NavKey) => setStack([{ name: key }]);

  return (
    <div className={`shell ${hasPlayer ? "has-player" : ""}`}>
      <aside className="side">
        <div className="brand">
          mStream<span>Desktop Player</span>
        </div>
        <p className="brand-tag muted">Unofficial client for mStream servers</p>
        <nav className="nav" aria-label="Main Menu">
          {NAV.map((item) => (
            <button
              type="button"
              key={item.key}
              className={`nav-item ${activeNav === item.key ? "active" : ""}`}
              aria-current={activeNav === item.key ? "page" : undefined}
              onClick={() => goNav(item.key)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <label
            className="switch side-switch"
            title="Match the loudness of every song. Songs are measured in the background; a new song is matched after its first play."
          >
            <span>Volume normalization</span>
            <input
              type="checkbox"
              checked={player.normalizeOn}
              onChange={(event) => player.setNormalize(event.target.checked)}
            />
          </label>
          <button type="button" className="ghost small" onClick={onSignOut}>
            Sign Out
          </button>
          {version && <p className="app-version">Version {version}</p>}
          {update && (
            <div className="update-note">
              <p>Version {update.latest} is available.</p>
              <button
                type="button"
                className="ghost small"
                onClick={() => {
                  api.openReleasePage(update.url).catch(() => undefined);
                }}
              >
                View release
              </button>
            </div>
          )}
          <p className="app-credit">Client only. mStream server by Paul Sori (IrosTheBeggar).</p>
        </div>
      </aside>

      <main>
        <div className="topbar">
          <div className="topbar-left">
            {stack.length > 1 && (
              <button type="button" className="ghost small back-btn" onClick={back} aria-label="Go back" title="Go back">
                ←
              </button>
            )}
            <div className="topbar-titles">
              <h1 className="route-title">{heading.title}</h1>
              <p className="sub topbar-sub">
                {heading.sub ? `${heading.sub} · ` : ""}
                {route.name === "library" ? (
                  <>
                    Connected to <span className="server-host">{host}</span>
                  </>
                ) : (
                  host
                )}
              </p>
            </div>
          </div>
          <ThemeButton theme={theme} onCycle={onCycleTheme} />
        </div>

        {route.name === "library" && (
          <LibraryHome
            session={session}
            onSessionLost={onSessionLost}
            onSessionUpdated={onSessionUpdated}
          />
        )}
        {route.name === "playlists" && (
          <PlaylistsView
            onOpenPlaylist={(playlist) => open({ name: "playlist", playlist })}
            onSessionLost={onSessionLost}
          />
        )}
        {route.name === "playlist" && (
          <PlaylistView playlist={route.playlist} onSessionLost={onSessionLost} />
        )}
        {route.name === "dj" && <DjView session={session} onSessionUpdated={onSessionUpdated} />}
        {route.name === "artists" && (
          <ArtistsView
            onOpenArtist={(artist) => open({ name: "artist", artist })}
            onSessionLost={onSessionLost}
          />
        )}
        {route.name === "artist" && (
          <ArtistView
            artist={route.artist}
            onOpenAlbum={(album) => open({ name: "album", album })}
            onSessionLost={onSessionLost}
          />
        )}
        {route.name === "albums" && (
          <AlbumsView onOpenAlbum={(album) => open({ name: "album", album })} onSessionLost={onSessionLost} />
        )}
        {route.name === "album" && <AlbumView album={route.album} onSessionLost={onSessionLost} />}
        {route.name === "genres" && (
          <GenresView onOpenGenre={(genre) => open({ name: "genre", genre })} onSessionLost={onSessionLost} />
        )}
        {route.name === "genre" && <GenreView genre={route.genre} onSessionLost={onSessionLost} />}
        {route.name === "search" && (
          <SearchView
            onOpenArtist={(artist) => open({ name: "artist", artist })}
            onOpenAlbum={(album) => open({ name: "album", album })}
            onSessionLost={onSessionLost}
          />
        )}
      </main>

      <QueuePanel />
      <PlayerBar />
    </div>
  );
}
