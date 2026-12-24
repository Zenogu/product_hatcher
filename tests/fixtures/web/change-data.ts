// 靜態修改的契約測試資料：以契約範例為底，每一筆都通過格式驗證。
import { readFileSync } from "node:fs";
import type { ChangeHistory, PlanView, RevisionTestCheck } from "../../../src/shared/generated/api.schema.d.ts";
import type { ChangePlan, Revision, StaticSource } from "../../../src/shared/generated/change.schema.d.ts";
import { checked } from "./contract.ts";

const example = (path: string) => JSON.parse(readFileSync(new URL(`../../../contracts/examples/valid/${path}`, import.meta.url), "utf8"));
const CHANGE = "change.schema.json#/$defs/", API = "api.schema.json#/$defs/";

export const source = (change: Partial<StaticSource> = {}) => checked<StaticSource>(`${CHANGE}source`, { ...example("change/source.json"), ...change });
export function plan(change: Partial<ChangePlan> = {}, sha = "b"): PlanView {
  const status = change.status ?? "draft", contentSha256 = sha.repeat(64);
  return checked(`${API}planView`, { changePlan: { ...example("change/change-plan.json"), status, confirmation: status === "draft" ? null : { confirmedAt: "2026-12-24T04:01:40Z", contentSha256 }, ...change }, contentSha256 });
}
export const ITEMS = plan().changePlan.items;
export const againPlan = (change: Partial<ChangePlan> = {}) => plan({ ...example("change/again/change-plan.json"), status: "draft", confirmation: null, ...change }, "c");
export const revision = (change: Partial<Revision> = {}) => checked<Revision>(`${CHANGE}revision`, { ...example("change/revision.json"), ...change });
export const againRevision = (change: Partial<Revision> = {}) => checked<Revision>(`${CHANGE}revision`, { ...example("change/again/revision.json"), ...change });
/** 還在進行的修改版：檔案、檢查與截圖都還沒有。 */
export const working = (status: "applying" | "checking" | "capturing") => revision({ status, finishedAt: null, originalManifestSha256After: null, baseManifestSha256After: null, copyManifestSha256: null, files: [], checks: [], pageComparisons: [] });
export const failed = (code: NonNullable<Revision["error"]>["code"], message: string, change: Partial<Revision> = {}) => revision({ status: "failed", error: { code, message }, pageComparisons: [], ...change });
export const history = (items: ChangeHistory["items"] = example("api/change-history.response.json").items) => checked<ChangeHistory>(`${API}changeHistory`, { items });
export const testCheck = (change: Partial<RevisionTestCheck> = {}) => checked<RevisionTestCheck>(`${API}revisionTestCheck`, { ...example("api/revision-test.response.json"), ...change });
export const runView = () => example("api/run-view.response.json");
