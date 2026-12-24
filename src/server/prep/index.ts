// 網址檢查、人設、測試任務與確認。其他模組只能從這裡匯入。
import type { RouteOptions } from "../app.ts";
import type { Storage } from "../storage/index.ts";
import { openPage } from "./open-page.ts";
import { createPrep, type Prep } from "./service.ts";

export { createPrep, type Prep, type PrepOptions } from "./service.ts";
export type { AccessCheck, OpenedPage, OpenPage } from "./open-page.ts";

const shared = new WeakMap<Storage, Prep>();

/** 三個路由檔共用同一個，才能依序寫入並沿用進行中的工作。 */
export function prepFor({ config, storage, secrets, model }: RouteOptions): Prep {
  let prep = shared.get(storage);
  if (!prep) shared.set(storage, prep = createPrep({ port: config.port, storage, secrets, model, openPage }));
  return prep;
}
