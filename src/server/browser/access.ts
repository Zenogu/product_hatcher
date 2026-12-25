// 依「畫面與主文件的回應」判斷能不能開始測試。只看主文件，不看子資源。
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import type { Project } from "../../shared/generated/project.schema.d.ts";

/** 契約 Project.accessCheck，少了 screenshotPath：存檔位置由呼叫端決定。 */
export type AccessResult = Omit<NonNullable<Project["accessCheck"]>, "screenshotPath">;
export type AccessStatus = AccessResult["status"];
type Verdict = Pick<AccessResult, "status" | "message">;

export type AccessSignals = {
  requestedUrl: string;
  finalUrl: string;
  httpStatus: number | null;
  /** 回應帶有明確的真人驗證標頭。 */
  challengeHeader: boolean;
  observation: Pick<ModelObservation, "elements" | "visibleText">;
  /** 看得見的 iframe 網址。 */
  frameUrls: string[];
  /** 有「設定新密碼」的欄位，代表註冊而不是登入。 */
  newPassword: boolean;
};

const CHALLENGE_FRAME = /challenges\.cloudflare\.com|\/cdn-cgi\/challenge-platform|\/recaptcha\/|hcaptcha\.com|arkoselabs\.com|geo\.captcha-delivery\.com/i;
const CHALLENGE_TEXT = /(verify|confirm|checking|prove).{0,30}(you are|you're|if you are|if the site).{0,20}(human|robot|secure)|i'?m not a robot|unusual traffic|(確認|驗證|證明)(您|你)?(是|為|不是)(真人|人類|機器人)|(我|您|你)不是機器人|(真人|人機)驗證/i;
const LOGIN_PATH = /(^|[/._-])(log-?in|sign-?in|sso|auth|oauth2?|authorize|session\/new)([/._-]|$)/i;
/** 整頁幾乎只有這件事，才算被擋住；一般頁面附帶的登入框或驗證框不算。 */
const SHORT_PAGE = 400;

export function classifyAccess(s: AccessSignals): Verdict {
  const { visibleText, elements } = s.observation, short = visibleText.length <= SHORT_PAGE;
  const status = s.httpStatus ?? 200, failed = status >= 400;
  if (s.challengeHeader || ((short || failed) && (CHALLENGE_TEXT.test(visibleText) || (s.frameUrls.some((u) => CHALLENGE_FRAME.test(u)) && (failed || !elements.some((e) => e.role === "textbox" || e.role === "password")))))) {
    return { status: "human_verification_required", message: "網站要求真人驗證，工具不會繞過。" };
  }
  if (status === 401) return { status: "login_required", message: "網站需要登入。" };
  if (status === 403 || status === 451) return { status: "access_denied", message: "網站拒絕存取。" };
  if (status === 429) return { status: "access_denied", message: "網站暫時拒絕存取，因為短時間內的連線太多。" };
  if (status === 404 || status === 410) return { status: "unreachable", message: "網站上找不到這個頁面。" };
  if (status >= 500) return { status: "unreachable", message: `網站本身發生錯誤（${status}）。` };
  if (failed) return { status: "unreachable", message: `網站無法提供這個頁面（${status}）。` };

  const to = new URL(s.finalUrl), from = new URL(s.requestedUrl);
  const redirectedToLogin = (to.origin !== from.origin || to.pathname !== from.pathname) && (LOGIN_PATH.test(to.pathname) || /^(login|signin|auth|sso|accounts?)\./i.test(to.hostname));
  const passwords = elements.filter((e) => e.role === "password").length;
  const loginForm = passwords === 1 && !s.newPassword && short;
  if (loginForm || (redirectedToLogin && elements.some((e) => e.role === "textbox" || e.role === "password"))) return { status: "login_required", message: "網站需要登入。" };
  return { status: "reachable", message: "可以開啟。" };
}

/** 太久沒有回應，和連不上等其他失敗不同。 */
export const isTimeout = (error: unknown): boolean => error instanceof Error && /TimeoutError|ERR_TIMED_OUT/.test(`${error.name} ${error.message}`);

/** 沒有拿到頁面時的 Chromium 錯誤。訊息不帶原始錯誤內容。 */
export function classifyFailure(error: unknown): Verdict {
  const text = error instanceof Error ? `${error.name} ${error.message}` : "";
  if (/ERR_INVALID_AUTH_CREDENTIALS|ERR_UNSUPPORTED_AUTH_SCHEME|ERR_MISSING_AUTH_CREDENTIALS/.test(text)) return { status: "login_required", message: "網站需要登入。" };
  const message = /Download is starting/.test(text) ? "這個網址是下載檔案，不是網頁。"
    : isTimeout(error) ? "網站太久沒有回應。"
    : /ERR_CERT|ERR_SSL/.test(text) ? "網站的安全憑證有問題，無法安全連線。"
    : /ERR_TOO_MANY_REDIRECTS/.test(text) ? "網站不斷轉址，無法開啟。"
    : "無法連線到這個網址。";
  return { status: "unreachable", message };
}
