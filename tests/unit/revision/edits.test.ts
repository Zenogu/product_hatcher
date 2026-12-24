import { expect, test } from "vitest";
import { applyEdits, forModel, RevisionFailure, type PlanItem } from "../../../src/server/revision/edits.ts";

const item = (planItemId: string, files: string[], over: Partial<PlanItem> = {}) =>
  ({ planItemId, included: true, issueIds: ["iss_1"], purpose: `目的 ${planItemId}`, files, approach: "做法", causeStatus: "not_confirmed", expectedEffect: "效果", tradeoffs: "無", ...over }) as PlanItem;
const A = item("pit_a", ["a.js"]), B = item("pit_b", ["b.css", "a.js"]);
const edit = (planItemId: string, path: string, oldText: string, newText: string) => ({ planItemId, path, oldText, newText });
const files = new Map([["a.js", "one two\nthree\n"], ["b.css", "x{color:red}"]]);
function failure(work: () => unknown): RevisionFailure {
  try { work(); } catch (error) { if (error instanceof RevisionFailure) return error; throw error; }
  throw new Error("應該失敗");
}

test("依序逐筆套用：後面的修改以前面完成後的內容為準，並記錄各檔屬於哪些項目", () => {
  const out = applyEdits([A, B], files, [edit("pit_a", "a.js", "one", "first"), edit("pit_b", "a.js", "first two", "$& $1"), edit("pit_b", "b.css", "red", "blue")]);
  expect(Object.fromEntries(out)).toEqual({ "a.js": { text: "$& $1\nthree\n", planItemIds: ["pit_a", "pit_b"] }, "b.css": { text: "x{color:blue}", planItemIds: ["pit_b"] } });
  expect(files.get("a.js")).toBe("one two\nthree\n");
});

test("原文找不到、是空的或出現不只一次（含重疊）就失敗", () => {
  for (const old of ["four", "", "e"]) expect(failure(() => applyEdits([A], files, [edit("pit_a", "a.js", old, "x")])).code).toBe("check_failed");
  expect(failure(() => applyEdits([A], new Map([["a.js", "aaa"]]), [edit("pit_a", "a.js", "aa", "b")])).message).toContain("不只一次");
});

test("沒有確認的項目、不在該項目內的檔案、清單外的路徑，一律拒絕", () => {
  const bad = [edit("pit_x", "a.js", "one", "1"), edit("pit_a", "b.css", "red", "blue"), edit("pit_a", "../a.js", "one", "1"), edit("pit_a", "A.js", "one", "1"), edit("pit_a", "a.js::$DATA", "one", "1")];
  for (const x of bad) expect(failure(() => applyEdits([A], files, [x])).code).toBe("outside_confirmed_scope");
});

test("任何已選項目沒有真的改到內容，整次失敗", () => {
  const change = edit("pit_a", "a.js", "one", "1");
  expect(failure(() => applyEdits([A, B], files, [change])).message).toContain("目的 pit_b");
  expect(failure(() => applyEdits([A], files, [])).code).toBe("check_failed");
  expect(failure(() => applyEdits([A], files, [edit("pit_a", "a.js", "one", "one")])).code).toBe("check_failed");
  expect(failure(() => applyEdits([A], files, [change, edit("pit_a", "a.js", "1 two", "one two")])).code).toBe("check_failed");
});

test("計畫沒有寫明的外部網址不可加入；原本就有或計畫寫明的可以", () => {
  for (const text of ["fetch('https://evil.example/x')", "import '//evil.example/t.js'", "new WebSocket(\"wss://evil.example\")"])
    expect(failure(() => applyEdits([A], files, [edit("pit_a", "a.js", "one", text)])).code).toBe("outside_confirmed_scope");
  expect(applyEdits([item("pit_a", ["a.js"], { approach: "連到 https://ok.example/help" })], files, [edit("pit_a", "a.js", "one", "'https://ok.example/help'")]).size).toBe(1);
  expect(applyEdits([A], new Map([["a.js", "go('https://ok.example/a') // one"]]), [edit("pit_a", "a.js", "/a'", "/b' + 'https://ok.example'")]).size).toBe(1);
  expect(applyEdits([A], files, [edit("pit_a", "a.js", "three", "three // 說明")]).size).toBe(1);
});

test("Windows 換行：模型看到一般換行，寫回時還原；混用換行與 BOM 原樣保留", () => {
  const crlf = "\ufeffa {\r\n  b\r\n}\r\n", mixed = "a\r\nb\nc";
  expect(forModel(crlf)).toBe("\ufeffa {\n  b\n}\n");
  expect(forModel(mixed)).toBe(mixed);
  for (const old of ["a {\n  b", "a {\r\n  b"])
    expect(applyEdits([A], new Map([["a.js", crlf]]), [edit("pit_a", "a.js", old, "a {\n  c\n  d")]).get("a.js")!.text).toBe("\ufeffa {\r\n  c\r\n  d\r\n}\r\n");
  expect(applyEdits([A], new Map([["a.js", mixed]]), [edit("pit_a", "a.js", "b\nc", "d")]).get("a.js")!.text).toBe("a\r\nd");
});
