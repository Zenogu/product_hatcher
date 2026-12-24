// 修改前後的預覽伺服器（ADR-0004）：只聽本機、只回清單內且內容相同的檔案、只接受 GET 與 HEAD。
import { once } from "node:events";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname } from "node:path";
import type { FileEntry } from "../../shared/generated/change.schema.d.ts";
import { HOST } from "../config.ts";
import { ApiError } from "../errors.ts";
import { decodePath, findFile } from "./inspect.ts";
import { ChangedError, readVerified, type Root } from "./scan.ts";

export type Side = "before" | "after";
export type Site = { root: Root; manifest: readonly FileEntry[] };
type Mounted = { root: Root; files: ReadonlyMap<string, FileEntry>; paths: ReadonlySet<string> };

const TYPES: Record<string, string> = {
  ".html": "text/html", ".htm": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml", ".xml": "application/xml", ".txt": "text/plain", ".vtt": "text/vtt", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".avif": "image/avif", ".ico": "image/x-icon", ".bmp": "image/bmp", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".mp4": "video/mp4", ".webm": "video/webm",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".pdf": "application/pdf", ".wasm": "application/wasm",
};

export const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");
export type Preview = ReturnType<typeof createPreview>;

export function createPreview(ports: Record<Side, number>) {
  const mounted: Record<Side, Mounted | null> = { before: null, after: null };
  const servers: Partial<Record<Side, Server>> = {};

  async function answer(side: Side, host: string | undefined, method: string | undefined, url: string, serviceWorker: boolean, response: ServerResponse): Promise<void> {
    const end = (status: number, text: string, headers: Record<string, string> = {}) =>
      response.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers }).end(method === "HEAD" ? undefined : text);
    // 擋下把自己的網域指到本機的網站。
    if (host !== `${HOST}:${port(side)}`) return void end(403, "不接受這個請求。");
    if (method !== "GET" && method !== "HEAD") return void end(405, "預覽只能讀取。", { allow: "GET, HEAD" });
    // 使用者的瀏覽器若留下 service worker，之後開別的版本會看到舊內容。
    if (serviceWorker) return void end(403, "預覽不支援 service worker。");
    const site = mounted[side], [pathname = "/", search] = url.split(/\?(.*)/s);
    const path = site && findFile(site.paths, pathname), entry = path ? site.files.get(path) : undefined;
    if (!site || !path || !entry) return void end(404, "這個修改版沒有這個檔案。");
    // 資料夾網址補上結尾斜線，頁面裡的相對路徑才會正確。
    if (path === `${decodePath(pathname)}/index.html`) return void end(307, "", { location: `/${encodePath(path.slice(0, -"index.html".length))}${search ? `?${search}` : ""}` });
    try {
      const data = await readVerified(site.root, entry), type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
      response.writeHead(200, { "content-type": type, "content-length": data.length, "cache-control": "no-store", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" })
        .end(method === "HEAD" ? undefined : data);
    } catch (error) {
      if (!(error instanceof ChangedError)) throw error;
      end(409, "這個檔案已經和當時的版本不同，所以不顯示。");
    }
  }

  const port = (side: Side) => (servers[side]?.address() as AddressInfo | null | undefined)?.port;

  async function listen(side: Side): Promise<void> {
    if (servers[side]) return;
    const server = createServer((request, response) => {
      answer(side, request.headers.host, request.method, request.url ?? "/", request.headers["service-worker"] !== undefined, response)
        .catch(() => { if (response.headersSent) response.destroy(); else response.writeHead(500).end(); });
    });
    server.listen({ host: HOST, port: ports[side], exclusive: true });
    try { await once(server, "listening"); } catch (error) {
      if (["EADDRINUSE", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new ApiError("preview_busy", { cause: error });
      throw error;
    }
    servers[side] = server;
  }

  return {
    /** 需要時才啟動，之後保持開啟到產品關閉。連接埠被其他程式使用時丟出 preview_busy。 */
    async start(): Promise<void> { for (const side of ["before", "after"] as const) await listen(side); },
    mount(side: Side, site: Site | null): void {
      mounted[side] = site && { root: site.root, files: new Map(site.manifest.map((f) => [f.path, f])), paths: new Set(site.manifest.map((f) => f.path)) };
    },
    origin: (side: Side): string => `http://${HOST}:${port(side)}`,
    async close(): Promise<void> {
      await Promise.all(Object.values(servers).map((server) => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); })));
    },
  };
}
