// 讀取使用者的資料夾與修改副本。這個檔案對來源只有讀取，寫入只發生在 copyTree 建立的新資料夾。
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { validator } from "../../shared/contracts.ts";
import { hashJson, sha256 } from "../../shared/derive.ts";
import type { FileEntry, StaticSource } from "../../shared/generated/change.schema.d.ts";

/** dir 是真實路徑；only 不是 null 時，只看資料夾裡的這一個檔案。 */
export type Root = { dir: string; only: string | null };
export type Refusal = Extract<StaticSource["support"]["reasons"][number], "too_large" | "link_outside_root" | "unreadable">;
export type Scan =
  | { status: "ok"; manifest: FileEntry[]; sha256: string }
  | { status: "missing" }
  /** sha256 只用來比較前後是否相同，依檔名、大小與修改時間計算。 */
  | { status: "refused"; reasons: Refusal[]; sha256: string };

const MAX_FILES = 2000, MAX_BYTES = 100 * 1024 * 1024, MAX_FOLDERS = 20_000;
const SKIPPED = new Set([".git", "node_modules"]);
const isPath = validator("common.schema.json#/$defs/relativePath");

/** 讀到的內容和清單記錄的不同，或已經讀不到。 */
export class ChangedError extends Error {
  constructor(path: string, cause?: unknown) { super(`${path} 已改變`, { cause }); this.name = "ChangedError"; }
}

/** path 等於 dir 或在 dir 底下。Windows 不分大小寫。 */
export function isInside(dir: string, path: string): boolean {
  const rest = relative(dir, path); // Windows 版的 relative 不分大小寫；不同磁碟會回絕對路徑
  return !isAbsolute(rest) && !/^\.\.([\\/]|$)/.test(rest);
}

/** Windows 會把這些名稱當成裝置，或默默去掉結尾，複製後可能變成別的檔案。 */
export const isSafePath = (path: string): boolean =>
  isPath(path) && path.isWellFormed() && path.split("/").every((name) => !/[. ]$/.test(name) && !/^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(name));

type Found = { path: string; full: string; size: number; mtimeMs: number };

async function walk({ dir, only }: Root): Promise<{ found: Found[]; reasons: Set<Refusal> }> {
  const found: Found[] = [], reasons = new Set<Refusal>();
  let bytes = 0, folders = 0;
  const add = async (path: string, full: string) => {
    if (!isSafePath(path)) { reasons.add("unreadable"); return; }
    const { size, mtimeMs } = await stat(full);
    found.push({ path, full, size, mtimeMs });
    if ((bytes += size) > MAX_BYTES || found.length > MAX_FILES) reasons.add("too_large");
  };
  if (only !== null) { await add(only, join(dir, only)); return { found, reasons }; }

  /** chain：從根到這裡經過的真實資料夾，避免捷徑繞圈。 */
  const visit = async (folder: string, prefix: string, chain: string[]): Promise<void> => {
    if (++folders > MAX_FOLDERS) reasons.add("too_large");
    for (const item of await readdir(folder, { withFileTypes: true })) {
      if (reasons.has("too_large")) return;
      if (SKIPPED.has(item.name.toLowerCase())) continue;
      const path = prefix + item.name, full = join(folder, item.name);
      try {
        if (item.isDirectory()) { await visit(full, `${path}/`, [...chain, full]); continue; }
        if (item.isFile()) { await add(path, full); continue; }
        if (!item.isSymbolicLink()) { reasons.add("unreadable"); continue; }
        // 捷徑與 junction：先確認真正的位置在資料夾內，才讀取。
        const target = await realpath(full);
        if (!isInside(dir, target)) { reasons.add("link_outside_root"); continue; }
        if (relative(dir, target).split(/[\\/]/).some((name) => SKIPPED.has(name.toLowerCase()))) continue;
        if (!(await stat(target)).isDirectory()) await add(path, target);
        else if (!chain.some((x) => x.toLowerCase() === target.toLowerCase())) await visit(target, `${path}/`, [...chain, target]);
      } catch (error) {
        if (!(error as NodeJS.ErrnoException).code) throw error;
        reasons.add("unreadable");
      }
    }
  };
  await visit(dir, "", [dir]);
  if (new Set(found.map((f) => f.path.toLowerCase())).size !== found.length) reasons.add("unreadable"); // 只差大小寫的檔名無法照樣複製
  return { found, reasons };
}

/** 依序分批處理，避免同時開啟太多檔案。 */
async function each<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += 16) out.push(...await Promise.all(items.slice(i, i + 16).map(work)));
  return out;
}

export async function scan(root: Root): Promise<Scan> {
  let walked: Awaited<ReturnType<typeof walk>>;
  try {
    const real = await realpath(root.dir);
    // 資料夾本身被換成指向別處的捷徑
    if (real.toLowerCase() !== root.dir.toLowerCase()) return { status: "refused", reasons: ["link_outside_root"], sha256: sha256(real) };
    if (root.only !== null && !isInside(root.dir, await realpath(join(root.dir, root.only)))) return { status: "refused", reasons: ["link_outside_root"], sha256: sha256(real) };
    walked = await walk(root);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return { status: "missing" };
    if (!code) throw error;
    return { status: "refused", reasons: ["unreadable"], sha256: sha256(code) };
  }
  const { found, reasons } = walked;
  found.sort((a, b) => (a.path < b.path ? -1 : 1));
  const refused = (): Scan => ({ status: "refused", reasons: [...reasons], sha256: hashJson({ reasons: [...reasons].sort(), files: found.map((f) => [f.path, f.size, f.mtimeMs]) }) });
  if (reasons.size) return refused();
  try {
    const manifest = await each(found, async ({ path, full }): Promise<FileEntry> => {
      const data = await readFile(full);
      return { path, sha256: sha256(data), byteLength: data.length };
    });
    return { status: "ok", manifest, sha256: hashJson(manifest) };
  } catch (error) {
    if (!(error as NodeJS.ErrnoException).code) throw error;
    reasons.add("unreadable");
    return refused();
  }
}

/** 只回傳與清單完全相同的內容，所以途中被換掉的檔案或捷徑不會流出去。 */
export async function readVerified(root: Root, entry: FileEntry): Promise<Buffer> {
  let data: Buffer;
  try {
    const full = join(root.dir, entry.path);
    if (!isInside(root.dir, await realpath(full))) throw new ChangedError(entry.path);
    data = await readFile(full);
  } catch (error) { throw error instanceof ChangedError ? error : new ChangedError(entry.path, error); }
  if (sha256(data) !== entry.sha256) throw new ChangedError(entry.path);
  return data;
}

export async function readAll(root: Root, entries: readonly FileEntry[]): Promise<Map<string, Buffer>> {
  return new Map(await each(entries, async (entry) => [entry.path, await readVerified(root, entry)] as const));
}

/** to 必須還不存在；每個檔案都是新建立的，不會跟著捷徑寫到別處。 */
export async function copyTree(from: Root, manifest: readonly FileEntry[], to: string): Promise<void> {
  await mkdir(to);
  await each(manifest, async (entry) => {
    const data = await readVerified(from, entry), target = join(to, entry.path);
    if (!isInside(to, target)) throw new Error("路徑離開副本");
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data, { flag: "wx" });
  });
}

/** 寫入前再解析一次真實路徑，確認仍在副本內。 */
export async function overwrite(copy: string, path: string, data: Uint8Array): Promise<void> {
  const real = await realpath(join(copy, path));
  if (!isInside(await realpath(copy), real)) throw new Error("路徑離開副本");
  await writeFile(real, data);
}
