import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { type ImageResult, defaultOutputPath } from "./image.js";

/** Local background removal via the HyperFrames CLI (offline AI model, CoreML/CPU). Output is a transparent PNG. */
export async function cutoutImage(
  input: string,
  output = defaultOutputPath(input, "cutout").replace(/\.[^.]+$/, ".png"),
  opts: { device?: "auto" | "cpu" | "coreml" | "cuda" } = {}
): Promise<ImageResult> {
  const src = path.resolve(input);
  if (!fs.existsSync(src)) throw new Error(`Image not found: ${src}`);
  const out = path.resolve(output);
  if (path.extname(out).toLowerCase() !== ".png") throw new Error("Cutout output must be a .png (transparency needs PNG).");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const args = ["remove-background", src, "-o", out, "--json"];
  if (opts.device) args.push(`--device=${opts.device}`);
  const r = spawnSync("hyperframes", args, { encoding: "utf-8" });
  if (r.error) {
    throw new Error("cutout needs the local `hyperframes` CLI on PATH (it provides the offline background-removal model).");
  }
  if (r.status !== 0 || !fs.existsSync(out)) {
    throw new Error(`Background removal failed: ${(r.stderr || r.stdout || "unknown error").trim().split("\n").slice(-3).join("\n")}`);
  }
  const { default: sharp } = await import("sharp");
  const meta = await sharp(out).metadata();
  return { output: out, width: meta.width ?? 0, height: meta.height ?? 0, bytes: fs.statSync(out).size };
}
