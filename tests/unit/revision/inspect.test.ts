import { describe, expect, test } from "vitest";
import { absoluteLinks, chooseEntry, decodeText, findFile, isBundledOutput, missingReferences, pageAssets, syntaxErrors } from "../../../src/server/revision/inspect.ts";
import { previewPage } from "../../../src/shared/derive.ts";

const texts = (files: Record<string, string>) => new Map(Object.entries(files));

test("語法錯誤：HTML 內嵌的程式與樣式也要看", () => {
  expect(syntaxErrors("a.js", "let x = 1;")).toBe(0);
  expect(syntaxErrors("a.js", "export const x = 1;")).toBe(0);
  expect(syntaxErrors("a.js", "let x = ;")).toBe(1);
  expect(syntaxErrors("a.css", "a { color: red")).toBe(1);
  const page = (body: string) => `<!doctype html><html><head><title>x</title></head><body>${body}</body></html>`;
  expect(syntaxErrors("a.html", page("<p>ok</p><script>let a = 1</script>"))).toBe(0);
  expect(syntaxErrors("a.html", page("<script>let a = </script>"))).toBe(1);
  expect(syntaxErrors("a.html", page('<style>a {</style><script type="application/json">{</script>'))).toBe(1);
  expect(syntaxErrors("a.html", page('<p id="a" id="b">x</p>'))).toBeGreaterThan(0);
  expect(() => syntaxErrors("a.html", "<div>".repeat(5_000))).not.toThrow();
});

test("找檔案的規則與測修改版時的網址對應一致", () => {
  const files = new Set(["index.html", "a/index.html", "b.html", "中 文.html", "App.js"]);
  for (const path of ["/index.html", "/a/", "/a", "/b", "/b.html", "/%E4%B8%AD%20%E6%96%87.html", "/none", "/%E0%A4%A"])
    expect(findFile(files, path), path).toBe(previewPage(`http://site.example${path}`, { projectUrl: "http://site.example/start", entryHtml: "index.html", files })?.pagePath ?? null);
  for (const path of ["/app.js", "/../index.html", "/..%2findex.html", "/a%5cindex.html", "/index.html%00", "//index.html"]) expect(findFile(files, path), path).toBeNull();
});

test("失效引用：HTML、CSS、程式的本地引用都檢查，外部網址與錨點不算", () => {
  const site = texts({
    "index.html": '<link rel="stylesheet" href="/css/a.css?v=1"><a href="#x">x</a><a href="mailto:a@b.c">m</a><a href="https://o.example/z">o</a><img srcset="ok.png 1x, gone.png 2x" src="data:,x"><script type="module">import "./m.mjs"</script>',
    "sub/p.html": '<base href="../"><a href="index.html">i</a><a href="lost.html">l</a>',
    "css/a.css": '@import "b.css"; a { background: url(../ok.png) } /* url(comment.png) */ b { background: url("no.png") }',
    "m.mjs": 'import { a } from "./n.mjs"; import x from "bare"; const y = import("./dyn.js");',
  });
  expect([...missingReferences(site, new Set([...site.keys(), "ok.png"]))].sort()).toEqual([
    "css/a.css → css/b.css", "css/a.css → css/no.png", "index.html → gone.png", "m.mjs → dyn.js", "m.mjs → n.mjs", "sub/p.html → lost.html",
  ]);
});

test("頁面用到的檔案包含間接引用，而且不會繞圈", () => {
  const site = texts({
    "a.html": '<link rel="stylesheet" href="1.css"><a href="b.html">b</a>', "b.html": '<script src="x.js" type="module"></script>', "c.html": '<a href="x.js">下載</a>',
    "1.css": '@import url("2.css");', "2.css": '@import "1.css";', "x.js": 'import "./y.js"', "y.js": 'import "./x.js"',
  });
  const assets = [...pageAssets(site, new Set(site.keys()))].map(([page, files]) => [page, [...files].sort()]);
  expect(Object.fromEntries(assets)).toEqual({ "a.html": ["1.css", "2.css", "a.html"], "b.html": ["b.html", "x.js", "y.js"], "c.html": ["c.html"] });
});

describe("來源判斷", () => {
  test("入口頁：唯一的首頁直接採用，多個才問", () => {
    expect(chooseEntry(["about.html", "index.html", "a.js"])).toEqual({ entryHtml: "index.html" });
    expect(chooseEntry(["about.html"])).toEqual({ entryHtml: "about.html" });
    expect(chooseEntry(["mobile/index.html", "index.html", "x.html"])).toEqual({ candidates: ["index.html", "mobile/index.html"] });
    expect(chooseEntry(["b.html", "a.html"])).toEqual({ candidates: ["a.html", "b.html"] });
    expect(chooseEntry(["a.js", "INDEX.HTML"])).toBeNull();
  });

  test("只有空容器加打包檔才算不支援；手寫的小程式不算", () => {
    const shell = (src: string, body = '<div id="root"></div>') => `<!doctype html><body>${body}<script src="${src}"></script></body>`;
    const check = (html: string, extra: Record<string, string> = {}) => { const site = texts({ "index.html": html, ...extra }); return isBundledOutput("index.html", site, new Set(site.keys())); };
    expect(check(shell("/assets/index-Ab3dE6gH.js"))).toBe(true);
    expect(check(shell("app.js"), { "app.js": "x=1;".repeat(1000) })).toBe(true);
    expect(check(shell("game.js"), { "game.js": "start();\n" })).toBe(false);
    expect(check(shell("bundle.js", '<div id="root"><h1>標題</h1></div>'))).toBe(false);
  });

  test("不是 UTF-8 的檔案不當成文字", () => {
    expect(decodeText(Buffer.from([0xa4, 0xa4, 0xa4, 0xe5]))).toBeNull();
    expect(Buffer.from(decodeText(Buffer.from("\ufeff中文"))!)).toEqual(Buffer.from("\ufeff中文"));
  });

  test("頁面上的完整網址", () =>
    expect(absoluteLinks('<a href="//a.example/x">1</a><a href="b.html">2</a><form action="https://c.example/"></form>')).toEqual(["http://a.example/x", "https://c.example/"]));
});
