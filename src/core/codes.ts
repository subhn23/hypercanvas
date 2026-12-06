import fs from "node:fs";
import path from "node:path";
import bwipjs from "bwip-js";
import QRCode from "qrcode";

export type QrLevel = "L" | "M" | "Q" | "H";

export interface QrOptions {
  /** Error correction: L 7%, M 15% (default), Q 25%, H 30% (use H with a logo knockout). */
  level?: QrLevel;
  /** Quiet-zone width in modules (default 4, the QR spec minimum). */
  margin?: number;
  fg?: string;
  /** Background color, or "transparent" (default white; keep a light background for scanning). */
  bg?: string;
  /** Output width/height in px (default: 10 px per module). */
  size?: number;
}

export interface CodeResult {
  svg: string;
  /** Modules per side (QR) or total bar width. */
  modules?: number;
  output?: string;
}

const COLOR = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|transparent|none|[a-z]{3,20})$/i;
function color(name: string, v: string): string {
  if (!COLOR.test(v)) throw new Error(`Invalid ${name} color "${v}" (use #rrggbb or a color name).`);
  return v;
}

function luminance(c: string): number | undefined {
  const m = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return c.toLowerCase() === "white" ? 1 : c.toLowerCase() === "black" ? 0 : undefined;
  const h = m[1].length === 3 ? m[1].replace(/./g, (d) => d + d) : m[1];
  const ch = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** One <path> of merged horizontal runs: crisp at any size, tiny, and editable. */
export function qrSvg(text: string, o: QrOptions = {}): CodeResult & { warnings: string[] } {
  if (!text) throw new Error("QR text must not be empty.");
  const level = o.level ?? "M";
  if (!["L", "M", "Q", "H"].includes(level)) throw new Error(`Invalid error-correction level "${level}" (L, M, Q or H).`);
  const margin = o.margin ?? 4;
  if (!Number.isInteger(margin) || margin < 0 || margin > 20) throw new Error(`Invalid margin: ${margin} (0-20 modules).`);
  const fg = color("fg", o.fg ?? "#000000");
  const bg = color("bg", o.bg ?? "#ffffff");
  const warnings: string[] = [];
  if (margin < 4) warnings.push("A quiet zone under 4 modules can make the code hard to scan.");
  const lf = luminance(fg);
  const lb = luminance(bg);
  if (lf !== undefined && lb !== undefined) {
    const ratio = (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
    if (lf > lb) warnings.push("Inverted QR codes (light on dark) are not read by all scanners.");
    if (ratio < 4) warnings.push(`Low contrast between the code and its background (${ratio.toFixed(1)}:1); scanners may fail.`);
  }

  const qr = QRCode.create(text, { errorCorrectionLevel: level });
  const n = qr.modules.size;
  const total = n + 2 * margin;
  let d = "";
  for (let y = 0; y < n; y++) {
    let x = 0;
    while (x < n) {
      if (!qr.modules.get(y, x)) { x++; continue; }
      const start = x;
      while (x < n && qr.modules.get(y, x)) x++;
      d += `M${start + margin} ${y + margin}h${x - start}v1h-${x - start}z`;
    }
  }
  const px = o.size ?? total * 10;
  if (!Number.isFinite(px) || px < 16 || px > 10000) throw new Error(`Invalid size: ${px} (16-10000 px).`);
  const bgRect = bg === "transparent" || bg === "none" ? "" : `<rect width="${total}" height="${total}" fill="${bg}"/>`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">` +
    `${bgRect}<path fill="${fg}" d="${d}"/></svg>`;
  return { svg, modules: n, warnings };
}

export const BARCODE_TYPES = ["code128", "ean13", "ean8", "upca", "upce", "code39", "itf14", "interleaved2of5", "pdf417", "datamatrix"] as const;
export type BarcodeType = (typeof BARCODE_TYPES)[number];

export interface BarcodeOptions {
  type?: BarcodeType;
  /** Print the human-readable text under the bars (default true; ignored by 2D codes). */
  text?: boolean;
  fg?: string;
  bg?: string;
  /** Bar height in mm at scale 1 (default 10, ignored by 2D codes). */
  height?: number;
  /** Output width in px (height follows the aspect ratio). */
  width?: number;
}

export function barcodeSvg(value: string, o: BarcodeOptions = {}): CodeResult {
  const type = o.type ?? "code128";
  if (!BARCODE_TYPES.includes(type)) throw new Error(`Unknown barcode type "${type}". Available: ${BARCODE_TYPES.join(", ")}.`);
  if (!value) throw new Error("Barcode value must not be empty.");
  const fg = color("fg", o.fg ?? "#000000");
  const bg = o.bg ? color("bg", o.bg) : undefined;
  const twoD = type === "pdf417" || type === "datamatrix";
  const bw = (bwipjs as unknown as { toSVG: (opts: Record<string, unknown>) => string }).toSVG;
  let svg: string;
  try {
    svg = bw({
      bcid: type,
      text: value,
      scale: 2,
      height: o.height ?? 10,
      includetext: twoD ? false : o.text ?? true,
      textxalign: "center",
      barcolor: fg.replace("#", ""),
      textcolor: fg.replace("#", ""),
      ...(bg && bg !== "transparent" ? { backgroundcolor: bg.replace("#", "") } : {}),
      paddingwidth: 8,
      paddingheight: 4,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot encode "${value}" as ${type}: ${msg.replace(/^bwipp\.[A-Za-z]+#\d+: /, "")}`);
  }
  const vb = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  if (!vb) throw new Error("Unexpected barcode output.");
  const [w, h] = [Number(vb[1]), Number(vb[2])];
  if (o.width !== undefined) {
    if (!Number.isFinite(o.width) || o.width < 16 || o.width > 10000) throw new Error(`Invalid width: ${o.width}.`);
    svg = svg.replace("<svg ", `<svg width="${o.width}" height="${Math.round((o.width * h) / w)}" `);
  } else {
    svg = svg.replace("<svg ", `<svg width="${w}" height="${h}" `);
  }
  return { svg, modules: w };
}

export function writeCode(svg: string, output: string): string {
  const out = path.resolve(output);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, svg + "\n");
  return out;
}
