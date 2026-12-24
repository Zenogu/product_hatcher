// 與本機服務溝通的唯一入口。失敗一律丟出 ApiFailure，message 可直接顯示給使用者。
import type { ApiError, Code } from "../../shared/generated/error.schema.d.ts";
import type {
  ConfirmRequest, CreateCredentialRequest, CreateProjectRequest, Credential, CredentialList, PersonaSetView, Project, ProjectList, RunList, RunView, SavePersonasRequest, SaveTasksRequest, Settings, TaskSpecView, UpdateProjectRequest,
} from "../../shared/generated/api.schema.d.ts";

export const API = "/api/v1";

/** 契約的錯誤碼，加上三種只有前端才知道的情況。 */
export type FailureCode = Code | "offline" | "unreadable" | "unsupported";
type Extra = Partial<Pick<ApiError["error"], "details" | "entryCandidates">>;

const LOCAL = {
  offline: "無法連線到本機服務。請確認啟動本工具的視窗仍開著，再試一次。",
  unreadable: "本機服務的回應無法使用。請重新啟動本工具，再試一次。",
  unsupported: "目前執行的本機服務還沒有這項功能。請更新本工具並重新啟動。",
};

export class ApiFailure extends Error {
  readonly code: FailureCode;
  readonly retryable: boolean;
  readonly details: ApiError["error"]["details"];
  /** 只在 entry_html_required 出現。 */
  readonly entryCandidates: readonly string[];
  constructor(code: FailureCode, message: string, retryable: boolean, extra: Extra = {}) {
    super(message);
    this.name = "ApiFailure";
    this.code = code;
    this.retryable = retryable;
    this.details = extra.details ?? [];
    this.entryCandidates = extra.entryCandidates ?? [];
  }
}
const local = (code: keyof typeof LOCAL) => new ApiFailure(code, LOCAL[code], code !== "unsupported");

/** 使用者離開頁面等主動取消；不是錯誤，不要顯示。 */
export const isCancelled = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

function isApiError(body: unknown): body is ApiError {
  const error = (body as ApiError | null)?.error;
  return typeof error?.code === "string" && typeof error.message === "string" && typeof error.retryable === "boolean";
}

/** 請求可能已經送達，只是沒收到回覆；不能說沒有完成。 */
export const isUncertain = ({ code }: ApiFailure) => code === "offline" || code === "unreadable";

type Options = { body?: unknown; signal?: AbortSignal | undefined };

/** path 不含 /api/v1。不設逾時：有些請求要數分鐘；要取消就傳 signal。 */
export async function request<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, { body, signal }: Options = {}): Promise<T> {
  let response: Response, text: string;
  try {
    response = await fetch(API + path, {
      method,
      signal: signal ?? null,
      cache: "no-store",
      headers: { ...(method !== "GET" && { "X-UXT-Request": "1" }), ...(body !== undefined && { "Content-Type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    text = await response.text();
  } catch (error) {
    // 不保留原始錯誤，避免請求內容跟著被印出。
    throw isCancelled(error) ? error : local("offline");
  }
  if (response.status === 204) return undefined as T;

  let data: unknown = null;
  try { data = JSON.parse(text); } catch { /* 不是 JSON，下面一律當成無法使用 */ }
  if (response.ok) {
    if (data === null || typeof data !== "object") throw local("unreadable");
    return data as T;
  }
  if (!isApiError(data)) throw local("unreadable");
  const { code, message, retryable, details, entryCandidates } = data.error;
  // 網址裡沒有資料代號卻回「找不到」，表示這個端點不存在，不是資料不見了。
  if (code === "not_found" && !path.includes("_")) throw local("unsupported");
  throw new ApiFailure(code, message, retryable, { details, ...(entryCandidates && { entryCandidates }) });
}

export const getSettings = (signal?: AbortSignal) => request<Settings>("GET", "/settings", { signal });
export const setApiKey = (apiKey: string) => request<Settings>("PUT", "/settings/api-key", { body: { apiKey } });
export const deleteApiKey = () => request<Settings>("DELETE", "/settings/api-key");
export const listCredentials = (signal?: AbortSignal) => request<CredentialList>("GET", "/credentials", { signal });
export const createCredential = (body: CreateCredentialRequest) => request<Credential>("POST", "/credentials", { body });
export const deleteCredential = (credentialRef: string) => request<void>("DELETE", `/credentials/${credentialRef}`);
export const getRun = (runId: string, signal?: AbortSignal) => request<RunView>("GET", `/runs/${runId}`, { signal });

// ---- 準備階段 ----
const at = (projectId: string, rest = "") => `/projects/${projectId}${rest}`;
export const listProjects = (signal?: AbortSignal) => request<ProjectList>("GET", "/projects", { signal });
export const createProject = (body: CreateProjectRequest) => request<Project>("POST", "/projects", { body });
export const getProject = (projectId: string, signal?: AbortSignal) => request<Project>("GET", at(projectId), { signal });
export const updateProject = (projectId: string, body: UpdateProjectRequest) => request<Project>("PATCH", at(projectId), { body });
export const renameProject = (projectId: string, name: string | null) => request<Project>("PUT", at(projectId, "/name"), { body: { name } });
export const checkAccess = (projectId: string) => request<Project>("POST", at(projectId, "/access-check"));
/** checkedAt 只用來讓重新檢查後的圖片重新載入。 */
export const accessScreenshotUrl = (projectId: string, checkedAt: string) => `${API}${at(projectId, "/access-check/screenshot")}?at=${encodeURIComponent(checkedAt)}`;

export const getPersonaSet = (projectId: string, signal?: AbortSignal) => request<PersonaSetView>("GET", at(projectId, "/persona-set"), { signal });
/** baseVersion：還沒有任何版本時給 null。產生要數分鐘，請經由 jobs.ts 呼叫。 */
export const generatePersonas = (projectId: string, baseVersion: number | null) => request<PersonaSetView>("POST", at(projectId, "/persona-set/generate"), { body: { baseVersion } });
/** 草稿存檔後版本號不變，後端只比版本會讓較晚的存檔蓋掉別處的修改；所以送出前先比對內容是否仍是使用者看到的那一份。 */
async function unchanged(latest: Promise<{ contentSha256: string }>, seen: string) {
  if ((await latest).contentSha256 !== seen) throw new ApiFailure("version_conflict", "內容在其他地方改過了，請重新載入。", false);
}
/** seen：使用者看到的那一份的 contentSha256。 */
export async function savePersonas(projectId: string, seen: string, body: SavePersonasRequest): Promise<PersonaSetView> {
  await unchanged(getPersonaSet(projectId), seen);
  return request("PUT", at(projectId, "/persona-set"), { body });
}
export const confirmPersonas = (projectId: string, body: ConfirmRequest) => request<PersonaSetView>("POST", at(projectId, "/persona-set/confirm"), { body });

export const getTaskSpec = (projectId: string, signal?: AbortSignal) => request<TaskSpecView>("GET", at(projectId, "/task-spec"), { signal });
export const generateTasks = (projectId: string, baseVersion: number | null) => request<TaskSpecView>("POST", at(projectId, "/task-spec/generate"), { body: { baseVersion } });
export async function saveTasks(projectId: string, seen: string, body: SaveTasksRequest): Promise<TaskSpecView> {
  await unchanged(getTaskSpec(projectId), seen);
  return request("PUT", at(projectId, "/task-spec"), { body });
}
export const confirmTasks = (projectId: string, body: ConfirmRequest) => request<TaskSpecView>("POST", at(projectId, "/task-spec/confirm"), { body });

export const listRuns = (projectId: string, signal?: AbortSignal) => request<RunList>("GET", at(projectId, "/runs"), { signal });
