// 執行一個 Persona × 任務的瀏覽器操作：每個動作都有前後證據、固定的時限與明確結果，而且不自動重試。
// 停止邊界、允許網站與帳號密碼都在這裡強制執行，不依賴模型配合。
import { randomUUID } from "node:crypto";
import type { ElementHandle, Frame } from "playwright";
import type { ActionEvent } from "../../shared/generated/action-event.schema.d.ts";
import type { ActionErrorCode, Limits, StopReason } from "../../shared/generated/common.schema.d.ts";
import type { Evidence } from "../../shared/generated/evidence.schema.d.ts";
import type { ModelObservation, ToolResult } from "../../shared/generated/observation.schema.d.ts";
import { progressSteps, replayProgress, sameActionKey } from "../../shared/derive.ts";
import type { AccessResult } from "./access.ts";
import { atBoundary, DIALOG_FIRST, MESSAGES, NO_PICTURE, NO_PREVIOUS_PAGE, NO_PREVIOUS_TAB, NO_UPLOAD, planAction, type PlannedAction, type ToolCall } from "./actions.ts";
import { BrowserError } from "./errors.ts";
import { buildEvidence, safeUrl, type Ids } from "./evidence.ts";
import { inspect, locate, type Link } from "./inspect.ts";
import { createLimits, type EncounteredLimit } from "./limits.ts";
import { Noise } from "./noise.ts";
import { isScreen, keepKnown, maskPng } from "./png.ts";
import { createEngine, type Look, type SessionOptions, type Tab } from "./session.ts";
import { childFrames, place, snapshot, VIEWPORT, type Located, type Redact, type Snapshot } from "./snapshot.ts";

export type TaskBrowserOptions = Pick<SessionOptions, "signal" | "blockedPorts"> & {
  /** 該輪快照中的限制。 */
  limits: Pick<Limits, "actionTimeoutMs" | "navigationTimeoutMs" | "settleTimeoutMs" | "noiseSampleIntervalMs">;
  /** 只在測修改版時傳入 4312；其餘情況預覽埠一律封鎖。 */
  previewPort?: 4312;
};
export type Recorder = {
  /** 截圖已遮蔽機密。必須先存好截圖，再寫引用它的紀錄。 */
  evidence(evidence: Evidence, screenshot: Buffer, observation: ModelObservation): Promise<void>;
  /** 送出前寫一次 in_progress，結束後以同一個 actionId 再寫一次；沒有送出的動作只寫一次。 */
  action(action: ActionEvent): Promise<void>;
};
export type TaskScope = Ids & {
  startUrl: string;
  /** 允許的網站；測修改版時先用 effectiveOrigins 換算。 */
  origins: readonly string[];
  /** 專案的正式網址；測修改版時用來分辨寫死的正式網址與其他外部服務。 */
  siteUrl?: string;
  stopBoundaries: readonly { blockedLabels: readonly string[] }[];
  credential: { credentialRef: string; login: () => Promise<{ username: string; password: string } | null> } | null;
  /** secrets.redactor() 的結果，必須涵蓋 credential。 */
  redact: Redact;
  recorder: Recorder;
};
/** stopReason 不是 null 時，任務應該就此停下並進入判定；只是建議的契約原因碼，由任務迴圈決定。 */
export type Started = { access: AccessResult; evidence: Evidence | null; observation: ModelObservation | null; screenshot: Buffer | null; stopReason: StopReason | null };
export type ActionResult = { action: ActionEvent; toolResult: ToolResult; screenshot: Buffer | null; evidence: Evidence | null; stopReason: StopReason | null };
export type WaitResult = Omit<ActionResult, "action">;
export type TaskSession = {
  started: Started;
  /** 工具輸入格式不對時丟出 TypeError；先用 planAction 檢查。 */
  act(call: ToolCall, context: { modelTurn: number; phase?: ActionEvent["phase"]; signal?: AbortSignal }): Promise<ActionResult>;
  waitAndObserve(): Promise<WaitResult>;
  /** 目前為止的操作與證據，可直接交給 derive.ts。 */
  actions(phase?: ActionEvent["phase"]): ActionEvent[];
  evidenceById: ReadonlyMap<string, Evidence>;
  /** 這個任務到目前為止實際遇到的預覽限制；不是測修改版時一律是空的。 */
  previewLimits(): EncounteredLimit[];
};
export type TaskBrowser = {
  /** 開啟起始頁並存下第一份證據。同一個 TaskBrowser 可接著做下一個任務，會沿用登入狀態。 */
  start(scope: TaskScope): Promise<TaskSession>;
  close(): Promise<void>;
};

/** 尚未送出就失敗。 */
class Refused extends Error {
  readonly code: ActionErrorCode;
  readonly text: string;
  readonly rejected: boolean;
  constructor(code: ActionErrorCode, { text = MESSAGES[code], rejected = false }: { text?: string; rejected?: boolean } = {}) { super(code); this.code = code; this.text = text; this.rejected = rejected; }
}
type Target = ActionEvent["target"];
type Point = { x: number; y: number };
type Hit = { frame: Frame; prefix: string; chain: Link[] };
type Prepared = { target: Target; point?: Point; navigation?: boolean; opens?: string; send: (stopped: () => boolean) => Promise<unknown> };

const now = () => new Date().toISOString(), sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const CENTER = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 }, WAIT_MS = 1000;
/** 逐字輸入會觸發網頁的鍵盤事件；太長的文字改成一次貼入，以免超過操作時限。 */
const TYPE_LIMIT = 200;
const ACCESS_STOP: Record<AccessResult["status"], StopReason | null> = { reachable: null, unreachable: "site_unreachable", login_required: "login_required", access_denied: "access_denied", human_verification_required: "human_verification_required" };

export async function createTaskBrowser({ signal, blockedPorts, previewPort, limits }: TaskBrowserOptions): Promise<TaskBrowser> {
  let allowed: ReadonlySet<string> = new Set(), blocked = 0;
  const limitsMet = previewPort ? createLimits(`http://127.0.0.1:${previewPort}`) : null;
  const engine = await createEngine({
    ...(signal && { signal }), ...(blockedPorts && { blockedPorts }), ...(previewPort && { previewPort }),
    navigationTimeoutMs: limits.navigationTimeoutMs, settleTimeoutMs: limits.settleTimeoutMs, sampleIntervalMs: limits.noiseSampleIntervalMs,
    allow: { every: false, check({ url, mainFrame }) {
      if (!mainFrame || !/^https?:/.test(url) || allowed.has(new URL(url).origin)) return true;
      blocked++;
      limitsMet?.outside(url); // 新分頁的第一個請求可能只在這裡看得到
      return false;
    } },
  });
  limitsMet?.watch(engine.context);
  const { view, current, step } = engine;

  async function start(scope: TaskScope): Promise<TaskSession> {
    const noise = new Noise(), evidenceById = new Map<string, Evidence>(), actions: ActionEvent[] = [], ids: Ids = { runId: scope.runId, personaId: scope.personaId, taskId: scope.taskId, attemptId: scope.attemptId };
    allowed = new Set(scope.origins.map((o) => new URL(o).origin));
    blocked = 0;
    limitsMet?.reset(scope.siteUrl);
    view.redact = scope.redact;
    view.noise = noise;
    view.opened = null;
    engine.downloads.clear();
    // seen：模型目前看到的畫面；shot：最近一張已核對機密的原始截圖，只留在記憶體。
    let evidence: Evidence | null = null, seen: Look | null = null, shot: { raw: Buffer; tab: Tab; snap: Snapshot } | null = null, busy = false;

    // ---- 觀察與證據 ----
    /** 存下畫面。沒有可用的截圖時回傳 null，模型仍拿得到觀察內容。 */
    async function save(look: Look, phase: Evidence["phase"]): Promise<{ evidence: Evidence; screenshot: Buffer } | null> {
      const { tab, snap, observation } = look, address = tab.page.url();
      const url = /^https?:/.test(address) ? safeUrl(address, scope.redact) : evidence?.url ?? safeUrl(scope.startUrl, scope.redact); // 空白分頁沒有自己的網址
      const downloads = [...engine.downloads];
      let made: { evidence: Evidence; screenshot: Buffer };
      if (snap && look.screenshot) {
        const masks = [...(look.earlier?.masks ?? []), ...snap.masks], png = maskPng(look.screenshot, masks), { regions, noiseCount } = noise.fingerprint(snap);
        shot = { raw: look.screenshot, tab, snap };
        made = { screenshot: png, evidence: buildEvidence(ids, phase, { png, url, title: snap.title, observation, scroll: snap.content.scroll, canScroll: snap.content.canScroll, layers: snap.layers, regions, noiseRegionCount: noiseCount, maskedRegionCount: snap.masks.length, downloads }) };
        noise.saved(snap);
      } else if (observation.dialog) {
        const known = shot && shot.tab === tab && shot.snap.url === address ? shot : null, raw = tab.frame && isScreen(tab.frame) ? tab.frame : known?.raw;
        if (!raw) return null;
        const masks = known?.snap.masks ?? [];
        const { png, masked } = scope.credential ? keepKnown(raw, known?.raw ?? null, masks) : { png: maskPng(raw, masks), masked: masks.length };
        made = { screenshot: png, evidence: buildEvidence(ids, phase, { png, url, title: known?.snap.title ?? null, observation, scroll: known?.snap.content.scroll ?? { x: 0, y: 0 }, canScroll: observation.canScroll, layers: [`對話框：${observation.dialog.message}`], regions: {}, noiseRegionCount: 0, maskedRegionCount: masked, downloads }) };
      } else return null;
      await scope.recorder.evidence(made.evidence, made.screenshot, observation);
      evidenceById.set(made.evidence.evidenceId, evidence = made.evidence);
      return made;
    }

    /** 操作期間錄下畫面串流；對話框會讓網頁停住，那時已經來不及截圖。 */
    async function film<T>(work: () => Promise<T>): Promise<T> {
      const tab = current(), cdp = await step("devtools", tab.cdp);
      const onFrame = ({ data, sessionId }: { data: string; sessionId: number }) => { tab.frame = Buffer.from(data, "base64"); cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {}); };
      tab.frame = null;
      cdp.on("Page.screencastFrame", onFrame);
      cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 }).catch(() => {});
      try { return await work(); } finally {
        cdp.off("Page.screencastFrame", onFrame);
        cdp.send("Page.stopScreencast").catch(() => {});
      }
    }

    // ---- 確認目標 ----
    /** 決策後畫面自己改變就不送出。自己會變的區塊（時鐘、輪播）除外，否則這種網站永遠無法操作。 */
    async function recheck(look: Look): Promise<Snapshot> {
      const { snap, tab } = look;
      const take = async () => {
        if (current() !== tab || tab.dialog || tab.leaving) throw new Refused("target_not_visible");
        try { return await step("recheck", snapshot(tab.page, view)); } catch (error) { if (error instanceof BrowserError) throw error; throw new Refused("target_not_visible"); }
      };
      let latest = await take();
      if (!snap) throw new Refused("target_not_visible");
      let changed = noise.changed(snap, latest), from = snap;
      for (let extra = 0; changed?.length && extra < 3; extra++) {
        noise.selfChange(snap.url, changed, from, latest);
        if (noise.same(snap, latest)) return latest;
        await step("wait", sleep(engine.sampleIntervalMs));
        from = latest;
        latest = await take();
        changed = noise.changed(from, latest);
      }
      if (!noise.same(snap, latest)) throw new Refused("target_not_visible");
      return latest;
    }
    async function hitTest({ x, y }: Point): Promise<Hit> {
      let frame = current().page.mainFrame(), prefix = "";
      for (;;) {
        const { children, handles } = await childFrames(frame), found = await frame.evaluate(inspect, { op: "hit" as const, x, y, frames: handles });
        if (found.frame < 0) return { frame, prefix, chain: found.chain };
        frame = children[found.frame]!;
        prefix += `${found.frame}>`;
        ({ x, y } = found);
      }
    }
    async function focused(): Promise<Hit & { submits: string[] }> {
      let frame = current().page.mainFrame(), prefix = "";
      for (;;) {
        const { children, handles } = await childFrames(frame), found = await frame.evaluate(inspect, { op: "focus" as const, frames: handles });
        if (found.frame < 0) return { frame, prefix, chain: found.chain, submits: found.submits };
        frame = children[found.frame]!;
        prefix += `${found.frame}>`;
      }
    }
    /** 由內到外第一個出現在觀察清單中的元素。 */
    const listed = (snap: Snapshot, hit: Hit): number => {
      for (const { at } of hit.chain) { const i = snap.located.findIndex((l, n) => l.prefix === hit.prefix && l.at === at && n < snap.content.elements.length); if (i >= 0) return i; }
      return -1;
    };
    const describe = (snap: Snapshot, index: number): Target => {
      const e = snap.content.elements[index], where = snap.located[index];
      return e && where ? { elementId: e.elementId, role: e.role, label: e.visibleLabel, region: where.region, box: e.box } : null;
    };
    const texts = (hit: Hit) => hit.chain.filter((l) => l.interactive).map((l) => l.text);
    function guardBoundary(labels: (string | null)[]): void {
      if (atBoundary(labels, scope.stopBoundaries)) throw new Refused("stop_boundary", { rejected: true });
    }
    const inView = (p: Point): Point => ({ x: Math.min(Math.max(p.x, 0), VIEWPORT.width - 0.01), y: Math.min(Math.max(p.y, 0), VIEWPORT.height - 0.01) });

    type Found = { index: number; where: Located; latest: Snapshot; element: ModelObservation["elements"][number]; target: Target };
    async function findElement(look: Look, elementId: string, note: (t: Target) => void): Promise<Found> {
      const index = look.observation.elements.findIndex((e) => e.elementId === elementId);
      if (index < 0 || !look.snap) throw new Refused("target_not_found");
      const target = describe(look.snap, index), old = look.snap.located[index]!;
      note(target);
      const latest = await recheck(look), at = latest.located.findIndex((l) => l.prefix === old.prefix && l.at === old.at), element = latest.content.elements[at];
      if (!element) throw new Refused("target_not_visible");
      return { index, where: latest.located[at]!, latest, element, target };
    }
    /** 可見範圍的中心；中心收不到操作時，用離中心最近、收得到的點。 */
    async function aim({ where }: Found): Promise<{ point: Point; hit: Hit }> {
      const { points } = await where.frame.evaluate(inspect, { op: "aim" as const, at: where.at });
      for (const p of points) {
        const at = place({ ...p, width: 0, height: 0 }, where.place), point = inView(at), hit = await hitTest(point);
        if (hit.prefix === where.prefix) return { point, hit };
      }
      throw new Refused("target_obscured");
    }

    // ---- 各種操作 ----
    async function prepare({ kind, params, elementId }: PlannedAction, look: Look | null, note: (t: Target) => void): Promise<Prepared> {
      const tab = current(), { page } = tab, { mouse, keyboard } = page;
      if (kind === "respond_dialog") {
        const { dialog } = tab;
        if (!dialog) throw new Refused("no_dialog");
        return { target: null, send: () => { tab.dialog = null; return params.response === "accept" ? dialog.accept((params.text as string | null) ?? undefined) : dialog.dismiss(); } };
      }
      if (tab.dialog) throw new Refused("target_obscured", { text: DIALOG_FIRST });
      if (kind === "navigate") return { target: null, navigation: true, send: await navigation(params.destination as string) };
      if (!look) throw new Refused("target_not_found");

      if (kind === "press_key") {
        const latest = await recheck(look), focus = await focused(), key = params.key as string;
        const target = describe(look.snap!, listed(latest, focus));
        note(target);
        if (key === "Enter" || key === "Space") guardBoundary([target?.label ?? null, ...texts(focus), ...(key === "Enter" ? focus.submits : [])]);
        return { target, send: () => keyboard.press(key) };
      }
      if (kind === "scroll") {
        const found = elementId === null ? null : await findElement(look, elementId, note), point = found ? (await aim(found)).point : CENTER;
        const amount = params.amountPx as number, [dx, dy] = { up: [0, -amount], down: [0, amount], left: [-amount, 0], right: [amount, 0] }[params.direction as "up"]!;
        return { target: found?.target ?? null, send: async (stopped) => { await mouse.move(point.x, point.y); if (!stopped()) await mouse.wheel(dx!, dy!); } };
      }

      if (elementId === null) {
        // 點或懸停在座標上：命中可辨識的元素，就以該元素為目標。
        const point = params.requestedPoint as Point, latest = await recheck(look), hit = await hitTest(point), index = listed(latest, hit), target = describe(look.snap!, index);
        note(target);
        if (kind === "hover") return { target, point, send: () => mouse.move(point.x, point.y) };
        guardBoundary([target?.label ?? null, ...texts(hit)]);
        if (latest.content.elements[index]?.enabled === false) throw new Refused("target_disabled");
        return click(params, point, target, index < 0 ? null : latest.located[index]!, latest.content.elements[index]?.role);
      }

      const found = await findElement(look, elementId, note), { target, where, element } = found;
      if (kind === "hover") { const { point } = await aim(found); return { target, point, send: () => mouse.move(point.x, point.y) }; }
      if (kind === "click") {
        guardBoundary([element.visibleLabel]);
        if (!element.enabled) throw new Refused("target_disabled");
        const { point, hit } = await aim(found);
        guardBoundary(texts(hit));
        return click(params, point, target, where, element.role);
      }
      if (kind === "select_option") {
        if (element.role !== "select") throw new Refused("target_not_editable");
        if (!element.enabled) throw new Refused("target_disabled");
        const wanted = (params.optionLabel as string).trim();
        guardBoundary([element.visibleLabel, wanted]);
        if (!look.observation.elements[found.index]!.options?.some((o) => o.trim() === wanted)) throw new Refused("option_not_found");
        const handle = (await where.frame.evaluateHandle(locate, where.at)).asElement() as ElementHandle<HTMLSelectElement> | null;
        const option = await handle?.evaluate((select, label) => { const i = [...select.options].findIndex((o) => !o.hidden && o.label.trim() === label); return { index: i, disabled: select.options[i]?.matches(":disabled") ?? false }; }, wanted);
        if (!handle || !option || option.index < 0) throw new Refused("option_not_found");
        if (option.disabled) throw new Refused("target_disabled");
        return { target, send: () => handle.selectOption({ index: option.index }, { timeout: limits.actionTimeoutMs }) };
      }

      // type_text
      if (element.role !== "textbox" && element.role !== "password") throw new Refused("target_not_editable");
      if (!element.enabled) throw new Refused("target_disabled");
      const text = await textFor(params, element.role, where), { point } = await aim(found);
      return { target, send: async (stopped) => {
        await mouse.click(point.x, point.y);
        const focus = await focused();
        // 焦點不在目標欄位就不輸入，避免文字（尤其是密碼）跑到別的地方。
        if (stopped() || focus.prefix !== where.prefix || !focus.chain.some((l) => l.at === where.at)) throw new Refused("target_not_editable");
        await keyboard.press(params.clearFirst ? "ControlOrMeta+a" : "Control+End");
        if (params.clearFirst) await keyboard.press("Backspace");
        // 帳號密碼一次填入：逐字輸入時網頁可能中途移走焦點，後半段會跑到別的欄位。
        if (params.sensitive || text.length > TYPE_LIMIT) return keyboard.insertText(text);
        // 換行用貼入的方式，不會變成按 Enter 送出表單。
        for (const char of text) { if (stopped()) return; await (/[\r\n]/.test(char) ? keyboard.insertText(char) : keyboard.type(char)); }
      } };
    }
    function click(params: Record<string, unknown>, point: Point, target: Target, where: Located | null, role: string | undefined): Prepared {
      const clickCount = params.clickCount as number;
      return { target, point, ...(role === "select" && where && { opens: where.prefix + where.at }), send: () => current().page.mouse.click(point.x, point.y, { clickCount }) };
    }

    /** 帳號密碼只能由執行器填進對應種類的欄位，而且欄位所在的頁框必須屬於允許的網站。 */
    async function textFor(params: Record<string, unknown>, role: "textbox" | "password", where: Located): Promise<string> {
      const field = params.credentialField as "username" | "password" | null, refuse = () => new Refused("sensitive_input_not_allowed", { rejected: true });
      if (!field) { if (role === "password") throw refuse(); return params.text as string; }
      const origin = URL.parse(where.frame.url())?.origin;
      if (!scope.credential || (field === "password") !== (role === "password") || !origin || !allowed.has(origin)) throw refuse();
      const value = (await scope.credential.login())?.[field];
      if (!value) throw refuse();
      if (value.length >= 3 && scope.redact(value).includes(value)) throw new Error("遮蔽函式沒有涵蓋這個帳號，不能填入");
      return value;
    }

    async function navigation(destination: string): Promise<Prepared["send"]> {
      const tab = current(), { page } = tab, options = { waitUntil: "commit" as const, timeout: limits.navigationTimeoutMs };
      if (destination === "previous_tab") {
        const previous = engine.tabs.at(-2);
        if (!previous) throw new Refused("navigation_failed", { text: NO_PREVIOUS_TAB });
        return () => { engine.tabs.splice(engine.tabs.indexOf(previous), 1); engine.tabs.push(previous); return previous.page.bringToFront(); };
      }
      if (destination === "reload") return () => page.reload(options);
      if (destination === "start_page") return () => page.goto(scope.startUrl, options);
      const { currentIndex, entries } = await step("history", (await tab.cdp).send("Page.getNavigationHistory")), entry = entries[currentIndex - 1];
      if (!entry || (tab === firstTab && currentIndex <= firstEntry) || !/^https?:/.test(entry.url) || !allowed.has(new URL(entry.url).origin)) throw new Refused("navigation_failed", { text: NO_PREVIOUS_PAGE });
      return () => page.goBack(options);
    }

    /** 整頁換頁還沒收到回應時繼續等，最多到換頁時限；逾時就停止載入。 */
    async function follow(deadline: number): Promise<boolean> {
      const opening = Date.now() + limits.settleTimeoutMs;
      for (;;) {
        const tab = current();
        if (blocked) tab.leaving = null;
        if (tab.dialog || (!tab.leaving && !(Date.now() < opening && await engine.opening()))) return true;
        if (Date.now() >= deadline) {
          tab.leaving = null;
          await step("stop loading", (await tab.cdp).send("Page.stopLoading"));
          return false;
        }
        await step("wait", sleep(50));
      }
    }
    async function observeAfter(deadline: number): Promise<{ look: Look; arrived: boolean }> {
      await step("wait", sleep(30)); // 換頁請求在操作後幾毫秒內送出
      let arrived = await follow(deadline), look = await engine.look();
      while (arrived && look.tab.leaving && !look.observation.dialog) { arrived = await follow(deadline); look = await engine.look(); }
      return { look, arrived };
    }
    const failedPage = (tab: Tab) => tab.loadFailed || tab.page.url().startsWith("chrome-error:");
    const toolResult = (action: Pick<ActionEvent, "status" | "error" | "stateChanged"> | null, observation: ModelObservation | null, settled: boolean): ToolResult => ({
      ok: !action || action.status === "succeeded", actionStatus: action ? action.status as ToolResult["actionStatus"] : null, errorCode: action?.error?.code ?? null,
      message: action?.error?.message ?? ((action ? "操作已送出，這是操作後的畫面。" : "這是目前的畫面。") + (settled ? "" : "畫面仍在變動。")),
      visibleChange: action ? action.stateChanged : null, observation,
    });

    async function act(call: ToolCall, { modelTurn, phase = "task", signal: stop }: Parameters<TaskSession["act"]>[1]): Promise<ActionResult> {
      const plan = planAction(call, scope.credential?.credentialRef ?? null), before = evidence;
      if (!plan) throw new TypeError("工具輸入不符合契約");
      if (!before) throw new Error("起始頁沒有畫面，不能操作");
      const { kind, params } = plan, own = actions.filter((a) => a.phase === phase);
      // 送進網頁的是原文；紀錄一律遮蔽。
      const logged = typeof params.text === "string" ? { ...params, text: scope.redact(params.text) } : params;
      let target: Target = null, prepared: Prepared | null = null, failure: { status: "failed" | "rejected" | "unknown"; code: ActionErrorCode; message: string } | null = null;
      let fatal: StopReason | null = null, stopReason: StopReason | null = null;
      const fail = (code: ActionErrorCode, status: "failed" | "rejected" | "unknown" = "failed", message = MESSAGES[code]) => { failure ??= { status, code, message }; };
      const base = {
        schemaVersion: "1.2.0" as const, actionId: `act_${randomUUID()}`, ...ids, phase, sequence: own.length + 1, modelTurn, kind, params: logged, modelReason: plan.reason === null ? null : scope.redact(plan.reason),
        url: before.url, beforeEvidenceId: before.evidenceId, startedAt: now(),
      };
      const event = (more: Pick<ActionEvent, "status" | "dispatched" | "settled" | "error" | "endedAt">, after: Evidence | null): ActionEvent => {
        const click = kind === "click" && more.dispatched && prepared?.point ? { point: prepared.point, clickCount: params.clickCount as 1 | 2, viewport: before.viewport, scroll: before.scroll, image: before.image, screenGroupId: before.screenGroupId } : null;
        const settled = more.settled && !!after, made = {
          ...base, ...more, target, click, settled, urlAfter: after?.url ?? null, afterEvidenceId: after?.evidenceId ?? null,
          stateChanged: settled ? before.progressSha256 !== after!.progressSha256 : null, sameActionKey: "", progressResult: "indeterminate", noProgressStreak: 0,
        } as ActionEvent;
        made.sameActionKey = sameActionKey(made, before);
        return Object.assign(made, replayProgress(progressSteps([...own, made], evidenceById)).at(-1));
      };
      const crashed = async (error: unknown) => {
        const reason = await engine.failure(error);
        if (reason.code === "interrupted") return fail("interrupted", prepared ? "unknown" : "failed");
        fatal = reason.code === "browser_crashed" ? "browser_crashed" : "browser_tool_failed";
        fail("browser_error", prepared ? "unknown" : "failed");
      };

      // 1. 確認目標與界線；任何一項不符就不送出。
      try {
        if (stop?.aborted) throw new Refused("interrupted");
        const ready = await step("prepare", prepare(plan, seen, (t) => { target = t; }), limits.actionTimeoutMs + engine.sampleIntervalMs * 3);
        target = ready.target;
        if (stop?.aborted) throw new Refused("interrupted");
        prepared = ready;
      } catch (error) {
        if (error instanceof Refused) {
          fail(error.code, error.rejected ? "rejected" : "failed", error.text);
          if (error.code === "stop_boundary") stopReason = "stop_boundary_reached";
        } else if (error instanceof BrowserError) await crashed(error);
        else if (current().page.isClosed() || current().leaving || /context was destroyed|detached|not attached/i.test(String(error))) fail("target_not_visible"); // 確認到一半換頁或頁框重新載入
        else throw error;
      }

      // 2. 送出一次，不重試。
      let look: Look | null = null;
      const deadline = Date.now() + (prepared?.navigation ? limits.navigationTimeoutMs : limits.actionTimeoutMs);
      try {
        if (prepared) {
          const { send, navigation, opens } = prepared as Prepared, tab = current();
          await scope.recorder.action(event({ status: "in_progress", dispatched: true, settled: false, error: null, endedAt: null }, null));
          blocked = 0;
          Object.assign(tab, { main: null, loadFailed: false, chooser: false });
          const onChooser = () => { tab.chooser = true; };
          tab.page.on("filechooser", onChooser);
          await film(async () => {
            let stopped = false;
            const work = send(() => stopped);
            work.catch(() => {});
            try {
              const outcome = await step("dispatch", Promise.race([work.then(() => "sent" as const), engine.dialogOpened(), sleep(Math.max(0, deadline - Date.now())).then(() => "late" as const)]), limits.navigationTimeoutMs + 60_000);
              if (outcome === "late") fail(navigation ? "navigation_failed" : "action_timeout", navigation ? "failed" : "unknown");
            } catch (error) {
              if (error instanceof Refused) fail(error.code);
              else if (error instanceof BrowserError || /crash|has been closed/i.test(String(error)) && !tab.page.isClosed()) await crashed(error);
              else if (navigation) { if (/Timeout/.test(String(error))) fail("navigation_failed"); } // 其餘由換頁結果判斷：被新的換頁取代、被對話框取消等不算失敗
              else if (!tab.page.isClosed()) fail("browser_error"); // 分頁因操作而關閉是正常結果
            } finally { stopped = true; }
            if (fatal || failure?.code === "interrupted") return;
            const same = opens !== undefined && view.opened === opens;
            if (!["hover", "scroll"].includes(kind)) view.opened = opens && !same ? opens : null;
            const after = await observeAfter(Math.max(deadline, Date.parse(base.startedAt) + limits.navigationTimeoutMs));
            look = after.look;
            if (!after.arrived) { fail("navigation_failed"); stopReason = "site_unreachable"; }
          });
          tab.page.off("filechooser", onChooser);
          if (look) {
            const page = (look as Look).tab;
            if (tab.chooser) { fail("browser_error", "failed", NO_UPLOAD); stopReason = "unsupported_interaction"; }
            else if (blocked) fail("origin_not_allowed");
            else if (failedPage(page) || (page.main && page.main.status >= 500)) { fail("navigation_failed"); stopReason = "site_unreachable"; }
          }
        } else if (!fatal && (failure as { code: string } | null)?.code !== "interrupted") look = await engine.look();
      } catch (error) {
        if (!(error instanceof BrowserError)) throw error;
        await crashed(error);
        look = null;
      }

      // 3. 存下操作後的畫面與結果。瀏覽器自己的錯誤頁不是網站內容，不當成證據，也不交給模型。
      const usable = look && !(look as Look).tab.page.url().startsWith("chrome-error:") ? look as Look : null;
      const saved = usable && await save(usable, phase);
      seen = usable;
      if (prepared && !saved && !failure) fail("browser_error", "unknown", NO_PICTURE);
      const settled = !!usable?.settled && !!saved, error = failure as { status: "failed" | "rejected" | "unknown"; code: ActionErrorCode; message: string } | null;
      const action = event({ status: error?.status ?? "succeeded", dispatched: !!prepared, settled, error: error && { code: error.code, message: error.message }, endedAt: now() }, saved?.evidence ?? null);
      actions.push(action);
      await scope.recorder.action(action);
      return { action, toolResult: toolResult(action, usable?.observation ?? null, settled || !usable), screenshot: saved?.screenshot ?? null, evidence: saved?.evidence ?? null, stopReason: fatal ?? stopReason };
    }

    async function waitAndObserve(): Promise<WaitResult> {
      try {
        const look = await film(async () => { await step("wait", Promise.race([sleep(WAIT_MS), engine.dialogOpened()])); return engine.look(); });
        const usable = look.tab.page.url().startsWith("chrome-error:") ? null : look, saved = usable && await save(usable, actions.at(-1)?.phase ?? "task");
        seen = usable;
        return { toolResult: toolResult(null, usable?.observation ?? null, look.settled), screenshot: saved?.screenshot ?? null, evidence: saved?.evidence ?? null, stopReason: usable ? null : "site_unreachable" };
      } catch (error) {
        if (!(error instanceof BrowserError)) throw error;
        const reason = await engine.failure(error);
        if (reason.code === "interrupted") throw reason;
        return { toolResult: { ok: false, actionStatus: null, errorCode: "browser_error", message: MESSAGES.browser_error, visibleChange: null, observation: null }, screenshot: null, evidence: null, stopReason: reason.code === "browser_crashed" ? "browser_crashed" : "browser_tool_failed" };
      }
    }

    /** 一次只做一件事；同時呼叫是程式錯誤。 */
    async function alone<T>(work: () => Promise<T>): Promise<T> {
      if (busy) throw new Error("上一個操作還沒結束");
      busy = true;
      try { return await work(); } finally { busy = false; }
    }

    // 「上一頁」不可回到前一個任務的頁面。
    let firstTab: Tab | null = null, firstEntry = 0;

    // 起始頁。沿用工作階段時，先關掉前一個任務留下的對話框與其他分頁。
    for (const tab of [...engine.tabs]) { await tab.dialog?.dismiss().catch(() => {}); tab.dialog = null; }
    for (const tab of engine.tabs.slice(0, -1)) await step("close tab", tab.page.close());
    const opened = await film(() => engine.open(scope.startUrl)), first = opened.observation ? engine.last() : null;
    const saved = first && await save(first, "task");
    seen = first;
    if (first && !first.observation.dialog) {
      firstTab = first.tab;
      firstEntry = (await step("history", (await first.tab.cdp).send("Page.getNavigationHistory"))).currentIndex;
    }
    const outside = blocked > 0 && !opened.observation;
    const access: AccessResult = { ...opened.access, finalUrl: opened.access.finalUrl && safeUrl(opened.access.finalUrl, scope.redact), ...(outside && { status: "unreachable", message: "這個網址會轉到操作範圍以外的網站。" }) };
    return {
      started: { access, evidence: saved?.evidence ?? null, observation: first?.observation ?? null, screenshot: saved?.screenshot ?? null, stopReason: ACCESS_STOP[access.status] },
      act: (call, context) => alone(() => act(call, context)), waitAndObserve: () => alone(waitAndObserve),
      actions: (phase = "task") => actions.filter((a) => a.phase === phase), evidenceById, previewLimits: () => limitsMet?.list() ?? [],
    };
  }
  return { start, close: engine.close };
}
