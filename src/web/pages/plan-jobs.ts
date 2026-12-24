// 讀取來源並產生計畫要等數分鐘。放在頁面之外，換頁再回來仍看得到進行中或失敗的狀態；失敗時帶回填過的內容。
// 重新整理瀏覽器後這裡會清空；後端會做完並存檔，完成後列在「先前的計畫與修改版」。
import { useSyncExternalStore } from "react";
import type { CreatePlanRequest } from "../../shared/generated/api.schema.d.ts";
import type { StaticSource } from "../../shared/generated/change.schema.d.ts";
import { ApiFailure } from "../api/client.ts";
import { createPlan, registerSource } from "./change-api.ts";

export type Relation = StaticSource["correspondence"]["relation"];
export type SourceInput = { kind: "source"; path: string; entryHtml: string | null; relation: Relation; note: string };
export type AgainInput = { kind: "again"; base: CreatePlanRequest["base"]; adjustment: string | null };
type Input = SourceInput | AgainInput;
type State = { state: "running" } | { state: "done"; planId: string } | { state: "unsupported"; reasons: StaticSource["support"]["reasons"] } | { state: "failed"; error: ApiFailure };
export type PlanJob = State & { input: Input };

const jobs = new Map<string, PlanJob>(), listeners = new Set<() => void>();
function put(runId: string, job: PlanJob | null) {
  if (job) jobs.set(runId, job); else jobs.delete(runId);
  for (const notify of listeners) notify();
}
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; };
export const usePlanJob = (runId: string): PlanJob | null => useSyncExternalStore(subscribe, () => jobs.get(runId) ?? null);
export const clearPlanJob = (runId: string) => { if (jobs.get(runId)?.state !== "running") put(runId, null); };

async function work(runId: string, input: Input): Promise<State> {
  let base: CreatePlanRequest["base"], adjustment: string | null = null;
  if (input.kind === "again") ({ base, adjustment } = input);
  else {
    const { path, entryHtml, relation, note } = input, source = await registerSource(runId, { path, entryHtml, correspondence: { relation, note } });
    if (source.support.status === "unsupported") return { state: "unsupported", reasons: source.support.reasons };
    base = { kind: "source", sourceId: source.sourceId };
  }
  return { state: "done", planId: (await createPlan(runId, { base, adjustment })).changePlan.planId };
}

/** 只由確認卡上的按鈕呼叫；同一輪一次只有一份在產生。 */
export function startPlan(runId: string, input: Input) {
  if (jobs.get(runId)?.state === "running") return;
  put(runId, { state: "running", input });
  void work(runId, input).then((state) => put(runId, { ...state, input }), (error: unknown) => {
    if (error instanceof ApiFailure) return put(runId, { state: "failed", error, input });
    put(runId, null);
    throw error;
  });
}
