// 不啟動瀏覽器的規則：存取狀態、本機位址、觀察內容的整理。
import { expect, test } from "vitest";
import { classifyAccess, classifyFailure, type AccessSignals } from "../../../src/server/browser/access.ts";
import { isLocalAddress } from "../../../src/server/browser/gate.ts";
import { cut, place, toContent } from "../../../src/server/browser/snapshot.ts";
import type { RawElement } from "../../../src/server/browser/collect.ts";

const raw = (role: RawElement["role"], more: Partial<RawElement> = {}): RawElement => ({ role, label: null, box: { x: 0, y: 0, width: 10, height: 10 }, enabled: true, states: [], value: null, options: null, newPassword: false, ...more });
const page = (elements: RawElement[], text: string) => toContent({ scroll: { x: 0, y: 0 }, canScroll: { up: false, down: false, left: false, right: false }, elements, text: [text] });
const signals = (more: Partial<AccessSignals> = {}): AccessSignals => ({ requestedUrl: "https://a.test/", finalUrl: "https://a.test/", httpStatus: 200, challengeHeader: false, observation: page([], "首頁"), frameUrls: [], newPassword: false, ...more });
const long = "公開內容".repeat(200);

test.for<[string, Partial<AccessSignals>, string]>([
  ["一般頁面", {}, "reachable"],
  ["401", { httpStatus: 401 }, "login_required"],
  ["403", { httpStatus: 403 }, "access_denied"],
  ["429", { httpStatus: 429 }, "access_denied"],
  ["404", { httpStatus: 404 }, "unreachable"],
  ["503", { httpStatus: 503 }, "unreachable"],
  ["整頁都是登入表單", { observation: page([raw("textbox"), raw("password"), raw("button")], "登入") }, "login_required"],
  ["內容很多的首頁附帶登入框", { observation: page([raw("textbox"), raw("password")], long) }, "reachable"],
  ["註冊頁：設定新密碼", { observation: page([raw("password", { newPassword: true })], "註冊"), newPassword: true }, "reachable"],
  ["註冊頁：輸入兩次密碼", { observation: page([raw("password"), raw("password")], "註冊") }, "reachable"],
  ["轉到只問帳號的登入頁", { finalUrl: "https://a.test/login?next=1", observation: page([raw("textbox")], long) }, "login_required"],
  ["轉到語言首頁", { finalUrl: "https://a.test/zh/", observation: page([raw("textbox")], long) }, "reachable"],
  ["網址含 author 不是 auth", { finalUrl: "https://a.test/authors", observation: page([raw("textbox")], long) }, "reachable"],
  ["真人驗證標頭", { httpStatus: 403, challengeHeader: true }, "human_verification_required"],
  ["403 加真人驗證文字", { httpStatus: 403, observation: page([], "請確認您是真人") }, "human_verification_required"],
  ["整頁只有驗證框", { frameUrls: ["https://www.google.com/recaptcha/api2/anchor"], observation: page([], "請稍候") }, "human_verification_required"],
  ["聯絡表單附帶驗證框", { frameUrls: ["https://www.google.com/recaptcha/api2/anchor"], observation: page([raw("textbox")], "聯絡我們") }, "reachable"],
])("存取狀態：%s", ([, more, status]) => { expect(classifyAccess(signals(more)).status).toBe(status); });

test("連線失敗的說明是白話，不帶網址或原始錯誤", () => {
  const cases = ["net::ERR_NAME_NOT_RESOLVED at https://secret.test/x", "net::ERR_CERT_DATE_INVALID at https://secret.test/x", "net::ERR_TOO_MANY_REDIRECTS at https://secret.test/x", "Download is starting"].map((m) => classifyFailure(new Error(m)));
  expect(new Set(cases.map((c) => c.message)).size).toBe(4);
  for (const c of cases) { expect(c.status).toBe("unreachable"); expect(c.message).not.toMatch(/secret|ERR_/); }
  expect(classifyFailure(new Error("net::ERR_INVALID_AUTH_CREDENTIALS")).status).toBe("login_required");
});

test("辨識本機位址的各種寫法", () => {
  for (const ip of ["127.0.0.1", "127.9.9.9", "0.0.0.0", "::1", "::", "::ffff:127.0.0.1", "::ffff:7f00:1"]) expect(isLocalAddress(ip), ip).toBe(true);
  for (const ip of ["8.8.8.8", "192.168.1.5", "2001:db8::1", "::ffff:808:808"]) expect(isLocalAddress(ip), ip).toBe(false);
});

test("觀察內容：密碼一律為 null、超過上限會截短", () => {
  const out = page([raw("password", { value: "p@ss" }), ...Array.from({ length: 400 }, () => raw("button", { label: "字".repeat(600) }))], "a".repeat(20_001));
  expect(out.elements).toHaveLength(300);
  expect(out.elements[0]).toMatchObject({ elementId: "e1", value: null });
  expect(out.elements[1]!.visibleLabel).toHaveLength(500);
  expect(out.elements[0]).not.toHaveProperty("newPassword");
  expect([out.visibleText.length, out.visibleTextTruncated]).toEqual([20_000, true]);
  expect(cut("ab😀", 3)).toBe("ab");
});

test("iframe 內的位置換算成主視窗座標", () => {
  expect(place({ x: 10, y: 20, width: 30, height: 40 }, { x: 100, y: 200, scaleX: 0.5, scaleY: 2 })).toEqual({ x: 105, y: 240, width: 15, height: 80 });
});
