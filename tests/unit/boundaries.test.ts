// 前端不得引用後端或 Node 模組；後端的 browser 不得引用 model、prep、runner（docs/architecture/directories.md）。
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

const ROOT = new URL("../../", import.meta.url);
function imports(dir: string): string[] {
  return readdirSync(new URL(dir, ROOT), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => importsOf(`${dir}${f}`));
}
const importsOf = (file: string) => [...readFileSync(new URL(file, ROOT), "utf8").matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)].map((m) => `${file} → ${m[1]}`);

test("前端與報告不引用後端、Node 模組或 derive.ts", () => {
  const all = [...imports("src/web/"), ...imports("src/report/"), ...importsOf("src/shared/chart-data.ts")];
  expect(all.length).toBeGreaterThan(5);
  expect(all.filter((x) => /→ (node:|.*\/server\/|.*\/(derive|contracts)\.ts)/.test(x))).toEqual([]);
});

test("browser 不引用 model、prep、runner", () => {
  expect(imports("src/server/browser/").filter((x) => /→ \.\.\/(model|prep|runner)\//.test(x))).toEqual([]);
});
