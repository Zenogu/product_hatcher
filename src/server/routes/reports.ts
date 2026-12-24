// 分析、報告與證據圖片。兩個匯出端點由 T18 加入，在那之前回 not_found。
import type { Routes } from "../app.ts";
import { analysisFor, buildReport } from "../analysis/index.ts";
import { ApiError } from "../errors.ts";
import { files } from "../storage/index.ts";

export const reportRoutes: Routes = async (api, { storage, model, secrets }) => {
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
};
