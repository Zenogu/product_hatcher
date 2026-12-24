// 一次觀察 → 一筆 Evidence。分組與指紋的算法全部來自 src/shared/derive.ts。
import { randomUUID } from "node:crypto";
import type { Evidence } from "../../shared/generated/evidence.schema.d.ts";
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import { hashJson, screenGroupId, sha256, stateKeyHash } from "../../shared/derive.ts";
import { cut, VIEWPORT, type Redact } from "./snapshot.ts";

export type Ids = Pick<Evidence, "runId" | "personaId" | "taskId" | "attemptId">;
export type Shot = {
  png: Buffer; url: string; title: string | null; observation: ModelObservation; scroll: Evidence["scroll"]; canScroll: Evidence["canScroll"];
  layers: string[]; regions: Record<string, string>; noiseRegionCount: number; maskedRegionCount: number; downloads: string[];
};

/** 遮蔽網址中的機密，並轉成契約接受的格式（瀏覽器允許的某些字元不是標準網址字元）。 */
export function safeUrl(raw: string, redact: Redact): string {
  const url = new URL(raw);
  url.username = url.password = "";
  const head = url.origin, rest = redact(url.href.slice(head.length));
  // 解碼後才看得出來的機密（例如 %41 這種多餘的編碼）也不能留下。
  let decoded = rest;
  try { decoded = decodeURIComponent(rest); } catch { /* 不是完整的編碼就照原樣 */ }
  const text = redact(decoded) === decoded ? rest : redact(decoded);
  const hash = text.indexOf("#"), escape = (s: string) => s.replace(/%(?![0-9a-f]{2})/gi, "%25").replace(/[^\x21-\x7e]+|["<>\\^`{|}[\]#]/gu, (c) => (c.isWellFormed() ? encodeURIComponent(c) : "%EF%BF%BD"));
  const out = head + (hash < 0 ? escape(text) : `${escape(text.slice(0, hash))}#${escape(text.slice(hash + 1))}`);
  // 截斷時不留下半個字的編碼。
  return out.length <= 4096 ? out : out.slice(0, 4096).replace(/%[0-9a-f]?$/i, "").replace(/%[c-f][0-9a-f](%[89ab][0-9a-f])*$/i, "");
}

const short = (text: string | null) => { const s = cut(text?.trim() ?? "", 200); return s || null; };

export function buildEvidence(ids: Ids, phase: Evidence["phase"], s: Shot): Evidence {
  const { observation: o } = s, evidenceId = `evd_${randomUUID()}`;
  const visibleText = o.dialog ? o.dialog.message : o.visibleText; // 對話框的文字也是模型看到的內容，判定時要能引用
  const state: Evidence["state"] = {
    pageKey: s.url, openLayers: s.layers.slice(-20).map((x) => short(x) ?? "彈窗"),
    layoutSha256: hashJson({ elements: o.elements.map(({ role, visibleLabel, box }) => ({ role, label: visibleLabel, box })), visibleText }),
  };
  const stateKeySha256 = stateKeyHash({ state, viewport: VIEWPORT, scroll: s.scroll });
  return {
    schemaVersion: "1.2.0", evidenceId, ...ids, phase, kind: "screenshot", capturedAt: new Date().toISOString(), pageTitle: short(s.title),
    resourcePath: `evidence/${evidenceId}.png`, mediaType: "image/png", sha256: sha256(s.png), byteLength: s.png.length, image: { width: 1280, height: 800 },
    viewport: VIEWPORT, scroll: s.scroll, url: s.url, state, stateKeySha256,
    // 彈窗名稱取自畫面文字，文字已在 regions 中，這裡只看種類。
    progressSha256: hashJson({ url: s.url, scroll: s.scroll, layers: s.layers.map((x) => x.split("：")[0]!), regions: s.regions, dialog: o.dialog, openTabs: o.openTabs, downloads: s.downloads.map(sha256).sort() }),
    screenGroupId: screenGroupId(stateKeySha256), visibleText, visibleTextTruncated: o.visibleTextTruncated, canScroll: s.canScroll,
    noiseRegionCount: s.noiseRegionCount, maskedRegionCount: s.maskedRegionCount,
  };
}
