import { expect, test } from "vitest";
import { patientTimer, watchStalls } from "../../../src/server/browser/patience.ts";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** 讓整個程式停住，和電腦太忙時一樣。 */
const freeze = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };

test("沒有停住時，時間到就逾時；取消後不會再逾時", async () => {
  let late = 0, cancelled = 0;
  patientTimer(300, () => late++);
  patientTimer(300, () => cancelled++)();
  await sleep(100);
  expect(late).toBe(0);
  await expect.poll(() => late, { timeout: 5000 }).toBe(1);
  await sleep(300);
  expect([late, cancelled]).toEqual([1, 0]);
});

test("程式停住的時間不算進時限，恢復後先收下已經到達的結果", async () => {
  let late = false;
  const cancel = patientTimer(2000, () => { late = true; });
  const result = sleep(100).then(() => "到了");
  freeze(3000);
  expect(await result).toBe("到了");
  await sleep(50);
  expect(late).toBe(false);
  cancel();
});

test("只回報真的停住的時間", async () => {
  const quiet = watchStalls();
  await sleep(700);
  expect(quiet()).toBeLessThan(1000);
  const busy = watchStalls();
  await sleep(50);
  freeze(3000);
  expect(busy()).toBeGreaterThan(2000);
});
