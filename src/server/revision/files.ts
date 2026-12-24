// 來源、計畫與修改版的檔案位置（ADR-0003）。格式與 storage/ 的 files 相同，日後可直接搬過去。
import { join } from "node:path";
import { validator } from "../../shared/contracts.ts";
import type { ChangePlan, Revision, StaticSource } from "../../shared/generated/change.schema.d.ts";
import { ApiError } from "../errors.ts";
import type { JsonFile, PngFile } from "../storage/index.ts";

type Kind = "sourceId" | "planId" | "revisionId" | "comparisonId";
export const isId = (kind: Kind, id: string): boolean => validator(`common.schema.json#/$defs/${kind}`)(id);
/** 識別碼會成為路徑，格式不符一律當作找不到。 */
function checked(kind: Kind, id: string): string {
  if (!isId(kind, id)) throw new ApiError("not_found");
  return id;
}
const json = <T>(path: string, name: string, match: Record<string, unknown>): JsonFile<T> => ({ type: "json", path, schema: `change.schema.json#/$defs/${name}`, match, items: false });

export const changeFiles = {
  source: (sourceId: string) => json<StaticSource>(`sources/${checked("sourceId", sourceId)}.json`, "source", { sourceId }),
  plan: (planId: string, version: number) => json<ChangePlan>(`plans/${checked("planId", planId)}/v${version}.json`, "changePlan", { planId, version }),
  revision: (revisionId: string) => json<Revision>(`revisions/${checked("revisionId", revisionId)}/revision.json`, "revision", { revisionId }),
  capture: (revisionId: string, comparisonId: string, side: "before" | "after"): PngFile =>
    ({ type: "png", path: `revisions/${checked("revisionId", revisionId)}/captures/${checked("comparisonId", comparisonId)}-${side}.png` }),
};
/** 絕對路徑只存在這個本機檔案，不進契約內容、日誌與匯出。 */
export const localPath = (dataDir: string, sourceId: string): string => join(dataDir, "sources", `${checked("sourceId", sourceId)}.local.json`);
export const revisionDir = (dataDir: string, revisionId: string): string => join(dataDir, "revisions", checked("revisionId", revisionId));
export const copyDir = (dataDir: string, revisionId: string): string => join(revisionDir(dataDir, revisionId), "copy");
