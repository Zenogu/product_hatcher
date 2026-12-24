import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { ApiFailure } from "../../../src/web/api/client.ts";
import { CHECK, diffLines, FAILURE, issueNumbers, limitLabel, NOT_CAPTURED, originalText, planProblem, UNSUPPORTED } from "../../../src/web/pages/change-text.ts";

test("差異：內容本身以加減號開頭、CRLF、檔尾沒有換行都照實顯示", () => {
  const text = "--- a/a.js\n+++ b/a.js\n@@ -3,2 +4,3 @@\n same\r\n--- old\n+++ new\n+<b>\n\\ No newline at end of file\n@@ -9 +11 @@\n-x\n+y\n";
  expect(diffLines(text)).toEqual([
    { kind: "place", text: "第 4 行" }, { kind: "same", text: "same" }, { kind: "removed", text: "-- old" }, { kind: "added", text: "++ new" }, { kind: "added", text: "<b>" }, { kind: "note", text: "檔案最後沒有換行" },
    { kind: "place", text: "第 11 行" }, { kind: "removed", text: "x" }, { kind: "added", text: "y" },
  ]);
});

test("沒有核對過原始檔時，不說沒有改變", () => {
  const text = (before: string | null, after: string | null) => originalText({ originalManifestSha256Before: before, originalManifestSha256After: after });
  expect(text("a", "a")).toBe("你的原始檔沒有改變。");
  for (const other of [text("a", null), text(null, null), text("a", "b")]) expect(other).not.toContain("沒有改變");
  expect(text("a", "b")).toContain("被其他程式改過");
});

test("問題編號與報告相同：依等級，同級維持順序", () => {
  const issue = (issueId: string, severity: string) => ({ issueId, severity, title: issueId }) as never;
  const numbers = issueNumbers([issue("a", "minor"), issue("b", "blocker"), issue("c", "minor"), issue("d", "major")]);
  expect([...numbers].map(([id, { number }]) => `${id}${number}`)).toEqual(["b1", "d2", "a3", "c4"]);
});

test("契約裡的每個代碼都有說明", () => {
  const { $defs } = JSON.parse(readFileSync(new URL("../../../contracts/schemas/change.schema.json", import.meta.url), "utf8"));
  const enums: string[][] = [];
  JSON.stringify($defs, (_, value) => { if (Array.isArray(value?.enum)) enums.push(value.enum); return value; });
  for (const labels of [UNSUPPORTED, NOT_CAPTURED, FAILURE, CHECK]) expect(enums.some((e) => [...e].sort().join() === Object.keys(labels).sort().join()), Object.keys(labels).join()).toBe(true);
  expect(limitLabel("site_link")).toContain("正式網址");
});

test("產生計畫失敗：連線中斷時不說沒有產生；其他都說明沒有產生", () => {
  const problem = (code: string) => planProblem(new ApiFailure(code as never, "原因", true));
  expect(problem("offline").title).toContain("不確定");
  for (const code of ["model_output_invalid", "model_quota_exceeded", "model_unavailable", "api_key_missing", "api_key_rejected", "source_changed", "validation_failed", "storage_failed"]) expect(problem(code).title, code).toContain("沒有產生");
});
