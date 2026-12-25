import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { parse } from "parse5";
import { expect, test } from "vitest";
import { reportHtml, zip } from "../../../src/server/export/package.ts";
import { ATTACK } from "../report/fixtures.ts";

const bundle = { script: `const a="</script><!--<script>",b=/<!--/u;`, style: `p::after{content:"</style>"}` };
type Node = { nodeName: string; tagName?: string; attrs?: { name: string; value: string }[]; value?: string; childNodes?: Node[] };
const all = (node: Node): Node[] => [node, ...(node.childNodes ?? []).flatMap(all)];
const text = (node: Node) => node.childNodes?.[0]?.value ?? "";

test("外來文字不能結束 script 或變成 HTML，解析後與原資料完全相同", () => {
  const json = JSON.stringify({ a: ATTACK, b: "<!--<script>", c: "]]>\u2028&lt;$&$1", "</script>": 1 });
  const nodes = all(parse(reportHtml(json, bundle)) as Node), scripts = nodes.filter((n) => n.tagName === "script");
  expect(scripts).toHaveLength(2);
  expect(nodes.filter((n) => ["img", "b"].includes(n.tagName ?? ""))).toEqual([]);
  expect(text(scripts[0]!)).not.toContain("<");
  expect(JSON.stringify(JSON.parse(text(scripts[0]!)))).toBe(json);

  // 程式本身也含這些字時，意思不變，而且 CSP 的雜湊就是實際嵌入的那一段。
  const code = text(scripts[1]!);
  expect(new Function(`${code};return [a,b.source.length,b.test("<!--")]`)()).toEqual(["</script><!--<script>", 7, true]);
  const csp = nodes.find((n) => n.tagName === "meta" && n.attrs!.some((a) => a.value === "Content-Security-Policy"))!.attrs!.find((a) => a.name === "content")!.value;
  expect(csp).toContain(`script-src 'sha256-${createHash("sha256").update(code).digest("base64")}'`);
  expect(csp).toMatch(/^default-src 'none';/);
  expect(csp).not.toMatch(/https?:|\*|unsafe-eval|script-src[^;]*unsafe-inline/);
  expect(nodes.filter((n) => n.tagName === "style")).toHaveLength(1);
});

test("ZIP 內容可完整還原", () => {
  const files: [string, Uint8Array][] = [["run.json", Buffer.from("{}".repeat(9000))], ["evidence/evd_1.png", Buffer.from([0, 1, 2, 255])]];
  const chunks = zip(files, new Date("2026-12-24T02:10:04Z")), out = unzipSync(Buffer.concat(chunks));
  expect(Object.keys(out)).toEqual(files.map(([name]) => name));
  for (const [name, data] of files) expect(Buffer.from(out[name]!).equals(data)).toBe(true);
});
