import { useEffect, useMemo, useState } from "react";
import { errorText } from "../api";
import { library, trackArtist, trackTitle, type Lyrics } from "../library";
import { usePlayer } from "../player";

interface Props {
  open: boolean;
  onClose: () => void;
}

interface Line {
  time: number;
  text: string;
}

/** Turn LRC text into timed lines. Lines without a time mark are skipped. */
function parseLrc(data: string): Line[] {
  const lines: Line[] = [];
  for (const raw of data.split(/\r?\n/)) {
    const marks = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (marks.length === 0) continue;
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    if (!text) continue;
    for (const mark of marks) {
      lines.push({ time: Number(mark[1]) * 60 + Number(mark[2]), text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

/** Lyrics panel for the current track. Synced lines follow the playback time. */
export default function LyricsModal({ open, onClose }: Props) {
  const p = usePlayer();
  const track = p.currentTrack;
  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !track) return;
    let alive = true;
    setLoading(true);
    setError("");
    setLyrics(null);
    library
      .lyrics(track.filepath)
      .then((result) => {
        if (!alive) return;
        setLyrics(result);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setError(errorText(err));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, track?.filepath]);

  const lines = useMemo(
    () => (lyrics?.syncedLrc ? parseLrc(lyrics.syncedLrc) : []),
    [lyrics],
  );
  const active = useMemo(() => {
    let index = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].time <= p.currentTime + 0.25) index = i;
      else break;
    }
    return index;
  }, [lines, p.currentTime]);

  if (!open || !track) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card lyrics-card"
        role="dialog"
        aria-modal="true"
        aria-label="Lyrics"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="lyrics-head-text">
            <h2>{trackTitle(track)}</h2>
            <p className="muted small-note">{trackArtist(track)}</p>
          </div>
          <button type="button" className="ghost small" onClick={onClose} aria-label="Close lyrics">
            Close
          </button>
        </div>

        <div className="modal-body lyrics-body">
          {loading && <p className="muted">Loading lyrics…</p>}
          {error && <div className="msg bad">{error}</div>}
          {!loading && !error && !lyrics && (
            <p className="muted">No lyrics for this track.</p>
          )}
          {!loading && !error && lyrics && lines.length > 0 && (
            <div className="lyrics-lines">
              {lines.map((line, i) => (
                <button
                  type="button"
                  key={`${line.time}-${i}`}
                  className={`lyrics-line ${i === active ? "active" : ""}`}
                  onClick={() => p.seekTo(line.time)}
                >
                  {line.text}
                </button>
              ))}
            </div>
          )}
          {!loading && !error && lyrics && lines.length === 0 && lyrics.plain && (
            <p className="lyrics-plain">{lyrics.plain}</p>
          )}
        </div>
      </div>
    </div>
  );
}
