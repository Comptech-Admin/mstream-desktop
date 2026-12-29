import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as api from "./api";
import type { TranscodePrefs } from "./api";
import { errorText, isSessionError } from "./api";
import { library, trackAlbum, trackArtist, trackTitle, type Track } from "./library";

export type RepeatMode = "off" | "all" | "one";
export type StreamKind = "none" | "direct" | "transcoded";
type ModeOverride = "auto" | "direct" | "transcoded";

interface QueueSave {
  queue: Track[];
  index: number;
  shuffle: boolean;
  repeat: RepeatMode;
  volume: number;
  muted: boolean;
  djOn: boolean;
  djVpaths: string[];
  djIgnoreList: number[];
}

const STORAGE_KEY = "mstream-queue-v1";
const MAX_QUEUE = 2000;
const MAX_IGNORE = 500;

const DEFAULT_PREFS: TranscodePrefs = { enabled: false, codec: "mp3", bitrate: "192k" };

function loadSaved(): QueueSave {
  const empty: QueueSave = {
    queue: [],
    index: -1,
    shuffle: false,
    repeat: "off",
    volume: 1,
    muted: false,
    djOn: false,
    djVpaths: [],
    djIgnoreList: [],
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<QueueSave>;
    const queue = Array.isArray(parsed.queue)
      ? parsed.queue.filter((t): t is Track => !!t && typeof t.filepath === "string").slice(-MAX_QUEUE)
      : [];
    const index =
      typeof parsed.index === "number" && parsed.index >= 0 && parsed.index < queue.length
        ? parsed.index
        : queue.length > 0
          ? 0
          : -1;
    const repeat: RepeatMode = parsed.repeat === "all" || parsed.repeat === "one" ? parsed.repeat : "off";
    const volume = typeof parsed.volume === "number" && parsed.volume >= 0 && parsed.volume <= 1 ? parsed.volume : 1;
    return {
      queue,
      index,
      shuffle: parsed.shuffle === true,
      repeat,
      volume,
      muted: parsed.muted === true,
      djOn: parsed.djOn === true,
      djVpaths: Array.isArray(parsed.djVpaths)
        ? parsed.djVpaths.filter((v): v is string => typeof v === "string")
        : [],
      djIgnoreList: Array.isArray(parsed.djIgnoreList)
        ? parsed.djIgnoreList.filter((n): n is number => typeof n === "number" && Number.isFinite(n)).slice(-MAX_IGNORE)
        : [],
    };
  } catch {
    return empty;
  }
}

function fileExt(path: string): string {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function streamUrl(base: string, track: Track, transcode: TranscodePrefs | null, offset: number): string {
  const params = new URLSearchParams();
  params.set("f", track.filepath);
  if (transcode) {
    params.set("c", transcode.codec);
    params.set("b", transcode.bitrate);
    if (offset > 0.05) params.set("o", offset.toFixed(3));
    return `${base}/transcode?${params.toString()}`;
  }
  return `${base}/media?${params.toString()}`;
}

export interface PlayerValue {
  queue: Track[];
  index: number;
  currentTrack: Track | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  loading: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  volume: number;
  muted: boolean;
  streamKind: StreamKind;
  error: string;
  queueOpen: boolean;
  transcodeAvailable: boolean;
  transcodePrefs: TranscodePrefs;
  djOn: boolean;
  djBusy: boolean;
  /** Folders Auto DJ may pick from. Empty means all folders. */
  djVpaths: string[];
  playQueue: (tracks: Track[], startIndex?: number, shuffle?: boolean) => void;
  togglePlay: () => void;
  next: () => void;
  prev: () => void;
  seekTo: (seconds: number) => void;
  setShuffle: (on: boolean) => void;
  cycleRepeat: () => void;
  setVolume: (value: number) => void;
  toggleMute: () => void;
  jumpTo: (index: number) => void;
  removeAt: (index: number) => void;
  clearQueue: () => void;
  toggleQueue: () => void;
  closeQueue: () => void;
  updateTranscode: (prefs: TranscodePrefs) => void;
  startDj: () => void;
  stopDj: () => void;
  setDjVpaths: (vpaths: string[]) => void;
}

const PlayerContext = createContext<PlayerValue | null>(null);

export function usePlayer(): PlayerValue {
  const value = useContext(PlayerContext);
  if (!value) throw new Error("usePlayer must be used inside PlayerProvider");
  return value;
}

interface ProviderProps {
  session: api.Session;
  onSessionLost: () => void;
  children: ReactNode;
}

export default function PlayerProvider({ session, onSessionLost, children }: ProviderProps) {
  const initial = useMemo(loadSaved, []);
  const features = session.features ?? {};
  const transcodeAvailable = !!features.transcode && typeof features.transcode === "object";
  const supportedAudio =
    features.supportedAudioFiles && typeof features.supportedAudioFiles === "object"
      ? (features.supportedAudioFiles as Record<string, boolean>)
      : null;

  const [queue, setQueue] = useState<Track[]>(initial.queue);
  const [index, setIndex] = useState(initial.index);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [loading, setLoading] = useState(false);
  const [shuffle, setShuffleState] = useState(initial.shuffle);
  const [repeat, setRepeatState] = useState<RepeatMode>(initial.repeat);
  const [volume, setVolumeState] = useState(initial.volume);
  const [muted, setMutedState] = useState(initial.muted);
  const [streamKind, setStreamKind] = useState<StreamKind>("none");
  const [error, setError] = useState("");
  const [queueOpen, setQueueOpen] = useState(false);
  const [transcodePrefs, setTranscodePrefs] = useState<TranscodePrefs>(DEFAULT_PREFS);
  const [djOn, setDjOn] = useState(initial.djOn);
  const [djVpaths, setDjVpathsState] = useState<string[]>(initial.djVpaths);
  const [djBusy, setDjBusy] = useState(false);

  // Refs mirror the state for the audio element events, which are bound once.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const queueRef = useRef(queue);
  const indexRef = useRef(index);
  const shuffleRef = useRef(shuffle);
  const repeatRef = useRef(repeat);
  const prefsRef = useRef(transcodePrefs);
  const availableRef = useRef(transcodeAvailable);
  availableRef.current = transcodeAvailable;
  const supportedRef = useRef(supportedAudio);
  supportedRef.current = supportedAudio;
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const streamKindRef = useRef<StreamKind>("none");
  const baseRef = useRef("");
  const wantPlayRef = useRef(false);
  const offsetRef = useRef(0);
  const durationHintRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);
  const overrideRef = useRef<ModeOverride>("auto");
  const triedRef = useRef<Set<StreamKind>>(new Set());
  const seqRef = useRef(0);
  const djOnRef = useRef(djOn);
  const djVpathsRef = useRef(djVpaths);
  const djIgnoreRef = useRef(initial.djIgnoreList);
  const djBusyRef = useRef(false);
  const djPickRef = useRef<(replaceQueue: boolean) => Promise<void>>(async () => undefined);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const togglePlayRef = useRef<() => void>(() => undefined);
  const nextRef = useRef<() => void>(() => undefined);
  const prevRef = useRef<() => void>(() => undefined);

  const setQueueBoth = useCallback((next: Track[]) => {
    queueRef.current = next;
    setQueue(next);
  }, []);

  /** Forget which stream type was tried and why, so the next track starts fresh. */
  const resetStreamChoice = useCallback(() => {
    overrideRef.current = "auto";
    triedRef.current = new Set();
  }, []);

  /** Load the track at the current index. `offset` starts that many seconds in (transcode seek). */
  const loadTrack = useCallback((offset = 0) => {
    const audio = audioRef.current;
    const track = queueRef.current[indexRef.current] ?? null;
    const seq = ++seqRef.current;
    setError("");
    if (!audio || !track || !baseRef.current) {
      if (audio) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }
      offsetRef.current = 0;
      durationHintRef.current = 0;
      streamKindRef.current = "none";
      setStreamKind("none");
      setCurrentTime(0);
      setDuration(0);
      setLoading(false);
      setPlaying(false);
      return;
    }
    const ext = fileExt(track.filepath);
    const extOk = !supportedRef.current || supportedRef.current[ext] !== false;
    const override = overrideRef.current;
    const useTranscode =
      override === "transcoded" ||
      (override === "auto" && availableRef.current && (prefsRef.current.enabled || !extOk));
    const kind: StreamKind = useTranscode ? "transcoded" : "direct";
    triedRef.current.add(kind);

    offsetRef.current = useTranscode ? offset : 0;
    pendingSeekRef.current = !useTranscode && offset > 0.05 ? offset : null;
    const hint = track.metadata.duration ?? 0;
    durationHintRef.current = hint;
    streamKindRef.current = kind;
    setStreamKind(kind);
    setCurrentTime(offsetRef.current);
    setDuration(useTranscode && hint > 0 ? hint : 0);
    setLoading(true);

    audio.src = streamUrl(baseRef.current, track, useTranscode ? prefsRef.current : null, offset);
    audio.load();
    if (wantPlayRef.current) {
      setPlaying(true);
      const started = audio.play();
      if (started) {
        started.catch((err: unknown) => {
          if (seq !== seqRef.current) return;
          if ((err as { name?: string } | null)?.name === "NotAllowedError") {
            wantPlayRef.current = false;
            setPlaying(false);
            setError("The app could not start the audio. Press Play again.");
          }
          // Other rejections are followed by the error event, which tries the other stream type.
        });
      }
    } else {
      setPlaying(false);
    }
  }, []);

  /** Move the play head to `target` and start it. */
  const playAt = useCallback(
    (target: number) => {
      indexRef.current = target;
      setIndex(target);
      resetStreamChoice();
      wantPlayRef.current = true;
      loadTrack(0);
    },
    [loadTrack, resetStreamChoice],
  );

  /** Put the next track on (or stop at the end, or ask Auto DJ for one). */
  const advance = useCallback(
    (auto: boolean) => {
      const q = queueRef.current;
      if (q.length === 0) return;
      const cur = indexRef.current;

      if (auto && repeatRef.current === "one") {
        wantPlayRef.current = true;
        const audio = audioRef.current;
        if (streamKindRef.current === "transcoded") {
          loadTrack(0);
        } else if (audio) {
          try {
            audio.currentTime = 0;
          } catch {
            // If the seek fails, the track simply plays again from the start.
          }
          setCurrentTime(0);
          const started = audio.play();
          if (started) started.catch(() => undefined);
        }
        return;
      }

      let nextIdx: number;
      if (shuffleRef.current && q.length > 1) {
        do {
          nextIdx = Math.floor(Math.random() * q.length);
        } while (nextIdx === cur);
      } else {
        nextIdx = cur + 1;
        if (nextIdx >= q.length) {
          if (djOnRef.current) {
            wantPlayRef.current = true;
            void djPickRef.current(false);
            return;
          }
          if (repeatRef.current === "all" || !auto) {
            nextIdx = 0;
          } else {
            // End of the queue with repeat off.
            wantPlayRef.current = false;
            setPlaying(false);
            setCurrentTime(durationRef.current);
            audioRef.current?.pause();
            return;
          }
        }
      }
      indexRef.current = nextIdx;
      setIndex(nextIdx);
      resetStreamChoice();
      if (!auto) wantPlayRef.current = true;
      loadTrack(0);
    },
    [loadTrack, resetStreamChoice],
  );

  /** A stream failed: try the other stream type once before giving up. */
  const handleAudioError = useCallback(() => {
    const audio = audioRef.current;
    const track = queueRef.current[indexRef.current];
    if (!audio || !track || !audio.getAttribute("src") || audio.error == null) return;

    const ext = fileExt(track.filepath);
    const extOk = !supportedRef.current || supportedRef.current[ext] !== false;
    const tried = triedRef.current;
    let candidate: "direct" | "transcoded" | null = null;
    if (!tried.has("transcoded") && availableRef.current) candidate = "transcoded";
    else if (!tried.has("direct") && extOk) candidate = "direct";

    if (candidate) {
      overrideRef.current = candidate;
      const pos = offsetRef.current + (Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
      loadTrack(pos);
      return;
    }

    // Neither stream type works for this file.
    seqRef.current += 1;
    wantPlayRef.current = false;
    audio.pause();
    setPlaying(false);
    setLoading(false);
    setError(
      `Could not play “${trackTitle(track)}”. The file may be damaged, or the server cannot convert it.`,
    );
  }, [loadTrack]);

  const seekTo = useCallback(
    (seconds: number) => {
      const audio = audioRef.current;
      const track = queueRef.current[indexRef.current];
      if (!audio || !track) return;
      const dur =
        durationRef.current > 0
          ? durationRef.current
          : durationHintRef.current > 0
            ? durationHintRef.current
            : 0;
      const target = Math.max(0, dur > 0 ? Math.min(seconds, dur) : seconds);
      if (streamKindRef.current === "transcoded") {
        // The server seeks by re-encoding from the chosen second.
        loadTrack(target);
      } else {
        try {
          if (audio.readyState >= 1) audio.currentTime = target;
          else pendingSeekRef.current = target;
        } catch {
          pendingSeekRef.current = target;
        }
        setCurrentTime(target);
      }
    },
    [loadTrack],
  );

  // Audio element, created once.
  useEffect(() => {
    const audio = new Audio();
    audio.preload = "auto";
    audio.volume = initial.volume;
    audio.muted = initial.muted;
    audioRef.current = audio;

    const onTime = () => {
      const pos = offsetRef.current + audio.currentTime;
      if (Number.isFinite(pos)) setCurrentTime(pos);
    };
    const onDuration = () => {
      if (streamKindRef.current === "transcoded") {
        if (durationHintRef.current > 0) setDuration(durationHintRef.current);
      } else if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      } else if (durationHintRef.current > 0) {
        setDuration(durationHintRef.current);
      }
    };
    const onLoadedMetadata = () => {
      if (pendingSeekRef.current != null && streamKindRef.current === "direct") {
        const target = pendingSeekRef.current;
        pendingSeekRef.current = null;
        try {
          audio.currentTime = target;
        } catch {
          // Keep playing from the start if the browser refuses the seek.
        }
      }
      onDuration();
    };
    const onPlay = () => {
      setPlaying(true);
      setLoading(false);
    };
    const onPause = () => {
      if (audio.paused) setPlaying(false);
    };
    const onWaiting = () => setLoading(true);
    const onPlaying = () => {
      setLoading(false);
      setPlaying(true);
    };
    const onCanPlay = () => setLoading(false);
    const onEnded = () => advance(true);
    const onError = () => handleAudioError();

    const listeners: [string, () => void][] = [
      ["timeupdate", onTime],
      ["durationchange", onDuration],
      ["loadedmetadata", onLoadedMetadata],
      ["play", onPlay],
      ["pause", onPause],
      ["waiting", onWaiting],
      ["playing", onPlaying],
      ["canplay", onCanPlay],
      ["ended", onEnded],
      ["error", onError],
    ];
    for (const [name, handler] of listeners) audio.addEventListener(name, handler);

    return () => {
      for (const [name, handler] of listeners) audio.removeEventListener(name, handler);
      seqRef.current += 1;
      wantPlayRef.current = false;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audioRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [advance, handleAudioError]);

  /** Ask the server for one random song for Auto DJ and put it on. */
  const djPick = useCallback(
    async (replaceQueue: boolean) => {
      if (djBusyRef.current) return;
      djBusyRef.current = true;
      setDjBusy(true);
      try {
        const all = session.vpaths;
        const included = djVpathsRef.current.filter((v) => all.includes(v));
        const ignoreVPaths =
          included.length === 0 || included.length >= all.length ? [] : all.filter((v) => !included.includes(v));
        const pick = await library.djPick(ignoreVPaths, djIgnoreRef.current);
        djIgnoreRef.current = pick.ignoreList;
        if (pick.songs.length === 0) {
          wantPlayRef.current = false;
          setPlaying(false);
          setError("Auto DJ found no songs in the folders you chose.");
          return;
        }
        const before = queueRef.current.length;
        const combined = replaceQueue ? pick.songs : [...queueRef.current, ...pick.songs];
        const drop = Math.max(0, combined.length - MAX_QUEUE);
        setQueueBoth(drop > 0 ? combined.slice(drop) : combined);
        const target = replaceQueue ? 0 : before - drop;
        indexRef.current = target;
        setIndex(target);
        resetStreamChoice();
        loadTrack(0);
      } catch (err) {
        if (isSessionError(err)) {
          onSessionLost();
          return;
        }
        wantPlayRef.current = false;
        setPlaying(false);
        setError(errorText(err));
      } finally {
        djBusyRef.current = false;
        setDjBusy(false);
      }
    },
    [session.vpaths, onSessionLost, loadTrack, resetStreamChoice, setQueueBoth],
  );
  djPickRef.current = djPick;

  // Find the local stream proxy once, then load the saved queue's current track (paused).
  useEffect(() => {
    let alive = true;
    Promise.all([
      api.streamBase().catch(() => ""),
      api.getSettings().catch(() => null),
    ]).then(([base, settings]) => {
      if (!alive) return;
      baseRef.current = base;
      if (settings?.transcode) {
        prefsRef.current = settings.transcode;
        setTranscodePrefs(settings.transcode);
      }
      if (indexRef.current >= 0 && queueRef.current[indexRef.current]) {
        loadTrack(0);
      } else if (djOnRef.current) {
        // Auto DJ was on and the queue is gone: pick a new song.
        wantPlayRef.current = true;
        void djPickRef.current(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [loadTrack]);

  // Volume and mute reach the audio element.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    audio.muted = muted;
  }, [volume, muted]);

  // Save the queue between restarts. Keep only the newest MAX_QUEUE tracks.
  useEffect(() => {
    const keep = queue.length > MAX_QUEUE ? queue.slice(-MAX_QUEUE) : queue;
    const data: QueueSave = {
      queue: keep,
      index: index - (queue.length - keep.length),
      shuffle,
      repeat,
      volume,
      muted,
      djOn,
      djVpaths,
      djIgnoreList: djIgnoreRef.current,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Storage is full: the queue still works for this session.
    }
  }, [queue, index, shuffle, repeat, volume, muted, djOn, djVpaths]);

  const playQueue = useCallback(
    (tracks: Track[], startIndex = 0, shuffleStart?: boolean) => {
      if (tracks.length === 0) return;
      const list = tracks.slice(0, MAX_QUEUE);
      const start = Math.min(Math.max(0, startIndex), list.length - 1);
      setQueueBoth(list);
      if (shuffleStart !== undefined) {
        shuffleRef.current = shuffleStart;
        setShuffleState(shuffleStart);
      }
      playAt(start);
    },
    [playAt, setQueueBoth],
  );

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const track = queueRef.current[indexRef.current];
    if (!track) {
      if (queueRef.current.length > 0) playAt(0);
      return;
    }
    if (audio.paused) {
      wantPlayRef.current = true;
      if (!audio.getAttribute("src")) {
        loadTrack(offsetRef.current);
        return;
      }
      setPlaying(true);
      const started = audio.play();
      if (started) {
        started.catch((err: unknown) => {
          if ((err as { name?: string } | null)?.name === "NotAllowedError") {
            wantPlayRef.current = false;
            setPlaying(false);
          }
        });
      }
    } else {
      wantPlayRef.current = false;
      audio.pause();
      setPlaying(false);
    }
  }, [loadTrack, playAt]);

  const next = useCallback(() => {
    wantPlayRef.current = true;
    advance(false);
  }, [advance]);

  const prev = useCallback(() => {
    const audio = audioRef.current;
    if (indexRef.current < 0 || queueRef.current.length === 0) return;
    if (audio && offsetRef.current + audio.currentTime > 3) {
      seekTo(0);
      return;
    }
    const prevIdx = indexRef.current > 0 ? indexRef.current - 1 : queueRef.current.length - 1;
    playAt(prevIdx);
  }, [playAt, seekTo]);

  const setShuffle = useCallback((on: boolean) => {
    shuffleRef.current = on;
    setShuffleState(on);
  }, []);

  const cycleRepeat = useCallback(() => {
    setRepeatState((current) => {
      const nextMode: RepeatMode = current === "off" ? "all" : current === "all" ? "one" : "off";
      repeatRef.current = nextMode;
      return nextMode;
    });
  }, []);

  const setVolume = useCallback((value: number) => {
    const clamped = Math.min(1, Math.max(0, value));
    setVolumeState(clamped);
    if (clamped > 0) setMutedState(false);
  }, []);

  const toggleMute = useCallback(() => setMutedState((m) => !m), []);

  const jumpTo = useCallback(
    (target: number) => {
      if (target < 0 || target >= queueRef.current.length) return;
      playAt(target);
    },
    [playAt],
  );

  const removeAt = useCallback(
    (target: number) => {
      const q = queueRef.current;
      if (target < 0 || target >= q.length) return;
      const rest = q.filter((_, k) => k !== target);
      setQueueBoth(rest);
      const cur = indexRef.current;
      if (rest.length === 0) {
        indexRef.current = -1;
        setIndex(-1);
        wantPlayRef.current = false;
        loadTrack(0);
        return;
      }
      if (target < cur) {
        indexRef.current = cur - 1;
        setIndex(cur - 1);
      } else if (target === cur) {
        const nextIdx = Math.min(cur, rest.length - 1);
        indexRef.current = nextIdx;
        setIndex(nextIdx);
        resetStreamChoice();
        loadTrack(0);
      }
    },
    [loadTrack, resetStreamChoice, setQueueBoth],
  );

  const clearQueue = useCallback(() => {
    setQueueBoth([]);
    indexRef.current = -1;
    setIndex(-1);
    wantPlayRef.current = false;
    loadTrack(0);
  }, [loadTrack, setQueueBoth]);

  const toggleQueue = useCallback(() => setQueueOpen((open) => !open), []);
  const closeQueue = useCallback(() => setQueueOpen(false), []);

  const updateTranscode = useCallback(
    (nextPrefs: TranscodePrefs) => {
      prefsRef.current = nextPrefs;
      setTranscodePrefs(nextPrefs);
      api.setTranscode(nextPrefs.enabled, nextPrefs.codec, nextPrefs.bitrate).catch(() => undefined);
      // While music plays, reload the same spot with the new stream type.
      if (wantPlayRef.current && indexRef.current >= 0) {
        const audio = audioRef.current;
        const pos = offsetRef.current + (audio && Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
        resetStreamChoice();
        loadTrack(pos);
      }
    },
    [loadTrack, resetStreamChoice],
  );

  const startDj = useCallback(() => {
    djOnRef.current = true;
    setDjOn(true);
    wantPlayRef.current = true;
    void djPickRef.current(true);
  }, []);

  const stopDj = useCallback(() => {
    djOnRef.current = false;
    setDjOn(false);
  }, []);

  const setDjVpaths = useCallback((vpaths: string[]) => {
    djVpathsRef.current = vpaths;
    setDjVpathsState(vpaths);
  }, []);

  const currentTrack = index >= 0 ? (queue[index] ?? null) : null;

  togglePlayRef.current = togglePlay;
  nextRef.current = next;
  prevRef.current = prev;

  // Media keys, the tray menu, and the Windows media overlay. Bound once; refs
  // give the latest callbacks.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    api
      .onMediaControl((action) => {
        switch (action) {
          case "toggle":
            togglePlayRef.current();
            break;
          case "play":
            if (!playingRef.current) togglePlayRef.current();
            break;
          case "pause":
          case "stop":
            if (playingRef.current) togglePlayRef.current();
            break;
          case "next":
            nextRef.current();
            break;
          case "previous":
            prevRef.current();
            break;
        }
      })
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  // Keep the Windows media overlay in step with the current track and state.
  useEffect(() => {
    const track = index >= 0 ? (queue[index] ?? null) : null;
    const seconds = track?.metadata?.duration ?? 0;
    api
      .setMediaMetadata({
        title: track ? trackTitle(track) : null,
        artist: track ? trackArtist(track) || null : null,
        album: track ? trackAlbum(track) || null : null,
        duration: seconds > 0 ? seconds : null,
      })
      .catch(() => undefined);
  }, [queue, index]);

  useEffect(() => {
    api.setMediaPlayback(playing).catch(() => undefined);
  }, [playing]);

  const value: PlayerValue = {
    queue,
    index,
    currentTrack,
    playing,
    currentTime,
    duration,
    loading,
    shuffle,
    repeat,
    volume,
    muted,
    streamKind,
    error,
    queueOpen,
    transcodeAvailable,
    transcodePrefs,
    djOn,
    djBusy,
    djVpaths,
    playQueue,
    togglePlay,
    next,
    prev,
    seekTo,
    setShuffle,
    cycleRepeat,
    setVolume,
    toggleMute,
    jumpTo,
    removeAt,
    clearQueue,
    toggleQueue,
    closeQueue,
    updateTranscode,
    startDj,
    stopDj,
    setDjVpaths,
  };

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}
