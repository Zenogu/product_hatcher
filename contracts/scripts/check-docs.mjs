// 檢查架構、AI、提示、評估與契約文件的相對連結（含標題錨點）、C01～C09 對照，以及架構文件使用的名稱都存在於 contracts/。
// docs/ai、prompts、evals 的名稱由 evals/check-cases.mjs 用同一份 names.mjs 檢查。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { API_NAMES, unknownNames, vocabulary } from "./names.mjs";
const LOCAL_NAMES = ["ariaSnapshot", "dangerouslySetInnerHTML", "clientX", "openAndObserve", "node_modules", "run_full", "run_stopped", "noEmit", "erasableSyntaxOnly", "verbatimModuleSyntax", "allowImportingTsExtensions"];
const ROOT = new URL("../../", import.meta.url), problems = [];
const walk = (dir) => readdirSync(new URL(dir, ROOT), { withFileTypes: true }).filter((e) => e.name !== "node_modules").flatMap((e) => (e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`]));
const files = [...walk("docs/architecture/"), ...walk("contracts/"), ...walk("docs/ai/"), ...walk("prompts/"), ...walk("evals/"), ...walk("docs/ux/"), "docs/decisions/0002-g0-contract-convergence.md", "docs/decisions/0003-ux-contract-gaps.md"].filter((f) => f.endsWith(".md"));
const slugs = (text) => [...text.matchAll(/^#+\s+(.+)$/gm)].map((m) => m[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-"));
// 專案內檔名、資料夾與環境設定，不是契約欄位。
const allowed = new Set([...API_NAMES, ...LOCAL_NAMES]), words = vocabulary();
for (const f of files.filter((x) => /^(docs\/architecture|docs\/ux|docs\/decisions\/0003|contracts)/.test(x))) for (const name of unknownNames(readFileSync(new URL(f, ROOT), "utf8"), words, allowed)) problems.push(`${f} 使用契約沒有的名稱 ${name}`);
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
// 畫面文件的原因文案必須與契約目錄逐字相同。
const reasonCatalog = JSON.parse(readFileSync(new URL("contracts/catalog/reason-codes.v1.json", ROOT), "utf8")), screens = readFileSync(new URL("docs/ux/screens.md", ROOT), "utf8");
for (const key of ["reviewReasons", "previewLimits", "reasons"]) for (const r of reasonCatalog[key]) if (!screens.includes(`| \`${r.code}\` | ${r.label} |`)) problems.push(`screens.md 的 ${r.code} 文案與契約不同：應為「${r.label}」`);
const prd = readFileSync(new URL("PRD.md", ROOT), "utf8").split("## 6. ")[1].split("## 7. ")[0];
for (const [, entity] of prd.matchAll(/^\| ([A-Z][A-Za-z／]+) \|/gm)) for (const e of entity.split("／")) if (!readme.includes(`| ${e} `)) problems.push(`README 缺少 PRD 第 6 節實體 ${e}`);
console.log(`文件 ${files.length} 份、相對連結 ${links} 個`);
if (problems.length) { console.error(problems.join("\n")); process.exitCode = 1; } else console.log("文件檢查通過");
