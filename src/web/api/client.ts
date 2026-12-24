import type { Settings } from "../../shared/generated/api.schema.d.ts";
import type { ApiError } from "../../shared/generated/error.schema.d.ts";

const OFFLINE = "無法連線到本機服務。請確認啟動本工具的視窗仍開著，再試一次。";

/** 失敗時丟出的 Error，message 可直接顯示給使用者。 */
async function get<T>(path: string): Promise<T> {
  let response: Response;
  try { response = await fetch(`/api/v1${path}`); } catch { throw new Error(OFFLINE); }
  const body: unknown = await response.json().catch(() => null);
  if (response.ok && body) return body as T;
  throw new Error((body as ApiError | null)?.error.message ?? OFFLINE);
}

export const getSettings = () => get<Settings>("/settings");
