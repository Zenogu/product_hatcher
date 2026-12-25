// 假的測試瀏覽器：照劇本換畫面，但紀錄的格式、計數與寫入順序都和真的一樣，用來測任務迴圈。
import { randomUUID } from "node:crypto";
import { planAction, type ActionResult, type Started, type TaskBrowser, type TaskScope, type TaskSession, type ToolCall } from "../../../src/server/browser/index.ts";
import { hashJson, progressSteps, replayProgress, sameActionKey, screenGroupId, sha256, stateKeyHash } from "../../../src/shared/derive.ts";
import type { ActionEvent } from "../../../src/shared/generated/action-event.schema.d.ts";
import type { ActionErrorCode, StopReason } from "../../../src/shared/generated/common.schema.d.ts";
import type { Evidence } from "../../../src/shared/generated/evidence.schema.d.ts";
import type { ModelObservation } from "../../../src/shared/generated/observation.schema.d.ts";

type Role = ModelObservation["elements"][number]["role"];
export type Screen = { text: string; elements?: [Role, string | null][]; path?: string; /** 只有像素不同。 */ pixels?: string };
export type Effect = {
  /** 操作後的畫面；不填就是沒有改變。 */
  to?: Screen;
  fail?: { status: "failed" | "rejected" | "unknown"; code: ActionErrorCode };
  unsettled?: boolean; noTarget?: boolean; stopReason?: StopReason;
  /** 送出之後丟出的錯誤。 */
  throws?: unknown;
  /** 操作後沒有畫面，例如瀏覽器當掉。 */
  blank?: boolean;
};
export type Script = {
  origin?: string; first: Screen; access?: Partial<Started["access"]>; startStop?: StopReason;
  act?: (call: ToolCall & { label: string | null }, now: Screen, count: number) => Effect | Promise<Effect>;
  /** 等待時的新畫面，或停止原因。 */
  wait?: (now: Screen) => { to?: Screen; stopReason?: StopReason };
  /** 測修改版時，這個任務實際遇到的限制。 */
  limits?: ReturnType<TaskSession["previewLimits"]>;
};
const VIEWPORT = { width: 1280, height: 800, deviceScaleFactor: 1 } as const, SCROLL = { x: 0, y: 0 }, NO_SCROLL = { up: false, down: false, left: false, right: false };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), now = () => new Date().toISOString();

export function fakeBrowser(script: Script) {
  const { origin = "http://127.0.0.1:4173" } = script, scopes: TaskScope[] = [];
  let index = 0, acted = 0, closed = false;
  const browser: TaskBrowser = {
    async start(scope) {
      scopes.push(scope);
      const ids = { runId: scope.runId, personaId: scope.personaId, taskId: scope.taskId, attemptId: scope.attemptId }, evidenceById = new Map<string, Evidence>(), actions: ActionEvent[] = [];
      let screen = script.first, before!: Evidence;
      const look = (s: Screen): ModelObservation => ({
        observationIndex: ++index, viewport: VIEWPORT, scroll: SCROLL, canScroll: NO_SCROLL, visibleText: s.text, visibleTextTruncated: false, dialog: null, openTabs: 1,
        elements: (s.elements ?? []).map(([role, visibleLabel], i) => ({ elementId: `e${i + 1}`, role, visibleLabel, box: { x: 10, y: 10 + i * 50, width: 100, height: 40 }, enabled: true, states: [], value: null, options: null })),
      });
      async function save(s: Screen, phase: Evidence["phase"]) {
        const observation = look(s), png = Buffer.concat([PNG, Buffer.from(s.text + (s.pixels ?? ""))]), url = origin + (s.path ?? "/");
        const state = { pageKey: url, openLayers: [], layoutSha256: hashJson([s.text, s.elements ?? []]) }, stateKeySha256 = stateKeyHash({ state, viewport: VIEWPORT, scroll: SCROLL }), evidenceId = `evd_${randomUUID()}`;
        const evidence: Evidence = {
          schemaVersion: "1.2.0", evidenceId, ...ids, phase, kind: "screenshot", capturedAt: now(), pageTitle: "不可送給模型的標題", resourcePath: `evidence/${evidenceId}.png`, mediaType: "image/png", sha256: sha256(png), byteLength: png.length,
          image: { width: 1280, height: 800 }, viewport: VIEWPORT, scroll: SCROLL, url, state, stateKeySha256, progressSha256: hashJson([url, s.text, s.elements ?? []]), screenGroupId: screenGroupId(stateKeySha256),
          visibleText: s.text, visibleTextTruncated: false, canScroll: NO_SCROLL, noiseRegionCount: 0, maskedRegionCount: 0,
        };
        await scope.recorder.evidence(evidence, png, observation);
        evidenceById.set(evidenceId, before = evidence);
        return { evidence, observation, screenshot: png };
      }
      const act: TaskSession["act"] = async (call, { modelTurn, phase = "task" }): Promise<ActionResult> => {
        const plan = planAction(call, scope.credential?.credentialRef ?? null);
        if (!plan) throw new TypeError("工具輸入不符合契約");
        const element = plan.elementId ? look(screen).elements.find((e) => e.elementId === plan.elementId) : undefined, from = before, own = actions.filter((a) => a.phase === phase);
        const base = {
          schemaVersion: "1.2.0", actionId: `act_${randomUUID()}`, ...ids, phase, sequence: own.length + 1, modelTurn, kind: plan.kind, params: plan.params, modelReason: plan.reason, url: from.url, beforeEvidenceId: from.evidenceId, startedAt: now(),
        };
        const event = (more: object, after: Evidence | null, target: ActionEvent["target"], dispatched: boolean, settled: boolean): ActionEvent => {
          const click = plan.kind === "click" && dispatched ? { point: element ? { x: 60, y: element.box.y + 20 } : plan.params.requestedPoint, clickCount: plan.params.clickCount, viewport: from.viewport, scroll: from.scroll, image: from.image, screenGroupId: from.screenGroupId } : null;
          const made = { ...base, target, click, dispatched, settled, afterEvidenceId: after?.evidenceId ?? null, urlAfter: after?.url ?? null, stateChanged: after && settled ? after.progressSha256 !== from.progressSha256 : null, sameActionKey: "", progressResult: "indeterminate", noProgressStreak: 0, ...more } as ActionEvent;
          made.sameActionKey = sameActionKey(made, from);
          return Object.assign(made, replayProgress(progressSteps([...own, made], evidenceById)).at(-1));
        };
        const effect = await script.act?.({ ...call, label: element?.visibleLabel ?? null }, screen, ++acted) ?? {}, { fail, unsettled = false, throws, blank } = effect;
        const target = element && !effect.noTarget ? { elementId: element.elementId, role: element.role, label: element.visibleLabel, region: "main" as const, box: element.box } : null;
        const dispatched = !fail || fail.status === "unknown";
        if (dispatched) await scope.recorder.action(event({ status: "in_progress", error: null, endedAt: null }, null, target, true, false));
        if (throws) throw throws;
        screen = effect.to ?? screen;
        const saved = blank ? null : await save(screen, phase);
        const action = event({ status: fail?.status ?? "succeeded", error: fail ? { code: fail.code, message: "測試用的失敗。" } : null, endedAt: now() }, saved?.evidence ?? null, target, dispatched, !!saved && !unsettled);
        actions.push(action);
        await scope.recorder.action(action);
        return {
          action, evidence: saved?.evidence ?? null, screenshot: saved?.screenshot ?? null, stopReason: effect.stopReason ?? null,
          toolResult: { ok: !fail, actionStatus: action.status as "succeeded", errorCode: fail?.code ?? null, message: fail ? "測試用的失敗。" : "操作已送出，這是操作後的畫面。", visibleChange: action.stateChanged, observation: saved?.observation ?? null },
        };
      };
      const opened = script.access?.status === "unreachable" ? null : await save(screen, "task");
      return {
        started: { access: { status: "reachable", message: "可以開啟。", checkedAt: now(), finalUrl: scope.startUrl, ...script.access }, evidence: opened?.evidence ?? null, observation: opened?.observation ?? null, screenshot: opened?.screenshot ?? null, stopReason: script.startStop ?? null },
        act, actions: (phase = "task") => actions.filter((a) => a.phase === phase), evidenceById, previewLimits: () => script.limits ?? [],
        async waitAndObserve() {
          const next = script.wait?.(screen) ?? {};
          screen = next.to ?? screen;
          const saved = await save(screen, actions.at(-1)?.phase ?? "task");
          return { toolResult: { ok: true, actionStatus: null, errorCode: null, message: "這是目前的畫面。", visibleChange: null, observation: saved.observation }, screenshot: saved.screenshot, evidence: saved.evidence, stopReason: next.stopReason ?? null };
        },
      };
    },
    async close() { closed = true; },
  };
  return { browser, scopes, get acted() { return acted; }, get closed() { return closed; } };
}
