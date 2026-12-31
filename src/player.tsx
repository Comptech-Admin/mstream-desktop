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

/** Turn a gain in dB into a volume multiplier (0 dB → 1). */
function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

/** One song in the form the normalizer wants. */
function normalizeItemFor(track: Track): api.NormalizeItem {
  const seconds = track.metadata?.duration;
  return {
    path: track.filepath,
    duration: typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds : null,
  };
}

/** Every song in the queue, for a cached-gain lookup only (no measurement). */
function queueNormalizeItems(queue: Track[]): api.NormalizeItem[] {
  return queue.map(normalizeItemFor);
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
  normalizeOn: boolean;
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
  setNormalize: (on: boolean) => void;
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
  const [normalizeOn, setNormalizeOnState] = useState(true);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [djOn, setDjOn] = useState(initial.djOn);
  const [djVpaths, setDjVpathsState] = useState<string[]>(initial.djVpaths);
  const [djBusy, setDjBusy] = useState(false);

  // Refs mirror the state for the audio element events, which are bound once.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** Second element for boosts. Its sound goes through a Web Audio gain node. */
  const boostRef = useRef<HTMLAudioElement | null>(null);
  /** The element that plays the current song: the plain one or the boost one. */
  const activeRef = useRef<HTMLAudioElement | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  /** True after the Web Audio path failed once; boosts are skipped for the session. */
  const boostBrokenRef = useRef(false);
  /** True while the active element is the Web Audio one. */
  const routedRef = useRef(false);
  /** Linear normalization gain of the current song (1 = no change). */
  const normGainRef = useRef(1);
  const normalizeOnRef = useRef(true);
  const gainsRef = useRef<Map<string, api.GainInfo>>(new Map());
  /** Paths already checked against the saved-gain cache this session. */
  const cacheCheckedRef = useRef<Set<string>>(new Set());
  /** File path of the song whose stream is loaded in the active element. */
  const loadedPathRef = useRef<string | null>(null);
  const volumeRef = useRef(initial.volume);
  const mutedRef = useRef(initial.muted);
  /** Bumped by every track load, so a late gain lookup cannot start an old song. */
  const playIntentRef = useRef(0);
  /** Points at the latest loadTrack, for callbacks made before it is defined. */
  const loadTrackRef = useRef<(offset?: number) => void>(() => undefined);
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

  /** Merge cached or newly measured gains into the lookup table. */
  const mergeGains = useCallback((found: Record<string, api.GainInfo>) => {
    for (const [path, info] of Object.entries(found)) {
      if (info && typeof info.gain_db === "number" && Number.isFinite(info.gain_db)) {
        gainsRef.current.set(path, { gain_db: info.gain_db });
      }
    }
  }, []);

  /**
   * Read saved gains for these songs from the local cache. This never starts
   * a measurement, so it is safe to call for songs that are not playing.
   */
  const requestCachedGains = useCallback(
    (items: api.NormalizeItem[]): Promise<void> => {
      if (!normalizeOnRef.current || items.length === 0) return Promise.resolve();
      const fresh: api.NormalizeItem[] = [];
      for (const item of items) {
        if (!item.path || gainsRef.current.has(item.path) || cacheCheckedRef.current.has(item.path)) continue;
        cacheCheckedRef.current.add(item.path);
        fresh.push(item);
      }
      if (fresh.length === 0) return Promise.resolve();
      return api
        .normalizeLookup(fresh, false)
        .then(mergeGains)
        .catch(() => {
          // Let a later lookup try these songs again.
          for (const item of fresh) cacheCheckedRef.current.delete(item.path);
        });
    },
    [mergeGains],
  );

  /**
   * Queue these songs for measurement. Call this only after a song starts to
   * play. The backend skips paths that are already waiting to be measured, so
   * a repeated play does not add the same song twice.
   */
  const requestMeasurement = useCallback(
    (items: api.NormalizeItem[]): Promise<void> => {
      if (!normalizeOnRef.current || items.length === 0) return Promise.resolve();
      const fresh = items.filter((item) => item.path && !gainsRef.current.has(item.path));
      if (fresh.length === 0) return Promise.resolve();
      return api
        .normalizeLookup(fresh, true)
        .then(mergeGains)
        .catch(() => undefined);
    },
    [mergeGains],
  );

  /** Push the current volume, mute, and normalization gain to the audio path. */
  const applyOutput = useCallback(() => {
    const vol = Math.min(1, Math.max(0, volumeRef.current));
    const muted = mutedRef.current;
    const gain = normGainRef.current;
    const plain = audioRef.current;
    if (plain) {
      // The plain element cannot go above 100%, so it only carries cuts.
      plain.volume = routedRef.current ? vol : Math.min(1, vol * Math.min(1, gain));
      plain.muted = routedRef.current ? true : muted;
    }
    const boost = boostRef.current;
    const node = gainNodeRef.current;
    if (boost && node) {
      boost.volume = 1;
      boost.muted = !routedRef.current;
      node.gain.value = routedRef.current ? (muted ? 0 : vol * gain) : 0;
    }
  }, []);

  /**
   * Move a just-started boosted song from the plain element to the Web Audio
   * path. This runs when a suspended AudioContext finishes resuming, so a
   * song that started a moment too early still gets its boost.
   */
  const upgradePlainBoost = useCallback(() => {
    const ctx = ctxRef.current;
    const plain = audioRef.current;
    const track = queueRef.current[indexRef.current];
    const loaded = loadedPathRef.current;
    // The queue may have moved on while a play lookup was pending: only touch
    // the song that is really loaded. A new load picks its own element.
    if (!ctx || ctx.state !== "running" || !plain || !track || !loaded) return;
    if (track.filepath !== loaded) return;
    if (activeRef.current !== plain || routedRef.current) return;
    if (boostBrokenRef.current || !boostRef.current || !normalizeOnRef.current) return;
    if (!plain.getAttribute("src")) return;
    const gainDb = gainsRef.current.get(loaded)?.gain_db ?? 0;
    if (gainDb <= 0.05) return;
    const pos = offsetRef.current + (Number.isFinite(plain.currentTime) ? plain.currentTime : 0);
    // Only near the start of the song: never change paths in the middle.
    if (pos > 1.0) return;
    loadTrackRef.current(pos);
  }, []);

  /** Browsers keep a new AudioContext suspended until a user gesture. */
  const wakeAudioContext = useCallback(() => {
    const ctx = ctxRef.current;
    if (ctx && ctx.state === "suspended") {
      ctx
        .resume()
        .then(upgradePlainBoost)
        .catch(() => undefined);
    }
  }, [upgradePlainBoost]);

  const canBoost = useCallback(
    () => !boostBrokenRef.current && boostRef.current !== null && ctxRef.current?.state === "running",
    [],
  );

  /** Load the track at the current index. `offset` starts that many seconds in (transcode seek). */
  const loadTrack = useCallback(
    (offset = 0) => {
      // A newer load cancels any pending gain lookup for an older queue.
      playIntentRef.current += 1;
      const plain = audioRef.current;
      const boost = boostRef.current;
      const track = queueRef.current[indexRef.current] ?? null;
      const seq = ++seqRef.current;
      wakeAudioContext();
      setError("");
      if (!plain || !track || !baseRef.current) {
        for (const el of [plain, boost]) {
          if (!el) continue;
          el.pause();
          el.removeAttribute("src");
          el.load();
        }
        activeRef.current = plain;
        loadedPathRef.current = null;
        normGainRef.current = 1;
        routedRef.current = false;
        applyOutput();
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

      // Pick this song's gain, then the element that can carry it. The plain
      // element can only cut (volume 0..1); Web Audio can also boost.
      const gainDb = normalizeOnRef.current ? (gainsRef.current.get(track.filepath)?.gain_db ?? 0) : 0;
      let linear = Number.isFinite(gainDb) ? dbToGain(gainDb) : 1;
      let el: HTMLAudioElement = plain;
      let routed = false;
      if (linear > 1.0005) {
        if (boost && canBoost()) {
          el = boost;
          routed = true;
        } else {
          // No Web Audio right now: play at the normal level this time.
          linear = 1;
        }
      }
      normGainRef.current = linear;
      routedRef.current = routed;
      activeRef.current = el;
      for (const other of [plain, boost]) {
        if (other && other !== el) {
          other.pause();
          other.removeAttribute("src");
          other.load();
        }
      }
      applyOutput();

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

      loadedPathRef.current = track.filepath;
      el.src = streamUrl(baseRef.current, track, useTranscode ? prefsRef.current : null, offset);
      el.load();
      if (wantPlayRef.current) {
        setPlaying(true);
        const started = el.play();
        if (started) {
          started
            .then(() => {
              // Measure only after playback really starts. A refused or
              // aborted play must not download the song.
              if (seq !== seqRef.current) return;
              void requestMeasurement([normalizeItemFor(track)]);
            })
            .catch((err: unknown) => {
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
    },
    [applyOutput, canBoost, requestMeasurement, wakeAudioContext],
  );
  loadTrackRef.current = loadTrack;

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
        const audio = activeRef.current;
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
            activeRef.current?.pause();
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
    const audio = activeRef.current;
    const track = queueRef.current[indexRef.current];
    if (!audio || !track || !audio.getAttribute("src") || audio.error == null) return;

    // If the Web Audio path fails (for example a CORS problem), play the same
    // spot on the plain element and skip boosts for the rest of the session.
    if (audio === boostRef.current && !boostBrokenRef.current) {
      boostBrokenRef.current = true;
      const pos = offsetRef.current + (Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
      loadTrack(pos);
      return;
    }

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
      const audio = activeRef.current;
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

  // Audio elements and the Web Audio gain stage, created once.
  useEffect(() => {
    const audio = new Audio();
    audio.preload = "auto";
    audio.volume = initial.volume;
    audio.muted = initial.muted;
    audioRef.current = audio;
    activeRef.current = audio;

    // Second element for songs that need a boost above 100%. Web Audio can add
    // gain; the plain element cannot. It plays only while its AudioContext runs.
    let boost: HTMLAudioElement | null = null;
    let ctx: AudioContext | null = null;
    try {
      const Ctor: typeof AudioContext | undefined =
        typeof AudioContext !== "undefined"
          ? AudioContext
          : (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor) {
        ctx = new Ctor();
        boost = new Audio();
        boost.preload = "auto";
        boost.crossOrigin = "anonymous";
        const source = ctx.createMediaElementSource(boost);
        const node = ctx.createGain();
        node.gain.value = 0;
        source.connect(node);
        node.connect(ctx.destination);
        ctxRef.current = ctx;
        gainNodeRef.current = node;
        boostRef.current = boost;
      }
    } catch {
      // No Web Audio: cuts still work, boosts are skipped.
      ctx = null;
      boost = null;
      ctxRef.current = null;
      gainNodeRef.current = null;
      boostRef.current = null;
    }

    // Browsers keep a new AudioContext suspended until a user gesture. Resume
    // it on the first click or key press; a click on Play then finds it running.
    const wake = () => wakeAudioContext();
    window.addEventListener("pointerdown", wake, true);
    window.addEventListener("keydown", wake, true);

    const isActive = (el: HTMLAudioElement) => activeRef.current === el;
    const onTime = (el: HTMLAudioElement) => () => {
      if (!isActive(el)) return;
      const pos = offsetRef.current + el.currentTime;
      if (Number.isFinite(pos)) setCurrentTime(pos);
    };
    const onDuration = (el: HTMLAudioElement) => () => {
      if (!isActive(el)) return;
      if (streamKindRef.current === "transcoded") {
        if (durationHintRef.current > 0) setDuration(durationHintRef.current);
      } else if (Number.isFinite(el.duration) && el.duration > 0) {
        setDuration(el.duration);
      } else if (durationHintRef.current > 0) {
        setDuration(durationHintRef.current);
      }
    };
    const onLoadedMetadata = (el: HTMLAudioElement) => () => {
      if (!isActive(el)) return;
      if (pendingSeekRef.current != null && streamKindRef.current === "direct") {
        const target = pendingSeekRef.current;
        pendingSeekRef.current = null;
        try {
          el.currentTime = target;
        } catch {
          // Keep playing from the start if the browser refuses the seek.
        }
      }
      onDuration(el)();
    };
    const onPlay = (el: HTMLAudioElement) => () => {
      if (!isActive(el)) return;
      setPlaying(true);
      setLoading(false);
    };
    const onPause = (el: HTMLAudioElement) => () => {
      if (!isActive(el)) return;
      if (el.paused) setPlaying(false);
    };
    const onWaiting = (el: HTMLAudioElement) => () => {
      if (isActive(el)) setLoading(true);
    };
    const onPlaying = (el: HTMLAudioElement) => () => {
      if (!isActive(el)) return;
      setLoading(false);
      setPlaying(true);
    };
    const onCanPlay = (el: HTMLAudioElement) => () => {
      if (isActive(el)) setLoading(false);
    };
    const onEnded = (el: HTMLAudioElement) => () => {
      if (isActive(el)) advance(true);
    };
    const onError = (el: HTMLAudioElement) => () => {
      if (isActive(el)) handleAudioError();
    };

    const elements = [audio, boost].filter((el): el is HTMLAudioElement => el !== null);
    const cleanups: (() => void)[] = [];
    for (const el of elements) {
      const pairs: [string, () => void][] = [
        ["timeupdate", onTime(el)],
        ["durationchange", onDuration(el)],
        ["loadedmetadata", onLoadedMetadata(el)],
        ["play", onPlay(el)],
        ["pause", onPause(el)],
        ["waiting", onWaiting(el)],
        ["playing", onPlaying(el)],
        ["canplay", onCanPlay(el)],
        ["ended", onEnded(el)],
        ["error", onError(el)],
      ];
      for (const [name, handler] of pairs) {
        el.addEventListener(name, handler);
        cleanups.push(() => el.removeEventListener(name, handler));
      }
    }

    return () => {
      window.removeEventListener("pointerdown", wake, true);
      window.removeEventListener("keydown", wake, true);
      for (const undo of cleanups) undo();
      seqRef.current += 1;
      wantPlayRef.current = false;
      for (const el of elements) {
        el.pause();
        el.removeAttribute("src");
        el.load();
      }
      if (ctx) ctx.close().catch(() => undefined);
      audioRef.current = null;
      boostRef.current = null;
      activeRef.current = null;
      loadedPathRef.current = null;
      ctxRef.current = null;
      gainNodeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [advance, handleAudioError, wakeAudioContext]);

  // The worker tells us when a song has its gain, so the next tracks can use it.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    api
      .onNormalizeReady((info) => {
        if (
          info &&
          typeof info.path === "string" &&
          typeof info.gain_db === "number" &&
          Number.isFinite(info.gain_db)
        ) {
          gainsRef.current.set(info.path, { gain_db: info.gain_db });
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
        const kept = drop > 0 ? combined.slice(drop) : combined;
        setQueueBoth(kept);
        const target = replaceQueue ? 0 : Math.max(0, before - drop);
        indexRef.current = target;
        setIndex(target);
        resetStreamChoice();
        // Read the cached gains first, so the new song starts at its matched
        // level. It is measured only after it starts to play.
        const items = queueNormalizeItems(kept);
        const intent = ++playIntentRef.current;
        void requestCachedGains(items).finally(() => {
          if (playIntentRef.current !== intent) return;
          loadTrack(0);
        });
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
    [session.vpaths, onSessionLost, loadTrack, requestCachedGains, resetStreamChoice, setQueueBoth],
  );
  djPickRef.current = djPick;

  // Find the local stream proxy once and read settings. Then load the saved
  // queue's current track (paused), after one quick cache lookup so a saved
  // gain applies from the first moment of playback.
  useEffect(() => {
    let alive = true;
    Promise.all([
      api.streamBase().catch(() => ""),
      api.getSettings().catch(() => null),
    ]).then(([base, settings]) => {
      if (!alive) return;
      baseRef.current = base;
      if (settings) {
        if (settings.transcode) {
          prefsRef.current = settings.transcode;
          setTranscodePrefs(settings.transcode);
        }
        const on = settings.normalize_playback !== false;
        normalizeOnRef.current = on;
        setNormalizeOnState(on);
      }
      setSettingsLoaded(true);
      const start = () => {
        if (indexRef.current >= 0 && queueRef.current[indexRef.current]) {
          loadTrack(0);
        } else if (djOnRef.current) {
          // Auto DJ was on and the queue is gone: pick a new song.
          wantPlayRef.current = true;
          void djPickRef.current(true);
        }
      };
      const items = queueNormalizeItems(queueRef.current);
      if (!normalizeOnRef.current || items.length === 0) {
        start();
        return;
      }
      const intent = ++playIntentRef.current;
      void requestCachedGains(items).finally(() => {
        if (!alive || playIntentRef.current !== intent) return;
        start();
      });
    });
    return () => {
      alive = false;
    };
  }, [loadTrack, requestCachedGains]);

  // Read saved gains for the queued songs so they start at their matched
  // level. This is a local cache lookup only; no song is downloaded until it
  // actually starts to play.
  useEffect(() => {
    if (!settingsLoaded || !normalizeOn || queue.length === 0) return;
    void requestCachedGains(queueNormalizeItems(queue));
  }, [settingsLoaded, normalizeOn, queue, requestCachedGains]);

  // Volume, mute, and the normalization gain reach the active audio path.
  useEffect(() => {
    volumeRef.current = volume;
    mutedRef.current = muted;
    applyOutput();
  }, [volume, muted, applyOutput]);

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
      // Read the cached gains (one quick local call) so the first song starts
      // at its matched level. A newer pick cancels this start.
      const items = queueNormalizeItems(list);
      const intent = ++playIntentRef.current;
      void requestCachedGains(items).finally(() => {
        if (playIntentRef.current !== intent) return;
        playAt(start);
      });
    },
    [playAt, requestCachedGains, setQueueBoth],
  );

  const togglePlay = useCallback(() => {
    const audio = activeRef.current;
    if (!audio) return;
    wakeAudioContext();
    const track = queueRef.current[indexRef.current];
    if (!track) {
      if (queueRef.current.length > 0) playAt(0);
      return;
    }
    if (!audio.paused) {
      wantPlayRef.current = false;
      audio.pause();
      setPlaying(false);
      return;
    }
    wantPlayRef.current = true;
    if (!audio.getAttribute("src")) {
      loadTrack(offsetRef.current);
      return;
    }
    const start = () => {
      if (!wantPlayRef.current || !audio.paused || activeRef.current !== audio) return;
      setPlaying(true);
      const started = audio.play();
      if (started) {
        started
          .then(() => {
            // Measure only after playback really starts.
            void requestMeasurement([normalizeItemFor(track)]);
          })
          .catch((err: unknown) => {
            if ((err as { name?: string } | null)?.name === "NotAllowedError") {
              wantPlayRef.current = false;
              setPlaying(false);
            }
          });
      }
    };
    // A boosted song loaded while the AudioContext was still suspended sits on
    // the plain element at position 0. This click wakes the context. Reload the
    // same paused song on the Web Audio path, so it starts with its gain
    // instead of playing unnormalized.
    const gainDb = normalizeOnRef.current ? (gainsRef.current.get(track.filepath)?.gain_db ?? 0) : 0;
    const ctx = ctxRef.current;
    const pendingBoost =
      gainDb > 0.05 &&
      audio === audioRef.current &&
      !routedRef.current &&
      !boostBrokenRef.current &&
      boostRef.current !== null &&
      ctx !== null;
    if (pendingBoost && ctx) {
      const atStart = audio.currentTime <= 0.25 && offsetRef.current <= 0.25;
      if (ctx.state === "running" && atStart) {
        loadTrack(0);
        return;
      }
      if (ctx.state === "suspended") {
        let began = false;
        const playNow = () => {
          if (began) return;
          began = true;
          start();
        };
        ctx
          .resume()
          .then(() => {
            if (began) return;
            if (
              ctx.state === "running" &&
              atStart &&
              activeRef.current === audio &&
              audio.paused &&
              wantPlayRef.current
            ) {
              began = true;
              loadTrack(0);
            } else {
              playNow();
            }
          })
          .catch(playNow);
        // No user gesture (media key, tray): resume stays pending. Play normally.
        window.setTimeout(playNow, 200);
        return;
      }
    }
    start();
  }, [loadTrack, playAt, requestMeasurement, wakeAudioContext]);

  const next = useCallback(() => {
    wantPlayRef.current = true;
    advance(false);
  }, [advance]);

  const prev = useCallback(() => {
    const audio = activeRef.current;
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
        const audio = activeRef.current;
        const pos = offsetRef.current + (audio && Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
        resetStreamChoice();
        loadTrack(pos);
      }
    },
    [loadTrack, resetStreamChoice],
  );

  /** Turn volume normalization on or off. On by default; saved in settings. */
  const setNormalize = useCallback(
    (on: boolean) => {
      if (normalizeOnRef.current === on) return;
      normalizeOnRef.current = on;
      setNormalizeOnState(on);
      api.setNormalize(on).catch(() => undefined);
      if (!on) {
        // Remove the gain at once from the song that is playing.
        normGainRef.current = 1;
        applyOutput();
        return;
      }
      const track = queueRef.current[indexRef.current];
      if (!track) return;
      // The song is playing now, so it may be measured in the background.
      if (playingRef.current) {
        void requestMeasurement([normalizeItemFor(track)]);
      }
      // Match the current song right away when a cut handles it. A song that
      // needs a boost gets it on the next play: the plain element cannot
      // boost, and switching audio paths mid-song would cause a jump.
      const entry = gainsRef.current.get(track.filepath);
      if (!entry) return;
      const linear = dbToGain(entry.gain_db);
      if (linear <= 1 || routedRef.current) {
        normGainRef.current = linear;
        applyOutput();
      }
    },
    [applyOutput, requestMeasurement],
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
    normalizeOn,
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
    setNormalize,
    startDj,
    stopDj,
    setDjVpaths,
  };

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}
