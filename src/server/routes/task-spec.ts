// 測試任務說明書的產生、讀取、儲存與確認。
import type { ConfirmRequest, RegenerateRequest, SaveTasksRequest } from "../../shared/generated/api.schema.d.ts";
import type { Routes } from "../app.ts";
import { prepFor } from "../prep/index.ts";

const api = (name: string) => ({ $ref: `api.schema.json#/$defs/${name}` });
const view = api("taskSpecView"), PATH = "/projects/:projectId/task-spec";
type Params = { projectId: string };

export const taskSpecRoutes: Routes = async (app, options) => {
  const prep = prepFor(options);

  // 同步等待，可能要數分鐘。使用者離開頁面也會做完並存檔，回來用 GET 取得。
  app.post<{ Params: Params; Body: RegenerateRequest }>(`${PATH}/generate`, { schema: { body: api("regenerateRequest"), response: { 201: view } } }, async (request, reply) =>
    reply.status(201).send(await prep.generateTasks(request.params.projectId, request.body.baseVersion)));

  app.get<{ Params: Params }>(PATH, { schema: { response: { 200: view } } }, (request) => prep.getTaskSpec(request.params.projectId));

  app.put<{ Params: Params; Body: SaveTasksRequest }>(PATH, { schema: { body: api("saveTasksRequest"), response: { 200: view } } }, (request) =>
    prep.saveTasks(request.params.projectId, request.body));

  app.post<{ Params: Params; Body: ConfirmRequest }>(`${PATH}/confirm`, { schema: { body: api("confirmRequest"), response: { 200: view } } }, (request) =>
    prep.confirmTasks(request.params.projectId, request.body));
};
