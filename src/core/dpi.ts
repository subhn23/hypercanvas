import fs from "node:fs";
import zlib from "node:zlib";

export const DEFAULT_DPI = 72;

/** Write the DPI tag into a PNG or JPEG header. Pixel data is not re-encoded. */
export function setDpi(file: string, format: "png" | "jpeg", dpi: number): void {
  const buf = fs.readFileSync(file);
  fs.writeFileSync(file, format === "png" ? pngWithDpi(buf, dpi) : jpegWithDpi(buf, dpi));
}

function pngWithDpi(buf: Buffer, dpi: number): Buffer {
  const chunk = Buffer.alloc(21);
  chunk.writeUInt32BE(9, 0);
  chunk.write("pHYs", 4, "ascii");
  const perMetre = Math.round(dpi / 0.0254);
  chunk.writeUInt32BE(perMetre, 8);
  chunk.writeUInt32BE(perMetre, 12);
  chunk[16] = 1; // unit: metre
  chunk.writeUInt32BE(zlib.crc32(chunk.subarray(4, 17)), 17);

  // Signature, then chunks: put pHYs right after IHDR and drop any existing one.
  const parts = [buf.subarray(0, 8)];
  for (let at = 8; at < buf.length; ) {
    const end = at + 12 + buf.readUInt32BE(at);
    const type = buf.toString("ascii", at + 4, at + 8);
    if (type !== "pHYs") parts.push(buf.subarray(at, end));
    if (type === "IHDR") parts.push(chunk);
    at = end;
  }
  return Buffer.concat(parts);
}

function jpegWithDpi(buf: Buffer, dpi: number): Buffer {
  const hasJfif = buf.readUInt16BE(2) === 0xffe0 && buf.toString("ascii", 6, 11) === "JFIF\0";
  const app0 = Buffer.from([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
  app0.writeUInt16BE(dpi, 12);
  app0.writeUInt16BE(dpi, 14);
  const rest = hasJfif ? 4 + buf.readUInt16BE(4) : 2;
  return Buffer.concat([buf.subarray(0, 2), app0, buf.subarray(rest)]);
}
