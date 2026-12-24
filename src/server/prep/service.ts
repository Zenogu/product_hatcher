// 專案、網址檢查、人設與任務說明書的版本規則（docs/architecture/runtime-rules.md「版本與確認」）。
import { randomUUID } from "node:crypto";
import { personaSetContentHash, taskSpecContentHash } from "../../shared/derive.ts";
import type { ConfirmRequest, CreateProjectRequest, PersonaSetView, SavePersonasRequest, SaveTasksRequest, TaskSpecView, UpdateProjectRequest } from "../../shared/generated/api.schema.d.ts";
import type { PersonaDraft, TaskDraft } from "../../shared/generated/model-outputs.schema.d.ts";
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import type { PersonaSet } from "../../shared/generated/persona-set.schema.d.ts";
import type { Project } from "../../shared/generated/project.schema.d.ts";
import type { TaskSpecification } from "../../shared/generated/task-specification.schema.d.ts";
import { ApiError } from "../errors.ts";
import type { Model } from "../model/index.ts";
import type { Secrets } from "../secrets/index.ts";
import { files, type JsonFile, type Storage } from "../storage/index.ts";
import { acceptPersonas, acceptTasks, askForDraft, buildRequest, personasForTasks, visibleLabels } from "./generate.ts";
import type { AccessCheck, OpenedPage, OpenPage } from "./open-page.ts";
import { diversityCheck, isOwnAddress, programReviewItems, samePersonas, taskProblems, type Problem, type ReviewItem } from "./rules.ts";

export type PrepOptions = {
  port: number;
  storage: Storage;
  secrets: Pick<Secrets, "apiKeySource" | "listCredentials" | "redactor">;
  model: Pick<Model, "send" | "prompts">;
  openPage: OpenPage;
};
type State = { project: Project; personaSet: PersonaSet | null; taskSpec: TaskSpecification | null };
type Job = { key: string; controller: AbortController; promise: Promise<unknown> };

const ACCESS_ERRORS = { unreachable: "site_unreachable", login_required: "login_required", access_denied: "access_denied", human_verification_required: "human_verification_required" } as const;
const now = () => new Date().toISOString();
const invalid = (details: Problem[]) => new ApiError("validation_failed", { details: details.slice(0, 50) });

export type Prep = ReturnType<typeof createPrep>;

export function createPrep({ port, storage, secrets, model, openPage }: PrepOptions) {
  // ---- 同一專案的讀取、檢查、寫入依序執行，避免兩個請求互相覆蓋 ----
  const tails = new Map<string, Promise<unknown>>();
  function lock<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const result = (tails.get(projectId) ?? Promise.resolve()).then(work);
    const tail = result.catch(() => {}).then(() => { if (tails.get(projectId) === tail) tails.delete(projectId); });
    tails.set(projectId, tail);
    return result;
  }

  // ---- 進行中的工作：同樣的請求沿用同一次 ----
  const jobs = new Map<string, Job>();
  let closed = false;
  function share<T>(name: string, key: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (closed) return Promise.reject(new ApiError("internal_error"));
    const running = jobs.get(name);
    if (running?.key === key) return running.promise as Promise<T>;
    // 內容已經改過，舊的那次完成後也不能存，不必繼續花費用。
    running?.controller.abort(new ApiError("version_conflict"));
    const controller = new AbortController(), { signal } = controller;
    const promise = (async () => {
      try { return await work(signal); } catch (error) { throw signal.aborted ? signal.reason : error; }
      finally { if (jobs.get(name)?.controller === controller) jobs.delete(name); }
    })();
    promise.catch(() => {});
    jobs.set(name, { key, controller, promise });
    return promise;
  }

  // ---- 版本 ----
  const personaFile = (projectId: string) => (version: number) => files.personaSet(projectId, version);
  const taskFile = (projectId: string) => (version: number) => files.taskSpec(projectId, version);

  /** 版本最大的就是目前版本；更早的若還沒標成 superseded（例如上次寫到一半中斷），在這裡補上。 */
  async function latest<T extends { status: string }>(projectId: string, kind: "persona-sets" | "task-specs", at: (version: number) => JsonFile<T>): Promise<T | null> {
    const [version, previous] = (await storage.versions(projectId, kind)).reverse();
    if (!version) return null;
    if (previous) await supersede(at(previous));
    return storage.read(at(version));
  }
  async function supersede<T extends { status: string }>(file: JsonFile<T>): Promise<void> {
    const old = await storage.read(file);
    if (old && old.status !== "superseded") await storage.write(file, { ...old, status: "superseded" });
  }
  /** 先寫新版，再標示舊版：中途失敗時，原版本仍完整可用。 */
  async function add<T extends { status: string; version: number }>(at: (version: number) => JsonFile<T>, value: T): Promise<T> {
    await storage.write(at(value.version), value);
    if (value.version > 1) await supersede(at(value.version - 1));
    return value;
  }

  /**
   * 讀取目前狀態，並讓下游跟上：專案改版 → 人設變成內容相同的新草稿；依據已過期的任務 → needs_review。
   * 每次讀取都檢查，所以改到一半時中斷，下次開啟會自動補完。只能在 lock 內呼叫。
   */
  async function load(projectId: string): Promise<State> {
    const project = await storage.read(files.project(projectId));
    if (!project) throw new ApiError("not_found");
    let personaSet = await latest<PersonaSet>(projectId, "persona-sets", personaFile(projectId));
    if (personaSet && personaSet.projectVersion !== project.version)
      personaSet = await add(personaFile(projectId), { ...personaSet, projectVersion: project.version, version: personaSet.version + 1, status: "draft", confirmation: null, createdAt: now() });
    let taskSpec = await latest<TaskSpecification>(projectId, "task-specs", taskFile(projectId));
    if (taskSpec && taskSpec.status !== "needs_review" && (taskSpec.projectVersion !== project.version || taskSpec.personaSetVersion !== personaSet?.version)) {
      taskSpec = { ...taskSpec, status: "needs_review" };
      await storage.write(files.taskSpec(projectId, taskSpec.version), taskSpec);
    }
    return { project, personaSet, taskSpec };
  }

  const personaView = (personaSet: PersonaSet): PersonaSetView => ({ personaSet, contentSha256: personaSetContentHash(personaSet), diversityCheck: diversityCheck(personaSet.personas) });
  const taskView = (taskSpecification: TaskSpecification): TaskSpecView => ({ taskSpecification, contentSha256: taskSpecContentHash(taskSpecification) });
  function requireVersion<T extends { version: number }>(current: T | null, version: number): T {
    if (!current) throw new ApiError("not_found");
    if (current.version !== version) throw new ApiError("version_conflict");
    return current;
  }
  function requireBase(current: { version: number } | null, baseVersion: number | null): void {
    if ((current?.version ?? null) !== baseVersion) throw new ApiError("version_conflict");
  }
  const confirmedPersonas = ({ personaSet }: State): PersonaSet => {
    if (personaSet?.status !== "confirmed") throw new ApiError("persona_set_not_confirmed");
    return personaSet;
  };
  /** 產生期間只要有人改過任何一項，指紋就不同。草稿是同版覆寫，所以要比內容與狀態，不能只比版本。 */
  const fingerprint = ({ project, personaSet, taskSpec }: State, withTasks: boolean): string => JSON.stringify([
    project.version, personaSet && [personaSet.version, personaSet.status, personaSetContentHash(personaSet)],
    withTasks && taskSpec && [taskSpec.version, taskSpec.status, taskSpecContentHash(taskSpec)],
  ]);

  // ---- 專案與網址檢查 ----
  /** 起始頁看得到的文字，只留在記憶體，用來提醒任務目標是否洩漏入口。 */
  const labels = new Map<string, { url: string; items: string[] }>();
  const labelsOf = ({ projectId, url }: Project) => { const seen = labels.get(projectId); return seen?.url === url ? seen.items : null; };

  function checkUrl(url: string): void {
    if (!URL.canParse(url)) throw invalid([{ path: "/url", message: "網址格式不正確。" }]);
    if (isOwnAddress(url, port)) throw invalid([{ path: "/url", message: "不能測試本工具自己的網址。" }]);
  }
  const displayName = (name: string | null | undefined) => name?.trim() ?? null;

  /** 專案網址在檢查期間被改掉時回 null，不把舊網址的結果記到新網址。 */
  const recordAccess = (projectId: string, url: string, page: OpenedPage, signal: AbortSignal): Promise<Project | null> => lock(projectId, async () => {
    const { project } = await load(projectId);
    signal.throwIfAborted();
    if (project.url !== url) return null;
    const image = files.accessScreenshot(projectId);
    if (page.screenshot) await storage.writePng(image, page.screenshot);
    const accessCheck: AccessCheck = { ...page.access, screenshotPath: page.screenshot ? image.path : null };
    const next: Project = { ...project, accessCheck, updatedAt: now() };
    await storage.write(files.project(projectId), next);
    if (page.observation) labels.set(projectId, { url, items: visibleLabels(page.observation) });
    return next;
  });
  const open = (url: string, signal: AbortSignal) => openPage(url, { signal, blockedPorts: [port] });

  /** 產生前重新開啟起始頁；打不開就更新檢查結果並回對應的錯誤。 */
  async function startPage(project: Project, signal: AbortSignal): Promise<{ observation: ModelObservation; screenshot: Buffer; finalUrl: string | null }> {
    const page = await open(project.url, signal);
    if (!await recordAccess(project.projectId, project.url, page, signal)) throw new ApiError("version_conflict");
    const { status, finalUrl } = page.access;
    if (status !== "reachable") throw new ApiError(ACCESS_ERRORS[status]);
    if (!page.observation || !page.screenshot) throw new ApiError("site_unreachable");
    return { observation: page.observation, screenshot: page.screenshot, finalUrl };
  }

  // ---- 產生 ----
  /** 檢查版本後開始產生，或加入進行中的那一次。等待時不占用 lock，期間仍可編輯。 */
  async function generate<View>(kind: "personas" | "tasks", projectId: string, baseVersion: number | null, check: (state: State) => void, work: (state: State, signal: AbortSignal, save: (write: (current: State) => Promise<View>) => Promise<View>) => Promise<View>): Promise<View> {
    const { job } = await lock(projectId, async () => {
      const state = await load(projectId);
      check(state);
      requireBase(kind === "personas" ? state.personaSet : state.taskSpec, baseVersion);
      const key = fingerprint(state, kind === "tasks");
      return { job: share(`${kind}:${projectId}`, key, async (signal) => {
        if (!await secrets.apiKeySource()) throw new ApiError("api_key_missing");
        return work(state, signal, (write) => lock(projectId, async () => {
          const current = await load(projectId);
          signal.throwIfAborted();
          if (fingerprint(current, kind === "tasks") !== key) throw new ApiError("version_conflict");
          return write(current);
        }));
      }) };
    });
    return job;
  }
  function promptOf(promptId: "persona-generation" | "task-specification") {
    const prompt = model.prompts.get(promptId);
    if (!prompt) throw new Error(`找不到提示 ${promptId}`);
    return prompt;
  }
  /** 專案中唯一可用的帳號；有兩個以上時不猜，留給使用者選。 */
  async function onlyCredential(project: Project): Promise<string | null> {
    const existing = (await secrets.listCredentials()).map((c) => c.credentialRef);
    const refs = [...new Set(credentialRefs(project))].filter((ref) => existing.includes(ref));
    return refs.length === 1 ? refs[0]! : null;
  }
  const credentialRefs = (project: Project) => project.accessConditions.flatMap((c) => c.credentialRef ?? []);

  return {
    /** 損壞的專案不影響其他專案；unreadable 供呼叫端寫入日誌。 */
    async listProjects(): Promise<{ items: Project[]; unreadable: { projectId: string; error: unknown }[] }> {
      const items: Project[] = [], unreadable: { projectId: string; error: unknown }[] = [];
      for (const projectId of await storage.projectIds()) {
        try { const project = await storage.read(files.project(projectId)); if (project) items.push(project); }
        catch (error) { if (error instanceof ApiError) throw error; unreadable.push({ projectId, error }); }
      }
      return { items: items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), unreadable };
    },
    async createProject({ name, url, summary }: CreateProjectRequest): Promise<Project> {
      checkUrl(url);
      const at = now(), projectId = `prj_${randomUUID()}`;
      const project: Project = { schemaVersion: "1.2.0", projectId, name: displayName(name), version: 1, url, summary, accessConditions: [], accessCheck: null, createdAt: at, updatedAt: at };
      await storage.write(files.project(projectId), project);
      return project;
    },
    getProject: (projectId: string): Promise<Project> => lock(projectId, async () => (await load(projectId)).project),
    renameProject: (projectId: string, name: string | null): Promise<Project> => lock(projectId, async () => {
      const { project } = await load(projectId), next: Project = { ...project, name: displayName(name), updatedAt: now() };
      await storage.write(files.project(projectId), next);
      return next;
    }),
    updateProject: (projectId: string, { baseVersion, ...changes }: UpdateProjectRequest): Promise<Project> => lock(projectId, async () => {
      const { project } = await load(projectId);
      requireVersion(project, baseVersion);
      if (changes.url !== undefined) checkUrl(changes.url);
      const next = { ...project, ...changes } as Project;
      const existing = (await secrets.listCredentials()).map((c) => c.credentialRef);
      const missing = (changes.accessConditions ?? []).flatMap((c, i) => (c.credentialRef && !existing.includes(c.credentialRef) ? [{ path: `/accessConditions/${i}/credentialRef`, message: "找不到這個測試帳號，請重新選擇。" }] : []));
      if (missing.length) throw invalid(missing);
      const content = (p: Project) => JSON.stringify([p.url, p.summary, p.accessConditions.map((c) => [c.kind, c.description, c.credentialRef])]);
      if (content(next) === content(project)) return project; // 沒有改變，不讓確認失效
      const saved: Project = { ...next, version: project.version + 1, accessCheck: next.url === project.url ? project.accessCheck : null, updatedAt: now() };
      await storage.write(files.project(projectId), saved);
      await load(projectId);
      return saved;
    }),
    async checkAccess(projectId: string): Promise<Project> {
      await lock(projectId, () => load(projectId));
      return share(`access:${projectId}`, "", async (signal) => {
        for (;;) {
          signal.throwIfAborted();
          const { url } = await lock(projectId, async () => (await load(projectId)).project);
          const project = await recordAccess(projectId, url, await open(url, signal), signal);
          if (project) return project;
        }
      });
    },
    accessScreenshot: (projectId: string): Promise<Buffer> => lock(projectId, async () => {
      const { project } = await load(projectId);
      const image = project.accessCheck?.screenshotPath ? await storage.readPng(files.accessScreenshot(projectId)) : null;
      if (!image) throw new ApiError("not_found");
      return image;
    }),

    getPersonaSet: (projectId: string): Promise<PersonaSetView> => lock(projectId, async () => {
      const { personaSet } = await load(projectId);
      if (!personaSet) throw new ApiError("not_found");
      return personaView(personaSet);
    }),
    generatePersonas: (projectId: string, baseVersion: number | null): Promise<PersonaSetView> => generate("personas", projectId, baseVersion, () => {}, async ({ project }, signal, save) => {
      const page = await startPage(project, signal), prompt = promptOf("persona-generation");
      const request = buildRequest("persona-generation", prompt.text, { project_brief: project.summary, start_page_observation: page.observation }, page.screenshot, await secrets.redactor());
      const content = await askForDraft<PersonaDraft, ReturnType<typeof acceptPersonas>>(model, request, "personaDraft", acceptPersonas, signal);
      return save(async (current) => {
        const saved = await add<PersonaSet>(personaFile(projectId), {
          schemaVersion: "1.2.0", personaSetId: current.personaSet?.personaSetId ?? `pst_${randomUUID()}`, projectId, projectVersion: current.project.version,
          version: (current.personaSet?.version ?? 0) + 1, status: "draft", confirmation: null, ...content, promptVersion: prompt.promptVersion, createdAt: now(),
        });
        await load(projectId);
        return personaView(saved);
      });
    }),
    savePersonas: (projectId: string, { baseVersion, personas }: SavePersonasRequest): Promise<PersonaSetView> => lock(projectId, async () => {
      const current = requireVersion((await load(projectId)).personaSet, baseVersion);
      if (!samePersonas(current.personas, personas)) throw invalid([{ path: "/personas", message: "必須是原來的 6 位人設，不能新增、刪除或重複。" }]);
      const saved: PersonaSet = current.status === "draft" ? { ...current, personas }
        : { ...current, personas, version: current.version + 1, status: "draft", confirmation: null, createdAt: now() };
      if (saved.version === current.version) await storage.write(files.personaSet(projectId, saved.version), saved);
      else await add(personaFile(projectId), saved);
      await load(projectId);
      return personaView(saved);
    }),
    confirmPersonas: (projectId: string, { version, contentSha256 }: ConfirmRequest): Promise<PersonaSetView> => lock(projectId, async () => {
      const current = requireVersion((await load(projectId)).personaSet, version), view = personaView(current);
      if (view.contentSha256 !== contentSha256) throw new ApiError("version_conflict");
      if (current.status === "confirmed") return view; // 重複按下確認
      if (!view.diversityCheck.passed) throw invalid(view.diversityCheck.problems.map((message) => ({ path: "/personas", message })));
      const saved: PersonaSet = { ...current, status: "confirmed", confirmation: { confirmedAt: now(), contentSha256 } };
      await storage.write(files.personaSet(projectId, version), saved);
      return personaView(saved);
    }),

    getTaskSpec: (projectId: string): Promise<TaskSpecView> => lock(projectId, async () => {
      const { taskSpec } = await load(projectId);
      if (!taskSpec) throw new ApiError("not_found");
      return taskView(taskSpec);
    }),
    generateTasks: (projectId: string, baseVersion: number | null): Promise<TaskSpecView> => generate("tasks", projectId, baseVersion, confirmedPersonas, async (state, signal, save) => {
      const { project } = state, { personas } = confirmedPersonas(state);
      const page = await startPage(project, signal), prompt = promptOf("task-specification");
      const request = buildRequest("task-specification", prompt.text, {
        project_brief: project.summary, start_page_observation: page.observation,
        confirmed_personas: personasForTasks(personas), user_provided_conditions: project.accessConditions.map((c) => c.description),
      }, page.screenshot, await secrets.redactor());
      // 網址會自動轉到別的來源（例如 www）時，兩個都要允許，否則一開始就會被擋下。
      const origins = [...new Set([project.url, page.finalUrl ?? project.url].map((url) => new URL(url).origin))].filter((origin) => !isOwnAddress(origin, port));
      const defaults = { startUrl: project.url, origins, credentialRef: await onlyCredential(project), port };
      const { tasks, modelItems } = await askForDraft(model, request, "taskDraft", (draft: TaskDraft) => acceptTasks(draft, defaults), signal);
      return save(async (current) => {
        const personaSet = confirmedPersonas(current);
        return taskView(await add<TaskSpecification>(taskFile(projectId), {
          schemaVersion: "1.2.0", taskSpecId: current.taskSpec?.taskSpecId ?? `tsp_${randomUUID()}`, projectId, projectVersion: project.version,
          version: (current.taskSpec?.version ?? 0) + 1, personaSetId: personaSet.personaSetId, personaSetVersion: personaSet.version, status: "draft", confirmation: null,
          tasks, reviewItems: [...modelItems, ...programReviewItems(tasks, personaSet.personas, visibleLabels(page.observation), null)], promptVersion: prompt.promptVersion, createdAt: now(),
        }));
      });
    }),
    saveTasks: (projectId: string, { baseVersion, tasks, resolvedReviewItemIds }: SaveTasksRequest): Promise<TaskSpecView> => lock(projectId, async () => {
      const state = await load(projectId), current = requireVersion(state.taskSpec, baseVersion), personaSet = confirmedPersonas(state);
      const problems = taskProblems(tasks, { port, credentialRefs: credentialRefs(state.project) });
      if (problems.length) throw invalid(problems);
      const kept: ReviewItem[] = current.reviewItems.filter((x) => x.source === "model" && !resolvedReviewItemIds.includes(x.reviewItemId) && tasks.some((t) => t.taskId === x.taskId));
      const content = {
        tasks, projectVersion: state.project.version, personaSetId: personaSet.personaSetId, personaSetVersion: personaSet.version,
        reviewItems: [...kept, ...programReviewItems(tasks, personaSet.personas, labelsOf(state.project), current)],
      };
      if (current.status !== "draft") return taskView(await add<TaskSpecification>(taskFile(projectId), { ...current, ...content, version: current.version + 1, status: "draft", confirmation: null, createdAt: now() }));
      const saved: TaskSpecification = { ...current, ...content };
      await storage.write(files.taskSpec(projectId, saved.version), saved);
      return taskView(saved);
    }),
    confirmTasks: (projectId: string, { version, contentSha256 }: ConfirmRequest): Promise<TaskSpecView> => lock(projectId, async () => {
      const state = await load(projectId);
      if (!state.taskSpec) throw new ApiError("not_found");
      confirmedPersonas(state);
      const current = requireVersion(state.taskSpec, version);
      if (current.status === "needs_review") throw new ApiError("task_spec_needs_review");
      const view = taskView(current);
      if (view.contentSha256 !== contentSha256) throw new ApiError("version_conflict");
      const needed = current.tasks.filter((t) => t.startConditions.login === "logged_in").map((t) => t.startConditions.credentialRef);
      if (needed.length) {
        const existing = (await secrets.listCredentials()).map((c) => c.credentialRef);
        if (!needed.every((ref) => ref && existing.includes(ref))) throw new ApiError("credential_missing");
      }
      if (current.status === "confirmed") return view;
      const saved: TaskSpecification = { ...current, status: "confirmed", confirmation: { confirmedAt: now(), contentSha256 } };
      await storage.write(files.taskSpec(projectId, version), saved);
      return taskView(saved);
    }),

    /** 停止服務：取消進行中的檢查與產生，等它們收尾；沒有完成的不會存檔。 */
    async close(): Promise<void> {
      closed = true;
      const running = [...jobs.values()];
      for (const { controller } of running) controller.abort(new ApiError("model_unavailable"));
      await Promise.allSettled([...running.map((job) => job.promise), ...tails.values()]);
    },
  };
}
