import { invoke } from "@tauri-apps/api/core";

/** One track as mStream returns it: a virtual path plus its metadata. */
export interface TrackMetadata {
  title?: string | null;
  artist?: string | null;
  "artist-display"?: string | null;
  album?: string | null;
  "album-artist"?: string | null;
  track?: number | null;
  disk?: number | null;
  year?: number | null;
  "album-art"?: string | null;
  duration?: number | null;
  genres?: string[] | null;
}

export interface Track {
  filepath: string;
  metadata: TrackMetadata;
  name?: string;
  album_art_file?: string | null;
}

/** One album card, as /db/albums and /db/artists-albums give it. */
export interface Album {
  /** Null only on the "singles" entry at the end of an artist's albums. */
  name: string | null;
  year: number | null;
  album_art_file: string | null;
  /** Not sent by v6.2.0; the views fall back to the track metadata. */
  album_artist?: string | null;
  artists?: string[];
}

export interface Genre {
  name: string;
  track_count: number;
}

export interface SearchHit {
  name: string;
  album_art_file: string | null;
  year?: number | null;
  album_artist?: string | null;
}

export interface SearchResults {
  artists: SearchHit[];
  albums: SearchHit[];
  title: Track[];
  files: Track[];
  lyrics: Track[];
}

/** What the app needs to open one album card again on /db/album-songs. */
export interface AlbumRef {
  name: string;
  albumArtist: string | null;
  year: number | null;
}

const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** Turn a raw item into a Track. Older servers (v6.2.0) send search hits
 *  with only a display name and a filepath, so fill in what is missing. */
function toTrack(raw: unknown): Track | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<Track> & { name?: string };
  if (typeof item.filepath !== "string" || !item.filepath) return null;
  const metadata: TrackMetadata =
    item.metadata && typeof item.metadata === "object" ? { ...item.metadata } : {};
  if (!metadata.title && item.name) metadata.title = item.name;
  if (!metadata["album-art"] && item.album_art_file) metadata["album-art"] = item.album_art_file;
  return { ...item, filepath: item.filepath, metadata };
}

const tracks = (value: unknown): Track[] =>
  list<unknown>(value)
    .map(toTrack)
    .filter((t): t is Track => t !== null);

export const library = {
  artists: async () => list<string>(await invoke("lib_artists")),
  albums: async () => list<Album>(await invoke("lib_albums")),
  artistAlbums: async (artist: string) =>
    list<Album>(await invoke("lib_artist_albums", { artist })),
  albumSongs: async (album: AlbumRef) =>
    tracks(
      await invoke("lib_album_songs", {
        album: album.name,
        albumArtist: album.albumArtist,
        year: album.year,
      }),
    ),
  genres: async () => list<Genre>(await invoke("lib_genres")),
  genreSongs: async (genre: string) => tracks(await invoke("lib_genre_songs", { genre })),
  recentAdded: async (limit = 50) => tracks(await invoke("lib_recent", { limit })),
  search: async (query: string): Promise<SearchResults> => {
    const raw = (await invoke("lib_search", { query })) as Partial<SearchResults> | null;
    return {
      artists: list<SearchHit>(raw?.artists),
      albums: list<SearchHit>(raw?.albums),
      title: tracks(raw?.title),
      files: tracks(raw?.files),
      lyrics: tracks(raw?.lyrics),
    };
  },
  albumArt: (file: string, compress: "zl" | "zs" = "zl") =>
    invoke<string | null>("album_art", { file, compress }),
  /** Auto DJ: random songs outside the turned-off folders, plus the new skip list. */
  djPick: async (ignoreVPaths: string[], ignoreList: number[]): Promise<DjPick> => {
    const raw = (await invoke("dj_pick", { ignoreVPaths, ignoreList })) as
      | { songs?: unknown; ignoreList?: unknown }
      | null;
    return {
      songs: tracks(raw?.songs),
      ignoreList: list<number>(raw?.ignoreList).filter((n) => Number.isFinite(n)),
    };
  },
  playlists: async () => list<Playlist>(await invoke("playlists")),
  playlistSongs: async (name: string): Promise<PlaylistTrack[]> =>
    tracks(await invoke("playlist_songs", { name }))
      .map((track) => ({ ...track, id: (track as { id?: unknown }).id }))
      .filter((track): track is PlaylistTrack => typeof track.id === "number"),
  playlistCreate: (title: string) => invoke<unknown>("playlist_create", { title }),
  playlistRename: (oldName: string, newName: string) =>
    invoke<unknown>("playlist_rename", { oldName, newName }),
  playlistDelete: (name: string) => invoke<unknown>("playlist_delete", { name }),
  playlistAdd: (name: string, song: string) => invoke<unknown>("playlist_add", { name, song }),
  playlistRemove: (id: number) => invoke<unknown>("playlist_remove", { id }),
  lyrics: async (path: string): Promise<Lyrics | null> => {
    const raw = (await invoke("track_lyrics", { path })) as LyricsRaw | null;
    if (!raw) return null;
    const plain = pickLyricsText(raw.lyrics);
    const syncedLrc = pickLyricsText(raw.syncedLyrics);
    return plain || syncedLrc ? { plain, syncedLrc } : null;
  },
};

export interface DjPick {
  songs: Track[];
  /** Server track ids of recent picks; send back on the next call to avoid repeats. */
  ignoreList: number[];
}

export interface Playlist {
  name: string;
}

/** One track inside a playlist, with the server id used to remove it again. */
export interface PlaylistTrack extends Track {
  id: number;
}

export interface Lyrics {
  /** Plain text lyrics, or null. */
  plain: string | null;
  /** Timed LRC lyrics (raw text with [mm:ss] marks), or null. */
  syncedLrc: string | null;
}

interface LyricsBasket {
  default?: number;
  lyrics?: { data?: string | null }[];
}

interface LyricsRaw {
  lyrics?: LyricsBasket;
  syncedLyrics?: LyricsBasket;
}

function pickLyricsText(basket?: LyricsBasket): string | null {
  const entries = basket?.lyrics ?? [];
  if (entries.length === 0) return null;
  const index = basket?.default;
  const pick = typeof index === "number" && index >= 0 && index < entries.length ? index : 0;
  return entries[pick]?.data?.trim() || null;
}

// ── Small display helpers ────────────────────────────────────────────────────

export function trackTitle(track: Track): string {
  return track.metadata?.title?.trim() || track.filepath.split("/").pop() || track.filepath;
}

export function trackArtist(track: Track): string {
  return track.metadata?.["artist-display"]?.trim() || track.metadata?.artist?.trim() || "";
}

export function trackAlbum(track: Track): string {
  return track.metadata?.album?.trim() || "";
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}
