import { useCallback, useEffect, useState } from "react";
import { ApiFailure, isCancelled } from "./client.ts";

type State<T> = { key: string; data: T | null; error: ApiFailure | null; loading: boolean };

/**
 * 讀取一筆資料。key 改變就重新讀取並取消上一次；離開頁面也會取消。
 * 重新讀取失敗時 data 保留最後內容，畫面可同時顯示內容與錯誤。
 */
export function useApi<T>(key: string, load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<State<T>>({ key, data: null, error: null, loading: true });
  const [round, setRound] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState((old) => ({ key, data: old.key === key ? old.data : null, error: null, loading: true }));
    load(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ key, data, error: null, loading: false }); },
      (error: unknown) => {
        if (controller.signal.aborted || isCancelled(error)) return;
        if (!(error instanceof ApiFailure)) throw error;
        setState((old) => ({ ...old, error, loading: false }));
      },
    );
    return () => controller.abort();
    // load 每次 render 都是新函式，以 key 判斷是否同一筆資料。
  }, [key, round]);

  const reload = useCallback(() => setRound((n) => n + 1), []);
  const setData = useCallback((data: T) => setState({ key, data, error: null, loading: false }), [key]);
  // key 剛改變的那一次 render，不可顯示前一筆資料。
  const current = state.key === key ? state : { key, data: null, error: null, loading: true };
  return { data: current.data, error: current.error, loading: current.loading, reload, setData };
}
