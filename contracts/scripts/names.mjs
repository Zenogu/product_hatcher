// 契約名稱檢查的共用工具（無外部相依）：contracts/ 與 evals/ 的檢查都用這一份，避免兩邊再次使用不同名稱。
import { readdirSync, readFileSync } from "node:fs";
import * as derive from "./derive.mjs";

const ROOT = new URL("../", import.meta.url);
const json = (p) => JSON.parse(readFileSync(new URL(p, ROOT), "utf8"));
const list = (dir) => readdirSync(new URL(dir, ROOT)).filter((f) => f.endsWith(".json")).map((f) => dir + f);

export const contract = {
  schemas: Object.fromEntries(list("schemas/").map((f) => [f.slice("schemas/".length), json(f)])),
  steps: json("model-tools/model-steps.v1.json"),
  tools: json("model-tools/tools.v1.json").tools,
  strategy: json("catalog/persona-strategy.v1.json"),
};
export const enumOf = (name) => contract.schemas["common.schema.json"].$defs[name].enum;

// 文件與提示中可以使用的名稱：契約 JSON 出現過的欄位、列舉值與識別，加上參考演算法的函式名。
export function vocabulary() {
  const words = new Set(Object.keys(derive));
  const visit = (x) => {
    if (typeof x === "string") { if (/^[\w.-]+$/.test(x)) for (const w of [x, ...x.split(".")]) words.add(w); }
    else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) { if (!Array.isArray(x)) words.add(k); visit(v); }
  };
  for (const f of ["schemas/", "catalog/", "model-tools/", "api/"].flatMap(list)) visit(json(f));
  return words;
}
// 找出 Markdown 行內程式碼中，看起來像欄位或列舉、但契約沒有的名稱（snake_case、camelCase）；連字號名稱多半是檔名，只擋已停用的提示名稱。
// Claude API 的參數與本專案指令名稱，不屬於契約，文件可以引用。
export const API_NAMES = ["tool_use", "tool_result", "tool_choice", "budget_tokens", "clear_tool_uses", "clear_tool_uses_20250919", "drop_block", "prefix_mismatch_behavior", "max_tokens", "stop_reason", "schema_enforcement_failed", "cache_control", "disable_parallel_tool_use", "model_context_window_exceeded", "oversized_image", "browser_toolset_20260801", "read_page", "form_input", "end_turn", "top_p", "top_k", "output_config", "cache_read_input_tokens"];
const RETIRED = new Set(["blocking", "outcome-judgement"]);
export function unknownNames(markdown, words, allowed = new Set()) {
  const inline = [...markdown.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)].flatMap((m) => m[1].split(/[\s,/:=.()[\]{}"']+/));
  return [...new Set(inline.filter((t) => RETIRED.has(t) || (/^[a-z][A-Za-z0-9]*$/.test(t) && /[A-Z]/.test(t)) || /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(t)).filter((t) => !words.has(t) && !allowed.has(t)))];
}

// 小型 schema 檢查，只支援模型輸入、輸出與工具用到的關鍵字；遇到不認得的關鍵字直接報錯，不默默略過。
// partial=true：允許省略必填欄位（評估案例的畫面節錄），但不允許多出或用錯名稱。
const KNOWN = new Set(["$schema", "$id", "$defs", "$ref", "title", "description", "type", "properties", "required", "additionalProperties", "items", "enum", "const", "anyOf", "allOf", "pattern", "format", "minItems", "maxItems", "uniqueItems", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "default", "if", "then", "else"]);
const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
export function resolve(ref, file) {
  const [name, pointer = ""] = ref.split("#"), at = name || file;
  const schema = pointer.split("/").slice(1).reduce((o, k) => o?.[k], contract.schemas[at]);
  if (!schema) throw new Error(`找不到 schema：${ref}`);
  return { schema, file: at };
}
export function validate(schema, value, { file = "", partial = false, path = "" } = {}) {
  const go = (s, v, p, f = file) => validate(s, v, { file: f, partial, path: p });
  if (schema === true) return [];
  if (schema === false) return [`${path} 不允許`];
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) throw new Error(`檢查工具不支援關鍵字 ${k}`);
  const out = [], bad = (m) => out.push(`${path || "/"} ${m}`), t = typeOf(value);
  if (schema.$ref) { const r = resolve(schema.$ref, file); out.push(...go(r.schema, value, path, r.file)); }
  if (schema.type) { const ok = [schema.type].flat(); if (!ok.includes(t) && !(ok.includes("integer") && Number.isInteger(value))) return [...out, `${path || "/"} 型別應為 ${ok}`]; }
  if (schema.enum && !schema.enum.includes(value)) bad(`${JSON.stringify(value)} 不在契約列舉內`);
  if ("const" in schema && schema.const !== value) bad(`應為 ${JSON.stringify(schema.const)}`);
  if (schema.pattern && t === "string" && !new RegExp(schema.pattern, "u").test(value)) bad(`${JSON.stringify(value)} 格式不符`);
  if (schema.minLength && t === "string" && value.length < schema.minLength) bad("不可為空");
  if (t === "number" && (value < schema.minimum || value > schema.maximum)) bad("數值超出範圍");
  if (schema.anyOf) { const tries = schema.anyOf.map((s) => go(s, value, path)); if (!tries.some((e) => !e.length)) out.push(...tries.sort((a, b) => a.length - b.length)[0]); }
  schema.allOf?.forEach((s) => out.push(...go(s, value, path)));
  if (schema.if) { const branch = go(schema.if, value, path).length ? schema.else : schema.then; if (branch) out.push(...go(branch, value, path)); }
  if (t === "array") { if (value.length < schema.minItems || value.length > schema.maxItems) bad("項目數不符"); if (schema.items) value.forEach((v, i) => out.push(...go(schema.items, v, `${path}/${i}`))); }
  if (t === "object") {
    if (!partial) for (const k of schema.required ?? []) if (!(k in value)) bad(`缺少 ${k}`);
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, k)) out.push(...go(schema.properties[k], v, `${path}/${k}`));
      else if (schema.additionalProperties === false) bad(`契約沒有欄位 ${k}`);
      else if (typeof schema.additionalProperties === "object") out.push(...go(schema.additionalProperties, v, `${path}/${k}`));
    }
  }
  return out;
}
export const validateRef = (ref, value, options = {}) => { const r = resolve(ref, ""); return validate(r.schema, value, { ...options, file: r.file }); };
