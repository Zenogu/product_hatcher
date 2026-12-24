// 靜態修改的來源、計畫、副本、檢查、截圖與預覽。其他模組只能從這裡匯入。
import type { RouteOptions } from "../app.ts";
import { createRevisions, type RevisionOptions, type Revisions } from "./service.ts";
import { openPreviewPage, previewPorts } from "./wiring.ts";

export { createRevisions, type RevisionOptions, type Revisions } from "./service.ts";
export { PreviewPageError, type CaptureFailure, type OpenPreviewPage, type PreviewPage, type PreviewRequest } from "./wiring.ts";

const shared = new WeakMap<RouteOptions["storage"], Revisions>();

/** 同一個資料夾只有一個，T15 開始測試修改版時也要用這一個開啟預覽。 */
export function revisionsFor({ config, storage, secrets, model }: RouteOptions, onError?: RevisionOptions["onError"]): Revisions {
  let revisions = shared.get(storage);
  if (!revisions) shared.set(storage, revisions = createRevisions({ dataDir: config.dataDir, secretsDir: config.secretsDir, storage, secrets, model, openPage: openPreviewPage, ports: previewPorts, ...(onError && { onError }) }));
  return revisions;
}
