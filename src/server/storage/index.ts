// 本機檔案儲存（ADR-0003）。所有讀寫依呼叫順序排隊，並用契約驗證。
import { mkdir, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { validator } from "../../shared/contracts.ts";
import type { ActionEvent } from "../../shared/generated/action-event.schema.d.ts";
import type { Analysis } from "../../shared/generated/analysis.schema.d.ts";
import type { Evidence } from "../../shared/generated/evidence.schema.d.ts";
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import type { PersonaSet } from "../../shared/generated/persona-set.schema.d.ts";
import type { Project } from "../../shared/generated/project.schema.d.ts";
import type { RunEvent } from "../../shared/generated/run-event.schema.d.ts";
import type { Run } from "../../shared/generated/run.schema.d.ts";
import type { TaskAttempt } from "../../shared/generated/task-attempt.schema.d.ts";
import type { TaskSpecification } from "../../shared/generated/task-specification.schema.d.ts";
import { ApiError } from "../errors.ts";
import { appendLine, atomicWrite, confine, readIfExists, readLines } from "./files.ts";
import { lockFolder } from "./lock.ts";

export { atomicWrite, readIfExists } from "./files.ts";
export { StorageLockedError } from "./lock.ts";
export { recoverRuns } from "./recovery.ts";

/** 保存的內容不符合契約（檔案損壞或版本不同）。不猜測、不修補。 */
export class StorageDataError extends Error {
  constructor(path: string) { super(`${path} 不符合契約`); this.name = "StorageDataError"; }
}

// 檔案位置只能由下面的 files 產生。match 是內容必須具有的識別碼，避免讀寫到別筆資料。
type Location = { path: string; schema: string; match: Record<string, unknown> };
export type JsonFile<T> = Location & { type: "json"; items: boolean; value?: T };
export type LogFile<T> = Location & { type: "log"; key: string | null; value?: T };
export type PngFile = { type: "png"; path: string };

const idPatterns = { prj: "projectId", run: "runId", evd: "evidenceId" } as const;
/** 識別碼會成為資料夾名稱，格式不符一律當作找不到。 */
function checked(kind: keyof typeof idPatterns, id: string): string {
  if (!validator(`common.schema.json#/$defs/${idPatterns[kind]}`)(id)) throw new ApiError("not_found");
  return id;
}
function checkedVersion(version: number): number {
  if (!Number.isSafeInteger(version) || version < 1) throw new ApiError("not_found");
  return version;
}
const project = (id: string) => `projects/${checked("prj", id)}`;
const run = (id: string) => `runs/${checked("run", id)}`;
const json = <T>(path: string, schema: string, match: Location["match"], items = false): JsonFile<T> => ({ type: "json", path, schema, match, items });
const log = <T>(path: string, schema: string, match: Location["match"], key: string | null = null): LogFile<T> => ({ type: "log", path, schema, match, key });

export const files = {
  project: (projectId: string) => json<Project>(`${project(projectId)}/project.json`, "project.schema.json", { projectId }),
  accessScreenshot: (projectId: string): PngFile => ({ type: "png", path: `${project(projectId)}/access.png` }),
  personaSet: (projectId: string, version: number) => json<PersonaSet>(`${project(projectId)}/persona-sets/v${checkedVersion(version)}.json`, "persona-set.schema.json", { projectId, version }),
  taskSpec: (projectId: string, version: number) => json<TaskSpecification>(`${project(projectId)}/task-specs/v${checkedVersion(version)}.json`, "task-specification.schema.json", { projectId, version }),
  run: (runId: string) => json<Run>(`${run(runId)}/run.json`, "run.schema.json", { runId }),
  attempts: (runId: string) => json<TaskAttempt[]>(`${run(runId)}/attempts.json`, "task-attempt.schema.json", { runId }, true),
  /**
   * 同一 actionId 寫兩行；讀取時只回最後一行，順序依第一次出現。
   * 送出前的 in_progress 要先填好 dispatched: true 與 click，中斷後才能依契約改成 unknown。
   */
  actions: (runId: string) => log<ActionEvent>(`${run(runId)}/actions.jsonl`, "action-event.schema.json", { runId }, "actionId"),
  evidence: (runId: string) => log<Evidence>(`${run(runId)}/evidence.jsonl`, "evidence.schema.json", { runId }),
  events: (runId: string) => log<RunEvent>(`${run(runId)}/events.jsonl`, "run-event.schema.json", { runId }),
  analysis: (runId: string) => json<Analysis>(`${run(runId)}/analysis.json`, "analysis.schema.json", { runId }),
  observation: (runId: string, evidenceId: string) => json<ModelObservation>(`${run(runId)}/observations/${checked("evd", evidenceId)}.json`, "observation.schema.json", {}),
  evidenceImage: (runId: string, evidenceId: string): PngFile => ({ type: "png", path: `${run(runId)}/evidence/${checked("evd", evidenceId)}.png` }),
};

function check(file: Location, value: unknown): void {
  const record = value as Record<string, unknown>;
  if (!validator(file.schema)(value) || Object.entries(file.match).some(([key, want]) => record[key] !== want)) throw new StorageDataError(file.path);
}
function parse(file: Location, text: string): unknown {
  try { return JSON.parse(text); } catch { throw new StorageDataError(file.path); }
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type Storage = Awaited<ReturnType<typeof openStorage>>;

/** 開啟資料夾並上鎖；已被另一個程序使用時丟出 StorageLockedError。 */
export async function openStorage(dir: string) {
  let root: string, unlock: () => Promise<void>;
  try {
    await mkdir(dir, { recursive: true });
    root = await realpath(dir);
    unlock = await lockFolder(root);
  } catch (error) { throw (error as NodeJS.ErrnoException).code ? new ApiError("storage_failed", { cause: error }) : error; }

  let last: Promise<unknown> = Promise.resolve(), closed: Promise<void> | null = null;
  function enqueue<T>(path: string, work: (full: string) => Promise<T>): Promise<T> {
    if (closed) return Promise.reject(new Error("儲存已關閉"));
    const result = last.then(async () => {
      const full = join(root, path);
      try { await confine(root, full); return await work(full); }
      catch (error) { throw (error as NodeJS.ErrnoException).code && !(error instanceof ApiError) ? new ApiError("storage_failed", { cause: error }) : error; }
    });
    last = result.catch(() => {});
    return result;
  }
  const names = (path: string) => enqueue(path, async (full) => {
    try { return await readdir(full); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  });

  return {
    /** 沒有這個檔案時回 null；內容不符合契約時丟出 StorageDataError。 */
    read: <T>(file: JsonFile<T>): Promise<T | null> => enqueue(file.path, async (full) => {
      const data = await readIfExists(full);
      if (!data) return null;
      const value = parse(file, data.toString("utf8"));
      if (file.items && !Array.isArray(value)) throw new StorageDataError(file.path);
      for (const item of file.items ? value as unknown[] : [value]) check(file, item);
      return value as T;
    }),
    /** 內容在呼叫當下就驗證並轉成文字，之後再改物件不影響這次寫入。 */
    write: async <T>(file: JsonFile<T>, value: NoInfer<T>): Promise<void> => {
      for (const item of file.items ? value as unknown[] : [value]) check(file, item);
      const text = `${JSON.stringify(value, null, 2)}\n`;
      await enqueue(file.path, (full) => atomicWrite(full, text));
    },
    readLog: <T>(file: LogFile<T>): Promise<T[]> => enqueue(file.path, async (full) => {
      const values = new Map<unknown, T>();
      for (const [index, line] of (await readLines(full)).entries()) {
        const value = parse(file, line) as Record<string, unknown>;
        check(file, value);
        values.set(file.key ? value[file.key] : index, value as T);
      }
      return [...values.values()];
    }),
    append: async <T>(file: LogFile<T>, value: NoInfer<T>): Promise<void> => {
      check(file, value);
      const { status, dispatched } = value as { status?: unknown; dispatched?: unknown };
      if (status === "in_progress" && dispatched !== true) throw new StorageDataError(file.path);
      const line = JSON.stringify(value);
      await enqueue(file.path, (full) => appendLine(full, line));
    },
    readPng: (file: PngFile): Promise<Buffer | null> => enqueue(file.path, readIfExists),
    /** 截圖要先寫完，才寫引用它的紀錄。 */
    writePng: async (file: PngFile, data: Uint8Array): Promise<void> => {
      if (!PNG.equals(data.subarray(0, PNG.length))) throw new StorageDataError(file.path);
      const copy = Uint8Array.from(data);
      await enqueue(file.path, (full) => atomicWrite(full, copy));
    },
    projectIds: async (): Promise<string[]> => (await names("projects")).filter((n) => validator("common.schema.json#/$defs/projectId")(n)),
    runIds: async (): Promise<string[]> => (await names("runs")).filter((n) => validator("common.schema.json#/$defs/runId")(n)),
    /** 已保存的版本，由小到大。 */
    versions: async (projectId: string, kind: "persona-sets" | "task-specs"): Promise<number[]> =>
      (await names(`${project(projectId)}/${kind}`)).flatMap((n) => /^v([1-9]\d*)\.json$/.exec(n)?.[1] ?? []).map(Number).sort((a, b) => a - b),
    /** 等排隊中的寫入完成再放開鎖。 */
    close: (): Promise<void> => closed ??= last.then(unlock),
  };
}
