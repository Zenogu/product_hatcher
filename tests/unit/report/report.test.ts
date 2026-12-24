import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { validator } from "../../../src/shared/contracts.ts";
import { chartData } from "../../../src/shared/chart-data.ts";
import { actionResult, actionText, previewLabel, reasonLabel, reviewLabel, stopLabel } from "../../../src/report/labels.ts";
import { canAnalyze, indexReport, invalidRows, numberIssues } from "../../../src/report/model.ts";
import * as cases from "./fixtures.ts";

// 測試的型別設定不含 JSX，因此元件以變數路徑載入。
const entry = new URL("../../../src/report/index.ts", import.meta.url).href;
const { Report } = await import(/* @vite-ignore */ entry);
const html = (data: any) => renderToStaticMarkup(createElement(Report, { data, imageUrl: (e: any) => e.resourcePath }));
const text = (data: any) => html(data).replace(/<[^>]+>/g, "");

const variants = {
  full: cases.example("run_full"), stopped: cases.example("run_stopped"), revised: cases.example("run_revised"),
  analyzing: cases.analyzing(), analysisFailed: cases.analysisFailed(), noIssues: cases.noIssues(), aborted: cases.aborted(), closed: cases.closed(), nothingRun: cases.nothingRun(), partialAnalyzed: cases.partialAnalyzed(),
};

test("測試用的各種狀態本身符合契約格式", () => {
  const validate = validator("run-export.schema.json");
  for (const [name, data] of Object.entries(variants)) expect(validate(data) ? [] : validate.errors, name).toEqual([]);
});

describe("各種報告狀態", () => {
  test("完整報告：問題、推測觀察與無效項目分開", () => {
    const t = text(variants.full);
    expect(t).toContain("AI 模擬");
    expect(t).toContain(variants.full.disclaimer);
    expect(t).toContain("問題清單（2）");
    expect(t).toContain("親子活動・任務 2・2 位人設：示意人設一、示意人設四");
    expect(t).toContain("待驗證觀察（1）");
    expect(t).toContain("沒有有效結果的項目（7）");
    expect(t).toContain("6 位人設・查借閱紀錄");
    expect(t).not.toContain("部分報告");
  });
  test("人工停止：部分報告、中斷與未執行各自說明，沒有問題清單", () => {
    const t = text(variants.stopped);
    for (const s of ["部分報告", "你在途中停止了這一輪", "18 項中有 4 項得出結果，1 項中斷，13 項未執行。", "停止後不會自動分析", "你停止測試時正在進行，不算成功或失敗", "停止前還沒開始"]) expect(t).toContain(s);
    expect(t).not.toContain("沒有找到有證據支持的問題");
  });
  test("中止與工具關閉：寫出實際原因，不寫成使用者停止", () => {
    for (const [data, reason] of [[variants.aborted, "Claude 額度不足"], [variants.closed, "本工具在測試途中關閉"]]) {
      expect(text(data)).toContain("這一輪中途中止");
      expect(text(data)).toContain(reason);
      expect(text(data)).not.toMatch(/你在途中停止|你停止測試/);
    }
  });
  test("分析中、分析失敗、沒有問題、部分分析各有畫面，不互相混淆", () => {
    expect(text(variants.analyzing)).toContain("正在整理問題與建議");
    expect(text(variants.analysisFailed)).toContain("目前連不上 Claude。");
    expect(text(variants.analysisFailed)).toContain("沒有補寫任何結論");
    expect(text(variants.noIssues)).toContain("這一輪沒有找到有證據支持的問題");
    const dropped = cases.noIssues();
    dropped.analysis.message = "AI 另外提出 2 項內容，沒有列出。";
    expect(text(dropped)).toContain(dropped.analysis.message);
    expect(text(variants.noIssues)).not.toContain("有些 AI 提出的內容沒有列出");
    for (const v of [variants.analyzing, variants.analysisFailed]) expect(text(v)).not.toContain("沒有找到有證據支持的問題");
    expect(text(variants.partialAnalyzed)).toContain("只依已完成的部分分析");
    expect(text(variants.partialAnalyzed)).toContain("問題清單（1）");
  });
  test("沒有任何結果時，說明沒有可以分析的紀錄", () => {
    expect(canAnalyze(variants.nothingRun)).toBe(false);
    expect(canAnalyze(variants.stopped)).toBe(true);
    expect(text(variants.nothingRun)).toContain("沒有可以分析的紀錄");
  });
  test("修改版：標示本機預覽、重新測試與需人工複核的原因", () => {
    const t = text(variants.revised);
    for (const s of ["修改版第 1 版", "重新測試", "不是正式網址", "需人工複核的項目（1）", "頁面會連到外部服務，在預覽中可能失敗"]) expect(t).toContain(s);
    const other = cases.example("run_revised");
    other.run.comparison.changedSettings = ["test_target", "tasks"];
    expect(text(other)).toContain("不同之處：測試對象、任務。");
  });
});

test("資料中的 HTML 只當成文字", () => {
  const out = html(cases.injected());
  expect(out).toContain("&lt;script&gt;window.pwned=1");
  expect(out).not.toMatch(/<script|<b>粗體|onerror="/);
});

test("介面文字不含注意力、真人比例或時間推論（契約固定聲明除外）", () => {
  for (const data of Object.values(variants)) expect(text(data).replaceAll(data.disclaimer, "")).not.toMatch(/注意力|視線|[%％]|秒|分鐘|平均|轉換率|滿意度/);
});

describe("整理規則", () => {
  test("問題依等級排序，同級維持原順序", () => {
    const issue = (issueId: string, severity: string) => ({ issueId, severity }) as any;
    expect(numberIssues([issue("a", "minor"), issue("b", "major"), issue("c", "blocker"), issue("d", "major")]).map((i) => `${i.number}${i.issueId}`)).toEqual(["1c", "2b", "3d", "4a"]);
  });
  test("無效項目涵蓋每一個條件不足、執行錯誤、中斷與未執行", () => {
    const rows = invalidRows(variants.stopped.attempts);
    expect(rows.map((r) => [r.result, r.attempts.length])).toEqual([["blocked_precondition", 1], ["interrupted", 1], ["not_run", 13]]);
  });
  test("問題編號標在出問題的操作上，不是重現步驟開頭的正常操作", () => {
    const data = cases.example("run_full"), report = indexReport(data), issue = report.issues[0]!;
    const click = (id: string) => report.actionById.get(id)!.click;
    expect(report.anchorOf(issue)).toEqual(click(issue.relatedActionIds[0]!));
    expect(report.anchorOf(issue)).not.toEqual(click(issue.reproductionSteps[0]!.actionId));
    const noClick = report.attempts.flatMap((a) => report.actionsOf(a.attemptId, "task")).find((a) => !a.click)!;
    expect(report.anchorOf({ ...issue, relatedActionIds: [noClick.actionId] })).toEqual(click(issue.reproductionSteps[0]!.actionId));
    expect(report.anchorOf({ ...issue, relatedActionIds: [noClick.actionId], reproductionSteps: [{ text: "x", actionId: noClick.actionId }] })).toBeNull();
  });

  test("畫面名稱不重複，且篩選後不變", () => {
    const data = cases.example("run_full");
    for (const e of data.evidence) { e.pageTitle = "同名"; e.scroll = { x: 0, y: 0 }; e.state.openLayers = []; }
    const names = [...indexReport(data).groupName.values()];
    expect(names).toEqual(["同名", "同名（2）", "同名（3）", "同名（4）", "同名（5）", "同名（6）"]);
  });
  test("契約列出的每個代碼都有文字", async () => {
    const { default: common } = await import("../../../contracts/schemas/common.schema.json", { with: { type: "json" } });
    const codes = (name: string): string[] => (common.$defs as any)[name].enum;
    for (const code of [...codes("blockedReason"), ...codes("executionErrorReason")]) { expect(reasonLabel(code)).not.toBe("原因不明"); expect(stopLabel(code)).not.toBe("原因不明"); }
    for (const code of codes("reviewReason")) expect(reviewLabel(code)).not.toBe("原因不明");
    for (const code of codes("previewLimit")) expect(previewLabel(code)).not.toBe("原因不明");
  });
  test("每一種操作都有白話說明；帳號密碼不顯示內容", () => {
    const say = (kind: string, params: object, label: string | null = "欄位") => actionText({ kind, params, target: { label }, click: null } as any);
    expect(say("click", { clickCount: 2 })).toBe("連點兩下「欄位」");
    expect(say("click", { clickCount: 1, requestedPoint: { x: 10.4, y: 20 } }, null)).toBe("點擊畫面位置（10, 20）");
    expect(say("type_text", { sensitive: false, text: "海邊" })).toBe("在「欄位」輸入「海邊」");
    expect(say("type_text", { sensitive: true, text: null, credentialField: "password" })).toBe("在「欄位」輸入測試帳號的密碼（內容不保存）");
    expect(say("press_key", { key: "Enter" })).toBe("按下 Enter 鍵");
    expect(say("scroll", { direction: "down", amountPx: 600 })).toBe("往下捲動 600 px");
    expect(say("hover", {})).toBe("把游標移到「欄位」");
    expect(say("select_option", { optionLabel: "甲" })).toBe("在「欄位」選擇「甲」");
    expect(say("navigate", { destination: "previous_tab" })).toBe("回到上一個分頁");
    expect(say("respond_dialog", { response: "dismiss" })).toBe("在對話框按下取消");
    const result = (x: object) => actionResult({ status: "succeeded", error: null, stateChanged: null, noProgressStreak: 0, ...x } as any);
    expect(result({ stateChanged: false, noProgressStreak: 3 })).toBe("畫面沒有改變，連續 3 次沒有進展");
    expect(result({})).toBe("無法確認畫面是否改變");
    expect(result({ status: "rejected", error: { message: "遇到停止邊界。" } })).toBe("操作被攔下，遇到停止邊界");
  });
  test("畫面使用的統計就是匯出的統計", () => {
    for (const data of [variants.full, variants.stopped, variants.revised]) {
      const report = indexReport(data);
      expect(report.chart(report.everything)).toEqual(data.chart);
      expect(report.chart(report.everything)).toEqual(chartData(data, data.chart.filter));
    }
  });
});
