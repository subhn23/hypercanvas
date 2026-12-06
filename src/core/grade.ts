import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { type ImageResult, type WriteOptions, defaultOutputPath, load, writeImage } from "./image.js";

export interface GradeOptions {
  preset?: string;
  /** Exposure in stops, applied in linear light (+1 doubles the light). -5…5 */
  exposure?: number;
  /** -100…100. Scales distance from mid-gray. */
  contrast?: number;
  /** -100…100. -100 is black & white. */
  saturation?: number;
  /** -100 (cool/blue) … 100 (warm/orange). */
  temperature?: number;
  /** -100 (green) … 100 (magenta). */
  tint?: number;
  /** 0…100. Unsharp mask applied last. */
  sharpen?: number;
  /** A 3D .cube LUT file, applied after the adjustments. */
  lut?: string;
  /** 0…1: how strongly the LUT is mixed in (default 1). */
  lutStrength?: number;
}

export const GRADE_PRESETS: Record<string, GradeOptions> = {
  warm: { temperature: 35, saturation: 8, contrast: 5 },
  cool: { temperature: -35, saturation: 5, contrast: 5 },
  vivid: { saturation: 35, contrast: 15, sharpen: 15 },
  cinematic: { contrast: 22, saturation: -12, temperature: 12, exposure: -0.1 },
  faded: { contrast: -18, saturation: -20, exposure: 0.15 },
  bw: { saturation: -100, contrast: 15 },
};

const RANGE: Record<string, [number, number]> = {
  exposure: [-5, 5],
  contrast: [-100, 100],
  saturation: [-100, 100],
  temperature: [-100, 100],
  tint: [-100, 100],
  sharpen: [0, 100],
  lutStrength: [0, 1],
};

export function resolveGrade(opts: GradeOptions): GradeOptions {
  const base = opts.preset ? GRADE_PRESETS[opts.preset] : undefined;
  if (opts.preset && !base) {
    throw new Error(`Unknown grade preset "${opts.preset}". Available: ${Object.keys(GRADE_PRESETS).join(", ")}.`);
  }
  const merged: GradeOptions = { ...base };
  for (const [k, v] of Object.entries(opts)) if (v !== undefined && k !== "preset") (merged as Record<string, unknown>)[k] = v;
  for (const [key, [lo, hi]] of Object.entries(RANGE)) {
    const v = (merged as Record<string, number | undefined>)[key];
    if (v !== undefined && !(Number.isFinite(v) && v >= lo && v <= hi)) {
      throw new Error(`Invalid ${key}: ${v} (use ${lo} to ${hi}).`);
    }
  }
  return merged;
}

// ---------- 3D LUT (.cube) ----------

export interface Lut3D {
  size: number;
  /** size³ RGB triplets, red varying fastest, values 0-1. */
  data: Float32Array;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  title?: string;
}

export function parseCube(text: string): Lut3D {
  let size = 0;
  let title: string | undefined;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [key, ...rest] = line.split(/\s+/);
    if (key === "TITLE") title = rest.join(" ").replace(/^"|"$/g, "");
    else if (key === "LUT_3D_SIZE") size = parseInt(rest[0], 10);
    else if (key === "LUT_1D_SIZE") throw new Error("1D LUTs are not supported; use a 3D .cube LUT.");
    else if (key === "DOMAIN_MIN") domainMin = rest.map(Number) as [number, number, number];
    else if (key === "DOMAIN_MAX") domainMax = rest.map(Number) as [number, number, number];
    else if (/^-?[\d.]/.test(key)) {
      const nums = [key, ...rest].map(Number);
      if (nums.length !== 3 || nums.some((n) => !Number.isFinite(n))) throw new Error(`Bad LUT row: "${line}"`);
      values.push(...nums);
    }
  }
  if (!Number.isInteger(size) || size < 2 || size > 256) throw new Error("LUT is missing a valid LUT_3D_SIZE.");
  if (values.length !== size * size * size * 3) {
    throw new Error(`LUT has ${values.length / 3} entries but LUT_3D_SIZE ${size} needs ${size ** 3}.`);
  }
  return { size, data: Float32Array.from(values), domainMin, domainMax, title };
}

/** Build a .cube file for a function (handy for tests and presets). */
export function writeCube(size: number, fn: (r: number, g: number, b: number) => [number, number, number], title = "hypercanvas"): string {
  const lines = [`TITLE "${title}"`, `LUT_3D_SIZE ${size}`];
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const [or, og, ob] = fn(r / (size - 1), g / (size - 1), b / (size - 1));
        lines.push(`${or.toFixed(6)} ${og.toFixed(6)} ${ob.toFixed(6)}`);
      }
    }
  }
  return lines.join("\n") + "\n";
}

function applyLut(lut: Lut3D, r: number, g: number, b: number, out: [number, number, number]): void {
  const n = lut.size - 1;
  const norm = (v: number, i: number) => {
    const lo = lut.domainMin[i];
    const hi = lut.domainMax[i];
    return Math.min(Math.max((v - lo) / (hi - lo), 0), 1) * n;
  };
  const fr = norm(r, 0);
  const fg = norm(g, 1);
  const fb = norm(b, 2);
  const r0 = Math.min(Math.floor(fr), n - 1);
  const g0 = Math.min(Math.floor(fg), n - 1);
  const b0 = Math.min(Math.floor(fb), n - 1);
  const dr = fr - r0;
  const dg = fg - g0;
  const db = fb - b0;
  const d = lut.data;
  const s = lut.size;
  const idx = (ri: number, gi: number, bi: number) => ((bi * s + gi) * s + ri) * 3;
  for (let c = 0; c < 3; c++) {
    const c000 = d[idx(r0, g0, b0) + c];
    const c100 = d[idx(r0 + 1, g0, b0) + c];
    const c010 = d[idx(r0, g0 + 1, b0) + c];
    const c110 = d[idx(r0 + 1, g0 + 1, b0) + c];
    const c001 = d[idx(r0, g0, b0 + 1) + c];
    const c101 = d[idx(r0 + 1, g0, b0 + 1) + c];
    const c011 = d[idx(r0, g0 + 1, b0 + 1) + c];
    const c111 = d[idx(r0 + 1, g0 + 1, b0 + 1) + c];
    const c00 = c000 + (c100 - c000) * dr;
    const c10 = c010 + (c110 - c010) * dr;
    const c01 = c001 + (c101 - c001) * dr;
    const c11 = c011 + (c111 - c011) * dr;
    const c0 = c00 + (c10 - c00) * dg;
    const c1 = c01 + (c11 - c01) * dg;
    out[c] = c0 + (c1 - c0) * db;
  }
}

// ---------- pixel pipeline ----------

const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const v = i / 255;
  SRGB_TO_LIN[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
const LIN_TO_SRGB_N = 4096;
const LIN_TO_SRGB = new Float32Array(LIN_TO_SRGB_N + 1);
for (let i = 0; i <= LIN_TO_SRGB_N; i++) {
  const v = i / LIN_TO_SRGB_N;
  LIN_TO_SRGB[i] = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}
const linToSrgb = (v: number): number => {
  const c = v < 0 ? 0 : v > 1 ? 1 : v;
  const p = c * LIN_TO_SRGB_N;
  const i = Math.floor(p);
  return i >= LIN_TO_SRGB_N ? LIN_TO_SRGB[LIN_TO_SRGB_N] : LIN_TO_SRGB[i] + (LIN_TO_SRGB[i + 1] - LIN_TO_SRGB[i]) * (p - i);
};

/** Apply the adjustments to raw 8-bit pixels in place. `channels` is 3 or 4 (alpha is left untouched). */
export function gradePixels(data: Uint8Array | Buffer, channels: number, g: GradeOptions, lut?: Lut3D): void {
  const exposure = g.exposure ?? 0;
  const gain = Math.pow(2, exposure);
  const contrast = 1 + (g.contrast ?? 0) / 100;
  const saturation = 1 + (g.saturation ?? 0) / 100;
  const t = (g.temperature ?? 0) / 100;
  const tint = (g.tint ?? 0) / 100;
  const lutStrength = g.lutStrength ?? 1;
  const lutOut: [number, number, number] = [0, 0, 0];
  const simple = exposure === 0 && contrast === 1 && saturation === 1 && t === 0 && tint === 0 && !lut;
  if (simple) return;

  for (let p = 0; p < data.length; p += channels) {
    let r: number;
    let gg: number;
    let b: number;
    if (exposure !== 0) {
      r = linToSrgb(SRGB_TO_LIN[data[p]] * gain);
      gg = linToSrgb(SRGB_TO_LIN[data[p + 1]] * gain);
      b = linToSrgb(SRGB_TO_LIN[data[p + 2]] * gain);
    } else {
      r = data[p] / 255;
      gg = data[p + 1] / 255;
      b = data[p + 2] / 255;
    }
    if (t !== 0) {
      r *= 1 + 0.2 * t;
      b *= 1 - 0.2 * t;
    }
    if (tint !== 0) gg *= 1 - 0.15 * tint;
    if (contrast !== 1) {
      r = (r - 0.5) * contrast + 0.5;
      gg = (gg - 0.5) * contrast + 0.5;
      b = (b - 0.5) * contrast + 0.5;
    }
    if (saturation !== 1) {
      const luma = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      r = luma + (r - luma) * saturation;
      gg = luma + (gg - luma) * saturation;
      b = luma + (b - luma) * saturation;
    }
    r = r < 0 ? 0 : r > 1 ? 1 : r;
    gg = gg < 0 ? 0 : gg > 1 ? 1 : gg;
    b = b < 0 ? 0 : b > 1 ? 1 : b;
    if (lut) {
      applyLut(lut, r, gg, b, lutOut);
      r += (lutOut[0] - r) * lutStrength;
      gg += (lutOut[1] - gg) * lutStrength;
      b += (lutOut[2] - b) * lutStrength;
    }
    data[p] = Math.round(Math.min(Math.max(r, 0), 1) * 255);
    data[p + 1] = Math.round(Math.min(Math.max(gg, 0), 1) * 255);
    data[p + 2] = Math.round(Math.min(Math.max(b, 0), 1) * 255);
  }
}

export async function gradeImage(
  input: string,
  options: GradeOptions,
  output = defaultOutputPath(input, "graded"),
  write: WriteOptions = {}
): Promise<ImageResult & { applied: GradeOptions }> {
  const g = resolveGrade(options);
  let lut: Lut3D | undefined;
  if (g.lut) {
    const file = path.resolve(g.lut);
    if (!fs.existsSync(file)) throw new Error(`LUT file not found: ${file}`);
    lut = parseCube(fs.readFileSync(file, "utf-8"));
  }

  const { data, info } = await load(input).raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 3 && info.channels !== 4) {
    // grayscale etc.: promote to RGB so color adjustments make sense
    const rgb = await load(input).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    gradePixels(rgb.data, 4, g, lut);
    return finish(rgb.data, rgb.info, g, output, write);
  }
  gradePixels(data, info.channels, g, lut);
  return finish(data, info, g, output, write);
}

async function finish(
  data: Buffer,
  info: { width: number; height: number; channels: number },
  g: GradeOptions,
  output: string,
  write: WriteOptions
): Promise<ImageResult & { applied: GradeOptions }> {
  let img = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels as 3 | 4 } });
  if (g.sharpen) img = img.sharpen({ sigma: 0.5 + (g.sharpen / 100) * 1.5, m1: 0.8, m2: 1 + g.sharpen / 50 });
  const result = await writeImage(img, output, write);
  return { ...result, applied: g };
}
