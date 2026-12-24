// 在測試頁面裡直接執行產品的進度事件程式，把每次更新記在 window 上。
import { followRun, type RunFeed } from "../../../src/web/api/run-events.ts";

const updates: Pick<RunFeed, "connection">["connection"][] = [];
const page = { feed: null as RunFeed | null, updates, stop: () => {} };
page.stop = followRun("run_stopped", (feed) => { page.feed = feed; updates.push(feed.connection); });
Object.assign(window, { page });
