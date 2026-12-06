import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { load, writeImage } from "./image.js";

export interface DiffOptions {
  before: string;
  after: string;
  /** Write a diff image here (the "after" image dimmed, changed pixels in red). */
  output?: string;
  /** Per-pixel tolerance: a pixel changed when any channel differs by more than this (0-255, default 8, absorbs antialiasing/encoding noise). */
  threshold?: number;
  /** Fail (ok=false) when more than this percentage of pixels changed (default 0). */
  maxChangedPercent?: number;
  /** Side-by-side image: before | diff | after. */
  sideBySide?: boolean;
}

export interface DiffResult {
  ok: boolean;
  identical: boolean;
  sizeMismatch?: { before: [number, number]; after: [number, number] };
  width: number;
  height: number;
  changedPixels: number;
  changedPercent: number;
  /** Root-mean-square channel difference over all pixels (0-255). */
  rmse: number;
  maxDelta: number;
  /** Tight box around all changed pixels. */
  bounds?: { x: number; y: number; width: number; height: number };
  /** Changed area as a coarse grid (rows × cols of percentages) so agents can see *where* without the picture. */
  regions?: { cols: number; rows: number; percent: number[][] };
  output?: string;
}

async function pixels(file: string): Promise<{ data: Buffer; width: number; height: number }> {
  if (!fs.existsSync(file)) throw new Error(`Image not found: ${path.resolve(file)}`);
  const { data, info } = await load(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

export async function diffImages(opts: DiffOptions): Promise<DiffResult> {
  const threshold = opts.threshold ?? 8;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 255) throw new Error(`Invalid threshold: ${threshold} (0-255).`);
  const maxPct = opts.maxChangedPercent ?? 0;
  if (!Number.isFinite(maxPct) || maxPct < 0 || maxPct > 100) throw new Error(`Invalid maxChangedPercent: ${maxPct} (0-100).`);
  const [a, b] = await Promise.all([pixels(opts.before), pixels(opts.after)]);

  if (a.width !== b.width || a.height !== b.height) {
    return {
      ok: false, identical: false,
      sizeMismatch: { before: [a.width, a.height], after: [b.width, b.height] },
      width: b.width, height: b.height, changedPixels: 0, changedPercent: 100, rmse: 0, maxDelta: 0,
    };
  }
  const { width, height } = a;
  const total = width * height;
  const overlay = Buffer.alloc(total * 4);
  let changed = 0;
  let sumSq = 0;
  let maxDelta = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  const COLS = 8, ROWS = 8;
  const cell = Array.from({ length: ROWS }, () => new Array<number>(COLS).fill(0));
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    let d = 0;
    for (let c = 0; c < 4; c++) {
      const diff = Math.abs(a.data[p + c] - b.data[p + c]);
      sumSq += diff * diff;
      if (diff > d) d = diff;
    }
    if (d > maxDelta) maxDelta = d;
    if (d > threshold) {
      changed++;
      const x = i % width, y = (i / width) | 0;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      cell[Math.min(ROWS - 1, Math.floor((y / height) * ROWS))][Math.min(COLS - 1, Math.floor((x / width) * COLS))]++;
      overlay[p] = 255; overlay[p + 1] = 0; overlay[p + 2] = 60; overlay[p + 3] = 255;
    } else {
      // dimmed, desaturated "after" pixel so changes stand out
      const g = Math.round((0.2126 * b.data[p] + 0.7152 * b.data[p + 1] + 0.0722 * b.data[p + 2]) * 0.35 + 255 * 0.55);
      overlay[p] = g; overlay[p + 1] = g; overlay[p + 2] = g; overlay[p + 3] = 255;
    }
  }
  const changedPercent = (changed / total) * 100;
  const result: DiffResult = {
    ok: changedPercent <= maxPct,
    identical: maxDelta === 0,
    width, height,
    changedPixels: changed,
    changedPercent: Math.round(changedPercent * 1000) / 1000,
    rmse: Math.round(Math.sqrt(sumSq / (total * 4)) * 1000) / 1000,
    maxDelta,
  };
  if (changed > 0) {
    result.bounds = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
    const cellArea = (width / COLS) * (height / ROWS);
    result.regions = { cols: COLS, rows: ROWS, percent: cell.map((r) => r.map((n) => Math.round((n / cellArea) * 1000) / 10)) };
  }
  if (opts.output) {
    const diffImg = sharp(overlay, { raw: { width, height, channels: 4 } });
    if (opts.sideBySide) {
      const gap = 8;
      const diffPng = await diffImg.png().toBuffer();
      const beforePng = await sharp(a.data, { raw: { width, height, channels: 4 } }).png().toBuffer();
      const afterPng = await sharp(b.data, { raw: { width, height, channels: 4 } }).png().toBuffer();
      const canvas = sharp({ create: { width: width * 3 + gap * 2, height, channels: 4, background: "#808080" } }).composite([
        { input: beforePng, left: 0, top: 0 },
        { input: diffPng, left: width + gap, top: 0 },
        { input: afterPng, left: (width + gap) * 2, top: 0 },
      ]);
      await writeImage(canvas, opts.output);
    } else {
      await writeImage(diffImg, opts.output);
    }
    result.output = path.resolve(opts.output);
  }
  return result;
}
