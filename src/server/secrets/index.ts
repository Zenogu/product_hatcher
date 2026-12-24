// 金鑰與測試帳號（ADR-0003）。放在 data/ 以外的資料夾，以 DPAPI 加密；明文只留在這個程序的記憶體。
import { randomUUID } from "node:crypto";
import { access, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { validator } from "../../shared/contracts.ts";
import type { Credential, Settings } from "../../shared/generated/api.schema.d.ts";
import { ApiError } from "../errors.ts";
import { atomicWrite, readIfExists } from "../storage/index.ts";
import { protect, unprotect } from "./dpapi.ts";
import { createRedactor } from "./redact.ts";

export type Login = { username: string; password: string };
type CredentialFile = Credential & { encrypted: string };

const environmentKey = () => process.env.ANTHROPIC_API_KEY?.trim() || null;
const isRef = validator<string>("common.schema.json#/$defs/credentialRef");
const isCredential = validator<Credential>("api.schema.json#/$defs/credential");

export type Secrets = ReturnType<typeof createSecrets>;

export function createSecrets(dir: string) {
  const keyPath = join(dir, "api-key.json"), credentialDir = join(dir, "credentials");
  const credentialPath = (ref: string) => join(credentialDir, `${ref}.json`);
  // 解密要啟動 PowerShell（約 1 秒），所以每個檔案只解一次。值為 null 表示無法解密。
  const plain = new Map<string, string | null>();
  let last: Promise<unknown> = Promise.resolve();

  /** 依序執行，避免同時儲存與移除時順序錯亂；檔案錯誤統一為 storage_failed。 */
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(work).catch((error: NodeJS.ErrnoException) => { throw error.code && !(error instanceof ApiError) ? new ApiError("storage_failed", { cause: error }) : error; });
    last = result.catch(() => {});
    return result;
  }
  async function readJson<T>(path: string): Promise<T | null> {
    const data = await readIfExists(path);
    try { return data && JSON.parse(data.toString("utf8")) as T; } catch { return null; }
  }
  async function decrypt(path: string): Promise<string | null> {
    const known = plain.get(path);
    if (known !== undefined) return known;
    const encrypted = (await readJson<{ encrypted?: unknown }>(path))?.encrypted;
    if (typeof encrypted !== "string") return null;
    const value = await unprotect(encrypted);
    plain.set(path, value);
    return value;
  }
  async function encryptTo(path: string, value: string, extra: object = {}): Promise<void> {
    await atomicWrite(path, `${JSON.stringify({ ...extra, encrypted: await protect(value) })}\n`);
    plain.set(path, value);
  }
  async function remove(path: string): Promise<void> {
    await rm(path, { force: true });
    plain.delete(path);
  }
  async function credentials(): Promise<Credential[]> {
    const names = await readdir(credentialDir).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
    const found = await Promise.all(names.filter((n) => n.endsWith(".json") && isRef(n.slice(0, -5))).map((n) => readJson<CredentialFile>(join(credentialDir, n))));
    return found.flatMap((f) => {
      const item = f && { credentialRef: f.credentialRef, label: f.label };
      return item && isCredential(item) ? [item] : [];
    }).sort((a, b) => a.label.localeCompare(b.label, "zh-Hant") || a.credentialRef.localeCompare(b.credentialRef));
  }

  return {
    /** 環境變數優先；都沒有或無法解密時回 null。只交給 model/ 使用。 */
    apiKey: async (): Promise<string | null> => environmentKey() ?? enqueue(() => decrypt(keyPath)),
    apiKeySource: async (): Promise<Settings["apiKeySource"]> => {
      if (environmentKey()) return "environment";
      return enqueue(async () => {
        try { return await decrypt(keyPath) ? "local_store" : null; }
        catch { return await access(keyPath).then(() => "local_store" as const, () => null); } // 暫時無法解密，不代表沒有設定
      });
    },
    saveApiKey: (key: string): Promise<void> => enqueue(() => encryptTo(keyPath, key)),
    /** 只移除本機保存的金鑰；環境變數由使用者自己管理。 */
    deleteApiKey: (): Promise<void> => enqueue(() => remove(keyPath)),

    listCredentials: (): Promise<Credential[]> => enqueue(credentials),
    createCredential: (label: string, { username, password }: Login): Promise<Credential> => enqueue(async () => {
      const credential = { credentialRef: `cred_${randomUUID()}`, label };
      await encryptTo(credentialPath(credential.credentialRef), JSON.stringify({ username, password }), credential);
      return credential;
    }),
    /** 執行器填入登入欄位時才呼叫；不存在或無法解密時回 null。結果不可進入模型、事件或日誌。 */
    login: async (credentialRef: string): Promise<Login | null> => {
      if (!isRef(credentialRef)) return null;
      const value = await enqueue(() => decrypt(credentialPath(credentialRef)));
      return value ? JSON.parse(value) as Login : null;
    },
    /** 沒有這個帳號時回 false。 */
    deleteCredential: async (credentialRef: string): Promise<boolean> => {
      if (!isRef(credentialRef)) return false;
      return enqueue(async () => {
        const path = credentialPath(credentialRef), exists = await readIfExists(path) !== null;
        if (exists) await remove(path);
        return exists;
      });
    },
    /** 取得遮蔽函式，涵蓋目前的金鑰與全部測試帳號。帳號有增減後要重新取得。 */
    redactor: (): Promise<(text: string) => string> => enqueue(async () => {
      const values = [environmentKey(), await decrypt(keyPath)];
      for (const { credentialRef } of await credentials()) {
        const value = await decrypt(credentialPath(credentialRef));
        if (value) values.push(...Object.values(JSON.parse(value) as Login));
      }
      return createRedactor(values.filter((v) => v !== null));
    }),
  };
}
