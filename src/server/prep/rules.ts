// 人設與任務說明書的程式檢查。規則編號見 contracts/scripts/rules.mjs。
import { readFileSync } from "node:fs";
import type { Persona, PersonaSet } from "../../shared/generated/persona-set.schema.d.ts";
import type { Task, TaskSpecification } from "../../shared/generated/task-specification.schema.d.ts";
import { diversityProblems, isProductAddress, sha256, type StrategyCatalog } from "../../shared/derive.ts";

export type ReviewItem = TaskSpecification["reviewItems"][number];
export type Problem = { path: string; message: string };

type LabelledCatalog = Omit<StrategyCatalog, "fields"> & { fields: (StrategyCatalog["fields"][number] & { label: string })[] };
const catalog: LabelledCatalog = JSON.parse(readFileSync(new URL("../../../contracts/catalog/persona-strategy.v1.json", import.meta.url), "utf8"));

/** 六位的差異檢查（R05）。訊息會直接顯示，所以把欄位名稱換成畫面上的說法。 */
export function diversityCheck(personas: Pick<Persona, "strategy">[]): { passed: boolean; problems: string[] } {
  const problems = diversityProblems(personas.map((p) => p.strategy), catalog)
    .map((text) => catalog.fields.reduce((out, f) => out.replaceAll(f.field, `「${f.label}」`), text).replace("位的策略差異不足", `位的做事方式太相似，至少要有 ${catalog.minDifferentFieldsPerPair} 項不同`));
  return { passed: problems.length === 0, problems };
}

/** 本工具自己的位址（R23），包含改用其他埠啟動時的那個埠。 */
export function isOwnAddress(url: string, port: number): boolean {
  const target = new URL(url);
  if (Number(target.port || (target.protocol === "https:" ? 443 : 80)) === port) target.port = "4310";
  return isProductAddress(target.href);
}

const STEPS = /(左|右)(上|下)角|點(擊|選)?.*(按鈕|選單|「)|按下|再按|網址列|頁尾|導覽列/;

/** 任務目標是否寫出步驟、位置或畫面上的名稱。回傳提醒文字；沒有就是 null。只是提醒，不阻擋。 */
export function leakLint(goal: string, visibleLabels: readonly string[]): string | null {
  if (STEPS.test(goal)) return "任務目標像是在說明位置或操作步驟，可能透露答案。請只寫要達成什麼。";
  // 一個字的標籤幾乎都會碰巧出現在一般句子裡，不列入。
  const label = visibleLabels.map((x) => x.trim()).filter((x) => x.length > 1 && goal.includes(x)).sort((a, b) => b.length - a.length)[0];
  return label ? `任務目標提到畫面上的「${label.slice(0, 200)}」，可能透露入口。請改用意思相同的一般說法。` : null;
}

/** 同一任務同一種提醒只有一筆，編號固定，內容沒變時雜湊也不變。 */
const programItem = (kind: ReviewItem["kind"], taskId: string, message: string): ReviewItem =>
  ({ reviewItemId: `rvi_${sha256(`${kind}/${taskId}`).slice(0, 32)}`, kind, source: "program", taskId, message });

/**
 * 由程式產生的提醒，每次儲存都重新計算。
 * visibleLabels 為 null 表示目前沒有起始頁的觀察（例如重新啟動後）：目標沒改的任務沿用上次的提醒。
 */
export function programReviewItems(tasks: readonly Task[], personas: readonly Persona[], visibleLabels: readonly string[] | null, previous: Pick<TaskSpecification, "tasks" | "reviewItems"> | null): ReviewItem[] {
  return tasks.flatMap((task) => {
    const items: ReviewItem[] = [], { login, credentialRef } = task.startConditions;
    if (login === "logged_in" && !credentialRef) items.push(programItem("missing_credential", task.taskId, "這個任務要先登入，但還沒有選測試帳號。"));
    const known = visibleLabels === null && previous?.tasks.some((t) => t.taskId === task.taskId && t.goal === task.goal)
      ? previous.reviewItems.find((x) => x.kind === "leak_risk" && x.source === "program" && x.taskId === task.taskId)?.message : null;
    const leak = leakLint(task.goal, visibleLabels ?? []) ?? known;
    if (leak) items.push(programItem("leak_risk", task.taskId, leak));
    // 相等也來不及：第 N 次沒反應就停止，沒有機會換方法。
    const late = personas.filter((p) => p.strategy.switchAfter >= task.noProgressLimit);
    if (late.length) items.push(programItem("strategy_limit_conflict", task.taskId,
      `這個任務連續 ${task.noProgressLimit} 次沒有進展就會停止，但${late.map((p) => `「${p.name}」`).join("、")}也要至少這麼多次沒反應才換方法，這項做事方式來不及生效。`));
    return items;
  });
}

const repeated = (values: string[]) => values.filter((v, i) => values.indexOf(v) !== i);

/** Schema 檢查不到的跨欄位規則（R01、R04、R23）。path 是相對於 tasks 所在物件的 JSON Pointer。 */
export function taskProblems(tasks: readonly Task[], { port, credentialRefs }: { port: number; credentialRefs: readonly string[] }): Problem[] {
  const out: Problem[] = [], add = (path: string, message: string) => { out.push({ path, message }); };
  const taskIds = tasks.map((t) => t.taskId), criterionIds = tasks.flatMap((t) => t.successCriteria.map((c) => c.criterionId));
  if (repeated(taskIds).length) add("/tasks", "任務的識別碼重複。");
  if (repeated(criterionIds).length) add("/tasks", "成功條件的識別碼重複。");
  tasks.forEach((task, i) => {
    const at = `/tasks/${i}`, { startUrl, session, credentialRef, prerequisiteTaskIds } = task.startConditions, { origins } = task.allowedScope;
    if (i === 0 && session !== "fresh") add(`${at}/startConditions/session`, "第一個任務不能接續前一個任務。");
    if (!prerequisiteTaskIds.every((id) => taskIds.slice(0, i).includes(id))) add(`${at}/startConditions/prerequisiteTaskIds`, "要先完成的任務必須排在前面。");
    if (credentialRef && !credentialRefs.includes(credentialRef)) add(`${at}/startConditions/credentialRef`, "這個測試帳號不在專案的登入條件中，請重新選擇。");
    origins.forEach((origin, n) => {
      if (!URL.canParse(origin)) add(`${at}/allowedScope/origins/${n}`, "網址格式不正確。");
      else if (new URL(origin).origin !== origin) add(`${at}/allowedScope/origins/${n}`, `請寫成 ${new URL(origin).origin}`);
      else if (isOwnAddress(origin, port)) add(`${at}/allowedScope/origins/${n}`, "不能測試本工具自己的網址。");
    });
    if (!URL.canParse(startUrl)) add(`${at}/startConditions/startUrl`, "網址格式不正確。");
    else if (isOwnAddress(startUrl, port)) add(`${at}/startConditions/startUrl`, "不能測試本工具自己的網址。");
    else if (!origins.includes(new URL(startUrl).origin)) add(`${at}/startConditions/startUrl`, "起始網址必須在可以操作的網站內。");
  });
  return out;
}

/** 儲存時必須是原來的六位：不能新增、刪除或重複。 */
export const samePersonas = (before: PersonaSet["personas"], after: PersonaSet["personas"]): boolean =>
  JSON.stringify(before.map((p) => p.personaId).sort()) === JSON.stringify(after.map((p) => p.personaId).sort());
