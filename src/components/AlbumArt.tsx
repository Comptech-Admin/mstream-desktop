import { useEffect, useState } from "react";
import { library } from "../library";

interface Props {
  file: string | null | undefined;
  /** "zl" large card image, "zs" small row thumbnail. */
  size?: "zl" | "zs";
  className?: string;
}

// One fetch per cover per session. A missing cover is remembered too.
const cache = new Map<string, Promise<string | null>>();

function loadCover(file: string, size: "zl" | "zs"): Promise<string | null> {
  const key = `${file}|${size}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = library.albumArt(file, size).catch(() => null);
    cache.set(key, pending);
  }
  return pending;
}

/** Cover image with a quiet music-note tile as fallback. */
export default function AlbumArt({ file, size = "zl", className = "" }: Props) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    if (!file) {
      setSrc(null);
      return;
    }
    setSrc(null);
    loadCover(file, size).then((data) => {
      if (!alive) return;
      if (data) setSrc(data);
      else setFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [file, size]);

  const showImage = src && !failed;
  return (
    <div className={`album-art ${className} ${showImage ? "has-image" : ""}`} aria-hidden={!showImage}>
      {showImage ? (
        <img src={src} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />
      ) : (
        <span className="album-art-note">♪</span>
      )}
    </div>
  );
}
