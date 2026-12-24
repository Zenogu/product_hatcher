// 產生一張真的可以顯示的 PNG：上方深色橫條、下方幾個色塊。
import { crc32, deflateSync } from "node:zlib";

export function samplePng(width = 1280, height = 800): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height, 255);
  const fill = (x0: number, y0: number, x1: number, y1: number, rgb: number[]) => { for (let y = y0; y < Math.min(y1, height); y++) for (let x = x0; x < Math.min(x1, width); x++) rows.set(rgb, y * (width * 3 + 1) + 1 + x * 3); };
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0;
  fill(0, 0, width, 70, [44, 95, 138]);
  fill(60, 180, 700, 560, [230, 232, 239]);
  fill(760, 180, 1200, 340, [230, 232, 239]);
  fill(760, 400, 1200, 560, [230, 232, 239]);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
