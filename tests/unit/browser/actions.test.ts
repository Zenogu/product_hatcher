// 不啟動瀏覽器的規則：工具輸入、停止邊界、網址遮蔽、雜訊、截圖遮蔽、封鎖的埠。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { atBoundary, MESSAGES, planAction } from "../../../src/server/browser/actions.ts";
import { safeUrl } from "../../../src/server/browser/evidence.ts";
import { blockedPorts } from "../../../src/server/browser/gate.ts";
import { Noise } from "../../../src/server/browser/noise.ts";
import { keepKnown, maskPng } from "../../../src/server/browser/png.ts";
import { MASK, readText, type Snapshot } from "../../../src/server/browser/snapshot.ts";
import { createRedactor, MASK as SECRET_MASK } from "../../../src/server/secrets/redact.ts";
import { validator } from "../../../src/shared/contracts.ts";
import { decodePng } from "../../integration/browser/support.ts";

const tools = (JSON.parse(readFileSync(new URL("../../../contracts/model-tools/tools.v1.json", import.meta.url), "utf8")) as { tools: { counted: boolean; definition: { name: string } }[] }).tools;

test("契約中每個計次的工具都能執行，不計次的不會當成操作", () => {
  const input: Record<string, object> = {
    click: { elementId: "e1", x: null, y: null, clickCount: 1 }, hover: { elementId: null, x: 1, y: 2 }, type_text: { elementId: "e1", text: "字", credentialField: null, clearFirst: true }, press_key: { key: "Enter" },
    scroll: { elementId: null, direction: "down", amountPx: 300 }, select_option: { elementId: "e1", optionLabel: "甲" }, navigate: { destination: "back" }, respond_dialog: { response: "accept", text: null },
  };
  for (const { counted, definition: { name } } of tools) expect(planAction({ name, input: { reason: "看到按鈕", ...input[name] } })?.kind ?? null, name).toBe(counted ? name : null);
});

test("格式錯誤的輸入不算操作", () => {
  for (const [name, input] of [["click", { elementId: null, x: null, y: null, clickCount: 1 }], ["click", { elementId: null, x: 1280, y: 0, clickCount: 1 }], ["click", { elementId: "#buy", x: null, y: null, clickCount: 1 }], ["click", { elementId: "e1", x: null, y: null, clickCount: 3 }],
    ["scroll", { elementId: null, direction: "down", amountPx: 0 }], ["press_key", { key: "F5" }], ["navigate", { destination: "https://a.test" }], ["type_text", { elementId: null, text: "x", credentialField: null, clearFirst: false }], ["toString", {}], ["click", null]] as [string, unknown][]) expect(planAction({ name, input }), `${name} ${JSON.stringify(input)}`).toBeNull();
});

test("代填帳號時只留欄位代號，模型一起給的文字不採用", () => {
  expect(planAction({ name: "type_text", input: { elementId: "e1", text: "猜的密碼", credentialField: "password", clearFirst: true, reason: "" } }, "cred_1")).toEqual({ kind: "type_text", elementId: "e1", reason: null, params: { sensitive: true, text: null, credentialRef: "cred_1", credentialField: "password", clearFirst: true } });
});

test("停止邊界：忽略前後空白、大小寫與全半形，但必須整段相同", () => {
  const boundary = [{ blockedLabels: ["Pay Now", "確認付款"] }];
  for (const text of [" pay  now ", "PAY NOW", "ＰＡＹ ＮＯＷ", "確認付款\n"]) expect(atBoundary([null, text], boundary), text).toBe(true);
  for (const text of ["確認付款方式", "", null]) expect(atBoundary([text], boundary)).toBe(false);
});

test("交給模型的說明不含網址、選擇器或次數", () => { for (const m of Object.values(MESSAGES)) expect(m).not.toMatch(/https?:|[#<>{}]|\d/); });

test("網址遮蔽後仍符合契約格式", () => {
  const redact = createRedactor(["p@ss/字"]), ok = validator<string>("common.schema.json#/$defs/httpUrl");
  for (const raw of ["https://a.test/?q=p%40ss%2F%E5%AD%97&x=1", "https://a.test/p@ss/字#p@ss/字", "https://a.test/?a={b}|c^[d]`%zz%", "https://u:p@a.test/x", `https://a.test/${"字".repeat(3000)}`, "https://a.test/?q=%70%40ss%2F%E5%AD%97"]) {
    const out = safeUrl(raw, redact);
    expect(ok(out), out.slice(0, 200)).toBe(true);
    expect(decodeURIComponent(out.replace(/%(?![0-9a-f]{2})/gi, "%25"))).not.toMatch(/p@ss|u:p@/);
  }
  expect(safeUrl("https://a.test/a?b=1#c", redact)).toBe("https://a.test/a?b=1#c");
});

test("文字遮蔽：整段、拆成幾段、只露出一部分", () => {
  const redact = createRedactor(["tiger-lily"]), piece = (at: string, text: string, raw: string | null = null, lead = "") => ({ at, text, raw, lead, box: { x: 0, y: 0, width: 1, height: 1 } });
  expect(MASK).toBe(SECRET_MASK);
  expect(readText([piece("/1", "密碼 tiger-lily。")], redact)).toMatchObject({ text: `密碼 ${MASK}。`, hidden: [{ at: "/1" }] });
  expect(readText([piece("/1", "tiger"), piece("/1", "-lily"), piece("/2", "其他", null, "\n")], redact)).toMatchObject({ text: `${MASK}${MASK}\n其他`, hidden: [{ text: "tiger" }, { text: "-lily" }] });
  expect(readText([piece("/1", "tiger-l", "tiger-lily")], redact).text).toBe(MASK);
});

const shot = (regions: Record<string, string>, url = "https://a.test/") => ({ url, layers: [], content: { scroll: { x: 0, y: 0 } }, regions: new Map(Object.entries(regions)) }) as unknown as Snapshot;
test("雜訊：重複自己改變才排除，且固定成上一份證據的內容", () => {
  const noise = new Noise(), first = shot({ clock: "1", text: "甲" }), print = (s: Snapshot) => JSON.stringify(noise.fingerprint(s).regions);
  noise.saved(first);
  const saved = print(first);
  noise.selfChange(first.url, ["clock"], first, shot({ clock: "2", text: "甲" }));
  expect(noise.fingerprint(first).noiseCount, "只變一次可能是較慢載入的內容").toBe(0);
  noise.selfChange(first.url, ["clock"], shot({ clock: "2" }), shot({ clock: "3" }));
  expect(print(shot({ clock: "9", text: "甲" }))).toBe(saved);
  expect(noise.same(first, shot({ clock: "9", text: "甲" }))).toBe(true);
  expect(print(shot({ clock: "9", text: "乙" })), "其他內容改變仍看得出來").not.toBe(saved);
  expect(print(shot({ text: "甲" })), "整塊消失是真的改變").not.toBe(saved);
  expect(noise.fingerprint(shot({ clock: "9" }, "https://a.test/b")).noiseCount, "別頁不受影響").toBe(0);
});
test("雜訊：等到時限仍在跳動的區塊立刻排除，已穩定的不排除", () => {
  const noise = new Noise(), shots = [1, 2, 3, 4].map((n) => shot({ ticker: String(n), loaded: n > 1 ? "完成" : "載入中" }));
  noise.settleTimeout(shots);
  expect(noise.same(shot({ ticker: "8", loaded: "完成" }), shot({ ticker: "9", loaded: "完成" }))).toBe(true);
  expect(noise.same(shot({ ticker: "8", loaded: "載入中" }), shot({ ticker: "8", loaded: "完成" }))).toBe(false);
});

test("截圖遮蔽只改指定範圍；對話框開著時只保留已檢查過的部分", () => {
  const image = JSON.parse(readFileSync(new URL("../../../contracts/examples/valid/run_full/run.json", import.meta.url), "utf8")) as { evidence: { resourcePath: string }[] };
  const png = readFileSync(new URL(`../../../contracts/examples/valid/run_full/${image.evidence[0]!.resourcePath}`, import.meta.url)), masked = maskPng(png, [{ x: 10, y: 20, width: 30, height: 40 }]), a = decodePng(png), b = decodePng(masked);
  expect([b.width, b.height, b.at(25, 40), b.at(60, 40), b.at(25, 90)]).toEqual([1280, 800, [128, 128, 128], a.at(60, 40), a.at(25, 90)]);
  expect(maskPng(png, [])).toBe(png);
  const kept = keepKnown(masked, png, []);
  expect(kept.masked).toBe(1);
  expect(decodePng(kept.png).at(60, 40)).toEqual(a.at(60, 40));
  expect(decodePng(keepKnown(png, null, []).png).at(600, 700)).toEqual([128, 128, 128]);
});

test("封鎖的埠：預設全部封鎖，只能放行一個預覽埠，4310 永遠封鎖", () => {
  expect([...blockedPorts()]).toEqual([4310, 4311, 4312]);
  expect([...blockedPorts([5000], 4312)]).toEqual([4310, 4311, 5000]);
  expect([...blockedPorts([], 4310)]).toEqual([4310, 4311, 4312]);
});
