import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import potrace from "potrace";
import { optimizeSvgString } from "./svgopt.js";

export interface TraceOptions {
  /** Raster image to trace (PNG, JPEG, WebP, GIF, TIFF, ...). */
  input: string;
  /** 0-255 brightness cutoff: pixels darker than this become shapes. Default: automatic (Otsu). */
  threshold?: number;
  /** Trace light areas instead of dark ones. */
  invert?: boolean;
  /** Speckle suppression: ignore blobs up to this many px². Default 2. */
  despeckle?: number;
  /** Corner smoothness 0 (sharp) - 1.334 (smooth). Default 1. */
  cornerThreshold?: number;
  /** Curve optimization tolerance. Default 0.2. */
  curveTolerance?: number;
  /** Fill color for the traced shapes. Default #000. */
  color?: string;
  /** Background rectangle color; omit for a transparent SVG. */
  background?: string;
  /** Multi-level trace with this many gray levels (2-8) for a layered, shaded look. */
  posterize?: number;
  /** Trace the alpha channel (for logos on transparent backgrounds) instead of brightness. */
  alpha?: boolean;
  /** Downscale inputs larger than this on their longest side before tracing. Default 2048. */
  maxSize?: number;
  /** Run SVGO on the result. Default true. */
  optimize?: boolean;
}

export interface TraceResult {
  svg: string;
  width: number;
  height: number;
  /** Number of <path> elements in the output. */
  paths: number;
  /** Original image size if it was downscaled. */
  downscaledFrom?: { width: number; height: number };
}

function run<T>(fn: (cb: (err: Error | null, out: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => fn((err, out) => (err ? reject(err) : resolve(out))));
}

export async function traceImage(opts: TraceOptions): Promise<TraceResult> {
  const input = path.resolve(opts.input);
  if (!fs.existsSync(input)) throw new Error(`Image not found: ${input}`);
  if (opts.threshold !== undefined && !(opts.threshold >= 0 && opts.threshold <= 255)) {
    throw new Error(`Invalid threshold: ${opts.threshold} (use 0-255)`);
  }
  if (opts.posterize !== undefined && !(Number.isInteger(opts.posterize) && opts.posterize >= 2 && opts.posterize <= 8)) {
    throw new Error(`Invalid posterize steps: ${opts.posterize} (use an integer from 2 to 8)`);
  }
  const maxSize = opts.maxSize ?? 2048;

  let img = sharp(input, { failOn: "none" }).rotate();
  const meta = await img.metadata();
  if (!meta.width || !meta.height) throw new Error(`Could not read image dimensions: ${input}`);

  let downscaledFrom: TraceResult["downscaledFrom"];
  let width = meta.width;
  let height = meta.height;
  if (Math.max(width, height) > maxSize) {
    downscaledFrom = { width, height };
    const k = maxSize / Math.max(width, height);
    width = Math.round(width * k);
    height = Math.round(height * k);
    img = img.resize(width, height);
  }

  // Potrace works on brightness: flatten transparency onto white, or trace the alpha channel itself.
  let prepared: ReturnType<typeof sharp>;
  if (opts.alpha) {
    prepared = img.ensureAlpha().extractChannel("alpha").negate(); // opaque -> black
  } else {
    prepared = img.flatten({ background: "#ffffff" });
  }
  const png = await prepared.png().toBuffer();

  const params: Record<string, unknown> = {
    turdSize: opts.despeckle ?? 2,
    alphaMax: opts.cornerThreshold ?? 1,
    optCurve: true,
    optTolerance: opts.curveTolerance ?? 0.2,
    blackOnWhite: !opts.invert,
    color: opts.color ?? "#000000",
    background: opts.background ?? "transparent",
  };
  if (opts.threshold !== undefined) params.threshold = opts.threshold;

  let svg: string;
  if (opts.posterize) {
    svg = await run<string>((cb) =>
      potrace.posterize(png, { ...params, steps: opts.posterize, fillStrategy: "dominant" }, cb)
    );
  } else {
    svg = await run<string>((cb) => potrace.trace(png, params, cb));
  }

  if (opts.optimize !== false) {
    try {
      svg = optimizeSvgString(svg, { precision: 2 });
    } catch {
      /* keep the unoptimized SVG */
    }
  }
  return {
    svg: svg.endsWith("\n") ? svg : svg + "\n",
    width,
    height,
    paths: (svg.match(/<path\b/g) ?? []).length,
    ...(downscaledFrom ? { downscaledFrom } : {}),
  };
}
