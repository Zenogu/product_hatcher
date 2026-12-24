// 專案與網址檢查。
import type { CreateProjectRequest, ProjectList, RenameProjectRequest, UpdateProjectRequest } from "../../shared/generated/api.schema.d.ts";
import type { Routes } from "../app.ts";
import { safeError } from "../errors.ts";
import { prepFor } from "../prep/index.ts";

const api = (name: string) => ({ $ref: `api.schema.json#/$defs/${name}` });
const project = { $ref: "project.schema.json" };
type Params = { projectId: string };

export const projectRoutes: Routes = async (app, options) => {
  const prep = prepFor(options);
  app.addHook("onClose", () => prep.close());

  app.get("/projects", { schema: { response: { 200: api("projectList") } } }, async (request): Promise<ProjectList> => {
    const { items, unreadable } = await prep.listProjects();
    for (const { projectId, error } of unreadable) request.log.error({ projectId, err: safeError(error as Error) }, "project unreadable");
    return { items };
  });

  app.post<{ Body: CreateProjectRequest }>("/projects", { schema: { body: api("createProjectRequest"), response: { 201: project } } }, async (request, reply) =>
    reply.status(201).send(await prep.createProject(request.body)));

  app.get<{ Params: Params }>("/projects/:projectId", { schema: { response: { 200: project } } }, (request) => prep.getProject(request.params.projectId));

  app.patch<{ Params: Params; Body: UpdateProjectRequest }>("/projects/:projectId", { schema: { body: api("updateProjectRequest"), response: { 200: project } } }, (request) =>
    prep.updateProject(request.params.projectId, request.body));

  app.put<{ Params: Params; Body: RenameProjectRequest }>("/projects/:projectId/name", { schema: { body: api("renameProjectRequest"), response: { 200: project } } }, (request) =>
    prep.renameProject(request.params.projectId, request.body.name));

  // 網站打不開也回 200：檢查本身成功，結果在 accessCheck.status。
  app.post<{ Params: Params }>("/projects/:projectId/access-check", { schema: { response: { 200: project } } }, (request) => prep.checkAccess(request.params.projectId));

  app.get<{ Params: Params }>("/projects/:projectId/access-check/screenshot", async (request, reply) =>
    reply.type("image/png").header("cache-control", "no-store").send(await prep.accessScreenshot(request.params.projectId)));
};
