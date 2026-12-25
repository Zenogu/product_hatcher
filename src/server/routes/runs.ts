// 測試的建立、停止、查詢與進度事件。
import type { CreateRunRequest } from "../../shared/generated/api.schema.d.ts";
import type { RunEvent } from "../../shared/generated/run-event.schema.d.ts";
import type { Routes } from "../app.ts";
import { ApiError, safeError } from "../errors.ts";
import { frame, runsFor } from "../runs/index.ts";

const api = (name: string) => ({ $ref: `api.schema.json#/$defs/${name}` });
type Params = { runId: string };
/** 沒有新事件時也定期送出一行註解，連線才不會被當成閒置而中斷。 */
const HEARTBEAT_MS = 15_000;

function sequence(value: string): number {
  if (!/^\d{1,15}$/.test(value)) throw new ApiError("validation_failed", { details: [{ path: "/after", message: "必須是 0 以上的整數。" }] });
  return Number(value);
}

export const runRoutes: Routes = async (app, options) => {
  const runs = runsFor(options, (error, runId) => app.log.error({ runId, err: safeError(error instanceof Error ? error : new Error("unknown")) }, "run problem"));
  app.addHook("preClose", () => runs.close()); // 早於其他模組：測試停下之後才關閉預覽、分析與儲存

  app.get<{ Params: { projectId: string } }>("/projects/:projectId/runs", { schema: { response: { 200: api("runList") } } }, (request) => runs.listRuns(request.params.projectId));
  app.post<{ Body: CreateRunRequest }>("/runs", { schema: { body: api("createRunRequest"), response: { 201: api("runView") } } }, async (request, reply) =>
    reply.status(201).send(await runs.createRun(request.body)));
  app.get<{ Params: Params }>("/runs/:runId", { schema: { response: { 200: api("runView") } } }, (request) => runs.getRun(request.params.runId));
  app.post<{ Params: Params }>("/runs/:runId/stop", { schema: { response: { 202: api("runView") } } }, async (request, reply) => reply.status(202).send(await runs.stopRun(request.params.runId)));

  app.get<{ Params: Params; Querystring: { after?: string | string[] } }>("/runs/:runId/events", { exposeHeadRoute: false }, async (request, reply) => {
    const { raw } = reply, resume = request.headers["last-event-id"], after = sequence(String(resume || (request.query.after ?? "0")));
    let started = false, gone = false, waiting = "";
    const deliver = (event: RunEvent) => { if (started) raw.write(frame(event)); else waiting += frame(event); };
    const cancel = await runs.follow(request.params.runId, after, deliver, () => { gone = true; raw.end(); });
    if (gone || raw.destroyed) { cancel(); return reply.hijack(); }
    reply.hijack();
    raw.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", connection: "keep-alive" });
    raw.write(`:\n\n${waiting}`);
    started = true;
    const timer = setInterval(() => raw.write(":\n\n"), HEARTBEAT_MS);
    raw.on("close", () => { clearInterval(timer); cancel(); });
  });
};
