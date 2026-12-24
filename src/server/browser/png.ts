// 在截圖存檔與送出之前塗掉機密範圍。直接改像素，不在受測網頁加任何東西，網頁不會察覺。
import { crc32, deflateSync, inflateSync } from "node:zlib";

type Box = { x: number; y: number; width: number; height: number };
type Image = { width: number; height: number; channels: number; data: Buffer };
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), GREY = 0x80, MARGIN = 3;

/** 只支援 Chromium 產生的格式：8 位元、RGB 或 RGBA、不交錯。 */
function decode(png: Buffer): Image {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), channels = png[25] === 6 ? 4 : 3;
  if (png[24] !== 8 || ![2, 6].includes(png[25]!) || png[28] !== 0) throw new Error("不支援的 PNG");
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const size = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)), stride = width * channels, data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const type = raw[y * (stride + 1)]!, from = y * (stride + 1) + 1, to = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[to + x - channels]! : 0, b = y ? data[to + x - stride]! : 0;
      let predicted = 0;
      if (type === 1) predicted = a;
      else if (type === 2) predicted = b;
      else if (type === 3) predicted = (a + b) >> 1;
      else if (type === 4) {
        const c = x >= channels && y ? data[to + x - stride - channels]! : 0, pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      data[to + x] = raw[from + x]! + predicted;
    }
  }
  return { width, height, channels, data };
}
function encode({ width, height, channels, data }: Image): Buffer {
  const stride = width * channels, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (type: string, body: Buffer) => {
    const named = Buffer.concat([Buffer.from(type), body]), out = Buffer.alloc(named.length + 8);
    out.writeUInt32BE(body.length, 0);
    named.copy(out, 4);
    out.writeUInt32BE(crc32(named), named.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, channels === 4 ? 6 : 2, 0, 0, 0], 8);
  return Buffer.concat([SIGNATURE, chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function fill(image: Image, box: Box): void {
  const left = Math.max(0, Math.floor(box.x) - MARGIN), right = Math.min(image.width, Math.ceil(box.x + box.width) + MARGIN);
  const top = Math.max(0, Math.floor(box.y) - MARGIN), bottom = Math.min(image.height, Math.ceil(box.y + box.height) + MARGIN);
  if (right <= left) return;
  for (let y = top; y < bottom; y++) {
    const row = image.data.subarray((y * image.width + left) * image.channels, (y * image.width + right) * image.channels);
    row.fill(GREY);
    if (image.channels === 4) for (let i = 3; i < row.length; i += 4) row[i] = 255;
  }
}

export const isScreen = (png: Buffer): boolean => png.length > 33 && png.readUInt32BE(16) === 1280 && png.readUInt32BE(20) === 800;

/** 塗掉指定範圍；沒有範圍時原樣回傳。 */
export function maskPng(png: Buffer, boxes: readonly Box[]): Buffer {
  if (!boxes.length) return png;
  const image = decode(png);
  for (const box of boxes) fill(image, box);
  return encode(image);
}
/** 只保留與已檢查過的畫面相同的部分，其餘塗掉。對話框開著時無法檢查新內容有沒有機密，所以用這個方法。 */
export function keepKnown(png: Buffer, known: Buffer | null, boxes: readonly Box[]): { png: Buffer; masked: number } {
  const image = decode(png), old = known && decode(known), all = { x: 0, y: 0, width: image.width, height: image.height };
  let left = Infinity, top = Infinity, right = -1, bottom = -1;
  for (let y = 0; old && y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const i = (y * image.width + x) * image.channels, j = (y * old.width + x) * old.channels;
    if (image.data[i] === old.data[j] && image.data[i + 1] === old.data[j + 1] && image.data[i + 2] === old.data[j + 2]) continue;
    left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
  }
  const extra = !old ? [all] : right < 0 ? [] : [{ x: left, y: top, width: right - left, height: bottom - top }];
  for (const box of [...boxes, ...extra]) fill(image, box);
  return { png: encode(image), masked: boxes.length + extra.length };
}
