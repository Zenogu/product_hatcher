import { useEffect, useState } from "react";
import { EMPTY_FEED, followRun, type RunFeed } from "./run-events.ts";

/** 在畫面上跟著一輪測試的進度；離開頁面自動關閉連線。 */
export function useRun(runId: string): RunFeed {
  const [state, setState] = useState({ runId, feed: EMPTY_FEED });
  useEffect(() => followRun(runId, (feed) => setState({ runId, feed })), [runId]);
  return state.runId === runId ? state.feed : EMPTY_FEED;
}
