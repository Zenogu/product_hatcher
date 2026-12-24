// 分析、報告、證據圖片與匯出。
import { Readable } from "node:stream";
import type { Routes } from "../app.ts";
import { analysisFor, buildReport } from "../analysis/index.ts";
import { ApiError } from "../errors.ts";
import { exportJson, exportZip } from "../export/index.ts";
import { files } from "../storage/index.ts";

export const reportRoutes: Routes = async (api, { config, storage, model, secrets }) => {
  const analysis = analysisFor({ storage, model, secrets });
  analysis.events.on("failure", (runId, error) => { api.log.error({ runId, err: error }, "analysis failed"); });
  api.addHook("onClose", () => analysis.close()); // 比 app.ts 的關閉儲存先執行

  api.post<{ Params: { runId: string } }>("/runs/:runId/analysis", { schema: { response: { 202: { $ref: "analysis.schema.json" } } } },
    async (request, reply) => reply.status(202).send(await analysis.analyze(request.params.runId)));

  api.get<{ Params: { runId: string } }>("/runs/:runId/report", { schema: { response: { 200: { $ref: "run-export.schema.json" } } } },
    (request) => buildReport(storage, request.params.runId));

  api.get<{ Params: { runId: string; evidenceId: string } }>("/runs/:runId/evidence/:evidenceId", async ({ params }, reply) => {
    const image = await storage.readPng(files.evidenceImage(params.runId, params.evidenceId));
    if (!image) throw new ApiError("not_found");
    return reply.type("image/png").header("x-content-type-options", "nosniff").send(image);
  });

  api.get<{ Params: { runId: string } }>("/runs/:runId/export.zip", async ({ params }, reply) => {
    const { fileName, chunks } = await exportZip({ config, storage, secrets }, params.runId);
    return reply.type("application/zip").header("content-length", chunks.reduce((sum, chunk) => sum + chunk.length, 0))
      .header("content-disposition", `attachment; filename="${fileName}"`).header("cache-control", "no-store").send(Readable.from(chunks));
  });

  api.get<{ Params: { runId: string } }>("/runs/:runId/export.json", async ({ params }, reply) => {
    const { fileName, json } = await exportJson({ config, storage, secrets }, params.runId);
    return reply.type("application/json; charset=utf-8").header("content-disposition", `attachment; filename="${fileName}"`).header("cache-control", "no-store").send(json);
  });
};
