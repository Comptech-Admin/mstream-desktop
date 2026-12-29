import { useLoad } from "../../hooks";
import { library, type AlbumRef } from "../../library";
import AlbumGrid, { cardFromAlbum, type AlbumCard } from "../../components/AlbumGrid";

interface Props {
  onOpenAlbum: (album: AlbumRef) => void;
  onSessionLost: () => void;
}

export default function AlbumsView({ onOpenAlbum, onSessionLost }: Props) {
  const { data, loading, error } = useLoad("albums", () => library.albums(), onSessionLost);

  if (loading) return <p className="muted">Loading albums…</p>;
  if (error) return <div className="msg bad">{error}</div>;

  const cards = (data ?? [])
    .map(cardFromAlbum)
    .filter((card): card is AlbumCard => card !== null);

  return <AlbumGrid albums={cards} onOpen={onOpenAlbum} />;
}
