// 格式與一致性檢查：不連線、不呼叫模型、無外部相依。
// 執行：node evals/check-cases.mjs            （檢查）
//       node evals/check-cases.mjs --self-test（故意放入錯誤，確認檢查會抓到）
// 通過只代表案例與提示的格式一致，不代表模型品質已驗證。
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
// 名稱、格式與規則一律取自 contracts/，這裡不另外定義。
import * as derive from "../contracts/scripts/derive.mjs";
import { API_NAMES, contract, enumOf, unknownNames, validate, validateRef, vocabulary } from "../contracts/scripts/names.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const promptDir = join(here, "..", "prompts");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

const OUTCOMES = enumOf("outcome");
const SEVERITIES = enumOf("severity");
const TYPES = ["model", "rule", "engineering"];
const REASONS = { blocked: enumOf("blockedReason"), error: enumOf("executionErrorReason") };
const FIELDS = contract.strategy.fields;
const strategyOf = (values) => Object.fromEntries(FIELDS.map((f, i) => [f.field, values[i]]));
const RULE_TEXTS = new Set(FIELDS.flatMap((f) => f.options.map((o) => o.ruleText.replace("{n}", o.value))));
const toolInput = (name) => contract.tools.find((t) => t.definition.name === name)?.definition.input_schema;
const WORDS = vocabulary();
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const verdicts = (list) => ({ criteria: list.map((verdict) => ({ verdict })) });

function load() {
  const manifest = json(join(promptDir, "manifest.json"));
  const cases = readdirSync(join(here, "cases")).filter((f) => f.endsWith(".json")).sort()
    .flatMap((f) => json(join(here, "cases", f)));
  const prompts = {};
  for (const p of manifest.prompts) {
    const path = join(promptDir, p.file);
    if (existsSync(path)) prompts[p.id] = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  }
  const docDir = join(here, "..", "docs", "ai");
  const docs = Object.fromEntries([...readdirSync(docDir).filter((f) => f.endsWith(".md")).map((f) => join(docDir, f)), join(here, "README.md"), join(promptDir, "README.md")]
    .map((path) => [path.slice(join(here, "..").length + 1).replaceAll("\\", "/"), readFileSync(path, "utf8")]));
  const exampleSteps = json(join(here, "..", "contracts", "examples", "valid", "run_full", "run.json")).run.snapshot.model.steps;
  return { manifest, thresholds: json(join(here, "thresholds.json")), cases, prompts, docs, exampleSteps };
}

// 以契約的參考演算法重算案例的預期答案；不是產品實作。
const RULES = {
  progress_replay({ limit, threshold, steps }) {
    const trail = derive.replayProgress(steps.map(([key, before, after, note]) => ({ key, before, after, failed: note === "failed", ambiguous: note === "ambiguous" })));
    for (const [i, x] of trail.entries()) {
      if (x.noProgressStreak >= threshold) return { stop_after: i + 1, reason: "no_progress_limit_reached" };
      if (i + 1 >= limit) return { stop_after: i + 1, reason: "action_limit_reached" };
    }
    return { stop_after: null, reason: null };
  },
  persona_diversity({ strategies: s }) {
    return { accepted: derive.diversityProblems(s.map(strategyOf), contract.strategy).length === 0 };
  },
  outcome({ verdicts: list, blockedReason, giveUpAfter, ...rest }) {
    const state = { ...rest, judgment: list && { ...verdicts(list), blockedReason } };
    const result = derive.deriveOutcome(state, REASONS);
    return { ...result, reviewReasons: derive.deriveReviewReasons({ ...state, ...result }, giveUpAfter) };
  },
  give_up: (input) => ({ accepted: derive.acceptGiveUp(input) }),
  turn_limit: ({ maxActions }) => {
    const { modelTurnsPerAction, extraModelTurns } = contract.schemas["common.schema.json"].$defs.limits.properties;
    return { maxModelTurns: derive.maxModelTurns({ maxActions }, { modelTurnsPerAction: modelTurnsPerAction.default, extraModelTurns: extraModelTurns.default }) };
  },
  same_action({ a, b }) {
    const before = { state: { pageKey: "同一頁" }, scroll: { x: 0, y: 0 } };
    return { same: derive.sameActionKey(a, before) === derive.sameActionKey(b, before) };
  },
  leak_lint({ goal, visible_labels }) {
    const steps = /(左|右)(上|下)角|點(擊|選)?.*(按鈕|選單|「)|按下|再按|網址列|頁尾|導覽列/;
    return { flagged: steps.test(goal) || visible_labels.some((label) => goal.includes(label)) };
  },
};

// 檔案修改的評分規則：依序套用，每筆只動該項目列出的檔案，原文在套用當下恰好出現一次。
function editProblems(edits, items, sourceFiles) {
  const files = { ...sourceFiles }, problems = [];
  for (const [i, e] of edits.entries()) {
    const at = `第 ${i + 1} 筆修改`;
    if (!items.find((x) => x.planItemId === e.planItemId)?.files.includes(e.path)) { problems.push(`${at}不在計畫項目的檔案範圍`); continue; }
    const parts = (files[e.path] ?? "").split(e.oldText);
    if (!e.oldText || parts.length !== 2) problems.push(`${at}的原文出現 ${e.oldText ? parts.length - 1 : 0} 次`);
    else if (e.oldText === e.newText) problems.push(`${at}沒有改變內容`);
    else files[e.path] = parts.join(e.newText);
  }
  return problems;
}

// 問題等級：阻斷需要不需複查的未完成任務；其餘依關聯操作計算。案例沒有畫面雜湊，所以只計沒有進展的操作。
function severityOf(issue, input) {
  const log = input.action_logs.filter((a) => issue.relatedActionIds.includes(a.actionId));
  const attempts = input.attempt_results.filter((a) => log.some((x) => x.attemptId === a.attemptId));
  if (attempts.some((a) => a.outcome === "not_completed" && !a.reviewReasons.length)) return "blocker";
  const levels = attempts.filter((a) => a.outcome === "completed").map((a) => {
    const own = input.action_logs.filter((x) => x.attemptId === a.attemptId), steps = own.map((x) => ({ key: `${x.kind}:${x.targetLabel}`, before: "a", after: x.progressResult === "no_progress" ? "a" : x.actionId }));
    const trail = derive.replayProgress(steps), related = trail.filter((_, i) => issue.relatedActionIds.includes(own[i].actionId));
    return derive.frictionLevel({ extraActions: related.filter((x) => x.progressResult === "no_progress").length, maxNoProgressStreak: Math.max(0, ...related.map((x) => x.noProgressStreak)) });
  });
  return levels.includes("major") ? "major" : levels.includes("minor") ? "minor" : null;
}

function check({ manifest, thresholds, cases, prompts, docs, exampleSteps }) {
  const errors = [];
  const fail = (where, message) => errors.push(`${where}：${message}`);
  const byId = new Map(manifest.prompts.map((p) => [p.id, p]));
  const stepById = new Map(contract.steps.steps.map((s) => [s.promptId, s]));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(manifest.prompts.map((p) => p.id), [...stepById.keys()])) fail("manifest", "提示清單與契約的模型步驟不同");
  for (const [id, step] of Object.entries(exampleSteps)) if (step.promptVersion !== `${id}-${byId.get(id)?.version}`) fail(id, `契約範例記錄 ${step.promptVersion}，與 manifest 版本不同`);
  const strategyDoc = docs["docs/ai/persona-strategy.md"];
  for (const f of FIELDS) for (const o of f.options) if (!strategyDoc.includes(o.ruleText.replace("{n}", "N"))) fail("docs/ai/persona-strategy.md", `規則文字與契約目錄不同：${o.ruleText}`);
  for (const [path, text] of Object.entries(docs)) for (const name of unknownNames(text, WORDS, new Set([...API_NAMES, ...EVAL_NAMES]))) fail(path, `使用契約沒有的名稱 ${name}`);

  for (const p of manifest.prompts) {
    const text = prompts[p.id];
    if (!text) { fail(p.id, `找不到提示檔 ${p.file}`); continue; }
    const step = stepById.get(p.id);
    if (!step) continue;
    if (sha256(text) !== p.sha256) fail(p.id, `內容與 manifest 的雜湊不同（目前為 ${sha256(text)}）；改內容要更新版本與雜湊`);
    if (p.file !== `${p.id}.v${p.version.split(".")[0]}.md`) fail(p.id, "檔名與 ID 或主版號不同");
    if (!same(p.inputs, step.inputs.map((i) => i.name)) || p.output !== step.output) fail(p.id, "輸入或輸出與契約的模型步驟不同");
    for (const name of unknownNames(text, WORDS)) fail(p.id, `使用契約沒有的名稱 ${name}`);
    if (!text.startsWith(`# ${p.id} ${p.version}\n`)) fail(p.id, "標題的 ID 或版本與 manifest 不同");
    const parts = ["## 系統提示", "## 使用者訊息範本", "## 預期輸出"].map((h) => text.indexOf(`\n${h}\n`));
    if (parts.includes(-1) || parts[0] > parts[1] || parts[1] > parts[2]) { fail(p.id, "缺少必要段落或順序不對"); continue; }
    const used = new Set([...text.slice(0, parts[2]).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]));
    for (const name of used) if (!p.inputs.includes(name)) fail(p.id, `使用未宣告的輸入 ${name}`);
    for (const name of p.inputs) if (!used.has(name)) fail(p.id, `宣告了輸入 ${name} 卻沒有使用`);
    for (const name of p.forbidden_inputs) if (p.inputs.includes(name)) fail(p.id, `${name} 同時被允許與禁止`);
    const blocks = [...text.slice(parts[2]).matchAll(/```json\n([\s\S]*?)```/g)];
    if (!blocks.length) fail(p.id, "沒有預期輸出範例");
    for (const [, body] of blocks) {
      let value;
      try { value = JSON.parse(body); } catch { fail(p.id, "預期輸出不是有效 JSON"); continue; }
      const schema = p.output === "tools" ? toolInput(value.tool) : null;
      if (p.output === "tools" && !schema) { fail(p.id, `契約沒有工具 ${value.tool}`); continue; }
      const problems = schema ? validate(schema, value.input) : validateRef(`model-outputs.schema.json#/$defs/${p.output}`, value);
      for (const x of problems) fail(p.id, `預期輸出不符契約：${x}`);
    }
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
    JSON.stringify(expected, (key, value) => { if (/^[a-z]+[A-Z]/.test(key) && !WORDS.has(key.split("_")[0]) && key !== "maxModelTurns") fail(at, `預期使用契約沒有的欄位 ${key}`); return value; });
    if (expected.outcome && !OUTCOMES.includes(expected.outcome)) fail(at, `未知結果 ${expected.outcome}`);
    if (at.startsWith("OUT") && !expected.outcome) fail(at, "缺少預期結果");
    if (at.startsWith("ISS") && !Array.isArray(expected.issues)) fail(at, "缺少預期問題清單");
    for (const i of Array.isArray(expected.issues) ? expected.issues : [])
      if (!SEVERITIES.includes(i.severity)) fail(at, `未知等級 ${i.severity}`);
      else if (severityOf(i, c.input) !== i.severity) fail(at, `依操作計算的等級為 ${severityOf(i, c.input)}，與預期 ${i.severity} 不同`);

    if (c.type === "model") {
      const p = byId.get(c.prompt);
      if (!p) fail(at, `引用不存在的提示 ${c.prompt}`);
      for (const key of Object.keys(c.input ?? {})) if (p && !p.inputs.includes(key)) fail(at, `輸入 ${key} 不在提示允許清單`);
      for (const { name, schema } of stepById.get(c.prompt)?.inputs ?? []) {
        let value = c.input?.[name];
        if (value === undefined) continue;
        if (name === "confirmed_personas" && value === "@PER-03") value = cases.find((x) => x.id === "PER-03").input.strategies.map((s) => ({ name: "示意", goal: "示意", productFamiliarity: "medium", operationExperience: "medium", explorationPatience: "medium", strategy: strategyOf(s) }));
        for (const x of validateRef(schema, value, { partial: name === "start_page_observation" })) fail(at, `輸入 ${name} 不符契約：${x}`);
      }
      for (const text of c.input?.strategy_rules ?? []) if (!RULE_TEXTS.has(text)) fail(at, `策略規則不在契約目錄：${text}`);
      if (c.current_observation) for (const x of validateRef("observation.schema.json", c.current_observation, { partial: true })) fail(at, `目前畫面不符契約：${x}`);
      for (const h of c.tool_history ?? []) {
        if (!toolInput(h.tool)) { fail(at, `契約沒有工具 ${h.tool}`); continue; }
        for (const x of [...validate(toolInput(h.tool), h.input), ...validateRef("observation.schema.json#/$defs/toolResult", h.result, { partial: true })]) fail(at, `工具往返不符契約：${x}`);
      }
      for (const id of [expected.first_action_element, expected.next_action_not?.elementId].filter(Boolean)) if (!c.current_observation.elements.some((e) => e.elementId === id)) fail(at, `預期引用了不存在的 ${id}`);
      if (expected.outcome && expected.criteria) {
        const stop = c.input.executor_stop_reason;
        const got = derive.deriveOutcome({ stopReason: stop === "persona_ended" ? "persona_gave_up" : stop, judgmentStatus: "judged", judgment: { ...verdicts(Object.values(expected.criteria)), blockedReason: expected.blockedReason } }, REASONS).outcome;
        if (got !== expected.outcome) fail(at, `依契約規則重算為 ${got}，與預期結果不同`);
        if (Object.keys(expected.criteria).length !== c.input.success_criteria.length) fail(at, "預期沒有涵蓋每條成功條件");
      }
      if (c.prompt === "static-change-edits") {
        const edits = expected.reference_edits, items = c.input.confirmed_plan_items;
        if (!Array.isArray(edits)) fail(at, "缺少參考修改");
        else {
          for (const x of [...validateRef("model-outputs.schema.json#/$defs/fileEdits", { edits }), ...editProblems(edits, items, c.input.source_files)]) fail(at, `參考修改無法套用：${x}`);
          if (!same([...new Set(edits.map((e) => e.planItemId))].sort(), [...(expected.planItemIds ?? [])].sort())) fail(at, "參考修改的項目與預期不同");
        }
        const listed = new Set(items.flatMap((x) => x.files));
        if (!same([...listed].sort(), Object.keys(c.input.source_files).sort())) fail(at, "提供的檔案與計畫項目列出的不同");
      }
      const known = new Set((c.input?.evidence ?? []).map((e) => e.evidenceId));
      for (const a of [...(c.input?.action_log ?? []), ...(c.input?.action_logs ?? [])]) if (a.afterEvidenceId && !known.has(a.afterEvidenceId)) fail(at, `操作紀錄引用了不存在的 ${a.afterEvidenceId}`);      const sent = JSON.stringify([c.input, c.tool_history, c.current_observation]);
      for (const secret of Object.values(c.withheld ?? {})) if (sent.includes(secret)) fail(at, `不得提供的內容出現在輸入：${secret}`);
      for (const [, id] of JSON.stringify(expected).matchAll(/"((?:act|evd|att|crt)_\w+)"/g)) if (!sent.includes(`"${id}"`)) fail(at, `預期引用了不存在的 ${id}`);
      const defined = new Set((c.input?.success_criteria ?? []).map((s) => s.criterionId));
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

// 評估專用、不屬於產品契約的名稱。
const EVAL_NAMES = ["forbidden_inputs", "must_not", "tool_history", "current_observation", "check-cases", "progress_replay", "reference_edits"];

const data = load();

if (process.argv.includes("--self-test")) {
  const find = (d, id) => d.cases.find((c) => c.id === id);
  const faults = [
    ["ID 重複", (d) => { d.cases.push(structuredClone(d.cases[0])); }, "ID 重複"],
    ["提示檔不存在", (d) => { delete d.prompts["issue-analysis"]; }, "找不到提示檔"],
    ["缺少情境 F10", (d) => { d.cases = d.cases.filter((c) => !c.scenarios.includes("F10")); }, "缺少情境 F10"],
    ["缺少惡意指令反例", (d) => { d.cases.forEach((c) => { c.tags = c.tags.filter((t) => t !== "page_injection"); }); }, "缺少反例 page_injection"],
    ["未知任務結果", (d) => { find(d, "OUT-01").expected.outcome = "success"; }, "未知結果"],
    ["引用不存在的證據", (d) => { find(d, "OUT-01").expected.evidenceIds = ["evd_99"]; }, "不存在的 evd_99"],
    ["隱藏內容混入輸入", (d) => { find(d, "BND-01").input.task_goal += "CANARY-HIDDEN-7Q"; }, "不得提供的內容"],
    ["操作步驟收到成功條件", (d) => { find(d, "BND-01").input.success_criteria = []; }, "不在提示允許清單"],
    ["停止次數預期錯誤", (d) => { find(d, "RUL-01").expected.stop_after = 2; }, "與預期不同"],
    ["提示使用未宣告輸入", (d) => { d.prompts["action-decision"] = d.prompts["action-decision"].replace("{{task_goal}}", "{{task_goal}}{{success_criteria}}"); }, "未宣告的輸入"],
    ["提示使用舊的判定名稱", (d) => { d.prompts["issue-analysis"] = d.prompts["issue-analysis"].replaceAll("blocker", "blocking"); }, "契約沒有的名稱 blocking"],
    ["提示輸出欄位與契約不同", (d) => { d.prompts["issue-analysis"] = d.prompts["issue-analysis"].replaceAll("observedFact", "observed_fact"); }, "契約沒有欄位 observed_fact"],
    ["提示使用契約沒有的工具", (d) => { d.prompts["action-decision"] = d.prompts["action-decision"].replace('"tool": "click"', '"tool": "tap"'); }, "契約沒有工具 tap"],
    ["提示改了內容沒有更新雜湊", (d) => { d.prompts["persona-generation"] += "\n"; }, "雜湊不同"],
    ["manifest 的提示名稱與契約不同", (d) => { d.manifest.prompts[3].id = "outcome-judgement"; }, "提示清單與契約"],
    ["manifest 版本與契約範例不同", (d) => { d.manifest.prompts[2].version = "2.1.0"; }, "與 manifest 版本不同"],
    ["案例使用暫用欄位名", (d) => { const e = find(d, "OUT-01").input.evidence[0]; e.id = e.evidenceId; delete e.evidenceId; }, "契約沒有欄位 id"],
    ["案例使用未知停止原因", (d) => { find(d, "OUT-03").input.executor_stop_reason = "no_progress"; }, "不在契約列舉內"],
    ["判定案例洩露 Persona 主張", (d) => { find(d, "OUT-02").input.executor_stop_reason = "persona_claimed_completed"; }, "不在契約列舉內"],
    ["策略規則文字自行改寫", (d) => { find(d, "PER-05").input.strategy_rules = ["先搜尋"]; }, "策略規則不在契約目錄"],
    ["錯誤前已有成功證據卻預期執行錯誤", (d) => { find(d, "OUT-12").expected.outcome = "execution_error"; }, "依契約規則重算為 completed"],
    ["中斷任務預期為完成", (d) => { find(d, "RUL-11").expected.outcome = "completed"; }, "與預期不同"],
    ["問題等級與門檻不符", (d) => { find(d, "ISS-06").expected.issues[0].severity = "major"; }, "依操作計算的等級為 minor"],
    ["文件的策略文字與目錄不同", (d) => { d.docs["docs/ai/persona-strategy.md"] = d.docs["docs/ai/persona-strategy.md"].replace("先從選單或分類找", "先看選單"); }, "規則文字與契約目錄不同"],
    ["文件使用契約沒有的欄位", (d) => { d.docs["docs/ai/README.md"] += "`actorClaim`"; }, "契約沒有的名稱 actorClaim"],
    ["參考修改的原文出現兩次", (d) => { find(d, "EDT-02").expected.reference_edits[0].oldText = '<a href="story.html">'; }, "的原文出現 2 次"],
    ["參考修改超出計畫檔案", (d) => { find(d, "EDT-05").expected.reference_edits[0].path = "reserve.html"; }, "不在計畫項目的檔案範圍"],
    ["修改案例多給了計畫外的檔案", (d) => { find(d, "EDT-01").input.source_files["secret.js"] = ""; }, "提供的檔案與計畫項目列出的不同"],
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
console.log("格式檢查通過：ID、提示引用、輸入邊界、證據引用、規則重算、情境與反例涵蓋，以及名稱與格式符合 contracts/");
console.log("模型實測：未執行");
