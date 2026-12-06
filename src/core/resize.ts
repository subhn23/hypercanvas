import path from "node:path";
import sharp from "sharp";
import { focusOnFaces } from "./faces.js";
import { type Focus, type ImageResult, load, parseAspect, writeImage } from "./image.js";

export type ResizeStrategy = "attention" | "entropy" | "center" | "focus" | "blur" | "contain";

export const DEFAULT_RATIOS = ["1:1", "4:5", "9:16", "16:9"];

export interface ResizeAllOptions {
  input: string;
  outDir: string;
  /** Aspect ratios like "4:5". Default: 1:1, 4:5, 9:16, 16:9. */
  ratios?: string[];
  /** Length of the SHORTER output side in px (default 1080), so 16:9 gives 1920×1080 and 9:16 gives 1080×1920. */
  size?: number;
  /**
   * attention (default) / entropy: sharp's saliency crop. center: plain center crop.
   * focus: keep a focal point in frame. blur: whole picture on a blurred copy of itself.
   * contain: whole picture on a solid color.
   */
  strategy?: ResizeStrategy;
  /** A focal point, or "faces" to detect faces (macOS). Implies strategy "focus" unless one is given. */
  focus?: Focus | "faces";
  /** Padding color for the contain strategy (default white). */
  background?: string;
  /** Output extension without dot (default: the input's, png for unknown). */
  format?: "png" | "jpg" | "webp";
  quality?: number;
  onWarning?: (message: string) => void;
  onStatus?: (message: string) => void;
}

export interface ResizeAllResult extends ImageResult {
  ratio: string;
  strategy: ResizeStrategy;
}

export function outputSize(ratio: number, size: number): { width: number; height: number } {
  return ratio >= 1
    ? { width: Math.round(size * ratio), height: size }
    : { width: size, height: Math.round(size / ratio) };
}

export async function resizeAll(opts: ResizeAllOptions): Promise<ResizeAllResult[]> {
  const ratios = opts.ratios?.length ? opts.ratios : DEFAULT_RATIOS;
  const size = opts.size ?? 1080;
  if (!Number.isInteger(size) || size < 16 || size > 8192) throw new Error(`Invalid size: ${size} (use 16-8192).`);
  const warn = opts.onWarning ?? (() => {});

  let focus: Focus | undefined;
  if (opts.focus === "faces") {
    const found = await focusOnFaces(opts.input, opts.onStatus);
    focus = found.focus;
    opts.onStatus?.(`Found ${found.faces.length} face(s); focusing at ${focus.x.toFixed(2)},${focus.y.toFixed(2)}.`);
  } else if (opts.focus) {
    focus = opts.focus;
  }
  const strategy: ResizeStrategy = opts.strategy ?? (focus ? "focus" : "attention");
  if (strategy === "focus" && !focus) throw new Error('The "focus" strategy needs a focal point (--focus x,y or --focus faces).');
  if (!["attention", "entropy", "center", "focus", "blur", "contain"].includes(strategy)) {
    throw new Error(`Unknown strategy "${strategy}".`);
  }

  const parsed = ratios.map((r) => ({ label: r, value: parseAspect(r) }));
  const base = path.parse(path.resolve(opts.input));
  const ext = opts.format ?? ({ ".jpg": "jpg", ".jpeg": "jpg", ".webp": "webp" } as Record<string, "jpg" | "webp">)[base.ext.toLowerCase()] ?? "png";

  const { data, info } = await load(opts.input).toBuffer({ resolveWithObject: true });
  const results: ResizeAllResult[] = [];
  for (const { label, value } of parsed) {
    const { width: w, height: h } = outputSize(value, size);
    const scaleNeeded = Math.max(w / info.width, h / info.height);
    if (strategy !== "contain" && strategy !== "blur" && scaleNeeded > 1.0001) {
      warn(`${label}: the ${info.width}×${info.height} source is smaller than ${w}×${h}, so it is upscaled (${scaleNeeded.toFixed(2)}×).`);
    }

    let img: ReturnType<typeof sharp>;
    if (strategy === "attention" || strategy === "entropy") {
      img = sharp(data).resize(w, h, { fit: "cover", position: sharp.strategy[strategy] });
    } else if (strategy === "center") {
      img = sharp(data).resize(w, h, { fit: "cover", position: "centre" });
    } else if (strategy === "focus") {
      const f = focus!;
      const rw = Math.max(w, Math.round(info.width * scaleNeeded));
      const rh = Math.max(h, Math.round(info.height * scaleNeeded));
      const left = Math.round(Math.min(Math.max(f.x * rw - w / 2, 0), rw - w));
      const top = Math.round(Math.min(Math.max(f.y * rh - h / 2, 0), rh - h));
      const resized = await sharp(data).resize(rw, rh).toBuffer();
      img = sharp(resized).extract({ left, top, width: w, height: h });
    } else if (strategy === "blur") {
      const bg = await sharp(data).resize(w, h, { fit: "cover" }).blur(40).modulate({ brightness: 0.85 }).toBuffer();
      const fg = await sharp(data).resize(w, h, { fit: "inside" }).toBuffer();
      img = sharp(bg).composite([{ input: fg, gravity: "centre" }]);
    } else {
      img = sharp(data).resize(w, h, { fit: "contain", background: opts.background ?? "#ffffff" });
    }
    const out = path.join(path.resolve(opts.outDir), `${base.name}-${label.replace(/[:/]/g, "x")}.${ext}`);
    const written = await writeImage(img, out, { quality: opts.quality });
    results.push({ ...written, ratio: label, strategy });
  }
  return results;
}
