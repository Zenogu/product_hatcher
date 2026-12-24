// 開始測試前的檢查，並把設定凍結成快照（docs/architecture/runtime-rules.md「版本與確認」、static-change.md「測試修改版」）。
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { validator } from "../../shared/contracts.ts";
import { canonical, previewPage } from "../../shared/derive.ts";
import type { CreateRunRequest } from "../../shared/generated/api.schema.d.ts";
import type { Limits, PreviewLimit } from "../../shared/generated/common.schema.d.ts";
import type { Run } from "../../shared/generated/run.schema.d.ts";
import { ApiError } from "../errors.ts";
import type { Model } from "../model/index.ts";
import type { Prep } from "../prep/index.ts";
import type { Revisions } from "../revision/index.ts";
import type { Secrets } from "../secrets/index.ts";
import { files, type Storage } from "../storage/index.ts";

type Snapshot = Run["snapshot"];
type Changed = NonNullable<Run["comparison"]>["changedSettings"];
export type SetupOptions = {
  storage: Pick<Storage, "read">; secrets: Pick<Secrets, "apiKeySource" | "listCredentials">; model: Pick<Model, "modelId" | "prompts">;
  prep: Pick<Prep, "getProject" | "getPersonaSet" | "getTaskSpec">; revisions: Pick<Revisions, "getRevision" | "checkRevisionTest" | "openPreview">;
};
export type Setup = {
  snapshot: Snapshot; comparison: Run["comparison"];
  /** 測修改版時，每個任務實際要開的預覽位址與開始前就確定的限制；測原網址時是空的。 */
  preview: ReadonlyMap<string, { startUrl: string; limits: PreviewLimit[] }>;
};

const invalid = (path: string, message: string) => new ApiError("validation_failed", { details: [{ path, message }] });

/** 預設限制的唯一來源是契約。 */
const limitFields = (validator("common.schema.json#/$defs/limits").schema as unknown as { properties: Record<keyof Limits, { default: number }> }).properties;
export const defaultLimits = (): Limits => Object.fromEntries(Object.entries(limitFields).map(([name, field]) => [name, field.default])) as unknown as Limits;

type Step = { promptId: string; effort: "medium" | "high"; maxTokens: number };
const modelSteps: Step[] = JSON.parse(readFileSync(new URL("../../../contracts/model-tools/model-steps.v1.json", import.meta.url), "utf8")).steps;
const { version: toolsVersion } = JSON.parse(readFileSync(new URL("../../../contracts/model-tools/tools.v1.json", import.meta.url), "utf8")) as { version: Snapshot["model"]["toolsVersion"] };

function modelSettings({ modelId, prompts }: SetupOptions["model"]): Snapshot["model"] {
  const step = (promptId: keyof Snapshot["model"]["steps"]) => {
    const prompt = prompts.get(promptId), settings = modelSteps.find((s) => s.promptId === promptId);
    if (!prompt || !settings) throw new Error(`找不到 ${promptId} 的提示或設定`);
    return { promptVersion: prompt.promptVersion, promptSha256: prompt.sha256, effort: settings.effort, maxTokens: settings.maxTokens };
  };
  return {
    provider: "anthropic", modelId, verification: "candidate", toolsVersion,
    steps: { "action-decision": step("action-decision"), "outcome-judgment": step("outcome-judgment"), "issue-analysis": step("issue-analysis") },
  };
}

/** 測試瀏覽器固定用 Playwright 隨附的 Chromium，版本直接讀它的清單，不必先啟動。 */
function browserSettings(): Snapshot["browser"] {
  const require = createRequire(import.meta.url), core = require.resolve("playwright-core/package.json"), read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  const { browsers } = read(core.replace(/package\.json$/, "browsers.json")) as { browsers: { name: string; browserVersion: string }[] };
  return {
    engine: "chromium", browserVersion: browsers.find((b) => b.name === "chromium")!.browserVersion, playwrightVersion: (read(core) as { version: string }).version, headless: true,
    viewport: { width: 1280, height: 800, deviceScaleFactor: 1 }, locale: "zh-TW", timezone: "Asia/Taipei", colorScheme: "light",
  };
}

/** 和沿用的那一輪相比，哪些設定不同。 */
export function changedSettings(before: Snapshot, after: Snapshot): Changed {
  const prompts = (s: Snapshot) => Object.values(s.model.steps).map((x) => [x.promptVersion, x.promptSha256]);
  const model = ({ model: { modelId, toolsVersion: tools, steps } }: Snapshot) => [modelId, tools, Object.values(steps).map((x) => [x.effort, x.maxTokens])];
  const parts: [Changed[number], (s: Snapshot) => unknown][] = [
    ["test_target", (s) => s.target], ["project_url", (s) => s.project.url], ["project_summary", (s) => s.project.summary], ["access_conditions", (s) => s.project.accessConditions],
    ["personas", (s) => s.personaSet.personas], ["tasks", (s) => s.taskSpecification.tasks], ["limits", (s) => s.limits], ["model", model], ["prompts", prompts], ["browser", (s) => s.browser],
  ];
  return parts.filter(([, pick]) => canonical(pick(before)) !== canonical(pick(after))).map(([name]) => name);
}

/** 檢查能不能開始；任何一項不符就丟出契約的錯誤碼，不留下任何紀錄。 */
export async function setUp(options: SetupOptions, request: CreateRunRequest): Promise<Setup> {
  const { storage, secrets, model } = options;
  const base = request.baseRunId === null ? null : await storage.read(files.run(request.baseRunId));
  if (request.baseRunId !== null && base?.projectId !== request.projectId) throw new ApiError("not_found");
  const now = { browser: browserSettings(), model: modelSettings(model) };
  const { preview = new Map(), ...content } = request.target.kind === "revision" ? await revisionSetup(options, request, request.target.revisionId, base!) : await projectSetup(options, request);
  if (!await secrets.apiKeySource()) throw new ApiError("api_key_missing");
  const snapshot: Snapshot = structuredClone({ ...content, ...now });
  return { snapshot, preview, comparison: base && { baseRunId: base.runId, changedSettings: changedSettings(base.snapshot, snapshot) } };
}

type Content = Omit<Snapshot, "browser" | "model"> & { preview?: Setup["preview"] };

async function projectSetup({ prep, secrets }: SetupOptions, { projectId, personaSetVersion, taskSpecVersion, limits }: CreateRunRequest): Promise<Content> {
  /** 專案存在但還沒產生這一項，就是還沒確認。 */
  const orMissing = <T>(work: Promise<T>, code: "persona_set_not_confirmed" | "task_spec_not_confirmed") =>
    work.catch((error: unknown) => { throw error instanceof ApiError && error.code === "not_found" ? new ApiError(code) : error; });
  const project = await prep.getProject(projectId);
  const { personaSet } = await orMissing(prep.getPersonaSet(projectId), "persona_set_not_confirmed");
  if (personaSet.version !== personaSetVersion) throw new ApiError("version_conflict");
  if (personaSet.status !== "confirmed") throw new ApiError("persona_set_not_confirmed");
  const { taskSpecification } = await orMissing(prep.getTaskSpec(projectId), "task_spec_not_confirmed");
  if (taskSpecification.version !== taskSpecVersion) throw new ApiError("version_conflict");
  if (taskSpecification.status === "needs_review") throw new ApiError("task_spec_needs_review");
  if (taskSpecification.status !== "confirmed") throw new ApiError("task_spec_not_confirmed");
  // 三項分開讀取，中間可能剛好被改過。
  if (personaSet.projectVersion !== project.version || taskSpecification.projectVersion !== project.version || taskSpecification.personaSetVersion !== personaSet.version) throw new ApiError("version_conflict");

  const needed = taskSpecification.tasks.filter((t) => t.startConditions.login === "logged_in").map((t) => t.startConditions.credentialRef);
  if (needed.length) {
    const existing = (await secrets.listCredentials()).map((c) => c.credentialRef);
    if (!needed.every((ref) => ref && existing.includes(ref))) throw new ApiError("credential_missing");
  }
  if (limits && limits.idleReminderAfterTurns >= limits.maxConsecutiveIdleTurns) throw invalid("/limits/idleReminderAfterTurns", "提醒必須早於停止的次數。");
  return { target: { kind: "project_url" }, project: { ...project, accessCheck: null }, personaSet, taskSpecification, limits: limits ?? defaultLimits() } as Content;
}

/** 設定完全沿用產生這個修改版的那一輪，不看專案目前的草稿。 */
async function revisionSetup({ revisions }: SetupOptions, { personaSetVersion, taskSpecVersion }: CreateRunRequest, revisionId: string, base: Run): Promise<Content> {
  const revision = await revisions.getRevision(revisionId);
  if (revision.runId !== base.runId) throw invalid("/baseRunId", "必須沿用產生這個修改版的那一輪。");
  const { project, personaSet, taskSpecification, limits } = base.snapshot;
  if (personaSet.version !== personaSetVersion || taskSpecification.version !== taskSpecVersion) throw new ApiError("version_conflict");
  const check = await revisions.checkRevisionTest(revisionId); // 還沒就緒、副本被改過時丟出 revision_not_ready
  if (!check.canStart) throw new ApiError("revision_not_testable", { details: check.tasks.flatMap((t, i) => (t.startPagePath ? [] : [{ path: `/tasks/${i}`, message: `「${t.name}」的起始頁不在這個修改版裡。` }])) });
  const { afterUrl } = await revisions.openPreview(revisionId); // 先確認預覽沒有被占用，才留下測試紀錄
  const preview = new Map(check.tasks.map((t) => {
    const page = previewPage(t.startUrl, { projectUrl: project.url, entryHtml: revision.previewEntry, files: new Set([t.startPagePath!]) })!;
    // 只記開始前就確定的限制；其餘要實際遇到才能算，否則會把沒受影響的任務標成需要複查。
    return [t.taskId as string, { startUrl: page.url, limits: t.previewLimits.filter((x) => x === "login_unavailable" || x === "test_data_unavailable") }] as const;
  }));
  return {
    target: { kind: "revision", revisionId: revision.revisionId, revisionNumber: revision.revisionNumber, copyManifestSha256: revision.copyManifestSha256!, entryHtml: revision.previewEntry, previewOrigin: new URL(afterUrl).origin as "http://127.0.0.1:4312" },
    project, personaSet, taskSpecification, limits, preview,
  };
}
