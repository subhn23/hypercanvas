import fs from "node:fs";
import path from "node:path";
import { optimize } from "svgo";

export interface SvgOptimizeOptions {
  /** An .svg file or a directory of them. */
  input: string;
  /** Write results here instead of replacing files in place. */
  outDir?: string;
  recursive?: boolean;
  dryRun?: boolean;
  /** Let SVGO shorten/remove IDs. Off by default because HTML may reference them (`sprite.svg#icon`). */
  minifyIds?: boolean;
  /** Float precision for path data (default 3). */
  precision?: number;
}

export interface SvgOptimizeResult {
  file: string;
  output: string | null;
  before: number;
  after: number;
  saved: number;
  written: boolean;
  note?: string;
}

export interface SvgOptimizeReport {
  results: SvgOptimizeResult[];
  totalBefore: number;
  totalAfter: number;
  totalSaved: number;
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".hypercanvas"]);

function collect(dir: string, recursive: boolean, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (recursive) collect(full, recursive, out);
    } else if (entry.name.toLowerCase().endsWith(".svg")) {
      out.push(full);
    }
  }
  return out;
}

/** Optimize an SVG string. Throws if it isn't valid SVG. Keeps the viewBox. */
export function optimizeSvgString(svg: string, opts: { minifyIds?: boolean; precision?: number } = {}): string {
  const result = optimize(svg, {
    multipass: true,
    plugins: [
      {
        name: "preset-default",
        params: {
          overrides: {
            ...(opts.minifyIds ? {} : { cleanupIds: false }),
            cleanupNumericValues: { floatPrecision: opts.precision ?? 3 },
            convertPathData: { floatPrecision: opts.precision ?? 3 },
          },
        },
      },
    ],
  });
  return result.data;
}

export function optimizeSvgFiles(opts: SvgOptimizeOptions): SvgOptimizeReport {
  const input = path.resolve(opts.input);
  if (!fs.existsSync(input)) throw new Error(`Not found: ${input}`);
  const isDir = fs.statSync(input).isDirectory();
  if (!isDir && !input.toLowerCase().endsWith(".svg")) {
    throw new Error(`Not an SVG file: ${input}`);
  }
  const files = isDir ? collect(input, opts.recursive ?? false).sort() : [input];
  if (files.length === 0) {
    throw new Error(`No .svg files found in ${input}${opts.recursive ? "" : " (use --recursive?)"}.`);
  }

  const outDir = opts.outDir ? path.resolve(opts.outDir) : undefined;
  const base = isDir ? input : path.dirname(input);
  const results: SvgOptimizeResult[] = [];

  for (const file of files) {
    const original = fs.readFileSync(file, "utf-8");
    const beforeBytes = Buffer.byteLength(original);
    let optimized: string;
    try {
      optimized = optimizeSvgString(original, opts);
    } catch (err) {
      results.push({
        file,
        output: null,
        before: beforeBytes,
        after: beforeBytes,
        saved: 0,
        written: false,
        note: `skipped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
      });
      continue;
    }
    const smaller = Buffer.byteLength(optimized) < beforeBytes;
    const finalText = smaller ? optimized : original;
    const target = outDir ? path.join(outDir, path.relative(base, file)) : file;
    const needsWrite = outDir ? true : smaller;
    if (needsWrite && !opts.dryRun) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, finalText);
    }
    const afterBytes = Buffer.byteLength(finalText);
    results.push({
      file,
      output: needsWrite ? target : null,
      before: beforeBytes,
      after: afterBytes,
      saved: beforeBytes - afterBytes,
      written: needsWrite && !opts.dryRun,
      ...(smaller ? {} : { note: "already optimal (original kept)" }),
    });
  }
  const totalBefore = results.reduce((n, r) => n + r.before, 0);
  const totalAfter = results.reduce((n, r) => n + r.after, 0);
  return { results, totalBefore, totalAfter, totalSaved: totalBefore - totalAfter };
}
