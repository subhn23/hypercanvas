import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { type ImageResult, type WriteOptions, defaultOutputPath, load, writeImage } from "./image.js";

// Swin2SR classical x2 (Apache-2.0), ONNX export by Xenova. Downloaded once, verified, cached.
const MODEL_URL = "https://huggingface.co/Xenova/swin2SR-classical-sr-x2-64/resolve/main/onnx/model.onnx";
const MODEL_SHA256 = "6dde3fe2440543ccae7c40d175609f83c18aeaa3d8456745c4329ef97ae744bd";
const MODEL_FILE = "swin2sr-x2.onnx";
const MODEL_SCALE = 2;
const TILE = 128; // multiple of 8 (the model's window size)
const OVERLAP = 16;

export interface UpscaleOptions {
  /** Output scale factor: 2 (one model pass), 4 (two passes) or any value in (1, 8] (resampled from the nearest pass). Default 2. */
  scale?: number;
  /** Use the model (default). false = plain Lanczos resize, no download. */
  model?: boolean;
  onStatus?: (message: string) => void;
}

export interface UpscaleResult extends ImageResult {
  method: "model" | "lanczos";
  sourceWidth: number;
  sourceHeight: number;
}

export function modelPath(): string {
  return path.join(process.env.HYPERCANVAS_CACHE ?? path.join(os.homedir(), ".cache", "hypercanvas"), "models", MODEL_FILE);
}

function sha256(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export async function ensureModel(onStatus?: (m: string) => void): Promise<string> {
  const file = modelPath();
  if (fs.existsSync(file) && sha256(file) === MODEL_SHA256) return file;
  onStatus?.("Downloading the upscaling model (one-time, 54 MB)…");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const res = await fetch(MODEL_URL).catch((e) => {
    throw new Error(`Could not download the upscaling model (${e instanceof Error ? e.message : e}). Use --no-model for a plain resize, or place the model at ${file}.`);
  });
  if (!res.ok) throw new Error(`Could not download the upscaling model: HTTP ${res.status}.`);
  const tmp = `${file}.part`;
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  if (sha256(tmp) !== MODEL_SHA256) {
    fs.rmSync(tmp, { force: true });
    throw new Error("The downloaded upscaling model failed its checksum and was discarded.");
  }
  fs.renameSync(tmp, file);
  return file;
}

type Ort = typeof import("onnxruntime-node");
type Session = Awaited<ReturnType<Ort["InferenceSession"]["create"]>>;

/** Upscale an RGB buffer 2× with tiled inference (reflect-padded so tile seams are discarded). */
async function upscale2x(
  ort: Ort,
  session: Session,
  rgb: Buffer,
  w: number,
  h: number,
  onStatus?: (m: string) => void
): Promise<{ data: Buffer; width: number; height: number }> {
  const ow = w * MODEL_SCALE;
  const oh = h * MODEL_SCALE;
  const out = Buffer.alloc(ow * oh * 3);
  const step = TILE - 2 * OVERLAP;
  const cols = Math.ceil(w / step);
  const rows = Math.ceil(h / step);
  let done = 0;
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      const x0 = tx * step;
      const y0 = ty * step;
      const cw = Math.min(step, w - x0); // useful (kept) region in source px
      const ch = Math.min(step, h - y0);
      // Read a TILE×TILE window around the kept region with reflection at the image borders.
      const input = new Float32Array(3 * TILE * TILE);
      for (let y = 0; y < TILE; y++) {
        let sy = y0 - OVERLAP + y;
        sy = sy < 0 ? -sy : sy >= h ? 2 * (h - 1) - sy : sy;
        sy = Math.min(Math.max(sy, 0), h - 1);
        for (let x = 0; x < TILE; x++) {
          let sx = x0 - OVERLAP + x;
          sx = sx < 0 ? -sx : sx >= w ? 2 * (w - 1) - sx : sx;
          sx = Math.min(Math.max(sx, 0), w - 1);
          const si = (sy * w + sx) * 3;
          const di = y * TILE + x;
          input[di] = rgb[si] / 255;
          input[TILE * TILE + di] = rgb[si + 1] / 255;
          input[2 * TILE * TILE + di] = rgb[si + 2] / 255;
        }
      }
      const result = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, TILE, TILE]) });
      const o = result[session.outputNames[0]].data as Float32Array;
      const OT = TILE * MODEL_SCALE;
      for (let y = 0; y < ch * MODEL_SCALE; y++) {
        for (let x = 0; x < cw * MODEL_SCALE; x++) {
          const sx = OVERLAP * MODEL_SCALE + x;
          const sy = OVERLAP * MODEL_SCALE + y;
          const di = ((y0 * MODEL_SCALE + y) * ow + (x0 * MODEL_SCALE + x)) * 3;
          for (let c = 0; c < 3; c++) {
            const v = o[c * OT * OT + sy * OT + sx];
            out[di + c] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
          }
        }
      }
      done++;
      if (done % 20 === 0) onStatus?.(`Upscaling… ${Math.round((done / (rows * cols)) * 100)}%`);
    }
  }
  return { data: out, width: ow, height: oh };
}

export async function upscaleImage(
  input: string,
  options: UpscaleOptions = {},
  output = defaultOutputPath(input, "upscaled"),
  write: WriteOptions = {}
): Promise<UpscaleResult> {
  const scale = options.scale ?? 2;
  if (!Number.isFinite(scale) || scale <= 1 || scale > 8) throw new Error(`Invalid scale: ${scale} (use a number above 1, up to 8).`);
  const meta = await load(input).metadata();
  const buf = await load(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const sw = buf.info.width;
  const sh = buf.info.height;
  const tw = Math.round(sw * scale);
  const th = Math.round(sh * scale);
  if (tw * th > 120_000_000) throw new Error(`Output would be ${tw}×${th} (over 120 megapixels). Use a smaller scale.`);
  void meta;

  if (options.model === false) {
    const r = await writeImage(sharp(buf.data, { raw: { width: sw, height: sh, channels: 4 } }).resize(tw, th, { kernel: "lanczos3" }), output, write);
    return { ...r, method: "lanczos", sourceWidth: sw, sourceHeight: sh };
  }

  const ort = await import("onnxruntime-node");
  const session = await ort.InferenceSession.create(await ensureModel(options.onStatus));

  const rgb = Buffer.alloc(sw * sh * 3);
  const alpha = Buffer.alloc(sw * sh);
  let hasAlpha = false;
  for (let i = 0; i < sw * sh; i++) {
    rgb[i * 3] = buf.data[i * 4];
    rgb[i * 3 + 1] = buf.data[i * 4 + 1];
    rgb[i * 3 + 2] = buf.data[i * 4 + 2];
    alpha[i] = buf.data[i * 4 + 3];
    if (alpha[i] !== 255) hasAlpha = true;
  }

  let cur: { data: Buffer; width: number; height: number } = { data: rgb, width: sw, height: sh };
  let factor = 1;
  while (factor < scale - 1e-9) {
    cur = await upscale2x(ort, session, cur.data, cur.width, cur.height, options.onStatus);
    factor *= MODEL_SCALE;
  }

  let img = sharp(cur.data, { raw: { width: cur.width, height: cur.height, channels: 3 } });
  if (cur.width !== tw || cur.height !== th) img = img.resize(tw, th, { kernel: "lanczos3" });
  if (hasAlpha) {
    const a = await sharp(alpha, { raw: { width: sw, height: sh, channels: 1 } }).resize(tw, th, { kernel: "lanczos3" }).toBuffer();
    img = img.joinChannel(a, { raw: { width: tw, height: th, channels: 1 } });
  }
  const r = await writeImage(img, output, write);
  return { ...r, method: "model", sourceWidth: sw, sourceHeight: sh };
}
