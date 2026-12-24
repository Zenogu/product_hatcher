// 載入 contracts/schemas，提供驗證函式。後端使用；前端只用 generated/ 的型別。
import { readdirSync, readFileSync } from "node:fs";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const BASE = "https://contracts.local/v1/";
const SCHEMAS = new URL("../../contracts/schemas/", import.meta.url);

const ajv = new Ajv2020({ strict: true, strictTypes: false, strictRequired: false, allErrors: true });
addFormats.default(ajv);
for (const file of readdirSync(SCHEMAS)) if (file.endsWith(".json")) ajv.addSchema(JSON.parse(readFileSync(new URL(file, SCHEMAS), "utf8")));

/** ref 的寫法與 endpoints.v1.json 相同，例如 "api.schema.json#/$defs/settings"。 */
export function validator<T = unknown>(ref: string): ValidateFunction<T> {
  const validate = ajv.getSchema<T>(BASE + ref);
  if (!validate) throw new Error(`找不到 schema：${ref}`);
  return validate as ValidateFunction<T>;
}
