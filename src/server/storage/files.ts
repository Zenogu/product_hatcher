// 檔案讀寫的最底層：寫暫存檔再改名、.jsonl 只附加、路徑不得離開資料夾。
import { mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { dirname, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** 找不到就回 null；其他錯誤照常丟出。 */
export async function readIfExists(path: string): Promise<Buffer | null> {
  try { return await readFile(path); } catch (error) { if (codeOf(error) === "ENOENT") return null; throw error; }
}

/**
 * 寫到一半當掉時，原檔保持完整；殘留的 .tmp 不會被讀取，下次寫入時覆蓋。
 * 同一路徑的寫入必須由呼叫端排隊。
 */
export async function atomicWrite(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  try {
    const file = await open(temp, "w");
    try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
    for (let attempt = 1; ; attempt++) {
      // Windows 上防毒或搜尋程式可能短暫開著目標檔，稍等再試。
      try { await rename(temp, path); return; } catch (error) {
        if (attempt === 8 || !["EPERM", "EACCES", "EBUSY"].includes(codeOf(error) ?? "")) throw error;
        await sleep(attempt * 20);
      }
    }
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** 附加一行。先切掉前次中斷留下的半行，否則新的一行會接在後面而一起損壞。 */
export async function appendLine(path: string, line: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await (await open(path, "a")).close();
  const file = await open(path, "r+");
  try {
    let { size } = await file.stat();
    if (size > 0 && (await file.read(Buffer.alloc(1), 0, 1, size - 1)).buffer[0] !== 0x0a) {
      size = (await readFile(path)).lastIndexOf(0x0a) + 1;
      await file.truncate(size);
    }
    const data = Buffer.from(`${line}\n`);
    for (let done = 0; done < data.length;) done += (await file.write(data, done, data.length - done, size + done)).bytesWritten;
    await file.datasync();
  } finally { await file.close(); }
}

/** 完整的行；沒有換行結尾的最後一行視為寫到一半，忽略。 */
export async function readLines(path: string): Promise<string[]> {
  const data = await readIfExists(path);
  return data ? data.subarray(0, data.lastIndexOf(0x0a) + 1).toString("utf8").split("\n").slice(0, -1) : [];
}

/** 路徑（或它最近的上層資料夾）的真實位置必須在 root 內，擋下指到別處的捷徑資料夾。 */
export async function confine(root: string, path: string): Promise<void> {
  for (let current = path; ; current = dirname(current)) {
    try {
      const real = await realpath(current);
      if (real !== root && !real.startsWith(root + sep)) throw new Error("路徑離開資料夾");
      return;
    } catch (error) { if (codeOf(error) !== "ENOENT" || current === dirname(current)) throw error; }
  }
}
