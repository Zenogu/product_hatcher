import { useRef, useState } from "react";
import { ApiFailure } from "./client.ts";

/** 送出一個動作並記住進行中與錯誤；失敗時留在原畫面。 */
export function useAction() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<ApiFailure | null>(null), running = useRef(false);
  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true); setError(null);
    try { await action(); } catch (caught) {
      if (!(caught instanceof ApiFailure)) throw caught;
      setError(caught);
    } finally { running.current = false; setBusy(false); }
  }
  return { busy, error, run, clear: () => setError(null) };
}
