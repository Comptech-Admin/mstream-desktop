import { formatDuration, trackArtist, trackTitle } from "../library";
import { usePlayer } from "../player";
import AddToPlaylist from "./AddToPlaylist";
import Icon from "./Icon";

const BITRATES: Record<string, string[]> = {
  mp3: ["128k", "192k", "256k", "320k"],
  opus: ["64k", "96k", "128k", "192k"],
  aac: ["64k", "96k", "128k", "192k"],
};

/** Side panel with the play queue and the transcode settings. */
export default function QueuePanel() {
  const p = usePlayer();
  if (!p.queueOpen) return null;

  const prefs = p.transcodePrefs;

  const changeCodec = (codec: string) => {
    const allowed = BITRATES[codec] ?? BITRATES.mp3;
    const bitrate = allowed.includes(prefs.bitrate) ? prefs.bitrate : allowed[allowed.length - 1];
    p.updateTranscode({ ...prefs, codec, bitrate });
  };

  return (
    <aside className="queue-panel" aria-label="Queue">
      <div className="queue-head">
        <h2>Queue</h2>
        <div className="row">
          <AddToPlaylist
            filepaths={p.queue.map((track) => track.filepath)}
            label="Save"
            title="Save queue to playlist"
            className="ghost small"
          />
          <button
            type="button"
            className="ghost small"
            onClick={p.clearQueue}
            disabled={p.queue.length === 0}
          >
            Clear
          </button>
          <button type="button" className="ghost small queue-close" onClick={p.closeQueue} aria-label="Close queue" title="Close queue">
            <Icon name="close" />
          </button>
        </div>
      </div>

      <div className="queue-list">
        {p.queue.length === 0 ? (
          <p className="muted queue-empty">The queue is empty. Click a track in your library to start listening.</p>
        ) : (
          p.queue.map((track, i) => {
            const current = i === p.index && p.currentTrack?.filepath === track.filepath;
            const title = trackTitle(track);
            return (
              <div className={`queue-row ${current ? "current" : ""}`} key={`${track.filepath}-${i}`}>
                <button
                  type="button"
                  className="queue-pick"
                  onClick={() => p.jumpTo(i)}
                  title={`Play ${title}`}
                >
                  <span className="queue-num" aria-hidden="true">
                    {current ? (p.playing ? "▶" : "♪") : i + 1}
                  </span>
                  <span className="queue-text">
                    <span className="queue-title">{title}</span>
                    <span className="queue-artist muted">{trackArtist(track) || "Unknown Artist"}</span>
                  </span>
                  <span className="queue-dur muted">{formatDuration(track.metadata.duration)}</span>
                </button>
                <button
                  type="button"
                  className="queue-remove"
                  onClick={() => p.removeAt(i)}
                  aria-label={`Remove ${title} from the queue`}
                  title="Remove from queue"
                >
                  ×
                </button>
              </div>
            );
          })
        )}
      </div>

      <div className="queue-foot">
        <h3>Playback</h3>
        <div className="volume-row">
          <button
            type="button"
            className="pill-btn"
            onClick={p.toggleMute}
            aria-label={p.muted ? "Unmute" : "Mute"}
            title={p.muted ? "Unmute" : "Mute"}
          >
            <Icon name={p.muted || p.volume === 0 ? "mute" : "volume"} />
          </button>
          <input
            className="seek"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={p.muted ? 0 : p.volume}
            aria-label="Volume"
            onChange={(e) => p.setVolume(Number(e.target.value))}
          />
        </div>
        {p.transcodeAvailable ? (
          <>
            <label className="switch">
              <input
                type="checkbox"
                checked={prefs.enabled}
                onChange={(e) => p.updateTranscode({ ...prefs, enabled: e.target.checked })}
              />
              Transcode audio
            </label>
            <p className="muted small-note">
              The server converts tracks before it sends them. Use this to save data, or to play tracks your
              connection or this app cannot use as they are.
            </p>
            <div className="row">
              <div className="queue-field">
                <label htmlFor="transcode-codec">Codec</label>
                <select id="transcode-codec" value={prefs.codec} onChange={(e) => changeCodec(e.target.value)}>
                  <option value="mp3">MP3</option>
                  <option value="opus">Opus</option>
                  <option value="aac">AAC</option>
                </select>
              </div>
              <div className="queue-field">
                <label htmlFor="transcode-bitrate">Bitrate</label>
                <select
                  id="transcode-bitrate"
                  value={prefs.bitrate}
                  onChange={(e) => p.updateTranscode({ ...prefs, bitrate: e.target.value })}
                >
                  {(BITRATES[prefs.codec] ?? BITRATES.mp3).map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </>
        ) : (
          <p className="muted small-note">
            This server does not offer transcoding. Tracks the app cannot play directly will not play.
          </p>
        )}
      </div>
    </aside>
  );
}
