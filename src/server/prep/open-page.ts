// 準備階段唯一使用瀏覽器的地方。型別與 T07 的 openAndObserve 相同，由 createPrep 的參數傳入。
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import type { Project } from "../../shared/generated/project.schema.d.ts";

export type AccessCheck = NonNullable<Project["accessCheck"]>;
/** 沒有拿到網頁時，observation 與 screenshot 都是 null。 */
export type OpenedPage = { access: Omit<AccessCheck, "screenshotPath">; observation: ModelObservation | null; screenshot: Buffer | null };
export type OpenPage = (url: string, options: { signal?: AbortSignal; blockedPorts?: readonly number[] }) => Promise<OpenedPage>;

export { openAndObserve as openPage } from "../browser/index.ts";
