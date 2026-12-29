import { useState } from "react";
import { formatDuration, trackAlbum, trackArtist, trackTitle } from "../library";
import { usePlayer } from "../player";
import AlbumArt from "./AlbumArt";
import Icon from "./Icon";
import LyricsModal from "./LyricsModal";

function clock(seconds: number): string {
  return formatDuration(seconds) || "0:00";
}

/** Bottom player bar: cover, title, transport, seek, shuffle, repeat, queue. */
export default function PlayerBar() {
  const p = usePlayer();
  const [scrub, setScrub] = useState<number | null>(null);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const track = p.currentTrack;
  if (!track) return null;

  const hint = track.metadata.duration ?? 0;
  const dur = p.duration > 0 ? p.duration : hint;
  const pos = scrub ?? (dur > 0 ? Math.min(p.currentTime, dur) : p.currentTime);
  const title = trackTitle(track);
  const artist = trackArtist(track);
  const album = trackAlbum(track);
  const sub = [artist, album].filter(Boolean).join(" · ") || "Unknown Artist";

  const commitScrub = () => {
    if (scrub != null) {
      p.seekTo(scrub);
      setScrub(null);
    }
  };

  const repeatLabel =
    p.repeat === "one" ? "Repeat: this track" : p.repeat === "all" ? "Repeat: whole queue" : "Repeat: off";

  return (
    <footer className="player-bar" aria-label="Player">
      <div className="player-now">
        <AlbumArt
          file={track.metadata["album-art"] ?? track.album_art_file ?? null}
          size="zs"
          className="player-art"
        />
        <div className="player-text">
          <div className="player-title" title={title}>
            {title}
          </div>
          <div className="player-sub muted" title={sub}>
            {sub}
          </div>
        </div>
      </div>

      <div className="player-center">
        <div className="player-controls">
          <button type="button" className="icon-btn" onClick={p.prev} aria-label="Previous track" title="Previous">
            <Icon name="prev" />
          </button>
          <button
            type="button"
            className="play-btn"
            onClick={p.togglePlay}
            aria-label={p.playing ? "Pause" : "Play"}
            title={p.playing ? "Pause" : "Play"}
          >
            <Icon name={p.playing ? "pause" : "play"} />
          </button>
          <button type="button" className="icon-btn" onClick={p.next} aria-label="Next track" title="Next">
            <Icon name="next" />
          </button>
        </div>
        <div className="player-seek">
          <span className="seek-time">{clock(pos)}</span>
          <input
            className="seek"
            type="range"
            min={0}
            max={dur > 0 ? dur : 0}
            step={0.1}
            value={dur > 0 ? Math.min(pos, dur) : 0}
            disabled={dur <= 0}
            aria-label="Seek"
            onChange={(e) => setScrub(Number(e.target.value))}
            onPointerUp={commitScrub}
            onKeyUp={commitScrub}
            onBlur={commitScrub}
          />
          <span className="seek-time">{dur > 0 ? formatDuration(dur) : "--:--"}</span>
        </div>
        {p.error ? (
          <div className="player-note player-error" role="alert" title={p.error}>
            {p.error}
          </div>
        ) : (
          p.loading && (
            <div className="player-note muted" aria-live="polite">
              Loading…
            </div>
          )
        )}
      </div>

      <div className="player-right">
        {p.djOn && (
          <span className="pill on" title="Auto DJ is on">
            DJ
          </span>
        )}
        {p.streamKind === "transcoded" && (
          <span className="pill on" title="The server converts this track before it plays.">
            Transcode
          </span>
        )}
        <button
          type="button"
          className={`pill-btn ${lyricsOpen ? "on" : ""}`}
          onClick={() => setLyricsOpen((open) => !open)}
          aria-label="Lyrics"
          aria-pressed={lyricsOpen}
          title="Lyrics"
        >
          Lyrics
        </button>
        <button
          type="button"
          className={`pill-btn ${p.shuffle ? "on" : ""}`}
          onClick={() => p.setShuffle(!p.shuffle)}
          aria-label="Shuffle"
          aria-pressed={p.shuffle}
          title={p.shuffle ? "Shuffle: on" : "Shuffle: off"}
        >
          <Icon name="shuffle" />
        </button>
        <button
          type="button"
          className={`pill-btn ${p.repeat !== "off" ? "on" : ""}`}
          onClick={p.cycleRepeat}
          aria-label={repeatLabel}
          title={repeatLabel}
        >
          <Icon name={p.repeat === "one" ? "repeatOne" : "repeat"} />
        </button>
        <button
          type="button"
          className={`pill-btn ${p.queueOpen ? "on" : ""}`}
          onClick={p.toggleQueue}
          aria-label="Queue"
          aria-pressed={p.queueOpen}
          title="Queue"
        >
          <Icon name="queue" />
          <span>{p.queue.length}</span>
        </button>
      </div>
      <LyricsModal open={lyricsOpen} onClose={() => setLyricsOpen(false)} />
    </footer>
  );
}
