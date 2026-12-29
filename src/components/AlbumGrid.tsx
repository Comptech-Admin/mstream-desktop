import type { Album, AlbumRef } from "../library";
import AlbumArt from "./AlbumArt";

export interface AlbumCard {
  ref: AlbumRef;
  art: string | null;
  artists: string[];
}

export function cardFromAlbum(album: Album): AlbumCard | null {
  if (!album.name) return null;
  return {
    ref: { name: album.name, albumArtist: album.album_artist ?? null, year: album.year ?? null },
    art: album.album_art_file,
    artists: album.artists ?? (album.album_artist ? [album.album_artist] : []),
  };
}

interface Props {
  albums: AlbumCard[];
  onOpen: (album: AlbumRef) => void;
}

export default function AlbumGrid({ albums, onOpen }: Props) {
  if (albums.length === 0) {
    return <p className="muted">No albums here.</p>;
  }
  return (
    <div className="album-grid">
      {albums.map((album) => (
        <button
          type="button"
          className="album-card"
          key={`${album.ref.name}|${album.ref.albumArtist ?? ""}|${album.ref.year ?? ""}`}
          onClick={() => onOpen(album.ref)}
          title={`Open ${album.ref.name}`}
        >
          <AlbumArt file={album.art} size="zl" className="album-card-art" />
          <span className="album-card-name">{album.ref.name}</span>
          <span className="album-card-artist">
            {album.artists.join(", ") || "Unknown Artist"}
            {album.ref.year ? ` · ${album.ref.year}` : ""}
          </span>
        </button>
      ))}
    </div>
  );
}
