import { formatDuration, trackAlbum, trackArtist, trackTitle, type Track } from "../library";
import { usePlayer } from "../player";
import AddToPlaylist from "./AddToPlaylist";

interface Props {
  tracks: Track[];
  /** When set, each row gets a remove button that calls this with the row index. */
  onRemove?: (index: number) => void;
  removeLabel?: string;
}

/** Track table. Click a row to play it and queue the rest of the list after it. */
export default function SongList({ tracks, onRemove, removeLabel = "Remove" }: Props) {
  const player = usePlayer();

  if (tracks.length === 0) {
    return <p className="muted">No tracks here.</p>;
  }
  return (
    <div className="table-wrap">
      <table className="song-table">
        <thead>
          <tr>
            <th className="col-num">#</th>
            <th>Title</th>
            <th>Artist</th>
            <th>Album</th>
            <th className="col-dur">Time</th>
            <th className="col-act" aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {tracks.map((track, index) => {
            const title = trackTitle(track);
            const isCurrent =
              player.index === index && player.currentTrack?.filepath === track.filepath;
            const play = () => player.playQueue(tracks, index);
            return (
              <tr
                key={`${track.filepath}-${index}`}
                className={`click ${isCurrent ? "current" : ""}`}
                tabIndex={0}
                aria-label={`Play ${title}`}
                onClick={play}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    play();
                  }
                }}
              >
                <td className="col-num muted">
                  {isCurrent ? (
                    <span className="row-indicator" aria-label={player.playing ? "Playing" : "Paused"}>
                      {player.playing ? "▶" : "♪"}
                    </span>
                  ) : (
                    (track.metadata.track ?? index + 1)
                  )}
                </td>
                <td className="col-title">{title}</td>
                <td className="col-artist muted">{trackArtist(track)}</td>
                <td className="col-album muted">{trackAlbum(track)}</td>
                <td className="col-dur muted">{formatDuration(track.metadata.duration)}</td>
                <td
                  className="col-act"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <AddToPlaylist filepaths={[track.filepath]} />
                  {onRemove && (
                    <button
                      type="button"
                      className="row-action"
                      title={removeLabel}
                      aria-label={`${removeLabel}: ${title}`}
                      onClick={() => onRemove(index)}
                    >
                      ×
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
