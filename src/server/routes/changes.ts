// 來源、修改計畫、修改版與預覽。只有使用者送出的 POST 會開始計畫或修改。
import type { ConfirmRequest, CreatePlanRequest, RegisterSourceRequest, SavePlanRequest } from "../../shared/generated/api.schema.d.ts";
import type { Routes } from "../app.ts";
import { safeError } from "../errors.ts";
import { revisionsFor } from "../revision/index.ts";

const api = (name: string) => ({ $ref: `api.schema.json#/$defs/${name}` });
const change = (name: string) => ({ $ref: `change.schema.json#/$defs/${name}` });
type Run = { runId: string };
type Plan = { planId: string };
type Revision = { revisionId: string };

export const changeRoutes: Routes = async (app, options) => {
  const revisions = revisionsFor(options, (error, id) => app.log.error({ id, err: safeError(error as Error) }, "change failed"));
  app.addHook("onClose", () => revisions.close());
  const recovered = await revisions.recover();
  if (recovered.length) app.log.info({ revisionIds: recovered }, "interrupted revisions recovered");

  app.post<{ Params: Run; Body: RegisterSourceRequest }>("/runs/:runId/sources", { schema: { body: api("registerSourceRequest"), response: { 201: change("source") } } }, async (request, reply) =>
    reply.status(201).send(await revisions.registerSource(request.params.runId, request.body)));
  app.get<{ Params: { sourceId: string } }>("/sources/:sourceId", { schema: { response: { 200: change("source") } } }, (request) => revisions.getSource(request.params.sourceId));

  app.get<{ Params: { projectId: string }; Querystring: { runId?: string | string[] } }>("/projects/:projectId/changes", { schema: { response: { 200: api("changeHistory") } } }, (request) =>
    revisions.listChanges(request.params.projectId, request.query.runId === undefined ? null : String(request.query.runId)));

  // 同步等待，可能要數分鐘；先存檔才回應，離開頁面後可由 listChanges 找回。
  app.post<{ Params: Run; Body: CreatePlanRequest }>("/runs/:runId/change-plans", { schema: { body: api("createPlanRequest"), response: { 201: api("planView") } } }, async (request, reply) =>
    reply.status(201).send(await revisions.createPlan(request.params.runId, request.body)));
  app.get<{ Params: Plan }>("/change-plans/:planId", { schema: { response: { 200: api("planView") } } }, (request) => revisions.getPlan(request.params.planId));
  app.put<{ Params: Plan; Body: SavePlanRequest }>("/change-plans/:planId", { schema: { body: api("savePlanRequest"), response: { 200: api("planView") } } }, (request) =>
    revisions.savePlan(request.params.planId, request.body));
  app.post<{ Params: Plan; Body: ConfirmRequest }>("/change-plans/:planId/confirm", { schema: { body: api("confirmRequest"), response: { 200: api("planView") } } }, (request) =>
    revisions.confirmPlan(request.params.planId, request.body));

  // 立即回 202，之後用 getRevision 查詢。
  app.post<{ Params: Plan }>("/change-plans/:planId/revisions", { schema: { response: { 202: change("revision") } } }, async (request, reply) =>
    reply.status(202).send(await revisions.createRevision(request.params.planId)));
  app.get<{ Params: Revision }>("/revisions/:revisionId", { schema: { response: { 200: change("revision") } } }, (request) => revisions.getRevision(request.params.revisionId));
  app.get<{ Params: Revision & { comparisonId: string; side: string } }>("/revisions/:revisionId/captures/:comparisonId/:side", async ({ params }, reply) =>
    reply.type("image/png").header("cache-control", "no-store").send(await revisions.revisionCapture(params.revisionId, params.comparisonId, params.side)));
  app.get<{ Params: Revision }>("/revisions/:revisionId/test-check", { schema: { response: { 200: api("revisionTestCheck") } } }, (request) => revisions.checkRevisionTest(request.params.revisionId));
  app.post<{ Params: Revision }>("/revisions/:revisionId/preview", { schema: { response: { 200: api("previewView") } } }, (request) => revisions.openPreview(request.params.revisionId));
  app.get<{ Params: Revision }>("/revisions/:revisionId/export.zip", async (request, reply) => {
    const { fileName, data } = await revisions.exportZip(request.params.revisionId);
    return reply.type("application/zip").header("content-disposition", `attachment; filename="${fileName}"`).header("cache-control", "no-store").send(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  });
};
