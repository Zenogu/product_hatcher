// 一個工作階段＝一個獨立的 Chromium 程序，關閉後不留下 cookie、儲存或程序。
import { spawn } from "node:child_process";
import { debuglog } from "node:util";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Dialog, type Page } from "playwright";
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import { isProductAddress } from "../../shared/derive.ts";
import { classifyAccess, classifyFailure, type AccessResult } from "./access.ts";
import { BrowserError } from "./errors.ts";
import { startGate } from "./gate.ts";
import { snapshot, VIEWPORT, type Snapshot } from "./snapshot.ts";

export type SessionOptions = {
  /** 取消時立刻關閉瀏覽器，進行中的呼叫以 interrupted 結束。 */
  signal?: AbortSignal;
  navigationTimeoutMs?: number;
  settleTimeoutMs?: number;
  /** 兩次取樣的間隔，用來判斷畫面是否穩定。 */
  sampleIntervalMs?: number;
  /** 除了 4310～4312，另外封鎖的本機埠；產品改用其他埠啟動時要傳入。 */
  blockedPorts?: readonly number[];
  /** keep（預設）：對話框留著，寫進 observation.dialog；dismiss：自動按「取消」。 */
  dialogs?: "keep" | "dismiss";
};
export type Observed = {
  observation: ModelObservation;
  /** 1280×800 的 PNG。對話框開著時瀏覽器無法截圖，此時為 null。 */
  screenshot: Buffer | null;
  /** false：等到上限時畫面仍在變動，截圖與觀察可能差一瞬間。 */
  settled: boolean;
};
/** 沒有拿到網頁（例如無法連線）時，observation 與 screenshot 都是 null。 */
export type OpenResult = { access: AccessResult; observation: ModelObservation | null; screenshot: Buffer | null; settled: boolean };
export type BrowserSession = {
  open(url: string): Promise<OpenResult>;
  /** 觀察目前分頁。每次 observationIndex 加一，elementId 重新編號。 */
  observe(): Promise<Observed>;
  /** 可重複呼叫；完成後 Chromium 程序已結束。 */
  close(): Promise<void>;
};

const LAUNCH_TIMEOUT = 30_000, STEP_TIMEOUT = 20_000, CLOSE_TIMEOUT = 5_000, CRASH_NOTICE = 5_000;
/** 原始錯誤可能含網址，只有設定 NODE_DEBUG=uxt-browser 時才印出。 */
const debug = debuglog("uxt-browser");
const REDIRECTS = [301, 302, 303, 307, 308];
const BUSY_TYPES = ["document", "script", "stylesheet", "xhr", "fetch"];

type Tab = { page: Page; cdp: Promise<CDPSession>; busy: Set<unknown>; main: { status: number; challenge: boolean } | null; dialog: Dialog | null };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// 主程序與子程序都要核對 Playwright 的執行檔路徑，所以不會碰到其他瀏覽器或重複使用的 pid。
// 結束途中 Chromium 可能又開新的子程序，因此反覆檢查到沒有為止；ThreadCount 0 是已結束、只是還列在清單上的程序。
const KILL_SCRIPT = `
Get-CimInstance Win32_Process -Filter "ProcessId=$env:UXT_PID" | Where-Object { $_.ExecutablePath -eq $env:UXT_CHROMIUM } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
foreach ($i in 1..20) {
  $left = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$env:UXT_PID" | Where-Object { $_.ExecutablePath -eq $env:UXT_CHROMIUM -and $_.ThreadCount -gt 0 })
  if ($left.Count -eq 0) { break }
  $left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 100
}`;
const run = (command: string, args: string[], env = process.env) => new Promise<void>((resolve) => {
  spawn(command, args, { stdio: "ignore", windowsHide: true, env }).on("error", () => resolve()).on("close", () => resolve());
});
const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };

/** 結束自己啟動的瀏覽器與所有子程序。children 是關閉前向瀏覽器問到的子程序；問不到（例如已經當掉）時為 null。 */
async function killBrowser(pid: number, children: number[] | null): Promise<void> {
  if (process.platform !== "win32") { if (alive(pid)) process.kill(pid, "SIGKILL"); return; }
  if (children) {
    await run("taskkill", ["/PID", String(pid), "/T", "/F"]);
    for (let i = 0; i < 20; i++) { if (![pid, ...children].some(alive)) return; await sleep(50); }
  }
  // 較慢，但能找出主程序當掉後留下、或剛才漏掉的子程序。
  await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", KILL_SCRIPT], { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, UXT_PID: String(pid), UXT_CHROMIUM: chromium.executablePath() });
}

export async function createSession(options: SessionOptions = {}): Promise<BrowserSession> {
  const { signal, navigationTimeoutMs = 30_000, settleTimeoutMs = 5_000, sampleIntervalMs = 500, dialogs = "keep" } = options;
  if (signal?.aborted) throw new BrowserError("interrupted");

  /** 工作階段結束的原因；只記最早的一個，之後的呼叫都回報它。 */
  let ended: BrowserError | null = null, rejectFatal!: (error: BrowserError) => void;
  const fatal = new Promise<never>((_, reject) => { rejectFatal = reject; });
  const fail = (error: BrowserError) => { ended ??= error; rejectFatal(error); };
  fatal.catch(() => {});

  const gate = await startGate(options.blockedPorts);
  let browser: Browser, pid: number | undefined, control: CDPSession | undefined;
  /** 取消優先於其他錯誤，例如啟動途中取消、而啟動本身也失敗。 */
  const setupError = (error: unknown) => signal?.aborted ? new BrowserError("interrupted") : error instanceof BrowserError ? error : new BrowserError("browser_tool_failed", error);
  try {
    const { ANTHROPIC_API_KEY: _omitted, ...env } = process.env; // 瀏覽器程序不需要金鑰
    browser = await chromium.launch({
      channel: "chromium", timeout: LAUNCH_TIMEOUT, env: env as Record<string, string>, proxy: { server: gate.server },
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, // 停止服務由 main.ts 決定
      ignoreDefaultArgs: ["--disable-popup-blocking"], // 和一般瀏覽器一樣，擋下不是使用者觸發的彈出視窗
      args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
  } catch (error) {
    gate.close();
    throw setupError(error);
  }

  let ready = false, closing: Promise<void> | null = null, watch: NodeJS.Timeout | undefined;
  const running = () => pid !== undefined && alive(pid);
  const processes = async () => (await control!.send("SystemInfo.getProcessInfo")).processInfo;
  const close = () => closing ??= (async () => {
    clearInterval(watch);
    signal?.removeEventListener("abort", abort);
    fail(new BrowserError("interrupted"));
    // Chromium 正常關閉在忙碌的電腦上可能要 10 秒以上；設定檔本來就用完即丟，所以直接結束程序。
    if (pid !== undefined) {
      // 還在啟動時會陸續開新的子程序，問到的清單可能不完整，所以改用較慢但完整的方式。
      const children = ready && running() && browser.isConnected() ? await Promise.race([processes().then((list) => list.map((p) => p.id), () => null), sleep(1_000).then(() => null)]) : null;
      await killBrowser(pid, children);
    }
    // 之後 Playwright 會刪除暫存設定檔。程序已經結束，就不必等它。
    const cleaned = browser.close().catch(() => {});
    if (running() || pid === undefined) await Promise.race([cleaned, sleep(CLOSE_TIMEOUT)]);
    gate.close();
  })();
  const abort = () => { fail(new BrowserError("interrupted")); void close(); };
  browser.on("disconnected", () => { if (!closing) fail(new BrowserError("browser_crashed")); });

  /** 每一步都有時間上限，並在當掉或取消時立刻結束。 */
  async function step<T>(name: string, work: Promise<T>, ms = STEP_TIMEOUT): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new BrowserError("browser_tool_failed", new Error(`timeout: ${name}`))), ms); });
    try { return await Promise.race([work, fatal, late]); } finally { clearTimeout(timer); }
  }

  /** 當掉時，頁面的錯誤常比通知先到（忙碌時實測晚 4.6 秒）；只在已經失敗時稍等，才不會誤報成一般操作失敗。 */
  async function failure(error: unknown): Promise<BrowserError> {
    if (error instanceof BrowserError && error.code !== "browser_tool_failed") return error;
    try { await step("wait", sleep(CRASH_NOTICE)); } catch (reason) { return reason as BrowserError; }
    return error instanceof BrowserError ? error : new BrowserError("browser_tool_failed", error);
  }

  const tabs: Tab[] = [];
  let context: BrowserContext, wakeOnDialog: (() => void) | null = null, index = 0;

  function track(page: Page): void {
    const tab: Tab = { page, cdp: context.newCDPSession(page), busy: new Set(), main: null, dialog: null };
    tab.cdp.catch(() => {});
    tabs.push(tab);
    page.on("close", () => { tabs.splice(tabs.indexOf(tab), 1); });
    page.on("crash", () => fail(new BrowserError("browser_crashed")));
    page.on("dialog", (dialog) => {
      if (dialogs === "dismiss") return void dialog.dismiss().catch(() => {});
      tab.dialog = dialog;
      wakeOnDialog?.();
    });
    page.on("request", (r) => { if (BUSY_TYPES.includes(r.resourceType())) tab.busy.add(r); });
    page.on("requestfailed", (r) => tab.busy.delete(r));
    page.on("requestfinished", (r) => tab.busy.delete(r));
    page.on("response", (r) => {
      if (!r.request().isNavigationRequest() || r.frame() !== page.mainFrame() || REDIRECTS.includes(r.status())) return;
      tab.main = { status: r.status(), challenge: r.headers()["cf-mitigated"] === "challenge" };
    });
  }

  try {
    // 先取得 pid 才處理取消，否則啟動途中取消時無法確實結束程序。
    control = await step("browser info", browser.newBrowserCDPSession(), LAUNCH_TIMEOUT);
    pid = (await step("browser info", processes(), LAUNCH_TIMEOUT)).find((p) => p.type === "browser")?.id;
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    // 程序已經消失時，Playwright 的斷線通知可能晚十幾秒才到，所以自己查。
    watch = setInterval(() => { if (!running()) { clearInterval(watch); fail(new BrowserError("browser_crashed")); } }, 500).unref();
    context = await step("new context", browser.newContext({
      viewport: { width: VIEWPORT.width, height: VIEWPORT.height }, deviceScaleFactor: VIEWPORT.deviceScaleFactor,
      colorScheme: "light", locale: "zh-TW", timezoneId: "Asia/Taipei", acceptDownloads: false,
    }), LAUNCH_TIMEOUT);
    await step("permissions", context.grantPermissions([]), LAUNCH_TIMEOUT); // 定位、通知、相機等一律拒絕
    context.on("page", track);
    await step("new page", context.newPage(), LAUNCH_TIMEOUT);
    ready = true;
  } catch (error) {
    await close();
    throw setupError(error);
  }

  /** 最後開啟的分頁就是目前分頁。 */
  const current = (): Tab => { const tab = tabs.at(-1); if (!tab) throw ended ?? new BrowserError("browser_tool_failed"); return tab; };
  const dialogOpened = () => new Promise<"dialog">((resolve) => { wakeOnDialog = () => resolve("dialog"); if (tabs.at(-1)?.dialog) resolve("dialog"); });

  async function settle(tab: Tab): Promise<{ snap: Snapshot; screenshot: Buffer; settled: boolean }> {
    const deadline = Date.now() + settleTimeoutMs;
    let previous: string | null = null, failures = 0;
    for (;;) {
      try {
        let snap = await step("collect", snapshot(tab.page));
        const stable = snap.key === previous, expired = Date.now() >= deadline;
        if (expired || (stable && snap.loaded && tab.busy.size === 0)) {
          // 截圖前後的狀態相同，才能說截圖與觀察是同一個畫面。
          const { data } = await step("screenshot", (await tab.cdp).send("Page.captureScreenshot", { format: "png" }));
          const after = await step("collect again", snapshot(tab.page)), same = after.key === snap.key;
          if (same || expired) return { snap: after, screenshot: Buffer.from(data, "base64"), settled: same && stable };
          snap = after;
        }
        previous = snap.key;
      } catch (error) {
        // 觀察到一半換頁，舊頁面的內容會失效；等新頁面再試。
        if (error instanceof BrowserError || tab.page.isClosed() || ++failures > 20) throw error;
        previous = null;
        await step("wait", sleep(200));
        continue;
      }
      await step("wait", sleep(Math.max(0, Math.min(sampleIntervalMs, deadline - Date.now()))));
    }
  }

  async function look(): Promise<Observed & { snap: Snapshot | null; tab: Tab }> {
    for (let switched = 0; ; switched++) {
      const tab = current();
      let result: Awaited<ReturnType<typeof settle>> | "dialog";
      try {
        const work = settle(tab);
        work.catch(() => {});
        result = tab.dialog ? "dialog" : await Promise.race([work, dialogOpened()]);
      } catch (error) {
        if (tabs.length && current() !== tab && switched < 5) continue; // 分頁關閉或被新分頁取代
        throw await failure(error);
      }
      if (current() !== tab && switched < 5) continue;
      const openTabs = tabs.length, observationIndex = ++index;
      if (result === "dialog") {
        // 對話框開著時，頁面停住、無法讀取或操作，所以不列出後方內容。
        const { dialog } = tab;
        const kind = (dialog?.type() ?? "alert") as NonNullable<ModelObservation["dialog"]>["kind"];
        return {
          tab, snap: null, screenshot: null, settled: true,
          observation: { observationIndex, viewport: VIEWPORT, scroll: { x: 0, y: 0 }, canScroll: { up: false, down: false, left: false, right: false }, elements: [], visibleText: "", visibleTextTruncated: false, dialog: { kind, message: (dialog?.message() ?? "").slice(0, 4000) }, openTabs },
        };
      }
      return { tab, snap: result.snap, screenshot: result.screenshot, settled: result.settled, observation: { observationIndex, viewport: VIEWPORT, ...result.snap.content, dialog: null, openTabs } };
    }
  }

  return {
    async open(url) {
      let target: URL;
      try { target = new URL(url); } catch (error) { throw new BrowserError("url_not_allowed", error); }
      if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || isProductAddress(target.href)) throw new BrowserError("url_not_allowed");
      const checkedAt = () => new Date().toISOString();
      const nothing = (error: unknown): OpenResult => {
        debug("no page: %s", error);
        return { access: { ...classifyFailure(error), checkedAt: checkedAt(), finalUrl: null }, observation: null, screenshot: null, settled: true };
      };

      const start = current();
      start.main = null;
      try {
        const visit = start.page.goto(target.href, { waitUntil: "domcontentloaded", timeout: navigationTimeoutMs });
        visit.catch(() => {});
        await step("goto", Promise.race([visit, dialogOpened()]), navigationTimeoutMs + STEP_TIMEOUT);
      } catch (error) {
        if (error instanceof BrowserError) throw await failure(error);
        if (/crash|has been closed/i.test(String(error))) throw await failure(error);
        // 網頁自己立刻轉到別頁時，第一次換頁會被中斷，但新頁面仍會開啟。
        if (!/interrupted by another navigation/.test(String(error))) {
          // 換頁被中止可能是網站沒有回傳網頁，也可能是瀏覽器當掉；先排除當掉，才能說是網站的問題。
          const known = /net::ERR_(?!ABORTED|FAILED)|Download is starting|Timeout \d+ms/.test(String(error));
          const reason = known ? null : await failure(error);
          if (reason && (reason.code !== "browser_tool_failed" || !/net::ERR_/.test(String(error)))) throw reason;
          return nothing(error);
        }
      }

      const { tab, snap, ...seen } = await look();
      const finalUrl = tab.page.url();
      if (!/^https?:/.test(finalUrl)) return nothing(`stopped at ${finalUrl}, tabs ${tabs.length}`); // 後續轉址失敗，停在瀏覽器的錯誤頁
      const verdict = classifyAccess({
        requestedUrl: target.href, finalUrl, httpStatus: tab.main?.status ?? null, challengeHeader: tab.main?.challenge ?? false,
        observation: seen.observation, frameUrls: snap?.frameUrls ?? [], newPassword: snap?.newPassword ?? false,
      });
      return { access: { ...verdict, checkedAt: checkedAt(), finalUrl: finalUrl.length <= 4096 ? finalUrl : null }, ...seen };
    },
    async observe() {
      const { observation, screenshot, settled } = await look();
      return { observation, screenshot, settled };
    },
    close,
  };
}
