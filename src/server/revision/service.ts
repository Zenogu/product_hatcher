// 來源、計畫、確認與修改版的規則（docs/architecture/static-change.md）。
// 只有 createPlan 與 createRevision 會呼叫 Claude，而且只在收到請求時執行；沒有任何計時器或啟動流程會自己開始。
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { formatPatch, OMIT_HEADERS, structuredPatch } from "diff";
import { zip, type AsyncZippable } from "fflate";
import { validator } from "../../shared/contracts.ts";
import { analysisHash, applyFiles, hashJson, planContentHash, PREVIEW_ORIGIN, revisionTestCheck, sha256 } from "../../shared/derive.ts";
import type { Analysis } from "../../shared/generated/analysis.schema.d.ts";
import type { ChangeHistory, ConfirmRequest, CreatePlanRequest, PlanView, PreviewView, RegisterSourceRequest, RevisionTestCheck, SavePlanRequest } from "../../shared/generated/api.schema.d.ts";
import type { ChangePlan, FileEntry, Revision, StaticSource } from "../../shared/generated/change.schema.d.ts";
import type { Run } from "../../shared/generated/run.schema.d.ts";
import { ApiError } from "../errors.ts";
import { ModelError, type Model } from "../model/index.ts";
import type { Secrets } from "../secrets/index.ts";
import { atomicWrite, files, readIfExists, type Storage } from "../storage/index.ts";
import { askForEdits, askForPlan, buildRequest, issuesForPlan, itemsForEdits } from "./ask.ts";
import { comparePages, launchProblems, selectPages, type Visitor } from "./compare.ts";
import { applyEdits, forModel, RevisionFailure } from "./edits.ts";
import { changeFiles, copyDir, isId, localPath, revisionDir } from "./files.ts";
import { chooseEntry, decodeText, isBundledOutput, isEditable, isFrameworkSource, isHtml, missingReferences, syntaxErrors, type SupportReason, type Texts } from "./inspect.ts";
import { createPreview, encodePath, type Side } from "./preview.ts";
import { ChangedError, copyTree, isInside, overwrite, readAll, scan, type Root, type Scan } from "./scan.ts";
import type { OpenPreviewPage } from "./wiring.ts";

export type RevisionOptions = {
  dataDir: string;
  secretsDir: string;
  storage: Storage;
  secrets: Pick<Secrets, "apiKeySource" | "redactor">;
  model: Pick<Model, "send" | "prompts">;
  /** null：測試瀏覽器還沒接上，不能開始修改。 */
  openPage: OpenPreviewPage | null;
  ports: Record<Side, number>;
  pageTimeoutMs?: number;
  /** 背景工作的非預期錯誤，供日誌使用。 */
  onError?: (error: unknown, revisionId: string) => void;
};
type Base = { source: StaticSource; revision: Revision | null; root: Root; sha256: string };
type Job = { revisionId: string; planId: string; controller: AbortController; done: Promise<void> };
type Check = Revision["checks"][number];

const SCHEMA_VERSION = "1.2.0";
const BEFORE_URL = "http://127.0.0.1:4311";
const now = () => new Date().toISOString();
const invalid = (path: string, message: string) => new ApiError("validation_failed", { details: [{ path, message }] });
const errno = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;
const manifestOf = (state: Scan): FileEntry[] => { if (state.status !== "ok") throw new ApiError("source_changed"); return state.manifest; };

const MODEL_FAILURES: Partial<Record<ModelError["reason"], string>> = {
  model_auth_failed: "Claude API 金鑰無效或沒有權限。", model_quota_exceeded: "Claude 帳號的額度或用量已達上限。", model_timeout: "Claude 太久沒有回覆。", model_refused: "Claude 拒絕處理這次修改。",
  model_output_invalid: "Claude 的回覆無法使用。", model_context_exceeded: "要修改的檔案太大，Claude 無法一次處理。",
};

export type Revisions = ReturnType<typeof createRevisions>;

export function createRevisions({ dataDir, secretsDir, storage, secrets, model, openPage, ports, pageTimeoutMs, onError }: RevisionOptions) {
  mkdirSync(dataDir, { recursive: true });
  const home = realpathSync.native(dataDir); // 之後都用真實路徑比較，寫入前才不會跟著捷徑離開
  const preview = createPreview(ports);
  const closing = new AbortController();
  let job: Job | null = null;
  /** 磁碟寫不進去時，至少在關閉前讓畫面看得到失敗原因；下次啟動由 recover 標示。 */
  const unsaved = new Map<string, Revision>();

  // 會改變狀態或切換預覽的工作依序執行，避免兩個請求互相覆蓋。
  let tail: Promise<unknown> = Promise.resolve();
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(() => { if (closing.signal.aborted) throw new ApiError("internal_error"); return work(); });
    tail = result.catch(() => {});
    return result;
  }

  // ---- 讀取 ----
  async function ids(folder: "plans" | "revisions", kind: "planId" | "revisionId"): Promise<string[]> {
    try { return (await readdir(join(home, folder))).filter((name) => isId(kind, name)); }
    catch (error) { if (errno(error) === "ENOENT") return []; throw new ApiError("storage_failed", { cause: error }); }
  }
  /** 清單用：單一檔案損壞不影響其他資料。 */
  async function readable<T>(items: readonly string[], read: (id: string) => Promise<T | null>): Promise<T[]> {
    const out: T[] = [];
    for (const id of items) { try { const value = await read(id); if (value) out.push(value); } catch (error) { onError?.(error, id); } }
    return out;
  }
  async function getRun(runId: string): Promise<Run> {
    const run = await storage.read(files.run(runId));
    if (!run) throw new ApiError("not_found");
    return run;
  }
  async function getSource(sourceId: string): Promise<StaticSource> {
    const source = await storage.read(changeFiles.source(sourceId));
    if (!source) throw new ApiError("not_found");
    return source;
  }
  async function getRevision(revisionId: string): Promise<Revision> {
    const revision = unsaved.get(revisionId) ?? await storage.read(changeFiles.revision(revisionId));
    if (!revision) throw new ApiError("not_found");
    return revision;
  }
  async function readyRevision(revisionId: string): Promise<Revision> {
    const revision = await getRevision(revisionId);
    if (revision.status !== "ready") throw new ApiError("revision_not_ready");
    return revision;
  }
  async function latestPlan(planId: string): Promise<ChangePlan> {
    if (!isId("planId", planId)) throw new ApiError("not_found");
    let names: string[];
    try { names = await readdir(join(home, "plans", planId)); } catch (error) { throw errno(error) === "ENOENT" ? new ApiError("not_found") : new ApiError("storage_failed", { cause: error }); }
    const version = Math.max(0, ...names.map((name) => Number(/^v([1-9]\d*)\.json$/.exec(name)?.[1] ?? 0)));
    const plan = version ? await storage.read(changeFiles.plan(planId, version)) : null;
    if (!plan) throw new ApiError("not_found");
    return plan;
  }
  async function finishedAnalysis(runId: string): Promise<Analysis | null> {
    const analysis = await storage.read(files.analysis(runId));
    return analysis?.status === "completed" ? analysis : null;
  }

  const copyRoot = (revisionId: string): Root => ({ dir: copyDir(home, revisionId), only: null });
  async function sourceRoot(sourceId: string): Promise<Root> {
    let data: Buffer | null;
    try { data = await readIfExists(localPath(home, sourceId)); } catch (error) { throw new ApiError("storage_failed", { cause: error }); }
    const value = data && JSON.parse(data.toString("utf8")) as Root;
    if (typeof value?.dir !== "string" || !(value.only === null || typeof value.only === "string")) throw new ApiError("not_found");
    return { dir: value.dir, only: value.only };
  }
  async function baseOf(source: StaticSource, revision: Revision | null): Promise<Base> {
    return revision
      ? { source, revision, root: copyRoot(revision.revisionId), sha256: revision.copyManifestSha256! }
      : { source, revision, root: await sourceRoot(source.sourceId), sha256: source.manifestSha256 };
  }
  /** 基礎檔案必須和登錄（或完成）當時完全相同。 */
  async function unchanged(base: Base): Promise<FileEntry[]> {
    const state = await scan(base.root);
    if (state.status !== "ok" || state.sha256 !== base.sha256) throw new ApiError("source_changed");
    return state.manifest;
  }

  // ---- 來源 ----
  async function locate(path: string): Promise<{ root: Root; displayName: string }> {
    // 只接受本機磁碟；網路路徑會讓電腦向外連線並送出登入資訊。
    if (!/^[A-Za-z]:[\\/]/.test(path)) throw invalid("/path", "請輸入這台電腦上的完整路徑，例如 C:\\網站。");
    let real: string, folder: boolean;
    try { real = await realpath(path); folder = (await stat(real)).isDirectory(); } catch { throw invalid("/path", "找不到或無法讀取這個路徑。"); }
    if (!/^[A-Za-z]:[\\/]/.test(real)) throw invalid("/path", "只能使用這台電腦上的資料夾。");
    if (!folder && !/\.html?$/i.test(real)) throw invalid("/path", "請選擇資料夾或一個 HTML 檔。");
    const own = [home, await realpath(secretsDir).catch(() => secretsDir)];
    if (own.some((dir) => isInside(dir, real) || (folder && isInside(real, dir)))) throw invalid("/path", "不能使用包含本工具資料的資料夾。");
    return { root: folder ? { dir: real, only: null } : { dir: dirname(real), only: basename(real) }, displayName: (basename(real) || real).slice(0, 200) };
  }

  async function registerSource(runId: string, { path, entryHtml, correspondence }: RegisterSourceRequest): Promise<StaticSource> {
    const run = await getRun(runId);
    if (!["completed", "stopped", "failed"].includes(run.status)) throw new ApiError("run_not_finished");
    const { root, displayName } = await locate(path), state = await scan(root);
    if (state.status === "missing") throw invalid("/path", "找不到或無法讀取這個路徑。");
    const manifest = state.status === "ok" ? state.manifest : [], paths = manifest.map((f) => f.path), set = new Set(paths);
    const reasons: SupportReason[] = state.status === "refused" ? [...state.reasons] : [];
    if (paths.some(isFrameworkSource)) reasons.push("framework_source");
    const choice = chooseEntry(paths);
    if (state.status === "ok" && !choice) reasons.push("no_entry_html");
    let entry = "index.html"; // 契約規定一定要有入口；沒有任何 HTML 時只是佔位，這種來源不能建立計畫
    if (entryHtml !== null && !reasons.length) {
      if (!set.has(entryHtml) || !isHtml(entryHtml)) throw invalid("/entryHtml", "資料夾裡沒有這個 HTML 檔。");
      entry = entryHtml;
    } else if (choice && "entryHtml" in choice) entry = choice.entryHtml;
    else if (choice) {
      if (!reasons.length) throw new ApiError("entry_html_required", { entryCandidates: choice.candidates });
      entry = choice.candidates[0]!;
    }
    if (!reasons.length) {
      try { if (isBundledOutput(entry, await readTexts(root, manifest), set)) reasons.push("bundled_output"); }
      catch (error) { if (!(error instanceof ChangedError)) throw error; throw invalid("/path", "資料夾的內容正在改變，請稍後再試。"); }
    }
    const source: StaticSource = {
      schemaVersion: SCHEMA_VERSION, sourceId: `src_${randomUUID()}`, runId, displayName, entryHtml: entry, correspondence,
      support: { status: reasons.length ? "unsupported" : "supported", reasons }, manifest, manifestSha256: hashJson(manifest), registeredAt: now(),
    };
    try { await atomicWrite(localPath(home, source.sourceId), `${JSON.stringify(root)}\n`); } catch (error) { throw new ApiError("storage_failed", { cause: error }); }
    await storage.write(changeFiles.source(source.sourceId), source);
    return source;
  }
  /** 可修改且是 UTF-8 的檔案。 */
  async function readTexts(root: Root, manifest: readonly FileEntry[]): Promise<Map<string, string>> {
    const data = await readAll(root, manifest.filter((f) => isEditable(f.path)));
    return new Map([...data].flatMap(([path, bytes]) => { const text = decodeText(bytes); return text === null ? [] : [[path, text] as const]; }));
  }

  // ---- 計畫 ----
  const view = (changePlan: ChangePlan): PlanView => ({ changePlan, contentSha256: planContentHash(changePlan) });
  const markStale = async (plan: ChangePlan): Promise<ChangePlan> => {
    const stale: ChangePlan = { ...plan, status: "stale" };
    await storage.write(changeFiles.plan(plan.planId, plan.version), stale);
    return stale;
  };
  /** 報告重新分析過，計畫就失效。只能在 exclusive 內呼叫。 */
  async function loadPlan(planId: string): Promise<ChangePlan> {
    const plan = await latestPlan(planId);
    if (plan.status === "stale") return plan;
    const analysis = await finishedAnalysis(plan.runId);
    return analysis && analysisHash(analysis) === plan.analysisSha256 ? plan : markStale(plan);
  }
  const baseOfPlan = async (plan: ChangePlan): Promise<Base> => baseOf(await getSource(plan.sourceId), plan.baseRevisionId === null ? null : await getRevision(plan.baseRevisionId));
  async function requireUnchanged(plan: ChangePlan, base: Base): Promise<FileEntry[]> {
    try { return await unchanged(base); } catch (error) {
      if (error instanceof ApiError && error.code === "source_changed") await markStale(plan);
      throw error;
    }
  }

  /** 報告測的版本必須就是要修改的版本（R19）。 */
  async function planBase(run: Run, { base, adjustment }: CreatePlanRequest): Promise<Base> {
    const { target } = run.snapshot;
    if (base.kind === "source") {
      const source = await getSource(base.sourceId);
      if (source.runId !== run.runId) throw new ApiError("not_found");
      if (target.kind === "revision") throw invalid("/base", "這份報告測的是修改版，只能用來改那個修改版。");
      if (source.support.status !== "supported") throw new ApiError("source_unsupported");
      return baseOf(source, null);
    }
    const revision = await readyRevision(base.revisionId);
    if (target.kind === "revision" ? target.revisionId !== revision.revisionId : revision.runId !== run.runId) throw invalid("/base", "這份報告測的版本和要修改的版本不同。");
    if (revision.runId === run.runId && adjustment === null) throw invalid("/adjustment", "沒有新的報告時，請寫明想調整什麼。");
    return baseOf(await getSource(revision.sourceId), revision);
  }
  /** 基礎修改版一路以來已套用的項目，由舊到新。 */
  async function previousChanges(revision: Revision | null) {
    const out: { issueIds: string[]; purpose: string; files: string[] }[] = [];
    for (let current = revision; current; current = current.baseRevisionId ? await getRevision(current.baseRevisionId) : null) {
      const plan = await storage.read(changeFiles.plan(current.planId, current.planVersion));
      out.unshift(...(plan?.items ?? []).filter((i) => i.included).map(({ issueIds, purpose, files }) => ({ issueIds: [...issueIds], purpose, files: [...files] })));
    }
    return out;
  }

  const planning = new Map<string, Promise<PlanView>>();
  /** 重複送出相同內容時，沿用進行中的那一次。 */
  function createPlan(runId: string, request: CreatePlanRequest): Promise<PlanView> {
    const key = hashJson({ runId, request }), running = planning.get(key);
    if (running) return running;
    const work = makePlan(runId, request).finally(() => planning.delete(key));
    planning.set(key, work);
    return work;
  }
  async function makePlan(runId: string, request: CreatePlanRequest): Promise<PlanView> {
    if (closing.signal.aborted) throw new ApiError("internal_error");
    const run = await getRun(runId), analysis = await finishedAnalysis(runId);
    if (!analysis) throw new ApiError("analysis_not_available");
    const base = await planBase(run, request), manifest = await unchanged(base);
    if (!await secrets.apiKeySource()) throw new ApiError("api_key_missing");
    const prompt = model.prompts.get("static-change-plan")!;
    let content: Pick<ChangePlan, "items" | "notPlanned"> = { items: [], notPlanned: [] };
    if (analysis.issues.length) { // 沒有問題就沒有可改的項目，不必花費用詢問
      let texts: Texts;
      try { texts = await readTexts(base.root, manifest); } catch (error) { throw error instanceof ChangedError ? new ApiError("source_changed", { cause: error }) : error; }
      const { relation, note } = base.source.correspondence;
      const modelRequest = buildRequest("static-change-plan", prompt.text, {
        confirmed_issues: issuesForPlan(analysis.issues),
        source_version_note: { relation, note: base.revision ? `以修改版第 ${base.revision.revisionNumber} 版為基礎。原始檔的說明：${note}` : note },
        source_files: Object.fromEntries([...texts].map(([path, text]) => [path, forModel(text)])),
        previous_changes: await previousChanges(base.revision), user_adjustment: request.adjustment,
      }, await secrets.redactor());
      content = await askForPlan(model, modelRequest, analysis.issues.map((i) => i.issueId), new Set(texts.keys()), closing.signal);
    }
    const plan: ChangePlan = {
      schemaVersion: SCHEMA_VERSION, planId: `pln_${randomUUID()}`, runId, analysisSha256: analysisHash(analysis), sourceId: base.source.sourceId, baseRevisionId: base.revision?.revisionId ?? null,
      baseManifestSha256: base.sha256, adjustment: request.adjustment, version: 1, status: "draft", confirmation: null, ...content, promptVersion: prompt.promptVersion, createdAt: now(),
    };
    await storage.write(changeFiles.plan(plan.planId, 1), plan);
    return view(plan);
  }

  const getPlan = (planId: string): Promise<PlanView> => exclusive(async () => view(await loadPlan(planId)));

  const savePlan = (planId: string, { baseVersion, includedPlanItemIds }: SavePlanRequest): Promise<PlanView> => exclusive(async () => {
    const plan = await loadPlan(planId);
    if (plan.version !== baseVersion) throw new ApiError("version_conflict");
    if (plan.status === "stale") throw new ApiError("plan_stale");
    if (includedPlanItemIds.some((id) => !plan.items.some((i) => i.planItemId === id))) throw invalid("/includedPlanItemIds", "計畫裡沒有這個項目。");
    const next: ChangePlan = { ...plan, items: plan.items.map((i) => ({ ...i, included: includedPlanItemIds.includes(i.planItemId) })) };
    if (planContentHash(next) === planContentHash(plan)) return view(plan);
    // 已確認的版本保留不動，因為先前的修改版可能是依它產生的。
    if (plan.status === "confirmed") Object.assign(next, { version: plan.version + 1, status: "draft", confirmation: null, createdAt: now() });
    await storage.write(changeFiles.plan(planId, next.version), next);
    return view(next);
  });

  const confirmPlan = (planId: string, { version, contentSha256 }: ConfirmRequest): Promise<PlanView> => exclusive(async () => {
    const plan = await loadPlan(planId);
    if (plan.version !== version || planContentHash(plan) !== contentSha256) throw new ApiError("version_conflict");
    if (plan.status === "stale") throw new ApiError("plan_stale");
    if (!plan.items.some((i) => i.included)) throw invalid("/version", "沒有勾選任何修改項目，不能確認。");
    await requireUnchanged(plan, await baseOfPlan(plan));
    if (plan.status === "confirmed") return view(plan);
    const confirmed: ChangePlan = { ...plan, status: "confirmed", confirmation: { confirmedAt: now(), contentSha256 } };
    await storage.write(changeFiles.plan(planId, version), confirmed);
    return view(confirmed);
  });

  // ---- 修改 ----
  const allRevisions = async () => readable(await ids("revisions", "revisionId"), (id) => storage.read(changeFiles.revision(id)));
  /** 正在測試的修改版；只測正式網址的那一輪不使用預覽。 */
  async function revisionUnderTest(): Promise<string | null> {
    for (const run of await readable(await storage.runIds(), (id) => storage.read(files.run(id))))
      if (["pending", "running", "stopping"].includes(run.status) && run.snapshot.target.kind === "revision") return run.snapshot.target.revisionId;
    return null;
  }

  const createRevision = (planId: string): Promise<Revision> => exclusive(async () => {
    const plan = await loadPlan(planId);
    if (job?.planId === planId) return getRevision(job.revisionId); // 連按兩次
    if (plan.status === "stale") throw new ApiError("plan_stale");
    if (plan.status !== "confirmed" || !plan.confirmation) throw new ApiError("plan_not_confirmed");
    if (plan.confirmation.contentSha256 !== planContentHash(plan)) { await markStale(plan); throw new ApiError("plan_stale"); }
    if (job || await revisionUnderTest()) throw new ApiError("preview_busy");
    if (!await secrets.apiKeySource()) throw new ApiError("api_key_missing");
    if (!openPage) throw new Error("測試瀏覽器尚未接上");
    const run = await getRun(plan.runId), base = await baseOfPlan(plan), manifest = await requireUnchanged(plan, base);
    const original = base.revision ? await scan(await sourceRoot(plan.sourceId)) : null;
    await preview.start();

    const folders = await ids("revisions", "revisionId"), known = await allRevisions();
    const highest = Math.max(0, ...known.filter((r) => r.projectId === run.projectId).map((r) => r.revisionNumber));
    const revisionId = `rev_${randomUUID()}`;
    const revision: Revision = {
      schemaVersion: SCHEMA_VERSION, revisionId, projectId: run.projectId, runId: plan.runId,
      revisionNumber: highest + 1 + (folders.length - known.length), // 讀不到的修改版也可能用過編號，所以跳過
      planId, planVersion: plan.version, sourceId: plan.sourceId, baseRevisionId: plan.baseRevisionId, status: "applying", error: null,
      workingCopyPath: `revisions/${revisionId}/copy`, previewEntry: base.source.entryHtml,
      originalManifestSha256Before: !original ? base.sha256 : original.status === "missing" ? null : original.sha256, originalManifestSha256After: null,
      baseManifestSha256Before: base.sha256, baseManifestSha256After: null, copyManifestSha256: null,
      files: [], checks: [], pageComparisons: [], omittedPages: [], createdAt: now(), finishedAt: null,
    };
    await storage.write(changeFiles.revision(revisionId), revision);
    const controller = new AbortController(), signal = AbortSignal.any([controller.signal, closing.signal]);
    const current: Job = { revisionId, planId, controller, done: Promise.resolve() };
    job = current;
    current.done = produce({ revision, plan, run, base, manifest, openPage, signal }).finally(() => { if (job === current) job = null; });
    return revision;
  });

  type Work = { revision: Revision; plan: ChangePlan; run: Run; base: Base; manifest: FileEntry[]; openPage: OpenPreviewPage; signal: AbortSignal };

  /** 不會丟出錯誤：任何問題都寫成 failed 與原因，副本留著供查看。 */
  async function produce(work: Work): Promise<void> {
    let revision = work.revision;
    const save = async (patch: Partial<Revision>) => { const next = { ...revision, ...patch } as Revision; await storage.write(changeFiles.revision(next.revisionId), next); revision = next; };
    try { await makeRevision(work, save, () => revision); }
    catch (error) {
      const failure = failureOf(error, work.signal);
      if (!(error instanceof RevisionFailure || error instanceof ModelError) && !work.signal.aborted) onError?.(error, revision.revisionId);
      // 失敗時也留下「原始檔沒有被改變」的紀錄；產品正在關閉就不再花時間讀取。
      const after = work.signal.aborted ? {} : await untouched(work).then((x) => x.hashes, () => ({}));
      const failed = { ...revision, ...after, status: "failed", error: { code: failure.code, message: failure.message }, finishedAt: now() } as Revision;
      try { await storage.write(changeFiles.revision(failed.revisionId), failed); }
      catch (cause) { unsaved.set(failed.revisionId, failed); onError?.(cause, failed.revisionId); }
    }
  }
  function failureOf(error: unknown, signal: AbortSignal): { code: RevisionFailure["code"]; message: string } {
    if (signal.aborted) return { code: "app_interrupted", message: "本工具在修改途中關閉，請再試一次。" };
    if (error instanceof RevisionFailure) return error;
    if (error instanceof ChangedError) return { code: "original_changed", message: "修改途中，所依據的檔案被改變或移走，所以停止修改。" };
    if (error instanceof ModelError) return { code: "model_unavailable", message: MODEL_FAILURES[error.reason] ?? "目前無法連線到 Claude，請稍後再試。" };
    if (error instanceof ApiError && error.code === "api_key_missing") return { code: "model_unavailable", message: "尚未設定 Claude API 金鑰。" };
    if (error instanceof ApiError && error.code === "storage_failed" || errno(error)) return { code: "storage_failed", message: "無法寫入本機資料，請檢查磁碟空間與權限。" };
    return { code: "check_failed", message: "修改途中發生未預期的錯誤。" };
  }

  /** 重新計算原始資料夾與基礎版本的雜湊，和開始前比較。 */
  async function untouched({ revision, base }: Pick<Work, "revision" | "base">): Promise<{ check: Check; hashes: Pick<Revision, "originalManifestSha256After" | "baseManifestSha256After"> }> {
    const hash = (state: Scan) => (state.status === "missing" ? null : state.sha256);
    const baseAfter = hash(await scan(base.root)), before = revision.originalManifestSha256Before;
    const originalAfter = !base.revision ? baseAfter : before === null ? null : hash(await scan(await sourceRoot(revision.sourceId)));
    const passed = baseAfter === revision.baseManifestSha256Before && originalAfter === before;
    return {
      check: {
        name: "original_unchanged", status: passed ? "passed" : "failed",
        message: !passed ? "原始檔或所依據的版本在修改期間被改變；本工具沒有寫入它們。" : before === null ? "原始資料夾已不在原位，這次沒有讀寫它；所依據的修改版沒有改變。" : "原始檔與所依據的版本都沒有改變。",
      },
      hashes: { originalManifestSha256After: originalAfter, baseManifestSha256After: baseAfter },
    };
  }

  async function makeRevision(work: Work, save: (patch: Partial<Revision>) => Promise<void>, current: () => Revision): Promise<void> {
    const { plan, run, base, manifest, openPage: open, signal } = work, { revisionId, previewEntry } = work.revision;
    const root = copyRoot(revisionId), items = plan.items.filter((i) => i.included), selected = new Set(items.flatMap((i) => i.files));

    // 1. 複製，並確認副本和基礎版本相同
    if (await realpath(revisionDir(home, revisionId)) !== revisionDir(home, revisionId)) throw new Error("修改版資料夾的位置不正確");
    await copyTree(base.root, manifest, root.dir);
    const copied = await scan(root);
    if (copied.status !== "ok" || copied.sha256 !== base.sha256) throw new RevisionFailure("storage_failed", "複製出來的檔案和所依據的版本不同，所以停止修改。");
    const before = await readTexts(root, manifest), paths = new Set(manifest.map((f) => f.path));

    // 2. 只送出已勾選的項目與它們列出的檔案
    const targets = new Map([...selected].map((path) => {
      const text = before.get(path);
      if (text === undefined) throw new RevisionFailure("check_failed", `無法修改 ${path}：檔案不存在，或不是 UTF-8 文字。`);
      return [path, text] as const;
    }));
    const request = buildRequest("static-change-edits", model.prompts.get("static-change-edits")!.text, {
      confirmed_plan_items: itemsForEdits(items), source_files: Object.fromEntries([...targets].map(([path, text]) => [path, forModel(text)])),
    }, await secrets.redactor());
    const edited = applyEdits(items, targets, await askForEdits(model, request, signal));
    if (edited.size > 200) throw new RevisionFailure("check_failed", "一次修改的檔案太多。");
    signal.throwIfAborted();

    // 3. 寫入副本
    const entries = new Map(manifest.map((f) => [f.path, f])), changed: Revision["files"] = [];
    for (const [path, { text, planItemIds }] of [...edited].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const data = Buffer.from(text, "utf8");
      await overwrite(root.dir, path, data);
      const patch = formatPatch(structuredPatch(path, path, targets.get(path)!, text, undefined, undefined, { context: 3 }), OMIT_HEADERS);
      changed.push({
        path, change: "modified", beforeSha256: entries.get(path)!.sha256, afterSha256: sha256(data), afterByteLength: data.length,
        planItemIds: planItemIds as Revision["files"][number]["planItemIds"], unifiedDiff: `--- a/${path}\n+++ b/${path}\n${patch}`,
      });
    }
    await save({ status: "checking", files: changed });

    // 4. 五項檢查全部執行，一次列出所有問題
    const after = new Map([...before, ...[...edited].map(([path, { text }]) => [path, text] as const)]);
    const { pages, omittedPages } = selectPages(previewEntry, after, paths, changed);
    const afterManifest = applyFiles(manifest, changed);
    preview.mount("before", { root: base.root, manifest });
    preview.mount("after", { root, manifest: afterManifest });
    const visitor: Visitor = { open, signal, url: (side, page) => `${preview.origin(side)}/${encodePath(page)}`, ...(pageTimeoutMs !== undefined && { timeoutMs: pageTimeoutMs }) };
    const check = (name: Check["name"], problems: readonly string[], passed: string): Check => ({ name, status: problems.length ? "failed" : "passed", message: (problems.slice(0, 10).join("；") || passed).slice(0, 4000) });

    const broken = [...edited].filter(([path, { text }]) => syntaxErrors(path, text) > syntaxErrors(path, targets.get(path)!)).map(([path]) => `${path} 修改後的語法錯誤比修改前多`);
    const missingBefore = missingReferences(before, paths), missing = [...missingReferences(after, paths)].filter((x) => !missingBefore.has(x)).map((x) => `找不到引用的檔案：${x}`);
    const launch = await launchProblems(visitor, pages);
    const original = await untouched(work), copy = await scan(root);
    const inScope = copy.status === "ok" && copy.sha256 === hashJson(afterManifest) && changed.every((f) => selected.has(f.path));
    const checks: Check[] = [
      check("syntax", broken, "語法錯誤沒有增加。"), check("resources", missing, "沒有新的失效引用。"), check("launch", launch, "預覽可以開啟，沒有新的程式錯誤。"),
      original.check, check("within_scope", inScope ? [] : ["副本中有不屬於已選項目的改變"], "只改了已選項目列出的檔案。"),
    ];
    const results = { ...original.hashes, copyManifestSha256: copy.status === "ok" ? copy.sha256 : null, checks };
    const failed = checks.find((c) => c.status === "failed" && ["original_unchanged", "within_scope"].includes(c.name)) ?? checks.find((c) => c.status === "failed");
    if (failed) {
      await save(results);
      throw new RevisionFailure(failed.name === "original_unchanged" ? "original_changed" : failed.name === "within_scope" ? "outside_confirmed_scope" : "check_failed", failed.message);
    }
    await save({ ...results, status: "capturing" });

    // 5. 前後截圖；拍不到不影響結果，但拍攝期間檔案仍不可改變
    const pageComparisons = await comparePages(visitor, pages, after, run.snapshot.project.url, (comparisonId, side, png) => storage.writePng(changeFiles.capture(revisionId, comparisonId, side), png));
    const final = await untouched(work), finalCopy = await scan(root);
    if (final.check.status === "failed") throw new RevisionFailure("original_changed", final.check.message);
    if (finalCopy.status !== "ok" || finalCopy.sha256 !== current().copyManifestSha256) throw new RevisionFailure("outside_confirmed_scope", "副本在拍攝期間被改變。");
    signal.throwIfAborted();
    await save({ status: "ready", pageComparisons, omittedPages, finishedAt: now() });
  }

  // ---- 完成之後：查看、預覽、匯出 ----
  /** 副本被人從外面改過就不能再使用。 */
  async function intactCopy(revision: Revision): Promise<FileEntry[]> {
    const state = await scan(copyRoot(revision.revisionId));
    if (state.status !== "ok" || state.sha256 !== revision.copyManifestSha256) throw new ApiError("revision_not_ready");
    return state.manifest;
  }

  const openPreview = (revisionId: string): Promise<PreviewView> => exclusive(async () => {
    const revision = await readyRevision(revisionId), testing = await revisionUnderTest();
    if (job || (testing && testing !== revisionId)) throw new ApiError("preview_busy");
    const manifest = await intactCopy(revision);
    const base = await baseOf(await getSource(revision.sourceId), revision.baseRevisionId === null ? null : await getRevision(revision.baseRevisionId));
    const state = await scan(base.root), same = state.status === "ok" && state.sha256 === revision.baseManifestSha256Before;
    await preview.start();
    preview.mount("before", same ? { root: base.root, manifest: manifestOf(state) } : null);
    preview.mount("after", { root: copyRoot(revisionId), manifest });
    const page = encodePath(revision.previewEntry);
    return { beforeUrl: same ? `${BEFORE_URL}/${page}` : null, afterUrl: `${PREVIEW_ORIGIN}/${page}` };
  });

  async function checkRevisionTest(revisionId: string): Promise<RevisionTestCheck> {
    const revision = await readyRevision(revisionId), manifest = await intactCopy(revision);
    return revisionTestCheck(revision, await getRun(revision.runId), new Set(manifest.map((f) => f.path)));
  }

  async function revisionCapture(revisionId: string, comparisonId: string, side: string): Promise<Buffer> {
    if (side !== "before" && side !== "after") throw new ApiError("not_found");
    const comparison = (await getRevision(revisionId)).pageComparisons.find((x) => x.comparisonId === comparisonId);
    const png = comparison?.[side].status === "captured" ? await storage.readPng(changeFiles.capture(revisionId, comparisonId, side)) : null;
    if (!png) throw new ApiError("not_found");
    return png;
  }

  async function exportZip(revisionId: string): Promise<{ fileName: string; data: Uint8Array }> {
    const revision = await readyRevision(revisionId);
    try {
      const site = await readAll(copyRoot(revisionId), await intactCopy(revision));
      const content: AsyncZippable = { "changes.diff": Buffer.from(revision.files.map((f) => (f.unifiedDiff.endsWith("\n") ? f.unifiedDiff : `${f.unifiedDiff}\n`)).join(""), "utf8") };
      for (const [path, data] of site) content[`site/${path}`] = data;
      for (const [index, page] of revision.pageComparisons.entries()) for (const side of ["before", "after"] as const) {
        const capture = page[side];
        if (capture.status !== "captured") continue;
        const png = await storage.readPng(changeFiles.capture(revisionId, page.comparisonId, side));
        if (!png || sha256(png) !== capture.sha256) throw new Error("截圖不存在或內容不符");
        const name = page.pagePath.slice(0, -extname(page.pagePath).length).replaceAll("/", "_").slice(0, 80);
        content[`comparison/${index + 1}-${name}-${side}.png`] = [png, { level: 0 }];
      }
      const data = await new Promise<Uint8Array>((resolve, reject) => { zip(content, (error, out) => { if (error) reject(error); else resolve(out); }); });
      return { fileName: `revision-${revision.revisionNumber}.zip`, data };
    } catch (error) { throw new ApiError("export_failed", { cause: error }); }
  }

  /** 由已保存的檔案整理，不另存索引。 */
  async function listChanges(projectId: string, runId: string | null): Promise<ChangeHistory> {
    if (!await storage.read(files.project(projectId))) throw new ApiError("not_found");
    const runs = (await readable(await storage.runIds(), (id) => storage.read(files.run(id)))).filter((r) => r.projectId === projectId), runIds = new Set(runs.map((r) => r.runId));
    const newest = <T extends { createdAt: string }>(items: T[]) => items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const plans = (await readable(await ids("plans", "planId"), latestPlan)).filter((p) => runIds.has(p.runId) && (runId === null || p.runId === runId));
    const revisions = newest(await allRevisions());
    return {
      items: newest(plans).map((p) => ({
        planId: p.planId, planVersion: p.version, planStatus: p.status, runId: p.runId, sourceId: p.sourceId, baseRevisionId: p.baseRevisionId, createdAt: p.createdAt,
        revisions: revisions.filter((r) => r.planId === p.planId).map((saved) => {
          const r = unsaved.get(saved.revisionId) ?? saved;
          return {
            revisionId: r.revisionId, revisionNumber: r.revisionNumber, status: r.status, createdAt: r.createdAt, finishedAt: r.finishedAt,
            testRunIds: runs.filter(({ snapshot: { target } }) => target.kind === "revision" && target.revisionId === r.revisionId).map((x) => x.runId),
          };
        }),
      })),
    };
  }

  return {
    registerSource, getSource, createPlan, getPlan, savePlan, confirmPlan, createRevision, getRevision, openPreview, checkRevisionTest, revisionCapture, exportZip, listChanges,
    /** 上次沒有做完的修改標為失敗，不自動重做。必須在接受請求前執行。 */
    async recover(): Promise<string[]> {
      const recovered: string[] = [];
      for (const revision of await allRevisions()) {
        if (revision.status === "ready" || revision.status === "failed") continue;
        const error = { code: "app_interrupted", message: "本工具在修改途中關閉，請再試一次。" } as const;
        try { await storage.write(changeFiles.revision(revision.revisionId), { ...revision, status: "failed", error, finishedAt: now() }); recovered.push(revision.revisionId); }
        catch (cause) { onError?.(cause, revision.revisionId); }
      }
      return recovered;
    },
    /** 取消進行中的請求並等它寫完狀態，再關閉預覽。 */
    async close(): Promise<void> {
      closing.abort(new ApiError("internal_error"));
      await tail;
      await Promise.allSettled([job?.done, ...planning.values()]);
      await preview.close();
    },
  };
}
