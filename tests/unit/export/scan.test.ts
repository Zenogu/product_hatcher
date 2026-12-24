import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { localPathFinder, scan } from "../../../src/server/export/scan.ts";
import { createRedactor } from "../../../src/server/secrets/redact.ts";
import { example } from "../report/fixtures.ts";

const KEY = "local-key-0001", USER = "測試 帳號@example.test", PASSWORD = `p"a\\s/s&密`;
const hasPath = localPathFinder(["D:\\UXT 資料\\data"]), redact = createRedactor([KEY, USER, PASSWORD]);
const found = (text: string) => scan({ analysis: { message: text } }, redact, hasPath).map((p) => p.path);

describe("機密", () => {
  for (const value of [KEY, USER, PASSWORD]) for (const [form, text] of Object.entries({
    原文: value, 網址編碼: encodeURIComponent(value), 小寫網址編碼: encodeURIComponent(value).replace(/%../g, (x) => x.toLowerCase()),
    表單編碼: encodeURIComponent(value).replaceAll("%20", "+"), JSON跳脫: JSON.stringify(value).slice(1, -1), 全部編碼: [...Buffer.from(value)].map((b) => `%${b.toString(16).padStart(2, "0")}`).join(""),
  })) test(`${form}：${value}`, () => expect(found(`前面${text}後面`)).toEqual(["/analysis/message"]));

  test("沒有存過的 Claude 金鑰也擋下", () => expect(found("x sk-ant-api03-abc y")).toHaveLength(1));

  test("說明只寫位置，不重複機密內容", () => {
    const problems = scan({ evidence: [{ visibleText: `登入 ${PASSWORD}` }] }, redact, hasPath);
    expect(problems).toEqual([{ path: "/evidence/0/visibleText", message: "畫面紀錄（/evidence/0/visibleText）含有金鑰、測試帳號或密碼，所以沒有匯出。" }]);
  });

  test("短帳號碰巧出現在代號、雜湊或固定文字裡不算，出現在內容裡才算", () => {
    const short = createRedactor(["user", "a1b"]), data = { run: { runId: "run_full", stopReason: "user_stopped", snapshotSha256: "a1b".padEnd(64, "0") } };
    expect(scan(data, short, hasPath)).toEqual([]);
    expect(scan({ run: { runId: "a1b" }, actions: [{ modelReason: "以 user 登入" }] }, short, hasPath).map((p) => p.path)).toEqual(["/run/runId", "/actions/0/modelReason"]);
  });

  test("已遮蔽的文字與正常報告不會被擋", () => {
    expect(found("[已遮蔽] 100% 完成 %E4%zz")).toEqual([]);
    for (const name of ["run_full", "run_stopped", "run_revised"] as const) expect(scan(example(name), redact, hasPath)).toEqual([]);
  });
});

test("本機路徑：各種寫法都擋下，網站上的一般網址與路徑不擋", () => {
  const home = homedir();
  for (const text of [`在 ${join(home, "x.txt")}`, home.replaceAll("\\", "\\\\"), home.replaceAll("\\", "/").toUpperCase(), encodeURIComponent(home), "d:/uxt 資料/DATA/runs", "C:\\Users\\someone\\a.png", "file:///E:/work/a.html"])
    expect(found(text), text).toEqual(["/analysis/message"]);
  for (const text of ["https://example.test/c/users/1", "http://127.0.0.1:4173/home/me", "安裝到 C:\\Program Files\\App", "比例 1:2/users/3", "file 說明"]) expect(found(text), text).toEqual([]);
});
