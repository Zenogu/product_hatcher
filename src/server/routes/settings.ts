// 設定與測試帳號。金鑰的儲存、移除與測試帳號由 T05 加入。
import type { Settings } from "../../shared/generated/api.schema.d.ts";
import type { Routes } from "../app.ts";
import { isBrowserReady } from "../browser/index.ts";
import { hasEnvironmentApiKey } from "../secrets/index.ts";

export const settingsRoutes: Routes = async (app, { config }) => {
  app.get("/settings", { schema: { response: { 200: { $ref: "api.schema.json#/$defs/settings" } } } }, async (): Promise<Settings> => {
    const fromEnvironment = hasEnvironmentApiKey();
    return {
      apiKeyConfigured: fromEnvironment,
      apiKeySource: fromEnvironment ? "environment" : null,
      modelId: config.modelId,
      modelVerification: "candidate",
      browserReady: isBrowserReady(),
    };
  });
};
