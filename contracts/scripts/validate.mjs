// 驗證全部契約、範例與跨檔規則。任何一項不符即以非 0 結束。用法：npm run validate
import { existsSync, readdirSync, readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import * as d from "./derive.mjs";
import * as rules from "./rules.mjs";

const ROOT = new URL("../", import.meta.url);
const json = (p) => JSON.parse(readFileSync(new URL(p, ROOT), "utf8"));
const problems = [];
const fail = (section, message) => problems.push(`[${section}] ${message}`);
const report = (label, n) => console.log(`${label.padEnd(26, " ")} ${n}`);

// 1. Schema 本身
const ajv = new Ajv2020({ strict: true, strictTypes: false, strictRequired: false, allErrors: true });
addFormats(ajv);
const BASE = "https://contracts.local/v1/";
const schemaFiles = readdirSync(new URL("schemas/", ROOT)).filter((f) => f.endsWith(".json"));
for (const f of schemaFiles) {
  const s = json(`schemas/${f}`);
  if (s.$id !== BASE + f) fail("schema", `${f} 的 $id 與檔名不符`);
  ajv.addSchema(s);
}
const validator = (ref) => { const v = ajv.getSchema(BASE + ref); if (!v) throw new Error(`找不到 schema：${ref}`); return v; };
for (const f of schemaFiles) {
  try { validator(f); for (const k of Object.keys(json(`schemas/${f}`).$defs ?? {})) validator(`${f}#/$defs/${k}`); }
  catch (e) { fail("schema", `${f}：${e.message}`); }
}
report("schema 檔案", schemaFiles.length);

// 2. 範例 → schema 與規則的對應
const VALID = {
  "project.json": ["project.schema.json", rules.projectRules],
  "persona-set.draft.json": ["persona-set.schema.json", rules.personaSetRules],
  "persona-set.confirmed.json": ["persona-set.schema.json", rules.personaSetRules],
  "task-specification.confirmed.json": ["task-specification.schema.json", rules.taskSpecRules],
  "task-specification.needs-review.json": ["task-specification.schema.json", rules.taskSpecRules],
  "task-specification.draft-no-credential.json": ["task-specification.schema.json", rules.taskSpecRules],
  "run_full/run.json": ["run-export.schema.json", bundle("run_full")],
  "run_stopped/run.json": ["run-export.schema.json", bundle("run_stopped")],
  "run_revised/run.json": ["run-export.schema.json", revisedBundle],
  "change/source.json": ["change.schema.json#/$defs/source", change("source")],
  "change/change-plan.json": ["change.schema.json#/$defs/changePlan", change("plan")],
  "change/revision.json": ["change.schema.json#/$defs/revision", change("revision")],
  "change/again/change-plan.json": ["change.schema.json#/$defs/changePlan", change("plan", true)],
  "change/again/revision.json": ["change.schema.json#/$defs/revision", change("revision", true)],
  "events/stopped-run.json": ["run-event.schema.json", rules.eventRules, "each"],
  "api/create-project.request.json": ["api.schema.json#/$defs/createProjectRequest"],
  "api/rename-project.request.json": ["api.schema.json#/$defs/renameProjectRequest"],
  "api/regenerate.request.json": ["api.schema.json#/$defs/regenerateRequest"],
  "api/create-revision-run.request.json": ["api.schema.json#/$defs/createRunRequest"],
  "api/revision-test.response.json": ["api.schema.json#/$defs/revisionTestCheck"],
  "api/run-list.response.json": ["api.schema.json#/$defs/runList", summaries],
  "api/change-history.response.json": ["api.schema.json#/$defs/changeHistory"],
  "api/create-plan.request.json": ["api.schema.json#/$defs/createPlanRequest"],
  "api/create-plan-again.request.json": ["api.schema.json#/$defs/createPlanRequest"],
  "api/preview.response.json": ["api.schema.json#/$defs/previewView"],
  "api/entry-required.error.json": ["error.schema.json"],
  "api/persona-set.response.json": ["api.schema.json#/$defs/personaSetView"],
  "api/confirm.request.json": ["api.schema.json#/$defs/confirmRequest"],
  "api/create-run.request.json": ["api.schema.json#/$defs/createRunRequest"],
  "api/run-view.response.json": ["api.schema.json#/$defs/runView"],
  "api/error.response.json": ["error.schema.json"],
  "api/settings.response.json": ["api.schema.json#/$defs/settings"],
  "model/observation.json": ["observation.schema.json"],
  "model/tool-result.json": ["observation.schema.json#/$defs/toolResult"],
  "model/success-judgment.json": ["model-outputs.schema.json#/$defs/successJudgment"],
  "model/persona-draft.json": ["model-outputs.schema.json#/$defs/personaDraft"],
};
function bundle(dir) {
  return (value, c) => rules.bundleRules(value, c, (p) => { const u = new URL(`examples/valid/${dir}/${p}`, ROOT); return existsSync(u) ? readFileSync(u) : null; });
}
function revisedBundle(value, c) {
  bundle("run_revised")(value, c);
  rules.revisedRunRules(value.run, json("examples/valid/run_full/run.json").run, json("examples/valid/change/revision.json"), c);
}
function summaries(value, { check }) {
  const want = value.items.map((x) => d.runSummary(json(`examples/valid/${x.runId}/run.json`)));
  check(d.canonical(want) === d.canonical(value.items), "R14", "測試清單的數量與該輪紀錄不同");
}
function change(key, again = false) {
  return (value, c) => {
    const at = (p) => json(`examples/valid/change/${p}`), report = json("examples/valid/run_full/run.json"), dir = again ? "again/" : "";
    const source = at("source.json"), first = at("revision.json");
    const base = again ? { revision: first, manifest: d.applyFiles(source.manifest, first.files) } : null;
    const set = { source, plan: at(`${dir}change-plan.json`), revision: at(`${dir}revision.json`), analysis: report.analysis, run: report.run, base, [key]: value };
    rules.changeRules(set, c, (p) => { const u = new URL(`examples/valid/change/${set.revision.revisionId}/${p}`, ROOT); return existsSync(u) ? readFileSync(u) : null; });
  };
}
function inspect(name, value) {
  const [ref, rule, mode] = VALID[name], v = validator(ref), schemaErrors = [];
  for (const [i, x] of (mode === "each" ? value : [value]).entries())
    if (!v(x)) schemaErrors.push(...v.errors.map((e) => ({ keyword: e.keyword, path: (mode === "each" ? `/${i}` : "") + e.instancePath, message: e.message })));
  const c = rules.collector();
  if (!schemaErrors.length && rule) rule(value, c);
  return { schemaErrors, ruleErrors: c.errors };
}
const walk = (dir) => readdirSync(new URL(dir, ROOT), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`]));
const present = walk("examples/valid/").filter((f) => f.endsWith(".json")).map((f) => f.slice("examples/valid/".length));
for (const f of present) if (!VALID[f]) fail("valid", `${f} 沒有登記對應的 schema`);
let passed = 0;
for (const name of Object.keys(VALID)) {
  const { schemaErrors, ruleErrors } = inspect(name, json(`examples/valid/${name}`));
  if (schemaErrors.length + ruleErrors.length === 0) passed++;
  for (const e of schemaErrors.slice(0, 5)) fail("valid", `${name} ${e.path} ${e.keyword}：${e.message}`);
  for (const e of ruleErrors.slice(0, 5)) fail("valid", `${name} ${e.rule}：${e.message}`);
}
report("正確範例通過", `${passed}/${Object.keys(VALID).length}`);

// 3. 錯誤範例：必須因指定的關鍵字＋位置，或恰好指定的規則而失敗
function patch(root, { op, path, value }) {
  const keys = path.split("/").slice(1).map((k) => k.replaceAll("~1", "/").replaceAll("~0", "~")), lastKey = keys.pop();
  const parent = keys.reduce((o, k) => o[k], root);
  if (parent === undefined) throw new Error(`路徑不存在：${path}`);
  if (op === "remove") { if (!(lastKey in parent)) throw new Error(`路徑不存在：${path}`); Array.isArray(parent) ? parent.splice(+lastKey, 1) : delete parent[lastKey]; }
  else if (op === "copy-append") parent[lastKey].push(structuredClone(parent[lastKey][value]));
  else if (Array.isArray(parent) && op === "add") parent.splice(lastKey === "-" ? parent.length : +lastKey, 0, value);
  else parent[lastKey] = value;
}
// 讓錯誤範例只錯在想測的地方：改動後重算雜湊與統計。
const REHASH = {
  personaSet: (x) => { x.confirmation.contentSha256 = d.personaSetContentHash(x); },
  taskSpec: (x) => { x.confirmation.contentSha256 = d.taskSpecContentHash(x); },
  plan: (x) => { x.confirmation.contentSha256 = d.planContentHash(x); },
  snapshot: (x) => { const s = x.run.snapshot; s.personaSet.confirmation.contentSha256 = d.personaSetContentHash(s.personaSet); s.taskSpecification.confirmation.contentSha256 = d.taskSpecContentHash(s.taskSpecification); x.run.snapshotSha256 = d.hashJson(s); },
  chart: (x) => { x.chart = d.chartData(x, x.chart.filter); },
};
const cases = json("examples/invalid/cases.json");
const covered = new Set();
let rejected = 0;
for (const c of cases) {
  try {
    const value = json(`examples/valid/${c.base}`);
    c.patch.forEach((p) => patch(value, p));
    (c.rehash ?? []).forEach((k) => REHASH[k](value));
    const { schemaErrors, ruleErrors } = inspect(c.base, value);
    const got = [...new Set(ruleErrors.map((e) => e.rule))].sort();
    const ok = c.expect.rules
      ? !schemaErrors.length && d.canonical(got) === d.canonical([...c.expect.rules].sort())
      : schemaErrors.some((e) => e.keyword === c.expect.keyword && e.path === c.expect.path);
    if (ok) { rejected++; (c.expect.rules ?? []).forEach((r) => covered.add(r)); }
    else fail("invalid", `「${c.name}」預期 ${JSON.stringify(c.expect)}，實際 ${JSON.stringify(schemaErrors.slice(0, 4).map((e) => `${e.keyword} ${e.path}`))} ${JSON.stringify(got)}`);
  } catch (e) { fail("invalid", `「${c.name}」${e.message}`); }
}
report("錯誤範例因預期原因被擋", `${rejected}/${cases.length}`);
const allRules = [...new Set([...readFileSync(new URL("scripts/rules.mjs", ROOT), "utf8").matchAll(/"(R\d\d)"/g)].map((m) => m[1]))].sort();
for (const r of allRules) if (!covered.has(r)) fail("invalid", `規則 ${r} 沒有錯誤範例`);
report("跨檔規則都有錯誤範例", `${covered.size}/${allRules.length}`);

// 4. 錯誤碼、原因碼與 schema 列舉一致
const common = json("schemas/common.schema.json").$defs;
const equalSets = (what, a, b) => { const x = [...a].sort(), y = [...b].sort(); if (d.canonical(x) !== d.canonical(y)) fail("catalog", `${what} 不一致：${x.filter((i) => !y.includes(i))} / ${y.filter((i) => !x.includes(i))}`); };
const errorCatalog = json("catalog/error-codes.v1.json").errors, reasonCatalog = json("catalog/reason-codes.v1.json").reasons;
equalSets("API 錯誤碼", errorCatalog.map((e) => e.code), json("schemas/error.schema.json").$defs.code.enum);
for (const [outcome, def] of Object.entries({ completed: "completedReason", not_completed: "notCompletedReason", blocked_precondition: "blockedReason", execution_error: "executionErrorReason", none: "scheduleReason" }))
  equalSets(`${outcome} 原因碼`, reasonCatalog.filter((r) => r.outcome === outcome).map((r) => r.code), common[def].enum);
equalSets("停止原因", json("catalog/reason-codes.v1.json").loopStopReasons.map((r) => r.code), common.loopStopReason.enum);
equalSets("複查原因", json("catalog/reason-codes.v1.json").reviewReasons.map((r) => r.code), common.reviewReason.enum);
equalSets("預覽限制", json("catalog/reason-codes.v1.json").previewLimits.map((r) => r.code), common.previewLimit.enum);
// 直接顯示給使用者的文案只用白話，不出現內部用詞。
const shown = [...errorCatalog.map((e) => [e.code, e.message]), ...["loopStopReasons", "reviewReasons", "previewLimits", "reasons"].flatMap((k) => json("catalog/reason-codes.v1.json")[k].map((r) => [r.code, r.label]))];
for (const [code, text] of shown) if (/Persona|模型|回合|attempt|Run\b|schema|瀏覽器工具/i.test(text)) fail("catalog", `${code} 的文案含內部用詞：${text}`);
report("錯誤碼／原因碼", `${errorCatalog.length}／${reasonCatalog.length}`);

// 5. API 端點
const { endpoints, commonErrors } = json("api/endpoints.v1.json"), codes = new Set(errorCatalog.map((e) => e.code)), used = new Set(commonErrors);
equalSets("端點識別（重複）", new Set(endpoints.map((e) => `${e.method} ${e.path}`)), endpoints.map((e) => `${e.method} ${e.path}`));
for (const e of endpoints) {
  for (const ref of [e.request, e.response]) if (ref && ref !== "binary") try { validator(ref); } catch (x) { fail("api", `${e.id}：${x.message}`); }
  e.errors.forEach((x) => { used.add(x); if (!codes.has(x)) fail("api", `${e.id} 使用未定義的錯誤碼 ${x}`); });
}
for (const x of codes) if (!used.has(x)) fail("api", `錯誤碼 ${x} 沒有任何端點使用`);
report("API 端點", endpoints.length);

// 6. 模型工具與輸出只使用官方結構化輸出支援的關鍵字
const ALLOWED = new Set(["type", "properties", "required", "additionalProperties", "items", "minItems", "enum", "const", "anyOf", "description"]);
function strictSubset(s, where) {
  for (const k of Object.keys(s)) if (!ALLOWED.has(k)) fail("model", `${where} 使用不支援的關鍵字 ${k}`);
  if (s.type === "object") {
    if (s.additionalProperties !== false) fail("model", `${where} 缺 additionalProperties: false`);
    if (d.canonical([...(s.required ?? [])].sort()) !== d.canonical(Object.keys(s.properties ?? {}).sort())) fail("model", `${where} 必須把所有欄位列為 required`);
  }
  if (s.anyOf && (s.type || s.properties || s.enum)) fail("model", `${where} 的 anyOf 不可與 type 並列`);
  if (Array.isArray(s.type) && s.enum) fail("model", `${where} 的可空列舉須改用 anyOf`);
  if (s.minItems > 1) fail("model", `${where} 的 minItems 只能是 0 或 1`);
  Object.entries(s.properties ?? {}).forEach(([k, v]) => strictSubset(v, `${where}.${k}`));
  if (s.items) strictSubset(s.items, `${where}[]`);
  s.anyOf?.forEach((v) => strictSubset(v, `${where}|`));
}
const tools = json("model-tools/tools.v1.json");
for (const t of tools.tools) { strictSubset(t.definition.input_schema, t.definition.name); if (!t.definition.strict) fail("model", `${t.definition.name} 未設 strict`); ajv.compile(t.definition.input_schema); }
equalSets("計數工具與 actionKind", tools.tools.filter((t) => t.counted).map((t) => t.definition.name), common.actionKind.enum);
Object.entries(json("schemas/model-outputs.schema.json").$defs).forEach(([k, v]) => strictSubset(v, k));
report("模型工具", tools.tools.length);
if (json("schemas/run.schema.json").$defs.snapshot.properties.model.properties.toolsVersion.const !== tools.toolsVersion) fail("model", "Run 記錄的 toolsVersion 與工具檔不同");
equalSets("finish_task 的主張", tools.tools.find((t) => t.definition.name === "finish_task").definition.input_schema.properties.claim.enum, common.personaClaim.enum);

// 6b. 同一組列舉在模型輸出、實體 schema 與目錄中必須相同（模型輸出不能用 $ref，只能重複列出）
const out = json("schemas/model-outputs.schema.json").$defs, issueOut = out.analysis.properties.issues.items.properties;
equalSets("問題等級", issueOut.severity.enum, common.severity.enum);
const judged = json("schemas/task-attempt.schema.json").properties.judgment.anyOf[1].properties;
equalSets("判定的條件不足原因", out.successJudgment.properties.blockedReason.anyOf[0].enum, judged.blockedReason.enum.filter(Boolean));
for (const x of judged.blockedReason.enum.filter(Boolean)) if (!common.blockedReason.enum.includes(x)) fail("model", `判定原因 ${x} 不在 blockedReason`);
equalSets("成功條件判定", out.successJudgment.properties.criteria.items.properties.verdict.enum, judged.criteria.items.properties.verdict.enum);
equalSets("原因證實狀態", out.changePlan.properties.items.items.properties.causeStatus.enum, json("schemas/change.schema.json").$defs.changePlan.properties.items.items.properties.causeStatus.enum);
const strategyEntity = json("schemas/persona-set.schema.json").$defs.persona.properties.strategy.properties, strategyOut = out.personaDraft.properties.personas.items.properties.strategy.properties;
equalSets("策略欄位", rules.strategyCatalog.fields.map((f) => f.field), Object.keys(strategyEntity));
equalSets("模型輸出的策略欄位", Object.keys(strategyOut), Object.keys(strategyEntity));
for (const f of rules.strategyCatalog.fields) {
  const values = f.options.map((o) => String(o.value));
  equalSets(`策略 ${f.field}`, values, (strategyEntity[f.field]?.enum ?? []).map(String));
  equalSets(`模型輸出的策略 ${f.field}`, values, (strategyOut[f.field]?.enum ?? [true, false]).map(String));
}

// 6c. 模型步驟：每個提示的輸入格式存在、每種輸出都有提示或明列待補
const steps = json("model-tools/model-steps.v1.json");
equalSets("模型步驟與 promptId", steps.steps.map((x) => x.promptId), common.promptId.enum);
equalSets("模型輸出的使用者", [...steps.steps.map((x) => x.output).filter((x) => x !== "tools"), ...steps.pendingOutputs.map((x) => x.output)], Object.keys(out));
for (const x of steps.steps) for (const i of x.inputs) try { validator(i.schema); } catch (e) { fail("model", `${x.promptId}.${i.name}：${e.message}`); }
for (const id of common.promptId.enum) if (!common.promptVersion.pattern.includes(id)) fail("model", `promptVersion 格式缺少 ${id}`);
report("模型步驟", steps.steps.length);

// 6d. 範例快照使用的限制與步驟設定等於契約預設值
const snap = json("examples/valid/run_full/run.json").run.snapshot;
for (const [k, v] of Object.entries(common.limits.properties)) if (snap.limits[k] !== v.default) fail("limits", `範例的 ${k} 不等於預設值 ${v.default}`);
for (const [id, x] of Object.entries(snap.model.steps)) { const want = steps.steps.find((y) => y.promptId === id); if (x.effort !== want.effort || x.maxTokens !== want.maxTokens) fail("model", `範例的 ${id} 設定不等於候選預設`); }

// 7. 座標換算：不同顯示寬度的往返誤差
const vp = { width: 1280, height: 800 }; let worst = 0;
for (const width of [320, 641, 960, 1280, 1919, 2560]) for (const p of [{ x: 0, y: 0 }, { x: 160.5, y: 60 }, { x: 640, y: 524 }, { x: 1279.5, y: 799.5 }]) {
  const shown = { width, height: (width * 800) / 1280 }, at = d.toDisplay(p, vp, shown);
  worst = Math.max(worst, Math.abs((at.x / shown.width) * 1280 - p.x), Math.abs((at.y / shown.height) * 800 - p.y));
}
if (worst > 0.001) fail("coordinate", `往返誤差 ${worst} px`);
report("座標往返最大誤差 px", worst.toExponential(1));

// 8. 正式網址 ↔ 修改版位址，以及本產品自己的位址
const files = new Set(["index.html", "hours.html", "events/1.html", "shop/home.html", "shop/cart/index.html"]);
const at = (url, projectUrl = "https://www.library.example/", entryHtml = "index.html") => d.previewPage(url, { projectUrl, entryHtml, files })?.url ?? null, P = d.PREVIEW_ORIGIN;
const mapped = [
  [at("https://www.library.example/"), `${P}/index.html`], [at("http://library.example/hours?day=6#top"), `${P}/hours?day=6#top`], [at("https://library.example/events/1"), `${P}/events/1`],
  [at("https://library.example/none"), null], [at("https://other.example/hours"), null], [at("https://library.example/style.css"), null],
  [at("https://a.example/s/start", "https://a.example/s/start", "shop/home.html"), `${P}/shop/home.html`], [at("https://a.example/s/cart", "https://a.example/s/start", "shop/home.html"), `${P}/shop/cart`], [at("https://a.example/hours", "https://a.example/s/start", "shop/home.html"), null], [at("https://library.example/%E0%A4%A"), null],
];
mapped.forEach(([got, want], i) => { if (got !== want) fail("preview", `網址對應第 ${i + 1} 筆：得到 ${got}，預期 ${want}`); });
const onRevision = { kind: "revision", entryHtml: "shop/home.html", previewOrigin: P };
for (const [url, want] of [[`${P}/shop/home.html`, "https://a.example/s/start"], [`${P}/shop/cart?x=1`, "https://a.example/s/cart?x=1"], ["https://pay.example/x", "https://pay.example/x"]]) if (d.siteUrl(url, onRevision, "https://a.example/s/start") !== want) fail("preview", `${url} 沒有還原成 ${want}`);
if (d.canonical(d.effectiveOrigins(["https://a.example", "https://pay.example"], onRevision, "https://a.example/s/start")) !== d.canonical([P, "https://pay.example"])) fail("preview", "測修改版時沒有擋下正式網站");
for (const [url, want] of [["http://127.0.0.1:4312/", true], ["http://localhost:4310/x", true], ["http://LOCALHOST:4311/", true], ["http://[::1]:4312/", true], ["http://127.1:4312/", true], ["http://2130706433:4312/", true], ["http://[::ffff:127.0.0.1]:4312/", true], ["http://localhost.:4312/", true], ["http://127.0.0.1:4173/", false], ["https://library.example:4312/", false]]) if (d.isProductAddress(url) !== want) fail("preview", `${url} 的位址判斷錯誤`);
report("網址對應與本機位址", mapped.length + 14);

if (problems.length) { console.error(`\n未通過 ${problems.length} 項：\n${problems.join("\n")}`); process.exitCode = 1; }
else console.log("\n全部通過");
