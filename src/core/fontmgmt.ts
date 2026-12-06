import fs from "node:fs";
import path from "node:path";
import subsetFont from "subset-font";
import { loadProjectConfig, stripHtmlComments } from "./project.js";

export interface FontFace {
  family: string;
  weight: string;
  style: string;
  /** CSS file that declares this face (relative to the project). */
  cssFile: string;
  /** The url() as written. */
  url: string;
  /** Resolved path relative to the project, if local. */
  file?: string;
  exists: boolean;
  bytes?: number;
  unicodeRange?: string;
}

export interface FontListEntry extends FontFace {
  /** Whether the family name appears in a font-family declaration outside @font-face. */
  used: boolean;
}

const FACE_RE = /@font-face\s*\{([^}]*)\}/gi;

function cssFilesWithFonts(projectDir: string): { rel: string; abs: string }[] {
  const config = loadProjectConfig(projectDir);
  const entry = path.join(projectDir, config.entry);
  const out = new Map<string, { rel: string; abs: string }>();
  const add = (rel: string) => {
    const abs = path.resolve(projectDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) out.set(abs, { rel: path.relative(projectDir, abs), abs });
  };
  add("fonts.css");
  if (fs.existsSync(entry)) {
    const html = stripHtmlComments(fs.readFileSync(entry, "utf-8"));
    for (const m of html.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']+\.css)(?:\?[^"']*)?["'][^>]*>/gi)) {
      if (!/^(?:https?:)?\/\//.test(m[1])) add(m[1]);
    }
  }
  return [...out.values()];
}

const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, "");

function parseFaces(projectDir: string, css: { rel: string; abs: string }): FontFace[] {
  const text = fs.readFileSync(css.abs, "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
  const faces: FontFace[] = [];
  for (const m of text.matchAll(FACE_RE)) {
    const body = m[1];
    const family = unquote(body.match(/font-family\s*:\s*([^;]+)/i)?.[1] ?? "");
    const url = body.match(/url\(\s*['"]?([^)'"]+)['"]?\s*\)/i)?.[1];
    if (!family || !url) continue;
    const local = !/^(?:https?:|data:)/i.test(url);
    const abs = local ? path.resolve(path.dirname(css.abs), url.split(/[?#]/)[0]) : undefined;
    const exists = abs ? fs.existsSync(abs) : false;
    faces.push({
      family,
      weight: body.match(/font-weight\s*:\s*([^;]+)/i)?.[1].trim() ?? "400",
      style: body.match(/font-style\s*:\s*([^;]+)/i)?.[1].trim() ?? "normal",
      cssFile: css.rel,
      url,
      file: abs ? path.relative(projectDir, abs) : undefined,
      exists,
      bytes: exists && abs ? fs.statSync(abs).size : undefined,
      unicodeRange: body.match(/unicode-range\s*:\s*([^;]+)/i)?.[1].trim(),
    });
  }
  return faces;
}

function projectCssAndHtml(projectDir: string): string {
  const config = loadProjectConfig(projectDir);
  const entry = path.join(projectDir, config.entry);
  const parts: string[] = [];
  if (fs.existsSync(entry)) parts.push(stripHtmlComments(fs.readFileSync(entry, "utf-8")));
  for (const c of cssFilesWithFonts(projectDir)) parts.push(fs.readFileSync(c.abs, "utf-8"));
  return parts.join("\n").replace(/@font-face\s*\{[^}]*\}/gi, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function familyUsed(source: string, family: string): boolean {
  const esc = family.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`font-family\\s*:[^;}]*["']?${esc}["']?`, "i").test(source) || new RegExp(`font\\s*:[^;}]*["']${esc}["']`, "i").test(source);
}

export function listFonts(projectDir: string): FontListEntry[] {
  const source = projectCssAndHtml(projectDir);
  const faces = cssFilesWithFonts(projectDir).flatMap((c) => parseFaces(projectDir, c));
  return faces.map((f) => ({ ...f, used: familyUsed(source, f.family) }));
}

export interface RemoveFontResult {
  removedFaces: number;
  deletedFiles: string[];
  warnings: string[];
}

export function removeFont(projectDir: string, family: string, opts: { weight?: string; style?: string; keepFiles?: boolean } = {}): RemoveFontResult {
  const faces = listFonts(projectDir).filter(
    (f) => f.family.toLowerCase() === family.toLowerCase() && (opts.weight === undefined || f.weight === opts.weight) && (opts.style === undefined || f.style === opts.style)
  );
  if (faces.length === 0) {
    const known = [...new Set(listFonts(projectDir).map((f) => f.family))];
    throw new Error(`No @font-face for "${family}"${opts.weight ? ` weight ${opts.weight}` : ""}${opts.style ? ` ${opts.style}` : ""}. Declared families: ${known.join(", ") || "(none)"}.`);
  }
  const warnings: string[] = [];
  const deleted: string[] = [];
  const doomedUrls = new Set(faces.map((f) => `${f.cssFile}\u0000${f.url}`));
  for (const cssRel of new Set(faces.map((f) => f.cssFile))) {
    const abs = path.join(projectDir, cssRel);
    let css = fs.readFileSync(abs, "utf-8");
    css = css.replace(/(?:\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/\s*)?@font-face\s*\{([^}]*)\}\s*/gi, (all, body: string) => {
      const fam = unquote(body.match(/font-family\s*:\s*([^;]+)/i)?.[1] ?? "");
      const url = body.match(/url\(\s*['"]?([^)'"]+)['"]?\s*\)/i)?.[1] ?? "";
      return doomedUrls.has(`${cssRel}\u0000${url}`) && fam.toLowerCase() === family.toLowerCase() ? "" : all;
    });
    fs.writeFileSync(abs, css.trim() ? css.trim() + "\n" : "");
  }
  if (!opts.keepFiles) {
    const remaining = new Set(listFonts(projectDir).map((f) => f.file));
    for (const f of faces) {
      if (f.file && f.exists && !remaining.has(f.file)) {
        fs.rmSync(path.join(projectDir, f.file), { force: true });
        deleted.push(f.file);
      }
    }
  }
  if (faces.some((f) => f.used)) {
    const stillDeclared = listFonts(projectDir).some((f) => f.family.toLowerCase() === family.toLowerCase());
    if (!stillDeclared) warnings.push(`"${family}" is still referenced by font-family in your CSS/HTML; text will fall back to another font.`);
  }
  return { removedFaces: faces.length, deletedFiles: deleted, warnings };
}

// ---------- subsetting ----------

/** Visible text of the entry HTML (+ CSS `content:` strings and alt/title/placeholder attributes). */
export function projectText(projectDir: string): string {
  const config = loadProjectConfig(projectDir);
  const entry = path.join(projectDir, config.entry);
  if (!fs.existsSync(entry)) throw new Error(`Entry file not found: ${entry}`);
  const html = stripHtmlComments(fs.readFileSync(entry, "utf-8"));
  const attrs = [...html.matchAll(/\b(?:alt|title|placeholder|aria-label|value)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => m[1] ?? m[2]);
  const css = [...cssFilesWithFonts(projectDir).map((c) => fs.readFileSync(c.abs, "utf-8")), ...[...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1])];
  const contents = css.flatMap((c) => [...c.matchAll(/content\s*:\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/gi)].map((m) => (m[1] ?? m[2]).replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))));
  const body = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, "\u00a0").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
  return [body, ...attrs, ...contents].join(" ");
}

const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("");

export interface SubsetOptions {
  projectDir: string;
  /** Only this family (default: every declared local font). */
  family?: string;
  /** Extra characters to keep (for text added by JavaScript or later edits). */
  extraText?: string;
  /** Keep printable ASCII so small edits don't produce missing glyphs (default true). */
  keepAscii?: boolean;
  /** Keep the originals in assets/fonts/original/ (default true). */
  backup?: boolean;
  dryRun?: boolean;
}

export interface SubsetEntry {
  file: string;
  before: number;
  after: number;
  glyphChars: number;
  skipped?: string;
}

export async function subsetFonts(opts: SubsetOptions): Promise<{ results: SubsetEntry[]; totalBefore: number; totalAfter: number; chars: number; warnings: string[] }> {
  const faces = listFonts(opts.projectDir).filter((f) => !opts.family || f.family.toLowerCase() === opts.family.toLowerCase());
  if (faces.length === 0) throw new Error(opts.family ? `No @font-face for "${opts.family}".` : "No local @font-face rules found.");
  const text = projectText(opts.projectDir) + (opts.extraText ?? "") + (opts.keepAscii === false ? "" : ASCII);
  const chars = [...new Set([...text].filter((c) => c.trim() !== "" || c === " " || c === "\u00a0"))].join("");
  const warnings: string[] = [];
  if (/<script\b/i.test(fs.readFileSync(path.join(opts.projectDir, loadProjectConfig(opts.projectDir).entry), "utf-8"))) {
    warnings.push("The page has scripts: text they create is not seen. Use --text to keep extra characters.");
  }
  const results: SubsetEntry[] = [];
  const done = new Set<string>();
  for (const f of faces) {
    if (!f.file || !f.exists) { results.push({ file: f.url, before: 0, after: 0, glyphChars: 0, skipped: "file missing or remote" }); continue; }
    if (done.has(f.file)) continue;
    done.add(f.file);
    const abs = path.join(opts.projectDir, f.file);
    const src = fs.readFileSync(abs);
    const ext = path.extname(abs).toLowerCase();
    const target = ext === ".woff2" ? "woff2" : ext === ".woff" ? "woff" : "sfnt";
    let out: Buffer;
    try {
      out = await subsetFont(src, chars, { targetFormat: target });
    } catch {
      // HarfBuzz refuses when none of the requested characters exist in the font (e.g. a Devanagari file and Latin-only text).
      results.push({ file: f.file, before: src.length, after: src.length, glyphChars: chars.length, skipped: "none of the used characters are in this font" });
      continue;
    }
    const smaller = out.length < src.length;
    results.push({ file: f.file, before: src.length, after: smaller ? out.length : src.length, glyphChars: chars.length, ...(smaller ? {} : { skipped: "already minimal" }) });
    if (smaller && !opts.dryRun) {
      if (opts.backup !== false) {
        const backupDir = path.join(path.dirname(abs), "original");
        fs.mkdirSync(backupDir, { recursive: true });
        const bk = path.join(backupDir, path.basename(abs));
        if (!fs.existsSync(bk)) fs.copyFileSync(abs, bk);
      }
      fs.writeFileSync(abs, out);
    }
  }
  const totalBefore = results.reduce((s, r) => s + r.before, 0);
  const totalAfter = results.reduce((s, r) => s + r.after, 0);
  return { results, totalBefore, totalAfter, chars: [...chars].length, warnings };
}
