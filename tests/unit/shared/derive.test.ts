// src/shared/derive.ts 必須與契約的參考演算法 derive.mjs 結果相同；輸入取自契約範例。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import * as product from "../../../src/shared/derive.ts";

const CONTRACTS = new URL("../../../contracts/", import.meta.url);
const json = (path: string) => JSON.parse(readFileSync(new URL(path, CONTRACTS), "utf8"));
const example = (path: string) => json(`examples/valid/${path}`);
const actual = product as unknown as Record<string, any>;
const reference: Record<string, any> = await import(new URL("scripts/derive.mjs", CONTRACTS).href);

/** 用相同輸入呼叫兩邊；各自拿到一份複本，順便避免其中一邊改到輸入。 */
function same(name: string, ...args: unknown[]) {
  const want = reference[name](...structuredClone(args));
  expect(actual[name](...structuredClone(args)), name).toEqual(want);
  return want;
}

const bundles = ["run_full", "run_stopped", "run_revised"].map((name) => ({ name, bundle: example(`${name}/run.json`) }));
const common = json("schemas/common.schema.json").$defs;
const catalog = json("catalog/persona-strategy.v1.json");
const reasons = { blocked: common.blockedReason.enum, error: common.executionErrorReason.enum };

test("匯出的名稱相同，沒有漏掉的函式", () => {
  expect(Object.keys(actual).sort()).toEqual(Object.keys(reference).sort());
  for (const name of ["FRICTION", "PREVIEW_ORIGIN"]) expect(actual[name]).toEqual(reference[name]);
});

describe.each(bundles)("$name", ({ bundle }) => {
  const { run, attempts, actions, evidence, analysis } = bundle;
  const byId = new Map<string, any>(evidence.map((e: any) => [e.evidenceId, e]));
  const { personaSet, taskSpecification, project, limits, target } = run.snapshot;

  test("雜湊與畫面分組，且等於範例記錄的值", () => {
    expect(same("hashJson", run.snapshot)).toBe(run.snapshotSha256);
    expect(same("personaSetContentHash", personaSet)).toBe(personaSet.confirmation.contentSha256);
    expect(same("taskSpecContentHash", taskSpecification)).toBe(taskSpecification.confirmation.contentSha256);
    same("canonical", bundle);
    same("analysisHash", analysis);
    for (const e of evidence) {
      expect(same("stateKeyHash", e)).toBe(e.stateKeySha256);
      expect(same("screenGroupId", e.stateKeySha256)).toBe(e.screenGroupId);
    }
  });

  test("同一動作、進展、走不通次數與摩擦", () => {
    for (const a of actions) {
      expect(same("sameActionKey", a, byId.get(a.beforeEvidenceId))).toBe(a.sameActionKey);
      const point = { ...a, target: null, params: { targeting: "point", requestedPoint: { x: 33, y: 47 }, text: " e\u0301 " } };
      same("sameActionKey", point, byId.get(a.beforeEvidenceId));
    }
    for (const attempt of attempts) {
      const all = actions.filter((a: any) => a.attemptId === attempt.attemptId), own = all.filter((a: any) => a.phase === "task");
      const steps = same("progressSteps", own, byId);
      same("replayProgress", steps);
      same("replayProgress", [...steps, ...steps].map((s: any, i) => ({ ...s, ambiguous: i % 5 === 4 })));
      same("returnedActionIds", own, byId);
      expect(same("deadEndCount", own, byId)).toBe(attempt.deadEndCount);
      same("frictionLevel", same("friction", own.slice(0, 3), own, byId));
      same("friction", [], own, byId);
    }
    for (const t of taskSpecification.tasks) same("maxModelTurns", t, limits);
  });

  test("任務結果與複查原因", () => {
    for (const a of attempts) {
      const derived = same("deriveOutcome", { ...a, judgmentError: a.judgmentStatus === "failed" ? a.outcomeReason : null }, reasons);
      if (derived) expect(derived.outcome).toBe(a.outcome);
      if (a.outcome) same("deriveReviewReasons", a, 4);
    }
  });

  test("圖表統計、名稱與清單摘要", () => {
    expect(same("chartData", bundle, bundle.chart.filter)).toEqual(bundle.chart);
    const { personaIds, taskIds } = bundle.chart.filter;
    for (const filter of [{ personaIds: [], taskIds: [] }, { personaIds: personaIds.slice(0, 1), taskIds }, { personaIds, taskIds: taskIds.slice(0, 1) }]) same("chartData", bundle, filter);
    for (const g of bundle.chart.groups) {
      same("screenGroupLabel", g);
      same("screenGroupLabel", { ...g, pageTitle: null, scroll: { x: 0, y: 800 }, openLayers: ["選單", "提示"] });
    }
    same("projectDisplayName", project);
    same("projectDisplayName", { ...project, name: null });
    same("runSummary", bundle);
    same("runSummary", { ...bundle, run: { ...run, status: "running" }, analysis: { ...analysis, status: "running" } });
    for (const e of evidence) same("siteUrl", e.url, target, project.url);
    for (const t of taskSpecification.tasks) same("effectiveOrigins", t.allowedScope.origins, target, project.url);
  });

  test("引用原文", () => {
    for (const a of attempts) for (const c of a.judgment?.criteria ?? []) if (c.quote) {
      const cited = c.evidenceIds.map((id: string) => byId.get(id));
      same("quoteFound", c.quote, cited);
      expect(same("quoteFound", `${c.quote}不存在`, cited)).toBe(false);
    }
  });
});

test("任務結果：所有停止原因與判定的組合", () => {
  const criteria = (...verdicts: string[]) => verdicts.map((verdict) => ({ verdict }));
  const judgments = [
    { judgmentStatus: "not_judged", judgment: null }, { judgmentStatus: "failed", judgment: null, judgmentError: "model_timeout" },
    ...[criteria("met", "met"), criteria("met", "not_met"), criteria("met", "uncertain")].flatMap((c) =>
      [null, "login_required"].map((blockedReason) => ({ judgmentStatus: "judged", judgment: { criteria: c, blockedReason } }))),
  ];
  for (const stopReason of [...common.loopStopReason.enum, ...reasons.blocked, ...reasons.error]) {
    same("judgeStopReason", stopReason);
    for (const j of judgments) {
      const result = same("deriveOutcome", { stopReason, ...j }, reasons);
      if (j.judgment) for (const deadEndCount of [0, 4]) for (const previewLimits of [undefined, ["site_link"]])
        same("deriveReviewReasons", { ...result, stopReason, judgment: j.judgment, deadEndCount, previewLimits }, 4);
    }
  }
  for (const scheduleStatus of ["interrupted", "not_run"]) same("deriveOutcome", { scheduleStatus, stopReason: null, judgmentStatus: "not_judged", judgment: null }, reasons);
});

test("人設策略差異與規則文字", () => {
  const strategies = example("persona-set.confirmed.json").personas.map((p: any) => p.strategy);
  expect(same("diversityProblems", strategies, catalog)).toEqual([]);
  expect(same("diversityProblems", Array(6).fill(strategies[0]), catalog)).not.toEqual([]);
  same("diversityProblems", [{ ...strategies[0], switchAfter: 9 }], catalog);
  for (const s of strategies) same("strategyRuleTexts", s, catalog);
});

test("放棄、摩擦門檻與座標", () => {
  for (const deadEndCount of [1, 2, 3]) for (const rejectedSinceLastAction of [true, false]) same("acceptGiveUp", { deadEndCount, giveUpAfter: 2, rejectedSinceLastAction });
  for (const extraActions of [0, 1, 2, 3]) for (const maxNoProgressStreak of [0, 1, 2]) same("frictionLevel", { extraActions, maxNoProgressStreak });
  const p = { x: 160.5, y: 60 }, viewport = { width: 1280, height: 800 };
  for (const width of [320, 641, 1919]) for (const name of ["toImage", "toDisplay"]) same(name, p, viewport, { width, height: width * 0.625 });
  same("toPage", p, { x: 0, y: 800 });
});

test("修改計畫、副本清單與重測前檢查", () => {
  const source = example("change/source.json"), baseRun = example("run_full/run.json").run;
  for (const dir of ["", "again/"]) {
    const plan = example(`change/${dir}change-plan.json`), revision = example(`change/${dir}revision.json`);
    expect(same("planContentHash", plan)).toBe(plan.confirmation.contentSha256);
    const manifest = same("applyFiles", source.manifest, revision.files);
    if (!dir) expect(same("hashJson", manifest)).toBe(revision.copyManifestSha256);
    const files = new Set<string>(manifest.map((f: any) => f.path));
    same("revisionTestCheck", revision, baseRun, files);
    same("revisionTestCheck", revision, baseRun, new Set());
  }
});

// 以下對應表取自 contracts/scripts/validate.mjs 第 8 段。
test("正式網址 ↔ 修改版位址", () => {
  const files = new Set(["index.html", "hours.html", "events/1.html", "shop/home.html", "shop/cart/index.html"]);
  const P = product.PREVIEW_ORIGIN, library = ["https://www.library.example/", "index.html"] as const, shop = ["https://a.example/s/start", "shop/home.html"] as const;
  const cases: [string, readonly [string, string], string | null][] = [
    ["https://www.library.example/", library, `${P}/index.html`], ["http://library.example/hours?day=6#top", library, `${P}/hours?day=6#top`],
    ["https://library.example/events/1", library, `${P}/events/1`], ["https://library.example/none", library, null],
    ["https://other.example/hours", library, null], ["https://library.example/style.css", library, null],
    ["https://a.example/s/start", shop, `${P}/shop/home.html`], ["https://a.example/s/cart", shop, `${P}/shop/cart`],
    ["https://a.example/hours", shop, null], ["https://library.example/%E0%A4%A", library, null],
  ];
  for (const [url, [projectUrl, entryHtml], want] of cases) expect(same("previewPage", url, { projectUrl, entryHtml, files })?.url ?? null, url).toBe(want);

  const target = { kind: "revision", entryHtml: "shop/home.html", previewOrigin: P }, site = "https://a.example/s/start";
  for (const [url, want] of [[`${P}/shop/home.html`, site], [`${P}/shop/cart?x=1`, "https://a.example/s/cart?x=1"], ["https://pay.example/x", "https://pay.example/x"]])
    expect(same("siteUrl", url, target, site)).toBe(want);
  expect(same("effectiveOrigins", ["https://a.example", "https://pay.example"], target, site)).toEqual([P, "https://pay.example"]);
  expect(same("sameSite", "http://www.a.example/x", site)).toBe(true);
});

test.each([
  ["http://127.0.0.1:4312/", true], ["http://localhost:4310/x", true], ["http://LOCALHOST:4311/", true], ["http://[::1]:4312/", true], ["http://127.1:4312/", true],
  ["http://2130706433:4312/", true], ["http://[::ffff:127.0.0.1]:4312/", true], ["http://localhost.:4312/", true], ["http://127.0.0.1:4173/", false], ["https://library.example:4312/", false],
])("本產品位址 %s → %s", (url, want) => { expect(same("isProductAddress", url)).toBe(want); });
