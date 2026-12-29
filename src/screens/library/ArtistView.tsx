import { useLoad } from "../../hooks";
import { library, type AlbumRef } from "../../library";
import AlbumGrid, { cardFromAlbum, type AlbumCard } from "../../components/AlbumGrid";

interface Props {
  artist: string;
  onOpenAlbum: (album: AlbumRef) => void;
  onSessionLost: () => void;
}

export default function ArtistView({ artist, onOpenAlbum, onSessionLost }: Props) {
  const { data, loading, error } = useLoad(
    `artist:${artist}`,
    () => library.artistAlbums(artist),
    onSessionLost,
  );

  if (loading) return <p className="muted">Loading albums…</p>;
  if (error) return <div className="msg bad">{error}</div>;

  // v6.2.0 does not send the album artist; the artist of this page is it.
  const cards = (data ?? [])
    .map(cardFromAlbum)
    .filter((card): card is AlbumCard => card !== null)
    .map((card) =>
      card.ref.albumArtist
        ? card
        : {
            ...card,
            ref: { ...card.ref, albumArtist: artist },
            artists: card.artists.length > 0 ? card.artists : [artist],
          },
    );

  return <AlbumGrid albums={cards} onOpen={onOpenAlbum} />;
}
