// 進度事件（SSE）。規則依 docs/architecture/api-and-events.md：
// 先 GET 目前狀態，再從 lastEventSeq 之後接收；重複的忽略，跳號就重新 GET。
import type { RunView } from "../../shared/generated/api.schema.d.ts";
import type { ActionEvent, RunEvent } from "../../shared/generated/run-event.schema.d.ts";
import { API, ApiFailure, getRun, isCancelled } from "./client.ts";

export type RunFeed = {
  /** 還沒讀到為 null；斷線時保留最後收到的狀態。 */
  view: RunView | null;
  /** 連線後收到的操作，新的在後，最多 50 筆。之前的操作不在 GET /runs 內。 */
  recentActions: readonly ActionEvent[];
  /** closed 表示不會再重試，例如找不到這一輪；原因在 error。 */
  connection: "connecting" | "live" | "reconnecting" | "closed";
  error: ApiFailure | null;
};
export const EMPTY_FEED: RunFeed = { view: null, recentActions: [], connection: "connecting", error: null };

const TYPES: readonly RunEvent["type"][] = ["run.status_changed", "attempt.status_changed", "action.recorded", "progress.updated", "analysis.status_changed"];
const RETRY_MS = [1000, 2000, 5000];

/** 把一筆事件套用到目前狀態；不檢查序號。 */
export function applyEvent(view: RunView, event: RunEvent): RunView {
  const next = { ...view, lastEventSeq: event.eventSeq };
  switch (event.type) {
    case "run.status_changed": {
      const { status, stopReason, error } = event.data;
      return { ...next, run: { ...view.run, status, stopReason, error } as RunView["run"] };
    }
    case "attempt.status_changed": {
      const { attempt } = event.data;
      return { ...next, attempts: view.attempts.map((old) => (old.attemptId === attempt.attemptId ? attempt : old)) as RunView["attempts"] };
    }
    case "progress.updated": return { ...next, progress: event.data };
    case "analysis.status_changed": return { ...next, run: { ...view.run, analysisStatus: event.data.status } };
    default: return next; // action.recorded 不在 RunView 內，由 recentActions 保存
  }
}

/** 開始接收一輪測試的進度，回傳停止函式。離開頁面時一定要呼叫。 */
export function followRun(runId: string, onChange: (feed: RunFeed) => void): () => void {
  let feed = EMPTY_FEED, stopped = false, failures = 0;
  let source: EventSource | undefined, timer: ReturnType<typeof setTimeout> | undefined, reading: AbortController | undefined;

  const update = (change: Partial<RunFeed>) => { feed = { ...feed, ...change }; onChange(feed); };
  const disconnect = () => { source?.close(); clearTimeout(timer); reading?.abort(); };

  function retry(error: ApiFailure | null) {
    disconnect();
    update({ connection: "reconnecting", error });
    timer = setTimeout(sync, RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
  }

  async function sync() {
    disconnect();
    const { signal } = (reading = new AbortController());
    try {
      const view = await getRun(runId, signal);
      if (signal.aborted) return;
      update({ view, error: null });
      connect(view.lastEventSeq);
    } catch (error) {
      if (stopped || signal.aborted || isCancelled(error)) return;
      if (!(error instanceof ApiFailure)) throw error;
      if (error.retryable) retry(error);
      else update({ connection: "closed", error });
    }
  }

  function connect(after: number) {
    const current = (source = new EventSource(`${API}/runs/${runId}/events?after=${after}`));
    current.onopen = () => update({ connection: "live" });
    // 一般斷線由瀏覽器自動重連，並帶上最後收到的序號；瀏覽器放棄時才由這裡重新讀取。
    current.onerror = () => (current.readyState === EventSource.CLOSED ? retry(null) : update({ connection: "reconnecting" }));
    for (const type of TYPES) current.addEventListener(type, receive);
  }

  function receive(message: MessageEvent<string>) {
    let event: RunEvent;
    try { event = JSON.parse(message.data) as RunEvent; } catch { return retry(null); }
    const { view } = feed;
    if (!view || event.eventSeq <= view.lastEventSeq) return;
    if (event.eventSeq !== view.lastEventSeq + 1) return failures ? retry(null) : (failures++, void sync());
    failures = 0;
    const recentActions = event.type === "action.recorded" ? [...feed.recentActions, event.data.action].slice(-50) : feed.recentActions;
    update({ view: applyEvent(view, event), recentActions });
  }

  void sync();
  return () => { stopped = true; disconnect(); };
}
