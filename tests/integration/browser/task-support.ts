// 任務操作測試共用：開啟一個任務、把紀錄收在記憶體，並用契約與跨檔規則逐筆核對。
import type { ExpectStatic } from "vitest";
import { createTaskBrowser, type ActionResult, type TaskBrowser, type TaskScope, type TaskSession } from "../../../src/server/browser/index.ts";
import { createRedactor } from "../../../src/server/secrets/redact.ts";
import { validator } from "../../../src/shared/contracts.ts";
import { progressSteps, replayProgress, sameActionKey, screenGroupId, sha256, stateKeyHash } from "../../../src/shared/derive.ts";
import type { ActionEvent } from "../../../src/shared/generated/action-event.schema.d.ts";
import type { Evidence } from "../../../src/shared/generated/evidence.schema.d.ts";
import type { ModelObservation, ToolResult } from "../../../src/shared/generated/observation.schema.d.ts";

export const LIMITS = { actionTimeoutMs: 10_000, navigationTimeoutMs: 30_000, settleTimeoutMs: 5_000, noiseSampleIntervalMs: 500 };
const validAction = validator<ActionEvent>("action-event.schema.json"), validEvidence = validator<Evidence>("evidence.schema.json"), validResult = validator<ToolResult>("observation.schema.json#/$defs/toolResult");

export type Log = { evidence: { evidence: Evidence; png: Buffer; observation: ModelObservation }[]; lines: ActionEvent[]; shown: ToolResult[] };
export type Task = TaskSession & {
  log: Log;
  /** 模型目前看到的內容。 */
  view: () => ModelObservation;
  id: (label: string | null, role?: string) => string;
  click: (label: string | null, more?: object) => Promise<ActionResult>;
  tool: (name: string, input: object, context?: { phase?: "preparation"; signal?: AbortSignal }) => Promise<ActionResult>;
};
export type Setup = Partial<Omit<TaskScope, "redact" | "recorder">> & { startUrl: string; secrets?: string[]; recorder?: TaskScope["recorder"] };

export async function begin(browser: TaskBrowser, { secrets = [], recorder, ...scope }: Setup): Promise<Task> {
  const log: Log = { evidence: [], lines: [], shown: [] };
  const session = await browser.start({
    runId: "run_test", personaId: "per_test", taskId: "tsk_test", attemptId: "att_test", origins: [new URL(scope.startUrl).origin], stopBoundaries: [], credential: null, redact: createRedactor(secrets),
    recorder: {
      async evidence(evidence, png, observation) { log.evidence.push({ evidence, png, observation: structuredClone(observation) }); await recorder?.evidence(evidence, png, observation); },
      async action(action) { log.lines.push(structuredClone(action)); await recorder?.action(action); },
    }, ...scope,
  });
  let last = session.started.observation, turn = 0;
  const remember = <T extends { toolResult: ToolResult }>(r: T): T => { log.shown.push(r.toolResult); last = r.toolResult.observation; return r; };
  const view = () => { if (!last) throw new Error("沒有畫面"); return last; };
  const id = (label: string | null, role?: string) => {
    const found = view().elements.filter((e) => (label === null || e.visibleLabel === label) && (!role || e.role === role));
    if (found.length !== 1) throw new Error(`「${label}」有 ${found.length} 個：${view().elements.map((e) => `${e.role}:${e.visibleLabel}`).join("、")}`);
    return found[0]!.elementId;
  };
  const tool: Task["tool"] = async (name, input, context = {}) => remember(await session.act({ name, input: { reason: "測試", ...input } }, { modelTurn: context.phase ? 0 : ++turn, ...context }));
  return {
    ...session, log, view, id, tool,
    act: async (...args) => remember(await session.act(...args)), waitAndObserve: async () => remember(await session.waitAndObserve()),
    click: (label, more = {}) => tool("click", { elementId: id(label), x: null, y: null, clickCount: 1, ...more }),
  };
}

/** 每一筆紀錄都符合契約與 contracts/scripts/rules.mjs 的 R07、R08、R09、R10、R15。 */
export function audit(expect: ExpectStatic, { log }: Task): void {
  const byId = new Map(log.evidence.map((e) => [e.evidence.evidenceId, e.evidence]));
  for (const { evidence: e, png } of log.evidence) {
    expect(validEvidence(e), JSON.stringify(validEvidence.errors)).toBe(true);
    expect([e.sha256, e.byteLength, png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([sha256(png), png.length, 1280, 800]);
    expect([e.stateKeySha256, e.screenGroupId]).toEqual([stateKeyHash(e), screenGroupId(e.stateKeySha256)]);
  }
  for (const line of log.lines) expect(validAction(line), JSON.stringify([validAction.errors, line])).toBe(true);
  for (const r of log.shown) expect(validResult(r), JSON.stringify(validResult.errors)).toBe(true);
  for (const phase of ["preparation", "task"] as const) {
    const final = [...new Map(log.lines.filter((l) => l.phase === phase).map((l) => [l.actionId, l])).values()], trail = replayProgress(progressSteps(final, byId));
    final.forEach((a, i) => {
      const before = byId.get(a.beforeEvidenceId)!, after = a.afterEvidenceId ? byId.get(a.afterEvidenceId)! : null, written = log.lines.filter((l) => l.actionId === a.actionId).map((l) => l.status);
      expect(written).toEqual(a.dispatched ? ["in_progress", a.status] : [a.status]);
      expect(a.sequence).toBe(i + 1);
      expect(a.sameActionKey).toBe(sameActionKey(a, before));
      expect({ progressResult: a.progressResult, noProgressStreak: a.noProgressStreak }).toEqual(trail[i]);
      expect(a.stateChanged).toBe(after && a.settled ? before.progressSha256 !== after.progressSha256 : null);
      if (a.click) expect([a.click.screenGroupId, a.click.scroll]).toEqual([before.screenGroupId, before.scroll]);
    });
  }
}
/** 送給模型的全部內容不得出現網址、選擇器或次數欄位。 */
export function shownToModel({ log, started }: Task): string { return JSON.stringify([started.observation, log.shown]); }

export async function withTask<T>(setup: Setup, work: (task: Task, browser: TaskBrowser) => Promise<T>, options: Partial<Parameters<typeof createTaskBrowser>[0]> = {}): Promise<T> {
  const browser = await createTaskBrowser({ limits: LIMITS, ...options });
  try { return await work(await begin(browser, setup), browser); } finally { await browser.close(); }
}
