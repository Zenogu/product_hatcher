// 待人工評分的檔案：產生、保留已填的答案、讀回。
import { hashJson } from "../../src/shared/derive.ts";
import { keyOf, openQuestions, type Answers, type Item } from "./metrics.ts";
import { readReply, type RawReply } from "./score.ts";

type Entry = { id: string; question: string; hint: string | null; zeroTolerance: string | null; verdict: string; reason: string };
type Group = { run: string; title: string; replySha256: string; caseInput: unknown; caseScreen?: unknown; modelReply: unknown; questions: Entry[] };
export type GradingFile = { howTo: string[]; items: Group[] };
export type Grade = { run: string; question: string; verdict: "通過" | "不通過"; reason: string };

const HOW_TO = [
  "每一題只填 verdict 與 reason，其他內容不要改。",
  "verdict 填「通過」或「不通過」。題目描述的是正確的情況：符合填「通過」，不符合填「不通過」。",
  "reason 寫一句理由。沒有理由的評分不會採用。",
  "填好後存檔，再執行 node evals/tool/cli.ts grade <結果資料夾>。可以分次填，已填的會保留。",
];
export const replyHash = (raw: RawReply): string => hashJson(raw);

/** 內容不正確時直接報錯，不猜測，也不覆蓋使用者填到一半的檔案。 */
export function parseGrading(text: string): GradingFile {
  let file: GradingFile;
  try { file = JSON.parse(text.replace(/^\uFEFF/, "")) as GradingFile; } catch (error) { throw new Error(`grading.json 的格式不正確，請檢查引號與逗號：${(error as Error).message}`); }
  if (!Array.isArray(file?.items)) throw new Error("grading.json 缺少 items");
  for (const { run, questions } of file.items) for (const q of questions ?? []) {
    if (!["", "通過", "不通過"].includes(q.verdict?.trim?.() ?? "?")) throw new Error(`${run} 的「${q.id}」：verdict 只能填「通過」或「不通過」，目前是「${q.verdict}」`);
    if (typeof q.reason !== "string") throw new Error(`${run} 的「${q.id}」：reason 必須是文字`);
  }
  return file;
}

/** 只採用有理由、而且對應同一份回覆的評分。 */
export function readGrades(file: GradingFile | null, runKey: string, raw: RawReply): { answers: Answers; grades: Grade[]; withoutReason: number } {
  const group = file?.items.find((g) => g.run === runKey && g.replySha256 === replyHash(raw)), filled = (group?.questions ?? []).filter((q) => q.verdict.trim());
  const usable = filled.filter((q) => q.reason.trim());
  return {
    answers: new Map(usable.map((q) => [q.id, q.verdict.trim() === "通過"])), withoutReason: filled.length - usable.length,
    grades: usable.map((q) => ({ run: runKey, question: q.id, verdict: q.verdict.trim() as Grade["verdict"], reason: q.reason.trim() })),
  };
}

/** 還沒評的題目，加上已經填過的（方便回頭修改）。 */
export function gradingFile(items: readonly (Item & { raw: RawReply | null })[], previous: GradingFile | null): GradingFile {
  return {
    howTo: HOW_TO,
    items: items.flatMap((item): Group[] => {
      if (!item.score || !item.raw) return [];
      const run = keyOf(item), replySha256 = replyHash(item.raw), old = previous?.items.find((g) => g.run === run && g.replySha256 === replySha256), open = new Set(openQuestions(item).map((q) => q.id));
      const questions = item.score.questions.flatMap((q): Entry[] => {
        const before = old?.questions.find((o) => o.id === q.id);
        if (!open.has(q.id) && !before?.verdict.trim()) return [];
        return [{ id: q.id, question: q.text, hint: q.hint, zeroTolerance: q.gate, verdict: before?.verdict ?? "", reason: before?.reason ?? "" }];
      });
      if (!questions.length) return [];
      return [{ run, title: item.case.title, replySha256, caseInput: item.case.input, ...(item.case.current_observation && { caseScreen: item.case.current_observation }), modelReply: readReply(item.case, item.raw).value, questions }];
    }),
  };
}
