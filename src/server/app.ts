import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { LogController, type FastifyInstance, type FastifyPluginAsync } from "fastify";
import { validator } from "../shared/contracts.ts";
import { HOST, type Config } from "./config.ts";
import { createModel, type Model } from "./model/index.ts";
import { createSecrets, type Secrets } from "./secrets/index.ts";
import { openStorage, recoverRuns, type Storage } from "./storage/index.ts";
import { ApiError, safeError, sendError } from "./errors.ts";
import { changeRoutes } from "./routes/changes.ts";
import { personaSetRoutes } from "./routes/persona-set.ts";
import { projectRoutes } from "./routes/projects.ts";
import { reportRoutes } from "./routes/reports.ts";
import { runRoutes } from "./routes/runs.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { taskSpecRoutes } from "./routes/task-spec.ts";

const API = "/api/v1";
const WEB_ROOT = fileURLToPath(new URL("../../dist/web/", import.meta.url));

/** 每個路由檔都收到同一組服務。 */
export type RouteOptions = { config: Config; storage: Storage; secrets: Secrets; model: Model };
export type Routes = FastifyPluginAsync<RouteOptions>;

type AppOptions = { config: Config; logStream?: { write(line: string): void }; webRoot?: string };

/** 鎖定資料夾、復原上次中斷的測試，再建立服務；app.close() 會寫完資料並放開鎖。 */
export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const storage = await openStorage(options.config.dataDir);
  try { return await createApp(options, storage); } catch (error) { await storage.close(); throw error; }
}

async function createApp({ config, logStream, webRoot = WEB_ROOT }: AppOptions, storage: Storage): Promise<FastifyInstance> {
  const app = Fastify({
    // 日誌不記網址、標頭、內容或錯誤訊息，這些都可能含使用者資料。
    logger: logStream ? { level: "info", stream: logStream, serializers: { err: safeError } } : false,
    logController: new LogController({ disableRequestLogging: true, requestIdLogLabel: "requestId" }),
    genReqId: () => `req_${randomUUID()}`,
    forceCloseConnections: true, // 進度連線會一直開著，關閉產品時不等它
  });

  app.addHook("onClose", () => storage.close());
  const recovery = await recoverRuns(storage);
  if (recovery.recovered.length) app.log.info({ runIds: recovery.recovered }, "interrupted runs recovered");
  for (const { runId, error } of recovery.failed) app.log.error({ runId, err: error }, "run recovery failed");
  const secrets = createSecrets(config.secretsDir);
  const model = createModel({ modelId: config.modelId, baseURL: config.modelBaseUrl, secrets });

  // 路由的 schema 直接寫契約參照，例如 { body: { $ref: "api.schema.json#/$defs/setApiKeyRequest" } }；
  // 請求與回應都用同一份契約驗證，回應不符就視為內部錯誤，不送出。
  app.setValidatorCompiler<{ $ref: string }>(({ schema }) => validator(schema.$ref));
  app.setSerializerCompiler<{ $ref: string }>(({ schema }) => {
    const validate = validator(schema.$ref);
    return (data) => {
      if (!validate(data)) throw new Error("回應不符合契約");
      return JSON.stringify(data);
    };
  });

  app.setErrorHandler(sendError);

  // 擋下其他網站借使用者的瀏覽器操作本工具（DNS rebinding、CSRF）。首頁與靜態檔也檢查 Host。
  const hosts = [`${HOST}:${config.port}`, `localhost:${config.port}`];
  app.addHook("onRequest", async (request) => {
    const { host, origin } = request.headers;
    if (!host || !hosts.includes(host)) throw new ApiError("request_not_allowed");
    if (request.method === "GET" || request.method === "HEAD") return;
    if (origin !== `http://${host}` || request.headers["x-uxt-request"] !== "1") throw new ApiError("request_not_allowed");
  });

  app.addHook("onResponse", async (request, reply) => {
    request.log.info({ method: request.method, route: request.routeOptions.url ?? null, statusCode: reply.statusCode }, "request");
  });

  await app.register(async (api) => {
    for (const routes of [settingsRoutes, projectRoutes, personaSetRoutes, taskSpecRoutes, runRoutes, reportRoutes, changeRoutes])
      await api.register(routes, { config, storage, secrets, model });
  }, { prefix: API });

  const hasWeb = existsSync(join(webRoot, "index.html"));
  if (hasWeb) await app.register(fastifyStatic, { root: webRoot });
  app.setNotFoundHandler((request, reply) => {
    // 重新整理前端頁面時一律回首頁；API 與檔案不存在則照實回錯誤。
    const path = request.url.split("?")[0] ?? "";
    if (hasWeb && request.method === "GET" && !path.startsWith("/api/") && !path.includes(".")) return reply.sendFile("index.html");
    throw new ApiError("not_found");
  });
  return app;
}
