// 準備階段唯一使用瀏覽器的地方。型別與 T07 的 openAndObserve 相同，由 createPrep 的參數傳入。
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import type { Project } from "../../shared/generated/project.schema.d.ts";

export type AccessCheck = NonNullable<Project["accessCheck"]>;
/** 沒有拿到網頁時，observation 與 screenshot 都是 null。 */
export type OpenedPage = { access: Omit<AccessCheck, "screenshotPath">; observation: ModelObservation | null; screenshot: Buffer | null };
export type OpenPage = (url: string, options: { signal?: AbortSignal; blockedPorts?: readonly number[] }) => Promise<OpenedPage>;

// 待接線：T07a 合併後，刪除下面這個函式，改成
//   export { openAndObserve as openPage } from "../browser/index.ts";
// 在那之前照實失敗（internal_error），不假裝檢查過網站。
export const openPage: OpenPage = async () => { throw new Error("測試瀏覽器尚未接上（等待 T07a）"); };
