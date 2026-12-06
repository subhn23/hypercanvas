import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

export interface Focus {
  /** Horizontal focal point as a fraction of the image width (0 = left, 1 = right). */
  x: number;
  /** Vertical focal point as a fraction of the image height (0 = top, 1 = bottom). */
  y: number;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type CropSpec =
  | { rect: CropRect }
  /** Largest crop with this aspect ratio ("4:5" or 0.8), centered on `focus` (default: center). */
  | { aspect: string | number; focus?: Focus }
  /** Crop to an exact pixel size (must fit), centered on `focus` (default: center). */
  | { size: { width: number; height: number }; focus?: Focus };

export interface ImageResult {
  output: string;
  width: number;
  height: number;
  bytes: number;
}

export interface WriteOptions {
  /** JPEG/WebP quality 1-100 (default 90). */
  quality?: number;
}

export type Sharp = ReturnType<typeof sharp>;

const OUT_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".avif", ".tif", ".tiff"]);

export function defaultOutputPath(input: string, suffix: string): string {
  const p = path.parse(path.resolve(input));
  return path.join(p.dir, `${p.name}-${suffix}${p.ext || ".png"}`);
}

/** Parse "4:5", "16/9" or a plain number into width/height. */
export function parseAspect(aspect: string | number): number {
  if (typeof aspect === "number") {
    if (!(aspect > 0) || !Number.isFinite(aspect)) throw new Error(`Invalid aspect ratio: ${aspect}`);
    return aspect;
  }
  const m = aspect.trim().match(/^(\d*\.?\d+)\s*[:/x]\s*(\d*\.?\d+)$/i);
  if (m) {
    const r = Number(m[1]) / Number(m[2]);
    if (r > 0 && Number.isFinite(r)) return r;
  }
  const n = Number(aspect);
  if (n > 0 && Number.isFinite(n)) return n;
  throw new Error(`Invalid aspect ratio "${aspect}" (use e.g. 4:5, 16:9 or 1.5).`);
}

export function parseFocus(value: string): Focus {
  const m = value.trim().match(/^(-?\d*\.?\d+)\s*[, ]\s*(-?\d*\.?\d+)$/);
  if (!m) throw new Error(`Invalid focus "${value}" (use "x,y" as fractions, e.g. 0.5,0.3).`);
  const f = { x: Number(m[1]), y: Number(m[2]) };
  assertFocus(f);
  return f;
}

function assertFocus(f: Focus): void {
  if (!(f.x >= 0 && f.x <= 1 && f.y >= 0 && f.y <= 1)) {
    throw new Error(`Focus must be fractions between 0 and 1 (got ${f.x},${f.y}).`);
  }
}

function readInput(input: string): string {
  const p = path.resolve(input);
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Error(`Image not found: ${p}`);
  return p;
}

/** Load with EXIF orientation applied, so coordinates always refer to what you see. */
export function load(input: string): Sharp {
  return sharp(readInput(input), { failOn: "none" }).rotate();
}

/** Encode by the output file's extension and write it. */
export async function writeImage(img: Sharp, output: string, opts: WriteOptions = {}): Promise<ImageResult> {
  const out = path.resolve(output);
  const ext = path.extname(out).toLowerCase();
  if (!OUT_EXT.has(ext)) {
    throw new Error(`Unsupported output type "${ext || "(none)"}" (use .png, .jpg, .webp, .avif or .tif).`);
  }
  const q = opts.quality ?? 90;
  if (!Number.isInteger(q) || q < 1 || q > 100) throw new Error(`Invalid quality: ${q} (use an integer from 1 to 100)`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  let pipeline = img;
  if (ext === ".jpg" || ext === ".jpeg") pipeline = img.jpeg({ quality: q, mozjpeg: true });
  else if (ext === ".webp") pipeline = img.webp({ quality: q });
  else if (ext === ".avif") pipeline = img.avif({ quality: q });
  else if (ext === ".png") pipeline = img.png({ compressionLevel: 9, adaptiveFiltering: true, palette: false });
  const info = await pipeline.toFile(out);
  return { output: out, width: info.width, height: info.height, bytes: info.size };
}

/** Compute the crop window for a spec against an image of the given size. */
export function resolveCrop(spec: CropSpec, width: number, height: number): CropRect {
  if ("rect" in spec) {
    const r = spec.rect;
    const vals = [r.x, r.y, r.width, r.height];
    if (vals.some((v) => !Number.isFinite(v) || !Number.isInteger(v))) {
      throw new Error(`Crop rectangle must be whole pixels (got ${vals.join(",")}).`);
    }
    if (r.width < 1 || r.height < 1 || r.x < 0 || r.y < 0 || r.x + r.width > width || r.y + r.height > height) {
      throw new Error(
        `Crop rectangle ${r.x},${r.y} ${r.width}×${r.height} does not fit inside the ${width}×${height} image.`
      );
    }
    return r;
  }

  const focus = spec.focus ?? { x: 0.5, y: 0.5 };
  assertFocus(focus);
  let cw: number;
  let ch: number;
  if ("size" in spec) {
    cw = spec.size.width;
    ch = spec.size.height;
    if (!Number.isInteger(cw) || !Number.isInteger(ch) || cw < 1 || ch < 1) {
      throw new Error(`Invalid crop size ${cw}×${ch}.`);
    }
    if (cw > width || ch > height) {
      throw new Error(`Crop size ${cw}×${ch} is larger than the ${width}×${height} image.`);
    }
  } else {
    const ratio = parseAspect(spec.aspect);
    if (width / height > ratio) {
      ch = height;
      cw = Math.round(height * ratio);
    } else {
      cw = width;
      ch = Math.round(width / ratio);
    }
    cw = Math.max(1, Math.min(cw, width));
    ch = Math.max(1, Math.min(ch, height));
  }
  const x = Math.round(Math.min(Math.max(focus.x * width - cw / 2, 0), width - cw));
  const y = Math.round(Math.min(Math.max(focus.y * height - ch / 2, 0), height - ch));
  return { x, y, width: cw, height: ch };
}

export async function cropImage(
  input: string,
  spec: CropSpec,
  output = defaultOutputPath(input, "cropped"),
  opts: WriteOptions = {}
): Promise<ImageResult & { rect: CropRect }> {
  // Materialize the oriented image first so the extract rectangle matches what resolveCrop saw.
  const buf = await load(input).toBuffer({ resolveWithObject: true });
  const rect = resolveCrop(spec, buf.info.width, buf.info.height);
  const result = await writeImage(
    sharp(buf.data).extract({ left: rect.x, top: rect.y, width: rect.width, height: rect.height }),
    output,
    opts
  );
  return { ...result, rect };
}

function opaqueFormat(output: string): boolean {
  const ext = path.extname(output).toLowerCase();
  return ext === ".jpg" || ext === ".jpeg";
}

export async function rotateImage(
  input: string,
  angle: number,
  output = defaultOutputPath(input, "rotated"),
  opts: WriteOptions & { background?: string } = {}
): Promise<ImageResult> {
  if (!Number.isFinite(angle)) throw new Error(`Invalid rotation angle: ${angle}`);
  const background = opts.background ?? (opaqueFormat(output) ? "#ffffff" : "#00000000");
  return writeImage(load(input).rotate(angle, { background }), output, opts);
}

export async function flipImage(
  input: string,
  axes: { horizontal?: boolean; vertical?: boolean },
  output = defaultOutputPath(input, "flipped"),
  opts: WriteOptions = {}
): Promise<ImageResult> {
  if (!axes.horizontal && !axes.vertical) throw new Error("Choose horizontal and/or vertical.");
  let img = load(input);
  if (axes.vertical) img = img.flip();
  if (axes.horizontal) img = img.flop();
  return writeImage(img, output, opts);
}
