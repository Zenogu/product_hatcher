// 用產品的瀏覽器模組開啟示範站，取得截圖與觀察。不操作頁面，也不連外部網站。
import { startDemoSite, type SiteId } from "../../demo-site/server.ts";
import { createSession } from "../../src/server/browser/index.ts";
import type { ModelObservation } from "../../src/shared/generated/observation.schema.d.ts";

const LIST = {
  library: ["F01", "index.html"], services: ["F01", "services.html"], news: ["F01", "news.html"], results: ["F01", "catalog.html?q=海邊的一天"], book: ["F01", "book.html?id=1024"],
  pickup: ["F02", "index.html"], reserve: ["F02", "reserve.html"], rules: ["F02", "rules.html"], shop: ["F03", "index.html"], login: ["F03", "login.html"],
  sports: ["F04", "index.html"], events: ["F05", "index.html"], pottery: ["F05", "pottery.html"], signup: ["F05", "signup.html"], walk: ["F06", "index.html"], rooms: ["F09", "rooms.html"], cowork: ["F10", "index.html"],
} as const satisfies Record<string, readonly [SiteId, string]>;
export type PageName = keyof typeof LIST;
export type Screen = { observation: ModelObservation; screenshot: Buffer };
export type Screens = Record<PageName, Screen>;

export async function captureScreens(): Promise<Screens> {
  const site = await startDemoSite();
  try {
    const session = await createSession();
    try {
      const screens = {} as Screens;
      for (const [name, [scenario, page]] of Object.entries(LIST) as [PageName, readonly [SiteId, string]][]) {
        const { observation, screenshot } = await session.open(site.url(scenario, page));
        if (!observation || !screenshot || screenshot.readUInt32BE(16) !== 1280 || screenshot.readUInt32BE(20) !== 800) throw new Error(`示範站的畫面 ${name} 無法取得 1280×800 截圖`);
        screens[name] = { observation, screenshot };
      }
      return screens;
    } finally { await session.close(); }
  } finally { await site.close(); }
}
