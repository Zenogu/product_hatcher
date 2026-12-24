import { expect, test } from "vitest";
import catalog from "../../../contracts/catalog/reason-codes.v1.json" with { type: "json" };
import type { ActionEvent } from "../../../src/shared/generated/run-event.schema.d.ts";
import { actionResult, actionText, elapsedText, reasonLabel } from "../../../src/web/components/run-text.ts";
import { action } from "../../fixtures/web/run-data.ts";

const text = (kind: ActionEvent["kind"], params: ActionEvent["params"], label: string | null = "搜尋") => actionText({ ...action(1), kind, params, target: { ...action(1).target!, label } });

test("八種操作都有白話說明", () => {
  expect(text("click", { clickCount: 1 })).toBe("點擊「搜尋」");
  expect(text("click", { clickCount: 2 }, null)).toBe("連點兩下沒有文字的位置");
  expect(text("type_text", { sensitive: false, text: "繪本" })).toBe("在「搜尋」輸入「繪本」");
  expect(text("press_key", { key: "Enter" })).toBe("按下 Enter 鍵");
  expect(text("scroll", { direction: "down", amountPx: 400 })).toBe("向下捲動");
  expect(text("hover", {})).toBe("停留在「搜尋」");
  expect(text("select_option", { optionLabel: "兒童" })).toBe("在「搜尋」選擇「兒童」");
  expect(text("navigate", { destination: "back" })).toBe("返回上一頁");
  expect(text("respond_dialog", { response: "dismiss" })).toBe("在對話框按下取消");
});
test("敏感輸入不顯示欄位與內容", () => expect(text("type_text", { sensitive: true, text: null, credentialRef: "cred_a", credentialField: "password" }, "密碼")).toBe("已填入測試帳號資料"));
test("結果照後端給的狀態，不確定就說不確定", () => {
  const result = (change: Partial<ActionEvent>) => actionResult({ ...action(1), ...change });
  expect(result({ stateChanged: true })).toBe("畫面有改變");
  expect(result({ stateChanged: false })).toBe("畫面沒有改變");
  expect(result({ stateChanged: null })).toBe("無法確認畫面是否改變");
  expect(result({ status: "rejected", error: { code: "stop_boundary", message: "到達停止邊界。" } })).toBe("操作被攔下：到達停止邊界。");
});
test("原因文字取自契約目錄", () => { for (const { code, label } of catalog.reasons) expect(reasonLabel(code)).toBe(label); });
test("經過時間", () => {
  expect([0, 9_000, 728_000, 3_725_000, -5].map(elapsedText)).toEqual(["0 分 00 秒", "0 分 09 秒", "12 分 08 秒", "1 小時 02 分 05 秒", "0 分 00 秒"]);
});
