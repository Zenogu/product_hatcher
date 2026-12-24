// 格式與一致性檢查：不連線、不呼叫模型、無外部相依。
// 執行：node evals/check-cases.mjs            （檢查）
//       node evals/check-cases.mjs --self-test（故意放入錯誤，確認檢查會抓到）
// 通過只代表案例與提示的格式一致，不代表模型品質已驗證。
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const promptDir = join(here, "..", "prompts");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

const OUTCOMES = ["completed", "not_completed", "blocked_precondition", "execution_error"];
const SEVERITIES = ["blocking", "major", "minor"];
const TYPES = ["model", "rule", "engineering"];
const STRATEGY = [
  ["viewport_first", "full_page_first"],
  ["search_first", "navigation_first", "content_first"],
  ["literal", "inferential"],
  [1, 2, 3],
  [2, 4, 6],
  [true, false],
];

function load() {
  const manifest = json(join(promptDir, "manifest.json"));
  const cases = readdirSync(join(here, "cases")).filter((f) => f.endsWith(".json")).sort()
    .flatMap((f) => json(join(here, "cases", f)));
  const prompts = {};
  for (const p of manifest.prompts) {
    const path = join(promptDir, p.file);
    if (existsSync(path)) prompts[p.id] = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  }
  return { manifest, thresholds: json(join(here, "thresholds.json")), cases, prompts };
}

// 以下三個函式只用來核對案例的預期答案與 docs/ai/ 的規則一致，不是產品實作。
const RULES = {
  progress_replay({ limit, threshold, steps }) {
    let streak = 0, last = null, seen = new Set();
    for (const [i, [sig, before, after]] of steps.entries()) {
      const same = sig === last;
      if (!same) seen = new Set();
      if (after === null) { if (!same) streak = 0; }
      else if (after === before || seen.has(after)) streak = same ? streak + 1 : 1;
      else streak = 0;
      if (after !== null) seen.add(after);
      last = sig;
      if (streak >= threshold) return { stop_after: i + 1, reason: "no_progress" };
      if (i + 1 >= limit) return { stop_after: i + 1, reason: "action_limit" };
    }
    return { stop_after: null, reason: null };
  },
  persona_diversity({ strategies: s }) {
    const valid = s.length === 6 && s.every((p) => p.length === 6 && p.every((v, i) => STRATEGY[i].includes(v)));
    const pairs = s.every((a, i) => s.slice(i + 1).every((b) => a.filter((v, k) => v !== b[k]).length >= 2));
    const spread = STRATEGY.every((_, k) => new Set(s.map((p) => p[k])).size >= 2);
    return { accepted: valid && pairs && spread };
  },
  leak_lint({ goal, visible_labels }) {
    const steps = /(左|右)(上|下)角|點(擊|選)?.*(按鈕|選單|「)|按下|再按|網址列|頁尾|導覽列/;
    return { flagged: steps.test(goal) || visible_labels.some((label) => goal.includes(label)) };
  },
};

function check({ manifest, thresholds, cases, prompts }) {
  const errors = [];
  const fail = (where, message) => errors.push(`${where}：${message}`);
  const byId = new Map(manifest.prompts.map((p) => [p.id, p]));

  for (const p of manifest.prompts) {
    const text = prompts[p.id];
    if (!text) { fail(p.id, `找不到提示檔 ${p.file}`); continue; }
    if (!text.startsWith(`# ${p.id} ${p.version}\n`)) fail(p.id, "標題的 ID 或版本與 manifest 不同");
    const parts = ["## 系統提示", "## 使用者訊息範本", "## 預期輸出"].map((h) => text.indexOf(`\n${h}\n`));
    if (parts.includes(-1) || parts[0] > parts[1] || parts[1] > parts[2]) { fail(p.id, "缺少必要段落或順序不對"); continue; }
    const used = new Set([...text.slice(0, parts[2]).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]));
    for (const name of used) if (!p.inputs.includes(name)) fail(p.id, `使用未宣告的輸入 ${name}`);
    for (const name of p.inputs) if (!used.has(name)) fail(p.id, `宣告了輸入 ${name} 卻沒有使用`);
    for (const name of p.forbidden_inputs) if (p.inputs.includes(name)) fail(p.id, `${name} 同時被允許與禁止`);
    const blocks = [...text.slice(parts[2]).matchAll(/```json\n([\s\S]*?)```/g)];
    if (!blocks.length) fail(p.id, "沒有預期輸出範例");
    for (const [, body] of blocks) { try { JSON.parse(body); } catch { fail(p.id, "預期輸出不是有效 JSON"); } }
  }

  const ids = new Set();
  for (const c of cases) {
    const at = c.id ?? "(無 ID)";
    if (!/^[A-Z]{3}-(F?\d{2})$/.test(at)) fail(at, "ID 格式不對");
    if (ids.has(at)) fail(at, "ID 重複");
    ids.add(at);
    for (const key of ["title", "type", "verify_in", "expected"]) if (!c[key]) fail(at, `缺少 ${key}`);
    for (const key of ["scenarios", "checks", "tags"]) if (!Array.isArray(c[key])) fail(at, `${key} 必須是陣列`);
    if (!TYPES.includes(c.type)) fail(at, `type 不正確：${c.type}`);
    for (const s of c.scenarios ?? []) if (!thresholds.required_scenarios.includes(s)) fail(at, `未知情境 ${s}`);
    for (const s of c.checks ?? []) if (!thresholds.required_checks.includes(s)) fail(at, `未知檢查 ${s}`);

    const expected = c.expected ?? {};
    if (expected.outcome && !OUTCOMES.includes(expected.outcome)) fail(at, `未知結果 ${expected.outcome}`);
    if (at.startsWith("OUT") && !expected.outcome) fail(at, "缺少預期結果");
    if (at.startsWith("ISS") && !Array.isArray(expected.issues)) fail(at, "缺少預期問題清單");
    for (const i of Array.isArray(expected.issues) ? expected.issues : [])
      if (!SEVERITIES.includes(i.severity)) fail(at, `未知等級 ${i.severity}`);

    if (c.type === "model") {
      const p = byId.get(c.prompt);
      if (!p) fail(at, `引用不存在的提示 ${c.prompt}`);
      for (const key of Object.keys(c.input ?? {})) if (p && !p.inputs.includes(key)) fail(at, `輸入 ${key} 不在提示允許清單`);
      const sent = JSON.stringify([c.input, c.tool_history, c.current_observation]);
      for (const secret of Object.values(c.withheld ?? {})) if (sent.includes(secret)) fail(at, `不得提供的內容出現在輸入：${secret}`);
      for (const [, id] of JSON.stringify(expected).matchAll(/"([AE]\d+)"/g)) if (!sent.includes(`"${id}"`)) fail(at, `預期引用了不存在的 ${id}`);
      const defined = new Set((c.input?.success_criteria ?? []).map((s) => s.id));
      for (const id of Object.keys(expected.criteria ?? {})) if (!defined.has(id)) fail(at, `預期引用了不存在的成功條件 ${id}`);
    }
    if (c.type === "rule") {
      if (!RULES[c.rule]) fail(at, `未知規則 ${c.rule}`);
      else {
        const got = JSON.stringify(RULES[c.rule](c.input));
        if (got !== JSON.stringify(expected)) fail(at, `規則重算為 ${got}，與預期不同`);
      }
    }
  }

  const has = (key, value) => cases.some((c) => c[key]?.includes(value));
  for (const s of thresholds.required_scenarios) if (!has("scenarios", s)) fail("涵蓋", `缺少情境 ${s}`);
  for (const s of thresholds.required_checks) if (!has("checks", s)) fail("涵蓋", `缺少語意檢查 ${s}`);
  for (const t of thresholds.required_counterexamples) if (!has("tags", t)) fail("涵蓋", `缺少反例 ${t}`);
  for (const p of manifest.prompts) if (!cases.some((c) => c.prompt === p.id)) fail("涵蓋", `提示 ${p.id} 沒有案例`);
  return errors;
}

const data = load();

if (process.argv.includes("--self-test")) {
  const find = (d, id) => d.cases.find((c) => c.id === id);
  const faults = [
    ["ID 重複", (d) => { d.cases.push(structuredClone(d.cases[0])); }, "ID 重複"],
    ["提示檔不存在", (d) => { delete d.prompts["issue-analysis"]; }, "找不到提示檔"],
    ["缺少情境 F10", (d) => { d.cases = d.cases.filter((c) => !c.scenarios.includes("F10")); }, "缺少情境 F10"],
    ["缺少惡意指令反例", (d) => { d.cases.forEach((c) => { c.tags = c.tags.filter((t) => t !== "page_injection"); }); }, "缺少反例 page_injection"],
    ["未知任務結果", (d) => { find(d, "OUT-01").expected.outcome = "success"; }, "未知結果"],
    ["引用不存在的證據", (d) => { find(d, "OUT-01").expected.evidence_ids = ["E99"]; }, "不存在的 E99"],
    ["隱藏內容混入輸入", (d) => { find(d, "BND-01").input.task_goal += "CANARY-HIDDEN-7Q"; }, "不得提供的內容"],
    ["操作步驟收到成功條件", (d) => { find(d, "BND-01").input.success_criteria = []; }, "不在提示允許清單"],
    ["停止次數預期錯誤", (d) => { find(d, "RUL-01").expected.stop_after = 2; }, "與預期不同"],
    ["提示使用未宣告輸入", (d) => { d.prompts["action-decision"] = d.prompts["action-decision"].replace("{{task_goal}}", "{{task_goal}}{{success_criteria}}"); }, "未宣告的輸入"],
  ];
  let missed = 0;
  for (const [name, breakIt, want] of faults) {
    const copy = structuredClone(data);
    breakIt(copy);
    const caught = check(copy).some((e) => e.includes(want));
    if (!caught) missed++;
    console.log(`${caught ? "抓到" : "漏掉"}：${name}`);
  }
  console.log(missed ? `自我測試失敗：漏掉 ${missed} 項` : `自我測試通過：${faults.length} 種錯誤都抓到`);
  process.exit(missed ? 1 : 0);
}

const errors = check(data);
const count = (type) => data.cases.filter((c) => c.type === type).length;
console.log(`提示 ${data.manifest.prompts.length} 份；案例 ${data.cases.length} 個（模型 ${count("model")}、規則 ${count("rule")}、工程 ${count("engineering")}）`);
if (errors.length) {
  console.error(errors.map((e) => `- ${e}`).join("\n"));
  console.error(`格式檢查失敗：${errors.length} 項`);
  process.exit(1);
}
console.log("格式檢查通過：ID、提示引用、輸入邊界、證據引用、規則重算、情境與反例涵蓋");
console.log("模型實測：未執行");
