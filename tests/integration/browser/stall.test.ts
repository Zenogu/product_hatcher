// 會讓整個程式停住，所以獨立一個檔案，不拖慢其他測試。
import { afterAll, expect, test } from "vitest";
import { openAndObserve } from "../../../src/server/browser/index.ts";
import { noBrowsersLeft, serve } from "./support.ts";

afterAll(noBrowsersLeft, 120_000);

test("本程式停住造成的逾時：重新開啟網頁，一直停住也不說是網站的問題", { timeout: 400_000 }, async () => {
  // 瀏覽器的連線經過本程式轉送；故意讓整個程式停住，和電腦太忙時一樣。
  const freeze = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };
  const hits: Record<string, number> = {};
  const busy = await serve((req, res) => {
    const path = req.url!;
    hits[path] = (hits[path] ?? 0) + 1;
    if (path === "/always" || (path === "/once" && hits[path] === 1)) return freeze(12_000); // 這一次不回應
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end("<title>站</title><p>恢復了</p>");
  });
  try {
    const once = await openAndObserve(`${busy.origin}/once`, { navigationTimeoutMs: 10_000 });
    expect(once).toMatchObject({ access: { status: "reachable" }, observation: { visibleText: "恢復了" } });
    expect(hits["/once"]).toBe(2);
    await expect(openAndObserve(`${busy.origin}/always`, { navigationTimeoutMs: 10_000 })).rejects.toMatchObject({ code: "browser_tool_failed" });
    expect(hits["/always"]).toBe(3);
  } finally { await busy.close(); }
});
