import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

export interface CompressOptions {
  /** A file or a directory of images. */
  input: string;
  /** Write results here instead of replacing files in place. */
  outDir?: string;
  /** JPEG/WebP quality (defaults: JPEG 82, WebP 85). With `lossy`, also the PNG palette quality (default 80). */
  quality?: number;
  /** Lossy PNG (palette quantization). PNGs are otherwise recompressed losslessly. */
  lossy?: boolean;
  /** Descend into subdirectories when `input` is a directory. */
  recursive?: boolean;
  /** Report what would change without writing anything. */
  dryRun?: boolean;
}

export interface CompressResult {
  file: string;
  output: string | null;
  before: number;
  after: number;
  /** Bytes saved (0 if the original was kept). */
  saved: number;
  written: boolean;
  note?: string;
}

export interface CompressReport {
  results: CompressResult[];
  totalBefore: number;
  totalAfter: number;
  totalSaved: number;
}

const EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const SKIP_DIRS = new Set(["node_modules", ".git", ".hypercanvas"]);

function collect(dir: string, recursive: boolean, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (recursive) collect(full, recursive, out);
    } else if (EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

async function recompress(
  buffer: Buffer,
  ext: string,
  opts: CompressOptions
): Promise<Buffer> {
  const quality = opts.quality;
  const img = sharp(buffer, { animated: ext === ".webp" }).keepIccProfile();
  if (ext === ".png") {
    return img
      .png(
        opts.lossy
          ? { compressionLevel: 9, effort: 10, palette: true, quality: quality ?? 80 }
          : // NOTE: palette must be explicitly false - in sharp, `effort` alone
            // turns on (lossy) palette quantization.
            { compressionLevel: 9, adaptiveFiltering: true, palette: false }
      )
      .toBuffer();
  }
  if (ext === ".webp") {
    return img.webp({ quality: quality ?? 85, effort: 6 }).toBuffer();
  }
  return img.jpeg({ quality: quality ?? 82, mozjpeg: true }).toBuffer();
}

export async function compressImages(opts: CompressOptions): Promise<CompressReport> {
  if (opts.quality !== undefined) {
    if (!Number.isInteger(opts.quality) || opts.quality < 1 || opts.quality > 100) {
      throw new Error(`Invalid quality: ${opts.quality} (must be an integer from 1 to 100)`);
    }
  }
  const input = path.resolve(opts.input);
  if (!fs.existsSync(input)) {
    throw new Error(`Not found: ${input}`);
  }
  const isDir = fs.statSync(input).isDirectory();
  const files = isDir ? collect(input, opts.recursive ?? false).sort() : [input];
  if (!isDir && !EXTENSIONS.has(path.extname(input).toLowerCase())) {
    throw new Error(`Unsupported file type: ${path.extname(input) || "(none)"} (use .png, .jpg, .webp).`);
  }
  if (files.length === 0) {
    throw new Error(`No .png/.jpg/.webp images found in ${input}${opts.recursive ? "" : " (use --recursive?)"}.`);
  }

  const outDir = opts.outDir ? path.resolve(opts.outDir) : undefined;
  const base = isDir ? input : path.dirname(input);
  const results: CompressResult[] = [];

  for (const file of files) {
    const original = fs.readFileSync(file);
    const ext = path.extname(file).toLowerCase();
    let compressed: Buffer;
    try {
      compressed = await recompress(original, ext, opts);
    } catch (err) {
      results.push({
        file,
        output: null,
        before: original.length,
        after: original.length,
        saved: 0,
        written: false,
        note: `skipped: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    const smaller = compressed.length < original.length;
    const finalBuffer = smaller ? compressed : original;
    const target = outDir ? path.join(outDir, path.relative(base, file)) : file;
    const needsWrite = outDir ? true : smaller;

    if (needsWrite && !opts.dryRun) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.hc-tmp`;
      fs.writeFileSync(tmp, finalBuffer);
      fs.renameSync(tmp, target);
    }
    results.push({
      file,
      output: needsWrite ? target : null,
      before: original.length,
      after: finalBuffer.length,
      saved: original.length - finalBuffer.length,
      written: needsWrite && !opts.dryRun,
      ...(smaller ? {} : { note: "already optimal (original kept)" }),
    });
  }

  const totalBefore = results.reduce((n, r) => n + r.before, 0);
  const totalAfter = results.reduce((n, r) => n + r.after, 0);
  return { results, totalBefore, totalAfter, totalSaved: totalBefore - totalAfter };
}
