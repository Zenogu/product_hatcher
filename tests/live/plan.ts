// 只列出要做的呼叫與最高費用：node tests/live/plan.ts。不需要金鑰，不連線到 Claude，不會產生費用。
import { captureScreens } from "./pages.ts";
import { planText } from "./report.ts";
import { prepare } from "./run.ts";

console.log(planText(prepare(await captureScreens()).plan));
