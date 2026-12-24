// 任務編輯表單的內容、檢查與排列。數量與上限一律取自契約，不在這裡寫死。
import taskSpecSchema from "../../../contracts/schemas/task-specification.schema.json" with { type: "json" };
import type { Task, Tasks } from "../../shared/generated/api.schema.d.ts";
import { textError } from "../format.ts";
import { normalizeUrl } from "./site-form.ts";

const fields = taskSpecSchema.$defs.task.properties, range = ({ minimum, maximum, default: initial }: { minimum: number; maximum: number; default: number }) => ({ min: minimum, max: maximum, initial });
export const RULES = {
  tasks: { min: taskSpecSchema.properties.tasks.minItems, max: taskSpecSchema.properties.tasks.maxItems },
  maxActions: range(fields.maxActions), noProgressLimit: range(fields.noProgressLimit),
  criteria: fields.successCriteria.maxItems, boundaries: fields.stopBoundaries.maxItems, labels: fields.stopBoundaries.items.properties.blockedLabels.maxItems,
  availableData: fields.availableData.maxItems, requiredData: fields.startConditions.properties.requiredData.maxItems, origins: fields.allowedScope.properties.origins.maxItems,
};
const SHORT = 200, TEXT = 4000;

type Criterion = Task["successCriteria"][number];
export type TaskForm = {
  taskId: string; name: string; goal: string; startUrl: string;
  session: Task["startConditions"]["session"]; login: Task["startConditions"]["login"]; credentialRef: string | null; prerequisiteTaskIds: string[];
  /** 多行欄位：一行一項。 */
  availableData: string; requiredData: string; origins: string;
  criteria: { criterionId: string; description: string; check: Criterion["check"]; expected: string }[];
  maxActions: string; noProgressLimit: string; scope: string;
  boundaries: { boundaryId: string; description: string; labels: string }[];
  missing: string;
};
/** 鍵是欄位名稱，例如 name、criteria.0.expected。 */
export type TaskErrors = Record<string, string>;

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;
export const newCriterion = (): TaskForm["criteria"][number] => ({ criterionId: newId("crt"), description: "", check: "semantic", expected: "" });
export const newBoundary = (): TaskForm["boundaries"][number] => ({ boundaryId: newId("bnd"), description: "", labels: "" });

const join = (items: readonly string[]) => items.map((item) => item.replace(/\s*\n\s*/g, " ")).join("\n");
const lines = (text: string) => [...new Set(text.split("\n").map((line) => line.trim()).filter(Boolean))];
/** 沒改過的清單原樣保留，包含內容本身有換行的項目。 */
const listOf = (text: string, before: readonly string[] | undefined) => (before && join(before) === text ? [...before] : lines(text));

export const formOf = (task: Task): TaskForm => ({
  taskId: task.taskId, name: task.name, goal: task.goal, startUrl: task.startConditions.startUrl, session: task.startConditions.session, login: task.startConditions.login,
  credentialRef: task.startConditions.credentialRef, prerequisiteTaskIds: task.startConditions.prerequisiteTaskIds,
  availableData: join(task.availableData), requiredData: join(task.startConditions.requiredData), origins: join(task.allowedScope.origins),
  criteria: task.successCriteria.map((c) => ({ ...c, expected: c.expected ?? "" })), maxActions: String(task.maxActions), noProgressLimit: String(task.noProgressLimit),
  scope: task.allowedScope.description, boundaries: task.stopBoundaries.map((b) => ({ boundaryId: b.boundaryId, description: b.description, labels: join(b.blockedLabels) })), missing: task.missingConditionHandling,
});

/** 新增任務的起始內容；網站沿用第一個任務，次數用契約預設值。 */
export function blankForm(projectUrl: string, first: Task | undefined): TaskForm {
  const origins = first?.allowedScope.origins ?? [new URL(projectUrl).origin];
  return {
    taskId: newId("tsk"), name: "", goal: "", startUrl: projectUrl, session: "fresh", login: "not_required", credentialRef: null, prerequisiteTaskIds: [], availableData: "", requiredData: "",
    origins: join(origins), criteria: [newCriterion()], maxActions: String(RULES.maxActions.initial), noProgressLimit: String(RULES.noProgressLimit.initial),
    scope: first?.allowedScope.description ?? `只在 ${new URL(projectUrl).host} 內操作。`, boundaries: [], missing: "標示為條件不足，停止這個任務。",
  };
}

/** 只寫到網站名稱才接受；結尾多一個 / 會自動去掉。 */
function originOf(text: string): string | null {
  const url = normalizeUrl(text);
  return url && url === `${new URL(url).origin}/` ? new URL(url).origin : null;
}
const numberError = (text: string, { min, max }: { min: number; max: number }) => (/^\d+$/.test(text.trim()) && Number(text) >= min && Number(text) <= max ? null : `請填 ${min} 到 ${max} 之間的數字。`);
const listError = (items: string[], max: number, length = TEXT) => (items.length > max ? `最多 ${max} 項，目前 ${items.length} 項。` : items.some((x) => [...x].length > length) ? `每項最多 ${length} 字。` : null);

export function readForm(form: TaskForm, before?: Task): { task: Task; errors: TaskErrors } {
  const errors: TaskErrors = {}, check = (key: string, error: string | null) => { if (error) errors[key] = error; };
  const availableData = listOf(form.availableData, before?.availableData), requiredData = listOf(form.requiredData, before?.startConditions.requiredData);
  const originLines = lines(form.origins), origins = originLines.map(originOf), startUrl = normalizeUrl(form.startUrl);

  check("name", textError(form.name, SHORT, "請填寫任務名稱。"));
  check("goal", textError(form.goal, TEXT, "請寫出要完成什麼。"));
  check("startUrl", !startUrl ? "網址要以 http:// 或 https:// 開頭，且不能包含帳號密碼。" : origins.length > 0 && !origins.includes(null) && !origins.includes(new URL(startUrl).origin) ? "起始網址必須在可以操作的網站內。" : null);
  check("availableData", listError(availableData, RULES.availableData));
  check("requiredData", listError(requiredData, RULES.requiredData));
  form.criteria.forEach((c, i) => {
    check(`criteria.${i}.description`, textError(c.description, TEXT, "請寫一項能從畫面看到的結果。"));
    if (c.check !== "semantic") check(`criteria.${i}.expected`, textError(c.expected, TEXT, "請填寫要出現的文字。"));
  });
  check("maxActions", numberError(form.maxActions, RULES.maxActions));
  check("noProgressLimit", numberError(form.noProgressLimit, RULES.noProgressLimit));
  check("origins", originLines.length === 0 ? "請至少填一個網站。" : origins.includes(null) ? "請只寫到網站名稱，例如 https://www.example.com，後面不要加頁面路徑。" : listError(originLines, RULES.origins));
  check("scope", textError(form.scope, TEXT, "請說明可以操作的範圍。"));
  form.boundaries.forEach((b, i) => {
    const labels = lines(b.labels);
    check(`boundaries.${i}.description`, textError(b.description, TEXT, "請填寫說明，或移除這一項。"));
    check(`boundaries.${i}.labels`, labels.length === 0 ? "請至少填一個按鈕文字。" : listError(labels, RULES.labels, SHORT));
  });
  check("missing", textError(form.missing, TEXT, "請說明缺少條件時怎麼處理。"));

  const task = {
    taskId: form.taskId, name: form.name.trim(), goal: form.goal.trim(), personaScope: "all", availableData,
    startConditions: { startUrl: startUrl ?? form.startUrl, session: form.session, login: form.login, credentialRef: form.login === "logged_in" ? form.credentialRef : null, requiredData, prerequisiteTaskIds: form.prerequisiteTaskIds },
    successCriteria: form.criteria.map((c) => ({ criterionId: c.criterionId, description: c.description.trim(), check: c.check, expected: c.check === "semantic" ? null : c.expected.trim() })),
    maxActions: Number(form.maxActions), noProgressLimit: Number(form.noProgressLimit),
    allowedScope: { origins: [...new Set(origins)], description: form.scope.trim() },
    stopBoundaries: form.boundaries.map((b) => ({ boundaryId: b.boundaryId, description: b.description.trim(), blockedLabels: listOf(b.labels, before?.stopBoundaries.find((x) => x.boundaryId === b.boundaryId)?.blockedLabels) })),
    missingConditionHandling: form.missing.trim(),
  } as Task;
  return { task, errors };
}

/** 後端指出的欄位換成表單欄位；不屬於這個任務或對不上的回 null。 */
export function errorKey(path: string, index: number): string | null {
  const [, at, rest = ""] = /^\/tasks\/(\d+)\/(.+)$/.exec(path) ?? [];
  if (Number(at) !== index) return null;
  const field = rest.split("/").filter((part) => part !== "startConditions" && part !== "allowedScope")[0]!;
  return ["startUrl", "credentialRef", "origins", "name", "goal", "maxActions", "noProgressLimit"].includes(field) ? field : null;
}

// ---- 排列 ----

/** 移動一格。會破壞先後關係時不移動，回傳原因。 */
export function moveTask(tasks: readonly Task[], from: number, step: -1 | 1): { tasks: Tasks } | { reason: string } {
  const next = [...tasks], [moved] = next.splice(from, 1);
  next.splice(from + step, 0, moved!);
  // 交換的兩個任務中，移動後在後面的是 later。
  const top = Math.min(from, from + step), earlier = next[top]!, later = next[top + 1]!;
  if (earlier.startConditions.prerequisiteTaskIds.includes(later.taskId)) return { reason: `「${earlier.name}」要先完成「${later.name}」，不能排到它前面。要調整的話，請先編輯「${earlier.name}」的「要先完成的任務」。` };
  const linked = next.findIndex((task, i) => task.startConditions.session === "continue" && (i === 0 || next[i - 1]!.taskId !== tasks[tasks.indexOf(task) - 1]?.taskId));
  if (linked >= 0) return { reason: `「${next[linked]!.name}」要接續前一個任務的瀏覽器，移動後會接到別的任務。請先把它改成「全新」再移動。` };
  return { tasks: next as unknown as Tasks };
}

/** 刪除一個任務，並修正其他任務對它的依賴；notes 要在刪除前給使用者看。 */
export function removeTask(tasks: readonly Task[], taskId: string): { tasks: Tasks; notes: string[] } {
  const index = tasks.findIndex((task) => task.taskId === taskId), notes: string[] = [];
  const next = tasks.flatMap((task, i): Task[] => {
    if (i === index) return [];
    const { prerequisiteTaskIds, session } = task.startConditions, needs = prerequisiteTaskIds.includes(taskId), follows = i === index + 1 && session === "continue";
    if (needs) notes.push(`「${task.name}」原本要先完成這個任務，刪除後不再需要。`);
    if (follows) notes.push(`「${task.name}」原本接續這個任務的瀏覽器，刪除後改成全新的瀏覽器。`);
    return [needs || follows ? { ...task, startConditions: { ...task.startConditions, prerequisiteTaskIds: prerequisiteTaskIds.filter((id) => id !== taskId), session: follows ? "fresh" : session } } : task];
  });
  return { tasks: next as unknown as Tasks, notes };
}
