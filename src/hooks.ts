import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, isSessionError } from "./api";

export interface LoadState<T> {
  data: T | null;
  loading: boolean;
  error: string;
  reload: () => void;
}

/**
 * Run one library call when the screen opens or when `key` changes.
 * A stale answer from an earlier request is ignored.
 */
export function useLoad<T>(
  key: string,
  loader: () => Promise<T>,
  onSessionLost: () => void,
): LoadState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const sessionLostRef = useRef(onSessionLost);
  sessionLostRef.current = onSessionLost;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    loaderRef
      .current()
      .then((result) => {
        if (!alive) return;
        setData(result);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setLoading(false);
        if (isSessionError(err)) {
          sessionLostRef.current();
          return;
        }
        setError(errorText(err));
      });
    return () => {
      alive = false;
    };
  }, [key, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, loading, error, reload };
}
