// 檢查 docs/architecture 與 contracts 的 Markdown 相對連結（含標題錨點），以及 C01～C09 是否都有對照與錯誤範例。
import { existsSync, readdirSync, readFileSync } from "node:fs";
const ROOT = new URL("../../", import.meta.url), problems = [];
const walk = (dir) => readdirSync(new URL(dir, ROOT), { withFileTypes: true }).filter((e) => e.name !== "node_modules").flatMap((e) => (e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`]));
const files = [...walk("docs/architecture/"), ...walk("contracts/")].filter((f) => f.endsWith(".md"));
const slugs = (text) => [...text.matchAll(/^#+\s+(.+)$/gm)].map((m) => m[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-"));
let links = 0;
for (const f of files) {
  const text = readFileSync(new URL(f, ROOT), "utf8").replace(/```[\s\S]*?```/g, "");
  for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^https?:/.test(target)) continue;
    links++;
    const [path, anchor] = target.split("#"), url = path ? new URL(path, new URL(f, ROOT)) : new URL(f, ROOT);
    if (!existsSync(url)) problems.push(`${f} → ${target} 不存在`);
    else if (anchor && !slugs(readFileSync(url, "utf8")).includes(decodeURIComponent(anchor))) problems.push(`${f} → ${target} 沒有這個標題`);
  }
}
const readme = readFileSync(new URL("docs/architecture/README.md", ROOT), "utf8"), cases = JSON.parse(readFileSync(new URL("contracts/examples/invalid/cases.json", ROOT), "utf8"));
for (let i = 1; i <= 9; i++) {
  if (!readme.includes(`| C0${i} `)) problems.push(`README 缺少 C0${i} 對照`);
  if (!cases.some((c) => c.contract === `C0${i}`)) problems.push(`C0${i} 沒有錯誤範例`);
}
const prd = readFileSync(new URL("PRD.md", ROOT), "utf8").split("## 6. ")[1].split("## 7. ")[0];
for (const [, entity] of prd.matchAll(/^\| ([A-Z][A-Za-z／]+) \|/gm)) for (const e of entity.split("／")) if (!readme.includes(`| ${e} `)) problems.push(`README 缺少 PRD 第 6 節實體 ${e}`);
console.log(`文件 ${files.length} 份、相對連結 ${links} 個`);
if (problems.length) { console.error(problems.join("\n")); process.exitCode = 1; } else console.log("文件檢查通過");
