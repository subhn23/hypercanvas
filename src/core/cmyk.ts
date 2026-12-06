import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type PdfxLevel = "1a" | "3" | "4";

export interface CmykOptions {
  input: string;
  output?: string;
  /** Also stamp the file as PDF/X (adds an OutputIntent with the ICC profile). */
  pdfx?: PdfxLevel;
  /** ICC profile for the output intent / conversion (e.g. ISO Coated v2, FOGRA39). Default: Ghostscript's bundled generic CMYK profile. */
  profile?: string;
  /** Document title written into the PDF/X info. */
  title?: string;
  /** Free-text press condition, shown in preflight tools (default "Commercial and specialty printing"). */
  condition?: string;
}

export interface CmykResult {
  output: string;
  bytes: number;
  pdfx?: PdfxLevel;
  profile: string;
  bundledProfile: boolean;
}

const q = (s: string) => `(${s.replace(/[\\()]/g, "\\$&")})`;

export function ghostscriptPath(): string | undefined {
  const r = spawnSync("gs", ["--version"], { encoding: "utf-8" });
  return r.status === 0 ? "gs" : undefined;
}

function gsLibDirs(): string[] {
  const help = spawnSync("gs", ["-h"], { encoding: "utf-8" });
  const m = (help.stdout ?? "").match(/Search path:\s*([\s\S]*?)\n(?:For more|Ghostscript is)/);
  return m ? m[1].split(/\s*:\s*|\n/).map((s) => s.trim()).filter(Boolean) : [];
}

function findInGs(rel: (dir: string) => string[]): string | undefined {
  for (const d of gsLibDirs()) for (const c of rel(d)) if (fs.existsSync(c)) return c;
  return undefined;
}

export function convertToCmyk(opts: CmykOptions): CmykResult {
  const input = path.resolve(opts.input);
  if (!fs.existsSync(input)) throw new Error(`PDF not found: ${input}`);
  if (path.extname(input).toLowerCase() !== ".pdf") throw new Error("CMYK conversion works on PDF files (render with --format pdf first).");
  if (!ghostscriptPath()) {
    throw new Error("CMYK / PDF/X export needs Ghostscript. Install it (macOS: `brew install ghostscript`, Debian/Ubuntu: `apt install ghostscript`) and try again.");
  }
  const output = path.resolve(opts.output ?? input.replace(/\.pdf$/i, "-cmyk.pdf"));
  if (output === input) throw new Error("The output must differ from the input.");
  if (opts.pdfx !== undefined && !["1a", "3", "4"].includes(opts.pdfx)) throw new Error(`Unknown PDF/X level "${opts.pdfx}" (use 1a, 3 or 4).`);

  let profile = opts.profile ? path.resolve(opts.profile) : undefined;
  let bundled = false;
  if (profile) {
    if (!fs.existsSync(profile)) throw new Error(`ICC profile not found: ${profile}`);
    const head = fs.readFileSync(profile).subarray(0, 40);
    if (head.toString("latin1", 36, 40) !== "acsp") throw new Error(`${profile} is not an ICC profile.`);
    if (head.toString("latin1", 16, 20) !== "CMYK") throw new Error(`${profile} is not a CMYK profile.`);
  } else {
    profile = findInGs((d) => [path.join(d, "..", "iccprofiles", "default_cmyk.icc"), path.join(d, "iccprofiles", "default_cmyk.icc")]);
    bundled = true;
    if (!profile) throw new Error("Could not find Ghostscript's bundled CMYK profile; pass --profile <file.icc>.");
  }

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const args = [
    "-q", "-dNOPAUSE", "-dBATCH", "-dSAFER",
    "-sDEVICE=pdfwrite",
    "-sColorConversionStrategy=CMYK",
    "-dProcessColorModel=/DeviceCMYK",
    "-dPDFSETTINGS=/prepress",
    "-dAutoRotatePages=/None",
    "-dEmbedAllFonts=true", "-dSubsetFonts=true",
    "-dCompatibilityLevel=1.4",
    `-sOutputICCProfile=${profile}`,
    `-sOutputFile=${output}`,
  ];
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "hc-cmyk-"));
  try {
    const inputs: string[] = [];
    if (opts.pdfx) {
      args.push(`-dPDFX=${opts.pdfx === "1a" ? 1 : Number(opts.pdfx)}`, "-dPDFXSetBleedBoxToMediaBox=false");
      const tpl = findInGs((d) => [path.join(d, "PDFX_def.ps")]);
      if (!tpl) throw new Error("Ghostscript's PDFX_def.ps was not found; reinstall Ghostscript.");
      let ps = fs.readFileSync(tpl, "utf-8");
      ps = ps.replace(/\/Title \(Title\)/g, `/Title ${q(opts.title ?? path.basename(input, ".pdf"))}`);
      ps = ps.replace(/\/ICCProfile \(ISO Coated sb\.icc\) def/, `/ICCProfile ${q(profile)} def`);
      ps = ps.replace(/\/OutputCondition \([^)]*\)/, `/OutputCondition ${q(opts.condition ?? "Commercial and specialty printing")}`);
      const def = path.join(work, "PDFX_def.ps");
      fs.writeFileSync(def, ps);
      inputs.push(def);
      args.push(`--permit-file-read=${profile}`);
    }
    inputs.push(input);
    try {
      execFileSync("gs", [...args, ...inputs], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf-8" });
    } catch (err) {
      fs.rmSync(output, { force: true });
      const e = err as { stderr?: string; stdout?: string };
      throw new Error(`Ghostscript failed: ${(e.stderr || e.stdout || String(err)).trim().split("\n").slice(-4).join("\n")}`);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (!fs.existsSync(output)) throw new Error("Ghostscript produced no output.");
  return { output, bytes: fs.statSync(output).size, pdfx: opts.pdfx, profile, bundledProfile: bundled };
}

/** A quick structural inspection of a PDF's color usage (for verification and `cmyk --inspect`). */
export function inspectPdfColor(file: string): { deviceRgb: boolean; deviceCmyk: boolean; pdfxVersion?: string; outputIntent: boolean } {
  const raw = fs.readFileSync(file).toString("latin1");
  return {
    deviceRgb: /\/DeviceRGB/.test(raw) || /\/ICCBased/.test(raw) && /\/N 3\b/.test(raw),
    deviceCmyk: /\/DeviceCMYK/.test(raw) || /\/N 4\b/.test(raw),
    // PDF/X-1a/3 keep the version in the Info dictionary; X-4 puts it in XMP metadata.
    pdfxVersion: raw.match(/GTS_PDFXVersion\s*\(([^)]*)\)/)?.[1] ?? raw.match(/GTS_PDFXVersion\s*=\s*['"]([^'"]*)['"]/)?.[1],
    outputIntent: /\/OutputIntents/.test(raw),
  };
}
